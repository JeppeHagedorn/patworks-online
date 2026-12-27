//! `patworks.detection.iterativeTargetDetection` and `applyTargetDetection`:
//! which pixels of a spectral image hold a known material (Gallagher and
//! Watson; Forland, Gallagher and Johnson 2025).
//!
//! Every spectrum x (divided by the sum of its absolute values) is a mixture
//! of `K` directions P of the background, in any amounts, and of the targets,
//! in amounts c of at least 0. The directions are the leading right singular
//! vectors of the background's spectra (the clutter), not centred. With
//! `P` taken off both sides, and with `els-gls` both weighted by what the
//! background varies beside P, c is the constrained least-squares solution.
//!
//! - **Score** of a target: (c - mean) / SD, both of the coefficients that
//!   least squares *without* the bound gives the clutter: a blank varies on
//!   both sides of 0, and cutting it at 0 would halve its SD.
//! - **Q**: the squared length of what is left; its limit is that of Jackson
//!   and Mudholkar for the clutter's (uncentred), or a scaled chi-square where
//!   their formula does not hold.
//! - All pixels begin as clutter. Those with a score above the low threshold
//!   or a Q above the limit leave it, and the fit is repeated until none does.
//!   What a pixel was called in an earlier pass stays: `possible`, `no-call`.
//!
//! The weights are the covariance of the clutter beside P in its own
//! directions, relative to its largest variance and not below 1 /
//! `max_condition` of it: a direction with less counts like one with that.
//!
//! PATworks takes the residual's singular values; here their even power sums
//! come from its cross-product, which is all the limit needs. An image is
//! worked through a few rows at a time, so that it is held once.

use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::{dot, Mat};
use crate::mixture::{solve_rows, BlockSettings};
use crate::outliers::{box_limit, jackson_mudholkar_thetas};
use crate::regressors::linalg::{frobenius, std_vec};
use crate::spectral_distance::spacing;
use crate::svd::svd_econ;
use crate::topsvd::eigenvalue_power_sums_above;

#[derive(Clone, Debug, PartialEq)]
pub struct TargetOptions {
    /// Directions of the background, K.
    pub clutter_components: usize,
    /// "els-gls": weighted by the background's covariance; else "els".
    pub weighted: bool,
    /// The largest condition number of that covariance; 1 gives equal weights.
    pub max_condition: f64,
    /// Scores above these are "possible" and "detected".
    pub low_threshold: f64,
    pub high_threshold: f64,
    /// Of the limit of Q.
    pub confidence: f64,
    pub max_iterations: usize,
}

impl Default for TargetOptions {
    fn default() -> Self {
        TargetOptions {
            clutter_components: 1,
            weighted: true,
            max_condition: 10.0,
            low_threshold: 2.5,
            high_threshold: 5.0,
            confidence: 0.999,
            max_iterations: 10,
        }
    }
}

/// All that scoring a spectrum takes.
#[derive(Clone, Debug)]
pub struct TargetModel {
    /// Targets x bands, each divided by the sum of its absolute values.
    pub targets: Mat,
    /// P, one direction per row.
    pub clutter_basis: Mat,
    /// The directions whose weight is not 1, one per row, and their weights.
    pub whitening_directions: Mat,
    pub whitening_factors: Vec<f64>,
    /// Mean and SD of the clutter's coefficients, per target.
    pub clutter_mean: Vec<f64>,
    pub clutter_sd: Vec<f64>,
    /// The SD, or `coefficient_resolution` where that is more.
    pub score_scale: Vec<f64>,
    /// A coefficient below this is rounding, and detects nothing.
    pub coefficient_resolution: f64,
    /// Of the targets without the background: a small last one says that a
    /// target looks like the background or like the others.
    pub net_singular_values: Vec<f64>,
    pub low_threshold: f64,
    pub high_threshold: f64,
    pub q_limit: f64,
}

/// What a pixel is called; the higher number wins over several targets.
pub const CLUTTER: u8 = 0;
pub const POSSIBLE: u8 = 1;
pub const DETECTED: u8 = 2;
pub const NO_CALL: u8 = 3;
/// Of a pixel that is left out.
pub const EXCLUDED: u8 = 4;

/// An image with its pixels called, one row per pixel.
#[derive(Clone, Debug)]
pub struct Scene {
    /// Row-major pixels x targets.
    pub classes: Vec<u8>,
    /// Over all targets.
    pub pixel_class: Vec<u8>,
    /// Pixels x targets; NaN for a pixel left out, as below.
    pub contributions: Mat,
    pub scores: Mat,
    pub q: Vec<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StopReason {
    Stable,
    InsufficientClutter,
    IterationLimit,
}

/// One pass: pixels in the clutter, those left in it, no-calls so far, limit of Q.
#[derive(Clone, Debug)]
pub struct Pass {
    pub fitted_clutter: usize,
    pub retained_clutter: usize,
    pub no_calls: usize,
    pub q_limit: f64,
}

#[derive(Clone, Debug)]
pub struct TargetDetection {
    pub scene: Scene,
    pub model: TargetModel,
    /// The pixels the model was fitted on.
    pub model_clutter: Vec<bool>,
    pub history: Vec<Pass>,
    /// Whether these are the pixels that are called clutter.
    pub converged: bool,
    pub stop_reason: StopReason,
    /// Whether the last allowed pass still removed pixels, and one more fit followed.
    pub final_refit: bool,
}

/// `x`: one pixel per row, `targets`: one reference spectrum per row, on the
/// same bands. `mask`: the pixels to use (all when None); the others may hold
/// anything.
pub fn iterative_target_detection(
    x: Mat,
    targets: &Mat,
    mask: Option<&[bool]>,
    options: &TargetOptions,
) -> Result<TargetDetection> {
    let o = options;
    let ranges = o.clutter_components > 0
        && o.max_iterations > 0
        && (1.0..f64::INFINITY).contains(&o.max_condition)
        && o.low_threshold > 0.0
        && o.high_threshold.is_finite()
        && o.confidence > 0.5
        && o.confidence < 1.0;
    if !ranges {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "ClutterComponents and MaxIterations must be at least 1, MaxCondition a finite number of at least 1, the thresholds finite and above 0, and Confidence between 0.5 and 1.",
        ));
    }
    if o.high_threshold <= o.low_threshold {
        return Err(Error::new(
            "patworks:detection:InvalidThresholds",
            format!(
                "HighThreshold must exceed LowThreshold; got {} and {}.",
                o.high_threshold, o.low_threshold
            ),
        ));
    }
    same_bands(x.cols, targets.cols)?;
    let count = x.rows;
    let (x, used) = unit_spectra(x, mask)?;
    let k = o.clutter_components;
    if x.cols <= k + targets.rows || x.rows < k + 2 {
        return Err(Error::new(
            "patworks:detection:InsufficientData",
            format!(
                "clutterComponents {k} and {} target{} need at least {} pixels in use and {} variables; there are {} and {}.",
                targets.rows,
                if targets.rows == 1 { "" } else { "s" },
                k + 2,
                k + targets.rows + 1,
                x.rows,
                x.cols
            ),
        ));
    }
    let (targets, _) = unit_spectra(targets.clone(), None)?;

    let n = x.rows;
    let mut clutter = vec![true; n];
    let mut possible = vec![false; n * targets.rows];
    let mut no_call = vec![false; n];
    let mut history = Vec::new();
    let mut stop_reason = StopReason::IterationLimit;
    // What a pass finds is added to what the passes before it found; gives the pixels that stay clutter.
    let mut remember = |calls: &Calls| -> (Vec<bool>, usize) {
        for (all, now) in possible.iter_mut().zip(&calls.possible) {
            *all |= now;
        }
        for (all, now) in no_call.iter_mut().zip(&calls.no_call) {
            *all |= now;
        }
        let stays = (0..n).map(|i| {
            !no_call[i] && !possible[i * targets.rows..(i + 1) * targets.rows].contains(&true)
        });
        (stays.collect(), no_call.iter().filter(|b| **b).count())
    };
    let size = |mask: &[bool]| mask.iter().filter(|b| **b).count();

    let (mut model, mut calls);
    loop {
        (model, calls) = fit_scene(&x, &targets, &clutter, o)?;
        let (next, no_calls) = remember(&calls);
        history.push(Pass {
            fitted_clutter: size(&clutter),
            retained_clutter: size(&next),
            no_calls,
            q_limit: model.q_limit,
        });
        if next == clutter {
            stop_reason = StopReason::Stable;
            break;
        }
        if size(&next) < k + 2 {
            stop_reason = StopReason::InsufficientClutter;
            break;
        }
        clutter = next;
        if history.len() == o.max_iterations {
            break;
        }
    }
    let final_refit = stop_reason == StopReason::IterationLimit;
    if final_refit {
        (model, calls) = fit_scene(&x, &targets, &clutter, o)?;
        remember(&calls);
    }

    let scene = scene_of(count, &used, &calls, &possible, &no_call);
    let mut model_clutter = vec![false; count];
    for (i, inside) in used.iter().zip(&clutter) {
        model_clutter[*i] = *inside;
    }
    let converged = (0..count).all(|i| model_clutter[i] == (scene.pixel_class[i] == CLUTTER));
    if converged {
        stop_reason = StopReason::Stable;
    }
    Ok(TargetDetection {
        scene,
        model,
        model_clutter,
        history,
        converged,
        stop_reason,
        final_refit,
    })
}

/// Call the pixels of a new image with a fitted model, each by itself.
pub fn apply_target_detection(model: &TargetModel, x: Mat, mask: Option<&[bool]>) -> Result<Scene> {
    same_bands(x.cols, model.targets.cols)?;
    let count = x.rows;
    let (x, used) = unit_spectra(x, mask)?;
    let geometry = Geometry::of(model)?;
    let found = geometry.fit(&x, |_, _| {})?;
    let calls = decide(model, found.contributions, found.q);
    Ok(scene_of(
        count,
        &used,
        &calls,
        &calls.possible,
        &calls.no_call,
    ))
}

fn same_bands(spectra: usize, targets: usize) -> Result<()> {
    if spectra == targets {
        return Ok(());
    }
    Err(Error::new(
        "patworks:detection:BandMismatch",
        format!("The spectra have {spectra} bands and the targets {targets}: they must be on the same bands."),
    ))
}

/// The rows in use, each divided by the sum of its absolute values, and where they were.
fn unit_spectra(mut x: Mat, mask: Option<&[bool]>) -> Result<(Mat, Vec<usize>)> {
    if mask.is_some_and(|m| m.len() != x.rows) {
        return Err(Error::new(
            "patworks:detection:InvalidMask",
            format!("Mask must have one entry per pixel, {}.", x.rows),
        ));
    }
    let used: Vec<usize> = (0..x.rows)
        .filter(|i| mask.map_or(true, |m| m[*i]))
        .collect();
    let cols = x.cols;
    for (to, &from) in used.iter().enumerate() {
        x.data
            .copy_within(from * cols..(from + 1) * cols, to * cols);
        let row = x.row_mut(to);
        // Divided by the largest first: the sum of finite numbers can overflow.
        let largest = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        if !row.iter().all(|v| v.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                format!("The spectrum of row {from} (from 0) must hold finite numbers."),
            ));
        }
        if largest == 0.0 {
            return Err(Error::new(
                "patworks:detection:ZeroSpectrum",
                format!("The spectrum of row {from} (from 0) is 0 throughout: it has no shape."),
            ));
        }
        row.iter_mut().for_each(|v| *v /= largest);
        let sum: f64 = row.iter().map(|v| v.abs()).sum();
        row.iter_mut().for_each(|v| *v /= sum);
    }
    x.rows = used.len();
    x.data.truncate(x.rows * cols);
    Ok((x, used))
}

/// What one model says of the rows in use.
struct Calls {
    contributions: Mat,
    scores: Mat,
    q: Vec<f64>,
    possible: Vec<bool>,
    detected: Vec<bool>,
    no_call: Vec<bool>,
}

fn decide(model: &TargetModel, contributions: Mat, q: Vec<f64>) -> Calls {
    let mut scores = contributions.clone();
    for i in 0..scores.rows {
        for (j, v) in scores.row_mut(i).iter_mut().enumerate() {
            *v = (*v - model.clutter_mean[j]) / model.score_scale[j];
        }
    }
    let above = |threshold: f64| -> Vec<bool> {
        contributions
            .data
            .iter()
            .zip(&scores.data)
            .map(|(c, s)| *c > model.coefficient_resolution && *s > threshold)
            .collect()
    };
    Calls {
        possible: above(model.low_threshold),
        detected: above(model.high_threshold),
        no_call: q.iter().map(|q| *q > model.q_limit).collect(),
        contributions,
        scores,
        q,
    }
}

/// The calls at the places of all `count` pixels. `possible` and `no_call` may hold those of earlier passes too.
fn scene_of(
    count: usize,
    used: &[usize],
    calls: &Calls,
    possible: &[bool],
    no_call: &[bool],
) -> Scene {
    let targets = calls.scores.cols;
    let mut nothing = Mat::zeros(count, targets);
    nothing.data.fill(f64::NAN);
    let mut scene = Scene {
        classes: vec![EXCLUDED; count * targets],
        pixel_class: vec![EXCLUDED; count],
        contributions: nothing.clone(),
        scores: nothing,
        q: vec![f64::NAN; count],
    };
    for (row, &i) in used.iter().enumerate() {
        let mut combined = CLUTTER;
        for j in 0..targets {
            let at = row * targets + j;
            let class = if no_call[row] {
                NO_CALL
            } else if calls.detected[at] {
                DETECTED
            } else if possible[at] {
                POSSIBLE
            } else {
                CLUTTER
            };
            scene.classes[i * targets + j] = class;
            combined = combined.max(class);
        }
        scene.pixel_class[i] = combined;
        scene
            .contributions
            .row_mut(i)
            .copy_from_slice(calls.contributions.row(row));
        scene
            .scores
            .row_mut(i)
            .copy_from_slice(calls.scores.row(row));
        scene.q[i] = calls.q[row];
    }
    scene
}

/// One pass: the model of the clutter, and what it says of all rows.
fn fit_scene(
    x: &Mat,
    targets: &Mat,
    clutter: &[bool],
    o: &TargetOptions,
) -> Result<(TargetModel, Calls)> {
    let rows: Vec<usize> = (0..x.rows).filter(|i| clutter[*i]).collect();
    let (s, v) = right_singular(x, &rows);
    let tolerance = rows.len().max(x.cols) as f64 * spacing(s[0]);
    let k = o.clutter_components;
    if s[k - 1] <= tolerance {
        return Err(Error::new(
            "patworks:detection:ClutterRank",
            format!("The spectra of the background have fewer than {k} independent directions: give a smaller clutterComponents."),
        ));
    }
    let basis = directions(&v, 0..k);
    let mut whitening = Mat::zeros(0, x.cols);
    let mut factors = Vec::new();
    if o.weighted && o.max_condition > 1.0 && s.len() > k && s[k] > tolerance {
        // The variances relative to the largest beside P. (The common factor of the weights cancels.)
        let ratios: Vec<f64> = s[k..].iter().map(|v| v / s[k]).collect();
        let kept = ratios
            .iter()
            .take_while(|r| **r > 1.0 / o.max_condition.sqrt())
            .count();
        whitening = directions(&v, k..k + kept);
        factors = ratios[..kept]
            .iter()
            .map(|r| 1.0 / (o.max_condition.sqrt() * r))
            .collect();
    }
    let mut model = TargetModel {
        targets: targets.clone(),
        clutter_basis: basis,
        whitening_directions: whitening,
        whitening_factors: factors,
        clutter_mean: Vec::new(),
        clutter_sd: Vec::new(),
        score_scale: Vec::new(),
        coefficient_resolution: 0.0,
        net_singular_values: Vec::new(),
        low_threshold: o.low_threshold,
        high_threshold: o.high_threshold,
        q_limit: 0.0,
    };
    let geometry = Geometry::of(&model)?;
    let mut moments = Moments::of(rows.len(), x.cols);
    let found = geometry.fit(x, |i, residual| {
        if clutter[i] {
            moments.add(residual);
        }
    })?;

    let net_singular_values = geometry.singular_values;
    let longest = (0..x.rows).fold(0.0f64, |m, i| m.max(dot(x.row(i), x.row(i)).sqrt()));
    let roundoff = 64.0 * targets.rows.max(targets.cols) as f64 * spacing(longest);
    let resolution = roundoff / net_singular_values[targets.rows - 1];
    for j in 0..targets.rows {
        let blank: Vec<f64> = rows.iter().map(|i| found.signed.get(*i, j)).collect();
        let sd = std_vec(&blank);
        model
            .clutter_mean
            .push(blank.iter().sum::<f64>() / blank.len() as f64);
        model.clutter_sd.push(sd);
        model.score_scale.push(sd.max(resolution));
    }
    model.coefficient_resolution = resolution;
    model.net_singular_values = net_singular_values;
    model.q_limit = moments.limit(o.confidence).max(roundoff * roundoff);
    let calls = decide(&model, found.contributions, found.q);
    Ok((model, calls))
}

/// Columns of `v` as rows.
fn directions(v: &Mat, which: std::ops::Range<usize>) -> Mat {
    let data = which.clone().flat_map(|c| v.column(c)).collect();
    Mat {
        rows: which.len(),
        cols: v.rows,
        data,
    }
}

/// Singular values and right singular vectors (columns) of some rows of `x`.
/// More rows than bands are first reduced to their triangular factor, some at
/// a time: it has the same ones.
fn right_singular(x: &Mat, rows: &[usize]) -> (Vec<f64>, Mat) {
    let bands = x.cols;
    let mut factor = Mat::zeros(0, bands);
    for block in rows.chunks(4 * bands) {
        for i in block {
            factor.data.extend_from_slice(x.row(*i));
        }
        factor.rows += block.len();
        if factor.rows > bands {
            let columns: Vec<Vec<f64>> = (0..bands).map(|j| factor.column(j)).collect();
            factor.data = Qr::new(&columns).r_by_rows();
            factor.rows = bands;
        }
    }
    let svd = svd_econ(&factor);
    (svd.s, svd.v)
}

/// The background taken off, and the weights put on.
struct Geometry<'a> {
    model: &'a TargetModel,
    /// The targets after that.
    net: Mat,
    singular_values: Vec<f64>,
    /// Coefficient of a target = this row times a spectrum after that.
    inverse: Mat,
}

/// What [`Geometry::fit`] finds, one row per spectrum.
struct Fitted {
    contributions: Mat,
    /// Without the bound at 0.
    signed: Mat,
    q: Vec<f64>,
}

impl Geometry<'_> {
    fn of(model: &TargetModel) -> Result<Geometry<'_>> {
        let mut net = model.targets.clone();
        let mut along = Vec::new();
        for j in 0..net.rows {
            weigh(model, net.row_mut(j), &mut along);
        }
        let svd = svd_econ(&net);
        let least = svd.s.last().copied().unwrap_or(0.0);
        let tolerance = net.rows.max(net.cols) as f64 * spacing(frobenius(&model.targets));
        if svd.s.len() < net.rows || least <= tolerance {
            let fewer = match model.clutter_basis.rows {
                1 => "",
                _ => ", or give a smaller clutterComponents",
            };
            return Err(Error::new(
                "patworks:detection:UnidentifiableTargets",
                format!("A target looks like the background, or like the other targets, so that its share cannot be told. Leave it out{fewer}."),
            ));
        }
        let mut inverse = Mat::zeros(net.rows, net.cols);
        for (c, s) in svd.s.iter().enumerate() {
            let direction = svd.v.column(c);
            for j in 0..net.rows {
                let weight = svd.u.get(j, c) / s;
                for (out, v) in inverse.row_mut(j).iter_mut().zip(&direction) {
                    *out += weight * v;
                }
            }
        }
        Ok(Geometry {
            model,
            net,
            singular_values: svd.s,
            inverse,
        })
    }

    /// `see` gets each row's number and what is left of it.
    fn fit(&self, x: &Mat, mut see: impl FnMut(usize, &[f64])) -> Result<Fitted> {
        let targets = self.net.rows;
        let mut contributions = Mat::zeros(x.rows, targets);
        let mut signed = Mat::zeros(x.rows, targets);
        let mut q = Vec::with_capacity(x.rows);
        let mut along = Vec::new();
        let rows: Vec<usize> = (0..x.rows).collect();
        for block in rows.chunks(256) {
            let mut data = x.select_rows(block);
            for (row, &i) in block.iter().enumerate() {
                let spectrum = data.row_mut(row);
                weigh(self.model, spectrum, &mut along);
                for (j, c) in signed.row_mut(i).iter_mut().enumerate() {
                    *c = dot(self.inverse.row(j), spectrum);
                }
            }
            // One target below 0 is 0; of several, the others then take its part.
            let bound: Vec<usize> = (0..block.len())
                .filter(|row| signed.row(block[*row]).iter().any(|c| *c < 0.0))
                .collect();
            for &i in block {
                contributions.row_mut(i).copy_from_slice(signed.row(i));
            }
            if targets == 1 {
                for row in &bound {
                    contributions.data[block[*row]] = 0.0;
                }
            } else if !bound.is_empty() {
                let settings = BlockSettings {
                    tolerance: 1e-12,
                    max_iterations: 500,
                };
                let rows = data.select_rows(&bound);
                let solved =
                    solve_rows(&self.net, &rows, &vec![true; targets], None, None, settings)?;
                for (k, row) in bound.iter().enumerate() {
                    contributions
                        .row_mut(block[*row])
                        .copy_from_slice(solved.row(k));
                }
            }
            for (row, &i) in block.iter().enumerate() {
                let rest = data.row_mut(row);
                for (j, c) in contributions.row(i).iter().enumerate() {
                    for (r, t) in rest.iter_mut().zip(self.net.row(j)) {
                        *r -= c * t;
                    }
                }
                q.push(dot(rest, rest));
                see(i, rest);
            }
        }
        Ok(Fitted {
            contributions,
            signed,
            q,
        })
    }
}

/// Take the background directions off a spectrum and weigh what is left.
fn weigh(model: &TargetModel, spectrum: &mut [f64], along: &mut Vec<f64>) {
    let mut add = |basis: &Mat, weight: &dyn Fn(usize) -> f64| {
        along.clear();
        along.extend((0..basis.rows).map(|c| weight(c) * dot(basis.row(c), spectrum)));
        for (c, a) in along.iter().enumerate() {
            for (v, b) in spectrum.iter_mut().zip(basis.row(c)) {
                *v += a * b;
            }
        }
    };
    add(&model.clutter_basis, &|_| -1.0);
    add(&model.whitening_directions, &|c| {
        model.whitening_factors[c] - 1.0
    });
}

/// The second moments of what is left of the clutter, about 0.
struct Moments {
    count: usize,
    bands: usize,
    /// Bands x bands (its lower triangle), or the rows themselves where they are fewer.
    sums: Vec<f64>,
}

impl Moments {
    fn of(count: usize, bands: usize) -> Moments {
        let sums = if count > bands {
            vec![0.0; bands * bands]
        } else {
            Vec::with_capacity(count * bands)
        };
        Moments { count, bands, sums }
    }

    fn add(&mut self, row: &[f64]) {
        if self.count <= self.bands {
            self.sums.extend_from_slice(row);
            return;
        }
        for (j, v) in row.iter().enumerate() {
            let start = j * self.bands;
            for (sum, w) in self.sums[start..start + j + 1].iter_mut().zip(row) {
                *sum += v * w;
            }
        }
    }

    /// The upper limit of a squared length.
    fn limit(self, confidence: f64) -> f64 {
        let (size, mut gram) = if self.count > self.bands {
            (self.bands, self.sums)
        } else {
            let row = |i: usize| &self.sums[i * self.bands..(i + 1) * self.bands];
            let mut gram = vec![0.0; self.count * self.count];
            for i in 0..self.count {
                for j in 0..=i {
                    gram[i * self.count + j] = dot(row(i), row(j));
                }
            }
            (self.count, gram)
        };
        let unit = (0..size).fold(0.0f64, |m, j| m.max(gram[j * size + j]));
        if unit == 0.0 {
            return 0.0;
        }
        gram.iter_mut().for_each(|v| *v /= unit);
        let (_, sums) = eigenvalue_power_sums_above(gram, size, f64::NEG_INFINITY);
        let shape = 1.0 - (2.0 * sums[0] * sums[2]) / (3.0 * sums[1] * sums[1]);
        let limit = if shape > 0.0 {
            jackson_mudholkar_thetas(sums, confidence)
        } else {
            f64::NAN
        };
        let limit = if limit.is_finite() && limit > 0.0 {
            limit
        } else {
            box_limit(sums, confidence)
        };
        limit * unit / self.count as f64
    }
}
