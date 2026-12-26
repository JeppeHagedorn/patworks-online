//! Support vector machines: the solvers of the dual problems and the models
//! made from them.
//!
//! | Module         | PATworks source                                        |
//! |----------------|--------------------------------------------------------|
//! | [`smo`]        | `+internal/+kernel/smoSolve.m`: SMO with second-order working sets, for one or two equality constraints |
//! | [`platt`]      | `+classification/+internal/svmBinaryFit.m`: Platt's SMO |
//!
//! The kernels are those of [`crate::regressors::kernel`]
//! (`+internal/+kernel/kernelMatrix.m` and `medianScale.m`). No solver draws
//! random numbers.

pub mod platt;
pub mod smo;

use crate::matrix::{dot, Mat};
use crate::regressors::kernel::{kernel_matrix_svm, KernelKind, KernelSpec};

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
