//! Cross-validated choice of the number of PLS latent variables.
//!
//! Port of the core of `patworks.modelSelection.plsPathSearch` for one
//! preprocessing recipe with `Aggregation="pooled"`: per fold the largest
//! model is fitted once on the training rows and the smaller models are read
//! from its coefficient path, so components 1..A cost one fit per fold.
//!
//! Leakage: PLS learns its centring (and scaling) from the training rows of
//! each fold only. Row-wise preprocessing such as SNV learns nothing from
//! other samples and may be applied to the whole matrix first; anything that
//! learns from data (EMSC, column scaling, variable selection) would have to
//! be fitted inside this loop.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::metrics::{bias, r2, rmse};
use crate::pls::Pls;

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
    let num_folds = check_folds(x.rows, x.cols, y.len(), fold_ids, max_components)?;
    let full = x.clone();
    run_folds(
        y,
        fold_ids,
        num_folds,
        max_components,
        scale,
        &mut |train, test| Ok((x.select_rows(train), x.select_rows(test))),
        &full,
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

/// The fold loop shared by every cross-validation: `prepare(train, test)`
/// returns the training and held-out rows as the model sees them (for a
/// pipeline: preprocessing fitted on the training rows alone); `full` is all
/// rows prepared the same way, for RMSEC.
pub(crate) fn run_folds(
    y: &[f64],
    fold_ids: &[usize],
    num_folds: usize,
    max_components: usize,
    scale: bool,
    prepare: &mut dyn FnMut(&[usize], &[usize]) -> Result<(Mat, Mat)>,
    full: &Mat,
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
        let model = Pls::fit(&x_train, &y_train, max_components, scale)?;
        let predictions = model.predict_all_components(&x_test)?;
        for a in 0..max_components {
            let row = predictions.row(a);
            for (k, i) in test.iter().enumerate() {
                oof.data[a * n + i] = row[k];
            }
            fold_rmse.data[fold * max_components + a] = rmse(&y_test, row);
        }
    }

    let model = Pls::fit(full, y, max_components, scale)?;
    let fitted = model.predict_all_components(full)?;
    let rmsecv: Vec<f64> = (0..max_components).map(|a| rmse(y, oof.row(a))).collect();
    let rmsec = (0..max_components)
        .map(|a| rmse(y, fitted.row(a)))
        .collect();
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
}
