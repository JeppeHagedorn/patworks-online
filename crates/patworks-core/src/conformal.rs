//! Split conformal prediction intervals:
//! `+patworks/+regression/SplitConformalRegressor.m`.
//!
//! The point model is fitted by the caller (the JavaScript pipeline); this
//! module draws the hold-out split (`makeSplits(Method="holdout")` on
//! MATLAB's mt19937ar stream), turns the calibration residuals into sorted
//! scores and reads the finite-sample quantile:
//!
//! - marginal: score `|y - yhat|` per response;
//! - joint: `max_k |y_k - yhat_k| / sd_k` over responses, with `sd_k` the
//!   standard deviation (n - 1) of the proper-training responses (1 when it
//!   is zero or not finite); widths are the quantile times `sd_k`;
//! - with calibration groups, one score per group: the largest of its rows.
//!
//! For coverage `c` and `m` calibration scores the interval half-width is
//! the `ceil((m + 1) c)`-th smallest score, infinite when that rank exceeds
//! `m` (Papadopoulos et al. 2002; Lei et al. 2018). The guarantee
//! `P(y in interval) >= c` holds when the calibration rows (or groups) and
//! the new sample are exchangeable.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::permutation::randperm;

/// MATLAB's `round` (half away from zero).
fn round_half_away(x: f64) -> f64 {
    x.round()
}

/// The hold-out split of `makeSplits(n, Method="holdout",
/// TestFraction=fraction, Seed=seed, Groups=groups)`: `(train, test)` row
/// indices, ascending, 0-based. `groups` holds a 0-based unit code per row
/// in order of first appearance (`unique(groups, 'stable')`), or `None`.
pub fn holdout_split(
    n: usize,
    fraction: f64,
    seed: u32,
    groups: Option<&[usize]>,
) -> Result<(Vec<usize>, Vec<usize>)> {
    if !(fraction > 0.0 && fraction < 1.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBeLessThan",
            "CalibrationFraction must lie between 0 and 1 (exclusive).",
        ));
    }
    let units: Vec<usize> = match groups {
        Some(codes) => {
            if codes.len() != n {
                return Err(Error::new(
                    "patworks:modelSelection:InvalidSplitSettings",
                    "Groups must contain one numeric or text label per sample.",
                ));
            }
            codes.to_vec()
        }
        None => (0..n).collect(),
    };
    let unit_count = units.iter().map(|u| u + 1).max().unwrap_or(0);
    if unit_count < 2 {
        return Err(Error::new(
            "patworks:modelSelection:InvalidSplitSettings",
            "Holdout splitting requires at least two distinct samples or groups.",
        ));
    }
    let number = (round_half_away(fraction * unit_count as f64) as usize)
        .min(unit_count - 1)
        .max(1);
    let mut stream = Mt19937::matlab(seed);
    let order = randperm(&mut stream, unit_count);
    let mut chosen = vec![false; unit_count];
    for &unit in &order[..number] {
        chosen[unit] = true;
    }
    let (mut train, mut test) = (Vec::new(), Vec::new());
    for (row, &unit) in units.iter().enumerate() {
        if chosen[unit] {
            test.push(row);
        } else {
            train.push(row);
        }
    }
    Ok((train, test))
}

/// How the calibration residuals become scores.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Marginal,
    Joint,
}

impl Method {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "marginal" => Ok(Method::Marginal),
            "joint" => Ok(Method::Joint),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                "Method must be \"marginal\" or \"joint\".",
            )),
        }
    }
}

/// A calibrated conformal model (the point model is the caller's).
#[derive(Clone, Debug, PartialEq)]
pub struct Calibration {
    pub method: Method,
    /// count x columns, each column ascending (one column for "joint").
    pub scores: Mat,
    /// Number of scores (calibration rows or groups).
    pub count: usize,
    /// Whether the scores are per group.
    pub grouped: bool,
    /// One scale per response (ones for "marginal").
    pub scale: Vec<f64>,
    pub num_training_rows: usize,
    pub num_calibration_rows: usize,
}

/// The interval of `predictInterval`: quantile rank and per-response
/// half-widths (infinite when the rank exceeds the number of scores).
#[derive(Clone, Debug, PartialEq)]
pub struct Quantile {
    pub coverage: f64,
    /// 1-based, as PATworks reports `QuantileRank`.
    pub rank: usize,
    /// Score quantile per score column (in SD units for "joint").
    pub quantiles: Vec<f64>,
    /// Half-width per response, `quantile .* scale`.
    pub widths: Vec<f64>,
    pub unbounded: bool,
}

fn column_std(y: &Mat, j: usize) -> f64 {
    let n = y.rows;
    if n < 2 {
        return f64::NAN;
    }
    let mean = (0..n).map(|i| y.get(i, j)).sum::<f64>() / n as f64;
    ((0..n).map(|i| (y.get(i, j) - mean).powi(2)).sum::<f64>() / (n - 1) as f64).sqrt()
}

/// `fitCalibration` after the point model's predictions of the calibration
/// rows: `y_train` (rows x q) gives the joint scale, `y_cal` and
/// `predicted` (m x q) the residuals; `groups` a 0-based code per
/// calibration row (any order of codes) or `None`.
pub fn calibrate(
    method: Method,
    y_train: &Mat,
    y_cal: &Mat,
    predicted: &Mat,
    groups: Option<&[usize]>,
) -> Result<Calibration> {
    let q = y_train.cols;
    if y_cal.cols != q || predicted.cols != q || predicted.rows != y_cal.rows {
        return Err(Error::new(
            "patworks:regression:ConformalPrediction",
            "The point estimator must return a finite real numeric samples-by-targets matrix.",
        ));
    }
    if y_train.rows == 0 || y_cal.rows == 0 || q == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Proper training and calibration rows must be nonempty.",
        ));
    }
    if !predicted.is_finite() {
        return Err(Error::new(
            "patworks:regression:ConformalPrediction",
            "The point estimator must return a finite real numeric samples-by-targets matrix.",
        ));
    }
    let mut scale = vec![1.0; q];
    if method == Method::Joint {
        for (j, s) in scale.iter_mut().enumerate() {
            let sd = column_std(y_train, j);
            if sd.is_finite() && sd > 0.0 {
                *s = sd;
            }
        }
    }
    let m = y_cal.rows;
    let width = if method == Method::Joint { 1 } else { q };
    let mut scores = Mat::zeros(m, width);
    for i in 0..m {
        let mut joint = f64::NEG_INFINITY;
        for j in 0..q {
            let s = (y_cal.get(i, j) - predicted.get(i, j)).abs() / scale[j];
            if !s.is_finite() {
                return Err(Error::new(
                    "patworks:regression:ConformalNumerics",
                    "Calibration residuals overflowed; rescale the response units.",
                ));
            }
            if method == Method::Joint {
                joint = joint.max(s);
            } else {
                scores.data[i * width + j] = s;
            }
        }
        if method == Method::Joint {
            scores.data[i] = joint;
        }
    }
    let grouped = groups.is_some();
    if let Some(codes) = groups {
        if codes.len() != m {
            return Err(Error::new(
                "patworks:regression:WorkflowGroups",
                "Supply one calibration group per calibration row.",
            ));
        }
        let count = codes.iter().map(|c| c + 1).max().unwrap_or(0);
        let mut grouped = Mat::new(count, width, vec![f64::NEG_INFINITY; count * width])?;
        for (i, &g) in codes.iter().enumerate() {
            for j in 0..width {
                let v = scores.get(i, j);
                let cell = &mut grouped.data[g * width + j];
                if v > *cell {
                    *cell = v;
                }
            }
        }
        // accumarray gives 0 to a code that does not occur.
        for v in grouped.data.iter_mut() {
            if *v == f64::NEG_INFINITY {
                *v = 0.0;
            }
        }
        scores = grouped;
    }
    let count = scores.rows;
    for j in 0..width {
        let mut column = scores.column(j);
        crate::sort::sort_f64(&mut column);
        for (i, v) in column.into_iter().enumerate() {
            scores.data[i * width + j] = v;
        }
    }
    Ok(Calibration {
        method,
        scores,
        count,
        grouped,
        scale,
        num_training_rows: y_train.rows,
        num_calibration_rows: m,
    })
}

impl Calibration {
    /// The quantile of `predictInterval` at `coverage` (0 < c < 1).
    pub fn quantile(&self, coverage: f64) -> Result<Quantile> {
        if !(coverage > 0.0 && coverage < 1.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeLessThan",
                "Coverage must lie between 0 and 1 (exclusive).",
            ));
        }
        let rank = ((self.count + 1) as f64 * coverage).ceil() as usize;
        let width = self.scores.cols;
        let quantiles: Vec<f64> = if rank > self.count {
            vec![f64::INFINITY; width]
        } else {
            (0..width).map(|j| self.scores.get(rank - 1, j)).collect()
        };
        let widths = self
            .scale
            .iter()
            .enumerate()
            .map(|(j, s)| quantiles[if width == 1 { 0 } else { j }] * s)
            .collect();
        let unbounded = quantiles.iter().any(|v| v.is_infinite());
        Ok(Quantile {
            coverage,
            rank,
            quantiles,
            widths,
            unbounded,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holdout_matches_rounding_and_disjointness() {
        let (train, test) = holdout_split(10, 0.25, 2300, None).unwrap();
        // round(2.5) = 3 calibration rows.
        assert_eq!(test.len(), 3);
        assert_eq!(train.len() + test.len(), 10);
        assert!(train.iter().all(|r| !test.contains(r)));
        let groups = [0, 0, 1, 1, 2, 2, 3, 3];
        let (train, test) = holdout_split(8, 0.25, 7, Some(&groups)).unwrap();
        for r in &test {
            assert!(train.iter().all(|t| groups[*t] != groups[*r]));
        }
    }

    #[test]
    fn quantile_rank_and_unbounded() {
        let y_train = Mat::new(3, 1, vec![0.0, 1.0, 2.0]).unwrap();
        let y_cal = Mat::new(5, 1, vec![1.1, 1.2, 1.4, 1.8, 2.6]).unwrap();
        let pred = Mat::new(5, 1, vec![1.0; 5]).unwrap();
        let c = calibrate(Method::Marginal, &y_train, &y_cal, &pred, None).unwrap();
        let q = c.quantile(0.8).unwrap();
        assert_eq!(q.rank, 5);
        assert!((q.widths[0] - 1.6).abs() < 1e-12);
        assert!(c.quantile(0.99).unwrap().unbounded);
    }
}
