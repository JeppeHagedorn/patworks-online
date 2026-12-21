//! `patworks.monitoring.replayReferenceRun` (with its helper
//! `monitoring.internal.referenceScores`): replay what a reference-scan
//! calibration could have predicted at each scan of one run.
//!
//! Each scan becomes differential absorbance `-log10(X ./ reference)` on the
//! library channels; a fixed CLS library (unconstrained least squares, the
//! `Algorithm="ls"` projector `V S^-1 U'` of the library's economy SVD) turns
//! it into component scores; each analyte's prediction is `Slope * score +
//! Intercept`. Calibration assays refit slope and intercept (ordinary least
//! squares on the scores of their matched scans) from the first scan after
//! both their matched scan and their result's availability; evaluation assays
//! never do. With `PredictionWindow` > 1 a prediction after the first refit
//! is the end point of a straight line through the trailing raw predictions.
//!
//! Times are numbers on one clock (seconds from the first scan for
//! datetimes): the JavaScript side converts. Rows, channels and components
//! are 0-based here.

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::Mat;
use crate::sort::sort_indices_by;
use crate::svd::svd_econ;

fn invalid(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// `SpectralMethod`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpectralMethod {
    Direct,
    /// Centre, differentiate along the channel positions, re-centre (each
    /// row, library and scans alike). PATworks' LOESS smoothing for
    /// `SpectralWindow` > 1 is not ported (MATLAB's `smoothdata` "loess").
    CenteredGradient,
}

/// `referenceScores` options (the spectral part of `replayReferenceRun`).
#[derive(Clone, Debug, PartialEq)]
pub struct ScoreOptions {
    /// Input column of each library column (0-based); None = all columns.
    pub library_variables: Option<Vec<usize>>,
    pub scan_axis: Option<Vec<f64>>,
    pub library_axis: Option<Vec<f64>>,
    pub method: SpectralMethod,
    pub window: usize,
}

impl Default for ScoreOptions {
    fn default() -> Self {
        ScoreOptions {
            library_variables: None,
            scan_axis: None,
            library_axis: None,
            method: SpectralMethod::Direct,
            window: 1,
        }
    }
}

/// A scan's status after scoring.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScanStatus {
    Scored,
    InvalidIntensity,
    AwaitingReference,
    UnresolvedComponentScore,
}

impl ScanStatus {
    pub fn label(self) -> &'static str {
        match self {
            ScanStatus::Scored => "scored",
            ScanStatus::InvalidIntensity => "invalid intensity",
            ScanStatus::AwaitingReference => "awaiting reference",
            ScanStatus::UnresolvedComponentScore => "unresolved component score",
        }
    }
}

/// Component scores of every scan and the scan statuses.
#[derive(Clone, Debug)]
pub struct ReferenceScores {
    /// The library's input columns (0-based).
    pub variables: Vec<usize>,
    /// "channel indices only" or "verified coordinates".
    pub basis: &'static str,
    pub status: Vec<ScanStatus>,
    /// Per scan: the library channels (input columns, 0-based) with a
    /// non-finite or non-positive intensity.
    pub invalid_channels: Vec<Vec<usize>>,
    /// n x k scores, NaN where the scan is not scored.
    pub scores: Mat,
    /// The CLS projector, p_library x k.
    pub projection: Mat,
}

fn strictly_monotone(v: &[f64]) -> bool {
    v.windows(2).all(|w| w[1] > w[0]) || v.windows(2).all(|w| w[1] < w[0])
}

/// Each row centred, differentiated along `positions` (MATLAB's `gradient`:
/// one-sided at the ends, central differences with the true spacing inside)
/// and centred again. Needs at least two columns.
fn centered_gradient(d: &mut Mat, positions: &[f64]) {
    let p = d.cols;
    let mut g = vec![0.0; p];
    for i in 0..d.rows {
        let row = d.row_mut(i);
        center(row);
        g[0] = (row[1] - row[0]) / (positions[1] - positions[0]);
        g[p - 1] = (row[p - 1] - row[p - 2]) / (positions[p - 1] - positions[p - 2]);
        for j in 1..p - 1 {
            g[j] = (row[j + 1] - row[j - 1]) / (positions[j + 1] - positions[j - 1]);
        }
        row.copy_from_slice(&g);
        center(row);
    }
}

fn center(row: &mut [f64]) {
    let mean = row.iter().sum::<f64>() / row.len() as f64;
    for v in row.iter_mut() {
        *v -= mean;
    }
}

/// `referenceScores(X, scans, ref, S, opts)`: `x` n x p intensities, `reference`
/// the reference scan's row, `library` k x width in differential absorbance.
pub fn reference_scores(
    x: &Mat,
    reference: usize,
    library: &Mat,
    o: &ScoreOptions,
) -> Result<ReferenceScores> {
    let (n, p) = (x.rows, x.cols);
    let width = library.cols;
    if reference >= n {
        return Err(invalid(
            "patworks:monitoring:RunReference",
            "Unknown reference scan ID.",
        ));
    }
    let vars: Vec<usize> = match &o.library_variables {
        None => (0..p).collect(),
        Some(v) => {
            if v.is_empty() || v.iter().any(|&c| c >= p) {
                return Err(invalid(
                    "MATLAB:notLessEqual",
                    format!(
                        "LibraryVariables must be input columns from 0 to {}.",
                        p.saturating_sub(1)
                    ),
                ));
            }
            v.clone()
        }
    };
    if vars.len() != width || vars.windows(2).any(|w| w[1] <= w[0]) {
        return Err(invalid(
            "patworks:monitoring:RunGrid",
            "Map each library channel to an ordered, distinct input column.",
        ));
    }
    let mut basis = "channel indices only";
    match (&o.scan_axis, &o.library_axis) {
        (None, None) => {}
        (Some(axis), Some(lib)) => {
            if axis.len() != p || axis.iter().any(|v| !v.is_finite()) {
                return Err(invalid(
                    "MATLAB:incorrectNumel",
                    format!("ScanAxis must hold {p} finite coordinates, one per input column."),
                ));
            }
            if lib.len() != width || lib.iter().any(|v| !v.is_finite()) {
                return Err(invalid(
                    "MATLAB:incorrectNumel",
                    format!(
                        "LibraryAxis must hold {width} finite coordinates, one per library column."
                    ),
                ));
            }
            if !strictly_monotone(axis) || vars.iter().zip(lib).any(|(&c, &l)| axis[c] != l) {
                return Err(invalid(
                    "patworks:monitoring:RunGrid",
                    "Physical axis coordinates or orientation disagree. Align the library first.",
                ));
            }
            basis = "verified coordinates";
        }
        _ => {
            return Err(invalid(
                "patworks:monitoring:RunGrid",
                "Supply both physical axes or use channel indices.",
            ))
        }
    }
    if o.window == 0
        || o.window > p
        || (o.method == SpectralMethod::Direct && o.window != 1)
        || (o.method == SpectralMethod::CenteredGradient && width < 2)
    {
        return Err(invalid(
            "patworks:monitoring:RunPreprocessing",
            "Check the spectral method, smoothing window and library width.",
        ));
    }
    if o.window > 1 {
        return Err(invalid(
            "patworks:online:LoessSmoothing",
            "SpectralWindow above 1 (MATLAB's smoothdata LOESS) is not ported; use SpectralWindow 1.",
        ));
    }
    if !library.is_finite() {
        return Err(invalid(
            "MATLAB:svd:matrixWithNaNInf",
            "The library must be finite.",
        ));
    }
    let positions: Vec<f64> = vars.iter().map(|&c| c as f64).collect();
    let mut lib = library.clone();
    if o.method == SpectralMethod::CenteredGradient {
        centered_gradient(&mut lib, &positions);
    }
    let projection = cls_projection(&lib)?;
    let k = lib.rows;

    let bad = |v: f64| !v.is_finite() || v <= 0.0;
    let reference_row = x.row(reference);
    let unusable: Vec<usize> = vars
        .iter()
        .copied()
        .filter(|&c| bad(reference_row[c]))
        .collect();
    if !unusable.is_empty() {
        let shown: Vec<String> = unusable.iter().map(|c| c.to_string()).collect();
        return Err(invalid(
            "patworks:monitoring:RunReference",
            format!(
                "The reference scan has unusable intensity at channel(s) {} (0-based).",
                shown.join(" ")
            ),
        ));
    }
    let mut status = vec![ScanStatus::Scored; n];
    let mut invalid_channels = vec![Vec::new(); n];
    for i in 0..n {
        let row = x.row(i);
        invalid_channels[i] = vars.iter().copied().filter(|&c| bad(row[c])).collect();
        if !invalid_channels[i].is_empty() {
            status[i] = ScanStatus::InvalidIntensity;
        }
        if i < reference {
            status[i] = ScanStatus::AwaitingReference;
        }
    }
    let keep: Vec<usize> = (0..n)
        .filter(|&i| status[i] == ScanStatus::Scored)
        .collect();
    let mut z = Mat::zeros(keep.len(), width);
    for (r, &i) in keep.iter().enumerate() {
        let row = x.row(i);
        let out = z.row_mut(r);
        for (j, &c) in vars.iter().enumerate() {
            let change = -(row[c] / reference_row[c]).log10();
            // A positive ratio that over- or underflows: the finite log difference.
            out[j] = if change.is_finite() {
                change
            } else {
                reference_row[c].log10() - row[c].log10()
            };
        }
    }
    if o.method == SpectralMethod::CenteredGradient {
        centered_gradient(&mut z, &positions);
    }
    let mut scores = Mat::new(n, k, vec![f64::NAN; n * k])?;
    for (r, &i) in keep.iter().enumerate() {
        let zr = z.row(r);
        let mut s = vec![0.0; k];
        for (j, &v) in zr.iter().enumerate() {
            let pr = projection.row(j);
            for c in 0..k {
                s[c] += v * pr[c];
            }
        }
        if s.iter().all(|v| v.is_finite()) {
            scores.row_mut(i).copy_from_slice(&s);
        } else {
            status[i] = ScanStatus::UnresolvedComponentScore;
        }
    }
    Ok(ReferenceScores {
        variables: vars,
        basis,
        status,
        invalid_channels,
        scores,
        projection,
    })
}

/// CLS(Algorithm="ls") with fixed pure spectra `s` (k x p): the projector
/// `V(:,1:k) ./ sv' * U(:,1:k)'` (p x k), refused below full numerical row
/// rank (`sv > max(size(S)) * eps(max(sv))`).
fn cls_projection(s: &Mat) -> Result<Mat> {
    let (k, p) = (s.rows, s.cols);
    let d = svd_econ(s);
    let largest = d.s.first().copied().unwrap_or(0.0);
    let tolerance = k.max(p) as f64 * spacing(largest);
    let rank = d.s.iter().filter(|&&v| v > tolerance).count();
    if rank < k {
        return Err(invalid(
            "patworks:regression:RankDeficientSpectra",
            "Pure spectra must have independent component rows.",
        ));
    }
    // s = U diag(sv) V' with U k x k, V p x k.
    let mut out = Mat::zeros(p, k);
    for j in 0..p {
        for c in 0..k {
            let mut acc = 0.0;
            for m in 0..k {
                acc += d.v.get(j, m) / d.s[m] * d.u.get(c, m);
            }
            out.row_mut(j)[c] = acc;
        }
    }
    Ok(out)
}

/// The anchor of an assay: none (match by sample time), a scan row, or an
/// AnchorScanID that names no scan.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Anchor {
    None,
    Row(usize),
    Unknown,
}

/// One assay, its times on the scan clock (NaN availability: unknown).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Assay {
    pub analyte: usize,
    pub sample: f64,
    pub available: f64,
    pub value: f64,
    pub evaluation: bool,
    pub anchor: Anchor,
    /// Rank of its AssayID in code-point order (ties in the sort after
    /// FirstEligibleRow and SampleTime).
    pub id_rank: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AssayStatus {
    UnmatchedScan,
    UnusableMatchedScan,
    MissingResult,
    EvaluationOnly,
    UnknownAvailability,
    NoSubsequentScan,
    Eligible,
}

impl AssayStatus {
    pub fn label(self) -> &'static str {
        match self {
            AssayStatus::UnmatchedScan => "unmatched scan",
            AssayStatus::UnusableMatchedScan => "unusable matched scan",
            AssayStatus::MissingResult => "missing result",
            AssayStatus::EvaluationOnly => "evaluation only",
            AssayStatus::UnknownAvailability => "unknown availability",
            AssayStatus::NoSubsequentScan => "no subsequent scan",
            AssayStatus::Eligible => "eligible",
        }
    }
}

/// An assay's matched scan and the first scan its result may update.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AssayMatch {
    pub explicit: bool,
    pub matched_row: Option<usize>,
    pub first_eligible: Option<usize>,
    pub status: AssayStatus,
}

/// `matchAssays`: an assay matches its AnchorScanID, else the last scan at or
/// before SampleTime (within the scan clock's span); a calibration result
/// first counts at the first scan strictly after both the matched scan and
/// its availability.
pub fn match_assays(
    clock: &[f64],
    status: &[ScanStatus],
    assays: &[Assay],
) -> Result<Vec<AssayMatch>> {
    if assays.iter().any(|a| a.value.is_infinite()) {
        return Err(invalid(
            "patworks:monitoring:RunAssays",
            "An assay value must be finite or missing.",
        ));
    }
    if assays
        .iter()
        .any(|a| a.sample.is_infinite() || a.available.is_infinite())
    {
        return Err(invalid(
            "patworks:monitoring:RunClock",
            "Times must be finite or missing.",
        ));
    }
    if assays
        .iter()
        .any(|a| !a.sample.is_finite() || a.available < a.sample)
    {
        return Err(invalid(
            "patworks:monitoring:RunClock",
            "Sampling time is required and must precede or equal result availability.",
        ));
    }
    let n = clock.len();
    Ok(assays
        .iter()
        .map(|a| {
            let explicit = a.anchor != Anchor::None;
            let idx = match a.anchor {
                Anchor::Row(r) => Some(r),
                Anchor::Unknown => None,
                Anchor::None if a.sample >= clock[0] && a.sample <= clock[n - 1] => {
                    (0..n).rev().find(|&i| clock[i] <= a.sample)
                }
                Anchor::None => None,
            };
            let mut m = AssayMatch {
                explicit,
                matched_row: idx,
                first_eligible: None,
                status: AssayStatus::UnmatchedScan,
            };
            let Some(idx) = idx else { return m };
            m.status = if status[idx] != ScanStatus::Scored {
                AssayStatus::UnusableMatchedScan
            } else if a.value.is_nan() {
                AssayStatus::MissingResult
            } else if a.evaluation {
                AssayStatus::EvaluationOnly
            } else if a.available.is_nan() {
                AssayStatus::UnknownAvailability
            } else {
                let after = clock[idx].max(a.available);
                match (0..n).find(|&i| clock[i] > after) {
                    None => AssayStatus::NoSubsequentScan,
                    Some(first) => {
                        m.first_eligible = Some(first);
                        AssayStatus::Eligible
                    }
                }
            };
            m
        })
        .collect())
}

/// `endpointWeights(window)`: the weights that give the end point of a
/// least-squares line through `window` equally spaced points.
pub fn endpoint_weights(window: usize) -> Vec<f64> {
    if window == 1 {
        return vec![1.0];
    }
    let w = window as f64;
    let mean = (w + 1.0) / 2.0;
    let t: Vec<f64> = (1..=window).map(|i| i as f64 - mean).collect();
    let ss: f64 = t.iter().map(|v| v * v).sum();
    let last = t[window - 1];
    t.iter().map(|v| 1.0 / w + last * v / ss).collect()
}

/// One analyte's initial calibration (`Component` 0-based).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Initial {
    pub component: usize,
    pub slope: f64,
    pub intercept: f64,
}

/// A calibration version: from `first_row` on, with these assays (indices
/// into the assay list).
#[derive(Clone, Debug, PartialEq)]
pub struct Calibration {
    pub first_row: usize,
    pub slope: f64,
    pub intercept: f64,
    pub assays: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpdateStatus {
    TooFewAssays,
    IndistinguishableScores,
    Activated,
    Unresolved,
}

impl UpdateStatus {
    pub fn label(self) -> &'static str {
        match self {
            UpdateStatus::TooFewAssays => "too few assays",
            UpdateStatus::IndistinguishableScores => "indistinguishable anchor scores",
            UpdateStatus::Activated => "activated",
            UpdateStatus::Unresolved => "unresolved calibration",
        }
    }
}

/// An assay event: the scan row from which more assays are eligible.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Update {
    pub row: usize,
    pub eligible: usize,
    pub status: UpdateStatus,
    pub active_version: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PredictionStatus {
    Scan(ScanStatus),
    OutsideRange,
    SmoothedOutsideRange,
}

impl PredictionStatus {
    pub fn label(self) -> &'static str {
        match self {
            PredictionStatus::Scan(s) => s.label(),
            PredictionStatus::OutsideRange => "prediction outside numeric range",
            PredictionStatus::SmoothedOutsideRange => "smoothed prediction outside numeric range",
        }
    }
}

/// One analyte's replay: versions, assay events and one prediction per scan.
#[derive(Clone, Debug)]
pub struct AnalyteReplay {
    pub calibrations: Vec<Calibration>,
    pub updates: Vec<Update>,
    pub version: Vec<usize>,
    pub score: Vec<f64>,
    pub raw: Vec<f64>,
    pub prediction: Vec<f64>,
    pub window_start: Vec<usize>,
    pub status: Vec<PredictionStatus>,
}

/// `replayAnalyte` for analyte `analyte` (index into the initial table).
#[allow(clippy::too_many_arguments)]
pub fn replay_analyte(
    status: &[ScanStatus],
    score: &[f64],
    analyte: usize,
    initial: Initial,
    assays: &[Assay],
    matches: &[AssayMatch],
    min_assays: usize,
    weights: &[f64],
) -> AnalyteReplay {
    let n = status.len();
    let mut candidates: Vec<usize> = (0..assays.len())
        .filter(|&i| assays[i].analyte == analyte && matches[i].first_eligible.is_some())
        .collect();
    let first_of = |i: usize| matches[i].first_eligible.unwrap_or(usize::MAX);
    sort_indices_by(&mut candidates, &mut |a, b| {
        first_of(a)
            .cmp(&first_of(b))
            .then(assays[a].sample.total_cmp(&assays[b].sample))
            .then(assays[a].id_rank.total_cmp(&assays[b].id_rank))
    });
    let mut events: Vec<usize> = candidates.iter().map(|&i| first_of(i)).collect();
    events.dedup();
    let mut calibrations = vec![Calibration {
        first_row: 0,
        slope: initial.slope,
        intercept: initial.intercept,
        assays: Vec::new(),
    }];
    let mut updates = Vec::with_capacity(events.len());
    for &event in &events {
        let rows: Vec<usize> = candidates
            .iter()
            .copied()
            .filter(|&i| first_of(i) <= event)
            .collect();
        let x: Vec<f64> = rows
            .iter()
            .map(|&i| matches[i].matched_row.map_or(f64::NAN, |r| score[r]))
            .collect();
        let max = x.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let min = x.iter().copied().fold(f64::INFINITY, f64::min);
        let largest = x.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let status = if rows.len() < min_assays {
            UpdateStatus::TooFewAssays
        } else if max - min <= spacing(largest) {
            UpdateStatus::IndistinguishableScores
        } else {
            let y: Vec<f64> = rows.iter().map(|&i| assays[i].value).collect();
            let m = rows.len() as f64;
            let mx = x.iter().sum::<f64>() / m;
            let my = y.iter().sum::<f64>() / m;
            let centered: Vec<f64> = x.iter().map(|v| v - mx).collect();
            let scale = centered.iter().map(|v| v * v).sum::<f64>().sqrt();
            let projected: f64 = centered
                .iter()
                .zip(&y)
                .map(|(c, v)| (c / scale) * (v - my))
                .sum();
            let slope = projected / scale;
            let intercept = my - slope * mx;
            if scale.is_finite() && slope.is_finite() && intercept.is_finite() {
                calibrations.push(Calibration {
                    first_row: event,
                    slope,
                    intercept,
                    assays: rows.clone(),
                });
                UpdateStatus::Activated
            } else {
                UpdateStatus::Unresolved
            }
        };
        updates.push(Update {
            row: event,
            eligible: rows.len(),
            status,
            active_version: calibrations.len() - 1,
        });
    }
    let mut version = vec![0usize; n];
    let mut v = 0;
    for (i, slot) in version.iter_mut().enumerate() {
        while v + 1 < calibrations.len() && calibrations[v + 1].first_row <= i {
            v += 1;
        }
        *slot = v;
    }
    let mut out_status: Vec<PredictionStatus> =
        status.iter().map(|&s| PredictionStatus::Scan(s)).collect();
    let mut raw = vec![f64::NAN; n];
    for i in 0..n {
        let c = &calibrations[version[i]];
        let r = c.slope * score[i] + c.intercept;
        if r.is_finite() {
            raw[i] = r;
        } else if status[i] == ScanStatus::Scored {
            out_status[i] = PredictionStatus::OutsideRange;
        }
    }
    let mut prediction = raw.clone();
    let mut window_start: Vec<usize> = (0..n).collect();
    let w = weights.len();
    if w > 1 {
        for k in w - 1..n {
            if version[k] > 0 {
                let first = k + 1 - w;
                if raw[first..=k].iter().all(|v| v.is_finite()) {
                    window_start[k] = first;
                    prediction[k] = weights
                        .iter()
                        .zip(&raw[first..=k])
                        .map(|(a, b)| a * b)
                        .sum();
                }
            }
        }
    }
    for i in 0..n {
        if !prediction[i].is_finite() {
            if raw[i].is_finite() {
                out_status[i] = PredictionStatus::SmoothedOutsideRange;
            }
            prediction[i] = f64::NAN;
        }
    }
    AnalyteReplay {
        calibrations,
        updates,
        version,
        score: score.to_vec(),
        raw,
        prediction,
        window_start,
        status: out_status,
    }
}
