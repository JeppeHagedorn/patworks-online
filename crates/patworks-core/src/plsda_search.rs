//! Cross-validated choice of preprocessing and of the number of PLS-DA
//! components: port of `patworks.modelSelection.plsdaPathSearch` (its
//! `componentPathSearch` and `componentPathTask` for PLS-DA) with fold ids.
//!
//! Every preprocessing candidate is cross-validated with each component
//! count of `components`: per fold the candidate's chain is fitted on the
//! training rows alone (leading row-wise steps once on all rows, which gives
//! the same numbers, as in [`crate::pipeline`]), one PLS-DA model with the
//! largest feasible count is fitted, and the smaller counts are read from
//! its class path (the components are nested). Counts above
//! min(training rows, variables) of any fold fail on their own
//! (`patworks:regression:TooManyComponents`); the others go on.
//!
//! Scores are classification metrics (`balancedAccuracy` by default,
//! `accuracy`, `mcc`), pooled over all held-out rows (default) or the mean
//! of the fold scores, optionally weighted. The best combination has the
//! highest score (the first on ties, in candidate then component order;
//! scores that differ by rounding alone are ties, see [`tied_scores`]);
//! with a score tolerance it is the fewest components whose score is within
//! the tolerance of the best. Failures are recorded per row (ErrorAction
//! "record") or returned at once ("error").
//!
//! Not ported: scoring callbacks, splits other than fold ids (repeated or
//! partial splits), metadata, parallel execution, the refit (the caller
//! fits the chosen pipeline, as `Refit=true` does).

use crate::class_metrics::{
    check_class_count, check_weights, evaluate_classes, sorted_distinct, Labels,
};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::metrics::definition;
use crate::pipeline::{remap_row, Preprocessing};
use crate::pls2::{Algorithm, Pls2Options};
use crate::plsda::{validate_labels, Plsda};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Maximize,
    Minimize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Aggregation {
    /// One score over all held-out predictions (PATworks' default).
    Pooled,
    /// The mean of the fold scores.
    MeanFold,
}

/// Options of `plsdaPathSearch`; defaults as in PATworks.
#[derive(Clone, Debug, PartialEq)]
pub struct PathSearchOptions {
    /// PLSDA `Scale` (default false).
    pub scale: bool,
    /// PLSDA `Algorithm` (default 1).
    pub algorithm: Algorithm,
    /// "balancedAccuracy" (default; "auto" means the same), "accuracy" or
    /// "mcc", any spelling `metrics::definition` accepts.
    pub scoring: String,
    /// None: the metric's own direction (maximize).
    pub direction: Option<Direction>,
    pub aggregation: Aggregation,
    /// Choose the fewest components whose score is within this (absolute)
    /// difference of the best.
    pub score_tolerance: Option<f64>,
    /// One nonnegative weight per row, used in scoring.
    pub sample_weights: Option<Vec<f64>>,
    /// ErrorAction "record" (true, default) or "error" (false).
    pub record_errors: bool,
}

impl Default for PathSearchOptions {
    fn default() -> Self {
        Self {
            scale: false,
            algorithm: Algorithm::Ikpls1,
            scoring: "balancedAccuracy".into(),
            direction: None,
            aggregation: Aggregation::Pooled,
            score_tolerance: None,
            sample_weights: None,
            record_errors: true,
        }
    }
}

/// One row of PATworks' `Results` table: a candidate with a component count.
#[derive(Clone, Debug, PartialEq)]
pub struct PathRow {
    /// Preprocessing candidate (0-based).
    pub candidate: usize,
    pub num_components: usize,
    pub passed: bool,
    /// Mean of the fold scores (NaN when a fold has none).
    pub mean_score: f64,
    /// Score of all held-out predictions together.
    pub pooled_score: f64,
    /// The score the search ranks: pooled or mean, per the aggregation.
    pub selection_score: f64,
    /// 1-based rank among the rows that passed (best first).
    pub rank: Option<usize>,
    pub error_id: String,
    pub error_message: String,
    /// One score per fold.
    pub fold_scores: Vec<f64>,
    /// Out-of-fold class of every row (index into the search's `classes`);
    /// empty when the row failed.
    pub predictions: Vec<usize>,
}

/// The result of [`plsda_path_search`].
#[derive(Clone, Debug, PartialEq)]
pub struct PathSearch {
    /// Candidate-major: row `g * components.len() + c`.
    pub rows: Vec<PathRow>,
    /// Sorted distinct labels of all rows.
    pub classes: Labels,
    /// Canonical metric name.
    pub scoring: &'static str,
    pub direction: Direction,
    pub aggregation: Aggregation,
    pub score_tolerance: Option<f64>,
    pub num_folds: usize,
    /// The chosen row (with a tolerance, the fewest components within it).
    pub best_index: usize,
    pub best_num_components: usize,
    pub best_score: f64,
    /// The row with the best score, tolerance aside.
    pub optimal_index: usize,
    pub optimal_num_components: usize,
    pub optimal_score: f64,
    pub at_upper_component_limit: bool,
    pub optimal_at_upper_component_limit: bool,
}

/// `scores` as they are compared: those that differ by rounding alone (at most
/// 1e-12) get one value. Few values are possible for labels, and a mean of
/// recalls gives one of them with another last digit for each way of adding it
/// up. NaN stays NaN. (PATworks compares to the last digit; `tiedScores` of
/// `web/patworks.js` is the same rule.)
fn tied_scores(scores: &[f64]) -> Vec<f64> {
    let mut tied = scores.to_vec();
    let finite: Vec<usize> = (0..scores.len())
        .filter(|&k| scores[k].is_finite())
        .collect();
    let keys: Vec<f64> = finite.iter().map(|&k| scores[k]).collect();
    let order: Vec<usize> = crate::sort::order_by_f64_keys(&keys)
        .into_iter()
        .map(|k| finite[k])
        .collect();
    for pair in order.windows(2) {
        if scores[pair[1]] - scores[pair[0]] <= 1e-12 {
            tied[pair[1]] = tied[pair[0]];
        }
    }
    tied
}

fn improved(candidate: f64, best: Option<f64>, direction: Direction) -> bool {
    match best {
        None => true,
        Some(b) => match direction {
            Direction::Minimize => candidate < b,
            Direction::Maximize => candidate > b,
        },
    }
}

/// Fold ids: one per row, folds 0..K with K >= 2, none empty.
fn check_fold_ids(fold_ids: &[usize], n: usize) -> Result<usize> {
    let invalid = |m: &str| {
        Err(Error::new(
            "patworks:modelSelection:InvalidSplits",
            m.to_string(),
        ))
    };
    if fold_ids.len() != n {
        return invalid("Fold ids must have one value per sample.");
    }
    if fold_ids.iter().any(|id| *id >= n) {
        return invalid("Fold ids must be smaller than the number of samples.");
    }
    let num_folds = fold_ids.iter().max().map_or(0, |m| m + 1);
    let mut sizes = vec![0usize; num_folds];
    for id in fold_ids {
        sizes[*id] += 1;
    }
    if num_folds < 2 || sizes.contains(&0) {
        return invalid("At least two folds are required and every fold must hold out a sample.");
    }
    Ok(num_folds)
}

/// Port of `patworks.modelSelection.plsdaPathSearch(FACTORY, CANDIDATES,
/// COMPONENTS, X, Y, FoldIDs=...)`: `candidates` are the preprocessing
/// chains (an empty chain is no preprocessing), `axis` the variables' axis
/// for steps that need one, `fold_ids` the 0-based fold of every row.
pub fn plsda_path_search(
    x: &Mat,
    axis: Option<&[f64]>,
    labels: &Labels,
    candidates: &[Preprocessing],
    components: &[usize],
    fold_ids: &[usize],
    options: &PathSearchOptions,
) -> Result<PathSearch> {
    let n = x.rows;
    validate_labels(labels, n, "patworks:modelSelection:InvalidLabels")?;
    if components.is_empty() || candidates.is_empty() {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Supply at least one preprocessing candidate and one component count.",
        ));
    }
    if components.contains(&0) {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "Component counts must be positive.",
        ));
    }
    if (0..components.len()).any(|c| components[..c].contains(&components[c])) {
        return Err(Error::new(
            "patworks:modelSelection:DuplicateComponents",
            "Component counts must be distinct.",
        ));
    }
    if let Some(t) = options.score_tolerance {
        if !(t.is_finite() && t >= 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonnegative",
                "ScoreTolerance must be one finite nonnegative number.",
            ));
        }
    }
    let num_folds = check_fold_ids(fold_ids, n)?;
    let weights = match &options.sample_weights {
        Some(w) => Some(check_weights(Some(w), n)?.0),
        None => None,
    };
    let scoring = if options.scoring.eq_ignore_ascii_case("auto") {
        "balancedAccuracy"
    } else {
        options.scoring.as_str()
    };
    let metric = definition(scoring)?;
    if metric.task != "classification" {
        return Err(Error::new(
            "patworks:modelSelection:PathScoring",
            "This path search requires a classification metric.",
        ));
    }
    let direction = options.direction.unwrap_or(Direction::Maximize);
    let classes = labels.unique_sorted();
    check_class_count(classes.len(), "patworks:classification:TooManyClasses")?;
    let folds: Vec<(Vec<usize>, Vec<usize>)> = (0..num_folds)
        .map(|f| {
            let train = (0..n).filter(|&i| fold_ids[i] != f).collect();
            let test = (0..n).filter(|&i| fold_ids[i] == f).collect();
            (train, test)
        })
        .collect();
    let pooled_rows: Vec<usize> = folds.iter().flat_map(|(_, test)| test.clone()).collect();
    let pooled_truth = labels.select(&pooled_rows);
    let pooled_weights: Option<Vec<f64>> = weights
        .as_ref()
        .map(|w| pooled_rows.iter().map(|&i| w[i]).collect());
    let pooled = options.aggregation == Aggregation::Pooled;

    let a = components.len();
    let mut rows: Vec<PathRow> = Vec::with_capacity(candidates.len() * a);
    for (g, candidate) in candidates.iter().enumerate() {
        let task = path_task(
            x,
            axis,
            labels,
            &classes,
            candidate,
            components,
            &folds,
            weights.as_deref(),
            scoring,
            options,
        )?;
        for (c, &count) in components.iter().enumerate() {
            let mut row = PathRow {
                candidate: g,
                num_components: count,
                passed: false,
                mean_score: f64::NAN,
                pooled_score: f64::NAN,
                selection_score: f64::NAN,
                rank: None,
                error_id: task.ids[c].clone(),
                error_message: task.messages[c].clone(),
                fold_scores: task.fold_scores[c].clone(),
                predictions: Vec::new(),
            };
            if task.active[c] {
                let finalize = || -> Result<(f64, f64, f64, Vec<usize>)> {
                    let mean = task.fold_scores[c].iter().sum::<f64>() / num_folds as f64;
                    let predicted: Vec<usize> = pooled_rows
                        .iter()
                        .map(|&i| task.predictions[c][i])
                        .collect();
                    let pooled_score = evaluate_classes(
                        &pooled_truth,
                        &classes.select(&predicted),
                        scoring,
                        pooled_weights.as_deref(),
                        None,
                    )?
                    .value;
                    let score = if pooled { pooled_score } else { mean };
                    if !score.is_finite() {
                        return Err(Error::new(
                            "patworks:modelSelection:InvalidScore",
                            if pooled {
                                "The pooled scoring rule must produce one finite real scalar."
                            } else {
                                "Candidate selection score is nonfinite and cannot be ranked."
                            },
                        ));
                    }
                    Ok((mean, pooled_score, score, task.predictions[c].clone()))
                };
                match finalize() {
                    Ok((mean, pooled_score, score, predictions)) => {
                        row.passed = true;
                        row.mean_score = mean;
                        row.pooled_score = pooled_score;
                        row.selection_score = score;
                        row.predictions = predictions;
                    }
                    Err(e) if options.record_errors => {
                        row.error_id = e.id.to_string();
                        row.error_message = e.message.clone();
                    }
                    Err(e) => return Err(e),
                }
            }
            rows.push(row);
        }
    }

    let scores = tied_scores(&rows.iter().map(|r| r.selection_score).collect::<Vec<_>>());
    // Best overall and, for the tolerance rule, best per component count.
    let mut best: Option<usize> = None;
    let mut best_at_length: Vec<Option<usize>> = vec![None; a];
    for (r, row) in rows.iter().enumerate() {
        if !row.passed {
            continue;
        }
        if improved(scores[r], best.map(|b| scores[b]), direction) {
            best = Some(r);
        }
        let c = r % a;
        if improved(scores[r], best_at_length[c].map(|b| scores[b]), direction) {
            best_at_length[c] = Some(r);
        }
    }
    let Some(optimal) = best else {
        return Err(Error::new(
            "patworks:modelSelection:NoSuccessfulCandidates",
            format!(
                "All {} path candidates failed. First failure [{}]: {}",
                rows.len(),
                rows[0].error_id,
                rows[0].error_message
            ),
        ));
    };
    let passed: Vec<usize> = (0..rows.len()).filter(|&r| rows[r].passed).collect();
    let signed = |r: usize| match direction {
        Direction::Maximize => -scores[r],
        Direction::Minimize => scores[r],
    };
    // Rows in order of score, then position (sortrows of [signed, row]).
    let ranked = sorted_distinct(&passed, |&p, &q| {
        signed(p).total_cmp(&signed(q)).then(p.cmp(&q))
    });
    for (k, &r) in ranked.iter().enumerate() {
        rows[r].rank = Some(k + 1);
    }
    let optimal_score = rows[optimal].selection_score;
    let mut best_index = optimal;
    if let Some(tolerance) = options.score_tolerance {
        let fewest = ranked
            .iter()
            .filter(|&&r| (scores[r] - scores[optimal]).abs() <= tolerance)
            .map(|&r| rows[r].num_components)
            .min()
            .unwrap();
        let length = components.iter().position(|&c| c == fewest).unwrap();
        best_index = best_at_length[length].unwrap();
    }
    let max_components = *components.iter().max().unwrap();
    Ok(PathSearch {
        best_num_components: rows[best_index].num_components,
        best_score: rows[best_index].selection_score,
        optimal_num_components: rows[optimal].num_components,
        optimal_score,
        at_upper_component_limit: rows[best_index].num_components == max_components,
        optimal_at_upper_component_limit: rows[optimal].num_components == max_components,
        best_index,
        optimal_index: optimal,
        rows,
        classes,
        scoring: metric.name,
        direction,
        aggregation: options.aggregation,
        score_tolerance: options.score_tolerance,
        num_folds,
    })
}

/// What one candidate's folds give (`componentPathTask`).
struct Task {
    active: Vec<bool>,
    fold_scores: Vec<Vec<f64>>,
    /// Per component: the out-of-fold class code of every row.
    predictions: Vec<Vec<usize>>,
    ids: Vec<String>,
    messages: Vec<String>,
}

#[allow(clippy::too_many_arguments)]
fn path_task(
    x: &Mat,
    axis: Option<&[f64]>,
    labels: &Labels,
    classes: &Labels,
    candidate: &Preprocessing,
    components: &[usize],
    folds: &[(Vec<usize>, Vec<usize>)],
    weights: Option<&[f64]>,
    scoring: &str,
    options: &PathSearchOptions,
) -> Result<Task> {
    let (a, n, k) = (components.len(), x.rows, folds.len());
    let mut task = Task {
        active: vec![true; a],
        fold_scores: vec![vec![f64::NAN; k]; a],
        predictions: vec![vec![usize::MAX; n]; a],
        ids: vec![String::new(); a],
        messages: vec![String::new(); a],
    };
    // A failure of component `c` (record it, or return it at once).
    let fail = |task: &mut Task, c: usize, e: &Error| -> Result<()> {
        if !options.record_errors {
            return Err(e.clone());
        }
        task.active[c] = false;
        task.ids[c] = e.id.to_string();
        task.messages[c] = e.message.clone();
        Ok(())
    };
    let fail_all = |task: &mut Task, e: &Error| -> Result<()> {
        for c in 0..a {
            if task.active[c] {
                fail(task, c, e)?;
            }
        }
        Ok(())
    };
    // Leading row-wise steps learn nothing from other rows: fitted once.
    let split = candidate.rowwise_prefix();
    let prefix = Preprocessing::new(candidate.steps[..split].to_vec());
    let rest = Preprocessing::new(candidate.steps[split..].to_vec());
    let prefixed = prefix.fit_transform(x, axis);
    let pooled = options.aggregation == Aggregation::Pooled;
    let pls = |count| Pls2Options {
        num_components: count,
        scale: options.scale,
        algorithm: options.algorithm,
    };
    for (fold, (train, test)) in folds.iter().enumerate() {
        if !task.active.iter().any(|v| *v) {
            break;
        }
        let prepared = prefixed
            .as_ref()
            .map_err(Clone::clone)
            .and_then(|(fit, xp)| {
                let (train_rows, test_rows) = (xp.select_rows(train), xp.select_rows(test));
                if rest.steps.is_empty() {
                    return Ok((train_rows, test_rows));
                }
                let (fold_fit, train_out) = rest
                    .fit_transform(&train_rows, fit.axis.as_deref())
                    .map_err(|e| remap_row(e, train))?;
                let test_out = fold_fit
                    .transform(&test_rows)
                    .map_err(|e| remap_row(e, test))?;
                Ok((train_out, test_out))
            });
        let (train_x, test_x) = match prepared {
            Ok(p) => p,
            Err(e) => {
                fail_all(&mut task, &e)?;
                break;
            }
        };
        let limit = train_x.rows.min(train_x.cols);
        // PATworks' message, with the bound of these folds (as the
        // regression cross-validation names it).
        let smallest = n - folds.iter().map(|(_, t)| t.len()).max().unwrap_or(0);
        let too_many = Error::new(
            "patworks:regression:TooManyComponents",
            format!(
                "NumComponents must not exceed min(samples,features) in every training split: with these folds the smallest training set has {smallest} samples and the data reaching PLS-DA {} variables; choose at most {} components.",
                train_x.cols,
                smallest.min(train_x.cols)
            ),
        );
        for (c, &count) in components.iter().enumerate() {
            if task.active[c] && count > limit {
                fail(&mut task, c, &too_many)?;
            }
        }
        let requested: Vec<usize> = (0..a).filter(|&c| task.active[c]).collect();
        let Some(max_count) = requested.iter().map(|&c| components[c]).max() else {
            break;
        };
        let fitted = Plsda::fit(&train_x, &labels.select(train), &pls(max_count))
            .and_then(|model| Ok((model.predict_index_path(&test_x)?, model)));
        let (path, model) = match fitted {
            Ok(p) => p,
            Err(e) => {
                fail_all(&mut task, &e)?;
                break;
            }
        };
        // The fold model's classes (those of its training rows) as codes of
        // all classes.
        let global: Vec<usize> = model
            .classes
            .positions_in(classes)
            .into_iter()
            .map(|p| p.unwrap())
            .collect();
        let fold_weights: Option<Vec<f64>> = weights.map(|w| test.iter().map(|&i| w[i]).collect());
        let zero_weight = fold_weights
            .as_ref()
            .is_some_and(|w| !w.iter().any(|v| *v > 0.0));
        if zero_weight && !pooled {
            let e = Error::new(
                "patworks:modelSelection:InvalidWeights",
                "Every test split needs positive total weight.",
            );
            fail_all(&mut task, &e)?;
            break;
        }
        let truth = labels.select(test);
        for c in requested {
            let predicted: Vec<usize> =
                path[components[c] - 1].iter().map(|&p| global[p]).collect();
            if !zero_weight {
                let scored = evaluate_classes(
                    &truth,
                    &classes.select(&predicted),
                    scoring,
                    fold_weights.as_deref(),
                    None,
                )
                .and_then(|e| {
                    if e.value.is_finite() || (pooled && e.value.is_nan()) {
                        Ok(e.value)
                    } else {
                        Err(Error::new(
                            "patworks:modelSelection:InvalidScore",
                            "Scoring must return a finite real numeric scalar.",
                        ))
                    }
                });
                match scored {
                    Ok(v) => task.fold_scores[c][fold] = v,
                    Err(e) => {
                        fail(&mut task, c, &e)?;
                        continue;
                    }
                }
            }
            for (&i, &p) in test.iter().zip(&predicted) {
                task.predictions[c][i] = p;
            }
        }
    }
    Ok(task)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::Value;

    /// PLSDAPathSearchTest's classData: X = [sin(t/3), cos(t/4), sin(t/5),
    /// cos(t/7), sin(t), t/24], t = 1..24, y = 1, 2, 3 repeated.
    fn class_data() -> (Mat, Labels) {
        let mut data = Vec::new();
        for t in 1..=24 {
            let t = t as f64;
            data.extend([
                (t / 3.0).sin(),
                (t / 4.0).cos(),
                (t / 5.0).sin(),
                (t / 7.0).cos(),
                t.sin(),
                t / 24.0,
            ]);
        }
        let y = (0..24).map(|i| (i % 3 + 1) as f64).collect();
        (Mat::new(24, 6, data).unwrap(), Labels::Numeric(y))
    }

    fn folds() -> Vec<usize> {
        (0..24).map(|i| (i / 2) % 3).collect()
    }

    #[test]
    fn rows_match_independent_fits_per_component_count() {
        let (x, y) = class_data();
        let scaler =
            Preprocessing::from_json(&Value::parse(r#"[{"step":"StandardScaler"}]"#).unwrap())
                .unwrap();
        let candidates = [Preprocessing::default(), scaler.clone()];
        let ids = folds();
        let search = plsda_path_search(
            &x,
            None,
            &y,
            &candidates,
            &[1, 2, 3],
            &ids,
            &PathSearchOptions::default(),
        )
        .unwrap();
        assert_eq!(search.rows.len(), 6);
        for row in &search.rows {
            // Refit every fold with exactly this count.
            let mut predicted = vec![0.0; 24];
            for fold in 0..3 {
                let train: Vec<usize> = (0..24).filter(|&i| ids[i] != fold).collect();
                let test: Vec<usize> = (0..24).filter(|&i| ids[i] == fold).collect();
                let (fit, xt) = candidates[row.candidate]
                    .fit_transform(&x.select_rows(&train), None)
                    .unwrap();
                let xs = fit.transform(&x.select_rows(&test)).unwrap();
                let options = Pls2Options {
                    num_components: row.num_components,
                    ..Default::default()
                };
                let model = Plsda::fit(&xt, &y.select(&train), &options).unwrap();
                let Labels::Numeric(p) = model.predict(&xs).unwrap() else {
                    panic!()
                };
                for (k, &i) in test.iter().enumerate() {
                    predicted[i] = p[k];
                }
            }
            let Labels::Numeric(got) = search.classes.select(&row.predictions) else {
                panic!()
            };
            assert_eq!(got, predicted);
            let expected = evaluate_classes(
                &y,
                &Labels::Numeric(predicted),
                "balancedAccuracy",
                None,
                None,
            )
            .unwrap()
            .value;
            assert_eq!(row.selection_score, expected);
        }
        let best = &search.rows[search.best_index];
        assert_eq!(best.rank, Some(1));
    }

    #[test]
    fn infeasible_counts_fail_alone_and_wrong_scoring_is_refused() {
        let (x, y) = class_data();
        let candidates = [Preprocessing::default()];
        let ids = folds();
        let options = PathSearchOptions::default();
        let search =
            plsda_path_search(&x, None, &y, &candidates, &[1, 40, 2], &ids, &options).unwrap();
        let passed: Vec<bool> = search.rows.iter().map(|r| r.passed).collect();
        assert_eq!(passed, [true, false, true]);
        assert_eq!(
            search.rows[1].error_id,
            "patworks:regression:TooManyComponents"
        );
        let rmse = PathSearchOptions {
            scoring: "rmse".into(),
            ..Default::default()
        };
        let e = plsda_path_search(&x, None, &y, &candidates, &[1, 2], &ids, &rmse).unwrap_err();
        assert_eq!(e.id, "patworks:modelSelection:PathScoring");
        let Labels::Numeric(v) = &y else { panic!() };
        let tenths = Labels::Numeric(v.iter().map(|x| x + 0.1).collect());
        let e =
            plsda_path_search(&x, None, &tenths, &candidates, &[1, 2], &ids, &options).unwrap_err();
        assert_eq!(e.id, "patworks:modelSelection:InvalidLabels");
        let e = plsda_path_search(&x, None, &y, &candidates, &[1, 1], &ids, &options).unwrap_err();
        assert_eq!(e.id, "patworks:modelSelection:DuplicateComponents");
        let strict = PathSearchOptions {
            record_errors: false,
            ..Default::default()
        };
        let e = plsda_path_search(&x, None, &y, &candidates, &[1, 40], &ids, &strict).unwrap_err();
        assert_eq!(e.id, "patworks:regression:TooManyComponents");
    }
}
