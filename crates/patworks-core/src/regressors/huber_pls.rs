//! `patworks.regression.HuberPLS`: PLS1 refitted with Huber weights
//! `min(1, c s / |r|)` on the response residuals until the weights settle
//! (Holland & Welsch 1977; Cummins & Andrews 1995).
//!
//! Each pass fits a weighted PLS1 (weighted means; with `scale` the
//! weighted standard deviation with the unbiased factor `1 - sum(w^2)`,
//! w the normalised weights) on rows scaled by `sqrt(w)`; `s` is the MAD of
//! the residuals over 0.6744897501960817 (the MAD about zero when that is
//! at the floor `max(realmin, 8 eps(max|y|))`). The loop stops when no
//! weight changes by more than `tolerance` ("weights-stable") or after
//! `max_iterations` passes ("iteration-limit"); the reported weights are
//! those of the final fit.

use super::check_xy;
use crate::bias_correction::median;
use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, norm, Mat};

#[derive(Clone, Debug, PartialEq)]
pub struct HuberPlsOptions {
    pub num_components: usize,
    pub scale: bool,
    /// Infinity gives ordinary, unweighted PLS.
    pub tuning_constant: f64,
    pub max_iterations: usize,
    pub tolerance: f64,
}

impl Default for HuberPlsOptions {
    fn default() -> Self {
        HuberPlsOptions {
            num_components: 2,
            scale: false,
            tuning_constant: 1.345,
            max_iterations: 100,
            tolerance: 1e-6,
        }
    }
}

#[derive(Clone, Debug)]
pub struct HuberPls {
    pub options: HuberPlsOptions,
    pub num_components_fitted: usize,
    pub x_mean: Vec<f64>,
    pub x_scale: Vec<f64>,
    pub y_mean: f64,
    /// Coefficients in original units: `y = x . coef + intercept`.
    pub coef: Vec<f64>,
    pub intercept: f64,
    /// p x fitted map from centred (scaled) X to scores.
    pub x_rotations: Mat,
    /// Weights of the final fit (1 = full weight).
    pub training_weights: Vec<f64>,
    pub residual_scale: f64,
    pub num_iterations: usize,
    pub weight_change: f64,
    pub converged: bool,
    /// "weights-stable" or "iteration-limit".
    pub termination_reason: &'static str,
}

const MAD_FACTOR: f64 = 0.674_489_750_196_081_7;

impl HuberPls {
    pub fn fit(x: &Mat, y: &[f64], options: &HuberPlsOptions) -> Result<HuberPls> {
        if options.num_components < 1 || options.max_iterations < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumComponents and MaxIterations must be positive whole numbers.",
            ));
        }
        if !(options.tuning_constant > 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "TuningConstant must be positive.",
            ));
        }
        if !(options.tolerance.is_finite() && options.tolerance > 0.0 && options.tolerance < 1.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeLessThan",
                "Tolerance must be a positive number below 1.",
            ));
        }
        check_xy(x, y)?;
        let (n, p) = (x.rows, x.cols);
        if options.num_components > p.min(n.saturating_sub(1)) {
            return Err(Error::new(
                "patworks:regression:TooManyComponents",
                "NumComponents may not exceed the feature count or the training sample count minus one.",
            ));
        }
        let constant_x: Vec<bool> = (0..p)
            .map(|j| (0..n).all(|i| x.data[i * p + j] == x.data[j]))
            .collect();
        let constant_y = y.iter().all(|v| *v == y[0]);
        let mut weights = vec![1.0; n];
        let max_abs_y = y.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let floor_scale = f64::MIN_POSITIVE.max(8.0 * spacing(max_abs_y));
        let mut state: Option<Fit> = None;
        let mut out = HuberPls {
            options: options.clone(),
            num_components_fitted: 0,
            x_mean: vec![],
            x_scale: vec![],
            y_mean: 0.0,
            coef: vec![],
            intercept: 0.0,
            x_rotations: Mat::zeros(p, 0),
            training_weights: weights.clone(),
            residual_scale: f64::NAN,
            num_iterations: 0,
            weight_change: f64::NAN,
            converged: false,
            termination_reason: "iteration-limit",
        };
        for iteration in 1..=options.max_iterations {
            let fit = weighted_fit(x, y, &weights, &constant_x, constant_y, options);
            let residuals: Vec<f64> = (0..n)
                .map(|i| y[i] - (dot(x.row(i), &fit.coef) + fit.intercept))
                .collect();
            let middle = median(&residuals);
            let deviations: Vec<f64> = residuals.iter().map(|r| (r - middle).abs()).collect();
            let mut residual_scale = median(&deviations) / MAD_FACTOR;
            if residual_scale <= floor_scale {
                let absolute: Vec<f64> = residuals.iter().map(|r| r.abs()).collect();
                residual_scale = median(&absolute) / MAD_FACTOR;
            }
            out.residual_scale = residual_scale.max(floor_scale);
            out.training_weights = weights.clone();
            out.num_iterations = iteration;
            let threshold = options.tuning_constant * out.residual_scale;
            let next: Vec<f64> = residuals
                .iter()
                .map(|r| {
                    if r.abs() > threshold {
                        threshold / r.abs()
                    } else {
                        1.0
                    }
                })
                .collect();
            out.weight_change = next
                .iter()
                .zip(&weights)
                .fold(0.0f64, |m, (a, b)| m.max((a - b).abs()));
            state = Some(fit);
            if out.weight_change <= options.tolerance {
                out.converged = true;
                out.termination_reason = "weights-stable";
                break;
            }
            weights = next;
        }
        let state = state.expect("max_iterations >= 1");
        out.num_components_fitted = state.fitted;
        out.x_mean = state.x_mean;
        out.x_scale = state.x_scale;
        out.y_mean = state.y_mean;
        out.coef = state.coef;
        out.intercept = state.intercept;
        out.x_rotations = state.rotations;
        Ok(out)
    }

    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        super::check_features(x, self.x_mean.len())?;
        Ok((0..x.rows)
            .map(|i| {
                x.row(i)
                    .iter()
                    .zip(&self.x_mean)
                    .zip(&self.coef)
                    .map(|((v, m), b)| (v - m) * b)
                    .sum::<f64>()
                    + self.y_mean
            })
            .collect())
    }

    /// Scores of new rows, `((X - mean) ./ scale) * XRotations`.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        super::check_features(x, self.x_mean.len())?;
        let a = self.num_components_fitted;
        let mut out = Mat::zeros(x.rows, a);
        let z = super::linalg::standardize(x, &self.x_mean, &self.x_scale);
        for i in 0..x.rows {
            for c in 0..a {
                out.data[i * a + c] = (0..z.cols)
                    .map(|j| z.data[i * z.cols + j] * self.x_rotations.data[j * a + c])
                    .sum();
            }
        }
        Ok(out)
    }
}

struct Fit {
    fitted: usize,
    x_mean: Vec<f64>,
    x_scale: Vec<f64>,
    y_mean: f64,
    coef: Vec<f64>,
    intercept: f64,
    rotations: Mat,
}

fn weighted_fit(
    x: &Mat,
    y: &[f64],
    weights: &[f64],
    constant_x: &[bool],
    constant_y: bool,
    options: &HuberPlsOptions,
) -> Fit {
    let (n, p) = (x.rows, x.cols);
    let total: f64 = weights.iter().sum();
    let w: Vec<f64> = weights.iter().map(|v| v / total).collect();
    let sqrt_w: Vec<f64> = w.iter().map(|v| v.sqrt()).collect();
    let mut x_mean = vec![0.0; p];
    for i in 0..n {
        for (m, v) in x_mean.iter_mut().zip(x.row(i)) {
            *m += w[i] * v;
        }
    }
    let mut y_mean: f64 = w.iter().zip(y).map(|(a, b)| a * b).sum();
    let mut x_scale = vec![1.0; p];
    let mut ew = Mat::zeros(n, p);
    if options.scale {
        let mut col_sq = vec![0.0; p];
        for i in 0..n {
            for j in 0..p {
                let e = x.data[i * p + j] - x_mean[j];
                col_sq[j] += w[i] * e * e;
            }
        }
        let denominator = 1.0 - w.iter().map(|v| v * v).sum::<f64>();
        for j in 0..p {
            let s = (col_sq[j] / denominator).sqrt();
            x_scale[j] = if s == 0.0 || constant_x[j] { 1.0 } else { s };
        }
        for i in 0..n {
            for j in 0..p {
                ew.data[i * p + j] = (sqrt_w[i] / x_scale[j]) * (x.data[i * p + j] - x_mean[j]);
            }
        }
    } else {
        for i in 0..n {
            for j in 0..p {
                ew.data[i * p + j] = sqrt_w[i] * (x.data[i * p + j] - x_mean[j]);
            }
        }
    }
    for j in 0..p {
        if constant_x[j] {
            for i in 0..n {
                ew.data[i * p + j] = 0.0;
            }
        }
    }
    let fw: Vec<f64> = if constant_y {
        y_mean = y[0];
        vec![0.0; n]
    } else {
        (0..n).map(|i| sqrt_w[i] * (y[i] - y_mean)).collect()
    };
    let norm_x = norm(&ew.data);
    let norm_y = norm(&fw);
    let relative = n.max(p) as f64 * f64::EPSILON;
    let count = options.num_components;
    let mut rotations: Vec<Vec<f64>> = Vec::new();
    let mut loadings: Vec<Vec<f64>> = Vec::new();
    let mut b = vec![0.0; p];
    if norm_x > 0.0 && norm_y > 0.0 {
        let mut covariance = super::linalg::at_v(&ew, &fw);
        for _ in 0..count {
            let magnitude = norm(&covariance);
            if magnitude <= relative * norm_x * norm_y {
                break;
            }
            let direction: Vec<f64> = covariance.iter().map(|v| v / magnitude).collect();
            let mut rotation = direction.clone();
            if !rotations.is_empty() {
                // rotation = direction - R_prev * (P_prev' * direction)
                let coefficients: Vec<f64> = loadings.iter().map(|l| dot(l, &direction)).collect();
                for (r, c) in rotations.iter().zip(&coefficients) {
                    for (v, rv) in rotation.iter_mut().zip(r) {
                        *v -= rv * c;
                    }
                }
            }
            let tw = super::linalg::a_v(&ew, &rotation);
            let score_variance = dot(&tw, &tw);
            if score_variance.sqrt() <= relative * norm_x {
                break;
            }
            let loading: Vec<f64> = super::linalg::at_v(&ew, &tw)
                .iter()
                .map(|v| v / score_variance)
                .collect();
            let response_loading = magnitude / score_variance;
            for (bv, r) in b.iter_mut().zip(&rotation) {
                *bv += r * response_loading;
            }
            for (c, l) in covariance.iter_mut().zip(&loading) {
                *c -= l * magnitude;
            }
            rotations.push(rotation);
            loadings.push(loading);
        }
    }
    let fitted = rotations.len();
    let coef: Vec<f64> = b.iter().zip(&x_scale).map(|(v, s)| v / s).collect();
    let intercept = y_mean - dot(&x_mean, &coef);
    Fit {
        fitted,
        x_mean,
        x_scale,
        y_mean,
        coef,
        intercept,
        rotations: Mat::from_columns(p, &rotations),
    }
}
