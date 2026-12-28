//! `patworks.regression.KernelPLS`: PLS in a kernel feature space by kernel
//! NIPALS (Rosipal & Trejo 2001), one response or several.
//!
//! The spectra are centred (and with `scale` autoscaled), the kernel of the
//! calibration rows is centred in feature space (Schölkopf, Smola & Müller
//! 1998), and for each latent variable `t = K u` (u the deflated response)
//! is normalised, then K and y are deflated by t. The dual coefficients are
//! `B = U inv(T' K U) T' y` with the undeflated centred K (the inverse when
//! MATLAB's `rcond > 1e-12`, else `pinv`). New rows: their kernel against
//! the calibration rows, centred with the calibration kernel means, times B.
//!
//! Several responses are fitted together: there `u = Y c / |Y c|` with c the
//! leading eigenvector of `Y' K Y`, which is where the NIPALS iteration ends,
//! and t takes the sign of its product with the response of largest variance.

use super::kernel::{
    center_kernel, center_test_kernel, check_kernel_scale, kernel_matrix_pls, kernel_scale,
    KernelKind, KernelSpec,
};
use super::linalg::{
    a_v, at_v, column_means, column_scales, guarded_inverse, matmul, pinv, standardize, transpose,
};
use super::{check_features, check_responses, check_two_rows};
use crate::error::{Error, Result};
use crate::matrix::{dot, norm, Mat};
use crate::pls2::dominant_eigenpair;
use crate::supervised_pipeline::one_column;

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
    /// One mean per response.
    pub y_mean: Vec<f64>,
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
    /// n x q dual coefficients: prediction = Kc * dual + y_mean.
    pub dual_coefficients: Mat,
    pub num_components_fitted: usize,
}

impl KernelPls {
    /// Fit one response.
    pub fn fit(x: &Mat, y: &[f64], options: &KernelPlsOptions) -> Result<KernelPls> {
        KernelPls::fit_responses(x, &one_column(y), options)
    }

    /// Fit the n x q responses `y` together.
    pub fn fit_responses(x: &Mat, y: &Mat, options: &KernelPlsOptions) -> Result<KernelPls> {
        check_options(options)?;
        check_responses(x, y)?;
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
        let mut yc: Vec<Vec<f64>> = (0..y.cols).map(|k| y.column(k)).collect();
        let y_mean: Vec<f64> = yc
            .iter()
            .map(|column| column.iter().sum::<f64>() / n as f64)
            .collect();
        for (column, mean) in yc.iter_mut().zip(&y_mean) {
            column.iter_mut().for_each(|v| *v -= mean);
        }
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
        let dual: Vec<Vec<f64>> = yc
            .iter()
            .map(|column| a_v(&rotation, &at_v(&t, column)))
            .collect();
        let dual_coefficients = Mat::from_columns(n, &dual);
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

    /// Every response of every row of `x`, row by row.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        let k = self.test_kernel(x)?;
        let dual: Vec<Vec<f64>> = (0..self.y_mean.len())
            .map(|j| self.dual_coefficients.column(j))
            .collect();
        Ok((0..k.rows)
            .flat_map(|i| {
                let row = k.row(i);
                dual.iter()
                    .zip(&self.y_mean)
                    .map(move |(column, mean)| dot(row, column) + mean)
            })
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

/// `u = Y c / |Y c|` with c the leading eigenvector of `Y' K Y`, and `K u`,
/// both with the sign that gives the response of largest variance a positive
/// product with `K u`.
fn leading_mode(k: &Mat, y: &[Vec<f64>]) -> (Vec<f64>, Vec<f64>) {
    let q = y.len();
    let ky: Vec<Vec<f64>> = y.iter().map(|column| a_v(k, column)).collect();
    let mut inner = vec![0.0; q * q];
    for a in 0..q {
        for b in 0..q {
            inner[a * q + b] = (dot(&y[a], &ky[b]) + dot(&y[b], &ky[a])) / 2.0;
        }
    }
    let (_, c) = dominant_eigenpair(inner, q);
    let mut u = vec![0.0; k.rows];
    for (column, weight) in y.iter().zip(&c) {
        for (v, value) in u.iter_mut().zip(column) {
            *v += weight * value;
        }
    }
    let size = norm(&u);
    u.iter_mut().for_each(|v| *v /= size);
    let mut t = a_v(k, &u);
    let mut largest = 0;
    let variance: Vec<f64> = y.iter().map(|column| dot(column, column)).collect();
    for k in 1..q {
        if variance[k] > variance[largest] {
            largest = k;
        }
    }
    if dot(&y[largest], &t) < 0.0 {
        u.iter_mut().chain(&mut t).for_each(|v| *v = -*v);
    }
    (u, t)
}

/// Kernel NIPALS with kernel and response deflation; `y0` has the centred
/// responses as columns.
fn kernel_nipals(k0: &Mat, y0: &[Vec<f64>], count: usize) -> (Mat, Mat) {
    let n = k0.rows;
    let mut k = k0.clone();
    let mut y = y0.to_vec();
    let scale = (0..n).map(|i| k0.data[i * n + i].abs()).fold(0.0, f64::max);
    let mut ts: Vec<Vec<f64>> = Vec::new();
    let mut us: Vec<Vec<f64>> = Vec::new();
    for _ in 0..count {
        let (u, mut t) = if let [one] = &y[..] {
            (one.clone(), a_v(&k, one))
        } else {
            leading_mode(&k, &y)
        };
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
        for column in &mut y {
            let ty = dot(&t, column);
            for (v, ti) in column.iter_mut().zip(&t) {
                *v -= ti * ty;
            }
        }
        ts.push(t);
        us.push(u);
    }
    (Mat::from_columns(n, &ts), Mat::from_columns(n, &us))
}
