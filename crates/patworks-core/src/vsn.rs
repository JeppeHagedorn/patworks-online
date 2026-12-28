//! `patworks.preprocessing.VSN`: variable sorting for normalization (Rabatel,
//! Marini, Walczak and Roger 2020). Scatter and a smooth baseline act on every
//! variable, chemistry on some; the step learns from the calibration spectra
//! which variables two spectra share up to scatter, and corrects each spectrum
//! by those.
//!
//! Random couples of spectra are drawn. For each, `x_i = a x_j + polynomial`
//! with `K` parameters in all is solved exactly on `K` random variables, many
//! times; the trial that leaves most variables within the tolerance counts,
//! and those variables get a vote. A variable's share of the votes, squared, is
//! its weight. Of several orders `K` and tolerances the one is kept whose
//! shares differ most (the first of equals). A spectrum is then divided by its
//! largest value, its weighted polynomial is taken off, and it is divided by
//! the standard deviation of what is left times the weights.
//!
//! The draws are the port's own (PATworks: `mrg32k3a` with a substream for
//! each couple): one `mt19937ar` stream gives all targets, then all partners,
//! then the variables of each couple and trial, one after the other, drawn
//! again when a set already holds them. Every order starts from the state after
//! the couples, so an order gives the same whether it is tried alone or beside
//! others. The weights of a seed are therefore not those of PATworks.

use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::Mat;
use crate::missing::rcond_upper;
use crate::mt19937::Mt19937;
use crate::smoothers::linspace;
use crate::transfer::lu_solve;

/// The options, PATworks' names; an empty list or `None` is "auto".
#[derive(Clone, Debug, PartialEq)]
pub struct Vsn {
    /// Scale and `K - 1` terms of a polynomial; auto: 1 to 5.
    pub num_parameters: Vec<usize>,
    /// In the units of the spectra; auto: 1e-4 to 100 times the standard
    /// deviation of all values.
    pub tolerances: Vec<f64>,
    pub num_couples: Option<usize>,
    pub num_iterations: Option<usize>,
    pub seed: u32,
    /// A spectrum without spread becomes zeros instead of an error.
    pub zero: bool,
}

/// Couples and trials at most: 1,000 spectra take 600 and 1,000 variables 300.
pub const MOST_DRAWS: usize = 1_000_000;

/// One order and tolerance that was tried.
#[derive(Clone, Debug, PartialEq)]
pub struct Candidate {
    pub order: usize,
    pub tolerance: f64,
    /// Standard deviation of the shares; `None` where too few variables fit.
    pub score: Option<f64>,
    pub couples: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FittedVsn {
    pub weights: Vec<f64>,
    /// Each variable's share of the couples in which it fitted.
    pub probability: Vec<f64>,
    pub order: usize,
    pub tolerance: f64,
    /// `[target, partner]` rows, 0-based.
    pub pairs: Vec<[usize; 2]>,
    pub iterations: usize,
    /// Couples with a trial that could be solved, and those trials, at the
    /// order kept.
    pub valid_couples: usize,
    pub valid_trials: usize,
    pub candidates: Vec<Candidate>,
    /// Terms of the polynomial by columns, and their weighted projection.
    design: Vec<Vec<f64>>,
    projection: Vec<Vec<f64>>,
}

/// Spectra corrected, with the two factors of each one's divisor.
pub struct Corrected {
    pub y: Mat,
    pub amplitude: Vec<f64>,
    pub spread: Vec<f64>,
    /// No spread left beyond rounding: the row of `y` is not to be used.
    pub flat: Vec<bool>,
}

/// `[1, t, t^2, ...]` over `t = linspace(-1, 1, p)`, by columns.
fn basis(p: usize, terms: usize) -> Vec<Vec<f64>> {
    let position = linspace(-1.0, 1.0, p);
    (0..terms)
        .map(|k| position.iter().map(|t| t.powi(k as i32)).collect())
        .collect()
}

/// Sample standard deviation (0 for one value).
fn spread_of(values: impl Iterator<Item = f64> + Clone) -> f64 {
    let n = values.clone().count() as f64;
    let mean = values.clone().sum::<f64>() / n;
    let squares: f64 = values.map(|v| (v - mean) * (v - mean)).sum();
    (squares / (n - 1.0).max(1.0)).sqrt()
}

fn draw(stream: &mut Mt19937, n: usize) -> usize {
    (stream.rand() * n as f64).floor() as usize
}

/// The votes of all couples for one order: per tolerance how often each
/// variable fitted, the couples and the trials that could be solved.
struct Votes {
    shares: Vec<Vec<f64>>,
    couples: usize,
    trials: usize,
}

/// Variables looked at before a trial is given up that cannot win any more.
const BLOCK: usize = 64;

fn vote(
    x: &Mat,
    pairs: &[[usize; 2]],
    order: usize,
    tolerances: &[f64],
    iterations: usize,
    stream: &mut Mt19937,
) -> Votes {
    let p = x.cols;
    let powers = basis(p, order - 1);
    let mut shares = vec![vec![0.0; p]; tolerances.len()];
    let (mut couples, mut trials) = (0, 0);
    let mut first = vec![0.0; p];
    let mut chosen: Vec<usize> = Vec::with_capacity(order);
    for &[target, partner] in pairs {
        let target = x.row(target);
        let scale = x.row(partner).iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let scale = if scale > 0.0 { scale } else { 1.0 };
        for (a, b) in first.iter_mut().zip(x.row(partner)) {
            *a = b / scale;
        }
        // What the trial with coefficients `c` misses at variables `from..`.
        let misses = |c: &[f64], from: usize, out: &mut [f64]| {
            let to = from + out.len();
            for (o, a) in out.iter_mut().zip(&first[from..to]) {
                *o = a * c[0];
            }
            for (term, c) in powers.iter().zip(&c[1..]) {
                for (o, a) in out.iter_mut().zip(&term[from..to]) {
                    *o += a * c;
                }
            }
            for (o, t) in out.iter_mut().zip(&target[from..to]) {
                *o = (*o - t).abs();
            }
        };
        // Per tolerance the most variables so far and the coefficients.
        let mut best: Vec<(usize, Vec<f64>)> = vec![(0, Vec::new()); tolerances.len()];
        let mut solved = 0;
        let mut buffer = [0.0; BLOCK];
        for _ in 0..iterations {
            chosen.clear();
            while chosen.len() < order {
                let j = draw(stream, p);
                if !chosen.contains(&j) {
                    chosen.push(j);
                }
            }
            let system: Vec<Vec<f64>> = chosen
                .iter()
                .map(|&j| {
                    let mut row = Vec::with_capacity(order);
                    row.push(first[j]);
                    row.extend(powers.iter().map(|term| term[j]));
                    row
                })
                .collect();
            let right: Vec<f64> = chosen.iter().map(|&j| target[j]).collect();
            let Some((c, rcond)) = lu_solve(&system, &right) else {
                continue;
            };
            if !(rcond > 1e-12) {
                continue;
            }
            solved += 1;
            // A tolerance that already takes every variable is settled.
            let mut counts = vec![0usize; tolerances.len()];
            let mut from = 0;
            while from < p {
                let left = p - from;
                let wins = |k: usize, count: usize| count + left > best[k].0;
                if !counts.iter().enumerate().any(|(k, n)| wins(k, *n)) {
                    break;
                }
                let part = &mut buffer[..left.min(BLOCK)];
                misses(&c, from, part);
                for (k, (count, limit)) in counts.iter_mut().zip(tolerances).enumerate() {
                    if wins(k, *count) {
                        *count += part.iter().filter(|r| **r <= *limit).count();
                    }
                }
                from += part.len();
            }
            if from < p {
                continue;
            }
            for (best, count) in best.iter_mut().zip(counts) {
                if count > best.0 {
                    *best = (count, c.clone());
                }
            }
        }
        trials += solved;
        if solved == 0 {
            continue;
        }
        couples += 1;
        let mut all = vec![0.0; p];
        for ((count, c), (share, limit)) in best.iter().zip(shares.iter_mut().zip(tolerances)) {
            if *count > 0 {
                misses(c, 0, &mut all);
                for (s, r) in share.iter_mut().zip(&all) {
                    *s += f64::from(*r <= *limit);
                }
            }
        }
    }
    if couples > 0 {
        shares
            .iter_mut()
            .flatten()
            .for_each(|v| *v /= couples as f64);
    }
    Votes {
        shares,
        couples,
        trials,
    }
}

impl Vsn {
    pub fn fit(&self, x: &Mat) -> Result<FittedVsn> {
        let (n, p) = (x.rows, x.cols);
        let fault = |id: &'static str, message: String| Err(Error::new(id, message));
        if n < 2 {
            return fault(
                "patworks:preprocessing:VSNTooFewSamples",
                "VSN needs at least two calibration spectra to form couples.".into(),
            );
        }
        let orders: Vec<usize> = if self.num_parameters.is_empty() {
            (1..=p.min(5)).collect()
        } else {
            self.num_parameters.clone()
        };
        let most = orders.iter().copied().max().unwrap_or(1);
        if p < most.max(2) {
            return fault(
                "patworks:preprocessing:VSNTooFewVariables",
                format!(
                    "VSN needs at least max(2, NumParameters) = {} variables; there are {p}.",
                    most.max(2)
                ),
            );
        }
        let tolerances: Vec<f64> = if self.tolerances.is_empty() {
            let spread = spread_of(x.data.iter().copied());
            [1e-4, 1e-3, 1e-2, 1e-1, 1.0, 10.0, 100.0]
                .iter()
                .map(|f| spread * f)
                .collect()
        } else {
            self.tolerances.clone()
        };
        let count = |given: Option<usize>, times: f64, of: usize| {
            given.unwrap_or_else(|| (times * (of as f64).log10()).round().max(1.0) as usize)
        };
        let num_couples = count(self.num_couples, 200.0, n);
        let iterations = count(self.num_iterations, 100.0, p);

        let mut stream = Mt19937::matlab(self.seed);
        let targets: Vec<usize> = (0..num_couples).map(|_| draw(&mut stream, n)).collect();
        let pairs: Vec<[usize; 2]> = targets
            .into_iter()
            .map(|t| {
                let q = draw(&mut stream, n - 1);
                [t, q + usize::from(q >= t)]
            })
            .collect();

        let mut candidates = Vec::new();
        // The best so far: score, candidate, shares, couples, trials.
        let mut kept: Option<(f64, usize, Vec<f64>, usize, usize)> = None;
        for &order in &orders {
            let votes = vote(
                x,
                &pairs,
                order,
                &tolerances,
                iterations,
                &mut stream.clone(),
            );
            for (share, &tolerance) in votes.shares.into_iter().zip(&tolerances) {
                // Enough variables for the weighted polynomial of this order.
                let fitting = share.iter().filter(|v| **v > 0.0).count();
                let score = (votes.couples > 0 && fitting >= (order - 1).max(1))
                    .then(|| spread_of(share.iter().copied()));
                if let Some(score) = score {
                    if kept.as_ref().is_none_or(|k| score > k.0) {
                        kept = Some((score, candidates.len(), share, votes.couples, votes.trials));
                    }
                }
                candidates.push(Candidate {
                    order,
                    tolerance,
                    score,
                    couples: votes.couples,
                });
            }
        }
        let Some((_, at, probability, valid_couples, valid_trials)) = kept else {
            return fault(
                "patworks:preprocessing:VSNNoConsensus",
                "No couple of spectra produced a usable consensus. Check that the spectra are not flat or proportional to a baseline, or change ResidualTolerance.".into(),
            );
        };
        let (order, tolerance) = (candidates[at].order, candidates[at].tolerance);
        let weights: Vec<f64> = probability.iter().map(|v| v * v).collect();
        let design = basis(p, order - 1);
        let projection = project(&weights, &design)?;
        Ok(FittedVsn {
            weights,
            probability,
            order,
            tolerance,
            pairs,
            iterations,
            valid_couples,
            valid_trials,
            candidates,
            design,
            projection,
        })
    }
}

/// The weighted least-squares projection onto `design`, by columns: a
/// spectrum times column `t` is its coefficient of term `t`.
fn project(weights: &[f64], design: &[Vec<f64>]) -> Result<Vec<Vec<f64>>> {
    let terms = design.len();
    if terms == 0 {
        return Ok(Vec::new());
    }
    let root: Vec<f64> = weights.iter().map(|w| w.sqrt()).collect();
    let times =
        |column: &[f64]| -> Vec<f64> { column.iter().zip(&root).map(|(a, b)| a * b).collect() };
    let qr = Qr::new(&design.iter().map(|c| times(c)).collect::<Vec<_>>());
    if !(rcond_upper(&qr.r_by_rows(), terms) > 1e-12) {
        return Err(Error::new(
            "patworks:preprocessing:VSNBaselineSupport",
            format!("The learned weights do not support a {terms}-term polynomial baseline. Try fewer NumParameters or a larger ResidualTolerance."),
        ));
    }
    Ok((0..terms)
        .map(|t| {
            let mut unit = vec![0.0; terms];
            unit[t] = 1.0;
            times(&qr.min_norm_transposed(&unit))
        })
        .collect())
}

impl FittedVsn {
    /// The weighted projection of a row on the terms of its baseline, and the
    /// terms.
    pub(crate) fn map(&self) -> (&[Vec<f64>], &[Vec<f64>]) {
        (&self.projection, &self.design)
    }

    /// `applyVariableSorting` without a policy for flat spectra.
    pub fn apply(&self, x: &Mat) -> Corrected {
        let p = x.cols;
        let heaviest = self.weights.iter().fold(0.0f64, |m, w| m.max(*w));
        let threshold = 8.0 * p as f64 * f64::EPSILON * heaviest;
        let mut y = x.clone();
        let (mut amplitude, mut spread, mut flat) = (Vec::new(), Vec::new(), Vec::new());
        for i in 0..x.rows {
            let row = y.row_mut(i);
            let top = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
            let top = if top == 0.0 { 1.0 } else { top };
            row.iter_mut().for_each(|v| *v /= top);
            let coefficients: Vec<f64> = self
                .projection
                .iter()
                .map(|g| crate::matrix::dot(row, g))
                .collect();
            for (term, c) in self.design.iter().zip(coefficients) {
                for (v, t) in row.iter_mut().zip(term) {
                    *v -= c * t;
                }
            }
            let s = spread_of(row.iter().zip(&self.weights).map(|(v, w)| v * w));
            row.iter_mut().for_each(|v| *v /= s);
            amplitude.push(top);
            spread.push(s);
            flat.push(!(s > threshold));
        }
        Corrected {
            y,
            amplitude,
            spread,
            flat,
        }
    }
}
