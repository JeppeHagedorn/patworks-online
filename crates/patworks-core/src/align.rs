//! Match samples (offline assays, grab samples) to the scans that represent
//! them, with a transport lag and a window. Port of
//! `patworks.monitoring.alignMeasurements`.
//!
//! A sample taken at `SampleTime` matches the sensor time
//! `CorrectedTime = SampleTime - Lag`; its window is
//! `[CorrectedTime - Window/2, CorrectedTime + Window/2)` (start included,
//! end excluded). Without exposures a scan belongs when its time is in the
//! window; with exposures `[start, end)`, when the exposure overlaps the
//! window by a positive length. Only scans of the sample's own run match.
//! Weights are `1/n` (`Mean`) or proportional to the overlap (`Overlap`);
//! excluded scans are audited but never used. With `causal`, each
//! calibration sample is usable by a prediction at time `t` only when
//! `UsableFrom < t`, `UsableFrom = max(AvailableTime, end of its last
//! contributing scan)`.
//!
//! Times here are on one internal axis (numbers in the time unit, or seconds
//! from an origin for clock times): the JavaScript layer converts units,
//! dates and identifiers (numbers as `%.17g`) before calling, and converts
//! the result back. Row and scan indices are 0-based.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::regression_statistics::strtrim;
use std::cmp::Ordering;

const CLOCK: &str = "patworks:monitoring:AlignClock";
const EXPOSURE: &str = "patworks:monitoring:AlignExposure";
const COLUMNS: &str = "patworks:monitoring:AlignColumns";
const ID: &str = "patworks:monitoring:AlignID";
const WINDOW: &str = "patworks:monitoring:AlignWindow";

/// The scans table: one entry per scan.
#[derive(Clone, Debug, Default)]
pub struct Scans {
    pub run: Vec<String>,
    pub id: Vec<String>,
    pub time: Vec<f64>,
    /// `ExposureStart` and `ExposureEnd` (both or neither).
    pub exposure: Option<(Vec<f64>, Vec<f64>)>,
    pub excluded: Option<Vec<bool>>,
    pub sequence: Option<Vec<f64>>,
}

/// The samples table: one entry per sample.
#[derive(Clone, Debug, Default)]
pub struct Samples {
    pub run: Vec<String>,
    pub id: Vec<String>,
    /// NaN for a missing sample time.
    pub time: Vec<f64>,
    /// `AvailableTime` (NaN = unknown), if the column exists.
    pub available: Option<Vec<f64>>,
    /// "calibration" or "evaluation" per sample, if the column exists.
    pub role: Option<Vec<String>>,
    /// A numeric `Value` column, if any (for `LatestValue`).
    pub value: Option<Vec<f64>>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Aggregation {
    /// Equal weights 1/n.
    Mean,
    /// Weights proportional to each exposure's overlap with the window.
    Overlap,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AlignOptions {
    /// Transport time from sensor to sampling point (internal units).
    pub lag: f64,
    /// Window width (internal units, positive).
    pub window: f64,
    pub aggregation: Aggregation,
    pub min_scans: usize,
    pub min_coverage: f64,
    pub causal: bool,
    /// With `causal`: run and time of each prediction to report (`None`:
    /// every scan, ordered by run and time).
    pub prediction_times: Option<(Vec<String>, Vec<f64>)>,
}

impl Default for AlignOptions {
    fn default() -> Self {
        AlignOptions {
            lag: 0.0,
            window: 1.0,
            aggregation: Aggregation::Mean,
            min_scans: 1,
            min_coverage: 0.0,
            causal: false,
            prediction_times: None,
        }
    }
}

/// One row of the audit: a sample and a candidate scan (`scan` None for a
/// sample without candidates; its weight and overlap are NaN).
#[derive(Clone, Debug, PartialEq)]
pub struct AuditRow {
    pub sample: usize,
    pub scan: Option<usize>,
    pub included: bool,
    pub weight: f64,
    /// Overlap with the window (NaN without exposures), internal units.
    pub overlap: f64,
    pub note: String,
}

/// One prediction time of the causal availability.
#[derive(Clone, Debug, PartialEq)]
pub struct Availability {
    pub run: String,
    /// The scan, when the prediction times are the scans.
    pub scan: Option<usize>,
    pub time: f64,
    /// Calibration samples usable by then, ordered by sample time then id.
    pub available: Vec<usize>,
    /// Taken but not usable yet (never unmatched or inadequate ones).
    pub pending: Vec<usize>,
    /// The last of `available`, and its `Value` (NaN without one).
    pub latest: Option<usize>,
    pub latest_value: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Alignment {
    pub corrected_time: Vec<f64>,
    pub window_start: Vec<f64>,
    pub window_end: Vec<f64>,
    pub num_scans: Vec<usize>,
    /// Covered fraction of the window (NaN without exposures).
    pub coverage: Vec<f64>,
    pub adequate: Vec<bool>,
    /// "matched", "inadequate support" or "unmatched".
    pub status: Vec<&'static str>,
    pub reason: Vec<String>,
    /// With `causal`: `UsableFrom` (NaN when not usable) and `UpdateStatus`.
    pub usable_from: Option<Vec<f64>>,
    pub update_status: Option<Vec<&'static str>>,
    pub audit: Vec<AuditRow>,
    /// Nonzero weights as (sample, scan, weight), by sample then scan time.
    pub weights: Vec<(usize, usize, f64)>,
    /// Weighted mean of the values per sample (NaN rows when unmatched).
    pub averaged: Option<Mat>,
    pub availability: Option<Vec<Availability>>,
}

fn error(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// Identifiers must be present and not blank (`splitLabelCodes`).
fn check_identifiers(values: &[String], name: &str) -> Result<()> {
    if values.iter().any(|v| strtrim(v).is_empty()) {
        return Err(error(
            ID,
            format!("{name} labels must not be missing or undefined."),
        ));
    }
    Ok(())
}

/// Indices `0..n` in a stable order by `less`: a bottom-up merge sort, one
/// small function for every ordering here (the standard sorts cost several
/// kilobytes of WebAssembly per closure).
fn stable_order(n: usize, less: &dyn Fn(usize, usize) -> bool) -> Vec<usize> {
    let mut a: Vec<usize> = (0..n).collect();
    let mut b = a.clone();
    let mut width = 1;
    while width < n {
        let mut start = 0;
        while start < n {
            let mid = (start + width).min(n);
            let end = (start + 2 * width).min(n);
            let (mut i, mut j, mut k) = (start, mid, start);
            while i < mid && j < end {
                if less(a[j], a[i]) {
                    b[k] = a[j];
                    j += 1;
                } else {
                    b[k] = a[i];
                    i += 1;
                }
                k += 1;
            }
            b[k..k + mid - i].copy_from_slice(&a[i..mid]);
            k += mid - i;
            b[k..k + end - j].copy_from_slice(&a[j..end]);
            start = end;
        }
        std::mem::swap(&mut a, &mut b);
        width *= 2;
    }
    a
}

/// `rows` reordered stably by `less`.
fn reorder(rows: &[usize], less: &dyn Fn(usize, usize) -> bool) -> Vec<usize> {
    stable_order(rows.len(), &|x, y| less(rows[x], rows[y]))
        .into_iter()
        .map(|k| rows[k])
        .collect()
}

fn require_unique(run: &[String], id: &[String], name: &str) -> Result<()> {
    let same = |x: usize, y: usize| run[x] == run[y] && id[x] == id[y];
    let order = stable_order(run.len(), &|x, y| {
        utf16_cmp(&run[x], &run[y]).then_with(|| utf16_cmp(&id[x], &id[y])) == Ordering::Less
    });
    if order.windows(2).any(|w| same(w[0], w[1])) {
        return Err(error(ID, format!("{name} must be unique within each run.")));
    }
    Ok(())
}

/// Length of the union of the intervals [lo, hi).
fn covered_length(intervals: Vec<(f64, f64)>) -> f64 {
    if intervals.is_empty() {
        return 0.0;
    }
    let intervals: Vec<(f64, f64)> =
        stable_order(intervals.len(), &|x, y| intervals[x].0 < intervals[y].0)
            .into_iter()
            .map(|k| intervals[k])
            .collect();
    let (mut first, mut last) = intervals[0];
    let mut total = 0.0;
    for &(lo, hi) in &intervals[1..] {
        if lo > last {
            total += last - first;
            first = lo;
            last = hi;
        } else {
            last = last.max(hi);
        }
    }
    total + (last - first)
}

/// MATLAB's order of strings (UTF-16 code units, as `sort` of a string array).
fn utf16_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Align `samples` to `scans`; `values` (one row per scan) gives `averaged`.
pub fn align_measurements(
    scans: &Scans,
    samples: &Samples,
    values: Option<&Mat>,
    options: &AlignOptions,
) -> Result<Alignment> {
    let n_scan = scans.time.len();
    let n_sample = samples.time.len();
    assert!(scans.run.len() == n_scan && scans.id.len() == n_scan);
    assert!(samples.run.len() == n_sample && samples.id.len() == n_sample);
    if n_scan == 0 {
        return Err(error(CLOCK, "Supply at least one scan."));
    }
    if !(options.min_coverage >= 0.0 && options.min_coverage <= 1.0) {
        return Err(error(
            "MATLAB:validators:mustBeLessThanOrEqual",
            "MinCoverage must be between 0 and 1.",
        ));
    }
    if options.min_scans < 1 {
        return Err(error(
            "MATLAB:validators:mustBePositive",
            "MinScans must be a positive whole number.",
        ));
    }
    let has_exposure = scans.exposure.is_some();
    if options.aggregation == Aggregation::Overlap && !has_exposure {
        return Err(error(
            EXPOSURE,
            "Aggregation=\"overlap\" needs ExposureStart and ExposureEnd columns in the scans.",
        ));
    }
    if options.min_coverage > 0.0 && !has_exposure {
        return Err(error(
            EXPOSURE,
            "MinCoverage above 0 needs ExposureStart and ExposureEnd columns in the scans.",
        ));
    }
    if options.causal && samples.available.is_none() {
        return Err(error(
            COLUMNS,
            "Causal=true needs an AvailableTime column in the samples.",
        ));
    }
    if options.prediction_times.is_some() && !options.causal {
        return Err(error(
            "patworks:monitoring:AlignCausal",
            "PredictionTimes needs Causal=true.",
        ));
    }
    if !options.lag.is_finite() {
        return Err(error(WINDOW, "Lag must be finite."));
    }
    if !(options.window.is_finite() && options.window > 0.0) {
        return Err(error(WINDOW, "The window must be positive and finite."));
    }
    let (lag, width) = (options.lag, options.window);

    // --- Scans: identities and time integrity.
    check_identifiers(&scans.run, "RunID")?;
    check_identifiers(&scans.id, "ScanID")?;
    require_unique(&scans.run, &scans.id, "ScanID")?;
    let scan_t = &scans.time;
    if scan_t.iter().any(|t| !t.is_finite()) {
        return Err(error(CLOCK, "Every ScanTime must be present and finite."));
    }
    let (start_t, end_t): (Vec<f64>, Vec<f64>) = match &scans.exposure {
        Some((start, end)) => {
            if start
                .iter()
                .zip(end)
                .any(|(s, e)| !s.is_finite() || !e.is_finite() || e <= s)
            {
                return Err(error(
                    EXPOSURE,
                    "Every exposure needs finite times with ExposureEnd after ExposureStart.",
                ));
            }
            (start.clone(), end.clone())
        }
        None => (scan_t.clone(), scan_t.clone()),
    };
    let excluded = scans
        .excluded
        .clone()
        .unwrap_or_else(|| vec![false; n_scan]);
    if let Some(sequence) = &scans.sequence {
        if sequence.iter().any(|s| !s.is_finite()) {
            return Err(error(ID, "Sequence must be a finite numeric column."));
        }
    }
    // Runs in sorted order, as MATLAB's unique.
    let mut runs: Vec<&str> = stable_order(n_scan, &|x, y| {
        utf16_cmp(&scans.run[x], &scans.run[y]) == Ordering::Less
    })
    .into_iter()
    .map(|k| scans.run[k].as_str())
    .collect();
    runs.dedup();
    let run_index = |name: &str| runs.binary_search_by(|r| utf16_cmp(r, name)).ok();
    let run_of_scan: Vec<usize> = scans.run.iter().map(|r| run_index(r).unwrap()).collect();
    let mut members: Vec<Vec<usize>> = vec![Vec::new(); runs.len()];
    for (i, r) in run_of_scan.iter().enumerate() {
        members[*r].push(i);
    }
    for (r, rows) in members.iter().enumerate() {
        let mut sorted: Vec<f64> = rows.iter().map(|&i| scan_t[i]).collect();
        crate::sort::sort_f64(&mut sorted);
        if sorted.windows(2).any(|w| w[1] - w[0] == 0.0) {
            return Err(error(
                "patworks:monitoring:AlignDuplicateTime",
                format!("Run {} has two scans with the same ScanTime.", runs[r]),
            ));
        }
        if let Some(sequence) = &scans.sequence {
            let order = reorder(rows, &|a, b| sequence[a] < sequence[b]);
            if order.windows(2).any(|w| sequence[w[0]] == sequence[w[1]]) {
                return Err(error(
                    ID,
                    format!("Sequence must be unique within run {}.", runs[r]),
                ));
            }
            if order.windows(2).any(|w| scan_t[w[1]] - scan_t[w[0]] <= 0.0) {
                return Err(error(
                    "patworks:monitoring:AlignReversedClock",
                    format!(
                        "In run {} ScanTime does not increase with Sequence (reversed clock).",
                        runs[r]
                    ),
                ));
            }
        }
    }
    let run_start: Vec<f64> = members
        .iter()
        .map(|rows| {
            rows.iter()
                .map(|&i| start_t[i])
                .fold(f64::INFINITY, f64::min)
        })
        .collect();
    let run_end: Vec<f64> = members
        .iter()
        .map(|rows| {
            rows.iter()
                .map(|&i| end_t[i])
                .fold(f64::NEG_INFINITY, f64::max)
        })
        .collect();
    if let Some(v) = values {
        if v.rows != n_scan {
            return Err(error(
                "patworks:monitoring:AlignValues",
                format!("Values must have one row per scan ({n_scan} rows)."),
            ));
        }
    }

    // --- Samples.
    check_identifiers(&samples.run, "RunID")?;
    check_identifiers(&samples.id, "SampleID")?;
    require_unique(&samples.run, &samples.id, "SampleID")?;
    let sample_t = &samples.time;
    if sample_t.iter().any(|t| t.is_infinite()) {
        return Err(error(CLOCK, "SampleTime must be finite or missing."));
    }
    let avail_t = samples
        .available
        .clone()
        .unwrap_or_else(|| vec![f64::NAN; n_sample]);
    if samples.available.is_some()
        && avail_t
            .iter()
            .zip(sample_t)
            .any(|(a, s)| a.is_infinite() || a < s)
    {
        return Err(error(
            CLOCK,
            "AvailableTime must be finite or missing, and not before SampleTime.",
        ));
    }
    let calibration_role: Vec<bool> = match &samples.role {
        None => vec![true; n_sample],
        Some(roles) => {
            if roles
                .iter()
                .any(|r| r != "calibration" && r != "evaluation")
            {
                return Err(error(
                    "patworks:monitoring:AlignRole",
                    "Role must be \"calibration\" or \"evaluation\" for every sample.",
                ));
            }
            roles.iter().map(|r| r == "calibration").collect()
        }
    };

    // --- Match each sample.
    let corrected: Vec<f64> = sample_t.iter().map(|t| t - lag).collect();
    let window_start: Vec<f64> = corrected.iter().map(|c| c - width / 2.0).collect();
    let window_end: Vec<f64> = corrected.iter().map(|c| c + width / 2.0).collect();
    let mut num_scans = vec![0usize; n_sample];
    let mut coverage = vec![f64::NAN; n_sample];
    let mut adequate = vec![false; n_sample];
    let mut status = vec![""; n_sample];
    let mut reason = vec![String::new(); n_sample];
    let mut last_end = vec![f64::NAN; n_sample];
    let mut audit = Vec::new();
    let mut weights = Vec::new();
    let mut averaged =
        values.map(|v| Mat::new(n_sample, v.cols, vec![f64::NAN; n_sample * v.cols]).unwrap());
    let empty_row = |i: usize, note: &str| AuditRow {
        sample: i,
        scan: None,
        included: false,
        weight: f64::NAN,
        overlap: f64::NAN,
        note: note.to_string(),
    };
    for i in 0..n_sample {
        let (a, b) = (window_start[i], window_end[i]);
        let run = run_index(&samples.run[i]);
        if sample_t[i].is_nan() {
            status[i] = "unmatched";
            reason[i] = "missing sample time".into();
            audit.push(empty_row(i, &reason[i]));
            continue;
        }
        let Some(run) = run else {
            status[i] = "unmatched";
            reason[i] = "run has no scans".into();
            audit.push(empty_row(i, &reason[i]));
            continue;
        };
        let candidates: Vec<(usize, f64)> = members[run]
            .iter()
            .filter_map(|&s| {
                if has_exposure {
                    let overlap = end_t[s].min(b) - start_t[s].max(a);
                    (overlap > 0.0).then_some((s, overlap))
                } else {
                    (scan_t[s] >= a && scan_t[s] < b).then_some((s, f64::NAN))
                }
            })
            .collect();
        let candidates: Vec<(usize, f64)> = stable_order(candidates.len(), &|x, y| {
            scan_t[candidates[x].0] < scan_t[candidates[y].0]
        })
        .into_iter()
        .map(|k| candidates[k])
        .collect();
        let used: Vec<(usize, f64)> = candidates
            .iter()
            .cloned()
            .filter(|(s, _)| !excluded[*s])
            .collect();
        let n = used.len();
        let total_overlap: f64 = used.iter().map(|(_, o)| o).sum();
        let weight_of = |overlap: f64| match options.aggregation {
            Aggregation::Overlap => overlap / total_overlap,
            Aggregation::Mean => 1.0 / n as f64,
        };
        if has_exposure {
            let pieces = used
                .iter()
                .map(|(s, _)| (start_t[*s].max(a), end_t[*s].min(b)))
                .collect();
            coverage[i] = covered_length(pieces) / width;
        }
        num_scans[i] = n;
        if candidates.is_empty() {
            audit.push(empty_row(i, ""));
        } else {
            for (s, overlap) in &candidates {
                let used = !excluded[*s];
                audit.push(AuditRow {
                    sample: i,
                    scan: Some(*s),
                    included: used,
                    weight: if used { weight_of(*overlap) } else { 0.0 },
                    overlap: *overlap,
                    note: if used { "contributes" } else { "excluded scan" }.into(),
                });
            }
        }
        if n == 0 {
            status[i] = "unmatched";
            reason[i] = if !candidates.is_empty() {
                "only excluded scans in window"
            } else if b <= run_start[run] {
                "window before the run's scans"
            } else if a > run_end[run] || (has_exposure && a >= run_end[run]) {
                "window after the run's scans"
            } else {
                "no scans in window (gap)"
            }
            .into();
            if candidates.is_empty() {
                audit.last_mut().unwrap().note = reason[i].clone();
            }
            continue;
        }
        let mut problems = Vec::new();
        if n < options.min_scans {
            problems.push("fewer scans than MinScans");
        }
        if has_exposure && coverage[i] < options.min_coverage {
            problems.push("coverage below MinCoverage");
        }
        if a < run_start[run] || b > run_end[run] {
            problems.push("window extends beyond the run's scans");
        }
        adequate[i] = problems.is_empty();
        if adequate[i] {
            status[i] = "matched";
        } else {
            status[i] = "inadequate support";
            reason[i] = problems.join("; ");
        }
        last_end[i] = used
            .iter()
            .map(|(s, _)| end_t[*s])
            .fold(f64::NEG_INFINITY, f64::max);
        for (s, overlap) in &used {
            weights.push((i, *s, weight_of(*overlap)));
        }
        if let (Some(v), Some(out)) = (values, averaged.as_mut()) {
            let row = out.row_mut(i);
            row.fill(0.0);
            for (s, overlap) in &used {
                let w = weight_of(*overlap);
                for (o, x) in row.iter_mut().zip(v.row(*s)) {
                    *o += w * x;
                }
            }
        }
    }

    // --- Causal availability.
    let (usable_from, update_status, availability) = if options.causal {
        let mut usable = vec![f64::NAN; n_sample];
        let mut update = vec![""; n_sample];
        for i in 0..n_sample {
            update[i] = if status[i] == "unmatched" {
                "unmatched"
            } else if !adequate[i] {
                "inadequate support"
            } else if !calibration_role[i] {
                "evaluation only"
            } else if avail_t[i].is_nan() {
                "unknown availability"
            } else {
                usable[i] = avail_t[i].max(last_end[i]);
                "usable"
            };
        }
        let predictions: Vec<(String, Option<usize>, f64)> = match &options.prediction_times {
            Some((run, time)) => {
                check_identifiers(run, "RunID")?;
                if time.iter().any(|t| !t.is_finite()) {
                    return Err(error(
                        CLOCK,
                        "Every prediction time must be present and finite.",
                    ));
                }
                run.iter()
                    .zip(time)
                    .map(|(r, t)| (r.clone(), None, *t))
                    .collect()
            }
            None => stable_order(n_scan, &|x, y| {
                utf16_cmp(&scans.run[x], &scans.run[y]).then(scan_t[x].total_cmp(&scan_t[y]))
                    == Ordering::Less
            })
            .into_iter()
            .map(|s| (scans.run[s].clone(), Some(s), scan_t[s]))
            .collect(),
        };
        let never: Vec<bool> = update
            .iter()
            .map(|u| *u == "unmatched" || *u == "inadequate support")
            .collect();
        let ordered = |rows: Vec<usize>| {
            reorder(&rows, &|x, y| {
                sample_t[x]
                    .total_cmp(&sample_t[y])
                    .then_with(|| utf16_cmp(&samples.id[x], &samples.id[y]))
                    == Ordering::Less
            })
        };
        let mut out = Vec::with_capacity(predictions.len());
        for (run, scan, t) in predictions {
            let in_run: Vec<usize> = (0..n_sample)
                .filter(|&i| calibration_role[i] && !sample_t[i].is_nan() && samples.run[i] == run)
                .collect();
            let available: Vec<usize> = in_run.iter().cloned().filter(|&i| usable[i] < t).collect();
            let pending: Vec<usize> = in_run
                .iter()
                .cloned()
                .filter(|&i| {
                    sample_t[i] <= t && (usable[i].is_nan() || usable[i] >= t) && !never[i]
                })
                .collect();
            let available = ordered(available);
            let latest = available.last().copied();
            let latest_value = match (latest, &samples.value) {
                (Some(k), Some(v)) => v[k],
                _ => f64::NAN,
            };
            out.push(Availability {
                run,
                scan,
                time: t,
                available,
                pending: ordered(pending),
                latest,
                latest_value,
            });
        }
        (Some(usable), Some(update), Some(out))
    } else {
        (None, None, None)
    };

    Ok(Alignment {
        corrected_time: corrected,
        window_start,
        window_end,
        num_scans,
        coverage,
        adequate,
        status,
        reason,
        usable_from,
        update_status,
        audit,
        weights,
        averaged,
        availability,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|s| s.to_string()).collect()
    }

    fn point_scans(run: &str, times: &[f64], prefix: &str) -> Scans {
        Scans {
            run: vec![run.to_string(); times.len()],
            id: times.iter().map(|t| format!("{prefix}{t}")).collect(),
            time: times.to_vec(),
            ..Default::default()
        }
    }

    fn sample_table(run: &[&str], id: &[&str], times: &[f64]) -> Samples {
        let run = if run.len() == 1 {
            vec![run[0]; id.len()]
        } else {
            run.to_vec()
        };
        Samples {
            run: strings(&run),
            id: strings(id),
            time: times.to_vec(),
            ..Default::default()
        }
    }

    #[test]
    fn impulse_with_known_lag_and_boundary_ties() {
        let times: Vec<f64> = (0..=200).map(f64::from).collect();
        let s = point_scans("r", &times, "s");
        let x = Mat::new(
            201,
            1,
            times
                .iter()
                .map(|t| f64::from(u8::from(*t == 65.0)))
                .collect(),
        )
        .unwrap();
        let a = sample_table(&["r"], &["at95", "at100", "at105"], &[95.0, 100.0, 105.0]);
        let o = AlignOptions {
            lag: 35.0,
            window: 10.0,
            ..Default::default()
        };
        let r = align_measurements(&s, &a, Some(&x), &o).unwrap();
        assert_eq!(r.corrected_time, vec![60.0, 65.0, 70.0]);
        assert_eq!(r.window_start, vec![55.0, 60.0, 65.0]);
        assert_eq!(r.num_scans, vec![10, 10, 10]);
        assert_eq!(r.status, vec!["matched"; 3]);
        let averaged = &r.averaged.unwrap().data;
        assert!(averaged[0].abs() <= 1e-15 && (averaged[1] - 0.1).abs() <= 1e-15);
        assert_eq!(r.audit.len(), 30);
    }

    #[test]
    fn reversed_clock_and_duplicated_timestamps_are_named_errors() {
        let dup = Scans {
            run: strings(&["r", "r", "r"]),
            id: strings(&["x", "y", "z"]),
            time: vec![0.0, 5.0, 5.0],
            ..Default::default()
        };
        let a = sample_table(&["r"], &["a"], &[3.0]);
        let o = AlignOptions {
            window: 2.0,
            ..Default::default()
        };
        assert_eq!(
            align_measurements(&dup, &a, None, &o).unwrap_err().id,
            "patworks:monitoring:AlignDuplicateTime"
        );
        let reversed = Scans {
            run: strings(&["r", "r", "r"]),
            id: strings(&["x", "y", "z"]),
            time: vec![0.0, 10.0, 5.0],
            sequence: Some(vec![1.0, 2.0, 3.0]),
            ..Default::default()
        };
        assert_eq!(
            align_measurements(&reversed, &a, None, &o).unwrap_err().id,
            "patworks:monitoring:AlignReversedClock"
        );
        let same_id = Scans {
            run: strings(&["r", "r"]),
            id: strings(&["x", "x"]),
            time: vec![0.0, 1.0],
            ..Default::default()
        };
        assert_eq!(
            align_measurements(&same_id, &a, None, &o).unwrap_err().id,
            ID
        );
    }
}
