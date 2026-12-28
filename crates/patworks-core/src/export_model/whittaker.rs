//! The Whittaker smoother and the baselines made of it in an exported program
//! (its text: [`super::python::WHITTAKER`]).
//!
//! These solve a system that carries about `lambda` times the rounding of its
//! numbers into the curve, so two programs that round differently part where
//! lambda is large. The exported one therefore does what
//! [`crate::baselines`] and [`crate::banded`] do, operation for operation,
//! with an exponential of its own ([`exp`]): on the same row it finds the same
//! bits, and stops at the same round. Where an earlier step has rounded the
//! row already the two rows are not the same, and [`super::Program::check`]
//! tries what that does (`noise`).

use super::{largest, Noise};
use crate::banded::Penalty;
use crate::baselines::Reweighting;

/// Whether `x` is a straight line, a flat one included, to the rounding of its
/// values: it is its own smooth curve, and nothing is left above it.
fn is_line(x: &[f64]) -> bool {
    let (first, last) = (x[0], x[x.len() - 1]);
    let steps = (x.len() - 1).max(1) as f64;
    let chord = |j: usize| first + (last - first) * (j as f64 / steps);
    let away = x.iter().enumerate().map(|(j, v)| v - chord(j));
    largest(away) <= x.len() as f64 * f64::EPSILON * largest(x.iter().copied())
}

/// The curve `z` of `(diag(w) + penalty) z = w x`; `None` where the system has
/// no solution.
fn curve(x: &[f64], w: &[f64], penalty: &Penalty, noise: &mut Option<Noise>) -> Option<Vec<f64>> {
    let p = x.len();
    let mut rounded = |value: f64, size: f64| match noise {
        None => value,
        Some(noise) => value + noise.one(size),
    };
    // Two places more than channels: 0 before the first and after the last.
    let zeros = vec![0.0; p + 2];
    let before = |v: &[f64], i: usize, k: usize| if i >= k { v[i - k] } else { 0.0 };
    let [mut d, mut inverse, mut l1, mut l2, mut y, mut z] = std::array::from_fn(|_| zeros.clone());
    for i in 0..p {
        l2[i] = penalty.d2[i] * before(&inverse, i, 2);
        let above = l2[i] * before(&d, i, 2) * before(&l1, i, 1);
        l1[i] = (penalty.d1[i] - above) * before(&inverse, i, 1);
        l1[i] = rounded(l1[i], (penalty.d1[i] * before(&inverse, i, 1)).abs());
        let pivot = penalty.d0[i] + w[i]
            - l1[i] * l1[i] * before(&d, i, 1)
            - l2[i] * l2[i] * before(&d, i, 2);
        let pivot = rounded(pivot, penalty.d0[i] + w[i]);
        if pivot.is_nan() || pivot <= 0.0 {
            return None;
        }
        (d[i], inverse[i]) = (pivot, 1.0 / pivot);
        let value = x[i] * w[i] - l1[i] * before(&y, i, 1) - l2[i] * before(&y, i, 2);
        y[i] = rounded(value, value.abs());
    }
    for i in (0..p).rev() {
        let value = y[i] * inverse[i] - l1[i + 1] * z[i + 1] - l2[i + 2] * z[i + 2];
        z[i] = rounded(value, value.abs());
    }
    z.truncate(p);
    Some(z)
}

/// A Whittaker smoother with one `lambda` and the weights of the channels.
pub(super) fn smooth(
    x: &[f64],
    lambda: f64,
    weights: &[f64],
    noise: &mut Option<Noise>,
) -> Option<Vec<f64>> {
    if is_line(x) {
        return Some(x.to_vec());
    }
    let penalty = Penalty::second_difference(x.len(), lambda);
    curve(x, weights, &penalty, noise)
}

/// The row minus the baseline that `rule` finds in at most `rounds` rounds.
pub(super) fn baseline(
    x: &[f64],
    lambda: f64,
    rounds: usize,
    rule: Reweighting,
    noise: &mut Option<Noise>,
) -> Option<Vec<f64>> {
    let p = x.len();
    if is_line(x) {
        return Some(vec![0.0; p]);
    }
    let penalty = Penalty::second_difference(p, lambda);
    let add = |values: &mut dyn Iterator<Item = f64>| values.fold(0.0, |s, v| s + v);
    let (mut weights, mut left) = (vec![1.0; p], x.to_vec());
    for round in 0..rounds {
        let line = curve(x, &weights, &penalty, noise)?;
        left = x.iter().zip(&line).map(|(v, z)| v - z).collect();
        let below: Vec<f64> = left.iter().copied().filter(|v| *v < 0.0).collect();
        let count = below.len() as f64;
        let mut fresh: Vec<f64>;
        match rule {
            Reweighting::AsLS { asymmetry } => {
                let of = |v: &f64| if *v < 0.0 { 1.0 - asymmetry } else { asymmetry };
                fresh = left.iter().map(of).collect();
                if fresh == weights {
                    break;
                }
            }
            Reweighting::AirPLS => {
                let depth = -add(&mut below.iter().copied());
                if below.is_empty() || depth < 0.001 * add(&mut x.iter().map(|v| v.abs())) {
                    break;
                }
                let of = |v: f64| exp(round as f64 * -v / depth);
                let each = left.iter().map(|v| if *v < 0.0 { of(*v) } else { 0.0 });
                fresh = each.collect();
                let ends = of(-largest(below.iter().copied()));
                (fresh[0], fresh[p - 1]) = (ends, ends);
            }
            Reweighting::ArPLS { tolerance } => {
                let mean = add(&mut below.iter().copied()) / count;
                let squares = add(&mut below.iter().map(|v| (v - mean) * (v - mean)));
                let spread = (squares / count).sqrt();
                if below.is_empty() || spread == 0.0 {
                    break;
                }
                let shift = 2.0 * spread - mean;
                let of =
                    |v: &f64| 1.0 / (1.0 + exp((2.0 * (v - shift) / spread).clamp(-709.0, 709.0)));
                fresh = left.iter().map(of).collect();
                let changes = weights.iter().zip(&fresh).map(|(w, f)| (w - f) * (w - f));
                let change = add(&mut changes.into_iter());
                if change < tolerance * tolerance * add(&mut weights.iter().map(|w| w * w)) {
                    break;
                }
            }
        }
        weights = fresh;
    }
    Some(left)
}

/// `e^x` by the reduction and the polynomial of FreeBSD's `e_exp.c`, which is
/// what the engine's own `exp` in WebAssembly computes: the exported program
/// has these lines too, as the exponential of a Python differs in the last bit
/// from one computer to another.
// (its constants to the last bit; two of them look like known ones)
#[allow(clippy::excessive_precision, clippy::approx_constant)]
pub(super) fn exp(x: f64) -> f64 {
    let size = x.abs();
    if size < 3.725_293_851_175_593e-9 {
        return 1.0 + x;
    }
    let turns = if size < 0.346_573_591_232_299_8 {
        0.0
    } else {
        (1.442_695_040_888_963_387_00 * x + 0.5f64.copysign(x)).trunc()
    };
    let high = x - turns * 6.931_471_803_691_238_164_90e-1;
    let low = turns * 1.908_214_929_270_587_700_02e-10;
    let r = high - low;
    let s = r * r;
    let c = r - s
        * (1.666_666_666_666_660_190_37e-1
            + s * (-2.777_777_777_701_559_338_42e-3
                + s * (6.613_756_321_437_934_361_17e-5
                    + s * (-1.653_390_220_546_525_153_90e-6
                        + s * 4.138_136_797_057_238_460_39e-8))));
    let value = 1.0 + (r * c / (2.0 - c) - low + high);
    // (in two steps, as 2^1024 is not a number)
    value * 2f64.powi(turns as i32 / 2) * 2f64.powi(turns as i32 - turns as i32 / 2)
}
