//! Bindings for `patworks_core::predictor_envelope`.

use super::{num, numbers, object, rows_of, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::predictor_envelope::{EnvelopeOptions, PredictorEnvelope};
use wasm_bindgen::prelude::*;

/// A fitted PredictorEnvelope.
#[wasm_bindgen]
pub struct EnvelopeModel(PredictorEnvelope);

#[wasm_bindgen]
impl EnvelopeModel {
    /// Fit on rows x cols spectra and one response.
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        dimension: f64,
        num_basis: f64,
        max_iterations: f64,
    ) -> Result<EnvelopeModel, JsError> {
        let options = EnvelopeOptions {
            dimension: whole("dimension", dimension, 1)?,
            num_basis: whole("numBasis", num_basis, 1)?,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
        };
        PredictorEnvelope::fit(&matrix_of(x, rows, cols)?, y, &options)
            .map(EnvelopeModel)
            .map_err(js_error)
    }

    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        self.0.predict(&rows_of_x(x, rows)?).map_err(js_error)
    }

    /// Envelope scores, row-major rows x dimension.
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let scores = self.0.transform(&rows_of_x(x, rows)?).map_err(js_error)?;
        Ok(scores.data)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> String {
        let m = &self.0;
        object(vec![
            ("coef", numbers(&m.coefficients)),
            ("intercept", num(m.intercept)),
            ("center", numbers(&m.center)),
            ("basis", rows_of(&m.basis)),
            ("trainingRank", num(m.training_rank as f64)),
            ("objectivePath", numbers(&m.objective_path)),
            ("converged", Value::Bool(m.converged)),
        ])
    }
}
