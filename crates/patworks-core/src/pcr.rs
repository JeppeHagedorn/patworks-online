//! Principal component regression of one response. Port of
//! `+patworks/+regression/PCR.m` (with `LinearRegressor.m` for centring,
//! scaling and prediction).
//!
//! Fit, as PATworks: `Z = (X - XMean) ./ XScale` (see [`RegressionOptions`]),
//! `Z = U S V'` (economy SVD), and with `A` components
//!
//! - `XLoadings = V(:, 1:A)`, `XScores = U(:, 1:A) .* s'`;
//! - `ScoreCoefficients = (U(:, 1:A)' * yc) ./ s`;
//! - `B = XLoadings * ScoreCoefficients`, `coef = B ./ XScale'`,
//!   `intercept = yMean - XMean * coef`;
//! - `ExplainedVariance = s.^2 / (n - 1)`,
//!   `ExplainedVarianceRatio = s.^2 / sum(all singular values.^2)`;
//! - `NumComponents` above the numerical rank of `Z`
//!   (`s > max(n, p) * eps(s_1)`) is refused with
//!   `patworks:regression:TooManyComponents`; the message gives the count
//!   asked for and the rank (PATworks' says only that the rank is exceeded).
//!
//! The SVD is the one [`crate::pca`] uses (`pca::decompose`, automatic
//! route): exact one-sided Jacobi, or the leading triplets for few components
//! of a large matrix when they are accurate.
//!
//! Departures from PATworks:
//! - the sign of each component is fixed as in [`crate::pca`] (largest
//!   loading positive); MATLAB's `svd` leaves it to LAPACK. Coefficients and
//!   predictions do not depend on it.
//! - PATworks stores the full numerical `Rank`; here only the check against
//!   `NumComponents` is made (equivalent, since the singular values are
//!   sorted), so that few components of a large matrix need only the leading
//!   singular triplets.
//! - [`Pcr::predict_with`], [`Pcr::predict_all_components`] and
//!   [`Pcr::component_coefficients`] are additions: PCR components are nested
//!   (the SVD does not depend on `A`), so the model with `a` components is
//!   exactly the first `a` terms of this one, as a refit with
//!   `NumComponents = a` would give.
//!
//! Not ported: several responses, `NJobs`, `diagnostics` and `score`. The
//! outlier detectors read a PCR as the PCA of its X instead
//! ([`crate::outliers::Latent::Pcr`], an addition).

use crate::error::{Error, Result};
use crate::linear::{self, RegressionOptions};
use crate::matrix::{dot, Mat};
use crate::pca::{decompose, Route};

#[derive(Clone, Debug)]
pub struct Pcr {
    pub num_components: usize,
    pub options: RegressionOptions,
    pub num_samples: usize,
    /// Calibration column means (zeros without intercept).
    pub x_mean: Vec<f64>,
    /// Column standard deviations (`n - 1`), or ones without scaling.
    pub x_scale: Vec<f64>,
    pub y_mean: f64,
    /// p x A unit loadings (right singular vectors of the scaled block).
    pub x_loadings: Mat,
    /// n x A calibration scores, `Z * P`: the centred (scaled) calibration
    /// rows projected on the loadings (= `U .* s'` to rounding).
    pub x_scores: Mat,
    /// A singular values of the scaled block.
    pub singular_values: Vec<f64>,
    /// A score variances, `s^2 / (n - 1)`.
    pub explained_variance: Vec<f64>,
    /// A shares of the total sum of squares of the scaled block.
    pub explained_variance_ratio: Vec<f64>,
    /// A regression coefficients of y on the scores.
    pub score_coefficients: Vec<f64>,
    /// A x p coefficients in original units; row `a` uses `a + 1` components.
    pub component_coefficients: Mat,
    /// p coefficients in original units, all components.
    pub coef: Vec<f64>,
    /// `y = x . coef + intercept`.
    pub intercept: f64,
}

impl Pcr {
    /// Fit `num_components` principal components of X and regress `y` on
    /// their scores.
    pub fn fit(
        x: &Mat,
        y: &[f64],
        num_components: usize,
        options: RegressionOptions,
    ) -> Result<Self> {
        if num_components < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumComponents must be a positive integer.",
            ));
        }
        let calibration = linear::prepare(x, y, options)?;
        let (n, p) = (x.rows, x.cols);
        let count = num_components;
        if count > n.min(p) {
            // Refused before any decomposition: a full one only to name
            // the rank would cost seconds on large data.
            return Err(Error::new(
                "patworks:regression:TooManyComponents",
                format!(
                    "NumComponents ({count}) exceeds min(samples, features) = {}.",
                    n.min(p)
                ),
            ));
        }
        let svd = decompose(&calibration.z, count, Route::Auto);
        let rank = leading_rank_of(&svd.s[..count], n, p);
        if rank < count {
            return Err(rank_error(count, rank, options, "calibration predictors"));
        }
        let mut x_loadings = Mat::zeros(p, count);
        let mut score_coefficients = Vec::with_capacity(count);
        let mut component_coefficients = Mat::zeros(count, p);
        let mut b = vec![0.0; p];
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
            let left: Vec<f64> = svd.u.column(a).iter().map(|u| sign * u).collect();
            let s = svd.s[a];
            let g = dot(&left, &calibration.yc) / s;
            for (j, value) in right.iter().enumerate() {
                x_loadings.data[j * count + a] = sign * value;
                b[j] += sign * value * g;
            }
            component_coefficients
                .row_mut(a)
                .copy_from_slice(&linear::original_units(&b, &calibration.x_scale));
            score_coefficients.push(g);
        }
        // The scores are the projection Z * P of the centred (scaled)
        // calibration rows on the fitted loadings, the same arithmetic as
        // `transform`, so transform(Xcal) reproduces them exactly. PATworks
        // stores U .* s from LAPACK, which equals Z * P to rounding; the
        // leading-triplet route's U .* s does not, to the 128 eps n that
        // regressionInfluence checks (see `influence`).
        let loadings: Vec<Vec<f64>> = (0..count).map(|a| x_loadings.column(a)).collect();
        let mut x_scores = Mat::zeros(n, count);
        for i in 0..n {
            let row = calibration.z.row(i);
            for (a, loading) in loadings.iter().enumerate() {
                x_scores.data[i * count + a] = dot(row, loading);
            }
        }
        let coef = component_coefficients.row(count - 1).to_vec();
        let intercept = linear::intercept(calibration.y_mean, &calibration.x_mean, &coef);
        let singular_values = svd.s[..count].to_vec();
        let explained_variance = singular_values
            .iter()
            .map(|s| s * s / (n - 1) as f64)
            .collect();
        let explained_variance_ratio = singular_values
            .iter()
            .map(|s| s * s / svd.total_square)
            .collect();
        Ok(Self {
            num_components: count,
            options,
            num_samples: n,
            x_mean: calibration.x_mean,
            x_scale: calibration.x_scale,
            y_mean: calibration.y_mean,
            x_loadings,
            x_scores,
            singular_values,
            explained_variance,
            explained_variance_ratio,
            score_coefficients,
            component_coefficients,
            coef,
            intercept,
        })
    }

    /// Predicted responses with all fitted components.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        linear::check_predictors(x, self.x_mean.len())?;
        Ok(linear::predict_rows(
            x,
            &self.x_mean,
            &self.coef,
            self.y_mean,
        ))
    }

    /// Predicted responses with the leading `components` principal components.
    pub fn predict_with(&self, x: &Mat, components: usize) -> Result<Vec<f64>> {
        linear::check_predictors(x, self.x_mean.len())?;
        self.check_count(components)?;
        Ok(linear::predict_rows(
            x,
            &self.x_mean,
            self.component_coefficients.row(components - 1),
            self.y_mean,
        ))
    }

    /// A x n predictions: row `a` uses the leading `a + 1` components.
    pub fn predict_all_components(&self, x: &Mat) -> Result<Mat> {
        linear::check_predictors(x, self.x_mean.len())?;
        let mut out = Mat::zeros(self.num_components, x.rows);
        for a in 0..self.num_components {
            let row = linear::predict_rows(
                x,
                &self.x_mean,
                self.component_coefficients.row(a),
                self.y_mean,
            );
            out.row_mut(a).copy_from_slice(&row);
        }
        Ok(out)
    }

    /// n x A scores of new samples, `((X - XMean) ./ XScale) * XLoadings`.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        linear::check_predictors(x, self.x_mean.len())?;
        let count = self.num_components;
        let loadings: Vec<Vec<f64>> = (0..count).map(|a| self.x_loadings.column(a)).collect();
        let mut out = Mat::zeros(x.rows, count);
        let mut buffer = vec![0.0; x.cols];
        for i in 0..x.rows {
            for (((b, v), m), s) in buffer
                .iter_mut()
                .zip(x.row(i))
                .zip(&self.x_mean)
                .zip(&self.x_scale)
            {
                *b = (v - m) / s;
            }
            for (a, loading) in loadings.iter().enumerate() {
                out.data[i * count + a] = dot(&buffer, loading);
            }
        }
        Ok(out)
    }

    /// Coefficients in original units for the leading `components` components.
    pub fn coef_with(&self, components: usize) -> Result<Vec<f64>> {
        self.check_count(components)?;
        Ok(self.component_coefficients.row(components - 1).to_vec())
    }

    /// Intercept of the model with the leading `components` components.
    pub fn intercept_with(&self, components: usize) -> Result<f64> {
        let coef = self.coef_with(components)?;
        Ok(linear::intercept(self.y_mean, &self.x_mean, &coef))
    }

    fn check_count(&self, components: usize) -> Result<()> {
        if components < 1 || components > self.num_components {
            return Err(Error::new(
                "patworks:regression:ComponentCount",
                format!("Choose between 1 and {} components.", self.num_components),
            ));
        }
        Ok(())
    }
}

/// Singular values above PATworks' tolerance `max(n, p) * eps(s_1)`,
/// counted from the largest (NaN counts as below).
fn leading_rank_of(s: &[f64], n: usize, p: usize) -> usize {
    let tolerance = n.max(p) as f64 * linear::spacing(s[0]);
    s.iter().take_while(|v| **v > tolerance).count()
}

/// The numerical rank of the centred (scaled) block of `x`, counted among
/// its leading `count` singular values, so at most `count`: what
/// [`Pcr::fit`] with `count` components checks, at the same cost.
pub fn leading_rank(x: &Mat, y: &[f64], options: RegressionOptions, count: usize) -> Result<usize> {
    let calibration = linear::prepare(x, y, options)?;
    let (n, p) = (x.rows, x.cols);
    let count = count.min(n.min(p));
    if count == 0 {
        return Ok(0);
    }
    let svd = decompose(&calibration.z, count, Route::Auto);
    Ok(leading_rank_of(&svd.s[..count], n, p))
}

/// `TooManyComponents` naming the count asked for and the rank of `what`.
pub(crate) fn rank_error(
    count: usize,
    rank: usize,
    options: RegressionOptions,
    what: &str,
) -> Error {
    let block = match (options.fit_intercept, options.scale) {
        (true, false) => "centred ",
        (true, true) => "autoscaled ",
        (false, true) => "scaled ",
        (false, false) => "",
    };
    Error::new(
        "patworks:regression:TooManyComponents",
        format!(
            "NumComponents ({count}) exceeds the numerical rank ({rank}) of the {block}{what}: \
             choose at most {rank} components."
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn toy() -> (Mat, Vec<f64>) {
        let mut data = Vec::new();
        let mut y = Vec::new();
        for i in 0..12 {
            let t = i as f64;
            let c1 = 1.0 + 0.3 * t + 0.2 * (1.3 * t).sin();
            let c2 = 0.5 + 0.4 * (0.7 * t).cos();
            for j in 0..6 {
                let s = j as f64;
                data.push(
                    c1 * (-(s - 1.5) * (s - 1.5) / 2.0).exp()
                        + c2 * (-(s - 4.0) * (s - 4.0) / 3.0).exp()
                        + 0.01 * (1.7 * t * s + 0.3 * s).sin(),
                );
            }
            y.push(2.0 * c1 - 0.5 * c2 + 0.01 * (3.3 * t).sin());
        }
        (Mat::new(12, 6, data).unwrap(), y)
    }

    #[test]
    fn all_components_is_least_squares() {
        // With rank(Zc) = p components PCR is OLS: residuals orthogonal to X.
        let (x, y) = toy();
        for scale in [false, true] {
            let options = RegressionOptions {
                fit_intercept: true,
                scale,
            };
            let model = Pcr::fit(&x, &y, 6, options).unwrap();
            let fitted = model.predict(&x).unwrap();
            let residual: Vec<f64> = y.iter().zip(&fitted).map(|(a, b)| a - b).collect();
            assert!(residual.iter().sum::<f64>().abs() < 1e-11);
            for j in 0..6 {
                assert!(dot(&x.column(j), &residual).abs() < 1e-9);
            }
            assert!((model.explained_variance_ratio.iter().sum::<f64>() - 1.0).abs() < 1e-13);
        }
    }

    #[test]
    fn paths_agree_with_refits_and_scores() {
        let (x, y) = toy();
        let options = RegressionOptions {
            fit_intercept: true,
            scale: true,
        };
        let model = Pcr::fit(&x, &y, 4, options).unwrap();
        let all = model.predict_all_components(&x).unwrap();
        let scores = model.transform(&x).unwrap();
        for a in 1..=4 {
            let refit = Pcr::fit(&x, &y, a, options).unwrap();
            let direct = refit.predict(&x).unwrap();
            let path = model.predict_with(&x, a).unwrap();
            for i in 0..x.rows {
                assert!((direct[i] - path[i]).abs() < 1e-12);
                assert!((all.get(a - 1, i) - path[i]).abs() < 1e-14);
                let via_coef = dot(x.row(i), &refit.coef) + refit.intercept;
                assert!((via_coef - direct[i]).abs() < 1e-11);
            }
            assert!((model.intercept_with(a).unwrap() - refit.intercept).abs() < 1e-11);
        }
        for i in 0..x.rows {
            let from_scores: f64 = (0..4)
                .map(|a| scores.get(i, a) * model.score_coefficients[a])
                .sum::<f64>()
                + model.y_mean;
            assert!((from_scores - all.get(3, i)).abs() < 1e-12);
            for a in 0..4 {
                assert!((scores.get(i, a) - model.x_scores.get(i, a)).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn without_intercept_the_model_passes_through_the_origin() {
        let (x, y) = toy();
        let options = RegressionOptions {
            fit_intercept: false,
            scale: false,
        };
        let model = Pcr::fit(&x, &y, 6, options).unwrap();
        assert_eq!(model.intercept, 0.0);
        let fitted = model.predict(&x).unwrap();
        let residual: Vec<f64> = y.iter().zip(&fitted).map(|(a, b)| a - b).collect();
        for j in 0..6 {
            assert!(dot(&x.column(j), &residual).abs() < 1e-9);
        }
    }

    #[test]
    fn errors_use_patworks_ids() {
        let (x, y) = toy();
        let options = RegressionOptions::default();
        // 12 centred rows of 6 variables: rank 6, but a duplicated column
        // leaves the rank at 6 of 7.
        let mut wide = Vec::new();
        for i in 0..12 {
            wide.extend_from_slice(x.row(i));
            wide.push(x.get(i, 0));
        }
        let wide = Mat::new(12, 7, wide).unwrap();
        assert!(Pcr::fit(&wide, &y, 6, options).is_ok());
        let error = Pcr::fit(&wide, &y, 7, options).unwrap_err();
        assert_eq!(error.id, "patworks:regression:TooManyComponents");
        assert!(
            error.message.contains("(7)") && error.message.contains("rank (6)"),
            "{}",
            error.message
        );
        // Above min(n, p): refused before any decomposition.
        let error = Pcr::fit(&x.select_rows(&[0, 1, 2, 3]), &y[..4], 5, options).unwrap_err();
        assert!(
            error
                .message
                .contains("(5) exceeds min(samples, features) = 4"),
            "{}",
            error.message
        );
        assert_eq!(leading_rank(&wide, &y, options, 7).unwrap(), 6);
        assert_eq!(leading_rank(&wide, &y, options, 3).unwrap(), 3);
        assert_eq!(
            Pcr::fit(&x, &y, 0, options).unwrap_err().id,
            "MATLAB:validators:mustBePositive"
        );
        assert_eq!(
            Pcr::fit(&x, &y[..5], 2, options).unwrap_err().id,
            "patworks:regression:ResponseSize"
        );
        let one = x.select_rows(&[0]);
        assert_eq!(
            Pcr::fit(&one, &y[..1], 1, options).unwrap_err().id,
            "patworks:regression:TooFewSamples"
        );
        let model = Pcr::fit(&x, &y, 2, options).unwrap();
        assert_eq!(
            model.predict(&x.select_columns(0, 5)).unwrap_err().id,
            "patworks:estimator:FeatureMismatch"
        );
        assert_eq!(
            model.predict_with(&x, 3).unwrap_err().id,
            "patworks:regression:ComponentCount"
        );
        // Constant spectra have rank 0.
        let flat = Mat::new(3, 2, vec![1.0; 6]).unwrap();
        assert_eq!(
            Pcr::fit(&flat, &[1.0, 2.0, 3.0], 1, options)
                .unwrap_err()
                .id,
            "patworks:regression:TooManyComponents"
        );
    }
}
