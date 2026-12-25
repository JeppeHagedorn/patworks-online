//! Bindings for normalizationReport, GroupCenter and FittedImputer
//! (`patworks_core::preprocess::normalization`, `patworks_core::fitted_scalers`),
//! in the extras module. The scaler pipeline steps themselves need no
//! binding: they are preprocessing steps (`Preprocessor`, `resolveSteps`).
//! Options arrive checked by `web/patworks.js` and are checked again here.

use super::{js_error, matrix_of, whole, JsError};
use patworks_core::fitted_scalers::{
    FittedGroupCenter, FittedImputer, GroupCenter, GroupLabels, ImputerOptions,
};
use patworks_core::json::Value;
use patworks_core::pipeline::Preprocessing;
use patworks_core::preprocess::normalization::{report_after, report_for_steps, Report, Reported};
use patworks_core::smoothers::{step_name, Smoother};
use wasm_bindgen::prelude::*;

fn parse(text: &str) -> Result<Value, JsError> {
    Value::parse(text).map_err(js_error)
}

fn axis_of(axis: &[f64]) -> Option<&[f64]> {
    (!axis.is_empty()).then_some(axis)
}

/// The report of one step of a preprocessing chain (see
/// `normalization::report_for_steps`). Divisors, band sets and the
/// normalised scans as typed arrays (NaN kept); the text columns as JSON.
#[wasm_bindgen]
pub struct NormalizationReport {
    report: Report,
    axis: Option<Vec<f64>>,
    kept: Vec<usize>,
}

#[wasm_bindgen]
impl NormalizationReport {
    /// `steps_json`: the chain; fitted on `calibration` (rows x cols, with
    /// `calibration_axis`, empty for none); the scans `x` (rows x cols, `axis`)
    /// carried through the steps before `step` (0-based).
    #[allow(clippy::too_many_arguments)]
    pub fn compute(
        steps_json: &str,
        calibration: &[f64],
        calibration_rows: f64,
        calibration_axis: &[f64],
        x: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        step: f64,
        low: f64,
        high: f64,
    ) -> Result<NormalizationReport, JsError> {
        let calibration = matrix_of(calibration, calibration_rows, cols)?;
        let x = matrix_of(x, rows, cols)?;
        let step = whole("step", step, 0)?;
        let mut steps = parse(steps_json)?;
        let vsn = match &mut steps {
            Value::Array(items) if items.get(step).and_then(step_name) == Some("VSN") => {
                let vsn = Smoother::from_json(&items[step]).map_err(js_error)?;
                items.truncate(step);
                Some(vsn)
            }
            _ => None,
        };
        let steps = Preprocessing::from_json(&steps).map_err(js_error)?;
        let (own_axis, axis) = (axis_of(calibration_axis), axis_of(axis));
        let limits = [low, high];
        let (report, axis, kept) = match &vsn {
            Some(Smoother::Vsn(vsn)) => {
                let reported = Reported::Vsn(vsn);
                report_after(
                    &steps.steps,
                    reported,
                    &calibration,
                    own_axis,
                    &x,
                    axis,
                    limits,
                )
            }
            _ => report_for_steps(&steps, &calibration, own_axis, step, &x, axis, limits),
        }
        .map_err(js_error)?;
        Ok(NormalizationReport { report, axis, kept })
    }

    #[wasm_bindgen(getter, js_name = rawDivisor)]
    pub fn raw_divisor(&self) -> Vec<f64> {
        self.report.raw_divisor.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn divisor(&self) -> Vec<f64> {
        self.report.divisor.clone()
    }

    /// 1-based band set of each scan, 0 for a rejected non-finite scan.
    #[wasm_bindgen(getter, js_name = bandSet)]
    pub fn band_set(&self) -> Vec<u32> {
        self.report.band_set.iter().map(|b| *b as u32).collect()
    }

    /// The normalised scans, row-major (NaN where rejected).
    #[wasm_bindgen(getter)]
    pub fn transformed(&self) -> Vec<f64> {
        self.report.y.data.clone()
    }

    /// CenteredVectorNormalizer's and VSN's amplitude and scaled spread (empty otherwise).
    #[wasm_bindgen(getter)]
    pub fn amplitude(&self) -> Vec<f64> {
        self.report.amplitude.clone().unwrap_or_default()
    }

    #[wasm_bindgen(getter, js_name = scaledSpread)]
    pub fn scaled_spread(&self) -> Vec<f64> {
        self.report.scaled_spread.clone().unwrap_or_default()
    }

    /// The step's input axis (after the steps before it), empty without one.
    #[wasm_bindgen(getter)]
    pub fn axis(&self) -> Vec<f64> {
        self.axis.clone().unwrap_or_default()
    }

    /// `{ method, action: [...], reason: [...], bandSets: [{ indices, weights }],
    /// inputColumns }` (indices of the step's input, 0-based; inputColumns:
    /// the scans' columns the step's input holds).
    pub fn details(&self) -> String {
        let text = |s: &str| Value::String(s.to_string());
        let list = |v: &[usize]| Value::Array(v.iter().map(|x| Value::Number(*x as f64)).collect());
        let sets = self
            .report
            .band_sets
            .iter()
            .map(|b| {
                Value::Object(vec![
                    ("indices".into(), list(&b.indices)),
                    (
                        "weights".into(),
                        b.weights.as_ref().map_or(Value::Null, |w| {
                            Value::Array(w.iter().map(|x| Value::Number(*x)).collect())
                        }),
                    ),
                ])
            })
            .collect();
        Value::Object(vec![
            ("method".into(), text(self.report.method)),
            (
                "action".into(),
                Value::Array(self.report.action.iter().map(|a| text(a)).collect()),
            ),
            (
                "reason".into(),
                Value::Array(self.report.reason.iter().map(|r| text(r)).collect()),
            ),
            ("bandSets".into(), Value::Array(sets)),
            ("inputColumns".into(), list(&self.kept)),
        ])
        .to_json()
    }
}

/// A fitted GroupCenter.
#[wasm_bindgen]
pub struct GroupCenterModel(FittedGroupCenter);

fn labels(json: &str) -> Result<Option<GroupLabels>, JsError> {
    if json.is_empty() {
        return Ok(None);
    }
    GroupLabels::from_json(&parse(json)?)
        .map(Some)
        .map_err(js_error)
}

#[wasm_bindgen]
impl GroupCenterModel {
    /// `options_json`: `{ mode, pooledScale, unseenGroup }`; `labels_json`:
    /// one group label (number or text) per row.
    pub fn fit(
        options_json: &str,
        x: &[f64],
        rows: f64,
        cols: f64,
        labels_json: &str,
    ) -> Result<GroupCenterModel, JsError> {
        let options = GroupCenter::from_json(&parse(options_json)?).map_err(js_error)?;
        let labels = GroupLabels::from_json(&parse(labels_json)?).map_err(js_error)?;
        options
            .fit(&matrix_of(x, rows, cols)?, &labels)
            .map(GroupCenterModel)
            .map_err(js_error)
    }

    /// `labels_json`: the rows' labels, or "" for none.
    pub fn transform(&self, x: &[f64], rows: f64, labels_json: &str) -> Result<Vec<f64>, JsError> {
        let x = matrix_of(x, rows, self.0.centroid.len() as f64)?;
        self.0
            .transform(&x, labels(labels_json)?.as_ref())
            .map(|m| m.data)
            .map_err(js_error)
    }

    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(
        &self,
        y: &[f64],
        rows: f64,
        labels_json: &str,
    ) -> Result<Vec<f64>, JsError> {
        let y = matrix_of(y, rows, self.0.centroid.len() as f64)?;
        self.0
            .inverse_transform(&y, labels(labels_json)?.as_ref())
            .map(|m| m.data)
            .map_err(js_error)
    }

    /// One row per group, row-major.
    #[wasm_bindgen(getter, js_name = groupMeans)]
    pub fn group_means(&self) -> Vec<f64> {
        self.0.group_means.data.clone()
    }

    /// The sorted distinct calibration groups, as JSON.
    #[wasm_bindgen(getter, js_name = groupNames)]
    pub fn group_names(&self) -> String {
        self.0.group_names.to_json().to_json()
    }

    #[wasm_bindgen(getter, js_name = groupCounts)]
    pub fn group_counts(&self) -> Vec<u32> {
        self.0.group_counts.iter().map(|c| *c as u32).collect()
    }

    #[wasm_bindgen(getter)]
    pub fn centroid(&self) -> Vec<f64> {
        self.0.centroid.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn scale(&self) -> Vec<f64> {
        self.0.scale.clone()
    }

    /// The options, resolved, as JSON.
    #[wasm_bindgen(getter)]
    pub fn options(&self) -> String {
        self.0.options.to_json().to_json()
    }
}

/// A fitted FittedImputer.
#[wasm_bindgen]
pub struct ImputerModel(FittedImputer);

#[wasm_bindgen]
impl ImputerModel {
    /// `options_json`: `{ strategy, allMissing, fillValue }`; NaN marks a
    /// missing value; `axis` (empty for none) for "interpolate".
    pub fn fit(
        options_json: &str,
        x: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
    ) -> Result<ImputerModel, JsError> {
        let options = ImputerOptions::from_json(&parse(options_json)?).map_err(js_error)?;
        FittedImputer::fit(&options, &matrix_of(x, rows, cols)?, axis_of(axis))
            .map(ImputerModel)
            .map_err(js_error)
    }

    pub fn transform(&self, x: &[f64], rows: f64, axis: &[f64]) -> Result<Vec<f64>, JsError> {
        let x = matrix_of(x, rows, self.0.columns as f64)?;
        self.0
            .transform(&x, axis_of(axis))
            .map(|m| m.data)
            .map_err(js_error)
    }

    /// The fill value of each column (empty for "interpolate").
    #[wasm_bindgen(getter)]
    pub fn statistics(&self) -> Vec<f64> {
        self.0.statistics.clone()
    }

    #[wasm_bindgen(getter, js_name = missingCounts)]
    pub fn missing_counts(&self) -> Vec<u32> {
        self.0.missing_counts.iter().map(|c| *c as u32).collect()
    }

    /// The options, resolved, as JSON.
    #[wasm_bindgen(getter)]
    pub fn options(&self) -> String {
        self.0.options.to_json().to_json()
    }
}
