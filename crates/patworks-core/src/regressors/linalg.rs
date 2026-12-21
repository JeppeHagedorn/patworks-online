//! Small dense helpers for the regressors: products, Cholesky, LU inverse
//! with MATLAB's `rcond` guard, `pinv`, a symmetric eigensolver, and the
//! column statistics PATworks uses (`mean`, `std(X, 0, 1)`).

use crate::matrix::{dot, Mat};
use crate::svd::svd_econ;

/// `a * b`.
pub(crate) fn matmul(a: &Mat, b: &Mat) -> Mat {
    debug_assert_eq!(a.cols, b.rows);
    let mut out = Mat::zeros(a.rows, b.cols);
    for i in 0..a.rows {
        let row = a.row(i);
        let target = &mut out.data[i * b.cols..(i + 1) * b.cols];
        for (k, &v) in row.iter().enumerate() {
            if v != 0.0 {
                for (t, &bv) in target.iter_mut().zip(b.row(k)) {
                    *t += v * bv;
                }
            }
        }
    }
    out
}

/// `a'`.
pub(crate) fn transpose(a: &Mat) -> Mat {
    let mut out = Mat::zeros(a.cols, a.rows);
    for i in 0..a.rows {
        for j in 0..a.cols {
            out.data[j * a.rows + i] = a.data[i * a.cols + j];
        }
    }
    out
}

/// `a * b'` (rows of `a` against rows of `b`).
pub(crate) fn mul_bt(a: &Mat, b: &Mat) -> Mat {
    debug_assert_eq!(a.cols, b.cols);
    let mut out = Mat::zeros(a.rows, b.rows);
    for i in 0..a.rows {
        for j in 0..b.rows {
            out.data[i * b.rows + j] = dot(a.row(i), b.row(j));
        }
    }
    out
}

/// `a' * v` for a vector `v` of length `a.rows`.
pub(crate) fn at_v(a: &Mat, v: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; a.cols];
    for (i, &vi) in v.iter().enumerate() {
        if vi != 0.0 {
            for (o, &x) in out.iter_mut().zip(a.row(i)) {
                *o += x * vi;
            }
        }
    }
    out
}

/// `a * v` for a vector `v` of length `a.cols`.
pub(crate) fn a_v(a: &Mat, v: &[f64]) -> Vec<f64> {
    (0..a.rows).map(|i| dot(a.row(i), v)).collect()
}

/// Column means (MATLAB `mean(X, 1)`).
pub(crate) fn column_means(x: &Mat) -> Vec<f64> {
    x.column_means()
}

/// Column standard deviations with n - 1 (`std(X, 0, 1)`), zeros replaced
/// by one, as the regressors' `Scale` options do.
pub(crate) fn column_scales(x: &Mat, means: &[f64]) -> Vec<f64> {
    let n = x.rows;
    let mut ss = vec![0.0; x.cols];
    for i in 0..n {
        for ((s, &v), &m) in ss.iter_mut().zip(x.row(i)).zip(means) {
            *s += (v - m) * (v - m);
        }
    }
    ss.iter()
        .map(|&s| {
            let sd = if n > 1 {
                (s / (n - 1) as f64).sqrt()
            } else {
                0.0
            };
            if sd == 0.0 {
                1.0
            } else {
                sd
            }
        })
        .collect()
}

/// `(X - mean) ./ scale`.
pub(crate) fn standardize(x: &Mat, mean: &[f64], scale: &[f64]) -> Mat {
    let mut out = x.clone();
    for i in 0..x.rows {
        for ((v, &m), &s) in out.row_mut(i).iter_mut().zip(mean).zip(scale) {
            *v = (*v - m) / s;
        }
    }
    out
}

/// Sample standard deviation (n - 1) of a vector; 0 for one value.
pub(crate) fn std_vec(v: &[f64]) -> f64 {
    let n = v.len();
    if n < 2 {
        return 0.0;
    }
    let mean = v.iter().sum::<f64>() / n as f64;
    (v.iter().map(|x| (x - mean) * (x - mean)).sum::<f64>() / (n - 1) as f64).sqrt()
}

/// Frobenius norm.
pub(crate) fn frobenius(a: &Mat) -> f64 {
    dot(&a.data, &a.data).sqrt()
}

/// Upper Cholesky factor `R` with `a = R'R`, or `None` where MATLAB's
/// `[R, flag] = chol(a)` reports a nonzero flag (a pivot that is not
/// positive).
pub(crate) fn cholesky_upper(a: &Mat) -> Option<Mat> {
    let n = a.rows;
    let mut r = Mat::zeros(n, n);
    for j in 0..n {
        let mut s = a.data[j * n + j];
        for k in 0..j {
            s -= r.data[k * n + j] * r.data[k * n + j];
        }
        if !(s > 0.0) {
            return None;
        }
        let d = s.sqrt();
        r.data[j * n + j] = d;
        for i in j + 1..n {
            let mut t = a.data[j * n + i];
            for k in 0..j {
                t -= r.data[k * n + j] * r.data[k * n + i];
            }
            r.data[j * n + i] = t / d;
        }
    }
    Some(r)
}

/// Solve `R' z = b` (forward substitution, `R` upper triangular).
pub(crate) fn solve_rt(r: &Mat, b: &[f64]) -> Vec<f64> {
    let n = r.rows;
    let mut z = b.to_vec();
    for i in 0..n {
        let mut s = z[i];
        for k in 0..i {
            s -= r.data[k * n + i] * z[k];
        }
        z[i] = s / r.data[i * n + i];
    }
    z
}

/// Solve `R z = b` (back substitution).
pub(crate) fn solve_r(r: &Mat, b: &[f64]) -> Vec<f64> {
    let n = r.rows;
    let mut z = b.to_vec();
    for i in (0..n).rev() {
        let mut s = z[i];
        for k in i + 1..n {
            s -= r.data[i * n + k] * z[k];
        }
        z[i] = s / r.data[i * n + i];
    }
    z
}

/// Inverse by LU with partial pivoting; `None` when a pivot is zero.
pub(crate) fn lu_inverse(a: &Mat) -> Option<Mat> {
    let n = a.rows;
    let mut lu = a.clone();
    let mut perm: Vec<usize> = (0..n).collect();
    for k in 0..n {
        let mut pivot = k;
        let mut best = lu.data[k * n + k].abs();
        for i in k + 1..n {
            let v = lu.data[i * n + k].abs();
            if v > best {
                best = v;
                pivot = i;
            }
        }
        if !(best > 0.0) {
            return None;
        }
        if pivot != k {
            for j in 0..n {
                lu.data.swap(k * n + j, pivot * n + j);
            }
            perm.swap(k, pivot);
        }
        let d = lu.data[k * n + k];
        for i in k + 1..n {
            let f = lu.data[i * n + k] / d;
            lu.data[i * n + k] = f;
            if f != 0.0 {
                for j in k + 1..n {
                    lu.data[i * n + j] -= f * lu.data[k * n + j];
                }
            }
        }
    }
    let mut inv = Mat::zeros(n, n);
    let mut col = vec![0.0; n];
    for c in 0..n {
        for (i, v) in col.iter_mut().enumerate() {
            *v = if perm[i] == c { 1.0 } else { 0.0 };
        }
        for i in 0..n {
            let mut s = col[i];
            for k in 0..i {
                s -= lu.data[i * n + k] * col[k];
            }
            col[i] = s;
        }
        for i in (0..n).rev() {
            let mut s = col[i];
            for k in i + 1..n {
                s -= lu.data[i * n + k] * col[k];
            }
            col[i] = s / lu.data[i * n + i];
        }
        for i in 0..n {
            inv.data[i * n + c] = col[i];
        }
    }
    if inv.is_finite() {
        Some(inv)
    } else {
        None
    }
}

fn norm1(a: &Mat) -> f64 {
    (0..a.cols)
        .map(|j| {
            (0..a.rows)
                .map(|i| a.data[i * a.cols + j].abs())
                .sum::<f64>()
        })
        .fold(0.0, f64::max)
}

/// The inverse of `a` when MATLAB's `rcond(a) > 1e-12` (here the exact
/// 1-norm reciprocal condition `1 / (|a|_1 |inv(a)|_1)`, which LAPACK's
/// estimate approximates), else `None`.
pub(crate) fn guarded_inverse(a: &Mat) -> Option<Mat> {
    let inv = lu_inverse(a)?;
    let rcond = 1.0 / (norm1(a) * norm1(&inv));
    if rcond > 1e-12 {
        Some(inv)
    } else {
        None
    }
}

/// MATLAB `pinv(a)`: singular values above `max(size(a)) * eps(max(s))`.
pub(crate) fn pinv(a: &Mat) -> Mat {
    let svd = svd_econ(a);
    let top = svd.s.first().copied().unwrap_or(0.0);
    let tol = a.rows.max(a.cols) as f64 * crate::linear::spacing(top);
    let mut out = Mat::zeros(a.cols, a.rows);
    for (k, &s) in svd.s.iter().enumerate() {
        if !(s > tol) {
            continue;
        }
        for i in 0..a.cols {
            let vik = svd.v.data[i * svd.v.cols + k] / s;
            if vik == 0.0 {
                continue;
            }
            for j in 0..a.rows {
                out.data[i * a.rows + j] += vik * svd.u.data[j * svd.u.cols + k];
            }
        }
    }
    out
}

/// Eigenvalues and eigenvectors (columns) of a symmetric matrix by cyclic
/// Jacobi rotations, which give the eigenvectors to full accuracy; the
/// order is not sorted (callers use the decomposition as a whole).
pub(crate) fn sym_eig(a: &Mat) -> (Vec<f64>, Mat) {
    let n = a.rows;
    let mut m = a.clone();
    let mut v = Mat::zeros(n, n);
    for i in 0..n {
        v.data[i * n + i] = 1.0;
    }
    let total = frobenius(&m);
    if total == 0.0 || n < 2 {
        return ((0..n).map(|i| m.data[i * n + i]).collect(), v);
    }
    for _sweep in 0..100 {
        let mut off = 0.0;
        for p in 0..n {
            for q in p + 1..n {
                off += m.data[p * n + q] * m.data[p * n + q];
            }
        }
        if off.sqrt() <= 1e-17 * total {
            break;
        }
        for p in 0..n {
            for q in p + 1..n {
                let apq = m.data[p * n + q];
                if apq == 0.0 {
                    continue;
                }
                let app = m.data[p * n + p];
                let aqq = m.data[q * n + q];
                let theta = (aqq - app) / (2.0 * apq);
                let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let t = if theta == 0.0 { 1.0 } else { t };
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for k in 0..n {
                    let akp = m.data[k * n + p];
                    let akq = m.data[k * n + q];
                    m.data[k * n + p] = c * akp - s * akq;
                    m.data[k * n + q] = s * akp + c * akq;
                }
                for k in 0..n {
                    let apk = m.data[p * n + k];
                    let aqk = m.data[q * n + k];
                    m.data[p * n + k] = c * apk - s * aqk;
                    m.data[q * n + k] = s * apk + c * aqk;
                }
                for k in 0..n {
                    let vkp = v.data[k * n + p];
                    let vkq = v.data[k * n + q];
                    v.data[k * n + p] = c * vkp - s * vkq;
                    v.data[k * n + q] = s * vkp + c * vkq;
                }
            }
        }
    }
    ((0..n).map(|i| m.data[i * n + i]).collect(), v)
}

/// `f(A) x` for a symmetric `A` (its lower triangle is read): `A = Q T Q'`
/// by Householder reflections (`topsvd::tridiagonalize`), `T = U diag(l) U'`
/// by implicit QL with Wilkinson shifts, whose Givens rotations are kept
/// rather than accumulated into `U`, so `f(A) x = Q U f(l) U' Q' x` costs
/// `4 k^3 / 3` for the reduction and `O(k^2)` after it (the eigenvectors
/// themselves would cost about `6 k^3` more). Falls back to the Jacobi
/// decomposition `sym_eig` if QL does not settle in 60 sweeps per value.
pub(crate) fn sym_function_apply(a: &Mat, f: impl Fn(f64) -> f64, x: &[f64]) -> Vec<f64> {
    let k = a.rows;
    if k < 2 {
        return (0..k).map(|i| f(a.data[i * k + i]) * x[i]).collect();
    }
    let tri = crate::topsvd::tridiagonalize(a.data.clone(), k);
    let (mut d, mut e) = (tri.d.clone(), tri.e.clone());
    let mut rotations: Vec<(u32, f64, f64)> = Vec::new();
    if !implicit_ql(&mut d, &mut e, &mut rotations) {
        let (values, vectors) = sym_eig(a);
        let shrunk: Vec<f64> = at_v(&vectors, x)
            .iter()
            .zip(&values)
            .map(|(c, l)| c * f(*l))
            .collect();
        return a_v(&vectors, &shrunk);
    }
    // y = Q' x: the reflectors H_0, H_1, ... in turn.
    let mut y = x.to_vec();
    for (j, (v, beta)) in tri.reflectors.iter().enumerate() {
        if *beta == 0.0 {
            continue;
        }
        let tail = &mut y[j + 1..];
        let projection = beta * dot(v, tail);
        for (t, vi) in tail.iter_mut().zip(v) {
            *t -= projection * vi;
        }
    }
    // U' y, U = G_1 G_2 ... (G' acts on (i, i+1) as [c -s; s c]).
    for &(i, c, s) in &rotations {
        let i = i as usize;
        let (a0, a1) = (y[i], y[i + 1]);
        y[i] = c * a0 - s * a1;
        y[i + 1] = s * a0 + c * a1;
    }
    for (yi, l) in y.iter_mut().zip(&d) {
        *yi *= f(*l);
    }
    // U y: the rotations in reverse ([c s; -s c]).
    for &(i, c, s) in rotations.iter().rev() {
        let i = i as usize;
        let (a0, a1) = (y[i], y[i + 1]);
        y[i] = c * a0 + s * a1;
        y[i + 1] = -s * a0 + c * a1;
    }
    tri.apply_q(&mut y);
    y
}

/// Eigenvalues of the symmetric tridiagonal (d, e) by implicit QL with
/// Wilkinson shifts (EISPACK tql2), recording each rotation `(i, c, s)`
/// that would update the eigenvector columns i and i+1. An off-diagonal
/// value below eps times its diagonal neighbours or times the matrix norm
/// counts as zero (the second is a backward error of rounding size).
fn implicit_ql(d: &mut [f64], e: &mut Vec<f64>, rotations: &mut Vec<(u32, f64, f64)>) -> bool {
    let n = d.len();
    e.resize(n, 0.0);
    let scale = (0..n)
        .map(|i| d[i].abs() + e[i].abs() + if i > 0 { e[i - 1].abs() } else { 0.0 })
        .fold(0.0, f64::max);
    let floor = f64::EPSILON * scale;
    for l in 0..n {
        let mut iterations = 0;
        loop {
            let mut m = l;
            while m + 1 < n {
                let dd = d[m].abs() + d[m + 1].abs();
                if e[m].abs() <= f64::EPSILON * dd || e[m].abs() <= floor {
                    break;
                }
                m += 1;
            }
            if m == l {
                break;
            }
            iterations += 1;
            if iterations > 60 {
                return false;
            }
            let mut g = (d[l + 1] - d[l]) / (2.0 * e[l]);
            let mut r = g.hypot(1.0);
            g = d[m] - d[l] + e[l] / (g + r.copysign(g));
            let (mut s, mut c, mut p) = (1.0, 1.0, 0.0);
            let mut i = m;
            let mut split = false;
            while i > l {
                i -= 1;
                let f = s * e[i];
                let b = c * e[i];
                r = f.hypot(g);
                e[i + 1] = r;
                if r == 0.0 {
                    d[i + 1] -= p;
                    e[m] = 0.0;
                    split = true;
                    break;
                }
                s = f / r;
                c = g / r;
                g = d[i + 1] - p;
                r = (d[i] - g) * s + 2.0 * c * b;
                p = s * r;
                d[i + 1] = g + p;
                g = c * r - b;
                rotations.push((i as u32, c, s));
            }
            if split {
                continue;
            }
            d[l] -= p;
            e[l] = g;
            e[m] = 0.0;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn function_of_a_symmetric_matrix() {
        // f(A) x against the Jacobi decomposition, on a matrix with a
        // cluster of zero eigenvalues (rank 3 of 12) and of both signs.
        let k = 12;
        let mut b = Mat::zeros(k, 3);
        for (i, v) in b.data.iter_mut().enumerate() {
            *v = ((i * 37 % 11) as f64 - 5.0) / 3.0;
        }
        let mut a = Mat::zeros(k, k);
        let signs = [2.0, -1.0, 0.5];
        for i in 0..k {
            for j in 0..k {
                a.data[i * k + j] = (0..3).map(|c| signs[c] * b.get(i, c) * b.get(j, c)).sum();
            }
        }
        let x: Vec<f64> = (0..k).map(|i| (i as f64 * 0.7).sin()).collect();
        let f = |l: f64| 1.0 / (1.0 + 0.8 * l.abs());
        let (values, vectors) = sym_eig(&a);
        let shrunk: Vec<f64> = at_v(&vectors, &x)
            .iter()
            .zip(&values)
            .map(|(c, l)| c * f(*l))
            .collect();
        let want = a_v(&vectors, &shrunk);
        let got = sym_function_apply(&a, f, &x);
        for (g, w) in got.iter().zip(&want) {
            assert!((g - w).abs() < 1e-13, "{g} vs {w}");
        }
        let one = Mat::new(1, 1, vec![-2.0]).unwrap();
        assert_eq!(sym_function_apply(&one, f, &[3.0]), vec![f(-2.0) * 3.0]);
    }

    #[test]
    fn eig_reconstructs() {
        let a = Mat::new(3, 3, vec![4.0, 1.0, -2.0, 1.0, 2.0, 0.5, -2.0, 0.5, -3.0]).unwrap();
        let (values, vectors) = sym_eig(&a);
        for i in 0..3 {
            for j in 0..3 {
                let s: f64 = (0..3)
                    .map(|k| vectors.get(i, k) * values[k] * vectors.get(j, k))
                    .sum();
                assert!((s - a.get(i, j)).abs() < 1e-13);
            }
        }
    }

    #[test]
    fn inverse_and_cholesky() {
        let a = Mat::new(2, 2, vec![4.0, 2.0, 2.0, 3.0]).unwrap();
        let r = cholesky_upper(&a).unwrap();
        let back = matmul(&transpose(&r), &r);
        assert!(back
            .data
            .iter()
            .zip(&a.data)
            .all(|(x, y)| (x - y).abs() < 1e-14));
        let inv = guarded_inverse(&a).unwrap();
        let id = matmul(&a, &inv);
        assert!((id.get(0, 0) - 1.0).abs() < 1e-14 && id.get(0, 1).abs() < 1e-14);
        let p = pinv(&a);
        assert!(p
            .data
            .iter()
            .zip(&inv.data)
            .all(|(x, y)| (x - y).abs() < 1e-13));
        let neg = Mat::new(2, 2, vec![1.0, 2.0, 2.0, 1.0]).unwrap();
        assert!(cholesky_upper(&neg).is_none());
    }
}
