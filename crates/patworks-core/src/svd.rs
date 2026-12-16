//! Economy SVD by one-sided Jacobi rotations (Hestenes).
//!
//! PATworks calls LAPACK through MATLAB's `svd(X, 'econ')`. There is no
//! LAPACK in the browser, so this is a self-contained replacement. One-sided
//! Jacobi works on the data matrix itself (never on `X'X`, which would square
//! the condition number) and computes singular values to high relative
//! accuracy, which keeps PCA within PATworks' reference tolerances.
//!
//! Cost is O(sweeps * k^2 * m) for an m-by-k problem (k the smaller
//! dimension), fine for hundreds of samples; larger problems would want a
//! bidiagonalisation-based solver.

use crate::matrix::{dot, Mat};

pub struct Svd {
    /// m x k left singular vectors (columns).
    pub u: Mat,
    /// k singular values, descending.
    pub s: Vec<f64>,
    /// n x k right singular vectors (columns).
    pub v: Mat,
    /// Jacobi sweeps used.
    pub sweeps: usize,
}

/// Economy SVD `a = u * diag(s) * v'` with `k = min(rows, cols)`.
///
/// Singular vectors of numerically zero singular values (below
/// `eps * ||a||_F`) on the tall side are returned as zero columns: they are
/// arbitrary, and PATworks excludes such components from T2 as well.
pub fn svd_econ(a: &Mat) -> Svd {
    let (m, n) = (a.rows, a.cols);
    if m >= n {
        let columns: Vec<Vec<f64>> = (0..n).map(|j| a.column(j)).collect();
        let (left, s, right, sweeps) = jacobi(columns, m);
        Svd {
            u: Mat::from_columns(m, &left),
            s,
            v: Mat::from_columns(n, &right),
            sweeps,
        }
    } else {
        // Work on a': its columns are the rows of a.
        let columns: Vec<Vec<f64>> = (0..m).map(|i| a.row(i).to_vec()).collect();
        let (left, s, right, sweeps) = jacobi(columns, n);
        Svd {
            u: Mat::from_columns(m, &right),
            s,
            v: Mat::from_columns(n, &left),
            sweeps,
        }
    }
}

/// One-sided Jacobi on `k` columns of length `m` (m >= k). Returns the
/// normalised rotated columns (left vectors), the singular values and the
/// accumulated rotations (right vectors), sorted by descending singular value.
fn jacobi(mut g: Vec<Vec<f64>>, m: usize) -> (Vec<Vec<f64>>, Vec<f64>, Vec<Vec<f64>>, usize) {
    let k = g.len();
    let mut v: Vec<Vec<f64>> = (0..k)
        .map(|j| {
            let mut e = vec![0.0; k];
            e[j] = 1.0;
            e
        })
        .collect();
    let frobenius: f64 = g.iter().map(|c| dot(c, c)).sum::<f64>().sqrt();
    // Columns below this squared norm are numerically zero: rotating them
    // against each other only shuffles rounding noise and never converges.
    let floor = (f64::EPSILON * frobenius) * (f64::EPSILON * frobenius);
    let tolerance = f64::EPSILON;
    let max_sweeps = 60;
    let mut sweeps = 0;

    for sweep in 0..max_sweeps {
        sweeps = sweep + 1;
        let mut norms: Vec<f64> = g.iter().map(|c| dot(c, c)).collect();
        let mut rotated = false;
        for i in 0..k.saturating_sub(1) {
            for j in i + 1..k {
                let (alpha, beta) = (norms[i], norms[j]);
                if alpha <= floor || beta <= floor {
                    continue;
                }
                let gamma = dot(&g[i], &g[j]);
                if gamma.abs() <= tolerance * (alpha * beta).sqrt() {
                    continue;
                }
                rotated = true;
                let zeta = (beta - alpha) / (2.0 * gamma);
                let t = if zeta == 0.0 {
                    1.0
                } else {
                    zeta.signum() / (zeta.abs() + (1.0 + zeta * zeta).sqrt())
                };
                let c = 1.0 / (1.0 + t * t).sqrt();
                let s = c * t;
                let (head, tail) = g.split_at_mut(j);
                rotate(&mut head[i], &mut tail[0], c, s);
                let (head, tail) = v.split_at_mut(j);
                rotate(&mut head[i], &mut tail[0], c, s);
                norms[i] = alpha - t * gamma;
                norms[j] = beta + t * gamma;
            }
        }
        if !rotated {
            break;
        }
    }

    let values: Vec<f64> = g.iter().map(|c| dot(c, c).sqrt()).collect();
    let mut order: Vec<usize> = (0..k).collect();
    order.sort_by(|a, b| {
        values[*b]
            .partial_cmp(&values[*a])
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut left = Vec::with_capacity(k);
    let mut singular = Vec::with_capacity(k);
    let mut right = Vec::with_capacity(k);
    for &index in &order {
        let value = values[index];
        let column = if value * value > floor {
            g[index].iter().map(|x| x / value).collect()
        } else {
            vec![0.0; m]
        };
        left.push(column);
        singular.push(value);
        right.push(std::mem::take(&mut v[index]));
    }
    (left, singular, right, sweeps)
}

#[inline]
fn rotate(a: &mut [f64], b: &mut [f64], c: f64, s: f64) {
    for (x, y) in a.iter_mut().zip(b.iter_mut()) {
        let (xi, yi) = (*x, *y);
        *x = c * xi - s * yi;
        *y = s * xi + c * yi;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn check(a: &Mat) {
        let svd = svd_econ(a);
        let k = a.rows.min(a.cols);
        assert_eq!(svd.s.len(), k);
        for w in svd.s.windows(2) {
            assert!(w[0] >= w[1]);
        }
        // Reconstruction.
        for i in 0..a.rows {
            for j in 0..a.cols {
                let value: f64 = (0..k)
                    .map(|c| svd.u.get(i, c) * svd.s[c] * svd.v.get(j, c))
                    .sum();
                assert!(
                    (value - a.get(i, j)).abs() < 1e-13,
                    "reconstruction at ({i},{j})"
                );
            }
        }
        // Orthonormal singular vectors.
        for c in 0..k {
            for d in 0..k {
                let expected = if c == d { 1.0 } else { 0.0 };
                assert!((dot(&svd.u.column(c), &svd.u.column(d)) - expected).abs() < 1e-13);
                assert!((dot(&svd.v.column(c), &svd.v.column(d)) - expected).abs() < 1e-13);
            }
        }
    }

    #[test]
    fn tall_wide_and_square() {
        check(&pseudo_random(12, 5, 1));
        check(&pseudo_random(5, 12, 2));
        check(&pseudo_random(7, 7, 3));
    }

    #[test]
    fn known_singular_values() {
        // [[3,0],[0,4],[0,0]] has singular values 4 and 3.
        let a = Mat::new(3, 2, vec![3.0, 0.0, 0.0, 4.0, 0.0, 0.0]).unwrap();
        let svd = svd_econ(&a);
        assert!((svd.s[0] - 4.0).abs() < 1e-15 && (svd.s[1] - 3.0).abs() < 1e-15);
    }

    #[test]
    fn rank_deficient_input_terminates_with_zero_vector() {
        // Rank 1: the second singular value is zero.
        let a = Mat::new(3, 2, vec![1.0, 2.0, 2.0, 4.0, 3.0, 6.0]).unwrap();
        let svd = svd_econ(&a);
        assert!(svd.sweeps < 10);
        assert!(svd.s[1] < 1e-14 * svd.s[0]);
        assert!((svd.s[0] - (14.0f64 * 5.0).sqrt()).abs() < 1e-13);
    }
}
