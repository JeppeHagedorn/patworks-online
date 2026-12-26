//! Decision trees, forests of them and boosting, PATworks'
//! `+patworks/+internal/+trees`:
//!
//! | Module     | PATworks source                                              |
//! |------------|--------------------------------------------------------------|
//! | [`bins`]   | `binPredictors.m`: every variable in at most NumBins bins     |
//! | [`grow`]   | `growTree.m`: one CART tree (Breiman et al. 1984)             |
//! | this one   | `predictTree.m`, and the random numbers of a tree             |
//! | [`forest`] | `fitForest.m`, `regression.RandomForest`, `classification.RandomForest` (Breiman 2001) |
//! | [`boosting`] | `regression.GradientBoosting`, `classification.GradientBoosting` (Friedman 2001) |
//! | [`rounded`] | exp and ln that are the same on every machine          |
//!
//! Random numbers: PATworks gives every tree a substream of its own of
//! `RandStream('mrg32k3a', 'Seed', s)`, so that a tree depends on the seed and
//! its number alone: not on how many trees there are, nor on what is computed
//! beside it. How MATLAB seeds that generator is not published. Here tree t
//! has a stream of its own as well ([`stream`]): the Mersenne Twister started
//! from the two numbers (s, t), which NumPy makes too
//! (`RandomState([s, t])`). The draws of a seed are therefore not MATLAB's.

pub mod bins;
pub mod boosting;
pub mod forest;
pub mod grow;
pub mod rounded;

use crate::matrix::Mat;
use crate::mt19937::Mt19937;

/// `variable` of a node that is a leaf.
pub const LEAF: u32 = u32::MAX;

/// One tree, a place per node with the root first (growTree's struct). Places
/// of nodes and of variables count from 0; `variable` is [`LEAF`] in a leaf,
/// where `threshold`, `left`, `right` and `gain` are 0.
#[derive(Clone, Debug, PartialEq)]
pub struct Tree {
    /// The variable a node splits on.
    pub variable: Vec<u32>,
    /// A row goes left when its value is at most this.
    pub threshold: Vec<f64>,
    pub left: Vec<u32>,
    pub right: Vec<u32>,
    /// What a node predicts, `width` numbers each: the mean response of its
    /// rows, or the share of every class among them.
    pub value: Vec<f64>,
    pub width: usize,
    /// Rows that reached the node while the tree was grown (a row drawn twice
    /// counts twice).
    pub num_samples: Vec<u32>,
    /// By how much the split lowers the impurity: the sum of squares, or the
    /// rows times Gini or entropy.
    pub gain: Vec<f64>,
    /// 0 for the root.
    pub depth: Vec<u32>,
}

impl Tree {
    /// Number of nodes, leaves included.
    pub fn len(&self) -> usize {
        self.variable.len()
    }

    /// Never: a tree has a root.
    pub fn is_empty(&self) -> bool {
        self.variable.is_empty()
    }

    /// The leaf that a row falls into, its values given by `value_of(variable)`.
    fn leaf(&self, value_of: impl Fn(usize) -> f64) -> usize {
        let mut node = 0;
        while self.variable[node] != LEAF {
            let goes_left = value_of(self.variable[node] as usize) <= self.threshold[node];
            node = if goes_left {
                self.left[node]
            } else {
                self.right[node]
            } as usize;
        }
        node
    }

    /// What the tree says of one row.
    pub fn predict(&self, row: &[f64]) -> &[f64] {
        self.values_at(self.leaf(|j| row[j]))
    }

    /// The same with another value in the place of variable `at`.
    fn predict_with(&self, row: &[f64], at: usize, value: f64) -> &[f64] {
        self.values_at(self.leaf(|j| if j == at { value } else { row[j] }))
    }

    fn values_at(&self, node: usize) -> &[f64] {
        &self.value[node * self.width..(node + 1) * self.width]
    }

    /// The gains of its splits added up by variable, onto `sums`.
    fn add_gains(&self, sums: &mut [f64]) {
        let mut own = vec![0.0; sums.len()];
        for (variable, gain) in self.variable.iter().zip(&self.gain) {
            if *variable != LEAF {
                own[*variable as usize] += gain;
            }
        }
        for (sum, v) in sums.iter_mut().zip(own) {
            *sum += v;
        }
    }

    /// The variables it splits on, ascending, each once.
    fn variables(&self) -> Vec<usize> {
        let mut used: Vec<usize> = self
            .variable
            .iter()
            .filter(|v| **v != LEAF)
            .map(|v| *v as usize)
            .collect();
        crate::sort::sort_usize(&mut used);
        used.dedup();
        used
    }
}

/// The random numbers of tree `number` (from 1) under `seed`.
pub fn stream(seed: u32, number: usize) -> Mt19937 {
    Mt19937::init_by_array(&[seed, number as u32])
}

/// The place of the largest value, the first of equals (MATLAB's `max`).
pub(crate) fn largest(values: &[f64]) -> usize {
    let mut best = 0;
    for (k, v) in values.iter().enumerate() {
        if *v > values[best] {
            best = k;
        }
    }
    best
}

/// The mean over trees of what each says of every row, `width` numbers a row.
pub(crate) fn mean_of_trees(trees: &[Tree], x: &Mat, width: usize) -> Mat {
    let mut out = Mat::zeros(x.rows, width);
    for tree in trees {
        for i in 0..x.rows {
            for (sum, v) in out.row_mut(i).iter_mut().zip(tree.predict(x.row(i))) {
                *sum += v;
            }
        }
    }
    let count = trees.len() as f64;
    out.data.iter_mut().for_each(|v| *v /= count);
    out
}
