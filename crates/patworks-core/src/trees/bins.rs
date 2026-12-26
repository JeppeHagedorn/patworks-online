//! `binPredictors.m`: the values of every variable as numbers of bins.
//!
//! A variable with u distinct values gets the u - 1 midpoints between them as
//! cuts when there are bins enough: these are all ways to part the rows, so the
//! tree is an exact CART tree. (A node whose rows leave a gap is cut in the
//! middle between its lower value and the next that any row of the data has;
//! scikit-learn cuts in the middle of the gap. New rows in between can go
//! another way there.) With more distinct values the cuts stand at the ranks
//! `b u / B` of them, so that every bin holds about as many.
//! A value is in bin b (from 0) when `cuts[b - 1] < value <= cuts[b]`, so a cut
//! holds for the values as they are, those of new rows too.

use crate::matrix::Mat;
use crate::sort::order_by_f64_keys;

#[derive(Clone, Debug)]
pub struct Bins {
    pub rows: usize,
    pub cols: usize,
    /// Bins of every variable; those that a variable has no values for stay empty.
    pub count: usize,
    /// The bin of every value, one variable after the other (rows x cols).
    pub codes: Vec<u32>,
    /// The cuts, one variable after the other: `count - 1` for each, ascending,
    /// filled up with infinity.
    pub cuts: Vec<f64>,
}

impl Bins {
    /// `num_bins`: at least 2, or `None` for as many as there are distinct values.
    pub fn new(x: &Mat, num_bins: Option<usize>) -> Bins {
        let (rows, cols) = (x.rows, x.cols);
        let mut distinct = Vec::with_capacity(cols);
        let mut order = Vec::with_capacity(cols);
        for j in 0..cols {
            let column = x.column(j);
            let sorted = order_by_f64_keys(&column);
            let mut values: Vec<f64> = sorted.iter().map(|&i| column[i]).collect();
            values.dedup();
            distinct.push(values);
            order.push(sorted);
        }
        let most = distinct.iter().map(Vec::len).max().unwrap_or(0).max(2);
        let count = num_bins.map_or(most, |b| b.min(most)).max(2);

        let mut codes = vec![0u32; rows * cols];
        let mut cuts = vec![f64::INFINITY; (count - 1) * cols];
        for (j, (values, order)) in distinct.iter().zip(&order).enumerate() {
            let own = &mut cuts[j * (count - 1)..(j + 1) * (count - 1)];
            for (cut, position) in own.iter_mut().zip(positions(values.len(), count)) {
                *cut = between(values[position - 1], values[position]);
            }
            let mut bin = 0;
            for &i in order {
                let value = x.get(i, j);
                while bin < count - 1 && value > own[bin] {
                    bin += 1;
                }
                codes[j * rows + i] = bin as u32;
            }
        }
        Bins {
            rows,
            cols,
            count,
            codes,
            cuts,
        }
    }

    /// The bins of variable `j`, a row each.
    pub fn of(&self, j: usize) -> &[u32] {
        &self.codes[j * self.rows..(j + 1) * self.rows]
    }

    /// The cut above bin `bin` of variable `j`.
    pub fn cut(&self, j: usize, bin: usize) -> f64 {
        self.cuts[j * (self.count - 1) + bin]
    }
}

/// How many of the distinct values lie below each cut. With more values than
/// bins, bin b ends near rank `b * values / bins`.
fn positions(values: usize, bins: usize) -> Vec<usize> {
    if values <= bins {
        return (1..values).collect();
    }
    let mut out: Vec<usize> = (1..bins)
        .map(|b| (b as f64 * values as f64 / bins as f64).round() as usize)
        .collect();
    out.dedup();
    out
}

/// The middle of two values; between neighbouring doubles, whose middle rounds
/// to the upper one, the lower one, which parts them as well.
fn between(low: f64, high: f64) -> f64 {
    let sum = low + high;
    let middle = if sum.is_finite() {
        sum / 2.0
    } else {
        low / 2.0 + high / 2.0
    };
    if middle >= high {
        low
    } else {
        middle
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(values: &[f64]) -> Mat {
        Mat::new(values.len(), 1, values.to_vec()).unwrap()
    }

    #[test]
    fn cuts_stand_between_the_values_or_at_their_ranks() {
        // (PATworks' test: 100 values in two bins are cut at their median, not at the top.)
        let x = column(&(1..=100).map(f64::from).collect::<Vec<_>>());
        let two = Bins::new(&x, Some(2));
        assert_eq!(two.cuts, [50.5]);
        assert!((0..100).all(|i| two.codes[i] == u32::from(i >= 50)));
        assert_eq!(Bins::new(&x, Some(4)).cuts, [25.5, 50.5, 75.5]);
        let all = Bins::new(&x, None);
        assert_eq!(all.count, 100);
        assert_eq!(all.cuts[98], 99.5);
        assert_eq!(Bins::new(&x, Some(256)).cuts, all.cuts);
    }

    #[test]
    fn a_value_on_a_cut_is_below_it_and_neighbouring_doubles_are_parted() {
        let next = f64::from_bits(1.0f64.to_bits() + 1);
        let b = Bins::new(&column(&[next, 1.0, 1.0]), None);
        assert_eq!((b.cuts[0], &b.codes[..]), (1.0, &[1u32, 0, 0][..]));
        let far = Bins::new(&column(&[-1.7e308, -1.6e308, 1.7e308]), None);
        assert_eq!(far.codes, [0, 1, 2]);
        assert!(far.cuts.iter().all(|v| v.is_finite()));
        // -0 and 0 are one value; a constant variable has no cut, another has as many as it needs.
        let two = Mat::new(3, 2, vec![0.0, 1.0, -0.0, 2.0, 0.0, 3.0]).unwrap();
        let b = Bins::new(&two, None);
        assert_eq!(b.codes, [0, 0, 0, 0, 1, 2]);
        assert_eq!(b.cuts, [f64::INFINITY, f64::INFINITY, 1.5, 2.5]);
    }
}
