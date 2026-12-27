//! `patworks.regression.ConsistencyRegressor`: one linear model for two views
//! of the same specimens (two instruments, two states), of which few have a
//! reference value.
//!
//! With `X1`, `X2` the views less the mean of the assayed rows of the first,
//! `y` less its mean over them, n assayed rows, N pairs, `l` the ridge penalty
//! and `w` the weight of the agreement:
//!
//! - `paired`: one ridge problem, `(1/n) |X1_a b - y_a|^2 + l |b|^2 + (w/N)
//!   |(X1 - X2) b|^2` (co-regularisation; Sindhwani, Niyogi and Belkin 2005);
//! - `teacher`: from the ridge fit, rounds of the same with the predictions of
//!   the first view as the response of the unassayed pairs in the second,
//!   which has an offset c of its own: `... + l c^2 + (w/m) |X2_u b + c -
//!   y_hat|^2` over the m pairs whose views agree within `max_disagreement`
//!   (pseudo-labels; Lee 2013). [`synthetic_pairs`] can add made-up pairs.
//!
//! Every term depends on b through the rows of `[X1; X2]` and the ridge keeps b
//! in their span, so with more than 2 N variables the problem is solved in 2 N
//! coordinates. PATworks takes them from an SVD and this port from a QR
//! factorisation: another basis of the same span, the same solution.
//!
//! The normal equations are solved by Cholesky, as MATLAB's `\` does. Where
//! the penalty is near the rounding of `X1'X1` (raw counts with the default
//! penalty), the same least-squares problem is solved by QR, which does not
//! square the numbers; MATLAB goes on there, at most with a warning.
//!
//! The synthetic pairs draw from `mt19937ar` as PATworks, `randi` as MATLAB,
//! but the normal numbers by the polar method ([`RandomState`]), so they are
//! other pairs than MATLAB's for the same seed.

use crate::augment::RandomState;
use crate::error::{Error, Result};
use crate::gaussian_process::{backward, factor, forward};
use crate::linear::spacing;
use crate::lstsq::Qr;
use crate::matrix::Mat;
use crate::regressors::check_features;
use crate::regressors::linalg::{a_v, column_means, matmul, transpose};
use crate::svd::svd_econ;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConsistencyMethod {
    Paired,
    Teacher,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ConsistencyOptions {
    pub method: ConsistencyMethod,
    /// Ridge penalty on the coefficients (and on the offset of the second view).
    pub regularization: f64,
    /// Weight of the agreement of the views; 0 leaves the ridge fit.
    pub consistency_weight: f64,
    /// Rounds of `Teacher`.
    pub teacher_updates: usize,
    /// Largest difference between the predictions of the two views of a pair
    /// that is taken as a pseudo-label, in response units.
    pub max_disagreement: f64,
    /// Made-up pairs beside the measured ones, `Teacher` only.
    pub synthetic_count: usize,
    /// Training epochs of the network that makes them.
    pub gan_epochs: usize,
    pub seed: u32,
}

impl Default for ConsistencyOptions {
    fn default() -> Self {
        ConsistencyOptions {
            method: ConsistencyMethod::Paired,
            regularization: 1e-4,
            consistency_weight: 1.0,
            teacher_updates: 8,
            max_disagreement: f64::INFINITY,
            synthetic_count: 0,
            gan_epochs: 100,
            seed: 271,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Consistency {
    pub options: ConsistencyOptions,
    /// Means of the assayed rows of the first view.
    pub center: Vec<f64>,
    /// Mean of the reference values: `y = intercept + (x - center) . coefficients`
    /// for spectra of the first view (of both views, `Paired`).
    pub intercept: f64,
    pub coefficients: Vec<f64>,
    /// To add to the predictions of spectra of the second view; 0 for `Paired`.
    pub view_offset: f64,
    pub labeled_count: usize,
    pub pair_count: usize,
    /// Pseudo-labels accepted in every round, `Teacher` only.
    pub pseudo_label_counts: Vec<usize>,
    pub synthetic_count_used: usize,
}

fn check_options(o: &ConsistencyOptions) -> Result<()> {
    if o.synthetic_count > 0 && o.method != ConsistencyMethod::Teacher {
        return Err(Error::new(
            "patworks:regression:Generator",
            "Synthetic training pairs require the teacher method.",
        ));
    }
    let positive = |v: f64| v.is_finite() && v > 0.0;
    if !positive(o.regularization)
        || !(o.max_disagreement > 0.0)
        || o.teacher_updates < 1
        || o.gan_epochs < 1
    {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "Regularization, MaxDisagreement, TeacherUpdates and GANEpochs must be positive.",
        ));
    }
    if !(o.consistency_weight >= 0.0 && o.consistency_weight.is_finite()) {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonnegative",
            "ConsistencyWeight must be a finite number of at least 0.",
        ));
    }
    Ok(())
}

/// The input contract of PATworks' `PairedRegressor`: two views, row for row,
/// and `y` with NaN where a pair has no reference value. Gives the assayed rows
/// and the others.
pub(crate) fn pairs(first: &Mat, second: &Mat, y: &[f64]) -> Result<(Vec<usize>, Vec<usize>)> {
    if (first.rows, first.cols) != (second.rows, second.cols) {
        return Err(Error::new(
            "patworks:regression:Pairs",
            "Supply two aligned samples-by-wavelengths views with fitPaired.",
        ));
    }
    if !first.is_finite() || !second.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Value must be finite.",
        ));
    }
    let rows = 0..first.rows.min(y.len());
    let (assayed, others): (Vec<usize>, Vec<usize>) = rows.partition(|i| y[*i].is_finite());
    let varies = assayed.iter().any(|i| y[*i] != y[assayed[0]]);
    if y.len() != first.rows || y.iter().any(|v| v.is_infinite()) || !varies {
        return Err(Error::new(
            "patworks:regression:Labels",
            "Supply two or more varying finite labels and NaN for unassayed pairs.",
        ));
    }
    Ok((assayed, others))
}

/// `level + (x - center) . coefficients` for each row of `x`.
pub(crate) fn linear(
    x: &Mat,
    center: &[f64],
    coefficients: &[f64],
    level: f64,
) -> Result<Vec<f64>> {
    check_features(x, center.len())?;
    let one = |i| {
        let row = x.row(i).iter().zip(center).zip(coefficients);
        level + row.map(|((v, m), b)| (v - m) * b).sum::<f64>()
    };
    Ok((0..x.rows).map(one).collect())
}

impl Consistency {
    /// `first` and `second`: the two views, row for row; `y`: NaN where a pair
    /// has no reference value.
    pub fn fit(
        first: &Mat,
        second: &Mat,
        y: &[f64],
        options: &ConsistencyOptions,
    ) -> Result<Consistency> {
        check_options(options)?;
        let (assayed, others) = pairs(first, second, y)?;
        let n = first.rows;
        let center = column_means(&first.select_rows(&assayed));
        let intercept = assayed.iter().map(|i| y[*i]).sum::<f64>() / assayed.len() as f64;
        let target: Vec<f64> = assayed.iter().map(|i| y[*i] - intercept).collect();
        let centred = |x: &Mat| {
            let mut out = x.clone();
            for i in 0..n {
                let row = out.row_mut(i).iter_mut().zip(&center);
                row.for_each(|(v, m)| *v -= m);
            }
            out
        };
        let (mut x, mut v) = (centred(first), centred(second));

        // [x; v]' = Q R: in the basis Q the rows of [x; v] are those of R'.
        let basis = (x.cols > 2 * n).then(|| {
            let rows: Vec<Vec<f64>> = (0..2 * n)
                .map(|i| if i < n { x.row(i) } else { v.row(i - n) }.to_vec())
                .collect();
            Qr::new(&rows)
        });
        if let Some(qr) = &basis {
            let r = Mat::new(2 * n, 2 * n, qr.r_by_rows())?;
            let rows = transpose(&r);
            x = rows.select_rows(&(0..n).collect::<Vec<_>>());
            v = rows.select_rows(&(n..2 * n).collect::<Vec<_>>());
        }

        let fit = match options.method {
            ConsistencyMethod::Paired => paired(&x, &v, &assayed, &target, options)?,
            ConsistencyMethod::Teacher => teacher(&x, &v, &assayed, &others, &target, options)?,
        };
        let mut coefficients = fit.coefficients;
        if let Some(qr) = &basis {
            coefficients.resize(first.cols, 0.0);
            qr.apply_q(&mut coefficients);
        }
        Ok(Consistency {
            options: options.clone(),
            center,
            intercept,
            coefficients,
            view_offset: fit.offset,
            labeled_count: assayed.len(),
            pair_count: n,
            pseudo_label_counts: fit.counts,
            synthetic_count_used: fit.synthetic,
        })
    }

    /// `intercept + (x - center) . coefficients`: spectra of the first view.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        linear(x, &self.center, &self.coefficients, self.intercept)
    }
}

/// What a method gives, in the coordinates of the problem.
struct Fit {
    coefficients: Vec<f64>,
    offset: f64,
    counts: Vec<usize>,
    synthetic: usize,
}

/// `sum over the parts of weight |rows b - target|^2, plus penalty |b|^2`.
struct Ridge<'a> {
    /// (weight, rows, target or none for 0)
    parts: Vec<(f64, &'a Mat, Option<&'a [f64]>)>,
    penalty: f64,
}

impl Ridge<'_> {
    /// The matrix of the normal equations, its upper triangle.
    fn normal(&self) -> Mat {
        let k = self.parts[0].1.cols;
        let mut out = Mat::zeros(k, k);
        for (weight, rows, _) in &self.parts {
            for i in 0..rows.rows {
                let row = rows.row(i);
                for (a, v) in row.iter().enumerate() {
                    let scaled = weight * v;
                    if scaled != 0.0 {
                        let into = &mut out.data[a * k + a..(a + 1) * k];
                        into.iter_mut()
                            .zip(&row[a..])
                            .for_each(|(o, w)| *o += scaled * w);
                    }
                }
            }
        }
        out
    }

    fn right(&self) -> Vec<f64> {
        let mut out = vec![0.0; self.parts[0].1.cols];
        for (weight, rows, target) in &self.parts {
            for (i, t) in target.iter().copied().flatten().enumerate() {
                let scaled = weight * t;
                out.iter_mut()
                    .zip(rows.row(i))
                    .for_each(|(o, v)| *o += scaled * v);
            }
        }
        out
    }

    /// The normal equations by Cholesky, or, where these square away more than
    /// a double holds, the stacked least-squares problem of the same minimiser.
    fn factored(&self) -> Factored {
        let k = self.parts[0].1.cols;
        if let Some(r) = factor(&self.normal(), self.penalty) {
            let pivots = (0..k).map(|i| r.data[i * k + i]);
            let (least, most) =
                pivots.fold((f64::INFINITY, 0.0f64), |(a, b), v| (a.min(v), b.max(v)));
            if most < 1e5 * least {
                return Factored::Cholesky(r);
            }
        }
        let mut columns = vec![Vec::new(); k];
        for (weight, rows, _) in &self.parts {
            for i in 0..rows.rows {
                for (c, v) in columns.iter_mut().zip(rows.row(i)) {
                    c.push(weight.sqrt() * v);
                }
            }
        }
        for (j, c) in columns.iter_mut().enumerate() {
            c.extend((0..k).map(|i| if i == j { self.penalty.sqrt() } else { 0.0 }));
        }
        Factored::Stacked(Qr::new(&columns))
    }

    /// The minimiser; `factored` belongs to the same rows, weights and penalty.
    fn solve(&self, factored: &Factored) -> Result<Vec<f64>> {
        let out = match factored {
            Factored::Cholesky(r) => {
                let mut out = self.right();
                forward(r, &mut out);
                backward(r, &mut out);
                out
            }
            Factored::Stacked(qr) => {
                let mut right = Vec::new();
                for (weight, rows, target) in &self.parts {
                    let root = weight.sqrt();
                    right.extend((0..rows.rows).map(|i| target.map_or(0.0, |t| root * t[i])));
                }
                right.resize(right.len() + self.parts[0].1.cols, 0.0);
                qr.solve(&right)
            }
        };
        if out.iter().all(|v| v.is_finite()) {
            return Ok(out);
        }
        Err(Error::new(
            "patworks:regression:NumericalRange",
            "The spectra exceed the range of the ridge problem; rescale them or raise Regularization.",
        ))
    }
}

enum Factored {
    Cholesky(Mat),
    Stacked(Qr),
}

fn paired(
    x: &Mat,
    v: &Mat,
    assayed: &[usize],
    target: &[f64],
    o: &ConsistencyOptions,
) -> Result<Fit> {
    let train = x.select_rows(assayed);
    let mut delta = x.clone();
    delta
        .data
        .iter_mut()
        .zip(&v.data)
        .for_each(|(a, b)| *a -= b);
    let problem = Ridge {
        parts: vec![
            (1.0 / assayed.len() as f64, &train, Some(target)),
            (o.consistency_weight / x.rows as f64, &delta, None),
        ],
        penalty: o.regularization,
    };
    let coefficients = problem.solve(&problem.factored())?;
    Ok(Fit {
        coefficients,
        offset: 0.0,
        counts: Vec::new(),
        synthetic: 0,
    })
}

fn teacher(
    x: &Mat,
    v: &Mat,
    assayed: &[usize],
    others: &[usize],
    target: &[f64],
    o: &ConsistencyOptions,
) -> Result<Fit> {
    let (mut weak, mut strong) = (x.select_rows(others), v.select_rows(others));
    if o.synthetic_count > 0 {
        let (more, moved) = synthetic_pairs(x, v, o.synthetic_count, o.gan_epochs, o.seed)?;
        weak = stacked(weak, more);
        strong = stacked(strong, moved);
    }
    let train = x.select_rows(assayed);
    let own = 1.0 / assayed.len() as f64;
    let start = Ridge {
        parts: vec![(own, &train, Some(target))],
        penalty: o.regularization,
    };
    let mut coefficients = start.solve(&start.factored())?;
    let mut offset = 0.0;
    let mut counts = vec![0; o.teacher_updates];
    // The unknowns are b and c: a column of ones for the second view, of zeros for the first.
    let train = with_column(&train, 0.0);
    let strong_one = with_column(&strong, 1.0);
    let mut last: Option<(Vec<usize>, Mat, Factored)> = None;
    for count in &mut counts {
        let pseudo = a_v(&weak, &coefficients);
        let there = a_v(&strong, &coefficients);
        let agree = |i: &usize| (pseudo[*i] - (there[*i] + offset)).abs() <= o.max_disagreement;
        let accepted: Vec<usize> = (0..weak.rows).filter(agree).collect();
        *count = accepted.len();
        if accepted.is_empty() || o.consistency_weight == 0.0 {
            break;
        }
        // While the same pairs are accepted, only the right-hand side is another.
        let (rows, known) = match last.take() {
            Some((before, rows, factored)) if before == accepted => (rows, Some(factored)),
            _ => (strong_one.select_rows(&accepted), None),
        };
        let labels: Vec<f64> = accepted.iter().map(|i| pseudo[*i]).collect();
        let agreement = o.consistency_weight / accepted.len() as f64;
        let problem = Ridge {
            parts: vec![
                (own, &train, Some(target)),
                (agreement, &rows, Some(&labels)),
            ],
            penalty: o.regularization,
        };
        let factored = known.unwrap_or_else(|| problem.factored());
        coefficients = problem.solve(&factored)?;
        offset = coefficients.pop().expect("the offset is the last of them");
        last = Some((accepted, rows, factored));
    }
    Ok(Fit {
        coefficients,
        offset,
        counts,
        synthetic: o.synthetic_count,
    })
}

/// `a` above `b`.
fn stacked(mut a: Mat, b: Mat) -> Mat {
    a.data.extend(b.data);
    a.rows += b.rows;
    a
}

/// `[a, value]`.
fn with_column(a: &Mat, value: f64) -> Mat {
    let mut out = Mat::zeros(a.rows, a.cols + 1);
    for i in 0..a.rows {
        let row = out.row_mut(i);
        row[..a.cols].copy_from_slice(a.row(i));
        row[a.cols] = value;
    }
    out
}

/// `syntheticScorePairs.m`: `count` made-up pairs of spectra. A small
/// generative adversarial network (Goodfellow et al. 2014), a tanh generator
/// and a logistic discriminator of `2 r + 4` hidden units each, learns the
/// standardised scores of the first `r <= 8` principal components of `x`; to
/// each spectrum it makes, the difference between the views of a measured pair
/// drawn at random is added for the second view.
pub fn synthetic_pairs(
    x: &Mat,
    v: &Mat,
    count: usize,
    epochs: usize,
    seed: u32,
) -> Result<(Mat, Mat)> {
    const RATE: f64 = 0.025;
    let (n, p) = (x.rows, x.cols);
    let mut stream = RandomState::new(seed);
    let center = column_means(x);
    let mut centred = x.clone();
    for i in 0..n {
        let row = centred.row_mut(i).iter_mut().zip(&center);
        row.for_each(|(v, m)| *v -= m);
    }
    let svd = svd_econ(&centred);
    let largest = svd.s.first().copied().unwrap_or(0.0);
    let floor = n.max(p) as f64 * spacing(largest);
    let r = svd.s.iter().filter(|s| **s > floor).count().min(8);
    if r == 0 {
        return Err(Error::new(
            "patworks:regression:Rank",
            "A generator needs varying measured spectra.",
        ));
    }
    let root = ((n - 1) as f64).sqrt();
    let mut scores = svd.u.select_columns(0, r);
    let mut decode = transpose(&svd.v.select_columns(0, r));
    for k in 0..r {
        // The sign of a component is free, and what is drawn follows it: here its
        // largest score is positive, whatever coordinates the spectra are in.
        let column = scores.column(k);
        let largest = column
            .iter()
            .fold(0.0f64, |m, v| if v.abs() > m.abs() { *v } else { m });
        let sign = largest.signum();
        (0..n).for_each(|i| scores.data[i * r + k] *= sign * root);
        let onto = sign * svd.s[k] / root;
        decode.row_mut(k).iter_mut().for_each(|v| *v *= onto);
    }
    let hidden = 2 * r + 4;
    // randn(stream, rows, cols): column by column.
    let normal = |stream: &mut RandomState, rows: usize, cols: usize, over: f64| {
        let columns: Vec<Vec<f64>> = (0..cols)
            .map(|_| (0..rows).map(|_| stream.standard_normal() / over).collect())
            .collect();
        Mat::from_columns(rows, &columns)
    };
    // randi(stream, n, k, 1), 0-based.
    let rows_drawn = |stream: &mut RandomState, k: usize| -> Vec<usize> {
        let drawn = (0..k).map(|_| (stream.rand() * n as f64).ceil() as usize);
        drawn.map(|i| i.clamp(1, n) - 1).collect()
    };
    let (into, out_of) = ((r as f64).sqrt(), (hidden as f64).sqrt());
    let mut g1 = normal(&mut stream, r, hidden, into);
    let mut g2 = normal(&mut stream, hidden, r, out_of);
    let mut d1 = normal(&mut stream, r, hidden, into);
    let mut d2 = normal(&mut stream, hidden, 1, out_of);
    let batch = n.min(64);
    for _ in 0..epochs {
        let real = scores.select_rows(&rows_drawn(&mut stream, batch));
        let noise = normal(&mut stream, batch, r, 1.0);
        let encoded = tanh(matmul(&noise, &g1));
        let fake = matmul(&encoded, &g2);

        // The discriminator: real spectra are 1, made ones 0.
        let both = stacked(real, fake.clone());
        let (h, mut error) = judged(&both, &d1, &d2);
        error.data[..batch].iter_mut().for_each(|e| *e -= 1.0);
        error.data.iter_mut().for_each(|e| *e /= batch as f64);
        let back = through(&matmul(&error, &transpose(&d2)), &h);
        descend(&mut d2, RATE, &matmul(&transpose(&h), &error));
        descend(&mut d1, RATE, &matmul(&transpose(&both), &back));

        // The generator: what it makes should pass for real.
        let (h, mut error) = judged(&fake, &d1, &d2);
        error
            .data
            .iter_mut()
            .for_each(|e| *e = (*e - 1.0) / batch as f64);
        let back = through(&matmul(&error, &transpose(&d2)), &h);
        let back = matmul(&back, &transpose(&d1));
        let deeper = through(&matmul(&back, &transpose(&g2)), &encoded);
        descend(&mut g2, RATE, &matmul(&transpose(&encoded), &back));
        descend(&mut g1, RATE, &matmul(&transpose(&noise), &deeper));
    }
    let made = tanh(matmul(&normal(&mut stream, count, r, 1.0), &g1));
    let mut weak = matmul(&matmul(&made, &g2), &decode);
    for i in 0..count {
        let row = weak.row_mut(i).iter_mut().zip(&center);
        row.for_each(|(v, m)| *v += m);
    }
    let mut strong = weak.clone();
    for (i, pair) in rows_drawn(&mut stream, count).into_iter().enumerate() {
        let moved = v.row(pair).iter().zip(x.row(pair));
        let row = strong.row_mut(i).iter_mut().zip(moved);
        row.for_each(|(s, (b, a))| *s += b - a);
    }
    Ok((weak, strong))
}

fn tanh(mut a: Mat) -> Mat {
    a.data.iter_mut().for_each(|v| *v = v.tanh());
    a
}

/// The hidden layer of the discriminator and the probability it gives.
fn judged(rows: &Mat, d1: &Mat, d2: &Mat) -> (Mat, Mat) {
    let h = tanh(matmul(rows, d1));
    let mut out = matmul(&h, d2);
    let sigmoid = |z: f64| 1.0 / (1.0 + (-z.clamp(-40.0, 40.0)).exp());
    out.data.iter_mut().for_each(|z| *z = sigmoid(*z));
    (h, out)
}

/// `a .* (1 - h.^2)`: back through a tanh.
fn through(a: &Mat, h: &Mat) -> Mat {
    let data = a.data.iter().zip(&h.data).map(|(a, h)| a * (1.0 - h * h));
    Mat {
        rows: a.rows,
        cols: a.cols,
        data: data.collect(),
    }
}

/// `a -= rate * slope`.
fn descend(a: &mut Mat, rate: f64, slope: &Mat) {
    for (a, s) in a.data.iter_mut().zip(&slope.data) {
        *a -= rate * s;
    }
}
