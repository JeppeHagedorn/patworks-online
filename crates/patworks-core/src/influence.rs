//! Cook's distance and leverage of every calibration sample of a regression.
//! Port of `patworks.diagnostics.regressionInfluence` (with its internal
//! `influenceRefit`) and of the detector `patworks.outliers.CooksDistance`.
//!
//! For each requested component count A (one full-design path for MLR) the
//! fitted model's design is fixed: the scores `T(:, 1:A)` of a PCR or PLS,
//! the centred (scaled) variables of an MLR. With an intercept the columns
//! are centred; each column is divided by its largest absolute value (MLR:
//! all by the largest), and its thin SVD keeps the singular values above
//! `max(n, A) eps s1`. U, the kept left singular vectors (re-centred and
//! orthonormalised with an intercept), spans the design; the design rank is
//! their number plus the intercept. Then, per response,
//!
//! - fitted `yhat = U U' (y - ybar) + ybar`, residual `e = y - yhat`;
//! - leverage `h = sum(U.^2, 2) + 1/n` (with an intercept), clipped to [0, 1];
//! - Cook (1977): `D = e^2 / (p s^2) * h / (1 - h)^2`, p the design rank,
//!   `s^2 = SSE / (n - p)`, computed on `e / max|e|` so that no square
//!   overflows or underflows.
//!
//! D is NaN (and `defined` false) where it is undefined: unit leverage (row i
//! alone fixes a direction of the design: `1 - h <= 64 eps max(n, p)`), an
//! exact fit (`max|e| sqrt(sum (e/max|e|)^2) <= 32 eps(max|y|) sqrt(n)`), no
//! residual degrees of freedom, or a PLS count beyond its stable
//! components. PATworks checks that the rows given are the model's own
//! calibration rows, in order, before anything else: their means, scores and
//! the least-squares fit must reproduce the fitted model to 128 eps n of
//! their magnitude (`patworks:diagnostics:InfluenceCalibrationOnly`).
//!
//! `Method="refit"` ([`RefitPlan`]) deletes each calibration row in turn,
//! refits the preprocessing and the model on the others with the same
//! settings, and measures how far the predictions of all n rows move:
//! `D_i = ||yhat - yhat_(i)||^2 / (p s^2)` with the p and s^2 above
//! (Cook 1977, the deletion form). For OLS without preprocessing it equals
//! the classical formula; for PCR and PLS it also measures the change of
//! the latent basis.

use crate::error::{Error, Result};
use crate::linear::RegressionOptions;
use crate::matrix::{dot, Mat};
use crate::mlr::Mlr;
use crate::outliers::Latent;
use crate::pcr::Pcr;
use crate::pls::Pls;
use crate::pls2::{Algorithm, Pls2, Pls2Options};
use crate::supervised_pipeline::{check_groups, Chain, SplitChain};
use crate::svd::svd_econ;

const EPS: f64 = f64::EPSILON;

/// MATLAB `eps(x)`: the spacing of doubles at `|x|`.
pub(crate) fn eps_of(x: f64) -> f64 {
    let a = x.abs();
    if !a.is_finite() {
        f64::NAN
    } else if a == f64::MAX {
        2f64.powi(971)
    } else {
        a.next_up() - a
    }
}

/// A fitted regression model whose calibration influence can be measured.
#[derive(Clone, Copy, Debug)]
pub enum Regression<'a> {
    Mlr(&'a Mlr),
    Pcr(&'a Pcr),
    Pls(&'a Pls),
    /// PLS with one or more responses.
    Pls2(&'a Pls2),
}

impl<'a> Regression<'a> {
    pub fn num_responses(&self) -> usize {
        match self {
            Regression::Pls2(m) => m.num_responses(),
            _ => 1,
        }
    }

    pub fn num_features(&self) -> usize {
        self.x_mean().len()
    }

    /// Rows the model was fitted on.
    pub fn num_samples(&self) -> usize {
        match self {
            Regression::Mlr(m) => m.num_samples,
            Regression::Pcr(m) => m.num_samples,
            Regression::Pls(m) => m.x_scores.rows,
            Regression::Pls2(m) => m.x_scores.rows,
        }
    }

    /// Components of a latent model (`None` for MLR).
    pub fn num_components(&self) -> Option<usize> {
        match self {
            Regression::Mlr(_) => None,
            Regression::Pcr(m) => Some(m.num_components),
            Regression::Pls(m) => Some(m.num_components),
            Regression::Pls2(m) => Some(m.num_components),
        }
    }

    /// PLS: the components extracted before the stopping rule fired.
    pub fn max_stable_components(&self) -> Option<usize> {
        match self {
            Regression::Pls(m) => Some(m.max_stable_components),
            Regression::Pls2(m) => Some(m.max_stable_components),
            _ => None,
        }
    }

    pub fn fit_intercept(&self) -> bool {
        match self {
            Regression::Mlr(m) => m.options.fit_intercept,
            Regression::Pcr(m) => m.options.fit_intercept,
            // PLS always centres.
            _ => true,
        }
    }

    fn x_mean(&self) -> &[f64] {
        match self {
            Regression::Mlr(m) => &m.x_mean,
            Regression::Pcr(m) => &m.x_mean,
            Regression::Pls(m) => &m.x_mean,
            Regression::Pls2(m) => &m.x_mean,
        }
    }

    fn y_mean(&self) -> Vec<f64> {
        match self {
            Regression::Mlr(m) => vec![m.y_mean],
            Regression::Pcr(m) => vec![m.y_mean],
            Regression::Pls(m) => vec![m.y_mean],
            Regression::Pls2(m) => m.y_mean.clone(),
        }
    }

    /// The latent model behind a PCR or PLS (its scores, T² and Q).
    pub fn latent(&self) -> Option<Latent<'a>> {
        match *self {
            Regression::Mlr(_) => None,
            Regression::Pcr(m) => Some(Latent::Pcr(m)),
            Regression::Pls(m) => Some(Latent::Pls(m)),
            Regression::Pls2(m) => Some(Latent::Pls2(m)),
        }
    }

    /// n x q predictions with every fitted component.
    pub fn predict(&self, x: &Mat) -> Result<Mat> {
        match self {
            Regression::Mlr(m) => Mat::new(x.rows, 1, m.predict(x)?),
            Regression::Pcr(m) => Mat::new(x.rows, 1, m.predict(x)?),
            Regression::Pls(m) => Mat::new(x.rows, 1, m.predict(x)?),
            Regression::Pls2(m) => m.predict(x),
        }
    }

    /// The model with the same settings, for deletion refits.
    pub fn template(&self) -> RefitModel {
        match self {
            Regression::Mlr(m) => RefitModel::Mlr(m.options),
            Regression::Pcr(m) => RefitModel::Pcr(m.options),
            Regression::Pls(m) => RefitModel::Pls { scale: m.scale },
            Regression::Pls2(m) => RefitModel::Pls2 {
                scale: m.scale,
                algorithm: m.algorithm,
            },
        }
    }
}

/// The unfitted model a deletion refit fits (PATworks `terminalTemplate`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum RefitModel {
    Mlr(RegressionOptions),
    Pcr(RegressionOptions),
    Pls { scale: bool },
    Pls2 { scale: bool, algorithm: Algorithm },
}

/// `Method="refit"`: the raw calibration rows, the steps that produced the
/// model's input from them, the group code of each row for the steps that
/// read one, and the rows to delete (`None`: every row; PATworks `RefitRows`,
/// here 0-based).
#[derive(Clone, Copy, Debug)]
pub struct RefitPlan<'a> {
    pub x: &'a Mat,
    pub axis: Option<&'a [f64]>,
    pub chain: &'a Chain,
    pub groups: Option<&'a [usize]>,
    pub rows: Option<&'a [usize]>,
    /// The responses the steps learn from, where they are more than the
    /// model's (one model per response); `None`: those of the model.
    pub responses: Option<&'a Mat>,
}

/// State of the deleted-row refit of one row and component path.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefitStatus {
    /// `Method="conditional"`: no refit.
    None,
    Ok,
    Failed,
    /// The deleted PLS extracted fewer stable components than this count.
    UnstableDeletedComponents,
    /// Unit leverage: the model without the row is not estimable.
    DeletedDesignNotEstimable,
    /// Not in the refit rows.
    NotRequested,
}

impl RefitStatus {
    /// PATworks' status text.
    pub fn as_str(self) -> &'static str {
        match self {
            RefitStatus::None => "",
            RefitStatus::Ok => "ok",
            RefitStatus::Failed => "failed",
            RefitStatus::UnstableDeletedComponents => "unstable-deleted-components",
            RefitStatus::DeletedDesignNotEstimable => "deleted-design-not-estimable",
            RefitStatus::NotRequested => "not-requested",
        }
    }
}

/// `regressionInfluence` output. Per component path `k` (count
/// `counts[k]`): n x q matrices, n-vectors and q-vectors as named.
#[derive(Clone, Debug)]
pub struct Influence {
    pub counts: Vec<usize>,
    pub num_samples: usize,
    pub num_responses: usize,
    pub fit_intercept: bool,
    /// `true` after a deletion refit (`Method="refit"`).
    pub refit: bool,
    /// MLR: the full design (one path, count 1).
    pub is_mlr: bool,
    pub cooks_distance: Vec<Mat>,
    pub defined: Vec<Vec<bool>>,
    pub leverage: Vec<Vec<f64>>,
    pub high_leverage: Vec<Vec<bool>>,
    pub residuals: Vec<Mat>,
    /// The least-squares fit on the design.
    pub predictions: Vec<Mat>,
    /// The fitted model's own predictions (agree with `predictions`).
    pub model_predictions: Vec<Mat>,
    pub prediction_agreement: Vec<Vec<f64>>,
    pub error_variance: Vec<Vec<f64>>,
    pub log_error_variance: Vec<Vec<f64>>,
    /// max |e| per response.
    pub residual_scale: Vec<Vec<f64>>,
    /// sum (e / max|e|)^2 per response.
    pub scaled_energy: Vec<Vec<f64>>,
    pub perfect_fit: Vec<Vec<bool>>,
    pub design_rank: Vec<usize>,
    pub residual_df: Vec<isize>,
    pub valid_components: Vec<bool>,
    /// 4 / n, a screening line, not a confidence limit.
    pub threshold: f64,
    /// Per path, per row (`RefitStatus::None` without a refit).
    pub refit_status: Vec<Vec<RefitStatus>>,
    /// Per row: the error of a failed refit (identifier, message).
    pub refit_errors: Vec<Option<(String, String)>>,
}

impl Influence {
    /// PATworks' `Definition`.
    pub fn definition(&self) -> &'static str {
        if self.refit {
            "deleted-case-prediction-influence"
        } else if self.is_mlr {
            "ordinary-least-squares-fixed-design"
        } else {
            "conditional-fixed-score-basis"
        }
    }

    /// Only the last component path (PATworks `CooksDistance` `finalPath`).
    pub fn final_path(mut self) -> Self {
        fn last<T>(v: &mut Vec<T>) {
            let item = v.pop();
            v.clear();
            v.extend(item);
        }
        last(&mut self.counts);
        last(&mut self.cooks_distance);
        last(&mut self.defined);
        last(&mut self.leverage);
        last(&mut self.high_leverage);
        last(&mut self.residuals);
        last(&mut self.predictions);
        last(&mut self.model_predictions);
        last(&mut self.prediction_agreement);
        last(&mut self.error_variance);
        last(&mut self.log_error_variance);
        last(&mut self.residual_scale);
        last(&mut self.scaled_energy);
        last(&mut self.perfect_fit);
        last(&mut self.design_rank);
        last(&mut self.residual_df);
        last(&mut self.valid_components);
        last(&mut self.refit_status);
        self
    }
}

fn calibration_error(message: &str) -> Error {
    Error::new("patworks:diagnostics:InfluenceCalibrationOnly", message)
}

/// PATworks `checkAgreement`: `actual` (rows x cols, row-major) must equal
/// `expected` to 128 eps max(n, 1) |expected| + 16 eps(|expected|), with
/// |expected| the largest magnitude of each column.
pub(crate) fn check_agreement(
    actual: &[f64],
    expected: &[f64],
    cols: usize,
    n: usize,
    message: &str,
) -> Result<()> {
    if actual.len() != expected.len() || cols == 0 || !expected.len().is_multiple_of(cols) {
        return Err(calibration_error(message));
    }
    let mut magnitude = vec![0.0f64; cols];
    for (k, e) in expected.iter().enumerate() {
        magnitude[k % cols] = magnitude[k % cols].max(e.abs());
    }
    let tolerance: Vec<f64> = magnitude
        .iter()
        .map(|m| {
            let m = m.max(f64::MIN_POSITIVE);
            128.0 * EPS * n.max(1) as f64 * m + 16.0 * eps_of(m)
        })
        .collect();
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        if (a - e).abs() > tolerance[k % cols] {
            return Err(calibration_error(message));
        }
    }
    Ok(())
}

/// Responses as PATworks `responseMatrix` checks them.
pub(crate) fn check_responses(y: &Mat, n: usize, q: usize) -> Result<()> {
    if y.data.is_empty() {
        return Err(Error::new(
            "patworks:diagnostics:MissingResponses",
            "Calibration response values Y are required.",
        ));
    }
    if !y.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Responses must be finite (no NaN or Inf).",
        ));
    }
    if y.rows != n {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            "Responses must have one row per input sample.",
        ));
    }
    if y.cols != q {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            format!("Expected {q} response columns, received {}.", y.cols),
        ));
    }
    Ok(())
}

/// PATworks `designBasis`: an orthonormal basis U (n x r) of the centred
/// (with an intercept), column-normalised design, and the design rank.
fn design_basis(features: &Mat, intercept: bool, normalize: bool) -> (Mat, usize) {
    let (n, a) = (features.rows, features.cols);
    let mut f = features.clone();
    if intercept {
        let mean = f.column_means();
        for i in 0..n {
            for (v, m) in f.row_mut(i).iter_mut().zip(&mean) {
                *v -= m;
            }
        }
    }
    let mut scale = vec![0.0f64; a];
    for i in 0..n {
        for (s, v) in scale.iter_mut().zip(f.row(i)) {
            *s = s.max(v.abs());
        }
    }
    for s in &mut scale {
        if *s == 0.0 {
            *s = 1.0;
        }
    }
    let largest = scale.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    for i in 0..n {
        for (v, s) in f.row_mut(i).iter_mut().zip(&scale) {
            *v /= if normalize { *s } else { largest };
        }
    }
    let svd = svd_econ(&f);
    let first = svd.s.first().copied().unwrap_or(0.0);
    let tolerance = n.max(a) as f64 * EPS * first;
    let active: Vec<usize> = if first > 0.0 {
        (0..svd.s.len()).filter(|&k| svd.s[k] > tolerance).collect()
    } else {
        Vec::new()
    };
    let mut columns: Vec<Vec<f64>> = active.iter().map(|&k| svd.u.column(k)).collect();
    let rank = columns.len() + usize::from(intercept);
    if intercept && !columns.is_empty() {
        for column in &mut columns {
            let mean = column.iter().sum::<f64>() / n as f64;
            for v in column.iter_mut() {
                *v -= mean;
            }
        }
        orthonormalize(&mut columns);
    }
    (Mat::from_columns(n, &columns), rank)
}

/// An orthonormal basis of the same span (PATworks `[U, ~] = qr(U, 0)`):
/// modified Gram-Schmidt, twice.
fn orthonormalize(columns: &mut [Vec<f64>]) {
    for _ in 0..2 {
        for k in 0..columns.len() {
            let (done, rest) = columns.split_at_mut(k);
            let column = &mut rest[0];
            for previous in done.iter() {
                let projection = dot(previous, column);
                for (v, p) in column.iter_mut().zip(previous) {
                    *v -= projection * p;
                }
            }
            let norm = dot(column, column).sqrt();
            for v in column.iter_mut() {
                *v /= norm;
            }
        }
    }
}

/// Cook's distance, leverage and residuals of every calibration row (PATworks
/// `regressionInfluence`). `x` is the model's input (after the fitted
/// preprocessing) for exactly the calibration rows, in order; `y` their n x q
/// responses. `components`: the counts to evaluate (`None`: 1..A; MLR has the
/// one path `[1]`). With `refit`, Cook's distance is that of the deletion
/// refits (`Method="refit"`).
pub fn regression_influence(
    model: Regression,
    x: &Mat,
    y: &Mat,
    components: Option<&[usize]>,
    refit: Option<&RefitPlan>,
) -> Result<Influence> {
    let n = x.rows;
    let q = model.num_responses();
    check_responses(y, n, q)?;
    if x.cols != model.num_features() {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            "The prepared calibration width differs from the fitted estimator.",
        ));
    }
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra must be finite (no NaN or Inf).",
        ));
    }
    if n != model.num_samples() {
        return Err(calibration_error(
            "Supply every original calibration sample in its original order.",
        ));
    }
    let intercept = model.fit_intercept();
    if intercept {
        check_agreement(
            &x.column_means(),
            model.x_mean(),
            model.num_features(),
            n,
            "Predictor centering differs from calibration.",
        )?;
        check_agreement(
            &y.column_means(),
            &model.y_mean(),
            q,
            n,
            "Response centering differs from calibration.",
        )?;
    }
    let is_mlr = matches!(model, Regression::Mlr(_));
    let (features, counts, model_predictions) = match model {
        Regression::Mlr(m) => {
            if let Some(c) = components {
                if c != [1] {
                    return Err(Error::new(
                        "patworks:diagnostics:InfluenceComponents",
                        "MLR supports the single full-design path Components=1.",
                    ));
                }
            }
            let mut features = x.clone();
            for i in 0..n {
                for ((v, mean), scale) in features
                    .row_mut(i)
                    .iter_mut()
                    .zip(&m.x_mean)
                    .zip(&m.x_scale)
                {
                    *v = (*v - mean) / scale;
                }
            }
            let predictions = model.predict(x)?;
            (features, vec![1], vec![predictions])
        }
        _ => {
            let latent = model.latent().expect("latent model");
            let features = latent.scores(x)?;
            let stored = match model {
                Regression::Pcr(m) => &m.x_scores,
                Regression::Pls(m) => &m.x_scores,
                Regression::Pls2(m) => &m.x_scores,
                Regression::Mlr(_) => unreachable!(),
            };
            check_agreement(
                &features.data,
                &stored.data,
                features.cols,
                n,
                "Scores differ from the fitted calibration cohort.",
            )?;
            let maximum = features.cols;
            let counts: Vec<usize> = match components {
                None => (1..=maximum).collect(),
                Some(c) => c.to_vec(),
            };
            if counts.contains(&0) {
                return Err(Error::new(
                    "MATLAB:validators:mustBePositive",
                    "Components must be positive.",
                ));
            }
            let mut seen = counts.clone();
            crate::sort::sort_usize(&mut seen);
            seen.dedup();
            if counts.is_empty()
                || seen.len() != counts.len()
                || counts.iter().any(|&c| c > maximum)
            {
                return Err(Error::new(
                    "patworks:diagnostics:InfluenceComponents",
                    "Components must contain distinct fitted positive component counts.",
                ));
            }
            let predictions = path_predictions(model, x, &features, &counts)?;
            (features, counts, predictions)
        }
    };
    let paths = counts.len();
    let mut out = Influence {
        counts: counts.clone(),
        num_samples: n,
        num_responses: q,
        fit_intercept: intercept,
        refit: false,
        is_mlr,
        cooks_distance: Vec::with_capacity(paths),
        defined: Vec::with_capacity(paths),
        leverage: Vec::with_capacity(paths),
        high_leverage: Vec::with_capacity(paths),
        residuals: Vec::with_capacity(paths),
        predictions: Vec::with_capacity(paths),
        model_predictions,
        prediction_agreement: Vec::with_capacity(paths),
        error_variance: Vec::with_capacity(paths),
        log_error_variance: Vec::with_capacity(paths),
        residual_scale: Vec::with_capacity(paths),
        scaled_energy: Vec::with_capacity(paths),
        perfect_fit: Vec::with_capacity(paths),
        design_rank: Vec::with_capacity(paths),
        residual_df: Vec::with_capacity(paths),
        valid_components: Vec::with_capacity(paths),
        threshold: 4.0 / n as f64,
        refit_status: vec![vec![RefitStatus::None; n]; paths],
        refit_errors: vec![None; n],
    };
    let response_center = if intercept {
        y.column_means()
    } else {
        vec![0.0; q]
    };
    let numerical_scale: Vec<f64> = (0..q)
        .map(|k| (0..n).map(|i| y.get(i, k).abs()).fold(0.0, f64::max))
        .collect();
    for (path, &count) in counts.iter().enumerate() {
        let basis = if is_mlr {
            features.clone()
        } else {
            features.select_columns(0, count)
        };
        let (u, rank) = design_basis(&basis, intercept, !is_mlr);
        let r = u.cols;
        // U' (y - center), r x q.
        let mut coef = vec![0.0; r * q];
        for i in 0..n {
            for c in 0..r {
                let ui = u.get(i, c);
                for k in 0..q {
                    coef[c * q + k] += ui * (y.get(i, k) - response_center[k]);
                }
            }
        }
        let mut predicted = Mat::zeros(n, q);
        let mut residual = Mat::zeros(n, q);
        for i in 0..n {
            for k in 0..q {
                let fit: f64 = (0..r).map(|c| u.get(i, c) * coef[c * q + k]).sum();
                predicted.data[i * q + k] = fit + response_center[k];
                residual.data[i * q + k] = (y.get(i, k) - response_center[k]) - fit;
            }
        }
        let model_prediction = &out.model_predictions[path];
        check_agreement(
            &model_prediction.data,
            &predicted.data,
            q,
            n,
            "Supplied responses/design are inconsistent with the fitted least-squares projection.",
        )?;
        let agreement: Vec<f64> = (0..q)
            .map(|k| {
                (0..n)
                    .map(|i| (model_prediction.get(i, k) - predicted.get(i, k)).abs())
                    .fold(0.0, f64::max)
            })
            .collect();
        let leverage: Vec<f64> = (0..n)
            .map(|i| {
                let h = dot(u.row(i), u.row(i)) + f64::from(u8::from(intercept)) / n as f64;
                h.clamp(0.0, 1.0)
            })
            .collect();
        let df = n as isize - rank as isize;
        let valid_component = match model.max_stable_components() {
            Some(stable) => count <= stable,
            None => true,
        };
        let high: Vec<bool> = leverage
            .iter()
            .map(|h| 1.0 - h <= 64.0 * EPS * n.max(rank) as f64)
            .collect();
        let rs: Vec<f64> = (0..q)
            .map(|k| (0..n).map(|i| residual.get(i, k).abs()).fold(0.0, f64::max))
            .collect();
        let safe: Vec<f64> = rs.iter().map(|&v| if v == 0.0 { 1.0 } else { v }).collect();
        let energy: Vec<f64> = (0..q)
            .map(|k| (0..n).map(|i| (residual.get(i, k) / safe[k]).powi(2)).sum())
            .collect();
        let perfect: Vec<bool> = (0..q)
            .map(|k| {
                rs[k] * energy[k].sqrt() <= 32.0 * eps_of(numerical_scale[k]) * (n as f64).sqrt()
            })
            .collect();
        let mut variance = vec![f64::NAN; q];
        let mut log_variance = vec![f64::NAN; q];
        let mut cook = Mat::new(n, q, vec![f64::NAN; n * q])?;
        let mut defined = vec![false; n * q];
        if df > 0 && rank > 0 {
            let dff = df as f64;
            for k in 0..q {
                log_variance[k] = 2.0 * rs[k].ln() + (energy[k] / dff).ln();
                variance[k] = log_variance[k].exp();
            }
            for i in 0..n {
                let h = leverage[i];
                for k in 0..q {
                    let scaled = residual.get(i, k) / safe[k];
                    let value = (scaled * scaled / (rank as f64 * energy[k] / dff))
                        * (h / ((1.0 - h) * (1.0 - h)));
                    let valid = !high[i] && !perfect[k] && value.is_finite() && valid_component;
                    if valid {
                        cook.data[i * q + k] = value;
                        defined[i * q + k] = true;
                    }
                }
            }
        }
        out.cooks_distance.push(cook);
        out.defined.push(defined);
        out.leverage.push(leverage);
        out.high_leverage.push(high);
        out.residuals.push(residual);
        out.predictions.push(predicted);
        out.prediction_agreement.push(agreement);
        out.error_variance.push(variance);
        out.log_error_variance.push(log_variance);
        out.residual_scale.push(rs);
        out.scaled_energy.push(energy);
        out.perfect_fit.push(perfect);
        out.design_rank.push(rank);
        out.residual_df.push(df);
        out.valid_components.push(valid_component);
    }
    if let Some(plan) = refit {
        influence_refit(&mut out, model.template(), y, plan)?;
    }
    Ok(out)
}

/// The fitted model's predictions with each count (PATworks: PCR from its
/// scores and score coefficients, PLS from `predictAllComponents`).
fn path_predictions(
    model: Regression,
    x: &Mat,
    scores: &Mat,
    counts: &[usize],
) -> Result<Vec<Mat>> {
    let n = x.rows;
    match model {
        Regression::Pcr(m) => Ok(counts
            .iter()
            .map(|&a| pcr_path(scores, &m.score_coefficients, m.y_mean, a))
            .collect()),
        Regression::Pls(m) => {
            let all = m.predict_all_components(x)?;
            counts
                .iter()
                .map(|&a| Mat::new(n, 1, all.row(a - 1).to_vec()))
                .collect()
        }
        Regression::Pls2(m) => {
            let all = m.predict_all_components(x)?;
            Ok(counts.iter().map(|&a| all[a - 1].clone()).collect())
        }
        Regression::Mlr(_) => unreachable!(),
    }
}

/// `T(:, 1:a) * ScoreCoefficients(1:a) + YMean`.
fn pcr_path(scores: &Mat, coefficients: &[f64], y_mean: f64, a: usize) -> Mat {
    let n = scores.rows;
    let values = (0..n)
        .map(|i| dot(&scores.row(i)[..a], &coefficients[..a]) + y_mean)
        .collect();
    Mat::new(n, 1, values).expect("n x 1")
}

/// PATworks `influenceRefit`: Cook's distance from deletion refits.
fn influence_refit(
    data: &mut Influence,
    template: RefitModel,
    y: &Mat,
    plan: &RefitPlan,
) -> Result<()> {
    let n = data.num_samples;
    let q = data.num_responses;
    let paths = data.counts.len();
    if plan.x.rows != n {
        return Err(Error::new(
            "patworks:diagnostics:InfluenceRows",
            "Deleted fits require row-preserving preprocessing.",
        ));
    }
    let rows: Vec<usize> = match plan.rows {
        None => (0..n).collect(),
        Some(rows) => {
            let mut seen = rows.to_vec();
            crate::sort::sort_usize(&mut seen);
            seen.dedup();
            if rows.iter().any(|&r| r >= n) || seen.len() != rows.len() {
                return Err(Error::new(
                    "patworks:diagnostics:InfluenceRows",
                    format!(
                        "RefitRows must be distinct calibration row indices, 0 to {} (0-based).",
                        n - 1
                    ),
                ));
            }
            rows.to_vec()
        }
    };
    check_groups(plan.groups, n)?;
    let learned = plan.responses.unwrap_or(y);
    check_responses(learned, n, learned.cols)?;
    let split = SplitChain::new(plan.chain, plan.x, plan.axis);
    let mut distance: Vec<Mat> = (0..paths)
        .map(|_| Mat::new(n, q, vec![f64::NAN; n * q]).expect("n x q"))
        .collect();
    let mut defined = vec![vec![false; n * q]; paths];
    let mut status = vec![vec![RefitStatus::NotRequested; n]; paths];
    let mut errors = vec![None; n];
    for &row in &rows {
        match deleted_fit(row, data, template, y, learned, &split, plan.groups) {
            Ok(part) => {
                for path in 0..paths {
                    let (state, values) = &part[path];
                    status[path][row] = *state;
                    if *state != RefitStatus::Ok {
                        continue;
                    }
                    if data.high_leverage[path][row] {
                        status[path][row] = RefitStatus::DeletedDesignNotEstimable;
                        continue;
                    }
                    for k in 0..q {
                        let value = values[k];
                        let valid = !data.perfect_fit[path][k]
                            && data.residual_df[path] > 0
                            && value.is_finite()
                            && data.valid_components[path];
                        if valid {
                            distance[path].data[row * q + k] = value;
                            defined[path][row * q + k] = true;
                        }
                    }
                }
            }
            Err(error) => {
                for s in status.iter_mut() {
                    s[row] = RefitStatus::Failed;
                }
                errors[row] = Some((error.id.to_string(), error.message.clone()));
            }
        }
    }
    data.cooks_distance = distance;
    data.defined = defined;
    data.refit = true;
    data.refit_status = status;
    data.refit_errors = errors;
    Ok(())
}

/// Refit without `row` (the steps on the responses `learned`, the model on `y`)
/// and return, per path, its status and D_i per response.
fn deleted_fit(
    row: usize,
    data: &Influence,
    template: RefitModel,
    y: &Mat,
    learned: &Mat,
    split: &Result<SplitChain>,
    groups: Option<&[usize]>,
) -> Result<Vec<(RefitStatus, Vec<f64>)>> {
    let n = data.num_samples;
    let keep: Vec<usize> = (0..n).filter(|&i| i != row).collect();
    let all: Vec<usize> = (0..n).collect();
    let split = split.as_ref().map_err(Clone::clone)?;
    let (fitted, x_train) = split.fit(Some(learned), groups, &keep)?;
    let query = split.apply(&fitted, groups, &all)?;
    if x_train.rows != keep.len() || query.rows != n {
        return Err(Error::new(
            "patworks:diagnostics:InfluenceRows",
            "Deleted fits require row-preserving preprocessing.",
        ));
    }
    let y_train = y.select_rows(&keep);
    let largest = data.counts.iter().copied().max().unwrap_or(1);
    let column = |m: &Mat| m.column(0);
    // Per path: Some(predictions of all n rows) or None (unstable).
    let predictions: Vec<Option<Mat>> = match template {
        RefitModel::Mlr(options) => {
            let fit = Mlr::fit(&x_train, &column(&y_train), options)?;
            vec![Some(Mat::new(n, 1, fit.predict(&query)?)?)]
        }
        RefitModel::Pcr(options) => {
            let fit = Pcr::fit(&x_train, &column(&y_train), largest, options)?;
            let scores = fit.transform(&query)?;
            data.counts
                .iter()
                .map(|&a| Some(pcr_path(&scores, &fit.score_coefficients, fit.y_mean, a)))
                .collect()
        }
        RefitModel::Pls { scale } => {
            let fit = Pls::fit(&x_train, &column(&y_train), largest, scale)?;
            let all = fit.predict_all_components(&query)?;
            data.counts
                .iter()
                .map(|&a| {
                    (a <= fit.max_stable_components)
                        .then(|| Mat::new(n, 1, all.row(a - 1).to_vec()).expect("n x 1"))
                })
                .collect()
        }
        RefitModel::Pls2 { scale, algorithm } => {
            let options = Pls2Options {
                num_components: largest,
                scale,
                algorithm,
            };
            let fit = Pls2::fit(&x_train, &y_train, &options)?;
            let all = fit.predict_all_components(&query)?;
            data.counts
                .iter()
                .map(|&a| (a <= fit.max_stable_components).then(|| all[a - 1].clone()))
                .collect()
        }
    };
    let q = data.num_responses;
    predictions
        .into_iter()
        .enumerate()
        .map(|(path, prediction)| match prediction {
            None => Ok((RefitStatus::UnstableDeletedComponents, vec![f64::NAN; q])),
            Some(p) => {
                if !p.is_finite() {
                    return Err(Error::new(
                        "patworks:diagnostics:InfluenceNumerics",
                        "Deleted-fit predictions must remain finite.",
                    ));
                }
                // D_i = sum((yhat - yhat_(i)).^2)/(p s^2), both scaled by max|e|^2.
                let reference = &data.model_predictions[path];
                let values = (0..q)
                    .map(|k| {
                        let scale = data.residual_scale[path][k];
                        let denominator = data.design_rank[path] as f64
                            * data.scaled_energy[path][k]
                            / data.residual_df[path] as f64;
                        (0..n)
                            .map(|i| ((reference.get(i, k) - p.get(i, k)) / scale).powi(2))
                            .sum::<f64>()
                            / denominator
                    })
                    .collect();
                Ok((RefitStatus::Ok, values))
            }
        })
        .collect()
}

/// Cook's distance as an outlier detector (PATworks
/// `patworks.outliers.CooksDistance`): calibration rows only, -1 above the
/// line, 1 below, NaN where undefined.
#[derive(Clone, Debug)]
pub struct CooksDistance {
    /// The statistics; only the last path when no components were asked for.
    pub statistics: Influence,
    /// The screening line: `threshold`, or 4/N.
    pub critical_value: f64,
    /// Whether `critical_value` is the caller's threshold.
    pub explicit_threshold: bool,
}

impl CooksDistance {
    pub fn fit(
        model: Regression,
        x: &Mat,
        y: &Mat,
        components: Option<&[usize]>,
        threshold: Option<f64>,
        refit: Option<&RefitPlan>,
    ) -> Result<Self> {
        if let Some(t) = threshold {
            if !(t.is_finite() && t >= 0.0) {
                return Err(Error::new(
                    "MATLAB:validators:mustBeNonnegative",
                    "Threshold must be empty or a finite nonnegative scalar.",
                ));
            }
        }
        let mut statistics = regression_influence(model, x, y, components, refit)?;
        if components.is_none() {
            statistics = statistics.final_path();
        }
        let critical_value = threshold.unwrap_or(statistics.threshold);
        Ok(CooksDistance {
            statistics,
            critical_value,
            explicit_threshold: threshold.is_some(),
        })
    }

    /// Per path, n x q labels: -1 above the line, 1 otherwise, NaN where
    /// Cook's distance is undefined.
    pub fn labels(&self) -> Vec<Mat> {
        self.statistics
            .cooks_distance
            .iter()
            .map(|d| {
                let data = d
                    .data
                    .iter()
                    .map(|&v| {
                        if v.is_nan() {
                            f64::NAN
                        } else if v > self.critical_value {
                            -1.0
                        } else {
                            1.0
                        }
                    })
                    .collect();
                Mat::new(d.rows, d.cols, data).expect("same shape")
            })
            .collect()
    }
}
