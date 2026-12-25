//! Missing predictor values of latent-variable models.
//!
//! Ports of `+patworks/+internal/missingStart.m` (the mean-filled start of
//! the EM imputation), `covarianceFactor.m` (the compact factor F of the
//! calibration covariance, `F F' = Xc'Xc/(n-1)`) and `missingScores.m`
//! (scores of rows with gaps: trimmed score regression, "tsr", Arteaga &
//! Ferrer 2002, and projection to the model plane, "pmp", Nelson, Taylor &
//! MacGregor 1996).
//!
//! Rows are grouped by their missing pattern (each distinct pattern costs one
//! small factorisation), as in PATworks. Both solves use a thin Householder
//! QR (no normal equations). When the observed variables cannot determine
//! the scores (fewer observed variables than components, or a reciprocal
//! condition of R at most 1e-12) the minimum-norm solution through the
//! pseudo-inverse is used and the result says so (PATworks warns
//! `patworks:missing:IllConditioned` once per call). For TSR that solution
//! is `pinv(Z') R*'x*` with `Z = F(O,:)'R*`, never a pseudo-inverse of the
//! Gram matrix `Z'Z`, which would square the condition number; with fewer
//! observed variables than components, and `R*` and `F(O,:)` of full rank,
//! it is the equivalent minimum-norm solution of `F(O,:) a = x*` by thin QR
//! of `F(O,:)'`. The reciprocal
//! condition is the exact 1-norm one of the small triangular factor; MATLAB's
//! `rcond` estimates it (LAPACK), which can differ near the 1e-12 threshold.
//!
//! When few variables are missing, `Z` is `F'R` less the terms of the missing
//! variables ([`TrimmedMap`]); PATworks sums over the observed variables for
//! every pattern, which gives the same matrix up to rounding.

use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::{dot, Mat};
use crate::svd::svd_econ;

/// The calibration start of `MissingX="em"`: the NaN mask (row-major, as
/// `x.data`) and a copy of `x` with every gap at its column's observed mean.
/// A row or column with every entry missing is an error.
pub fn missing_start(x: &Mat) -> Result<(Mat, Vec<bool>)> {
    let (n, p) = (x.rows, x.cols);
    let gaps: Vec<bool> = x.data.iter().map(|v| v.is_nan()).collect();
    for i in 0..n {
        if (0..p).all(|j| gaps[i * p + j]) {
            return Err(Error::new(
                "patworks:missing:AllVariablesMissing",
                format!(
                    "Calibration sample {} has every variable missing; it cannot be fitted. Remove it before fitting.",
                    i + 1
                ),
            )
            .at_row(i));
        }
    }
    let mut means = vec![0.0; p];
    for j in 0..p {
        let observed: Vec<f64> = (0..n)
            .filter(|&i| !gaps[i * p + j])
            .map(|i| x.data[i * p + j])
            .collect();
        if observed.is_empty() {
            return Err(Error::new(
                "patworks:missing:AllSamplesMissing",
                format!(
                    "Variable {} is missing in every calibration sample; it cannot be imputed. Remove it before fitting.",
                    j + 1
                ),
            ));
        }
        means[j] = observed.iter().sum::<f64>() / observed.len() as f64;
    }
    let mut filled = x.clone();
    for i in 0..n {
        for j in 0..p {
            if gaps[i * p + j] {
                filled.data[i * p + j] = means[j];
            }
        }
    }
    Ok((filled, gaps))
}

/// MATLAB `eps(x)` for positive finite x.
fn spacing(x: f64) -> f64 {
    let x = x.abs();
    if x < f64::MIN_POSITIVE {
        return f64::from_bits(1);
    }
    let next = f64::from_bits(x.to_bits() + 1);
    next - x
}

/// `covarianceFactor(V, S, n)`: `F = V(:, keep) diag(S(keep)) / sqrt(n-1)`
/// with `keep` the singular values above `max(p, n) eps(max S)`; `right` is
/// p x k (columns), `singular` k values.
pub fn covariance_factor_from(right: &Mat, singular: &[f64], n: usize) -> Mat {
    let p = right.rows;
    let largest = singular.iter().cloned().fold(f64::NAN, f64::max);
    if singular.is_empty() || !(largest > 0.0) || n < 2 {
        return Mat::zeros(p, 0);
    }
    let tolerance = p.max(n) as f64 * spacing(largest);
    let keep: Vec<usize> = (0..singular.len())
        .filter(|&k| singular[k] > tolerance)
        .collect();
    let r = keep.len();
    let root = ((n - 1) as f64).sqrt();
    let mut f = Mat::zeros(p, r);
    for j in 0..p {
        for (c, &k) in keep.iter().enumerate() {
            f.data[j * r + c] = right.get(j, k) * (singular[k] / root);
        }
    }
    f
}

/// `covarianceFactor(Xc)`: the factor from the economy SVD of the centred
/// (and scaled) calibration block.
pub fn covariance_factor(centered: &Mat) -> Mat {
    let svd = svd_econ(centered);
    covariance_factor_from(&svd.v, &svd.s, centered.rows)
}

/// A factor of the calibration covariance without a decomposition: `F =
/// Zc'/sqrt(n-1)` (p x n) for the centred (and scaled) block `Zc`, so
/// `F F' = Zc'Zc/(n-1)` as for [`covariance_factor`]. TSR depends on `F F'`
/// only: the scores agree with those of the SVD form up to rounding, at a
/// small part of its cost for many samples and variables.
pub fn direct_covariance_factor(scaled: &Mat) -> Mat {
    let (n, p) = (scaled.rows, scaled.cols);
    if n < 2 {
        return Mat::zeros(p, 0);
    }
    let root = ((n - 1) as f64).sqrt();
    let mut f = Mat::zeros(p, n);
    for i in 0..n {
        for (j, v) in scaled.row(i).iter().enumerate() {
            f.data[j * n + i] = v / root;
        }
    }
    f
}

/// MATLAB `pinv(A)`: the SVD with singular values above
/// `max(size(A)) eps(max s)`.
pub fn pinv(a: &Mat) -> Mat {
    let (m, n) = (a.rows, a.cols);
    let mut out = Mat::zeros(n, m);
    if m == 0 || n == 0 {
        return out;
    }
    let svd = svd_econ(a);
    let largest = svd.s.iter().cloned().fold(0.0, f64::max);
    if largest <= 0.0 {
        return out;
    }
    let tolerance = m.max(n) as f64 * spacing(largest);
    for (k, &s) in svd.s.iter().enumerate() {
        if s > tolerance && k < svd.u.cols && k < svd.v.cols {
            for i in 0..n {
                let vi = svd.v.get(i, k) / s;
                if vi == 0.0 {
                    continue;
                }
                for j in 0..m {
                    out.data[i * m + j] += vi * svd.u.get(j, k);
                }
            }
        }
    }
    out
}

/// The 1-norm reciprocal condition of the k x k upper triangular R (by
/// rows); 0 when R is singular.
pub(crate) fn rcond_upper(r: &[f64], k: usize) -> f64 {
    if k == 0 {
        return f64::INFINITY;
    }
    if (0..k).any(|i| r[i * k + i] == 0.0) {
        return 0.0;
    }
    // Inverse by back substitution, column by column.
    let mut inv = vec![0.0; k * k];
    for c in 0..k {
        for i in (0..k).rev() {
            let mut value = if i == c { 1.0 } else { 0.0 };
            for j in i + 1..k {
                value -= r[i * k + j] * inv[j * k + c];
            }
            inv[i * k + c] = value / r[i * k + i];
        }
    }
    let norm1 = |m: &[f64]| {
        (0..k)
            .map(|c| (0..k).map(|i| m[i * k + c].abs()).sum::<f64>())
            .fold(0.0, f64::max)
    };
    let value = 1.0 / (norm1(r) * norm1(&inv));
    if value.is_finite() {
        value
    } else {
        0.0
    }
}

/// PATworks' `MissingX` of prediction-time methods.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MissingMethod {
    /// NaN is an error.
    Error,
    /// Trimmed score regression (needs the covariance factor).
    Tsr,
    /// Projection to the model plane.
    Pmp,
}

impl MissingMethod {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "error" => Ok(Self::Error),
            "tsr" => Ok(Self::Tsr),
            "pmp" => Ok(Self::Pmp),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("MissingX must be \"error\", \"tsr\" or \"pmp\"; got \"{name}\"."),
            )),
        }
    }
}

/// `Z = F(O,:)'R(O,:)` for one missing pattern after another.
///
/// Summing over the observed variables O costs |O| r A for every pattern,
/// which is most of the work when each row has its own few gaps. The full sum
/// `F'R` less the terms of the missing variables M is the same matrix at a
/// cost of |M| r A. Rounding: a sum of the terms `F(j,:)' R(j,c)` over any
/// set of variables errs by a multiple of eps times the sum of their norms,
/// `|F(j,:)| |R(j,c)|`. Column c is taken by subtraction only when the
/// missing variables hold at most half of that sum over all variables, so
/// its error bound is at most a few times that of the sum over O; else (a
/// missing variable that dominates) it is summed over O. The choice is made
/// per column, so the columns do not depend on how many are asked for.
struct TrimmedMap<'a> {
    factor: &'a Mat,
    rotations: &'a Mat,
    /// The columns of `F'R`, A of length r.
    full: Vec<Vec<f64>>,
    /// `|F(j,:)|` of every variable.
    norms: Vec<f64>,
}

impl<'a> TrimmedMap<'a> {
    fn new(factor: &'a Mat, rotations: &'a Mat) -> Self {
        let mut map = TrimmedMap {
            factor,
            rotations,
            full: Vec::new(),
            norms: (0..factor.rows).map(|j| crate::matrix::norm(factor.row(j))).collect(),
        };
        let every: Vec<usize> = (0..factor.rows).collect();
        map.full = (0..rotations.cols)
            .map(|c| map.add(vec![0.0; factor.cols], &every, c, 1.0))
            .collect();
        map
    }

    /// `sum + sign F(rows,:)' R(rows, c)`.
    fn add(&self, mut sum: Vec<f64>, rows: &[usize], c: usize, sign: f64) -> Vec<f64> {
        for &j in rows {
            let weight = sign * self.rotations.get(j, c);
            for (s, f) in sum.iter_mut().zip(self.factor.row(j)) {
                *s += f * weight;
            }
        }
        sum
    }

    /// The columns of `Z`, A of length r.
    fn columns(&self, observed: &[usize], missing: &[usize]) -> Vec<Vec<f64>> {
        (0..self.rotations.cols)
            .map(|c| {
                let size = |rows: &[usize]| -> f64 {
                    rows.iter().map(|&j| self.norms[j] * self.rotations.get(j, c).abs()).sum()
                };
                if missing.len() < observed.len() && size(missing) <= size(observed) {
                    self.add(self.full[c].clone(), missing, c, -1.0)
                } else {
                    self.add(vec![0.0; self.factor.cols], observed, c, 1.0)
                }
            })
            .collect()
    }
}

/// The thin QR of `F(O,:)'` when TSR can be solved in the space of the
/// observed variables: fewer of them than components, `R*'` (A x |O|) of
/// full column rank and `F(O,:)` (|O| x r) of full row rank. Then
/// `Z'a = R*'x*` reads `R*'(F(O,:) a - x*) = 0`, that is `F(O,:) a = x*`,
/// without multiplying (and squaring the condition of) the two maps.
fn observed_space(factor: &Mat, rotations: &Mat, observed: &[usize]) -> Option<Qr> {
    let o = observed.len();
    if o >= rotations.cols || o > factor.cols {
        return None;
    }
    let rows = |m: &Mat| observed.iter().map(|&j| m.row(j).to_vec()).collect::<Vec<_>>();
    let key = Qr::new(&rows(rotations));
    let qr = Qr::new(&rows(factor));
    (rcond_upper(&key.r_by_rows(), o) > 1e-12 && rcond_upper(&qr.r_by_rows(), o) > 1e-12)
        .then_some(qr)
}

/// `missingScores(XC, METHOD, P, R, F)`: the m x A scores of the centred
/// (scaled) rows `centered` (NaN marks a missing variable); `loadings` and
/// `rotations` p x A (both the PCA loadings for PCA), `factor` p x r.
/// Returns the scores and whether some row needed the minimum-norm
/// estimate (PATworks' IllConditioned warning).
pub fn missing_scores(
    centered: &Mat,
    method: MissingMethod,
    loadings: &Mat,
    rotations: &Mat,
    factor: Option<&Mat>,
) -> Result<(Mat, bool)> {
    missing_scores_rows(centered, method, loadings, rotations, factor)
        .map(|(scores, ill)| (scores, !ill.is_empty()))
}

/// [`missing_scores`] naming the rows (0-based, ascending) that needed the
/// minimum-norm estimate.
pub fn missing_scores_rows(
    centered: &Mat,
    method: MissingMethod,
    loadings: &Mat,
    rotations: &Mat,
    factor: Option<&Mat>,
) -> Result<(Mat, Vec<usize>)> {
    let (m, p) = (centered.rows, centered.cols);
    let count = loadings.cols;
    let mut scores = Mat::zeros(m, count);
    if m == 0 || count == 0 {
        return Ok((scores, Vec::new()));
    }
    let missing: Vec<bool> = centered.data.iter().map(|v| v.is_nan()).collect();
    for i in 0..m {
        if (0..p).all(|j| missing[i * p + j]) {
            return Err(Error::new(
                "patworks:missing:AllVariablesMissing",
                format!(
                    "Row {} has every variable missing; its scores cannot be estimated.",
                    i + 1
                ),
            )
            .at_row(i));
        }
    }
    let score_map = match method {
        MissingMethod::Tsr => {
            let f = factor.filter(|f| f.cols > 0).ok_or_else(|| {
                Error::new(
                    "patworks:missing:CovarianceNotStored",
                    "MissingX=\"tsr\" needs the calibration covariance: refit the model with StoreCovariance=true, or use MissingX=\"pmp\".",
                )
            })?;
            Some(TrimmedMap::new(f, rotations))
        }
        MissingMethod::Pmp => None,
        MissingMethod::Error => {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite (no NaN or Inf); give MissingX=\"tsr\" or \"pmp\" for rows with gaps.",
            ))
        }
    };
    // Group rows by pattern, in order of first appearance.
    let mut patterns: Vec<(Vec<bool>, Vec<usize>)> = Vec::new();
    for i in 0..m {
        let pattern = missing[i * p..(i + 1) * p].to_vec();
        match patterns.iter_mut().find(|(q, _)| *q == pattern) {
            Some((_, rows)) => rows.push(i),
            None => patterns.push((pattern, vec![i])),
        }
    }
    let mut ill_rows = Vec::new();
    for (pattern, rows) in &patterns {
        let mut ill = false;
        let observed: Vec<usize> = (0..p).filter(|&j| !pattern[j]).collect();
        let o = observed.len();
        // |O| x k values.
        let values: Vec<Vec<f64>> = rows
            .iter()
            .map(|&i| observed.iter().map(|&j| centered.get(i, j)).collect())
            .collect();
        let estimates: Vec<Vec<f64>> = match method {
            MissingMethod::Pmp => {
                // leastSquares(P(O, :), values).
                let a_cols: Vec<Vec<f64>> = (0..count)
                    .map(|c| observed.iter().map(|&j| loadings.get(j, c)).collect())
                    .collect();
                let mut solved = None;
                if o >= count {
                    let qr = Qr::new(&a_cols);
                    if rcond_upper(&qr.r_by_rows(), count) > 1e-12 {
                        solved = Some(values.iter().map(|v| qr.solve(v)).collect());
                    }
                }
                solved.unwrap_or_else(|| {
                    ill = true;
                    let mut a = Mat::zeros(o, count);
                    for (c, col) in a_cols.iter().enumerate() {
                        for r in 0..o {
                            a.data[r * count + c] = col[r];
                        }
                    }
                    let inverse = pinv(&a); // count x o
                    values
                        .iter()
                        .map(|v| (0..count).map(|c| dot(inverse.row(c), v)).collect())
                        .collect()
                })
            }
            _ => {
                let f = factor.filter(|f| f.cols > 0).expect("checked above");
                let map = score_map.as_ref().expect("tsr");
                let r = f.cols;
                let gaps: Vec<usize> = (0..p).filter(|&j| pattern[j]).collect();
                let trimmed = map.columns(&observed, &gaps);
                // scoreMap' z, A values.
                let estimate = |z: &Vec<f64>| -> Vec<f64> {
                    map.full.iter().map(|m| m.iter().zip(z).map(|(m, z)| m * z).sum()).collect()
                };
                // trimmed scores key' * values: A per row.
                let trimmed_scores: Vec<Vec<f64>> = values
                    .iter()
                    .map(|v| {
                        (0..count)
                            .map(|c| {
                                observed
                                    .iter()
                                    .zip(v)
                                    .map(|(&j, x)| rotations.get(j, c) * x)
                                    .sum()
                            })
                            .collect()
                    })
                    .collect();
                let mut solved = None;
                if r >= count {
                    let qr = Qr::new(&trimmed);
                    if rcond_upper(&qr.r_by_rows(), count) > 1e-12 {
                        // scoreMap' * (Q R'^-1 ts)
                        solved = Some(
                            trimmed_scores
                                .iter()
                                .map(|ts| estimate(&qr.min_norm_transposed(ts)))
                                .collect(),
                        );
                    }
                }
                solved.unwrap_or_else(|| {
                    ill = true;
                    // The minimum-norm solution a of Z'a = trimmed scores;
                    // the estimate is scoreMap'a.
                    let minimum: Vec<Vec<f64>> = observed_space(f, rotations, &observed)
                        .map(|qr| values.iter().map(|v| qr.min_norm_transposed(v)).collect())
                        .unwrap_or_else(|| {
                            let inverse = pinv(&Mat {
                                rows: count,
                                cols: r,
                                data: trimmed.concat(),
                            }); // r x A
                            trimmed_scores
                                .iter()
                                .map(|ts| (0..r).map(|a| dot(inverse.row(a), ts)).collect())
                                .collect()
                        });
                    minimum.iter().map(estimate).collect()
                })
            }
        };
        for (k, &i) in rows.iter().enumerate() {
            scores.row_mut(i).copy_from_slice(&estimates[k]);
        }
        if ill {
            ill_rows.extend_from_slice(rows);
        }
    }
    crate::sort::sort_usize(&mut ill_rows);
    Ok((scores, ill_rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn low_rank() -> (Mat, Mat) {
        // 12 x 6 of rank 2 plus a mean; loadings orthonormal by construction below.
        let (n, p) = (12, 6);
        let mut x = Vec::new();
        for i in 0..n {
            let (a, b) = ((i as f64 * 0.9).sin(), (i as f64 * 0.4).cos());
            for j in 0..p {
                let fj = j as f64;
                x.push(1.0 + 0.1 * fj + a * (fj * 0.7).cos() + b * (fj * 0.3).sin());
            }
        }
        let x = Mat::new(n, p, x).unwrap();
        let mean = x.column_means();
        let mut c = x.clone();
        for i in 0..n {
            for j in 0..p {
                c.data[i * p + j] -= mean[j];
            }
        }
        (x, c)
    }

    #[test]
    fn start_fills_column_means_and_refuses_empty_rows() {
        let x = Mat::new(3, 2, vec![1.0, f64::NAN, 3.0, 4.0, 5.0, 6.0]).unwrap();
        let (filled, gaps) = missing_start(&x).unwrap();
        assert_eq!(filled.data[1], 5.0);
        assert_eq!(gaps, vec![false, true, false, false, false, false]);
        let bad = Mat::new(2, 2, vec![f64::NAN, f64::NAN, 1.0, 2.0]).unwrap();
        assert_eq!(missing_start(&bad).unwrap_err().id, "patworks:missing:AllVariablesMissing");
        let col = Mat::new(2, 2, vec![f64::NAN, 1.0, f64::NAN, 2.0]).unwrap();
        assert_eq!(missing_start(&col).unwrap_err().id, "patworks:missing:AllSamplesMissing");
    }

    #[test]
    fn factor_reproduces_the_covariance() {
        let (_, c) = low_rank();
        let f = covariance_factor(&c);
        assert_eq!(f.cols, 2);
        let n = c.rows as f64;
        for a in 0..c.cols {
            for b in 0..c.cols {
                let cov: f64 = (0..c.rows).map(|i| c.get(i, a) * c.get(i, b)).sum::<f64>() / (n - 1.0);
                let ff: f64 = (0..f.cols).map(|k| f.get(a, k) * f.get(b, k)).sum();
                assert!((cov - ff).abs() < 1e-13);
            }
        }
    }

    #[test]
    fn tsr_and_pmp_recover_exact_low_rank_scores() {
        let (_, c) = low_rank();
        let svd = svd_econ(&c);
        let p = c.cols;
        let mut loadings = Mat::zeros(p, 2);
        for j in 0..p {
            for k in 0..2 {
                loadings.data[j * 2 + k] = svd.v.get(j, k);
            }
        }
        let f = covariance_factor(&c);
        let mut gapped = c.select_rows(&[0, 3, 5]);
        gapped.data[1] = f64::NAN;
        gapped.data[p + 2] = f64::NAN;
        gapped.data[p + 3] = f64::NAN;
        let truth: Vec<f64> = [0usize, 3, 5]
            .iter()
            .flat_map(|&i| (0..2).map(move |k| (i, k)))
            .map(|(i, k)| dot(c.row(i), &loadings.column(k)))
            .collect();
        for method in [MissingMethod::Tsr, MissingMethod::Pmp] {
            let (s, ill) = missing_scores(&gapped, method, &loadings, &loadings, Some(&f)).unwrap();
            assert!(!ill);
            for (a, b) in s.data.iter().zip(&truth) {
                assert!((a - b).abs() < 1e-10, "{method:?}");
            }
        }
        let err = missing_scores(&gapped, MissingMethod::Tsr, &loadings, &loadings, None).unwrap_err();
        assert_eq!(err.id, "patworks:missing:CovarianceNotStored");
    }

    fn tsr(row: Vec<f64>, rotations: &Mat, factor: &Mat) -> (Vec<f64>, bool) {
        let x = Mat::new(1, row.len(), row).unwrap();
        let (t, ill) = missing_scores(&x, MissingMethod::Tsr, rotations, rotations, Some(factor)).unwrap();
        (t.data, ill)
    }

    /// Rows of pseudo-random values in (-0.5, 0.5).
    fn scattered(rows: usize, cols: usize, mut state: u64) -> Mat {
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64 - 0.5
        };
        Mat::new(rows, cols, (0..rows * cols).map(|_| next()).collect()).unwrap()
    }

    /// Both ways to form Z agree to the rounding of the sum over the observed
    /// variables, also when a missing variable is 1e10 times the others (by
    /// subtraction alone Z would be off by about 1e-6), and a column does not
    /// depend on how many follow it.
    #[test]
    fn the_trimmed_map_is_the_sum_over_the_observed_variables() {
        let (p, r, count) = (60, 15, 4);
        let rotations = scattered(p, count, 11);
        for large in [1.0, 1e10] {
            let mut factor = scattered(p, r, 7);
            factor.row_mut(5).iter_mut().for_each(|v| *v *= large);
            let map = TrimmedMap::new(&factor, &rotations);
            for missing in [vec![5], vec![0, 5, 59], (0..20).collect(), (3..40).collect(), vec![8, 9]] {
                let observed: Vec<usize> = (0..p).filter(|j| !missing.contains(j)).collect();
                let z = map.columns(&observed, &missing);
                for (c, column) in z.iter().enumerate() {
                    let bound: f64 = observed
                        .iter()
                        .map(|&j| map.norms[j] * rotations.get(j, c).abs())
                        .sum();
                    for (a, value) in column.iter().enumerate() {
                        let sum: f64 = observed.iter().map(|&j| factor.get(j, a) * rotations.get(j, c)).sum();
                        assert!(
                            (value - sum).abs() <= p as f64 * f64::EPSILON * bound,
                            "{large} {missing:?} {c}: {value} {sum}"
                        );
                    }
                }
                let fewer = rotations.select_columns(0, 2);
                assert_eq!(TrimmedMap::new(&factor, &fewer).columns(&observed, &missing), z[..2]);
            }
        }
    }

    fn diagonal(values: &[f64]) -> Mat {
        let k = values.len();
        let mut m = Mat::zeros(k, k);
        for (i, v) in values.iter().enumerate() {
            m.data[i * k + i] = *v;
        }
        m
    }

    /// TrimmedScoreRankTest.dependentObservedRowsDoNotLoseAWeakDirection:
    /// Z has singular values 1, 1e-9 and 0 (AbsTol 1e-12).
    #[test]
    fn tsr_keeps_a_weak_direction_of_dependent_observed_rows() {
        let f = diagonal(&[1.0, 1e-9, 0.0, 1.0]);
        let rotations = Mat::new(4, 3, vec![1., 0., 0., 0., 1., 0., 0., 0., 0., 0., 0., 1.]).unwrap();
        let (t, ill) = tsr(vec![1.0, 2.0, 0.0, f64::NAN], &rotations, &f);
        assert!(ill);
        for (a, b) in t.iter().zip([1.0, 2.0, 0.0]) {
            assert!((a - b).abs() <= 1e-12, "{t:?}");
        }
    }

    /// TrimmedScoreRankTest.fewerObservedThanComponentsSolvesInObservedSpace:
    /// Z' has singular values 1 and 1e-16 (t(2) = 2e-8 to RelTol 1e-12).
    #[test]
    fn tsr_with_fewer_observed_than_components_solves_in_observed_space() {
        let m = diagonal(&[1.0, 1e-8, 1.0]);
        let (t, ill) = tsr(vec![1.0, 2.0, f64::NAN], &m, &m);
        assert!(ill);
        assert!((t[1] - 2e-8).abs() <= 1e-12 * 2e-8, "{t:?}");
        assert!((t[0] - 1.0).abs() <= 1e-14 && t[2].abs() <= 1e-14, "{t:?}");
    }

    #[test]
    fn pinv_of_a_rank_one_matrix() {
        let a = Mat::new(2, 2, vec![1.0, 2.0, 2.0, 4.0]).unwrap();
        let b = pinv(&a);
        // pinv = A' / ||A||_F^2 for rank one.
        for (x, y) in b.data.iter().zip([1.0, 2.0, 2.0, 4.0]) {
            assert!((x - y / 25.0).abs() < 1e-15);
        }
    }
}
