//! Arrays of three or more modes for the multilinear models (`parafac`,
//! `tucker`): PATworks' `multiway.internal.TensorOps` and `missingTensor`, and
//! what every fitted model of them does with new samples.
//!
//! Arrays are in C order (the last index varies fastest) with their shape.
//! Unfolding along a mode puts that mode in the rows and, as MATLAB's
//! `reshape(permute(X, [mode, others]), size(X, mode), [])`, the other modes in
//! the columns with the first of them varying fastest ([`crate::multiway`]).
//! Modes count from 0 here, `sample_mode` of the options from 1 as in PATworks.

// `!(a > b)` keeps NaN refused.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, norm, Mat};
use crate::multiway::{fold, matlab_shape, unfold};
use crate::regressors::linalg::{matmul, mul_bt, transpose};
use crate::svd::{svd_econ, svd_partial};

/// `[mode, the other modes in order]`.
fn order(mode: usize, count: usize) -> Vec<usize> {
    let mut all = vec![mode];
    all.extend(others(mode, count));
    all
}

/// The modes other than `mode`, in order.
pub(crate) fn others(mode: usize, count: usize) -> Vec<usize> {
    (0..count).filter(|&m| m != mode).collect()
}

/// `TensorOps.unfold`.
pub(crate) fn unfold_mode(data: &[f64], shape: &[usize], mode: usize) -> Mat {
    unfold(data, shape, &order(mode, shape.len()))
}

/// `TensorOps.fold`: the array of an unfolded matrix; `shape` with
/// `matrix.rows` along `mode`.
pub(crate) fn fold_mode(matrix: &Mat, shape: &[usize], mode: usize) -> (Vec<f64>, Vec<usize>) {
    let mut shape = shape.to_vec();
    shape[mode] = matrix.rows;
    let data = fold(matrix, &shape, &order(mode, shape.len()));
    (data, shape)
}

/// `TensorOps.modeProduct`: every fibre along `mode` times `u` (rows of `u`
/// become the new size of the mode).
pub(crate) fn mode_product(
    data: &[f64],
    shape: &[usize],
    u: &Mat,
    mode: usize,
) -> (Vec<f64>, Vec<usize>) {
    fold_mode(&matmul(u, &unfold_mode(data, shape, mode)), shape, mode)
}

/// `TensorOps.contract` with the transposed factors already formed (or their
/// pseudo-inverses): the core of an array.
pub(crate) fn contract(
    data: &[f64],
    shape: &[usize],
    transposed: &[Mat],
) -> (Vec<f64>, Vec<usize>) {
    let mut now = (data.to_vec(), shape.to_vec());
    for (mode, u) in transposed.iter().enumerate() {
        now = mode_product(&now.0, &now.1, u, mode);
    }
    now
}

/// `TensorOps.expand`: the array of a core and one basis per mode.
pub(crate) fn expand(core: &[f64], ranks: &[usize], factors: &[Mat]) -> Vec<f64> {
    contract(core, ranks, factors).0
}

/// `TensorOps.khatriRao(factors, modes)`, transposed: one row per component,
/// the products of its profiles with the first of `modes` varying fastest.
pub(crate) fn khatri_rao_rows(factors: &[Mat], modes: &[usize]) -> Mat {
    let components = factors[modes[0]].cols;
    let width: usize = modes.iter().map(|&m| factors[m].rows).product();
    let mut out = Mat::zeros(components, width);
    for r in 0..components {
        let mut products = vec![1.0];
        for &m in modes {
            let profile = factors[m].column(r);
            products = profile
                .iter()
                .flat_map(|next| products.iter().map(move |v| v * next))
                .collect();
        }
        out.row_mut(r).copy_from_slice(&products);
    }
    out
}

/// The leading `keep` left singular vectors of `a`, as orthonormal columns.
/// `None` when `a` has fewer than `keep` (`svd(a, 'econ')`). LAPACK returns
/// some orthonormal vectors for singular values of zero, our SVD zeros: those
/// are filled with unit vectors made orthogonal to the others.
pub(crate) fn leading_left(a: &Mat, keep: usize) -> Option<Mat> {
    if keep > a.rows.min(a.cols) {
        return None;
    }
    let left = svd_partial(a, keep).u;
    let mut columns: Vec<Vec<f64>> = Vec::with_capacity(keep);
    for c in 0..keep {
        let mut column = left.column(c);
        if !(norm(&column) > 0.5) {
            column = complement(&columns, a.rows);
        }
        columns.push(column);
    }
    Some(Mat::from_columns(a.rows, &columns))
}

/// A unit vector orthogonal to the orthonormal `columns` (fewer than `n`):
/// the unit vector of the first axis that they cover least, projected twice.
fn complement(columns: &[Vec<f64>], n: usize) -> Vec<f64> {
    let covered = |i: usize| columns.iter().map(|c| c[i] * c[i]).sum::<f64>();
    let mut least = 0;
    for i in 1..n {
        if covered(i) < covered(least) {
            least = i;
        }
    }
    let mut v = vec![0.0; n];
    v[least] = 1.0;
    for _ in 0..2 {
        for c in columns {
            let along = dot(c, &v);
            v.iter_mut().zip(c).for_each(|(x, y)| *x -= along * y);
        }
    }
    let length = norm(&v);
    v.iter_mut().for_each(|x| *x /= length);
    v
}

/// `sum(x.^2, 'all')`.
pub(crate) fn sum_of_squares(x: &[f64]) -> f64 {
    dot(x, x)
}

/// "10 x 8 x 6".
pub(crate) fn sizes_text(shape: &[usize]) -> String {
    let sizes: Vec<String> = shape.iter().map(usize::to_string).collect();
    sizes.join(" x ")
}

pub(crate) fn shape_error(message: String) -> Error {
    Error::new("patworks:multiway:TensorShape", message)
}

pub(crate) fn no_variation() -> Error {
    Error::new(
        "patworks:multiway:DegenerateTensor",
        "The array has no variation to describe: every value is zero (after centering, when center is true).",
    )
}

/// An array as `fit` and `transform` take it: as many values as its shape
/// says, at least one, and none that is not finite (NaN when `gaps`).
pub(crate) fn check_values(data: &[f64], shape: &[usize], gaps: bool) -> Result<()> {
    let count = shape.iter().try_fold(1usize, |acc, &d| acc.checked_mul(d));
    if shape.is_empty() || count != Some(data.len()) || data.is_empty() {
        return Err(shape_error(format!(
            "An array of {} needs as many values as its sizes multiply to, at least one; it has {}.",
            sizes_text(shape),
            data.len()
        )));
    }
    let bad = |v: &&f64| !(v.is_finite() || (gaps && v.is_nan()));
    let count = data.iter().filter(bad).count();
    if count > 0 {
        return Err(shape_error(format!(
            "{count} of the {} values of the array are not finite numbers.",
            data.len()
        )));
    }
    Ok(())
}

/// The sizes of an array to fit, as MATLAB counts modes (trailing ones do not
/// count), and its sample mode from 0.
fn check_modes(shape: &[usize], sample_mode: usize) -> Result<(Vec<usize>, usize)> {
    let sizes = matlab_shape(shape, 0);
    if sizes.len() < 3 {
        return Err(shape_error(format!(
            "This model needs an array of at least three dimensions, where sizes of 1 at the end do not count; this one is {}.",
            sizes_text(shape)
        )));
    }
    if sample_mode < 1 || sample_mode > sizes.len() {
        return Err(shape_error(format!(
            "sampleMode is {sample_mode}, but the array has {} dimensions ({}).",
            sizes.len(),
            sizes_text(shape)
        )));
    }
    Ok((sizes, sample_mode - 1))
}

fn mean_of(matrix: &Mat, center: bool) -> Result<Vec<f64>> {
    if !center {
        return Ok(vec![0.0; matrix.cols]);
    }
    if matrix.rows < 2 {
        return Err(shape_error(
            "Centering needs at least two samples; this array has one.".to_string(),
        ));
    }
    Ok(matrix.column_means())
}

/// `matrix - average`, row by row.
pub(crate) fn centered(matrix: &Mat, average: &[f64]) -> Mat {
    let mut out = matrix.clone();
    for i in 0..out.rows {
        for (v, m) in out.row_mut(i).iter_mut().zip(average) {
            *v -= m;
        }
    }
    out
}

/// An array ready to be fitted: samples in the rows of `matrix`, less
/// `average`; `energy` is its sum of squares.
pub(crate) struct Prepared {
    pub sizes: Vec<usize>,
    pub sample_mode: usize,
    pub matrix: Mat,
    pub average: Vec<f64>,
    pub energy: f64,
}

impl Prepared {
    /// `TensorOps.fitData`.
    pub fn new(data: &[f64], shape: &[usize], sample_mode: usize, center: bool) -> Result<Self> {
        check_values(data, shape, false)?;
        let (sizes, sample_mode) = check_modes(shape, sample_mode)?;
        let raw = unfold_mode(data, &sizes, sample_mode);
        Self::from_rows(raw, sizes, sample_mode, center)
    }

    /// The same of samples that already stand in the rows of a matrix.
    pub fn from_rows(
        raw: Mat,
        sizes: Vec<usize>,
        sample_mode: usize,
        center: bool,
    ) -> Result<Self> {
        let average = mean_of(&raw, center)?;
        let matrix = if center {
            centered(&raw, &average)
        } else {
            raw
        };
        let energy = sum_of_squares(&matrix.data);
        if !energy.is_finite() {
            return Err(Error::new(
                "patworks:multiway:TensorNumerics",
                "The values of the array are so large that their squares overflow; divide it by a constant first.",
            ));
        }
        if energy == 0.0 {
            return Err(no_variation());
        }
        Ok(Self {
            sizes,
            sample_mode,
            matrix,
            average,
            energy,
        })
    }

    /// The array unfolded along every mode.
    pub fn unfolded(&self) -> Vec<Mat> {
        unfold_all(&self.matrix, &self.sizes, self.sample_mode)
    }
}

/// The array of `matrix` (unfolded along the samples), unfolded along every mode.
pub(crate) fn unfold_all(matrix: &Mat, sizes: &[usize], sample_mode: usize) -> Vec<Mat> {
    let (data, shape) = fold_mode(matrix, sizes, sample_mode);
    (0..shape.len())
        .map(|mode| unfold_mode(&data, &shape, mode))
        .collect()
}

/// An array with gaps at the start of its fit (`missingTensor`): `raw` has the
/// NaN, `gaps` their places in it, `filled` the start values in them.
pub(crate) struct Gapped {
    pub sizes: Vec<usize>,
    pub sample_mode: usize,
    pub raw: Mat,
    pub gaps: Vec<bool>,
    pub filled: Mat,
    pub average: Vec<f64>,
}

impl Gapped {
    pub fn new(data: &[f64], shape: &[usize], sample_mode: usize, center: bool) -> Result<Self> {
        check_values(data, shape, true)?;
        let (sizes, sample_mode) = check_modes(shape, sample_mode)?;
        let raw = unfold_mode(data, &sizes, sample_mode);
        let gaps: Vec<bool> = raw.data.iter().map(|v| v.is_nan()).collect();
        let filled = start_of(&raw, &gaps)?;
        let average = mean_of(&filled, center)?;
        if raw.data.iter().all(|v| v.is_nan() || *v == 0.0) {
            return Err(no_variation());
        }
        Ok(Self {
            sizes,
            sample_mode,
            raw,
            gaps,
            filled,
            average,
        })
    }

    /// The observed cells less the mean sample, zero in the gaps.
    pub fn target(&self) -> Mat {
        let mut out = centered(&self.raw, &self.average);
        for (v, gap) in out.data.iter_mut().zip(&self.gaps) {
            if *gap {
                *v = 0.0;
            }
        }
        out
    }

    /// Put the model's values in the gaps, and take the mean sample again
    /// from the completed array when `center`.
    pub fn impute(&mut self, model: &Mat, center: bool) {
        let cols = self.raw.cols;
        for (k, gap) in self.gaps.iter().enumerate() {
            if *gap {
                self.filled.data[k] = model.data[k] + self.average[k % cols];
            }
        }
        if center {
            self.average = self.filled.column_means();
        }
    }

    /// `sum((target - model(observed)).^2)`.
    pub fn error_of(&self, target: &Mat, model: &Mat) -> f64 {
        let cells = target.data.iter().zip(&model.data).zip(&self.gaps);
        let seen = cells.filter(|(_, gap)| !**gap);
        seen.map(|((t, m), _)| (t - m) * (t - m)).sum()
    }

    /// The gaps as places in the array as given (C order), and what the fit
    /// put there.
    pub fn imputed(&self) -> (Vec<usize>, Vec<f64>) {
        let holes = Mat {
            rows: self.raw.rows,
            cols: self.raw.cols,
            data: self.gaps.iter().map(|g| f64::from(u8::from(*g))).collect(),
        };
        let (marks, _) = fold_mode(&holes, &self.sizes, self.sample_mode);
        let (values, _) = fold_mode(&self.filled, &self.sizes, self.sample_mode);
        (0..marks.len())
            .filter(|&k| marks[k] != 0.0)
            .map(|k| (k, values[k]))
            .unzip()
    }
}

/// `patworks.internal.missingStart(X, true)`: every gap at the mean of its
/// variable over the samples; a variable that no sample has starts at the
/// mean of all observed cells.
fn start_of(raw: &Mat, gaps: &[bool]) -> Result<Mat> {
    let (n, p) = (raw.rows, raw.cols);
    for i in 0..n {
        if gaps[i * p..(i + 1) * p].iter().all(|g| *g) {
            let message = format!(
                "Sample {} has no value at all, so there is nothing to fit it by; leave it out.",
                i + 1
            );
            return Err(Error::new("patworks:missing:AllVariablesMissing", message).at_row(i));
        }
    }
    let mean = |values: Vec<f64>| values.iter().sum::<f64>() / values.len() as f64;
    let all = mean(raw.data.iter().copied().filter(|v| !v.is_nan()).collect());
    let mut filled = raw.clone();
    for j in 0..p {
        let own: Vec<f64> = raw.column(j).into_iter().filter(|v| !v.is_nan()).collect();
        if own.len() == n {
            continue;
        }
        let start = if own.is_empty() { all } else { mean(own) };
        for i in 0..n {
            if gaps[i * p + j] {
                filled.data[i * p + j] = start;
            }
        }
    }
    Ok(filled)
}

/// Whether the fit has settled: `|before - now| <= tolerance * before`
/// (`before` at least eps times the sum of squares of the data).
pub(crate) fn settled(before: f64, now: f64, energy: f64, tolerance: f64) -> bool {
    (before - now).abs() / before.max(f64::EPSILON * energy) <= tolerance
}

/// `TensorOps.projection(basis)`, transposed like `basis_rows` (one row per
/// component): the scores of a sample are the projection times its values.
fn projection_rows(basis_rows: &Mat) -> Result<Mat> {
    let basis = transpose(basis_rows);
    let svd = svd_econ(&basis);
    let largest = svd.s.first().copied().unwrap_or(0.0);
    let limit = basis.rows.max(basis.cols) as f64 * spacing(largest);
    if svd.s.len() < basis.cols || svd.s.iter().any(|s| !(*s > limit) || !s.is_finite()) {
        return Err(Error::new(
            "patworks:multiway:DegenerateTensor",
            "Two or more of the fitted patterns are the same, or one is empty, so the amounts of a sample cannot be told apart. Ask for fewer of them: a lower numComponents, or lower ranks.",
        ));
    }
    let mut left = svd.u; // P x R
    for i in 0..left.rows {
        for (v, s) in left.row_mut(i).iter_mut().zip(&svd.s) {
            *v /= s;
        }
    }
    Ok(mul_bt(&svd.v, &left))
}

/// `TensorOps.newData`: new samples, for a model fitted on an array of
/// `sizes`, in the rows of a matrix.
pub(crate) fn new_samples(
    data: &[f64],
    shape: &[usize],
    sizes: &[usize],
    sample_mode: usize,
) -> Result<Mat> {
    check_values(data, shape, false)?;
    let count = sizes.len();
    let given = matlab_shape(shape, 0);
    let padded = matlab_shape(shape, count);
    let same = |m: &usize| padded[*m] == sizes[*m];
    if given.len() > count || !others(sample_mode, count).iter().all(same) {
        return Err(Error::new(
            "patworks:multiway:ShapeMismatch",
            format!(
                "The model was fitted on an array of {}, with the samples in mode {}; every other size must be the same, and this array is {}.",
                sizes_text(sizes),
                sample_mode + 1,
                sizes_text(shape)
            ),
        ));
    }
    Ok(unfold_mode(data, &padded, sample_mode))
}

/// A fitted PARAFAC or Tucker model.
#[derive(Clone, Debug)]
pub struct TensorModel {
    /// The sizes of the training array.
    pub sizes: Vec<usize>,
    /// Which of them the samples are, from 0.
    pub sample_mode: usize,
    /// The mean sample, unfolded (zeros without centering).
    pub average: Vec<f64>,
    /// One matrix per mode: its size x components.
    pub factors: Vec<Mat>,
    /// The core and its sizes (Tucker).
    pub core: Option<(Vec<f64>, Vec<usize>)>,
    /// How far the data agree with the trilinear model, per cent (PARAFAC;
    /// not in PATworks).
    pub core_consistency: Option<f64>,
    /// The pattern of each component over an unfolded sample, in rows.
    pub basis_rows: Mat,
    projection_rows: Mat,
    pub training_scores: Mat,
    pub objective_history: Vec<f64>,
    pub num_iterations: usize,
    pub converged: bool,
    pub termination_reason: &'static str,
    /// Places of the gaps in the training array (C order), ascending.
    pub missing_indices: Vec<usize>,
    pub imputed_values: Vec<f64>,
}

/// What `diagnostics` gives.
#[derive(Clone, Debug)]
pub struct TensorDiagnostics {
    pub scores: Mat,
    pub reconstruction: Vec<f64>,
    pub reconstruction_shape: Vec<usize>,
    pub q_residuals: Vec<f64>,
    pub relative_error: f64,
}

/// How a fit ended.
pub(crate) struct Ended {
    pub sizes: Vec<usize>,
    pub sample_mode: usize,
    pub average: Vec<f64>,
    pub objective_history: Vec<f64>,
    pub converged: bool,
}

impl TensorModel {
    /// The model of `matrix`, the (completed) data without the mean, on the
    /// fitted patterns: the scores are its least-squares amounts.
    pub(crate) fn of(end: Ended, matrix: &Mat, factors: Vec<Mat>, basis_rows: Mat) -> Result<Self> {
        let projection_rows = projection_rows(&basis_rows)?;
        Ok(Self {
            sizes: end.sizes,
            sample_mode: end.sample_mode,
            average: end.average,
            factors,
            core: None,
            core_consistency: None,
            training_scores: mul_bt(matrix, &projection_rows),
            basis_rows,
            projection_rows,
            num_iterations: end.objective_history.len() - 1,
            objective_history: end.objective_history,
            converged: end.converged,
            termination_reason: if end.converged {
                "relative-objective-change"
            } else {
                "maximum-iterations"
            },
            missing_indices: Vec::new(),
            imputed_values: Vec::new(),
        })
    }

    /// Scores of new samples: least squares on the fitted patterns.
    pub fn transform(&self, data: &[f64], shape: &[usize]) -> Result<Mat> {
        let rows = centered(
            &new_samples(data, shape, &self.sizes, self.sample_mode)?,
            &self.average,
        );
        Ok(mul_bt(&rows, &self.projection_rows))
    }

    /// The samples of an unfolded matrix without the mean, as an array.
    fn array_of(&self, mut matrix: Mat) -> (Vec<f64>, Vec<usize>) {
        for i in 0..matrix.rows {
            for (v, m) in matrix.row_mut(i).iter_mut().zip(&self.average) {
                *v += m;
            }
        }
        fold_mode(&matrix, &self.sizes, self.sample_mode)
    }

    /// The mean sample as an array (C order) with one sample.
    pub fn mean_array(&self) -> Vec<f64> {
        let row = Mat {
            rows: 1,
            cols: self.average.len(),
            data: self.average.clone(),
        };
        fold_mode(&row, &self.sizes, self.sample_mode).0
    }

    /// The patterns as an array (C order), the components in place of the samples.
    pub fn pattern_array(&self) -> Vec<f64> {
        fold_mode(&self.basis_rows, &self.sizes, self.sample_mode).0
    }

    /// The array that scores stand for, and its shape.
    pub fn inverse_transform(&self, scores: &Mat) -> Result<(Vec<f64>, Vec<usize>)> {
        if scores.rows == 0 || scores.cols != self.basis_rows.rows || !scores.is_finite() {
            return Err(Error::new(
                "patworks:multiway:ScoreShape",
                format!(
                    "Scores need one row per sample and {} finite values in each; these are {}.",
                    self.basis_rows.rows,
                    sizes_text(&[scores.rows, scores.cols])
                ),
            ));
        }
        Ok(self.array_of(matmul(scores, &self.basis_rows)))
    }

    /// The training array as the model has it: core and bases of Tucker (its
    /// decomposition, which for `hosvd` is not the projection that
    /// `inverse_transform(training_scores)` gives), else from the scores.
    pub fn reconstruct(&self) -> (Vec<f64>, Vec<usize>) {
        let matrix = match &self.core {
            Some((core, ranks)) => {
                let array = expand(core, ranks, &self.factors);
                unfold_mode(&array, &self.sizes, self.sample_mode)
            }
            None => matmul(&self.training_scores, &self.basis_rows),
        };
        self.array_of(matrix)
    }

    /// `diagnostics(X)`: scores, reconstruction, the sum of squared residuals
    /// of every sample and the error relative to the size of `X`.
    pub fn diagnostics(&self, data: &[f64], shape: &[usize]) -> Result<TensorDiagnostics> {
        let scores = self.transform(data, shape)?;
        let (reconstruction, reconstruction_shape) = self.inverse_transform(&scores)?;
        let residual: Vec<f64> = data
            .iter()
            .zip(&reconstruction)
            .map(|(a, b)| a - b)
            .collect();
        let residual = unfold_mode(&residual, &reconstruction_shape, self.sample_mode);
        let q_residuals: Vec<f64> = (0..residual.rows)
            .map(|i| sum_of_squares(residual.row(i)))
            .collect();
        let relative_error = if q_residuals.iter().any(|q| *q > 0.0) {
            (q_residuals.iter().sum::<f64>() / sum_of_squares(data)).sqrt()
        } else {
            0.0
        };
        Ok(TensorDiagnostics {
            scores,
            reconstruction,
            reconstruction_shape,
            q_residuals,
            relative_error,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_singular_vectors_are_filled_with_orthonormal_ones() {
        // Rank one, and zero beyond it: three of the four asked for are filled.
        let profile = [1.0, -2.0, 0.5, 3.0];
        let mut a = Mat::zeros(4, 9);
        for i in 0..4 {
            for j in 0..9 {
                a.data[i * 9 + j] = profile[i] * (j as f64 + 1.0);
            }
        }
        for keep in 1..=4 {
            let left = leading_left(&a, keep).unwrap();
            for c in 0..keep {
                for d in 0..keep {
                    let expected = f64::from(u8::from(c == d));
                    let found = dot(&left.column(c), &left.column(d));
                    assert!((found - expected).abs() < 1e-14, "{keep}: {c}, {d}");
                }
            }
        }
        assert!(leading_left(&a, 5).is_none());
    }

    #[test]
    fn khatri_rao_has_the_first_mode_fastest() {
        let a = Mat::new(2, 1, vec![1.0, 10.0]).unwrap();
        let b = Mat::new(3, 1, vec![1.0, 2.0, 3.0]).unwrap();
        let rows = khatri_rao_rows(&[a, b], &[0, 1]);
        assert_eq!(rows.data, [1.0, 10.0, 2.0, 20.0, 3.0, 30.0]);
    }
}
