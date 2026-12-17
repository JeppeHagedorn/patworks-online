//! Slope and bias correction of a fitted model's predictions. Port of
//! `+patworks/+regression/BiasCorrectedRegressor.m` and `correctBias.m`.
//!
//! On reference samples not used to fit the model, per response, the line
//! `prediction = intercept + slope * reference` is fitted; a corrected
//! prediction is `(model prediction - intercept) / slope`. The wrapped model
//! is never refitted, so the correction works on its predictions alone:
//! [`BiasCorrection::fit`] takes the predictions of the reference samples
//! (PATworks' `Input="predictions"`; the JavaScript layer predicts spectra
//! with the model first, `Input="predictors"`), and
//! [`BiasCorrection::apply`] corrects new predictions.
//!
//! As in PATworks, per response:
//! - with `use_slope` and references that are not all equal (and n > 1), the
//!   line is the least-squares fit on the centred, unit-norm reference
//!   (`[1, xc/||xc||] \ (y - mean(y))`), or with `Method="robust"` that fit
//!   reweighted with Tukey's bisquare (`c = 4.685`, scale `MAD/0.6745` of the
//!   residuals about their median) until the coefficients change by at most
//!   `tolerance` relative; reweighting stops when one point or fewer keeps a
//!   weight or the weighted design loses rank;
//! - otherwise only a bias: the mean of `prediction - reference`, or with
//!   `"robust"` its bisquare location (from the median);
//! - a zero or non-finite slope is `patworks:regression:BiasDegenerateSlope`,
//!   a non-finite correction `patworks:regression:BiasOverflow`.
//!
//! PATworks warns (`BiasFewSamples`) when a slope rests on fewer than
//! `min_samples` samples; here [`BiasStatistics::few_samples`] says so.

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::lstsq::Qr;
use crate::matrix::{dot, Mat};

/// `Method` of the line fit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BiasMethod {
    LeastSquares,
    Robust,
}

impl BiasMethod {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "least-squares" => Ok(BiasMethod::LeastSquares),
            "robust" => Ok(BiasMethod::Robust),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Method must be \"least-squares\" or \"robust\"; got \"{text}\"."),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            BiasMethod::LeastSquares => "least-squares",
            BiasMethod::Robust => "robust",
        }
    }
}

/// Options of `BiasCorrectedRegressor`, with PATworks' defaults.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BiasOptions {
    /// Fit slope and bias (true) or the bias only.
    pub use_slope: bool,
    pub method: BiasMethod,
    /// Flag a slope that rests on fewer samples (3).
    pub min_samples: usize,
    /// Robust reweighting iterations (100).
    pub max_iterations: usize,
    /// Robust convergence tolerance (1e-10).
    pub tolerance: f64,
}

impl Default for BiasOptions {
    fn default() -> Self {
        BiasOptions {
            use_slope: true,
            method: BiasMethod::LeastSquares,
            min_samples: 3,
            max_iterations: 100,
            tolerance: 1e-10,
        }
    }
}

impl BiasOptions {
    /// The constructor's validators: positive whole counts, a positive
    /// finite tolerance.
    pub fn check(&self) -> Result<()> {
        if self.min_samples < 1 || self.max_iterations < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "MinSamples and MaxIterations must be positive whole numbers.",
            ));
        }
        if !(self.tolerance.is_finite() && self.tolerance > 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Tolerance must be a positive finite number.",
            ));
        }
        Ok(())
    }
}

/// `Statistics` of a fitted correction (per response unless noted).
#[derive(Clone, Debug, PartialEq)]
pub struct BiasStatistics {
    pub intercept: Vec<f64>,
    pub slope: Vec<f64>,
    /// n x q final robust weights (ones for least squares).
    pub weights: Mat,
    /// n x q `prediction - (reference * slope + intercept)`.
    pub residuals: Mat,
    /// RMSE of the uncorrected and corrected predictions of the reference
    /// samples (optimistic: the same samples fitted the correction).
    pub calibration_rmse_before: Vec<f64>,
    pub calibration_rmse_after: Vec<f64>,
    pub num_samples: usize,
    pub used_slope: Vec<bool>,
    pub iterations: Vec<usize>,
    pub converged: Vec<bool>,
    /// A slope was fitted on fewer than `min_samples` samples (PATworks'
    /// `patworks:regression:BiasFewSamples` warning).
    pub few_samples: bool,
}

/// A fitted correction.
#[derive(Clone, Debug, PartialEq)]
pub struct BiasCorrection {
    pub options: BiasOptions,
    pub intercept: Vec<f64>,
    pub slope: Vec<f64>,
    pub statistics: BiasStatistics,
}

impl BiasCorrection {
    /// Fit the correction of `prediction` (n x q, the wrapped model's
    /// predictions of the reference samples) against `reference` (n x q).
    pub fn fit(prediction: &Mat, reference: &Mat, options: BiasOptions) -> Result<Self> {
        options.check()?;
        if !prediction.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Predictions (or spectra) must be finite.",
            ));
        }
        if reference.data.is_empty() {
            return Err(Error::new(
                "patworks:estimator:MissingResponses",
                "Supply responses Y (or a SpectralData whose responses are finite and match the model's response count).",
            ));
        }
        if !reference.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Reference values must be finite.",
            ));
        }
        if prediction.rows != reference.rows || prediction.cols != reference.cols {
            return Err(Error::new(
                "patworks:regression:BiasResponses",
                "Predictions and references must have identical samples-by-responses sizes.",
            ));
        }
        let (n, q) = (reference.rows, reference.cols);
        let mut intercept = vec![0.0; q];
        let mut slope = vec![1.0; q];
        let mut weights = Mat::new(n, q, vec![1.0; n * q])?;
        let mut iterations = vec![0usize; q];
        let mut converged = vec![true; q];
        let mut used_slope = vec![false; q];
        let mut few_samples = false;
        for column in 0..q {
            let truth = reference.column(column);
            let pred = prediction.column(column);
            let varies = truth.iter().any(|v| *v != truth[0]);
            let w = if options.use_slope && varies && n > 1 {
                if n < options.min_samples {
                    few_samples = true;
                }
                let line = fit_line(&truth, &pred, options);
                intercept[column] = line.intercept;
                slope[column] = line.slope;
                iterations[column] = line.iterations;
                converged[column] = line.converged;
                used_slope[column] = true;
                line.weights
            } else if options.method == BiasMethod::Robust {
                let values: Vec<f64> = pred.iter().zip(&truth).map(|(p, t)| p - t).collect();
                let location = fit_location(&values, options);
                intercept[column] = location.location;
                iterations[column] = location.iterations;
                converged[column] = location.converged;
                location.weights
            } else {
                intercept[column] =
                    pred.iter().zip(&truth).map(|(p, t)| p - t).sum::<f64>() / n as f64;
                vec![1.0; n]
            };
            for (i, value) in w.into_iter().enumerate() {
                weights.data[i * q + column] = value;
            }
        }
        if slope.iter().any(|s| *s == 0.0 || !s.is_finite()) {
            return Err(Error::new(
                "patworks:regression:BiasDegenerateSlope",
                "A zero or nonfinite fitted slope cannot define an inverse correction.",
            ));
        }
        let corrected = correct(prediction, &intercept, &slope);
        if !corrected.is_finite() {
            return Err(Error::new(
                "patworks:regression:BiasOverflow",
                "The correction is numerically undefined.",
            ));
        }
        let mut residuals = Mat::zeros(n, q);
        for i in 0..n {
            for j in 0..q {
                residuals.data[i * q + j] =
                    prediction.get(i, j) - (reference.get(i, j) * slope[j] + intercept[j]);
            }
        }
        let rmse = |a: &Mat| -> Vec<f64> {
            (0..q)
                .map(|j| {
                    ((0..n)
                        .map(|i| (a.get(i, j) - reference.get(i, j)).powi(2))
                        .sum::<f64>()
                        / n as f64)
                        .sqrt()
                })
                .collect()
        };
        let statistics = BiasStatistics {
            intercept: intercept.clone(),
            slope: slope.clone(),
            weights,
            residuals,
            calibration_rmse_before: rmse(prediction),
            calibration_rmse_after: rmse(&corrected),
            num_samples: n,
            used_slope,
            iterations,
            converged,
            few_samples,
        };
        Ok(BiasCorrection {
            options,
            intercept,
            slope,
            statistics,
        })
    }

    /// Corrected predictions `(raw - intercept) / slope` of `raw` (m x q,
    /// the wrapped model's predictions of new samples).
    pub fn apply(&self, raw: &Mat) -> Result<Mat> {
        if !raw.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Predictions must be finite.",
            ));
        }
        if raw.cols != self.slope.len() {
            return Err(Error::new(
                "patworks:regression:BiasResponses",
                "The base response width changed.",
            ));
        }
        let out = correct(raw, &self.intercept, &self.slope);
        if !out.is_finite() {
            return Err(Error::new(
                "patworks:regression:BiasOverflow",
                "Corrected predictions are not finite.",
            ));
        }
        Ok(out)
    }
}

fn correct(prediction: &Mat, intercept: &[f64], slope: &[f64]) -> Mat {
    let q = prediction.cols;
    let mut out = prediction.clone();
    for (k, v) in out.data.iter_mut().enumerate() {
        let j = k % q;
        *v = (*v - intercept[j]) / slope[j];
    }
    out
}

/// MATLAB `median` of a non-empty vector (the mean of the two middle values
/// of an even count, `a + (b - a)/2` unless their signs differ).
pub(crate) fn median(values: &[f64]) -> f64 {
    let mut order: Vec<usize> = (0..values.len()).collect();
    crate::interval_pls::sort_by_keys(&mut order, values);
    let sorted: Vec<f64> = order.iter().map(|&i| values[i]).collect();
    let n = sorted.len();
    if n % 2 == 1 {
        sorted[n / 2]
    } else {
        let (a, b) = (sorted[n / 2 - 1], sorted[n / 2]);
        if a.signum() != b.signum() || a.is_infinite() || b.is_infinite() {
            (a + b) / 2.0
        } else {
            a + (b - a) / 2.0
        }
    }
}

/// `bisquareWeights` of BiasCorrectedRegressor.m.
fn bisquare_weights(residual: &[f64], roundoff: f64, min_support: usize) -> Vec<f64> {
    let middle = median(residual);
    let centered: Vec<f64> = residual.iter().map(|r| (r - middle).abs()).collect();
    let spread = median(&centered) / 0.674_489_750_196_081_7;
    if spread <= roundoff {
        let weights: Vec<f64> = centered
            .iter()
            .map(|c| if *c <= roundoff { 1.0 } else { 0.0 })
            .collect();
        if weights.iter().filter(|w| **w != 0.0).count() < min_support {
            return vec![1.0; residual.len()];
        }
        weights
    } else {
        residual
            .iter()
            .map(|r| {
                let u = r / (4.685 * spread);
                if u.abs() < 1.0 {
                    (1.0 - u * u).powi(2)
                } else {
                    0.0
                }
            })
            .collect()
    }
}

struct Location {
    location: f64,
    weights: Vec<f64>,
    iterations: usize,
    converged: bool,
}

/// `fitLocation`: the bisquare location of `values`, from their median.
fn fit_location(values: &[f64], options: BiasOptions) -> Location {
    let mut location = median(values);
    let mut weights = vec![1.0; values.len()];
    let mut converged = false;
    let largest = values.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let roundoff = 32.0 * spacing(largest);
    let mut iterations = 0;
    for iteration in 1..=options.max_iterations {
        iterations = iteration;
        let residual: Vec<f64> = values.iter().map(|v| v - location).collect();
        weights = bisquare_weights(&residual, roundoff, 0);
        let total: f64 = weights.iter().sum();
        if total == 0.0 {
            break;
        }
        let change = dot(&weights, &residual) / total;
        let next = location + change;
        if change.abs() <= options.tolerance * location.abs().max(f64::MIN_POSITIVE)
            || next == location
        {
            location = next;
            converged = true;
            break;
        }
        location = next;
    }
    Location {
        location,
        weights,
        iterations,
        converged,
    }
}

struct Line {
    intercept: f64,
    slope: f64,
    weights: Vec<f64>,
    iterations: usize,
    converged: bool,
}

/// `fitLine(x, y)`: `y = intercept + slope * x` (x the references, y the
/// predictions), least squares or bisquare reweighted.
fn fit_line(x: &[f64], y: &[f64], options: BiasOptions) -> Line {
    let n = x.len();
    let xm = x.iter().sum::<f64>() / n as f64;
    let ym = y.iter().sum::<f64>() / n as f64;
    let xc: Vec<f64> = x.iter().map(|v| v - xm).collect();
    let scale = crate::metrics::norm2(xc.iter().copied());
    let yc: Vec<f64> = y.iter().map(|v| v - ym).collect();
    let design = [
        vec![1.0; n],
        xc.iter().map(|v| v / scale).collect::<Vec<_>>(),
    ];
    let mut coef = Qr::new(&design).solve(&yc);
    let mut weights = vec![1.0; n];
    let mut iterations = 0;
    let mut converged = true;
    if options.method == BiasMethod::Robust {
        converged = false;
        let largest = y.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let roundoff = 32.0 * spacing(largest);
        for iteration in 1..=options.max_iterations {
            iterations = iteration;
            let residual: Vec<f64> = (0..n)
                .map(|i| yc[i] - (design[0][i] * coef[0] + design[1][i] * coef[1]))
                .collect();
            weights = bisquare_weights(&residual, roundoff, 2);
            if weights.iter().filter(|w| **w != 0.0).count() <= 1 {
                break;
            }
            let root: Vec<f64> = weights.iter().map(|w| w.sqrt()).collect();
            let weighted = [
                (0..n).map(|i| design[0][i] * root[i]).collect::<Vec<_>>(),
                (0..n).map(|i| design[1][i] * root[i]).collect::<Vec<_>>(),
            ];
            let qr = Qr::new(&weighted);
            if qr.rank() < 2 {
                break;
            }
            let rhs: Vec<f64> = (0..n).map(|i| yc[i] * root[i]).collect();
            let next = qr.solve(&rhs);
            let change = ((next[0] - coef[0]).powi(2) + (next[1] - coef[1]).powi(2)).sqrt();
            let size = (coef[0].powi(2) + coef[1].powi(2)).sqrt();
            if change <= options.tolerance * size.max(f64::MIN_POSITIVE) {
                coef = next;
                converged = true;
                break;
            }
            coef = next;
        }
    }
    let slope = coef[1] / scale;
    Line {
        intercept: ym + coef[0] - slope * xm,
        slope,
        weights,
        iterations,
        converged,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(values: &[f64]) -> Mat {
        Mat::new(values.len(), 1, values.to_vec()).unwrap()
    }

    #[test]
    fn exact_line_is_recovered_and_inverted() {
        // CalibrationTransferDiagnosticsTest.biasCorrectionUsesIndependentModelPredictions:
        // an identity model predicts C, the references are (C - 2)/3.
        let c: Vec<f64> = (-3..=3).map(f64::from).collect();
        let y: Vec<f64> = c.iter().map(|v| (v - 2.0) / 3.0).collect();
        let fitted = BiasCorrection::fit(&col(&c), &col(&y), BiasOptions::default()).unwrap();
        assert!((fitted.slope[0] - 3.0).abs() < 1e-14);
        assert!((fitted.intercept[0] - 2.0).abs() < 1e-14);
        let out = fitted.apply(&col(&[4.0, 7.0])).unwrap();
        assert!((out.data[0] - 2.0 / 3.0).abs() < 1e-14);
        assert!((out.data[1] - 5.0 / 3.0).abs() < 1e-14);
        assert!(fitted.statistics.converged[0] && fitted.statistics.used_slope[0]);
    }

    #[test]
    fn degenerate_slope_and_width_errors() {
        let x: Vec<f64> = (-3..=3).map(f64::from).collect();
        let error =
            BiasCorrection::fit(&col(&[1.0; 7]), &col(&x), BiasOptions::default()).unwrap_err();
        assert_eq!(error.id, "patworks:regression:BiasDegenerateSlope");
        let error =
            BiasCorrection::fit(&col(&x[..6]), &col(&x), BiasOptions::default()).unwrap_err();
        assert_eq!(error.id, "patworks:regression:BiasResponses");
        let fitted = BiasCorrection::fit(&col(&x), &col(&x), BiasOptions::default()).unwrap();
        let wide = Mat::new(1, 2, vec![1.0, 2.0]).unwrap();
        assert_eq!(
            fitted.apply(&wide).unwrap_err().id,
            "patworks:regression:BiasResponses"
        );
        let options = BiasOptions {
            tolerance: 0.0,
            ..BiasOptions::default()
        };
        assert!(BiasCorrection::fit(&col(&x), &col(&x), options).is_err());
    }

    #[test]
    fn median_matches_matlab_on_even_counts() {
        assert_eq!(median(&[3.0, 1.0, 2.0]), 2.0);
        assert_eq!(median(&[4.0, 1.0, 3.0, 2.0]), 2.5);
        assert_eq!(median(&[-1.0, 1.0]), 0.0);
    }
}
