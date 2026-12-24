//! Two preprocessing steps of `patworks.preprocessing` that need more than
//! the spectra, ported as fitted objects of their own:
//!
//! - [`GroupCenter`]: each sample minus the calibration mean of its group
//!   (batch, instrument, lot), or minus the centroid of the group means,
//!   optionally divided by the pooled within-group standard deviation. The
//!   group of every row is given explicitly, at fit and (Mode "within") at
//!   transform, as PATworks' `Metadata.GroupLabels`; only the calibration
//!   rows' values are learned, so a row's own value never enters its
//!   centring unless it is a calibration row.
//! - [`FittedImputer`]: NaN (missing) values filled with calibration column
//!   means or medians, a constant, or by linear interpolation along the axis
//!   within each spectrum.

use crate::error::{Error, Result};
use crate::json::Value;
use crate::matrix::Mat;

fn option_error(message: impl Into<String>) -> Error {
    Error::new("patworks:preprocessing:InvalidOption", message)
}

fn member(value: &Value, key: &str, default: &str, allowed: &[&str], what: &str) -> Result<String> {
    match value.get_ci(key).filter(|v| !matches!(v, Value::Null)) {
        None => Ok(default.to_string()),
        Some(Value::String(s)) if allowed.contains(&s.as_str()) => Ok(s.clone()),
        Some(other) => Err(option_error(format!(
            "{what}: {key} must be one of \"{}\"; got {}.",
            allowed.join("\", \""),
            other.to_json()
        ))),
    }
}

fn only(value: &Value, keys: &[&str], what: &str) -> Result<()> {
    if !matches!(value, Value::Object(_)) {
        return Err(option_error(format!("{what}: options must be an object.")));
    }
    for (key, _) in value.members() {
        if !keys.iter().any(|k| k.eq_ignore_ascii_case(key)) {
            return Err(option_error(format!(
                "{what} takes no option \"{key}\" (it takes {}).",
                keys.join(", ")
            )));
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ GroupCenter

/// One group label per row: numbers or text (PATworks `nativeClassLabels`).
#[derive(Clone, Debug, PartialEq)]
pub enum GroupLabels {
    Numbers(Vec<f64>),
    Text(Vec<String>),
}

fn invalid_labels(message: &str) -> Error {
    Error::new("patworks:classification:InvalidLabels", message.to_string())
}

impl GroupLabels {
    /// A list of finite numbers (true/false read as 1/0) or of nonempty text.
    pub fn from_json(value: &Value) -> Result<GroupLabels> {
        let items = value
            .as_array()
            .filter(|items| !items.is_empty())
            .ok_or_else(|| {
                invalid_labels("Supply one finite, nonmissing discrete group label per row.")
            })?;
        if items
            .iter()
            .all(|v| matches!(v, Value::String(s) if !s.is_empty()))
        {
            return Ok(GroupLabels::Text(
                items
                    .iter()
                    .map(|v| v.as_str().unwrap().to_string())
                    .collect(),
            ));
        }
        items
            .iter()
            .map(|v| match v {
                Value::Number(x) if x.is_finite() => Ok(*x),
                Value::Bool(b) => Ok(f64::from(u8::from(*b))),
                _ => Err(invalid_labels(
                    "Group labels must be finite numbers or nonempty text, all of one kind.",
                )),
            })
            .collect::<Result<Vec<f64>>>()
            .map(GroupLabels::Numbers)
    }

    pub fn len(&self) -> usize {
        match self {
            GroupLabels::Numbers(v) => v.len(),
            GroupLabels::Text(v) => v.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The labels of `rows`, in that order.
    pub fn select(&self, rows: &[usize]) -> GroupLabels {
        match self {
            GroupLabels::Numbers(v) => GroupLabels::Numbers(rows.iter().map(|&i| v[i]).collect()),
            GroupLabels::Text(v) => GroupLabels::Text(rows.iter().map(|&i| v[i].clone()).collect()),
        }
    }

    /// The distinct labels, sorted as MATLAB's `unique` sorts them.
    fn distinct(&self) -> GroupLabels {
        match self {
            GroupLabels::Numbers(v) => {
                let mut d = v.clone();
                crate::sort::sort_f64(&mut d);
                d.dedup();
                GroupLabels::Numbers(d)
            }
            GroupLabels::Text(v) => {
                let mut order: Vec<usize> = (0..v.len()).collect();
                crate::sort::sort_indices_by(&mut order, &mut |a, b| v[a].cmp(&v[b]));
                let mut d: Vec<String> = order.iter().map(|&i| v[i].clone()).collect();
                d.dedup();
                GroupLabels::Text(d)
            }
        }
    }

    /// Position of each label among `names`, `None` when absent.
    fn locate(&self, names: &GroupLabels) -> Result<Vec<Option<usize>>> {
        match (self, names) {
            (GroupLabels::Numbers(v), GroupLabels::Numbers(n)) => {
                Ok(v.iter().map(|x| n.iter().position(|y| y == x)).collect())
            }
            (GroupLabels::Text(v), GroupLabels::Text(n)) => {
                Ok(v.iter().map(|x| n.iter().position(|y| y == x)).collect())
            }
            _ => Err(Error::new(
                "patworks:preprocessing:GroupLabelType",
                "Use the fitted numeric or text group ID type.",
            )),
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            GroupLabels::Numbers(v) => Value::Array(v.iter().map(|x| Value::Number(*x)).collect()),
            GroupLabels::Text(v) => {
                Value::Array(v.iter().map(|s| Value::String(s.clone())).collect())
            }
        }
    }
}

/// GroupCenter's options.
#[derive(Clone, Debug, PartialEq)]
pub struct GroupCenter {
    /// "centroid": subtract the centroid of the calibration group means from
    /// every row; "within" (default): each row's own group mean.
    pub centroid: bool,
    pub pooled_scale: bool,
    /// An unseen group at transform uses the centroid instead of an error.
    pub unseen_centroid: bool,
}

/// A fitted GroupCenter.
#[derive(Clone, Debug)]
pub struct FittedGroupCenter {
    pub options: GroupCenter,
    /// Sorted distinct calibration groups (`GroupNames`).
    pub group_names: GroupLabels,
    /// One row per group (`GroupMeans`).
    pub group_means: Mat,
    pub group_counts: Vec<usize>,
    /// Unweighted mean of the group means.
    pub centroid: Vec<f64>,
    /// Pooled within-group standard deviation, or ones.
    pub scale: Vec<f64>,
}

impl GroupCenter {
    /// `{ mode, pooledScale, unseenGroup }` (PATworks' names in any case).
    pub fn from_json(value: &Value) -> Result<GroupCenter> {
        let what = "GroupCenter";
        only(value, &["Mode", "PooledScale", "UnseenGroup"], what)?;
        let pooled = match value
            .get_ci("PooledScale")
            .filter(|v| !matches!(v, Value::Null))
        {
            None => false,
            Some(v) => v
                .as_bool()
                .ok_or_else(|| option_error("GroupCenter: PooledScale must be true or false."))?,
        };
        Ok(GroupCenter {
            centroid: member(value, "Mode", "within", &["within", "centroid"], what)? == "centroid",
            pooled_scale: pooled,
            unseen_centroid: member(value, "UnseenGroup", "error", &["error", "centroid"], what)?
                == "centroid",
        })
    }

    pub fn to_json(&self) -> Value {
        let text = |s: &str| Value::String(s.to_string());
        Value::Object(vec![
            (
                "Mode".into(),
                text(if self.centroid { "centroid" } else { "within" }),
            ),
            ("PooledScale".into(), Value::Bool(self.pooled_scale)),
            (
                "UnseenGroup".into(),
                text(if self.unseen_centroid {
                    "centroid"
                } else {
                    "error"
                }),
            ),
        ])
    }

    /// Learn the group means (and pooled scale) from the calibration rows.
    pub fn fit(&self, x: &Mat, labels: &GroupLabels) -> Result<FittedGroupCenter> {
        let (n, p) = (x.rows, x.cols);
        if n == 0 || p == 0 {
            return Err(Error::new(
                "patworks:estimator:EmptyInput",
                "No data to fit.",
            ));
        }
        if labels.len() != n {
            return Err(invalid_labels(&format!(
                "Supply one group label per row: {} labels for {n} rows.",
                labels.len()
            )));
        }
        let names = labels.distinct();
        let codes: Vec<usize> = labels
            .locate(&names)?
            .into_iter()
            .map(Option::unwrap)
            .collect();
        let groups = names.len();
        let mut counts = vec![0usize; groups];
        let mut means = Mat::zeros(groups, p);
        for (i, &g) in codes.iter().enumerate() {
            counts[g] += 1;
            for (m, v) in means.row_mut(g).iter_mut().zip(x.row(i)) {
                *m += v;
            }
        }
        for (g, count) in counts.iter().enumerate() {
            means
                .row_mut(g)
                .iter_mut()
                .for_each(|m| *m /= *count as f64);
        }
        // A channel that repeats one value within a group has that mean there:
        // the rounded one would give it a pooled deviation of about eps.
        let mut first = vec![n; groups];
        let mut varies = vec![false; groups * p];
        for (i, &g) in codes.iter().enumerate() {
            first[g] = first[g].min(i);
            let of_group = &mut varies[g * p..][..p];
            for ((c, v), f) in of_group.iter_mut().zip(x.row(i)).zip(x.row(first[g])) {
                *c |= v != f;
            }
        }
        for (g, &i) in first.iter().enumerate() {
            for ((m, v), varies) in means
                .row_mut(g)
                .iter_mut()
                .zip(x.row(i))
                .zip(&varies[g * p..])
            {
                if !varies {
                    *m = *v;
                }
            }
        }
        let centroid = means.column_means();
        let scale = if self.pooled_scale {
            if n <= groups {
                return Err(Error::new(
                    "patworks:preprocessing:InsufficientRows",
                    "Pooled dispersion requires within-group replication.",
                ));
            }
            let mut squares = vec![0.0; p];
            for (i, &g) in codes.iter().enumerate() {
                for ((s, v), m) in squares.iter_mut().zip(x.row(i)).zip(means.row(g)) {
                    *s += (v - m) * (v - m);
                }
            }
            let root = ((n - groups) as f64).sqrt();
            squares
                .iter()
                .map(|s| match s.sqrt() / root {
                    0.0 => 1.0,
                    v => v,
                })
                .collect()
        } else {
            vec![1.0; p]
        };
        if means.data.iter().chain(&scale).any(|v| !v.is_finite()) {
            return Err(Error::new(
                "patworks:preprocessing:NumericalRange",
                "Group statistics exceed floating-point range.",
            ));
        }
        Ok(FittedGroupCenter {
            options: self.clone(),
            group_names: names,
            group_means: means,
            group_counts: counts,
            centroid,
            scale,
        })
    }
}

impl FittedGroupCenter {
    /// The offset of each row: the centroid, or its group's mean.
    fn offsets(&self, rows: usize, labels: Option<&GroupLabels>) -> Result<Mat> {
        let p = self.centroid.len();
        let mut offset = Mat::zeros(rows, p);
        for i in 0..rows {
            offset.row_mut(i).copy_from_slice(&self.centroid);
        }
        if self.options.centroid {
            return Ok(offset);
        }
        let labels = labels.ok_or_else(|| {
            Error::new(
                "patworks:preprocessing:MissingGroupLabels",
                "Provide one known group ID per row (groups).",
            )
        })?;
        if labels.len() != rows {
            return Err(invalid_labels(&format!(
                "Supply one group label per row: {} labels for {rows} rows.",
                labels.len()
            )));
        }
        let located = labels.locate(&self.group_names)?;
        if let Some(i) = located.iter().position(Option::is_none) {
            if !self.options.unseen_centroid {
                return Err(Error::new(
                    "patworks:preprocessing:UnseenGroup",
                    format!(
                        "A sample belongs to a group absent from calibration: row {i} (0-based)."
                    ),
                ));
            }
        }
        for (i, g) in located.iter().enumerate() {
            if let Some(g) = g {
                offset.row_mut(i).copy_from_slice(self.group_means.row(*g));
            }
        }
        Ok(offset)
    }

    fn check_width(&self, x: &Mat) -> Result<()> {
        if x.cols != self.centroid.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.centroid.len(),
                    x.cols
                ),
            ));
        }
        Ok(())
    }

    /// `(x - offset) / scale`; Mode "within" needs the rows' labels.
    pub fn transform(&self, x: &Mat, labels: Option<&GroupLabels>) -> Result<Mat> {
        self.check_width(x)?;
        let offset = self.offsets(x.rows, labels)?;
        let mut out = x.clone();
        for i in 0..x.rows {
            for ((v, o), s) in out
                .row_mut(i)
                .iter_mut()
                .zip(offset.row(i))
                .zip(&self.scale)
            {
                *v = (*v - o) / s;
            }
        }
        Ok(out)
    }

    /// `y * scale + offset`.
    pub fn inverse_transform(&self, y: &Mat, labels: Option<&GroupLabels>) -> Result<Mat> {
        self.check_width(y)?;
        let offset = self.offsets(y.rows, labels)?;
        let mut out = y.clone();
        for i in 0..y.rows {
            for ((v, o), s) in out
                .row_mut(i)
                .iter_mut()
                .zip(offset.row(i))
                .zip(&self.scale)
            {
                *v = *v * s + o;
            }
        }
        Ok(out)
    }
}

// ------------------------------------------------------------------ FittedImputer

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Strategy {
    Mean,
    Median,
    Constant,
    Interpolate,
}

/// FittedImputer's options.
#[derive(Clone, Debug, PartialEq)]
pub struct ImputerOptions {
    pub strategy: Strategy,
    /// `AllMissing = "constant"`: an entirely missing calibration column (or,
    /// for "interpolate", row) gets `fill_value` instead of an error.
    pub all_missing_constant: bool,
    pub fill_value: f64,
}

const STRATEGIES: [(&str, Strategy); 4] = [
    ("mean", Strategy::Mean),
    ("median", Strategy::Median),
    ("constant", Strategy::Constant),
    ("interpolate", Strategy::Interpolate),
];

impl ImputerOptions {
    /// `{ strategy, allMissing, fillValue }` (PATworks' names in any case).
    pub fn from_json(value: &Value) -> Result<ImputerOptions> {
        let what = "FittedImputer";
        only(value, &["Strategy", "AllMissing", "FillValue"], what)?;
        let names: Vec<&str> = STRATEGIES.iter().map(|(n, _)| *n).collect();
        let strategy = member(value, "Strategy", "mean", &names, what)?;
        let fill_value = match value
            .get_ci("FillValue")
            .filter(|v| !matches!(v, Value::Null))
        {
            None => 0.0,
            Some(v) => v
                .as_f64()
                .filter(|x| x.is_finite())
                .ok_or_else(|| option_error("FittedImputer: FillValue must be a finite number."))?,
        };
        Ok(ImputerOptions {
            strategy: STRATEGIES.iter().find(|(n, _)| *n == strategy).unwrap().1,
            all_missing_constant: member(
                value,
                "AllMissing",
                "error",
                &["error", "constant"],
                what,
            )? == "constant",
            fill_value,
        })
    }

    pub fn to_json(&self) -> Value {
        let text = |s: &str| Value::String(s.to_string());
        let strategy = STRATEGIES
            .iter()
            .find(|(_, s)| *s == self.strategy)
            .unwrap()
            .0;
        Value::Object(vec![
            ("Strategy".into(), text(strategy)),
            (
                "AllMissing".into(),
                text(if self.all_missing_constant {
                    "constant"
                } else {
                    "error"
                }),
            ),
            ("FillValue".into(), Value::Number(self.fill_value)),
        ])
    }
}

/// A fitted imputer.
#[derive(Clone, Debug)]
pub struct FittedImputer {
    pub options: ImputerOptions,
    /// The fill value of each column (empty for "interpolate").
    pub statistics: Vec<f64>,
    /// Missing values of each calibration column.
    pub missing_counts: Vec<usize>,
    /// The axis interpolation uses when the data have none.
    pub axis: Option<Vec<f64>>,
    pub columns: usize,
}

/// PATworks `missingMatrix`: finite or NaN values only.
fn missing_matrix(x: &Mat) -> Result<()> {
    if x.rows == 0 || x.cols == 0 || x.data.iter().any(|v| v.is_infinite()) {
        return Err(Error::new(
            "patworks:preprocessing:InvalidMissingData",
            "Supply a nonempty dense real numeric matrix with finite or NaN entries.",
        ));
    }
    Ok(())
}

/// `interpolationAxis`: the data's axis when it is a finite vector of the
/// width (distinct values required), otherwise `fallback`.
fn interpolation_axis(
    axis: Option<&[f64]>,
    p: usize,
    fallback: Option<&[f64]>,
) -> Result<Option<Vec<f64>>> {
    match axis {
        Some(a) if a.len() == p && a.iter().all(|v| v.is_finite()) => {
            let mut sorted = a.to_vec();
            crate::sort::sort_f64(&mut sorted);
            if sorted.windows(2).any(|w| w[1] <= w[0]) {
                return Err(Error::new(
                    "patworks:preprocessing:InvalidAxis",
                    "Interpolation needs distinct XAxis values.",
                ));
            }
            Ok(Some(a.to_vec()))
        }
        _ => Ok(fallback.map(<[f64]>::to_vec)),
    }
}

/// MATLAB `median` of a non-empty list.
fn median(values: &mut [f64]) -> f64 {
    crate::bias_correction::median(values)
}

impl FittedImputer {
    /// Learn the fill values from the calibration rows (NaN = missing).
    pub fn fit(options: &ImputerOptions, x: &Mat, axis: Option<&[f64]>) -> Result<FittedImputer> {
        missing_matrix(x)?;
        let (n, p) = (x.rows, x.cols);
        let missing_counts: Vec<usize> = (0..p)
            .map(|j| (0..n).filter(|&i| x.get(i, j).is_nan()).count())
            .collect();
        let all_missing: Vec<bool> = missing_counts.iter().map(|c| *c == n).collect();
        let mut fitted_axis = None;
        let statistics = match options.strategy {
            Strategy::Interpolate => {
                fitted_axis = interpolation_axis(axis, p, None)?;
                Vec::new()
            }
            Strategy::Constant => vec![options.fill_value; p],
            Strategy::Mean | Strategy::Median => {
                if all_missing.iter().any(|m| *m) && !options.all_missing_constant {
                    return Err(Error::new(
                        "patworks:preprocessing:AllMissingColumn",
                        "An entirely missing calibration variable needs an explicit constant fallback (allMissing: \"constant\").",
                    ));
                }
                (0..p)
                    .map(|j| {
                        if all_missing[j] {
                            return options.fill_value;
                        }
                        let mut observed: Vec<f64> = (0..n)
                            .map(|i| x.get(i, j))
                            .filter(|v| !v.is_nan())
                            .collect();
                        if options.strategy == Strategy::Mean {
                            observed.iter().sum::<f64>() / observed.len() as f64
                        } else {
                            median(&mut observed)
                        }
                    })
                    .collect()
            }
        };
        Ok(FittedImputer {
            options: options.clone(),
            statistics,
            missing_counts,
            axis: fitted_axis,
            columns: p,
        })
    }

    /// Fill the NaN values of `x` (`axis`: the data's axis, for "interpolate").
    pub fn transform(&self, x: &Mat, axis: Option<&[f64]>) -> Result<Mat> {
        missing_matrix(x)?;
        if x.cols != self.columns {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                "Input width must match the calibrated imputer.",
            ));
        }
        let mut out = x.clone();
        if self.options.strategy != Strategy::Interpolate {
            for i in 0..x.rows {
                for (v, s) in out.row_mut(i).iter_mut().zip(&self.statistics) {
                    if v.is_nan() {
                        *v = *s;
                    }
                }
            }
            return Ok(out);
        }
        let p = x.cols;
        let positions = interpolation_axis(axis, p, self.axis.as_deref())?
            .unwrap_or_else(|| (1..=p).map(|j| j as f64).collect());
        let order = crate::sort::order_by_f64_keys(&positions);
        let sorted: Vec<f64> = order.iter().map(|&j| positions[j]).collect();
        let mut row = vec![0.0; p];
        for i in 0..x.rows {
            if !x.row(i).iter().any(|v| v.is_nan()) {
                continue;
            }
            for (k, &j) in order.iter().enumerate() {
                row[k] = x.get(i, j);
            }
            let observed: Vec<usize> = (0..p).filter(|&k| !row[k].is_nan()).collect();
            match observed.len() {
                0 => {
                    if !self.options.all_missing_constant {
                        return Err(Error::new(
                            "patworks:preprocessing:AllMissingRow",
                            format!("No observed values to interpolate from in row {i} (0-based); use allMissing: \"constant\" to fill it with fillValue."),
                        )
                        .at_row(i));
                    }
                    row.fill(self.options.fill_value);
                }
                1 => {
                    let value = row[observed[0]];
                    row.fill(value);
                }
                _ => {
                    let (first, last) = (observed[0], observed[observed.len() - 1]);
                    let mut next = 0;
                    for k in 0..p {
                        if !row[k].is_nan() {
                            continue;
                        }
                        if k < first {
                            row[k] = row[first];
                        } else if k > last {
                            row[k] = row[last];
                        } else {
                            while observed[next + 1] < k {
                                next += 1;
                            }
                            let (a, b) = (observed[next], observed[next + 1]);
                            let t = (sorted[k] - sorted[a]) / (sorted[b] - sorted[a]);
                            row[k] = row[a] + t * (row[b] - row[a]);
                        }
                    }
                }
            }
            for (k, &j) in order.iter().enumerate() {
                out.data[i * p + j] = row[k];
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_round_trip() {
        let g = GroupCenter::from_json(
            &Value::parse(r#"{"mode":"centroid","pooledScale":true}"#).unwrap(),
        )
        .unwrap();
        assert_eq!(GroupCenter::from_json(&g.to_json()).unwrap(), g);
        let i = ImputerOptions::from_json(
            &Value::parse(r#"{"strategy":"interpolate","fillValue":2}"#).unwrap(),
        )
        .unwrap();
        assert_eq!(ImputerOptions::from_json(&i.to_json()).unwrap(), i);
        assert!(
            ImputerOptions::from_json(&Value::parse(r#"{"strategy":"Mean"}"#).unwrap()).is_err()
        );
        assert!(GroupLabels::from_json(&Value::parse(r#"[1,"a"]"#).unwrap()).is_err());
    }

    #[test]
    fn text_labels_against_numeric_fit_are_refused() {
        let x = Mat::new(2, 1, vec![1.0, 2.0]).unwrap();
        let f = GroupCenter::from_json(&Value::parse("{}").unwrap())
            .unwrap()
            .fit(&x, &GroupLabels::Numbers(vec![1.0, 2.0]))
            .unwrap();
        let err = f
            .transform(&x, Some(&GroupLabels::Text(vec!["1".into(), "2".into()])))
            .unwrap_err();
        assert_eq!(err.id, "patworks:preprocessing:GroupLabelType");
    }
}
