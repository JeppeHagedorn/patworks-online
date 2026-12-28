//! Numerical kernels of the baseline, smoothing and Raman normalisation
//! steps (porting batch 5): the reweighted Whittaker baselines (AsLS, arPLS,
//! airPLS), the Whittaker smoother with its GCV / leave-one-out CV lambda
//! search, EMSC, RNV, the rubber-band baseline and the Hampel filter. Option
//! handling, fitting and dispatch live in [`crate::preprocess`]; each
//! function here names the PATworks source it follows.

use crate::banded::{Method, Penalty, WhittakerFactor};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::snv::undefined_slope;
use crate::svd::svd_econ;

/// How a reweighted Whittaker baseline updates its weights.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Reweighting {
    /// Eilers and Boelens (2005): weight `asymmetry` above the baseline,
    /// `1 - asymmetry` below; stop when the weights repeat.
    AsLS { asymmetry: f64 },
    /// Baek et al. (2015): logistic weights from the negative residuals;
    /// stop when `|w - w_new| < tolerance * |w|`.
    ArPLS { tolerance: f64 },
    /// Zhang et al. (2010), with PATworks' iteration count from 0.
    AirPLS,
}

/// One spectrum minus its reweighted Whittaker baseline (PATworks
/// `ReweightedWhittaker.runReweightedWhittaker` with the `updateAsLS`,
/// `updateArPLS` or `updateAirPLS` rule). Every spectrum starts from unit
/// weights; the baseline returned is the one solved last, with the weights
/// in force before the update that converged. `penalty` is `lambda * D'D`
/// and `factor` a workspace of the spectrum's width (its method is the
/// step's `Solver`); `out` receives the corrected spectrum.
pub fn reweighted_baseline(
    spectrum: &[f64],
    penalty: &Penalty,
    factor: &mut WhittakerFactor,
    max_iterations: usize,
    rule: Reweighting,
    out: &mut [f64],
) -> Result<()> {
    let p = spectrum.len();
    let mut weights = vec![1.0; p];
    let mut residual = vec![0.0; p];
    out.copy_from_slice(spectrum);
    for iteration in 0..max_iterations {
        // Baseline z = (W + lambda D'D) \ (W x); out = x - z.
        factor.factor(penalty, &weights)?;
        for ((r, x), w) in residual.iter_mut().zip(spectrum).zip(&weights) {
            *r = x * w;
        }
        factor.solve_in_place(&mut residual);
        for ((r, o), x) in residual.iter_mut().zip(out.iter_mut()).zip(spectrum) {
            *r = x - *r;
            *o = *r;
        }
        let converged = match rule {
            Reweighting::AsLS { asymmetry } => {
                let mut same = true;
                for (w, r) in weights.iter_mut().zip(&residual) {
                    let next = if *r < 0.0 { 1.0 - asymmetry } else { asymmetry };
                    same &= next == *w;
                    *w = next;
                }
                same
            }
            Reweighting::ArPLS { tolerance } => update_arpls(&residual, &mut weights, tolerance),
            Reweighting::AirPLS => update_airpls(spectrum, &residual, &mut weights, iteration),
        };
        if converged {
            break;
        }
    }
    Ok(())
}

/// `updateArPLS`: logistic weights `1 / (1 + exp(2 (d - (2 s - m)) / s))`
/// with `m` and `s` the mean and population standard deviation of the
/// negative residuals. Converged, weights unchanged, when no residual is
/// negative or their spread is zero.
fn update_arpls(residual: &[f64], weights: &mut [f64], tolerance: f64) -> bool {
    let (mut count, mut sum) = (0usize, 0.0);
    for r in residual.iter().filter(|r| **r < 0.0) {
        count += 1;
        sum += r;
    }
    if count == 0 {
        return true;
    }
    let mean = sum / count as f64;
    let squares: f64 = residual
        .iter()
        .filter(|r| **r < 0.0)
        .map(|r| (r - mean) * (r - mean))
        .sum();
    let spread = (squares / count as f64).sqrt();
    if spread == 0.0 {
        return true;
    }
    let shift = 2.0 * spread - mean;
    let (mut change, mut size) = (0.0, 0.0);
    for (w, r) in weights.iter_mut().zip(residual) {
        let exponent = (2.0 * (r - shift) / spread).clamp(-709.0, 709.0);
        let next = 1.0 / (1.0 + exponent.exp());
        change += (*w - next) * (*w - next);
        size += *w * *w;
        *w = next;
    }
    change < tolerance * tolerance * size
}

/// `updateAirPLS`: weight 0 at or above the baseline and
/// `exp(t |d| / sum|d_neg|)` below it, the two end points the largest of
/// these; converged when `sum|d_neg| < 0.001 sum|x|` or the residual is
/// zero. `t` counts from 0, as in PATworks and chemotools (the paper starts
/// at 1).
fn update_airpls(spectrum: &[f64], residual: &[f64], weights: &mut [f64], t: usize) -> bool {
    if residual.iter().all(|r| *r == 0.0) {
        return true;
    }
    let negative_sum: f64 = -residual.iter().filter(|r| **r < 0.0).sum::<f64>();
    if negative_sum < 0.001 * spectrum.iter().map(|x| x.abs()).sum::<f64>() {
        return true;
    }
    let t = t as f64;
    weights.iter_mut().for_each(|w| *w = 0.0);
    if negative_sum > 0.0 {
        let mut largest: f64 = 0.0;
        for (w, r) in weights.iter_mut().zip(residual) {
            if *r < 0.0 {
                *w = (t * -r / negative_sum).exp();
                largest = largest.max(-r);
            }
        }
        let ends = (t * largest / negative_sum).exp();
        let p = weights.len();
        weights[0] = ends;
        weights[p - 1] = ends;
    }
    false
}

/// Fitted Whittaker smoother at one lambda: its factor and weights.
#[derive(Clone, Debug, PartialEq)]
pub struct WhittakerSmoother {
    factor: WhittakerFactor,
    weights: Vec<f64>,
}

impl WhittakerSmoother {
    /// Factor `diag(w) + lambda D'D` (PATworks `factorWhittaker`), by
    /// Cholesky ("banded") or pivoted LU ("sparse").
    pub fn new(lambda: f64, weights: &[f64], method: Method) -> Result<WhittakerSmoother> {
        let mut factor = WhittakerFactor::new(method, weights.len());
        factor.factor(&Penalty::second_difference(weights.len(), lambda), weights)?;
        Ok(WhittakerSmoother {
            factor,
            weights: weights.to_vec(),
        })
    }

    /// Smooth one row (`applyWhittakerFactors`).
    pub fn smooth(&self, row: &[f64], out: &mut [f64]) {
        for ((o, x), w) in out.iter_mut().zip(row).zip(&self.weights) {
            *o = x * w;
        }
        self.factor.solve_in_place(out);
    }
}

/// Each row smoothed at its best lambda, and that lambda's grid index.
pub type BestSmoothing = (Mat, Vec<usize>);

/// What [`search_lambda`] found.
pub struct LambdaSearch {
    /// The criterion of every row at every grid value (rows x grid), when
    /// asked for.
    pub criteria: Option<Mat>,
    /// The criteria summed over the rows, in row order, per grid value.
    pub totals: Vec<f64>,
    /// Each row smoothed at its own best lambda, when asked for.
    pub best: Option<BestSmoothing>,
}

/// A rows x grid matrix of criteria, refused with
/// `patworks:preprocessing:CriteriaTooLarge` (not a WebAssembly trap) when
/// memory cannot hold it.
fn criteria_matrix(n: usize, g: usize) -> Result<Mat> {
    let too_large = || {
        Error::new(
            "patworks:preprocessing:CriteriaTooLarge",
            format!(
                "The criteria of {n} spectra at {g} lambdas do not fit in memory; use a shorter LambdaGrid or fewer spectra."
            ),
        )
    };
    let size = n.checked_mul(g).ok_or_else(too_large)?;
    let mut data: Vec<f64> = Vec::new();
    data.try_reserve_exact(size).map_err(|_| too_large())?;
    data.resize(size, 0.0);
    Mat::new(n, g, data)
}

/// PATworks `searchSmoothingLambda` for the Whittaker smoother, one grid
/// value at a time: the criterion of each row of `x` at each lambda, "gcv"
/// `mean(W R^2) / (1 - tr(H)/m)^2` or "cv" `sqrt(mean(W (R / (1 - h))^2))`
/// over the `m` variables with a nonzero weight, Inf where undefined.
/// Always by Cholesky, as PATworks' `smootherAt`. Memory does not grow with
/// the grid: the summed criteria are always returned, the full rows x grid
/// matrix only with `matrix` (`selectLambda`, or reuse across the folds of a
/// cross-validation), and with `best` each row smoothed at its own best
/// lambda (the row itself when every value is infinite; ties go to the
/// smaller lambda) and that lambda's grid index.
pub fn search_lambda(
    x: &Mat,
    grid: &[f64],
    gcv: bool,
    weights: &[f64],
    matrix: bool,
    best: bool,
) -> Result<LambdaSearch> {
    let (n, p) = (x.rows, x.cols);
    let used: Vec<usize> = (0..p).filter(|j| weights[*j] != 0.0).collect();
    let m = used.len() as f64;
    let mut criteria = if matrix {
        Some(criteria_matrix(n, grid.len())?)
    } else {
        None
    };
    let mut totals = vec![0.0; grid.len()];
    let mut lowest = vec![f64::INFINITY; n];
    let mut chosen = vec![0usize; n];
    let mut out = if best { x.clone() } else { Mat::zeros(0, p) };
    let mut z = vec![0.0; p];
    let mut factor = WhittakerFactor::new(Method::Cholesky, p);
    for (k, lambda) in grid.iter().enumerate() {
        factor.factor(&Penalty::second_difference(p, *lambda), weights)?;
        let inverse = factor.inverse_diagonal().unwrap_or_default();
        let h: Vec<f64> = inverse.iter().zip(weights).map(|(v, w)| v * w).collect();
        let trace: f64 = used.iter().map(|j| h[*j]).sum();
        let denominator = (1.0 - trace / m) * (1.0 - trace / m);
        let unstable = used.iter().any(|j| h[*j] >= 1.0 - f64::EPSILON);
        for i in 0..n {
            let row = x.row(i);
            for ((o, v), w) in z.iter_mut().zip(row).zip(weights) {
                *o = v * w;
            }
            factor.solve_in_place(&mut z);
            let mut value = if gcv {
                let sse: f64 = used
                    .iter()
                    .map(|j| (row[*j] - z[*j]) * (row[*j] - z[*j]) * weights[*j])
                    .sum();
                if denominator <= f64::EPSILON {
                    f64::INFINITY
                } else {
                    sse / m / denominator
                }
            } else {
                let sse: f64 = used
                    .iter()
                    .map(|j| {
                        let scaled = (row[*j] - z[*j]) / (1.0 - h[*j]);
                        scaled * scaled * weights[*j]
                    })
                    .sum();
                if unstable {
                    f64::INFINITY
                } else {
                    (sse / m).sqrt()
                }
            };
            if value.is_nan() {
                value = f64::INFINITY;
            }
            totals[k] += value;
            if let Some(c) = criteria.as_mut() {
                c.row_mut(i)[k] = value;
            }
            if best && value < lowest[i] {
                lowest[i] = value;
                chosen[i] = k;
                out.row_mut(i).copy_from_slice(&z);
            }
        }
    }
    Ok(LambdaSearch {
        criteria,
        totals,
        best: best.then_some((out, chosen)),
    })
}

/// The first index of the smallest total (MATLAB's `min`; ties to the
/// smaller lambda): the pooled choice of `searchSmoothingLambda`.
pub fn first_minimum(totals: &[f64]) -> usize {
    let mut index = 0;
    for (k, total) in totals.iter().enumerate() {
        if *total < totals[index] {
            index = k;
        }
    }
    index
}

/// The pooled choice over `rows` of a criteria matrix: the criteria summed
/// over those rows in that order, then [`first_minimum`].
pub fn pooled_choice(criteria: &Mat, rows: &[usize]) -> usize {
    let totals: Vec<f64> = (0..criteria.cols)
        .map(|k| {
            let mut total = 0.0;
            for i in rows {
                total += criteria.get(*i, k);
            }
            total
        })
        .collect();
    first_minimum(&totals)
}

/// The corners of the lower convex hull of one spectrum over variable
/// position (PATworks' monotone-chain scan), the first and the last variable
/// among them.
pub(crate) fn lower_corners(spectrum: &[f64]) -> Vec<usize> {
    let count = spectrum.len();
    let mut vertices: Vec<usize> = Vec::with_capacity(count);
    for point in 0..count {
        while vertices.len() >= 2 {
            let first = vertices[vertices.len() - 2];
            let second = vertices[vertices.len() - 1];
            let cross = (second as f64 - first as f64) * (spectrum[point] - spectrum[first])
                - (spectrum[second] - spectrum[first]) * (point as f64 - first as f64);
            if cross > 0.0 {
                break;
            }
            vertices.pop();
        }
        vertices.push(point);
    }
    vertices
}

/// PATworks `lowerConvexBaseline`: the lower convex hull of one spectrum,
/// interpolated linearly between its corners. At a corner it is the
/// spectrum's own value, as `interp1` gives at a sample point and PATworks'
/// exported program does, so that exactly 0 is left there: `ya + (yb - ya)`
/// can miss `yb` by a rounding, which a later scaler would take for a signal.
pub fn rubberband(spectrum: &[f64]) -> Vec<f64> {
    let mut baseline = spectrum.to_vec();
    for pair in lower_corners(spectrum).windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let (ya, yb) = (spectrum[a], spectrum[b]);
        for (t, value) in baseline.iter_mut().enumerate().take(b).skip(a + 1) {
            *value = ya + (yb - ya) * ((t - a) as f64 / (b - a) as f64);
        }
    }
    baseline
}

/// MATLAB `median` of a non-empty slice (sorted in place).
fn median(values: &mut [f64]) -> f64 {
    crate::sort::sort_f64(values);
    let m = values.len();
    if m % 2 == 1 {
        values[m / 2]
    } else {
        (values[m / 2 - 1] + values[m / 2]) / 2.0
    }
}

/// PATworks `HampelFilter.applyFilter` on one row: a value replaced by the
/// local median where [`hampel_points`] finds it.
pub fn hampel(row: &[f64], window: usize, threshold: f64, min_deviation: f64, out: &mut [f64]) {
    out.copy_from_slice(row);
    hampel_points(row, window, threshold, min_deviation, |j, centre, _| {
        out[j] = centre;
    });
}

/// The points of one row that the Hampel filter replaces, in order, as
/// `found(column, local median, robust standard deviation)`: the moving
/// median and median absolute deviation over `window` variables (`movmedian`
/// and `movmad` with `Endpoints="shrink"`), and a point further than
/// `max(min_deviation, threshold * 1.4826 * MAD)` from the median.
pub fn hampel_points(
    row: &[f64],
    window: usize,
    threshold: f64,
    min_deviation: f64,
    mut found: impl FnMut(usize, f64, f64),
) {
    // 1 / Phi^-1(0.75), as in PATworks.
    const SCALE: f64 = 1.482602218505602;
    let half = window / 2;
    let p = row.len();
    let mut buffer = Vec::with_capacity(window.min(p));
    for j in 0..p {
        let (lo, hi) = (j.saturating_sub(half), j.saturating_add(half).min(p - 1));
        buffer.clear();
        buffer.extend_from_slice(&row[lo..=hi]);
        let centre = median(&mut buffer);
        buffer.iter_mut().for_each(|v| *v = (*v - centre).abs());
        let sigma = SCALE * median(&mut buffer);
        if (row[j] - centre).abs() > min_deviation.max(threshold * sigma) {
            found(j, centre, sigma);
        }
    }
}

/// PATworks `RNV.normalizeBlock` on one row: subtract the percentile
/// (linear interpolation between sorted values, numpy's default) and divide
/// by the population standard deviation of the values at or below it, plus
/// `epsilon`. Returns that deviation.
pub fn rnv(row: &[f64], percentile: f64, epsilon: f64, out: &mut [f64]) -> f64 {
    let p = row.len();
    let mut ordered = row.to_vec();
    crate::sort::sort_f64(&mut ordered);
    // 1-based position, as PATworks computes it (the fraction then rounds
    // as there).
    let position = 1.0 + (p - 1) as f64 * percentile / 100.0;
    let (left, right) = (position.floor(), position.ceil());
    let fraction = position - left;
    let (low, high) = (ordered[left as usize - 1], ordered[right as usize - 1]);
    let difference = high - low;
    let cutoff = if fraction < 0.5 {
        low + fraction * difference
    } else {
        high - (1.0 - fraction) * difference
    };
    let selected: Vec<f64> = row.iter().copied().filter(|v| *v <= cutoff).collect();
    let count = selected.len() as f64;
    let centre = selected.iter().sum::<f64>() / count;
    let spread = (selected
        .iter()
        .map(|v| (v - centre) * (v - centre))
        .sum::<f64>()
        / count)
        .sqrt();
    let divisor = spread + epsilon;
    for (o, x) in out.iter_mut().zip(row) {
        *o = (x - cutoff) / divisor;
    }
    spread
}

/// A fitted EMSC model (PATworks `EMSC.fitCore`).
#[derive(Clone, Debug, PartialEq)]
pub struct EmscModel {
    /// p x terms: polynomial, reference, interferents, interferent components.
    pub design: Mat,
    /// terms x p pseudo-inverse of the weighted design.
    pub operator: Mat,
    pub weights: Vec<f64>,
    pub reference: Vec<f64>,
    /// Column of the reference in the design.
    pub reference_term: usize,
}

/// Interferent loadings: the leading right singular vectors of the "bad"
/// spectra, as many as asked for and at most their numerical rank.
pub fn interferent_loadings(samples: &Mat, components: usize) -> Vec<Vec<f64>> {
    let svd = svd_econ(samples);
    let largest = svd.s.iter().cloned().fold(0.0, f64::max);
    let tolerance = samples.rows.max(samples.cols) as f64 * ulp(largest);
    let rank = svd.s.iter().filter(|s| **s > tolerance).count();
    (0..components.min(rank)).map(|k| svd.v.column(k)).collect()
}

/// MATLAB `eps(x)`.
fn ulp(x: f64) -> f64 {
    let x = x.abs();
    if x == 0.0 {
        f64::from_bits(1)
    } else if !x.is_finite() {
        f64::NAN
    } else {
        f64::from_bits(x.to_bits() + 1) - x
    }
}

impl EmscModel {
    /// Design `[1, t, ..., t^order, reference, interferents...]` over
    /// `t = linspace(-1, 1, p)` and the pseudo-inverse of the weighted design
    /// with NumPy `lstsq`'s rank cutoff (`eps * max(size) * s_max`).
    pub fn new(
        order: usize,
        reference: Vec<f64>,
        extra_columns: &[Vec<f64>],
        weights: Vec<f64>,
    ) -> EmscModel {
        let p = reference.len();
        let grid: Vec<f64> = if p == 1 {
            vec![-1.0]
        } else {
            let step = 2.0 / (p - 1) as f64;
            let mut g: Vec<f64> = (0..p).map(|j| -1.0 + j as f64 * step).collect();
            g[p - 1] = 1.0;
            g
        };
        let mut columns: Vec<Vec<f64>> = (0..=order)
            .map(|k| grid.iter().map(|t| t.powi(k as i32)).collect())
            .collect();
        columns.push(reference.clone());
        columns.extend(extra_columns.iter().cloned());
        let design = Mat::from_columns(p, &columns);
        let terms = columns.len();
        let mut weighted = design.clone();
        for (j, w) in weights.iter().enumerate() {
            weighted.row_mut(j).iter_mut().for_each(|v| *v *= w);
        }
        let svd = svd_econ(&weighted);
        let largest = svd.s.iter().cloned().fold(0.0, f64::max);
        let tolerance = f64::EPSILON * p.max(terms) as f64 * largest;
        let mut operator = Mat::zeros(terms, p);
        for (k, s) in svd.s.iter().enumerate() {
            if *s > tolerance {
                for t in 0..terms {
                    let vt = svd.v.get(t, k) / s;
                    for (o, u) in operator.row_mut(t).iter_mut().zip(svd.u.column(k)) {
                        *o += vt * u;
                    }
                }
            }
        }
        EmscModel {
            design,
            operator,
            weights,
            reference,
            reference_term: order + 1,
        }
    }

    /// The slope of one spectrum against the reference; `None` when it is
    /// only rounding ([`undefined_slope`]).
    pub fn slope(&self, row: &[f64]) -> Option<f64> {
        let weighted: Vec<f64> = row.iter().zip(&self.weights).map(|(x, w)| x * w).collect();
        let operator = self.operator.row(self.reference_term);
        let slope = crate::matrix::dot(operator, &weighted);
        (!undefined_slope(row, &self.weights, slope, operator)).then_some(slope)
    }

    /// `EMSC.normalizeRows` for one spectrum: NaN without a slope.
    pub fn correct(&self, row: &[f64], out: &mut [f64]) {
        if self.slope(row).is_none() {
            out.fill(f64::NAN);
            return;
        }
        let weighted: Vec<f64> = row.iter().zip(&self.weights).map(|(x, w)| x * w).collect();
        let mut coefficients: Vec<f64> = (0..self.operator.rows)
            .map(|t| crate::matrix::dot(self.operator.row(t), &weighted))
            .collect();
        let slope = coefficients[self.reference_term];
        coefficients[self.reference_term] = 0.0;
        for (j, (o, x)) in out.iter_mut().zip(row).enumerate() {
            let baseline = crate::matrix::dot(self.design.row(j), &coefficients);
            *o = (x - baseline) / slope;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_criteria_matrix_too_large_for_memory_is_an_error_not_a_trap() {
        for (n, g) in [(usize::MAX / 2, 4), (1 << 31, 1 << 31)] {
            assert_eq!(
                criteria_matrix(n, g).unwrap_err().id,
                "patworks:preprocessing:CriteriaTooLarge"
            );
        }
        assert_eq!(criteria_matrix(3, 4).unwrap().data.len(), 12);
    }

    #[test]
    fn streamed_totals_choose_as_the_matrix_does() {
        let x = Mat::new(
            3,
            30,
            (0..90).map(|k| ((k * 7919) % 23) as f64 / 7.0).collect(),
        )
        .unwrap();
        let grid = [0.1, 1.0, 10.0, 100.0];
        for gcv in [true, false] {
            let s = search_lambda(&x, &grid, gcv, &[1.0; 30], true, true).unwrap();
            let criteria = s.criteria.unwrap();
            assert_eq!(
                first_minimum(&s.totals),
                pooled_choice(&criteria, &[0, 1, 2])
            );
            let (_, chosen) = s.best.unwrap();
            for (i, k) in chosen.iter().enumerate() {
                assert_eq!(*k, first_minimum(criteria.row(i)));
            }
        }
    }
}
