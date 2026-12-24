//! Standard normal variate. Port of `patworks.preprocessing.SNV`.
//!
//! Each spectrum is centred on its own mean and divided by its own standard
//! deviation. PATworks uses the population standard deviation (divide by `p`,
//! not `p - 1`), and a flat spectrum yields NaN; both are kept. Which spectra
//! count as flat ([`is_flat`]) is one rule for every step that divides by the
//! spread of a spectrum.
//!
//! SNV is row-wise and learns nothing from other samples, so applying it
//! before a cross-validation split is identical to applying it inside every
//! fold.

use crate::error::{Error, Result};
use crate::matrix::Mat;

/// SNV-transform every row of `x`.
pub fn snv(x: &Mat) -> Result<Mat> {
    if x.cols < 2 {
        return Err(Error::new(
            "patworks:preprocessing:TooFewFeatures",
            "SNV needs at least two variables; one variable has no spread.",
        ));
    }
    let p = x.cols as f64;
    let mut out = Mat::zeros(x.rows, x.cols);
    for i in 0..x.rows {
        let row = x.row(i);
        if is_flat(row) {
            out.row_mut(i).fill(f64::NAN);
            continue;
        }
        let mean = row.iter().sum::<f64>() / p;
        let spread = deviation(row.iter().copied(), mean, p);
        for (o, v) in out.row_mut(i).iter_mut().zip(row) {
            *o = (v - mean) / spread;
        }
    }
    Ok(out)
}

/// `sqrt(sum((v - mean)^2) / divisor)`. Where the squares leave the range of
/// a double, as for a spectrum in units below about 1e-140 or above 1e152, the
/// deviations are divided by the largest of them first: their squares would
/// vanish, and a spectrum with contrast would count as one without.
pub(crate) fn deviation(
    values: impl Iterator<Item = f64> + Clone,
    mean: f64,
    divisor: f64,
) -> f64 {
    let squares = |unit: f64| -> f64 {
        let part = |v: f64| (v - mean) / unit;
        values.clone().map(|v| part(v) * part(v)).sum()
    };
    let direct = squares(1.0);
    if direct.is_nan() || (1e-280..f64::INFINITY).contains(&direct) {
        return (direct / divisor).sqrt();
    }
    let peak = values.clone().fold(0.0f64, |m, v| m.max((v - mean).abs()));
    if peak == 0.0 || !peak.is_finite() {
        return peak;
    }
    peak * (squares(peak) / divisor).sqrt()
}

/// `flatRows` of PATworks: is the range of `values` at most `p * eps` times
/// their largest absolute value? A constant spectrum is, also with the
/// rounding a smoothing step leaves on it. Not one with a value that is not
/// finite.
pub(crate) fn constant_to_rounding(values: &[f64]) -> bool {
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    for v in values {
        if !v.is_finite() {
            return false;
        }
        low = low.min(*v);
        high = high.max(*v);
    }
    high - low <= values.len() as f64 * f64::EPSILON * low.abs().max(high.abs())
}

/// Do `values` have no contrast beyond rounding? Either rule is enough:
///
/// - the population standard deviation is at most `1e-12` times the largest
///   absolute value (this port's own rule);
/// - PATworks' `flatRows`, [`constant_to_rounding`]. Up to about 9000 values
///   the first rule contains it, beyond that neither contains the other.
///
/// A constant row of 0.1 has a computed mean one ulp away from 0.1, so its
/// spread is about 1e-17, not zero: divided by it, the row became +1 and -1.
/// Values that are not finite are not flat; check finiteness first.
pub(crate) fn is_flat(values: &[f64]) -> bool {
    if constant_to_rounding(values) {
        return true;
    }
    if !values.iter().all(|v| v.is_finite()) {
        return false;
    }
    let p = values.len() as f64;
    let mean = values.iter().sum::<f64>() / p;
    let spread = deviation(values.iter().copied(), mean, p);
    let scale = values.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    spread <= 1e-12 * scale
}

/// [`is_flat`] of `row` at `indices`.
pub(crate) fn is_flat_at(row: &[f64], indices: &[usize]) -> bool {
    is_flat(&indices.iter().map(|&j| row[j]).collect::<Vec<f64>>())
}

/// Is `row` flat, or flat on the channels whose weight is not 0? The others
/// do not take part in a weighted regression, whose intercept then fits the
/// spectrum exactly.
pub(crate) fn is_flat_where_weighted(row: &[f64], weights: &[f64]) -> bool {
    if is_flat(row) {
        return true;
    }
    if !weights.contains(&0.0) {
        return false;
    }
    let used = row.iter().zip(weights).filter(|(_, w)| **w != 0.0);
    is_flat(&used.map(|(v, _)| *v).collect::<Vec<f64>>())
}

/// PATworks' `undefinedSlope`: is the fitted `slope` of `row` against the
/// reference of a scatter correction only rounding? The row is flat where it
/// is weighted, or the slope is within `p * eps` of the absolute sum of its
/// own terms, `slope = sum(row * weights * operator)`, as for a spectrum that
/// the baseline terms describe completely.
pub(crate) fn undefined_slope(row: &[f64], weights: &[f64], slope: f64, operator: &[f64]) -> bool {
    let terms: f64 = row
        .iter()
        .zip(weights)
        .zip(operator)
        .map(|((v, w), h)| (v * w * h).abs())
        .sum();
    slope.abs() <= row.len() as f64 * f64::EPSILON * terms || is_flat_where_weighted(row, weights)
}

/// The rows of `x` that are flat ([`is_flat`]).
pub fn flat_rows(x: &Mat) -> Vec<usize> {
    (0..x.rows).filter(|&i| is_flat(x.row(i))).collect()
}

/// Number of flat spectra (zero standard deviation) in `x`; SNV returns NaN
/// for those rows (PATworks warns `patworks:preprocessing:FlatSpectrum`).
pub fn count_flat_spectra(x: &Mat) -> usize {
    (0..x.rows)
        .filter(|&i| {
            let row = x.row(i);
            row.iter().all(|v| *v == row[0])
        })
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_have_zero_mean_and_unit_population_std() {
        let x = Mat::new(2, 4, vec![1.0, 2.0, 4.0, 8.0, -3.0, 0.5, 0.25, 10.0]).unwrap();
        let z = snv(&x).unwrap();
        for i in 0..2 {
            let row = z.row(i);
            let mean = row.iter().sum::<f64>() / 4.0;
            let var = row.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / 4.0;
            assert!(mean.abs() < 1e-15);
            assert!((var - 1.0).abs() < 1e-14);
        }
    }

    #[test]
    fn removes_offset_and_multiplicative_scatter() {
        let base = [0.1, 0.4, 0.9, 0.3, 0.2];
        let mut data = base.to_vec();
        data.extend(base.iter().map(|v| 3.7 * v + 0.6));
        let z = snv(&Mat::new(2, 5, data).unwrap()).unwrap();
        for j in 0..5 {
            assert!((z.get(0, j) - z.get(1, j)).abs() < 1e-13);
        }
    }

    #[test]
    fn flat_spectrum_gives_nan_as_in_patworks() {
        let x = Mat::new(1, 3, vec![2.0, 2.0, 2.0]).unwrap();
        assert!(snv(&x).unwrap().data.iter().all(|v| v.is_nan()));
        assert_eq!(count_flat_spectra(&x), 1);
    }

    #[test]
    fn flat_rows_catch_constants_whose_mean_is_rounded() {
        // 0.1 is not exact in binary: the computed mean differs by an ulp, and
        // divided by that spread the row would be +-1 rather than NaN.
        let x = Mat::new(
            4,
            4,
            vec![
                0.1,
                0.1,
                0.1,
                0.1, //
                1.0,
                2.0,
                3.0,
                4.0, //
                3.2,
                3.2,
                3.2,
                3.2, //
                f64::NAN,
                1.0,
                1.0,
                1.0,
            ],
        )
        .unwrap();
        assert_eq!(flat_rows(&x), vec![0, 2]);
        assert!(snv(&x).unwrap().row(0).iter().all(|v| v.is_nan()));
        let near = Mat::new(1, 926, vec![0.1; 926]).unwrap();
        assert!(snv(&near).unwrap().row(0).iter().all(|v| v.is_nan()));
        assert_eq!(flat_rows(&near), vec![0]);
    }

    #[test]
    fn one_variable_is_an_error() {
        let x = Mat::new(2, 1, vec![1.0, 2.0]).unwrap();
        assert_eq!(
            snv(&x).unwrap_err().id,
            "patworks:preprocessing:TooFewFeatures"
        );
    }

    #[test]
    fn either_rule_for_flat_spectra_is_enough() {
        // 10 values that differ by 2e-13: a range of 900 eps, over PATworks'
        // 10 eps, and a deviation under this port's 1e-12.
        let alternating = |p: usize, by: f64| -> Vec<f64> {
            (0..p).map(|j| 1.0 + by * (j % 2) as f64).collect()
        };
        let near = alternating(10, 2e-13);
        assert!(!constant_to_rounding(&near) && is_flat(&near));
        // 20,000 values that differ by 4e-12: under 20,000 eps, and over 1e-12.
        let long = alternating(20_000, 4e-12);
        assert!(constant_to_rounding(&long) && is_flat(&long));
        assert!(!is_flat(&alternating(20_000, 5e-12)) && !is_flat(&alternating(10, 3e-12)));
        assert!(!is_flat(&[f64::NAN, 1.0]) && !is_flat(&[f64::INFINITY; 2]));
        // In any units: the squares of these deviations are no doubles.
        for unit in [1e-300, 1e-170, 1e-150, 1e160, 1e300] {
            let scaled = |row: &[f64]| row.iter().map(|v| v * unit).collect::<Vec<f64>>();
            assert!(!is_flat(&scaled(&alternating(10, 3e-12))), "{unit:e}");
            assert!(is_flat(&scaled(&near)) && is_flat(&[unit; 10]), "{unit:e}");
            let shape = [1.0, 2.0, 4.0, 8.0, 3.0];
            let plain = snv(&Mat::new(1, 5, shape.to_vec()).unwrap()).unwrap();
            let z = snv(&Mat::new(1, 5, scaled(&shape)).unwrap()).unwrap();
            for (a, b) in z.data.iter().zip(&plain.data) {
                assert!((a - b).abs() <= 1e-14, "{unit:e}: {a} against {b}");
            }
        }
        // On the weighted channels alone.
        let row = [2.0, 2.0, 5.0, 2.0];
        assert!(is_flat_where_weighted(&row, &[1.0, 3.0, 0.0, 1.0]) && is_flat_at(&row, &[0, 1, 3]));
        assert!(!is_flat_where_weighted(&row, &[1.0, 3.0, 0.1, 1.0]) && !is_flat_at(&row, &[0, 2]));
    }
}
