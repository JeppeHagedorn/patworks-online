//! Bindings of the model-selection workflows (`search`, `permutation`): the
//! cross-validations of a grid one unit at a time, a pipeline prepared for
//! repeated cross-validation (permutation tests), cross-validation scores,
//! ranks, permutation row orders and the randomization test. The searches'
//! loops, factories and callbacks live in `web/refits.js`.

use crate::{js_error, matrix_of, parse_steps, regression_options, whole, JsError};
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::mt19937::Mt19937;
use patworks_core::permutation::{self, Exchangeability, Loss, RandomizationOptions, Tail};
use patworks_core::search::{self, Aggregation, Candidate, Folds, GridSearch, PreparedCv};
use wasm_bindgen::prelude::*;

fn ids(fold_ids: &[u32]) -> Vec<usize> {
    fold_ids.iter().map(|id| *id as usize).collect()
}

/// The folds of a call: from `fold_ids`, or, where `splits` is not empty, the
/// list of splits it holds for `samples` rows: of each split the numbers of its
/// training and test rows, then these rows.
pub(crate) fn folds_of(
    fold_ids: &[u32],
    splits: &[u32],
    samples: usize,
) -> Result<Folds, core::Error> {
    if splits.is_empty() {
        return Folds::new(&ids(fold_ids));
    }
    let cut = || {
        core::Error::new(
            "patworks:modelSelection:InvalidSplits",
            "The list of splits ends within a split.",
        )
    };
    let mut rest = splits;
    let mut list = Vec::new();
    while !rest.is_empty() {
        let (sizes, after) = rest.split_at_checked(2).ok_or_else(cut)?;
        let (train, after) = after.split_at_checked(sizes[0] as usize).ok_or_else(cut)?;
        let (test, after) = after.split_at_checked(sizes[1] as usize).ok_or_else(cut)?;
        list.push((ids(train), ids(test)));
        rest = after;
    }
    Folds::of_splits(list, samples)
}

fn axis_of(axis: &[f64]) -> Option<Vec<f64>> {
    (!axis.is_empty()).then(|| axis.to_vec())
}

fn cv_model(model: &str, fit_intercept: bool, scale: bool) -> Result<core::CvModel, core::Error> {
    match model {
        "pls" if fit_intercept => Ok(core::CvModel::Pls { scale }),
        "pls" => Err(core::Error::new(
            "patworks:regression:InvalidOption",
            "PLS is always mean-centred: fit_intercept must be true.",
        )),
        "pcr" => Ok(core::CvModel::Pcr(regression_options(fit_intercept, scale))),
        "mlr" => Ok(core::CvModel::Mlr(regression_options(fit_intercept, scale))),
        other => Err(core::Error::new(
            "patworks:modelSelection:UnknownModel",
            format!("Unknown model \"{other}\" (pls, pcr or mlr)."),
        )),
    }
}

/// `{"steps": [...], "model": "pls", "components": 3, "fitIntercept": true,
/// "scale": false}`.
fn candidate(value: &Value) -> Result<Candidate, core::Error> {
    let invalid = || {
        core::Error::new(
            "patworks:modelSelection:InvalidCandidate",
            "Malformed grid candidate.",
        )
    };
    let steps = value.get_ci("steps").ok_or_else(invalid)?;
    let model = value
        .get_ci("model")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let flag = |key: &str, default: bool| {
        value
            .get_ci(key)
            .and_then(Value::as_bool)
            .unwrap_or(default)
    };
    let components = value
        .get_ci("components")
        .and_then(Value::as_f64)
        .ok_or_else(invalid)?;
    if !(components >= 1.0 && components.fract() == 0.0 && components <= u32::MAX as f64) {
        return Err(invalid());
    }
    Ok(Candidate {
        preprocessing: core::pipeline::Preprocessing::from_json(steps)?,
        model: cv_model(model, flag("fitIntercept", true), flag("scale", false))?,
        components: components as usize,
    })
}

/// The cross-validations of a grid (`search::GridSearch`): `step()` runs one
/// unit (candidates sharing preprocessing and model), so that the caller can
/// report progress between units.
#[wasm_bindgen]
pub struct GridSearchRun(GridSearch);

#[wasm_bindgen]
impl GridSearchRun {
    /// `candidates_json`: a JSON array of candidates (see `candidate`);
    /// `splits`: a list of splits (see `folds_of`), empty for `fold_ids`.
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        candidates_json: &str,
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        fold_ids: &[u32],
        splits: &[u32],
    ) -> Result<GridSearchRun, JsError> {
        let value = Value::parse(candidates_json).map_err(js_error)?;
        let list = value.as_array().ok_or_else(|| {
            js_error(core::Error::new(
                "patworks:modelSelection:InvalidCandidate",
                "Candidates must be a list.",
            ))
        })?;
        let candidates = list
            .iter()
            .map(candidate)
            .collect::<Result<Vec<_>, _>>()
            .map_err(js_error)?;
        let x = matrix_of(x, rows, cols)?;
        let folds = folds_of(fold_ids, splits, x.rows).map_err(js_error)?;
        GridSearch::on(x, y.to_vec(), axis_of(axis), folds, candidates)
            .map(GridSearchRun)
            .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = numUnits)]
    pub fn num_units(&self) -> usize {
        self.0.num_units()
    }

    #[wasm_bindgen(getter, js_name = numEvaluated)]
    pub fn num_evaluated(&self) -> usize {
        self.0.num_evaluated()
    }

    /// Run the next unit; false once every candidate has an outcome.
    pub fn step(&mut self) -> bool {
        self.0.step()
    }

    /// Candidate `k`'s held-out predictions (empty when it failed): in row
    /// order, or split after split for a list of splits.
    pub fn predictions(&self, k: usize) -> Vec<f64> {
        match self.0.outcome(k) {
            Some(Ok(p)) => p.clone(),
            _ => Vec::new(),
        }
    }

    /// Candidate `k`'s error as "message (id)", or "" when it has none.
    pub fn error(&self, k: usize) -> String {
        match self.0.outcome(k) {
            Some(Err(e)) => e.to_string(),
            _ => String::new(),
        }
    }
}

/// A pipeline prepared on given folds (`search::PreparedCv`): `run(y)` gives
/// the out-of-fold predictions for another response at the cost of the
/// model fits alone.
#[wasm_bindgen]
pub struct PreparedCvRun {
    prepared: PreparedCv,
    model: core::CvModel,
    components: usize,
}

#[wasm_bindgen]
impl PreparedCvRun {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        steps_json: &str,
        model: &str,
        x: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        fold_ids: &[u32],
        components: f64,
        fit_intercept: bool,
        scale: bool,
        splits: &[u32],
    ) -> Result<PreparedCvRun, JsError> {
        let model = cv_model(model, fit_intercept, scale).map_err(js_error)?;
        let components = whole("components", components, 1)?;
        let steps = parse_steps(steps_json)?;
        let axis = axis_of(axis);
        let x = matrix_of(x, rows, cols)?;
        let prepared = folds_of(fold_ids, splits, x.rows)
            .and_then(|folds| PreparedCv::on(&x, axis.as_deref(), &steps, folds))
            .map_err(js_error)?;
        Ok(PreparedCvRun {
            prepared,
            model,
            components,
        })
    }

    /// Held-out predictions of `y` with the model's components, as
    /// `GridSearchRun.predictions` orders them.
    pub fn run(&self, y: &[f64]) -> Result<Vec<f64>, JsError> {
        let out = self
            .prepared
            .run(y, &self.model, self.components)
            .map_err(js_error)?;
        Ok(out.row(self.components - 1).to_vec())
    }
}

/// `[score, pooled, mean, fold scores...]` of held-out predictions (as
/// `GridSearchRun.predictions` orders them) with a named metric
/// (`search::cv_score`); `aggregation` "pooled" or "mean-fold"; empty
/// `weights` for none.
#[wasm_bindgen(js_name = cvScore)]
pub fn cv_score(
    metric: &str,
    aggregation: &str,
    y: &[f64],
    predictions: &[f64],
    fold_ids: &[u32],
    weights: &[f64],
    splits: &[u32],
) -> Result<Vec<f64>, JsError> {
    let aggregation = match aggregation {
        "pooled" => Aggregation::Pooled,
        "mean-fold" => Aggregation::MeanFold,
        other => {
            return Err(JsError::new(&format!(
                "Unknown aggregation \"{other}\" (pooled or mean-fold)."
            )))
        }
    };
    let folds = folds_of(fold_ids, splits, y.len()).map_err(js_error)?;
    let weights = (!weights.is_empty()).then_some(weights);
    let s =
        search::cv_score(y, predictions, &folds, metric, aggregation, weights).map_err(js_error)?;
    Ok([s.score, s.pooled, s.mean]
        .into_iter()
        .chain(s.folds)
        .collect())
}

/// 1-based ranks of selection scores (NaN: a failed candidate, rank 0), and
/// the 0-based index of the best last; empty when every candidate failed.
#[wasm_bindgen(js_name = rankScores)]
pub fn rank_scores(scores: &[f64], maximize: bool) -> Vec<u32> {
    match search::rank(scores, maximize) {
        Some((best, ranks)) => ranks
            .into_iter()
            .map(|r| r.map_or(0, |r| r as u32))
            .chain([best as u32])
            .collect(),
        None => Vec::new(),
    }
}

fn labels(codes: &[u32]) -> Option<Vec<u64>> {
    (!codes.is_empty()).then(|| codes.iter().map(|c| u64::from(*c)).collect())
}

/// Row orders of a permutation test (`permutation::Exchangeability` on
/// MATLAB's mt19937ar stream): `next()` gives the next order, 0-based.
#[wasm_bindgen]
pub struct PermutationDraws {
    exchangeability: Exchangeability,
    stream: Mt19937,
}

#[wasm_bindgen]
impl PermutationDraws {
    /// `blocks`, `groups`: one label code per row, or empty for none.
    #[wasm_bindgen(constructor)]
    pub fn new(
        n: usize,
        blocks: &[u32],
        groups: &[u32],
        seed: u32,
    ) -> Result<PermutationDraws, JsError> {
        let exchangeability =
            Exchangeability::new(n, labels(blocks).as_deref(), labels(groups).as_deref())
                .map_err(js_error)?;
        Ok(PermutationDraws {
            exchangeability,
            stream: Mt19937::matlab(seed),
        })
    }

    pub fn next(&mut self) -> Vec<u32> {
        let rows = self.exchangeability.draw(&mut self.stream);
        rows.into_iter().map(|r| r as u32).collect()
    }

    /// Refuse a supplied order that is not a permutation of the rows or
    /// breaks groups or blocks.
    pub fn check(&self, rows: &[f64]) -> Result<(), JsError> {
        let n = self.exchangeability.rows();
        let rows: Vec<usize> = rows
            .iter()
            .map(|r| {
                if r.fract() == 0.0 && *r >= 0.0 && *r < n as f64 {
                    *r as usize
                } else {
                    n
                }
            })
            .collect();
        self.exchangeability.check(&rows).map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = numUnits)]
    pub fn num_units(&self) -> usize {
        self.exchangeability.num_units()
    }

    #[wasm_bindgen(getter, js_name = numBlocks)]
    pub fn num_blocks(&self) -> usize {
        self.exchangeability.num_blocks()
    }
}

/// `randomizationTest(Y, PA, PB)` on rows x cols matrices; `groups`: one
/// label code per row, or empty; `loss` "squared" or "absolute"; `tail`
/// "both", "left" or "right". Returns, for q responses, `[pValue (q),
/// difference (q), scoreA (q), scoreB (q), numUnits, numPermutations, exact,
/// null (patterns x q, row-major)]`.
#[wasm_bindgen(js_name = randomizationTest)]
#[allow(clippy::too_many_arguments)]
pub fn randomization_test(
    y: &[f64],
    a: &[f64],
    b: &[f64],
    rows: f64,
    cols: f64,
    groups: &[u32],
    loss: &str,
    tail: &str,
    num_permutations: f64,
    seed: f64,
) -> Result<Vec<f64>, JsError> {
    let member = |name: &str, value: &str, allowed: &str| {
        js_error(core::Error::new(
            "MATLAB:validators:mustBeMember",
            format!("{name} must be one of {allowed}; got \"{value}\"."),
        ))
    };
    let loss = match loss {
        "squared" => Loss::Squared,
        "absolute" => Loss::Absolute,
        other => return Err(member("Loss", other, "squared, absolute")),
    };
    let tail = match tail {
        "both" => Tail::Both,
        "left" => Tail::Left,
        "right" => Tail::Right,
        other => return Err(member("Tail", other, "both, left, right")),
    };
    if !(seed.is_finite() && seed >= 0.0 && seed <= u32::MAX as f64 && seed.fract() == 0.0) {
        return Err(js_error(core::Error::new(
            "MATLAB:validators:mustBeInteger",
            "Seed must be a whole number from 0 to 4294967295.",
        )));
    }
    let options = RandomizationOptions {
        groups: labels(groups),
        loss,
        tail,
        num_permutations: whole("NumPermutations", num_permutations, 0)?,
        seed: seed as u32,
    };
    let m = |v: &[f64]| matrix_of(v, rows, cols);
    let r = permutation::randomization_test(&m(y)?, &m(a)?, &m(b)?, &options).map_err(js_error)?;
    let counts = [
        r.num_units as f64,
        r.num_permutations as f64,
        f64::from(u8::from(r.exact)),
    ];
    Ok([
        r.p_value,
        r.difference,
        r.score_a,
        r.score_b,
        counts.to_vec(),
        r.null.data,
    ]
    .into_iter()
    .flatten()
    .collect())
}
