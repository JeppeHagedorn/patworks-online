//! `patworks.regression.PredictorEnvelope`: envelope regression of one
//! response on smoothed spectra (Cook, Helland and Su 2013).
//!
//! The centred spectra are projected on the `num_basis` smoothest functions of
//! the orthonormal DCT-II (or kept, with no more variables than that), and the
//! SVD of these scores gives coordinates in which their covariance `S_X` is
//! diagonal. With `S_X|Y` the covariance left after regressing them on y, the
//! envelope of dimension u is the subspace with orthonormal basis G that
//! minimises
//!
//! ```text
//! log|G' S_X|Y G| + log|G' inv(S_X) G|
//! ```
//!
//! by gradient descent on the Grassmann manifold: from the better of two
//! starts (the least-squares direction and the covariance with y, completed to
//! u columns), the projected gradient, a QR retraction and Armijo
//! backtracking. No random numbers. The coefficients are those of the
//! regression of y on the envelope scores.
//!
//! The columns of `basis` span the envelope; which orthonormal columns, and
//! their signs, follow from the QR steps and mean nothing.

// `!(a > b)` keeps NaN refused.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::{dot, Mat};
use crate::regressors::linalg::{
    at_v, cholesky_upper, frobenius, matmul, solve_r, solve_rt, transpose,
};
use crate::regressors::{check_features, check_xy};
use crate::svd::svd_econ;

#[derive(Clone, Debug, PartialEq)]
pub struct EnvelopeOptions {
    /// Dimension u of the envelope, as the number of latent variables of PLS.
    pub dimension: usize,
    /// Cosine functions each spectrum is represented by.
    pub num_basis: usize,
    /// Gradient steps at most.
    pub max_iterations: usize,
}

impl Default for EnvelopeOptions {
    fn default() -> Self {
        EnvelopeOptions {
            dimension: 2,
            num_basis: 24,
            max_iterations: 100,
        }
    }
}

#[derive(Clone, Debug)]
pub struct PredictorEnvelope {
    pub options: EnvelopeOptions,
    /// Calibration means of the variables.
    pub center: Vec<f64>,
    /// Calibration mean of y: `y = intercept + (x - center) . coefficients`.
    pub intercept: f64,
    pub coefficients: Vec<f64>,
    /// p x u: an orthonormal basis of the envelope, on the variables.
    pub basis: Mat,
    /// Numerical rank of the basis scores.
    pub training_rank: usize,
    /// Negative log-likelihood of the start and after every step.
    pub objective_path: Vec<f64>,
    /// Whether the search ended before `max_iterations` steps: the gradient
    /// vanished, or no step along it lowers the objective any more.
    pub converged: bool,
}

impl PredictorEnvelope {
    pub fn fit(x: &Mat, y: &[f64], options: &EnvelopeOptions) -> Result<PredictorEnvelope> {
        if options.dimension < 1 || options.num_basis < 1 || options.max_iterations < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Dimension, NumBasis and MaxIterations must be positive whole numbers.",
            ));
        }
        check_xy(x, y)?;
        if y.iter().all(|v| *v == y[0]) {
            return Err(Error::new(
                "patworks:regression:Response",
                "Supply a varying scalar response.",
            ));
        }
        let (n, p) = (x.rows, x.cols);
        let center = x.column_means();
        let intercept = y.iter().sum::<f64>() / n as f64;
        let y: Vec<f64> = y.iter().map(|v| v - intercept).collect();
        let mut centred = x.clone();
        for i in 0..n {
            for (v, m) in centred.row_mut(i).iter_mut().zip(&center) {
                *v -= m;
            }
        }

        let k = p.min(options.num_basis);
        let smooth = if k == p { None } else { Some(cosines(p, k)) };
        let svd = svd_econ(&match &smooth {
            Some(functions) => matmul(&centred, functions),
            None => centred,
        });
        // Directions whose variance is above rounding: inv(S_X) would blow up the others.
        let largest = svd.s.iter().fold(0.0f64, |m, v| m.max(*v));
        let cutoff = (n.max(k) as f64 * f64::EPSILON).sqrt() * largest;
        let r = svd.s.iter().filter(|s| **s > cutoff).count();
        if options.dimension > r {
            return Err(Error::new(
                "patworks:regression:Rank",
                format!(
                    "Envelope dimension exceeds the training spectral rank: {} asked for, rank {r}.",
                    options.dimension
                ),
            ));
        }
        let right = svd.v.select_columns(0, r);
        let mapping = match &smooth {
            Some(functions) => matmul(functions, &right),
            None => right,
        };
        let mut scores = svd.u.select_columns(0, r);
        for i in 0..n {
            for (v, s) in scores.row_mut(i).iter_mut().zip(&svd.s) {
                *v *= s;
            }
        }
        let count = n as f64;
        let variance: Vec<f64> = svd.s[..r].iter().map(|s| s * s / count).collect();
        let cross: Vec<f64> = at_v(&scores, &y).iter().map(|v| v / count).collect();
        let beta: Vec<f64> = cross.iter().zip(&variance).map(|(c, v)| c / v).collect();

        // S_X|Y, with a ridge: a direction that y determines completely would give log 0.
        let slopes: Vec<f64> = at_v(&scores, &y).iter().map(|v| v / dot(&y, &y)).collect();
        for (i, yi) in y.iter().enumerate() {
            for (v, b) in scores.row_mut(i).iter_mut().zip(&slopes) {
                *v -= yi * b;
            }
        }
        let mut conditional = matmul(&transpose(&scores), &scores);
        conditional.data.iter_mut().for_each(|v| *v /= count);
        let ridge = variance.iter().fold(0.0f64, |m, v| m.max(*v)) * 1e-12;
        for j in 0..r {
            conditional.data[j * r + j] += ridge;
        }
        let mut inverse = Mat::zeros(r, r);
        for j in 0..r {
            inverse.data[j * r + j] = 1.0 / variance[j];
        }

        let search = Likelihood {
            conditional,
            inverse,
        };
        let (inner, objective_path, converged) =
            search.minimise(&[beta, cross.clone()], options)?;

        // y on the envelope scores: basis (G' S_X G) \ (G' s_Xy).
        let mut weighted = inner.clone();
        for (j, v) in variance.iter().enumerate() {
            weighted.row_mut(j).iter_mut().for_each(|g| *g *= v);
        }
        let factor = positive_definite(&matmul(&transpose(&inner), &weighted))?;
        let slope = solve_r(&factor, &solve_rt(&factor, &at_v(&inner, &cross)));
        let basis = matmul(&mapping, &inner);
        let coefficients = (0..p).map(|j| dot(basis.row(j), &slope)).collect();
        Ok(PredictorEnvelope {
            options: options.clone(),
            center,
            intercept,
            coefficients,
            basis,
            training_rank: r,
            objective_path,
            converged,
        })
    }

    /// `intercept + (x - center) . coefficients` for every row.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        check_features(x, self.center.len())?;
        Ok((0..x.rows)
            .map(|i| {
                let row = x.row(i).iter().zip(&self.center).zip(&self.coefficients);
                self.intercept + row.map(|((v, m), b)| (v - m) * b).sum::<f64>()
            })
            .collect())
    }

    /// The envelope scores `(x - center) * basis`, n x u.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        check_features(x, self.center.len())?;
        let mut out = Mat::zeros(x.rows, self.basis.cols);
        for i in 0..x.rows {
            let row: Vec<f64> = x
                .row(i)
                .iter()
                .zip(&self.center)
                .map(|(v, m)| v - m)
                .collect();
            out.row_mut(i).copy_from_slice(&at_v(&self.basis, &row));
        }
        Ok(out)
    }
}

/// The k smoothest functions of the orthonormal DCT-II on p points, p x k.
fn cosines(p: usize, k: usize) -> Mat {
    let mut out = Mat::zeros(p, k);
    let step = std::f64::consts::PI / p as f64;
    let height = (2.0 / p as f64).sqrt();
    for i in 0..p {
        for (j, v) in out.row_mut(i).iter_mut().enumerate() {
            *v = if j == 0 {
                1.0 / (p as f64).sqrt()
            } else {
                ((i as f64 + 0.5) * (step * j as f64)).cos() * height
            };
        }
    }
    out
}

/// The upper Cholesky factor, after taking the symmetric part.
fn positive_definite(a: &Mat) -> Result<Mat> {
    let mut symmetric = a.clone();
    for i in 0..a.rows {
        for j in 0..a.cols {
            symmetric.data[i * a.cols + j] = (a.get(i, j) + a.get(j, i)) / 2.0;
        }
    }
    cholesky_upper(&symmetric)
        .ok_or_else(|| Error::new("MATLAB:posdef", "Matrix must be positive definite."))
}

/// `S_X|Y` and `inv(S_X)` in the coordinates of the scores.
struct Likelihood {
    conditional: Mat,
    inverse: Mat,
}

impl Likelihood {
    /// `log|g' S_X|Y g| + log|g' inv(S_X) g|`, and what the gradient needs of
    /// both: `s * g` and the factor of `g' * s * g`.
    fn at(&self, g: &Mat) -> Result<(f64, [(Mat, Mat); 2])> {
        let part = |s: &Mat| -> Result<(Mat, Mat)> {
            let product = matmul(s, g);
            let factor = positive_definite(&matmul(&transpose(g), &product))?;
            Ok((product, factor))
        };
        let parts = [part(&self.conditional)?, part(&self.inverse)?];
        let log_det = |r: &Mat| (0..r.rows).map(|j| r.get(j, j).ln()).sum::<f64>();
        let loss = 2.0 * log_det(&parts[0].1) + 2.0 * log_det(&parts[1].1);
        Ok((loss, parts))
    }

    /// The gradient on the manifold: `2 (sum of s g inv(g' s g))`, without
    /// what lies in the span of g.
    fn gradient(g: &Mat, parts: &[(Mat, Mat); 2]) -> Mat {
        let mut out = Mat::zeros(g.rows, g.cols);
        for (product, factor) in parts {
            for i in 0..g.rows {
                let row = solve_r(factor, &solve_rt(factor, product.row(i)));
                for (v, d) in out.row_mut(i).iter_mut().zip(&row) {
                    *v += 2.0 * d;
                }
            }
        }
        let along = matmul(g, &matmul(&transpose(g), &out));
        for (v, a) in out.data.iter_mut().zip(&along.data) {
            *v -= a;
        }
        out
    }

    /// (basis, objective path, whether it settled) from the best of `starts`.
    fn minimise(
        &self,
        starts: &[Vec<f64>],
        options: &EnvelopeOptions,
    ) -> Result<(Mat, Vec<f64>, bool)> {
        let (r, u) = (self.conditional.rows, options.dimension);
        if u == r {
            // The whole space: ordinary least squares on the basis scores.
            let mut all = Mat::zeros(r, r);
            (0..r).for_each(|j| all.data[j * r + j] = 1.0);
            let (loss, _) = self.at(&all)?;
            return Ok((all, vec![loss], true));
        }
        let mut best: Option<(Mat, f64, [(Mat, Mat); 2])> = None;
        for start in starts {
            let mut columns = vec![start.clone()];
            for j in 0..u - 1 {
                let mut unit = vec![0.0; r];
                unit[j] = 1.0;
                columns.push(unit);
            }
            let q = orthonormal(r, &columns);
            let (loss, parts) = self.at(&q)?;
            if best.as_ref().map_or(true, |(_, lowest, _)| loss < *lowest) {
                best = Some((q, loss, parts));
            }
        }
        let (mut basis, mut lowest, mut parts) = best.expect("there are two starts");
        let mut path = vec![lowest];
        for _ in 0..options.max_iterations {
            let gradient = Self::gradient(&basis, &parts);
            let magnitude = frobenius(&gradient);
            if !(magnitude >= 1e-8) {
                return Ok((basis, path, true));
            }
            let mut step = (1.0 / magnitude).min(1.0);
            let mut next = None;
            for _ in 0..32 {
                let columns: Vec<Vec<f64>> = (0..u)
                    .map(|c| {
                        (0..r)
                            .map(|i| basis.get(i, c) - step * gradient.get(i, c))
                            .collect()
                    })
                    .collect();
                let q = orthonormal(r, &columns);
                let (loss, there) = self.at(&q)?;
                if loss < lowest - 1e-4 * step * magnitude * magnitude {
                    next = Some((q, loss, there));
                    break;
                }
                step /= 2.0;
            }
            let Some((q, loss, there)) = next else {
                return Ok((basis, path, true));
            };
            (basis, lowest, parts) = (q, loss, there);
            path.push(loss);
        }
        Ok((basis, path, false))
    }
}

/// The orthonormal columns a QR factorisation makes of `columns`.
fn orthonormal(rows: usize, columns: &[Vec<f64>]) -> Mat {
    Mat::from_columns(rows, &Qr::new(columns).q_columns())
}
