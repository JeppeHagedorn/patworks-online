//! Bindings for the missing predictor values of PLS and PLS-DA
//! (`patworks_core::pls_missing`), extras module: fits with `MissingX="em"`
//! or `StoreCovariance`, and the scores and predictions of rows with gaps
//! ("tsr", "pmp") of any fitted model.
//!
//! The plain model leaves its handle whole: `GappedPls.state()` rebuilds the
//! start module's `PlsModel`, `GappedPlsda.plain()` gives a `PlsdaModel`. A
//! method for rows takes `missing` ("" for PATworks' default, "error", "tsr"
//! or "pmp") and returns a `ModelsOutput`: its numbers, and as JSON text the
//! rows (0-based) whose observed variables do not determine every score.

use super::{js_error, matrix_of, whole, JsError, Pls2Model, PlsModel};
use crate::classification::{algorithm, labels, PlsdaModel};
use crate::models::{missing_of, number_of, out, ModelsOutput};
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::pls_algorithms::PlsAlgorithm;
use patworks_core::pls_missing::{Estimate, Gapped, LatentModel, MissingOptions};
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

/// `missingX` ("error" or "em"), `maxIterations`, `tolerance` and
/// `storeCovariance` of a JSON object.
fn options(json: &str) -> Result<MissingOptions, JsError> {
    let v = Value::parse(json).map_err(js_error)?;
    let mut o = MissingOptions::default();
    o.em = match v.get_ci("missingX").and_then(Value::as_str) {
        None | Some("error") => false,
        Some("em") => true,
        Some(other) => {
            return Err(js_error(core::Error::new(
                "MATLAB:validators:mustBeMember",
                format!("missingX must be \"error\" or \"em\"; got \"{other}\"."),
            )))
        }
    };
    if let Some(k) = number_of(&v, "maxIterations") {
        o.iteration.max_iterations = whole("maxIterations", k, 1)?;
    }
    if let Some(t) = number_of(&v, "tolerance") {
        o.iteration.tolerance = t;
    }
    o.store_covariance = v.get_ci("storeCovariance").and_then(Value::as_bool).unwrap_or(false);
    Ok(o)
}

/// The rows as a JSON list.
fn rows_json(rows: &[usize]) -> String {
    Value::Array(rows.iter().map(|&i| Value::Number(i as f64)).collect()).to_json()
}

fn estimate(e: Estimate<Vec<f64>>) -> ModelsOutput {
    out(e.value, Vec::new(), rows_json(&e.ill_conditioned))
}

fn matrix(e: Estimate<Mat>) -> ModelsOutput {
    out(e.value.data, Vec::new(), rows_json(&e.ill_conditioned))
}

/// The report of the imputation as JSON, PATworks' names in camelCase and
/// `missingEntries` as [row, column] pairs (0-based); "null" without "em".
fn report<M: LatentModel>(fitted: &Gapped<M>) -> String {
    let Some(r) = &fitted.imputation else { return "null".into() };
    let entry = |&(i, j): &(usize, usize)| Value::Array(vec![Value::Number(i as f64), Value::Number(j as f64)]);
    Value::Object(vec![
        ("converged".into(), Value::Bool(r.converged())),
        ("terminationReason".into(), Value::String(r.termination_reason.into())),
        ("numIterations".into(), Value::Number(r.num_iterations as f64)),
        ("lastRelativeChange".into(), Value::Number(r.last_relative_change)),
        ("maxAbsImputed".into(), Value::Number(r.max_abs_imputed())),
        ("maxAbsObserved".into(), Value::Number(r.max_abs_observed)),
        ("numMissing".into(), Value::Number(r.num_missing() as f64)),
        ("missingFraction".into(), Value::Number(r.missing_fraction)),
        ("missingEntries".into(), Value::Array(r.missing_entries.iter().map(entry).collect())),
        ("imputedValues".into(), Value::Array(r.imputed_values.iter().map(|v| Value::Number(*v)).collect())),
    ])
    .to_json()
}

macro_rules! gapped {
    ($(#[$doc:meta])* $name:ident, $model:ty) => {
        $(#[$doc])*
        #[wasm_bindgen]
        pub struct $name(Gapped<$model>);

        #[wasm_bindgen]
        impl $name {
            /// The report of the imputation as JSON; "null" without missingX "em".
            pub fn imputation(&self) -> String {
                report(&self.0)
            }

            /// The calibration spectra with their gaps imputed, rows x p
            /// row-major; empty when the model keeps no covariance.
            #[wasm_bindgen(getter)]
            pub fn completed(&self) -> Vec<f64> {
                self.0.completed.as_ref().map(|m| m.data.clone()).unwrap_or_default()
            }

            /// The warning `patworks:missing:NotConverged`, or "". `step` names
            /// the model's place in a pipeline and `place` the fit.
            #[wasm_bindgen(js_name = notConverged)]
            pub fn not_converged(&self, step: &str, place: &str) -> String {
                self.0.not_converged(step, place).unwrap_or_default()
            }

            /// PATworks' CovarianceFactor, p x r row-major, from an SVD at
            /// each call; empty when the model keeps no covariance.
            #[wasm_bindgen(js_name = covarianceFactor)]
            pub fn covariance_factor(&self) -> Vec<f64> {
                self.0.covariance_factor().map(|m| m.data).unwrap_or_default()
            }

            fn input(&self, x: &[f64], rows: f64) -> Result<Mat, JsError> {
                matrix_of(x, rows, self.0.model.x_mean().len() as f64)
            }

            /// Rows x A scores.
            pub fn transform(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
                self.0.transform(&self.input(x, rows)?, missing_of(missing)?).map(matrix).map_err(js_error)
            }

            /// Rows x A scores, rows x p reconstruction, rows x p residuals
            /// (NaN at gaps), rows Q over the observed variables.
            pub fn diagnostics(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
                let d = self.0.diagnostics(&self.input(x, rows)?, missing_of(missing)?).map_err(js_error)?;
                let mut numbers = d.scores.data;
                numbers.extend(d.reconstruction.data);
                numbers.extend(d.residuals.data);
                numbers.extend(d.q_residuals);
                Ok(out(numbers, Vec::new(), rows_json(&d.ill_conditioned)))
            }
        }
    };
}

gapped!(
    /// `patworks.regression.PLS` of one response with its missing values.
    GappedPls,
    core::Pls
);
gapped!(
    /// `patworks.regression.PLS` of several responses with its missing values.
    GappedPls2,
    core::Pls2
);
gapped!(
    /// `patworks.classification.PLSDA` with its missing values.
    GappedPlsda,
    core::plsda::Plsda
);

#[wasm_bindgen]
impl GappedPls {
    /// Fit `num_components` latent variables; `algorithm` as
    /// `PlsModel.fitAlgorithm`, `options_json` with `missingX`,
    /// `maxIterations`, `tolerance` and `storeCovariance`.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        scale: bool,
        algorithm: &str,
        options_json: &str,
    ) -> Result<GappedPls, JsError> {
        let x = matrix_of(x, rows, cols)?;
        let count = whole("num_components", num_components, 1)?;
        let algorithm = PlsAlgorithm::parse(algorithm).map_err(js_error)?;
        Gapped::<core::Pls>::fit(&x, y, count, scale, algorithm, &options(options_json)?)
            .map(GappedPls)
            .map_err(js_error)
    }

    /// A model fitted without these options: "pmp" works, "tsr" is refused
    /// for rows with gaps.
    pub fn of(model: &PlsModel) -> GappedPls {
        GappedPls(Gapped::of(model.0.clone()))
    }

    /// The plain model, for `PlsModel.fromState` in the start module.
    pub fn state(&self) -> Vec<f64> {
        PlsModel(self.0.model.clone()).state()
    }

    /// One prediction per row, with all components.
    pub fn predict(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
        self.0.predict(&self.input(x, rows)?, missing_of(missing)?).map(estimate).map_err(js_error)
    }

    /// A x rows predictions, row `a` with `a + 1` components (the scores of a
    /// row with gaps estimated anew for every count).
    #[wasm_bindgen(js_name = predictAll)]
    pub fn predict_all(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
        self.0.predict_all_components(&self.input(x, rows)?, missing_of(missing)?).map(matrix).map_err(js_error)
    }
}

#[wasm_bindgen]
impl GappedPls2 {
    /// Fit the rows x `responses` matrix `y` (row-major); `algorithm` as
    /// PATworks' option.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        y: &[f64],
        responses: f64,
        num_components: f64,
        scale: bool,
        algorithm: &str,
        options_json: &str,
    ) -> Result<GappedPls2, JsError> {
        let o = core::Pls2Options {
            num_components: whole("num_components", num_components, 1)?,
            scale,
            algorithm: core::pls2::Algorithm::parse(algorithm).map_err(js_error)?,
        };
        Gapped::<core::Pls2>::fit(&matrix_of(x, rows, cols)?, &matrix_of(y, rows, responses)?, &o, &options(options_json)?)
            .map(GappedPls2)
            .map_err(js_error)
    }

    /// A model fitted without these options, as `GappedPls.of`.
    pub fn of(model: &Pls2Model) -> GappedPls2 {
        GappedPls2(Gapped::of(model.0.clone()))
    }

    /// The plain model.
    pub fn plain(&self) -> Pls2Model {
        Pls2Model(self.0.model.clone())
    }

    /// Rows x responses predictions with all components.
    pub fn predict(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
        self.0.predict(&self.input(x, rows)?, missing_of(missing)?).map(matrix).map_err(js_error)
    }

    /// A blocks of rows x responses predictions, block `a` with `a + 1`
    /// components, as `GappedPls.predictAll`.
    #[wasm_bindgen(js_name = predictAll)]
    pub fn predict_all(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
        let e = self.0.predict_all_components(&self.input(x, rows)?, missing_of(missing)?).map_err(js_error)?;
        Ok(out(e.value.iter().flat_map(|m| &m.data).copied().collect(), Vec::new(), rows_json(&e.ill_conditioned)))
    }
}

#[wasm_bindgen]
impl GappedPlsda {
    /// Fit the class labels `labels_json`; the other arguments as
    /// `PlsdaModel.fit`, and `options_json` as `GappedPls.fit`.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        labels_json: &str,
        num_components: f64,
        scale: bool,
        algorithm_number: f64,
        options_json: &str,
    ) -> Result<GappedPlsda, JsError> {
        let o = core::Pls2Options {
            num_components: whole("num_components", num_components, 1)?,
            scale,
            algorithm: algorithm(algorithm_number)?,
        };
        Gapped::<core::plsda::Plsda>::fit(&matrix_of(x, rows, cols)?, &labels(labels_json)?, &o, &options(options_json)?)
            .map(GappedPlsda)
            .map_err(js_error)
    }

    /// A model fitted without these options, as `GappedPls.of`.
    pub fn of(model: &PlsdaModel) -> GappedPlsda {
        GappedPlsda(Gapped::of(model.0.clone()))
    }

    /// The plain model.
    pub fn plain(&self) -> PlsdaModel {
        PlsdaModel(self.0.model.clone())
    }

    /// The nearest class of every row (index into `classes`), as numbers.
    pub fn predict(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
        let e = self.0.predict_indices(&self.input(x, rows)?, missing_of(missing)?).map_err(js_error)?;
        Ok(out(e.value.iter().map(|&k| k as f64).collect(), Vec::new(), rows_json(&e.ill_conditioned)))
    }

    /// Rows x classes softmax of minus the centroid distances.
    #[wasm_bindgen(js_name = predictProba)]
    pub fn predict_proba(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
        self.0.predict_proba(&self.input(x, rows)?, missing_of(missing)?).map(matrix).map_err(js_error)
    }

    /// Minus the distances (rows x classes), or d1 - d2 (rows x 1) with two
    /// classes.
    #[wasm_bindgen(js_name = decisionFunction)]
    pub fn decision_function(&self, x: &[f64], rows: f64, missing: &str) -> Result<ModelsOutput, JsError> {
        self.0.decision_function(&self.input(x, rows)?, missing_of(missing)?).map(matrix).map_err(js_error)
    }
}
