//! exp and ln rounded to the nearest double. Boosting takes probabilities from
//! exp(), and its trees choose between splits that often are equal but for
//! rounding (neighbouring wavelengths). The exp() of a platform is a unit off in
//! the last place for some numbers, for others in the browser's module than on
//! another machine: enough to grow another tree. These two give one answer
//! everywhere, and the one that any calculation with more digits gives.

/// A number as the sum of two doubles, the second below the rounding of the
/// first: some 32 digits.
#[derive(Clone, Copy)]
struct Twice(f64, f64);

/// a + b, |a| >= |b|.
fn joined(a: f64, b: f64) -> Twice {
    let sum = a + b;
    Twice(sum, b - (sum - a))
}

/// a + b.
fn sum(a: f64, b: f64) -> Twice {
    let sum = a + b;
    let other = sum - a;
    Twice(sum, (a - (sum - other)) + (b - other))
}

/// a * b (Dekker).
fn product(a: f64, b: f64) -> Twice {
    let halves = |v: f64| {
        let wide = 134_217_729.0 * v;
        let high = wide - (wide - v);
        (high, v - high)
    };
    let (product, (ah, al), (bh, bl)) = (a * b, halves(a), halves(b));
    Twice(product, ((ah * bh - product) + ah * bl + al * bh) + al * bl)
}

impl Twice {
    fn plus(self, other: Twice) -> Twice {
        let Twice(high, low) = sum(self.0, other.0);
        joined(high, low + self.1 + other.1)
    }

    fn times(self, other: Twice) -> Twice {
        let Twice(high, low) = product(self.0, other.0);
        joined(high, low + (self.0 * other.1 + self.1 * other.0))
    }

    fn over(self, n: f64) -> Twice {
        let share = self.0 / n;
        let Twice(high, low) = product(share, n);
        joined(share, (((self.0 - high) - low) + self.1) / n)
    }
}

/// 2^k, k from -1022 to 1023.
fn power_of_two(k: i32) -> f64 {
    f64::from_bits(((k + 1023) as u64) << 52)
}

/// exp(x) as a number from 0.7 to 1.42 and the power of two to multiply it by.
fn exp_parts(x: f64) -> (Twice, i32) {
    // ln 2 in three parts; the first has 41 digits (binary), so that its multiples are exact.
    const LN2: [f64; 3] = [
        0.693_147_180_559_663,
        2.823_529_056_303_157_7e-13,
        1.947_045_092_380_75e-31,
    ];
    let k = (x / std::f64::consts::LN_2).round();
    let Twice(high, low) = sum(x, -k * LN2[0]);
    let Twice(more, rest) = product(-k, LN2[1]);
    let r = Twice(high, low).plus(Twice(more, rest - k * LN2[2]));
    // exp(r) - 1 = ((1 + s)^2)^2... - 1 with s = exp(r / 512) - 1 from its series.
    let r = Twice(r.0 / 512.0, r.1 / 512.0);
    let mut series = Twice(1.0, 0.0);
    for n in (2..=10).rev() {
        series = Twice(1.0, 0.0).plus(r.times(series).over(f64::from(n)));
    }
    let mut s = r.times(series);
    for _ in 0..9 {
        s = Twice(2.0 * s.0, 2.0 * s.1).plus(s.times(s));
    }
    (Twice(1.0, 0.0).plus(s), k as i32)
}

/// e^x, the nearest double. (Below 1e-308, where doubles have fewer digits, the next one at times.)
pub fn exp(x: f64) -> f64 {
    if x.is_nan() || x == 0.0 {
        return 1.0 + x;
    }
    if x > 709.79 {
        return f64::INFINITY;
    }
    if x < -745.2 {
        return 0.0;
    }
    let (Twice(value, _), k) = exp_parts(x);
    let half = k / 2;
    value * power_of_two(half) * power_of_two(k - half)
}

/// ln(x) of a normal x above 0, the nearest double (near 1, where it is all but
/// 0, sometimes the next one).
pub fn ln(x: f64) -> f64 {
    // The logarithm of the platform, set right by what its exp() leaves of x.
    let near = x.ln();
    let (Twice(high, low), k) = exp_parts(-near);
    let half = k / 2;
    let x = x * power_of_two(half) * power_of_two(k - half);
    let Twice(one, rest) = product(x, high);
    let off = (one - 1.0) + rest + x * low;
    near + (off - off * off / 2.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::{E, LN_10, LN_2};

    #[test]
    fn known_values_and_the_ends() {
        assert_eq!([exp(1.0), exp(0.0), exp(-0.0)], [E, 1.0, 1.0]);
        assert_eq!(
            [ln(2.0), ln(10.0), ln(0.5), ln(1.0)],
            [LN_2, LN_10, -LN_2, 0.0]
        );
        assert_eq!(exp(710.0), f64::INFINITY);
        assert_eq!([exp(-746.0), exp(f64::NEG_INFINITY)], [0.0, 0.0]);
        assert!(exp(f64::NAN).is_nan());
        assert!(exp(709.7).is_finite() && exp(-745.0) > 0.0);
    }

    #[test]
    fn within_a_unit_of_the_platform() {
        for i in 0..20_000 {
            let x = -40.0 + f64::from(i) * 0.002_123;
            assert!((exp(x) / x.exp() - 1.0).abs() <= 3e-16, "exp({x})");
            let y = f64::from(i + 1) / 20_011.0;
            assert!((ln(y) - y.ln()).abs() <= 3e-16 * y.ln().abs(), "ln({y})");
        }
    }
}
