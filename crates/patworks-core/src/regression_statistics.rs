//! Port of `patworks.metrics.regressionStatistics`: the validation table of
//! predictions against reference values, per response, cohort and batch,
//! with whole-batch bootstrap intervals, specimen means and repeatability.
//!
//! PATworks' conventions, kept here:
//! - bias and residuals are prediction minus reference;
//! - SEP is the standard deviation of the errors about their mean (n - 1);
//!   RMSE² = bias² + (n - 1)/n · SEP²;
//! - the slope and intercept are of predicted on observed
//!   (`yp = intercept + slope·y`), and Syx is the standard deviation about
//!   that line (n - 2);
//! - R² is 1 - SSE/SST about the mean of the reference. Unlike
//!   [`crate::metrics::evaluate`], a constant reference gives NaN R² (and NaN
//!   slope, intercept and Syx), not 1 or 0;
//! - RPD is the sample SD of the references over the RMSE of the same pairs
//!   (SD/RMSE); `reference_sd` is that SD (n - 1);
//! - the values come from [`crate::agreement`], formed about a local origin
//!   in a binary-rescaled frame per response, so they depend neither on the
//!   units nor on a large common offset;
//! - a pair with NaN in either value is skipped and counted in
//!   `missing_pairs`; SEP needs two pairs and Syx three;
//! - bootstrap intervals resample whole batches with replacement within each
//!   cohort, from MATLAB's `mt19937ar` stream ([`crate::mt19937`]), so the
//!   same seed gives the same intervals as PATworks; limits are NumPy-style
//!   linear percentiles of the finite replicate values.

use crate::agreement::{centred_deviations, moments, pooled_squares, Parts};
use crate::error::{Error, Result};
use crate::json::Value;
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::outliers::linear_percentile;

/// Most bootstrap values kept at once (replicates x responses x 9 metrics):
/// 2^24 doubles, 128 MiB. PATworks keeps every replicate too (to take
/// percentiles); a larger request is refused
/// (`patworks:metrics:BootstrapSize`) rather than exhausting the
/// WebAssembly memory, which a browser cannot give back.
pub const MAX_BOOTSTRAP_VALUES: usize = 1 << 24;

/// The metrics with intervals: the columns of [`METRIC_NAMES`].
pub const NUM_METRICS: usize = 9;

/// Column names of the metric tables, in PATworks' order. RPD is reference
/// SD / RMSE.
pub const METRIC_NAMES: [&str; NUM_METRICS] = [
    "RMSE",
    "MAE",
    "Bias",
    "SEP",
    "Syx",
    "R2",
    "Slope",
    "Intercept",
    "RPD",
];

/// The same names as JSON keys (camelCase, as the JavaScript API).
pub const METRIC_KEYS: [&str; NUM_METRICS] = [
    "rmse",
    "mae",
    "bias",
    "sep",
    "syx",
    "r2",
    "slope",
    "intercept",
    "rpd",
];

/// Options of `regressionStatistics`. Labels are one string per row (per
/// response for `response_names`); `None` (or an empty list) leaves the
/// option out.
#[derive(Clone, Debug, PartialEq)]
pub struct RegressionStatisticsOptions {
    pub cohorts: Option<Vec<String>>,
    pub batches: Option<Vec<String>>,
    pub specimen_ids: Option<Vec<String>>,
    pub scan_ids: Option<Vec<String>>,
    pub conditions: Option<Vec<String>>,
    pub response_names: Option<Vec<String>>,
    /// Whole-batch bootstrap replicates (0: no intervals; needs batches).
    pub num_bootstraps: usize,
    /// Interval level, in (0, 1).
    pub confidence: f64,
    /// Seed of the local `mt19937ar` stream.
    pub seed: u32,
}

impl Default for RegressionStatisticsOptions {
    fn default() -> Self {
        Self {
            cohorts: None,
            batches: None,
            specimen_ids: None,
            scan_ids: None,
            conditions: None,
            response_names: None,
            num_bootstraps: 0,
            confidence: 0.95,
            seed: 2300,
        }
    }
}

/// One row of `Summary`, `ByBatch` or `SpecimenSummary`.
#[derive(Clone, Debug, PartialEq)]
pub struct MetricRow {
    pub cohort: String,
    /// The batch (in `by_batch` only).
    pub batch: Option<String>,
    pub response: String,
    /// Pairs with both values present.
    pub n: usize,
    pub missing_pairs: usize,
    /// RMSE, MAE, Bias, SEP, Syx, R2, Slope, Intercept, RPD
    /// ([`METRIC_NAMES`]).
    pub values: [f64; NUM_METRICS],
    /// Sample SD of the references (n - 1).
    pub reference_sd: f64,
    /// Batches with at least one pair (in `summary`, with batches only).
    pub num_batches: Option<usize>,
}

/// One row of `Intervals`.
#[derive(Clone, Debug, PartialEq)]
pub struct IntervalRow {
    pub cohort: String,
    pub response: String,
    /// Index into [`METRIC_NAMES`].
    pub metric: usize,
    pub estimate: f64,
    pub lower: f64,
    pub upper: f64,
    pub valid_replicates: usize,
}

/// One row of `SpecimenMeans`.
#[derive(Clone, Debug, PartialEq)]
pub struct SpecimenMeanRow {
    pub cohort: String,
    pub specimen_id: String,
    pub response: String,
    /// Rows (scans) of the specimen in the cohort.
    pub scans: usize,
    /// Scans with both values present.
    pub valid_pairs: usize,
    pub observed: f64,
    pub mean_prediction: f64,
    pub residual: f64,
}

/// One row of `Repeatability`.
#[derive(Clone, Debug, PartialEq)]
pub struct RepeatabilityRow {
    pub cohort: String,
    pub condition: String,
    pub response: String,
    pub valid_scans: usize,
    pub replicated_sets: usize,
    pub degrees_of_freedom: usize,
    pub within_sum_squares: f64,
    pub pooled_sd: f64,
}

/// What `regressionStatistics` returns.
#[derive(Clone, Debug, PartialEq)]
pub struct RegressionStatistics {
    /// One row per cohort and response.
    pub summary: Vec<MetricRow>,
    /// One row per cohort, batch and response (with batches).
    pub by_batch: Vec<MetricRow>,
    /// Per cohort, metric and response (with bootstraps).
    pub intervals: Vec<IntervalRow>,
    /// Per response, cohort and specimen (with specimen ids).
    pub specimen_means: Vec<SpecimenMeanRow>,
    /// Statistics of the equally weighted specimen means.
    pub specimen_summary: Vec<MetricRow>,
    /// Pooled within-specimen SD per cohort, condition and response.
    pub repeatability: Vec<RepeatabilityRow>,
    pub observed: Mat,
    pub predicted: Mat,
    /// `predicted - observed`.
    pub residuals: Mat,
    pub response_names: Vec<String>,
    pub cohorts: Vec<String>,
    pub batches: Option<Vec<String>>,
    pub num_bootstraps: usize,
    pub confidence: f64,
    pub seed: u32,
}

fn labels_error(message: String) -> Error {
    Error::new("patworks:metrics:ValidationLabels", message)
}

/// `labels` of `regressionStatistics.m` for text labels.
fn labels(value: &Option<Vec<String>>, n: usize, name: &str) -> Result<Option<Vec<String>>> {
    let Some(value) = value.as_ref().filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if value.len() != n {
        return Err(labels_error(format!(
            "{name} requires one valid label per entry."
        )));
    }
    if value.iter().any(|v| strtrim(v).is_empty()) {
        return Err(labels_error(format!(
            "Use nonempty, distinguishable labels for {name}."
        )));
    }
    Ok(Some(value.clone()))
}

/// MATLAB `strtrim`: leading and trailing whitespace removed, except the
/// "significant" whitespace MATLAB keeps (U+0085, U+00A0, U+2007, U+202F).
pub fn strtrim(text: &str) -> &str {
    let space =
        |c: char| c.is_whitespace() && !matches!(c, '\u{85}' | '\u{a0}' | '\u{2007}' | '\u{202f}');
    text.trim_matches(space)
}

/// One text key for a tuple of labels (length-prefixed, so that distinct
/// tuples give distinct keys whatever the labels contain).
fn key(parts: &[&str]) -> String {
    parts.iter().map(|p| format!("{}:{p}", p.len())).collect()
}

/// FNV-1a hash of a key.
fn fnv(key: &str) -> u64 {
    key.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| {
        (h ^ b as u64).wrapping_mul(0x0100_0000_01b3)
    })
}

/// MATLAB `unique(..., 'stable')`: the first item of each distinct key, in
/// order of first appearance, and the group of every item. (An open-addressing
/// table: std's HashMap and sort add more code to the WebAssembly module.)
fn unique_stable(keys: &[String]) -> (Vec<usize>, Vec<usize>) {
    let size = (2 * keys.len()).next_power_of_two().max(2);
    let mut slots = vec![usize::MAX; size]; // group in each slot
    let mut first: Vec<usize> = Vec::new();
    let group = keys
        .iter()
        .enumerate()
        .map(|(i, key)| {
            let mut slot = fnv(key) as usize & (size - 1);
            loop {
                match slots[slot] {
                    usize::MAX => {
                        slots[slot] = first.len();
                        first.push(i);
                        return first.len() - 1;
                    }
                    g if keys[first[g]] == *key => return g,
                    _ => slot = (slot + 1) & (size - 1),
                }
            }
        })
        .collect();
    (first, group)
}

/// Members of each group, in row order.
fn members(groups: &[usize], count: usize) -> Vec<Vec<usize>> {
    let mut out = vec![Vec::new(); count];
    for (i, &g) in groups.iter().enumerate() {
        out[g].push(i);
    }
    out
}

/// Left-to-right sum.
fn sum(x: impl IntoIterator<Item = f64>) -> f64 {
    x.into_iter().fold(0.0, |s, v| s + v)
}

/// `measures` of `regressionStatistics.m` for one response.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Measures {
    /// The values of [`METRIC_NAMES`].
    pub values: [f64; NUM_METRICS],
    /// Complete pairs.
    pub count: usize,
    pub reference_sd: f64,
}

pub fn measures(y: &[f64], p: &[f64]) -> Measures {
    let missing = |(y, p): (&f64, &f64)| y.is_nan() || p.is_nan();
    let m = if y.iter().zip(p).any(missing) {
        let (y, p): (Vec<f64>, Vec<f64>) = y
            .iter()
            .zip(p)
            .filter(|&pair| !missing(pair))
            .map(|(y, p)| (*y, *p))
            .unzip();
        moments(&y, &p, None, Parts::ALL)
    } else {
        moments(y, p, None, Parts::ALL)
    };
    // Constant references have no identifiable regression slope or R²; the
    // SDs are NaN already where no degrees of freedom are left.
    let fitted = |v: f64| {
        if m.constant || m.count < 2 {
            f64::NAN
        } else {
            v
        }
    };
    let slope = fitted(m.slope);
    let syx = if slope.is_finite() {
        m.line_sd
    } else {
        f64::NAN
    };
    Measures {
        values: [
            m.rms,
            m.mae,
            m.bias,
            m.error_sd,
            syx,
            fitted(m.r2),
            slope,
            fitted(m.intercept),
            m.rpd,
        ],
        count: m.count,
        reference_sd: m.reference_sd,
    }
}

/// `measures` on the rows `rows` of every response.
fn measures_rows(y: &Mat, p: &Mat, rows: &[usize]) -> Vec<Measures> {
    (0..y.cols)
        .map(|j| {
            let yj: Vec<f64> = rows.iter().map(|&i| y.get(i, j)).collect();
            let pj: Vec<f64> = rows.iter().map(|&i| p.get(i, j)).collect();
            measures(&yj, &pj)
        })
        .collect()
}

fn metric_rows(
    cohort: &str,
    batch: Option<&str>,
    names: &[String],
    total: usize,
    measured: &[Measures],
) -> Vec<MetricRow> {
    names
        .iter()
        .zip(measured)
        .map(|(name, m)| MetricRow {
            cohort: cohort.to_string(),
            batch: batch.map(str::to_string),
            response: name.clone(),
            n: m.count,
            missing_pairs: total - m.count,
            values: m.values,
            reference_sd: m.reference_sd,
            num_batches: None,
        })
        .collect()
}

/// Port of `patworks.metrics.regressionStatistics(Y, YP, ...)`: `observed`
/// and `predicted` have samples in rows and responses in columns, finite or
/// NaN (a missing value).
pub fn regression_statistics(
    observed: &Mat,
    predicted: &Mat,
    options: &RegressionStatisticsOptions,
) -> Result<RegressionStatistics> {
    // The arguments block first.
    if options.confidence.is_nan() || options.confidence <= 0.0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeGreaterThan",
            "Confidence must be greater than 0.",
        ));
    }
    if options.confidence >= 1.0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeLessThan",
            "Confidence must be less than 1.",
        ));
    }
    if observed.data.is_empty()
        || observed.rows != predicted.rows
        || observed.cols != predicted.cols
        || observed
            .data
            .iter()
            .chain(&predicted.data)
            .any(|v| v.is_infinite())
    {
        return Err(Error::new(
            "patworks:metrics:ValidationMatrices",
            "Observed and predicted must be matching dense matrices containing finite values or NaNs.",
        ));
    }
    let (n, r) = (observed.rows, observed.cols);
    let cohorts = labels(&options.cohorts, n, "Cohorts")?.unwrap_or_else(|| vec!["all".into(); n]);
    let batches = labels(&options.batches, n, "Batches")?;
    let specimens = labels(&options.specimen_ids, n, "SpecimenIDs")?;
    if let Some(scans) = labels(&options.scan_ids, n, "ScanIDs")? {
        let keys: Vec<String> = (0..n).map(|i| key(&[&cohorts[i], &scans[i]])).collect();
        let (distinct, _) = unique_stable(&keys);
        if distinct.len() != n {
            return Err(Error::new(
                "patworks:metrics:DuplicateScans",
                "Each cohort must contain at most one prediction per physical ScanID.",
            ));
        }
    }
    let conditions = labels(&options.conditions, n, "Conditions")?;
    if conditions.is_some() && specimens.is_none() {
        return Err(Error::new(
            "patworks:metrics:ValidationSpecimens",
            "Conditions require SpecimenIDs.",
        ));
    }
    let names = labels(&options.response_names, r, "ResponseNames")?
        .unwrap_or_else(|| (1..=r).map(|k| format!("Response {k}")).collect());
    if unique_stable(&names).0.len() != r {
        return Err(labels_error("Response names must be distinct.".into()));
    }
    let boots = options.num_bootstraps;
    if boots == 1 || (boots > 0 && batches.is_none()) {
        return Err(Error::new(
            "patworks:metrics:ValidationBootstrap",
            "For intervals, supply one batch ID per observation and at least two bootstrap replicates.",
        ));
    }

    // Counted in u64: usize is 32 bits in WebAssembly.
    let kept = (boots as u64)
        .saturating_mul(r as u64)
        .saturating_mul(NUM_METRICS as u64);
    if boots > 0 && kept > MAX_BOOTSTRAP_VALUES as u64 {
        return Err(Error::new(
            "patworks:metrics:BootstrapSize",
            format!(
                "{boots} bootstrap replicates of {r} response(s) would keep {kept} values; at most {} fit (about {} replicates).",
                MAX_BOOTSTRAP_VALUES,
                MAX_BOOTSTRAP_VALUES / (NUM_METRICS * r)
            ),
        ));
    }
    let (firsts, cohort_of) = unique_stable(&cohorts);
    let cohort_rows = members(&cohort_of, firsts.len());
    let mut stream = Mt19937::matlab(options.seed);
    let mut summary = Vec::new();
    let mut by_batch = Vec::new();
    let mut intervals = Vec::new();
    for (g, rows) in cohort_rows.iter().enumerate() {
        let cohort = cohorts[firsts[g]].as_str();
        let point = measures_rows(observed, predicted, rows);
        let mut table = metric_rows(cohort, None, &names, rows.len(), &point);
        if let Some(batches) = &batches {
            let keys: Vec<String> = rows.iter().map(|&i| batches[i].clone()).collect();
            let (batch_first, batch_of) = unique_stable(&keys);
            // Rows of each batch, as positions in the whole data.
            let batch_rows: Vec<Vec<usize>> = members(&batch_of, batch_first.len())
                .into_iter()
                .map(|local| local.into_iter().map(|k| rows[k]).collect())
                .collect();
            let mut represented = vec![0usize; r];
            for (b, idx) in batch_rows.iter().enumerate() {
                let measured = measures_rows(observed, predicted, idx);
                for (j, m) in measured.iter().enumerate() {
                    represented[j] += usize::from(m.count > 0);
                }
                by_batch.extend(metric_rows(
                    cohort,
                    Some(&keys[batch_first[b]]),
                    &names,
                    idx.len(),
                    &measured,
                ));
            }
            for (row, count) in table.iter_mut().zip(&represented) {
                row.num_batches = Some(*count);
            }
            if boots > 0 {
                intervals.extend(cluster_intervals(
                    observed,
                    predicted,
                    &batch_rows,
                    &represented,
                    &point,
                    cohort,
                    &names,
                    &mut stream,
                    boots,
                    options.confidence,
                )?);
            }
        }
        summary.extend(table);
    }

    let mut residuals = predicted.clone();
    for (e, y) in residuals.data.iter_mut().zip(&observed.data) {
        *e -= y;
    }
    let mut out = RegressionStatistics {
        summary,
        by_batch,
        intervals,
        specimen_means: Vec::new(),
        specimen_summary: Vec::new(),
        repeatability: Vec::new(),
        observed: observed.clone(),
        predicted: predicted.clone(),
        residuals,
        response_names: names,
        cohorts,
        batches,
        num_bootstraps: boots,
        confidence: options.confidence,
        seed: options.seed,
    };
    if let Some(specimens) = &specimens {
        let conditions = conditions.unwrap_or_else(|| vec!["all".into(); n]);
        specimen_statistics(&mut out, specimens, &conditions)?;
    }
    Ok(out)
}

/// `clusterIntervals`: percentile intervals from resampling whole batches.
#[allow(clippy::too_many_arguments)]
fn cluster_intervals(
    y: &Mat,
    p: &Mat,
    batch_rows: &[Vec<usize>],
    represented: &[usize],
    point: &[Measures],
    cohort: &str,
    names: &[String],
    stream: &mut Mt19937,
    replicates: usize,
    confidence: f64,
) -> Result<Vec<IntervalRow>> {
    let r = names.len();
    let nb = batch_rows.len();
    // draws[(metric * r + response) * replicates + rep], one flat buffer
    // whose size the caller has bounded; allocated fallibly so that a
    // browser short of memory gets an error, not a trap.
    let mut draws: Vec<f64> = Vec::new();
    let sampled = nb >= 2 && represented.iter().any(|&c| c >= 2);
    if sampled {
        let size = NUM_METRICS * r * replicates;
        draws.try_reserve_exact(size).map_err(|_| {
            Error::new(
                "patworks:metrics:BootstrapSize",
                format!("Could not allocate {size} bootstrap values."),
            )
        })?;
        draws.resize(size, f64::NAN);
        for rep in 0..replicates {
            let indices: Vec<usize> = (0..nb)
                .map(|_| stream.randi(nb) - 1)
                .flat_map(|b| batch_rows[b].iter().copied())
                .collect();
            for (response, m) in measures_rows(y, p, &indices).iter().enumerate() {
                for (metric, v) in m.values.iter().enumerate() {
                    draws[(metric * r + response) * replicates + rep] = *v;
                }
            }
        }
    }
    let tail = (1.0 - confidence) / 2.0;
    let mut rows = Vec::with_capacity(NUM_METRICS * r);
    for metric in 0..NUM_METRICS {
        for response in 0..r {
            let estimate = point[response].values[metric];
            let (mut lower, mut upper, mut valid) = (f64::NAN, f64::NAN, 0);
            if represented[response] >= 2 && estimate.is_finite() {
                let start = (metric * r + response) * replicates;
                let samples: Vec<f64> = if sampled {
                    draws[start..start + replicates]
                        .iter()
                        .copied()
                        .filter(|v| v.is_finite())
                        .collect()
                } else {
                    Vec::new()
                };
                valid = samples.len();
                if valid >= 2 {
                    lower = linear_percentile(&samples, tail);
                    upper = linear_percentile(&samples, 1.0 - tail);
                }
            }
            rows.push(IntervalRow {
                cohort: cohort.to_string(),
                response: names[response].clone(),
                metric,
                estimate,
                lower,
                upper,
                valid_replicates: valid,
            });
        }
    }
    Ok(rows)
}

/// `specimenStatistics`: specimen means within cohort, their statistics,
/// and the pooled within-specimen standard deviation.
fn specimen_statistics(
    out: &mut RegressionStatistics,
    specimens: &[String],
    conditions: &[String],
) -> Result<()> {
    let (y, p) = (&out.observed, &out.predicted);
    let r = y.cols;
    let names = &out.response_names;
    let cohorts = &out.cohorts;
    let keys: Vec<String> = (0..y.rows)
        .map(|k| key(&[&cohorts[k], &specimens[k]]))
        .collect();
    let (firsts, group) = unique_stable(&keys);
    // (cohort, specimen) of each specimen unit
    let ids: Vec<(&String, &String)> = firsts
        .iter()
        .map(|&k| (&cohorts[k], &specimens[k]))
        .collect();
    let rows_of = members(&group, ids.len());
    let m = ids.len();
    let mut count = vec![vec![0usize; r]; m];
    let mut reference = vec![vec![f64::NAN; r]; m];
    let mut prediction = vec![vec![f64::NAN; r]; m];
    for (i, rows) in rows_of.iter().enumerate() {
        for j in 0..r {
            // specimenReference: every finite observed value must agree.
            let observed: Vec<f64> = rows
                .iter()
                .map(|&k| y.get(k, j))
                .filter(|v| !v.is_nan())
                .collect();
            let low = observed.iter().copied().fold(f64::INFINITY, f64::min);
            let high = observed.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            if !observed.is_empty() && low != high {
                return Err(Error::new(
                    "patworks:metrics:SpecimenReference",
                    format!(
                        "Observed values differ for specimen {}, response {}.",
                        ids[i].1, names[j]
                    ),
                ));
            }
            reference[i][j] = if observed.is_empty() { f64::NAN } else { low };
            let estimates: Vec<f64> = rows
                .iter()
                .filter(|&&k| !y.get(k, j).is_nan())
                .map(|&k| p.get(k, j))
                .filter(|v| !v.is_nan())
                .collect();
            count[i][j] = estimates.len();
            prediction[i][j] = sum(estimates.iter().copied()) / estimates.len() as f64;
        }
    }
    for j in 0..r {
        for i in 0..m {
            out.specimen_means.push(SpecimenMeanRow {
                cohort: ids[i].0.clone(),
                specimen_id: ids[i].1.clone(),
                response: names[j].clone(),
                scans: rows_of[i].len(),
                valid_pairs: count[i][j],
                observed: reference[i][j],
                mean_prediction: prediction[i][j],
                residual: prediction[i][j] - reference[i][j],
            });
        }
    }
    let keys: Vec<String> = ids.iter().map(|(c, _)| c.to_string()).collect();
    let (cohort_first, cohort_of) = unique_stable(&keys);
    for (c, selected) in members(&cohort_of, cohort_first.len()).iter().enumerate() {
        let measured: Vec<Measures> = (0..r)
            .map(|j| {
                let yj: Vec<f64> = selected.iter().map(|&i| reference[i][j]).collect();
                let pj: Vec<f64> = selected.iter().map(|&i| prediction[i][j]).collect();
                measures(&yj, &pj)
            })
            .collect();
        out.specimen_summary.extend(metric_rows(
            &keys[cohort_first[c]],
            None,
            names,
            selected.len(),
            &measured,
        ));
    }

    // Repeatability: replicate scans of one specimen under one condition
    // (and batch), pooled per cohort and condition.
    let batches = out.batches.as_ref();
    let keys: Vec<String> = (0..y.rows)
        .map(|k| {
            let batch = batches.map_or("", |b| b[k].as_str());
            key(&[&cohorts[k], &conditions[k], &specimens[k], batch])
        })
        .collect();
    // design[i]: the first row of cell i
    let (design, unit) = unique_stable(&keys);
    let scans = members(&unit, design.len());
    let mut n_scans = vec![vec![0usize; r]; design.len()];
    // Deviations of each scan from its cell's mean (NaN: not a valid scan).
    let mut deviations = vec![f64::NAN; y.rows * r];
    for (i, rows) in scans.iter().enumerate() {
        for j in 0..r {
            let valid: Vec<usize> = rows
                .iter()
                .copied()
                .filter(|&k| !y.get(k, j).is_nan() && !p.get(k, j).is_nan())
                .collect();
            n_scans[i][j] = valid.len();
            let estimates: Vec<f64> = valid.iter().map(|&k| p.get(k, j)).collect();
            for (&k, d) in valid.iter().zip(centred_deviations(&estimates)) {
                deviations[k * r + j] = d;
            }
        }
    }
    let keys: Vec<String> = design
        .iter()
        .map(|&k| key(&[&cohorts[k], &conditions[k]]))
        .collect();
    // strata[s]: the first row of stratum s (cohort and condition)
    let (strata_first, stratum) = unique_stable(&keys);
    let strata: Vec<usize> = strata_first.iter().map(|&i| design[i]).collect();
    for (s, selected) in members(&stratum, strata.len()).iter().enumerate() {
        for j in 0..r {
            let counts: Vec<usize> = selected.iter().map(|&i| n_scans[i][j]).collect();
            let df: usize = counts.iter().map(|c| c.saturating_sub(1)).sum();
            // Pooled after a binary rescale: the SD stays finite where the
            // sum of squares itself would not.
            let pooled: Vec<f64> = selected
                .iter()
                .flat_map(|&i| scans[i].iter().map(|&k| deviations[k * r + j]))
                .filter(|d| !d.is_nan())
                .collect();
            let (ss, sd) = pooled_squares(&pooled, df as f64);
            out.repeatability.push(RepeatabilityRow {
                cohort: cohorts[strata[s]].clone(),
                condition: conditions[strata[s]].clone(),
                response: names[j].clone(),
                valid_scans: counts.iter().sum(),
                replicated_sets: counts.iter().filter(|&&c| c > 1).count(),
                degrees_of_freedom: df,
                within_sum_squares: ss,
                pooled_sd: if df > 0 { sd } else { f64::NAN },
            });
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ JSON

fn text(s: &str) -> Value {
    Value::String(s.to_string())
}

fn number(v: f64) -> Value {
    Value::Number(v)
}

fn count(v: usize) -> Value {
    Value::Number(v as f64)
}

fn metric_row_json(row: &MetricRow) -> Value {
    let mut members = vec![("cohort".to_string(), text(&row.cohort))];
    if let Some(batch) = &row.batch {
        members.push(("batch".into(), text(batch)));
    }
    members.push(("response".into(), text(&row.response)));
    members.push(("n".into(), count(row.n)));
    members.push(("missingPairs".into(), count(row.missing_pairs)));
    for (key, value) in METRIC_KEYS.iter().zip(row.values) {
        members.push((key.to_string(), number(value)));
    }
    members.push(("referenceSD".into(), number(row.reference_sd)));
    if let Some(b) = row.num_batches {
        members.push(("numBatches".into(), count(b)));
    }
    Value::Object(members)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn strings(values: &[String]) -> Value {
    Value::Array(values.iter().map(|s| text(s)).collect())
}

impl RegressionStatistics {
    /// The tables as JSON (camelCase keys; NaN written as `null`). The
    /// matrices (observed, predicted, residuals) are left out.
    pub fn to_json(&self) -> Value {
        let table = |rows: &[MetricRow]| Value::Array(rows.iter().map(metric_row_json).collect());
        object(vec![
            ("summary", table(&self.summary)),
            ("byBatch", table(&self.by_batch)),
            (
                "intervals",
                Value::Array(
                    self.intervals
                        .iter()
                        .map(|row| {
                            object(vec![
                                ("cohort", text(&row.cohort)),
                                ("response", text(&row.response)),
                                ("metric", text(METRIC_KEYS[row.metric])),
                                ("estimate", number(row.estimate)),
                                ("lower", number(row.lower)),
                                ("upper", number(row.upper)),
                                ("validReplicates", count(row.valid_replicates)),
                            ])
                        })
                        .collect(),
                ),
            ),
            ("specimenSummary", table(&self.specimen_summary)),
            (
                "specimenMeans",
                Value::Array(
                    self.specimen_means
                        .iter()
                        .map(|row| {
                            object(vec![
                                ("cohort", text(&row.cohort)),
                                ("specimenId", text(&row.specimen_id)),
                                ("response", text(&row.response)),
                                ("scans", count(row.scans)),
                                ("validPairs", count(row.valid_pairs)),
                                ("observed", number(row.observed)),
                                ("meanPrediction", number(row.mean_prediction)),
                                ("residual", number(row.residual)),
                            ])
                        })
                        .collect(),
                ),
            ),
            (
                "repeatability",
                Value::Array(
                    self.repeatability
                        .iter()
                        .map(|row| {
                            object(vec![
                                ("cohort", text(&row.cohort)),
                                ("condition", text(&row.condition)),
                                ("response", text(&row.response)),
                                ("validScans", count(row.valid_scans)),
                                ("replicatedSets", count(row.replicated_sets)),
                                ("degreesOfFreedom", count(row.degrees_of_freedom)),
                                ("withinSumSquares", number(row.within_sum_squares)),
                                ("pooledSd", number(row.pooled_sd)),
                            ])
                        })
                        .collect(),
                ),
            ),
            ("responseNames", strings(&self.response_names)),
            ("cohorts", strings(&self.cohorts)),
            (
                "batches",
                self.batches.as_deref().map_or(Value::Null, strings),
            ),
            ("numBootstraps", count(self.num_bootstraps)),
            ("confidence", number(self.confidence)),
            ("seed", number(self.seed as f64)),
        ])
    }
}

impl RegressionStatisticsOptions {
    /// Options from JSON with the JavaScript API's names (`cohorts`,
    /// `batches`, `specimenIds`, `scanIds`, `conditions`, `responseNames`:
    /// lists of strings; `numBootstraps`, `confidence`, `seed`: numbers),
    /// matched without regard to case (so PATworks' `SpecimenIDs` works).
    pub fn from_json(value: &Value) -> Result<Self> {
        let invalid = |message: String| Error::new("patworks:metrics:InvalidOption", message);
        let Value::Object(members) = value else {
            return Err(invalid("Options must be an object.".into()));
        };
        let mut options = Self::default();
        for (key, value) in members {
            let list = |name: &str| -> Result<Option<Vec<String>>> {
                match value {
                    Value::Null => Ok(None),
                    Value::Array(items) => items
                        .iter()
                        .map(|item| {
                            item.as_str().map(str::to_string).ok_or_else(|| {
                                labels_error(format!("{name} requires one valid label per entry."))
                            })
                        })
                        .collect::<Result<Vec<_>>>()
                        .map(Some),
                    _ => Err(labels_error(format!(
                        "{name} requires one valid label per entry."
                    ))),
                }
            };
            let whole = |name: &str, max: f64| -> Result<f64> {
                let v = value
                    .as_f64()
                    .ok_or_else(|| invalid(format!("{name} must be a number.")))?;
                if !v.is_finite() || v.fract() != 0.0 {
                    return Err(Error::new(
                        "MATLAB:validators:mustBeInteger",
                        format!("{name} must be a whole number."),
                    ));
                }
                if v < 0.0 {
                    return Err(Error::new(
                        "MATLAB:validators:mustBeNonnegative",
                        format!("{name} must be nonnegative."),
                    ));
                }
                if v > max {
                    return Err(Error::new(
                        "MATLAB:validators:mustBeLessThanOrEqual",
                        format!("{name} must be at most {max}."),
                    ));
                }
                Ok(v)
            };
            match key.to_ascii_lowercase().as_str() {
                "cohorts" => options.cohorts = list("Cohorts")?,
                "batches" => options.batches = list("Batches")?,
                "specimenids" => options.specimen_ids = list("SpecimenIDs")?,
                "scanids" => options.scan_ids = list("ScanIDs")?,
                "conditions" => options.conditions = list("Conditions")?,
                "responsenames" => options.response_names = list("ResponseNames")?,
                "numbootstraps" => options.num_bootstraps = whole("NumBootstraps", 1e9)? as usize,
                "seed" => options.seed = whole("Seed", 4294967295.0)? as u32,
                "confidence" => {
                    options.confidence = value
                        .as_f64()
                        .ok_or_else(|| invalid("Confidence must be a number.".into()))?
                }
                other => {
                    return Err(invalid(format!(
                        "\"{other}\" is not an option of regressionStatistics."
                    )))
                }
            }
        }
        Ok(options)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mat(rows: usize, cols: usize, data: &[f64]) -> Mat {
        Mat::new(rows, cols, data.to_vec()).unwrap()
    }

    fn strings(values: &[&str]) -> Option<Vec<String>> {
        Some(values.iter().map(|s| s.to_string()).collect())
    }

    #[test]
    fn rmse_bias_sep_identity_and_known_line() {
        // RegressionStatisticsTest.knownOffsetAndSlopeForTwoResponses
        let y: Vec<f64> = (1..=4).flat_map(|i| [i as f64, i as f64 + 1.0]).collect();
        let p: Vec<f64> = y
            .chunks(2)
            .flat_map(|r| [r[0] + 2.0, 3.0 * r[1] - 4.0])
            .collect();
        let options = RegressionStatisticsOptions {
            response_names: strings(&["mass", "strength"]),
            ..Default::default()
        };
        let s = regression_statistics(&mat(4, 2, &y), &mat(4, 2, &p), &options).unwrap();
        let t = &s.summary;
        assert_eq!(t[1].response, "strength");
        for row in t {
            let [rmse, _, bias, sep, ..] = row.values;
            let n = row.n as f64;
            assert!((rmse * rmse - (bias * bias + (n - 1.0) / n * sep * sep)).abs() < 1e-12);
        }
        assert_eq!(t[0].values[3], 0.0);
        assert!((t[1].values[6] - 3.0).abs() < 1e-12 && (t[1].values[7] + 4.0).abs() < 1e-12);
        assert!((t[0].values[5] - (1.0 - 16.0 / 5.0)).abs() < 1e-12);
        assert!(s.intervals.is_empty());
    }

    #[test]
    fn strtrim_keeps_significant_whitespace() {
        assert_eq!(strtrim(" \t a \n"), "a");
        for kept in ["\u{a0}", "\u{85}", "\u{2007}", "\u{202f}"] {
            assert_eq!(strtrim(kept), kept);
        }
        // A no-break space is a label for PATworks, not a blank one.
        let y = mat(4, 1, &[1.0, 2.0, 3.0, 4.0]);
        let options = RegressionStatisticsOptions {
            cohorts: strings(&["\u{a0}", "\u{a0}", "a", "a"]),
            ..Default::default()
        };
        let s = regression_statistics(&y, &y, &options).unwrap();
        assert_eq!(s.summary[0].cohort, "\u{a0}");
    }

    #[test]
    fn bootstrap_size_is_bounded() {
        let y = mat(4, 1, &[1.0, 2.0, 3.0, 4.0]);
        let p = mat(4, 1, &[1.5, 1.8, 3.3, 4.6]);
        let boot = |num_bootstraps| RegressionStatisticsOptions {
            batches: strings(&["a", "a", "b", "b"]),
            num_bootstraps,
            ..Default::default()
        };
        let e = regression_statistics(&y, &p, &boot(1_000_000_000)).unwrap_err();
        assert_eq!(e.id, "patworks:metrics:BootstrapSize");
        assert!(
            e.message.contains("would keep 9000000000 values"),
            "{}",
            e.message
        );
        let largest = MAX_BOOTSTRAP_VALUES / NUM_METRICS;
        assert!(regression_statistics(&y, &p, &boot(largest + 1)).is_err());
        let s = regression_statistics(&y, &p, &boot(2000)).unwrap();
        assert_eq!(s.intervals.len(), 9);
    }

    #[test]
    fn errors_carry_patworks_ids() {
        let y = mat(4, 1, &[1.0, 2.0, 3.0, 4.0]);
        let run =
            |o: RegressionStatisticsOptions| regression_statistics(&y, &y, &o).unwrap_err().id;
        let boot = RegressionStatisticsOptions {
            num_bootstraps: 5,
            ..Default::default()
        };
        assert_eq!(run(boot), "patworks:metrics:ValidationBootstrap");
        let short = RegressionStatisticsOptions {
            batches: strings(&["A", "B"]),
            ..Default::default()
        };
        assert_eq!(run(short), "patworks:metrics:ValidationLabels");
        let blank = RegressionStatisticsOptions {
            cohorts: strings(&["a", " ", "a", "a"]),
            ..Default::default()
        };
        assert_eq!(run(blank), "patworks:metrics:ValidationLabels");
        let inf = mat(4, 1, &[1.0, f64::INFINITY, 3.0, 4.0]);
        let e = regression_statistics(&inf, &y, &Default::default()).unwrap_err();
        assert_eq!(e.id, "patworks:metrics:ValidationMatrices");
        let conf = RegressionStatisticsOptions {
            confidence: 1.0,
            ..Default::default()
        };
        assert_eq!(run(conf), "MATLAB:validators:mustBeLessThan");
    }
}
