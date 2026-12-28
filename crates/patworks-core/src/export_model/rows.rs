//! The normalisations of an exported program on one row, in its own
//! arithmetic ([`super::python`] holds the same as text).

use super::{corrections, flat, largest, sum, total, Noise};
use crate::preprocess::near_zero;
use crate::preprocess::portable::{Divisor, Map, Stage};
use crate::snv::constant_to_rounding;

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
        Divisor::Interval {
            columns,
            sample,
            zero,
        } => {
            let band: Vec<f64> = columns.iter().map(|&j| x[j]).collect();
            let mean = total(band.iter().map(|v| v / band.len() as f64), noise);
            let deviation: Vec<f64> = band.iter().map(|v| v - mean).collect();
            if flat(&band, &deviation).is_none() {
                return zero.then(|| vec![0.0; x.len()]);
            }
            let peak = largest(deviation.iter().copied());
            let z = by(x.iter().map(|v| v - mean).collect(), peak)?;
            let squares = total(columns.iter().map(|&j| z[j] * z[j]), noise);
            let count = if *sample {
                band.len() as f64 - 1.0
            } else {
                1.0
            };
            by(z, (squares / count).sqrt())
        }
        Divisor::Quotient { columns, reference } => {
            let mut quotients: Vec<f64> = columns
                .iter()
                .zip(reference)
                .map(|(&j, r)| x[j] / r)
                .collect();
            if quotients.iter().any(|q| q.is_nan()) {
                return None;
            }
            crate::sort::sort_f64(&mut quotients);
            let half = quotients.len() / 2;
            let mut factor = quotients[half];
            if quotients.len().is_multiple_of(2) {
                factor = quotients[half - 1] / 2.0 + factor / 2.0;
            }
            factor += noise.as_mut().map_or(0.0, |n| n.one(factor));
            if factor <= 0.0 {
                return None;
            }
            by(x.to_vec(), factor)
        }
        Divisor::Level(offset) => {
            let mean = total(x.iter().map(|v| v / x.len() as f64), noise);
            let divisor = mean.abs().sqrt().hypot(offset.sqrt());
            by(x.to_vec(), if divisor == 0.0 { 1.0 } else { divisor })
        }
        Divisor::Path(weights) => {
            let terms = || x.iter().zip(weights).map(|(v, w)| v * w);
            let length = total(terms(), noise);
            let rounding = x.len() as f64 * f64::EPSILON * sum(terms().map(f64::abs));
            if length <= rounding {
                return None;
            }
            by(x.to_vec(), length)
        }
        Divisor::Tail {
            percentile,
            epsilon,
        } => {
            let (cutoff, tail) = tail(x, *percentile);
            if unresolved(&tail, *epsilon) {
                return None;
            }
            let count = tail.len() as f64;
            let mean = total(tail.iter().map(|v| v / count), noise);
            let squares = total(tail.iter().map(|v| (v - mean) * (v - mean)), noise);
            by(
                x.iter().map(|v| v - cutoff).collect(),
                (squares / count).sqrt() + epsilon,
            )
        }
    }
}

/// The percentile of `x`, by the engine's own operations and so its own bits,
/// and the values up to it.
fn tail(x: &[f64], percentile: f64) -> (f64, Vec<f64>) {
    let mut ordered = x.to_vec();
    crate::sort::sort_f64(&mut ordered);
    let position = 1.0 + (x.len() - 1) as f64 * percentile / 100.0;
    let at = |k: f64| ordered[k as usize - 1];
    let (low, high) = (at(position.floor()), at(position.ceil()));
    let fraction = position - position.floor();
    let cutoff = if fraction < 0.5 {
        low + fraction * (high - low)
    } else {
        high - (1.0 - fraction) * (high - low)
    };
    let tail = x.iter().copied().filter(|v| *v <= cutoff).collect();
    (cutoff, tail)
}

/// Whether the spread of `tail` is only rounding and `epsilon` too small to
/// hide it: the divisor, and with it the prediction, is then a matter of chance.
fn unresolved(tail: &[f64], epsilon: f64) -> bool {
    let rounding = tail.len() as f64 * f64::EPSILON * largest(tail.iter().copied());
    constant_to_rounding(tail) && rounding > 1e-11 * epsilon
}

/// `map` of each value; `None` where one of them has none.
pub(super) fn each(map: Map, x: &[f64], noise: &mut Option<Noise>) -> Option<Vec<f64>> {
    if outside(map, x) {
        return None;
    }
    let of = |v: &f64| match map {
        Map::Transmittance => 10f64.powf(-v),
        Map::Absorbance => -v.log10(),
        Map::KubelkaMunk => (1.0 - v) * (1.0 - v) / (2.0 * v),
        Map::Reflectance => {
            // The difference of two numbers of this size.
            let rounding = noise.as_mut().map_or(0.0, |n| n.one(1.0 + v));
            1.0 + v - ((1.0 + v) * (1.0 + v) - 1.0).sqrt() + rounding
        }
        Map::Clip => v.max(0.0),
        Map::Abs => v.abs(),
    };
    Some(x.iter().map(of).collect())
}

/// Whether a value of `x` is none that `map` takes: PATworks' program refuses
/// such a row, also where the formula gives a number.
fn outside(map: Map, x: &[f64]) -> bool {
    match map {
        Map::Absorbance | Map::KubelkaMunk => x.iter().any(|v| *v <= 0.0),
        Map::Reflectance => x.iter().any(|v| *v < 0.0),
        _ => false,
    }
}

/// Why `stage` refuses the row `x` that the engine takes; "" for another reason.
pub(super) fn reason(stage: &Stage, x: &[f64]) -> &'static str {
    match stage {
        Stage::Map(map) if outside(*map, x) => match map {
            Map::Reflectance => "it has a negative value, which is no Kubelka-Munk value",
            _ => "it has a value of 0 or less, which is no transmittance or reflectance",
        },
        Stage::Divide(Divisor::Tail {
            percentile,
            epsilon,
        }) if unresolved(&tail(x, *percentile).1, *epsilon) => {
            "its lowest values are all the same, so they have no spread to divide by"
        }
        Stage::Inverse { basis, .. }
            if corrections::is_explained(x, &corrections::beside(x, basis, &mut None)) =>
        {
            "it is only a baseline and constituents, so it has no scatter to correct"
        }
        _ => "",
    }
}
