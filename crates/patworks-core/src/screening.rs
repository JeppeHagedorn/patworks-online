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
//! Rows are held out exactly once (fold ids), so the pooled statistics are
//! over all rows; PATworks' repeated designs are not ported.

use crate::cv::CvModel;
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::metrics;
use crate::pipeline::{remap_row, Preprocessing};
use crate::preprocess::Step;
use crate::search::Folds;
use crate::supervised_pipeline::{Chain, ChainItem};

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
    /// Columns of the input kept on all rows (None when unknown).
    pub support: Option<Vec<usize>>,
    /// One per requested count, in the order given.
    pub counts: Vec<CountOutcome>,
}

/// Row-wise prefixes applied so far (longest common beginning reused).
#[derive(Default)]
struct Prefixes {
    steps: Vec<Step>,
    outputs: Vec<(Mat, Option<Vec<f64>>, Vec<usize>)>,
}

impl Prefixes {
    fn apply(
        &mut self,
        x: &Mat,
        axis: Option<&[f64]>,
        prefix: &[Step],
    ) -> Result<(Mat, Option<Vec<f64>>, Vec<usize>)> {
        let common = self
            .steps
            .iter()
            .zip(prefix)
            .take_while(|(a, b)| a == b)
            .count();
        self.steps.truncate(common);
        self.outputs.truncate(common);
        for step in &prefix[common..] {
            let (input, input_axis, kept) = match self.outputs.last() {
                Some((m, a, k)) => (m, a.as_deref(), k.clone()),
                None => (x, axis, (0..x.cols).collect()),
            };
            let (fit, output) =
                Preprocessing::new(vec![step.clone()]).fit_transform(input, input_axis)?;
            let kept = fit.kept.iter().map(|c| kept[*c]).collect();
            self.steps.push(step.clone());
            self.outputs.push((output, fit.axis, kept));
        }
        Ok(match self.outputs.last() {
            Some((m, a, k)) => (m.clone(), a.clone(), k.clone()),
            None => (x.clone(), axis.map(<[f64]>::to_vec), (0..x.cols).collect()),
        })
    }
}

/// The screening of a list of pipelines, one pipeline at a time.
pub struct Screen {
    x: Mat,
    y: Vec<f64>,
    axis: Option<Vec<f64>>,
    folds: Folds,
    pipelines: Vec<Chain>,
    components: Vec<usize>,
    model: CvModel,
    weights: Option<Vec<f64>>,
    groups: Option<Vec<usize>>,
    next: usize,
    outcomes: Vec<PipelineOutcome>,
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

impl Screen {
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
        if y.len() != x.rows || fold_ids.len() != x.rows {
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
            metrics::regression_scores(&y, &y, Some(w))
                .map_err(|e| Error::new("patworks:modelSelection:InvalidWeights", e.message))?;
        }
        let folds = Folds::new(fold_ids)?;
        Ok(Self {
            x,
            y,
            axis,
            folds,
            pipelines,
            components,
            model: CvModel::Pls { scale },
            weights,
            groups: None,
            next: 0,
            outcomes: Vec::new(),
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
        self.outcomes.len()
    }

    /// Evaluate the next pipeline; false once all are evaluated.
    pub fn step(&mut self) -> bool {
        if self.next >= self.pipelines.len() {
            return false;
        }
        let outcome = self.evaluate(self.next);
        self.outcomes.push(outcome);
        self.next += 1;
        true
    }

    pub fn outcome(&self, k: usize) -> Option<&PipelineOutcome> {
        self.outcomes.get(k)
    }

    fn failed(&self, error: Error) -> PipelineOutcome {
        PipelineOutcome {
            num_variables: None,
            support: None,
            counts: self
                .components
                .iter()
                .map(|_| CountOutcome {
                    result: Err(error.clone()),
                    oof: None,
                    fold_rmse: Vec::new(),
                })
                .collect(),
        }
    }

    fn evaluate(&mut self, k: usize) -> PipelineOutcome {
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
        let (xp, axis, prefix_kept) =
            match self.prefixes.apply(&self.x, self.axis.as_deref(), &prefix) {
                Ok(v) => v,
                Err(e) => return self.failed(chain_error(e)),
            };
        let n = xp.rows;
        // Calibration (all rows).
        let groups = self.groups.as_deref();
        let pick = |rows: &[usize]| groups.map(|g| rows.iter().map(|&i| g[i]).collect::<Vec<_>>());
        let (cal_fit, cal_x) =
            match rest.fit_transform_grouped(&xp, &self.y, axis.as_deref(), groups) {
                Ok(v) => v,
                Err(e) => return self.failed(chain_error(e)),
            };
        // Every training fold.
        let mut folds = Vec::with_capacity(self.folds.count());
        for f in 0..self.folds.count() {
            let (train, test) = (&self.folds.train[f], &self.folds.test[f]);
            let y_train: Vec<f64> = train.iter().map(|&i| self.y[i]).collect();
            let (g_train, g_test) = (pick(train), pick(test));
            let fitted = rest
                .fit_transform_grouped(
                    &xp.select_rows(train),
                    &y_train,
                    axis.as_deref(),
                    g_train.as_deref(),
                )
                .map_err(|e| remap_row(e, train))
                .and_then(|(fit, train_x)| {
                    let test_x = fit
                        .transform_grouped(&xp.select_rows(test), g_test.as_deref())
                        .map_err(|e| remap_row(e, test))?;
                    Ok((train_x, test_x, y_train))
                });
            match fitted {
                Ok(v) => folds.push(v),
                Err(e) => return self.failed(chain_error(e)),
            }
        }
        let support: Vec<usize> = cal_fit.kept.iter().map(|&c| prefix_kept[c]).collect();
        let mut min_dim = cal_x.rows.min(cal_x.cols);
        for (train_x, _, _) in &folds {
            min_dim = min_dim.min(train_x.rows.min(train_x.cols));
        }
        let feasible: Vec<bool> = self
            .components
            .iter()
            .map(|&c| c <= min_dim && cal_x.cols >= 1)
            .collect();
        let max_req = self
            .components
            .iter()
            .zip(&feasible)
            .filter(|(_, f)| **f)
            .map(|(c, _)| *c)
            .max();
        let too_many = Error::new(
            "patworks:regression:TooManyComponents",
            "NumComponents exceeds min(samples, features) on calibration or training split.",
        );
        let mut counts: Vec<CountOutcome> = self
            .components
            .iter()
            .map(|_| CountOutcome {
                result: Err(too_many.clone()),
                oof: None,
                fold_rmse: Vec::new(),
            })
            .collect();
        let outcome = |counts| PipelineOutcome {
            num_variables: Some(cal_x.cols),
            support: Some(support.clone()),
            counts,
        };
        let Some(max_req) = max_req else {
            return outcome(counts);
        };
        let paths = (|| -> Result<(Mat, Mat)> {
            let cal_path = self
                .model
                .fit_predict_all(&cal_x, &self.y, max_req, &cal_x)?;
            let mut oof = Mat::zeros(max_req, n);
            for (f, (train_x, test_x, y_train)) in folds.iter().enumerate() {
                let p = self
                    .model
                    .fit_predict_all(train_x, y_train, max_req, test_x)
                    .map_err(|e| crate::cv::in_fold(e, f))?;
                for a in 0..max_req {
                    for (t, &i) in self.folds.test[f].iter().enumerate() {
                        oof.data[a * n + i] = p.get(a, t);
                    }
                }
            }
            Ok((cal_path, oof))
        })();
        let (cal_path, oof) = match paths {
            Ok(v) => v,
            Err(e) => {
                for (c, f) in counts.iter_mut().zip(&feasible) {
                    if *f {
                        c.result = Err(e.clone());
                    }
                }
                return outcome(counts);
            }
        };
        for (ci, &c) in self.components.iter().enumerate() {
            if !feasible[ci] {
                continue;
            }
            let pred_cal = cal_path.row(c - 1);
            let pred_cv = oof.row(c - 1);
            counts[ci] = self.score(pred_cal, pred_cv);
        }
        outcome(counts)
    }

    fn score(&self, pred_cal: &[f64], pred_cv: &[f64]) -> CountOutcome {
        let y = &self.y;
        if pred_cal.iter().chain(pred_cv).any(|v| !v.is_finite()) {
            return CountOutcome {
                result: Err(Error::new(
                    "patworks:modelSelection:InvalidScore",
                    "Nonfinite calibration or cross-validation predictions.",
                )),
                oof: None,
                fold_rmse: Vec::new(),
            };
        }
        let metrics = match &self.weights {
            None => unweighted(y, pred_cal, pred_cv),
            Some(w) => match weighted(y, pred_cal, pred_cv, w) {
                Ok(m) => m,
                Err(e) => {
                    return CountOutcome {
                        result: Err(e),
                        oof: None,
                        fold_rmse: Vec::new(),
                    }
                }
            },
        };
        let fold_rmse = (0..self.folds.count())
            .map(|f| {
                let rows = &self.folds.test[f];
                match &self.weights {
                    None => (rows
                        .iter()
                        .map(|&i| (pred_cv[i] - y[i]).powi(2))
                        .sum::<f64>()
                        / rows.len() as f64)
                        .sqrt(),
                    Some(w) => {
                        let total: f64 = rows.iter().map(|&i| w[i]).sum();
                        if total > 0.0 {
                            (rows
                                .iter()
                                .map(|&i| w[i] * (pred_cv[i] - y[i]).powi(2))
                                .sum::<f64>()
                                / total)
                                .sqrt()
                        } else {
                            f64::NAN
                        }
                    }
                }
            })
            .collect();
        CountOutcome {
            result: Ok(metrics),
            oof: Some(pred_cv.to_vec()),
            fold_rmse,
        }
    }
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

/// `quickR2`: 1 - SSres / SStot (NaN for a constant reference).
fn quick_r2(y: &[f64], p: &[f64]) -> f64 {
    let n = y.len() as f64;
    let mean = y.iter().sum::<f64>() / n;
    let ss_res: f64 = y.iter().zip(p).map(|(a, b)| (a - b).powi(2)).sum();
    let ss_tot: f64 = y.iter().map(|a| (a - mean).powi(2)).sum();
    if ss_tot > 0.0 {
        1.0 - ss_res / ss_tot
    } else {
        f64::NAN
    }
}

/// `quickSlopeSyx`: slope of the predictions on the reference and the SD
/// of the residuals about that line (n - 2).
fn quick_slope_syx(y: &[f64], p: &[f64]) -> (f64, f64) {
    let n = y.len();
    if n < 2 {
        return (f64::NAN, f64::NAN);
    }
    let my = y.iter().sum::<f64>() / n as f64;
    let mp = p.iter().sum::<f64>() / n as f64;
    let den: f64 = y.iter().map(|a| (a - my).powi(2)).sum();
    if !(den > 0.0) {
        return (f64::NAN, f64::NAN);
    }
    let slope = y
        .iter()
        .zip(p)
        .map(|(a, b)| (a - my) * (b - mp))
        .sum::<f64>()
        / den;
    let syx = if n >= 3 {
        y.iter()
            .zip(p)
            .map(|(a, b)| ((b - mp) - slope * (a - my)).powi(2))
            .sum::<f64>()
            .sqrt()
            / ((n - 2) as f64).sqrt()
    } else {
        f64::NAN
    };
    (slope, syx)
}

fn unweighted(y: &[f64], cal: &[f64], cv: &[f64]) -> ScreenMetrics {
    let n = y.len();
    let rms =
        |p: &[f64]| (y.iter().zip(p).map(|(a, b)| (b - a).powi(2)).sum::<f64>() / n as f64).sqrt();
    let rmsec = rms(cal);
    let rmsecv = rms(cv);
    let errors: Vec<f64> = y.iter().zip(cv).map(|(a, b)| b - a).collect();
    let bias = errors.iter().sum::<f64>() / n as f64;
    let sep = if n >= 2 {
        (errors.iter().map(|e| (e - bias).powi(2)).sum::<f64>() / (n - 1) as f64).sqrt()
    } else {
        f64::NAN
    };
    let (slope, syx) = quick_slope_syx(y, cv);
    ScreenMetrics {
        rmsec,
        rmsecv,
        ratio: ratio_of(rmsec, rmsecv),
        r2_cal: quick_r2(y, cal),
        r2_cv: quick_r2(y, cv),
        bias_cv: bias,
        sep_cv: sep,
        syx_cv: syx,
        slope_cv: slope,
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
    // Pareto: sortrows([rmsecv, effRatio, lvs]) then a sweep.
    let mut is_pareto = vec![false; n];
    let mut order = passed_idx.clone();
    crate::sort::sort_indices_by(&mut order, &mut |a, b| {
        total_cmp(models[a].rmsecv, models[b].rmsecv)
            .then(total_cmp(eff[a], eff[b]))
            .then(models[a].components.cmp(&models[b].components))
            .then(a.cmp(&b))
    });
    let mut best_ratio = f64::INFINITY;
    for &m in &order {
        if eff[m] < best_ratio - 1e-12 {
            is_pareto[m] = true;
            best_ratio = eff[m];
        }
    }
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
            let mean = finite.iter().sum::<f64>() / k;
            // std(foldRMSE, 'omitnan'): MATLAB's std of a single value is 0
            // (only one fold with weight), of none NaN.
            let sd = match finite.len() {
                0 => f64::NAN,
                1 => 0.0,
                _ => (finite.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / (k - 1.0)).sqrt(),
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
