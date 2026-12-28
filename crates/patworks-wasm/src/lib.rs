//! WebAssembly bindings for `patworks-core`.
//!
//! Matrices cross the JS boundary as flat row-major `Float64Array`s plus
//! their row and column counts (samples in rows, as in PATworks). Every call
//! copies its inputs into WASM memory and its outputs back out; fitted models
//! stay in WASM memory behind a handle that JS must `free()`.
//!
//! The page loads three modules built from this crate (tools/build.sh): the
//! `start` feature exports what the page and the synchronous parts of the
//! public API need (preprocessing, PLS, PCR, MLR, PCA, cross-validation,
//! outliers, VIP and SR, the metrics, the option checks of the monitoring
//! factories); the `extra` feature exports the rest (diagnostics, workflows,
//! PLS-DA, the PLS family's searches, transfer, monitoring models, sample
//! selection, regression statistics, PLS2), loaded on first use. Model
//! classes the diagnostics extend are in both. The `more` feature exports the
//! families of methods made from wave 12 on (`more/`, one file each), a third
//! module that loads with the first call of one of them. The default enables
//! all: one module with everything, as native tests and tools use it.
#![cfg_attr(
    not(all(feature = "start", feature = "extra", feature = "more")),
    allow(dead_code, unused_imports)
)]

#[cfg(feature = "extra")]
mod adaptation;
#[cfg(feature = "extra")]
mod augment;
#[cfg(any(feature = "start", feature = "extra"))]
mod classification;
#[cfg(feature = "extra")]
mod classifiers;
// Wave 11: design and designSpaceMC.
#[cfg(feature = "extra")]
mod design;
#[cfg(feature = "extra")]
mod diagnostics;
mod errors;
#[cfg(feature = "extra")]
mod export_model;
#[cfg(feature = "extra")]
mod mixture;
// MissingX of PLS and PLS-DA: fits with gaps, and rows with gaps.
#[cfg(feature = "extra")]
mod missing;
// Wave 8, models group: PLS algorithms, full PCA, PLS-DA/KernelPLS sampleDiagnostics, SIMCA contributions.
#[cfg(feature = "extra")]
mod models;
// Model-selection completions (wave 8): makeSplits designs.
#[cfg(feature = "extra")]
mod modelsel;
#[cfg(any(feature = "start", feature = "extra"))]
mod monitoring;
#[cfg(feature = "more")]
mod more;
#[cfg(feature = "extra")]
mod orthogonal;
#[cfg(any(feature = "start", feature = "extra"))]
mod plsfam;
// Validation group, part 2 (wave 7): assessSpectralPrecision, propagateSpectralUncertainty.
#[cfg(feature = "extra")]
mod precision;
#[cfg(feature = "extra")]
mod prep;
// Wave 11: cosmic rays from repeat scans, detector noise, Hampel points.
#[cfg(feature = "extra")]
mod raman;
#[cfg(feature = "extra")]
mod regressors;
#[cfg(feature = "extra")]
mod scalers;
#[cfg(feature = "extra")]
mod selection_workflows;
#[cfg(feature = "extra")]
mod selectors;
#[cfg(feature = "extra")]
mod smoothers;
#[cfg(any(feature = "start", feature = "extra"))]
mod state;
#[cfg(any(feature = "start", feature = "extra"))]
mod transfer;
#[cfg(feature = "extra")]
mod uncertainty;
#[cfg(feature = "extra")]
mod validation;
#[cfg(feature = "extra")]
mod workflows;

use patworks_core as core;
#[cfg(feature = "start")]
use patworks_core::preprocess::notes;
use patworks_core::Mat;
#[cfg(feature = "start")]
use std::cell::RefCell;
use wasm_bindgen::prelude::*;

use errors::{js_error, JsError};

fn matrix(x: &[f64], rows: usize, cols: usize) -> Result<Mat, JsError> {
    Mat::new(rows, cols, x.to_vec()).map_err(js_error)
}

/// A count given as a JS number (f64, so that 2^32 + 2 cannot wrap to 2 at
/// the boundary): a whole number of at least `minimum`.
fn whole(name: &str, value: f64, minimum: usize) -> Result<usize, JsError> {
    if !(value.is_finite() && value >= minimum as f64 && value.fract() == 0.0) {
        return Err(js_error(core::Error::new(
            "MATLAB:validators:mustBeInteger",
            format!(
                "{name} must be a whole number of at least {minimum}; got {}.",
                number(value)
            ),
        )));
    }
    // Above usize::MAX it exceeds any count of rows: the engine refuses it.
    Ok(if value > usize::MAX as f64 {
        usize::MAX
    } else {
        value as usize
    })
}

/// A JS number as a message shows it: whole numbers in full up to 1e15,
/// larger ones in exponent form (1e300, not 301 digits).
fn number(value: f64) -> String {
    if value.is_finite() && value.abs() >= 1e15 {
        format!("{value:e}")
    } else {
        format!("{value}")
    }
}

/// A matrix whose shape crosses as JS numbers (f64), so that a count of
/// 2^32 + 40 rows cannot wrap to 40 at the boundary.
fn matrix_of(x: &[f64], rows: f64, cols: f64) -> Result<Mat, JsError> {
    matrix(x, whole("rows", rows, 0)?, whole("cols", cols, 0)?)
}

fn regression_options(fit_intercept: bool, scale: bool) -> core::RegressionOptions {
    core::RegressionOptions {
        fit_intercept,
        scale,
    }
}

/// A hash of the sources this module was built from (build.rs): the start
/// and extras modules of one build carry the same id.
#[wasm_bindgen(js_name = sourceId)]
pub fn source_id() -> String {
    env!("PATWORKS_SOURCE_ID").to_string()
}

/// Crate version, to check that the page and the module match.
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[cfg(feature = "start")]
/// Standard normal variate of every row. Port of `patworks.preprocessing.SNV`.
#[wasm_bindgen]
pub fn snv(x: &[f64], rows: usize, cols: usize) -> Result<Vec<f64>, JsError> {
    Ok(core::snv(&matrix(x, rows, cols)?).map_err(js_error)?.data)
}

#[cfg(feature = "start")]
/// Fold id (0-based) per row. `method` is "venetian", "contiguous", "loo" or
/// "kfold". Port of `patworks.modelSelection.makeSplits`.
/// Rows (0-based) whose spread is numerically zero, so that SNV is undefined
/// for them; see `snv::flat_rows`. Rows with non-finite values are not listed.
#[wasm_bindgen(js_name = flatRows)]
pub fn flat_rows(x: &[f64], rows: usize, cols: usize) -> Result<Vec<u32>, JsError> {
    Ok(core::snv::flat_rows(&matrix(x, rows, cols)?)
        .into_iter()
        .map(|i| i as u32)
        .collect())
}

#[cfg(feature = "start")]
#[wasm_bindgen(js_name = makeFoldIds)]
pub fn make_fold_ids(
    n: usize,
    method: &str,
    num_folds: usize,
    block_size: usize,
    seed: u32,
) -> Result<Vec<u32>, JsError> {
    let method = match method {
        "venetian" => core::SplitMethod::Venetian { block_size },
        "contiguous" => core::SplitMethod::Contiguous,
        "loo" => core::SplitMethod::Loo,
        "kfold" => core::SplitMethod::KFold {
            seed: u64::from(seed),
        },
        other => return Err(JsError::new(&format!("Unknown split method \"{other}\"."))),
    };
    let ids = core::make_fold_ids(n, method, num_folds).map_err(js_error)?;
    Ok(ids.into_iter().map(|id| id as u32).collect())
}

#[cfg(feature = "start")]
/// `[RMSE, R2, bias]` of predictions against reference values. Ports of
/// `patworks.metrics.rmse` and `r2`; bias is `mean(prediction - y)`.
#[wasm_bindgen(js_name = regressionMetrics)]
pub fn regression_metrics(y: &[f64], prediction: &[f64]) -> Result<Vec<f64>, JsError> {
    if y.len() != prediction.len() || y.is_empty() {
        return Err(JsError::new(
            "Reference values and predictions must have the same, non-zero length.",
        ));
    }
    Ok(vec![
        core::metrics::rmse(y, prediction),
        core::metrics::r2(y, prediction),
        core::metrics::bias(y, prediction),
    ])
}

#[cfg(feature = "start")]
/// Every regression metric of `patworks.metrics.evaluate` for one response:
/// `[mse, rmse, mae, r2, sep, slope, syx, bias, rpd, rpdsep, referenceSD,
/// sampleCount, positiveWeightCount, totalWeight]`. `weights` holds one nonnegative
/// weight per sample (`SampleWeights`), or is empty for none. With
/// `unchecked` (and no weights) NaN and infinite values are not refused:
/// they propagate into the metrics.
#[wasm_bindgen(js_name = regressionScores)]
pub fn regression_scores(
    y: &[f64],
    prediction: &[f64],
    weights: &[f64],
    unchecked: bool,
) -> Result<Vec<f64>, JsError> {
    let s = if unchecked && weights.is_empty() {
        core::metrics::regression_scores_unchecked(y, prediction)
    } else {
        let weights = (!weights.is_empty()).then_some(weights);
        core::metrics::regression_scores(y, prediction, weights)
    }
    .map_err(js_error)?;
    Ok(vec![
        s.mse,
        s.rmse,
        s.mae,
        s.r2,
        s.sep,
        s.slope,
        s.syx,
        s.bias,
        s.rpd,
        s.rpd_sep,
        s.reference_sd,
        s.sample_count as f64,
        s.positive_weight_count as f64,
        s.total_weight,
    ])
}

#[cfg(feature = "start")]
/// `patworks.metrics.definition(name)` as JSON: `{"name", "task", "direction"}`.
#[wasm_bindgen(js_name = metricDefinition)]
pub fn metric_definition(name: &str) -> Result<String, JsError> {
    let d = core::metrics::definition(name).map_err(js_error)?;
    let text = |s: &str| core::json::Value::String(s.to_string());
    Ok(core::json::Value::Object(vec![
        ("name".into(), text(d.name)),
        ("task".into(), text(d.task)),
        ("direction".into(), text(d.direction)),
    ])
    .to_json())
}

#[cfg(feature = "extra")]
/// `[value, details] = patworks.metrics.evaluate(...)` of one regression
/// metric of `observed` and `predicted` (rows x cols, row-major) as JSON:
/// `value`, `metric`, `direction`, `perOutput`, the counts, and for "rpd" and
/// "rpdsep" also `label`, `denominator`, `referenceSD` and `predictionError`
/// (one per response). `weights` is empty for none. Infinite values are the
/// texts "Infinity" and "-Infinity", NaN is null.
#[wasm_bindgen(js_name = evaluateMetric)]
pub fn evaluate_metric(
    metric: &str,
    observed: &[f64],
    predicted: &[f64],
    rows: usize,
    cols: usize,
    weights: &[f64],
) -> Result<String, JsError> {
    use core::json::Value;
    let e = core::metrics::evaluate(
        &matrix(observed, rows, cols)?,
        &matrix(predicted, rows, cols)?,
        metric,
        (!weights.is_empty()).then_some(weights),
    )
    .map_err(js_error)?;
    let text = |s: &str| Value::String(s.to_string());
    let number = Value::Number;
    let numbers = |v: &[f64]| Value::Array(v.iter().map(|v| number(*v)).collect());
    let mut members = vec![
        ("value", number(e.value)),
        ("metric", text(e.definition.name)),
        ("direction", text(e.definition.direction)),
        ("perOutput", numbers(&e.per_output)),
        ("sampleCount", Value::Number(e.sample_count as f64)),
        (
            "positiveWeightCount",
            Value::Number(e.positive_weight_count as f64),
        ),
        ("totalWeight", number(e.total_weight)),
    ];
    if let Some(r) = &e.ratio {
        members.push(("label", text(&r.label)));
        members.push(("denominator", text(r.denominator)));
        members.push(("referenceSD", numbers(&r.reference_sd)));
        members.push(("predictionError", numbers(&r.prediction_error)));
    }
    let object = Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    );
    Ok(infinities_as_text(object).to_json())
}

#[cfg(feature = "extra")]
/// JSON has no infinities: a zero error's RPD goes as the text "Infinity".
pub(crate) fn infinities_as_text(value: core::json::Value) -> core::json::Value {
    use core::json::Value;
    match value {
        Value::Number(v) if v.is_infinite() => {
            Value::String(if v > 0.0 { "Infinity" } else { "-Infinity" }.into())
        }
        Value::Array(items) => Value::Array(items.into_iter().map(infinities_as_text).collect()),
        Value::Object(members) => Value::Object(
            members
                .into_iter()
                .map(|(k, v)| (k, infinities_as_text(v)))
                .collect(),
        ),
        other => other,
    }
}

#[cfg(feature = "extra")]
/// `patworks.metrics.regressionStatistics` of `observed` and `predicted`
/// (rows x cols, row-major; NaN marks a missing value). `options_json` is a
/// JSON object with `cohorts`, `batches`, `specimenIds`, `scanIds`,
/// `conditions`, `responseNames` (lists of strings), `numBootstraps`,
/// `confidence` and `seed`. Returns the tables as JSON (NaN as null,
/// infinities as text).
#[wasm_bindgen(js_name = regressionStatistics)]
pub fn regression_statistics(
    observed: &[f64],
    predicted: &[f64],
    rows: usize,
    cols: usize,
    options_json: &str,
) -> Result<String, JsError> {
    let options = core::json::Value::parse(options_json)
        .and_then(|value| core::RegressionStatisticsOptions::from_json(&value))
        .map_err(js_error)?;
    let result = core::regression_statistics(
        &matrix(observed, rows, cols)?,
        &matrix(predicted, rows, cols)?,
        &options,
    )
    .map_err(js_error)?;
    Ok(infinities_as_text(result.to_json()).to_json())
}

/// Fitted PCA model. Port of `patworks.decomposition.PCA`.
#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
pub struct PcaModel(core::Pca);

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl PcaModel {
    /// Fit `num_components` principal components to the rows of `x`.
    /// `solver` is PATworks' `Solver` option: `"full"` (the exact SVD only,
    /// for certified results) or `"auto"` (the default, also when left out:
    /// the fastest route whose error bound holds).
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        solver: Option<String>,
    ) -> Result<PcaModel, JsError> {
        let x = matrix_of(x, rows, cols)?;
        let count = whole("num_components", num_components, 1)?;
        let solver = match solver {
            Some(name) => core::PcaSolver::parse(&name).map_err(js_error)?,
            None => core::PcaSolver::Auto,
        };
        core::Pca::fit_with(&x, Some(count), solver)
            .map(PcaModel)
            .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = numComponents)]
    pub fn num_components(&self) -> usize {
        self.0.num_components
    }

    /// n x A calibration scores, row-major.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.x_scores.data.clone()
    }

    /// A x p principal axes (one loading vector per row), row-major.
    #[wasm_bindgen(getter)]
    pub fn components(&self) -> Vec<f64> {
        self.0.components.data.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedVariance)]
    pub fn explained_variance(&self) -> Vec<f64> {
        self.0.explained_variance.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedVarianceRatio)]
    pub fn explained_variance_ratio(&self) -> Vec<f64> {
        self.0.explained_variance_ratio.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn mean(&self) -> Vec<f64> {
        self.0.mean.clone()
    }

    /// Scores of new samples, rows x A row-major.
    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let cols = self.0.mean.len() as f64;
        Ok(self
            .0
            .transform(&matrix_of(x, rows, cols)?)
            .map_err(js_error)?
            .data)
    }

    /// Hotelling T2 then Q residuals of the samples: `[t2 (rows), q (rows)]`.
    pub fn diagnostics(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let cols = self.0.mean.len() as f64;
        let d = self
            .0
            .diagnostics(&matrix_of(x, rows, cols)?)
            .map_err(js_error)?;
        let mut out = d.hotelling_t2;
        out.extend(d.q_residuals);
        Ok(out)
    }
}

/// Fitted PLS1 model (IKPLS algorithm 1). Port of `patworks.regression.PLS`.
#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
pub struct PlsModel(core::Pls);

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl PlsModel {
    /// Fit `num_components` latent variables of `y` on the rows of `x`.
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        scale: bool,
    ) -> Result<PlsModel, JsError> {
        let x = matrix_of(x, rows, cols)?;
        let count = whole("num_components", num_components, 1)?;
        core::Pls::fit(&x, y, count, scale)
            .map(PlsModel)
            .map_err(js_error)
    }

    /// A component count of this model, 1 to A.
    fn count(&self, components: f64) -> Result<usize, JsError> {
        let count = whole("components", components, 1)?;
        if count > self.0.num_components {
            return Err(JsError::new("Component count outside the fitted range."));
        }
        Ok(count)
    }

    #[wasm_bindgen(getter, js_name = numComponents)]
    pub fn num_components(&self) -> usize {
        self.0.num_components
    }

    /// Components extracted before the PATworks stopping rule fired.
    #[wasm_bindgen(getter, js_name = maxStableComponents)]
    pub fn max_stable_components(&self) -> usize {
        self.0.max_stable_components
    }

    /// n x A calibration scores, row-major.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.x_scores.data.clone()
    }

    /// p x A weights, row-major.
    #[wasm_bindgen(getter)]
    pub fn weights(&self) -> Vec<f64> {
        self.0.x_weights.data.clone()
    }

    /// p x A loadings, row-major.
    #[wasm_bindgen(getter)]
    pub fn loadings(&self) -> Vec<f64> {
        self.0.x_loadings.data.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedX)]
    pub fn explained_x(&self) -> Vec<f64> {
        self.0.explained_x_variance_ratio.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedY)]
    pub fn explained_y(&self) -> Vec<f64> {
        self.0.explained_y_variance_ratio.clone()
    }

    /// Regression coefficients in original units using `components` LVs.
    pub fn coef(&self, components: f64) -> Result<Vec<f64>, JsError> {
        Ok(self.0.coef_with(self.count(components)?))
    }

    /// Intercept in original units using `components` LVs, so that
    /// `prediction = x . coef(components) + intercept(components)`.
    pub fn intercept(&self, components: f64) -> Result<f64, JsError> {
        let coef = self.0.coef_with(self.count(components)?);
        Ok(self.0.y_mean
            - self
                .0
                .x_mean
                .iter()
                .zip(&coef)
                .map(|(m, c)| m * c)
                .sum::<f64>())
    }

    /// Mean of each predictor in the training rows (the centring learned at fit).
    #[wasm_bindgen(getter, js_name = xMean)]
    pub fn x_mean(&self) -> Vec<f64> {
        self.0.x_mean.clone()
    }

    /// Predictions of `rows` samples using `components` LVs.
    pub fn predict(&self, x: &[f64], rows: f64, components: f64) -> Result<Vec<f64>, JsError> {
        let cols = self.0.x_mean.len() as f64;
        let components = whole("components", components, 1)?;
        self.0
            .predict_with(&matrix_of(x, rows, cols)?, components)
            .map_err(js_error)
    }

    /// A x rows predictions, row `a` using `a + 1` LVs, row-major.
    #[wasm_bindgen(js_name = predictAll)]
    pub fn predict_all(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let cols = self.0.x_mean.len() as f64;
        Ok(self
            .0
            .predict_all_components(&matrix_of(x, rows, cols)?)
            .map_err(js_error)?
            .data)
    }

    /// Scores of new samples, rows x A row-major.
    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let cols = self.0.x_mean.len() as f64;
        Ok(self
            .0
            .transform(&matrix_of(x, rows, cols)?)
            .map_err(js_error)?
            .data)
    }
}

/// Cross-validation result. Port of the pooled `plsPathSearch` summary.
#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
pub struct CvOutput(core::CvResult);

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl CvOutput {
    #[wasm_bindgen(getter, js_name = maxComponents)]
    pub fn max_components(&self) -> usize {
        self.0.max_components
    }

    #[wasm_bindgen(getter, js_name = numFolds)]
    pub fn num_folds(&self) -> usize {
        self.0.num_folds
    }

    /// Component count (1-based) with the lowest pooled RMSECV.
    #[wasm_bindgen(getter, js_name = bestNumComponents)]
    pub fn best_num_components(&self) -> usize {
        self.0.best_num_components
    }

    #[wasm_bindgen(getter)]
    pub fn rmsecv(&self) -> Vec<f64> {
        self.0.rmsecv.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn rmsec(&self) -> Vec<f64> {
        self.0.rmsec.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn r2cv(&self) -> Vec<f64> {
        self.0.r2cv.clone()
    }

    #[wasm_bindgen(getter, js_name = biasCv)]
    pub fn bias_cv(&self) -> Vec<f64> {
        self.0.bias_cv.clone()
    }

    /// A x n out-of-fold predictions, row-major.
    #[wasm_bindgen(getter, js_name = outOfFoldPredictions)]
    pub fn out_of_fold_predictions(&self) -> Vec<f64> {
        self.0.out_of_fold_predictions.data.clone()
    }

    /// K x A held-out RMSE per fold, row-major.
    #[wasm_bindgen(getter, js_name = foldRmse)]
    pub fn fold_rmse(&self) -> Vec<f64> {
        self.0.fold_rmse.data.clone()
    }
}

#[cfg(feature = "start")]
/// Cross-validate PLS with 1..`max_components` latent variables; `fold_ids`
/// holds the 0-based fold of every row.
#[wasm_bindgen(js_name = crossValidatePls)]
pub fn cross_validate_pls(
    x: &[f64],
    y: &[f64],
    rows: usize,
    cols: usize,
    fold_ids: &[u32],
    max_components: usize,
    scale: bool,
) -> Result<CvOutput, JsError> {
    let ids: Vec<usize> = fold_ids.iter().map(|id| *id as usize).collect();
    core::cross_validate_pls(&matrix(x, rows, cols)?, y, &ids, max_components, scale)
        .map(CvOutput)
        .map_err(js_error)
}

fn parse_steps(steps_json: &str) -> Result<core::pipeline::Preprocessing, JsError> {
    let value = core::json::Value::parse(steps_json).map_err(js_error)?;
    core::pipeline::Preprocessing::from_json(&value).map_err(js_error)
}

#[cfg(feature = "start")]
/// The steps of `steps_json` (a JSON list of step objects) with every option
/// resolved, as JSON: what a recipe records. Errors name the step and option.
#[wasm_bindgen(js_name = resolveSteps)]
pub fn resolve_steps(steps_json: &str) -> Result<String, JsError> {
    let steps = parse_steps(steps_json)?;
    Ok(core::json::Value::Array(steps.steps.iter().map(|s| s.to_json()).collect()).to_json())
}

#[cfg(feature = "start")]
/// Whether each step of `steps_json` is row-wise (each output row depends
/// on its own input row alone).
#[wasm_bindgen(js_name = rowwiseSteps)]
pub fn rowwise_steps(steps_json: &str) -> Result<Vec<u8>, JsError> {
    Ok(parse_steps(steps_json)?
        .steps
        .iter()
        .map(|s| u8::from(s.is_rowwise()))
        .collect())
}

#[cfg(feature = "start")]
/// A preprocessing chain fitted on calibration rows. Port of the transformer
/// steps of `patworks.Pipeline`. (The export of a model fits the steps again
/// in the extras module, whose `SupervisedPreprocessor` tells its stages: the
/// same code gives the same bits, and nothing of it is in this module.)
#[wasm_bindgen]
pub struct Preprocessor {
    fitted: core::pipeline::FittedPreprocessing,
    transformed: Vec<f64>,
    notes: RefCell<String>,
}

#[cfg(feature = "start")]
#[wasm_bindgen]
impl Preprocessor {
    /// Fit the steps of `steps_json` on the rows of `x` (axis: one value per
    /// column, or empty for none).
    pub fn fit(
        steps_json: &str,
        x: &[f64],
        rows: usize,
        cols: usize,
        axis: &[f64],
    ) -> Result<Preprocessor, JsError> {
        let steps = parse_steps(steps_json)?;
        let axis = if axis.is_empty() { None } else { Some(axis) };
        let x = matrix(x, rows, cols)?;
        let (made, said) = notes::heard(|| steps.fit_transform(&x, axis));
        let (fitted, out) = made.map_err(js_error)?;
        Ok(Preprocessor {
            fitted,
            transformed: out.data,
            notes: said.into(),
        })
    }

    /// What the steps had to say of the rows of the fit, or of the last
    /// `transform` (`core::preprocess::notes::heard`).
    #[wasm_bindgen(getter)]
    pub fn notes(&self) -> String {
        self.notes.borrow().clone()
    }

    /// The first `count` steps, for `transform`.
    pub fn first(&self, count: usize) -> Preprocessor {
        Preprocessor {
            fitted: self.fitted.first(count),
            transformed: vec![],
            notes: RefCell::default(),
        }
    }

    /// What the steps learned (`FittedPreprocessing::learned`).
    #[wasm_bindgen(getter)]
    pub fn learned(&self) -> String {
        self.fitted.learned(0)
    }

    /// The calibration rows after the chain (rows x outputColumns).
    #[wasm_bindgen(getter)]
    pub fn transformed(&self) -> Vec<f64> {
        self.transformed.clone()
    }

    /// Apply the fitted chain to new rows of the calibration width.
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let x = matrix(x, rows, self.fitted.columns_in)?;
        let (out, said) = notes::heard(|| self.fitted.transform(&x));
        *self.notes.borrow_mut() = said;
        Ok(out.map_err(js_error)?.data)
    }

    #[wasm_bindgen(getter, js_name = outputColumns)]
    pub fn output_columns(&self) -> usize {
        self.fitted.output_columns()
    }

    /// Input columns (0-based) that reach the output, in order.
    #[wasm_bindgen(getter)]
    pub fn kept(&self) -> Vec<u32> {
        self.fitted.kept.iter().map(|c| *c as u32).collect()
    }

    /// The output's axis (empty when no axis was given).
    #[wasm_bindgen(getter)]
    pub fn axis(&self) -> Vec<f64> {
        self.fitted.axis.clone().unwrap_or_default()
    }
}

#[cfg(feature = "start")]
/// Cross-validate the preprocessing chain `steps_json` followed by PLS with
/// 1..`max_components` latent variables. Leading row-wise steps are applied
/// to all rows once; later steps are fitted inside every training fold.
#[wasm_bindgen(js_name = crossValidatePipeline)]
#[allow(clippy::too_many_arguments)]
pub fn cross_validate_pipeline(
    steps_json: &str,
    x: &[f64],
    y: &[f64],
    rows: usize,
    cols: usize,
    axis: &[f64],
    fold_ids: &[u32],
    max_components: usize,
    scale: bool,
) -> Result<CvOutput, JsError> {
    let steps = parse_steps(steps_json)?;
    let ids: Vec<usize> = fold_ids.iter().map(|id| *id as usize).collect();
    let axis = if axis.is_empty() { None } else { Some(axis) };
    core::pipeline::cross_validate_pipeline_pls(
        &matrix(x, rows, cols)?,
        y,
        axis,
        &steps,
        &ids,
        max_components,
        scale,
    )
    .map(CvOutput)
    .map_err(js_error)
}

#[cfg(feature = "start")]
/// Cross-validate the preprocessing chain `steps_json` followed by `model`:
/// "pls" (1..`max_components` latent variables; `fit_intercept` must be
/// true), "pcr" (1..`max_components` principal components) or "mlr" (no
/// components: `max_components` must be 1). As `crossValidatePipeline`, which
/// is this with "pls": the same fold loop, with steps that learn from the
/// data fitted inside every training fold.
#[wasm_bindgen(js_name = crossValidateModel)]
#[allow(clippy::too_many_arguments)]
pub fn cross_validate_model(
    steps_json: &str,
    model: &str,
    x: &[f64],
    y: &[f64],
    rows: f64,
    cols: f64,
    axis: &[f64],
    fold_ids: &[u32],
    max_components: f64,
    fit_intercept: bool,
    scale: bool,
) -> Result<CvOutput, JsError> {
    let model = match model {
        "pls" if fit_intercept => core::CvModel::Pls { scale },
        "pls" => {
            return Err(js_error(core::Error::new(
                "patworks:regression:InvalidOption",
                "PLS is always mean-centred: fit_intercept must be true.",
            )))
        }
        "pcr" => core::CvModel::Pcr(regression_options(fit_intercept, scale)),
        "mlr" => core::CvModel::Mlr(regression_options(fit_intercept, scale)),
        other => {
            return Err(js_error(core::Error::new(
                "patworks:modelSelection:UnknownModel",
                format!("Unknown model \"{other}\" (pls, pcr or mlr)."),
            )))
        }
    };
    let max_components = whole("max_components", max_components, 1)?;
    let steps = parse_steps(steps_json)?;
    let ids: Vec<usize> = fold_ids.iter().map(|id| *id as usize).collect();
    let axis = if axis.is_empty() { None } else { Some(axis) };
    core::pipeline::cross_validate_pipeline(
        &matrix_of(x, rows, cols)?,
        y,
        axis,
        &steps,
        &ids,
        &model,
        max_components,
    )
    .map(CvOutput)
    .map_err(js_error)
}

fn mbsd_options(
    block_size: usize,
    statistic: &str,
    relative: bool,
    threshold: f64,
    consecutive: usize,
    max_gap: f64,
) -> Result<core::mbsd::MbsdOptions, JsError> {
    let statistic = match statistic {
        "mean" => core::mbsd::BlockStatistic::Mean,
        "pooled" => core::mbsd::BlockStatistic::Pooled,
        "max" => core::mbsd::BlockStatistic::Max,
        other => {
            return Err(JsError::new(&format!(
                "Unknown statistic \"{other}\" (mean, pooled or max)."
            )))
        }
    };
    Ok(core::mbsd::MbsdOptions {
        block_size,
        statistic,
        relative,
        threshold: if threshold.is_nan() {
            None
        } else {
            Some(threshold)
        },
        consecutive,
        max_gap: if max_gap.is_nan() {
            None
        } else {
            Some(max_gap)
        },
    })
}

#[cfg(feature = "extra")]
/// Moving-block SD of a run of scans. Port of
/// `patworks.monitoring.movingBlockSD`; NaN `threshold` or `maxGap` means
/// none, an empty `time` means scan indices.
#[wasm_bindgen]
pub struct MbsdOutput(core::mbsd::MbsdResult);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl MbsdOutput {
    #[wasm_bindgen(getter)]
    pub fn value(&self) -> Vec<f64> {
        self.0.value.clone()
    }
    #[wasm_bindgen(getter, js_name = variableSd)]
    pub fn variable_sd(&self) -> Vec<f64> {
        self.0.variable_sd.data.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn last(&self) -> Vec<u32> {
        self.0.last.iter().map(|v| *v as u32).collect()
    }
    #[wasm_bindgen(getter)]
    pub fn time(&self) -> Vec<f64> {
        self.0.time.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn below(&self) -> Vec<u8> {
        self.0.below.iter().map(|b| u8::from(*b)).collect()
    }
    #[wasm_bindgen(getter)]
    pub fn gap(&self) -> Vec<u8> {
        self.0.gap.iter().map(|b| u8::from(*b)).collect()
    }
    /// End-point scan (0-based), or -1.
    #[wasm_bindgen(getter, js_name = endPoint)]
    pub fn end_point(&self) -> i32 {
        self.0.end_point.map_or(-1, |v| v as i32)
    }
    #[wasm_bindgen(getter, js_name = endPointBlock)]
    pub fn end_point_block(&self) -> i32 {
        self.0.end_point_block.map_or(-1, |v| v as i32)
    }
    #[wasm_bindgen(getter, js_name = endPointTime)]
    pub fn end_point_time(&self) -> f64 {
        self.0.end_point_time.unwrap_or(f64::NAN)
    }
}

#[cfg(feature = "extra")]
#[wasm_bindgen(js_name = movingBlockSD)]
#[allow(clippy::too_many_arguments)]
pub fn moving_block_sd(
    x: &[f64],
    rows: usize,
    cols: usize,
    time: &[f64],
    block_size: usize,
    statistic: &str,
    relative: bool,
    threshold: f64,
    consecutive: usize,
    max_gap: f64,
) -> Result<MbsdOutput, JsError> {
    let options = mbsd_options(
        block_size,
        statistic,
        relative,
        threshold,
        consecutive,
        max_gap,
    )?;
    let time = if time.is_empty() { None } else { Some(time) };
    core::mbsd::moving_block_sd(&matrix(x, rows, cols)?, time, &options)
        .map(MbsdOutput)
        .map_err(js_error)
}

#[cfg(feature = "start")]
/// Incremental moving-block SD: push scans as they arrive.
#[wasm_bindgen]
pub struct MbsdStream(core::mbsd::MbsdStream);

#[cfg(feature = "start")]
#[wasm_bindgen]
impl MbsdStream {
    #[wasm_bindgen(constructor)]
    pub fn new(
        block_size: usize,
        statistic: &str,
        relative: bool,
        threshold: f64,
        consecutive: usize,
        max_gap: f64,
    ) -> Result<MbsdStream, JsError> {
        let options = mbsd_options(
            block_size,
            statistic,
            relative,
            threshold,
            consecutive,
            max_gap,
        )?;
        core::mbsd::MbsdStream::new(options)
            .map(MbsdStream)
            .map_err(js_error)
    }

    /// Add one scan (`time` NaN for none). Returns [block, lastScan, time,
    /// value, below, gap, endPointReached] for a completed block, or an empty
    /// array while the first block fills.
    pub fn push(&mut self, scan: &[f64], time: f64) -> Result<Vec<f64>, JsError> {
        let time = if time.is_nan() { None } else { Some(time) };
        Ok(match self.0.push(scan, time).map_err(js_error)? {
            None => Vec::new(),
            Some(b) => vec![
                b.block as f64,
                b.last as f64,
                b.time,
                b.value,
                f64::from(u8::from(b.below)),
                f64::from(u8::from(b.gap)),
                f64::from(u8::from(b.end_point)),
            ],
        })
    }

    /// End-point scan (0-based), or -1.
    #[wasm_bindgen(getter, js_name = endPoint)]
    pub fn end_point(&self) -> i32 {
        self.0.end_point.map_or(-1, |v| v as i32)
    }
}

#[cfg(feature = "extra")]
/// Kennard-Stone or DUPLEX selection. Port of
/// `patworks.modelSelection.selectSamples`; every index is 0-based.
#[wasm_bindgen]
pub struct SelectionOutput(core::Selection);

fn indices_u32(values: &[usize]) -> Vec<u32> {
    values.iter().map(|v| *v as u32).collect()
}

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl SelectionOutput {
    /// Selected rows, ascending.
    #[wasm_bindgen(getter)]
    pub fn indices(&self) -> Vec<u32> {
        indices_u32(&self.0.indices)
    }
    /// Selected rows in the order they were picked.
    #[wasm_bindgen(getter, js_name = selectionOrder)]
    pub fn selection_order(&self) -> Vec<u32> {
        indices_u32(&self.0.selection_order)
    }
    /// Picked units (positions among the eligible units) in order.
    #[wasm_bindgen(getter, js_name = unitSelectionOrder)]
    pub fn unit_selection_order(&self) -> Vec<u32> {
        indices_u32(&self.0.unit_selection_order)
    }
    /// Eligible rows not selected, ascending (DUPLEX's test set).
    #[wasm_bindgen(getter, js_name = testIndices)]
    pub fn test_indices(&self) -> Vec<u32> {
        indices_u32(&self.0.test_indices)
    }
    #[wasm_bindgen(getter, js_name = excludedIndices)]
    pub fn excluded_indices(&self) -> Vec<u32> {
        indices_u32(&self.0.excluded_indices)
    }
    /// The label of every eligible unit: its row, or its group code.
    #[wasm_bindgen(getter, js_name = unitLabels)]
    pub fn unit_labels(&self) -> Vec<u32> {
        indices_u32(&self.0.group_labels)
    }
    #[wasm_bindgen(getter, js_name = numEligibleUnits)]
    pub fn num_eligible_units(&self) -> usize {
        self.0.num_eligible_units
    }
    /// Mean of the eligible units, subtracted before the distances.
    #[wasm_bindgen(getter)]
    pub fn center(&self) -> Vec<f64> {
        self.0.center.clone()
    }
    /// Divisor of each column (ones unless `scale`).
    #[wasm_bindgen(getter, js_name = columnScale)]
    pub fn column_scale(&self) -> Vec<f64> {
        self.0.column_scale.clone()
    }
    #[wasm_bindgen(getter, js_name = distanceStorageBytes)]
    pub fn distance_storage_bytes(&self) -> usize {
        self.0.distance_storage_bytes
    }
}

#[cfg(feature = "extra")]
/// Pick `count` rows (or groups) of `x` that cover it evenly (`count` a
/// whole number, taken as f64 so that it cannot wrap). `method` is
/// "kennard-stone" or "duplex"; `groups` holds one integer code per row, or
/// is empty for none; `included` lists the candidate rows (0-based), empty
/// for every row, as PATworks' `IncludedRows`.
#[wasm_bindgen(js_name = selectSamples)]
#[allow(clippy::too_many_arguments)]
pub fn select_samples(
    x: &[f64],
    rows: usize,
    cols: usize,
    count: f64,
    method: &str,
    groups: &[u32],
    included: &[u32],
    scale: bool,
) -> Result<SelectionOutput, JsError> {
    // A number, not usize: wasm-bindgen would wrap a count of 2^32 or more.
    if !(count.is_finite() && count >= 0.0 && count.fract() == 0.0) {
        return Err(js_error(core::Error::new(
            "MATLAB:validators:mustBeInteger",
            format!("count must be a whole number of at least 0; got {count}."),
        )));
    }
    // Above usize::MAX it exceeds any unit count: the engine refuses it.
    let count = if count > usize::MAX as f64 {
        usize::MAX
    } else {
        count as usize
    };
    let groups: Vec<usize> = groups.iter().map(|g| *g as usize).collect();
    let included: Vec<usize> = included.iter().map(|i| *i as usize).collect();
    let options = core::SelectionOptions {
        method: core::SelectionMethod::parse(method).map_err(js_error)?,
        groups: if groups.is_empty() {
            None
        } else {
            Some(&groups)
        },
        included: core::selection::Included::Rows(&included),
        scale,
    };
    core::select_samples(&matrix(x, rows, cols)?, count, &options)
        .map(SelectionOutput)
        .map_err(js_error)
}

/// Outlier statistics of calibration and other rows against a fitted
/// model, with their limits. Port of `patworks.outliers.HotellingT2`,
/// `QResiduals` and `DModX` (the model is fitted on the calibration rows,
/// which are also the detectors' calibration rows).
#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
pub struct OutlierOutput {
    t2: Vec<f64>,
    t2_other: Vec<f64>,
    q: Vec<f64>,
    q_other: Vec<f64>,
    dmodx: Vec<f64>,
    dmodx_other: Vec<f64>,
    limits: Vec<f64>,
}

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl OutlierOutput {
    /// Hotelling T² of the calibration rows.
    #[wasm_bindgen(getter)]
    pub fn t2(&self) -> Vec<f64> {
        self.t2.clone()
    }
    #[wasm_bindgen(getter, js_name = t2Other)]
    pub fn t2_other(&self) -> Vec<f64> {
        self.t2_other.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn q(&self) -> Vec<f64> {
        self.q.clone()
    }
    #[wasm_bindgen(getter, js_name = qOther)]
    pub fn q_other(&self) -> Vec<f64> {
        self.q_other.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn dmodx(&self) -> Vec<f64> {
        self.dmodx.clone()
    }
    #[wasm_bindgen(getter, js_name = dmodxOther)]
    pub fn dmodx_other(&self) -> Vec<f64> {
        self.dmodx_other.clone()
    }
    /// [T² new-row limit, T² calibration-row limit, Q Jackson-Mudholkar,
    /// Q chi-square (Box), Q percentile, DModX limit].
    #[wasm_bindgen(getter)]
    pub fn limits(&self) -> Vec<f64> {
        self.limits.clone()
    }
}

#[cfg(any(feature = "start", feature = "extra"))]
fn outliers_of(
    model: core::outliers::Latent,
    x: &Mat,
    other: &Mat,
    confidence: f64,
) -> Result<OutlierOutput, JsError> {
    use core::outliers::{DModX, HotellingT2, QLimit, QResiduals};
    let e = js_error;
    let t2 = HotellingT2::fit(model, confidence).map_err(e)?;
    let [q_jm, q_chi, q_pct] = QResiduals::limits(model, x, confidence).map_err(e)?;
    let q = QResiduals {
        method: QLimit::JacksonMudholkar,
        confidence,
        critical_value: q_jm,
    };
    let dmodx = DModX::fit(model, x, true, confidence).map_err(e)?;
    let none = other.rows == 0;
    Ok(OutlierOutput {
        t2: t2.statistics(model, x).map_err(e)?,
        t2_other: if none {
            Vec::new()
        } else {
            t2.statistics(model, other).map_err(e)?
        },
        q: q.statistics(model, x).map_err(e)?,
        q_other: if none {
            Vec::new()
        } else {
            q.statistics(model, other).map_err(e)?
        },
        // Calibration rows as the workset (SIMCA correction), others as new rows.
        dmodx: dmodx.statistics(model, x, true).map_err(e)?,
        dmodx_other: if none {
            Vec::new()
        } else {
            dmodx.statistics(model, other, false).map_err(e)?
        },
        limits: vec![
            t2.prediction_limit,
            t2.calibration_limit,
            q_jm,
            q_chi,
            q_pct,
            dmodx.critical_value,
        ],
    })
}

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl PlsModel {
    /// Outlier statistics of the calibration rows `x` (those the model was
    /// fitted on) and of `other` rows, with limits at `confidence`.
    pub fn outliers(
        &self,
        x: &[f64],
        rows: f64,
        other: &[f64],
        other_rows: f64,
        confidence: f64,
    ) -> Result<OutlierOutput, JsError> {
        let cols = self.0.x_mean.len() as f64;
        outliers_of(
            core::outliers::Latent::Pls(&self.0),
            &matrix_of(x, rows, cols)?,
            &matrix_of(other, other_rows, cols)?,
            confidence,
        )
    }
}

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl PcaModel {
    /// As `PlsModel.outliers`, for the PCA model.
    pub fn outliers(
        &self,
        x: &[f64],
        rows: f64,
        other: &[f64],
        other_rows: f64,
        confidence: f64,
    ) -> Result<OutlierOutput, JsError> {
        let cols = self.0.mean.len() as f64;
        outliers_of(
            core::outliers::Latent::Pca(&self.0),
            &matrix_of(x, rows, cols)?,
            &matrix_of(other, other_rows, cols)?,
            confidence,
        )
    }
}

/// Feature scores of a fitted model with the variables kept by a threshold.
/// Port of `patworks.featureSelection.VIPSelector` and `SRSelector`.
#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
pub struct FeatureScores(pub(crate) core::FeatureSelection);

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl FeatureScores {
    /// One score per variable (`FeatureScores`).
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.feature_scores.clone()
    }

    /// 1 where the score is strictly above the threshold (`SupportMask`);
    /// a NaN score is never kept.
    #[wasm_bindgen(getter)]
    pub fn support(&self) -> Vec<u8> {
        self.0.support_mask.iter().map(|k| u8::from(*k)).collect()
    }
}

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl PlsModel {
    /// Variable importance in projection of every variable, over all fitted
    /// components, with the variables above `threshold` (PATworks default 1).
    pub fn vip(&self, threshold: f64) -> Result<FeatureScores, JsError> {
        core::VipSelector::new(threshold)
            .and_then(|s| s.select(&self.0))
            .map(FeatureScores)
            .map_err(js_error)
    }

    /// Selectivity ratio of every variable on the rows `x` (normally the
    /// calibration rows the model was fitted on), centred on their own
    /// column means when `center`, with the variables above `threshold`.
    #[wasm_bindgen(js_name = selectivityRatio)]
    pub fn selectivity_ratio(
        &self,
        x: &[f64],
        rows: f64,
        threshold: f64,
        center: bool,
    ) -> Result<FeatureScores, JsError> {
        let x = matrix_of(x, rows, self.0.x_mean.len() as f64)?;
        core::SrSelector::new(threshold, center)
            .and_then(|s| s.fit(&self.0, &x))
            .map(FeatureScores)
            .map_err(js_error)
    }
}

/// Fitted principal component regression. Port of `patworks.regression.PCR`
/// (one response); components are nested, so any count up to the fitted one
/// can be read from one fit.
#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
pub struct PcrModel(core::Pcr);

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl PcrModel {
    /// Fit `num_components` principal components of the rows of `x` and
    /// regress `y` on their scores. More components than the numerical rank
    /// of the centred (scaled) `x` are refused.
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        fit_intercept: bool,
        scale: bool,
    ) -> Result<PcrModel, JsError> {
        let x = matrix_of(x, rows, cols)?;
        // Above min(rows, cols) the count is refused here, so that the
        // message shows the count asked for, not one saturated to usize.
        let limit = x.rows.min(x.cols);
        if num_components > limit as f64 && num_components.fract() == 0.0 {
            return Err(js_error(core::Error::new(
                "patworks:regression:TooManyComponents",
                format!(
                    "NumComponents ({}) exceeds min(samples, features) = {limit}.",
                    number(num_components)
                ),
            )));
        }
        let count = whole("num_components", num_components, 1)?;
        core::Pcr::fit(&x, y, count, regression_options(fit_intercept, scale))
            .map(PcrModel)
            .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = numComponents)]
    pub fn num_components(&self) -> usize {
        self.0.num_components
    }

    /// n x A calibration scores, row-major.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.x_scores.data.clone()
    }

    /// p x A unit loadings, row-major.
    #[wasm_bindgen(getter)]
    pub fn loadings(&self) -> Vec<f64> {
        self.0.x_loadings.data.clone()
    }

    #[wasm_bindgen(getter, js_name = singularValues)]
    pub fn singular_values(&self) -> Vec<f64> {
        self.0.singular_values.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedVariance)]
    pub fn explained_variance(&self) -> Vec<f64> {
        self.0.explained_variance.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedVarianceRatio)]
    pub fn explained_variance_ratio(&self) -> Vec<f64> {
        self.0.explained_variance_ratio.clone()
    }

    /// Calibration column means (zeros without intercept).
    #[wasm_bindgen(getter, js_name = xMean)]
    pub fn x_mean(&self) -> Vec<f64> {
        self.0.x_mean.clone()
    }

    /// Column standard deviations, or ones without scaling.
    #[wasm_bindgen(getter, js_name = xScale)]
    pub fn x_scale(&self) -> Vec<f64> {
        self.0.x_scale.clone()
    }

    /// Regression coefficients in original units with `components` components.
    pub fn coef(&self, components: f64) -> Result<Vec<f64>, JsError> {
        self.0
            .coef_with(whole("components", components, 1)?)
            .map_err(js_error)
    }

    /// Intercept with `components` components:
    /// `prediction = x . coef(components) + intercept(components)`.
    pub fn intercept(&self, components: f64) -> Result<f64, JsError> {
        self.0
            .intercept_with(whole("components", components, 1)?)
            .map_err(js_error)
    }

    /// Predictions of `rows` samples with `components` components.
    pub fn predict(&self, x: &[f64], rows: f64, components: f64) -> Result<Vec<f64>, JsError> {
        let components = whole("components", components, 1)?;
        self.0
            .predict_with(&matrix_of(x, rows, self.0.x_mean.len() as f64)?, components)
            .map_err(js_error)
    }

    /// A x rows predictions, row `a` with `a + 1` components, row-major.
    #[wasm_bindgen(js_name = predictAll)]
    pub fn predict_all(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        Ok(self
            .0
            .predict_all_components(&matrix_of(x, rows, self.0.x_mean.len() as f64)?)
            .map_err(js_error)?
            .data)
    }

    /// Scores of new samples, rows x A row-major.
    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        Ok(self
            .0
            .transform(&matrix_of(x, rows, self.0.x_mean.len() as f64)?)
            .map_err(js_error)?
            .data)
    }

    /// As `PlsModel.outliers`, reading the PCR as the PCA of X it regresses
    /// on (see `outliers::Latent::Pcr`).
    pub fn outliers(
        &self,
        x: &[f64],
        rows: f64,
        other: &[f64],
        other_rows: f64,
        confidence: f64,
    ) -> Result<OutlierOutput, JsError> {
        let cols = self.0.x_mean.len();
        outliers_of(
            core::outliers::Latent::Pcr(&self.0),
            &matrix_of(x, rows, cols as f64)?,
            &matrix_of(other, other_rows, cols as f64)?,
            confidence,
        )
    }
}

/// Fitted multiple linear regression (least squares, minimum-norm on the
/// numerical rank). Port of `patworks.regression.MLR` (one response).
#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
pub struct MlrModel(core::Mlr);

#[cfg(any(feature = "start", feature = "extra"))]
#[wasm_bindgen]
impl MlrModel {
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        fit_intercept: bool,
        scale: bool,
    ) -> Result<MlrModel, JsError> {
        core::Mlr::fit(
            &matrix_of(x, rows, cols)?,
            y,
            regression_options(fit_intercept, scale),
        )
        .map(MlrModel)
        .map_err(js_error)
    }

    /// Numerical rank of the centred (scaled) calibration X.
    #[wasm_bindgen(getter)]
    pub fn rank(&self) -> usize {
        self.0.rank
    }

    /// Coefficients in original units.
    #[wasm_bindgen(getter)]
    pub fn coef(&self) -> Vec<f64> {
        self.0.coef.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn intercept(&self) -> f64 {
        self.0.intercept
    }

    #[wasm_bindgen(getter, js_name = xMean)]
    pub fn x_mean(&self) -> Vec<f64> {
        self.0.x_mean.clone()
    }

    pub fn predict(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        self.0
            .predict(&matrix_of(x, rows, self.0.x_mean.len() as f64)?)
            .map_err(js_error)
    }
}

#[cfg(feature = "extra")]
/// Fitted PLS of one or more responses. Port of
/// `patworks.regression.PLS` for q >= 1 responses. Responses cross as a
/// row-major rows x q matrix.
#[wasm_bindgen]
pub struct Pls2Model(core::Pls2);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl Pls2Model {
    /// Fit `num_components` latent variables of the rows x `responses`
    /// matrix `y` on the rows of `x`; `algorithm` is 1 or 2 (IKPLS), 3
    /// (SIMPLS) or 4 (DSPLS).
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        responses: f64,
        num_components: f64,
        scale: bool,
        algorithm: f64,
    ) -> Result<Pls2Model, JsError> {
        let algorithm = match algorithm {
            1.0 => core::pls2::Algorithm::Ikpls1,
            2.0 => core::pls2::Algorithm::Ikpls2,
            3.0 => core::pls2::Algorithm::Simpls,
            4.0 => core::pls2::Algorithm::Dspls,
            other => {
                return Err(js_error(core::Error::new(
                    "patworks:regression:InvalidAlgorithm",
                    format!("algorithm must be 1 or 2 (IKPLS algorithm 1 or 2), 3 (SIMPLS) or 4 (DSPLS); got {other}."),
                )))
            }
        };
        let options = core::Pls2Options {
            num_components: whole("num_components", num_components, 1)?,
            scale,
            algorithm,
        };
        core::Pls2::fit(
            &matrix_of(x, rows, cols)?,
            &matrix_of(y, rows, responses)?,
            &options,
        )
        .map(Pls2Model)
        .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = numComponents)]
    pub fn num_components(&self) -> usize {
        self.0.num_components
    }

    #[wasm_bindgen(getter, js_name = numResponses)]
    pub fn num_responses(&self) -> usize {
        self.0.num_responses()
    }

    /// Components extracted before the PATworks stopping rule fired.
    #[wasm_bindgen(getter, js_name = maxStableComponents)]
    pub fn max_stable_components(&self) -> usize {
        self.0.max_stable_components
    }

    /// 1 or 2.
    #[wasm_bindgen(getter)]
    pub fn algorithm(&self) -> usize {
        self.0.algorithm.number()
    }

    /// n x A calibration X scores, row-major.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.x_scores.data.clone()
    }

    /// p x A weights, row-major.
    #[wasm_bindgen(getter)]
    pub fn weights(&self) -> Vec<f64> {
        self.0.x_weights.data.clone()
    }

    /// p x A X loadings, row-major.
    #[wasm_bindgen(getter)]
    pub fn loadings(&self) -> Vec<f64> {
        self.0.x_loadings.data.clone()
    }

    /// q x A response loadings, row-major.
    #[wasm_bindgen(getter, js_name = yLoadings)]
    pub fn y_loadings(&self) -> Vec<f64> {
        self.0.y_loadings.data.clone()
    }

    #[wasm_bindgen(getter, js_name = xMean)]
    pub fn x_mean(&self) -> Vec<f64> {
        self.0.x_mean.clone()
    }

    #[wasm_bindgen(getter, js_name = yMean)]
    pub fn y_mean(&self) -> Vec<f64> {
        self.0.y_mean.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedX)]
    pub fn explained_x(&self) -> Vec<f64> {
        self.0.explained_x_variance_ratio.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedY)]
    pub fn explained_y(&self) -> Vec<f64> {
        self.0.explained_y_variance_ratio.clone()
    }

    /// q x p coefficients in original units with `components` LVs, row-major.
    pub fn coef(&self, components: f64) -> Result<Vec<f64>, JsError> {
        self.0
            .coef_with(whole("components", components, 1)?)
            .map(|m| m.data)
            .map_err(js_error)
    }

    /// q intercepts with `components` LVs: `y = x . coef row + intercept`.
    pub fn intercept(&self, components: f64) -> Result<Vec<f64>, JsError> {
        let coef = self
            .0
            .coef_with(whole("components", components, 1)?)
            .map_err(js_error)?;
        Ok((0..coef.rows)
            .map(|k| {
                self.0.y_mean[k]
                    - coef
                        .row(k)
                        .iter()
                        .zip(&self.0.x_mean)
                        .map(|(b, m)| b * m)
                        .sum::<f64>()
            })
            .collect())
    }

    /// rows x q predictions with `components` LVs, row-major.
    pub fn predict(&self, x: &[f64], rows: f64, components: f64) -> Result<Vec<f64>, JsError> {
        let components = whole("components", components, 1)?;
        self.0
            .predict_with(&matrix_of(x, rows, self.0.x_mean.len() as f64)?, components)
            .map(|m| m.data)
            .map_err(js_error)
    }

    /// A x rows x q predictions (entry `a` with `a + 1` LVs), flat.
    #[wasm_bindgen(js_name = predictAll)]
    pub fn predict_all(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let all = self
            .0
            .predict_all_components(&matrix_of(x, rows, self.0.x_mean.len() as f64)?)
            .map_err(js_error)?;
        Ok(all.into_iter().flat_map(|m| m.data).collect())
    }

    /// Scores of new samples, rows x A row-major.
    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        Ok(self
            .0
            .transform(&matrix_of(x, rows, self.0.x_mean.len() as f64)?)
            .map_err(js_error)?
            .data)
    }

    /// The most independent rows that `coef` can have.
    #[wasm_bindgen(getter, js_name = coefficientRank)]
    pub fn coefficient_rank(&self) -> usize {
        self.0.coefficient_rank()
    }

    /// `PlsModel.vip`, pooled over the responses.
    pub fn vip(&self, threshold: f64) -> Result<FeatureScores, JsError> {
        core::VipSelector::new(threshold)
            .and_then(|s| s.select_pooled(&self.0))
            .map(FeatureScores)
            .map_err(js_error)
    }

    /// `PlsModel.selectivityRatio`, on the coefficients of all responses
    /// together.
    #[wasm_bindgen(js_name = selectivityRatio)]
    pub fn selectivity_ratio(
        &self,
        x: &[f64],
        rows: f64,
        threshold: f64,
        center: bool,
    ) -> Result<FeatureScores, JsError> {
        let x = matrix_of(x, rows, self.0.x_mean.len() as f64)?;
        core::SrSelector::new(threshold, center)
            .and_then(|s| s.fit_pooled(&self.0.coef, &x, Some(self.0.coefficient_rank())))
            .map(FeatureScores)
            .map_err(js_error)
    }

    /// As `PlsModel.outliers`, for the multi-response model.
    pub fn outliers(
        &self,
        x: &[f64],
        rows: f64,
        other: &[f64],
        other_rows: f64,
        confidence: f64,
    ) -> Result<OutlierOutput, JsError> {
        let cols = self.0.x_mean.len();
        outliers_of(
            core::outliers::Latent::Pls2(&self.0),
            &matrix_of(x, rows, cols as f64)?,
            &matrix_of(other, other_rows, cols as f64)?,
            confidence,
        )
    }
}
