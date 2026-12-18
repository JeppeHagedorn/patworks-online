//! Kernel functions of KernelPLS and LSSVM, as PATworks evaluates them.
//!
//! PATworks has two kernel helpers, and this module keeps both:
//! `+internal/kernelMatrix.m` (KernelPLS, KernelPCA: the Gaussian distances
//! formed about the mean row of B, negative rounding clipped) and
//! `+internal/+kernel/kernelMatrix.m` (LSSVM, SVR, SVMDA: about the first
//! row of B, entries whose expanded distance is within rounding of zero
//! recomputed directly from the differences). Both give
//! `exp(-|a-b|^2 / (2 s^2))`; they differ only in rounding.

use super::linalg::mul_bt;
use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, Mat};

/// Kernel family.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KernelKind {
    /// `x'z`.
    Linear,
    /// `exp(-|x-z|^2 / (2 s^2))`.
    Rbf,
    /// `(x'z / s^2 + offset)^degree`.
    Polynomial,
    /// `tanh(x'z / s^2 + coef0)` (LSSVM only).
    Sigmoid,
}

impl KernelKind {
    pub fn parse(text: &str, allow_sigmoid: bool) -> Result<KernelKind> {
        match text.to_ascii_lowercase().as_str() {
            "linear" => Ok(KernelKind::Linear),
            "rbf" => Ok(KernelKind::Rbf),
            "polynomial" => Ok(KernelKind::Polynomial),
            "sigmoid" if allow_sigmoid => Ok(KernelKind::Sigmoid),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                if allow_sigmoid {
                    "Kernel must be \"linear\", \"rbf\", \"polynomial\" or \"sigmoid\"."
                } else {
                    "Kernel must be \"rbf\", \"polynomial\" or \"linear\"."
                },
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            KernelKind::Linear => "linear",
            KernelKind::Rbf => "rbf",
            KernelKind::Polynomial => "polynomial",
            KernelKind::Sigmoid => "sigmoid",
        }
    }
}

/// A kernel width given by the user: `None` is "auto", else a positive
/// finite number (`patworks:regression:KernelScale` otherwise).
pub fn check_kernel_scale(value: Option<f64>) -> Result<Option<f64>> {
    match value {
        None => Ok(None),
        Some(s) if s.is_finite() && s > 0.0 => Ok(Some(s)),
        Some(_) => Err(Error::new(
            "patworks:regression:KernelScale",
            "KernelScale must be \"auto\" or a positive finite number.",
        )),
    }
}

/// MATLAB `round(linspace(1, n, k))` as 0-based rows (`n > k`).
fn spread_rows(n: usize, k: usize) -> Vec<usize> {
    (0..k)
        .map(|i| {
            let v = 1.0 + (n - 1) as f64 * i as f64 / (k - 1) as f64;
            (v.round() as usize).max(1) - 1
        })
        .collect()
}

/// The median heuristic (`+internal/+kernel/medianScale.m`, and the "rbf"
/// branch of `+internal/kernelScale.m`): `median(d) / sqrt(2)` over the
/// distances between all pairs of rows (rows `round(linspace(1,n,500))`
/// when n > 500; zero distances ignored when the median is zero; `sqrt(2)`
/// as the median when all rows are equal).
pub fn median_scale(z: &Mat) -> f64 {
    let rows: Vec<usize> = if z.rows > 500 {
        spread_rows(z.rows, 500)
    } else {
        (0..z.rows).collect()
    };
    let x = z.select_rows(&rows);
    let n = x.rows;
    let means = x.column_means();
    let mut c = x.clone();
    for i in 0..n {
        for (v, m) in c.row_mut(i).iter_mut().zip(&means) {
            *v -= m;
        }
    }
    let squares: Vec<f64> = (0..n).map(|i| dot(c.row(i), c.row(i))).collect();
    let p = c.cols as f64;
    let mut distances = Vec::with_capacity(n * n.saturating_sub(1) / 2);
    // MATLAB's triu(true(n),1) in column-major order; the order does not
    // matter for the median.
    for j in 0..n {
        for i in 0..j {
            let sums = squares[i] + squares[j];
            let mut d = sums - 2.0 * dot(c.row(i), c.row(j));
            if d <= 16.0 * p * spacing(sums) {
                d = 0.0;
            }
            distances.push(d.sqrt());
        }
    }
    let mut middle = median_of(&distances);
    if !(middle > 0.0) {
        let positive: Vec<f64> = distances.iter().copied().filter(|d| *d > 0.0).collect();
        middle = if positive.is_empty() {
            f64::NAN
        } else {
            median_of(&positive)
        };
    }
    if !(middle > 0.0) || !middle.is_finite() {
        middle = std::f64::consts::SQRT_2;
    }
    middle / std::f64::consts::SQRT_2
}

fn median_of(values: &[f64]) -> f64 {
    if values.is_empty() {
        return f64::NAN;
    }
    crate::bias_correction::median(values)
}

/// `+internal/kernelScale.m`: the "auto" width of KernelPLS. rbf: the
/// median heuristic; polynomial: the root mean squared row norm (1 when it
/// is not positive); linear: 1.
pub fn kernel_scale(z: &Mat, kind: KernelKind) -> f64 {
    match kind {
        KernelKind::Rbf => median_scale(z),
        KernelKind::Polynomial => {
            let n = z.rows.max(1) as f64;
            let s = ((0..z.rows).map(|i| dot(z.row(i), z.row(i))).sum::<f64>() / n).sqrt();
            if s > 0.0 && s.is_finite() {
                s
            } else {
                1.0
            }
        }
        _ => 1.0,
    }
}

/// Parameters of one kernel.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct KernelSpec {
    pub kind: KernelKind,
    /// Width s (unused by the linear kernel).
    pub scale: f64,
    pub degree: i32,
    /// Offset of the polynomial (KernelPLS's `Offset`, LSSVM's `Coef0`)
    /// and the sigmoid.
    pub offset: f64,
}

fn shifted(m: &Mat, reference: &[f64], scale: f64) -> Mat {
    let mut out = m.clone();
    for i in 0..m.rows {
        for (v, r) in out.row_mut(i).iter_mut().zip(reference) {
            *v = (*v - r) / scale;
        }
    }
    out
}

/// `+internal/kernelMatrix.m` (KernelPLS): rows of `a` against rows of `b`.
pub fn kernel_matrix_pls(a: &Mat, b: &Mat, spec: &KernelSpec) -> Mat {
    match spec.kind {
        KernelKind::Linear => mul_bt(a, b),
        KernelKind::Rbf => {
            if a.rows == 0 || b.rows == 0 {
                return Mat::zeros(a.rows, b.rows);
            }
            let reference = b.column_means();
            let aa = shifted(a, &reference, spec.scale);
            let bb = shifted(b, &reference, spec.scale);
            let sa: Vec<f64> = (0..aa.rows).map(|i| dot(aa.row(i), aa.row(i))).collect();
            let sb: Vec<f64> = (0..bb.rows).map(|i| dot(bb.row(i), bb.row(i))).collect();
            let mut k = mul_bt(&aa, &bb);
            for i in 0..a.rows {
                for j in 0..b.rows {
                    let d = sa[i] + sb[j] - 2.0 * k.data[i * b.rows + j];
                    k.data[i * b.rows + j] = (-d.max(0.0) / 2.0).exp();
                }
            }
            k
        }
        _ => {
            let mut k = mul_bt(a, b);
            let s2 = spec.scale * spec.scale;
            for v in &mut k.data {
                *v = (*v / s2 + spec.offset).powi(spec.degree);
            }
            k
        }
    }
}

/// `+internal/+kernel/kernelMatrix.m` (LSSVM): rows of `a` against rows of `b`.
pub fn kernel_matrix_svm(a: &Mat, b: &Mat, spec: &KernelSpec) -> Mat {
    match spec.kind {
        KernelKind::Linear => mul_bt(a, b),
        KernelKind::Rbf => {
            if b.rows == 0 {
                return Mat::zeros(a.rows, 0);
            }
            let reference = b.row(0).to_vec();
            let aa = shifted(a, &reference, spec.scale);
            let bb = shifted(b, &reference, spec.scale);
            let sa: Vec<f64> = (0..aa.rows).map(|i| dot(aa.row(i), aa.row(i))).collect();
            let sb: Vec<f64> = (0..bb.rows).map(|i| dot(bb.row(i), bb.row(i))).collect();
            let mut k = mul_bt(&aa, &bb);
            let p = a.cols as f64;
            for i in 0..a.rows {
                for j in 0..b.rows {
                    let sums = sa[i] + sb[j];
                    let mut d = sums - 2.0 * k.data[i * b.rows + j];
                    if d <= 16.0 * p * spacing(sums) || !d.is_finite() {
                        // Within rounding of zero: the differences themselves.
                        d = a
                            .row(i)
                            .iter()
                            .zip(b.row(j))
                            .map(|(x, z)| {
                                let delta = (x - z) / spec.scale;
                                delta * delta
                            })
                            .sum();
                    }
                    k.data[i * b.rows + j] = (-d.max(0.0) / 2.0).exp();
                }
            }
            k
        }
        KernelKind::Polynomial => {
            let mut k = mul_bt(a, b);
            let s2 = spec.scale * spec.scale;
            for v in &mut k.data {
                *v = (*v / s2 + spec.offset).powi(spec.degree);
            }
            k
        }
        KernelKind::Sigmoid => {
            let mut k = mul_bt(a, b);
            let s2 = spec.scale * spec.scale;
            for v in &mut k.data {
                *v = (*v / s2 + spec.offset).tanh();
            }
            k
        }
    }
}

/// `+internal/centerKernel.m` for the training kernel: `H K H`
/// symmetrised, with the column means and the overall mean kept.
pub fn center_kernel(k: &Mat) -> (Mat, Vec<f64>, f64) {
    let n = k.rows;
    let column_mean = k.column_means();
    let total = column_mean.iter().sum::<f64>() / n.max(1) as f64;
    let mut kc = k.clone();
    for i in 0..n {
        for j in 0..n {
            kc.data[i * n + j] = k.data[i * n + j] - column_mean[j] - column_mean[i] + total;
        }
    }
    for i in 0..n {
        for j in i + 1..n {
            let v = (kc.data[i * n + j] + kc.data[j * n + i]) / 2.0;
            kc.data[i * n + j] = v;
            kc.data[j * n + i] = v;
        }
    }
    (kc, column_mean, total)
}

/// `centerKernel(KT, M, T)`: the kernel of new rows against the training
/// rows, centred with the training means.
pub fn center_test_kernel(kt: &Mat, column_mean: &[f64], total: f64) -> Mat {
    let mut out = kt.clone();
    for i in 0..kt.rows {
        let row_mean = kt.row(i).iter().sum::<f64>() / kt.cols.max(1) as f64;
        for (v, m) in out.row_mut(i).iter_mut().zip(column_mean) {
            *v = *v - m - row_mean + total;
        }
    }
    out
}
