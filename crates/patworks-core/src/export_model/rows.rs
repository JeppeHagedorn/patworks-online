//! The normalisations of an exported program on one row, in its own
//! arithmetic ([`super::python`] holds the same as text).

use super::{flat, largest, sum, total, Noise};
use crate::preprocess::near_zero;
use crate::preprocess::portable::Divisor;

/// `values / divisor`; `None` where there is no divisor.
fn by(values: Vec<f64>, divisor: f64) -> Option<Vec<f64>> {
    (divisor.is_finite() && divisor != 0.0)
        .then(|| values.into_iter().map(|v| v / divisor).collect())
}

/// `x` divided as `rule` says; `None` where the program refuses it.
pub(super) fn divide(rule: &Divisor, x: &[f64], noise: &mut Option<Noise>) -> Option<Vec<f64>> {
    match rule {
        Divisor::Norm(order) => {
            // By the largest value first: no power then leaves the range of a double.
            let z = by(x.to_vec(), largest(x.iter().copied()))?;
            let powers = total(z.iter().map(|v| v.abs().powf(*order)), noise);
            by(z, powers.powf(1.0 / order))
        }
        Divisor::Range { from_min } => {
            let mut low = 0.0;
            if *from_min {
                let mean = sum(x.iter().map(|v| v / x.len() as f64));
                flat(x, &x.iter().map(|v| v - mean).collect::<Vec<f64>>())?;
                low = x.iter().copied().fold(f64::INFINITY, f64::min);
            }
            let top = x.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            by(x.iter().map(|v| v - low).collect(), top - low)
        }
        Divisor::Factor {
            columns,
            weights,
            span,
        } => {
            let factor = total(columns.iter().zip(weights).map(|(&j, w)| x[j] * w), noise);
            if near_zero(factor, x, *span) {
                return Some(x.to_vec());
            }
            by(x.to_vec(), factor)
        }
    }
}
