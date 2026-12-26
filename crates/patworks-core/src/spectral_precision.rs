//! Repeatability and reproducibility of spectra and of the results a fixed
//! model predicts from them. Port of
//! `patworks.validation.assessSpectralPrecision` and its estimator
//! (`+validation/+internal/{contrastDesign,pairMoments,fitComponents,
//! nestedIdentity}.m`).
//!
//! Model (PATworks' notes): scan i of material l is
//! `x_i = m_l + sum_f u_f(ID) + e_i` at every wavelength, with independent
//! zero-mean random effects per Preparation, Day, Analyst, Instrument and Lab
//! ID. For two scans of one material and condition the mean cancels and
//! `E[(x_i - x_j)^2]/2 = s2_scan + sum of s2_f of the factors whose IDs
//! differ`. Pairs are pooled by the exact set of factors they share (subset
//! grouping and Moebius inversion, no scan-by-scan matrix), and the
//! components are the pair-weighted least-squares solution (signed) and its
//! nonnegative counterpart (MATLAB's `lsqnonneg`, Lawson-Hanson).
//!
//! The study table is resolved by the caller (`web/patworks.js`: column
//! names, `ColumnMap`, identifier text, the join on scan ids, acquisition
//! order as numbers) into a [`Study`]; everything from the exclusion reasons
//! on is here. Results are tables of row objects ([`Value`]), the layout of
//! PATworks' result struct with camelCase names.
//!
//! Random draws. The bootstrap intervals use one `RandStream('mt19937ar',
//! Seed=seed)` in PATworks' order (per draw: one scan error per row, then
//! one effect per ID of each factor, in the sorted order of the IDs), each
//! standard normal the inverse normal CDF of one `rand` (MATLAB's `randn`,
//! a ziggurat, cannot be reproduced here): the same stream for every column,
//! so a channel equal to a response gets the response's interval, but other
//! numbers than PATworks for the same seed.

use crate::error::{Error, Result};
use crate::json::Value;
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::sort::{sort_f64, sort_indices_by};
use crate::specfun::norm_ppf;
use crate::svd::svd_econ;
use std::cmp::Ordering;

/// PATworks' canonical precision factors, in their order.
pub const FACTORS: [&str; 5] = ["Preparation", "Day", "Analyst", "Instrument", "Lab"];
pub(crate) const SCOPES: [&str; 4] = ["scan", "repeatability", "intermediate", "reproducibility"];
pub(crate) const ESTIMATED: &str =
    "Estimated from independent random effects at a common material level.";

fn err(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// The study, one entry per scan (row of X), resolved by the caller.
#[derive(Clone, Debug)]
pub struct Study {
    /// Common material (None: missing).
    pub material: Vec<Option<String>>,
    pub scan_id: Vec<String>,
    pub condition: Vec<String>,
    /// The factors present, in canonical order, with their IDs (None: missing).
    pub factors: Vec<(String, Vec<Option<String>>)>,
    /// Acquisition order (NaN: missing).
    pub order: Vec<f64>,
    /// Given exclusion reasons, trimmed ("" = none).
    pub exclusion: Vec<String>,
    pub alignment: String,
    pub order_basis: String,
}

#[derive(Clone, Debug)]
pub struct Options {
    /// Sorted, unique, 1 included.
    pub scans: Vec<usize>,
    pub preparations: Vec<usize>,
    /// Index into SCOPES.
    pub scope: usize,
    pub target: f64,
    pub cost: [f64; 2],
    pub baseline: Option<String>,
    pub num_simulations: usize,
    pub seed: u32,
    pub confidence: f64,
    pub spectral_intervals: bool,
    pub by_material: bool,
}

impl Options {
    /// PATworks' checks of NumSimulations, TargetSD and Cost, and the grids
    /// with 1 added.
    pub fn new(
        scans: &[usize],
        preparations: &[usize],
        scope: &str,
        target: f64,
        cost: [f64; 2],
        num_simulations: usize,
        seed: u32,
        confidence: f64,
    ) -> Result<Options> {
        if num_simulations == 1 {
            return Err(err(
                "patworks:validation:Simulations",
                "Use zero for point estimates or at least two bootstrap draws.",
            ));
        }
        if !target.is_nan() && !(target.is_finite() && target > 0.0) {
            return Err(err(
                "patworks:validation:Limit",
                "TargetSD must be NaN (none) or a positive finite SD.",
            ));
        }
        if !(cost.iter().all(|c| c.is_nan()) || cost.iter().all(|c| c.is_finite() && *c > 0.0)) {
            return Err(err(
                "patworks:validation:Cost",
                "Cost must be [NaN NaN] or two positive finite costs [preparation scan].",
            ));
        }
        let scope = SCOPES
            .iter()
            .position(|s| *s == scope)
            .ok_or_else(|| err("MATLAB:validators:mustBeMember", "Scope must be \"scan\", \"repeatability\", \"intermediate\" or \"reproducibility\"."))?;
        if scans.is_empty()
            || preparations.is_empty()
            || scans.contains(&0)
            || preparations.contains(&0)
        {
            return Err(err(
                "MATLAB:validators:mustBePositive",
                "ScansPerResult and PreparationsPerResult must be nonempty positive whole numbers.",
            ));
        }
        if !(confidence > 0.0 && confidence < 1.0) {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThan",
                "Confidence must be between 0 and 1.",
            ));
        }
        Ok(Options {
            scans: unique_with_one(scans),
            preparations: unique_with_one(preparations),
            scope,
            target,
            cost,
            baseline: None,
            num_simulations,
            seed,
            confidence,
            spectral_intervals: false,
            by_material: false,
        })
    }
}

fn unique_with_one(values: &[usize]) -> Vec<usize> {
    let mut v: Vec<usize> = std::iter::once(1).chain(values.iter().copied()).collect();
    crate::sort::sort_usize(&mut v);
    v.dedup();
    v
}

/// The fixed model of the study.
pub enum Model<'a> {
    None,
    /// p-by-q coefficients: predictions `X b` of the used scans.
    Coefficients(&'a Mat),
    /// Predictions of the used scans (one row each), from a fitted pipeline.
    Predictions(&'a Mat),
}

// ------------------------------------------------------------------ helpers

/// MATLAB `findgroups` of labels: 0-based group numbers in sorted label order.
pub(crate) fn find_groups(labels: &[&str]) -> (Vec<usize>, usize) {
    let mut order: Vec<usize> = (0..labels.len()).collect();
    sort_indices_by(&mut order, &mut |a, b| labels[a].cmp(labels[b]));
    let mut groups = vec![0; labels.len()];
    let mut count = 0;
    for (k, &i) in order.iter().enumerate() {
        if k > 0 && labels[i] != labels[order[k - 1]] {
            count += 1;
        }
        groups[i] = count;
    }
    (groups, if labels.is_empty() { 0 } else { count + 1 })
}

/// `[~,~,g] = unique(keys,'rows')`: 0-based group of each row in sorted row order.
fn unique_rows(keys: &[Vec<usize>]) -> (Vec<usize>, usize) {
    let mut order: Vec<usize> = (0..keys.len()).collect();
    sort_indices_by(&mut order, &mut |a, b| keys[a].cmp(&keys[b]));
    let mut groups = vec![0; keys.len()];
    let mut count = 0;
    for (k, &i) in order.iter().enumerate() {
        if k > 0 && keys[i] != keys[order[k - 1]] {
            count += 1;
        }
        groups[i] = count;
    }
    (groups, if keys.is_empty() { 0 } else { count + 1 })
}

/// MATLAB `eps(x)` for finite x > 0.
fn eps_of(x: f64) -> f64 {
    if x == 0.0 {
        return f64::from_bits(1);
    }
    let e = x.abs().log2().floor() as i32;
    2f64.powi(e - 52)
}

/// MATLAB `quantile` of sorted values (midpoint rule: value i at (i - 0.5)/n).
pub fn matlab_quantile(sorted: &[f64], p: f64) -> f64 {
    let n = sorted.len();
    if n == 0 {
        return f64::NAN;
    }
    let position = n as f64 * p + 0.5;
    if position <= 1.0 {
        return sorted[0];
    }
    if position >= n as f64 {
        return sorted[n - 1];
    }
    let lo = position.floor();
    let fraction = position - lo;
    let lo = lo as usize;
    sorted[lo - 1] + fraction * (sorted[lo] - sorted[lo - 1])
}

/// Least squares `C \ d` for a small tall matrix given by its columns
/// (Householder QR with column pivoting; columns past the numerical rank get
/// 0, MATLAB's basic solution).
fn mldivide(columns: &[Vec<f64>], d: &[f64]) -> Vec<f64> {
    let k = columns.len();
    let m = d.len();
    let mut a: Vec<Vec<f64>> = columns.to_vec();
    let mut b = d.to_vec();
    let mut perm: Vec<usize> = (0..k).collect();
    let steps = k.min(m);
    let mut diag = vec![0.0; steps];
    for j in 0..steps {
        // Pivot: the remaining column of largest norm (first of ties).
        let mut best = j;
        let mut best_norm = -1.0;
        for c in j..k {
            let s: f64 = a[c][j..].iter().map(|v| v * v).sum();
            if s > best_norm {
                best_norm = s;
                best = c;
            }
        }
        a.swap(j, best);
        perm.swap(j, best);
        let norm = best_norm.max(0.0).sqrt();
        if norm == 0.0 {
            diag[j] = 0.0;
            continue;
        }
        let alpha = if a[j][j] > 0.0 { -norm } else { norm };
        let mut v = a[j][j..].to_vec();
        v[0] -= alpha;
        let vv: f64 = v.iter().map(|x| x * x).sum();
        let beta = if vv == 0.0 { 0.0 } else { 2.0 / vv };
        for c in j..k {
            let proj = beta * v.iter().zip(&a[c][j..]).map(|(x, y)| x * y).sum::<f64>();
            for (t, vi) in a[c][j..].iter_mut().zip(&v) {
                *t -= proj * vi;
            }
        }
        let proj = beta * v.iter().zip(&b[j..]).map(|(x, y)| x * y).sum::<f64>();
        for (t, vi) in b[j..].iter_mut().zip(&v) {
            *t -= proj * vi;
        }
        a[j][j] = alpha;
        diag[j] = alpha;
    }
    let tolerance = m.max(k) as f64 * eps_of(diag.first().copied().unwrap_or(0.0).abs());
    let rank = diag.iter().take_while(|r| r.abs() > tolerance).count();
    let mut x = vec![0.0; rank];
    for i in (0..rank).rev() {
        let mut value = b[i];
        for c in i + 1..rank {
            value -= a[c][i] * x[c];
        }
        x[i] = value / a[i][i];
    }
    let mut out = vec![0.0; k];
    for (i, &p) in perm.iter().enumerate().take(rank) {
        out[p] = x[i];
    }
    out
}

/// MATLAB `lsqnonneg(C, d)` (Lawson-Hanson active set, MATLAB's tolerance
/// `10 eps ||C||_1 max(size(C))` and its iteration limit `3 n`).
pub fn lsqnonneg(columns: &[Vec<f64>], d: &[f64]) -> Vec<f64> {
    let n = columns.len();
    let m = d.len();
    let norm1 = columns
        .iter()
        .map(|c| c.iter().map(|v| v.abs()).sum::<f64>())
        .fold(0.0, f64::max);
    let tol = 10.0 * f64::EPSILON * norm1 * m.max(n) as f64;
    let gradient = |x: &[f64]| -> Vec<f64> {
        let mut resid = d.to_vec();
        for (c, xc) in columns.iter().zip(x) {
            if *xc != 0.0 {
                for (r, v) in resid.iter_mut().zip(c) {
                    *r -= v * xc;
                }
            }
        }
        columns
            .iter()
            .map(|c| c.iter().zip(&resid).map(|(a, b)| a * b).sum())
            .collect()
    };
    let solve = |p: &[bool]| -> Vec<f64> {
        let idx: Vec<usize> = (0..n).filter(|&j| p[j]).collect();
        let cols: Vec<Vec<f64>> = idx.iter().map(|&j| columns[j].clone()).collect();
        let s = mldivide(&cols, d);
        let mut z = vec![0.0; n];
        for (k, &j) in idx.iter().enumerate() {
            z[j] = s[k];
        }
        z
    };
    let mut p = vec![false; n];
    let mut x = vec![0.0; n];
    let mut w = gradient(&x);
    let itmax = 3 * n;
    let mut iter = 0;
    loop {
        let candidates: Vec<usize> = (0..n).filter(|&j| !p[j] && w[j] > tol).collect();
        if candidates.is_empty() {
            break;
        }
        // max(wz) with wz(P) = -Inf: the first largest w over Z.
        let mut t = usize::MAX;
        let mut best = f64::NEG_INFINITY;
        for j in 0..n {
            if !p[j] && w[j] > best {
                best = w[j];
                t = j;
            }
        }
        p[t] = true;
        let mut z = solve(&p);
        while (0..n).any(|j| p[j] && z[j] <= 0.0) {
            iter += 1;
            if iter > itmax {
                return z;
            }
            let mut alpha = f64::INFINITY;
            for j in 0..n {
                if p[j] && z[j] <= 0.0 {
                    alpha = alpha.min(x[j] / (x[j] - z[j]));
                }
            }
            for j in 0..n {
                x[j] += alpha * (z[j] - x[j]);
            }
            for j in 0..n {
                if p[j] && x[j].abs() < tol {
                    p[j] = false;
                }
            }
            z = solve(&p);
        }
        x = z;
        w = gradient(&x);
    }
    x
}

/// Singular values and pseudo-inverse of a small dense matrix (rows).
fn pinv(a: &[Vec<f64>], cols: usize) -> (Vec<Vec<f64>>, usize) {
    let rows = a.len();
    let mut out = vec![vec![0.0; rows]; cols];
    if rows == 0 || cols == 0 {
        return (out, 0);
    }
    let data: Vec<f64> = a.iter().flat_map(|r| r.iter().copied()).collect();
    let mat = Mat { rows, cols, data };
    let svd = svd_econ(&mat);
    let smax = svd.s.first().copied().unwrap_or(0.0);
    let tol = rows.max(cols) as f64 * eps_of(smax);
    let mut rank = 0;
    for (k, &s) in svd.s.iter().enumerate() {
        if s > tol && smax > 0.0 {
            rank += 1;
            for i in 0..cols {
                let vi = svd.v.get(i, k) / s;
                if vi == 0.0 {
                    continue;
                }
                for j in 0..rows {
                    out[i][j] += vi * svd.u.get(j, k);
                }
            }
        }
    }
    (out, rank)
}

// ------------------------------------------------------------- the design

/// `contrastDesign`: the moment equations of the pair contrasts of a layout.
#[derive(Clone, Debug)]
pub struct Design {
    /// One row per sharing pattern with pairs: [scan, factor differs...].
    pub a: Vec<Vec<f64>>,
    pub weighted: Vec<Vec<f64>>,
    groups: Vec<Vec<usize>>,
    sizes: Vec<Vec<f64>>,
    transform: Vec<Vec<f64>>,
    /// Number of sources (1 + factors).
    pub k: usize,
}

impl Design {
    /// `id`: n rows of factor group numbers; `level`: material group numbers.
    pub fn new(id: &[Vec<usize>], level: &[usize], f: usize) -> Design {
        let n = level.len();
        let masks = 1usize << f;
        let mut groups = vec![Vec::new(); masks];
        let mut sizes = vec![Vec::new(); masks];
        let mut pairs = vec![0.0; masks];
        for k in 0..masks {
            if n == 0 {
                continue;
            }
            let keys: Vec<Vec<usize>> = (0..n)
                .map(|i| {
                    let mut key = vec![level[i]];
                    for j in 0..f {
                        if k >> j & 1 == 1 {
                            key.push(id[i][j]);
                        }
                    }
                    key
                })
                .collect();
            let (g, count) = unique_rows(&keys);
            let mut counts = vec![0.0; count];
            for &gi in &g {
                counts[gi] += 1.0;
            }
            pairs[k] = counts.iter().map(|c| c * (c - 1.0) / 2.0).sum();
            groups[k] = g;
            sizes[k] = counts;
        }
        let mut inversion: Vec<Vec<f64>> = (0..masks)
            .map(|i| (0..masks).map(|j| if i == j { 1.0 } else { 0.0 }).collect())
            .collect();
        for j in 0..f {
            for r in 0..masks {
                if r >> j & 1 == 0 {
                    let other = inversion[r + (1 << j)].clone();
                    for (a, b) in inversion[r].iter_mut().zip(&other) {
                        *a -= b;
                    }
                }
            }
        }
        let exact: Vec<f64> = inversion
            .iter()
            .map(|row| row.iter().zip(&pairs).map(|(a, b)| a * b).sum())
            .collect();
        let mut a = Vec::new();
        let mut weighted = Vec::new();
        let mut transform = Vec::new();
        for k in 0..masks {
            if exact[k] > 0.0 {
                let mut row = vec![1.0];
                for j in 0..f {
                    row.push(if k >> j & 1 == 1 { 0.0 } else { 1.0 });
                }
                let weight = exact[k].sqrt();
                weighted.push(row.iter().map(|v| v * weight).collect());
                a.push(row);
                transform.push(inversion[k].iter().map(|v| v / (2.0 * weight)).collect());
            }
        }
        Design {
            a,
            weighted,
            groups,
            sizes,
            transform,
            k: f + 1,
        }
    }

    pub fn patterns(&self) -> usize {
        self.a.len()
    }

    /// Total number of pairs, `round(sum(WeightedA(:,1).^2))`.
    pub fn pairs(&self) -> usize {
        self.weighted
            .iter()
            .map(|r| r[0] * r[0])
            .sum::<f64>()
            .round() as usize
    }

    /// `pinv(A) * A`, k by k: a combination of the components that it leaves
    /// as it is can be estimated with this layout.
    pub(crate) fn projector(&self) -> Vec<Vec<f64>> {
        let k = self.k;
        let (inverse, _) = pinv(&self.a, k);
        let mut projector = vec![vec![0.0; k]; k];
        for i in 0..k {
            for j in 0..k {
                projector[i][j] = (0..self.a.len())
                    .map(|r| inverse[i][r] * self.a[r][j])
                    .sum();
            }
        }
        projector
    }

    /// `pairMoments` of one column y (length n): the weighted targets.
    pub fn moments(&self, y: &[f64]) -> Vec<f64> {
        let masks = self.groups.len();
        let mut distance = vec![0.0; masks];
        for k in 0..masks {
            let g = &self.groups[k];
            if g.is_empty() {
                continue;
            }
            let counts = &self.sizes[k];
            let mut sums = vec![0.0; counts.len()];
            for (i, &gi) in g.iter().enumerate() {
                sums[gi] += y[i];
            }
            let center: Vec<f64> = sums.iter().zip(counts).map(|(s, c)| s / c).collect();
            let mut total = 0.0;
            for (i, &gi) in g.iter().enumerate() {
                let r = y[i] - center[gi];
                total += counts[gi] * (r * r);
            }
            distance[k] = total;
        }
        self.transform
            .iter()
            .map(|row| row.iter().zip(&distance).map(|(a, b)| a * b).sum())
            .collect()
    }
}

/// `fitComponents`: the least-squares solver of one design, reused for
/// every column.
pub struct Solver {
    active: Vec<usize>,
    columns: Vec<Vec<f64>>,
    full_rank: bool,
    pinv: Vec<Vec<f64>>,
    k: usize,
    empty: bool,
}

impl Solver {
    pub fn new(design: &Design) -> Solver {
        let k = design.k;
        let empty = design.a.is_empty();
        let active: Vec<usize> = (0..k)
            .filter(|&j| design.a.iter().any(|r| r[j] != 0.0))
            .collect();
        let columns: Vec<Vec<f64>> = active
            .iter()
            .map(|&j| design.weighted.iter().map(|r| r[j]).collect())
            .collect();
        let rows: Vec<Vec<f64>> = design
            .weighted
            .iter()
            .map(|r| active.iter().map(|&j| r[j]).collect())
            .collect();
        let (pinv_a, rank) = pinv(&rows, active.len());
        Solver {
            full_rank: rank == active.len(),
            active,
            columns,
            pinv: pinv_a,
            k,
            empty,
        }
    }

    /// (constrained, signed) components of one column's targets.
    pub fn fit(&self, target: &[f64]) -> (Vec<f64>, Vec<f64>) {
        let mut constrained = vec![0.0; self.k];
        let mut signed = vec![f64::NAN; self.k];
        if self.empty {
            return (constrained, signed);
        }
        let s: Vec<f64> = if self.full_rank {
            mldivide(&self.columns, target)
        } else {
            self.pinv
                .iter()
                .map(|row| row.iter().zip(target).map(|(a, b)| a * b).sum())
                .collect()
        };
        let c = if !self.full_rank || s.iter().any(|v| *v < 0.0) {
            lsqnonneg(&self.columns, target)
        } else {
            s.clone()
        };
        for (k, &j) in self.active.iter().enumerate() {
            signed[j] = s[k];
            constrained[j] = c[k];
        }
        (constrained, signed)
    }
}

// ------------------------------------------------------- one condition

/// One row of the scope weights.
#[derive(Clone, Debug)]
pub struct ScopeLabel {
    pub scope: usize,
    pub preparations: usize,
    pub scans: usize,
}

struct Averaging {
    scans: usize,
    cells: usize,
    blocks: usize,
    df: usize,
    observed: Vec<f64>,
    projected: Vec<f64>,
}

/// The estimate of one condition (`estimateCondition`). Columns are the
/// spectral channels followed by the predicted responses.
pub struct Estimate {
    pub design: Design,
    /// Constrained (V) and signed (S) components: k rows of `columns` values.
    pub v: Vec<Vec<f64>>,
    pub s: Vec<Vec<f64>>,
    pub w: Vec<Vec<f64>>,
    pub labels: Vec<ScopeLabel>,
    pub scope_estimable: Vec<bool>,
    pub reasons: Vec<String>,
    pub component_estimable: Vec<bool>,
    pub groups: Vec<usize>,
    pub varying: Vec<bool>,
    pub sources: Vec<String>,
    id: Vec<Vec<usize>>,
    pub n: usize,
    pub materials: usize,
    pub projector: Vec<Vec<f64>>,
    pub scopes: Vec<Vec<f64>>,
    pub signed_scopes: Vec<Vec<f64>>,
    pub lower: Vec<Vec<f64>>,
    pub upper: Vec<Vec<f64>>,
    pub component_lower: Vec<Vec<f64>>,
    pub component_upper: Vec<Vec<f64>>,
    /// V and S with non-estimable rows NaN.
    pub variance: Vec<Vec<f64>>,
    pub signed: Vec<Vec<f64>>,
    averaging: Vec<Averaging>,
    pub max_cell: usize,
}

/// Rows of one condition (indices into the used scans).
struct Rows<'a> {
    used: &'a Used,
    rows: Vec<usize>,
}

/// The scans that remain after exclusions, with their values.
struct Used {
    original: Vec<usize>,
    material: Vec<String>,
    condition: Vec<String>,
    factors: Vec<Vec<String>>,
    order: Vec<f64>,
    /// Columns: p channels then q responses; values per used scan.
    y: Vec<Vec<f64>>,
    p: usize,
}

fn mat_vec(w: &[Vec<f64>], column: &[f64]) -> Vec<f64> {
    w.iter()
        .map(|row| row.iter().zip(column).map(|(a, b)| a * b).sum())
        .collect()
}

pub(crate) fn row_residual_norm(w: &[f64], projector: &[Vec<f64>]) -> f64 {
    let k = w.len();
    let mut s = 0.0;
    for j in 0..k {
        let mut v = w[j];
        for i in 0..k {
            v -= w[i] * projector[i][j];
        }
        s += v * v;
    }
    s.sqrt()
}

fn scope_weights(
    sources: &[String],
    varying: &[bool],
    options: &Options,
) -> (Vec<Vec<f64>>, Vec<ScopeLabel>, Vec<bool>, Vec<String>) {
    let has = |name: &str| sources.iter().any(|s| s == name);
    let varies = |name: &str| sources.iter().zip(varying).any(|(s, v)| s == name && *v);
    let within_names = ["Day", "Analyst", "Instrument"];
    let has_prep = has("Preparation");
    let has_prep_variation = varies("Preparation");
    let has_within = within_names.iter().any(|n| varies(n));
    let has_labs = varies("Lab");
    let support = [
        has_prep,
        has_prep_variation,
        has_prep_variation && has_within,
        has_prep_variation && has_labs,
    ];
    let (mut w, mut labels, mut supported, mut reasons) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for s in 0..4 {
        let ks: Vec<usize> = if s == 0 {
            vec![1]
        } else {
            options.preparations.clone()
        };
        for &k in &ks {
            for &m in &options.scans {
                let mut row = vec![0.0; sources.len()];
                row[0] = 1.0 / (k * m) as f64;
                for (j, name) in sources.iter().enumerate() {
                    if s >= 1 && name == "Preparation" {
                        row[j] = 1.0 / k as f64;
                    }
                    if s >= 2 && within_names.contains(&name.as_str()) && varying[j] {
                        row[j] = 1.0;
                    }
                    if s == 3 && name == "Lab" {
                        row[j] = 1.0;
                    }
                }
                w.push(row);
                labels.push(ScopeLabel {
                    scope: s,
                    preparations: k,
                    scans: m,
                });
                supported.push(support[s]);
                let reason = if !has_prep {
                    "Supply Preparation IDs to separate rescans from fresh preparations."
                } else if s == 2 && !has_within {
                    "Vary day, analyst or instrument within a laboratory."
                } else if s == 3 && !has_labs {
                    "Measure common materials in multiple independently identified laboratories."
                } else if s >= 1 && !has_prep_variation {
                    "Prepare the material more than once to estimate the preparation component."
                } else {
                    ESTIMATED
                };
                reasons.push(reason.to_string());
            }
        }
    }
    (w, labels, supported, reasons)
}

/// Standard normal from one `rand` (the inverse CDF; 0 read as 2^-54).
pub(crate) fn normal(stream: &mut Mt19937) -> f64 {
    let u = stream.rand();
    norm_ppf(if u == 0.0 { 2f64.powi(-54) } else { u })
}

impl Estimate {
    fn new(rows: &Rows, factors: &[String], options: &Options, bootstrap: bool) -> Estimate {
        let used = rows.used;
        let n = rows.rows.len();
        let f = factors.len();
        let mut id = vec![vec![0usize; f]; n];
        let mut groups = vec![n];
        for j in 0..f {
            let labels: Vec<&str> = rows
                .rows
                .iter()
                .map(|&r| used.factors[j][r].as_str())
                .collect();
            let (g, count) = find_groups(&labels);
            for i in 0..n {
                id[i][j] = g[i];
            }
            groups.push(count);
        }
        if n == 0 {
            groups.iter_mut().for_each(|g| *g = 0);
        }
        let material_labels: Vec<&str> = rows
            .rows
            .iter()
            .map(|&r| used.material[r].as_str())
            .collect();
        let (level, materials) = find_groups(&material_labels);
        let design = Design::new(&id, &level, f);
        let solver = Solver::new(&design);
        let columns = used.y.len();
        let k = f + 1;
        let mut v = vec![vec![0.0; columns]; k];
        let mut s = vec![vec![0.0; columns]; k];
        let mut column_values = vec![0.0; n];
        for c in 0..columns {
            for (i, &r) in rows.rows.iter().enumerate() {
                column_values[i] = used.y[c][r];
            }
            let (vc, sc) = solver.fit(&design.moments(&column_values));
            for j in 0..k {
                v[j][c] = vc[j];
                s[j][c] = sc[j];
            }
        }
        let mut sources = vec!["Scan".to_string()];
        sources.extend(factors.iter().cloned());
        let varying: Vec<bool> = groups.iter().map(|g| *g > 1).collect();
        let (w, labels, supported, mut reasons) = scope_weights(&sources, &varying, options);
        let projector = design.projector();
        let component_estimable: Vec<bool> = (0..k)
            .map(|i| {
                let e: f64 = (0..k)
                    .map(|j| {
                        let d = if i == j { 1.0 } else { 0.0 } - projector[i][j];
                        d * d
                    })
                    .sum();
                e.sqrt() < 1e-8
            })
            .collect();
        let scope_estimable: Vec<bool> = w
            .iter()
            .zip(&supported)
            .map(|(row, sup)| row_residual_norm(row, &projector) < 1e-8 && *sup)
            .collect();
        for (r, reason) in reasons.iter_mut().enumerate() {
            if !scope_estimable[r] && reason == ESTIMATED {
                *reason =
                    "Required contrasts are confounded or lack independent replicates.".into();
            }
        }
        let mut scopes = vec![vec![0.0; columns]; w.len()];
        let mut signed_scopes = vec![vec![0.0; columns]; w.len()];
        for c in 0..columns {
            let vc: Vec<f64> = (0..k).map(|j| v[j][c]).collect();
            let sc: Vec<f64> = (0..k)
                .map(|j| if s[j][c].is_nan() { 0.0 } else { s[j][c] })
                .collect();
            let a = mat_vec(&w, &vc);
            let b = mat_vec(&w, &sc);
            for r in 0..w.len() {
                scopes[r][c] = if scope_estimable[r] { a[r] } else { f64::NAN };
                signed_scopes[r][c] = if scope_estimable[r] { b[r] } else { f64::NAN };
            }
        }
        // Cells of identical material and factor IDs (averaging check, design audit).
        let keys: Vec<Vec<usize>> = (0..n)
            .map(|i| {
                std::iter::once(level[i])
                    .chain(id[i].iter().copied())
                    .collect()
            })
            .collect();
        let (cell, cells) = unique_rows(&keys);
        let mut cell_counts = vec![0usize; cells];
        for &c in &cell {
            cell_counts[c] += 1;
        }
        let max_cell = cell_counts.iter().copied().max().unwrap_or(0);
        let rw = w.len();
        let mut e = Estimate {
            design,
            v,
            s,
            w,
            labels,
            scope_estimable,
            reasons,
            component_estimable,
            groups,
            varying,
            sources,
            id,
            n,
            materials,
            projector,
            scopes,
            signed_scopes,
            lower: vec![vec![f64::NAN; columns]; rw],
            upper: vec![vec![f64::NAN; columns]; rw],
            component_lower: vec![vec![f64::NAN; columns]; k],
            component_upper: vec![vec![f64::NAN; columns]; k],
            variance: Vec::new(),
            signed: Vec::new(),
            averaging: Vec::new(),
            max_cell,
        };
        e.averaging = e.averaging_check(rows, &cell, cells, &options.scans);
        let p = used.p;
        if bootstrap && options.num_simulations > 0 {
            let (scan_draws, effect_draws) =
                e.standard_draws(options.num_simulations, options.seed);
            let first = if options.spectral_intervals { 0 } else { p };
            for c in first..columns {
                e.bootstrap_column(c, &solver, &scan_draws, &effect_draws, options);
            }
        }
        e.variance =
            e.v.iter()
                .zip(&e.component_estimable)
                .map(|(row, ok)| {
                    if *ok {
                        row.clone()
                    } else {
                        vec![f64::NAN; columns]
                    }
                })
                .collect();
        e.signed =
            e.s.iter()
                .zip(&e.component_estimable)
                .map(|(row, ok)| {
                    if *ok {
                        row.clone()
                    } else {
                        vec![f64::NAN; columns]
                    }
                })
                .collect();
        e
    }

    fn averaging_check(
        &self,
        rows: &Rows,
        cell: &[usize],
        cells: usize,
        scans: &[usize],
    ) -> Vec<Averaging> {
        let used = rows.used;
        let n = self.n;
        let columns = used.y.len();
        let mut order: Vec<usize> = (0..n).collect();
        let key_order: Vec<f64> = rows.rows.iter().map(|&r| used.order[r]).collect();
        sort_indices_by(&mut order, &mut |a, b| {
            cell[a]
                .cmp(&cell[b])
                .then(
                    key_order[a]
                        .partial_cmp(&key_order[b])
                        .unwrap_or(Ordering::Equal),
                )
                .then(used.original[rows.rows[a]].cmp(&used.original[rows.rows[b]]))
        });
        let mut members: Vec<Vec<usize>> = vec![Vec::new(); cells];
        for &i in &order {
            members[cell[i]].push(rows.rows[i]);
        }
        let scan_ok = self.component_estimable.first().copied().unwrap_or(false);
        scans
            .iter()
            .map(|&m| {
                let mut ss = vec![0.0; columns];
                let (mut df, mut blocks, mut used_cells) = (0, 0, 0);
                for list in &members {
                    if list.len() < 2 * m {
                        continue;
                    }
                    let count = list.len() / m;
                    for c in 0..columns {
                        let means: Vec<f64> = (0..count)
                            .map(|b| {
                                list[b * m..(b + 1) * m]
                                    .iter()
                                    .map(|&r| used.y[c][r])
                                    .sum::<f64>()
                                    / m as f64
                            })
                            .collect();
                        let mean = means.iter().sum::<f64>() / count as f64;
                        ss[c] += means.iter().map(|x| (x - mean) * (x - mean)).sum::<f64>();
                    }
                    df += count - 1;
                    blocks += count;
                    used_cells += 1;
                }
                let observed = if df > 0 {
                    ss.iter().map(|s| s / df as f64).collect()
                } else {
                    vec![f64::NAN; columns]
                };
                let projected = if scan_ok {
                    self.v[0].iter().map(|v| v / m as f64).collect()
                } else {
                    vec![f64::NAN; columns]
                };
                Averaging {
                    scans: m,
                    cells: used_cells,
                    blocks,
                    df,
                    observed,
                    projected,
                }
            })
            .collect()
    }

    /// The standard normals of PATworks' bootstrap, in its order.
    fn standard_draws(&self, b: usize, seed: u32) -> (Vec<Vec<f64>>, Vec<Vec<Vec<f64>>>) {
        let mut stream = Mt19937::matlab(seed);
        let f = self.groups.len() - 1;
        let mut scan = Vec::with_capacity(b);
        let mut effects = vec![Vec::with_capacity(b); f];
        for _ in 0..b {
            scan.push(
                (0..self.n)
                    .map(|_| normal(&mut stream))
                    .collect::<Vec<f64>>(),
            );
            for j in 0..f {
                effects[j].push(
                    (0..self.groups[j + 1])
                        .map(|_| normal(&mut stream))
                        .collect::<Vec<f64>>(),
                );
            }
        }
        (scan, effects)
    }

    /// Parametric bootstrap of one column (`bootstrapColumn` / `spectralBootstrap`).
    fn bootstrap_column(
        &mut self,
        c: usize,
        solver: &Solver,
        scan: &[Vec<f64>],
        effects: &[Vec<Vec<f64>>],
        options: &Options,
    ) {
        let k = self.v.len();
        let estimate: Vec<f64> = (0..k).map(|j| self.v[j][c]).collect();
        if !estimate.iter().any(|v| *v > 0.0) {
            return;
        }
        let root: Vec<f64> = estimate.iter().map(|v| v.sqrt()).collect();
        let b = scan.len();
        let rw = self.w.len();
        let mut simulated = vec![Vec::with_capacity(b); k];
        let mut scoped = vec![Vec::with_capacity(b); rw];
        let mut y = vec![0.0; self.n];
        for d in 0..b {
            for i in 0..self.n {
                y[i] = scan[d][i] * root[0];
            }
            for j in 0..k - 1 {
                let z = &effects[j][d];
                for i in 0..self.n {
                    y[i] += z[self.id[i][j]] * root[j + 1];
                }
            }
            let (vc, _) = solver.fit(&self.design.moments(&y));
            let sw = mat_vec(&self.w, &vc);
            for j in 0..k {
                simulated[j].push(vc[j]);
            }
            for r in 0..rw {
                scoped[r].push(sw[r]);
            }
        }
        let tail = (1.0 - options.confidence) / 2.0;
        for j in 0..k {
            sort_f64(&mut simulated[j]);
            if self.component_estimable[j] && estimate[j] > 0.0 {
                self.component_lower[j][c] = matlab_quantile(&simulated[j], tail).sqrt();
                self.component_upper[j][c] = matlab_quantile(&simulated[j], 1.0 - tail).sqrt();
            }
        }
        let scope_values = mat_vec(&self.w, &estimate);
        for r in 0..rw {
            sort_f64(&mut scoped[r]);
            if self.scope_estimable[r] && scope_values[r] > 0.0 {
                self.lower[r][c] = matlab_quantile(&scoped[r], tail).sqrt();
                self.upper[r][c] = matlab_quantile(&scoped[r], 1.0 - tail).sqrt();
            }
        }
    }

    fn scope_terms(&self) -> Vec<String> {
        self.w
            .iter()
            .map(|row| {
                let parts: Vec<String> = row
                    .iter()
                    .enumerate()
                    .filter(|(_, w)| **w > 0.0)
                    .map(|(s, w)| {
                        if (w - 1.0).abs() < 1e-12 {
                            self.sources[s].clone()
                        } else {
                            format!("{}/{}", self.sources[s], (1.0 / w).round())
                        }
                    })
                    .collect();
                parts.join(" + ")
            })
            .collect()
    }

    fn alias_notes(&self) -> Vec<String> {
        let k = self.sources.len();
        let a = &self.design.a;
        let column = |s: usize| -> Vec<f64> { a.iter().map(|r| r[s]).collect() };
        (0..k)
            .map(|s| {
                if !self.varying[s] {
                    "does not vary within a material".into()
                } else if a.is_empty() || !a.iter().any(|r| r[s] != 0.0) {
                    "no pair of scans of one material differs only in this source".into()
                } else if !self.component_estimable[s] {
                    let twins: Vec<String> = (0..k)
                        .filter(|&j| j != s && column(j) == column(s))
                        .map(|j| self.sources[j].clone())
                        .collect();
                    if twins.is_empty() {
                        "not separable with this layout".into()
                    } else {
                        format!("aliased with {}", twins.join(", "))
                    }
                } else {
                    String::new()
                }
            })
            .collect()
    }
}

// ------------------------------------------------------------ formatting

/// C's `printf("%.<precision>g", x)` (MATLAB `sprintf`), NaN and Inf as MATLAB writes them.
pub fn format_g(x: f64, precision: usize) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Inf" } else { "-Inf" }.into();
    }
    let precision = precision.max(1);
    let e_form = format!("{:.*e}", precision - 1, x);
    let (mantissa, exponent) = e_form.split_once('e').unwrap();
    let exponent: i32 = exponent.parse().unwrap();
    let strip = |s: &str| -> String {
        if s.contains('.') {
            s.trim_end_matches('0').trim_end_matches('.').to_string()
        } else {
            s.to_string()
        }
    };
    if exponent < -4 || exponent >= precision as i32 {
        let sign = if exponent < 0 { '-' } else { '+' };
        format!("{}e{sign}{:02}", strip(mantissa), exponent.abs())
    } else {
        strip(&format!(
            "{:.*}",
            (precision as i32 - 1 - exponent) as usize,
            x
        ))
    }
}

/// `sprintf('%.0f', x)`.
fn format_f0(x: f64) -> String {
    if x.is_nan() {
        "NaN".into()
    } else if x.is_infinite() {
        if x > 0.0 { "Inf" } else { "-Inf" }.into()
    } else {
        format!("{:.0}", x)
    }
}

/// `sprintf('%d', x)` of a whole number (NaN and Inf as MATLAB writes them).
fn format_d(x: f64) -> String {
    if x.is_finite() && x.fract() == 0.0 {
        format!("{}", x as i64)
    } else {
        format_g(x, 6)
    }
}

// ------------------------------------------------------------- JSON tables

fn num(v: f64) -> Value {
    Value::Number(v)
}
fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| Value::Number(*x)).collect())
}
fn text(s: &str) -> Value {
    Value::String(s.to_string())
}
fn texts(v: &[String]) -> Value {
    Value::Array(v.iter().map(|s| text(s)).collect())
}
fn boolean(b: bool) -> Value {
    Value::Bool(b)
}
fn whole(v: usize) -> Value {
    Value::Number(v as f64)
}
fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}
fn mean(v: &[f64]) -> f64 {
    if v.is_empty() {
        f64::NAN
    } else {
        v.iter().sum::<f64>() / v.len() as f64
    }
}
fn camel(name: &str) -> String {
    let mut c = name.chars();
    match c.next() {
        Some(first) => first.to_ascii_lowercase().to_string() + c.as_str(),
        None => String::new(),
    }
}

fn spectral_components(e: &Estimate, condition: &str, p: usize) -> Vec<Value> {
    let k = e.sources.len();
    let mean_variance: Vec<f64> = (0..k).map(|j| mean(&e.variance[j][..p])).collect();
    let total: f64 = mean_variance.iter().sum();
    let any_nan = mean_variance.iter().any(|v| v.is_nan());
    (0..k)
        .map(|j| {
            let v = &e.variance[j][..p];
            let s = &e.signed[j][..p];
            object(vec![
                ("condition", text(condition)),
                ("source", text(&e.sources[j])),
                ("groups", whole(e.groups[j])),
                ("varying", boolean(e.varying[j])),
                ("estimable", boolean(e.component_estimable[j])),
                ("variance", numbers(v)),
                ("signedVariance", numbers(s)),
                (
                    "sd",
                    numbers(&v.iter().map(|x| x.sqrt()).collect::<Vec<_>>()),
                ),
                ("lower", numbers(&e.component_lower[j][..p])),
                ("upper", numbers(&e.component_upper[j][..p])),
                (
                    "boundary",
                    Value::Array(s.iter().map(|x| boolean(*x < 0.0)).collect()),
                ),
                ("meanVariance", num(mean_variance[j])),
                (
                    "share",
                    num(if any_nan {
                        f64::NAN
                    } else {
                        mean_variance[j] / total
                    }),
                ),
            ])
        })
        .collect()
}

fn spectral_precision(e: &Estimate, condition: &str, p: usize) -> Vec<Value> {
    let terms = e.scope_terms();
    (0..e.w.len())
        .map(|r| {
            let v = &e.scopes[r][..p];
            object(vec![
                ("condition", text(condition)),
                ("scope", text(SCOPES[e.labels[r].scope])),
                ("preparations", whole(e.labels[r].preparations)),
                ("scans", whole(e.labels[r].scans)),
                ("estimable", boolean(e.scope_estimable[r])),
                ("includes", text(&terms[r])),
                ("variance", numbers(v)),
                (
                    "sd",
                    numbers(&v.iter().map(|x| x.sqrt()).collect::<Vec<_>>()),
                ),
                ("lower", numbers(&e.lower[r][..p])),
                ("upper", numbers(&e.upper[r][..p])),
                ("rmsSD", num(mean(v).sqrt())),
                ("reason", text(&e.reasons[r])),
            ])
        })
        .collect()
}

fn response_components(e: &Estimate, condition: &str, column: usize, name: &str) -> Vec<Value> {
    (0..e.sources.len())
        .map(|j| {
            let v = e.variance[j][column];
            object(vec![
                ("condition", text(condition)),
                ("response", text(name)),
                ("source", text(&e.sources[j])),
                ("groups", whole(e.groups[j])),
                ("estimable", boolean(e.component_estimable[j])),
                ("variance", num(v)),
                ("signedVariance", num(e.signed[j][column])),
                ("sd", num(v.sqrt())),
                ("lower", num(e.component_lower[j][column])),
                ("upper", num(e.component_upper[j][column])),
                ("boundary", boolean(e.signed[j][column] < 0.0)),
            ])
        })
        .collect()
}

fn response_precision(e: &Estimate, condition: &str, column: usize, name: &str) -> Vec<Value> {
    let terms = e.scope_terms();
    (0..e.w.len())
        .map(|r| {
            let v = e.scopes[r][column];
            object(vec![
                ("condition", text(condition)),
                ("response", text(name)),
                ("scope", text(SCOPES[e.labels[r].scope])),
                ("preparations", whole(e.labels[r].preparations)),
                ("scans", whole(e.labels[r].scans)),
                ("estimable", boolean(e.scope_estimable[r])),
                ("includes", text(&terms[r])),
                ("variance", num(v)),
                ("sd", num(v.sqrt())),
                ("lower", num(e.lower[r][column])),
                ("upper", num(e.upper[r][column])),
                ("reason", text(&e.reasons[r])),
            ])
        })
        .collect()
}

fn averaging_rows(
    e: &Estimate,
    condition: &str,
    columns: std::ops::Range<usize>,
    name: &str,
    spectral: bool,
) -> Vec<Value> {
    e.averaging
        .iter()
        .map(|a| {
            let observed = mean(&a.observed[columns.clone()]);
            let projected = mean(&a.projected[columns.clone()]);
            let (ko, kp) = if spectral {
                ("observedMeanVariance", "projectedMeanVariance")
            } else {
                ("observedVariance", "projectedVariance")
            };
            object(vec![
                ("condition", text(condition)),
                ("quantity", text(name)),
                ("scans", whole(a.scans)),
                ("cells", whole(a.cells)),
                ("blocks", whole(a.blocks)),
                ("df", whole(a.df)),
                (ko, num(observed)),
                (kp, num(projected)),
                ("ratio", num(observed / projected)),
            ])
        })
        .collect()
}

// ------------------------------------------------------------ the study

/// PATworks' exclusion reasons: the given reason, else non-finite spectral
/// values, missing Material, missing <factor> ID, missing AcquisitionOrder.
pub fn exclusion_reasons(x: &Mat, study: &Study) -> Vec<String> {
    (0..x.rows)
        .map(|i| {
            let mut reason = study.exclusion.get(i).cloned().unwrap_or_default();
            let mut add = |flag: bool, why: String| {
                if flag && reason.is_empty() {
                    reason = why;
                }
            };
            add(
                x.row(i).iter().any(|v| !v.is_finite()),
                "non-finite spectral values".into(),
            );
            add(study.material[i].is_none(), "missing Material".into());
            for (name, ids) in &study.factors {
                add(ids[i].is_none(), format!("missing {name} ID"));
            }
            add(study.order[i].is_nan(), "missing AcquisitionOrder".into());
            reason
        })
        .collect()
}

/// `nestedIdentity` with PATworks' checks (Preparation in Day and Lab, Day in Lab).
pub(crate) fn nested_identity(names: &[String], columns: &[Vec<String>]) -> Option<String> {
    for (inner, outer) in [
        ("Preparation", "Day"),
        ("Preparation", "Lab"),
        ("Day", "Lab"),
    ] {
        let (Some(a), Some(b)) = (
            names.iter().position(|n| n == inner),
            names.iter().position(|n| n == outer),
        ) else {
            continue;
        };
        let a = &columns[a];
        let b = &columns[b];
        if a.is_empty() {
            continue;
        }
        let la: Vec<&str> = a.iter().map(|s| s.as_str()).collect();
        let lb: Vec<&str> = b.iter().map(|s| s.as_str()).collect();
        let (g, count) = find_groups(&la);
        let (h, _) = find_groups(&lb);
        let mut seen: Vec<Vec<usize>> = vec![Vec::new(); count];
        for i in 0..g.len() {
            if !seen[g[i]].contains(&h[i]) {
                seen[g[i]].push(h[i]);
            }
        }
        if let Some(bad) = (0..count).find(|&k| seen[k].len() > 1) {
            let label = la[g.iter().position(|&x| x == bad).unwrap()];
            return Some(format!(
                "{inner} ID \"{label}\" occurs with more than one {outer}. {inner} IDs must be unique across {outer} values (the effects are nested); use compound IDs such as \"{outer}1-{label}\"."
            ));
        }
    }
    None
}

/// Descriptive fields of the result.
#[derive(Clone, Debug, Default)]
pub struct Labels {
    pub axis: Vec<f64>,
    pub axis_name: String,
    pub axis_units: String,
    pub units: String,
    pub response_names: Vec<String>,
    pub response_units: String,
}

/// `assessSpectralPrecision`. `x`: every scan (n rows); `study`: one entry
/// per scan; `model`: none, coefficients or the predictions of the used
/// scans (rows of `exclusion_reasons(...) == ""`, in order).
pub fn assess(
    x: &Mat,
    study: &Study,
    model: Model,
    labels: &Labels,
    options: &Options,
) -> Result<Value> {
    let (n, p) = (x.rows, x.cols);
    if n < 2 || p < 1 {
        return Err(err(
            "patworks:validation:Input",
            "Supply at least two scans and one spectral variable.",
        ));
    }
    let mut seen_ids: Vec<&str> = study.scan_id.iter().map(|s| s.as_str()).collect();
    let (_, distinct) = find_groups(&seen_ids);
    if distinct != n {
        return Err(err(
            "patworks:validation:ScanID",
            "Each physical observation requires a unique ScanID.",
        ));
    }
    seen_ids.clear();
    let reasons = exclusion_reasons(x, study);
    let keep: Vec<usize> = (0..n).filter(|&i| reasons[i].is_empty()).collect();
    // Predictions of the used scans; never refitted.
    let predictions: Option<Mat> = match model {
        Model::None => None,
        Model::Coefficients(b) => {
            if b.rows != p || b.cols == 0 || !b.is_finite() {
                return Err(err(
                    "patworks:validation:Model",
                    format!("Coefficients must be a finite p-by-q matrix (p = {p})."),
                ));
            }
            let mut out = Mat::zeros(keep.len(), b.cols);
            for (r, &i) in keep.iter().enumerate() {
                for c in 0..b.cols {
                    out.data[r * b.cols + c] = (0..p).map(|j| x.get(i, j) * b.get(j, c)).sum();
                }
            }
            Some(out)
        }
        Model::Predictions(pred) => {
            if pred.rows != keep.len() || !pred.is_finite() {
                return Err(err(
                    "patworks:validation:Model",
                    "The model must return one finite prediction row per scan.",
                ));
            }
            Some(pred.clone())
        }
    };
    let q = predictions.as_ref().map_or(0, |m| m.cols);
    let model_text = match model {
        Model::None => String::new(),
        Model::Coefficients(b) => format!("coefficients {}-by-{}", b.rows, b.cols),
        Model::Predictions(_) => "FittedPipeline".into(),
    };
    let response_names: Vec<String> = if q == 0 {
        Vec::new()
    } else if labels.response_names.is_empty() {
        if q == 1 {
            vec!["Prediction".into()]
        } else {
            (1..=q).map(|r| format!("Prediction {r}")).collect()
        }
    } else if labels.response_names.len() != q {
        return Err(err(
            "patworks:validation:Model",
            format!("Supply one ResponseName per predicted response ({q})."),
        ));
    } else {
        labels.response_names.clone()
    };
    let factor_names: Vec<String> = study.factors.iter().map(|(n, _)| n.clone()).collect();
    let mut y = vec![vec![0.0; keep.len()]; p + q];
    for (r, &i) in keep.iter().enumerate() {
        for j in 0..p {
            y[j][r] = x.get(i, j);
        }
        if let Some(pr) = &predictions {
            for c in 0..q {
                y[p + c][r] = pr.get(r, c);
            }
        }
    }
    let used = Used {
        original: keep.clone(),
        material: keep
            .iter()
            .map(|&i| study.material[i].clone().unwrap_or_default())
            .collect(),
        condition: keep.iter().map(|&i| study.condition[i].clone()).collect(),
        factors: study
            .factors
            .iter()
            .map(|(_, ids)| {
                keep.iter()
                    .map(|&i| ids[i].clone().unwrap_or_default())
                    .collect()
            })
            .collect(),
        order: keep.iter().map(|&i| study.order[i]).collect(),
        y,
        p,
    };
    if let Some(message) = nested_identity(&factor_names, &used.factors) {
        return Err(err("patworks:validation:NestedIdentity", message));
    }
    let mut conditions: Vec<String> = Vec::new();
    for c in &used.condition {
        if !conditions.contains(c) {
            conditions.push(c.clone());
        }
    }
    if conditions.is_empty() {
        return Err(err(
            "patworks:validation:NoScans",
            "No scans remain after exclusions; see the exclusion reasons.",
        ));
    }
    let baseline = match &options.baseline {
        None => conditions[0].clone(),
        Some(b) if b.is_empty() => conditions[0].clone(),
        Some(b) if conditions.contains(b) => b.clone(),
        Some(b) => {
            return Err(err(
                "patworks:validation:Condition",
                format!("Unknown BaselineCondition {b}."),
            ))
        }
    };
    let rows_of = |pred: &dyn Fn(usize) -> bool| Rows {
        used: &used,
        rows: (0..used.original.len()).filter(|&r| pred(r)).collect(),
    };
    let estimates: Vec<Estimate> = conditions
        .iter()
        .map(|c| {
            Estimate::new(
                &rows_of(&|r| &used.condition[r] == c),
                &factor_names,
                options,
                true,
            )
        })
        .collect();

    let mut components = Vec::new();
    let mut precision = Vec::new();
    let mut averaging = Vec::new();
    let mut r_components = Vec::new();
    let mut r_precision = Vec::new();
    let mut r_averaging = Vec::new();
    for (c, e) in conditions.iter().zip(&estimates) {
        components.extend(spectral_components(e, c, p));
        precision.extend(spectral_precision(e, c, p));
        averaging.extend(averaging_rows(e, c, 0..p, "Mean over channels", true));
        for r in 0..q {
            r_components.extend(response_components(e, c, p + r, &response_names[r]));
            r_precision.extend(response_precision(e, c, p + r, &response_names[r]));
            r_averaging.extend(averaging_rows(
                e,
                c,
                p + r..p + r + 1,
                &response_names[r],
                false,
            ));
        }
    }
    let (contrasts, r_contrasts) = condition_contrasts(
        &used,
        &factor_names,
        &conditions,
        &baseline,
        options,
        p,
        &response_names,
    );
    let (planning, recommendation) = planning(&estimates, &conditions, p, &response_names, options);
    let by_material = material_breakdown(
        &used,
        &factor_names,
        &conditions,
        options,
        p,
        &response_names,
    );
    let design = design_audit(
        &estimates,
        &conditions,
        &used,
        &factor_names,
        study,
        options,
    );

    let exclusions: Vec<Value> = (0..n)
        .filter(|&i| !reasons[i].is_empty())
        .map(|i| {
            object(vec![
                ("originalRow", whole(i)),
                ("scanId", text(&study.scan_id[i])),
                ("condition", text(&study.condition[i])),
                ("reason", text(&reasons[i])),
            ])
        })
        .collect();
    let observations: Vec<Value> = (0..keep.len())
        .map(|r| {
            let i = keep[r];
            let mut m = vec![
                ("originalRow".to_string(), whole(i)),
                ("scanId".to_string(), text(&study.scan_id[i])),
                ("condition".to_string(), text(&used.condition[r])),
                ("material".to_string(), text(&used.material[r])),
            ];
            for (f, name) in factor_names.iter().enumerate() {
                m.push((camel(name), text(&used.factors[f][r])));
            }
            m.push(("acquisitionOrder".into(), num(used.order[r])));
            if q > 0 {
                m.push((
                    "prediction".into(),
                    numbers(&(0..q).map(|c| used.y[p + c][r]).collect::<Vec<_>>()),
                ));
            }
            Value::Object(m)
        })
        .collect();
    let scope_name = SCOPES[options.scope];
    let opts = object(vec![
        (
            "scansPerResult",
            Value::Array(options.scans.iter().map(|v| whole(*v)).collect()),
        ),
        (
            "preparationsPerResult",
            Value::Array(options.preparations.iter().map(|v| whole(*v)).collect()),
        ),
        ("scope", text(scope_name)),
        ("targetSD", num(options.target)),
        ("cost", numbers(&options.cost)),
        (
            "baselineCondition",
            text(options.baseline.as_deref().unwrap_or("")),
        ),
        ("numSimulations", whole(options.num_simulations)),
        ("seed", num(options.seed as f64)),
        ("confidence", num(options.confidence)),
        ("spectralIntervals", boolean(options.spectral_intervals)),
        ("byMaterial", boolean(options.by_material)),
        ("responseNames", texts(&labels.response_names)),
        ("responseUnits", text(&labels.response_units)),
        ("units", text(&labels.units)),
        ("model", text(&model_text)),
    ]);
    Ok(object(vec![
        ("options", opts),
        ("axis", numbers(&labels.axis)),
        ("axisName", text(&labels.axis_name)),
        ("axisUnits", text(&labels.axis_units)),
        ("units", text(&labels.units)),
        ("responseNames", texts(&response_names)),
        ("responseUnits", text(&labels.response_units)),
        ("design", design),
        ("exclusions", Value::Array(exclusions)),
        ("observations", Value::Array(observations)),
        ("components", Value::Array(components)),
        ("precision", Value::Array(precision)),
        ("averagingCheck", Value::Array(averaging)),
        ("contrasts", Value::Array(contrasts)),
        (
            "response",
            object(vec![
                ("names", texts(&response_names)),
                ("units", text(&labels.response_units)),
                ("components", Value::Array(r_components)),
                ("precision", Value::Array(r_precision)),
                ("averagingCheck", Value::Array(r_averaging)),
                ("contrasts", Value::Array(r_contrasts)),
            ]),
        ),
        ("planning", Value::Array(planning)),
        ("recommendation", Value::Array(recommendation)),
        ("byMaterial", by_material),
    ]))
}

fn condition_contrasts(
    used: &Used,
    factors: &[String],
    conditions: &[String],
    baseline: &str,
    options: &Options,
    p: usize,
    names: &[String],
) -> (Vec<Value>, Vec<Value>) {
    let mut spectral = Vec::new();
    let mut response = Vec::new();
    let q = names.len();
    let all = 0..used.original.len();
    let materials_of = |cond: &str| -> Vec<String> {
        let mut m: Vec<String> = all
            .clone()
            .filter(|&r| used.condition[r] == cond)
            .map(|r| used.material[r].clone())
            .collect();
        let mut idx: Vec<usize> = (0..m.len()).collect();
        sort_indices_by(&mut idx, &mut |a, b| m[a].cmp(&m[b]));
        let mut sorted: Vec<String> = idx.iter().map(|&i| m[i].clone()).collect();
        sorted.dedup();
        m.clear();
        sorted
    };
    let mut local = options.clone();
    local.num_simulations = 0;
    let base_materials = materials_of(baseline);
    for c in conditions.iter().filter(|c| c.as_str() != baseline) {
        let other_materials = materials_of(c);
        let common: Vec<String> = base_materials
            .iter()
            .filter(|m| other_materials.contains(m))
            .cloned()
            .collect();
        let dropped = base_materials
            .iter()
            .filter(|m| !other_materials.contains(m))
            .count()
            + other_materials
                .iter()
                .filter(|m| !base_materials.contains(m))
                .count();
        let k = factors.len() + 1;
        let columns = p + q;
        let (db, ds, est) = if common.is_empty() {
            (
                vec![vec![f64::NAN; columns]; k],
                vec![vec![f64::NAN; columns]; k],
                vec![false; k],
            )
        } else {
            let pick = |cond: &str| Rows {
                used,
                rows: all
                    .clone()
                    .filter(|&r| used.condition[r] == cond && common.contains(&used.material[r]))
                    .collect(),
            };
            let a = Estimate::new(&pick(baseline), factors, &local, false);
            let b = Estimate::new(&pick(c), factors, &local, false);
            let diff = |x: &Vec<Vec<f64>>, y: &Vec<Vec<f64>>| -> Vec<Vec<f64>> {
                x.iter()
                    .zip(y)
                    .map(|(r1, r2)| r1.iter().zip(r2).map(|(u, v)| u - v).collect())
                    .collect()
            };
            (
                diff(&b.variance, &a.variance),
                diff(&b.signed, &a.signed),
                a.component_estimable
                    .iter()
                    .zip(&b.component_estimable)
                    .map(|(x, y)| *x && *y)
                    .collect(),
            )
        };
        let mut sources = vec!["Scan".to_string()];
        sources.extend(factors.iter().cloned());
        for j in 0..k {
            spectral.push(object(vec![
                ("baseline", text(baseline)),
                ("condition", text(c)),
                ("source", text(&sources[j])),
                ("materials", whole(common.len())),
                ("unmatchedMaterials", whole(dropped)),
                ("estimable", boolean(est[j])),
                ("signedDifference", numbers(&ds[j][..p])),
                ("difference", numbers(&db[j][..p])),
                ("meanSignedDifference", num(mean(&ds[j][..p]))),
                ("meanDifference", num(mean(&db[j][..p]))),
            ]));
        }
        for r in 0..q {
            for j in 0..k {
                response.push(object(vec![
                    ("baseline", text(baseline)),
                    ("condition", text(c)),
                    ("response", text(&names[r])),
                    ("source", text(&sources[j])),
                    ("materials", whole(common.len())),
                    ("estimable", boolean(est[j])),
                    ("signedDifference", num(ds[j][p + r])),
                    ("difference", num(db[j][p + r])),
                ]));
            }
        }
    }
    (spectral, response)
}

fn with_material(rows: Vec<Value>, material: &str) -> Vec<Value> {
    rows.into_iter()
        .map(|v| match v {
            Value::Object(mut m) => {
                m.insert(1, ("material".into(), text(material)));
                Value::Object(m)
            }
            other => other,
        })
        .collect()
}

fn material_breakdown(
    used: &Used,
    factors: &[String],
    conditions: &[String],
    options: &Options,
    p: usize,
    names: &[String],
) -> Value {
    let (mut comp, mut prec, mut rcomp, mut rprec, mut homo) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
    if options.by_material {
        let all = 0..used.original.len();
        for c in conditions {
            let mut materials: Vec<String> = Vec::new();
            for r in all.clone().filter(|&r| &used.condition[r] == c) {
                if !materials.contains(&used.material[r]) {
                    materials.push(used.material[r].clone());
                }
            }
            let estimates: Vec<Estimate> = materials
                .iter()
                .map(|m| {
                    Estimate::new(
                        &Rows {
                            used,
                            rows: all
                                .clone()
                                .filter(|&r| &used.condition[r] == c && &used.material[r] == m)
                                .collect(),
                        },
                        factors,
                        options,
                        true,
                    )
                })
                .collect();
            for (m, e) in materials.iter().zip(&estimates) {
                comp.extend(with_material(spectral_components(e, c, p), m));
                prec.extend(with_material(spectral_precision(e, c, p), m));
                for r in 0..names.len() {
                    rcomp.extend(with_material(
                        response_components(e, c, p + r, &names[r]),
                        m,
                    ));
                    rprec.extend(with_material(response_precision(e, c, p + r, &names[r]), m));
                }
            }
            homo.extend(homogeneity(&estimates, &materials, c, p, names));
        }
    }
    object(vec![
        ("components", Value::Array(comp)),
        ("precision", Value::Array(prec)),
        (
            "response",
            object(vec![
                ("components", Value::Array(rcomp)),
                ("precision", Value::Array(rprec)),
            ]),
        ),
        ("homogeneity", Value::Array(homo)),
    ])
}

fn homogeneity(
    estimates: &[Estimate],
    materials: &[String],
    condition: &str,
    p: usize,
    names: &[String],
) -> Vec<Value> {
    let mut out = Vec::new();
    let Some(first) = estimates.first() else {
        return out;
    };
    let sources = &first.sources;
    let k = sources.len();
    let count = materials.len();
    let mut quantities = vec!["Mean over channels".to_string()];
    quantities.extend(names.iter().cloned());
    for (r, quantity) in quantities.iter().enumerate() {
        let mut values = vec![vec![f64::NAN; count]; k];
        let mut lower = values.clone();
        let mut upper = values.clone();
        for (m, e) in estimates.iter().enumerate() {
            for s in 0..k {
                if r == 0 {
                    values[s][m] = mean(&e.variance[s][..p]);
                } else {
                    let column = p + r - 1;
                    values[s][m] = e.variance[s][column];
                    lower[s][m] = e.component_lower[s][column];
                    upper[s][m] = e.component_upper[s][column];
                }
            }
        }
        for s in 0..k {
            let finite: Vec<usize> = (0..count).filter(|&m| values[s][m].is_finite()).collect();
            let (mut largest, mut smallest) = (String::new(), String::new());
            let (mut high, mut low, mut ratio, mut channel_ratio) =
                (f64::NAN, f64::NAN, f64::NAN, f64::NAN);
            let mut check = "not tested";
            if finite.len() >= 2 {
                let mut i = finite[0];
                let mut j = finite[0];
                for &m in &finite {
                    if values[s][m] > values[s][i] {
                        i = m;
                    }
                    if values[s][m] < values[s][j] {
                        j = m;
                    }
                }
                high = values[s][i];
                low = values[s][j];
                largest = materials[i].clone();
                smallest = materials[j].clone();
                ratio = if high == 0.0 { 1.0 } else { high / low };
                if r == 0 {
                    let mut per_channel: Vec<f64> = (0..p)
                        .map(|c| {
                            let vals: Vec<f64> = finite
                                .iter()
                                .map(|&m| estimates[m].variance[s][c])
                                .collect();
                            let mx = vals.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                            let mn = vals.iter().copied().fold(f64::INFINITY, f64::min);
                            if mx == 0.0 {
                                1.0
                            } else {
                                mx / mn
                            }
                        })
                        .collect();
                    sort_f64(&mut per_channel);
                    let len = per_channel.len();
                    channel_ratio = if len % 2 == 1 {
                        per_channel[len / 2]
                    } else {
                        (per_channel[len / 2 - 1] + per_channel[len / 2]) / 2.0
                    };
                } else if lower[s][i].is_finite() && upper[s][j].is_finite() {
                    check = if lower[s][i] > upper[s][j] {
                        "different"
                    } else {
                        "consistent"
                    };
                }
            }
            out.push(object(vec![
                ("condition", text(condition)),
                ("quantity", text(quantity)),
                ("source", text(&sources[s])),
                ("materials", whole(finite.len())),
                ("largestMaterial", text(&largest)),
                ("largestVariance", num(high)),
                ("smallestMaterial", text(&smallest)),
                ("smallestVariance", num(low)),
                ("ratio", num(ratio)),
                ("medianChannelRatio", num(channel_ratio)),
                ("check", text(check)),
            ]));
        }
    }
    out
}

// ---------------------------------------------------------------- planning

struct PlanRow {
    preparations: usize,
    scans: usize,
    estimable: bool,
    sd: f64,
    lower: f64,
    upper: f64,
    share: f64,
    floor: f64,
    cost: f64,
    meets: bool,
    meets_upper: bool,
    reason: String,
}

fn planning(
    estimates: &[Estimate],
    conditions: &[String],
    p: usize,
    names: &[String],
    options: &Options,
) -> (Vec<Value>, Vec<Value>) {
    let (mut plan, mut advice) = (Vec::new(), Vec::new());
    let q = names.len();
    let quantities: Vec<String> = if q > 0 {
        names.to_vec()
    } else {
        vec!["RMS over channels".into()]
    };
    let target = options.target;
    let cost = options.cost;
    for (c, e) in conditions.iter().zip(estimates) {
        let rows: Vec<usize> = (0..e.w.len())
            .filter(|&r| e.labels[r].scope == options.scope)
            .collect();
        let floor_estimable: Vec<bool> = rows
            .iter()
            .map(|&r| {
                let mut fw = e.w[r].clone();
                fw[0] = 0.0;
                e.scope_estimable[r] && row_residual_norm(&fw, &e.projector) < 1e-8
            })
            .collect();
        let scan_estimable = e.component_estimable[0];
        for (r, quantity) in quantities.iter().enumerate() {
            let k = e.sources.len();
            let (v, lower, upper): (Vec<f64>, Vec<f64>, Vec<f64>) = if q > 0 {
                let column = p + r;
                (
                    (0..k).map(|j| e.v[j][column]).collect(),
                    rows.iter().map(|&w| e.lower[w][column]).collect(),
                    rows.iter().map(|&w| e.upper[w][column]).collect(),
                )
            } else {
                (
                    (0..k).map(|j| mean(&e.v[j][..p])).collect(),
                    vec![f64::NAN; rows.len()],
                    vec![f64::NAN; rows.len()],
                )
            };
            let block: Vec<PlanRow> = rows
                .iter()
                .enumerate()
                .map(|(t, &w)| {
                    let row = &e.w[w];
                    let total = if e.scope_estimable[w] {
                        row.iter().zip(&v).map(|(a, b)| a * b).sum::<f64>()
                    } else {
                        f64::NAN
                    };
                    let floor = if floor_estimable[t] {
                        row.iter().zip(&v).skip(1).map(|(a, b)| a * b).sum::<f64>()
                    } else {
                        f64::NAN
                    };
                    let share = if scan_estimable {
                        row[0] * v[0] / total
                    } else {
                        f64::NAN
                    };
                    let sd = total.sqrt();
                    let label = &e.labels[w];
                    let design_cost =
                        label.preparations as f64 * (cost[0] + label.scans as f64 * cost[1]);
                    PlanRow {
                        preparations: label.preparations,
                        scans: label.scans,
                        estimable: e.scope_estimable[w],
                        sd,
                        lower: lower[t],
                        upper: upper[t],
                        share,
                        floor: floor.sqrt(),
                        cost: design_cost,
                        meets: !sd.is_nan() && !target.is_nan() && sd <= target,
                        meets_upper: !upper[t].is_nan() && !target.is_nan() && upper[t] <= target,
                        reason: e.reasons[w].clone(),
                    }
                })
                .collect();
            for b in &block {
                plan.push(object(vec![
                    ("condition", text(c)),
                    ("quantity", text(quantity)),
                    ("scope", text(SCOPES[options.scope])),
                    ("preparations", whole(b.preparations)),
                    ("scans", whole(b.scans)),
                    ("estimable", boolean(b.estimable)),
                    ("sd", num(b.sd)),
                    ("lower", num(b.lower)),
                    ("upper", num(b.upper)),
                    ("scanShare", num(b.share)),
                    ("floorSD", num(b.floor)),
                    ("cost", num(b.cost)),
                    ("meetsTarget", boolean(b.meets)),
                    ("meetsTargetUpper", boolean(b.meets_upper)),
                    ("reason", text(&b.reason)),
                ]));
            }
            advice.push(recommend(&block, &v, e, options, c, quantity));
        }
    }
    (plan, advice)
}

fn recommend(
    block: &[PlanRow],
    v: &[f64],
    e: &Estimate,
    options: &Options,
    condition: &str,
    quantity: &str,
) -> Value {
    let target = options.target;
    let cost = options.cost;
    let one: Vec<&PlanRow> = block.iter().filter(|b| b.preparations == 1).collect();
    let first = one.iter().find(|b| b.scans == 1).unwrap();
    let single = first.sd;
    let last = one.last().unwrap();
    let (best, best_scans) = (last.sd, last.scans);
    let floor_sd = one[0].floor;
    let share = first.share;
    let prep_index = e.sources.iter().position(|s| s == "Preparation");
    let scan_estimable = e.component_estimable[0];
    let mut optimal = f64::NAN;
    if cost.iter().all(|c| c.is_finite()) {
        if let Some(pi) = prep_index {
            if e.component_estimable[0] && e.component_estimable[pi] {
                optimal = (v[0] * cost[0] / (v[pi] * cost[1])).sqrt();
            }
        }
    }
    let (mut first_scans, mut required) = (f64::NAN, f64::NAN);
    let (mut suggested, mut basis) = (String::new(), String::new());
    if target.is_finite() {
        if let Some(hit) = one.iter().find(|b| b.meets) {
            first_scans = hit.scans as f64;
        }
        if floor_sd.is_finite() && single.is_finite() && scan_estimable {
            if floor_sd < target {
                required = (v[0]
                    / (one[0].preparations as f64 * (target * target - floor_sd * floor_sd))
                    - 1e-9)
                    .ceil()
                    .max(1.0);
            } else {
                required = f64::INFINITY;
            }
        }
        let candidates: Vec<&PlanRow> = block.iter().filter(|b| b.meets).collect();
        if !candidates.is_empty() {
            let mut pick = 0;
            if cost.iter().all(|c| c.is_finite()) {
                for (i, b) in candidates.iter().enumerate() {
                    if b.cost < candidates[pick].cost {
                        pick = i;
                    }
                }
                basis = "lowest cost".into();
            } else {
                for (i, b) in candidates.iter().enumerate() {
                    let key = (b.preparations * b.scans, b.preparations);
                    let best_key = (
                        candidates[pick].preparations * candidates[pick].scans,
                        candidates[pick].preparations,
                    );
                    if key < best_key {
                        pick = i;
                    }
                }
                basis = "fewest scans, then fewest preparations".into();
            }
            suggested = format!(
                "{} preparation(s) x {} scan(s)",
                candidates[pick].preparations, candidates[pick].scans
            );
        }
    }
    let mut decision = decide(
        &one,
        first,
        single,
        best,
        best_scans,
        floor_sd,
        share,
        target,
        first_scans,
        required,
        &suggested,
        &basis,
        options,
    );
    if single.is_finite() && (!scan_estimable || !floor_sd.is_finite()) {
        decision = aliased_decision(single, target, &suggested, &basis);
    }
    object(vec![
        ("condition", text(condition)),
        ("quantity", text(quantity)),
        ("scope", text(SCOPES[options.scope])),
        ("targetSD", num(target)),
        ("singleScanSD", num(single)),
        ("maxScans", whole(best_scans)),
        ("maxScansSD", num(best)),
        ("floorSD", num(floor_sd)),
        ("scanShare", num(share)),
        ("firstScansMeetingTarget", num(first_scans)),
        ("requiredScans", num(required)),
        ("suggestedDesign", text(&suggested)),
        ("suggestedBasis", text(&basis)),
        ("optimalScansPerPreparation", num(optimal)),
        ("decision", text(&decision)),
    ])
}

fn aliased_decision(single: f64, target: f64, suggested: &str, basis: &str) -> String {
    let mut text = format!(
        "One scan of one preparation has SD {}, but the scan and preparation terms cannot be separated: supply rescans of a preparation (at least two scans of one preparation under identical conditions) before planning scans per result.",
        format_g(single, 4)
    );
    if target.is_finite() {
        if single <= target {
            text = format!("Target met by one scan of one preparation. {text}");
        } else if !suggested.is_empty() {
            text = format!("{text} Tested design that meets the target ({basis}): {suggested}.");
        }
    }
    text
}

#[allow(clippy::too_many_arguments)]
fn decide(
    one: &[&PlanRow],
    first: &PlanRow,
    single: f64,
    best: f64,
    best_scans: usize,
    floor_sd: f64,
    share: f64,
    target: f64,
    first_scans: f64,
    required: f64,
    suggested: &str,
    basis: &str,
    options: &Options,
) -> String {
    if !single.is_finite() {
        return format!(
            "Not estimable at {} scope: {}",
            SCOPES[options.scope], one[0].reason
        );
    }
    let _ = first;
    let gain = 100.0 * (1.0 - best / single);
    if !target.is_finite() {
        return format!(
            "Scan-to-scan variation is {}% of the single-scan variance. {} scans per preparation give SD {} ({}% lower); the floor with more scans is {}.",
            format_f0(100.0 * share),
            best_scans,
            format_g(best, 4),
            format_f0(gain),
            format_g(floor_sd, 4)
        );
    }
    if single <= target {
        "Target met by one scan of one preparation.".into()
    } else if first_scans.is_finite() {
        let sd = one
            .iter()
            .find(|b| b.scans as f64 == first_scans)
            .map_or(f64::NAN, |b| b.sd);
        format!(
            "More scans help: {} scans per preparation meet the target (SD {}).",
            format_d(first_scans),
            format_g(sd, 4)
        )
    } else if required.is_finite() {
        let mut text = format!("More scans help beyond the tested range: about {} scans per preparation are needed (floor {}).", format_d(required), format_g(floor_sd, 4));
        if !suggested.is_empty() {
            text = format!("{text} Tested design that meets the target ({basis}): {suggested}.");
        }
        text
    } else if !suggested.is_empty() {
        format!("More scans of one preparation cannot meet the target (floor {}). Average preparations instead: {suggested}.", format_g(floor_sd, 4))
    } else {
        format!(
            "The target is below the floor of every tested design (one-preparation floor {}). Reduce preparation, sampling or between-occasion variation rather than adding scans.",
            format_g(floor_sd, 4)
        )
    }
}

// ------------------------------------------------------------------ design

fn design_audit(
    estimates: &[Estimate],
    conditions: &[String],
    used: &Used,
    factors: &[String],
    study: &Study,
    options: &Options,
) -> Value {
    let mut counts = Vec::new();
    let mut sources = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    for (c, e) in conditions.iter().zip(estimates) {
        let mut row = vec![
            ("condition".to_string(), text(c)),
            ("scans".to_string(), whole(e.n)),
            ("materials".to_string(), whole(e.materials)),
        ];
        for (j, f) in factors.iter().enumerate() {
            row.push((camel(f) + "s", whole(e.groups[j + 1])));
        }
        row.push(("pairs".into(), whole(e.design.pairs())));
        row.push(("patterns".into(), whole(e.design.patterns())));
        row.push(("maxScansPerCell".into(), whole(e.max_cell)));
        counts.push(Value::Object(row));
        let alias = e.alias_notes();
        for s in 0..e.sources.len() {
            sources.push(object(vec![
                ("condition", text(c)),
                ("source", text(&e.sources[s])),
                ("groups", whole(e.groups[s])),
                ("varying", boolean(e.varying[s])),
                ("estimable", boolean(e.component_estimable[s])),
                ("note", text(&alias[s])),
            ]));
        }
        let bad: Vec<String> = (0..e.sources.len())
            .filter(|&s| !e.component_estimable[s] && e.varying[s])
            .map(|s| e.sources[s].clone())
            .collect();
        if !bad.is_empty() {
            notes.push(format!("{c}: {} cannot be separated. Repeat preparations/scans or cross the affected factors on common material.", bad.join(", ")));
        }
        if !factors.iter().any(|f| f == "Preparation") {
            notes.push(format!(
                "{c}: no Preparation IDs, so rescans and fresh preparations are not separated."
            ));
        }
        let projected: Vec<String> = options
            .scans
            .iter()
            .filter(|&&m| m > e.max_cell)
            .map(|m| m.to_string())
            .collect();
        if !projected.is_empty() {
            notes.push(format!(
                "{c}: {} scans per result exceed the most rescans observed under identical conditions ({}); their precision is a projection that assumes independent rescans.",
                projected.join(", "),
                e.max_cell
            ));
        }
        let mut mats: Vec<&String> = (0..used.original.len())
            .filter(|&r| &used.condition[r] == c)
            .map(|r| &used.material[r])
            .collect();
        mats.dedup();
        let distinct = {
            let mut u: Vec<&String> = Vec::new();
            for m in mats {
                if !u.contains(&m) {
                    u.push(m);
                }
            }
            u.len()
        };
        if distinct < 2 && e.n > 0 {
            notes.push(format!(
                "{c}: one material only; precision may depend on the material."
            ));
        }
    }
    object(vec![
        ("counts", Value::Array(counts)),
        ("sources", Value::Array(sources)),
        ("notes", texts(&notes)),
        ("alignment", text(&study.alignment)),
        ("orderBasis", text(&study.order_basis)),
        ("factors", texts(factors)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lsqnonneg_matches_a_known_solution() {
        // MATLAB doc example: C = [0.0372 0.2869; 0.6861 0.7071; 0.6233 0.6245; 0.6344 0.6170],
        // d = [0.8587; 0.1781; 0.0747; 0.8405] gives x = [0; 0.6929].
        let c = vec![
            vec![0.0372, 0.6861, 0.6233, 0.6344],
            vec![0.2869, 0.7071, 0.6245, 0.6170],
        ];
        let d = [0.8587, 0.1781, 0.0747, 0.8405];
        let x = lsqnonneg(&c, &d);
        assert_eq!(x[0], 0.0);
        assert!((x[1] - 0.6929).abs() < 1e-4, "{x:?}");
    }

    #[test]
    fn matlab_quantile_midpoints() {
        let v = [1.0, 2.0, 3.0, 4.0];
        assert_eq!(matlab_quantile(&v, 0.5), 2.5);
        assert_eq!(matlab_quantile(&v, 0.1), 1.0);
        assert_eq!(matlab_quantile(&v, 0.375), 2.0);
        assert_eq!(matlab_quantile(&v, 0.99), 4.0);
    }

    #[test]
    fn format_g_is_printf() {
        assert_eq!(format_g(2.6457513110645907, 4), "2.646");
        assert_eq!(format_g(0.000012345, 4), "1.234e-05");
        assert_eq!(format_g(12345.0, 4), "1.234e+04");
        assert_eq!(format_g(100.0, 4), "100");
        assert_eq!(format_f0(22.5), "22");
    }
}
