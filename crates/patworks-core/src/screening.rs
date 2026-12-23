//! The evaluation and ranking of `+patworks/+modelSelection/screenPLS.m`
//! (`+internal/runScreen.m`, `evaluateScreeningUnit.m`): many preprocessing
//! pipelines, each followed by PLS with every requested component count,
//! cross-validated on the same folds and ranked by RMSECV and overfit ratio
//! (RMSECV / RMSEC). The plan (which pipelines) is built by the caller
//! (`screeningPlan`, in `web/patworks.js`).
//!
//! Per pipeline, as `evaluateScreeningUnit`: the chain is fitted on all rows
//! (the calibration rows give RMSEC and R2Cal) and on every training fold
//! (held-out predictions give RMSECV and the other CV statistics); a count
//! above min(rows, variables) of the calibration or of any training fold
//! fails for that count only (`TooManyComponents`); the largest feasible
//! count is fitted once and the smaller ones read from its coefficient
//! path. Leading row-wise steps (SNV, derivatives, selectors) are applied
//! once to all rows, and pipelines that share them reuse them; everything
//! from the first step that learns from the data is fitted per fold.
//!
//! [`rank`] is runScreen's choice: the Pareto front on (RMSECV,
//! max(1, ratio)), the sweet spot (RMSECV within the tolerance of the lowest
//! and ratio at most `max_ratio`; the Pareto models within the tolerance if
//! none) and the rank (sweet spot first, then fewest components or lowest
//! RMSECV).
//!
//! [`Screen::classes`] is `screenPLSDA`: the same loop with PLS-DA on the 0/1
//! class indicators, scored by the pooled balanced error rate and ranked by
//! [`rank_classes`]. There are no responses then, so a chain that learns from
//! them is refused before anything is fitted (PATworks hands such a step the
//! labels, and fails on text ones).
//!
//! Rows are held out exactly once (fold ids), so the pooled statistics are
//! over all rows; PATworks' repeated designs are not ported.

use crate::agreement::{moments, Parts};
use crate::class_metrics::Labels;
use crate::cv::CvModel;
use crate::error::{Error, Result};
use crate::layout::State;
use crate::matrix::Mat;
use crate::metrics;
use crate::pipeline::{remap_row, Preprocessing};
use crate::pls2::Pls2Options;
use crate::plsda::{validate_labels, Plsda};
use crate::preprocess::Step;
use crate::search::Folds;
use crate::supervised_pipeline::{no_responses, Chain, ChainItem};

/// The statistics of one pipeline and count.
#[derive(Clone, Debug, PartialEq)]
pub struct ScreenMetrics {
    pub rmsec: f64,
    pub rmsecv: f64,
    pub ratio: f64,
    pub r2_cal: f64,
    pub r2_cv: f64,
    pub bias_cv: f64,
    pub sep_cv: f64,
    pub syx_cv: f64,
    pub slope_cv: f64,
}

/// One component count of a pipeline.
#[derive(Clone, Debug)]
pub struct CountOutcome {
    pub result: std::result::Result<ScreenMetrics, Error>,
    /// Out-of-fold predictions (row order) when the count was fitted.
    pub oof: Option<Vec<f64>>,
    /// RMSE of each fold's held-out rows (NaN for a fold of zero weight).
    pub fold_rmse: Vec<f64>,
}

/// One pipeline.
#[derive(Clone, Debug)]
pub struct PipelineOutcome {
    /// Variables reaching PLS on all rows (None when the chain failed).
    pub num_variables: Option<usize>,
    /// Columns of the input kept on all rows (None when unknown, and after a
    /// step that computes features: PATworks then reports every column when
    /// it happens to return as many as it received).
    pub support: Option<Vec<usize>>,
    /// One per requested count, in the order given.
    pub counts: Vec<CountOutcome>,
}

/// The statistics of one PLS-DA pipeline and count (`scoreLeafClassifiers`).
#[derive(Clone, Debug, PartialEq)]
pub struct ClassMetrics {
    pub error_rate_cal: f64,
    pub error_rate_cv: f64,
    /// 1 - mean recall of the classes, pooled over the held-out rows; NaN when
    /// a class has no weight.
    pub balanced_error_cv: f64,
    pub accuracy_cv: f64,
    pub balanced_accuracy_cv: f64,
    /// RMSE of the 0/1 class indicators, averaged over the classes.
    pub rmsec: f64,
    pub rmsecv: f64,
    pub ratio: f64,
}

/// One component count of a PLS-DA pipeline.
#[derive(Clone, Debug)]
pub struct ClassCountOutcome {
    pub result: std::result::Result<ClassMetrics, Error>,
    /// Out-of-fold classes (row order, positions in [`Screen::class_labels`]).
    pub oof: Option<Vec<usize>>,
    /// Balanced error of each fold over the classes it holds (NaN when none
    /// has weight).
    pub fold_errors: Vec<f64>,
}

/// One pipeline of a PLS-DA screen.
#[derive(Clone, Debug)]
pub struct ClassPipelineOutcome {
    pub num_variables: Option<usize>,
    /// As in [`PipelineOutcome`].
    pub support: Option<Vec<usize>>,
    pub counts: Vec<ClassCountOutcome>,
}

/// Row-wise prefixes applied so far (longest common beginning reused).
#[derive(Default)]
struct Prefixes {
    steps: Vec<Step>,
    outputs: Vec<(Mat, State)>,
}

impl Prefixes {
    fn apply(&mut self, x: &Mat, axis: Option<&[f64]>, prefix: &[Step]) -> Result<(Mat, State)> {
        let common = self
            .steps
            .iter()
            .zip(prefix)
            .take_while(|(a, b)| a == b)
            .count();
        self.steps.truncate(common);
        self.outputs.truncate(common);
        for step in &prefix[common..] {
            let start;
            let (input, state) = match self.outputs.last() {
                Some((m, s)) => (m, s),
                None => {
                    start = State::input(x.cols, axis);
                    (x, &start)
                }
            };
            let (fit, output) = Preprocessing::new(vec![step.clone()])
                .fit_transform(input, state.layout.axis.as_deref())?;
            let state = state.after_steps(&fit);
            self.steps.push(step.clone());
            self.outputs.push((output, state));
        }
        Ok(match self.outputs.last() {
            Some(output) => output.clone(),
            None => (x.clone(), State::input(x.cols, axis)),
        })
    }
}

/// What the models are fitted to.
enum Task {
    Regression {
        y: Vec<f64>,
        model: CvModel,
        outcomes: Vec<PipelineOutcome>,
    },
    Classes {
        labels: Labels,
        classes: Labels,
        /// The class of each row.
        group: Vec<usize>,
        /// n x C, 1 in the column of the row's class.
        indicator: Mat,
        options: Pls2Options,
        outcomes: Vec<ClassPipelineOutcome>,
    },
}

/// A pipeline's chain fitted on all rows and on every training set.
struct Prepared {
    num_variables: usize,
    support: Option<Vec<usize>>,
    cal: Mat,
    /// Training and held-out rows of each fold.
    folds: Vec<(Mat, Mat)>,
    /// Per requested count, whether every fit can have it.
    feasible: Vec<bool>,
    /// The largest feasible count.
    most: Option<usize>,
}

/// The screening of a list of pipelines, one pipeline at a time.
pub struct Screen {
    x: Mat,
    axis: Option<Vec<f64>>,
    folds: Folds,
    pipelines: Vec<Chain>,
    components: Vec<usize>,
    weights: Option<Vec<f64>>,
    groups: Option<Vec<usize>>,
    task: Task,
    next: usize,
    prefixes: Prefixes,
}

fn chain_error(error: Error) -> Error {
    if error.id == "patworks:featureSelection:NoFeaturesSelected" {
        return Error::new(
            "patworks:modelSelection:NoVariablesSelected",
            format!(
                "{} A selector kept no variables in a training set, so the pipeline cannot be fitted. Give the selector TopK, or a Threshold that suits the preprocessing before it.",
                error.message
            ),
        );
    }
    error
}

fn too_many_components() -> Error {
    Error::new(
        "patworks:regression:TooManyComponents",
        "NumComponents exceeds min(samples, features) on calibration or training split.",
    )
}

/// Balanced error rate and mean recall over the classes of `rows`:
/// weighted share of each class assigned right, averaged. With `skip_empty`
/// a class without weight is left out, else it makes the result NaN.
fn mean_recall(
    truth: &[usize],
    predicted: &[usize],
    weights: Option<&[f64]>,
    rows: &[usize],
    num_classes: usize,
    skip_empty: bool,
) -> f64 {
    let mut right = vec![0.0; num_classes];
    let mut total = vec![0.0; num_classes];
    let mut present = vec![false; num_classes];
    for &i in rows {
        let w = weights.map_or(1.0, |w| w[i]);
        present[truth[i]] = true;
        total[truth[i]] += w;
        if predicted[i] == truth[i] {
            right[truth[i]] += w;
        }
    }
    let (mut sum, mut count) = (0.0, 0.0);
    for k in 0..num_classes {
        if present[k] && !(skip_empty && total[k] <= 0.0) {
            sum += right[k] / total[k];
            count += 1.0;
        }
    }
    sum / count
}

/// `sqrt(sum(w e^2) / sum(w))` of each class indicator, averaged.
fn indicator_rmse(predicted: &Mat, indicator: &Mat, weights: Option<&[f64]>) -> f64 {
    let c = indicator.cols;
    let mut sums = vec![0.0; c];
    let mut total = 0.0;
    for i in 0..indicator.rows {
        let w = weights.map_or(1.0, |w| w[i]);
        total += w;
        for (k, s) in sums.iter_mut().enumerate() {
            let e = predicted.get(i, k) - indicator.get(i, k);
            *s += w * e * e;
        }
    }
    sums.iter().map(|s| (s / total).sqrt()).sum::<f64>() / c as f64
}

/// Weighted share of the rows whose class is wrong.
fn error_rate(truth: &[usize], predicted: &[usize], weights: Option<&[f64]>) -> f64 {
    let (mut wrong, mut total) = (0.0, 0.0);
    for (i, (t, p)) in truth.iter().zip(predicted).enumerate() {
        let w = weights.map_or(1.0, |w| w[i]);
        total += w;
        if t != p {
            wrong += w;
        }
    }
    wrong / total
}

impl Screen {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        x: Mat,
        y: Vec<f64>,
        axis: Option<Vec<f64>>,
        fold_ids: &[usize],
        pipelines: Vec<Chain>,
        components: Vec<usize>,
        scale: bool,
        weights: Option<Vec<f64>>,
    ) -> Result<Self> {
        let n = y.len();
        let task = Task::Regression {
            y,
            model: CvModel::Pls { scale },
            outcomes: Vec::new(),
        };
        Self::build(x, n, axis, fold_ids, pipelines, components, weights, task)
    }

    /// `screenPLSDA`: PLS-DA on `labels` with every count of `components`
    /// (`options.num_components` is not read). Every pipeline is checked
    /// first: one that learns from numeric responses, or holds a model fitted
    /// before, stops the whole screen.
    #[allow(clippy::too_many_arguments)]
    pub fn classes(
        x: Mat,
        labels: Labels,
        axis: Option<Vec<f64>>,
        fold_ids: &[usize],
        pipelines: Vec<Chain>,
        components: Vec<usize>,
        options: Pls2Options,
        weights: Option<Vec<f64>>,
    ) -> Result<Self> {
        let n = labels.len();
        validate_labels(
            &labels,
            x.rows,
            "patworks:modelSelection:InvalidClassLabels",
        )?;
        let (classes, group) = labels.classes_and_codes();
        if classes.len() < 2 {
            return Err(Error::new(
                "patworks:modelSelection:TooFewClasses",
                "PLS-DA needs at least two classes.",
            ));
        }
        crate::class_metrics::check_class_count(
            classes.len(),
            "patworks:classification:TooManyClasses",
        )?;
        if let Some(step) = pipelines.iter().find_map(Chain::uses_responses) {
            return Err(no_responses(step));
        }
        let mut indicator = Mat::zeros(n, classes.len());
        for (i, g) in group.iter().enumerate() {
            indicator.row_mut(i)[*g] = 1.0;
        }
        let task = Task::Classes {
            labels,
            classes,
            group,
            indicator,
            options,
            outcomes: Vec::new(),
        };
        Self::build(x, n, axis, fold_ids, pipelines, components, weights, task)
    }

    #[allow(clippy::too_many_arguments)]
    fn build(
        x: Mat,
        num_responses: usize,
        axis: Option<Vec<f64>>,
        fold_ids: &[usize],
        pipelines: Vec<Chain>,
        components: Vec<usize>,
        weights: Option<Vec<f64>>,
        task: Task,
    ) -> Result<Self> {
        if components.is_empty() || components.contains(&0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Component counts must be positive whole numbers.",
            ));
        }
        for (k, c) in components.iter().enumerate() {
            if components[..k].contains(c) {
                return Err(Error::new(
                    "patworks:modelSelection:DuplicateComponents",
                    "Component counts must be distinct.",
                ));
            }
        }
        if pipelines.is_empty() {
            return Err(Error::new(
                "patworks:modelSelection:EmptyPlan",
                "There is no pipeline to screen.",
            ));
        }
        if let Some(step) = pipelines.iter().find_map(Chain::holds_fitted_model) {
            return Err(Error::new(
                "patworks:modelSelection:FittedTemplate",
                format!("Every pipeline step must be unfitted before a screen: {step} holds a model fitted on all its data, so its selection would see the held-out rows."),
            ));
        }
        if num_responses != x.rows || fold_ids.len() != x.rows {
            return Err(Error::new(
                "patworks:modelSelection:ResponseSize",
                "Y and the fold ids must have one row per sample.",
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
        if let Some(w) = &weights {
            // The rules of the metrics; class labels need only the weights'.
            let zeros;
            let values = match &task {
                Task::Regression { y, .. } => y,
                Task::Classes { .. } => {
                    zeros = vec![0.0; x.rows];
                    &zeros
                }
            };
            metrics::regression_scores(values, values, Some(w))
                .map_err(|e| Error::new("patworks:modelSelection:InvalidWeights", e.message.clone()))?;
        }
        let folds = Folds::new(fold_ids)?;
        Ok(Self {
            x,
            axis,
            folds,
            pipelines,
            components,
            weights,
            groups: None,
            task,
            next: 0,
            prefixes: Prefixes::default(),
        })
    }

    /// A group code per row, passed to the pipelines' chains (sliced to each
    /// fold's rows, as PATworks' runScreen slices Metadata): what GroupCenter
    /// reads. Without them a GroupCenter step raises its MissingGroupLabels.
    pub fn with_groups(mut self, groups: Option<Vec<usize>>) -> Result<Self> {
        if let Some(g) = &groups {
            if g.len() != self.x.rows {
                return Err(Error::new(
                    "patworks:preprocessing:SampleIDsSize",
                    format!(
                        "Groups must have one value per sample: {} rows, {} groups.",
                        self.x.rows,
                        g.len()
                    ),
                ));
            }
        }
        self.groups = groups;
        Ok(self)
    }

    pub fn num_pipelines(&self) -> usize {
        self.pipelines.len()
    }

    pub fn num_evaluated(&self) -> usize {
        self.next
    }

    /// Evaluate the next pipeline; false once all are evaluated.
    pub fn step(&mut self) -> bool {
        if self.next >= self.pipelines.len() {
            return false;
        }
        let prepared = self.prepare(self.next).map_err(chain_error);
        match &self.task {
            Task::Regression { .. } => {
                let outcome = match prepared {
                    Ok(p) => self.evaluate(p),
                    Err(e) => PipelineOutcome {
                        num_variables: None,
                        support: None,
                        counts: self.components.iter().map(|_| failed(&e)).collect(),
                    },
                };
                if let Task::Regression { outcomes, .. } = &mut self.task {
                    outcomes.push(outcome);
                }
            }
            Task::Classes { .. } => {
                let outcome = match prepared {
                    Ok(p) => self.evaluate_classes(p),
                    Err(e) => ClassPipelineOutcome {
                        num_variables: None,
                        support: None,
                        counts: self.components.iter().map(|_| failed_class(&e)).collect(),
                    },
                };
                if let Task::Classes { outcomes, .. } = &mut self.task {
                    outcomes.push(outcome);
                }
            }
        }
        self.next += 1;
        true
    }

    /// Pipeline `k` of a regression screen, once evaluated.
    pub fn outcome(&self, k: usize) -> Option<&PipelineOutcome> {
        match &self.task {
            Task::Regression { outcomes, .. } => outcomes.get(k),
            Task::Classes { .. } => None,
        }
    }

    /// Pipeline `k` of a PLS-DA screen, once evaluated.
    pub fn class_outcome(&self, k: usize) -> Option<&ClassPipelineOutcome> {
        match &self.task {
            Task::Classes { outcomes, .. } => outcomes.get(k),
            Task::Regression { .. } => None,
        }
    }

    /// The sorted classes of a PLS-DA screen.
    pub fn class_labels(&self) -> Option<&Labels> {
        match &self.task {
            Task::Classes { classes, .. } => Some(classes),
            Task::Regression { .. } => None,
        }
    }

    /// Fit the chain of pipeline `k` on all rows and on every training set.
    fn prepare(&mut self, k: usize) -> Result<Prepared> {
        let mut rest = self.pipelines[k].clone();
        let mut prefix: Vec<Step> = Vec::new();
        if let Some(ChainItem::Steps(first)) = rest.items.first_mut() {
            let split = first.rowwise_prefix();
            prefix = first.steps[..split].to_vec();
            first.steps.drain(..split);
            if first.steps.is_empty() {
                rest.items.remove(0);
            }
        }
        // The state holds the cuts of the prefix too, so that a later filter's
        // nuisance spectra are cut as in a cross-validation.
        let (xp, state) = self
            .prefixes
            .apply(&self.x, self.axis.as_deref(), &prefix)?;
        let y = match &self.task {
            Task::Regression { y, .. } => Some(y.as_slice()),
            Task::Classes { .. } => None,
        };
        let groups = self.groups.as_deref();
        let pick = |rows: &[usize]| groups.map(|g| rows.iter().map(|&i| g[i]).collect::<Vec<_>>());
        // Calibration (all rows).
        let (cal_fit, cal) = rest.fit_from(&xp, y, groups, state.clone())?;
        // Every training fold.
        let mut folds = Vec::with_capacity(self.folds.count());
        for (train, test) in self.folds.train.iter().zip(&self.folds.test) {
            let y_train: Option<Vec<f64>> = y.map(|y| train.iter().map(|&i| y[i]).collect());
            let (g_train, g_test) = (pick(train), pick(test));
            let (fit, train_x) = rest
                .fit_from(
                    &xp.select_rows(train),
                    y_train.as_deref(),
                    g_train.as_deref(),
                    state.clone(),
                )
                .map_err(|e| remap_row(e, train))?;
            let test_x = fit
                .transform_grouped(&xp.select_rows(test), g_test.as_deref())
                .map_err(|e| remap_row(e, test))?;
            folds.push((train_x, test_x));
        }
        let mut min_dim = cal.rows.min(cal.cols);
        for (train_x, _) in &folds {
            min_dim = min_dim.min(train_x.rows.min(train_x.cols));
        }
        let feasible: Vec<bool> = self
            .components
            .iter()
            .map(|&c| c <= min_dim && cal.cols >= 1)
            .collect();
        let most = self
            .components
            .iter()
            .zip(&feasible)
            .filter(|(_, f)| **f)
            .map(|(c, _)| *c)
            .max();
        Ok(Prepared {
            num_variables: cal.cols,
            support: cal_fit.layout.columns,
            cal,
            folds,
            feasible,
            most,
        })
    }

    fn evaluate(&self, p: Prepared) -> PipelineOutcome {
        let Task::Regression { y, model, .. } = &self.task else {
            unreachable!()
        };
        let n = y.len();
        let mut counts: Vec<CountOutcome> = self
            .components
            .iter()
            .map(|_| failed(&too_many_components()))
            .collect();
        let outcome = |counts| PipelineOutcome {
            num_variables: Some(p.num_variables),
            support: p.support.clone(),
            counts,
        };
        let Some(max_req) = p.most else {
            return outcome(counts);
        };
        let paths = (|| -> Result<(Mat, Mat)> {
            let cal_path = model.fit_predict_all(&p.cal, y, max_req, &p.cal)?;
            let mut oof = Mat::zeros(max_req, n);
            for (f, (train_x, test_x)) in p.folds.iter().enumerate() {
                let y_train: Vec<f64> = self.folds.train[f].iter().map(|&i| y[i]).collect();
                let path = model
                    .fit_predict_all(train_x, &y_train, max_req, test_x)
                    .map_err(|e| crate::cv::in_fold(e, f))?;
                for a in 0..max_req {
                    for (t, &i) in self.folds.test[f].iter().enumerate() {
                        oof.data[a * n + i] = path.get(a, t);
                    }
                }
            }
            Ok((cal_path, oof))
        })();
        for (ci, &c) in self.components.iter().enumerate() {
            if p.feasible[ci] {
                counts[ci] = match &paths {
                    Ok((cal_path, oof)) => self.score(y, cal_path.row(c - 1), oof.row(c - 1)),
                    Err(e) => failed(e),
                };
            }
        }
        outcome(counts)
    }

    /// `evaluateScreeningUnit`'s classification leaf: one PLS-DA with the
    /// largest feasible count per training set; its class path and its
    /// indicator predictions give every smaller count.
    fn evaluate_classes(&self, p: Prepared) -> ClassPipelineOutcome {
        let Task::Classes {
            labels,
            classes,
            group,
            indicator,
            options,
            ..
        } = &self.task
        else {
            unreachable!()
        };
        let (n, num_classes) = (group.len(), classes.len());
        let mut counts: Vec<ClassCountOutcome> = self
            .components
            .iter()
            .map(|_| failed_class(&too_many_components()))
            .collect();
        let outcome = |counts| ClassPipelineOutcome {
            num_variables: Some(p.num_variables),
            support: p.support.clone(),
            counts,
        };
        let Some(max_req) = p.most else {
            return outcome(counts);
        };
        // Per count: the classes and the indicator predictions of the rows.
        type Paths = (Vec<Vec<usize>>, Vec<Mat>);
        let fit = |train_x: &Mat, train: &[usize], eval: &Mat| -> Result<Paths> {
            let mut present = vec![false; num_classes];
            train.iter().for_each(|&i| present[group[i]] = true);
            let missing = present.iter().filter(|p| !**p).count();
            if missing > 0 {
                return Err(Error::new(
                    "patworks:modelSelection:MissingTrainingClass",
                    format!(
                        "A training set lacks {missing} of the {num_classes} classes. Use stratified splits so every class is in every training set."
                    ),
                ));
            }
            let model = Plsda::fit(
                train_x,
                &labels.select(train),
                &Pls2Options {
                    num_components: max_req,
                    ..options.clone()
                },
            )?;
            Ok((
                model.predict_index_path(eval)?,
                model.pls.predict_all_components(eval)?,
            ))
        };
        let all: Vec<usize> = (0..n).collect();
        let paths = (|| -> Result<(Paths, Paths)> {
            let cal = fit(&p.cal, &all, &p.cal)?;
            let mut oof = (
                vec![vec![0; n]; max_req],
                vec![Mat::zeros(n, num_classes); max_req],
            );
            for (f, (train_x, test_x)) in p.folds.iter().enumerate() {
                let (labels, values) = fit(train_x, &self.folds.train[f], test_x)
                    .map_err(|e| crate::cv::in_fold(e, f))?;
                for a in 0..max_req {
                    for (t, &i) in self.folds.test[f].iter().enumerate() {
                        oof.0[a][i] = labels[a][t];
                        oof.1[a].row_mut(i).copy_from_slice(values[a].row(t));
                    }
                }
            }
            Ok((cal, oof))
        })();
        let w = self.weights.as_deref();
        for (ci, &c) in self.components.iter().enumerate() {
            if !p.feasible[ci] {
                continue;
            }
            let (cal, oof) = match &paths {
                Ok(v) => v,
                Err(e) => {
                    counts[ci] = failed_class(e);
                    continue;
                }
            };
            let (cal_class, cal_y) = (&cal.0[c - 1], &cal.1[c - 1]);
            let (cv_class, cv_y) = (&oof.0[c - 1], &oof.1[c - 1]);
            if !cal_y.is_finite() || !cv_y.is_finite() {
                counts[ci] = failed_class(&invalid_score());
                continue;
            }
            let recall =
                |rows: &[usize], skip| mean_recall(group, cv_class, w, rows, num_classes, skip);
            let balanced = recall(&all, false);
            let error_rate_cv = error_rate(group, cv_class, w);
            let rmsec = indicator_rmse(cal_y, indicator, w);
            let rmsecv = indicator_rmse(cv_y, indicator, w);
            counts[ci] = ClassCountOutcome {
                result: Ok(ClassMetrics {
                    error_rate_cal: error_rate(group, cal_class, w),
                    error_rate_cv,
                    balanced_error_cv: 1.0 - balanced,
                    accuracy_cv: 1.0 - error_rate_cv,
                    balanced_accuracy_cv: balanced,
                    rmsec,
                    rmsecv,
                    ratio: ratio_of(rmsec, rmsecv),
                }),
                oof: Some(cv_class.clone()),
                fold_errors: self
                    .folds
                    .test
                    .iter()
                    .map(|rows| 1.0 - recall(rows, true))
                    .collect(),
            };
        }
        outcome(counts)
    }

    fn score(&self, y: &[f64], pred_cal: &[f64], pred_cv: &[f64]) -> CountOutcome {
        if pred_cal.iter().chain(pred_cv).any(|v| !v.is_finite()) {
            return failed(&invalid_score());
        }
        let metrics = match &self.weights {
            None => unweighted(y, pred_cal, pred_cv),
            Some(w) => match weighted(y, pred_cal, pred_cv, w) {
                Ok(m) => m,
                Err(e) => return failed(&e),
            },
        };
        let fold_rmse = (0..self.folds.count())
            .map(|f| {
                let rows = &self.folds.test[f];
                let pick = |v: &[f64]| rows.iter().map(|&i| v[i]).collect::<Vec<f64>>();
                let w = self.weights.as_deref().map(pick);
                if w.as_ref().is_some_and(|w| !w.iter().any(|v| *v > 0.0)) {
                    return f64::NAN;
                }
                moments(&pick(y), &pick(pred_cv), w.as_deref(), Parts::ERRORS).rms
            })
            .collect();
        CountOutcome {
            result: Ok(metrics),
            oof: Some(pred_cv.to_vec()),
            fold_rmse,
        }
    }
}

fn failed(error: &Error) -> CountOutcome {
    CountOutcome {
        result: Err(error.clone()),
        oof: None,
        fold_rmse: Vec::new(),
    }
}

fn failed_class(error: &Error) -> ClassCountOutcome {
    ClassCountOutcome {
        result: Err(error.clone()),
        oof: None,
        fold_errors: Vec::new(),
    }
}

fn invalid_score() -> Error {
    Error::new(
        "patworks:modelSelection:InvalidScore",
        "Nonfinite calibration or cross-validation predictions.",
    )
}

fn ratio_of(rmsec: f64, rmsecv: f64) -> f64 {
    if rmsec > 0.0 {
        rmsecv / rmsec
    } else if rmsecv == 0.0 {
        1.0
    } else {
        f64::INFINITY
    }
}

fn unweighted(y: &[f64], cal: &[f64], cv: &[f64]) -> ScreenMetrics {
    let c = moments(y, cal, None, Parts::REFERENCE);
    let v = moments(y, cv, None, Parts::ALL);
    // quickR2 and quickSlopeSyx: a constant reference (compared exactly) has
    // no R², slope or Syx.
    let defined = |value: f64| if v.constant { f64::NAN } else { value };
    ScreenMetrics {
        rmsec: c.rms,
        rmsecv: v.rms,
        ratio: ratio_of(c.rms, v.rms),
        r2_cal: defined(c.r2),
        r2_cv: defined(v.r2),
        bias_cv: v.bias,
        sep_cv: v.error_sd,
        syx_cv: defined(v.line_sd),
        slope_cv: defined(v.slope),
    }
}

fn weighted(y: &[f64], cal: &[f64], cv: &[f64], w: &[f64]) -> Result<ScreenMetrics> {
    let c = metrics::regression_scores(y, cal, Some(w))?;
    let v = metrics::regression_scores(y, cv, Some(w))?;
    Ok(ScreenMetrics {
        rmsec: c.rmse,
        rmsecv: v.rmse,
        ratio: ratio_of(c.rmse, v.rmse),
        r2_cal: c.r2,
        r2_cv: v.r2,
        bias_cv: v.bias,
        sep_cv: v.sep,
        syx_cv: v.syx,
        slope_cv: v.slope,
    })
}

/// `Choose` of screenPLS.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choose {
    FewestComponents,
    LowestRmsecv,
}

impl Choose {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "fewest-components" => Ok(Self::FewestComponents),
            "lowest-rmsecv" => Ok(Self::LowestRmsecv),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!(
                    "Choose must be \"fewest-components\" or \"lowest-rmsecv\"; got \"{text}\"."
                ),
            )),
        }
    }
}

/// `RMSECVTolerance`: a fraction of the lowest RMSECV, or one standard
/// error of the fold RMSEs of the lowest-RMSECV model.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Tolerance {
    Fraction(f64),
    OneStandardError,
}

/// One model (pipeline and count) as the ranking sees it.
#[derive(Clone, Debug, PartialEq)]
pub struct RankInput {
    pub rmsecv: f64,
    pub ratio: f64,
    pub components: usize,
    /// Status "passed" (the ranking also needs finite RMSECV and ratio).
    pub status_passed: bool,
    /// Its fold RMSEs (needed for the minimum model with "1se").
    pub fold_rmse: Vec<f64>,
}

/// The ranking of a screen.
#[derive(Clone, Debug, PartialEq)]
pub struct Ranking {
    pub is_pareto: Vec<bool>,
    pub in_sweet_spot: Vec<bool>,
    /// 1-based rank of passed models.
    pub rank: Vec<Option<usize>>,
    pub best: usize,
    pub min_rmsecv_model: usize,
    pub min_rmsecv: f64,
    /// The fraction used (for "1se": standard error / lowest RMSECV).
    pub tolerance: f64,
    /// NaN unless "1se".
    pub standard_error: f64,
    pub limit: f64,
}

fn total_cmp(a: f64, b: f64) -> std::cmp::Ordering {
    a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal)
}

/// `computeParetoFrontier` over the models `passed`: sortrows([score,
/// max(1, ratio), LVs]), then a sweep.
fn pareto(score: &[f64], eff: &[f64], components: &[usize], passed: &[usize]) -> Vec<bool> {
    let mut front = vec![false; score.len()];
    let mut order = passed.to_vec();
    crate::sort::sort_indices_by(&mut order, &mut |a, b| {
        total_cmp(score[a], score[b])
            .then(total_cmp(eff[a], eff[b]))
            .then(components[a].cmp(&components[b]))
            .then(a.cmp(&b))
    });
    let mut best_ratio = f64::INFINITY;
    for &m in &order {
        if eff[m] < best_ratio - 1e-12 {
            front[m] = true;
            best_ratio = eff[m];
        }
    }
    front
}

/// runScreen's Pareto front, sweet spot and rank.
pub fn rank(
    models: &[RankInput],
    tolerance: Tolerance,
    max_ratio: f64,
    choose: Choose,
) -> Result<Ranking> {
    let n = models.len();
    let passed: Vec<bool> = models
        .iter()
        .map(|m| m.status_passed && m.rmsecv.is_finite() && m.ratio.is_finite())
        .collect();
    let passed_idx: Vec<usize> = (0..n).filter(|&i| passed[i]).collect();
    if passed_idx.is_empty() {
        return Err(Error::new(
            "patworks:modelSelection:NoSuccessfulCandidates",
            format!("All {n} screened models failed."),
        ));
    }
    let eff: Vec<f64> = models.iter().map(|m| m.ratio.max(1.0)).collect();
    let scores: Vec<f64> = models.iter().map(|m| m.rmsecv).collect();
    let components: Vec<usize> = models.iter().map(|m| m.components).collect();
    let is_pareto = pareto(&scores, &eff, &components, &passed_idx);
    let mut min_model = passed_idx[0];
    for &i in &passed_idx {
        if models[i].rmsecv < models[min_model].rmsecv {
            min_model = i;
        }
    }
    let min_rmsecv = models[min_model].rmsecv;
    let (fraction, standard_error, limit) = match tolerance {
        Tolerance::Fraction(t) => (t, f64::NAN, min_rmsecv * (1.0 + t)),
        Tolerance::OneStandardError => {
            let folds = &models[min_model].fold_rmse;
            if folds.len() < 2 {
                return Err(Error::new(
                    "patworks:modelSelection:TooFewFolds",
                    "RMSECVTolerance=\"1se\" needs at least two folds.",
                ));
            }
            let finite: Vec<f64> = folds.iter().copied().filter(|v| !v.is_nan()).collect();
            let k = finite.len() as f64;
            // std(foldRMSE, 'omitnan') without squaring raw values: MATLAB's
            // std of a single value is 0 (only one fold with weight), of none
            // NaN.
            let sd = match finite.len() {
                0 => f64::NAN,
                1 => 0.0,
                n => moments(&vec![0.0; n], &finite, None, Parts::SPREAD).error_sd,
            };
            let se = sd / k.sqrt();
            let fraction = if min_rmsecv > 0.0 {
                se / min_rmsecv
            } else {
                0.0
            };
            (fraction, se, min_rmsecv + se)
        }
    };
    let mut in_sweet: Vec<bool> = (0..n)
        .map(|i| passed[i] && models[i].rmsecv <= limit && models[i].ratio <= max_ratio)
        .collect();
    if !in_sweet.iter().any(|v| *v) {
        in_sweet = (0..n)
            .map(|i| is_pareto[i] && models[i].rmsecv <= limit)
            .collect();
    }
    let mut ranked = passed_idx.clone();
    crate::sort::sort_indices_by(&mut ranked, &mut |a, b| {
        let sweet = (!in_sweet[a]).cmp(&!in_sweet[b]);
        let (ma, mb) = (&models[a], &models[b]);
        let rest = match choose {
            Choose::FewestComponents => ma
                .components
                .cmp(&mb.components)
                .then(total_cmp(ma.rmsecv, mb.rmsecv))
                .then(total_cmp(eff[a], eff[b])),
            Choose::LowestRmsecv => total_cmp(ma.rmsecv, mb.rmsecv)
                .then(total_cmp(eff[a], eff[b]))
                .then(ma.components.cmp(&mb.components)),
        };
        sweet.then(rest).then(a.cmp(&b))
    });
    let mut rank = vec![None; n];
    for (r, &i) in ranked.iter().enumerate() {
        rank[i] = Some(r + 1);
    }
    Ok(Ranking {
        is_pareto,
        in_sweet_spot: in_sweet,
        rank,
        best: ranked[0],
        min_rmsecv_model: min_model,
        min_rmsecv,
        tolerance: fraction,
        standard_error,
        limit,
    })
}

/// `Choose` of screenPLSDA.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClassChoose {
    FewestComponents,
    LowestError,
}

impl ClassChoose {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "fewest-components" => Ok(Self::FewestComponents),
            "lowest-error" => Ok(Self::LowestError),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!(
                    "Choose must be \"fewest-components\" or \"lowest-error\"; got \"{text}\"."
                ),
            )),
        }
    }
}

/// `ErrorTolerance`: an error rate added to the lowest balanced error (not a
/// fraction of it), or one standard error of the fold balanced errors of the
/// lowest-error model.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ErrorTolerance {
    Absolute(f64),
    OneStandardError,
}

/// One PLS-DA model as the ranking sees it.
#[derive(Clone, Debug, PartialEq)]
pub struct ClassRankInput {
    pub balanced_error: f64,
    pub ratio: f64,
    pub components: usize,
    /// Status "passed" (the ranking also needs a finite error and ratio).
    pub status_passed: bool,
    /// [`ClassCountOutcome::fold_errors`] (needed with "1se").
    pub fold_errors: Vec<f64>,
}

/// The ranking of a PLS-DA screen.
#[derive(Clone, Debug, PartialEq)]
pub struct ClassRanking {
    pub is_pareto: Vec<bool>,
    pub in_sweet_spot: Vec<bool>,
    /// 1-based rank of passed models.
    pub rank: Vec<Option<usize>>,
    pub best: usize,
    pub min_error_model: usize,
    pub min_error: f64,
    /// The tolerance used (for "1se" the standard error).
    pub tolerance: f64,
    /// NaN unless "1se".
    pub standard_error: f64,
    pub limit: f64,
}

/// `std(v, 'omitnan') / sqrt(nnz(isfinite(v)))`; one value gives 0.
fn standard_error(values: &[f64]) -> f64 {
    let finite: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    let n = finite.len() as f64;
    if finite.len() < 2 {
        return if finite.is_empty() { f64::NAN } else { 0.0 };
    }
    let mean = finite.iter().sum::<f64>() / n;
    let squares: f64 = finite.iter().map(|v| (v - mean) * (v - mean)).sum();
    (squares / (n - 1.0)).sqrt() / n.sqrt()
}

/// runScreen's `finishClassification`. Not [`rank`] with a flag: the limit is
/// absolute and allows 1e-12, since equal error rates are common.
pub fn rank_classes(
    models: &[ClassRankInput],
    tolerance: ErrorTolerance,
    max_ratio: f64,
    choose: ClassChoose,
) -> Result<ClassRanking> {
    if let ErrorTolerance::Absolute(t) = tolerance {
        if !(t.is_finite() && t >= 0.0) {
            return Err(Error::new(
                "patworks:modelSelection:InvalidErrorTolerance",
                "ErrorTolerance must be a nonnegative error rate (e.g. 0.02) or \"1se\".",
            ));
        }
    }
    let n = models.len();
    let passed: Vec<usize> = (0..n)
        .filter(|&i| {
            let m = &models[i];
            m.status_passed && m.balanced_error.is_finite() && m.ratio.is_finite()
        })
        .collect();
    let Some(&first) = passed.first() else {
        return Err(Error::new(
            "patworks:modelSelection:NoSuccessfulCandidates",
            format!("All {n} screened models failed."),
        ));
    };
    let errors: Vec<f64> = models.iter().map(|m| m.balanced_error).collect();
    let eff: Vec<f64> = models.iter().map(|m| m.ratio.max(1.0)).collect();
    let components: Vec<usize> = models.iter().map(|m| m.components).collect();
    let is_pareto = pareto(&errors, &eff, &components, &passed);
    // The first of equals, as MATLAB's min.
    let min_error_model = passed
        .iter()
        .fold(first, |m, &i| if errors[i] < errors[m] { i } else { m });
    let min_error = errors[min_error_model];
    let (tolerance, standard_error) = match tolerance {
        ErrorTolerance::Absolute(t) => (t, f64::NAN),
        ErrorTolerance::OneStandardError => {
            let folds = &models[min_error_model].fold_errors;
            if folds.len() < 2 {
                return Err(Error::new(
                    "patworks:modelSelection:TooFewFolds",
                    "ErrorTolerance=\"1se\" needs at least two folds.",
                ));
            }
            let se = standard_error(folds);
            (se, se)
        }
    };
    let limit = min_error + tolerance;
    let within = |i: usize| errors[i] <= limit + 1e-12;
    let mut in_sweet_spot = vec![false; n];
    for &i in &passed {
        in_sweet_spot[i] = within(i) && models[i].ratio <= max_ratio;
    }
    if !in_sweet_spot.contains(&true) {
        in_sweet_spot = (0..n).map(|i| is_pareto[i] && within(i)).collect();
    }
    let mut ranked = passed;
    crate::sort::sort_indices_by(&mut ranked, &mut |a, b| {
        let sweet = (!in_sweet_spot[a]).cmp(&!in_sweet_spot[b]);
        let fewer = components[a].cmp(&components[b]);
        let better = total_cmp(errors[a], errors[b]).then(total_cmp(eff[a], eff[b]));
        sweet
            .then(match choose {
                ClassChoose::FewestComponents => fewer.then(better),
                ClassChoose::LowestError => better.then(fewer),
            })
            .then(a.cmp(&b))
    });
    let mut rank = vec![None; n];
    for (r, &i) in ranked.iter().enumerate() {
        rank[i] = Some(r + 1);
    }
    Ok(ClassRanking {
        is_pareto,
        in_sweet_spot,
        rank,
        best: ranked[0],
        min_error_model,
        min_error,
        tolerance,
        standard_error,
        limit,
    })
}
