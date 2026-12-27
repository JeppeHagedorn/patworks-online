//! `regression.GradientBoosting` and `classification.GradientBoosting`
//! (Friedman 2001, 2002): a sum of small trees, each made for what the trees
//! before it leave. One stage after another; a tree is a least-squares tree of
//! [`super::grow`].
//!
//! For a response the model starts at its mean, and the tree of a stage is
//! fitted to the residuals. For K classes there is a score of each class, whose
//! softmax are the probabilities. It starts at the logarithm of the share of the
//! class; the tree of class k is fitted to `r = 1 or 0 - p_k`, and a leaf gets
//! one Newton step, `(K - 1)/K * sum(r) / sum(|r| (1 - |r|))` (Algorithm 6). For
//! two classes one tree a stage does, on the log-odds of the second. Every leaf
//! is multiplied by the learning rate.
//!
//! With a validation fraction some rows are held out of all trees, the stages
//! end when the loss on them has not improved for `patience` stages, and those
//! up to the best are kept.
//!
//! Stage m draws its rows, and then the variables of each node, from its own
//! stream ([`super::stream`], number m + 1); the held-out rows come from number 1.

use super::bins::Bins;
use super::forest::Tried;
use super::grow::{Criterion, Grower, Settings, Target};
use super::{largest, rounded, stream, Tree};
use crate::class_metrics::Labels;
use crate::discriminant::{check_finite, check_width, native_class_labels};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::regressors::check_xy;
use crate::sampling::random_subset;
use crate::sort::sort_usize;

#[derive(Clone, Debug, PartialEq)]
pub struct BoostingOptions {
    /// Stages at most.
    pub num_trees: usize,
    /// What every leaf is multiplied by, above 0 and at most 1.
    pub learning_rate: f64,
    pub max_depth: Option<usize>,
    pub min_leaf: usize,
    pub max_splits: Option<usize>,
    /// Variables tried at each split ([`Tried::Auto`] is all of them here).
    pub tried: Tried,
    /// Share of the rows that a stage draws, without replacement.
    pub subsample: f64,
    pub num_bins: Option<usize>,
    /// Share of the rows (of each class) held out to say when to stop; 0: none.
    pub validation_fraction: f64,
    /// NumIterationsNoChange: stages without a better loss before it stops.
    pub patience: usize,
    pub seed: u32,
}

impl Default for BoostingOptions {
    fn default() -> BoostingOptions {
        BoostingOptions {
            num_trees: 100,
            learning_rate: 0.1,
            max_depth: Some(3),
            min_leaf: 1,
            max_splits: None,
            tried: Tried::All,
            subsample: 1.0,
            num_bins: Some(256),
            validation_fraction: 0.0,
            patience: 10,
            seed: 2300,
        }
    }
}

impl BoostingOptions {
    fn check(&self) -> Result<()> {
        let share = |v: f64| v > 0.0 && v <= 1.0;
        let refuse = |id, text: &str| Err(Error::new(id, text));
        if [self.num_trees, self.min_leaf, self.patience].contains(&0)
            || self.tried == Tried::Count(0)
            || [self.max_depth, self.max_splits].contains(&Some(0))
        {
            return refuse(
                "MATLAB:validators:mustBePositive",
                "NumTrees, MaxDepth, MinLeafSize, MaxNumSplits, NumPredictorsToSample and NumIterationsNoChange must be positive.",
            );
        }
        if self.num_bins.is_some_and(|b| b < 2) {
            return refuse(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "NumBins must be at least 2.",
            );
        }
        if !share(self.learning_rate) || !share(self.subsample) {
            return refuse(
                "MATLAB:validators:mustBeLessThanOrEqual",
                "LearningRate and Subsample must be above 0 and at most 1.",
            );
        }
        if !(0.0..1.0).contains(&self.validation_fraction) {
            return refuse(
                "MATLAB:validators:mustBeLessThan",
                "ValidationFraction must be at least 0 and below 1.",
            );
        }
        Ok(())
    }
}

/// What the rows are to be told apart by.
#[derive(Clone, Debug)]
enum Truth {
    Response(Vec<f64>),
    /// Places of the classes.
    Classes(Vec<u32>),
}

impl Truth {
    fn of(&self, rows: &[usize]) -> Truth {
        match self {
            Truth::Response(y) => Truth::Response(rows.iter().map(|&i| y[i]).collect()),
            Truth::Classes(codes) => Truth::Classes(rows.iter().map(|&i| codes[i]).collect()),
        }
    }
}

/// Rows with what the model says of them so far, `width` numbers a row.
struct Seen {
    x: Mat,
    truth: Truth,
    current: Vec<f64>,
}

impl Seen {
    fn new(x: Mat, truth: Truth, start: &[f64]) -> Seen {
        let current = start.repeat(x.rows);
        Seen { x, truth, current }
    }

    /// The mean squared error, or the mean of -ln(probability of the own class).
    fn loss(&self, probabilities: &[f64]) -> f64 {
        let rows = self.x.rows as f64;
        match &self.truth {
            Truth::Response(y) => {
                let squares = y.iter().zip(&self.current).map(|(y, f)| (y - f) * (y - f));
                squares.sum::<f64>() / rows
            }
            Truth::Classes(codes) => {
                let classes = probabilities.len() / codes.len();
                let own = codes.iter().zip(probabilities.chunks_exact(classes));
                let logs = own.map(|(k, p)| rounded::ln(p[*k as usize].max(f64::EPSILON)));
                -(logs.sum::<f64>() / rows)
            }
        }
    }
}

/// Scores of the classes: those of a row, or `-F/2` and `F/2` of the log-odds F.
fn class_scores(current: &[f64]) -> Vec<f64> {
    match current {
        [odds] => vec![-odds / 2.0, odds / 2.0],
        scores => scores.to_vec(),
    }
}

/// The softmax of the scores of every row, `width` numbers a row; with one, of two classes.
fn softmax(current: &[f64], width: usize) -> Vec<f64> {
    let shares = current.chunks_exact(width).flat_map(|row| {
        let mut row = class_scores(row);
        let most = row.iter().fold(f64::NEG_INFINITY, |m, v| m.max(*v));
        row.iter_mut().for_each(|v| *v = rounded::exp(*v - most));
        let sum: f64 = row.iter().sum();
        row.iter_mut().for_each(|v| *v /= sum);
        row
    });
    shares.collect()
}

/// A model while its trees are made, a few stages at a time.
pub struct Growing {
    fitted: Seen,
    held: Option<Seen>,
    validation_rows: Vec<bool>,
    options: BoostingOptions,
    settings: Settings,
    bins: Bins,
    grower: Grower,
    /// Of the classes, for the rows that are fitted.
    probabilities: Vec<f64>,
    start: Vec<f64>,
    /// Stage after stage, `start.len()` trees each.
    trees: Vec<Tree>,
    train_loss: Vec<f64>,
    validation_loss: Vec<f64>,
    best: f64,
    best_stage: usize,
    since_best: usize,
}

impl Growing {
    /// Boosting for a response `y` on the rows of `x`.
    pub fn regression(x: Mat, y: Vec<f64>, options: BoostingOptions) -> Result<Growing> {
        options.check()?;
        check_xy(&x, &y)?;
        let n = x.rows;
        if n < 2 {
            return Err(Error::new(
                "patworks:regression:TooFewSamples",
                "At least two calibration rows are required.",
            ));
        }
        let mut validation = vec![false; n];
        if options.validation_fraction > 0.0 {
            let held = (options.validation_fraction * n as f64).round() as usize;
            if held < 1 || n - held < 2 {
                return Err(Error::new(
                    "patworks:regression:ValidationFraction",
                    format!(
                        "ValidationFraction must leave at least one held-out and two fitting rows; {} of {n} rows holds out {held}.",
                        options.validation_fraction
                    ),
                ));
            }
            for row in random_subset(&mut stream(options.seed, 1), n, held) {
                validation[row] = true;
            }
        }
        let start = |truth: &Truth| match truth {
            Truth::Response(y) => vec![y.iter().sum::<f64>() / y.len() as f64],
            Truth::Classes(_) => unreachable!(),
        };
        Ok(Growing::new(
            x,
            Truth::Response(y),
            start,
            validation,
            options,
        ))
    }

    /// Boosting for the classes in `labels`, one for each row of `x`; and those
    /// classes in order, the places that the model speaks of.
    pub fn classification(
        x: Mat,
        labels: &Labels,
        options: BoostingOptions,
    ) -> Result<(Labels, Growing)> {
        options.check()?;
        check_finite(&x)?;
        let (classes, codes) = native_class_labels(labels, x.rows)?;
        let count = classes.len();
        if count < 2 {
            return Err(Error::new(
                "patworks:classification:TooFewClasses",
                "The calibration rows need at least two classes.",
            ));
        }
        let mut validation = vec![false; x.rows];
        if options.validation_fraction > 0.0 {
            // Of each class, and every class keeps at least one fitting row.
            let mut stream = stream(options.seed, 1);
            for k in 0..count {
                let members: Vec<usize> = (0..x.rows).filter(|&i| codes[i] == k).collect();
                let of = members.len();
                let held = (options.validation_fraction * of as f64).round() as usize;
                if held > 0 && held < of {
                    for place in random_subset(&mut stream, of, held) {
                        validation[members[place]] = true;
                    }
                }
            }
            if !validation.contains(&true) {
                return Err(Error::new(
                    "patworks:classification:ValidationFraction",
                    format!(
                        "ValidationFraction must hold out at least one row of a class and leave it one; {} does so for none of the {count} classes.",
                        options.validation_fraction
                    ),
                ));
            }
        }
        let start = |truth: &Truth| {
            let Truth::Classes(codes) = truth else {
                unreachable!()
            };
            let scores = initial_scores(codes, count);
            match scores[..] {
                [first, second] => vec![second - first],
                _ => scores,
            }
        };
        let codes = Truth::Classes(codes.into_iter().map(|c| c as u32).collect());
        let growing = Growing::new(x, codes, start, validation, options);
        Ok((classes, growing))
    }

    fn new(
        x: Mat,
        truth: Truth,
        start: impl Fn(&Truth) -> Vec<f64>,
        validation_rows: Vec<bool>,
        options: BoostingOptions,
    ) -> Growing {
        let part = |held: bool| {
            let rows: Vec<usize> = (0..x.rows)
                .filter(|&i| validation_rows[i] == held)
                .collect();
            (x.select_rows(&rows), truth.of(&rows))
        };
        let (start, fitted, held) = if validation_rows.contains(&true) {
            let ((x, truth), (held_x, held_truth)) = (part(false), part(true));
            let start = start(&truth);
            let held = Seen::new(held_x, held_truth, &start);
            (start.clone(), Seen::new(x, truth, &start), Some(held))
        } else {
            let start = start(&truth);
            (start.clone(), Seen::new(x, truth, &start), None)
        };
        let settings = Settings {
            criterion: Criterion::SquaredError,
            min_leaf: options.min_leaf,
            max_depth: options.max_depth,
            max_splits: options.max_splits,
            tried: match options.tried {
                Tried::Auto | Tried::All => fitted.x.cols,
                Tried::Count(count) => count.min(fitted.x.cols),
            },
        };
        let bins = Bins::new(&fitted.x, options.num_bins);
        let mut growing = Growing {
            grower: Grower::new(&bins, Target::Response(&[])),
            probabilities: Vec::new(),
            trees: Vec::new(),
            train_loss: Vec::new(),
            validation_loss: Vec::new(),
            best: f64::INFINITY,
            best_stage: 0,
            since_best: 0,
            fitted,
            held,
            validation_rows,
            options,
            settings,
            bins,
            start,
        };
        growing.probabilities = growing.probabilities_of(&growing.fitted);
        growing
    }

    /// Of the classes, for the rows of `seen`; none for a response.
    fn probabilities_of(&self, seen: &Seen) -> Vec<f64> {
        match seen.truth {
            Truth::Response(_) => Vec::new(),
            Truth::Classes(_) => softmax(&seen.current, self.start.len()),
        }
    }

    pub fn num_trees(&self) -> usize {
        self.options.num_trees
    }

    fn stopped(&self) -> bool {
        self.train_loss.len() == self.options.num_trees || self.since_best >= self.options.patience
    }

    /// Up to `count` stages more; how many there are then, and NumTrees when
    /// none is to come, also where the held-out rows ended them before.
    pub fn grow(&mut self, count: usize) -> usize {
        for _ in 0..count {
            if self.stopped() {
                break;
            }
            self.one_stage();
        }
        if self.stopped() {
            self.options.num_trees
        } else {
            self.train_loss.len()
        }
    }

    fn one_stage(&mut self) {
        let (rows, width) = (self.fitted.x.rows, self.start.len());
        let mut stream = stream(self.options.seed, self.train_loss.len() + 2);
        let draw = (self.options.subsample * rows as f64).round() as usize;
        let draw = draw.clamp(1, rows);
        let mut drawn: Vec<usize> = if draw < rows {
            random_subset(&mut stream, rows, draw)
        } else {
            (0..rows).collect()
        };
        sort_usize(&mut drawn);
        let drawn: Vec<u32> = drawn.into_iter().map(|i| i as u32).collect();
        for t in 0..width {
            let residual: Vec<f64> = match &self.fitted.truth {
                Truth::Response(y) => {
                    let said = y.iter().zip(&self.fitted.current);
                    said.map(|(y, f)| y - f).collect()
                }
                Truth::Classes(codes) => {
                    // (Of two classes the tree is that of the second.)
                    let (classes, class) = (width.max(2), if width == 1 { 1 } else { t });
                    let shares = codes.iter().zip(self.probabilities.chunks_exact(classes));
                    shares
                        .map(|(k, p)| f64::from(u8::from(*k as usize == class)) - p[class])
                        .collect()
                }
            };
            let mut tree = self.grower.grow(
                &self.bins,
                Target::Response(&residual),
                drawn.clone(),
                &self.settings,
                &mut stream,
            );
            let leaves: Vec<usize> = (0..rows)
                .map(|i| tree.leaf(|j| self.fitted.x.get(i, j)))
                .collect();
            if let Truth::Classes(_) = self.fitted.truth {
                let newton = match width {
                    1 => 1.0,
                    k => (k as f64 - 1.0) / k as f64,
                };
                let mut sums = vec![(0.0, 0.0); tree.len()];
                for &i in &drawn {
                    let (r, sum) = (residual[i as usize], &mut sums[leaves[i as usize]]);
                    sum.0 += r;
                    sum.1 += r.abs() * (1.0 - r.abs());
                }
                // (Where every probability is 0 or 1 there is nothing to divide by, and no step.)
                let step = |(up, down): (f64, f64)| match down > 1e-150 {
                    true => newton * up / down,
                    false => 0.0,
                };
                tree.value = sums.into_iter().map(step).collect();
            }
            let rate = self.options.learning_rate;
            tree.value.iter_mut().for_each(|v| *v *= rate);
            for (i, leaf) in leaves.into_iter().enumerate() {
                self.fitted.current[i * width + t] += tree.value[leaf];
            }
            if let Some(held) = &mut self.held {
                for i in 0..held.x.rows {
                    held.current[i * width + t] += tree.predict(held.x.row(i))[0];
                }
            }
            self.trees.push(tree);
        }
        self.probabilities = self.probabilities_of(&self.fitted);
        self.train_loss.push(self.fitted.loss(&self.probabilities));
        if let Some(held) = &self.held {
            let loss = held.loss(&self.probabilities_of(held));
            self.validation_loss.push(loss);
            if loss < self.best {
                self.best = loss;
                self.best_stage = self.train_loss.len();
                self.since_best = 0;
            } else {
                self.since_best += 1;
            }
        }
    }

    /// The model, with the stages that are missing made, and without those after
    /// the best where rows were held out.
    pub fn finish(mut self) -> Boosted {
        self.grow(usize::MAX);
        let kept = match self.held {
            Some(_) => self.best_stage.max(1),
            None => self.train_loss.len(),
        };
        self.trees.truncate(kept * self.start.len());
        let mut importance = vec![0.0; self.fitted.x.cols];
        for tree in &self.trees {
            tree.add_gains(&mut importance);
        }
        let initial = match &self.fitted.truth {
            Truth::Response(_) => self.start.clone(),
            Truth::Classes(codes) => initial_scores(codes, self.start.len().max(2)),
        };
        Boosted {
            trees: self.trees,
            start: self.start,
            initial,
            num_features: self.fitted.x.cols,
            num_trees_fitted: kept,
            train_loss: self.train_loss,
            validation_loss: self.validation_loss,
            validation_rows: self.validation_rows,
            impurity_importance: importance,
            num_bins: self.bins.count,
            bin_edges: self.bins.cuts,
        }
    }
}

/// The logarithms of the shares of the classes, less their mean. (Every class has a row.)
fn initial_scores(codes: &[u32], classes: usize) -> Vec<f64> {
    let mut counts = vec![0u32; classes];
    codes.iter().for_each(|k| counts[*k as usize] += 1);
    let rows = codes.len() as f64;
    let logs: Vec<f64> = counts
        .iter()
        .map(|c| rounded::ln(f64::from(*c) / rows))
        .collect();
    let mean = logs.iter().sum::<f64>() / classes as f64;
    logs.into_iter().map(|v| v - mean).collect()
}

/// A fitted model, for a response or for classes.
#[derive(Clone, Debug)]
pub struct Boosted {
    /// Stage after stage: one tree each for a response and for two classes (that
    /// of the second), else one for each class. Their leaves are multiplied by
    /// the learning rate.
    pub trees: Vec<Tree>,
    /// What a row has before the first tree, a number for each tree of a stage.
    start: Vec<f64>,
    /// The mean response (InitialPrediction), or a score of each class (InitialScores).
    pub initial: Vec<f64>,
    pub num_features: usize,
    /// Stages that are kept.
    pub num_trees_fitted: usize,
    /// After every stage, those after the best too.
    pub train_loss: Vec<f64>,
    /// The same on the rows held out; empty without them.
    pub validation_loss: Vec<f64>,
    pub validation_rows: Vec<bool>,
    /// The gains of all splits on a variable, added up over the trees kept.
    pub impurity_importance: Vec<f64>,
    pub num_bins: usize,
    /// `num_bins - 1` cuts of every variable, one variable after the other.
    pub bin_edges: Vec<f64>,
}

impl Boosted {
    /// Trees of a stage.
    pub fn width(&self) -> usize {
        self.start.len()
    }

    /// The start and the trees added up, `width` numbers a row; `after(sums)` is
    /// called with them after every stage.
    fn added(&self, x: &Mat, mut after: impl FnMut(&[f64])) -> Result<Vec<f64>> {
        check_width(x, self.num_features)?;
        check_finite(x)?;
        let width = self.width();
        let mut current = self.start.repeat(x.rows);
        for stage in self.trees.chunks_exact(width) {
            for (t, tree) in stage.iter().enumerate() {
                for i in 0..x.rows {
                    current[i * width + t] += tree.predict(x.row(i))[0];
                }
            }
            after(&current);
        }
        Ok(current)
    }

    /// Of a response: its value for every row.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        self.added(x, |_| ())
    }

    /// The predictions of a response after every stage, one stage after the other.
    pub fn predict_stages(&self, x: &Mat) -> Result<Vec<f64>> {
        let mut all = Vec::new();
        self.added(x, |sums| all.extend_from_slice(sums))?;
        Ok(all)
    }

    /// Of classes: the place of the most probable one for every row (the first of
    /// equals), the probabilities and the scores that they are the softmax of,
    /// both rows x classes.
    pub fn classify(&self, x: &Mat) -> Result<(Vec<usize>, Vec<f64>, Vec<f64>)> {
        let sums = self.added(x, |_| ())?;
        let shares = softmax(&sums, self.width());
        let places = shares.chunks_exact(self.width().max(2)).map(largest);
        let scores = sums.chunks_exact(self.width()).flat_map(class_scores);
        Ok((places.collect(), shares, scores.collect()))
    }

    /// The probabilities after every stage, one stage after the other.
    pub fn classify_stages(&self, x: &Mat) -> Result<Vec<f64>> {
        let mut all = Vec::new();
        self.added(x, |sums| all.extend(softmax(sums, self.width())))?;
        Ok(all)
    }
}
