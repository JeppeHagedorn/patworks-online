//! Robust PCA by ROBPCA (Hubert, Rousseeuw and Vanden Branden 2005):
//! `patworks.decomposition.RobustPCA` with its kernel
//! `patworks.internal.robust.robpca`.
//!
//! 1. The spectra are written in coordinates of their own span, of rank r.
//! 2. With few dimensions (r at most 20 and below n/5) and `use_mcd`,
//!    reweighted FAST-MCD gives centre and scatter there. Otherwise projection
//!    pursuit: on lines through two samples, all pairs or `num_trials` random
//!    ones, every sample gets its largest distance from the middle in robust
//!    SDs; the h least outlying span a first plane of k dimensions; the
//!    samples near it (Wilson and Hilferty's 97.5 % limit of the orthogonal
//!    distances) span the final one; FAST-MCD of their scores turns it to the
//!    robust components and gives centre and variances.
//! 3. A sample is an outlier when its score distance exceeds
//!    `sqrt(chi2(confidence, k))` or its orthogonal distance the limit of
//!    these distances at the same confidence.
//!
//! `alpha = 1` trims nothing and is classical PCA.
//!
//! Where this differs from the MATLAB source in how it computes, not in what:
//! the leading directions of a plane come from an SVD of its rows (PATworks:
//! eigenvectors of their covariance), and where a cheaper proof settles a rank
//! no SVD is computed; the search then runs in the variables themselves. The
//! random subsets of a seed are not MATLAB's ([`crate::robust::mcd`]).

use super::mcd::{fast_mcd, uni_mcd};
use super::span::{
    consistent_span, largest, minus, orthogonal_distance, orthogonal_span, projection_error,
    spans_more_than, Span,
};
use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, norm, Mat};
use crate::mt19937::Mt19937;
use crate::pca::{decompose, Route as Svd};
use crate::regressors::check_features;
use crate::regressors::linalg::{frobenius, matmul, sym_eig};
use crate::sort::{order_by_f64_keys, sort_usize};
use crate::specfun::{chi2_quantile, norm_ppf};
use crate::svd::svd_econ;
use crate::variable_selection::randperm_k;

/// The level of the limit that refines the first plane, whatever
/// `confidence` is.
const REFINEMENT: f64 = 0.975;

#[derive(Clone, Debug, PartialEq)]
pub struct RobustPcaOptions {
    pub num_components: usize,
    /// Share of the samples the estimate rests on, 0.5 to 1.
    pub alpha: f64,
    /// Chi-square level of the distance limits, above 0.5 and below 1.
    pub confidence: f64,
    /// Random directions, and random starts of FAST-MCD.
    pub num_trials: usize,
    pub seed: u32,
    /// FAST-MCD directly when the data have few dimensions.
    pub use_mcd: bool,
}

impl Default for RobustPcaOptions {
    fn default() -> Self {
        RobustPcaOptions {
            num_components: 2,
            alpha: 0.75,
            confidence: 0.975,
            num_trials: 250,
            seed: 0,
            use_mcd: true,
        }
    }
}

impl RobustPcaOptions {
    pub fn validate(&self) -> Result<()> {
        let refuse = |id, text: String| Err(Error::new(id, text));
        if self.num_components < 1 || self.num_trials < 1 {
            return refuse(
                "MATLAB:validators:mustBePositive",
                "numComponents and numTrials must be 1 or more.".into(),
            );
        }
        if !(self.alpha >= 0.5 && self.alpha <= 1.0) {
            return refuse(
                "MATLAB:validators:mustBeInRange",
                format!("alpha must be from 0.5 to 1; got {}.", self.alpha),
            );
        }
        if !(self.confidence > 0.5 && self.confidence < 1.0) {
            return refuse(
                "MATLAB:validators:mustBeInRange",
                format!(
                    "confidence must be above 0.5 and below 1; got {}.",
                    self.confidence
                ),
            );
        }
        Ok(())
    }
}

/// How the estimate was found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// `alpha = 1`: nothing is trimmed.
    Classical,
    /// FAST-MCD of the data in their own span.
    Mcd,
    ProjectionPursuit,
}

impl Route {
    pub fn name(self) -> &'static str {
        match self {
            Route::Classical => "classical",
            Route::Mcd => "mcd",
            Route::ProjectionPursuit => "projection-pursuit",
        }
    }
}

/// A fitted robust PCA.
#[derive(Clone, Debug)]
pub struct RobustPca {
    pub options: RobustPcaOptions,
    /// Robust centre.
    pub mean: Vec<f64>,
    /// p x k, orthonormal; the largest entry of every column is positive.
    pub loadings: Mat,
    /// n x k scores of the calibration rows.
    pub scores: Mat,
    /// Robust variance of every component, falling.
    pub explained_variance: Vec<f64>,
    /// Numerical rank of the centred data.
    pub rank: usize,
    pub route: Route,
    /// h: the samples the search keeps.
    pub subset_size: usize,
    /// Directions of the projection pursuit whose spread was not 0.
    pub num_directions: usize,
    /// The h samples of the search, ascending.
    pub initial_subset: Vec<usize>,
    /// The samples near the first plane, which span the final one.
    pub refined_subset: Vec<bool>,
    /// The samples FAST-MCD's reweighting kept.
    pub weights: Vec<bool>,
    pub score_distance: Vec<f64>,
    pub orthogonal_distance: Vec<f64>,
    pub score_cutoff: f64,
    pub orthogonal_cutoff: f64,
    /// Which calibration rows lie within both limits.
    pub inliers: Vec<bool>,
    /// The span of the rows that define centre and plane, when it has exactly
    /// k dimensions: orthogonal distances are then distances to it.
    pub span: Option<Span>,
    /// How far the loadings are off that span (0 without one).
    pub rounding_level: f64,
    /// The rows that define centre and plane.
    pub subspace_rows: Vec<bool>,
}

/// What [`RobustPca::diagnostics`] gives of rows.
#[derive(Clone, Debug)]
pub struct RobustPcaDiagnostics {
    pub scores: Mat,
    pub reconstruction: Mat,
    /// The rows less their reconstruction.
    pub residuals: Mat,
    pub score_distance: Vec<f64>,
    pub orthogonal_distance: Vec<f64>,
    pub inliers: Vec<bool>,
}

impl RobustPca {
    pub fn fit(x: &Mat, options: &RobustPcaOptions) -> Result<RobustPca> {
        options.validate()?;
        check_features(x, x.cols)?;
        robpca(x, options, &mut Mt19937::matlab(options.seed))
    }

    pub fn num_components(&self) -> usize {
        self.loadings.cols
    }

    /// The scores `(x - mean) P`, n x k.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        check_features(x, self.mean.len())?;
        Ok(matmul(&minus(x, &self.mean), &self.loadings))
    }

    /// Spectra from scores; with fewer columns than components, from the
    /// first components.
    pub fn inverse_transform(&self, scores: &Mat) -> Result<Mat> {
        if scores.cols > self.num_components() {
            return Err(Error::new(
                "patworks:decomposition:ScoreSize",
                format!(
                    "The scores have {} columns, and the model has {} components.",
                    scores.cols,
                    self.num_components()
                ),
            ));
        }
        let mut out = Mat::zeros(scores.rows, self.mean.len());
        for i in 0..scores.rows {
            let t = scores.row(i);
            for (j, v) in out.row_mut(i).iter_mut().enumerate() {
                *v = dot(t, &self.loadings.row(j)[..t.len()]) + self.mean[j];
            }
        }
        Ok(out)
    }

    /// Score and orthogonal distances of rows, and whether each lies within
    /// both limits. On the calibration rows this is what the fit found.
    pub fn diagnostics(&self, x: &Mat) -> Result<RobustPcaDiagnostics> {
        let scores = self.transform(x)?;
        let reconstruction = self.inverse_transform(&scores)?;
        let mut residuals = x.clone();
        for i in 0..x.rows {
            for (j, r) in residuals.row_mut(i).iter_mut().enumerate() {
                *r = (*r - self.mean[j]) - dot(scores.row(i), self.loadings.row(j));
            }
        }
        let score_distance = score_distances(&scores, &self.explained_variance);
        let (orthogonal_distance, levels) = orthogonal_distance(
            x,
            &self.mean,
            &self.loadings,
            &self.loadings,
            self.span.as_ref(),
            None,
        );
        let inliers = (0..x.rows)
            .map(|i| {
                let od = orthogonal_distance[i];
                score_distance[i] <= self.score_cutoff
                    && (od <= self.orthogonal_cutoff || od <= levels[i])
            })
            .collect();
        Ok(RobustPcaDiagnostics {
            scores,
            reconstruction,
            residuals,
            score_distance,
            orthogonal_distance,
            inliers,
        })
    }
}

fn too_many(message: String) -> Error {
    Error::new("patworks:robust:TooManyComponents", message)
}

fn degenerate(message: String) -> Error {
    Error::new("patworks:robust:DegenerateSubset", message)
}

/// ROBPCA of the rows of `x` with draws from `stream` (RSIMPLS goes on with
/// the same stream). The options are taken as valid.
pub fn robpca(x: &Mat, options: &RobustPcaOptions, stream: &mut Mt19937) -> Result<RobustPca> {
    by_route(x, options, stream, false)
}

/// `exact`: always through the SVD, for the comparison of the two.
fn by_route(
    x: &Mat,
    options: &RobustPcaOptions,
    stream: &mut Mt19937,
    exact: bool,
) -> Result<RobustPca> {
    let (n, k) = (x.rows, options.num_components);
    if n < 2 {
        return Err(Error::new(
            "patworks:robust:TooFewSamples",
            format!("Robust PCA needs at least two calibration samples; got {n}."),
        ));
    }
    let trimmed = options.alpha < 1.0;
    let nothing = || {
        Error::new(
            "patworks:robust:ZeroRank",
            format!("The {n} calibration samples are all the same: there is nothing to find components in."),
        )
    };
    if one_row(x) {
        return Err(nothing());
    }
    let center0 = x.column_means();
    let Coordinates { rank, z, v } = Coordinates::of(x, &center0, options, exact);
    if rank == 0 {
        return Err(nothing());
    }
    if k > rank {
        return Err(too_many(format!(
            "numComponents {k} is more than the {rank} directions in which these {n} samples vary. Use {rank} or fewer."
        )));
    }
    if trimmed && k > n / 2 {
        return Err(too_many(format!(
            "With alpha below 1 there can be half as many components as samples: numComponents {k} for {n} samples. Use {} or fewer.",
            n / 2
        )));
    }

    let all = vec![true; n];
    let mut route = Route::Classical;
    let mut h = n;
    let mut num_directions = 0;
    let mut initial_subset: Vec<usize> = (0..n).collect();
    let mut refined_subset = all.clone();
    let mut weights = all.clone();
    let mut subspace_rows = all;
    let (mut loadings, explained_variance, mut mean);
    if !trimmed {
        let leading = decompose(&minus(x, &center0), k, Svd::Auto);
        loadings = leading.v;
        let variance = leading.s.iter().map(|s| s * s / (n - 1) as f64);
        explained_variance = variance.collect::<Vec<_>>();
        mean = center0;
    } else {
        h = n.min(((options.alpha * n as f64).floor() as usize).max((n + k + 1) / 2));
        if options.use_mcd && rank <= 20 && (rank as f64) < n as f64 / 5.0 {
            route = Route::Mcd;
            h = n.min(h.max((n + rank + 1) / 2));
            let mcd = fast_mcd(&z, h, options.num_trials, stream)?;
            let (w, values) = sorted_eigen(&mcd.covariance);
            loadings = back(&v, w.select_columns(0, k));
            explained_variance = values[..k].to_vec();
            mean = shifted(&center0, &v, mcd.center.clone());
            // The rows the estimate was computed from: those the reweighting
            // kept, or the best subset where the raw estimate stayed.
            subspace_rows = if mcd.center == mcd.raw_center {
                mask(n, &mcd.subset)
            } else {
                mcd.weights.clone()
            };
            initial_subset = mcd.subset;
            weights = mcd.weights;
        } else {
            route = Route::ProjectionPursuit;
            // Z carries the rounding of the spectra and of their mean.
            let middle = largest(&center0);
            let magnitude: Vec<f64> = (0..n).map(|i| largest(x.row(i)).max(middle)).collect();
            let (outlying, used) = outlyingness(&z, h, options.num_trials, stream)?;
            num_directions = used;
            initial_subset = order_by_f64_keys(&outlying);
            initial_subset.truncate(h);
            sort_usize(&mut initial_subset);
            if k < rank {
                refined_subset = orthogonal_refinement(&z, &initial_subset, k, h, &magnitude);
            }
            let refined = z.select_rows(&rows_of(&refined_subset));
            let refined_center = refined.column_means();
            let vectors = decompose(&minus(&refined, &refined_center), k, Svd::Auto).v;
            let scores = matmul(&minus(&z, &refined_center), &vectors);
            let mcd = fast_mcd(&scores, h, options.num_trials, stream)?;
            let (w, values) = sorted_eigen(&mcd.covariance);
            loadings = back(&v, matmul(&vectors, &w));
            explained_variance = values;
            let middle = plus(&refined_center, &vectors, &mcd.center);
            mean = shifted(&center0, &v, middle);
            weights = mcd.weights;
            // With rows of too low a rank the scatter of the weighted rows
            // fills the other directions. (Such a fit is refused below.)
            subspace_rows = refined_subset.clone();
            let of_refined: Vec<f64> = (0..n)
                .filter(|&i| refined_subset[i])
                .map(|i| magnitude[i])
                .collect();
            if orthogonal_span(&refined, k, &of_refined).1 < k {
                for (row, w) in subspace_rows.iter_mut().zip(&weights) {
                    *row |= w;
                }
            }
        }
    }
    let (first, last) = (explained_variance[0], explained_variance[k - 1]);
    if explained_variance.iter().any(|v| !v.is_finite())
        || last <= k as f64 * spacing(first)
        || last <= 0.0
    {
        return Err(degenerate(format!(
            "The samples that agree with one another do not vary in {k} directions, so the last component has no variance. Use fewer components."
        )));
    }
    positive_largest(&mut loadings);

    let of_rows =
        |rows: &[usize]| -> Vec<f64> { rows.iter().map(|&i| largest(x.row(i))).collect() };
    let defining = rows_of(&subspace_rows);
    let span = orthogonal_span(&x.select_rows(&defining), k, &of_rows(&defining)).0;
    let whole = largest(&x.data).max(largest(&mean));
    let span = consistent_span(span, &loadings, &mean, whole, None);
    let mut rounding_level = 0.0;
    if let Some(span) = &span {
        // The centre goes onto the span: a change at rounding level, which
        // takes out what a mean over gross outliers left in it.
        mean = span.nearest(&mean);
        rounding_level = projection_error(&span.basis, &loadings, &loadings);
    }

    let scores = matmul(&minus(x, &mean), &loadings);
    let score_distance = score_distances(&scores, &explained_variance);
    let (orthogonal_distance, levels) =
        orthogonal_distance(x, &mean, &loadings, &loadings, span.as_ref(), None);
    let counted: Vec<f64> = orthogonal_distance
        .iter()
        .zip(&levels)
        .map(|(od, level)| if od <= level { 0.0 } else { *od })
        .collect();
    let score_cutoff = chi2_quantile(options.confidence, k as f64).sqrt();
    let orthogonal_cutoff = orthogonal_cutoff(&counted, h, options.confidence);
    let inliers = (0..n)
        .map(|i| score_distance[i] <= score_cutoff && counted[i] <= orthogonal_cutoff)
        .collect();
    Ok(RobustPca {
        options: options.clone(),
        mean,
        loadings,
        scores,
        explained_variance,
        rank,
        route,
        subset_size: h,
        num_directions,
        initial_subset,
        refined_subset,
        weights,
        score_distance,
        orthogonal_distance,
        score_cutoff,
        orthogonal_cutoff,
        inliers,
        span,
        rounding_level,
        subspace_rows,
    })
}

/// Limit of orthogonal distances at a normal probability: their power 2/3 is
/// about normal (Wilson and Hilferty), with middle and spread from the exact
/// MCD on `h` of them.
pub fn orthogonal_cutoff(distances: &[f64], h: usize, probability: f64) -> f64 {
    let powers: Vec<f64> = distances.iter().map(|d| d.powf(2.0 / 3.0)).collect();
    let mcd = uni_mcd(&powers, h);
    (mcd.location + mcd.scale * norm_ppf(probability))
        .max(0.0)
        .powf(1.5)
}

/// Data written in coordinates of their own span: `x = center + z v'`.
struct Coordinates {
    rank: usize,
    /// n x rank, or n x p without `v`.
    z: Mat,
    /// p x rank, orthonormal; `None` for the variables themselves. Nothing
    /// depends on which it is: distances and directions between rows are the
    /// same in both.
    v: Option<Mat>,
}

/// Fewest samples and variables for a rank without an SVD.
const LARGE: usize = 64;

/// Whether every row is the first one. (Their mean is rounded, so what is left
/// after centring need not be 0.)
fn one_row(x: &Mat) -> bool {
    (1..x.rows).all(|i| x.row(i) == x.row(0))
}

/// The numerical rank of the rows about their mean (`centeredRank`).
pub(super) fn centered_rank(x: &Mat) -> usize {
    if one_row(x) {
        return 0;
    }
    let centered = minus(x, &x.column_means());
    if x.rows.min(x.cols) > LARGE {
        if let Some(rank) = certain_rank(&centered) {
            return rank;
        }
    }
    let s = svd_econ(&centered).s;
    let largest = s.first().copied().unwrap_or(0.0);
    let least = x.rows.max(x.cols) as f64 * spacing(largest);
    if largest > 0.0 {
        s.iter().filter(|s| **s > least).count()
    } else {
        0
    }
}

impl Coordinates {
    fn of(x: &Mat, center: &[f64], options: &RobustPcaOptions, exact: bool) -> Coordinates {
        let (n, p) = (x.rows, x.cols);
        let k = options.num_components;
        let centered = minus(x, center);
        // The level of the rounding of the entries, by variable.
        let levels = || -> Vec<f64> {
            let mut size = vec![0.0f64; p];
            for row in x.data.chunks_exact(p) {
                for (m, v) in size.iter_mut().zip(row) {
                    *m = m.max(v.abs());
                }
            }
            let root = (n as f64).sqrt();
            size.iter().map(|m| 8.0 * root * spacing(*m)).collect()
        };
        let reducible =
            options.alpha < 1.0 && options.use_mcd && k <= 20 && (k as f64) < n as f64 / 5.0;
        // The search does as well in the variables themselves, where a rank is
        // all it needs. The SVD of a large matrix takes seconds, the proof of
        // a rank a fraction.
        if !exact && n.min(p) > LARGE {
            if let Some(rank) = certain_rank(&centered).filter(|rank| *rank > 20) {
                if !reducible || k >= rank || spans_more_than(&centered, k, norm(&levels())) {
                    return Coordinates {
                        rank,
                        z: centered,
                        v: None,
                    };
                }
            }
        }
        let svd = svd_econ(&centered);
        let largest_s = svd.s.first().copied().unwrap_or(0.0);
        let least = n.max(p) as f64 * spacing(largest_s);
        let mut rank = if largest_s > 0.0 {
            svd.s.iter().filter(|s| **s > least).count()
        } else {
            0
        };
        // A constant under the spectra makes the rounding of their entries
        // larger than that of their spread, and rounding would count as
        // dimensions, which FAST-MCD gives the weight of real ones. So the
        // rank is k when what lies beyond k components is at most the
        // rounding of the entries, in every variable by itself: a weak band
        // in a variable of small entries is kept.
        if reducible && rank > k {
            let levels = levels();
            let bound = norm(&levels);
            let beyond = |j: usize| {
                let tail = svd.v.row(j)[k..].iter().zip(&svd.s[k..]);
                tail.map(|(v, s)| (v * s) * (v * s)).sum::<f64>().sqrt()
            };
            if svd.s[k - 1] > bound
                && svd.s[k] <= bound
                && levels
                    .iter()
                    .enumerate()
                    .all(|(j, l)| beyond(j) <= l.max(least))
            {
                rank = k;
            }
        }
        let mut z = svd.u.select_columns(0, rank);
        let mut v = svd.v.select_columns(0, rank);
        // Signs from the samples, so that they do not turn with the variables.
        for c in 0..rank {
            let turn = sign_of_largest((0..n).map(|i| z.get(i, c)));
            (0..n).for_each(|i| z.data[i * rank + c] *= turn * svd.s[c]);
            (0..p).for_each(|j| v.data[j * rank + c] *= turn);
        }
        Coordinates {
            rank,
            z,
            v: Some(v),
        }
    }
}

/// The numerical rank of centred data where a pivoted QR proves it: what is
/// left after so many steps is below the level under which a singular value is
/// rounding (so the later ones are), and the inverse of the triangle shows
/// that the last one before is well above it.
fn certain_rank(centered: &Mat) -> Option<usize> {
    let (n, p) = (centered.rows, centered.cols);
    // Lines of memory, as many as the smaller dimension.
    let mut lines: Vec<Vec<f64>> = if n <= p {
        (0..n).map(|i| centered.row(i).to_vec()).collect()
    } else {
        (0..p).map(|j| centered.column(j)).collect()
    };
    let level = |s1: f64| n.max(p) as f64 * spacing(s1);
    // One power step from the longest line: close to the largest singular
    // value, and never above it.
    let square = |line: &[f64]| dot(line, line);
    let mut left: Vec<f64> = lines.iter().map(|line| square(line)).collect();
    let longest = &lines[place_of_largest(&left)];
    let along: Vec<f64> = lines.iter().map(|line| dot(line, longest)).collect();
    let mut image = vec![0.0; longest.len()];
    for (line, a) in lines.iter().zip(&along) {
        image.iter_mut().zip(line).for_each(|(v, l)| *v += a * l);
    }
    let least = level(norm(&image) / norm(&along));
    if !(least > 0.0) {
        return None;
    }
    // Householder steps, each on the longest line that is left; R by rows.
    let mut exact = left.clone();
    let mut r: Vec<Vec<f64>> = Vec::with_capacity(lines.len());
    let mut rank = lines.len();
    for j in 0..lines.len() {
        // (Lengths are brought up to date by subtraction, and measured again
        // when they have lost their digits, or when they could end it.)
        for c in j..lines.len() {
            if left[c] <= 1e-6 * exact[c] || left[c] <= least * least {
                left[c] = square(&lines[c][j..]);
                exact[c] = left[c];
            }
        }
        if left[j..].iter().sum::<f64>().sqrt() <= least {
            rank = j;
            break;
        }
        let pivot = j + place_of_largest(&left[j..]);
        lines.swap(j, pivot);
        left.swap(j, pivot);
        exact.swap(j, pivot);
        r.iter_mut().for_each(|row| row.swap(j, pivot));
        let (done, rest) = lines.split_at_mut(j + 1);
        let v = &mut done[j][j..];
        let length = norm(v);
        let alpha = if v[0] > 0.0 { -length } else { length };
        v[0] -= alpha;
        let beta = 2.0 / dot(v, v);
        let mut row = vec![0.0; left.len()];
        row[j] = alpha;
        for (c, line) in rest.iter_mut().enumerate() {
            let tail = &mut line[j..];
            let projection = beta * dot(v, tail);
            tail.iter_mut()
                .zip(v.iter())
                .for_each(|(t, v)| *t -= projection * v);
            let c = j + 1 + c;
            row[c] = tail[0];
            left[c] -= tail[0] * tail[0];
        }
        r.push(row);
    }
    // The smallest singular value of the triangle is at least 1 / ||inverse||:
    // the inverse of its transpose, row by row.
    let mut inverse = Mat::zeros(rank, rank);
    let mut sum = 0.0;
    for i in 0..rank {
        let (done, rest) = inverse.data.split_at_mut(i * rank);
        let row = &mut rest[..=i];
        for (above, r) in done.chunks_exact(rank).zip(&r) {
            row.iter_mut().zip(above).for_each(|(v, a)| *v -= r[i] * a);
        }
        row[i] = 1.0;
        row.iter_mut().for_each(|v| *v /= r[i][i]);
        sum += dot(row, row);
    }
    (1.0 / sum.sqrt() > 16.0 * level(frobenius(centered))).then_some(rank)
}

fn place_of_largest(values: &[f64]) -> usize {
    let mut place = 0;
    for (i, v) in values.iter().enumerate() {
        if *v > values[place] {
            place = i;
        }
    }
    place
}

/// Directions in the coordinates, as directions of the variables.
fn back(v: &Option<Mat>, directions: Mat) -> Mat {
    match v {
        Some(v) => matmul(v, &directions),
        None => directions,
    }
}

/// `center + v t`.
fn shifted(center: &[f64], v: &Option<Mat>, t: Vec<f64>) -> Vec<f64> {
    match v {
        Some(v) => plus(center, v, &t),
        None => center.iter().zip(&t).map(|(c, t)| c + t).collect(),
    }
}

/// Stahel and Donoho's outlyingness on lines through two samples: (largest
/// distance of every row from the middle of its projections, in robust SDs;
/// lines used).
fn outlyingness(
    z: &Mat,
    h: usize,
    num_trials: usize,
    stream: &mut Mt19937,
) -> Result<(Vec<f64>, usize)> {
    let n = z.rows;
    let pairs: Vec<(usize, usize)> = if n * (n - 1) / 2 <= num_trials {
        (0..n)
            .flat_map(|first| (first + 1..n).map(move |second| (first, second)))
            .collect()
    } else {
        (0..num_trials)
            .map(|_| {
                let pair = randperm_k(stream, n, 2);
                (pair[0], pair[1])
            })
            .collect()
    };
    let line = |(a, b): (usize, usize)| -> Vec<f64> {
        z.row(a).iter().zip(z.row(b)).map(|(u, v)| u - v).collect()
    };
    let lengths: Vec<f64> = pairs.iter().map(|&pair| norm(&line(pair))).collect();
    let shortest = 64.0 * spacing(lengths.iter().copied().fold(0.0, f64::max));
    let mut outlying = vec![0.0f64; n];
    let mut used = 0;
    for (&pair, &length) in pairs.iter().zip(&lengths) {
        if !(length > shortest) {
            continue;
        }
        let mut direction = line(pair);
        direction.iter_mut().for_each(|v| *v /= length);
        let values: Vec<f64> = (0..n).map(|i| dot(z.row(i), &direction)).collect();
        let middle = uni_mcd(&values, h);
        if middle.scale <= 64.0 * spacing(largest(&values)) {
            continue;
        }
        for (o, v) in outlying.iter_mut().zip(&values) {
            *o = o.max((v - middle.location).abs() / middle.scale);
        }
        used += 1;
    }
    if used == 0 {
        return Err(degenerate(format!(
            "At least {h} of the {n} samples lie at one place in every direction that was tried, so none has a robust spread. Use a larger alpha, or leave out repeated samples."
        )));
    }
    Ok((outlying, used))
}

/// The rows of `z` near the k-dimensional plane of the rows `initial`
/// (`orthogonalRefinement`): their orthogonal distance is at most the 97.5 %
/// limit of all of them. `initial` itself when k rows or fewer are.
pub fn orthogonal_refinement(
    z: &Mat,
    initial: &[usize],
    k: usize,
    h: usize,
    magnitude: &[f64],
) -> Vec<bool> {
    let subset = z.select_rows(initial);
    let sizes: Vec<f64> = initial.iter().map(|&i| magnitude[i]).collect();
    let (span, _) = orthogonal_span(&subset, k, &sizes);
    let (center, vectors) = match &span {
        Some(span) => (span.center.clone(), span.basis.clone()),
        None => {
            let center = subset.column_means();
            let vectors = decompose(&minus(&subset, &center), k, Svd::Auto).v;
            (center, vectors)
        }
    };
    let (mut distances, levels) = orthogonal_distance(
        z,
        &center,
        &vectors,
        &vectors,
        span.as_ref(),
        Some(magnitude),
    );
    for (od, level) in distances.iter_mut().zip(&levels) {
        if *od <= *level {
            *od = 0.0;
        }
    }
    let limit = orthogonal_cutoff(&distances, h, REFINEMENT);
    let near: Vec<bool> = distances.iter().map(|od| *od <= limit).collect();
    if near.iter().filter(|n| **n).count() <= k {
        return mask(z.rows, initial);
    }
    near
}

/// `sqrt(sum(t^2 / variance))` of every row of scores.
fn score_distances(scores: &Mat, variance: &[f64]) -> Vec<f64> {
    (0..scores.rows)
        .map(|i| {
            let row = scores.row(i).iter().zip(variance);
            row.map(|(t, v)| t * t / v).sum::<f64>().sqrt()
        })
        .collect()
}

/// Eigenvectors (columns) and eigenvalues of a covariance, falling; rounding
/// below 0 is 0.
fn sorted_eigen(covariance: &Mat) -> (Mat, Vec<f64>) {
    let (values, vectors) = sym_eig(covariance);
    let falling: Vec<f64> = values.iter().map(|v| -v).collect();
    let order = order_by_f64_keys(&falling);
    let columns: Vec<Vec<f64>> = order.iter().map(|&j| vectors.column(j)).collect();
    let values = order.iter().map(|&j| values[j].max(0.0)).collect();
    (Mat::from_columns(vectors.rows, &columns), values)
}

/// `center + basis t`.
fn plus(center: &[f64], basis: &Mat, t: &[f64]) -> Vec<f64> {
    (0..center.len())
        .map(|j| center[j] + dot(basis.row(j), t))
        .collect()
}

fn mask(n: usize, rows: &[usize]) -> Vec<bool> {
    let mut out = vec![false; n];
    rows.iter().for_each(|&i| out[i] = true);
    out
}

/// The places of the rows that are in.
pub(super) fn rows_of(mask: &[bool]) -> Vec<usize> {
    (0..mask.len()).filter(|&i| mask[i]).collect()
}

/// 1 or -1: the sign of the first value of largest magnitude.
pub(super) fn sign_of_largest(values: impl Iterator<Item = f64>) -> f64 {
    let mut found = 0.0f64;
    for v in values {
        if v.abs() > found.abs() {
            found = v;
        }
    }
    if found < 0.0 {
        -1.0
    } else {
        1.0
    }
}

/// Turn every column so that its entry of largest magnitude is positive.
fn positive_largest(loadings: &mut Mat) {
    for c in 0..loadings.cols {
        let turn = sign_of_largest((0..loadings.rows).map(|j| loadings.get(j, c)));
        let cols = loadings.cols;
        (0..loadings.rows).for_each(|j| loadings.data[j * cols + c] *= turn);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 80 smooth spectra with noise; the last ten have a band of their own.
    fn spectra(p: usize, seed: u32) -> Mat {
        let mut stream = Mt19937::matlab(seed);
        let mut x = Mat::zeros(80, p);
        for i in 0..80 {
            let (a, b, c) = (stream.rand(), stream.rand(), stream.rand());
            for (j, v) in x.row_mut(i).iter_mut().enumerate() {
                let t = j as f64 / p as f64;
                let band = if i >= 70 {
                    (-((t - 0.3) * 20.0).powi(2)).exp()
                } else {
                    0.0
                };
                let signal = a * (3.0 * t).sin() + b * (5.0 * t).cos() + c * t * t + band;
                *v = 2.0 + signal + 1e-3 * (stream.rand() - 0.5);
            }
        }
        x
    }

    /// The proof of the rank and the search in the variables against the SVD.
    #[test]
    fn with_and_without_the_svd_is_one_answer() {
        for (p, alpha, k, repeated) in [
            (300, 0.75, 3, 0),
            (300, 0.75, 3, 6),
            (300, 1.0, 3, 0),
            (70, 0.75, 2, 0),
            (81, 0.5, 3, 0),
            (90, 1.0, 1, 2),
        ] {
            let mut x = spectra(p, 4);
            for i in 0..repeated {
                let row = x.row(i).to_vec();
                x.row_mut(20 + i).copy_from_slice(&row);
            }
            let options = RobustPcaOptions {
                num_components: k,
                alpha,
                ..RobustPcaOptions::default()
            };
            let fit = |exact| by_route(&x, &options, &mut Mt19937::matlab(3), exact).unwrap();
            let (quick, slow) = (fit(false), fit(true));
            assert!(Coordinates::of(&x, &x.column_means(), &options, false)
                .v
                .is_none());
            assert_eq!(quick.rank, slow.rank);
            assert_eq!(quick.rank, p.min(79 - repeated));
            assert_eq!(quick.route, slow.route);
            assert_eq!(quick.initial_subset, slow.initial_subset);
            assert_eq!(quick.refined_subset, slow.refined_subset);
            assert_eq!(quick.weights, slow.weights);
            assert_eq!(quick.inliers, slow.inliers);
            if k == 3 && alpha < 1.0 {
                assert!(!quick.inliers[70..].iter().any(|i| *i));
            }
            let off = |a: &[f64], b: &[f64]| {
                a.iter()
                    .zip(b)
                    .fold(0.0f64, |m, (a, b)| m.max((a - b).abs()))
            };
            assert!(off(&quick.loadings.data, &slow.loadings.data) < 1e-11);
            assert!(off(&quick.mean, &slow.mean) < 1e-12);
            assert!(off(&quick.score_distance, &slow.score_distance) < 1e-10);
            assert!(off(&quick.orthogonal_distance, &slow.orthogonal_distance) < 1e-12);
        }
    }

    /// Repeated rows and variables, proved too, and a rank that rounding
    /// blurs, which the SVD decides.
    #[test]
    fn ranks_below_the_largest() {
        let x = spectra(300, 5);
        let options = RobustPcaOptions::default();
        // Two equal rows, and a variable that repeats another.
        let mut rows: Vec<usize> = (0..80).collect();
        rows[40] = 3;
        let twice = x.select_rows(&rows);
        assert_eq!(
            certain_rank(&minus(&twice, &twice.column_means())),
            Some(78)
        );
        assert_eq!(
            robpca(&twice, &options, &mut Mt19937::matlab(1))
                .unwrap()
                .rank,
            78
        );
        let mut narrow = spectra(70, 5);
        (0..80).for_each(|i| narrow.data[i * 70 + 9] = narrow.data[i * 70 + 30]);
        assert_eq!(
            certain_rank(&minus(&narrow, &narrow.column_means())),
            Some(69)
        );
        assert_eq!(certain_rank(&Mat::zeros(80, 90)), None);
        // Two dimensions on an offset: rounding fills the rest.
        let mut plane = Mat::zeros(80, 300);
        for i in 0..80 {
            for (j, v) in plane.row_mut(i).iter_mut().enumerate() {
                let t = j as f64 / 300.0;
                *v = 10.0 + 0.01 * (x.get(i, 7) * t + x.get(i, 200) * (1.0 - t));
            }
        }
        assert_eq!(certain_rank(&minus(&plane, &plane.column_means())), None);
        let model = robpca(&plane, &options, &mut Mt19937::matlab(1)).unwrap();
        assert_eq!((model.rank, model.route), (2, Route::Mcd));
        assert_eq!(model.orthogonal_cutoff, 0.0);
    }
}
