//! Resampling tests of a model: the response-permutation test of a whole
//! workflow (`patworks.modelSelection.permutationTest`) and the paired
//! sign-flip test of two models' errors (`patworks.metrics.randomizationTest`,
//! van der Voet 1994).
//!
//! Both draw from MATLAB's `RandStream('mt19937ar', 'Seed', s)`
//! ([`Mt19937`]), so a seed gives PATworks' row orders and sign patterns:
//!
//! - `randperm(stream, n)` (all `n` values) is taken as
//!   `[~, p] = sort(rand(stream, 1, n))`, the algorithm of MATLAB's original
//!   `randperm.m`. MATLAB was not run; the evidence is four published
//!   outputs it reproduces (tested below), while sorting single 32-bit draws
//!   reproduces none: MATLAB's documentation, in a fresh session (whose
//!   state is `rng default`'s), `r = randperm(6)` = `6 3 5 1 2 4` and
//!   `s = rng; r = randperm(8)` = `6 3 7 8 5 1 2 4`; the MathWorks blog
//!   (2022), `rng(0); randperm(10)` = `6 3 7 8 5 1 2 4 9 10` and
//!   `rng(1); randperm(10)` = `3 6 5 7 4 8 9 1 10 2`. Larger `n` were not
//!   checked against MATLAB. `randperm(n, k)` with `k < n` is a different
//!   algorithm (the documentation's `randperm(8, 4)` is `6 4 7 3`, not the
//!   first four above), so it must not be built on this; no ported path
//!   uses it.
//! - `rand(stream, r, c)` fills its matrix column by column.
//!
//! Indices are 0-based here (PATworks' are 1-based). Group and block labels
//! are given as numbers; they are coded in order of first appearance, as
//! `unique(labels, 'stable')` does.
//!
//! The workflow itself (a cross-validation, a search) is the caller's: this
//! module draws the row orders ([`Exchangeability::draw`]), checks supplied
//! ones ([`Exchangeability::check`]) and counts the p-value ([`p_value`]).

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mt19937::Mt19937;

/// Largest number of null values a randomization test keeps (2^24, 128 MiB),
/// as for the bootstrap of `regression_statistics`.
pub const MAX_NULL_VALUES: usize = 1 << 24;

/// MATLAB's `randperm(stream, n)` as 0-based indices: the order that sorts
/// `n` draws of `rand` ascending (stable, so ties keep the earlier index).
pub fn randperm(stream: &mut Mt19937, n: usize) -> Vec<usize> {
    let draws: Vec<f64> = (0..n).map(|_| uniform(stream)).collect();
    sorted_order(&draws)
}

/// The positions that sort `keys` ascending, equal keys (-0 and 0 too) in
/// position order, as MATLAB's `sort` and `sortrows` do. A bottom-up merge
/// sort: stable, O(n log n), and much smaller in WebAssembly than the
/// standard library's sorts.
pub fn sorted_order(keys: &[f64]) -> Vec<usize> {
    let n = keys.len();
    let mut order: Vec<usize> = (0..n).collect();
    let mut merged = vec![0; n];
    let mut width = 1;
    while width < n {
        let mut start = 0;
        while start < n {
            let middle = (start + width).min(n);
            let end = (start + 2 * width).min(n);
            let (mut left, mut right) = (start, middle);
            for slot in &mut merged[start..end] {
                // The left run wins unless the right key is strictly smaller.
                let take_left =
                    left < middle && (right >= end || keys[order[right]] >= keys[order[left]]);
                if take_left {
                    *slot = order[left];
                    left += 1;
                } else {
                    *slot = order[right];
                    right += 1;
                }
            }
            start = end;
        }
        std::mem::swap(&mut order, &mut merged);
        width *= 2;
    }
    order
}

/// `rand(stream)`, not inlined (the generator's state update is large).
#[inline(never)]
fn uniform(stream: &mut Mt19937) -> f64 {
    stream.rand()
}

/// `[~, ~, codes] = unique(labels, 'stable')`, 0-based.
pub fn stable_codes(labels: &[u64]) -> Vec<usize> {
    let mut seen: Vec<u64> = Vec::new();
    labels
        .iter()
        .map(|label| match seen.iter().position(|s| s == label) {
            Some(k) => k,
            None => {
                seen.push(*label);
                seen.len() - 1
            }
        })
        .collect()
}

fn exchangeability_error(message: &str) -> Error {
    Error::new(
        "patworks:modelSelection:PermutationExchangeability",
        message,
    )
}

/// Which rows may trade responses: `resolveExchangeability` of
/// `permutationTest.m`. Whole groups move together (their rows keep their
/// order), and only within an exchangeability block.
#[derive(Clone, Debug, PartialEq)]
pub struct Exchangeability {
    /// Unit (group) code of each row.
    groups: Vec<usize>,
    /// Rows of each unit, ascending.
    unit_rows: Vec<Vec<usize>>,
    /// Block code of each unit.
    unit_blocks: Vec<usize>,
    /// The distinct block codes, ascending.
    block_values: Vec<usize>,
}

impl Exchangeability {
    /// `n` rows; `blocks` and `groups` hold one label per row (or none).
    pub fn new(n: usize, blocks: Option<&[u64]>, groups: Option<&[u64]>) -> Result<Self> {
        for labels in [blocks, groups].into_iter().flatten() {
            if labels.len() != n {
                return Err(exchangeability_error(
                    "Group/block labels must contain one finite nonmissing label per row.",
                ));
            }
        }
        let blocks = blocks.map_or_else(|| vec![0; n], stable_codes);
        let groups = groups.map_or_else(|| (0..n).collect(), stable_codes);
        let unit_count = groups.iter().max().map_or(0, |m| m + 1);
        let mut unit_rows = vec![Vec::new(); unit_count];
        for (row, unit) in groups.iter().enumerate() {
            unit_rows[*unit].push(row);
        }
        let mut unit_blocks = Vec::with_capacity(unit_count);
        for rows in &unit_rows {
            let block = blocks[rows[0]];
            if rows.iter().any(|r| blocks[*r] != block) {
                return Err(exchangeability_error(
                    "Each whole group must belong to one exchangeability block.",
                ));
            }
            unit_blocks.push(block);
        }
        // Block codes are dense (first appearance), and every block holds a row.
        let block_values: Vec<usize> = (0..blocks.iter().max().map_or(0, |m| m + 1)).collect();
        for block in &block_values {
            let mut sizes = unit_rows
                .iter()
                .zip(&unit_blocks)
                .filter(|(_, b)| *b == block)
                .map(|(rows, _)| rows.len());
            let first = sizes.next();
            if sizes.any(|size| Some(size) != first) {
                return Err(exchangeability_error(
                    "Groups exchanged within a block must have equal row counts.",
                ));
            }
        }
        Ok(Self {
            groups,
            unit_rows,
            unit_blocks,
            block_values,
        })
    }

    pub fn rows(&self) -> usize {
        self.groups.len()
    }

    /// `NumPermutationUnits`.
    pub fn num_units(&self) -> usize {
        self.unit_rows.len()
    }

    /// `NumExchangeabilityBlocks`.
    pub fn num_blocks(&self) -> usize {
        self.block_values.len()
    }

    /// One row order (`generateRows`): row `i` of the shuffled responses is
    /// row `rows[i]` of the real ones. One `randperm` per block, blocks in
    /// ascending code order.
    pub fn draw(&self, stream: &mut Mt19937) -> Vec<usize> {
        let mut rows: Vec<usize> = (0..self.rows()).collect();
        for block in &self.block_values {
            let targets: Vec<usize> = (0..self.num_units())
                .filter(|u| self.unit_blocks[*u] == *block)
                .collect();
            let order = randperm(stream, targets.len());
            for (position, target) in targets.iter().enumerate() {
                let source = targets[order[position]];
                for (k, row) in self.unit_rows[*target].iter().enumerate() {
                    rows[*row] = self.unit_rows[source][k];
                }
            }
        }
        rows
    }

    /// Check a supplied row order: a permutation of all rows
    /// (`PermutationIndices`) that moves whole groups, in their row order,
    /// within their blocks (`validateAssignments`).
    pub fn check(&self, rows: &[usize]) -> Result<()> {
        let n = self.rows();
        let mut seen = vec![false; n];
        if rows.len() != n
            || rows
                .iter()
                .any(|r| *r >= n || std::mem::replace(&mut seen[*r], true))
        {
            return Err(Error::new(
                "patworks:modelSelection:PermutationIndices",
                "Each supplied column must permute all original row indices once.",
            ));
        }
        for (target, target_rows) in self.unit_rows.iter().enumerate() {
            let source = self.groups[rows[target_rows[0]]];
            let moved = target_rows.iter().map(|r| rows[*r]);
            if self.unit_blocks[source] != self.unit_blocks[target]
                || !moved.eq(self.unit_rows[source].iter().copied())
            {
                return Err(exchangeability_error(
                    "Supplied permutations must preserve whole groups and exchangeability blocks.",
                ));
            }
        }
        Ok(())
    }
}

/// `ExtremeCount` and `PValue` of a permutation test: the shuffles at least
/// as good as the observed statistic (`>=` when larger is better, `<=`
/// otherwise; ties count), and `(1 + extreme) / (1 + N)`.
pub fn p_value(observed: f64, null: &[f64], maximize: bool) -> (usize, f64) {
    let extreme = null
        .iter()
        .filter(|v| {
            if maximize {
                **v >= observed
            } else {
                **v <= observed
            }
        })
        .count();
    (extreme, (1 + extreme) as f64 / (1 + null.len()) as f64)
}

// ------------------------------------------------------------------ randomizationTest

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Loss {
    Squared,
    Absolute,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tail {
    Both,
    Left,
    Right,
}

#[derive(Clone, Debug)]
pub struct RandomizationOptions {
    /// One label per sample naming its independent unit; `None`: every
    /// sample is its own unit.
    pub groups: Option<Vec<u64>>,
    pub loss: Loss,
    pub tail: Tail,
    /// Random sign patterns (at least 99; default 1999).
    pub num_permutations: usize,
    pub seed: u32,
}

impl Default for RandomizationOptions {
    fn default() -> Self {
        Self {
            groups: None,
            loss: Loss::Squared,
            tail: Tail::Both,
            num_permutations: 1999,
            seed: 2300,
        }
    }
}

/// What `randomizationTest` returns; one value per response.
#[derive(Clone, Debug)]
pub struct Randomization {
    pub p_value: Vec<f64>,
    /// Mean loss of B minus mean loss of A (negative favours B).
    pub difference: Vec<f64>,
    /// RMSE (squared loss) or MAE (absolute loss) of each model.
    pub score_a: Vec<f64>,
    pub score_b: Vec<f64>,
    pub num_samples: usize,
    pub num_units: usize,
    /// Sign patterns used: 2^units when `exact`.
    pub num_permutations: usize,
    pub exact: bool,
    /// Patterns x responses: the mean differences under the sign patterns.
    pub null: Mat,
}

/// A vector (one row or one column) as one column, as `columnwise` does.
fn columnwise(m: &Mat) -> Mat {
    if m.rows == 1 && m.cols > 1 {
        Mat {
            rows: m.cols,
            cols: 1,
            data: m.data.clone(),
        }
    } else {
        m.clone()
    }
}

/// Port of `patworks.metrics.randomizationTest(Y, PA, PB, ...)`: samples in
/// rows, one test per response column.
pub fn randomization_test(
    observed: &Mat,
    prediction_a: &Mat,
    prediction_b: &Mat,
    options: &RandomizationOptions,
) -> Result<Randomization> {
    for m in [observed, prediction_a, prediction_b] {
        if m.data.is_empty() {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonempty",
                "Value must not be empty.",
            ));
        }
        if !m.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Value must be finite.",
            ));
        }
    }
    if options.num_permutations < 99 {
        return Err(Error::new(
            "MATLAB:validators:mustBeGreaterThanOrEqual",
            "NumPermutations must be greater than or equal to 99.",
        ));
    }
    let y = columnwise(observed);
    let a = columnwise(prediction_a);
    let b = columnwise(prediction_b);
    if (a.rows, a.cols) != (y.rows, y.cols) || (b.rows, b.cols) != (y.rows, y.cols) {
        return Err(Error::new(
            "patworks:metrics:RandomizationSize",
            "Y, PA and PB must be vectors or matrices of the same size.",
        ));
    }
    let (n, q) = (y.rows, y.cols);
    let loss = |p: f64, t: f64| match options.loss {
        Loss::Squared => (p - t) * (p - t),
        Loss::Absolute => (p - t).abs(),
    };
    let code: Vec<usize> = match &options.groups {
        None => (0..n).collect(),
        Some(labels) => {
            if labels.len() != n {
                return Err(Error::new(
                    "patworks:metrics:RandomizationGroups",
                    format!("Groups must hold one label per sample ({n})."),
                ));
            }
            stable_codes(labels)
        }
    };
    let m = code.iter().max().map_or(0, |c| c + 1);
    if m < 2 {
        return Err(Error::new(
            "patworks:metrics:RandomizationUnits",
            format!("The test needs two or more independent units; {m} was given."),
        ));
    }
    // accumarray(code, lossB - lossA): unit sums in row order.
    let mut unit_sum = Mat::zeros(m, q);
    let mut score_a = vec![0.0; q];
    let mut score_b = vec![0.0; q];
    for (i, unit) in code.iter().enumerate() {
        for c in 0..q {
            let (la, lb) = (
                loss(a.get(i, c), y.get(i, c)),
                loss(b.get(i, c), y.get(i, c)),
            );
            unit_sum.data[unit * q + c] += lb - la;
            score_a[c] += la;
            score_b[c] += lb;
        }
    }
    let nf = n as f64;
    let statistic: Vec<f64> = (0..q)
        .map(|c| (0..m).map(|j| unit_sum.get(j, c)).sum::<f64>() / nf)
        .collect();

    let exact = m < 64 && (1u64 << m) as f64 <= options.num_permutations as f64 + 1.0;
    let patterns = if exact {
        1usize << m
    } else {
        options.num_permutations
    };
    if patterns.saturating_mul(q) > MAX_NULL_VALUES {
        return Err(Error::new(
            "patworks:metrics:InvalidOption",
            format!(
                "NumPermutations x responses may not exceed {MAX_NULL_VALUES} kept values; got {patterns} x {q}."
            ),
        ));
    }
    let mut null = Mat::zeros(patterns, q);
    let mut fill = |row: usize, signs: &mut dyn Iterator<Item = f64>| {
        let signs: Vec<f64> = signs.collect();
        for c in 0..q {
            let mut total = 0.0;
            for (j, s) in signs.iter().enumerate() {
                total += s * unit_sum.get(j, c);
            }
            null.data[row * q + c] = total / nf;
        }
    };
    if exact {
        // Pattern p flips unit j when bit j of p is set; p = 0 is observed.
        for p in 0..patterns {
            fill(p, &mut (0..m).map(|j| 1.0 - 2.0 * ((p >> j) & 1) as f64));
        }
    } else {
        let mut stream = Mt19937::matlab(options.seed);
        let block_rows = (2_000_000 / m).max(1);
        let mut first = 0;
        while first < patterns {
            let count = block_rows.min(patterns - first);
            // rand(stream, count, m) is filled column by column.
            let mut signs = vec![0.0; count * m];
            for j in 0..m {
                for i in 0..count {
                    signs[i * m + j] = if uniform(&mut stream) > 0.5 {
                        1.0
                    } else {
                        -1.0
                    };
                }
            }
            for i in 0..count {
                fill(first + i, &mut signs[i * m..(i + 1) * m].iter().copied());
            }
            first += count;
        }
    }
    // Ties with the observed value count as extreme (rounding slack).
    let mut p_value = Vec::with_capacity(q);
    for (c, &s) in statistic.iter().enumerate() {
        let slack = 1e-12 * (0..m).map(|j| unit_sum.get(j, c).abs()).sum::<f64>() / nf;
        let extreme = (0..patterns)
            .filter(|p| {
                let v = null.get(*p, c);
                match options.tail {
                    Tail::Both => v.abs() >= s.abs() - slack,
                    Tail::Left => v <= s + slack,
                    Tail::Right => v >= s - slack,
                }
            })
            .count() as f64;
        p_value.push(if exact {
            extreme / patterns as f64
        } else {
            (extreme + 1.0) / (patterns as f64 + 1.0)
        });
    }
    let finish = |sums: Vec<f64>| -> Vec<f64> {
        sums.into_iter()
            .map(|s| match options.loss {
                Loss::Squared => (s / nf).sqrt(),
                Loss::Absolute => s / nf,
            })
            .collect()
    };
    Ok(Randomization {
        p_value,
        difference: statistic,
        score_a: finish(score_a),
        score_b: finish(score_b),
        num_samples: n,
        num_units: m,
        num_permutations: patterns,
        exact,
        null,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorted_order_is_stable() {
        let keys = [3.0, -0.0, 1.0, 0.0, 3.0, -2.0, 1.0];
        assert_eq!(sorted_order(&keys), vec![5, 1, 3, 2, 6, 0, 4]);
        let many: Vec<f64> = (0..1000).map(|k| ((k * 7919) % 101) as f64).collect();
        let order = sorted_order(&many);
        for w in order.windows(2) {
            assert!(many[w[0]] < many[w[1]] || (many[w[0]] == many[w[1]] && w[0] < w[1]));
        }
    }

    #[test]
    fn randperm_reproduces_the_published_matlab_outputs() {
        // 1-based, as published; seed 0 is a fresh session (rng default).
        let published: [(u32, &[usize]); 4] = [
            // MATLAB documentation: r = randperm(6)
            (0, &[6, 3, 5, 1, 2, 4]),
            // MATLAB documentation: s = rng; r = randperm(8)
            (0, &[6, 3, 7, 8, 5, 1, 2, 4]),
            // MathWorks blog: rng(0); randperm(10)
            (0, &[6, 3, 7, 8, 5, 1, 2, 4, 9, 10]),
            // MathWorks blog: rng(1); randperm(10)
            (1, &[3, 6, 5, 7, 4, 8, 9, 1, 10, 2]),
        ];
        for (seed, expected) in published {
            let mut s = Mt19937::matlab(seed);
            let p: Vec<usize> = randperm(&mut s, expected.len())
                .iter()
                .map(|i| i + 1)
                .collect();
            assert_eq!(p, expected, "seed {seed}, n {}", expected.len());
        }
    }

    #[test]
    fn groups_move_whole_and_blocks_stay_put() {
        let ex =
            Exchangeability::new(6, Some(&[1, 1, 1, 1, 2, 2]), Some(&[7, 7, 8, 8, 9, 9])).unwrap();
        assert_eq!((ex.num_units(), ex.num_blocks()), (3, 2));
        let mut s = Mt19937::matlab(3);
        for _ in 0..20 {
            let rows = ex.draw(&mut s);
            assert_eq!(&rows[4..], &[4, 5]);
            assert!(rows[..4] == [0, 1, 2, 3] || rows[..4] == [2, 3, 0, 1]);
            ex.check(&rows).unwrap();
        }
        let id = "patworks:modelSelection:PermutationExchangeability";
        assert_eq!(ex.check(&[1, 0, 2, 3, 4, 5]).unwrap_err().id, id);
        assert_eq!(ex.check(&[4, 5, 2, 3, 0, 1]).unwrap_err().id, id);
        assert_eq!(
            ex.check(&[0, 0, 2, 3, 4, 5]).unwrap_err().id,
            "patworks:modelSelection:PermutationIndices"
        );
        assert_eq!(
            Exchangeability::new(3, None, Some(&[1, 1, 2]))
                .unwrap_err()
                .id,
            id
        );
    }

    #[test]
    fn p_value_counts_ties_and_the_observed_statistic() {
        assert_eq!(p_value(14.0, &[13.0, 10.0], true), (0, 1.0 / 3.0));
        assert_eq!(p_value(14.0, &[14.0, 10.0], true), (1, 2.0 / 3.0));
        assert_eq!(p_value(0.0, &[1.0, 0.0, 2.0], false), (1, 0.5));
    }
}
