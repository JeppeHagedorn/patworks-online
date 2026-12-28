//! Kernel PCA (Schölkopf, Smola and Müller 1998): PCA in the feature space of
//! a kernel. Port of `patworks.decomposition.KernelPCA`.
//!
//! The kernel matrix of the n centred training rows, centred in the feature
//! space, is taken apart into its eigenvectors v and eigenvalues l; the scores
//! are v sqrt(l), and a new row gets its centred kernel against the training
//! rows times v / sqrt(l). The eigenvalues come from its tridiagonal form, and
//! of the vectors only those that are kept (`topsvd::symmetric_top`): MATLAB's
//! `eig` finds them all.

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::Mat;
use crate::regressors::kernel::{
    center_kernel, center_test_kernel, kernel_matrix_pls, kernel_scale, KernelKind, KernelSpec,
};
use crate::regressors::linalg::{matmul, standardize};
use crate::topsvd::{symmetric_top, SymmetricTop};

#[derive(Clone, Debug)]
pub struct KernelPcaOptions {
    pub num_components: usize,
    /// rbf, polynomial or linear.
    pub kernel: KernelKind,
    /// `None`: from the training rows (`kernelScale`).
    pub kernel_scale: Option<f64>,
    pub degree: i32,
    pub offset: f64,
    pub scale: bool,
}

impl Default for KernelPcaOptions {
    fn default() -> Self {
        Self {
            num_components: 2,
            kernel: KernelKind::Rbf,
            kernel_scale: None,
            degree: 2,
            offset: 1.0,
            scale: false,
        }
    }
}

/// A fitted kernel PCA.
#[derive(Clone, Debug)]
pub struct KernelPca {
    pub mean: Vec<f64>,
    pub scale: Vec<f64>,
    /// The centred (scaled) training rows.
    pub training: Mat,
    pub kernel: KernelSpec,
    pub kernel_column_mean: Vec<f64>,
    pub kernel_mean: f64,
    /// Of the centred kernel matrix, the k largest.
    pub eigenvalues: Vec<f64>,
    /// Their shares of the sum of all positive ones: of the variance in the
    /// feature space, not in the spectra.
    pub explained_variance_ratio: Vec<f64>,
    /// n x k.
    pub scores: Mat,
    /// n x k: a row's centred kernel times these gives its scores.
    pub dual_coefficients: Mat,
}

/// A width as it is told: three digits.
fn told(width: f64) -> String {
    if (1e-3..1e5).contains(&width) {
        let digits = (2 - width.log10().floor() as i32).max(0) as usize;
        format!("{width:.digits$}")
    } else {
        format!("{width:.2e}")
    }
}

/// How to come to a kernel with enough components, for the refusal of `count`.
fn advice(training: &Mat, count: usize, positive: usize, o: &KernelPcaOptions) -> String {
    let n = training.rows;
    let given = o.kernel_scale.filter(|_| o.kernel != KernelKind::Linear);
    if training.data.iter().all(|v| *v == 0.0) || (positive == 0 && given.is_none()) {
        return format!(". These {n} spectra do not differ.");
    }
    // A width that is far too large, if the kernel's own gives more components.
    let own = given.and_then(|_| {
        let kernel = o.on(training, None);
        let decomposed = Decomposed::of(training, &kernel, 1).ok()?;
        Some((kernel.scale, decomposed.positive))
    });
    if let (Some(width), Some((own, best))) = (given, own.filter(|(_, best)| *best > positive)) {
        let fewer = match best {
            _ if count <= best => String::new(),
            1 => ", and 1 component, as it gives no more".into(),
            _ => format!(", and {best} components or fewer, as it gives no more"),
        };
        return format!(". With KernelScale {} the kernel hardly tells these spectra apart: \"auto\" gives {}, so take a width nearer to that{fewer}.", told(width), told(own));
    }
    if count >= n {
        return format!(
            "; {n} samples have {} at most, so take fewer components.",
            n - 1
        );
    }
    match positive {
        0 => ". Take a smaller KernelScale and fewer components.".into(),
        1 => "; take 1 component.".into(),
        _ => format!("; take {positive} components or fewer."),
    }
}

impl KernelPcaOptions {
    /// The kernel for these training rows, of a width of its own where `width` is none.
    fn on(&self, training: &Mat, width: Option<f64>) -> KernelSpec {
        KernelSpec {
            kind: self.kernel,
            scale: width.unwrap_or_else(|| kernel_scale(training, self.kernel)),
            degree: self.degree,
            offset: self.offset,
        }
    }
}

/// The centred kernel matrix of training rows, taken apart.
struct Decomposed {
    column_mean: Vec<f64>,
    mean: f64,
    /// Of the matrix over `unit`.
    top: SymmetricTop,
    unit: f64,
    /// How many eigenvalues count as above 0.
    positive: usize,
}

impl Decomposed {
    fn of(training: &Mat, kernel: &KernelSpec, count: usize) -> Result<Self> {
        let n = training.rows;
        let (k, column_mean, mean) = center_kernel(&kernel_matrix_pls(training, training, kernel));
        if !k.is_finite() {
            return Err(Error::new(
                "MATLAB:eig:matrixWithNaNInf",
                "The kernel of these spectra exceeds numeric range; take a larger KernelScale or a lower Degree.",
            ));
        }
        // At a power of two near its largest value, so that no square leaves the
        // range of numbers.
        let largest = k.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let unit = if largest > 0.0 {
            2f64.powi((largest.log2().round() as i32).clamp(-1000, 1000))
        } else {
            1.0
        };
        let scaled = k.data.iter().map(|v| v / unit).collect();
        let top = symmetric_top(scaled, n, count, |first| {
            (n as f64 * spacing(first)).max(f64::MIN_POSITIVE / unit)
        });
        let positive = if largest > 0.0 { top.above } else { 0 };
        Ok(Self {
            column_mean,
            mean,
            top,
            unit,
            positive,
        })
    }
}

impl KernelPca {
    pub fn fit(x: &Mat, o: &KernelPcaOptions) -> Result<Self> {
        let n = x.rows;
        let count = o.num_components;
        if n < 2 {
            return Err(Error::new(
                "patworks:decomposition:TooFewSamples",
                "KernelPCA requires at least two calibration samples.",
            ));
        }
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite (no NaN or Inf).",
            ));
        }
        let mean = x.column_means();
        let scale = if o.scale {
            crate::columns::column_sd(x, &mean).0
        } else {
            vec![1.0; x.cols]
        };
        let training = standardize(x, &mean, &scale);
        let kernel = o.on(&training, o.kernel_scale);
        let Decomposed {
            column_mean: kernel_column_mean,
            mean: kernel_mean,
            top,
            unit,
            positive,
        } = Decomposed::of(&training, &kernel, count)?;
        if count == 0 || count > positive {
            return Err(Error::new(
                "patworks:decomposition:TooManyComponents",
                format!("The centred kernel has {positive} positive eigenvalue{}, one for each component there can be; NumComponents is {count}{}", if positive == 1 { "" } else { "s" }, advice(&training, count, positive, o)),
            ));
        }
        let total = top.sum_above * unit;
        let eigenvalues: Vec<f64> = top.values.iter().map(|v| v * unit).collect();
        let mut scores = Mat::zeros(n, count);
        let mut dual_coefficients = Mat::zeros(n, count);
        for (a, (value, vector)) in eigenvalues.iter().zip(&top.vectors).enumerate() {
            // Sign: the largest score, the first of equal ones, is positive.
            let mut best = 0;
            for (i, v) in vector.iter().enumerate() {
                if v.abs() > vector[best].abs() {
                    best = i;
                }
            }
            let root = if vector[best] < 0.0 {
                -value.sqrt()
            } else {
                value.sqrt()
            };
            for (i, v) in vector.iter().enumerate() {
                scores.data[i * count + a] = v * root;
                dual_coefficients.data[i * count + a] = v / root;
            }
        }
        Ok(Self {
            mean,
            scale,
            training,
            kernel,
            kernel_column_mean,
            kernel_mean,
            explained_variance_ratio: eigenvalues.iter().map(|v| v / total).collect(),
            eigenvalues,
            scores,
            dual_coefficients,
        })
    }

    /// Scores of new rows.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        if x.cols != self.mean.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.mean.len(),
                    x.cols
                ),
            ));
        }
        let z = standardize(x, &self.mean, &self.scale);
        let k = kernel_matrix_pls(&z, &self.training, &self.kernel);
        Ok(matmul(
            &center_test_kernel(&k, &self.kernel_column_mean, self.kernel_mean),
            &self.dual_coefficients,
        ))
    }
}
