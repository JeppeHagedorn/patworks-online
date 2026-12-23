//! Bindings for process monitoring: `BatchMonitor`, `ResidualControlChart`,
//! `kalmanFilter` and `alignMeasurements` (patworks-core's `batch_monitor`,
//! `control_chart`, `kalman` and `align`). Results with many parts cross as
//! JSON text (non-finite numbers as null; `web/patworks.js` restores NaN);
//! matrices go in as flat row-major `Float64Array`s.

use super::{js_error, matrix_of, whole, JsError};
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::Mat;
use std::rc::Rc;
use wasm_bindgen::prelude::*;

#[inline(never)]
fn numbers(values: &[f64]) -> Value {
    Value::Array(values.iter().map(|v| Value::Number(*v)).collect())
}

#[inline(never)]
fn counts(values: &[usize]) -> Value {
    Value::Array(values.iter().map(|v| Value::Number(*v as f64)).collect())
}

#[inline(never)]
fn flags(values: &[bool]) -> Value {
    Value::Array(values.iter().map(|v| Value::Bool(*v)).collect())
}

#[inline(never)]
fn texts<S: AsRef<str>>(values: &[S]) -> Value {
    Value::Array(
        values
            .iter()
            .map(|v| Value::String(v.as_ref().to_string()))
            .collect(),
    )
}

#[inline(never)]
fn object(members: Vec<(&str, Value)>) -> String {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
    .to_json()
}

fn invalid(message: &str) -> JsError {
    js_error(core::Error::new(
        "patworks:monitoring:InvalidInput",
        message.to_string(),
    ))
}

// ------------------------------------------------------------ BatchMonitor

#[allow(clippy::too_many_arguments)]
fn monitor_options(
    num_components: f64,
    num_bins: f64,
    confidence: f64,
    pseudo_count: f64,
    psi_threshold: f64,
    mean_shift_threshold: f64,
    resubstitution: bool,
) -> Result<core::batch_monitor::BatchMonitorOptions, JsError> {
    let options = core::batch_monitor::BatchMonitorOptions {
        num_components: whole("NumComponents", num_components, 1)?,
        num_bins: whole("NumBins", num_bins, 2)?,
        confidence,
        pseudo_count,
        psi_threshold,
        mean_shift_threshold,
        limit_method: if resubstitution {
            core::batch_monitor::LimitMethod::Resubstitution
        } else {
            core::batch_monitor::LimitMethod::CrossValidated
        },
    };
    options.check().map_err(js_error)?;
    Ok(options)
}

#[cfg(feature = "start")]
/// Check BatchMonitor's options as its constructor does. `steps_json`: the
/// steps, when they are plain ones ("[]" otherwise: `resolveChainSteps`).
#[wasm_bindgen(js_name = checkBatchMonitorOptions)]
#[allow(clippy::too_many_arguments)]
pub fn check_batch_monitor_options(
    steps_json: &str,
    num_components: f64,
    num_bins: f64,
    confidence: f64,
    pseudo_count: f64,
    psi_threshold: f64,
    mean_shift_threshold: f64,
) -> Result<(), JsError> {
    monitor_options(
        num_components,
        num_bins,
        confidence,
        pseudo_count,
        psi_threshold,
        mean_shift_threshold,
        false,
    )?;
    let steps = Value::parse(steps_json).map_err(js_error)?;
    core::pipeline::Preprocessing::from_json(&steps)
        .map(|_| ())
        .map_err(js_error)
}

fn report_json(r: &core::batch_monitor::BatchReport) -> String {
    object(vec![
        ("samples", Value::Number(r.samples as f64)),
        (
            "referenceSamples",
            Value::Number(r.reference_samples as f64),
        ),
        ("q", numbers(&r.q)),
        ("t2", numbers(&r.t2)),
        ("definedT2", Value::Bool(r.defined_t2)),
        ("qExceeded", flags(&r.q_exceeded)),
        ("t2Exceeded", flags(&r.t2_exceeded)),
        ("qLimit", Value::Number(r.q_limit)),
        ("t2Limit", Value::Number(r.t2_limit)),
        ("psi", numbers(&r.psi)),
        (
            "batchBinCounts",
            Value::Array(r.batch_bin_counts.iter().map(|c| counts(c)).collect()),
        ),
        ("psiFlag", Value::Bool(r.psi_flag)),
        ("standardizedMeanShift", numbers(&r.standardized_mean_shift)),
        ("meanShiftFlag", Value::Bool(r.mean_shift_flag)),
    ])
}

#[cfg(feature = "extra")]
/// A fitted `patworks.monitoring.BatchMonitor`.
#[wasm_bindgen]
pub struct BatchMonitorModel(Rc<core::batch_monitor::BatchMonitor>);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl BatchMonitorModel {
    /// Fit on the calibration rows. `axis` empty for none; `steps_json` a
    /// JSON list of preprocessing steps ("[]" for none); `groups`,
    /// `nuisance` and `shapes` as `SupervisedPreprocessor.fitGrouped` takes
    /// them.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        steps_json: &str,
        x: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        num_components: f64,
        num_bins: f64,
        confidence: f64,
        pseudo_count: f64,
        psi_threshold: f64,
        mean_shift_threshold: f64,
        resubstitution: bool,
        groups: &[u32],
        nuisance: Vec<f64>,
        shapes: &[u32],
    ) -> Result<BatchMonitorModel, JsError> {
        let options = monitor_options(
            num_components,
            num_bins,
            confidence,
            pseudo_count,
            psi_threshold,
            mean_shift_threshold,
            resubstitution,
        )?;
        let axis = if axis.is_empty() { None } else { Some(axis) };
        core::batch_monitor::BatchMonitor::fit_after(
            &options,
            &crate::orthogonal::chain_of(steps_json, nuisance, shapes)?,
            &matrix_of(x, rows, cols)?,
            axis,
            crate::orthogonal::groups_of(groups).as_deref(),
        )
        .map(|m| BatchMonitorModel(Rc::new(m)))
        .map_err(js_error)
    }

    /// Everything learnt at fit, as JSON (bin edges without the outer
    /// -Inf and Inf).
    pub fn summary(&self) -> String {
        let m = &self.0;
        object(vec![
            (
                "numComponents",
                Value::Number(m.model.components.rows as f64),
            ),
            ("numSamples", Value::Number(m.num_samples as f64)),
            ("numFeaturesIn", Value::Number(m.num_features_in as f64)),
            (
                "numModelFeatures",
                Value::Number(m.num_model_features as f64),
            ),
            ("referenceMean", numbers(&m.reference_mean)),
            ("referenceScale", numbers(&m.reference_scale)),
            (
                "binEdges",
                Value::Array(
                    m.bin_edges
                        .iter()
                        .map(|e| numbers(&e[1..e.len() - 1]))
                        .collect(),
                ),
            ),
            (
                "referenceBinCounts",
                Value::Array(m.reference_bin_counts.iter().map(|c| counts(c)).collect()),
            ),
            ("calibrationQ", numbers(&m.calibration_q)),
            ("calibrationT2", numbers(&m.calibration_t2)),
            ("limitQ", numbers(&m.limit_q)),
            ("limitT2", numbers(&m.limit_t2)),
            ("qLimit", Value::Number(m.q_limit)),
            ("t2Limit", Value::Number(m.t2_limit)),
            ("definedT2", Value::Bool(m.defined_t2)),
            ("thresholdMethod", Value::String(m.threshold_method.clone())),
            ("axis", numbers(&m.axis)),
            ("explainedVariance", numbers(&m.model.variances)),
            ("warnings", texts(&m.warnings)),
        ])
    }

    /// The report of a new batch, as JSON; `groups` a code per row as those
    /// of the fit, or empty.
    pub fn compare(&self, x: &[f64], rows: f64, groups: &[u32]) -> Result<String, JsError> {
        let x = matrix_of(x, rows, self.0.num_features_in as f64)?;
        self.0
            .compare_grouped(&x, crate::orthogonal::groups_of(groups).as_deref())
            .map(|r| report_json(&r))
            .map_err(js_error)
    }

    /// Start a stream of new rows (shares the fitted monitor).
    pub fn stream(&self) -> BatchMonitorStream {
        BatchMonitorStream {
            state: self.0.stream(),
            monitor: Rc::clone(&self.0),
        }
    }
}

#[cfg(feature = "extra")]
/// New rows of one batch, one at a time.
#[wasm_bindgen]
pub struct BatchMonitorStream {
    monitor: Rc<core::batch_monitor::BatchMonitor>,
    state: core::batch_monitor::MonitorStream,
}

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl BatchMonitorStream {
    /// One raw row and its group code (or none): [index, q, t2, qExceeded,
    /// t2Exceeded].
    pub fn push(&mut self, row: &[f64], group: &[u32]) -> Result<Vec<f64>, JsError> {
        let group = group.first().map(|g| *g as usize);
        let r = self
            .state
            .push(&self.monitor, row, group)
            .map_err(js_error)?;
        Ok(vec![
            r.index as f64,
            r.q,
            r.t2,
            f64::from(u8::from(r.q_exceeded)),
            f64::from(u8::from(r.t2_exceeded)),
        ])
    }

    /// The batch-level statistics of the rows so far, as JSON
    /// (O(bins + variables): the stream keeps no rows).
    pub fn summary(&self) -> String {
        let s = self.state.summary(&self.monitor);
        object(vec![
            ("samples", Value::Number(s.samples as f64)),
            (
                "referenceSamples",
                Value::Number(s.reference_samples as f64),
            ),
            ("qExceededCount", Value::Number(s.q_exceeded_count as f64)),
            ("t2ExceededCount", Value::Number(s.t2_exceeded_count as f64)),
            ("psi", numbers(&s.psi)),
            (
                "batchBinCounts",
                Value::Array(s.batch_bin_counts.iter().map(|c| counts(c)).collect()),
            ),
            ("psiFlag", Value::Bool(s.psi_flag)),
            ("standardizedMeanShift", numbers(&s.standardized_mean_shift)),
            ("meanShiftFlag", Value::Bool(s.mean_shift_flag)),
        ])
    }
}

// ----------------------------------------------------- ResidualControlChart

fn chart_options(
    lambda: f64,
    limit: f64,
    allowance: f64,
    decision: f64,
) -> Result<core::control_chart::ChartOptions, JsError> {
    let options = core::control_chart::ChartOptions {
        lambda,
        limit_multiplier: limit,
        allowance,
        decision_interval: decision,
    };
    options.check().map_err(js_error)?;
    Ok(options)
}

#[cfg(feature = "start")]
/// Check ResidualControlChart's options as its constructor does.
#[wasm_bindgen(js_name = checkChartOptions)]
pub fn check_chart_options(
    lambda: f64,
    limit: f64,
    allowance: f64,
    decision: f64,
) -> Result<(), JsError> {
    chart_options(lambda, limit, allowance, decision).map(|_| ())
}

#[cfg(feature = "start")]
/// A fitted `patworks.monitoring.ResidualControlChart` and its state.
#[wasm_bindgen]
pub struct ResidualChart(core::control_chart::ResidualControlChart);

#[cfg(feature = "start")]
#[wasm_bindgen]
impl ResidualChart {
    /// `target` empty for the reference means.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        reference: &[f64],
        rows: f64,
        cols: f64,
        target: &[f64],
        has_target: bool,
        lambda: f64,
        limit: f64,
        allowance: f64,
        decision: f64,
    ) -> Result<ResidualChart, JsError> {
        let options = chart_options(lambda, limit, allowance, decision)?;
        let target = if has_target { Some(target) } else { None };
        core::control_chart::ResidualControlChart::fit(
            options,
            &matrix_of(reference, rows, cols)?,
            target,
        )
        .map(ResidualChart)
        .map_err(js_error)
    }

    /// A copy (MATLAB's value semantics: update returns a new chart).
    pub fn fork(&self) -> ResidualChart {
        ResidualChart(self.0.clone())
    }

    /// Chart new rows and keep the state; the chart values as JSON.
    pub fn update(&mut self, residuals: &[f64], rows: f64) -> Result<String, JsError> {
        let x = matrix_of(residuals, rows, self.0.responses() as f64)?;
        let r = self.0.update(&x).map_err(js_error)?;
        Ok(object(vec![
            ("rows", Value::Number(r.rows as f64)),
            ("responses", Value::Number(r.responses as f64)),
            ("row", counts(&r.row)),
            ("residual", numbers(&r.residual)),
            ("available", flags(&r.available)),
            ("ewma", numbers(&r.ewma)),
            ("lowerLimit", numbers(&r.lower_limit)),
            ("upperLimit", numbers(&r.upper_limit)),
            ("cusumPositive", numbers(&r.cusum_positive)),
            ("cusumNegative", numbers(&r.cusum_negative)),
            ("ewmaAlarm", flags(&r.ewma_alarm)),
            ("cusumAlarm", flags(&r.cusum_alarm)),
            ("validCount", counts(&r.valid_count)),
        ]))
    }

    /// The fitted values and the state, as JSON.
    pub fn state(&self) -> String {
        let c = &self.0;
        object(vec![
            ("target", numbers(&c.target)),
            ("referenceScale", numbers(&c.reference_scale)),
            ("calibrationCount", counts(&c.calibration_count)),
            ("validCount", counts(&c.valid_count)),
            ("rowsSeen", Value::Number(c.rows_seen as f64)),
        ])
    }

    #[wasm_bindgen(getter)]
    pub fn responses(&self) -> usize {
        self.0.responses()
    }
}

// ------------------------------------------------------------------ Kalman

/// A matrix argument: `kind` 0 a matrix, 1 a function evaluated by the
/// caller at every step.
fn model_input(
    a: &[f64],
    rows: f64,
    cols: f64,
    kind: u8,
) -> Result<core::kalman::ModelInput<'static>, JsError> {
    Ok(if kind == 1 {
        core::kalman::ModelInput::Deferred
    } else {
        core::kalman::ModelInput::Matrix(matrix_of(a, rows, cols)?)
    })
}

#[cfg(feature = "start")]
/// `patworks.monitoring.kalmanFilter` stepped from JavaScript.
#[wasm_bindgen]
pub struct KalmanRunner(core::kalman::KalmanRun);

#[cfg(feature = "start")]
#[wasm_bindgen]
impl KalmanRunner {
    /// Check the inputs (PATworks' checks and order) and start. `times`
    /// is used when `timed`; `initial_time` when `has_initial`.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare(
        z: &[f64],
        z_rows: f64,
        z_cols: f64,
        f: &[f64],
        f_rows: f64,
        f_cols: f64,
        f_kind: u8,
        h: &[f64],
        h_rows: f64,
        h_cols: f64,
        q: &[f64],
        q_rows: f64,
        q_cols: f64,
        q_kind: u8,
        r: &[f64],
        r_rows: f64,
        r_cols: f64,
        x0: &[f64],
        p0: &[f64],
        p_rows: f64,
        p_cols: f64,
        times: &[f64],
        timed: bool,
        initial_time: f64,
        has_initial: bool,
        tolerance: f64,
    ) -> Result<KalmanRunner, JsError> {
        let options = core::kalman::KalmanOptions {
            tolerance,
            times: if timed { Some(times) } else { None },
            initial_time: if has_initial {
                Some(initial_time)
            } else {
                None
            },
        };
        core::kalman::KalmanRun::prepare(
            &matrix_of(z, z_rows, z_cols)?,
            &model_input(f, f_rows, f_cols, f_kind)?,
            &matrix_of(h, h_rows, h_cols)?,
            &model_input(q, q_rows, q_cols, q_kind)?,
            &matrix_of(r, r_rows, r_cols)?,
            x0,
            &matrix_of(p0, p_rows, p_cols)?,
            &options,
        )
        .map(KalmanRunner)
        .map_err(js_error)
    }

    /// The interval of row `k` checked by `prepare` (NaN without times).
    pub fn interval(&self, k: usize) -> f64 {
        self.0.intervals.as_ref().map_or(f64::NAN, |d| d[k])
    }

    /// The interval to a new row at time `t` (streaming), checked.
    #[wasm_bindgen(js_name = intervalTo)]
    pub fn interval_to(&self, t: f64) -> Result<f64, JsError> {
        self.0.interval_to(t).map_err(js_error)
    }

    /// One row. `f`/`q` empty with rows 0 for the constant matrices; `time`
    /// NaN without times. Returns [prior state (n), prior covariance (n x
    /// n), state, covariance, innovation (m), innovation covariance (m x m),
    /// gain (n x m), updated], matrices row-major.
    #[allow(clippy::too_many_arguments)]
    pub fn step(
        &mut self,
        z: &[f64],
        dt: f64,
        f: &[f64],
        f_rows: f64,
        f_cols: f64,
        q: &[f64],
        q_rows: f64,
        q_cols: f64,
        time: f64,
    ) -> Result<Vec<f64>, JsError> {
        let fm = if f_rows == 0.0 {
            None
        } else {
            Some(matrix_of(f, f_rows, f_cols)?)
        };
        let qm = if q_rows == 0.0 {
            None
        } else {
            Some(matrix_of(q, q_rows, q_cols)?)
        };
        let time = if time.is_nan() { None } else { Some(time) };
        let s = self
            .0
            .step(z, dt, fm.as_ref(), qm.as_ref(), time)
            .map_err(js_error)?;
        let mut out = s.prior_state;
        out.extend(&s.prior_covariance.data);
        out.extend(&s.state);
        out.extend(&s.covariance.data);
        out.extend(&s.innovation);
        out.extend(&s.innovation_covariance.data);
        out.extend(&s.gain.data);
        out.push(f64::from(u8::from(s.updated)));
        Ok(out)
    }

    #[wasm_bindgen(getter)]
    pub fn states(&self) -> usize {
        self.0.filter.states()
    }

    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> usize {
        self.0.filter.channels()
    }

    /// The current estimate (the final state after the last row).
    #[wasm_bindgen(getter)]
    pub fn state(&self) -> Vec<f64> {
        self.0.filter.state.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn covariance(&self) -> Vec<f64> {
        self.0.filter.covariance.data.clone()
    }

    /// The time of the current estimate (NaN without times).
    #[wasm_bindgen(getter)]
    pub fn time(&self) -> f64 {
        self.0.time.unwrap_or(f64::NAN)
    }
}

// ------------------------------------------------------- alignMeasurements

fn text_list(value: &Value, key: &str) -> Result<Option<Vec<String>>, JsError> {
    match value.get_ci(key) {
        None => Ok(None),
        Some(v) => v
            .as_array()
            .ok_or_else(|| invalid(&format!("{key} must be a list.")))?
            .iter()
            .map(|s| {
                s.as_str()
                    .map(String::from)
                    .ok_or_else(|| invalid(&format!("{key} must hold text.")))
            })
            .collect::<Result<Vec<_>, _>>()
            .map(Some),
    }
}

#[cfg(feature = "extra")]
/// The result of `alignMeasurements`: JSON, and the averaged values.
#[wasm_bindgen]
pub struct AlignOutput {
    json: String,
    averaged: Vec<f64>,
}

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl AlignOutput {
    #[wasm_bindgen(getter)]
    pub fn json(&self) -> String {
        self.json.clone()
    }

    /// Samples x value columns, row-major (empty without values).
    #[wasm_bindgen(getter)]
    pub fn averaged(&self) -> Vec<f64> {
        self.averaged.clone()
    }
}

#[cfg(feature = "extra")]
/// `patworks.monitoring.alignMeasurements` on the internal time axis.
/// `text` is JSON with scanRun, scanId, sampleRun, sampleId and, when
/// present, role and predictionRun. `present` flags the optional columns:
/// 1 exposures, 2 excluded, 4 sequence, 8 available, 16 role, 32 value,
/// 64 prediction times, 128 values.
#[wasm_bindgen(js_name = alignMeasurements)]
#[allow(clippy::too_many_arguments)]
pub fn align_measurements(
    text: &str,
    scan_time: &[f64],
    exposure_start: &[f64],
    exposure_end: &[f64],
    excluded: &[u8],
    sequence: &[f64],
    sample_time: &[f64],
    available: &[f64],
    sample_value: &[f64],
    prediction_time: &[f64],
    present: u32,
    values: &[f64],
    value_cols: f64,
    lag: f64,
    window: f64,
    aggregation: &str,
    min_scans: f64,
    min_coverage: f64,
    causal: bool,
) -> Result<AlignOutput, JsError> {
    use core::align::{Aggregation, AlignOptions, Samples, Scans};
    let has = |bit: u32| present & bit != 0;
    let parsed = Value::parse(text).map_err(js_error)?;
    let list = |key: &str| -> Result<Vec<String>, JsError> {
        text_list(&parsed, key)?.ok_or_else(|| invalid(&format!("{key} is missing.")))
    };
    let scans = Scans {
        run: list("scanRun")?,
        id: list("scanId")?,
        time: scan_time.to_vec(),
        exposure: has(1).then(|| (exposure_start.to_vec(), exposure_end.to_vec())),
        excluded: has(2).then(|| excluded.iter().map(|v| *v != 0).collect()),
        sequence: has(4).then(|| sequence.to_vec()),
    };
    let samples = Samples {
        run: list("sampleRun")?,
        id: list("sampleId")?,
        time: sample_time.to_vec(),
        available: has(8).then(|| available.to_vec()),
        role: if has(16) { Some(list("role")?) } else { None },
        value: has(32).then(|| sample_value.to_vec()),
    };
    let lengths_ok = scans.run.len() == scans.time.len()
        && scans.id.len() == scans.time.len()
        && samples.run.len() == samples.time.len()
        && samples.id.len() == samples.time.len();
    if !lengths_ok {
        return Err(invalid("Every column needs one value per row."));
    }
    let values = if has(128) {
        let cols = whole("value columns", value_cols, 1)?;
        Some(matrix_of(
            values,
            (values.len() / cols) as f64,
            cols as f64,
        )?)
    } else {
        None
    };
    let options = AlignOptions {
        lag,
        window,
        aggregation: if aggregation == "overlap" {
            Aggregation::Overlap
        } else {
            Aggregation::Mean
        },
        min_scans: whole("MinScans", min_scans, 1)?,
        min_coverage,
        causal,
        prediction_times: if has(64) {
            Some((list("predictionRun")?, prediction_time.to_vec()))
        } else {
            None
        },
    };
    let r = core::align::align_measurements(&scans, &samples, values.as_ref(), &options)
        .map_err(js_error)?;
    let index = |v: Option<usize>| Value::Number(v.map_or(-1.0, |i| i as f64));
    let mut members = vec![
        ("correctedTime", numbers(&r.corrected_time)),
        ("windowStart", numbers(&r.window_start)),
        ("windowEnd", numbers(&r.window_end)),
        ("numScans", counts(&r.num_scans)),
        ("coverage", numbers(&r.coverage)),
        ("adequate", flags(&r.adequate)),
        ("status", texts(&r.status)),
        ("reason", texts(&r.reason)),
        (
            "audit",
            Value::Array(
                r.audit
                    .iter()
                    .map(|a| {
                        Value::Array(vec![
                            Value::Number(a.sample as f64),
                            index(a.scan),
                            Value::Bool(a.included),
                            Value::Number(a.weight),
                            Value::Number(a.overlap),
                            Value::String(a.note.clone()),
                        ])
                    })
                    .collect(),
            ),
        ),
        (
            "weights",
            Value::Array(
                r.weights
                    .iter()
                    .map(|(i, j, w)| numbers(&[*i as f64, *j as f64, *w]))
                    .collect(),
            ),
        ),
    ];
    if let (Some(usable), Some(update)) = (&r.usable_from, &r.update_status) {
        members.push(("usableFrom", numbers(usable)));
        members.push(("updateStatus", texts(update)));
    }
    if let Some(availability) = &r.availability {
        members.push((
            "availability",
            Value::Array(
                availability
                    .iter()
                    .map(|a| {
                        Value::Array(vec![
                            Value::String(a.run.clone()),
                            index(a.scan),
                            Value::Number(a.time),
                            counts(&a.available),
                            counts(&a.pending),
                            index(a.latest),
                            Value::Number(a.latest_value),
                        ])
                    })
                    .collect(),
            ),
        ));
    }
    Ok(AlignOutput {
        json: object(members),
        averaged: r.averaged.map_or_else(Vec::new, |m: Mat| m.data),
    })
}
