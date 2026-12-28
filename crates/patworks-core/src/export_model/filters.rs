//! Filters of one row in an exported program, each beside its text in Python.
//!
//! Where a filter chooses (a median, a peak, a threshold) or solves, the
//! program does what the engine does, operation for operation
//! ([`super::computes_the_engines_bits`]).

use super::{largest, total, Noise};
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

/// What the filters below share.
pub(super) const MEDIAN_OF: &str = r#"
def _median(values):
    v = sorted(values)
    half = len(v)//2
    return v[half] if len(v)%2 else (v[half-1]+v[half])/2
"#;

fn median(values: &[f64]) -> f64 {
    let mut v = values.to_vec();
    crate::sort::sort_f64(&mut v);
    let half = v.len() / 2;
    if v.len().is_multiple_of(2) {
        (v[half - 1] + v[half]) / 2.0
    } else {
        v[half]
    }
}

/// [`crate::preprocess::portable::Stage::Median`].
pub(super) const MEDIAN: &str = r#"
def _median_filter(x, idx, window):
    padded = [0.0 if i == 0 else x[i-1] for i in idx]
    return [_median(padded[i:i+window]) for i in range(len(x))]
"#;

pub(super) fn median_filter(x: &[f64], indices: &[usize], window: usize) -> Vec<f64> {
    let at = |&i: &usize| if i == 0 { 0.0 } else { x[i - 1] };
    let padded: Vec<f64> = indices.iter().map(at).collect();
    padded.windows(window).map(median).collect()
}

/// [`crate::preprocess::portable::Stage::Hampel`].
pub(super) const HAMPEL: &str = r#"
def _hampel(x, half, threshold, least):
    # A value far from the median of its neighbours becomes that median.
    y = list(x)
    for i,v in enumerate(x):
        near = x[max(0, i-half):i+half+1]
        middle = _median(near)
        spread = 1.482602218505602*_median([abs(u-middle) for u in near])
        if abs(v-middle) > max(least, threshold*spread):
            y[i] = middle
    return y
"#;

pub(super) fn hampel(
    x: &[f64],
    half: usize,
    threshold: f64,
    least: f64,
    noise: &mut Option<Noise>,
) -> Vec<f64> {
    let one = |(i, v): (usize, &f64)| {
        let near = &x[i.saturating_sub(half)..x.len().min(i + half + 1)];
        let middle = median(near);
        let away: Vec<f64> = near.iter().map(|u| (u - middle).abs()).collect();
        let limit = least.max(threshold * (1.482_602_218_505_602 * median(&away)));
        let rounding = noise.as_mut().map_or(0.0, |n| n.one(limit));
        if (v - middle).abs() > limit + rounding {
            middle
        } else {
            *v
        }
    };
    x.iter().enumerate().map(one).collect()
}

/// What stands above a baseline; nothing where that is only rounding, as of a
/// flat row: a later SNV then refuses the row.
pub(super) const ABOVE: &str = r#"
def _above(x, base):
    y = [v-b for v,b in zip(x, base)]
    if max(map(abs, y)) <= len(x)*2.220446049250313e-16*max(map(abs, x)):
        # Rounding alone, as of a flat row: no later step may take it for a signal.
        return [0.0]*len(x)
    return _checked(y)
"#;

pub(super) fn above(x: &[f64], base: &[f64], noise: &mut Option<Noise>) -> Vec<f64> {
    let mut left = |(v, b): (&f64, &f64)| v - b + noise.as_mut().map_or(0.0, |n| n.one(*b));
    let y: Vec<f64> = x.iter().zip(base).map(&mut left).collect();
    let rounding = x.len() as f64 * f64::EPSILON * largest(x.iter().copied());
    if largest(y.iter().copied()) <= rounding {
        return vec![0.0; x.len()];
    }
    y
}

/// [`crate::preprocess::portable::Stage::TopHat`].
pub(super) const TOP_HAT: &str = r#"
def _top_hat(x, half, smooth):
    # The row above its lower envelope: the largest of the smallest values nearby.
    base = x
    for pick in (min, max):
        base = [pick(base[max(0, i-half):i+half+1]) for i in range(len(x))]
    if smooth:
        mean = []
        for i in range(len(x)):
            total, near = 0.0, base[max(0, i-half):i+half+1]
            for v in near:
                total += v
            mean.append(total/len(near))
        base = mean
    return _above(x, base)
"#;

pub(super) fn top_hat(x: &[f64], half: usize, smooth: bool, noise: &mut Option<Noise>) -> Vec<f64> {
    let near = |v: &[f64], i: usize, of: &dyn Fn(&[f64]) -> f64| {
        of(&v[i.saturating_sub(half)..v.len().min(i + half + 1)])
    };
    let each = |v: &[f64], of: &dyn Fn(&[f64]) -> f64| -> Vec<f64> {
        (0..v.len()).map(|i| near(v, i, of)).collect()
    };
    let least = |v: &[f64]| v.iter().copied().fold(f64::INFINITY, f64::min);
    let most = |v: &[f64]| v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let mean = |v: &[f64]| v.iter().fold(0.0, |s, v| s + v) / v.len() as f64;
    let mut base = each(&each(x, &least), &most);
    if smooth {
        base = each(&base, &mean);
    }
    above(x, &base, noise)
}

/// [`crate::preprocess::portable::Stage::Snip`].
pub(super) const SNIP: &str = r#"
def _snip(x, half, decreasing, log):
    # The row above what is left when every peak is cut to the line between its
    # neighbours, at one distance after the other.
    p = len(x)
    z = x
    if log:
        if min(x) < -1:
            raise ValueError('The logarithms of this baseline need values of -1 or more')
        z = [math.log(math.log(math.sqrt(v+1)+1)+1) for v in x]
    start = z
    widths = range(1, half+1)
    for w in reversed(widths) if decreasing else widths:
        if 2*w < p:
            z = z[:w]+[min(z[i], (z[i-w]+z[i+w])/2) for i in range(w, p-w)]+z[p-w:]
    if log:
        z = [v if u == s else min(v, (math.exp(math.exp(u)-1)-1)**2-1) for v,u,s in zip(x, z, start)]
    return _above(x, z)
"#;

pub(super) fn snip(
    x: &[f64],
    half: usize,
    decreasing: bool,
    log: bool,
    noise: &mut Option<Noise>,
) -> Option<Vec<f64>> {
    let p = x.len();
    let mut z = x.to_vec();
    let mut rounded = |v: f64| v + noise.as_mut().map_or(0.0, |n| n.one(v));
    if log {
        if x.iter().any(|v| *v < -1.0) {
            return None;
        }
        let to = |v: &f64| rounded((((v + 1.0).sqrt() + 1.0).ln() + 1.0).ln());
        z = x.iter().map(to).collect();
    }
    let start = z.clone();
    for step in 1..=half {
        let w = if decreasing { half + 1 - step } else { step };
        if 2 * w < p {
            let old = z.clone();
            for i in w..p - w {
                z[i] = old[i].min((old[i - w] + old[i + w]) / 2.0);
            }
        }
    }
    if log {
        // A value that was never cut is its own: the way back would leave rounding.
        for ((u, s), v) in z.iter_mut().zip(&start).zip(x) {
            let back = ((*u).exp() - 1.0).exp() - 1.0;
            *u = if u == s {
                *v
            } else {
                rounded(back * back - 1.0).min(*v)
            };
        }
    }
    Some(above(x, &z, noise))
}

/// [`crate::preprocess::portable::Stage::Hull`].
pub(super) const HULL: &str = r#"
def _hull(x):
    # The row above a rubber band stretched under it.
    p = len(x)
    if p <= 2:
        return [0.0]*p
    ends = []
    for i,v in enumerate(x):
        while len(ends) >= 2:
            a, b = ends[-2:]
            if (b-a)*(v-x[a])-(x[b]-x[a])*(i-a) > 0:
                break
            ends.pop()
        ends.append(i)
    base = [0.0]*p
    for a,b in zip(ends, ends[1:]):
        for i in range(a, b+1):
            base[i] = x[a]+(x[b]-x[a])*((i-a)/(b-a))
    return _above(x, base)
"#;
