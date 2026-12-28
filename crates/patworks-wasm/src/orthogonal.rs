//! Bindings of the orthogonal and interference-removal filters (OSC,
//! OPLSFilter, DirectOrthogonalization, EPO, GLSW; extras module): chains
//! holding them fitted with the rows' group codes, their cross-validation,
//! and a filter fitted on its own (several responses) for checks.

use crate::plsfam::SupervisedPreprocessor;
use crate::{js_error, matrix_of, regression_options, whole, CvOutput, JsError};
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::orthogonal::{Filter, FittedFilter};
use patworks_core::preprocess::notes;
use patworks_core::supervised_pipeline::{cross_validate_chain_grouped, Chain};
use patworks_core::Mat;
use std::rc::Rc;
use wasm_bindgen::prelude::*;

fn parse(json: &str) -> Result<Value, JsError> {
    Value::parse(json).map_err(js_error)
}

fn axis_of(axis: &[f64]) -> Option<&[f64]> {
    (!axis.is_empty()).then_some(axis)
}

/// The nuisance matrices passed beside a chain's JSON: `data` holds them
/// one after another (row-major), `shapes` their rows and columns in pairs.
/// A step option `{"$matrix": k}` is the k-th, which any number of steps may
/// name. Passed as numbers, not as JSON, so a block of spectra costs its own
/// size here and no more.
pub(crate) fn nuisance_of(data: Vec<f64>, shapes: &[u32]) -> Result<Vec<Rc<Mat>>, JsError> {
    if !shapes.len().is_multiple_of(2) {
        return Err(js_error(core::Error::new(
            "patworks:arguments:Size",
            "Nuisance shapes come in (rows, cols) pairs.",
        )));
    }
    // One matrix (the usual case): its values, not a copy of them.
    if let [rows, cols] = *shapes {
        return Mat::new(rows as usize, cols as usize, data)
            .map(|m| vec![Rc::new(m)])
            .map_err(js_error);
    }
    let mut out = Vec::with_capacity(shapes.len() / 2);
    let mut at = 0usize;
    for pair in shapes.chunks(2) {
        let (rows, cols) = (pair[0] as usize, pair[1] as usize);
        let len = rows
            .checked_mul(cols)
            .filter(|n| at + n <= data.len())
            .ok_or_else(|| {
                js_error(core::Error::new(
                    "patworks:arguments:Size",
                    "The nuisance matrices hold fewer values than their shapes.",
                ))
            })?;
        let block = data[at..at + len].to_vec();
        out.push(Rc::new(Mat::new(rows, cols, block).map_err(js_error)?));
        at += len;
    }
    if at != data.len() {
        return Err(js_error(core::Error::new(
            "patworks:arguments:Size",
            "The nuisance matrices hold more values than their shapes.",
        )));
    }
    Ok(out)
}

pub(crate) fn chain_of(
    steps_json: &str,
    nuisance: Vec<f64>,
    shapes: &[u32],
) -> Result<Chain, JsError> {
    let matrices = nuisance_of(nuisance, shapes)?;
    Chain::from_json_with(&parse(steps_json)?, &matrices).map_err(js_error)
}

/// Group codes, one per row; an empty array is "no groups". Any other
/// length is refused by the chain (`patworks:preprocessing:SampleIDsSize`).
pub(crate) fn groups_of(groups: &[u32]) -> Option<Vec<usize>> {
    (!groups.is_empty()).then(|| groups.iter().map(|g| *g as usize).collect())
}

#[wasm_bindgen]
impl SupervisedPreprocessor {
    /// Fit a chain on calibration rows and their responses, with a group
    /// code per row (`groups`, empty for none; any other length is
    /// `patworks:preprocessing:SampleIDsSize`: what selectors with a
    /// `GroupField` draw by, and the fitted rows' groups for GLSW
    /// `Mode="grouped"` without `XExternal`) and the filters' nuisance
    /// matrices (`nuisance`, `shapes`: see `nuisance_of`; both empty for
    /// none). `y` holds `responses` values per row (1 when not given).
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
        nuisance: Vec<f64>,
        shapes: &[u32],
        responses: Option<f64>,
    ) -> Result<SupervisedPreprocessor, JsError> {
        let chain = chain_of(steps_json, nuisance, shapes)?;
        let codes = groups_of(groups);
        let x = matrix_of(x, rows, cols)?;
        let (axis, codes) = (axis_of(axis), codes.as_deref());
        let several = responses.map(|q| matrix_of(y, rows, q)).transpose()?;
        let (made, said) = notes::heard(|| match &several {
            Some(y) => chain.fit_transform_several(&x, y, axis, codes),
            None => chain.fit_transform_grouped(&x, y, axis, codes),
        });
        let (fitted, out) = made.map_err(js_error)?;
        Ok(SupervisedPreprocessor {
            fitted,
            transformed: out.data,
            notes: said.into(),
        })
    }

    /// The orthogonal filters' warnings only, as JSON `[{kind, id,
    /// message}]` (what a fit reads; `filters` builds every property).
    #[wasm_bindgen(getter, js_name = filterWarnings)]
    pub fn filter_warnings(&self) -> String {
        Value::Array(
            self.fitted
                .filters
                .iter()
                .flat_map(|f| {
                    f.fitted.warnings.iter().map(|w| {
                        Value::Object(vec![
                            ("kind".to_string(), Value::String(f.fitted.kind.to_string())),
                            ("id".to_string(), Value::String(w.id.to_string())),
                            ("message".to_string(), Value::String(w.message.clone())),
                        ])
                    })
                })
                .collect(),
        )
        .to_json()
    }

    /// What every orthogonal filter learned, as JSON: branch, inputColumns
    /// and inputNames (as in `selectors`) and the fitted properties
    /// (`FittedFilter::to_json`).
    #[wasm_bindgen(getter)]
    pub fn filters(&self) -> String {
        Value::Array(
            self.fitted
                .filters
                .iter()
                .map(|f| {
                    let columns = f.input_columns.iter().map(|c| Value::Number(*c as f64));
                    let branch = f.branch.clone().map_or(Value::Null, Value::String);
                    let mut members = vec![
                        ("branch".to_string(), branch),
                        ("inputColumns".to_string(), Value::Array(columns.collect())),
                        (
                            "inputNames".to_string(),
                            crate::plsfam::names_or_null(&f.input_names),
                        ),
                    ];
                    members.extend(f.fitted.to_json(false).members().iter().cloned());
                    Value::Object(members)
                })
                .collect(),
        )
        .to_json()
    }
}

/// Cross-validate a chain (selector steps, orthogonal filters) followed by
/// `model` ("pls", "pcr" or "mlr"), as `crossValidateModel`: selectors,
/// filters and every step that learns from the data are refitted on each
/// training fold. `groups` holds a group code per row (empty for none; any
/// other length is `patworks:preprocessing:SampleIDsSize`): each fold's
/// selectors and filters see the codes of its training rows only. The
/// filters' nuisance matrices (`nuisance`, `shapes`; both empty for none)
/// reach every fold whole.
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
    nuisance: Vec<f64>,
    shapes: &[u32],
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
    let chain = chain_of(steps_json, nuisance, shapes)?;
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
