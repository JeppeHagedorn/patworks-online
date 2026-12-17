//! Multiple linear regression (ordinary least squares) of one response.
//! Port of `+patworks/+regression/MLR.m` and
//! `+patworks/+regression/+internal/linearSolve.m` (with `LinearRegressor.m`
//! for centring, scaling and prediction).
//!
//! `Z = (X - XMean) ./ XScale` (see [`RegressionOptions`]) is solved by a
//! rank-aware SVD, `Z = U S V'`: the numerical rank counts the singular values
//! above `max(n, p) * eps(s_1)` and the coefficients are the minimum-norm
//! least-squares solution on them,
//! `B = V(:, 1:r) * ((U(:, 1:r)' * yc) ./ s(1:r))` (Golub and Reinsch 1970).
//! With more variables than samples, or collinear variables, this fits the
//! calibration set exactly (or as well as the rank allows) and is not refused.
//! A rank of zero (constant X) gives zero coefficients: the model predicts
//! the mean response.
//!
//! The SVD is [`crate::svd::svd_econ`] (one-sided Jacobi) where PATworks calls
//! LAPACK; the rank and the solution are the same up to rounding as long as
//! no singular value lies within rounding of the tolerance. LAPACK scales
//! internally; the Jacobi SVD forms sums of squares, which overflow above
//! about 1e154 and lose digits below about 1e-154. So, as
//! [`crate::pca`] does, `Z` is first multiplied by an exact power of two
//! near its largest magnitude when that magnitude is beyond `2^±64`, and the
//! solution is scaled back (the rank test is unchanged by an exact power of
//! two).
//!
//! Not ported: several responses, `NJobs`, `diagnostics` and `score`.

use crate::error::Result;
use crate::linear::{self, RegressionOptions};
use crate::matrix::{dot, Mat};
use crate::svd::svd_econ;

#[derive(Clone, Debug)]
pub struct Mlr {
    pub options: RegressionOptions,
    pub num_samples: usize,
    /// Calibration column means (zeros without intercept).
    pub x_mean: Vec<f64>,
    /// Column standard deviations (`n - 1`), or ones without scaling.
    pub x_scale: Vec<f64>,
    pub y_mean: f64,
    /// Numerical rank of the centred (scaled) calibration X.
    pub rank: usize,
    /// p coefficients in original units.
    pub coef: Vec<f64>,
    /// `y = x . coef + intercept`.
    pub intercept: f64,
}

impl Mlr {
    /// Least-squares fit of `y` on the columns of `x`.
    pub fn fit(x: &Mat, y: &[f64], options: RegressionOptions) -> Result<Self> {
        let calibration = linear::prepare(x, y, options)?;
        let (b, rank) = linear_solve(&calibration.z, &calibration.yc);
        let coef = linear::original_units(&b, &calibration.x_scale);
        let intercept = linear::intercept(calibration.y_mean, &calibration.x_mean, &coef);
        Ok(Self {
            options,
            num_samples: x.rows,
            x_mean: calibration.x_mean,
            x_scale: calibration.x_scale,
            y_mean: calibration.y_mean,
            rank,
            coef,
            intercept,
        })
    }

    /// Predicted responses, `(X - XMean) * coef + yMean`.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        linear::check_predictors(x, self.x_mean.len())?;
        Ok(linear::predict_rows(
            x,
            &self.x_mean,
            &self.coef,
            self.y_mean,
        ))
    }
}

/// `linearSolve`: minimum-norm least-squares solution of `a * b = rhs` and
/// the numerical rank of `a`.
pub fn linear_solve(a: &Mat, rhs: &[f64]) -> (Vec<f64>, usize) {
    let p = a.cols;
    if a.rows == 0 || p == 0 {
        return (vec![0.0; p], 0);
    }
    // Solve (a * 2^-e) b' = rhs, then b = b' * 2^-e: exact powers of two.
    let largest = a.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let exponent = if largest > 0.0 && largest.is_finite() {
        largest.log2().round() as i32
    } else {
        0
    };
    let rescale = exponent.abs() > 64;
    let svd = if rescale {
        let scaled: Vec<f64> = a
            .data
            .iter()
            .map(|v| times_power_of_two(*v, -exponent))
            .collect();
        svd_econ(&Mat::new(a.rows, p, scaled).unwrap())
    } else {
        svd_econ(a)
    };
    let tolerance = a.rows.max(p) as f64 * linear::spacing(svd.s[0]);
    let rank = svd.s.iter().take_while(|s| **s > tolerance).count();
    let mut b = vec![0.0; p];
    for c in 0..rank {
        let g = dot(&svd.u.column(c), rhs) / svd.s[c];
        for (target, v) in b.iter_mut().zip(svd.v.column(c)) {
            *target += v * g;
        }
    }
    if rescale {
        for value in b.iter_mut() {
            *value = times_power_of_two(*value, -exponent);
        }
    }
    (b, rank)
}

/// `value * 2^k` in two steps, so that neither factor overflows for
/// `|k|` up to about 2100 (the range of exponents of finite doubles).
pub(crate) fn times_power_of_two(value: f64, k: i32) -> f64 {
    let half = k / 2;
    value * 2f64.powi(half) * 2f64.powi(k - half)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_through_four_points_as_in_patworks_test() {
        // AuditModelFixesTest.scoreAcceptsARowOfResponses: the line through
        // (1..4, [0 2 4 10]) explains 51.2 of 56 (R^2 = 32/35).
        let x = Mat::new(4, 1, vec![1.0, 2.0, 3.0, 4.0]).unwrap();
        let y = [0.0, 2.0, 4.0, 10.0];
        let model = Mlr::fit(&x, &y, RegressionOptions::default()).unwrap();
        assert!((model.coef[0] - 3.2).abs() < 1e-14);
        assert!((model.intercept + 4.0).abs() < 1e-14);
        assert_eq!(model.rank, 1);
        let fitted = model.predict(&x).unwrap();
        let ss: f64 = y.iter().zip(&fitted).map(|(a, b)| (a - b) * (a - b)).sum();
        assert!((1.0 - ss / 56.0 - 32.0 / 35.0).abs() < 1e-12);
    }

    #[test]
    fn identity_through_origin() {
        // AuditModelFixesTest: MLR of (-5:5)' on itself.
        let values: Vec<f64> = (-5..=5).map(f64::from).collect();
        let x = Mat::new(11, 1, values.clone()).unwrap();
        let model = Mlr::fit(&x, &values, RegressionOptions::default()).unwrap();
        assert!((model.coef[0] - 1.0).abs() < 1e-15);
        assert!(model.intercept.abs() < 1e-15);
    }

    #[test]
    fn collinear_columns_give_the_minimum_norm_solution() {
        // Column 2 = column 1: the solution splits the slope equally.
        let x = Mat::new(4, 2, vec![1.0, 1.0, 2.0, 2.0, 3.0, 3.0, 5.0, 5.0]).unwrap();
        let y = [2.0, 4.0, 6.0, 10.0];
        let model = Mlr::fit(&x, &y, RegressionOptions::default()).unwrap();
        assert_eq!(model.rank, 1);
        assert!((model.coef[0] - 1.0).abs() < 1e-14);
        assert!((model.coef[1] - 1.0).abs() < 1e-14);
        // Scaling does not change predictions (both columns have one scale).
        let scaled = Mlr::fit(
            &x,
            &y,
            RegressionOptions {
                fit_intercept: true,
                scale: true,
            },
        )
        .unwrap();
        for (a, b) in scaled
            .predict(&x)
            .unwrap()
            .iter()
            .zip(model.predict(&x).unwrap())
        {
            assert!((a - b).abs() < 1e-13);
        }
    }

    #[test]
    fn wide_data_are_fitted_exactly() {
        // 4 samples, 6 variables: rank 3 after centring, exact fit.
        let x = Mat::new(
            4,
            6,
            vec![
                1.0, 0.3, 2.0, 0.1, 5.0, 1.1, //
                2.0, 0.1, 1.5, 0.4, 4.0, 1.3, //
                0.5, 0.7, 2.5, 0.2, 6.0, 0.9, //
                3.0, 0.2, 1.0, 0.8, 3.5, 1.7,
            ],
        )
        .unwrap();
        let y = [1.0, 2.0, 0.5, 4.0];
        let model = Mlr::fit(&x, &y, RegressionOptions::default()).unwrap();
        assert_eq!(model.rank, 3);
        for (a, b) in model.predict(&x).unwrap().iter().zip(&y) {
            assert!((a - b).abs() < 1e-12);
        }
    }

    #[test]
    fn extreme_magnitudes_give_the_exact_solution() {
        // Overflow of the Jacobi sums of squares (1e160) or loss of digits
        // (1e-160) gave rank 0 or 5 correct digits before rescaling.
        for scale in [1e160, 1e-160, 1e200, 1e-200, 1e300, 1e-300] {
            let x = Mat::new(4, 1, vec![scale, 2.0 * scale, 3.0 * scale, 4.0 * scale]).unwrap();
            let model = Mlr::fit(&x, &[0.0, 2.0, 4.0, 10.0], RegressionOptions::default()).unwrap();
            assert_eq!(model.rank, 1, "scale {scale:e}");
            assert!(
                (model.coef[0] * scale / 3.2 - 1.0).abs() < 1e-14,
                "scale {scale:e}"
            );
            assert!((model.intercept + 4.0).abs() < 1e-13, "scale {scale:e}");
            let at = Mat::new(1, 1, vec![5.0 * scale]).unwrap();
            assert!((model.predict(&at).unwrap()[0] - 12.0).abs() < 1e-12);

            // Three variables, y exactly linear: coef = beta / scale.
            let design = [
                [1.0, 0.0, 2.0],
                [0.0, 1.0, 1.0],
                [2.0, 1.0, 0.0],
                [1.0, 3.0, 1.0],
                [4.0, 0.0, 1.0],
                [0.0, 2.0, 5.0],
            ];
            let beta = [1.5, -2.0, 0.25];
            let data: Vec<f64> = design.iter().flatten().map(|v| v * scale).collect();
            let y: Vec<f64> = design
                .iter()
                .map(|r| 3.0 + r.iter().zip(&beta).map(|(a, b)| a * b).sum::<f64>())
                .collect();
            let x = Mat::new(6, 3, data).unwrap();
            let model = Mlr::fit(&x, &y, RegressionOptions::default()).unwrap();
            assert_eq!(model.rank, 3, "scale {scale:e}");
            for (c, b) in model.coef.iter().zip(&beta) {
                assert!(
                    (c * scale / b - 1.0).abs() < 1e-13,
                    "scale {scale:e}: {c:e}"
                );
            }
            assert!((model.intercept - 3.0).abs() < 1e-12, "scale {scale:e}");
        }
    }

    #[test]
    fn constant_spectra_predict_the_mean() {
        let x = Mat::new(3, 2, vec![2.0; 6]).unwrap();
        let model = Mlr::fit(&x, &[1.0, 2.0, 6.0], RegressionOptions::default()).unwrap();
        assert_eq!(model.rank, 0);
        assert_eq!(model.coef, vec![0.0, 0.0]);
        assert_eq!(model.predict(&x).unwrap(), vec![3.0; 3]);
    }
}
