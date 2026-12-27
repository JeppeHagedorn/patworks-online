//! `patworks.decomposition.TSNE`: exact t-SNE (van der Maaten and Hinton 2008).
//!
//! Each sample gets a Gaussian around it, as wide as makes the entropy of the
//! probabilities of the others the logarithm of the perplexity (bisection on
//! beta = 1 / (2 width^2), to 1e-7 in at most 80 halvings). The probabilities
//! are made symmetric, and the map is moved by gradient descent with momentum
//! and a gain per coordinate so that Student-t probabilities in the map come
//! close to them (Kullback-Leibler divergence, "KL"). The first
//! `exaggeration_iterations` pull the neighbours together `early_exaggeration`
//! times as hard; after them the map of the lowest KL is kept.
//!
//! From the PCA start (the default) no random number is drawn: the descent is
//! PATworks', from PCA scores whose signs are this port's, so the map can be a
//! mirror image of PATworks'. Rounding grows over hundreds of steps, and maps
//! of two machines may drift apart in the end. The random start takes other
//! normal numbers than MATLAB's `randn`.
//!
//! P and the map's kernel are symmetric and stored once per pair: 8 n^2 bytes
//! together. PATworks' count of its own workspace, against which `MaxMemoryMB`
//! is held here too so that both refuse the same data, is 12 times that.

use crate::augment::RandomState;
use crate::embedding::{
    center, checked_distance, normalize, random_layout, Progress, MEMORY_ID, SCALE_ID,
};
use crate::error::{Error, Result};
use crate::matrix::{norm, Mat};
use crate::pca::{decompose, Route};
use crate::regressors::linalg::std_vec;

#[derive(Clone, Debug)]
pub struct TsneOptions {
    pub num_components: usize,
    pub perplexity: f64,
    pub max_iterations: usize,
    pub learning_rate: f64,
    pub early_exaggeration: f64,
    pub exaggeration_iterations: usize,
    pub min_gradient_norm: f64,
    pub seed: u32,
    /// Start from random numbers, not from the PCA scores.
    pub random_start: bool,
    pub standardize: bool,
    pub max_memory_mb: f64,
}

impl Default for TsneOptions {
    fn default() -> Self {
        Self {
            num_components: 2,
            perplexity: 30.0,
            max_iterations: 1000,
            learning_rate: 200.0,
            early_exaggeration: 12.0,
            exaggeration_iterations: 250,
            min_gradient_norm: 1e-7,
            seed: 0,
            random_start: false,
            standardize: false,
            max_memory_mb: 512.0,
        }
    }
}

/// Symmetric numbers of n samples without a diagonal, once per pair:
/// (0, 1), (0, 2), ..., (1, 2), ...
fn pair(n: usize, i: usize, j: usize) -> usize {
    debug_assert!(i < j && j < n);
    i * (2 * n - i - 1) / 2 + j - i - 1
}

/// The joint probabilities, which sum to 1 over both orders of every pair.
#[derive(Clone, Debug)]
struct Affinities {
    p: Vec<f64>,
    /// Sum of P log P over both orders.
    p_log_p: f64,
}

impl Affinities {
    /// PATworks' `tsneObjective`: KL of the map `y`, and its gradient with P
    /// weighted by `exaggeration`. `kernel`: working memory, one number a pair.
    fn objective(
        &self,
        y: &Mat,
        exaggeration: f64,
        kernel: &mut Vec<f64>,
        gradient: Option<&mut Mat>,
    ) -> Result<f64> {
        match y.cols {
            2 => self.objective_in::<2>(y, exaggeration, kernel, gradient),
            _ => self.objective_in::<0>(y, exaggeration, kernel, gradient),
        }
    }

    /// `D`: the dimension of the map where it is known in advance (faster), or 0.
    fn objective_in<const D: usize>(
        &self,
        y: &Mat,
        exaggeration: f64,
        kernel: &mut Vec<f64>,
        gradient: Option<&mut Mat>,
    ) -> Result<f64> {
        let d = if D > 0 { D } else { y.cols };
        kernel.resize(self.p.len(), 0.0);
        let mut pairs = kernel.iter_mut();
        let mut total = 0.0;
        let mut finite = true;
        let mut rest = &y.data[..];
        while rest.len() > d {
            let (own, others) = rest.split_at(d);
            for (other, slot) in others.chunks_exact(d).zip(&mut pairs) {
                let mut squared = 0.0;
                for c in 0..d {
                    let delta = own[c] - other[c];
                    squared += delta * delta;
                }
                finite &= squared < f64::INFINITY;
                *slot = 1.0 / (1.0 + squared);
                total += *slot;
            }
            rest = others;
        }
        if !finite {
            return Err(Error::new(
                SCALE_ID,
                "Squared distances in the map exceed the largest number there is; reduce LearningRate.",
            ));
        }
        let total = 2.0 * total;
        let mut p_log_q = 0.0;
        for (p, k) in self.p.iter().zip(&*kernel) {
            if *p > 0.0 {
                p_log_q += p * (k / total).max(f64::MIN_POSITIVE).ln();
            }
        }
        if let Some(gradient) = gradient {
            gradient.data.fill(0.0);
            let mut pairs = self.p.iter().zip(&*kernel);
            let mut rest = &y.data[..];
            let mut slopes = &mut gradient.data[..];
            while rest.len() > d {
                let (own, others) = rest.split_at(d);
                let (slope, others_slopes) = slopes.split_at_mut(d);
                let both = others
                    .chunks_exact(d)
                    .zip(others_slopes.chunks_exact_mut(d));
                for ((other, other_slope), (p, k)) in both.zip(&mut pairs) {
                    let weight = 4.0 * (exaggeration * p - k / total) * k;
                    for c in 0..d {
                        let force = weight * (own[c] - other[c]);
                        slope[c] += force;
                        other_slope[c] -= force;
                    }
                }
                rest = others;
                slopes = others_slopes;
            }
        }
        Ok(self.p_log_p - 2.0 * p_log_q)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Stage {
    Distances,
    Widths,
    Descent,
    Done,
}

/// A t-SNE on its way (`step`), and the map once it is done.
#[derive(Clone, Debug)]
pub struct Tsne {
    options: TsneOptions,
    n: usize,
    stage: Stage,
    /// Rows, or steps of the descent, that are done.
    done: usize,
    /// The centred (scaled) rows, until the map has its start.
    rows: Mat,
    pub mean: Vec<f64>,
    pub scale: Vec<f64>,
    /// PATworks' count of the memory it would take, in MiB.
    pub estimated_mb: f64,
    /// Squared distances of the pairs, until the widths are found.
    squared: Vec<f64>,
    affinities: Affinities,
    /// Entropy of each sample's own probabilities; exp of it is the
    /// perplexity that was reached.
    pub conditional_entropy: Vec<f64>,
    /// Whether it came within 1e-5 of log(perplexity). It cannot where more
    /// samples than that are equally near.
    pub entropy_converged: Vec<bool>,
    /// Width of each sample's Gaussian.
    pub bandwidths: Vec<f64>,
    kernel: Vec<f64>,
    y: Mat,
    gradient: Mat,
    next_gradient: Mat,
    gains: Vec<f64>,
    velocity: Vec<f64>,
    exaggeration_iterations: usize,
    pub embedding: Mat,
    pub initial_kl_divergence: f64,
    pub kl_divergence: f64,
    /// KL after each step.
    pub cost_history: Vec<f64>,
    pub termination_reason: &'static str,
}

fn sign(v: f64) -> i32 {
    i32::from(v > 0.0) - i32::from(v < 0.0)
}

impl Tsne {
    pub fn new(x: &Mat, options: &TsneOptions) -> Result<Self> {
        let o = options.clone();
        let (n, d) = (x.rows, o.num_components);
        if n < 4 || d < 1 || d >= n {
            return Err(Error::new(
                "patworks:decomposition:TooFewSamples",
                format!("t-SNE needs at least four samples and fewer coordinates than samples; got {n} samples and NumComponents {d}."),
            ));
        }
        if !(o.perplexity > 1.0 && o.perplexity < n as f64) {
            return Err(Error::new(
                "patworks:decomposition:InvalidPerplexity",
                format!("Perplexity, the number of neighbours, must be above 1 and smaller than the number of samples ({n}); got {}.", o.perplexity),
            ));
        }
        let estimated = 8.0
            * (12.0 * (n as f64).powi(2)
                + 4.0 * x.data.len() as f64
                + 8.0 * (n * d) as f64
                + o.max_iterations as f64);
        let estimated_mb = estimated / 1048576.0;
        if estimated_mb > o.max_memory_mb {
            return Err(Error::new(
                MEMORY_ID,
                format!("Exact t-SNE of {n} samples is counted as {estimated_mb:.1} MiB of memory, above MaxMemoryMB = {}, and its time grows with the square of their number: take fewer samples, or UMAP, or raise MaxMemoryMB.", o.max_memory_mb),
            ));
        }
        let (rows, mean, scale) = normalize(x, o.standardize)?;
        let empty = || Mat::zeros(0, d);
        Ok(Self {
            exaggeration_iterations: o
                .exaggeration_iterations
                .min(o.max_iterations.saturating_sub(1)),
            options: o,
            n,
            stage: Stage::Distances,
            done: 0,
            rows,
            mean,
            scale,
            estimated_mb,
            squared: Vec::with_capacity(n * (n - 1) / 2),
            affinities: Affinities {
                p: Vec::new(),
                p_log_p: 0.0,
            },
            conditional_entropy: Vec::with_capacity(n),
            entropy_converged: Vec::with_capacity(n),
            bandwidths: Vec::with_capacity(n),
            kernel: Vec::new(),
            y: empty(),
            gradient: empty(),
            next_gradient: empty(),
            gains: Vec::new(),
            velocity: Vec::new(),
            embedding: empty(),
            initial_kl_divergence: f64::NAN,
            kl_divergence: f64::INFINITY,
            cost_history: Vec::new(),
            termination_reason: "",
        })
    }

    /// The whole of it at once.
    pub fn fit(x: &Mat, options: &TsneOptions) -> Result<Self> {
        let mut run = Self::new(x, options)?;
        while !run.step(f64::INFINITY)? {}
        Ok(run)
    }

    pub fn progress(&self) -> Progress {
        let (stage, total) = match self.stage {
            Stage::Distances => ("distances", self.n),
            Stage::Widths => ("neighbours", self.n),
            _ => ("map", self.options.max_iterations),
        };
        Progress {
            stage,
            done: self.done,
            total,
        }
    }

    /// Go on for about `work` multiplications, or to the end of a stage;
    /// true when the map is ready.
    pub fn step(&mut self, work: f64) -> Result<bool> {
        let n = self.n;
        let mut spent = 0.0;
        match self.stage {
            Stage::Distances => {
                while self.done < n && spent < work {
                    let i = self.done;
                    for j in i + 1..n {
                        self.squared
                            .push(checked_distance(self.rows.row(i), self.rows.row(j))?);
                    }
                    spent += ((n - i) * self.rows.cols) as f64;
                    self.done += 1;
                }
                if self.done == n {
                    self.affinities.p = vec![0.0; self.squared.len()];
                    self.go_on(Stage::Widths);
                }
            }
            Stage::Widths => {
                while self.done < n && spent < work {
                    spent += self.find_width(self.done);
                    self.done += 1;
                }
                if self.done == n {
                    self.squared = Vec::new();
                    self.finish_affinities();
                    self.start()?;
                    self.go_on(Stage::Descent);
                }
            }
            Stage::Descent => {
                while self.stage != Stage::Done && spent < work {
                    self.descend()?;
                    // (a pair costs a division and a logarithm beside the rest)
                    spent += 20.0 * (n * n) as f64;
                }
            }
            Stage::Done => {}
        }
        Ok(self.stage == Stage::Done)
    }

    fn go_on(&mut self, stage: Stage) {
        self.stage = stage;
        self.done = 0;
    }

    /// The Gaussian of sample i, its probabilities added to P. Returns the work.
    fn find_width(&mut self, i: usize) -> f64 {
        let n = self.n;
        let mut distance = Vec::with_capacity(n - 1);
        distance.extend((0..i).map(|j| self.squared[pair(n, j, i)]));
        if i + 1 < n {
            let first = pair(n, i, i + 1);
            distance.extend_from_slice(&self.squared[first..first + n - i - 1]);
        }
        let nearest = distance.iter().fold(f64::INFINITY, |m, v| m.min(*v));
        distance.iter_mut().for_each(|v| *v -= nearest);

        let target = self.options.perplexity.ln();
        let mut weights = vec![0.0; n - 1];
        let (mut beta, mut lower, mut upper) = (1.0, 0.0, f64::INFINITY);
        let mut entropy = 0.0;
        let mut rounds = 0;
        for _ in 0..80 {
            rounds += 1;
            // With w = exp(-beta d) and their sum s, the entropy of w / s is
            // log s + beta sum(w d) / s.
            let (mut sum, mut moment) = (0.0, 0.0);
            for (w, v) in weights.iter_mut().zip(&distance) {
                *w = (-beta * v).exp();
                if *w > 0.0 {
                    sum += *w;
                    moment += *w * v;
                }
            }
            weights.iter_mut().for_each(|w| *w /= sum);
            entropy = sum.ln() + beta * moment / sum;
            let delta: f64 = entropy - target;
            if delta.abs() < 1e-7 {
                break;
            }
            if delta > 0.0 {
                lower = beta;
                beta = if upper == f64::INFINITY {
                    2.0 * beta
                } else {
                    (beta + upper) / 2.0
                };
            } else {
                upper = beta;
                beta = (beta + lower) / 2.0;
            }
        }
        for (k, w) in weights.iter().enumerate() {
            let at = if k < i {
                pair(n, k, i)
            } else {
                pair(n, i, k + 1)
            };
            self.affinities.p[at] += w;
        }
        self.conditional_entropy.push(entropy);
        self.entropy_converged.push((entropy - target).abs() < 1e-5);
        self.bandwidths.push((1.0 / (2.0 * beta)).sqrt());
        (20 * rounds * n) as f64
    }

    fn finish_affinities(&mut self) {
        let p = &mut self.affinities.p;
        let twice = 2.0 * self.n as f64;
        p.iter_mut().for_each(|v| *v /= twice);
        let total = 2.0 * p.iter().sum::<f64>();
        p.iter_mut().for_each(|v| *v /= total);
        let positive = p.iter().filter(|v| **v > 0.0);
        self.affinities.p_log_p = 2.0 * positive.map(|v| v * v.ln()).sum::<f64>();
    }

    /// The map before the first step: spread 1e-4 along its first coordinate.
    fn start(&mut self) -> Result<()> {
        let (n, d) = (self.n, self.options.num_components);
        let mut stream = RandomState::new(self.options.seed);
        let rows = std::mem::replace(&mut self.rows, Mat::zeros(0, 0));
        let mut y = if self.options.random_start {
            random_layout(&mut stream, n, d)
        } else {
            let scores = pca_scores(rows, d);
            let spread = |j| std_vec(&scores.column(j));
            if (0..d).map(spread).fold(0.0, f64::max) <= f64::EPSILON {
                random_layout(&mut stream, n, d)
            } else {
                scores
            }
        };
        let spread = std_vec(&y.column(0)).max(f64::EPSILON);
        y.data.iter_mut().for_each(|v| *v = 1e-4 * *v / spread);
        center(&mut y);
        let exaggeration = if self.exaggeration_iterations > 0 {
            self.options.early_exaggeration
        } else {
            1.0
        };
        self.gradient = Mat::zeros(n, d);
        self.next_gradient = Mat::zeros(n, d);
        self.initial_kl_divergence = self.affinities.objective(
            &y,
            exaggeration,
            &mut self.kernel,
            Some(&mut self.gradient),
        )?;
        self.gains = vec![1.0; n * d];
        self.velocity = vec![0.0; n * d];
        self.embedding = y.clone();
        self.y = y;
        Ok(())
    }

    /// One step of the descent.
    fn descend(&mut self) -> Result<()> {
        let o = &self.options;
        self.done += 1;
        let iteration = self.done;
        let momentum = if iteration > 250 { 0.8 } else { 0.5 };
        let state = self.gains.iter_mut().zip(&mut self.velocity);
        for ((gain, velocity), slope) in state.zip(&self.gradient.data) {
            *gain = if sign(*slope) != sign(*velocity) {
                *gain + 0.2
            } else {
                0.8 * *gain
            }
            .max(0.01);
            *velocity = momentum * *velocity - o.learning_rate * *gain * slope;
        }
        for (v, velocity) in self.y.data.iter_mut().zip(&self.velocity) {
            *v += velocity;
        }
        center(&mut self.y);
        if !self.y.is_finite() {
            return Err(Error::new(
                "patworks:decomposition:EmbeddingDiverged",
                format!("The map grew beyond every number at step {iteration}; reduce LearningRate (it is {}).", o.learning_rate),
            ));
        }
        let exaggeration = if iteration < self.exaggeration_iterations {
            o.early_exaggeration
        } else {
            1.0
        };
        let cost = self.affinities.objective(
            &self.y,
            exaggeration,
            &mut self.kernel,
            Some(&mut self.next_gradient),
        )?;
        self.cost_history.push(cost);
        if iteration > self.exaggeration_iterations {
            if cost < self.kl_divergence {
                self.kl_divergence = cost;
                self.embedding.data.copy_from_slice(&self.y.data);
            }
            if norm(&self.gradient.data) < o.min_gradient_norm {
                self.end("gradient-tolerance");
                return Ok(());
            }
        }
        std::mem::swap(&mut self.gradient, &mut self.next_gradient);
        if iteration == o.max_iterations {
            self.end("maximum-iterations");
        }
        Ok(())
    }

    fn end(&mut self, reason: &'static str) {
        self.termination_reason = reason;
        self.stage = Stage::Done;
        // (what the descent worked with)
        for list in [
            &mut self.kernel,
            &mut self.y.data,
            &mut self.gradient.data,
            &mut self.next_gradient.data,
            &mut self.gains,
            &mut self.velocity,
        ] {
            *list = Vec::new();
        }
    }

    /// n x n joint probabilities, row-major; empty before they are found.
    pub fn probabilities(&self) -> Mat {
        let n = self.n;
        let mut out = Mat::zeros(n, n);
        for i in 0..n {
            for j in i + 1..n {
                let p = self.affinities.p[pair(n, i, j)];
                out.data[i * n + j] = p;
                out.data[j * n + i] = p;
            }
        }
        out
    }

    /// `objective(obj, Y)`: KL of other coordinates of the same samples, and
    /// its gradient.
    pub fn objective(&self, y: &Mat) -> Result<(f64, Mat)> {
        if y.rows != self.n || y.cols != self.options.num_components {
            return Err(Error::new(
                "patworks:decomposition:EmbeddingSize",
                format!(
                    "The coordinates must be {} rows of {}, as the map; got {} rows of {}.",
                    self.n, self.options.num_components, y.rows, y.cols
                ),
            ));
        }
        let mut gradient = Mat::zeros(y.rows, y.cols);
        let cost = self
            .affinities
            .objective(y, 1.0, &mut Vec::new(), Some(&mut gradient))?;
        Ok((cost, gradient))
    }
}

/// The first `d` scores of centred rows, each with its largest loading
/// positive; zeros beyond the number of variables.
fn pca_scores(rows: Mat, d: usize) -> Mat {
    let (n, k) = (rows.rows, d.min(rows.rows).min(rows.cols));
    let mut out = Mat::zeros(n, d);
    if rows.data.iter().all(|v| *v == 0.0) {
        return out;
    }
    let svd = decompose(&rows, k, Route::Auto);
    for a in 0..k {
        let loading = svd.v.column(a);
        let largest = loading
            .iter()
            .fold(0.0f64, |m, v| if v.abs() > m.abs() { *v } else { m });
        let s = if largest < 0.0 { -svd.s[a] } else { svd.s[a] };
        for i in 0..n {
            out.data[i * d + a] = svd.u.get(i, a) * s;
        }
    }
    out
}
