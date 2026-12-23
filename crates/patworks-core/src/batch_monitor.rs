//! Check whether new spectra still look like the calibration. Port of
//! `patworks.monitoring.BatchMonitor`.
//!
//! `fit` learns, from the calibration rows only: an optional preprocessing
//! chain, per-variable means and sample SDs (an SD of zero becomes 1), a PCA
//! of the standardised data with `min(NumComponents, n - 1, p)` components,
//! per-variable histogram bins and empirical Q and T² limits. The limits
//! are order statistics of cross-validated distances (default: each row's Q
//! and T² from a preprocessing, standardisation and PCA fitted without it,
//! leave-one-out up to 200 rows, else 20 interleaved folds; the
//! `ceil(c (n + 1))`-th smallest, capped at n) or of the in-sample distances
//! (`ceil(c n)`-th). `compare` applies everything unchanged to new rows:
//! per-row Q and T² with flags, and per-variable population stability index
//! (PSI) and standardised mean shift with batch flags.
//!
//! [`MonitorStream`] takes new rows one at a time: each row's Q and T² as it
//! arrives, and the PSI and mean shift of the rows so far, which equal
//! `compare` of those rows (the same accumulation, so bit for bit). A stream
//! keeps only running sums and bin counts (constant memory; its summary
//! costs O(bins + variables)), not the rows or their distances.
//!
//! Where PATworks warns (`patworks:monitoring:LimitFallback`), the fitted
//! monitor lists the message in `warnings`.

use crate::error::{Error, Result};
use crate::layout::State;
use crate::matrix::{dot, Mat};
use crate::pca::Pca;
use crate::supervised_pipeline::{check_groups, Chain, FittedChain, SplitChain};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum LimitMethod {
    /// Order statistics of held-out distances (PATworks' default).
    CrossValidated,
    /// Order statistics of the in-sample distances.
    Resubstitution,
}

/// Most histogram bins, per variable and over all variables together (a
/// bound PATworks does not have: beyond it the edges and counts would not
/// fit in a browser's memory).
pub const MAX_BINS: usize = 1 << 20;

#[derive(Clone, Debug, PartialEq)]
pub struct BatchMonitorOptions {
    pub num_components: usize,
    pub num_bins: usize,
    pub confidence: f64,
    pub pseudo_count: f64,
    pub psi_threshold: f64,
    pub mean_shift_threshold: f64,
    pub limit_method: LimitMethod,
}

impl Default for BatchMonitorOptions {
    fn default() -> Self {
        BatchMonitorOptions {
            num_components: 3,
            num_bins: 10,
            confidence: 0.99,
            pseudo_count: 0.5,
            psi_threshold: 0.2,
            mean_shift_threshold: 3.0,
            limit_method: LimitMethod::CrossValidated,
        }
    }
}

impl BatchMonitorOptions {
    /// The constructor's validators, in their order.
    pub fn check(&self) -> Result<()> {
        let bad = |id: &'static str, text: &str| Err(Error::new(id, text.to_string()));
        if self.num_components < 1 {
            return bad(
                "MATLAB:validators:mustBePositive",
                "NumComponents must be positive.",
            );
        }
        if self.num_bins < 2 {
            return bad(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "NumBins must be at least 2.",
            );
        }
        if self.num_bins > MAX_BINS {
            return Err(Error::new(
                "patworks:monitoring:TooManyBins",
                format!("NumBins must be at most {MAX_BINS} in this port."),
            ));
        }
        if !(self.confidence > 0.0 && self.confidence < 1.0) {
            return bad(
                "MATLAB:validators:mustBeGreaterThan",
                "Confidence must be greater than 0 and less than 1.",
            );
        }
        if !(self.pseudo_count > 0.0 && self.pseudo_count.is_finite()) {
            return bad(
                "MATLAB:validators:mustBePositive",
                "PseudoCount must be positive and finite.",
            );
        }
        if !(self.psi_threshold >= 0.0 && self.psi_threshold.is_finite()) {
            return bad(
                "MATLAB:validators:mustBeNonnegative",
                "PSIThreshold must be nonnegative and finite.",
            );
        }
        if !(self.mean_shift_threshold >= 0.0 && self.mean_shift_threshold.is_finite()) {
            return bad(
                "MATLAB:validators:mustBeNonnegative",
                "MeanShiftThreshold must be nonnegative and finite.",
            );
        }
        Ok(())
    }
}

/// The PCA of the standardised rows, as BatchMonitor's `distances` uses it.
#[derive(Clone, Debug, PartialEq)]
pub struct MonitorModel {
    pub mean: Vec<f64>,
    /// A x p principal axes.
    pub components: Mat,
    /// Score variances (divisor rows - 1).
    pub variances: Vec<f64>,
    /// Rows the PCA was fitted on (`max(size(XScores))` of the T² tolerance).
    pub rows: usize,
}

impl MonitorModel {
    fn fit(z: &Mat, count: usize) -> Result<Self> {
        let pca = Pca::fit(z, Some(count))?;
        let mut components = pca.components;
        complete_basis(&mut components);
        Ok(MonitorModel {
            mean: pca.mean,
            components,
            variances: pca.explained_variance,
            rows: z.rows,
        })
    }

    /// T² is defined when every score variance is finite and above
    /// `max(size(XScores)) * eps(max([variances 1]))`.
    pub fn defined(&self) -> bool {
        let largest = self.variances.iter().cloned().fold(1.0f64, f64::max);
        let tolerance = self.rows.max(self.variances.len()) as f64 * eps(largest);
        self.variances
            .iter()
            .all(|v| v.is_finite() && *v > tolerance)
    }

    /// Q and (when defined) T² of one standardised row.
    pub fn distances(&self, z: &[f64], defined: bool) -> (f64, f64) {
        let count = self.components.rows;
        let scores: Vec<f64> = (0..count)
            .map(|a| {
                let c = self.components.row(a);
                dot(z, c) - dot(&self.mean, c)
            })
            .collect();
        let mut q = 0.0;
        for (j, v) in z.iter().enumerate() {
            let mut rebuilt = self.mean[j];
            for (a, s) in scores.iter().enumerate() {
                rebuilt += s * self.components.data[a * self.components.cols + j];
            }
            q += (v - rebuilt) * (v - rebuilt);
        }
        let t2 = if defined {
            scores
                .iter()
                .zip(&self.variances)
                .map(|(s, v)| s * s / v)
                .sum()
        } else {
            f64::NAN
        };
        (q, t2)
    }
}

/// MATLAB `eps(x)` for finite x >= 1: the spacing of doubles at x.
fn eps(x: f64) -> f64 {
    let exponent = ((x.to_bits() >> 52) & 0x7ff) as i32 - 1023;
    2f64.powi(exponent - 52)
}

/// Principal axes beyond the numerical rank come back as zero rows (where
/// LAPACK returns some orthonormal completion). Complete them with unit
/// vectors orthogonalised against the earlier axes (Gram-Schmidt, twice), so
/// that the A axes still span an A-dimensional space: for A = p the residual
/// is zero, as in PATworks. Signs as PCA's (largest loading positive).
fn complete_basis(components: &mut Mat) {
    let (count, p) = (components.rows, components.cols);
    for a in 0..count {
        if components.row(a).iter().any(|v| *v != 0.0) {
            continue;
        }
        for unit in 0..p {
            let mut v = vec![0.0; p];
            v[unit] = 1.0;
            for _ in 0..2 {
                for b in 0..count {
                    if b == a || components.row(b).iter().all(|x| *x == 0.0) {
                        continue;
                    }
                    let c = components.row(b).to_vec();
                    let projection = dot(&v, &c);
                    for (x, y) in v.iter_mut().zip(&c) {
                        *x -= projection * y;
                    }
                }
            }
            let length = dot(&v, &v).sqrt();
            if length > 0.5 {
                let mut best = 0;
                for (j, x) in v.iter().enumerate() {
                    if x.abs() > v[best].abs() {
                        best = j;
                    }
                }
                let sign = if v[best] < 0.0 { -1.0 } else { 1.0 };
                for (target, x) in components.row_mut(a).iter_mut().zip(&v) {
                    *target = sign * x / length;
                }
                break;
            }
        }
    }
}

/// Column means and sample SDs (divisor n - 1), an SD of zero replaced by 1.
fn standardisation(x: &Mat) -> (Vec<f64>, Vec<f64>) {
    let (n, p) = (x.rows, x.cols);
    let mut mean = vec![0.0; p];
    for i in 0..n {
        for (m, v) in mean.iter_mut().zip(x.row(i)) {
            *m += v;
        }
    }
    for m in mean.iter_mut() {
        *m /= n as f64;
    }
    let mut scale = vec![0.0; p];
    for i in 0..n {
        for ((s, v), m) in scale.iter_mut().zip(x.row(i)).zip(&mean) {
            *s += (v - m) * (v - m);
        }
    }
    for s in scale.iter_mut() {
        *s = (*s / (n as f64 - 1.0)).sqrt();
        if *s == 0.0 {
            *s = 1.0;
        }
    }
    (mean, scale)
}

fn standardise(x: &Mat, mean: &[f64], scale: &[f64]) -> Mat {
    let mut z = x.clone();
    for i in 0..x.rows {
        for ((v, m), s) in z.row_mut(i).iter_mut().zip(mean).zip(scale) {
            *v = (*v - m) / s;
        }
    }
    z
}

/// The `position`-th smallest (1-based) of `values`, NaN sorted last.
fn order_statistic(values: &[f64], position: usize) -> f64 {
    let mut sorted = values.to_vec();
    crate::sort::sort_f64(&mut sorted);
    let mut finite: Vec<f64> = sorted.iter().cloned().filter(|v| !v.is_nan()).collect();
    finite.extend(sorted.iter().filter(|v| v.is_nan()));
    finite[position - 1]
}

fn prefix_error(message: &str) -> Error {
    Error::new("patworks:monitoring:Prefix", message.to_string())
}

/// A preprocessing error for a row that is not finite becomes PATworks'
/// `Prefix` error; other errors (a flat spectrum before SNV) pass unchanged.
fn map_prefix(error: Error, message: &str) -> Error {
    if error.id == "patworks:preprocessing:NonFiniteOutput" {
        prefix_error(message)
    } else {
        error
    }
}

fn bins(values: &[f64], num_bins: usize) -> Vec<f64> {
    let n = values.len();
    let mut sorted = values.to_vec();
    crate::sort::sort_f64(&mut sorted);
    let (first, last) = (sorted[0], sorted[n - 1]);
    let mut edges = vec![f64::NEG_INFINITY];
    if first != last {
        let mut interior = Vec::new();
        for k in 1..num_bins {
            // positions = 1 + (n - 1) * k / B (1-based), as MATLAB evaluates it.
            let position = 1.0 + (n as f64 - 1.0) * k as f64 / num_bins as f64;
            let lower = position.floor();
            let fraction = position - lower;
            let lo = sorted[lower as usize - 1];
            let hi = sorted[position.ceil() as usize - 1];
            let value = lo + fraction * (hi - lo);
            if value > first && value < last {
                interior.push(value);
            }
        }
        crate::sort::sort_f64(&mut interior);
        interior.dedup();
        edges.extend(interior);
    }
    edges.push(f64::INFINITY);
    edges
}

/// MATLAB `histcounts` bin of `x` for edges -Inf, interior..., Inf: the
/// number of interior edges at or below it.
fn bin_of(edges: &[f64], x: f64) -> usize {
    let interior = &edges[1..edges.len() - 1];
    interior.partition_point(|e| *e <= x)
}

fn psi(
    reference: &[usize],
    incoming: &[usize],
    reference_rows: usize,
    rows: usize,
    pseudo: f64,
) -> f64 {
    let prior = pseudo / reference_rows as f64;
    let normalise = |counts: &[usize], total: usize| -> Vec<f64> {
        let mut v: Vec<f64> = counts
            .iter()
            .map(|c| *c as f64 / total as f64 + prior)
            .collect();
        let largest = v.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        v.iter_mut().for_each(|x| *x /= largest);
        let sum: f64 = v.iter().sum();
        v.iter_mut().for_each(|x| *x /= sum);
        v
    };
    let r = normalise(reference, reference_rows);
    let q = normalise(incoming, rows);
    let total: f64 = q.iter().zip(&r).map(|(q, r)| (q - r) * (q / r).ln()).sum();
    f64::max(0.0, total)
}

#[derive(Clone, Debug)]
pub struct BatchMonitor {
    pub options: BatchMonitorOptions,
    pub prefix: Option<FittedChain>,
    pub num_features_in: usize,
    pub num_model_features: usize,
    pub num_samples: usize,
    pub reference_mean: Vec<f64>,
    pub reference_scale: Vec<f64>,
    pub bin_edges: Vec<Vec<f64>>,
    pub reference_bin_counts: Vec<Vec<usize>>,
    pub model: MonitorModel,
    pub calibration_q: Vec<f64>,
    pub calibration_t2: Vec<f64>,
    /// The distances the limits are taken from (held-out or in-sample).
    pub limit_q: Vec<f64>,
    pub limit_t2: Vec<f64>,
    pub q_limit: f64,
    pub t2_limit: f64,
    pub defined_t2: bool,
    pub threshold_method: String,
    /// Axis of the (preprocessed) variables: the given axis, or 1..p (also
    /// after steps whose outputs stand at no wavelength).
    pub axis: Vec<f64>,
    /// PATworks' warnings (`LimitFallback`), with their identifier.
    pub warnings: Vec<String>,
}

/// The report of `compare`.
#[derive(Clone, Debug, PartialEq)]
pub struct BatchReport {
    pub samples: usize,
    pub reference_samples: usize,
    pub q: Vec<f64>,
    pub t2: Vec<f64>,
    pub defined_t2: bool,
    pub q_exceeded: Vec<bool>,
    pub t2_exceeded: Vec<bool>,
    pub q_limit: f64,
    pub t2_limit: f64,
    pub psi: Vec<f64>,
    pub batch_bin_counts: Vec<Vec<usize>>,
    pub psi_flag: bool,
    pub standardized_mean_shift: Vec<f64>,
    pub mean_shift_flag: bool,
}

/// Held-out Q and T² of every calibration row (PATworks' `heldOutDistances`).
fn held_out_distances(
    x: &Mat,
    axis: Option<&[f64]>,
    chain: &Chain,
    groups: Option<&[usize]>,
    count: usize,
    defined_t2: bool,
) -> Result<(Vec<f64>, Vec<f64>)> {
    let n = x.rows;
    let folds = if n <= 200 { n } else { 20 };
    let mut q = vec![0.0; n];
    let mut t2 = vec![0.0; n];
    let message = "Preprocessing refitted in a held-out fit must retain finite rows.";
    let split = SplitChain::new(chain, x, axis).map_err(|e| map_prefix(e, message))?;
    for fold in 0..folds {
        let out: Vec<usize> = (0..n).filter(|i| i % folds == fold).collect();
        let keep: Vec<usize> = (0..n).filter(|i| i % folds != fold).collect();
        let (fitted, train) = split
            .fit(None, groups, &keep)
            .map_err(|e| map_prefix(e, message))?;
        let test = split
            .apply(&fitted, groups, &out)
            .map_err(|e| map_prefix(e, message))?;
        if !train.is_finite() || !test.is_finite() || test.cols != train.cols {
            return Err(prefix_error(message));
        }
        let (center, scale) = standardisation(&train);
        let model =
            MonitorModel::fit(&standardise(&train, &center, &scale), count.min(train.cols))?;
        let defined = model.defined();
        let z = standardise(&test, &center, &scale);
        for (k, &i) in out.iter().enumerate() {
            let (qi, ti) = model.distances(z.row(k), defined);
            q[i] = qi;
            // A held-out fit with a degenerate component cannot score its
            // rows: they are left out of the T² limit.
            t2[i] = if defined_t2 && !defined { f64::NAN } else { ti };
        }
    }
    Ok((q, t2))
}

impl BatchMonitor {
    /// Fit on the calibration rows `x` (finite), with the axis of its
    /// variables if known.
    pub fn fit(options: &BatchMonitorOptions, x: &Mat, axis: Option<&[f64]>) -> Result<Self> {
        Self::fit_after(options, &Chain { items: Vec::new() }, x, axis, None)
    }

    /// As `fit`, after the steps of `chain`: fitted on the calibration rows
    /// and refitted in every held-out fit, with the group code of each row
    /// for the steps that read one. There are no reference values, so a step
    /// that learns from them is an error, as in PATworks.
    pub fn fit_after(
        options: &BatchMonitorOptions,
        chain: &Chain,
        x: &Mat,
        axis: Option<&[f64]>,
        groups: Option<&[usize]>,
    ) -> Result<Self> {
        options.check()?;
        check_groups(groups, x.rows)?;
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Calibration spectra must be finite.",
            ));
        }
        let n = x.rows;
        if n < 2 {
            return Err(Error::new(
                "patworks:monitoring:Samples",
                "Calibration needs at least two rows.",
            ));
        }
        let mut warnings = Vec::new();
        let (prefix, processed, model_axis) = if chain.items.is_empty() {
            (None, x.clone(), axis.map(<[f64]>::to_vec))
        } else {
            let message = "Preprocessing must retain finite calibration rows.";
            let (fitted, t) = chain
                .fit_from(x, None, groups, State::input(x.cols, axis))
                .map_err(|e| map_prefix(e, message))?;
            if t.rows != n || !t.is_finite() {
                return Err(prefix_error(message));
            }
            let a = fitted.layout.axis.clone();
            (Some(fitted), t, a)
        };
        let p = processed.cols;
        let axis_out = match model_axis {
            Some(a) if a.len() == p => a,
            Some(_) => {
                return Err(Error::new(
                    "patworks:monitoring:Axis",
                    "Transformed axis must match processed features.",
                ))
            }
            None => (1..=p).map(|j| j as f64).collect(),
        };
        if options.num_bins.saturating_mul(p) > MAX_BINS {
            return Err(Error::new(
                "patworks:monitoring:TooManyBins",
                format!(
                    "NumBins x variables ({} x {p}) must be at most {MAX_BINS} histogram bins in this port.",
                    options.num_bins
                ),
            ));
        }
        let (reference_mean, reference_scale) = standardisation(&processed);
        let z = standardise(&processed, &reference_mean, &reference_scale);
        let count = options.num_components.min(n - 1).min(p);
        let model = MonitorModel::fit(&z, count)?;
        let defined_t2 = model.defined();
        let mut calibration_q = Vec::with_capacity(n);
        let mut calibration_t2 = Vec::with_capacity(n);
        for i in 0..n {
            let (q, t) = model.distances(z.row(i), defined_t2);
            calibration_q.push(q);
            calibration_t2.push(t);
        }
        let c = options.confidence;
        let mut method = options.limit_method;
        if method == LimitMethod::CrossValidated && count + 2 > n {
            warnings.push(format!(
                "{n} calibration rows leave no residual for {count} components in a held-out fit; the Q and T2 limits use in-sample distances. (patworks:monitoring:LimitFallback)"
            ));
            method = LimitMethod::Resubstitution;
        }
        let (limit_q, limit_t2, position, mut threshold_method) = match method {
            LimitMethod::CrossValidated => {
                let (q, t) = held_out_distances(x, axis, chain, groups, count, defined_t2)?;
                let position = n.min((c * (n as f64 + 1.0)).ceil() as usize);
                (q, t, position, "empirical-crossvalidated".to_string())
            }
            LimitMethod::Resubstitution => {
                let position = ((c * n as f64).ceil() as usize).max(1);
                let label = if options.limit_method == LimitMethod::CrossValidated {
                    "empirical-calibration (cross-validation fallback)"
                } else {
                    "empirical-calibration"
                };
                (
                    calibration_q.clone(),
                    calibration_t2.clone(),
                    position,
                    label.to_string(),
                )
            }
        };
        let q_limit = order_statistic(&limit_q, position);
        let t2_limit = if !defined_t2 {
            f64::NAN
        } else if limit_t2.iter().all(|v| v.is_finite()) {
            order_statistic(&limit_t2, position)
        } else {
            let valid: Vec<f64> = limit_t2.iter().cloned().filter(|v| v.is_finite()).collect();
            let m = valid.len();
            let (limit, note) = if m > 0 {
                let position = m.min((c * (m as f64 + 1.0)).ceil() as usize);
                (
                    order_statistic(&valid, position),
                    format!("T2 limit from {m} of {n} held-out rows"),
                )
            } else {
                let position = ((c * n as f64).ceil() as usize).max(1);
                (
                    order_statistic(&calibration_t2, position),
                    "T2 limit from in-sample distances".to_string(),
                )
            };
            warnings.push(format!(
                "{} held-out fit(s) had a degenerate component, so their rows have no held-out T2; {note}. (patworks:monitoring:LimitFallback)",
                n - m
            ));
            threshold_method = format!("{threshold_method} ({note})");
            limit
        };
        let mut bin_edges = Vec::with_capacity(p);
        let mut reference_bin_counts = Vec::with_capacity(p);
        for j in 0..p {
            let column = processed.column(j);
            let edges = bins(&column, options.num_bins);
            let mut counts = vec![0usize; edges.len() - 1];
            for v in &column {
                counts[bin_of(&edges, *v)] += 1;
            }
            bin_edges.push(edges);
            reference_bin_counts.push(counts);
        }
        Ok(BatchMonitor {
            options: options.clone(),
            prefix,
            num_features_in: x.cols,
            num_model_features: p,
            num_samples: n,
            reference_mean,
            reference_scale,
            bin_edges,
            reference_bin_counts,
            model,
            calibration_q,
            calibration_t2,
            limit_q,
            limit_t2,
            q_limit,
            t2_limit,
            defined_t2,
            threshold_method,
            axis: axis_out,
            warnings,
        })
    }

    /// The fitted preprocessing applied to new rows, checked as PATworks'
    /// compare checks them.
    fn preprocess(&self, x: &Mat, groups: Option<&[usize]>) -> Result<Mat> {
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite.",
            ));
        }
        if x.cols != self.num_features_in {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                "Batch width differs from calibration.",
            ));
        }
        let message = "Fitted preprocessing changed the expected shape or domain.";
        let out = match &self.prefix {
            None => x.clone(),
            Some(prefix) => prefix
                .transform_grouped(x, groups)
                .map_err(|e| map_prefix(e, message))?,
        };
        if out.rows != x.rows || out.cols != self.num_model_features || !out.is_finite() {
            return Err(prefix_error(message));
        }
        Ok(out)
    }

    /// Q, T² and the shift statistics of a new batch.
    pub fn compare(&self, x: &Mat) -> Result<BatchReport> {
        self.compare_grouped(x, None)
    }

    /// `compare` with the group code of each row, as the codes at the fit.
    pub fn compare_grouped(&self, x: &Mat, groups: Option<&[usize]>) -> Result<BatchReport> {
        let mut stream = self.stream();
        let processed = self.preprocess(x, groups)?;
        let rows: Vec<RowDistances> = (0..processed.rows)
            .map(|i| stream.add(self, processed.row(i)))
            .collect();
        let s = stream.summary(self);
        Ok(BatchReport {
            samples: s.samples,
            reference_samples: s.reference_samples,
            q: rows.iter().map(|r| r.q).collect(),
            t2: rows.iter().map(|r| r.t2).collect(),
            defined_t2: self.defined_t2,
            q_exceeded: rows.iter().map(|r| r.q_exceeded).collect(),
            t2_exceeded: rows.iter().map(|r| r.t2_exceeded).collect(),
            q_limit: self.q_limit,
            t2_limit: self.t2_limit,
            psi: s.psi,
            batch_bin_counts: s.batch_bin_counts,
            psi_flag: s.psi_flag,
            standardized_mean_shift: s.standardized_mean_shift,
            mean_shift_flag: s.mean_shift_flag,
        })
    }

    /// Start a stream of new rows (an empty batch).
    pub fn stream(&self) -> MonitorStream {
        let p = self.num_model_features;
        MonitorStream {
            rows: 0,
            q_exceeded: 0,
            t2_exceeded: 0,
            sums: vec![0.0; p],
            counts: self
                .bin_edges
                .iter()
                .map(|edges| vec![0usize; edges.len() - 1])
                .collect(),
        }
    }
}

/// New rows of one batch, one at a time: the accumulated state, used with
/// the monitor it was started from.
#[derive(Clone, Debug, PartialEq)]
pub struct MonitorStream {
    rows: usize,
    q_exceeded: usize,
    t2_exceeded: usize,
    sums: Vec<f64>,
    counts: Vec<Vec<usize>>,
}

/// One new row: its distances and flags.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RowDistances {
    /// 0-based index of the row in the batch.
    pub index: usize,
    pub q: f64,
    pub t2: f64,
    pub q_exceeded: bool,
    pub t2_exceeded: bool,
}

impl MonitorStream {
    fn add(&mut self, m: &BatchMonitor, processed: &[f64]) -> RowDistances {
        let z: Vec<f64> = processed
            .iter()
            .zip(&m.reference_mean)
            .zip(&m.reference_scale)
            .map(|((v, mean), scale)| (v - mean) / scale)
            .collect();
        let (q, t2) = m.model.distances(&z, m.defined_t2);
        for (j, v) in processed.iter().enumerate() {
            self.sums[j] += v;
            self.counts[j][bin_of(&m.bin_edges[j], *v)] += 1;
        }
        let row = RowDistances {
            index: self.rows,
            q,
            t2,
            q_exceeded: q > m.q_limit,
            t2_exceeded: t2 > m.t2_limit,
        };
        self.rows += 1;
        self.q_exceeded += usize::from(row.q_exceeded);
        self.t2_exceeded += usize::from(row.t2_exceeded);
        row
    }

    /// Add one raw row (preprocessed with the fitted chain first), with its
    /// group code for the steps that read one.
    pub fn push(
        &mut self,
        monitor: &BatchMonitor,
        row: &[f64],
        group: Option<usize>,
    ) -> Result<RowDistances> {
        let x = Mat::new(1, row.len(), row.to_vec())?;
        let processed = monitor.preprocess(&x, group.as_ref().map(std::slice::from_ref))?;
        Ok(self.add(monitor, processed.row(0)))
    }

    pub fn len(&self) -> usize {
        self.rows
    }

    pub fn is_empty(&self) -> bool {
        self.rows == 0
    }

    /// The batch-level part of `compare` of the rows so far (PSI, mean
    /// shift, flags, bin counts) and how many rows exceeded each limit. With
    /// no rows, PSI and mean shift are NaN.
    pub fn summary(&self, m: &BatchMonitor) -> StreamSummary {
        let n = self.rows;
        let p = m.num_model_features;
        let mut psi_values = vec![f64::NAN; p];
        let mut shift = vec![f64::NAN; p];
        if n > 0 {
            for j in 0..p {
                psi_values[j] = psi(
                    &m.reference_bin_counts[j],
                    &self.counts[j],
                    m.num_samples,
                    n,
                    m.options.pseudo_count,
                );
                shift[j] = (self.sums[j] / n as f64 - m.reference_mean[j]) / m.reference_scale[j];
            }
        }
        StreamSummary {
            samples: n,
            reference_samples: m.num_samples,
            q_exceeded_count: self.q_exceeded,
            t2_exceeded_count: self.t2_exceeded,
            psi_flag: psi_values.iter().any(|v| *v > m.options.psi_threshold),
            psi: psi_values,
            batch_bin_counts: self.counts.clone(),
            mean_shift_flag: shift
                .iter()
                .any(|v| v.abs() > m.options.mean_shift_threshold),
            standardized_mean_shift: shift,
        }
    }
}

/// The batch-level statistics of a stream's rows so far.
#[derive(Clone, Debug, PartialEq)]
pub struct StreamSummary {
    pub samples: usize,
    pub reference_samples: usize,
    /// Rows above the Q and the T² limit.
    pub q_exceeded_count: usize,
    pub t2_exceeded_count: usize,
    pub psi: Vec<f64>,
    pub batch_bin_counts: Vec<Vec<usize>>,
    pub psi_flag: bool,
    pub standardized_mean_shift: Vec<f64>,
    pub mean_shift_flag: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data() -> Mat {
        // BatchMonitorTest data(): rows=(1:16)'; [sin(rows) cos(rows) rows/8 sin(2*rows)].
        let mut v = Vec::new();
        for r in 1..=16 {
            let r = r as f64;
            v.extend([r.sin(), r.cos(), r / 8.0, (2.0 * r).sin()]);
        }
        Mat::new(16, 4, v).unwrap()
    }

    fn options(components: usize) -> BatchMonitorOptions {
        BatchMonitorOptions {
            num_components: components,
            ..Default::default()
        }
    }

    #[test]
    fn identical_batches_have_zero_distribution_and_mean_shift() {
        let x = data();
        let monitor = BatchMonitor::fit(&options(2), &x, None).unwrap();
        let r = monitor.compare(&x).unwrap();
        assert!(r.standardized_mean_shift.iter().all(|v| v.abs() <= 1e-14));
        assert!(r.psi.iter().all(|v| v.abs() <= 1e-14));
        for (a, b) in r.q.iter().zip(&monitor.calibration_q) {
            assert!((a - b).abs() <= 1e-12);
        }
        for (a, b) in r.t2.iter().zip(&monitor.calibration_t2) {
            assert!((a - b).abs() <= 1e-12);
        }
    }

    #[test]
    fn identical_proportions_do_not_drift_when_batch_size_changes() {
        let x = Mat::new(2, 2, vec![0.0, 0.0, 1.0, 1.0]).unwrap();
        let o = BatchMonitorOptions {
            num_components: 1,
            num_bins: 10,
            ..Default::default()
        };
        let monitor = BatchMonitor::fit(&o, &x, None).unwrap();
        let mut big = Vec::new();
        for _ in 0..100 {
            big.extend(&x.data);
        }
        let r = monitor.compare(&Mat::new(200, 2, big).unwrap()).unwrap();
        assert!(r.psi.iter().all(|v| v.abs() <= 1e-14));
        assert!(!r.psi_flag);
        assert!(r.standardized_mean_shift.iter().all(|v| v.abs() <= 1e-14));
    }

    #[test]
    fn psi_matches_smoothed_two_bin_calculation() {
        let x = Mat::new(8, 1, (1..=8).map(|v| v as f64).collect()).unwrap();
        let o = BatchMonitorOptions {
            num_components: 1,
            num_bins: 2,
            pseudo_count: 0.5,
            ..Default::default()
        };
        let monitor = BatchMonitor::fit(&o, &x, None).unwrap();
        let r = monitor
            .compare(&Mat::new(8, 1, vec![100.0; 8]).unwrap())
            .unwrap();
        let (p, q): ([f64; 2], [f64; 2]) = ([0.5, 0.5], [0.5 / 9.0, 8.5 / 9.0]);
        let expected: f64 = (0..2).map(|k| (q[k] - p[k]) * (q[k] / p[k]).ln()).sum();
        assert!((r.psi[0] - expected).abs() <= 1e-12);
        assert_eq!(r.batch_bin_counts[0], vec![0, 8]);
        assert_eq!(monitor.reference_bin_counts[0], vec![4, 4]);
    }

    #[test]
    fn constant_variables_have_explicit_undefined_t2() {
        let monitor =
            BatchMonitor::fit(&options(1), &Mat::new(8, 2, vec![1.0; 16]).unwrap(), None).unwrap();
        let r = monitor
            .compare(&Mat::new(3, 2, vec![11.0; 6]).unwrap())
            .unwrap();
        assert!(!r.defined_t2);
        assert!(r.t2.iter().all(|v| v.is_nan()));
        assert!(r.mean_shift_flag);
        assert_eq!(r.standardized_mean_shift, vec![10.0, 10.0]);
        assert!(r.psi.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn calibration_threshold_is_stated_order_statistic() {
        let o = BatchMonitorOptions {
            num_components: 1,
            confidence: 0.75,
            limit_method: LimitMethod::Resubstitution,
            ..Default::default()
        };
        let monitor = BatchMonitor::fit(&o, &data(), None).unwrap();
        let mut q = monitor.calibration_q.clone();
        q.sort_by(f64::total_cmp);
        let mut t = monitor.calibration_t2.clone();
        t.sort_by(f64::total_cmp);
        assert_eq!(monitor.q_limit, q[11]);
        assert_eq!(monitor.t2_limit, t[11]);
        assert_eq!(monitor.threshold_method, "empirical-calibration");
    }

    #[test]
    fn degenerate_held_out_fit_does_not_switch_off_t2() {
        let mut v = Vec::new();
        for i in 1..=10 {
            v.extend([i as f64 / 3.0, if i == 1 { 1.0 } else { 0.0 }]);
        }
        let o = BatchMonitorOptions {
            num_components: 2,
            confidence: 0.99,
            ..Default::default()
        };
        let monitor = BatchMonitor::fit(&o, &Mat::new(10, 2, v).unwrap(), None).unwrap();
        assert_eq!(monitor.warnings.len(), 1);
        assert!(monitor.defined_t2);
        assert!(monitor.limit_t2[0].is_nan());
        assert!(monitor.limit_t2[1..].iter().all(|v| v.is_finite()));
        let max = monitor.limit_t2[1..]
            .iter()
            .cloned()
            .fold(f64::MIN, f64::max);
        assert_eq!(monitor.t2_limit, max);
        assert!(monitor.threshold_method.contains("9 of 10"));
        let r = monitor
            .compare(&Mat::new(2, 2, vec![0.0, 0.0, 100.0, 5.0]).unwrap())
            .unwrap();
        assert!(r.t2_exceeded[1]);
    }

    #[test]
    fn too_few_rows_fall_back_to_resubstitution() {
        let x = Mat::new(3, 2, vec![0.0, 0.0, 1.0, 1.0, 2.0, 1.0]).unwrap();
        let monitor = BatchMonitor::fit(&options(2), &x, None).unwrap();
        assert_eq!(monitor.warnings.len(), 1);
        assert_eq!(
            monitor.threshold_method,
            "empirical-calibration (cross-validation fallback)"
        );
        assert_eq!(monitor.limit_q, monitor.calibration_q);
    }

    #[test]
    fn too_many_bins_are_refused_before_allocating() {
        let o = BatchMonitorOptions {
            num_bins: usize::MAX,
            ..Default::default()
        };
        assert_eq!(
            BatchMonitor::fit(&o, &data(), None).unwrap_err().id,
            "patworks:monitoring:TooManyBins"
        );
        let o = BatchMonitorOptions {
            num_bins: MAX_BINS / 2,
            ..Default::default()
        };
        assert_eq!(
            BatchMonitor::fit(&o, &data(), None).unwrap_err().id,
            "patworks:monitoring:TooManyBins"
        );
    }

    #[test]
    fn stream_equals_compare_of_the_rows_so_far() {
        let x = data();
        let monitor = BatchMonitor::fit(&options(2), &x, None).unwrap();
        let mut shifted = x.clone();
        shifted
            .data
            .iter_mut()
            .enumerate()
            .for_each(|(k, v)| *v += 0.1 * k as f64);
        let mut stream = monitor.stream();
        for i in 0..shifted.rows {
            let row = stream.push(&monitor, shifted.row(i), None).unwrap();
            let prefix = monitor
                .compare(&shifted.select_rows(&(0..=i).collect::<Vec<_>>()))
                .unwrap();
            let summary = stream.summary(&monitor);
            assert_eq!(summary.psi, prefix.psi);
            assert_eq!(
                summary.standardized_mean_shift,
                prefix.standardized_mean_shift
            );
            assert_eq!(summary.batch_bin_counts, prefix.batch_bin_counts);
            assert_eq!(
                summary.q_exceeded_count,
                prefix.q_exceeded.iter().filter(|b| **b).count()
            );
            assert_eq!(row.q, prefix.q[i]);
            assert_eq!(row.t2.to_bits(), prefix.t2[i].to_bits());
        }
    }
}
