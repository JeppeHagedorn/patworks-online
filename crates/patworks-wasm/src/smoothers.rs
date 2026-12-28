//! Bindings of the smoothers group (`patworks_core::smoothers`): a step
//! fitted on its own, as PATworks' `fit` / `transform` / `decompose` of one
//! transformer. In pipelines these steps run through `SupervisedPreprocessor`
//! and `crossValidateChain` (crate::plsfam), as chain items.

use crate::{js_error, matrix_of, JsError};
use patworks_core::json::Value;
use patworks_core::preprocess::{Fitted, Step};
use patworks_core::smoothers::{FittedSmoother, Smoother};
use wasm_bindgen::prelude::*;

/// Spectra that have gone through a baseline or smoother step so far, for the
/// checks: a leading one is applied once per validation, not once per fold.
#[wasm_bindgen(js_name = rowsSmoothed)]
pub fn rows_smoothed() -> usize {
    patworks_core::smoothers::rows_smoothed()
}

/// One fitted step of the smoothers group.
#[wasm_bindgen]
pub struct SmootherFit {
    fitted: FittedSmoother,
    /// Warnings of the last transform (the fit's are in `fitted.warnings`).
    transform_warnings: Vec<String>,
}

#[wasm_bindgen]
impl SmootherFit {
    /// Fit the step (a JSON step object) on `rows` x `cols` spectra with
    /// their responses `y` (empty: none; `responses` values a row, one unless
    /// given) and the data's axis (empty: none).
    pub fn fit(
        step_json: &str,
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        responses: Option<f64>,
    ) -> Result<SmootherFit, JsError> {
        let step =
            Smoother::from_json(&Value::parse(step_json).map_err(js_error)?).map_err(js_error)?;
        let x = matrix_of(x, rows, cols)?;
        let y = if y.is_empty() {
            None
        } else {
            Some(matrix_of(y, rows, responses.unwrap_or(1.0))?)
        };
        let fitted = step
            .fit(
                &x,
                y.as_ref(),
                (!axis.is_empty()).then_some(axis),
            )
            .map_err(js_error)?;
        Ok(SmootherFit {
            fitted,
            transform_warnings: Vec::new(),
        })
    }

    /// Apply to `rows` spectra of the calibration width; the warnings it
    /// raised follow the fit's in `warnings` until the next call.
    pub fn transform(&mut self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = matrix_of(x, rows, self.fitted.columns_in as f64)?;
        let (z, warnings) = self.fitted.transform_with_warnings(&x).map_err(js_error)?;
        self.transform_warnings = warnings;
        Ok(z.data)
    }

    /// The per-row details beside the result (baselines, noise levels and
    /// thresholds, EISC parameters, path lengths, lambdas, band diagnostics)
    /// as JSON.
    pub fn details(&self, x: &[f64], rows: f64) -> Result<String, JsError> {
        let x = matrix_of(x, rows, self.fitted.columns_in as f64)?;
        Ok(self.fitted.details(&x).map_err(js_error)?.to_json())
    }

    /// What the step learned, as JSON.
    #[wasm_bindgen(getter)]
    pub fn properties(&self) -> String {
        self.fitted.properties().to_json()
    }

    /// The step with every option resolved, as JSON.
    #[wasm_bindgen(getter)]
    pub fn step(&self) -> String {
        self.fitted.step.to_json().to_json()
    }

    #[wasm_bindgen(getter, js_name = outputColumns)]
    pub fn output_columns(&self) -> usize {
        self.fitted.output_columns()
    }

    /// Input columns (0-based) that reach the output; empty for band features.
    #[wasm_bindgen(getter)]
    pub fn kept(&self) -> Vec<u32> {
        self.fitted
            .kept()
            .unwrap_or_default()
            .into_iter()
            .map(|c| c as u32)
            .collect()
    }

    /// Warnings of the fit, then of the last transform, as JSON text list.
    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> String {
        Value::Array(
            self.fitted
                .warnings
                .iter()
                .chain(&self.transform_warnings)
                .map(|w| Value::String(w.clone()))
                .collect(),
        )
        .to_json()
    }
}

/// A fitted WhittakerFilter, for the lambda it chooses (PATworks
/// `FittedLambda` and `selectLambda`): the members of `SmootherFit` that
/// `pw.fitStep` reads.
#[wasm_bindgen]
pub struct WhittakerFit(Fitted);

#[wasm_bindgen]
impl WhittakerFit {
    pub fn fit(step_json: &str, x: &[f64], rows: f64, cols: f64) -> Result<WhittakerFit, JsError> {
        let step = Step::from_json(&Value::parse(step_json).map_err(js_error)?).map_err(js_error)?;
        let x = matrix_of(x, rows, cols)?;
        Ok(WhittakerFit(step.fit(&x, None).map_err(js_error)?))
    }

    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = matrix_of(x, rows, self.0.columns as f64)?;
        Ok(self.0.transform(&x).map_err(js_error)?.data)
    }

    /// `selectLambda` as JSON: `Lambdas`, one per row, and `Criteria`, a list
    /// per row with a value for each of `LambdaGrid`; none for a numeric Lambda.
    pub fn details(&self, x: &[f64], rows: f64) -> Result<String, JsError> {
        let x = matrix_of(x, rows, self.0.columns as f64)?;
        let list = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        let (lambdas, criteria) = self
            .0
            .select_lambda(&x)
            .map_err(js_error)?
            .unwrap_or((vec![], patworks_core::Mat::zeros(0, 0)));
        let rows = if criteria.cols == 0 { 0 } else { criteria.rows };
        let criteria = (0..rows).map(|i| list(criteria.row(i))).collect();
        Ok(Value::Object(vec![
            ("Lambdas".to_string(), list(&lambdas)),
            ("Criteria".to_string(), Value::Array(criteria)),
        ])
        .to_json())
    }

    /// `FittedLambda`: null when it is chosen for each spectrum.
    #[wasm_bindgen(getter)]
    pub fn properties(&self) -> String {
        let lambda = self.0.fitted_lambda().map_or(Value::Null, Value::Number);
        Value::Object(vec![("FittedLambda".to_string(), lambda)]).to_json()
    }

    #[wasm_bindgen(getter)]
    pub fn step(&self) -> String {
        self.0.step.to_json().to_json()
    }

    #[wasm_bindgen(getter)]
    pub fn kept(&self) -> Vec<u32> {
        (0..self.0.columns as u32).collect()
    }

    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> String {
        "[]".to_string()
    }
}
