//! Axis registration of spectra against a reference, from
//! `patworks.adaptation`:
//!
//! - `SpectralRegistration.m`: one constant shift per spectrum, searched on
//!   a coarse grid of `SearchPoints` shifts in `[-MaxShift, MaxShift]` and
//!   refined by `fminbnd` between the neighbours of the best grid point; the
//!   objective is the squared distance between the mean-centred, unit-length
//!   profiles of the shifted spectrum and the reference on the supported
//!   channels (the axis without MaxShift at each end). The spectrum is then
//!   read (linear interpolation) at `OutputAxis + shift`.
//! - `PiecewiseSpectralRegistration.m`: one anchor peak (or dip) per window,
//!   found as a local maximum of at least `MinProminence` (MATLAB's
//!   `islocalmax` with `FlatSelection="all"`), refined by a parabola through
//!   three points; the displacement is interpolated linearly between the
//!   anchors (constant beyond the outer ones) and the spectrum resampled so
//!   its peaks sit at the reference positions.
//!
//! `fminbnd` is MATLAB's (Brent's golden-section and parabolic search, after
//! Forsythe, Malcolm and Moler 1977), ported step for step with its default
//! limits (500 evaluations, 500 iterations).

use crate::error::{Error, Result};
use crate::matrix::Mat;

fn invalid(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// MATLAB `linspace(a, b, n)` for n >= 2: `a + (0:n-1) .* (b - a) ./ (n - 1)`,
/// the last value exactly `b`.
pub(crate) fn linspace(a: f64, b: f64, n: usize) -> Vec<f64> {
    let n1 = (n - 1) as f64;
    let mut out: Vec<f64> = (0..n).map(|k| a + (k as f64) * (b - a) / n1).collect();
    out[0] = a;
    out[n - 1] = b;
    out
}

/// MATLAB `interp1(axis, values, q, 'linear')` on an ascending axis; NaN
/// outside it.
pub(crate) fn interp_linear(axis: &[f64], values: &[f64], q: f64) -> f64 {
    let n = axis.len();
    if !(q >= axis[0] && q <= axis[n - 1]) {
        return f64::NAN;
    }
    // The interval [axis[k], axis[k + 1]] holding q (the last one for q = end).
    let (mut lo, mut hi) = (0usize, n - 1);
    while hi - lo > 1 {
        let mid = (lo + hi) / 2;
        if axis[mid] <= q {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let (x0, x1) = (axis[lo], axis[hi]);
    if q == x0 {
        return values[lo];
    }
    if q == x1 {
        return values[hi];
    }
    let t = (q - x0) / (x1 - x0);
    values[lo] + t * (values[hi] - values[lo])
}

/// [`interp_linear`] at every point of `queries`, into `out`: the same
/// numbers, found by walking the axis when the queries are monotone (as an
/// output axis plus a shift is) instead of a binary search per point.
pub(crate) fn interp_linear_many(axis: &[f64], values: &[f64], queries: &[f64], out: &mut [f64]) {
    let n = axis.len();
    let ascending = queries.windows(2).all(|w| w[1] >= w[0]);
    let descending = !ascending && queries.windows(2).all(|w| w[1] <= w[0]);
    if n < 2 || !(ascending || descending) {
        for (o, &q) in out.iter_mut().zip(queries) {
            *o = interp_linear(axis, values, q);
        }
        return;
    }
    // lo: the largest index with axis[lo] <= q, at most n - 2 (interp_linear's interval).
    let at = |lo: usize, q: f64| -> f64 {
        let (x0, x1) = (axis[lo], axis[lo + 1]);
        if q == x0 {
            values[lo]
        } else if q == x1 {
            values[lo + 1]
        } else {
            let t = (q - x0) / (x1 - x0);
            values[lo] + t * (values[lo + 1] - values[lo])
        }
    };
    let inside = |q: f64| q >= axis[0] && q <= axis[n - 1];
    let mut lo = 0usize;
    let order: Box<dyn Iterator<Item = usize>> = if ascending {
        Box::new(0..queries.len())
    } else {
        Box::new((0..queries.len()).rev())
    };
    for k in order {
        let q = queries[k];
        if !inside(q) {
            out[k] = f64::NAN;
            continue;
        }
        while lo + 2 < n && axis[lo + 1] <= q {
            lo += 1;
        }
        out[k] = at(lo, q);
    }
}

/// MATLAB `fminbnd(f, ax, bx, optimset('TolX', tol))`: the minimiser and
/// its value.
pub(crate) fn fminbnd(
    f: &mut dyn FnMut(f64) -> Result<f64>,
    ax: f64,
    bx: f64,
    tol: f64,
) -> Result<(f64, f64)> {
    let max_fun = 500usize;
    let max_iter = 500usize;
    let seps = f64::EPSILON.sqrt();
    let c = 0.5 * (3.0 - 5f64.sqrt());
    let (mut a, mut b) = (ax, bx);
    let mut v = a + c * (b - a);
    let mut w = v;
    let mut xf = v;
    let mut d = 0.0f64;
    let mut e = 0.0f64;
    let x0 = xf;
    let mut fx = f(x0)?;
    let mut num = 1usize;
    let mut iter = 0usize;
    let mut fv = fx;
    let mut fw = fx;
    let mut xm = 0.5 * (a + b);
    let mut tol1 = seps * xf.abs() + tol / 3.0;
    let mut tol2 = 2.0 * tol1;
    let sign = |value: f64| -> f64 {
        if value > 0.0 {
            1.0
        } else if value < 0.0 {
            -1.0
        } else {
            0.0
        }
    };
    while (xf - xm).abs() > (tol2 - 0.5 * (b - a)) {
        let mut golden = true;
        if e.abs() > tol1 {
            golden = false;
            let mut r = (xf - w) * (fx - fv);
            let mut q = (xf - v) * (fx - fw);
            let mut p = (xf - v) * q - (xf - w) * r;
            q = 2.0 * (q - r);
            if q > 0.0 {
                p = -p;
            }
            q = q.abs();
            r = e;
            e = d;
            if p.abs() < (0.5 * q * r).abs() && p > q * (a - xf) && p < q * (b - xf) {
                d = p / q;
                let x = xf + d;
                if (x - a) < tol2 || (b - x) < tol2 {
                    let si = sign(xm - xf) + if xm - xf == 0.0 { 1.0 } else { 0.0 };
                    d = tol1 * si;
                }
            } else {
                golden = true;
            }
        }
        if golden {
            e = if xf >= xm { a - xf } else { b - xf };
            d = c * e;
        }
        let si = sign(d) + if d == 0.0 { 1.0 } else { 0.0 };
        let x = xf + si * d.abs().max(tol1);
        let fu = f(x)?;
        num += 1;
        iter += 1;
        if fu <= fx {
            if x >= xf {
                a = xf;
            } else {
                b = xf;
            }
            v = w;
            fv = fw;
            w = xf;
            fw = fx;
            xf = x;
            fx = fu;
        } else {
            if x < xf {
                a = x;
            } else {
                b = x;
            }
            if fu <= fw || w == xf {
                v = w;
                fv = fw;
                w = x;
                fw = fu;
            } else if fu <= fv || v == xf || v == w {
                v = x;
                fv = fu;
            }
        }
        xm = 0.5 * (a + b);
        tol1 = seps * xf.abs() + tol / 3.0;
        tol2 = 2.0 * tol1;
        if num >= max_fun || iter >= max_iter {
            break;
        }
    }
    Ok((xf, fx))
}

/// The registration axis and its units, as `context` checks them: a strictly
/// monotone finite axis, one value per variable.
fn check_axis(axis: &[f64], width: usize) -> Result<()> {
    let monotone = axis.windows(2).all(|w| w[1] > w[0]) || axis.windows(2).all(|w| w[1] < w[0]);
    if axis.len() != width || axis.iter().any(|v| !v.is_finite()) || !monotone {
        return Err(invalid(
            "patworks:adaptation:RegistrationAxis",
            "XAxis must be a strictly monotone finite vector matching the spectra.",
        ));
    }
    Ok(())
}

fn check_spectra(x: &Mat, width: usize) -> Result<()> {
    if x.rows == 0 || x.cols == 0 {
        return Err(invalid(
            "MATLAB:validators:mustBeNonempty",
            "The spectra must not be empty.",
        ));
    }
    if x.cols != width {
        return Err(invalid(
            "patworks:estimator:FeatureMismatch",
            format!("Expected {width} variables, received {}.", x.cols),
        ));
    }
    if !x.is_finite() {
        return Err(invalid(
            "MATLAB:validators:mustBeFinite",
            "Spectra must be finite (no NaN or Inf).",
        ));
    }
    Ok(())
}

/// `unitProfile`: mean-centred and scaled to unit length.
fn unit_profile(values: &[f64]) -> Result<Vec<f64>> {
    let mean = values.iter().sum::<f64>() / values.len() as f64;
    let mut profile: Vec<f64> = values.iter().map(|v| v - mean).collect();
    let magnitude = profile.iter().map(|v| v * v).sum::<f64>().sqrt();
    if magnitude == 0.0 || !magnitude.is_finite() {
        return Err(invalid(
            "patworks:adaptation:NoSpectralStructure",
            "A constant or nonfinite profile cannot define a spectral shift.",
        ));
    }
    profile.iter_mut().for_each(|v| *v /= magnitude);
    Ok(profile)
}

/// The order that sorts the axis ascending, and the sorted axis.
fn sorted_axis(axis: &[f64]) -> (Vec<usize>, Vec<f64>) {
    let order = crate::sort::order_by_f64_keys(axis);
    let sorted = order.iter().map(|&j| axis[j]).collect();
    (order, sorted)
}

fn mean_spectrum(x: &Mat) -> Vec<f64> {
    x.column_means()
}

/// `SpectralRegistration` options (defaults 1, mean spectrum, 21, 1e-5).
#[derive(Clone, Debug, PartialEq)]
pub struct RegistrationOptions {
    pub max_shift: f64,
    /// None: the mean calibration spectrum.
    pub reference: Option<Vec<f64>>,
    pub search_points: usize,
    pub shift_tolerance: f64,
}

impl Default for RegistrationOptions {
    fn default() -> Self {
        RegistrationOptions {
            max_shift: 1.0,
            reference: None,
            search_points: 21,
            shift_tolerance: 1e-5,
        }
    }
}

/// A fitted `SpectralRegistration`.
#[derive(Clone, Debug)]
pub struct SpectralRegistration {
    pub options: RegistrationOptions,
    pub input_axis: Vec<f64>,
    /// Supported channels (input order).
    pub support: Vec<bool>,
    pub output_axis: Vec<f64>,
    pub reference_spectrum: Vec<f64>,
    reference_profile: Vec<f64>,
}

/// `register` output: aligned spectra and per-row diagnostics.
#[derive(Clone, Debug)]
pub struct Registered {
    pub output: Mat,
    pub shifts: Vec<f64>,
    pub objective: Vec<f64>,
    pub at_boundary: Vec<bool>,
}

fn check_registration_options(o: &RegistrationOptions) -> Result<()> {
    if !(o.max_shift.is_finite() && o.max_shift > 0.0) {
        return Err(invalid(
            "MATLAB:validators:mustBePositive",
            "MaxShift must be a positive finite number.",
        ));
    }
    if o.search_points < 3 {
        return Err(invalid(
            "MATLAB:validators:mustBeGreaterThanOrEqual",
            "SearchPoints must be a whole number of at least 3.",
        ));
    }
    if !(o.shift_tolerance.is_finite() && o.shift_tolerance > 0.0) {
        return Err(invalid(
            "MATLAB:validators:mustBePositive",
            "ShiftTolerance must be a positive finite number.",
        ));
    }
    Ok(())
}

impl SpectralRegistration {
    /// `fitWithContextCore`.
    pub fn fit(
        x: &Mat,
        axis: &[f64],
        options: RegistrationOptions,
    ) -> Result<SpectralRegistration> {
        check_registration_options(&options)?;
        check_axis(axis, x.cols)?;
        check_spectra(x, x.cols)?;
        let (low, high) = axis
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), &v| {
                (l.min(v), h.max(v))
            });
        let support: Vec<bool> = axis
            .iter()
            .map(|&v| v >= low + options.max_shift && v <= high - options.max_shift)
            .collect();
        if support.iter().filter(|&&s| s).count() < 3 {
            return Err(invalid(
                "patworks:adaptation:RegistrationSupport",
                "MaxShift leaves fewer than three supported output channels.",
            ));
        }
        let output_axis: Vec<f64> = axis
            .iter()
            .zip(&support)
            .filter(|(_, &s)| s)
            .map(|(&v, _)| v)
            .collect();
        let reference_spectrum = match &options.reference {
            None => mean_spectrum(x),
            Some(r) => {
                if r.len() != x.cols {
                    return Err(invalid(
                        "patworks:adaptation:RegistrationReference",
                        "Reference must contain one value per calibration channel.",
                    ));
                }
                if r.iter().any(|v| !v.is_finite()) {
                    return Err(invalid(
                        "MATLAB:validators:mustBeFinite",
                        "Reference must be finite.",
                    ));
                }
                r.clone()
            }
        };
        let supported: Vec<f64> = reference_spectrum
            .iter()
            .zip(&support)
            .filter(|(_, &s)| s)
            .map(|(&v, _)| v)
            .collect();
        let reference_profile = unit_profile(&supported)?;
        Ok(SpectralRegistration {
            options,
            input_axis: axis.to_vec(),
            support,
            output_axis,
            reference_spectrum,
            reference_profile,
        })
    }

    /// `register`: aligned spectra (rows x output channels) and diagnostics.
    pub fn register(&self, x: &Mat) -> Result<Registered> {
        check_spectra(x, self.input_axis.len())?;
        let (order, axis) = sorted_axis(&self.input_axis);
        let (first, last) = (axis[0], axis[axis.len() - 1]);
        let inside = |q: f64| q.max(first).min(last);
        let s = self.options.max_shift;
        let grid = linspace(-s, s, self.options.search_points);
        let tol = self.options.shift_tolerance;
        let n_out = self.output_axis.len();
        let mut output = Mat::zeros(x.rows, n_out);
        let mut shifts = vec![0.0; x.rows];
        let mut objectives = vec![0.0; x.rows];
        for row in 0..x.rows {
            let values: Vec<f64> = order.iter().map(|&j| x.get(row, j)).collect();
            unit_profile(&values)?;
            let read = |shift: f64| -> Vec<f64> {
                let queries: Vec<f64> = self
                    .output_axis
                    .iter()
                    .map(|&a| inside(a + shift))
                    .collect();
                let mut out = vec![0.0; queries.len()];
                interp_linear_many(&axis, &values, &queries, &mut out);
                out
            };
            let mut objective = |shift: f64| -> Result<f64> {
                let profile = unit_profile(&read(shift))?;
                Ok(profile
                    .iter()
                    .zip(&self.reference_profile)
                    .map(|(p, r)| (p - r) * (p - r))
                    .sum())
            };
            let mut coarse = Vec::with_capacity(grid.len());
            for &g in &grid {
                coarse.push(objective(g)?);
            }
            let mut best = 0;
            for (k, &c) in coarse.iter().enumerate() {
                // min: the first of equal values; NaN never wins.
                if c < coarse[best] || coarse[best].is_nan() && !c.is_nan() {
                    best = k;
                }
            }
            let lower = grid[best.saturating_sub(1)];
            let upper = grid[(best + 1).min(grid.len() - 1)];
            let (refined, score) = fminbnd(&mut objective, lower, upper, tol)?;
            let (value, shift) = if score < coarse[best] {
                (score, refined)
            } else {
                (coarse[best], grid[best])
            };
            objectives[row] = value;
            shifts[row] = shift;
            output.row_mut(row).copy_from_slice(&read(shift));
        }
        let at_boundary = shifts.iter().map(|v| v.abs() >= s - 2.0 * tol).collect();
        Ok(Registered {
            output,
            shifts,
            objective: objectives,
            at_boundary,
        })
    }
}

/// Whether an anchor is a peak or a dip.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Polarity {
    Max,
    Min,
}

/// `PiecewiseSpectralRegistration` options.
#[derive(Clone, Debug, PartialEq)]
pub struct PiecewiseOptions {
    /// N x 2 [low high] windows, N >= 2, disjoint and increasing.
    pub windows: Vec<[f64; 2]>,
    pub max_shift: f64,
    /// One per window.
    pub polarity: Vec<Polarity>,
    /// One per window.
    pub min_prominence: Vec<f64>,
    pub reference: Option<Vec<f64>>,
}

/// The match of one anchor in one spectrum.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnchorStatus {
    Matched,
    Missing,
    OutsideBound,
    Ambiguous,
}

impl AnchorStatus {
    pub fn name(self) -> &'static str {
        match self {
            AnchorStatus::Matched => "matched",
            AnchorStatus::Missing => "missing",
            AnchorStatus::OutsideBound => "outside-bound",
            AnchorStatus::Ambiguous => "ambiguous",
        }
    }
}

/// A fitted `PiecewiseSpectralRegistration`.
#[derive(Clone, Debug)]
pub struct PiecewiseRegistration {
    pub options: PiecewiseOptions,
    pub input_axis: Vec<f64>,
    pub support: Vec<bool>,
    pub output_axis: Vec<f64>,
    pub reference_spectrum: Vec<f64>,
    pub reference_positions: Vec<f64>,
    order: Vec<usize>,
    /// Sorted-axis positions of each window's channels.
    window_indices: Vec<Vec<usize>>,
}

/// `register` output of the piecewise registration.
#[derive(Clone, Debug)]
pub struct PiecewiseRegistered {
    /// Rows with an unresolved anchor are NaN.
    pub output: Mat,
    /// rows x anchors, NaN where not matched.
    pub positions: Mat,
    /// rows x anchors, row-major.
    pub status: Vec<AnchorStatus>,
    /// rows x anchors candidate positions, row-major.
    pub candidates: Vec<Vec<f64>>,
}

/// MATLAB `islocalmax(A, 'MinProminence', m, 'FlatSelection', 'all')`, its
/// prominence as MATLAB defines it: the height above the higher of the two
/// lowest points between the peak and the nearest higher value (or the end)
/// on each side.
fn local_maxima(values: &[f64], min_prominence: f64) -> Vec<bool> {
    let n = values.len();
    let mut out = vec![false; n];
    let mut i = 1;
    while i + 1 < n {
        // The flat run [i, j] of equal values.
        let mut j = i;
        while j + 1 < n && values[j + 1] == values[i] {
            j += 1;
        }
        if j + 1 >= n {
            break;
        }
        let peak = values[i];
        if values[i - 1] < peak && values[j + 1] < peak {
            let mut left_min = peak;
            let mut k = i;
            while k > 0 {
                k -= 1;
                if values[k] > peak {
                    break;
                }
                left_min = left_min.min(values[k]);
            }
            let mut right_min = peak;
            let mut k = j;
            while k + 1 < n {
                k += 1;
                if values[k] > peak {
                    break;
                }
                right_min = right_min.min(values[k]);
            }
            let prominence = peak - left_min.max(right_min);
            if prominence >= min_prominence {
                out[i..=j].iter_mut().for_each(|o| *o = true);
            }
        }
        i = j + 1;
    }
    out
}

/// `peaksInWindow`: candidate positions and whether each is on a plateau.
fn peaks_in_window(
    axis: &[f64],
    spectrum: &[f64],
    polarity: Polarity,
    min_prominence: f64,
) -> (Vec<f64>, Vec<bool>) {
    let values: Vec<f64> = match polarity {
        Polarity::Max => spectrum.to_vec(),
        Polarity::Min => spectrum.iter().map(|v| -v).collect(),
    };
    let n = values.len();
    let mut is_peak = local_maxima(&values, min_prominence);
    if n > 0 {
        is_peak[0] = false;
        is_peak[n - 1] = false;
    }
    let mut locations = Vec::new();
    let mut plateau = Vec::new();
    for ix in (0..n).filter(|&k| is_peak[k]) {
        let flat = values[ix] == values[ix - 1] || values[ix] == values[ix + 1];
        let location = if flat {
            axis[ix]
        } else {
            let left = axis[ix] - axis[ix - 1];
            let right = axis[ix + 1] - axis[ix];
            let slope_left = (values[ix] - values[ix - 1]) / left;
            let slope_right = (values[ix + 1] - values[ix]) / right;
            let curvature = (slope_right - slope_left) / (left + right);
            axis[ix] - (slope_left + curvature * left) / (2.0 * curvature)
        };
        locations.push(location);
        plateau.push(flat);
    }
    (locations, plateau)
}

/// `matchPeak`.
fn match_peak(locations: &[f64], plateau: &[bool], allowed: &[bool]) -> (f64, AnchorStatus) {
    let count = allowed.iter().filter(|&&a| a).count();
    if locations.is_empty() {
        (f64::NAN, AnchorStatus::Missing)
    } else if count == 0 {
        (f64::NAN, AnchorStatus::OutsideBound)
    } else if count > 1 || plateau.iter().zip(allowed).any(|(&p, &a)| p && a) {
        (f64::NAN, AnchorStatus::Ambiguous)
    } else {
        let k = allowed.iter().position(|&a| a).unwrap();
        (locations[k], AnchorStatus::Matched)
    }
}

impl PiecewiseRegistration {
    /// The constructor's checks of the windows and per-anchor settings.
    pub fn check_options(options: &PiecewiseOptions) -> Result<()> {
        let w = &options.windows;
        let n = w.len();
        if n < 2
            || w.iter()
                .any(|r| !(r[0].is_finite() && r[1].is_finite()) || r[0] >= r[1])
            || w.windows(2).any(|p| p[1][0] <= p[0][1])
        {
            return Err(invalid(
                "patworks:adaptation:AnchorWindows",
                "Supply at least two disjoint anchor windows in increasing physical order.",
            ));
        }
        if options.polarity.len() != n || options.min_prominence.len() != n {
            return Err(invalid(
                "patworks:adaptation:AnchorSettings",
                "Supply a scalar or one value per anchor.",
            ));
        }
        if options
            .min_prominence
            .iter()
            .any(|v| !(v.is_finite() && *v >= 0.0))
        {
            return Err(invalid(
                "MATLAB:validators:mustBeNonnegative",
                "MinProminence must be finite and at least 0.",
            ));
        }
        if !(options.max_shift.is_finite() && options.max_shift > 0.0) {
            return Err(invalid(
                "MATLAB:validators:mustBePositive",
                "MaxShift must be a positive finite number.",
            ));
        }
        Ok(())
    }

    /// `fitWithContextCore`; `names` label the anchors in messages.
    pub fn fit(
        x: &Mat,
        axis: &[f64],
        options: PiecewiseOptions,
        names: &[String],
    ) -> Result<PiecewiseRegistration> {
        Self::check_options(&options)?;
        check_axis(axis, x.cols)?;
        check_spectra(x, x.cols)?;
        let (order, sorted) = sorted_axis(axis);
        let (first, last) = (sorted[0], sorted[sorted.len() - 1]);
        let support: Vec<bool> = axis
            .iter()
            .map(|&v| v >= first + options.max_shift && v <= last - options.max_shift)
            .collect();
        let output_axis: Vec<f64> = axis
            .iter()
            .zip(&support)
            .filter(|(_, &s)| s)
            .map(|(&v, _)| v)
            .collect();
        if output_axis.len() < 3 {
            return Err(invalid(
                "patworks:adaptation:RegistrationSupport",
                "MaxShift must leave at least three common output channels.",
            ));
        }
        let reference_spectrum = match &options.reference {
            None => mean_spectrum(x),
            Some(r) => {
                if r.len() != x.cols || r.iter().any(|v| !v.is_finite()) {
                    return Err(invalid(
                        "patworks:adaptation:RegistrationReference",
                        "Supply one reference value per channel.",
                    ));
                }
                r.clone()
            }
        };
        let reference: Vec<f64> = order.iter().map(|&j| reference_spectrum[j]).collect();
        let mut window_indices = Vec::new();
        let mut reference_positions = Vec::new();
        for (k, window) in options.windows.iter().enumerate() {
            let ix: Vec<usize> = (0..sorted.len())
                .filter(|&j| sorted[j] >= window[0] && sorted[j] <= window[1])
                .collect();
            let name = names
                .get(k)
                .cloned()
                .unwrap_or_else(|| format!("Anchor {}", k + 1));
            if ix.len() < 3 || window[0] < first || window[1] > last {
                return Err(invalid(
                    "patworks:adaptation:AnchorWindows",
                    format!("Window \"{name}\" must lie on the axis and contain at least three channels."),
                ));
            }
            let a: Vec<f64> = ix.iter().map(|&j| sorted[j]).collect();
            let s: Vec<f64> = ix.iter().map(|&j| reference[j]).collect();
            let (locations, plateau) =
                peaks_in_window(&a, &s, options.polarity[k], options.min_prominence[k]);
            let allowed = vec![true; locations.len()];
            let (position, status) = match_peak(&locations, &plateau, &allowed);
            if status != AnchorStatus::Matched {
                return Err(invalid(
                    "patworks:adaptation:ReferenceAnchor",
                    format!("Reference anchor \"{name}\" is {}.", status.name()),
                ));
            }
            reference_positions.push(position);
            window_indices.push(ix);
        }
        Ok(PiecewiseRegistration {
            options,
            input_axis: axis.to_vec(),
            support,
            output_axis,
            reference_spectrum,
            reference_positions,
            order,
            window_indices,
        })
    }

    /// `register` (strict false: unresolved rows are NaN) or `transform`
    /// (strict: `patworks:adaptation:UnresolvedAnchor` names the first
    /// unresolved row and anchor, 1-based as PATworks).
    pub fn register(&self, x: &Mat, strict: bool, names: &[String]) -> Result<PiecewiseRegistered> {
        check_spectra(x, self.input_axis.len())?;
        let axis: Vec<f64> = self.order.iter().map(|&j| self.input_axis[j]).collect();
        let na = self.reference_positions.len();
        let n_out = self.output_axis.len();
        let mut output = Mat::zeros(x.rows, n_out);
        output.data.iter_mut().for_each(|v| *v = f64::NAN);
        let mut positions = Mat::zeros(x.rows, na);
        positions.data.iter_mut().for_each(|v| *v = f64::NAN);
        let mut status = Vec::with_capacity(x.rows * na);
        let mut candidates = Vec::with_capacity(x.rows * na);
        let (r0, r1) = (
            self.reference_positions[0],
            self.reference_positions[na - 1],
        );
        let interpolation_axis: Vec<f64> = self
            .output_axis
            .iter()
            .map(|&a| a.max(r0).min(r1))
            .collect();
        for row in 0..x.rows {
            let spectrum: Vec<f64> = self.order.iter().map(|&j| x.get(row, j)).collect();
            let mut row_positions = vec![f64::NAN; na];
            for k in 0..na {
                let ix = &self.window_indices[k];
                let a: Vec<f64> = ix.iter().map(|&j| axis[j]).collect();
                let s: Vec<f64> = ix.iter().map(|&j| spectrum[j]).collect();
                let (locations, plateau) = peaks_in_window(
                    &a,
                    &s,
                    self.options.polarity[k],
                    self.options.min_prominence[k],
                );
                let allowed: Vec<bool> = locations
                    .iter()
                    .map(|l| (l - self.reference_positions[k]).abs() <= self.options.max_shift)
                    .collect();
                let (position, st) = match_peak(&locations, &plateau, &allowed);
                if strict && st != AnchorStatus::Matched {
                    let name = names
                        .get(k)
                        .cloned()
                        .unwrap_or_else(|| format!("Anchor {}", k + 1));
                    return Err(invalid(
                        "patworks:adaptation:UnresolvedAnchor",
                        format!("Row {}, anchor \"{name}\": {}.", row + 1, st.name()),
                    ));
                }
                row_positions[k] = position;
                status.push(st);
                candidates.push(locations);
            }
            positions.row_mut(row).copy_from_slice(&row_positions);
            if row_positions.iter().any(|v| v.is_nan()) {
                continue;
            }
            let displacement: Vec<f64> = row_positions
                .iter()
                .zip(&self.reference_positions)
                .map(|(p, r)| p - r)
                .collect();
            let mut shifts = vec![0.0; n_out];
            interp_linear_many(
                &self.reference_positions,
                &displacement,
                &interpolation_axis,
                &mut shifts,
            );
            let queries: Vec<f64> = self
                .output_axis
                .iter()
                .zip(&shifts)
                .map(|(a, d)| a + d)
                .collect();
            interp_linear_many(&axis, &spectrum, &queries, output.row_mut(row));
        }
        Ok(PiecewiseRegistered {
            output,
            positions,
            status,
            candidates,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fminbnd_finds_a_parabola_minimum() {
        let mut f = |x: f64| Ok((x - 0.3) * (x - 0.3));
        let (x, fx) = fminbnd(&mut f, -1.0, 1.0, 1e-8).unwrap();
        assert!((x - 0.3).abs() < 1e-7);
        assert!(fx < 1e-13);
    }

    #[test]
    fn local_maxima_flags_plateaus_and_prominence() {
        let v = [0.0, 1.0, 1.0, 0.0, 0.5, 0.4, 2.0, 0.0];
        assert_eq!(
            local_maxima(&v, 0.0),
            vec![false, true, true, false, true, false, true, false]
        );
        // The bump at 0.5 rises 0.1 above its right base and 0.5 above its left one: prominence 0.1.
        assert_eq!(
            local_maxima(&v, 0.2),
            vec![false, true, true, false, false, false, true, false]
        );
    }
}
