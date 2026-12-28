//! `patworks.regression.LocallyWeightedPLS` (LW-PLS, just-in-time
//! modelling), one response or several.
//!
//! Fit stores the centred (optionally autoscaled) calibration spectra and
//! the distance space: the scores of a global PLS model ("scores") or the
//! spectra themselves ("x"), whitened with the Cholesky factor of their
//! covariance for "mahalanobis" (shrunk towards `trace/p` by
//! `shrinkCovariance` when it is not positive definite). Prediction finds
//! the k nearest calibration rows of each new row (Euclidean, about the
//! mean calibration row, ties in row order), weights them
//! `w = exp(-(d - min d) / (std(d) phi))` (Kim et al. 2011, 2013) and fits a
//! weighted NIPALS PLS on them, stopping early when the weighted data run
//! out of rank. Several responses share it: the global model is a PLS2, and
//! the direction of a local component is the leading left singular vector of
//! the weighted covariance `X' W Y`.

use super::linalg::{cholesky_upper, column_means, column_scales, solve_rt, standardize, std_vec};
use super::{check_features, check_responses, check_two_rows};
use crate::error::{Error, Result};
use crate::knn::euclidean;
use crate::matrix::{dot, Mat};
use crate::pls::Pls;
use crate::pls2::{Pls2, Pls2Options};
use crate::supervised_pipeline::one_column;
use crate::svd::svd_econ;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DistanceSpace {
    Scores,
    X,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LwPlsOptions {
    pub num_components: usize,
    /// Infinity: all calibration rows.
    pub num_neighbors: f64,
    /// phi; Infinity gives equal weights.
    pub localization: f64,
    pub distance_space: DistanceSpace,
    pub mahalanobis: bool,
    /// `None`: `num_components`.
    pub num_global_components: Option<usize>,
    pub scale: bool,
}

impl Default for LwPlsOptions {
    fn default() -> Self {
        LwPlsOptions {
            num_components: 2,
            num_neighbors: f64::INFINITY,
            localization: 1.0,
            distance_space: DistanceSpace::Scores,
            mahalanobis: false,
            num_global_components: None,
            scale: false,
        }
    }
}

/// The PLS model whose scores measure the distances.
#[derive(Clone, Debug)]
pub enum GlobalModel {
    One(Pls),
    Several(Pls2),
}

impl GlobalModel {
    fn fit(x: &Mat, y: &Mat, count: usize, scale: bool) -> Result<GlobalModel> {
        if y.cols == 1 {
            return Pls::fit(x, &y.data, count, scale).map(GlobalModel::One);
        }
        let options = Pls2Options {
            num_components: count,
            scale,
            ..Pls2Options::default()
        };
        Pls2::fit(x, y, &options).map(GlobalModel::Several)
    }

    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        match self {
            GlobalModel::One(model) => model.transform(x),
            GlobalModel::Several(model) => model.transform(x),
        }
    }
}

#[derive(Clone, Debug)]
pub struct LwPls {
    pub options: LwPlsOptions,
    pub global_model: Option<GlobalModel>,
    pub training_x: Mat,
    /// n x q responses.
    pub training_y: Mat,
    pub x_mean: Vec<f64>,
    pub x_scale: Vec<f64>,
    /// Calibration rows in the (whitened) distance space.
    pub coordinates: Mat,
    /// Upper Cholesky factor used by "mahalanobis".
    pub whitening: Option<Mat>,
    pub applied_regularization: f64,
}

/// Predictions with what each local model used.
#[derive(Clone, Debug)]
pub struct LwPrediction {
    /// Every response of every row, row by row.
    pub values: Vec<f64>,
    /// m x k 0-based calibration rows, nearest first.
    pub neighbor_indices: Vec<Vec<usize>>,
    /// m x k weights (largest 1).
    pub weights: Vec<Vec<f64>>,
    pub effective_num_neighbors: Vec<f64>,
    pub num_components_used: Vec<usize>,
}

/// `patworks.internal.shrinkCovariance(S, 0)`: the upper Cholesky factor of
/// `(1-g) S + g trace(S)/p I` for the smallest g of the ladder 0, 1e-10,
/// 1e-8, ..., 1 that is positive definite with a squared diagonal ratio
/// above 1e-12, and that g.
pub fn shrink_covariance(s: &Mat) -> (Mat, f64) {
    let p = s.rows;
    let mut sym = s.clone();
    for i in 0..p {
        for j in 0..p {
            sym.data[i * p + j] = (s.data[i * p + j] + s.data[j * p + i]) / 2.0;
        }
    }
    let mut target = (0..p).map(|i| sym.data[i * p + i]).sum::<f64>() / p.max(1) as f64;
    if !(target > 0.0) {
        target = 1.0;
    }
    for g in [0.0, 1e-10, 1e-8, 1e-6, 1e-4, 1e-3, 1e-2, 0.1, 0.5, 1.0] {
        let mut shrunk = sym.clone();
        for v in &mut shrunk.data {
            *v *= 1.0 - g;
        }
        for i in 0..p {
            shrunk.data[i * p + i] += g * target;
        }
        if let Some(r) = cholesky_upper(&shrunk) {
            let d: Vec<f64> = (0..p).map(|i| r.data[i * p + i].abs()).collect();
            let lo = d.iter().copied().fold(f64::INFINITY, f64::min);
            let hi = d.iter().copied().fold(0.0, f64::max);
            if p == 0 || (lo / hi).powi(2) > 1e-12 {
                return (r, g);
            }
        }
    }
    let mut r = Mat::zeros(p, p);
    for i in 0..p {
        r.data[i * p + i] = target.sqrt();
    }
    (r, 1.0)
}

/// `coordinates / R`: each row z solves `z R = x`, i.e. `R' z' = x'`.
fn whiten(x: &Mat, r: &Mat) -> Mat {
    let mut out = x.clone();
    for i in 0..x.rows {
        let z = solve_rt(r, x.row(i));
        out.row_mut(i).copy_from_slice(&z);
    }
    out
}

fn covariance(x: &Mat) -> Mat {
    let (n, p) = (x.rows, x.cols);
    let mean = x.column_means();
    let mut c = Mat::zeros(p, p);
    for i in 0..n {
        let row: Vec<f64> = x.row(i).iter().zip(&mean).map(|(v, m)| v - m).collect();
        for a in 0..p {
            for b in 0..p {
                c.data[a * p + b] += row[a] * row[b];
            }
        }
    }
    for v in &mut c.data {
        *v /= (n - 1) as f64;
    }
    c
}

impl LwPls {
    /// Fit one response.
    pub fn fit(x: &Mat, y: &[f64], options: &LwPlsOptions) -> Result<LwPls> {
        LwPls::fit_responses(x, &one_column(y), options)
    }

    /// Fit the n x q responses `y` together.
    pub fn fit_responses(x: &Mat, y: &Mat, options: &LwPlsOptions) -> Result<LwPls> {
        if options.num_components < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumComponents must be a positive whole number.",
            ));
        }
        let k = options.num_neighbors;
        if !(k > 0.0) || !(k.is_infinite() || k.fract() == 0.0) {
            return Err(Error::new(
                "patworks:regression:NumNeighbors",
                "NumNeighbors must be a positive integer or Inf.",
            ));
        }
        if !(options.localization > 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Localization must be positive.",
            ));
        }
        if options.num_global_components == Some(0) {
            return Err(Error::new(
                "patworks:regression:NumGlobalComponents",
                "NumGlobalComponents must be empty or a positive integer.",
            ));
        }
        check_responses(x, y)?;
        let (n, p) = (x.rows, x.cols);
        check_two_rows(n)?;
        let limit = (n - 1).min(p);
        if options.num_components > limit {
            return Err(Error::new(
                "patworks:regression:TooManyComponents",
                format!("NumComponents must not exceed min(samples-1, variables) = {limit}."),
            ));
        }
        if k < (options.num_components + 1) as f64 {
            return Err(Error::new(
                "patworks:regression:NumNeighbors",
                "NumNeighbors must exceed NumComponents.",
            ));
        }
        let x_mean = column_means(x);
        let x_scale = if options.scale {
            column_scales(x, &x_mean)
        } else {
            vec![1.0; p]
        };
        let training_x = standardize(x, &x_mean, &x_scale);
        let (global_model, mut coordinates) = match options.distance_space {
            DistanceSpace::Scores => {
                let count = options
                    .num_global_components
                    .unwrap_or(options.num_components);
                if count > limit {
                    return Err(Error::new(
                        "patworks:regression:TooManyComponents",
                        format!("NumGlobalComponents must not exceed min(samples-1, variables) = {limit}."),
                    ));
                }
                let model = GlobalModel::fit(x, y, count, options.scale)?;
                let scores = model.transform(x)?;
                (Some(model), scores)
            }
            DistanceSpace::X => (None, training_x.clone()),
        };
        let (whitening, applied_regularization) = if options.mahalanobis {
            let (r, g) = shrink_covariance(&covariance(&coordinates));
            coordinates = whiten(&coordinates, &r);
            (Some(r), g)
        } else {
            (None, 0.0)
        };
        Ok(LwPls {
            options: options.clone(),
            global_model,
            training_x,
            training_y: y.clone(),
            x_mean,
            x_scale,
            coordinates,
            whitening,
            applied_regularization,
        })
    }

    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        Ok(self.predict_details(x)?.values)
    }

    pub fn predict_details(&self, x: &Mat) -> Result<LwPrediction> {
        check_features(x, self.x_mean.len())?;
        let z = standardize(x, &self.x_mean, &self.x_scale);
        let mut coordinates = match &self.global_model {
            Some(model) => model.transform(x)?,
            None => z.clone(),
        };
        if let Some(r) = &self.whitening {
            coordinates = whiten(&coordinates, r);
        }
        let n = self.training_x.rows;
        let k = if self.options.num_neighbors >= n as f64 {
            n
        } else {
            self.options.num_neighbors as usize
        };
        let (neighbors, distances) = neighbor_search(&coordinates, &self.coordinates, k);
        let phi = self.options.localization;
        let mut out = LwPrediction {
            values: Vec::with_capacity(x.rows * self.training_y.cols),
            neighbor_indices: neighbors.clone(),
            weights: Vec::with_capacity(x.rows),
            effective_num_neighbors: Vec::with_capacity(x.rows),
            num_components_used: Vec::with_capacity(x.rows),
        };
        for r in 0..x.rows {
            let d = &distances[r];
            let spread = std_vec(d);
            let lowest = d.iter().copied().fold(f64::INFINITY, f64::min);
            let w: Vec<f64> = if phi.is_infinite() || !(spread > 0.0) {
                vec![1.0; d.len()]
            } else {
                d.iter()
                    .map(|v| (-(v - lowest) / (spread * phi)).exp())
                    .collect()
            };
            let index = &neighbors[r];
            let local_x = self.training_x.select_rows(index);
            let local_y: Vec<Vec<f64>> = (0..self.training_y.cols)
                .map(|k| index.iter().map(|&i| self.training_y.get(i, k)).collect())
                .collect();
            let (values, used) = weighted_pls(
                z.row(r),
                &local_x,
                &local_y,
                &w,
                self.options.num_components,
            );
            let sum: f64 = w.iter().sum();
            let sum_sq: f64 = w.iter().map(|v| v * v).sum();
            out.values.extend(values);
            out.effective_num_neighbors.push(sum * sum / sum_sq);
            out.num_components_used.push(used);
            out.weights.push(w);
        }
        Ok(out)
    }
}

/// `patworks.internal.neighborSearch(Q, R, k, "euclidean")`: the k nearest
/// rows of `r` to each row of `q` (0-based), distances ascending, ties in
/// row order (MATLAB's stable `sort`).
pub fn neighbor_search(q: &Mat, r: &Mat, k: usize) -> (Vec<Vec<usize>>, Vec<Vec<f64>>) {
    let reference = r.column_means();
    let center = |m: &Mat| {
        let mut c = m.clone();
        for i in 0..m.rows {
            for (v, mu) in c.row_mut(i).iter_mut().zip(&reference) {
                *v -= mu;
            }
        }
        c
    };
    let rc = center(r);
    let qc = center(q);
    let squares_r: Vec<f64> = (0..rc.rows).map(|i| dot(rc.row(i), rc.row(i))).collect();
    let mut indices = Vec::with_capacity(q.rows);
    let mut distances = Vec::with_capacity(q.rows);
    for i in 0..qc.rows {
        let sq = dot(qc.row(i), qc.row(i));
        let d: Vec<f64> = (0..rc.rows)
            .map(|j| {
                let product = dot(qc.row(i), rc.row(j));
                euclidean(sq + squares_r[j], product, q.row(i), r.row(j))
            })
            .collect();
        let order = crate::sort::order_by_f64_keys(&d);
        indices.push(order[..k].to_vec());
        distances.push(order[..k].iter().map(|&j| d[j]).collect());
    }
    (indices, distances)
}

/// Weighted NIPALS PLS of the columns of y on X with row weights w, applied
/// to one query: its responses and the components used.
fn weighted_pls(
    query: &[f64],
    x: &Mat,
    y: &[Vec<f64>],
    w: &[f64],
    components: usize,
) -> (Vec<f64>, usize) {
    let (n, p) = (x.rows, x.cols);
    let total: f64 = w.iter().sum();
    let mut x_mean = vec![0.0; p];
    for i in 0..n {
        for (m, v) in x_mean.iter_mut().zip(x.row(i)) {
            *m += w[i] * v;
        }
    }
    for m in &mut x_mean {
        *m /= total;
    }
    let y_mean: Vec<f64> = y
        .iter()
        .map(|column| w.iter().zip(column).map(|(a, b)| a * b).sum::<f64>() / total)
        .collect();
    let mut xc = x.clone();
    for i in 0..n {
        for (v, m) in xc.row_mut(i).iter_mut().zip(&x_mean) {
            *v -= m;
        }
    }
    let yc: Vec<Vec<f64>> = y
        .iter()
        .zip(&y_mean)
        .map(|(column, mean)| column.iter().map(|v| v - mean).collect())
        .collect();
    let mut q: Vec<f64> = query.iter().zip(&x_mean).map(|(v, m)| v - m).collect();
    let mut prediction = y_mean;
    let mut used = 0;
    let mut first_norm: Option<f64> = None;
    let wy: Vec<Vec<f64>> = yc
        .iter()
        .map(|column| w.iter().zip(column).map(|(a, b)| a * b).collect())
        .collect();
    for a in 0..components {
        let covariance: Vec<Vec<f64>> = wy
            .iter()
            .map(|column| super::linalg::at_v(&xc, column))
            .collect();
        // With several responses the singular vector of the largest singular
        // value, which is the norm of the covariance.
        let (direction, magnitude) = if let [one] = &covariance[..] {
            (one.clone(), crate::matrix::norm(one))
        } else {
            let svd = svd_econ(&Mat::from_columns(p, &covariance));
            (svd.u.column(0), svd.s[0])
        };
        let first = *first_norm.get_or_insert(magnitude);
        if !(magnitude > 1e-12 * first) || !(magnitude > 0.0) {
            break;
        }
        let direction = if yc.len() > 1 {
            direction
        } else {
            direction.iter().map(|v| v / magnitude).collect()
        };
        let t = super::linalg::a_v(&xc, &direction);
        let weighted: Vec<f64> = w.iter().zip(&t).map(|(a, b)| a * b).collect();
        let tt = dot(&t, &weighted);
        if !(tt > 0.0) {
            break;
        }
        let loading: Vec<f64> = super::linalg::at_v(&xc, &weighted)
            .iter()
            .map(|v| v / tt)
            .collect();
        let score = dot(&q, &direction);
        for (value, column) in prediction.iter_mut().zip(&yc) {
            *value += score * (dot(column, &weighted) / tt);
        }
        for (v, l) in q.iter_mut().zip(&loading) {
            *v -= score * l;
        }
        for i in 0..n {
            for (v, l) in xc.row_mut(i).iter_mut().zip(&loading) {
                *v -= t[i] * l;
            }
        }
        used = a + 1;
    }
    (prediction, used)
}
