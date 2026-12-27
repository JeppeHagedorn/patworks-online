//! `patworks.decomposition.UMAP`: uniform manifold approximation and
//! projection (McInnes, Healy and Melville 2018).
//!
//! 1. The k nearest neighbours of each sample, by all distances.
//! 2. A weight for each: exp(-(d - rho) / sigma), rho the distance of the
//!    nearest and sigma such that the weights of a sample add up to log2(k);
//!    a pair gets w1 + w2 - w1 w2 of its two weights.
//! 3. The curve 1 / (1 + a r^(2b)) of the map that comes closest to a flat top
//!    of `min_dist` and an exponential fall (MATLAB's `fminsearch`).
//! 4. A start: the eigenvectors of the graph's normalized Laplacian that
//!    follow the first, or random numbers.
//! 5. Stochastic gradient descent over the pairs: a pair pulls as often as its
//!    weight says, and pushes its sample away from random others.
//!
//! New rows are placed on the finished map, each by itself, from a random
//! stream made of its own numbers: a row's place does not depend on the rows
//! beside it.
//!
//! The random numbers are those of MATLAB's `mt19937ar`; its normal numbers
//! are not (`augment::RandomState`), so a seed gives another map than
//! PATworks'. The eigenvectors come from another method than MATLAB's `eigs`:
//! where eigenvalues are equal (a graph in separate parts) any mixture of them
//! is as good, and the two take others.

use crate::augment::RandomState;
use crate::embedding::{
    center, checked_distance, normalize, random_layout, Nearest, Progress, MEMORY_ID, SCALE_ID,
};
use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::regressors::linalg::standardize;
use crate::svd::svd_partial;

#[derive(Clone, Debug)]
pub struct UmapOptions {
    pub num_components: usize,
    pub num_neighbors: usize,
    pub min_dist: f64,
    pub spread: f64,
    pub local_connectivity: f64,
    /// Epochs of the training map.
    pub max_iterations: usize,
    /// Epochs to place a new row.
    pub transform_epochs: usize,
    pub learning_rate: f64,
    pub negative_sample_rate: usize,
    pub repulsion_strength: f64,
    /// Start from random numbers, not from the graph's eigenvectors.
    pub random_start: bool,
    pub standardize: bool,
    pub seed: u32,
    pub max_memory_mb: f64,
}

impl Default for UmapOptions {
    fn default() -> Self {
        Self {
            num_components: 2,
            num_neighbors: 15,
            min_dist: 0.1,
            spread: 1.0,
            local_connectivity: 1.0,
            max_iterations: 300,
            transform_epochs: 100,
            learning_rate: 1.0,
            negative_sample_rate: 5,
            repulsion_strength: 1.0,
            random_start: false,
            standardize: false,
            seed: 0,
            max_memory_mb: 512.0,
        }
    }
}

const MIB: f64 = 1048576.0;

fn too_large(what: &str, limit: f64) -> Error {
    Error::new(
        MEMORY_ID,
        format!("{what} exceed MaxMemoryMB = {limit}, by PATworks' count; take fewer samples or variables, or raise it."),
    )
}

// ------------------------------------------------------------------ graph

/// `umapMembership`: weights of the neighbours at these distances (ascending),
/// the distance of the nearest (by `local_connectivity`), the width, and
/// whether the weights add up to log2(k) within 1e-4.
pub fn membership(distances: &[f64], local_connectivity: f64) -> (Vec<f64>, f64, f64, bool) {
    let k = distances.len();
    let target = (k as f64).log2();
    let first = distances.iter().take_while(|d| !(**d > 0.0)).count();
    let positive = &distances[first..];
    let mut rho = 0.0;
    if !positive.is_empty() && local_connectivity > 0.0 {
        let location = local_connectivity.min(positive.len() as f64);
        let index = location.floor() as usize;
        let fraction = location - index as f64;
        if index > 0 {
            rho = positive[index - 1];
        }
        if fraction > 0.0 {
            rho += fraction * (positive[index] - rho);
        }
    }
    let shifted: Vec<f64> = distances.iter().map(|d| (d - rho).max(0.0)).collect();
    let total = |width: f64| shifted.iter().map(|s| (-s / width).exp()).sum::<f64>();
    let (mut width, mut lower, mut upper) = (1.0, 0.0, f64::INFINITY);
    for _ in 0..64 {
        let delta = total(width) - target;
        if delta.abs() < 1e-6 {
            break;
        }
        if delta > 0.0 {
            upper = width;
            width = (width + lower) / 2.0;
        } else {
            lower = width;
            width = if upper == f64::INFINITY {
                2.0 * width
            } else {
                (width + upper) / 2.0
            };
        }
    }
    let mean = distances.iter().sum::<f64>() / k as f64;
    let sigma = width.max(1e-3 * mean).max(f64::MIN_POSITIVE);
    let weights: Vec<f64> = shifted.iter().map(|s| (-s / sigma).exp()).collect();
    let matched = (weights.iter().sum::<f64>() - target).abs() < 1e-4;
    (weights, rho, sigma, matched)
}

/// A symmetric matrix without diagonal by its nonzero entries, row after row:
/// `start[i]..start[i + 1]` are those of row i.
#[derive(Clone, Debug, Default)]
pub struct Graph {
    pub start: Vec<usize>,
    pub column: Vec<usize>,
    pub weight: Vec<f64>,
}

impl Graph {
    /// D + D' - D .* D' of the weights of each sample's k neighbours.
    fn union(indices: &[usize], weights: &[f64], n: usize) -> Self {
        let k = indices.len() / n;
        // Entries of D and of D', by row; a weight that underflowed is none.
        let mut rows: Vec<Vec<(usize, f64)>> = vec![Vec::new(); n];
        for (at, (j, w)) in indices.iter().zip(weights).enumerate() {
            if *w != 0.0 {
                rows[at / k].push((*j, *w));
                rows[*j].push((at / k, *w));
            }
        }
        let mut graph = Graph {
            start: vec![0],
            ..Graph::default()
        };
        for row in &rows {
            let keys: Vec<f64> = row.iter().map(|(j, _)| *j as f64).collect();
            let mut last = usize::MAX;
            for at in crate::sort::order_by_f64_keys(&keys) {
                let (j, w) = row[at];
                if j == last {
                    let own = graph.weight.last_mut().expect("an entry before it");
                    *own = *own + w - *own * w;
                } else {
                    graph.column.push(j);
                    graph.weight.push(w);
                    last = j;
                }
            }
            graph.start.push(graph.column.len());
        }
        graph
    }

    /// The row of every entry.
    pub fn rows(&self) -> Vec<usize> {
        let mut out = Vec::with_capacity(self.column.len());
        for (i, ends) in self.start.windows(2).enumerate() {
            out.resize(out.len() + ends[1] - ends[0], i);
        }
        out
    }
}

// ------------------------------------------------------------------ curve

/// MATLAB's `fminsearch` (Nelder and Mead's simplex as in Lagarias et al. 1998)
/// of a function of two variables.
fn fminsearch(
    f: &dyn Fn([f64; 2]) -> f64,
    start: [f64; 2],
    tol_x: f64,
    tol_f: f64,
    max_iterations: usize,
    max_evaluations: usize,
) -> [f64; 2] {
    let mut simplex = vec![(f(start), start)];
    for j in 0..2 {
        let mut x = start;
        x[j] = if x[j] != 0.0 { 1.05 * x[j] } else { 0.00025 };
        simplex.push((f(x), x));
    }
    // Insertion keeps the order of equal values.
    let settle = |simplex: &mut Vec<(f64, [f64; 2])>| {
        for i in 1..3 {
            let mut at = i;
            while at > 0 && simplex[at].0 < simplex[at - 1].0 {
                simplex.swap(at, at - 1);
                at -= 1;
            }
        }
    };
    settle(&mut simplex);
    let spacing = crate::linear::spacing;
    let mut evaluations = 3;
    for _ in 1..max_iterations {
        if evaluations >= max_evaluations {
            break;
        }
        let (best, lowest) = (simplex[0].0, simplex[0].1);
        let apart_f = (1..3).fold(0.0, |m: f64, i| m.max((simplex[i].0 - best).abs()));
        let apart_x = (1..3)
            .flat_map(|i| (0..2).map(move |j| (i, j)))
            .fold(0.0, |m: f64, (i, j)| {
                m.max((simplex[i].1[j] - lowest[j]).abs())
            });
        if apart_f <= tol_f.max(10.0 * spacing(best))
            && apart_x <= tol_x.max(10.0 * spacing(lowest[0].max(lowest[1])))
        {
            break;
        }
        let worst = simplex[2];
        let middle = [0, 1].map(|j| (simplex[0].1[j] + simplex[1].1[j]) / 2.0);
        // The point at `t` times the way from the middle away from the worst.
        let mut at = |t: f64| {
            evaluations += 1;
            let x = [0, 1].map(|j| (1.0 + t) * middle[j] - t * worst.1[j]);
            (f(x), x)
        };
        let reflected = at(1.0);
        let taken = if reflected.0 < best {
            let expanded = at(2.0);
            Some(if expanded.0 < reflected.0 {
                expanded
            } else {
                reflected
            })
        } else if reflected.0 < simplex[1].0 {
            Some(reflected)
        } else if reflected.0 < worst.0 {
            Some(at(0.5)).filter(|p| p.0 <= reflected.0)
        } else {
            Some(at(-0.5)).filter(|p| p.0 < worst.0)
        };
        match taken {
            Some(point) => simplex[2] = point,
            None => {
                for vertex in &mut simplex[1..] {
                    let x = [0, 1].map(|j| lowest[j] + 0.5 * (vertex.1[j] - lowest[j]));
                    *vertex = (f(x), x);
                    evaluations += 1;
                }
            }
        }
        settle(&mut simplex);
    }
    simplex[0].1
}

/// `umapCurve`: a and b of 1 / (1 + a r^(2b)), the least-squares fit over
/// 0 to 3 `spread` of 1 up to `min_dist` and exp(-(r - min_dist) / spread)
/// beyond it.
pub fn curve(min_dist: f64, spread: f64) -> Result<(f64, f64)> {
    let flat = min_dist / spread;
    let x: Vec<f64> = (0..300).map(|i| i as f64 * 3.0 / 299.0).collect();
    let loss = |z: [f64; 2]| {
        let (a, power) = (z[0].exp(), 2.0 * z[1].exp());
        let sum: f64 = x
            .iter()
            .map(|x| {
                let target = if *x >= flat { (-(x - flat)).exp() } else { 1.0 };
                let off = 1.0 / (1.0 + a * x.powf(power)) - target;
                off * off
            })
            .sum();
        if sum.is_finite() {
            sum
        } else {
            f64::MAX
        }
    };
    let z = fminsearch(&loss, [0.0, 0.0], 1e-8, 1e-10, 300, 600);
    let b = z[1].exp();
    let a = (z[0] - 2.0 * b * spread.ln()).exp();
    if a.is_finite() && a > 0.0 && b.is_finite() && b > 0.0 {
        Ok((a, b))
    } else {
        Err(Error::new(
            SCALE_ID,
            format!("Spread = {spread} gives a curve of the map that numbers cannot hold; take one nearer to 1."),
        ))
    }
}

// ------------------------------------------------------------------ start

/// The start of the map from the graph: 10 times the eigenvectors 2 to d + 1 of
/// its normalized Laplacian (the largest entry of all being 1), and a little
/// noise.
fn spectral_start(graph: &Graph, d: usize, stream: &mut RandomState) -> Mat {
    let n = graph.start.len() - 1;
    let root: Vec<f64> = graph
        .start
        .windows(2)
        .map(|ends| {
            let degree: f64 = graph.weight[ends[0]..ends[1]].iter().sum();
            1.0 / degree.max(f64::EPSILON).sqrt()
        })
        .collect();
    // I + S W S = 2 I - L: its largest eigenvalues, none negative, are the
    // smallest of the Laplacian L.
    let apply = |v: &[f64]| -> Vec<f64> {
        let scaled: Vec<f64> = v.iter().zip(&root).map(|(v, s)| v * s).collect();
        (0..n)
            .map(|i| {
                let own = graph.start[i]..graph.start[i + 1];
                let entries = graph.column[own.clone()].iter().zip(&graph.weight[own]);
                v[i] + root[i] * entries.map(|(j, w)| w * scaled[*j]).sum::<f64>()
            })
            .collect()
    };
    let count = d + 1;
    let vectors = if n <= 50.max(3 * count) {
        let columns: Vec<Vec<f64>> = (0..n)
            .map(|j| {
                let mut unit = vec![0.0; n];
                unit[j] = 1.0;
                apply(&unit)
            })
            .collect();
        let v = svd_partial(&Mat::from_columns(n, &columns), count).v;
        (0..count).map(|a| v.column(a)).collect()
    } else {
        leading_vectors(n, count, &apply, stream)
    };
    let mut out = Mat::zeros(n, d);
    for (a, vector) in vectors[1..count].iter().enumerate() {
        let largest = vector
            .iter()
            .fold(0.0f64, |m, v| if v.abs() > m.abs() { *v } else { m });
        let s = if largest < 0.0 { -1.0 } else { 1.0 };
        for (i, v) in vector.iter().enumerate() {
            out.data[i * d + a] = s * v;
        }
    }
    let largest = out.data.iter().fold(f64::EPSILON, |m, v| m.max(v.abs()));
    let noise = random_layout(stream, n, d);
    for (v, e) in out.data.iter_mut().zip(&noise.data) {
        *v = 10.0 * *v / largest + 1e-4 * e;
    }
    out
}

/// Eigenvectors of the `count` largest eigenvalues of the symmetric n x n
/// matrix with `apply(v)` = A v, none of whose eigenvalues is negative: a block
/// Krylov space of random vectors, restarted from its best Ritz vectors. As many
/// vectors as are wanted go together, so that an eigenvalue may occur that often.
/// Residuals of 1e-7, as PATworks asks of `eigs`; after `RESTARTS` what there is
/// (it is a start, and gets noise of 1e-5 of its size).
fn leading_vectors(
    n: usize,
    count: usize,
    apply: &dyn Fn(&[f64]) -> Vec<f64>,
    stream: &mut RandomState,
) -> Vec<Vec<f64>> {
    const RESTARTS: usize = 200;
    let limit = n.min((8 * count).max(48));
    let random = random_layout(stream, n, count);
    let mut block: Vec<Vec<f64>> = (0..count).map(|a| random.column(a)).collect();
    let mut basis: Vec<Vec<f64>> = Vec::with_capacity(limit);
    let mut image: Vec<Vec<f64>> = Vec::with_capacity(limit);
    for _ in 0..RESTARTS {
        while basis.len() < limit {
            let before = basis.len();
            for mut v in std::mem::take(&mut block) {
                if basis.len() < limit && orthonormal(&mut v, &basis) {
                    image.push(apply(&v));
                    basis.push(v);
                }
            }
            if basis.len() == before {
                break;
            }
            block = image[before..].to_vec();
        }
        let m = basis.len();
        let mut inner = Mat::zeros(m, m);
        for i in 0..m {
            for j in 0..=i {
                let value = dot(&basis[i], &image[j]);
                inner.data[i * m + j] = value;
                inner.data[j * m + i] = value;
            }
        }
        let ritz = svd_partial(&inner, m);
        let keep = m.min((limit / 2).max(count));
        let mix = |vectors: &[Vec<f64>]| -> Vec<Vec<f64>> {
            (0..keep)
                .map(|a| {
                    let mut out = vec![0.0; n];
                    for (i, v) in vectors.iter().enumerate() {
                        let share = ritz.v.get(i, a);
                        out.iter_mut().zip(v).for_each(|(o, x)| *o += share * x);
                    }
                    out
                })
                .collect()
        };
        basis = mix(&basis);
        image = mix(&image);
        let mut worst = 0.0f64;
        for a in 0..count {
            let pairs = image[a].iter().zip(&basis[a]);
            let residual: Vec<f64> = pairs.map(|(y, x)| y - ritz.s[a] * x).collect();
            worst = worst.max(dot(&residual, &residual).sqrt());
            block.push(residual);
        }
        if worst <= 1e-7 || m == n {
            break;
        }
    }
    basis.truncate(count);
    basis
}

/// Take from `v` its part in the span of the orthonormal `basis` and give it
/// length 1; false when nothing is left.
fn orthonormal(v: &mut [f64], basis: &[Vec<f64>]) -> bool {
    let before = dot(v, v).sqrt();
    for _ in 0..2 {
        for q in basis {
            let share = dot(q, v);
            v.iter_mut().zip(q).for_each(|(x, q)| *x -= share * q);
        }
    }
    let left = dot(v, v).sqrt();
    if !(left > 1e-10 * before) {
        return false;
    }
    v.iter_mut().for_each(|x| *x /= left);
    true
}

// ------------------------------------------------------------------ layout

/// The forces of the map.
#[derive(Clone, Copy, Debug)]
struct Forces {
    a: f64,
    b: f64,
    repulsion: f64,
}

/// `umapOptimize`: descent over the pairs of a graph, epoch by epoch.
#[derive(Clone, Debug)]
struct Layout {
    head: Vec<usize>,
    tail: Vec<usize>,
    /// Epochs between two pulls of a pair, and between two of its pushes.
    intervals: Vec<f64>,
    negative_intervals: Vec<f64>,
    next_positive: Vec<f64>,
    next_negative: Vec<f64>,
    epochs: usize,
    done: usize,
    rate: f64,
    forces: Forces,
    positive_updates: f64,
    negative_updates: f64,
}

impl Layout {
    /// Pairs `head[e]`, `tail[e]` of `weight[e]`; those that would not have a
    /// turn in `epochs` are left out.
    fn new(
        head: &[usize],
        tail: &[usize],
        weight: &[f64],
        epochs: usize,
        rate: f64,
        negative_rate: usize,
        forces: Forces,
    ) -> Self {
        let largest = weight.iter().fold(0.0f64, |m, w| m.max(*w));
        let least = largest / epochs.max(1) as f64;
        let kept: Vec<usize> = (0..weight.len()).filter(|e| weight[*e] >= least).collect();
        let intervals: Vec<f64> = kept.iter().map(|e| largest / weight[*e]).collect();
        let negative: Vec<f64> = intervals.iter().map(|v| v / negative_rate as f64).collect();
        Self {
            head: kept.iter().map(|e| head[*e]).collect(),
            tail: kept.iter().map(|e| tail[*e]).collect(),
            next_positive: intervals.clone(),
            intervals,
            next_negative: negative.clone(),
            negative_intervals: negative,
            epochs,
            done: 0,
            rate,
            forces,
            positive_updates: 0.0,
            negative_updates: 0.0,
        }
    }

    /// One epoch. `y`: rows x d; the others of a pair are rows of `reference`,
    /// which stay where they are, or without it rows of `y`, which move too.
    fn epoch(
        &mut self,
        y: &mut [f64],
        reference: Option<&[f64]>,
        d: usize,
        stream: &mut RandomState,
    ) {
        match d {
            2 => self.epoch_in::<2>(y, reference, d, stream),
            _ => self.epoch_in::<0>(y, reference, d, stream),
        }
    }

    /// `D`: the dimension of the map where it is known in advance (faster), or 0.
    fn epoch_in<const D: usize>(
        &mut self,
        y: &mut [f64],
        reference: Option<&[f64]>,
        d: usize,
        stream: &mut RandomState,
    ) {
        let d = if D > 0 { D } else { d };
        let Forces { a, b, repulsion } = self.forces;
        self.done += 1;
        let epoch = self.done as f64;
        let alpha = self.rate * (1.0 - (epoch - 1.0) / self.epochs as f64);
        let others = reference.map_or(y.len(), <[f64]>::len) / d;
        let mut delta = vec![0.0; d];
        for e in 0..self.head.len() {
            if self.next_positive[e] > epoch {
                continue;
            }
            let (first, second) = (d * self.head[e], d * self.tail[e]);
            let mut squared = 0.0;
            {
                let from = reference.unwrap_or(&*y);
                for c in 0..d {
                    delta[c] = y[first + c] - from[second + c];
                    squared += delta[c] * delta[c];
                }
            }
            if squared > 0.0 {
                let power = squared.powf(b);
                let pull = -2.0 * a * b * (power / squared) / (1.0 + a * power);
                for c in 0..d {
                    let step = (pull * delta[c]).clamp(-4.0, 4.0) * alpha;
                    y[first + c] += step;
                    if reference.is_none() {
                        y[second + c] -= step;
                    }
                }
            }
            self.next_positive[e] += self.intervals[e];
            self.positive_updates += 1.0;

            let interval = self.negative_intervals[e];
            let count = ((epoch - self.next_negative[e]) / interval)
                .floor()
                .max(0.0);
            for _ in 0..count as usize {
                // randi(stream, others)
                let drawn = ((stream.rand() * others as f64).ceil() as usize).clamp(1, others);
                let sampled = d * (drawn - 1);
                if reference.is_none() && sampled == first {
                    continue;
                }
                let mut squared = 0.0;
                {
                    let from = reference.unwrap_or(&*y);
                    for c in 0..d {
                        delta[c] = y[first + c] - from[sampled + c];
                        squared += delta[c] * delta[c];
                    }
                }
                if squared > 0.0 {
                    let push =
                        2.0 * repulsion * b / ((0.001 + squared) * (1.0 + a * squared.powf(b)));
                    for c in 0..d {
                        y[first + c] += (push * delta[c]).clamp(-4.0, 4.0) * alpha;
                    }
                }
                self.negative_updates += 1.0;
            }
            self.next_negative[e] += count * interval;
        }
    }
}

/// The descent alone, on given pairs (`head`, `tail`, `weight`), for the tests:
/// `y` is moved, and with it the others of the pairs unless they are rows of
/// `reference`.
#[doc(hidden)]
#[allow(clippy::too_many_arguments)]
pub fn descend(
    y: &mut Mat,
    reference: Option<&Mat>,
    (head, tail, weight): (&[usize], &[usize], &[f64]),
    (a, b): (f64, f64),
    epochs: usize,
    rate: f64,
    negative_rate: usize,
    stream: &mut RandomState,
) {
    let forces = Forces {
        a,
        b,
        repulsion: 1.0,
    };
    let mut layout = Layout::new(head, tail, weight, epochs, rate, negative_rate, forces);
    let d = y.cols;
    for _ in 0..epochs {
        layout.epoch(&mut y.data, reference.map(|m| &m.data[..]), d, stream);
    }
}

// ------------------------------------------------------------------ model

#[derive(Clone, Copy, Debug, PartialEq)]
enum Stage {
    Neighbors,
    Layout,
    Done,
}

/// A UMAP on its way (`step`), and the fitted one once it is done.
#[derive(Clone)]
pub struct Umap {
    options: UmapOptions,
    stage: Stage,
    training: Mat,
    /// The centred (scaled) training rows.
    rows: Mat,
    pub mean: Vec<f64>,
    pub scale: Vec<f64>,
    done: usize,
    nearest: Vec<Nearest>,
    /// n x k, row-major: of each sample from nearest to farthest.
    pub neighbor_indices: Vec<usize>,
    pub neighbor_distances: Vec<f64>,
    pub graph: Graph,
    pub rho: Vec<f64>,
    pub sigma: Vec<f64>,
    pub membership_converged: Vec<bool>,
    pub curve_a: f64,
    pub curve_b: f64,
    layout: Option<Layout>,
    stream: RandomState,
    /// n x d.
    pub embedding: Mat,
}

impl Umap {
    pub fn new(x: &Mat, options: &UmapOptions) -> Result<Self> {
        let o = options.clone();
        let (n, p, k, d) = (x.rows, x.cols, o.num_neighbors, o.num_components);
        if o.min_dist > o.spread {
            return Err(Error::new(
                "patworks:decomposition:InvalidMinDist",
                format!(
                    "MinDist must not exceed Spread; got {} and {}.",
                    o.min_dist, o.spread
                ),
            ));
        }
        if n < 4 || k < 2 || k >= n || d < 1 || d + 1 >= n {
            return Err(Error::new(
                "patworks:decomposition:TooFewSamples",
                format!("UMAP needs at least four samples, NumNeighbors from 2 to one less than their number and NumComponents of at most two less; got {n} samples, NumNeighbors {k} and NumComponents {d}."),
            ));
        }
        if o.local_connectivity > k as f64 {
            return Err(Error::new(
                "patworks:decomposition:LocalConnectivity",
                format!(
                    "LocalConnectivity must not exceed NumNeighbors; got {} and {k}.",
                    o.local_connectivity
                ),
            ));
        }
        let (rows_, columns, near, coordinates) = (n as f64, p as f64, k as f64, d as f64);
        let persistent = 8.0
            * (40.0 * rows_ * near + 4.0 * rows_ * columns + 10.0 * rows_ * coordinates + 4096.0);
        let left = o.max_memory_mb - persistent / MIB;
        if left <= 0.0 || left * MIB < 64.0 * rows_ {
            return Err(too_large(
                "The spectra and the graph of their neighbours",
                o.max_memory_mb,
            ));
        }
        let (rows, mean, scale) = normalize(x, o.standardize)?;
        Ok(Self {
            stream: RandomState::new(o.seed),
            stage: Stage::Neighbors,
            training: x.clone(),
            rows,
            mean,
            scale,
            done: 0,
            nearest: vec![Nearest::new(k); n],
            neighbor_indices: Vec::new(),
            neighbor_distances: Vec::new(),
            graph: Graph::default(),
            rho: Vec::new(),
            sigma: Vec::new(),
            membership_converged: Vec::new(),
            curve_a: f64::NAN,
            curve_b: f64::NAN,
            layout: None,
            embedding: Mat::zeros(0, d),
            options: o,
        })
    }

    /// The whole of it at once.
    pub fn fit(x: &Mat, options: &UmapOptions) -> Result<Self> {
        let mut run = Self::new(x, options)?;
        while !run.step(f64::INFINITY)? {}
        Ok(run)
    }

    pub fn progress(&self) -> Progress {
        match &self.layout {
            None => Progress {
                stage: "neighbours",
                done: self.done,
                total: self.rows.rows,
            },
            Some(layout) => Progress {
                stage: "map",
                done: layout.done,
                total: layout.epochs,
            },
        }
    }

    /// Pulls and pushes of the pairs so far, and the pairs (both ways) that had
    /// a turn.
    pub fn updates(&self) -> (f64, f64, usize) {
        self.layout.as_ref().map_or((0.0, 0.0, 0), |l| {
            (l.positive_updates, l.negative_updates, l.head.len())
        })
    }

    fn forces(&self) -> Forces {
        Forces {
            a: self.curve_a,
            b: self.curve_b,
            repulsion: self.options.repulsion_strength,
        }
    }

    /// Go on for about `work` multiplications, or to the end of a stage; true
    /// when the map is ready.
    pub fn step(&mut self, work: f64) -> Result<bool> {
        let n = self.rows.rows;
        let mut spent = 0.0;
        match self.stage {
            Stage::Neighbors => {
                while self.done < n && spent < work {
                    let i = self.done;
                    // Every sample is offered the others in the order of the data.
                    for j in i + 1..n {
                        let squared = checked_distance(self.rows.row(i), self.rows.row(j))?;
                        self.nearest[i].offer(j, squared);
                        self.nearest[j].offer(i, squared);
                    }
                    spent += ((n - i) * self.rows.cols) as f64;
                    self.done += 1;
                }
                if self.done == n {
                    self.start()?;
                    self.stage = Stage::Layout;
                }
            }
            Stage::Layout => {
                let layout = self.layout.as_mut().expect("made by start()");
                let d = self.embedding.cols;
                while layout.done < layout.epochs && spent < work {
                    let before = layout.positive_updates + layout.negative_updates;
                    layout.epoch(&mut self.embedding.data, None, d, &mut self.stream);
                    let updates = layout.positive_updates + layout.negative_updates - before;
                    // (a power, and a random number, beside a few products)
                    spent += 60.0 * updates + layout.head.len() as f64;
                }
                if layout.done == layout.epochs {
                    center(&mut self.embedding);
                    if !self.embedding.is_finite() {
                        return Err(Error::new(
                            "patworks:decomposition:EmbeddingDiverged",
                            format!(
                                "The map grew beyond every number; reduce LearningRate (it is {}).",
                                self.options.learning_rate
                            ),
                        ));
                    }
                    self.stage = Stage::Done;
                }
            }
            Stage::Done => {}
        }
        Ok(self.stage == Stage::Done)
    }

    /// The graph, the curve and the start of the map.
    fn start(&mut self) -> Result<()> {
        let o = self.options.clone();
        let n = self.rows.rows;
        let mut weights = Vec::with_capacity(n * o.num_neighbors);
        for near in std::mem::take(&mut self.nearest) {
            let distances: Vec<f64> = near.squared.iter().map(|v| v.sqrt()).collect();
            let (own, rho, sigma, matched) = membership(&distances, o.local_connectivity);
            weights.extend(own);
            self.rho.push(rho);
            self.sigma.push(sigma);
            self.membership_converged.push(matched);
            self.neighbor_indices.extend(near.indices);
            self.neighbor_distances.extend(distances);
        }
        self.graph = Graph::union(&self.neighbor_indices, &weights, n);
        (self.curve_a, self.curve_b) = curve(o.min_dist, o.spread)?;
        self.embedding = if o.random_start {
            let mut y = random_layout(&mut self.stream, n, o.num_components);
            y.data.iter_mut().for_each(|v| *v *= 10.0);
            y
        } else {
            spectral_start(&self.graph, o.num_components, &mut self.stream)
        };
        // The pairs column by column, as MATLAB's find() lists them.
        self.layout = Some(Layout::new(
            &self.graph.column,
            &self.graph.rows(),
            &self.graph.weight,
            o.max_iterations,
            o.learning_rate,
            o.negative_sample_rate,
            self.forces(),
        ));
        Ok(())
    }

    /// Places of rows on the finished map; those of the training matrix as a
    /// whole are the map.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        let o = &self.options;
        let (k, d) = (o.num_neighbors, o.num_components);
        if x.cols != self.mean.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.mean.len(),
                    x.cols
                ),
            ));
        }
        if x.rows == self.training.rows && x.data == self.training.data {
            return Ok(self.embedding.clone());
        }
        let needed = 8.0
            * (4.0 * x.data.len() as f64
                + 2.0 * self.training.data.len() as f64
                + 8.0 * (x.rows * k) as f64);
        let left = o.max_memory_mb * MIB - needed;
        if left <= 0.0 || left < 64.0 * self.training.rows as f64 || left < 32768.0 {
            return Err(too_large(
                "The new rows and their neighbours",
                o.max_memory_mb,
            ));
        }
        let mut out = Mat::zeros(x.rows, d);
        for (raw, place) in x
            .data
            .chunks_exact(x.cols)
            .zip(out.data.chunks_exact_mut(d))
        {
            self.place(raw, place)?;
            if !place.iter().all(|v| v.is_finite()) {
                return Err(Error::new(
                    "patworks:decomposition:EmbeddingDiverged",
                    "A new row has no place on the map: it is too far from every training row, or LearningRate is too large.",
                ));
            }
        }
        Ok(out)
    }

    /// One row: at its equal in the training data, or beside its neighbours.
    fn place(&self, raw: &[f64], place: &mut [f64]) -> Result<()> {
        let o = &self.options;
        let d = place.len();
        let equal: Vec<usize> = (0..self.training.rows)
            .filter(|i| self.training.row(*i) == raw)
            .collect();
        if !equal.is_empty() {
            for i in &equal {
                for (v, m) in place.iter_mut().zip(self.embedding.row(*i)) {
                    *v += m / equal.len() as f64;
                }
            }
            return Ok(());
        }
        let row = standardize(
            &Mat::new(1, raw.len(), raw.to_vec())?,
            &self.mean,
            &self.scale,
        );
        let mut nearest = Nearest::new(o.num_neighbors);
        for i in 0..self.rows.rows {
            nearest.offer(i, checked_distance(&row.data, self.rows.row(i))?);
        }
        let distances: Vec<f64> = nearest.squared.iter().map(|v| v.sqrt()).collect();
        let (weights, ..) = membership(&distances, (o.local_connectivity - 1.0).max(0.0));
        let sum: f64 = weights.iter().sum();
        for (i, w) in nearest.indices.iter().zip(&weights) {
            for (v, m) in place.iter_mut().zip(self.embedding.row(*i)) {
                *v += w / sum * m;
            }
        }
        let mut stream = RandomState::new(row_seed(raw, o.seed));
        for v in place.iter_mut() {
            *v += 1e-4 * stream.standard_normal();
        }
        let mut layout = Layout::new(
            &vec![0; nearest.indices.len()],
            &nearest.indices,
            &weights,
            o.transform_epochs,
            o.learning_rate / 4.0,
            o.negative_sample_rate,
            self.forces(),
        );
        while layout.done < layout.epochs {
            layout.epoch(place, Some(&self.embedding.data), d, &mut stream);
        }
        Ok(())
    }
}

/// `embeddingSeed`: a seed from the bits of a row's numbers.
pub fn row_seed(row: &[f64], seed: u32) -> u32 {
    row.iter().fold(seed, |state, v| {
        let bits = v.to_bits();
        let state = state.rotate_left(5) ^ bits as u32;
        state.rotate_left(5) ^ (bits >> 32) as u32
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A chain of n samples, or `parts` of them, each joined to the next.
    fn chain(n: usize, parts: usize) -> Graph {
        let long = n / parts;
        let mut indices = Vec::new();
        for i in 0..n {
            let (first, last) = (i % long == 0, i % long == long - 1);
            indices.push(if first { i + 1 } else { i - 1 });
            indices.push(if last { i - 1 } else { i + 1 });
        }
        Graph::union(&indices, &vec![1.0; 2 * n], n)
    }

    #[test]
    fn the_start_is_the_chain_unrolled() {
        // I - D^-1/2 W D^-1/2 of a chain has the eigenvectors sqrt(degree)
        // cos(k pi i / (n - 1)): the first coordinate rises along the chain,
        // the second goes there and back.
        let n = 400;
        let y = spectral_start(&chain(n, 1), 2, &mut RandomState::new(3));
        let mut worst = 0.0f64;
        for a in 0..2 {
            let own = y.column(a);
            let expected: Vec<f64> = (0..n)
                .map(|i| {
                    let end = i == 0 || i == n - 1;
                    let turn = (a + 1) as f64 * std::f64::consts::PI * i as f64 / (n - 1) as f64;
                    turn.cos() * if end { 1.0 } else { 2f64.sqrt() }
                })
                .collect();
            let share = dot(&own, &expected) / dot(&expected, &expected);
            for (v, e) in own.iter().zip(&expected) {
                worst = worst.max((v - share * e).abs());
            }
        }
        // Noise of 1e-4 on coordinates up to 10.
        println!("largest difference from the cosines: {worst:.1e}");
        assert!(worst < 1e-3);
    }

    #[test]
    fn separate_parts_start_apart() {
        // Five chains: the eigenvalue 0 five times. Every chain collapses to
        // a point (but for its ends), and the points differ.
        let (n, parts) = (400, 5);
        let y = spectral_start(&chain(n, parts), 2, &mut RandomState::new(0));
        let places: Vec<&[f64]> = (0..parts).map(|k| y.row(k * n / parts + 5)).collect();
        for i in 0..parts {
            let same = y.row(i * n / parts + 40);
            assert!(crate::embedding::squared_distance(places[i], same).sqrt() < 1e-2);
            for j in 0..i {
                let apart = crate::embedding::squared_distance(places[i], places[j]).sqrt();
                assert!(apart > 0.1, "{i} and {j}: {apart}");
            }
        }
    }

    #[test]
    fn the_union_of_two_weights() {
        // 0 names 1 with 0.5, 1 names 0 with 0.25; 2 names 1 with 0, which is none.
        let graph = Graph::union(&[1, 0, 1], &[0.5, 0.25, 0.0], 3);
        assert_eq!(graph.start, [0, 1, 2, 2]);
        assert_eq!(graph.column, [1, 0]);
        assert_eq!(graph.weight, [0.625, 0.625]);
        assert_eq!(graph.rows(), [0, 1]);
    }
}
