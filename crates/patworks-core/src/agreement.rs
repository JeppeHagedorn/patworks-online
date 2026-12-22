//! Scale- and offset-stable moments of prediction errors. Port of
//! `+metrics/+internal/agreementMoments.m`, the kernel every regression
//! metric, `regressionStatistics` and `predictionMetrics` read from.
//!
//! Every quantity is formed in a binary-rescaled frame: a column is
//! multiplied by 2^-k (exact) so that its largest magnitude lies in
//! [0.5, 1), and before centring it is shifted to a local origin (its first
//! value) and rescaled again. Squares and cross-products then neither
//! overflow nor underflow, a large common offset does not cancel through a
//! rounded mean, and results return to data units by exact powers of two.
//! References, predictions and errors keep separate exponents.
//!
//! The line of P on Y is fitted through the errors E = P - Y (slope 1 plus
//! the slope of E on Y) where max|E| <= max|P - P0|, which avoids
//! cancellation when P tracks Y; otherwise on P directly (P shrunk towards a
//! constant, in much smaller units, or with a bias large against its spread).
//!
//! MATLAB works on n-by-m matrices with a mask per column; here one response
//! is one call and the caller drops the rows that do not count, which gives
//! the same sums. The conventions for constant references and small n are the
//! callers', as in PATworks.

/// Which moments [`moments`] forms besides those of the errors. `line`
/// implies `reference` (and the spread's centring).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Parts {
    /// `error_sd` (and, with `reference`, `rpd_sep`).
    pub spread: bool,
    /// `reference_spread`, `reference_sd`, `r2`, `rpd`.
    pub reference: bool,
    /// `slope`, `intercept`, `line_sd`.
    pub line: bool,
}

impl Parts {
    pub const ERRORS: Self = Self {
        spread: false,
        reference: false,
        line: false,
    };
    pub const SPREAD: Self = Self {
        spread: true,
        ..Self::ERRORS
    };
    pub const REFERENCE: Self = Self {
        reference: true,
        ..Self::ERRORS
    };
    pub const ALL: Self = Self {
        spread: true,
        reference: true,
        line: true,
    };
}

/// The fields of `agreementMoments` for one response. Parts not asked for
/// are NaN. A standard deviation without degrees of freedom is NaN.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Moments {
    /// Rows that count (positive weight).
    pub count: usize,
    /// `count` with equal weights, else 1/sum(w^2) of the normalised weights.
    pub effective_count: f64,
    /// Every prediction equals its reference.
    pub all_exact: bool,
    /// Every reference has the same value (compared exactly, not through a
    /// mean).
    pub constant: bool,
    /// Mean of P - Y.
    pub bias: f64,
    pub mse: f64,
    /// Root mean square error.
    pub rms: f64,
    pub mae: f64,
    /// SD of P - Y, divisor n - 1 (weighted: nEff/(nEff - 1)).
    pub error_sd: f64,
    /// Root mean square of Y about its mean.
    pub reference_spread: f64,
    /// Sample SD of Y, the same divisor as `error_sd`.
    pub reference_sd: f64,
    /// 1 - MSE / reference_spread^2.
    pub r2: f64,
    /// reference_sd / rms, formed in the rescaled frames.
    pub rpd: f64,
    /// reference_sd / error_sd.
    pub rpd_sep: f64,
    pub slope: f64,
    pub intercept: f64,
    /// SD about the line, divisor n - 2 (weighted: nEff/(nEff - 2)).
    pub line_sd: f64,
}

/// The exponent e of `[f, e] = log2(x)`: x = f 2^e with 0.5 <= |f| < 1; 0
/// for zero, infinities and NaN, as MATLAB.
pub(crate) fn exponent(x: f64) -> i32 {
    if x == 0.0 || !x.is_finite() {
        return 0;
    }
    let biased = |v: f64| ((v.to_bits() >> 52) & 0x7ff) as i32;
    match biased(x) {
        // Subnormal: 2^54 makes it normal.
        0 => biased(x * 18014398509481984.0) - 1022 - 54,
        e => e - 1022,
    }
}

fn power(k: i32) -> f64 {
    f64::from_bits(((1023 + k) as u64) << 52)
}

/// `pow2(x, k)`: x 2^k, rounded once (C's `scalbn`).
pub(crate) fn pow2(x: f64, k: i32) -> f64 {
    let (mut y, mut n) = (x, k);
    if n > 1023 {
        y *= power(1023);
        n -= 1023;
        if n > 1023 {
            y *= power(1023);
            n = (n - 1023).min(1023);
        }
    } else if n < -1022 {
        // 2^53 too large at each step, so the result is rounded only once.
        let step = power(-1022) * power(53);
        y *= step;
        n += 1022 - 53;
        if n < -1022 {
            y *= step;
            n = (n + 1022 - 53).max(-1022);
        }
    }
    y * power(n)
}

/// 2^k as two factors to multiply by in turn (the second is 1 within the
/// normal range), for scaling whole columns.
#[derive(Clone, Copy)]
pub(crate) struct Factor(f64, f64);

impl Factor {
    pub(crate) fn new(k: i32) -> Self {
        if (-1022..=1023).contains(&k) {
            Self(power(k), 1.0)
        } else {
            Self(power(k / 2), power(k - k / 2))
        }
    }

    #[inline(always)]
    pub(crate) fn of(self, x: f64) -> f64 {
        x * self.0 * self.1
    }
}

/// Largest magnitude, NaN ignored (0 for none).
pub(crate) fn max_abs(x: &[f64]) -> f64 {
    x.iter()
        .fold(0.0, |m, v| if v.abs() > m { v.abs() } else { m })
}

/// A column in units of 2^k, about its first value (the first half of
/// `centred.m`).
struct Local {
    x: Vec<f64>,
    /// The first value, in units of 2^k.
    origin: f64,
    /// Largest |x - origin|, in units of 2^k.
    largest: f64,
    k: i32,
}

/// `x` divided by 2^k and shifted to its first value.
fn local(x: &[f64], k: i32) -> Local {
    let f = Factor::new(-k);
    let origin = f.of(x[0]);
    let mut largest = 0.0;
    let x = x
        .iter()
        .map(|v| {
            let d = f.of(*v) - origin;
            if d.abs() > largest {
                largest = d.abs();
            }
            d
        })
        .collect();
    Local {
        x,
        origin,
        largest,
        k,
    }
}

/// Deviations from the weighted mean, in units of 2^k (the second half of
/// `centred.m`: rescaled again before the mean is formed).
struct Centred {
    d: Vec<f64>,
    k: i32,
    /// The mean about the origin, in units of 2^k.
    mean: f64,
    /// Weighted sum of squares.
    squares: f64,
}

fn centre<W: Fn(usize) -> f64>(from: Local, w: &W, divisor: f64) -> Centred {
    let k = exponent(from.largest);
    let f = Factor::new(-k);
    let mut d = from.x;
    let mut total = 0.0;
    for (i, v) in d.iter_mut().enumerate() {
        *v = f.of(*v);
        total += w(i) * *v;
    }
    let mean = total / divisor;
    let mut squares = 0.0;
    for (i, v) in d.iter_mut().enumerate() {
        *v -= mean;
        squares += w(i) * *v * *v;
    }
    Centred {
        d,
        k: from.k + k,
        mean,
        squares,
    }
}

/// `agreementMoments(Y, P, W, PARTS)` of one response: the predictions `p`
/// against the references `y`, with equal weights (`None`) or one
/// nonnegative weight per row with a positive sum (rows of weight 0 are
/// ignored; equal positive weights take the unweighted route). `y` and `p`
/// have the same length; without a row every moment is NaN. NaN and
/// infinite values are not refused: they propagate.
pub fn moments(y: &[f64], p: &[f64], weights: Option<&[f64]>, parts: Parts) -> Moments {
    debug_assert_eq!(y.len(), p.len());
    let Some(w) = weights else {
        return unweighted(y, p, parts);
    };
    if w.iter().any(|v| *v == 0.0) {
        let active: Vec<usize> = (0..w.len()).filter(|&i| w[i] > 0.0).collect();
        let pick = |v: &[f64]| active.iter().map(|&i| v[i]).collect::<Vec<f64>>();
        return positive(&pick(y), &pick(p), &pick(w), parts);
    }
    positive(y, p, w, parts)
}

fn unweighted(y: &[f64], p: &[f64], parts: Parts) -> Moments {
    let n = y.len() as f64;
    kernel(y, p, |_| 1.0, n, n, true, parts)
}

/// Positive weights.
fn positive(y: &[f64], p: &[f64], w: &[f64], parts: Parts) -> Moments {
    if w.iter().all(|v| *v == w[0]) {
        return unweighted(y, p, parts);
    }
    let total: f64 = w.iter().sum();
    let wn: Vec<f64> = w.iter().map(|v| v / total).collect();
    let effective = 1.0 / wn.iter().map(|v| v * v).sum::<f64>();
    kernel(y, p, |i| wn[i], 1.0, effective, false, parts)
}

fn kernel<W: Fn(usize) -> f64>(
    y: &[f64],
    p: &[f64],
    w: W,
    divisor: f64,
    effective: f64,
    equal: bool,
    parts: Parts,
) -> Moments {
    let n = y.len();
    let mut m = Moments {
        count: n,
        effective_count: effective,
        all_exact: true,
        constant: true,
        bias: f64::NAN,
        mse: f64::NAN,
        rms: f64::NAN,
        mae: f64::NAN,
        error_sd: f64::NAN,
        reference_spread: f64::NAN,
        reference_sd: f64::NAN,
        r2: f64::NAN,
        rpd: f64::NAN,
        rpd_sep: f64::NAN,
        slope: f64::NAN,
        intercept: f64::NAN,
        line_sd: f64::NAN,
    };
    if n == 0 {
        return m;
    }
    // Divisor corrections n - k, or (nEff - k)/nEff; NaN without freedom.
    let dof = |k: f64| {
        let d = if equal {
            n as f64 - k
        } else {
            (effective - k) / effective
        };
        if d > 0.0 {
            d
        } else {
            f64::NAN
        }
    };
    let (max_y, max_p) = (max_abs(y), max_abs(p));
    m.all_exact = y.iter().zip(p).all(|(y, p)| y == p);
    m.constant = y.iter().all(|v| *v == y[0]);

    // Errors share one exponent of Y and P, so that P - Y rounds once as in
    // data units; they are then rescaled by their own exponent.
    let kc = exponent(max_y.max(max_p));
    let f = Factor::new(-kc);
    let mut largest = 0.0;
    let mut e: Vec<f64> = y
        .iter()
        .zip(p)
        .map(|(y, p)| {
            let e = f.of(*p) - f.of(*y);
            if e.abs() > largest {
                largest = e.abs();
            }
            e
        })
        .collect();
    let ke = exponent(largest);
    let k_err = kc + ke;
    let f = Factor::new(-ke);
    let error_max = f.of(largest);
    let origin = f.of(e[0]);
    let (mut total, mut squares, mut absolute, mut spread) = (0.0, 0.0, 0.0, 0.0);
    for (i, v) in e.iter_mut().enumerate() {
        let scaled = f.of(*v);
        let weighted = w(i) * scaled;
        total += weighted;
        squares += weighted * scaled;
        absolute += weighted.abs();
        *v = scaled - origin;
        if v.abs() > spread {
            spread = v.abs();
        }
    }
    let mean_square = squares / divisor;
    m.bias = pow2(total / divisor, k_err);
    m.mse = pow2(mean_square, 2 * k_err);
    m.rms = pow2(mean_square.sqrt(), k_err);
    m.mae = pow2(absolute / divisor, k_err);

    let errors = (parts.spread || parts.line).then(|| {
        let from = Local {
            x: e,
            origin,
            largest: spread,
            k: k_err,
        };
        centre(from, &w, divisor)
    });
    let mut error_units = f64::NAN;
    if let (true, Some(errors)) = (parts.spread, &errors) {
        error_units = (errors.squares / dof(1.0)).sqrt();
        m.error_sd = pow2(error_units, errors.k);
    }
    if !(parts.reference || parts.line) {
        return m;
    }

    let ky = exponent(max_y);
    let from = local(y, ky);
    let y0 = from.origin;
    let cy = centre(from, &w, divisor);
    let (k_y, syy) = (cy.k, cy.squares);
    m.reference_spread = pow2((syy / divisor).sqrt(), k_y);
    m.r2 = 1.0 - pow2(squares / syy, 2 * (k_err - k_y));
    // A ratio is formed from the two rescaled moments and only then
    // returned to data units, so neither factor overflows on its own.
    let sd_units = (syy / dof(1.0)).sqrt();
    m.reference_sd = pow2(sd_units, k_y);
    m.rpd = pow2(sd_units / mean_square.sqrt(), k_y - k_err);
    let Some(errors) = errors else {
        return m;
    };
    if parts.spread {
        m.rpd_sep = pow2(sd_units / error_units, k_y - errors.k);
    }
    if !parts.line {
        return m;
    }

    // The line, in whichever frame has the smaller rounding bound.
    let mean_y = pow2(y0, ky) + pow2(cy.mean, k_y);
    let kp = exponent(max_p);
    let f = Factor::new(-kp);
    let p0 = f.of(p[0]);
    let mut largest = 0.0;
    for v in p {
        let d = (f.of(*v) - p0).abs();
        if d > largest {
            largest = d;
        }
    }
    let kp2 = exponent(largest);
    let via_errors = pow2(error_max, k_err - kp - kp2) <= pow2(largest, -kp2);
    // The slope of `d` (centred, in units of 2^k) on Y and the SD of what
    // the line leaves.
    let fit = |c: &Centred| {
        let (mut cross, mut ss) = (0.0, 0.0);
        for (i, (y, d)) in cy.d.iter().zip(&c.d).enumerate() {
            cross += w(i) * y * d;
        }
        let scaled = cross / syy;
        for (i, (y, d)) in cy.d.iter().zip(&c.d).enumerate() {
            let r = d - scaled * y;
            ss += w(i) * r * r;
        }
        (pow2(scaled, c.k - k_y), pow2((ss / dof(2.0)).sqrt(), c.k))
    };
    if via_errors {
        let (excess, sd) = fit(&errors);
        m.slope = 1.0 + excess;
        m.line_sd = sd;
        m.intercept = m.bias - excess * mean_y;
    } else {
        let cp = centre(local(p, kp), &w, divisor);
        let (slope, sd) = fit(&cp);
        m.slope = slope;
        m.line_sd = sd;
        m.intercept = pow2(p0, kp) + pow2(cp.mean, cp.k) - slope * mean_y;
    }
    m
}

/// `centredDeviations` of `regressionStatistics.m` without NaN entries:
/// deviations from the mean, formed after a binary rescale and about the
/// first value.
pub(crate) fn centred_deviations(x: &[f64]) -> Vec<f64> {
    if x.is_empty() {
        return Vec::new();
    }
    let k = exponent(max_abs(x));
    let mut d = local(x, k).x;
    let mean = d.iter().sum::<f64>() / d.len() as f64;
    let back = Factor::new(k);
    for v in d.iter_mut() {
        *v = back.of(*v - mean);
    }
    d
}

/// Sum of squares and sqrt(sum of squares / df), formed after a binary
/// rescale: the root stays finite where the sum itself would not.
pub(crate) fn pooled_squares(d: &[f64], df: f64) -> (f64, f64) {
    let k = exponent(max_abs(d));
    let f = Factor::new(-k);
    let scaled: f64 = d.iter().map(|v| f.of(*v) * f.of(*v)).sum();
    (pow2(scaled, 2 * k), pow2((scaled / df).sqrt(), k))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exponents_and_powers_follow_log2_and_pow2() {
        assert_eq!(exponent(0.0), 0);
        assert_eq!(exponent(1.0), 1);
        assert_eq!(exponent(0.5), 0);
        assert_eq!(exponent(0.75), 0);
        assert_eq!(exponent(f64::MAX), 1024);
        assert_eq!(exponent(f64::MIN_POSITIVE), -1021);
        assert_eq!(exponent(5e-324), -1073);
        assert_eq!(exponent(f64::INFINITY), 0);
        assert_eq!(exponent(f64::NAN), 0);
        assert_eq!(pow2(0.5, 1024), 2f64.powi(1023));
        assert_eq!(pow2(0.5, -1073), 5e-324);
        assert_eq!(pow2(0.75, 2000), f64::INFINITY);
        assert_eq!(pow2(0.75, -3000), 0.0);
        assert_eq!(pow2(5e-324, 1074), 1.0);
        // One rounding only: 2^-1074 * 1.5 rounds to even (2 units), and a
        // value just below a tie must not be rounded up twice.
        assert_eq!(pow2(1.5, -1074), 1e-323);
        assert_eq!(pow2(1.5 - f64::EPSILON, -1074), 5e-324);
        for (x, k) in [(1.0, 1074), (3.0, -1060), (0.7, 5)] {
            assert_eq!(Factor::new(k).of(x * 0.0), 0.0);
            assert_eq!(Factor::new(-1024).of(f64::MAX), pow2(f64::MAX, -1024));
        }
        assert_eq!(Factor::new(1073).of(5e-324), 0.5);
    }

    #[test]
    fn frames_give_the_closed_forms() {
        // MetricScaleStabilityTest's fixture: errors [1 -1 0 2 0 -1 1].
        let y: Vec<f64> = (-3..=3).map(f64::from).collect();
        let e = [1.0, -1.0, 0.0, 2.0, 0.0, -1.0, 1.0];
        let p: Vec<f64> = y.iter().zip(&e).map(|(y, e)| y + e).collect();
        let m = moments(&y, &p, None, Parts::ALL);
        let close = |a: f64, b: f64| assert!((a - b).abs() <= 1e-15 * b.abs().max(1.0), "{a} {b}");
        close(m.rms, (8.0f64 / 7.0).sqrt());
        close(m.error_sd, (26.0f64 / 21.0).sqrt());
        close(m.r2, 5.0 / 7.0);
        close(m.slope, 1.0);
        close(m.intercept, 2.0 / 7.0);
        close(m.line_sd, (52.0f64 / 35.0).sqrt());
        close(m.rpd, (28.0f64 / 6.0).sqrt() / (8.0f64 / 7.0).sqrt());
        // Shrunk predictions take the direct frame.
        let q: Vec<f64> = p.iter().map(|v| 1e-12 * v).collect();
        let m = moments(&y, &q, None, Parts::ALL);
        assert!((m.slope / 1e-12 - 1.0).abs() < 1e-15);
        // No rows: NaN, not a panic.
        assert!(moments(&[], &[], None, Parts::ALL).rms.is_nan());
    }
}
