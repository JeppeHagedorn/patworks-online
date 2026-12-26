//! What an explanation of a fitted model draws and sums up
//! (`patworks.explain`): the orders of `permutationImportance` and
//! `permutationShapley`, and their results from the scores and predictions
//! that the caller asked of the model. A model can be a JavaScript function,
//! so the predictions themselves are the caller's.
//!
//! The orders come from MATLAB's `RandStream('mt19937ar', 'Seed', s)`, one
//! stream from the first repeat to the last; how `randperm` draws, and on
//! what evidence, is in [`crate::permutation`].

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::permutation::randperm;
use crate::regressors::linalg::std_vec;

/// The row orders of `permutationImportance`, one per repeat (0-based): the
/// row whose values each row gets. Rows change places only within their block,
/// `blocks` holding one code per row; the blocks draw in the order of their
/// codes. No blocks: all rows are one.
pub fn row_orders(blocks: &[usize], repeats: usize, seed: u32) -> Vec<Vec<usize>> {
    let mut stream = Mt19937::matlab(seed);
    let count = blocks.iter().max().map_or(0, |last| last + 1);
    let mut members = vec![Vec::new(); count];
    for (row, block) in blocks.iter().enumerate() {
        members[*block].push(row);
    }
    let shuffled = |stream: &mut Mt19937| {
        let mut order = vec![0; blocks.len()];
        for rows in &members {
            for (row, from) in rows.iter().zip(randperm(stream, rows.len())) {
                order[*row] = rows[from];
            }
        }
        order
    };
    (0..repeats).map(|_| shuffled(&mut stream)).collect()
}

/// How much worse the scores are than the baseline.
pub struct Importance {
    /// Groups x repeats; positive where shuffling made the score worse.
    pub changes: Mat,
    pub mean: Vec<f64>,
    /// Over the repeats, with n - 1; 0 for one repeat.
    pub standard_deviation: Vec<f64>,
}

/// `permuted` holds the scores, groups x repeats; `maximize`: a high score is good.
pub fn importance(baseline: f64, permuted: &Mat, maximize: bool) -> Result<Importance> {
    let change = |score: &f64| {
        if maximize {
            baseline - score
        } else {
            score - baseline
        }
    };
    let changes = Mat::new(
        permuted.rows,
        permuted.cols,
        permuted.data.iter().map(change).collect(),
    )?;
    let of_groups = |of: fn(&[f64]) -> f64| (0..changes.rows).map(|g| of(changes.row(g))).collect();
    Ok(Importance {
        mean: of_groups(mean),
        standard_deviation: of_groups(std_vec),
        changes,
    })
}

/// The orders in which `permutationShapley` replaces the groups, one per
/// permutation (0-based).
pub fn group_orders(groups: usize, permutations: usize, seed: u32) -> Vec<Vec<usize>> {
    let mut stream = Mt19937::matlab(seed);
    (0..permutations)
        .map(|_| randperm(&mut stream, groups))
        .collect()
}

/// The parts of each prediction.
pub struct Shapley {
    /// Rows x groups, the mean over the permutations.
    pub values: Mat,
    /// Rows x groups, over the permutations with n - 1; 0 for one permutation.
    pub standard_deviation: Mat,
    /// Of each group, over the rows.
    pub mean_absolute: Vec<f64>,
}

/// The parts of `predictions` (one per row) from `base`, the mean prediction
/// of the background, and `means`: for every order, every row and every step
/// but the last, the mean prediction of the background with the values of the
/// row in the groups replaced so far. (After the last step nothing of the
/// background is left: that is the prediction of the row.)
pub fn shapley(
    base: f64,
    predictions: &[f64],
    orders: &[Vec<usize>],
    means: &[f64],
) -> Result<Shapley> {
    let (rows, groups) = (predictions.len(), orders.first().map_or(0, Vec::len));
    let steps = groups.saturating_sub(1);
    if rows * groups == 0 || means.len() != orders.len() * rows * steps {
        return Err(Error::new(
            "patworks:arguments:Size",
            format!(
                "{} means do not fit {} orders of {groups} groups and {rows} rows.",
                means.len(),
                orders.len()
            ),
        ));
    }
    // Of each row and group, its part in every order.
    let mut parts = vec![Vec::with_capacity(orders.len()); rows * groups];
    for (k, order) in orders.iter().enumerate() {
        for (row, prediction) in predictions.iter().enumerate() {
            let from = (k * rows + row) * steps;
            let path = means[from..from + steps].iter().chain([prediction]);
            let mut previous = base;
            for (group, current) in order.iter().zip(path) {
                let part = current - previous;
                if !current.is_finite() || !part.is_finite() {
                    return Err(overflow("The difference between two predictions"));
                }
                parts[row * groups + group].push(part);
                previous = *current;
            }
        }
    }
    let of_parts = |of: fn(&[f64]) -> f64| {
        Mat::new(
            rows,
            groups,
            parts.iter().map(|v| of(v)).collect::<Vec<_>>(),
        )
    };
    let values = of_parts(mean)?;
    if !base.is_finite() || !values.data.iter().all(|v| v.is_finite()) {
        return Err(overflow(
            "A mean of the predictions or of their differences",
        ));
    }
    let size = |group: usize| {
        (0..rows)
            .map(|row| values.row(row)[group].abs())
            .sum::<f64>()
    };
    Ok(Shapley {
        mean_absolute: (0..groups).map(|g| size(g) / rows as f64).collect(),
        standard_deviation: of_parts(std_vec)?,
        values,
    })
}

fn mean(v: &[f64]) -> f64 {
    v.iter().sum::<f64>() / v.len() as f64
}

fn overflow(what: &str) -> Error {
    Error::new(
        "patworks:explain:Numerics",
        format!("{what} is too large for a number of the computer; divide what the model predicts by a constant."),
    )
}
