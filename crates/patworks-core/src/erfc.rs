//! The complementary error function `erfc(x)` (MATLAB `erfc`), to full
//! relative accuracy in both tails: McNemar's chi-square p-value
//! (`patworks.metrics.pairedClassifierComparison`) is `erfc(sqrt(s / 2))`
//! and can be far below 1e-16, and `challengeModel`'s edge rule reads the
//! Gaussian tail at the axis ends.
//!
//! For `|x| < 1.25` it is `1 - erf(x)` from the Maclaurin series (erfc is
//! above 0.07 there, so the subtraction loses nothing). Beyond, it is
//! `Q(1/2, x^2)`, the regularized upper incomplete gamma function, from its
//! continued fraction (modified Lentz), times `|x| e^(-x^2) / sqrt(pi)`; and
//! `erfc(-x) = 2 - erfc(x)`. Checked against SciPy in the validation
//! reference (`tools/make_validation_reference.py`).

const FRAC_2_SQRT_PI: f64 = std::f64::consts::FRAC_2_SQRT_PI;

/// `erfc(x)`; NaN for NaN.
pub fn erfc(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if x < 0.0 {
        return 2.0 - erfc(-x);
    }
    if x < 1.25 {
        // erf(x) = 2/sqrt(pi) sum (-1)^n x^(2n+1) / (n! (2n+1)).
        let x2 = x * x;
        let mut power = x; // (-1)^n x^(2n+1) / n!
        let mut sum = x;
        for n in 1..60 {
            power *= -x2 / n as f64;
            let term = power / (2 * n + 1) as f64;
            sum += term;
            if term.abs() <= 1e-17 * sum.abs() {
                break;
            }
        }
        return 1.0 - FRAC_2_SQRT_PI * sum;
    }
    if x > 27.3 {
        return 0.0; // below the smallest subnormal
    }
    // Q(a, z) = z^a e^-z / Gamma(a) / (z + 1 - a - 1 (1 - a) / (z + 3 - a - ...)),
    // a = 1/2, z = x^2.
    const TINY: f64 = 1e-300;
    let (a, z) = (0.5, x * x);
    let clamp = |v: f64| if v.abs() < TINY { TINY } else { v };
    let mut b = z + 1.0 - a;
    let mut c = 1.0 / TINY;
    let mut d = 1.0 / b;
    let mut h = d;
    for i in 1..500 {
        let i = i as f64;
        let an = -i * (i - a);
        b += 2.0;
        d = 1.0 / clamp(an * d + b);
        c = clamp(b + an / c);
        let delta = d * c;
        h *= delta;
        if (delta - 1.0).abs() <= f64::EPSILON {
            break;
        }
    }
    x * (-z).exp() * h / std::f64::consts::PI.sqrt()
}

#[cfg(test)]
mod tests {
    use super::erfc;

    #[test]
    fn known_values() {
        // SciPy 1.18 scipy.special.erfc.
        let cases = [
            (0.0, 1.0),
            (0.5, 0.4795001221869535),
            (1.0, 0.15729920705028516),
            (1.25, 0.07709987174354177),
            (2.0, 0.004677734981047266),
            (5.0, 1.5374597944280347e-12),
            (10.0, 2.0884875837625446e-45),
            (-1.0, 1.8427007929497148),
        ];
        for (x, want) in cases {
            let got = erfc(x);
            assert!(
                ((got - want) / want).abs() < 4e-15,
                "erfc({x}) = {got}, want {want}"
            );
        }
    }
}
