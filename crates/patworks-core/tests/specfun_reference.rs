//! `patworks_core::specfun` against SciPy 1.18 (tools/make_specfun_reference.py).
//!
//! Run with `--nocapture` to see the worst relative error per function.
//!
//! Tolerances: 1e-12 relative for the inverses and quantiles, 1e-13 for the
//! forward functions, on every row except as follows.
//!
//! - Forward rows with condition number `kappa > 100` (`kappa` = the largest
//!   `|d ln f / d ln z|` over the inputs `z`, from the generator). These are
//!   far tails with large shapes (`I ~ 1e-240` at `a = 1581`, or `x` within
//!   1e-3 of 1 with `a = 5000`), where the result moves by `kappa · ε` per
//!   rounding of any intermediate, so no double evaluation is exact there:
//!   SciPy itself is off by up to 3.7e-13 (betainc) and 1.4e-12 (gammainc)
//!   from the 40-digit series the generator also records. Those rows are held
//!   to `kappa · ε` against the 40-digit series instead, and only reported
//!   against SciPy.
//! - The PATworks formula `(d2/d1) β / (1 - β)` evaluated literally, as MATLAB
//!   does, amplifies the rounding of `β` by `1/(1 - β)`; rows where that
//!   exceeds 1e3 (d2 = 1 to 3 at p = 0.99) are only reported. `f_quantile`
//!   itself is asserted on all rows against `scipy.special.fdtri`.
//!
//! ln Γ near 1 and 2 and Φ⁻¹ above 1/2 are compared with the references the
//! generator documents (a 50-digit Taylor series, `-ndtri(1 - p)`), because
//! SciPy's `gammaln` and `ndtri` lose relative accuracy there.
//!
//! The fixture is read with `patworks_core::json`, whose numbers go through
//! `str::parse::<f64>` (correctly rounded). serde_json's default parser can
//! land one ulp off, which near x = 1 shows up as a relative error of
//! `kappa · 1.1e-16` in the forward functions.

use patworks_core::json::Value;
use patworks_core::specfun::{
    beta_inc, beta_inc_inv, chi2_quantile, erf_inv, f_quantile, gamma_inc, gamma_inc_inv, ln_gamma,
    norm_ppf,
};

/// Forward rows above this condition number are not held to 1e-13.
const KAPPA_FORWARD: f64 = 100.0;

/// Worst relative error over the rows of one comparison.
struct Report {
    name: &'static str,
    tolerance: f64,
    kappa_max: f64,
    /// Tolerance `slope · kappa · ε` for rows above `kappa_max`; `None`
    /// reports them without asserting.
    slope: Option<f64>,
    rows: usize,
    worst: (f64, String),
    ill_rows: usize,
    worst_ill: (f64, String),
    worst_ratio: f64,
    failures: Vec<String>,
}

impl Report {
    fn new(name: &'static str, tolerance: f64, kappa_max: f64, slope: Option<f64>) -> Self {
        Report {
            name,
            tolerance,
            kappa_max,
            slope,
            rows: 0,
            worst: (0.0, String::new()),
            ill_rows: 0,
            worst_ill: (0.0, String::new()),
            worst_ratio: 0.0,
            failures: Vec::new(),
        }
    }

    /// Every row is well conditioned.
    fn plain(name: &'static str, tolerance: f64) -> Self {
        Report::new(name, tolerance, f64::INFINITY, None)
    }

    fn check(&mut self, actual: f64, expected: f64, kappa: f64, at: String) {
        let error = relative_error(actual, expected);
        let at = format!("{at}: {actual:e} vs {expected:e}, kappa {kappa:.2e}");
        let limit = if kappa <= self.kappa_max {
            self.rows += 1;
            if error > self.worst.0 {
                self.worst = (error, at.clone());
            }
            Some(self.tolerance)
        } else {
            self.ill_rows += 1;
            if error > self.worst_ill.0 {
                self.worst_ill = (error, at.clone());
            }
            self.worst_ratio = self.worst_ratio.max(error / (kappa * f64::EPSILON));
            self.slope
                .map(|s| self.tolerance.max(s * kappa * f64::EPSILON))
        };
        if limit.is_some_and(|limit| error.is_nan() || error > limit) {
            self.failures
                .push(format!("{} {at}: relative error {error:.2e}", self.name));
        }
    }

    fn finish(self, failures: &mut Vec<String>) {
        println!(
            "{:<26} {:>4} rows  worst {:.2e}  ({})",
            self.name, self.rows, self.worst.0, self.worst.1
        );
        if self.ill_rows > 0 {
            let how = match self.slope {
                Some(s) => format!("held to {s}·kappa·eps"),
                None => "not asserted".to_string(),
            };
            println!(
                "{:<26} {:>4} rows  worst {:.2e}  ({}); kappa > {:e}, {how}, \
                 worst error/(kappa·eps) {:.2}",
                "",
                self.ill_rows,
                self.worst_ill.0,
                self.worst_ill.1,
                self.kappa_max,
                self.worst_ratio
            );
        }
        failures.extend(self.failures);
    }
}

/// `|a - e| / |e|`; exact agreement required where `e` is 0 or infinite.
fn relative_error(actual: f64, expected: f64) -> f64 {
    if actual == expected {
        0.0
    } else if expected == 0.0 || expected.is_infinite() || actual.is_nan() {
        f64::INFINITY
    } else {
        ((actual - expected) / expected).abs()
    }
}

fn rows(fixture: &Value, key: &str) -> Vec<Vec<f64>> {
    fixture
        .get_ci(key)
        .and_then(Value::as_array)
        .unwrap_or_else(|| panic!("{key} missing"))
        .iter()
        .map(|row| row.as_f64_vec().expect("numeric row"))
        .collect()
}

#[test]
fn specfun_matches_scipy() {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/specfun_reference.json"
    ))
    .unwrap();
    let fixture = Value::parse(&text).unwrap();
    let versions = fixture.get_ci("versions").unwrap();
    let version = |k: &str| versions.get_ci(k).and_then(Value::as_str).unwrap_or("?");
    println!(
        "reference: scipy {}, numpy {}",
        version("scipy"),
        version("numpy")
    );
    let mut failures = Vec::new();

    let mut report = Report::plain("ln_gamma", 1e-13);
    for r in rows(&fixture, "gammaln") {
        report.check(ln_gamma(r[0]), r[1], 1.0, format!("x={:e}", r[0]));
    }
    report.finish(&mut failures);

    let mut report = Report::plain("norm_ppf", 1e-12);
    for r in rows(&fixture, "ndtri") {
        report.check(norm_ppf(r[0]), r[1], 1.0, format!("p={:e}", r[0]));
    }
    report.finish(&mut failures);

    let mut report = Report::plain("erf_inv", 1e-12);
    for r in rows(&fixture, "erfinv") {
        report.check(erf_inv(r[0]), r[1], 1.0, format!("y={:e}", r[0]));
    }
    report.finish(&mut failures);

    let mut scipy = Report::new("beta_inc vs scipy", 1e-13, KAPPA_FORWARD, None);
    let mut exact = Report::new("beta_inc vs 40 digits", 1e-13, KAPPA_FORWARD, Some(1.0));
    for r in rows(&fixture, "betainc") {
        let at = format!("x={:e} a={} b={}", r[0], r[1], r[2]);
        let value = beta_inc(r[0], r[1], r[2]);
        scipy.check(value, r[3], r[4], at.clone());
        exact.check(value, r[5], r[4], at);
    }
    scipy.finish(&mut failures);
    exact.finish(&mut failures);

    let mut scipy = Report::new("gamma_inc vs scipy", 1e-13, KAPPA_FORWARD, None);
    let mut exact = Report::new("gamma_inc vs 40 digits", 1e-13, KAPPA_FORWARD, Some(1.0));
    for r in rows(&fixture, "gammainc") {
        let at = format!("x={:e} a={}", r[0], r[1]);
        let value = gamma_inc(r[0], r[1]);
        scipy.check(value, r[2], r[3], at.clone());
        exact.check(value, r[4], r[3], at);
    }
    scipy.finish(&mut failures);
    exact.finish(&mut failures);

    // For the inverses kappa is |d ln x / d ln t| at the solution (t the
    // tail solved for); it is printed but no row is excluded.
    let mut report = Report::plain("beta_inc_inv", 1e-12);
    for r in rows(&fixture, "betaincinv") {
        let at = format!("p={:e} a={} b={}", r[0], r[1], r[2]);
        report.check(beta_inc_inv(r[0], r[1], r[2]), r[3], r[4], at);
    }
    report.finish(&mut failures);

    let mut hotelling = Report::plain("beta_inc_inv (Hotelling)", 1e-12);
    let mut fdtri = Report::plain("f_quantile vs fdtri", 1e-12);
    let mut literal = Report::new("f_quantile vs literal", 1e-12, 1e3, None);
    for r in rows(&fixture, "f_quantile") {
        let (p, d1, d2) = (r[0], r[1], r[2]);
        let at = format!("p={p} d1={d1} d2={d2}");
        hotelling.check(beta_inc_inv(p, d1 / 2.0, d2 / 2.0), r[3], r[6], at.clone());
        let value = f_quantile(p, d1, d2);
        fdtri.check(value, r[5], 1.0, at.clone());
        // kappa here: the literal formula's amplification 1/(1 - beta).
        literal.check(value, r[4], 1.0 / (1.0 - r[3]), at);
    }
    hotelling.finish(&mut failures);
    fdtri.finish(&mut failures);
    literal.finish(&mut failures);

    let mut report = Report::plain("gamma_inc_inv", 1e-12);
    for r in rows(&fixture, "gammaincinv") {
        let at = format!("p={:e} a={}", r[0], r[1]);
        report.check(gamma_inc_inv(r[0], r[1]), r[2], r[3], at);
    }
    report.finish(&mut failures);

    let mut report = Report::plain("chi2_quantile", 1e-12);
    for r in rows(&fixture, "chi2_quantile") {
        let at = format!("p={} k={}", r[0], r[1]);
        report.check(chi2_quantile(r[0], r[1]), r[2], 1.0, at);
    }
    report.finish(&mut failures);

    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
