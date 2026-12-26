//! The minimum covariance determinant: exact for one variable
//! (`patworks.internal.robust.uniMCD`), and FAST-MCD with one reweighting for
//! several (`patworks.internal.robust.fastMCD`; Rousseeuw and Van Driessen
//! 1999, consistency factors of Croux and Haesbroeck 1999).
//!
//! The search is PATworks': `num_trials` random subsets of p + 1 rows, grown
//! by random rows while they lie on a hyperplane, two concentration steps
//! each, and the ten best continued until the determinant falls no further.
//! Above 1500 rows the first part runs on 1500 of them. The draws come from
//! `mt19937ar` in PATworks' order, but MATLAB does not publish how
//! `randperm(stream, n, k)` picks: the subsets of a seed are others here (see
//! [`randperm_k`]).

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::regressors::linalg::{cholesky_upper, solve_rt, sym_eig};
use crate::sort::{order_by_f64_keys, sort_usize};
use crate::specfun::{chi2_quantile, gamma_inc};
use crate::variable_selection::randperm_k;

/// Rows of the first part of the search, at most.
const STAGE_ROWS: usize = 1500;
/// The best starts of the search that are continued to the end.
const FINALISTS: usize = 10;
/// The level of FAST-MCD's reweighting, whatever limits the caller draws.
const REWEIGHTING: f64 = 0.975;

/// What makes the covariance (divided by its count) of the `fraction` of
/// points with the smallest Mahalanobis distances right for normal data of
/// `dims` variables; 1 for all of them. `mcdConsistency`.
pub fn mcd_consistency(fraction: f64, dims: usize) -> f64 {
    if fraction >= 1.0 {
        return 1.0;
    }
    let quantile = chi2_quantile(fraction, dims as f64);
    fraction / gamma_inc(quantile / 2.0, (dims + 2) as f64 / 2.0)
}

/// The exact MCD of one variable.
#[derive(Clone, Debug)]
pub struct UniMcd {
    pub location: f64,
    /// 0 when `h` values are equal: an exact fit, for the caller to judge.
    pub scale: f64,
    /// The rows of the chosen window, by ascending value.
    pub subset: Vec<usize>,
}

/// The `h` consecutive order statistics of `x` with the smallest variance
/// (the first such window), with the scale made consistent; for `h >= n` the
/// mean and the standard deviation. Running sums find the window; windows they
/// cannot tell apart, when at most 64, are measured again one by one.
pub fn uni_mcd(x: &[f64], h: usize) -> UniMcd {
    let n = x.len();
    let h = h.clamp(1, n.max(1));
    if h >= n {
        let location = mean(x);
        let scale = if n > 1 {
            (squares_about(x, location) / (n - 1) as f64).sqrt()
        } else {
            0.0
        };
        let subset = (0..n).collect();
        return UniMcd {
            location,
            scale,
            subset,
        };
    }
    let order = order_by_f64_keys(x);
    let sorted: Vec<f64> = order.iter().map(|&i| x[i]).collect();
    let middle = sorted[n.div_ceil(2) - 1];
    let mut first = vec![0.0; n + 1];
    let mut second = vec![0.0; n + 1];
    for (i, v) in sorted.iter().enumerate() {
        let shifted = v - middle;
        first[i + 1] = first[i] + shifted;
        second[i + 1] = second[i] + shifted * shifted;
    }
    let spread: Vec<f64> = (0..=n - h)
        .map(|i| {
            let sum = first[i + h] - first[i];
            (second[i + h] - second[i]) - sum * sum / h as f64
        })
        .collect();
    let lowest = spread.iter().copied().fold(f64::INFINITY, f64::min);
    let slack = 64.0 * spacing(second[n].abs().max(f64::MIN_POSITIVE));
    let near: Vec<usize> = (0..spread.len())
        .filter(|&i| spread[i] <= lowest + slack)
        .collect();
    let mut best = near[0];
    if near.len() > 1 && near.len() <= 64 {
        let mut least = f64::INFINITY;
        for &i in &near {
            let window = &sorted[i..i + h];
            let exact = squares_about(window, mean(window));
            if exact < least {
                least = exact;
                best = i;
            }
        }
    }
    let window = &sorted[best..best + h];
    let location = mean(window);
    let variance = squares_about(window, location) / h as f64;
    UniMcd {
        location,
        scale: (mcd_consistency(h as f64 / n as f64, 1) * variance).sqrt(),
        subset: order[best..best + h].to_vec(),
    }
}

fn mean(x: &[f64]) -> f64 {
    x.iter().sum::<f64>() / x.len() as f64
}

fn squares_about(x: &[f64], center: f64) -> f64 {
    x.iter().map(|v| (v - center) * (v - center)).sum()
}

/// The result of [`fast_mcd`].
#[derive(Clone, Debug)]
pub struct Mcd {
    pub center: Vec<f64>,
    /// p x p.
    pub covariance: Mat,
    /// Mean and consistent covariance of the best subset, before reweighting.
    pub raw_center: Vec<f64>,
    pub raw_covariance: Mat,
    /// The rows of the best subset, ascending.
    pub subset: Vec<usize>,
    /// Which rows lie within the reweighting's limit of the raw estimate.
    pub weights: Vec<bool>,
    /// Robust distance of every row under the final estimate; infinite off
    /// the hyperplane of an exact fit.
    pub distances: Vec<f64>,
    /// Logarithm of the determinant of the best subset's covariance.
    pub log_determinant: f64,
    /// At least `h` rows lie on a hyperplane: the estimate is the mean and
    /// covariance of the subset found on it, without reweighting.
    pub exact_fit: bool,
    /// Its unit normal (empty without one).
    pub hyperplane: Vec<f64>,
}

/// Robust centre and covariance of the rows of `x` (n x p, n > p) from the
/// `h` rows whose covariance has the smallest determinant, reweighted.
pub fn fast_mcd(x: &Mat, h: usize, num_trials: usize, stream: &mut Mt19937) -> Result<Mcd> {
    let (n, p) = (x.rows, x.cols);
    if n <= p {
        return Err(Error::new(
            "patworks:robust:TooFewSamples",
            format!("FAST-MCD needs more samples ({n}) than variables ({p})."),
        ));
    }
    let h = h.max(p + 1).min(n);
    if h >= n {
        return Ok(classical(x));
    }
    if p == 1 {
        return Ok(univariate(x, h));
    }
    let (subset, exact_fit) = concentrate(x, h, num_trials, stream);
    let raw = Moments::of(x, &subset);
    if exact_fit {
        return Ok(on_a_hyperplane(x, subset, raw.center, raw.covariance));
    }
    let log_determinant = factorize(&raw.covariance).map_or(f64::NEG_INFINITY, |f| f.log_det);
    let mut consistent = raw.covariance;
    let factor = mcd_consistency(h as f64 / n as f64, p);
    consistent.data.iter_mut().for_each(|v| *v *= factor);
    Ok(reweight(x, raw.center, consistent, subset, log_determinant))
}

fn classical(x: &Mat) -> Mcd {
    let n = x.rows;
    let all: Vec<usize> = (0..n).collect();
    let Moments {
        center,
        mut covariance,
    } = Moments::of(x, &all);
    let unbiased = n as f64 / (n - 1) as f64;
    covariance.data.iter_mut().for_each(|v| *v *= unbiased);
    let (distances, log_determinant, exact_fit) = match factorize(&covariance) {
        Some(f) => (f.distances(x, &center), f.log_det, false),
        None => (
            mahalanobis(&deviations(x, &center), &covariance),
            f64::NEG_INFINITY,
            true,
        ),
    };
    let hyperplane = if exact_fit {
        null_direction(&covariance)
    } else {
        Vec::new()
    };
    Mcd {
        raw_center: center.clone(),
        raw_covariance: covariance.clone(),
        center,
        covariance,
        subset: all,
        weights: vec![true; n],
        distances,
        log_determinant,
        exact_fit,
        hyperplane,
    }
}

fn univariate(x: &Mat, h: usize) -> Mcd {
    let found = uni_mcd(&x.data, h);
    let mut subset = found.subset;
    sort_usize(&mut subset);
    let variance = |rows: &[usize]| {
        let values: Vec<f64> = rows.iter().map(|&i| x.data[i]).collect();
        squares_about(&values, mean(&values)) / values.len() as f64
    };
    let own = variance(&subset);
    let one = |v: f64| Mat {
        rows: 1,
        cols: 1,
        data: vec![v],
    };
    let center = vec![found.location];
    if found.scale <= 0.0 {
        return on_a_hyperplane(x, subset, center, one(own));
    }
    let raw = one(found.scale * found.scale);
    reweight(x, center, raw, subset, own.ln())
}

fn on_a_hyperplane(x: &Mat, subset: Vec<usize>, center: Vec<f64>, covariance: Mat) -> Mcd {
    let distances = mahalanobis(&deviations(x, &center), &covariance);
    Mcd {
        raw_center: center.clone(),
        raw_covariance: covariance.clone(),
        weights: distances.iter().map(|d| d.is_finite()).collect(),
        hyperplane: null_direction(&covariance),
        center,
        covariance,
        subset,
        distances,
        log_determinant: f64::NEG_INFINITY,
        exact_fit: true,
    }
}

/// One hard rejection: the mean and covariance of the rows within the 0.975
/// limit of the raw estimate, or the raw estimate where these are too few or
/// lie on a hyperplane.
fn reweight(
    x: &Mat,
    raw_center: Vec<f64>,
    raw_covariance: Mat,
    subset: Vec<usize>,
    log_determinant: f64,
) -> Mcd {
    let p = x.cols;
    let Some(raw_factor) = factorize(&raw_covariance) else {
        return on_a_hyperplane(x, subset, raw_center, raw_covariance);
    };
    let limit = chi2_quantile(REWEIGHTING, p as f64);
    let weights: Vec<bool> = raw_factor
        .squared_distances(x, &raw_center)
        .iter()
        .map(|d| *d <= limit)
        .collect();
    let kept: Vec<usize> = (0..x.rows).filter(|&i| weights[i]).collect();
    let mut center = raw_center.clone();
    let mut covariance = raw_covariance.clone();
    let mut factor = raw_factor;
    if kept.len() > p + 1 {
        let mut candidate = Moments::of(x, &kept);
        let scale = kept.len() as f64 / (kept.len() - 1) as f64 * mcd_consistency(REWEIGHTING, p);
        candidate
            .covariance
            .data
            .iter_mut()
            .for_each(|v| *v *= scale);
        if let Some(f) = factorize(&candidate.covariance) {
            center = candidate.center;
            covariance = candidate.covariance;
            factor = f;
        }
    }
    Mcd {
        distances: factor.distances(x, &center),
        center,
        covariance,
        raw_center,
        raw_covariance,
        subset,
        weights,
        log_determinant,
        exact_fit: false,
        hyperplane: Vec::new(),
    }
}

/// The search: (rows of the best subset, ascending; whether they lie on a
/// hyperplane, which ends it).
fn concentrate(x: &Mat, h: usize, num_trials: usize, stream: &mut Mt19937) -> (Vec<usize>, bool) {
    let (n, p) = (x.rows, x.cols);
    let staged = n > STAGE_ROWS;
    let (stage, h_stage) = if staged {
        let mut rows = randperm_k(stream, n, STAGE_ROWS);
        sort_usize(&mut rows);
        let share = (h as f64 * STAGE_ROWS as f64 / n as f64).ceil() as usize;
        (Some(x.select_rows(&rows)), share.max(p + 1).min(STAGE_ROWS))
    } else {
        (None, h)
    };
    let part = stage.as_ref().unwrap_or(x);
    let ns = part.rows;

    // The best starts by their objective, the earlier one first among equals.
    // Only these go on, so no more are kept, however many are tried.
    let mut best: Vec<(f64, Moments)> = Vec::with_capacity(FINALISTS + 1);
    let mut offer = |objective: f64, state: Moments| {
        let place = best.iter().position(|(other, _)| objective < *other);
        best.insert(place.unwrap_or(best.len()), (objective, state));
        best.truncate(FINALISTS);
    };
    for _ in 0..num_trials {
        let mut start = randperm_k(stream, ns, (p + 1).min(ns));
        let mut state = Moments::of(part, &start);
        let mut singular = factorize(&state.covariance).is_none();
        while singular && start.len() < h_stage {
            let mut taken = vec![false; ns];
            start.iter().for_each(|&i| taken[i] = true);
            let remaining: Vec<usize> = (0..ns).filter(|&i| !taken[i]).collect();
            start.push(remaining[stream.randi(remaining.len()) - 1]);
            state = Moments::of(part, &start);
            singular = factorize(&state.covariance).is_none();
        }
        if singular {
            // As many rows as a subset holds share a hyperplane.
            if !staged {
                sort_usize(&mut start);
                return (start, true);
            }
            offer(f64::NEG_INFINITY, state);
            continue;
        }
        let mut objective = f64::INFINITY;
        for _ in 0..2 {
            let current = next_subset(part, &state, h_stage);
            state = Moments::of(part, &current);
            match factorize(&state.covariance) {
                Some(f) => objective = f.log_det,
                None if !staged => return (current, true),
                None => {
                    objective = f64::NEG_INFINITY;
                    break;
                }
            }
        }
        offer(objective, state);
    }

    let mut lowest = f64::INFINITY;
    let mut subset: Option<Vec<usize>> = None;
    for (_, start) in &best {
        let mut state = start.clone();
        let mut current: Option<Vec<usize>> = None;
        let mut previous = f64::INFINITY;
        for _ in 0..100 {
            let proposal = next_subset(x, &state, h);
            if current.as_ref() == Some(&proposal) {
                break;
            }
            let moments = Moments::of(x, &proposal);
            let Some(factor) = factorize(&moments.covariance) else {
                return (proposal, true);
            };
            if factor.log_det >= previous {
                break;
            }
            current = Some(proposal);
            previous = factor.log_det;
            state = moments;
        }
        if current.is_some() && previous < lowest {
            lowest = previous;
            subset = current;
        }
    }
    // (With finite data every start improves on nothing, so there is one.)
    let subset = subset.unwrap_or_else(|| next_subset(x, &best[0].1, h));
    (subset, false)
}

/// The `h` rows nearest to an estimate, ascending: by Mahalanobis distance, or
/// by the distance to its hyperplane where the covariance is singular.
fn next_subset(x: &Mat, state: &Moments, h: usize) -> Vec<usize> {
    let score = match factorize(&state.covariance) {
        Some(factor) => factor.squared_distances(x, &state.center),
        None => {
            let normal = null_direction(&state.covariance);
            (0..x.rows)
                .map(|i| {
                    let row = x.row(i).iter().zip(&state.center).zip(&normal);
                    row.map(|((v, m), a)| (v - m) * a).sum::<f64>().abs()
                })
                .collect()
        }
    };
    let mut subset = order_by_f64_keys(&score);
    subset.truncate(h);
    sort_usize(&mut subset);
    subset
}

/// Mean and covariance, divided by their number, of some rows.
#[derive(Clone, Debug)]
struct Moments {
    center: Vec<f64>,
    covariance: Mat,
}

impl Moments {
    fn of(x: &Mat, rows: &[usize]) -> Moments {
        let p = x.cols;
        let count = rows.len() as f64;
        let mut center = vec![0.0; p];
        for &i in rows {
            for (c, v) in center.iter_mut().zip(x.row(i)) {
                *c += v;
            }
        }
        center.iter_mut().for_each(|c| *c /= count);
        let mut covariance = Mat::zeros(p, p);
        let mut d = vec![0.0; p];
        for &i in rows {
            for ((d, v), c) in d.iter_mut().zip(x.row(i)).zip(&center) {
                *d = v - c;
            }
            for a in 0..p {
                let da = d[a];
                for (s, db) in covariance.row_mut(a)[a..].iter_mut().zip(&d[a..]) {
                    *s += da * db;
                }
            }
        }
        for a in 0..p {
            for b in a..p {
                let v = covariance.data[a * p + b] / count;
                covariance.data[a * p + b] = v;
                covariance.data[b * p + a] = v;
            }
        }
        Moments { center, covariance }
    }
}

/// A covariance as `R' R`.
struct Factor {
    r: Mat,
    log_det: f64,
}

impl Factor {
    fn squared_distances(&self, x: &Mat, center: &[f64]) -> Vec<f64> {
        (0..x.rows)
            .map(|i| {
                let d: Vec<f64> = x.row(i).iter().zip(center).map(|(v, m)| v - m).collect();
                solve_rt(&self.r, &d).iter().map(|v| v * v).sum()
            })
            .collect()
    }

    fn distances(&self, x: &Mat, center: &[f64]) -> Vec<f64> {
        let mut d = self.squared_distances(x, center);
        d.iter_mut().for_each(|v| *v = v.sqrt());
        d
    }
}

/// The Cholesky factor of a covariance; `None` when it is singular: the
/// smallest eigenvalue of its correlation matrix is at most `1000 p eps`,
/// whatever the units of the variables.
fn factorize(covariance: &Mat) -> Option<Factor> {
    let p = covariance.rows;
    let sd: Vec<f64> = (0..p).map(|j| covariance.get(j, j).sqrt()).collect();
    if sd.iter().any(|s| !(s.is_finite() && *s > 0.0)) {
        return None;
    }
    let mut correlation = covariance.clone();
    for i in 0..p {
        for j in 0..p {
            correlation.data[i * p + j] /= sd[i] * sd[j];
        }
    }
    let mut r = cholesky_upper(&correlation)?;
    let least = 1e3 * p as f64 * f64::EPSILON;
    // The smallest eigenvalue is at least 1 / trace(inverse), which the factor
    // gives; only when that does not settle it are the eigenvalues computed.
    let mut trace = 0.0;
    for j in 0..p {
        let mut unit = vec![0.0; p];
        unit[j] = 1.0;
        trace += solve_rt(&r, &unit).iter().map(|v| v * v).sum::<f64>();
    }
    if !(1.0 / trace > 2.0 * least) {
        let (values, _) = sym_eig(&correlation);
        let smallest = values.iter().copied().fold(f64::INFINITY, f64::min);
        if !(smallest > least) {
            return None;
        }
    }
    let mut log_det = 0.0;
    for i in 0..p {
        for j in i..p {
            r.data[i * p + j] *= sd[j];
        }
        log_det += r.get(i, i).ln();
    }
    Some(Factor {
        r,
        log_det: 2.0 * log_det,
    })
}

/// The unit eigenvector of the smallest eigenvalue.
fn null_direction(covariance: &Mat) -> Vec<f64> {
    let (values, vectors) = sym_eig(covariance);
    let mut least = 0;
    for (j, v) in values.iter().enumerate() {
        if *v < values[least] {
            least = j;
        }
    }
    vectors.column(least)
}

fn deviations(x: &Mat, center: &[f64]) -> Mat {
    let mut out = x.clone();
    for i in 0..x.rows {
        for (v, m) in out.row_mut(i).iter_mut().zip(center) {
            *v -= m;
        }
    }
    out
}

/// `sqrt(e inv(S) e')` for every row `e` of `deviations`, where S may lack
/// directions: a row that has a part along one of these (above the rounding
/// `sqrt(p eps max(eig))`) is infinitely far, otherwise the direction counts
/// nothing.
pub fn mahalanobis(deviations: &Mat, covariance: &Mat) -> Vec<f64> {
    by_direction(deviations, covariance, None)
}

/// [`mahalanobis`] with the rounding of every row given, in the units of the
/// deviations.
pub fn mahalanobis_within(deviations: &Mat, covariance: &Mat, rounding: &[f64]) -> Vec<f64> {
    by_direction(deviations, covariance, Some(rounding))
}

fn by_direction(deviations: &Mat, covariance: &Mat, rounding: Option<&[f64]>) -> Vec<f64> {
    let p = covariance.rows;
    let (values, vectors) = sym_eig(covariance);
    let values: Vec<f64> = values.iter().map(|v| v.max(0.0)).collect();
    let largest = values.iter().copied().fold(0.0, f64::max);
    let own = (p as f64 * f64::EPSILON * largest).sqrt();
    (0..deviations.rows)
        .map(|i| {
            let level = rounding.map_or(own, |levels| levels[i]);
            let mut sum = 0.0;
            for (j, value) in values.iter().enumerate() {
                let along: f64 = (0..p)
                    .map(|a| deviations.get(i, a) * vectors.get(a, j))
                    .sum();
                if *value > level * level {
                    sum += along * along / value;
                } else if along.abs() > level {
                    return f64::INFINITY;
                }
            }
            sum.sqrt()
        })
        .collect()
}
