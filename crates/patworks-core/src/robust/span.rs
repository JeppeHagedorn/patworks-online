//! Orthogonal distances of a latent model with their rounding level, and the
//! exact span of data that have no more dimensions than the model
//! (`patworks.internal.robust.orthogonalSpan`, `consistentSpan` and
//! `orthogonalDistance`).
//!
//! The rows that define a model's centre and plane can be of rank A exactly,
//! as many as the model has components: rows of a designed mixture without
//! noise, or the clean majority of made-up data. Their orthogonal distances
//! are then rounding, and a limit computed from rounding would call some of
//! them outliers. So the distance is taken to their span itself (from an SVD
//! of the rows, not from the model's eigenvectors, which in a weak direction
//! are right to `eps cond^2` only), and one that is at its row's rounding
//! level counts as 0.
//!
//! PATworks' third rule, for models saved by its release 1.0.0, has no use
//! here and is left out.

use crate::linear::spacing;
use crate::lstsq::Qr;
use crate::matrix::{dot, norm, Mat};
use crate::regressors::linalg::{frobenius, matmul, mul_bt, transpose};
use crate::svd::svd_econ;

/// The affine span of the rows that define a model, where their rank is the
/// number of its components.
#[derive(Clone, Debug, PartialEq)]
pub struct Span {
    /// p x A, orthonormal.
    pub basis: Mat,
    pub singular_values: Vec<f64>,
    /// Mean of the rows, in two passes.
    pub center: Vec<f64>,
    /// Largest absolute entry of the data the rows were computed from.
    pub magnitude: f64,
    pub num_rows: usize,
}

impl Span {
    /// The place on the span nearest to `point`.
    pub fn nearest(&self, point: &[f64]) -> Vec<f64> {
        let shift = point.iter().zip(&self.center).map(|(m, c)| m - c);
        let shift: Vec<f64> = shift.collect();
        let along: Vec<f64> = (0..self.basis.cols)
            .map(|a| {
                let part = shift.iter().enumerate();
                part.map(|(j, d)| d * self.basis.get(j, a)).sum()
            })
            .collect();
        let row = |j| dot(self.basis.row(j), &along);
        (0..point.len()).map(|j| self.center[j] + row(j)).collect()
    }
}

/// The span of the rows of `x` and their numerical rank after centring, which
/// is counted no further than `a + 1`. There is a span when the rank is `a`.
///
/// `magnitude`: for every row the size of the entries it was computed from.
/// Singular values at most `max(max(n, p) eps(s1), 8 sqrt(n p)
/// eps(magnitude))` are rounding: of the SVD, and of the entries, whose
/// rounding grows with their size and not with their spread.
pub fn orthogonal_span(x: &Mat, a: usize, magnitude: &[f64]) -> (Option<Span>, usize) {
    let (n, p) = (x.rows, x.cols);
    if n < 2 || p == 0 {
        return (None, 0);
    }
    let mut center = x.column_means();
    let correction = minus(x, &center).column_means();
    center
        .iter_mut()
        .zip(&correction)
        .for_each(|(c, d)| *c += d);
    let centered = minus(x, &center);
    let magnitude = magnitude.iter().copied().fold(0.0, f64::max);
    let threshold = |s1: f64| {
        let svd = n.max(p) as f64 * spacing(s1);
        svd.max(8.0 * ((n * p) as f64).sqrt() * spacing(magnitude))
    };
    // Measured data have more than a dimensions, which takes no SVD to see.
    if spans_more_than(&centered, a, threshold(frobenius(&centered))) {
        return (None, a + 1);
    }
    let svd = svd_econ(&centered);
    if !(svd.s[0] > 0.0) {
        return (None, 0);
    }
    let least = threshold(svd.s[0]);
    let rank = svd.s.iter().filter(|s| **s > least).count();
    if a < 1 || rank != a {
        return (None, rank.min(a + 1));
    }
    let span = Span {
        basis: svd.v.select_columns(0, a),
        singular_values: svd.s[..a].to_vec(),
        center,
        magnitude,
        num_rows: n,
    };
    (Some(span), rank)
}

/// Whether the singular value after the first `a` is certainly above `least`,
/// without computing any: it is at least the smallest one of `centered Q` for
/// every Q of a + 1 orthonormal columns (Courant and Fischer), here the
/// directions of the longest rows, each less those before it.
pub fn spans_more_than(centered: &Mat, a: usize, least: f64) -> bool {
    if a >= centered.rows.min(centered.cols) {
        return false;
    }
    let mut rest = centered.clone();
    let mut directions: Vec<Vec<f64>> = Vec::with_capacity(a + 1);
    for _ in 0..=a {
        let mut longest = (0.0, 0);
        for i in 0..rest.rows {
            let length = norm(rest.row(i));
            if length > longest.0 {
                longest = (length, i);
            }
        }
        if !(longest.0 > 16.0 * least) {
            return false;
        }
        let mut q = rest.row(longest.1).to_vec();
        for d in &directions {
            let along = dot(&q, d);
            q.iter_mut().zip(d).for_each(|(v, d)| *v -= along * d);
        }
        let length = norm(&q);
        q.iter_mut().for_each(|v| *v /= length);
        for i in 0..rest.rows {
            let along = dot(rest.row(i), &q);
            let row = rest.row_mut(i).iter_mut();
            row.zip(&q).for_each(|(v, d)| *v -= along * d);
        }
        directions.push(q);
    }
    let q = Mat::from_columns(centered.cols, &directions);
    svd_econ(&matmul(centered, &q)).s[a] > 16.0 * least
}

/// `span` when the model (loadings p x A, centre) lies on it up to rounding,
/// else `None`: rows that a reweighting kept need not be those the estimate
/// was computed from. `magnitude` is the largest entry of all the data the
/// model was computed from, `scatter` the norm of the covariance its loadings
/// come from where that is not the one of the span's rows (RSIMPLS).
///
/// The limits are the bounds of Davis and Kahan for the rounding of a
/// covariance and of Wedin for that of the entries, times 64.
pub fn consistent_span(
    span: Option<Span>,
    loadings: &Mat,
    center: &[f64],
    magnitude: f64,
    scatter: Option<f64>,
) -> Option<Span> {
    let span = span?;
    let p = span.basis.rows as f64;
    let rows = span.num_rows as f64;
    let sigma = &span.singular_values;
    let (first, last) = (sigma[0], sigma[sigma.len() - 1]);
    let divisor = (rows - 1.0).max(1.0);
    let lambda = last * last / divisor;
    let scatter = scatter.unwrap_or(first * first / divisor);
    let tau = 64.0 * f64::EPSILON * (p * scatter / lambda + (rows * p).sqrt() * magnitude / last);
    let q = Mat::from_columns(loadings.rows, &Qr::new(&columns(loadings)).q_columns());
    let shift: Vec<f64> = center
        .iter()
        .zip(&span.center)
        .map(|(c, m)| c - m)
        .collect();
    let off = norm(&off_span(&shift, &span.basis));
    let near = projection_error(&span.basis, &q, &q) <= tau
        && off <= 64.0 * p.sqrt() * f64::EPSILON * magnitude + tau * norm(&shift);
    near.then_some(span)
}

/// `||B' - (B' R) P'||`, the 2-norm: how far the projector `R P'` is from
/// leaving the basis B as it is.
pub fn projection_error(basis: &Mat, rotations: &Mat, loadings: &Mat) -> f64 {
    let transposed = transpose(basis);
    let mut error = mul_bt(&matmul(&transposed, rotations), loadings);
    for (e, b) in error.data.iter_mut().zip(&transposed.data) {
        *e = b - *e;
    }
    norm2(&error)
}

/// The part of a deviation off the span of an orthonormal basis.
fn off_span(d: &[f64], basis: &Mat) -> Vec<f64> {
    residual(d, basis, basis).1
}

/// (coordinates `d R`, residual `d - (d R) P'`) of one row.
fn residual(d: &[f64], rotations: &Mat, loadings: &Mat) -> (Vec<f64>, Vec<f64>) {
    let mut t = vec![0.0; rotations.cols];
    for (v, r) in d.iter().zip(rotations.data.chunks_exact(rotations.cols)) {
        for (t, r) in t.iter_mut().zip(r) {
            *t += v * r;
        }
    }
    let rest = d
        .iter()
        .zip(loadings.data.chunks_exact(loadings.cols))
        .map(|(v, l)| v - t.iter().zip(l).map(|(t, l)| t * l).sum::<f64>())
        .collect();
    (t, rest)
}

/// Orthogonal distance of every row of `x` and the rounding level at or below
/// which it counts as 0.
///
/// With a span: the distance to it, and the rounding of what this touched.
/// Without: `||d - (d R) P'||` of the model (rotations R, loadings P, which
/// are one and the same for a PCA). `magnitude`: for every row the size of
/// the entries it was computed from; the row's own when `None`.
pub fn orthogonal_distance(
    x: &Mat,
    center: &[f64],
    rotations: &Mat,
    loadings: &Mat,
    span: Option<&Span>,
    magnitude: Option<&[f64]>,
) -> (Vec<f64>, Vec<f64>) {
    let p = x.cols as f64;
    let middle = largest(center);
    // Both factors are tall and thin: the norm is that of their triangles' product.
    let carried = match span {
        Some(_) => 0.0,
        None => {
            let triangle = |m: &Mat| Mat {
                rows: m.cols,
                cols: m.cols,
                data: Qr::new(&columns(m)).r_by_rows(),
            };
            1.0 + norm2(&mul_bt(&triangle(rotations), &triangle(loadings)))
        }
    };
    let mut distances = Vec::with_capacity(x.rows);
    let mut levels = Vec::with_capacity(x.rows);
    for i in 0..x.rows {
        let row = x.row(i);
        let d: Vec<f64> = row.iter().zip(center).map(|(v, m)| v - m).collect();
        let size = magnitude
            .map_or_else(|| largest(row), |m| m[i])
            .max(largest(&d))
            .max(middle);
        let (level, rest) = match span {
            Some(span) => {
                let (t, rest) = residual(&d, &span.basis, &span.basis);
                let scale =
                    span.singular_values[0] + (span.num_rows as f64 * p).sqrt() * span.magnitude;
                let leverage: f64 = t
                    .iter()
                    .zip(&span.singular_values)
                    .map(|(t, s)| t.abs() / s)
                    .sum();
                let size = size.max(span.magnitude);
                (f64::EPSILON * (p.sqrt() * size + scale * leverage), rest)
            }
            None => (
                p.sqrt() * spacing(size) * carried,
                residual(&d, rotations, loadings).1,
            ),
        };
        distances.push(norm(&rest));
        levels.push(64.0 * level);
    }
    (distances, levels)
}

/// Largest absolute value.
pub fn largest(v: &[f64]) -> f64 {
    v.iter().fold(0.0, |m, x| m.max(x.abs()))
}

/// The rows of `x` less a centre.
pub fn minus(x: &Mat, center: &[f64]) -> Mat {
    let mut out = x.clone();
    for i in 0..x.rows {
        for (v, m) in out.row_mut(i).iter_mut().zip(center) {
            *v -= m;
        }
    }
    out
}

fn norm2(m: &Mat) -> f64 {
    svd_econ(m).s.first().copied().unwrap_or(0.0)
}

fn columns(m: &Mat) -> Vec<Vec<f64>> {
    (0..m.cols).map(|j| m.column(j)).collect()
}
