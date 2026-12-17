//! Calibration shared by the linear regressors [`crate::pcr`] and
//! [`crate::mlr`]. Port of `+patworks/+regression/+internal/LinearRegressor.m`
//! (`prepareCalibration`, `finalizeCalibration`, `predict`) for one response.
//!
//! PATworks conventions kept:
//! - `fit_intercept = true` centres X and y on the calibration means; with
//!   `false` the means are zero and the model passes through the origin;
//! - `scale = true` also divides each variable by its standard deviation
//!   (`n - 1` divisor); a variable whose deviation is exactly zero keeps a
//!   scale of 1 (`XScale(XScale == 0) = 1`, unlike PLS, which uses `<= eps`);
//! - coefficients are returned in original units, `coef = B ./ XScale'`,
//!   `intercept = yMean - XMean * coef`, and predictions are
//!   `(X - XMean) * coef + yMean`.

use crate::error::{Error, Result};
use crate::matrix::Mat;

/// Options of `patworks.regression.PCR` and `patworks.regression.MLR`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RegressionOptions {
    /// Centre X and y on the calibration means (`FitIntercept`, default true).
    pub fit_intercept: bool,
    /// Also divide each variable by its standard deviation (`Scale`, default false).
    pub scale: bool,
}

impl Default for RegressionOptions {
    fn default() -> Self {
        Self {
            fit_intercept: true,
            scale: false,
        }
    }
}

/// Centred (and scaled) calibration block and the statistics that undo it.
pub(crate) struct Calibration {
    pub x_mean: Vec<f64>,
    pub x_scale: Vec<f64>,
    pub y_mean: f64,
    /// n x p, `(X - XMean) ./ XScale`.
    pub z: Mat,
    /// `y - yMean`.
    pub yc: Vec<f64>,
}

/// `prepareCalibration`: validate X and y, then centre and scale.
pub(crate) fn prepare(x: &Mat, y: &[f64], options: RegressionOptions) -> Result<Calibration> {
    let (n, p) = (x.rows, x.cols);
    if n == 0 || p == 0 || y.is_empty() {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Spectra and responses must be nonempty.",
        ));
    }
    if !x.is_finite() || !y.iter().all(|v| v.is_finite()) {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra and responses must be finite (no NaN or Inf).",
        ));
    }
    if y.len() != n {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            "Responses must have one row per input sample.",
        ));
    }
    if n < 2 {
        return Err(Error::new(
            "patworks:regression:TooFewSamples",
            "At least two calibration rows are required.",
        ));
    }
    let (x_mean, y_mean) = if options.fit_intercept {
        (x.column_means(), y.iter().sum::<f64>() / n as f64)
    } else {
        (vec![0.0; p], 0.0)
    };
    let mut x_scale = vec![1.0; p];
    if options.scale {
        // std(X, 0, 1) about the column means, whatever FitIntercept says.
        let means = x.column_means();
        let mut ss = vec![0.0; p];
        for i in 0..n {
            for ((s, v), m) in ss.iter_mut().zip(x.row(i)).zip(&means) {
                *s += (v - m) * (v - m);
            }
        }
        for (scale, s) in x_scale.iter_mut().zip(&ss) {
            let value = (s / (n - 1) as f64).sqrt();
            *scale = if value == 0.0 { 1.0 } else { value };
        }
    }
    let mut z = Mat::zeros(n, p);
    for i in 0..n {
        for (((target, v), m), s) in z
            .row_mut(i)
            .iter_mut()
            .zip(x.row(i))
            .zip(&x_mean)
            .zip(&x_scale)
        {
            *target = (v - m) / s;
        }
    }
    let yc = y.iter().map(|v| v - y_mean).collect();
    Ok(Calibration {
        x_mean,
        x_scale,
        y_mean,
        z,
        yc,
    })
}

/// `finalizeCalibration`: coefficients of the scaled block in original units.
pub(crate) fn original_units(b: &[f64], x_scale: &[f64]) -> Vec<f64> {
    b.iter().zip(x_scale).map(|(b, s)| b / s).collect()
}

/// `intercept = yMean - XMean * coef`.
pub(crate) fn intercept(y_mean: f64, x_mean: &[f64], coef: &[f64]) -> f64 {
    y_mean - x_mean.iter().zip(coef).map(|(m, b)| m * b).sum::<f64>()
}

/// `(X - XMean) * coef + yMean` for every row, as `linearPredict`.
pub(crate) fn predict_rows(x: &Mat, x_mean: &[f64], coef: &[f64], y_mean: f64) -> Vec<f64> {
    (0..x.rows)
        .map(|i| {
            x.row(i)
                .iter()
                .zip(x_mean)
                .zip(coef)
                .map(|((v, m), b)| (v - m) * b)
                .sum::<f64>()
                + y_mean
        })
        .collect()
}

/// `validatePredictors`: finite, and as wide as the calibration data.
pub(crate) fn check_predictors(x: &Mat, width: usize) -> Result<()> {
    if x.cols != width {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            format!("Expected {width} variables, received {}.", x.cols),
        ));
    }
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra must be finite (no NaN or Inf).",
        ));
    }
    Ok(())
}

/// MATLAB `eps(x)`: the distance from `|x|` to the next larger double.
/// `eps(0)` is the smallest subnormal, `2^-1074`.
pub(crate) fn spacing(x: f64) -> f64 {
    let exponent = (x.abs().to_bits() >> 52) & 0x7ff;
    if exponent == 0x7ff {
        f64::NAN
    } else if exponent > 52 {
        f64::from_bits((exponent - 52) << 52)
    } else if exponent == 0 {
        f64::from_bits(1)
    } else {
        // 2^(exponent - 1075) is subnormal: bit (exponent - 1) of the mantissa.
        f64::from_bits(1u64 << (exponent - 1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spacing_is_matlab_eps() {
        assert_eq!(spacing(1.0), f64::EPSILON);
        assert_eq!(spacing(-1.0), f64::EPSILON);
        assert_eq!(spacing(1.5), f64::EPSILON);
        assert_eq!(spacing(2.0), 2.0 * f64::EPSILON);
        assert_eq!(spacing(0.0), f64::from_bits(1));
        assert_eq!(spacing(1e-310), f64::from_bits(1));
        assert_eq!(spacing(f64::MIN_POSITIVE), f64::from_bits(1));
        // eps(2^-1000) = 2^-1052, a subnormal.
        assert_eq!(spacing(2f64.powi(-1000)), f64::from_bits(1 << 22));
        assert_eq!(spacing(1000.0), 2f64.powi(9 - 52));
        assert!(spacing(f64::INFINITY).is_nan());
    }

    #[test]
    fn scale_keeps_one_for_constant_variables_only() {
        let x = Mat::new(3, 2, vec![1.0, 5.0, 2.0, 5.0, 4.0, 5.0]).unwrap();
        let options = RegressionOptions {
            fit_intercept: true,
            scale: true,
        };
        let c = prepare(&x, &[1.0, 2.0, 3.0], options).unwrap();
        assert_eq!(c.x_scale[1], 1.0);
        assert!((c.x_scale[0] - (7.0f64 / 3.0).sqrt()).abs() < 1e-15);
        assert_eq!(c.z.column(1), vec![0.0; 3]);
    }

    #[test]
    fn without_intercept_nothing_is_centred() {
        let x = Mat::new(2, 1, vec![1.0, 3.0]).unwrap();
        let c = prepare(
            &x,
            &[2.0, 4.0],
            RegressionOptions {
                fit_intercept: false,
                scale: true,
            },
        )
        .unwrap();
        assert_eq!((c.x_mean[0], c.y_mean), (0.0, 0.0));
        // Scaled by std about the mean (sqrt(2)), not about zero.
        assert!((c.z.data[1] - 3.0 / 2f64.sqrt()).abs() < 1e-15);
        assert_eq!(c.yc, vec![2.0, 4.0]);
    }
}
