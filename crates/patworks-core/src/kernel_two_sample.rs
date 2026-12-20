//! `patworks.monitoring.kernelTwoSampleTest`: the unbiased squared maximum
//! mean discrepancy (MMD², Gretton et al. 2012, J. Mach. Learn. Res. 13,
//! 723-773) between two sets of spectra with a Gaussian kernel
//! `exp(-d^2 / (2 s^2))`, and a permutation p-value.
//!
//! As PATworks: replicate scans are averaged per specimen first (the caller
//! passes 0-based specimen groups, in order of first appearance); the kernel
//! scale defaults to the median of all pooled pairwise distances (the median
//! of the positive ones when that is zero); distances come from the centred,
//! rescaled Gram matrix with exact refinement of near-ties (`pairDistances`);
//! the null statistics recompute MMD² with a random subset of the pooled
//! units as the smaller group; `p = (1 + #{null >= MMD² - 8 N eps}) / (B + 1)`.
//!
//! Departure from PATworks: the subsets are drawn from MATLAB's mt19937ar
//! stream with the given seed, but by a partial Fisher-Yates shuffle
//! of 0..N-1 started afresh for each permutation (`j = i + floor(rand (N - i))`), not by MATLAB's built-in
//! `randperm(stream, N, k)`, whose algorithm is not published. The null
//! distribution is the same; the individual null statistics, and so the
//! p-value for a seed, differ from MATLAB's.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mt19937::Mt19937;

fn invalid(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// Options (defaults: no permutations, pooled median, seed 2300, 256 MiB).
#[derive(Clone, Debug, PartialEq)]
pub struct KernelTestOptions {
    pub num_permutations: usize,
    pub kernel_scale: Option<f64>,
    pub seed: u32,
    pub max_kernel_bytes: f64,
}

impl Default for KernelTestOptions {
    fn default() -> Self {
        KernelTestOptions {
            num_permutations: 0,
            kernel_scale: None,
            seed: 2300,
            max_kernel_bytes: 256.0 * 1024.0 * 1024.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct KernelTestResult {
    pub mmd2: f64,
    /// NaN without permutations.
    pub p_value: f64,
    pub extreme_count: usize,
    pub bandwidth: f64,
    /// "specified", "pooled median", "pooled positive median" or "constant spectra".
    pub bandwidth_method: &'static str,
    pub null_statistics: Vec<f64>,
    pub reference_units: usize,
    pub new_units: usize,
    pub reference_scan_counts: Vec<usize>,
    pub new_scan_counts: Vec<usize>,
    pub estimated_bytes: f64,
}

/// `unitMeans`: the mean spectrum of each group (0-based, consecutive codes).
fn unit_means(x: &Mat, groups: Option<&[usize]>) -> Result<(Mat, Vec<usize>)> {
    let groups = match groups {
        None => return Ok((x.clone(), vec![1; x.rows])),
        Some(g) => g,
    };
    if groups.len() != x.rows {
        return Err(invalid(
            "patworks:monitoring:KernelSpecimens",
            format!(
                "Supply one specimen ID per row ({} rows, {} IDs).",
                x.rows,
                groups.len()
            ),
        ));
    }
    let count = groups.iter().copied().max().map_or(0, |m| m + 1);
    let mut counts = vec![0usize; count];
    let mut means = Mat::zeros(count, x.cols);
    for (row, &g) in groups.iter().enumerate() {
        counts[g] += 1;
        for (m, v) in means.row_mut(g).iter_mut().zip(x.row(row)) {
            *m += v;
        }
    }
    for g in 0..count {
        let c = counts[g] as f64;
        means.row_mut(g).iter_mut().for_each(|m| *m /= c);
    }
    Ok((means, counts))
}

/// `pairDistances`: the N x N Euclidean distances (row-major) and the lower
/// triangle in MATLAB's column-major order `Dmat(tril(true(N), -1))`.
fn pair_distances(x: &Mat) -> Result<(Vec<f64>, Vec<f64>)> {
    let (n, p) = (x.rows, x.cols);
    let mean = x.column_means();
    let mut xc = x.clone();
    for i in 0..n {
        for (v, m) in xc.row_mut(i).iter_mut().zip(&mean) {
            *v -= m;
        }
    }
    let max_abs = xc.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    if max_abs == 0.0 {
        return Ok((vec![0.0; n * n], vec![0.0; n * (n - 1) / 2]));
    }
    xc.data.iter_mut().for_each(|v| *v /= max_abs);
    let sq: Vec<f64> = (0..n)
        .map(|i| xc.row(i).iter().map(|v| v * v).sum())
        .collect();
    let range = || {
        invalid(
            "patworks:monitoring:KernelScale",
            "Pairwise distances exceed numeric range. Rescale the spectra.",
        )
    };
    if sq.iter().any(|v| !v.is_finite()) {
        return Err(range());
    }
    let mut d = vec![0.0; n * n];
    for i in 0..n {
        for j in i + 1..n {
            let gram: f64 = xc.row(i).iter().zip(xc.row(j)).map(|(a, b)| a * b).sum();
            let d2 = (sq[i] + sq[j] - 2.0 * gram).max(0.0);
            let value = if d2 <= 1e-11 * (sq[i] + sq[j]) {
                // Cancellation-prone: the exact difference.
                let exact: f64 = xc
                    .row(i)
                    .iter()
                    .zip(xc.row(j))
                    .map(|(a, b)| (a - b) * (a - b))
                    .sum();
                exact.sqrt() * max_abs
            } else {
                max_abs * d2.sqrt()
            };
            d[i * n + j] = value;
            d[j * n + i] = value;
        }
    }
    let _ = p;
    let mut lower = Vec::with_capacity(n * (n - 1) / 2);
    for j in 0..n {
        for i in j + 1..n {
            lower.push(d[i * n + j]);
        }
    }
    if lower.iter().any(|v| !v.is_finite()) {
        return Err(range());
    }
    Ok((d, lower))
}

/// `mmd`: the unbiased MMD² with `selected` as one group.
fn mmd(k: &[f64], n_total: usize, row_sums: &[f64], total: f64, selected: &[usize]) -> f64 {
    let n = selected.len();
    let m = n_total - n;
    let mut within = 0.0;
    for &i in selected {
        for &j in selected {
            within += k[i * n_total + j];
        }
    }
    let across: f64 = selected.iter().map(|&i| row_sums[i]).sum::<f64>() - within;
    let other = total - within - 2.0 * across;
    within / (n * (n - 1)) as f64 + other / (m * (m - 1)) as f64 - 2.0 * across / (n * m) as f64
}

/// The test of `reference` against `incoming` (same columns); specimen
/// groups for both or neither.
pub fn kernel_two_sample_test(
    reference: &Mat,
    incoming: &Mat,
    reference_groups: Option<&[usize]>,
    new_groups: Option<&[usize]>,
    options: &KernelTestOptions,
) -> Result<KernelTestResult> {
    for x in [reference, incoming] {
        if !x.is_finite() {
            return Err(invalid(
                "MATLAB:validators:mustBeFinite",
                "The spectra must be finite (no NaN or Inf).",
            ));
        }
    }
    if reference.cols != incoming.cols {
        return Err(invalid(
            "patworks:monitoring:KernelWidth",
            "Both matrices must contain the same features.",
        ));
    }
    if let Some(s) = options.kernel_scale {
        if !(s.is_finite() && s > 0.0) {
            return Err(invalid(
                "MATLAB:validators:mustBePositive",
                "KernelScale must be a positive finite number.",
            ));
        }
    }
    if !(options.max_kernel_bytes.is_finite() && options.max_kernel_bytes > 0.0) {
        return Err(invalid(
            "MATLAB:validators:mustBePositive",
            "MaxKernelBytes must be a positive whole number.",
        ));
    }
    if reference_groups.is_some() != new_groups.is_some() {
        return Err(invalid(
            "patworks:monitoring:KernelSpecimens",
            "Supply specimen identifiers for both populations.",
        ));
    }
    let (reference, reference_counts) = unit_means(reference, reference_groups)?;
    let (incoming, new_counts) = unit_means(incoming, new_groups)?;
    let (n, m) = (reference.rows, incoming.rows);
    if n.min(m) < 2 {
        return Err(invalid(
            "patworks:monitoring:KernelUnits",
            "At least two units in each population are required.",
        ));
    }
    let total_units = n + m;
    let mut pooled = Mat::zeros(total_units, reference.cols);
    pooled.data[..reference.data.len()].copy_from_slice(&reference.data);
    pooled.data[reference.data.len()..].copy_from_slice(&incoming.data);
    let b = options.num_permutations;
    let constant = (0..total_units).all(|i| pooled.row(i) == pooled.row(0));
    let mut bytes = 8.0 * b as f64;
    if !constant {
        bytes += 24.0 * (total_units as f64) * (total_units as f64);
    }
    if bytes > options.max_kernel_bytes {
        return Err(invalid(
            "patworks:monitoring:KernelMemory",
            format!(
                "Estimated pairwise working storage is {:.1} MiB. Use fewer independent units or increase MaxKernelBytes.",
                bytes / 1048576.0
            ),
        ));
    }
    let mut method = "specified";
    let (statistic, bandwidth, null) = if constant {
        let bandwidth = match options.kernel_scale {
            Some(s) => s,
            None => {
                method = "constant spectra";
                0.0
            }
        };
        (0.0, bandwidth, vec![0.0; b])
    } else {
        let (d, distances) = pair_distances(&pooled)?;
        let bandwidth = match options.kernel_scale {
            Some(s) => s,
            None => {
                let mut value = crate::bias_correction::median(&distances);
                method = "pooled median";
                if value == 0.0 {
                    let positive: Vec<f64> =
                        distances.iter().copied().filter(|&v| v > 0.0).collect();
                    value = crate::bias_correction::median(&positive);
                    method = "pooled positive median";
                }
                value
            }
        };
        let mut k: Vec<f64> = d
            .iter()
            .map(|v| (-0.5 * (v / bandwidth) * (v / bandwidth)).exp())
            .collect();
        for i in 0..total_units {
            k[i * total_units + i] = 0.0;
        }
        let row_sums: Vec<f64> = (0..total_units)
            .map(|i| k[i * total_units..(i + 1) * total_units].iter().sum())
            .collect();
        let total: f64 = row_sums.iter().sum();
        let small = n.min(m);
        let selected: Vec<usize> = if m < n {
            (n..n + m).collect()
        } else {
            (0..n).collect()
        };
        let statistic = mmd(&k, total_units, &row_sums, total, &selected);
        let mut stream = Mt19937::matlab(options.seed);
        let mut null = Vec::with_capacity(b);
        let mut pool: Vec<usize> = Vec::with_capacity(total_units);
        for _ in 0..b {
            pool.clear();
            pool.extend(0..total_units);
            for i in 0..small {
                let j = i
                    + ((stream.rand() * (total_units - i) as f64).floor() as usize)
                        .min(total_units - i - 1);
                pool.swap(i, j);
            }
            let mut indices = pool[..small].to_vec();
            crate::sort::sort_usize(&mut indices);
            null.push(mmd(&k, total_units, &row_sums, total, &indices));
        }
        (statistic, bandwidth, null)
    };
    let (p_value, extreme) = if b > 0 {
        let threshold = statistic - 8.0 * total_units as f64 * f64::EPSILON;
        let extreme = null.iter().filter(|&&v| v >= threshold).count();
        ((1 + extreme) as f64 / (b + 1) as f64, extreme)
    } else {
        (f64::NAN, 0)
    };
    Ok(KernelTestResult {
        mmd2: statistic,
        p_value,
        extreme_count: extreme,
        bandwidth,
        bandwidth_method: method,
        null_statistics: null,
        reference_units: n,
        new_units: m,
        reference_scan_counts: reference_counts,
        new_scan_counts: new_counts,
        estimated_bytes: bytes,
    })
}
