//! `patworks.multiway.NPLS`: partial least squares of one or several responses
//! on an array of three or more modes (Bro 1996, multilinear PLS).
//!
//! Every component has one weight profile per mode beside the samples, each of
//! unit length: the best rank-one approximation of the covariances between
//! the array and a score `u` of the responses. Two such modes take the
//! leading singular vectors of the matrix of covariances; more take
//! alternating least squares from the leading singular vectors of its
//! unfoldings and from one seeded random start, keeping the better. With
//! several responses `u` starts at the residual response of the largest sum
//! of squares and follows `u = R (R' t) / |R' t|` until the score `t` settles.
//!
//! The array is not deflated: a score is `X w` with the Kronecker product `w`
//! of the profiles, so new samples need one product (de Jong 1998). The
//! responses are regressed on all scores together. Reconstructions use the
//! least-squares core of the scores and profiles (Bro, Smilde and de Jong
//! 2001). With a mode of size one beside the variables this is ordinary PLS.
//!
//! **Differences.** `randn` is Marsaglia's polar method on the same
//! `mt19937ar` stream ([`crate::augment::RandomState`]): another random start
//! than MATLAB's for the same seed (four modes or more only).

// `!(a > b)` keeps NaN refused.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

use crate::augment::RandomState;
use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::lstsq::Qr;
use crate::matrix::{dot, norm, Mat};
use crate::mixture::{prediction_metrics, PredictionMetrics};
use crate::multiway::matlab_shape;
use crate::regressors::linalg::{a_v, at_v, frobenius, matmul, pinv, transpose};
use crate::svd::{svd_econ, svd_partial};
use crate::tensor::{
    centered, check_values, fold_mode, khatri_rao_rows, leading_left, mode_product, new_samples,
    others, shape_error, sizes_text, sum_of_squares, unfold_mode, Prepared,
};

#[derive(Clone, Debug, PartialEq)]
pub struct NplsOptions {
    pub num_components: usize,
    /// Which mode the samples are, from 1.
    pub sample_mode: usize,
    /// Subtract the mean sample and the mean responses first.
    pub center: bool,
    /// The other sizes of the array, for samples given as rows (first size
    /// fastest); empty when only arrays are given.
    pub feature_shape: Vec<usize>,
    /// The seed of the random start (four modes or more).
    pub seed: u32,
    pub max_iterations: usize,
    pub tolerance: f64,
    /// The largest working memory that a fit or a prediction may ask for.
    pub max_bytes: f64,
}

impl Default for NplsOptions {
    fn default() -> Self {
        Self {
            num_components: 2,
            sample_mode: 1,
            center: true,
            feature_shape: Vec::new(),
            seed: 2300,
            max_iterations: 200,
            tolerance: 1e-8,
            max_bytes: 512.0 * 1024.0 * 1024.0,
        }
    }
}

/// A fitted model. Matrices with one column per component, in the order found.
#[derive(Clone, Debug)]
pub struct NplsModel {
    pub options: NplsOptions,
    /// The sizes of the training array.
    pub sizes: Vec<usize>,
    /// Which of them the samples are, from 0.
    pub sample_mode: usize,
    /// The mean sample as a row, first of the other modes fastest.
    pub average: Vec<f64>,
    pub y_mean: Vec<f64>,
    /// One matrix of unit profiles per mode beside the samples.
    pub weights: Vec<Mat>,
    /// The weight of every value of a sample (Kronecker products).
    pub feature_weights: Mat,
    /// The least-squares core, one size per mode of the array (C order).
    pub core: Vec<f64>,
    pub training_scores: Mat,
    /// Unit covariances of the residual responses with the score.
    pub y_loadings: Mat,
    /// The regression of the responses on the scores: components x responses.
    pub score_coefficients: Mat,
    pub component_iterations: Vec<usize>,
    pub component_converged: Vec<bool>,
    pub rank_one_converged: Vec<bool>,
    /// After each component: what the responses and the array have left.
    pub y_residual_sum_squares: Vec<f64>,
    pub x_residual_sum_squares: Vec<f64>,
    pub converged: bool,
    pub termination_reason: &'static str,
}

/// What `diagnostics` gives.
#[derive(Clone, Debug)]
pub struct NplsDiagnostics {
    pub scores: Mat,
    pub predictions: Mat,
    pub reconstruction: Vec<f64>,
    pub reconstruction_shape: Vec<usize>,
    pub q_residuals: Vec<f64>,
    /// Reference less prediction, and its metrics, when references are given.
    pub residuals: Option<Mat>,
    pub metrics: Option<PredictionMetrics>,
}

/// `NPLS(...)`: what the options must be together.
pub fn check_npls_options(options: &NplsOptions) -> Result<()> {
    let shape = &options.feature_shape;
    if !shape.is_empty() && (shape.len() < 2 || options.sample_mode > shape.len() + 1) {
        return Err(shape_error(if shape.len() < 2 {
            "featureShape needs two or more sizes, one for each mode beside the samples; a mode of size 1 counts, so [100, 1] makes ordinary PLS of 100 variables.".to_string()
        } else {
            format!(
                "sampleMode is {}, but samples of featureShape {} make an array of {} modes.",
                options.sample_mode,
                sizes_text(shape),
                shape.len() + 1
            )
        }));
    }
    Ok(())
}

/// The sizes of an array whose samples, `n` rows, have the sizes `shape`.
fn sizes_with(shape: &[usize], sample_mode: usize, n: usize) -> Vec<usize> {
    let mut sizes = shape.to_vec();
    sizes.insert(sample_mode, n);
    sizes
}

/// Whether an array is a matrix as MATLAB counts, and `featureShape` says how
/// to read its rows.
fn rows_given(shape: &[usize], options: &NplsOptions) -> bool {
    !options.feature_shape.is_empty() && matlab_shape(shape, 0).len() == 2
}

/// The samples in rows, and the sizes of their array.
fn samples_of(data: &[f64], shape: &[usize], options: &NplsOptions) -> Result<(Mat, Vec<usize>)> {
    check_values(data, shape, false)?;
    let given = matlab_shape(shape, 0);
    let sample_mode = options.sample_mode - 1;
    if rows_given(shape, options) {
        let width: usize = options.feature_shape.iter().product();
        if given[1] != width {
            return Err(Error::new(
                "patworks:multiway:ShapeMismatch",
                format!(
                    "featureShape {} makes {width} values per sample, but the rows have {}.",
                    sizes_text(&options.feature_shape),
                    given[1]
                ),
            ));
        }
        let sizes = sizes_with(&options.feature_shape, sample_mode, given[0]);
        return Ok((Mat::new(given[0], width, data.to_vec())?, sizes));
    }
    if given.len() == 2 {
        return Err(shape_error(format!(
            "N-PLS needs an array of at least three modes, where sizes of 1 at the end do not count, or rows and a featureShape that says how to read them; this array is {}.",
            sizes_text(shape)
        )));
    }
    if sample_mode >= given.len() {
        return Err(shape_error(format!(
            "sampleMode is {}, but the array has {} dimensions ({}).",
            options.sample_mode,
            given.len(),
            sizes_text(shape)
        )));
    }
    let mut own = given.clone();
    own.remove(sample_mode);
    if !options.feature_shape.is_empty() && own != options.feature_shape {
        return Err(Error::new(
            "patworks:multiway:ShapeMismatch",
            format!(
                "featureShape is {}, but beside the samples this array is {}.",
                sizes_text(&options.feature_shape),
                sizes_text(&own)
            ),
        ));
    }
    Ok((unfold_mode(data, &given, sample_mode), given))
}

/// `memoryGuard`: PATworks' estimate of the dense work, against `max_bytes`.
fn memory_guard(
    options: &NplsOptions,
    sizes: &[usize],
    n: usize,
    q: usize,
    components: usize,
) -> Result<()> {
    let feature = |m: &usize| sizes[*m] as f64;
    let modes = others(options.sample_mode - 1, sizes.len());
    let p: f64 = modes.iter().map(feature).product();
    let profiles: f64 = modes.iter().map(feature).sum();
    let (n, q, a) = (n as f64, q as f64, components as f64);
    let elements = 6.0 * n * p
        + 4.0 * p * a
        + 4.0 * n * a
        + 4.0 * n * q
        + p * q
        + 4.0 * profiles * a
        + 4.0 * p
        + 4.0 * a.powi(sizes.len() as i32);
    let bytes = 8.0 * elements;
    if !(bytes <= options.max_bytes) {
        return Err(Error::new(
            "patworks:multiway:MemoryLimit",
            format!(
                "This needs about {:.0} MB of working memory, and maxBytes allows {:.0} MB. Use fewer components or a smaller array, or raise maxBytes.",
                (bytes / 1e6).ceil(),
                options.max_bytes / 1e6
            ),
        ));
    }
    Ok(())
}

fn check_responses(y: &Mat, n: usize) -> Result<()> {
    let refuse = |message| Err(Error::new("patworks:multiway:Responses", message));
    if y.data.is_empty() || !y.is_finite() {
        return refuse(
            "Every sample needs a finite value of every response, and there must be at least one response; leave samples without a reference value out.".to_string(),
        );
    }
    if y.rows != n {
        return refuse(format!(
            "The responses need one row per sample: the array has {n} samples, and there are {} rows of responses.",
            y.rows
        ));
    }
    Ok(())
}

/// `fit(NPLS(...), X, Y)` of an array in C order, or of rows of samples when
/// `feature_shape` says how to read them.
pub fn fit_npls(
    data: &[f64],
    shape: &[usize],
    y: &Mat,
    options: &NplsOptions,
) -> Result<NplsModel> {
    check_npls_options(options)?;
    let (raw, sizes) = samples_of(data, shape, options)?;
    let sample_mode = options.sample_mode - 1;
    let n = raw.rows;
    check_responses(y, n)?;
    memory_guard(options, &sizes, n, y.cols, options.num_components)?;
    let ready = Prepared::from_rows(raw, sizes, sample_mode, options.center)?;
    let y_mean = if options.center {
        y.column_means()
    } else {
        vec![0.0; y.cols]
    };
    let yc = centered(y, &y_mean);

    // Responses that are constant, up to the rounding of their mean, leave
    // nothing to regress: the model is the mean.
    let flat = !(frobenius(&yc) > 2.0 * n as f64 * f64::EPSILON * frobenius(y));
    let requested = if flat { 0 } else { options.num_components };
    let feature_modes = others(sample_mode, ready.sizes.len());
    let feature_sizes: Vec<usize> = feature_modes.iter().map(|&m| ready.sizes[m]).collect();
    let found = extract(&ready.matrix, &yc, &feature_sizes, requested, options)?;

    let components = found.columns.len();
    let feature_weights = Mat::from_columns(ready.matrix.cols, &found.columns);
    let weights: Vec<Mat> = (0..feature_sizes.len())
        .map(|m| Mat::from_columns(feature_sizes[m], &found.profiles[m]))
        .collect();
    let training_scores = matmul(&ready.matrix, &feature_weights);
    let mut score_coefficients = Mat::zeros(components, y.cols);
    if components > 0 {
        let columns: Vec<Vec<f64>> = (0..components).map(|c| training_scores.column(c)).collect();
        let qr = Qr::new(&columns);
        for r in 0..y.cols {
            for (c, b) in qr.solve(&yc.column(r)).into_iter().enumerate() {
                score_coefficients.data[c * y.cols + r] = b;
            }
        }
    }
    let (core, x_residual_sum_squares) = least_squares_core(&ready, &training_scores, &weights);
    let settled = found.converged.iter().chain(&found.one_converged);
    let converged = settled.copied().all(|c| c);
    Ok(NplsModel {
        options: options.clone(),
        sizes: ready.sizes,
        sample_mode,
        average: ready.average,
        y_mean,
        weights,
        feature_weights,
        core,
        training_scores,
        y_loadings: Mat::from_columns(y.cols, &found.y_loadings),
        score_coefficients,
        component_iterations: found.iterations,
        component_converged: found.converged,
        rank_one_converged: found.one_converged,
        y_residual_sum_squares: found.y_residuals,
        x_residual_sum_squares,
        converged,
        termination_reason: if flat {
            "no-response-variation"
        } else if converged {
            found.reason
        } else {
            "iteration-limit"
        },
    })
}

/// What `fitMultilinearPLS` finds, one entry per component.
struct Extracted {
    /// Per mode: the profile of every component.
    profiles: Vec<Vec<Vec<f64>>>,
    columns: Vec<Vec<f64>>,
    y_loadings: Vec<Vec<f64>>,
    iterations: Vec<usize>,
    converged: Vec<bool>,
    one_converged: Vec<bool>,
    y_residuals: Vec<f64>,
    reason: &'static str,
}

/// `t` less its part in the span of the orthonormal `basis`, twice.
fn beside(basis: &[Vec<f64>], t: &[f64]) -> Vec<f64> {
    let mut left = t.to_vec();
    for _ in 0..2 {
        let along: Vec<f64> = basis.iter().map(|b| dot(b, &left)).collect();
        for (b, a) in basis.iter().zip(&along) {
            left.iter_mut().zip(b).for_each(|(v, x)| *v -= a * x);
        }
    }
    left
}

/// The response with the largest sum of squares (the first of equals).
fn largest_column(y: &Mat) -> Vec<f64> {
    let size = |c: usize| (0..y.rows).map(|i| y.get(i, c).powi(2)).sum::<f64>();
    let mut best = (0, size(0));
    for c in 1..y.cols {
        let s = size(c);
        if s > best.1 {
            best = (c, s);
        }
    }
    y.column(best.0)
}

/// `fitMultilinearPLS`: up to `count` components of the centred `x` and `y`.
fn extract(
    x: &Mat,
    y: &Mat,
    shape: &[usize],
    count: usize,
    options: &NplsOptions,
) -> Result<Extracted> {
    let mut found = Extracted {
        profiles: vec![Vec::new(); shape.len()],
        columns: Vec::new(),
        y_loadings: Vec::new(),
        iterations: Vec::new(),
        converged: Vec::new(),
        one_converged: Vec::new(),
        y_residuals: Vec::new(),
        reason: "component-limit",
    };
    let mut basis: Vec<Vec<f64>> = Vec::new();
    let mut residual = y.clone();
    let initial = sum_of_squares(&y.data);
    let floor = x.rows.max(x.cols) as f64 * f64::EPSILON * frobenius(x);
    let mut stream = RandomState::new(options.seed);
    for component in 1..=count {
        let Some(next) = one_component(x, &residual, shape, floor, options, &mut stream)? else {
            found.reason = "no-predictive-covariance";
            break;
        };
        let length = norm(&next.score);
        let direction = beside(&basis, &next.score);
        let own = norm(&direction);
        if !(length > 0.0) || own <= f64::EPSILON.sqrt() * length {
            found.reason = "dependent-scores";
            break;
        }
        let mut loading = at_v(&residual, &next.score);
        let size = norm(&loading);
        if size > 0.0 {
            loading.iter_mut().for_each(|v| *v /= size);
        }
        for (kept, profile) in found.profiles.iter_mut().zip(next.profiles) {
            kept.push(profile);
        }
        found.columns.push(next.weight);
        found.y_loadings.push(loading);
        found.iterations.push(next.iterations);
        found.converged.push(next.converged);
        found.one_converged.push(next.one_converged);
        basis.push(direction.iter().map(|v| v / own).collect());

        residual = y.clone();
        for b in &basis {
            let along = at_v(y, b);
            for (i, &v) in b.iter().enumerate() {
                let row = residual.row_mut(i).iter_mut();
                row.zip(&along).for_each(|(r, a)| *r -= v * a);
            }
        }
        let left = sum_of_squares(&residual.data);
        found.y_residuals.push(left);
        if component < count && left <= f64::EPSILON * initial {
            found.reason = "response-residual-tolerance";
            break;
        }
    }
    Ok(found)
}

struct Component {
    profiles: Vec<Vec<f64>>,
    weight: Vec<f64>,
    score: Vec<f64>,
    iterations: usize,
    converged: bool,
    one_converged: bool,
}

/// One component of the residual responses; `None` when the array no longer
/// varies with them.
fn one_component(
    x: &Mat,
    residual: &Mat,
    shape: &[usize],
    floor: f64,
    options: &NplsOptions,
    stream: &mut RandomState,
) -> Result<Option<Component>> {
    let mut u = largest_column(residual);
    let mut before: Option<Component> = None;
    for iteration in 1..=options.max_iterations {
        let z = at_v(x, &u);
        if !(norm(&z) > floor * norm(&u)) {
            return Ok(None);
        }
        let (profiles, weight, one_converged) = rank_one(&z, shape, options, stream)?;
        let score = a_v(x, &weight);
        let unmoved = before.as_ref().is_some_and(|b| {
            let step: Vec<f64> = score.iter().zip(&b.score).map(|(t, s)| t - s).collect();
            norm(&step) <= options.tolerance * norm(&score)
        });
        let now = Component {
            profiles,
            weight,
            score,
            iterations: iteration,
            converged: residual.cols == 1 || unmoved,
            one_converged,
        };
        if now.converged {
            return Ok(Some(now));
        }
        let loading = at_v(residual, &now.score);
        let size = norm(&loading);
        if !(size > 0.0) {
            return Ok(None);
        }
        let unit: Vec<f64> = loading.iter().map(|v| v / size).collect();
        u = a_v(residual, &unit);
        before = Some(now);
    }
    Ok(before)
}

type RankOne = (Vec<Vec<f64>>, Vec<f64>, bool);

/// `rankOneWeights`: the unit profiles whose product follows `z` best, their
/// Kronecker product, and whether the search for them settled.
fn rank_one(
    z: &[f64],
    shape: &[usize],
    options: &NplsOptions,
    stream: &mut RandomState,
) -> Result<RankOne> {
    let last = shape.len() - 1;
    let (mut profiles, converged) = if last == 1 {
        let columns = z.chunks_exact(shape[0]).map(<[f64]>::to_vec);
        let matrix = Mat::from_columns(shape[0], &columns.collect::<Vec<_>>());
        let svd = svd_partial(&matrix, 1);
        (vec![svd.u.column(0), svd.v.column(0)], true)
    } else {
        let row = Mat::new(1, z.len(), z.to_vec())?;
        let (tensor, _) = fold_mode(&row, &sizes_with(shape, 0, 1), 0);
        let start: Vec<Vec<f64>> = (0..shape.len())
            .filter_map(|m| leading_left(&unfold_mode(&tensor, shape, m), 1))
            .map(|left| left.column(0))
            .collect();
        let first = alternate(z, start, shape, options);
        let mut random = Vec::with_capacity(shape.len());
        for &size in shape {
            let draw = stream.normal(0.0, 1.0, size)?;
            let length = norm(&draw);
            random.push(draw.iter().map(|v| v / length).collect());
        }
        let second = alternate(z, random, shape, options);
        let best = if second.1 > first.1 * (1.0 + options.tolerance) {
            second
        } else {
            first
        };
        (best.0, best.2)
    };
    // The signs: the largest entry of every profile but the last is positive,
    // and the last makes the covariance with the array positive.
    for profile in &mut profiles[..last] {
        let mut largest = 0;
        for (i, v) in profile.iter().enumerate() {
            if v.abs() > profile[largest].abs() {
                largest = i;
            }
        }
        if profile[largest] < 0.0 {
            profile.iter_mut().for_each(|v| *v = -*v);
        }
    }
    let one: Vec<Mat> = profiles
        .iter()
        .map(|p| Mat::from_columns(p.len(), std::slice::from_ref(p)))
        .collect();
    let modes: Vec<usize> = (0..=last).collect();
    let mut weight = khatri_rao_rows(&one, &modes).data;
    if dot(&weight, z) < 0.0 {
        weight.iter_mut().for_each(|v| *v = -*v);
        profiles[last].iter_mut().for_each(|v| *v = -*v);
    }
    Ok((profiles, weight, converged))
}

/// `rankOneALS`: alternating least squares for the largest covariance of `z`
/// with a product of unit profiles, that covariance, and whether it settled.
fn alternate(
    z: &[f64],
    mut w: Vec<Vec<f64>>,
    shape: &[usize],
    options: &NplsOptions,
) -> (Vec<Vec<f64>>, f64, bool) {
    let mut value = dot(&w[0], &contract_others(z, &w, 0, shape)).abs();
    for _ in 0..options.max_iterations {
        let before = value;
        for mode in 0..shape.len() {
            let v = contract_others(z, &w, mode, shape);
            value = norm(&v);
            if value > 0.0 {
                w[mode] = v.iter().map(|x| x / value).collect();
            }
        }
        if (value - before).abs() <= options.tolerance * value {
            return (w, value, value > 0.0);
        }
    }
    (w, value, false)
}

/// `z` (first mode fastest) times the profiles of every mode but `mode`.
fn contract_others(z: &[f64], w: &[Vec<f64>], mode: usize, shape: &[usize]) -> Vec<f64> {
    let mut now = z.to_vec();
    // From the last mode down to `mode`, then from the first up to it: the
    // contracted mode is always the slowest, or the fastest, of those left.
    for other in (mode + 1..shape.len()).rev() {
        let inner = now.len() / shape[other];
        let mut next = vec![0.0; inner];
        for (block, weight) in now.chunks_exact(inner).zip(&w[other]) {
            next.iter_mut()
                .zip(block)
                .for_each(|(n, v)| *n += weight * v);
        }
        now = next;
    }
    for profile in &w[..mode] {
        now = now
            .chunks_exact(profile.len())
            .map(|block| dot(block, profile))
            .collect();
    }
    now
}

/// `fitMultilinearCore`: the least-squares core of the fixed scores and
/// profiles, and what is left of the array after each component.
fn least_squares_core(ready: &Prepared, scores: &Mat, weights: &[Mat]) -> (Vec<f64>, Vec<f64>) {
    let components = scores.cols;
    if components == 0 {
        return (Vec::new(), Vec::new());
    }
    let modes = others(ready.sample_mode, ready.sizes.len());
    // The samples first, which shrinks the largest mode.
    let contracted = |samples: &Mat, profiles: &[Mat]| {
        let rows = matmul(samples, &ready.matrix);
        let mut now = fold_mode(&rows, &ready.sizes, ready.sample_mode);
        for (&mode, profile) in modes.iter().zip(profiles) {
            now = mode_product(&now.0, &now.1, profile, mode);
        }
        now.0
    };
    let inverses: Vec<Mat> = weights.iter().map(pinv).collect();
    let core = contracted(&pinv(scores), &inverses);
    let residuals = (1..=components).map(|a| {
        let bases: Vec<Mat> = weights.iter().map(|w| basis_rows(w, a)).collect();
        let explained = sum_of_squares(&contracted(&basis_rows(scores, a), &bases));
        (ready.energy - explained).max(0.0)
    });
    (core, residuals.collect())
}

/// `orthonormalBasis(matrix(:, 1:count))`, transposed.
fn basis_rows(matrix: &Mat, count: usize) -> Mat {
    let svd = svd_econ(&matrix.select_columns(0, count));
    let largest = svd.s.first().copied().unwrap_or(0.0);
    let limit = matrix.rows.max(count) as f64 * spacing(largest);
    let kept = svd.s.iter().filter(|s| **s > limit).count();
    transpose(&svd.u.select_columns(0, kept))
}

impl NplsModel {
    pub fn components(&self) -> usize {
        self.feature_weights.cols
    }

    /// `predictionMatrix`: new samples in rows.
    fn rows_of(&self, data: &[f64], shape: &[usize]) -> Result<Mat> {
        check_values(data, shape, false)?;
        let given = matlab_shape(shape, self.sizes.len());
        let as_rows = rows_given(shape, &self.options) && given[1] == self.average.len();
        let n = given[if as_rows { 0 } else { self.sample_mode }];
        memory_guard(
            &self.options,
            &self.sizes,
            n,
            self.y_mean.len(),
            self.components(),
        )?;
        if as_rows {
            Mat::new(n, given[1], data.to_vec())
        } else {
            new_samples(data, shape, &self.sizes, self.sample_mode)
        }
    }

    fn scores_of(&self, rows: &Mat) -> Result<Mat> {
        let scores = matmul(&centered(rows, &self.average), &self.feature_weights);
        finite(scores, "scores")
    }

    fn predictions_of(&self, scores: &Mat) -> Result<Mat> {
        let mut out = matmul(scores, &self.score_coefficients);
        for i in 0..out.rows {
            for (v, m) in out.row_mut(i).iter_mut().zip(&self.y_mean) {
                *v += m;
            }
        }
        finite(out, "predictions")
    }

    /// Scores of new samples, one row each.
    pub fn transform(&self, data: &[f64], shape: &[usize]) -> Result<Mat> {
        self.scores_of(&self.rows_of(data, shape)?)
    }

    /// Predicted responses of new samples: one row each, one column per response.
    pub fn predict(&self, data: &[f64], shape: &[usize]) -> Result<Mat> {
        self.predictions_of(&self.transform(data, shape)?)
    }

    /// The rows of samples that scores stand for, by the least-squares core.
    fn rebuilt(&self, scores: &Mat) -> Result<Mat> {
        let components = self.components();
        if scores.rows == 0 || scores.cols != components || !scores.is_finite() {
            return Err(Error::new(
                "patworks:multiway:ScoreShape",
                format!(
                    "Scores need one row per sample and {components} finite values in each; these are {}.",
                    sizes_text(&[scores.rows, scores.cols])
                ),
            ));
        }
        memory_guard(
            &self.options,
            &self.sizes,
            scores.rows,
            self.y_mean.len(),
            components,
        )?;
        let mut out = Mat::zeros(scores.rows, self.average.len());
        if components > 0 {
            let mut now = (self.core.clone(), vec![components; self.sizes.len()]);
            let modes = others(self.sample_mode, self.sizes.len());
            for (&mode, profile) in modes.iter().zip(&self.weights) {
                now = mode_product(&now.0, &now.1, profile, mode);
            }
            // The samples last, which keeps the arrays before them small.
            now = mode_product(&now.0, &now.1, scores, self.sample_mode);
            out = unfold_mode(&now.0, &now.1, self.sample_mode);
        }
        for i in 0..out.rows {
            for (v, m) in out.row_mut(i).iter_mut().zip(&self.average) {
                *v += m;
            }
        }
        Ok(out)
    }

    fn array_of(&self, rows: &Mat) -> (Vec<f64>, Vec<usize>) {
        fold_mode(rows, &self.sizes, self.sample_mode)
    }

    /// The array that scores stand for, and its shape.
    pub fn inverse_transform(&self, scores: &Mat) -> Result<(Vec<f64>, Vec<usize>)> {
        Ok(self.array_of(&self.rebuilt(scores)?))
    }

    /// The training array as the model has it.
    pub fn reconstruct(&self) -> Result<(Vec<f64>, Vec<usize>)> {
        self.inverse_transform(&self.training_scores)
    }

    /// The mean sample as an array (C order) with one sample.
    pub fn mean_array(&self) -> Vec<f64> {
        let row = Mat {
            rows: 1,
            cols: self.average.len(),
            data: self.average.clone(),
        };
        self.array_of(&row).0
    }

    /// The weight of every value of a sample in each score, as an array (C
    /// order) with the components in place of the samples.
    pub fn feature_weight_array(&self) -> Vec<f64> {
        self.array_of(&transpose(&self.feature_weights)).0
    }

    /// `diagnostics(X, Y)`: scores, predictions, the reconstruction and the
    /// sum of squared residuals of every sample; with references also their
    /// residuals (reference less prediction) and metrics.
    pub fn diagnostics(
        &self,
        data: &[f64],
        shape: &[usize],
        y: Option<&Mat>,
    ) -> Result<NplsDiagnostics> {
        let rows = self.rows_of(data, shape)?;
        let scores = self.scores_of(&rows)?;
        let rebuilt = self.rebuilt(&scores)?;
        let predictions = self.predictions_of(&scores)?;
        let q_residuals = (0..rows.rows)
            .map(|i| {
                let pairs = rows.row(i).iter().zip(rebuilt.row(i));
                pairs.map(|(a, b)| (a - b) * (a - b)).sum()
            })
            .collect();
        let (mut residuals, mut metrics) = (None, None);
        if let Some(y) = y {
            check_responses(y, rows.rows)?;
            if y.cols != self.y_mean.len() {
                return Err(Error::new(
                    "patworks:multiway:Responses",
                    format!(
                        "The model predicts {} responses, and the references have {}.",
                        self.y_mean.len(),
                        y.cols
                    ),
                ));
            }
            let mut left = y.clone();
            left.data
                .iter_mut()
                .zip(&predictions.data)
                .for_each(|(r, p)| *r -= p);
            residuals = Some(left);
            metrics = Some(prediction_metrics(y, &predictions)?);
        }
        let (reconstruction, reconstruction_shape) = self.array_of(&rebuilt);
        Ok(NplsDiagnostics {
            scores,
            predictions,
            reconstruction,
            reconstruction_shape,
            q_residuals,
            residuals,
            metrics,
        })
    }
}

fn finite(values: Mat, what: &str) -> Result<Mat> {
    if values.is_finite() {
        return Ok(values);
    }
    Err(Error::new(
        "patworks:multiway:TensorNumerics",
        format!("The {what} of these samples are too large for a number; check their units against the training data."),
    ))
}
