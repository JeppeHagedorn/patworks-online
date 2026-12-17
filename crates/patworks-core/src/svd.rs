//! Economy SVD by one-sided Jacobi rotations (Hestenes), preconditioned by a
//! column-pivoted Householder QR (Drmač and Veselić 2008).
//!
//! PATworks calls LAPACK through MATLAB's `svd(X, 'econ')`. There is no
//! LAPACK in the browser, so this is a self-contained replacement. One-sided
//! Jacobi works on the data (never on `X'X`, which would square the condition
//! number) and computes singular values to high relative accuracy, which
//! keeps PCA within PATworks' reference tolerances.
//!
//! For an m-by-k problem (k the smaller dimension) the QR step reduces the
//! work to Jacobi on the k-by-k factor `R'`, which also converges in far fewer
//! sweeps; singular vectors on the tall side are formed only for the leading
//! components asked for. Cost: about 2mk^2 for the QR plus a few sweeps of
//! 1.5k^3, instead of about ten sweeps of 1.5mk^2.

use crate::matrix::{dot, Mat};

pub struct Svd {
    /// m x keep left singular vectors (columns).
    pub u: Mat,
    /// All k = min(m, n) singular values, descending.
    pub s: Vec<f64>,
    /// n x keep right singular vectors (columns).
    pub v: Mat,
    /// Jacobi sweeps used.
    pub sweeps: usize,
}

/// Economy SVD `a = u * diag(s) * v'` with `k = min(rows, cols)`.
///
/// Singular vectors of numerically zero singular values (below
/// `eps * ||a||_F`) are returned as zero columns: they are arbitrary, and
/// PATworks excludes such components from T2 as well.
pub fn svd_econ(a: &Mat) -> Svd {
    svd_partial(a, a.rows.min(a.cols))
}

/// All singular values of `a`, and the singular vectors of the leading
/// `keep` of them (`keep <= min(rows, cols)`).
pub fn svd_partial(a: &Mat, keep: usize) -> Svd {
    let (m, n) = (a.rows, a.cols);
    let k = m.min(n);
    let keep = keep.min(k);
    // Columns of length `tall`: the columns of a, or of a' when a is wide.
    let (columns, tall): (Vec<Vec<f64>>, usize) = if m >= n {
        ((0..n).map(|j| a.column(j)).collect(), m)
    } else {
        ((0..m).map(|i| a.row(i).to_vec()).collect(), n)
    };
    let frobenius: f64 = columns.iter().map(|c| dot(c, c)).sum::<f64>().sqrt();
    let floor = (f64::EPSILON * frobenius) * (f64::EPSILON * frobenius);

    let (tall_vectors, s, short_vectors, sweeps) = if k < 2 {
        let (left, s, right, sweeps) = jacobi(columns, tall);
        (left[..keep].to_vec(), s, right[..keep].to_vec(), sweeps)
    } else {
        // G P = Q R. One-sided Jacobi on R': R' W = U_r S, so R = W S U_r'
        // and G = (Q W) S (P U_r)': tall side Q W, short side P U_r.
        let qr = qr_pivoted(columns, tall);
        let rows_of_r: Vec<Vec<f64>> = (0..k)
            .map(|i| {
                (0..k)
                    .map(|c| if c >= i { qr.columns[c][i] } else { 0.0 })
                    .collect()
            })
            .collect();
        let (u_r, s, w, sweeps) = jacobi(rows_of_r, k);
        let mut tall_vectors = Vec::with_capacity(keep);
        let mut short_vectors = Vec::with_capacity(keep);
        for c in 0..keep {
            if s[c] * s[c] > floor {
                tall_vectors.push(qr.apply_q(&w[c], tall));
            } else {
                tall_vectors.push(vec![0.0; tall]);
            }
            let mut short = vec![0.0; k];
            for (position, value) in u_r[c].iter().enumerate() {
                short[qr.permutation[position]] = *value;
            }
            short_vectors.push(short);
        }
        (tall_vectors, s, short_vectors, sweeps)
    };

    if m >= n {
        Svd {
            u: Mat::from_columns(m, &tall_vectors),
            s,
            v: Mat::from_columns(n, &short_vectors),
            sweeps,
        }
    } else {
        Svd {
            u: Mat::from_columns(m, &short_vectors),
            s,
            v: Mat::from_columns(n, &tall_vectors),
            sweeps,
        }
    }
}

/// Householder QR with column pivoting of `k` columns of length `m >= k`.
struct PivotedQr {
    /// The columns after the reflections: R in rows `0..=c` of column `c`.
    columns: Vec<Vec<f64>>,
    /// `permutation[j]` is the original index of the column at position `j`.
    permutation: Vec<usize>,
    /// Reflector `j`: vector on rows `j..m` and its factor `2 / (v'v)`.
    reflectors: Vec<(Vec<f64>, f64)>,
}

impl PivotedQr {
    /// `Q * [w; 0]` for a vector `w` of length k.
    fn apply_q(&self, w: &[f64], m: usize) -> Vec<f64> {
        let mut y = vec![0.0; m];
        y[..w.len()].copy_from_slice(w);
        for (j, (v, beta)) in self.reflectors.iter().enumerate().rev() {
            let segment = &mut y[j..];
            let scale = beta * dot(v, segment);
            if scale != 0.0 {
                for (target, vi) in segment.iter_mut().zip(v) {
                    *target -= scale * vi;
                }
            }
        }
        y
    }
}

fn qr_pivoted(mut g: Vec<Vec<f64>>, m: usize) -> PivotedQr {
    let k = g.len();
    let mut permutation: Vec<usize> = (0..k).collect();
    // Squared norms of the part of each column below the current row, with
    // the value at the last recomputation (to catch cancellation).
    let mut norms: Vec<f64> = g.iter().map(|c| dot(c, c)).collect();
    let mut reference = norms.clone();
    let mut reflectors = Vec::with_capacity(k);
    for j in 0..k {
        let mut pivot = j;
        for c in j + 1..k {
            if norms[c] > norms[pivot] {
                pivot = c;
            }
        }
        if pivot != j {
            g.swap(j, pivot);
            permutation.swap(j, pivot);
            norms.swap(j, pivot);
            reference.swap(j, pivot);
        }
        let x = &g[j][j..];
        let norm = dot(x, x).sqrt();
        let mut v = x.to_vec();
        let (alpha, beta) = if norm == 0.0 {
            (0.0, 0.0)
        } else {
            let alpha = if x[0] >= 0.0 { -norm } else { norm };
            v[0] -= alpha;
            let vv = dot(&v, &v);
            (alpha, if vv > 0.0 { 2.0 / vv } else { 0.0 })
        };
        g[j][j] = alpha;
        for value in &mut g[j][j + 1..m] {
            *value = 0.0;
        }
        for c in j + 1..k {
            let column = &mut g[c][j..];
            let scale = beta * dot(&v, column);
            if scale != 0.0 {
                for (target, vi) in column.iter_mut().zip(&v) {
                    *target -= scale * vi;
                }
            }
            let head = g[c][j];
            norms[c] = (norms[c] - head * head).max(0.0);
            if norms[c] <= 1e-6 * reference[c] {
                let rest = &g[c][j + 1..];
                norms[c] = dot(rest, rest);
                reference[c] = norms[c];
            }
        }
        reflectors.push((v, beta));
    }
    PivotedQr {
        columns: g,
        permutation,
        reflectors,
    }
}

/// One-sided Jacobi on `k` columns of length `m` (m >= k). Returns the
/// normalised rotated columns (left vectors), the singular values and the
/// accumulated rotations (right vectors), sorted by descending singular value.
pub(crate) fn jacobi(
    mut g: Vec<Vec<f64>>,
    m: usize,
) -> (Vec<Vec<f64>>, Vec<f64>, Vec<Vec<f64>>, usize) {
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
                if gamma.abs() <= tolerance * alpha.sqrt() * beta.sqrt() {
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
    crate::sort::sort_indices_by(&mut order, &mut |a, b| {
        values[b]
            .partial_cmp(&values[a])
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
