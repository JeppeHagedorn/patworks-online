//! Support vector machines: the solvers of the dual problems and the models
//! made from them.
//!
//! | Module         | PATworks source                                        |
//! |----------------|--------------------------------------------------------|
//! | [`smo`]        | `+internal/+kernel/smoSolve.m`: SMO with second-order working sets, for one or two equality constraints |
//! | [`platt`]      | `+classification/+internal/svmBinaryFit.m`: Platt's SMO |
//! | [`svr`]        | `+regression/SVR.m`, `+internal/svrDualFit.m`          |
//! | [`one_class`]  | `+outliers/OneClassSVM.m`                              |
//! | [`svmda`]      | `+classification/SVMDA.m`, `svcDualFit.m`, `plattSigmoidFit.m`, `plattProbability.m` and `pairwiseCoupling.m` of its `+internal` |
//!
//! The kernels are those of [`crate::regressors::kernel`]
//! (`+internal/+kernel/kernelMatrix.m` and `medianScale.m`). No solver draws
//! random numbers; the inner folds of SVMDA's probabilities are drawn.

pub mod one_class;
pub mod platt;
pub mod smo;
pub mod svmda;
pub mod svr;

use crate::error::{Error, Result};
use crate::export_model::kernel::Expansion;
use crate::matrix::{dot, Mat};
use crate::regressors::kernel::{kernel_matrix_svm, median_scale, KernelKind, KernelSpec};
use crate::regressors::linalg::{column_means, column_scales, standardize};

/// The options that the models share, with PATworks' defaults (SVMDA's kernel
/// is linear).
#[derive(Clone, Debug, PartialEq)]
pub struct MachineOptions {
    pub kernel: KernelKind,
    /// `None` is "auto": the median distance between calibration rows / sqrt(2).
    pub kernel_scale: Option<f64>,
    pub degree: i32,
    pub coef0: f64,
    /// Autoscale the variables.
    pub scale: bool,
    pub tolerance: f64,
    /// Pair updates at most.
    pub max_iterations: usize,
    /// Memory for kernel values, in MB.
    pub cache_size_mb: f64,
}

impl Default for MachineOptions {
    fn default() -> Self {
        MachineOptions {
            kernel: KernelKind::Rbf,
            kernel_scale: None,
            degree: 3,
            coef0: 1.0,
            scale: true,
            tolerance: 1e-3,
            max_iterations: 100_000,
            cache_size_mb: 128.0,
        }
    }
}

impl MachineOptions {
    /// `width`: the id for a wrong `kernel_scale`.
    fn check(&self, width: &'static str) -> Result<()> {
        let positive = |v: f64| v.is_finite() && v > 0.0;
        if self.kernel_scale.is_some_and(|s| !positive(s)) {
            return Err(Error::new(
                width,
                "KernelScale must be \"auto\" or a positive finite number.",
            ));
        }
        if !self.coef0.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Coef0 must be finite.",
            ));
        }
        for (name, good) in [
            ("Degree", self.degree > 0),
            ("Tolerance", positive(self.tolerance)),
            ("MaxIterations", self.max_iterations > 0),
            ("CacheSizeMB", positive(self.cache_size_mb)),
        ] {
            if !good {
                return Err(Error::new(
                    "MATLAB:validators:mustBePositive",
                    format!("{name} must be a positive finite number."),
                ));
            }
        }
        Ok(())
    }
}

/// How a fit saw its calibration rows, to see new rows the same way.
#[derive(Clone, Debug)]
pub struct Inputs {
    pub x_mean: Vec<f64>,
    pub x_scale: Vec<f64>,
    /// `None` for the linear kernel, which has no width.
    pub kernel_scale: Option<f64>,
    kernel: KernelSpec,
    cache_size_mb: f64,
}

impl Inputs {
    /// Learn from `x`; also the standardised rows.
    fn learn(x: &Mat, options: &MachineOptions) -> (Inputs, Mat) {
        let (x_mean, x_scale) = if options.scale {
            let means = column_means(x);
            let scales = column_scales(x, &means);
            (means, scales)
        } else {
            (vec![0.0; x.cols], vec![1.0; x.cols])
        };
        let z = standardize(x, &x_mean, &x_scale);
        let kernel_scale = (options.kernel != KernelKind::Linear)
            .then(|| options.kernel_scale.unwrap_or_else(|| median_scale(&z)));
        let inputs = Inputs {
            x_mean,
            x_scale,
            kernel_scale,
            kernel: KernelSpec {
                kind: options.kernel,
                scale: kernel_scale.unwrap_or(1.0),
                degree: options.degree,
                offset: options.coef0,
            },
            cache_size_mb: options.cache_size_mb,
        };
        (inputs, z)
    }

    /// Machines for an exported program: the multipliers of `centers`, those of
    /// one after those of another, and the offset of each.
    fn portable<'a>(&'a self, centers: &'a Mat, coef: Vec<f64>, bias: Vec<f64>) -> Expansion<'a> {
        Expansion {
            center: &self.x_mean,
            scale: &self.x_scale,
            spec: self.kernel,
            centers,
            coef,
            gain: vec![1.0; bias.len()],
            mean: vec![0.0; bias.len()],
            bias,
        }
    }

    /// Rows in the units of the calibration as the kernel sees them.
    fn seen(&self, x: &Mat) -> Mat {
        standardize(x, &self.x_mean, &self.x_scale)
    }

    /// `K(z, support) * coefficients + offset` for rows [`seen`](Self::seen),
    /// in blocks whose kernel values fit in the memory given
    /// (`kernelPredict.m`).
    fn expand(&self, z: &Mat, support: &Mat, coefficients: &[f64], offset: f64) -> Vec<f64> {
        let bytes = self.cache_size_mb * 1024.0 * 1024.0;
        let batch = (bytes / (8.0 * support.rows.max(1) as f64)).floor() as usize;
        let rows: Vec<usize> = (0..z.rows).collect();
        let mut out = Vec::with_capacity(z.rows);
        for block in rows.chunks(batch.max(1)) {
            let k = kernel_matrix_svm(&z.select_rows(block), support, &self.kernel);
            out.extend((0..k.rows).map(|i| dot(k.row(i), coefficients) + offset));
        }
        out
    }
}

/// How the solver ended (`Convergence`).
#[derive(Clone, Debug)]
pub struct Convergence {
    pub converged: bool,
    /// Largest violation of the optimality conditions.
    pub kkt_residual: f64,
    pub iterations: usize,
    pub stop_reason: &'static str,
    /// The dual objective, to be maximised.
    pub dual_objective: f64,
    pub support_vectors: usize,
    /// Support vectors at the upper bound.
    pub bounded: usize,
    pub kernel_cache_bytes: usize,
}

impl Convergence {
    fn of(solution: &smo::Solution, support_vectors: usize, bounded: usize) -> Convergence {
        Convergence {
            converged: solution.converged,
            kkt_residual: solution.maximal_violation,
            iterations: solution.iterations,
            stop_reason: solution.stop_reason,
            dual_objective: -solution.objective,
            support_vectors,
            bounded,
            kernel_cache_bytes: solution.kernel_cache_bytes,
        }
    }
}

/// Kernel values `k(x, x)` of every row (`kernelDiagonal.m`).
fn kernel_diagonal(x: &Mat, spec: &KernelSpec) -> Vec<f64> {
    (0..x.rows)
        .map(|i| {
            let square = dot(x.row(i), x.row(i));
            let inner = square / (spec.scale * spec.scale) + spec.offset;
            match spec.kind {
                KernelKind::Linear => square,
                KernelKind::Rbf => 1.0,
                KernelKind::Polynomial => inner.powi(spec.degree),
                KernelKind::Sigmoid => inner.tanh(),
            }
        })
        .collect()
}

/// Kernel values between the rows of `x`, by column: the whole matrix when it
/// fits in `budget` bytes, else the columns used last.
struct KernelColumns<'a> {
    x: &'a Mat,
    spec: KernelSpec,
    /// The whole matrix. It is symmetric to the last bit, so a row is a column.
    gram: Option<Mat>,
    kept: Vec<Vec<f64>>,
    /// The row each of `kept` belongs to; `usize::MAX` for none.
    rows: Vec<usize>,
    /// The place that is written next.
    next: usize,
    /// Memory for kernel values, in bytes.
    bytes: usize,
    /// Whether every kernel value so far is a finite number.
    finite: bool,
}

impl<'a> KernelColumns<'a> {
    /// `fewest` columns are kept however small the budget is.
    fn new(x: &'a Mat, spec: &KernelSpec, cache_size_mb: f64, fewest: usize) -> Self {
        let m = x.rows;
        let budget = (cache_size_mb * 1024.0 * 1024.0).floor().max(0.0);
        let column = 8.0 * m as f64;
        let whole = column * m as f64 <= budget;
        let kept = if whole {
            0
        } else {
            m.min(fewest.max((budget / column).floor() as usize))
        };
        let gram = whole.then(|| kernel_matrix_svm(x, x, spec));
        KernelColumns {
            x,
            spec: *spec,
            finite: gram.as_ref().is_none_or(Mat::is_finite),
            gram,
            kept: vec![Vec::new(); kept],
            rows: vec![usize::MAX; kept],
            next: 0,
            bytes: 8 * m * if whole { m } else { kept },
        }
    }

    /// Copy the kernel values between every row and `row` to `out`.
    fn column(&mut self, row: usize, out: &mut Vec<f64>) {
        out.clear();
        if let Some(gram) = &self.gram {
            out.extend_from_slice(gram.row(row));
        } else if let Some(at) = self.rows.iter().position(|r| *r == row) {
            out.extend_from_slice(&self.kept[at]);
        } else {
            let column = kernel_matrix_svm(self.x, &self.x.select_rows(&[row]), &self.spec);
            self.finite &= column.is_finite();
            out.extend_from_slice(&column.data);
            if !self.kept.is_empty() {
                self.kept[self.next] = column.data;
                self.rows[self.next] = row;
                self.next = (self.next + 1) % self.kept.len();
            }
        }
    }
}

/// The largest value and its place, as MATLAB's `max`: NaN is passed over,
/// the first of equal values counts. `None` when there is nothing but NaN.
fn largest(values: impl Iterator<Item = (usize, f64)>) -> Option<(usize, f64)> {
    let mut best: Option<(usize, f64)> = None;
    for (i, v) in values {
        if best.map_or(!v.is_nan(), |(_, b)| v > b) {
            best = Some((i, v));
        }
    }
    best
}
