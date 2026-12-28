//! `patworks.regression.SVR`: support vector regression of one response
//! (Vapnik 1995; the nu form of Schölkopf et al. 2000).
//!
//! The response is centred and divided by its standard deviation, so that the
//! tube and the penalty do not depend on its unit. The dual problem has two
//! multipliers per row, `a` (the row lies above the tube) and `a*` (below):
//!
//! ```text
//! epsilon: 0.5 b' K b - z' b + epsilon * sum(a + a*),   sum(b) = 0
//! nu:      0.5 b' K b - z' b,   sum(a) = sum(a*) = C nu n / 2
//! ```
//!
//! with `b = a - a*` and both in `[0, C]`. The prediction is
//! `mean + sd * (K(x, support) b + bias)`; rows inside the tube have `b = 0`
//! and take no part in it.

use super::smo::{self, Formulation, Problem, SmoSettings};
use super::{Convergence, Inputs, MachineOptions};
use crate::error::{Error, Result};
use crate::export_model::kernel::Expansion;
use crate::matrix::{dot, Mat};
use crate::preprocess::portable::Stage;
use crate::regressors::kernel::KernelKind;
use crate::regressors::linalg::{at_v, std_vec};
use crate::regressors::{check_features, check_two_rows, check_xy};

/// What sets the width of the tube.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Tube {
    /// Half-width in standard deviations of the response.
    Epsilon(f64),
    /// nu in (0, 1]: at most this share of the rows outside the tube, at least
    /// this share support vectors.
    Nu(f64),
}

#[derive(Clone, Debug, PartialEq)]
pub struct SvrOptions {
    pub tube: Tube,
    /// Penalty C of an error outside the tube.
    pub box_constraint: f64,
    pub machine: MachineOptions,
}

impl Default for SvrOptions {
    fn default() -> Self {
        SvrOptions {
            tube: Tube::Epsilon(0.1),
            box_constraint: 1.0,
            machine: MachineOptions::default(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Svr {
    pub inputs: Inputs,
    pub y_mean: f64,
    pub y_scale: f64,
    /// `a` and `a*` of every calibration row.
    pub alpha: Vec<f64>,
    pub alpha_star: Vec<f64>,
    /// Calibration rows with `a - a*` not 0, and that difference.
    pub support: Vec<usize>,
    pub coefficients: Vec<f64>,
    /// Those rows, standardised.
    support_vectors: Mat,
    /// Offset in standard deviations of the response.
    pub bias: f64,
    /// Half-width of the tube in the unit of the response.
    pub fitted_epsilon: f64,
    /// Linear kernel only: coefficients and intercept in original units.
    pub linear: Option<(Vec<f64>, f64)>,
    pub convergence: Convergence,
}

/// The kernel memory of each of the three places that hold kernel values in
/// PATworks (`CacheSizeMB / (3 * Concurrency)`, one response at a time here).
const SHARE: f64 = 3.0;

impl Svr {
    pub fn fit(x: &Mat, y: &[f64], options: &SvrOptions) -> Result<Svr> {
        let c = options.box_constraint;
        options.machine.check("patworks:regression:KernelScale")?;
        let wrong = match options.tube {
            Tube::Epsilon(e) if !(e.is_finite() && e >= 0.0) => {
                Some("Epsilon must be a finite number of 0 or more.")
            }
            Tube::Nu(nu) if !(nu > 0.0 && nu <= 1.0) => Some("Nu must be above 0 and at most 1."),
            _ if !(c.is_finite() && c > 0.0) => {
                Some("BoxConstraint must be a positive finite number.")
            }
            _ => None,
        };
        if let Some(text) = wrong {
            return Err(Error::new("MATLAB:validators:mustBePositive", text));
        }
        check_xy(x, y)?;
        let n = x.rows;
        check_two_rows(n)?;
        let (inputs, rows) = Inputs::learn(x, &options.machine);
        let y_mean = y.iter().sum::<f64>() / n as f64;
        let deviation = std_vec(y);
        let y_scale = if deviation > 0.0 { deviation } else { 1.0 };
        let z: Vec<f64> = y.iter().map(|v| (v - y_mean) / y_scale).collect();

        // Two multipliers per row: a with the label 1, then a* with -1.
        let half = |of: &dyn Fn(f64) -> f64| z.iter().map(|v| of(*v)).collect::<Vec<f64>>();
        let (formulation, start, p) = match options.tube {
            Tube::Epsilon(e) => (
                Formulation::Standard,
                vec![0.0; n],
                [half(&|v| e - v), half(&|v| e + v)],
            ),
            Tube::Nu(nu) => {
                let mut left = c * nu * n as f64 / 2.0;
                let first = |_| {
                    let a = left.min(c);
                    left -= a;
                    a
                };
                (
                    Formulation::Nu,
                    (0..n).map(first).collect(),
                    [half(&|v| -v), z.clone()],
                )
            }
        };
        let twice: Vec<usize> = (0..n).chain(0..n).collect();
        let labels: Vec<f64> = (0..2 * n).map(|t| if t < n { 1.0 } else { -1.0 }).collect();
        let problem = Problem {
            x: &rows,
            index: &twice,
            y: &labels,
            p: &p.concat(),
            bound: &vec![c; 2 * n],
        };
        let settings = SmoSettings {
            kernel: inputs.kernel,
            tolerance: options.machine.tolerance,
            max_iterations: options.machine.max_iterations,
            cache_size_mb: options.machine.cache_size_mb / SHARE,
            formulation,
        };
        let solution = smo::solve(&problem, &[start.clone(), start].concat(), &settings);

        let (alpha, alpha_star) = solution.alpha.split_at(n);
        let b: Vec<f64> = alpha.iter().zip(alpha_star).map(|(a, s)| a - s).collect();
        let bias = -solution.rho;
        let epsilon = match options.tube {
            Tube::Epsilon(e) => e,
            Tube::Nu(_) => -solution.r.unwrap_or(f64::NAN),
        };
        // The objective too: with kernel values beyond the range of a double the
        // solver can stop at the start, multipliers of 0 and no fit (PATworks
        // returns that model, not converged).
        let results = [&bias, &epsilon, &solution.objective];
        if !b.iter().chain(results).all(|v| v.is_finite()) {
            return Err(Error::new(
                "patworks:regression:NumericalRange",
                "SVR arithmetic exceeded numeric range; rescale inputs or BoxConstraint.",
            ));
        }
        let support: Vec<usize> = (0..n).filter(|&i| b[i] != 0.0).collect();
        let bounded = b.iter().filter(|b| b.abs() >= c).count();
        let linear = (options.machine.kernel == KernelKind::Linear).then(|| {
            let weight: Vec<f64> = at_v(&rows, &b)
                .iter()
                .zip(&inputs.x_scale)
                .map(|(w, s)| w / s * y_scale)
                .collect();
            let intercept = y_mean + y_scale * bias - dot(&inputs.x_mean, &weight);
            (weight, intercept)
        });
        Ok(Svr {
            convergence: Convergence::of(&solution, support.len(), bounded),
            coefficients: support.iter().map(|&i| b[i]).collect(),
            support_vectors: rows.select_rows(&support),
            alpha: alpha.to_vec(),
            alpha_star: alpha_star.to_vec(),
            fitted_epsilon: epsilon * y_scale,
            inputs,
            y_mean,
            y_scale,
            support,
            bias,
            linear,
        })
    }

    /// The model as stages of an exported program.
    pub fn portable(&self) -> Result<Vec<Stage>> {
        let coef = self.coefficients.clone();
        let machine = self
            .inputs
            .portable(&self.support_vectors, coef, vec![self.bias]);
        Expansion {
            gain: vec![self.y_scale],
            mean: vec![self.y_mean],
            ..machine
        }
        .stages()
    }

    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        check_features(x, self.inputs.x_mean.len())?;
        let mut values = self.inputs.expand(
            &self.inputs.seen(x),
            &self.support_vectors,
            &self.coefficients,
            self.bias,
        );
        if !values.iter().all(|v| v.is_finite()) {
            return Err(Error::new(
                "patworks:regression:KernelRange",
                "Kernel arithmetic exceeded numeric range; rescale predictors.",
            ));
        }
        for v in &mut values {
            *v = self.y_mean + *v * self.y_scale;
        }
        Ok(values)
    }
}
