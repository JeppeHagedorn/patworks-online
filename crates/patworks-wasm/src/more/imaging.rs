//! Bindings for `patworks_core::spectral_similarity`.

use super::{numbers, object};
use crate::{js_error, matrix_of, JsError};
use patworks_core::json::Value;
use patworks_core::spectral_similarity::{spectral_similarity, Similarity, SpectralSimilarity};
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

/// What `spectralSimilarity()` found.
#[wasm_bindgen]
pub struct SimilarityResult(SpectralSimilarity);

#[wasm_bindgen]
impl SimilarityResult {
    /// The cosines of rows x cols spectra with the targets; `clutter` with no
    /// rows when there is none.
    #[allow(clippy::too_many_arguments)]
    pub fn of(
        x: &[f64],
        rows: f64,
        cols: f64,
        targets: &[f64],
        target_rows: f64,
        target_cols: f64,
        method: &str,
        clutter: &[f64],
        clutter_rows: f64,
        clutter_cols: f64,
        regularization: f64,
    ) -> Result<SimilarityResult, JsError> {
        let clutter: Option<Mat> = if clutter_rows > 0.0 {
            Some(matrix_of(clutter, clutter_rows, clutter_cols)?)
        } else {
            None
        };
        spectral_similarity(
            &matrix_of(x, rows, cols)?,
            &matrix_of(targets, target_rows, target_cols)?,
            Similarity::parse(method).map_err(js_error)?,
            clutter.as_ref(),
            regularization,
        )
        .map(SimilarityResult)
        .map_err(js_error)
    }

    /// Row-major spectra x targets; NaN where one has no direction.
    pub fn scores(&self) -> Vec<f64> {
        self.0.scores.data.clone()
    }

    pub fn details(&self) -> String {
        object(vec![
            ("center", numbers(&self.0.center)),
            ("undefinedSamples", flags(&self.0.undefined_samples)),
            ("undefinedTargets", flags(&self.0.undefined_targets)),
        ])
    }
}

fn flags(v: &[bool]) -> Value {
    Value::Array(v.iter().map(|b| Value::Bool(*b)).collect())
}
