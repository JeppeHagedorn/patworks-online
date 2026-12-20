//! Mixture analysis: classical least squares (`+regression/CLS.m`),
//! prediction-augmented CLS (`+regression/PACLS.m`) and multivariate curve
//! resolution by alternating least squares (`+decomposition/MCR.m`), with
//! their shared constrained solver `+regression/+internal/mixtureBlock.m`
//! (Lawson-Hanson / Bro-De Jong active-set NNLS with optional fixed entries
//! and a closure sum) and `mixtureStepwise.m` (forward target selection by
//! nested F tests).
//!
//! Layout. PATworks solves `A*Z ≈ B` column by column with a shared design
//! `A` (m x k). Here every problem is a row: [`solve_rows`] takes `A'` (k x m)
//! and `B'` (q x m) and returns `Z'` (q x k), so that `C = solve(S, X)` reads
//! the spectra and mixtures as stored (samples in rows) and returns the
//! concentrations the same way.
//!
//! Numerical notes (all as in PATworks): `A` and `B` are divided by
//! `max|A|` before the cross products; columns whose unconstrained optimum
//! is already feasible are accepted (`G\H` while `rcond(G) > 1e-10`, else the
//! SVD of `A`); the others run the active set, with the closure handled by
//! the null-space method. `rcond` is computed exactly from the inverse (the
//! 1-norm condition number), where MATLAB uses LAPACK's estimate; `G\h` uses
//! Cholesky (LU when Cholesky fails), as MATLAB's backslash does for a
//! symmetric matrix with a positive diagonal.

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, Mat};
use crate::mt19937::Mt19937;
use crate::pca::{decompose, Route};
use crate::specfun::beta_inc_inv;
use crate::svd::svd_econ;

// ------------------------------------------------------------------ helpers

fn transpose(a: &Mat) -> Mat {
    let mut out = Mat::zeros(a.cols, a.rows);
    for i in 0..a.rows {
        for j in 0..a.cols {
            out.data[j * a.rows + i] = a.data[i * a.cols + j];
        }
    }
    out
}

/// `a * b` (row-major).
fn mul(a: &Mat, b: &Mat) -> Mat {
    debug_assert_eq!(a.cols, b.rows);
    let mut out = Mat::zeros(a.rows, b.cols);
    for i in 0..a.rows {
        let target = &mut out.data[i * b.cols..(i + 1) * b.cols];
        for (l, &v) in a.row(i).iter().enumerate() {
            if v != 0.0 {
                for (t, &w) in target.iter_mut().zip(b.row(l)) {
                    *t += v * w;
                }
            }
        }
    }
    out
}

/// `a * b'`: dot products of rows.
fn mul_t(a: &Mat, b: &Mat) -> Mat {
    debug_assert_eq!(a.cols, b.cols);
    let mut out = Mat::zeros(a.rows, b.rows);
    for i in 0..a.rows {
        for j in 0..b.rows {
            out.data[i * b.rows + j] = dot(a.row(i), b.row(j));
        }
    }
    out
}

fn sub(a: &Mat, b: &Mat) -> Mat {
    Mat {
        rows: a.rows,
        cols: a.cols,
        data: a.data.iter().zip(&b.data).map(|(x, y)| x - y).collect(),
    }
}

fn max_abs(values: &[f64]) -> f64 {
    values.iter().fold(0.0f64, |m, v| m.max(v.abs()))
}

fn stack_rows(blocks: &[&Mat], cols: usize) -> Mat {
    let mut data = Vec::new();
    let mut rows = 0;
    for block in blocks {
        data.extend_from_slice(&block.data);
        rows += block.rows;
    }
    Mat { rows, cols, data }
}

/// MATLAB `rank`: singular values above `max(size) * eps(max(sv))`.
pub fn rank(a: &Mat) -> usize {
    if a.rows == 0 || a.cols == 0 {
        return 0;
    }
    let s = svd_econ(a).s;
    let tol = a.rows.max(a.cols) as f64 * spacing(s[0]);
    s.iter().filter(|v| **v > tol).count()
}

/// `linearSolve(A, B)` for every column of `B` at once: the minimum-norm
/// least-squares solution on the numerical rank of `A` (m x k), `B` m x q.
/// Returns k x q.
pub fn linear_solve(a: &Mat, b: &Mat) -> Mat {
    let k = a.cols;
    let q = b.cols;
    let mut out = Mat::zeros(k, q);
    if a.rows == 0 || k == 0 {
        return out;
    }
    let svd = svd_econ(a);
    let tol = a.rows.max(k) as f64 * spacing(svd.s[0]);
    let r = svd.s.iter().take_while(|s| **s > tol).count();
    for c in 0..r {
        let u = svd.u.column(c);
        let v = svd.v.column(c);
        for j in 0..q {
            let mut g = 0.0;
            for i in 0..a.rows {
                g += u[i] * b.data[i * q + j];
            }
            let g = g / svd.s[c];
            for (row, vv) in v.iter().enumerate() {
                out.data[row * q + j] += vv * g;
            }
        }
    }
    out
}

/// One right-hand side of [`linear_solve`].
fn linear_solve_vec(a: &Mat, b: &[f64]) -> Vec<f64> {
    linear_solve(a, &Mat::new(b.len(), 1, b.to_vec()).unwrap()).data
}

/// LU with partial pivoting of a k x k matrix; None when a pivot is exactly 0.
struct Lu {
    k: usize,
    lu: Vec<f64>,
    perm: Vec<usize>,
}

impl Lu {
    fn new(g: &Mat) -> Option<Lu> {
        let k = g.rows;
        let mut lu = g.data.clone();
        let mut perm: Vec<usize> = (0..k).collect();
        for c in 0..k {
            let mut p = c;
            for r in c + 1..k {
                if lu[r * k + c].abs() > lu[p * k + c].abs() {
                    p = r;
                }
            }
            if !(lu[p * k + c] != 0.0) {
                return None;
            }
            if p != c {
                for j in 0..k {
                    lu.swap(c * k + j, p * k + j);
                }
                perm.swap(c, p);
            }
            let pivot = lu[c * k + c];
            for r in c + 1..k {
                let f = lu[r * k + c] / pivot;
                lu[r * k + c] = f;
                if f != 0.0 {
                    for j in c + 1..k {
                        lu[r * k + j] -= f * lu[c * k + j];
                    }
                }
            }
        }
        Some(Lu { k, lu, perm })
    }

    fn solve(&self, b: &[f64]) -> Vec<f64> {
        let k = self.k;
        let mut x: Vec<f64> = self.perm.iter().map(|&p| b[p]).collect();
        for i in 0..k {
            for j in 0..i {
                x[i] -= self.lu[i * k + j] * x[j];
            }
        }
        for i in (0..k).rev() {
            for j in i + 1..k {
                x[i] -= self.lu[i * k + j] * x[j];
            }
            x[i] /= self.lu[i * k + i];
        }
        x
    }
}

/// Cholesky `G = R'R` (upper R), None unless positive definite.
fn cholesky(g: &Mat) -> Option<Vec<f64>> {
    let k = g.rows;
    let mut r = vec![0.0; k * k];
    for j in 0..k {
        let mut s = g.data[j * k + j];
        for l in 0..j {
            s -= r[l * k + j] * r[l * k + j];
        }
        if !(s > 0.0) {
            return None;
        }
        let d = s.sqrt();
        r[j * k + j] = d;
        for i in j + 1..k {
            let mut s = g.data[j * k + i];
            for l in 0..j {
                s -= r[l * k + j] * r[l * k + i];
            }
            r[j * k + i] = s / d;
        }
    }
    Some(r)
}

/// A factorisation of a square system and its reciprocal 1-norm condition.
struct Factor {
    chol: Option<Vec<f64>>,
    lu: Option<Lu>,
    rcond: f64,
}

impl Factor {
    fn new(g: &Mat) -> Factor {
        let k = g.rows;
        let lu = Lu::new(g);
        let rcond = match &lu {
            None => 0.0,
            Some(lu) => {
                let norm1 = |m: &[f64]| {
                    (0..k)
                        .map(|j| (0..k).map(|i| m[i * k + j].abs()).sum::<f64>())
                        .fold(0.0f64, f64::max)
                };
                let mut inv = vec![0.0; k * k];
                for j in 0..k {
                    let mut e = vec![0.0; k];
                    e[j] = 1.0;
                    for (i, v) in lu.solve(&e).into_iter().enumerate() {
                        inv[i * k + j] = v;
                    }
                }
                let value = 1.0 / (norm1(&g.data) * norm1(&inv));
                if value.is_finite() {
                    value
                } else {
                    0.0
                }
            }
        };
        let symmetric_positive = (0..k).all(|i| {
            g.data[i * k + i] > 0.0 && (0..i).all(|j| g.data[i * k + j] == g.data[j * k + i])
        });
        let chol = if symmetric_positive {
            cholesky(g)
        } else {
            None
        };
        Factor { chol, lu, rcond }
    }

    fn solve(&self, b: &[f64]) -> Vec<f64> {
        if let Some(r) = &self.chol {
            let k = b.len();
            let mut y = b.to_vec();
            for i in 0..k {
                for l in 0..i {
                    y[i] -= r[l * k + i] * y[l];
                }
                y[i] /= r[i * k + i];
            }
            for i in (0..k).rev() {
                for l in i + 1..k {
                    y[i] -= r[i * k + l] * y[l];
                }
                y[i] /= r[i * k + i];
            }
            y
        } else {
            self.lu
                .as_ref()
                .expect("solve of a singular system")
                .solve(b)
        }
    }
}

fn gram(at: &Mat) -> Mat {
    let k = at.rows;
    let mut g = Mat::zeros(k, k);
    for i in 0..k {
        for j in 0..=i {
            let v = dot(at.row(i), at.row(j));
            g.data[i * k + j] = v;
            g.data[j * k + i] = v;
        }
    }
    g
}

fn sub_matrix(g: &Mat, idx: &[usize]) -> Mat {
    let c = idx.len();
    let mut out = Mat::zeros(c, c);
    for (a, &i) in idx.iter().enumerate() {
        for (b, &j) in idx.iter().enumerate() {
            out.data[a * c + b] = g.data[i * g.cols + j];
        }
    }
    out
}

// ------------------------------------------------------------------ mixtureBlock

/// Per-call settings of [`solve_rows`].
#[derive(Clone, Copy, Debug)]
pub struct BlockSettings {
    pub tolerance: f64,
    pub max_iterations: usize,
}

/// `mixtureBlock` with every problem a row. `at` is `A'` (k x m), `bt` is
/// `B'` (q x m); returns `Z'` (q x k) minimising `||A z - b||` for each row
/// `b` of `bt`, with `z_i >= 0` where `nonnegative[i]`, `z_i = fixed[r][i]`
/// where `fixed` (q x k, NaN = free) is finite, and `sum(z) = total` when
/// given.
pub fn solve_rows(
    at: &Mat,
    bt: &Mat,
    nonnegative: &[bool],
    fixed: Option<&Mat>,
    total: Option<f64>,
    settings: BlockSettings,
) -> Result<Mat> {
    let k = at.rows;
    let q = bt.rows;
    if nonnegative.len() != k {
        return Err(Error::new(
            "patworks:regression:ConstraintSize",
            "A constraint mask must match component count.",
        ));
    }
    if let Some(f) = fixed {
        if f.rows != q || f.cols != k {
            return Err(Error::new(
                "patworks:regression:ConstraintSize",
                "Fixed entries must match coefficient dimensions.",
            ));
        }
        for r in 0..q {
            for i in 0..k {
                if nonnegative[i] && f.get(r, i) < 0.0 {
                    return Err(Error::new(
                        "patworks:regression:InfeasibleConstraints",
                        "Fixed values violate nonnegativity.",
                    ));
                }
            }
        }
    }
    let any_fixed = fixed.is_some_and(|f| f.data.iter().any(|v| !v.is_nan()));
    if !nonnegative.iter().any(|b| *b) && !any_fixed && total.is_none() {
        return Ok(transpose(&linear_solve(&transpose(at), &transpose(bt))));
    }
    if let Some(f) = fixed {
        if f.data.iter().all(|v| v.is_finite()) {
            if let Some(t) = total {
                for r in 0..q {
                    let s: f64 = f.row(r).iter().sum();
                    if (s - t).abs() > settings.tolerance * t.abs().max(1.0) {
                        return Err(Error::new(
                            "patworks:regression:InfeasibleConstraints",
                            "Fixed values violate closure.",
                        ));
                    }
                }
            }
            return Ok(f.clone());
        }
    }

    // Divide A and B by max|A| (exact in effect: the solution is unchanged).
    let unit = max_abs(&at.data);
    let (at, bt) = if unit > 0.0 {
        (
            Mat {
                rows: at.rows,
                cols: at.cols,
                data: at.data.iter().map(|v| v / unit).collect(),
            },
            Mat {
                rows: bt.rows,
                cols: bt.cols,
                data: bt.data.iter().map(|v| v / unit).collect(),
            },
        )
    } else {
        (at.clone(), bt.clone())
    };
    if !at.is_finite() || !bt.is_finite() {
        return Err(Error::new(
            "patworks:regression:NumericalRange",
            "The mixture coefficient problem exceeds floating-point range.",
        ));
    }
    let g = gram(&at);
    let ht = mul_t(&bt, &at); // q x k: row r is h = A' b_r
    if !g.is_finite() || !ht.is_finite() {
        return Err(Error::new(
            "patworks:regression:NumericalRange",
            "Mixture cross-products exceeded floating-point range; rescale component units.",
        ));
    }

    let mut z = Mat::zeros(q, k);
    let mut pending: Vec<usize> = (0..q).collect();
    if !any_fixed && total.is_none() {
        let factor = Factor::new(&g);
        let candidate = if factor.rcond > 1e-10 {
            let mut c = Mat::zeros(q, k);
            for r in 0..q {
                c.row_mut(r).copy_from_slice(&factor.solve(ht.row(r)));
            }
            c
        } else {
            transpose(&linear_solve(&transpose(&at), &transpose(&bt)))
        };
        pending.clear();
        for r in 0..q {
            let row = candidate.row(r);
            if (0..k).all(|i| !nonnegative[i] || row[i] >= 0.0) {
                z.row_mut(r).copy_from_slice(row);
            } else {
                pending.push(r);
            }
        }
    }

    for r in pending {
        let mut x = vec![0.0; k];
        let mut known = vec![false; k];
        if let Some(f) = fixed {
            for i in 0..k {
                let v = f.get(r, i);
                if v.is_finite() {
                    known[i] = true;
                    x[i] = v;
                }
            }
        }
        let free: Vec<usize> = (0..k).filter(|i| !known[*i]).collect();
        if free.is_empty() {
            if let Some(t) = total {
                let s: f64 = x.iter().sum();
                if (s - t).abs() > settings.tolerance * t.abs().max(1.0) {
                    return Err(Error::new(
                        "patworks:regression:InfeasibleConstraints",
                        "Fixed values violate closure.",
                    ));
                }
            }
            z.row_mut(r).copy_from_slice(&x);
            continue;
        }
        let mut b = bt.row(r).to_vec();
        let mut h: Vec<f64> = free.iter().map(|&i| ht.get(r, i)).collect();
        let mut target = total;
        if free.len() < k {
            for i in (0..k).filter(|i| known[*i]) {
                let xi = x[i];
                for (bj, aj) in b.iter_mut().zip(at.row(i)) {
                    *bj -= aj * xi;
                }
                for (hf, &fi) in h.iter_mut().zip(&free) {
                    *hf -= g.get(fi, i) * xi;
                }
            }
            if let Some(t) = total {
                target = Some(t - (0..k).filter(|i| known[*i]).map(|i| x[i]).sum::<f64>());
            }
        }
        let bounded: Vec<bool> = free.iter().map(|&i| nonnegative[i]).collect();
        let solution = if free.len() == k {
            active_solve(&at, &b, &g, &h, &bounded, target, settings)?
        } else {
            let (sub_at, sub_g) = (at.select_rows(&free), sub_matrix(&g, &free));
            active_solve(&sub_at, &b, &sub_g, &h, &bounded, target, settings)?
        };
        for (&i, v) in free.iter().zip(solution) {
            x[i] = v;
        }
        z.row_mut(r).copy_from_slice(&x);
    }
    Ok(z)
}

/// Lawson-Hanson NNLS for one problem (`activeSolve` of mixtureBlock.m):
/// free variables always passive, optional closure `sum(x) = total`.
fn active_solve(
    at: &Mat,
    b: &[f64],
    g: &Mat,
    h: &[f64],
    bounded: &[bool],
    total: Option<f64>,
    settings: BlockSettings,
) -> Result<Vec<f64>> {
    let k = h.len();
    let mut x = vec![0.0; k];
    let mut passive: Vec<bool> = bounded.iter().map(|b| !b).collect();
    let mut updates = 0usize;
    let all_bounded = bounded.iter().all(|b| *b);
    if let Some(t) = total {
        if all_bounded && t < 0.0 {
            return Err(Error::new(
                "patworks:regression:InfeasibleConstraints",
                "Nonnegative closure requires a nonnegative total.",
            ));
        }
        if all_bounded && t == 0.0 {
            return Ok(x);
        }
        if !passive.iter().any(|p| *p) {
            // The column best correlated with b: h_i / ||a_i||.
            let mut first = 0;
            let mut best = f64::NEG_INFINITY;
            for i in 0..k {
                let v = h[i] / g.get(i, i).sqrt().max(f64::EPSILON);
                if v > best {
                    best = v;
                    first = i;
                }
            }
            passive[first] = true;
        }
    }
    if passive.iter().any(|p| *p) {
        let z = passive_solve(at, b, g, h, &passive, total);
        for i in 0..k {
            if passive[i] {
                x[i] = z[i];
            }
        }
    }

    for _ in 0..settings.max_iterations {
        let product: Vec<f64> = (0..k).map(|i| dot(g.row(i), &x)).collect();
        let dual: Vec<f64> = (0..k).map(|i| h[i] - product[i]).collect();
        let mu = if total.is_some() {
            let members: Vec<f64> = (0..k).filter(|i| passive[*i]).map(|i| dual[i]).collect();
            members.iter().sum::<f64>() / members.len() as f64
        } else {
            0.0
        };
        let scale = h.iter().chain(&product).fold(0.0f64, |m, v| m.max(v.abs()));
        let tol = settings.tolerance * scale;
        let mut largest = f64::NEG_INFINITY;
        let mut index = 0;
        let mut any_eligible = false;
        for i in 0..k {
            if bounded[i] && !passive[i] {
                any_eligible = true;
                let v = dual[i] - mu;
                if v > largest {
                    largest = v;
                    index = i;
                }
            }
        }
        if largest <= tol || !any_eligible {
            // Round-off clean-up: bounded entries within 16 ulps below zero.
            let roundoff = 16.0 * spacing(max_abs(&x));
            for i in 0..k {
                if bounded[i] && x[i] < 0.0 && x[i] >= -roundoff {
                    x[i] = 0.0;
                }
            }
            return Ok(x);
        }

        passive[index] = true;
        loop {
            updates += 1;
            if updates > settings.max_iterations {
                return Err(Error::new(
                    "patworks:regression:NNLSConvergence",
                    "The constrained least-squares inner active set exceeded MaxIterations.",
                ));
            }
            let solved = passive_solve(at, b, g, h, &passive, total);
            let z: Vec<f64> = (0..k)
                .map(|i| if passive[i] { solved[i] } else { 0.0 })
                .collect();
            let bad: Vec<usize> = (0..k)
                .filter(|&i| bounded[i] && passive[i] && z[i] <= 0.0)
                .collect();
            if bad.is_empty() {
                x = z;
                break;
            }
            let steps: Vec<f64> = bad
                .iter()
                .map(|&i| {
                    let d = x[i] - z[i];
                    if d <= 0.0 {
                        f64::INFINITY
                    } else {
                        x[i] / d
                    }
                })
                .collect();
            let mut alpha = steps.iter().cloned().fold(f64::INFINITY, f64::min);
            if !alpha.is_finite() {
                alpha = 0.0;
            }
            for i in 0..k {
                x[i] += alpha * (z[i] - x[i]);
            }
            let limit = alpha + 16.0 * spacing(alpha.abs().max(1.0));
            let mut dropped = vec![false; k];
            for (&i, &s) in bad.iter().zip(&steps) {
                if s <= limit {
                    dropped[i] = true;
                }
            }
            for i in 0..k {
                if bounded[i] && passive[i] && x[i] < 0.0 {
                    dropped[i] = true;
                }
                if dropped[i] {
                    passive[i] = false;
                    x[i] = 0.0;
                }
            }
            if !passive.iter().any(|p| *p) {
                if total.is_none() {
                    break;
                }
                return Err(Error::new(
                    "patworks:regression:InfeasibleConstraints",
                    "No feasible closure active set remains.",
                ));
            }
        }
    }
    Err(Error::new(
        "patworks:regression:NNLSConvergence",
        "The constrained least-squares active set exceeded MaxIterations.",
    ))
}

/// rcond of `N'GN` above which a closure solve uses its normal equations
/// (PATworks always takes the SVD of `A N`). At 1e-6 the normal equations
/// differ from the SVD by at most about 1e-10 relative (cond(A N)^2 eps with
/// cond(N'GN) < 1e6), where 1e-10 would allow about 1e-7.
const CLOSURE_NORMAL_RCOND: f64 = 1e-6;

/// Least squares on the passive variables (`passiveSolve`); the result is
/// k long with the non-passive entries unused.
fn passive_solve(
    at: &Mat,
    b: &[f64],
    g: &Mat,
    h: &[f64],
    passive: &[bool],
    total: Option<f64>,
) -> Vec<f64> {
    let k = h.len();
    let idx: Vec<usize> = (0..k).filter(|i| passive[*i]).collect();
    let c = idx.len();
    let mut out = vec![0.0; k];
    // A(:, passive) as an m x c matrix.
    let a_p = || {
        let m = at.cols;
        let mut a = Mat::zeros(m, c);
        for (col, &i) in idx.iter().enumerate() {
            for (row, v) in at.row(i).iter().enumerate() {
                a.data[row * c + col] = *v;
            }
        }
        a
    };
    match total {
        None => {
            let gp = sub_matrix(g, &idx);
            let factor = Factor::new(&gp);
            let z = if factor.rcond > 1e-10 {
                let hp: Vec<f64> = idx.iter().map(|&i| h[i]).collect();
                factor.solve(&hp)
            } else {
                linear_solve_vec(&a_p(), b)
            };
            for (&i, v) in idx.iter().zip(z) {
                out[i] = v;
            }
        }
        Some(t) => {
            let share = t / c as f64;
            let mut z = vec![share; c];
            if c > 1 {
                // N: the last c-1 columns of the Householder reflector that
                // maps ones(c,1) onto the first axis (orthonormal, N' 1 = 0).
                let root = (c as f64).sqrt();
                let mut v = vec![1.0; c];
                v[0] += root;
                let vv = dot(&v, &v);
                let mut n = Mat::zeros(c, c - 1);
                for i in 0..c {
                    for j in 1..c {
                        let e = if i == j { 1.0 } else { 0.0 };
                        n.data[i * (c - 1) + (j - 1)] = e - 2.0 * v[i] * v[j] / vv;
                    }
                }
                // y minimises ||A N y - (b - A z)||. While N'GN is well
                // conditioned (rcond > CLOSURE_NORMAL_RCOND) its normal
                // equations N'GN y = N'(h - G z) are solved; else the SVD of
                // A N, which PATworks always uses. The normal equations err
                // by about cond(A N)^2 eps against the SVD's cond(A N) eps,
                // so the switch sits well above the 1e-10 of the other solves.
                let gp = sub_matrix(g, &idx);
                let hp: Vec<f64> = idx.iter().map(|&i| h[i]).collect();
                let gz: Vec<f64> = (0..c).map(|i| dot(gp.row(i), &z)).collect();
                let r: Vec<f64> = (0..c).map(|i| hp[i] - gz[i]).collect();
                let gn = mul(&gp, &n);
                let mut ngn = Mat::zeros(c - 1, c - 1);
                for a in 0..c - 1 {
                    for bb in 0..c - 1 {
                        ngn.data[a * (c - 1) + bb] =
                            (0..c).map(|i| n.get(i, a) * gn.get(i, bb)).sum();
                    }
                }
                for a in 0..c - 1 {
                    for bb in 0..a {
                        let v = 0.5 * (ngn.get(a, bb) + ngn.get(bb, a));
                        ngn.data[a * (c - 1) + bb] = v;
                        ngn.data[bb * (c - 1) + a] = v;
                    }
                }
                let factor = Factor::new(&ngn);
                let y = if factor.rcond > CLOSURE_NORMAL_RCOND {
                    let rhs: Vec<f64> = (0..c - 1)
                        .map(|a| (0..c).map(|i| n.get(i, a) * r[i]).sum())
                        .collect();
                    factor.solve(&rhs)
                } else {
                    let a = a_p();
                    let an = mul(&a, &n);
                    let az: Vec<f64> = (0..a.rows).map(|r| dot(a.row(r), &z)).collect();
                    let rhs: Vec<f64> = b.iter().zip(&az).map(|(x, y)| x - y).collect();
                    linear_solve_vec(&an, &rhs)
                };
                for i in 0..c {
                    z[i] += dot(n.row(i), &y);
                }
            }
            for (&i, v) in idx.iter().zip(z) {
                out[i] = v;
            }
        }
    }
    out
}

// ------------------------------------------------------------------ mixtureStepwise

/// `mixtureStepwise`: per row of `x`, forward selection of rows of the
/// library `s` (k x p) with nested-model F tests at `confidence`. Returns
/// the concentrations (n x k) and the selected components (n x k).
pub fn stepwise(
    s: &Mat,
    x: &Mat,
    nonnegative: &[bool],
    confidence: f64,
    settings: BlockSettings,
) -> Result<(Mat, Vec<bool>)> {
    let unit = max_abs(&s.data);
    let scale = |m: &Mat| Mat {
        rows: m.rows,
        cols: m.cols,
        data: m
            .data
            .iter()
            .map(|v| if unit > 0.0 { v / unit } else { *v })
            .collect(),
    };
    let s = scale(s);
    let x = scale(x);
    if !x.is_finite() {
        return Err(Error::new(
            "patworks:regression:NumericalRange",
            "The stepwise coefficient problem exceeds floating-point range.",
        ));
    }
    let (k, p) = (s.rows, s.cols);
    let n = x.rows;
    let mut c = Mat::zeros(n, k);
    let mut selected = vec![false; n * k];
    for row in 0..n {
        let xr = x.row(row);
        let mut chosen = vec![false; k];
        let mut old: f64 = xr.iter().map(|v| v * v).sum();
        let energy = old;
        for _ in 0..k.min(p.saturating_sub(1)) {
            let mut best = old;
            let mut winner = None;
            let mut best_value = Vec::new();
            for candidate in (0..k).filter(|i| !chosen[*i]) {
                let trial: Vec<usize> = (0..k).filter(|&i| chosen[i] || i == candidate).collect();
                let st = s.select_rows(&trial);
                let mask: Vec<bool> = trial.iter().map(|&i| nonnegative[i]).collect();
                let b = Mat::new(1, p, xr.to_vec()).unwrap();
                let value = solve_rows(&st, &b, &mask, None, None, settings)?.data;
                let mut residual = 0.0;
                for j in 0..p {
                    let fit: f64 = trial
                        .iter()
                        .zip(&value)
                        .map(|(&i, v)| s.get(i, j) * v)
                        .sum();
                    residual += (xr[j] - fit) * (xr[j] - fit);
                }
                if residual < best {
                    best = residual;
                    winner = Some(candidate);
                    best_value = value;
                }
            }
            let Some(winner) = winner else { break };
            if old - best <= settings.tolerance * old {
                break;
            }
            let trial: Vec<usize> = (0..k).filter(|&i| chosen[i] || i == winner).collect();
            let degrees = p as f64 - rank(&s.select_rows(&trial)) as f64;
            if degrees < 1.0 {
                break;
            }
            let u = beta_inc_inv(confidence, 0.5, degrees / 2.0);
            let critical = degrees * u / (1.0 - u);
            let statistic = (old - best) / (best.max(f64::MIN_POSITIVE) / degrees);
            if statistic <= critical {
                break;
            }
            chosen[winner] = true;
            old = best;
            c.row_mut(row).iter_mut().for_each(|v| *v = 0.0);
            for (&i, v) in trial.iter().zip(&best_value) {
                c.data[row * k + i] = *v;
            }
            if best <= settings.tolerance * settings.tolerance * energy {
                break;
            }
        }
        selected[row * k..(row + 1) * k].copy_from_slice(&chosen);
    }
    Ok((c, selected))
}

// ------------------------------------------------------------------ prediction metrics

/// `+regression/+internal/predictionMetrics.m`: per response.
#[derive(Clone, Debug, PartialEq)]
pub struct PredictionMetrics {
    pub rmse: Vec<f64>,
    pub mae: Vec<f64>,
    pub bias: Vec<f64>,
    pub sep: Vec<f64>,
    pub syx: Vec<f64>,
    pub r2: Vec<f64>,
    pub slope: Vec<f64>,
    pub intercept: Vec<f64>,
    pub num_samples: usize,
}

pub fn prediction_metrics(truth: &Mat, prediction: &Mat) -> Result<PredictionMetrics> {
    if truth.data.is_empty() || !truth.is_finite() || !prediction.is_finite() {
        return Err(Error::new(
            "patworks:metrics:InvalidResponses",
            "Regression responses and predictions must be finite real numeric matrices.",
        ));
    }
    if truth.rows != prediction.rows || truth.cols != prediction.cols {
        return Err(Error::new(
            "patworks:metrics:PredictionSize",
            "Responses and predictions must have identical sample/response sizes.",
        ));
    }
    let (n, q) = (truth.rows, truth.cols);
    let nf = n as f64;
    let mut m = PredictionMetrics {
        rmse: vec![],
        mae: vec![],
        bias: vec![],
        sep: vec![],
        syx: vec![],
        r2: vec![],
        slope: vec![],
        intercept: vec![],
        num_samples: n,
    };
    for j in 0..q {
        let t: Vec<f64> = truth.column(j);
        let p: Vec<f64> = prediction.column(j);
        let e: Vec<f64> = (0..n).map(|i| p[i] - t[i]).collect();
        m.rmse
            .push(crate::metrics::norm2(e.iter().cloned()) / nf.sqrt());
        m.mae.push(e.iter().map(|v| v.abs()).sum::<f64>() / nf);
        let bias = e.iter().sum::<f64>() / nf;
        m.bias.push(bias);
        if n >= 2 {
            let sd = (e.iter().map(|v| (v - bias) * (v - bias)).sum::<f64>() / (nf - 1.0)).sqrt();
            m.sep.push(sd);
            let mu_y = t.iter().sum::<f64>() / nf;
            let mu_p = p.iter().sum::<f64>() / nf;
            let dy: Vec<f64> = t.iter().map(|v| v - mu_y).collect();
            let dp: Vec<f64> = p.iter().map(|v| v - mu_p).collect();
            let sum_y2: f64 = dy.iter().map(|v| v * v).sum();
            let constant = t.iter().all(|v| *v == t[0]);
            let mut slope = dy.iter().zip(&dp).map(|(a, b)| a * b).sum::<f64>() / sum_y2;
            if constant {
                slope = f64::NAN;
            }
            m.slope.push(slope);
            m.intercept.push(mu_p - slope * mu_y);
            let ss_res: f64 = e.iter().map(|v| v * v).sum();
            let mut r2 = 1.0 - ss_res / sum_y2;
            if constant {
                r2 = if ss_res == 0.0 { 1.0 } else { 0.0 };
            }
            m.r2.push(r2);
            if n >= 3 && slope.is_finite() {
                let fit = crate::metrics::norm2((0..n).map(|i| dp[i] - slope * dy[i]));
                m.syx.push(fit / (nf - 2.0).sqrt());
            } else {
                m.syx.push(f64::NAN);
            }
        } else {
            for v in [
                &mut m.sep,
                &mut m.syx,
                &mut m.r2,
                &mut m.slope,
                &mut m.intercept,
            ] {
                v.push(f64::NAN);
            }
        }
    }
    Ok(m)
}

/// `responseMatrix`: one row per sample and, when given, `targets` columns.
fn check_responses(c: &Mat, rows: usize, targets: Option<usize>) -> Result<()> {
    if c.data.is_empty() {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Calibration concentrations must not be empty.",
        ));
    }
    if !c.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Calibration concentrations must be finite.",
        ));
    }
    if c.rows != rows {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            "Responses must have one row per input sample.",
        ));
    }
    if let Some(t) = targets {
        if c.cols != t {
            return Err(Error::new(
                "patworks:regression:ResponseSize",
                format!("Expected {t} response columns, received {}.", c.cols),
            ));
        }
    }
    Ok(())
}

fn feature_mismatch(message: &str) -> Error {
    Error::new("patworks:estimator:FeatureMismatch", message.to_string())
}

fn q_residuals(residuals: &Mat) -> Vec<f64> {
    (0..residuals.rows)
        .map(|i| residuals.row(i).iter().map(|v| v * v).sum())
        .collect()
}

// ------------------------------------------------------------------ CLS

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClsAlgorithm {
    Ls,
    Snnls,
    Cnnls,
    Nnls,
    Stepwise,
    StepwiseNnls,
    Iot,
}

impl ClsAlgorithm {
    pub fn parse(name: &str) -> Result<Self> {
        // Case-sensitive, as CLS.m's mustBeMember.
        Ok(match name {
            "ls" => Self::Ls,
            "snnls" => Self::Snnls,
            "cnnls" => Self::Cnnls,
            "nnls" => Self::Nnls,
            "stepwise" => Self::Stepwise,
            "stepwisennls" => Self::StepwiseNnls,
            "iot" => Self::Iot,
            _ => {
                return Err(Error::new(
                    "MATLAB:validators:mustBeMember",
                    format!("Algorithm must be \"ls\", \"snnls\", \"cnnls\", \"nnls\", \"stepwise\", \"stepwisennls\" or \"iot\"; got \"{name}\"."),
                ))
            }
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Ls => "ls",
            Self::Snnls => "snnls",
            Self::Cnnls => "cnnls",
            Self::Nnls => "nnls",
            Self::Stepwise => "stepwise",
            Self::StepwiseNnls => "stepwisennls",
            Self::Iot => "iot",
        }
    }
}

#[derive(Clone, Debug)]
pub struct ClsOptions {
    pub algorithm: ClsAlgorithm,
    pub pure_spectra: Option<Mat>,
    pub nonnegative_components: Option<Vec<bool>>,
    pub stepwise_confidence: f64,
    pub tolerance: f64,
    pub max_iterations: usize,
    pub estimate_scale: bool,
    pub condition_tolerance: f64,
}

impl Default for ClsOptions {
    fn default() -> Self {
        Self {
            algorithm: ClsAlgorithm::Cnnls,
            pure_spectra: None,
            nonnegative_components: None,
            stepwise_confidence: 0.95,
            tolerance: 1e-10,
            max_iterations: 500,
            estimate_scale: false,
            condition_tolerance: 1e-10,
        }
    }
}

impl ClsOptions {
    /// The constructor's checks.
    pub fn validate(&self) -> Result<()> {
        let c = self.stepwise_confidence;
        if !(c.is_finite() && c > 0.0 && c < 1.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeLessThan",
                "StepwiseConfidence must lie strictly between 0 and 1.",
            ));
        }
        if !(self.tolerance.is_finite() && self.tolerance > 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Tolerance must be a positive finite number.",
            ));
        }
        if self.max_iterations < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "MaxIterations must be a positive whole number.",
            ));
        }
        let t = self.condition_tolerance;
        if !(t.is_finite() && (0.0..1.0).contains(&t)) {
            return Err(Error::new(
                "MATLAB:validators:mustBeLessThan",
                "ConditionTolerance must be at least 0 and less than 1.",
            ));
        }
        if let Some(s) = &self.pure_spectra {
            if !s.is_finite() {
                return Err(Error::new(
                    "MATLAB:validators:mustBeFinite",
                    "PureSpectra must be finite.",
                ));
            }
        }
        if self.estimate_scale && self.algorithm != ClsAlgorithm::Iot {
            return Err(Error::new(
                "patworks:regression:ScaleNeedsClosure",
                "EstimateScale applies to Algorithm=\"iot\" only.",
            ));
        }
        Ok(())
    }

    fn settings(&self) -> BlockSettings {
        BlockSettings {
            tolerance: self.tolerance,
            max_iterations: self.max_iterations,
        }
    }
}

/// What `diagnostics` / `predict` of CLS return.
#[derive(Clone, Debug)]
pub struct ClsDetail {
    /// n x k concentrations (fractions for "iot"; NaN rows where the
    /// EstimateScale fit has no positive scale).
    pub concentrations: Mat,
    /// n fitted scale factors (ones unless EstimateScale).
    pub scale: Vec<f64>,
    pub reconstruction: Mat,
    pub residuals: Mat,
    pub q_residuals: Vec<f64>,
    /// n x k, row-major.
    pub selected: Vec<bool>,
    /// Rows with no positive fit to the library (EstimateScale): their
    /// fractions are NaN (PATworks warns patworks:regression:ZeroScale).
    pub zero_scale: usize,
}

/// A fitted CLS model.
#[derive(Clone, Debug)]
pub struct Cls {
    pub options: ClsOptions,
    /// k x p library used for prediction.
    pub spectra: Mat,
    /// p x k projector of the unconstrained algorithms.
    projection: Option<Mat>,
    /// "iot": the singular-value ratio checked against ConditionTolerance.
    pub condition_ratio: f64,
    mask: Vec<bool>,
    /// "fixed" (PureSpectra) or "estimated" (from calibration concentrations).
    pub spectra_source: &'static str,
    /// The concentrations of the calibration spectra.
    pub calibration: ClsDetail,
}

impl Cls {
    /// `fit(CLS(...), X, C)`: `c` is required without PureSpectra and
    /// refused with it.
    pub fn fit(x: &Mat, c: Option<&Mat>, options: ClsOptions) -> Result<Cls> {
        options.validate()?;
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite.",
            ));
        }
        let algorithm = options.algorithm;
        let constrained_s = matches!(algorithm, ClsAlgorithm::Snnls | ClsAlgorithm::Nnls);
        let is_iot = algorithm == ClsAlgorithm::Iot;
        let settings = options.settings();
        let (spectra, source) = match &options.pure_spectra {
            None => {
                let c = c.ok_or_else(|| {
                    Error::new(
                        "MATLAB:validators:mustBeNonempty",
                        "CLS without PureSpectra needs calibration concentrations C (one column per component).",
                    )
                })?;
                check_responses(c, x.rows, None)?;
                if is_iot
                    && (c.data.iter().any(|v| *v < 0.0)
                        || (0..c.rows).any(|i| (c.row(i).iter().sum::<f64>() - 1.0).abs() > 1e-8))
                {
                    return Err(Error::new(
                        "patworks:regression:MixtureFractions",
                        "Indirect IOT needs nonnegative component fractions summing to one on every row.",
                    ));
                }
                if rank(c) < c.cols {
                    return Err(Error::new(
                        "patworks:regression:RankDeficientConcentrations",
                        "Calibration concentrations must identify all component spectra.",
                    ));
                }
                // mixtureBlock(C, X, ...): problems are the columns of X.
                let st = solve_rows(
                    &transpose(c),
                    &transpose(x),
                    &vec![constrained_s; c.cols],
                    None,
                    None,
                    settings,
                )?;
                (transpose(&st), "estimated")
            }
            Some(s) => {
                if c.is_some() {
                    return Err(Error::new(
                        "patworks:regression:ConflictingCalibration",
                        "Use PureSpectra or calibration concentrations, not both.",
                    ));
                }
                if s.cols != x.cols {
                    return Err(feature_mismatch(
                        "Pure spectra must match the measured variable width.",
                    ));
                }
                if constrained_s && s.data.iter().any(|v| *v < 0.0) {
                    return Err(Error::new(
                        "patworks:regression:NegativeFixedSpectra",
                        "Fixed pure spectra violate requested spectrum nonnegativity.",
                    ));
                }
                (s.clone(), "fixed")
            }
        };
        let k = spectra.rows;
        let mut condition_ratio = f64::NAN;
        let mut projection = None;
        if is_iot {
            if k > 1 {
                let mut contrasts = Mat::zeros(k - 1, spectra.cols);
                for i in 1..k {
                    for j in 0..spectra.cols {
                        contrasts.data[(i - 1) * spectra.cols + j] =
                            spectra.get(i, j) - spectra.get(0, j);
                    }
                }
                if rank(&contrasts) < k - 1 {
                    return Err(Error::new(
                        "patworks:regression:IndistinguishableMixtures",
                        "The spectral contrasts cannot distinguish all closed mixture fractions.",
                    ));
                }
            }
            condition_ratio = iot_condition_ratio(&spectra, options.estimate_scale);
            if !(condition_ratio > options.condition_tolerance) {
                return Err(Error::new(
                    "patworks:regression:IndistinguishableMixtures",
                    format!(
                        "The pure spectra are (nearly) dependent (singular-value ratio {:.3e}, limit {:.3e}); fractions are not identifiable. Merge or remove components.",
                        condition_ratio, options.condition_tolerance
                    ),
                ));
            }
        } else {
            let svd = svd_econ(&spectra);
            let tol = spectra.rows.max(spectra.cols) as f64 * spacing(svd.s[0]);
            let numerical_rank = svd.s.iter().filter(|v| **v > tol).count();
            if numerical_rank < k {
                return Err(Error::new(
                    "patworks:regression:RankDeficientSpectra",
                    "Pure spectra must have independent component rows.",
                ));
            }
            // (V_k ./ s') * U_k'  (p x k)
            let p = spectra.cols;
            let mut proj = Mat::zeros(p, k);
            for c in 0..k {
                let v = svd.v.column(c);
                let u = svd.u.column(c);
                for (row, vv) in v.iter().enumerate() {
                    let f = vv / svd.s[c];
                    for (col, uu) in u.iter().enumerate() {
                        proj.data[row * k + col] += f * uu;
                    }
                }
            }
            projection = Some(proj);
        }
        let mask = concentration_mask(&options, k)?;
        let mut model = Cls {
            options,
            spectra,
            projection,
            condition_ratio,
            mask,
            spectra_source: source,
            calibration: ClsDetail {
                concentrations: Mat::zeros(0, k),
                scale: vec![],
                reconstruction: Mat::zeros(0, 0),
                residuals: Mat::zeros(0, 0),
                q_residuals: vec![],
                selected: vec![],
                zero_scale: 0,
            },
        };
        model.calibration = model.diagnostics(x)?;
        Ok(model)
    }

    pub fn num_components(&self) -> usize {
        self.spectra.rows
    }

    /// `diagnostics(model, X)` (and `predict`).
    pub fn diagnostics(&self, x: &Mat) -> Result<ClsDetail> {
        if x.cols != self.spectra.cols {
            return Err(feature_mismatch("Spectral width must match calibration."));
        }
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite.",
            ));
        }
        let s = &self.spectra;
        let (n, k) = (x.rows, s.rows);
        let settings = self.options.settings();
        let mut scale = vec![1.0; n];
        let mut zero_scale = 0;
        let mut unscaled_coefficients = None;
        let (c, selected) = match self.options.algorithm {
            ClsAlgorithm::Iot if self.options.estimate_scale => {
                let b = solve_rows(s, x, &self.mask, None, None, settings)?;
                let mut c = b.clone();
                let mut selected = vec![false; n * k];
                for i in 0..n {
                    let total: f64 = b.row(i).iter().sum();
                    scale[i] = total;
                    if !(total > 0.0) {
                        zero_scale += 1;
                        c.row_mut(i).iter_mut().for_each(|v| *v = f64::NAN);
                    } else {
                        c.row_mut(i).iter_mut().for_each(|v| *v /= total);
                    }
                    for j in 0..k {
                        selected[i * k + j] = b.get(i, j) > 0.0;
                    }
                }
                unscaled_coefficients = Some(b);
                (c, selected)
            }
            ClsAlgorithm::Iot => {
                let origin = s.row(0).to_vec();
                let shift = |m: &Mat| {
                    let mut out = m.clone();
                    for i in 0..m.rows {
                        for (v, o) in out.row_mut(i).iter_mut().zip(&origin) {
                            *v -= o;
                        }
                    }
                    out
                };
                let c = solve_rows(&shift(s), &shift(x), &self.mask, None, Some(1.0), settings)?;
                let selected = c.data.iter().map(|v| *v > 0.0).collect();
                (c, selected)
            }
            ClsAlgorithm::Stepwise | ClsAlgorithm::StepwiseNnls => {
                stepwise(s, x, &self.mask, self.options.stepwise_confidence, settings)?
            }
            _ if !self.mask.iter().any(|m| *m) => {
                let c = mul(
                    x,
                    self.projection
                        .as_ref()
                        .expect("projection of an unconstrained CLS"),
                );
                (c, vec![true; n * k])
            }
            _ => {
                let c = solve_rows(s, x, &self.mask, None, None, settings)?;
                (c, vec![true; n * k])
            }
        };
        let reconstruction = match &unscaled_coefficients {
            Some(b) => mul(b, s),
            None => mul(&c, s),
        };
        let residuals = sub(x, &reconstruction);
        let q = q_residuals(&residuals);
        Ok(ClsDetail {
            concentrations: c,
            scale,
            reconstruction,
            residuals,
            q_residuals: q,
            selected,
            zero_scale,
        })
    }
}

fn concentration_mask(options: &ClsOptions, k: usize) -> Result<Vec<bool>> {
    let enabled = matches!(
        options.algorithm,
        ClsAlgorithm::Cnnls | ClsAlgorithm::Nnls | ClsAlgorithm::StepwiseNnls | ClsAlgorithm::Iot
    );
    match &options.nonnegative_components {
        None => Ok(vec![enabled; k]),
        Some(supplied) if supplied.is_empty() => Ok(vec![enabled; k]),
        Some(supplied) => {
            if supplied.len() != k {
                return Err(Error::new(
                    "patworks:regression:ConstraintSize",
                    "NonnegativeComponents must match component count.",
                ));
            }
            if !enabled {
                return Err(Error::new(
                    "patworks:regression:InactiveConstraint",
                    "Component masks require a concentration-constrained algorithm.",
                ));
            }
            if options.algorithm == ClsAlgorithm::Iot && !supplied.iter().all(|b| *b) {
                return Err(Error::new(
                    "patworks:regression:MixtureFractions",
                    "IOT requires nonnegativity for every component.",
                ));
            }
            Ok(supplied.clone())
        }
    }
}

/// `iotConditionRatio`: smallest over largest singular value of
/// `[S, sqrt(trace(S S')/k) 1]` (closed fractions), or of `S` with a free
/// scale.
fn iot_condition_ratio(s: &Mat, estimate_scale: bool) -> f64 {
    let k = s.rows;
    let a = if estimate_scale {
        s.clone()
    } else {
        let level = (s.data.iter().map(|v| v * v).sum::<f64>() / k as f64).sqrt();
        let mut a = Mat::zeros(k, s.cols + 1);
        for i in 0..k {
            a.row_mut(i)[..s.cols].copy_from_slice(s.row(i));
            a.data[i * (s.cols + 1) + s.cols] = level;
        }
        a
    };
    let singular = svd_econ(&a).s;
    if singular.len() == k && singular[0] > 0.0 {
        singular[k - 1] / singular[0]
    } else {
        0.0
    }
}

// ------------------------------------------------------------------ PACLS

#[derive(Clone, Debug)]
pub struct PaclsOptions {
    pub pure_spectra: Option<Mat>,
    pub augmentation: Option<Mat>,
    pub num_augmentation_components: Option<usize>,
    pub num_residual_components: usize,
    pub condition_tolerance: f64,
}

impl Default for PaclsOptions {
    fn default() -> Self {
        Self {
            pure_spectra: None,
            augmentation: None,
            num_augmentation_components: None,
            num_residual_components: 0,
            condition_tolerance: 1e-8,
        }
    }
}

/// A fitted PACLS model.
#[derive(Clone, Debug)]
pub struct Pacls {
    pub options: PaclsOptions,
    /// k x p pure spectra.
    pub spectra: Mat,
    /// Shapes from Augmentation (after reduction), m1 x p.
    pub supplied_augmentation: Mat,
    /// Shapes from the calibration residuals, r x p.
    pub residual_shapes: Mat,
    /// p x (k + m) least-squares projector of [spectra; augmentation].
    projection: Mat,
    /// Singular values of the calibration residuals: all of them, or only
    /// the leading `num_residual_components` when the leading-triplet route
    /// computed the shapes (min(n, p) >= 64 and 4 r <= min(n, p)).
    pub residual_singular_values: Vec<f64>,
    /// Whether `residual_singular_values` holds all min(n, p) values (false
    /// when only the leading ones were computed; true without residual shapes).
    pub residual_singular_values_complete: bool,
    pub condition_ratio: f64,
    /// PATworks warning ids raised by fit.
    pub warnings: Vec<&'static str>,
}

/// What PACLS `diagnostics` / `predict` return.
#[derive(Clone, Debug)]
pub struct PaclsDetail {
    pub concentrations: Mat,
    pub augmentation_scores: Mat,
    pub reconstruction: Mat,
    pub residuals: Mat,
    pub q_residuals: Vec<f64>,
}

/// `shapes`: a vector of the spectral width is one row; else rows x p.
fn shapes(p_mat: &Mat, p: usize) -> Result<Mat> {
    if (p_mat.rows == 1 || p_mat.cols == 1) && p_mat.data.len() == p {
        return Ok(Mat::new(1, p, p_mat.data.clone()).unwrap());
    }
    if p_mat.cols != p {
        return Err(feature_mismatch(
            "Augmentation shapes must match the spectral width.",
        ));
    }
    Ok(p_mat.clone())
}

/// `orth(A')` applied: `M - (M B) B'` with B an orthonormal basis of the
/// row space of `rows` (r x p).
fn remove_row_space(m: &Mat, rows: &Mat) -> Mat {
    if rows.rows == 0 {
        return m.clone();
    }
    let svd = svd_econ(&transpose(rows)); // p x r: U spans the row space
    let tol = rows.rows.max(rows.cols) as f64 * spacing(svd.s[0]);
    let r = svd.s.iter().filter(|v| **v > tol).count();
    let mut basis = Mat::zeros(r, rows.cols);
    for c in 0..r {
        basis.row_mut(c).copy_from_slice(&svd.u.column(c));
    }
    let coef = mul_t(m, &basis); // n x r
    sub(m, &mul(&coef, &basis))
}

/// Leading right singular vectors of `m` as rows, with all singular values
/// and the number above `max(size) * eps(s1)`.
fn right_vectors(m: &Mat, keep: usize) -> (Mat, Vec<f64>, usize) {
    // Few leading vectors of a large matrix: PCA's leading-triplet routes
    // (Krylov, else the cross-product with Ritz on the data, else exact,
    // each within its error bound; pca::decompose). Their s_keep decides
    // `keep <= available` as the full count would (s_keep above the rank
    // tolerance); only the leading `keep` singular values are returned.
    let k = m.rows.min(m.cols);
    if keep >= 1 && k >= 64 && 4 * keep <= k {
        let d = decompose(m, keep, Route::Auto);
        let tol = m.rows.max(m.cols) as f64 * spacing(d.s[0]);
        if d.s[0] > 0.0 && d.s[keep - 1] > tol {
            let mut out = Mat::zeros(keep, m.cols);
            for c in 0..keep {
                out.row_mut(c).copy_from_slice(&d.v.column(c));
            }
            return (out, d.s, keep);
        }
    }
    let svd = svd_econ(m);
    let available = if !svd.s.is_empty() && svd.s[0] > 0.0 {
        let tol = m.rows.max(m.cols) as f64 * spacing(svd.s[0]);
        svd.s.iter().filter(|v| **v > tol).count()
    } else {
        0
    };
    let keep = keep.min(available);
    let mut out = Mat::zeros(keep, m.cols);
    for c in 0..keep {
        out.row_mut(c).copy_from_slice(&svd.v.column(c));
    }
    (out, svd.s, available)
}

/// `projector`: the SVD pseudoinverse of the library (rows x p) and its
/// singular-value ratio, refused below `limit`.
fn projector(library: &Mat, limit: f64) -> Result<(Mat, f64)> {
    let rows = library.rows;
    let svd = svd_econ(library);
    let mut ratio = 0.0;
    if svd.s.len() == rows && rows > 0 && svd.s[0] > 0.0 {
        ratio = svd.s[rows - 1] / svd.s[0];
    }
    if !(ratio > limit) || ratio <= library.rows.max(library.cols) as f64 * f64::EPSILON {
        return Err(Error::new(
            "patworks:regression:IllConditionedSpectra",
            format!(
                "The pure spectra and augmentation shapes are (nearly) linearly dependent (singular-value ratio {ratio:.3e}, limit {limit:.3e})."
            ),
        ));
    }
    let p = library.cols;
    let mut proj = Mat::zeros(p, rows);
    for c in 0..rows {
        let v = svd.v.column(c);
        let u = svd.u.column(c);
        for (row, vv) in v.iter().enumerate() {
            let f = vv / svd.s[c];
            for (col, uu) in u.iter().enumerate() {
                proj.data[row * rows + col] += f * uu;
            }
        }
    }
    Ok((proj, ratio))
}

impl Pacls {
    /// `fit(PACLS(...), X, C)`. Without PureSpectra both are required; with
    /// it, X is optional (residual shapes, width) and C needs X.
    pub fn fit(x: Option<&Mat>, c: Option<&Mat>, options: PaclsOptions) -> Result<Pacls> {
        let t = options.condition_tolerance;
        if !(t.is_finite() && (0.0..1.0).contains(&t)) {
            return Err(Error::new(
                "MATLAB:validators:mustBeLessThan",
                "ConditionTolerance must be at least 0 and less than 1.",
            ));
        }
        if options.num_augmentation_components == Some(0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumAugmentationComponents must be a positive whole number.",
            ));
        }
        for m in [&options.pure_spectra, &options.augmentation]
            .into_iter()
            .flatten()
        {
            if !m.is_finite() {
                return Err(Error::new(
                    "MATLAB:validators:mustBeFinite",
                    "PureSpectra and Augmentation must be finite.",
                ));
            }
        }
        if let Some(x) = x {
            if !x.is_finite() {
                return Err(Error::new(
                    "MATLAB:validators:mustBeFinite",
                    "Spectra must be finite.",
                ));
            }
        }
        let missing = || {
            Error::new(
                "patworks:regression:MissingCalibration",
                "Supply PureSpectra or calibration spectra with concentrations.",
            )
        };
        let mut residual: Option<Mat> = None;
        let k_spectra = match &options.pure_spectra {
            None => {
                let x = x.ok_or_else(missing)?;
                let c = c.ok_or_else(missing)?;
                check_responses(c, x.rows, None)?;
                if rank(c) < c.cols {
                    return Err(Error::new(
                        "patworks:regression:RankDeficientConcentrations",
                        "Calibration concentrations must identify all component spectra.",
                    ));
                }
                let k = linear_solve(c, x);
                residual = Some(sub(x, &mul(c, &k)));
                k
            }
            Some(k) => {
                match (x, c) {
                    (Some(x), c) => {
                        if x.cols != k.cols {
                            return Err(feature_mismatch(
                                "Pure spectra must match the measured variable width.",
                            ));
                        }
                        if let Some(c) = c {
                            check_responses(c, x.rows, Some(k.rows))?;
                            residual = Some(sub(x, &mul(c, k)));
                        }
                    }
                    (None, Some(_)) => {
                        return Err(Error::new(
                            "patworks:regression:ConflictingCalibration",
                            "Concentrations need calibration spectra X.",
                        ))
                    }
                    (None, None) => {}
                }
                k.clone()
            }
        };
        let p = k_spectra.cols;

        let mut aug = Mat::zeros(0, p);
        if let Some(a) = &options.augmentation {
            if !a.data.is_empty() {
                aug = shapes(a, p)?;
                if let Some(n) = options.num_augmentation_components {
                    let (v, _, available) = right_vectors(&aug, n);
                    if n > available {
                        return Err(Error::new(
                            "patworks:regression:TooManyComponents",
                            format!("Augmentation has only {available} independent shapes."),
                        ));
                    }
                    aug = v;
                }
            }
        }

        let mut q_shapes = Mat::zeros(0, p);
        let mut residual_sv = vec![];
        let mut residual_sv_complete = true;
        let mut warnings = vec![];
        let r = options.num_residual_components;
        if r > 0 {
            let Some(x) = x else {
                return Err(Error::new(
                    "patworks:regression:MissingCalibration",
                    "NumResidualComponents needs calibration spectra X.",
                ));
            };
            let res = match residual {
                None => {
                    warnings.push("patworks:regression:ResidualShapesNoEffect");
                    remove_row_space(x, &stack_rows(&[&k_spectra, &aug], p))
                }
                Some(res) if aug.rows > 0 => remove_row_space(&res, &aug),
                Some(res) => res,
            };
            let (v, s, available) = right_vectors(&res, r);
            residual_sv_complete = s.len() == res.rows.min(res.cols);
            residual_sv = s;
            if r > available {
                return Err(Error::new(
                    "patworks:regression:TooManyComponents",
                    format!("The calibration residuals have only {available} independent shapes."),
                ));
            }
            q_shapes = v;
        }
        let library = stack_rows(&[&k_spectra, &aug, &q_shapes], p);
        let (projection, condition_ratio) = projector(&library, options.condition_tolerance)?;
        Ok(Pacls {
            options,
            spectra: k_spectra,
            supplied_augmentation: aug,
            residual_shapes: q_shapes,
            projection,
            residual_singular_values: residual_sv,
            residual_singular_values_complete: residual_sv_complete,
            condition_ratio,
            warnings,
        })
    }

    pub fn num_components(&self) -> usize {
        self.spectra.rows
    }

    /// `[SuppliedAugmentation; ResidualShapes]`.
    pub fn augmentation_spectra(&self) -> Mat {
        stack_rows(
            &[&self.supplied_augmentation, &self.residual_shapes],
            self.spectra.cols,
        )
    }

    /// `diagnostics(model, X, [], Augmentation=Q)`.
    pub fn diagnostics(&self, x: &Mat, extra: Option<&Mat>) -> Result<PaclsDetail> {
        let p = self.spectra.cols;
        if x.cols != p {
            return Err(feature_mismatch("Spectral width must match calibration."));
        }
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite.",
            ));
        }
        let mut library = stack_rows(
            &[
                &self.spectra,
                &self.supplied_augmentation,
                &self.residual_shapes,
            ],
            p,
        );
        let mut projection = self.projection.clone();
        if let Some(e) = extra {
            if !e.data.is_empty() {
                if !e.is_finite() {
                    return Err(Error::new(
                        "MATLAB:validators:mustBeFinite",
                        "Augmentation must be finite.",
                    ));
                }
                library = stack_rows(&[&library, &shapes(e, p)?], p);
                projection = projector(&library, self.options.condition_tolerance)?.0;
            }
        }
        let k = self.spectra.rows;
        let coefficients = mul(x, &projection);
        let reconstruction = mul(&coefficients, &library);
        let residuals = sub(x, &reconstruction);
        let q = q_residuals(&residuals);
        Ok(PaclsDetail {
            concentrations: coefficients.select_columns(0, k),
            augmentation_scores: coefficients.select_columns(k, coefficients.cols),
            reconstruction,
            residuals,
            q_residuals: q,
        })
    }
}

// ------------------------------------------------------------------ MCR

#[derive(Clone, Debug)]
pub struct McrOptions {
    pub num_components: usize,
    pub initial_spectra: Option<Mat>,
    /// Up to k rows; NaN entries are free.
    pub known_spectra: Option<Mat>,
    /// One entry (all components) or k.
    pub concentration_nonnegative: Vec<bool>,
    pub spectrum_nonnegative: Vec<bool>,
    pub closure: bool,
    pub closure_total: f64,
    pub max_iterations: usize,
    pub tolerance: f64,
    pub seed: u32,
    pub num_starts: usize,
}

impl Default for McrOptions {
    fn default() -> Self {
        Self {
            num_components: 2,
            initial_spectra: None,
            known_spectra: None,
            concentration_nonnegative: vec![true],
            spectrum_nonnegative: vec![true],
            closure: false,
            closure_total: 1.0,
            max_iterations: 200,
            tolerance: 1e-8,
            seed: 0,
            num_starts: 1,
        }
    }
}

/// One start of the ALS (`runStart`).
#[derive(Clone, Debug)]
pub struct McrStart {
    pub spectra: Mat,
    pub concentrations: Mat,
    pub objective_history: Vec<f64>,
    pub normalized_objective_history: Vec<f64>,
    pub iterations: usize,
    pub converged: bool,
    pub status: &'static str,
    /// The normalised objective of the step MCR.m's rule rejected, if any.
    pub rejected_objective: Option<f64>,
}

/// A fitted MCR model.
#[derive(Clone, Debug)]
pub struct Mcr {
    pub options: McrOptions,
    /// k x p resolved spectra.
    pub spectra: Mat,
    /// n x k concentrations of the fitted spectra.
    pub calibration_concentrations: Mat,
    /// Sum of squared residuals: start, then every accepted iteration.
    pub objective_history: Vec<f64>,
    /// The same divided by the energy of X (both scaled by max|X|).
    pub normalized_objective_history: Vec<f64>,
    pub num_iterations: usize,
    pub converged: bool,
    pub termination_reason: &'static str,
    pub start_objectives: Vec<f64>,
    pub normalized_start_objectives: Vec<f64>,
    /// 0-based index of the start kept (PATworks' SelectedStart minus 1).
    pub selected_start: usize,
    /// The kept start's normalised objective of the step its rule rejected
    /// (not in PATworks, which discards it), for checking that rule.
    pub rejected_objective: Option<f64>,
    cmask: Vec<bool>,
}

/// What MCR `diagnostics` / `predict` return.
#[derive(Clone, Debug)]
pub struct McrDetail {
    pub concentrations: Mat,
    pub reconstruction: Mat,
    pub residuals: Mat,
    pub q_residuals: Vec<f64>,
}

fn expand_mask(mask: &[bool], count: usize) -> Result<Vec<bool>> {
    if mask.len() == 1 {
        Ok(vec![mask[0]; count])
    } else if mask.len() == count {
        Ok(mask.to_vec())
    } else {
        Err(Error::new(
            "patworks:decomposition:ConstraintSize",
            "A nonnegativity mask must be scalar or match component count.",
        ))
    }
}

impl McrOptions {
    fn validate(&self) -> Result<()> {
        if self.num_components < 1 || self.max_iterations < 1 || self.num_starts < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumComponents, MaxIterations and NumStarts must be positive whole numbers.",
            ));
        }
        if !(self.tolerance.is_finite() && self.tolerance > 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Tolerance must be a positive finite number.",
            ));
        }
        if !(self.closure_total.is_finite() && self.closure_total > 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "ClosureTotal must be a positive finite number.",
            ));
        }
        if let Some(s) = &self.initial_spectra {
            if !s.is_finite() {
                return Err(Error::new(
                    "MATLAB:validators:mustBeFinite",
                    "InitialSpectra must be finite.",
                ));
            }
        }
        Ok(())
    }

    fn solver(&self) -> (BlockSettings, Option<f64>) {
        (
            BlockSettings {
                tolerance: self.tolerance.min(1e-10),
                max_iterations: 500.max(10 * self.num_components),
            },
            if self.closure {
                Some(self.closure_total)
            } else {
                None
            },
        )
    }

    /// `constraints`: the two masks and the known entries (k x width, NaN free).
    fn constraints(&self, width: usize) -> Result<(Vec<bool>, Vec<bool>, Mat)> {
        let k = self.num_components;
        let cmask = expand_mask(&self.concentration_nonnegative, k)?;
        let smask = expand_mask(&self.spectrum_nonnegative, k)?;
        let mut known = Mat {
            rows: k,
            cols: width,
            data: vec![f64::NAN; k * width],
        };
        if let Some(f) = &self.known_spectra {
            if !f.data.is_empty() {
                if f.rows > k || f.cols != width || f.data.iter().any(|v| v.is_infinite()) {
                    return Err(Error::new(
                        "patworks:decomposition:KnownSpectraSize",
                        "KnownSpectra must be finite/NaN with input width and at most NumComponents rows.",
                    ));
                }
                known.data[..f.data.len()].copy_from_slice(&f.data);
            }
        }
        for i in 0..k {
            if smask[i] && known.row(i).iter().any(|v| *v < 0.0) {
                return Err(Error::new(
                    "patworks:decomposition:NegativeFixedSpectra",
                    "Known spectra violate requested nonnegativity.",
                ));
            }
        }
        Ok((cmask, smask, known))
    }
}

/// `objectiveValue`: (normalised, absolute) sum of squared residuals.
fn objective(x: &Mat, c: &Mat, s: &Mat, data_scale: f64, reference: f64) -> Result<(f64, f64)> {
    let fit = mul(c, s);
    let mut absolute = 0.0;
    let mut scaled = 0.0;
    for (a, b) in x.data.iter().zip(&fit.data) {
        let r = a - b;
        absolute += r * r;
        let rs = r / data_scale;
        scaled += rs * rs;
    }
    let normalized = scaled / reference;
    if !normalized.is_finite() {
        return Err(Error::new(
            "patworks:decomposition:NumericalRange",
            "The normalized MCR objective exceeded floating-point range.",
        ));
    }
    Ok((normalized, absolute))
}

impl Mcr {
    /// `fit(MCR(...), X)`.
    pub fn fit(x: &Mat, options: McrOptions) -> Result<Mcr> {
        options.validate()?;
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite.",
            ));
        }
        let k = options.num_components;
        if k >= x.rows.min(x.cols) {
            return Err(Error::new(
                "patworks:decomposition:TooManyComponents",
                "MCR components must be fewer than samples and variables.",
            ));
        }
        let (cmask, smask, known) = options.constraints(x.cols)?;
        if let Some(init) = &options.initial_spectra {
            if init.rows != k || init.cols != x.cols {
                return Err(Error::new(
                    "patworks:decomposition:InitialSpectraSize",
                    "InitialSpectra must have NumComponents rows and input width columns.",
                ));
            }
            for i in 0..k {
                if smask[i] && init.row(i).iter().any(|v| *v < 0.0) {
                    return Err(Error::new(
                        "patworks:decomposition:NegativeInitialSpectra",
                        "Initial spectra violate requested nonnegativity.",
                    ));
                }
            }
        }
        let xt = transpose(x);
        let known_t = transpose(&known);
        let mut starts = Vec::with_capacity(options.num_starts);
        for index in 0..options.num_starts {
            starts.push(run_start(
                x, &xt, index, &cmask, &smask, &known, &known_t, &options,
            )?);
        }
        let objectives: Vec<f64> = starts
            .iter()
            .map(|s| *s.objective_history.last().unwrap())
            .collect();
        let normalized: Vec<f64> = starts
            .iter()
            .map(|s| *s.normalized_objective_history.last().unwrap())
            .collect();
        let mut winner = 0;
        for (i, v) in normalized.iter().enumerate() {
            if *v < normalized[winner] {
                winner = i;
            }
        }
        let chosen = starts.swap_remove(winner);
        Ok(Mcr {
            options,
            spectra: chosen.spectra,
            calibration_concentrations: chosen.concentrations,
            objective_history: chosen.objective_history,
            normalized_objective_history: chosen.normalized_objective_history,
            num_iterations: chosen.iterations,
            converged: chosen.converged,
            termination_reason: chosen.status,
            start_objectives: objectives,
            normalized_start_objectives: normalized,
            selected_start: winner,
            rejected_objective: chosen.rejected_objective,
            cmask,
        })
    }

    /// `diagnostics(model, X)` (and `predict`): concentrations with the
    /// fitted spectra fixed, under the concentration constraints.
    pub fn diagnostics(&self, x: &Mat) -> Result<McrDetail> {
        if x.cols != self.spectra.cols {
            return Err(feature_mismatch("Spectral width must match calibration."));
        }
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite.",
            ));
        }
        let (settings, total) = self.options.solver();
        let c = solve_rows(&self.spectra, x, &self.cmask, None, total, settings)?;
        let reconstruction = mul(&c, &self.spectra);
        let residuals = sub(x, &reconstruction);
        let q = q_residuals(&residuals);
        Ok(McrDetail {
            concentrations: c,
            reconstruction,
            residuals,
            q_residuals: q,
        })
    }
}

/// MCR.m's rule for an iteration whose normalised objective `next` rose
/// above `current`: a rise within `tolerance` (relative, at least eps) is
/// numerical stationarity (converged), a larger one rejects the step.
pub fn rejected_step(next: f64, current: f64, tolerance: f64) -> &'static str {
    if next - current <= tolerance * current.max(f64::EPSILON) {
        "numerical-stationarity"
    } else {
        "nondecreasing-step-rejected"
    }
}

/// The random start of start `index` (0-based): `rand(stream, k, p)` of
/// `RandStream('mt19937ar', Seed=mod(Seed + index, 2^32))`, filled column
/// by column as MATLAB fills a matrix.
pub fn random_start(k: usize, p: usize, seed: u32, index: usize) -> Mat {
    let stream_seed = (seed as u64 + index as u64) % (1u64 << 32);
    let mut stream = Mt19937::matlab(stream_seed as u32);
    let mut s = Mat::zeros(k, p);
    for j in 0..p {
        for i in 0..k {
            s.data[i * p + j] = stream.rand();
        }
    }
    s
}

#[allow(clippy::too_many_arguments)]
fn run_start(
    x: &Mat,
    xt: &Mat,
    index: usize,
    cmask: &[bool],
    smask: &[bool],
    known: &Mat,
    known_t: &Mat,
    options: &McrOptions,
) -> Result<McrStart> {
    let k = options.num_components;
    let mut s = match &options.initial_spectra {
        Some(init) if index == 0 => init.clone(),
        _ => {
            let mut s = random_start(k, x.cols, options.seed, index);
            for i in 0..k {
                if !smask[i] {
                    s.row_mut(i).iter_mut().for_each(|v| *v -= 0.5);
                }
            }
            let frobenius = crate::metrics::norm2(x.data.iter().cloned());
            let mut level = frobenius / (x.data.len() as f64).sqrt();
            if level == 0.0 {
                level = 1.0;
            }
            s.data.iter_mut().for_each(|v| *v *= level);
            s
        }
    };
    for (v, f) in s.data.iter_mut().zip(&known.data) {
        if f.is_finite() {
            *v = *f;
        }
    }
    let (settings, total) = options.solver();
    let mut c = solve_rows(&s, x, cmask, None, total, settings)?;

    let mut data_scale = max_abs(&x.data);
    if data_scale == 0.0 {
        data_scale = 1.0;
    }
    let mut reference: f64 = x
        .data
        .iter()
        .map(|v| (v / data_scale) * (v / data_scale))
        .sum();
    if reference == 0.0 {
        reference = 1.0;
    }
    let (mut current, absolute) = objective(x, &c, &s, data_scale, reference)?;
    let mut history = vec![absolute];
    let mut normalized_history = vec![current];
    let mut iterations = 0;
    let mut converged = false;
    let mut status = "maximum-iterations";
    let mut rejected_objective = None;
    let has_known = known.data.iter().any(|v| !v.is_nan());

    for iteration in 1..=options.max_iterations {
        // S: mixtureBlock(C, X, smask, known): problems are the columns of X.
        let ct = transpose(&c);
        let st = solve_rows(
            &ct,
            xt,
            smask,
            if has_known { Some(known_t) } else { None },
            None,
            settings,
        )?;
        let candidate_s = transpose(&st);
        let candidate_c = solve_rows(&candidate_s, x, cmask, None, total, settings)?;
        let (next, absolute) = objective(x, &candidate_c, &candidate_s, data_scale, reference)?;
        if next > current {
            status = rejected_step(next, current, options.tolerance);
            rejected_objective = Some(next);
            converged = status == "numerical-stationarity";
            break;
        }
        iterations = iteration;
        s = candidate_s;
        c = candidate_c;
        history.push(absolute);
        normalized_history.push(next);
        let improvement = current - next;
        let previous = normalized_history[iteration - 1];
        current = next;
        if improvement <= options.tolerance * previous.max(f64::EPSILON) {
            converged = true;
            status = "relative-objective-tolerance";
            break;
        }
    }
    Ok(McrStart {
        spectra: s,
        concentrations: c,
        objective_history: history,
        normalized_objective_history: normalized_history,
        iterations,
        converged,
        status,
        rejected_objective,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(rows: usize, cols: usize, data: &[f64]) -> Mat {
        Mat::new(rows, cols, data.to_vec()).unwrap()
    }

    #[test]
    fn ls_matches_pseudoinverse() {
        let s = m(2, 4, &[1., 2., 0., 1., 0., 1., 3., 1.]);
        let c = m(3, 2, &[2., -1., 1., 3., 0., 2.]);
        let x = mul(&c, &s);
        let model = Cls::fit(
            &x,
            None,
            ClsOptions {
                algorithm: ClsAlgorithm::Ls,
                pure_spectra: Some(s),
                ..Default::default()
            },
        )
        .unwrap();
        for (a, b) in model.calibration.concentrations.data.iter().zip(&c.data) {
            assert!((a - b).abs() < 1e-11);
        }
    }

    #[test]
    fn single_component_nnls() {
        let s = m(1, 4, &[1., 2., 3., 4.]);
        let x = m(3, 4, &[-1., -2., -3., -4., 0., 0., 0., 0., 2., 4., 6., 8.]);
        let model = Cls::fit(
            &x,
            None,
            ClsOptions {
                pure_spectra: Some(s),
                ..Default::default()
            },
        )
        .unwrap();
        let c = &model.calibration.concentrations.data;
        assert!(c[0].abs() < 1e-12 && c[1].abs() < 1e-12 && (c[2] - 2.0).abs() < 1e-12);
    }

    #[test]
    fn closure_two_components_is_the_clipped_projection() {
        // IterativeOptimizationTest.directBinaryAgreesWithAnalyticProjection
        let s = m(2, 3, &[2., -1., 3., 5., 1., -2.]);
        let x = m(4, 3, &[-4., 2., 5., 3., 1., 5., 9., 4., -7., 1., 0., 2.]);
        let model = Cls::fit(
            &s,
            None,
            ClsOptions {
                algorithm: ClsAlgorithm::Iot,
                pure_spectra: Some(s.clone()),
                ..Default::default()
            },
        )
        .unwrap();
        let d = model.diagnostics(&x).unwrap();
        let contrast: Vec<f64> = (0..3).map(|j| s.get(0, j) - s.get(1, j)).collect();
        let cc = dot(&contrast, &contrast);
        for i in 0..4 {
            let f: f64 = (0..3)
                .map(|j| (x.get(i, j) - s.get(1, j)) * contrast[j])
                .sum::<f64>()
                / cc;
            let f = f.clamp(0.0, 1.0);
            assert!((d.concentrations.get(i, 0) - f).abs() < 1e-13);
            assert!((d.concentrations.get(i, 1) - (1.0 - f)).abs() < 1e-13);
        }
    }

    #[test]
    fn a_rise_within_tolerance_is_stationary_and_a_larger_one_rejected() {
        // MCR.m 330-335: next - current <= Tolerance * max(current, eps).
        assert_eq!(
            rejected_step(1.0 + 1e-9, 1.0, 1e-8),
            "numerical-stationarity"
        );
        assert_eq!(
            rejected_step(1.0 + 1e-7, 1.0, 1e-8),
            "nondecreasing-step-rejected"
        );
        assert_eq!(rejected_step(2.0, 1.0, 1.0), "numerical-stationarity");
        // At a zero objective the allowance is Tolerance * eps.
        assert_eq!(rejected_step(1e-30, 0.0, 1e-8), "numerical-stationarity");
        assert_eq!(
            rejected_step(1e-20, 0.0, 1e-8),
            "nondecreasing-step-rejected"
        );
        // The allowance scales with the current objective, not the rising one:
        // a rise of 2 is beyond 1 * current (1) though within 1 * next (3).
        assert_eq!(rejected_step(3.0, 1.0, 1.0), "nondecreasing-step-rejected");
    }

    #[test]
    fn residual_shapes_of_a_large_matrix_take_the_leading_triplet_route() {
        // 80 x 300 residuals of rank 3 plus small noise: the leading-triplet
        // route gives the same span and leading singular values as the full SVD.
        let (n, p) = (80, 300);
        let mut m = Mat::zeros(n, p);
        for i in 0..n {
            for j in 0..p {
                let (fi, fj) = (i as f64, j as f64);
                m.data[i * p + j] = (fi * 0.3).sin() * (fj * 0.05).cos() * 3.0
                    + (fi * 0.7).cos() * (fj * 0.11).sin() * 2.0
                    + (fi * 1.3 + 0.5).sin() * (fj * 0.023).sin()
                    + 1e-6 * ((fi * 7.1 + fj * 3.3).sin());
            }
        }
        let (fast, s_fast, available) = right_vectors(&m, 3);
        assert_eq!((available, s_fast.len()), (3, 3));
        let full = svd_econ(&m);
        for a in 0..3 {
            assert!((s_fast[a] - full.s[a]).abs() <= 1e-12 * full.s[0]);
            let v = full.v.column(a);
            let cos: f64 = fast.row(a).iter().zip(&v).map(|(x, y)| x * y).sum();
            assert!((cos.abs() - 1.0).abs() < 1e-10, "component {a}: {cos}");
        }
        // Asking for more shapes than the rank falls back to the exact count.
        let (_, s_all, available) = right_vectors(&m, 20);
        assert_eq!(s_all.len(), n);
        assert!(available >= 3);
    }
}
