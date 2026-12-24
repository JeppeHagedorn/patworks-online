//! Standard normal variate. Port of `patworks.preprocessing.SNV`.
//!
//! Each spectrum is centred on its own mean and divided by its own standard
//! deviation. PATworks uses the population standard deviation (divide by `p`,
//! not `p - 1`), and a flat spectrum yields NaN; both are kept.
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
        let mean = row.iter().sum::<f64>() / p;
        let spread = (row.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / p).sqrt();
        for (o, v) in out.row_mut(i).iter_mut().zip(row) {
            *o = (v - mean) / spread;
        }
    }
    Ok(out)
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

/// Rows whose spread is numerically zero: population standard deviation at
/// most `1e-12` times the largest absolute value in the row (or exactly zero).
///
/// Stricter than PATworks, which tests `std == 0`: a constant row of 0.1 has
/// a computed mean one ulp away from 0.1, so its spread is about 1e-17, not
/// zero, and SNV turns it into a row of +1 and -1 instead of NaN. Callers that
/// must not let such a row through (the JavaScript API) use this list.
/// Rows with a non-finite value are not reported here; check finiteness first.
pub fn flat_rows(x: &Mat) -> Vec<usize> {
    let p = x.cols as f64;
    (0..x.rows)
        .filter(|&i| {
            let row = x.row(i);
            if !row.iter().all(|v| v.is_finite()) {
                return false;
            }
            let mean = row.iter().sum::<f64>() / p;
            let spread = (row.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / p).sqrt();
            let scale = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
            spread <= 1e-12 * scale || row.iter().all(|v| *v == row[0])
        })
        .collect()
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
    fn flat_rows_catch_constants_that_snv_turns_into_plus_minus_one() {
        // 0.1 is not exact in binary: the computed mean differs by an ulp, so
        // SNV gives finite +-1 values rather than NaN. flat_rows still flags it.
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
        let near = Mat::new(1, 926, vec![0.1; 926]).unwrap();
        assert!(
            snv(&near).unwrap().row(0).iter().all(|v| v.is_finite()),
            "the case PATworks misses"
        );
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
}
