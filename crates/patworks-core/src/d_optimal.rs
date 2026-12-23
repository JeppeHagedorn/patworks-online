//! D-optimal selection of runs from a candidate list: the search behind
//! `patworks.doe.design(..., Family="d-optimal")`.
//!
//! PATworks calls the Statistics Toolbox's `candexch`, whose source is not
//! available. This is the port's own row exchange, written from the
//! published method: from a random nonsingular start, each chosen row is
//! replaced by the candidate that raises the determinant of the information
//! matrix most, until a whole pass changes nothing (Fedorov, V.V. (1972),
//! Theory of Optimal Experiments; the row-by-row variant is Cook, R.D. and
//! Nachtsheim, C.J. (1980), Technometrics 22, 315-324). With `M = X'X + F'F`
//! and `d(a, b) = a' M^-1 b`, exchanging row i for candidate j multiplies
//! `det M` by `(1 + d(j, j)) (1 - d(i, i)) + d(i, j)^2`.
//!
//! Same criterion as MATLAB's, other plans for a seed. What may differ:
//! the random starts, the order in which rows are exchanged, ties (here the
//! lowest candidate index, ratios within 1e-9 counting as equal), the
//! number of passes (`candexch` stops after 10 iterations by default; here a
//! start runs until no exchange helps, at most [`MAX_PASSES`] passes) and
//! the order of the rows (here ascending candidate index). The best of a few
//! starts is often good but is **not** a certified optimum, and several
//! starts agreeing on one plan do not prove it.

use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::{dot, Mat};
use crate::mt19937::Mt19937;
use crate::permutation::randperm;
use crate::sort::sort_usize;

/// A start that still improves after this many passes is stopped.
pub const MAX_PASSES: usize = 100;
/// Relative gain an exchange must bring, and the difference in log
/// determinant below which two starts count as equally good.
const GAIN: f64 = 1e-9;

/// `log det(X'X)` of the rows given, afresh by QR; `-inf` with fewer rows
/// than columns or a zero pivot.
pub fn log_det_information(rows: &[&[f64]], terms: usize) -> f64 {
    if rows.len() < terms {
        return f64::NEG_INFINITY;
    }
    let r = r_factor(rows, terms);
    2.0 * (0..terms).map(|i| r[i * terms + i].abs().ln()).sum::<f64>()
}

fn r_factor(rows: &[&[f64]], q: usize) -> Vec<f64> {
    let columns: Vec<Vec<f64>> = (0..q)
        .map(|j| rows.iter().map(|r| r[j]).collect())
        .collect();
    Qr::new(&columns).r_by_rows()
}

/// Every row `m` of `matrix` replaced by the `z` with `z R = m`, for an upper
/// triangular R (row-major).
pub(crate) fn divide_by_r(matrix: &Mat, r: &[f64]) -> Mat {
    let q = matrix.cols;
    let mut out = matrix.clone();
    for i in 0..matrix.rows {
        let row = out.row_mut(i);
        for a in 0..q {
            let mut value = row[a];
            for k in 0..a {
                value -= row[k] * r[k * q + a];
            }
            row[a] = value / r[a * q + a];
        }
    }
    out
}

/// `out = m x` for a symmetric q x q `m`.
fn times(m: &[f64], x: &[f64], out: &mut [f64]) {
    let q = x.len();
    for (i, o) in out.iter_mut().enumerate() {
        *o = dot(&m[i * q..(i + 1) * q], x);
    }
}

/// Adds the part of `x` outside the span of `basis` (orthonormal) to it, by
/// Gram-Schmidt twice; false when `x` lies inside.
fn extend_basis(basis: &mut Vec<Vec<f64>>, x: &[f64]) -> bool {
    let length = dot(x, x).sqrt();
    let mut v = x.to_vec();
    for _ in 0..2 {
        for b in basis.iter() {
            let p = dot(&v, b);
            for (a, y) in v.iter_mut().zip(b) {
                *a -= p * y;
            }
        }
    }
    let rest = dot(&v, &v).sqrt();
    if !(rest > 1e-8 * length) {
        return false;
    }
    v.iter_mut().for_each(|a| *a /= rest);
    basis.push(v);
    true
}

/// The start being improved.
struct Current {
    chosen: Vec<usize>,
    /// How often each candidate is chosen.
    used: Vec<u32>,
    inverse: Vec<f64>,
    /// `d(j, j)` of every candidate.
    leverage: Vec<f64>,
    pass: usize,
    slot: usize,
    changed: bool,
}

/// The finished search.
#[derive(Clone, Debug, PartialEq)]
pub struct Selection {
    /// 0-based candidate rows, ascending.
    pub rows: Vec<usize>,
    /// `log det(X'X + F'F)`, F the fixed rows as the search got them. A
    /// plan of K replicates divides them by `sqrt(K)`; its own log
    /// determinant is then this plus `terms ln K`.
    pub log_det: f64,
    /// Final log determinant of every start.
    pub starts: Vec<f64>,
    /// Starts stopped by [`MAX_PASSES`] while still improving.
    pub unfinished_starts: usize,
}

impl Selection {
    /// Starts that reached the best determinant found. Few such starts are a
    /// reason to use more; many prove nothing.
    pub fn starts_at_best(&self) -> usize {
        let best = self.log_det;
        self.starts.iter().filter(|v| **v >= best - GAIN).count()
    }
}

/// The exchange search, run in steps so that a caller can show progress or
/// stop.
pub struct ExchangeSearch {
    candidates: Mat,
    fixed: Mat,
    /// Both, with the columns of [candidates; fixed] orthonormalised:
    /// determinant ratios do not change, their rounding does.
    z: Mat,
    z_fixed: Mat,
    count: usize,
    num_starts: usize,
    distinct: bool,
    current: Option<Current>,
    best: Option<(Vec<usize>, f64)>,
    starts: Vec<f64>,
    unfinished: usize,
}

impl ExchangeSearch {
    /// Choose `count` rows of `candidates` (model matrix) beside the rows
    /// `fixed`. `r` is an R factor of the two stacked (any full-rank scaling
    /// of them); `distinct`: a candidate at most once.
    pub fn new(
        candidates: Mat,
        fixed: Mat,
        r: &[f64],
        count: usize,
        num_starts: usize,
        distinct: bool,
    ) -> ExchangeSearch {
        debug_assert!(count > 0 && num_starts > 0 && candidates.cols == fixed.cols);
        debug_assert!(!distinct || count <= candidates.rows);
        ExchangeSearch {
            z: divide_by_r(&candidates, r),
            z_fixed: divide_by_r(&fixed, r),
            candidates,
            fixed,
            count,
            num_starts,
            distinct,
            current: None,
            best: None,
            starts: Vec::new(),
            unfinished: 0,
        }
    }

    /// Finished starts over all starts.
    pub fn progress(&self) -> f64 {
        self.starts.len() as f64 / self.num_starts as f64
    }

    pub fn is_done(&self) -> bool {
        self.starts.len() == self.num_starts
    }

    /// Work until about `work` multiply-adds are spent, at least one unit (so
    /// that a loop also ends with 0 or NaN); true when every start is
    /// finished. The result does not depend on how the work is divided.
    pub fn step(&mut self, stream: &mut Mt19937, work: f64) -> Result<bool> {
        let (nc, q) = (self.z.rows as f64, self.z.cols as f64);
        let mut spent = 0.0;
        while !self.is_done() {
            match self.current.take() {
                None => {
                    let start = self.random_start(stream)?;
                    self.current = Some(start);
                    spent += nc * q * q;
                }
                Some(mut c) => {
                    if c.slot == self.count {
                        if !c.changed || c.pass == MAX_PASSES {
                            self.unfinished += usize::from(c.changed);
                            self.finish_start(c.chosen);
                            continue;
                        }
                        c.slot = 0;
                    }
                    if c.slot == 0 {
                        c.pass += 1;
                        c.changed = false;
                        self.refresh(&mut c);
                        spent += (nc + 2.0 * self.count as f64) * q * q;
                    }
                    let exchanged = self.exchange(&mut c);
                    spent += nc * q * if exchanged { 3.0 } else { 1.0 };
                    c.slot += 1;
                    self.current = Some(c);
                }
            }
            if !(spent < work) {
                break;
            }
        }
        Ok(self.is_done())
    }

    /// The best plan of the finished starts.
    pub fn finish(self) -> Option<Selection> {
        let (rows, log_det) = self.best?;
        Some(Selection {
            rows,
            log_det,
            starts: self.starts,
            unfinished_starts: self.unfinished,
        })
    }

    /// Candidates in random order: first those that raise the rank, then the
    /// others until `count` are chosen, so a start is never singular.
    fn random_start(&self, stream: &mut Mt19937) -> Result<Current> {
        let (nc, q) = (self.z.rows, self.z.cols);
        let order = randperm(stream, nc);
        let mut basis = Vec::with_capacity(q);
        for i in 0..self.z_fixed.rows {
            if basis.len() < q {
                extend_basis(&mut basis, self.z_fixed.row(i));
            }
        }
        let mut chosen = Vec::with_capacity(self.count);
        let mut used = vec![0u32; nc];
        for &i in &order {
            if basis.len() == q {
                break;
            }
            if extend_basis(&mut basis, self.z.row(i)) {
                chosen.push(i);
                used[i] = 1;
            }
        }
        if basis.len() < q || chosen.len() > self.count {
            return Err(Error::new(
                "patworks:doe:RankDeficient",
                "The distinct settings that fit in the budget cannot identify the stated model terms.",
            ));
        }
        for &i in order.iter().cycle() {
            if chosen.len() == self.count {
                break;
            }
            if self.distinct && used[i] > 0 {
                continue;
            }
            chosen.push(i);
            used[i] += 1;
        }
        Ok(Current {
            chosen,
            used,
            inverse: vec![0.0; q * q],
            leverage: vec![0.0; nc],
            pass: 0,
            slot: 0,
            changed: false,
        })
    }

    /// The inverse information matrix and the leverages afresh:
    /// `M^-1 = R^-1 R^-T`.
    fn refresh(&self, c: &mut Current) {
        let q = self.z.cols;
        let rows: Vec<&[f64]> = c
            .chosen
            .iter()
            .map(|&i| self.z.row(i))
            .chain((0..self.z_fixed.rows).map(|i| self.z_fixed.row(i)))
            .collect();
        let r = r_factor(&rows, q);
        let mut ri = vec![0.0; q * q];
        for col in 0..q {
            for i in (0..=col).rev() {
                let mut value = if i == col { 1.0 } else { 0.0 };
                for k in i + 1..=col {
                    value -= r[i * q + k] * ri[k * q + col];
                }
                ri[i * q + col] = value / r[i * q + i];
            }
        }
        for a in 0..q {
            for b in 0..q {
                let from = a.max(b);
                c.inverse[a * q + b] = dot(
                    &ri[a * q + from..(a + 1) * q],
                    &ri[b * q + from..(b + 1) * q],
                );
            }
        }
        let mut v = vec![0.0; q];
        for j in 0..self.z.rows {
            times(&c.inverse, self.z.row(j), &mut v);
            c.leverage[j] = dot(&v, self.z.row(j));
        }
    }

    /// Exchange the row at `c.slot` for the best candidate, if one helps.
    fn exchange(&self, c: &mut Current) -> bool {
        let q = self.z.cols;
        let i = c.chosen[c.slot];
        let mut v = vec![0.0; q];
        times(&c.inverse, self.z.row(i), &mut v);
        let di = c.leverage[i];
        let (mut best, mut ratio) = (i, 1.0);
        for j in 0..self.z.rows {
            if self.distinct && c.used[j] > 0 {
                continue;
            }
            let dij = dot(&v, self.z.row(j));
            let gain = (1.0 + c.leverage[j]) * (1.0 - di) + dij * dij;
            if gain > ratio * (1.0 + GAIN) {
                (best, ratio) = (j, gain);
            }
        }
        if best == i {
            return false;
        }
        c.used[i] -= 1;
        c.used[best] += 1;
        c.chosen[c.slot] = best;
        c.changed = true;
        // Sherman-Morrison: add the new row, then remove the old one.
        for (x, sign) in [(best, 1.0), (i, -1.0)] {
            times(&c.inverse, self.z.row(x), &mut v);
            let g = sign / (1.0 + sign * dot(&v, self.z.row(x)));
            for a in 0..q {
                for b in 0..q {
                    c.inverse[a * q + b] -= g * v[a] * v[b];
                }
            }
            for j in 0..self.z.rows {
                let t = dot(&v, self.z.row(j));
                c.leverage[j] -= g * t * t;
            }
        }
        true
    }

    fn finish_start(&mut self, mut chosen: Vec<usize>) {
        sort_usize(&mut chosen);
        let rows: Vec<&[f64]> = chosen
            .iter()
            .map(|&i| self.candidates.row(i))
            .chain((0..self.fixed.rows).map(|i| self.fixed.row(i)))
            .collect();
        let log_det = log_det_information(&rows, self.candidates.cols);
        self.starts.push(log_det);
        if self.best.as_ref().map_or(true, |b| log_det > b.1 + GAIN) {
            self.best = Some((chosen, log_det));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_start_stopped_while_improving_is_counted() {
        // No known case needs MAX_PASSES passes, so the state is set by hand.
        for (pass, changed, unfinished) in [
            (MAX_PASSES, true, 1),
            (MAX_PASSES, false, 0),
            (MAX_PASSES - 1, true, 0),
        ] {
            let candidates = Mat::new(3, 2, vec![1.0, -1.0, 1.0, 0.0, 1.0, 1.0]).unwrap();
            let r = r_factor(&[&[1.0, -1.0], &[1.0, 0.0], &[1.0, 1.0]], 2);
            let mut search = ExchangeSearch::new(candidates, Mat::zeros(0, 2), &r, 2, 1, true);
            let mut stream = Mt19937::matlab(1);
            assert!(!search.step(&mut stream, 0.0).unwrap());
            let c = search.current.as_mut().unwrap();
            (c.pass, c.slot, c.changed) = (pass, 2, changed);
            while !search.step(&mut stream, 0.0).unwrap() {}
            assert_eq!(search.finish().unwrap().unfinished_starts, unfinished);
        }
    }
}
