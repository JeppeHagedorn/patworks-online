//! Bindings for `patworks_core::gaussian_process`.

use super::{num, numbers, object, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::gaussian_process::{GaussianProcess, GpKernel, GpOptions, GpSearch};
use patworks_core::json::Value;
use wasm_bindgen::prelude::*;

/// A fitted GaussianProcess.
#[wasm_bindgen]
pub struct GaussianProcessModel(GaussianProcess);

#[wasm_bindgen]
impl GaussianProcessModel {
    /// Fit on rows x cols spectra and one response. "auto" is an empty
    /// `length_scale`, or NaN for the two SDs.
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
        GaussianProcess::fit(&matrix_of(x, rows, cols)?, y, &options)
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
