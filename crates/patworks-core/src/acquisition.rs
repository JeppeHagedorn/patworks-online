//! Which samples to send for reference analysis next. Ports of
//! `+patworks/+modelSelection/nextReferenceSample.m` (improved greedy
//! sampling, Wu, Lin and Huang 2019, Inf. Sci.) and `selectAssayBatch.m`
//! (Gaussian-process uncertainty and far-apart clusters).
//!
//! Specimens are given as 0-based codes per row (first appearance order, as
//! `unique(..., 'stable')`); the callers map their labels to codes. Rows
//! and specimens are 0-based.

use crate::error::{Error, Result};
use crate::matrix::Mat;

/// `Method` of nextReferenceSample.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AcquisitionMethod {
    /// Product of the X and the predicted-response distance to the same
    /// calibration specimen (default).
    Igs,
    /// Predicted-response distance only.
    Gsy,
    /// X distance only.
    Gsx,
}

impl AcquisitionMethod {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "igs" => Ok(Self::Igs),
            "gsy" => Ok(Self::Gsy),
            "gsx" => Ok(Self::Gsx),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Method must be \"igs\", \"gsy\" or \"gsx\"; got \"{text}\"."),
            )),
        }
    }
}

/// One candidate specimen of the ranking.
#[derive(Clone, Debug, PartialEq)]
pub struct RankedCandidate {
    /// 0-based candidate specimen (pool code).
    pub pool_unit: usize,
    /// Scans of the specimen.
    pub scan_count: usize,
    /// Mean prediction of its scans.
    pub predicted: f64,
    pub score: f64,
    /// 0-based calibration specimen that limits the score.
    pub limiting_calibration: usize,
    pub predictor_distance: f64,
    pub response_distance: f64,
}

/// The result of nextReferenceSample.
#[derive(Clone, Debug, PartialEq)]
pub struct NextReference {
    /// Pool rows of the chosen specimen.
    pub rows: Vec<usize>,
    /// Every candidate, best first (score descending, then pool order).
    pub ranking: Vec<RankedCandidate>,
    /// Candidates with the top score.
    pub top_tie_count: usize,
}

fn response_error() -> Error {
    Error::new(
        "patworks:modelSelection:ReferenceResponse",
        "Supply one finite numeric response or prediction per spectrum.",
    )
}

/// Rows averaged per specimen code: (means, counts, first row of each).
fn specimen_means(x: &Mat, codes: &[usize]) -> (Mat, Vec<usize>, Vec<usize>) {
    let m = codes.iter().copied().max().map_or(0, |c| c + 1);
    let mut counts = vec![0usize; m];
    let mut first = vec![usize::MAX; m];
    for (i, c) in codes.iter().enumerate() {
        counts[*c] += 1;
        if first[*c] == usize::MAX {
            first[*c] = i;
        }
    }
    let mut out = Mat::zeros(m, x.cols);
    // As MATLAB's sparse averaging matrix: the sum of row / count.
    for (i, c) in codes.iter().enumerate() {
        let inv = 1.0 / counts[*c] as f64;
        for (o, v) in out.row_mut(*c).iter_mut().zip(x.row(i)) {
            *o += inv * v;
        }
    }
    (out, counts, first)
}

fn check_codes(codes: &[usize], n: usize) -> Result<()> {
    let bad = codes.len() != n || {
        let mut next = 0;
        codes.iter().any(|&c| {
            if c > next {
                true
            } else {
                if c == next {
                    next += 1;
                }
                false
            }
        })
    };
    if bad {
        return Err(Error::new(
            "patworks:modelSelection:ReferenceGroups",
            "Specimen IDs must contain one label per sample, coded in order of first appearance.",
        ));
    }
    Ok(())
}

/// `spectralDistance` (Euclidean) of each row of `a` to `c`: the scaled norm
/// `s * sqrt(sum((d / s)^2))` with `s` the largest |d|.
fn scaled_distance(a: &[f64], c: &[f64]) -> f64 {
    let scale = a
        .iter()
        .zip(c)
        .map(|(x, y)| (x - y).abs())
        .fold(0.0, f64::max);
    let s = if scale == 0.0 || scale.is_infinite() {
        1.0
    } else {
        scale
    };
    s * a
        .iter()
        .zip(c)
        .map(|(x, y)| {
            let d = (x - y) / s;
            d * d
        })
        .sum::<f64>()
        .sqrt()
}

/// nextReferenceSample. `cal_codes` / `pool_codes`: specimen code per row,
/// or `None` (each row its own specimen); both or neither (checked by the
/// caller, which also checks that no specimen is in both populations).
pub fn next_reference_sample(
    x_cal: &Mat,
    y_cal: &[f64],
    x_pool: &Mat,
    predicted_pool: &[f64],
    method: AcquisitionMethod,
    cal_codes: Option<&[usize]>,
    pool_codes: Option<&[usize]>,
) -> Result<NextReference> {
    if x_cal.cols != x_pool.cols {
        return Err(Error::new(
            "patworks:modelSelection:ReferenceWidth",
            "Calibration and pool predictors must have the same width.",
        ));
    }
    if y_cal.len() != x_cal.rows || y_cal.iter().any(|v| !v.is_finite()) {
        return Err(response_error());
    }
    if predicted_pool.len() != x_pool.rows || predicted_pool.iter().any(|v| !v.is_finite()) {
        return Err(response_error());
    }
    if cal_codes.is_some() != pool_codes.is_some() {
        return Err(Error::new(
            "patworks:modelSelection:ReferenceGroups",
            "Supply specimen IDs for both the calibration and candidate rows.",
        ));
    }
    let own = |n: usize| (0..n).collect::<Vec<usize>>();
    let cal_codes = cal_codes.map_or_else(|| own(x_cal.rows), <[usize]>::to_vec);
    let pool_codes = pool_codes.map_or_else(|| own(x_pool.rows), <[usize]>::to_vec);
    check_codes(&cal_codes, x_cal.rows)?;
    check_codes(&pool_codes, x_pool.rows)?;
    let (cal, _, cal_first) = specimen_means(x_cal, &cal_codes);
    for (i, c) in cal_codes.iter().enumerate() {
        if y_cal[i] != y_cal[cal_first[*c]] {
            return Err(Error::new(
                "patworks:modelSelection:ReferenceConflict",
                "Replicates of one calibration specimen have different reference values.",
            ));
        }
    }
    let y_spec: Vec<f64> = cal_first.iter().map(|&i| y_cal[i]).collect();
    let (pool, counts, _) = specimen_means(x_pool, &pool_codes);
    let predicted_mat = Mat::new(predicted_pool.len(), 1, predicted_pool.to_vec())?;
    let (predicted, _, _) = specimen_means(&predicted_mat, &pool_codes);
    let predicted = predicted.data;

    let n = pool.rows;
    let mut scores = vec![f64::INFINITY; n];
    let mut limiting = vec![0usize; n];
    let mut dxs = vec![0.0; n];
    let mut dys = vec![0.0; n];
    for k in 0..cal.rows {
        for i in 0..n {
            let dx = scaled_distance(pool.row(i), cal.row(k));
            let dy = (predicted[i] - y_spec[k]).abs();
            let distance = match method {
                AcquisitionMethod::Igs => dx * dy,
                AcquisitionMethod::Gsy => dy,
                AcquisitionMethod::Gsx => dx,
            };
            if !distance.is_finite() {
                return Err(Error::new(
                    "patworks:modelSelection:ReferenceNumerics",
                    "Rescale predictors or responses so the acquisition distances are finite.",
                ));
            }
            if distance < scores[i] {
                scores[i] = distance;
                limiting[i] = k;
                dxs[i] = dx;
                dys[i] = dy;
            }
        }
    }
    // sortrows by Score descending, PoolUnit ascending.
    let mut order: Vec<usize> = (0..n).collect();
    crate::sort::sort_indices_by(&mut order, &mut |a, b| {
        scores[b]
            .partial_cmp(&scores[a])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.cmp(&b))
    });
    let ranking: Vec<RankedCandidate> = order
        .iter()
        .map(|&u| RankedCandidate {
            pool_unit: u,
            scan_count: counts[u],
            predicted: predicted[u],
            score: scores[u],
            limiting_calibration: limiting[u],
            predictor_distance: dxs[u],
            response_distance: dys[u],
        })
        .collect();
    let best = ranking.first().map(|r| r.pool_unit);
    let rows = match best {
        Some(b) => (0..pool_codes.len())
            .filter(|&i| pool_codes[i] == b)
            .collect(),
        None => Vec::new(),
    };
    let top = best.map_or(0, |b| scores.iter().filter(|s| **s == scores[b]).count());
    Ok(NextReference {
        rows,
        ranking,
        top_tie_count: top,
    })
}

/// One specimen of selectAssayBatch's ranking.
#[derive(Clone, Debug, PartialEq)]
pub struct AssaySpecimen {
    /// 0-based cluster.
    pub cluster: usize,
    pub predictive_variance: f64,
    pub silhouette: f64,
    pub selected: bool,
}

/// The result of selectAssayBatch.
#[derive(Clone, Debug, PartialEq)]
pub struct AssayBatch {
    /// The chosen specimens (codes), cluster by cluster.
    pub selected: Vec<usize>,
    /// One entry per specimen, in code order.
    pub ranking: Vec<AssaySpecimen>,
}

/// `max(0, |a_i|^2 + |b_j|^2 - 2 a_i . b_j)`.
fn squared_distance(a: &Mat, b: &Mat) -> Mat {
    let na: Vec<f64> = (0..a.rows)
        .map(|i| a.row(i).iter().map(|v| v * v).sum())
        .collect();
    let nb: Vec<f64> = (0..b.rows)
        .map(|i| b.row(i).iter().map(|v| v * v).sum())
        .collect();
    let mut out = Mat::zeros(a.rows, b.rows);
    for i in 0..a.rows {
        for j in 0..b.rows {
            let d: f64 = a.row(i).iter().zip(b.row(j)).map(|(x, y)| x * y).sum();
            out.data[i * b.rows + j] = (na[i] + nb[j] - 2.0 * d).max(0.0);
        }
    }
    out
}

/// Lower Cholesky factor of a symmetric positive definite matrix.
fn cholesky_lower(a: &Mat) -> Result<Mat> {
    let n = a.rows;
    let mut l = Mat::zeros(n, n);
    for j in 0..n {
        let mut d = a.get(j, j);
        for k in 0..j {
            d -= l.get(j, k) * l.get(j, k);
        }
        if !(d > 0.0) {
            return Err(Error::new(
                "MATLAB:posdef",
                "Matrix must be positive definite.",
            ));
        }
        let d = d.sqrt();
        l.data[j * n + j] = d;
        for i in j + 1..n {
            let mut s = a.get(i, j);
            for k in 0..j {
                s -= l.get(i, k) * l.get(j, k);
            }
            l.data[i * n + j] = s / d;
        }
    }
    Ok(l)
}

/// selectAssayBatch: `x`, `y` the assayed calibration, `pool` the candidate
/// scans with `pool_codes` (specimen code per scan, first-appearance order).
pub fn select_assay_batch(
    x: &Mat,
    y: &[f64],
    pool: &Mat,
    pool_codes: &[usize],
    batch_size: usize,
    noise: f64,
) -> Result<AssayBatch> {
    if batch_size < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "BatchSize must be a positive whole number.",
        ));
    }
    if !(noise > 0.0) || !noise.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "Noise must be a positive finite number.",
        ));
    }
    if y.len() != x.rows || y.iter().any(|v| !v.is_finite()) || !x.is_finite() || !pool.is_finite()
    {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            "Supply one finite response per assayed spectrum.",
        ));
    }
    if x.cols != pool.cols
        || pool_codes.len() != pool.rows
        || check_codes(pool_codes, pool.rows).is_err()
    {
        return Err(Error::new(
            "patworks:modelSelection:Pool",
            "Provide compatible spectral widths and a specimen ID for every candidate.",
        ));
    }
    let (pool, _, _) = specimen_means(pool, pool_codes);
    let m = pool.rows;
    let k = batch_size;
    if k > m {
        return Err(Error::new(
            "patworks:modelSelection:Size",
            "Batch size exceeds distinct candidate specimens.",
        ));
    }
    let center = x.column_means();
    let shift = |a: &Mat| {
        let mut out = a.clone();
        for i in 0..out.rows {
            for (v, c) in out.row_mut(i).iter_mut().zip(&center) {
                *v -= c;
            }
        }
        out
    };
    let xc = shift(x);
    let pc = shift(&pool);
    let train = squared_distance(&xc, &xc);
    let mut off: Vec<f64> = train.data.iter().copied().filter(|v| *v > 0.0).collect();
    if off.is_empty() {
        return Err(Error::new(
            "patworks:modelSelection:Rank",
            "Provide distinct assayed spectra.",
        ));
    }
    crate::sort::sort_f64(&mut off);
    let h = off.len();
    let length2 = if h % 2 == 1 {
        off[h / 2]
    } else {
        (off[h / 2 - 1] + off[h / 2]) / 2.0
    };
    let n = x.rows;
    let mut kernel = Mat::zeros(n, n);
    for (o, t) in kernel.data.iter_mut().zip(&train.data) {
        *o = (-t / (2.0 * length2)).exp();
    }
    for i in 0..n {
        kernel.data[i * n + i] += noise;
    }
    let l = cholesky_lower(&kernel)?;
    let cross = squared_distance(&xc, &pc);
    let mean_y = y.iter().sum::<f64>() / n as f64;
    let var_y = if n > 1 {
        y.iter().map(|v| (v - mean_y) * (v - mean_y)).sum::<f64>() / (n - 1) as f64
    } else {
        0.0
    };
    let mut uncertainty = vec![0.0; m];
    let mut z = vec![0.0; n];
    for (j, u) in uncertainty.iter_mut().enumerate() {
        // Forward substitution L z = cross(:, j).
        for i in 0..n {
            let mut s = (-cross.get(i, j) / (2.0 * length2)).exp();
            for t in 0..i {
                s -= l.get(i, t) * z[t];
            }
            z[i] = s / l.get(i, i);
        }
        let ss: f64 = z.iter().map(|v| v * v).sum();
        *u = (1.0 - ss).max(0.0) * var_y;
    }

    let distance = {
        let mut d = squared_distance(&pc, &pc);
        for v in &mut d.data {
            *v = v.sqrt();
        }
        d
    };
    let argmax = |values: &[f64]| -> usize {
        let mut best = 0;
        for (i, v) in values.iter().enumerate() {
            if *v > values[best] || (values[best].is_nan() && !v.is_nan()) {
                best = i;
            }
        }
        best
    };
    let first = argmax(&uncertainty);
    let mut seeds = vec![first];
    let mut nearest: Vec<f64> = distance.column(first);
    for _ in 1..k {
        for s in &seeds {
            nearest[*s] = f64::NEG_INFINITY;
        }
        let next = argmax(&nearest);
        seeds.push(next);
        for (i, v) in nearest.iter_mut().enumerate() {
            *v = v.min(distance.get(i, next));
        }
    }
    let mut group: Vec<usize> = (0..m)
        .map(|i| {
            let mut best = 0;
            for (s, &seed) in seeds.iter().enumerate() {
                if distance.get(i, seed) < distance.get(i, seeds[best]) {
                    best = s;
                }
            }
            best
        })
        .collect();
    for (s, &seed) in seeds.iter().enumerate() {
        group[seed] = s;
    }
    let mut typical = vec![0.0; m];
    let mut choice = Vec::with_capacity(k);
    for j in 0..k {
        let members: Vec<usize> = (0..m).filter(|&i| group[i] == j).collect();
        let count = members.len();
        if k > 1 && count > 1 {
            for &i in &members {
                let within = members.iter().map(|&o| distance.get(i, o)).sum::<f64>()
                    / (count - 1).max(1) as f64;
                let mut other = f64::INFINITY;
                for h in (0..k).filter(|h| *h != j) {
                    let others: Vec<usize> = (0..m).filter(|&o| group[o] == h).collect();
                    let mean = others.iter().map(|&o| distance.get(i, o)).sum::<f64>()
                        / others.len() as f64;
                    other = other.min(mean);
                }
                typical[i] = (other - within) / other.max(within).max(f64::EPSILON);
            }
        }
        let merit: Vec<f64> = members
            .iter()
            .map(|&i| uncertainty[i] * (1.0 + typical[i]) / 2.0)
            .collect();
        choice.push(members[argmax(&merit)]);
    }
    let ranking = (0..m)
        .map(|i| AssaySpecimen {
            cluster: group[i],
            predictive_variance: uncertainty[i],
            silhouette: typical[i],
            selected: choice.contains(&i),
        })
        .collect();
    Ok(AssayBatch {
        selected: choice,
        ranking,
    })
}
