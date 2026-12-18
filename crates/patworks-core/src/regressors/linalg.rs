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

#[cfg(test)]
mod tests {
    use super::*;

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
