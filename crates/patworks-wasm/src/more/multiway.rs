//! Bindings for `patworks_core::{parafac, tucker, npls, mlpca}`: models of
//! arrays of three or more modes, which cross in C order with their sizes, and
//! of a matrix with an error for every value.

use super::{num, numbers, object, rows_of};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::mlpca::{fit_mlpca, MlpcaModel as Mlpca, MlpcaOptions};
use patworks_core::npls::{fit_npls, NplsModel as Npls, NplsOptions};
use patworks_core::parafac::{fit_parafac, ParafacOptions};
use patworks_core::tensor::TensorModel;
use patworks_core::tucker::{fit_tucker, TuckerOptions};
use patworks_core::{Error, Mat};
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

/// A fitted NPLS.
#[wasm_bindgen]
pub struct NplsModel(Npls);

/// The shape of samples given as the rows of a matrix.
fn row_shape(x: &[f64], rows: usize) -> [usize; 2] {
    [rows, x.len().checked_div(rows).unwrap_or(0)]
}

#[wasm_bindgen]
impl NplsModel {
    /// Fit an array (or rows of samples and a `feature_shape`) to the
    /// row-major samples x `responses` values of `y`.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        data: &[f64],
        shape: &[f64],
        y: &[f64],
        rows: f64,
        responses: f64,
        num_components: f64,
        sample_mode: f64,
        center: bool,
        feature_shape: &[f64],
        seed: f64,
        max_iterations: f64,
        tolerance: f64,
        max_bytes: f64,
    ) -> Result<NplsModel, JsError> {
        let options = NplsOptions {
            num_components: whole("numComponents", num_components, 1)?,
            sample_mode: whole("sampleMode", sample_mode, 1)?,
            center,
            feature_shape: counts("featureShape", feature_shape, 1)?,
            seed: whole("seed", seed, 0)? as u32,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            tolerance,
            max_bytes,
        };
        let y = matrix_of(y, rows, responses)?;
        fit_npls(data, &counts("shape", shape, 0)?, &y, &options)
            .map(NplsModel)
            .map_err(js_error)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase), but for the
    /// long ones: the core, the mean sample, the scores and the weight of every value.
    pub fn details(&self) -> String {
        let m = &self.0;
        let whole = |v: &[usize]| numbers(&v.iter().map(|&n| n as f64).collect::<Vec<_>>());
        let flags = |v: &[bool]| Value::Array(v.iter().map(|&b| Value::Bool(b)).collect());
        object(vec![
            ("modeSizes", whole(&m.sizes)),
            ("numComponentsFitted", num(m.components() as f64)),
            ("numResponses", num(m.y_mean.len() as f64)),
            ("yMean", numbers(&m.y_mean)),
            (
                "weights",
                Value::Array(m.weights.iter().map(rows_of).collect()),
            ),
            ("yLoadings", rows_of(&m.y_loadings)),
            ("scoreCoefficients", rows_of(&m.score_coefficients)),
            ("componentIterations", whole(&m.component_iterations)),
            ("componentConverged", flags(&m.component_converged)),
            ("rankOneConverged", flags(&m.rank_one_converged)),
            (
                "numIterations",
                num(m.component_iterations.iter().sum::<usize>() as f64),
            ),
            ("converged", Value::Bool(m.converged)),
            (
                "terminationReason",
                Value::String(m.termination_reason.to_string()),
            ),
            ("yResidualSumSquares", numbers(&m.y_residual_sum_squares)),
            ("xResidualSumSquares", numbers(&m.x_residual_sum_squares)),
        ])
    }

    /// The core, in C order.
    pub fn core(&self) -> Vec<f64> {
        self.0.core.clone()
    }

    /// The mean sample, as an array with one sample.
    pub fn mean(&self) -> Vec<f64> {
        self.0.mean_array()
    }

    /// The weight of every value of a sample, as an array with the components
    /// in place of the samples.
    #[wasm_bindgen(js_name = featureWeights)]
    pub fn feature_weights(&self) -> Vec<f64> {
        self.0.feature_weight_array()
    }

    /// Row-major samples x components.
    #[wasm_bindgen(js_name = trainingScores)]
    pub fn training_scores(&self) -> Vec<f64> {
        self.0.training_scores.data.clone()
    }

    /// Row-major predictions (samples x responses) of an array.
    #[wasm_bindgen(js_name = predictArray)]
    pub fn predict_array(&self, data: &[f64], shape: &[f64]) -> Result<Vec<f64>, JsError> {
        let found = self.0.predict(data, &counts("shape", shape, 0)?);
        Ok(found.map_err(js_error)?.data)
    }

    /// Row-major scores of an array.
    #[wasm_bindgen(js_name = transformArray)]
    pub fn transform_array(&self, data: &[f64], shape: &[f64]) -> Result<Vec<f64>, JsError> {
        let found = self.0.transform(data, &counts("shape", shape, 0)?);
        Ok(found.map_err(js_error)?.data)
    }

    /// Predictions of samples given as rows.
    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        Ok(self
            .0
            .predict(x, &row_shape(x, rows))
            .map_err(js_error)?
            .data)
    }

    /// Row-major scores of samples given as rows.
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        Ok(self
            .0
            .transform(x, &row_shape(x, rows))
            .map_err(js_error)?
            .data)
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

    /// Of an array, one after the other: the residual of each sample, the
    /// scores, the predictions and the reconstruction; with references `y`
    /// also their residuals and the metrics of each response (its RMSE, MAE,
    /// bias, SEP, Syx, R2, slope, intercept, reference SD and RPD).
    pub fn diagnostics(
        &self,
        data: &[f64],
        shape: &[f64],
        y: &[f64],
        rows: f64,
    ) -> Result<Vec<f64>, JsError> {
        let reference = if y.is_empty() {
            None
        } else {
            let responses = y.len() as f64 / rows;
            Some(matrix_of(y, rows, responses)?)
        };
        let shape = counts("shape", shape, 0)?;
        let d = self
            .0
            .diagnostics(data, &shape, reference.as_ref())
            .map_err(js_error)?;
        let mut out = d.q_residuals;
        out.extend(d.scores.data);
        out.extend(d.predictions.data);
        out.extend(d.reconstruction);
        if let (Some(residuals), Some(m)) = (d.residuals, d.metrics) {
            out.extend(residuals.data);
            for j in 0..m.rmse.len() {
                let all = [
                    &m.rmse,
                    &m.mae,
                    &m.bias,
                    &m.sep,
                    &m.syx,
                    &m.r2,
                    &m.slope,
                    &m.intercept,
                    &m.reference_sd,
                    &m.rpd,
                ];
                out.extend(all.map(|v| v[j]));
            }
        }
        Ok(out)
    }
}

/// A fitted MLPCA. Matrices are row-major, `errors` the standard deviations.
#[wasm_bindgen]
pub struct MlpcaModel(Mlpca);

/// The values of a matrix and their standard deviations, which may have
/// another size: the engine says so.
fn uncertain(
    x: &[f64],
    size: &[f64],
    errors: &[f64],
    errors_size: &[f64],
) -> Result<(Mat, Mat), JsError> {
    Ok((
        matrix_of(x, size[0], size[1])?,
        matrix_of(errors, errors_size[0], errors_size[1])?,
    ))
}

#[wasm_bindgen]
impl MlpcaModel {
    /// Fit a matrix; `size` and `errors_size` are rows and columns.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        size: &[f64],
        errors: &[f64],
        errors_size: &[f64],
        num_components: f64,
        max_iterations: f64,
        tolerance: f64,
    ) -> Result<MlpcaModel, JsError> {
        let (x, errors) = uncertain(x, size, errors, errors_size)?;
        let options = MlpcaOptions {
            num_components: whole("numComponents", num_components, 1)?,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            tolerance,
        };
        fit_mlpca(&x, &errors, &options)
            .map(MlpcaModel)
            .map_err(js_error)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase), but for the
    /// loadings and the scores.
    pub fn details(&self) -> String {
        let m = &self.0;
        let text = |v: &str| Value::String(v.to_string());
        object(vec![
            ("inputRank", num(m.input_rank as f64)),
            ("singularValues", numbers(&m.singular_values)),
            ("objective", num(m.objective)),
            ("logObjective", num(m.log_objective)),
            ("objectiveHistory", numbers(&m.objective_history)),
            ("logObjectiveHistory", numbers(&m.log_objective_history)),
            (
                "normalizedObjectiveHistory",
                numbers(&m.normalized_objective_history),
            ),
            ("numIterations", num(m.num_iterations as f64)),
            ("converged", Value::Bool(m.converged)),
            ("terminationReason", text(m.termination_reason)),
        ])
    }

    /// Row-major variables x components.
    pub fn loadings(&self) -> Vec<f64> {
        self.0.loadings.data.clone()
    }

    /// Row-major rows x components.
    #[wasm_bindgen(js_name = trainingScores)]
    pub fn training_scores(&self) -> Vec<f64> {
        self.0.training_scores.data.clone()
    }

    /// How many patterns of standard deviations the rows have, then their scores.
    pub fn transform(
        &self,
        x: &[f64],
        size: &[f64],
        errors: &[f64],
        errors_size: &[f64],
    ) -> Result<Vec<f64>, JsError> {
        let (x, errors) = uncertain(x, size, errors, errors_size)?;
        let (scores, patterns) = self.0.transform(&x, &errors).map_err(js_error)?;
        Ok([vec![patterns as f64], scores.data].concat())
    }

    /// The rows of row-major scores.
    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(
        &self,
        scores: &[f64],
        rows: f64,
        cols: f64,
    ) -> Result<Vec<f64>, JsError> {
        let x = self.0.inverse_transform(&matrix_of(scores, rows, cols)?);
        Ok(x.map_err(js_error)?.data)
    }

    /// The number of patterns, the weighted sum of squared residuals of each
    /// row, the scores and the reconstruction, one after the other.
    pub fn diagnostics(
        &self,
        x: &[f64],
        size: &[f64],
        errors: &[f64],
        errors_size: &[f64],
    ) -> Result<Vec<f64>, JsError> {
        let (x, errors) = uncertain(x, size, errors, errors_size)?;
        let d = self.0.diagnostics(&x, &errors).map_err(js_error)?;
        let patterns = vec![d.pattern_count as f64];
        Ok([
            patterns,
            d.weighted_residuals,
            d.scores.data,
            d.reconstruction.data,
        ]
        .concat())
    }
}
