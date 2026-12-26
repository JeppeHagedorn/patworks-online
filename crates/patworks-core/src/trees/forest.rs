//! `regression.RandomForest` and `classification.RandomForest` (Breiman 2001),
//! with `fitForest.m`: trees on bootstrap samples of the rows that try a few
//! variables at every split; the mean of what they say is the prediction.
//!
//! A row that a tree did not draw (about 37 % of them) is out of its bag. The
//! trees that left a row out predict it as they would a new one, which gives an
//! error of prediction without a separate cross-validation, and shows what a
//! variable is worth: by how much the error of a tree on those rows grows when
//! the variable is shuffled among them.
//!
//! Tree t draws from its stream ([`super::stream`]) the rows, then the variables of
//! every node, then the orders of the shuffles: neither the number of trees nor
//! the importance changes a tree.

use super::bins::Bins;
use super::grow::{Criterion, Grower, Settings, Target};
use super::{largest, mean_of_trees, stream, Tree};
use crate::class_metrics::Labels;
use crate::discriminant::{check_finite, check_width, native_class_labels};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::permutation::randperm;
use crate::regressors::check_xy;

/// NumPredictorsToSample.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tried {
    /// A third of the variables for a response, their square root for classes.
    Auto,
    All,
    Count(usize),
}

#[derive(Clone, Debug, PartialEq)]
pub struct ForestOptions {
    pub num_trees: usize,
    pub tried: Tried,
    pub criterion: Criterion,
    pub min_leaf: usize,
    pub max_depth: Option<usize>,
    pub max_splits: Option<usize>,
    /// Bins of every variable; `None`: a cut between any two values.
    pub num_bins: Option<usize>,
    pub bootstrap: bool,
    pub permutation_importance: bool,
    pub seed: u32,
}

impl ForestOptions {
    /// The defaults of `regression.RandomForest`.
    pub fn regression() -> ForestOptions {
        ForestOptions {
            num_trees: 100,
            tried: Tried::Auto,
            criterion: Criterion::SquaredError,
            min_leaf: 5,
            max_depth: None,
            max_splits: None,
            num_bins: Some(256),
            bootstrap: true,
            permutation_importance: false,
            seed: 2300,
        }
    }

    /// The defaults of `classification.RandomForest`.
    pub fn classification() -> ForestOptions {
        ForestOptions {
            criterion: Criterion::Gini,
            min_leaf: 1,
            ..ForestOptions::regression()
        }
    }

    fn check(&self) -> Result<()> {
        let refuse = |id, text: &str| Err(Error::new(id, text));
        if self.num_trees < 1 || self.min_leaf < 1 || self.tried == Tried::Count(0) {
            return refuse(
                "MATLAB:validators:mustBePositive",
                "NumTrees, MinLeafSize and NumPredictorsToSample must be positive whole numbers.",
            );
        }
        if self.num_bins.is_some_and(|b| b < 2) {
            return refuse(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "NumBins must be at least 2.",
            );
        }
        Ok(())
    }
}

/// What the trees learn from.
#[derive(Clone, Debug)]
enum Learned {
    Response(Vec<f64>),
    Classes(Vec<u32>, usize),
}

impl Learned {
    fn target(&self) -> Target<'_> {
        match self {
            Learned::Response(y) => Target::Response(y),
            Learned::Classes(codes, classes) => Target::Classes(codes, *classes),
        }
    }

    /// Numbers that a tree gives for a row.
    fn width(&self) -> usize {
        match self {
            Learned::Response(_) => 1,
            Learned::Classes(_, classes) => *classes,
        }
    }

    /// What it costs that a tree says `values` of row `i`: the squared error, or 1 for a wrong class.
    fn loss(&self, i: usize, values: &[f64]) -> f64 {
        match self {
            Learned::Response(y) => (values[0] - y[i]) * (values[0] - y[i]),
            Learned::Classes(codes, _) => f64::from(u8::from(largest(values) != codes[i] as usize)),
        }
    }
}

/// A forest while its trees are grown, a few at a time.
pub struct Growing {
    x: Mat,
    learned: Learned,
    options: ForestOptions,
    settings: Settings,
    bins: Bins,
    grower: Grower,
    trees: Vec<Tree>,
    in_bag: Vec<u16>,
    /// Sums over the trees that left a row out, `width` a row, and how many these are.
    left_out: Vec<f64>,
    times: Vec<u32>,
    importance: Vec<f64>,
    shuffled: Vec<f64>,
    trees_with_rows_left_out: usize,
}

impl Growing {
    /// A forest of `y` on the rows of `x`.
    pub fn regression(x: Mat, y: Vec<f64>, options: ForestOptions) -> Result<Growing> {
        check_xy(&x, &y)?;
        if x.rows < 2 {
            return Err(Error::new(
                "patworks:regression:TooFewSamples",
                "At least two calibration rows are required.",
            ));
        }
        let auto = x.cols / 3;
        Growing::new(x, Learned::Response(y), auto, options)
    }

    /// A forest of the classes in `labels`, one for each row of `x`; and those
    /// classes in order, the places that the forest speaks of.
    pub fn classification(
        x: Mat,
        labels: &Labels,
        options: ForestOptions,
    ) -> Result<(Labels, Growing)> {
        check_finite(&x)?;
        let (classes, codes) = native_class_labels(labels, x.rows)?;
        let codes = codes.into_iter().map(|c| c as u32).collect();
        let auto = (x.cols as f64).sqrt() as usize;
        let learned = Learned::Classes(codes, classes.len());
        Ok((classes, Growing::new(x, learned, auto, options)?))
    }

    fn new(x: Mat, learned: Learned, auto: usize, options: ForestOptions) -> Result<Growing> {
        options.check()?;
        let (n, p) = (x.rows, x.cols);
        let bins = Bins::new(&x, options.num_bins);
        let settings = Settings {
            criterion: options.criterion,
            min_leaf: options.min_leaf,
            max_depth: options.max_depth,
            max_splits: options.max_splits,
            tried: match options.tried {
                Tried::Auto => auto.max(1),
                Tried::All => p,
                Tried::Count(count) => count.min(p),
            },
        };
        Ok(Growing {
            grower: Grower::new(&bins, learned.target()),
            left_out: vec![0.0; n * learned.width()],
            times: vec![0; n],
            importance: vec![0.0; p],
            shuffled: vec![0.0; p],
            trees: Vec::new(),
            in_bag: Vec::new(),
            trees_with_rows_left_out: 0,
            x,
            learned,
            options,
            settings,
            bins,
        })
    }

    pub fn num_trees(&self) -> usize {
        self.options.num_trees
    }

    /// Grow up to `count` trees more; how many there are then.
    pub fn grow(&mut self, count: usize) -> usize {
        for _ in 0..count.min(self.options.num_trees - self.trees.len()) {
            self.one_tree();
        }
        self.trees.len()
    }

    fn one_tree(&mut self) {
        let (n, width) = (self.x.rows, self.learned.width());
        let mut stream = stream(self.options.seed, self.trees.len() + 1);
        let rows: Vec<u32> = if self.options.bootstrap {
            (0..n).map(|_| stream.randi(n) as u32 - 1).collect()
        } else {
            (0..n as u32).collect()
        };
        let mut drawn = vec![0u32; n];
        rows.iter().for_each(|&i| drawn[i as usize] += 1);
        let target = self.learned.target();
        let tree = self
            .grower
            .grow(&self.bins, target, rows, &self.settings, &mut stream);

        let out: Vec<usize> = (0..n).filter(|&i| drawn[i] == 0).collect();
        for &i in &out {
            let sums = &mut self.left_out[i * width..(i + 1) * width];
            for (sum, v) in sums.iter_mut().zip(tree.predict(self.x.row(i))) {
                *sum += v;
            }
            self.times[i] += 1;
        }
        self.trees_with_rows_left_out += usize::from(!out.is_empty());
        if self.options.permutation_importance && out.len() > 1 {
            let (x, learned) = (&self.x, &self.learned);
            let mean_loss = |loss_of: &dyn Fn(usize) -> f64| -> f64 {
                (0..out.len()).map(loss_of).sum::<f64>() / out.len() as f64
            };
            let own = mean_loss(&|k| learned.loss(out[k], tree.predict(x.row(out[k]))));
            for j in tree.variables() {
                let order = randperm(&mut stream, out.len());
                let with_others = mean_loss(&|k| {
                    let value = x.get(out[order[k]], j);
                    learned.loss(out[k], tree.predict_with(x.row(out[k]), j, value))
                });
                self.shuffled[j] += with_others - own;
            }
        }
        tree.add_gains(&mut self.importance);
        self.in_bag
            .extend(drawn.iter().map(|c| (*c).min(u32::from(u16::MAX)) as u16));
        self.trees.push(tree);
    }

    /// The forest, with the trees that are missing grown.
    pub fn finish(mut self) -> Forest {
        self.grow(usize::MAX);
        let (n, width) = (self.x.rows, self.learned.width());
        let count = self.trees.len() as f64;
        let class_index: Vec<Option<usize>> = match self.learned {
            Learned::Response(_) => Vec::new(),
            Learned::Classes(..) => (0..n)
                .map(|i| {
                    (self.times[i] > 0).then(|| largest(&self.left_out[i * width..(i + 1) * width]))
                })
                .collect(),
        };
        let mut oob_values = self.left_out;
        for (i, values) in oob_values.chunks_exact_mut(width).enumerate() {
            // (0 of 0 trees: NaN)
            values
                .iter_mut()
                .for_each(|v| *v /= f64::from(self.times[i]));
        }
        let counted: Vec<usize> = (0..n).filter(|&i| self.times[i] > 0).collect();
        let (mut oob_error, mut oob_r2) = (f64::NAN, f64::NAN);
        let of = counted.len() as f64;
        match &self.learned {
            _ if counted.is_empty() => {}
            Learned::Response(y) => {
                let squares: f64 = counted
                    .iter()
                    .map(|&i| (y[i] - oob_values[i]) * (y[i] - oob_values[i]))
                    .sum();
                oob_error = (squares / of).sqrt();
                if counted.len() > 1 {
                    let mean = counted.iter().map(|&i| y[i]).sum::<f64>() / of;
                    let total: f64 = counted.iter().map(|&i| (y[i] - mean) * (y[i] - mean)).sum();
                    oob_r2 = 1.0 - squares / total.max(f64::MIN_POSITIVE);
                }
            }
            Learned::Classes(codes, _) => {
                let wrong = counted
                    .iter()
                    .filter(|&&i| class_index[i] != Some(codes[i] as usize));
                oob_error = wrong.count() as f64 / of;
            }
        }
        let with_rows = self.trees_with_rows_left_out as f64;
        let mean_over = |sums: Vec<f64>, count: f64| sums.into_iter().map(|v| v / count).collect();
        Forest {
            width,
            num_features: self.x.cols,
            in_bag: self.in_bag,
            oob_values,
            oob_class: class_index,
            num_out_of_bag: counted.len(),
            oob_error,
            oob_r2,
            impurity_importance: mean_over(self.importance, count),
            permutation_importance: self
                .options
                .permutation_importance
                .then(|| mean_over(self.shuffled, with_rows)),
            num_predictors_sampled: self.settings.tried,
            num_bins: self.bins.count,
            bin_edges: self.bins.cuts,
            trees: self.trees,
        }
    }
}

/// A fitted forest, for a response or for classes.
#[derive(Clone, Debug)]
pub struct Forest {
    pub trees: Vec<Tree>,
    /// Numbers that a tree gives for a row: 1, or one for each class.
    pub width: usize,
    pub num_features: usize,
    /// How often each tree drew each row, tree after tree.
    pub in_bag: Vec<u16>,
    /// The mean over the trees that left a row out, `width` numbers a row; NaN
    /// where every tree used it.
    pub oob_values: Vec<f64>,
    /// For classes: the place of the class with the largest of these.
    pub oob_class: Vec<Option<usize>>,
    /// Rows that at least one tree left out.
    pub num_out_of_bag: usize,
    /// Their root mean squared error, or the share of wrong classes; NaN
    /// without a row that was left out.
    pub oob_error: f64,
    pub oob_r2: f64,
    /// The gains of all splits on a variable, per tree.
    pub impurity_importance: Vec<f64>,
    /// By how much the loss of a tree grows on the rows it left out when the
    /// variable is shuffled among them: mean over the trees that left rows out.
    pub permutation_importance: Option<Vec<f64>>,
    pub num_predictors_sampled: usize,
    pub num_bins: usize,
    /// `num_bins - 1` cuts of every variable, one variable after the other.
    pub bin_edges: Vec<f64>,
}

impl Forest {
    /// The mean of the trees, `width` numbers a row.
    pub fn predict(&self, x: &Mat) -> Result<Mat> {
        check_width(x, self.num_features)?;
        check_finite(x)?;
        Ok(mean_of_trees(&self.trees, x, self.width))
    }

    /// Of classes: the place of the most probable one for every row (the first
    /// of equals), and the mean class shares of the trees, rows x classes.
    pub fn classify(&self, x: &Mat) -> Result<(Vec<usize>, Mat)> {
        let shares = self.predict(x)?;
        let places = (0..x.rows).map(|i| largest(shares.row(i))).collect();
        Ok((places, shares))
    }

    /// The standard deviation of the trees' predictions of every row
    /// (`diagnostics`' TreeStd); 0 with one tree.
    pub fn tree_std(&self, x: &Mat) -> Result<Vec<f64>> {
        let mean = self.predict(x)?;
        let free = (self.trees.len() - 1).max(1) as f64;
        Ok((0..x.rows)
            .map(|i| {
                let apart = |tree: &Tree| tree.predict(x.row(i))[0] - mean.data[i];
                let squares: f64 = self.trees.iter().map(|t| apart(t) * apart(t)).sum();
                (squares / free).sqrt()
            })
            .collect())
    }
}
