//! Robust PLS by RSIMPLS (Hubert and Vanden Branden 2003):
//! `patworks.regression.RobustPLS` with its kernel
//! `patworks.internal.robust.rsimpls`, and what
//! `patworks.diagnostics.sampleDiagnostics` reports of it.
//!
//! 1. ROBPCA of spectra and responses side by side, with `robust_components`
//!    components, gives their centre and covariance from the samples that
//!    agree with one another.
//! 2. SIMPLS (de Jong 1993) on these covariances: every direction has the
//!    largest covariance with the responses that is left when the loadings of
//!    the earlier ones are taken out, and scores of variance 1. When nothing
//!    is left, the model stays shorter.
//! 3. The responses are regressed on the scores robustly (Rousseeuw, Van
//!    Aelst, Van Driessen and Agullo 2004): FAST-MCD of both together gives a
//!    first regression, the samples within its 97.5 % limit the final one, by
//!    least squares. The covariance of their residuals is divided by their
//!    number less the coefficients and made right for what was cut off.
//! 4. A sample is an outlier when its orthogonal distance or the distance of
//!    its residual exceeds the limit at `confidence`. The score distance has a
//!    limit too, but does not decide: a sample far out on the line is no
//!    outlier.
//!
//! `alpha = 1` trims nothing and is SIMPLS with least squares, for one
//! response the same model as PLS.
//!
//! Where this differs from the MATLAB source in how it computes, not in what:
//! the covariance of the variables is never formed (it is `F F'` with a thin
//! F, and only its products are used), so that thousands of wavelengths take
//! memory for the spectra and no more. The random subsets of a seed are not
//! MATLAB's ([`crate::robust::mcd`]).
//!
//! And in one thing it does: where the samples that a step rests on all have
//! one reference value (three quarters blanks, say), the fit is refused.
//! PATworks returns a model that predicts that value for everything.

use super::mcd::{fast_mcd, mahalanobis, mahalanobis_within, mcd_consistency};
use super::robpca::{
    centered_rank, orthogonal_cutoff, robpca, rows_of, sign_of_largest, RobustPcaOptions, Route,
};
use super::span::{
    consistent_span, largest, minus, orthogonal_distance, orthogonal_span, projection_error, Span,
};
use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::{dot, norm, Mat};
use crate::missing::rcond_upper;
use crate::model_completions::check_calibration_rows;
use crate::mt19937::Mt19937;
use crate::pca::{decompose, Route as Svd};
use crate::regressors::check_features;
use crate::regressors::linalg::transpose;
use crate::regressors::linalg::{a_v, at_v, cholesky_upper, matmul, mul_bt, solve_r, solve_rt};
use crate::specfun::chi2_quantile;

/// The level of the reweighting, whatever limits the caller draws.
const REWEIGHTING: f64 = 0.975;

#[derive(Clone, Debug, PartialEq)]
pub struct RobustPlsOptions {
    pub num_components: usize,
    /// Components of spectra and responses together from which the
    /// covariances come; `None` for `max(A, min(rank, max(A + q, 10), n / 2))`.
    pub robust_components: Option<usize>,
    /// Share of the samples the estimate rests on, 0.5 to 1.
    pub alpha: f64,
    /// Chi-square level of the distance limits, above 0.5 and below 1.
    pub confidence: f64,
    /// Random directions, and random starts of FAST-MCD.
    pub num_trials: usize,
    pub seed: u32,
}

impl Default for RobustPlsOptions {
    fn default() -> Self {
        RobustPlsOptions {
            num_components: 2,
            robust_components: None,
            alpha: 0.75,
            confidence: 0.975,
            num_trials: 250,
            seed: 0,
        }
    }
}

impl RobustPlsOptions {
    /// Those of the ROBPCA of spectra and responses together.
    fn joint(&self, num_components: usize) -> RobustPcaOptions {
        RobustPcaOptions {
            num_components,
            alpha: self.alpha,
            confidence: self.confidence,
            num_trials: self.num_trials,
            seed: self.seed,
            use_mcd: true,
        }
    }

    pub fn validate(&self) -> Result<()> {
        if self.robust_components == Some(0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "robustComponents must be 1 or more, or left out.",
            ));
        }
        self.joint(self.num_components).validate()
    }
}

/// Why no more components were fitted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Termination {
    RequestedComponents,
    /// The components before it explain all covariance with the responses.
    PredictiveCovarianceExhausted,
}

impl Termination {
    pub fn name(self) -> &'static str {
        match self {
            Termination::RequestedComponents => "requested-components",
            Termination::PredictiveCovarianceExhausted => "predictive-covariance-exhausted",
        }
    }
}

/// A fitted robust PLS of n samples, p variables and q responses, with A
/// components.
#[derive(Clone, Debug)]
pub struct RobustPls {
    pub options: RobustPlsOptions,
    pub termination: Termination,
    /// Components of the joint ROBPCA (all directions with `alpha = 1`).
    pub robust_components: usize,
    /// Numerical rank of the centred spectra, and with the responses.
    pub rank: usize,
    pub joint_rank: usize,
    /// How the covariances were found; `None` for the classical ones.
    pub route: Option<Route>,
    /// Samples the joint search keeps, and those the regression's keeps.
    pub joint_subset_size: usize,
    pub subset_size: usize,
    /// Robust centre of the spectra.
    pub x_mean: Vec<f64>,
    /// The fitted responses there.
    pub y_mean: Vec<f64>,
    /// p x q.
    pub coefficients: Mat,
    pub intercept: Vec<f64>,
    /// p x A: scores are `(x - x_mean) rotations`.
    pub rotations: Mat,
    /// p x A.
    pub loadings: Mat,
    /// n x A, of the calibration rows.
    pub scores: Mat,
    pub score_center: Vec<f64>,
    pub score_covariance: Mat,
    /// q x q.
    pub residual_covariance: Mat,
    /// Largest response or fitted response of the calibration.
    pub response_scale: f64,
    /// The samples of the final regression.
    pub weights: Vec<bool>,
    pub score_distance: Vec<f64>,
    pub orthogonal_distance: Vec<f64>,
    pub response_distance: Vec<f64>,
    pub score_cutoff: f64,
    pub orthogonal_cutoff: f64,
    pub response_cutoff: f64,
    /// Which calibration rows lie within the limits of the orthogonal and the
    /// response distance.
    pub inliers: Vec<bool>,
    /// The span of the rows that define the covariances, when it has exactly
    /// A dimensions: orthogonal distances are then distances to it.
    pub span: Option<Span>,
    /// How far the model is off that span (0 without one).
    pub rounding_level: f64,
}

/// What [`RobustPls::diagnostics`] gives of rows.
#[derive(Clone, Debug)]
pub struct RobustPlsDiagnostics {
    pub scores: Mat,
    pub predictions: Mat,
    pub reconstruction: Mat,
    /// The spectra less their reconstruction.
    pub residuals: Mat,
    pub score_distance: Vec<f64>,
    pub orthogonal_distance: Vec<f64>,
    /// Within the limits of the score and the orthogonal distance.
    pub predictor_inliers: Vec<bool>,
    /// With references only.
    pub response: Option<ResponseDiagnostics>,
}

#[derive(Clone, Debug)]
pub struct ResponseDiagnostics {
    /// Reference less prediction, m x q.
    pub residuals: Mat,
    pub distance: Vec<f64>,
    /// Within the limits of the orthogonal and the response distance.
    pub inliers: Vec<bool>,
}

fn failed(id: &'static str, message: String) -> Error {
    Error::new(id, message)
}

/// `subsetSize`: the samples FAST-MCD keeps of n in `dims` dimensions, from
/// `(n + dims + 1) / 2` at alpha 0.5 to all at 1.
pub fn subset_size(n: usize, dims: usize, alpha: f64) -> usize {
    let half = ((n + dims + 1) / 2) as f64;
    let n = n as f64;
    (2.0 * half - n + 2.0 * (n - half) * alpha)
        .floor()
        .clamp(1.0, n) as usize
}

/// The rounding of a residual, by row: `10^4 eps` of the largest value it came
/// from (`responseTolerance`).
fn response_tolerance(y: &Mat, prediction: &Mat, scale: f64) -> Vec<f64> {
    (0..y.rows)
        .map(|i| {
            let row = largest(y.row(i)).max(largest(prediction.row(i)));
            1e4 * f64::EPSILON * scale.max(row)
        })
        .collect()
}

fn less(a: &Mat, b: &Mat) -> Mat {
    let mut out = a.clone();
    out.data.iter_mut().zip(&b.data).for_each(|(v, w)| *v -= w);
    out
}

/// Whether response `k` has one value in `rows`, up to the rounding of a
/// residual: what a constant predicts exactly.
fn one_value(y: &Mat, rows: &[usize], k: usize) -> bool {
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    for &i in rows {
        low = low.min(y.get(i, k));
        high = high.max(y.get(i, k));
    }
    high - low <= 1e4 * f64::EPSILON * high.abs().max(low.abs())
}

/// The refusal of a fit that rests on `rows`, all with one value of response
/// `k`. (PATworks goes on: the covariance is then rounding, but so is the size
/// it is measured by, and the model predicts that value for every sample, or
/// what the rounding makes of it.)
fn nothing_to_learn(y: &Mat, rows: &[usize], k: usize) -> Error {
    let value = told(y.get(rows[0], k));
    let which = if y.cols > 1 {
        format!(" of response {}", k + 1)
    } else {
        String::new()
    };
    failed(
        "patworks:robust:NoPredictiveCovariance",
        format!(
            "The {} of {} samples that agree with one another, on which robust PLS rests, all have the reference value {value}{which}: it would predict {value} for every sample. Give a larger alpha, so that more of the others count (at 1 all do), or take a model that leaves no sample out.",
            rows.len(),
            y.rows
        ),
    )
}

/// A reference value as a refusal names it: twelve digits, so that 0.1 + 0.2
/// is 0.3, and with an exponent where it would be a row of zeros.
fn told(value: f64) -> String {
    let short: f64 = format!("{value:.11e}").parse().unwrap_or(value);
    if short == 0.0 || (1e-6..1e15).contains(&short.abs()) {
        format!("{short}")
    } else {
        format!("{short:e}")
    }
}

/// The 2-norm.
fn norm2(m: &Mat) -> f64 {
    decompose(m, 1, Svd::Auto).s.first().copied().unwrap_or(0.0)
}

fn symmetric(mut m: Mat) -> Mat {
    let p = m.rows;
    for i in 0..p {
        for j in 0..i {
            let middle = (m.get(i, j) + m.get(j, i)) / 2.0;
            m.data[i * p + j] = middle;
            m.data[j * p + i] = middle;
        }
    }
    m
}

/// `offset + scores slopes`.
fn on_scores(scores: &Mat, slopes: &Mat, offset: &[f64]) -> Mat {
    let mut out = matmul(scores, slopes);
    for i in 0..out.rows {
        out.row_mut(i)
            .iter_mut()
            .zip(offset)
            .for_each(|(v, o)| *v += o);
    }
    out
}

/// Centre and covariance of spectra and responses together. The covariance is
/// `F F'` with `F = [x; y]`.
struct Joint {
    center: Vec<f64>,
    /// p x m and q x m.
    x: Mat,
    y: Mat,
    /// Its norm.
    norm: f64,
    components: usize,
    route: Option<Route>,
    subset_size: usize,
    /// The rows it comes from.
    rows: Vec<usize>,
}

impl Joint {
    fn of(
        joint: &Mat,
        p: usize,
        rank: usize,
        options: &RobustPlsOptions,
        stream: &mut Mt19937,
    ) -> Result<Joint> {
        let n = joint.rows;
        let (a, q) = (options.num_components, joint.cols - p);
        // `factor` by rows: one for every variable, then for every response.
        let split = |factor: Mat| {
            let part = |from: usize, to: usize| Mat {
                rows: to - from,
                cols: factor.cols,
                data: factor.data[from * factor.cols..to * factor.cols].to_vec(),
            };
            (part(0, p), part(p, p + q), norm2(&factor).powi(2))
        };
        if options.alpha >= 1.0 {
            let center = joint.column_means();
            let mut factor = transpose(&minus(joint, &center));
            let root = ((n - 1) as f64).sqrt();
            factor.data.iter_mut().for_each(|v| *v /= root);
            let (x, y, norm) = split(factor);
            let rows = (0..n).collect();
            return Ok(Joint {
                center,
                x,
                y,
                norm,
                components: rank,
                route: None,
                subset_size: n,
                rows,
            });
        }
        let given = options.robust_components;
        let k = given.unwrap_or_else(|| a.max(rank.min((a + q).max(10)).min(n / 2)));
        let too_many = |message: String| Err(failed("patworks:robust:TooManyComponents", message));
        if k < a {
            return too_many(format!(
                "robustComponents {k} is less than numComponents {a}. Give {a} or more, or leave it out."
            ));
        }
        let name = if given.is_some() {
            "robustComponents"
        } else {
            "numComponents"
        };
        if k > rank {
            return too_many(format!(
                "{name} {k} is more than the {rank} directions in which spectra and response of these {n} samples vary. Use {rank} or fewer."
            ));
        }
        if k > n / 2 {
            return too_many(format!(
                "With alpha below 1 there can be half as many components as samples: {name} {k} for {n} samples. Use {} or fewer.",
                n / 2
            ));
        }
        let model = robpca(joint, &options.joint(k), stream).map_err(|error| match error.id {
            "patworks:robust:DegenerateSubset" => failed(
                error.id,
                format!(
                    "The samples that agree with one another do not vary in {k} directions of spectra and response together. Give a robustComponents below {k} (at least numComponents, {a}), or a larger alpha."
                ),
            ),
            _ => error,
        })?;
        let mut factor = model.loadings;
        for row in factor.data.chunks_exact_mut(k) {
            row.iter_mut()
                .zip(&model.explained_variance)
                .for_each(|(v, l)| *v *= l.sqrt());
        }
        let (x, y, norm) = split(factor);
        Ok(Joint {
            center: model.mean,
            x,
            y,
            norm,
            components: k,
            route: Some(model.route),
            subset_size: model.subset_size,
            rows: rows_of(&model.subspace_rows),
        })
    }

    /// `Sxx w`.
    fn along(&self, w: &[f64]) -> Vec<f64> {
        a_v(&self.x, &at_v(&self.x, w))
    }

    /// SIMPLS: the rotations, by column, and why they are no more.
    fn directions(&self, a: usize, rounding: f64) -> Result<(Vec<Vec<f64>>, Termination)> {
        let nothing = || {
            failed(
                "patworks:robust:NoPredictiveCovariance",
                "The samples that agree with one another show no covariance between spectra and response, so there is nothing to predict from. Look at the reference values; with alpha 1 every sample counts.".into(),
            )
        };
        let mut left = mul_bt(&self.x, &self.y);
        let (sxx, syy) = (norm2(&self.x).powi(2), norm2(&self.y).powi(2));
        let initial = norm2(&left);
        if !(initial > rounding * (sxx * syy).sqrt()) {
            return Err(nothing());
        }
        let mut rotations: Vec<Vec<f64>> = Vec::with_capacity(a);
        let mut basis: Vec<Vec<f64>> = Vec::with_capacity(a);
        let mut reason = Termination::RequestedComponents;
        while rotations.len() < a {
            let leading = decompose(&transpose(&left), 1, Svd::Auto);
            if !rotations.is_empty() && leading.s[0] <= rounding * initial {
                reason = Termination::PredictiveCovarianceExhausted;
                break;
            }
            let mut w = leading.v.column(0);
            let image = at_v(&self.x, &w);
            let variance = dot(&image, &image);
            if !(variance > rounding * sxx) {
                reason = Termination::PredictiveCovarianceExhausted;
                break;
            }
            let scale = sign_of_largest(w.iter().copied()) / variance.sqrt();
            w.iter_mut().for_each(|v| *v *= scale);
            let mut d = self.along(&w);
            for _ in 0..2 {
                let before: Vec<f64> = basis.iter().map(|b| dot(b, &d)).collect();
                for (b, along) in basis.iter().zip(&before) {
                    d.iter_mut().zip(b).for_each(|(v, b)| *v -= along * b);
                }
            }
            let length = norm(&d);
            d.iter_mut().for_each(|v| *v /= length);
            let taken = at_v(&left, &d);
            for (row, d) in left.data.chunks_exact_mut(taken.len()).zip(&d) {
                row.iter_mut().zip(&taken).for_each(|(v, t)| *v -= d * t);
            }
            rotations.push(w);
            basis.push(d);
        }
        if rotations.is_empty() {
            return Err(nothing());
        }
        Ok((rotations, reason))
    }
}

/// The first regression of the responses on the scores: which samples lie
/// within its limit, with the robust centre and covariance of the scores.
fn robust_regression(
    scores: &Mat,
    y: &Mat,
    h: usize,
    num_trials: usize,
    stream: &mut Mt19937,
) -> Result<(Vec<bool>, Vec<f64>, Mat)> {
    let (n, a, q) = (scores.rows, scores.cols, y.cols);
    let mcd = fast_mcd(&beside(scores, y), h, num_trials, stream)?;
    let c = &mcd.covariance;
    let block = |rows: std::ops::Range<usize>, cols: std::ops::Range<usize>| Mat {
        rows: rows.len(),
        cols: cols.len(),
        data: rows.flat_map(|i| c.row(i)[cols.clone()].to_vec()).collect(),
    };
    let ctt = block(0..a, 0..a);
    let cty = block(0..a, a..a + q);
    let factor = cholesky_upper(&ctt)
        .filter(|r| rcond_upper(&r.data, a).powi(2) > n.max(a) as f64 * f64::EPSILON)
        .ok_or_else(|| {
            failed(
                "patworks:robust:DegenerateSubset",
                format!("The samples that agree with one another do not vary in all {a} components. Use fewer components, or a larger alpha."),
            )
        })?;
    let solved: Vec<Vec<f64>> = (0..q)
        .map(|k| solve_r(&factor, &solve_rt(&factor, &cty.column(k))))
        .collect();
    let slopes = Mat::from_columns(a, &solved);
    let (score_center, y_center) = mcd.center.split_at(a);
    let offset: Vec<f64> = (0..q)
        .map(|k| y_center[k] - dot(score_center, &solved[k]))
        .collect();
    let scatter = less(
        &block(a..a + q, a..a + q),
        &matmul(&transpose(&cty), &slopes),
    );
    let prediction = on_scores(scores, &slopes, &offset);
    let scale = largest(&y.data).max(largest(&prediction.data));
    let distances = mahalanobis_within(
        &less(y, &prediction),
        &symmetric(scatter),
        &response_tolerance(y, &prediction, scale),
    );
    let limit = chi2_quantile(REWEIGHTING, q as f64);
    let keep = distances.iter().map(|d| d * d <= limit).collect();
    Ok((keep, score_center.to_vec(), ctt))
}

/// `[a b]`.
fn beside(a: &Mat, b: &Mat) -> Mat {
    let rows = (0..a.rows).flat_map(|i| a.row(i).iter().chain(b.row(i)));
    Mat {
        rows: a.rows,
        cols: a.cols + b.cols,
        data: rows.copied().collect(),
    }
}

fn covariance(x: &Mat) -> Mat {
    let centered = minus(x, &x.column_means());
    let mut out = matmul(&transpose(&centered), &centered);
    out.data.iter_mut().for_each(|v| *v /= (x.rows - 1) as f64);
    out
}

impl RobustPls {
    /// `y`: n x q.
    pub fn fit(x: &Mat, y: &Mat, options: &RobustPlsOptions) -> Result<RobustPls> {
        options.validate()?;
        check_features(x, x.cols)?;
        if y.cols == 0 {
            return Err(failed(
                "patworks:regression:MissingResponses",
                "Robust PLS needs a reference value for every calibration sample.".into(),
            ));
        }
        check_responses(y, x.rows, y.cols)?;
        rsimpls(x, y, options, &mut Mt19937::matlab(options.seed))
    }

    pub fn num_components(&self) -> usize {
        self.rotations.cols
    }

    pub fn num_responses(&self) -> usize {
        self.y_mean.len()
    }

    /// The scores `(x - x_mean) R`, m x A.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        check_features(x, self.x_mean.len())?;
        Ok(matmul(&minus(x, &self.x_mean), &self.rotations))
    }

    /// `(x - x_mean) B + y_mean`, m x q.
    pub fn predict(&self, x: &Mat) -> Result<Mat> {
        check_features(x, self.x_mean.len())?;
        Ok(on_scores(
            &minus(x, &self.x_mean),
            &self.coefficients,
            &self.y_mean,
        ))
    }

    /// Spectra from scores; with fewer columns than components, from the
    /// first components.
    pub fn inverse_transform(&self, scores: &Mat) -> Result<Mat> {
        if scores.cols > self.num_components() {
            return Err(failed(
                "patworks:regression:ScoreSize",
                format!(
                    "The scores have {} columns, and the model has {} components.",
                    scores.cols,
                    self.num_components()
                ),
            ));
        }
        let loadings = self.loadings.select_columns(0, scores.cols);
        let mut out = mul_bt(scores, &loadings);
        for i in 0..out.rows {
            out.row_mut(i)
                .iter_mut()
                .zip(&self.x_mean)
                .for_each(|(v, m)| *v += m);
        }
        Ok(out)
    }

    /// (score distances, orthogonal distances, their rounding levels).
    fn distances(&self, x: &Mat, scores: &Mat) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
        let sd = mahalanobis(&minus(scores, &self.score_center), &self.score_covariance);
        let (od, levels) = orthogonal_distance(
            x,
            &self.x_mean,
            &self.rotations,
            &self.loadings,
            self.span.as_ref(),
            None,
        );
        (sd, od, levels)
    }

    /// Distances of rows and whether each is within the limits; with `y` those
    /// of the responses too. On the calibration rows this is what the fit
    /// found.
    pub fn diagnostics(&self, x: &Mat, y: Option<&Mat>) -> Result<RobustPlsDiagnostics> {
        let scores = self.transform(x)?;
        let predictions = self.predict(x)?;
        let reconstruction = self.inverse_transform(&scores)?;
        let residuals = less(&minus(x, &self.x_mean), &mul_bt(&scores, &self.loadings));
        let (score_distance, orthogonal_distance, levels) = self.distances(x, &scores);
        let near: Vec<bool> = orthogonal_distance
            .iter()
            .zip(&levels)
            .map(|(od, level)| *od <= self.orthogonal_cutoff || od <= level)
            .collect();
        let both = |other: &[f64], limit: f64| -> Vec<bool> {
            near.iter()
                .zip(other)
                .map(|(near, d)| *near && *d <= limit)
                .collect()
        };
        let predictor_inliers = both(&score_distance, self.score_cutoff);
        let response = match y {
            None => None,
            Some(y) => {
                check_responses(y, x.rows, self.num_responses())?;
                let residuals = less(y, &predictions);
                let tolerance = response_tolerance(y, &predictions, self.response_scale);
                let distance =
                    mahalanobis_within(&residuals, &self.residual_covariance, &tolerance);
                Some(ResponseDiagnostics {
                    inliers: both(&distance, self.response_cutoff),
                    residuals,
                    distance,
                })
            }
        };
        Ok(RobustPlsDiagnostics {
            scores,
            predictions,
            reconstruction,
            residuals,
            score_distance,
            orthogonal_distance,
            predictor_inliers,
            response,
        })
    }
}

fn check_responses(y: &Mat, rows: usize, q: usize) -> Result<()> {
    if y.rows != rows || y.cols != q {
        return Err(failed(
            "patworks:regression:ResponseSize",
            format!(
                "Expected {rows} x {q} responses, received {} x {}.",
                y.rows, y.cols
            ),
        ));
    }
    if !y.is_finite() {
        return Err(failed(
            "MATLAB:validators:mustBeFinite",
            "Every reference value must be a finite number.".into(),
        ));
    }
    Ok(())
}

/// RSIMPLS of the rows of `x` and `y` with draws from `stream`. The options
/// are taken as valid.
fn rsimpls(
    x: &Mat,
    y: &Mat,
    options: &RobustPlsOptions,
    stream: &mut Mt19937,
) -> Result<RobustPls> {
    let (n, p, q) = (x.rows, x.cols, y.cols);
    if n < 4 {
        return Err(failed(
            "patworks:robust:TooFewSamples",
            format!("Robust PLS needs at least four calibration samples; got {n}."),
        ));
    }
    let rank = centered_rank(x);
    if rank == 0 {
        return Err(failed(
            "patworks:robust:ZeroRank",
            format!("The spectra of the {n} calibration samples are all the same: there is nothing to predict from."),
        ));
    }
    if options.num_components > rank {
        return Err(failed(
            "patworks:robust:TooManyComponents",
            format!(
                "numComponents {} is more than the {rank} directions in which the spectra of these {n} samples vary. Use {rank} or fewer.",
                options.num_components
            ),
        ));
    }
    let all: Vec<usize> = (0..n).collect();
    let varies: Vec<bool> = (0..q).map(|k| !one_value(y, &all, k)).collect();
    if !varies.contains(&true) {
        return Err(failed(
            "patworks:robust:NoPredictiveCovariance",
            format!("The reference values of the {n} calibration samples are all the same: there is nothing to predict."),
        ));
    }
    let trimmed = options.alpha < 1.0;

    // 1. Centre and covariance of spectra and responses together.
    let both = beside(x, y);
    let joint_rank = centered_rank(&both);
    let joint = Joint::of(&both, p, joint_rank, options, stream)?;
    if (0..q).all(|k| one_value(y, &joint.rows, k)) {
        return Err(nothing_to_learn(y, &joint.rows, 0));
    }
    let mut x_mean = joint.center[..p].to_vec();

    // 2. SIMPLS.
    let rounding = 10.0 * n.max(p).max(q) as f64 * f64::EPSILON;
    let (directions, termination) = joint.directions(options.num_components, rounding)?;
    let fitted = directions.len();
    let rotations = Mat::from_columns(p, &directions);
    let images: Vec<Vec<f64>> = directions.iter().map(|w| joint.along(w)).collect();
    let loadings = Mat::from_columns(p, &images);

    // When the spectra behind the covariances span no more than the model,
    // the centre goes onto their span: a change at rounding level.
    let sizes: Vec<f64> = joint.rows.iter().map(|&i| largest(x.row(i))).collect();
    let span = orthogonal_span(&x.select_rows(&joint.rows), fitted, &sizes).0;
    let whole = largest(&both.data).max(largest(&joint.center));
    let span = consistent_span(span, &loadings, &x_mean, whole, Some(joint.norm));
    let mut rounding_level = 0.0;
    if let Some(span) = &span {
        x_mean = span.nearest(&x_mean);
        rounding_level = projection_error(&span.basis, &rotations, &loadings);
    }

    // 3. The regression on the scores.
    let scores = matmul(&minus(x, &x_mean), &rotations);
    let h = subset_size(n, fitted + q, options.alpha);
    let (weights, score_center, score_covariance) = if trimmed {
        robust_regression(&scores, y, h, options.num_trials, stream)?
    } else {
        (vec![true; n], scores.column_means(), covariance(&scores))
    };
    let kept = rows_of(&weights);
    if kept.len() < fitted + 2 {
        return Err(failed(
            "patworks:robust:TooFewInliers",
            format!(
                "Only {} samples agree with the robust regression, too few for {fitted} components. Use fewer components, or a larger alpha.",
                kept.len()
            ),
        ));
    }
    if let Some(k) = (0..q).find(|&k| varies[k] && one_value(y, &kept, k)) {
        return Err(nothing_to_learn(y, &kept, k));
    }
    let of_kept = scores.select_rows(&kept);
    let mut design = vec![vec![1.0; kept.len()]];
    design.extend((0..fitted).map(|a| of_kept.column(a)));
    let qr = Qr::new(&design);
    if rcond_upper(&qr.r_by_rows(), fitted + 1) <= kept.len().max(fitted + 1) as f64 * f64::EPSILON
    {
        return Err(failed(
            "patworks:robust:DegenerateSubset",
            format!("The {} samples that agree with the robust regression do not vary in all {fitted} components. Use fewer components, or a larger alpha.", kept.len()),
        ));
    }
    let y_kept = y.select_rows(&kept);
    let solved: Vec<Vec<f64>> = (0..q).map(|k| qr.solve(&y_kept.column(k))).collect();
    let y_mean: Vec<f64> = solved.iter().map(|b| b[0]).collect();
    let only_slopes: Vec<Vec<f64>> = solved.iter().map(|b| b[1..].to_vec()).collect();
    let slopes = Mat::from_columns(fitted, &only_slopes);
    let rest = less(&y_kept, &on_scores(&of_kept, &slopes, &y_mean));
    let mut residual_covariance = matmul(&transpose(&rest), &rest);
    let consistent = if trimmed {
        mcd_consistency(REWEIGHTING, q)
    } else {
        1.0
    };
    residual_covariance
        .data
        .iter_mut()
        .for_each(|v| *v = *v / (kept.len() - fitted - 1) as f64 * consistent);
    let residual_covariance = symmetric(residual_covariance);

    // 4. The model in the units of the data, and its calibration rows.
    let coefficients = matmul(&rotations, &slopes);
    let intercept = (0..q)
        .map(|k| y_mean[k] - dot(&x_mean, &coefficients.column(k)))
        .collect();
    let prediction = on_scores(&scores, &slopes, &y_mean);
    let response_scale = largest(&y.data).max(largest(&prediction.data));
    let response_distance = mahalanobis_within(
        &less(y, &prediction),
        &residual_covariance,
        &response_tolerance(y, &prediction, response_scale),
    );
    let mut model = RobustPls {
        options: options.clone(),
        termination,
        robust_components: joint.components,
        rank,
        joint_rank,
        route: joint.route,
        joint_subset_size: joint.subset_size,
        subset_size: h,
        x_mean,
        y_mean,
        coefficients,
        intercept,
        rotations,
        loadings,
        scores,
        score_center,
        score_covariance,
        residual_covariance,
        response_scale,
        weights,
        score_distance: Vec::new(),
        orthogonal_distance: Vec::new(),
        response_distance,
        score_cutoff: chi2_quantile(options.confidence, fitted as f64).sqrt(),
        orthogonal_cutoff: 0.0,
        response_cutoff: chi2_quantile(options.confidence, q as f64).sqrt(),
        inliers: Vec::new(),
        span,
        rounding_level,
    };
    let (sd, od, levels) = model.distances(x, &model.scores);
    let counted = at_least(&od, &levels);
    model.orthogonal_cutoff = orthogonal_cutoff(&counted, h, options.confidence);
    model.inliers = counted
        .iter()
        .zip(&model.response_distance)
        .map(|(od, rd)| *od <= model.orthogonal_cutoff && *rd <= model.response_cutoff)
        .collect();
    model.score_distance = sd;
    model.orthogonal_distance = od;
    Ok(model)
}

/// Orthogonal distances, 0 where they are at their rounding level.
fn at_least(od: &[f64], levels: &[f64]) -> Vec<f64> {
    od.iter()
        .zip(levels)
        .map(|(od, level)| if od <= level { 0.0 } else { *od })
        .collect()
}

/// Where a sample lies on the outlier maps of Hubert and Vanden Branden (2003,
/// section 5): `robustArchetypes`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Archetype {
    Inlier,
    /// Far out along the model, and predicted well.
    GoodLeverage,
    /// Off the model's plane.
    SpectralResidual,
    /// A wrong reference value beside ordinary spectra.
    VerticalOutlier,
    /// Far out along the model, and predicted badly.
    BadLeverage,
}

impl Archetype {
    pub const ALL: [Archetype; 5] = [
        Archetype::Inlier,
        Archetype::GoodLeverage,
        Archetype::SpectralResidual,
        Archetype::VerticalOutlier,
        Archetype::BadLeverage,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Archetype::Inlier => "inlier",
            Archetype::GoodLeverage => "good-leverage",
            Archetype::SpectralResidual => "spectral-residual",
            Archetype::VerticalOutlier => "vertical-outlier",
            Archetype::BadLeverage => "bad-leverage",
        }
    }
}

/// The place of a sample by its score distance, orthogonal distance and
/// standardised residual (NaN without a reference) against `limits` of the
/// three.
pub fn archetype(sd: f64, od: f64, standardized: f64, limits: [f64; 3]) -> Archetype {
    let (far, off) = (sd > limits[0], od > limits[1]);
    if standardized.abs() > limits[2] {
        if far {
            Archetype::BadLeverage
        } else {
            Archetype::VerticalOutlier
        }
    } else if off {
        Archetype::SpectralResidual
    } else if far {
        Archetype::GoodLeverage
    } else {
        Archetype::Inlier
    }
}

/// One row of [`RobustPls::sample_diagnostics`].
#[derive(Clone, Debug, PartialEq)]
pub struct SampleRow {
    pub reference: f64,
    pub predicted: f64,
    pub residual: f64,
    /// The squared score distance, over its limit too.
    pub t2: f64,
    pub reduced_t2: f64,
    /// The squared orthogonal distance, over its limit too.
    pub q: f64,
    pub reduced_q: f64,
    pub score_distance: f64,
    /// 0 at its rounding level.
    pub orthogonal_distance: f64,
    /// The residual in robust residual standard deviations; NaN without a
    /// reference and for an exact fit.
    pub standardized_residual: f64,
    pub archetype: Archetype,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SampleTable {
    /// `sqrt(chi2(confidence, A))`.
    pub score_cutoff: f64,
    pub orthogonal_cutoff: f64,
    /// `sqrt(chi2(confidence, 1))`.
    pub standardized_residual_cutoff: f64,
    /// The squares of the first two, at least the smallest normal double.
    pub t2_limit: f64,
    pub q_critical: f64,
    /// The calibration rows, then the others.
    pub rows: Vec<SampleRow>,
}

impl RobustPls {
    /// `sampleDiagnostics` of the model (`robustStatistics`): every sample by
    /// its robust distances and the residual of one response (0-based), with
    /// limits at `confidence`. `x`, `y` must be the calibration rows in their
    /// order; they alone set the limit of the orthogonal distances. The
    /// others may lack references (NaN).
    pub fn sample_diagnostics(
        &self,
        x: &Mat,
        y: &Mat,
        others: &Mat,
        y_others: &Mat,
        response: usize,
        confidence: f64,
    ) -> Result<SampleTable> {
        if !(confidence > 0.0 && confidence < 1.0) {
            return Err(failed(
                "MATLAB:validators:mustBeInRange",
                format!("confidence must be above 0 and below 1; got {confidence}."),
            ));
        }
        let q = self.num_responses();
        if response >= q {
            return Err(failed(
                "patworks:diagnostics:InvalidTarget",
                format!(
                    "Response ({}) exceeds the {q} response column(s).",
                    response + 1
                ),
            ));
        }
        let message = "Supply every original calibration sample of the RobustPLS model, in its original order.";
        let n = self.scores.rows;
        if x.rows != n || y.rows != n || others.rows != y_others.rows {
            return Err(failed(
                "patworks:diagnostics:InfluenceCalibrationOnly",
                message.into(),
            ));
        }
        let looked_at = |x: &Mat| -> Result<(Mat, Vec<f64>, Vec<f64>)> {
            let scores = self.transform(x)?;
            let (sd, od, levels) = self.distances(x, &scores);
            Ok((scores, sd, at_least(&od, &levels)))
        };
        let (scores, sd, od) = looked_at(x)?;
        check_calibration_rows(&scores, &self.scores, n, message)?;
        let a = self.num_components() as f64;
        let limits = [
            chi2_quantile(confidence, a).sqrt(),
            orthogonal_cutoff(&od, self.subset_size, confidence),
            chi2_quantile(confidence, 1.0).sqrt(),
        ];
        let t2_limit = (limits[0] * limits[0]).max(f64::MIN_POSITIVE);
        let q_critical = (limits[1] * limits[1]).max(f64::MIN_POSITIVE);
        let sigma = self
            .residual_covariance
            .get(response, response)
            .max(0.0)
            .sqrt();
        let mut rows = Vec::with_capacity(n + others.rows);
        let mut add = |x: &Mat, y: &Mat, sd: &[f64], od: &[f64]| -> Result<()> {
            let predictions = self.predict(x)?;
            for i in 0..x.rows {
                let (reference, predicted) = (y.get(i, response), predictions.get(i, response));
                let residual = reference - predicted;
                let standardized_residual = if sigma > 0.0 {
                    residual / sigma
                } else {
                    f64::NAN
                };
                let (t2, q) = (sd[i] * sd[i], od[i] * od[i]);
                rows.push(SampleRow {
                    reference,
                    predicted,
                    residual,
                    t2,
                    reduced_t2: t2 / t2_limit,
                    q,
                    reduced_q: q / q_critical,
                    score_distance: sd[i],
                    orthogonal_distance: od[i],
                    standardized_residual,
                    archetype: archetype(sd[i], od[i], standardized_residual, limits),
                });
            }
            Ok(())
        };
        add(x, y, &sd, &od)?;
        if others.rows > 0 {
            let (_, sd, od) = looked_at(others)?;
            add(others, y_others, &sd, &od)?;
        }
        Ok(SampleTable {
            score_cutoff: limits[0],
            orthogonal_cutoff: limits[1],
            standardized_residual_cutoff: limits[2],
            t2_limit,
            q_critical,
            rows,
        })
    }
}
