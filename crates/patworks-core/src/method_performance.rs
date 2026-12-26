//! Accuracy, precision and signal evidence of an analytical method: the
//! numerics of `patworks.validation.assessMethodPerformance`. Port of
//! `+validation/+internal/{agreementStudy,precisionStudy}.m` and of
//! `signalEvidence` in `+validation/assessMethodPerformance.m`.
//!
//! One call is one acquisition condition. The caller reads the study table,
//! averages scans to reports, chooses the rows by role, and judges the numbers
//! against the limits. A number that cannot be formed is NaN, as in PATworks.
//!
//! The pair contrasts, their nonnegative least squares and the normal draws are
//! those of [`crate::spectral_precision`], as PATworks' two estimators share
//! `contrastDesign.m`: one response here, many columns there.

use crate::agreement::{exponent, moments, pow2, Parts};
use crate::mt19937::Mt19937;
use crate::sort::sort_f64;
use crate::specfun::{beta_inc, f_quantile};
use crate::spectral_precision::{
    find_groups, lsqnonneg, matlab_quantile, nested_identity, normal, row_residual_norm, Design,
    ESTIMATED, SCOPES,
};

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

/// The factors of one study in PATworks' order
/// ([`crate::spectral_precision::FACTORS`]), each with one ID per row (`None`:
/// missing).
pub type Factors<'a> = [(&'a str, Vec<Option<&'a str>>)];

/// What the precision study takes from the options of
/// `assessMethodPerformance`.
#[derive(Clone, Copy, Debug)]
pub struct PrecisionOptions {
    pub scans_per_result: usize,
    /// Bootstrap draws; 0: no intervals. (The caller refuses 1.)
    pub num_simulations: usize,
    pub seed: u32,
    pub confidence: f64,
}

/// A source of variation: the scan, then the factors.
#[derive(Clone, Debug)]
pub struct Component {
    pub source: String,
    /// Its different IDs; for the scan, the rows.
    pub groups: usize,
    /// NaN where the layout cannot tell it from another.
    pub variance: f64,
    /// Its root, also where the square is too small to be written.
    pub sd: f64,
    /// Of the SD.
    pub interval: [f64; 2],
}

/// The precision of one reported result at one scope.
#[derive(Clone, Debug)]
pub struct ScopePrecision {
    pub scope: &'static str,
    pub sd: f64,
    pub interval: [f64; 2],
    /// Why the SD can be estimated, or what is missing for it.
    pub reason: &'static str,
}

#[derive(Clone, Debug)]
pub struct Precision {
    pub components: Vec<Component>,
    /// Scan, repeatability, intermediate, reproducibility.
    pub scopes: Vec<ScopePrecision>,
    /// Rows left out and factors that cannot be separated (PATworks puts the
    /// condition and a colon before each).
    pub notes: Vec<String>,
}

/// `precisionStudy(DATA, FACTORS, CONDITION, OPTIONS)`: one entry per scan in
/// `result` (NaN: missing), in `level`, the common material, and in every
/// factor. A row that lacks one of them is left out and counted in the notes.
///
/// The components are the nonnegative least-squares solution of the moment
/// equations of all pairs of one level, weighted with the number of pairs; as
/// in `precisionStudy.m` by `lsqnonneg` for every fit, so that a component on
/// the boundary is exactly 0 and gets no interval. Unlike there, the results
/// are first brought to a scale of about 1 (by a power of 2, so nothing is
/// rounded): `lsqnonneg` takes what is below a fixed tolerance for 0, and
/// would find no variance at all in results of micromoles written in mol/L.
/// The intervals are percentiles of a parametric bootstrap on the same layout;
/// their normal draws are other ones than MATLAB's for the same seed.
pub fn precision_study(
    result: &[f64],
    level: &[Option<&str>],
    factors: &Factors,
    options: &PrecisionOptions,
) -> Precision {
    let rows: Vec<usize> = (0..result.len())
        .filter(|&i| {
            result[i].is_finite()
                && level[i].is_some()
                && factors.iter().all(|(_, ids)| ids[i].is_some())
        })
        .collect();
    let mut notes = Vec::new();
    if rows.len() < result.len() {
        notes.push(format!(
            "{} validation rows omitted from precision (missing result, material level or factor ID).",
            result.len() - rows.len()
        ));
    }
    let (n, f) = (rows.len(), factors.len());
    let p = f + 1;
    let grouped = |labels: &[Option<&str>]| {
        let used: Vec<&str> = rows.iter().filter_map(|&i| labels[i]).collect();
        find_groups(&used)
    };
    let mut id = vec![vec![0; f]; n];
    let mut groups = vec![n];
    for (j, (_, ids)) in factors.iter().enumerate() {
        let (g, count) = grouped(ids);
        for (row, g) in id.iter_mut().zip(g) {
            row[j] = g;
        }
        groups.push(count);
    }
    let (level, count) = grouped(level);
    // The results in a unit in which the widest level spans 0.5 to 1.
    let mut ends = vec![[f64::INFINITY, f64::NEG_INFINITY]; count];
    for (&i, &g) in rows.iter().zip(&level) {
        ends[g] = [ends[g][0].min(result[i]), ends[g][1].max(result[i])];
    }
    let unit = exponent(ends.iter().map(|e| e[1] - e[0]).fold(0.0, f64::max));
    let y: Vec<f64> = rows.iter().map(|&i| pow2(result[i], -unit)).collect();
    let design = Design::new(&id, &level, f);
    let columns: Vec<Vec<f64>> = (0..p)
        .map(|j| design.weighted.iter().map(|r| r[j]).collect())
        .collect();
    let fit = |y: &[f64]| lsqnonneg(&columns, &design.moments(y));
    let estimate = fit(&y);

    let mut sources = vec!["Scan"];
    sources.extend(factors.iter().map(|(name, _)| *name));
    let varying: Vec<bool> = groups.iter().map(|g| *g > 1).collect();
    let varies = |names: &[&str]| (0..p).any(|j| varying[j] && names.contains(&sources[j]));
    let within = ["Day", "Analyst", "Instrument"];
    let has_preparation = sources.contains(&"Preparation");
    let (many_preparations, has_within, has_labs) =
        (varies(&["Preparation"]), varies(&within), varies(&["Lab"]));
    let supported = [
        has_preparation,
        many_preparations,
        many_preparations && has_within,
        many_preparations && has_labs,
    ];
    // Weights on the components: each by itself, then the four scopes.
    let mut targets: Vec<Vec<f64>> = (0..p)
        .map(|i| (0..p).map(|j| f64::from(u8::from(i == j))).collect())
        .collect();
    for scope in 0..SCOPES.len() {
        let weight = |j: usize| match sources[j] {
            "Scan" => 1.0 / options.scans_per_result as f64,
            "Preparation" => f64::from(u8::from(scope >= 1)),
            "Lab" => f64::from(u8::from(scope == 3)),
            _ => f64::from(u8::from(scope >= 2 && varying[j])),
        };
        targets.push((0..p).map(weight).collect());
    }
    // A combination can be estimated when it lies in the row space of the
    // design, even where its single components cannot be told apart.
    let projector = design.projector();
    let estimable: Vec<bool> = targets
        .iter()
        .enumerate()
        .map(|(r, w)| row_residual_norm(w, &projector) < 1e-8 && (r < p || supported[r - p]))
        .collect();
    let combined = |w: &[f64], v: &[f64]| w.iter().zip(v).map(|(w, v)| w * v).sum::<f64>();
    let values: Vec<f64> = targets
        .iter()
        .zip(&estimable)
        .map(|(w, ok)| {
            if *ok {
                combined(w, &estimate)
            } else {
                f64::NAN
            }
        })
        .collect();
    let aliased: Vec<&str> = (0..p)
        .filter(|&j| varying[j] && !estimable[j])
        .map(|j| sources[j])
        .collect();
    if !aliased.is_empty() {
        notes.push(format!(
            "{} cannot be separated. Repeat preparations/scans or cross the affected factors on common material.",
            aliased.join(", ")
        ));
    }

    let mut intervals = vec![NONE; targets.len()];
    if options.num_simulations > 0 && values.iter().any(|v| *v > 0.0) {
        // Normal scan errors and one normal effect per ID with the fitted
        // variances; the level means cancel in the contrasts.
        let mut stream = Mt19937::matlab(options.seed);
        let root: Vec<f64> = estimate.iter().map(|v| v.sqrt()).collect();
        let mut drawn = vec![Vec::new(); targets.len()];
        for _ in 0..options.num_simulations {
            let mut y: Vec<f64> = (0..n).map(|_| root[0] * normal(&mut stream)).collect();
            for j in 0..f {
                let effects: Vec<f64> = (0..groups[j + 1])
                    .map(|_| root[j + 1] * normal(&mut stream))
                    .collect();
                for (y, ids) in y.iter_mut().zip(&id) {
                    *y += effects[ids[j]];
                }
            }
            let v = fit(&y);
            for (list, w) in drawn.iter_mut().zip(&targets) {
                list.push(combined(w, &v));
            }
        }
        let tail = (1.0 - options.confidence) / 2.0;
        for (r, list) in drawn.iter_mut().enumerate() {
            if values[r] > 0.0 {
                sort_f64(list);
                intervals[r] =
                    [tail, 1.0 - tail].map(|q| pow2(matlab_quantile(list, q).sqrt(), unit));
            }
        }
    }
    let reason = |s: usize| {
        if s == 3 && !has_labs {
            "Measure common materials in multiple independently identified laboratories."
        } else if s == 2 && !has_within {
            "Vary day, analyst or instrument within a laboratory."
        } else if !has_preparation {
            "Supply Preparation IDs to separate rescans from fresh preparations."
        } else if !estimable[p + s] {
            "Required contrasts are confounded or lack independent replicates."
        } else {
            ESTIMATED
        }
    };
    Precision {
        components: (0..p)
            .map(|j| Component {
                source: sources[j].to_string(),
                groups: groups[j],
                variance: pow2(values[j], 2 * unit),
                sd: pow2(values[j].sqrt(), unit),
                interval: intervals[j],
            })
            .collect(),
        scopes: (0..SCOPES.len())
            .map(|s| ScopePrecision {
                scope: SCOPES[s],
                sd: pow2(values[p + s].sqrt(), unit),
                interval: intervals[p + s],
                reason: reason(s),
            })
            .collect(),
        notes,
    }
}

/// The sentence of `prepareStudy`'s warning `NestedIdentity`: the first ID of a
/// Preparation or a Day that occurs under more than one value of the factor
/// above it, so that different effects would be taken for one. A pair of
/// factors is judged on the rows that have both.
pub fn reused_identity(factors: &Factors) -> Option<String> {
    let of = |name: &str| factors.iter().find(|(n, _)| *n == name).map(|(_, ids)| ids);
    [
        ("Preparation", "Day"),
        ("Preparation", "Lab"),
        ("Day", "Lab"),
    ]
    .iter()
    .find_map(|(inner, outer)| {
        let both = of(inner)?.iter().zip(of(outer)?);
        let (a, b): (Vec<String>, Vec<String>) = both
            .filter_map(|(a, b)| Some((a.as_ref()?.to_string(), b.as_ref()?.to_string())))
            .unzip();
        nested_identity(&[inner.to_string(), outer.to_string()], &[a, b])
    })
}
