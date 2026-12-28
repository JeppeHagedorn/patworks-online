//! Bindings for `patworks_core::gaussian_process`, `patworks_core::consistency`,
//! `patworks_core::paired_barlow` and `patworks_core::bayesian_cls`.

use super::{num, numbers, object, rows_of, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::bayesian_cls::{bayesian_cls, BayesOptions, Constraint, Posterior};
use patworks_core::consistency::{Consistency, ConsistencyMethod, ConsistencyOptions};
use patworks_core::gaussian_process::{GaussianProcess, GpKernel, GpOptions, GpSearch};
use patworks_core::json::Value;
use patworks_core::paired_barlow::{BarlowOptions, PairedBarlow};
use wasm_bindgen::prelude::*;

/// A fitted GaussianProcess.
#[wasm_bindgen]
pub struct GaussianProcessModel(GaussianProcess);

#[wasm_bindgen]
impl GaussianProcessModel {
    /// Fit on rows x cols spectra and one response, of several the one in place
    /// `response`, from 0. "auto" is an empty `length_scale`, or NaN for the
    /// two SDs.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        kernel: &str,
        ard: bool,
        length_scale: &[f64],
        signal_sd: f64,
        noise_sd: f64,
        optimize: bool,
        min_noise_sd: f64,
        num_restarts: f64,
        seed: u32,
        scale: bool,
        max_iterations: f64,
        tolerance: f64,
        response: usize,
    ) -> Result<GaussianProcessModel, JsError> {
        let given = |v: f64| (!v.is_nan()).then_some(v);
        let options = GpOptions {
            kernel: GpKernel::parse(kernel).map_err(js_error)?,
            ard,
            length_scale: (!length_scale.is_empty()).then(|| length_scale.to_vec()),
            signal_sd: given(signal_sd),
            noise_sd: given(noise_sd),
            optimize,
            min_noise_sd,
            num_restarts: whole("numRestarts", num_restarts, 0)?,
            seed,
            scale,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            tolerance,
        };
        GaussianProcess::fit_response(&matrix_of(x, rows, cols)?, y, &options, response)
            .map(GaussianProcessModel)
            .map_err(js_error)
    }

    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        self.0.predict(&rows_of_x(x, rows)?).map_err(js_error)
    }

    /// The predictions, their SDs, the lower and the upper limits, one after
    /// another, and the quantile.
    #[wasm_bindgen(js_name = predictInterval)]
    pub fn predict_interval(
        &self,
        x: &[f64],
        rows: usize,
        coverage: f64,
        include_noise: bool,
    ) -> Result<Vec<f64>, JsError> {
        let x = rows_of_x(x, rows)?;
        let found = self.0.predict_interval(&x, coverage, include_noise);
        let found = found.map_err(js_error)?;
        Ok([
            found.values,
            found.sd,
            found.lower,
            found.upper,
            vec![found.quantile],
        ]
        .concat())
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> String {
        let m = &self.0;
        object(vec![
            ("lengthScale", numbers(&m.length_scale)),
            ("signalSD", num(m.signal_sd)),
            ("noiseSD", num(m.noise_sd)),
            ("logMarginalLikelihood", num(m.log_marginal_likelihood)),
            ("converged", Value::Bool(m.converged)),
            (
                "optimization",
                Value::Array(m.searches.iter().map(search).collect()),
            ),
            ("theta", numbers(&m.theta)),
            ("jitter", num(m.jitter)),
            ("alpha", numbers(&m.alpha)),
            ("xMean", numbers(&m.x_mean)),
            ("xScale", numbers(&m.x_scale)),
            ("yMean", num(m.y_mean)),
            ("yScale", num(m.y_scale)),
        ])
    }
}

/// One start of the search and its end.
fn search(s: &GpSearch) -> Value {
    let members = vec![
        ("start", numbers(&s.start)),
        ("theta", numbers(&s.theta)),
        ("value", num(s.value)),
        ("iterations", num(s.iterations as f64)),
        ("evaluations", num(s.evaluations as f64)),
        ("converged", Value::Bool(s.converged)),
        ("stopReason", Value::String(s.stop_reason.to_string())),
        ("projectedGradientNorm", num(s.projected_gradient_norm)),
    ];
    let named = members.into_iter().map(|(k, v)| (k.to_string(), v));
    Value::Object(named.collect())
}

/// A fitted ConsistencyRegressor.
#[wasm_bindgen]
pub struct ConsistencyModel(Consistency);

#[wasm_bindgen]
impl ConsistencyModel {
    /// Fit on the two views, each rows x cols, and one response with NaN
    /// where a pair has no reference value.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        first: &[f64],
        second: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        teacher: bool,
        regularization: f64,
        consistency_weight: f64,
        teacher_updates: f64,
        max_disagreement: f64,
        synthetic_count: f64,
        gan_epochs: f64,
        seed: u32,
    ) -> Result<ConsistencyModel, JsError> {
        let options = ConsistencyOptions {
            method: if teacher {
                ConsistencyMethod::Teacher
            } else {
                ConsistencyMethod::Paired
            },
            regularization,
            consistency_weight,
            teacher_updates: whole("teacherUpdates", teacher_updates, 1)?,
            max_disagreement,
            synthetic_count: whole("syntheticCount", synthetic_count, 0)?,
            gan_epochs: whole("ganEpochs", gan_epochs, 1)?,
            seed,
        };
        let first = matrix_of(first, rows, cols)?;
        let second = matrix_of(second, rows, cols)?;
        Consistency::fit(&first, &second, y, &options)
            .map(ConsistencyModel)
            .map_err(js_error)
    }

    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        self.0.predict(&rows_of_x(x, rows)?).map_err(js_error)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> String {
        let m = &self.0;
        let counts: Vec<f64> = m.pseudo_label_counts.iter().map(|c| *c as f64).collect();
        object(vec![
            ("coef", numbers(&m.coefficients)),
            ("intercept", num(m.intercept)),
            ("center", numbers(&m.center)),
            ("viewOffset", num(m.view_offset)),
            ("labeledCount", num(m.labeled_count as f64)),
            ("pairCount", num(m.pair_count as f64)),
            ("pseudoLabelCounts", numbers(&counts)),
            ("syntheticCountUsed", num(m.synthetic_count_used as f64)),
        ])
    }
}

/// A fitted PairedBarlowRegressor.
#[wasm_bindgen]
pub struct PairedBarlowModel(PairedBarlow);

#[wasm_bindgen]
impl PairedBarlowModel {
    /// Fit on the two views, each rows x cols, and one response with NaN
    /// where a pair has no reference value.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        first: &[f64],
        second: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        dimension: f64,
        num_basis: f64,
        epochs: f64,
        redundancy: f64,
        supervised_weight: f64,
    ) -> Result<PairedBarlowModel, JsError> {
        let options = BarlowOptions {
            dimension: whole("dimension", dimension, 1)?,
            num_basis: whole("numBasis", num_basis, 1)?,
            epochs: whole("epochs", epochs, 1)?,
            redundancy,
            supervised_weight,
        };
        let first = matrix_of(first, rows, cols)?;
        let second = matrix_of(second, rows, cols)?;
        PairedBarlow::fit(&first, &second, y, &options)
            .map(PairedBarlowModel)
            .map_err(js_error)
    }

    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        self.0.predict(&rows_of_x(x, rows)?).map_err(js_error)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> String {
        let m = &self.0;
        object(vec![
            ("coef", numbers(&m.coefficients)),
            ("intercept", num(m.intercept)),
            ("center", numbers(&m.center)),
            ("encoder", rows_of(&m.encoder)),
            ("loss", numbers(&m.loss)),
            ("converged", Value::Bool(m.converged)),
            ("labeledCount", num(m.labeled_count as f64)),
            ("pairCount", num(m.pair_count as f64)),
        ])
    }
}

/// The posteriors of bayesianCLS(), one for each spectrum.
#[wasm_bindgen]
pub struct MixturePosteriors(Vec<Posterior>);

#[wasm_bindgen]
impl MixturePosteriors {
    /// `x`: rows x cols spectra; `pure`: one spectrum of `cols` channels for
    /// each component; `prior_alpha`: one number, or one for each component.
    #[allow(clippy::too_many_arguments)]
    pub fn sample(
        x: &[f64],
        rows: f64,
        cols: f64,
        pure: &[f64],
        components: f64,
        pure_cols: f64,
        constraint: &str,
        baseline_order: i32,
        confidence: f64,
        num_draws: f64,
        num_warmup: f64,
        num_chains: f64,
        prior_alpha: &[f64],
        prior_precision: f64,
        keep_draws: bool,
        seed: u32,
    ) -> Result<MixturePosteriors, JsError> {
        let options = BayesOptions {
            constraint: match constraint {
                "unconstrained" => Constraint::Unconstrained,
                "nonnegative" => Constraint::Nonnegative,
                _ => Constraint::Simplex,
            },
            baseline_order,
            confidence,
            num_draws: whole("numDraws", num_draws, 50)?,
            num_warmup: whole("numWarmup", num_warmup, 0)?,
            num_chains: whole("numChains", num_chains, 1)?,
            prior_alpha: prior_alpha.to_vec(),
            prior_precision,
            keep_draws,
            seed,
        };
        let x = matrix_of(x, rows, cols)?;
        let pure = matrix_of(pure, components, pure_cols)?;
        bayesian_cls(&x, &pure, &options)
            .map(MixturePosteriors)
            .map_err(js_error)
    }

    /// What is known of spectrum `i` (0-based), but its draws, as JSON.
    pub fn details(&self, i: usize) -> String {
        let p = &self.0[i];
        object(vec![
            ("posteriorMean", numbers(&p.mean)),
            ("posteriorMedian", numbers(&p.median)),
            ("posteriorSD", numbers(&p.sd)),
            ("credibleLower", numbers(&p.lower)),
            ("credibleUpper", numbers(&p.upper)),
            ("map", numbers(&p.map)),
            ("posteriorCorrelation", numbers(&p.correlation)),
            ("noiseSigmaMean", num(p.noise)),
            ("ess", numbers(&p.convergence.ess)),
            ("splitRHat", numbers(&p.convergence.split_r_hat)),
            ("mcse", numbers(&p.convergence.mcse)),
            ("acceptanceRate", num(p.acceptance)),
            ("noResidual", Value::Bool(p.no_residual)),
            ("dependent", Value::Bool(p.dependent)),
        ])
    }

    /// The draws of spectrum `i`, where they are kept: draws x components.
    pub fn draws(&self, i: usize) -> Vec<f64> {
        self.0[i].draws.clone()
    }
}
