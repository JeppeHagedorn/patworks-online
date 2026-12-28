//! `patworks.regression.GaussianProcess`: Gaussian process regression of one
//! response (of several: a model for each), with the standard deviation of
//! every prediction (Rasmussen and Williams 2006, chapters 2, 4 and 5).
//!
//! On standardised variables, and on the response less its mean and over its
//! SD, the model is a zero-mean Gaussian process with covariance
//! `sf^2 k(r) + sn^2 [i = j]`, `r` the distance over the length scale (one, or
//! one per variable with `ard`). The kernel settings maximise the log marginal
//! likelihood: projected L-BFGS with Armijo backtracking on their logarithms
//! and the analytic gradient (eq. 5.9), from the starting values and from
//! `num_restarts` random starts around them; the best end is kept.
//!
//! What is not as in the MATLAB source:
//!
//! - **other random starts for the same seed.** PATworks draws them with
//!   `randn` on a substream of `mrg32k3a`, which cannot be reproduced here;
//!   this port draws them with the polar method on `mt19937ar`
//!   ([`RandomState`]; seeds 0 and 5489 are one stream). The first start has no
//!   random part, so without restarts the search is PATworks'. Each of several
//!   responses has draws of its own, as there: the substream of its number is
//!   here the draws that follow those of the responses before it;
//! - squared distances are sums of squared differences, where PATworks expands
//!   `|a|^2 + |b|^2 - 2 a'b` and cuts off below 0: the same number, without the
//!   cancellation. With one length scale they are computed once per fit;
//! - the gradient is computed when a step is accepted, not at every trial (the
//!   condition on it is the same).

// `!(a > b)` keeps NaN refused.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

use crate::augment::RandomState;
use crate::error::{Error, Result};
use crate::matrix::{dot, norm, Mat};
use crate::regressors::kernel::median_scale;
use crate::regressors::linalg::{column_means, column_scales, standardize, std_vec};
use crate::regressors::{check_features, check_two_rows, check_xy};
use crate::specfun::norm_ppf;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GpKernel {
    /// `exp(-r^2 / 2)`
    SquaredExponential,
    /// `(1 + sqrt(3) r) exp(-sqrt(3) r)`
    Matern32,
    /// `(1 + sqrt(5) r + 5 r^2 / 3) exp(-sqrt(5) r)`
    Matern52,
}

impl GpKernel {
    pub fn parse(name: &str) -> Result<GpKernel> {
        match name {
            "squaredexponential" => Ok(GpKernel::SquaredExponential),
            "matern32" => Ok(GpKernel::Matern32),
            "matern52" => Ok(GpKernel::Matern52),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                "Kernel must be \"squaredexponential\", \"matern32\" or \"matern52\".",
            )),
        }
    }

    /// `(k, f)` at the squared scaled distance `s` for a signal of variance 1:
    /// `dk / dlog(L_d) = f * S_d`, S_d the squared scaled difference along
    /// variable d.
    #[inline]
    fn at(self, s: f64) -> (f64, f64) {
        match self {
            GpKernel::SquaredExponential => {
                let k = (-s / 2.0).exp();
                (k, k)
            }
            GpKernel::Matern32 => {
                let a = (3.0 * s).sqrt();
                let e = (-a).exp();
                ((1.0 + a) * e, 3.0 * e)
            }
            GpKernel::Matern52 => {
                let a = (5.0 * s).sqrt();
                let e = (-a).exp();
                ((1.0 + a + a * a / 3.0) * e, 5.0 / 3.0 * (1.0 + a) * e)
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct GpOptions {
    pub kernel: GpKernel,
    /// One length scale per variable.
    pub ard: bool,
    /// Starting value(s), in standardised units; `None` is "auto", the median
    /// distance heuristic.
    pub length_scale: Option<Vec<f64>>,
    /// Starting value, in response SDs; `None` is "auto", 1.
    pub signal_sd: Option<f64>,
    /// Starting value, in response SDs; `None` is "auto", 0.1.
    pub noise_sd: Option<f64>,
    /// Search the settings; else the starting values are the settings.
    pub optimize: bool,
    /// Lower bound of the noise SD in the search, in response SDs.
    pub min_noise_sd: f64,
    /// Random starts beside the starting values.
    pub num_restarts: usize,
    pub seed: u32,
    pub scale: bool,
    /// Steps per start.
    pub max_iterations: usize,
    /// Of the largest entry of the projected gradient.
    pub tolerance: f64,
}

impl Default for GpOptions {
    fn default() -> Self {
        GpOptions {
            kernel: GpKernel::SquaredExponential,
            ard: false,
            length_scale: None,
            signal_sd: None,
            noise_sd: None,
            optimize: true,
            min_noise_sd: 1e-4,
            num_restarts: 2,
            seed: 2300,
            scale: true,
            max_iterations: 200,
            tolerance: 1e-5,
        }
    }
}

/// One start of the search and where it ended.
#[derive(Clone, Debug)]
pub struct GpSearch {
    /// Logarithms of the length scale(s), the signal SD and the noise SD.
    pub start: Vec<f64>,
    pub theta: Vec<f64>,
    /// Negative log marginal likelihood at `theta` (standardised response).
    pub value: f64,
    pub iterations: usize,
    pub evaluations: usize,
    pub converged: bool,
    /// "gradient-tolerance", "no-progress", "line-search", "iteration-limit"
    /// or "non-finite-start".
    pub stop_reason: &'static str,
    /// Largest entry of the projected gradient, before the last step.
    pub projected_gradient_norm: f64,
}

#[derive(Clone, Debug)]
pub struct GaussianProcess {
    pub options: GpOptions,
    pub x_mean: Vec<f64>,
    pub x_scale: Vec<f64>,
    pub y_mean: f64,
    pub y_scale: f64,
    /// Standardised calibration rows.
    pub training_x: Mat,
    /// The settings as searched (`log`), in response SDs.
    pub theta: Vec<f64>,
    /// One, or one per variable; standardised units.
    pub length_scale: Vec<f64>,
    /// In response units, as is `noise_sd`.
    pub signal_sd: f64,
    pub noise_sd: f64,
    /// Of the response in its own units.
    pub log_marginal_likelihood: f64,
    /// `inv(K + sn^2 I) z`, on the standardised response.
    pub alpha: Vec<f64>,
    /// Upper Cholesky factor of `K + (sn^2 + jitter) I`.
    r: Mat,
    /// Added to the diagonal where the covariance was singular to rounding.
    pub jitter: f64,
    /// The searches, the first from the starting values; empty without one.
    pub searches: Vec<GpSearch>,
    /// Whether the search that was kept reached the tolerance (true without
    /// a search).
    pub converged: bool,
}

/// Predictions with their SDs and normal intervals.
#[derive(Clone, Debug)]
pub struct GpIntervals {
    pub values: Vec<f64>,
    pub sd: Vec<f64>,
    pub lower: Vec<f64>,
    pub upper: Vec<f64>,
    /// The `(1 + coverage) / 2` normal quantile.
    pub quantile: f64,
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new("patworks:regression:InvalidHyperparameter", message)
}

fn check_options(o: &GpOptions) -> Result<()> {
    let positive = |v: f64| v.is_finite() && v > 0.0;
    let starts = o.length_scale.iter().flatten().copied();
    if !starts.chain(o.signal_sd).chain(o.noise_sd).all(positive) {
        return Err(invalid(
            "Hyperparameter start values must be \"auto\" or positive finite numbers.",
        ));
    }
    if o.length_scale
        .as_ref()
        .is_some_and(|l| !o.ard && l.len() != 1)
    {
        return Err(invalid(
            "Without ARD, LengthScale must be \"auto\" or one positive number.",
        ));
    }
    if !positive(o.min_noise_sd) || !positive(o.tolerance) || o.max_iterations < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "MinNoiseSD, Tolerance and MaxIterations must be positive.",
        ));
    }
    Ok(())
}

impl GaussianProcess {
    pub fn fit(x: &Mat, y: &[f64], options: &GpOptions) -> Result<GaussianProcess> {
        GaussianProcess::fit_response(x, y, options, 0)
    }

    /// The model of the response in place `response`, from 0, of several: its
    /// random starts are not those of the others.
    pub fn fit_response(
        x: &Mat,
        y: &[f64],
        options: &GpOptions,
        response: usize,
    ) -> Result<GaussianProcess> {
        check_options(options)?;
        check_xy(x, y)?;
        let (n, p) = (x.rows, x.cols);
        check_two_rows(n)?;
        let lengths = if options.ard { p } else { 1 };
        if let Some(given) = &options.length_scale {
            if given.len() != 1 && given.len() != lengths {
                return Err(invalid(format!(
                    "With ARD, LengthScale needs one value or one per variable ({p})."
                )));
            }
        }
        let (x_mean, x_scale) = if options.scale {
            let mean = column_means(x);
            let scale = column_scales(x, &mean);
            (mean, scale)
        } else {
            (vec![0.0; p], vec![1.0; p])
        };
        let training_x = standardize(x, &x_mean, &x_scale);
        let y_mean = y.iter().sum::<f64>() / n as f64;
        let spread = std_vec(y);
        let y_scale = if spread > 0.0 { spread } else { 1.0 };
        let z: Vec<f64> = y.iter().map(|v| (v - y_mean) / y_scale).collect();

        let start: Vec<f64> = match &options.length_scale {
            Some(given) if given.len() == lengths => given.clone(),
            Some(given) => vec![given[0]; lengths],
            None => vec![median_scale(&training_x); lengths],
        };
        let mut theta0: Vec<f64> = start.iter().map(|v| v.ln()).collect();
        theta0.push(options.signal_sd.unwrap_or(1.0).ln());
        theta0.push(options.noise_sd.unwrap_or(0.1).ln());

        let likelihood = Likelihood::new(&training_x, &z, options.kernel, options.ard);
        let mut theta = theta0.clone();
        let mut searches = Vec::new();
        let mut converged = true;
        if options.optimize {
            let (own, starts, bounds) = starts(theta0, options, response);
            theta = own;
            let mut best = f64::INFINITY;
            for start in starts {
                let search = minimise(&likelihood, start, &bounds, options);
                if search.value < best {
                    best = search.value;
                    theta = search.theta.clone();
                    converged = search.converged;
                }
                searches.push(search);
            }
        }
        let (value, state) = likelihood.at(&theta);
        let Some(state) = state else {
            return Err(Error::new(
                "patworks:regression:NotPositiveDefinite",
                "The GP covariance is not positive definite even with jitter; increase NoiseSD or MinNoiseSD.",
            ));
        };
        Ok(GaussianProcess {
            options: options.clone(),
            x_mean,
            x_scale,
            y_mean,
            y_scale,
            length_scale: theta[..lengths].iter().map(|v| v.exp()).collect(),
            signal_sd: theta[lengths].exp() * y_scale,
            noise_sd: theta[lengths + 1].exp() * y_scale,
            log_marginal_likelihood: -value - n as f64 * y_scale.ln(),
            alpha: state.alpha,
            r: state.r,
            jitter: state.jitter,
            training_x,
            theta,
            searches,
            converged,
        })
    }

    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        let mut out = Vec::with_capacity(x.rows);
        self.each_row(x, |k| {
            out.push(self.y_mean + dot(k, &self.alpha) * self.y_scale)
        })?;
        self.in_range(out)
    }

    /// Predictions and their SDs: those of a new measurement, or without
    /// `include_noise` those of the mean function.
    pub fn predict_sd(&self, x: &Mat, include_noise: bool) -> Result<(Vec<f64>, Vec<f64>)> {
        let (signal, noise) = (
            self.theta[self.theta.len() - 2],
            self.theta[self.theta.len() - 1],
        );
        let (signal, noise) = (signal.exp(), noise.exp());
        let (mut out, mut sd) = (Vec::with_capacity(x.rows), Vec::with_capacity(x.rows));
        self.each_row(x, |k| {
            out.push(self.y_mean + dot(k, &self.alpha) * self.y_scale);
            forward(&self.r, k);
            let mut variance = (signal * signal - dot(k, k)).max(0.0);
            if include_noise {
                variance += noise * noise;
            }
            sd.push(variance.sqrt() * self.y_scale);
        })?;
        Ok((self.in_range(out)?, sd))
    }

    /// `prediction -+ quantile * SD`, the quantile that of the normal
    /// distribution.
    pub fn predict_interval(
        &self,
        x: &Mat,
        coverage: f64,
        include_noise: bool,
    ) -> Result<GpIntervals> {
        if !(coverage > 0.0 && coverage < 1.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeLessThan",
                "Coverage must lie between 0 and 1.",
            ));
        }
        let (values, sd) = self.predict_sd(x, include_noise)?;
        let quantile = norm_ppf((1.0 + coverage) / 2.0);
        let moved = |sign: f64| {
            let limits = values.iter().zip(&sd);
            limits.map(|(v, s)| v + sign * quantile * s).collect()
        };
        Ok(GpIntervals {
            lower: moved(-1.0),
            upper: moved(1.0),
            quantile,
            values,
            sd,
        })
    }

    /// The covariances of every row of `x` with the calibration rows, one row
    /// after another, so that none depends on those beside it.
    fn each_row(&self, x: &Mat, mut take: impl FnMut(&mut [f64])) -> Result<()> {
        if x.rows == 0 {
            return Ok(()); // (and no columns to count)
        }
        check_features(x, self.x_mean.len())?;
        let z = standardize(x, &self.x_mean, &self.x_scale);
        let signal = self.theta[self.theta.len() - 2].exp();
        let weight = self.weights();
        let mut k = vec![0.0; self.training_x.rows];
        for i in 0..z.rows {
            for (j, v) in k.iter_mut().enumerate() {
                let s = squared(z.row(i), self.training_x.row(j), &weight);
                *v = signal * signal * self.options.kernel.at(s).0;
            }
            take(&mut k);
        }
        Ok(())
    }

    /// `1 / L_d^2` for every variable.
    fn weights(&self) -> Vec<f64> {
        let given = &self.length_scale;
        (0..self.x_mean.len())
            .map(|d| given[if given.len() > 1 { d } else { 0 }])
            .map(|l| 1.0 / (l * l))
            .collect()
    }

    fn in_range(&self, out: Vec<f64>) -> Result<Vec<f64>> {
        if out.iter().all(|v| v.is_finite()) {
            return Ok(out);
        }
        Err(Error::new(
            "patworks:regression:NumericalRange",
            "GP prediction exceeded numeric range; rescale predictors.",
        ))
    }
}

/// `sum_d w_d (a_d - b_d)^2`.
fn squared(a: &[f64], b: &[f64], weight: &[f64]) -> f64 {
    let mut parts = [0.0f64; 4];
    let whole = a.len() / 4 * 4;
    for ((a, b), w) in a[..whole]
        .chunks_exact(4)
        .zip(b[..whole].chunks_exact(4))
        .zip(weight[..whole].chunks_exact(4))
    {
        for c in 0..4 {
            let d = a[c] - b[c];
            parts[c] += w[c] * d * d;
        }
    }
    let mut sum = (parts[0] + parts[1]) + (parts[2] + parts[3]);
    for ((a, b), w) in a[whole..].iter().zip(&b[whole..]).zip(&weight[whole..]) {
        sum += w * (a - b) * (a - b);
    }
    sum
}

/// `y += a * x`.
#[inline]
fn add(y: &mut [f64], a: f64, x: &[f64]) {
    for (y, x) in y.iter_mut().zip(x) {
        *y += a * x;
    }
}

/// Rows taken together below, so that a matrix that is larger than the cache is
/// read once for all of them; the sums are the same, in the same order.
const BLOCK: usize = 32;

/// The upper Cholesky factor of `a` with `shift` added to its diagonal, by
/// rows; `None` at a pivot that is not positive (MATLAB's flag). Only the upper
/// triangle of `a` is read.
pub(crate) fn factor(a: &Mat, shift: f64) -> Option<Mat> {
    let n = a.rows;
    let mut r = Mat::zeros(n, n);
    for start in (0..n).step_by(BLOCK) {
        let end = (start + BLOCK).min(n);
        for j in start..end {
            r.row_mut(j)[j..].copy_from_slice(&a.row(j)[j..]);
            r.data[j * n + j] += shift;
        }
        let (above, block) = r.data.split_at_mut(start * n);
        for of in above.chunks_exact(n) {
            for (row, j) in block.chunks_exact_mut(n).zip(start..end) {
                add(&mut row[j..], -of[j], &of[j..]);
            }
        }
        for j in start..end {
            let (above, below) = block.split_at_mut((j - start) * n);
            let row = &mut below[j..n];
            for of in above.chunks_exact(n) {
                add(row, -of[j], &of[j..]);
            }
            if !(row[0] > 0.0 && row[0].is_finite()) {
                return None;
            }
            let pivot = row[0].sqrt();
            row.iter_mut().for_each(|v| *v /= pivot);
        }
    }
    Some(r)
}

/// `b <- R' \ b`.
pub(crate) fn forward(r: &Mat, b: &mut [f64]) {
    for i in 0..r.rows {
        let row = &r.row(i)[i..];
        b[i] /= row[0];
        let solved = b[i];
        add(&mut b[i + 1..], -solved, &row[1..]);
    }
}

/// `b <- R \ b`.
pub(crate) fn backward(r: &Mat, b: &mut [f64]) {
    for i in (0..r.rows).rev() {
        let row = &r.row(i)[i..];
        b[i] = (b[i] - dot(&row[1..], &b[i + 1..])) / row[0];
    }
}

/// The settings to begin with, the starts of the search and its bounds.
type Starts = (Vec<f64>, Vec<Vec<f64>>, [Vec<f64>; 2]);

fn starts(mut theta0: Vec<f64>, options: &GpOptions, response: usize) -> Starts {
    let lengths = theta0.len() - 2;
    let least = options.min_noise_sd.ln();
    theta0[lengths + 1] = theta0[lengths + 1].max(least);
    let mut lower: Vec<f64> = theta0[..lengths].iter().map(|v| v - 7.0).collect();
    lower.extend([1e-3f64.ln(), least]);
    let mut upper: Vec<f64> = theta0[..lengths].iter().map(|v| v + 7.0).collect();
    upper.extend([1e3f64.ln(), 10f64.ln()]);
    for (k, v) in theta0.iter().enumerate() {
        lower[k] = lower[k].min(*v);
        upper[k] = upper[k].max(*v);
    }
    let mut stream = RandomState::new(options.seed);
    for _ in 0..response * options.num_restarts * theta0.len() {
        stream.standard_normal(); // (those of the responses before it)
    }
    let mut all = vec![theta0.clone()];
    for _ in 0..options.num_restarts {
        let moved = theta0.iter().enumerate().map(|(k, v)| {
            let spread = if k == lengths { 0.5 } else { 1.0 };
            v + spread * stream.standard_normal()
        });
        all.push(moved.collect());
    }
    for start in &mut all {
        within(start, &lower, &upper);
    }
    (theta0, all, [lower, upper])
}

/// `min(max(x, lower), upper)`.
fn within(x: &mut [f64], lower: &[f64], upper: &[f64]) {
    for ((v, l), u) in x.iter_mut().zip(lower).zip(upper) {
        *v = v.max(*l).min(*u);
    }
}

/// The negative log marginal likelihood of the kernel settings
/// (`gpLogLikelihood.m`).
pub struct Likelihood<'a> {
    x: &'a Mat,
    y: &'a [f64],
    kernel: GpKernel,
    ard: bool,
    /// Squared distances at length scale 1, by pairs `i < j`; empty with `ard`.
    distances: Vec<f64>,
}

/// What a set of settings gives beside the value.
pub struct State {
    /// The covariance without noise, and `f` of [`GpKernel::at`] times the
    /// signal variance: upper triangles.
    k: Mat,
    slope: Mat,
    r: Mat,
    alpha: Vec<f64>,
    jitter: f64,
}

impl<'a> Likelihood<'a> {
    /// `x` and `y` as the kernel sees them: standardised.
    pub fn new(x: &'a Mat, y: &'a [f64], kernel: GpKernel, ard: bool) -> Likelihood<'a> {
        let mut distances = Vec::new();
        if !ard {
            let one = vec![1.0; x.cols];
            for i in 0..x.rows {
                distances.extend((i + 1..x.rows).map(|j| squared(x.row(i), x.row(j), &one)));
            }
        }
        Likelihood {
            x,
            y,
            kernel,
            ard,
            distances,
        }
    }

    /// The value at `theta`, and what the gradient needs; infinite, without
    /// more, where the covariance has no Cholesky factor.
    pub fn at(&self, theta: &[f64]) -> (f64, Option<State>) {
        let n = self.x.rows;
        let lengths = theta.len() - 2;
        let weight: Vec<f64> = theta[..lengths].iter().map(|v| (-2.0 * v).exp()).collect();
        let (signal, noise) = (theta[lengths].exp(), theta[lengths + 1].exp());
        let variance = signal * signal;
        let (mut k, mut slope) = (Mat::zeros(n, n), Mat::zeros(n, n));
        let mut pair = 0;
        let mut finite = noise.is_finite() && noise > 0.0;
        for i in 0..n {
            for j in i..n {
                let s = if j == i {
                    0.0
                } else if self.ard {
                    squared(self.x.row(i), self.x.row(j), &weight)
                } else {
                    pair += 1;
                    self.distances[pair - 1] * weight[0]
                };
                let (value, factor) = self.kernel.at(s);
                k.data[i * n + j] = variance * value;
                slope.data[i * n + j] = variance * factor;
                finite &= k.data[i * n + j].is_finite();
            }
        }
        if !finite {
            return (f64::INFINITY, None);
        }
        let Some((r, jitter)) = guarded(&k, noise * noise) else {
            return (f64::INFINITY, None);
        };
        let mut alpha = self.y.to_vec();
        forward(&r, &mut alpha);
        let fit = dot(&alpha, &alpha);
        backward(&r, &mut alpha);
        let half_log_det: f64 = (0..n).map(|i| r.data[i * n + i].ln()).sum();
        let value = 0.5 * fit + half_log_det + 0.5 * n as f64 * (2.0 * std::f64::consts::PI).ln();
        let state = State {
            k,
            slope,
            r,
            alpha,
            jitter,
        };
        (value, Some(state))
    }

    /// The gradient: `-trace((alpha alpha' - inv(Ky)) dKy) / 2` for each
    /// setting, twice the sum above the diagonal and once that on it.
    pub fn gradient(&self, theta: &[f64], state: &State) -> Vec<f64> {
        let n = self.x.rows;
        let lengths = theta.len() - 2;
        let noise = theta[lengths + 1].exp();
        let inverse = inverse_of(&state.r);
        let mut out = vec![0.0; theta.len()];
        let mut trace = 0.0;
        let mut pair = 0;
        for i in 0..n {
            let w = |j: usize| state.alpha[i] * state.alpha[j] - inverse.data[i * n + j];
            trace += w(i);
            let mut signal = w(i) * state.k.data[i * n + i] / 2.0;
            for j in i + 1..n {
                let (w, at) = (w(j), i * n + j);
                signal += w * state.k.data[at];
                let slope = w * state.slope.data[at];
                if self.ard {
                    // (the squared differences; the weight of each variable follows)
                    let (a, b) = (self.x.row(i), self.x.row(j));
                    for ((g, a), b) in out.iter_mut().zip(a).zip(b) {
                        *g += slope * (a - b) * (a - b);
                    }
                } else {
                    out[0] += slope * self.distances[pair];
                    pair += 1;
                }
            }
            out[lengths] += 2.0 * signal;
        }
        for (g, v) in out[..lengths].iter_mut().zip(theta) {
            *g *= -(-2.0 * v).exp();
        }
        out[lengths] = -out[lengths];
        out[lengths + 1] = -trace * noise * noise;
        out
    }
}

/// The factor of `k + noise I`, with jitter from 1e-10 to 1e-2 times the
/// signal variance where it has none (`guardedCholesky`).
fn guarded(k: &Mat, noise: f64) -> Option<(Mat, f64)> {
    if let Some(r) = factor(k, noise) {
        return Some((r, 0.0));
    }
    let diagonal: f64 = (0..k.rows).map(|i| k.get(i, i)).sum();
    let reference = (diagonal / k.rows as f64).max(f64::MIN_POSITIVE);
    let mut level = 1e-10 * reference;
    while level <= 1e-2 * reference {
        if let Some(r) = factor(k, noise + level) {
            return Some((r, level));
        }
        level *= 10.0;
    }
    None
}

/// The upper triangle of `inv(R'R)`.
fn inverse_of(r: &Mat) -> Mat {
    let n = r.rows;
    // The rows of inv(R'), which is lower triangular.
    let mut z = Mat::zeros(n, n);
    for start in (0..n).step_by(BLOCK) {
        let end = (start + BLOCK).min(n);
        let (above, block) = z.data.split_at_mut(start * n);
        for (k, of) in above.chunks_exact(n).enumerate() {
            for (row, i) in block.chunks_exact_mut(n).zip(start..end) {
                add(&mut row[..=k], -r.data[k * n + i], &of[..=k]);
            }
        }
        for i in start..end {
            let (above, below) = block.split_at_mut((i - start) * n);
            let row = &mut below[..=i];
            for (of, k) in above.chunks_exact(n).zip(start..) {
                add(&mut row[..=k], -r.data[k * n + i], &of[..=k]);
            }
            row[i] = 1.0;
            let pivot = r.data[i * n + i];
            row.iter_mut().for_each(|v| *v /= pivot);
        }
    }
    let mut out = Mat::zeros(n, n);
    for start in (0..n).step_by(BLOCK) {
        let end = (start + BLOCK).min(n);
        for a in 0..end {
            for i in start.max(a)..end {
                let row = &z.data[i * n + a..=i * n + i];
                add(&mut out.data[a * n + a..=a * n + i], row[0], row);
            }
        }
    }
    out
}

/// `lbfgsMinimize.m`: projected L-BFGS (Liu and Nocedal 1989) in a box, with
/// Armijo backtracking and 10 curvature pairs.
fn minimise(f: &Likelihood, start: Vec<f64>, bounds: &[Vec<f64>; 2], o: &GpOptions) -> GpSearch {
    const MEMORY: usize = 10;
    let [lower, upper] = bounds;
    let mut x = start.clone();
    let (mut value, state) = f.at(&x);
    let mut evaluations = 1;
    let mut g = match &state {
        Some(state) => f.gradient(&x, state),
        None => vec![f64::NAN; x.len()],
    };
    let mut pairs: Vec<(Vec<f64>, Vec<f64>)> = Vec::new();
    let ended = |theta, value, iterations, evaluations, reason: &'static str, left| GpSearch {
        start,
        theta,
        value,
        iterations,
        evaluations,
        converged: reason == "gradient-tolerance" || reason == "no-progress",
        stop_reason: reason,
        projected_gradient_norm: left,
    };
    if !value.is_finite() || !g.iter().all(|v| v.is_finite()) {
        return ended(x, value, 0, 1, "non-finite-start", f64::NAN);
    }
    let mut left = f64::NAN;
    for iteration in 1..=o.max_iterations {
        let blocked: Vec<bool> = (0..x.len())
            .map(|k| (x[k] <= lower[k] && g[k] > 0.0) || (x[k] >= upper[k] && g[k] < 0.0))
            .collect();
        let free = |v: &mut [f64]| {
            for (v, b) in v.iter_mut().zip(&blocked) {
                if *b {
                    *v = 0.0;
                }
            }
        };
        let mut projected = g.clone();
        free(&mut projected);
        left = projected.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        if left < o.tolerance {
            return ended(x, value, iteration, evaluations, "gradient-tolerance", left);
        }
        let mut direction = two_loop(&projected, &pairs);
        direction.iter_mut().for_each(|v| *v = -*v);
        free(&mut direction);
        if pairs.is_empty() {
            let length = norm(&direction).max(1.0);
            direction.iter_mut().for_each(|v| *v /= length);
        }
        if !(dot(&g, &direction) < 0.0) {
            pairs.clear();
            let length = norm(&projected).max(1.0);
            direction = projected.iter().map(|v| -v / length).collect();
        }
        let mut step = 1.0;
        let mut accepted = None;
        for _ in 0..40 {
            let mut candidate = x.clone();
            add(&mut candidate, step, &direction);
            within(&mut candidate, lower, upper);
            let (trial, state) = f.at(&candidate);
            evaluations += 1;
            let moved: Vec<f64> = candidate.iter().zip(&x).map(|(c, x)| c - x).collect();
            if let Some(state) = state {
                if trial.is_finite() && trial <= value + 1e-4 * dot(&g, &moved) {
                    let there = f.gradient(&candidate, &state);
                    if there.iter().all(|v| v.is_finite()) {
                        accepted = Some((candidate, trial, there, moved));
                        break;
                    }
                }
            }
            step /= 2.0;
        }
        let Some((candidate, trial, there, moved)) = accepted else {
            return ended(x, value, iteration, evaluations, "line-search", left);
        };
        let change: Vec<f64> = there.iter().zip(&g).map(|(a, b)| a - b).collect();
        let previous = value;
        (x, value, g) = (candidate, trial, there);
        let settled = (previous - value).abs() <= 1e-12 * value.abs().max(1.0)
            && moved.iter().all(|v| v.abs() <= 1e-10);
        if dot(&moved, &change) > 1e-10 * norm(&moved) * norm(&change) {
            pairs.push((moved, change));
            if pairs.len() > MEMORY {
                pairs.remove(0);
            }
        }
        if settled {
            return ended(x, value, iteration, evaluations, "no-progress", left);
        }
    }
    ended(
        x,
        value,
        o.max_iterations,
        evaluations,
        "iteration-limit",
        left,
    )
}

/// The L-BFGS estimate of the inverse Hessian times `g` (Nocedal 1980).
fn two_loop(g: &[f64], pairs: &[(Vec<f64>, Vec<f64>)]) -> Vec<f64> {
    let mut q = g.to_vec();
    let mut taken = Vec::with_capacity(pairs.len());
    for (s, y) in pairs.iter().rev() {
        let rho = 1.0 / dot(y, s);
        let a = rho * dot(s, &q);
        add(&mut q, -a, y);
        taken.push((rho, a));
    }
    if let Some((s, y)) = pairs.last() {
        let scaling = dot(s, y) / dot(y, y);
        q.iter_mut().for_each(|v| *v *= scaling);
    }
    for ((s, y), (rho, a)) in pairs.iter().zip(taken.iter().rev()) {
        let b = rho * dot(y, &q);
        add(&mut q, a - b, s);
    }
    q
}
