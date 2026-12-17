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
//! Not ported: the `covariance_eigh` and `randomized` solvers, whitening, a
//! variance-fraction component count and missing-value handling.

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::svd::svd_partial;
use crate::topsvd::svd_top;

/// Which decomposition `Pca::fit` uses.
#[derive(Clone, Copy, Debug, PartialEq)]
#[doc(hidden)]
pub enum Route {
    /// Leading triplets (`topsvd`) for few components of a large matrix,
    /// unless the kept spectrum is too ill-conditioned for it; else exact.
    Auto,
    /// The full Jacobi SVD (`svd::svd_partial`).
    Exact,
    /// Always the leading-triplet route (tests and measurements).
    Top,
}

/// Leading `count` singular triplets and the total sum of squares.
#[doc(hidden)]
pub struct Decomposition {
    pub u: Mat,
    pub s: Vec<f64>,
    pub v: Mat,
    pub total_square: f64,
    /// Sum of the discarded squared singular values when known exactly (the
    /// exact route); else it is `total_square` minus the kept ones.
    pub discarded_square: Option<f64>,
}

/// Smallest `min(n, p)` for the leading-triplet route, and the largest share
/// of it the kept components may be.
const TOP_MIN_RANK: usize = 64;
const TOP_MAX_SHARE: usize = 4;
/// The route squares the condition number of the kept spectrum: below this
/// `s_count / s_1` the exact route is used instead (see BENCHMARKS.md).
const TOP_MIN_RATIO: f64 = 1e-4;

#[doc(hidden)]
pub fn decompose(centered: &Mat, count: usize, route: Route) -> Decomposition {
    let max_rank = centered.rows.min(centered.cols);
    let total_square: f64 = centered.data.iter().map(|v| v * v).sum();
    let wants_top = match route {
        Route::Exact => false,
        Route::Top => true,
        Route::Auto => max_rank >= TOP_MIN_RANK && count * TOP_MAX_SHARE <= max_rank,
    };
    if wants_top {
        let top = svd_top(centered, count);
        let well_conditioned = top.s[0] > 0.0 && top.s[count - 1] >= TOP_MIN_RATIO * top.s[0];
        if route == Route::Top || well_conditioned {
            return Decomposition {
                u: top.u,
                s: top.s,
                v: top.v,
                total_square,
                discarded_square: None,
            };
        }
    }
    let svd = svd_partial(centered, count);
    Decomposition {
        u: svd.u,
        s: svd.s[..count].to_vec(),
        v: svd.v,
        // As PATworks: the total and the discarded share from the singular values.
        total_square: svd.s.iter().map(|s| s * s).sum(),
        discarded_square: Some(svd.s[count..].iter().map(|s| s * s).sum()),
    }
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

impl Pca {
    /// Fit `num_components` components (`None` keeps all `min(n, p)`).
    pub fn fit(x: &Mat, num_components: Option<usize>) -> Result<Self> {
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
        let svd = decompose(&centered, count, Route::Auto);
        let variances: Vec<f64> = svd.s.iter().map(|s| s * s / (n - 1) as f64).collect();
        let total_variance = svd.total_square / (n - 1) as f64;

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

        // Mean variance of the discarded components: (total - kept) spread
        // over the min(n, p) - count components PATworks averages.
        let noise_variance = if count < max_rank {
            (total_variance - variances[..count].iter().sum::<f64>()).max(0.0)
                / (max_rank - count) as f64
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
            explained_variance_ratio: variances[..count]
                .iter()
                .map(|v| v / total_variance)
                .collect(),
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
        // Known as a difference on this route: an absolute error of order eps * total.
        assert!((model.noise_variance - discarded).abs() < 1e-13 * total);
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
}
