//! The scatter corrections VSN and EISC, and band features, of one row in an
//! exported program, each beside its text in Python.

use super::{largest, sum, total, Noise};
use crate::preprocess::portable::BandPoint;
use crate::smoothers::{eps_of, Measure};

/// [`crate::preprocess::portable::Stage::Sorted`]: PATworks' operation "vsn".
pub(super) const SORTED: &str = r#"
def _sorted(x, weights, operator, terms, zero):
    # The row without its baseline on the weighted channels, over its spread there.
    p = len(x)
    top = max(map(abs, x)) or 1.0
    z = [v/top for v in x]
    scores = [math.fsum(v*w for v,w in zip(z, operator[j:j+p])) for j in range(0, len(operator), p)]
    z = [v-math.fsum(c*w for c,w in zip(scores, terms[i::p])) for i,v in enumerate(z)]
    part = [v*w for v,w in zip(z, weights)]
    mu = math.fsum(v/p for v in part)
    spread = math.sqrt(math.fsum((v-mu)*(v-mu) for v in part)/max(p-1, 1))
    if spread <= 8*p*2.220446049250313e-16*max(weights):
        if zero:
            return [0.0]*p
        raise ValueError('The spectrum has no spread on the channels of its normalization')
    return _divide(z, spread)
"#;

pub(super) fn sorted(
    x: &[f64],
    weights: &[f64],
    operator: &[f64],
    terms: &[f64],
    zero: bool,
    noise: &mut Option<Noise>,
) -> Option<Vec<f64>> {
    let p = x.len();
    let top = largest(x.iter().copied());
    let top = if top == 0.0 { 1.0 } else { top };
    let z: Vec<f64> = x.iter().map(|v| v / top).collect();
    let score =
        |w: &[f64], noise: &mut Option<Noise>| total(z.iter().zip(w).map(|(v, w)| v * w), noise);
    let scores: Vec<f64> = operator.chunks(p).map(|w| score(w, noise)).collect();
    let left = |(i, v): (usize, &f64)| {
        let at = scores.iter().zip(terms.iter().skip(i).step_by(p));
        v - total(at.map(|(c, w)| c * w), noise)
    };
    let z: Vec<f64> = z.iter().enumerate().map(left).collect();
    let part: Vec<f64> = z.iter().zip(weights).map(|(v, w)| v * w).collect();
    let mean = total(part.iter().map(|v| v / p as f64), noise);
    let squares = total(part.iter().map(|v| (v - mean) * (v - mean)), noise);
    let spread = (squares / (p as f64 - 1.0).max(1.0)).sqrt();
    if spread <= 8.0 * p as f64 * f64::EPSILON * largest(weights.iter().copied()) {
        return zero.then(|| vec![0.0; p]);
    }
    Some(z.into_iter().map(|v| v / spread).collect())
}

/// [`crate::preprocess::portable::Stage::Inverse`]: PATworks' operation "eisc".
pub(super) const INVERSE: &str = r#"
def _inverse(x, reference, unique, basis, operator, terms):
    # The row times a number plus a baseline, nearest to the reference spectrum
    # beside what the constituents explain.
    p = len(x)
    z = x
    for j in range(0, len(basis), p):
        c = math.fsum(v*w for v,w in zip(x, basis[j:j+p]))
        z = [v-c*w for v,w in zip(z, basis[j:j+p])]
    energy = math.fsum(v*v for v in z)
    if energy <= (p*2.220446049250313e-16)**2*math.fsum(v*v for v in x):
        raise ValueError('The spectrum is only a baseline and constituents: it has no scatter to correct')
    slope = math.fsum(v*w for v,w in zip(z, unique))/energy
    rest = [r-slope*v for r,v in zip(reference, x)]
    c = [math.fsum(v*w for v,w in zip(rest, operator[j:j+p])) for j in range(0, len(operator), p)]
    return _checked([slope*v+math.fsum(a*w for a,w in zip(c, terms[i::p])) for i,v in enumerate(x)])
"#;

/// Whether nothing but rounding is left of `x` beside `left`.
pub(super) fn is_explained(x: &[f64], left: &[f64]) -> bool {
    let square = |v: &[f64]| sum(v.iter().map(|v| v * v));
    square(left) <= (x.len() as f64 * f64::EPSILON).powi(2) * square(x)
}

/// `x` without its part in the orthonormal `basis`.
pub(super) fn beside(x: &[f64], basis: &[f64], noise: &mut Option<Noise>) -> Vec<f64> {
    let mut z = x.to_vec();
    for q in basis.chunks(x.len()) {
        let c = total(x.iter().zip(q).map(|(v, w)| v * w), noise);
        for (v, w) in z.iter_mut().zip(q) {
            *v -= c * w;
            *v += noise.as_mut().map_or(0.0, |n| n.one(c * w));
        }
    }
    z
}

pub(super) fn inverse(
    x: &[f64],
    [reference, unique, basis, operator, terms]: [&[f64]; 5],
    noise: &mut Option<Noise>,
) -> Option<Vec<f64>> {
    let p = x.len();
    let z = beside(x, basis, noise);
    if is_explained(x, &z) {
        return None;
    }
    let energy = total(z.iter().map(|v| v * v), noise);
    let slope = total(z.iter().zip(unique).map(|(v, w)| v * w), noise) / energy;
    let rest: Vec<f64> = reference
        .iter()
        .zip(x)
        .map(|(r, v)| r - slope * v)
        .collect();
    let size =
        |w: &[f64], noise: &mut Option<Noise>| total(rest.iter().zip(w).map(|(v, w)| v * w), noise);
    let c: Vec<f64> = operator.chunks(p).map(|w| size(w, noise)).collect();
    let one = |(i, v): (usize, &f64)| {
        let at = c.iter().zip(terms.iter().skip(i).step_by(p));
        slope * v + total(at.map(|(a, w)| a * w), noise)
    };
    Some(x.iter().enumerate().map(one).collect())
}

/// [`crate::preprocess::portable::Stage::Bands`], the engine's operations in
/// its order: which channel is the peak must not depend on rounding.
pub(super) const BANDS: &str = r#"
def _bands(x, bands, measures, correct):
    # Of each band (points: coordinate, channel, next channel, part of the way to it)
    # its area, height or peak position, above the line through its ends.
    out = []
    for points in bands:
        n = len(points)
        axis = [t for t,_,_,_ in points]
        v = [x[a]+f*(x[b]-x[a]) for _,a,b,f in points]
        level = 8*math.ldexp(1.0, max(-1074, math.frexp(max(map(abs, v)))[1]-53))
        if correct:
            first, last = v[0], v[-1]
            v = [u-first-(last-first)*((t-axis[0])/(axis[-1]-axis[0])) for u,t in zip(v, axis)]
            v[0] = v[-1] = 0.0
        height = max(v)
        for measure in measures:
            if measure == 'area':
                area = 0.0
                for j in range(n-1):
                    area += (axis[j+1]-axis[j])*(v[j]+v[j+1])/2
                out.append(area)
            elif measure == 'height':
                out.append(height)
            else:
                top = [j for j,u in enumerate(v) if height-u <= level]
                if len(top) == n or len(top) != top[-1]-top[0]+1:
                    raise ValueError('A band of the spectrum has no single peak')
                out.append((axis[top[0]]+axis[top[-1]])/2)
    return _checked(out)
"#;

pub(super) fn bands(
    x: &[f64],
    bands: &[Vec<BandPoint>],
    measures: &[Measure],
    correct: bool,
    noise: &mut Option<Noise>,
) -> Option<Vec<f64>> {
    let mut out = Vec::with_capacity(bands.len() * measures.len());
    for points in bands {
        let (n, at) = (points.len(), |j: usize| points[j].at);
        let value = |p: &BandPoint| {
            let v = x[p.low] + p.part * (x[p.high] - x[p.low]);
            v + noise.as_mut().map_or(0.0, |n| n.one(v))
        };
        let mut v: Vec<f64> = points.iter().map(value).collect();
        let level = 8.0 * eps_of(largest(v.iter().copied()));
        if correct {
            let (first, last) = (v[0], v[n - 1]);
            for (j, u) in v.iter_mut().enumerate() {
                *u = *u - first - (last - first) * ((at(j) - at(0)) / (at(n - 1) - at(0)));
            }
            (v[0], v[n - 1]) = (0.0, 0.0);
        }
        let height = v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        for measure in measures {
            out.push(match measure {
                Measure::Area => (0..n - 1)
                    .map(|j| (at(j + 1) - at(j)) * (v[j] + v[j + 1]) / 2.0)
                    .fold(0.0, |s, part| s + part),
                Measure::Height => height,
                Measure::Position => {
                    let top: Vec<usize> = (0..n).filter(|&j| height - v[j] <= level).collect();
                    let (first, last) = (*top.first()?, *top.last()?);
                    if top.len() == n || top.len() != last - first + 1 {
                        return None;
                    }
                    (at(first) + at(last)) / 2.0
                }
            });
        }
    }
    Some(out)
}
