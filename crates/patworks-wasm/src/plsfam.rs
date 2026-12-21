//! Bindings of the PLS-family completion: slope/bias correction, chains with
//! FoldPLSSelector / IntervalPLSSelector steps, interval PLS searches and
//! intervalSteps. Search options cross as JSON and results come back as
//! JSON (NaN as null), since they are nested tables.

use crate::{js_error, matrix_of, regression_options, whole, CvOutput};
use patworks_core as core;
use patworks_core::bias_correction::{BiasCorrection, BiasMethod, BiasOptions};
use patworks_core::interval_pls::{
    self as ipls, Aggregation, Direction, MultiOptions, PathOptions, PathRow, Strategy, WindowSpec,
};
use patworks_core::json::Value;
use patworks_core::supervised_pipeline::{cross_validate_chain_grouped, Chain, FittedChain, Opts};
use wasm_bindgen::prelude::*;

fn invalid(message: impl Into<String>) -> JsError {
    js_error(core::Error::new(
        "patworks:modelSelection:InvalidOption",
        message,
    ))
}

fn parse(json: &str) -> Result<Value, JsError> {
    Value::parse(json).map_err(js_error)
}

fn axis_of(axis: &[f64]) -> Option<&[f64]> {
    if axis.is_empty() {
        None
    } else {
        Some(axis)
    }
}

// ------------------------------------------------------------------ bias

#[cfg(feature = "extra")]
/// A fitted slope/bias correction (`BiasCorrectedRegressor`).
#[wasm_bindgen]
pub struct BiasCorrectionModel(BiasCorrection);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl BiasCorrectionModel {
    /// Fit the correction of `prediction` (rows x responses, row-major: the
    /// wrapped model's predictions of the reference samples) against
    /// `reference` of the same shape.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        prediction: &[f64],
        reference: &[f64],
        rows: f64,
        responses: f64,
        use_slope: bool,
        method: &str,
        min_samples: f64,
        max_iterations: f64,
        tolerance: f64,
    ) -> Result<BiasCorrectionModel, JsError> {
        let options = BiasOptions {
            use_slope,
            method: BiasMethod::parse(method).map_err(js_error)?,
            min_samples: whole("MinSamples", min_samples, 1)?,
            max_iterations: whole("MaxIterations", max_iterations, 1)?,
            tolerance,
        };
        BiasCorrection::fit(
            &matrix_of(prediction, rows, responses)?,
            &matrix_of(reference, rows, responses)?,
            options,
        )
        .map(BiasCorrectionModel)
        .map_err(js_error)
    }

    /// `(raw - intercept) / slope` of new predictions (rows x responses).
    pub fn apply(&self, raw: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let q = self.0.slope.len() as f64;
        Ok(self
            .0
            .apply(&matrix_of(raw, rows, q)?)
            .map_err(js_error)?
            .data)
    }

    /// The fit as JSON: intercept, slope, weights, residuals (rows x
    /// responses, row-major), rmseBefore, rmseAfter, usedSlope, iterations,
    /// converged (per response) and fewSamples.
    #[wasm_bindgen(getter)]
    pub fn statistics(&self) -> String {
        let s = &self.0.statistics;
        let flags = |v: &[bool]| Value::Array(v.iter().map(|b| Value::Bool(*b)).collect());
        obj(vec![
            ("intercept", numbers(&s.intercept)),
            ("slope", numbers(&s.slope)),
            ("weights", numbers(&s.weights.data)),
            ("residuals", numbers(&s.residuals.data)),
            ("rmseBefore", numbers(&s.calibration_rmse_before)),
            ("rmseAfter", numbers(&s.calibration_rmse_after)),
            ("usedSlope", flags(&s.used_slope)),
            ("iterations", indices(&s.iterations)),
            ("converged", flags(&s.converged)),
            ("fewSamples", Value::Bool(s.few_samples)),
        ])
        .to_json()
    }
}

// ------------------------------------------------------------------ chains with selectors

fn parse_chain(steps_json: &str) -> Result<Chain, JsError> {
    Chain::from_json(&parse(steps_json)?).map_err(js_error)
}

#[cfg(feature = "start")]
/// The steps (selectors included) with every option resolved, as JSON.
#[wasm_bindgen(js_name = resolveChainSteps)]
pub fn resolve_chain_steps(steps_json: &str) -> Result<String, JsError> {
    Ok(parse_chain(steps_json)?.to_json().to_json())
}

#[cfg(feature = "extra")]
/// A chain with selector steps fitted on calibration rows and their
/// responses; the same interface as `Preprocessor`.
#[wasm_bindgen]
pub struct SupervisedPreprocessor {
    pub(crate) fitted: FittedChain,
    pub(crate) transformed: Vec<f64>,
}

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl SupervisedPreprocessor {
    pub fn fit(
        steps_json: &str,
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        groups: Option<Vec<u32>>,
    ) -> Result<SupervisedPreprocessor, JsError> {
        let chain = parse_chain(steps_json)?;
        let labels = group_labels(groups);
        let (fitted, out) = chain
            .fit_transform_grouped(
                &matrix_of(x, rows, cols)?,
                y,
                axis_of(axis),
                labels.as_deref(),
            )
            .map_err(js_error)?;
        Ok(SupervisedPreprocessor {
            fitted,
            transformed: out.data,
        })
    }

    #[wasm_bindgen(getter)]
    pub fn transformed(&self) -> Vec<f64> {
        self.transformed.clone()
    }

    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = matrix_of(x, rows, self.fitted.columns_in as f64)?;
        Ok(self.fitted.transform(&x).map_err(js_error)?.data)
    }

    #[wasm_bindgen(getter, js_name = outputColumns)]
    pub fn output_columns(&self) -> usize {
        self.fitted.output_columns()
    }

    #[wasm_bindgen(getter)]
    pub fn kept(&self) -> Vec<u32> {
        self.fitted.kept.iter().map(|c| *c as u32).collect()
    }

    #[wasm_bindgen(getter)]
    pub fn axis(&self) -> Vec<f64> {
        self.fitted.axis.clone().unwrap_or_default()
    }

    /// What every selector chose, as JSON: kind, inputColumns, support,
    /// scores, selectedIntervals, bestComponents, details (CARS, MC-UVE and
    /// SPA: their fitted properties; non-finite numbers as null, "Infinity"
    /// or "-Infinity").
    #[wasm_bindgen(getter)]
    pub fn selectors(&self) -> String {
        Value::Array(
            self.fitted
                .selectors
                .iter()
                .map(|s| {
                    obj(vec![
                        ("kind", text(s.kind)),
                        ("inputColumns", indices(&s.input_columns)),
                        (
                            "support",
                            Value::Array(s.mask.iter().map(|b| Value::Bool(*b)).collect()),
                        ),
                        ("scores", numbers(&s.scores)),
                        ("selectedIntervals", indices(&s.selected_intervals)),
                        (
                            "bestComponents",
                            s.best_components.map_or(Value::Null, count),
                        ),
                        ("details", s.details.clone()),
                    ])
                })
                .collect(),
        )
        .to_json()
    }
}

#[cfg(feature = "extra")]
/// Cross-validate a chain with selector steps followed by `model` ("pls",
/// "pcr" or "mlr"), as `crossValidateModel`: selectors and every step that
/// learns from the data are refitted on each training fold.
#[wasm_bindgen(js_name = crossValidateChain)]
#[allow(clippy::too_many_arguments)]
pub fn cross_validate_chain_binding(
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
    groups: Option<Vec<u32>>,
) -> Result<CvOutput, JsError> {
    let model = match model {
        "pls" => core::CvModel::Pls { scale },
        "pcr" => core::CvModel::Pcr(regression_options(fit_intercept, scale)),
        "mlr" => core::CvModel::Mlr(regression_options(fit_intercept, scale)),
        other => {
            return Err(invalid(format!(
                "Unknown model \"{other}\" (pls, pcr or mlr)."
            )))
        }
    };
    let max_components = whole("max_components", max_components, 1)?;
    let chain = parse_chain(steps_json)?;
    let ids: Vec<usize> = fold_ids.iter().map(|id| *id as usize).collect();
    let labels = group_labels(groups);
    cross_validate_chain_grouped(
        &matrix_of(x, rows, cols)?,
        y,
        axis_of(axis),
        labels.as_deref(),
        &chain,
        &ids,
        &model,
        max_components,
    )
    .map(CvOutput)
    .map_err(js_error)
}

/// Group codes (one per row) for selectors with a GroupField.
fn group_labels(groups: Option<Vec<u32>>) -> Option<Vec<usize>> {
    groups.map(|g| g.into_iter().map(|v| v as usize).collect())
}

// ------------------------------------------------------------------ JSON helpers

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn text(s: &str) -> Value {
    Value::String(s.to_string())
}

fn count(v: usize) -> Value {
    Value::Number(v as f64)
}

fn indices(v: &[usize]) -> Value {
    Value::Array(v.iter().map(|x| count(*x)).collect())
}

fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| Value::Number(*x)).collect())
}

fn lists(v: &[Vec<usize>]) -> Value {
    Value::Array(v.iter().map(|w| indices(w)).collect())
}

fn maybe(v: Option<usize>) -> Value {
    v.map_or(Value::Null, count)
}

fn path_row(row: &PathRow, extra: Vec<(&str, Value)>) -> Value {
    let mut members = extra;
    members.extend([
        ("components", count(row.components)),
        ("meanScore", Value::Number(row.mean_score)),
        ("pooledScore", Value::Number(row.pooled_score)),
        ("selectionScore", Value::Number(row.selection_score)),
        ("rank", maybe(row.rank)),
        ("status", text(if row.passed { "passed" } else { "failed" })),
        ("errorId", text(&row.error_id)),
        ("errorMessage", text(&row.error_message)),
    ]);
    obj(members)
}

// ------------------------------------------------------------------ search options

/// The windows: `width` and `step` (channel windows) unless `channel` is
/// false (intervalSteps reads lists of them itself), physical ranges,
/// mandatory and excluded variables.
fn window_spec(o: &Opts, channel: bool) -> Result<WindowSpec, JsError> {
    let ranges = match o.get("ranges") {
        None => Vec::new(),
        Some(v) => v
            .as_array()
            .ok_or_else(|| invalid("physicalIntervals must be a list of [low, high] pairs."))?
            .iter()
            .map(|r| match r.as_f64_vec().as_deref() {
                Some([lo, hi]) => Ok([*lo, *hi]),
                _ => Err(invalid(
                    "physicalIntervals must be a list of [low, high] pairs.",
                )),
            })
            .collect::<Result<_, _>>()?,
    };
    Ok(WindowSpec {
        width: if channel {
            o.whole("width", 1).map_err(js_error)?
        } else {
            None
        },
        step: if channel {
            o.number("step").map_err(js_error)?
        } else {
            None
        },
        ranges,
        mandatory: o.features("mandatoryFeatures").map_err(js_error)?,
        excluded: o.features("excludedFeatures").map_err(js_error)?,
    })
}

fn path_options(o: &Opts) -> Result<PathOptions, JsError> {
    let components = o
        .wholes("components", 1)
        .map_err(js_error)?
        .unwrap_or_else(|| (1..=5).collect());
    let direction = match o.text("direction", "auto").map_err(js_error)?.as_str() {
        "auto" => None,
        "minimize" => Some(Direction::Minimize),
        "maximize" => Some(Direction::Maximize),
        other => {
            return Err(invalid(format!(
                "direction must be \"auto\", \"minimize\" or \"maximize\"; got \"{other}\"."
            )))
        }
    };
    let aggregation = match o.text("aggregation", "auto").map_err(js_error)?.as_str() {
        "auto" | "pooled" => Aggregation::Pooled,
        "mean-fold" => Aggregation::MeanFold,
        other => {
            return Err(invalid(format!(
                "aggregation must be \"auto\", \"pooled\" or \"mean-fold\"; got \"{other}\"."
            )))
        }
    };
    let raise_errors = match o.text("errorAction", "record").map_err(js_error)?.as_str() {
        "record" => false,
        "error" => true,
        other => {
            return Err(invalid(format!(
                "errorAction must be \"record\" or \"error\"; got \"{other}\"."
            )))
        }
    };
    Ok(PathOptions {
        components,
        scale: o.flag("scale", false).map_err(js_error)?,
        scoring: o.text("scoring", "auto").map_err(js_error)?,
        direction,
        aggregation,
        raise_errors,
    })
}

fn recipes(o: &Opts) -> Result<Vec<core::pipeline::Preprocessing>, JsError> {
    match o.get("recipes") {
        None => Ok(Vec::new()),
        Some(v) => v
            .as_array()
            .ok_or_else(|| invalid("recipes must be a list of step lists."))?
            .iter()
            .map(|r| core::pipeline::Preprocessing::from_json(r).map_err(js_error))
            .collect(),
    }
}

struct SearchInput<'a> {
    x: core::Mat,
    y: &'a [f64],
    axis: Option<&'a [f64]>,
    units: Option<&'a str>,
    folds: Vec<usize>,
}

fn search_input<'a>(
    x: &[f64],
    y: &'a [f64],
    rows: f64,
    cols: f64,
    axis: &'a [f64],
    units: &'a str,
    fold_ids: &[u32],
) -> Result<SearchInput<'a>, JsError> {
    Ok(SearchInput {
        x: matrix_of(x, rows, cols)?,
        y,
        axis: axis_of(axis),
        units: Some(units),
        folds: fold_ids.iter().map(|v| *v as usize).collect(),
    })
}

fn common(
    intervals: &[Vec<usize>],
    starts: &[usize],
    width: Option<usize>,
    step: Option<usize>,
    direction: Direction,
    scoring: &str,
) -> Vec<(&'static str, Value)> {
    vec![
        ("intervals", lists(intervals)),
        ("starts", indices(starts)),
        ("width", maybe(width)),
        ("step", maybe(step)),
        ("direction", text(direction.name())),
        ("scoring", text(scoring)),
    ]
}

#[cfg(feature = "extra")]
/// `intervalPLSSearch` on `x` (rows x cols) with fold ids. `options_json`:
/// width, step, ranges, mandatoryFeatures, excludedFeatures, components,
/// scale, scoring, direction, aggregation, errorAction, recipes (lists of
/// steps). Returns the result as JSON.
#[wasm_bindgen(js_name = intervalPlsSearch)]
#[allow(clippy::too_many_arguments)]
pub fn interval_pls_search(
    options_json: &str,
    x: &[f64],
    y: &[f64],
    rows: f64,
    cols: f64,
    axis: &[f64],
    units: &str,
    fold_ids: &[u32],
) -> Result<String, JsError> {
    let value = parse(options_json)?;
    let o = Opts {
        value: &value,
        what: "intervalPLSSearch",
    };
    let input = search_input(x, y, rows, cols, axis, units, fold_ids)?;
    let r = ipls::interval_pls_search(
        &input.x,
        input.y,
        input.axis,
        input.units,
        &window_spec(&o, true)?,
        &recipes(&o)?,
        &input.folds,
        &path_options(&o)?,
    )
    .map_err(js_error)?;
    let mut members = common(
        &r.intervals,
        &r.starts,
        r.width,
        r.step,
        r.path.direction,
        r.path.scoring,
    );
    members.extend([
        (
            "rows",
            Value::Array(
                r.path
                    .rows
                    .iter()
                    .map(|row| {
                        let (interval, recipe) = r.candidates[row.candidate];
                        path_row(
                            row,
                            vec![("interval", count(interval)), ("recipe", count(recipe))],
                        )
                    })
                    .collect(),
            ),
        ),
        ("bestInterval", count(r.best_interval)),
        ("bestRecipe", count(r.best_recipe)),
        ("bestComponents", count(r.best_components)),
        ("bestScore", Value::Number(r.best_score)),
        ("selected", indices(&r.selected)),
        ("bestPredictions", numbers(&r.path.best_predictions)),
        ("bestFoldScores", numbers(&r.path.best_fold_scores)),
    ]);
    Ok(obj(members).to_json())
}

#[cfg(feature = "extra")]
/// `multiIntervalPLSSearch` (strategies forward, backward, exhaustive): as
/// `intervalPlsSearch`, plus strategy, minIntervals, maxIntervals,
/// maxCandidates, stopOnNoImprovement, improvementTolerance.
#[wasm_bindgen(js_name = multiIntervalPlsSearch)]
#[allow(clippy::too_many_arguments)]
pub fn multi_interval_pls_search(
    options_json: &str,
    x: &[f64],
    y: &[f64],
    rows: f64,
    cols: f64,
    axis: &[f64],
    units: &str,
    fold_ids: &[u32],
) -> Result<String, JsError> {
    let value = parse(options_json)?;
    let o = Opts {
        value: &value,
        what: "multiIntervalPLSSearch",
    };
    let input = search_input(x, y, rows, cols, axis, units, fold_ids)?;
    let multi = (|| {
        Ok(MultiOptions {
            strategy: Strategy::parse(&o.text("strategy", "forward")?)?,
            min_intervals: o.whole("minIntervals", 1)?.unwrap_or(1),
            max_intervals: o.whole("maxIntervals", 1)?,
            max_candidates: o.whole("maxCandidates", 1)?.unwrap_or(200),
            stop_on_no_improvement: o.flag("stopOnNoImprovement", true)?,
            improvement_tolerance: o.number("improvementTolerance")?.unwrap_or(1e-12),
        })
    })()
    .map_err(js_error)?;
    let r = ipls::multi_interval_pls_search(
        &input.x,
        input.y,
        input.axis,
        input.units,
        &window_spec(&o, true)?,
        &recipes(&o)?,
        &input.folds,
        &path_options(&o)?,
        &multi,
    )
    .map_err(js_error)?;
    let mut members = common(
        &r.intervals,
        &r.starts,
        r.width,
        r.step,
        r.direction,
        r.scoring,
    );
    members.extend([
        ("strategy", text(r.strategy.name())),
        ("minIntervals", count(r.min_intervals)),
        ("maxIntervals", count(r.max_intervals)),
        ("maxCandidates", count(r.max_candidates)),
        (
            "records",
            Value::Array(
                r.records
                    .iter()
                    .map(|rec| {
                        obj(vec![
                            ("intervals", indices(&rec.intervals)),
                            ("bestScore", Value::Number(rec.best_score)),
                            (
                                "bestComponents",
                                if rec.passed {
                                    count(rec.best_components)
                                } else {
                                    Value::Null
                                },
                            ),
                            (
                                "bestRecipe",
                                if rec.passed {
                                    count(rec.best_recipe)
                                } else {
                                    Value::Null
                                },
                            ),
                            ("status", text(if rec.passed { "passed" } else { "failed" })),
                            ("errorId", text(&rec.error_id)),
                            ("errorMessage", text(&rec.error_message)),
                            ("stage", count(rec.stage)),
                        ])
                    })
                    .collect(),
            ),
        ),
        (
            "rows",
            Value::Array(
                r.rows
                    .iter()
                    .map(|row| {
                        path_row(
                            &row.row,
                            vec![
                                ("subset", count(row.subset)),
                                ("recipe", count(row.recipe)),
                                ("stage", count(row.stage)),
                            ],
                        )
                    })
                    .collect(),
            ),
        ),
        ("truncated", Value::Bool(r.truncated)),
        ("chosen", count(r.chosen)),
        ("selectedIntervals", indices(&r.selected_intervals)),
        ("selected", indices(&r.selected)),
        ("bestScore", Value::Number(r.best_score)),
        ("bestComponents", count(r.best_components)),
        ("bestRecipe", count(r.best_recipe)),
        ("bestPredictions", numbers(&r.best_predictions)),
        ("bestFoldScores", numbers(&r.best_fold_scores)),
    ]);
    Ok(obj(members).to_json())
}

#[cfg(feature = "start")]
/// `intervalSteps`: the variables of each window step, as JSON lists.
/// `options_json`: widths (list), steps (list), ranges, mandatoryFeatures,
/// excludedFeatures.
#[wasm_bindgen(js_name = intervalSteps)]
pub fn interval_steps(
    options_json: &str,
    p: f64,
    axis: &[f64],
    units: &str,
) -> Result<String, JsError> {
    let value = parse(options_json)?;
    let o = Opts {
        value: &value,
        what: "intervalSteps",
    };
    let widths = o.wholes("width", 1).map_err(js_error)?.unwrap_or_default();
    let steps = match o.get("step") {
        None => Vec::new(),
        Some(Value::Number(v)) => vec![*v],
        Some(v) => v
            .as_f64_vec()
            .ok_or_else(|| invalid("intervalSteps: step must be a number or a list of numbers."))?,
    };
    let spec = window_spec(&o, false)?;
    let out = ipls::interval_steps(
        whole("p", p, 1)?,
        &widths,
        &steps,
        &spec,
        axis_of(axis),
        Some(units),
    )
    .map_err(js_error)?;
    Ok(lists(&out).to_json())
}
