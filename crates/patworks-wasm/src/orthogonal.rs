//! Bindings of the orthogonal and interference-removal filters (OSC,
//! OPLSFilter, DirectOrthogonalization, EPO, GLSW; extras module): chains
//! holding them fitted with the rows' group codes, their cross-validation,
//! and a filter fitted on its own (several responses) for checks.

use crate::plsfam::SupervisedPreprocessor;
use crate::{js_error, matrix_of, regression_options, whole, CvOutput};
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::orthogonal::{Filter, FittedFilter};
use patworks_core::supervised_pipeline::{cross_validate_chain_grouped, Chain};
use wasm_bindgen::prelude::*;

fn parse(json: &str) -> Result<Value, JsError> {
    Value::parse(json).map_err(js_error)
}

fn axis_of(axis: &[f64]) -> Option<&[f64]> {
    (!axis.is_empty()).then_some(axis)
}

/// Group codes, one per row; an empty array is "no groups".
fn groups_of(groups: &[u32]) -> Option<Vec<usize>> {
    (!groups.is_empty()).then(|| groups.iter().map(|g| *g as usize).collect())
}

#[wasm_bindgen]
impl SupervisedPreprocessor {
    /// `fit` with a group code per row (`groups`, empty for none): the
    /// fitted rows' groups for GLSW `Mode="grouped"` without `XExternal`.
    #[wasm_bindgen(js_name = fitGrouped)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_grouped(
        steps_json: &str,
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        groups: &[u32],
    ) -> Result<SupervisedPreprocessor, JsError> {
        let chain = Chain::from_json(&parse(steps_json)?).map_err(js_error)?;
        let codes = groups_of(groups);
        let (fitted, out) = chain
            .fit_transform_grouped(
                &matrix_of(x, rows, cols)?,
                y,
                axis_of(axis),
                codes.as_deref(),
            )
            .map_err(js_error)?;
        Ok(SupervisedPreprocessor {
            fitted,
            transformed: out.data,
        })
    }

    /// What every orthogonal filter learned, as JSON: inputColumns and the
    /// fitted properties (`FittedFilter::to_json`).
    #[wasm_bindgen(getter)]
    pub fn filters(&self) -> String {
        Value::Array(
            self.fitted
                .filters
                .iter()
                .map(|f| {
                    let mut members = vec![(
                        "inputColumns".to_string(),
                        Value::Array(
                            f.input_columns
                                .iter()
                                .map(|c| Value::Number(*c as f64))
                                .collect(),
                        ),
                    )];
                    members.extend(f.fitted.to_json(false).members().iter().cloned());
                    Value::Object(members)
                })
                .collect(),
        )
        .to_json()
    }
}

/// Cross-validate a chain followed by `model` ("pls", "pcr" or "mlr"), as
/// `crossValidateChain`, with a group code per row (`groups`, empty for
/// none): each fold's filters see the codes of its training rows only.
#[wasm_bindgen(js_name = crossValidateChainGrouped)]
#[allow(clippy::too_many_arguments)]
pub fn cross_validate_chain_grouped_binding(
    steps_json: &str,
    model: &str,
    x: &[f64],
    y: &[f64],
    rows: f64,
    cols: f64,
    axis: &[f64],
    groups: &[u32],
    fold_ids: &[u32],
    max_components: f64,
    fit_intercept: bool,
    scale: bool,
) -> Result<CvOutput, JsError> {
    let model = match model {
        "pls" => core::CvModel::Pls { scale },
        "pcr" => core::CvModel::Pcr(regression_options(fit_intercept, scale)),
        "mlr" => core::CvModel::Mlr(regression_options(fit_intercept, scale)),
        other => {
            return Err(js_error(core::Error::new(
                "patworks:modelSelection:InvalidOption",
                format!("Unknown model \"{other}\" (pls, pcr or mlr)."),
            )))
        }
    };
    let max_components = whole("max_components", max_components, 1)?;
    let chain = Chain::from_json(&parse(steps_json)?).map_err(js_error)?;
    let ids: Vec<usize> = fold_ids.iter().map(|id| *id as usize).collect();
    let codes = groups_of(groups);
    cross_validate_chain_grouped(
        &matrix_of(x, rows, cols)?,
        y,
        axis_of(axis),
        codes.as_deref(),
        &chain,
        &ids,
        &model,
        max_components,
    )
    .map(CvOutput)
    .map_err(js_error)
}

/// One orthogonal filter fitted on its own, as PATworks' `fit(OBJ, X, Y,
/// Metadata=M)`: `y` rows x `yCols` (0 columns for none), `groups` one code
/// per row (empty for none).
#[wasm_bindgen]
pub struct OrthogonalFilter(FittedFilter);

#[wasm_bindgen]
impl OrthogonalFilter {
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        step_json: &str,
        x: &[f64],
        rows: f64,
        cols: f64,
        y: &[f64],
        y_cols: f64,
        groups: &[u32],
    ) -> Result<OrthogonalFilter, JsError> {
        let filter = Filter::from_json(&parse(step_json)?).map_err(js_error)?;
        let x = matrix_of(x, rows, cols)?;
        // Y may have another row count than X: fit refuses it (ResponseSize).
        let responses = if y_cols > 0.0 {
            Some(matrix_of(y, (y.len() as f64 / y_cols).floor(), y_cols)?)
        } else {
            None
        };
        let codes = groups_of(groups);
        filter
            .fit(&x, responses.as_ref(), codes.as_deref())
            .map(OrthogonalFilter)
            .map_err(js_error)
    }

    /// Rows of any width: another width than the fitted one is refused
    /// (`patworks:estimator:FeatureMismatch`).
    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let cols = if rows > 0.0 {
            (x.len() as f64 / rows).floor()
        } else {
            self.0.columns as f64
        };
        let x = matrix_of(x, rows, cols)?;
        Ok(self.0.transform(&x).map_err(js_error)?.data)
    }

    /// Every fitted property as JSON (`FittedFilter::to_json` with the
    /// calibration scores and means).
    #[wasm_bindgen(getter)]
    pub fn info(&self) -> String {
        self.0.to_json(true).to_json()
    }
}
