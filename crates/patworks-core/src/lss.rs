//! Loading space standardization (`patworks.adaptation.LoadingSpaceStandardization`,
//! Chen, Morris and Martin 2005, Anal. Chem. 77, 1376-1384, as restated by
//! Chen and Martin 2007, J. Chemom. 21, 198-207, eqs 5-8), with
//! `+internal/lssFit.m`, `lssLoadings.m` and `lssApply.m`.
//!
//! A designed set (the same samples measured at several temperatures) gives
//! how the spectral loadings change with temperature: the designed spectra
//! averaged over the K levels are decomposed by an uncentred SVD,
//! `Xmean = T P'`; the loadings at level k are `P(t_k)' = pinv(T) X(t_k)`;
//! and a polynomial in the scaled temperature `z = (t - centre)/halfWidth`
//! is fitted to every loading element. A spectrum x measured at t becomes
//! `x + s (P(t_ref) - P(t))'` with `s = x pinv(P(t)')`.
//!
//! Sample labels arrive as 0-based group indices (PATworks' `unique` of the
//! labels, sorted); the caller maps its labels.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::svd::svd_econ;

fn invalid(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// What `transform` does with temperatures outside the designed range.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Extrapolation {
    Error,
    Warn,
    Allow,
}

impl Extrapolation {
    pub fn parse(text: &str) -> Result<Extrapolation> {
        match text {
            "error" => Ok(Extrapolation::Error),
            "warn" => Ok(Extrapolation::Warn),
            "allow" => Ok(Extrapolation::Allow),
            _ => Err(invalid(
                "MATLAB:validators:mustBeMember",
                format!("Extrapolation must be \"error\", \"warn\" or \"allow\"; got \"{text}\"."),
            )),
        }
    }
}

/// `LoadingSpaceStandardization` options (defaults 2, 2, median level, "error", 0).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LssOptions {
    pub num_components: usize,
    pub polynomial_order: usize,
    /// None: the median of the designed levels.
    pub reference_temperature: Option<f64>,
    pub extrapolation: Extrapolation,
    pub level_tolerance: f64,
}

impl Default for LssOptions {
    fn default() -> Self {
        LssOptions {
            num_components: 2,
            polynomial_order: 2,
            reference_temperature: None,
            extrapolation: Extrapolation::Error,
            level_tolerance: 0.0,
        }
    }
}

/// A fitted loading space standardization.
#[derive(Clone, Debug)]
pub struct Lss {
    pub options: LssOptions,
    /// The K designed temperature levels, ascending.
    pub levels: Vec<f64>,
    /// [lowest, highest] designed temperature (of the rows, not the levels).
    pub range: [f64; 2],
    pub reference_temperature: f64,
    pub center: f64,
    pub half_width: f64,
    /// `coefficients[d]` is the p x A matrix of the coefficient of z^d.
    pub coefficients: Vec<Mat>,
    /// p x A loadings at the reference temperature.
    pub reference_loadings: Mat,
    /// All singular values of the designed mean spectra.
    pub singular_values: Vec<f64>,
    pub num_design_samples: usize,
    pub columns: usize,
}

/// MATLAB `pinv(A)` (tolerance `max(size(A)) * eps(norm(A))`), n x m for an
/// m x n matrix.
pub(crate) fn pinv(a: &Mat) -> Mat {
    let svd = svd_econ(a);
    let (m, n) = (a.rows, a.cols);
    let mut out = Mat::zeros(n, m);
    let first = match svd.s.first() {
        Some(&s) => s,
        None => return out,
    };
    let tolerance = m.max(n) as f64 * crate::influence::eps_of(first);
    for (c, &s) in svd.s.iter().enumerate() {
        if s <= tolerance {
            continue;
        }
        for i in 0..n {
            let vi = svd.v.get(i, c) / s;
            if vi == 0.0 {
                continue;
            }
            let row = out.row_mut(i);
            for (j, o) in row.iter_mut().enumerate() {
                *o += vi * svd.u.get(j, c);
            }
        }
    }
    out
}

fn check_temperatures(values: &[f64], what: &str) -> Result<()> {
    if values.iter().any(|v| !v.is_finite()) {
        return Err(invalid(
            "patworks:adaptation:InvalidTemperature",
            format!("Metadata.{what} must be a finite real numeric vector."),
        ));
    }
    Ok(())
}

/// `temperatureLevels`: sorted distinct temperatures, values within
/// `tolerance` of their sorted neighbour sharing a level placed at the mean
/// of its rows (at the exact value when all its rows are equal). Returns
/// each row's 0-based level and the levels.
fn temperature_levels(temperature: &[f64], tolerance: f64) -> (Vec<usize>, Vec<f64>) {
    let order = crate::sort::order_by_f64_keys(temperature);
    let mut index = vec![0usize; temperature.len()];
    let mut level = 0usize;
    for (k, &row) in order.iter().enumerate() {
        if k > 0 && temperature[row] - temperature[order[k - 1]] > tolerance {
            level += 1;
        }
        index[row] = level;
    }
    let count = if temperature.is_empty() { 0 } else { level + 1 };
    let mut sum = vec![0.0; count];
    let mut n = vec![0usize; count];
    let mut lowest = vec![f64::INFINITY; count];
    let mut highest = vec![f64::NEG_INFINITY; count];
    // accumarray adds in row order.
    for (row, &l) in index.iter().enumerate() {
        sum[l] += temperature[row];
        n[l] += 1;
        lowest[l] = lowest[l].min(temperature[row]);
        highest[l] = highest[l].max(temperature[row]);
    }
    let levels = (0..count)
        .map(|l| {
            if lowest[l] == highest[l] {
                lowest[l]
            } else {
                sum[l] / n[l] as f64
            }
        })
        .collect();
    (index, levels)
}

/// Horner's rule over `coefficients` at the scaled temperature `z`.
fn loadings_at(coefficients: &[Mat], z: f64) -> Mat {
    let last = coefficients.len() - 1;
    let mut out = coefficients[last].clone();
    for d in (0..last).rev() {
        for (o, c) in out.data.iter_mut().zip(&coefficients[d].data) {
            *o = *o * z + c;
        }
    }
    out
}

impl Lss {
    /// `fitWithContextCore` on the designed set: `design` (rows), each row's
    /// 0-based sample index and temperature.
    pub fn fit(
        design: &Mat,
        samples: &[usize],
        temperature: &[f64],
        options: LssOptions,
    ) -> Result<Lss> {
        let rows = design.rows;
        if options.num_components == 0 || options.polynomial_order == 0 {
            return Err(invalid(
                "MATLAB:validators:mustBePositive",
                "NumComponents and PolynomialOrder must be positive integers.",
            ));
        }
        if !(options.level_tolerance.is_finite() && options.level_tolerance >= 0.0) {
            return Err(invalid(
                "MATLAB:validators:mustBeNonnegative",
                "LevelTolerance must be a finite number of at least 0.",
            ));
        }
        if let Some(r) = options.reference_temperature {
            if !r.is_finite() {
                return Err(invalid(
                    "MATLAB:validators:mustBeFinite",
                    "ReferenceTemperature must be finite.",
                ));
            }
        }
        if rows == 0 || design.cols == 0 {
            return Err(invalid(
                "MATLAB:validators:mustBeNonempty",
                "The designed spectra must not be empty.",
            ));
        }
        if !design.is_finite() {
            return Err(invalid(
                "MATLAB:validators:mustBeFinite",
                "The designed spectra must be finite (no NaN or Inf).",
            ));
        }
        if temperature.is_empty() {
            return Err(invalid(
                "patworks:adaptation:MissingTemperature",
                "The temperature of every designed spectrum is needed.",
            ));
        }
        check_temperatures(temperature, "Temperature")?;
        if temperature.len() != rows {
            return Err(invalid(
                "patworks:adaptation:TemperatureSize",
                format!(
                    "The designed temperatures must hold one value per spectrum ({rows}), not {}.",
                    temperature.len()
                ),
            ));
        }
        if samples.len() != rows {
            return Err(invalid(
                "patworks:adaptation:SampleIDsSize",
                format!(
                    "The sample labels must hold one label per designed spectrum ({rows}), not {}.",
                    samples.len()
                ),
            ));
        }
        let sample_count = samples.iter().copied().max().map_or(0, |m| m + 1);
        let (level_index, levels) = temperature_levels(temperature, options.level_tolerance);
        let level_count = levels.len();
        if level_count < options.polynomial_order + 1 {
            return Err(invalid(
                "patworks:adaptation:TooFewLevels",
                format!(
                    "PolynomialOrder={} needs at least {} temperature levels; the designed set has {level_count}.",
                    options.polynomial_order,
                    options.polynomial_order + 1
                ),
            ));
        }
        let p = design.cols;
        let cells = sample_count * level_count;
        let mut counts = vec![0usize; cells];
        let mut means = vec![0.0; cells * p];
        for row in 0..rows {
            let cell = samples[row] + level_index[row] * sample_count;
            counts[cell] += 1;
            for (m, v) in means[cell * p..(cell + 1) * p]
                .iter_mut()
                .zip(design.row(row))
            {
                *m += v;
            }
        }
        if counts.iter().any(|&c| c == 0) {
            let incomplete = (0..sample_count)
                .filter(|&s| (0..level_count).any(|l| counts[s + l * sample_count] == 0))
                .count();
            return Err(invalid(
                "patworks:adaptation:IncompleteDesign",
                format!(
                    "{incomplete} of {sample_count} designed samples are not measured at all {level_count} temperature levels. Every sample must be measured at every level: remove incomplete samples, give set-point temperatures, or set LevelTolerance to merge nearly equal temperatures."
                ),
            ));
        }
        if options.num_components > sample_count.min(p) {
            return Err(invalid(
                "patworks:adaptation:TooManyComponents",
                format!(
                    "NumComponents ({}) cannot exceed the number of designed samples ({sample_count}) or variables ({p}).",
                    options.num_components
                ),
            ));
        }
        for (cell, &c) in counts.iter().enumerate() {
            for m in means[cell * p..(cell + 1) * p].iter_mut() {
                *m /= c as f64;
            }
        }
        // cell (sample s, level l) at s + l * sample_count.
        let cell_matrix = |l: usize| {
            Mat::new(
                sample_count,
                p,
                means[l * sample_count * p..(l + 1) * sample_count * p].to_vec(),
            )
            .expect("cell block")
        };
        let lowest = levels[0];
        let highest = levels[level_count - 1];
        let reference = match options.reference_temperature {
            None => crate::bias_correction::median(&levels),
            Some(r) => {
                if r < lowest || r > highest {
                    return Err(invalid(
                        "patworks:adaptation:ReferenceOutOfRange",
                        format!("ReferenceTemperature ({r}) must lie within the designed temperature levels ({lowest} to {highest})."),
                    ));
                }
                r
            }
        };

        // lssFit.
        let a = options.num_components;
        let mut average = Mat::zeros(sample_count, p);
        for l in 0..level_count {
            let block = &means[l * sample_count * p..(l + 1) * sample_count * p];
            for (o, v) in average.data.iter_mut().zip(block) {
                *o += v;
            }
        }
        for o in average.data.iter_mut() {
            *o /= level_count as f64;
        }
        let svd = svd_econ(&average);
        let first = svd.s[0];
        let available = svd
            .s
            .iter()
            .filter(|&&s| s > sample_count.max(p) as f64 * f64::EPSILON * first)
            .count();
        if a > available {
            return Err(invalid(
                "patworks:adaptation:TooManyComponents",
                format!("NumComponents ({a}) exceeds the rank ({available}) of the mean spectra of the designed samples; measure more distinct samples or lower NumComponents."),
            ));
        }
        let center = (lowest + highest) / 2.0;
        let half_width = (highest - lowest) / 2.0;
        let order = options.polynomial_order;
        let mut basis = Mat::zeros(level_count, order + 1);
        for (k, &level) in levels.iter().enumerate() {
            let z = (level - center) / half_width;
            for d in 0..=order {
                basis.data[k * (order + 1) + d] = z.powi(d as i32);
            }
        }
        // atLevels(k, :): (left(:, 1:A)' * cells(:, :, k)) ./ retained, A x p.
        let mut at_levels = Mat::zeros(level_count, a * p);
        for l in 0..level_count {
            let block = cell_matrix(l);
            for c in 0..a {
                let s = svd.s[c];
                for j in 0..p {
                    let mut sum = 0.0;
                    for i in 0..sample_count {
                        sum += svd.u.get(i, c) * block.get(i, j);
                    }
                    // Column-major reshape of the A x p block: (c, j) at c + j A.
                    at_levels.data[l * a * p + c + j * a] = sum / s;
                }
            }
        }
        let inverse = pinv(&basis); // (order + 1) x K
        let mut coefficients: Vec<Mat> = (0..=order).map(|_| Mat::zeros(p, a)).collect();
        for (d, coefficient) in coefficients.iter_mut().enumerate() {
            for column in 0..a * p {
                let mut sum = 0.0;
                for k in 0..level_count {
                    sum += inverse.get(d, k) * at_levels.get(k, column);
                }
                let (c, j) = (column % a, column / a);
                coefficient.data[j * a + c] = sum;
            }
        }
        let reference_loadings = loadings_at(&coefficients, (reference - center) / half_width);
        let mut low = f64::INFINITY;
        let mut high = f64::NEG_INFINITY;
        for &t in temperature {
            low = low.min(t);
            high = high.max(t);
        }
        Ok(Lss {
            options,
            levels,
            range: [low, high],
            reference_temperature: reference,
            center,
            half_width,
            coefficients,
            reference_loadings,
            singular_values: svd.s.clone(),
            num_design_samples: sample_count,
            columns: p,
        })
    }

    /// The p x A loadings at a temperature.
    pub fn loadings(&self, temperature: f64) -> Mat {
        loadings_at(
            &self.coefficients,
            (temperature - self.center) / self.half_width,
        )
    }

    /// `transformWithContextCore`: standardise each row of `x`, measured at
    /// `temperature` (one value per row, or one for all), to the reference
    /// temperature. Returns the spectra and the warning raised (empty or
    /// `TemperatureOutOfRange` with Extrapolation "warn").
    pub fn transform(&self, x: &Mat, temperature: &[f64]) -> Result<(Mat, Vec<String>)> {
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
        if temperature.is_empty() {
            return Err(invalid(
                "patworks:adaptation:MissingTemperature",
                "Pass the temperature of every spectrum.",
            ));
        }
        check_temperatures(temperature, "Temperature")?;
        let expanded: Vec<f64> = if temperature.len() == 1 {
            vec![temperature[0]; x.rows]
        } else {
            temperature.to_vec()
        };
        if expanded.len() != x.rows {
            return Err(invalid(
                "patworks:adaptation:TemperatureSize",
                format!(
                    "The temperature must hold one value per spectrum ({}), not {}.",
                    x.rows,
                    temperature.len()
                ),
            ));
        }
        let mut warnings = Vec::new();
        let outside: Vec<f64> = expanded
            .iter()
            .copied()
            .filter(|&t| t < self.range[0] || t > self.range[1])
            .collect();
        if !outside.is_empty() && self.options.extrapolation != Extrapolation::Allow {
            let low = expanded.iter().copied().fold(f64::INFINITY, f64::min);
            let high = expanded.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            let detail = format!(
                "{} spectra have a temperature outside the designed range ({} to {}); observed {low} to {high}.",
                outside.len(),
                self.range[0],
                self.range[1]
            );
            if self.options.extrapolation == Extrapolation::Error {
                return Err(invalid(
                    "patworks:adaptation:TemperatureOutOfRange",
                    format!("{detail} Set Extrapolation=\"warn\" or \"allow\" to extrapolate."),
                ));
            }
            warnings.push(format!(
                "{detail} The loading polynomials are extrapolated. (patworks:adaptation:TemperatureOutOfRange)"
            ));
        }
        // lssApply: rows sharing a temperature are solved together.
        let mut distinct = expanded.clone();
        crate::sort::sort_f64(&mut distinct);
        distinct.dedup();
        let mut out = x.clone();
        let a = self.options.num_components;
        for &t in &distinct {
            let current = self.loadings(t); // p x A
            let inverse = pinv(&current); // A x p
                                          // change = (Pref - P(t))' : A x p.
            let p = self.columns;
            for (row, _) in expanded.iter().enumerate().filter(|(_, &v)| v == t) {
                let values = x.row(row);
                let mut scores = vec![0.0; a];
                for (c, s) in scores.iter_mut().enumerate() {
                    *s = (0..p).map(|j| values[j] * inverse.get(c, j)).sum();
                }
                let target = out.row_mut(row);
                for (j, o) in target.iter_mut().enumerate() {
                    let mut sum = 0.0;
                    for (c, s) in scores.iter().enumerate() {
                        sum += s * (self.reference_loadings.get(j, c) - current.get(j, c));
                    }
                    *o = values[j] + sum;
                }
            }
        }
        Ok((out, warnings))
    }
}
