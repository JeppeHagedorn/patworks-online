//! Bindings for `patworks_core::method_performance`: the numbers of
//! `assessMethodPerformance`, one condition per call. The results are JSON
//! with PATworks' names in camelCase; a number that cannot be formed is null.
//!
//! Labels come as JSON, one per row, null where one is missing.

use super::{num, object};
use crate::{js_error, whole, JsError};
use patworks_core::json::Value;
use patworks_core::method_performance::{
    self as mp, Agreement, AgreementOptions, Level, PrecisionOptions,
};
use patworks_core::spectral_precision::FACTORS;
use patworks_core::Error;
use wasm_bindgen::prelude::*;

fn unfit(message: String) -> JsError {
    js_error(Error::new("patworks:validation:Input", message))
}

fn one_each(name: &str, rows: usize, given: usize) -> Result<(), JsError> {
    if given == rows {
        return Ok(());
    }
    Err(unfit(format!(
        "{name} has {given} entries for {rows} rows."
    )))
}

fn labels_of<'a>(v: &'a Value, name: &str, rows: usize) -> Result<Vec<Option<&'a str>>, JsError> {
    let list = v.as_array().unwrap_or_default();
    one_each(name, rows, list.len())?;
    Ok(list.iter().map(Value::as_str).collect())
}

/// The independent units: "" where none was named.
fn units_of(text: &str) -> Result<Option<Value>, JsError> {
    (!text.is_empty())
        .then(|| Value::parse(text).map_err(js_error))
        .transpose()
}

/// The factors of a study, `{ Preparation: [...], Day: [...] }`.
fn factors_of(
    study: &Value,
    rows: usize,
) -> Result<Vec<(&'static str, Vec<Option<&str>>)>, JsError> {
    FACTORS
        .into_iter()
        .filter_map(|name| Some((name, study.get_ci(name)?)))
        .map(|(name, ids)| Ok((name, labels_of(ids, name, rows)?)))
        .collect()
}

fn text(s: &str) -> Value {
    Value::String(s.to_string())
}

fn table<T>(rows: &[T], row: impl Fn(&T) -> Vec<(&'static str, Value)>) -> Value {
    let named = |r| {
        row(r)
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect()
    };
    Value::Array(rows.iter().map(|r| Value::Object(named(r))).collect())
}

fn agreement_row(a: &Agreement) -> Vec<(&'static str, Value)> {
    vec![
        ("reports", num(a.reports as f64)),
        ("levels", num(a.levels as f64)),
        ("bias", num(a.bias)),
        ("rmse", num(a.rmse)),
        ("slope", num(a.slope)),
        ("intercept", num(a.intercept)),
        ("slopeLower", num(a.slope_interval[0])),
        ("slopeUpper", num(a.slope_interval[1])),
        ("interceptLower", num(a.intercept_interval[0])),
        ("interceptUpper", num(a.intercept_interval[1])),
        ("demingSlope", num(a.deming_slope)),
        ("demingIntercept", num(a.deming_intercept)),
        ("maxDeparture", num(a.max_departure)),
        ("lackOfFitF", num(a.lack_of_fit_f)),
        ("lackOfFitP", num(a.lack_of_fit_p)),
    ]
}

fn level_row(l: &Level) -> Vec<(&'static str, Value)> {
    vec![
        ("reference", num(l.reference)),
        ("attemptedReports", num(l.attempted_reports as f64)),
        ("missingPairs", num(l.missing_pairs as f64)),
        ("reports", num(l.reports as f64)),
        ("independentUnits", num(l.independent_units)),
        ("bias", num(l.bias)),
        ("biasLower", num(l.bias_interval[0])),
        ("biasUpper", num(l.bias_interval[1])),
        ("recoveryPercent", num(l.recovery_percent)),
        ("rmse", num(l.rmse)),
        ("sd", num(l.sd)),
        ("rsdPercent", num(l.rsd_percent)),
        ("futureLower", num(l.future_interval[0])),
        ("futureUpper", num(l.future_interval[1])),
        ("fractionWithinLimit", num(l.fraction_within_limit)),
        ("departure", num(l.departure)),
    ]
}

/// `agreementStudy` of one row per report: `{ agreement: [one row], levels }`.
#[wasm_bindgen(js_name = performanceAgreement)]
pub fn performance_agreement(
    reference: &[f64],
    result: &[f64],
    units: &str,
    confidence: f64,
    coverage: f64,
    error_limit: f64,
    variance_ratio: f64,
) -> Result<String, JsError> {
    one_each("result", reference.len(), result.len())?;
    let units = units_of(units)?;
    let units = units
        .as_ref()
        .map(|u| labels_of(u, "units", reference.len()))
        .transpose()?;
    let options = AgreementOptions {
        confidence,
        coverage,
        error_limit,
        variance_ratio,
    };
    let (fit, levels) = mp::agreement_study(reference, result, units.as_deref(), &options);
    Ok(object(vec![
        ("agreement", table(&[fit], agreement_row)),
        ("levels", table(&levels, level_row)),
    ]))
}

/// `signalEvidence`: `{ sensitivity: [one row], signalResponse }`. `reference`
/// and `signal`: the reports with the role validation or low-level; `blanks`
/// and `units`: the signals of the blanks and what they come from.
#[wasm_bindgen(js_name = performanceSignals)]
pub fn performance_signals(
    reference: &[f64],
    signal: &[f64],
    blanks: &[f64],
    units: &str,
) -> Result<String, JsError> {
    one_each("signal", reference.len(), signal.len())?;
    let units = units_of(units)?;
    let units = units
        .as_ref()
        .map(|u| labels_of(u, "units", blanks.len()))
        .transpose()?;
    let evidence = mp::signal_evidence(reference, signal, blanks, units.as_deref());
    let response = table(&evidence.response, |r| {
        vec![
            ("reference", num(r.reference)),
            ("reports", num(r.reports as f64)),
            ("meanSignal", num(r.mean_signal)),
            ("signalSD", num(r.signal_sd)),
            ("adjacentSlope", num(r.adjacent_slope)),
        ]
    });
    let sensitivity = table(&[evidence], |s| {
        vec![
            ("standards", num(s.standards as f64)),
            ("levels", num(s.levels as f64)),
            ("slope", num(s.slope)),
            ("blanks", num(s.blanks as f64)),
            ("blankSD", num(s.blank_sd)),
            ("estimatedDL", num(s.detection_limit)),
            ("estimatedQL", num(s.quantitation_limit)),
        ]
    });
    Ok(object(vec![
        ("sensitivity", sensitivity),
        ("signalResponse", response),
    ]))
}

/// `precisionStudy` of one row per scan: `{ components, precision, notes }`.
/// `study`: `{ Level: [...], Preparation: [...], ... }`, the labels of the
/// common material and of every factor there is.
#[wasm_bindgen(js_name = performancePrecision)]
pub fn performance_precision(
    result: &[f64],
    study: &str,
    scans_per_result: f64,
    num_simulations: f64,
    seed: f64,
    confidence: f64,
) -> Result<String, JsError> {
    let study = Value::parse(study).map_err(js_error)?;
    let level = study.get_ci("Level").unwrap_or(&Value::Null);
    let level = labels_of(level, "Level", result.len())?;
    let options = PrecisionOptions {
        scans_per_result: whole("scansPerResult", scans_per_result, 1)?,
        num_simulations: whole("numSimulations", num_simulations, 0)?,
        seed: whole("seed", seed, 0)? as u32,
        confidence,
    };
    let factors = factors_of(&study, result.len())?;
    let p = mp::precision_study(result, &level, &factors, &options);
    let components = table(&p.components, |c| {
        vec![
            ("source", text(&c.source)),
            ("groups", num(c.groups as f64)),
            ("variance", num(c.variance)),
            ("sd", num(c.variance.sqrt())),
            ("lower", num(c.interval[0])),
            ("upper", num(c.interval[1])),
        ]
    });
    let precision = table(&p.scopes, |s| {
        vec![
            ("scope", text(s.scope)),
            ("sd", num(s.sd)),
            ("lower", num(s.interval[0])),
            ("upper", num(s.interval[1])),
            ("reason", text(s.reason)),
        ]
    });
    Ok(object(vec![
        ("components", components),
        ("precision", precision),
        (
            "notes",
            Value::Array(p.notes.iter().map(|n| text(n)).collect()),
        ),
    ]))
}

/// The sentence of the warning `patworks:validation:NestedIdentity` for the
/// factors of a study (as in `performancePrecision`), "" for none.
#[wasm_bindgen(js_name = performanceReusedIdentity)]
pub fn performance_reused_identity(study: &str, rows: usize) -> Result<String, JsError> {
    let study = Value::parse(study).map_err(js_error)?;
    let factors = factors_of(&study, rows)?;
    Ok(mp::reused_identity(&factors).unwrap_or_default())
}

/// The SDs on either side of a mean that hold this share of a normal
/// distribution (1.96 for 0.95).
#[wasm_bindgen(js_name = performanceCoverageFactor)]
pub fn performance_coverage_factor(coverage: f64) -> f64 {
    mp::coverage_factor(coverage)
}
