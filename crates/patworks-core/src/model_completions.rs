//! Completions of ported models (wave 8):
//!
//! - `sampleDiagnostics` of PLS-DA (`+diagnostics/+internal/plsdaStatistics.m`)
//!   and KernelPLS (`kernelStatistics.m`), with the table columns and
//!   archetypes of [`crate::sample_diagnostics`];
//! - `modelContributions(SIMCA, X, Class=)`: the Q and T² split of one class
//!   PCA of a fitted SIMCA (`modelContributions.m`);
//! - `diagnostics(X, Y)` of the linear regressors (MLR, PCR:
//!   `LinearRegressor.diagnostics` with `predictionMetrics.m`) and `score`
//!   (R², `LinearRegressor.score` and `PLS.score`).

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::metrics::evaluate;
use crate::outliers::{HotellingT2, Latent, QLimit, QResiduals};
use crate::plsda::Plsda;
use crate::regressors::kernel_pls::KernelPls;
use crate::sample_diagnostics::{
    new_row_leverage, triage_archetype, SampleDiagnostics, SampleLimits, SampleRow,
};
use crate::simca::Simca;
use crate::svd::svd_econ;

fn spacing(x: f64) -> f64 {
    let x = x.abs();
    if x < f64::MIN_POSITIVE {
        return f64::from_bits(1);
    }
    f64::from_bits(x.to_bits() + 1) - x
}

/// `checkCalibrationRows`: the training rows reproduce the fitted values.
fn check_calibration_rows(actual: &Mat, expected: &Mat, n: usize, message: &str) -> Result<()> {
    let error = || Error::new("patworks:diagnostics:InfluenceCalibrationOnly", message.to_string());
    if actual.rows != expected.rows || actual.cols != expected.cols {
        return Err(error());
    }
    for j in 0..expected.cols {
        let magnitude = (0..expected.rows)
            .map(|i| expected.get(i, j).abs())
            .fold(f64::NAN, f64::max)
            .max(f64::MIN_POSITIVE);
        let tolerance = 128.0 * f64::EPSILON * n.max(1) as f64 * magnitude + 16.0 * spacing(magnitude);
        for i in 0..expected.rows {
            // A NaN difference is not "above" (as MATLAB's comparison).
            if (actual.get(i, j) - expected.get(i, j)).abs() > tolerance {
                return Err(error());
            }
        }
    }
    Ok(())
}

fn row(
    training: bool,
    reference: f64,
    predicted: f64,
    leverage: f64,
    studentized: f64,
    t2: f64,
    q: f64,
    t2_limit: f64,
    q_limit: f64,
) -> SampleRow {
    let reduced_t2 = t2 / t2_limit;
    let reduced_q = q / q_limit;
    let abs_studentized_y = studentized.abs();
    SampleRow {
        training,
        reference,
        predicted,
        residual: reference - predicted,
        leverage,
        studentized_residual: studentized,
        t2,
        q,
        cooks_distance: f64::NAN,
        reduced_t2,
        reduced_q,
        normalized_cooks_d: f64::NAN,
        abs_studentized_y,
        archetype: triage_archetype(reduced_t2, reduced_q, f64::NAN, abs_studentized_y, training),
    }
}

fn check_confidence(confidence: f64) -> Result<()> {
    if !(confidence > 0.0 && confidence < 1.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBeGreaterThan",
            "Confidence must lie in (0, 1).",
        ));
    }
    Ok(())
}

/// The PLS-DA result's extra columns: per row the label (class index, None
/// when missing or unknown) and the predicted class index.
#[derive(Clone, Debug)]
pub struct PlsdaSampleDiagnostics {
    pub table: SampleDiagnostics,
    pub classes: Vec<Option<usize>>,
    pub predicted_classes: Vec<usize>,
}

/// `sampleDiagnostics` of a PLS-DA model: training rows (model input, the
/// model's own calibration rows in order) with their class indices, then
/// the other rows with theirs (None: no label, or not a class of the
/// model). `response`: 0-based class.
pub fn plsda_sample_diagnostics(
    model: &Plsda,
    x_train: &Mat,
    labels_train: &[usize],
    x_other: &Mat,
    labels_other: &[Option<usize>],
    response: usize,
    confidence: f64,
) -> Result<PlsdaSampleDiagnostics> {
    check_confidence(confidence)?;
    let k = model.num_classes();
    if response >= k {
        return Err(Error::new(
            "patworks:diagnostics:InvalidTarget",
            format!(
                "Response ({}) exceeds the {k} class(es) of the PLS-DA model.",
                response + 1
            ),
        ));
    }
    let message = "Supply every original calibration sample of the PLS-DA model, in its original order, with its class label.";
    let fitted = &model.pls.x_scores;
    let n = x_train.rows;
    if n != fitted.rows || labels_train.len() != n {
        return Err(Error::new("patworks:diagnostics:InfluenceCalibrationOnly", message));
    }
    check_calibration_rows(&model.transform(x_train)?, fitted, n, message)?;
    if labels_train.iter().any(|&c| c >= k) {
        return Err(Error::new(
            "patworks:diagnostics:InfluenceCalibrationOnly",
            "Training labels must be classes of the model.",
        ));
    }
    let a = fitted.cols;
    let mut centroids = Mat::zeros(k, a);
    for c in 0..k {
        let members: Vec<usize> = (0..n).filter(|&i| labels_train[i] == c).collect();
        for col in 0..a {
            centroids.data[c * a + col] =
                members.iter().map(|&i| fitted.get(i, col)).sum::<f64>() / members.len() as f64;
        }
    }
    check_calibration_rows(&centroids, &model.centroids, n, message)?;

    let latent = Latent::Pls2(&model.pls);
    let t2_det = HotellingT2::fit(latent, confidence)?;
    let q_det = QResiduals::fit(latent, x_train, QLimit::JacksonMudholkar, confidence)?;
    let q_limit = q_det.critical_value.max(f64::MIN_POSITIVE);
    let t2_cal = t2_det.statistics(latent, x_train)?;
    let q_cal = q_det.statistics(latent, x_train)?;

    // Hat values of the centred scores plus the intercept.
    let means = fitted.column_means();
    let mut centred = fitted.clone();
    for i in 0..n {
        for (v, m) in centred.row_mut(i).iter_mut().zip(&means) {
            *v -= m;
        }
    }
    let svd = svd_econ(&centred);
    let largest = svd.s.iter().cloned().fold(0.0, f64::max);
    let cut = n.max(a) as f64 * f64::EPSILON * largest;
    let keep: Vec<usize> = (0..svd.s.len().min(svd.u.cols))
        .filter(|&c| svd.s[c] > cut)
        .collect();
    let lev_cal: Vec<f64> = (0..n)
        .map(|i| 1.0 / n as f64 + keep.iter().map(|&c| svd.u.get(i, c).powi(2)).sum::<f64>())
        .collect();

    let indicator = |x: &Mat, labels: &[Option<usize>]| -> Result<(Vec<f64>, Vec<f64>, Vec<usize>)> {
        let fitted = model.pls.predict(x)?;
        let predicted: Vec<f64> = (0..x.rows).map(|i| fitted.get(i, response)).collect();
        let reference: Vec<f64> = labels
            .iter()
            .map(|l| match l {
                Some(c) => f64::from(u8::from(*c == response)),
                None => f64::NAN,
            })
            .collect();
        Ok((reference, predicted, model.predict_indices(x)?))
    };
    let train_labels: Vec<Option<usize>> = labels_train.iter().map(|&c| Some(c)).collect();
    let (ref_cal, pred_cal, class_cal) = indicator(x_train, &train_labels)?;
    let mut rows = Vec::with_capacity(n + x_other.rows);
    for i in 0..n {
        rows.push(row(
            true,
            ref_cal[i],
            pred_cal[i],
            lev_cal[i],
            f64::NAN,
            t2_cal[i],
            q_cal[i],
            t2_det.calibration_limit,
            q_limit,
        ));
    }
    let mut classes = train_labels;
    let mut predicted_classes = class_cal;
    if x_other.rows > 0 {
        if labels_other.len() != x_other.rows {
            return Err(Error::new(
                "patworks:diagnostics:SampleMismatch",
                "Give one label (or none) per other row.",
            ));
        }
        let t2_te = t2_det.statistics(latent, x_other)?;
        let q_te = q_det.statistics(latent, x_other)?;
        let lev_te = new_row_leverage(fitted, &model.transform(x_other)?);
        let (ref_te, pred_te, class_te) = indicator(x_other, labels_other)?;
        for i in 0..x_other.rows {
            rows.push(row(
                false,
                ref_te[i],
                pred_te[i],
                lev_te[i],
                f64::NAN,
                t2_te[i],
                q_te[i],
                t2_det.prediction_limit,
                q_limit,
            ));
        }
        classes.extend_from_slice(labels_other);
        predicted_classes.extend(class_te);
    }
    let a_count = model.num_components();
    Ok(PlsdaSampleDiagnostics {
        table: SampleDiagnostics {
            model_kind: "plsda",
            rows,
            limits: SampleLimits {
                t2_calibration_limit: t2_det.calibration_limit,
                t2_prediction_limit: t2_det.prediction_limit,
                q_critical: q_limit,
                cooks_d_cutoff: f64::NAN,
                studentized_cutoff: f64::NAN,
                confidence,
                num_training: n,
                num_components: a_count,
                stable_components: a_count,
            },
        },
        classes,
        predicted_classes,
    })
}

/// `sampleDiagnostics` of a KernelPLS model (one response): exact
/// feature-space leverage and studentized residuals; T², Q and Cook's
/// distance NaN (archetype "not-assessed"). `x_train`: the model's own
/// calibration rows (model input) in order; `y_other` NaN where a row has
/// no reference.
pub fn kernel_pls_sample_diagnostics(
    model: &KernelPls,
    x_train: &Mat,
    y_train: &[f64],
    x_other: &Mat,
    y_other: &[f64],
) -> Result<SampleDiagnostics> {
    let n = x_train.rows;
    let message = "Supply every original calibration sample of the KernelPLS model, in its original order.";
    if x_train.cols != model.x_mean.len() {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            format!("Expected {} variables, received {}.", model.x_mean.len(), x_train.cols),
        ));
    }
    if y_train.len() != n || !y_train.iter().all(|v| v.is_finite()) {
        return Err(Error::new(
            "patworks:diagnostics:MissingResponses",
            "Every training row needs a finite reference value.",
        ));
    }
    let mut centred = x_train.clone();
    for i in 0..n {
        for ((v, m), s) in centred
            .row_mut(i)
            .iter_mut()
            .zip(&model.x_mean)
            .zip(&model.x_scale)
        {
            *v = (*v - m) / s;
        }
    }
    check_calibration_rows(&centred, &model.training_x, n, message)?;
    let t = &model.x_scores;
    let a = t.cols;
    // gram = T'T; inverse (rcond > 1e-12) or pinv.
    let mut gram = Mat::zeros(a, a);
    for r in 0..a {
        for c in 0..a {
            gram.data[r * a + c] = (0..t.rows).map(|i| t.get(i, r) * t.get(i, c)).sum();
        }
    }
    let inverse = spd_inverse(&gram);
    let leverage = |s: &Mat| -> Vec<f64> {
        (0..s.rows)
            .map(|i| {
                let ti = s.row(i);
                let mut h = 0.0;
                for r in 0..a {
                    let w: f64 = (0..a).map(|c| ti[c] * inverse.get(c, r)).sum();
                    h += w * ti[r];
                }
                1.0 / n as f64 + h
            })
            .collect()
    };
    let lev_cal = leverage(t);
    let pred_cal = model.predict(x_train)?;
    let res_cal: Vec<f64> = (0..n).map(|i| y_train[i] - pred_cal[i]).collect();
    let dof = n as f64 - a as f64 - 1.0;
    let s2 = if dof > 0.0 {
        (res_cal.iter().map(|e| e * e).sum::<f64>() / dof).max(f64::MIN_POSITIVE)
    } else {
        f64::NAN
    };
    let mut rows = Vec::with_capacity(n + x_other.rows);
    for i in 0..n {
        let stud = res_cal[i] / (s2 * (1.0 - lev_cal[i]).max(f64::EPSILON)).sqrt();
        rows.push(row(true, y_train[i], pred_cal[i], lev_cal[i], stud, f64::NAN, f64::NAN, f64::NAN, f64::NAN));
    }
    if x_other.rows > 0 {
        if y_other.len() != x_other.rows {
            return Err(Error::new(
                "patworks:diagnostics:ResponseSize",
                format!("YTest must have {} rows.", x_other.rows),
            ));
        }
        let scores = model.transform(x_other)?;
        let lev_te = leverage(&scores);
        let pred_te = model.predict(x_other)?;
        for i in 0..x_other.rows {
            let reference = if y_other[i].is_finite() { y_other[i] } else { f64::NAN };
            let e = reference - pred_te[i];
            let stud = e / (s2 * (1.0 + lev_te[i])).sqrt();
            rows.push(row(false, reference, pred_te[i], lev_te[i], stud, f64::NAN, f64::NAN, f64::NAN, f64::NAN));
        }
    }
    Ok(SampleDiagnostics {
        model_kind: "kernelpls",
        rows,
        limits: SampleLimits {
            t2_calibration_limit: f64::NAN,
            t2_prediction_limit: f64::NAN,
            q_critical: f64::NAN,
            cooks_d_cutoff: f64::NAN,
            studentized_cutoff: 2.0,
            confidence: f64::NAN,
            num_training: n,
            num_components: a,
            stable_components: a,
        },
    })
}

/// `gram \ eye(A)` when `rcond(gram) > 1e-12` (Gauss-Jordan with partial
/// pivoting), else `pinv(gram)`.
fn spd_inverse(gram: &Mat) -> Mat {
    let a = gram.rows;
    if a == 0 {
        return Mat::zeros(0, 0);
    }
    let mut m = gram.data.clone();
    let mut inv = vec![0.0; a * a];
    for i in 0..a {
        inv[i * a + i] = 1.0;
    }
    let mut singular = false;
    for col in 0..a {
        let mut pivot = col;
        for r in col + 1..a {
            if m[r * a + col].abs() > m[pivot * a + col].abs() {
                pivot = r;
            }
        }
        if m[pivot * a + col] == 0.0 {
            singular = true;
            break;
        }
        if pivot != col {
            for c in 0..a {
                m.swap(col * a + c, pivot * a + c);
                inv.swap(col * a + c, pivot * a + c);
            }
        }
        let d = m[col * a + col];
        for c in 0..a {
            m[col * a + c] /= d;
            inv[col * a + c] /= d;
        }
        for r in 0..a {
            if r != col {
                let f = m[r * a + col];
                if f != 0.0 {
                    for c in 0..a {
                        m[r * a + c] -= f * m[col * a + c];
                        inv[r * a + c] -= f * inv[col * a + c];
                    }
                }
            }
        }
    }
    let norm1 = |v: &[f64]| {
        (0..a)
            .map(|c| (0..a).map(|r| v[r * a + c].abs()).sum::<f64>())
            .fold(0.0, f64::max)
    };
    if !singular && 1.0 / (norm1(&gram.data) * norm1(&inv)) > 1e-12 {
        return Mat { rows: a, cols: a, data: inv };
    }
    crate::missing::pinv(gram)
}

/// `modelContributions(SIMCA, X, Class=)` of the model-input rows `x`.
#[derive(Clone, Debug)]
pub struct ClassContributions {
    pub q_amplitude: Mat,
    pub t2_amplitude: Mat,
    pub q_residuals: Vec<f64>,
    pub hotelling_t2: Vec<f64>,
    pub scores: Mat,
    pub valid_components: Vec<bool>,
    pub defined_t2: bool,
}

/// One class PCA's contributions (0-based `class`).
pub fn simca_class_contributions(model: &Simca, class: usize, x: &Mat) -> Result<ClassContributions> {
    if x.rows == 0 || !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "X must be a nonempty matrix of finite numbers.",
        ));
    }
    let m = model.models.get(class).ok_or_else(|| {
        Error::new("patworks:diagnostics:UnknownClass", "Unknown class.")
    })?;
    if x.cols != m.mean.len() {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            "Predictor width differs from fitted SIMCA.",
        ));
    }
    let (n, p) = (x.rows, x.cols);
    let a = m.num_components;
    let mut z = x.clone();
    for i in 0..n {
        for ((v, mu), s) in z.row_mut(i).iter_mut().zip(&m.mean).zip(&m.scale) {
            *v = (*v - mu) / s;
        }
    }
    let mut scores = Mat::zeros(n, a);
    for i in 0..n {
        for c in 0..a {
            scores.data[i * a + c] = (0..p).map(|j| z.get(i, j) * m.loadings.get(j, c)).sum();
        }
    }
    let mut q_amplitude = z.clone();
    for i in 0..n {
        for j in 0..p {
            let rebuilt: f64 = (0..a).map(|c| scores.get(i, c) * m.loadings.get(j, c)).sum();
            q_amplitude.data[i * p + j] -= rebuilt;
        }
    }
    let variances: Vec<f64> = m.eigenvalues[..a].to_vec();
    let valid: Vec<bool> = variances.iter().map(|v| v.is_finite() && *v > 0.0).collect();
    let defined = valid.iter().all(|&v| v);
    let mut t2_amplitude = Mat::zeros(n, p);
    let mut t2 = vec![0.0; n];
    if defined && a > 0 {
        // Polar factor of the loadings' transpose: P = U S V', polar(P') = V U'.
        let svd = svd_econ(&m.loadings);
        let largest = svd.s.iter().fold(0.0f64, |acc, v| acc.max(*v));
        let cutoff = p.max(a) as f64 * spacing(largest);
        if svd.s.iter().any(|&s| s <= cutoff) {
            return Err(Error::new(
                "patworks:diagnostics:RankDeficientLoadings",
                "A wavelength T2 decomposition requires independent retained loadings.",
            ));
        }
        let k = svd.s.len();
        let mut polar = Mat::zeros(a, p);
        for r in 0..a {
            for j in 0..p {
                polar.data[r * p + j] = (0..k).map(|c| svd.v.get(r, c) * svd.u.get(j, c)).sum();
            }
        }
        let sd: Vec<f64> = variances.iter().map(|v| v.sqrt()).collect();
        for i in 0..n {
            let zc: Vec<f64> = (0..a).map(|c| scores.get(i, c) / sd[c]).collect();
            let out = t2_amplitude.row_mut(i);
            for (c, w) in zc.iter().enumerate() {
                for (o, pc) in out.iter_mut().zip(polar.row(c)) {
                    *o += w * pc;
                }
            }
            t2[i] = dot(out, out);
        }
    } else if !defined {
        t2_amplitude.data.iter_mut().for_each(|v| *v = f64::NAN);
        t2.iter_mut().for_each(|v| *v = f64::NAN);
    }
    let q_residuals = (0..n).map(|i| dot(q_amplitude.row(i), q_amplitude.row(i))).collect();
    Ok(ClassContributions {
        q_amplitude,
        t2_amplitude,
        q_residuals,
        hotelling_t2: t2,
        scores,
        valid_components: valid,
        defined_t2: defined,
    })
}

/// `predictionMetrics` of one response.
#[derive(Clone, Debug, PartialEq)]
pub struct PredictionMetrics {
    pub rmse: f64,
    pub mae: f64,
    pub bias: f64,
    pub sep: f64,
    pub syx: f64,
    pub r2: f64,
    pub slope: f64,
    pub intercept: f64,
    pub num_samples: usize,
}

/// Port of `+regression/+internal/predictionMetrics.m` for one response.
pub fn prediction_metrics(truth: &[f64], prediction: &[f64]) -> Result<PredictionMetrics> {
    let n = truth.len();
    if n == 0 || prediction.len() != n {
        return Err(Error::new(
            "patworks:metrics:SizeMismatch",
            "Predictions must have one value per reference.",
        ));
    }
    if !truth.iter().chain(prediction).all(|v| v.is_finite()) {
        return Err(Error::new(
            "patworks:metrics:InvalidResponses",
            "References and predictions must be finite.",
        ));
    }
    let nf = n as f64;
    let residual: Vec<f64> = prediction.iter().zip(truth).map(|(p, t)| p - t).collect();
    let rmse = residual.iter().map(|e| e * e).sum::<f64>().sqrt() / nf.sqrt();
    let mae = residual.iter().map(|e| e.abs()).sum::<f64>() / nf;
    let bias = residual.iter().sum::<f64>() / nf;
    if n < 2 {
        return Ok(PredictionMetrics {
            rmse,
            mae,
            bias,
            sep: f64::NAN,
            syx: f64::NAN,
            r2: f64::NAN,
            slope: f64::NAN,
            intercept: f64::NAN,
            num_samples: n,
        });
    }
    let rmean = bias;
    let sep = (residual.iter().map(|e| (e - rmean) * (e - rmean)).sum::<f64>() / (nf - 1.0)).sqrt();
    let mu_y = truth.iter().sum::<f64>() / nf;
    let mu_p = prediction.iter().sum::<f64>() / nf;
    let dy: Vec<f64> = truth.iter().map(|t| t - mu_y).collect();
    let dp: Vec<f64> = prediction.iter().map(|p| p - mu_p).collect();
    let sum_y2: f64 = dy.iter().map(|d| d * d).sum();
    let constant = truth.iter().all(|t| *t == truth[0]);
    let slope = if constant { f64::NAN } else { dot(&dy, &dp) / sum_y2 };
    let intercept = mu_p - slope * mu_y;
    let ss_res: f64 = residual.iter().map(|e| e * e).sum();
    let r2 = if constant {
        if ss_res == 0.0 {
            1.0
        } else {
            0.0
        }
    } else {
        1.0 - ss_res / sum_y2
    };
    let syx = if n >= 3 && slope.is_finite() {
        let fit: f64 = dp
            .iter()
            .zip(&dy)
            .map(|(p, y)| {
                let r = p - slope * y;
                r * r
            })
            .sum();
        fit.sqrt() / (nf - 2.0).sqrt()
    } else {
        f64::NAN
    };
    Ok(PredictionMetrics {
        rmse,
        mae,
        bias,
        sep,
        syx,
        r2,
        slope,
        intercept,
        num_samples: n,
    })
}

/// `regression.internal.sampleWeights`: [] is ones; otherwise one finite
/// nonnegative weight per sample with a positive sum.
fn sample_weights(weights: Option<&[f64]>, n: usize) -> Result<Vec<f64>> {
    match weights {
        None => Ok(vec![1.0; n]),
        Some(w) => {
            if w.len() != n || w.iter().any(|v| !v.is_finite() || *v < 0.0) {
                return Err(Error::new(
                    "patworks:regression:InvalidSampleWeight",
                    "SampleWeights must be nonnegative with one value per sample.",
                ));
            }
            let total: f64 = w.iter().sum();
            if !(total.is_finite() && total > 0.0) {
                return Err(Error::new(
                    "patworks:regression:InvalidSampleWeight",
                    "SampleWeights must have a finite positive sum.",
                ));
            }
            Ok(w.to_vec())
        }
    }
}

/// `score` (R²): `pls` true for `PLS.score` (fewer than two rows NaN, one
/// positive weight the exact-match rate), false for `LinearRegressor.score`
/// (`metrics.r2` with the weights).
pub fn r2_score(truth: &[f64], prediction: &[f64], weights: Option<&[f64]>, pls: bool) -> Result<f64> {
    let n = truth.len();
    if pls {
        let w = sample_weights(weights, n)?;
        if n < 2 {
            return Ok(f64::NAN);
        }
        let active: Vec<usize> = (0..n).filter(|&i| w[i] > 0.0).collect();
        if active.len() == 1 {
            let i = active[0];
            return Ok(f64::from(u8::from(truth[i] == prediction[i])));
        }
        let t = Mat::new(n, 1, truth.to_vec())?;
        let p = Mat::new(n, 1, prediction.to_vec())?;
        return Ok(evaluate(&t, &p, "r2", Some(&w))?.value);
    }
    let t = Mat::new(n, 1, truth.to_vec())?;
    let p = Mat::new(n, 1, prediction.to_vec())?;
    Ok(evaluate(&t, &p, "r2", weights)?.value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prediction_metrics_match_definitions() {
        let y = [1.0, 2.0, 3.0, 4.0];
        let p = [1.1, 1.9, 3.2, 3.9];
        let m = prediction_metrics(&y, &p).unwrap();
        let e = [0.1, -0.1, 0.2, -0.1];
        let rmse = (e.iter().map(|v: &f64| v * v).sum::<f64>() / 4.0).sqrt();
        assert!((m.rmse - rmse).abs() < 1e-15);
        assert!((m.bias - 0.025).abs() < 1e-15);
        assert!((m.r2 - (1.0 - 0.07 / 5.0)).abs() < 1e-14);
        let c = prediction_metrics(&[2.0, 2.0, 2.0], &[2.0, 2.0, 2.0]).unwrap();
        assert_eq!(c.r2, 1.0);
        assert!(c.slope.is_nan() && c.syx.is_nan());
    }

    #[test]
    fn pls_score_special_cases() {
        assert!(r2_score(&[1.0], &[1.0], None, true).unwrap().is_nan());
        let v = r2_score(&[1.0, 2.0, 3.0], &[1.0, 2.5, 3.0], Some(&[0.0, 1.0, 0.0]), true).unwrap();
        assert_eq!(v, 0.0);
        let err = r2_score(&[1.0, 2.0], &[1.0, 2.0], Some(&[-1.0, 1.0]), true).unwrap_err();
        assert_eq!(err.id, "patworks:regression:InvalidSampleWeight");
    }
}
