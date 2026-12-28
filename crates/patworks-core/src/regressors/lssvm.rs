//! `patworks.regression.LSSVM`: least-squares support vector machine
//! regression (Suykens & Vandewalle 1999), one response.
//!
//! Solves `[0 1'; 1 K+I/Gamma] [b; alpha] = [0; y]`: by Cholesky of
//! `A = (K+K')/2 + I/Gamma` and the Schur complement on the bias when A is
//! positive definite, else on the bordered system (its inverse when
//! MATLAB's `rcond > 1e-12`, else `pinv`). The exact leave-one-out residual
//! of row i is `alpha_i / [inv(H)]_ii` (Cawley & Talbot 2004).

use super::kernel::{check_kernel_scale, kernel_matrix_svm, median_scale, KernelKind, KernelSpec};
use super::linalg::{
    cholesky_upper, column_means, column_scales, guarded_inverse, pinv, solve_r, solve_rt,
    standardize,
};
use super::{check_features, check_two_rows, check_xy};
use crate::error::{Error, Result};
use crate::export_model::kernel::Expansion;
use crate::matrix::{dot, Mat};
use crate::preprocess::portable::Stage;

#[derive(Clone, Debug, PartialEq)]
pub struct LssvmOptions {
    pub gamma: f64,
    pub kernel: KernelKind,
    /// `None` is "auto" (the median heuristic).
    pub kernel_scale: Option<f64>,
    pub degree: i32,
    pub coef0: f64,
    pub scale: bool,
    /// Memory for one prediction kernel block, in MB.
    pub cache_size_mb: f64,
}

impl Default for LssvmOptions {
    fn default() -> Self {
        LssvmOptions {
            gamma: 10.0,
            kernel: KernelKind::Rbf,
            kernel_scale: None,
            degree: 3,
            coef0: 1.0,
            scale: true,
            cache_size_mb: 128.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Lssvm {
    pub options: LssvmOptions,
    pub x_mean: Vec<f64>,
    pub x_scale: Vec<f64>,
    /// Standardised calibration rows.
    pub training_x: Mat,
    /// `None` for the linear kernel.
    pub fitted_kernel_scale: Option<f64>,
    pub alpha: Vec<f64>,
    pub bias: f64,
    pub loo_residuals: Vec<f64>,
    pub loo_predictions: Vec<f64>,
    pub press: f64,
    pub rmse_loo: f64,
    /// Linear kernel only: coefficients and intercept in original units.
    pub coef: Option<Vec<f64>>,
    pub intercept: Option<f64>,
    /// "cholesky" or "lu".
    pub solver: &'static str,
}

fn check_options(o: &LssvmOptions) -> Result<()> {
    if !(o.gamma.is_finite() && o.gamma > 0.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "Gamma must be a positive finite number.",
        ));
    }
    check_kernel_scale(o.kernel_scale)?;
    if o.degree < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "Degree must be a positive whole number.",
        ));
    }
    if !o.coef0.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Coef0 must be finite.",
        ));
    }
    if !(o.cache_size_mb.is_finite() && o.cache_size_mb > 0.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "CacheSizeMB must be a positive finite number.",
        ));
    }
    Ok(())
}

impl Lssvm {
    pub fn fit(x: &Mat, y: &[f64], options: &LssvmOptions) -> Result<Lssvm> {
        check_options(options)?;
        check_xy(x, y)?;
        let (n, p) = (x.rows, x.cols);
        check_two_rows(n)?;
        let (x_mean, x_scale) = if options.scale {
            let m = column_means(x);
            let s = column_scales(x, &m);
            (m, s)
        } else {
            (vec![0.0; p], vec![1.0; p])
        };
        let z = standardize(x, &x_mean, &x_scale);
        let fitted_kernel_scale = if options.kernel == KernelKind::Linear {
            None
        } else {
            Some(options.kernel_scale.unwrap_or_else(|| median_scale(&z)))
        };
        let spec = KernelSpec {
            kind: options.kernel,
            scale: fitted_kernel_scale.unwrap_or(1.0),
            degree: options.degree,
            offset: options.coef0,
        };
        let k = kernel_matrix_svm(&z, &z, &spec);
        if !k.is_finite() {
            return Err(Error::new(
                "patworks:regression:KernelRange",
                "Kernel arithmetic exceeded numeric range; rescale predictors.",
            ));
        }
        let mut a = Mat::zeros(n, n);
        for i in 0..n {
            for j in 0..n {
                a.data[i * n + j] = (k.data[i * n + j] + k.data[j * n + i]) / 2.0;
            }
            a.data[i * n + i] += 1.0 / options.gamma;
        }
        let (alpha, bias, diagonal, solver) = if let Some(r) = cholesky_upper(&a) {
            // H = [0 1'; 1 A]: Schur complement on the bias (Suykens et al. 2002, 3.2).
            let unit = vec![1.0; n];
            let eta = solve_r(&r, &solve_rt(&r, &unit));
            let nu = solve_r(&r, &solve_rt(&r, y));
            let total: f64 = eta.iter().sum();
            let bias = nu.iter().sum::<f64>() / total;
            let alpha: Vec<f64> = nu.iter().zip(&eta).map(|(v, e)| v - e * bias).collect();
            // Rinv = R \ I, upper triangular; diag(inv(A)) = row sums of Rinv.^2.
            let mut rinv = Mat::zeros(n, n);
            let mut e = vec![0.0; n];
            for c in 0..n {
                e.iter_mut().for_each(|v| *v = 0.0);
                e[c] = 1.0;
                let col = solve_r(&r, &e);
                for i in 0..n {
                    rinv.data[i * n + c] = col[i];
                }
            }
            let diagonal: Vec<f64> = (0..n)
                .map(|i| rinv.row(i).iter().map(|v| v * v).sum::<f64>() - eta[i] * eta[i] / total)
                .collect();
            (alpha, bias, diagonal, "cholesky")
        } else {
            let m = n + 1;
            let mut h = Mat::zeros(m, m);
            for i in 1..m {
                h.data[i] = 1.0;
                h.data[i * m] = 1.0;
                for j in 1..m {
                    h.data[i * m + j] = a.data[(i - 1) * n + (j - 1)];
                }
            }
            let hinv = guarded_inverse(&h).unwrap_or_else(|| pinv(&h));
            let mut rhs = vec![0.0; m];
            rhs[1..].copy_from_slice(y);
            let solution: Vec<f64> = (0..m).map(|i| dot(hinv.row(i), &rhs)).collect();
            let diagonal: Vec<f64> = (1..m).map(|i| hinv.data[i * m + i]).collect();
            (solution[1..].to_vec(), solution[0], diagonal, "lu")
        };
        let loo_residuals: Vec<f64> = alpha.iter().zip(&diagonal).map(|(a, d)| a / d).collect();
        let loo_predictions: Vec<f64> = y.iter().zip(&loo_residuals).map(|(v, r)| v - r).collect();
        let press: f64 = loo_residuals.iter().map(|r| r * r).sum();
        let rmse_loo = (press / n as f64).sqrt();
        if !(alpha.iter().all(|v| v.is_finite())
            && bias.is_finite()
            && loo_residuals.iter().all(|v| v.is_finite()))
        {
            return Err(Error::new(
                "patworks:regression:NumericalRange",
                "LS-SVM system is singular; use a smaller Gamma (more regularisation).",
            ));
        }
        let (coef, intercept) = if options.kernel == KernelKind::Linear {
            let mut weight = vec![0.0; p];
            for (i, &ai) in alpha.iter().enumerate() {
                for (w, &v) in weight.iter_mut().zip(z.row(i)) {
                    *w += v * ai;
                }
            }
            for (w, s) in weight.iter_mut().zip(&x_scale) {
                *w /= s;
            }
            let intercept = bias - dot(&x_mean, &weight);
            (Some(weight), Some(intercept))
        } else {
            (None, None)
        };
        Ok(Lssvm {
            options: options.clone(),
            x_mean,
            x_scale,
            training_x: z,
            fitted_kernel_scale,
            alpha,
            bias,
            loo_residuals,
            loo_predictions,
            press,
            rmse_loo,
            coef,
            intercept,
            solver,
        })
    }

    fn kernel(&self) -> KernelSpec {
        KernelSpec {
            kind: self.options.kernel,
            scale: self.fitted_kernel_scale.unwrap_or(1.0),
            degree: self.options.degree,
            offset: self.options.coef0,
        }
    }

    /// The model as stages of an exported program. With several responses:
    /// the multipliers of one after those of another, and an offset for each.
    pub fn portable(&self) -> Result<Vec<Stage>> {
        let bias = vec![self.bias];
        Expansion {
            center: &self.x_mean,
            scale: &self.x_scale,
            spec: self.kernel(),
            centers: &self.training_x,
            coef: self.alpha.clone(),
            gain: vec![1.0; bias.len()],
            mean: vec![0.0; bias.len()],
            bias,
        }
        .stages()
    }

    /// `kernelPredict`: `K(x, TrainingX) * alpha + bias`, in blocks of rows.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        check_features(x, self.x_mean.len())?;
        let z = standardize(x, &self.x_mean, &self.x_scale);
        let spec = self.kernel();
        let m = self.training_x.rows;
        let batch = ((self.options.cache_size_mb * 1024.0 * 1024.0 / (8.0 * m.max(1) as f64))
            .floor() as usize)
            .max(1);
        let mut out = Vec::with_capacity(z.rows);
        let mut first = 0;
        while first < z.rows {
            let last = (first + batch).min(z.rows);
            let rows: Vec<usize> = (first..last).collect();
            let k = kernel_matrix_svm(&z.select_rows(&rows), &self.training_x, &spec);
            for i in 0..k.rows {
                out.push(dot(k.row(i), &self.alpha) + self.bias);
            }
            first = last;
        }
        if !out.iter().all(|v| v.is_finite()) {
            return Err(Error::new(
                "patworks:regression:KernelRange",
                "Kernel arithmetic exceeded numeric range; rescale predictors.",
            ));
        }
        Ok(out)
    }
}
