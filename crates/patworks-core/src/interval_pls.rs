//! Interval PLS: spectral windows, the single-window search, combinations of
//! windows, and the selector that runs them on its own training rows. Ports
//! of `+patworks/+modelSelection/intervalPLSSearch.m`,
//! `multiIntervalPLSSearch.m`, `intervalSteps.m`, their internals
//! `intervalWindows.m`, `precomputeIntervalFolds.m`, `componentPathSearch.m`
//! and `componentPathTask.m`, and of
//! `+patworks/+featureSelection/IntervalPLSSelector.m`, for one response.
//!
//! The search follows PATworks: every preprocessing recipe is fitted once
//! per training fold on the full spectrum, and the window is then cut from
//! the fold's transformed rows (so a derivative sees the neighbouring
//! variables). Per fold and candidate, one PLS1 model with the largest
//! feasible component count is fitted and every smaller count is read from
//! its coefficient path; a count above `min(training rows, window width)`
//! fails for that candidate only. Scores are pooled over all held-out rows
//! (`Aggregation="pooled"`, the default) or averaged over folds
//! (`"mean-fold"`); the first candidate in order with a strictly better
//! score wins (candidates in window order, then recipe, then the given
//! component order).
//!
//! Cost: leading row-wise steps of a recipe (SNV, derivatives, filters)
//! learn nothing from other rows, so they are applied once to all rows, which
//! gives the same numbers as PATworks' per-fold fit; a recipe with steps that
//! learn from the data (MSC, scaling, orthogonal filters) is fitted on every
//! training fold and its transformed fold rows are kept. Each candidate then
//! costs one PLS fit per fold on `training rows x window width`. PATworks'
//! batched PLS1 engines (fold Gram matrices) are not ported: every fold fit is
//! the exact IKPLS fit, which PATworks itself falls back to.
//!
//! The rows held out are folds or any list of splits ([`HeldOut`]); with
//! `SampleWeights` every score is weighted. `Groups` for the split is checked
//! in the JavaScript layer.
//!
//! `Strategy="genetic"` draws from the `mt19937ar` stream of its seed, other
//! subsets than MATLAB's `randperm(stream, n, k)` for the same seed.
//!
//! Several responses are fitted together (PLS2), and every score is the mean of
//! the metric over them, as `evaluate` gives it: [`interval_pls_search_several`],
//! [`multi_interval_pls_search_several`] and [`IntervalPlsSelector::fit_several`].
//!
//! Not ported: callback scoring, parallel execution, `Seed` of the recipes (no
//! recipe here draws random numbers), and PLS options other than `Scale`.
//! Indices (windows, features) are 0-based.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::metrics::{definition, evaluate};
use crate::mt19937::Mt19937;
use crate::pls2::prediction_path;
use crate::pls_algorithms::PlsAlgorithm;
use crate::sampling::random_subset;
use crate::search::Folds;
use crate::supervised_pipeline::{check_groups, one_column, Chain, SplitChain};

// ------------------------------------------------------------------ windows

/// MandatoryFeatures / ExcludedFeatures: 0-based indices or a mask of all p.
#[derive(Clone, Debug, PartialEq, Default)]
pub enum FeatureSpec {
    #[default]
    None,
    Indices(Vec<f64>),
    Mask(Vec<bool>),
}

fn feature_error(message: &str) -> Error {
    Error::new("patworks:modelSelection:IntervalFeatures", message)
}

/// `resolveFeatureMask`: sorted unique indices.
fn resolve_features(spec: &FeatureSpec, p: usize) -> Result<Vec<usize>> {
    match spec {
        FeatureSpec::None => Ok(Vec::new()),
        FeatureSpec::Mask(mask) if mask.len() == p => Ok((0..p).filter(|&j| mask[j]).collect()),
        FeatureSpec::Indices(values)
            if values
                .iter()
                .all(|v| v.is_finite() && *v >= 0.0 && *v < p as f64 && v.fract() == 0.0) =>
        {
            let mut out: Vec<usize> = values.iter().map(|v| *v as usize).collect();
            crate::sort::sort_usize(&mut out);
            out.dedup();
            Ok(out)
        }
        _ => Err(feature_error(
            "Feature specifications must be original indices or full logical masks.",
        )),
    }
}

/// How the windows are cut.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct WindowSpec {
    /// Window width in variables (50 when neither this nor `ranges` is given).
    pub width: Option<usize>,
    /// Start-to-start distance (default: `width`). A float so that a
    /// fractional or non-positive value gets PATworks' `IntervalStep` error.
    pub step: Option<f64>,
    /// `PhysicalIntervals`: inclusive `[low, high]` axis ranges instead of
    /// `width` and `step`; need the axis and its units.
    pub ranges: Vec<[f64; 2]>,
    pub mandatory: FeatureSpec,
    pub excluded: FeatureSpec,
}

/// Resolved windows (`intervalWindows`).
#[derive(Clone, Debug, PartialEq)]
pub struct Windows {
    /// The variables of each window, before mandatory and excluded variables.
    pub windows: Vec<Vec<usize>>,
    pub starts: Vec<usize>,
    /// Width and step in variables; `None` for physical intervals.
    pub width: Option<usize>,
    pub step: Option<usize>,
    pub mandatory: Vec<usize>,
    pub excluded: Vec<usize>,
}

fn physical_error(message: impl Into<String>) -> Error {
    Error::new("patworks:modelSelection:PhysicalIntervals", message)
}

/// Port of `intervalWindows`.
pub fn interval_windows(
    p: usize,
    spec: &WindowSpec,
    axis: Option<&[f64]>,
    units: Option<&str>,
) -> Result<Windows> {
    let (windows, starts, width, step) = if spec.ranges.is_empty() {
        let width = spec.width.unwrap_or(50);
        if width < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Width must be a positive whole number.",
            ));
        }
        let step = spec.step.unwrap_or(width as f64);
        if !(step.is_finite() && step >= 1.0 && step.fract() == 0.0) {
            return Err(Error::new(
                "patworks:modelSelection:IntervalStep",
                "Step must be a positive integer channel count.",
            ));
        }
        let step = step.min(1e15) as usize;
        let starts: Vec<usize> = (0..p).step_by(step).collect();
        let windows = starts
            .iter()
            .map(|&s| (s..p.min(s + width)).collect())
            .collect();
        (windows, starts, Some(width), Some(step))
    } else {
        let valid_units = units.is_some_and(|u| !u.trim().is_empty());
        if spec.width.is_some()
            || spec.step.is_some()
            || spec
                .ranges
                .iter()
                .any(|r| r[0] > r[1] || r.iter().any(|v| !v.is_finite()))
            || axis.is_none()
            || units.is_none()
        {
            return Err(physical_error(
                "Supply [low high] ranges, Metadata.XAxis and XAxisUnits. Omit channel Width and Step.",
            ));
        }
        let axis = axis.unwrap_or_default();
        if axis.len() != p || axis.iter().any(|v| !v.is_finite()) || !valid_units {
            return Err(physical_error(
                "Supply a finite monotone physical axis and one unit name.",
            ));
        }
        let increasing = axis.windows(2).all(|w| w[1] > w[0]);
        let decreasing = axis.windows(2).all(|w| w[1] < w[0]);
        if !(increasing || decreasing) {
            return Err(physical_error(
                "Supply a strictly increasing or decreasing physical axis.",
            ));
        }
        let lowest = axis.iter().copied().fold(f64::INFINITY, f64::min);
        let highest = axis.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let mut windows = Vec::new();
        let mut starts = Vec::new();
        for (j, r) in spec.ranges.iter().enumerate() {
            let window: Vec<usize> = (0..p)
                .filter(|&k| axis[k] >= r[0] && axis[k] <= r[1])
                .collect();
            if window.is_empty() || r[0] < lowest || r[1] > highest {
                return Err(physical_error(format!(
                    "Range {} must lie on the measured axis and contain a channel.",
                    j + 1
                )));
            }
            starts.push(window[0]);
            windows.push(window);
        }
        (windows, starts, None, None)
    };
    let mandatory = resolve_features(&spec.mandatory, p)?;
    let excluded = resolve_features(&spec.excluded, p)?;
    if mandatory.iter().any(|m| excluded.contains(m)) {
        return Err(feature_error(
            "MandatoryFeatures and ExcludedFeatures cannot overlap.",
        ));
    }
    Ok(Windows {
        windows,
        starts,
        width,
        step,
        mandatory,
        excluded,
    })
}

/// `setdiff(union(window, mandatory), excluded)`, sorted.
fn window_features(window: &[usize], mandatory: &[usize], excluded: &[usize]) -> Vec<usize> {
    let mut out: Vec<usize> = window.iter().chain(mandatory).copied().collect();
    crate::sort::sort_usize(&mut out);
    out.dedup();
    out.retain(|j| !excluded.contains(j));
    out
}

/// Port of `intervalSteps`: the variables of every `IndexSelector` step it
/// returns, one list per window. `widths` gives windows of each width (in
/// turn), `steps` one step for all or one per width (default: the width);
/// with `ranges` (physical intervals) `widths` must be empty. Within one
/// width, windows that end up empty or repeat an earlier window are dropped.
pub fn interval_steps(
    p: usize,
    widths: &[usize],
    steps: &[f64],
    spec: &WindowSpec,
    axis: Option<&[f64]>,
    units: Option<&str>,
) -> Result<Vec<Vec<usize>>> {
    if p < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "The number of variables must be positive.",
        ));
    }
    let build = |w: &Windows| -> Vec<Vec<usize>> {
        let mut seen: Vec<Vec<usize>> = Vec::new();
        for window in &w.windows {
            let features = window_features(window, &w.mandatory, &w.excluded);
            if features.is_empty() || seen.contains(&features) {
                continue;
            }
            seen.push(features);
        }
        seen
    };
    if !spec.ranges.is_empty() {
        let w = interval_windows(p, spec, axis, units)?;
        return Ok(build(&w));
    }
    let widths: Vec<usize> = if widths.is_empty() {
        vec![50]
    } else {
        widths.to_vec()
    };
    let strides: Vec<f64> = if steps.is_empty() {
        widths.iter().map(|w| *w as f64).collect()
    } else if steps.len() == 1 {
        vec![steps[0]; widths.len()]
    } else if steps.len() == widths.len() {
        steps.to_vec()
    } else {
        return Err(Error::new(
            "patworks:modelSelection:IntervalStepMismatch",
            "Step must be empty, scalar, or match the length of Width.",
        ));
    };
    let mut out = Vec::new();
    for (width, stride) in widths.iter().zip(&strides) {
        let mut one = spec.clone();
        one.width = Some(*width);
        one.step = Some(*stride);
        out.extend(build(&interval_windows(p, &one, axis, units)?));
    }
    Ok(out)
}

// ------------------------------------------------------------------ options

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Aggregation {
    Pooled,
    MeanFold,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Minimize,
    Maximize,
}

impl Direction {
    pub fn name(self) -> &'static str {
        match self {
            Direction::Minimize => "minimize",
            Direction::Maximize => "maximize",
        }
    }

    fn better(self, a: f64, b: f64) -> bool {
        match self {
            Direction::Minimize => a < b,
            Direction::Maximize => a > b,
        }
    }
}

/// The options every path search shares (`componentPathSearch`).
#[derive(Clone, Debug, PartialEq)]
pub struct PathOptions {
    /// LV counts to try, in this order (default 1..5); distinct.
    pub components: Vec<usize>,
    /// `ModelOptions.Scale` of the PLS models.
    pub scale: bool,
    /// `ModelOptions.Algorithm`.
    pub algorithm: PlsAlgorithm,
    /// A regression metric name ("rmse" by default; "auto" is "rmse").
    pub scoring: String,
    /// `None` for "auto": the metric's own direction.
    pub direction: Option<Direction>,
    pub aggregation: Aggregation,
    /// `ErrorAction="error"`: the first failure is raised instead of recorded.
    pub raise_errors: bool,
    /// `SampleWeights`: one per row of the data, for the scores alone.
    pub weights: Option<Vec<f64>>,
}

impl Default for PathOptions {
    fn default() -> Self {
        PathOptions {
            components: (1..=5).collect(),
            scale: false,
            algorithm: PlsAlgorithm::default(),
            scoring: "rmse".into(),
            direction: None,
            aggregation: Aggregation::Pooled,
            raise_errors: false,
            weights: None,
        }
    }
}

/// The metric's canonical name and the ranking direction (`scoringDirection`).
fn resolve_scoring(options: &PathOptions) -> Result<(&'static str, Direction)> {
    let name = if options.scoring.eq_ignore_ascii_case("auto") {
        "rmse"
    } else {
        options.scoring.as_str()
    };
    let def = definition(name)?;
    if def.task != "regression" {
        return Err(Error::new(
            "patworks:modelSelection:PathScoring",
            "This path search requires a regression metric.",
        ));
    }
    let direction = match options.direction {
        Some(d) => d,
        None => match def.direction {
            "minimize" => Direction::Minimize,
            "maximize" => Direction::Maximize,
            _ => {
                return Err(Error::new(
                    "patworks:modelSelection:MissingDirection",
                    format!(
                        "Scoring \"{}\" has no better direction (it has a target value), so a search cannot rank by it. Give an explicit Direction.",
                        def.name
                    ),
                ))
            }
        },
    };
    Ok((def.name, direction))
}

fn check_components(components: &[usize]) -> Result<()> {
    if components.is_empty() || components.contains(&0) {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "Components must be a nonempty list of positive whole numbers.",
        ));
    }
    let mut sorted = components.to_vec();
    crate::sort::sort_usize(&mut sorted);
    sorted.dedup();
    if sorted.len() != components.len() {
        return Err(Error::new(
            "patworks:modelSelection:DuplicateComponents",
            "Component counts must be distinct.",
        ));
    }
    Ok(())
}

// ------------------------------------------------------------------ folds

/// Most values that the fitted rows of a list of splits may hold at once, over
/// all recipes (128 MiB). Folds have no limit.
const MAX_SPLIT_VALUES: usize = 1 << 24;

/// The rows a search holds out.
#[derive(Clone, Copy, Debug)]
pub enum HeldOut<'a> {
    /// One fold id per row (`FoldIDs`): any numbers, a fold per distinct one.
    /// The best predictions are then in row order.
    FoldIds(&'a [usize]),
    /// Any list of splits (`Splits`). The best predictions are then those of
    /// one split after the other, as `Folds::rows` names their rows.
    Splits(&'a Folds),
}

/// The splits of a search, and whether each row is held out once.
struct Design {
    splits: Vec<Split>,
    by_row: bool,
}

impl HeldOut<'_> {
    fn resolve(self, n: usize) -> Result<Design> {
        let folds = match self {
            HeldOut::FoldIds(ids) => {
                return Ok(Design {
                    splits: splits_from_fold_ids(ids, n)?,
                    by_row: true,
                })
            }
            HeldOut::Splits(folds) => folds,
        };
        if folds.samples() != n {
            return Err(Error::new(
                "patworks:modelSelection:InvalidSplits",
                "The splits are of another number of rows.",
            ));
        }
        Ok(Design {
            splits: folds
                .train
                .iter()
                .zip(&folds.test)
                .map(|(train, test)| Split {
                    train: train.clone(),
                    test: test.clone(),
                })
                .collect(),
            by_row: false,
        })
    }
}

/// One training/test split.
#[derive(Clone, Debug, PartialEq)]
pub struct Split {
    pub train: Vec<usize>,
    pub test: Vec<usize>,
}

/// `resolveSplits` for a fold column: one split per distinct id, in sorted
/// id order, training and test rows ascending.
pub fn splits_from_fold_ids(fold_ids: &[usize], n: usize) -> Result<Vec<Split>> {
    if fold_ids.len() != n {
        return Err(Error::new(
            "patworks:modelSelection:InvalidFolds",
            "Supply one fold identifier per row or an explicit split array.",
        ));
    }
    let mut values = fold_ids.to_vec();
    crate::sort::sort_usize(&mut values);
    values.dedup();
    if values.len() < 2 {
        return Err(Error::new(
            "patworks:modelSelection:InvalidFolds",
            "FoldIDs must identify at least two folds.",
        ));
    }
    Ok(values
        .iter()
        .map(|v| Split {
            train: (0..n).filter(|&i| fold_ids[i] != *v).collect(),
            test: (0..n).filter(|&i| fold_ids[i] == *v).collect(),
        })
        .collect())
}

/// The fold rows of one recipe as the PLS models see them.
enum Source {
    /// The data themselves (no preprocessing).
    Raw,
    /// All rows after row-wise steps (identical in every fold).
    Shared(Mat),
    /// Per fold: transformed training and test rows, or the fold's error.
    PerFold(Vec<std::result::Result<(Mat, Mat), Error>>),
    /// The recipe failed on every fold with this error.
    Failed(Error),
}

/// Rows `rows` and columns `cols` of `m`.
pub(crate) fn gather(m: &Mat, rows: &[usize], cols: &[usize]) -> Mat {
    let mut data = Vec::with_capacity(rows.len() * cols.len());
    let contiguous = cols.windows(2).all(|w| w[1] == w[0] + 1);
    for &i in rows {
        let row = m.row(i);
        if contiguous && !cols.is_empty() {
            data.extend_from_slice(&row[cols[0]..=cols[cols.len() - 1]]);
        } else {
            data.extend(cols.iter().map(|&j| row[j]));
        }
    }
    Mat {
        rows: rows.len(),
        cols: cols.len(),
        data,
    }
}

fn all_columns(m: &Mat, cols: &[usize]) -> Mat {
    let rows: Vec<usize> = (0..m.rows).collect();
    gather(m, &rows, cols)
}

fn width_error() -> Error {
    Error::new(
        "patworks:modelSelection:IntervalPreprocessingWidth",
        "Interval preprocessing must preserve the original variable count.",
    )
}

/// The recipe's output must keep the width (`IntervalWidthGuard`). No
/// ported step reorders variables (selectors keep them sorted), so the
/// guard's axis check has nothing to catch here.
fn check_recipe(cols: usize, p: usize) -> Result<()> {
    if cols != p {
        return Err(width_error());
    }
    Ok(())
}

/// Fit every recipe once per training fold (`precomputeIntervalFolds`), with
/// the fold's responses and, for steps that need them, its rows' `groups`.
/// The rows of every split are kept, so a long list of splits is refused where
/// they would not fit in memory.
#[allow(clippy::too_many_arguments)]
fn prepare_sources(
    x: &Mat,
    y: &Mat,
    axis: Option<&[f64]>,
    groups: Option<&[usize]>,
    recipes: &[Chain],
    design: &Design,
    raise_errors: bool,
) -> Result<Vec<Source>> {
    check_groups(groups, x.rows)?;
    let p = x.cols;
    let splits = &design.splits;
    let listed: usize = splits.iter().map(|s| s.train.len() + s.test.len()).sum();
    let mut values = 0usize;
    let mut sources = Vec::with_capacity(recipes.len());
    for recipe in recipes {
        if recipe.items.is_empty() {
            sources.push(Source::Raw);
            continue;
        }
        let prepared = SplitChain::new(recipe, x, axis).and_then(|s| {
            check_recipe(s.x.cols, p)?;
            Ok(s)
        });
        let split = match prepared {
            Ok(v) => v,
            Err(e) if raise_errors => return Err(e),
            Err(e) => {
                sources.push(Source::Failed(e));
                continue;
            }
        };
        if split.rest.items.is_empty() {
            sources.push(Source::Shared(split.x));
            continue;
        }
        values = values.saturating_add(listed.saturating_mul(p));
        if !design.by_row && values > MAX_SPLIT_VALUES {
            return Err(Error::new(
                "patworks:modelSelection:SplitBudget",
                format!(
                    "The rows of {} splits, fitted for every preprocessing that learns from the training rows, hold {values} values or more; at most {MAX_SPLIT_VALUES} fit. Give fewer splits, recipes or variables.",
                    splits.len()
                ),
            ));
        }
        let mut folds = Vec::with_capacity(splits.len());
        for s in splits {
            let fold = split
                .fit(Some(y), groups, &s.train)
                .and_then(|(fitted, train)| {
                    check_recipe(train.cols, p)?;
                    Ok((train, split.apply(&fitted, groups, &s.test)?))
                });
            if raise_errors {
                if let Err(e) = fold {
                    return Err(e);
                }
            }
            folds.push(fold);
        }
        sources.push(Source::PerFold(folds));
    }
    Ok(sources)
}

// ------------------------------------------------------------------ path search

/// One row of `Results`: a candidate (features and recipe) with one count.
#[derive(Clone, Debug, PartialEq)]
pub struct PathRow {
    /// Candidate index (0-based) in the search's candidate list.
    pub candidate: usize,
    pub components: usize,
    /// Mean of the fold scores (NaN if any fold score is undefined).
    pub mean_score: f64,
    /// Score of all held-out predictions together.
    pub pooled_score: f64,
    /// The score that ranks (pooled or mean-fold).
    pub selection_score: f64,
    /// 1 = best; `None` when failed.
    pub rank: Option<usize>,
    pub passed: bool,
    pub error_id: String,
    pub error_message: String,
}

/// A candidate of a path search.
#[derive(Clone, Debug, PartialEq)]
pub struct Candidate {
    pub features: Vec<usize>,
    pub recipe: usize,
}

/// What `componentPathSearch` returns.
#[derive(Clone, Debug, PartialEq)]
pub struct PathSearch {
    /// Candidate-major, then the components in the given order.
    pub rows: Vec<PathRow>,
    pub best_row: usize,
    pub best_score: f64,
    pub direction: Direction,
    pub scoring: &'static str,
    /// Held-out predictions of the best row, ordered as [`HeldOut`] says; of
    /// several responses row by row.
    pub best_predictions: Vec<f64>,
    /// Fold scores of the best row.
    pub best_fold_scores: Vec<f64>,
}

impl PathSearch {
    pub fn best_candidate(&self) -> usize {
        self.rows[self.best_row].candidate
    }

    pub fn best_components(&self) -> usize {
        self.rows[self.best_row].components
    }
}

/// The metric (its mean over the responses), NaN where it cannot be had;
/// weights it refuses are an error.
fn evaluate_one(
    scoring: &str,
    truth: &Mat,
    prediction: &Mat,
    weights: Option<&[f64]>,
) -> Result<f64> {
    match evaluate(truth, prediction, scoring, weights) {
        Ok(e) => Ok(e.value),
        Err(e) if e.id == "patworks:metrics:InvalidWeights" => Err(e),
        Err(_) => Ok(f64::NAN),
    }
}

struct GroupTask {
    active: Vec<bool>,
    scores: Vec<Vec<f64>>,
    predictions: Vec<Vec<Mat>>,
    ids: Vec<String>,
    messages: Vec<String>,
}

/// `componentPathTask` for one candidate.
#[allow(clippy::too_many_arguments)]
fn path_task(
    x: &Mat,
    y: &Mat,
    source: &Source,
    candidate: &Candidate,
    splits: &[Split],
    options: &PathOptions,
    scoring: &str,
) -> Result<GroupTask> {
    let a = options.components.len();
    let f = splits.len();
    let mut task = GroupTask {
        active: vec![true; a],
        scores: vec![vec![f64::NAN; f]; a],
        predictions: vec![vec![Mat::zeros(0, y.cols); f]; a],
        ids: vec![String::new(); a],
        messages: vec![String::new(); a],
    };
    let fail = |task: &mut GroupTask, k: usize, e: &Error| -> Result<()> {
        if options.raise_errors {
            return Err(e.clone());
        }
        task.active[k] = false;
        task.ids[k] = e.id.to_string();
        task.messages[k] = e.message.clone();
        Ok(())
    };
    let features = &candidate.features;
    for (fold, s) in splits.iter().enumerate() {
        if !task.active.iter().any(|v| *v) {
            break;
        }
        let blocks = match source {
            Source::Raw => Ok((gather(x, &s.train, features), gather(x, &s.test, features))),
            Source::Shared(m) => Ok((gather(m, &s.train, features), gather(m, &s.test, features))),
            Source::PerFold(folds) => match &folds[fold] {
                Ok((train, test)) => {
                    Ok((all_columns(train, features), all_columns(test, features)))
                }
                Err(e) => Err(e.clone()),
            },
            Source::Failed(e) => Err(e.clone()),
        };
        let (train, test) = match blocks {
            Ok(v) => v,
            Err(e) => {
                for k in 0..a {
                    if task.active[k] {
                        fail(&mut task, k, &e)?;
                    }
                }
                break;
            }
        };
        let limit = train.rows.min(train.cols);
        for k in 0..a {
            if task.active[k] && options.components[k] > limit {
                fail(
                    &mut task,
                    k,
                    &Error::new(
                        "patworks:regression:TooManyComponents",
                        "NumComponents must not exceed min(samples,features) in every training split.",
                    ),
                )?;
            }
        }
        let requested: Vec<usize> = (0..a).filter(|&k| task.active[k]).collect();
        if requested.is_empty() {
            break;
        }
        let max_comp = requested
            .iter()
            .map(|&k| options.components[k])
            .max()
            .unwrap_or(1);
        let y_train = y.select_rows(&s.train);
        let mut path = match prediction_path(
            &train,
            &y_train,
            max_comp,
            options.scale,
            options.algorithm,
            &test,
        ) {
            Ok(p) => p,
            Err(e) => {
                for &k in &requested {
                    fail(&mut task, k, &e)?;
                }
                break;
            }
        };
        let truth = y.select_rows(&s.test);
        let allow_undefined = options.aggregation == Aggregation::Pooled;
        let weights: Option<Vec<f64>> = options
            .weights
            .as_ref()
            .map(|w| s.test.iter().map(|&i| w[i]).collect());
        let unweighted = weights
            .as_ref()
            .is_some_and(|w| !w.iter().any(|v| *v > 0.0));
        if unweighted && !allow_undefined {
            let e = Error::new(
                "patworks:modelSelection:InvalidWeights",
                "Every test split needs positive total weight.",
            );
            for &k in &requested {
                fail(&mut task, k, &e)?;
            }
            break;
        }
        for &k in &requested {
            // (The counts are distinct: each entry of the path is taken once.)
            let own = std::mem::replace(&mut path[options.components[k] - 1], Mat::zeros(0, 0));
            let value = if unweighted {
                f64::NAN
            } else {
                match evaluate_one(scoring, &truth, &own, weights.as_deref()) {
                    Ok(v) => v,
                    Err(e) => {
                        fail(&mut task, k, &e)?;
                        continue;
                    }
                }
            };
            if !value.is_finite() && !(allow_undefined && value.is_nan()) {
                fail(
                    &mut task,
                    k,
                    &Error::new(
                        "patworks:modelSelection:InvalidScore",
                        "Scoring must return a finite real numeric scalar.",
                    ),
                )?;
                continue;
            }
            task.scores[k][fold] = value;
            task.predictions[k][fold] = own;
        }
    }
    Ok(task)
}

/// `componentPathSearch` over `candidates` with the fold sources prepared.
fn path_search(
    x: &Mat,
    y: &Mat,
    sources: &[Source],
    candidates: &[Candidate],
    design: &Design,
    options: &PathOptions,
) -> Result<PathSearch> {
    check_components(&options.components)?;
    let splits = &design.splits;
    let (scoring, direction) = resolve_scoring(options)?;
    let (n, q) = (y.rows, y.cols);
    let pooled_rows: Vec<usize> = splits.iter().flat_map(|s| s.test.iter().copied()).collect();
    let pooled_truth = y.select_rows(&pooled_rows);
    let pooled_weights: Option<Vec<f64>> = options
        .weights
        .as_ref()
        .map(|w| pooled_rows.iter().map(|&i| w[i]).collect());
    let mut rows = Vec::with_capacity(candidates.len() * options.components.len());
    let mut best: Option<(usize, f64)> = None;
    let mut best_predictions = Vec::new();
    let mut best_fold_scores = Vec::new();
    for (index, candidate) in candidates.iter().enumerate() {
        let task = path_task(
            x,
            y,
            &sources[candidate.recipe],
            candidate,
            splits,
            options,
            scoring,
        )?;
        for (k, &count) in options.components.iter().enumerate() {
            let mut row = PathRow {
                candidate: index,
                components: count,
                mean_score: f64::NAN,
                pooled_score: f64::NAN,
                selection_score: f64::NAN,
                rank: None,
                passed: false,
                error_id: task.ids[k].clone(),
                error_message: task.messages[k].clone(),
            };
            if task.active[k] {
                let pooled = Mat {
                    rows: pooled_rows.len(),
                    cols: q,
                    data: task.predictions[k]
                        .iter()
                        .flat_map(|p| p.data.iter().copied())
                        .collect(),
                };
                let mean = task.scores[k].iter().sum::<f64>() / splits.len() as f64;
                let evaluated =
                    evaluate_one(scoring, &pooled_truth, &pooled, pooled_weights.as_deref());
                let pooled_score = *evaluated.as_ref().unwrap_or(&f64::NAN);
                let score = match options.aggregation {
                    Aggregation::Pooled => pooled_score,
                    Aggregation::MeanFold => mean,
                };
                if score.is_finite() {
                    row.mean_score = mean;
                    row.pooled_score = pooled_score;
                    row.selection_score = score;
                    row.passed = true;
                    let improved = best.is_none_or(|(_, b)| direction.better(score, b));
                    if improved {
                        best = Some((rows.len(), score));
                        best_predictions = if design.by_row {
                            let mut by_row = vec![f64::NAN; n * q];
                            for (k, i) in pooled_rows.iter().enumerate() {
                                by_row[i * q..(i + 1) * q].copy_from_slice(pooled.row(k));
                            }
                            by_row
                        } else {
                            pooled.data
                        };
                        best_fold_scores = task.scores[k].clone();
                    }
                } else {
                    let e = if let Err(e) = evaluated {
                        e
                    } else if options.aggregation == Aggregation::Pooled {
                        crate::search::invalid_score(
                            scoring,
                            score,
                            "The pooled scoring rule must produce one finite real scalar.",
                        )
                    } else {
                        Error::new(
                            "patworks:modelSelection:InvalidScore",
                            "Candidate selection score is nonfinite and cannot be ranked.",
                        )
                    };
                    if options.raise_errors {
                        return Err(e);
                    }
                    row.error_id = e.id.to_string();
                    row.error_message = e.message.clone();
                }
            }
            rows.push(row);
        }
    }
    let Some((best_row, best_score)) = best else {
        let first = &rows[0];
        return Err(Error::new(
            "patworks:modelSelection:NoSuccessfulCandidates",
            format!(
                "All {} path candidates failed. First failure [{}]: {}",
                rows.len(),
                first.error_id,
                first.error_message
            ),
        ));
    };
    let mut ranked: Vec<usize> = (0..rows.len()).filter(|&r| rows[r].passed).collect();
    let signed: Vec<f64> = rows
        .iter()
        .map(|r| match direction {
            Direction::Minimize => r.selection_score,
            Direction::Maximize => -r.selection_score,
        })
        .collect();
    crate::sort::sort_by_f64_keys(&mut ranked, &signed);
    for (place, r) in ranked.into_iter().enumerate() {
        rows[r].rank = Some(place + 1);
    }
    Ok(PathSearch {
        rows,
        best_row,
        best_score,
        direction,
        scoring,
        best_predictions,
        best_fold_scores,
    })
}

fn check_data(x: &Mat, y: &Mat, weights: Option<&[f64]>) -> Result<()> {
    if y.rows != x.rows {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            format!(
                "Responses must have one value per sample: {} rows, {} responses.",
                x.rows, y.rows
            ),
        ));
    }
    if !x.is_finite() || !y.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra and responses must be finite (no NaN or Inf).",
        ));
    }
    if let Some(w) = weights {
        // (Weights of 0 on all that is held out fail each candidate.)
        if w.len() != x.rows || w.iter().any(|v| !v.is_finite() || *v < 0.0) {
            return Err(Error::new(
                "patworks:modelSelection:InvalidWeights",
                "SampleWeights must hold one finite nonnegative number per row.",
            ));
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ intervalPLSSearch

/// What `intervalPLSSearch` returns (without the refitted estimator: the
/// JavaScript layer refits the chosen pipeline with its usual `fit`).
#[derive(Clone, Debug, PartialEq)]
pub struct IntervalSearch {
    /// The variables of every window (after mandatory and excluded ones);
    /// an empty window takes no part.
    pub intervals: Vec<Vec<usize>>,
    pub starts: Vec<usize>,
    pub width: Option<usize>,
    pub step: Option<usize>,
    /// The candidates (window index, recipe index) in search order.
    pub candidates: Vec<(usize, usize)>,
    pub path: PathSearch,
    pub best_interval: usize,
    pub best_recipe: usize,
    pub best_components: usize,
    pub best_score: f64,
    /// The chosen window's variables and the same as a mask.
    pub selected: Vec<usize>,
    pub support: Vec<bool>,
}

/// Port of `intervalPLSSearch` on the folds or splits `held`: `recipes` are the
/// preprocessing candidates (an empty chain for none), fitted per training
/// fold on the full spectrum before the window is cut; a step that learns
/// from the responses sees the training rows' `y`, a step of row groups the
/// fold's part of `groups`. `axis` and `units` serve recipes that need an
/// axis and physical intervals.
#[allow(clippy::too_many_arguments)]
pub fn interval_pls_search(
    x: &Mat,
    y: &[f64],
    axis: Option<&[f64]>,
    units: Option<&str>,
    spec: &WindowSpec,
    recipes: &[Chain],
    groups: Option<&[usize]>,
    held: HeldOut,
    options: &PathOptions,
) -> Result<IntervalSearch> {
    let y = &one_column(y);
    interval_pls_search_several(x, y, axis, units, spec, recipes, groups, held, options)
}

/// [`interval_pls_search`] of the n x q responses `y`, fitted together.
#[allow(clippy::too_many_arguments)]
pub fn interval_pls_search_several(
    x: &Mat,
    y: &Mat,
    axis: Option<&[f64]>,
    units: Option<&str>,
    spec: &WindowSpec,
    recipes: &[Chain],
    groups: Option<&[usize]>,
    held: HeldOut,
    options: &PathOptions,
) -> Result<IntervalSearch> {
    check_data(x, y, options.weights.as_deref())?;
    check_components(&options.components)?;
    let p = x.cols;
    let w = interval_windows(p, spec, axis, units)?;
    let intervals: Vec<Vec<usize>> = w
        .windows
        .iter()
        .map(|win| window_features(win, &w.mandatory, &w.excluded))
        .collect();
    let active: Vec<usize> = (0..intervals.len())
        .filter(|&k| !intervals[k].is_empty())
        .collect();
    if active.is_empty() {
        return Err(feature_error(
            "At least one interval must retain a variable.",
        ));
    }
    let recipes = default_recipes(recipes);
    let mut pairs = Vec::new();
    let mut candidates = Vec::new();
    for &k in &active {
        for r in 0..recipes.len() {
            pairs.push((k, r));
            candidates.push(Candidate {
                features: intervals[k].clone(),
                recipe: r,
            });
        }
    }
    let design = held.resolve(x.rows)?;
    resolve_scoring(options)?;
    let sources = prepare_sources(x, y, axis, groups, &recipes, &design, options.raise_errors)?;
    let path = path_search(x, y, &sources, &candidates, &design, options)?;
    let (best_interval, best_recipe) = pairs[path.best_candidate()];
    let selected = intervals[best_interval].clone();
    let mut support = vec![false; p];
    for &j in &selected {
        support[j] = true;
    }
    Ok(IntervalSearch {
        best_components: path.best_components(),
        best_score: path.best_score,
        intervals,
        starts: w.starts,
        width: w.width,
        step: w.step,
        candidates: pairs,
        path,
        best_interval,
        best_recipe,
        selected,
        support,
    })
}

fn default_recipes(recipes: &[Chain]) -> Vec<Chain> {
    if recipes.is_empty() {
        vec![Chain::default()]
    } else {
        recipes.to_vec()
    }
}

// ------------------------------------------------------------------ multiIntervalPLSSearch

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Strategy {
    Forward,
    Backward,
    Exhaustive,
    Genetic,
}

impl Strategy {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "forward" => Ok(Strategy::Forward),
            "backward" => Ok(Strategy::Backward),
            "exhaustive" => Ok(Strategy::Exhaustive),
            "genetic" => Ok(Strategy::Genetic),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Strategy must be \"forward\", \"backward\", \"exhaustive\" or \"genetic\"; got \"{text}\"."),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Strategy::Forward => "forward",
            Strategy::Backward => "backward",
            Strategy::Exhaustive => "exhaustive",
            Strategy::Genetic => "genetic",
        }
    }
}

/// The options of `multiIntervalPLSSearch` beyond the windows and the path.
#[derive(Clone, Debug, PartialEq)]
pub struct MultiOptions {
    pub strategy: Strategy,
    pub min_intervals: usize,
    /// Default `min(3, number of nonempty windows)`.
    pub max_intervals: Option<usize>,
    pub max_candidates: usize,
    pub stop_on_no_improvement: bool,
    pub improvement_tolerance: f64,
    pub genetic: GeneticOptions,
}

/// What `Strategy::Genetic` alone reads.
#[derive(Clone, Debug, PartialEq)]
pub struct GeneticOptions {
    /// Combinations per generation, at least 2.
    pub population_size: usize,
    pub num_generations: usize,
    /// Chance to flip each window; default `1 / number of nonempty windows`.
    pub mutation_probability: Option<f64>,
    pub seed: u32,
}

impl Default for GeneticOptions {
    fn default() -> Self {
        GeneticOptions {
            population_size: 12,
            num_generations: 8,
            mutation_probability: None,
            seed: 2300,
        }
    }
}

impl Default for MultiOptions {
    fn default() -> Self {
        MultiOptions {
            strategy: Strategy::Forward,
            min_intervals: 1,
            max_intervals: None,
            max_candidates: 200,
            stop_on_no_improvement: true,
            improvement_tolerance: 1e-12,
            genetic: GeneticOptions::default(),
        }
    }
}

/// One evaluated combination (`SubsetResults`).
#[derive(Clone, Debug, PartialEq)]
pub struct SubsetRecord {
    /// Window indices, ascending.
    pub intervals: Vec<usize>,
    /// `union(mandatory, the windows' variables)`.
    pub features: Vec<usize>,
    pub best_score: f64,
    /// 0 when failed.
    pub best_components: usize,
    pub best_recipe: usize,
    pub passed: bool,
    pub error_id: String,
    pub error_message: String,
    /// Search stage (1-based) that first evaluated it.
    pub stage: usize,
}

/// One row of the combined `Results` table.
#[derive(Clone, Debug, PartialEq)]
pub struct SubsetRow {
    pub subset: usize,
    pub recipe: usize,
    pub stage: usize,
    pub row: PathRow,
}

/// What `multiIntervalPLSSearch` returns (without the refitted estimator).
#[derive(Clone, Debug, PartialEq)]
pub struct MultiIntervalSearch {
    pub intervals: Vec<Vec<usize>>,
    pub starts: Vec<usize>,
    pub width: Option<usize>,
    pub step: Option<usize>,
    pub strategy: Strategy,
    pub min_intervals: usize,
    pub max_intervals: usize,
    pub max_candidates: usize,
    pub records: Vec<SubsetRecord>,
    pub rows: Vec<SubsetRow>,
    pub truncated: bool,
    pub chosen: usize,
    pub selected_intervals: Vec<usize>,
    pub selected: Vec<usize>,
    pub support: Vec<bool>,
    pub best_score: f64,
    pub best_components: usize,
    pub best_recipe: usize,
    pub direction: Direction,
    pub scoring: &'static str,
    /// Held-out predictions (ordered as [`HeldOut`] says) and fold scores of
    /// the chosen combination with its best count (`BestCV`).
    pub best_predictions: Vec<f64>,
    pub best_fold_scores: Vec<f64>,
}

fn count_combinations(n: usize, minimum: usize, maximum: usize) -> f64 {
    let mut total = 0.0;
    for k in minimum..=maximum {
        let mut value = 1.0f64;
        for j in 1..=k {
            value = value * (n as f64 - k as f64 + j as f64) / j as f64;
        }
        total += value.round();
    }
    total
}

/// Ascending `k`-combinations of `items` in `nchoosek` order.
fn combinations(items: &[usize], k: usize) -> Vec<Vec<usize>> {
    let mut out = Vec::new();
    if k > items.len() {
        return out;
    }
    let mut index: Vec<usize> = (0..k).collect();
    loop {
        out.push(index.iter().map(|&i| items[i]).collect());
        let mut i = k;
        loop {
            if i == 0 {
                return out;
            }
            i -= 1;
            if index[i] != i + items.len() - k {
                break;
            }
            if i == 0 {
                return out;
            }
        }
        index[i] += 1;
        for j in i + 1..k {
            index[j] = index[j - 1] + 1;
        }
    }
}

struct MultiState<'a> {
    x: &'a Mat,
    y: &'a Mat,
    sources: &'a [Source],
    design: &'a Design,
    options: &'a PathOptions,
    intervals: &'a [Vec<usize>],
    mandatory: &'a [usize],
    recipes: usize,
    budget: usize,
    min: usize,
    max: usize,
    direction: Direction,
    tolerance: f64,
    records: Vec<SubsetRecord>,
    rows: Vec<SubsetRow>,
    truncated: bool,
}

impl MultiState<'_> {
    /// `evaluateSubsets`: the ids of `candidates`, evaluating new ones.
    fn evaluate(&mut self, candidates: &[Vec<usize>], stage: usize) -> Result<Vec<usize>> {
        let mut ids = Vec::with_capacity(candidates.len());
        let mut fresh = Vec::new();
        for set in candidates {
            if let Some(k) = self.records.iter().position(|r| &r.intervals == set) {
                ids.push(k);
                continue;
            }
            let mut features: Vec<usize> = self.mandatory.to_vec();
            for &w in set {
                features.extend_from_slice(&self.intervals[w]);
            }
            crate::sort::sort_usize(&mut features);
            features.dedup();
            self.records.push(SubsetRecord {
                intervals: set.clone(),
                features,
                best_score: f64::NAN,
                best_components: 0,
                best_recipe: 0,
                passed: false,
                error_id: String::new(),
                error_message: String::new(),
                stage,
            });
            let id = self.records.len() - 1;
            fresh.push(id);
            ids.push(id);
        }
        if fresh.is_empty() {
            return Ok(ids);
        }
        if self.records.len() > self.budget {
            return Err(Error::new(
                "patworks:modelSelection:IntervalBudget",
                "Candidate budget exceeded.",
            ));
        }
        let mut batch = Vec::new();
        let mut mapping = Vec::new();
        for &id in &fresh {
            for r in 0..self.recipes {
                batch.push(Candidate {
                    features: self.records[id].features.clone(),
                    recipe: r,
                });
                mapping.push((id, r));
            }
        }
        match path_search(
            self.x,
            self.y,
            self.sources,
            &batch,
            self.design,
            self.options,
        ) {
            Ok(search) => {
                for row in search.rows {
                    let (subset, recipe) = mapping[row.candidate];
                    self.rows.push(SubsetRow {
                        subset,
                        recipe,
                        stage,
                        row,
                    });
                }
                for &id in &fresh {
                    let mut best: Option<&SubsetRow> = None;
                    for r in self.rows.iter().filter(|r| r.subset == id && r.row.passed) {
                        let better = best.is_none_or(|b| {
                            self.direction
                                .better(r.row.selection_score, b.row.selection_score)
                        });
                        if better {
                            best = Some(r);
                        }
                    }
                    if let Some(b) = best {
                        let (score, count, recipe) =
                            (b.row.selection_score, b.row.components, b.recipe);
                        let record = &mut self.records[id];
                        record.best_score = score;
                        record.best_components = count;
                        record.best_recipe = recipe;
                        record.passed = true;
                    }
                }
            }
            Err(e)
                if !self.options.raise_errors
                    && e.id == "patworks:modelSelection:NoSuccessfulCandidates" =>
            {
                for &id in &fresh {
                    self.records[id].error_id = e.id.to_string();
                    self.records[id].error_message = e.message.clone();
                }
            }
            Err(e) => return Err(e),
        }
        Ok(ids)
    }

    fn is_better(&self, a: f64, b: f64) -> bool {
        match self.direction {
            Direction::Minimize => a < b - self.tolerance,
            Direction::Maximize => a > b + self.tolerance,
        }
    }

    /// `selectBestSubset`.
    fn select(&self, ids: &[usize], enforce_bounds: bool) -> Option<usize> {
        let mut chosen: Option<usize> = None;
        for &id in ids {
            let record = &self.records[id];
            let size = record.intervals.len();
            let out_of_bounds = enforce_bounds && (size < self.min || size > self.max);
            if !record.passed || out_of_bounds {
                continue;
            }
            let Some(c) = chosen else {
                chosen = Some(id);
                continue;
            };
            let best = &self.records[c];
            let tied_smaller = (record.best_score - best.best_score).abs() <= self.tolerance
                && size < best.intervals.len();
            if self.is_better(record.best_score, best.best_score) || tied_smaller {
                chosen = Some(id);
            }
        }
        chosen
    }

    /// `searchGenetic`: a random first generation, then children of the better
    /// half of every combination that passed. MATLAB's `randperm(stream, n, k)`
    /// is [`random_subset`] here, so the draws are others than MATLAB's.
    fn search_genetic(&mut self, usable: &[usize], options: &GeneticOptions) -> Result<()> {
        let n = usable.len();
        let mutation = options.mutation_probability.unwrap_or(1.0 / n as f64);
        if !(0.0..=1.0).contains(&mutation) {
            return Err(Error::new(
                "patworks:modelSelection:IntervalMutation",
                "MutationProbability must lie between zero and one.",
            ));
        }
        let mut stream = Mt19937::matlab(options.seed);
        let population = (options.population_size.min(self.budget) as f64)
            .min(count_combinations(n, self.min, self.max)) as usize;
        let mut candidates: Vec<Vec<usize>> = Vec::new();
        if self.min == 1 {
            let order = random_subset(&mut stream, n, n.min(population));
            candidates.extend(order.into_iter().map(|w| vec![usable[w]]));
        }
        self.fill(
            &mut candidates,
            population,
            &[],
            mutation,
            usable,
            &mut stream,
        );
        self.evaluate(&candidates, 1)?;
        for generation in 2..=options.num_generations {
            if self.records.len() >= self.budget {
                self.truncated = true;
                break;
            }
            let passed: Vec<usize> = (0..self.records.len())
                .filter(|&k| self.records[k].passed)
                .collect();
            if passed.is_empty() {
                break;
            }
            let sign = match self.direction {
                Direction::Minimize => 1.0,
                Direction::Maximize => -1.0,
            };
            let values: Vec<f64> = passed
                .iter()
                .map(|&k| sign * self.records[k].best_score)
                .collect();
            let elite: Vec<usize> = crate::sort::order_by_f64_keys(&values)
                .into_iter()
                .take(passed.len().div_ceil(2))
                .map(|k| passed[k])
                .collect();
            let count = population.min(self.budget - self.records.len());
            let mut candidates = Vec::new();
            self.fill(
                &mut candidates,
                count,
                &elite,
                mutation,
                usable,
                &mut stream,
            );
            if candidates.is_empty() {
                break;
            }
            self.evaluate(&candidates, generation)?;
        }
        Ok(())
    }

    /// `fillPopulation`: draw until there are `count` combinations that are
    /// neither known nor among `candidates`, in at most max(100, 40 `count`)
    /// attempts.
    fn fill(
        &self,
        candidates: &mut Vec<Vec<usize>>,
        count: usize,
        elite: &[usize],
        mutation: f64,
        usable: &[usize],
        stream: &mut Mt19937,
    ) {
        let n = usable.len();
        let mut attempts = 100.max(count.saturating_mul(40));
        while candidates.len() < count && attempts > 0 {
            attempts -= 1;
            let mut selected = if elite.is_empty() {
                let size = self.min - 1 + stream.randi(self.max - self.min + 1);
                random_subset(stream, n, size)
            } else {
                let mut parent = || &self.records[elite[stream.randi(elite.len()) - 1]].intervals;
                let (a, b) = (parent(), parent());
                let crossover: Vec<bool> = (0..n).map(|_| stream.rand() > 0.5).collect();
                let mut mask: Vec<bool> = usable
                    .iter()
                    .zip(crossover)
                    .map(|(w, other)| if other { b } else { a }.contains(w))
                    .collect();
                for kept in &mut mask {
                    *kept ^= stream.rand() < mutation;
                }
                let (mut selected, rest): (Vec<usize>, Vec<usize>) = (0..n).partition(|&w| mask[w]);
                if selected.len() > self.max {
                    selected = random_subset(stream, selected.len(), self.max)
                        .into_iter()
                        .map(|k| selected[k])
                        .collect();
                }
                if selected.len() < self.min {
                    let need = self.min - selected.len();
                    selected.extend(
                        random_subset(stream, rest.len(), need)
                            .into_iter()
                            .map(|k| rest[k]),
                    );
                }
                selected
            };
            crate::sort::sort_usize(&mut selected);
            let set: Vec<usize> = selected.into_iter().map(|w| usable[w]).collect();
            if !candidates.contains(&set) && self.records.iter().all(|r| r.intervals != set) {
                candidates.push(set);
            }
        }
    }
}

/// Port of `multiIntervalPLSSearch` on the folds or splits `held`.
#[allow(clippy::too_many_arguments)]
pub fn multi_interval_pls_search(
    x: &Mat,
    y: &[f64],
    axis: Option<&[f64]>,
    units: Option<&str>,
    spec: &WindowSpec,
    recipes: &[Chain],
    groups: Option<&[usize]>,
    held: HeldOut,
    options: &PathOptions,
    multi: &MultiOptions,
) -> Result<MultiIntervalSearch> {
    let y = &one_column(y);
    multi_interval_pls_search_several(
        x, y, axis, units, spec, recipes, groups, held, options, multi,
    )
}

/// [`multi_interval_pls_search`] of the n x q responses `y`, fitted together.
#[allow(clippy::too_many_arguments)]
pub fn multi_interval_pls_search_several(
    x: &Mat,
    y: &Mat,
    axis: Option<&[f64]>,
    units: Option<&str>,
    spec: &WindowSpec,
    recipes: &[Chain],
    groups: Option<&[usize]>,
    held: HeldOut,
    options: &PathOptions,
    multi: &MultiOptions,
) -> Result<MultiIntervalSearch> {
    check_data(x, y, options.weights.as_deref())?;
    check_components(&options.components)?;
    if !(multi.improvement_tolerance.is_finite() && multi.improvement_tolerance >= 0.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonnegative",
            "ImprovementTolerance must be a finite nonnegative number.",
        ));
    }
    if multi.min_intervals < 1 || multi.max_candidates < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "MinIntervals and MaxCandidates must be positive whole numbers.",
        ));
    }
    if multi.genetic.population_size < 2 || multi.genetic.num_generations < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "PopulationSize must be at least 2 and NumGenerations at least 1.",
        ));
    }
    let p = x.cols;
    let w = interval_windows(p, spec, axis, units)?;
    let intervals: Vec<Vec<usize>> = w
        .windows
        .iter()
        .map(|win| {
            let mut v = win.clone();
            v.retain(|j| !w.excluded.contains(j));
            v
        })
        .collect();
    let usable: Vec<usize> = (0..intervals.len())
        .filter(|&k| !intervals[k].is_empty())
        .collect();
    let n_windows = usable.len();
    // validateSearchBounds
    let maximum = multi.max_intervals.unwrap_or(3.min(n_windows));
    let minimum = multi.min_intervals;
    if maximum < minimum || maximum > n_windows {
        return Err(Error::new(
            "patworks:modelSelection:IntervalCount",
            "Interval bounds must fit the nonempty window count.",
        ));
    }
    let budget = multi.max_candidates;
    let over = match multi.strategy {
        Strategy::Exhaustive => count_combinations(n_windows, minimum, maximum) > budget as f64,
        Strategy::Forward => count_combinations(n_windows, minimum, minimum) > budget as f64,
        Strategy::Backward => {
            1.0 + ((maximum + 1)..=n_windows).map(|v| v as f64).sum::<f64>() > budget as f64
        }
        Strategy::Genetic => false,
    };
    if over {
        return Err(Error::new(
            "patworks:modelSelection:IntervalBudget",
            "Candidate budget cannot cover the required initial search.",
        ));
    }
    let (_, direction) = resolve_scoring(options)?;
    let recipes = default_recipes(recipes);
    let design = held.resolve(x.rows)?;
    let sources = prepare_sources(x, y, axis, groups, &recipes, &design, options.raise_errors)?;
    let mut state = MultiState {
        x,
        y,
        sources: &sources,
        design: &design,
        options,
        intervals: &intervals,
        mandatory: &w.mandatory,
        recipes: recipes.len(),
        budget,
        min: minimum,
        max: maximum,
        direction,
        tolerance: multi.improvement_tolerance,
        records: Vec::new(),
        rows: Vec::new(),
        truncated: false,
    };
    match multi.strategy {
        Strategy::Exhaustive => {
            let mut candidates = Vec::new();
            for k in minimum..=maximum {
                candidates.extend(combinations(&usable, k));
            }
            state.evaluate(&candidates, 1)?;
        }
        Strategy::Forward => {
            let mut current: Vec<usize> = Vec::new();
            let mut previous: Option<usize> = None;
            for k in minimum..=maximum {
                let candidates: Vec<Vec<usize>> = if current.is_empty() {
                    let initial = count_combinations(n_windows, k, k);
                    if state.records.len() as f64 + initial > budget as f64 {
                        state.truncated = true;
                        break;
                    }
                    combinations(&usable, k)
                } else {
                    usable
                        .iter()
                        .filter(|w| !current.contains(w))
                        .map(|&w| {
                            let mut set = current.clone();
                            set.push(w);
                            crate::sort::sort_usize(&mut set);
                            set
                        })
                        .collect()
                };
                if state.records.len() + candidates.len() > budget {
                    state.truncated = true;
                    break;
                }
                let ids = state.evaluate(&candidates, k)?;
                let Some(chosen) = state.select(&ids, false) else {
                    continue;
                };
                if multi.stop_on_no_improvement && k > minimum {
                    if let Some(prev) = previous {
                        if !state.is_better(
                            state.records[chosen].best_score,
                            state.records[prev].best_score,
                        ) {
                            break;
                        }
                    }
                }
                current = state.records[chosen].intervals.clone();
                previous = Some(chosen);
            }
        }
        Strategy::Backward => {
            let ids = state.evaluate(std::slice::from_ref(&usable), 1)?;
            let mut current = usable.clone();
            if state.select(&ids, false).is_some() {
                let mut k = n_windows;
                while k > minimum {
                    k -= 1;
                    let candidates: Vec<Vec<usize>> = (0..current.len())
                        .map(|drop| {
                            current
                                .iter()
                                .enumerate()
                                .filter(|(i, _)| *i != drop)
                                .map(|(_, v)| *v)
                                .collect()
                        })
                        .collect();
                    if state.records.len() + candidates.len() > budget {
                        state.truncated = true;
                        break;
                    }
                    let ids = state.evaluate(&candidates, n_windows - k + 1)?;
                    let Some(chosen) = state.select(&ids, false) else {
                        break;
                    };
                    current = state.records[chosen].intervals.clone();
                }
            }
        }
        Strategy::Genetic => state.search_genetic(&usable, &multi.genetic)?,
    }
    let all: Vec<usize> = (0..state.records.len()).collect();
    let Some(chosen) = state.select(&all, true) else {
        if state.truncated {
            return Err(Error::new(
                "patworks:modelSelection:IntervalBudget",
                "Budget exhausted before a successful permitted subset.",
            ));
        }
        return Err(Error::new(
            "patworks:modelSelection:NoSuccessfulCandidates",
            "No permitted interval subset succeeded.",
        ));
    };
    let record = state.records[chosen].clone();
    // BestCV: the chosen combination with its best count alone.
    let refit_options = PathOptions {
        components: vec![record.best_components],
        ..options.clone()
    };
    let best_cv = path_search(
        x,
        y,
        &sources,
        &[Candidate {
            features: record.features.clone(),
            recipe: record.best_recipe,
        }],
        &design,
        &refit_options,
    )?;
    let mut support = vec![false; p];
    for &j in &record.features {
        support[j] = true;
    }
    let MultiState {
        records,
        rows,
        truncated,
        ..
    } = state;
    Ok(MultiIntervalSearch {
        intervals,
        starts: w.starts,
        width: w.width,
        step: w.step,
        strategy: multi.strategy,
        min_intervals: minimum,
        max_intervals: maximum,
        max_candidates: budget,
        records,
        rows,
        truncated,
        chosen,
        selected_intervals: record.intervals.clone(),
        selected: record.features.clone(),
        support,
        best_score: record.best_score,
        best_components: record.best_components,
        best_recipe: record.best_recipe,
        direction,
        scoring: best_cv.scoring,
        best_predictions: best_cv.best_predictions,
        best_fold_scores: best_cv.best_fold_scores,
    })
}

// ------------------------------------------------------------------ IntervalPLSSelector

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SelectorStrategy {
    Forward,
    Backward,
    Single,
}

impl SelectorStrategy {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "forward" => Ok(SelectorStrategy::Forward),
            "backward" => Ok(SelectorStrategy::Backward),
            "single" => Ok(SelectorStrategy::Single),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!(
                    "Strategy must be \"forward\", \"backward\" or \"single\"; got \"{text}\"."
                ),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            SelectorStrategy::Forward => "forward",
            SelectorStrategy::Backward => "backward",
            SelectorStrategy::Single => "single",
        }
    }
}

/// An unfitted IntervalPLSSelector.
#[derive(Clone, Debug, PartialEq)]
pub struct IntervalPlsSelector {
    pub strategy: SelectorStrategy,
    pub width: usize,
    pub step: Option<usize>,
    pub min_intervals: usize,
    pub max_intervals: Option<usize>,
    /// Sorted, distinct (`unique(Components)`).
    pub components: Vec<usize>,
    pub num_folds: usize,
    pub scale: bool,
    pub algorithm: PlsAlgorithm,
}

impl Default for IntervalPlsSelector {
    fn default() -> Self {
        IntervalPlsSelector {
            strategy: SelectorStrategy::Forward,
            width: 50,
            step: None,
            min_intervals: 1,
            max_intervals: None,
            components: (1..=5).collect(),
            num_folds: 5,
            scale: false,
            algorithm: PlsAlgorithm::default(),
        }
    }
}

/// A fitted IntervalPLSSelector.
#[derive(Clone, Debug, PartialEq)]
pub struct FittedIntervalPls {
    /// Window indices chosen on the fitting rows (0-based).
    pub selected_intervals: Vec<usize>,
    pub best_components: usize,
    pub mask: Vec<bool>,
}

impl IntervalPlsSelector {
    /// The constructor's checks; `components` are sorted and made distinct.
    pub fn new(mut self) -> Result<Self> {
        if self.width < 1 || self.min_intervals < 1 || self.step == Some(0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Width, Step and MinIntervals must be positive whole numbers.",
            ));
        }
        if self.max_intervals == Some(0)
            || self.components.is_empty()
            || self.components.contains(&0)
        {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "MaxIntervals and Components must be positive whole numbers.",
            ));
        }
        if self.num_folds < 2 {
            return Err(Error::new(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "NumFolds must be at least 2.",
            ));
        }
        if self.max_intervals.is_some_and(|m| m < self.min_intervals) {
            return Err(Error::new(
                "patworks:featureSelection:IntervalCount",
                "MaxIntervals must be at least MinIntervals.",
            ));
        }
        crate::sort::sort_usize(&mut self.components);
        self.components.dedup();
        Ok(self)
    }

    /// Run the inner search on `x`, `y` with venetian inner folds.
    pub fn fit(&self, x: &Mat, y: &[f64]) -> Result<FittedIntervalPls> {
        self.fit_several(x, &one_column(y))
    }

    /// [`IntervalPlsSelector::fit`] on the n x q responses `y`, fitted together.
    pub fn fit_several(&self, x: &Mat, y: &Mat) -> Result<FittedIntervalPls> {
        if y.data.is_empty() {
            return Err(Error::new(
                "patworks:featureSelection:MissingResponse",
                "Supply training responses to fit.",
            ));
        }
        let (n, p) = (x.rows, x.cols);
        let folds = self.num_folds.min(n);
        if folds < 2 {
            return Err(Error::new(
                "patworks:featureSelection:TooFewSamples",
                "Interval selection needs at least two rows for its inner folds.",
            ));
        }
        let fold_ids = crate::splits::make_fold_ids(
            n,
            crate::splits::SplitMethod::Venetian { block_size: 1 },
            folds,
        )?;
        let held = HeldOut::FoldIds(&fold_ids);
        let step = self.step.unwrap_or(self.width);
        let spec = WindowSpec {
            width: Some(self.width.min(p)),
            step: Some(step as f64),
            ..WindowSpec::default()
        };
        let options = PathOptions {
            components: self.components.clone(),
            scale: self.scale,
            algorithm: self.algorithm,
            ..PathOptions::default()
        };
        if self.strategy == SelectorStrategy::Single {
            let search =
                interval_pls_search_several(x, y, None, None, &spec, &[], None, held, &options)?;
            return Ok(FittedIntervalPls {
                selected_intervals: vec![search.best_interval],
                best_components: search.best_components,
                mask: search.support,
            });
        }
        let windows = interval_windows(p, &spec, None, None)?;
        let n_windows = windows.windows.iter().filter(|w| !w.is_empty()).count();
        let maximum = self
            .max_intervals
            .unwrap_or(3.min(n_windows))
            .min(n_windows);
        let minimum = self.min_intervals.min(maximum);
        let multi = MultiOptions {
            strategy: if self.strategy == SelectorStrategy::Forward {
                Strategy::Forward
            } else {
                Strategy::Backward
            },
            min_intervals: minimum,
            max_intervals: Some(maximum),
            ..MultiOptions::default()
        };
        let search = multi_interval_pls_search_several(
            x,
            y,
            None,
            None,
            &spec,
            &[],
            None,
            held,
            &options,
            &multi,
        )?;
        Ok(FittedIntervalPls {
            selected_intervals: search.selected_intervals,
            best_components: search.best_components,
            mask: search.support,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_cover_the_spectrum_and_keep_a_short_last_window() {
        let w = interval_windows(
            10,
            &WindowSpec {
                width: Some(4),
                ..Default::default()
            },
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            w.windows,
            vec![vec![0, 1, 2, 3], vec![4, 5, 6, 7], vec![8, 9]]
        );
        let w = interval_windows(
            10,
            &WindowSpec {
                width: Some(4),
                step: Some(3.0),
                ..Default::default()
            },
            None,
            None,
        )
        .unwrap();
        assert_eq!(w.starts, vec![0, 3, 6, 9]);
        assert_eq!(w.windows[3], vec![9]);
        let bad = WindowSpec {
            width: Some(4),
            step: Some(1.5),
            ..Default::default()
        };
        assert_eq!(
            interval_windows(10, &bad, None, None).unwrap_err().id,
            "patworks:modelSelection:IntervalStep"
        );
        let overlap = WindowSpec {
            mandatory: FeatureSpec::Indices(vec![2.0]),
            excluded: FeatureSpec::Indices(vec![2.0]),
            ..Default::default()
        };
        assert_eq!(
            interval_windows(10, &overlap, None, None).unwrap_err().id,
            "patworks:modelSelection:IntervalFeatures"
        );
    }

    #[test]
    fn physical_ranges_on_a_decreasing_axis() {
        // Release013SelectionTest.physicalIntervalsRespectDecreasingCalibrationAxis
        let axis = [1210.0, 1188.0, 1180.0, 1140.0, 1100.0, 1050.0];
        let spec = WindowSpec {
            ranges: vec![[1179.0, 1190.0], [1050.0, 1140.0]],
            ..Default::default()
        };
        let w = interval_windows(6, &spec, Some(&axis), Some("nm")).unwrap();
        assert_eq!(w.windows, vec![vec![1, 2], vec![3, 4, 5]]);
        let with_width = WindowSpec {
            width: Some(2),
            ..spec.clone()
        };
        assert_eq!(
            interval_windows(6, &with_width, Some(&axis), Some("nm"))
                .unwrap_err()
                .id,
            "patworks:modelSelection:PhysicalIntervals"
        );
        assert!(interval_windows(6, &spec, Some(&axis), Some(" ")).is_err());
    }

    #[test]
    fn interval_steps_across_widths() {
        // PipelineScreeningTest.intervalStepsProducesValidIndexSelectorsAcrossWidths
        let steps = interval_steps(
            20,
            &[5, 10],
            &[5.0, 10.0],
            &WindowSpec::default(),
            None,
            None,
        )
        .unwrap();
        assert_eq!(steps.len(), 6);
        let error = interval_steps(
            20,
            &[5, 10],
            &[5.0, 10.0, 2.0],
            &WindowSpec::default(),
            None,
            None,
        )
        .unwrap_err();
        assert_eq!(error.id, "patworks:modelSelection:IntervalStepMismatch");
        // Excluding a whole window drops it; duplicates within a width too.
        let spec = WindowSpec {
            excluded: FeatureSpec::Indices((0..5).map(f64::from).collect()),
            ..Default::default()
        };
        assert_eq!(
            interval_steps(10, &[5], &[], &spec, None, None).unwrap(),
            vec![vec![5, 6, 7, 8, 9]]
        );
    }

    #[test]
    fn combinations_follow_nchoosek_order() {
        assert_eq!(
            combinations(&[0, 2, 5], 2),
            vec![vec![0, 2], vec![0, 5], vec![2, 5]]
        );
        assert_eq!(combinations(&[1, 2], 2), vec![vec![1, 2]]);
        assert_eq!(count_combinations(4, 1, 2), 10.0);
    }
}
