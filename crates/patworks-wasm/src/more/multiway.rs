//! Bindings for `patworks_core::{parafac, tucker}`: models of arrays of three
//! or more modes. Arrays cross in C order with their sizes.

use super::{num, numbers, object};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::parafac::{fit_parafac, ParafacOptions};
use patworks_core::tensor::TensorModel;
use patworks_core::tucker::{fit_tucker, TuckerOptions};
use patworks_core::Error;
use wasm_bindgen::prelude::*;

fn counts(name: &str, values: &[f64], least: usize) -> Result<Vec<usize>, JsError> {
    values.iter().map(|&v| whole(name, v, least)).collect()
}

/// A fitted PARAFAC or Tucker.
#[wasm_bindgen]
pub struct MultilinearModel(TensorModel);

#[wasm_bindgen]
impl MultilinearModel {
    #[allow(clippy::too_many_arguments)]
    pub fn parafac(
        data: &[f64],
        shape: &[f64],
        num_components: f64,
        sample_mode: f64,
        center: bool,
        random_start: bool,
        seed: f64,
        max_iterations: f64,
        tolerance: f64,
        missing_x_em: bool,
    ) -> Result<MultilinearModel, JsError> {
        let options = ParafacOptions {
            num_components: whole("numComponents", num_components, 1)?,
            sample_mode: whole("sampleMode", sample_mode, 1)?,
            center,
            random_start,
            seed: whole("seed", seed, 0)? as u32,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            tolerance,
            missing_x_em,
        };
        fit_parafac(data, &counts("shape", shape, 0)?, &options)
            .map(MultilinearModel)
            .map_err(js_error)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn tucker(
        data: &[f64],
        shape: &[f64],
        ranks: &[f64],
        sample_mode: f64,
        center: bool,
        iterate: bool,
        max_iterations: f64,
        tolerance: f64,
        missing_x_em: bool,
    ) -> Result<MultilinearModel, JsError> {
        let options = TuckerOptions {
            ranks: counts("ranks", ranks, 1)?,
            sample_mode: whole("sampleMode", sample_mode, 1)?,
            center,
            iterate,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            tolerance,
            missing_x_em,
        };
        fit_tucker(data, &counts("shape", shape, 0)?, &options)
            .map(MultilinearModel)
            .map_err(js_error)
    }

    /// What the fit says of itself, as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> String {
        let m = &self.0;
        let sizes: Vec<f64> = m.sizes.iter().map(|&s| s as f64).collect();
        let mut members = vec![
            ("modeSizes", numbers(&sizes)),
            ("numIterations", num(m.num_iterations as f64)),
            ("converged", Value::Bool(m.converged)),
            (
                "terminationReason",
                Value::String(m.termination_reason.to_string()),
            ),
        ];
        if let Some(percent) = m.core_consistency {
            members.push(("coreConsistency", num(percent)));
        }
        object(members)
    }

    /// The factor of a mode (from 0), row-major: its size x components.
    pub fn factor(&self, mode: usize) -> Result<Vec<f64>, JsError> {
        let factor = self.0.factors.get(mode).ok_or_else(|| {
            js_error(Error::new(
                "patworks:arguments:Size",
                format!("There is no mode {}.", mode + 1),
            ))
        })?;
        Ok(factor.data.clone())
    }

    /// The core of Tucker, in C order; nothing for PARAFAC.
    pub fn core(&self) -> Vec<f64> {
        self.0
            .core
            .as_ref()
            .map_or(Vec::new(), |(core, _)| core.clone())
    }

    /// The mean sample, as an array with one sample.
    pub fn mean(&self) -> Vec<f64> {
        self.0.mean_array()
    }

    /// The pattern of every component, as an array with these in place of the samples.
    pub fn patterns(&self) -> Vec<f64> {
        self.0.pattern_array()
    }

    /// Row-major samples x components.
    #[wasm_bindgen(js_name = trainingScores)]
    pub fn training_scores(&self) -> Vec<f64> {
        self.0.training_scores.data.clone()
    }

    #[wasm_bindgen(js_name = objectiveHistory)]
    pub fn objective_history(&self) -> Vec<f64> {
        self.0.objective_history.clone()
    }

    /// Places of the gaps in the training data.
    #[wasm_bindgen(js_name = missingIndices)]
    pub fn missing_indices(&self) -> Vec<u32> {
        self.0.missing_indices.iter().map(|&k| k as u32).collect()
    }

    #[wasm_bindgen(js_name = imputedValues)]
    pub fn imputed_values(&self) -> Vec<f64> {
        self.0.imputed_values.clone()
    }

    /// Row-major scores of new samples.
    pub fn transform(&self, data: &[f64], shape: &[f64]) -> Result<Vec<f64>, JsError> {
        let scores = self.0.transform(data, &counts("shape", shape, 0)?);
        Ok(scores.map_err(js_error)?.data)
    }

    /// The array of row-major scores.
    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(
        &self,
        scores: &[f64],
        rows: f64,
        cols: f64,
    ) -> Result<Vec<f64>, JsError> {
        let array = self.0.inverse_transform(&matrix_of(scores, rows, cols)?);
        Ok(array.map_err(js_error)?.0)
    }

    /// The training array as the model has it.
    pub fn reconstruct(&self) -> Vec<f64> {
        self.0.reconstruct().0
    }

    /// Of new samples: the relative error, the residual of each, the scores
    /// (row-major) and the reconstruction, one after the other.
    pub fn diagnostics(&self, data: &[f64], shape: &[f64]) -> Result<Vec<f64>, JsError> {
        let d = self
            .0
            .diagnostics(data, &counts("shape", shape, 0)?)
            .map_err(js_error)?;
        let mut out = vec![d.relative_error];
        out.extend(d.q_residuals);
        out.extend(d.scores.data);
        out.extend(d.reconstruction);
        Ok(out)
    }
}
