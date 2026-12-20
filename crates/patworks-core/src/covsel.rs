//! Covariance selection (CovSel) of one wavelength panel for one or more
//! responses. Port of `+patworks/+featureSelection/CovSelSelector.m` and
//! `+internal/orthogonalizeColumn.m` (Roger, Palagos, Bertrand and
//! Fernandez-Ahumada 2011, Chemom. Intell. Lab. Syst. 106, 216-223).
//!
//! X and Y are centred; each response is divided by its sample standard
//! deviation (`ScaleResponses`, a zero SD read as 1) and multiplied by the
//! square root of its weight. At each step the variable with the largest sum
//! of squared covariances with the responses is chosen among those still
//! independent of the chosen ones, and its residual direction is projected
//! out of the predictors and the responses (the covariances are updated in
//! place, with PATworks' drift guard that recomputes the residuals from the
//! basis when the tracked norms drift). Indices are 0-based.

use crate::error::{Error, Result};
use crate::matrix::Mat;

/// Options of `CovSelSelector`.
#[derive(Clone, Debug, PartialEq)]
pub struct CovSelOptions {
    /// Number of wavelengths (`TopK`, default 1; at most min(p, n - 1)).
    pub top_k: usize,
    /// Divide each centred response by its training SD (default true).
    pub scale_responses: bool,
    /// Weight per response on its squared covariance (empty: all 1).
    pub response_weights: Vec<f64>,
}

impl Default for CovSelOptions {
    fn default() -> Self {
        Self {
            top_k: 1,
            scale_responses: true,
            response_weights: Vec::new(),
        }
    }
}

fn weights_error(message: &str) -> Error {
    Error::new("patworks:featureSelection:CovSelWeights", message)
}

impl CovSelOptions {
    /// The constructor's checks.
    pub fn new(top_k: usize, scale_responses: bool, response_weights: Vec<f64>) -> Result<Self> {
        if top_k < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "TopK must be a positive whole number.",
            ));
        }
        if response_weights.iter().any(|w| !w.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "ResponseWeights must be finite.",
            ));
        }
        if response_weights.iter().any(|w| *w < 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonnegative",
                "ResponseWeights must be nonnegative.",
            ));
        }
        if !response_weights.is_empty() && !response_weights.iter().any(|w| *w > 0.0) {
            return Err(weights_error(
                "Supply a vector of weights including at least one positive value.",
            ));
        }
        Ok(Self {
            top_k,
            scale_responses,
            response_weights,
        })
    }
}

/// A fitted CovSel selection.
#[derive(Clone, Debug, PartialEq)]
pub struct CovSel {
    /// The `top_k` variables in the order chosen (0-based).
    pub selection_order: Vec<usize>,
    /// `top_k` x q squared covariance with each (scaled, weighted) response
    /// at each step.
    pub contributions: Mat,
    /// SDs the responses were divided by (ones when not scaled).
    pub response_scale: Vec<f64>,
    /// Kept variables.
    pub mask: Vec<bool>,
}

const EPS: f64 = f64::EPSILON;

fn rank_error(message: String) -> Error {
    Error::new("patworks:featureSelection:CovSelRank", message)
}

fn numerics_error(message: &str) -> Error {
    Error::new("patworks:featureSelection:CovSelNumerics", message)
}

/// Fit CovSel on `x` (n x p) and `y` (n x q).
pub fn fit(x: &Mat, y: &Mat, options: &CovSelOptions) -> Result<CovSel> {
    let (n, p) = (x.rows, x.cols);
    if y.rows != n || y.cols == 0 {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            format!(
                "Responses must have one row per sample: {n} spectra, {} response rows.",
                y.rows
            ),
        ));
    }
    if !x.is_finite() || !y.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra and responses must be finite.",
        ));
    }
    let k_total = options.top_k;
    if n < 1 || k_total > p.min(n.saturating_sub(1)) {
        return Err(rank_error(
            "TopK exceeds the maximum centered predictor rank.".to_string(),
        ));
    }
    let q = y.cols;
    let weights = if options.response_weights.is_empty() {
        vec![1.0; q]
    } else {
        options.response_weights.clone()
    };
    if weights.len() != q {
        return Err(weights_error("Supply one response weight per target."));
    }

    // Centre X and Y; scale and weight Y.
    let xm = x.column_means();
    let ym = y.column_means();
    let mut xc = x.clone();
    for i in 0..n {
        for (v, m) in xc.row_mut(i).iter_mut().zip(&xm) {
            *v -= m;
        }
    }
    let mut yc = y.clone();
    for i in 0..n {
        for (v, m) in yc.row_mut(i).iter_mut().zip(&ym) {
            *v -= m;
        }
    }
    let mut scale = vec![1.0; q];
    if options.scale_responses {
        for (j, s) in scale.iter_mut().enumerate() {
            let ss: f64 = (0..n).map(|i| yc.get(i, j) * yc.get(i, j)).sum();
            let sd = if n > 1 {
                (ss / (n - 1) as f64).sqrt()
            } else {
                0.0
            };
            *s = if sd == 0.0 { 1.0 } else { sd };
        }
    }
    for i in 0..n {
        for (j, v) in yc.row_mut(i).iter_mut().enumerate() {
            *v = (*v / scale[j]) * weights[j].sqrt();
        }
    }

    let mut x_norm_sq: Vec<f64> = (0..p)
        .map(|j| (0..n).map(|i| xc.get(i, j) * xc.get(i, j)).sum())
        .collect();
    let original_x_norm: Vec<f64> = x_norm_sq.iter().map(|v| v.sqrt()).collect();
    let original_y_norm = yc.data.iter().map(|v| v * v).sum::<f64>().sqrt();
    if original_y_norm == 0.0 {
        return Err(Error::new(
            "patworks:featureSelection:CovSelResponse",
            "At least one positively weighted response must vary.",
        ));
    }
    let tolerance = n.max(p).max(q) as f64 * EPS;
    let tol_norm_sq: Vec<f64> = original_x_norm
        .iter()
        .map(|v| (tolerance * v) * (tolerance * v))
        .collect();
    let dof = (n - 1) as f64;
    let thresh_sq: Vec<f64> = original_x_norm
        .iter()
        .map(|v| {
            let t = (tolerance * original_y_norm / dof) * v;
            t * t
        })
        .collect();

    // covariance = X' * y / (n - 1), p x q.
    let cross = |a: &Mat, b: &Mat| -> Mat {
        let mut out = Mat::zeros(a.cols, b.cols);
        for i in 0..a.rows {
            let ar = a.row(i);
            let br = b.row(i);
            for (j, av) in ar.iter().enumerate() {
                if *av == 0.0 {
                    continue;
                }
                let row = out.row_mut(j);
                for (o, bv) in row.iter_mut().zip(br) {
                    *o += av * bv;
                }
            }
        }
        for v in &mut out.data {
            *v /= dof;
        }
        out
    };
    let mut covariance = cross(&xc, &yc);

    let mut mask = vec![false; p];
    let mut basis: Vec<Vec<f64>> = Vec::with_capacity(k_total);
    let mut order = Vec::with_capacity(k_total);
    let mut contributions = Mat::zeros(k_total, q);

    let mag_sq = |cov: &Mat| -> Vec<f64> {
        (0..cov.rows)
            .map(|j| cov.row(j).iter().map(|v| v * v).sum())
            .collect()
    };
    let select = |mag: &[f64], mask: &[bool], norms: &[f64], step: usize| -> Result<usize> {
        let mut best: Option<usize> = None;
        for j in 0..mag.len() {
            if mask[j] || !(norms[j] > tol_norm_sq[j]) || !(mag[j] > thresh_sq[j]) {
                continue;
            }
            if best.is_none_or(|b| mag[j] > mag[b]) {
                best = Some(j);
            }
        }
        best.ok_or_else(|| {
            rank_error(format!(
                "No independent predictor with residual covariance remains at step {}.",
                step + 1
            ))
        })
    };

    for k in 0..k_total {
        let mag = mag_sq(&covariance);
        if mag.iter().any(|v| !v.is_finite()) {
            return Err(numerics_error(
                "Scale the data or weights to yield finite covariances.",
            ));
        }
        let mut column = select(&mag, &mask, &x_norm_sq, k)?;
        // orthogonalizeColumn: two Gram-Schmidt passes, drift guard.
        let mut v = xc.column(column);
        for _ in 0..2 {
            if basis.is_empty() {
                break;
            }
            let coefficients: Vec<f64> = basis
                .iter()
                .map(|b| b.iter().zip(&v).map(|(a, c)| a * c).sum())
                .collect();
            for (b, c) in basis.iter().zip(&coefficients) {
                for (vi, bi) in v.iter_mut().zip(b) {
                    *vi -= bi * c;
                }
            }
        }
        let mut v_norm = v.iter().map(|a| a * a).sum::<f64>().sqrt();
        if !basis.is_empty() {
            let initial = original_x_norm[column];
            let drift = (x_norm_sq[column].max(0.0).sqrt() - v_norm).abs() > 1e-6 * initial;
            let too_small = tolerance >= 0.0 && v_norm <= tolerance * initial;
            if drift || too_small {
                // Recompute the residuals from the basis.
                let project_out = |m: &Mat| -> Mat {
                    let mut out = m.clone();
                    for b in &basis {
                        let mut proj = vec![0.0; m.cols];
                        for i in 0..m.rows {
                            for (pj, mv) in proj.iter_mut().zip(m.row(i)) {
                                *pj += b[i] * mv;
                            }
                        }
                        // basis' * m computed against the original m for all
                        // basis vectors at once, as MATLAB's basis*(basis'*m).
                        for i in 0..m.rows {
                            for (o, pj) in out.row_mut(i).iter_mut().zip(&proj) {
                                *o -= b[i] * pj;
                            }
                        }
                    }
                    out
                };
                let x_res = project_out(&xc);
                let y_res = project_out(&yc);
                x_norm_sq = (0..p)
                    .map(|j| (0..n).map(|i| x_res.get(i, j) * x_res.get(i, j)).sum())
                    .collect();
                covariance = cross(&x_res, &y_res);
                let mag = mag_sq(&covariance);
                column = select(&mag, &mask, &x_norm_sq, k)?;
                v = x_res.column(column);
                v_norm = v.iter().map(|a| a * a).sum::<f64>().sqrt();
            }
        }
        mask[column] = true;
        order.push(column);
        for j in 0..q {
            let c = covariance.get(column, j);
            contributions.data[k * q + j] = c * c;
        }
        if contributions.row(k).iter().any(|c| !c.is_finite()) {
            return Err(numerics_error(
                "Rescale the inputs to yield finite squared covariances.",
            ));
        }
        let direction: Vec<f64> = v.iter().map(|a| a / v_norm).collect();
        if k + 1 < k_total {
            let mut x_proj = vec![0.0; p];
            let mut y_proj = vec![0.0; q];
            for i in 0..n {
                let d = direction[i];
                for (o, xv) in x_proj.iter_mut().zip(xc.row(i)) {
                    *o += d * xv;
                }
                for (o, yv) in y_proj.iter_mut().zip(yc.row(i)) {
                    *o += d * yv;
                }
            }
            for j in 0..p {
                x_norm_sq[j] = (x_norm_sq[j] - x_proj[j] * x_proj[j]).max(0.0);
                let row = covariance.row_mut(j);
                for (c, yp) in row.iter_mut().zip(&y_proj) {
                    *c -= x_proj[j] * yp / dof;
                }
            }
        }
        basis.push(direction);
    }
    Ok(CovSel {
        selection_order: order,
        contributions,
        response_scale: scale,
        mask,
    })
}
