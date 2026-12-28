//! Bindings of the prediction-uncertainty and model-comparison tools
//! (extras module): split conformal calibration (`conformal`), detection
//! limits (`lod`), the paired comparison of two models
//! (`paired_comparison`) and the latent-variable bootstrap (`bootstrap`).
//!
//! Results with many fields cross as a [`Packed`]: a JSON tree whose
//! numbers live in a Float64Array (so NaN and infinities cross unchanged):
//! `{"#": i}` is the number `numbers[i]`, `{"v": [offset, length]}` a vector,
//! `{"@": [offset, rows, cols]}` a row-major matrix, `{"@": [offset, rows,
//! cols, pages]}` pages of such matrices and `{"?": [offset, rows, cols]}` a
//! matrix of flags (0 or 1). `web/patworks.js` unpacks them.

use crate::{
    js_error, matrix_of, parse_steps, whole, JsError, MlrModel, PcrModel, Pls2Model, PlsModel,
};
use patworks_core as core;
use patworks_core::pls_algorithms::PlsAlgorithm;
use patworks_core::bootstrap::{
    self, Alignment, BootstrapOptions, IntervalMethod, Jackknife, Kind, ProcrustesMode, Quantity,
    Resample, Template,
};
use patworks_core::conformal::{self, Calibration, Method};
use patworks_core::json::Value;
use patworks_core::lod::{self, Lod, LodModel, LodOptions};
use patworks_core::paired_comparison::{self, Appearance};
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

/// A packed result (see the module notes).
#[wasm_bindgen]
pub struct Packed {
    numbers: Vec<f64>,
    text: String,
}

#[wasm_bindgen]
impl Packed {
    #[wasm_bindgen(getter)]
    pub fn numbers(&self) -> Vec<f64> {
        self.numbers.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn text(&self) -> String {
        self.text.clone()
    }
}

#[derive(Default)]
struct Packer {
    numbers: Vec<f64>,
}

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(
        fields
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn text(s: &str) -> Value {
    Value::String(s.to_string())
}

impl Packer {
    fn offset(&mut self, data: impl IntoIterator<Item = f64>) -> f64 {
        let offset = self.numbers.len();
        self.numbers.extend(data);
        offset as f64
    }
    fn num(&mut self, v: f64) -> Value {
        let o = self.offset([v]);
        obj(vec![("#", Value::Number(o))])
    }
    fn vector(&mut self, data: &[f64]) -> Value {
        let o = self.offset(data.iter().copied());
        obj(vec![(
            "v",
            Value::Array(vec![Value::Number(o), Value::Number(data.len() as f64)]),
        )])
    }
    fn counts(&mut self, data: &[usize]) -> Value {
        let v: Vec<f64> = data.iter().map(|&c| c as f64).collect();
        self.vector(&v)
    }
    fn matrix(&mut self, data: &[f64], rows: usize, cols: usize) -> Value {
        let o = self.offset(data.iter().copied());
        obj(vec![(
            "@",
            Value::Array(vec![
                Value::Number(o),
                Value::Number(rows as f64),
                Value::Number(cols as f64),
            ]),
        )])
    }
    fn pages(&mut self, data: &[f64], rows: usize, cols: usize, pages: usize) -> Value {
        let o = self.offset(data.iter().copied());
        obj(vec![(
            "@",
            Value::Array(vec![
                Value::Number(o),
                Value::Number(rows as f64),
                Value::Number(cols as f64),
                Value::Number(pages as f64),
            ]),
        )])
    }
    fn flags(&mut self, data: &[bool], rows: usize, cols: usize) -> Value {
        let o = self.offset(data.iter().map(|&b| if b { 1.0 } else { 0.0 }));
        obj(vec![(
            "?",
            Value::Array(vec![
                Value::Number(o),
                Value::Number(rows as f64),
                Value::Number(cols as f64),
            ]),
        )])
    }
    fn finish(self, tree: Value) -> Packed {
        Packed {
            numbers: self.numbers,
            text: tree.to_json(),
        }
    }
}

fn codes(values: &[u32]) -> Option<Vec<usize>> {
    (!values.is_empty()).then(|| values.iter().map(|&c| c as usize).collect())
}

fn invalid(id: &'static str, message: &str) -> JsError {
    js_error(core::Error::new(id, message))
}

// ------------------------------------------------------------------ conformal

/// `makeSplits(n, Method="holdout", TestFraction, Seed, Groups)`: 1 for the
/// calibration (test) rows, 0 for the proper-training rows. `groups`: a
/// 0-based code per row in order of first appearance, or empty.
#[wasm_bindgen(js_name = conformalHoldout)]
pub fn conformal_holdout(
    n: f64,
    fraction: f64,
    seed: f64,
    groups: &[u32],
) -> Result<Vec<u8>, JsError> {
    let n = whole("rows", n, 0)?;
    let seed = whole("Seed", seed, 0)?;
    if seed > u32::MAX as usize {
        return Err(invalid(
            "MATLAB:validators:mustBeLessThanOrEqual",
            "Seed must be at most 4294967295.",
        ));
    }
    let groups = codes(groups);
    let (_, test) =
        conformal::holdout_split(n, fraction, seed as u32, groups.as_deref()).map_err(js_error)?;
    let mut mask = vec![0u8; n];
    for r in test {
        mask[r] = 1;
    }
    Ok(mask)
}

/// The calibration of a split conformal model (`fitCalibration` after the
/// point model's predictions).
#[wasm_bindgen]
pub struct ConformalCalibration(Calibration);

#[wasm_bindgen]
impl ConformalCalibration {
    /// `method` "marginal" or "joint"; responses row-major with `q` columns;
    /// `groups` a 0-based code per calibration row, or empty.
    #[wasm_bindgen(constructor)]
    pub fn new(
        method: &str,
        y_train: &[f64],
        y_cal: &[f64],
        predicted: &[f64],
        q: f64,
        groups: &[u32],
    ) -> Result<ConformalCalibration, JsError> {
        let q = whole("responses", q, 1)?;
        let method = Method::parse(method).map_err(js_error)?;
        let shape = |v: &[f64]| matrix_of(v, (v.len() / q) as f64, q as f64);
        if !y_train.len().is_multiple_of(q)
            || !y_cal.len().is_multiple_of(q)
            || predicted.len() != y_cal.len()
        {
            return Err(invalid(
                "patworks:regression:ConformalPrediction",
                "The point estimator must return a finite real numeric samples-by-targets matrix.",
            ));
        }
        let groups = codes(groups);
        conformal::calibrate(
            method,
            &shape(y_train)?,
            &shape(y_cal)?,
            &shape(predicted)?,
            groups.as_deref(),
        )
        .map(ConformalCalibration)
        .map_err(js_error)
    }

    /// Sorted scores, row-major (count x columns).
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.scores.data.clone()
    }
    #[wasm_bindgen(getter, js_name = scoreColumns)]
    pub fn score_columns(&self) -> usize {
        self.0.scores.cols
    }
    #[wasm_bindgen(getter)]
    pub fn count(&self) -> usize {
        self.0.count
    }
    #[wasm_bindgen(getter)]
    pub fn grouped(&self) -> bool {
        self.0.grouped
    }
    #[wasm_bindgen(getter)]
    pub fn scale(&self) -> Vec<f64> {
        self.0.scale.clone()
    }

    /// `[rank, unbounded, quantiles..., widths...]` at `coverage`.
    pub fn quantile(&self, coverage: f64) -> Result<Vec<f64>, JsError> {
        let q = self.0.quantile(coverage).map_err(js_error)?;
        let mut out = vec![q.rank as f64, if q.unbounded { 1.0 } else { 0.0 }];
        out.extend(&q.quantiles);
        out.extend(&q.widths);
        Ok(out)
    }
}

// ------------------------------------------------------------------ limit of detection

fn lod_options(json: &str) -> Result<LodOptions, JsError> {
    let value = Value::parse(json).map_err(js_error)?;
    let mut o = LodOptions::default();
    let num = |key: &str| value.get_ci(key).and_then(Value::as_f64);
    // null: derive k from alpha and beta (as_f64 would read null as NaN).
    if let Some(v) = value.get_ci("multiplier") {
        o.multiplier = match v {
            Value::Null => None,
            other => other.as_f64(),
        };
    }
    if let Some(v) = num("alpha") {
        o.alpha = v;
    }
    if let Some(v) = num("beta") {
        o.beta = v;
    }
    if let Some(v) = num("loqFactor") {
        o.loq_factor = v;
    }
    o.spectral_variance = num("spectralVariance");
    o.response_variance = match value.get_ci("responseVariance") {
        Some(Value::Array(list)) => list.iter().map(Value::as_f64).collect(),
        other => other.and_then(Value::as_f64).map(|v| vec![v]),
    };
    o.legacy = value
        .get_ci("legacy")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(o)
}

#[allow(clippy::too_many_arguments)]
fn run_lod(
    model: LodModel,
    z: &[f64],
    rows: f64,
    cols: f64,
    y: &Mat,
    responses: &[usize],
    options_json: &str,
    blank: &[f64],
    blank_rows: f64,
    cv: &[f64],
    test_y: &[f64],
    test_pred: &[f64],
    has_test: bool,
) -> Result<Vec<Lod>, JsError> {
    let z = matrix_of(z, rows, cols)?;
    let mut o = lod_options(options_json)?;
    let blank_rows = whole("blank rows", blank_rows, 0)?;
    if blank_rows > 0 {
        o.blank = Some(matrix_of(blank, blank_rows as f64, cols)?);
    }
    if !cv.is_empty() {
        o.cv_predictions = Some(cv.to_vec());
    }
    if has_test {
        o.test = Some((test_y.to_vec(), test_pred.to_vec()));
    }
    lod::limits_of_detection(model, &z, y, responses, &o).map_err(js_error)
}

fn lod_tree(r: &Lod, p: &mut Packer) -> Value {
    obj(vec![
        ("lodMin", p.num(r.lod_min)),
        ("lodMax", p.num(r.lod_max)),
        ("loqMin", p.num(r.loq_min)),
        ("loqMax", p.num(r.loq_max)),
        ("pseudounivariateLod", p.num(r.pseudounivariate_lod)),
        ("pseudounivariateLoq", p.num(r.pseudounivariate_loq)),
        (
            "testPseudounivariateLod",
            p.num(r.test_pseudounivariate_lod),
        ),
        ("h0Min", p.num(r.h0_min)),
        ("h0Max", p.num(r.h0_max)),
        ("pseudoH0", p.num(r.pseudo_h0)),
        ("testPseudoH0", p.num(r.test_pseudo_h0)),
        ("sensitivity", p.num(r.sensitivity)),
        ("analyticalSensitivity", p.num(r.analytical_sensitivity)),
        ("spectralVariance", p.num(r.spectral_variance)),
        ("responseVariance", p.num(r.response_variance)),
        ("pseudoVariance", p.num(r.pseudo_variance)),
        ("pseudoSlope", p.num(r.pseudo_slope)),
        ("defined", Value::Bool(r.defined)),
        ("reason", text(r.reason)),
        (
            "numCalibrationSamples",
            Value::Number(r.num_calibration_samples as f64),
        ),
        (
            "numModelVariables",
            Value::Number(r.num_model_variables as f64),
        ),
        ("geometryRank", Value::Number(r.geometry_rank as f64)),
        ("multiplier", p.num(r.multiplier)),
        ("leverage", p.vector(&r.leverage)),
        ("spectralVarianceSource", text(r.spectral_variance_source)),
        ("responseVarianceSource", text(r.response_variance_source)),
    ])
}

macro_rules! lod_binding {
    ($model:ident, $variant:ident) => {
        #[wasm_bindgen]
        impl $model {
            /// `limitOfDetection` of this model on its calibration spectra `z`
            /// (after the preprocessing) and references `y`; options as JSON
            /// (`multiplier` (null: from alpha and beta), `alpha`, `beta`,
            /// `loqFactor`, `spectralVariance`, `responseVariance`, `legacy`);
            /// blank spectra (preprocessed, `blank_rows` rows; 0 for none),
            /// cross-validated predictions (empty for none), a test set's
            /// references and predictions (`has_test`).
            #[wasm_bindgen(js_name = limitOfDetection)]
            #[allow(clippy::too_many_arguments)]
            pub fn limit_of_detection(
                &self,
                z: &[f64],
                rows: f64,
                cols: f64,
                y: &[f64],
                options_json: &str,
                blank: &[f64],
                blank_rows: f64,
                cv: &[f64],
                test_y: &[f64],
                test_pred: &[f64],
                has_test: bool,
            ) -> Result<Packed, JsError> {
                let limits = run_lod(
                    LodModel::$variant(&self.0),
                    z,
                    rows,
                    cols,
                    &matrix_of(y, y.len() as f64, 1.0)?,
                    &[0],
                    options_json,
                    blank,
                    blank_rows,
                    cv,
                    test_y,
                    test_pred,
                    has_test,
                )?;
                let mut p = Packer::default();
                let tree = lod_tree(&limits[0], &mut p);
                Ok(p.finish(tree))
            }
        }
    };
}

lod_binding!(PlsModel, Pls);
lod_binding!(PcrModel, Pcr);
lod_binding!(MlrModel, Mlr);

#[wasm_bindgen]
impl Pls2Model {
    /// As `PlsModel.limitOfDetection`, a list with one result for each of
    /// `responses` (places from 0). `y`, `cv`, `test_y` and `test_pred` have
    /// a column for every response of the model, row by row; the option
    /// `responseVariance` is a number, or a list with one for each of them.
    #[wasm_bindgen(js_name = limitsOfDetection)]
    #[allow(clippy::too_many_arguments)]
    pub fn limits_of_detection(
        &self,
        z: &[f64],
        rows: f64,
        y: &[f64],
        responses: &[u32],
        options_json: &str,
        blank: &[f64],
        blank_rows: f64,
        cv: &[f64],
        test_y: &[f64],
        test_pred: &[f64],
        has_test: bool,
    ) -> Result<Packed, JsError> {
        let responses: Vec<usize> = responses.iter().map(|&k| k as usize).collect();
        let limits = run_lod(
            LodModel::Pls2(&self.0),
            z,
            rows,
            self.0.num_features() as f64,
            &matrix_of(y, rows, self.0.num_responses() as f64)?,
            &responses,
            options_json,
            blank,
            blank_rows,
            cv,
            test_y,
            test_pred,
            has_test,
        )?;
        let mut p = Packer::default();
        let tree = Value::Array(limits.iter().map(|r| lod_tree(r, &mut p)).collect());
        Ok(p.finish(tree))
    }
}

// ------------------------------------------------------------------ paired comparison

fn appearances(
    samples: &[u32],
    observed: &[f64],
    a: &[f64],
    b: &[f64],
    weights: &[f64],
) -> Result<Vec<Appearance>, JsError> {
    let n = samples.len();
    if observed.len() != n || a.len() != n || b.len() != n || weights.len() != n {
        return Err(invalid(
            "patworks:metrics:PairAlignment",
            "Expected one value per appearance.",
        ));
    }
    Ok((0..n)
        .map(|i| Appearance {
            sample: samples[i] as usize,
            observed: observed[i],
            prediction_a: a[i],
            prediction_b: b[i],
            weight: weights[i],
        })
        .collect())
}

/// `groupSummary` of pairedModelComparison: 18 numbers per group:
/// appearances, uniqueSamples, pairs, missingPairs, zeroWeightPairs,
/// weightSum, then A and B of RMSE, MAE, bias, SEP, Syx and slope.
#[wasm_bindgen(js_name = pairedSummary)]
pub fn paired_summary(
    samples: &[u32],
    observed: &[f64],
    a: &[f64],
    b: &[f64],
    weights: &[f64],
    groups: &[u32],
    count: f64,
) -> Result<Vec<f64>, JsError> {
    let entries = appearances(samples, observed, a, b, weights)?;
    let groups: Vec<usize> = groups.iter().map(|&g| g as usize).collect();
    let rows = paired_comparison::group_summary(&entries, &groups, whole("groups", count, 0)?)
        .map_err(js_error)?;
    let mut out = Vec::with_capacity(rows.len() * 18);
    for r in rows {
        out.extend([
            r.appearances as f64,
            r.unique_samples as f64,
            r.pairs as f64,
            r.missing_pairs as f64,
            r.zero_weight_pairs as f64,
            r.weight_sum,
            r.rmse[0],
            r.rmse[1],
            r.mae[0],
            r.mae[1],
            r.bias[0],
            r.bias[1],
            r.sep[0],
            r.sep[1],
            r.syx[0],
            r.syx[1],
            r.slope[0],
            r.slope[1],
        ]);
    }
    Ok(out)
}

/// `pairedIntervals`: for DeltaRMSE, DeltaMAE and DeltaBias in turn,
/// `[lower, upper, clusters, validReplicates]`. `clusters` is the 0-based
/// unit of each appearance in sorted order of the unit labels.
#[wasm_bindgen(js_name = pairedIntervals)]
#[allow(clippy::too_many_arguments)]
pub fn paired_intervals(
    samples: &[u32],
    observed: &[f64],
    a: &[f64],
    b: &[f64],
    weights: &[f64],
    clusters: &[u32],
    count: f64,
    num_bootstraps: f64,
    confidence: f64,
    seed: f64,
    estimates: &[f64],
) -> Result<Vec<f64>, JsError> {
    let entries = appearances(samples, observed, a, b, weights)?;
    let clusters: Vec<usize> = clusters.iter().map(|&g| g as usize).collect();
    let seed = whole("Seed", seed, 0)?;
    if seed > u32::MAX as usize || estimates.len() != 3 {
        return Err(invalid(
            "MATLAB:validators:mustBeLessThanOrEqual",
            "Seed must be at most 4294967295.",
        ));
    }
    let rows = paired_comparison::paired_intervals(
        &entries,
        &clusters,
        whole("units", count, 0)?,
        whole("NumBootstraps", num_bootstraps, 0)?,
        confidence,
        seed as u32,
        [estimates[0], estimates[1], estimates[2]],
    )
    .map_err(js_error)?;
    Ok(rows
        .iter()
        .flat_map(|r| {
            [
                r.lower,
                r.upper,
                r.clusters as f64,
                r.valid_replicates as f64,
            ]
        })
        .collect())
}

// ------------------------------------------------------------------ bootstrap

/// The largest MaxMemoryMB in WebAssembly (`MAX_BOOTSTRAP_MEMORY_MB` in patworks.js).
const MAX_MEMORY_MB: f64 = 3072.0;

fn bootstrap_options(json: &str) -> Result<BootstrapOptions, JsError> {
    let value = Value::parse(json).map_err(js_error)?;
    let mut o = BootstrapOptions::default();
    let num = |key: &str| value.get_ci(key).and_then(Value::as_f64);
    let string = |key: &str| value.get_ci(key).and_then(Value::as_str);
    let flag = |key: &str| value.get_ci(key).and_then(Value::as_bool);
    if let Some(v) = num("numBootstraps") {
        // Refused, not saturated, above 2^32 - 1 (usize on wasm32).
        if v > u32::MAX as f64 {
            return Err(invalid(
                "MATLAB:validators:mustBeLessThanOrEqual",
                "NumBootstraps must be at most 4294967295.",
            ));
        }
        o.num_bootstraps = whole("NumBootstraps", v, 0)?;
    }
    if let Some(v) = num("confidence") {
        o.confidence = v;
    }
    if let Some(v) = string("method") {
        o.method = IntervalMethod::parse(v).map_err(js_error)?;
    }
    if let Some(v) = string("resample") {
        o.resample = Resample::parse(v).map_err(js_error)?;
    }
    if let Some(v) = value.get_ci("groups").and_then(Value::as_f64_vec) {
        o.groups = Some(v.into_iter().map(|c| c as usize).collect());
    }
    if let Some(v) = num("blockLength") {
        o.block_length = Some(whole("BlockLength", v, 0)?);
    }
    if let Some(list) = value.get_ci("quantities").and_then(Value::as_array) {
        let q = list
            .iter()
            .map(|v| {
                v.as_str()
                    .ok_or_else(|| {
                        core::Error::new(
                            "patworks:modelSelection:Quantities",
                            "Quantities must be names.",
                        )
                    })
                    .and_then(Quantity::parse)
            })
            .collect::<Result<Vec<_>, _>>()
            .map_err(js_error)?;
        o.quantities = Some(q);
    }
    if let Some(v) = string("alignment") {
        o.alignment = Alignment::parse(v).map_err(js_error)?;
    }
    if let Some(v) = string("procrustesMode") {
        o.procrustes_mode = ProcrustesMode::parse(v).map_err(js_error)?;
    }
    if let Some(v) = flag("allowReflection") {
        o.allow_reflection = v;
    }
    if let Some(v) = string("jackknife") {
        o.jackknife = Jackknife::parse(v).map_err(js_error)?;
    }
    if let Some(v) = flag("keepBootstraps") {
        o.keep_bootstraps = v;
    }
    if let Some(v) = num("seed") {
        let s = whole("Seed", v, 0)?;
        if s > u32::MAX as usize {
            return Err(invalid(
                "MATLAB:validators:mustBeLessThanOrEqual",
                "Seed must be at most 4294967295.",
            ));
        }
        o.seed = s as u32;
    }
    if let Some(v) = num("maxMemoryMB") {
        // wasm32 addresses 4 GiB in all; the engine, the data and the result
        // need room beside the replicate arrays (web/patworks.js says the same).
        if v > MAX_MEMORY_MB {
            return Err(invalid(
                "patworks:modelSelection:MemoryLimit",
                "MaxMemoryMB exceeds what the WebAssembly engine can address (at most 3072 MB).",
            ));
        }
        o.max_memory_mb = v;
    }
    if let Some(v) = num("extraComponents") {
        o.extra_components = whole("ExtraComponents", v, 0)?;
    }
    Ok(o)
}

/// `algorithm` among the bootstrap's options: that of the template's PLS.
fn algorithm_of(json: &str) -> Result<PlsAlgorithm, JsError> {
    let value = Value::parse(json).map_err(js_error)?;
    let name = value.get_ci("algorithm").and_then(Value::as_str);
    name.map_or(Ok(PlsAlgorithm::Ikpls1), PlsAlgorithm::parse)
        .map_err(js_error)
}

fn pack_block(p: &mut Packer, block: &bootstrap::Block) -> Value {
    let (r, c) = (block.rows, block.cols);
    let mut fields = vec![
        ("original", p.matrix(&block.original, r, c)),
        ("lower", p.matrix(&block.lower, r, c)),
        ("upper", p.matrix(&block.upper, r, c)),
        (
            "simultaneousLower",
            p.matrix(&block.simultaneous_lower, r, c),
        ),
        (
            "simultaneousUpper",
            p.matrix(&block.simultaneous_upper, r, c),
        ),
        (
            "simultaneousCriticalValue",
            p.vector(&block.simultaneous_critical_value),
        ),
        ("mean", p.matrix(&block.mean, r, c)),
        (
            "standardDeviation",
            p.matrix(&block.standard_deviation, r, c),
        ),
        ("bias", p.matrix(&block.bias, r, c)),
        ("biasCorrection", p.matrix(&block.bias_correction, r, c)),
        ("acceleration", p.matrix(&block.acceleration, r, c)),
        ("validCounts", p.matrix(&block.valid_counts, r, c)),
        ("jackknifeCounts", p.matrix(&block.jackknife_counts, r, c)),
        ("lowerProbability", p.matrix(&block.lower_probability, r, c)),
        ("upperProbability", p.matrix(&block.upper_probability, r, c)),
        (
            "biasCorrectionClipped",
            p.flags(&block.bias_correction_clipped, r, c),
        ),
        (
            "degenerateJackknife",
            p.flags(&block.degenerate_jackknife, r, c),
        ),
        (
            "insufficientJackknife",
            p.flags(&block.insufficient_jackknife, r, c),
        ),
        (
            "singularBcaCorrection",
            p.flags(&block.singular_bca_correction, r, c),
        ),
    ];
    if let Some((count, data)) = &block.bootstraps {
        fields.push(("bootstraps", p.pages(data, r, c, *count)));
    }
    if let Some((count, data)) = &block.jackknife_estimates {
        fields.push(("jackknifeEstimates", p.pages(data, r, c, *count)));
    }
    obj(fields)
}

fn index_lists(p: &mut Packer, lists: &[Vec<usize>]) -> Value {
    Value::Array(lists.iter().map(|l| p.counts(l)).collect())
}

/// `bootstrapPLS` (`kind` "pls") or `bootstrapPCA` ("pca") of the raw
/// spectra `x` with the preprocessing `steps_json`; `y` the responses
/// (PLS; of several row by row), `axis` (empty for none), `query` new spectra (`query_rows` rows,
/// 0 for none); options as JSON (see `bootstrap_options`).
#[wasm_bindgen(js_name = latentBootstrap)]
#[allow(clippy::too_many_arguments)]
pub fn latent_bootstrap(
    kind: &str,
    steps_json: &str,
    x: &[f64],
    rows: f64,
    cols: f64,
    y: &[f64],
    axis: &[f64],
    components: f64,
    scale: bool,
    options_json: &str,
    query: &[f64],
    query_rows: f64,
) -> Result<Packed, JsError> {
    let preprocessing = parse_steps(steps_json)?;
    latent_bootstrap_with(
        kind,
        preprocessing,
        None,
        x,
        rows,
        cols,
        y,
        axis,
        components,
        scale,
        options_json,
        query,
        query_rows,
        None,
    )
}

/// `latentBootstrap` with the preprocessing as a chain (`chain_json`, as
/// `SupervisedPreprocessor.fitGrouped` takes it: orthogonal filters and
/// smoothers with plain steps, their nuisance matrices in `nuisance` /
/// `shapes`) refitted in every replicate with the replicate's responses
/// and the group codes of its rows (`groups`, empty for none);
/// `query_groups` those of the query's rows, in the same coding.
#[wasm_bindgen(js_name = latentBootstrapChain)]
#[allow(clippy::too_many_arguments)]
pub fn latent_bootstrap_chain(
    kind: &str,
    chain_json: &str,
    x: &[f64],
    rows: f64,
    cols: f64,
    y: &[f64],
    axis: &[f64],
    components: f64,
    scale: bool,
    options_json: &str,
    query: &[f64],
    query_rows: f64,
    groups: &[u32],
    nuisance: Vec<f64>,
    shapes: &[u32],
    query_groups: &[u32],
) -> Result<Packed, JsError> {
    let chain = crate::orthogonal::chain_of(chain_json, nuisance, shapes)?;
    let groups = crate::orthogonal::groups_of(groups);
    latent_bootstrap_with(
        kind,
        core::pipeline::Preprocessing::new(Vec::new()),
        Some((chain, groups)),
        x,
        rows,
        cols,
        y,
        axis,
        components,
        scale,
        options_json,
        query,
        query_rows,
        crate::orthogonal::groups_of(query_groups),
    )
}

#[allow(clippy::too_many_arguments)]
fn latent_bootstrap_with(
    kind: &str,
    preprocessing: core::pipeline::Preprocessing,
    chain: Option<(core::supervised_pipeline::Chain, Option<Vec<usize>>)>,
    x: &[f64],
    rows: f64,
    cols: f64,
    y: &[f64],
    axis: &[f64],
    components: f64,
    scale: bool,
    options_json: &str,
    query: &[f64],
    query_rows: f64,
    query_groups: Option<Vec<usize>>,
) -> Result<Packed, JsError> {
    let kind = match kind {
        "pls" => Kind::Pls,
        "pca" => Kind::Pca,
        _ => {
            return Err(invalid(
                "patworks:modelSelection:Template",
                "The template must end in the corresponding native PCA or PLS class.",
            ))
        }
    };
    let template = Template {
        kind,
        preprocessing,
        components: whole("NumComponents", components, 1)?,
        scale,
        algorithm: algorithm_of(options_json)?,
    };
    let x = matrix_of(x, rows, cols)?;
    let mut options = bootstrap_options(options_json)?;
    options.address_limit_mb = Some(MAX_MEMORY_MB);
    options.query_groups = query_groups;
    let query_rows = whole("QueryX rows", query_rows, 0)?;
    if query_rows > 0 {
        options.query_x =
            Some(Mat::new(query_rows, query.len() / query_rows, query.to_vec()).map_err(js_error)?);
    }
    if kind == Kind::Pls {
        options.extra_components = 0;
    }
    let axis = (!axis.is_empty()).then_some(axis);
    let chain = chain.as_ref().map(|(c, groups)| (c, groups.as_deref()));
    let r = if kind == Kind::Pls {
        // As many responses as `y` has values for a row; what is no whole
        // number of them is refused as responses of another length.
        let q = (y.len() / x.rows.max(1)).max(1);
        let y = Mat {
            rows: if y.len() % q == 0 { y.len() / q } else { 0 },
            cols: q,
            data: y.to_vec(),
        };
        bootstrap::run_latent_bootstrap_several(&template, chain, &x, &y, axis, &options)
    } else {
        match chain {
            None => bootstrap::run_latent_bootstrap(&template, &x, None, axis, &options),
            Some((chain, groups)) => bootstrap::run_latent_bootstrap_chain(
                &template, chain, groups, &x, None, axis, &options,
            ),
        }
    }
    .map_err(js_error)?;

    let mut p = Packer::default();
    let k = r.num_components;
    let mut fields: Vec<(&str, Value)> = vec![
        (
            "type",
            text(if r.kind == Kind::Pls { "PLS" } else { "PCA" }),
        ),
        ("numComponents", Value::Number(k as f64)),
        ("numBootstraps", Value::Number(r.num_bootstraps as f64)),
        ("numValid", Value::Number(r.num_valid as f64)),
        ("numFailed", Value::Number(r.num_failed as f64)),
        ("confidence", p.num(r.confidence)),
        ("requestedMethod", text(r.requested_method.name())),
        ("method", text(r.method.name())),
        ("methodFallback", text(r.method_fallback)),
        ("resample", text(r.resample.name())),
        ("numGroups", Value::Number(r.num_groups as f64)),
        (
            "blockLength",
            r.block_length
                .map_or(Value::Null, |l| Value::Number(l as f64)),
        ),
        ("seed", Value::Number(r.seed as f64)),
        ("randomGenerator", text("mt19937ar")),
        ("resampleIndices", index_lists(&mut p, &r.resample_indices)),
        ("alignment", text(r.alignment.name())),
        ("procrustesMode", text(r.procrustes_mode.name())),
        ("allowReflection", Value::Bool(r.allow_reflection)),
        ("extraComponents", Value::Number(r.extra_components as f64)),
        (
            "quantities",
            Value::Array(r.quantities.iter().map(|q| text(q.name())).collect()),
        ),
        ("keptColumns", p.counts(&r.kept_columns)),
        // Not null after a step that computes features: keptColumns is empty.
        (
            "featureNames",
            crate::plsfam::names_or_null(&r.feature_names),
        ),
        (
            "jackknife",
            obj(vec![
                ("used", Value::Bool(r.jackknife_used)),
                ("numFits", Value::Number(r.jackknife_num_fits as f64)),
                ("numFailed", Value::Number(r.jackknife_num_failed as f64)),
                ("indices", index_lists(&mut p, &r.jackknife_indices)),
            ]),
        ),
        ("varianceExplained", p.vector(&r.variance_explained)),
        (
            "warnings",
            Value::Array(r.warnings.iter().map(|w| text(w)).collect()),
        ),
        ("estimatedArrayMiB", p.num(r.estimated_array_mib)),
    ];
    let d = &r.diagnostics;
    let flat = |f: &dyn Fn(&bootstrap::ReplicateDiagnostics) -> Vec<f64>| {
        d.iter().flat_map(f).collect::<Vec<f64>>()
    };
    let diagnostics = obj(vec![
        (
            "success",
            p.flags(&d.iter().map(|x| x.success).collect::<Vec<_>>(), d.len(), 1),
        ),
        (
            "errorIdentifiers",
            Value::Array(d.iter().map(|x| text(&x.error_identifier)).collect()),
        ),
        (
            "messages",
            Value::Array(d.iter().map(|x| text(&x.message)).collect()),
        ),
        (
            "rotationMagnitude",
            p.vector(&flat(&|x| vec![x.rotation_magnitude])),
        ),
        (
            "componentsAvailable",
            p.vector(&flat(&|x| vec![x.components_available])),
        ),
        (
            "reflection",
            p.flags(
                &d.iter().map(|x| x.reflection).collect::<Vec<_>>(),
                d.len(),
                1,
            ),
        ),
        (
            "rotationDeterminant",
            p.vector(&flat(&|x| vec![x.rotation_determinant])),
        ),
        (
            "alignmentObjectiveBefore",
            p.vector(&flat(&|x| vec![x.alignment_objective_before])),
        ),
        (
            "alignmentObjectiveAfter",
            p.vector(&flat(&|x| vec![x.alignment_objective_after])),
        ),
        (
            "correlationsBefore",
            p.matrix(&flat(&|x| x.correlations_before.clone()), d.len(), k),
        ),
        (
            "correlationsAfter",
            p.matrix(&flat(&|x| x.correlations_after.clone()), d.len(), k),
        ),
    ]);
    fields.push(("diagnostics", diagnostics));
    for (q, block) in &r.blocks {
        let key = match q {
            Quantity::Loadings => "loadings",
            Quantity::Weights => "weights",
            Quantity::Reg => "regressionCoefficients",
            Quantity::Vip => "vip",
            Quantity::Scores => "scores",
        };
        fields.push((key, pack_block(&mut p, block)));
    }
    if let Some(s) = &r.score_extras {
        fields.push((
            "inclusionReplicateCounts",
            p.counts(&s.inclusion_replicate_counts),
        ));
        fields.push((
            "scoreGlobalLimits",
            obj(vec![
                ("lower", p.vector(&s.global_lower)),
                ("upper", p.vector(&s.global_upper)),
                ("counts", p.vector(&s.global_counts)),
                ("method", text("pooled-percentile")),
            ]),
        ));
        fields.push((
            "scoreAsymptoticLimits",
            obj(vec![
                ("lower", p.vector(&s.asymptotic_lower)),
                ("upper", p.vector(&s.asymptotic_upper)),
                ("method", text("t-scaled score reference limits")),
            ]),
        ));
    }
    if let Some(o) = &r.oob {
        let mut oob = vec![
            ("mean", p.vector(&o.mean)),
            ("median", p.vector(&o.median)),
            ("lower", p.vector(&o.lower)),
            ("upper", p.vector(&o.upper)),
            ("residuals", p.vector(&o.residuals)),
            ("counts", p.counts(&o.counts)),
            ("rmse", p.num(o.rmse)),
        ];
        if o.rmse_per_response.len() > 1 {
            oob.push(("rmsePerResponse", p.vector(&o.rmse_per_response)));
        }
        fields.push(("oobPrediction", obj(oob)));
    }
    if let Some(q) = &r.query {
        fields.push((
            "queryPrediction",
            obj(vec![
                ("nominal", p.vector(&q.nominal)),
                ("bootstrapMean", p.vector(&q.bootstrap_mean)),
                ("lower", p.vector(&q.lower)),
                ("upper", p.vector(&q.upper)),
                ("confidence", p.num(q.confidence)),
                ("method", text("jackknife-plus-after-bootstrap")),
            ]),
        ));
    }
    Ok(p.finish(obj(fields)))
}
