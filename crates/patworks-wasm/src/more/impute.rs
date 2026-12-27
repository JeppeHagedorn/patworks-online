//! Bindings for `patworks_core::pca_imputer`.

use super::{num, numbers, object, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::pca_imputer::{PcaImputer, PcaImputerOptions};
use wasm_bindgen::prelude::*;

/// A fitted PCAImputer.
#[wasm_bindgen]
pub struct PcaImputerModel {
    model: PcaImputer,
    /// The calibration rows with their gaps filled, until they are taken.
    filled: Vec<f64>,
    ill: Vec<u32>,
}

#[wasm_bindgen]
impl PcaImputerModel {
    /// Fit on rows x cols spectra, NaN for a gap.
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        max_iterations: f64,
        tolerance: f64,
    ) -> Result<PcaImputerModel, JsError> {
        let options = PcaImputerOptions {
            num_components: whole("numComponents", num_components, 1)?,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            tolerance,
        };
        let (model, filled) = PcaImputer::fit(&matrix_of(x, rows, cols)?, &options).map_err(js_error)?;
        Ok(PcaImputerModel { model, filled: filled.data, ill: Vec::new() })
    }

    /// The calibration rows as the fit filled them, row-major; once.
    #[wasm_bindgen(js_name = takeFilled)]
    pub fn take_filled(&mut self) -> Vec<f64> {
        std::mem::take(&mut self.filled)
    }

    /// Rows with their gaps filled, row-major.
    pub fn transform(&mut self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let (filled, ill) = self.model.transform(&rows_of_x(x, rows)?).map_err(js_error)?;
        self.ill = ill.into_iter().map(|i| i as u32).collect();
        Ok(filled.data)
    }

    /// The rows of the last transform whose observed variables do not
    /// determine all scores.
    #[wasm_bindgen(getter, js_name = illConditioned)]
    pub fn ill_conditioned(&self) -> Vec<u32> {
        self.ill.clone()
    }

    /// The warning patworks:missing:NotConverged for a fit at `step` of a
    /// pipeline in the fit that `place` names; "" when it converged.
    #[wasm_bindgen(js_name = notConverged)]
    pub fn not_converged(&self, step: &str, place: &str) -> String {
        self.model.not_converged(step, place).unwrap_or_default()
    }

    /// What the fit did, as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> String {
        let (m, pca) = (&self.model.report, &self.model.model);
        let entries = m.missing_entries.iter().map(|&(i, j)| numbers(&[i as f64, j as f64]));
        object(vec![
            ("converged", Value::Bool(m.converged())),
            ("terminationReason", Value::String(m.termination_reason.to_string())),
            ("numIterations", num(m.num_iterations as f64)),
            ("lastRelativeChange", num(m.last_relative_change)),
            ("numMissing", num(m.num_missing() as f64)),
            ("missingFraction", num(m.missing_fraction)),
            ("maxAbsImputed", num(m.max_abs_imputed())),
            ("maxAbsObserved", num(m.max_abs_observed)),
            ("missingEntries", Value::Array(entries.collect())),
            ("imputedValues", numbers(&m.imputed_values)),
            ("mean", numbers(&pca.mean)),
            ("explainedVarianceRatio", numbers(&pca.explained_variance_ratio)),
        ])
    }
}
