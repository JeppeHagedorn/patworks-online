//! Repair of cosmic-ray spikes by comparing repeat scans of one material:
//! PATworks `+preprocessing/removeCosmicRays.m`, one group of scans at a time.
//!
//! - A pair: a robust line between the two scans, a noise model at the lower
//!   of the two levels, and the other scan (through the line) in place of a
//!   narrow positive excursion.
//! - Three or more: every scan against the median of the others.
//! - `ubs`: the upper-bound-spectrum rule of Zhang, Jallad and Ben-Amotz
//!   (2001) as PATworks keeps it, its one scale found exactly.
//!
//! One deliberate difference from PATworks: when the line has an offset.
//! PATworks drops it when the normal equations of the counts as they stand
//! are badly conditioned, which depends on the unit: high counts alone lose
//! an offset that is needed, and at low counts an offset is fitted to spectra
//! without structure, where it cannot be told from the scale. Here the scans
//! decide: an offset is fitted when they share at least half of their
//! weighted variance (`SHARED`), else the line goes through zero. The joined
//! line of a pair is also moved onto the centre of the scans where PATworks'
//! formula misses it by more than a tenth of the noise (`OFF_CENTRE`).
//! Elsewhere the numbers are PATworks'.
//!
//! Rows and channels are 0-based, and scans are numbered inside the group in
//! the order the caller gives them (the first of a pair is A).

use crate::error::{Error, Result};
use crate::sort::{sort_by_f64_keys, sort_f64};

/// 1 / Phi^-1(0.75): a median absolute deviation as a standard deviation.
const MAD_TO_SD: f64 = 1.482602218505602;

/// The squared weighted correlation of two scans from which an offset is
/// fitted beside the scale. It is the product of the slopes of A on B and of
/// B on A: 1 for a line, 0 for noise, whatever the unit of the counts.
const SHARED: f64 = 0.5;

/// How far, in standard deviations of the difference, the joined line of a
/// pair may pass from the centre of the scans.
const OFF_CENTRE: f64 = 0.1;

/// The most events listed for a scan that does not follow its group.
const LISTED: usize = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Pair,
    Replicates,
    Ubs,
}

impl Method {
    pub fn name(self) -> &'static str {
        match self {
            Method::Pair => "pair",
            Method::Replicates => "replicates",
            Method::Ubs => "ubs",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Options {
    pub method: Method,
    pub threshold: f64,
    pub gain: f64,
    pub read_variance: f64,
    pub width: usize,
    pub max_event_width: usize,
    pub max_noise_ratio: f64,
    pub max_flag_fraction: f64,
    pub offset: bool,
    pub saturation_level: f64,
}

impl Options {
    /// PATworks' defaults, for one method.
    pub fn new(method: Method) -> Self {
        Self {
            method,
            threshold: 5.0,
            gain: 1.0,
            read_variance: 0.0,
            width: 1,
            max_event_width: 5,
            max_noise_ratio: 3.0,
            max_flag_fraction: 0.05,
            offset: true,
            saturation_level: f64::INFINITY,
        }
    }

    /// Variance of one scan at `level` counts: shot noise and read noise, at
    /// least that of one electron.
    fn variance(&self, level: f64) -> f64 {
        (self.gain * level.max(0.0) + self.read_variance).max(self.gain * self.gain)
    }
}

/// What was found about one scan. NaN where the scans were not compared.
#[derive(Clone, Debug, PartialEq)]
pub struct Scan {
    pub scale: f64,
    pub offset: f64,
    /// Whether the offset took part in the line (false when it was not asked
    /// for, and when the scans share too little to tell it from the scale).
    pub offset_fitted: bool,
    pub noise_ratio: f64,
    /// The scan does not follow its group: nothing in it is repaired.
    pub mismatch: bool,
}

/// One run of channels above its limit; `reason` is empty when it is repaired.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub scan: usize,
    pub first: usize,
    pub last: usize,
    pub peak: usize,
    /// NaN for `ubs`, which has no score.
    pub peak_score: f64,
    pub repair_first: usize,
    pub repair_last: usize,
    pub reason: &'static str,
    /// The scans whose values are used, in the order of the group.
    pub donors: Vec<usize>,
}

/// One repaired channel.
#[derive(Clone, Debug, PartialEq)]
pub struct Change {
    pub scan: usize,
    pub column: usize,
    pub replacement: f64,
    /// The first scan that gave the value, and how many did.
    pub donor: usize,
    pub donor_count: usize,
}

/// Every channel of one scan.
#[derive(Clone, Debug, PartialEq)]
pub struct Detail {
    pub limit: Vec<f64>,
    pub score: Vec<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct GroupRepair {
    /// `TooFewChannels` or `ScaleNotPositive` when the scans could not be
    /// compared at all, else empty.
    pub reason: &'static str,
    pub scans: Vec<Scan>,
    pub events: Vec<Event>,
    /// By scan, then channel.
    pub changes: Vec<Change>,
    pub detail: Option<Detail>,
}

impl GroupRepair {
    /// The events worth listing. With too low a noise every bump of a scan is
    /// an event, thousands in a long spectrum, and none is repaired: of a scan
    /// that does not follow its group the ten highest, in channel order. Of
    /// the scan `all`, every event.
    pub fn listed(&self, all: Option<usize>) -> Vec<&Event> {
        let mut kept: Vec<&Event> = Vec::new();
        let mut start = 0;
        for event in &self.events {
            if kept.last().is_some_and(|last| last.scan != event.scan) {
                start = kept.len();
            }
            kept.push(event);
            let cut = self.scans[event.scan].mismatch && all != Some(event.scan);
            if cut && kept.len() - start > LISTED {
                let mut lowest = start;
                for k in start..kept.len() {
                    if kept[k].peak_score <= kept[lowest].peak_score {
                        lowest = k;
                    }
                }
                kept.remove(lowest);
            }
        }
        kept
    }

    /// The channels of one scan in events that are left for review.
    pub fn reviewed(&self, scan: usize) -> usize {
        self.events
            .iter()
            .filter(|e| e.scan == scan && !e.reason.is_empty())
            .map(|e| e.last - e.first + 1)
            .sum()
    }
}

/// Compare the `m` scans of one group (`x` row-major, `m` x `p`) and propose
/// the repairs. `x` is not changed. `detail` asks for the limits and scores
/// of one scan.
pub fn repair_group(
    x: &[f64],
    m: usize,
    p: usize,
    options: &Options,
    detail: Option<usize>,
) -> Result<GroupRepair> {
    if x.len() != m * p || detail.is_some_and(|scan| scan >= m) {
        return Err(Error::new(
            "patworks:preprocessing:CosmicRayInput",
            "the scans must be a matrix with one row per scan",
        ));
    }
    if p < 3 {
        return Err(Error::new(
            "patworks:preprocessing:CosmicRayChannels",
            format!("At least 3 channels are needed; there are {p}."),
        ));
    }
    if x.iter().any(|v| !v.is_finite()) {
        return Err(Error::new(
            "patworks:preprocessing:CosmicRayNonFinite",
            "The spectra have missing or infinite values.",
        ));
    }
    let fits = match options.method {
        Method::Replicates => m >= 3,
        Method::Pair | Method::Ubs => m == 2,
    };
    if !fits {
        return Err(Error::new(
            "patworks:preprocessing:CosmicRayGroupSize",
            format!("method \"{}\" cannot take {m} scans", options.method.name()),
        ));
    }
    let group = Group {
        x,
        m,
        p,
        options,
        detail,
    };
    match options.method {
        Method::Pair => Ok(group.pair()),
        Method::Replicates => Ok(group.replicates()),
        Method::Ubs => group.ubs(),
    }
}

struct Group<'a> {
    x: &'a [f64],
    m: usize,
    p: usize,
    options: &'a Options,
    detail: Option<usize>,
}

/// y = scale x + offset.
#[derive(Clone, Copy, Debug)]
struct Line {
    scale: f64,
    offset: f64,
    offset_fitted: bool,
    /// The weighted means of x and y.
    centre: (f64, f64),
}

/// A run over half the threshold with a channel over the threshold.
struct Run {
    first: usize,
    last: usize,
    peak: usize,
    score: f64,
}

/// The scores of one scan read: its runs, the channels near them, and
/// whether it follows its group.
struct Reading {
    runs: Vec<Run>,
    near: Vec<bool>,
    noise_ratio: f64,
    mismatch: bool,
}

impl Group<'_> {
    fn row(&self, scan: usize) -> &[f64] {
        &self.x[scan * self.p..(scan + 1) * self.p]
    }

    fn saturated(&self, scan: usize, column: usize) -> bool {
        self.x[scan * self.p + column] >= self.options.saturation_level
    }

    /// The channels no scan of the group saturates.
    fn usable(&self) -> Vec<usize> {
        (0..self.p)
            .filter(|&j| (0..self.m).all(|i| !self.saturated(i, j)))
            .collect()
    }

    fn uncompared(&self, reason: &'static str) -> GroupRepair {
        let scan = Scan {
            scale: f64::NAN,
            offset: f64::NAN,
            offset_fitted: false,
            noise_ratio: f64::NAN,
            mismatch: false,
        };
        GroupRepair {
            reason,
            scans: vec![scan; self.m],
            events: Vec::new(),
            changes: Vec::new(),
            detail: self.detail.map(|_| Detail {
                limit: vec![f64::NAN; self.p],
                score: vec![f64::NAN; self.p],
            }),
        }
    }

    /// The channels a repair of this run would touch.
    fn span(&self, run: &Run) -> (usize, usize) {
        let width = self.options.width;
        (
            run.first.saturating_sub(width),
            run.last.saturating_add(width).min(self.p - 1),
        )
    }

    fn read(&self, z: &[f64], usable: &[usize]) -> Reading {
        let o = self.options;
        let mut seen: Vec<f64> = usable.iter().map(|&j| z[j]).collect();
        let high = seen.iter().filter(|v| v.abs() > o.threshold).count();
        let centre = median(&mut seen);
        seen.iter_mut().for_each(|v| *v = (*v - centre).abs());
        let noise_ratio = MAD_TO_SD * median(&mut seen);
        let mut runs = Vec::new();
        let mut near = vec![false; self.p];
        for (first, last) in runs_of(self.p, |j| z[j] > o.threshold / 2.0) {
            let mut peak = first;
            for j in first..=last {
                if z[j] > z[peak] {
                    peak = j;
                }
            }
            if z[peak] > o.threshold {
                let run = Run {
                    first,
                    last,
                    peak,
                    score: z[peak],
                };
                let (lo, hi) = self.span(&run);
                near[lo..=hi].fill(true);
                runs.push(run);
            }
        }
        Reading {
            runs,
            near,
            noise_ratio,
            mismatch: noise_ratio > o.max_noise_ratio
                || high as f64 / usable.len() as f64 > o.max_flag_fraction,
        }
    }

    fn pair(&self) -> GroupRepair {
        let o = self.options;
        let usable = self.usable();
        if usable.len() < 3 {
            return self.uncompared("TooFewChannels");
        }
        let (a, b) = (self.row(0), self.row(1));
        let of = |row: &[f64]| -> Vec<f64> { usable.iter().map(|&j| row[j]).collect() };
        let (ua, ub) = (of(a), of(b));
        // An offset in both directions or in neither.
        let both = |offset| {
            let forth = robust_line(&ua, &ub, 1.0, offset, o)?;
            Some((forth, robust_line(&ub, &ua, 1.0, offset, o)?))
        };
        let with = if o.offset { both(true) } else { None };
        let Some((forth, back)) = with.or_else(|| both(false)) else {
            return self.uncompared("ScaleNotPositive");
        };
        if !(forth.scale > 0.0 && back.scale > 0.0) {
            return self.uncompared("ScaleNotPositive");
        }
        // Both directions joined, so that A against B and B against A agree.
        let c = (forth.scale / back.scale).sqrt();
        let offset_fitted = forth.offset_fitted;
        let mut d = (forth.offset - c * back.offset) / 2.0;
        if offset_fitted {
            // Noise in both scans makes both slopes too small, and this line
            // then misses the centre of the scans, the more the higher the
            // offset. PATworks leaves it there.
            let at_a = (forth.centre.1 + back.centre.0) / 2.0;
            let at_b = (forth.centre.0 + back.centre.1) / 2.0;
            let sd = (o.variance(at_a) + c * c * o.variance(at_b)).sqrt();
            let through_centre = at_a - c * at_b;
            if (through_centre - d).abs() > OFF_CENTRE * sd {
                d = through_centre;
            }
        }
        let sd: Vec<f64> = a
            .iter()
            .zip(b)
            .map(|(&a, &b)| {
                let level = a.min(c * b + d);
                (o.variance(level) + c * c * o.variance((level - d) / c)).sqrt()
            })
            .collect();
        let mut z: Vec<f64> = (0..self.p)
            .map(|j| (a[j] - (c * b[j] + d)) / sd[j])
            .collect();
        let first = self.read(&z, &usable);
        let detail = self.detail.map(|scan| Detail {
            limit: (0..self.p)
                .map(|j| {
                    if scan == 0 {
                        c * b[j] + d + o.threshold * sd[j]
                    } else {
                        (a[j] - d) / c + o.threshold * sd[j] / c
                    }
                })
                .collect(),
            score: z.iter().map(|&z| if scan == 0 { z } else { -z }).collect(),
        });
        z.iter_mut().for_each(|z| *z = -*z);
        // The spread and the share of high scores do not depend on the sign.
        let readings = [first, self.read(&z, &usable)];
        let mismatch = readings[0].mismatch;
        let mut events = Vec::new();
        let mut changes = Vec::new();
        for (scan, reading) in readings.iter().enumerate() {
            let other = 1 - scan;
            let mut repaired = vec![false; self.p];
            for run in &reading.runs {
                let (lo, hi) = self.span(run);
                let reason = if mismatch {
                    "GlobalMismatch"
                } else if run.last - run.first + 1 > o.max_event_width {
                    "BroadEvent"
                } else if readings[other].near[lo..=hi].contains(&true) {
                    "DonorFlagged"
                } else if (lo..=hi).any(|j| self.saturated(other, j)) {
                    "DonorSaturated"
                } else {
                    repaired[lo..=hi].fill(true);
                    ""
                };
                events.push(self.event(scan, run, reason, vec![other]));
            }
            for j in (0..self.p).filter(|&j| repaired[j]) {
                changes.push(Change {
                    scan,
                    column: j,
                    replacement: if scan == 0 {
                        c * b[j] + d
                    } else {
                        (a[j] - d) / c
                    },
                    donor: other,
                    donor_count: 1,
                });
            }
        }
        let scan = |scale, offset| Scan {
            scale,
            offset,
            offset_fitted,
            noise_ratio: readings[0].noise_ratio,
            mismatch,
        };
        GroupRepair {
            reason: "",
            scans: vec![scan(c, d), scan(1.0 / c, -d / c)],
            events,
            changes,
            detail,
        }
    }

    fn event(&self, scan: usize, run: &Run, reason: &'static str, donors: Vec<usize>) -> Event {
        let (repair_first, repair_last) = self.span(run);
        Event {
            scan,
            first: run.first,
            last: run.last,
            peak: run.peak,
            peak_score: run.score,
            repair_first,
            repair_last,
            reason,
            donors: if reason.is_empty() {
                donors
            } else {
                Vec::new()
            },
        }
    }

    fn replicates(&self) -> GroupRepair {
        let (o, m, p) = (self.options, self.m, self.p);
        let usable = self.usable();
        if usable.len() < 3 {
            return self.uncompared("TooFewChannels");
        }
        let mut column = vec![0.0; m];
        let reference: Vec<f64> = usable
            .iter()
            .map(|&j| {
                (0..m).for_each(|i| column[i] = self.row(i)[j]);
                median(&mut column)
            })
            .collect();
        let mut lines = Vec::with_capacity(m);
        for i in 0..m {
            let y: Vec<f64> = usable.iter().map(|&j| self.row(i)[j]).collect();
            let fit = |offset| robust_line(&y, &reference, median_variance(m), offset, o);
            let with = if o.offset { fit(true) } else { None };
            match with.or_else(|| fit(false)) {
                Some(line) if line.scale > 0.0 => lines.push(line),
                _ => return self.uncompared("ScaleNotPositive"),
            }
        }
        // Every scan on the scale of the median scan, and per channel the
        // median of the others: the sorted column without the scan itself.
        let mut common = vec![0.0; m * p];
        let mut others = vec![0.0; m * p];
        let mut order: Vec<usize> = Vec::with_capacity(m);
        for j in 0..p {
            for (i, line) in lines.iter().enumerate() {
                column[i] = (self.row(i)[j] - line.offset) / line.scale;
                common[i * p + j] = column[i];
            }
            order.clear();
            order.extend(0..m);
            sort_by_f64_keys(&mut order, &column);
            for (rank, &i) in order.iter().enumerate() {
                let at = |k: usize| column[order[if k < rank { k } else { k + 1 }]];
                let count = m - 1;
                others[i * p + j] = if count % 2 == 1 {
                    at(count / 2)
                } else {
                    (at(count / 2 - 1) + at(count / 2)) / 2.0
                };
            }
        }
        let mut detail = None;
        let mut readings = Vec::with_capacity(m);
        for (i, line) in lines.iter().enumerate() {
            let own = |level: f64, line: &Line| {
                o.variance(line.scale * level + line.offset) / (line.scale * line.scale)
            };
            let mut z = Vec::with_capacity(p);
            let mut limit = Vec::with_capacity(if self.detail == Some(i) { p } else { 0 });
            for j in 0..p {
                let (value, middle) = (common[i * p + j], others[i * p + j]);
                let level = value.min(middle);
                let peers: f64 = lines
                    .iter()
                    .enumerate()
                    .filter(|(k, _)| *k != i)
                    .map(|(_, line)| own(level, line))
                    .sum();
                let sd =
                    (own(level, line) + median_variance(m - 1) * peers / (m - 1) as f64).sqrt();
                z.push((value - middle) / sd);
                if self.detail == Some(i) {
                    limit.push(line.scale * (middle + o.threshold * sd) + line.offset);
                }
            }
            readings.push(self.read(&z, &usable));
            if self.detail == Some(i) {
                detail = Some(Detail { limit, score: z });
            }
        }
        let clean = |i: usize, j: usize| {
            !(readings[i].mismatch || readings[i].near[j] || self.saturated(i, j))
        };
        let mut events = Vec::new();
        let mut changes = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            let mut repaired = vec![false; p];
            for run in &readings[i].runs {
                let (lo, hi) = self.span(run);
                let mut donors = Vec::new();
                let reason = if readings[i].mismatch {
                    "GlobalMismatch"
                } else if run.last - run.first + 1 > o.max_event_width {
                    "BroadEvent"
                } else if (lo..=hi).any(|j| !(0..m).any(|k| k != i && clean(k, j))) {
                    "NoCleanDonor"
                } else {
                    donors = (0..m)
                        .filter(|&k| k != i && (lo..=hi).any(|j| clean(k, j)))
                        .collect();
                    repaired[lo..=hi].fill(true);
                    ""
                };
                events.push(self.event(i, run, reason, donors));
            }
            for j in (0..p).filter(|&j| repaired[j]) {
                let donors: Vec<usize> = (0..m).filter(|&k| k != i && clean(k, j)).collect();
                let mut values: Vec<f64> = donors.iter().map(|&k| common[k * p + j]).collect();
                changes.push(Change {
                    scan: i,
                    column: j,
                    replacement: line.scale * median(&mut values) + line.offset,
                    donor: donors[0],
                    donor_count: donors.len(),
                });
            }
        }
        GroupRepair {
            reason: "",
            scans: lines
                .iter()
                .zip(&readings)
                .map(|(line, reading)| Scan {
                    scale: line.scale,
                    offset: line.offset,
                    offset_fitted: line.offset_fitted,
                    noise_ratio: reading.noise_ratio,
                    mismatch: reading.mismatch,
                })
                .collect(),
            events,
            changes,
            detail,
        }
    }

    fn ubs(&self) -> Result<GroupRepair> {
        let o = self.options;
        let mut repair = self.uncompared("");
        repair.detail = None;
        for scan in 0..2 {
            let other = 1 - scan;
            let (a, b) = (self.row(scan), self.row(other));
            let c = ubs_scale(a, b);
            let mut limit = Vec::with_capacity(self.p);
            for (&a, &b) in a.iter().zip(b) {
                let variance = o.gain * a.min(c * b) + o.read_variance;
                if variance < 0.0 {
                    return Err(Error::new(
                        "patworks:preprocessing:CosmicRayNegativeVariance",
                        "Negative counts need a read variance: method \"ubs\" cannot set its limit.",
                    ));
                }
                limit.push(c * b + 3.5 * variance.sqrt());
            }
            repair.scans[scan].scale = c;
            repair.scans[scan].offset = 0.0;
            for (first, last) in runs_of(self.p, |j| a[j] > limit[j]) {
                let mut peak = first;
                for j in first..=last {
                    if a[j] - limit[j] > a[peak] - limit[peak] {
                        peak = j;
                    }
                }
                let blocked = (first..=last).any(|j| self.saturated(other, j));
                repair.events.push(Event {
                    scan,
                    first,
                    last,
                    peak,
                    peak_score: f64::NAN,
                    repair_first: first,
                    repair_last: last,
                    reason: if blocked { "DonorSaturated" } else { "" },
                    donors: if blocked { Vec::new() } else { vec![other] },
                });
                if !blocked {
                    repair.changes.extend((first..=last).map(|column| Change {
                        scan,
                        column,
                        replacement: c * b[column],
                        donor: other,
                        donor_count: 1,
                    }));
                }
            }
            if self.detail == Some(scan) {
                repair.detail = Some(Detail {
                    limit,
                    score: vec![f64::NAN; self.p],
                });
            }
        }
        Ok(repair)
    }
}

/// Variance of a median of `m` values relative to that of one value.
pub(crate) fn median_variance(m: usize) -> f64 {
    match m {
        0 | 1 => 1.0,
        2 => 0.5,
        _ => std::f64::consts::PI / (2 * m) as f64,
    }
}

/// Median of a non-empty slice, which is left sorted.
pub(crate) fn median(values: &mut [f64]) -> f64 {
    sort_f64(values);
    let half = values.len() / 2;
    if values.len() % 2 == 1 {
        values[half]
    } else {
        (values[half - 1] + values[half]) / 2.0
    }
}

/// The runs of true channels, first and last included.
fn runs_of(p: usize, mask: impl Fn(usize) -> bool) -> Vec<(usize, usize)> {
    let mut runs = Vec::new();
    let mut start = None;
    for j in 0..=p {
        match (start, j < p && mask(j)) {
            (None, true) => start = Some(j),
            (Some(first), false) => {
                runs.push((first, j - 1));
                start = None;
            }
            _ => {}
        }
    }
    runs
}

/// `y = scale x`, with `offset` also `+ offset`, by reweighted least squares
/// with Tukey's weights on residuals divided by the noise model; `x` carries
/// `factor` times the noise of one scan. `None` when no weight is left, when
/// the line is not finite, or when x and y share too little for an offset.
fn robust_line(y: &[f64], x: &[f64], factor: f64, offset: bool, o: &Options) -> Option<Line> {
    let mut buffer: Vec<f64> = y
        .iter()
        .zip(x)
        .filter(|(y, x)| **y > 0.0 && **x > 0.0)
        .map(|(y, x)| y / x)
        .collect();
    let mut c = if buffer.is_empty() {
        1.0
    } else {
        median(&mut buffer)
    };
    if !(c.is_finite() && c > 0.0) {
        c = 1.0;
    }
    let mut d = 0.0;
    if offset {
        buffer.clear();
        buffer.extend(y.iter().zip(x).map(|(y, x)| y - c * x));
        d = median(&mut buffer);
    }
    let mut shared = 0.0;
    let mut centre = (0.0, 0.0);
    let mut q = vec![0.0; x.len()];
    let mut e = vec![0.0; x.len()];
    for _ in 0..100 {
        for (k, (&y, &x)) in y.iter().zip(x).enumerate() {
            let line = c * x + d;
            q[k] = 1.0 / (o.variance(line) + c * c * factor * o.variance(x));
            e[k] = (y - line) * q[k].sqrt();
        }
        buffer.clear();
        buffer.extend(e.iter().map(|e| e.abs()));
        let sigma = MAD_TO_SD * median(&mut buffer);
        for (q, e) in q.iter_mut().zip(&e) {
            let weight = if sigma > 0.0 {
                let u = e / (4.685 * sigma);
                if u.abs() < 1.0 {
                    (1.0 - u * u) * (1.0 - u * u)
                } else {
                    0.0
                }
            } else {
                f64::from(*e == 0.0)
            };
            *q *= weight;
        }
        let (mut total, mut sx, mut sy) = (0.0, 0.0, 0.0);
        let (mut sxx, mut sxy, mut syy) = (0.0, 0.0, 0.0);
        for ((q, x), y) in q.iter().zip(x).zip(y) {
            total += q;
            sx += q * x;
            sy += q * y;
            sxx += q * x * x;
            sxy += q * x * y;
            syy += q * y * y;
        }
        // Not `sxx <= 0`: a NaN must stop here too.
        if sxx.is_nan() || sxx <= 0.0 {
            return None;
        }
        let (mx, my) = (sx / total, sy / total);
        centre = (mx, my);
        let (next_c, next_d) = if offset {
            // About the weighted means: the same normal equations, better conditioned.
            let (mut vxx, mut vxy, mut vyy) = (0.0, 0.0, 0.0);
            for ((q, x), y) in q.iter().zip(x).zip(y) {
                vxx += q * (x - mx) * (x - mx);
                vxy += q * (x - mx) * (y - my);
                vyy += q * (y - my) * (y - my);
            }
            // A spread of 1e-12 of the height is rounding: a flat scan.
            if vxx <= 1e-24 * sxx || vyy <= 1e-24 * syy {
                return None;
            }
            shared = vxy * vxy / (vxx * vyy);
            let slope = vxy / vxx;
            (slope, my - slope * mx)
        } else {
            (sxy / sxx, 0.0)
        };
        let settled = (next_c - c).abs() <= 1e-12 * c.abs().max(1.0)
            && (next_d - d).abs() <= 1e-12 * d.abs().max(1.0);
        c = next_c;
        d = next_d;
        if settled {
            break;
        }
    }
    if offset && shared < SHARED {
        return None;
    }
    (c.is_finite() && d.is_finite()).then_some(Line {
        scale: c,
        offset: d,
        offset_fitted: offset,
        centre,
    })
}

/// The scale of the `ubs` rule: the c in [0, 1] that minimises
/// `|a - c b|^2`, plus a penalty unless 45 to 55 % of `a - c b` are positive
/// (the largest such c on ties). The penalty is the squared residual of the
/// best non-negative multiple of a for b.
///
/// PATworks evaluates every candidate on every channel. Between two break
/// points a/b nothing changes but a parabola, so the counts are read off the
/// sorted break points here. As in PATworks the values beside a break point
/// are tried 1e-9 away from it.
fn ubs_scale(a: &[f64], b: &[f64]) -> f64 {
    let p = a.len() as f64;
    let (mut aa, mut ab, mut bb) = (0.0, 0.0, 0.0);
    for (a, b) in a.iter().zip(b) {
        aa += a * a;
        ab += a * b;
        bb += b * b;
    }
    let back = if aa > 0.0 { (ab / aa).max(0.0) } else { 0.0 };
    let penalty: f64 = a.iter().zip(b).map(|(a, b)| (b - back * a).powi(2)).sum();
    // a - c b > 0 is c < a/b where b > 0, c > a/b where b < 0.
    let ratios = |sign: f64| {
        let mut list: Vec<f64> = a
            .iter()
            .zip(b)
            .filter(|(_, b)| *b * sign > 0.0)
            .map(|(a, b)| a / b)
            .collect();
        sort_f64(&mut list);
        list
    };
    let (up, down) = (ratios(1.0), ratios(-1.0));
    let fixed = a
        .iter()
        .zip(b)
        .filter(|(a, b)| **b == 0.0 && **a > 0.0)
        .count();
    let mut candidates = vec![0.0, 1.0];
    let best = if bb > 0.0 { ab / bb } else { 0.0 };
    if bb > 0.0 {
        candidates.push(best.clamp(0.0, 1.0));
    }
    for r in up.iter().chain(&down).filter(|r| (0.0..=1.0).contains(*r)) {
        candidates.extend([*r, (r - 1e-9).max(0.0), (r + 1e-9).min(1.0)]);
    }
    sort_f64(&mut candidates);
    let mut found = (f64::INFINITY, 0.0);
    for &c in candidates.iter().rev() {
        let positive =
            fixed + up.len() - up.partition_point(|r| *r <= c) + down.partition_point(|r| *r < c);
        let positive = positive as f64;
        let outside = positive < 0.45 * p || positive > 0.55 * p;
        // |a - c b|^2 less its smallest value, which every c shares.
        let value = bb * (c - best) * (c - best) + if outside { penalty } else { 0.0 };
        if value < found.0 {
            found = (value, c);
        }
    }
    found.1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_and_medians() {
        let mask = [true, false, true, true, false, true];
        assert_eq!(runs_of(6, |j| mask[j]), [(0, 0), (2, 3), (5, 5)]);
        assert_eq!(runs_of(3, |_| false), []);
        assert_eq!(median(&mut [3.0, 1.0, 2.0]), 2.0);
        assert_eq!(median(&mut [4.0, 1.0, 3.0, 2.0]), 2.5);
        assert_eq!(median_variance(2), 0.5);
    }

    #[test]
    fn a_mismatched_scan_lists_its_ten_highest_events() {
        // Two scans that differ by far more than the noise, on every third
        // channel, by a different amount each time.
        let p = 300;
        let level = |j: usize| 1000.0 + 500.0 * (j as f64 / 40.0).sin();
        let lift = |j: usize| (800 + (j * 37) % 299) as f64;
        let mut x: Vec<f64> = (0..p).chain(0..p).map(level).collect();
        (0..p).step_by(3).for_each(|j| x[j] += lift(j));
        let r = repair_group(&x, 2, p, &Options::new(Method::Pair), None).unwrap();
        assert!(r.scans[0].mismatch && r.changes.is_empty());
        let of_a: Vec<&Event> = r.events.iter().filter(|e| e.scan == 0).collect();
        assert!(of_a.len() > 50, "{} events", of_a.len());
        let listed = r.listed(None);
        assert_eq!(listed.iter().filter(|e| e.scan == 0).count(), LISTED);
        assert!(listed
            .windows(2)
            .all(|w| (w[0].scan, w[0].last) < (w[1].scan, w[1].first)));
        let mut scores: Vec<f64> = of_a.iter().map(|e| e.peak_score).collect();
        sort_f64(&mut scores);
        let least = scores[scores.len() - LISTED];
        assert!(listed
            .iter()
            .filter(|e| e.scan == 0)
            .all(|e| e.peak_score >= least));
        // Every event of the scan asked for, and the channels of all of them.
        let all = r.listed(Some(0));
        assert_eq!(all.iter().filter(|e| e.scan == 0).count(), of_a.len());
        assert_eq!(
            r.reviewed(0),
            of_a.iter().map(|e| e.last - e.first + 1).sum::<usize>()
        );
    }

    #[test]
    fn ubs_scale_agrees_with_counting_every_candidate() {
        // A small search written out: every candidate on every channel.
        let a = [10.0, 7.0, 5.0, 8.0, 3.0, -1.0, 4.0, 9.0, 6.0, 2.0];
        let b = [11.0, 9.0, 4.0, 12.0, 5.0, -3.0, 0.0, 10.0, 9.0, 4.0];
        let dot = |u: &[f64], v: &[f64]| u.iter().zip(v).map(|(u, v)| u * v).sum::<f64>();
        let x = (dot(&a, &b) / dot(&a, &a)).max(0.0);
        let penalty: f64 = a.iter().zip(&b).map(|(a, b)| (b - x * a).powi(2)).sum();
        let mut tried = vec![0.0, 1.0, dot(&a, &b) / dot(&b, &b)];
        for (a, b) in a.iter().zip(&b).filter(|(_, b)| **b != 0.0) {
            for r in [a / b - 1e-9, a / b, a / b + 1e-9] {
                tried.push(r.clamp(0.0, 1.0));
            }
        }
        let value = |c: f64| {
            let rest: Vec<f64> = a.iter().zip(&b).map(|(a, b)| a - c * b).collect();
            let positive = rest.iter().filter(|r| **r > 0.0).count() as f64;
            dot(&rest, &rest)
                + if !(4.5..=5.5).contains(&positive) {
                    penalty
                } else {
                    0.0
                }
        };
        let least = tried
            .iter()
            .map(|&c| value(c))
            .fold(f64::INFINITY, f64::min);
        let c = ubs_scale(&a, &b);
        assert!(
            (value(c) - least).abs() < 1e-9 * least,
            "{c}: {} for {least}",
            value(c)
        );
    }
}
