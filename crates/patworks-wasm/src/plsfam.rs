//! Bindings of the PLS-family completion: slope/bias correction, chains with
//! FoldPLSSelector / IntervalPLSSelector steps, interval PLS searches and
//! intervalSteps. Search options cross as JSON and results come back as
//! JSON (NaN as null), since they are nested tables.

use crate::{js_error, matrix_of, whole, JsError};
use patworks_core as core;
use patworks_core::bias_correction::{BiasCorrection, BiasMethod, BiasOptions};
use patworks_core::interval_pls::{
    self as ipls, Aggregation, Direction, MultiOptions, PathOptions, PathRow, Strategy, WindowSpec,
};
use patworks_core::json::Value;
#[cfg(feature = "extra")]
use patworks_core::preprocess::notes;
#[cfg(feature = "extra")]
use patworks_core::search::Folds;
use patworks_core::supervised_pipeline::{Chain, FittedChain, Opts};
#[cfg(feature = "extra")]
use std::cell::RefCell;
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
/// A chain with selector steps or orthogonal filters fitted on calibration
/// rows and their responses; the same interface as `Preprocessor`. Fitted
/// by `SupervisedPreprocessor.fitGrouped` and cross-validated by
/// `crossValidateChainGrouped` (crate::orthogonal), the one binding family
/// for chains: group codes there are one per row, an empty array for none.
#[wasm_bindgen]
pub struct SupervisedPreprocessor {
    pub(crate) fitted: FittedChain,
    pub(crate) transformed: Vec<f64>,
    pub(crate) notes: RefCell<String>,
}

#[cfg(feature = "extra")]
impl SupervisedPreprocessor {
    /// `run`, which applies the chain, keeping what the steps had to say.
    pub(crate) fn applied(
        &self,
        run: impl FnOnce() -> core::Result<core::Mat>,
    ) -> Result<Vec<f64>, JsError> {
        let (out, said) = notes::heard(run);
        *self.notes.borrow_mut() = said;
        Ok(out.map_err(js_error)?.data)
    }
}

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl SupervisedPreprocessor {
    #[wasm_bindgen(getter)]
    pub fn transformed(&self) -> Vec<f64> {
        self.transformed.clone()
    }

    /// The steps as the stages of an exported model (see
    /// `preprocess::portable`); a step that cannot be exported is refused.
    pub fn portable(&self) -> Result<Vec<f64>, JsError> {
        let stages = self.fitted.portable_stages().map_err(js_error)?;
        Ok(core::preprocess::portable::encode(&stages))
    }

    /// The PCA that these steps end in, as an exported model has it; undefined
    /// where they end in another step.
    #[wasm_bindgen(js_name = lastScores)]
    pub fn last_scores(&self) -> Option<crate::models::PcaEstimator> {
        let (_, model) = self.fitted.split_scores()?;
        Some(crate::models::PcaEstimator(model))
    }

    /// The steps before that PCA, for `transform` and `portable`.
    #[wasm_bindgen(js_name = beforeScores)]
    pub fn before_scores(&self) -> Option<SupervisedPreprocessor> {
        let (fitted, _) = self.fitted.split_scores()?;
        Some(SupervisedPreprocessor {
            fitted,
            transformed: vec![],
            notes: RefCell::default(),
        })
    }

    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = matrix_of(x, rows, self.fitted.columns_in as f64)?;
        self.applied(|| self.fitted.transform(&x))
    }

    /// `Preprocessor.notes`.
    #[wasm_bindgen(getter)]
    pub fn notes(&self) -> String {
        self.notes.borrow().clone()
    }

    /// `Preprocessor.first`.
    pub fn first(&self, count: usize) -> SupervisedPreprocessor {
        SupervisedPreprocessor {
            fitted: self.fitted.first(count),
            transformed: vec![],
            notes: RefCell::default(),
        }
    }

    /// `Preprocessor.learned`.
    #[wasm_bindgen(getter)]
    pub fn learned(&self) -> String {
        self.fitted.learned()
    }

    #[wasm_bindgen(getter, js_name = outputColumns)]
    pub fn output_columns(&self) -> usize {
        self.fitted.output_columns()
    }

    /// The input column of every output; undefined after a step that
    /// computes features (see `features`).
    #[wasm_bindgen(getter)]
    pub fn kept(&self) -> Option<Vec<u32>> {
        let columns = self.fitted.layout.columns.as_ref()?;
        Some(columns.iter().map(|c| *c as u32).collect())
    }

    /// The axis of the outputs; undefined for a chain fitted without one and
    /// where not every output has a value.
    #[wasm_bindgen(getter)]
    pub fn axis(&self) -> Option<Vec<f64>> {
        self.fitted.layout.axis.clone()
    }

    /// After a step that computes features, the outputs as JSON: name,
    /// branch, column and axis (null where an output has none). Undefined
    /// otherwise: `kept` says it all.
    #[wasm_bindgen(getter)]
    pub fn features(&self) -> Option<String> {
        let names = self.fitted.layout.names.as_ref()?;
        let origins = self.fitted.layout.feature_origins();
        let list = names.iter().zip(&origins).map(|(name, o)| {
            obj(vec![
                ("name", text(name)),
                ("branch", o.branch.as_deref().map_or(Value::Null, text)),
                ("column", maybe(o.column)),
                ("axis", o.axis.map_or(Value::Null, Value::Number)),
            ])
        });
        Some(Value::Array(list.collect()).to_json())
    }

    /// What every selector chose, those of branches at their place, as JSON:
    /// kind, branch (null outside one), inputColumns (empty after a step that
    /// computes features, where inputNames has the names; else null), support,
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
                        ("branch", s.branch.as_deref().map_or(Value::Null, text)),
                        ("inputColumns", indices(&s.input_columns)),
                        ("inputNames", names_or_null(&s.input_names)),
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
                        // selection workflows: CovSelSelector's order
                        ("selectionOrder", indices(&s.selection_order)),
                    ])
                })
                .collect(),
        )
        .to_json()
    }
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

/// A list of names, or null for none.
pub(crate) fn names_or_null(names: &Option<Vec<String>>) -> Value {
    names.as_ref().map_or(Value::Null, |v| {
        Value::Array(v.iter().map(|s| text(s)).collect())
    })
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
        algorithm: o
            .text("algorithm", "ikpls1")
            .and_then(|name| core::pls_algorithms::PlsAlgorithm::parse(&name))
            .map_err(js_error)?,
        scoring: o.text("scoring", "auto").map_err(js_error)?,
        direction,
        aggregation,
        raise_errors,
        weights: None,
    })
}

/// The recipes of a search; a filter's `{"$matrix": k}` is the k-th of the
/// nuisance matrices (`orthogonal::nuisance_of`).
#[cfg(feature = "extra")]
fn recipes(o: &Opts, nuisance: Vec<f64>, shapes: &[u32]) -> Result<Vec<Chain>, JsError> {
    let matrices = crate::orthogonal::nuisance_of(nuisance, shapes)?;
    match o.get("recipes") {
        None => Ok(Vec::new()),
        Some(v) => v
            .as_array()
            .ok_or_else(|| invalid("recipes must be a list of step lists."))?
            .iter()
            .map(|r| Chain::from_json_with(r, &matrices).map_err(js_error))
            .collect(),
    }
}

#[cfg(feature = "extra")]
struct SearchInput<'a> {
    x: core::Mat,
    y: core::Mat,
    axis: Option<&'a [f64]>,
    units: Option<&'a str>,
    folds: Vec<usize>,
    splits: Option<Folds>,
}

#[cfg(feature = "extra")]
/// The responses of `rows` rows, row by row: a column for each (one, where the
/// values do not fill rows, for the engine's own words about their number).
pub(crate) fn responses_of(y: &[f64], rows: usize) -> core::Mat {
    let cols = match rows > 0 && !y.is_empty() && y.len() % rows == 0 {
        true => y.len() / rows,
        false => 1,
    };
    core::Mat {
        rows: y.len() / cols,
        cols,
        data: y.to_vec(),
    }
}

#[cfg(feature = "extra")]
impl SearchInput<'_> {
    fn held(&self) -> ipls::HeldOut<'_> {
        match &self.splits {
            Some(folds) => ipls::HeldOut::Splits(folds),
            None => ipls::HeldOut::FoldIds(&self.folds),
        }
    }
}

#[cfg(feature = "extra")]
#[allow(clippy::too_many_arguments)]
fn search_input<'a>(
    x: &[f64],
    y: &[f64],
    rows: f64,
    cols: f64,
    axis: &'a [f64],
    units: &'a str,
    fold_ids: &[u32],
    splits: &[u32],
) -> Result<SearchInput<'a>, JsError> {
    let x = matrix_of(x, rows, cols)?;
    let splits = (!splits.is_empty())
        .then(|| crate::workflows::folds_of(&[], splits, x.rows))
        .transpose()
        .map_err(js_error)?;
    Ok(SearchInput {
        y: responses_of(y, x.rows),
        x,
        splits,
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
/// `intervalPLSSearch` on `x` (rows x cols) with fold ids, or with `splits`
/// where it is not empty (as `GridSearchRun` takes them; bestPredictions are
/// then those of one split after the other), and `weights` of the rows for the
/// scores (empty for none). `options_json`:
/// width, step, ranges, mandatoryFeatures, excludedFeatures, components,
/// scale, scoring, direction, aggregation, errorAction, recipes (lists of
/// steps). `y` may hold several responses, row by row, and bestPredictions then
/// do. `groups`, `nuisance` and `shapes` are for the recipes' steps, as in
/// `SupervisedPreprocessor.fitGrouped`. Returns the result as JSON.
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
    groups: &[u32],
    nuisance: Vec<f64>,
    shapes: &[u32],
    splits: &[u32],
    weights: &[f64],
) -> Result<String, JsError> {
    let value = parse(options_json)?;
    let o = Opts {
        value: &value,
        what: "intervalPLSSearch",
    };
    let input = search_input(x, y, rows, cols, axis, units, fold_ids, splits)?;
    let r = ipls::interval_pls_search_several(
        &input.x,
        &input.y,
        input.axis,
        input.units,
        &window_spec(&o, true)?,
        &recipes(&o, nuisance, shapes)?,
        crate::orthogonal::groups_of(groups).as_deref(),
        input.held(),
        &PathOptions {
            weights: (!weights.is_empty()).then(|| weights.to_vec()),
            ..path_options(&o)?
        },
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
    groups: &[u32],
    nuisance: Vec<f64>,
    shapes: &[u32],
    splits: &[u32],
    weights: &[f64],
) -> Result<String, JsError> {
    let value = parse(options_json)?;
    let o = Opts {
        value: &value,
        what: "multiIntervalPLSSearch",
    };
    let input = search_input(x, y, rows, cols, axis, units, fold_ids, splits)?;
    let multi = (|| {
        let genetic = ipls::GeneticOptions::default();
        Ok(MultiOptions {
            strategy: Strategy::parse(&o.text("strategy", "forward")?)?,
            min_intervals: o.whole("minIntervals", 1)?.unwrap_or(1),
            max_intervals: o.whole("maxIntervals", 1)?,
            max_candidates: o.whole("maxCandidates", 1)?.unwrap_or(200),
            stop_on_no_improvement: o.flag("stopOnNoImprovement", true)?,
            improvement_tolerance: o.number("improvementTolerance")?.unwrap_or(1e-12),
            genetic: ipls::GeneticOptions {
                population_size: o
                    .whole("populationSize", 2)?
                    .unwrap_or(genetic.population_size),
                num_generations: o
                    .whole("numGenerations", 1)?
                    .unwrap_or(genetic.num_generations),
                mutation_probability: o.number("mutationProbability")?,
                // (checked in refits.js: `whole` stops below 2^32 - 1)
                seed: o.number("searchSeed")?.map_or(genetic.seed, |v| v as u32),
            },
        })
    })()
    .map_err(js_error)?;
    let r = ipls::multi_interval_pls_search_several(
        &input.x,
        &input.y,
        input.axis,
        input.units,
        &window_spec(&o, true)?,
        &recipes(&o, nuisance, shapes)?,
        crate::orthogonal::groups_of(groups).as_deref(),
        input.held(),
        &PathOptions {
            weights: (!weights.is_empty()).then(|| weights.to_vec()),
            ..path_options(&o)?
        },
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
