//! Bindings for the validation group, part 2 (wave 7):
//! `validation.assessSpectralPrecision` and
//! `validation.propagateSpectralUncertainty`
//! (`patworks_core::{spectral_precision, uncertainty_propagation}`).
//!
//! JSON results write a non-finite number as
//! `{"$f": "NaN" | "Infinity" | "-Infinity"}`; `web/patworks.js` revives it.

use super::{js_error, matrix_of, JsError};
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::spectral_precision::{self as sp, Labels, Model, Study};
use patworks_core::uncertainty_propagation::{self as up, Propagation, PropagationOptions, Stage};
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

fn bad(message: &str) -> JsError {
    js_error(core::Error::new(
        "patworks:validation:Input",
        message.to_string(),
    ))
}

fn parse(text: &str) -> Result<Value, JsError> {
    Value::parse(text).map_err(js_error)
}

/// Non-finite numbers as `{"$f": ...}` objects, for JSON.
fn revive(v: Value) -> Value {
    match v {
        Value::Number(x) if !x.is_finite() => {
            let name = if x.is_nan() {
                "NaN"
            } else if x > 0.0 {
                "Infinity"
            } else {
                "-Infinity"
            };
            Value::Object(vec![("$f".into(), Value::String(name.into()))])
        }
        Value::Array(a) => Value::Array(a.into_iter().map(revive).collect()),
        Value::Object(m) => Value::Object(m.into_iter().map(|(k, v)| (k, revive(v))).collect()),
        other => other,
    }
}

fn texts_of(v: Option<&Value>, n: usize, name: &str) -> Result<Vec<Option<String>>, JsError> {
    let a = v
        .and_then(Value::as_array)
        .ok_or_else(|| bad(&format!("{name} requires one entry per row.")))?;
    if a.len() != n {
        return Err(bad(&format!("{name} requires one entry per row.")));
    }
    Ok(a.iter().map(|x| x.as_str().map(str::to_string)).collect())
}

fn study_of(json: &str, n: usize) -> Result<Study, JsError> {
    let v = parse(json)?;
    let required = |name: &str| -> Result<Vec<String>, JsError> {
        texts_of(v.get_ci(name), n, name)?
            .into_iter()
            .map(|s| s.ok_or_else(|| bad(&format!("{name} requires a nonmissing entry per row."))))
            .collect()
    };
    let mut factors = Vec::new();
    if let Some(f) = v.get_ci("factors") {
        for name in sp::FACTORS {
            if let Some(ids) = f.get_ci(name) {
                factors.push((name.to_string(), texts_of(Some(ids), n, name)?));
            }
        }
    }
    let order = v
        .get_ci("order")
        .and_then(Value::as_f64_vec)
        .ok_or_else(|| bad("order requires one value per row."))?;
    if order.len() != n {
        return Err(bad("order requires one value per row."));
    }
    Ok(Study {
        material: texts_of(v.get_ci("material"), n, "material")?,
        scan_id: required("scanId")?,
        condition: required("condition")?,
        factors,
        order,
        exclusion: required("exclusion")?,
        alignment: v
            .get_ci("alignment")
            .and_then(Value::as_str)
            .unwrap_or("row order")
            .to_string(),
        order_basis: v
            .get_ci("orderBasis")
            .and_then(Value::as_str)
            .unwrap_or("row order")
            .to_string(),
    })
}

fn counts(v: Option<&Value>) -> Result<Vec<usize>, JsError> {
    let list = v
        .and_then(Value::as_f64_vec)
        .ok_or_else(|| bad("Supply the grids as whole numbers."))?;
    list.iter()
        .map(|x| {
            if x.is_finite() && *x >= 1.0 && x.fract() == 0.0 {
                Ok(*x as usize)
            } else {
                Err(js_error(core::Error::new(
                    "MATLAB:validators:mustBePositive",
                    "ScansPerResult and PreparationsPerResult must be positive whole numbers.",
                )))
            }
        })
        .collect()
}

/// 1 for every scan the study uses (no exclusion reason), 0 otherwise.
#[wasm_bindgen(js_name = spectralPrecisionUsed)]
pub fn spectral_precision_used(
    x: &[f64],
    rows: f64,
    cols: f64,
    study_json: &str,
) -> Result<Vec<u8>, JsError> {
    let x = matrix_of(x, rows, cols)?;
    let study = study_of(study_json, x.rows)?;
    Ok(sp::exclusion_reasons(&x, &study)
        .iter()
        .map(|r| r.is_empty() as u8)
        .collect())
}

/// `assessSpectralPrecision`. `model`: "none", "coefficients" (values p x q)
/// or "predictions" (values: one row of q per used scan).
#[wasm_bindgen(js_name = assessSpectralPrecision)]
pub fn assess_spectral_precision(
    x: &[f64],
    rows: f64,
    cols: f64,
    study_json: &str,
    model: &str,
    values: &[f64],
    q: f64,
    options_json: &str,
) -> Result<String, JsError> {
    let x = matrix_of(x, rows, cols)?;
    let o = parse(options_json)?;
    let f = |k: &str| o.get_ci(k).and_then(Value::as_f64).unwrap_or(f64::NAN);
    let cost = o
        .get_ci("cost")
        .and_then(Value::as_f64_vec)
        .unwrap_or_else(|| vec![f64::NAN; 2]);
    if cost.len() != 2 {
        return Err(js_error(core::Error::new(
            "patworks:validation:Cost",
            "Cost must be [NaN NaN] or two positive finite costs [preparation scan].",
        )));
    }
    let seed = f("seed");
    let sims = f("numSimulations");
    let mut options = sp::Options::new(
        &counts(o.get_ci("scansPerResult"))?,
        &counts(o.get_ci("preparationsPerResult"))?,
        o.get_ci("scope")
            .and_then(Value::as_str)
            .unwrap_or("repeatability"),
        f("targetSD"),
        [cost[0], cost[1]],
        if sims.is_finite() && sims >= 0.0 {
            sims as usize
        } else {
            0
        },
        if seed.is_finite() && seed >= 0.0 {
            seed as u32
        } else {
            150
        },
        f("confidence"),
    )
    .map_err(js_error)?;
    options.baseline = o
        .get_ci("baselineCondition")
        .and_then(Value::as_str)
        .map(str::to_string);
    options.spectral_intervals = o
        .get_ci("spectralIntervals")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    options.by_material = o
        .get_ci("byMaterial")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let study = study_of(study_json, x.rows)?;
    let text = |k: &str, d: &str| o.get_ci(k).and_then(Value::as_str).unwrap_or(d).to_string();
    let labels = Labels {
        axis: o
            .get_ci("axis")
            .and_then(Value::as_f64_vec)
            .unwrap_or_default(),
        axis_name: text("axisName", "Variable"),
        axis_units: text("axisUnits", ""),
        units: text("units", "signal units"),
        response_names: o
            .get_ci("responseNames")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        response_units: text("responseUnits", "result units"),
    };
    let q = if q.is_finite() && q >= 0.0 {
        q as usize
    } else {
        0
    };
    let held: Mat;
    let model = match model {
        "none" => Model::None,
        "coefficients" => {
            held = Mat::new(
                if q == 0 { 0 } else { values.len() / q },
                q,
                values.to_vec(),
            )
            .map_err(js_error)?;
            Model::Coefficients(&held)
        }
        "predictions" => {
            held = Mat::new(
                if q == 0 { 0 } else { values.len() / q },
                q,
                values.to_vec(),
            )
            .map_err(js_error)?;
            Model::Predictions(&held)
        }
        _ => return Err(bad("Unknown model kind.")),
    };
    let result = sp::assess(&x, &study, model, &labels, &options).map_err(js_error)?;
    Ok(revive(result).to_json())
}

/// A propagation study: perturbed copies drawn in order, then the summary.
#[wasm_bindgen]
pub struct PropagationPlan {
    plan: Propagation,
    stages: Vec<(Stage, usize)>,
    confidence: f64,
    rows: usize,
}

#[wasm_bindgen]
impl PropagationPlan {
    #[wasm_bindgen(constructor)]
    pub fn new(
        x: &[f64],
        rows: f64,
        cols: f64,
        options_json: &str,
    ) -> Result<PropagationPlan, JsError> {
        let x = matrix_of(x, rows, cols)?;
        let o = parse(options_json)?;
        let f = |k: &str, d: f64| o.get_ci(k).and_then(Value::as_f64).unwrap_or(d);
        let whole = |k: &str, d: f64| -> Result<usize, JsError> {
            let v = f(k, d);
            if v.is_finite() && v >= 0.0 && v.fract() == 0.0 {
                Ok(v as usize)
            } else {
                Err(js_error(core::Error::new(
                    "MATLAB:validators:mustBeInteger",
                    format!("{k} must be a whole number."),
                )))
            }
        };
        let seed = f("seed", 2300.0);
        if !(seed.is_finite() && seed >= 0.0 && seed <= 4294967295.0 && seed.fract() == 0.0) {
            return Err(js_error(core::Error::new(
                "MATLAB:validators:mustBeLessThanOrEqual",
                "seed must be a whole number from 0 to 4294967295.",
            )));
        }
        let options = PropagationOptions {
            noise_sd: o
                .get_ci("noiseSD")
                .and_then(Value::as_f64_vec)
                .unwrap_or_else(|| vec![0.0]),
            shift_sd: f("shiftSD", 0.0),
            offset_sd: f("baselineOffsetSD", 0.0),
            slope_sd: f("baselineSlopeSD", 0.0),
            mult_sd: f("multiplicativeSD", 0.0),
            axis: o
                .get_ci("axis")
                .and_then(Value::as_f64_vec)
                .unwrap_or_default(),
            num_simulations: whole("numSimulations", 500.0)?,
            confidence: f("confidence", 0.95),
            decompose: o
                .get_ci("decomposeVariance")
                .and_then(Value::as_bool)
                .unwrap_or(true),
            seed: seed as u32,
            max_batch_rows: whole("maxBatchRows", 4096.0)?,
        };
        let confidence = options.confidence;
        let plan = Propagation::new(&x, options).map_err(js_error)?;
        let stages = plan.stages();
        Ok(PropagationPlan {
            plan,
            stages,
            confidence,
            rows: x.rows,
        })
    }

    /// The studies in draw order: "total", then the decomposition studies.
    #[wasm_bindgen(getter)]
    pub fn stages(&self) -> Vec<String> {
        self.stages
            .iter()
            .map(|(s, _)| s.name().to_string())
            .collect()
    }

    /// Copies of each study, in the order of `stages`.
    #[wasm_bindgen(getter)]
    pub fn copies(&self) -> Vec<f64> {
        self.stages.iter().map(|(_, b)| *b as f64).collect()
    }

    #[wasm_bindgen(getter, js_name = copiesPerBatch)]
    pub fn copies_per_batch(&self) -> f64 {
        self.plan.copies_per_batch() as f64
    }

    /// The next `count` copies of study `stage`, stacked (count * N rows, row-major).
    pub fn perturbed(&mut self, stage: f64, count: f64) -> Result<Vec<f64>, JsError> {
        Ok(self
            .plan
            .perturbed(stage as usize, count as usize)
            .map_err(js_error)?
            .data)
    }

    /// The summary as JSON. `nominal`: N x q; `draws`: every study's
    /// predictions concatenated in stage order, copy-major (copy c's N x q
    /// block at c N q within its study).
    pub fn summarize(&self, nominal: &[f64], q: f64, draws: &[f64]) -> Result<String, JsError> {
        let q = q as usize;
        let n = self.rows;
        if q == 0
            || nominal.len() != n * q
            || draws.len() != self.stages.iter().map(|(_, b)| b * n * q).sum::<usize>()
        {
            return Err(bad("The predictions do not match the study."));
        }
        let mut parts = Vec::new();
        let mut at = 0;
        for (_, b) in &self.stages {
            parts.push(draws[at..at + b * n * q].to_vec());
            at += b * n * q;
        }
        let s = up::summarize(n, q, nominal, &self.stages, &parts, self.confidence);
        let arr = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        let out = Value::Object(vec![
            ("mean".into(), arr(&s.mean)),
            ("sd".into(), arr(&s.sd)),
            ("bias".into(), arr(&s.bias)),
            ("lower".into(), arr(&s.lower)),
            ("upper".into(), arr(&s.upper)),
            ("noiseSD".into(), arr(&s.components[0])),
            ("shiftSD".into(), arr(&s.components[1])),
            ("baselineSD".into(), arr(&s.components[2])),
            ("multiplicativeSD".into(), arr(&s.components[3])),
            (
                "table".into(),
                Value::Array(s.table.iter().map(|r| arr(r)).collect()),
            ),
        ]);
        Ok(revive(out).to_json())
    }
}
