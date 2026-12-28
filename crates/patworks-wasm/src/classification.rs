//! Bindings for PLS-DA (`core::plsda`), its path search
//! (`core::plsda_search`) and the classification metrics
//! (`core::class_metrics`). Class labels cross as JSON lists of numbers or
//! of strings; predicted classes come back as indices into the model's (or
//! search's) sorted classes, which cross as JSON.

use crate::{js_error, matrix_of, parse_steps, whole, FeatureScores, JsError};
use patworks_core as core;
use patworks_core::class_metrics::{Assignment, Labels};
use patworks_core::json::Value;
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

pub(crate) fn labels(json: &str) -> Result<Labels, JsError> {
    Value::parse(json)
        .and_then(|v| Labels::from_json(&v))
        .map_err(js_error)
}

/// A JSON list of labels; "" or "null" means none.
fn optional_labels(json: &str) -> Result<Option<Labels>, JsError> {
    if json.is_empty() || json == "null" {
        return Ok(None);
    }
    labels(json).map(Some)
}

pub(crate) fn algorithm(value: f64) -> Result<core::pls2::Algorithm, JsError> {
    match value {
        1.0 => Ok(core::pls2::Algorithm::Ikpls1),
        2.0 => Ok(core::pls2::Algorithm::Ikpls2),
        other => Err(js_error(core::Error::new(
            "patworks:regression:InvalidAlgorithm",
            format!("algorithm must be 1 or 2 (IKPLS algorithm 1 or 2); got {other}."),
        ))),
    }
}

fn num(x: f64) -> Value {
    Value::Number(x)
}

fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| num(*x)).collect())
}

fn texts(v: &[String]) -> Value {
    Value::Array(v.iter().map(|s| Value::String(s.clone())).collect())
}

fn rows_of(m: &Mat) -> Value {
    Value::Array((0..m.rows).map(|i| numbers(m.row(i))).collect())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Object(object_members(members))
}

fn object_members(members: Vec<(&str, Value)>) -> Vec<(String, Value)> {
    members
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect()
}

/// Members holding numbers, from a static list of names.
fn record(names: &[&str], values: &[f64]) -> Vec<(String, Value)> {
    names
        .iter()
        .zip(values)
        .map(|(k, v)| (k.to_string(), num(*v)))
        .collect()
}

fn indices(v: &[usize]) -> Vec<u32> {
    v.iter().map(|i| *i as u32).collect()
}

#[cfg(feature = "start")]
/// `patworks.metrics.evaluate` for a classification metric, as JSON:
/// `{name, direction, value, sampleCount, positiveWeightCount, totalWeight,
/// confusionMatrix (rows: true classes), classOrder, classRecall, classMcc}`
/// (NaN as null). `weights` empty: none; `class_order_json` empty: the
/// sorted union of the labels.
#[wasm_bindgen(js_name = classificationMetric)]
pub fn classification_metric(
    truth_json: &str,
    predicted_json: &str,
    metric: &str,
    weights: &[f64],
    class_order_json: &str,
) -> Result<String, JsError> {
    let order = optional_labels(class_order_json)?;
    let e = core::class_metrics::evaluate_classes(
        &labels(truth_json)?,
        &labels(predicted_json)?,
        metric,
        (!weights.is_empty()).then_some(weights),
        order.as_ref(),
    )
    .map_err(js_error)?;
    let mut members = record(
        &["value", "sampleCount", "positiveWeightCount", "totalWeight"],
        &[
            e.value,
            e.sample_count as f64,
            e.positive_weight_count as f64,
            e.total_weight,
        ],
    );
    members.extend(object_members(vec![
        ("name", Value::String(e.definition.name.into())),
        ("direction", Value::String(e.definition.direction.into())),
        ("confusionMatrix", rows_of(&e.confusion_matrix)),
        ("classOrder", e.class_order.to_json()),
        ("classRecall", numbers(&e.class_recall)),
        ("classMcc", numbers(&e.class_mcc)),
    ]));
    Ok(Value::Object(members).to_json())
}

#[cfg(feature = "start")]
/// `patworks.metrics.classificationReport` as JSON. With `membership`
/// non-empty (row-major rows x `membership_columns`, 0 or 1) it is the
/// acceptance matrix and `classes_json` is required; otherwise
/// `predicted_json` holds one label per sample (null or "" not assigned).
#[wasm_bindgen(js_name = classificationReport)]
pub fn classification_report(
    truth_json: &str,
    predicted_json: &str,
    classes_json: &str,
    membership: &[u8],
    membership_columns: usize,
) -> Result<String, JsError> {
    let assignment = if membership.is_empty() {
        Assignment::Labels(labels(predicted_json)?)
    } else {
        Assignment::Membership {
            accepted: membership.iter().map(|v| *v != 0).collect(),
            classes: membership_columns,
        }
    };
    let classes = optional_labels(classes_json)?;
    let r = core::class_metrics::classification_report(
        &labels(truth_json)?,
        &assignment,
        classes.as_ref(),
    )
    .map_err(js_error)?;
    const FIELDS: [&str; 13] = [
        "support",
        "assigned",
        "tp",
        "fn",
        "fp",
        "tn",
        "sensitivity",
        "specificity",
        "precision",
        "f1",
        "mcc",
        "notAssigned",
        "multiple",
    ];
    let per_class = r
        .per_class
        .iter()
        .map(|c| {
            let values = [
                c.support,
                c.assigned,
                c.tp,
                c.fn_,
                c.fp,
                c.tn,
                c.sensitivity,
                c.specificity,
                c.precision,
                c.f1,
                c.mcc,
                c.not_assigned,
                c.multiple,
            ];
            let mut members = vec![("class".to_string(), Value::String(c.class.clone()))];
            members.extend(record(&FIELDS, &values));
            Value::Object(members)
        })
        .collect();
    let mut columns = r.classes.clone();
    columns.push("Not assigned".into());
    let mut members = record(
        &[
            "accuracy",
            "balancedAccuracy",
            "macroF1",
            "mcc",
            "numSamples",
            "numNotAssigned",
            "numMultiple",
            "numOutside",
        ],
        &[
            r.accuracy,
            r.balanced_accuracy,
            r.macro_f1,
            r.mcc,
            r.num_samples as f64,
            r.num_not_assigned as f64,
            r.num_multiple as f64,
            r.num_outside as f64,
        ],
    );
    members.extend(object_members(vec![
        ("perClass", Value::Array(per_class)),
        ("counts", rows_of(&r.counts)),
        ("rowClasses", texts(&r.row_classes)),
        ("columnClasses", texts(&columns)),
        ("classes", texts(&r.classes)),
        ("mode", Value::String(r.mode.into())),
    ]));
    Ok(Value::Object(members).to_json())
}

#[cfg(feature = "extra")]
/// Fitted PLS-DA model. Port of `patworks.classification.PLSDA`.
#[wasm_bindgen]
pub struct PlsdaModel(pub(crate) core::plsda::Plsda);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl PlsdaModel {
    /// Fit `num_components` latent variables to the class labels
    /// `labels_json` (one per row of `x`); `algorithm` is 1 or 2.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        labels_json: &str,
        num_components: f64,
        scale: bool,
        algorithm_number: f64,
    ) -> Result<PlsdaModel, JsError> {
        let options = core::Pls2Options {
            num_components: whole("num_components", num_components, 1)?,
            scale,
            algorithm: algorithm(algorithm_number)?,
        };
        core::plsda::Plsda::fit(&matrix_of(x, rows, cols)?, &labels(labels_json)?, &options)
            .map(PlsdaModel)
            .map_err(js_error)
    }

    /// The sorted classes as a JSON list.
    #[wasm_bindgen(getter)]
    pub fn classes(&self) -> String {
        self.0.classes.to_json().to_json()
    }

    #[wasm_bindgen(getter, js_name = numComponents)]
    pub fn num_components(&self) -> usize {
        self.0.num_components()
    }

    #[wasm_bindgen(getter, js_name = maxStableComponents)]
    pub fn max_stable_components(&self) -> usize {
        self.0.pls.max_stable_components
    }

    /// Classes x components mean calibration scores, row-major.
    #[wasm_bindgen(getter)]
    pub fn centroids(&self) -> Vec<f64> {
        self.0.centroids.data.clone()
    }

    /// Calibration scores, rows x components, row-major.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.pls.x_scores.data.clone()
    }

    /// Share of the X variance explained by each component.
    #[wasm_bindgen(getter, js_name = explainedX)]
    pub fn explained_x(&self) -> Vec<f64> {
        self.0.pls.explained_x_variance_ratio.clone()
    }

    /// Share of the variance of the class indicators explained by each component.
    #[wasm_bindgen(getter, js_name = explainedY)]
    pub fn explained_y(&self) -> Vec<f64> {
        self.0.pls.explained_y_variance_ratio.clone()
    }

    /// Classes x variables coefficients of the class indicators, row-major.
    #[wasm_bindgen(getter)]
    pub fn coef(&self) -> Vec<f64> {
        self.0.pls.coef.data.clone()
    }

    /// The rank of `coef`: at most classes - 1 and the stable components.
    #[wasm_bindgen(getter, js_name = coefficientRank)]
    pub fn coefficient_rank(&self) -> usize {
        self.0.coefficient_rank()
    }

    /// `PlsModel.vip`, pooled over the classes.
    pub fn vip(&self, threshold: f64) -> Result<FeatureScores, JsError> {
        core::VipSelector::new(threshold)
            .and_then(|s| s.select_pooled(&self.0.pls))
            .map(FeatureScores)
            .map_err(js_error)
    }

    /// `PlsModel.selectivityRatio`, on the coefficients of all classes together.
    #[wasm_bindgen(js_name = selectivityRatio)]
    pub fn selectivity_ratio(
        &self,
        x: &[f64],
        rows: f64,
        threshold: f64,
        center: bool,
    ) -> Result<FeatureScores, JsError> {
        let x = self.input(x, rows)?;
        core::SrSelector::new(threshold, center)
            .and_then(|s| s.fit_pooled(&self.0.pls.coef, &x, Some(self.0.coefficient_rank())))
            .map(FeatureScores)
            .map_err(js_error)
    }

    /// As `PlsModel.outliers`: the statistics are of the spectra alone.
    pub fn outliers(
        &self,
        x: &[f64],
        rows: f64,
        other: &[f64],
        other_rows: f64,
        confidence: f64,
    ) -> Result<crate::OutlierOutput, JsError> {
        crate::outliers_of(
            core::outliers::Latent::Pls2(&self.0.pls),
            &self.input(x, rows)?,
            &self.input(other, other_rows)?,
            confidence,
        )
    }

    /// The nearest class of every row (index into `classes`).
    pub fn predict(&self, x: &[f64], rows: f64) -> Result<Vec<u32>, JsError> {
        let x = self.input(x, rows)?;
        self.0
            .predict_indices(&x)
            .map(|v| indices(&v))
            .map_err(js_error)
    }

    /// Rows x classes softmax of minus the centroid distances.
    #[wasm_bindgen(js_name = predictProba)]
    pub fn predict_proba(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = self.input(x, rows)?;
        self.0.predict_proba(&x).map(|m| m.data).map_err(js_error)
    }

    /// Minus the distances (rows x classes), or d1 - d2 (rows x 1) with two
    /// classes.
    #[wasm_bindgen(js_name = decisionFunction)]
    pub fn decision_function(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = self.input(x, rows)?;
        self.0
            .decision_function(&x)
            .map(|m| m.data)
            .map_err(js_error)
    }

    /// Rows x components scores of new rows.
    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = self.input(x, rows)?;
        self.0.transform(&x).map(|m| m.data).map_err(js_error)
    }

    /// Components x rows: entry `a * rows + i` is the class of row `i`
    /// with `a + 1` components.
    #[wasm_bindgen(js_name = predictClassPath)]
    pub fn predict_class_path(&self, x: &[f64], rows: f64) -> Result<Vec<u32>, JsError> {
        let x = self.input(x, rows)?;
        let path = self.0.predict_index_path(&x).map_err(js_error)?;
        Ok(path.iter().flat_map(|row| indices(row)).collect())
    }

    fn input(&self, x: &[f64], rows: f64) -> Result<Mat, JsError> {
        matrix_of(x, rows, self.0.pls.num_features() as f64)
    }
}

#[cfg(feature = "extra")]
/// The result of `plsdaPathSearch`.
#[wasm_bindgen]
pub struct PlsdaSearchOutput(core::plsda_search::PathSearch);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl PlsdaSearchOutput {
    /// Everything but the predictions, as JSON (NaN as null): `rows`
    /// (candidate, numComponents, passed, meanScore, pooledScore,
    /// selectionScore, rank, errorId, errorMessage, foldScores), `classes`,
    /// `scoring`, `direction`, `aggregation`, `scoreTolerance`, `numFolds`,
    /// best and optimal index, count and score, and the upper-limit flags.
    #[wasm_bindgen(getter)]
    pub fn summary(&self) -> String {
        let s = &self.0;
        let rows = s
            .rows
            .iter()
            .map(|r| {
                object(vec![
                    ("candidate", num(r.candidate as f64)),
                    ("numComponents", num(r.num_components as f64)),
                    ("passed", Value::Bool(r.passed)),
                    ("meanScore", num(r.mean_score)),
                    ("pooledScore", num(r.pooled_score)),
                    ("selectionScore", num(r.selection_score)),
                    ("rank", r.rank.map_or(Value::Null, |k| num(k as f64))),
                    ("errorId", Value::String(r.error_id.clone())),
                    ("errorMessage", Value::String(r.error_message.clone())),
                    ("foldScores", numbers(&r.fold_scores)),
                ])
            })
            .collect();
        let text = |t: &str| Value::String(t.into());
        object(vec![
            ("rows", Value::Array(rows)),
            ("classes", s.classes.to_json()),
            ("scoring", text(s.scoring)),
            (
                "direction",
                text(match s.direction {
                    core::plsda_search::Direction::Maximize => "maximize",
                    core::plsda_search::Direction::Minimize => "minimize",
                }),
            ),
            (
                "aggregation",
                text(match s.aggregation {
                    core::plsda_search::Aggregation::Pooled => "pooled",
                    core::plsda_search::Aggregation::MeanFold => "mean-fold",
                }),
            ),
            ("scoreTolerance", s.score_tolerance.map_or(Value::Null, num)),
            ("numFolds", num(s.num_folds as f64)),
            ("bestIndex", num(s.best_index as f64)),
            ("bestNumComponents", num(s.best_num_components as f64)),
            ("bestScore", num(s.best_score)),
            ("optimalIndex", num(s.optimal_index as f64)),
            ("optimalNumComponents", num(s.optimal_num_components as f64)),
            ("optimalScore", num(s.optimal_score)),
            (
                "atUpperComponentLimit",
                Value::Bool(s.at_upper_component_limit),
            ),
            (
                "optimalAtUpperComponentLimit",
                Value::Bool(s.optimal_at_upper_component_limit),
            ),
        ])
        .to_json()
    }

    /// Out-of-fold class of every row (index into `classes`) for result
    /// row `row`; empty when that row failed.
    pub fn predictions(&self, row: usize) -> Vec<u32> {
        self.0
            .rows
            .get(row)
            .map_or_else(Vec::new, |r| indices(&r.predictions))
    }
}

#[cfg(feature = "extra")]
/// Port of `patworks.modelSelection.plsdaPathSearch` with fold ids.
/// `candidates_json` is a JSON list of step lists (`[]` for none);
/// `components` the counts to try; `direction` "auto", "maximize" or
/// "minimize"; `aggregation` "auto" (= "pooled"), "pooled" or "mean-fold";
/// `tolerance` NaN for none; `weights` empty for none; `record_errors`
/// false stops at the first failure (ErrorAction "error").
#[wasm_bindgen(js_name = plsdaPathSearch)]
#[allow(clippy::too_many_arguments)]
pub fn plsda_path_search(
    candidates_json: &str,
    x: &[f64],
    rows: f64,
    cols: f64,
    axis: &[f64],
    labels_json: &str,
    fold_ids: &[u32],
    components: &[f64],
    scale: bool,
    algorithm_number: f64,
    scoring: &str,
    direction: &str,
    aggregation: &str,
    tolerance: f64,
    weights: &[f64],
    record_errors: bool,
) -> Result<PlsdaSearchOutput, JsError> {
    use core::plsda_search::{Aggregation, Direction};
    let invalid =
        |m: String| js_error(core::Error::new("patworks:modelSelection:InvalidOption", m));
    let list = Value::parse(candidates_json).map_err(js_error)?;
    let candidates = list
        .as_array()
        .ok_or_else(|| invalid("Candidates must be a list of step lists.".into()))?
        .iter()
        .map(|c| parse_steps(&c.to_json()))
        .collect::<Result<Vec<_>, _>>()?;
    let options = core::plsda_search::PathSearchOptions {
        scale,
        algorithm: algorithm(algorithm_number)?,
        scoring: scoring.into(),
        direction: match direction {
            "auto" => None,
            "maximize" => Some(Direction::Maximize),
            "minimize" => Some(Direction::Minimize),
            other => return Err(invalid(format!("Unknown direction \"{other}\"."))),
        },
        aggregation: match aggregation {
            "auto" | "pooled" => Aggregation::Pooled,
            "mean-fold" => Aggregation::MeanFold,
            other => return Err(invalid(format!("Unknown aggregation \"{other}\"."))),
        },
        score_tolerance: (!tolerance.is_nan()).then_some(tolerance),
        sample_weights: (!weights.is_empty()).then(|| weights.to_vec()),
        record_errors,
    };
    let counts = components
        .iter()
        .map(|c| whole("components", *c, 1))
        .collect::<Result<Vec<_>, _>>()?;
    let ids: Vec<usize> = fold_ids.iter().map(|id| *id as usize).collect();
    let axis = if axis.is_empty() { None } else { Some(axis) };
    core::plsda_search::plsda_path_search(
        &matrix_of(x, rows, cols)?,
        axis,
        &labels(labels_json)?,
        &candidates,
        &counts,
        &ids,
        &options,
    )
    .map(PlsdaSearchOutput)
    .map_err(js_error)
}
