//! Calibration transfer of `patworks.adaptation`: direct standardization
//! (`DirectStandardization.m`), piecewise direct standardization
//! (`PiecewiseDirectStandardization.m`, with its double-window pooling) and
//! spectral space transformation (`SpectralSpaceTransform.m`), with the
//! helpers they call (`+internal/thinSvd.m`, `numpyPinv.m`,
//! `uncenteredPLS1.m`, `pairedSource.m`).
//!
//! Each method is fitted on transfer standards measured on both instruments,
//! row for row: `secondary` (PATworks' fitted `X`, the "target") and
//! `primary` (PATworks' `Metadata.XSource`, the "source"). The fitted
//! [`Transfer`] maps new secondary spectra into the primary space, so a model
//! calibrated on the primary instrument predicts them unchanged:
//!
//! - DS (Wang, Veltkamp and Kowalski 1991): one global least-squares map,
//!   `X2 V B + Bias`, the minimum-norm solution from a thin SVD of the
//!   (optionally centred) secondary standards;
//! - PDS (same paper): for each primary variable `i`, a PLS1 map from the
//!   secondary variables `i-W..i+W` (truncated at the ends), with or without
//!   an intercept ("background correction");
//! - SST (Du et al. 2011): the joint SVD of the centred standards
//!   `[X1, X2]`, `X2 + (X2 - m2) A (P1 - P2) + m1 - m2` with `A = pinv(P2)`.
//!
//! Departures from PATworks: fitting needs the paired primary standards
//! (PATworks warns `MissingSource` and returns an identity map; the caller
//! must pass them here); PDS keeps its coefficients in band form whatever
//! its `Storage` option, which changes nothing but the memory used (and the
//! summation order: rounding only).

use crate::columns::constant_columns;
use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::pls::Pls;
use crate::svd::svd_econ;

/// `DirectStandardization` options.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DsOptions {
    /// Wang et al.'s additive background term (default false).
    pub background_correction: bool,
}

/// `PiecewiseDirectStandardization` options (defaults: 25, 2, false, 1, true).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PdsOptions {
    /// Half-width W of each window (2W + 1 variables).
    pub window_length: usize,
    pub num_components: usize,
    /// Autoscale each local window (sample standard deviations).
    pub scale: bool,
    /// Odd full width M of double-window PDS (1: ordinary PDS).
    pub pooling_window: usize,
    /// Each local map carries an intercept.
    pub background_correction: bool,
}

impl Default for PdsOptions {
    fn default() -> Self {
        PdsOptions {
            window_length: 25,
            num_components: 2,
            scale: false,
            pooling_window: 1,
            background_correction: true,
        }
    }
}

/// `SpectralSpaceTransform` options (defaults: 2, true, false).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SstOptions {
    pub num_components: usize,
    pub with_mean: bool,
    pub with_std: bool,
}

impl Default for SstOptions {
    fn default() -> Self {
        SstOptions {
            num_components: 2,
            with_mean: true,
            with_std: false,
        }
    }
}

#[derive(Clone, Debug)]
pub enum TransferMap {
    /// `Y = (X V) B + bias`: V is p x r, B is r x p (r kept singular values).
    Direct { v: Mat, b: Mat },
    /// `Y[:, i] = X[:, start[i]..start[i] + len] . coefficients + bias[i]`.
    Piecewise {
        start: Vec<usize>,
        /// Offsets of each variable's coefficients in `coefficients`.
        offset: Vec<usize>,
        coefficients: Vec<f64>,
    },
    /// `Y = X .* scale + (X A_eff) D_eff + bias` (scale only with `with_std`).
    SpectralSpace {
        /// p x K, `pinv(P2) ./ TargetStd'`.
        effective_a: Mat,
        /// K x p, `(P1 - P2) .* SourceStd`.
        effective_difference: Mat,
        /// `SourceStd ./ TargetStd`, applied when `with_std`.
        scale: Vec<f64>,
        with_std: bool,
    },
}

/// A fitted transfer map from the secondary to the primary instrument.
#[derive(Clone, Debug)]
pub struct Transfer {
    pub map: TransferMap,
    /// Additive term per primary variable.
    pub bias: Vec<f64>,
    /// Number of variables (the same on both instruments).
    pub columns: usize,
    /// PATworks' warnings (`patworks:regression:UnstableComponents` for
    /// PDS, `ConstantTarget` / `ConstantSource` for SST), as text.
    pub warnings: Vec<String>,
    /// PDS: windows whose local PLS supports fewer than NumComponents
    /// stable components (0 for the other methods).
    pub unstable_windows: usize,
}

/// The most values a fitted map may hold: a dense p x p map, PDS's local
/// coefficients, or one PDS window's stacked predictors (2^25 values,
/// 256 MiB). Larger maps are refused before anything is allocated, so a
/// WebAssembly engine (4 GiB at most) never runs out of memory.
pub const MAX_MAP_VALUES: usize = 1 << 25;

fn too_large(what: &str, values: f64) -> Error {
    Error::new(
        "patworks:adaptation:TooLarge",
        format!(
            "{what} would hold {values:.0} values ({:.0} MiB); at most {MAX_MAP_VALUES} (256 MiB) are allowed. Narrow the axis or the window.",
            values * 8.0 / 1048576.0
        ),
    )
}

/// `len` zeros, refused when above [`MAX_MAP_VALUES`] or not allocatable.
fn zeros_checked(len: usize, what: &str) -> Result<Vec<f64>> {
    if len > MAX_MAP_VALUES {
        return Err(too_large(what, len as f64));
    }
    let mut values = Vec::new();
    values
        .try_reserve_exact(len)
        .map_err(|_| too_large(what, len as f64))?;
    values.resize(len, 0.0);
    Ok(values)
}

fn invalid(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// The checks of `Transformer.fit` on X (`patworks.internal.matrix`) and of
/// `pairedSource` on `Metadata.XSource`.
fn check_pair(secondary: &Mat, primary: &Mat) -> Result<()> {
    for x in [secondary, primary] {
        if x.rows == 0 || x.cols == 0 {
            return Err(invalid(
                "MATLAB:validators:mustBeNonempty",
                "Transfer standards must not be empty.",
            ));
        }
        if !x.is_finite() {
            return Err(invalid(
                "MATLAB:validators:mustBeFinite",
                "Transfer standards must be finite (no NaN or Inf).",
            ));
        }
    }
    if secondary.rows != primary.rows || secondary.cols != primary.cols {
        return Err(invalid(
            "patworks:adaptation:SourceSize",
            format!(
                "X and Metadata.XSource must contain paired matrices of the same size: the secondary standards are {} x {}, the primary {} x {}.",
                secondary.rows, secondary.cols, primary.rows, primary.cols
            ),
        ));
    }
    Ok(())
}

fn centred(x: &Mat) -> (Mat, Vec<f64>) {
    let mean = x.column_means();
    let mut out = x.clone();
    for i in 0..x.rows {
        for (v, m) in out.row_mut(i).iter_mut().zip(&mean) {
            *v -= m;
        }
    }
    (out, mean)
}

/// `X' * y` for an n x p matrix and an n-vector.
fn xt_times(x: &Mat, y: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; x.cols];
    for (i, yi) in y.iter().enumerate() {
        for (o, v) in out.iter_mut().zip(x.row(i)) {
            *o += v * yi;
        }
    }
    out
}

impl Transfer {
    /// `DirectStandardization.fitWithContextCore`.
    pub fn direct(secondary: &Mat, primary: &Mat, options: DsOptions) -> Result<Transfer> {
        check_pair(secondary, primary)?;
        let (n, p) = (secondary.rows, secondary.cols);
        let (x, source, secondary_mean, primary_mean) = if options.background_correction {
            let (x, sm) = centred(secondary);
            let (s, pm) = centred(primary);
            (x, s, Some(sm), Some(pm))
        } else {
            (secondary.clone(), primary.clone(), None, None)
        };
        // thinSvd: U is n x k, V is p x k, k = min(n, p).
        let svd = svd_econ(&x);
        let largest = svd.s.first().copied().unwrap_or(0.0);
        let tolerance = n.max(p) as f64 * largest * f64::EPSILON;
        let keep: Vec<usize> = (0..svd.s.len()).filter(|&c| svd.s[c] > tolerance).collect();
        let r = keep.len();
        let mut v = Mat::zeros(p, r);
        let mut b = Mat::zeros(r, p);
        for (k, &c) in keep.iter().enumerate() {
            for j in 0..p {
                v.data[j * r + k] = svd.v.get(j, c);
            }
            // B(k, :) = (1 / s_c) * (u_c' * source).
            let u = svd.u.column(c);
            let inverse = 1.0 / svd.s[c];
            let projected = xt_times(&source, &u);
            for (target, value) in b.row_mut(k).iter_mut().zip(&projected) {
                *target = inverse * value;
            }
        }
        let mut bias = vec![0.0; p];
        if let (Some(sm), Some(pm)) = (secondary_mean, primary_mean) {
            // Bias = mean(STD1) - (mean(STD2) V) B.
            let scores: Vec<f64> = (0..r).map(|k| dot(&sm, &v.column(k))).collect();
            for j in 0..p {
                let mapped: f64 = (0..r).map(|k| scores[k] * b.get(k, j)).sum();
                bias[j] = pm[j] - mapped;
            }
        }
        Ok(Transfer {
            map: TransferMap::Direct { v, b },
            bias,
            columns: p,
            warnings: Vec::new(),
            unstable_windows: 0,
        })
    }

    /// `PiecewiseDirectStandardization.fitWithContextCore`.
    pub fn piecewise(secondary: &Mat, primary: &Mat, options: PdsOptions) -> Result<Transfer> {
        let PdsOptions {
            window_length: half_width,
            num_components: count,
            scale,
            pooling_window,
            background_correction,
        } = options;
        if half_width < 1 || count < 1 || pooling_window < 1 {
            return Err(invalid(
                "MATLAB:validators:mustBePositive",
                "WindowLength, NumComponents and PoolingWindow must be positive whole numbers.",
            ));
        }
        if pooling_window % 2 == 0 {
            return Err(invalid(
                "patworks:adaptation:EvenSecondWindow",
                "PoolingWindow must be an odd full window width.",
            ));
        }
        check_pair(secondary, primary)?;
        let (samples, p) = (secondary.rows, secondary.cols);
        if count > samples {
            return Err(invalid(
                "patworks:adaptation:TooManyComponents",
                format!(
                    "NumComponents cannot exceed the number of transfer samples ({count} > {samples})."
                ),
            ));
        }
        if count > half_width.saturating_add(1) {
            return Err(invalid(
                "patworks:adaptation:TooManyComponents",
                format!(
                    "NumComponents cannot exceed WindowLength+1 at boundaries ({count} > {}).",
                    half_width + 1
                ),
            ));
        }
        // Neighbours beyond the axis never qualify: clamping keeps the
        // offsets of pooled_windows within isize.
        let pool = ((pooling_window - 1) / 2).min(p);
        // Sizes before any work: every local map's coefficients, and the
        // largest window of stacked predictors.
        let mut total = 0f64;
        let mut largest = 0f64;
        for variable in 0..p {
            let first = variable.saturating_sub(half_width);
            let last = variable.saturating_add(half_width).min(p - 1);
            let width = (last - first + 1) as f64;
            let neighbours = if pool == 0 {
                1.0
            } else {
                let (lo, hi) = (variable - first, last - variable);
                let from = lo.max(variable.saturating_sub(pool));
                let to = (p - 1 - hi).min(variable + pool);
                (to + 1 - from) as f64
            };
            total += width;
            largest = largest.max(width * neighbours * samples as f64);
        }
        if total > MAX_MAP_VALUES as f64 {
            return Err(too_large("The local PDS maps", total));
        }
        if largest > MAX_MAP_VALUES as f64 {
            return Err(too_large("A pooled PDS window", largest));
        }
        let mut start = Vec::with_capacity(p);
        let mut offset = Vec::with_capacity(p + 1);
        let mut coefficients = zeros_checked(total as usize, "The local PDS maps")?;
        coefficients.clear();
        let mut bias = vec![0.0; p];
        let mut unstable = 0usize;
        let mut fewest = count;
        for (variable, intercept) in bias.iter_mut().enumerate() {
            let first = variable.saturating_sub(half_width);
            let last = variable.saturating_add(half_width).min(p - 1);
            let (predictors, response) = if pool == 0 {
                (
                    secondary.select_columns(first, last + 1),
                    primary.column(variable),
                )
            } else {
                pooled_windows(secondary, primary, variable, first, last, pool)
            };
            let local = if background_correction {
                let model = Pls::fit(&predictors, &response, count, scale)?;
                if model.max_stable_components < count {
                    unstable += 1;
                    fewest = fewest.min(model.max_stable_components);
                }
                *intercept = model.intercept;
                model.coef
            } else {
                uncentered_pls1(&predictors, &response, count, scale)
            };
            start.push(first);
            offset.push(coefficients.len());
            coefficients.extend_from_slice(&local);
        }
        offset.push(coefficients.len());
        let mut warnings = Vec::new();
        if unstable > 0 {
            warnings.push(format!(
                "{unstable} of {p} local PDS windows support fewer than NumComponents={count} stable components (fewest: {fewest}); those maps use the stable ones. Lower NumComponents or widen WindowLength. (patworks:regression:UnstableComponents)"
            ));
        }
        Ok(Transfer {
            map: TransferMap::Piecewise {
                start,
                offset,
                coefficients,
            },
            bias,
            columns: p,
            warnings,
            unstable_windows: unstable,
        })
    }

    /// `SpectralSpaceTransform.fitWithContextCore`.
    pub fn spectral_space(secondary: &Mat, primary: &Mat, options: SstOptions) -> Result<Transfer> {
        let SstOptions {
            num_components: count,
            with_mean,
            with_std,
        } = options;
        if count < 1 {
            return Err(invalid(
                "MATLAB:validators:mustBePositive",
                "NumComponents must be a positive whole number.",
            ));
        }
        check_pair(secondary, primary)?;
        let (n, p) = (secondary.rows, secondary.cols);
        let (target_mean, source_mean) = if with_mean {
            (secondary.column_means(), primary.column_means())
        } else {
            (vec![0.0; p], vec![0.0; p])
        };
        let mut warnings = Vec::new();
        let (target_std, source_std) = if with_std {
            let mut ts = population_std(secondary);
            let mut ss = population_std(primary);
            // The computed deviation of repeated decimals is about eps, not 0.
            for (sd, block) in [(&mut ts, secondary), (&mut ss, primary)] {
                for (s, constant) in sd.iter_mut().zip(constant_columns(block)) {
                    if constant {
                        *s = 0.0;
                    }
                }
            }
            if ts.contains(&0.0) {
                warnings.push(
                    "Constant target-variable standard deviations are set to one. (patworks:adaptation:ConstantTarget)"
                        .to_string(),
                );
            }
            if ss.contains(&0.0) {
                warnings.push(
                    "Constant source-variable standard deviations are set to one. (patworks:adaptation:ConstantSource)"
                        .to_string(),
                );
            }
            for v in ts.iter_mut().chain(ss.iter_mut()) {
                if *v == 0.0 {
                    *v = 1.0;
                }
            }
            (ts, ss)
        } else {
            (vec![1.0; p], vec![1.0; p])
        };
        // combined = [sourceScaled, targetScaled], n x 2p.
        let mut combined = Mat::zeros(n, 2 * p);
        for i in 0..n {
            let (s, t) = (primary.row(i), secondary.row(i));
            let row = combined.row_mut(i);
            for j in 0..p {
                row[j] = (s[j] - source_mean[j]) / source_std[j];
                row[p + j] = (t[j] - target_mean[j]) / target_std[j];
            }
        }
        if count > n.min(2 * p) {
            return Err(invalid(
                "patworks:adaptation:TooManyComponents",
                format!(
                    "NumComponents cannot exceed min(samples, twice spectral width) = {}.",
                    n.min(2 * p)
                ),
            ));
        }
        let svd = svd_econ(&combined);
        let mut directions = svd.v; // 2p x k
                                    // Directions of singular values at round-off level (more components
                                    // than the standards' rank, e.g. NumComponents = n with WithMean)
                                    // are arbitrary; they are set to zero, as DS drops them, so the map
                                    // equals the one with the rank's count of components.
        let largest = svd.s.first().copied().unwrap_or(0.0);
        let tolerance = n.max(2 * p) as f64 * largest * f64::EPSILON;
        for (c, s) in svd.s.iter().enumerate().take(directions.cols) {
            if *s <= tolerance {
                for j in 0..2 * p {
                    directions.data[j * directions.cols + c] = 0.0;
                }
            }
        }
        let mut p1 = Mat::zeros(count, p);
        let mut p2 = Mat::zeros(count, p);
        for c in 0..count {
            for j in 0..p {
                p1.data[c * p + j] = directions.get(j, c);
                p2.data[c * p + j] = directions.get(p + j, c);
            }
        }
        let a = numpy_pinv(&p2); // p x K
        let mut effective_a = a;
        for (j, sd) in target_std.iter().enumerate() {
            for v in effective_a.row_mut(j) {
                *v /= sd;
            }
        }
        let mut effective_difference = Mat::zeros(count, p);
        for c in 0..count {
            for (j, sd) in source_std.iter().enumerate() {
                effective_difference.data[c * p + j] = (p1.get(c, j) - p2.get(c, j)) * sd;
            }
        }
        let scale: Vec<f64> = source_std
            .iter()
            .zip(&target_std)
            .map(|(s, t)| s / t)
            .collect();
        // Bias = SourceMean - TargetMean .* Scale - (TargetMean A_eff) D_eff.
        let projected: Vec<f64> = (0..count)
            .map(|c| (0..p).map(|j| target_mean[j] * effective_a.get(j, c)).sum())
            .collect();
        let bias: Vec<f64> = (0..p)
            .map(|j| {
                let correction: f64 = (0..count)
                    .map(|c| projected[c] * effective_difference.get(c, j))
                    .sum();
                source_mean[j] - target_mean[j] * scale[j] - correction
            })
            .collect();
        Ok(Transfer {
            map: TransferMap::SpectralSpace {
                effective_a,
                effective_difference,
                scale,
                with_std,
            },
            bias,
            columns: p,
            warnings,
            unstable_windows: 0,
        })
    }

    /// Map secondary spectra (rows of `x`) into the primary space.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        if x.cols != self.columns {
            return Err(invalid(
                "patworks:estimator:FeatureMismatch",
                format!("Expected {} variables, received {}.", self.columns, x.cols),
            ));
        }
        if !x.is_finite() {
            return Err(invalid(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite (no NaN or Inf).",
            ));
        }
        let (n, p) = (x.rows, x.cols);
        let mut out = Mat::zeros(n, p);
        match &self.map {
            TransferMap::Direct { v, b } => {
                let r = v.cols;
                let mut scores = vec![0.0; r];
                for i in 0..n {
                    let row = x.row(i);
                    scores.iter_mut().for_each(|s| *s = 0.0);
                    for (j, xv) in row.iter().enumerate() {
                        for (s, vv) in scores.iter_mut().zip(v.row(j)) {
                            *s += xv * vv;
                        }
                    }
                    let target = out.row_mut(i);
                    target.copy_from_slice(&self.bias);
                    for (k, s) in scores.iter().enumerate() {
                        for (t, bv) in target.iter_mut().zip(b.row(k)) {
                            *t += s * bv;
                        }
                    }
                }
            }
            TransferMap::Piecewise {
                start,
                offset,
                coefficients,
            } => {
                for i in 0..n {
                    let row = x.row(i);
                    let target = out.row_mut(i);
                    for j in 0..p {
                        let local = &coefficients[offset[j]..offset[j + 1]];
                        target[j] =
                            dot(&row[start[j]..start[j] + local.len()], local) + self.bias[j];
                    }
                }
            }
            TransferMap::SpectralSpace {
                effective_a,
                effective_difference,
                scale,
                with_std,
            } => {
                let k = effective_a.cols;
                let mut scores = vec![0.0; k];
                for i in 0..n {
                    let row = x.row(i);
                    scores.iter_mut().for_each(|s| *s = 0.0);
                    for (j, xv) in row.iter().enumerate() {
                        for (s, a) in scores.iter_mut().zip(effective_a.row(j)) {
                            *s += xv * a;
                        }
                    }
                    let target = out.row_mut(i);
                    target.copy_from_slice(&self.bias);
                    for (c, s) in scores.iter().enumerate() {
                        for (t, d) in target.iter_mut().zip(effective_difference.row(c)) {
                            *t += s * d;
                        }
                    }
                    for j in 0..p {
                        target[j] += if *with_std { row[j] * scale[j] } else { row[j] };
                    }
                }
            }
        }
        Ok(out)
    }

    /// The map as a dense p x p matrix T, so that `transform(X) = X T + bias`.
    /// Refused (`patworks:adaptation:TooLarge`) above [`MAX_MAP_VALUES`].
    pub fn dense(&self) -> Result<Mat> {
        let p = self.columns;
        let len = p
            .checked_mul(p)
            .ok_or_else(|| too_large("The dense map", (p as f64) * (p as f64)))?;
        let mut t = Mat {
            rows: p,
            cols: p,
            data: zeros_checked(len, "The dense map")?,
        };
        match &self.map {
            TransferMap::Direct { v, b } => {
                for i in 0..p {
                    for k in 0..v.cols {
                        let vik = v.get(i, k);
                        for (target, bv) in t.row_mut(i).iter_mut().zip(b.row(k)) {
                            *target += vik * bv;
                        }
                    }
                }
            }
            TransferMap::Piecewise {
                start,
                offset,
                coefficients,
            } => {
                for j in 0..p {
                    for (k, c) in coefficients[offset[j]..offset[j + 1]].iter().enumerate() {
                        t.data[(start[j] + k) * p + j] = *c;
                    }
                }
            }
            TransferMap::SpectralSpace {
                effective_a,
                effective_difference,
                scale,
                with_std,
            } => {
                for (i, s) in scale.iter().enumerate() {
                    for c in 0..effective_a.cols {
                        let a = effective_a.get(i, c);
                        for (target, d) in t.row_mut(i).iter_mut().zip(effective_difference.row(c))
                        {
                            *target += a * d;
                        }
                    }
                    t.data[i * p + i] += if *with_std { *s } else { 1.0 };
                }
            }
        }
        Ok(t)
    }
}

/// `std(X, 1, 1)`: population standard deviation of each column about its
/// own mean (MATLAB's `std` centres on the mean whatever `WithMean` says).
fn population_std(x: &Mat) -> Vec<f64> {
    let mean = x.column_means();
    let mut ss = vec![0.0; x.cols];
    for i in 0..x.rows {
        for ((s, v), m) in ss.iter_mut().zip(x.row(i)).zip(&mean) {
            *s += (v - m) * (v - m);
        }
    }
    ss.iter().map(|s| (s / x.rows as f64).sqrt()).collect()
}

/// `pooledWindows` of PiecewiseDirectStandardization.m: the window
/// `first..=last` of `variable`, shifted to each neighbour within `pool`
/// variables whose shifted window stays on the axis, stacked by neighbour;
/// the responses are the neighbours' primary columns.
fn pooled_windows(
    secondary: &Mat,
    primary: &Mat,
    variable: usize,
    first: usize,
    last: usize,
    pool: usize,
) -> (Mat, Vec<f64>) {
    let p = secondary.cols as isize;
    let (v, lo, hi) = (
        variable as isize,
        first as isize - variable as isize,
        last as isize - variable as isize,
    );
    let from = (-lo).max(v - pool as isize);
    let to = (p - 1 - hi).min(v + pool as isize);
    let width = (hi - lo + 1) as usize;
    let samples = secondary.rows;
    let mut data = Vec::new();
    let mut response = Vec::new();
    for neighbour in from..=to {
        let start = (neighbour + lo) as usize;
        for s in 0..samples {
            data.extend_from_slice(&secondary.row(s)[start..start + width]);
        }
        for s in 0..samples {
            response.push(primary.get(s, neighbour as usize));
        }
    }
    let rows = response.len();
    (
        Mat {
            rows,
            cols: width,
            data,
        },
        response,
    )
}

/// `uncenteredPLS1`: through-origin NIPALS PLS1 regression coefficients
/// with at most `count` components; neither block is centred. With `scale`
/// the columns of X are divided by their root mean square (zero RMS keeps
/// unit scale) and the coefficients are returned in original units.
pub fn uncentered_pls1(x: &Mat, y: &[f64], count: usize, scale: bool) -> Vec<f64> {
    let (n, width) = (x.rows, x.cols);
    let divisor: Vec<f64> = if scale {
        (0..width)
            .map(|j| {
                let ms = (0..n).map(|i| x.get(i, j) * x.get(i, j)).sum::<f64>() / n as f64;
                let rms = ms.sqrt();
                if rms == 0.0 {
                    1.0
                } else {
                    rms
                }
            })
            .collect()
    } else {
        vec![1.0; width]
    };
    let mut residual_x = x.clone();
    for i in 0..n {
        for (v, d) in residual_x.row_mut(i).iter_mut().zip(&divisor) {
            *v /= d;
        }
    }
    let mut residual_y = y.to_vec();
    let frobenius = dot(&residual_x.data, &residual_x.data).sqrt();
    let tolerance = n.max(width) as f64 * f64::EPSILON * frobenius * dot(y, y).sqrt();
    let mut weights: Vec<Vec<f64>> = Vec::new();
    let mut loadings: Vec<Vec<f64>> = Vec::new();
    let mut inner: Vec<f64> = Vec::new();
    for _ in 0..count {
        let weight = xt_times(&residual_x, &residual_y);
        let weight_norm = dot(&weight, &weight).sqrt();
        if weight_norm <= tolerance {
            break;
        }
        let weight: Vec<f64> = weight.iter().map(|w| w / weight_norm).collect();
        let score: Vec<f64> = (0..n).map(|i| dot(residual_x.row(i), &weight)).collect();
        let score_square = dot(&score, &score);
        if score_square <= 0.0 {
            break;
        }
        let loading: Vec<f64> = xt_times(&residual_x, &score)
            .iter()
            .map(|v| v / score_square)
            .collect();
        let coefficient = dot(&residual_y, &score) / score_square;
        for i in 0..n {
            let t = score[i];
            for (v, l) in residual_x.row_mut(i).iter_mut().zip(&loading) {
                *v -= t * l;
            }
            residual_y[i] -= t * coefficient;
        }
        weights.push(weight);
        loadings.push(loading);
        inner.push(coefficient);
    }
    let used = weights.len();
    if used == 0 {
        return vec![0.0; width];
    }
    // gram = P' W (used x used); coefficients = W (gram \ inner).
    let gram: Vec<Vec<f64>> = (0..used)
        .map(|a| (0..used).map(|b| dot(&loadings[a], &weights[b])).collect())
        .collect();
    let solution = match lu_solve(&gram, &inner) {
        Some((solution, rcond)) if rcond > 1e-12 => solution,
        _ => pinv_times(&gram, &inner),
    };
    (0..width)
        .map(|j| {
            let b: f64 = (0..used).map(|a| weights[a][j] * solution[a]).sum();
            b / divisor[j]
        })
        .collect()
}

/// Solve `a x = b` by LU with partial pivoting; also returns the reciprocal
/// 1-norm condition number (computed exactly from the inverse, where MATLAB's
/// `rcond` estimates it).
pub(crate) fn lu_solve(a: &[Vec<f64>], b: &[f64]) -> Option<(Vec<f64>, f64)> {
    let n = a.len();
    let mut lu: Vec<Vec<f64>> = a.to_vec();
    let mut perm: Vec<usize> = (0..n).collect();
    for k in 0..n {
        let pivot = (k..n).max_by(|&i, &j| lu[i][k].abs().total_cmp(&lu[j][k].abs()))?;
        if lu[pivot][k] == 0.0 {
            return None;
        }
        lu.swap(k, pivot);
        perm.swap(k, pivot);
        let pivot_row = lu[k].clone();
        for row in lu.iter_mut().skip(k + 1) {
            let factor = row[k] / pivot_row[k];
            row[k] = factor;
            for (value, upper) in row.iter_mut().zip(&pivot_row).skip(k + 1) {
                *value -= factor * upper;
            }
        }
    }
    let solve = |rhs: &[f64]| -> Vec<f64> {
        let mut x: Vec<f64> = perm.iter().map(|&i| rhs[i]).collect();
        for i in 0..n {
            for j in 0..i {
                x[i] -= lu[i][j] * x[j];
            }
        }
        for i in (0..n).rev() {
            for j in i + 1..n {
                x[i] -= lu[i][j] * x[j];
            }
            x[i] /= lu[i][i];
        }
        x
    };
    let norm1 = |m: &dyn Fn(usize, usize) -> f64| -> f64 {
        (0..n)
            .map(|j| (0..n).map(|i| m(i, j).abs()).sum::<f64>())
            .fold(0.0, f64::max)
    };
    let inverse: Vec<Vec<f64>> = (0..n)
        .map(|j| {
            let mut e = vec![0.0; n];
            e[j] = 1.0;
            solve(&e)
        })
        .collect(); // inverse[j] is column j
    let rcond = 1.0 / (norm1(&|i, j| a[i][j]) * norm1(&|i, j| inverse[j][i]));
    let solution = solve(b);
    Some((solution, if rcond.is_finite() { rcond } else { 0.0 }))
}

/// `pinv(a) * b` with MATLAB's default tolerance `max(size) * norm * eps`.
fn pinv_times(a: &[Vec<f64>], b: &[f64]) -> Vec<f64> {
    let n = a.len();
    let m = Mat {
        rows: n,
        cols: n,
        data: a.iter().flatten().copied().collect(),
    };
    let svd = svd_econ(&m);
    let largest = svd.s.first().copied().unwrap_or(0.0);
    let tolerance = n as f64 * largest * f64::EPSILON;
    let mut out = vec![0.0; n];
    for (c, s) in svd.s.iter().enumerate() {
        if *s > tolerance {
            let projection = dot(&svd.u.column(c), b) / s;
            for (o, v) in out.iter_mut().zip(svd.v.column(c)) {
                *o += projection * v;
            }
        }
    }
    out
}

/// `numpyPinv`: the pseudoinverse with NumPy's relative cutoff, singular
/// values above `1e-15` times the largest. `x` is K x p; the result p x K.
fn numpy_pinv(x: &Mat) -> Mat {
    let svd = svd_econ(x);
    let largest = svd.s.first().copied().unwrap_or(0.0);
    let mut out = Mat::zeros(x.cols, x.rows);
    for (c, s) in svd.s.iter().enumerate() {
        if *s > 1e-15 * largest {
            let u = svd.u.column(c);
            let v = svd.v.column(c);
            for (j, vj) in v.iter().enumerate() {
                for (k, uk) in u.iter().enumerate() {
                    out.data[j * x.rows + k] += vj / s * uk;
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mat(rows: usize, cols: usize, data: &[f64]) -> Mat {
        Mat::new(rows, cols, data.to_vec()).unwrap()
    }

    #[test]
    fn lu_solve_and_rcond() {
        let a = vec![vec![2.0, 1.0], vec![0.0, 3.0]];
        let (x, rcond) = lu_solve(&a, &[3.0, 3.0]).unwrap();
        assert!((x[0] - 1.0).abs() < 1e-15 && (x[1] - 1.0).abs() < 1e-15);
        // ||A||_1 = 4, ||A^-1||_1 = 1/2: rcond = 1/2.
        assert!((rcond - 0.5).abs() < 1e-15);
        assert!(lu_solve(&[vec![0.0]], &[1.0]).is_none());
    }

    #[test]
    fn pooled_windows_stack_neighbours() {
        let x = mat(2, 5, &[1., 2., 3., 4., 5., 6., 7., 8., 9., 10.]);
        let s = mat(2, 5, &[10., 20., 30., 40., 50., 60., 70., 80., 90., 100.]);
        // Variable 2 (0-based), window 1..=3, pool 1: neighbours 1, 2, 3.
        let (p, r) = pooled_windows(&x, &s, 2, 1, 3, 1);
        assert_eq!((p.rows, p.cols), (6, 3));
        assert_eq!(p.row(0), &[1., 2., 3.]);
        assert_eq!(p.row(1), &[6., 7., 8.]);
        assert_eq!(p.row(2), &[2., 3., 4.]);
        assert_eq!(p.row(5), &[8., 9., 10.]);
        assert_eq!(r, vec![20., 70., 30., 80., 40., 90.]);
        // At the edge the shifted windows must stay on the axis.
        let (p, _) = pooled_windows(&x, &s, 0, 0, 1, 1);
        assert_eq!(p.rows, 4); // neighbours 0 and 1
    }
}
