//! Leading singular triplets of a large matrix, for PCA with few components.
//!
//! `svd::svd_partial` is exact to high relative accuracy but its Jacobi sweeps
//! cost O(k^3) per sweep on the k-by-k factor (k = min(rows, cols)): about 5 s
//! for 786 x 2729 natively. PCA with a handful of components needs only the
//! leading triplets, so this route:
//!
//! 1. forms the cross-product on the smaller side, `G = A A'` (or `A' A`);
//! 2. reduces `G` to tridiagonal form by Householder reflections;
//! 3. finds its `keep` largest eigenvalues by bisection (Sturm counts) and
//!    their vectors by inverse iteration, mapped back through the reflections;
//! 4. finishes with a Rayleigh-Ritz step on `A` itself: a one-sided Jacobi SVD
//!    of the thin `A' U` (or `A V`). The singular values then come from `A`,
//!    not from the squared spectrum of `G`, and the vectors are re-orthogonal.
//!
//! Cost: about `k^2 l / 2` for `G` (l the larger dimension), `4 k^3 / 3` for the
//! reduction, `4 k l keep` for the Ritz step.
//!
//! Accuracy: a subspace from `G` carries errors of about
//! `eps * s_1^2 / (s_keep^2 - s_{keep+1}^2)` (the squared condition number
//! over the gap at the cut). Within the subspace the Ritz step works on `A`,
//! so only that one gap matters. `gram_values` returns the eigenvalues the
//! caller needs to check it (see `pca::decompose`).

use crate::matrix::{dot, Mat};

pub struct TopSvd {
    /// m x keep left singular vectors (columns).
    pub u: Mat,
    /// The keep largest singular values, descending.
    pub s: Vec<f64>,
    /// n x keep right singular vectors (columns).
    pub v: Mat,
    /// The `keep + 1` largest eigenvalues of the cross-product (squared
    /// singular values; `keep` of them when there is no next one), for the
    /// caller's accuracy check.
    pub gram_values: Vec<f64>,
}

/// The `keep` leading singular triplets of `a` (`1 <= keep <= min(rows, cols)`).
pub fn svd_top(a: &Mat, keep: usize) -> TopSvd {
    let (m, n) = (a.rows, a.cols);
    let k = m.min(n);
    let keep = keep.clamp(1, k);
    let wide = m <= n;

    // 1. Cross-product on the smaller side, row-major k x k.
    let mut g = vec![0.0; k * k];
    if wide {
        for i in 0..m {
            let ri = a.row(i);
            for j in 0..=i {
                let value = dot(ri, a.row(j));
                g[i * k + j] = value;
                g[j * k + i] = value;
            }
        }
    } else {
        // A'A as a sum of outer products of rows (contiguous updates).
        for r in 0..m {
            let row = a.row(r);
            for i in 0..n {
                let ri = row[i];
                if ri == 0.0 {
                    continue;
                }
                let target = &mut g[i * k..i * k + i + 1];
                for (t, rj) in target.iter_mut().zip(&row[..=i]) {
                    *t += ri * rj;
                }
            }
        }
        for i in 0..k {
            for j in 0..i {
                g[j * k + i] = g[i * k + j];
            }
        }
    }

    // 2. Tridiagonal reduction.
    let tri = tridiagonalize(g, k);

    // 3. Leading eigenpairs of the tridiagonal matrix, then of G.
    let norm = tridiagonal_norm(&tri.d, &tri.e);
    let mut basis: Vec<Vec<f64>> = Vec::with_capacity(keep);
    let mut found: Vec<(f64, Vec<f64>)> = Vec::with_capacity(keep);
    let mut gram_values = Vec::with_capacity(keep + 1);
    for index in 0..keep {
        // index-th largest eigenvalue.
        let lambda = kth_eigenvalue(&tri.d, &tri.e, k - 1 - index, norm);
        let x = inverse_iteration(&tri.d, &tri.e, lambda, norm, index as u64, &found);
        // Map to G's basis.
        let mut y = x.clone();
        tri.apply_q(&mut y);
        found.push((lambda, x));
        basis.push(y);
        gram_values.push(lambda);
    }
    if keep < k {
        gram_values.push(kth_eigenvalue(&tri.d, &tri.e, k - 1 - keep, norm));
    }
    // Re-orthonormalise in G's basis.
    orthonormalise(&mut basis);

    // 4. Rayleigh-Ritz on A. wide: W = A' U (n x keep) = V_w S Z', so
    // A ~ (U Z) S V_w'. tall: W = A V (m x keep) = U_w S Z', so A ~ U_w S (V Z)'.
    let long = if wide { n } else { m };
    let w: Vec<Vec<f64>> = basis
        .iter()
        .map(|b| {
            let mut column = vec![0.0; long];
            if wide {
                for (i, bi) in b.iter().enumerate() {
                    if *bi != 0.0 {
                        for (c, x) in column.iter_mut().zip(a.row(i)) {
                            *c += bi * x;
                        }
                    }
                }
            } else {
                for (i, c) in column.iter_mut().enumerate() {
                    *c = dot(a.row(i), b);
                }
            }
            column
        })
        .collect();
    let (long_vectors, s, rotations, _) = crate::svd::jacobi(w, long);
    let short_vectors: Vec<Vec<f64>> = rotations
        .iter()
        .map(|z| {
            let mut out = vec![0.0; k];
            for (zc, b) in z.iter().zip(&basis) {
                for (o, bi) in out.iter_mut().zip(b) {
                    *o += zc * bi;
                }
            }
            out
        })
        .collect();
    if wide {
        TopSvd {
            u: Mat::from_columns(m, &short_vectors),
            s,
            v: Mat::from_columns(n, &long_vectors),
            gram_values,
        }
    } else {
        TopSvd {
            u: Mat::from_columns(m, &long_vectors),
            s,
            v: Mat::from_columns(n, &short_vectors),
            gram_values,
        }
    }
}

/// Sums of the first, second and third powers of the eigenvalues of the
/// symmetric k x k matrix `g` (row-major; only its lower triangle is read)
/// that exceed `cutoff`, with their count. The power sums of all eigenvalues
/// are traces of the tridiagonal form T (tr T, tr T^2, tr T^3), O(k); the
/// eigenvalues at or below the cutoff, counted by Sturm sequence, are found
/// by bisection and subtracted. Absolute accuracy about eps times the largest
/// eigenvalue magnitude per eigenvalue.
pub(crate) fn eigenvalue_power_sums_above(g: Vec<f64>, k: usize, cutoff: f64) -> (usize, [f64; 3]) {
    if k == 0 {
        return (0, [0.0; 3]);
    }
    let tri = tridiagonalize(g, k);
    let (d, e) = (&tri.d, &tri.e);
    let mut sums = [0.0; 3];
    for (i, di) in d.iter().enumerate() {
        sums[0] += di;
        sums[1] += di * di;
        sums[2] += di * di * di;
        if let Some(ei) = e.get(i) {
            let e2 = ei * ei;
            sums[1] += 2.0 * e2;
            sums[2] += 3.0 * e2 * (di + d[i + 1]);
        }
    }
    let norm = tridiagonal_norm(d, e);
    let scale = norm.max(f64::MIN_POSITIVE);
    let pivmin = f64::MIN_POSITIVE * scale.max(1.0);
    // Eigenvalues <= cutoff: those below the next float up.
    let excluded = count_below(d, e, cutoff.next_up(), pivmin);
    let lo = -scale * 1.01 - pivmin;
    for index in 0..excluded {
        let lambda = bisect(
            d,
            e,
            index,
            lo,
            cutoff.next_up(),
            pivmin,
            f64::EPSILON * scale,
        );
        sums[0] -= lambda;
        sums[1] -= lambda * lambda;
        sums[2] -= lambda * lambda * lambda;
    }
    (k - excluded, sums)
}

/// The leading eigenpairs of a symmetric matrix, with what is to be known of
/// its other eigenvalues.
pub struct SymmetricTop {
    /// The `keep` largest eigenvalues, descending.
    pub values: Vec<f64>,
    /// Their eigenvectors, orthonormal.
    pub vectors: Vec<Vec<f64>>,
    /// How many eigenvalues exceed the cutoff, and their sum.
    pub above: usize,
    pub sum_above: f64,
}

/// The `keep` leading eigenpairs of the symmetric k x k matrix `g` (row-major,
/// k >= 1; only its lower triangle is read), and the number and sum of all
/// eigenvalues above `cutoff(largest eigenvalue)`. None of the pairs is found
/// when there are fewer than `keep` of those. By the tridiagonal form, as
/// `svd_top`, about `4 k^3 / 3 + 2 k^2 keep` operations; the vectors of
/// eigenvalues that lie close together are an orthonormal basis of their space.
/// Entries near 1, please: their squares are formed.
pub fn symmetric_top(
    g: Vec<f64>,
    k: usize,
    keep: usize,
    cutoff: impl Fn(f64) -> f64,
) -> SymmetricTop {
    let tri = tridiagonalize(g, k);
    let (d, e) = (&tri.d, &tri.e);
    let norm = tridiagonal_norm(d, e);
    let largest = kth_eigenvalue(d, e, k - 1, norm);
    let beyond = cutoff(largest).next_up();
    let scale = norm.max(f64::MIN_POSITIVE);
    let pivmin = f64::MIN_POSITIVE * scale.max(1.0);
    let excluded = count_below(d, e, beyond, pivmin);
    // The sum of all is the trace; those not above the cutoff come off it.
    let low = -scale * 1.01 - pivmin;
    let rest: f64 = (0..excluded)
        .map(|index| bisect(d, e, index, low, beyond, pivmin, f64::EPSILON * scale))
        .sum();
    let mut out = SymmetricTop {
        values: Vec::new(),
        vectors: Vec::new(),
        above: k - excluded,
        sum_above: d.iter().sum::<f64>() - rest,
    };
    if keep > out.above {
        return out;
    }
    let mut found: Vec<(f64, Vec<f64>)> = Vec::with_capacity(keep);
    for index in 0..keep {
        let lambda = kth_eigenvalue(d, e, k - 1 - index, norm);
        let x = inverse_iteration(d, e, lambda, norm, index as u64, &found);
        found.push((lambda, x));
    }
    for (value, mut x) in found {
        tri.apply_q(&mut x);
        out.values.push(value);
        out.vectors.push(x);
    }
    orthonormalise(&mut out.vectors);
    out
}

/// Modified Gram-Schmidt, twice.
fn orthonormalise(basis: &mut [Vec<f64>]) {
    for _ in 0..2 {
        for c in 0..basis.len() {
            let (done, rest) = basis.split_at_mut(c);
            let x = &mut rest[0];
            for q in done.iter() {
                let projection = dot(q, x);
                for (xi, qi) in x.iter_mut().zip(q) {
                    *xi -= projection * qi;
                }
            }
            let length = dot(x, x).sqrt();
            if length > 0.0 {
                x.iter_mut().for_each(|xi| *xi /= length);
            }
        }
    }
}

/// Largest absolute row sum of the tridiagonal (d, e).
fn tridiagonal_norm(d: &[f64], e: &[f64]) -> f64 {
    d.iter()
        .enumerate()
        .map(|(i, di)| {
            di.abs() + if i > 0 { e[i - 1].abs() } else { 0.0 } + e.get(i).map_or(0.0, |v| v.abs())
        })
        .fold(0.0, f64::max)
}

pub(crate) struct Tridiagonal {
    pub(crate) d: Vec<f64>,
    pub(crate) e: Vec<f64>,
    /// Householder vectors v_j acting on indices j+1.., with their beta.
    pub(crate) reflectors: Vec<(Vec<f64>, f64)>,
}

impl Tridiagonal {
    /// x <- Q x with Q = H_0 H_1 ... H_{k-3}.
    pub(crate) fn apply_q(&self, x: &mut [f64]) {
        for (j, (v, beta)) in self.reflectors.iter().enumerate().rev() {
            if *beta == 0.0 {
                continue;
            }
            let tail = &mut x[j + 1..];
            let projection = beta * dot(v, tail);
            for (t, vi) in tail.iter_mut().zip(v) {
                *t -= projection * vi;
            }
        }
    }
}

/// Householder reduction of the symmetric k x k matrix `a` (row-major):
/// `a = Q T Q'` with T tridiagonal (diagonal d, off-diagonal e). Only the
/// lower triangle (column index <= row index) is read and updated.
pub(crate) fn tridiagonalize(mut a: Vec<f64>, k: usize) -> Tridiagonal {
    let mut d = vec![0.0; k];
    let mut e = vec![0.0; k.saturating_sub(1)];
    let mut reflectors = Vec::with_capacity(k.saturating_sub(2));
    let mut p = vec![0.0; k];
    for j in 0..k.saturating_sub(2) {
        d[j] = a[j * k + j];
        // x = a[j+1.., j], column j below the diagonal.
        let x: Vec<f64> = (j + 1..k).map(|r| a[r * k + j]).collect();
        let alpha_norm = dot(&x, &x).sqrt();
        let tail_norm2: f64 = x[1..].iter().map(|v| v * v).sum();
        if tail_norm2 == 0.0 {
            e[j] = x[0];
            reflectors.push((vec![0.0; x.len()], 0.0));
            continue;
        }
        let alpha = if x[0] > 0.0 { -alpha_norm } else { alpha_norm };
        let mut v = x;
        v[0] -= alpha;
        let beta = 2.0 / dot(&v, &v);
        e[j] = alpha;
        // Trailing block B = a[j+1.., j+1..]: B <- H B H with H = I - beta v v'.
        // p = beta B v from the lower triangle, one contiguous row at a time.
        let size = k - j - 1;
        let offset = j + 1;
        let p = &mut p[..size];
        p.fill(0.0);
        for r in 0..size {
            let row = &a[(offset + r) * k + offset..(offset + r) * k + offset + r + 1];
            let (below, diagonal) = row.split_at(r);
            let vr = v[r];
            for (pc, bc) in p[..r].iter_mut().zip(below) {
                *pc += vr * bc;
            }
            p[r] += dot(below, &v[..r]) + diagonal[0] * vr;
        }
        for pr in p.iter_mut() {
            *pr *= beta;
        }
        let half = 0.5 * beta * dot(p, &v);
        let w: Vec<f64> = p.iter().zip(&v).map(|(pi, vi)| pi - half * vi).collect();
        for r in 0..size {
            let (vr, wr) = (v[r], w[r]);
            let row = &mut a[(offset + r) * k + offset..(offset + r) * k + offset + r + 1];
            for ((x, vc), wc) in row.iter_mut().zip(&v).zip(&w) {
                *x -= vr * wc + wr * vc;
            }
        }
        reflectors.push((v, beta));
    }
    if k >= 2 {
        d[k - 2] = a[(k - 2) * k + k - 2];
        e[k - 2] = a[(k - 1) * k + k - 2];
    }
    d[k - 1] = a[(k - 1) * k + k - 1];
    Tridiagonal { d, e, reflectors }
}

/// Number of eigenvalues of the tridiagonal (d, e) below `x` (Sturm count).
fn count_below(d: &[f64], e: &[f64], x: f64, pivmin: f64) -> usize {
    let mut count = 0;
    let mut q = d[0] - x;
    if q.abs() < pivmin {
        q = -pivmin;
    }
    if q < 0.0 {
        count += 1;
    }
    for i in 1..d.len() {
        q = d[i] - x - e[i - 1] * e[i - 1] / q;
        if q.abs() < pivmin {
            q = -pivmin;
        }
        if q < 0.0 {
            count += 1;
        }
    }
    count
}

/// The eigenvalue of ascending index `index` (0 = smallest), by bisection.
fn kth_eigenvalue(d: &[f64], e: &[f64], index: usize, norm: f64) -> f64 {
    let scale = norm.max(f64::MIN_POSITIVE);
    let pivmin = f64::MIN_POSITIVE * scale.max(1.0);
    let bound = scale * 1.01 + pivmin;
    bisect(d, e, index, -bound, bound, pivmin, 0.0)
}

/// Bisection for the eigenvalue of ascending index `index` in (lo, hi],
/// which must bracket it, to relative width 2 eps or absolute width
/// `absolute` (0 for relative only).
fn bisect(
    d: &[f64],
    e: &[f64],
    index: usize,
    mut lo: f64,
    mut hi: f64,
    pivmin: f64,
    absolute: f64,
) -> f64 {
    for _ in 0..200 {
        let mid = 0.5 * (lo + hi);
        if mid == lo
            || mid == hi
            || hi - lo <= 2.0 * f64::EPSILON * lo.abs().max(hi.abs())
            || hi - lo <= absolute
        {
            break;
        }
        if count_below(d, e, mid, pivmin) > index {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    0.5 * (lo + hi)
}

/// Eigenvector of the tridiagonal (d, e) for the eigenvalue `lambda`, by
/// inverse iteration with partial pivoting. As in LAPACK's dstein, each
/// iterate is made orthogonal to the vectors already `found` for eigenvalues
/// within `1e-3 * norm`, so a cluster yields an orthogonal basis of its
/// invariant subspace rather than one vector several times.
fn inverse_iteration(
    d: &[f64],
    e: &[f64],
    lambda: f64,
    norm: f64,
    seed: u64,
    found: &[(f64, Vec<f64>)],
) -> Vec<f64> {
    let k = d.len();
    if k == 1 {
        return vec![1.0];
    }
    let tiny = f64::EPSILON * norm.max(f64::MIN_POSITIVE);
    // LU with partial pivoting of T - lambda I: U has diagonals u0, u1, u2.
    let mut u0 = vec![0.0; k];
    let mut u1 = vec![0.0; k];
    let mut u2 = vec![0.0; k];
    let mut mult = vec![0.0; k];
    let mut swapped = vec![false; k];
    let (mut diag, mut sup1, mut sup2) = (d[0] - lambda, if k > 1 { e[0] } else { 0.0 }, 0.0);
    for i in 0..k - 1 {
        let sub = e[i];
        let (next_diag, next_sup1) = (
            d[i + 1] - lambda,
            if i + 1 < k - 1 { e[i + 1] } else { 0.0 },
        );
        if diag.abs() >= sub.abs() {
            let l = if diag == 0.0 { 0.0 } else { sub / diag };
            u0[i] = diag;
            u1[i] = sup1;
            u2[i] = sup2;
            mult[i] = l;
            diag = next_diag - l * sup1;
            sup1 = next_sup1 - l * sup2;
        } else {
            let l = diag / sub;
            u0[i] = sub;
            u1[i] = next_diag;
            u2[i] = next_sup1;
            mult[i] = l;
            swapped[i] = true;
            let (old_sup1, old_sup2) = (sup1, sup2);
            diag = old_sup1 - l * next_diag;
            sup1 = old_sup2 - l * next_sup1;
        }
        sup2 = 0.0;
    }
    u0[k - 1] = diag;
    for u in u0.iter_mut() {
        if u.abs() < tiny {
            *u = if *u < 0.0 { -tiny } else { tiny };
        }
    }

    // Start from a fixed, generic vector; three solves are ample with an
    // eigenvalue accurate to rounding.
    let mut state: u64 = 0x9E37_79B9_7F4A_7C15 ^ seed.wrapping_mul(0xD1B5_4A32_D192_ED03);
    let cluster: Vec<&Vec<f64>> = found
        .iter()
        .filter(|(other, _)| (other - lambda).abs() <= 1e-3 * norm)
        .map(|(_, v)| v)
        .collect();
    let mut x: Vec<f64> = (0..k)
        .map(|_| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 11) as f64 / (1u64 << 53) as f64) + 0.5
        })
        .collect();
    for _ in 0..5 {
        // Forward: apply the row operations.
        for i in 0..k - 1 {
            if swapped[i] {
                x.swap(i, i + 1);
            }
            x[i + 1] -= mult[i] * x[i];
        }
        // Back substitution.
        for i in (0..k).rev() {
            let mut value = x[i];
            if i + 1 < k {
                value -= u1[i] * x[i + 1];
            }
            if i + 2 < k {
                value -= u2[i] * x[i + 2];
            }
            x[i] = value / u0[i];
        }
        for q in &cluster {
            let projection = dot(q, &x);
            for (xi, qi) in x.iter_mut().zip(q.iter()) {
                *xi -= projection * qi;
            }
        }
        let length = dot(&x, &x).sqrt();
        if !(length.is_finite() && length > 0.0) {
            break;
        }
        x.iter_mut().for_each(|v| *v /= length);
    }
    x
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::svd::svd_econ;

    fn pseudo_random(rows: usize, cols: usize, seed: u64) -> Mat {
        let mut state = seed;
        let data = (0..rows * cols)
            .map(|_| {
                state = state
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
            })
            .collect();
        Mat::new(rows, cols, data).unwrap()
    }

    /// Low-rank signal plus noise: distinct leading singular values.
    fn structured(rows: usize, cols: usize, seed: u64) -> Mat {
        let noise = pseudo_random(rows, cols, seed);
        let factors = pseudo_random(rows, 4, seed + 1);
        let loadings = pseudo_random(4, cols, seed + 2);
        let mut data = noise.data.iter().map(|v| 0.01 * v).collect::<Vec<_>>();
        for i in 0..rows {
            for j in 0..cols {
                for c in 0..4 {
                    data[i * cols + j] +=
                        (8.0 - 2.0 * c as f64) * factors.get(i, c) * loadings.get(c, j);
                }
            }
        }
        Mat::new(rows, cols, data).unwrap()
    }

    fn agrees(a: &Mat, keep: usize) {
        let top = svd_top(a, keep);
        let full = svd_econ(a);
        for c in 0..keep {
            let rel = (top.s[c] - full.s[c]).abs() / full.s[0];
            assert!(
                rel < 1e-13,
                "singular value {c}: {} vs {}",
                top.s[c],
                full.s[c]
            );
            // Vectors agree up to sign.
            let sign = dot(&top.v.column(c), &full.v.column(c)).signum();
            for (x, y) in top.v.column(c).iter().zip(full.v.column(c)) {
                assert!((x - sign * y).abs() < 1e-9, "right vector {c}");
            }
            for (x, y) in top.u.column(c).iter().zip(full.u.column(c)) {
                assert!((x - sign * y).abs() < 1e-9, "left vector {c}");
            }
        }
    }

    /// Q diag(values) Q' with Q a product of three random reflectors.
    fn with_eigenvalues(values: &[f64], seed: u64) -> Vec<f64> {
        let k = values.len();
        let mut g = vec![0.0; k * k];
        for (i, v) in values.iter().enumerate() {
            g[i * k + i] = *v;
        }
        for r in 0..3 {
            let u = pseudo_random(1, k, seed + r).data;
            let beta = 2.0 / dot(&u, &u);
            // g <- H g H with H = I - beta u u'.
            for row in 0..k {
                let projection = beta * dot(&g[row * k..(row + 1) * k], &u);
                for (x, ui) in g[row * k..(row + 1) * k].iter_mut().zip(&u) {
                    *x -= projection * ui;
                }
            }
            for col in 0..k {
                let projection = beta * (0..k).map(|row| g[row * k + col] * u[row]).sum::<f64>();
                for row in 0..k {
                    g[row * k + col] -= projection * u[row];
                }
            }
        }
        g
    }

    #[test]
    fn power_sums_apply_the_cutoff_eigenvalue_by_eigenvalue() {
        let cutoff = 1e-6;
        let mut values: Vec<f64> = (0..20).map(|i| 1.0 + 0.45 * i as f64).collect();
        // Just below (excluded) and just above (kept) the cutoff, exact
        // zeros and rounding-sized negatives (excluded).
        values.extend([
            0.9e-6, 0.95e-6, 0.99e-6, 1.01e-6, 1.1e-6, 0.0, 0.0, 0.0, -1e-15, -2e-15,
        ]);
        let kept: Vec<f64> = values.iter().copied().filter(|v| *v > cutoff).collect();
        let g = with_eigenvalues(&values, 11);
        let (count, sums) = eigenvalue_power_sums_above(g.clone(), values.len(), cutoff);
        assert_eq!(count, kept.len());
        for (power, sum) in sums.iter().enumerate() {
            let exact: f64 = kept.iter().map(|v| v.powi(power as i32 + 1)).sum();
            assert!(
                (sum - exact).abs() <= 1e-12 * exact,
                "power {}: {sum} vs {exact}",
                power + 1
            );
        }
        // The excluded eigenvalues would change theta1 by 2.84e-6: far
        // more than the tolerance above, so the cutoff was applied.
        let all: f64 = values.iter().sum();
        assert!((all - sums[0]).abs() > 2e-6);
        // Nothing above the cutoff.
        assert_eq!(eigenvalue_power_sums_above(g, values.len(), 100.0).0, 0);
    }

    #[test]
    fn matches_the_exact_svd_wide_and_tall() {
        agrees(&structured(40, 120, 7), 6);
        agrees(&structured(120, 40, 8), 6);
        agrees(&pseudo_random(30, 90, 9), 5);
        agrees(&pseudo_random(90, 30, 10), 5);
    }

    #[test]
    fn repeated_singular_values_give_an_orthonormal_basis() {
        // Orthogonal-ish factors with equal weights: s_1 = s_2 = s_3.
        let (rows, cols) = (60, 150);
        let mut data = vec![0.0; rows * cols];
        for c in 0..3 {
            for i in 0..rows {
                for j in 0..cols {
                    let u = ((i * (c + 1)) as f64 * 0.37).sin();
                    let v = ((j * (c + 2)) as f64 * 0.11).cos();
                    data[i * cols + j] += u * v;
                }
            }
        }
        let a = Mat::new(rows, cols, data).unwrap();
        let top = svd_top(&a, 3);
        for c in 0..3 {
            for d in 0..3 {
                let expected = if c == d { 1.0 } else { 0.0 };
                assert!((dot(&top.v.column(c), &top.v.column(d)) - expected).abs() < 1e-12);
                assert!((dot(&top.u.column(c), &top.u.column(d)) - expected).abs() < 1e-12);
            }
        }
        // Reconstruction of the rank-3 matrix.
        for i in 0..rows {
            for j in 0..cols {
                let value: f64 = (0..3)
                    .map(|c| top.u.get(i, c) * top.s[c] * top.v.get(j, c))
                    .sum();
                assert!((value - a.get(i, j)).abs() < 1e-11);
            }
        }
        // An exactly repeated value: the identity's leading block.
        let mut eye = vec![0.0; 20 * 50];
        for i in 0..20 {
            eye[i * 50 + i] = 1.0;
        }
        let top = svd_top(&Mat::new(20, 50, eye).unwrap(), 5);
        for c in 0..5 {
            assert!((top.s[c] - 1.0).abs() < 1e-14);
            for d in 0..c {
                assert!(dot(&top.v.column(c), &top.v.column(d)).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn small_and_degenerate_shapes() {
        agrees(&pseudo_random(1, 5, 11), 1);
        agrees(&pseudo_random(2, 5, 12), 2);
        agrees(&pseudo_random(3, 3, 13), 3);
        // Exactly tridiagonal input: reflections are skipped.
        let a = Mat::new(3, 3, vec![2.0, 1.0, 0.0, 1.0, 3.0, 1.0, 0.0, 1.0, 4.0]).unwrap();
        agrees(&a, 3);
    }

    /// Residuals, orthogonality, order, and the count and sum above the cutoff
    /// of symmetric_top(); returns the eigenvalues.
    fn holds(g: &[f64], k: usize, keep: usize, expected: &[f64]) -> Vec<f64> {
        let largest = expected.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let cut = |first: f64| k as f64 * f64::EPSILON * first.abs().max(f64::MIN_POSITIVE);
        let top = symmetric_top(g.to_vec(), k, keep, cut);
        let mut falling: Vec<f64> = expected.to_vec();
        crate::sort::sort_f64(&mut falling);
        falling.reverse();
        let above: Vec<f64> = falling
            .iter()
            .copied()
            .filter(|v| *v > 1e-10 * largest)
            .collect();
        assert_eq!(top.above, above.len());
        assert!((top.sum_above - above.iter().sum::<f64>()).abs() <= 1e-13 * k as f64 * largest);
        assert_eq!(top.values.len(), keep);
        for (a, (value, x)) in top.values.iter().zip(&top.vectors).enumerate() {
            assert!(
                (value - falling[a]).abs() <= 1e-13 * largest,
                "value {a}: {value}"
            );
            for i in 0..k {
                let image: f64 = dot(&g[i * k..(i + 1) * k], x);
                assert!(
                    (image - value * x[i]).abs() <= 1e-12 * largest,
                    "residual of vector {a}"
                );
            }
            for (b, y) in top.vectors.iter().enumerate() {
                let one = if a == b { 1.0 } else { 0.0 };
                assert!((dot(x, y) - one).abs() <= 1e-13, "vectors {a} and {b}");
            }
        }
        top.values
    }

    #[test]
    fn symmetric_top_gives_the_eigenpairs_however_they_lie() {
        // Apart, negative, repeated, nearly equal, and far below the largest.
        let spread: Vec<f64> = (0..40).map(|i| 0.8f64.powi(i)).collect();
        holds(&with_eigenvalues(&spread, 3), 40, 40, &spread);
        let mut mixed = vec![-3.0, -1.0, 0.0, 0.0, 0.0, 2.0, 2.0, 2.0, 1.0, 1.0];
        mixed.extend((0..20).map(|i| 0.5 + 1e-9 * i as f64));
        holds(&with_eigenvalues(&mixed, 5), 30, 25, &mixed);
        let low = [7.0, 3.0, 1e-6]
            .into_iter()
            .chain([0.0; 57])
            .collect::<Vec<_>>();
        holds(&with_eigenvalues(&low, 9), 60, 3, &low);
        // The centred kernel of samples that all stand alone: I - 1/n, one value n - 1 times.
        let n = 50;
        let alone: Vec<f64> = (0..n * n)
            .map(|at| f64::from(u8::from(at % (n + 1) == 0)) - 1.0 / n as f64)
            .collect();
        let mut ones = vec![1.0; n];
        ones[0] = 0.0;
        holds(&alone, n, n - 1, &ones);
        // Small ones, a diagonal, and nothing at all.
        holds(&[2.5], 1, 1, &[2.5]);
        holds(&[1.0, 2.0, 2.0, 1.0], 2, 1, &[3.0, -1.0]);
        holds(
            &[3.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 2.0],
            3,
            3,
            &[3.0, 1.0, 2.0],
        );
        let none = symmetric_top(vec![0.0; 9], 3, 1, |_| f64::MIN_POSITIVE);
        assert_eq!((none.above, none.values.len()), (0, 0));
        // More than there are above the cutoff: none.
        let few = symmetric_top(with_eigenvalues(&low, 9), 60, 4, |first| 1e-12 * first);
        assert_eq!((few.above, few.vectors.len()), (3, 0));
    }
}
