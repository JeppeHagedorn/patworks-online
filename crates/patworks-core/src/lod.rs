//! Detection and quantitation limits of a multivariate calibration:
//! `+patworks/+metrics/limitOfDetection.m` (Allegrini and Olivieri 2014,
//! Anal. Chem. 86, 7858-7866, DOI 10.1021/ac501786u).
//!
//! For one response with regression vector `b` (sensitivity `SEN = 1/||b||`),
//! spectral noise variance `var_x`, reference-error variance `var_y` and the
//! leverage `h0` of a blank (zero-response) sample,
//!
//! ```text
//! LOD = k sqrt(SEN^-2 var_x (1 + h0) + h0 var_y),   LOQ = LOQFactor LOD.
//! ```
//!
//! `h0` is not unique for a multivariate model; it is bracketed by
//! `h0min = 1/n + ybar^2/||y_c||^2` and `h0max = h0min + max_i(h_i -
//! (y_c,i/||y_c||)^2)` with `h_i` the leverages (without 1/n) of the centred
//! calibration scores and `y_c` the fitted values projected on the score
//! space (the model's exact zero-response plane). The default `var_x` is the
//! calibration X residual sum of squares over `(n - 1 - r)(p - r)` (`r` the
//! numerical rank of the scores); the default `var_y` the calibration
//! residual sum of squares over `n - r - 1`. The pseudounivariate limit is
//! the classical univariate limit of the line of predicted on reference
//! values. The model is one response here (PLS1, PCR or MLR); PATworks'
//! `Response` option has nothing to choose.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mlr::Mlr;
use crate::pcr::Pcr;
use crate::pls::Pls;
use crate::svd::svd_econ;

/// The model's final estimator (after the preprocessing, which the caller
/// applies to the spectra first).
#[derive(Clone, Copy, Debug)]
pub enum LodModel<'a> {
    Pls(&'a Pls),
    Pcr(&'a Pcr),
    Mlr(&'a Mlr),
}

#[derive(Clone, Debug)]
pub struct LodOptions {
    /// `k`; `None` derives it from `alpha` and `beta`.
    pub multiplier: Option<f64>,
    pub alpha: f64,
    pub beta: f64,
    pub loq_factor: f64,
    pub spectral_variance: Option<f64>,
    /// Blank spectra after the preprocessing.
    pub blank: Option<Mat>,
    pub response_variance: Option<f64>,
    pub cv_predictions: Option<Vec<f64>>,
    /// Independent test set: reference values and the model's predictions.
    pub test: Option<(Vec<f64>, Vec<f64>)>,
    pub legacy: bool,
}

impl Default for LodOptions {
    fn default() -> Self {
        LodOptions {
            multiplier: Some(3.3),
            alpha: 0.05,
            beta: 0.05,
            loq_factor: 10.0 / 3.3,
            spectral_variance: None,
            blank: None,
            response_variance: None,
            cv_predictions: None,
            test: None,
            legacy: false,
        }
    }
}

/// The result for the one response (PATworks' fields, scalars).
#[derive(Clone, Debug, PartialEq)]
pub struct Lod {
    pub lod_min: f64,
    pub lod_max: f64,
    pub loq_min: f64,
    pub loq_max: f64,
    pub pseudounivariate_lod: f64,
    pub pseudounivariate_loq: f64,
    pub test_pseudounivariate_lod: f64,
    pub h0_min: f64,
    pub h0_max: f64,
    pub pseudo_h0: f64,
    pub test_pseudo_h0: f64,
    pub sensitivity: f64,
    pub analytical_sensitivity: f64,
    pub spectral_variance: f64,
    pub response_variance: f64,
    pub pseudo_variance: f64,
    pub pseudo_slope: f64,
    pub defined: bool,
    pub reason: &'static str,
    pub num_calibration_samples: usize,
    pub num_model_variables: usize,
    pub geometry_rank: usize,
    pub multiplier: f64,
    pub leverage: Vec<f64>,
    pub spectral_variance_source: &'static str,
    pub response_variance_source: &'static str,
}

fn eps_of(x: f64) -> f64 {
    crate::linear::spacing(x)
}

/// Scores spanning the model, X residuals (`None` for MLR) and whether the
/// model has an intercept: `geometry` of limitOfDetection.m.
fn geometry(model: LodModel, z: &Mat) -> Result<(Mat, Option<Mat>, bool)> {
    match model {
        LodModel::Pls(pls) => {
            let scores = pls.transform(z)?;
            let a = scores.cols;
            let mut e = z.clone();
            for i in 0..z.rows {
                for j in 0..z.cols {
                    let mut s = 0.0;
                    for c in 0..a {
                        s += scores.get(i, c) * pls.x_loadings.get(j, c);
                    }
                    e.data[i * z.cols + j] = z.get(i, j) - (s * pls.x_std[j] + pls.x_mean[j]);
                }
            }
            Ok((scores, Some(e), true))
        }
        LodModel::Pcr(pcr) => {
            let scores = pcr.transform(z)?;
            let a = scores.cols;
            let mut e = z.clone();
            for i in 0..z.rows {
                for j in 0..z.cols {
                    let mut s = 0.0;
                    for c in 0..a {
                        s += scores.get(i, c) * pcr.x_loadings.get(j, c);
                    }
                    e.data[i * z.cols + j] = (z.get(i, j) - pcr.x_mean[j]) - s * pcr.x_scale[j];
                }
            }
            Ok((scores, Some(e), pcr.options.fit_intercept))
        }
        LodModel::Mlr(mlr) => {
            if z.cols != mlr.x_mean.len() {
                return Err(Error::new(
                    "patworks:estimator:FeatureMismatch",
                    "Input must retain the fitted variable count.",
                ));
            }
            let mut scores = z.clone();
            for i in 0..z.rows {
                for j in 0..z.cols {
                    scores.data[i * z.cols + j] = (z.get(i, j) - mlr.x_mean[j]) / mlr.x_scale[j];
                }
            }
            Ok((scores, None, mlr.options.fit_intercept))
        }
    }
}

fn predict(model: LodModel, z: &Mat) -> Result<Vec<f64>> {
    match model {
        LodModel::Pls(m) => m.predict(z),
        LodModel::Pcr(m) => m.predict(z),
        LodModel::Mlr(m) => m.predict(z),
    }
}

fn coef(model: LodModel<'_>) -> &[f64] {
    match model {
        LodModel::Pls(m) => &m.coef,
        LodModel::Pcr(m) => &m.coef,
        LodModel::Mlr(m) => &m.coef,
    }
}

fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len() as f64
}

fn norm(values: &[f64]) -> f64 {
    crate::metrics::norm2(values.iter().copied())
}

/// `var(v, 0)`: divisor n - 1 (NaN below two values, as MATLAB gives 0 for
/// one value: kept as MATLAB).
fn sample_variance(values: &[f64]) -> f64 {
    let n = values.len();
    if n == 1 {
        return 0.0;
    }
    let m = mean(values);
    values.iter().map(|v| (v - m).powi(2)).sum::<f64>() / (n as f64 - 1.0)
}

/// `pseudo` of limitOfDetection.m: `[lod, variance, slope, h0]`.
fn pseudo(y: &[f64], yh: &[f64], k: f64, legacy_h0: f64, legacy: bool) -> [f64; 4] {
    let n = y.len();
    let my = mean(y);
    let mp = mean(yh);
    let yc: Vec<f64> = y.iter().map(|v| v - my).collect();
    let pc: Vec<f64> = yh.iter().map(|v| v - mp).collect();
    let denominator: f64 = if legacy {
        pc.iter().map(|v| v * v).sum()
    } else {
        yc.iter().map(|v| v * v).sum()
    };
    if n <= 2 || denominator == 0.0 {
        return [f64::NAN; 4];
    }
    let h0 = if legacy {
        legacy_h0
    } else {
        (my / norm(&yc)).powi(2)
    };
    let slope = yc.iter().zip(&pc).map(|(a, b)| a * b).sum::<f64>() / denominator;
    let variance = if legacy {
        let d: Vec<f64> = y.iter().zip(yh).map(|(a, b)| a - b).collect();
        sample_variance(&d)
    } else {
        pc.iter()
            .zip(&yc)
            .map(|(p, c)| (p - slope * c).powi(2))
            .sum::<f64>()
            / (n as f64 - 2.0)
    };
    let lod = if slope > 0.0 {
        k / slope * ((1.0 + h0 + 1.0 / n as f64) * variance).sqrt()
    } else {
        f64::NAN
    };
    [lod, variance, slope, h0]
}

fn error(id: &'static str, message: &str) -> Error {
    Error::new(id, message)
}

/// `limitOfDetection(model, Z, Y, ...)` with `z` the calibration spectra as
/// the final estimator sees them (after the preprocessing) and `y` the
/// reference values.
pub fn limit_of_detection(
    model: LodModel,
    z: &Mat,
    y: &[f64],
    options: &LodOptions,
) -> Result<Lod> {
    let n = z.rows;
    let p = z.cols;
    if n != y.len() || n < 3 {
        return Err(error(
            "patworks:metrics:LODCalibration",
            "Supply matching calibration rows and all fitted response columns.",
        ));
    }
    if !z.is_finite() || y.iter().any(|v| !v.is_finite()) {
        return Err(error(
            "MATLAB:validators:mustBeFinite",
            "X and Y must be finite.",
        ));
    }
    let prediction = predict(model, z)?;
    let (scores, residuals, has_intercept) = geometry(model, z)?;
    if !has_intercept {
        return Err(error(
            "patworks:metrics:LODCenteredModel",
            "The detection-limit equations require a centered model with an intercept.",
        ));
    }
    // Orthonormal basis of the centred scores, numerical rank r.
    let a = scores.cols;
    let means: Vec<f64> = scores.column_means();
    let mut centred = scores.clone();
    for i in 0..n {
        for c in 0..a {
            centred.data[i * a + c] -= means[c];
        }
    }
    let svd = svd_econ(&centred);
    let dmax = svd.s.iter().copied().fold(f64::NAN, f64::max);
    let cut = n.max(a) as f64 * eps_of(dmax);
    let r = svd.s.iter().filter(|&&d| d > cut).count();
    let basis: Vec<Vec<f64>> = (0..r).map(|c| svd.u.column(c)).collect();
    let leverage: Vec<f64> = (0..n)
        .map(|i| basis.iter().map(|u| u[i] * u[i]).sum())
        .collect();

    let multiplier = match options.multiplier {
        Some(k) => k,
        None => {
            // From the upper tail itself: 1 - 1e-20 is 1.
            -crate::specfun::norm_ppf(options.alpha) - crate::specfun::norm_ppf(options.beta)
        }
    };
    if !(multiplier.is_finite() && multiplier > 0.0) {
        return Err(error(
            "patworks:metrics:LODMultiplier",
            "The specified or probability-derived multiplier must be positive and finite.",
        ));
    }

    let (vx, vx_source) = match options.spectral_variance {
        Some(v) => (v, "value"),
        None => {
            if matches!(model, LodModel::Mlr(_)) {
                return Err(error(
                    "patworks:metrics:LODInstrumentVariance",
                    "Supply SpectralVariance for MLR; its predictor fit does not identify instrument noise.",
                ));
            }
            let (e, blank) = match &options.blank {
                Some(b) => (
                    geometry(model, b)?.1.expect("residuals of a latent model"),
                    true,
                ),
                None => (
                    residuals.clone().expect("residuals of a latent model"),
                    false,
                ),
            };
            if options.legacy {
                if !blank {
                    return Err(error(
                        "patworks:metrics:LODLegacy",
                        "Legacy mode requires BlankSpectra and independent YTest/XTest.",
                    ));
                }
                let v = mean(
                    &(0..e.cols)
                        .map(|j| sample_variance(&e.column(j)))
                        .collect::<Vec<_>>(),
                );
                (v, "legacy-test-column-variance")
            } else if !blank {
                let degrees = (n as f64 - 1.0 - r as f64) * (p as f64 - r as f64);
                if degrees <= 0.0 {
                    return Err(error(
                        "patworks:metrics:LODInstrumentVariance",
                        "The calibration residuals have no degrees of freedom; supply SpectralVariance or BlankSpectra.",
                    ));
                }
                (
                    e.data.iter().map(|v| v * v).sum::<f64>() / degrees,
                    "calibration-residual",
                )
            } else {
                (
                    mean(&e.data.iter().map(|v| v * v).collect::<Vec<_>>()),
                    "blank-residual",
                )
            }
        }
    };

    let (vy, vy_source) = match options.response_variance {
        Some(v) => (v, "value"),
        None => {
            if options.legacy {
                let Some((y_test, test_pred)) = &options.test else {
                    return Err(error(
                        "patworks:metrics:LODLegacy",
                        "Legacy mode requires independent test predictions and references.",
                    ));
                };
                let d: Vec<f64> = y_test.iter().zip(test_pred).map(|(a, b)| a - b).collect();
                (sample_variance(&d), "legacy-test-residual")
            } else if let Some(cv) = &options.cv_predictions {
                if cv.len() != n {
                    return Err(error(
                        "patworks:metrics:LODCVPredictions",
                        "CVPredictions must match calibration responses.",
                    ));
                }
                (
                    y.iter().zip(cv).map(|(a, b)| (a - b).powi(2)).sum::<f64>() / n as f64,
                    "cv",
                )
            } else {
                let dof = n as f64 - r as f64 - 1.0;
                if dof <= 0.0 {
                    return Err(error(
                        "patworks:metrics:LODResponseVariance",
                        "The fit has no residual degrees of freedom; supply ResponseVariance or CVPredictions.",
                    ));
                }
                (
                    y.iter()
                        .zip(&prediction)
                        .map(|(a, b)| (a - b).powi(2))
                        .sum::<f64>()
                        / dof,
                    "calibration-residual",
                )
            }
        }
    };

    let nan = f64::NAN;
    let mut out = Lod {
        lod_min: nan,
        lod_max: nan,
        loq_min: nan,
        loq_max: nan,
        pseudounivariate_lod: nan,
        pseudounivariate_loq: nan,
        test_pseudounivariate_lod: nan,
        h0_min: nan,
        h0_max: nan,
        pseudo_h0: nan,
        test_pseudo_h0: nan,
        sensitivity: nan,
        analytical_sensitivity: nan,
        spectral_variance: vx,
        response_variance: vy,
        pseudo_variance: nan,
        pseudo_slope: nan,
        defined: false,
        reason: "",
        num_calibration_samples: n,
        num_model_variables: p,
        geometry_rank: r,
        multiplier,
        leverage: leverage.clone(),
        spectral_variance_source: vx_source,
        response_variance_source: vy_source,
    };

    let yh = &prediction;
    let normb = norm(coef(model));
    let (location, yc, ynorm) = if options.legacy {
        let location = mean(y);
        let yc: Vec<f64> = y.iter().map(|v| v - location).collect();
        let ynorm = norm(&yc);
        (location, yc, ynorm)
    } else {
        let location = mean(yh);
        let coordinates: Vec<f64> = basis
            .iter()
            .map(|u| u.iter().zip(yh).map(|(a, b)| a * (b - location)).sum())
            .collect();
        let ynorm = norm(&coordinates);
        let yc: Vec<f64> = (0..n)
            .map(|i| basis.iter().zip(&coordinates).map(|(u, c)| u[i] * c).sum())
            .collect();
        (location, yc, ynorm)
    };
    if ynorm == 0.0 || normb == 0.0 {
        out.reason = "constant-response-or-zero-sensitivity";
        return Ok(out);
    }
    let low = (location / ynorm).powi(2);
    let high = if options.legacy {
        low + mean(&leverage)
    } else {
        let worst = leverage
            .iter()
            .zip(&yc)
            .map(|(h, c)| h - (c / ynorm).powi(2))
            .fold(f64::NEG_INFINITY, f64::max);
        low + worst.max(0.0)
    };
    let limit = |h0: f64| {
        let h = h0 + 1.0 / n as f64;
        multiplier * (normb * vx.sqrt() * (1.0 + h).sqrt()).hypot(h.sqrt() * vy.sqrt())
    };
    let limits = [limit(low), limit(high)];
    out.lod_min = limits[0];
    out.lod_max = limits[1];
    out.loq_min = options.loq_factor * limits[0];
    out.loq_max = options.loq_factor * limits[1];
    out.h0_min = low;
    out.h0_max = high;
    out.sensitivity = 1.0 / normb;
    out.analytical_sensitivity = 1.0 / (normb * vx.sqrt());
    let [pu, variance, slope, pseudo_h0] = pseudo(y, yh, multiplier, low, options.legacy);
    out.pseudounivariate_lod = pu;
    out.pseudounivariate_loq = options.loq_factor * pu;
    out.pseudo_variance = variance;
    out.pseudo_slope = slope;
    out.pseudo_h0 = pseudo_h0;
    if let Some((y_test, test_pred)) = &options.test {
        let [t, _, _, h] = pseudo(y_test, test_pred, multiplier, low, options.legacy);
        out.test_pseudounivariate_lod = t;
        out.test_pseudo_h0 = h;
    }
    out.defined = limits.iter().all(|v| v.is_finite());
    if !pu.is_finite() {
        out.reason = "pseudounivariate-slope-or-degrees-undefined";
    }
    Ok(out)
}
