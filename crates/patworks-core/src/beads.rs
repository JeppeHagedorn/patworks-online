//! `patworks.preprocessing.BEADS`: baseline estimation and denoising with
//! sparsity (Ning, Selesnick and Duval 2014). Each spectrum is split into a
//! smooth baseline, a signal of peaks (sparse, mostly positive, with sparse
//! first and second differences) and noise.
//!
//! The spectrum `y` is mirrored at both ends and filtered by the zero-phase
//! high-pass `H = B A^-1`: `B` holds `(-z + 2 - 1/z)^d` on its diagonals and
//! `A = B + C` with `C` from `c (z + 2 + 1/z)^d`. A fixed number of rounds then
//! solves `(M + H'H) x = H'H y - lambda0 (1 - r)/2` for the signal `x`, `M`
//! from the last one, and the baseline is what the low-pass leaves of `y - x`.
//! Two solvers for the same equations, as in PATworks:
//!
//! - `original`: `x = A Q^-1 (...)` with the banded `Q = B'B + A'MA`. The
//!   condition of `A` enters twice, so large counts, a low cutoff and order 2
//!   cost digits. PATworks returns what is left; here the error of the answer
//!   is found after the last round, by solving once more for what the equations
//!   miss, with a warning from [`DOUBTFUL`] and an error from [`WRONG`]. (How far
//!   the equations are missed does not tell: 8e-6 was seen with a spectrum that
//!   was off by 5 % of its height.)
//! - `pcg`: conjugate gradients on `x` itself, to a residual of 5e-14, checked
//!   at 1e-9 (on large counts the error of the answer is found instead, as the
//!   digits do not allow such a residual). The matrix that helps them along is `A Q^-1 A'` where `Q` has a
//!   factor (2 or 3 steps a round), and PATworks' `M + I` (16 to 18) where it
//!   has none.
//!
//! Nothing is learned from the spectra but the padding, which follows from
//! their width.

use crate::error::{Error, Result};
use crate::matrix::{dot, norm};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Solver {
    Original,
    Pcg,
}

/// The options, PATworks' names.
#[derive(Clone, Debug, PartialEq)]
pub struct Beads {
    pub solver: Solver,
    /// Cycles per variable, between 0 and 0.5.
    pub cutoff: f64,
    pub filter_order: usize,
    pub asymmetry: f64,
    pub lambdas: [f64; 3],
    pub max_iterations: usize,
    /// `None`: `ceil(0.5 / cutoff)`.
    pub padding: Option<usize>,
    /// Return the peaks alone instead of the spectrum minus its baseline.
    pub denoised: bool,
}

/// The error of the `original` solver's answer, of the highest value of the
/// spectrum, from which it warns, and from which it refuses. The error is that
/// of the last round; what the rounds before it left can add several times that.
/// So this is no bound on the answer: beside `pcg`, 36 of 9,163 constructed
/// spectra of 300 to 100,000 counts that pass were off by more than 0.001, by
/// 0.007 at most, nearly all at order 2 or a low cutoff.
pub const DOUBTFUL: f64 = 1e-4;
const WRONG: f64 = 5e-4;
/// The error that `pcg` allows its answer, of the highest value of the signal,
/// where the residual cannot be judged.
const ANSWER: f64 = 1e-7;
/// The rule of thumb behind the height warning: the first weight should be at
/// least this part of the height of the spectra; four times it is the advice.
const LEAST_WEIGHT: f64 = 0.01;

/// One spectrum, split.
pub struct Split {
    pub baseline: Vec<f64>,
    pub signal: Vec<f64>,
    /// Of the equations of the last round, relative to their right-hand side:
    /// it does not tell how far the answer is off.
    pub residual: f64,
    /// How far the answer of `original` is off, of the highest value of the
    /// spectrum; `None` for `pcg`, which answers to 1e-7 or not at all.
    pub error: Option<f64>,
}

/// The filter matrices for spectra of one width.
#[derive(Clone, Debug, PartialEq)]
pub struct FittedBeads {
    options: Beads,
    /// Variables of a spectrum, and those mirrored onto each end.
    p: usize,
    pub padding: usize,
    /// Rows of the banded Toeplitz matrices `A`, `B` and `C`, `-d..=d`.
    a: Vec<f64>,
    b: Vec<f64>,
    c: Vec<f64>,
    factor: Factor,
    /// Lower band of `B'B`.
    bb: Band,
}

fn no_solution(message: &str) -> Error {
    Error::new("patworks:preprocessing:BEADSConvergence", message)
}

/// The largest absolute value.
fn top(v: &[f64]) -> f64 {
    v.iter().fold(0.0, |m, v| m.max(v.abs()))
}

/// What `original` says where it has too few digits: `error` is that of its
/// answer, of the highest value of the spectrum, if there is an answer.
fn cannot_hold(error: Option<f64>) -> Error {
    let found = match error {
        Some(part) if part < 1.0 => format!(
            "would be off by about {} % of the highest value of the spectrum",
            short(100.0 * part, false)
        ),
        _ => "finds no answer here".to_string(),
    };
    no_solution(&format!(
        "The original solver of BEADS {found}: it runs out of digits on large counts, at a low cutoff and with filter order 2. Use solver: \"pcg\". On large counts it also helps to divide the spectra by their height, with lambdas of about [0.04, 0.4, 0.32]: they are in the units of the spectra."
    ))
}

impl Beads {
    pub fn fit(&self, p: usize) -> Result<FittedBeads> {
        let d = self.filter_order;
        if p < 2 * d + 3 {
            return Err(Error::new(
                "patworks:preprocessing:TooFewFeatures",
                format!(
                    "BEADS needs at least {} variables; there are {p}.",
                    2 * d + 3
                ),
            ));
        }
        // A cutoff near 0 asks for more than any spectrum has: the cast stops
        // at the largest integer.
        let padding = self
            .padding
            .unwrap_or((0.5 / self.cutoff).ceil() as usize)
            .min(p - 1);
        let n = p + 2 * padding;
        let (mut b, mut c) = (vec![1.0], vec![1.0]);
        for _ in 0..d {
            b = convolve(&b, [-1.0, 2.0, -1.0]);
            c = convolve(&c, [1.0, 2.0, 1.0]);
        }
        let angle = (2.0 * std::f64::consts::PI * self.cutoff).cos();
        let alpha = ((1.0 - angle) / (1.0 + angle)).powi(d as i32);
        c.iter_mut().for_each(|v| *v *= alpha);
        let a: Vec<f64> = b.iter().zip(&c).map(|(b, c)| b + c).collect();
        let mut filter = Band::zeros(n, d);
        let mut bb = Band::zeros(n, 2 * d);
        for i in 0..n {
            for j in i.saturating_sub(2 * d)..=i {
                if i - j <= d {
                    filter.set(i, j, a[d + i - j]);
                }
                // Rows m of B that reach both columns, without those cut off.
                bb.set(
                    i,
                    j,
                    (i.saturating_sub(d)..=(j + d).min(n - 1))
                        .map(|m| b[m + d - i] * b[m + d - j])
                        .sum(),
                );
            }
        }
        let factor = filter.cholesky().ok_or_else(|| {
            no_solution(
                "The BEADS filter cannot be factored: the cutoff is too low for this filter order.",
            )
        })?;
        Ok(FittedBeads {
            options: self.clone(),
            p,
            padding,
            a,
            b,
            c,
            factor,
            bb,
        })
    }

    /// A warning when the first weight is small against `height`, that of the
    /// spectra: background then stays in the corrected ones.
    pub fn weigh(&self, height: f64) -> Option<String> {
        if self.lambdas[0] >= LEAST_WEIGHT * height {
            return None;
        }
        let part = |share: f64| short(4.0 * LEAST_WEIGHT * height * share, false);
        Some(format!(
            "The spectra are about {} high and the first weight is {}. BEADS will keep part of the background in the corrected spectra. Try lambdas: [{}, {}, {}]{}, or normalise the spectra before this step, with lambdas of about 0.04, 0.4 and 0.32 times their new height.",
            short(height, true),
            self.lambdas[0],
            part(1.0),
            part(10.0),
            part(8.0),
            // The larger the numbers, the more digits `original` loses.
            if height >= 1000.0 && self.solver == Solver::Original {
                " with solver: \"pcg\""
            } else {
                ""
            }
        ))
    }
}

/// Three digits, whole numbers from 100 on, and commas for a reader.
fn short(value: f64, commas: bool) -> String {
    let exponent = value.abs().log10().floor() as i32;
    if !(-4..15).contains(&exponent) {
        return format!("{value:.1e}");
    }
    let rounded: f64 = format!("{value:.2e}").parse().unwrap_or(value);
    let text = format!("{rounded}");
    if !commas || exponent < 3 {
        return text;
    }
    let mut out = String::new();
    for (k, digit) in text.chars().enumerate() {
        if k > 0 && (text.len() - k) % 3 == 0 {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

fn convolve(v: &[f64], with: [f64; 3]) -> Vec<f64> {
    let mut out = vec![0.0; v.len() + 2];
    for (i, x) in v.iter().enumerate() {
        for (j, y) in with.iter().enumerate() {
            out[i + j] += x * y;
        }
    }
    out
}

/// `T v` for the banded Toeplitz matrix with rows `t`, cut off at the ends.
fn toeplitz(t: &[f64], v: &[f64]) -> Vec<f64> {
    let (d, n) = (t.len() / 2, v.len());
    (0..n)
        .map(|i| {
            let from = i.saturating_sub(d);
            let to = (i + d).min(n - 1);
            dot(&t[from + d - i..=to + d - i], &v[from..=to])
        })
        .collect()
}

impl FittedBeads {
    /// Mirror the ends, without repeating the end points.
    fn extend(&self, y: &[f64]) -> Vec<f64> {
        let (p, m) = (self.p, self.padding);
        let left = y[1..=m].iter().rev();
        let right = y[p - 1 - m..p - 1].iter().rev();
        left.chain(y).chain(right).copied().collect()
    }

    /// `A^-1 v`.
    fn unfilter(&self, mut v: Vec<f64>) -> Vec<f64> {
        self.factor.solve(&mut v);
        v
    }

    /// `H'H v` with `H = I - C A^-1`.
    fn high_twice(&self, v: &[f64]) -> Vec<f64> {
        let low = toeplitz(&self.c, &self.unfilter(v.to_vec()));
        let high: Vec<f64> = v.iter().zip(&low).map(|(v, l)| v - l).collect();
        let low = self.unfilter(toeplitz(&self.c, &high));
        high.iter().zip(&low).map(|(h, l)| h - l).collect()
    }

    /// `M`, the penalties' weights around `x`.
    fn penalty(&self, x: &[f64], m: &mut Band) {
        let o = &self.options;
        let n = x.len();
        m.data.fill(0.0);
        let own = o.lambdas[0] * (1.0 + o.asymmetry) / 2.0;
        for (i, v) in x.iter().enumerate() {
            m.add(i, i, own / v.abs().max(1e-6));
        }
        let smooth = |v: f64| (v * v + 1e-6).sqrt();
        for i in 0..n - 1 {
            let w = o.lambdas[1] / smooth(x[i + 1] - x[i]);
            m.add(i, i, w);
            m.add(i + 1, i + 1, w);
            m.add(i + 1, i, -w);
        }
        for i in 0..n - 2 {
            let w = o.lambdas[2] / smooth(x[i] - 2.0 * x[i + 1] + x[i + 2]);
            m.add(i, i, w);
            m.add(i + 1, i + 1, 4.0 * w);
            m.add(i + 2, i + 2, w);
            m.add(i + 1, i, -2.0 * w);
            m.add(i + 2, i + 1, -2.0 * w);
            m.add(i + 2, i, w);
        }
    }

    /// The factor of `Q = B'B + A'MA`, if it has one.
    fn system(&self, m: &Band, t: &mut [f64], q: &mut Band) -> Option<Factor> {
        let (d, n) = (self.options.filter_order, m.n);
        let reach = 2 + d;
        let wide = 2 * reach + 1;
        // T = M A, row by row: T(i, j) at t[i * wide + j + reach - i].
        t.fill(0.0);
        for i in 0..n {
            let row = &mut t[i * wide..(i + 1) * wide];
            for k in i.saturating_sub(2)..=(i + 2).min(n - 1) {
                let v = m.get(i.max(k), i.min(k));
                // Columns k - d ..= k + d; those outside the matrix are not read.
                let from = k + reach - i - d;
                for (r, a) in row[from..].iter_mut().zip(&self.a) {
                    *r += v * a;
                }
            }
        }
        for i in 0..n {
            for j in i.saturating_sub(q.k)..=i {
                let mut v = if i - j <= self.bb.k {
                    self.bb.get(i, j)
                } else {
                    0.0
                };
                for k in i.saturating_sub(d)..=(i + d).min(n - 1).min(j + reach) {
                    if k + reach >= j {
                        v += self.a[k + d - i] * t[k * wide + j + reach - k];
                    }
                }
                q.set(i, j, v);
            }
        }
        q.cholesky()
    }

    pub fn split(&self, y: &[f64]) -> Result<Split> {
        let o = &self.options;
        let y = self.extend(y);
        let n = y.len();
        let d = o.filter_order;
        let pull = o.lambdas[0] * (1.0 - o.asymmetry) / 2.0;
        let mut right = self.high_twice(&y);
        right.iter_mut().for_each(|v| *v -= pull);
        // The same, in the coordinates A^-1 x of `original`.
        let inner: Vec<f64> = {
            let ones = toeplitz(&self.a, &vec![pull; n]);
            let own = self.bb.times(&self.unfilter(y.clone()));
            own.iter().zip(&ones).map(|(v, o)| v - o).collect()
        };
        let mut x = y.clone();
        let mut m = Band::zeros(n, 2);
        let mut q = Band::zeros(n, 2 + 2 * d);
        let mut t = vec![0.0; n * (2 * (2 + d) + 1)];
        let mut residual = 0.0;
        let mut last = None;
        for _ in 0..o.max_iterations {
            self.penalty(&x, &mut m);
            let system = self.system(&m, &mut t, &mut q);
            x = match (o.solver, system) {
                (Solver::Original, Some(factor)) => {
                    let mut z = inner.clone();
                    factor.solve(&mut z);
                    last = Some(factor);
                    toeplitz(&self.a, &z)
                }
                (Solver::Original, None) => return Err(cannot_hold(None)),
                (Solver::Pcg, system) => {
                    let near = system.and_then(|factor| {
                        self.gradients(&right, &m, |v| self.through(&factor, v))
                    });
                    let found = near.or_else(|| {
                        let mut plus = m.clone();
                        (0..n).for_each(|i| plus.add(i, i, 1.0));
                        let factor = plus.cholesky()?;
                        self.gradients(&right, &m, |v| {
                            let mut z = v.to_vec();
                            factor.solve(&mut z);
                            z
                        })
                    });
                    let (x, left) = found.ok_or_else(|| {
                        no_solution("BEADS could not verify the signal solve. Divide the spectra by their height, with lambdas of about [0.04, 0.4, 0.32] (they are in the units of the spectra), or take a higher cutoff: both are easier to solve.")
                    })?;
                    residual = left;
                    x
                }
            };
        }
        let rest: Vec<f64> = y.iter().zip(&x).map(|(y, x)| y - x).collect();
        let inside = self.unfilter(rest.clone());
        let low: Vec<f64> = match o.solver {
            Solver::Original => {
                let high = toeplitz(&self.b, &inside);
                rest.iter().zip(&high).map(|(v, h)| v - h).collect()
            }
            Solver::Pcg => toeplitz(&self.c, &inside),
        };
        let mut error = None;
        if let Some(factor) = &last {
            residual = self.residual(&right, &m, &x);
            let missed = self.missed(&right, &m, &x);
            let off = self.conjugate(&missed, &m, |v| self.through(factor, v), 1e-3);
            let part = off.map_or(f64::NAN, |off| {
                // The baseline that goes with the better signal, by the way that keeps more digits.
                let better: Vec<f64> = rest.iter().zip(&off).map(|(r, o)| r - o).collect();
                let better = toeplitz(&self.c, &self.unfilter(better));
                let moved: Vec<f64> = low.iter().zip(&better).map(|(a, b)| a - b).collect();
                // (The penalties are rounded off at 1e-6: below that a height says nothing.)
                top(&off).max(top(&moved)) / top(&y).max(1e-6)
            });
            if part.is_nan() || part > WRONG {
                return Err(cannot_hold(Some(part)));
            }
            error = Some(part);
        }
        let keep = self.padding..self.padding + self.p;
        Ok(Split {
            baseline: low[keep.clone()].to_vec(),
            signal: x[keep].to_vec(),
            residual,
            error,
        })
    }

    /// `A Q^-1 A' v` with the factor of `Q`: nearly the inverse of `M + H'H`.
    fn through(&self, factor: &Factor, v: &[f64]) -> Vec<f64> {
        let mut z = toeplitz(&self.a, v);
        factor.solve(&mut z);
        toeplitz(&self.a, &z)
    }

    /// `right - (M + H'H) x`.
    fn missed(&self, right: &[f64], m: &Band, x: &[f64]) -> Vec<f64> {
        let (mx, hx) = (m.times(x), self.high_twice(x));
        (0..x.len()).map(|i| right[i] - (mx[i] + hx[i])).collect()
    }

    /// `|right - (M + H'H) x| / |right|`; 0 when both are 0.
    fn residual(&self, right: &[f64], m: &Band, x: &[f64]) -> f64 {
        match norm(&self.missed(right, m, x)) {
            0.0 => 0.0,
            size => size / norm(right),
        }
    }

    /// PATworks `solveSignal`: `(M + H'H) x = right` by conjugate gradients to
    /// a residual of 5e-14, and what is left when the answer is put back. Over
    /// 1e-9 PATworks gives up. On counts of 10,000 and more, with weights to
    /// match, numbers of 16 digits cannot meet that: `M` holds 1e6 and more, and
    /// the last digit of `x` counts. There the error of the answer itself is
    /// found, by solving for what is left, and taken off, until it is at most
    /// [`ANSWER`] of the highest value. That holds to about 1,000,000 counts;
    /// there a few spectra of 6 and of 15 variables find no answer already, at
    /// 3,000,000 many of any width.
    fn gradients(
        &self,
        right: &[f64],
        m: &Band,
        help: impl Fn(&[f64]) -> Vec<f64>,
    ) -> Option<(Vec<f64>, f64)> {
        let mut x = self.conjugate(right, m, &help, 5e-14)?;
        let mut left = self.residual(right, m, &x);
        if left <= 1e-9 {
            return Some((x, left));
        }
        for _ in 0..5 {
            let off = self.conjugate(&self.missed(right, m, &x), m, &help, 5e-14)?;
            x.iter_mut().zip(&off).for_each(|(x, o)| *x += o);
            if top(&off) <= ANSWER * top(&x) {
                left = self.residual(right, m, &x);
                return Some((x, left));
            }
        }
        None
    }

    /// `(M + H'H) x = right`, until `part` of `right` is left.
    fn conjugate(
        &self,
        right: &[f64],
        m: &Band,
        help: impl Fn(&[f64]) -> Vec<f64>,
        part: f64,
    ) -> Option<Vec<f64>> {
        let n = right.len();
        let mut x = vec![0.0; n];
        let size = norm(right);
        if size == 0.0 {
            return Some(x);
        }
        let mut rest = right.to_vec();
        let mut direction = vec![0.0; n];
        let mut previous = 0.0;
        for k in 0..(2 * n).max(64) {
            let z = help(&rest);
            let rz = dot(&rest, &z);
            let turn = if k == 0 { 0.0 } else { rz / previous };
            direction
                .iter_mut()
                .zip(&z)
                .for_each(|(d, z)| *d = z + turn * *d);
            let (md, hd) = (m.times(&direction), self.high_twice(&direction));
            let u: Vec<f64> = md.iter().zip(&hd).map(|(a, b)| a + b).collect();
            let curvature = dot(&direction, &u);
            if !(rz.is_finite() && curvature.is_finite() && curvature > 0.0 && rz > 0.0) {
                return None;
            }
            let step = rz / curvature;
            x.iter_mut()
                .zip(&direction)
                .for_each(|(x, d)| *x += step * d);
            rest.iter_mut().zip(&u).for_each(|(r, u)| *r -= step * u);
            if norm(&rest) <= part * size {
                return Some(x);
            }
            previous = rz;
        }
        None
    }
}

/// The lower band of a symmetric matrix: row `i` holds columns `i - k ..= i`.
#[derive(Clone, Debug, PartialEq)]
struct Band {
    n: usize,
    k: usize,
    data: Vec<f64>,
}

impl Band {
    fn zeros(n: usize, k: usize) -> Band {
        Band {
            n,
            k,
            data: vec![0.0; n * (k + 1)],
        }
    }

    fn at(&self, i: usize, j: usize) -> usize {
        i * (self.k + 1) + self.k + j - i
    }

    fn get(&self, i: usize, j: usize) -> f64 {
        self.data[self.at(i, j)]
    }

    fn set(&mut self, i: usize, j: usize, v: f64) {
        let at = self.at(i, j);
        self.data[at] = v;
    }

    fn add(&mut self, i: usize, j: usize, v: f64) {
        let at = self.at(i, j);
        self.data[at] += v;
    }

    fn times(&self, x: &[f64]) -> Vec<f64> {
        let mut out = vec![0.0; self.n];
        for i in 0..self.n {
            let mut sum = self.get(i, i) * x[i];
            for j in i.saturating_sub(self.k)..i {
                let v = self.get(i, j);
                sum += v * x[j];
                out[j] += v * x[i];
            }
            out[i] += sum;
        }
        out
    }

    /// `L L'`; `None` unless positive definite.
    fn cholesky(&self) -> Option<Factor> {
        let (k, wide) = (self.k, self.k + 1);
        let mut l = self.data.clone();
        for i in 0..self.n {
            let (before, row) = l.split_at_mut(i * wide);
            let row = &mut row[..wide];
            let first = i.saturating_sub(k);
            for j in first..i {
                let other = &before[j * wide..(j + 1) * wide];
                // Columns `first .. j` of both rows.
                let own = &row[first + k - i..j + k - i];
                let theirs = &other[first + k - j..k];
                let v = row[j + k - i] - dot(own, theirs);
                row[j + k - i] = v / other[k];
            }
            let own = &row[first + k - i..k];
            let pivot = row[k] - dot(own, own);
            if !(pivot > 0.0 && pivot.is_finite()) {
                return None;
            }
            row[k] = pivot.sqrt();
        }
        Some(Factor(Band {
            n: self.n,
            k,
            data: l,
        }))
    }
}

/// The lower Cholesky factor of a [`Band`].
#[derive(Clone, Debug, PartialEq)]
struct Factor(Band);

impl Factor {
    fn solve(&self, v: &mut [f64]) {
        let (n, k, wide) = (self.0.n, self.0.k, self.0.k + 1);
        for i in 0..n {
            let row = &self.0.data[i * wide..(i + 1) * wide];
            let first = i.saturating_sub(k);
            v[i] = (v[i] - dot(&row[first + k - i..k], &v[first..i])) / row[k];
        }
        for i in (0..n).rev() {
            let row = &self.0.data[i * wide..(i + 1) * wide];
            v[i] /= row[k];
            let x = v[i];
            let first = i.saturating_sub(k);
            for (u, l) in v[first..i].iter_mut().zip(&row[first + k - i..k]) {
                *u -= l * x;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn band_solves_what_it_multiplies() {
        for k in [1, 2, 4, 6] {
            let n = 30;
            let mut m = Band::zeros(n, k);
            for i in 0..n {
                m.set(i, i, 9.0 + i as f64);
                for j in i.saturating_sub(k)..i {
                    m.set(i, j, ((i * j) as f64).sin());
                }
            }
            let x: Vec<f64> = (0..n).map(|i| (i as f64).cos()).collect();
            let mut b = m.times(&x);
            m.cholesky().unwrap().solve(&mut b);
            assert!(b.iter().zip(&x).all(|(a, b)| (a - b).abs() < 1e-13));
        }
        assert!(Band::zeros(3, 1).cholesky().is_none());
    }

    #[test]
    fn numbers_for_a_warning() {
        assert_eq!(short(12000.0, true), "12,000");
        assert_eq!(short(1234567.0, true), "1,230,000");
        assert_eq!(short(480.0, false), "480");
        assert_eq!(short(0.048234, false), "0.0482");
        assert_eq!(short(1.23456e20, true), "1.2e20");
    }
}
