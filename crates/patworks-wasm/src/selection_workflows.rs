//! Bindings of the selection workflows (extras module): CovSel and rPLS
//! selections, nextReferenceSample, selectAssayBatch, the seeded draws of
//! sampleParameters, randomSearch and selectionStability, the stability
//! summaries, and the screening of many PLS pipelines (screenPLS) one
//! pipeline at a time with its ranking. Results cross as JSON (NaN as null).

use crate::workflows::folds_of;
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core as core;
use patworks_core::acquisition::{self, AcquisitionMethod};
use patworks_core::json::Value;
use patworks_core::pls_algorithms::PlsAlgorithm;
use patworks_core::sampling::{self, Distribution};
use patworks_core::screening::{
    self, Choose, ClassChoose, ClassRankInput, ErrorTolerance, RankInput, Screen, Tolerance,
};
use patworks_core::supervised_pipeline::Chain;
use patworks_core::{covsel, recursive_pls, stability};
use wasm_bindgen::prelude::*;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn num(v: f64) -> Value {
    Value::Number(v)
}

fn count(v: usize) -> Value {
    Value::Number(v as f64)
}

fn indices(v: &[usize]) -> Value {
    Value::Array(v.iter().map(|x| count(*x)).collect())
}

fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| num(*x)).collect())
}

fn flags(v: &[bool]) -> Value {
    Value::Array(v.iter().map(|b| Value::Bool(*b)).collect())
}

fn invalid(message: impl Into<String>) -> JsError {
    js_error(core::Error::new(
        "patworks:modelSelection:InvalidOption",
        message,
    ))
}

fn parse(json: &str) -> Result<Value, JsError> {
    Value::parse(json).map_err(js_error)
}

fn seed_of(seed: f64) -> Result<u32, JsError> {
    if !(seed.is_finite() && seed.fract() == 0.0 && (0.0..=4294967295.0).contains(&seed)) {
        return Err(js_error(core::Error::new(
            "MATLAB:validators:mustBeLessThanOrEqual",
            "Seed must be a whole number from 0 to 4294967295.",
        )));
    }
    Ok(seed as u32)
}

fn codes(values: &[u32]) -> Option<Vec<usize>> {
    (!values.is_empty()).then(|| values.iter().map(|c| *c as usize).collect())
}

// ------------------------------------------------------------- selectors

/// CovSel on `x` (rows x cols) and `y` (rows x responses, row-major):
/// `{ topK, scaleResponses, responseWeights }`. Returns selectionOrder,
/// contributions (topK x responses, row-major), responseScale, support.
#[wasm_bindgen(js_name = covSelFit)]
pub fn covsel_fit(
    x: &[f64],
    rows: f64,
    cols: f64,
    y: &[f64],
    responses: f64,
    options_json: &str,
) -> Result<String, JsError> {
    let o = parse(options_json)?;
    let top_k = o.get_ci("topK").and_then(Value::as_f64).unwrap_or(1.0);
    let options = covsel::CovSelOptions::new(
        whole("TopK", top_k, 1)?,
        o.get_ci("scaleResponses")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        o.get_ci("responseWeights")
            .and_then(Value::as_f64_vec)
            .unwrap_or_default(),
    )
    .map_err(js_error)?;
    let fitted = covsel::fit(
        &matrix_of(x, rows, cols)?,
        &matrix_of(y, rows, responses)?,
        &options,
    )
    .map_err(js_error)?;
    Ok(obj(vec![
        ("selectionOrder", indices(&fitted.selection_order)),
        ("contributions", numbers(&fitted.contributions.data)),
        ("responseScale", numbers(&fitted.response_scale)),
        ("support", flags(&fitted.mask)),
    ])
    .to_json())
}

/// rPLS on `x` and one response: `{ numComponents, maxIterations,
/// threshold, tolerance }`. Returns weightPath (rounds + 1 rows, row-major),
/// componentsUsed, converged, support.
#[wasm_bindgen(js_name = recursivePlsFit)]
pub fn recursive_pls_fit(
    x: &[f64],
    rows: f64,
    cols: f64,
    y: &[f64],
    options_json: &str,
) -> Result<String, JsError> {
    let o = parse(options_json)?;
    let d = recursive_pls::RecursivePlsOptions::default();
    let get = |k: &str| o.get_ci(k).and_then(Value::as_f64);
    let options = recursive_pls::RecursivePlsOptions::new(
        whole(
            "NumComponents",
            get("numComponents").unwrap_or(d.components as f64),
            1,
        )?,
        whole(
            "MaxIterations",
            get("maxIterations").unwrap_or(d.max_iterations as f64),
            1,
        )?,
        get("threshold").unwrap_or(d.threshold),
        get("tolerance").unwrap_or(d.tolerance),
    )
    .map_err(js_error)?;
    let fitted = recursive_pls::fit(&matrix_of(x, rows, cols)?, y, &options).map_err(js_error)?;
    Ok(obj(vec![
        ("weightPath", numbers(&fitted.weight_path.data)),
        ("rounds", count(fitted.weight_path.rows - 1)),
        ("componentsUsed", indices(&fitted.components_used)),
        ("converged", Value::Bool(fitted.converged)),
        ("support", flags(&fitted.mask)),
    ])
    .to_json())
}

// ------------------------------------------------------------ acquisition

/// nextReferenceSample. Codes: specimen code per row (first-appearance
/// order) or empty for "each row its own specimen".
#[wasm_bindgen(js_name = nextReferenceSample)]
#[allow(clippy::too_many_arguments)]
pub fn next_reference_sample(
    x_cal: &[f64],
    cal_rows: f64,
    cols: f64,
    y_cal: &[f64],
    x_pool: &[f64],
    pool_rows: f64,
    predicted: &[f64],
    method: &str,
    cal_codes: &[u32],
    pool_codes: &[u32],
) -> Result<String, JsError> {
    let cal_codes = codes(cal_codes);
    let pool_codes = codes(pool_codes);
    let r = acquisition::next_reference_sample(
        &matrix_of(x_cal, cal_rows, cols)?,
        y_cal,
        &matrix_of(x_pool, pool_rows, cols)?,
        predicted,
        AcquisitionMethod::parse(method).map_err(js_error)?,
        cal_codes.as_deref(),
        pool_codes.as_deref(),
    )
    .map_err(js_error)?;
    let ranking = Value::Array(
        r.ranking
            .iter()
            .map(|c| {
                obj(vec![
                    ("poolUnit", count(c.pool_unit)),
                    ("scanCount", count(c.scan_count)),
                    ("predicted", num(c.predicted)),
                    ("score", num(c.score)),
                    ("limitingCalibration", count(c.limiting_calibration)),
                    ("predictorDistance", num(c.predictor_distance)),
                    ("responseDistance", num(c.response_distance)),
                ])
            })
            .collect(),
    );
    Ok(obj(vec![
        ("rows", indices(&r.rows)),
        ("ranking", ranking),
        ("topTieCount", count(r.top_tie_count)),
    ])
    .to_json())
}

/// selectAssayBatch: calibration `x`, `y`; `pool` scans with a specimen
/// code each.
#[wasm_bindgen(js_name = selectAssayBatch)]
#[allow(clippy::too_many_arguments)]
pub fn select_assay_batch(
    x: &[f64],
    rows: f64,
    cols: f64,
    y: &[f64],
    pool: &[f64],
    pool_rows: f64,
    pool_codes: &[u32],
    batch_size: f64,
    noise: f64,
) -> Result<String, JsError> {
    let codes: Vec<usize> = pool_codes.iter().map(|c| *c as usize).collect();
    let r = acquisition::select_assay_batch(
        &matrix_of(x, rows, cols)?,
        y,
        &matrix_of(pool, pool_rows, cols)?,
        &codes,
        whole("BatchSize", batch_size, 1)?,
        noise,
    )
    .map_err(js_error)?;
    let ranking = Value::Array(
        r.ranking
            .iter()
            .map(|s| {
                obj(vec![
                    ("cluster", count(s.cluster)),
                    ("predictiveVariance", num(s.predictive_variance)),
                    ("silhouette", num(s.silhouette)),
                    ("selected", Value::Bool(s.selected)),
                ])
            })
            .collect(),
    );
    Ok(obj(vec![
        ("selected", indices(&r.selected)),
        ("ranking", ranking),
    ])
    .to_json())
}

// ------------------------------------------------------------------ draws

/// sampleParameters: `[{ name, type, lower, upper } | { name, type:
/// "categorical", count }]`; returns settings x count values (row-major),
/// categorical ones as 0-based positions.
#[wasm_bindgen(js_name = sampleParameters)]
pub fn sample_parameters(
    descriptors_json: &str,
    num_candidates: f64,
    seed: f64,
) -> Result<Vec<f64>, JsError> {
    let list = parse(descriptors_json)?;
    let items = list
        .as_array()
        .ok_or_else(|| invalid("Descriptors must be a list."))?;
    let distributions = items
        .iter()
        .map(|d| {
            let name = d.get_ci("name").and_then(Value::as_str).unwrap_or("?");
            let kind = d.get_ci("type").and_then(Value::as_str).unwrap_or("");
            if kind == "categorical" {
                let n = d.get_ci("count").and_then(Value::as_f64).unwrap_or(0.0);
                return Ok(Distribution::Categorical {
                    count: whole("Values", n, 1)?,
                });
            }
            let bound = |k: &str| d.get_ci(k).and_then(Value::as_f64).unwrap_or(f64::NAN);
            Distribution::numeric(kind, bound("lower"), bound("upper"), name).map_err(js_error)
        })
        .collect::<Result<Vec<_>, JsError>>()?;
    let values = sampling::sample_parameters(
        &distributions,
        whole("NumCandidates", num_candidates, 1)?,
        seed_of(seed)?,
    )
    .map_err(js_error)?;
    Ok(values.concat())
}

/// randomSearch's draw of `k` of `n` candidates (0-based, drawn order).
#[wasm_bindgen(js_name = randomSearchIndices)]
pub fn random_search_indices(n: f64, k: f64, seed: f64) -> Result<Vec<u32>, JsError> {
    sampling::random_search_indices(
        whole("candidates", n, 1)?,
        whole("NumCandidates", k, 1)?,
        seed_of(seed)?,
    )
    .map(|v| v.into_iter().map(|i| i as u32).collect())
    .map_err(js_error)
}

/// selectionStability's subsamples: rows of each (JSON list of lists).
#[wasm_bindgen(js_name = stabilityResamples)]
pub fn stability_resamples(
    units: &[u32],
    num_resamples: f64,
    fraction: f64,
    seed: f64,
) -> Result<String, JsError> {
    let units: Vec<usize> = units.iter().map(|u| *u as usize).collect();
    let r = sampling::stability_resamples(
        &units,
        whole("NumResamples", num_resamples, 1)?,
        fraction,
        seed_of(seed)?,
    )
    .map_err(js_error)?;
    Ok(Value::Array(r.iter().map(|v| indices(v)).collect()).to_json())
}

/// The stability summaries of `count` masks of `p` variables (row-major
/// 0/1), with an optional band code per variable.
#[wasm_bindgen(js_name = stabilitySummary)]
pub fn stability_summary(
    supports: &[u8],
    count_: f64,
    p: f64,
    bands: &[u32],
) -> Result<String, JsError> {
    let c = whole("count", count_, 0)?;
    let p = whole("p", p, 0)?;
    if supports.len() != c.saturating_mul(p) {
        return Err(invalid("Supports must be count x p."));
    }
    let masks: Vec<Vec<bool>> = (0..c)
        .map(|k| {
            supports[k * p..(k + 1) * p]
                .iter()
                .map(|v| *v != 0)
                .collect()
        })
        .collect();
    let bands: Vec<usize> = bands.iter().map(|b| *b as usize).collect();
    let s = stability::summarize(&masks, p, &bands).map_err(js_error)?;
    Ok(obj(vec![
        ("frequency", numbers(&s.frequency)),
        (
            "jaccard",
            Value::Array(s.jaccard.iter().map(|r| numbers(r)).collect()),
        ),
        ("meanJaccard", num(s.mean_jaccard)),
        ("chanceAdjusted", num(s.chance_adjusted)),
        ("bandFrequency", numbers(&s.band_frequency)),
        ("bandChanceAdjusted", num(s.band_chance_adjusted)),
    ])
    .to_json())
}

// -------------------------------------------------------------- screening

/// The pipelines' chains; a nuisance matrix (`nuisance`, `shapes`: see
/// `orthogonal::nuisance_of`) that several name is held once.
fn pipelines_of(json: &str, nuisance: Vec<f64>, shapes: &[u32]) -> Result<Vec<Chain>, JsError> {
    let matrices = crate::orthogonal::nuisance_of(nuisance, shapes)?;
    parse(json)?
        .as_array()
        .ok_or_else(|| invalid("Pipelines must be a list."))?
        .iter()
        .map(|steps| Chain::from_json_with(steps, &matrices).map_err(js_error))
        .collect()
}

fn failed_count(e: &core::Error) -> Value {
    obj(vec![
        ("status", Value::String("failed".into())),
        ("errorId", Value::String(e.id.into())),
        ("errorMessage", Value::String(e.message.clone())),
    ])
}

fn pipeline_outcome(
    variables: Option<usize>,
    support: &Option<Vec<usize>>,
    counts: Vec<Value>,
) -> String {
    obj(vec![
        ("numVariables", variables.map_or(Value::Null, count)),
        ("support", support.as_deref().map_or(Value::Null, indices)),
        ("counts", Value::Array(counts)),
    ])
    .to_json()
}

fn component_counts(components: &[f64]) -> Result<Vec<usize>, JsError> {
    components
        .iter()
        .map(|c| whole("components", *c, 1))
        .collect()
}

/// The screening of a list of pipelines (each a JSON list of steps,
/// selectors included) followed by PLS with every count of `components`, on
/// folds or, where `splits` is not empty, on that list (`folds_of`).
/// `y` may hold several responses, row by row, and the predictions then do.
/// `groups` are the rows' group codes (or none), sliced for every fold;
/// `nuisance` and `shapes` the filters' matrices (`{"$matrix": k}`).
#[wasm_bindgen]
pub struct ScreenRun(Screen);

#[wasm_bindgen]
impl ScreenRun {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        pipelines_json: &str,
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        fold_ids: &[u32],
        components: &[f64],
        scale: bool,
        weights: &[f64],
        groups: &[u32],
        nuisance: Vec<f64>,
        shapes: &[u32],
        splits: &[u32],
        algorithm: &str,
    ) -> Result<ScreenRun, JsError> {
        let algorithm = PlsAlgorithm::parse(algorithm).map_err(js_error)?;
        let x = matrix_of(x, rows, cols)?;
        let y = crate::plsfam::responses_of(y, x.rows);
        let folds = folds_of(fold_ids, splits, y.rows).map_err(js_error)?;
        Screen::new(
            x,
            y,
            (!axis.is_empty()).then(|| axis.to_vec()),
            folds,
            pipelines_of(pipelines_json, nuisance, shapes)?,
            component_counts(components)?,
            scale,
            (!weights.is_empty()).then(|| weights.to_vec()),
        )
        .map(|s| s.with_algorithm(algorithm))
        .and_then(|s| s.with_groups(crate::orthogonal::groups_of(groups)))
        .map(ScreenRun)
        .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = numPipelines)]
    pub fn num_pipelines(&self) -> usize {
        self.0.num_pipelines()
    }

    #[wasm_bindgen(getter, js_name = numEvaluated)]
    pub fn num_evaluated(&self) -> usize {
        self.0.num_evaluated()
    }

    /// Evaluate the next pipeline; false once all are done.
    pub fn step(&mut self) -> bool {
        self.0.step()
    }

    /// Pipeline `k`: numVariables, support and per count { status,
    /// errorId, errorMessage, metrics..., foldRmse }.
    pub fn outcome(&self, k: usize) -> Result<String, JsError> {
        let o = self
            .0
            .outcome(k)
            .ok_or_else(|| invalid("That pipeline has not been evaluated."))?;
        let counts = o
            .counts
            .iter()
            .map(|c| match &c.result {
                Ok(m) => obj(vec![
                    ("status", Value::String("passed".into())),
                    ("rmsec", num(m.rmsec)),
                    ("rmsecv", num(m.rmsecv)),
                    ("ratio", num(m.ratio)),
                    ("ratioInfinite", Value::Bool(m.ratio == f64::INFINITY)),
                    ("r2Cal", num(m.r2_cal)),
                    ("r2CV", num(m.r2_cv)),
                    ("biasCV", num(m.bias_cv)),
                    ("sepCV", num(m.sep_cv)),
                    ("syxCV", num(m.syx_cv)),
                    ("slopeCV", num(m.slope_cv)),
                    ("foldRmse", numbers(&c.fold_rmse)),
                ]),
                Err(e) => failed_count(e),
            })
            .collect();
        Ok(pipeline_outcome(o.num_variables, &o.support, counts))
    }

    /// Held-out predictions (by place, see `Folds`) of pipeline `k` with its `c`-th count
    /// (empty when that count failed).
    pub fn predictions(&self, k: usize, c: usize) -> Vec<f64> {
        self.0
            .outcome(k)
            .and_then(|o| o.counts.get(c))
            .and_then(|c| c.oof.clone())
            .unwrap_or_default()
    }
}

/// One model of a screen as its ranking reads it.
struct RankedModel {
    score: f64,
    ratio: f64,
    components: usize,
    passed: bool,
    folds: Vec<f64>,
}

/// `score` and `folds`: the names of the score and of its fold values.
fn ranked_models(json: &str, score: &str, folds: &str) -> Result<Vec<RankedModel>, JsError> {
    let value = parse(json)?;
    let list = value
        .as_array()
        .ok_or_else(|| invalid("Models must be a list."))?;
    let models = list.iter().map(|m| {
        let f = |k: &str| m.get_ci(k).and_then(Value::as_f64).unwrap_or(f64::NAN);
        let flag = |k: &str| m.get_ci(k).and_then(Value::as_bool) == Some(true);
        RankedModel {
            score: f(score),
            ratio: if flag("ratioInfinite") {
                f64::INFINITY
            } else {
                f("ratio")
            },
            components: f("components") as usize,
            passed: flag("passed"),
            folds: m
                .get_ci(folds)
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|x| x.as_f64().unwrap_or(f64::NAN)).collect())
                .unwrap_or_default(),
        }
    });
    Ok(models.collect())
}

fn ranks(rank: &[Option<usize>]) -> Value {
    Value::Array(rank.iter().map(|v| v.map_or(Value::Null, count)).collect())
}

/// runScreen's Pareto front, sweet spot and rank of `models_json` (one
/// `{ rmsecv, ratio, ratioInfinite, components, passed, foldRmse }` per
/// model). `tolerance` is the fraction, or NaN for "1se".
#[wasm_bindgen(js_name = rankScreen)]
pub fn rank_screen(
    models_json: &str,
    tolerance: f64,
    max_ratio: f64,
    choose: &str,
) -> Result<String, JsError> {
    let models = ranked_models(models_json, "rmsecv", "foldRmse")?
        .into_iter()
        .map(|m| RankInput {
            rmsecv: m.score,
            ratio: m.ratio,
            components: m.components,
            status_passed: m.passed,
            fold_rmse: m.folds,
        })
        .collect::<Vec<_>>();
    let tolerance = if tolerance.is_nan() {
        Tolerance::OneStandardError
    } else {
        Tolerance::Fraction(tolerance)
    };
    let r = screening::rank(
        &models,
        tolerance,
        max_ratio,
        Choose::parse(choose).map_err(js_error)?,
    )
    .map_err(js_error)?;
    Ok(obj(vec![
        ("isPareto", flags(&r.is_pareto)),
        ("inSweetSpot", flags(&r.in_sweet_spot)),
        ("rank", ranks(&r.rank)),
        ("best", count(r.best)),
        ("minRmsecvModel", count(r.min_rmsecv_model)),
        ("minRmsecv", num(r.min_rmsecv)),
        ("tolerance", num(r.tolerance)),
        ("standardError", num(r.standard_error)),
        ("limit", num(r.limit)),
    ])
    .to_json())
}

/// The screening of a list of pipelines followed by PLS-DA (screenPLSDA):
/// as [`ScreenRun`], with class labels (a JSON list) for responses.
#[wasm_bindgen]
pub struct ClassScreenRun(Screen);

#[wasm_bindgen]
impl ClassScreenRun {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        pipelines_json: &str,
        labels_json: &str,
        x: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        fold_ids: &[u32],
        components: &[f64],
        scale: bool,
        algorithm: f64,
        weights: &[f64],
        groups: &[u32],
        nuisance: Vec<f64>,
        shapes: &[u32],
        splits: &[u32],
    ) -> Result<ClassScreenRun, JsError> {
        let labels = crate::classification::labels(labels_json)?;
        let folds = folds_of(fold_ids, splits, labels.len()).map_err(js_error)?;
        let options = core::Pls2Options {
            scale,
            algorithm: crate::classification::algorithm(algorithm)?,
            ..core::Pls2Options::default()
        };
        Screen::classes(
            matrix_of(x, rows, cols)?,
            labels,
            (!axis.is_empty()).then(|| axis.to_vec()),
            folds,
            pipelines_of(pipelines_json, nuisance, shapes)?,
            component_counts(components)?,
            options,
            (!weights.is_empty()).then(|| weights.to_vec()),
        )
        .and_then(|s| s.with_groups(crate::orthogonal::groups_of(groups)))
        .map(ClassScreenRun)
        .map_err(js_error)
    }

    /// The sorted classes, as JSON.
    #[wasm_bindgen(getter)]
    pub fn classes(&self) -> String {
        self.0
            .class_labels()
            .map_or(Value::Null, |l| l.to_json())
            .to_json()
    }

    #[wasm_bindgen(getter, js_name = numEvaluated)]
    pub fn num_evaluated(&self) -> usize {
        self.0.num_evaluated()
    }

    /// Evaluate the next pipeline; false once all are done.
    pub fn step(&mut self) -> bool {
        self.0.step()
    }

    /// Pipeline `k`: numVariables, support and per count { status,
    /// errorId, errorMessage, metrics..., foldErrors }.
    pub fn outcome(&self, k: usize) -> Result<String, JsError> {
        let o = self
            .0
            .class_outcome(k)
            .ok_or_else(|| invalid("That pipeline has not been evaluated."))?;
        let counts = o
            .counts
            .iter()
            .map(|c| match &c.result {
                Ok(m) => obj(vec![
                    ("status", Value::String("passed".into())),
                    ("errorRateCal", num(m.error_rate_cal)),
                    ("errorRateCV", num(m.error_rate_cv)),
                    ("balancedErrorCV", num(m.balanced_error_cv)),
                    ("accuracyCV", num(m.accuracy_cv)),
                    ("balancedAccuracyCV", num(m.balanced_accuracy_cv)),
                    ("rmsec", num(m.rmsec)),
                    ("rmsecv", num(m.rmsecv)),
                    ("ratio", num(m.ratio)),
                    ("ratioInfinite", Value::Bool(m.ratio == f64::INFINITY)),
                    ("foldErrors", numbers(&c.fold_errors)),
                ]),
                Err(e) => failed_count(e),
            })
            .collect();
        Ok(pipeline_outcome(o.num_variables, &o.support, counts))
    }

    /// Held-out classes (by place) of pipeline `k` with its `c`-th count, as
    /// positions in `classes` (empty when that count failed).
    pub fn predictions(&self, k: usize, c: usize) -> Vec<u32> {
        self.0
            .class_outcome(k)
            .and_then(|o| o.counts.get(c))
            .and_then(|c| c.oof.as_ref())
            .map(|v| v.iter().map(|g| *g as u32).collect())
            .unwrap_or_default()
    }
}

/// `rankScreen` of a PLS-DA screen: `{ balancedErrorCV, ratio,
/// ratioInfinite, components, passed, foldErrors }` per model, `tolerance`
/// an error rate added to the lowest, or NaN for "1se".
#[wasm_bindgen(js_name = rankClassScreen)]
pub fn rank_class_screen(
    models_json: &str,
    tolerance: f64,
    max_ratio: f64,
    choose: &str,
) -> Result<String, JsError> {
    let models = ranked_models(models_json, "balancedErrorCV", "foldErrors")?
        .into_iter()
        .map(|m| ClassRankInput {
            balanced_error: m.score,
            ratio: m.ratio,
            components: m.components,
            status_passed: m.passed,
            fold_errors: m.folds,
        })
        .collect::<Vec<_>>();
    let tolerance = if tolerance.is_nan() {
        ErrorTolerance::OneStandardError
    } else {
        ErrorTolerance::Absolute(tolerance)
    };
    let r = screening::rank_classes(
        &models,
        tolerance,
        max_ratio,
        ClassChoose::parse(choose).map_err(js_error)?,
    )
    .map_err(js_error)?;
    Ok(obj(vec![
        ("isPareto", flags(&r.is_pareto)),
        ("inSweetSpot", flags(&r.in_sweet_spot)),
        ("rank", ranks(&r.rank)),
        ("best", count(r.best)),
        ("minErrorModel", count(r.min_error_model)),
        ("minError", num(r.min_error)),
        ("tolerance", num(r.tolerance)),
        ("standardError", num(r.standard_error)),
        ("limit", num(r.limit)),
    ])
    .to_json())
}
