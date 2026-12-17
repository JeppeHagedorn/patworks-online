//! The Whittaker system `(W + lambda D'D) z = W x` (Eilers 2003), with `D`
//! the second-difference matrix: a symmetric pentadiagonal matrix, factored
//! and solved here in O(p) without any p-by-p matrix, and the diagonal of its
//! inverse for the smoother's hat matrix.
//!
//! PATworks solves it in two ways (`+preprocessing/+internal/solveWhittaker.m`,
//! `factorWhittaker.m`), chosen by the steps' `Solver` option:
//!
//! - "banded": `chol(A, 'lower')`, and `patworks:preprocessing:SingularSystem`
//!   when `chol` reports that `A` is not positive definite.
//!   [`Method::Cholesky`] factors the band (no fill outside it) as
//!   `A = L D L'` with unit `L`: the Cholesky factor is `L sqrt(D)`, its
//!   pivots are the `d_i`, and it fails the same way when one is not
//!   positive or is NaN. The square-root-free form is used for speed (the
//!   reweighted baselines factor every iteration); it rounds differently
//!   from `chol` only in the last bits. On a positive definite system that
//!   is all it changes; on a singular or nearly singular one (AsLS with
//!   Asymmetry 0 or 1 gives weight 0 to every point on one side) the last
//!   bits decide whether a pivot comes out as a tiny positive number or as
//!   zero or less, so whether such a system is refused depends on rounding,
//!   here as in MATLAB (whose sparse `chol` is CHOLMOD, with its own order
//!   of operations).
//! - "sparse": `A \ rhs` or `lu(A)`, with no check: a singular or
//!   indefinite system gives whatever numbers the elimination produces
//!   (MATLAB warns). They are non-finite only when a pivot is exactly zero;
//!   many exactly singular systems give arbitrary finite numbers, which
//!   differ between LU codes (SciPy's `splu` and LAPACK's `dgbsv` disagree
//!   on them too).
//!   [`Method::Lu`] is Gaussian elimination with partial pivoting on the band
//!   (the band LU of LAPACK `dgbtrf`: lower bandwidth 2, upper 4 after
//!   pivoting), likewise without a check.
//!
//! The bandwidth is fixed at 2 because PATworks' penalty is always the
//! second difference (`whittakerPenalty.m`); the loops are written out for
//! it, which matters because the reweighted baselines factor the system
//! every iteration.
//!
//! [`WhittakerFactor::inverse_diagonal`] is `bandedSelectedInverse.m`'s
//! recursion (Takahashi, Fagan and Chin 1973; Hutchinson and de Hoog 1985)
//! on the `L D L'` factor: the band of `A^-1` from the last row up, in O(p).

use crate::error::{Error, Result};

/// How to factor the system (PATworks' `Solver` "banded" or "sparse").
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Method {
    Cholesky,
    Lu,
}

/// `lambda * D'D` for the `(n - 2)`-by-`n` second-difference matrix `D`
/// (PATworks `whittakerPenalty`, zero when `n < 3`), by its lower diagonals:
/// `d0[i] = A(i, i)`, `d1[i] = A(i, i - 1)`, `d2[i] = A(i, i - 2)` (zero
/// where `i` is too small).
#[derive(Clone, Debug, PartialEq)]
pub struct Penalty {
    pub d0: Vec<f64>,
    pub d1: Vec<f64>,
    pub d2: Vec<f64>,
}

impl Penalty {
    pub fn second_difference(n: usize, lambda: f64) -> Penalty {
        let mut p = [vec![0.0; n], vec![0.0; n], vec![0.0; n]];
        if n >= 3 {
            // Row k of D is 1, -2, 1 at columns k, k+1, k+2: add its outer product.
            let row = [1.0, -2.0, 1.0];
            for k in 0..n - 2 {
                for (a, ra) in row.iter().enumerate() {
                    for (c, rc) in row.iter().enumerate().take(a + 1) {
                        p[a - c][k + a] += ra * rc;
                    }
                }
            }
        }
        // lambda times the integer entries, as `lambda * penalty` in PATworks.
        let [d0, d1, d2] = p.map(|d| d.into_iter().map(|v| lambda * v).collect());
        Penalty { d0, d1, d2 }
    }

    pub fn n(&self) -> usize {
        self.d0.len()
    }
}

fn singular() -> Error {
    Error::new(
        "patworks:preprocessing:SingularSystem",
        "The weighted Whittaker system is not positive definite.",
    )
}

/// Width of a row of the pivoted band LU: columns `i - 2 ..= i + 4`.
const LU_WIDTH: usize = 7;

/// A factored Whittaker system, reusable across weights of one width.
#[derive(Clone, Debug, PartialEq)]
pub struct WhittakerFactor {
    method: Method,
    n: usize,
    /// Cholesky (`L D L'`): `d_i`, `1 / d_i`, `L(i, i - 1)`, `L(i, i - 2)`.
    d: Vec<f64>,
    inv_d: Vec<f64>,
    l1: Vec<f64>,
    l2: Vec<f64>,
    /// LU: rows of `U` (and the rows still to eliminate) over columns
    /// `i - 2 ..= i + 4`, the multipliers of each step and the pivot rows.
    lu: Vec<f64>,
    multipliers: Vec<[f64; 2]>,
    pivots: Vec<usize>,
}

impl WhittakerFactor {
    pub fn new(method: Method, n: usize) -> WhittakerFactor {
        let (chol, lu) = match method {
            Method::Cholesky => (n, 0),
            Method::Lu => (0, n),
        };
        WhittakerFactor {
            method,
            n,
            d: vec![0.0; chol],
            inv_d: vec![0.0; chol],
            l1: vec![0.0; chol],
            l2: vec![0.0; chol],
            lu: vec![0.0; lu * LU_WIDTH],
            multipliers: vec![[0.0; 2]; lu],
            pivots: vec![0; lu],
        }
    }

    pub fn n(&self) -> usize {
        self.n
    }

    /// Factor `penalty + diag(weights)`. Cholesky: `SingularSystem` when a
    /// pivot is not positive (MATLAB `chol`'s failure). LU: never fails.
    pub fn factor(&mut self, penalty: &Penalty, weights: &[f64]) -> Result<()> {
        match self.method {
            Method::Cholesky => self.factor_cholesky(penalty, weights),
            Method::Lu => {
                self.factor_lu(penalty, weights);
                Ok(())
            }
        }
    }

    fn factor_cholesky(&mut self, penalty: &Penalty, weights: &[f64]) -> Result<()> {
        let (a0, a1, a2) = (&penalty.d0, &penalty.d1, &penalty.d2);
        // d[i - 1], d[i - 2], 1/d[i - 1], 1/d[i - 2], L(i - 1, i - 2).
        let (mut dm1, mut dm2, mut im1, mut im2, mut lm1) = (0.0, 0.0, 0.0, 0.0, 0.0);
        for i in 0..self.n {
            let l2 = if i >= 2 { a2[i] * im2 } else { 0.0 };
            let l1 = if i >= 1 {
                (a1[i] - l2 * dm2 * lm1) * im1
            } else {
                0.0
            };
            let pivot = a0[i] + weights[i] - l1 * l1 * dm1 - l2 * l2 * dm2;
            if pivot.is_nan() || pivot <= 0.0 {
                return Err(singular());
            }
            let inv = 1.0 / pivot;
            self.d[i] = pivot;
            self.inv_d[i] = inv;
            self.l1[i] = l1;
            self.l2[i] = l2;
            (dm2, dm1, im2, im1, lm1) = (dm1, pivot, im1, inv, l1);
        }
        Ok(())
    }

    /// Index of `A(row position i, column c)` in the LU storage.
    fn at(i: usize, c: usize) -> usize {
        i * LU_WIDTH + (c + 2 - i)
    }

    fn factor_lu(&mut self, penalty: &Penalty, weights: &[f64]) {
        let n = self.n;
        self.lu.iter_mut().for_each(|v| *v = 0.0);
        for i in 0..n {
            self.lu[Self::at(i, i)] = penalty.d0[i] + weights[i];
            for (d, diagonal) in [(1, &penalty.d1), (2, &penalty.d2)] {
                if i >= d {
                    self.lu[Self::at(i, i - d)] = diagonal[i];
                    self.lu[Self::at(i - d, i)] = diagonal[i];
                }
            }
        }
        for k in 0..n {
            let last = (k + 2).min(n - 1);
            let right = (k + 4).min(n - 1);
            let mut pivot = k;
            for r in k + 1..=last {
                if self.lu[Self::at(r, k)].abs() > self.lu[Self::at(pivot, k)].abs() {
                    pivot = r;
                }
            }
            self.pivots[k] = pivot;
            if pivot != k {
                for c in k..=right {
                    self.lu.swap(Self::at(k, c), Self::at(pivot, c));
                }
            }
            let diagonal = self.lu[Self::at(k, k)];
            for r in k + 1..=last {
                // An exactly zero pivot gives Inf/NaN, as MATLAB's `\` does.
                let m = self.lu[Self::at(r, k)] / diagonal;
                self.multipliers[k][r - k - 1] = m;
                self.lu[Self::at(r, k)] = 0.0;
                for c in k + 1..=right {
                    let u = self.lu[Self::at(k, c)];
                    self.lu[Self::at(r, c)] -= m * u;
                }
            }
        }
    }

    /// Solve `A z = rhs` in place.
    pub fn solve_in_place(&self, x: &mut [f64]) {
        let n = self.n;
        match self.method {
            Method::Cholesky => {
                let (inv_d, l1, l2) = (&self.inv_d, &self.l1, &self.l2);
                // L y = rhs, then y / d.
                let (mut y1, mut y2) = (0.0, 0.0); // y[i - 1], y[i - 2]
                for i in 0..n {
                    let y = x[i] - l1[i] * y1 - l2[i] * y2;
                    x[i] = y * inv_d[i];
                    y2 = y1;
                    y1 = y;
                }
                // L' z = D^-1 y.
                let (mut z1, mut z2) = (0.0, 0.0); // z[i + 1], z[i + 2]
                for i in (0..n).rev() {
                    let below1 = if i + 1 < n { l1[i + 1] } else { 0.0 };
                    let below2 = if i + 2 < n { l2[i + 2] } else { 0.0 };
                    let z = x[i] - below1 * z1 - below2 * z2;
                    x[i] = z;
                    z2 = z1;
                    z1 = z;
                }
            }
            Method::Lu => {
                for k in 0..n {
                    x.swap(k, self.pivots[k]);
                    let xk = x[k];
                    for (e, m) in self.multipliers[k].iter().enumerate() {
                        if k + 1 + e < n {
                            x[k + 1 + e] -= m * xk;
                        }
                    }
                }
                for k in (0..n).rev() {
                    let right = (k + 4).min(n - 1);
                    let mut sum = x[k];
                    for (c, xc) in x.iter().enumerate().take(right + 1).skip(k + 1) {
                        sum -= self.lu[Self::at(k, c)] * xc;
                    }
                    x[k] = sum / self.lu[Self::at(k, k)];
                }
            }
        }
    }

    /// The diagonal of `A^-1` from the `L D L'` factor (PATworks
    /// `bandedSelectedInverse(L, 2)`'s recursion, with `1 / d_i` for
    /// `1 / L(i, i)^2`); `None` for an LU factor.
    pub fn inverse_diagonal(&self) -> Option<Vec<f64>> {
        if self.method != Method::Cholesky {
            return None;
        }
        let n = self.n;
        // L(i + e, i) for e = 1, 2.
        let below = |i: usize, e: usize| -> f64 {
            if e == 1 {
                self.l1[i + 1]
            } else {
                self.l2[i + 2]
            }
        };
        // z[i][d] = inv(A)(i + d, i).
        let mut z = vec![[0.0f64; 3]; n];
        for i in (0..n).rev() {
            let kmax = 2.min(n - 1 - i);
            for d in (1..=kmax).rev() {
                let j = i + d;
                let mut total = 0.0;
                for e in 1..=kmax {
                    let k = i + e;
                    let value = if j >= k { z[k][j - k] } else { z[j][k - j] };
                    total += value * below(i, e);
                }
                z[i][d] = -total;
            }
            let total: f64 = (1..=kmax).map(|e| z[i][e] * below(i, e)).sum();
            z[i][0] = self.inv_d[i] - total;
        }
        Some(z.into_iter().map(|row| row[0]).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dense(p: &Penalty, w: &[f64]) -> Vec<Vec<f64>> {
        let n = p.n();
        let mut m = vec![vec![0.0; n]; n];
        for i in 0..n {
            m[i][i] = p.d0[i] + w[i];
            if i >= 1 {
                m[i][i - 1] = p.d1[i];
                m[i - 1][i] = p.d1[i];
            }
            if i >= 2 {
                m[i][i - 2] = p.d2[i];
                m[i - 2][i] = p.d2[i];
            }
        }
        m
    }

    fn inverse(mut m: Vec<Vec<f64>>) -> Vec<Vec<f64>> {
        let n = m.len();
        let mut inv: Vec<Vec<f64>> = (0..n)
            .map(|i| (0..n).map(|j| f64::from(i == j)).collect())
            .collect();
        for c in 0..n {
            let pivot = (c..n)
                .max_by(|a, b| m[*a][c].abs().total_cmp(&m[*b][c].abs()))
                .unwrap();
            m.swap(c, pivot);
            inv.swap(c, pivot);
            let p = m[c][c];
            m[c].iter_mut().for_each(|v| *v /= p);
            inv[c].iter_mut().for_each(|v| *v /= p);
            let (mrow, irow) = (m[c].clone(), inv[c].clone());
            for r in (0..n).filter(|r| *r != c) {
                let f = m[r][c];
                m[r].iter_mut().zip(&mrow).for_each(|(v, q)| *v -= f * q);
                inv[r].iter_mut().zip(&irow).for_each(|(v, q)| *v -= f * q);
            }
        }
        inv
    }

    #[test]
    fn penalty_is_d_transpose_d() {
        for n in [0, 1, 2, 3, 4, 7] {
            let p = Penalty::second_difference(n, 1.0);
            let m = dense(&p, &vec![0.0; n]);
            for (i, row) in m.iter().enumerate() {
                for (j, entry) in row.iter().enumerate() {
                    let mut expected = 0.0;
                    for k in 0..n.saturating_sub(2) {
                        let d = |c: usize| match c.wrapping_sub(k) {
                            0 => 1.0,
                            1 => -2.0,
                            2 => 1.0,
                            _ => 0.0,
                        };
                        expected += d(i) * d(j);
                    }
                    assert_eq!(*entry, expected, "n {n} ({i}, {j})");
                }
            }
        }
    }

    #[test]
    fn both_methods_solve_and_cholesky_inverts_like_a_dense_computation() {
        // FiltersTest: (I + D'D) \ [0 1 0]' = [2 3 2]'/7.
        for method in [Method::Cholesky, Method::Lu] {
            let mut f = WhittakerFactor::new(method, 3);
            f.factor(&Penalty::second_difference(3, 1.0), &[1.0; 3])
                .unwrap();
            let mut x = vec![0.0, 1.0, 0.0];
            f.solve_in_place(&mut x);
            for (v, e) in x.iter().zip([2.0 / 7.0, 3.0 / 7.0, 2.0 / 7.0]) {
                assert!((v - e).abs() < 1e-15, "{method:?}");
            }
        }
        // SmoothingExtensionsTest: the inverse's diagonal against Gauss-Jordan,
        // and both methods against the dense inverse.
        let n = 40;
        let w: Vec<f64> = (0..n)
            .map(|i| 0.2 + 1.3 * i as f64 / (n - 1) as f64)
            .collect();
        let penalty = Penalty::second_difference(n, 10.0);
        let inv = inverse(dense(&penalty, &w));
        let rhs: Vec<f64> = (0..n).map(|i| (i as f64 * 0.37).sin()).collect();
        for method in [Method::Cholesky, Method::Lu] {
            let mut f = WhittakerFactor::new(method, n);
            f.factor(&penalty, &w).unwrap();
            let mut x = rhs.clone();
            f.solve_in_place(&mut x);
            for (i, v) in x.iter().enumerate() {
                let e: f64 = (0..n).map(|j| inv[i][j] * rhs[j]).sum();
                assert!((v - e).abs() < 1e-12, "{method:?} {i}");
            }
            if method == Method::Cholesky {
                let diagonal = f.inverse_diagonal().unwrap();
                for (i, d) in diagonal.iter().enumerate() {
                    assert!((d - inv[i][i]).abs() < 1e-12, "({i})");
                }
            } else {
                assert!(f.inverse_diagonal().is_none());
            }
        }
    }

    #[test]
    fn a_semidefinite_system_fails_cholesky_but_not_lu() {
        // D'D alone (all weights zero) has the straight lines as null space.
        let penalty = Penalty::second_difference(6, 1.0);
        let mut chol = WhittakerFactor::new(Method::Cholesky, 6);
        let error = chol.factor(&penalty, &[0.0; 6]).unwrap_err();
        assert_eq!(error.id, "patworks:preprocessing:SingularSystem");
        let mut zero = WhittakerFactor::new(Method::Cholesky, 2);
        assert!(zero
            .factor(&Penalty::second_difference(2, 1e4), &[1.0, 0.0])
            .is_err());
        // LU: numbers (here non-finite), no error, as MATLAB's `\`.
        let mut lu = WhittakerFactor::new(Method::Lu, 2);
        lu.factor(&Penalty::second_difference(2, 1e4), &[1.0, 0.0])
            .unwrap();
        let mut x = vec![1.0, 0.0];
        lu.solve_in_place(&mut x);
        assert!(x.iter().any(|v| !v.is_finite()));
    }

    #[test]
    fn lu_pivots_where_cholesky_refuses_an_indefinite_system() {
        // A symmetric indefinite pentadiagonal matrix: Cholesky refuses it,
        // pivoted LU solves it as a dense solve does.
        let n = 9;
        let penalty = Penalty::second_difference(n, 1.0);
        let w: Vec<f64> = (0..n)
            .map(|i| if i % 2 == 0 { -7.0 } else { 0.5 })
            .collect();
        let inv = inverse(dense(&penalty, &w));
        let mut chol = WhittakerFactor::new(Method::Cholesky, n);
        assert!(chol.factor(&penalty, &w).is_err());
        let mut lu = WhittakerFactor::new(Method::Lu, n);
        lu.factor(&penalty, &w).unwrap();
        let rhs: Vec<f64> = (0..n).map(|i| 1.0 + i as f64).collect();
        let mut x = rhs.clone();
        lu.solve_in_place(&mut x);
        for (i, v) in x.iter().enumerate() {
            let e: f64 = (0..n).map(|j| inv[i][j] * rhs[j]).sum();
            assert!((v - e).abs() < 1e-10 * (1.0 + e.abs()), "{i}: {v} vs {e}");
        }
    }
}
