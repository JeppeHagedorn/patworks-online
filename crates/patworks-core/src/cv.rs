//! Cross-validated choice of the number of components of a regression model.
//!
//! Port of the core of `patworks.modelSelection.plsPathSearch` for one
//! preprocessing recipe with `Aggregation="pooled"`: per fold the largest
//! model is fitted once on the training rows and the smaller models are read
//! from its coefficient path, so components 1..A cost one fit per fold.
//!
//! The model is a [`CvModel`]: PLS1 (the PATworks search), PCR (whose
//! components are nested as well, see [`crate::pcr`]) or MLR, which has no
//! components and is cross-validated as a single "component".
//!
//! Leakage: the model learns its centring (and scaling) from the training
//! rows of each fold only. Row-wise preprocessing such as SNV learns nothing
//! from other samples and may be applied to the whole matrix first; anything
//! that learns from data (EMSC, column scaling, variable selection) has to be
//! fitted inside the loop (see [`crate::pipeline`]).

use crate::error::{Error, Result};
use crate::linear::RegressionOptions;
use crate::matrix::Mat;
use crate::metrics::{bias, r2, rmse};
use crate::mlr::Mlr;
use crate::pcr::Pcr;
use crate::pls::Pls;

/// The regression model a cross-validation fits in every fold.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum CvModel {
    /// PLS1, IKPLS algorithm 1; `scale` autoscales X and y.
    Pls { scale: bool },
    /// Principal component regression (`patworks.regression.PCR`).
    Pcr(RegressionOptions),
    /// Multiple linear regression (`patworks.regression.MLR`): no
    /// components, so `max_components` must be 1.
    Mlr(RegressionOptions),
}

impl CvModel {
    /// A x m predictions of `test` (row `a` with `a + 1` components; one row
    /// for MLR) from the model fitted on `train`.
    pub(crate) fn fit_predict_all(
        &self,
        train: &Mat,
        y_train: &[f64],
        max_components: usize,
        test: &Mat,
    ) -> Result<Mat> {
        match *self {
            CvModel::Pls { scale } => {
                Pls::fit(train, y_train, max_components, scale)?.predict_all_components(test)
            }
            CvModel::Pcr(options) => {
                Pcr::fit(train, y_train, max_components, options)?.predict_all_components(test)
            }
            CvModel::Mlr(options) => {
                let values = Mlr::fit(train, y_train, options)?.predict(test)?;
                Mat::new(1, test.rows, values)
            }
        }
    }

    pub(crate) fn check_components(&self, max_components: usize) -> Result<()> {
        if matches!(self, CvModel::Mlr(_)) && max_components != 1 {
            return Err(Error::new(
                "patworks:modelSelection:NoComponents",
                "MLR has no components: cross-validate it with max_components = 1.",
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Debug)]
pub struct CvResult {
    pub max_components: usize,
    pub num_folds: usize,
    /// A x n out-of-fold predictions: row `a` uses `a + 1` latent variables.
    pub out_of_fold_predictions: Mat,
    /// Pooled RMSECV per component count (all held-out residuals together).
    pub rmsecv: Vec<f64>,
    /// RMSEC per component count: the model refitted on all rows, predicting them.
    pub rmsec: Vec<f64>,
    /// Pooled cross-validated R2 per component count.
    pub r2cv: Vec<f64>,
    /// Mean out-of-fold `prediction - y` per component count.
    pub bias_cv: Vec<f64>,
    /// K x A RMSE of each fold's held-out rows.
    pub fold_rmse: Mat,
    /// Component count (1-based) with the lowest RMSECV, the first on ties.
    pub best_num_components: usize,
}

/// Cross-validate PLS with 1..`max_components` latent variables.
///
/// `fold_ids[i]` is the 0-based fold in which row `i` is held out; ids must
/// cover `0..K` with every fold non-empty.
pub fn cross_validate_pls(
    x: &Mat,
    y: &[f64],
    fold_ids: &[usize],
    max_components: usize,
    scale: bool,
) -> Result<CvResult> {
    cross_validate(x, y, fold_ids, &CvModel::Pls { scale }, max_components)
}

/// Cross-validate `model` with 1..`max_components` components (1 for MLR).
pub fn cross_validate(
    x: &Mat,
    y: &[f64],
    fold_ids: &[usize],
    model: &CvModel,
    max_components: usize,
) -> Result<CvResult> {
    model.check_components(max_components)?;
    let num_folds = check_folds(x.rows, x.cols, y.len(), fold_ids, max_components)?;
    let full = x.clone();
    run_folds(
        y,
        fold_ids,
        num_folds,
        max_components,
        model,
        &mut |train, test| Ok((x.select_rows(train), x.select_rows(test))),
        Some(&full),
    )
}

/// Check fold ids and the component count against the training sizes.
pub(crate) fn check_folds(
    n: usize,
    cols: usize,
    y_len: usize,
    fold_ids: &[usize],
    max_components: usize,
) -> Result<usize> {
    if fold_ids.len() != n || y_len != n {
        return Err(Error::new(
            "patworks:modelSelection:InvalidSplits",
            "Fold ids and responses must have one value per sample.",
        ));
    }
    // A fold id must name a fold of at most n; larger ids (a -1 cast to
    // u32, say) are refused before anything is allocated from them.
    if fold_ids.iter().any(|id| *id >= n) {
        return Err(Error::new(
            "patworks:modelSelection:InvalidSplits",
            "Fold ids must be smaller than the number of samples.",
        ));
    }
    let num_folds = fold_ids.iter().max().map_or(0, |m| m + 1);
    let mut sizes = vec![0usize; num_folds];
    for id in fold_ids {
        sizes[*id] += 1;
    }
    if num_folds < 2 || sizes.contains(&0) {
        return Err(Error::new(
            "patworks:modelSelection:InvalidSplits",
            "At least two folds are required and every fold must hold out a sample.",
        ));
    }
    let smallest_training = n - sizes.iter().max().unwrap();
    if max_components < 1 || max_components > smallest_training.min(cols) {
        return Err(Error::new(
            "patworks:regression:TooManyComponents",
            format!(
                "With these folds the smallest training set has {smallest_training} samples; \
                 choose at most {} components.",
                smallest_training.min(cols)
            ),
        ));
    }
    Ok(num_folds)
}

/// Rows `(train, test)` of a fold as the model sees them (for a pipeline,
/// preprocessing fitted on the training rows alone).
pub(crate) type Prepare<'a> = dyn FnMut(&[usize], &[usize]) -> Result<(Mat, Mat)> + 'a;

/// An error from one fold's fit says which fold (0-based; the JS layer
/// names the fold, the held-out row or the group).
pub(crate) fn in_fold(mut error: Error, fold: usize) -> Error {
    error.message = format!("Training rows of fold {fold} (0-based): {}", error.message);
    error
}

/// PCR refused a count above the rank of a fold's training rows. Another
/// fold may have a lower rank, so the error names the lowest over all folds
/// (one leading decomposition per fold, the cost of the cross-validation
/// itself, on this error path only). `None` when a fold cannot be prepared
/// again.
fn lowest_fold_rank(
    y: &[f64],
    fold_ids: &[usize],
    num_folds: usize,
    count: usize,
    options: RegressionOptions,
    prepare: &mut Prepare,
) -> Option<Error> {
    let n = y.len();
    let mut lowest: Option<(usize, usize)> = None;
    for fold in 0..num_folds {
        let train: Vec<usize> = (0..n).filter(|i| fold_ids[*i] != fold).collect();
        let test: Vec<usize> = (0..n).filter(|i| fold_ids[*i] == fold).collect();
        let y_train: Vec<f64> = train.iter().map(|i| y[*i]).collect();
        let (x_train, _) = prepare(&train, &test).ok()?;
        let rank = crate::pcr::leading_rank(&x_train, &y_train, options, count).ok()?;
        if lowest.is_none_or(|(_, r)| rank < r) {
            lowest = Some((fold, rank));
        }
    }
    let (fold, rank) = lowest?;
    Some(crate::pcr::rank_error(
        count,
        rank,
        options,
        &format!("training rows of fold {fold} (0-based), the lowest of the {num_folds} folds"),
    ))
}

/// The fold loop shared by every cross-validation: `prepare(train, test)`
/// returns the training and held-out rows as the model sees them (for a
/// pipeline: preprocessing fitted on the training rows alone); `full` is all
/// rows prepared the same way, for RMSEC (`None`: RMSEC is NaN, for callers
/// that compute it themselves).
pub(crate) fn run_folds(
    y: &[f64],
    fold_ids: &[usize],
    num_folds: usize,
    max_components: usize,
    model: &CvModel,
    prepare: &mut Prepare,
    full: Option<&Mat>,
) -> Result<CvResult> {
    let n = y.len();
    let mut oof = Mat::zeros(max_components, n);
    let mut fold_rmse = Mat::zeros(num_folds, max_components);
    for fold in 0..num_folds {
        let train: Vec<usize> = (0..n).filter(|i| fold_ids[*i] != fold).collect();
        let test: Vec<usize> = (0..n).filter(|i| fold_ids[*i] == fold).collect();
        let y_train: Vec<f64> = train.iter().map(|i| y[*i]).collect();
        let y_test: Vec<f64> = test.iter().map(|i| y[*i]).collect();
        let (x_train, x_test) = prepare(&train, &test)?;
        let predictions = match model.fit_predict_all(&x_train, &y_train, max_components, &x_test) {
            Ok(p) => p,
            Err(e) if e.id == "patworks:regression:TooManyComponents" => {
                if let CvModel::Pcr(options) = model {
                    return Err(lowest_fold_rank(
                        y,
                        fold_ids,
                        num_folds,
                        max_components,
                        *options,
                        prepare,
                    )
                    .unwrap_or_else(|| in_fold(e, fold)));
                }
                return Err(in_fold(e, fold));
            }
            Err(e) => return Err(in_fold(e, fold)),
        };
        for a in 0..max_components {
            let row = predictions.row(a);
            for (k, i) in test.iter().enumerate() {
                oof.data[a * n + i] = row[k];
            }
            fold_rmse.data[fold * max_components + a] = rmse(&y_test, row);
        }
    }

    let rmsec = match full {
        Some(full) => {
            let fitted = model.fit_predict_all(full, y, max_components, full)?;
            (0..max_components)
                .map(|a| rmse(y, fitted.row(a)))
                .collect()
        }
        None => vec![f64::NAN; max_components],
    };
    let rmsecv: Vec<f64> = (0..max_components).map(|a| rmse(y, oof.row(a))).collect();
    let r2cv = (0..max_components).map(|a| r2(y, oof.row(a))).collect();
    let bias_cv = (0..max_components).map(|a| bias(y, oof.row(a))).collect();
    let mut best = 0;
    for a in 1..max_components {
        if rmsecv[a] < rmsecv[best] {
            best = a;
        }
    }

    Ok(CvResult {
        max_components,
        num_folds,
        out_of_fold_predictions: oof,
        rmsecv,
        rmsec,
        r2cv,
        bias_cv,
        fold_rmse,
        best_num_components: best + 1,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::splits::{make_fold_ids, SplitMethod};

    fn data() -> (Mat, Vec<f64>) {
        let n = 20;
        let p = 6;
        let mut state = 99u64;
        let mut next = || {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
        };
        let mut values = Vec::with_capacity(n * p);
        let mut y = Vec::with_capacity(n);
        for _ in 0..n {
            let row: Vec<f64> = (0..p).map(|_| next()).collect();
            y.push(2.0 * row[0] - row[1] + 0.5 * row[4] + 0.02 * next());
            values.extend(row);
        }
        (Mat::new(n, p, values).unwrap(), y)
    }

    #[test]
    fn out_of_fold_predictions_come_from_models_that_never_saw_the_row() {
        let (x, y) = data();
        let folds = make_fold_ids(20, SplitMethod::Venetian { block_size: 1 }, 4).unwrap();
        let cv = cross_validate_pls(&x, &y, &folds, 3, false).unwrap();
        // Refit fold 2 by hand and compare.
        let train: Vec<usize> = (0..20).filter(|i| folds[*i] != 2).collect();
        let y_train: Vec<f64> = train.iter().map(|i| y[*i]).collect();
        let model = Pls::fit(&x.select_rows(&train), &y_train, 3, false).unwrap();
        for i in (0..20).filter(|i| folds[*i] == 2) {
            let row = x.select_rows(&[i]);
            for a in 0..3 {
                let expected = model.predict_with(&row, a + 1).unwrap()[0];
                assert_eq!(cv.out_of_fold_predictions.get(a, i), expected);
            }
        }
    }

    #[test]
    fn rmsec_never_increases_and_best_is_the_minimum_of_rmsecv() {
        let (x, y) = data();
        let folds = make_fold_ids(20, SplitMethod::KFold { seed: 3 }, 5).unwrap();
        let cv = cross_validate_pls(&x, &y, &folds, 5, false).unwrap();
        for w in cv.rmsec.windows(2) {
            assert!(w[1] <= w[0] + 1e-12);
        }
        let minimum = cv.rmsecv.iter().cloned().fold(f64::INFINITY, f64::min);
        assert_eq!(cv.rmsecv[cv.best_num_components - 1], minimum);
        // Pooled RMSECV is the size-weighted root mean of the fold MSEs.
        let pooled: f64 = (0..5)
            .map(|f| {
                cv.fold_rmse.get(f, 2).powi(2) * folds.iter().filter(|x| **x == f).count() as f64
            })
            .sum::<f64>()
            / 20.0;
        assert!((pooled.sqrt() - cv.rmsecv[2]).abs() < 1e-13);
    }

    #[test]
    fn too_many_components_for_the_training_folds_is_an_error() {
        let (x, y) = data();
        let folds = make_fold_ids(20, SplitMethod::Contiguous, 2).unwrap();
        let narrow = x.select_columns(0, 6);
        assert!(cross_validate_pls(&narrow, &y, &folds, 6, false).is_ok());
        let error = cross_validate_pls(&narrow, &y, &folds, 7, false).unwrap_err();
        assert_eq!(error.id, "patworks:regression:TooManyComponents");
    }

    #[test]
    fn pcr_and_mlr_folds_match_a_refit_by_hand() {
        let (x, y) = data();
        let folds = make_fold_ids(20, SplitMethod::Venetian { block_size: 1 }, 4).unwrap();
        let options = RegressionOptions {
            fit_intercept: true,
            scale: true,
        };
        let pcr = cross_validate(&x, &y, &folds, &CvModel::Pcr(options), 4).unwrap();
        let mlr = cross_validate(&x, &y, &folds, &CvModel::Mlr(options), 1).unwrap();
        assert_eq!(mlr.rmsecv.len(), 1);
        assert_eq!(mlr.best_num_components, 1);
        let train: Vec<usize> = (0..20).filter(|i| folds[*i] != 1).collect();
        let test: Vec<usize> = (0..20).filter(|i| folds[*i] == 1).collect();
        let y_train: Vec<f64> = train.iter().map(|i| y[*i]).collect();
        let x_train = x.select_rows(&train);
        let x_test = x.select_rows(&test);
        let pcr_fold = Pcr::fit(&x_train, &y_train, 4, options).unwrap();
        let mlr_fold = Mlr::fit(&x_train, &y_train, options).unwrap();
        let mlr_expected = mlr_fold.predict(&x_test).unwrap();
        for (k, i) in test.iter().enumerate() {
            for a in 0..4 {
                let expected = pcr_fold.predict_with(&x_test, a + 1).unwrap()[k];
                assert_eq!(pcr.out_of_fold_predictions.get(a, *i), expected);
            }
            assert_eq!(mlr.out_of_fold_predictions.get(0, *i), mlr_expected[k]);
        }
        // RMSEC of the full PCR fit never increases with components.
        for w in pcr.rmsec.windows(2) {
            assert!(w[1] <= w[0] + 1e-12);
        }
        let error = cross_validate(&x, &y, &folds, &CvModel::Mlr(options), 2).unwrap_err();
        assert_eq!(error.id, "patworks:modelSelection:NoComponents");
    }

    #[test]
    fn pcr_above_the_rank_of_a_training_fold_names_the_fold() {
        let (x, y) = data();
        // Rank 2: every column is a combination of the first two.
        let mut low = Mat::zeros(20, 6);
        for i in 0..20 {
            let (a, b) = (x.get(i, 0), x.get(i, 1));
            low.row_mut(i)
                .copy_from_slice(&[a, b, a + b, a - b, 2.0 * a, 3.0 * b]);
        }
        let folds = make_fold_ids(20, SplitMethod::Contiguous, 2).unwrap();
        let model = CvModel::Pcr(RegressionOptions::default());
        assert!(cross_validate(&low, &y, &folds, &model, 2).is_ok());
        let error = cross_validate(&low, &y, &folds, &model, 3).unwrap_err();
        assert_eq!(error.id, "patworks:regression:TooManyComponents");
        assert!(
            error
                .message
                .contains("NumComponents (3) exceeds the numerical rank (2)")
                && error
                    .message
                    .contains("of fold 0 (0-based), the lowest of the 2 folds"),
            "{}",
            error.message
        );
        // Fold 0 fails first (rank 3), but fold 2 is lower (rank 2): the
        // bound is the lowest over all folds.
        let noise = data().0;
        let mut blocks = Mat::zeros(30, 6);
        for i in 0..30 {
            let (a, b, c) = (
                noise.get(i % 20, 0),
                noise.get(i % 20, 1),
                noise.get(i % 20, 2),
            );
            let row = match i / 10 {
                0 => [a, 0.0, 0.0, 0.0, 0.0, 0.0],
                1 => [0.0, b, 0.0, 0.0, 0.0, 0.0],
                _ => [a, b, c, 0.0, 0.0, 0.0],
            };
            blocks.row_mut(i).copy_from_slice(&row);
        }
        let y30: Vec<f64> = (0..30)
            .map(|i| blocks.get(i, 0) + blocks.get(i, 1))
            .collect();
        let folds3 = make_fold_ids(30, SplitMethod::Contiguous, 3).unwrap();
        let error = cross_validate(&blocks, &y30, &folds3, &model, 4).unwrap_err();
        assert!(
            error.message.contains("rank (2)")
                && error
                    .message
                    .contains("fold 2 (0-based), the lowest of the 3 folds")
                && error.message.ends_with("choose at most 2 components."),
            "{}",
            error.message
        );
    }
}
