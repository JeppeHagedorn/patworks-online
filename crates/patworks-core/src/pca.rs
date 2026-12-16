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
        // Singular vectors for the kept components only; all singular values.
        let svd = svd_partial(&centered, count);

        let variances: Vec<f64> = svd.s.iter().map(|s| s * s / (n - 1) as f64).collect();
        let total_variance: f64 = variances.iter().sum();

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

        let noise_variance = if count < variances.len() {
            variances[count..].iter().sum::<f64>() / (variances.len() - count) as f64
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
}
