//! Banded symmetric positive definite systems: the Whittaker smoother's
//! `(W + lambda * D'D) z = W x` (Eilers 2003), with `D` the second-difference
//! matrix, and the band of its inverse for the smoother's hat-matrix
//! diagonal.
//!
//! PATworks factors the sparse system with MATLAB's `chol(A, 'lower')`
//! (`+preprocessing/+internal/solveWhittaker.m`, `factorWhittaker.m`) and
//! fails with `patworks:preprocessing:SingularSystem` when `chol` reports a
//! matrix that is not positive definite. This is the same factorisation,
//! `A = L L'`, written for a band: `L` keeps the lower bandwidth `b` of `A`
//! (no fill outside the band), so factoring costs O(n b^2) and each solve
//! O(n b), with no n-by-n matrix. A pivot that is not positive (or NaN)
//! fails as `chol` does.
//!
//! [`BandedCholesky::selected_inverse`] ports `bandedSelectedInverse.m`
//! (Takahashi, Fagan and Chin 1973; Hutchinson and de Hoog 1985): the
//! entries of `A^-1` within the band, from the last row up, in O(n b^2).

use crate::error::{Error, Result};

/// A symmetric band matrix, stored by rows of its lower band:
/// `band[i * (b + 1) + d] = A(i, i - d)` for `d = 0..=b` (zero where
/// `i < d`).
#[derive(Clone, Debug, PartialEq)]
pub struct SymBand {
    pub n: usize,
    pub b: usize,
    pub band: Vec<f64>,
}

impl SymBand {
    pub fn zeros(n: usize, b: usize) -> SymBand {
        SymBand {
            n,
            b,
            band: vec![0.0; n * (b + 1)],
        }
    }

    /// `A(i, i - d)`.
    pub fn get(&self, i: usize, d: usize) -> f64 {
        self.band[i * (self.b + 1) + d]
    }

    /// `D'D` for the `(n - 2)`-by-`n` second-difference matrix `D`
    /// (PATworks `whittakerPenalty`); the zero matrix when `n < 3`.
    pub fn second_difference_penalty(n: usize) -> SymBand {
        let mut penalty = SymBand::zeros(n, 2);
        if n < 3 {
            return penalty;
        }
        // Row k of D is 1, -2, 1 at columns k, k+1, k+2: add its outer product.
        let row = [1.0, -2.0, 1.0];
        for k in 0..n - 2 {
            for (a, ra) in row.iter().enumerate() {
                for (c, rc) in row.iter().enumerate().take(a + 1) {
                    penalty.band[(k + a) * 3 + (a - c)] += ra * rc;
                }
            }
        }
        penalty
    }

    /// `lambda * self + diag(weights)`, in that order of operations (as
    /// `lambda * penalty + spdiags(w)` in PATworks).
    pub fn scaled_plus_diagonal(&self, lambda: f64, weights: &[f64]) -> SymBand {
        let mut out = SymBand {
            n: self.n,
            b: self.b,
            band: self.band.iter().map(|v| lambda * v).collect(),
        };
        for (i, w) in weights.iter().enumerate() {
            out.band[i * (self.b + 1)] += w;
        }
        out
    }
}

/// The lower Cholesky factor of a symmetric positive definite band matrix.
#[derive(Clone, Debug, PartialEq)]
pub struct BandedCholesky {
    /// `L` in the same band layout as [`SymBand`]: `L(i, i - d)`.
    factor: SymBand,
}

fn singular() -> Error {
    Error::new(
        "patworks:preprocessing:SingularSystem",
        "The weighted Whittaker system is not positive definite.",
    )
}

impl BandedCholesky {
    /// Factor `a = L L'`; `SingularSystem` when a pivot is not positive.
    pub fn new(a: &SymBand) -> Result<BandedCholesky> {
        let (n, b) = (a.n, a.b);
        let w = b + 1;
        let mut l = vec![0.0; n * w];
        for i in 0..n {
            // Entries L(i, j) for j = i - b ..= i, left to right.
            let first = i.saturating_sub(b);
            for j in first..=i {
                let mut sum = a.band[i * w + (i - j)];
                // Subtract sum_k L(i, k) L(j, k) over k in the band of both rows.
                let start = i.saturating_sub(b).max(j.saturating_sub(b));
                for k in start..j {
                    sum -= l[i * w + (i - k)] * l[j * w + (j - k)];
                }
                if j == i {
                    if sum.is_nan() || sum <= 0.0 {
                        return Err(singular());
                    }
                    l[i * w] = sum.sqrt();
                } else {
                    l[i * w + (i - j)] = sum / l[j * w];
                }
            }
        }
        Ok(BandedCholesky {
            factor: SymBand { n, b, band: l },
        })
    }

    pub fn n(&self) -> usize {
        self.factor.n
    }

    /// Solve `A z = rhs` in place: `L y = rhs`, then `L' z = y`.
    pub fn solve_in_place(&self, x: &mut [f64]) {
        let (n, b) = (self.factor.n, self.factor.b);
        let w = b + 1;
        let l = &self.factor.band;
        for i in 0..n {
            let mut sum = x[i];
            for k in i.saturating_sub(b)..i {
                sum -= l[i * w + (i - k)] * x[k];
            }
            x[i] = sum / l[i * w];
        }
        for i in (0..n).rev() {
            let mut sum = x[i];
            for k in i + 1..n.min(i + w) {
                sum -= l[k * w + (k - i)] * x[k];
            }
            x[i] = sum / l[i * w];
        }
    }

    /// The entries of `A^-1` within the band: `out[i * (b + 1) + d] =
    /// inv(A)(i + d, i)`, zero past the end (PATworks
    /// `bandedSelectedInverse(L, b)`, same recursion and order).
    pub fn selected_inverse(&self) -> Vec<f64> {
        let (n, b) = (self.factor.n, self.factor.b);
        let w = b + 1;
        // L(i + e, i): column i of L below the diagonal.
        let below = |i: usize, e: usize| -> f64 { self.factor.band[(i + e) * w + e] };
        let mut band = vec![0.0; n * w];
        for i in (0..n).rev() {
            let kmax = b.min(n - 1 - i);
            let lii = self.factor.band[i * w];
            for d in (1..=kmax).rev() {
                let j = i + d;
                let mut total = 0.0;
                for e in 1..=kmax {
                    let k = i + e;
                    let z = if j >= k {
                        band[k * w + (j - k)]
                    } else {
                        band[j * w + (k - j)]
                    };
                    total += z * below(i, e);
                }
                band[i * w + d] = -total / lii;
            }
            let mut total = 0.0;
            for e in 1..=kmax {
                total += band[i * w + e] * below(i, e);
            }
            band[i * w] = (1.0 / lii - total) / lii;
        }
        band
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dense(a: &SymBand) -> Vec<Vec<f64>> {
        let mut m = vec![vec![0.0; a.n]; a.n];
        for i in 0..a.n {
            for d in 0..=a.b.min(i) {
                m[i][i - d] = a.get(i, d);
                m[i - d][i] = a.get(i, d);
            }
        }
        m
    }

    #[test]
    fn penalty_is_d_transpose_d() {
        for n in [0, 1, 2, 3, 4, 7] {
            let p = dense(&SymBand::second_difference_penalty(n));
            for (i, row) in p.iter().enumerate() {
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
    fn solves_and_inverts_like_a_dense_computation() {
        // FiltersTest: (I + D'D) \ [0 1 0]' = [2 3 2]'/7.
        let a = SymBand::second_difference_penalty(3).scaled_plus_diagonal(1.0, &[1.0; 3]);
        let chol = BandedCholesky::new(&a).unwrap();
        let mut x = vec![0.0, 1.0, 0.0];
        chol.solve_in_place(&mut x);
        for (v, e) in x.iter().zip([2.0 / 7.0, 3.0 / 7.0, 2.0 / 7.0]) {
            assert!((v - e).abs() < 1e-15);
        }
        // SmoothingExtensionsTest: the band of the inverse against Gauss-Jordan.
        let n = 40;
        let w: Vec<f64> = (0..n)
            .map(|i| 0.2 + 1.3 * i as f64 / (n - 1) as f64)
            .collect();
        let a = SymBand::second_difference_penalty(n).scaled_plus_diagonal(10.0, &w);
        let band = BandedCholesky::new(&a).unwrap().selected_inverse();
        let mut m = dense(&a);
        let mut inv: Vec<Vec<f64>> = (0..n)
            .map(|i| (0..n).map(|j| f64::from(i == j)).collect())
            .collect();
        for c in 0..n {
            let pivot = m[c][c];
            for j in 0..n {
                m[c][j] /= pivot;
                inv[c][j] /= pivot;
            }
            for r in 0..n {
                if r != c {
                    let f = m[r][c];
                    for j in 0..n {
                        m[r][j] -= f * m[c][j];
                        inv[r][j] -= f * inv[c][j];
                    }
                }
            }
        }
        for i in 0..n {
            for d in 0..=2 {
                let expected = if i + d < n { inv[i + d][i] } else { 0.0 };
                assert!((band[i * 3 + d] - expected).abs() < 1e-12, "({i}, {d})");
            }
        }
    }

    #[test]
    fn a_semidefinite_system_is_singular() {
        // D'D alone (all weights zero) has the straight lines as null space.
        let a = SymBand::second_difference_penalty(6).scaled_plus_diagonal(1.0, &[0.0; 6]);
        let error = BandedCholesky::new(&a).unwrap_err();
        assert_eq!(error.id, "patworks:preprocessing:SingularSystem");
        let zero = SymBand::zeros(2, 2).scaled_plus_diagonal(1e4, &[1.0, 0.0]);
        assert!(BandedCholesky::new(&zero).is_err());
    }
}
