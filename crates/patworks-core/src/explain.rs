//! What an explanation of a fitted model draws and sums up
//! (`patworks.explain`): the orders of `permutationImportance` and
//! `permutationShapley`, the values that `partialDependence` gives a variable
//! and the bins of `accumulatedLocalEffects`, and the results from the scores
//! and predictions that the caller asked of the model. A model can be a
//! JavaScript function, so the predictions themselves are the caller's.
//!
//! The orders come from MATLAB's `RandStream('mt19937ar', 'Seed', s)`, one
//! stream from the first repeat to the last; how `randperm` draws, and on
//! what evidence, is in [`crate::permutation`].

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::permutation::randperm;
use crate::regressors::linalg::std_vec;
use crate::sort::order_by_f64_keys;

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

/// `count` (at least 2) quantiles of `values` from the least to the greatest,
/// at equal steps and each value once: the grid of `partialDependence` and the
/// edges of `accumulatedLocalEffects`. Between two sorted values the quantile
/// is on the line through them (type 7 of Hyndman and Fan). Where it falls is
/// worked out in whole numbers: a rounded place just before a value that
/// several rows share would put a second edge there, and between the two an
/// empty bin.
pub fn quantile_grid(values: &[f64], count: usize) -> Vec<f64> {
    if values.is_empty() {
        return Vec::new();
    }
    // (The sort that randperm uses too: one copy in the module.)
    let order = order_by_f64_keys(values);
    let sorted: Vec<f64> = order.into_iter().map(|k| values[k]).collect();
    let steps = count.max(2) - 1;
    let quantile = |k: usize| {
        let along = k * (sorted.len() - 1);
        let (at, rest) = (along / steps, along % steps);
        match rest {
            0 => sorted[at],
            _ => sorted[at] + rest as f64 / steps as f64 * (sorted[at + 1] - sorted[at]),
        }
    };
    let mut grid: Vec<f64> = (0..=steps).map(quantile).collect();
    grid.dedup();
    grid
}

/// The bin of each value (0-based), as MATLAB's `discretize`: from its left
/// edge up to the right one, which only the last bin holds. The edges increase
/// and cover the values.
pub fn bins(values: &[f64], edges: &[f64]) -> Vec<usize> {
    let bin = |v: &f64| edges.partition_point(|edge| edge <= v).max(1) - 1;
    values
        .iter()
        .map(|v| bin(v).min(edges.len().saturating_sub(2)))
        .collect()
}

/// The result of `accumulatedLocalEffects`, a number per bin.
pub struct LocalEffects {
    pub counts: Vec<usize>,
    pub centers: Vec<f64>,
    /// The mean change of the prediction from the left edge to the right one; NaN without rows.
    pub differences: Vec<f64>,
    /// At the centre of the bin, with mean 0 over the rows of its segment; NaN without rows.
    pub effects: Vec<f64>,
    /// Which run of bins with rows, from 1; 0 for a bin without.
    pub segments: Vec<usize>,
}

/// The effects from the predictions of every row with the variable at the left
/// (`lower`) and at the right (`upper`) edge of its bin. Runs of bins that
/// empty ones part are centred each by itself.
pub fn local_effects(
    edges: &[f64],
    bins: &[usize],
    lower: &[f64],
    upper: &[f64],
) -> Result<LocalEffects> {
    let count = edges.len().saturating_sub(1);
    if lower.len() != bins.len() || upper.len() != bins.len() || bins.iter().any(|b| *b >= count) {
        return Err(Error::new(
            "patworks:arguments:Size",
            format!(
                "{} and {} predictions do not fit {} rows in {count} bins.",
                lower.len(),
                upper.len(),
                bins.len()
            ),
        ));
    }
    let mut changes = vec![Vec::new(); count];
    for (bin, (low, high)) in bins.iter().zip(lower.iter().zip(upper)) {
        changes[*bin].push(high - low);
    }
    let mut found = LocalEffects {
        counts: changes.iter().map(Vec::len).collect(),
        centers: edges.windows(2).map(|e| e[0] / 2.0 + e[1] / 2.0).collect(),
        // (Without rows 0 / 0, which is NaN.)
        differences: changes.iter().map(|change| mean(change)).collect(),
        effects: vec![f64::NAN; count],
        segments: vec![0; count],
    };
    let (counts, differences) = (&found.counts, &found.differences);
    if (0..count).any(|bin| counts[bin] > 0 && !differences[bin].is_finite()) {
        return Err(overflow("The difference between two predictions"));
    }
    let (mut bin, mut segment) = (0, 0);
    while bin < count {
        let first = bin;
        while bin < count && counts[bin] > 0 {
            bin += 1;
        }
        if bin == first {
            bin += 1;
            continue;
        }
        segment += 1;
        let mut sum = 0.0;
        let mut middle = 0.0;
        let rows = counts[first..bin].iter().sum::<usize>() as f64;
        for k in first..bin {
            sum += differences[k];
            found.effects[k] = sum - 0.5 * differences[k];
            middle += found.effects[k] * (counts[k] as f64 / rows);
            found.segments[k] = segment;
        }
        for effect in &mut found.effects[first..bin] {
            *effect -= middle;
            if !effect.is_finite() {
                return Err(overflow("The sum of the local effects"));
            }
        }
    }
    Ok(found)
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
