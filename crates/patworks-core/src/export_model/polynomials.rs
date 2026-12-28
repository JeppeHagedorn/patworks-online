//! The polynomial baselines that are fitted to each spectrum in rounds
//! (IModPolyBaseline, BackgroundFit) in an exported program, each beside its
//! text in Python. PATworks' operation "polynomial".
//!
//! The program finds each curve by orthogonal polynomials, not by the engine's
//! QR, and so has its numbers but not its bits. For BackgroundFit that is
//! enough: a channel that rounding could give another weight lies on the curve.
//! IModPolyBaseline decides in its first round what is a peak, and later when to
//! stop; [`super::Program::check`] tries whether rounding turns either.

use super::filters::above;
use super::{largest, total, Noise};

pub(super) const POLYNOMIALS: &str = r#"
def _polynomials(p, terms, w):
    # Powers of the place from -1 to 1 as curves of length 1, by the weights w,
    # at right angles to each other.
    curves = []
    for k in range(terms):
        v = [(-1+i*2/(p-1))**k for i in range(p)]
        for _ in range(2):
            for q in curves:
                c = math.fsum(s*t*u for s,t,u in zip(v, q, w))
                v = [s-c*t for s,t in zip(v, q)]
        size = math.sqrt(math.fsum(s*s*u for s,u in zip(v, w)))
        if size <= p*2.220446049250313e-16:
            raise ValueError('The baseline of this spectrum is not defined')
        curves.append([s/size for s in v])
    return curves

def _nearest(v, curves, w):
    # The sum of the curves that is nearest to v.
    c = [math.fsum(s*t*u for s,t,u in zip(v, q, w)) for q in curves]
    return [math.fsum(a*q[i] for a,q in zip(c, curves)) for i in range(len(v))]
"#;

fn polynomials(
    p: usize,
    terms: usize,
    w: &[f64],
    noise: &mut Option<Noise>,
) -> Option<Vec<Vec<f64>>> {
    let place = |i: usize| -1.0 + i as f64 * 2.0 / (p as f64 - 1.0);
    let mut curves: Vec<Vec<f64>> = Vec::with_capacity(terms);
    for k in 0..terms {
        let mut v: Vec<f64> = (0..p).map(|i| place(i).powi(k as i32)).collect();
        for _ in 0..2 {
            for q in &curves {
                let c = product(&v, q, w, noise);
                v.iter_mut().zip(q).for_each(|(s, t)| *s -= c * t);
            }
        }
        let size = product(&v, &v, w, noise).sqrt();
        if size.is_nan() || size <= p as f64 * f64::EPSILON {
            return None;
        }
        curves.push(v.iter().map(|s| s / size).collect());
    }
    Some(curves)
}

fn product(a: &[f64], b: &[f64], w: &[f64], noise: &mut Option<Noise>) -> f64 {
    total(a.iter().zip(b).zip(w).map(|((s, t), u)| s * t * u), noise)
}

fn nearest(v: &[f64], curves: &[Vec<f64>], w: &[f64], noise: &mut Option<Noise>) -> Vec<f64> {
    let c: Vec<f64> = curves.iter().map(|q| product(v, q, w, noise)).collect();
    let at = |i: usize| c.iter().zip(curves).map(move |(a, q)| a * q[i]);
    (0..v.len()).map(|i| total(at(i), noise)).collect()
}

/// [`crate::preprocess::portable::Stage::Clipped`].
pub(super) const CLIPPED: &str = r#"
def _clipped(x, terms, rounds, tolerance):
    # The row above a polynomial. Peaks above it by more than the spread are left
    # out in the first round and cut to that height in every round.
    p = len(x)
    w, work, before = [1.0]*p, x, math.inf
    curves = _polynomials(p, terms, w)
    for t in range(rounds):
        base = _nearest(work, curves, w)
        left = [v-b for v,b,u in zip(work, base, w) if u]
        mu = math.fsum(v/len(left) for v in left)
        spread = math.sqrt(math.fsum((v-mu)*(v-mu) for v in left)/(len(left)-1))
        if t == 0:
            low = [float(v <= b+spread) for v,b in zip(work, base)]
            if sum(low) > terms:
                w, curves = low, _polynomials(p, terms, low)
        work = [min(v, b+spread) for v,b in zip(work, base)]
        if spread == 0 or abs(spread-before)/spread < tolerance:
            break
        before = spread
    return _above(x, base)
"#;

pub(super) fn clipped(
    x: &[f64],
    terms: usize,
    rounds: usize,
    tolerance: f64,
    noise: &mut Option<Noise>,
) -> Option<Vec<f64>> {
    let p = x.len();
    let (mut w, mut work, mut before) = (vec![1.0; p], x.to_vec(), f64::INFINITY);
    let mut curves = polynomials(p, terms, &w, noise)?;
    let mut base = vec![];
    for t in 0..rounds {
        base = nearest(&work, &curves, &w, noise);
        let used = work.iter().zip(&base).zip(&w).filter(|(_, u)| **u != 0.0);
        let left: Vec<f64> = used.map(|((v, b), _)| v - b).collect();
        let count = left.len() as f64;
        let mean = total(left.iter().map(|v| v / count), noise);
        let squares = total(left.iter().map(|v| (v - mean) * (v - mean)), noise);
        let spread = (squares / (count - 1.0)).sqrt();
        if t == 0 {
            let fits = |(v, b): (&f64, &f64)| f64::from(*v <= b + spread);
            let low: Vec<f64> = work.iter().zip(&base).map(fits).collect();
            if low.iter().sum::<f64>() > terms as f64 {
                curves = polynomials(p, terms, &low, noise)?;
                w = low;
            }
        }
        let cut = |(v, b): (&mut f64, &f64)| *v = v.min(b + spread);
        work.iter_mut().zip(&base).for_each(cut);
        if spread == 0.0 || (spread - before).abs() / spread < tolerance {
            break;
        }
        before = spread;
    }
    Some(above(x, &base, noise))
}

/// [`crate::preprocess::portable::Stage::Background`].
pub(super) const BACKGROUND: &str = r#"
def _background(x, terms, rounds, high, positive, keep, spectrum):
    # The row without a measured background and a polynomial. What stands above the
    # two gets the weight high in the next round, until no weight changes.
    p = len(x)
    w, limit = [1.0]*p, 1e-10*max(map(abs, x))
    for _ in range(rounds):
        curves = _polynomials(p, terms, w)
        rest = x
        if spectrum:
            own = [v-b for v,b in zip(spectrum, _nearest(spectrum, curves, w))]
            size = math.fsum(v*v*u for v,u in zip(own, w))
            if not size > 0:
                raise ValueError('The amount of the background is not defined')
            left = [v-b for v,b in zip(x, _nearest(x, curves, w))]
            amount = math.fsum(v*s*u for v,s,u in zip(left, own, w))/size
            if positive:
                amount = max(amount, 0.0)
            rest = [v-amount*s for v,s in zip(x, spectrum)]
        left = [v-b for v,b in zip(rest, _nearest(rest, curves, w))]
        fresh = [high if v > limit else 1-high for v in left]
        if fresh == w:
            break
        w = fresh
    if keep:
        return _checked(rest)
    if max(map(abs, left)) <= limit:
        return [0.0]*p
    return _checked(left)
"#;

/// How BackgroundFit weighs and what it takes away.
#[derive(Clone, Copy)]
pub(super) struct Weighing {
    pub(super) terms: usize,
    pub(super) rounds: usize,
    pub(super) high: f64,
    pub(super) positive: bool,
    pub(super) keep: bool,
}

pub(super) fn background(
    x: &[f64],
    how: Weighing,
    spectrum: &[f64],
    noise: &mut Option<Noise>,
) -> Option<Vec<f64>> {
    let p = x.len();
    let limit = 1e-10 * largest(x.iter().copied());
    let minus =
        |a: &[f64], b: &[f64]| -> Vec<f64> { a.iter().zip(b).map(|(v, b)| v - b).collect() };
    let mut w = vec![1.0; p];
    let (mut rest, mut left) = (x.to_vec(), x.to_vec());
    for _ in 0..how.rounds {
        let curves = polynomials(p, how.terms, &w, noise)?;
        if !spectrum.is_empty() {
            let own = minus(spectrum, &nearest(spectrum, &curves, &w, noise));
            let size = product(&own, &own, &w, noise);
            if size.is_nan() || size <= 0.0 {
                return None;
            }
            let above = minus(x, &nearest(x, &curves, &w, noise));
            let mut amount = product(&above, &own, &w, noise) / size;
            if how.positive {
                amount = amount.max(0.0);
            }
            rest = x
                .iter()
                .zip(spectrum)
                .map(|(v, s)| v - amount * s)
                .collect();
            if let Some(noise) = noise {
                rest.iter_mut()
                    .zip(x)
                    .for_each(|(v, x)| *v += noise.one(*x));
            }
        }
        left = minus(&rest, &nearest(&rest, &curves, &w, noise));
        let weigh = |v: &f64| if *v > limit { how.high } else { 1.0 - how.high };
        let fresh: Vec<f64> = left.iter().map(weigh).collect();
        if fresh == w {
            break;
        }
        w = fresh;
    }
    if how.keep {
        return Some(rest);
    }
    if largest(left.iter().copied()) <= limit {
        return Some(vec![0.0; p]);
    }
    Some(left)
}
