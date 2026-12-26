//! `patworks.regression.PairedBarlowRegressor`: a linear model for two views of
//! the same specimens (two instruments, two states), of which few have a
//! reference value, on variables on which the views agree.
//!
//! 1. Both views, less the mean of all their rows, as scores of the leading
//!    `num_basis` principal components of the stacked views, each score over
//!    its standard deviation: `a` and `b`.
//! 2. An encoder W to `dimension` variables that minimises
//!
//!    ```text
//!    sum_i (1 - C_ii)^2 + redundancy sum_{i != j} C_ij^2
//!      + supervised_weight min_h [ mean((e W h - y)^2) + 1e-6 |h|^2 ]
//!    ```
//!
//!    with C the correlations between the columns of `a W` and those of `b W`
//!    (Barlow Twins; Zbontar et al. 2021), `e` the scores of both views of the
//!    assayed pairs and `y` their standardised references. By gradient descent:
//!    from `W = eye`, `epochs` steps at most, each tried at the length
//!    `1 / max(1, |gradient|)` and halved up to 20 times until the loss falls
//!    by more than 1e-12.
//! 3. The prediction is the ridge regression h on the encoded spectra, so one
//!    linear model of the spectra, for either view.
//!
//! Nothing is random. The signs of the principal components are free: with
//! another sign the columns of the encoder can change theirs, the coefficients
//! do not.

use crate::consistency::{linear, pairs};
use crate::error::{Error, Result};
use crate::gaussian_process::{backward, factor, forward};
use crate::linear::spacing;
use crate::matrix::{dot, norm, Mat};
use crate::pca::{decompose, Route};
use crate::regressors::linalg::{a_v, at_v, column_means, matmul, std_vec, transpose};
use crate::svd::svd_partial;

#[derive(Clone, Debug, PartialEq)]
pub struct BarlowOptions {
    /// Variables of the encoding.
    pub dimension: usize,
    /// Leading principal components of both views that are encoded.
    pub num_basis: usize,
    /// Most gradient steps.
    pub epochs: usize,
    /// Weight of the correlations between different encoded variables.
    pub redundancy: f64,
    /// Weight of the fit of the references.
    pub supervised_weight: f64,
}

impl Default for BarlowOptions {
    fn default() -> Self {
        BarlowOptions {
            dimension: 5,
            num_basis: 24,
            epochs: 80,
            redundancy: 0.05,
            supervised_weight: 1.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct PairedBarlow {
    pub options: BarlowOptions,
    /// Means of all rows of both views.
    pub center: Vec<f64>,
    /// `y = intercept + (x - center) . coefficients`, for either view.
    pub intercept: f64,
    pub coefficients: Vec<f64>,
    /// Variables by `dimension`: `(x - center) encoder` is the encoding.
    pub encoder: Mat,
    /// The loss at the start and after every step.
    pub loss: Vec<f64>,
    /// Whether the descent ended because no step lowered the loss.
    pub converged: bool,
    pub labeled_count: usize,
    pub pair_count: usize,
}

/// The loss of an encoder, from the scores of the views (the module's text).
pub struct Barlow {
    /// The two views, each less its own means.
    pub a: Mat,
    pub b: Mat,
    /// Both views of the assayed pairs, less their means, and their standardised references.
    pub assayed: Mat,
    pub target: Vec<f64>,
    pub redundancy: f64,
    pub supervised_weight: f64,
}

/// The loss at an encoder, its gradient, and the ridge regression on the encoding.
pub struct At {
    pub loss: f64,
    pub gradient: Mat,
    pub head: Vec<f64>,
}

const RIDGE: f64 = 1e-6;

impl Barlow {
    pub fn at(&self, w: &Mat) -> At {
        let d = w.cols;
        let (za, na) = unit_columns(matmul(&self.a, w));
        let (zb, nb) = unit_columns(matmul(&self.b, w));
        // C - I, and the same times the weights of its elements.
        let mut c = matmul(&transpose(&za), &zb);
        (0..d).for_each(|i| c.data[i * d + i] -= 1.0);
        let mut weighted = c.clone();
        for (k, v) in weighted.data.iter_mut().enumerate() {
            *v *= if k % (d + 1) == 0 {
                1.0
            } else {
                self.redundancy
            };
        }
        let mut loss: f64 = c.data.iter().zip(&weighted.data).map(|(a, b)| a * b).sum();
        let mut gradient = through(&self.a, &za, &na, matmul(&zb, &transpose(&weighted)));
        let other = through(&self.b, &zb, &nb, matmul(&za, &weighted));
        gradient
            .data
            .iter_mut()
            .zip(&other.data)
            .for_each(|(g, v)| *g += v);

        // The ridge regression minimises its own part of the loss, so the
        // gradient takes it as fixed.
        let n = self.target.len() as f64;
        let features = matmul(&self.assayed, w);
        let mut normal = matmul(&transpose(&features), &features);
        normal.data.iter_mut().for_each(|v| *v /= n);
        let mut head = at_v(&features, &self.target);
        head.iter_mut().for_each(|v| *v /= n);
        match factor(&normal, RIDGE) {
            Some(r) => {
                forward(&r, &mut head);
                backward(&r, &mut head);
            }
            None => head.fill(f64::NAN),
        }
        let fitted = a_v(&features, &head);
        let error: Vec<f64> = fitted
            .iter()
            .zip(&self.target)
            .map(|(p, y)| p - y)
            .collect();
        let squares = |v: &[f64]| v.iter().map(|x| x * x).sum::<f64>();
        loss += self.supervised_weight * (squares(&error) / n + RIDGE * squares(&head));
        let slope = at_v(&self.assayed, &error);
        for (row, s) in gradient.data.chunks_exact_mut(d).zip(&slope) {
            for (g, h) in row.iter_mut().zip(&head) {
                *g += self.supervised_weight * 2.0 / n * s * h;
            }
        }
        At {
            loss,
            gradient,
            head,
        }
    }
}

/// The columns over their lengths, and the lengths (at least `eps`).
fn unit_columns(mut z: Mat) -> (Mat, Vec<f64>) {
    let lengths: Vec<f64> = (0..z.cols)
        .map(|j| norm(&z.column(j)).max(f64::EPSILON))
        .collect();
    for row in z.data.chunks_exact_mut(lengths.len()) {
        row.iter_mut().zip(&lengths).for_each(|(v, l)| *v /= l);
    }
    (z, lengths)
}

/// The gradient in W of a loss whose gradient in the unit columns `z` of
/// `x W` is twice `half`: back through the division by their lengths.
fn through(x: &Mat, z: &Mat, lengths: &[f64], half: Mat) -> Mat {
    let d = z.cols;
    let mut along = vec![0.0; d];
    for (z, s) in z.data.chunks_exact(d).zip(half.data.chunks_exact(d)) {
        for (k, a) in along.iter_mut().enumerate() {
            *a += z[k] * s[k];
        }
    }
    let mut back = half;
    for (s, z) in back.data.chunks_exact_mut(d).zip(z.data.chunks_exact(d)) {
        for k in 0..d {
            s[k] = 2.0 * (s[k] - z[k] * along[k]) / lengths[k];
        }
    }
    matmul(&transpose(x), &back)
}

/// `x` less the means of its columns.
fn centred(mut x: Mat) -> Mat {
    let means = column_means(&x);
    less(&mut x, &means);
    x
}

fn less(x: &mut Mat, means: &[f64]) {
    for row in x.data.chunks_exact_mut(means.len()) {
        row.iter_mut().zip(means).for_each(|(v, m)| *v -= m);
    }
}

/// Leading singular values and right singular vectors.
#[doc(hidden)]
pub struct Leading {
    pub s: Vec<f64>,
    pub v: Mat,
    /// Whether the full SVD was needed.
    pub exact: bool,
}

/// Largest error of a kept subspace that [`leading`] leaves to a cross-product.
const MAX_BOUND: f64 = 1e-10;

/// The `count` leading ones of `x`. With 24 of them the last lie in the noise,
/// whose singular values are close together: the cross-product of the spectra,
/// good to `eps s_1^2`, does not tell them apart, and the full SVD takes most of
/// the time of a fit. So the components that the cross-product does settle are
/// taken out first, and the others found in what is left, where the largest
/// value is far smaller. An error d of the first subspace changes the
/// cross-product of the rest by `s_1^2 d^2` only. A last SVD, of `x` in all the
/// directions found, gives the values and the vectors. Where no cut is settled:
/// the full SVD.
#[doc(hidden)]
pub fn leading(x: &Mat, count: usize) -> Leading {
    let of = |route| {
        let all = decompose(x, count, route);
        Leading {
            exact: all.route == Route::Exact,
            s: all.s,
            v: all.v,
        }
    };
    let rank = x.rows.min(x.cols);
    if rank < 64 || 4 * count > rank {
        return of(Route::Auto); // small: exact, and fast
    }
    let top = decompose(x, count + 1, Route::Top);
    let s = &top.s;
    // (The bound of `pca::decompose`; negative, infinite or NaN where there is no gap.)
    let settled = |cut: &usize| {
        let gap = (s[cut - 1] - s[*cut]) * (s[cut - 1] + s[*cut]);
        let bound = f64::EPSILON * s[0] * s[0] / gap;
        bound > 0.0 && bound <= MAX_BOUND
    };
    if settled(&count) {
        return Leading {
            s: s[..count].to_vec(),
            v: top.v.select_columns(0, count),
            exact: false,
        };
    }
    let Some(cut) = (1..count).rev().find(settled) else {
        return of(Route::Exact);
    };
    let first = top.v.select_columns(0, cut);
    let mut rest = x.clone();
    take_out(&mut rest, &matmul(x, &first), &first);
    let mut others = leading(&rest, count - cut);
    let along = matmul(&transpose(&first), &others.v);
    take_out(&mut others.v, &first, &transpose(&along));
    let columns: Vec<Vec<f64>> = (0..cut)
        .map(|j| first.column(j))
        .chain((0..count - cut).map(|j| others.v.column(j)))
        .collect();
    let directions = Mat::from_columns(x.cols, &columns);
    let within = svd_partial(&matmul(x, &directions), count);
    if !within.v.is_finite() || !within.s.iter().all(|s| s.is_finite()) {
        return of(Route::Exact);
    }
    Leading {
        s: within.s,
        v: matmul(&directions, &within.v),
        exact: others.exact,
    }
}

/// `x - a b'`.
fn take_out(x: &mut Mat, a: &Mat, b: &Mat) {
    let rows = x.data.chunks_exact_mut(b.rows);
    for (row, a) in rows.zip(a.data.chunks_exact(a.cols)) {
        for (v, b) in row.iter_mut().zip(b.data.chunks_exact(b.cols)) {
            *v -= dot(a, b);
        }
    }
}

impl PairedBarlow {
    /// `first` and `second`: the two views, row for row; `y`: NaN where a pair
    /// has no reference value.
    pub fn fit(first: &Mat, second: &Mat, y: &[f64], options: &BarlowOptions) -> Result<Self> {
        let o = options;
        if o.dimension < 1 || o.num_basis < 1 || o.epochs < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Dimension, NumBasis and Epochs must be positive.",
            ));
        }
        if ![o.redundancy, o.supervised_weight]
            .iter()
            .all(|v| v.is_finite() && *v >= 0.0)
        {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonnegative",
                "Redundancy and SupervisedWeight must be finite numbers of at least 0.",
            ));
        }
        let (assayed, _) = pairs(first, second, y)?;
        let (n, p) = (first.rows, first.cols);
        let mut stacked = Mat {
            rows: 2 * n,
            cols: p,
            data: [first.data.as_slice(), &second.data].concat(),
        };
        let center = column_means(&stacked);
        less(&mut stacked, &center);
        let basis = leading(&stacked, o.num_basis.min(2 * n).min(p));
        let largest = basis.s.first().copied().unwrap_or(0.0);
        let floor = p.max(2 * n) as f64 * spacing(largest);
        let r = basis
            .s
            .iter()
            .take(o.num_basis)
            .filter(|s| **s > floor)
            .count();
        if o.dimension > r {
            return Err(Error::new(
                "patworks:regression:Rank",
                format!(
                    "Dimension ({}) exceeds the {r} independent directions that the spectra of the two views have (at most NumBasis, {}).",
                    o.dimension, o.num_basis
                ),
            ));
        }
        // Scores of unit variance.
        let mut projection = basis.v.select_columns(0, r);
        let root = ((2 * n - 1) as f64).sqrt();
        for row in projection.data.chunks_exact_mut(r) {
            row.iter_mut()
                .zip(&basis.s)
                .for_each(|(v, s)| *v *= root / s);
        }
        let scores = matmul(&stacked, &projection);
        drop(stacked);
        let rows =
            |of: &mut dyn Iterator<Item = usize>| scores.select_rows(&of.collect::<Vec<_>>());
        let both = rows(&mut assayed.iter().copied().chain(assayed.iter().map(|i| i + n)));
        let head_mean = column_means(&both);
        let labels: Vec<f64> = assayed.iter().chain(&assayed).map(|i| y[*i]).collect();
        let scale = std_vec(&labels);
        let mean = labels.iter().sum::<f64>() / labels.len() as f64;
        let problem = Barlow {
            a: centred(rows(&mut (0..n))),
            b: centred(rows(&mut (n..2 * n))),
            assayed: centred(both),
            target: labels.iter().map(|v| (v - mean) / scale).collect(),
            redundancy: o.redundancy,
            supervised_weight: o.supervised_weight,
        };

        let mut w = Mat::zeros(r, o.dimension);
        (0..o.dimension).for_each(|i| w.row_mut(i)[i] = 1.0);
        let mut at = problem.at(&w);
        let mut loss = vec![at.loss];
        let mut converged = false;
        for _ in 0..o.epochs {
            let mut step = 1.0 / norm(&at.gradient.data).max(1.0);
            let mut accepted = None;
            for _ in 0..20 {
                let mut candidate = w.clone();
                let moves = candidate.data.iter_mut().zip(&at.gradient.data);
                moves.for_each(|(w, g)| *w -= step * g);
                let next = problem.at(&candidate);
                if next.loss < at.loss - 1e-12 {
                    accepted = Some((candidate, next));
                    break;
                }
                step /= 2.0;
            }
            let Some((moved, next)) = accepted else {
                converged = true;
                break;
            };
            (w, at) = (moved, next);
            loss.push(at.loss);
        }

        let encoder = matmul(&projection, &w);
        let head: Vec<f64> = at.head.iter().map(|h| h * scale).collect();
        let coefficients = a_v(&encoder, &head);
        let shift: f64 = head_mean
            .iter()
            .zip(a_v(&w, &head))
            .map(|(m, h)| m * h)
            .sum();
        let intercept = mean - shift;
        if !intercept.is_finite() || !coefficients.iter().all(|b| b.is_finite()) {
            return Err(Error::new(
                "patworks:regression:NumericalRange",
                "The spectra or the reference values exceed the range of numbers; rescale them.",
            ));
        }
        Ok(PairedBarlow {
            options: options.clone(),
            center,
            intercept,
            coefficients,
            encoder,
            loss,
            converged,
            labeled_count: assayed.len(),
            pair_count: n,
        })
    }

    /// Either view.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        linear(x, &self.center, &self.coefficients, self.intercept)
    }
}
