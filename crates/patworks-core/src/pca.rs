//! Principal component analysis. Port of `patworks.decomposition.PCA` with
//! `Solver="full"`, `Whiten=false`.
//!
//! PATworks conventions kept:
//! - centres internally, never scales;
//! - each component's sign is fixed so that its largest loading is positive;
//! - `explained_variance` uses the `n - 1` divisor, and the ratio is relative
//!   to the total variance of all `min(n, p)` components;
//! - `noise_variance` is the mean variance of the discarded components;
//! - Hotelling T2 sums `score^2 / variance` over components above the
//!   numerical rank (`sqrt(variance) > 1e-12 * max`).
//!
//! Solvers. `Solver::Full` (PATworks' `Solver="full"`, its default) is the
//! exact one-sided Jacobi SVD. `Solver::Auto`, this port's default, takes a
//! faster route for few components of a large matrix: block Lanczos
//! (`krylov`), else the cross-product route (`topsvd`), each only when its
//! error bound holds, else the exact SVD.
//!
//! Threat model of `Auto`. The Krylov route's start vectors, and the probe of
//! its check (power steps on the residual matrix), are drawn from a stream
//! keyed by a 64-bit non-cryptographic digest of the data. For data not
//! constructed against this implementation it misses a leading singular
//! value only if the start block's overlap with that singular vector is below
//! about 1e-15, a probability of about 1e-28 per matrix. Data deliberately
//! built against it (choosing the digest, then a matrix orthogonal to the
//! start block and the probe it implies) can make `Auto` return a wrong
//! leading singular value with a small reported error bound
//! (tests/fixtures/krylov_attack_128x200.bin). Use `Solver::Full` where
//! results must be certified (validation, regulated work).
//!
//! Not ported: the `covariance_eigh` and `randomized` solvers, whitening, a
//! variance-fraction component count and missing-value handling.

use crate::error::{Error, Result};
use crate::krylov::{self, block_size, svd_krylov, Stream, DOMAIN_CHECK};
use crate::matrix::{dot, Mat};
use crate::svd::svd_partial;
use crate::topsvd::svd_top;

/// Which decomposition `Pca::fit` uses.
#[derive(Clone, Copy, Debug, PartialEq)]
#[doc(hidden)]
pub enum Route {
    /// For few components of a large matrix: the Krylov route when it
    /// converges within its allowance, meets its error bound and passes its
    /// check, else the cross-product route (`topsvd`) when the
    /// gap at the cut allows it, else exact. Exact for everything else.
    Auto,
    /// The full Jacobi SVD (`svd::svd_partial`).
    Exact,
    /// Always the cross-product route (tests and measurements).
    Top,
    /// The Krylov route (`krylov`) with Auto's allowance, falling back to exact
    /// only when it does not converge (tests and measurements).
    Krylov,
}

/// Leading `count` singular triplets and the total sum of squares.
#[doc(hidden)]
pub struct Decomposition {
    pub u: Mat,
    pub s: Vec<f64>,
    pub v: Mat,
    pub total_square: f64,
    /// Sum of the discarded squared singular values (exact route), or the
    /// squared residual of the kept components (leading-triplet routes).
    pub discarded_square: f64,
    /// The route taken (`Exact`, `Top` or `Krylov`).
    pub route: Route,
    /// The Krylov route's bound on the error of the kept subspace (NaN when
    /// it was not run or did not converge).
    pub krylov_bound: f64,
    /// The Krylov route's check: a lower bound on the norm of the residual
    /// matrix from a second stream (NaN when it did not run).
    pub krylov_check: f64,
    /// Each kept component's share of the total variance.
    pub variance_ratio: Vec<f64>,
}

/// Smallest `min(n, p)` for the leading-triplet routes, and the largest share
/// of it the kept components may be.
const TOP_MIN_RANK: usize = 64;
const TOP_MAX_SHARE: usize = 4;
/// The cross-product route's subspace error is bounded by about
/// `eps * s_1^2 / (s_count^2 - s_{count+1}^2)`; above this bound the exact
/// route is used instead. Measured errors sit about 1000 times below the
/// bound (examples/pca_routes.rs), so loadings stay near 1e-11 or better.
const TOP_MAX_BOUND: f64 = 1e-8;
/// The Krylov route may spend this share of the cross-product route's
/// estimated work. It counts its own as it goes (the small SVDs by their
/// actual sweeps, each part weighted by its speed next to that route's); it
/// is tried when its first blocks fit (`KRYLOV_MIN_BLOCKS`), and it gives up
/// before the next block would exceed the allowance, or early when its
/// residuals fall too slowly. A failed attempt then costs well under the
/// cross-product route itself (worst cases measured in the change that set
/// this value: about 1.5 times that route alone, native and WebAssembly).
const KRYLOV_SHARE: f64 = 0.6;
const KRYLOV_MIN_BLOCKS: usize = 3;
/// The Krylov route's kept subspace has an error of at most
/// `||R|| / (s_count - s_{count+1} - ||R'||)` (Wedin's theorem; R the
/// residuals of the kept triplets, R' with the next one, s_{count+1} the next
/// Ritz value). Above this bound the next route is used. Measured errors sit
/// 100 times or more below it (examples/pca_routes.rs). The residuals must be
/// at rounding level (at most `KRYLOV_MAX_RESIDUAL * s_1`), so that within
/// the subspace each vector is as well determined as by the exact route.
const KRYLOV_MAX_BOUND: f64 = 1e-10;
const KRYLOV_MAX_RESIDUAL: f64 = 1e-14;

#[doc(hidden)]
pub fn decompose(centered: &Mat, count: usize, route: Route) -> Decomposition {
    // Work on the data scaled by a power of two near its largest magnitude
    // (exact, so ordinary data give bit-identical results): squared norms
    // then neither overflow (data near 1e155) nor underflow.
    let largest = centered.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let exponent = if largest > 0.0 && largest.is_finite() {
        largest.log2().round() as i32
    } else {
        0
    };
    if exponent.abs() > 64 {
        // In two steps: 2^-exponent alone overflows for subnormal data.
        let scaled = Mat::new(
            centered.rows,
            centered.cols,
            centered
                .data
                .iter()
                .map(|v| times_power_of_two(*v, -exponent))
                .collect(),
        )
        .unwrap();
        let mut out = decompose_scaled(&scaled, count, route);
        out.variance_ratio = variance_ratio(&out, centered.rows);
        out.s
            .iter_mut()
            .for_each(|s| *s = times_power_of_two(*s, exponent));
        out.total_square = times_power_of_two(out.total_square, 2 * exponent);
        out.discarded_square = times_power_of_two(out.discarded_square, 2 * exponent);
        return out;
    }
    let mut out = decompose_scaled(centered, count, route);
    out.variance_ratio = variance_ratio(&out, centered.rows);
    out
}

/// `value * 2^k` in two steps, so that neither factor overflows for `|k|`
/// up to about 2100 (the range of exponents of finite doubles).
fn times_power_of_two(value: f64, k: i32) -> f64 {
    let half = k / 2;
    value * 2f64.powi(half) * 2f64.powi(k - half)
}

/// Each kept component's share of the total variance, as `Pca::fit` defines
/// it (`n - 1` divisors), from the values on the scale they were computed
/// on, so that it stays finite when the variances themselves underflow or
/// overflow.
fn variance_ratio(out: &Decomposition, rows: usize) -> Vec<f64> {
    let divisor = rows.saturating_sub(1).max(1) as f64;
    let total_variance = out.total_square / divisor;
    out.s
        .iter()
        .map(|s| s * s / divisor / total_variance)
        .collect()
}

fn decompose_scaled(centered: &Mat, count: usize, route: Route) -> Decomposition {
    let (m, n) = (centered.rows, centered.cols);
    let max_rank = m.min(n);
    let few = max_rank >= TOP_MIN_RANK && count * TOP_MAX_SHARE <= max_rank;
    if route == Route::Krylov || route == Route::Auto && few {
        // The cross-product route costs about k^2 l / 2 + 4 k^3 / 3 (k, l the
        // smaller and larger dimension).
        let (k, l) = (max_rank as f64, m.max(n) as f64);
        let allowed = KRYLOV_SHARE * (k * k * l / 2.0 + 4.0 * k * k * k / 3.0);
        let block = block_size(count);
        if route == Route::Krylov || krylov::cost(m, n, block, KRYLOV_MIN_BLOCKS * block) <= allowed
        {
            if let Some(found) = svd_krylov(centered, count, allowed) {
                let all: f64 = found.residuals.iter().map(|r| r * r).sum::<f64>().sqrt();
                let kept: f64 = found.residuals[..count]
                    .iter()
                    .map(|r| r * r)
                    .sum::<f64>()
                    .sqrt();
                let largest = found.residuals[..count].iter().cloned().fold(0.0, f64::max);
                let gap = found.s[count - 1] - found.next - all;
                let bound = kept / gap;
                let accurate = found.s.iter().all(|s| s.is_finite())
                    && found.s[count - 1] > 0.0
                    && gap > 0.0
                    && bound.is_finite()
                    && bound <= KRYLOV_MAX_BOUND
                    && largest <= KRYLOV_MAX_RESIDUAL * found.s[0];
                if route == Route::Krylov || accurate {
                    // A check from a second stream (the same digest, another
                    // domain; not independent of the start): power steps
                    // on the deflated matrix A - U S V' (whose norm is the next
                    // singular value unless the Krylov spaces missed one above
                    // it), fused with the residual pass.
                    let mut stream = Stream::new(found.key, DOMAIN_CHECK);
                    let probe: Vec<f64> = (0..n).map(|_| stream.next() - 0.5).collect();
                    let threshold = found.next + 0.5 * (found.s[count - 1] - found.next);
                    let (mut out, estimate) = from_triplets(
                        centered,
                        found.u,
                        found.s,
                        found.v,
                        Route::Krylov,
                        Some(probe),
                    );
                    out.krylov_bound = bound;
                    out.krylov_check = estimate;
                    if route == Route::Krylov || estimate <= threshold {
                        return out;
                    }
                }
            }
        }
    }
    let wants_top = match route {
        Route::Exact | Route::Krylov => false,
        Route::Top => true,
        Route::Auto => few,
    };
    if wants_top {
        let top = svd_top(centered, count);
        let lambda = &top.gram_values;
        let next = lambda.get(count).copied().unwrap_or(0.0).max(0.0);
        let bound = f64::EPSILON * lambda[0] / (lambda[count - 1] - next);
        let accurate = top.s.iter().all(|s| s.is_finite())
            && top.s[count - 1] > 0.0
            && bound.is_finite()
            && bound > 0.0
            && bound <= TOP_MAX_BOUND;
        if route == Route::Top || accurate {
            return from_triplets(centered, top.u, top.s, top.v, Route::Top, None).0;
        }
    }
    let svd = svd_partial(centered, count);
    Decomposition {
        u: svd.u,
        s: svd.s[..count].to_vec(),
        v: svd.v,
        // As PATworks: the total and the discarded share from the singular values.
        total_square: svd.s.iter().map(|s| s * s).sum(),
        discarded_square: svd.s[count..].iter().map(|s| s * s).sum(),
        route: Route::Exact,
        krylov_bound: f64::NAN,
        krylov_check: f64::NAN,
        variance_ratio: Vec::new(),
    }
}

/// Power steps of the Krylov route's check (one pass over the data each).
const CHECK_STEPS: usize = 2;

/// A decomposition from leading triplets, with the discarded share as the
/// residual of the kept components, summed directly: total minus kept would
/// cancel when the noise is small next to the signal.
///
/// With a `probe` vector it also runs `CHECK_STEPS` power steps of `E'E`,
/// `E = A - U S V'` the residual matrix, from the probe made orthogonal to
/// `V`, each in one pass over `A` with the low-rank part applied apart, and
/// returns `||E'E z|| / ||E z||` for the last unit vector `z`: a lower bound
/// on `||E||`, which is the next singular value when the triplets are the
/// leading ones.
fn from_triplets(
    centered: &Mat,
    u: Mat,
    s: Vec<f64>,
    v: Mat,
    route: Route,
    probe: Option<Vec<f64>>,
) -> (Decomposition, f64) {
    let count = s.len();
    let mut discarded_square = 0.0;
    let mut total_square = 0.0;
    // Row i of `scores`: u_ia s_a.
    let scores: Vec<f64> = u
        .data
        .chunks_exact(count)
        .flat_map(|row| row.iter().zip(&s).map(|(x, s)| x * s))
        .collect();
    let vt: Vec<Vec<f64>> = (0..count).map(|a| v.column(a)).collect();
    let mut z = probe.map(|mut z| {
        for _ in 0..2 {
            for column in &vt {
                let h = dot(column, &z);
                z.iter_mut().zip(column).for_each(|(x, c)| *x -= h * c);
            }
        }
        let norm = dot(&z, &z).sqrt();
        z.iter_mut().for_each(|x| *x /= norm);
        z
    });
    let mut fitted = vec![0.0; centered.cols];
    let rows = || centered.data.chunks_exact(centered.cols);
    for (row, weights) in rows().zip(scores.chunks_exact(count)) {
        fitted.fill(0.0);
        for (weight, column) in weights.iter().zip(&vt) {
            for (f, x) in fitted.iter_mut().zip(column) {
                *f += weight * x;
            }
        }
        for (x, f) in row.iter().zip(&fitted) {
            discarded_square += (x - f) * (x - f);
            total_square += x * x;
        }
    }
    // Power steps: E z = A z - (U S)(V' z) and E'y = A'y - V ((U S)' y),
    // one pass over A each.
    let mut estimate = 0.0;
    if let Some(z) = z.as_mut() {
        for _ in 0..CHECK_STEPS {
            let vz: Vec<f64> = vt.iter().map(|column| dot(column, z)).collect();
            let mut image = vec![0.0; centered.cols];
            let mut usy = vec![0.0; count];
            let mut rayleigh = 0.0;
            for (row, weights) in rows().zip(scores.chunks_exact(count)) {
                let t = dot(row, z) - dot(weights, &vz);
                rayleigh += t * t;
                for (o, x) in image.iter_mut().zip(row) {
                    *o += t * x;
                }
                for (acc, weight) in usy.iter_mut().zip(weights) {
                    *acc += weight * t;
                }
            }
            for (column, c) in vt.iter().zip(&usy) {
                for (o, x) in image.iter_mut().zip(column) {
                    *o -= c * x;
                }
            }
            // ||E'E z|| / ||E z|| for the unit z: a lower bound on ||E||.
            let norm = dot(&image, &image).sqrt();
            if !(norm > 0.0 && norm.is_finite() && rayleigh > 0.0) {
                break;
            }
            estimate = norm / rayleigh.sqrt();
            z.iter_mut().zip(&image).for_each(|(zj, x)| *zj = x / norm);
        }
    }
    (
        Decomposition {
            u,
            s,
            v,
            total_square,
            discarded_square,
            route,
            krylov_bound: f64::NAN,
            krylov_check: f64::NAN,
            variance_ratio: Vec::new(),
        },
        estimate,
    )
}

#[derive(Clone, Debug)]
pub struct Pca {
    pub num_components: usize,
    pub num_samples: usize,
    /// Calibration column means.
    pub mean: Vec<f64>,
    /// A x p principal axes (rows); loadings are the transpose.
    pub components: Mat,
    pub singular_values: Vec<f64>,
    /// Score variances (n - 1 divisor).
    pub explained_variance: Vec<f64>,
    pub explained_variance_ratio: Vec<f64>,
    pub noise_variance: f64,
    /// n x A calibration scores.
    pub x_scores: Mat,
}

pub struct PcaDiagnostics {
    /// n x A scores.
    pub scores: Mat,
    /// Sum of squared reconstruction residuals per sample.
    pub q_residuals: Vec<f64>,
    /// Sum of `score^2 / explained_variance` per sample.
    pub hotelling_t2: Vec<f64>,
}

/// PCA's `Solver` option.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Solver {
    /// The fastest route whose error bound holds (this port's default; see
    /// the module documentation for its threat model).
    #[default]
    Auto,
    /// The exact SVD only: PATworks' `Solver="full"`.
    Full,
}

impl Solver {
    /// From PATworks' option text: `"full"`, or `"auto"` (this port's).
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "auto" => Ok(Solver::Auto),
            "full" => Ok(Solver::Full),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Solver must be \"auto\" or \"full\"; got \"{name}\"."),
            )),
        }
    }

    /// The option text.
    pub fn name(self) -> &'static str {
        match self {
            Solver::Auto => "auto",
            Solver::Full => "full",
        }
    }
}

impl Pca {
    /// Fit `num_components` components (`None` keeps all `min(n, p)`) with
    /// the default solver, `Solver::Auto`.
    pub fn fit(x: &Mat, num_components: Option<usize>) -> Result<Self> {
        Self::fit_with(x, num_components, Solver::Auto)
    }

    /// Fit with a chosen solver. `Solver::Full` gives exactly the exact
    /// route's model.
    pub fn fit_with(x: &Mat, num_components: Option<usize>, solver: Solver) -> Result<Self> {
        let (n, p) = (x.rows, x.cols);
        if n < 2 {
            return Err(Error::new(
                "patworks:decomposition:TooFewSamples",
                "PCA requires at least two calibration samples.",
            ));
        }
        let max_rank = n.min(p);
        let count = num_components.unwrap_or(max_rank);
        if count < 1 || count > max_rank {
            return Err(Error::new(
                "patworks:decomposition:TooManyComponents",
                format!("NumComponents must be between 1 and min(samples, features) = {max_rank}."),
            ));
        }
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite (no NaN or Inf).",
            ));
        }

        let mean = x.column_means();
        let mut centered = Mat::zeros(n, p);
        for i in 0..n {
            for ((c, v), m) in centered.row_mut(i).iter_mut().zip(x.row(i)).zip(&mean) {
                *c = v - m;
            }
        }
        let route = match solver {
            Solver::Auto => Route::Auto,
            Solver::Full => Route::Exact,
        };
        let svd = decompose(&centered, count, route);
        let variances: Vec<f64> = svd.s.iter().map(|s| s * s / (n - 1) as f64).collect();

        let mut components = Mat::zeros(count, p);
        let mut x_scores = Mat::zeros(n, count);
        for a in 0..count {
            let right = svd.v.column(a);
            // Sign: the loading of largest magnitude (first on ties) is positive.
            let mut best = 0;
            for (j, value) in right.iter().enumerate() {
                if value.abs() > right[best].abs() {
                    best = j;
                }
            }
            let sign = if right[best] < 0.0 { -1.0 } else { 1.0 };
            for (c, value) in components.row_mut(a).iter_mut().zip(&right) {
                *c = sign * value;
            }
            for i in 0..n {
                x_scores.data[i * count + a] = sign * svd.u.get(i, a) * svd.s[a];
            }
        }

        // Mean variance of the min(n, p) - count discarded components.
        let noise_variance = if count < max_rank {
            svd.discarded_square / (n - 1) as f64 / (max_rank - count) as f64
        } else {
            0.0
        };

        Ok(Self {
            num_components: count,
            num_samples: n,
            mean,
            components,
            singular_values: svd.s[..count].to_vec(),
            explained_variance: variances[..count].to_vec(),
            explained_variance_ratio: svd.variance_ratio,
            noise_variance,
            x_scores,
        })
    }

    fn check_features(&self, x: &Mat) -> Result<()> {
        if x.cols != self.mean.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.mean.len(),
                    x.cols
                ),
            ));
        }
        Ok(())
    }

    /// n x A scores of new samples, `X * C' - mean * C'`.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        self.check_features(x)?;
        let count = self.num_components;
        let offsets: Vec<f64> = (0..count)
            .map(|a| dot(&self.mean, self.components.row(a)))
            .collect();
        let mut out = Mat::zeros(x.rows, count);
        for i in 0..x.rows {
            for a in 0..count {
                out.data[i * count + a] = dot(x.row(i), self.components.row(a)) - offsets[a];
            }
        }
        Ok(out)
    }

    /// Rebuild spectra from scores, `scores * C + mean`.
    pub fn inverse_transform(&self, scores: &Mat) -> Result<Mat> {
        if scores.cols != self.num_components {
            return Err(Error::new(
                "patworks:decomposition:ScoreSize",
                "Scores must have one column per retained component.",
            ));
        }
        let p = self.mean.len();
        let mut out = Mat::zeros(scores.rows, p);
        for i in 0..scores.rows {
            let target = out.row_mut(i);
            target.copy_from_slice(&self.mean);
            for a in 0..self.num_components {
                let score = scores.data[i * scores.cols + a];
                for (t, c) in target.iter_mut().zip(self.components.row(a)) {
                    *t += score * c;
                }
            }
        }
        Ok(out)
    }

    /// Scores, Q residuals and Hotelling T2 of samples.
    pub fn diagnostics(&self, x: &Mat) -> Result<PcaDiagnostics> {
        let scores = self.transform(x)?;
        let rebuilt = self.inverse_transform(&scores)?;
        let q_residuals = (0..x.rows)
            .map(|i| {
                x.row(i)
                    .iter()
                    .zip(rebuilt.row(i))
                    .map(|(a, b)| (a - b) * (a - b))
                    .sum()
            })
            .collect();
        let scale: Vec<f64> = self.explained_variance.iter().map(|v| v.sqrt()).collect();
        let largest = scale.iter().cloned().fold(0.0, f64::max);
        let count = self.num_components;
        let hotelling_t2 = (0..x.rows)
            .map(|i| {
                (0..count)
                    .filter(|&a| scale[a] > 1e-12 * largest)
                    .map(|a| {
                        let score = scores.data[i * count + a];
                        score * score / self.explained_variance[a]
                    })
                    .sum()
            })
            .collect();
        Ok(PcaDiagnostics {
            scores,
            q_residuals,
            hotelling_t2,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The first tweak at which `lattice_attack` hides its vector from the
    /// old generator (found by searching tweaks 0, 1, ...).
    const LATTICE_TWEAK: u64 = 377;

    #[test]
    fn reconstructs_rank_two_data_as_in_patworks_test() {
        // EcosystemCompanionTest.eachSolverReconstructsKnownRankTwoData.
        let a = [[1.0, 2.0, -1.0, 3.0, 5.0], [2.0, -1.0, 1.0, 0.0, 4.0]];
        let offset = [1.0, 2.0, 3.0, 4.0, 5.0];
        let mut data = Vec::new();
        for row in 1..=30 {
            let (s, c) = ((row as f64).sin(), (row as f64).cos());
            for j in 0..5 {
                data.push(s * a[0][j] + c * a[1][j] + offset[j]);
            }
        }
        let x = Mat::new(30, 5, data).unwrap();
        let model = Pca::fit(&x, Some(2)).unwrap();
        let rebuilt = model
            .inverse_transform(&model.transform(&x).unwrap())
            .unwrap();
        for (a, b) in rebuilt.data.iter().zip(&x.data) {
            assert!((a - b).abs() < 3e-12);
        }
        assert!((model.explained_variance_ratio.iter().sum::<f64>() - 1.0).abs() < 3e-12);
    }

    #[test]
    fn scores_match_transform_and_signs_are_fixed() {
        let x = Mat::new(
            5,
            3,
            vec![
                2.0, 0.1, 1.0, 4.1, 0.3, 0.8, 6.2, 0.2, 1.1, 7.9, 0.5, 0.7, 10.1, 0.4, 0.9,
            ],
        )
        .unwrap();
        let model = Pca::fit(&x, None).unwrap();
        let scores = model.transform(&x).unwrap();
        for (a, b) in scores.data.iter().zip(&model.x_scores.data) {
            assert!((a - b).abs() < 1e-13);
        }
        for a in 0..model.num_components {
            let row = model.components.row(a);
            let largest = row
                .iter()
                .cloned()
                .fold(0.0f64, |m, v| if v.abs() > m.abs() { v } else { m });
            assert!(largest > 0.0);
            // Score variance equals the explained variance.
            let column = model.x_scores.column(a);
            let var = dot(&column, &column) / 4.0;
            assert!((var - model.explained_variance[a]).abs() < 1e-12);
        }
    }

    #[test]
    fn calibration_t2_sums_to_components_times_n_minus_one() {
        let x = Mat::new(
            6,
            3,
            vec![
                1.0, 0.2, 3.0, 2.0, 0.1, 2.5, 3.5, 0.4, 2.0, 4.0, 0.3, 1.0, 5.5, 0.6, 0.5, 6.0,
                0.5, 0.1,
            ],
        )
        .unwrap();
        let model = Pca::fit(&x, Some(2)).unwrap();
        let d = model.diagnostics(&x).unwrap();
        assert!((d.hotelling_t2.iter().sum::<f64>() - 2.0 * 5.0).abs() < 1e-10);
        let all = Pca::fit(&x, None).unwrap();
        assert!(all
            .diagnostics(&x)
            .unwrap()
            .q_residuals
            .iter()
            .all(|q| *q < 1e-20));
    }

    #[test]
    fn both_routes_give_the_same_model() {
        // 90 x 300 with a decaying spectrum: the auto route takes the
        // leading-triplet path for 6 components (90 >= 64, 6 * 4 <= 90).
        let (n, p) = (90, 300);
        let mut state = 7u64;
        let mut next = || {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
        };
        let mut data = vec![0.0; n * p];
        for c in 0..8 {
            let weight = 0.5f64.powi(c);
            let scores: Vec<f64> = (0..n).map(|_| next()).collect();
            let loadings: Vec<f64> = (0..p).map(|_| next()).collect();
            for i in 0..n {
                for j in 0..p {
                    data[i * p + j] += weight * scores[i] * loadings[j];
                }
            }
        }
        for v in data.iter_mut() {
            *v += 1e-3 * next();
        }
        let x = Mat::new(n, p, data).unwrap();
        let model = Pca::fit(&x, Some(6)).unwrap();
        // The exact route, through the same post-processing.
        let mean = x.column_means();
        let mut centered = x.clone();
        for i in 0..n {
            for (v, m) in centered.row_mut(i).iter_mut().zip(&mean) {
                *v -= m;
            }
        }
        let exact = decompose(&centered, 6, Route::Exact);
        let full = crate::svd::svd_econ(&centered);
        let total: f64 = full.s.iter().map(|s| s * s).sum::<f64>() / (n - 1) as f64;
        let discarded: f64 = full.s[6..]
            .iter()
            .map(|s| s * s / (n - 1) as f64)
            .sum::<f64>()
            / (n.min(p) - 6) as f64;
        assert!((model.noise_variance - discarded).abs() < 1e-9 * discarded);
        for a in 0..6 {
            assert!((model.singular_values[a] - exact.s[a]).abs() < 1e-12 * exact.s[0]);
            let ratio = exact.s[a] * exact.s[a] / (n - 1) as f64 / total;
            assert!((model.explained_variance_ratio[a] - ratio).abs() < 1e-12);
            let column = exact.v.column(a);
            let sign = dot(model.components.row(a), &column).signum();
            for (c, e) in model.components.row(a).iter().zip(&column) {
                assert!((c - sign * e).abs() < 1e-10);
            }
        }
    }

    fn low_rank_plus_noise(n: usize, p: usize, noise: f64, seed: u64) -> Mat {
        let mut state = seed;
        let mut next = || {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
        };
        let f: Vec<f64> = (0..n * 3).map(|_| next()).collect();
        let l: Vec<f64> = (0..3 * p).map(|_| next()).collect();
        let mut data = vec![0.0; n * p];
        for i in 0..n {
            for j in 0..p {
                data[i * p + j] =
                    (0..3).map(|c| f[i * 3 + c] * l[c * p + j]).sum::<f64>() + noise * next();
            }
        }
        Mat::new(n, p, data).unwrap()
    }

    #[test]
    fn noise_variance_stays_accurate_when_noise_is_tiny() {
        // Total minus kept would cancel here (the review's case).
        for (n, p, noise) in [(10, 20, 1e-8), (40, 926, 1e-7), (200, 500, 1e-7)] {
            let x = low_rank_plus_noise(n, p, noise, 3);
            let model = Pca::fit(&x, Some(3)).unwrap();
            let mean = x.column_means();
            let mut c = x.clone();
            for i in 0..n {
                for (v, m) in c.row_mut(i).iter_mut().zip(&mean) {
                    *v -= m;
                }
            }
            let full = crate::svd::svd_econ(&c);
            let expected = full.s[3..].iter().map(|s| s * s).sum::<f64>()
                / (n - 1) as f64
                / (n.min(p) - 3) as f64;
            let relative = (model.noise_variance - expected).abs() / expected;
            assert!(
                relative < 1e-6,
                "{n}x{p}: {} vs {expected} ({relative:.1e})",
                model.noise_variance
            );
        }
    }

    #[test]
    fn extreme_scales_give_scaled_singular_values() {
        let x = low_rank_plus_noise(80, 200, 1e-2, 1);
        let base = Pca::fit(&x, Some(5)).unwrap();
        for scale in [1e-170, 1e-80, 1e80, 1e150] {
            let scaled = Mat::new(80, 200, x.data.iter().map(|v| v * scale).collect()).unwrap();
            let model = Pca::fit(&scaled, Some(5)).unwrap();
            for (a, b) in model.singular_values.iter().zip(&base.singular_values) {
                assert!(
                    (a / scale / b - 1.0).abs() < 1e-12,
                    "scale {scale:e}: {a:e} vs {:e}",
                    b * scale
                );
            }
        }
    }

    #[test]
    fn a_small_gap_at_the_cut_falls_back_to_the_exact_route() {
        // s_6 / s_1 = 1.01e-4 with s_7 = 0.999 s_6: the leading-triplet
        // route's bound is far above the threshold.
        let (n, p) = (100, 300);
        let mut values: Vec<f64> = (0..6).map(|i| (1.01e-4f64).powf(i as f64 / 5.0)).collect();
        values.extend((0..94).map(|i| 1.01e-4 * 0.999 * (1e-3f64).powf(i as f64 / 93.0)));
        let u = crate::svd::svd_econ(&low_rank_plus_noise(n, n, 1.0, 5)).u;
        let v = crate::svd::svd_econ(&low_rank_plus_noise(p, n, 1.0, 6)).u;
        let mut data = vec![0.0; n * p];
        for i in 0..n {
            for j in 0..p {
                data[i * p + j] = (0..n).map(|c| u.get(i, c) * values[c] * v.get(j, c)).sum();
            }
        }
        let a = Mat::new(n, p, data).unwrap();
        let auto = decompose(&a, 6, Route::Auto);
        let exact = decompose(&a, 6, Route::Exact);
        for c in 0..6 {
            let (x, y) = (auto.v.column(c), exact.v.column(c));
            let sign = dot(&x, &y).signum();
            let error = x
                .iter()
                .zip(&y)
                .map(|(p, q)| (p - sign * q).abs())
                .fold(0.0, f64::max);
            assert!(error < 1e-11, "component {c}: {error:.1e}");
        }
    }

    /// An n x p matrix with singular values `values` and random vectors.
    fn with_spectrum(n: usize, p: usize, values: &[f64], seed: u64) -> Mat {
        let r = values.len();
        let u = crate::svd::svd_econ(&low_rank_plus_noise(n, r, 1.0, seed)).u;
        let v = crate::svd::svd_econ(&low_rank_plus_noise(p, r, 1.0, seed + 1)).u;
        let mut data = vec![0.0; n * p];
        for (c, value) in values.iter().enumerate() {
            for i in 0..n {
                let w = u.get(i, c) * value;
                for j in 0..p {
                    data[i * p + j] += w * v.get(j, c);
                }
            }
        }
        Mat::new(n, p, data).unwrap()
    }

    fn centred(x: &Mat) -> Mat {
        let mean = x.column_means();
        let mut c = x.clone();
        for i in 0..x.rows {
            for (v, m) in c.row_mut(i).iter_mut().zip(&mean) {
                *v -= m;
            }
        }
        c
    }

    #[test]
    fn the_krylov_route_gives_the_exact_model() {
        // 300 x 800, a decaying spectrum: Auto takes the Krylov route.
        let mut values: Vec<f64> = (0..8).map(|i| 0.5f64.powi(i)).collect();
        values.extend((0..60).map(|i| 1e-3 * 0.98f64.powi(i)));
        let x = with_spectrum(300, 800, &values, 11);
        let c = centred(&x);
        let auto = decompose(&c, 6, Route::Auto);
        assert_eq!(auto.route, Route::Krylov);
        assert!(auto.krylov_bound < 1e-12);
        let exact = decompose(&c, 6, Route::Exact);
        assert!(
            (auto.discarded_square - exact.discarded_square).abs() < 1e-10 * exact.discarded_square
        );
        for a in 0..6 {
            assert!((auto.s[a] - exact.s[a]).abs() < 1e-13 * exact.s[0]);
            let (x, y) = (auto.v.column(a), exact.v.column(a));
            let sign = dot(&x, &y).signum();
            for (p, q) in x.iter().zip(&y) {
                assert!((p - sign * q).abs() < 1e-12);
            }
        }
        // And through Pca::fit, the same model as the exact route's.
        let model = Pca::fit(&x, Some(6)).unwrap();
        for a in 0..6 {
            assert!((model.singular_values[a] - exact.s[a]).abs() < 1e-13 * exact.s[0]);
        }
    }

    #[test]
    fn repeated_values_beyond_the_block_or_at_the_cut_leave_the_krylov_route() {
        // s_1 repeated 12 times: the block of 7 holds only 7 copies, so the
        // Ritz values show no gap at the cut.
        let mut twelve = vec![1.0; 12];
        twelve.extend((0..40).map(|i| 1e-2 * 0.97f64.powi(i)));
        // s_6 = s_7 exactly.
        let mut at_cut = vec![1.0, 0.8, 0.6, 0.4, 0.3, 0.2, 0.2, 0.2];
        at_cut.extend((0..40).map(|i| 1e-3 * 0.97f64.powi(i)));
        for values in [twelve, at_cut] {
            // Not centred, so that the spectrum is exactly this one.
            let a = with_spectrum(200, 500, &values, 13);
            let auto = decompose(&a, 6, Route::Auto);
            assert_eq!(auto.route, Route::Exact);
        }
    }
    /// Appends `x` made orthonormal to `basis` (Gram-Schmidt, twice).
    fn push_orthonormal(basis: &mut Vec<Vec<f64>>, mut x: Vec<f64>) {
        for _ in 0..2 {
            for q in basis.iter() {
                let h = dot(q, &x);
                x.iter_mut().zip(q).for_each(|(xi, qi)| *xi -= h * qi);
            }
        }
        let norm = dot(&x, &x).sqrt();
        x.iter_mut().for_each(|v| *v /= norm);
        basis.push(x);
    }

    /// `count` pseudo-random orthonormal columns of length `len`, orthogonal
    /// to `against`.
    fn orthonormal(len: usize, count: usize, against: &[Vec<f64>], seed: u64) -> Vec<Vec<f64>> {
        let values = low_rank_plus_noise(1, len * count, 1.0, seed).data;
        let mut basis: Vec<Vec<f64>> = against.to_vec();
        for c in 0..count {
            push_orthonormal(&mut basis, values[c * len..(c + 1) * len].to_vec());
        }
        basis.split_off(against.len())
    }

    #[test]
    fn a_leading_vector_hidden_from_a_fixed_start_block_is_found() {
        // The review's construction: the leading right singular vector is
        // orthogonal to the start block an earlier version always used
        // (seed 0x2545F4914F6CDD1D, keep + 1 = 2 columns); s_1 = 10.1 lay
        // outside every Krylov space it built, and s = 10 was returned. The
        // start block now depends on the data.
        for (n, p) in [(100usize, 300usize), (300, 100), (64, 70)] {
            let r = n.min(p) - 1;
            let mut values = vec![10.1, 10.0, 2.5, 0.625, 0.15625];
            values.extend((0..r - 5).map(|j| 1e-4 * (-0.05 * j as f64).exp()));
            let mut state = 0x2545_F491_4F6C_DD1Du64;
            let old_start: Vec<Vec<f64>> = (0..2)
                .map(|_| {
                    (0..p)
                        .map(|_| {
                            state = state
                                .wrapping_mul(6364136223846793005)
                                .wrapping_add(1442695040888963407);
                            (state >> 11) as f64 / (1u64 << 53) as f64 - 0.5
                        })
                        .collect()
                })
                .collect();
            let mut start = Vec::new();
            for column in old_start {
                push_orthonormal(&mut start, column);
            }
            // V: first column orthogonal to the old start block.
            let v = {
                let mut first = orthonormal(p, 1, &start, 21);
                let rest = orthonormal(p, r - 1, &first, 22);
                first.extend(rest);
                first
            };
            for q in &start {
                assert!(dot(q, &v[0]).abs() < 1e-15);
            }
            // U: centred columns, so that centring leaves the spectrum.
            let ones = vec![1.0 / (n as f64).sqrt(); n];
            let u = orthonormal(n, r, &[ones], 23);
            let mut data = vec![0.0; n * p];
            for c in 0..r {
                for i in 0..n {
                    let w = u[c][i] * values[c];
                    for (d, x) in data[i * p..(i + 1) * p].iter_mut().zip(&v[c]) {
                        *d += w * x;
                    }
                }
            }
            let x = Mat::new(n, p, data).unwrap();
            let model = Pca::fit(&x, Some(1)).unwrap();
            assert!(
                (model.singular_values[0] - 10.1).abs() < 1e-12,
                "{n}x{p}: {}",
                model.singular_values[0]
            );
            let auto = decompose(&centred(&x), 1, Route::Auto);
            assert!((auto.s[0] - 10.1).abs() < 1e-12);
        }
    }

    #[test]
    fn a_matrix_and_its_transpose_take_the_same_route() {
        let mut values: Vec<f64> = (0..8).map(|i| 0.5f64.powi(i)).collect();
        values.extend((0..60).map(|i| 1e-3 * 0.98f64.powi(i)));
        let a = with_spectrum(300, 800, &values, 17);
        let mut t = Mat::zeros(800, 300);
        for i in 0..300 {
            for j in 0..800 {
                t.data[j * 300 + i] = a.get(i, j);
            }
        }
        let (wide, tall) = (decompose(&a, 6, Route::Auto), decompose(&t, 6, Route::Auto));
        assert_eq!(wide.route, Route::Krylov);
        assert_eq!(tall.route, Route::Krylov);
        assert_eq!(wide.s, tall.s);
        assert_eq!(wide.u, tall.v);
        assert_eq!(wide.v, tall.u);
    }

    #[test]
    fn subnormal_data_give_a_finite_model() {
        let base = low_rank_plus_noise(80, 100, 0.1, 9);
        let x = Mat::new(80, 100, base.data.iter().map(|v| v * 1e-310).collect()).unwrap();
        let model = Pca::fit(&x, Some(3)).unwrap();
        let reference = Pca::fit(&base, Some(3)).unwrap();
        assert!(model
            .singular_values
            .iter()
            .all(|s| s.is_finite() && *s > 0.0));
        assert!(model.explained_variance.iter().all(|v| v.is_finite()));
        assert!(model.noise_variance.is_finite());
        assert!(model.components.data.iter().all(|v| v.is_finite()));
        assert!(model.x_scores.data.iter().all(|v| v.is_finite()));
        for (a, b) in model
            .explained_variance_ratio
            .iter()
            .zip(&reference.explained_variance_ratio)
        {
            assert!((a - b).abs() < 1e-6, "{a} vs {b}");
        }
    }
    /// The lattice attack on the earlier start-block generator (a linear
    /// congruential one, keyed by the data's digest): `w` solves
    /// `sum_j w_j a^j = 0 mod 2^64` for the multiplier `a`, so for
    /// `v = w on columns 10.. - w on columns 150..` every start column's
    /// inner product with `v` is an integer multiple of 2^-53 that is
    /// exactly 0 for a few per cent of keys; `tweak` alters two entries in
    /// the last bits until the data's digest gives such a key. The matrix
    /// hides s_1 = 10.001 (right vector v) above s = 10, 2.5, ...
    fn lattice_attack(tweak: u64) -> (Mat, Vec<f64>) {
        let w: [f64; 32] = [
            1., 0., 0., -1., -1., 0., 1., 0., 0., 1., -1., 1., -1., -2., -1., 0., -2., -1., 0., 2.,
            0., 0., -1., -1., 0., 2., -1., -1., 0., 0., 1., 1.,
        ];
        let (m, n, p0, p1) = (128usize, 300usize, 10usize, 150usize);
        let mut hidden = vec![0.0; n];
        for (j, wj) in w.iter().enumerate() {
            hidden[p0 + j] = *wj;
            hidden[p1 + j] = -wj;
        }
        let off: Vec<usize> = (0..n)
            .filter(|j| !(p0..p0 + 32).contains(j) && !(p1..p1 + 32).contains(j))
            .collect();
        // Rows 2i and 2i + 1 = +-Z_i on the other columns, Z of rank 62.
        let r = 62;
        let mut values = vec![10.0, 2.5, 0.625, 0.15625];
        values.extend((0..r - 4).map(|i| 1e-4 * (-0.05 * i as f64).exp()));
        let zu = orthonormal(63, r, &[], 31);
        let zv = orthonormal(off.len(), r, &[], 32);
        let mut z = vec![vec![0.0; off.len()]; 63];
        for c in 0..r {
            let scale = values[c] / 2f64.sqrt();
            for (i, row) in z.iter_mut().enumerate() {
                for (x, vj) in row.iter_mut().zip(&zv[c]) {
                    *x += zu[c][i] * scale * vj;
                }
            }
        }
        z[62][0] += tweak as f64 * 2f64.powi(-60);
        // Row 127 = c * hidden: the centred block has singular value
        // c ||v|| sqrt(127 / 128), made 10.001 with a 40-bit c (exact).
        let norm = dot(&hidden, &hidden).sqrt();
        let c = 10.001 / (norm * (127.0f64 / 128.0).sqrt());
        let e = c.log2().floor() as i32;
        let c = (c * 2f64.powi(39 - e)).round() * 2f64.powi(e - 39);
        let mut x = Mat::zeros(m, n);
        for (i, row) in z.iter().enumerate() {
            for (k, j) in off.iter().enumerate() {
                x.data[2 * i * n + j] = row[k];
                x.data[(2 * i + 1) * n + j] = -row[k];
            }
        }
        for (j, h) in hidden.iter().enumerate() {
            x.data[127 * n + j] += c * h;
        }
        (x, hidden)
    }

    /// The earlier generator's start block (keep + 1 columns) for `key`.
    fn old_start_block(key: u64, columns: usize, n: usize) -> Vec<Vec<f64>> {
        let mut state = key;
        (0..columns)
            .map(|_| {
                (0..n)
                    .map(|_| {
                        state = state
                            .wrapping_mul(6364136223846793005)
                            .wrapping_add(1442695040888963407);
                        (state >> 11) as f64 / (1u64 << 53) as f64 - 0.5
                    })
                    .collect()
            })
            .collect()
    }

    #[test]
    fn the_lattice_attack_on_the_old_generator_does_not_fool_the_new_one() {
        let (x, hidden) = lattice_attack(LATTICE_TWEAK);
        let c = centred(&x);
        // Against the old generator the hidden vector is exactly orthogonal
        // to the start block: that route returned s_1 = 10 (to rounding).
        for column in old_start_block(krylov::digest(&c.data), 2, 300) {
            assert_eq!(dot(&column, &hidden), 0.0);
        }
        let exact = decompose(&c, 1, Route::Exact);
        assert!((exact.s[0] - 10.001).abs() < 1e-9, "{}", exact.s[0]);
        let auto = decompose(&c, 1, Route::Auto);
        assert!(
            (auto.s[0] - exact.s[0]).abs() < 1e-12 * exact.s[0],
            "{:?}: {}",
            auto.route,
            auto.s[0]
        );
        let model = Pca::fit(&x, Some(1)).unwrap();
        assert!((model.singular_values[0] - exact.s[0]).abs() < 1e-12 * exact.s[0]);
    }

    #[test]
    fn the_check_finds_a_singular_value_the_triplets_missed() {
        // Triplets 2..=3 of a matrix passed off as its leading ones: the
        // power steps on A - U S V' find s_1 above them.
        let mut values = vec![10.001, 10.0, 2.5, 0.625];
        values.extend((0..56).map(|i| 1e-3 * 0.95f64.powi(i)));
        let a = with_spectrum(100, 300, &values, 41);
        let full = crate::svd::svd_econ(&a);
        let pick = |m: &Mat| Mat::from_columns(m.rows, &[m.column(1), m.column(2)]);
        let mut stream = Stream::new(7, DOMAIN_CHECK);
        let probe: Vec<f64> = (0..300).map(|_| stream.next() - 0.5).collect();
        let (_, estimate) = from_triplets(
            &a,
            pick(&full.u),
            vec![full.s[1], full.s[2]],
            pick(&full.v),
            Route::Krylov,
            Some(probe.clone()),
        );
        // next = s_4 = 0.625, s_k = 2.5: the threshold is 1.5625.
        assert!(estimate > 9.0, "{estimate}");
        // With the true leading triplets the estimate stays at most s_3.
        let lead = |m: &Mat| Mat::from_columns(m.rows, &[m.column(0), m.column(1)]);
        let (_, estimate) = from_triplets(
            &a,
            lead(&full.u),
            vec![full.s[0], full.s[1]],
            lead(&full.v),
            Route::Krylov,
            Some(probe),
        );
        assert!(estimate <= full.s[2] * (1.0 + 1e-12), "{estimate}");
    }
    #[test]
    fn the_full_solver_is_the_exact_route() {
        let mut values: Vec<f64> = (0..8).map(|i| 0.5f64.powi(i)).collect();
        values.extend((0..60).map(|i| 1e-3 * 0.98f64.powi(i)));
        let x = with_spectrum(300, 800, &values, 11);
        let c = centred(&x);
        assert_eq!(decompose(&c, 6, Route::Auto).route, Route::Krylov);
        let exact = decompose(&c, 6, Route::Exact);
        let full = Pca::fit_with(&x, Some(6), Solver::Full).unwrap();
        assert_eq!(full.singular_values, exact.s);
        let auto = Pca::fit_with(&x, Some(6), Solver::Auto).unwrap();
        let default = Pca::fit(&x, Some(6)).unwrap();
        assert_eq!(auto.singular_values, default.singular_values);
        assert_eq!(Solver::parse("full").unwrap(), Solver::Full);
        assert_eq!(Solver::parse("auto").unwrap(), Solver::Auto);
        assert_eq!(Solver::default(), Solver::Auto);
        assert_eq!(
            Solver::parse("randomized").unwrap_err().id,
            "MATLAB:validators:mustBeMember"
        );
    }
}
