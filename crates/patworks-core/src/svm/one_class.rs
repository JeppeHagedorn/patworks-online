//! `patworks.outliers.OneClassSVM`: a boundary around the calibration rows
//! that leaves about the share nu of them outside (Schölkopf et al. 2001).
//!
//! The dual problem has one multiplier per row:
//!
//! ```text
//! minimise 0.5 a' K a,   0 <= a <= 1,   sum(a) = nu n
//! ```
//!
//! and a row is inside where `f(x) = K(x, support) a - rho` is not below 0. At
//! most nu n rows can have `a = 1`, those outside; at least nu n have `a > 0`
//! (the nu-property). With the Gaussian kernel it is support vector data
//! description, the smallest sphere in feature space (Tax and Duin 2004).

use super::smo::{self, Formulation, Problem, SmoSettings};
use super::{Convergence, Inputs, MachineOptions};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::regressors::check_features;

#[derive(Clone, Debug, PartialEq)]
pub struct OneClassOptions {
    /// Share of the calibration rows to leave outside, in (0, 1].
    pub nu: f64,
    pub machine: MachineOptions,
}

impl Default for OneClassOptions {
    fn default() -> Self {
        OneClassOptions {
            nu: 0.05,
            machine: MachineOptions::default(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct OneClass {
    pub inputs: Inputs,
    /// Calibration rows with a multiplier above 0, and that multiplier.
    pub support: Vec<usize>,
    pub coefficients: Vec<f64>,
    /// Those rows, standardised.
    support_vectors: Mat,
    /// Offset of the decision function.
    pub rho: f64,
    pub convergence: Convergence,
}

fn out_of_range() -> Error {
    Error::new(
        "patworks:outliers:NumericalRange",
        "One-class SVM arithmetic exceeded numeric range; rescale predictors.",
    )
}

impl OneClass {
    pub fn fit(x: &Mat, options: &OneClassOptions) -> Result<OneClass> {
        options.machine.check("patworks:outliers:KernelScale")?;
        if !(options.nu > 0.0 && options.nu <= 1.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Nu must be above 0 and at most 1.",
            ));
        }
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Value must be finite.",
            ));
        }
        let n = x.rows;
        if n < 2 {
            return Err(Error::new(
                "patworks:outliers:TooFewSamples",
                "At least two calibration rows are required.",
            ));
        }
        let (inputs, rows) = Inputs::learn(x, &options.machine);
        // The start of LIBSVM: 1 for the first rows, the rest of the sum for the next.
        let total = options.nu * n as f64;
        let start: Vec<f64> = (0..n).map(|i| (total - i as f64).clamp(0.0, 1.0)).collect();
        let index: Vec<usize> = (0..n).collect();
        let ones = vec![1.0; n];
        let problem = Problem {
            x: &rows,
            index: &index,
            y: &ones,
            p: &vec![0.0; n],
            bound: &ones,
        };
        let settings = SmoSettings {
            kernel: inputs.kernel,
            tolerance: options.machine.tolerance,
            max_iterations: options.machine.max_iterations,
            cache_size_mb: options.machine.cache_size_mb,
            formulation: Formulation::Standard,
        };
        let solution = smo::solve(&problem, &start, &settings);
        // (the objective too, as in SVR: without it a kernel beyond the range
        // of a double can leave the start as it was)
        let results = [&solution.rho, &solution.objective];
        if !solution.alpha.iter().chain(results).all(|v| v.is_finite()) {
            return Err(out_of_range());
        }
        let alpha = &solution.alpha;
        let support: Vec<usize> = (0..n).filter(|&i| alpha[i] > 0.0).collect();
        let bounded = alpha.iter().filter(|a| **a >= 1.0).count();
        Ok(OneClass {
            convergence: Convergence::of(&solution, support.len(), bounded),
            coefficients: support.iter().map(|&i| alpha[i]).collect(),
            support_vectors: rows.select_rows(&support),
            rho: solution.rho,
            inputs,
            support,
        })
    }

    /// `f(x)`: above 0 inside the boundary, below 0 outside.
    pub fn decision(&self, x: &Mat) -> Result<Vec<f64>> {
        check_features(x, self.inputs.x_mean.len())?;
        let values = self.inputs.expand(
            &self.inputs.seen(x),
            &self.support_vectors,
            &self.coefficients,
            -self.rho,
        );
        if !values.iter().all(|v| v.is_finite()) {
            return Err(out_of_range());
        }
        Ok(values)
    }

    /// The anomaly score `-f(x) / |rho|` of a decision value: above 0 outside.
    pub fn anomaly(&self, decision: f64) -> f64 {
        -decision / self.rho.abs().max(f64::MIN_POSITIVE)
    }
}
