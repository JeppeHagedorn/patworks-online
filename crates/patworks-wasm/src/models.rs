//! Bindings of the wave-8 model completions (extras module):
//! PLS with "ikpls2", "simpls" and "dspls" (`PlsModel.fitAlgorithm`), the
//! full `patworks.decomposition.PCA` (`PcaEstimator`: fraction counts,
//! whitening, "covariance_eigh", the covariance factor, EM imputation, TSR
//! and PMP for rows with gaps, contributions), `sampleDiagnostics` of PLS-DA
//! and KernelPLS, `modelContributions(SIMCA, Class=)`, and the prediction
//! metrics and R² of `diagnostics(X, Y)` and `score`
//! (`patworks_core::{pls_algorithms, pca_model, missing, model_completions}`).
//!
//! Results cross as [`ModelsOutput`]: numbers (f64), byte codes and a JSON
//! text, laid out as each function documents; `web/patworks.js` unpacks them.

use super::{js_error, matrix_of, whole, JsError, PcrModel, Pls2Model, PlsModel};
use crate::classification::PlsdaModel;
use crate::classifiers::SimcaModel;
use crate::regressors::RegressorModel;
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::missing::MissingMethod;
use patworks_core::outliers::Latent;
use patworks_core::pca_model::{ComponentCount, PcaModel as CorePca, PcaOptions, PcaSolverOption};
use patworks_core::sample_diagnostics::SampleDiagnostics;
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

/// A packed result (layout: see the function that made it).
#[wasm_bindgen]
pub struct ModelsOutput {
    numbers: Vec<f64>,
    codes: Vec<u8>,
    text: String,
}

#[wasm_bindgen]
impl ModelsOutput {
    #[wasm_bindgen(getter)]
    pub fn numbers(&self) -> Vec<f64> {
        self.numbers.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn codes(&self) -> Vec<u8> {
        self.codes.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn text(&self) -> String {
        self.text.clone()
    }
}

pub(crate) fn out(numbers: Vec<f64>, codes: Vec<u8>, text: String) -> ModelsOutput {
    ModelsOutput {
        numbers,
        codes,
        text,
    }
}

// ------------------------------------------------------------------ PLS algorithms

#[wasm_bindgen]
impl PlsModel {
    /// Fit with PATworks' `Algorithm`: "ikpls1" (as `fit`), "ikpls2",
    /// "simpls" or "dspls" (also 1 or 2 as text). The start module rebuilds
    /// the model from `state()` with `fromState`.
    #[wasm_bindgen(js_name = fitAlgorithm)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_algorithm(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        scale: bool,
        algorithm: &str,
    ) -> Result<PlsModel, JsError> {
        let x = matrix_of(x, rows, cols)?;
        let count = whole("num_components", num_components, 1)?;
        let algorithm = core::pls_algorithms::PlsAlgorithm::parse(algorithm).map_err(js_error)?;
        core::pls_algorithms::fit_pls(&x, y, count, scale, algorithm)
            .map(PlsModel)
            .map_err(js_error)
    }

    /// The model's X weights (p x A), rotations (p x A), Y loadings (A) and
    /// calibration scores (n x A), and its explained variance ratios:
    /// numbers `[n, p, A]` then those blocks in that order, then A X and A Y
    /// ratios, and the p means and scales of X.
    #[wasm_bindgen(js_name = latentState)]
    pub fn latent_state(&self) -> Vec<f64> {
        let m = &self.0;
        latent_blocks(
            [m.x_scores.rows, m.x_mean.len(), m.num_components],
            [
                &m.x_weights.data,
                &m.x_rotations.data,
                &m.x_loadings.data,
                &m.y_loadings,
                &m.x_scores.data,
                &m.explained_x_variance_ratio,
                &m.explained_y_variance_ratio,
                &m.x_mean,
                &m.x_std,
            ],
        )
    }
}

/// `[n, p, A]` and the blocks after it.
fn latent_blocks(shape: [usize; 3], blocks: [&[f64]; 9]) -> Vec<f64> {
    let head = shape.map(|v| v as f64);
    [&head[..], &blocks.concat()].concat()
}

/// The two blocks of a PLS from their scores, and the scores of responses.
macro_rules! block_methods {
    ($model:ident, |$m:ident| $y:expr, |$n:ident| $pls:expr) => {
        #[wasm_bindgen]
        impl $model {
            /// `PLS.inverseTransform`: the rows of the spectra as the model
            /// takes them from n x `columns` scores, at most A.
            #[wasm_bindgen(js_name = inverseTransform)]
            pub fn inverse_transform(&self, scores: &[f64], columns: f64) -> Result<Vec<f64>, JsError> {
                let $n = self;
                let m = $pls;
                let back = core::pls2::from_scores(&score_rows(scores, columns)?, &m.x_loadings, &m.x_std, &m.x_mean);
                Ok(back.map_err(js_error)?.data)
            }

            /// Its second output: the responses (of a PLS-DA the class
            /// indicators), n x q, from response scores.
            #[wasm_bindgen(js_name = inverseResponses)]
            pub fn inverse_responses(&self, scores: &[f64], columns: f64) -> Result<Vec<f64>, JsError> {
                let $m = self;
                let (loadings, std, mean) = $y;
                let back = core::pls2::from_scores(&score_rows(scores, columns)?, &loadings, &std, &mean);
                Ok(back.map_err(js_error)?.data)
            }

            /// The second output of `PLS.transform`: n x A scores of the
            /// n x q responses `y`, NaN for a row with a NaN.
            #[wasm_bindgen(js_name = responseScores)]
            pub fn response_scores(&self, y: &[f64]) -> Result<Vec<f64>, JsError> {
                let $m = self;
                let (loadings, std, mean) = $y;
                let y = score_rows(y, loadings.rows as f64)?;
                Ok(core::pls2::response_scores(&y, &loadings, &mean, &std).data)
            }
        }
    };
}

/// `values` as rows of `columns`.
fn score_rows(values: &[f64], columns: f64) -> Result<Mat, JsError> {
    let columns = whole("columns", columns, 1)?;
    matrix_of(values, (values.len() / columns) as f64, columns as f64)
}

fn responses_of(m: &core::Pls2) -> (&Mat, &[f64], &[f64]) {
    (&m.y_loadings, &m.y_std, &m.y_mean)
}

block_methods!(
    PlsModel,
    |m| (
        Mat::new(1, m.0.num_components, m.0.y_loadings.clone()).map_err(js_error)?,
        [m.0.y_std],
        [m.0.y_mean]
    ),
    |m| &m.0
);
block_methods!(Pls2Model, |m| responses_of(&m.0), |m| &m.0);
block_methods!(PlsdaModel, |m| responses_of(&m.0.pls), |m| &m.0.pls);

#[wasm_bindgen]
impl PlsdaModel {
    /// Of the class indicators: prediction = row . coef + intercept.
    #[wasm_bindgen(getter)]
    pub fn intercept(&self) -> Vec<f64> {
        self.0.pls.intercept.clone()
    }

    /// As that of `PlsModel`; the Y loadings are classes x A.
    #[wasm_bindgen(js_name = latentState)]
    pub fn latent_state(&self) -> Vec<f64> {
        latent_state_of(&self.0.pls)
    }
}

#[wasm_bindgen]
impl Pls2Model {
    /// As that of `PlsModel`; the Y loadings are responses x A.
    #[wasm_bindgen(js_name = latentState)]
    pub fn latent_state(&self) -> Vec<f64> {
        latent_state_of(&self.0)
    }

    /// p scales of X, ones without scaling.
    #[wasm_bindgen(getter, js_name = xStd)]
    pub fn x_std(&self) -> Vec<f64> {
        self.0.x_std.clone()
    }

    /// q scales of the responses, ones without scaling.
    #[wasm_bindgen(getter, js_name = yStd)]
    pub fn y_std(&self) -> Vec<f64> {
        self.0.y_std.clone()
    }
}

fn latent_state_of(m: &core::Pls2) -> Vec<f64> {
    latent_blocks(
        [m.x_scores.rows, m.x_mean.len(), m.num_components],
        [
            &m.x_weights.data,
            &m.x_rotations.data,
            &m.x_loadings.data,
            &m.y_loadings.data,
            &m.x_scores.data,
            &m.explained_x_variance_ratio,
            &m.explained_y_variance_ratio,
            &m.x_mean,
            &m.x_std,
        ],
    )
}

#[wasm_bindgen]
impl PcrModel {
    /// PATworks' `ScoreCoefficients`: A values, the regression of the
    /// centred response on the scores.
    #[wasm_bindgen(js_name = scoreCoefficients)]
    pub fn score_coefficients(&self) -> Vec<f64> {
        self.0.score_coefficients.clone()
    }
}

// ------------------------------------------------------------------ PCA

pub(crate) fn missing_of(name: &str) -> Result<Option<MissingMethod>, JsError> {
    if name.is_empty() {
        return Ok(None);
    }
    MissingMethod::parse(name).map(Some).map_err(js_error)
}

pub(crate) fn number_of(v: &Value, key: &str) -> Option<f64> {
    v.get_ci(key).and_then(Value::as_f64)
}

/// `patworks.decomposition.PCA`, fitted.
#[wasm_bindgen]
pub struct PcaEstimator(pub(crate) CorePca);

#[wasm_bindgen]
impl PcaEstimator {
    /// Fit on the rows of `x` (NaN only with missingX "em"). Options (JSON):
    /// `numComponents` (number, or null for all), `whiten`, `solver`,
    /// `storeCovariance`, `missingX` ("error" or "em"), `maxIterations`,
    /// `tolerance`.
    pub fn fit(x: &[f64], rows: f64, cols: f64, options_json: &str) -> Result<PcaEstimator, JsError> {
        let x = matrix_of(x, rows, cols)?;
        let v = Value::parse(options_json).map_err(js_error)?;
        let mut options = PcaOptions::default();
        options.num_components = match v.get_ci("numComponents") {
            None | Some(Value::Null) => ComponentCount::All,
            Some(n) => ComponentCount::from_number(n.as_f64().unwrap_or(f64::INFINITY)).map_err(js_error)?,
        };
        options.whiten = v.get_ci("whiten").and_then(Value::as_bool).unwrap_or(false);
        options.store_covariance = v.get_ci("storeCovariance").and_then(Value::as_bool).unwrap_or(false);
        if let Some(s) = v.get_ci("solver").and_then(Value::as_str) {
            options.solver = PcaSolverOption::parse(s).map_err(js_error)?;
        }
        if let Some(m) = v.get_ci("missingX").and_then(Value::as_str) {
            options.missing_em = match m {
                "error" => false,
                "em" => true,
                other => {
                    return Err(js_error(core::Error::new(
                        "MATLAB:validators:mustBeMember",
                        format!("missingX must be \"error\" or \"em\"; got \"{other}\"."),
                    )))
                }
            };
        }
        if let Some(k) = number_of(&v, "maxIterations") {
            options.max_iterations = whole("maxIterations", k, 1)?;
        }
        if let Some(t) = number_of(&v, "tolerance") {
            options.tolerance = t;
        }
        CorePca::fit(&x, &options).map(PcaEstimator).map_err(js_error)
    }

    /// This model once more, for an export that outlives `free()`.
    pub fn copy(&self) -> PcaEstimator {
        PcaEstimator(self.0.clone())
    }

    /// JSON of the fitted properties (PATworks' names in camelCase).
    pub fn details(&self) -> String {
        let m = &self.0;
        let numbers = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        let entries = Value::Array(
            m.missing_entries
                .iter()
                .map(|(r, c)| Value::Array(vec![Value::Number(*r as f64), Value::Number(*c as f64)]))
                .collect(),
        );
        Value::Object(vec![
            ("numComponentsFitted".into(), Value::Number(m.pca.num_components as f64)),
            ("numSamples".into(), Value::Number(m.pca.num_samples as f64)),
            ("solverFitted".into(), Value::String(m.options.solver.name().into())),
            ("whiten".into(), Value::Bool(m.options.whiten)),
            ("explainedVariance".into(), numbers(&m.pca.explained_variance)),
            ("explainedVarianceRatio".into(), numbers(&m.pca.explained_variance_ratio)),
            ("singularValues".into(), numbers(&m.pca.singular_values)),
            ("noiseVariance".into(), Value::Number(m.pca.noise_variance)),
            ("mean".into(), numbers(&m.pca.mean)),
            ("numIterations".into(), Value::Number(m.num_iterations as f64)),
            ("terminationReason".into(), Value::String(m.termination_reason.into())),
            ("numMissing".into(), Value::Number(m.num_missing as f64)),
            ("missingFraction".into(), Value::Number(m.missing_fraction)),
            ("missingEntries".into(), entries),
            ("imputedValues".into(), numbers(&m.imputed_values)),
            ("converged".into(), Value::Bool(m.converged())),
            ("lastRelativeChange".into(), Value::Number(m.last_relative_change)),
            ("maxAbsImputed".into(), Value::Number(m.max_abs_imputed)),
            ("maxAbsObserved".into(), Value::Number(m.max_abs_observed)),
            ("covarianceFactorColumns".into(), match &m.covariance_factor {
                Some(f) => Value::Number(f.cols as f64),
                None => Value::Null,
            }),
            ("warnings".into(), Value::Array(m.warnings.iter().map(|w| Value::String(w.clone())).collect())),
        ])
        .to_json()
    }

    /// A x p principal axes, row-major.
    #[wasm_bindgen(getter)]
    pub fn components(&self) -> Vec<f64> {
        self.0.pca.components.data.clone()
    }

    /// n x A calibration scores (never whitened), row-major.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.pca.x_scores.data.clone()
    }

    /// p x r covariance factor, row-major (empty when not stored).
    #[wasm_bindgen(getter, js_name = covarianceFactor)]
    pub fn covariance_factor(&self) -> Vec<f64> {
        self.0.covariance_factor.as_ref().map(|f| f.data.clone()).unwrap_or_default()
    }

    fn width(&self) -> f64 {
        self.0.pca.mean.len() as f64
    }

    /// Scores (whitened when `whiten`; `latent` true for the raw ones) of
    /// the rows of `x`; `missing` "", "error", "tsr" or "pmp". Numbers: rows
    /// x A; codes `[1]` when some row needed the minimum-norm estimate.
    pub fn transform(&self, x: &[f64], rows: f64, missing: &str, latent: bool) -> Result<ModelsOutput, JsError> {
        let x = matrix_of(x, rows, self.width())?;
        let method = missing_of(missing)?;
        let (s, ill) = if latent {
            self.0.transform_latent(&x, method)
        } else {
            self.0.transform(&x, method)
        }
        .map_err(js_error)?;
        Ok(out(s.data, vec![u8::from(ill)], String::new()))
    }

    /// Spectra from scores (rows x A, whitened when `whiten`).
    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(&self, scores: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let s = matrix_of(scores, rows, self.0.pca.num_components as f64)?;
        Ok(self.0.inverse_transform(&s).map_err(js_error)?.data)
    }

    /// Numbers: rows x A scores, rows x p reconstruction, rows x p residuals
    /// (NaN at gaps), rows Q, rows T². Codes `[ill-conditioned]`.
    pub fn diagnostics(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
        let x = matrix_of(x, rows, self.width())?;
        let d = self.0.diagnostics(&x, missing_of(missing)?).map_err(js_error)?;
        let mut numbers = d.scores.data;
        numbers.extend(d.reconstruction.data);
        numbers.extend(d.residuals.data);
        numbers.extend(d.q_residuals);
        numbers.extend(d.hotelling_t2);
        Ok(out(numbers, vec![u8::from(d.ill_conditioned)], String::new()))
    }

    /// The limits of T², Q and DModX with Q and DModX from the rows `x`:
    /// see `ModelLimits::numbers`.
    #[wasm_bindgen(js_name = outlierLimits)]
    pub fn outlier_limits(&self, x: &[f64], rows: f64, mean_centered: bool, confidence: f64) -> Result<Vec<f64>, JsError> {
        let x = matrix_of(x, rows, self.width())?;
        let limits = core::outliers::ModelLimits::fit(Latent::Pca(&self.0.pca), &x, mean_centered, confidence);
        Ok(limits.map_err(js_error)?.numbers())
    }

    /// modelContributions of complete rows (the layout of
    /// `PlsModel.modelContributions`).
    #[wasm_bindgen(js_name = modelContributions)]
    pub fn model_contributions(&self, x: &[f64], rows: f64) -> Result<ModelsOutput, JsError> {
        let x = matrix_of(x, rows, self.width())?;
        let r = core::contributions::model_contributions(Latent::Pca(&self.0.pca), &x).map_err(js_error)?;
        Ok(pack_contributions(
            x.rows,
            x.cols,
            r.defined_t2,
            &r.q_amplitude,
            &r.t2_amplitude,
            &r.q_residuals,
            &r.hotelling_t2,
            &r.scores,
            &r.valid_components,
        ))
    }
}

/// Numbers `[n, p, A, definedT2]`, n x p Q amplitudes, n x p T² amplitudes,
/// n Q, n T², n x A scores; codes A valid flags.
#[allow(clippy::too_many_arguments)]
fn pack_contributions(
    n: usize,
    p: usize,
    defined: bool,
    q_amplitude: &Mat,
    t2_amplitude: &Mat,
    q: &[f64],
    t2: &[f64],
    scores: &Mat,
    valid: &[bool],
) -> ModelsOutput {
    let mut numbers = vec![n as f64, p as f64, scores.cols as f64, f64::from(u8::from(defined))];
    numbers.extend(&q_amplitude.data);
    numbers.extend(&t2_amplitude.data);
    numbers.extend(q);
    numbers.extend(t2);
    numbers.extend(&scores.data);
    out(numbers, valid.iter().map(|&v| u8::from(v)).collect(), String::new())
}

// ------------------------------------------------------------------ SIMCA contributions

/// modelContributions of the model-input rows `x` for class `class`
/// (0-based) of a fitted SIMCA (layout of `pack_contributions`).
#[wasm_bindgen(js_name = simcaClassContributions)]
pub fn simca_class_contributions(model: &SimcaModel, class: f64, x: &[f64], rows: f64) -> Result<ModelsOutput, JsError> {
    let k = whole("class", class, 0)?;
    let x = matrix_of(x, rows, model.0.num_features as f64)?;
    let r = core::model_completions::simca_class_contributions(&model.0, k, &x).map_err(js_error)?;
    Ok(pack_contributions(
        x.rows,
        x.cols,
        r.defined_t2,
        &r.q_amplitude,
        &r.t2_amplitude,
        &r.q_residuals,
        &r.hotelling_t2,
        &r.scores,
        &r.valid_components,
    ))
}

// ------------------------------------------------------------------ sampleDiagnostics

/// The layout of `Diagnostics` of sampleDiagnostics: 9 limits, then 12
/// numbers per row; codes the archetypes.
fn pack_table(d: &SampleDiagnostics) -> (Vec<f64>, Vec<u8>) {
    let l = &d.limits;
    let mut numbers = vec![
        l.t2_calibration_limit,
        l.t2_prediction_limit,
        l.q_critical,
        l.cooks_d_cutoff,
        l.studentized_cutoff,
        l.confidence,
        l.num_training as f64,
        l.num_components as f64,
        l.stable_components as f64,
    ];
    let mut codes = Vec::with_capacity(d.rows.len());
    for r in &d.rows {
        numbers.extend([
            r.reference,
            r.predicted,
            r.residual,
            r.leverage,
            r.studentized_residual,
            r.t2,
            r.q,
            r.cooks_distance,
            r.reduced_t2,
            r.reduced_q,
            r.normalized_cooks_d,
            r.abs_studentized_y,
        ]);
        codes.push(r.archetype as u8);
    }
    (numbers, codes)
}

/// sampleDiagnostics of a PLS-DA model: training rows `x` (model input)
/// with class indices `labels` (0-based), other rows with theirs (-1: no
/// label or not a class). `response` 1-based class. Numbers: the table
/// layout, then per row (training then other) the class index (NaN none)
/// and the predicted class index. Text "plsda".
#[wasm_bindgen(js_name = plsdaSampleDiagnostics)]
#[allow(clippy::too_many_arguments)]
pub fn plsda_sample_diagnostics(
    model: &PlsdaModel,
    x: &[f64],
    rows: f64,
    labels: &[f64],
    other: &[f64],
    other_rows: f64,
    other_labels: &[f64],
    response: f64,
    confidence: f64,
) -> Result<ModelsOutput, JsError> {
    let p = model.0.pls.x_mean.len() as f64;
    let (xt, xo) = (matrix_of(x, rows, p)?, matrix_of(other, other_rows, p)?);
    let train: Vec<usize> = labels
        .iter()
        .map(|&v| whole("label", v, 0))
        .collect::<Result<_, _>>()?;
    let others: Vec<Option<usize>> = other_labels
        .iter()
        .map(|&v| if v >= 0.0 { whole("label", v, 0).ok() } else { None })
        .collect();
    let r = core::model_completions::plsda_sample_diagnostics(
        &model.0,
        &xt,
        &train,
        &xo,
        &others,
        whole("response", response, 1)? - 1,
        confidence,
    )
    .map_err(js_error)?;
    let (mut numbers, codes) = pack_table(&r.table);
    for (c, pc) in r.classes.iter().zip(&r.predicted_classes) {
        numbers.push(c.map_or(f64::NAN, |c| c as f64));
        numbers.push(*pc as f64);
    }
    Ok(out(numbers, codes, "plsda".into()))
}

/// sampleDiagnostics of a KernelPLS model (the table layout; text
/// "kernelpls") for the response in place `response` (from 1; none: the first),
/// of which `y` and `y_other` are the references, NaN for a row without one.
#[wasm_bindgen(js_name = kernelPlsSampleDiagnostics)]
pub fn kernel_pls_sample_diagnostics(
    model: &RegressorModel,
    x: &[f64],
    rows: f64,
    y: &[f64],
    other: &[f64],
    other_rows: f64,
    y_other: &[f64],
    response: Option<f64>,
) -> Result<ModelsOutput, JsError> {
    let response = whole("response", response.unwrap_or(1.0), 1)? - 1;
    let kernel = model.kernel_pls().ok_or_else(|| {
        js_error(core::Error::new(
            "patworks:diagnostics:UnsupportedModel",
            "sampleDiagnostics of this regressor is not defined (PATworks: PLS, PCR, PLS-DA, RobustPLS, KernelPLS).",
        ))
    })?;
    let p = kernel.x_mean.len() as f64;
    let (xt, xo) = (matrix_of(x, rows, p)?, matrix_of(other, other_rows, p)?);
    let d = core::model_completions::kernel_pls_sample_diagnostics(kernel, &xt, y, &xo, y_other, response)
        .map_err(js_error)?;
    let (numbers, codes) = pack_table(&d);
    Ok(out(numbers, codes, "kernelpls".into()))
}

// ------------------------------------------------------------------ diagnostics(X, Y) and score

/// predictionMetrics of one response: `[RMSE, MAE, Bias, SEP, Syx, R2,
/// Slope, Intercept, ReferenceSD, RPD, NumSamples]`.
#[wasm_bindgen(js_name = predictionMetrics)]
pub fn prediction_metrics(truth: &[f64], prediction: &[f64]) -> Result<Vec<f64>, JsError> {
    let m = core::model_completions::prediction_metrics(truth, prediction).map_err(js_error)?;
    Ok(vec![
        m.rmse,
        m.mae,
        m.bias,
        m.sep,
        m.syx,
        m.r2,
        m.slope,
        m.intercept,
        m.reference_sd,
        m.rpd,
        m.num_samples as f64,
    ])
}

/// R² `score`; `weights` empty for none; `pls` true for PLS.score's rules.
#[wasm_bindgen(js_name = r2Score)]
pub fn r2_score(truth: &[f64], prediction: &[f64], weights: &[f64], pls: bool) -> Result<f64, JsError> {
    let w = if weights.is_empty() { None } else { Some(weights) };
    core::model_completions::r2_score(truth, prediction, w, pls).map_err(js_error)
}
