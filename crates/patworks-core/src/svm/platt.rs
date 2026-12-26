//! `patworks.classification.internal.svmBinaryFit`: the machine between two
//! classes with a box constraint per row (C-SVC), by Platt's (1998)
//! sequential minimal optimisation: the default solver of `SVMDA`.
//!
//! It sweeps over the rows, over all of them and over those strictly inside
//! the box by turns, and moves each that violates the optimality conditions
//! together with a second one: first the row whose error differs most, then
//! the others inside the box, then every row, each search from the place
//! behind the first. Where the kernel has no curvature along a pair, the
//! better end of the segment is taken. Every row looked at counts as an
//! iteration. The result does not depend on any random number.

use super::{largest, KernelColumns};
use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, Mat};
use crate::regressors::kernel::{KernelKind, KernelSpec};
use crate::regressors::linalg::{a_v, at_v};

#[derive(Clone, Debug)]
pub struct PlattSettings {
    pub kernel: KernelSpec,
    pub tolerance: f64,
    /// Rows looked at, at most.
    pub max_iterations: usize,
    /// Memory for kernel values, in MB; with too little for one column every
    /// value is computed when it is needed.
    pub cache_size_mb: f64,
}

/// A machine `f(x) = sum(alpha y k(x, x(i))) + bias`.
#[derive(Clone, Debug)]
pub struct BinaryMachine {
    /// One multiplier per row; the support vectors are the rows above 0.
    pub alpha: Vec<f64>,
    pub bias: f64,
    /// Largest violation of the optimality conditions at the end.
    pub kkt_residual: f64,
    /// `|y' alpha|`.
    pub equality_residual: f64,
    pub primal_objective: f64,
    pub dual_objective: f64,
    pub duality_gap: f64,
    pub iterations: usize,
    pub sweeps: usize,
    pub converged: bool,
    /// "optimality-tolerance", "iteration-limit" or "pair-updates-stalled".
    pub stop_reason: &'static str,
    pub kernel_cache_bytes: usize,
}

/// How near its upper bound `cost` a multiplier counts as at it.
pub(super) fn slack(cost: f64) -> f64 {
    (8.0 * spacing(cost)).min(cost / 8.0)
}

/// Train on rows `x` with labels `y` (+1 or -1) and upper bounds `cost`.
pub fn fit(x: &Mat, y: &[f64], cost: &[f64], settings: &PlattSettings) -> Result<BinaryMachine> {
    let n = x.rows;
    let mut search = Search {
        y,
        cost,
        slack: cost.iter().map(|c| slack(*c)).collect(),
        kernel: KernelColumns::new(x, &settings.kernel, settings.cache_size_mb, 0),
        alpha: vec![0.0; n],
        errors: y.iter().map(|v| -v).collect(),
        bias: 0.0,
        first: Vec::new(),
        second: Vec::new(),
    };
    let (mut steps, mut sweeps) = (0, 0);
    let (mut all, mut changed) = (true, false);
    while (all || changed) && steps < settings.max_iterations && search.kernel.finite {
        changed = false;
        sweeps += 1;
        let rows: Vec<usize> = if all {
            (0..n).collect()
        } else {
            search.inside()
        };
        for i in rows {
            if steps >= settings.max_iterations || !search.kernel.finite {
                break;
            }
            steps += 1;
            let residual = y[i] * search.errors[i];
            let grows = residual < -settings.tolerance && search.below(i);
            let falls = residual > settings.tolerance && search.alpha[i] > 0.0;
            if grows || falls {
                changed |= search.examine(i);
            }
        }
        // All rows again only after a sweep inside the box that moved nothing.
        all = !all && !changed;
    }

    let Search {
        alpha,
        bias,
        slack,
        mut kernel,
        ..
    } = search;
    let coefficient: Vec<f64> = alpha.iter().zip(y).map(|(a, y)| a * y).collect();
    let fitted = if let Some(gram) = &kernel.gram {
        a_v(gram, &coefficient)
    } else if settings.kernel.kind == KernelKind::Linear {
        a_v(x, &at_v(x, &coefficient))
    } else {
        let mut sum = vec![0.0; n];
        let mut column = Vec::new();
        for (i, c) in coefficient.iter().enumerate() {
            if alpha[i] > 0.0 {
                kernel.column(i, &mut column);
                sum.iter_mut().zip(&column).for_each(|(s, k)| *s += c * k);
            }
        }
        sum
    };
    if !kernel.finite {
        return Err(Error::new(
            "patworks:classification:KernelRange",
            "Kernel arithmetic exceeded numeric range; rescale predictors.",
        ));
    }
    let (mut kkt, mut hinge) = (0.0f64, 0.0);
    for i in 0..n {
        let margin = y[i] * (fitted[i] + bias);
        if alpha[i] < cost[i] - slack[i] {
            kkt = kkt.max(1.0 - margin);
        }
        if alpha[i] > 0.0 {
            kkt = kkt.max(margin - 1.0);
        }
        // (`f64::max` would hide a margin that is not a number)
        hinge += cost[i] * if margin >= 1.0 { 0.0 } else { 1.0 - margin };
    }
    let square = dot(&coefficient, &fitted);
    let square = if square < 0.0 { 0.0 } else { square };
    let primal = 0.5 * square + hinge;
    let dual = alpha.iter().sum::<f64>() - 0.5 * square;
    let numbers = [primal, dual, bias, kkt];
    if !numbers.iter().chain(&alpha).all(|v| v.is_finite()) {
        return Err(Error::new(
            "patworks:classification:NumericalRange",
            "SVM arithmetic exceeded numeric range; rescale inputs or costs.",
        ));
    }
    let converged = kkt <= settings.tolerance;
    Ok(BinaryMachine {
        kkt_residual: kkt,
        equality_residual: dot(y, &alpha).abs(),
        primal_objective: primal,
        dual_objective: dual,
        duality_gap: (primal - dual).max(0.0),
        iterations: steps,
        sweeps,
        converged,
        stop_reason: if converged {
            "optimality-tolerance"
        } else if steps >= settings.max_iterations {
            "iteration-limit"
        } else {
            "pair-updates-stalled"
        },
        kernel_cache_bytes: kernel.bytes,
        alpha,
        bias,
    })
}

struct Search<'a> {
    y: &'a [f64],
    cost: &'a [f64],
    /// [`slack`] of each row.
    slack: Vec<f64>,
    kernel: KernelColumns<'a>,
    alpha: Vec<f64>,
    /// `f(x(i)) - y(i)` of every row.
    errors: Vec<f64>,
    bias: f64,
    first: Vec<f64>,
    second: Vec<f64>,
}

impl Search<'_> {
    fn below(&self, i: usize) -> bool {
        self.alpha[i] < self.cost[i] - self.slack[i]
    }

    /// The rows strictly inside the box.
    fn inside(&self) -> Vec<usize> {
        (0..self.y.len())
            .filter(|&i| self.alpha[i] > 0.0 && self.below(i))
            .collect()
    }

    /// Move row `i`, which violates the conditions, with some second row.
    fn examine(&mut self, i: usize) -> bool {
        let inside = self.inside();
        if inside.len() > 1 {
            let differences = inside
                .iter()
                .map(|&t| (t, (self.errors[i] - self.errors[t]).abs()));
            let second = largest(differences).map_or(inside[0], |(t, _)| t);
            if self.step(i, second) {
                return true;
            }
        }
        for k in 0..inside.len() {
            if self.step(i, inside[(i + k) % inside.len()]) {
                return true;
            }
        }
        let n = self.y.len();
        (0..n).any(|k| self.step(i, (i + k + 1) % n))
    }

    /// The best values of rows `i` and `j` with the others as they are.
    /// Whether they moved.
    fn step(&mut self, i: usize, j: usize) -> bool {
        if i == j {
            return false;
        }
        let (ai, aj) = (self.alpha[i], self.alpha[j]);
        let (yi, yj) = (self.y[i], self.y[j]);
        let (ci, cj) = (self.cost[i], self.cost[j]);
        let same = yi * yj;
        let (low, high) = if yi != yj {
            ((aj - ai).max(0.0), cj.min(ci + aj - ai))
        } else {
            ((ai + aj - ci).max(0.0), cj.min(ai + aj))
        };
        if high <= low {
            return false;
        }
        self.kernel.column(i, &mut self.first);
        self.kernel.column(j, &mut self.second);
        let (ki, kj) = (&self.first, &self.second);
        let curvature = (ki[i] + kj[j] - 2.0 * ki[j]).max(0.0);
        let derivative = yj * (self.errors[i] - self.errors[j]);
        let mut next = if curvature > 0.0 {
            high.min(low.max(aj + derivative / curvature))
        } else {
            // A straight line: the better end.
            let (down, up) = (derivative * (low - aj), derivative * (high - aj));
            if down.max(up) <= 0.0 {
                return false;
            }
            if up > down {
                high
            } else {
                low
            }
        };
        if (next - aj).abs() <= 8.0 * spacing(next.abs().max(aj.abs())) {
            return false;
        }
        let mut next_i = ai + same * (aj - next);
        if next_i < 0.0 {
            next_i = 0.0;
            next = aj + same * ai;
        } else if next_i > ci {
            next_i = ci;
            next = aj + same * (ai - next_i);
        }
        let (di, dj) = (yi * (next_i - ai), yj * (next - aj));
        let from_i = self.bias - self.errors[i] - di * ki[i] - dj * ki[j];
        let from_j = self.bias - self.errors[j] - di * ki[j] - dj * kj[j];
        let bias = if next_i > 0.0 && next_i < ci - self.slack[i] {
            from_i
        } else if next > 0.0 && next < cj - self.slack[j] {
            from_j
        } else {
            (from_i + from_j) / 2.0
        };
        let shift = bias - self.bias;
        for ((e, ki), kj) in self.errors.iter_mut().zip(ki).zip(kj) {
            *e = *e + di * ki + dj * kj + shift;
        }
        self.alpha[i] = next_i;
        self.alpha[j] = next;
        self.bias = bias;
        true
    }
}
