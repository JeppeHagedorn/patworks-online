//! Wave 8: the missing pieces of partly ported steps of
//! `patworks.preprocessing` and `patworks.featureSelection`.
//!
//! - [`inverse_transform`]: PATworks' `inverseTransform` of a fitted
//!   MinMaxScaler, VastScaler, BlockScaler (`ColumnAffine`), PoissonScaler
//!   (`RowFactors` for Dimension "samples"), PQN (the dilution factors) and
//!   FeatureModeScaler (the fiber centres); with [`scale_factors`]
//!   (`PoissonScaler.scaleFactors`) and [`fiber_centers`]
//!   (`FeatureModeScaler.fiberCenters`). PQN's `dilutionFactors` is
//!   [`crate::preprocess::normalization::dilution_factors`].
//! - [`PrepStep`]: GroupCenter, FittedImputer, VIPSelector and SRSelector as
//!   items of a [`crate::supervised_pipeline::Chain`]. GroupCenter and
//!   FittedImputer learn from the rows they are fitted on, so a
//!   cross-validation refits them in every training fold; GroupCenter reads
//!   the rows' group codes (the chain's groups, PATworks'
//!   `Metadata.GroupLabels`) at fit and, in Mode "within", at transform;
//!   FittedImputer accepts NaN (missing) values and passes finite rows on.
//!   VIPSelector and SRSelector hold what they use of a fitted PLS model
//!   (its VIP, or its regression vector) and never refit it: as in PATworks
//!   a cross-validation of a chain with one of them is refused
//!   (`patworks:modelSelection:FittedTemplate`, see
//!   [`PrepStep::holds_fitted_model`]).
//!
//! Group codes stand for the labels: equal codes are one group, and the
//! fitted `GroupNames` are the codes in increasing order (the caller maps
//! them to names).

use crate::bias_correction::median;
use crate::error::{Error, Result};
use crate::feature_selection::{pooled_selectivity_ratios, selectivity_ratios_of};
use crate::fitted_scalers::{
    FittedGroupCenter, FittedImputer, GroupCenter, GroupLabels, ImputerOptions, Strategy,
};
use crate::json::Value;
use crate::matrix::Mat;
use crate::preprocess::portable::{unsupported, Stage};
use crate::preprocess::scalers::{Fit, Location, Scaler};
use crate::preprocess::{Fitted, Step};

// ------------------------------------------------------------------ input checks

fn mismatch(expected: usize, received: usize) -> Error {
    Error::new(
        "patworks:estimator:FeatureMismatch",
        format!("Expected {expected} variables, received {received}."),
    )
}

/// `patworks.internal.matrix` and `validateTransformInput`: finite,
/// nonempty, of the fitted width.
fn check_input(fitted: &Fitted, x: &Mat) -> Result<()> {
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Values must be finite (no NaN or Inf).",
        ));
    }
    if x.rows == 0 || x.cols == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Values must be nonempty.",
        ));
    }
    if x.cols != fitted.columns {
        return Err(mismatch(fitted.columns, x.cols));
    }
    Ok(())
}

fn too_many(what: &str, name: &str) -> Error {
    Error::new(
        "MATLAB:TooManyInputs",
        format!("{name}.inverseTransform takes no {what}."),
    )
}

fn no_method(method: &str, name: &str, owner: &str) -> Error {
    Error::new(
        "MATLAB:noSuchMethodOrField",
        format!("{method} is a method of {owner}, not of {name}."),
    )
}

/// `validateattributes(factors, {'numeric'}, {'column', 'numel', n, 'real',
/// 'finite', 'positive'})`, with its identifiers (`None`: empty, not a column).
fn check_factors(factors: Option<&[f64]>, n: usize, name: &str) -> Result<Vec<f64>> {
    let factors = match factors {
        Some(f) if !f.is_empty() => f,
        _ => {
            return Err(Error::new(
                "MATLAB:expectedColumn",
                format!("{name}: the factors must be a column vector with one value per row."),
            ))
        }
    };
    if factors.len() != n {
        return Err(Error::new(
            "MATLAB:incorrectNumel",
            format!(
                "{name}: expected one factor per row ({n}); got {}.",
                factors.len()
            ),
        ));
    }
    if factors.iter().any(|f| !f.is_finite()) {
        return Err(Error::new(
            "MATLAB:expectedFinite",
            format!("{name}: the factors must be finite."),
        ));
    }
    if factors.iter().any(|f| *f <= 0.0) {
        return Err(Error::new(
            "MATLAB:expectedPositive",
            format!("{name}: the factors must be positive."),
        ));
    }
    Ok(factors.to_vec())
}

// ------------------------------------------------------------------ fibers

/// The column-major unfolding of a row into an array of `shape` along
/// 1-based dimension `mode` (`TensorOps.unfold` of FeatureModeScaler):
/// fiber `f` of a row holds variables `bases[f] + l * stride`, l = 0..levels.
struct Fibers {
    stride: usize,
    levels: usize,
    bases: Vec<usize>,
}

impl Fibers {
    fn new(shape: &[usize], mode: usize) -> Fibers {
        let stride: usize = shape[..mode - 1].iter().product();
        let levels = shape[mode - 1];
        let p: usize = shape.iter().product();
        Fibers {
            stride,
            levels,
            bases: (0..p)
                .filter(|j| (j / stride).is_multiple_of(levels))
                .collect(),
        }
    }

    /// The scaled fibers' locations: rows x fibers (`fiberCenters`).
    fn centers(&self, x: &Mat, scale: &[f64], center: Location) -> Mat {
        let mut out = Mat::zeros(x.rows, self.bases.len());
        let mut fiber = vec![0.0; self.levels];
        for i in 0..x.rows {
            let row = x.row(i);
            for (f, &base) in self.bases.iter().enumerate() {
                for (l, v) in fiber.iter_mut().enumerate() {
                    *v = row[base + l * self.stride] / scale[l];
                }
                let location = match center {
                    Location::None => 0.0,
                    Location::Mean => fiber.iter().sum::<f64>() / self.levels as f64,
                    Location::Median => median(&fiber),
                };
                out.row_mut(i)[f] = location;
            }
        }
        out
    }
}

// ------------------------------------------------------------------ inverse transforms

/// PATworks `inverseTransform` of a fitted scaler step: the spectra in the
/// step's input units. `factors`: PoissonScaler's `RowFactors` (Dimension
/// "samples") or PQN's dilution factors, one per row of `y`; `centers`:
/// FeatureModeScaler's fiber centres (rows x fibers, as [`fiber_centers`]
/// returns them), needed unless its Center is "none". MinMaxScaler's Clip is
/// not undone (clipped values stay at the limits' preimage), as in PATworks.
pub fn inverse_transform(
    fitted: &Fitted,
    y: &Mat,
    factors: Option<&[f64]>,
    centers: Option<&Mat>,
) -> Result<Mat> {
    let name = fitted.step.name();
    let (Step::Scaler(scaler), Some(fit)) = (&fitted.step, fitted.scaler_fit()) else {
        return Err(no_method(
            "inverseTransform",
            name,
            "MinMaxScaler, VastScaler, BlockScaler, PoissonScaler, PQN and FeatureModeScaler",
        ));
    };
    let takes_factors = matches!(scaler, Scaler::Poisson { .. } | Scaler::Pqn { .. });
    if factors.is_some() && !takes_factors {
        return Err(too_many("factors", name));
    }
    if centers.is_some() && !matches!(scaler, Scaler::FeatureMode { .. }) {
        return Err(too_many("fiber centers", name));
    }
    if matches!(scaler, Scaler::Pqn { .. }) && factors.is_none() {
        return Err(Error::new(
            "MATLAB:minrhs",
            "PQN.inverseTransform needs the dilution factors (dilutionFactors of the original spectra).",
        ));
    }
    check_input(fitted, y)?;
    let mut out = y.clone();
    match (scaler, fit) {
        (_, Fit::MinMax { scale, offset, .. }) => {
            for i in 0..y.rows {
                for ((v, s), o) in out.row_mut(i).iter_mut().zip(scale).zip(offset) {
                    *v = (*v - o) / s;
                }
            }
        }
        (_, Fit::Columns { center, scale }) => {
            for i in 0..y.rows {
                for ((v, s), c) in out.row_mut(i).iter_mut().zip(scale).zip(center) {
                    *v = *v * s + c;
                }
            }
        }
        (_, Fit::Divide(scale)) => {
            // `~isempty(RowFactors)`: an empty list is the default, absent.
            if factors.is_some_and(|f| !f.is_empty()) {
                return Err(Error::new(
                    "patworks:preprocessing:UnexpectedRowFactors",
                    "Variable-mode inverse uses its stored column factors.",
                ));
            }
            for i in 0..y.rows {
                for (v, s) in out.row_mut(i).iter_mut().zip(scale) {
                    *v *= s;
                }
            }
        }
        (_, Fit::PoissonRows { .. }) | (_, Fit::Pqn { .. }) => {
            let factors = check_factors(factors, y.rows, name)?;
            for (i, f) in factors.iter().enumerate() {
                out.row_mut(i).iter_mut().for_each(|v| *v *= f);
            }
        }
        (
            _,
            Fit::FeatureMode {
                shape,
                mode,
                center,
                scale,
            },
        ) => {
            let fibers = Fibers::new(shape, *mode);
            // `~isempty(centers) || Center ~= "none"`: empty centers are the
            // default, absent (and refused below unless Center is "none").
            let add = match centers {
                Some(c) if c.rows * c.cols > 0 => Some(c),
                _ if *center != Location::None => {
                    return Err(Error::new(
                        "MATLAB:incorrectSize",
                        format!(
                            "FeatureModeScaler.inverseTransform needs the fiber centers ({} x {}) of the original spectra (fiberCenters).",
                            y.rows,
                            fibers.bases.len()
                        ),
                    ))
                }
                _ => None,
            };
            if let Some(c) = add {
                if c.rows != y.rows || c.cols != fibers.bases.len() {
                    return Err(Error::new(
                        "MATLAB:incorrectSize",
                        format!(
                            "The fiber centers must be {} x {} (rows x fibers); got {} x {}.",
                            y.rows,
                            fibers.bases.len(),
                            c.rows,
                            c.cols
                        ),
                    ));
                }
                if !c.is_finite() {
                    return Err(Error::new(
                        "MATLAB:expectedFinite",
                        "The fiber centers must be finite.",
                    ));
                }
            }
            for i in 0..y.rows {
                let row = out.row_mut(i);
                for (f, &base) in fibers.bases.iter().enumerate() {
                    let offset = add.map_or(0.0, |c| c.get(i, f));
                    for (l, s) in scale.iter().enumerate().take(fibers.levels) {
                        let j = base + l * fibers.stride;
                        row[j] = (row[j] + offset) * s;
                    }
                }
            }
        }
        _ => {
            return Err(no_method(
                "inverseTransform",
                name,
                "MinMaxScaler, VastScaler, BlockScaler, PoissonScaler, PQN and FeatureModeScaler",
            ))
        }
    }
    Ok(out)
}

/// `PoissonScaler.scaleFactors`: the divisors, per variable (one value per
/// column, Dimension "variables") or per row of `x` (Dimension "samples").
pub fn scale_factors(fitted: &Fitted, x: &Mat) -> Result<Vec<f64>> {
    let name = fitted.step.name();
    match (&fitted.step, fitted.scaler_fit()) {
        (Step::Scaler(Scaler::Poisson { .. }), Some(Fit::Divide(scale))) => {
            check_input(fitted, x)?;
            Ok(scale.clone())
        }
        (Step::Scaler(Scaler::Poisson { .. }), Some(Fit::PoissonRows { offset })) => {
            check_input(fitted, x)?;
            (0..x.rows)
                .map(|i| {
                    let level = (x.row(i).iter().sum::<f64>() / x.cols as f64).abs();
                    let divisor = level.sqrt().hypot(offset.sqrt());
                    if !divisor.is_finite() {
                        return Err(Error::new(
                            "patworks:preprocessing:NumericalRange",
                            format!(
                                "Poisson divisors exceed floating-point range: row {i} (0-based)."
                            ),
                        ));
                    }
                    Ok(if divisor == 0.0 { 1.0 } else { divisor })
                })
                .collect()
        }
        _ => Err(no_method("scaleFactors", name, "PoissonScaler")),
    }
}

/// `FeatureModeScaler.fiberCenters`: the location of every scaled fiber,
/// rows x fibers (fibers in MATLAB's unfolding order).
pub fn fiber_centers(fitted: &Fitted, x: &Mat) -> Result<Mat> {
    match fitted.scaler_fit() {
        Some(Fit::FeatureMode {
            shape,
            mode,
            center,
            scale,
        }) => {
            check_input(fitted, x)?;
            Ok(Fibers::new(shape, *mode).centers(x, scale, *center))
        }
        _ => Err(no_method(
            "fiberCenters",
            fitted.step.name(),
            "FeatureModeScaler",
        )),
    }
}

// ------------------------------------------------------------------ chain steps

/// The step names of this module, in PATworks' spelling.
pub const NAMES: [&str; 4] = ["GroupCenter", "FittedImputer", "VIPSelector", "SRSelector"];

/// The name of a step object of this module (`step`, `op` or `kind`, any
/// case, with or without the package prefix), or `None`.
pub fn step_name(value: &Value) -> Option<&'static str> {
    let raw = ["step", "op", "kind"]
        .iter()
        .find_map(|k| value.get_ci(k).and_then(Value::as_str))?;
    let name = raw
        .strip_prefix("patworks.preprocessing.")
        .or_else(|| raw.strip_prefix("patworks.featureSelection."))
        .unwrap_or(raw);
    NAMES.into_iter().find(|n| n.eq_ignore_ascii_case(name))
}

/// A chain item of this module.
#[derive(Clone, Debug, PartialEq)]
pub enum PrepStep {
    GroupCenter(GroupCenter),
    Imputer(ImputerOptions),
    /// VIPSelector: the model's VIP (`FeatureScores`, NaN kept); VIP reads
    /// no data, so only the width of the rows is checked at fit.
    Vip {
        threshold: f64,
        scores: Vec<f64>,
    },
    /// SRSelector: the model's regression vectors (`Estimator.Coef`, q x p;
    /// JSON has a plain list for one, a list of lists for several); the ratios
    /// are computed on the rows it is fitted on. `rank`: as in
    /// [`crate::feature_selection::pooled_selectivity_ratios`].
    Sr {
        threshold: f64,
        center: bool,
        coef: Mat,
        rank: Option<usize>,
    },
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new("patworks:preprocessing:InvalidOption", message)
}

/// The step's options without its name keys.
fn options_of(value: &Value) -> Value {
    Value::Object(
        value
            .members()
            .iter()
            .filter(|(k, _)| {
                !["step", "op", "kind", "version"]
                    .iter()
                    .any(|n| n.eq_ignore_ascii_case(k))
            })
            .cloned()
            .collect(),
    )
}

/// `{mustBeNumeric, mustBeReal, mustBeNonnegative}` and the NaN check of
/// the selectors' Threshold (default 1): a negative one fails the
/// arguments-block validator first (MATLAB:validators:mustBeNonnegative);
/// NaN, which JSON writes as null, is InvalidThreshold.
fn invalid_threshold() -> Error {
    Error::new(
        "patworks:featureSelection:InvalidThreshold",
        "Threshold must be nonnegative.",
    )
}

fn threshold_of(o: &Value, what: &str) -> Result<f64> {
    match o.get_ci("Threshold") {
        None => Ok(1.0),
        Some(Value::Number(t)) if *t >= 0.0 => Ok(*t),
        Some(Value::Number(t)) if t.is_nan() => Err(invalid_threshold()),
        Some(Value::Null) => Err(invalid_threshold()),
        Some(Value::Number(_)) => Err(Error::new(
            "MATLAB:validators:mustBeNonnegative",
            format!("{what}: Threshold must be nonnegative."),
        )),
        Some(other) => Err(Error::new(
            "MATLAB:validators:mustBeNumeric",
            format!(
                "{what}: Threshold must be a number; got {}.",
                other.to_json()
            ),
        )),
    }
}

fn no_model(key: &str, what: &str) -> Error {
    Error::new(
        "patworks:featureSelection:InvalidModel",
        format!("{what} needs a fitted PLS model: give the fitted pipeline (its {key} are what the step keeps of it)."),
    )
}

/// A numeric list (null read as NaN, as JSON writes NaN).
fn numbers(items: Option<&Value>, key: &str, what: &str) -> Result<Vec<f64>> {
    let items = items
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
        .ok_or_else(|| no_model(key, what))?;
    items
        .iter()
        .map(|v| match v {
            Value::Number(x) => Ok(*x),
            Value::Null => Ok(f64::NAN),
            _ => Err(no_model(key, what)),
        })
        .collect()
}

/// SRSelector's Coef: a numeric list, or one list of the same length for each
/// response.
fn regression_vectors(o: &Value) -> Result<Mat> {
    let (key, what) = ("Coef", "SRSelector");
    let given = o.get_ci(key);
    let rows = match given.and_then(Value::as_array) {
        Some(lists) if lists.iter().any(|v| v.as_array().is_some()) => lists
            .iter()
            .map(|v| numbers(Some(v), key, what))
            .collect::<Result<Vec<_>>>()?,
        _ => vec![numbers(given, key, what)?],
    };
    let cols = rows[0].len();
    if rows.iter().any(|row| row.len() != cols) {
        return Err(no_model(key, what));
    }
    Mat::new(rows.len(), cols, rows.concat())
}

fn only(o: &Value, keys: &[&str], what: &str) -> Result<()> {
    for (key, _) in o.members() {
        if !keys.iter().any(|k| k.eq_ignore_ascii_case(key)) {
            return Err(invalid(format!(
                "{what} takes no option \"{key}\" (it takes {}).",
                keys.join(", ")
            )));
        }
    }
    Ok(())
}

impl PrepStep {
    /// Parse a step object of this module.
    pub fn from_json(value: &Value) -> Result<PrepStep> {
        let o = options_of(value);
        match step_name(value) {
            Some("GroupCenter") => GroupCenter::from_json(&o).map(PrepStep::GroupCenter),
            Some("FittedImputer") => ImputerOptions::from_json(&o).map(PrepStep::Imputer),
            Some("VIPSelector") => {
                only(&o, &["Threshold", "FeatureScores"], "VIPSelector")?;
                Ok(PrepStep::Vip {
                    threshold: threshold_of(&o, "VIPSelector")?,
                    scores: numbers(o.get_ci("FeatureScores"), "FeatureScores", "VIPSelector")?,
                })
            }
            Some("SRSelector") => {
                only(&o, &["Threshold", "Center", "Coef", "Rank"], "SRSelector")?;
                let center = match o.get_ci("Center").filter(|v| !matches!(v, Value::Null)) {
                    None => true,
                    Some(v) => v
                        .as_bool()
                        .ok_or_else(|| invalid("SRSelector: Center must be true or false."))?,
                };
                let threshold = threshold_of(&o, "SRSelector")?;
                let coef = regression_vectors(&o)?;
                let rank = match o.get_ci("Rank").filter(|v| !matches!(v, Value::Null)) {
                    None => None,
                    Some(Value::Number(r)) if r.fract() == 0.0 && (0.0..=coef.rows as f64).contains(r) => {
                        Some(*r as usize)
                    }
                    Some(other) => {
                        return Err(invalid(format!(
                            "SRSelector: Rank must be a whole number from 0 to {}, the regression vectors in Coef; got {}.",
                            coef.rows,
                            other.to_json()
                        )))
                    }
                };
                Ok(PrepStep::Sr {
                    threshold,
                    center,
                    coef,
                    rank,
                })
            }
            _ => Err(invalid(
                "Not a GroupCenter, FittedImputer, VIPSelector or SRSelector step.",
            )),
        }
    }

    /// PATworks' class name.
    pub fn name(&self) -> &'static str {
        match self {
            PrepStep::GroupCenter(_) => "GroupCenter",
            PrepStep::Imputer(_) => "FittedImputer",
            PrepStep::Vip { .. } => "VIPSelector",
            PrepStep::Sr { .. } => "SRSelector",
        }
    }

    /// Every option resolved, as a recipe records it.
    pub fn to_json(&self) -> Value {
        let list = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        let mut members = vec![("step".to_string(), Value::String(self.name().into()))];
        match self {
            PrepStep::GroupCenter(g) => members.extend(g.to_json().members().iter().cloned()),
            PrepStep::Imputer(i) => members.extend(i.to_json().members().iter().cloned()),
            PrepStep::Vip { threshold, scores } => {
                members.push(("Threshold".into(), Value::Number(*threshold)));
                members.push(("FeatureScores".into(), list(scores)));
            }
            PrepStep::Sr {
                threshold,
                center,
                coef,
                rank,
            } => {
                members.push(("Threshold".into(), Value::Number(*threshold)));
                members.push(("Center".into(), Value::Bool(*center)));
                let vectors = if coef.rows == 1 {
                    list(&coef.data)
                } else {
                    Value::Array((0..coef.rows).map(|k| list(coef.row(k))).collect())
                };
                members.push(("Coef".into(), vectors));
                if let Some(rank) = rank {
                    members.push(("Rank".into(), Value::Number(*rank as f64)));
                }
            }
        }
        Value::Object(members)
    }

    /// VIPSelector and SRSelector: they hold a model fitted on all its data,
    /// so a cross-validation of a chain with them would leak.
    pub fn holds_fitted_model(&self) -> bool {
        matches!(self, PrepStep::Vip { .. } | PrepStep::Sr { .. })
    }

    /// Whether the step accepts NaN (missing) values (FittedImputer).
    pub fn accepts_missing(&self) -> bool {
        matches!(self, PrepStep::Imputer(_))
    }

    /// Fit on the rows `x` (with their group codes and the chain's axis at
    /// this step) and transform them.
    pub fn fit(
        &self,
        x: &Mat,
        groups: Option<&[usize]>,
        axis: Option<&[f64]>,
    ) -> Result<(FittedPrep, Mat)> {
        let fitted = match self {
            PrepStep::GroupCenter(g) => {
                let codes = groups.ok_or_else(missing_groups)?;
                FittedPrep::GroupCenter(g.fit(x, &labels(codes))?)
            }
            PrepStep::Imputer(options) => FittedPrep::Imputer {
                fitted: FittedImputer::fit(options, x, axis)?,
                axis: axis.map(<[f64]>::to_vec),
            },
            PrepStep::Vip { threshold, scores } => {
                if x.cols != scores.len() {
                    return Err(Error::new(
                        "patworks:estimator:FeatureMismatch",
                        format!(
                            "X must have the final PLS model predictor width ({}); it has {} variables here.",
                            scores.len(),
                            x.cols
                        ),
                    ));
                }
                FittedPrep::select("VIPSelector", scores.clone(), *threshold)
            }
            PrepStep::Sr {
                threshold,
                center,
                coef,
                rank,
            } => {
                if x.cols != coef.cols {
                    return Err(Error::new(
                        "patworks:estimator:FeatureMismatch",
                        format!(
                            "X must have the final PLS model predictor width ({}); it has {} variables here.",
                            coef.cols,
                            x.cols
                        ),
                    ));
                }
                let scores = if coef.rows == 1 {
                    selectivity_ratios_of(&coef.data, x, *center)?
                } else {
                    pooled_selectivity_ratios(coef, x, *center, *rank)?
                };
                FittedPrep::select("SRSelector", scores, *threshold)
            }
        };
        let out = fitted.transform(x, groups)?;
        Ok((fitted, out))
    }
}

fn missing_groups() -> Error {
    Error::new(
        "patworks:preprocessing:MissingGroupLabels",
        "GroupCenter needs one group per row (the dataset's groups).",
    )
}

fn labels(codes: &[usize]) -> GroupLabels {
    GroupLabels::Numbers(codes.iter().map(|&c| c as f64).collect())
}

/// A fitted selector: its kind, mask, scores and kept positions.
pub type Selected<'a> = (&'static str, &'a [bool], &'a [f64], &'a [usize]);

/// A fitted item of this module.
#[derive(Clone, Debug)]
pub enum FittedPrep {
    GroupCenter(FittedGroupCenter),
    Imputer {
        fitted: FittedImputer,
        /// The chain's axis at fit, for "interpolate" at transform.
        axis: Option<Vec<f64>>,
    },
    /// VIPSelector or SRSelector: scores, the kept positions.
    Select {
        kind: &'static str,
        scores: Vec<f64>,
        mask: Vec<bool>,
        positions: Vec<usize>,
    },
}

impl FittedPrep {
    /// This item as a stage of an exported model (PATworks
    /// `io.internal.exportPlan` and `exportRowStage`).
    pub fn portable_stage(&self, position: usize) -> Result<Stage> {
        match self {
            FittedPrep::GroupCenter(g) if g.options.centroid => Stage::Scale {
                center: g.centroid.clone(),
                scale: g.scale.clone(),
            },
            FittedPrep::GroupCenter(_) => {
                return Err(unsupported(
                    position,
                    "GroupCenter",
                    "Within-group centering requires a group ID for each row.",
                ))
            }
            FittedPrep::Imputer { fitted, .. } => {
                if position != 1 || fitted.options.strategy == Strategy::Interpolate {
                    return Err(unsupported(
                        position,
                        "FittedImputer",
                        "Use a mean, median or constant imputer as the first step for missing numeric channels.",
                    ));
                }
                Stage::Impute(fitted.statistics.clone())
            }
            FittedPrep::Select { positions, .. } => Stage::Select(positions.clone()),
        }
        .checked()
    }

    fn select(kind: &'static str, scores: Vec<f64>, threshold: f64) -> FittedPrep {
        // Strictly above; a NaN score is never kept.
        let mask: Vec<bool> = scores.iter().map(|s| *s > threshold).collect();
        let positions = (0..mask.len()).filter(|&j| mask[j]).collect();
        FittedPrep::Select {
            kind,
            scores,
            mask,
            positions,
        }
    }

    /// The kept positions of a selector (`None` for the others).
    pub fn selected(&self) -> Option<Selected<'_>> {
        match self {
            FittedPrep::Select {
                kind,
                scores,
                mask,
                positions,
            } => Some((kind, mask, scores, positions)),
            _ => None,
        }
    }

    /// Apply to rows of the fitted width (`groups`: their group codes, which
    /// GroupCenter in Mode "within" needs).
    pub fn transform(&self, x: &Mat, groups: Option<&[usize]>) -> Result<Mat> {
        match self {
            FittedPrep::GroupCenter(g) => {
                let codes = groups.map(labels);
                g.transform(x, codes.as_ref())
            }
            FittedPrep::Imputer { fitted, axis } => fitted.transform(x, axis.as_deref()),
            FittedPrep::Select {
                mask, positions, ..
            } => {
                if x.cols != mask.len() {
                    return Err(mismatch(mask.len(), x.cols));
                }
                let mut out = Mat::zeros(x.rows, positions.len());
                for i in 0..x.rows {
                    let row = x.row(i);
                    for (o, &j) in out.row_mut(i).iter_mut().zip(positions) {
                        *o = row[j];
                    }
                }
                Ok(out)
            }
        }
    }

    /// What the step learned, as JSON (`kind` and its fitted properties;
    /// GroupCenter's `groupNames` are the group codes).
    pub fn to_json(&self) -> Value {
        let list = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        let counts =
            |v: &[usize]| Value::Array(v.iter().map(|x| Value::Number(*x as f64)).collect());
        let text = |s: &str| Value::String(s.to_string());
        match self {
            FittedPrep::GroupCenter(g) => Value::Object(vec![
                ("kind".into(), text("GroupCenter")),
                ("groupNames".into(), g.group_names.to_json()),
                ("groupCounts".into(), counts(&g.group_counts)),
                (
                    "groupMeans".into(),
                    Value::Array(
                        (0..g.group_means.rows)
                            .map(|k| list(g.group_means.row(k)))
                            .collect(),
                    ),
                ),
                ("centroid".into(), list(&g.centroid)),
                ("scale".into(), list(&g.scale)),
            ]),
            FittedPrep::Imputer { fitted, .. } => Value::Object(vec![
                ("kind".into(), text("FittedImputer")),
                ("statistics".into(), list(&fitted.statistics)),
                ("missingCounts".into(), counts(&fitted.missing_counts)),
            ]),
            FittedPrep::Select { kind, scores, .. } => Value::Object(vec![
                ("kind".into(), text(kind)),
                ("scores".into(), list(scores)),
            ]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(json: &str) -> PrepStep {
        PrepStep::from_json(&Value::parse(json).unwrap()).unwrap()
    }

    #[test]
    fn steps_round_trip() {
        for json in [
            r#"{"step":"GroupCenter","mode":"centroid","pooledScale":true}"#,
            r#"{"op":"FittedImputer","strategy":"median"}"#,
            r#"{"op":"VIPSelector","threshold":0.5,"featureScores":[1,null,2]}"#,
            r#"{"op":"SRSelector","center":false,"coef":[1,2]}"#,
            r#"{"op":"SRSelector","coef":[[1,2],[-1,-2]],"rank":1}"#,
        ] {
            let s = step(json);
            assert_eq!(
                PrepStep::from_json(&s.to_json())
                    .unwrap()
                    .to_json()
                    .to_json(),
                s.to_json().to_json()
            );
        }
        // mustBeNonnegative fires before the NaN check (VIPSelector.m:70-76).
        let bad =
            Value::parse(r#"{"op":"VIPSelector","threshold":-1,"featureScores":[1]}"#).unwrap();
        assert_eq!(
            PrepStep::from_json(&bad).unwrap_err().id,
            "MATLAB:validators:mustBeNonnegative"
        );
        let bad = Value::parse(r#"{"op":"SRSelector","threshold":null,"coef":[1]}"#).unwrap();
        assert_eq!(
            PrepStep::from_json(&bad).unwrap_err().id,
            "patworks:featureSelection:InvalidThreshold"
        );
        for bad in [
            r#"{"op":"SRSelector"}"#,
            r#"{"op":"SRSelector","coef":[[1,2],[3]]}"#,
            r#"{"op":"SRSelector","coef":[[1,2],3]}"#,
            r#"{"op":"SRSelector","coef":[[],[]]}"#,
        ] {
            assert_eq!(
                PrepStep::from_json(&Value::parse(bad).unwrap())
                    .unwrap_err()
                    .id,
                "patworks:featureSelection:InvalidModel",
                "{bad}"
            );
        }
        for rank in ["-1", "1.5", "3", "true"] {
            let bad = format!(r#"{{"op":"SRSelector","coef":[[1,2],[3,4]],"rank":{rank}}}"#);
            assert_eq!(
                PrepStep::from_json(&Value::parse(&bad).unwrap())
                    .unwrap_err()
                    .id,
                "patworks:preprocessing:InvalidOption",
                "{bad}"
            );
        }
    }

    #[test]
    fn group_center_needs_groups_and_refuses_unseen() {
        let x = Mat::new(4, 2, vec![1.0, 3.0, 3.0, 1.0, 5.0, 11.0, 7.0, 13.0]).unwrap();
        let s = step(r#"{"step":"GroupCenter"}"#);
        assert_eq!(
            s.fit(&x, None, None).unwrap_err().id,
            "patworks:preprocessing:MissingGroupLabels"
        );
        let (fitted, out) = s.fit(&x, Some(&[0, 0, 1, 1]), None).unwrap();
        assert_eq!(out.data, vec![-1.0, 1.0, 1.0, -1.0, -1.0, -1.0, 1.0, 1.0]);
        let q = Mat::new(2, 2, vec![7.0, 13.0, 4.0, 1.0]).unwrap();
        // PATworks withinGroupCenterPreservesKnownOffsets: [1 1; 2 -1]
        assert_eq!(
            fitted.transform(&q, Some(&[1, 0])).unwrap().data,
            vec![1.0, 1.0, 2.0, -1.0]
        );
        assert_eq!(
            fitted.transform(&q, Some(&[2, 0])).unwrap_err().id,
            "patworks:preprocessing:UnseenGroup"
        );
    }
}
