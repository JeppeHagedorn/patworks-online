//! Detector gain and read variance from dark scans or from repeat scans of a
//! stable material (photon transfer): PATworks
//! `+preprocessing/estimateDetectorNoise.m`.
//!
//! One scan at a dark-corrected level L has variance `gain L + read variance`
//! (counts^2). Dark scans give the read variance; the variance of repeats
//! against their level gives both, as a gamma model with identity link fitted
//! by reweighted least squares, points in the far upper tail left out.
//!
//! Rows, channels and groups are 0-based.

use crate::cosmic_rays::{median, median_variance};
use crate::erfc::erfc;
use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::sort::sort_by_f64_keys;
use crate::specfun::{chi2_quantile, gamma_inc_upper};

pub const DARK_ASSUMPTIONS: [&str; 4] = [
    "Darks at the exposure time and temperature of the sample acquisitions",
    "Noise independent between repeats; the fixed-pattern offset cancels in the differences",
    "Read variance = read noise + dark-current shot noise + quantization at that exposure",
    "Cosmic rays add charge: only positive excursions are flagged",
];

pub const TRANSFER_ASSUMPTIONS: [&str; 5] = [
    "Spectra in counts, dark-subtracted (or dark given)",
    "Each group: repeat acquisitions of one stable sample at constant source power",
    "No axis drift between the acquisitions of a group",
    "Poisson photon statistics and a linear detector below the saturation level",
    "Noise independent between acquisitions and channels",
];

/// PATworks' `darks` estimate.
#[derive(Clone, Debug, PartialEq)]
pub struct Darks {
    pub read_variance: f64,
    pub read_variance_se: f64,
    pub degrees_of_freedom: usize,
    /// Channels without a hit and below saturation.
    pub used: usize,
    /// Mean per channel without the hits.
    pub mean_dark: Vec<f64>,
    /// Variance per channel, hits included.
    pub variance: Vec<f64>,
    /// `""`, `"CosmicRay"` or `"Saturated"` per channel.
    pub reasons: Vec<&'static str>,
    /// (row, channel) of every hit, by row and then channel.
    pub hits: Vec<(usize, usize)>,
    pub median_read_variance: f64,
    pub consistency_constant: f64,
    pub nominal_se: f64,
    pub dispersion: f64,
    pub channel_variance_sd: f64,
    pub min_channel_variance: f64,
    pub max_channel_variance: f64,
    pub warnings: Vec<String>,
}

/// PATworks' `photonTransfer` estimate. The points run over the groups, and
/// inside a group over the channels.
#[derive(Clone, Debug, PartialEq)]
pub struct Transfer {
    pub gain: f64,
    pub gain_se: f64,
    pub read_variance: f64,
    pub read_variance_se: f64,
    pub degrees_of_freedom: usize,
    pub used: usize,
    pub level: Vec<f64>,
    pub variance: Vec<f64>,
    pub fitted: Vec<f64>,
    /// `""`, `"Outlier"` or `"Saturated"` per point.
    pub reasons: Vec<&'static str>,
    /// Pearson dispersion, about 1.
    pub dispersion: f64,
    /// Upper tail probability below which a point is left out.
    pub alpha: f64,
    pub excluded: usize,
    pub iterations: usize,
    pub converged: bool,
    pub curvature: Curvature,
    pub scale_check: ScaleCheck,
    pub warnings: Vec<String>,
}

/// The square term of a second fit.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Curvature {
    pub coefficient: f64,
    pub se: f64,
    pub z_score: f64,
    pub significant: bool,
    pub relative_effect: f64,
}

/// Whether the scans of a group differ by a common scale.
#[derive(Clone, Debug, PartialEq)]
pub struct ScaleCheck {
    /// Per row, relative to the mean of its group (NaN where it is unknown).
    pub scales: Vec<f64>,
    pub statistic: f64,
    pub degrees_of_freedom: usize,
    pub p_value: f64,
}

fn fail<T>(id: &'static str, message: String) -> Result<T> {
    Err(Error::new(id, message))
}

fn check(x: &[f64], n: usize, p: usize) -> Result<()> {
    if p == 0 || x.len() != n * p {
        return fail(
            "patworks:preprocessing:DetectorNoiseInput",
            "The spectra must be a non-empty matrix with one row per scan.".into(),
        );
    }
    if x.iter().any(|v| !v.is_finite()) {
        return fail(
            "patworks:preprocessing:DetectorNoiseNonFinite",
            "The spectra have missing or infinite values. Remove those channels first.".into(),
        );
    }
    if n < 2 {
        return fail(
            "patworks:preprocessing:DetectorNoiseRepeats",
            format!("At least two repeat scans are needed; there is {n}."),
        );
    }
    Ok(())
}

fn all_saturated<T>(level: f64) -> Result<T> {
    fail(
        "patworks:preprocessing:DetectorNoiseSaturated",
        format!("Every channel is at or above the saturation level ({level})."),
    )
}

/// Mean and sample variance.
fn moments(values: impl Iterator<Item = f64> + Clone) -> (f64, f64) {
    let count = values.clone().count() as f64;
    let mean = values.clone().sum::<f64>() / count;
    let squares: f64 = values.map(|v| (v - mean) * (v - mean)).sum();
    (mean, squares / (count - 1.0))
}

/// Read variance and mean dark spectrum from `k` dark scans (`d` row-major,
/// `k` x `p`).
pub fn darks(
    d: &[f64],
    k: usize,
    p: usize,
    threshold: f64,
    saturation_level: f64,
) -> Result<Darks> {
    check(d, k, p)?;
    let nu = (k - 1) as f64;
    let column = |j: usize| (0..k).map(move |i| d[i * p + j]);
    let saturated: Vec<bool> = (0..p)
        .map(|j| column(j).any(|v| v >= saturation_level))
        .collect();
    let mut kept: Vec<f64> = Vec::new();
    let variance: Vec<f64> = (0..p).map(|j| moments(column(j)).1).collect();
    kept.extend((0..p).filter(|&j| !saturated[j]).map(|j| variance[j]));
    if kept.is_empty() {
        return all_saturated(saturation_level);
    }
    let open = kept.len();
    let constant = nu / chi2_quantile(0.5, nu);
    let start = constant * median(&mut kept);
    let sd = (start * (1.0 + median_variance(k - 1))).sqrt();
    let mut hits = vec![Vec::new(); k];
    let mut hit = vec![0usize; p];
    let mut mean_dark = Vec::with_capacity(p);
    let mut others = Vec::with_capacity(k);
    for j in 0..p {
        let mut clean = 0.0;
        for i in 0..k {
            let value = d[i * p + j];
            others.clear();
            others.extend(
                column(j)
                    .enumerate()
                    .filter(|(r, _)| *r != i)
                    .map(|(_, v)| v),
            );
            if sd > 0.0 && value - median(&mut others) > threshold * sd {
                hits[i].push((i, j));
                hit[j] += 1;
            } else {
                clean += value;
            }
        }
        // The lowest value is never above the median of the others, so at
        // least one scan is left.
        mean_dark.push(clean / (k - hit[j]) as f64);
    }
    let used: Vec<f64> = (0..p)
        .filter(|&j| !saturated[j] && hit[j] == 0)
        .map(|j| variance[j])
        .collect();
    if used.is_empty() {
        return fail(
            "patworks:preprocessing:DetectorNoiseTooFew",
            "No dark channel is free of cosmic rays and saturation.".into(),
        );
    }
    let n = used.len();
    let count = n as f64;
    let (rv, spread) = moments(used.iter().copied());
    let nominal_se = rv * (2.0 / (nu * count)).sqrt();
    let excluded = open - n;
    let mut warnings = Vec::new();
    if excluded as f64 > 0.05 * open as f64 {
        warnings.push(format!(
            "ManyExcluded: {excluded} of {open} channels have a cosmic-ray hit; check the darks (light leak, hot pixels, threshold)."
        ));
    }
    Ok(Darks {
        read_variance: rv,
        read_variance_se: if n > 1 {
            (spread / count).sqrt()
        } else {
            nominal_se
        },
        degrees_of_freedom: (k - 1) * n,
        used: n,
        mean_dark,
        reasons: (0..p)
            .map(|j| match (saturated[j], hit[j]) {
                (true, _) => "Saturated",
                (false, 0) => "",
                _ => "CosmicRay",
            })
            .collect(),
        hits: hits.concat(),
        median_read_variance: constant * median(&mut used.clone()),
        consistency_constant: constant,
        nominal_se,
        dispersion: if n > 1 && rv > 0.0 {
            spread / (2.0 * rv * rv / nu)
        } else {
            f64::NAN
        },
        channel_variance_sd: spread.sqrt(),
        min_channel_variance: used.iter().copied().fold(f64::INFINITY, f64::min),
        max_channel_variance: used.iter().copied().fold(0.0, f64::max),
        variance,
        warnings,
    })
}

/// The options of [`transfer`].
#[derive(Clone, Debug, PartialEq)]
pub struct TransferOptions<'a> {
    /// Per row its group, 0 up to one below the number of groups.
    pub groups: &'a [usize],
    pub dark: Option<&'a [f64]>,
    /// Fixes the read variance; only the gain is then fitted.
    pub read_variance: Option<f64>,
    pub threshold: f64,
    pub saturation_level: f64,
}

/// Gain and read variance from repeat scans of stable materials (`x`
/// row-major, `n` x `p`).
pub fn transfer(x: &[f64], n: usize, p: usize, options: &TransferOptions) -> Result<Transfer> {
    check(x, n, p)?;
    let groups = options.groups;
    let count = groups.iter().max().map_or(0, |g| g + 1);
    if groups.len() != n {
        return fail(
            "patworks:preprocessing:DetectorNoiseGroups",
            format!("groups has {} entries for {n} spectra.", groups.len()),
        );
    }
    if let Some(dark) = options.dark {
        if dark.len() != p {
            return fail(
                "patworks:preprocessing:DetectorNoiseWidth",
                format!(
                    "dark has {} values; the spectra have {p} channels.",
                    dark.len()
                ),
            );
        }
        if dark.iter().any(|v| !v.is_finite()) {
            return fail(
                "patworks:preprocessing:DetectorNoiseInput",
                "dark must hold finite numbers.".into(),
            );
        }
    }
    let y: Vec<f64> = match options.dark {
        Some(dark) => x.iter().enumerate().map(|(k, v)| v - dark[k % p]).collect(),
        None => x.to_vec(),
    };
    let members: Vec<Vec<usize>> = (0..count)
        .map(|g| (0..n).filter(|&i| groups[i] == g).collect())
        .collect();
    let mut points = Points {
        level: Vec::with_capacity(count * p),
        variance: Vec::with_capacity(count * p),
        nu: Vec::with_capacity(count * p),
        usable: Vec::with_capacity(count * p),
    };
    for (g, rows) in members.iter().enumerate() {
        if rows.len() < 2 {
            return fail(
                "patworks:preprocessing:DetectorNoiseRepeats",
                format!(
                    "Group {} has {} scans; each group needs at least two.",
                    g + 1,
                    rows.len()
                ),
            );
        }
        for j in 0..p {
            let (mean, variance) = moments(rows.iter().map(|&i| y[i * p + j]));
            points.level.push(mean);
            points.variance.push(variance);
            points.nu.push((rows.len() - 1) as f64);
            points.usable.push(
                rows.iter()
                    .all(|&i| x[i * p + j] < options.saturation_level),
            );
        }
    }
    let open: Vec<f64> = (0..points.level.len())
        .filter(|&k| points.usable[k])
        .map(|k| points.level[k])
        .collect();
    if open.is_empty() {
        return all_saturated(options.saturation_level);
    }
    if open.len() < 8 {
        return fail(
            "patworks:preprocessing:DetectorNoiseTooFew",
            format!(
                "At least 8 unsaturated channels are needed; {} remain.",
                open.len()
            ),
        );
    }
    let top = open.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if top <= open.iter().copied().fold(f64::INFINITY, f64::min) {
        return no_levels("The levels do not vary; the gain needs a range of signal levels.");
    }
    let linear = points.fit(1, options)?;
    let quadratic = points.fit(2, options)?;
    // Coefficients run from the read variance (unless it is fixed) upwards.
    let (gain_at, rv, rv_se) = match options.read_variance {
        Some(fixed) => (0, fixed, 0.0),
        None => (1, linear.beta[0], linear.se[0]),
    };
    let (gain, gain_se) = (linear.beta[gain_at], linear.se[gain_at]);
    let (q, q_se) = (quadratic.beta[gain_at + 1], quadratic.se[gain_at + 1]);
    let base = options.read_variance.unwrap_or(quadratic.beta[0]);
    let z = q / q_se;
    let curvature = Curvature {
        coefficient: q,
        se: q_se,
        z_score: z,
        significant: z > 3.0,
        relative_effect: q * top * top / (base + quadratic.beta[gain_at] * top),
    };
    let scale_check = scale_check(&y, p, &members, &linear);
    let excluded = (0..linear.include.len())
        .filter(|&k| points.usable[k] && !linear.include[k])
        .count();
    let mut warnings = Vec::new();
    if z > 3.0 {
        warnings.push(format!("Curvature: the variance rises faster than linearly with the level (quadratic z = {z:.1}): multiplicative noise such as source flicker, laser power drift or a changing sample; the gain is biased high."));
    }
    if scale_check.p_value < 1e-3 {
        warnings.push(format!("ScaleVariation: the scans of a group differ by a common scale (chi-square {:.1} on {} degrees of freedom, p = {}): source flicker or drift; the gain is biased high.", scale_check.statistic, scale_check.degrees_of_freedom, short(scale_check.p_value)));
    }
    if gain <= 0.0 {
        warnings.push("GainNotPositive: the fitted gain is not positive; the levels span too little range or the spectra are not counts.".into());
    } else if gain_se > 0.1 * gain {
        warnings.push(format!(
            "GainUncertain: relative standard error {:.2}; add groups at other signal levels.",
            gain_se / gain
        ));
    }
    if rv < 0.0 {
        warnings.push("ReadVarianceNegative: the fitted intercept is negative; add a low-signal group or fix the read variance from dark scans.".into());
    }
    if excluded as f64 > 0.05 * open.len() as f64 {
        warnings.push(format!(
            "ManyExcluded: {excluded} of {} points are outliers of the noise model.",
            open.len()
        ));
    }
    if !(linear.converged && quadratic.converged) {
        warnings
            .push("NotConverged: the reweighted fit did not converge in 200 iterations.".into());
    }
    Ok(Transfer {
        gain,
        gain_se,
        read_variance: rv,
        read_variance_se: rv_se,
        degrees_of_freedom: linear.residual_df,
        used: linear.include.iter().filter(|k| **k).count(),
        reasons: (0..linear.include.len())
            .map(|k| match (points.usable[k], linear.include[k]) {
                (false, _) => "Saturated",
                (true, true) => "",
                (true, false) => "Outlier",
            })
            .collect(),
        level: points.level,
        variance: points.variance,
        fitted: linear.mu,
        dispersion: linear.dispersion,
        alpha: linear.alpha,
        excluded,
        iterations: linear.iterations,
        converged: linear.converged,
        curvature,
        scale_check,
        warnings,
    })
}

/// A small probability in three digits, as MATLAB's `%.3g`.
fn short(p: f64) -> String {
    if p == 0.0 {
        "0".into()
    } else {
        format!("{p:.2e}")
    }
}

fn no_levels<T>(message: &str) -> Result<T> {
    fail("patworks:preprocessing:DetectorNoiseLevels", message.into())
}

struct Points {
    level: Vec<f64>,
    variance: Vec<f64>,
    nu: Vec<f64>,
    usable: Vec<bool>,
}

struct Fit {
    beta: Vec<f64>,
    se: Vec<f64>,
    include: Vec<bool>,
    mu: Vec<f64>,
    dispersion: f64,
    residual_df: usize,
    alpha: f64,
    iterations: usize,
    converged: bool,
}

impl Points {
    /// PATworks' `transferFit`: E[v] = R + G L (+ Q L^2 for degree 2), var(v) = 2 mu^2 / nu.
    fn fit(&self, degree: i32, options: &TransferOptions) -> Result<Fit> {
        let total = self.level.len();
        let alpha = 0.5 * erfc(options.threshold / std::f64::consts::SQRT_2);
        let fixed = options.read_variance.is_some();
        let base = options.read_variance.unwrap_or(0.0);
        let powers: Vec<i32> = (i32::from(fixed)..=degree).collect();
        let index: Vec<usize> = (0..total).filter(|&k| self.usable[k]).collect();
        let s = index
            .iter()
            .map(|&k| self.level[k].abs())
            .fold(0.0, f64::max);
        let design: Vec<Vec<f64>> = powers
            .iter()
            .map(|&power| self.level.iter().map(|l| (l / s).powi(power)).collect())
            .collect();
        // The median of a chi-square variable, once per size of group.
        let mut middles: Vec<(f64, f64)> = Vec::new();
        let robust: Vec<f64> = (0..total)
            .map(|k| {
                let nu = self.nu[k];
                let middle = middles
                    .iter()
                    .find(|m| m.0 == nu)
                    .map(|m| m.1)
                    .unwrap_or_else(|| {
                        let middle = chi2_quantile(0.5, nu);
                        middles.push((nu, middle));
                        middle
                    });
                self.variance[k] * nu / middle
            })
            .collect();
        // The start: an unweighted line through the medians of up to 20 bins of level.
        let mut order = index.clone();
        sort_by_f64_keys(&mut order, &self.level);
        let n = order.len();
        let bins = (n / 10).clamp(2, 20);
        let mut start = Vec::with_capacity(bins);
        let mut target = Vec::with_capacity(bins);
        for b in 0..bins {
            let part = &order[b * n / bins..(b + 1) * n / bins];
            start.push(median(&mut part.iter().map(|&k| self.level[k]).collect::<Vec<_>>()) / s);
            target.push(median(&mut part.iter().map(|&k| robust[k]).collect::<Vec<_>>()) - base);
        }
        let columns = if fixed {
            vec![start]
        } else {
            vec![vec![1.0; bins], start]
        };
        let first = Qr::new(&columns);
        if !(inverse_of_gram(&first, columns.len()).0 >= 1e-12) {
            return no_levels(
                "The levels do not span a range; the gain needs a range of signal levels.",
            );
        }
        let mut beta = first.solve(&target);
        beta.resize(powers.len(), 0.0);
        let tiny = (1e-9 * median(&mut index.iter().map(|&k| robust[k]).collect::<Vec<_>>()))
            .max(f64::MIN_POSITIVE);
        let mean = |beta: &[f64]| -> Vec<f64> {
            (0..total)
                .map(|k| {
                    let line: f64 = design.iter().zip(beta).map(|(d, b)| d[k] * b).sum();
                    (line + base).max(tiny)
                })
                .collect()
        };
        // The weighted design and response over the included points.
        let weighted = |mu: &[f64], include: &[bool]| {
            let rows: Vec<usize> = (0..total).filter(|&k| include[k]).collect();
            let root: Vec<f64> = rows
                .iter()
                .map(|&k| (self.nu[k] / 2.0).sqrt() / mu[k])
                .collect();
            let columns: Vec<Vec<f64>> = design
                .iter()
                .map(|d| rows.iter().zip(&root).map(|(&k, w)| w * d[k]).collect())
                .collect();
            let response: Vec<f64> = rows
                .iter()
                .zip(&root)
                .map(|(&k, w)| w * (self.variance[k] - base))
                .collect();
            (columns, response)
        };
        let mut include: Vec<bool> = Vec::new();
        let mut converged = false;
        let mut iterations = 0;
        while iterations < 200 && !converged {
            iterations += 1;
            let mu = mean(&beta);
            let next: Vec<bool> = (0..total)
                .map(|k| {
                    self.usable[k]
                        && gamma_inc_upper(
                            self.nu[k] * self.variance[k] / (2.0 * mu[k]),
                            self.nu[k] / 2.0,
                        ) >= alpha
                })
                .collect();
            let too_few = "Too few points or levels remain to fit the noise model.";
            if next.iter().filter(|k| **k).count() <= powers.len() {
                return no_levels(too_few);
            }
            let (columns, response) = weighted(&mu, &next);
            let qr = Qr::new(&columns);
            if !(inverse_of_gram(&qr, powers.len()).0 >= 1e-12) {
                return no_levels(too_few);
            }
            let fresh = qr.solve(&response);
            let largest =
                |v: &mut dyn Iterator<Item = f64>| v.fold(0.0f64, |top, v| top.max(v.abs()));
            let moved = largest(&mut fresh.iter().zip(&beta).map(|(a, b)| a - b));
            converged =
                include == next && moved <= 1e-12 * largest(&mut beta.iter().copied()).max(1.0);
            include = next;
            beta = fresh;
        }
        let mu = mean(&beta);
        let (columns, response) = weighted(&mu, &include);
        let residual_df = response.len() - powers.len();
        let squares: f64 = (0..response.len())
            .map(|r| {
                let line: f64 = columns.iter().zip(&beta).map(|(c, b)| c[r] * b).sum();
                (response[r] - line) * (response[r] - line)
            })
            .sum();
        let dispersion = squares / residual_df as f64;
        let diagonal = inverse_of_gram(&Qr::new(&columns), powers.len()).1;
        let unscale: Vec<f64> = powers.iter().map(|&power| s.powi(power)).collect();
        Ok(Fit {
            beta: beta.iter().zip(&unscale).map(|(b, u)| b / u).collect(),
            se: diagonal
                .iter()
                .zip(&unscale)
                .map(|(d, u)| (dispersion * d).sqrt() / u)
                .collect(),
            include,
            mu,
            dispersion,
            residual_df,
            alpha,
            iterations,
            converged,
        })
    }
}

/// From the QR of A: the reciprocal 1-norm condition of `A'A`, and the
/// diagonal of its inverse.
fn inverse_of_gram(qr: &Qr, k: usize) -> (f64, Vec<f64>) {
    let r = qr.r_by_rows();
    // R^-1 by columns, then A'A = R'R and its inverse R^-1 R^-T.
    let mut inverse = vec![0.0; k * k];
    for c in 0..k {
        for i in (0..=c).rev() {
            let mut value = f64::from(i == c);
            for j in i + 1..=c {
                value -= r[i * k + j] * inverse[j * k + c];
            }
            inverse[i * k + c] = value / r[i * k + i];
        }
    }
    let entry = |a: &dyn Fn(usize, usize) -> f64| -> (f64, Vec<f64>) {
        let norm = (0..k)
            .map(|c| (0..k).map(|i| a(i, c).abs()).sum::<f64>())
            .fold(0.0, f64::max);
        (norm, (0..k).map(|i| a(i, i)).collect())
    };
    let gram = |i: usize, c: usize| (0..k).map(|t| r[t * k + i] * r[t * k + c]).sum::<f64>();
    let back = |i: usize, c: usize| {
        (0..k)
            .map(|t| inverse[i * k + t] * inverse[c * k + t])
            .sum::<f64>()
    };
    let (norm, _) = entry(&gram);
    let (inverse_norm, diagonal) = entry(&back);
    // A NaN or an infinity (a zero on the diagonal of R) is no condition number: 0.
    let condition = 1.0 / (norm * inverse_norm);
    (
        if condition.is_finite() {
            condition
        } else {
            0.0
        },
        diagonal,
    )
}

fn scale_check(y: &[f64], p: usize, members: &[Vec<usize>], fit: &Fit) -> ScaleCheck {
    let mut scales = vec![f64::NAN; y.len() / p];
    let mut statistic = 0.0;
    let mut df = 0;
    for (g, rows) in members.iter().enumerate() {
        let used: Vec<(usize, f64, f64)> = (0..p)
            .filter(|&j| fit.include[g * p + j])
            .map(|j| {
                let mean = rows.iter().map(|&i| y[i * p + j]).sum::<f64>() / rows.len() as f64;
                (j, mean, fit.mu[g * p + j])
            })
            .collect();
        let weight: f64 = used.iter().map(|(_, mean, mu)| mean * mean / mu).sum();
        if !(weight > 0.0) {
            continue;
        }
        for &i in rows {
            let shift: f64 = used
                .iter()
                .map(|&(j, mean, mu)| (y[i * p + j] - mean) * mean / mu)
                .sum();
            scales[i] = shift / weight;
            statistic += weight * scales[i] * scales[i];
        }
        df += rows.len() - 1;
    }
    ScaleCheck {
        scales,
        statistic,
        degrees_of_freedom: df,
        p_value: if df > 0 {
            gamma_inc_upper(statistic / 2.0, df as f64 / 2.0)
        } else {
            f64::NAN
        },
    }
}
