//! Kernel PCA (Schölkopf, Smola and Müller 1998): PCA in the feature space of
//! a kernel. Port of `patworks.decomposition.KernelPCA`.
//!
//! The kernel matrix of the n centred training rows, centred in the feature
//! space, is taken apart into its eigenvectors v and eigenvalues l; the scores
//! are v sqrt(l), and a new row gets its centred kernel against the training
//! rows times v / sqrt(l). That matrix has no negative eigenvalue beyond
//! rounding, so the singular values of the one-sided Jacobi method (`svd`) are
//! its eigenvalues.

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::Mat;
use crate::regressors::kernel::{
    center_kernel, center_test_kernel, kernel_matrix_pls, kernel_scale, KernelKind, KernelSpec,
};
use crate::regressors::linalg::{matmul, standardize};
use crate::svd::svd_partial;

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
        let kernel = KernelSpec {
            kind: o.kernel,
            scale: o
                .kernel_scale
                .unwrap_or_else(|| kernel_scale(&training, o.kernel)),
            degree: o.degree,
            offset: o.offset,
        };
        let (k, kernel_column_mean, kernel_mean) =
            center_kernel(&kernel_matrix_pls(&training, &training, &kernel));
        if !k.is_finite() {
            return Err(Error::new(
                "MATLAB:eig:matrixWithNaNInf",
                "The kernel of these spectra exceeds numeric range; take a larger KernelScale or a lower Degree.",
            ));
        }
        let svd = svd_partial(&k, count.min(n));
        let cut = (n as f64 * spacing(svd.s[0])).max(f64::MIN_POSITIVE);
        let positive = svd.s.iter().filter(|v| **v > cut).count();
        if count == 0 || count > positive {
            return Err(Error::new(
                "patworks:decomposition:TooManyComponents",
                format!("The centred kernel has {positive} positive eigenvalue{}, one for each component there can be; NumComponents is {count}.", if positive == 1 { "" } else { "s" }),
            ));
        }
        let total: f64 = svd.s[..positive].iter().sum();
        let eigenvalues = svd.s[..count].to_vec();
        let mut scores = Mat::zeros(n, count);
        let mut dual_coefficients = Mat::zeros(n, count);
        for (a, value) in eigenvalues.iter().enumerate() {
            let vector = svd.v.column(a);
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
