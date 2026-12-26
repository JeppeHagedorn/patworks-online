//! `growTree.m`: one binary tree on binned variables (CART; Breiman et al.
//! 1984), node after node in the order they are made.
//!
//! At every node the rows are counted per bin of every variable that is tried,
//! and each boundary between two bins is a split to consider: rows go left when
//! their bin is at most b. What a split gains:
//!
//! - regression: the fall of the sum of squares, with the node's mean taken off
//!   first, `S_left^2 * n / (n_left * n_right)`;
//! - classification: the fall of rows times Gini or rows times entropy.
//!
//! The largest gain wins, and of equal gains the first: variables in the order
//! they are tried (that of the draw, where only some are), then the lower cut.
//! It must be more than 1e-12 of the node's sum of squares, or 1e-10 of its
//! rows. A node stays a leaf when its rows are all of one value or class, when
//! no split leaves `min_leaf` rows on both sides, at the largest depth, or when
//! the tree has all its splits.
//!
//! The sums are made as PATworks makes them, row by row within a bin and then
//! bin by bin. That matters where many variables part the rows in the same way,
//! as neighbouring wavelengths do: their gains are equal but for rounding, and
//! rounding then says which is the first. For entropy that takes logarithms
//! that are the same everywhere ([`CountLogs`]).

use super::bins::Bins;
use super::{Tree, LEAF};
use crate::mt19937::Mt19937;

/// SplitCriterion.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Criterion {
    SquaredError,
    Gini,
    Entropy,
}

/// What a tree is to say of every row of the data.
#[derive(Clone, Copy, Debug)]
pub enum Target<'a> {
    Response(&'a [f64]),
    /// Places of the classes, and how many there are.
    Classes(&'a [u32], usize),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    /// Of two [`Target::Classes`] settings; a response has the squared error.
    pub criterion: Criterion,
    /// Fewest rows on either side of a split.
    pub min_leaf: usize,
    /// Depth of the deepest leaf at most (the root has 0); `None`: no limit.
    pub max_depth: Option<usize>,
    /// Splits of the tree at most; `None`: no limit.
    pub max_splits: Option<usize>,
    /// Variables tried at each node, drawn without replacement when they are
    /// fewer than all.
    pub tried: usize,
}

/// A split that was found: its gain, the bin that is the last on the left, and
/// the place of its variable among those tried.
struct Split {
    gain: f64,
    bin: usize,
    at: usize,
}

/// Grows trees on the same bins; it keeps its working space between them.
pub struct Grower {
    /// Rows of the node per bin; per class within it, for classes.
    rows_in: Vec<u32>,
    /// Sum of the centred response per bin.
    sum_in: Vec<f64>,
    /// A bit for every bin that has rows of the node.
    filled: Vec<u64>,
    centred: Vec<f64>,
    /// 0..p, in this order between two draws.
    variables: Vec<u32>,
    swaps: Vec<usize>,
    tried: Vec<u32>,
    aside: Vec<u32>,
    logs: CountLogs,
}

/// `c * ln(c)` of the counts from 0 (0 of 0 and 1), with ln(c) rounded to the
/// nearest double. The logarithm of a platform is a unit off in the last place
/// for some counts, for others in the browser than on this machine: enough to
/// choose another of two splits that part the classes in the same way, one the
/// other way round.
#[derive(Default)]
struct CountLogs {
    of: Vec<f64>,
    /// ln of the last count, in units of 2^-120.
    last: u128,
}

impl CountLogs {
    /// Up to `count`: ln(c) - ln(c - 1) = 2 (z + z^3/3 + z^5/5 + ...), z = 1 / (2c - 1).
    fn reach(&mut self, count: usize) {
        const ONE: u128 = 1 << 120;
        for c in self.of.len()..=count {
            if c > 1 {
                let below = 2 * c as u128 - 1;
                let (mut power, mut k) = (2 * ONE / below, 1);
                while power > 0 {
                    self.last += power / k;
                    power /= below * below;
                    k += 2;
                }
            }
            self.of.push(c as f64 * (self.last as f64 / ONE as f64));
        }
    }
}

impl Grower {
    pub fn new(bins: &Bins, target: Target) -> Grower {
        let width = match target {
            Target::Response(_) => 1,
            Target::Classes(_, classes) => classes,
        };
        Grower {
            rows_in: vec![0; bins.count * width],
            sum_in: vec![0.0; bins.count],
            filled: vec![0; bins.count.div_ceil(64)],
            centred: Vec::new(),
            variables: (0..bins.cols as u32).collect(),
            swaps: Vec::new(),
            tried: Vec::new(),
            aside: Vec::new(),
            logs: CountLogs::default(),
        }
    }

    /// One tree on `rows` (places of rows of the data, one drawn twice stands
    /// twice). `stream` gives the variables tried at each node.
    pub fn grow(
        &mut self,
        bins: &Bins,
        target: Target,
        mut rows: Vec<u32>,
        settings: &Settings,
        stream: &mut Mt19937,
    ) -> Tree {
        let width = match target {
            Target::Response(_) => 1,
            Target::Classes(_, classes) => classes,
        };
        let mut tree = Tree {
            variable: vec![LEAF],
            threshold: vec![0.0],
            left: vec![0],
            right: vec![0],
            value: Vec::new(),
            width,
            num_samples: Vec::new(),
            gain: vec![0.0],
            depth: vec![0],
        };
        if settings.criterion == Criterion::Entropy {
            self.logs.reach(rows.len());
        }
        // The rows of node k are rows[spans[k]]; a split parts them in place, each side in its order.
        let mut spans = vec![(0, rows.len())];
        let mut splits = 0;
        let mut node = 0;
        while node < spans.len() {
            let (start, end) = spans[node];
            let members = &mut rows[start..end];
            let count = members.len();
            tree.num_samples.push(count as u32);
            let pure = match target {
                Target::Response(y) => {
                    let sum: f64 = members.iter().map(|&i| y[i as usize]).sum();
                    tree.value.push(sum / count as f64);
                    members
                        .iter()
                        .all(|&i| y[i as usize] == y[members[0] as usize])
                }
                Target::Classes(class, _) => {
                    let mut tally = vec![0u32; width];
                    members
                        .iter()
                        .for_each(|&i| tally[class[i as usize] as usize] += 1);
                    tree.value
                        .extend(tally.iter().map(|c| f64::from(*c) / count as f64));
                    tally.iter().any(|c| *c as usize == count)
                }
            };
            let depth = tree.depth[node];
            if pure
                || settings.max_splits.is_some_and(|most| splits >= most)
                || settings
                    .max_depth
                    .is_some_and(|most| depth as usize >= most)
                || count / 2 < settings.min_leaf
            {
                node += 1;
                continue;
            }
            self.draw(bins.cols, settings.tried, stream);
            let found = match target {
                Target::Response(y) => {
                    let mean = tree.value[node];
                    self.centred.clear();
                    self.centred
                        .extend(members.iter().map(|&i| y[i as usize] - mean));
                    self.regression_split(bins, members, settings.min_leaf)
                }
                Target::Classes(class, _) => {
                    self.class_split(bins, class, width, members, settings)
                }
            };
            if let Some(Split { gain, bin, at }) = found {
                let variable = self.tried[at] as usize;
                let codes = bins.of(variable);
                self.aside.clear();
                let mut middle = 0;
                for k in 0..count {
                    let row = members[k];
                    if codes[row as usize] as usize <= bin {
                        members[middle] = row;
                        middle += 1;
                    } else {
                        self.aside.push(row);
                    }
                }
                members[middle..].copy_from_slice(&self.aside);
                splits += 1;
                tree.variable[node] = variable as u32;
                tree.threshold[node] = bins.cut(variable, bin);
                tree.gain[node] = gain;
                tree.left[node] = spans.len() as u32;
                tree.right[node] = spans.len() as u32 + 1;
                spans.push((start, start + middle));
                spans.push((start + middle, end));
                for _ in 0..2 {
                    tree.variable.push(LEAF);
                    tree.threshold.push(0.0);
                    tree.left.push(0);
                    tree.right.push(0);
                    tree.gain.push(0.0);
                    tree.depth.push(depth + 1);
                }
            }
            node += 1;
        }
        tree
    }

    /// The variables to try into `tried`: all in their order, or `count` of
    /// them in the order drawn (the first steps of a Fisher-Yates shuffle, one
    /// uniform number each).
    fn draw(&mut self, cols: usize, count: usize, stream: &mut Mt19937) {
        self.tried.clear();
        if count >= cols {
            self.tried.extend(0..cols as u32);
            return;
        }
        self.swaps.clear();
        for k in 0..count {
            let other = k + stream.randi(cols - k) - 1;
            self.variables.swap(k, other);
            self.swaps.push(other);
        }
        self.tried.extend_from_slice(&self.variables[..count]);
        // Back to 0..p, so that a node's draw is a function of its own numbers alone.
        for (k, &other) in self.swaps.iter().enumerate().rev() {
            self.variables.swap(k, other);
        }
    }

    fn regression_split(&mut self, bins: &Bins, members: &[u32], min_leaf: usize) -> Option<Split> {
        let count = members.len();
        let total: f64 = self.centred.iter().map(|v| v * v).sum();
        let mut best = Split {
            gain: f64::NEG_INFINITY,
            bin: 0,
            at: 0,
        };
        for (at, &variable) in self.tried.iter().enumerate() {
            let codes = bins.of(variable as usize);
            for (&row, v) in members.iter().zip(&self.centred) {
                let bin = codes[row as usize] as usize;
                self.rows_in[bin] += 1;
                self.sum_in[bin] += v;
                self.filled[bin / 64] |= 1 << (bin % 64);
            }
            let (mut left, mut sum) = (0usize, 0.0);
            for (word, bits) in self.filled.iter_mut().enumerate() {
                while *bits != 0 {
                    let bin = word * 64 + bits.trailing_zeros() as usize;
                    *bits &= *bits - 1;
                    left += self.rows_in[bin] as usize;
                    sum += self.sum_in[bin];
                    self.rows_in[bin] = 0;
                    self.sum_in[bin] = 0.0;
                    let right = count - left;
                    if left >= min_leaf && right >= min_leaf {
                        let gain = sum * sum * count as f64 / (left as f64 * right as f64);
                        if gain > best.gain {
                            best = Split { gain, bin, at };
                        }
                    }
                }
            }
        }
        (best.gain > 1e-12 * total).then_some(best)
    }

    fn class_split(
        &mut self,
        bins: &Bins,
        class: &[u32],
        classes: usize,
        members: &[u32],
        settings: &Settings,
    ) -> Option<Split> {
        let count = members.len();
        let rows = count as f64;
        let mut totals = vec![0u32; classes];
        for &row in members {
            totals[class[row as usize] as usize] += 1;
        }
        let gini = settings.criterion == Criterion::Gini;
        let logs = &self.logs.of;
        let squares =
            |counts: &[u32]| -> f64 { counts.iter().map(|c| f64::from(*c) * f64::from(*c)).sum() };
        let log_sum = |counts: &[u32]| -> f64 { counts.iter().map(|c| logs[*c as usize]).sum() };
        let parent = if gini {
            squares(&totals) / rows
        } else {
            logs[count] - log_sum(&totals)
        };
        let mut best = Split {
            gain: f64::NEG_INFINITY,
            bin: 0,
            at: 0,
        };
        let mut on_left = vec![0u32; classes];
        let mut on_right = vec![0u32; classes];
        for (at, &variable) in self.tried.iter().enumerate() {
            let codes = bins.of(variable as usize);
            for &row in members {
                let bin = codes[row as usize] as usize;
                self.rows_in[bin * classes + class[row as usize] as usize] += 1;
                self.filled[bin / 64] |= 1 << (bin % 64);
            }
            let mut left = 0usize;
            on_left.fill(0);
            on_right.copy_from_slice(&totals);
            for (word, bits) in self.filled.iter_mut().enumerate() {
                while *bits != 0 {
                    let bin = word * 64 + bits.trailing_zeros() as usize;
                    *bits &= *bits - 1;
                    let own = &mut self.rows_in[bin * classes..(bin + 1) * classes];
                    for ((l, r), c) in on_left.iter_mut().zip(&mut on_right).zip(own) {
                        *l += *c;
                        *r -= *c;
                        left += *c as usize;
                        *c = 0;
                    }
                    let right = count - left;
                    if left >= settings.min_leaf && right >= settings.min_leaf {
                        let gain = if gini {
                            squares(&on_left) / left as f64 + squares(&on_right) / right as f64
                                - parent
                        } else {
                            parent
                                - (logs[left] - log_sum(&on_left))
                                - (logs[right] - log_sum(&on_right))
                        };
                        if gain > best.gain {
                            best = Split { gain, bin, at };
                        }
                    }
                }
            }
        }
        (best.gain > 1e-10 * rows).then_some(best)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::{LN_10, LN_2};

    #[test]
    fn the_logarithms_of_counts_are_rounded_to_the_nearest_double() {
        let mut logs = CountLogs::default();
        logs.reach(7);
        logs.reach(20_000);
        assert_eq!(logs.of[..3], [0.0, 0.0, 2.0 * LN_2]);
        assert_eq!(logs.of[10], 10.0 * LN_10);
        for (c, own) in logs.of.iter().enumerate().skip(2) {
            let platform = c as f64 * (c as f64).ln();
            assert!((own - platform).abs() <= 4.0 * f64::EPSILON * own, "{c}");
        }
    }
}
