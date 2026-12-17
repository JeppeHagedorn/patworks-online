//! Studentized residuals and the per-sample diagnostics table of a PLS or
//! PCR model. Port of `patworks.outliers.StudentizedResiduals` and of
//! `patworks.diagnostics.sampleDiagnostics` (its kernel
//! `+diagnostics/+internal/outlierTriage.m`, with `newRowLeverage`,
//! `hotellingLimits`, `pcrLatent` and `triageArchetypes`).
//!
//! Studentized residuals (Cook & Weisberg 1982), per response, from the
//! calibration rows: `s^2 = SSE / (n - A - 1)` (the intercept counts as a
//! parameter) and `h = 1/n + (t - tbar) inv(Tc'Tc) (t - tbar)'`, Tc the
//! centred calibration scores. A calibration (workset) row gets
//! `e / (s sqrt(1 - h))`, a new row `e / (s sqrt(1 + h))`, finite however
//! far it lies. The limit is the linear percentile of the calibration
//! values at `confidence`; only large positive values are above it.
//!
//! The diagnostics table scores the training rows (the model's own
//! calibration rows, in order) and any other rows: reference, prediction,
//! residual, leverage, studentized residual, Hotelling T² and Q (PLS: those
//! of [`HotellingT2`] and [`QResiduals`]; PCR: those of its PCA part),
//! Cook's distance (training rows only), each statistic over its limit, and
//! a triage class.

use crate::error::{Error, Result};
use crate::influence::{check_responses, eps_of, regression_influence, RefitPlan, Regression};
use crate::matrix::Mat;
use crate::outliers::{
    check_confidence, column_variances, hotelling_limits, invert_spd, linear_percentile,
    row_sums_of_squares, HotellingT2, Latent, QLimit, QResiduals,
};
use crate::svd::svd_econ;

/// Calibration statistics of the studentized residuals of a PLS model.
#[derive(Clone, Debug)]
pub struct StudentizedResiduals {
    pub confidence: f64,
    pub num_components: usize,
    /// n: the calibration rows.
    pub calibration_rows: usize,
    /// s per response: sqrt(SSE / (n - A - 1)), NaN without degrees of freedom.
    pub spread: Vec<f64>,
    /// Mean of the calibration scores.
    pub score_mean: Vec<f64>,
    /// Inverse of the centred calibration score Gram matrix (A x A).
    gram_inverse: Vec<f64>,
    /// The linear percentile of the calibration (workset) values.
    pub critical_value: f64,
}

fn check_rows(model: Regression, x: &Mat) -> Result<()> {
    if x.cols != model.num_features() {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            format!(
                "Expected {} variables, received {}.",
                model.num_features(),
                x.cols
            ),
        ));
    }
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra must be finite (no NaN or Inf).",
        ));
    }
    Ok(())
}

/// Residuals y - yhat (n x q) and scores (n x A) of a PLS model.
fn residuals_and_scores(model: Regression, x: &Mat, y: &Mat) -> Result<(Mat, Mat)> {
    if y.data.is_empty() {
        return Err(Error::new(
            "patworks:outliers:MissingResponses",
            "Studentized residuals require response values Y.",
        ));
    }
    check_responses(y, x.rows, model.num_responses())?;
    let predictions = model.predict(x)?;
    let mut residual = y.clone();
    for (r, p) in residual.data.iter_mut().zip(&predictions.data) {
        *r -= p;
    }
    let scores = model.latent().expect("PLS").scores(x)?;
    Ok((residual, scores))
}

impl StudentizedResiduals {
    /// Calibrate on the model's calibration rows `xcal` (model input) and
    /// their responses `ycal` (n x q).
    pub fn fit(model: Regression, xcal: &Mat, ycal: &Mat, confidence: f64) -> Result<Self> {
        check_confidence(confidence)?;
        if !matches!(model, Regression::Pls(_) | Regression::Pls2(_)) {
            return Err(Error::new(
                "patworks:outliers:ContinuousPLSRequired",
                "StudentizedResiduals requires continuous-response PLS regression.",
            ));
        }
        check_rows(model, xcal)?;
        let (residual, scores) = residuals_and_scores(model, xcal, ycal)?;
        let n = xcal.rows;
        let a = scores.cols;
        let score_mean = scores.column_means();
        let gram = centred_gram(&scores, &score_mean);
        let gram_inverse = (a > 0)
            .then(|| invert_spd(&gram, a))
            .flatten()
            .ok_or_else(|| {
                Error::new(
                    "patworks:outliers:SingularScores",
                    "The calibration score Gram matrix is singular.",
                )
            })?;
        let degrees = n as f64 - model.num_components().unwrap_or(0) as f64 - 1.0;
        let spread = (0..residual.cols)
            .map(|k| {
                if degrees > 0.0 {
                    ((0..n).map(|i| residual.get(i, k).powi(2)).sum::<f64>() / degrees).sqrt()
                } else {
                    f64::NAN
                }
            })
            .collect();
        let mut fitted = StudentizedResiduals {
            confidence,
            num_components: a,
            calibration_rows: n,
            spread,
            score_mean,
            gram_inverse,
            critical_value: f64::NAN,
        };
        let values = fitted.studentize(&residual, &scores, true);
        fitted.critical_value = linear_percentile(&values, confidence);
        Ok(fitted)
    }

    /// Studentized residuals of the rows `x` with responses `y`, sample by
    /// sample (n x q row-major). `workset`: the rows are the calibration
    /// rows (`e/(s sqrt(1-h))`); otherwise new samples (`e/(s sqrt(1+h))`).
    pub fn values(&self, model: Regression, x: &Mat, y: &Mat, workset: bool) -> Result<Vec<f64>> {
        check_rows(model, x)?;
        let (residual, scores) = residuals_and_scores(model, x, y)?;
        if scores.cols != self.num_components {
            return Err(Error::new(
                "patworks:outliers:InvalidModel",
                "The model is not the one the detector was fitted with.",
            ));
        }
        Ok(self.studentize(&residual, &scores, workset))
    }

    /// The leverage of each row: 1/n + (t - tbar) inv(Tc'Tc) (t - tbar)'.
    pub fn leverage(&self, scores: &Mat) -> Vec<f64> {
        quadratic_leverage(
            scores,
            &self.score_mean,
            &self.gram_inverse,
            self.calibration_rows,
        )
    }

    fn studentize(&self, residual: &Mat, scores: &Mat, workset: bool) -> Vec<f64> {
        let leverage = self.leverage(scores);
        let mut out = Vec::with_capacity(residual.data.len());
        for (i, h) in leverage.iter().enumerate() {
            let row_scale = if workset {
                // NumPy's real square root: NaN for a negative argument.
                let v = 1.0 - h;
                if v < 0.0 {
                    f64::NAN
                } else {
                    v.sqrt()
                }
            } else {
                (1.0 + h).sqrt()
            };
            for (k, e) in residual.row(i).iter().enumerate() {
                out.push(e / (self.spread[k] * row_scale));
            }
        }
        out
    }
}

/// Tc'Tc of the scores centred on `mean` (A x A, row-major).
fn centred_gram(scores: &Mat, mean: &[f64]) -> Vec<f64> {
    let a = scores.cols;
    let mut gram = vec![0.0; a * a];
    for i in 0..scores.rows {
        let row: Vec<f64> = scores.row(i).iter().zip(mean).map(|(t, m)| t - m).collect();
        for r in 0..a {
            for c in 0..a {
                gram[r * a + c] += row[r] * row[c];
            }
        }
    }
    gram
}

fn quadratic_leverage(scores: &Mat, mean: &[f64], inverse: &[f64], n: usize) -> Vec<f64> {
    let a = scores.cols;
    (0..scores.rows)
        .map(|i| {
            let d: Vec<f64> = scores.row(i).iter().zip(mean).map(|(t, m)| t - m).collect();
            let quadratic: f64 = (0..a)
                .map(|r| d[r] * (0..a).map(|c| inverse[r * a + c] * d[c]).sum::<f64>())
                .sum();
            1.0 / n as f64 + quadratic
        })
        .collect()
}

/// Moore-Penrose inverse of a symmetric matrix (MATLAB `pinv`: singular
/// values above max(size) eps(largest)).
fn pinv_symmetric(a: &[f64], k: usize) -> Vec<f64> {
    let m = Mat::new(k, k, a.to_vec()).expect("k x k");
    let svd = svd_econ(&m);
    let largest = svd.s.first().copied().unwrap_or(0.0);
    let tolerance = k as f64 * eps_of(largest);
    let mut out = vec![0.0; k * k];
    for (c, &s) in svd.s.iter().enumerate() {
        if s > tolerance {
            for r in 0..k {
                for q in 0..k {
                    out[r * k + q] += svd.v.get(r, c) * svd.u.get(q, c) / s;
                }
            }
        }
    }
    out
}

/// PATworks `newRowLeverage`: `1/N + (t - tbar) inv(Tc'Tc) (t - tbar)'` of
/// rows `scores` against the N calibration scores `calibration` (not bounded
/// by 1). The pseudo-inverse replaces the inverse when the reciprocal
/// condition (1-norm) of Tc'Tc is at most 1e-12.
pub fn new_row_leverage(calibration: &Mat, scores: &Mat) -> Vec<f64> {
    let n = calibration.rows;
    let a = calibration.cols;
    if a == 0 {
        return vec![1.0 / n as f64; scores.rows];
    }
    let mean = calibration.column_means();
    let gram = centred_gram(calibration, &mean);
    let norm1 = |m: &[f64]| {
        (0..a)
            .map(|c| (0..a).map(|r| m[r * a + c].abs()).sum::<f64>())
            .fold(0.0, f64::max)
    };
    let inverse = invert_spd(&gram, a)
        .filter(|inv| 1.0 / (norm1(&gram) * norm1(inv)) > 1e-12)
        .unwrap_or_else(|| pinv_symmetric(&gram, a));
    quadratic_leverage(scores, &mean, &inverse, n)
}

/// The triage class of a sample (PATworks `triageArchetypes`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Archetype {
    Inlier,
    /// T² above its limit, Q and the assay signal not.
    GoodLeverage,
    /// Q above its limit.
    SpectralResidual,
    /// Training rows: Cook's distance above 4/N and |studentized| > 2;
    /// other rows: |studentized| > 2.
    InfluentialAssaySuspect,
    /// Neither T² nor Q.
    NotAssessed,
}

impl Archetype {
    pub fn as_str(self) -> &'static str {
        match self {
            Archetype::Inlier => "inlier",
            Archetype::GoodLeverage => "good-leverage",
            Archetype::SpectralResidual => "spectral-residual",
            Archetype::InfluentialAssaySuspect => "influential-assay-suspect",
            Archetype::NotAssessed => "not-assessed",
        }
    }
}

/// PATworks `triageArchetypes` (a NaN statistic is never above its limit).
pub fn triage_archetype(
    reduced_t2: f64,
    reduced_q: f64,
    normalized_cook: f64,
    abs_studentized: f64,
    training: bool,
) -> Archetype {
    let high_t2 = reduced_t2 > 1.0;
    let high_q = reduced_q > 1.0;
    let high_assay = (training && normalized_cook > 1.0 && abs_studentized > 2.0)
        || (!training && abs_studentized > 2.0);
    if reduced_t2.is_nan() && reduced_q.is_nan() {
        Archetype::NotAssessed
    } else if high_assay {
        Archetype::InfluentialAssaySuspect
    } else if high_q {
        Archetype::SpectralResidual
    } else if high_t2 {
        Archetype::GoodLeverage
    } else {
        Archetype::Inlier
    }
}

/// One row of the diagnostics table.
#[derive(Clone, Debug, PartialEq)]
pub struct SampleRow {
    pub training: bool,
    pub reference: f64,
    pub predicted: f64,
    pub residual: f64,
    pub leverage: f64,
    pub studentized_residual: f64,
    pub t2: f64,
    pub q: f64,
    pub cooks_distance: f64,
    pub reduced_t2: f64,
    pub reduced_q: f64,
    pub normalized_cooks_d: f64,
    pub abs_studentized_y: f64,
    pub archetype: Archetype,
}

/// The limits of the table (PATworks `sampleDiagnostics` LIMITS).
#[derive(Clone, Debug, PartialEq)]
pub struct SampleLimits {
    pub t2_calibration_limit: f64,
    pub t2_prediction_limit: f64,
    /// The Jackson-Mudholkar Q limit, at least the smallest normal double.
    pub q_critical: f64,
    /// 4/N.
    pub cooks_d_cutoff: f64,
    /// 2.
    pub studentized_cutoff: f64,
    pub confidence: f64,
    pub num_training: usize,
    pub num_components: usize,
    /// The components the statistics use (fewer than `num_components` when
    /// a PLS extracted fewer stable ones).
    pub stable_components: usize,
}

/// `sampleDiagnostics` of a PLS (one or more responses) or PCR model.
#[derive(Clone, Debug)]
pub struct SampleDiagnostics {
    /// "pls" or "pcr".
    pub model_kind: &'static str,
    /// The training rows, then the other rows, each in its given order.
    pub rows: Vec<SampleRow>,
    pub limits: SampleLimits,
}

/// Options of [`sample_diagnostics`].
#[derive(Clone, Copy, Debug)]
pub struct SampleDiagnosticsOptions<'a> {
    pub confidence: f64,
    /// 0-based response column to diagnose.
    pub response: usize,
    /// `Method="refit"` for Cook's distance (the raw training rows and the
    /// preprocessing); `None`: "conditional".
    pub refit: Option<&'a RefitPlan<'a>>,
}

impl Default for SampleDiagnosticsOptions<'_> {
    fn default() -> Self {
        SampleDiagnosticsOptions {
            confidence: 0.95,
            response: 0,
            refit: None,
        }
    }
}

/// The diagnostics table (PATworks `sampleDiagnostics` through
/// `outlierTriage`). `x_train`, `y_train`: the model's own calibration rows
/// (model input) and responses (n x q, finite); `x_other`, `y_other`: other
/// rows (m x q; a NaN or infinite reference gives NaN in the
/// response-based columns of its row). An MLR, or a PCR without intercept,
/// is refused (`patworks:diagnostics:UnsupportedModel`).
pub fn sample_diagnostics(
    model: Regression,
    x_train: &Mat,
    y_train: &Mat,
    x_other: &Mat,
    y_other: &Mat,
    options: SampleDiagnosticsOptions,
) -> Result<SampleDiagnostics> {
    let unsupported = |reason: &str| Error::new("patworks:diagnostics:UnsupportedModel", reason);
    let (kind, latent) = match model {
        Regression::Mlr(_) => {
            return Err(unsupported(
                "sampleDiagnostics supports PLS and PCR, not MLR. For MLR use regressionInfluence (leverage and Cook's distance).",
            ))
        }
        Regression::Pcr(m) if !m.options.fit_intercept => {
            return Err(unsupported(
                "sampleDiagnostics supports PCR with FitIntercept=true only: without centring the scores are not centred, so Hotelling T² and the 1/N term of the leverage are undefined. Refit with FitIntercept=true or use regressionInfluence.",
            ))
        }
        Regression::Pcr(m) => ("pcr", Latent::Pcr(m)),
        Regression::Pls(m) => ("pls", Latent::Pls(m)),
        Regression::Pls2(m) => ("pls", Latent::Pls2(m)),
    };
    let confidence = options.confidence;
    check_confidence(confidence)?;
    let q_count = model.num_responses();
    let r = options.response;
    if r >= q_count {
        return Err(Error::new(
            "patworks:diagnostics:InvalidTarget",
            format!(
                "Response ({}) exceeds the {q_count} response column(s).",
                r + 1
            ),
        ));
    }
    for x in [x_train, x_other] {
        if x.rows > 0 {
            check_rows(model, x)?;
        }
    }
    if !y_train.is_finite() {
        return Err(Error::new(
            "patworks:diagnostics:MissingResponses",
            "Every training row needs a finite reference value.",
        ));
    }
    check_responses(y_train, x_train.rows, q_count)?;
    if y_other.rows != x_other.rows || (x_other.rows > 0 && y_other.cols != q_count) {
        return Err(Error::new(
            "patworks:diagnostics:ResponseSize",
            format!(
                "YTest must have {} rows and {q_count} response columns.",
                x_other.rows
            ),
        ));
    }
    let n = x_train.rows;
    let pcr = kind == "pcr";

    // T² and Q of the calibration rows, and their limits.
    let scores_cal = latent.scores(x_train)?;
    let (mut t2_cal_limit, mut t2_pred_limit, q_limit, mut t2_cal, q_cal, t2_detector);
    if let Regression::Pcr(m) = model {
        // pcrLatent: T² over all A components with the PCA score variances.
        (t2_cal_limit, t2_pred_limit) =
            hotelling_limits(m.num_samples, m.num_components, confidence);
        t2_cal = pcr_t2(&scores_cal, &m.explained_variance);
        q_cal = row_sums_of_squares(&latent.residual(x_train)?);
        q_limit = QResiduals::limits(latent, x_train, confidence)?[0].max(f64::MIN_POSITIVE);
        t2_detector = None;
    } else {
        let t2 = HotellingT2::fit(latent, confidence)?;
        let q = QResiduals::fit(latent, x_train, QLimit::JacksonMudholkar, confidence)?;
        t2_cal_limit = t2.calibration_limit;
        t2_pred_limit = t2.prediction_limit;
        q_limit = q.critical_value.max(f64::MIN_POSITIVE);
        t2_cal = t2.statistics(latent, x_train)?;
        q_cal = q.statistics(latent, x_train)?;
        t2_detector = Some(t2);
    }
    let influence = regression_influence(model, x_train, y_train, None, options.refit)?;
    let cook_limit = 4.0 / n as f64;
    let last = influence.counts.len() - 1;
    let count = influence.counts[last];
    let res_cal: Vec<f64> = (0..n)
        .map(|i| influence.residuals[last].get(i, r))
        .collect();
    let lev_cal = influence.leverage[last].clone();
    let sse: f64 = res_cal.iter().map(|e| e * e).sum();
    let mse = |p_eff: usize| (sse / (n as f64 - p_eff as f64).max(1.0)).max(f64::MIN_POSITIVE);
    let mut mse_cal = mse(count + 1);

    // Studentized residuals: the detector for PLS (one definition), the
    // closed form on the informative components otherwise.
    let mut stable = count;
    let mut detector = None;
    if let Some(max_stable) = model.max_stable_components() {
        if max_stable > 0 {
            stable = stable.min(max_stable);
        }
        if stable == count {
            match StudentizedResiduals::fit(model, x_train, y_train, 0.95) {
                Ok(d) => detector = Some(d),
                Err(e) if e.id == "patworks:outliers:SingularScores" => {
                    stable = influence.design_rank[last].saturating_sub(1);
                }
                Err(e) => return Err(e),
            }
        }
        if detector.is_none() {
            mse_cal = mse(influence.design_rank[last]);
        }
    }
    let mut cook_path = last;
    let mut stable_variance = Vec::new();
    if !pcr && stable < count {
        (t2_cal_limit, t2_pred_limit) = hotelling_limits(n, stable, confidence);
        let stable_scores = scores_cal.select_columns(0, stable);
        stable_variance = column_variances(&stable_scores);
        t2_cal = pcr_t2(&stable_scores, &stable_variance);
        if !influence.valid_components[last] {
            if let Some(k) = influence.counts.iter().position(|&c| c == stable) {
                cook_path = k;
            }
        }
    }
    let cook_cal: Vec<f64> = (0..n)
        .map(|i| influence.cooks_distance[cook_path].get(i, r))
        .collect();
    let q_responses = q_count;
    let signed_cal: Vec<f64> = match &detector {
        None => (0..n)
            .map(|i| res_cal[i] / (mse_cal * (1.0 - lev_cal[i]).max(f64::EPSILON)).sqrt())
            .collect(),
        Some(d) => {
            let values = d.values(model, x_train, y_train, true)?;
            (0..n).map(|i| values[i * q_responses + r]).collect()
        }
    };
    let pred_cal = model.predict(x_train)?;
    let mut rows = Vec::with_capacity(n + x_other.rows);
    for i in 0..n {
        let reference = y_train.get(i, r);
        let predicted = pred_cal.get(i, r);
        rows.push(table_row(
            true,
            reference,
            predicted,
            lev_cal[i],
            signed_cal[i],
            t2_cal[i],
            q_cal[i],
            cook_cal[i],
            t2_cal_limit,
            q_limit,
            cook_limit,
        ));
    }

    if x_other.rows > 0 {
        let m = x_other.rows;
        let scores_te = latent.scores(x_other)?;
        let t2_te = if let Regression::Pcr(p) = model {
            pcr_t2(&scores_te, &p.explained_variance)
        } else if stable < count {
            pcr_t2(&scores_te.select_columns(0, stable), &stable_variance)
        } else {
            t2_detector
                .as_ref()
                .expect("PLS T² detector")
                .statistics(latent, x_other)?
        };
        let q_te = row_sums_of_squares(&latent.residual(x_other)?);
        let pred_te = model.predict(x_other)?;
        let e_te: Vec<f64> = (0..m)
            .map(|i| {
                let y = y_other.get(i, r);
                if y.is_finite() {
                    y - pred_te.get(i, r)
                } else {
                    f64::NAN
                }
            })
            .collect();
        let used = stable.min(scores_cal.cols);
        let h_te = new_row_leverage(
            &scores_cal.select_columns(0, used),
            &scores_te.select_columns(0, used),
        );
        let signed_te: Vec<f64> = match &detector {
            None => (0..m)
                .map(|i| e_te[i] / (mse_cal * (1.0 + h_te[i])).sqrt())
                .collect(),
            Some(d) => {
                // A missing reference gives NaN; other responses do not matter.
                let mut filled = y_other.clone();
                for v in &mut filled.data {
                    if !v.is_finite() {
                        *v = 0.0;
                    }
                }
                let values = d.values(model, x_other, &filled, false)?;
                (0..m)
                    .map(|i| {
                        if e_te[i].is_finite() {
                            values[i * q_responses + r]
                        } else {
                            f64::NAN
                        }
                    })
                    .collect()
            }
        };
        for i in 0..m {
            let y = y_other.get(i, r);
            rows.push(table_row(
                false,
                if y.is_finite() { y } else { f64::NAN },
                pred_te.get(i, r),
                h_te[i],
                signed_te[i],
                t2_te[i],
                q_te[i],
                f64::NAN,
                t2_pred_limit,
                q_limit,
                cook_limit,
            ));
        }
    }
    Ok(SampleDiagnostics {
        model_kind: kind,
        rows,
        limits: SampleLimits {
            t2_calibration_limit: t2_cal_limit,
            t2_prediction_limit: t2_pred_limit,
            q_critical: q_limit,
            cooks_d_cutoff: cook_limit,
            studentized_cutoff: 2.0,
            confidence,
            num_training: n,
            num_components: model.num_components().unwrap_or(0),
            stable_components: stable,
        },
    })
}

/// sum_a t_a^2 / variance_a per row.
fn pcr_t2(scores: &Mat, variances: &[f64]) -> Vec<f64> {
    (0..scores.rows)
        .map(|i| {
            scores
                .row(i)
                .iter()
                .zip(variances)
                .map(|(t, v)| t * t / v)
                .sum()
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn table_row(
    training: bool,
    reference: f64,
    predicted: f64,
    leverage: f64,
    studentized: f64,
    t2: f64,
    q: f64,
    cook: f64,
    t2_limit: f64,
    q_limit: f64,
    cook_limit: f64,
) -> SampleRow {
    let reduced_t2 = t2 / t2_limit;
    let reduced_q = q / q_limit;
    let normalized_cooks_d = cook / cook_limit;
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
        cooks_distance: cook,
        reduced_t2,
        reduced_q,
        normalized_cooks_d,
        abs_studentized_y,
        archetype: triage_archetype(
            reduced_t2,
            reduced_q,
            normalized_cooks_d,
            abs_studentized_y,
            training,
        ),
    }
}
