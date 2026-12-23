//! Bindings of the variable selectors CARS, MC-UVE and SPA used on their own
//! (`CARSSelector`, `MCUVESelector`, `SPASelector` fitted on a dataset). As
//! pipeline steps they go through the chains of `plsfam.rs`.

use crate::{js_error, matrix_of, JsError};
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::supervised_pipeline::Selector;
use wasm_bindgen::prelude::*;

/// Fit one `CARSSelector`, `MCUVESelector` or `SPASelector` step (JSON, as
/// in a chain) on `x` (rows x cols, row-major) and one response `y` (empty
/// for SPA); `groups` are one code per row for a `GroupField`. Returns JSON:
/// kind, support (one flag per variable), scores (MC-UVE's FeatureScores)
/// and details (the fitted properties; non-finite numbers as null,
/// "Infinity" or "-Infinity").
#[wasm_bindgen(js_name = fitVariableSelector)]
pub fn fit_variable_selector(
    step_json: &str,
    x: &[f64],
    y: &[f64],
    rows: f64,
    cols: f64,
    groups: Option<Vec<u32>>,
) -> Result<String, JsError> {
    let value = Value::parse(step_json).map_err(js_error)?;
    let selector = Selector::from_json(&value).map_err(js_error)?;
    if !matches!(
        selector,
        Selector::Cars(_) | Selector::Mcuve(_) | Selector::Spa(_)
    ) {
        return Err(js_error(core::Error::new(
            "patworks:featureSelection:InvalidOption",
            "fitVariableSelector fits CARSSelector, MCUVESelector or SPASelector.",
        )));
    }
    let x = matrix_of(x, rows, cols)?;
    let labels: Option<Vec<u64>> = groups.map(|g| g.into_iter().map(u64::from).collect());
    let fit = selector
        .fit(&x, y, labels.as_deref(), (0..x.cols).collect())
        .map_err(js_error)?;
    Ok(Value::Object(vec![
        ("kind".to_string(), Value::String(fit.kind.to_string())),
        (
            "support".to_string(),
            Value::Array(fit.mask.iter().map(|b| Value::Bool(*b)).collect()),
        ),
        (
            "scores".to_string(),
            Value::Array(
                fit.scores
                    .iter()
                    .map(|v| core::variable_selection::number_value(*v))
                    .collect(),
            ),
        ),
        ("details".to_string(), fit.details),
    ])
    .to_json())
}
