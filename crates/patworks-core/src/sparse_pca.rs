//! PCA with sparse loadings. Port of `patworks.decomposition.SparsePCA` with
//! its internal `sparsePCACore` and `sparseLoading`: every loading has unit
//! length and at most a given sum of absolute values.
//!
//! "deflation" is the rank-one sparse principal component of the penalised
//! matrix decomposition (Witten, Tibshirani and Hastie 2009), one component
//! after the other; "als" fits all of them together by alternating least
//! squares, with the same bounded update of each loading, so it is a
//! heuristic. The scores a caller sees are the least-squares scores of the
//! fitted loadings.
//!
//! Without a bound that binds, the loadings are those of PCA. Where the
//! loadings must not be negative, the search starts from the positive part of
//! PCA's loadings, whose sign means nothing: here it is PCA's own (the
//! largest loading is positive), where PATworks takes the sign LAPACK gives.

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::lstsq::Qr;
use crate::matrix::{dot, norm, Mat};
use crate::missing::pinv;
use crate::regressors::linalg::{a_v, at_v, frobenius, matmul, mul_bt, standardize};
use crate::rotation::LatentProjection;
use crate::svd::{svd_econ, svd_partial};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SparseAlgorithm {
    #[default]
    Deflation,
    Als,
}

impl SparseAlgorithm {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "deflation" | "defl" => Ok(Self::Deflation),
            "als" | "asls" => Ok(Self::Als),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Algorithm must be \"deflation\" or \"als\"; got \"{name}\"."),
            )),
        }
    }
}

#[derive(Clone, Debug)]
pub struct SparsePcaOptions {
    pub num_components: usize,
    /// Largest sum of absolute loadings, for all components or for each;
    /// empty: `max(1, sqrt(p) / 2)`.
    pub l1_bound: Vec<f64>,
    pub algorithm: SparseAlgorithm,
    pub nonnegative: bool,
    pub orthogonal_scores: bool,
    pub center: bool,
    pub scale: bool,
    /// p x k start in place of PCA's loadings.
    pub initial_loadings: Option<Mat>,
    pub tolerance: f64,
    pub max_iterations: usize,
}

impl Default for SparsePcaOptions {
    fn default() -> Self {
        Self {
            num_components: 2,
            l1_bound: Vec::new(),
            algorithm: SparseAlgorithm::Deflation,
            nonnegative: false,
            orthogonal_scores: false,
            center: true,
            scale: false,
            initial_loadings: None,
            tolerance: 1e-8,
            max_iterations: 1000,
        }
    }
}

/// A fitted sparse PCA.
#[derive(Clone, Debug)]
pub struct SparsePca {
    /// The loadings, the least-squares scores and their metric.
    pub latent: LatentProjection,
    /// n x k scores as the search left them.
    pub algorithm_scores: Mat,
    /// What each component adds to the variance the earlier ones explain.
    pub explained_variance_ratio: Vec<f64>,
    /// Of each component ("deflation"), or of all together ("als"; one 0
    /// where no search was needed).
    pub iterations: Vec<usize>,
    pub converged: bool,
    pub reason: &'static str,
    /// Residual sum of squares after each component or sweep.
    pub objective_history: Vec<f64>,
    pub nonzero_loadings: Vec<usize>,
    pub l1_bound: Vec<f64>,
}

fn rank_error(message: &str) -> Error {
    Error::new("patworks:decomposition:SparseRank", message)
}

/// The position of the first largest value.
fn first_largest(values: &[f64]) -> usize {
    let mut best = 0;
    for (i, v) in values.iter().enumerate() {
        if *v > values[best] {
            best = i;
        }
    }
    best
}

fn unit_vector(p: usize, at: usize) -> Vec<f64> {
    let mut out = vec![0.0; p];
    out[at] = 1.0;
    out
}

/// The u of unit length with `sum |u| <= bound` (and `u >= 0`) for which
/// `direction' u` is largest: the soft-thresholded direction at the level
/// that meets the bound, found by bisection.
pub fn sparse_loading(direction: &[f64], bound: f64, nonnegative: bool) -> Vec<f64> {
    let p = direction.len();
    let mut values: Vec<f64> = if nonnegative {
        direction.iter().map(|v| v.max(0.0)).collect()
    } else {
        direction.iter().map(|v| v.abs()).collect()
    };
    let top = first_largest(&values);
    let largest = values[top];
    if largest <= 0.0 {
        // Nothing to go by; of nonnegative vectors the least bad one.
        return unit_vector(
            p,
            if nonnegative {
                first_largest(direction)
            } else {
                0
            },
        );
    }
    let sign = |i: usize| {
        if !nonnegative && direction[i] < 0.0 {
            -1.0
        } else {
            1.0
        }
    };
    values.iter_mut().for_each(|v| *v /= largest);
    let length = norm(&values);
    if values.iter().map(|v| v / length).sum::<f64>() <= bound {
        return (0..p).map(|i| values[i] / length * sign(i)).collect();
    }
    let tied: Vec<usize> = (0..p).filter(|i| values[*i] == 1.0).collect();
    let mut out = vec![0.0; p];
    if bound < (tied.len() as f64).sqrt() {
        // No threshold separates equal values: N - 1 equal entries and one
        // other, with sum `bound` and unit length.
        let number = tied.len().min((bound * bound).ceil() as usize);
        if number <= 1 {
            out[tied[0]] = sign(tied[0]);
        } else {
            let n = number as f64;
            let delta = ((n - bound * bound) / (n - 1.0)).max(0.0).sqrt();
            let first = (bound + delta) / n;
            for i in &tied[..number - 1] {
                out[*i] = first * sign(*i);
            }
            let last = tied[number - 1];
            out[last] = (bound - (n - 1.0) * first) * sign(last);
        }
        return out;
    }
    let (mut lower, mut upper) = (0.0f64, 1.0f64);
    let mut best = unit_vector(p, top);
    for _ in 0..70 {
        let middle = (lower + upper) / 2.0;
        let cut: Vec<f64> = values.iter().map(|v| (v - middle).max(0.0)).collect();
        let length = norm(&cut);
        if length == 0.0 {
            upper = middle;
            continue;
        }
        if cut.iter().map(|v| v / length).sum::<f64>() > bound {
            lower = middle;
        } else {
            upper = middle;
            best = cut.iter().map(|v| v / length).collect();
        }
        if upper - lower <= 8.0 * spacing(upper.max(f64::MIN_POSITIVE)) {
            break;
        }
    }
    (0..p).map(|i| best[i] * sign(i)).collect()
}

/// What a search leaves: loadings by column, its scores by column.
struct Found {
    loadings: Vec<Vec<f64>>,
    scores: Vec<Vec<f64>>,
    iterations: Vec<usize>,
    converged: bool,
    reason: &'static str,
    history: Vec<f64>,
}

fn sum_of_squares(m: &Mat) -> f64 {
    dot(&m.data, &m.data)
}

/// `m <- m + factor * a b'`.
fn add_outer(m: &mut Mat, factor: f64, a: &[f64], b: &[f64]) {
    for (i, v) in a.iter().enumerate() {
        let weight = factor * v;
        for (x, w) in m.row_mut(i).iter_mut().zip(b) {
            *x += weight * w;
        }
    }
}

/// t without its part in the span of the orthonormal `basis`.
fn project_out(mut t: Vec<f64>, basis: &[Vec<f64>]) -> Vec<f64> {
    let along: Vec<f64> = basis.iter().map(|q| dot(q, &t)).collect();
    for (q, c) in basis.iter().zip(&along) {
        t.iter_mut().zip(q).for_each(|(v, w)| *v -= c * w);
    }
    t
}

/// MATLAB's `orth`.
fn orthonormal_basis(columns: &[Vec<f64>]) -> Vec<Vec<f64>> {
    let m = Mat::from_columns(columns[0].len(), columns);
    let svd = svd_econ(&m);
    let cut = m.rows.max(m.cols) as f64 * spacing(svd.s[0]);
    (0..svd.s.len())
        .filter(|j| svd.s[*j] > cut)
        .map(|j| svd.u.column(j))
        .collect()
}

fn apart(a: &[f64], b: &[f64], sign: f64) -> f64 {
    let difference: Vec<f64> = a.iter().zip(b).map(|(x, y)| x - sign * y).collect();
    norm(&difference)
}

fn fit_deflation(
    x: &Mat,
    start: Vec<Vec<f64>>,
    bounds: &[f64],
    o: &SparsePcaOptions,
) -> Result<Found> {
    let none = || rank_error("No further stable sparse component is available; take fewer.");
    let mut residual = x.clone();
    let mut out = Found {
        loadings: Vec::new(),
        scores: Vec::new(),
        iterations: Vec::new(),
        converged: true,
        reason: "component-tolerance",
        history: vec![sum_of_squares(x)],
    };
    for (mut v, bound) in start.into_iter().zip(bounds) {
        let basis = if o.orthogonal_scores && !out.scores.is_empty() {
            orthonormal_basis(&out.scores)
        } else {
            Vec::new()
        };
        let mut converged = false;
        let mut iteration = 0;
        while iteration < o.max_iterations && !converged {
            iteration += 1;
            let mut t = project_out(a_v(&residual, &v), &basis);
            if norm(&t) <= spacing(frobenius(&residual)) {
                // v says nothing of the residual: from the variable with the
                // most left instead.
                let mut left = vec![0.0; x.cols];
                for i in 0..residual.rows {
                    left.iter_mut()
                        .zip(residual.row(i))
                        .for_each(|(s, r)| *s += r * r);
                }
                v = unit_vector(x.cols, first_largest(&left));
                t = project_out(a_v(&residual, &v), &basis);
            }
            let length = norm(&t);
            if length == 0.0 {
                return Err(none());
            }
            t.iter_mut().for_each(|w| *w /= length);
            let mut direction = at_v(&residual, &t);
            if o.nonnegative {
                // t and -t fit equally well: the one with more of it positive.
                let part = |sign: f64| {
                    let side: Vec<f64> = direction.iter().map(|d| (sign * d).max(0.0)).collect();
                    norm(&side)
                };
                if part(-1.0) > part(1.0) {
                    direction.iter_mut().for_each(|d| *d = -*d);
                }
            }
            let next = sparse_loading(&direction, *bound, o.nonnegative);
            let mut difference = apart(&next, &v, 1.0);
            if !o.nonnegative {
                difference = difference.min(apart(&next, &v, -1.0));
            }
            v = next;
            converged = difference <= o.tolerance;
        }
        let along = a_v(&residual, &v);
        let mut t = project_out(along.clone(), &basis);
        let length = norm(&t);
        if length == 0.0 {
            return Err(none());
        }
        t.iter_mut().for_each(|w| *w /= length);
        let size = dot(&t, &along);
        t.iter_mut().for_each(|w| *w *= size);
        add_outer(&mut residual, -1.0, &t, &v);
        out.history.push(sum_of_squares(&residual));
        out.scores.push(t);
        out.loadings.push(v);
        out.iterations.push(iteration);
        out.converged &= converged;
    }
    if !out.converged {
        out.reason = "iteration-limit";
    }
    Ok(out)
}

/// Least-squares scores of fixed loadings; with `orthogonal` an orthonormal
/// basis of their span, each column at its own least-squares length.
fn scores_of(x: &Mat, loadings: &[Vec<f64>], orthogonal: bool) -> Vec<Vec<f64>> {
    let v = Mat::from_columns(x.cols, loadings);
    let t = mul_bt(x, &pinv(&v));
    let columns: Vec<Vec<f64>> = (0..t.cols).map(|j| t.column(j)).collect();
    if !orthogonal {
        return columns;
    }
    let mut q = Qr::new(&columns).q_columns();
    for (column, loading) in q.iter_mut().zip(loadings) {
        let size = dot(column, &a_v(x, loading));
        column.iter_mut().for_each(|w| *w *= size);
    }
    q
}

fn residual_of(x: &Mat, scores: &[Vec<f64>], loadings: &[Vec<f64>]) -> Mat {
    let mut out = x.clone();
    for (t, v) in scores.iter().zip(loadings) {
        add_outer(&mut out, -1.0, t, v);
    }
    out
}

fn fit_als(x: &Mat, start: Vec<Vec<f64>>, bounds: &[f64], o: &SparsePcaOptions) -> Found {
    let mut loadings = start;
    let mut scores = scores_of(x, &loadings, o.orthogonal_scores);
    let mut residual = residual_of(x, &scores, &loadings);
    let mut value = sum_of_squares(&residual);
    let mut out = Found {
        loadings: Vec::new(),
        scores: Vec::new(),
        iterations: vec![0],
        converged: false,
        reason: "iteration-limit",
        history: vec![value],
    };
    for _ in 0..o.max_iterations {
        out.iterations[0] += 1;
        let previous = loadings.clone();
        for (j, t) in scores.iter().enumerate() {
            let square = dot(t, t);
            let mut direction = at_v(&residual, t);
            direction
                .iter_mut()
                .zip(&loadings[j])
                .for_each(|(d, v)| *d += v * square);
            let next = sparse_loading(&direction, bounds[j], o.nonnegative);
            let change: Vec<f64> = loadings[j].iter().zip(&next).map(|(a, b)| a - b).collect();
            add_outer(&mut residual, 1.0, t, &change);
            loadings[j] = next;
        }
        let next_scores = scores_of(x, &loadings, o.orthogonal_scores);
        let next_residual = residual_of(x, &next_scores, &loadings);
        let next = sum_of_squares(&next_residual);
        let floor = value.max(f64::MIN_POSITIVE);
        if next > value + 128.0 * spacing(floor) {
            // A bounded loading of unit length need not lower the residual.
            loadings = previous;
            out.reason = "nonmonotone-update-rejected";
            break;
        }
        out.converged = (value - next).abs() <= o.tolerance * floor;
        (scores, residual, value) = (next_scores, next_residual, next);
        out.history.push(value);
        if out.converged {
            out.reason = "objective-tolerance";
            break;
        }
    }
    (out.loadings, out.scores) = (loadings, scores);
    out
}

/// The bounds as fitted: one for each of `k` components of `p` variables.
fn bounds_of(given: &[f64], k: usize, p: usize) -> Result<Vec<f64>> {
    let root = (p as f64).sqrt();
    let bounds = match given {
        [] => vec![(root / 2.0).max(1.0); k],
        [one] => vec![*one; k],
        many => many.to_vec(),
    };
    let limit = root + 8.0 * spacing(root);
    if bounds.len() != k || bounds.iter().any(|b| !(*b >= 1.0 && *b <= limit)) {
        return Err(Error::new(
            "patworks:decomposition:SparseL1Bound",
            format!("L1Bound must give {k} values between 1 and sqrt(features) = {root:.4}, or one for all."),
        ));
    }
    Ok(bounds)
}

impl SparsePca {
    pub fn fit(x: &Mat, o: &SparsePcaOptions) -> Result<Self> {
        let (n, p, k) = (x.rows, x.cols, o.num_components);
        if k == 0 || n <= k || p < k {
            return Err(Error::new(
                "patworks:decomposition:SparseComponents",
                format!("Need more samples than components and at least as many variables: {k} components of {n} samples and {p} variables; take fewer."),
            ));
        }
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite (no NaN or Inf).",
            ));
        }
        let bounds = bounds_of(&o.l1_bound, k, p)?;
        let mean = if o.center {
            x.column_means()
        } else {
            vec![0.0; p]
        };
        let scale = if o.scale {
            // columnSD(X), about the mean also where that is not taken off.
            crate::columns::column_sd(x, &x.column_means()).0
        } else {
            vec![1.0; p]
        };
        let z = standardize(x, &mean, &scale);
        let amplitude = z.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        if amplitude == 0.0 {
            return Err(rank_error(
                "Data have no variation in the requested fitted coordinates.",
            ));
        }
        if !amplitude.is_finite() {
            return Err(Error::new(
                "patworks:decomposition:LatentRange",
                "The centred data exceed numeric range; rescale data.",
            ));
        }
        let mut working = z.clone();
        working.data.iter_mut().for_each(|v| *v /= amplitude);
        let svd = svd_partial(&working, k);
        let cut = n.max(p) as f64 * spacing(svd.s[0]);
        let rank = svd.s.iter().filter(|s| **s > cut).count();
        if k > rank {
            return Err(rank_error(&format!(
                "Components exceed the numerical rank of the fitting data, {rank}; take fewer."
            )));
        }
        let mut pca: Vec<Vec<f64>> = (0..k).map(|j| svd.v.column(j)).collect();
        let mut pca_scores: Vec<Vec<f64>> = (0..k)
            .map(|j| svd.u.column(j).iter().map(|v| v * svd.s[j]).collect())
            .collect();
        for (v, t) in pca.iter_mut().zip(&mut pca_scores) {
            let sizes: Vec<f64> = v.iter().map(|w| w.abs()).collect();
            if v[first_largest(&sizes)] < 0.0 {
                v.iter_mut().chain(t.iter_mut()).for_each(|w| *w = -*w);
            }
        }
        if let Some(given) = &o.initial_loadings {
            if (given.rows, given.cols) != (p, k) || !given.is_finite() {
                return Err(Error::new(
                    "patworks:decomposition:SparseInitialLoadings",
                    format!("InitialLoadings must be P-by-K, {p} rows of {k} finite numbers; got {} by {}.", given.rows, given.cols),
                ));
            }
        }
        let root = (p as f64).sqrt();
        let mut found = if bounds.iter().all(|b| *b >= root) && !o.nonnegative {
            Found {
                loadings: pca,
                scores: pca_scores,
                iterations: vec![0],
                converged: true,
                reason: "unconstrained-SVD-optimum",
                history: vec![svd.s[k..].iter().map(|s| s * s).sum()],
            }
        } else {
            let start: Vec<Vec<f64>> = match &o.initial_loadings {
                Some(given) => (0..k).map(|j| given.column(j)).collect(),
                None => pca,
            };
            let start = start
                .iter()
                .zip(&bounds)
                .map(|(v, b)| sparse_loading(v, *b, o.nonnegative))
                .collect();
            match o.algorithm {
                SparseAlgorithm::Deflation => fit_deflation(&working, start, &bounds, o)?,
                SparseAlgorithm::Als => fit_als(&working, start, &bounds, o),
            }
        };
        if !o.nonnegative {
            for (v, t) in found.loadings.iter_mut().zip(&mut found.scores) {
                if v.iter().map(|w| w * w * w).sum::<f64>() < 0.0 {
                    v.iter_mut().chain(t.iter_mut()).for_each(|w| *w = -*w);
                }
            }
        }
        let loadings = Mat::from_columns(p, &found.loadings);
        let own = svd_econ(&loadings);
        let cut = p.max(k) as f64 * spacing(own.s[0]);
        if own.s.iter().any(|s| *s <= cut) {
            return Err(Error::new(
                "patworks:decomposition:SparseLoadingRank",
                "The fitted loading columns are not independent; relax sparsity or initialization.",
            ));
        }
        let projection = crate::regressors::linalg::transpose(&pinv(&loadings));

        let total = sum_of_squares(&working);
        let mut explained = 0.0;
        let mut ratio = Vec::with_capacity(k);
        for count in 1..=k {
            let scores = scores_of(&working, &found.loadings[..count], false);
            let left = sum_of_squares(&residual_of(&working, &scores, &found.loadings[..count]));
            let so_far = 1.0 - left / total;
            ratio.push(so_far - explained);
            explained = so_far;
        }
        let mut algorithm_scores = Mat::from_columns(n, &found.scores);
        algorithm_scores
            .data
            .iter_mut()
            .for_each(|v| *v *= amplitude);
        let scores = matmul(&z, &projection);
        Ok(Self {
            nonzero_loadings: found
                .loadings
                .iter()
                .map(|v| v.iter().filter(|w| **w != 0.0).count())
                .collect(),
            latent: LatentProjection::new(mean, scale, loadings, projection, scores)?,
            algorithm_scores,
            explained_variance_ratio: ratio,
            iterations: found.iterations,
            converged: found.converged,
            reason: found.reason,
            objective_history: found
                .history
                .iter()
                .map(|v| v * (amplitude * amplitude))
                .collect(),
            l1_bound: bounds,
        })
    }
}
