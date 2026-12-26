//! `patworks.multiway.MLPCA`: principal components of a matrix whose values
//! have known standard deviations, one each (Wentzell, Andrews, Hamilton,
//! Faber and Kowalski 1997; independent errors). The model `T V'` minimises
//! `sum(((X - T V') ./ S).^2)`; nothing is centred.
//!
//! From the leading right singular vectors of `X` the rows and the columns
//! take turns: every row is projected on the loadings with its own weights,
//! which gives the scores, then every column on the scores, which gives new
//! loadings, made orthonormal by QR. It ends when the weighted sum of squares
//! falls by at most `tolerance` of itself. When the right singular vectors of
//! `X ./ S` start below where that ended, the search runs once more from them
//! and the lower end is kept. Equal standard deviations are the singular value
//! decomposition itself. Rows with proportional standard deviations share one
//! factorisation.
//!
//! **Differences.** A weighted basis without full rank is solved with the
//! pseudo-inverse, where MATLAB's `lsqminnorm` has a tolerance of its own.
//! PATworks can spread the solves over workers (`NJobs`); here they run one
//! after the other.

// `!(a > b)` keeps NaN refused.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::lstsq::Qr;
use crate::matrix::Mat;
use crate::regressors::linalg::{matmul, mul_bt, pinv, transpose};
use crate::sort::sort_indices_by;
use crate::svd::{svd_econ, svd_partial};
use std::cmp::Ordering;

#[derive(Clone, Debug, PartialEq)]
pub struct MlpcaOptions {
    pub num_components: usize,
    pub max_iterations: usize,
    pub tolerance: f64,
}

impl Default for MlpcaOptions {
    fn default() -> Self {
        Self {
            num_components: 2,
            max_iterations: 1000,
            tolerance: 1e-10,
        }
    }
}

/// A fitted model.
#[derive(Clone, Debug)]
pub struct MlpcaModel {
    /// Variables x components, orthonormal; the largest of each is positive.
    pub loadings: Mat,
    /// The weighted scores of the training rows.
    pub training_scores: Mat,
    /// The lengths of the columns of `training_scores`.
    pub singular_values: Vec<f64>,
    /// The weighted sum of squared residuals, and its logarithm.
    pub objective: f64,
    pub log_objective: f64,
    /// At the start and after every iteration.
    pub objective_history: Vec<f64>,
    pub log_objective_history: Vec<f64>,
    /// The same of the data and standard deviations divided by their scales.
    pub normalized_objective_history: Vec<f64>,
    pub num_iterations: usize,
    pub converged: bool,
    pub termination_reason: &'static str,
    /// The numerical rank of the data.
    pub input_rank: usize,
}

/// What `diagnostics` gives.
#[derive(Clone, Debug)]
pub struct MlpcaDiagnostics {
    pub scores: Mat,
    pub reconstruction: Mat,
    /// Per row: the sum of squares of its residuals over their standard deviations.
    pub weighted_residuals: Vec<f64>,
    /// How many different patterns of standard deviations the rows have.
    pub pattern_count: usize,
}

fn range(message: &str) -> Error {
    Error::new("patworks:multiway:MLPCARange", message)
}

fn rank(message: String) -> Error {
    Error::new("patworks:multiway:MLPCARank", message)
}

fn largest(values: &[f64]) -> f64 {
    values.iter().fold(0.0, |m, v| v.abs().max(m))
}

fn smallest(values: &[f64]) -> f64 {
    values.iter().fold(f64::INFINITY, |m, v| v.min(m))
}

/// What else to do with a missing value in a fit: the number in its place is
/// where the search starts, and one strong sample is enough to make the means
/// a poor start.
const GAPS_OF_A_FIT: &str = " The fit starts from the number there, and where some samples are far stronger than others the mean can lead it to a poor model: fit one component first, put the values of its reconstruct() in the gaps, and go on with one component more at a time.";

/// `checkUncertainMatrix`. `advice`: what else to say of a missing value.
fn check(x: &Mat, s: &Mat, advice: &str) -> Result<()> {
    let data = |message| Err(Error::new("patworks:multiway:MLPCAData", message));
    let errors = |message| Err(Error::new("patworks:multiway:Uncertainties", message));
    if x.data.is_empty() {
        return data("The matrix has no values.".to_string());
    }
    if let Some(k) = x.data.iter().position(|v| !v.is_finite()) {
        return data(format!(
            "The value in row {}, column {} is not a finite number. If it is missing, put the mean of its variable in its place, with a standard deviation far above the others and above the values themselves: then it hardly counts.{advice}",
            k / x.cols + 1,
            k % x.cols + 1
        ));
    }
    if s.data.is_empty() {
        return errors("Every value needs its standard deviation.".to_string());
    }
    if (s.rows, s.cols) != (x.rows, x.cols) {
        return errors(format!(
            "Every value needs its standard deviation: the matrix is {} x {}, and the standard deviations are {} x {}.",
            x.rows, x.cols, s.rows, s.cols
        ));
    }
    if let Some(k) = s.data.iter().position(|v| !(v.is_finite() && *v > 0.0)) {
        return errors(format!(
            "The standard deviation in row {}, column {} is {}; each must be a finite number above 0.",
            k / s.cols + 1,
            k % s.cols + 1,
            s.data[k]
        ));
    }
    Ok(())
}

/// Rows with the same relative standard deviations (`groupUncertaintyPatterns`).
struct Patterns {
    /// Per pattern: one over the standard deviations, divided by the
    /// geometric mean of the largest and the smallest.
    weights: Vec<Vec<f64>>,
    /// Per pattern: its rows.
    members: Vec<Vec<usize>>,
}

impl Patterns {
    fn of(s: &Mat) -> Result<Self> {
        let mut relative = s.clone();
        for i in 0..s.rows {
            let row = s.row(i);
            let reference = largest(row).sqrt() * smallest(row).sqrt();
            for (r, v) in relative.data[i * s.cols..].iter_mut().zip(row) {
                *r = v / reference;
            }
        }
        // Equal rows side by side, the first of them first.
        let compare = |a: usize, b: usize| {
            let pairs = relative.row(a).iter().zip(relative.row(b));
            pairs
                .map(|(x, y)| x.total_cmp(y))
                .find(|o| o.is_ne())
                .unwrap_or(Ordering::Equal)
        };
        let mut order: Vec<usize> = (0..s.rows).collect();
        sort_indices_by(&mut order, &mut |a, b| compare(a, b));
        let mut first: Vec<usize> = (0..s.rows).collect();
        for k in 1..order.len() {
            if compare(order[k - 1], order[k]).is_eq() {
                first[order[k]] = first[order[k - 1]];
            }
        }
        // The patterns in the order in which they first occur.
        let mut out = Self {
            weights: Vec::new(),
            members: Vec::new(),
        };
        let mut pattern = vec![0; s.rows];
        for i in 0..s.rows {
            if first[i] == i {
                let weights: Vec<f64> = relative.row(i).iter().map(|v| 1.0 / v).collect();
                if weights.iter().any(|w| !w.is_finite() || *w == 0.0) {
                    return Err(range("The standard deviations of a row or column are too far apart for a number."));
                }
                pattern[i] = out.weights.len();
                out.weights.push(weights);
                out.members.push(Vec::new());
            }
            out.members[pattern[first[i]]].push(i);
        }
        Ok(out)
    }
}

/// The diagonal of an upper triangle says that a column is a combination of
/// the others.
fn deficient(qr: &Qr, rows: usize, columns: usize) -> bool {
    let r = qr.r_by_rows();
    let d: Vec<f64> = (0..columns).map(|i| r[i * columns + i].abs()).collect();
    !d.iter().all(|v| v.is_finite())
        || smallest(&d) <= rows.max(columns) as f64 * spacing(largest(&d))
}

fn columns_of(m: &Mat) -> Vec<Vec<f64>> {
    (0..m.cols).map(|j| m.column(j)).collect()
}

/// `solveWeightedRows`: the coefficients on the columns of `b` that fit every
/// row of `y` best with its own weights.
fn solve_rows(y: &Mat, b: &Mat, patterns: &Patterns) -> Mat {
    let mut out = Mat::zeros(y.rows, b.cols);
    let columns = columns_of(b);
    for (w, members) in patterns.weights.iter().zip(&patterns.members) {
        let weigh = |v: &[f64]| -> Vec<f64> { v.iter().zip(w).map(|(v, w)| v * w).collect() };
        let weighted: Vec<Vec<f64>> = columns.iter().map(|c| weigh(c)).collect();
        let qr = Qr::new(&weighted);
        let inverse =
            deficient(&qr, b.rows, b.cols).then(|| pinv(&Mat::from_columns(b.rows, &weighted)));
        for &i in members {
            // Every row by its own scale, so that large and small ones do not meet.
            let scale = match largest(y.row(i)) {
                m if m > 0.0 => m,
                _ => 1.0,
            };
            let row: Vec<f64> = y.row(i).iter().map(|v| v / scale).collect();
            let right = weigh(&row);
            let solution = match &inverse {
                Some(p) => (0..b.cols)
                    .map(|r| crate::matrix::dot(p.row(r), &right))
                    .collect(),
                None => qr.solve(&right),
            };
            for (o, v) in out.row_mut(i).iter_mut().zip(solution) {
                *o = v * scale;
            }
        }
    }
    out
}

/// `weightedSumOfSquares` of `(x - t v') ./ s`, and its logarithm, which is
/// finite also where the sum itself is too large or too small for a number.
fn weighted_sum(x: &Mat, s: &Mat, t: &Mat, v: &Mat) -> (f64, f64) {
    let model = mul_bt(t, v);
    let cells = x.data.iter().zip(&model.data).zip(&s.data);
    let e: Vec<f64> = cells.map(|((x, m), s)| (x - m) / s).collect();
    let m = if e.iter().any(|v| v.is_nan()) {
        f64::NAN
    } else {
        largest(&e)
    };
    if m == 0.0 {
        return (0.0, f64::NEG_INFINITY);
    }
    if !m.is_finite() {
        return (f64::INFINITY, f64::INFINITY);
    }
    let q: f64 = e.iter().map(|v| (v / m) * (v / m)).sum();
    (m * m * q, 2.0 * m.ln() + q.ln())
}

/// Where a search from one start ended.
struct Run {
    v: Mat,
    t: Mat,
    norms: Vec<f64>,
    logs: Vec<f64>,
    converged: bool,
    reason: &'static str,
}

/// What a search works on: the scaled data and standard deviations.
struct Problem<'a> {
    x: Mat,
    turned: Mat,
    s: Mat,
    rows: &'a Patterns,
    columns: Patterns,
}

fn full_rank(factor: &Mat) -> Result<Qr> {
    let qr = Qr::new(&columns_of(factor));
    // (`max(size(R))` of the square triangle, as PATworks has it.)
    if deficient(&qr, factor.cols, factor.cols) {
        return Err(rank(
            "With these standard deviations the data do not have as many components as numComponents; ask for fewer.".to_string(),
        ));
    }
    Ok(qr)
}

impl Problem<'_> {
    fn objective(&self, t: &Mat, v: &Mat) -> Result<(f64, f64)> {
        let (norm, log) = weighted_sum(&self.x, &self.s, t, v);
        if log == f64::INFINITY {
            return Err(range(
                "The weighted sum of squares is too large for a number.",
            ));
        }
        Ok((norm, log))
    }

    /// `startAndAlternate`; `None` for a start that is not below `bound`.
    fn search(
        &self,
        start: Mat,
        options: &MlpcaOptions,
        bound: Option<f64>,
    ) -> Result<Option<Run>> {
        let t = solve_rows(&self.x, &start, self.rows);
        full_rank(&t)?;
        let (norm, log) = self.objective(&t, &start)?;
        if bound.is_some_and(|b| !(log < b)) {
            return Ok(None);
        }
        let mut run = Run {
            v: start,
            t,
            norms: vec![norm],
            logs: vec![log],
            converged: log == f64::NEG_INFINITY,
            reason: "zero-residual",
        };
        if run.converged {
            return Ok(Some(run));
        }
        run.reason = "maximum-iterations";
        let mut last = log;
        for _ in 0..options.max_iterations {
            let loadings = solve_rows(&self.turned, &run.t, &self.columns);
            let v = Mat::from_columns(loadings.rows, &full_rank(&loadings)?.q_columns());
            let t = solve_rows(&self.x, &v, self.rows);
            full_rank(&t)?;
            let (norm, log) = self.objective(&t, &v)?;
            let change = log - last;
            if change > 0.0 {
                // Rounding made it rise: the factors before it stay.
                run.converged = change.exp_m1() <= options.tolerance;
                run.reason = if run.converged {
                    "relative-objective"
                } else {
                    "nonmonotone-update"
                };
                break;
            }
            (run.v, run.t, last) = (v, t, log);
            run.norms.push(norm);
            run.logs.push(log);
            if log == f64::NEG_INFINITY {
                (run.converged, run.reason) = (true, "zero-residual");
                break;
            }
            if -change.exp_m1() <= options.tolerance {
                (run.converged, run.reason) = (true, "relative-objective");
                break;
            }
        }
        Ok(Some(run))
    }

    /// The better end of the two starts.
    fn fit(&self, first: Mat, options: &MlpcaOptions) -> Result<Run> {
        let run = self.search(first, options, None)?.expect("no bound");
        let end = run.logs[run.logs.len() - 1];
        if !run.converged || end == f64::NEG_INFINITY {
            return Ok(run);
        }
        let mut scaled = self.x.clone();
        scaled
            .data
            .iter_mut()
            .zip(&self.s.data)
            .for_each(|(v, s)| *v /= s);
        let size = largest(&scaled.data);
        scaled.data.iter_mut().for_each(|v| *v /= size);
        let start = svd_partial(&scaled, options.num_components).v;
        match self.search(start, options, Some(end)) {
            Ok(Some(other)) if other.logs[other.logs.len() - 1] < end => Ok(other),
            Err(e) if e.id != "patworks:multiway:MLPCARank" => Err(e),
            _ => Ok(run),
        }
    }
}

/// `fit(MLPCA(...), X, StandardDeviations=S)`.
pub fn fit_mlpca(x: &Mat, s: &Mat, options: &MlpcaOptions) -> Result<MlpcaModel> {
    check(x, s, GAPS_OF_A_FIT)?;
    let count = options.num_components;
    if count >= x.rows.min(x.cols) {
        return Err(Error::new(
            "patworks:multiway:Ranks",
            format!(
                "numComponents is {count}; a matrix of {} x {} allows at most {}, one fewer than its smaller size.",
                x.rows,
                x.cols,
                x.rows.min(x.cols) - 1
            ),
        ));
    }
    let data_scale = largest(&x.data);
    if data_scale == 0.0 {
        return Err(rank("Every value of the matrix is zero.".to_string()));
    }
    let (least, most) = (smallest(&s.data), largest(&s.data));
    if !(most / least).is_finite() {
        return Err(range(
            "The largest and the smallest standard deviation are too far apart for a number.",
        ));
    }
    let noise_scale = most.sqrt() * least.sqrt();
    let over = |m: &Mat, scale: f64| Mat {
        rows: m.rows,
        cols: m.cols,
        data: m.data.iter().map(|v| v / scale).collect(),
    };
    let (xn, sn) = (over(x, data_scale), over(s, noise_scale));
    let svd = svd_partial(&xn, count);
    let limit = x.rows.max(x.cols) as f64 * spacing(svd.s[0]);
    let input_rank = svd.s.iter().filter(|v| **v > limit).count();
    if input_rank < count {
        return Err(rank(format!(
            "numComponents is {count}, but the matrix has a rank of {input_rank}."
        )));
    }
    let rows = Patterns::of(s)?;
    let run = if s.data.iter().all(|v| *v == s.data[0]) {
        let mut t = svd.u;
        for i in 0..t.rows {
            for (v, d) in t.row_mut(i).iter_mut().zip(&svd.s) {
                *v *= d;
            }
        }
        let (norm, log) = weighted_sum(&xn, &sn, &t, &svd.v);
        Run {
            v: svd.v,
            t,
            norms: vec![norm],
            logs: vec![log],
            converged: true,
            reason: "uniform-uncertainty-SVD",
        }
    } else {
        let problem = Problem {
            turned: transpose(&xn),
            x: xn,
            s: sn,
            rows: &rows,
            columns: Patterns::of(&transpose(s))?,
        };
        problem.fit(svd.v, options)?
    };
    let log_scale = data_scale.ln() - noise_scale.ln();
    finish(x, s, run, &rows, input_rank, log_scale)
}

/// Components in descending size, the largest loading of each positive, and
/// the scores of the original rows.
fn finish(
    x: &Mat,
    s: &Mat,
    run: Run,
    rows: &Patterns,
    input_rank: usize,
    log_scale: f64,
) -> Result<MlpcaModel> {
    let mut v = matmul(&run.v, &svd_econ(&run.t).v);
    for r in 0..v.cols {
        let column = v.column(r);
        let size = largest(&column);
        let first = column.iter().find(|x| x.abs() == size);
        if first.is_some_and(|x| *x < 0.0) {
            (0..v.rows).for_each(|i| v.row_mut(i)[r] *= -1.0);
        }
    }
    let t = solve_rows(x, &v, rows);
    if !t.is_finite() {
        return Err(range("The scores are too large for a number."));
    }
    let model = mul_bt(&t, &v);
    let mut cells = x.data.iter().zip(&model.data).zip(&s.data);
    if !cells.all(|((x, m), s)| ((x - m) / s).is_finite()) {
        return Err(range("The weighted residuals are too large for a number."));
    }
    let (objective, log_objective) = weighted_sum(x, s, &t, &v);
    if !objective.is_finite() {
        return Err(range(
            "The weighted sum of squares is too large for a number.",
        ));
    }
    let logs: Vec<f64> = run.logs.iter().map(|l| l + 2.0 * log_scale).collect();
    Ok(MlpcaModel {
        singular_values: (0..t.cols)
            .map(|r| {
                let column = t.column(r);
                let size = largest(&column).max(f64::MIN_POSITIVE);
                let scaled: Vec<f64> = column.iter().map(|v| v / size).collect();
                size * crate::matrix::norm(&scaled)
            })
            .collect(),
        loadings: v,
        training_scores: t,
        objective,
        log_objective,
        objective_history: logs.iter().map(|l| l.exp()).collect(),
        num_iterations: logs.len() - 1,
        log_objective_history: logs,
        normalized_objective_history: run.norms,
        converged: run.converged,
        termination_reason: run.reason,
        input_rank,
    })
}

impl MlpcaModel {
    /// The scores of new rows with their own standard deviations, and how
    /// many different patterns these have.
    pub fn transform(&self, x: &Mat, s: &Mat) -> Result<(Mat, usize)> {
        check(x, s, "")?;
        if x.cols != self.loadings.rows {
            return Err(Error::new(
                "patworks:multiway:ShapeMismatch",
                format!(
                    "The model was fitted on {} variables; these rows have {}.",
                    self.loadings.rows, x.cols
                ),
            ));
        }
        let patterns = Patterns::of(s)?;
        let scores = solve_rows(x, &self.loadings, &patterns);
        if !scores.is_finite() {
            return Err(range("The scores are too large for a number."));
        }
        Ok((scores, patterns.weights.len()))
    }

    /// The rows that scores stand for.
    pub fn inverse_transform(&self, scores: &Mat) -> Result<Mat> {
        if scores.cols != self.loadings.cols || !scores.is_finite() {
            return Err(Error::new(
                "patworks:multiway:Scores",
                format!(
                    "Scores need {} finite values in each row; these are {} x {}.",
                    self.loadings.cols, scores.rows, scores.cols
                ),
            ));
        }
        let x = mul_bt(scores, &self.loadings);
        if !x.is_finite() {
            return Err(range("The reconstruction is too large for a number."));
        }
        Ok(x)
    }

    pub fn diagnostics(&self, x: &Mat, s: &Mat) -> Result<MlpcaDiagnostics> {
        let (scores, pattern_count) = self.transform(x, s)?;
        let reconstruction = self.inverse_transform(&scores)?;
        let weighted_residuals: Vec<f64> = (0..x.rows)
            .map(|i| {
                let cells = x.row(i).iter().zip(reconstruction.row(i)).zip(s.row(i));
                cells.map(|((x, m), s)| ((x - m) / s).powi(2)).sum()
            })
            .collect();
        if weighted_residuals.iter().any(|q| !q.is_finite()) {
            return Err(range("The weighted residuals are too large for a number."));
        }
        Ok(MlpcaDiagnostics {
            scores,
            reconstruction,
            weighted_residuals,
            pattern_count,
        })
    }
}
