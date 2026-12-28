//! Filters of one row in an exported program, each beside its text in Python.
//!
//! Where a filter chooses (a median, a peak, a threshold) or solves, the
//! program does what the engine does, operation for operation
//! ([`super::computes_the_engines_bits`]).

use super::{total, Noise};
use crate::snv::constant_to_rounding;

/// [`crate::preprocess::portable::Stage::Local`].
pub(super) const LOCAL: &str = r#"
def _local(x, starts, which, weights):
    # Each output is a weighted sum of some channels beside each other.
    return _checked([math.fsum(v*w for v,w in zip(x[i:i+len(weights[k])], weights[k]))
                     for i,k in zip(starts, which)])
"#;

pub(super) fn local(
    x: &[f64],
    starts: &[usize],
    which: &[usize],
    weights: &[Vec<f64>],
    noise: &mut Option<Noise>,
) -> Vec<f64> {
    let each = starts.iter().zip(which);
    each.map(|(&start, &k)| {
        let channels = x[start..].iter().zip(&weights[k]);
        total(channels.map(|(v, w)| v * w), noise)
    })
    .collect()
}

/// [`crate::preprocess::portable::Stage::Spline`].
pub(super) const SPLINE: &str = r#"
def _spline(x, first, values, factor):
    # The sizes c of the B-splines from L L' c = B' x, then their sum. Every step
    # in this order: a stiff curve makes another way of rounding visible.
    if _constant(x):
        return x
    n = len(factor)
    c = [0.0]*n
    for v,i,row in zip(x, first, values):
        for k,b in enumerate(row):
            c[i+k] += b*v
    for i in range(n):
        for k in range(max(0, i-len(factor[0])+1), i):
            c[i] -= factor[k][i-k]*c[k]
        c[i] /= factor[i][0]
    for i in reversed(range(n)):
        for k in range(i+1, min(n, i+len(factor[0]))):
            c[i] -= factor[i][k-i]*c[k]
        c[i] /= factor[i][0]
    y = []
    for i,row in zip(first, values):
        total = 0.0
        for k,b in enumerate(row):
            total += b*c[i+k]
        y.append(total)
    return _checked(y)
"#;

/// A P-spline: `values` has the B-splines of each channel, from the one
/// `first` on, `factor` the columns of the factor of their equations.
pub(super) fn spline(
    x: &[f64],
    first: &[usize],
    values: &[f64],
    factor: &[f64],
    noise: &mut Option<Noise>,
) -> Vec<f64> {
    if constant_to_rounding(x) {
        return x.to_vec();
    }
    let size = values.len() / x.len();
    let count = first.iter().max().map_or(0, |i| i + size);
    let width = factor.len() / count;
    let at = |i: usize, k: usize| factor[i * width + k];
    let mut rounded = |value: f64| value + noise.as_mut().map_or(0.0, |n| n.one(value));
    let mut c = vec![0.0; count];
    for ((v, &i), row) in x.iter().zip(first).zip(values.chunks(size)) {
        for (k, b) in row.iter().enumerate() {
            c[i + k] += b * v;
        }
    }
    for i in 0..count {
        for k in (i + 1).saturating_sub(width)..i {
            c[i] -= at(k, i - k) * c[k];
        }
        c[i] = rounded(c[i] / at(i, 0));
    }
    for i in (0..count).rev() {
        for k in i + 1..count.min(i + width) {
            c[i] -= at(i, k - i) * c[k];
        }
        c[i] = rounded(c[i] / at(i, 0));
    }
    let sum = |(&i, row): (&usize, &[f64])| {
        let terms = row.iter().enumerate().map(|(k, b)| b * c[i + k]);
        terms.fold(0.0, |s, v| s + v)
    };
    first.iter().zip(values.chunks(size)).map(sum).collect()
}
