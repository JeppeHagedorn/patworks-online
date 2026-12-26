//! Bindings for `patworks_core::{spectral_similarity, unmixing}`.

use super::{num, numbers, object};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::spectral_similarity::{spectral_similarity, Similarity, SpectralSimilarity};
use patworks_core::unmixing::{unmix_successive_projection, Unmixing, UnmixingOptions};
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

/// What `unmixSuccessiveProjection()` found.
#[wasm_bindgen]
pub struct UnmixingResult(Unmixing);

#[wasm_bindgen]
impl UnmixingResult {
    /// The pure pixels among rows x cols spectra and the fractions of each;
    /// `mask` one byte per pixel (0: left out), or empty for all.
    #[allow(clippy::too_many_arguments)]
    pub fn of(
        x: &[f64],
        rows: f64,
        cols: f64,
        count: f64,
        mask: &[u8],
        max_iterations: f64,
        tolerance: f64,
        tile_size: f64,
    ) -> Result<UnmixingResult, JsError> {
        let options = UnmixingOptions {
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            tolerance,
            tile_size: whole("tileSize", tile_size, 1)?,
        };
        let mask: Vec<bool> = mask.iter().map(|m| *m != 0).collect();
        unmix_successive_projection(
            &matrix_of(x, rows, cols)?,
            whole("count", count, 1)?,
            (!mask.is_empty()).then_some(&mask[..]),
            &options,
        )
        .map(UnmixingResult)
        .map_err(js_error)
    }

    /// Row-major count x bands.
    pub fn endmembers(&self) -> Vec<f64> {
        self.0.endmembers.data.clone()
    }

    /// Row-major pixels x count; NaN for a pixel left out.
    pub fn abundances(&self) -> Vec<f64> {
        self.0.abundances.data.clone()
    }

    pub fn residual(&self) -> Vec<f64> {
        self.0.residual.clone()
    }

    pub fn details(&self) -> String {
        let pixels: Vec<f64> = self.0.pixels.iter().map(|i| *i as f64).collect();
        object(vec![
            ("pixelIndices", numbers(&pixels)),
            ("converged", Value::Bool(self.0.converged)),
            ("iterations", num(self.0.iterations as f64)),
        ])
    }
}

fn flags(v: &[bool]) -> Value {
    Value::Array(v.iter().map(|b| Value::Bool(*b)).collect())
}
