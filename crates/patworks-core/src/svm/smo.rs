//! `patworks.internal.kernel.smoSolve`: a box-constrained dual problem of a
//! support vector machine, by sequential minimal optimisation (SMO).
//!
//! Minimises
//!
//! ```text
//! f(a) = 0.5 a' Q a + p' a,   0 <= a <= bound,   Q(s,t) = y(s) y(t) k(x(s), x(t))
//! ```
//!
//! from a feasible start and keeps the equality constraint that the start
//! satisfies: `y' a` ([`Formulation::Standard`]: C-SVC, epsilon-SVR and the
//! one-class machine), or the sums of `a` over `y > 0` and over `y < 0` each
//! ([`Formulation::Nu`]: nu-SVC and nu-SVR).
//!
//! Every step moves two multipliers: the one that violates the optimality
//! conditions most, and the one that with it lowers the objective most to
//! second order (WSS2 of Fan, Chen and Lin 2005), by the analytic update of
//! Chang and Lin (2011). It ends when the largest violation `m(a) - M(a)` is
//! below the tolerance, after `max_iterations` steps, or when no pair is left
//! to move. No shrinking, no random numbers, no error: the caller looks at
//! [`Solution::converged`] and at whether the numbers are finite.

use super::{kernel_diagonal, largest, KernelColumns};
use crate::matrix::{dot, Mat};
use crate::regressors::kernel::KernelSpec;

/// Which sums of the multipliers stay as the start has them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Formulation {
    /// `y' a`.
    Standard,
    /// The sum over `y > 0` and that over `y < 0`.
    Nu,
}

#[derive(Clone, Debug)]
pub struct SmoSettings {
    pub kernel: KernelSpec,
    pub tolerance: f64,
    /// Pair updates at most.
    pub max_iterations: usize,
    /// Memory for kernel values, in MB: at least two columns are kept.
    pub cache_size_mb: f64,
    pub formulation: Formulation,
}

/// The dual problem. `index` maps each multiplier to its row of `x`, so that a
/// regression machine, which has two per row, shares the kernel values.
#[derive(Clone, Debug)]
pub struct Problem<'a> {
    pub x: &'a Mat,
    pub index: &'a [usize],
    /// +1 or -1 for each multiplier.
    pub y: &'a [f64],
    pub p: &'a [f64],
    pub bound: &'a [f64],
}

#[derive(Clone, Debug)]
pub struct Solution {
    pub alpha: Vec<f64>,
    /// `Q a + p`.
    pub gradient: Vec<f64>,
    /// Offset of the decision function `sum(y a k) - rho`.
    pub rho: f64,
    /// The second offset of [`Formulation::Nu`].
    pub r: Option<f64>,
    /// `f(a)`.
    pub objective: f64,
    /// `m(a) - M(a)` at the last look; when nothing can move 0, or minus
    /// infinity for [`Formulation::Nu`].
    pub maximal_violation: f64,
    pub iterations: usize,
    pub converged: bool,
    /// "optimality-tolerance", "iteration-limit" or "no-working-pair".
    pub stop_reason: &'static str,
    pub kernel_cache_bytes: usize,
}

/// The least curvature along a pair: a kernel that is not positive definite,
/// or two equal rows, would divide by zero or less.
const TAU: f64 = 1e-12;

pub fn solve(problem: &Problem, start: &[f64], settings: &SmoSettings) -> Solution {
    let spec = &settings.kernel;
    let row_diagonal = kernel_diagonal(problem.x, spec);
    let mut kernel = KernelColumns::new(problem.x, spec, settings.cache_size_mb, 2);
    let mut state = State {
        problem,
        tolerance: settings.tolerance,
        diagonal: problem.index.iter().map(|&i| row_diagonal[i]).collect(),
        alpha: start.to_vec(),
        gradient: problem.p.to_vec(),
        first: Vec::new(),
        second: Vec::new(),
    };
    state.start_gradient(&mut kernel);

    let mut iterations = 0;
    let (converged, violation) = loop {
        let (pair, violation) = match settings.formulation {
            Formulation::Standard => state.select_standard(&mut kernel),
            Formulation::Nu => state.select_nu(&mut kernel),
        };
        if violation < settings.tolerance {
            break (true, violation);
        }
        match pair {
            Some((i, j)) if iterations < settings.max_iterations => {
                iterations += 1;
                state.update(i, j, &mut kernel);
            }
            _ => break (false, violation),
        }
    };
    let stop_reason = if converged {
        "optimality-tolerance"
    } else if iterations < settings.max_iterations {
        "no-working-pair"
    } else {
        "iteration-limit"
    };

    let (rho, r) = match settings.formulation {
        Formulation::Standard => (state.standard_offset(), None),
        Formulation::Nu => {
            let (positive, negative) = (state.class_offset(1.0), state.class_offset(-1.0));
            (
                (positive - negative) / 2.0,
                Some((positive + negative) / 2.0),
            )
        }
    };
    let sums: Vec<f64> = state
        .gradient
        .iter()
        .zip(problem.p)
        .map(|(g, p)| g + p)
        .collect();
    Solution {
        objective: 0.5 * dot(&state.alpha, &sums),
        alpha: state.alpha,
        gradient: state.gradient,
        rho,
        r,
        maximal_violation: violation,
        iterations,
        converged,
        stop_reason,
        kernel_cache_bytes: kernel.bytes,
    }
}

struct State<'a> {
    problem: &'a Problem<'a>,
    tolerance: f64,
    /// `k(x, x)` of each multiplier's row.
    diagonal: Vec<f64>,
    alpha: Vec<f64>,
    gradient: Vec<f64>,
    /// Kernel columns of the pair at hand.
    first: Vec<f64>,
    second: Vec<f64>,
}

impl State<'_> {
    /// `p + Q a` of the start.
    fn start_gradient(&mut self, kernel: &mut KernelColumns) {
        let Problem { index, y, .. } = *self.problem;
        for t in 0..y.len() {
            if self.alpha[t] != 0.0 {
                kernel.column(index[t], &mut self.first);
                let weight = y[t] * self.alpha[t];
                for (s, g) in self.gradient.iter_mut().enumerate() {
                    *g += y[s] * (weight * self.first[index[s]]);
                }
            }
        }
    }

    /// Whether `a(t)` can move so that `y(t) a(t)` grows.
    fn up(&self, t: usize) -> bool {
        if self.problem.y[t] > 0.0 {
            self.alpha[t] < self.problem.bound[t]
        } else {
            self.alpha[t] > 0.0
        }
    }

    /// Whether `a(t)` can move so that `y(t) a(t)` falls.
    fn low(&self, t: usize) -> bool {
        if self.problem.y[t] > 0.0 {
            self.alpha[t] > 0.0
        } else {
            self.alpha[t] < self.problem.bound[t]
        }
    }

    /// The gain to second order of moving `t` with `i`, whose kernel column is
    /// `column`, when their violation is `b`.
    fn score(&self, i: usize, t: usize, b: f64, column: &[f64]) -> f64 {
        let a = self.diagonal[i] + self.diagonal[t] - 2.0 * column[self.problem.index[t]];
        -(b * b) / if a <= 0.0 { TAU } else { a }
    }

    /// WSS2 (Fan, Chen and Lin 2005, algorithm 2): the pair and the violation.
    fn select_standard(&mut self, kernel: &mut KernelColumns) -> (Option<(usize, usize)>, f64) {
        let Problem { index, y, .. } = *self.problem;
        let all = 0..y.len();
        if !all.clone().any(|t| self.up(t)) || !all.clone().any(|t| self.low(t)) {
            return (None, 0.0);
        }
        let yg = |t: usize| y[t] * self.gradient[t];
        let ups = all.clone().filter(|&t| self.up(t)).map(|t| (t, -yg(t)));
        let lows = all.clone().filter(|&t| self.low(t)).map(|t| (t, yg(t)));
        let (Some((i, highest)), Some((_, lowest))) = (largest(ups), largest(lows)) else {
            return (None, f64::NAN);
        };
        let gap = highest + lowest;
        if gap < self.tolerance {
            return (None, gap);
        }
        kernel.column(index[i], &mut self.first);
        let violation =
            |t: usize| Some(highest + y[t] * self.gradient[t]).filter(|b| *b > 0.0 && self.low(t));
        if !all.clone().any(|t| violation(t).is_some()) {
            return (None, gap);
        }
        // `largest` of the gain: the smallest score, the first of equal ones.
        // With no number among them (the kernel overflowed) a pair is moved all
        // the same, so that the result is not finite and the caller sees it.
        let gains = all.map(|t| match violation(t) {
            Some(b) => (t, -self.score(i, t, b, &self.first)),
            None => (t, f64::NEG_INFINITY),
        });
        let j = largest(gains).map_or(0, |(j, _)| j);
        (Some((i, j)), gap)
    }

    /// The same among pairs of equal labels (Chang and Lin 2011, 4.1.2).
    fn select_nu(&mut self, kernel: &mut KernelColumns) -> (Option<(usize, usize)>, f64) {
        let Problem { index, y, .. } = *self.problem;
        let mut gap = f64::NAN;
        let mut candidates = [None; 2];
        for (side, found) in [1.0, -1.0].into_iter().zip(&mut candidates) {
            // Up: a grows where y > 0 and falls where y < 0; low the other way.
            let members = (0..y.len()).filter(|&t| y[t] * side > 0.0);
            let up = members.clone().filter(|&t| self.up(t));
            let low = members.filter(|&t| self.low(t));
            // (minus infinity for nobody, NaN where no gradient is a number)
            let height = |empty: bool| if empty { f64::NEG_INFINITY } else { f64::NAN };
            let (no_up, no_low) = (up.clone().next().is_none(), low.clone().next().is_none());
            *found = largest(up.map(|t| (t, -side * self.gradient[t])));
            let highest = found.map_or(height(no_up), |(_, v)| v);
            let lowest = largest(low.map(|t| (t, side * self.gradient[t])));
            gap = gap.max(highest + lowest.map_or(height(no_low), |(_, v)| v));
        }
        if gap.is_nan() {
            return (None, 0.0);
        }
        if gap < self.tolerance {
            return (None, gap);
        }
        let [first, second] = candidates;
        if let Some((i, _)) = first {
            kernel.column(index[i], &mut self.first);
        }
        if let Some((i, _)) = second {
            kernel.column(index[i], &mut self.second);
        }
        let gains = (0..y.len()).filter(|&t| self.low(t)).filter_map(|t| {
            let (partner, column) = if y[t] > 0.0 {
                (first, &self.first)
            } else {
                (second, &self.second)
            };
            let (i, highest) = partner?;
            let b = highest + y[t] * self.gradient[t];
            (b > 0.0).then(|| (t, -self.score(i, t, b, column)))
        });
        let best = largest(gains).filter(|(_, gain)| gain.is_finite());
        let pair = best.and_then(|(j, _)| {
            let (i, _) = if y[j] > 0.0 { first } else { second }?;
            Some((i, j))
        });
        (pair, gap)
    }

    /// The best values of a pair on the line that keeps the constraint,
    /// clipped to the box in the order of LIBSVM, and the new gradient.
    fn update(&mut self, i: usize, j: usize, kernel: &mut KernelColumns) {
        let Problem {
            index, y, bound, ..
        } = *self.problem;
        kernel.column(index[i], &mut self.first);
        kernel.column(index[j], &mut self.second);
        let (ci, cj) = (bound[i], bound[j]);
        let (old_i, old_j) = (self.alpha[i], self.alpha[j]);
        let mut curvature = self.diagonal[i] + self.diagonal[j] - 2.0 * self.first[index[j]];
        if curvature <= 0.0 {
            curvature = TAU;
        }
        let (mut ai, mut aj) = (old_i, old_j);
        if y[i] != y[j] {
            let delta = (-self.gradient[i] - self.gradient[j]) / curvature;
            let difference = ai - aj;
            ai += delta;
            aj += delta;
            if difference > 0.0 {
                if aj < 0.0 {
                    aj = 0.0;
                    ai = difference;
                }
            } else if ai < 0.0 {
                ai = 0.0;
                aj = -difference;
            }
            if difference > ci - cj {
                if ai > ci {
                    ai = ci;
                    aj = ci - difference;
                }
            } else if aj > cj {
                aj = cj;
                ai = cj + difference;
            }
        } else {
            let delta = (self.gradient[i] - self.gradient[j]) / curvature;
            let total = ai + aj;
            ai -= delta;
            aj += delta;
            if total > ci {
                if ai > ci {
                    ai = ci;
                    aj = total - ci;
                }
            } else if aj < 0.0 {
                aj = 0.0;
                ai = total;
            }
            if total > cj {
                if aj > cj {
                    aj = cj;
                    ai = total - cj;
                }
            } else if ai < 0.0 {
                ai = 0.0;
                aj = total;
            }
        }
        self.alpha[i] = ai;
        self.alpha[j] = aj;
        let (move_i, move_j) = (y[i] * (ai - old_i), y[j] * (aj - old_j));
        for (t, g) in self.gradient.iter_mut().enumerate() {
            let row = index[t];
            *g += y[t] * (move_i * self.first[row] + move_j * self.second[row]);
        }
    }

    fn at_upper(&self, t: usize) -> bool {
        self.alpha[t] >= self.problem.bound[t]
    }

    fn at_lower(&self, t: usize) -> bool {
        self.alpha[t] <= 0.0
    }

    /// The offset of the standard formulation: the mean of `y g` over the
    /// multipliers inside the box, or half way between the bounds the others give.
    fn standard_offset(&self) -> f64 {
        let y = self.problem.y;
        let yg = |t: usize| y[t] * self.gradient[t];
        self.offset(
            0..y.len(),
            yg,
            |t| {
                if y[t] > 0.0 {
                    self.at_lower(t)
                } else {
                    self.at_upper(t)
                }
            },
            |t| {
                if y[t] > 0.0 {
                    self.at_upper(t)
                } else {
                    self.at_lower(t)
                }
            },
        )
    }

    /// The offset of the multipliers with label `side`, of the nu formulation.
    fn class_offset(&self, side: f64) -> f64 {
        let y = self.problem.y;
        self.offset(
            (0..y.len()).filter(|&t| y[t] * side > 0.0),
            |t| self.gradient[t],
            |t| self.at_lower(t),
            |t| self.at_upper(t),
        )
    }

    fn offset(
        &self,
        members: impl Iterator<Item = usize> + Clone,
        value: impl Fn(usize) -> f64,
        below: impl Fn(usize) -> bool,
        above: impl Fn(usize) -> bool,
    ) -> f64 {
        let (mut sum, mut count) = (0.0, 0usize);
        let (mut highest, mut lowest) = (f64::INFINITY, f64::NEG_INFINITY);
        for t in members {
            let v = value(t);
            if !self.at_upper(t) && !self.at_lower(t) {
                sum += v;
                count += 1;
            }
            // (`min` and `max` pass over NaN, as MATLAB's do)
            if below(t) {
                highest = highest.min(v);
            }
            if above(t) {
                lowest = lowest.max(v);
            }
        }
        if count > 0 {
            return sum / count as f64;
        }
        match (highest.is_finite(), lowest.is_finite()) {
            (true, true) => (highest + lowest) / 2.0,
            (true, false) => highest,
            (false, true) => lowest,
            (false, false) => 0.0,
        }
    }
}
