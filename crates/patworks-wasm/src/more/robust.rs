//! Bindings for `patworks_core::robust`.

use super::{num, numbers, object, rows_of, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::robust::{RobustPca, RobustPcaOptions};
use patworks_core::{Error, Mat};
use wasm_bindgen::prelude::*;

/// A fitted RobustPCA.
#[wasm_bindgen]
pub struct RobustPcaModel(RobustPca);

/// The places of the rows that are in.
fn places(mask: &[bool]) -> Value {
    let rows = (0..mask.len()).filter(|&i| mask[i]);
    Value::Array(rows.map(|i| num(i as f64)).collect())
}

#[wasm_bindgen]
impl RobustPcaModel {
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        alpha: f64,
        confidence: f64,
        num_trials: f64,
        seed: f64,
        use_mcd: bool,
    ) -> Result<RobustPcaModel, JsError> {
        let seed = u32::try_from(whole("seed", seed, 0)?).map_err(|_| {
            js_error(Error::new(
                "MATLAB:validators:mustBeInRange",
                "seed must be a whole number from 0 to 4294967295.",
            ))
        })?;
        let options = RobustPcaOptions {
            num_components: whole("numComponents", num_components, 1)?,
            alpha,
            confidence,
            num_trials: whole("numTrials", num_trials, 1)?,
            seed,
            use_mcd,
        };
        RobustPca::fit(&matrix_of(x, rows, cols)?, &options)
            .map(RobustPcaModel)
            .map_err(js_error)
    }

    /// Scores, row-major rows x numComponents.
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let scores = self.0.transform(&rows_of_x(x, rows)?).map_err(js_error)?;
        Ok(scores.data)
    }

    /// The scores of the calibration rows.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.scores.data.clone()
    }

    /// Spectra from `cols` columns of scores.
    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(&self, scores: &[f64], cols: usize) -> Result<Vec<f64>, JsError> {
        let scores = Mat::new(scores.len() / cols.max(1), cols, scores.to_vec());
        let spectra = self.0.inverse_transform(&scores.map_err(js_error)?);
        Ok(spectra.map_err(js_error)?.data)
    }

    /// Of every row: its scores, reconstruction and residuals (each a matrix,
    /// row-major), then the score distances, the orthogonal distances and 1
    /// for a row within both limits, else 0.
    pub fn diagnostics(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let d = self.0.diagnostics(&rows_of_x(x, rows)?).map_err(js_error)?;
        let inliers: Vec<f64> = d.inliers.iter().map(|i| f64::from(u8::from(*i))).collect();
        Ok([
            &d.scores.data[..],
            &d.reconstruction.data,
            &d.residuals.data,
            &d.score_distance,
            &d.orthogonal_distance,
            &inliers,
        ]
        .concat())
    }

    /// The fitted properties as JSON (PATworks' names, camelCase); rows by
    /// their place.
    pub fn details(&self) -> String {
        let m = &self.0;
        object(vec![
            ("route", Value::String(m.route.name().into())),
            ("rank", num(m.rank as f64)),
            ("subsetSize", num(m.subset_size as f64)),
            ("numDirections", num(m.num_directions as f64)),
            ("mean", numbers(&m.mean)),
            ("loadings", rows_of(&m.loadings)),
            ("explainedVariance", numbers(&m.explained_variance)),
            ("scoreCutoff", num(m.score_cutoff)),
            ("orthogonalCutoff", num(m.orthogonal_cutoff)),
            ("orthogonalRoundingLevel", num(m.rounding_level)),
            ("exactPlane", Value::Bool(m.span.is_some())),
            ("scoreDistance", numbers(&m.score_distance)),
            ("orthogonalDistance", numbers(&m.orthogonal_distance)),
            ("inliers", places(&m.inliers)),
            (
                "initial",
                Value::Array(m.initial_subset.iter().map(|i| num(*i as f64)).collect()),
            ),
            ("refined", places(&m.refined_subset)),
            ("reweighted", places(&m.weights)),
        ])
    }
}
