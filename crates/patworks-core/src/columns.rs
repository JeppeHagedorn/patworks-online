//! Column statistics for scaling, with channels that repeat one value found
//! by comparing the values (`patworks.internal.columnSD`).
//!
//! The mean of repeated decimals is off by rounding: fifteen times 1000.1
//! has the mean 1000.1000000000003 and a computed standard deviation of
//! about 1e-13, not 0. Dividing by it would make a predictor of a channel
//! without information, and a new sample that differs there by 1e-6 would
//! come out near 1e10. So a column whose computed deviation is small enough
//! for it is compared with its first value, and a constant one has scale 1.
//!
//! Every scaled model uses these functions, and nothing else decides whether
//! a column is constant. (`StandardScaler` has scikit-learn's test, as in
//! PATworks.)

use crate::matrix::Mat;

/// Which columns repeat their first value in every row (`all(X == X(1, :), 1)`).
pub(crate) fn constant_columns(x: &Mat) -> Vec<bool> {
    (0..x.cols).map(|j| repeats(x, j)).collect()
}

/// Does column `j` repeat its first value? (Stops at the first other one.)
fn repeats(x: &Mat, j: usize) -> bool {
    (1..x.rows).all(|i| x.data[i * x.cols + j] == x.data[j])
}

/// `columnSD`: the sample standard deviations (n - 1) about `mean`, 1 for a
/// constant column and for a deviation of exactly 0 (one row included), and
/// which columns are constant. Only a deviation of at most `sqrt(eps)` times
/// the first value can be that of a constant column, so only those are
/// compared.
pub(crate) fn column_sd(x: &Mat, mean: &[f64]) -> (Vec<f64>, Vec<bool>) {
    let n = x.rows;
    let mut squares = vec![0.0; x.cols];
    for i in 0..n {
        for ((s, v), m) in squares.iter_mut().zip(x.row(i)).zip(mean) {
            *s += (v - m) * (v - m);
        }
    }
    let root = f64::EPSILON.sqrt();
    let mut constant = vec![false; x.cols];
    let sd = squares
        .iter()
        .enumerate()
        .map(|(j, s)| {
            let sd = if n > 1 {
                (s / (n - 1) as f64).sqrt()
            } else {
                0.0
            };
            constant[j] = n > 0 && sd <= root * x.data[j].abs() && repeats(x, j);
            if constant[j] || sd == 0.0 {
                1.0
            } else {
                sd
            }
        })
        .collect();
    (sd, constant)
}

/// [`column_sd`] with, besides, 1 for a deviation of at most eps
/// (`preparePLSBlocks`): such a column holds only the rounding error of an
/// earlier step, for example the ends of a mirrored derivative.
pub(crate) fn pls_scale(x: &Mat, mean: &[f64]) -> Vec<f64> {
    let (mut sd, _) = column_sd(x, mean);
    sd.iter_mut()
        .filter(|s| **s <= f64::EPSILON)
        .for_each(|s| *s = 1.0);
    sd
}

/// [`pls_scale`] of one response.
pub(crate) fn pls_response_scale(y: &[f64], mean: f64) -> f64 {
    let ss = y.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>();
    let sd = (ss / (y.len() - 1) as f64).sqrt();
    if sd <= f64::EPSILON || y.iter().all(|v| *v == y[0]) {
        1.0
    } else {
        sd
    }
}

/// `mean`, with a constant column's own value in the place of its rounded
/// mean: centred, the column is then exactly 0 and adds nothing to a rank.
pub(crate) fn exact_mean(x: &Mat, mut mean: Vec<f64>, constant: &[bool]) -> Vec<f64> {
    for ((m, first), constant) in mean.iter_mut().zip(x.row(0)).zip(constant) {
        if *constant {
            *m = *first;
        }
    }
    mean
}

/// `patworks.internal.coverageRank`: the smallest rank `k` with
/// `k / (n + 1) >= coverage`, `n + 1` when no rank among `n` values reaches
/// it. The ceiling of the product is one too many where the product rounds
/// above the integer it equals in decimal: 0.55 * 100 is 55.000000000000007.
pub(crate) fn coverage_rank(n: usize, coverage: f64) -> usize {
    let total = n as f64 + 1.0;
    let rank = (total * coverage).floor();
    let short = rank / total < coverage;
    rank as usize + usize::from(short)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_coverage_that_a_rank_reaches_has_that_rank() {
        // Every k / (n + 1) has rank k and the next double rank k + 1.
        for n in 1..=2000 {
            for k in 1..=n {
                let c = k as f64 / (n + 1) as f64;
                assert_eq!(coverage_rank(n, c), k, "{k} of {n}");
                assert_eq!(coverage_rank(n, c.next_up()), k + 1, "above {k} of {n}");
            }
        }
        assert_eq!(coverage_rank(99, 0.55), 55);
        assert_eq!(coverage_rank(18, 0.95), 19); // 18.05: none of 18 reaches it
        assert_eq!(coverage_rank(99, 1e-300), 1);
    }

    #[test]
    fn constant_columns_have_scale_one_and_small_real_variation_is_kept() {
        // ConstantChannelScalingTest, columnSDSeparatesConstantFromVaryingColumns:
        // the SD of 1..7 is sqrt(28/6); 1e-12 of it, and a relative variation
        // of 1e-9, are real variation.
        let mut dead = vec![0.1, 0.3, 0.7, 1.1, 3.3];
        dead.extend((0..12).map(|k| 1000.1 + 0.1 * k as f64));
        dead.push(0.0);
        let c = dead.len();
        let mut data = Vec::new();
        for i in 1..=7 {
            let t = i as f64;
            data.extend_from_slice(&dead);
            data.extend([t, 1e-12 * t, 1.0 + 1e-9 * t]);
        }
        let x = Mat::new(7, c + 3, data).unwrap();
        let mean = x.column_means();
        assert!(
            (0..c).any(|j| mean[j] != dead[j]),
            "precondition: a rounded mean"
        );
        let (sd, constant) = column_sd(&x, &mean);
        assert_eq!(sd[..c], vec![1.0; c]);
        assert_eq!(constant, constant_columns(&x));
        assert_eq!(
            constant,
            [vec![true; c], vec![false; 3]].concat(),
            "columns found constant"
        );
        for (s, unit) in sd[c..].iter().zip([1.0, 1e-12, 1e-9]) {
            let want = (28.0f64 / 6.0).sqrt() * unit;
            assert!((s - want).abs() <= 1e-6 * want, "{s} against {want}");
        }
        assert_eq!(exact_mean(&x, mean.clone(), &constant)[..c], dead);
        assert_eq!(exact_mean(&x, mean.clone(), &constant)[c..], mean[c..]);
        // One row has no spread.
        let one = Mat::new(1, 2, vec![0.1, 5.0]).unwrap();
        assert_eq!(column_sd(&one, &[0.1, 5.0]).0, vec![1.0, 1.0]);
    }

    #[test]
    fn a_response_that_repeats_a_value_has_scale_one() {
        let y = [1000.1; 15];
        let mean = y.iter().sum::<f64>() / 15.0;
        assert_ne!(mean, 1000.1, "precondition: a rounded mean");
        assert_eq!(pls_response_scale(&y, mean), 1.0);
        assert_eq!(pls_response_scale(&[1.0, 3.0], 2.0), 2.0f64.sqrt());
    }
}
