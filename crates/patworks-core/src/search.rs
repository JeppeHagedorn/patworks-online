//! Model selection over preprocessing pipelines: the cross-validation work
//! of `patworks.modelSelection.gridSearch` (one cross-validation per
//! candidate, every candidate on the same folds), the scoring of
//! `crossValidate` (`Scoring`, `Aggregation`, `SampleWeights`) and the
//! ranking of `gridSearch`. The searches themselves (factories, refits,
//! nested and permutation loops) are driven by the caller; see
//! `web/refits.js`.
//!
//! What is shared, and why it gives PATworks' numbers:
//!
//! - Candidates whose preprocessing begins with the same row-wise steps
//!   (SNV, derivatives, selectors: [`Step::is_rowwise`]) apply them once.
//!   Those steps learn nothing from other rows, so applying them to all rows
//!   before splitting is what fitting them inside every fold gives. The
//!   prefixes are kept on a stack, so `[SNV, SavGol(w)]` for several windows
//!   computes SNV once.
//! - Candidates with the same preprocessing and model that differ only in the
//!   component count share one fit per fold with the largest count: PLS and
//!   PCR components are nested (as `plsPathSearch` uses), so the model with
//!   `a` components is the first `a` of the larger one. For PLS this is the
//!   same arithmetic; for PCR the leading singular triplets may take a
//!   different route and agree to round-off (see [`crate::pcr`]).
//! - [`PreparedCv`] keeps each fold's preprocessed training and held-out
//!   rows, so further models (or, in a permutation test, further shuffles of
//!   the response) refit only the model. No ported preprocessing step reads
//!   the response, so this is exact.
//!
//! Everything that learns from the data (MSC, scaling, centring, the model)
//! is still fitted on each fold's training rows alone.

use crate::cv::{check_folds, in_fold, CvModel};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::metrics;
use crate::permutation::sorted_order;
use crate::pipeline::{remap_row, Preprocessing};
use crate::preprocess::Step;

/// Largest grid `gridSearch` accepts (`patworks:modelSelection:GridTooLarge`;
/// PATworks has no limit).
pub const MAX_CANDIDATES: usize = 1000;

/// Folds' preprocessed rows are kept when they hold at most this many values
/// (2^23, 64 MiB); larger data are preprocessed again for every model.
const FOLD_CACHE_VALUES: usize = 1 << 23;

/// The training and held-out rows of a cross-validation's splits: one
/// 0-based fold id per row (rows in ascending order within each fold), or any
/// list of splits (`patworks.modelSelection.makeSplits`: repeats, hold-outs,
/// time windows; rows in the order the list gives them), where a row is held
/// out never, once or several times.
///
/// A held-out prediction is stored at its *place*: the row for fold ids, the
/// running number of the held-out appearance for a list. `rows[place]` is the
/// row it is of.
#[derive(Clone, Debug, PartialEq)]
pub struct Folds {
    pub train: Vec<Vec<usize>>,
    pub test: Vec<Vec<usize>>,
    /// The fold of each row; `None` for a list of splits.
    ids: Option<Vec<usize>>,
    /// Rows of the data.
    samples: usize,
    /// The row at every place.
    pub rows: Vec<usize>,
}

fn invalid_splits(message: impl Into<String>) -> Error {
    Error::new("patworks:modelSelection:InvalidSplits", message.into())
}

impl Folds {
    pub fn new(fold_ids: &[usize]) -> Result<Self> {
        let n = fold_ids.len();
        if fold_ids.iter().any(|id| *id >= n) {
            return Err(invalid_splits(
                "Fold ids must be smaller than the number of samples.",
            ));
        }
        let count = fold_ids.iter().max().map_or(0, |m| m + 1);
        let test: Vec<Vec<usize>> = (0..count)
            .map(|f| (0..n).filter(|i| fold_ids[*i] == f).collect())
            .collect();
        if count < 2 || test.iter().any(Vec::is_empty) {
            return Err(invalid_splits(
                "At least two folds are required and every fold must hold out a sample.",
            ));
        }
        let train = (0..count)
            .map(|f| (0..n).filter(|i| fold_ids[*i] != f).collect())
            .collect();
        Ok(Self {
            train,
            test,
            ids: Some(fold_ids.to_vec()),
            samples: n,
            rows: (0..n).collect(),
        })
    }

    /// The splits `(train, test)` of a design on `samples` rows
    /// (`validateSplits.m`): at least one, each with distinct training rows
    /// and distinct test rows that do not overlap. One is enough, rows may be
    /// left out, and the order within a list is kept.
    pub fn of_splits(splits: Vec<(Vec<usize>, Vec<usize>)>, samples: usize) -> Result<Self> {
        if splits.is_empty() {
            return Err(invalid_splits("Splits must be a nonempty list."));
        }
        // The split and side that a row was seen in last.
        let mut seen = vec![0usize; samples];
        for (k, (train, test)) in splits.iter().enumerate() {
            for (side, rows) in [train, test].into_iter().enumerate() {
                if rows.iter().any(|i| *i >= samples) {
                    return Err(invalid_splits(
                        "Split indices must be smaller than the number of samples.",
                    ));
                }
                let mark = 2 * k + side + 1;
                for i in rows {
                    if seen[*i] == mark {
                        return Err(invalid_splits(
                            "Each split requires nonempty, distinct training and validation indices.",
                        ));
                    }
                    if side == 1 && seen[*i] == mark - 1 {
                        return Err(invalid_splits(
                            "Training and validation indices must not overlap within a split.",
                        ));
                    }
                    seen[*i] = mark;
                }
                if rows.is_empty() {
                    return Err(invalid_splits(
                        "Each split requires nonempty, distinct training and validation indices.",
                    ));
                }
            }
        }
        let rows = splits.iter().flat_map(|(_, test)| test).copied().collect();
        let (train, test) = splits.into_iter().unzip();
        Ok(Self {
            train,
            test,
            ids: None,
            samples,
            rows,
        })
    }

    /// The splits of folds.
    pub fn count(&self) -> usize {
        self.test.len()
    }

    /// Whether these are folds, given by the id of each row.
    pub fn is_ids(&self) -> bool {
        self.ids.is_some()
    }

    /// The rows of the data.
    pub fn samples(&self) -> usize {
        self.samples
    }

    /// The held-out predictions there are: one per place.
    pub fn places(&self) -> usize {
        self.rows.len()
    }

    /// The places of every fold's held-out rows, in the order of `test`.
    pub fn places_by_fold(&self) -> Vec<Vec<usize>> {
        if self.ids.is_some() {
            return self.test.clone();
        }
        let mut next = 0;
        self.test
            .iter()
            .map(|rows| {
                next += rows.len();
                (next - rows.len()..next).collect()
            })
            .collect()
    }

    /// Refuse a component count that some training set of `cols` variables
    /// cannot support, and responses of another length.
    fn check(&self, cols: usize, y_len: usize, components: usize) -> Result<()> {
        if let Some(ids) = &self.ids {
            return check_folds(self.samples, cols, y_len, ids, components).map(|_| ());
        }
        if y_len != self.samples {
            return Err(invalid_splits("Responses must have one value per sample."));
        }
        let smallest = self.train.iter().map(Vec::len).min().unwrap_or(0);
        if components < 1 || components > smallest.min(cols) {
            return Err(Error::new(
                "patworks:regression:TooManyComponents",
                format!(
                    "With these splits the smallest training set has {smallest} samples; \
                     choose at most {} components.",
                    smallest.min(cols)
                ),
            ));
        }
        Ok(())
    }
}

/// A preprocessing chain prepared for cross-validation on given folds: its
/// row-wise prefix applied to all rows, the rest fitted on each fold's
/// training rows (kept when small enough), ready for any model and response.
#[derive(Clone, Debug)]
pub struct PreparedCv {
    x: Mat,
    axis: Option<Vec<f64>>,
    rest: Preprocessing,
    folds: Folds,
    places: Vec<Vec<usize>>,
    cached: Option<Vec<(Mat, Mat)>>,
}

impl PreparedCv {
    pub fn new(
        x: &Mat,
        axis: Option<&[f64]>,
        preprocessing: &Preprocessing,
        fold_ids: &[usize],
    ) -> Result<Self> {
        if fold_ids.len() != x.rows {
            return Err(invalid_splits(
                "Fold ids and responses must have one value per sample.",
            ));
        }
        Self::on(x, axis, preprocessing, Folds::new(fold_ids)?)
    }

    /// `new` on any splits of the rows of `x`.
    pub fn on(
        x: &Mat,
        axis: Option<&[f64]>,
        preprocessing: &Preprocessing,
        folds: Folds,
    ) -> Result<Self> {
        if folds.samples() != x.rows {
            return Err(invalid_splits("The splits are of another number of rows."));
        }
        let split = preprocessing.rowwise_prefix();
        let prefix = Preprocessing::new(preprocessing.steps[..split].to_vec());
        let (fit, prefixed) = prefix.fit_transform(x, axis)?;
        let rest = Preprocessing::new(preprocessing.steps[split..].to_vec());
        Self::prefixed(prefixed, fit.axis, rest, folds)
    }

    fn prefixed(x: Mat, axis: Option<Vec<f64>>, rest: Preprocessing, folds: Folds) -> Result<Self> {
        let places = folds.places_by_fold();
        let mut prepared = Self {
            x,
            axis,
            rest,
            folds,
            places,
            cached: None,
        };
        let sizes = |lists: &[Vec<usize>]| lists.iter().map(Vec::len).sum::<usize>();
        let rows = sizes(&prepared.folds.train) + sizes(&prepared.folds.test);
        let values = rows * prepared.x.cols;
        if !prepared.rest.steps.is_empty() && values <= FOLD_CACHE_VALUES {
            let folds = (0..prepared.folds.count())
                .map(|f| prepared.prepare(f))
                .collect::<Result<_>>()?;
            prepared.cached = Some(folds);
        }
        Ok(prepared)
    }

    /// Fold `f`'s training and held-out rows as the model sees them.
    fn prepare(&self, f: usize) -> Result<(Mat, Mat)> {
        let (train, test) = (&self.folds.train[f], &self.folds.test[f]);
        let train_rows = self.x.select_rows(train);
        let test_rows = self.x.select_rows(test);
        if self.rest.steps.is_empty() {
            return Ok((train_rows, test_rows));
        }
        let (fit, train_out) = self
            .rest
            .fit_transform(&train_rows, self.axis.as_deref())
            .map_err(|e| remap_row(e, train))?;
        let test_out = fit.transform(&test_rows).map_err(|e| remap_row(e, test))?;
        Ok((train_out, test_out))
    }

    pub fn folds(&self) -> &Folds {
        &self.folds
    }

    /// Held-out predictions of `model` with 1..`components` components (one
    /// row each, by place; one row for MLR), every fold fitted on its
    /// training rows of `y`.
    pub fn run(&self, y: &[f64], model: &CvModel, components: usize) -> Result<Mat> {
        model.check_components(components)?;
        let n = self.folds.places();
        let mut out = Mat::zeros(components, n);
        for f in 0..self.folds.count() {
            let owned;
            let (train, test) = match &self.cached {
                Some(folds) => (&folds[f].0, &folds[f].1),
                None => {
                    owned = self.prepare(f)?;
                    (&owned.0, &owned.1)
                }
            };
            if f == 0 {
                self.folds.check(train.cols, y.len(), components)?;
            }
            let y_train: Vec<f64> = self.folds.train[f].iter().map(|i| y[*i]).collect();
            let predictions = model
                .fit_predict_all(train, &y_train, components, test)
                .map_err(|e| in_fold(e, f))?;
            for a in 0..components {
                for (k, place) in self.places[f].iter().enumerate() {
                    out.data[a * n + place] = predictions.get(a, k);
                }
            }
        }
        Ok(out)
    }
}

/// One grid point: a preprocessing chain and a model with `components`
/// components (1 for MLR).
#[derive(Clone, Debug, PartialEq)]
pub struct Candidate {
    pub preprocessing: Preprocessing,
    pub model: CvModel,
    pub components: usize,
}

/// Candidates with the same preprocessing and model.
#[derive(Clone, Debug)]
struct Unit {
    /// The first candidate with this preprocessing.
    prep: usize,
    model: CvModel,
    members: Vec<usize>,
}

/// Row-wise prefixes applied so far, one output per step, so that a new
/// prefix reuses the longest common beginning.
#[derive(Default)]
struct PrefixStack {
    steps: Vec<Step>,
    outputs: Vec<(Mat, Option<Vec<f64>>)>,
}

impl PrefixStack {
    fn apply(
        &mut self,
        x: &Mat,
        axis: Option<&[f64]>,
        prefix: &[Step],
    ) -> Result<(Mat, Option<Vec<f64>>)> {
        let common = self
            .steps
            .iter()
            .zip(prefix)
            .take_while(|(a, b)| a == b)
            .count();
        self.steps.truncate(common);
        self.outputs.truncate(common);
        for step in &prefix[common..] {
            let (input, input_axis) = match self.outputs.last() {
                Some((m, a)) => (m, a.as_deref()),
                None => (x, axis),
            };
            let (fit, output) =
                Preprocessing::new(vec![step.clone()]).fit_transform(input, input_axis)?;
            self.steps.push(step.clone());
            self.outputs.push((output, fit.axis));
        }
        Ok(match self.outputs.last() {
            Some((m, a)) => (m.clone(), a.clone()),
            None => (x.clone(), axis.map(<[f64]>::to_vec)),
        })
    }
}

/// The cross-validations of a grid, one unit at a time (so that a caller
/// can report progress): held-out predictions of every candidate, or the
/// error that stopped it (`ErrorAction = "record"`).
pub struct GridSearch {
    x: Mat,
    y: Vec<f64>,
    axis: Option<Vec<f64>>,
    folds: Folds,
    candidates: Vec<Candidate>,
    units: Vec<Unit>,
    next: usize,
    outcomes: Vec<Option<Result<Vec<f64>>>>,
    stack: PrefixStack,
    prepared: Option<(usize, Result<PreparedCv>)>,
}

impl GridSearch {
    pub fn new(
        x: Mat,
        y: Vec<f64>,
        axis: Option<Vec<f64>>,
        fold_ids: Vec<usize>,
        candidates: Vec<Candidate>,
    ) -> Result<Self> {
        if y.len() != x.rows || fold_ids.len() != x.rows {
            return Err(Error::new(
                "patworks:modelSelection:ResponseSize",
                "Y and the fold ids must have one row per sample.",
            ));
        }
        Self::on(x, y, axis, Folds::new(&fold_ids)?, candidates)
    }

    /// `new` on any splits of the rows of `x`.
    pub fn on(
        x: Mat,
        y: Vec<f64>,
        axis: Option<Vec<f64>>,
        folds: Folds,
        candidates: Vec<Candidate>,
    ) -> Result<Self> {
        if candidates.is_empty() {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonempty",
                "Candidates must not be empty.",
            ));
        }
        if candidates.len() > MAX_CANDIDATES {
            return Err(Error::new(
                "patworks:modelSelection:GridTooLarge",
                format!(
                    "{} candidates are more than the {MAX_CANDIDATES} a grid search may hold.",
                    candidates.len()
                ),
            ));
        }
        if y.len() != x.rows || folds.samples() != x.rows {
            return Err(Error::new(
                "patworks:modelSelection:ResponseSize",
                "Y and the splits must have one row per sample.",
            ));
        }
        if let Some(a) = &axis {
            if a.len() != x.cols {
                return Err(Error::new(
                    "patworks:preprocessing:InvalidAxis",
                    "The axis must have one value per variable.",
                ));
            }
        }
        // Units: same preprocessing and model, in order of first appearance.
        let mut units: Vec<Unit> = Vec::new();
        for (k, c) in candidates.iter().enumerate() {
            let prep = candidates[..=k]
                .iter()
                .position(|o| o.preprocessing == c.preprocessing)
                .unwrap();
            match units
                .iter_mut()
                .find(|u| u.prep == prep && u.model == c.model)
            {
                Some(unit) => unit.members.push(k),
                None => units.push(Unit {
                    prep,
                    model: c.model,
                    members: vec![k],
                }),
            }
        }
        // Order: by row-wise prefix, then preprocessing, then first member,
        // so that each prefix and each fold preparation is computed once.
        let prefix_of = |k: usize| {
            let steps = &candidates[k].preprocessing.steps;
            &steps[..candidates[k].preprocessing.rowwise_prefix()]
        };
        let first_prefix: Vec<usize> = units
            .iter()
            .map(|u| {
                (0..candidates.len())
                    .find(|k| prefix_of(*k) == prefix_of(u.prep))
                    .unwrap()
            })
            .collect();
        let span = (candidates.len() + 1) as f64;
        let keys: Vec<f64> = (0..units.len())
            .map(|u| {
                (first_prefix[u] as f64 * span + units[u].prep as f64) * span
                    + units[u].members[0] as f64
            })
            .collect();
        let order = sorted_order(&keys);
        let units = order.into_iter().map(|u| units[u].clone()).collect();
        let outcomes = vec![None; candidates.len()];
        Ok(Self {
            x,
            y,
            axis,
            folds,
            candidates,
            units,
            next: 0,
            outcomes,
            stack: PrefixStack::default(),
            prepared: None,
        })
    }

    /// Cross-validations to run (candidates sharing preprocessing and model
    /// count once).
    pub fn num_units(&self) -> usize {
        self.units.len()
    }

    /// Candidates whose outcome is known.
    pub fn num_evaluated(&self) -> usize {
        self.outcomes.iter().filter(|o| o.is_some()).count()
    }

    /// Run the next unit; false once every candidate has an outcome.
    pub fn step(&mut self) -> bool {
        let Some(unit) = self.units.get(self.next).cloned() else {
            return false;
        };
        self.next += 1;
        if self.prepared.as_ref().map(|p| p.0) != Some(unit.prep) {
            let pre = &self.candidates[unit.prep].preprocessing;
            let split = pre.rowwise_prefix();
            let prepared = self
                .stack
                .apply(&self.x, self.axis.as_deref(), &pre.steps[..split])
                .and_then(|(x, axis)| {
                    PreparedCv::prefixed(
                        x,
                        axis,
                        Preprocessing::new(pre.steps[split..].to_vec()),
                        self.folds.clone(),
                    )
                });
            self.prepared = Some((unit.prep, prepared));
        }
        let prepared = match &self.prepared.as_ref().unwrap().1 {
            Ok(p) => p,
            Err(e) => {
                for m in &unit.members {
                    self.outcomes[*m] = Some(Err(e.clone()));
                }
                return true;
            }
        };
        // The largest count first; if a fold cannot support it, each
        // smaller count on its own (a candidate fails only for itself).
        let mut counts: Vec<usize> = Vec::new();
        for m in &unit.members {
            let c = self.candidates[*m].components;
            if !counts.contains(&c) {
                counts.push(c);
            }
        }
        let descending: Vec<f64> = counts.iter().map(|c| -(*c as f64)).collect();
        for count in sorted_order(&descending).into_iter().map(|k| counts[k]) {
            let open: Vec<usize> = unit
                .members
                .iter()
                .copied()
                .filter(|m| self.outcomes[*m].is_none() && self.candidates[*m].components <= count)
                .collect();
            if open.is_empty() {
                continue;
            }
            match prepared.run(&self.y, &unit.model, count) {
                Ok(predictions) => {
                    for m in open {
                        let a = self.candidates[m].components;
                        self.outcomes[m] = Some(Ok(predictions.row(a - 1).to_vec()));
                    }
                }
                Err(e) => {
                    let retry = e.id == "patworks:regression:TooManyComponents";
                    for m in open {
                        if !retry || self.candidates[m].components == count {
                            self.outcomes[m] = Some(Err(e.clone()));
                        }
                    }
                }
            }
        }
        true
    }

    /// Run every remaining unit.
    pub fn run(&mut self) {
        while self.step() {}
    }

    /// Candidate `k`'s held-out predictions (by place), or its error;
    /// `None` until its unit has run.
    pub fn outcome(&self, k: usize) -> Option<&Result<Vec<f64>>> {
        self.outcomes.get(k).and_then(Option::as_ref)
    }
}

// ------------------------------------------------------------------ scoring

/// `Aggregation` of `crossValidate` ("auto" is "pooled" for named metrics).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Aggregation {
    /// One score over all held-out predictions (the classical RMSECV).
    Pooled,
    /// The mean of the fold scores.
    MeanFold,
}

/// A cross-validation's scores (`Score`, `PooledScore`, `MeanScore`,
/// `FoldScores`).
#[derive(Clone, Debug, PartialEq)]
pub struct CvScore {
    pub score: f64,
    pub pooled: f64,
    pub mean: f64,
    pub folds: Vec<f64>,
}

/// `validateWeights` of `runCVFolds.m`.
pub fn check_cv_weights(weights: &[f64], n: usize) -> Result<()> {
    if weights.len() != n
        || weights.iter().any(|w| !w.is_finite() || *w < 0.0)
        || !weights.iter().any(|w| *w > 0.0)
    {
        return Err(Error::new(
            "patworks:modelSelection:InvalidWeights",
            "SampleWeights must be finite nonnegative row weights with positive sum.",
        ));
    }
    if !weights.iter().sum::<f64>().is_finite() {
        return Err(Error::new(
            "patworks:modelSelection:InvalidWeights",
            "SampleWeights must have a finite positive sum.",
        ));
    }
    Ok(())
}

fn evaluate(
    truth: &[f64],
    prediction: &[f64],
    metric: &str,
    weights: Option<&[f64]>,
) -> Result<f64> {
    let t = Mat::new(truth.len(), 1, truth.to_vec())?;
    let p = Mat::new(prediction.len(), 1, prediction.to_vec())?;
    Ok(metrics::evaluate(&t, &p, metric, weights)?.value)
}

/// The `InvalidScore` error of a score that is not finite: for an infinite
/// "rpd" or "rpdsep" PATworks' message naming the zero error, else `message`
/// (`scoreFold` of runCVFolds.m and finalizeCVScore.m).
pub fn invalid_score(metric: &str, value: f64, message: &str) -> Error {
    let ratio = value == f64::INFINITY && metric.to_ascii_lowercase().starts_with("rpd");
    Error::new(
        "patworks:modelSelection:InvalidScore",
        if ratio {
            "RPD is infinite because its denominator is zero (zero error: the predictions match the references exactly; for rpdsep also a constant offset, zero SEP), so it cannot be ranked. Score this model with \"rmse\"."
        } else {
            message
        },
    )
}

/// The score of a cross-validation with a named metric, as `runCVFolds`
/// (`scoreFold`) and `finalizeCVScore` compute it: each fold's metric (NaN
/// for a fold whose weights are all 0, allowed only when pooled), their mean,
/// and the metric of all held-out predictions in fold order, every appearance
/// of a row counting. `predictions` are by place (`Folds`), `y` and `weights`
/// by row. A fold score
/// that is not finite is `InvalidScore` unless it is NaN under pooled
/// aggregation; the pooled score must be finite when it is the score.
pub fn cv_score(
    y: &[f64],
    predictions: &[f64],
    folds: &Folds,
    metric: &str,
    aggregation: Aggregation,
    weights: Option<&[f64]>,
) -> Result<CvScore> {
    let n = folds.samples();
    if y.len() != n || predictions.len() != folds.places() {
        return Err(Error::new(
            "patworks:modelSelection:PredictionSize",
            "Each prediction must have one row per test sample.",
        ));
    }
    metrics::definition(metric)?;
    if let Some(w) = weights {
        check_cv_weights(w, n)?;
    }
    let pick =
        |rows: &[usize], values: &[f64]| -> Vec<f64> { rows.iter().map(|i| values[*i]).collect() };
    let mut fold_scores = Vec::with_capacity(folds.count());
    let places = folds.places_by_fold();
    for (rows, at) in folds.test.iter().zip(&places) {
        let fold_weights = weights.map(|w| pick(rows, w));
        let zero = fold_weights
            .as_ref()
            .is_some_and(|w| !w.iter().any(|v| *v > 0.0));
        if zero && aggregation == Aggregation::MeanFold {
            return Err(Error::new(
                "patworks:modelSelection:InvalidWeights",
                "Every test split needs positive total weight.",
            ));
        }
        let value = if zero {
            f64::NAN
        } else {
            evaluate(
                &pick(rows, y),
                &pick(at, predictions),
                metric,
                fold_weights.as_deref(),
            )?
        };
        if !value.is_finite() && !(aggregation == Aggregation::Pooled && value.is_nan()) {
            return Err(invalid_score(
                metric,
                value,
                "Scoring must return a finite real numeric scalar.",
            ));
        }
        fold_scores.push(value);
    }
    let mean = fold_scores.iter().sum::<f64>() / fold_scores.len() as f64;
    let order: Vec<usize> = folds.test.iter().flatten().copied().collect();
    let pooled = evaluate(
        &pick(&order, y),
        &pick(&places.concat(), predictions),
        metric,
        weights.map(|w| pick(&order, w)).as_deref(),
    )?;
    let score = match aggregation {
        Aggregation::Pooled => {
            if !pooled.is_finite() {
                return Err(invalid_score(
                    metric,
                    pooled,
                    "The pooled scoring rule must produce one finite real scalar.",
                ));
            }
            pooled
        }
        Aggregation::MeanFold => mean,
    };
    Ok(CvScore {
        score,
        pooled,
        mean,
        folds: fold_scores,
    })
}

/// Whether a larger value of `metric` is better (`definition(...).Direction`);
/// a metric with a target value (the slope) cannot rank
/// (`requireRankingDirection`).
pub fn maximizes(metric: &str) -> Result<bool> {
    let definition = metrics::definition(metric)?;
    match definition.direction {
        "maximize" => Ok(true),
        "minimize" => Ok(false),
        _ => Err(Error::new(
            "patworks:modelSelection:MissingDirection",
            format!(
                "Scoring \"{}\" has no better direction (it has a target value), so a search cannot rank by it.",
                definition.name
            ),
        )),
    }
}

/// `gridSearch`'s choice and ranks: `scores` holds each candidate's selection
/// score, NaN for a failed one. The best is the first strictly better than
/// every earlier one (ties keep the earlier candidate); ranks are 1-based,
/// ties broken by position, failed candidates get none. `None` when every
/// candidate failed.
pub fn rank(scores: &[f64], maximize: bool) -> Option<(usize, Vec<Option<usize>>)> {
    let signed = |k: usize| if maximize { -scores[k] } else { scores[k] };
    let passed: Vec<usize> = (0..scores.len()).filter(|k| !scores[*k].is_nan()).collect();
    let best = *passed.first()?;
    let best = passed
        .iter()
        .copied()
        .fold(best, |b, k| if signed(k) < signed(b) { k } else { b });
    let keys: Vec<f64> = passed.iter().map(|k| signed(*k)).collect();
    let mut ranks = vec![None; scores.len()];
    for (r, position) in sorted_order(&keys).into_iter().enumerate() {
        ranks[passed[position]] = Some(r + 1);
    }
    Some((best, ranks))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::Value;
    use crate::pipeline::cross_validate_pipeline;
    use crate::splits::{make_fold_ids, SplitMethod};

    fn spectra(n: usize, p: usize) -> (Mat, Vec<f64>) {
        let mut state = 17u64;
        let mut next = || {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
        };
        let mut data = Vec::with_capacity(n * p);
        let mut y = Vec::with_capacity(n);
        for _ in 0..n {
            let (a, b, scatter) = (next(), next(), 1.0 + 0.3 * next());
            for j in 0..p {
                let t = j as f64 / p as f64;
                let band = a * (-((t - 0.3) / 0.05).powi(2)).exp()
                    + b * (-((t - 0.7) / 0.08).powi(2)).exp();
                data.push(scatter * (1.0 + band) + 0.01 * next());
            }
            y.push(2.0 * a - b);
        }
        (Mat::new(n, p, data).unwrap(), y)
    }

    fn steps(json: &str) -> Preprocessing {
        Preprocessing::from_json(&Value::parse(json).unwrap()).unwrap()
    }

    #[test]
    fn grid_candidates_equal_separate_cross_validations() {
        let (x, y) = spectra(24, 40);
        let folds = make_fold_ids(24, SplitMethod::Venetian { block_size: 1 }, 4).unwrap();
        let chains = [
            r#"[{"step":"SNV"},{"step":"SavGol","Window":7,"PolyOrder":2,"Derivative":1}]"#,
            r#"[{"step":"SNV"},{"step":"SavGol","Window":9,"PolyOrder":2,"Derivative":1},{"step":"MSC"}]"#,
            r#"[{"step":"MSC"},{"step":"MeanCenter"}]"#,
        ];
        let mut candidates = Vec::new();
        for chain in chains {
            for components in [3, 1, 2] {
                candidates.push(Candidate {
                    preprocessing: steps(chain),
                    model: CvModel::Pls { scale: false },
                    components,
                });
            }
        }
        let mut grid = GridSearch::new(
            x.clone(),
            y.clone(),
            None,
            folds.clone(),
            candidates.clone(),
        )
        .unwrap();
        assert_eq!(grid.num_units(), 3);
        grid.run();
        for (k, c) in candidates.iter().enumerate() {
            let direct = cross_validate_pipeline(
                &x,
                &y,
                None,
                &c.preprocessing,
                &folds,
                &c.model,
                c.components,
            )
            .unwrap();
            let expected = direct.out_of_fold_predictions.row(c.components - 1);
            assert_eq!(
                grid.outcome(k).unwrap().as_ref().unwrap().as_slice(),
                expected,
                "candidate {k}"
            );
        }
    }

    #[test]
    fn a_count_the_folds_cannot_support_fails_alone() {
        let (x, y) = spectra(12, 40);
        let folds = make_fold_ids(12, SplitMethod::Contiguous, 3).unwrap();
        let candidates: Vec<Candidate> = [2, 9, 8]
            .iter()
            .map(|&components| Candidate {
                preprocessing: steps(r#"[{"step":"SNV"}]"#),
                model: CvModel::Pls { scale: false },
                components,
            })
            .collect();
        let mut grid = GridSearch::new(x, y, None, folds, candidates).unwrap();
        grid.run();
        assert!(grid.outcome(0).unwrap().is_ok());
        assert_eq!(
            grid.outcome(1).unwrap().as_ref().unwrap_err().id,
            "patworks:regression:TooManyComponents"
        );
        assert!(grid.outcome(2).unwrap().is_ok());
    }

    #[test]
    fn ranks_keep_the_earlier_of_ties_and_skip_failures() {
        let (best, ranks) = rank(&[2.0, f64::NAN, 1.0, 1.0], false).unwrap();
        assert_eq!(best, 2);
        assert_eq!(ranks, vec![Some(3), None, Some(1), Some(2)]);
        let (best, _) = rank(&[0.5, 0.9, 0.9], true).unwrap();
        assert_eq!(best, 1);
        assert!(rank(&[f64::NAN], true).is_none());
        assert_eq!(
            maximizes("slope").unwrap_err().id,
            "patworks:modelSelection:MissingDirection"
        );
    }

    #[test]
    fn an_infinite_rpd_is_refused_with_its_reason() {
        // RPDStagesTest.exactOutOfFoldFitCannotBeRankedByRPD.
        let folds = Folds::new(&[0, 0, 1, 1, 2, 2]).unwrap();
        let y = [10.0, 20.0, 30.0, 40.0, 50.0, 60.0];
        for aggregation in [Aggregation::Pooled, Aggregation::MeanFold] {
            let e = cv_score(&y, &y, &folds, "rpd", aggregation, None).unwrap_err();
            assert_eq!(e.id, "patworks:modelSelection:InvalidScore");
            assert!(e.message.contains("zero error"), "{}", e.message);
        }
        assert_eq!(
            cv_score(&y, &y, &folds, "rmse", Aggregation::Pooled, None)
                .unwrap()
                .score,
            0.0
        );
        assert!(maximizes("RPDCV").unwrap());
    }

    #[test]
    fn mean_fold_refuses_a_fold_without_weight_and_undefined_scores() {
        let folds = Folds::new(&[0, 0, 1, 1, 2]).unwrap();
        let y = [1.0, 2.0, 3.0, 4.0, 5.0];
        let p = [1.1, 2.1, 2.9, 4.2, 5.0];
        let w = [1.0, 1.0, 0.0, 0.0, 1.0];
        let pooled = cv_score(&y, &p, &folds, "rmse", Aggregation::Pooled, Some(&w)).unwrap();
        assert!(pooled.folds[1].is_nan());
        assert_eq!(
            cv_score(&y, &p, &folds, "rmse", Aggregation::MeanFold, Some(&w))
                .unwrap_err()
                .id,
            "patworks:modelSelection:InvalidWeights"
        );
        // R² of one held-out row is NaN: pooled allows it, mean-fold does not.
        assert!(cv_score(&y, &p, &folds, "r2", Aggregation::Pooled, None).is_ok());
        assert_eq!(
            cv_score(&y, &p, &folds, "r2", Aggregation::MeanFold, None)
                .unwrap_err()
                .id,
            "patworks:modelSelection:InvalidScore"
        );
    }
}
