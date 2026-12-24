//! k nearest neighbours: port of `patworks.classification.KNN` and
//! `patworks.regression.KNN`, which share `internal/neighborSpace.m`
//! ([`NeighborSpace`]) and `internal/neighborSearch.m` ([`neighbor_search`]).
//!
//! The distance space is learned from the calibration rows: their means
//! (none for the cosine distance, which is not shift invariant), with
//! `scale` their standard deviations (a constant variable keeps 1), and for
//! the Mahalanobis distance the upper Cholesky factor `R` of their
//! covariance shrunk by [`shrink_covariance`] (`regularization`, raised
//! until well conditioned); rows enter it as `((x - mean) ./ scale) / R`,
//! so Euclidean distances there are Mahalanobis distances.
//!
//! Neighbours: exact search, Euclidean distances by the expanded square
//! `sqrt(max(|q|² + |r|² - 2 q·r, 0))` after subtracting the mean of the
//! calibration rows (as PATworks), cosine `1 - cos` clamped to [0, 2] (a
//! zero row has similarity 0 with every row); equal distances keep the
//! lower calibration row first (a stable sort).
//!
//! Classification: weighted votes ("equal", 1/d or 1/d²; a neighbour at
//! distance 0 with a distance weight takes all the weight, shared with the
//! other zero-distance neighbours); classes within `1e-12 * max(best, 1)`
//! of the most votes are tied, and the tie goes to the class whose nearest
//! neighbour ranks first. `predict_proba` is the vote shares. Regression:
//! the weighted mean response of the neighbours.

use crate::class_metrics::Labels;
use crate::columns::column_sd;
use crate::discriminant::{
    check_finite, check_width, native_class_labels, right_divide_upper, shrink_covariance,
};
use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::spectral_distance::{row_norm, spacing};

/// The neighbour distance (`Distance` option).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Distance {
    Euclidean,
    Cosine,
    Mahalanobis,
}

impl Distance {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "euclidean" => Ok(Self::Euclidean),
            "cosine" => Ok(Self::Cosine),
            "mahalanobis" => Ok(Self::Mahalanobis),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Distance must be \"euclidean\", \"cosine\" or \"mahalanobis\"; got \"{name}\"."),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Euclidean => "euclidean",
            Self::Cosine => "cosine",
            Self::Mahalanobis => "mahalanobis",
        }
    }
}

/// The vote (or average) weight of a neighbour (`DistanceWeight` option).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DistanceWeight {
    Equal,
    Inverse,
    SquaredInverse,
}

impl DistanceWeight {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "equal" => Ok(Self::Equal),
            "inverse" => Ok(Self::Inverse),
            "squaredinverse" => Ok(Self::SquaredInverse),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("DistanceWeight must be \"equal\", \"inverse\" or \"squaredinverse\"; got \"{name}\"."),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Equal => "equal",
            Self::Inverse => "inverse",
            Self::SquaredInverse => "squaredinverse",
        }
    }
}

/// Options of the k-NN classifier and regressor (PATworks' defaults: 5
/// neighbours, Euclidean, equal weights, no scaling, no shrinkage).
#[derive(Clone, Debug)]
pub struct KnnOptions {
    pub num_neighbors: usize,
    pub distance: Distance,
    pub weight: DistanceWeight,
    pub scale: bool,
    pub regularization: f64,
}

impl Default for KnnOptions {
    fn default() -> Self {
        Self {
            num_neighbors: 5,
            distance: Distance::Euclidean,
            weight: DistanceWeight::Equal,
            scale: false,
            regularization: 0.0,
        }
    }
}

impl KnnOptions {
    /// The constructor's validation.
    pub fn validate(&self) -> Result<()> {
        if self.num_neighbors < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumNeighbors must be a positive whole number.",
            ));
        }
        if !(self.regularization.is_finite() && (0.0..=1.0).contains(&self.regularization)) {
            return Err(Error::new(
                "MATLAB:validators:mustBeLessThanOrEqual",
                format!(
                    "Regularization must be a number from 0 to 1; got {}.",
                    self.regularization
                ),
            ));
        }
        Ok(())
    }
}

/// Centring, scaling and whitening of the distance space (`neighborSpace.m`).
#[derive(Clone, Debug)]
pub struct NeighborSpace {
    pub mean: Vec<f64>,
    pub scale: Vec<f64>,
    /// Lower Cholesky factor `L = R'` of the shrunk covariance (Mahalanobis only).
    pub whitening: Option<Mat>,
    pub applied_regularization: f64,
    pub cosine: bool,
}

impl NeighborSpace {
    /// Learn the space from the calibration rows `x`; returns it and the rows in it.
    pub fn fit(x: &Mat, scale: bool, distance: Distance, regularization: f64) -> (Self, Mat) {
        let p = x.cols;
        let means = x.column_means();
        let mut space = Self {
            mean: if distance == Distance::Cosine {
                vec![0.0; p]
            } else {
                means.clone()
            },
            scale: vec![1.0; p],
            whitening: None,
            applied_regularization: 0.0,
            cosine: distance == Distance::Cosine,
        };
        if scale {
            space.scale = column_sd(x, &means).0;
        }
        let mut z = space.centre_scale(x);
        if distance == Distance::Mahalanobis {
            let zm = z.column_means();
            let n = z.rows;
            let mut cov = Mat::zeros(p, p);
            let mut c = vec![0.0; p];
            for i in 0..n {
                for (cj, (v, m)) in c.iter_mut().zip(z.row(i).iter().zip(&zm)) {
                    *cj = v - m;
                }
                for a in 0..p {
                    let ca = c[a];
                    for (o, cb) in cov.data[a * p..(a + 1) * p].iter_mut().zip(&c) {
                        *o += ca * cb;
                    }
                }
            }
            let divisor = (n as f64 - 1.0).max(1.0);
            cov.data.iter_mut().for_each(|v| *v /= divisor);
            let shrunk = shrink_covariance(&cov, regularization, 0.0);
            right_divide_upper(&mut z, &shrunk.factor);
            space.whitening = Some(shrunk.factor);
            space.applied_regularization = shrunk.applied;
        }
        (space, z)
    }

    fn centre_scale(&self, x: &Mat) -> Mat {
        let mut z = x.clone();
        for i in 0..z.rows {
            for ((v, m), s) in z.row_mut(i).iter_mut().zip(&self.mean).zip(&self.scale) {
                *v = (*v - m) / s;
            }
        }
        z
    }

    /// New rows in the space.
    pub fn apply(&self, x: &Mat) -> Mat {
        let mut z = self.centre_scale(x);
        if let Some(r) = &self.whitening {
            right_divide_upper(&mut z, r);
        }
        z
    }
}

/// The `k` nearest calibration rows of every query row, nearest first.
#[derive(Clone, Debug)]
pub struct Neighbors {
    /// Neighbours per row (the requested count, at most the calibration size).
    pub k: usize,
    /// Row-major m x k indices into the calibration rows (0-based).
    pub index: Vec<usize>,
    /// Row-major m x k distances.
    pub distance: Vec<f64>,
}

/// The distance of rows `q` and `r` from the sum of their squares and their
/// product, both about a common centre. Where rounding has eaten the
/// difference (equal rows, or two rows close together and far from the
/// centre) it is taken from the rows themselves, given without the centring.
pub(crate) fn euclidean(squares: f64, product: f64, q: &[f64], r: &[f64]) -> f64 {
    let square = squares - 2.0 * product;
    let slack = 16.0 * q.len() as f64;
    // spacing(squares) <= eps * squares: the cheap test spares most pairs the exact one.
    if square <= slack * f64::EPSILON * squares && square <= slack * spacing(squares) {
        let delta: Vec<f64> = q.iter().zip(r).map(|(a, b)| a - b).collect();
        return row_norm(&delta);
    }
    square.max(0.0).sqrt()
}

/// `neighborSearch(Q, R, k, metric)`: exact k nearest rows of `r` for every
/// row of `q`, Euclidean (expanded square after subtracting the mean of
/// `r`, see [`euclidean`]) or cosine; a stable sort keeps the lower row first
/// on ties.
pub fn neighbor_search(q: &Mat, r: &Mat, k: usize, cosine: bool) -> Neighbors {
    let n = r.rows;
    let m = q.rows;
    let k = k.min(n);
    let mut rr = r.clone();
    let mut qq = q.clone();
    let mut squares = vec![0.0; n];
    if cosine {
        for mat in [&mut rr, &mut qq] {
            for i in 0..mat.rows {
                let row = mat.row_mut(i);
                let mut norm = row.iter().fold(0.0, |s, v| s + v * v).sqrt();
                if norm == 0.0 {
                    norm = 1.0;
                }
                row.iter_mut().for_each(|v| *v /= norm);
            }
        }
    } else {
        let reference = r.column_means();
        for mat in [&mut rr, &mut qq] {
            for i in 0..mat.rows {
                for (v, c) in mat.row_mut(i).iter_mut().zip(&reference) {
                    *v -= c;
                }
            }
        }
        for (i, s) in squares.iter_mut().enumerate() {
            *s = rr.row(i).iter().fold(0.0, |t, v| t + v * v);
        }
    }
    let mut index = Vec::with_capacity(m * k);
    let mut distance = Vec::with_capacity(m * k);
    // Queries in blocks, so that each calibration row is read from memory
    // once per block rather than once per query.
    const BLOCK: usize = 8;
    let mut cross = vec![0.0; BLOCK * n];
    let mut d = vec![0.0; n];
    for first in (0..m).step_by(BLOCK) {
        let rows = BLOCK.min(m - first);
        for j in 0..n {
            let r_j = rr.row(j);
            let mut b = 0;
            // Four queries at a time: each value of r_j loaded once for four products.
            while b + 4 <= rows {
                let [q0, q1, q2, q3] = [0, 1, 2, 3].map(|t| qq.row(first + b + t));
                let mut acc = [0.0f64; 4];
                for (t, r) in r_j.iter().enumerate() {
                    acc[0] += q0[t] * r;
                    acc[1] += q1[t] * r;
                    acc[2] += q2[t] * r;
                    acc[3] += q3[t] * r;
                }
                for (t, a) in acc.iter().enumerate() {
                    cross[(b + t) * n + j] = *a;
                }
                b += 4;
            }
            for b in b..rows {
                cross[b * n + j] = dot(qq.row(first + b), r_j);
            }
        }
        for b in 0..rows {
            let products = &cross[b * n..(b + 1) * n];
            if cosine {
                for (dj, c) in d.iter_mut().zip(products) {
                    *dj = (1.0 - c).clamp(0.0, 2.0);
                }
            } else {
                let own = qq.row(first + b).iter().fold(0.0, |t, v| t + v * v);
                for (j, dj) in d.iter_mut().enumerate() {
                    *dj = euclidean(own + squares[j], products[j], q.row(first + b), r.row(j));
                }
            }
            let order = crate::sort::order_by_f64_keys(&d);
            for &j in &order[..k] {
                index.push(j);
                distance.push(d[j]);
            }
        }
    }
    Neighbors { k, index, distance }
}

/// Vote or average weights of the neighbours (row-major m x k): equal, 1/d
/// or 1/d²; a row with a zero distance (an infinite weight) gives weight 1
/// to its zero-distance neighbours and 0 to the others.
fn neighbor_weights(neighbors: &Neighbors, kind: DistanceWeight) -> Vec<f64> {
    let k = neighbors.k;
    let mut w: Vec<f64> = neighbors
        .distance
        .iter()
        .map(|d| match kind {
            DistanceWeight::Equal => 1.0,
            DistanceWeight::Inverse => 1.0 / d,
            DistanceWeight::SquaredInverse => 1.0 / (d * d),
        })
        .collect();
    if kind == DistanceWeight::Equal || k == 0 {
        return w;
    }
    for (row, ds) in w.chunks_mut(k).zip(neighbors.distance.chunks(k)) {
        let exact: Vec<bool> = row
            .iter()
            .zip(ds)
            .map(|(w, d)| *d == 0.0 || !w.is_finite())
            .collect();
        if exact.iter().any(|e| *e) {
            for (v, e) in row.iter_mut().zip(&exact) {
                *v = if *e { 1.0 } else { 0.0 };
            }
        }
    }
    w
}

/// A fitted k-NN classifier (`patworks.classification.KNN`).
#[derive(Clone, Debug)]
pub struct KnnClassifier {
    pub options: KnnOptions,
    /// Sorted class labels.
    pub classes: Labels,
    /// Class index of every calibration row.
    pub codes: Vec<usize>,
    pub space: NeighborSpace,
    /// Calibration rows in the distance space.
    pub training: Mat,
    pub num_features: usize,
}

impl KnnClassifier {
    pub fn fit(x: &Mat, labels: &Labels, options: &KnnOptions) -> Result<Self> {
        options.validate()?;
        check_finite(x)?;
        let (classes, codes) = native_class_labels(labels, x.rows)?;
        let (space, training) =
            NeighborSpace::fit(x, options.scale, options.distance, options.regularization);
        Ok(Self {
            options: options.clone(),
            classes,
            codes,
            space,
            training,
            num_features: x.cols,
        })
    }

    /// The nearest calibration rows of every row of `x` (`findNeighbors`).
    pub fn find_neighbors(&self, x: &Mat) -> Result<Neighbors> {
        check_width(x, self.num_features)?;
        check_finite(x)?;
        Ok(neighbor_search(
            &self.space.apply(x),
            &self.training,
            self.options.num_neighbors,
            self.space.cosine,
        ))
    }

    /// Weighted votes (m x K) and the rank of each class's nearest
    /// neighbour (m x K, `usize::MAX` for a class without one).
    fn tally(&self, neighbors: &Neighbors) -> (Mat, Vec<usize>) {
        let (k, classes) = (neighbors.k, self.classes.len());
        let m = if k == 0 { 0 } else { neighbors.index.len() / k };
        let weights = neighbor_weights(neighbors, self.options.weight);
        let mut votes = Mat::zeros(m, classes);
        let mut first = vec![usize::MAX; m * classes];
        for i in 0..m {
            for j in 0..k {
                let c = self.codes[neighbors.index[i * k + j]];
                votes.data[i * classes + c] += weights[i * k + j];
                let slot = &mut first[i * classes + c];
                if *slot == usize::MAX {
                    *slot = j;
                }
            }
        }
        (votes, first)
    }

    /// Vote shares (m x K), `predictProba`.
    pub fn predict_proba(&self, x: &Mat) -> Result<Mat> {
        Ok(self.classify(x)?.1)
    }

    /// The class of every row (index into `classes`): the most votes, ties
    /// (within 1e-12 relative) to the class with the nearest neighbour.
    pub fn predict_indices(&self, x: &Mat) -> Result<Vec<usize>> {
        Ok(self.classify(x)?.0)
    }

    /// Labels and vote shares from one neighbour search.
    pub fn classify(&self, x: &Mat) -> Result<(Vec<usize>, Mat)> {
        let (mut votes, first) = self.tally(&self.find_neighbors(x)?);
        let c = votes.cols;
        let labels = (0..votes.rows)
            .map(|i| {
                let row = votes.row(i);
                let best = row.iter().fold(f64::NEG_INFINITY, |m, v| m.max(*v));
                let bar = best - 1e-12 * best.max(1.0);
                let mut chosen = 0;
                let mut rank = usize::MAX;
                for (k, v) in row.iter().enumerate() {
                    let r = if *v >= bar {
                        first[i * c + k]
                    } else {
                        usize::MAX
                    };
                    if r < rank {
                        rank = r;
                        chosen = k;
                    }
                }
                chosen
            })
            .collect();
        for i in 0..votes.rows {
            let row = &mut votes.data[i * c..(i + 1) * c];
            let total = row.iter().fold(0.0, |s, v| s + v);
            row.iter_mut().for_each(|v| *v /= total);
        }
        Ok((labels, votes))
    }
}

/// A fitted k-NN regressor (`patworks.regression.KNN`).
#[derive(Clone, Debug)]
pub struct KnnRegressor {
    pub options: KnnOptions,
    pub space: NeighborSpace,
    pub training: Mat,
    /// Calibration responses, n x q.
    pub y: Mat,
    pub num_features: usize,
}

impl KnnRegressor {
    /// Fit on spectra `x` and responses `y` (n x q).
    pub fn fit(x: &Mat, y: &Mat, options: &KnnOptions) -> Result<Self> {
        options.validate()?;
        check_finite(x)?;
        if y.data.is_empty() {
            return Err(Error::new(
                "patworks:estimator:MissingResponses",
                "Supply responses Y (or a SpectralData with responses).",
            ));
        }
        if !y.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Responses must be finite (no NaN or Inf).",
            ));
        }
        if y.rows != x.rows {
            return Err(Error::new(
                "patworks:regression:ResponseSize",
                "Responses must have one row per input sample.",
            ));
        }
        if x.rows < 2 {
            return Err(Error::new(
                "patworks:regression:TooFewSamples",
                "At least two calibration rows are required.",
            ));
        }
        let (space, training) =
            NeighborSpace::fit(x, options.scale, options.distance, options.regularization);
        Ok(Self {
            options: options.clone(),
            space,
            training,
            y: y.clone(),
            num_features: x.cols,
        })
    }

    pub fn find_neighbors(&self, x: &Mat) -> Result<Neighbors> {
        check_width(x, self.num_features)?;
        check_finite(x)?;
        Ok(neighbor_search(
            &self.space.apply(x),
            &self.training,
            self.options.num_neighbors,
            self.space.cosine,
        ))
    }

    /// Weighted mean response of the neighbours (m x q).
    pub fn predict(&self, x: &Mat) -> Result<Mat> {
        let neighbors = self.find_neighbors(x)?;
        let k = neighbors.k;
        let m = x.rows;
        let q = self.y.cols;
        let weights = neighbor_weights(&neighbors, self.options.weight);
        let mut out = Mat::zeros(m, q);
        for i in 0..m {
            let w = &weights[i * k..(i + 1) * k];
            let total = w.iter().fold(0.0, |s, v| s + v);
            for r in 0..q {
                let mut s = 0.0;
                for j in 0..k {
                    s += (w[j] / total) * self.y.data[neighbors.index[i * k + j] * q + r];
                }
                out.data[i * q + r] = s;
            }
        }
        Ok(out)
    }
}
