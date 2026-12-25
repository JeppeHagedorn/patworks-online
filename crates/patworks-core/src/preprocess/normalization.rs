//! `patworks.preprocessing.normalizationReport`: for each scan, the divisor
//! a row normaliser applied (or why it did not), the variables it read, and
//! the normalised scans, without stopping at the first bad scan.
//!
//! Supported steps, as in PATworks (each one's `normalizeRows`):
//! VectorNormalizer, RangeNormalizer, SNV, RNV, MSC, EMSC, BandNormalizer,
//! PeakNormalizer, SubsetSNV, CenteredVectorNormalizer, PQN, VSN and
//! PoissonScaler with Dimension "samples". Any other step raises
//! `patworks:preprocessing:NormalizationMethod`.
//!
//! A scan with a NaN or infinite value is rejected ("nonfinite input") and
//! the others are still reported. A dividing scan whose divisor is zero,
//! non-finite or outside `limits` (on |divisor|), or whose output is not
//! finite, gets a reason and is marked for review.

use super::scalers::{centered_unit, mean_and_sample_std, pqn_factor, Fit, Scaler};
use super::{near_zero, vector_norm, Fitted, State, Step};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::pipeline::Preprocessing;
use crate::snv::{deviation, is_flat, undefined_slope};
use crate::vsn::{FittedVsn, Vsn};

/// The variables each scan's divisor was read from.
#[derive(Clone, Debug, PartialEq)]
pub enum Bands {
    /// The same variables for every scan (0-based).
    Shared(Vec<usize>),
    /// RNV: each scan's own lower tail.
    PerRow(Vec<Vec<bool>>),
}

/// PATworks `normalizationDetails` and what the step adds to it.
#[derive(Clone, Debug)]
struct Details {
    raw: Vec<f64>,
    divisor: Vec<f64>,
    action: Vec<&'static str>,
    reason: Vec<String>,
    bands: Bands,
    weights: Option<Vec<f64>>,
    /// CenteredVectorNormalizer and VSN: amplitude and scaled spread.
    factors: Option<(Vec<f64>, Vec<f64>)>,
}

impl Details {
    fn new(raw: Vec<f64>, divisor: Vec<f64>, bands: Bands) -> Details {
        let n = raw.len();
        Details {
            raw,
            divisor,
            action: vec!["divide"; n],
            reason: vec![String::new(); n],
            bands,
            weights: None,
            factors: None,
        }
    }

    /// `flatNormalization`: zero-spread rows rejected (NaN) or zeroed.
    fn flat(&mut self, y: &mut Mat, rows: &[bool], zero: bool) {
        for (i, flat) in rows.iter().enumerate() {
            if *flat {
                self.divisor[i] = f64::NAN;
                self.reason[i] = "zero or unresolved spread on selected bands".into();
                self.action[i] = if zero { "return zeros" } else { "reject" };
                y.row_mut(i).fill(if zero { 0.0 } else { f64::NAN });
            }
        }
    }
}

/// One set of variables a divisor was read from.
#[derive(Clone, Debug, PartialEq)]
pub struct BandSet {
    /// 0-based variables of the step's input.
    pub indices: Vec<usize>,
    /// MSC, EMSC and VSN: the weights of those variables.
    pub weights: Option<Vec<f64>>,
}

/// PATworks' report: one entry per scan (its `Scans` table, column by
/// column) and the band sets.
#[derive(Clone, Debug)]
pub struct Report {
    /// PATworks' class name of the step.
    pub method: &'static str,
    pub raw_divisor: Vec<f64>,
    pub divisor: Vec<f64>,
    /// "divide", "use unit divisor", "return zeros" or "reject".
    pub action: Vec<&'static str>,
    pub reason: Vec<String>,
    /// 1-based band set of each scan, 0 for a rejected non-finite scan.
    pub band_set: Vec<usize>,
    pub band_sets: Vec<BandSet>,
    /// CenteredVectorNormalizer and VSN: `Amplitude` and `ScaledSpread`.
    pub amplitude: Option<Vec<f64>>,
    pub scaled_spread: Option<Vec<f64>>,
    /// The normalised scans (NaN rows where rejected).
    pub y: Mat,
}

impl Report {
    pub fn needs_review(&self) -> Vec<bool> {
        self.reason.iter().map(|r| !r.is_empty()).collect()
    }
}

fn method_error(message: &str) -> Error {
    Error::new(
        "patworks:preprocessing:NormalizationMethod",
        message.to_string(),
    )
}

/// PQN's dilution factors of `x` (`dilutionFactors`): an error for a
/// factor that is not finite and positive.
pub fn dilution_factors(fitted: &Fitted, x: &Mat) -> Result<Vec<f64>> {
    let (Step::Scaler(Scaler::Pqn { .. }), Some(Fit::Pqn { reference, usable })) =
        (&fitted.step, fitted.scaler_fit())
    else {
        return Err(method_error("Dilution factors are a PQN result."));
    };
    if x.cols != fitted.columns {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            format!(
                "Expected {} variables, received {}.",
                fitted.columns, x.cols
            ),
        ));
    }
    (0..x.rows)
        .map(|i| {
            let f = pqn_factor(x.row(i), reference, usable);
            if f.is_finite() && f > 0.0 {
                Ok(f)
            } else {
                Err(Error::new(
                    "patworks:preprocessing:InvalidDilution",
                    format!("Each spectrum needs a finite, positive median quotient on the selected reference bands; row {i} (0-based) has {f}."),
                ))
            }
        })
        .collect()
}

/// Each step's `normalizeRows` with details (finite rows).
fn normalize_rows(fitted: &Fitted, x: &Mat) -> Result<(Mat, Details)> {
    let (n, p) = (x.rows, x.cols);
    let all: Vec<usize> = (0..p).collect();
    let mut y = Mat::zeros(n, p);
    // Rows divided by `divisor` after subtracting `offset`.
    let divide = |y: &mut Mat, offset: &[f64], divisor: &[f64]| {
        for i in 0..n {
            for (o, v) in y.row_mut(i).iter_mut().zip(x.row(i)) {
                *o = (v - offset[i]) / divisor[i];
            }
        }
    };
    // A scan whose divisor is 0 because it is flat has no normalised form.
    let undefined = |y: &mut Mat, divisor: &[f64], flat: bool| {
        for i in (0..n).filter(|&i| flat && divisor[i] == 0.0) {
            y.row_mut(i).fill(f64::NAN);
        }
    };
    let zeros = vec![0.0; n];
    let details = match (&fitted.step, &fitted.state) {
        (Step::VectorNormalizer { l_norm }, _) => {
            let norm: Vec<f64> = (0..n)
                .map(|i| {
                    let (peak, norm) = vector_norm(x.row(i), *l_norm);
                    for (o, v) in y.row_mut(i).iter_mut().zip(x.row(i)) {
                        *o = v / peak / norm;
                    }
                    peak * norm
                })
                .collect();
            Details::new(norm.clone(), norm, Bands::Shared(all))
        }
        (Step::RangeNormalizer { use_min }, _) => {
            let mut offset = vec![0.0; n];
            let factor: Vec<f64> = (0..n)
                .map(|i| {
                    let row = x.row(i);
                    let max = row.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
                    if *use_min {
                        offset[i] = row.iter().cloned().fold(f64::INFINITY, f64::min);
                        if is_flat(row) {
                            0.0
                        } else {
                            max - offset[i]
                        }
                    } else {
                        max
                    }
                })
                .collect();
            divide(&mut y, &offset, &factor);
            undefined(&mut y, &factor, *use_min);
            Details::new(factor.clone(), factor, Bands::Shared(all))
        }
        (Step::Snv, _) => {
            let mut mean = vec![0.0; n];
            let spread: Vec<f64> = (0..n)
                .map(|i| {
                    let row = x.row(i);
                    mean[i] = row.iter().sum::<f64>() / p as f64;
                    if is_flat(row) {
                        return 0.0;
                    }
                    deviation(row.iter().copied(), mean[i], p as f64)
                })
                .collect();
            divide(&mut y, &mean, &spread);
            undefined(&mut y, &spread, true);
            Details::new(spread.clone(), spread, Bands::Shared(all))
        }
        (
            Step::Rnv {
                percentile,
                epsilon,
            },
            _,
        ) => {
            let mut cutoff = vec![0.0; n];
            let mut spread = vec![0.0; n];
            let mut masks = Vec::with_capacity(n);
            for i in 0..n {
                let row = x.row(i);
                let mut ordered = row.to_vec();
                crate::sort::sort_f64(&mut ordered);
                let position = 1.0 + (p - 1) as f64 * percentile / 100.0;
                let (left, right) = (position.floor(), position.ceil());
                let fraction = position - left;
                let (low, high) = (ordered[left as usize - 1], ordered[right as usize - 1]);
                cutoff[i] = if fraction < 0.5 {
                    low + fraction * (high - low)
                } else {
                    high - (1.0 - fraction) * (high - low)
                };
                let mask: Vec<bool> = row.iter().map(|v| *v <= cutoff[i]).collect();
                let count = mask.iter().filter(|m| **m).count() as f64;
                let centre = row
                    .iter()
                    .zip(&mask)
                    .filter(|(_, m)| **m)
                    .map(|(v, _)| v)
                    .sum::<f64>()
                    / count;
                spread[i] = (row
                    .iter()
                    .zip(&mask)
                    .filter(|(_, m)| **m)
                    .map(|(v, _)| (v - centre) * (v - centre))
                    .sum::<f64>()
                    / count)
                    .sqrt();
                masks.push(mask);
            }
            let divisor: Vec<f64> = spread.iter().map(|s| s + epsilon).collect();
            divide(&mut y, &cutoff, &divisor);
            let mut d = Details::new(spread.clone(), divisor, Bands::PerRow(masks));
            for (i, s) in spread.iter().enumerate() {
                if *s == 0.0 {
                    d.reason[i] = "zero lower-tail spread".into();
                }
            }
            d
        }
        (Step::Msc { .. }, State::Msc { qr, weights, .. }) => {
            let mut offset = vec![0.0; n];
            let operator = qr.min_norm_transposed(&[1.0, 0.0]);
            let slope: Vec<f64> = (0..n)
                .map(|i| {
                    let weighted: Vec<f64> =
                        x.row(i).iter().zip(weights).map(|(v, w)| v * w).collect();
                    let c = qr.solve(&weighted);
                    offset[i] = c[1];
                    if undefined_slope(x.row(i), weights, c[0], &operator) {
                        0.0
                    } else {
                        c[0]
                    }
                })
                .collect();
            divide(&mut y, &offset, &slope);
            undefined(&mut y, &slope, true);
            let support: Vec<usize> = (0..p).filter(|&j| weights[j] != 0.0).collect();
            let mut d = Details::new(slope.clone(), slope, Bands::Shared(support));
            d.weights = Some(weights.clone());
            d
        }
        (Step::Emsc { .. }, State::Emsc(model)) => {
            let slope: Vec<f64> = (0..n)
                .map(|i| {
                    model.correct(x.row(i), y.row_mut(i));
                    model.slope(x.row(i)).unwrap_or(0.0)
                })
                .collect();
            let support: Vec<usize> = (0..p).filter(|&j| model.weights[j] != 0.0).collect();
            let mut d = Details::new(slope.clone(), slope, Bands::Shared(support));
            d.weights = Some(model.weights.clone());
            d
        }
        (
            Step::BandNormalizer {
                area,
                baseline_correction,
                ..
            },
            State::Band {
                indices,
                coordinates,
            },
        ) => {
            let k = indices.len();
            let fraction: Vec<f64> = match coordinates {
                Some(c) if c[k - 1] != c[0] => {
                    c.iter().map(|v| (v - c[0]) / (c[k - 1] - c[0])).collect()
                }
                _ => super::linspace(0.0, 1.0, k),
            };
            let mut raw = vec![0.0; n];
            let mut factor = vec![0.0; n];
            let mut zero = vec![false; n];
            let mut band = vec![0.0; k];
            for i in 0..n {
                let row = x.row(i);
                for (b, j) in band.iter_mut().zip(indices) {
                    *b = row[*j];
                }
                if *baseline_correction {
                    let (first, last) = (band[0], band[k - 1]);
                    for (b, f) in band.iter_mut().zip(&fraction) {
                        *b -= first + (last - first) * f;
                    }
                }
                let (value, span) = if !*area {
                    (band.iter().sum::<f64>() / k as f64, 1.0)
                } else {
                    let c = coordinates.as_ref().unwrap();
                    let integral: f64 = (1..k)
                        .map(|t| (c[t] - c[t - 1]) * (band[t - 1] + band[t]) / 2.0)
                        .sum();
                    if k > 1 {
                        let span = c[k - 1] - c[0];
                        (integral * span.signum() * f64::from(span != 0.0), span)
                    } else {
                        (integral, 1.0)
                    }
                };
                raw[i] = value;
                zero[i] = near_zero(value, row, span);
                factor[i] = if zero[i] { 1.0 } else { value };
            }
            divide(&mut y, &zeros, &factor);
            let mut d = Details::new(raw, factor, Bands::Shared(indices.clone()));
            for i in (0..n).filter(|&i| zero[i]) {
                d.action[i] = "use unit divisor";
                d.reason[i] = "zero or near-zero band factor".into();
            }
            d
        }
        (Step::PeakNormalizer { .. }, State::Peak(index)) => {
            let raw: Vec<f64> = (0..n).map(|i| x.get(i, *index)).collect();
            let zero: Vec<bool> = (0..n).map(|i| near_zero(raw[i], x.row(i), 1.0)).collect();
            let factor: Vec<f64> = (0..n).map(|i| if zero[i] { 1.0 } else { raw[i] }).collect();
            divide(&mut y, &zeros, &factor);
            let mut d = Details::new(raw, factor, Bands::Shared(vec![*index]));
            for i in (0..n).filter(|&i| zero[i]) {
                d.action[i] = "use unit divisor";
                d.reason[i] = "zero or near-zero peak value".into();
            }
            d
        }
        (Step::Scaler(Scaler::SubsetSnv { zero, .. }), State::Scaler(Fit::Indices(indices))) => {
            let (location, spread): (Vec<f64>, Vec<f64>) = (0..n)
                .map(|i| mean_and_sample_std(x.row(i), indices))
                .unzip();
            let flat: Vec<bool> = spread.iter().map(|s| *s == 0.0).collect();
            let divisor: Vec<f64> = spread
                .iter()
                .map(|s| if *s == 0.0 { 1.0 } else { *s })
                .collect();
            divide(&mut y, &location, &divisor);
            let mut d = Details::new(spread, divisor, Bands::Shared(indices.clone()));
            d.flat(&mut y, &flat, *zero);
            d
        }
        (
            Step::Scaler(Scaler::CenteredVector { zero, .. }),
            State::Scaler(Fit::Indices(indices)),
        ) => {
            let mut amplitude = vec![0.0; n];
            let mut spread = vec![1.0; n];
            let mut flat = vec![false; n];
            for i in 0..n {
                let row = y.row_mut(i);
                row.copy_from_slice(x.row(i));
                match centered_unit(row, indices) {
                    Some((a, s)) => {
                        amplitude[i] = a;
                        spread[i] = s;
                    }
                    None => flat[i] = true,
                }
            }
            let factor: Vec<f64> = amplitude.iter().zip(&spread).map(|(a, s)| a * s).collect();
            let mut d = Details::new(factor.clone(), factor, Bands::Shared(indices.clone()));
            d.factors = Some((amplitude, spread));
            d.flat(&mut y, &flat, *zero);
            d
        }
        (Step::Scaler(Scaler::Pqn { .. }), State::Scaler(Fit::Pqn { reference, usable })) => {
            let factor: Vec<f64> = (0..n)
                .map(|i| pqn_factor(x.row(i), reference, usable))
                .collect();
            divide(&mut y, &zeros, &factor);
            let mut d = Details::new(
                factor.clone(),
                factor.clone(),
                Bands::Shared(usable.clone()),
            );
            for (i, f) in factor.iter().enumerate() {
                if !f.is_finite() || *f <= 0.0 {
                    d.action[i] = "reject";
                    d.reason[i] = "nonpositive or nonfinite median quotient".into();
                    d.divisor[i] = f64::NAN;
                    y.row_mut(i).fill(f64::NAN);
                }
            }
            d
        }
        (Step::Scaler(Scaler::Poisson { .. }), State::Scaler(Fit::PoissonRows { offset })) => {
            let raw: Vec<f64> = (0..n)
                .map(|i| {
                    (x.row(i).iter().sum::<f64>() / p as f64)
                        .abs()
                        .sqrt()
                        .hypot(offset.sqrt())
                })
                .collect();
            let divisor: Vec<f64> = raw
                .iter()
                .map(|r| if *r == 0.0 { 1.0 } else { *r })
                .collect();
            divide(&mut y, &zeros, &divisor);
            let mut d = Details::new(raw.clone(), divisor, Bands::Shared(all));
            for (i, r) in raw.iter().enumerate() {
                if *r == 0.0 {
                    d.action[i] = "use unit divisor";
                    d.reason[i] = "zero Poisson divisor".into();
                }
                if !r.is_finite() {
                    d.action[i] = "reject";
                    d.reason[i] = "Poisson divisor outside numeric range".into();
                    d.divisor[i] = f64::NAN;
                    y.row_mut(i).fill(f64::NAN);
                }
            }
            d
        }
        (Step::Scaler(Scaler::Poisson { .. }), _) => {
            return Err(method_error(
                "Poisson reporting requires Dimension=\"samples\".",
            ))
        }
        _ => {
            return Err(method_error(
                "Select a transformer that divides each spectrum by a scalar.",
            ))
        }
    };
    Ok((y, details))
}

/// VSN's `normalizeRows` with details (finite rows).
fn normalize_by_vsn(fitted: &FittedVsn, zero: bool, x: &Mat) -> (Mat, Details) {
    let c = fitted.apply(x);
    let mut y = c.y;
    let raw: Vec<f64> = c
        .amplitude
        .iter()
        .zip(&c.spread)
        .map(|(a, s)| a * s)
        .collect();
    let used = (0..x.cols).filter(|&j| fitted.weights[j] != 0.0).collect();
    let mut d = Details::new(raw.clone(), raw, Bands::Shared(used));
    d.weights = Some(fitted.weights.clone());
    d.factors = Some((c.amplitude, c.spread));
    d.flat(&mut y, &c.flat, zero);
    (y, d)
}

/// PATworks `addReason`.
fn add_reason(reason: &mut String, message: &str) {
    if !reason.is_empty() {
        reason.push_str(", ");
    }
    reason.push_str(message);
}

/// The report of a fitted normaliser on `x` (PATworks `normalizationReport`
/// on one fitted transformer). `limits` are `AbsDivisorLimits` [low, high].
pub fn report(fitted: &Fitted, x: &Mat, limits: [f64; 2]) -> Result<Report> {
    report_of(fitted.step.name(), fitted.columns, x, limits, |x| {
        normalize_rows(fitted, x)
    })
}

fn report_of(
    method: &'static str,
    columns: usize,
    x: &Mat,
    limits: [f64; 2],
    normalize: impl Fn(&Mat) -> Result<(Mat, Details)>,
) -> Result<Report> {
    let [low, high] = limits;
    if !(low.is_finite() && low >= 0.0 && !high.is_nan() && high >= 0.0 && low <= high) {
        return Err(Error::new(
            "patworks:preprocessing:NormalizationLimits",
            "Use increasing absolute divisor limits [low high].",
        ));
    }
    if x.cols != columns {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            "Supply a full scans-by-bands matrix matching the fitted width.",
        ));
    }
    let n = x.rows;
    let invalid: Vec<bool> = (0..n)
        .map(|i| x.row(i).iter().any(|v| !v.is_finite()))
        .collect();
    let mut clean = x.clone();
    for i in (0..n).filter(|&i| invalid[i]) {
        clean.row_mut(i).fill(0.0);
    }
    let (mut y, mut d) = normalize(&clean)?;
    for i in (0..n).filter(|&i| invalid[i]) {
        d.raw[i] = f64::NAN;
        d.divisor[i] = f64::NAN;
        d.reason[i] = "nonfinite input".into();
        d.action[i] = "reject";
        y.row_mut(i).fill(f64::NAN);
    }
    for i in 0..n {
        if d.action[i] != "divide" {
            continue;
        }
        let v = d.divisor[i];
        if v == 0.0 {
            add_reason(&mut d.reason[i], "zero divisor");
        }
        if !v.is_finite() {
            add_reason(&mut d.reason[i], "nonfinite divisor");
        }
        if v.abs() < low || v.abs() > high {
            add_reason(&mut d.reason[i], "outside divisor limits");
        }
        if y.row(i).iter().any(|v| !v.is_finite()) {
            add_reason(&mut d.reason[i], "nonfinite normalized output");
        }
    }
    let mut band_set = vec![0; n];
    let mut band_sets: Vec<BandSet> = Vec::new();
    let with_weights = |indices: Vec<usize>| BandSet {
        weights: d
            .weights
            .as_ref()
            .map(|w| indices.iter().map(|&j| w[j]).collect()),
        indices,
    };
    match &d.bands {
        Bands::Shared(indices) => {
            band_sets.push(with_weights(indices.clone()));
            for i in (0..n).filter(|&i| !invalid[i]) {
                band_set[i] = 1;
            }
        }
        Bands::PerRow(masks) => {
            let mut seen: Vec<&Vec<bool>> = Vec::new();
            for i in (0..n).filter(|&i| !invalid[i]) {
                let k = match seen.iter().position(|m| *m == &masks[i]) {
                    Some(k) => k,
                    None => {
                        seen.push(&masks[i]);
                        band_sets.push(with_weights(
                            (0..masks[i].len()).filter(|&j| masks[i][j]).collect(),
                        ));
                        seen.len() - 1
                    }
                };
                band_set[i] = k + 1;
            }
        }
    }
    let (amplitude, scaled_spread) = match d.factors {
        Some((mut a, mut s)) => {
            for i in (0..n).filter(|&i| invalid[i]) {
                a[i] = f64::NAN;
                s[i] = f64::NAN;
            }
            (Some(a), Some(s))
        }
        None => (None, None),
    };
    Ok(Report {
        method,
        raw_divisor: d.raw,
        divisor: d.divisor,
        action: d.action,
        reason: d.reason,
        band_set,
        band_sets,
        amplitude,
        scaled_spread,
        y,
    })
}

/// The step a report is about: a preprocessing step, or VSN of
/// [`crate::smoothers`].
pub enum Reported<'a> {
    Step(&'a Step),
    Vsn(&'a Vsn),
}

/// The report of step `step` (0-based) of the chain `steps` fitted on the
/// calibration rows `calibration` (axis `calibration_axis`), on the scans
/// `x` (axis `axis`) carried through the steps before it, as PATworks'
/// `normalizationReport(pipeline, X, Step=step + 1)`. Also returns the
/// axis and the input columns (of `x`) of the step's input.
pub fn report_for_steps(
    steps: &Preprocessing,
    calibration: &Mat,
    calibration_axis: Option<&[f64]>,
    step: usize,
    x: &Mat,
    axis: Option<&[f64]>,
    limits: [f64; 2],
) -> Result<(Report, Option<Vec<f64>>, Vec<usize>)> {
    if step >= steps.steps.len() {
        return Err(Error::new(
            "patworks:preprocessing:NormalizationStep",
            format!(
                "Select a normalization step by its position in the pipeline (0 to {}).",
                steps.steps.len().saturating_sub(1)
            ),
        ));
    }
    report_after(
        &steps.steps[..step],
        Reported::Step(&steps.steps[step]),
        calibration,
        calibration_axis,
        x,
        axis,
        limits,
    )
}

/// [`report_for_steps`] of `reported` behind the steps `before` it.
pub fn report_after(
    before: &[Step],
    reported: Reported,
    calibration: &Mat,
    calibration_axis: Option<&[f64]>,
    x: &Mat,
    axis: Option<&[f64]>,
    limits: [f64; 2],
) -> Result<(Report, Option<Vec<f64>>, Vec<usize>)> {
    if x.cols != calibration.cols {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            "Supply a full scans-by-bands matrix matching the fitted width.",
        ));
    }
    if axis.is_some_and(|a| a.len() != x.cols) {
        return Err(Error::new(
            "patworks:preprocessing:InvalidAxis",
            "The axis must have one value per variable.",
        ));
    }
    let prefix = Preprocessing::new(before.to_vec());
    let (prefix_fit, calibration_in) = prefix.fit_transform(calibration, calibration_axis)?;
    // PATworks bandMetadata, after transformThrough: a step fitted on its
    // own Axis (or on the axis of the calibration data) refuses scans whose
    // axis, carried through the steps before it, differs. Both live in the
    // step's input space, so the scans' axis is cut by the prefix as the
    // data are. The index axis 0..p-1 counts as no axis (a dataset without
    // one: PATworks' Metadata then has no XAxis, and resolvePositionAxis
    // uses 1:p).
    let real = |a: &[f64]| !a.iter().enumerate().all(|(j, v)| *v == j as f64);
    let fitted_axis = match reported {
        Reported::Step(
            Step::BandNormalizer { axis: Some(a), .. } | Step::PeakNormalizer { axis: Some(a), .. },
        ) => Some(a.as_slice()),
        Reported::Step(Step::BandNormalizer { units, .. } | Step::PeakNormalizer { units, .. })
            if *units != super::PositionUnits::Index && calibration_axis.is_some_and(real) =>
        {
            prefix_fit.axis.as_deref()
        }
        _ => None,
    };
    if let (Some(given), Some(fitted)) = (axis.filter(|a| real(a)), fitted_axis) {
        let carried: Vec<f64> = prefix_fit.kept.iter().map(|&j| given[j]).collect();
        if carried != fitted {
            return Err(Error::new(
                "patworks:preprocessing:NormalizationAxis",
                "The supplied axis differs from the fitted axis.",
            ));
        }
    }
    let report = match reported {
        Reported::Step(step) => {
            let fitted = step.fit(&calibration_in, prefix_fit.axis.as_deref())?;
            report(&fitted, &prefix_fit.transform(x)?, limits)?
        }
        Reported::Vsn(step) => {
            let fitted = step.fit(&calibration_in)?;
            let input = prefix_fit.transform(x)?;
            report_of("VSN", input.cols, &input, limits, |x| {
                Ok(normalize_by_vsn(&fitted, step.zero, x))
            })?
        }
    };
    Ok((report, prefix_fit.axis.clone(), prefix_fit.kept.clone()))
}
