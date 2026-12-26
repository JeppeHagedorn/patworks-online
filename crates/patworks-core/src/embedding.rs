//! What the maps of the samples share (`tsne`, `umap`), and
//! `patworks.metrics.trustworthiness`, which judges a map.
//!
//! Distances are taken from differences of coordinates. PATworks forms them
//! from a Gram product and repairs the small ones; the two agree to rounding.
//! Where samples are equally far apart, the one that comes first in the data
//! comes first in every order here, which is also MATLAB's rule for ties; in
//! PATworks the rounding of the Gram product may have separated them before.
//!
//! Long calculations go in portions: `step(work)` goes on for about `work`
//! multiplications and says whether the end is reached, so that the caller can
//! show how far it is, or stop.

use crate::augment::RandomState;
use crate::columns::column_sd;
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::regressors::linalg::standardize;
use crate::sort::order_by_f64_keys;

pub(crate) const SCALE_ID: &str = "patworks:decomposition:EmbeddingScale";
pub(crate) const MEMORY_ID: &str = "patworks:decomposition:EmbeddingMemoryLimit";

/// How far a long calculation is.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Progress {
    pub stage: &'static str,
    pub done: usize,
    pub total: usize,
}

/// ||a - b||^2.
#[inline]
pub fn squared_distance(a: &[f64], b: &[f64]) -> f64 {
    debug_assert_eq!(a.len(), b.len());
    // Four accumulators, as `matrix::dot`.
    let mut acc = [0.0f64; 4];
    let chunks = a.len() / 4;
    for k in 0..chunks {
        for (lane, total) in acc.iter_mut().enumerate() {
            let d = a[4 * k + lane] - b[4 * k + lane];
            *total += d * d;
        }
    }
    let mut total = (acc[0] + acc[1]) + (acc[2] + acc[3]);
    for i in 4 * chunks..a.len() {
        let d = a[i] - b[i];
        total += d * d;
    }
    total
}

/// `squared_distance`, refused where it is no finite number.
pub(crate) fn checked_distance(a: &[f64], b: &[f64]) -> Result<f64> {
    let d = squared_distance(a, b);
    if d.is_finite() {
        Ok(d)
    } else {
        Err(Error::new(
            SCALE_ID,
            "Squared distances between samples exceed the largest number there is; give the spectra in smaller units.",
        ))
    }
}

/// `embeddingNormalize`: centred, and with `standardize` divided by the
/// standard deviation of each column (1 for a constant one). Gives the rows,
/// the means and the scales.
pub(crate) fn normalize(x: &Mat, standardized: bool) -> Result<(Mat, Vec<f64>, Vec<f64>)> {
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra must be finite (no NaN or Inf).",
        ));
    }
    let mean = x.column_means();
    let scale = if standardized {
        column_sd(x, &mean).0
    } else {
        vec![1.0; x.cols]
    };
    if !mean.iter().chain(&scale).all(|v| v.is_finite()) {
        return Err(Error::new(
            SCALE_ID,
            "The mean or the spread of a column exceeds the largest number there is; give the spectra in smaller units.",
        ));
    }
    Ok((standardize(x, &mean, &scale), mean, scale))
}

/// `randn(stream, rows, cols)`: standard normal numbers, column by column.
pub(crate) fn random_layout(stream: &mut RandomState, rows: usize, cols: usize) -> Mat {
    let mut out = Mat::zeros(rows, cols);
    for j in 0..cols {
        for i in 0..rows {
            out.data[i * cols + j] = stream.standard_normal();
        }
    }
    out
}

/// Y - mean(Y, 1).
pub(crate) fn center(y: &mut Mat) {
    let mean = y.column_means();
    for row in y.data.chunks_exact_mut(y.cols) {
        for (v, m) in row.iter_mut().zip(&mean) {
            *v -= m;
        }
    }
}

/// The k nearest of a row: distances ascending, ties in the order they came.
#[derive(Clone, Debug)]
pub(crate) struct Nearest {
    k: usize,
    pub indices: Vec<usize>,
    pub squared: Vec<f64>,
}

impl Nearest {
    pub fn new(k: usize) -> Self {
        Self {
            k,
            indices: Vec::with_capacity(k),
            squared: Vec::with_capacity(k),
        }
    }

    pub fn offer(&mut self, index: usize, squared: f64) {
        if self.squared.len() == self.k {
            if self.squared.last().map_or(true, |last| squared >= *last) {
                return;
            }
            self.indices.pop();
            self.squared.pop();
        }
        let mut at = self.squared.len();
        while at > 0 && self.squared[at - 1] > squared {
            at -= 1;
        }
        self.indices.insert(at, index);
        self.squared.insert(at, squared);
    }
}

/// `patworks.metrics.trustworthiness` (Venna and Kaski 2001, 2006): how well
/// the neighbours in a map are the neighbours in the data, and the reverse.
///
/// Row by row: the ranks of the others by their distance in the data and in the
/// map. For a neighbourhood of k, the k nearest in the map cost what their rank
/// in the data exceeds k (trustworthiness), and the k nearest in the data what
/// their rank in the map exceeds it (continuity).
#[derive(Clone, Debug)]
pub struct Trustworthiness {
    x: Mat,
    map: Mat,
    neighbors: Vec<usize>,
    next: usize,
    /// Sums over the rows so far, of whole numbers.
    false_ranks: Vec<f64>,
    torn_ranks: Vec<f64>,
}

impl Trustworthiness {
    /// `fitted`: the mean and the scale of the map's own model, with which it
    /// saw `x`.
    pub fn new(
        mut x: Mat,
        map: Mat,
        neighbors: &[usize],
        fitted: Option<(&[f64], &[f64])>,
    ) -> Result<Self> {
        if let Some((mean, scale)) = fitted {
            if x.cols != mean.len() {
                return Err(Error::new(
                    "patworks:metrics:TrustworthinessWidth",
                    format!(
                        "The data have {} variables; the map was fitted on {}.",
                        x.cols,
                        mean.len()
                    ),
                ));
            }
            x = standardize(&x, mean, scale);
        }
        let n = x.rows;
        if map.rows != n {
            return Err(Error::new(
                "patworks:metrics:TrustworthinessRows",
                format!(
                    "The data have {n} rows and the map {}; they must describe the same samples.",
                    map.rows
                ),
            ));
        }
        if let Some(k) = neighbors.iter().find(|k| **k < 1 || 2 * **k >= n) {
            return Err(Error::new(
                "patworks:metrics:TrustworthinessNeighbors",
                format!("NumNeighbors must be at least 1 and smaller than half the number of samples ({n}); got {k}."),
            ));
        }
        Ok(Self {
            x,
            map,
            neighbors: neighbors.to_vec(),
            next: 0,
            false_ranks: vec![0.0; neighbors.len()],
            torn_ranks: vec![0.0; neighbors.len()],
        })
    }

    /// The others of row i from nearest to farthest, and the place (from 1) of
    /// each in that list.
    fn ranks(z: &Mat, i: usize) -> Result<(Vec<usize>, Vec<usize>)> {
        let own = z.row(i);
        let mut distance = Vec::with_capacity(z.rows);
        for j in 0..z.rows {
            distance.push(checked_distance(own, z.row(j))?);
        }
        distance[i] = f64::INFINITY;
        let order = order_by_f64_keys(&distance);
        let mut rank = vec![0; z.rows];
        for (place, j) in order.iter().enumerate() {
            rank[*j] = place + 1;
        }
        Ok((order, rank))
    }

    pub fn step(&mut self, work: f64) -> Result<bool> {
        let n = self.x.rows;
        let each = (n * (self.x.cols + self.map.cols + 40)) as f64;
        let mut spent = 0.0;
        while self.next < n && spent < work {
            let (near, rank) = Self::ranks(&self.x, self.next)?;
            let (near_map, rank_map) = Self::ranks(&self.map, self.next)?;
            for (m, k) in self.neighbors.iter().enumerate() {
                let beyond = |order: &[usize], rank: &[usize]| {
                    let over = order[..*k].iter().map(|j| rank[*j].saturating_sub(*k));
                    over.sum::<usize>() as f64
                };
                self.false_ranks[m] += beyond(&near_map, &rank);
                self.torn_ranks[m] += beyond(&near, &rank_map);
            }
            self.next += 1;
            spent += each;
        }
        Ok(self.next == n)
    }

    pub fn progress(&self) -> Progress {
        Progress {
            stage: "ranks",
            done: self.next,
            total: self.x.rows,
        }
    }

    fn scores(&self, sums: &[f64]) -> Vec<f64> {
        let n = self.x.rows as f64;
        let of = |(k, sum): (&usize, &f64)| {
            let k = *k as f64;
            1.0 - 2.0 / (n * k * (2.0 * n - 3.0 * k - 1.0)) * sum
        };
        self.neighbors.iter().zip(sums).map(of).collect()
    }

    /// One value per number of neighbours, once `step` has said that it is done.
    pub fn trustworthiness(&self) -> Vec<f64> {
        self.scores(&self.false_ranks)
    }

    pub fn continuity(&self) -> Vec<f64> {
        self.scores(&self.torn_ranks)
    }
}

/// `Trustworthiness` in one go: trustworthiness and continuity.
pub fn trustworthiness(x: &Mat, map: &Mat, neighbors: &[usize]) -> Result<(Vec<f64>, Vec<f64>)> {
    let mut run = Trustworthiness::new(x.clone(), map.clone(), neighbors, None)?;
    run.step(f64::INFINITY)?;
    Ok((run.trustworthiness(), run.continuity()))
}
