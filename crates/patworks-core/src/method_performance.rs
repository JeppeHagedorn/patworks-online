//! Accuracy and signal evidence of an analytical method: the numerics of
//! `patworks.validation.assessMethodPerformance`. Port of
//! `+validation/+internal/agreementStudy.m` and of `signalEvidence` in
//! `+validation/assessMethodPerformance.m`.
//!
//! One call is one acquisition condition. The caller reads the study table,
//! averages scans to reports, chooses the rows by role, and judges the numbers
//! against the limits. A number that cannot be formed is NaN, as in PATworks.

use crate::agreement::{moments, Parts};
use crate::sort::sort_f64;
use crate::specfun::{beta_inc, f_quantile};
use crate::spectral_precision::find_groups;

fn mean(v: &[f64]) -> f64 {
    v.iter().sum::<f64>() / v.len() as f64
}

/// Sum of squares about the mean.
fn squares(v: &[f64]) -> f64 {
    let m = mean(v);
    v.iter().map(|x| (x - m) * (x - m)).sum()
}

/// The finite values, sorted, each once.
fn distinct(values: &[f64]) -> Vec<f64> {
    let mut v: Vec<f64> = values.iter().copied().filter(|x| x.is_finite()).collect();
    sort_f64(&mut v);
    v.dedup();
    v
}

/// Group numbers and their count; `None` where a label is missing.
fn groups_of(labels: &[Option<&str>]) -> Option<(Vec<usize>, usize)> {
    let labels: Option<Vec<&str>> = labels.iter().copied().collect();
    labels.map(|l| find_groups(&l))
}

/// The factor by which a standard error becomes half a two-sided interval:
/// Student's t at (1 + P)/2, from t² ~ F(1, df).
fn t_critical(probability: f64, df: usize) -> f64 {
    f_quantile(probability, 1.0, df as f64).sqrt()
}

/// What the agreement study takes from the options of
/// `assessMethodPerformance`.
#[derive(Clone, Copy, Debug)]
pub struct AgreementOptions {
    pub confidence: f64,
    pub coverage: f64,
    /// NaN: the share of reports within it is not formed.
    pub error_limit: f64,
    /// Error variance of the results over that of the references, for the
    /// Deming line (NaN: none).
    pub variance_ratio: f64,
}

/// The one-row summary of `agreementStudy`. Intervals are `[lower, upper]`.
#[derive(Clone, Debug)]
pub struct Agreement {
    pub reports: usize,
    pub levels: usize,
    pub bias: f64,
    pub rmse: f64,
    pub slope: f64,
    pub intercept: f64,
    pub slope_interval: [f64; 2],
    pub intercept_interval: [f64; 2],
    pub deming_slope: f64,
    pub deming_intercept: f64,
    /// Largest distance of a level's mean from the line.
    pub max_departure: f64,
    pub lack_of_fit_f: f64,
    pub lack_of_fit_p: f64,
}

/// One reference level of `agreementStudy`.
#[derive(Clone, Debug)]
pub struct Level {
    pub reference: f64,
    pub attempted_reports: usize,
    pub missing_pairs: usize,
    pub reports: usize,
    /// NaN without an independent unit, or where one is missing.
    pub independent_units: f64,
    pub bias: f64,
    pub bias_interval: [f64; 2],
    pub recovery_percent: f64,
    pub rmse: f64,
    pub sd: f64,
    pub rsd_percent: f64,
    /// For the error of one future report.
    pub future_interval: [f64; 2],
    pub fraction_within_limit: f64,
    pub departure: f64,
}

const NONE: [f64; 2] = [f64::NAN; 2];

fn around(centre: f64, half: f64) -> [f64; 2] {
    [centre - half, centre + half]
}

/// `agreementStudy(REPORTS, CONDITION, OPTIONS)`: one entry per report in
/// `reference`, `result` (NaN: missing) and `units`, the independent unit each
/// report comes from (`None` as a whole: no unit was named; an entry `None`:
/// it is missing).
///
/// The intervals of slope and intercept rest on the cluster-robust (sandwich)
/// covariance with the CR1 factor and t with m - 1 degrees of freedom, for
/// m >= 3 units; those of a level's bias likewise, for m >= 2.
pub fn agreement_study(
    reference: &[f64],
    result: &[f64],
    units: Option<&[Option<&str>]>,
    options: &AgreementOptions,
) -> (Agreement, Vec<Level>) {
    let labels = distinct(reference);
    let rows: Vec<usize> = (0..reference.len())
        .filter(|&i| reference[i].is_finite() && result[i].is_finite())
        .collect();
    let x: Vec<f64> = rows.iter().map(|&i| reference[i]).collect();
    let y: Vec<f64> = rows.iter().map(|&i| result[i]).collect();
    let e: Vec<f64> = y.iter().zip(&x).map(|(y, x)| y - x).collect();
    let units: Option<Vec<Option<&str>>> = units.map(|u| rows.iter().map(|&i| u[i]).collect());
    let n = x.len();
    let valid_levels = distinct(&x).len();
    let mut out = Agreement {
        reports: n,
        levels: valid_levels,
        bias: f64::NAN,
        rmse: f64::NAN,
        slope: f64::NAN,
        intercept: f64::NAN,
        slope_interval: NONE,
        intercept_interval: NONE,
        deming_slope: f64::NAN,
        deming_intercept: f64::NAN,
        max_departure: f64::NAN,
        lack_of_fit_f: f64::NAN,
        lack_of_fit_p: f64::NAN,
    };
    let (x_mean, y_mean) = (mean(&x), mean(&y));
    if valid_levels >= 2 {
        let line = Parts {
            line: true,
            ..Parts::ERRORS
        };
        let m = moments(&x, &y, None, line);
        (out.slope, out.intercept) = (m.slope, m.intercept);
    }
    let fitted: Vec<f64> = x
        .iter()
        .map(|x| y_mean + out.slope * (x - x_mean))
        .collect();
    let clusters = units.as_deref().and_then(groups_of);
    if let Some((g, m)) = &clusters {
        if out.slope.is_finite() && n > 2 && *m >= 3 {
            // The variance of h'b, b the line about the mean of x, is
            // CR1 * sum over the units of (score' (Z'Z)^-1 h)^2: the
            // sandwich, multiplied out for one h at a time.
            let mut scores = vec![[0.0; 2]; *m];
            let (mut z, mut zz) = (0.0, 0.0);
            for i in 0..n {
                let (dx, r) = (x[i] - x_mean, y[i] - fitted[i]);
                z += dx;
                zz += dx * dx;
                scores[g[i]][0] += r;
                scores[g[i]][1] += dx * r;
            }
            let (count, units) = (n as f64, *m as f64);
            let factor = units / (units - 1.0) * (count - 1.0) / (count - 2.0);
            let determinant = count * zz - z * z;
            let half = |h: [f64; 2]| {
                let v = [
                    (zz * h[0] - z * h[1]) / determinant,
                    (count * h[1] - z * h[0]) / determinant,
                ];
                let sum: f64 = scores
                    .iter()
                    .map(|s| s[0] * v[0] + s[1] * v[1])
                    .map(|s| s * s)
                    .sum();
                t_critical(options.confidence, *m - 1) * (factor * sum).sqrt()
            };
            out.slope_interval = around(out.slope, half([0.0, 1.0]));
            out.intercept_interval = around(out.intercept, half([1.0, -x_mean]));
        }
    }
    let lambda = options.variance_ratio;
    if lambda.is_finite() && out.slope.is_finite() {
        let c: f64 = x
            .iter()
            .zip(&y)
            .map(|(x, y)| (x - x_mean) * (y - y_mean))
            .sum();
        if c != 0.0 {
            let d = squares(&y) - lambda * squares(&x);
            let h = d.hypot(2.0 * lambda.sqrt() * c);
            // The same root written in two ways: neither cancels.
            out.deming_slope = if d >= 0.0 {
                (d + h) / (2.0 * c)
            } else {
                2.0 * lambda * c / (h - d)
            };
            out.deming_intercept = y_mean - out.deming_slope * x_mean;
        }
    }
    let mut pure = 0.0;
    let levels: Vec<Level> = labels
        .iter()
        .map(|&label| {
            let at: Vec<usize> = (0..n).filter(|&i| x[i] == label).collect();
            let attempted = reference.iter().filter(|r| **r == label).count();
            let nr = at.len();
            let mut level = Level {
                reference: label,
                attempted_reports: attempted,
                missing_pairs: attempted - nr,
                reports: nr,
                independent_units: f64::NAN,
                bias: f64::NAN,
                bias_interval: NONE,
                recovery_percent: f64::NAN,
                rmse: f64::NAN,
                sd: f64::NAN,
                rsd_percent: f64::NAN,
                future_interval: NONE,
                fraction_within_limit: f64::NAN,
                departure: f64::NAN,
            };
            if nr == 0 {
                return level;
            }
            let pick = |v: &[f64]| at.iter().map(|&i| v[i]).collect::<Vec<f64>>();
            let (error, value, line) = (pick(&e), pick(&y), pick(&fitted));
            let zeros = vec![0.0; nr];
            let m = moments(&zeros, &error, None, Parts::SPREAD);
            let bias = m.bias;
            (level.bias, level.rmse) = (bias, m.rms);
            // About the first error, which only reduces rounding.
            let shifted: Vec<f64> = error.iter().map(|v| v - error[0]).collect();
            pure += squares(&shifted);
            if nr > 1 {
                level.sd = m.error_sd;
                let results = moments(&zeros, &value, None, Parts::SPREAD);
                if results.bias != 0.0 {
                    level.rsd_percent = 100.0 * results.error_sd / results.bias.abs();
                }
            }
            if label != 0.0 {
                level.recovery_percent = 100.0 * mean(&value) / label;
            }
            let off: Vec<f64> = value.iter().zip(&line).map(|(v, f)| v - f).collect();
            level.departure = mean(&off);
            if options.error_limit.is_finite() {
                let within = error.iter().filter(|v| v.abs() <= options.error_limit);
                level.fraction_within_limit = within.count() as f64 / nr as f64;
            }
            let here: Option<Vec<Option<&str>>> =
                units.as_ref().map(|u| at.iter().map(|&i| u[i]).collect());
            let Some((g, m)) = here.as_deref().and_then(groups_of) else {
                return level;
            };
            level.independent_units = m as f64;
            if m < 2 {
                return level;
            }
            let mut sums = vec![0.0; m];
            for (g, v) in g.iter().zip(&error) {
                sums[*g] += v - bias;
            }
            let (count, units) = (nr as f64, m as f64);
            let sum: f64 = sums.iter().map(|s| s * s).sum();
            let se = (units / (units - 1.0) * sum).sqrt() / count;
            level.bias_interval = around(bias, t_critical(options.confidence, m - 1) * se);
            // The normal-theory interval for one report needs one report
            // from every unit.
            if m == nr {
                let half =
                    t_critical(options.coverage, nr - 1) * level.sd * (1.0 + 1.0 / count).sqrt();
                level.future_interval = around(bias, half);
            }
            level
        })
        .collect();
    let count = labels.len();
    if valid_levels >= 3 && valid_levels == count {
        out.max_departure = levels.iter().map(|l| l.departure.abs()).fold(0.0, f64::max);
        if n > count && clusters.is_some_and(|(_, m)| m == n) {
            let between: f64 = levels
                .iter()
                .map(|l| l.reports as f64 * l.departure * l.departure)
                .sum();
            let (free, extra) = ((n - count) as f64, (count - 2) as f64);
            let within = pure / free;
            if within > 0.0 {
                let f = between / extra / within;
                out.lack_of_fit_f = f;
                out.lack_of_fit_p = beta_inc(free / (free + extra * f), free / 2.0, extra / 2.0);
            }
        }
    }
    if n > 0 {
        let overall = moments(&vec![0.0; n], &e, None, Parts::ERRORS);
        (out.bias, out.rmse) = (overall.bias, overall.rms);
    }
    (out, levels)
}

/// What the instrument signal says of one condition (`signalEvidence`).
#[derive(Clone, Debug)]
pub struct SignalEvidence {
    pub standards: usize,
    pub levels: usize,
    /// Of the signal on the reference.
    pub slope: f64,
    pub blanks: usize,
    pub blank_sd: f64,
    /// 3.3 blank SDs over the slope.
    pub detection_limit: f64,
    /// 10 blank SDs over the slope.
    pub quantitation_limit: f64,
    pub response: Vec<SignalLevel>,
}

/// One row of `SignalResponse`.
#[derive(Clone, Debug)]
pub struct SignalLevel {
    pub reference: f64,
    pub reports: usize,
    pub mean_signal: f64,
    pub signal_sd: f64,
    /// From the level before to this one.
    pub adjacent_slope: f64,
}

/// `signalEvidence`: the reference and signal of the reports with the role
/// validation or low-level, and the signal of the blanks with their
/// independent units (as in [`agreement_study`]). The SD of the blanks, and
/// with it both limits, needs two blanks, each its own unit.
pub fn signal_evidence(
    reference: &[f64],
    signal: &[f64],
    blanks: &[f64],
    units: Option<&[Option<&str>]>,
) -> SignalEvidence {
    let (x, y): (Vec<f64>, Vec<f64>) = reference
        .iter()
        .zip(signal)
        .filter(|(x, y)| x.is_finite() && y.is_finite())
        .unzip();
    let labels = distinct(&x);
    let mut slope = f64::NAN;
    if labels.len() >= 2 {
        let (x_mean, y_mean) = (mean(&x), mean(&y));
        let cross: f64 = x
            .iter()
            .zip(&y)
            .map(|(x, y)| (x - x_mean) * (y - y_mean))
            .sum();
        slope = cross / squares(&x);
    }
    let sd = |v: &[f64]| (squares(v) / (v.len() as f64 - 1.0)).sqrt();
    let rows: Vec<usize> = (0..blanks.len())
        .filter(|&i| blanks[i].is_finite())
        .collect();
    let blank: Vec<f64> = rows.iter().map(|&i| blanks[i]).collect();
    let own: Option<Vec<Option<&str>>> = units.map(|u| rows.iter().map(|&i| u[i]).collect());
    let mut noise = f64::NAN;
    if blank.len() >= 2 {
        if let Some((_, m)) = own.as_deref().and_then(groups_of) {
            if m == blank.len() {
                noise = sd(&blank);
            }
        }
    }
    let limit = |factor: f64| {
        if slope.is_finite() && slope != 0.0 && noise > 0.0 {
            factor * noise / slope.abs()
        } else {
            f64::NAN
        }
    };
    let mut response: Vec<SignalLevel> = Vec::with_capacity(labels.len());
    for &label in &labels {
        let here: Vec<f64> = x
            .iter()
            .zip(&y)
            .filter(|(x, _)| **x == label)
            .map(|(_, y)| *y)
            .collect();
        let mean_signal = mean(&here);
        let adjacent_slope = response.last().map_or(f64::NAN, |before| {
            (mean_signal - before.mean_signal) / (label - before.reference)
        });
        response.push(SignalLevel {
            reference: label,
            reports: here.len(),
            mean_signal,
            signal_sd: if here.len() > 1 { sd(&here) } else { f64::NAN },
            adjacent_slope,
        });
    }
    SignalEvidence {
        standards: x.len(),
        levels: labels.len(),
        slope,
        blanks: blank.len(),
        blank_sd: noise,
        detection_limit: limit(3.3),
        quantitation_limit: limit(10.0),
        response,
    }
}

/// `sqrt(2) erfinv(COVERAGE)`: the SDs on either side of the mean that hold
/// this share of a normal distribution, for the projected error.
pub fn coverage_factor(coverage: f64) -> f64 {
    std::f64::consts::SQRT_2 * crate::specfun::erf_inv(coverage)
}
