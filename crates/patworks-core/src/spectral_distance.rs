//! Distances between every pair of spectra in two sets. Port of
//! `patworks.metrics.spectralDistance`.
//!
//! `D[i][j]` compares row `i` of X with row `j` of Y: Euclidean, Manhattan,
//! cosine (1 - cosine similarity), correlation (1 - Pearson r across the
//! variables), spectral angle (radians) or Mahalanobis (the sample
//! covariance of calibration spectra, optionally regularised).
//!
//! PATworks' numerical safeguards are kept, because its tests pin them:
//!
//! - norms scale each row by its largest magnitude first, so `[3 4] 1e200`
//!   is 5e200 and a difference that overflows to infinity stays infinite;
//! - directional methods normalise each row by its largest magnitude and
//!   then its length (`unitSpectralDirections`), and the correlation
//!   centres each spectrum after a binary rescaling (`centerAcrossBands`),
//!   so 1e280 X + 4e280 has the correlations of X;
//! - cosine and correlation are half the squared chord of the unit
//!   directions (capped at 2), the angle is the half-angle form
//!   `2 atan2(|u - v|, |u + v|)`, accurate near 0 and π;
//! - the Mahalanobis geometry is the SVD of the binary-rescaled, centred
//!   differences to the first calibration spectrum; distances are computed in
//!   dimensionless coordinates and rescaled by powers of two, so calibration
//!   spectra from 1e-250 to realmax give the same answer.
//!
//! An all-zero (or, for correlation, flat) spectrum has no direction: its row
//! or column is NaN and it is listed as undefined.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::svd::svd_econ;

/// The distance of [`spectral_distance`] (PATworks `Method`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DistanceMethod {
    Euclidean,
    Manhattan,
    Cosine,
    Correlation,
    SpectralAngle,
    Mahalanobis,
}

impl DistanceMethod {
    /// PATworks' names: "euclidean", "manhattan", "cosine", "correlation",
    /// "spectral-angle", "mahalanobis".
    pub fn parse(name: &str) -> Result<Self> {
        Ok(match name {
            "euclidean" => DistanceMethod::Euclidean,
            "manhattan" => DistanceMethod::Manhattan,
            "cosine" => DistanceMethod::Cosine,
            "correlation" => DistanceMethod::Correlation,
            "spectral-angle" => DistanceMethod::SpectralAngle,
            "mahalanobis" => DistanceMethod::Mahalanobis,
            _ => {
                return Err(Error::new(
                    "MATLAB:validators:mustBeMember",
                    format!(
                        "Method must be \"euclidean\", \"manhattan\", \"cosine\", \"correlation\", \"spectral-angle\" or \"mahalanobis\"; got \"{name}\"."
                    ),
                ))
            }
        })
    }

    pub fn name(&self) -> &'static str {
        match self {
            DistanceMethod::Euclidean => "euclidean",
            DistanceMethod::Manhattan => "manhattan",
            DistanceMethod::Cosine => "cosine",
            DistanceMethod::Correlation => "correlation",
            DistanceMethod::SpectralAngle => "spectral-angle",
            DistanceMethod::Mahalanobis => "mahalanobis",
        }
    }
}

/// The distances and PATworks' `DETAILS`.
#[derive(Clone, Debug)]
pub struct SpectralDistance {
    pub method: DistanceMethod,
    /// n x m distances.
    pub distances: Mat,
    /// Rows of X without a direction (NaN rows).
    pub undefined_samples: Vec<bool>,
    /// Rows of Y without a direction (NaN columns).
    pub undefined_references: Vec<bool>,
    /// Mahalanobis: calibration rows (0 otherwise).
    pub calibration_rows: usize,
    /// Mahalanobis: the rank of the calibration covariance kept.
    pub calibration_rank: Option<usize>,
    pub regularization: f64,
}

/// The binary exponent of MATLAB's `[~, e] = log2(v)`: `v = f 2^e` with
/// `0.5 <= |f| < 1`; 0 for 0, infinities and NaN.
pub(crate) fn binary_exponent(v: f64) -> i32 {
    if v == 0.0 || !v.is_finite() {
        return 0;
    }
    let bits = v.abs().to_bits();
    let raw = ((bits >> 52) & 0x7ff) as i32;
    if raw == 0 {
        // Subnormal: scale into the normal range first.
        return binary_exponent(v * 2f64.powi(64)) - 64;
    }
    raw - 1022
}

/// MATLAB's `pow2(x, e)`: `x 2^e`, in steps so that neither factor overflows.
pub(crate) fn ldexp(mut x: f64, mut e: i32) -> f64 {
    while e > 1000 {
        x *= 2f64.powi(1000);
        e -= 1000;
    }
    while e < -1000 {
        x *= 2f64.powi(-1000);
        e += 1000;
    }
    x * 2f64.powi(e)
}

/// PATworks `rowNorm`: the 2-norm of a row scaled by its largest magnitude.
pub(crate) fn row_norm(row: &[f64]) -> f64 {
    let mut scale = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    if scale == 0.0 || scale.is_infinite() {
        scale = 1.0;
    }
    scale
        * row
            .iter()
            .map(|v| (v / scale) * (v / scale))
            .sum::<f64>()
            .sqrt()
}

/// PATworks `unitSpectralDirections`: each row divided by its largest
/// magnitude, then by its length; all-zero rows stay zero and are undefined.
fn unit_directions(x: &mut Mat) -> Vec<bool> {
    let mut undefined = vec![false; x.rows];
    for (i, flag) in undefined.iter_mut().enumerate() {
        let row = x.row_mut(i);
        let largest = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        *flag = largest == 0.0;
        let largest = if *flag { 1.0 } else { largest };
        row.iter_mut().for_each(|v| *v /= largest);
        let length = if *flag {
            1.0
        } else {
            row.iter().map(|v| v * v).sum::<f64>().sqrt()
        };
        row.iter_mut().for_each(|v| *v /= length);
    }
    undefined
}

/// PATworks `centerAcrossBands`: binary rescaling, then each spectrum minus
/// its first value and its mean (small deviations survive large offsets).
fn center_across_bands(x: &mut Mat) {
    for i in 0..x.rows {
        let row = x.row_mut(i);
        let largest = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let e = binary_exponent(largest);
        row.iter_mut().for_each(|v| *v = ldexp(*v, -(e - 1)));
        let first = row[0];
        row.iter_mut().for_each(|v| *v -= first);
        let mean = row.iter().sum::<f64>() / row.len() as f64;
        row.iter_mut().for_each(|v| *v -= mean);
    }
}

struct Geometry {
    /// p x r orthonormal basis of the calibration covariance.
    basis: Vec<Vec<f64>>,
    axis_sd: Vec<f64>,
    null_sd: f64,
    scale_exponent: i32,
    relative_scale: f64,
}

fn calibration_geometry(c: Option<&Mat>, bands: usize, ridge: f64) -> Result<Geometry> {
    let c = c.ok_or_else(|| {
        Error::new(
            "patworks:metrics:DistanceCalibration",
            "Supply the calibration spectra for Mahalanobis distance.",
        )
    })?;
    if c.rows < 2 || c.cols != bands {
        return Err(Error::new(
            "patworks:metrics:DistanceCalibration",
            "Calibration must have at least two rows and the same spectral width.",
        ));
    }
    // Differences to the first spectrum, halved only if they overflow.
    let first = c.row(0).to_vec();
    let mut differences = c.clone();
    for i in 0..c.rows {
        for (v, f) in differences.row_mut(i).iter_mut().zip(&first) {
            *v -= f;
        }
    }
    let halved = differences.data.iter().any(|v| v.is_infinite());
    if halved {
        for i in 0..c.rows {
            let row = c.row(i);
            for (j, v) in differences.row_mut(i).iter_mut().enumerate() {
                *v = row[j] / 2.0 - first[j] / 2.0;
            }
        }
    }
    let largest = differences.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let exponent = binary_exponent(largest);
    differences
        .data
        .iter_mut()
        .for_each(|v| *v = ldexp(*v, -(exponent - 1)));
    let means = differences.column_means();
    for i in 0..c.rows {
        for (v, m) in differences.row_mut(i).iter_mut().zip(&means) {
            *v -= m;
        }
    }
    let svd = svd_econ(&differences);
    let s = &svd.s;
    let s1 = s.first().copied().unwrap_or(0.0);
    let cutoff = c.rows.max(c.cols) as f64 * spacing(s1);
    let keep: Vec<usize> = (0..s.len()).filter(|&k| s[k] > cutoff).collect();
    if keep.is_empty() || (ridge == 0.0 && keep.len() < bands) {
        return Err(Error::new(
            "patworks:metrics:DistanceCovariance",
            "Use varying calibration spectra. Rank-deficient covariance requires positive Regularization.",
        ));
    }
    Ok(Geometry {
        basis: keep.iter().map(|&k| svd.v.column(k)).collect(),
        axis_sd: keep
            .iter()
            .map(|&k| (s[k] / s1).hypot(ridge.sqrt()))
            .collect(),
        null_sd: ridge.sqrt(),
        scale_exponent: exponent - 1 + i32::from(halved),
        relative_scale: s1 / ((c.rows - 1) as f64).sqrt(),
    })
}

/// MATLAB's `eps(x)`: the spacing of doubles at |x|.
pub(crate) fn spacing(x: f64) -> f64 {
    let x = x.abs();
    if !x.is_finite() {
        return f64::NAN;
    }
    if x < f64::MIN_POSITIVE {
        return f64::from_bits(1); // 2^-1074
    }
    let e = binary_exponent(x) - 1; // x = f 2^e, 1 <= f < 2
    ldexp(1.0, e - 52)
}

fn mahalanobis_norm(delta: &[f64], g: &Geometry, halved: bool) -> f64 {
    let largest = delta.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let exponent = binary_exponent(largest);
    let unit: Vec<f64> = delta.iter().map(|v| ldexp(*v, -(exponent - 1))).collect();
    let projected: Vec<f64> = g
        .basis
        .iter()
        .map(|b| b.iter().zip(&unit).map(|(x, y)| x * y).sum())
        .collect();
    let scaled: Vec<f64> = projected
        .iter()
        .zip(&g.axis_sd)
        .map(|(p, s)| p / s)
        .collect();
    let mut d = row_norm(&scaled);
    if g.basis.len() < delta.len() {
        let mut remainder = unit.clone();
        for (b, p) in g.basis.iter().zip(&projected) {
            for (r, v) in remainder.iter_mut().zip(b) {
                *r -= p * v;
            }
        }
        d = d.hypot(row_norm(&remainder) / g.null_sd);
    }
    ldexp(
        d / g.relative_scale,
        exponent - 1 - g.scale_exponent + i32::from(halved),
    )
}

/// Every distance between the rows of `x` (n x p) and `y` (m x p).
/// `calibration` and `regularization` (>= 0) are for Mahalanobis only
/// (`patworks:metrics:DistanceOptions` otherwise).
pub fn spectral_distance(
    x: &Mat,
    y: &Mat,
    method: DistanceMethod,
    calibration: Option<&Mat>,
    regularization: f64,
) -> Result<SpectralDistance> {
    for (m, name) in [(x, "X"), (y, "Y")] {
        if m.rows == 0 || m.cols == 0 || !m.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                format!("{name} must be a nonempty matrix of finite numbers."),
            ));
        }
    }
    if !(regularization.is_finite() && regularization >= 0.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonnegative",
            "Regularization must be a finite number of at least 0.",
        ));
    }
    if x.cols != y.cols {
        return Err(Error::new(
            "patworks:metrics:DistanceWidth",
            "X and Y must contain the same spectral bands in the same order.",
        ));
    }
    let p = x.cols;
    let mut out = SpectralDistance {
        method,
        distances: Mat::zeros(x.rows, y.rows),
        undefined_samples: vec![false; x.rows],
        undefined_references: vec![false; y.rows],
        calibration_rows: 0,
        calibration_rank: None,
        regularization,
    };
    let geometry = if method == DistanceMethod::Mahalanobis {
        if let Some(c) = calibration {
            if c.rows > 0 && !c.is_finite() {
                return Err(Error::new(
                    "MATLAB:validators:mustBeFinite",
                    "Calibration must be finite.",
                ));
            }
        }
        let g = calibration_geometry(calibration, p, regularization)?;
        out.calibration_rows = calibration.map_or(0, |c| c.rows);
        out.calibration_rank = Some(g.basis.len());
        Some(g)
    } else {
        if calibration.is_some_and(|c| c.rows > 0) || regularization != 0.0 {
            return Err(Error::new(
                "patworks:metrics:DistanceOptions",
                "Calibration and Regularization apply to Mahalanobis distance.",
            ));
        }
        None
    };
    let directional = matches!(
        method,
        DistanceMethod::Cosine | DistanceMethod::Correlation | DistanceMethod::SpectralAngle
    );
    let (mut a, mut b) = (x.clone(), y.clone());
    if directional {
        if method == DistanceMethod::Correlation {
            center_across_bands(&mut a);
            center_across_bands(&mut b);
        }
        out.undefined_samples = unit_directions(&mut a);
        out.undefined_references = unit_directions(&mut b);
    }
    let mut delta = vec![0.0; p];
    for j in 0..b.rows {
        let reference = b.row(j);
        for i in 0..a.rows {
            let sample = a.row(i);
            for k in 0..p {
                delta[k] = sample[k] - reference[k];
            }
            let value = match method {
                DistanceMethod::Euclidean => row_norm(&delta),
                DistanceMethod::Manhattan => delta.iter().map(|v| v.abs()).sum(),
                DistanceMethod::Cosine | DistanceMethod::Correlation => {
                    (0.5 * delta.iter().map(|v| v * v).sum::<f64>()).min(2.0)
                }
                DistanceMethod::SpectralAngle => {
                    let sum: Vec<f64> = sample.iter().zip(reference).map(|(u, v)| u + v).collect();
                    2.0 * row_norm(&delta).atan2(row_norm(&sum))
                }
                DistanceMethod::Mahalanobis => {
                    let overflow = delta.iter().any(|v| v.is_infinite());
                    if overflow {
                        for k in 0..p {
                            delta[k] = sample[k] / 2.0 - reference[k] / 2.0;
                        }
                    }
                    mahalanobis_norm(&delta, geometry.as_ref().unwrap(), overflow)
                }
            };
            out.distances.data[i * b.rows + j] = value;
        }
    }
    for i in 0..a.rows {
        for j in 0..b.rows {
            if out.undefined_samples[i] || out.undefined_references[j] {
                out.distances.data[i * b.rows + j] = f64::NAN;
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(rows: usize, cols: usize, v: &[f64]) -> Mat {
        Mat::new(rows, cols, v.to_vec()).unwrap()
    }

    #[test]
    fn exponents_match_matlab_log2() {
        assert_eq!(binary_exponent(1.0), 1);
        assert_eq!(binary_exponent(0.5), 0);
        assert_eq!(binary_exponent(3.0), 2);
        assert_eq!(binary_exponent(f64::MAX), 1024);
        assert_eq!(binary_exponent(f64::from_bits(1)), -1073);
        assert_eq!(spacing(1.0), f64::EPSILON);
        assert_eq!(ldexp(0.75, 1024) / 2f64.powi(1000), 0.75 * 2f64.powi(24));
    }

    #[test]
    fn euclidean_and_manhattan() {
        let x = m(3, 2, &[0., 0., 3., 4., -3., 4.]);
        let y = m(2, 2, &[0., 0., 3., 0.]);
        let d = spectral_distance(&x, &y, DistanceMethod::Euclidean, None, 0.0).unwrap();
        let want = [0., 3., 5., 4., 5., 52f64.sqrt()];
        for (a, b) in d.distances.data.iter().zip(want) {
            assert!((a - b).abs() < 1e-13);
        }
        let big = spectral_distance(
            &m(1, 1, &[f64::MAX]),
            &m(1, 1, &[-f64::MAX]),
            DistanceMethod::Euclidean,
            None,
            0.0,
        )
        .unwrap();
        assert_eq!(big.distances.data[0], f64::INFINITY);
    }
}
