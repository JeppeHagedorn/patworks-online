//! Challenge a fitted procedure with a controlled instrument disturbance,
//! swept both ways. Port of `patworks.validation.challengeModel` and the
//! decision rule of `patworks.validation.compareChallenges`.
//!
//! The study is split between this module and its caller: a
//! [`ChallengeStudy`] resolves the design (severity grid, axis, required
//! channels, combination) and makes the disturbed copies of the raw spectra;
//! the caller (`web/patworks.js`) predicts each copy with the unchanged
//! fitted model (and scores T² and Q against the model's own limits); then
//! [`ChallengeStudy::summarize`] judges every severity, PATworks' `Summary`,
//! `Boundaries`, `PassingRange` and `MandatoryFailures`.
//!
//! Disturbances, as PATworks applies them, in the physical order broadening,
//! shift, gain, offset, tilt, noise (a component of size 0 is skipped, so
//! severity 0 is the raw spectra):
//!
//! - broadening of FWHM s: `x_s(a_j) = sum_k w_jk x(a_k)`, w proportional to
//!   a Gaussian of sigma `s / (2 sqrt(2 ln 2))` times the width of channel k,
//!   truncated at 8 sigma and renormalised to unit sum (cut at the axis ends,
//!   no wrap-around); a channel with more than 0.1 % of its continuous kernel
//!   outside the axis is an edge channel;
//! - shift s: the value at axis a is the spectrum interpolated linearly at
//!   a - s; a channel whose source lies outside the axis is lost (never
//!   extrapolated): a lost required channel makes the severity an
//!   abstention (or an error, `EdgePolicy="error"`), a lost channel that is
//!   not required keeps its undisturbed value;
//! - gain `X (1 + s)`, offset `X + s`, tilt `X + s z` (z from -1 at the lower
//!   to +1 at the upper axis end);
//! - noise of SD s, and detector noise `NoiseSD` at every size.
//!
//! Random draws. PATworks draws repeat r's detector noise from substream
//! 2r - 1 and its noise component from substream 2r of a local `mrg32k3a`
//! stream, with MATLAB's `randn`. Neither can be reproduced here. This port
//! uses one `mt19937ar` stream (`RandStream('mt19937ar', Seed=seed)`) cut
//! into consecutive blocks of n x p standard normals (block b = PATworks'
//! substream b, filled column-major as MATLAB fills a matrix), each normal
//! the inverse normal CDF of one `rand` draw (a draw of exactly 0 is read as
//! 2^-54). The properties PATworks documents hold (the same draws at every
//! severity, so the grid order changes nothing; repeat 1 is the
//! single-repeat study), but the numbers are not MATLAB's.

use crate::erfc::erfc;
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::sort::sort_f64;
use crate::specfun::norm_ppf;

/// The components in the order they are applied.
pub const COMPONENTS: [&str; 6] = ["broadening", "shift", "gain", "offset", "tilt", "noise"];
const BROADENING: usize = 0;
const SHIFT: usize = 1;
const GAIN: usize = 2;
const OFFSET: usize = 3;
const TILT: usize = 4;
const NOISE: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Criterion {
    MaxAbsChange,
    MaxRmsep,
}

#[derive(Clone, Debug)]
pub struct ChallengeOptions {
    /// The criterion's limit (required, positive).
    pub limit: f64,
    pub criterion: Criterion,
    /// One reference per row (NaN = none), or none.
    pub y: Option<Vec<f64>>,
    /// One value per channel, strictly monotonic for axis-based components.
    pub axis: Vec<f64>,
    /// Required channels (all when none).
    pub required: Option<Vec<bool>>,
    pub edge_policy_error: bool,
    /// [low, high] with low <= 0 <= high, or none (the whole grid).
    pub mandatory: Option<[f64; 2]>,
    pub min_coverage: f64,
    pub noise_sd: f64,
    pub seed: u32,
    /// "combined" only: (component, size per unit severity).
    pub combination: Vec<(String, f64)>,
    pub num_repeats: usize,
    pub repeat_quantile: f64,
}

fn err(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// The study: everything that defines it, and the noise stream.
pub struct ChallengeStudy {
    x: Mat,
    pub kind: String,
    /// Size of each component per unit severity, in [`COMPONENTS`] order.
    pub coefficients: [f64; 6],
    pub axis: Vec<f64>,
    pub required: Vec<bool>,
    /// Sorted distinct severities with 0.
    pub grid: Vec<f64>,
    pub nominal_added: bool,
    pub nominal_index: usize,
    pub mandatory: [f64; 2],
    pub options: ChallengeOptions,
    tilt_grid: Vec<f64>,
    /// Per severity: channels without support, broadening edge channels.
    pub lost: Vec<Vec<usize>>,
    pub edge: Vec<Vec<usize>>,
    pub lost_required: Vec<usize>,
    /// Repeats that are computed: all with a random element, else 1.
    pub computed_repeats: usize,
    stream: Mt19937,
    /// Repeat whose blocks are held (0: none yet).
    current_repeat: usize,
    detector: Vec<f64>,
    component: Vec<f64>,
}

/// A standard normal from one `rand` draw.
fn normal(stream: &mut Mt19937) -> f64 {
    let u = stream.rand();
    norm_ppf(if u == 0.0 { 2f64.powi(-54) } else { u })
}

impl ChallengeStudy {
    /// Resolve the design of `challengeModel(MODEL, X, kind, severity, ...)`.
    pub fn new(x: &Mat, kind: &str, severity: &[f64], options: ChallengeOptions) -> Result<Self> {
        let (n, p) = (x.rows, x.cols);
        if n == 0 || p == 0 || !x.is_finite() {
            return Err(err(
                "MATLAB:validators:mustBeFinite",
                "X must be a nonempty matrix of finite numbers.",
            ));
        }
        if !(options.limit.is_finite() && options.limit > 0.0) {
            return Err(err(
                "patworks:validation:InvalidLimit",
                "Give the prespecified criterion limit as Limit=L, a positive finite number.",
            ));
        }
        if severity.is_empty() || severity.iter().any(|v| !v.is_finite()) {
            return Err(err(
                "MATLAB:validators:mustBeFinite",
                "SEVERITY must be a nonempty vector of finite numbers.",
            ));
        }
        if !COMPONENTS.contains(&kind) && kind != "combined" {
            return Err(err(
                "MATLAB:validators:mustBeMember",
                format!("DISTURBANCE must be shift, gain, offset, tilt, broadening, noise or combined; got \"{kind}\"."),
            ));
        }
        if !(options.min_coverage >= 0.0 && options.min_coverage <= 1.0) {
            return Err(err(
                "MATLAB:validators:mustBeLessThanOrEqual",
                "MinCoverage must lie from 0 to 1.",
            ));
        }
        if !(options.noise_sd.is_finite() && options.noise_sd >= 0.0) {
            return Err(err(
                "MATLAB:validators:mustBeNonnegative",
                "NoiseSD must be a finite number of at least 0.",
            ));
        }
        if options.num_repeats < 1 {
            return Err(err(
                "MATLAB:validators:mustBePositive",
                "NumRepeats must be a whole number of at least 1.",
            ));
        }
        if !(options.repeat_quantile > 0.0 && options.repeat_quantile <= 1.0) {
            return Err(err(
                "MATLAB:validators:mustBeLessThanOrEqual",
                "RepeatQuantile must lie in (0, 1].",
            ));
        }
        // Combination.
        let mut coefficients = [0.0; 6];
        if kind != "combined" {
            if !options.combination.is_empty() {
                return Err(err(
                    "patworks:validation:InvalidCombination",
                    format!("Combination applies only to the \"combined\" disturbance, not to \"{kind}\"."),
                ));
            }
            coefficients[COMPONENTS.iter().position(|c| *c == kind).unwrap()] = 1.0;
        } else {
            if options.combination.is_empty() {
                return Err(err(
                    "patworks:validation:InvalidCombination",
                    format!("A \"combined\" disturbance needs Combination=struct(name, coefficient, ...) with names from {}.", COMPONENTS.join(", ")),
                ));
            }
            let unknown: Vec<&str> = options
                .combination
                .iter()
                .map(|(name, _)| name.as_str())
                .filter(|name| !COMPONENTS.contains(name))
                .collect();
            if !unknown.is_empty() {
                return Err(err(
                    "patworks:validation:InvalidCombination",
                    format!(
                        "Unknown Combination component(s) {}; use {}.",
                        unknown.join(", "),
                        COMPONENTS.join(", ")
                    ),
                ));
            }
            for (name, value) in &options.combination {
                if !value.is_finite() {
                    return Err(err(
                        "patworks:validation:InvalidCombination",
                        format!("Combination.{name} must be a real, finite numeric scalar (its size per unit severity)."),
                    ));
                }
                coefficients[COMPONENTS.iter().position(|c| c == name).unwrap()] = *value;
            }
        }
        // Axis.
        if options.axis.len() != p {
            return Err(err(
                "patworks:validation:AxisMismatch",
                format!(
                    "Axis length ({}) must match spectral width ({p}).",
                    options.axis.len()
                ),
            ));
        }
        if options.axis.iter().any(|v| !v.is_finite()) {
            return Err(err(
                "MATLAB:validators:mustBeFinite",
                "Axis must be finite.",
            ));
        }
        let axis = options.axis.clone();
        let uses: Vec<&str> = [BROADENING, SHIFT, TILT]
            .iter()
            .filter(|&&c| coefficients[c] != 0.0)
            .map(|&c| COMPONENTS[c])
            .collect();
        if !uses.is_empty() {
            let up = axis.windows(2).all(|w| w[1] > w[0]);
            let down = axis.windows(2).all(|w| w[1] < w[0]);
            if p < 2 || !(up || down) {
                return Err(err(
                    "patworks:validation:UnsupportedAxis",
                    format!("A {} needs a strictly increasing or decreasing axis of at least two channels; this axis has repeated or unordered values.", uses.join(" and ")),
                ));
            }
        }
        // Required channels.
        let required = match &options.required {
            None => vec![true; p],
            Some(mask) => {
                if mask.len() != p {
                    return Err(err(
                        "patworks:validation:InvalidRequiredChannels",
                        format!("RequiredChannels must be channel indices in 1..{p} or a logical mask of {p} channels."),
                    ));
                }
                mask.clone()
            }
        };
        if !required.iter().any(|&r| r) {
            return Err(err(
                "patworks:validation:InvalidRequiredChannels",
                "RequiredChannels must name at least one channel.",
            ));
        }
        // Grid.
        let mut grid = severity.to_vec();
        let nominal_added = !grid.iter().any(|&v| v == 0.0);
        if nominal_added {
            grid.push(0.0);
        }
        sort_f64(&mut grid);
        grid.dedup_by(|a, b| a == b);
        for v in grid.iter_mut() {
            if *v == 0.0 {
                *v = 0.0; // -0 is 0
            }
        }
        if grid.iter().any(|g| coefficients[GAIN] * g <= -1.0) {
            return Err(err(
                "patworks:validation:InvalidSeverity",
                "A gain of size g scales X by 1+g, so every gain size must be greater than -1.",
            ));
        }
        if grid.iter().any(|g| coefficients[BROADENING] * g < 0.0) {
            return Err(err(
                "patworks:validation:InvalidSeverity",
                "A broadening size is the FWHM of the instrument line shape, so it must be nonnegative: give severities of one sign.",
            ));
        }
        if grid.iter().any(|g| coefficients[NOISE] * g < 0.0) {
            return Err(err(
                "patworks:validation:InvalidSeverity",
                "A noise size is a standard deviation, so it must be nonnegative: give severities of one sign.",
            ));
        }
        let nominal_index = grid.iter().position(|&g| g == 0.0).unwrap();
        // References.
        if let Some(y) = &options.y {
            if y.len() != n {
                return Err(err(
                    "patworks:validation:ResponseMismatch",
                    format!(
                        "Y must have one reference per row of X ({n}), got {} values.",
                        y.len()
                    ),
                ));
            }
        }
        let has_reference = options
            .y
            .as_ref()
            .is_some_and(|y| y.iter().any(|v| v.is_finite()));
        if options.criterion == Criterion::MaxRmsep && !has_reference {
            return Err(err(
                "patworks:validation:MissingReferences",
                "Criterion=\"MaxRMSEP\" needs finite references: pass Y= with at least one finite value.",
            ));
        }
        let mandatory = match options.mandatory {
            None => [f64::NEG_INFINITY, f64::INFINITY],
            Some([low, high]) => {
                if low.is_nan() || high.is_nan() || low > 0.0 || high < 0.0 {
                    return Err(err(
                        "patworks:validation:InvalidMandatoryRange",
                        "MandatoryRange must be [low high] with low <= 0 <= high.",
                    ));
                }
                [low, high]
            }
        };
        let mut tilt_grid = vec![0.0; p];
        if coefficients[TILT] != 0.0 {
            let low = axis.iter().copied().fold(f64::INFINITY, f64::min);
            let high = axis.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            for (t, a) in tilt_grid.iter_mut().zip(&axis) {
                *t = (a - (low + high) / 2.0) / ((high - low) / 2.0);
            }
        }
        let stochastic = options.noise_sd > 0.0 || coefficients[NOISE] != 0.0;
        let computed_repeats = if stochastic { options.num_repeats } else { 1 };
        let mut study = ChallengeStudy {
            x: x.clone(),
            kind: kind.to_string(),
            coefficients,
            axis,
            required,
            grid,
            nominal_added,
            nominal_index,
            mandatory,
            stream: Mt19937::matlab(options.seed),
            options,
            tilt_grid,
            lost: Vec::new(),
            edge: Vec::new(),
            lost_required: Vec::new(),
            computed_repeats,
            current_repeat: 0,
            detector: Vec::new(),
            component: Vec::new(),
        };
        // Lost and edge channels of every severity (they do not depend on
        // the data), and the edge policy, in grid order as PATworks raises it.
        for k in 0..study.grid.len() {
            let sizes = study.sizes(k);
            let lost = if sizes[SHIFT] != 0.0 {
                study.lost_channels(sizes[SHIFT])
            } else {
                vec![false; p]
            };
            let edge = if sizes[BROADENING] != 0.0 {
                study.edge_channels(sizes[BROADENING])
            } else {
                vec![false; p]
            };
            let lost_required = (0..p).filter(|&j| lost[j] && study.required[j]).count();
            if lost_required > 0 && study.options.edge_policy_error {
                return Err(err(
                    "patworks:validation:UnsupportedAxis",
                    format!("The shift at severity {} loses {lost_required} required channel(s) at the edge of the measured axis; there is no support to interpolate from. Narrow the severity grid, declare fewer RequiredChannels or use EdgePolicy=\"abstain\".", study.grid[k]),
                ));
            }
            study.lost.push((0..p).filter(|&j| lost[j]).collect());
            study.edge.push((0..p).filter(|&j| edge[j]).collect());
            study.lost_required.push(lost_required);
        }
        Ok(study)
    }

    pub fn rows(&self) -> usize {
        self.x.rows
    }

    pub fn cols(&self) -> usize {
        self.x.cols
    }

    /// Component sizes at severity `k`.
    pub fn sizes(&self, k: usize) -> [f64; 6] {
        let mut s = self.coefficients;
        s.iter_mut().for_each(|c| *c *= self.grid[k]);
        s
    }

    /// Whether every row of severity `k` abstains (a lost required channel).
    pub fn abstains(&self, k: usize) -> bool {
        self.lost_required[k] > 0
    }

    /// The probe of the required-channel check: every channel outside the
    /// required ones replaced by `x + 1 + |x|`; None when all are required.
    pub fn probe(&self) -> Option<Mat> {
        if self.required.iter().all(|&r| r) {
            return None;
        }
        let mut probe = self.x.clone();
        for i in 0..probe.rows {
            for (j, v) in probe.row_mut(i).iter_mut().enumerate() {
                if !self.required[j] {
                    *v = *v + 1.0 + v.abs();
                }
            }
        }
        Some(probe)
    }

    fn lost_channels(&self, shift: f64) -> Vec<bool> {
        let low = self.axis.iter().copied().fold(f64::INFINITY, f64::min);
        let high = self.axis.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        self.axis
            .iter()
            .map(|a| {
                let source = a - shift;
                source < low || source > high
            })
            .collect()
    }

    fn edge_channels(&self, fwhm: f64) -> Vec<bool> {
        let sigma = fwhm / (2.0 * (2.0 * 2f64.ln()).sqrt());
        let low = self.axis.iter().copied().fold(f64::INFINITY, f64::min);
        let high = self.axis.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let r2 = sigma * 2f64.sqrt();
        self.axis
            .iter()
            .map(|a| 0.5 * erfc((a - low) / r2) + 0.5 * erfc((high - a) / r2) > 1e-3)
            .collect()
    }

    fn broaden(&self, x: &Mat, fwhm: f64) -> Mat {
        let a = &self.axis;
        let p = a.len();
        let sigma = fwhm / (2.0 * (2.0 * 2f64.ln()).sqrt());
        let spacing: Vec<f64> = a.windows(2).map(|w| (w[1] - w[0]).abs()).collect();
        let widths: Vec<f64> = (0..p)
            .map(|j| {
                let left = if j == 0 { spacing[0] } else { spacing[j - 1] };
                let right = if j == p - 1 {
                    spacing[p - 2]
                } else {
                    spacing[j]
                };
                (left + right) / 2.0
            })
            .collect();
        let radius = 8.0 * sigma;
        let kernels: Vec<Vec<(usize, f64)>> = (0..p)
            .map(|j| {
                let near: Vec<usize> = (0..p).filter(|&k| (a[k] - a[j]).abs() <= radius).collect();
                let w: Vec<f64> = near
                    .iter()
                    .map(|&k| (-(a[k] - a[j]).powi(2) / (2.0 * sigma * sigma)).exp() * widths[k])
                    .collect();
                let total: f64 = w.iter().sum();
                near.into_iter()
                    .zip(w)
                    .map(|(k, v)| (k, v / total))
                    .collect()
            })
            .collect();
        let mut out = Mat::zeros(x.rows, p);
        for i in 0..x.rows {
            let row = x.row(i);
            for (j, kernel) in kernels.iter().enumerate() {
                out.data[i * p + j] = kernel.iter().map(|(k, w)| row[*k] * w).sum();
            }
        }
        out
    }

    fn shift(&self, x: &Mat, s: f64) -> Mat {
        let p = self.axis.len();
        let mut order: Vec<usize> = (0..p).collect();
        crate::sort::sort_by_f64_keys(&mut order, &self.axis);
        let sorted: Vec<f64> = order.iter().map(|&j| self.axis[j]).collect();
        let (low, high) = (sorted[0], sorted[p - 1]);
        // Interval and weight of each channel's source position.
        let plan: Vec<Option<(usize, usize, f64)>> = self
            .axis
            .iter()
            .map(|a| {
                let source = a - s;
                if source < low || source > high {
                    return None;
                }
                let mut k = sorted.partition_point(|v| *v <= source);
                k = k.clamp(1, p - 1);
                let (x0, x1) = (sorted[k - 1], sorted[k]);
                Some((order[k - 1], order[k], (source - x0) / (x1 - x0)))
            })
            .collect();
        let mut out = Mat::zeros(x.rows, p);
        for i in 0..x.rows {
            let row = x.row(i);
            for (j, slot) in plan.iter().enumerate() {
                out.data[i * p + j] = match slot {
                    None => f64::NAN,
                    Some((k0, k1, t)) => row[*k0] + (row[*k1] - row[*k0]) * t,
                };
            }
        }
        out
    }

    /// Hold the noise blocks of repeat `r` (1-based). Repeats must be
    /// visited in increasing order (each block is drawn once, in turn).
    fn advance_to(&mut self, r: usize) -> Result<()> {
        if r < self.current_repeat {
            return Err(err(
                "patworks:validation:RepeatOrder",
                "Repeats must be disturbed in increasing order.",
            ));
        }
        let count = self.x.rows * self.x.cols;
        let (want_detector, want_component) =
            (self.options.noise_sd > 0.0, self.coefficients[NOISE] != 0.0);
        while self.current_repeat < r {
            self.current_repeat += 1;
            let keep = self.current_repeat == r;
            // Block 2r - 1: detector noise; block 2r: the noise component.
            for (wanted, block) in [(want_detector, 0), (want_component, 1)] {
                let mut values = Vec::new();
                if keep && wanted {
                    values = (0..count).map(|_| normal(&mut self.stream)).collect();
                } else {
                    for _ in 0..count {
                        self.stream.rand();
                    }
                }
                if keep {
                    if block == 0 {
                        self.detector = values;
                    } else {
                        self.component = values;
                    }
                }
            }
        }
        Ok(())
    }

    /// The disturbed raw spectra of severity `k` (0-based) and repeat `r`
    /// (1-based, at most `computed_repeats`), ready to predict.
    pub fn disturbed(&mut self, k: usize, r: usize) -> Result<Mat> {
        if k >= self.grid.len() || r < 1 || r > self.computed_repeats {
            return Err(err(
                "patworks:validation:InvalidIndex",
                "No such severity or repeat.",
            ));
        }
        self.advance_to(r)?;
        let sizes = self.sizes(k);
        let (n, p) = (self.x.rows, self.x.cols);
        let mut xs = self.x.clone();
        if sizes[BROADENING] != 0.0 {
            xs = self.broaden(&xs, sizes[BROADENING]);
        }
        if sizes[SHIFT] != 0.0 {
            xs = self.shift(&xs, sizes[SHIFT]);
        }
        if sizes[GAIN] != 0.0 {
            xs.data.iter_mut().for_each(|v| *v *= 1.0 + sizes[GAIN]);
        }
        if sizes[OFFSET] != 0.0 {
            xs.data.iter_mut().for_each(|v| *v += sizes[OFFSET]);
        }
        if sizes[TILT] != 0.0 {
            for i in 0..n {
                for (v, t) in xs.row_mut(i).iter_mut().zip(&self.tilt_grid) {
                    *v += sizes[TILT] * t;
                }
            }
        }
        // Block values are column-major (MATLAB's randn(stream, n, p)).
        if sizes[NOISE] != 0.0 {
            for i in 0..n {
                for j in 0..p {
                    xs.data[i * p + j] += sizes[NOISE] * self.component[j * n + i];
                }
            }
        }
        for &j in &self.lost[k] {
            if !self.required[j] {
                for i in 0..n {
                    xs.data[i * p + j] = self.x.data[i * p + j];
                }
            }
        }
        if self.options.noise_sd > 0.0 {
            for i in 0..n {
                for j in 0..p {
                    xs.data[i * p + j] += self.options.noise_sd * self.detector[j * n + i];
                }
            }
        }
        Ok(xs)
    }

    /// PATworks' `fingerprint`: size and weighted sums of X.
    pub fn fingerprint(&self) -> [f64; 5] {
        let (n, p) = (self.x.rows, self.x.cols);
        let total = (n * p) as f64;
        let (mut s, mut s2, mut sw) = (0.0, 0.0, 0.0);
        for j in 0..p {
            for i in 0..n {
                let v = self.x.data[i * p + j];
                s += v;
                s2 += v * v;
                sw += v * ((j * n + i + 1) as f64 / total);
            }
        }
        [n as f64, p as f64, s, s2, sw]
    }

    /// Judge every severity. `original`: n predictions of the undisturbed
    /// X; `challenged`: (severity, repeat, row) predictions, index
    /// `(k * R + r) * n + i` with R the repeats asked for (NaN where
    /// abstained); `diagnostics`: (T², Q, T² limit, Q limit) in the same
    /// layout, when the model's limits are available.
    pub fn summarize(
        &self,
        original: &[f64],
        challenged: &[f64],
        diagnostics: Option<(&[f64], &[f64], f64, f64)>,
    ) -> Result<ChallengeResult> {
        let n = self.x.rows;
        let s_count = self.grid.len();
        let r_count = self.options.num_repeats;
        let total = n * s_count * r_count;
        if original.len() != n
            || challenged.len() != total
            || diagnostics.is_some_and(|(t, q, _, _)| t.len() != total || q.len() != total)
        {
            return Err(err(
                "patworks:validation:InvalidResponse",
                "Predictions do not match the study's rows, severities and repeats.",
            ));
        }
        let limit = self.options.limit;
        let y = self.options.y.as_deref();
        let has_ref = |i: usize| y.is_some_and(|y| y[i].is_finite());
        let at = |k: usize, r: usize, i: usize| (k * r_count + r) * n + i;
        let mut summary = Vec::with_capacity(s_count);
        let mut repeat_criterion = vec![f64::NAN; s_count * r_count];
        let mut failed_sample = vec![false; total];
        let mut alarm = vec![false; total];
        for k in 0..s_count {
            let evaluated = !self.abstains(k);
            let mut row = SeverityRow {
                severity: self.grid[k],
                num_samples: n,
                num_repeats: r_count,
                lost_channels: self.lost[k].len(),
                lost_required_channels: self.lost_required[k],
                edge_channels: self.edge[k].len(),
                bias: f64::NAN,
                rmsep: f64::NAN,
                num_alarms: f64::NAN,
                num_t2_alarms: f64::NAN,
                num_q_alarms: f64::NAN,
                num_silent_failures: f64::NAN,
                ..SeverityRow::default()
            };
            let (mut num_eval, mut num_pred, mut num_ref) = (0usize, 0usize, 0usize);
            let (mut change_sum, mut change_count) = (0.0, 0usize);
            let (mut max_abs, mut worst) = (f64::NAN, 0usize);
            let mut errors = Vec::new();
            let (mut alarms, mut t2_alarms, mut q_alarms, mut silent, mut failed) = (0, 0, 0, 0, 0);
            // Linear order of MATLAB's change(:, k, :): rows fastest, then repeats.
            for r in 0..r_count {
                let mut repeat_values = Vec::new();
                for i in 0..n {
                    let idx = at(k, r, i);
                    if !evaluated {
                        continue;
                    }
                    num_eval += 1;
                    let value = challenged[idx];
                    let covered = value.is_finite();
                    let change = value - original[i];
                    let residual = y.map_or(f64::NAN, |y| value - y[i]);
                    let fails = !covered
                        || match self.options.criterion {
                            Criterion::MaxAbsChange => change.abs() > limit,
                            Criterion::MaxRmsep => has_ref(i) && residual.abs() > limit,
                        };
                    failed_sample[idx] = fails;
                    failed += usize::from(fails);
                    if let Some((t2, q, t2_limit, q_limit)) = diagnostics {
                        let (t2_high, q_high) = (t2[idx] > t2_limit, q[idx] > q_limit);
                        alarm[idx] = t2_high || q_high;
                        alarms += usize::from(alarm[idx]);
                        t2_alarms += usize::from(t2_high);
                        q_alarms += usize::from(q_high);
                        silent += usize::from(fails && !alarm[idx]);
                    }
                    if !covered {
                        continue;
                    }
                    num_pred += 1;
                    change_sum += change;
                    change_count += 1;
                    if max_abs.is_nan() || change.abs() > max_abs {
                        max_abs = change.abs();
                        worst = i + 1;
                    }
                    if has_ref(i) {
                        num_ref += 1;
                        errors.push(residual);
                    }
                    match self.options.criterion {
                        Criterion::MaxAbsChange => repeat_values.push(change.abs()),
                        Criterion::MaxRmsep => {
                            if has_ref(i) {
                                repeat_values.push(residual * residual)
                            }
                        }
                    }
                }
                if !repeat_values.is_empty() {
                    repeat_criterion[k * r_count + r] = match self.options.criterion {
                        Criterion::MaxAbsChange => repeat_values
                            .iter()
                            .copied()
                            .fold(f64::NEG_INFINITY, f64::max),
                        Criterion::MaxRmsep => {
                            (repeat_values.iter().sum::<f64>() / repeat_values.len() as f64).sqrt()
                        }
                    };
                }
            }
            row.num_evaluations = num_eval;
            row.num_predicted = num_pred;
            row.num_non_finite = num_eval - num_pred;
            row.num_abstained = n - num_eval / r_count;
            row.coverage = num_pred as f64 / (n * r_count) as f64;
            row.num_with_reference = num_ref;
            row.mean_change = if change_count > 0 {
                change_sum / change_count as f64
            } else {
                f64::NAN
            };
            row.max_abs_change = max_abs;
            row.worst_sample = if max_abs.is_nan() {
                f64::NAN
            } else {
                worst as f64
            };
            if !errors.is_empty() {
                let m = errors.len() as f64;
                row.bias = errors.iter().sum::<f64>() / m;
                row.rmsep = (errors.iter().map(|e| e * e).sum::<f64>() / m).sqrt();
            }
            let (mean, upper) = repeat_summary(
                &repeat_criterion[k * r_count..(k + 1) * r_count],
                self.options.repeat_quantile,
            );
            row.criterion_mean = mean;
            row.criterion_upper = upper;
            row.criterion_value = upper;
            row.num_failed_samples = failed;
            let mut reasons = Vec::new();
            if upper > limit {
                reasons.push("criterion");
            }
            if row.coverage < self.options.min_coverage {
                reasons.push("coverage");
            }
            if row.num_non_finite > 0 {
                reasons.push("non-finite prediction");
            }
            if !reasons.is_empty() {
                row.status = "fail";
                row.failure_reason = reasons.join(", ");
            } else if upper.is_nan() {
                row.status = "unevaluated";
                row.failure_reason = "no prediction to judge".into();
            } else {
                row.status = "pass";
            }
            if diagnostics.is_some() {
                row.num_alarms = alarms as f64;
                row.num_t2_alarms = t2_alarms as f64;
                row.num_q_alarms = q_alarms as f64;
                row.num_silent_failures = silent as f64;
            }
            row.detection = if failed == 0 {
                ""
            } else if diagnostics.is_none() {
                "not assessed"
            } else if silent == failed {
                "silent"
            } else if silent > 0 {
                "partly silent"
            } else {
                "detected"
            };
            let ne = num_eval as f64;
            row.failure_rate = failed as f64 / ne;
            row.alarm_rate = row.num_alarms / ne;
            row.t2_alarm_rate = row.num_t2_alarms / ne;
            row.q_alarm_rate = row.num_q_alarms / ne;
            summary.push(row);
        }
        let statuses: Vec<&str> = summary.iter().map(|r| r.status).collect();
        let boundaries = boundary_table(&self.grid, &statuses, self.nominal_index);
        let passing_range = [boundaries[0].last_passing, boundaries[1].last_passing];
        let mandatory_failures: Vec<f64> = (0..s_count)
            .filter(|&k| {
                self.grid[k] >= self.mandatory[0]
                    && self.grid[k] <= self.mandatory[1]
                    && statuses[k] != "pass"
            })
            .map(|k| self.grid[k])
            .collect();
        let mut identity = f64::NAN;
        for r in 0..r_count {
            for i in 0..n {
                let d = (challenged[at(self.nominal_index, r, i)] - original[i]).abs();
                if !d.is_nan() && (identity.is_nan() || d > identity) {
                    identity = d;
                }
            }
        }
        Ok(ChallengeResult {
            qualified: mandatory_failures.is_empty(),
            summary,
            boundaries,
            passing_range,
            mandatory_failures,
            repeat_criterion,
            failed_sample,
            alarm,
            nominal_identity_error: identity,
        })
    }
}

/// One row of PATworks' `Summary`.
#[derive(Clone, Debug, Default)]
pub struct SeverityRow {
    pub severity: f64,
    /// "pass", "fail" or "unevaluated".
    pub status: &'static str,
    pub failure_reason: String,
    pub num_samples: usize,
    pub num_predicted: usize,
    pub num_abstained: usize,
    pub num_non_finite: usize,
    pub coverage: f64,
    pub lost_channels: usize,
    pub lost_required_channels: usize,
    pub num_with_reference: usize,
    pub bias: f64,
    pub rmsep: f64,
    pub mean_change: f64,
    pub max_abs_change: f64,
    /// 1-based row of the largest |change| (NaN when nothing was predicted).
    pub worst_sample: f64,
    pub criterion_value: f64,
    pub num_failed_samples: usize,
    /// NaN without diagnostics.
    pub num_alarms: f64,
    pub num_t2_alarms: f64,
    pub num_q_alarms: f64,
    pub num_silent_failures: f64,
    /// "", "not assessed", "silent", "partly silent" or "detected".
    pub detection: &'static str,
    pub num_repeats: usize,
    pub num_evaluations: usize,
    pub criterion_mean: f64,
    pub criterion_upper: f64,
    pub edge_channels: usize,
    pub failure_rate: f64,
    pub alarm_rate: f64,
    pub t2_alarm_rate: f64,
    pub q_alarm_rate: f64,
}

/// One row of PATworks' `Boundaries` ("lower", then "upper").
#[derive(Clone, Debug)]
pub struct Boundary {
    pub tested: bool,
    pub last_passing: f64,
    pub first_failing: f64,
    pub resolved: bool,
    pub tested_extreme: f64,
    pub passes_beyond_failure: usize,
    /// "nominal-fails", "unresolved", "untested", "fails", "unevaluated":
    /// the caller writes PATworks' Interpretation sentence from it.
    pub interpretation: &'static str,
}

#[derive(Clone, Debug)]
pub struct ChallengeResult {
    pub summary: Vec<SeverityRow>,
    pub boundaries: [Boundary; 2],
    pub passing_range: [f64; 2],
    pub qualified: bool,
    pub mandatory_failures: Vec<f64>,
    /// S x R criterion per repeat.
    pub repeat_criterion: Vec<f64>,
    /// Same layout as the predictions.
    pub failed_sample: Vec<bool>,
    pub alarm: Vec<bool>,
    pub nominal_identity_error: f64,
}

/// Mean and the ceil(q m)-th smallest of the non-NaN values.
fn repeat_summary(values: &[f64], quantile: f64) -> (f64, f64) {
    let mut v: Vec<f64> = values.iter().copied().filter(|x| !x.is_nan()).collect();
    if v.is_empty() {
        return (f64::NAN, f64::NAN);
    }
    sort_f64(&mut v);
    let mean = v.iter().sum::<f64>() / v.len() as f64;
    let position = ((quantile * v.len() as f64 - 1e-9).ceil() as usize).max(1);
    (mean, v[position - 1])
}

fn boundary_table(grid: &[f64], status: &[&str], nominal: usize) -> [Boundary; 2] {
    let passes: Vec<bool> = status.iter().map(|s| *s == "pass").collect();
    let sides: [Vec<usize>; 2] = [
        (0..nominal).rev().collect(),
        (nominal + 1..grid.len()).collect(),
    ];
    sides.map(|steps| {
        let tested = !steps.is_empty();
        let extreme = steps.last().map_or(0.0, |&k| grid[k]);
        let mut b = Boundary {
            tested,
            last_passing: f64::NAN,
            first_failing: f64::NAN,
            resolved: false,
            tested_extreme: extreme,
            passes_beyond_failure: 0,
            interpretation: "",
        };
        if !passes[nominal] {
            b.first_failing = 0.0;
            b.resolved = true;
            b.interpretation = "nominal-fails";
            return b;
        }
        b.last_passing = 0.0;
        match steps.iter().position(|&k| !passes[k]) {
            None => {
                if tested {
                    b.last_passing = extreme;
                    b.interpretation = "unresolved";
                } else {
                    b.interpretation = "untested";
                }
            }
            Some(at) => {
                b.resolved = true;
                b.first_failing = grid[steps[at]];
                if at > 0 {
                    b.last_passing = grid[steps[at - 1]];
                }
                b.passes_beyond_failure = steps[at + 1..].iter().filter(|&&k| passes[k]).count();
                b.interpretation = if status[steps[at]] == "unevaluated" {
                    "unevaluated"
                } else {
                    "fails"
                };
            }
        }
        b
    })
}

/// One procedure's part of `compareChallenges`.
#[derive(Clone, Debug)]
pub struct ProcedureInput {
    pub statuses: Vec<String>,
    pub nominal_rmsep: f64,
    pub nominal_coverage: f64,
    pub passing_range: [f64; 2],
}

#[derive(Clone, Debug)]
pub struct ProcedureRow {
    pub qualified: bool,
    pub mandatory_tested: usize,
    pub mandatory_passed: usize,
    /// The non-pass severity in the mandatory range closest to nominal (NaN: none).
    pub first_mandatory_failure: f64,
    pub nominal_rmsep: f64,
    pub nominal_coverage: f64,
    pub lower_passing: f64,
    pub upper_passing: f64,
    pub rank: f64,
}

/// compareChallenges' rule: a procedure that does not pass every severity in
/// the mandatory range is disqualified; qualified ones are ordered by
/// nominal RMSEP. Returns the two rows and the recommended procedure (0 or
/// 1; None when none qualifies or they cannot be ordered).
pub fn compare_challenges(
    grid: &[f64],
    mandatory: [f64; 2],
    procedures: [&ProcedureInput; 2],
) -> ([ProcedureRow; 2], Option<usize>) {
    let inside: Vec<bool> = grid
        .iter()
        .map(|g| *g >= mandatory[0] && *g <= mandatory[1])
        .collect();
    let rows = procedures.map(|p| {
        let passes: Vec<bool> = p.statuses.iter().map(|s| s == "pass").collect();
        let tested = inside.iter().filter(|&&m| m).count();
        let passed = (0..grid.len()).filter(|&k| inside[k] && passes[k]).count();
        let mut first = f64::NAN;
        for k in 0..grid.len() {
            if inside[k] && !passes[k] && (first.is_nan() || grid[k].abs() < first.abs()) {
                first = grid[k];
            }
        }
        ProcedureRow {
            qualified: passed == tested,
            mandatory_tested: tested,
            mandatory_passed: passed,
            first_mandatory_failure: first,
            nominal_rmsep: p.nominal_rmsep,
            nominal_coverage: p.nominal_coverage,
            lower_passing: p.passing_range[0],
            upper_passing: p.passing_range[1],
            rank: f64::NAN,
        }
    });
    let mut rows = rows;
    let mut recommended = None;
    let (qa, qb) = (rows[0].qualified, rows[1].qualified);
    if qa && qb {
        let (ra, rb) = (rows[0].nominal_rmsep, rows[1].nominal_rmsep);
        if ra.is_finite() && rb.is_finite() {
            rows[0].rank = 1.0 + f64::from(u8::from(ra > rb));
            rows[1].rank = 1.0 + f64::from(u8::from(rb > ra));
            if ra != rb {
                recommended = Some(if ra < rb { 0 } else { 1 });
            }
        } else {
            rows[0].rank = 1.0;
            rows[1].rank = 1.0;
        }
    } else if qa || qb {
        let k = if qa { 0 } else { 1 };
        rows[k].rank = 1.0;
        recommended = Some(k);
    }
    (rows, recommended)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(limit: f64, axis: Vec<f64>) -> ChallengeOptions {
        ChallengeOptions {
            limit,
            criterion: Criterion::MaxAbsChange,
            y: None,
            axis,
            required: None,
            edge_policy_error: false,
            mandatory: None,
            min_coverage: 1.0,
            noise_sd: 0.0,
            seed: 2300,
            combination: Vec::new(),
            num_repeats: 1,
            repeat_quantile: 0.95,
        }
    }

    #[test]
    fn half_channel_shift_is_the_mean_of_neighbours() {
        // ModelChallengeTest.shiftInterpolatesOnTheAxisWithoutExtrapolation
        let x = Mat::new(1, 4, vec![1., 4., 2., 8.]).unwrap();
        let mut study = ChallengeStudy::new(
            &x,
            "shift",
            &[-0.5, 0.5],
            options(100.0, vec![1., 2., 3., 4.]),
        )
        .unwrap();
        assert_eq!(study.grid, vec![-0.5, 0.0, 0.5]);
        let up = study.disturbed(2, 1).unwrap();
        assert!(up.data[0].is_nan());
        assert_eq!(&up.data[1..], &[2.5, 3.0, 5.0]);
        assert_eq!(study.lost, vec![vec![3], vec![], vec![0]]);
    }
}
