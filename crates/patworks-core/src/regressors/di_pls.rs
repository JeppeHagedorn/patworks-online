//! `patworks.regression.DomainInvariantPLS` (di-PLS; Nikzad-Langerodi et al.
//! 2018, 2020): PLS1 on labelled source spectra whose weight vectors are
//! shrunk away from directions where the source and the unlabelled target
//! spectra have different variance.
//!
//! Each domain is centred on its own mean (a column that is constant within
//! a domain is centred on its exact value). Per latent variable the PLS
//! covector `w = Xs' y` is replaced by `V diag(1 / (1 + gamma |l| / y'y)) V' w`,
//! `V diag(l) V'` the eigendecomposition of `cov(Xs) - cov(Xt)` (of the
//! deflated blocks). Source X and y are deflated as in PLS; the target is
//! deflated by its own projection on its scores. When there are more
//! variables than rows in both domains together (and gamma > 0) the
//! problem is solved in an orthonormal basis of the rows' span, which
//! gives the same model.

use super::linalg::{a_v, at_v, frobenius, matmul, sym_eig, transpose};
use crate::error::{Error, Result};
use crate::matrix::{dot, norm, Mat};
use crate::svd::svd_econ;

#[derive(Clone, Debug)]
pub struct DiPls {
    pub num_components: usize,
    pub regularization: f64,
    pub source_mean: Vec<f64>,
    pub target_mean: Vec<f64>,
    pub y_mean: f64,
    pub coef: Vec<f64>,
    pub source_score_variance: Vec<f64>,
    pub target_score_variance: Vec<f64>,
    pub num_components_fitted: usize,
}

/// Mean of each column; a column constant in `m` gets its exact value.
fn exact_mean(m: &Mat) -> Vec<f64> {
    let mut mu = m.column_means();
    for (j, v) in mu.iter_mut().enumerate() {
        let first = m.data[j];
        if (0..m.rows).all(|i| m.data[i * m.cols + j] == first) {
            *v = first;
        }
    }
    mu
}

fn centred(m: &Mat, mean: &[f64]) -> Mat {
    let mut out = m.clone();
    for i in 0..m.rows {
        for (v, mu) in out.row_mut(i).iter_mut().zip(mean) {
            *v -= mu;
        }
    }
    out
}

impl DiPls {
    pub fn fit(
        source: &Mat,
        y: &[f64],
        target: &Mat,
        num_components: usize,
        regularization: f64,
    ) -> Result<DiPls> {
        if num_components < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumComponents must be a positive whole number.",
            ));
        }
        if !(regularization.is_finite() && regularization >= 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonnegative",
                "Regularization must be a finite number of at least 0.",
            ));
        }
        let (n_source, p) = (source.rows, source.cols);
        let n_target = target.rows;
        if n_target == 0 {
            return Err(Error::new(
                "patworks:regression:TransferTarget",
                "Pass a separate unlabeled adaptation matrix as the third fit input.",
            ));
        }
        if target.cols != p || n_source.min(n_target) < 2 {
            return Err(Error::new(
                "patworks:regression:TransferData",
                "Supply at least two spectra per domain and a common feature count.",
            ));
        }
        if y.len() != n_source {
            return Err(Error::new(
                "patworks:regression:ResponseSize",
                "Responses must have one row per input sample.",
            ));
        }
        if !source.is_finite() || !target.is_finite() || !y.iter().all(|v| v.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Value must be finite.",
            ));
        }
        if num_components > (n_source - 1).min(p) {
            return Err(Error::new(
                "patworks:regression:TooManyComponents",
                "Requested components exceed the centered source dimensions.",
            ));
        }
        let source_mean = exact_mean(source);
        let target_mean = exact_mean(target);
        let y_mean = {
            let m = y.iter().sum::<f64>() / n_source as f64;
            if y.iter().all(|v| *v == y[0]) {
                y[0]
            } else {
                m
            }
        };
        let xs = centred(source, &source_mean);
        let xt = centred(target, &target_mean);
        let yc: Vec<f64> = y.iter().map(|v| v - y_mean).collect();
        let (coef, src, tgt) = fit_dipals(xs, xt, yc, num_components, regularization);
        Ok(DiPls {
            num_components,
            regularization,
            source_mean,
            target_mean,
            y_mean,
            coef,
            num_components_fitted: src.len(),
            source_score_variance: src,
            target_score_variance: tgt,
        })
    }

    /// Predictions centred on the target mean (`target = true`, PATworks'
    /// default) or the source mean.
    pub fn predict(&self, x: &Mat, target: bool) -> Result<Vec<f64>> {
        if x.cols != self.coef.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                "Input feature count changed.",
            ));
        }
        let center = if target {
            &self.target_mean
        } else {
            &self.source_mean
        };
        Ok((0..x.rows)
            .map(|i| {
                x.row(i)
                    .iter()
                    .zip(center)
                    .zip(&self.coef)
                    .map(|((v, m), b)| (v - m) * b)
                    .sum::<f64>()
                    + self.y_mean
            })
            .collect())
    }
}

fn fit_dipals(
    mut source: Mat,
    mut target: Mat,
    mut response: Vec<f64>,
    count: usize,
    gamma: f64,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let (n, p) = (source.rows, source.cols);
    let m = target.rows;
    let mut basis: Option<Mat> = None;
    if p > n + m && gamma > 0.0 {
        // An orthonormal basis of the span of the rows of both domains
        // (MATLAB: the economy Q of qr([source; target]')): the model is
        // invariant to the choice of basis.
        let mut stacked = Mat::zeros(n + m, p);
        stacked.data[..n * p].copy_from_slice(&source.data);
        stacked.data[n * p..].copy_from_slice(&target.data);
        let svd = svd_econ(&transpose(&stacked));
        let b = svd.u; // p x (n+m), zero columns for null directions
        source = matmul(&source, &b);
        target = matmul(&target, &b);
        basis = Some(b);
    }
    let q = source.cols;
    let mut rotations: Vec<Vec<f64>> = Vec::new();
    let mut loadings: Vec<Vec<f64>> = Vec::new();
    let mut slope = vec![0.0; q];
    let mut src_var = Vec::new();
    let mut tgt_var = Vec::new();
    let tolerance = m.max(n).max(p) as f64 * f64::EPSILON;
    let source_norm = frobenius(&source);
    let target_norm = frobenius(&target);
    let response_norm = norm(&response);
    for _ in 0..count {
        let mut covector = at_v(&source, &response);
        if norm(&covector) <= tolerance * source_norm * response_norm {
            break;
        }
        if gamma > 0.0 {
            let ss = matmul(&transpose(&source), &source);
            let tt = matmul(&transpose(&target), &target);
            let mut delta = Mat::zeros(q, q);
            for i in 0..q * q {
                delta.data[i] = ss.data[i] / (n - 1) as f64 - tt.data[i] / (m - 1) as f64;
            }
            let mut sym = delta.clone();
            for i in 0..q {
                for j in 0..q {
                    sym.data[i * q + j] = (delta.data[i * q + j] + delta.data[j * q + i]) / 2.0;
                }
            }
            let (values, vectors) = sym_eig(&sym);
            let yy = dot(&response, &response);
            let projected = at_v(&vectors, &covector);
            let shrunk: Vec<f64> = projected
                .iter()
                .zip(&values)
                .map(|(c, l)| c / (1.0 + gamma * (l.abs() / yy)))
                .collect();
            covector = a_v(&vectors, &shrunk);
        }
        let magnitude = norm(&covector);
        if magnitude == 0.0 {
            break;
        }
        let direction: Vec<f64> = covector.iter().map(|v| v / magnitude).collect();
        let src_score = a_v(&source, &direction);
        let tgt_score = a_v(&target, &direction);
        if norm(&src_score) <= tolerance * source_norm {
            break;
        }
        let src_energy = dot(&src_score, &src_score);
        let tgt_energy = dot(&tgt_score, &tgt_score);
        let loading: Vec<f64> = at_v(&source, &src_score)
            .iter()
            .map(|v| v / src_energy)
            .collect();
        let y_loading = dot(&response, &src_score) / src_energy;
        let mut rotation = direction.clone();
        let coefficients: Vec<f64> = loadings.iter().map(|l| dot(l, &direction)).collect();
        for (r, c) in rotations.iter().zip(&coefficients) {
            for (v, rv) in rotation.iter_mut().zip(r) {
                *v -= rv * c;
            }
        }
        for (s, r) in slope.iter_mut().zip(&rotation) {
            *s += r * y_loading;
        }
        src_var.push(src_energy / (n - 1) as f64);
        tgt_var.push(tgt_energy / (m - 1) as f64);
        for i in 0..n {
            for (v, l) in source.row_mut(i).iter_mut().zip(&loading) {
                *v -= src_score[i] * l;
            }
        }
        for (v, s) in response.iter_mut().zip(&src_score) {
            *v -= s * y_loading;
        }
        if norm(&tgt_score) > tolerance * target_norm {
            let projection: Vec<f64> = at_v(&target, &tgt_score)
                .iter()
                .map(|v| v / tgt_energy)
                .collect();
            for i in 0..m {
                for (v, l) in target.row_mut(i).iter_mut().zip(&projection) {
                    *v -= tgt_score[i] * l;
                }
            }
        }
        rotations.push(rotation);
        loadings.push(loading);
    }
    let slope = match basis {
        Some(b) => a_v(&b, &slope),
        None => slope,
    };
    (slope, src_var, tgt_var)
}
