//! `patworks.regression.KernelPLS`: PLS in a kernel feature space by kernel
//! NIPALS (Rosipal & Trejo 2001), one response.
//!
//! The spectra are centred (and with `scale` autoscaled), the kernel of the
//! calibration rows is centred in feature space (Schölkopf, Smola & Müller
//! 1998), and for each latent variable `t = K u` (u the deflated response)
//! is normalised, then K and y are deflated by t. The dual coefficients are
//! `B = U inv(T' K U) T' y` with the undeflated centred K (the inverse when
//! MATLAB's `rcond > 1e-12`, else `pinv`). New rows: their kernel against
//! the calibration rows, centred with the calibration kernel means, times B.

use super::kernel::{
    center_kernel, center_test_kernel, check_kernel_scale, kernel_matrix_pls, kernel_scale,
    KernelKind, KernelSpec,
};
use super::linalg::{
    a_v, at_v, column_means, column_scales, guarded_inverse, matmul, pinv, standardize, transpose,
};
use super::{check_features, check_two_rows, check_xy};
use crate::error::{Error, Result};
use crate::matrix::{dot, norm, Mat};

/// KernelPLS options (PATworks' defaults in `Default`).
#[derive(Clone, Debug, PartialEq)]
pub struct KernelPlsOptions {
    pub num_components: usize,
    pub kernel: KernelKind,
    /// `None` is "auto".
    pub kernel_scale: Option<f64>,
    pub degree: i32,
    pub offset: f64,
    pub scale: bool,
}

impl Default for KernelPlsOptions {
    fn default() -> Self {
        KernelPlsOptions {
            num_components: 2,
            kernel: KernelKind::Rbf,
            kernel_scale: None,
            degree: 2,
            offset: 1.0,
            scale: false,
        }
    }
}

#[derive(Clone, Debug)]
pub struct KernelPls {
    pub options: KernelPlsOptions,
    /// Width used (1 for the linear kernel).
    pub fitted_kernel_scale: f64,
    pub x_mean: Vec<f64>,
    pub x_scale: Vec<f64>,
    pub y_mean: f64,
    /// Centred (scaled) calibration spectra.
    pub training_x: Mat,
    pub kernel_column_mean: Vec<f64>,
    pub kernel_mean: f64,
    /// n x A calibration scores T (orthonormal columns).
    pub x_scores: Mat,
    /// n x A response scores U.
    pub y_scores: Mat,
    /// n x A map from the centred kernel of new rows to their scores.
    pub x_rotations: Mat,
    /// n dual coefficients: prediction = Kc * dual + y_mean.
    pub dual_coefficients: Vec<f64>,
    pub num_components_fitted: usize,
}

impl KernelPls {
    pub fn fit(x: &Mat, y: &[f64], options: &KernelPlsOptions) -> Result<KernelPls> {
        check_options(options)?;
        check_xy(x, y)?;
        let n = x.rows;
        check_two_rows(n)?;
        if options.num_components > n - 1 {
            return Err(Error::new(
                "patworks:regression:TooManyComponents",
                format!("NumComponents must not exceed samples-1 = {}.", n - 1),
            ));
        }
        let x_mean = column_means(x);
        let x_scale = if options.scale {
            column_scales(x, &x_mean)
        } else {
            vec![1.0; x.cols]
        };
        let z = standardize(x, &x_mean, &x_scale);
        let fitted_kernel_scale = match options.kernel_scale {
            Some(s) => s,
            None => kernel_scale(&z, options.kernel),
        };
        let spec = KernelSpec {
            kind: options.kernel,
            scale: fitted_kernel_scale,
            degree: options.degree,
            offset: options.offset,
        };
        let (k, kernel_column_mean, kernel_mean) = center_kernel(&kernel_matrix_pls(&z, &z, &spec));
        let y_mean = y.iter().sum::<f64>() / n as f64;
        let yc: Vec<f64> = y.iter().map(|v| v - y_mean).collect();
        let (t, u) = kernel_nipals(&k, &yc, options.num_components);
        let count = t.cols;
        if count == 0 {
            return Err(Error::new(
                "patworks:regression:ZeroKernel",
                "The centred kernel is zero; the calibration spectra are all equal.",
            ));
        }
        // inner = T' K U (A x A).
        let inner = matmul(&transpose(&t), &matmul(&k, &u));
        let inverse = guarded_inverse(&inner).unwrap_or_else(|| pinv(&inner));
        let rotation = matmul(&u, &inverse);
        let tty = at_v(&t, &yc);
        let dual_coefficients = a_v(&rotation, &tty);
        Ok(KernelPls {
            options: options.clone(),
            fitted_kernel_scale,
            x_mean,
            x_scale,
            y_mean,
            training_x: z,
            kernel_column_mean,
            kernel_mean,
            x_scores: t,
            y_scores: u,
            x_rotations: rotation,
            dual_coefficients,
            num_components_fitted: count,
        })
    }

    fn spec(&self) -> KernelSpec {
        KernelSpec {
            kind: self.options.kernel,
            scale: self.fitted_kernel_scale,
            degree: self.options.degree,
            offset: self.options.offset,
        }
    }

    fn test_kernel(&self, x: &Mat) -> Result<Mat> {
        check_features(x, self.x_mean.len())?;
        let z = standardize(x, &self.x_mean, &self.x_scale);
        Ok(center_test_kernel(
            &kernel_matrix_pls(&z, &self.training_x, &self.spec()),
            &self.kernel_column_mean,
            self.kernel_mean,
        ))
    }

    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        let k = self.test_kernel(x)?;
        Ok((0..k.rows)
            .map(|i| dot(k.row(i), &self.dual_coefficients) + self.y_mean)
            .collect())
    }

    /// n x A kernel PLS scores of new rows.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        Ok(matmul(&self.test_kernel(x)?, &self.x_rotations))
    }
}

fn check_options(options: &KernelPlsOptions) -> Result<()> {
    if options.num_components < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "NumComponents must be a positive whole number.",
        ));
    }
    if options.kernel == KernelKind::Sigmoid {
        return Err(Error::new(
            "MATLAB:validators:mustBeMember",
            "Kernel must be \"rbf\", \"polynomial\" or \"linear\".",
        ));
    }
    check_kernel_scale(options.kernel_scale)?;
    if options.degree < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "Degree must be a positive whole number.",
        ));
    }
    if !(options.offset.is_finite() && options.offset >= 0.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonnegative",
            "Offset must be a finite number of at least 0.",
        ));
    }
    Ok(())
}

/// Kernel NIPALS for one response, with kernel and response deflation.
fn kernel_nipals(k0: &Mat, y0: &[f64], count: usize) -> (Mat, Mat) {
    let n = k0.rows;
    let mut k = k0.clone();
    let mut y = y0.to_vec();
    let scale = (0..n).map(|i| k0.data[i * n + i].abs()).fold(0.0, f64::max);
    let mut ts: Vec<Vec<f64>> = Vec::new();
    let mut us: Vec<Vec<f64>> = Vec::new();
    for _ in 0..count {
        let u = y.clone();
        let mut t = a_v(&k, &u);
        let t_norm = norm(&t);
        let u_norm = norm(&u);
        if !(t_norm > 1e-12 * scale * u_norm.max(f64::MIN_POSITIVE)) || !(u_norm > 0.0) {
            break;
        }
        for v in &mut t {
            *v /= t_norm;
        }
        let kt = a_v(&k, &t);
        let tkt = dot(&t, &kt);
        // K = K - t Kt' - Kt t' + t (t'Kt) t', then symmetrised.
        for i in 0..n {
            for j in 0..n {
                let v = k.data[i * n + j];
                k.data[i * n + j] = ((v - t[i] * kt[j]) - kt[i] * t[j]) + t[i] * tkt * t[j];
            }
        }
        for i in 0..n {
            for j in i + 1..n {
                let v = (k.data[i * n + j] + k.data[j * n + i]) / 2.0;
                k.data[i * n + j] = v;
                k.data[j * n + i] = v;
            }
        }
        let ty = dot(&t, &y);
        for (v, ti) in y.iter_mut().zip(&t) {
            *v -= ti * ty;
        }
        ts.push(t);
        us.push(u);
    }
    (Mat::from_columns(n, &ts), Mat::from_columns(n, &us))
}
