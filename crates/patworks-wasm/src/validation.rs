//! Bindings for the validation group (wave 7): `challengeModel` and
//! `compareChallenges`, `metrics.{spectralDistance, detectionPerformance,
//! pairedClassifierComparison}`, `diagnostics.{modelContributions,
//! plsInnerRelations}` and `outliers.mccvOutlierMap`
//! (`patworks_core::{challenge, spectral_distance, detection,
//! classifier_comparison, contributions, mccv_outliers}`).
//!
//! Large numeric results cross as a [`ValidationOut`] (numbers as f64, so NaN
//! and infinities cross unchanged; byte codes; a JSON text), laid out as each
//! function documents. JSON results write a non-finite number as
//! `{"$f": "NaN" | "Infinity" | "-Infinity"}`; `web/patworks.js` revives it.

use super::classification::PlsdaModel;
use super::{js_error, matrix_of, regression_options, whole, JsError, PcrModel, Pls2Model, PlsModel};
use patworks_core as core;
use patworks_core::challenge::{ChallengeOptions, ChallengeStudy, Criterion, ProcedureInput};
use patworks_core::json::Value;
use patworks_core::outliers::Latent;
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

/// A packed result (layout: see the function that made it).
#[wasm_bindgen]
pub struct ValidationOut {
    numbers: Vec<f64>,
    codes: Vec<u8>,
    text: String,
}

#[wasm_bindgen]
impl ValidationOut {
    #[wasm_bindgen(getter)]
    pub fn numbers(&self) -> Vec<f64> {
        self.numbers.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn codes(&self) -> Vec<u8> {
        self.codes.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn text(&self) -> String {
        self.text.clone()
    }
}

fn num(v: f64) -> Value {
    if v.is_finite() {
        Value::Number(v)
    } else {
        let name = if v.is_nan() {
            "NaN"
        } else if v > 0.0 {
            "Infinity"
        } else {
            "-Infinity"
        };
        Value::Object(vec![("$f".into(), Value::String(name.into()))])
    }
}

fn count(v: usize) -> Value {
    Value::Number(v as f64)
}

fn text(s: &str) -> Value {
    Value::String(s.to_string())
}

fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| num(*x)).collect())
}

fn texts(v: &[String]) -> Value {
    Value::Array(v.iter().map(|s| text(s)).collect())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn invalid(message: &str) -> core::Error {
    core::Error::new("patworks:validation:InvalidRequest", message.to_string())
}

fn parse(json: &str) -> Result<Value, JsError> {
    Value::parse(json).map_err(js_error)
}

fn string_list(value: Option<&Value>, name: &str) -> Result<Option<Vec<String>>, JsError> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => items
            .iter()
            .map(|v| {
                v.as_str()
                    .map(str::to_string)
                    .ok_or_else(|| js_error(invalid(&format!("{name} must be text labels."))))
            })
            .collect::<Result<Vec<_>, _>>()
            .map(Some),
        _ => Err(js_error(invalid(&format!(
            "{name} must be a list of labels."
        )))),
    }
}

/// A given number: `null` and absent are none.
fn optional_number(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(v)) => Some(*v),
        _ => None,
    }
}

/// A number, or NaN for `null` (JSON.stringify writes NaN as null).
fn number_or_nan(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

// ------------------------------------------------------------------ spectralDistance

/// spectralDistance of the rows of `x` and `y` (same width). `calibration`
/// (`calibration_rows` x cols, 0 rows for none) and `regularization` are for
/// "mahalanobis". Numbers: the n x m distances. Codes: n undefined-sample
/// flags, then m undefined-reference flags. Text: JSON `{calibrationRows,
/// calibrationRank}` (rank null unless Mahalanobis).
#[wasm_bindgen(js_name = spectralDistance)]
#[allow(clippy::too_many_arguments)]
pub fn spectral_distance(
    x: &[f64],
    rows: f64,
    y: &[f64],
    y_rows: f64,
    cols: f64,
    method: &str,
    calibration: &[f64],
    calibration_rows: f64,
    regularization: f64,
) -> Result<ValidationOut, JsError> {
    let x = matrix_of(x, rows, cols)?;
    let y = matrix_of(y, y_rows, cols)?;
    let c = matrix_of(
        calibration,
        calibration_rows,
        if whole("rows", calibration_rows, 0)? == 0 {
            0.0
        } else {
            cols
        },
    )?;
    let method = core::spectral_distance::DistanceMethod::parse(method).map_err(js_error)?;
    let out = core::spectral_distance::spectral_distance(
        &x,
        &y,
        method,
        (c.rows > 0).then_some(&c),
        regularization,
    )
    .map_err(js_error)?;
    let mut codes: Vec<u8> = out.undefined_samples.iter().map(|&b| u8::from(b)).collect();
    codes.extend(out.undefined_references.iter().map(|&b| u8::from(b)));
    Ok(ValidationOut {
        numbers: out.distances.data,
        codes,
        text: object(vec![
            ("calibrationRows", count(out.calibration_rows)),
            (
                "calibrationRank",
                out.calibration_rank.map_or(Value::Null, count),
            ),
        ])
        .to_json(),
    })
}

// ------------------------------------------------------------------ detectionPerformance

fn curve_json(c: &core::detection::Curve) -> Value {
    object(vec![
        ("cohort", text(&c.cohort)),
        ("unit", text(c.unit)),
        ("threshold", numbers(&c.threshold)),
        ("truePositive", numbers(&c.true_positive)),
        ("falsePositive", numbers(&c.false_positive)),
        ("recall", numbers(&c.recall)),
        ("falsePositiveRate", numbers(&c.false_positive_rate)),
        ("precision", numbers(&c.precision)),
        ("rocArea", num(c.roc_area)),
        ("averagePrecision", num(c.average_precision)),
    ])
}

fn point_json(p: &core::detection::OperatingPoint) -> Value {
    object(vec![
        ("cohort", text(&p.cohort)),
        ("unit", text(p.unit)),
        ("total", count(p.total)),
        ("positives", count(p.positives)),
        ("negatives", count(p.negatives)),
        ("tp", count(p.tp)),
        ("fp", count(p.fp)),
        ("tn", count(p.tn)),
        ("fn", count(p.fn_)),
        ("positiveNoCalls", count(p.positive_no_calls)),
        ("negativeNoCalls", count(p.negative_no_calls)),
        ("coverage", num(p.coverage)),
        ("sensitivity", num(p.sensitivity)),
        ("specificity", num(p.specificity)),
        ("precision", num(p.precision)),
        ("detectedPerPositive", num(p.detected_per_positive)),
        ("falseAlarmsPerBlank", num(p.false_alarms_per_blank)),
        ("rocArea", num(p.roc_area)),
        ("averagePrecision", num(p.average_precision)),
    ])
}

/// detectionPerformance. `truth` and `options.noCall` are 0/1 per row;
/// options JSON `{cohort: [..], calibrationCohort, threshold, maxFalsePositiveRate,
/// specimenIds: [..] | null, calibrationUnit: "row" | "specimen", noCall: [..]}`.
/// Returns JSON `{threshold, selectionMethod, outcomes, specimens, summary, curves}`.
#[wasm_bindgen(js_name = detectionPerformance)]
pub fn detection_performance(
    truth: &[u8],
    scores: &[f64],
    options_json: &str,
) -> Result<String, JsError> {
    let o = parse(options_json)?;
    let n = scores.len();
    let cohort =
        string_list(o.get_ci("cohort"), "cohort")?.unwrap_or_else(|| vec!["calibration".into(); n]);
    let no_call: Vec<bool> = match o.get_ci("noCall").and_then(Value::as_f64_vec) {
        Some(v) => v.iter().map(|x| *x != 0.0).collect(),
        None => vec![false; n],
    };
    let options = core::detection::DetectionOptions {
        cohort,
        calibration_cohort: o
            .get_ci("calibrationCohort")
            .and_then(Value::as_str)
            .unwrap_or("calibration")
            .to_string(),
        threshold: optional_number(o.get_ci("threshold")),
        max_false_positive_rate: optional_number(o.get_ci("maxFalsePositiveRate")),
        specimen_ids: string_list(o.get_ci("specimenIds"), "specimenIds")?,
        calibrate_on_specimens: o.get_ci("calibrationUnit").and_then(Value::as_str)
            == Some("specimen"),
        no_call,
    };
    let truth: Vec<bool> = truth.iter().map(|&t| t != 0).collect();
    let r = core::detection::detection_performance(&truth, scores, &options).map_err(js_error)?;
    let specimens = match &r.specimens {
        None => Value::Null,
        Some(s) => object(vec![
            ("cohort", texts(&s.population.cohort)),
            ("specimenId", texts(&s.ids)),
            (
                "truth",
                Value::Array(s.population.truth.iter().map(|&b| Value::Bool(b)).collect()),
            ),
            ("score", numbers(&s.population.score)),
            (
                "noCall",
                Value::Array(
                    s.population
                        .no_call
                        .iter()
                        .map(|&b| Value::Bool(b))
                        .collect(),
                ),
            ),
            (
                "rows",
                Value::Array(s.rows.iter().map(|&v| count(v)).collect()),
            ),
            (
                "calledRows",
                Value::Array(s.called_rows.iter().map(|&v| count(v)).collect()),
            ),
            (
                "noCallRows",
                Value::Array(s.no_call_rows.iter().map(|&v| count(v)).collect()),
            ),
            (
                "outcome",
                Value::Array(s.population.outcome.iter().map(|o| text(o)).collect()),
            ),
        ]),
    };
    Ok(object(vec![
        ("threshold", num(r.threshold)),
        ("selectionMethod", text(r.selection_method)),
        (
            "outcomes",
            Value::Array(r.rows.outcome.iter().map(|o| text(o)).collect()),
        ),
        ("specimens", specimens),
        (
            "summary",
            Value::Array(r.summary.iter().map(point_json).collect()),
        ),
        (
            "curves",
            Value::Array(r.curves.iter().map(curve_json).collect()),
        ),
    ])
    .to_json())
}

// ------------------------------------------------------------------ pairedClassifierComparison

/// pairedClassifierComparison of paired scans. JSON `{sampleIds, specimenIds
/// (or null), observed, predictionA, predictionB, classOrder (or null)}`
/// ("" = no class). Returns JSON `{unit, units: {...}, test: {...},
/// bothCorrect, bothWrong, classOrder, confusionA, confusionB, accuracy,
/// balancedAccuracy, mcc}` (pairs [A, B]).
#[wasm_bindgen(js_name = pairedClassifierComparison)]
pub fn paired_classifier_comparison(json: &str) -> Result<String, JsError> {
    let o = parse(json)?;
    let need = |key: &str| -> Result<Vec<String>, JsError> {
        string_list(o.get_ci(key), key)?
            .ok_or_else(|| js_error(invalid(&format!("{key} is required."))))
    };
    let samples = need("sampleIds")?;
    let specimens = string_list(o.get_ci("specimenIds"), "specimenIds")?;
    let order = string_list(o.get_ci("classOrder"), "classOrder")?;
    let r = core::classifier_comparison::paired_classifier_comparison(
        &samples,
        specimens.as_deref(),
        &need("observed")?,
        &need("predictionA")?,
        &need("predictionB")?,
        order.as_deref(),
    )
    .map_err(js_error)?;
    let rows = |m: &Mat| Value::Array((0..m.rows).map(|i| numbers(m.row(i))).collect());
    let flags = |v: &[bool]| Value::Array(v.iter().map(|&b| Value::Bool(b)).collect());
    let t = &r.test;
    Ok(object(vec![
        ("unit", text(r.unit)),
        (
            "units",
            object(vec![
                ("id", texts(&r.units.ids)),
                (
                    "scans",
                    Value::Array(r.units.scans.iter().map(|&v| count(v)).collect()),
                ),
                ("observed", texts(&r.units.observed)),
                ("predictionA", texts(&r.units.prediction_a)),
                ("predictionB", texts(&r.units.prediction_b)),
                ("correctA", flags(&r.units.correct_a)),
                ("correctB", flags(&r.units.correct_b)),
            ]),
        ),
        (
            "test",
            object(vec![
                ("b", count(t.b)),
                ("c", count(t.c)),
                ("discordant", count(t.discordant)),
                ("pValueExact", num(t.p_value_exact)),
                ("pValueMidP", num(t.p_value_mid_p)),
                ("chiSquareCC", num(t.chi_square_cc)),
                ("pValueChiSquareCC", num(t.p_value_chi_square_cc)),
            ]),
        ),
        ("bothCorrect", count(r.both_correct)),
        ("bothWrong", count(r.both_wrong)),
        ("classOrder", texts(&r.class_order)),
        ("confusionA", rows(&r.confusion_a)),
        ("confusionB", rows(&r.confusion_b)),
        ("accuracy", numbers(&r.accuracy)),
        ("balancedAccuracy", numbers(&r.balanced_accuracy)),
        ("mcc", numbers(&r.mcc)),
    ])
    .to_json())
}

// ------------------------------------------------------------------ modelContributions, plsInnerRelations

/// Numbers: `[n, p, A, definedT2]`, the n x p Q amplitudes, the n x p T²
/// amplitudes, n Q, n T², the n x A scores. Codes: A valid-component flags.
fn contributions(model: Latent, x: &[f64], rows: f64) -> Result<ValidationOut, JsError> {
    let x = matrix_of(x, rows, width(model) as f64)?;
    let r = core::contributions::model_contributions(model, &x).map_err(js_error)?;
    let (n, p, a) = (x.rows, x.cols, r.scores.cols);
    let mut numbers = vec![
        n as f64,
        p as f64,
        a as f64,
        f64::from(u8::from(r.defined_t2)),
    ];
    numbers.extend(&r.q_amplitude.data);
    numbers.extend(&r.t2_amplitude.data);
    numbers.extend(&r.q_residuals);
    numbers.extend(&r.hotelling_t2);
    numbers.extend(&r.scores.data);
    Ok(ValidationOut {
        numbers,
        codes: r.valid_components.iter().map(|&v| u8::from(v)).collect(),
        text: String::new(),
    })
}

fn width(model: Latent) -> usize {
    match model {
        Latent::Pls(m) => m.x_mean.len(),
        Latent::Pcr(m) => m.x_mean.len(),
        Latent::Pca(m) => m.mean.len(),
        Latent::Pls2(m) => m.x_mean.len(),
    }
}

#[wasm_bindgen]
impl PlsModel {
    /// modelContributions of the model-input rows `x` (see [`ValidationOut`]).
    #[wasm_bindgen(js_name = modelContributions)]
    pub fn model_contributions(&self, x: &[f64], rows: f64) -> Result<ValidationOut, JsError> {
        contributions(Latent::Pls(&self.0), x, rows)
    }

    /// plsInnerRelations of the model-input rows `x` with observed `y`;
    /// `components` 1-based (empty: all); `mode` "deflated",
    /// "unit-direction", "direct-scores" or "projection". Numbers: `[n, k,
    /// total, mapResidual]`, k components, n x k X scores, n x k Y scores, k
    /// response loadings, n x k residual SS before, n x k after. Codes: k
    /// valid flags.
    #[wasm_bindgen(js_name = innerRelations)]
    pub fn inner_relations(
        &self,
        x: &[f64],
        rows: f64,
        y: &[f64],
        components: &[f64],
        mode: &str,
    ) -> Result<ValidationOut, JsError> {
        let x = matrix_of(x, rows, self.0.x_mean.len() as f64)?;
        inner_relations(components, mode, &|components, mode| {
            core::contributions::pls_inner_relations(&self.0, &x, y, components, mode)
        })
    }
}

#[wasm_bindgen]
impl Pls2Model {
    /// As that of `PlsModel`: it reads the spectra alone.
    #[wasm_bindgen(js_name = modelContributions)]
    pub fn model_contributions(&self, x: &[f64], rows: f64) -> Result<ValidationOut, JsError> {
        contributions(Latent::Pls2(&self.0), x, rows)
    }

    /// As that of `PlsModel`, of the rows x q responses `y`; the response
    /// loadings are q x k.
    #[wasm_bindgen(js_name = innerRelations)]
    pub fn inner_relations(
        &self,
        x: &[f64],
        rows: f64,
        y: &[f64],
        components: &[f64],
        mode: &str,
    ) -> Result<ValidationOut, JsError> {
        let x = matrix_of(x, rows, self.0.x_mean.len() as f64)?;
        let y = matrix_of(y, rows, self.0.num_responses() as f64)?;
        inner_relations(components, mode, &|components, mode| {
            core::contributions::pls2_inner_relations(&self.0, &x, &y, components, mode)
        })
    }
}

#[wasm_bindgen]
impl PlsdaModel {
    /// As that of `PlsModel`, of the PLS of the class indicators.
    #[wasm_bindgen(js_name = modelContributions)]
    pub fn model_contributions(&self, x: &[f64], rows: f64) -> Result<ValidationOut, JsError> {
        contributions(Latent::Pls2(&self.0.pls), x, rows)
    }
}

/// The output of `innerRelations` (see that of `PlsModel`), by `run`.
fn inner_relations(
    components: &[f64],
    mode: &str,
    run: &dyn Fn(
        &[usize],
        core::contributions::YScoreMode,
    ) -> core::error::Result<core::contributions::InnerRelations>,
) -> Result<ValidationOut, JsError> {
    let components = components
        .iter()
        .map(|&c| whole("Components", c, 1))
        .collect::<Result<Vec<_>, _>>()?;
    let mode = core::contributions::YScoreMode::parse(mode).map_err(js_error)?;
    let r = run(&components, mode).map_err(js_error)?;
    let mut numbers = vec![
        r.x_scores.rows as f64,
        r.components.len() as f64,
        r.num_components_total as f64,
        r.regression_map_relative_residual,
    ];
    numbers.extend(r.components.iter().map(|&c| c as f64));
    numbers.extend(&r.x_scores.data);
    numbers.extend(&r.y_scores.data);
    numbers.extend(&r.response_loadings);
    numbers.extend(&r.residual_yss_before.data);
    numbers.extend(&r.residual_yss_after.data);
    Ok(ValidationOut {
        numbers,
        codes: r.valid_components.iter().map(|&v| u8::from(v)).collect(),
        text: r.mode.definition().to_string(),
    })
}

#[wasm_bindgen]
impl PcrModel {
    /// modelContributions of a PCR read as the PCA of its X (see `PlsModel`).
    #[wasm_bindgen(js_name = modelContributions)]
    pub fn model_contributions(&self, x: &[f64], rows: f64) -> Result<ValidationOut, JsError> {
        contributions(Latent::Pcr(&self.0), x, rows)
    }
}

// ------------------------------------------------------------------ mccvOutlierMap

const CATEGORIES: [&str; 4] = [
    "inlier",
    "y-error-suspect",
    "leverage-sensitive",
    "joint-outlier",
];

/// mccvOutlierMap of raw rows `x` and response `y`. `template_json`:
/// `{"kind": "plain", "components": A, "scale": false}` or `{"kind":
/// "pipeline", "steps": [...], "model": "pls" | "pcr" | "mlr", "components",
/// "fitIntercept", "scale"}`; `options_json`: `{numResamples,
/// sampleFraction, groups (codes or null), thresholdZ, seed}`. `axis`:
/// empty for none. `step_groups`, `nuisance` and `shapes` are for the
/// steps, as in `SupervisedPreprocessor.fitGrouped`. Numbers: `[n, B, meanCutoff, sdCutoff, pooledRMSE,
/// failedSplits, trainUnits, units]`, then n each of test count, mean
/// absolute error, mean signed error, error SD, RMSE, then the n x B errors.
/// Codes: the category of each row (0 inlier, 1 y-error-suspect, 2
/// leverage-sensitive, 3 joint-outlier).
#[wasm_bindgen(js_name = mccvOutlierMap)]
#[allow(clippy::too_many_arguments)]
pub fn mccv_outlier_map(
    x: &[f64],
    rows: f64,
    cols: f64,
    y: &[f64],
    axis: &[f64],
    template_json: &str,
    options_json: &str,
    step_groups: &[u32],
    nuisance: Vec<f64>,
    shapes: &[u32],
) -> Result<ValidationOut, JsError> {
    let x = matrix_of(x, rows, cols)?;
    let t = parse(template_json)?;
    let o = parse(options_json)?;
    let components = t
        .get_ci("components")
        .and_then(Value::as_f64)
        .unwrap_or(1.0);
    let components = whole("components", components, 1)?;
    let flag = |v: &Value, key: &str, default: bool| {
        v.get_ci(key).and_then(Value::as_bool).unwrap_or(default)
    };
    let template = match t.get_ci("kind").and_then(Value::as_str) {
        Some("plain") => core::mccv_outliers::MccvTemplate::PlainPls {
            components,
            scale: flag(&t, "scale", false),
        },
        Some("pipeline") => {
            let steps = t
                .get_ci("steps")
                .ok_or_else(|| js_error(invalid("steps are required.")))?;
            let matrices = crate::orthogonal::nuisance_of(nuisance, shapes)?;
            let chain = core::supervised_pipeline::Chain::from_json_with(steps, &matrices)
                .map_err(js_error)?;
            let (fit_intercept, scale) = (flag(&t, "fitIntercept", true), flag(&t, "scale", false));
            let model = match t.get_ci("model").and_then(Value::as_str) {
                Some("pls") => core::CvModel::Pls { scale },
                Some("pcr") => core::CvModel::Pcr(regression_options(fit_intercept, scale)),
                Some("mlr") => core::CvModel::Mlr(regression_options(fit_intercept, scale)),
                _ => return Err(js_error(invalid("model must be pls, pcr or mlr."))),
            };
            let components = if matches!(model, core::CvModel::Mlr(_)) {
                1
            } else {
                components
            };
            core::mccv_outliers::MccvTemplate::Pipeline {
                chain,
                model,
                components,
            }
        }
        _ => return Err(js_error(invalid("kind must be plain or pipeline."))),
    };
    let defaults = core::mccv_outliers::MccvOptions::default();
    let groups = match o.get_ci("groups").and_then(Value::as_f64_vec) {
        Some(v) => Some(
            v.iter()
                .map(|&g| whole("group", g, 0))
                .collect::<Result<Vec<_>, _>>()?,
        ),
        None => None,
    };
    let seed = o.get_ci("seed").and_then(Value::as_f64).unwrap_or(2300.0);
    if !(seed.fract() == 0.0 && (0.0..=4294967295.0).contains(&seed)) {
        return Err(js_error(core::Error::new(
            "MATLAB:validators:mustBeInteger",
            "seed must be a whole number from 0 to 4294967295.",
        )));
    }
    let options = core::mccv_outliers::MccvOptions {
        num_resamples: whole(
            "numResamples",
            o.get_ci("numResamples")
                .and_then(Value::as_f64)
                .unwrap_or(250.0),
            0,
        )?,
        sample_fraction: o
            .get_ci("sampleFraction")
            .and_then(Value::as_f64)
            .unwrap_or(defaults.sample_fraction),
        groups,
        threshold_z: o
            .get_ci("thresholdZ")
            .and_then(Value::as_f64)
            .unwrap_or(defaults.threshold_z),
        seed: seed as u32,
    };
    let r = core::mccv_outliers::mccv_outlier_map(
        &template,
        &x,
        y,
        (!axis.is_empty()).then_some(axis),
        crate::orthogonal::groups_of(step_groups).as_deref(),
        &options,
    )
    .map_err(js_error)?;
    let n = x.rows;
    let mut numbers = vec![
        n as f64,
        options.num_resamples as f64,
        r.mean_cutoff,
        r.sd_cutoff,
        r.pooled_rmse,
        r.failed_splits as f64,
        r.num_train_units as f64,
        r.num_units as f64,
    ];
    numbers.extend(r.test_count.iter().map(|&c| c as f64));
    numbers.extend(&r.mean_abs_error);
    numbers.extend(&r.mean_signed_error);
    numbers.extend(&r.error_sd);
    numbers.extend(&r.sample_rmse);
    numbers.extend(&r.errors.data);
    Ok(ValidationOut {
        numbers,
        codes: r
            .category
            .iter()
            .map(|c| CATEGORIES.iter().position(|k| k == c).unwrap() as u8)
            .collect(),
        text: String::new(),
    })
}

// ------------------------------------------------------------------ challengeModel

/// A challenge study (see `patworks_core::challenge`): the design, the
/// disturbed copies and the judgement.
#[wasm_bindgen]
pub struct ChallengePlan(ChallengeStudy);

#[wasm_bindgen]
impl ChallengePlan {
    /// Resolve the study of raw rows `x`. `options_json`: `{limit, criterion
    /// ("MaxAbsChange" | "MaxRMSEP"), y (null entries = none, or null),
    /// axis, required (0/1 per channel, or null), edgePolicy ("abstain" |
    /// "error"), mandatoryRange ([low, high] or null), minCoverage, noiseSD,
    /// seed, combination ({name: coefficient}), numRepeats, repeatQuantile}`.
    #[wasm_bindgen(constructor)]
    pub fn new(
        x: &[f64],
        rows: f64,
        cols: f64,
        kind: &str,
        severity: &[f64],
        options_json: &str,
    ) -> Result<ChallengePlan, JsError> {
        let x = matrix_of(x, rows, cols)?;
        let o = parse(options_json)?;
        let number =
            |key: &str, default: f64| o.get_ci(key).and_then(Value::as_f64).unwrap_or(default);
        let criterion = match o
            .get_ci("criterion")
            .and_then(Value::as_str)
            .unwrap_or("MaxAbsChange")
        {
            "MaxAbsChange" => Criterion::MaxAbsChange,
            "MaxRMSEP" => Criterion::MaxRmsep,
            other => {
                return Err(js_error(core::Error::new(
                    "MATLAB:validators:mustBeMember",
                    format!("Criterion must be \"MaxAbsChange\" or \"MaxRMSEP\"; got \"{other}\"."),
                )))
            }
        };
        let y = match o.get_ci("y") {
            Some(Value::Array(items)) => Some(items.iter().map(number_or_nan).collect()),
            _ => None,
        };
        let axis = match o.get_ci("axis").and_then(Value::as_f64_vec) {
            Some(a) => a,
            None => (1..=x.cols).map(|j| j as f64).collect(),
        };
        let required = o
            .get_ci("required")
            .and_then(Value::as_f64_vec)
            .map(|v| v.iter().map(|&b| b != 0.0).collect());
        let mandatory = match o.get_ci("mandatoryRange").and_then(Value::as_f64_vec) {
            Some(v) if v.len() == 2 => Some([v[0], v[1]]),
            Some(_) => {
                return Err(js_error(core::Error::new(
                    "patworks:validation:InvalidMandatoryRange",
                    "MandatoryRange must be [low high] with low <= 0 <= high.",
                )))
            }
            None => None,
        };
        let combination = match o.get_ci("combination") {
            Some(Value::Object(members)) => members
                .iter()
                .map(|(k, v)| (k.clone(), v.as_f64().unwrap_or(f64::NAN)))
                .collect(),
            _ => Vec::new(),
        };
        let seed = number("seed", 2300.0);
        if !(seed.fract() == 0.0 && (0.0..=4294967295.0).contains(&seed)) {
            return Err(js_error(core::Error::new(
                "MATLAB:validators:mustBeInteger",
                "seed must be a whole number from 0 to 4294967295.",
            )));
        }
        let options = ChallengeOptions {
            limit: number("limit", f64::NAN),
            criterion,
            y,
            axis,
            required,
            edge_policy_error: o.get_ci("edgePolicy").and_then(Value::as_str) == Some("error"),
            mandatory,
            min_coverage: number("minCoverage", 1.0),
            noise_sd: number("noiseSD", 0.0),
            seed: seed as u32,
            combination,
            num_repeats: whole("numRepeats", number("numRepeats", 1.0), 1)?,
            repeat_quantile: number("repeatQuantile", 0.95),
        };
        Ok(ChallengePlan(
            ChallengeStudy::new(&x, kind, severity, options).map_err(js_error)?,
        ))
    }

    /// Sorted severities with 0.
    #[wasm_bindgen(getter)]
    pub fn grid(&self) -> Vec<f64> {
        self.0.grid.clone()
    }
    #[wasm_bindgen(getter, js_name = nominalAdded)]
    pub fn nominal_added(&self) -> bool {
        self.0.nominal_added
    }
    #[wasm_bindgen(getter, js_name = nominalIndex)]
    pub fn nominal_index(&self) -> usize {
        self.0.nominal_index
    }
    #[wasm_bindgen(getter, js_name = computedRepeats)]
    pub fn computed_repeats(&self) -> usize {
        self.0.computed_repeats
    }
    /// Component sizes per unit severity, in COMPONENTS order.
    #[wasm_bindgen(getter)]
    pub fn coefficients(&self) -> Vec<f64> {
        self.0.coefficients.to_vec()
    }
    #[wasm_bindgen(getter)]
    pub fn mandatory(&self) -> Vec<f64> {
        self.0.mandatory.to_vec()
    }
    #[wasm_bindgen(getter)]
    pub fn fingerprint(&self) -> Vec<f64> {
        self.0.fingerprint().to_vec()
    }
    #[wasm_bindgen(getter)]
    pub fn required(&self) -> Vec<u8> {
        self.0.required.iter().map(|&r| u8::from(r)).collect()
    }
    pub fn abstains(&self, k: usize) -> bool {
        self.0.abstains(k)
    }
    /// 0-based channels lost at severity `k`.
    pub fn lost(&self, k: usize) -> Vec<u32> {
        self.0.lost[k].iter().map(|&j| j as u32).collect()
    }
    /// 0-based broadening edge channels at severity `k`.
    pub fn edge(&self, k: usize) -> Vec<u32> {
        self.0.edge[k].iter().map(|&j| j as u32).collect()
    }
    /// The required-channel probe (empty when every channel is required).
    pub fn probe(&self) -> Vec<f64> {
        self.0.probe().map_or_else(Vec::new, |m| m.data)
    }
    /// The disturbed raw rows of severity `k` (0-based), repeat `r`
    /// (1-based; repeats in increasing order).
    pub fn disturbed(&mut self, k: usize, r: usize) -> Result<Vec<f64>, JsError> {
        self.0.disturbed(k, r).map(|m| m.data).map_err(js_error)
    }

    /// Judge the study (layout of `challenged`, `t2`, `q`: index
    /// `(k * R + r) * n + i`; empty `t2` and `q` without diagnostics).
    /// Codes: the failed-sample flags, then the alarm flags. Text: JSON
    /// `{summary, boundaries, passingRange, qualified, mandatoryFailures,
    /// repeatCriterion, nominalIdentityError}`.
    pub fn summarize(
        &self,
        original: &[f64],
        challenged: &[f64],
        t2: &[f64],
        q: &[f64],
        t2_limit: f64,
        q_limit: f64,
    ) -> Result<ValidationOut, JsError> {
        let diagnostics = (!t2.is_empty()).then_some((t2, q, t2_limit, q_limit));
        let r = self
            .0
            .summarize(original, challenged, diagnostics)
            .map_err(js_error)?;
        let rows: Vec<Value> = r
            .summary
            .iter()
            .map(|s| {
                object(vec![
                    ("severity", num(s.severity)),
                    ("status", text(s.status)),
                    ("failureReason", text(&s.failure_reason)),
                    ("numSamples", count(s.num_samples)),
                    ("numPredicted", count(s.num_predicted)),
                    ("numAbstained", count(s.num_abstained)),
                    ("numNonFinite", count(s.num_non_finite)),
                    ("coverage", num(s.coverage)),
                    ("lostChannels", count(s.lost_channels)),
                    ("lostRequiredChannels", count(s.lost_required_channels)),
                    ("numWithReference", count(s.num_with_reference)),
                    ("bias", num(s.bias)),
                    ("rmsep", num(s.rmsep)),
                    ("meanChange", num(s.mean_change)),
                    ("maxAbsChange", num(s.max_abs_change)),
                    ("worstSample", num(s.worst_sample)),
                    ("criterionValue", num(s.criterion_value)),
                    ("numFailedSamples", count(s.num_failed_samples)),
                    ("numAlarms", num(s.num_alarms)),
                    ("numT2Alarms", num(s.num_t2_alarms)),
                    ("numQAlarms", num(s.num_q_alarms)),
                    ("numSilentFailures", num(s.num_silent_failures)),
                    ("detection", text(s.detection)),
                    ("numRepeats", count(s.num_repeats)),
                    ("numEvaluations", count(s.num_evaluations)),
                    ("criterionMean", num(s.criterion_mean)),
                    ("criterionUpper", num(s.criterion_upper)),
                    ("edgeChannels", count(s.edge_channels)),
                    ("failureRate", num(s.failure_rate)),
                    ("alarmRate", num(s.alarm_rate)),
                    ("t2AlarmRate", num(s.t2_alarm_rate)),
                    ("qAlarmRate", num(s.q_alarm_rate)),
                ])
            })
            .collect();
        let bounds: Vec<Value> = r
            .boundaries
            .iter()
            .zip(["lower", "upper"])
            .map(|(b, d)| {
                object(vec![
                    ("direction", text(d)),
                    ("tested", Value::Bool(b.tested)),
                    ("lastPassingSeverity", num(b.last_passing)),
                    ("firstFailingSeverity", num(b.first_failing)),
                    ("resolved", Value::Bool(b.resolved)),
                    ("testedExtreme", num(b.tested_extreme)),
                    ("passesBeyondFailure", count(b.passes_beyond_failure)),
                    ("kind", text(b.interpretation)),
                ])
            })
            .collect();
        let mut codes: Vec<u8> = r.failed_sample.iter().map(|&b| u8::from(b)).collect();
        codes.extend(r.alarm.iter().map(|&b| u8::from(b)));
        Ok(ValidationOut {
            numbers: Vec::new(),
            codes,
            text: object(vec![
                ("summary", Value::Array(rows)),
                ("boundaries", Value::Array(bounds)),
                ("passingRange", numbers(&r.passing_range)),
                ("qualified", Value::Bool(r.qualified)),
                ("mandatoryFailures", numbers(&r.mandatory_failures)),
                ("repeatCriterion", numbers(&r.repeat_criterion)),
                ("nominalIdentityError", num(r.nominal_identity_error)),
            ])
            .to_json(),
        })
    }
}

/// compareChallenges' rule. JSON `{grid, mandatory, procedures: [{statuses,
/// nominalRMSEP, nominalCoverage, passingRange}, x2]}` (null = NaN).
/// Returns JSON `{procedures: [{qualified, mandatoryTested, mandatoryPassed,
/// firstMandatoryFailure, nominalRMSEP, nominalCoverage, lowerPassing,
/// upperPassing, rank}, x2], recommended (0, 1 or null)}`.
#[wasm_bindgen(js_name = compareChallenges)]
pub fn compare_challenges(json: &str) -> Result<String, JsError> {
    let o = parse(json)?;
    let vector = |v: Option<&Value>| -> Vec<f64> {
        v.and_then(Value::as_array)
            .map_or_else(Vec::new, |a| a.iter().map(number_or_nan).collect())
    };
    let grid = vector(o.get_ci("grid"));
    let m = vector(o.get_ci("mandatory"));
    let mandatory = if m.len() == 2 {
        [m[0], m[1]]
    } else {
        [f64::NEG_INFINITY, f64::INFINITY]
    };
    let list = o
        .get_ci("procedures")
        .and_then(Value::as_array)
        .filter(|p| p.len() == 2)
        .ok_or_else(|| js_error(invalid("Two procedures are required.")))?;
    let inputs: Vec<ProcedureInput> = list
        .iter()
        .map(|p| {
            let range = vector(p.get_ci("passingRange"));
            Ok(ProcedureInput {
                statuses: string_list(p.get_ci("statuses"), "statuses")?.unwrap_or_default(),
                nominal_rmsep: p.get_ci("nominalRMSEP").map_or(f64::NAN, number_or_nan),
                nominal_coverage: p.get_ci("nominalCoverage").map_or(f64::NAN, number_or_nan),
                passing_range: [
                    range.first().copied().unwrap_or(f64::NAN),
                    range.get(1).copied().unwrap_or(f64::NAN),
                ],
            })
        })
        .collect::<Result<_, JsError>>()?;
    if inputs.iter().any(|p| p.statuses.len() != grid.len()) {
        return Err(js_error(invalid(
            "Every procedure needs one status per severity.",
        )));
    }
    let (rows, recommended) =
        core::challenge::compare_challenges(&grid, mandatory, [&inputs[0], &inputs[1]]);
    let rows: Vec<Value> = rows
        .iter()
        .map(|r| {
            object(vec![
                ("qualified", Value::Bool(r.qualified)),
                ("mandatoryTested", count(r.mandatory_tested)),
                ("mandatoryPassed", count(r.mandatory_passed)),
                ("firstMandatoryFailure", num(r.first_mandatory_failure)),
                ("nominalRMSEP", num(r.nominal_rmsep)),
                ("nominalCoverage", num(r.nominal_coverage)),
                ("lowerPassing", num(r.lower_passing)),
                ("upperPassing", num(r.upper_passing)),
                ("rank", num(r.rank)),
            ])
        })
        .collect();
    Ok(object(vec![
        ("procedures", Value::Array(rows)),
        ("recommended", recommended.map_or(Value::Null, count)),
    ])
    .to_json())
}

/// The standard normal draws a challenge uses for repeat `r` (1-based):
/// block 2r - 1 (detector noise) and 2r (noise component), n x p each in
/// column-major order, from `RandStream('mt19937ar', Seed=seed)`. For the
/// checks: lets a script reproduce a noisy challenge by hand.
#[wasm_bindgen(js_name = challengeNoise)]
pub fn challenge_noise(seed: f64, rows: f64, cols: f64, block: f64) -> Result<Vec<f64>, JsError> {
    let (n, p, b) = (
        whole("rows", rows, 1)?,
        whole("cols", cols, 1)?,
        whole("block", block, 1)?,
    );
    if !(seed.fract() == 0.0 && (0.0..=4294967295.0).contains(&seed)) {
        return Err(js_error(core::Error::new(
            "MATLAB:validators:mustBeInteger",
            "seed must be a whole number from 0 to 4294967295.",
        )));
    }
    let mut stream = core::mt19937::Mt19937::matlab(seed as u32);
    for _ in 0..(b - 1) * n * p {
        stream.rand();
    }
    Ok((0..n * p)
        .map(|_| {
            let u = stream.rand();
            core::specfun::norm_ppf(if u == 0.0 { 2f64.powi(-54) } else { u })
        })
        .collect())
}
