//! Householder QR of a small, tall design matrix (m x k, m >= k), for the
//! least-squares fits inside preprocessing steps: MSC's two-column
//! regression, polynomial baselines, Savitzky-Golay coefficients and its
//! "interp" ends. MATLAB's `\` and `pinv` solve these with LAPACK QR; this
//! is the same factorisation without column pivoting (every design here has
//! full column rank, which `rank` checks).

use crate::matrix::dot;

#[derive(Clone, Debug)]
pub struct Qr {
    m: usize,
    k: usize,
    /// Householder vectors, v_j of length m - j.
    vectors: Vec<Vec<f64>>,
    betas: Vec<f64>,
    /// R by rows: r[i][j] for j >= i.
    r: Vec<Vec<f64>>,
    /// Frobenius norm of the design, for the rank tolerance.
    norm: f64,
}

impl Qr {
    /// Factor the design given by its `k` columns, each of length `m >= k`.
    pub fn new(columns: &[Vec<f64>]) -> Qr {
        let k = columns.len();
        let m = columns.first().map_or(0, Vec::len);
        assert!(
            m >= k,
            "least squares needs at least as many rows as columns"
        );
        let norm = columns.iter().map(|c| dot(c, c)).sum::<f64>().sqrt();
        let mut a: Vec<Vec<f64>> = columns.to_vec();
        let mut vectors = Vec::with_capacity(k);
        let mut betas = Vec::with_capacity(k);
        let mut r = vec![vec![0.0; k]; k];
        for j in 0..k {
            let x = &a[j][j..];
            let norm = dot(x, x).sqrt();
            let mut v = x.to_vec();
            let beta;
            if norm == 0.0 {
                beta = 0.0;
                r[j][j] = 0.0;
            } else {
                let alpha = if x[0] > 0.0 { -norm } else { norm };
                v[0] -= alpha;
                beta = 2.0 / dot(&v, &v);
                r[j][j] = alpha;
            }
            for c in j + 1..k {
                let tail = &mut a[c][j..];
                let projection = beta * dot(&v, tail);
                for (t, vi) in tail.iter_mut().zip(&v) {
                    *t -= projection * vi;
                }
                r[j][c] = a[c][j];
            }
            vectors.push(v);
            betas.push(beta);
        }
        Qr {
            m,
            k,
            vectors,
            betas,
            r,
            norm,
        }
    }

    /// Numerical rank: diagonal entries of R above `max(m, k) * eps * ||A||_F`
    /// (MATLAB's `rank` tolerance, with the Frobenius norm for the largest
    /// singular value: without pivoting, max|R_ii| can sit far below ||A||).
    pub fn rank(&self) -> usize {
        let tolerance = self.m.max(self.k) as f64 * f64::EPSILON * self.norm;
        (0..self.k)
            .filter(|&i| self.r[i][i].abs() > tolerance)
            .count()
    }

    /// R (k x k, upper triangular) by rows, as one row-major vector.
    pub fn r_by_rows(&self) -> Vec<f64> {
        self.r.concat()
    }

    /// b <- Q' b.
    fn apply_qt(&self, b: &mut [f64]) {
        for (j, (v, beta)) in self.vectors.iter().zip(&self.betas).enumerate() {
            let tail = &mut b[j..];
            let projection = beta * dot(v, tail);
            for (t, vi) in tail.iter_mut().zip(v) {
                *t -= projection * vi;
            }
        }
    }

    /// b <- Q b. (Inlined, so that the modules with one caller hold no function more.)
    #[inline(always)]
    pub(crate) fn apply_q(&self, b: &mut [f64]) {
        for (j, (v, beta)) in self.vectors.iter().zip(&self.betas).enumerate().rev() {
            let tail = &mut b[j..];
            let projection = beta * dot(v, tail);
            for (t, vi) in tail.iter_mut().zip(v) {
                *t -= projection * vi;
            }
        }
    }

    /// The columns of the economy Q (m x k), which are orthonormal also where
    /// the design has less than full rank.
    pub fn q_columns(&self) -> Vec<Vec<f64>> {
        (0..self.k)
            .map(|j| {
                let mut column = vec![0.0; self.m];
                column[j] = 1.0;
                self.apply_q(&mut column);
                column
            })
            .collect()
    }

    /// Least-squares coefficients (length k) of the right-hand side `b` (length m).
    pub fn solve(&self, b: &[f64]) -> Vec<f64> {
        let mut work = b.to_vec();
        self.apply_qt(&mut work);
        let mut x = vec![0.0; self.k];
        for i in (0..self.k).rev() {
            let mut value = work[i];
            for c in i + 1..self.k {
                value -= self.r[i][c] * x[c];
            }
            x[i] = value / self.r[i][i];
        }
        x
    }

    /// The minimum-norm solution h (length m) of `A' h = e` (e of length k),
    /// that is `pinv(A') * e = Q R^-T e`.
    pub fn min_norm_transposed(&self, e: &[f64]) -> Vec<f64> {
        let mut z = vec![0.0; self.m];
        for i in 0..self.k {
            let mut value = e[i];
            for c in 0..i {
                value -= self.r[c][i] * z[c];
            }
            z[i] = value / self.r[i][i];
        }
        self.apply_q(&mut z);
        z
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solves_an_overdetermined_line_fit() {
        // y = 2 + 3 t at t = 0..4, exactly.
        let t: Vec<f64> = (0..5).map(f64::from).collect();
        let qr = Qr::new(&[vec![1.0; 5], t.clone()]);
        let y: Vec<f64> = t.iter().map(|t| 2.0 + 3.0 * t).collect();
        let x = qr.solve(&y);
        assert!((x[0] - 2.0).abs() < 1e-14 && (x[1] - 3.0).abs() < 1e-14);
        assert_eq!(qr.rank(), 2);
        assert_eq!(Qr::new(&[vec![1.0; 5], vec![2.0; 5]]).rank(), 1);
        // A small first column (the review's MSC case): still rank 1.
        assert_eq!(
            Qr::new(&[vec![0.1, 0.1, 0.0, 0.0, 0.0], vec![1.0, 1.0, 0.0, 0.0, 0.0]]).rank(),
            1
        );
        assert_eq!(Qr::new(&[vec![0.1; 8], vec![1.0; 8]]).rank(), 1);
    }

    #[test]
    fn q_is_orthonormal_and_q_times_r_is_the_design() {
        let columns = [vec![1.0, 2.0, 2.0, 0.5], vec![3.0, -1.0, 4.0, 1.5]];
        let qr = Qr::new(&columns);
        let (q, r) = (qr.q_columns(), qr.r_by_rows());
        for a in 0..2 {
            for b in 0..2 {
                let want = if a == b { 1.0 } else { 0.0 };
                assert!((dot(&q[a], &q[b]) - want).abs() < 1e-15);
            }
            for i in 0..4 {
                let value: f64 = (0..=a).map(|k| q[k][i] * r[k * 2 + a]).sum();
                assert!((value - columns[a][i]).abs() < 4e-15);
            }
        }
        // Two columns in one direction: the second is orthonormal all the same.
        let q = Qr::new(&[vec![1.0, 0.0, 0.0], vec![2.0, 0.0, 0.0]]).q_columns();
        assert!(dot(&q[0], &q[1]).abs() < 1e-15 && (dot(&q[1], &q[1]) - 1.0).abs() < 1e-15);
    }

    #[test]
    fn minimum_norm_solution_of_the_transposed_system() {
        // A' h = e with A = [1 1 1]' (k = 1): h = e / 3 in every entry.
        let qr = Qr::new(&[vec![1.0; 3]]);
        let h = qr.min_norm_transposed(&[1.0]);
        assert!(h.iter().all(|v| (v - 1.0 / 3.0).abs() < 1e-15));
        // Savitzky-Golay window 5, order 2, smoothing: (-3 12 17 12 -3) / 35.
        let offsets: Vec<f64> = (-2..=2).map(f64::from).collect();
        let qr = Qr::new(&[
            vec![1.0; 5],
            offsets.clone(),
            offsets.iter().map(|o| o * o).collect(),
        ]);
        let h = qr.min_norm_transposed(&[1.0, 0.0, 0.0]);
        for (got, want) in h.iter().zip([-3.0, 12.0, 17.0, 12.0, -3.0]) {
            assert!((got - want / 35.0).abs() < 1e-15);
        }
    }
}
