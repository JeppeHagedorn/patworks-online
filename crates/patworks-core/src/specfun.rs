//! Special functions behind PATworks' outlier limits, in plain `f64`.
//!
//! PATworks computes its limits with base MATLAB only:
//!
//! | Function           | MATLAB                                                  |
//! |--------------------|---------------------------------------------------------|
//! | [`f_quantile`]     | `+outliers/+internal/fQuantile.m` (`betaincinv`)        |
//! | [`chi2_quantile`]  | `+outliers/+internal/chiSquareQuantile.m` (`gammaincinv`)|
//! | [`erf_inv`]        | `erfinv`, used by `jacksonMudholkar.m`                  |
//!
//! The building blocks are the regularized incomplete beta and gamma
//! functions ([`beta_inc`], [`gamma_inc`]), their inverses
//! ([`beta_inc_inv`], [`gamma_inc_inv`]), [`ln_gamma`] and the standard normal
//! quantile [`norm_ppf`] (Wichura's AS 241, PPND16).
//!
//! Accuracy is checked against SciPy (and, for the forward functions, 40-digit
//! series) in `tests/specfun_reference.rs`. Three choices matter for it:
//!
//! - The factor `x^a (1-x)^b / B(a, b)` (and `x^a e^-x / Γ(a)`) is evaluated
//!   in Temme's form, `exp(a·log1pmx(u) + b·log1pmx(v))` around the mean plus
//!   Stirling corrections, never as a difference of large `ln_gamma` values.
//!   With `a, b` in the thousands the naive form loses about `a·ε` in the
//!   exponent.
//! - The inverses solve for whichever tail probability is at most 1/2 and
//!   carry `x` and `1 - x` separately, so both stay accurate near 1.
//! - Newton steps work on `ln(F / target)`, in `ln x` when `x` is small, and
//!   are kept inside a bracket that is bisected (geometrically across orders
//!   of magnitude) whenever a step leaves it, so every solve terminates.
//!
//! Invalid arguments give NaN; nothing here panics.

const EPS: f64 = f64::EPSILON;
/// `ln(sqrt(2π))`.
const LN_SQRT_2PI: f64 = 0.918_938_533_204_672_7;
/// `1 - γ` (Euler–Mascheroni).
const ONE_MINUS_EULER: f64 = 0.422_784_335_098_467_13;
/// Smallest magnitude kept in the modified Lentz continued fractions.
const TINY: f64 = 1e-300;
/// Newton iterations before an inverse gives up (it is then within the
/// bracket, which bisection has shrunk at every rejected step).
const MAX_SOLVE: usize = 300;

/// `(-1)^k (ζ(k) - 1) / k` for `k = 2..=30`: the Taylor coefficients of
/// `ln Γ(2 + z) = (1 - γ) z + Σ c_k z^k`, convergent for `|z| < 2`.
const LGAMMA2_COEF: [f64; 29] = [
    0.322_467_033_424_113_2,
    -0.067_352_301_053_198_1,
    0.020_580_808_427_784_546,
    -0.007_385_551_028_673_986,
    0.002_890_510_330_741_523_4,
    -0.001_192_753_911_703_261,
    0.000_509_669_524_743_042_5,
    -0.000_223_154_758_453_579_39,
    9.945_751_278_180_853e-5,
    -4.492_623_673_813_314e-5,
    2.050_721_277_567_069e-5,
    -9.439_488_275_268_397e-6,
    4.374_866_789_907_488e-6,
    -2.039_215_753_801_366e-6,
    9.551_412_130_407_42e-7,
    -4.492_469_198_764_566e-7,
    2.120_718_480_555_466_5e-7,
    -1.004_322_482_396_809_9e-7,
    4.769_810_169_363_980_4e-8,
    -2.271_109_460_894_316_4e-8,
    1.083_865_921_489_695_5e-8,
    -5.183_475_041_970_047e-9,
    2.483_674_543_802_478_5e-9,
    -1.192_140_140_586_091_2e-9,
    5.731_367_241_678_862e-10,
    -2.759_522_885_124_233_4e-10,
    1.330_476_437_424_449e-10,
    -6.422_964_563_838_1e-11,
    3.104_424_774_732_227_6e-11,
];

/// `B_2k / (2k (2k - 1))`, k = 1..=8: Stirling's series for `ln Γ`.
const STIRLING_COEF: [f64; 8] = [
    1.0 / 12.0,
    -1.0 / 360.0,
    1.0 / 1260.0,
    -1.0 / 1680.0,
    1.0 / 1188.0,
    -691.0 / 360_360.0,
    1.0 / 156.0,
    -3617.0 / 122_400.0,
];

/// `ln Γ(x)` for `x > 0`; NaN for `x <= 0` or NaN, `+∞` for `x = +∞`.
///
/// Below 2.5 a Taylor series of `ln Γ(2 + z)`, `|z| <= 1/2`, plus at most
/// two recurrence steps keeps relative accuracy next to the zeros at 1 and
/// 2; from 2.5 to 10 the recurrence steps down into that range; from 10 up
/// Stirling's series.
pub fn ln_gamma(x: f64) -> f64 {
    if x.is_nan() || x <= 0.0 {
        return f64::NAN;
    }
    if x == f64::INFINITY {
        return f64::INFINITY;
    }
    if x < 0.5 {
        lgamma2p(x) - x.ln() - x.ln_1p()
    } else if x < 1.5 {
        lgamma2p(x - 1.0) - x.ln()
    } else if x < 2.5 {
        lgamma2p(x - 2.0)
    } else if x < 10.0 {
        // ln Γ(x) = ln Γ(x - n) + ln((x - 1)...(x - n)); every x - k is exact.
        let mut z = x;
        let mut product = 1.0;
        while z >= 2.5 {
            z -= 1.0;
            product *= z;
        }
        lgamma2p(z - 2.0) + product.ln()
    } else {
        (x - 0.5) * x.ln() - x + LN_SQRT_2PI + stirling_series(x)
    }
}

/// `ln Γ(2 + z)` for `|z| <= 1/2`.
fn lgamma2p(z: f64) -> f64 {
    let mut poly = 0.0;
    for c in LGAMMA2_COEF.iter().rev() {
        poly = poly * z + c;
    }
    z * (ONE_MINUS_EULER + z * poly)
}

/// The tail of Stirling's series, `ln Γ(x) - [(x - ½) ln x - x + ln √(2π)]`,
/// for `x >= 10` (truncation error below 2e-18 there).
fn stirling_series(x: f64) -> f64 {
    let r = 1.0 / x;
    let r2 = r * r;
    let mut sum = 0.0;
    for c in STIRLING_COEF.iter().rev() {
        sum = sum * r2 + c;
    }
    r * sum
}

/// `μ(x) = ln Γ(x) - [(x - ½) ln x - x + ln √(2π)]` for any `x > 0`.
fn stirling_error(x: f64) -> f64 {
    if x >= 10.0 {
        stirling_series(x)
    } else {
        ln_gamma(x) - ((x - 0.5) * x.ln() - x + LN_SQRT_2PI)
    }
}

/// `ln(1 + t) - t` for `t > -1`, accurate relative to the result.
///
/// For `t` in [-1/2, 1] this sums `-2s²/(1-s) + 2 Σ s^(2k+1)/(2k+1)`,
/// `s = t / (2 + t)` (|s| ≤ 1/3), whose terms do not cancel.
fn log1pmx(t: f64) -> f64 {
    if !(-0.5..=1.0).contains(&t) {
        return t.ln_1p() - t;
    }
    let s = t / (2.0 + t);
    let s2 = s * s;
    let mut power = s * s2;
    let mut odd = 0.0;
    let mut k = 3.0;
    loop {
        let term = power / k;
        odd += term;
        if term.abs() <= EPS * 1e-2 * odd.abs() {
            break;
        }
        power *= s2;
        k += 2.0;
    }
    -2.0 * s2 / (1.0 - s) + 2.0 * odd
}

/// `a + b` as an unevaluated sum `(sum, error)` (Knuth's TwoSum).
fn two_sum(a: f64, b: f64) -> (f64, f64) {
    let sum = a + b;
    let b_virtual = sum - a;
    let a_virtual = sum - b_virtual;
    (sum, (a - a_virtual) + (b - b_virtual))
}

/// `ln B(a, b)` without cancelling large `ln Γ` values.
fn ln_beta(a: f64, b: f64) -> f64 {
    let c = a + b;
    LN_SQRT_2PI - 0.5 * c.ln() - (a - 0.5) * (b / a).ln_1p() - (b - 0.5) * (a / b).ln_1p()
        + stirling_error(a)
        + stirling_error(b)
        - stirling_error(c)
}

/// `x^a y^b / B(a, b)` with `y = 1 - x` passed separately (the smaller of
/// the two is taken as exact).
///
/// Written as `sqrt(ab / (2π(a+b))) exp(T + μ(a+b) - μ(a) - μ(b))` with
/// `T = a ln(x/x0) + b ln(y/y0)`, `x0 = a/(a+b)`; since `a(x/x0 - 1) +
/// b(y/y0 - 1) = 0`, near the mean `T = a log1pmx(u) + b log1pmx(v)`.
fn beta_power_terms(a: f64, b: f64, x: f64, y: f64) -> f64 {
    let (c, c_err) = two_sum(a, b);
    // u = x/x0 - 1 and v = y/y0 - 1, from whichever of x, y is exact.
    let (u, v) = if x <= y {
        let u = (x.mul_add(c, -a) + x * c_err) / a;
        (u, -u * (a / b))
    } else {
        let v = (y.mul_add(c, -b) + y * c_err) / b;
        (-v * (b / a), v)
    };
    let mut log = 0.5 * (a * (b / c)).ln() - LN_SQRT_2PI + stirling_error(c)
        - stirling_error(a)
        - stirling_error(b);
    let near = |t: f64| (-0.5..=1.0).contains(&t);
    if near(u) && near(v) {
        return (log + a * log1pmx(u) + b * log1pmx(v)).exp();
    }
    // ln(x/x0) = ln x + ln(1 + b/a) once x/x0 is far below 1; x^a is then
    // taken from powf.
    let mut powers = [(1.0, 0.0); 2];
    if u > -0.5 {
        log += a * u.ln_1p();
    } else {
        log += a * (b / a).ln_1p();
        powers[0] = (x, a);
    }
    if v > -0.5 {
        log += b * v.ln_1p();
    } else {
        log += b * (a / b).ln_1p();
        powers[1] = (y, b);
    }
    power_product(log, &powers)
}

/// `exp(log) · Π z^e`. `powf` is good to about an ulp, while `exp(e ln z)`
/// carries the rounding of `ln z` times `|e ln z|` (up to 1e-13 relative),
/// so the powers are multiplied in whenever their product is a normal
/// number; otherwise everything goes through one `exp`.
fn power_product(log: f64, powers: &[(f64, f64)]) -> f64 {
    let mut factor = 1.0;
    let mut all = log;
    for &(z, e) in powers {
        factor *= z.powf(e);
        all += e * z.ln();
    }
    if factor >= f64::MIN_POSITIVE && factor.is_finite() && log.abs() < 700.0 {
        factor * log.exp()
    } else {
        all.exp()
    }
}

/// Continued fraction for `I_x(a, b)` (modified Lentz); converges quickly
/// for `x < (a + 1) / (a + b + 2)`.
fn beta_cf(a: f64, b: f64, x: f64) -> f64 {
    let max_iter = 1000 + (20.0 * (a + b).sqrt()) as usize;
    let qab = a + b;
    let qap = a + 1.0;
    let qam = a - 1.0;
    let clamp = |v: f64| if v.abs() < TINY { TINY } else { v };
    let mut c = 1.0;
    let mut d = 1.0 / clamp(1.0 - qab * x / qap);
    let mut h = d;
    for m in 1..=max_iter {
        let m = m as f64;
        let m2 = 2.0 * m;
        let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
        d = 1.0 / clamp(1.0 + aa * d);
        c = clamp(1.0 + aa / c);
        h *= d * c;
        let aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
        d = 1.0 / clamp(1.0 + aa * d);
        c = clamp(1.0 + aa / c);
        let delta = d * c;
        h *= delta;
        if (delta - 1.0).abs() <= EPS {
            break;
        }
    }
    h
}

/// `2F1(a + b, 1; a + 1; x) = Σ (a+b)_n / (a+1)_n x^n`, so that `I_x(a, b) =
/// x^a y^b / (a B(a, b)) · 2F1`. Positive terms; used for `x <= 1/2` with
/// `(a + b) x` moderate, where it needs at most a few hundred terms.
fn beta_series(a: f64, b: f64, x: f64) -> f64 {
    let mut term = 1.0;
    let mut sum = 1.0;
    let mut n = 0.0;
    loop {
        term *= (a + b + n) / (a + 1.0 + n) * x;
        sum += term;
        n += 1.0;
        let shrinking = (a + b + n) * x < a + 1.0 + n;
        if (shrinking && term <= 0.5 * EPS * sum) || n > 10_000.0 {
            return sum;
        }
    }
}

/// `(I_x(a, b), 1 - I_x(a, b), x^a y^b / B(a, b))` for valid arguments,
/// `y = 1 - x` given separately.
///
/// Where `z = min(x, 1 - x)` has `(a + b) z <= 30`, the tail on z's side
/// comes from [`beta_series`], unless it exceeds 0.95 (the other tail, found
/// by subtraction, would inherit its rounding enlarged up to 19-fold).
/// Otherwise the continued fraction computes the tail below
/// `x = (a + 1)/(a + b + 2)` or the one above it.
///
/// Known weak spot: for `a >> b` with `x` just below that switch (close to
/// 1), the continued fraction needs ~100 terms and loses accuracy roughly in
/// proportion to the tail's condition number `x I'/I` (6e-13 relative at
/// `a = 5000, b = 0.05, x = 0.99978`, where that number is 8e3). DiDonato &
/// Morris's BGRAT expansion would fix it; the reference test measures it.
fn beta_inc_parts(a: f64, b: f64, x: f64, y: f64) -> (f64, f64, f64) {
    if x <= 0.0 {
        return (0.0, 1.0, 0.0);
    }
    if y <= 0.0 {
        return (1.0, 0.0, 0.0);
    }
    let power = beta_power_terms(a, b, x, y);
    if (a + b) * x.min(y) <= 30.0 {
        if x <= y {
            let lower = power * beta_series(a, b, x) / a;
            if lower <= 0.95 {
                return (lower, 1.0 - lower, power);
            }
        } else {
            let upper = power * beta_series(b, a, y) / b;
            if upper <= 0.95 {
                return (1.0 - upper, upper, power);
            }
        }
    }
    if x < (a + 1.0) / (a + b + 2.0) {
        let lower = power * beta_cf(a, b, x) / a;
        (lower, 1.0 - lower, power)
    } else {
        let upper = power * beta_cf(b, a, y) / b;
        (1.0 - upper, upper, power)
    }
}

fn valid_shape(a: f64) -> bool {
    a > 0.0 && a.is_finite()
}

fn valid_probability(p: f64) -> bool {
    (0.0..=1.0).contains(&p)
}

/// Regularized incomplete beta function `I_x(a, b)` (MATLAB `betainc(x, a,
/// b)`), for `0 <= x <= 1` and finite `a, b > 0`; NaN otherwise.
pub fn beta_inc(x: f64, a: f64, b: f64) -> f64 {
    if !valid_probability(x) || !valid_shape(a) || !valid_shape(b) {
        return f64::NAN;
    }
    beta_inc_parts(a, b, x, 1.0 - x).0
}

/// A point `(z, 1 - z)` of the solver, ordered by `z` but compared on
/// whichever coordinate is the more precise.
#[derive(Clone, Copy)]
struct Pair {
    z: f64,
    w: f64,
}

impl Pair {
    fn from_z(z: f64) -> Self {
        Pair { z, w: 1.0 - z }
    }
    fn from_w(w: f64) -> Self {
        Pair { z: 1.0 - w, w }
    }
    fn below(self, other: Pair) -> bool {
        if self.z > 0.5 && other.z > 0.5 {
            self.w > other.w
        } else {
            self.z < other.z
        }
    }
    /// A point between `lo` and `hi`: geometric means when they are orders
    /// of magnitude apart (in `z` near 0, in `w` near 1), else the middle.
    fn between(lo: Pair, hi: Pair) -> Pair {
        if hi.z <= 0.5 {
            let l = lo.z.max(f64::MIN_POSITIVE);
            if hi.z > 4.0 * l {
                Pair::from_z(l.sqrt() * hi.z.sqrt())
            } else {
                Pair::from_z(0.5 * (lo.z + hi.z))
            }
        } else if lo.z > 0.5 {
            let h = hi.w.max(f64::MIN_POSITIVE);
            if lo.w > 4.0 * h {
                Pair::from_w(h.sqrt() * lo.w.sqrt())
            } else {
                Pair::from_w(0.5 * (lo.w + hi.w))
            }
        } else {
            Pair::from_z(0.5 * (lo.z + hi.z))
        }
    }
}

/// Initial guess for `I_z(a, b) = t`, `0 < t <= 1/2`.
fn beta_inv_guess(t: f64, a: f64, b: f64) -> Pair {
    // Leading term of the lower tail: I_z ≈ z^a / (a B(a, b)).
    let log_small = (t.ln() + a.ln() + ln_beta(a, b)) / a;
    let small = log_small.exp();
    if small * (b + 1.0) < 1e-3 {
        return Pair::from_z(small);
    }
    if a >= 1.0 && b >= 1.0 {
        // Abramowitz & Stegun 26.5.22 (as in Numerical Recipes' invbetai),
        // with the exact normal quantile.
        let x = norm_ppf(t);
        let al = (x * x - 3.0) / 6.0;
        let h = 2.0 / (1.0 / (2.0 * a - 1.0) + 1.0 / (2.0 * b - 1.0));
        let w = x * (al + h).sqrt() / h
            - (1.0 / (2.0 * b - 1.0) - 1.0 / (2.0 * a - 1.0)) * (al + 5.0 / 6.0 - 2.0 / (3.0 * h));
        let e = b * (2.0 * w).exp();
        let guess = Pair {
            z: a / (a + e),
            w: e / (a + e),
        };
        if guess.z > 0.0 && guess.w > 0.0 && guess.z.is_finite() && guess.w.is_finite() {
            return guess;
        }
        return Pair::from_z(small.min(0.5));
    }
    // Small shapes: the two power-law ends of the density (Numerical Recipes).
    let ln_ta = a * (a / (a + b)).ln();
    let ln_tb = b * (b / (a + b)).ln();
    let ta = ln_ta.exp() / a;
    let tb = ln_tb.exp() / b;
    let s = ta + tb;
    if t < ta / s {
        Pair::from_z((a * s * t).powf(1.0 / a))
    } else {
        Pair::from_w((b * s * (1.0 - t)).powf(1.0 / b))
    }
}

/// Solve `I_z(a, b) = t` for `0 < t <= 1/2`, returning `(z, 1 - z)`.
///
/// Newton on `r = ln(I / t)`: in `ln z` while `z <= 1/2`, in `w = 1 - z`
/// beyond, bracketed.
fn beta_inv_lower(t: f64, a: f64, b: f64) -> Pair {
    let mut lo = Pair { z: 0.0, w: 1.0 };
    let mut hi = Pair { z: 1.0, w: 0.0 };
    let mut x = beta_inv_guess(t, a, b);
    if !(x.z > 0.0 && x.w > 0.0) {
        x = Pair::from_z(0.5);
    }
    if x.z < f64::MIN_POSITIVE {
        // The root is subnormal or underflows; the leading term is exact
        // to far below the precision left there.
        return x;
    }
    let mut last_step = f64::INFINITY;
    for _ in 0..MAX_SOLVE {
        let (lower, _, power) = beta_inc_parts(a, b, x.z, x.w);
        if lower == t {
            return x;
        }
        if lower < t {
            lo = x;
        } else {
            hi = x;
        }
        let r = ((lower - t) / t).ln_1p();
        let mut next = None;
        let mut step = f64::INFINITY;
        if lower > 0.0 && power > 0.0 && r.is_finite() {
            if x.z <= 0.5 {
                // d ln I / d ln z = z I' / I = power / (w I).
                let slope = power / (x.w * lower);
                let ds = -r / slope;
                if ds.is_finite() {
                    step = ds.abs();
                    next = Some(Pair::from_z(x.z * ds.exp()));
                }
            } else {
                // d ln I / dw = -I' / I = -power / (z w I).
                let dw = r * x.z * x.w * lower / power;
                if dw.is_finite() {
                    step = (dw / x.w).abs();
                    next = Some(Pair::from_w(x.w + dw));
                }
            }
        }
        let candidate = match next {
            Some(n) if lo.below(n) && n.below(hi) => n,
            _ => {
                step = f64::INFINITY;
                Pair::between(lo, hi)
            }
        };
        x = candidate;
        // Converged, or at the rounding floor (steps no longer shrinking).
        if step <= 4.0 * EPS || (step < 1e-12 && step > 0.5 * last_step) {
            break;
        }
        last_step = step;
        if !(lo.below(hi)) {
            break;
        }
    }
    x
}

/// `(x, 1 - x)` with `I_x(a, b) = p`, both to full relative precision.
fn beta_inc_inv_pair(p: f64, a: f64, b: f64) -> Option<(f64, f64)> {
    if !valid_probability(p) || !valid_shape(a) || !valid_shape(b) {
        return None;
    }
    if p == 0.0 {
        return Some((0.0, 1.0));
    }
    if p == 1.0 {
        return Some((1.0, 0.0));
    }
    Some(if p <= 0.5 {
        let s = beta_inv_lower(p, a, b);
        (s.z, s.w)
    } else {
        // I_x(a, b) = p  <=>  I_(1-x)(b, a) = 1 - p (exact for p > 1/2).
        let s = beta_inv_lower(1.0 - p, b, a);
        (s.w, s.z)
    })
}

/// Inverse of [`beta_inc`] in `x`: MATLAB `betaincinv(p, a, b)`, SciPy
/// `betaincinv(a, b, p)`. 0 at `p = 0`, 1 at `p = 1`, NaN for `p` outside
/// [0, 1] or non-positive or non-finite shapes.
pub fn beta_inc_inv(p: f64, a: f64, b: f64) -> f64 {
    beta_inc_inv_pair(p, a, b).map_or(f64::NAN, |(x, _)| x)
}

/// `x^a e^-x / Γ(a)`, via `a (ln(x/a) - (x - a)/a)` around `x = a`.
fn gamma_power_terms(a: f64, x: f64) -> f64 {
    let t = (x - a) / a;
    let e = if (-0.5..=1.0).contains(&t) {
        a * log1pmx(t)
    } else if t > 1.0 {
        a * t.ln_1p() - (x - a)
    } else if a <= 10.0 {
        // x far below a small a: take x^a from powf.
        let rest = -a * a.ln() - (x - a) - stirling_error(a) + 0.5 * a.ln() - LN_SQRT_2PI;
        return power_product(rest, &[(x, a)]);
    } else {
        let ratio = x / a;
        let ln_ratio = if ratio >= f64::MIN_POSITIVE {
            ratio.ln()
        } else {
            x.ln() - a.ln()
        };
        a * ln_ratio - (x - a)
    };
    (e - stirling_error(a) + 0.5 * a.ln() - LN_SQRT_2PI).exp()
}

/// `(P(a, x), Q(a, x), x^a e^-x / Γ(a))` for `a > 0`, `x >= 0`.
fn gamma_inc_parts(a: f64, x: f64) -> (f64, f64, f64) {
    if x <= 0.0 {
        return (0.0, 1.0, 0.0);
    }
    if x == f64::INFINITY {
        return (1.0, 0.0, 0.0);
    }
    let power = gamma_power_terms(a, x);
    let max_iter = 1000 + (40.0 * a.sqrt()) as usize;
    if x < a + 1.0 {
        // P = power Σ x^n / (a (a+1) ... (a+n)).
        let mut ap = a;
        let mut term = 1.0 / a;
        let mut sum = term;
        for _ in 0..max_iter {
            ap += 1.0;
            term *= x / ap;
            sum += term;
            if term <= sum * EPS * 0.5 {
                break;
            }
        }
        let lower = power * sum;
        (lower, 1.0 - lower, power)
    } else {
        // Q = power / (x + 1 - a - 1(1-a) / (x + 3 - a - ...)), modified Lentz.
        let clamp = |v: f64| if v.abs() < TINY { TINY } else { v };
        let mut bn = x + 1.0 - a;
        let mut c = 1.0 / TINY;
        let mut d = 1.0 / bn;
        let mut h = d;
        for i in 1..=max_iter {
            let i = i as f64;
            let an = -i * (i - a);
            bn += 2.0;
            d = 1.0 / clamp(an * d + bn);
            c = clamp(bn + an / c);
            let delta = d * c;
            h *= delta;
            if (delta - 1.0).abs() <= EPS {
                break;
            }
        }
        let upper = power * h;
        (1.0 - upper, upper, power)
    }
}

/// Regularized lower incomplete gamma function `P(a, x)` (MATLAB
/// `gammainc(x, a)`), for `x >= 0` and finite `a > 0`; NaN otherwise.
pub fn gamma_inc(x: f64, a: f64) -> f64 {
    if x.is_nan() || x < 0.0 || !valid_shape(a) {
        return f64::NAN;
    }
    gamma_inc_parts(a, x).0
}

/// Regularized upper incomplete gamma function `Q(a, x)` (MATLAB
/// `gammainc(x, a, 'upper')`), for `x >= 0` and finite `a > 0`; NaN
/// otherwise. A tail keeps its digits here, which `1 - gamma_inc` loses.
pub fn gamma_inc_upper(x: f64, a: f64) -> f64 {
    if x.is_nan() || x < 0.0 || !valid_shape(a) {
        return f64::NAN;
    }
    gamma_inc_parts(a, x).1
}

/// Inverse of [`gamma_inc`] in `x`: MATLAB `gammaincinv(p, a, 'lower')`,
/// SciPy `gammaincinv(a, p)`. 0 at `p = 0`, `+∞` at `p = 1`, NaN for `p`
/// outside [0, 1] or a non-positive or non-finite shape.
pub fn gamma_inc_inv(p: f64, a: f64) -> f64 {
    if !valid_probability(p) || !valid_shape(a) {
        return f64::NAN;
    }
    if p == 0.0 {
        return 0.0;
    }
    if p == 1.0 {
        return f64::INFINITY;
    }
    // Solve P = p in the lower half, Q = 1 - p (exact) in the upper half.
    let lower_tail = p <= 0.5;
    let target = if lower_tail { p } else { 1.0 - p };

    // Leading term of the lower tail: P ≈ x^a / Γ(a + 1).
    let small = ((p.ln() + ln_gamma(a + 1.0)) / a).exp();
    let mut x = if lower_tail && small < 1e-3 {
        small
    } else if a > 1.0 {
        // Wilson–Hilferty.
        let z = norm_ppf(p);
        let cube = 1.0 - 1.0 / (9.0 * a) + z / (3.0 * a.sqrt());
        if cube > 0.0 {
            a * cube * cube * cube
        } else {
            small
        }
    } else {
        // Numerical Recipes' invgammp start for a <= 1.
        let t = 1.0 - a * (0.253 + a * 0.12);
        if p < t {
            (p / t).powf(1.0 / a)
        } else {
            1.0 - ((1.0 - p) / (1.0 - t)).ln()
        }
    };
    if !(x > 0.0 && x.is_finite()) {
        x = a.max(1.0);
    }
    if lower_tail && x < f64::MIN_POSITIVE {
        // Subnormal or underflowing root: the leading term is exact there.
        return x;
    }

    let mut lo = 0.0f64;
    let mut hi = f64::INFINITY;
    let mut last_step = f64::INFINITY;
    for _ in 0..MAX_SOLVE {
        let (lower, upper, power) = gamma_inc_parts(a, x);
        // Matched tail F (P below, Q above) and r = ln(F / target).
        let tail = if lower_tail { lower } else { upper };
        if tail == target {
            return x;
        }
        // Both residuals increase with x when written as F - target for P
        // and target - F for Q.
        let below = if lower_tail {
            tail < target
        } else {
            tail > target
        };
        if below {
            lo = x;
        } else {
            hi = x;
        }
        let r = ((tail - target) / target).ln_1p();
        let mut step = f64::INFINITY;
        let mut next = f64::NAN;
        if tail > 0.0 && power > 0.0 && r.is_finite() {
            if lower_tail {
                // d ln P / d ln x = x P' / P = power / P.
                let ds = -r * tail / power;
                step = ds.abs();
                next = x * ds.exp();
            } else {
                // d ln Q / dx = -power / (x Q).
                let dx = r * x * tail / power;
                step = (dx / x).abs();
                next = x + dx;
            }
        }
        if !(next > lo && next < hi) {
            step = f64::INFINITY;
            next = if hi == f64::INFINITY {
                lo.max(1.0) * 4.0
            } else {
                let l = lo.max(f64::MIN_POSITIVE);
                if hi > 4.0 * l {
                    l.sqrt() * hi.sqrt()
                } else {
                    0.5 * (lo + hi)
                }
            };
        }
        x = next;
        if step <= 4.0 * EPS || (step < 1e-12 && step > 0.5 * last_step) {
            break;
        }
        last_step = step;
        if lo >= hi {
            break;
        }
    }
    x
}

const PPND_A: [f64; 8] = [
    3.387_132_872_796_366_5,
    133.141_667_891_784_38,
    1_971.590_950_306_551_3,
    13_731.693_765_509_46,
    45_921.953_931_549_87,
    67_265.770_927_008_7,
    33_430.575_583_588_13,
    2_509.080_928_730_122_7,
];
const PPND_B: [f64; 8] = [
    1.0,
    42.313_330_701_600_91,
    687.187_007_492_057_9,
    5_394.196_021_424_751,
    21_213.794_301_586_597,
    39_307.895_800_092_71,
    28_729.085_735_721_943,
    5_226.495_278_852_854,
];
const PPND_C: [f64; 8] = [
    1.423_437_110_749_683_5,
    4.630_337_846_156_546,
    5.769_497_221_460_691,
    3.647_848_324_763_204_5,
    1.270_458_252_452_368_4,
    0.241_780_725_177_450_6,
    0.022_723_844_989_269_184,
    0.000_774_545_014_278_341_4,
];
const PPND_D: [f64; 8] = [
    1.0,
    2.053_191_626_637_759,
    1.676_384_830_183_803_8,
    0.689_767_334_985_1,
    0.148_103_976_427_480_08,
    0.015_198_666_563_616_457,
    0.000_547_593_808_499_534_5,
    1.050_750_071_644_416_9e-9,
];
const PPND_E: [f64; 8] = [
    6.657_904_643_501_103,
    5.463_784_911_164_114,
    1.784_826_539_917_291_3,
    0.296_560_571_828_504_87,
    0.026_532_189_526_576_124,
    0.001_242_660_947_388_078_4,
    2.711_555_568_743_487_6e-5,
    2.010_334_399_292_288_1e-7,
];
const PPND_F: [f64; 8] = [
    1.0,
    0.599_832_206_555_888,
    0.136_929_880_922_735_8,
    0.014_875_361_290_850_615,
    0.000_786_869_131_145_613_3,
    1.846_318_317_510_054_8e-5,
    1.421_511_758_316_446e-7,
    2.044_263_103_389_939_7e-15,
];

fn ratio(num: &[f64; 8], den: &[f64; 8], r: f64) -> f64 {
    let horner = |c: &[f64; 8]| c.iter().rev().fold(0.0, |acc, &v| acc * r + v);
    horner(num) / horner(den)
}

/// AS 241 (PPND16) given `q = p - 1/2` and the smaller tail `min(p, 1-p)`,
/// each exact.
fn ppnd16(q: f64, tail: f64) -> f64 {
    if q.abs() <= 0.425 {
        let r = 0.180_625 - q * q;
        return q * ratio(&PPND_A, &PPND_B, r);
    }
    if tail <= 0.0 {
        return if q < 0.0 {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let r = (-tail.ln()).sqrt();
    let value = if r <= 5.0 {
        ratio(&PPND_C, &PPND_D, r - 1.6)
    } else {
        ratio(&PPND_E, &PPND_F, r - 5.0)
    };
    if q < 0.0 {
        -value
    } else {
        value
    }
}

/// Standard normal quantile `Φ⁻¹(p)` (Wichura, AS 241 PPND16, about 1e-16
/// relative). `-∞` at 0, `+∞` at 1, NaN outside [0, 1].
pub fn norm_ppf(p: f64) -> f64 {
    if !valid_probability(p) {
        return f64::NAN;
    }
    // p - 1/2 is exact for p >= 1/4 and 1 - p for p >= 1/2; below 1/4 only
    // the tail p itself is used.
    ppnd16(p - 0.5, p.min(1.0 - p))
}

/// Inverse error function, `erf_inv(y) = Φ⁻¹((y + 1)/2) / √2`, for
/// `-1 <= y <= 1` (`±∞` at `±1`, NaN outside).
///
/// Evaluated with `q = y/2` and tail `(1 - |y|)/2` passed to PPND16
/// directly, so small `|y|` keep full relative precision (forming
/// `(y + 1)/2` first would round them away).
pub fn erf_inv(y: f64) -> f64 {
    if !(-1.0..=1.0).contains(&y) {
        return f64::NAN;
    }
    ppnd16(0.5 * y, 0.5 * (1.0 - y.abs())) * std::f64::consts::FRAC_1_SQRT_2
}

/// F quantile as PATworks' `fQuantile.m`: NaN unless `d1, d2 > 0` are
/// finite; otherwise `(d2/d1) β / (1 - β)` with `β = betaincinv(p, d1/2,
/// d2/2)`.
///
/// `1 - β` is taken from the inverse itself rather than formed by
/// subtraction, so the value stays accurate when `β` is close to 1 (small
/// `d2`, high `p`), where MATLAB's literal `1 - beta` loses digits. `p = 1`
/// gives `+∞`, `p = 0` gives 0, `p` outside [0, 1] or NaN gives NaN.
pub fn f_quantile(p: f64, d1: f64, d2: f64) -> f64 {
    if !valid_shape(d1) || !valid_shape(d2) {
        return f64::NAN;
    }
    match beta_inc_inv_pair(p, d1 / 2.0, d2 / 2.0) {
        Some((beta, one_minus_beta)) => (d2 / d1) * beta / one_minus_beta,
        None => f64::NAN,
    }
}

/// Chi-square quantile as PATworks' `chiSquareQuantile.m`: NaN unless
/// `k > 0` is finite; otherwise `2 gammaincinv(p, k/2, 'lower')`.
pub fn chi2_quantile(p: f64, k: f64) -> f64 {
    if !valid_shape(k) {
        return f64::NAN;
    }
    2.0 * gamma_inc_inv(p, k / 2.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;

    fn rel(a: f64, b: f64) -> f64 {
        if a == b {
            0.0
        } else {
            ((a - b) / b).abs()
        }
    }

    #[test]
    fn ln_gamma_known_values() {
        assert_eq!(ln_gamma(1.0), 0.0);
        assert_eq!(ln_gamma(2.0), 0.0);
        assert!(rel(ln_gamma(0.5), PI.sqrt().ln()) < 1e-15);
        assert!(rel(ln_gamma(3.0), 2f64.ln()) < 1e-15);
        assert!(rel(ln_gamma(10.0), 362_880f64.ln()) < 1e-15);
        assert!(rel(ln_gamma(171.0), 706.573_062_245_787_4) < 1e-15);
        assert!(ln_gamma(0.0).is_nan());
        assert!(ln_gamma(-1.0).is_nan());
        assert!(ln_gamma(f64::NAN).is_nan());
        assert_eq!(ln_gamma(f64::INFINITY), f64::INFINITY);
    }

    #[test]
    fn norm_ppf_known_values_and_edges() {
        assert!(rel(norm_ppf(0.975), 1.959_963_984_540_054) < 1e-15);
        assert!(rel(norm_ppf(0.025), -1.959_963_984_540_054) < 1e-15);
        assert_eq!(norm_ppf(0.5), 0.0);
        assert_eq!(norm_ppf(0.0), f64::NEG_INFINITY);
        assert_eq!(norm_ppf(1.0), f64::INFINITY);
        assert!(norm_ppf(-0.1).is_nan());
        assert!(norm_ppf(1.1).is_nan());
        assert!(norm_ppf(f64::NAN).is_nan());
        // erf_inv(erf(1)) = 1; erf(1) = 0.8427007929497149.
        assert!(rel(erf_inv(0.842_700_792_949_714_9), 1.0) < 1e-15);
        assert!(rel(erf_inv(1e-20), 1e-20 * PI.sqrt() / 2.0) < 1e-15);
        assert_eq!(erf_inv(1.0), f64::INFINITY);
        assert_eq!(erf_inv(-1.0), f64::NEG_INFINITY);
        assert_eq!(erf_inv(0.0), 0.0);
        assert!(erf_inv(1.5).is_nan());
        assert!(erf_inv(f64::NAN).is_nan());
    }

    #[test]
    fn chi2_and_f_known_values() {
        assert!(rel(chi2_quantile(0.95, 1.0), 3.841_458_820_694_124) < 1e-14);
        assert!(rel(chi2_quantile(0.95, 2.0), 5.991_464_547_107_979) < 1e-14);
        // F(0.95; 1, 1) = tan(0.95 π/2)^2.
        let exact = (0.95 * PI / 2.0).tan().powi(2);
        assert!(rel(f_quantile(0.95, 1.0, 1.0), exact) < 1e-13);
        // F(p; 2, 2) = p / (1 - p).
        assert!(rel(f_quantile(0.99, 2.0, 2.0), 99.0) < 1e-13);
        assert_eq!(f_quantile(0.0, 3.0, 7.0), 0.0);
        assert_eq!(f_quantile(1.0, 3.0, 7.0), f64::INFINITY);
        assert_eq!(chi2_quantile(0.0, 3.0), 0.0);
        assert_eq!(chi2_quantile(1.0, 3.0), f64::INFINITY);
        for bad in [0.0, -1.0, f64::INFINITY, f64::NAN] {
            assert!(f_quantile(0.95, bad, 5.0).is_nan());
            assert!(f_quantile(0.95, 5.0, bad).is_nan());
            assert!(chi2_quantile(0.95, bad).is_nan());
        }
        assert!(f_quantile(f64::NAN, 2.0, 3.0).is_nan());
        assert!(f_quantile(1.5, 2.0, 3.0).is_nan());
        assert!(chi2_quantile(-0.5, 2.0).is_nan());
    }

    #[test]
    fn beta_inc_closed_forms_and_symmetry() {
        // I_x(1, 1) = x; I_x(a, 1) = x^a; I_x(1, b) = 1 - (1 - x)^b.
        for &x in &[1e-300, 1e-10, 0.1, 0.5, 0.9, 1.0 - 1e-10] {
            assert!(rel(beta_inc(x, 1.0, 1.0), x) < 1e-15);
            assert!(rel(beta_inc(x, 3.5, 1.0), x.powf(3.5)) < 1e-14);
            assert!(rel(beta_inc(x, 1.0, 2.5), -(2.5 * (-x).ln_1p()).exp_m1()) < 1e-14);
        }
        // I_x(a, b) = 1 - I_(1-x)(b, a).
        for &(a, b) in &[(0.5, 0.5), (2.0, 30.0), (0.05, 7.0), (400.0, 350.0)] {
            for &x in &[0.001, 0.25, 0.5, 0.75, 0.999] {
                let sum = beta_inc(x, a, b) + beta_inc(1.0 - x, b, a);
                assert!((sum - 1.0).abs() < 1e-14, "{a} {b} {x}: {sum}");
            }
        }
        assert_eq!(beta_inc(0.0, 2.0, 3.0), 0.0);
        assert_eq!(beta_inc(1.0, 2.0, 3.0), 1.0);
        for bad in [-0.1, 1.1, f64::NAN] {
            assert!(beta_inc(bad, 2.0, 3.0).is_nan());
        }
        for bad in [0.0, -2.0, f64::INFINITY, f64::NAN] {
            assert!(beta_inc(0.5, bad, 3.0).is_nan());
            assert!(beta_inc(0.5, 2.0, bad).is_nan());
        }
    }

    #[test]
    fn beta_inc_inv_edges_and_round_trip() {
        assert_eq!(beta_inc_inv(0.0, 2.0, 3.0), 0.0);
        assert_eq!(beta_inc_inv(1.0, 2.0, 3.0), 1.0);
        for bad in [-0.1, 1.1, f64::NAN] {
            assert!(beta_inc_inv(bad, 2.0, 3.0).is_nan());
        }
        for bad in [0.0, -2.0, f64::INFINITY, f64::NAN] {
            assert!(beta_inc_inv(0.5, bad, 3.0).is_nan());
            assert!(beta_inc_inv(0.5, 2.0, bad).is_nan());
        }
        // I_x(a, 1) = x^a  =>  x = p^(1/a).
        assert!(rel(beta_inc_inv(0.3, 2.5, 1.0), 0.3f64.powf(0.4)) < 1e-14);
        // Round trip on the smaller tail, with x and 1 - x carried apart
        // (x itself rounds to 1 for, e.g., a = b = 0.05, p = 0.95).
        for &(a, b) in &[(0.05, 0.05), (0.5, 20.0), (15.0, 0.3), (1000.0, 1000.0)] {
            for &p in &[1e-8, 0.05, 0.5, 0.95, 1.0 - 1e-8] {
                let (x, y) = beta_inc_inv_pair(p, a, b).unwrap();
                assert!((0.0..=1.0).contains(&x));
                assert_eq!(x, beta_inc_inv(p, a, b));
                let (lower, upper, _) = beta_inc_parts(a, b, x, y);
                let error = if p <= 0.5 {
                    rel(lower, p)
                } else {
                    rel(upper, 1.0 - p)
                };
                assert!(error < 1e-11, "{a} {b} {p}: {x} {y}");
            }
        }
    }

    #[test]
    fn gamma_inc_closed_forms_and_edges() {
        // P(1, x) = 1 - e^-x.
        for &x in &[1e-300, 1e-8, 0.5, 2.0, 30.0] {
            assert!(rel(gamma_inc(x, 1.0), -(-x).exp_m1()) < 1e-15);
        }
        assert_eq!(gamma_inc(0.0, 2.0), 0.0);
        assert_eq!(gamma_inc(f64::INFINITY, 2.0), 1.0);
        assert!(gamma_inc(-1.0, 2.0).is_nan());
        assert!(gamma_inc(f64::NAN, 2.0).is_nan());
        for bad in [0.0, -1.0, f64::INFINITY, f64::NAN] {
            assert!(gamma_inc(1.0, bad).is_nan());
            assert!(gamma_inc_inv(0.5, bad).is_nan());
            assert!(gamma_inc_upper(1.0, bad).is_nan());
        }
        // Q(1, x) = exp(-x) and Q(2, x) = (1 + x) exp(-x), far into the
        // tail. A rounded x alone moves exp(-x) by x eps.
        for &x in &[0.0, 0.5, 15.0, 600.0] {
            let bound = 4.0 * EPS * (10.0 + x);
            assert!(rel(gamma_inc_upper(x, 1.0), (-x).exp()) < bound);
            assert!(rel(gamma_inc_upper(x, 2.0), (1.0 + x) * (-x).exp()) < bound);
        }
        assert_eq!(gamma_inc_inv(0.0, 2.0), 0.0);
        assert_eq!(gamma_inc_inv(1.0, 2.0), f64::INFINITY);
        for bad in [-0.1, 1.1, f64::NAN] {
            assert!(gamma_inc_inv(bad, 2.0).is_nan());
        }
        // P(1, x) = p  =>  x = -ln(1 - p).
        for &p in &[1e-12, 0.3, 0.999_999] {
            assert!(rel(gamma_inc_inv(p, 1.0), -(-p).ln_1p()) < 1e-14);
        }
        for &a in &[0.01, 0.5, 3.0, 250.0, 5000.0] {
            for &p in &[1e-9, 0.01, 0.5, 0.99, 1.0 - 1e-9] {
                let x = gamma_inc_inv(p, a);
                if x == 0.0 {
                    // Underflow: P(a, x) ≈ x^a / Γ(a + 1) = p below e^-745.
                    assert!((p.ln() + ln_gamma(a + 1.0)) / a < -745.0);
                    continue;
                }
                let (lower, upper, _) = gamma_inc_parts(a, x);
                let error = if p <= 0.5 {
                    rel(lower, p)
                } else {
                    rel(upper, 1.0 - p)
                };
                assert!(error < 1e-11, "{a} {p}: {x}");
            }
        }
    }

    #[test]
    fn helpers_are_accurate() {
        for &t in &[-0.5, -0.1, -1e-5, 1e-9, 0.3, 1.0] {
            let series = log1pmx(t);
            let direct = t.ln_1p() - t;
            assert!(rel(series, direct) < 1e-9 || t.abs() < 1e-3);
        }
        let t = 1e-5f64;
        let taylor = -t * t / 2.0 + t.powi(3) / 3.0 - t.powi(4) / 4.0 + t.powi(5) / 5.0;
        assert!(rel(log1pmx(t), taylor) < 1e-15);
        // ln B(2, 3) = ln(1/12).
        assert!(rel(ln_beta(2.0, 3.0), (1.0f64 / 12.0).ln()) < 1e-15);
    }
}
