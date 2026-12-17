//! Representative subsets of samples: Kennard-Stone and DUPLEX. Port of
//! `patworks.modelSelection.selectSamples`.
//!
//! Kennard-Stone (Kennard & Stone 1969, Technometrics 11:137) starts with the
//! two rows farthest apart and repeatedly adds the row whose nearest selected
//! row is farthest away. DUPLEX (Snee 1977, Technometrics 19:415) does the
//! same for two sets in turn, so that the selected (calibration) set and the
//! rest (test set) both span the data.
//!
//! PATworks conventions kept:
//! - distances are Euclidean, between the rows (or group means) after
//!   centring on the mean of the eligible units, optionally dividing every
//!   column by its standard deviation (`n - 1`; a spread of at most `eps`
//!   counts as 1), then dividing by the largest absolute value;
//! - squared distances come from `|a|^2 + |b|^2 - 2 a.b`, clipped at zero,
//!   and are stored when the `n x n` matrix takes at most 64 MB; above that,
//!   the farthest pair uses the same formula in blocks and every later
//!   distance is a direct sum of squared differences;
//! - one row is the row farthest from the centroid; two or more start with
//!   the farthest pair;
//! - ties go to the earlier row: the farthest pair is the first `(i, j)`,
//!   `i < j`, in row order, and every later pick the first of the farthest;
//! - DUPLEX's test set starts with the farthest pair of the remaining rows
//!   (with one test row wanted, the remaining row farthest from their mean)
//!   and then takes turns with the calibration set until every eligible row
//!   is in one of them;
//! - with groups, whole groups are picked through their mean spectra; units
//!   are the groups in the order they first appear in the data;
//! - an empty list of included rows means every row (MATLAB cannot tell an
//!   empty `IncludedRows` from none).
//!
//! Indices are 0-based. `indices` is ascending, as PATworks' first output;
//! `selection_order` keeps the order in which rows were picked.

use crate::error::{Error, Result};
use crate::matrix::Mat;

/// Which design `select_samples` builds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SelectionMethod {
    /// `"kennard-stone"` (the default).
    #[default]
    KennardStone,
    /// `"duplex"`: alternate calibration and test picks.
    Duplex,
}

impl SelectionMethod {
    /// PATworks' name of the method.
    pub fn name(self) -> &'static str {
        match self {
            Self::KennardStone => "kennard-stone",
            Self::Duplex => "duplex",
        }
    }

    /// The method named as in PATworks (`"kennard-stone"` or `"duplex"`).
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "kennard-stone" => Ok(Self::KennardStone),
            "duplex" => Ok(Self::Duplex),
            other => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Method must be \"kennard-stone\" or \"duplex\", not \"{other}\"."),
            )),
        }
    }
}

/// The candidate rows (PATworks' `IncludedRows`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Included<'a> {
    /// Every row.
    #[default]
    All,
    /// Distinct 0-based row indices, in any order; empty means every row.
    Rows(&'a [usize]),
    /// One flag per row; empty means every row.
    Mask(&'a [bool]),
}

/// Options of `select_samples`, with PATworks' defaults.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SelectionOptions<'a> {
    pub method: SelectionMethod,
    /// One group label per row (any integer codes): whole groups are picked
    /// and `count` counts groups.
    pub groups: Option<&'a [usize]>,
    pub included: Included<'a>,
    /// Divide each column by its standard deviation before the distances.
    pub scale: bool,
}

/// The selection and how it was made (PATworks' `DETAILS`).
#[derive(Clone, Debug, PartialEq)]
pub struct Selection {
    pub method: SelectionMethod,
    /// Selected rows, ascending (PATworks' first output, `TrainIndices`).
    pub indices: Vec<usize>,
    /// One flag per row of the data: selected.
    pub mask: Vec<bool>,
    /// Eligible rows not selected, ascending (DUPLEX's test set).
    pub test_indices: Vec<usize>,
    /// Rows outside the candidates, ascending.
    pub excluded_indices: Vec<usize>,
    /// The candidate rows, ascending.
    pub included_indices: Vec<usize>,
    /// Selected rows in the order they were picked (a group's rows together,
    /// ascending).
    pub selection_order: Vec<usize>,
    /// Picked units (positions in `group_labels`) in order.
    pub unit_selection_order: Vec<usize>,
    pub num_eligible_units: usize,
    pub num_selected_units: usize,
    /// Label of every eligible unit: its row index without groups, its
    /// group label with them.
    pub group_labels: Vec<usize>,
    pub scale: bool,
    /// Mean of the eligible units, subtracted before the distances.
    pub center: Vec<f64>,
    /// Divisor of each column (all ones unless `scale`).
    pub column_scale: Vec<f64>,
    /// Bytes of the stored distance matrix (0 when computed on demand).
    pub distance_storage_bytes: usize,
}

/// PATworks stores the distances when `8 n^2 <= 64e6` bytes.
pub const DISTANCE_STORAGE_LIMIT: usize = 64_000_000;

/// Pick `count` rows (or groups) of `x` that cover it evenly. Port of
/// `patworks.modelSelection.selectSamples`.
pub fn select_samples(x: &Mat, count: usize, options: &SelectionOptions) -> Result<Selection> {
    select_samples_with_storage(x, count, options, DISTANCE_STORAGE_LIMIT)
}

/// `select_samples` with another limit on the stored distance matrix (in
/// bytes): 0 forces the on-demand route (tests and measurements).
#[doc(hidden)]
pub fn select_samples_with_storage(
    x: &Mat,
    count: usize,
    options: &SelectionOptions,
    storage_limit: usize,
) -> Result<Selection> {
    if x.rows == 0 || x.cols == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "X must not be empty.",
        ));
    }
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "X must be finite (no NaN or Inf).",
        ));
    }
    let n = x.rows;
    let p = x.cols;
    let eligible = row_indices(options.included, n)?;
    let units = selection_units(options.groups, &eligible, x)?;
    let unit_count = units.rows.len();
    if count > unit_count {
        return Err(Error::new(
            "patworks:modelSelection:SelectionCount",
            "The requested count exceeds the eligible sample/group count.",
        ));
    }

    let mut data = units.centroids;
    let mut center = vec![0.0; p];
    let mut spread = vec![1.0; p];
    if unit_count > 0 {
        center = column_means(&data, unit_count, p);
        for row in data.chunks_exact_mut(p) {
            for (v, c) in row.iter_mut().zip(&center) {
                *v -= c;
            }
        }
        if options.scale && unit_count > 1 {
            // std(units, 0, 1): MATLAB subtracts the (near-zero) mean again.
            let again = column_means(&data, unit_count, p);
            let mut squares = vec![0.0; p];
            for row in data.chunks_exact(p) {
                for ((s, v), m) in squares.iter_mut().zip(row).zip(&again) {
                    *s += (v - m) * (v - m);
                }
            }
            for (s, q) in spread.iter_mut().zip(&squares) {
                let sd = (q / (unit_count - 1) as f64).sqrt();
                *s = if sd <= f64::EPSILON { 1.0 } else { sd };
            }
            for row in data.chunks_exact_mut(p) {
                for (v, s) in row.iter_mut().zip(&spread) {
                    *v /= s;
                }
            }
        }
    }
    if !data.iter().all(|v| v.is_finite()) {
        return Err(Error::new(
            "patworks:modelSelection:SelectionNumerics",
            "The selection geometry overflowed; rescale the finite inputs.",
        ));
    }
    let magnitude = data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    if magnitude > 0.0 {
        data.iter_mut().for_each(|v| *v /= magnitude);
    }

    let stored = (unit_count as u128).pow(2) * 8 <= storage_limit as u128;
    let geometry = Geometry::new(data, unit_count, p, stored);
    let order = match options.method {
        SelectionMethod::Duplex => duplex_order(&geometry, count),
        SelectionMethod::KennardStone => coverage_order(&geometry, count),
    };

    let selection_order: Vec<usize> = order
        .iter()
        .flat_map(|u| units.rows[*u].iter().copied())
        .collect();
    let mut mask = vec![false; n];
    for &i in &selection_order {
        mask[i] = true;
    }
    let indices: Vec<usize> = (0..n).filter(|i| mask[*i]).collect();
    let mut included_mask = vec![false; n];
    for &i in &eligible {
        included_mask[i] = true;
    }
    Ok(Selection {
        method: options.method,
        test_indices: (0..n).filter(|i| included_mask[*i] && !mask[*i]).collect(),
        excluded_indices: (0..n).filter(|i| !included_mask[*i]).collect(),
        included_indices: eligible,
        indices,
        mask,
        selection_order,
        unit_selection_order: order,
        num_eligible_units: unit_count,
        num_selected_units: count,
        group_labels: units.labels,
        scale: options.scale,
        center,
        column_scale: spread,
        distance_storage_bytes: geometry.distances.as_ref().map_or(0, |d| 8 * d.len()),
    })
}

fn column_means(data: &[f64], rows: usize, cols: usize) -> Vec<f64> {
    let mut means = vec![0.0; cols];
    for row in data.chunks_exact(cols) {
        for (m, v) in means.iter_mut().zip(row) {
            *m += v;
        }
    }
    means.iter_mut().for_each(|m| *m /= rows as f64);
    means
}

fn row_indices(value: Included, n: usize) -> Result<Vec<usize>> {
    let invalid = || {
        Error::new(
            "patworks:modelSelection:SelectionRows",
            "IncludedRows must be distinct original row indices or a full logical mask.",
        )
    };
    match value {
        Included::All => Ok((0..n).collect()),
        Included::Rows([]) => Ok((0..n).collect()),
        Included::Mask([]) => Ok((0..n).collect()),
        Included::Mask(mask) => {
            if mask.len() != n {
                return Err(invalid());
            }
            Ok((0..n).filter(|i| mask[*i]).collect())
        }
        Included::Rows(rows) => {
            let mut seen = vec![false; n];
            for &i in rows {
                if i >= n || seen[i] {
                    return Err(invalid());
                }
                seen[i] = true;
            }
            Ok((0..n).filter(|i| seen[*i]).collect())
        }
    }
}

struct Units {
    /// Row-major `rows.len() x p` centroids.
    centroids: Vec<f64>,
    /// Rows of each unit, ascending.
    rows: Vec<Vec<usize>>,
    labels: Vec<usize>,
}

fn selection_units(groups: Option<&[usize]>, eligible: &[usize], x: &Mat) -> Result<Units> {
    let n = x.rows;
    let p = x.cols;
    let Some(groups) = groups else {
        let mut centroids = Vec::with_capacity(eligible.len() * p);
        for &i in eligible {
            centroids.extend_from_slice(x.row(i));
        }
        return Ok(Units {
            centroids,
            rows: eligible.iter().map(|i| vec![*i]).collect(),
            labels: eligible.to_vec(),
        });
    };
    if groups.len() != n {
        return Err(Error::new(
            "patworks:modelSelection:SelectionGroups",
            "Groups must contain one finite numeric or nonmissing text label per row.",
        ));
    }
    // unique(groups, 'stable'): codes in order of first appearance.
    let mut distinct = groups.to_vec();
    crate::sort::sort_usize(&mut distinct);
    distinct.dedup();
    let mut code_of = vec![usize::MAX; distinct.len()];
    let mut labels: Vec<usize> = Vec::new();
    let codes: Vec<usize> = groups
        .iter()
        .map(|g| {
            let k = distinct.binary_search(g).unwrap();
            if code_of[k] == usize::MAX {
                code_of[k] = labels.len();
                labels.push(*g);
            }
            code_of[k]
        })
        .collect();
    let mut totals = vec![0usize; labels.len()];
    for c in &codes {
        totals[*c] += 1;
    }
    let mut included_totals = vec![0usize; labels.len()];
    for &i in eligible {
        included_totals[codes[i]] += 1;
    }
    if included_totals
        .iter()
        .zip(&totals)
        .any(|(inc, all)| *inc > 0 && inc != all)
    {
        return Err(Error::new(
            "patworks:modelSelection:PartialSelectionGroup",
            "IncludedRows must include or exclude every member of each group.",
        ));
    }
    let selected: Vec<usize> = (0..labels.len())
        .filter(|c| included_totals[*c] > 0)
        .collect();
    let mut rows = vec![Vec::new(); selected.len()];
    let mut position = vec![usize::MAX; labels.len()];
    for (k, c) in selected.iter().enumerate() {
        position[*c] = k;
    }
    for (i, c) in codes.iter().enumerate() {
        if position[*c] != usize::MAX {
            rows[position[*c]].push(i);
        }
    }
    let mut centroids = vec![0.0; selected.len() * p];
    for (k, members) in rows.iter().enumerate() {
        let out = &mut centroids[k * p..(k + 1) * p];
        for &i in members {
            for (o, v) in out.iter_mut().zip(x.row(i)) {
                *o += v;
            }
        }
        out.iter_mut().for_each(|o| *o /= members.len() as f64);
    }
    Ok(Units {
        centroids,
        rows,
        labels: selected.iter().map(|c| labels[*c]).collect(),
    })
}

/// The scaled units, their squared norms and, when stored, every squared
/// distance.
struct Geometry {
    x: Vec<f64>,
    n: usize,
    p: usize,
    norms: Vec<f64>,
    distances: Option<Vec<f64>>,
}

/// Columns per chunk of the Gram products: every inner product (and squared
/// norm) is the sum, chunk by chunk in column order, of `chunk_dot` over the
/// chunk, so that it is bit-identical wherever and in whichever block it is
/// computed, and a duplicated row is at distance exactly 0.
const CHUNK: usize = 256;
/// Rows per tile of the Gram products.
const TILE: usize = 32;

impl Geometry {
    fn new(x: Vec<f64>, n: usize, p: usize, stored: bool) -> Self {
        let row = |i: usize| &x[i * p..(i + 1) * p];
        let norms: Vec<f64> = (0..n).map(|i| chunked_dot(row(i), row(i))).collect();
        let distances = stored.then(|| {
            let mut d = vec![0.0; n * n];
            gram_upper(&x, n, p, &mut d);
            for i in 0..n {
                d[i * n + i] = 0.0;
                for j in i + 1..n {
                    let value = (norms[i] + norms[j] - 2.0 * d[i * n + j]).max(0.0);
                    d[i * n + j] = value;
                    d[j * n + i] = value;
                }
            }
            d
        });
        Self {
            x,
            n,
            p,
            norms,
            distances,
        }
    }

    fn row(&self, i: usize) -> &[f64] {
        &self.x[i * self.p..(i + 1) * self.p]
    }

    /// Squared distance of every unit to unit `index`.
    fn column(&self, index: usize) -> Vec<f64> {
        match &self.distances {
            Some(d) => d[index * self.n..(index + 1) * self.n].to_vec(),
            None => {
                let target = self.row(index);
                (0..self.n)
                    .map(|i| {
                        let mut acc = [0.0f64; 4];
                        let a = self.row(i);
                        let chunks = a.len() / 4;
                        for k in 0..chunks {
                            let j = 4 * k;
                            for l in 0..4 {
                                let d = a[j + l] - target[j + l];
                                acc[l] += d * d;
                            }
                        }
                        let mut total = (acc[0] + acc[1]) + (acc[2] + acc[3]);
                        for j in 4 * chunks..a.len() {
                            let d = a[j] - target[j];
                            total += d * d;
                        }
                        total
                    })
                    .collect()
            }
        }
    }

    /// First `(i, j)`, `i < j` in the order of `available`, with the largest
    /// squared distance.
    fn farthest_pair(&self, available: &[usize]) -> [usize; 2] {
        let mut best = f64::NEG_INFINITY;
        let mut pair = [available[0], available[1]];
        match &self.distances {
            Some(d) => {
                for (a, &i) in available.iter().enumerate() {
                    for &j in &available[a + 1..] {
                        let value = d[i * self.n + j];
                        if value > best {
                            best = value;
                            pair = [i, j];
                        }
                    }
                }
            }
            None => {
                // As PATworks: blocks of rows against all available rows,
                // |a|^2 + |b|^2 - 2 a.b as in the stored route.
                let mut block = vec![0.0; TILE * available.len()];
                for (start, rows) in available.chunks(TILE).enumerate() {
                    let first = start * TILE;
                    let block = &mut block[..rows.len() * available.len()];
                    gram_rows(&self.x, self.p, rows, available, first, block);
                    for (r, &i) in rows.iter().enumerate() {
                        for (c, &j) in available.iter().enumerate().skip(first + r + 1) {
                            let value = (self.norms[i] + self.norms[j]
                                - 2.0 * block[r * available.len() + c])
                                .max(0.0);
                            if value > best {
                                best = value;
                                pair = [i, j];
                            }
                        }
                    }
                }
            }
        }
        pair
    }
}

/// One chunk of an inner product, as every Gram entry sums it: two running
/// sums over alternate columns, added, then the odd last column.
#[inline(always)]
fn chunk_dot(a: &[f64], b: &[f64]) -> f64 {
    let (mut even, mut odd) = (0.0, 0.0);
    for (x, y) in a.chunks_exact(2).zip(b.chunks_exact(2)) {
        even += x[0] * y[0];
        odd += x[1] * y[1];
    }
    let mut total = even + odd;
    if a.len() % 2 == 1 {
        total += a[a.len() - 1] * b[a.len() - 1];
    }
    total
}

/// `chunk_dot` of rows `a0`, `a1` with `b0`, `b1`, the same arithmetic per
/// pair: `[a0.b0, a0.b1, a1.b0, a1.b1]`. Loads each value once for two
/// products.
#[inline(always)]
fn chunk_dot_2x2(a0: &[f64], a1: &[f64], b0: &[f64], b1: &[f64]) -> [f64; 4] {
    let mut s = [0.0f64; 8];
    for (((x0, x1), y0), y1) in a0
        .chunks_exact(2)
        .zip(a1.chunks_exact(2))
        .zip(b0.chunks_exact(2))
        .zip(b1.chunks_exact(2))
    {
        s[0] += x0[0] * y0[0];
        s[1] += x0[1] * y0[1];
        s[2] += x0[0] * y1[0];
        s[3] += x0[1] * y1[1];
        s[4] += x1[0] * y0[0];
        s[5] += x1[1] * y0[1];
        s[6] += x1[0] * y1[0];
        s[7] += x1[1] * y1[1];
    }
    let mut out = [s[0] + s[1], s[2] + s[3], s[4] + s[5], s[6] + s[7]];
    if a0.len() % 2 == 1 {
        let l = a0.len() - 1;
        out[0] += a0[l] * b0[l];
        out[1] += a0[l] * b1[l];
        out[2] += a1[l] * b0[l];
        out[3] += a1[l] * b1[l];
    }
    out
}

/// Inner product summed chunk by chunk (see `CHUNK`).
fn chunked_dot(a: &[f64], b: &[f64]) -> f64 {
    let mut total = 0.0;
    let mut start = 0;
    while start < a.len() {
        let end = (start + CHUNK).min(a.len());
        total += chunk_dot(&a[start..end], &b[start..end]);
        start = end;
    }
    total
}

/// Upper triangle (with the diagonal) of `x x'` into `out` (`n x n`, zeros
/// on entry; some entries below the diagonal get values too). Tiled so that
/// two tiles of rows stay in cache, in blocks of two by two rows; each entry
/// equals `chunked_dot`.
fn gram_upper(x: &[f64], n: usize, p: usize, out: &mut [f64]) {
    let mut start = 0;
    while start < p {
        let end = (start + CHUNK).min(p);
        let row = |i: usize| &x[i * p + start..i * p + end];
        for ib in (0..n).step_by(TILE) {
            let i_end = (ib + TILE).min(n);
            for jb in (ib..n).step_by(TILE) {
                let j_end = (jb + TILE).min(n);
                for i in (ib..i_end).step_by(2) {
                    let both_i = i + 1 < i_end;
                    for j in (if jb == ib { i } else { jb }..j_end).step_by(2) {
                        if both_i && j + 1 < j_end {
                            let v = chunk_dot_2x2(row(i), row(i + 1), row(j), row(j + 1));
                            out[i * n + j] += v[0];
                            out[i * n + j + 1] += v[1];
                            out[(i + 1) * n + j] += v[2];
                            out[(i + 1) * n + j + 1] += v[3];
                        } else {
                            for a in i..(i + 2).min(i_end) {
                                for b in j..(j + 2).min(j_end) {
                                    out[a * n + b] += chunk_dot(row(a), row(b));
                                }
                            }
                        }
                    }
                }
            }
        }
        start = end;
    }
}

/// `x[rows] x[columns]'` (`rows.len() x columns.len()`) into `out`, from
/// column position `skip` on (earlier entries are zero); each entry equals
/// `chunked_dot`.
fn gram_rows(x: &[f64], p: usize, rows: &[usize], columns: &[usize], skip: usize, out: &mut [f64]) {
    let width = columns.len();
    out.iter_mut().for_each(|v| *v = 0.0);
    let mut start = 0;
    while start < p {
        let end = (start + CHUNK).min(p);
        for jb in (skip..width).step_by(TILE) {
            for (r, &i) in rows.iter().enumerate() {
                let a = &x[i * p + start..i * p + end];
                for c in jb..(jb + TILE).min(width) {
                    let j = columns[c];
                    out[r * width + c] += chunk_dot(a, &x[j * p + start..j * p + end]);
                }
            }
        }
        start = end;
    }
}

/// First position of the largest `value` among units not yet allocated.
fn farthest(values: &[f64], allocated: &[bool]) -> usize {
    let mut best = f64::NEG_INFINITY;
    let mut chosen = usize::MAX;
    for (i, (v, taken)) in values.iter().zip(allocated).enumerate() {
        if !taken && (*v > best || chosen == usize::MAX) {
            best = *v;
            chosen = i;
        }
    }
    chosen
}

/// First position of the largest value.
fn argmax(values: &[f64]) -> usize {
    let mut chosen = 0;
    for (i, v) in values.iter().enumerate() {
        if *v > values[chosen] {
            chosen = i;
        }
    }
    chosen
}

fn update_nearest(nearest: &mut [f64], distances: &[f64]) {
    for (m, d) in nearest.iter_mut().zip(distances) {
        // MATLAB min(a, b): the smaller, a when equal.
        if *d < *m {
            *m = *d;
        }
    }
}

/// Kennard-Stone: PATworks' `coverageOrder`.
fn coverage_order(g: &Geometry, k: usize) -> Vec<usize> {
    let n = g.n;
    if k == 0 {
        return Vec::new();
    }
    if k == 1 {
        return vec![argmax(&g.norms)];
    }
    let all: Vec<usize> = (0..n).collect();
    let mut order = g.farthest_pair(&all).to_vec();
    let mut allocated = vec![false; n];
    allocated[order[0]] = true;
    allocated[order[1]] = true;
    let mut nearest = g.column(order[0]);
    update_nearest(&mut nearest, &g.column(order[1]));
    while order.len() < k {
        let chosen = farthest(&nearest, &allocated);
        order.push(chosen);
        allocated[chosen] = true;
        if order.len() < k {
            update_nearest(&mut nearest, &g.column(chosen));
        }
    }
    order
}

/// DUPLEX: PATworks' `duplexOrder`. Returns the calibration picks in order.
fn duplex_order(g: &Geometry, k: usize) -> Vec<usize> {
    let n = g.n;
    if k == 0 {
        return Vec::new();
    }
    let mut selected = Vec::with_capacity(k);
    let mut allocated = vec![false; n];
    let mut cal_nearest = vec![f64::INFINITY; n];
    let mut test_nearest = vec![f64::INFINITY; n];
    let initial: Vec<usize> = if k == 1 {
        vec![argmax(&g.norms)]
    } else {
        let all: Vec<usize> = (0..n).collect();
        g.farthest_pair(&all).to_vec()
    };
    for &u in &initial {
        selected.push(u);
        allocated[u] = true;
        update_nearest(&mut cal_nearest, &g.column(u));
    }

    let wanted_test = n - k;
    let remaining: Vec<usize> = (0..n).filter(|i| !allocated[*i]).collect();
    let initial_test: Vec<usize> = match wanted_test.min(2) {
        0 => Vec::new(),
        1 => {
            // The remaining unit farthest from the remaining units' mean.
            let mean = {
                let mut m = vec![0.0; g.p];
                for &i in &remaining {
                    for (a, v) in m.iter_mut().zip(g.row(i)) {
                        *a += v;
                    }
                }
                m.iter_mut().for_each(|a| *a /= remaining.len() as f64);
                m
            };
            let spread: Vec<f64> = remaining
                .iter()
                .map(|i| {
                    g.row(*i)
                        .iter()
                        .zip(&mean)
                        .map(|(v, m)| (v - m) * (v - m))
                        .sum()
                })
                .collect();
            vec![remaining[argmax(&spread)]]
        }
        _ => g.farthest_pair(&remaining).to_vec(),
    };
    for &u in &initial_test {
        allocated[u] = true;
        update_nearest(&mut test_nearest, &g.column(u));
    }
    let mut test_count = initial_test.len();

    while selected.len() < k || test_count < wanted_test {
        if selected.len() < k {
            let chosen = farthest(&cal_nearest, &allocated);
            selected.push(chosen);
            allocated[chosen] = true;
            if selected.len() < k {
                update_nearest(&mut cal_nearest, &g.column(chosen));
            }
        }
        if test_count < wanted_test {
            let chosen = farthest(&test_nearest, &allocated);
            test_count += 1;
            allocated[chosen] = true;
            if test_count < wanted_test {
                update_nearest(&mut test_nearest, &g.column(chosen));
            }
        }
    }
    selected
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(values: &[f64]) -> Mat {
        Mat::new(values.len(), 1, values.to_vec()).unwrap()
    }

    fn ks(x: &Mat, count: usize) -> Selection {
        select_samples(x, count, &SelectionOptions::default()).unwrap()
    }

    fn duplex(x: &Mat, count: usize) -> Selection {
        let options = SelectionOptions {
            method: SelectionMethod::Duplex,
            ..Default::default()
        };
        select_samples(x, count, &options).unwrap()
    }

    const LINE: [f64; 6] = [0.0, 1.0, 4.0, 8.0, 13.0, 20.0];

    // SampleSelectionExpansionTest.selectsHandSolvableCoverage
    #[test]
    fn selects_hand_solvable_coverage() {
        let s = ks(&column(&LINE), 3);
        assert_eq!(s.indices, vec![0, 3, 5]);
        assert_eq!(s.selection_order, vec![0, 5, 3]);
        assert_eq!(s.test_indices, vec![1, 2, 4]);
        assert_eq!(s.mask, vec![true, false, false, true, false, true]);
        assert_eq!(s.unit_selection_order, vec![0, 5, 3]);
        assert_eq!(s.num_eligible_units, 6);
        assert_eq!(s.num_selected_units, 3);
        assert_eq!(s.included_indices, (0..6).collect::<Vec<_>>());
        assert!(s.excluded_indices.is_empty());
        assert_eq!(s.distance_storage_bytes, 8 * 36);
    }

    // SampleSelectionExpansionTest.zeroAndAllHaveExplicitResults
    #[test]
    fn zero_and_all_have_explicit_results() {
        let x = column(&[1.0, 2.0, 3.0, 4.0, 5.0]);
        assert!(ks(&x, 0).indices.is_empty());
        assert_eq!(ks(&x, 5).indices, vec![0, 1, 2, 3, 4]);
        assert!(duplex(&x, 0).indices.is_empty());
        assert_eq!(duplex(&x, 5).indices, vec![0, 1, 2, 3, 4]);
    }

    // SampleSelectionExpansionTest.singleChoosesFarthestFromCentroid
    #[test]
    fn single_chooses_farthest_from_centroid() {
        assert_eq!(ks(&column(&LINE), 1).indices, vec![5]);
        assert_eq!(duplex(&column(&LINE), 1).indices, vec![5]);
    }

    // SampleSelectionExpansionTest.duplicateTiesUseOriginalRowOrder
    #[test]
    fn duplicate_ties_use_original_row_order() {
        let x = Mat::new(5, 3, vec![1.0; 15]).unwrap();
        let s = ks(&x, 3);
        assert_eq!(s.indices, vec![0, 1, 2]);
        assert_eq!(s.selection_order, vec![0, 1, 2]);
        // DUPLEX: calibration 0 and 1, test 2 and 3, so calibration gets 4.
        let d = duplex(&x, 3);
        assert_eq!(d.selection_order, vec![0, 1, 4]);
        assert_eq!(d.test_indices, vec![2, 3]);
    }

    // SampleSelectionExpansionTest.sourceRowsSurviveSelectionAndExclusions
    #[test]
    fn source_rows_survive_selection_and_exclusions() {
        let options = SelectionOptions {
            included: Included::Rows(&[1, 3, 5]),
            ..Default::default()
        };
        let s = select_samples(&column(&LINE), 2, &options).unwrap();
        assert_eq!(s.indices, vec![1, 5]);
        assert_eq!(s.test_indices, vec![3]);
        assert_eq!(s.excluded_indices, vec![0, 2, 4]);
        assert_eq!(s.group_labels, vec![1, 3, 5]);
        // The same through a mask, and in any order.
        let mask = [false, true, false, true, false, true];
        let by_mask = SelectionOptions {
            included: Included::Mask(&mask),
            ..Default::default()
        };
        assert_eq!(select_samples(&column(&LINE), 2, &by_mask).unwrap(), s);
        let shuffled = SelectionOptions {
            included: Included::Rows(&[5, 1, 3]),
            ..Default::default()
        };
        assert_eq!(select_samples(&column(&LINE), 2, &shuffled).unwrap(), s);
    }

    // SampleSelectionExpansionTest.groupsAreSelectedAsIndivisibleCentroids
    #[test]
    fn groups_are_selected_as_indivisible_centroids() {
        let options = SelectionOptions {
            groups: Some(&[1, 1, 2, 2, 3, 3]),
            ..Default::default()
        };
        let x = column(&[0.0, 0.2, 4.0, 4.2, 10.0, 10.2]);
        let s = select_samples(&x, 2, &options).unwrap();
        assert_eq!(s.indices, vec![0, 1, 4, 5]);
        assert_eq!(s.test_indices, vec![2, 3]);
        assert_eq!(s.num_selected_units, 2);
        assert_eq!(s.num_eligible_units, 3);
        assert_eq!(s.unit_selection_order, vec![0, 2]);
        assert_eq!(s.selection_order, vec![0, 1, 4, 5]);
        assert_eq!(s.group_labels, vec![1, 2, 3]);
    }

    #[test]
    fn group_units_follow_first_appearance_and_keep_their_rows_together() {
        // Groups 7 (rows 0, 3), 5 (rows 1, 4), 9 (row 2): units in that order.
        let x = column(&[0.0, 10.0, 4.0, 0.2, 10.2]);
        let options = SelectionOptions {
            groups: Some(&[7, 5, 9, 7, 5]),
            ..Default::default()
        };
        let s = select_samples(&x, 3, &options).unwrap();
        assert_eq!(s.group_labels, vec![7, 5, 9]);
        assert_eq!(s.unit_selection_order, vec![0, 1, 2]);
        assert_eq!(s.selection_order, vec![0, 3, 1, 4, 2]);
        // Excluding a whole group drops it from the units.
        let without = SelectionOptions {
            groups: Some(&[7, 5, 9, 7, 5]),
            included: Included::Rows(&[0, 2, 3]),
            ..Default::default()
        };
        let s = select_samples(&x, 1, &without).unwrap();
        assert_eq!(s.group_labels, vec![7, 9]);
        assert_eq!(s.excluded_indices, vec![1, 4]);
    }

    // SampleSelectionExpansionTest.partialGroupsCannotLeakAcrossIncludedRows
    #[test]
    fn partial_groups_cannot_leak_across_included_rows() {
        let options = SelectionOptions {
            groups: Some(&[1, 1, 2, 2, 3, 3]),
            included: Included::Rows(&[0, 2, 3, 4, 5]),
            ..Default::default()
        };
        let x = column(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
        assert_eq!(
            select_samples(&x, 1, &options).unwrap_err().id,
            "patworks:modelSelection:PartialSelectionGroup"
        );
        let short = SelectionOptions {
            groups: Some(&[1, 1, 2]),
            ..Default::default()
        };
        assert_eq!(
            select_samples(&x, 1, &short).unwrap_err().id,
            "patworks:modelSelection:SelectionGroups"
        );
    }

    // SampleSelectionExpansionTest.duplexPartitionsCoverWithoutOverlap
    #[test]
    fn duplex_partitions_cover_without_overlap() {
        let s = duplex(&column(&LINE), 3);
        assert_eq!(s.indices, vec![0, 3, 5]);
        assert_eq!(s.test_indices, vec![1, 2, 4]);
        // Calibration: 0 and 20, then 8; test: 1 and 13, then 4.
        assert_eq!(s.selection_order, vec![0, 5, 3]);
    }

    #[test]
    fn duplex_turns_change_the_calibration_picks() {
        // Centred, with a power-of-two magnitude, so every distance is exact
        // and the ties below are real ties.
        let x = column(&[-8.0, -7.0, -3.0, 0.0, 3.0, 7.0, 8.0]);
        // Kennard-Stone: -8 and 8, then 0, then -3 and 3 tie at 3: -3.
        assert_eq!(ks(&x, 4).selection_order, vec![0, 6, 3, 2]);
        // DUPLEX: calibration -8 and 8, test -7 and 7; calibration takes 0,
        // then test takes -3 (tied with 3, first), so calibration ends with 3.
        let d = duplex(&x, 4);
        assert_eq!(d.selection_order, vec![0, 6, 3, 4]);
        assert_eq!(d.test_indices, vec![1, 2, 5]);
        // One test row wanted: the remaining row farthest from their mean
        // (0): -7 and 7 tie, -7 is first; calibration takes the rest.
        let d = duplex(&x, 6);
        assert_eq!(d.test_indices, vec![1]);
        assert_eq!(d.selection_order, vec![0, 6, 3, 2, 4, 5]);
        // One calibration row: the farthest from the centroid (-8, first).
        let d = duplex(&x, 1);
        assert_eq!(d.selection_order, vec![0]);
    }

    // SampleSelectionExpansionTest.rigidCoordinateChangesPreserveCoverage
    #[test]
    fn rigid_coordinate_changes_preserve_coverage() {
        let x = Mat::new(6, 2, vec![0., 0., 1., 2., 4., 1., 8., 0., 13., 3., 20., 0.]).unwrap();
        // X * [0 -1; 1 0] + [4 -8]
        let mut moved = Mat::zeros(6, 2);
        for i in 0..6 {
            moved.data[2 * i] = x.get(i, 1) + 4.0;
            moved.data[2 * i + 1] = -x.get(i, 0) - 8.0;
        }
        assert_eq!(ks(&moved, 4).indices, ks(&x, 4).indices);
        assert_eq!(duplex(&moved, 4).indices, duplex(&x, 4).indices);
    }

    // SampleSelectionExpansionTest.explicitScalingUsesCalibrationColumnStatistics
    #[test]
    fn explicit_scaling_uses_calibration_column_statistics() {
        let values = [0., 0., 1., 200., 4., 100., 8., 0., 13., 300., 20., 0.];
        let x = Mat::new(6, 2, values.to_vec()).unwrap();
        let options = SelectionOptions {
            scale: true,
            ..Default::default()
        };
        let actual = select_samples(&x, 4, &options).unwrap();
        let mean = x.column_means();
        let mut standardised = x.clone();
        for (j, m) in mean.iter().enumerate() {
            let column = x.column(j);
            let sd = (column.iter().map(|v| (v - m).powi(2)).sum::<f64>() / 5.0).sqrt();
            for i in 0..6 {
                standardised.data[2 * i + j] = (x.get(i, j) - m) / sd;
            }
        }
        assert_eq!(actual.indices, ks(&standardised, 4).indices);
        // ...and scaling matters here: unscaled, column 2 dominates.
        assert_ne!(actual.indices, ks(&x, 4).indices);
        assert!(actual.scale);
        assert_eq!(actual.center, mean);
        assert!((actual.column_scale[1] - 126.49110640673517).abs() < 1e-9);
        // A constant column keeps a divisor of 1.
        let flat = Mat::new(3, 2, vec![1., 5., 2., 5., 4., 5.]).unwrap();
        assert_eq!(
            select_samples(&flat, 2, &options).unwrap().column_scale[1],
            1.0
        );
    }

    // SampleSelectionExpansionTest.rejectsImpossibleAndDuplicateRequests
    #[test]
    fn rejects_impossible_and_duplicate_requests() {
        let x = column(&[1.0, 2.0, 3.0]);
        let err = select_samples(&x, 4, &SelectionOptions::default()).unwrap_err();
        assert_eq!(err.id, "patworks:modelSelection:SelectionCount");
        let duplicate = SelectionOptions {
            included: Included::Rows(&[0, 0, 1]),
            ..Default::default()
        };
        let err = select_samples(&x, 1, &duplicate).unwrap_err();
        assert_eq!(err.id, "patworks:modelSelection:SelectionRows");
        let outside = SelectionOptions {
            included: Included::Rows(&[3]),
            ..Default::default()
        };
        assert_eq!(
            select_samples(&x, 1, &outside).unwrap_err().id,
            "patworks:modelSelection:SelectionRows"
        );
        let short_mask = SelectionOptions {
            included: Included::Mask(&[true, false]),
            ..Default::default()
        };
        assert_eq!(
            select_samples(&x, 1, &short_mask).unwrap_err().id,
            "patworks:modelSelection:SelectionRows"
        );
        let few = SelectionOptions {
            included: Included::Rows(&[0, 2]),
            ..Default::default()
        };
        assert_eq!(
            select_samples(&x, 3, &few).unwrap_err().id,
            "patworks:modelSelection:SelectionCount"
        );
        let nan = column(&[1.0, f64::NAN]);
        assert_eq!(
            select_samples(&nan, 1, &SelectionOptions::default())
                .unwrap_err()
                .id,
            "MATLAB:validators:mustBeFinite"
        );
        assert_eq!(
            select_samples(&Mat::zeros(0, 3), 0, &SelectionOptions::default())
                .unwrap_err()
                .id,
            "MATLAB:validators:mustBeNonempty"
        );
        assert_eq!(
            SelectionMethod::parse("random").unwrap_err().id,
            "MATLAB:validators:mustBeMember"
        );
        let huge = column(&[f64::MAX, f64::MAX, -f64::MAX]);
        assert_eq!(
            select_samples(&huge, 2, &SelectionOptions::default())
                .unwrap_err()
                .id,
            "patworks:modelSelection:SelectionNumerics"
        );
    }

    #[test]
    fn an_empty_candidate_set_selects_nothing() {
        let x = column(&LINE);
        let mask = [false; 6];
        let options = SelectionOptions {
            included: Included::Mask(&mask),
            ..Default::default()
        };
        let s = select_samples(&x, 0, &options).unwrap();
        assert!(s.indices.is_empty() && s.test_indices.is_empty());
        assert_eq!(s.excluded_indices.len(), 6);
        assert_eq!(s.num_eligible_units, 0);
        assert_eq!(s.center, vec![0.0]);
        // An empty index list means every row, as in PATworks.
        let empty = SelectionOptions {
            included: Included::Rows(&[]),
            ..Default::default()
        };
        assert_eq!(select_samples(&x, 3, &empty).unwrap(), ks(&x, 3));
    }

    #[test]
    fn farthest_pair_ties_go_to_the_first_pair_in_row_order() {
        // Square corners: both diagonals are longest; (0, 2) comes first.
        let x = Mat::new(4, 2, vec![0., 0., 1., 0., 1., 1., 0., 1.]).unwrap();
        assert_eq!(ks(&x, 2).selection_order, vec![0, 2]);
        let x = Mat::new(4, 2, vec![1., 0., 0., 0., 0., 1., 1., 1.]).unwrap();
        assert_eq!(ks(&x, 2).selection_order, vec![0, 2]);
        assert_eq!(ks(&x, 3).selection_order, vec![0, 2, 1]);
    }

    #[test]
    fn kennard_stone_designs_are_nested() {
        let mut state = 7u32;
        let mut u = || {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            state as f64 / 4294967296.0
        };
        let x = Mat::new(40, 5, (0..200).map(|_| u()).collect()).unwrap();
        let all = ks(&x, 40).selection_order;
        for k in 2..40 {
            assert_eq!(ks(&x, k).selection_order, all[..k]);
        }
    }

    #[test]
    fn on_demand_distances_give_the_same_designs() {
        let mut state = 11u32;
        let mut u = || {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            state as f64 / 4294967296.0
        };
        // More than one tile of rows and chunk of columns.
        let x = Mat::new(70, 600, (0..42_000).map(|_| u()).collect()).unwrap();
        for method in [SelectionMethod::KennardStone, SelectionMethod::Duplex] {
            let options = SelectionOptions {
                method,
                ..Default::default()
            };
            for k in [1, 2, 3, 20, 68, 69, 70] {
                let stored = select_samples(&x, k, &options).unwrap();
                let on_demand = select_samples_with_storage(&x, k, &options, 0).unwrap();
                assert_eq!(stored.selection_order, on_demand.selection_order, "{k}");
                assert_eq!(on_demand.distance_storage_bytes, 0);
            }
        }
    }

    #[test]
    fn method_names_round_trip() {
        for m in [SelectionMethod::KennardStone, SelectionMethod::Duplex] {
            assert_eq!(SelectionMethod::parse(m.name()).unwrap(), m);
        }
    }
}
