//! Classification metrics. Ports of `patworks.metrics.confusionMatrix`,
//! `accuracy`, `balancedAccuracy`, `matthewsCorrelation`,
//! `classificationReport` and the classification branch of
//! `patworks.metrics.evaluate` (with `+metrics/+internal/labelInputs.m`,
//! `weights.m`, `matthewsFromCounts.m` and `oneVsRestMatthews.m`).
//!
//! Class labels are [`Labels`]: numbers (MATLAB's numeric and logical
//! labels) or text (string, cell string and categorical labels, which
//! PATworks compares as strings). The default class order is the sorted union
//! of the labels: numbers ascending, text by UTF-16 code units (MATLAB's
//! `unique`). Conventions, as in PATworks: the confusion matrix has the true
//! classes in rows and the predicted classes in columns; a recall without
//! members, and an MCC whose denominator is zero, are NaN (scikit-learn
//! reports 0 for the latter).

use crate::error::{Error, Result};
use crate::json::Value;
use crate::matrix::Mat;
use crate::metrics::{definition, Definition, Metric};
use std::cmp::Ordering;

/// One class label per sample: numbers or text.
#[derive(Clone, Debug, PartialEq)]
pub enum Labels {
    Numeric(Vec<f64>),
    Text(Vec<String>),
}

fn invalid_labels(message: impl Into<String>) -> Error {
    Error::new("patworks:metrics:InvalidLabels", message)
}

/// The distinct values of `values` in `cmp` order. Classes are few, so the
/// distinct values are collected by a linear scan and ordered by insertion
/// (less code in the WebAssembly module than a general sort).
pub(crate) fn sorted_distinct<T: PartialEq + Clone>(
    values: &[T],
    cmp: impl Fn(&T, &T) -> Ordering,
) -> Vec<T> {
    let mut out: Vec<T> = Vec::new();
    for v in values {
        if !out.contains(v) {
            let at = out.iter().position(|o| cmp(v, o) == Ordering::Less);
            out.insert(at.unwrap_or(out.len()), v.clone());
        }
    }
    out
}

/// Text order of MATLAB's `sort`/`unique` for strings: UTF-16 code units.
fn text_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

impl Labels {
    pub fn len(&self) -> usize {
        match self {
            Labels::Numeric(v) => v.len(),
            Labels::Text(v) => v.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn is_numeric(&self) -> bool {
        matches!(self, Labels::Numeric(_))
    }

    /// A JSON array of numbers or of strings. `null` is a missing number
    /// (NaN) among numbers and an error among text; an array of nulls only
    /// is numeric. Booleans and mixed arrays are refused.
    pub fn from_json(value: &Value) -> Result<Self> {
        let items = value
            .as_array()
            .ok_or_else(|| invalid_labels("Class labels must be a list."))?;
        let text = items.iter().any(|v| matches!(v, Value::String(_)));
        if text {
            items
                .iter()
                .map(|v| match v {
                    Value::String(s) => Ok(s.clone()),
                    Value::Null => Err(invalid_labels("Class labels cannot be missing.")),
                    _ => Err(invalid_labels(
                        "Class labels must be all numbers or all text.",
                    )),
                })
                .collect::<Result<_>>()
                .map(Labels::Text)
        } else {
            items
                .iter()
                .map(|v| match v {
                    // -0 and 0 are one class, as in MATLAB's unique.
                    Value::Number(x) => Ok(x + 0.0),
                    Value::Null => Ok(f64::NAN),
                    _ => Err(invalid_labels(
                        "Use numeric or text class labels (numbers or strings).",
                    )),
                })
                .collect::<Result<_>>()
                .map(Labels::Numeric)
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            Labels::Numeric(v) => Value::Array(v.iter().map(|x| Value::Number(*x)).collect()),
            Labels::Text(v) => Value::Array(v.iter().map(|s| Value::String(s.clone())).collect()),
        }
    }

    /// The labels of rows `rows`, in that order.
    pub fn select(&self, rows: &[usize]) -> Labels {
        match self {
            Labels::Numeric(v) => Labels::Numeric(rows.iter().map(|&i| v[i]).collect()),
            Labels::Text(v) => Labels::Text(rows.iter().map(|&i| v[i].clone()).collect()),
        }
    }

    /// Sorted distinct labels (MATLAB `unique(labels, 'sorted')`).
    pub fn unique_sorted(&self) -> Labels {
        match self {
            Labels::Numeric(v) => Labels::Numeric(sorted_distinct(v, f64::total_cmp)),
            Labels::Text(v) => Labels::Text(sorted_distinct(v, |a, b| text_cmp(a, b))),
        }
    }

    /// Labels as MATLAB's `string()` writes them (numbers with
    /// [`matlab_number_label`]).
    pub fn to_text(&self) -> Vec<String> {
        match self {
            Labels::Numeric(v) => v.iter().map(|x| matlab_number_label(*x)).collect(),
            Labels::Text(v) => v.clone(),
        }
    }

    /// Position of each label in `classes` (`ismember`), None when absent.
    /// Both must be of the same family.
    pub fn positions_in(&self, classes: &Labels) -> Vec<Option<usize>> {
        match (self, classes) {
            (Labels::Numeric(v), Labels::Numeric(c)) => {
                v.iter().map(|x| c.iter().position(|y| y == x)).collect()
            }
            (Labels::Text(v), Labels::Text(c)) => {
                v.iter().map(|x| c.iter().position(|y| y == x)).collect()
            }
            _ => vec![None; self.len()],
        }
    }

    /// Whether label `i` equals label `j` of `other` (same family).
    pub fn same(&self, i: usize, other: &Labels, j: usize) -> bool {
        match (self, other) {
            (Labels::Numeric(a), Labels::Numeric(b)) => a[i] == b[j],
            (Labels::Text(a), Labels::Text(b)) => a[i] == b[j],
            _ => false,
        }
    }
}

/// MATLAB's `string()` of a double: integers below 1e15 in full; other
/// values to num2str's number of significant digits,
/// `max(1, floor(log10|x|) + 1) + 4`, as C's `%g` writes them (rounded half
/// to even on the exact binary value); `NaN`, `Inf`, `-Inf`. The same rule
/// as `matlabNumberLabel` in web/patworks.js.
pub fn matlab_number_label(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Inf" } else { "-Inf" }.into();
    }
    if x.fract() == 0.0 && x.abs() < 1e15 {
        return format!("{}", x as i64);
    }
    // floor(log10|x|) from the exact decimal expansion of the leading digit.
    let magnitude: i32 = format!("{:e}", x.abs())
        .split('e')
        .nth(1)
        .and_then(|e| e.parse().ok())
        .unwrap_or(0);
    let precision = (magnitude + 1).max(1).saturating_add(4).min(16) as usize;
    format_g(x, precision)
}

/// C's `printf("%.<precision>g", x)` for a finite `x`.
fn format_g(x: f64, precision: usize) -> String {
    let e_form = format!("{:.*e}", precision - 1, x);
    let (mantissa, exponent) = e_form.split_once('e').unwrap();
    let exponent: i32 = exponent.parse().unwrap();
    let strip = |s: &str| -> String {
        if s.contains('.') {
            s.trim_end_matches('0').trim_end_matches('.').to_string()
        } else {
            s.to_string()
        }
    };
    if exponent < -4 || exponent >= precision as i32 {
        let sign = if exponent < 0 { '-' } else { '+' };
        format!("{}e{sign}{:02}", strip(mantissa), exponent.abs())
    } else {
        strip(&format!(
            "{:.*}",
            (precision as i32 - 1 - exponent) as usize,
            x
        ))
    }
}

// ------------------------------------------------------------------ inputs

/// `labelInputs.m`'s `family`: nonempty, numbers finite.
fn check_family(labels: &Labels) -> Result<()> {
    if labels.is_empty() {
        return Err(invalid_labels("Class labels must be nonempty vectors."));
    }
    if let Labels::Numeric(v) = labels {
        if v.iter().any(|x| !x.is_finite()) {
            return Err(invalid_labels(
                "Numeric class labels must be finite and real.",
            ));
        }
    }
    Ok(())
}

/// `+metrics/+internal/labelInputs.m`: checked labels and the class order
/// (the sorted union of the labels, or `class_order`).
fn label_inputs(
    truth: &Labels,
    prediction: &Labels,
    class_order: Option<&Labels>,
) -> Result<Labels> {
    check_family(truth)?;
    check_family(prediction)?;
    if truth.is_numeric() != prediction.is_numeric() || truth.len() != prediction.len() {
        return Err(invalid_labels(
            "Truth and predictions must be equally sized vectors from compatible label families.",
        ));
    }
    let order = match class_order {
        Some(order) if !order.is_empty() => order,
        _ => return Ok(union_sorted(truth, prediction)),
    };
    check_family(order)?;
    if order.is_numeric() != truth.is_numeric() {
        return Err(class_order_error(
            "ClassOrder must use the same label family as the responses.",
        ));
    }
    if order.unique_sorted().len() != order.len() {
        return Err(class_order_error("ClassOrder must contain unique labels."));
    }
    let known = |labels: &Labels| labels.positions_in(order).iter().all(Option::is_some);
    if !known(truth) || !known(prediction) {
        return Err(Error::new(
            "patworks:metrics:UnknownClass",
            "ClassOrder must include every true and predicted label.",
        ));
    }
    Ok(order.clone())
}

fn class_order_error(message: &str) -> Error {
    Error::new("patworks:metrics:ClassOrder", message.to_string())
}

fn union_sorted(a: &Labels, b: &Labels) -> Labels {
    match (a, b) {
        (Labels::Numeric(x), Labels::Numeric(y)) => {
            Labels::Numeric([x.as_slice(), y].concat()).unique_sorted()
        }
        _ => Labels::Text([a.to_text(), b.to_text()].concat()).unique_sorted(),
    }
}

/// `+metrics/+internal/weights.m`: one finite nonnegative weight per sample
/// with a finite positive sum (all ones without weights).
pub fn check_weights(weights: Option<&[f64]>, count: usize) -> Result<(Vec<f64>, f64)> {
    let w = match weights {
        None => vec![1.0; count],
        Some(w) => {
            if w.len() != count || w.iter().any(|v| !v.is_finite() || *v < 0.0) {
                return Err(Error::new(
                    "patworks:metrics:InvalidWeights",
                    "SampleWeights must contain one finite nonnegative numeric weight per sample.",
                ));
            }
            w.to_vec()
        }
    };
    let total = w.iter().fold(0.0, |s, v| s + v);
    if !total.is_finite() || total <= 0.0 {
        return Err(Error::new(
            "patworks:metrics:InvalidWeights",
            "SampleWeights must have a finite positive sum.",
        ));
    }
    Ok((w, total))
}

// ------------------------------------------------------------------ confusion matrix

/// Port of `patworks.metrics.confusionMatrix`: `counts[i][j]` (row-major
/// K x K) is the number (or summed weight) of samples of true class `i`
/// predicted as class `j`, with the class order returned beside it.
pub fn confusion_matrix(
    truth: &Labels,
    prediction: &Labels,
    sample_weights: Option<&[f64]>,
    class_order: Option<&Labels>,
) -> Result<(Mat, Labels)> {
    let classes = label_inputs(truth, prediction, class_order)?;
    let (weights, _) = check_weights(sample_weights, truth.len())?;
    let k = classes.len();
    let t = truth.positions_in(&classes);
    let p = prediction.positions_in(&classes);
    let mut counts = Mat::zeros(k, k);
    for i in 0..truth.len() {
        // Every label is in `classes` (label_inputs checked it).
        let (a, b) = (t[i].unwrap(), p[i].unwrap());
        counts.data[a * k + b] += weights[i];
    }
    Ok((counts, classes))
}

// ------------------------------------------------------------------ evaluate

/// What `[value, details] = evaluate(...)` returns for a classification
/// metric (and `matthewsCorrelation`'s `ClassMCC`).
#[derive(Clone, Debug, PartialEq)]
pub struct ClassEvaluation {
    pub definition: Definition,
    pub value: f64,
    pub sample_count: usize,
    pub positive_weight_count: usize,
    pub total_weight: f64,
    /// K x K, true classes in rows (summed weights with weights).
    pub confusion_matrix: Mat,
    pub class_order: Labels,
    /// Per class: correct over support; NaN for a class without members.
    pub class_recall: Vec<f64>,
    /// Per class: the binary MCC of that class against the rest.
    pub class_mcc: Vec<f64>,
}

/// The classification branch of `patworks.metrics.evaluate`:
/// `"accuracy"`, `"balancedAccuracy"` or `"mcc"` (any spelling
/// `definition` accepts). Regression metrics are refused here
/// (`patworks:metrics:InvalidOption`); [`crate::metrics::evaluate`] computes
/// them.
pub fn evaluate_classes(
    truth: &Labels,
    prediction: &Labels,
    metric: &str,
    sample_weights: Option<&[f64]>,
    class_order: Option<&Labels>,
) -> Result<ClassEvaluation> {
    let definition = definition(metric)?;
    if definition.task != "classification" {
        if class_order.is_some_and(|o| !o.is_empty()) {
            return Err(class_order_error(
                "ClassOrder is available only for classification metrics.",
            ));
        }
        return Err(Error::new(
            "patworks:metrics:InvalidOption",
            format!(
                "{} is a regression metric; class labels take accuracy, balancedAccuracy or mcc.",
                definition.name
            ),
        ));
    }
    let (counts, classes) = confusion_matrix(truth, prediction, sample_weights, class_order)?;
    let (weights, total_weight) = check_weights(sample_weights, truth.len())?;
    let k = classes.len();
    let support: Vec<f64> = (0..k).map(|i| row_sum(&counts, i)).collect();
    let diag: Vec<f64> = (0..k).map(|i| counts.get(i, i)).collect();
    let recall: Vec<f64> = (0..k).map(|i| diag[i] / support[i]).collect();
    let value = match definition.metric {
        Metric::Accuracy => diag.iter().fold(0.0, |s, v| s + v) / total_weight,
        Metric::Mcc => matthews_from_counts(&counts),
        _ => {
            let present: Vec<f64> = (0..k)
                .filter(|&i| support[i] > 0.0)
                .map(|i| recall[i])
                .collect();
            present.iter().fold(0.0, |s, v| s + v) / present.len() as f64
        }
    };
    let total: f64 = counts.data.iter().fold(0.0, |s, v| s + v);
    let class_mcc = (0..k)
        .map(|i| {
            let tp = diag[i];
            let fn_ = support[i] - tp;
            let fp = column_sum(&counts, i) - tp;
            one_vs_rest_matthews(tp, fn_, fp, total - tp - fn_ - fp)
        })
        .collect();
    Ok(ClassEvaluation {
        definition,
        value,
        sample_count: truth.len(),
        positive_weight_count: weights.iter().filter(|w| **w != 0.0).count(),
        total_weight,
        confusion_matrix: counts,
        class_order: classes,
        class_recall: recall,
        class_mcc,
    })
}

fn row_sum(m: &Mat, i: usize) -> f64 {
    m.row(i).iter().fold(0.0, |s, v| s + v)
}

fn column_sum(m: &Mat, j: usize) -> f64 {
    (0..m.rows).fold(0.0, |s, i| s + m.get(i, j))
}

/// `+metrics/+internal/matthewsFromCounts.m`: Gorodkin's R_K of a square
/// confusion matrix (true classes in rows), NaN when only one class is
/// predicted or true, clamped to [-1, 1].
pub fn matthews_from_counts(counts: &Mat) -> f64 {
    let k = counts.rows;
    let predicted: Vec<f64> = (0..k).map(|j| column_sum(counts, j)).collect();
    let truth: Vec<f64> = (0..k).map(|i| row_sum(counts, i)).collect();
    let sum = |v: &[f64]| v.iter().fold(0.0, |s, x| s + x);
    let (sp, st) = (sum(&predicted), sum(&truth));
    // Left-to-right sums, as MATLAB's sum of a short row.
    let (mut spread_predicted, mut spread_truth, mut trace, mut cross) = (0.0, 0.0, 0.0, 0.0);
    for i in 0..k {
        spread_predicted += predicted[i] * (sp - predicted[i]);
        spread_truth += truth[i] * (st - truth[i]);
        trace += counts.get(i, i);
        cross += predicted[i] * truth[i];
    }
    let numerator = trace * st - cross;
    if !(spread_predicted > 0.0 && spread_truth > 0.0) {
        return f64::NAN;
    }
    (numerator / (spread_predicted.sqrt() * spread_truth.sqrt())).clamp(-1.0, 1.0)
}

/// `+metrics/+internal/oneVsRestMatthews.m`: the binary MCC, NaN where a
/// factor of the denominator is zero.
pub fn one_vs_rest_matthews(tp: f64, fn_: f64, fp: f64, tn: f64) -> f64 {
    let numerator = tp * tn - fp * fn_;
    let denominator = (tp + fp).sqrt() * (tp + fn_).sqrt() * (tn + fp).sqrt() * (tn + fn_).sqrt();
    if denominator.is_nan() || denominator <= 0.0 {
        return f64::NAN;
    }
    (numerator / denominator).clamp(-1.0, 1.0)
}

// ------------------------------------------------------------------ report

/// What the report compares: one assigned label per sample, or (membership)
/// an n x K acceptance matrix, one column per class of `classes`.
#[derive(Clone, Debug, PartialEq)]
pub enum Assignment {
    /// One label per sample; NaN (numbers) or "" (text) is "not assigned".
    Labels(Labels),
    /// Row-major n x K: `accepted[i * K + k]` when class model `k` accepts
    /// sample `i`.
    Membership { accepted: Vec<bool>, classes: usize },
}

/// One row of the report's `PerClass` table.
#[derive(Clone, Debug, PartialEq)]
pub struct ClassRow {
    pub class: String,
    pub support: f64,
    pub assigned: f64,
    pub tp: f64,
    pub fn_: f64,
    pub fp: f64,
    pub tn: f64,
    pub sensitivity: f64,
    pub specificity: f64,
    pub precision: f64,
    pub f1: f64,
    pub mcc: f64,
    pub not_assigned: f64,
    pub multiple: f64,
}

/// Port of `patworks.metrics.classificationReport`.
#[derive(Clone, Debug, PartialEq)]
pub struct ClassificationReport {
    pub per_class: Vec<ClassRow>,
    pub accuracy: f64,
    pub balanced_accuracy: f64,
    pub macro_f1: f64,
    /// NaN with a membership matrix and when undefined.
    pub mcc: f64,
    pub num_samples: usize,
    pub num_not_assigned: usize,
    pub num_multiple: usize,
    pub num_outside: usize,
    /// Row-major, `row_classes.len()` x (`classes.len()` + 1); the last
    /// column is "Not assigned".
    pub counts: Mat,
    pub row_classes: Vec<String>,
    pub classes: Vec<String>,
    /// "labels" or "membership".
    pub mode: &'static str,
}

/// `classificationReport.m`'s `textLabels`.
fn text_labels(labels: &Labels, name: &str, allow_missing: bool) -> Result<Vec<String>> {
    if labels.is_empty() {
        return Err(invalid_labels(format!(
            "{name} must be a nonempty vector of class labels."
        )));
    }
    if let Labels::Numeric(v) = labels {
        if !allow_missing && v.iter().any(|x| !x.is_finite()) {
            return Err(invalid_labels(format!(
                "Numeric class labels in {name} must be finite and real."
            )));
        }
    }
    Ok(labels.to_text())
}

/// Port of `patworks.metrics.classificationReport(TRUE, PREDICTED,
/// Classes=C)`: per class support, assignments, TP, FN, FP, TN,
/// sensitivity, specificity, precision, F1 and one-vs-rest MCC, and the
/// overall accuracy, balanced accuracy, macro F1 and MCC. Labels are
/// compared as text (MATLAB `string`), so numeric true classes match text
/// predictions. `classes` is required with a membership matrix.
pub fn classification_report(
    truth: &Labels,
    predicted: &Assignment,
    classes: Option<&Labels>,
) -> Result<ClassificationReport> {
    let classes = classes.filter(|c| !c.is_empty());
    let truth_text = text_labels(truth, "TRUE", false)?;
    if truth_text.iter().any(String::is_empty) {
        return Err(invalid_labels(
            "Every sample needs a true class (no missing or empty labels).",
        ));
    }
    let n = truth_text.len();
    let (class_list, accepted, membership) = match predicted {
        Assignment::Membership {
            accepted,
            classes: k,
        } => {
            let class_list = match classes {
                Some(c) => text_labels(c, "Classes", false)?,
                None => {
                    return Err(invalid_labels(
                        "A membership matrix needs Classes, one per column.",
                    ))
                }
            };
            if accepted.len() != n * k || *k != class_list.len() {
                return Err(invalid_labels(format!(
                    "MEMBERSHIP must be {n}-by-{}: one row per sample and one column per class in Classes.",
                    class_list.len()
                )));
            }
            (class_list, accepted.clone(), true)
        }
        Assignment::Labels(labels) => {
            if labels.len() != n {
                return Err(invalid_labels(format!(
                    "PREDICTED must hold one label per sample ({n}), or be a logical membership matrix with Classes."
                )));
            }
            let mut text = text_labels(labels, "PREDICTED", true)?;
            let unassigned: Vec<bool> = match labels {
                Labels::Numeric(v) => v.iter().map(|x| x.is_nan()).collect(),
                Labels::Text(v) => v.iter().map(String::is_empty).collect(),
            };
            for (t, u) in text.iter_mut().zip(&unassigned) {
                if *u {
                    t.clear();
                }
            }
            let class_list = match classes {
                None => match (truth, labels) {
                    (Labels::Numeric(t), Labels::Numeric(p)) => {
                        let values: Vec<f64> = t
                            .iter()
                            .chain(p.iter().filter(|x| !x.is_nan()))
                            .copied()
                            .collect();
                        Labels::Numeric(values).unique_sorted().to_text()
                    }
                    _ => {
                        let assigned = (0..n).filter(|&i| !unassigned[i]).map(|i| text[i].clone());
                        match Labels::Text(truth_text.iter().cloned().chain(assigned).collect())
                            .unique_sorted()
                        {
                            Labels::Text(v) => v,
                            Labels::Numeric(_) => unreachable!(),
                        }
                    }
                },
                Some(c) => {
                    let c = text_labels(c, "Classes", false)?;
                    let known = |s: &String| c.contains(s);
                    if !truth_text.iter().all(known)
                        || !(0..n).filter(|&i| !unassigned[i]).all(|i| known(&text[i]))
                    {
                        return Err(Error::new(
                            "patworks:metrics:UnknownClass",
                            "Classes must include every true and assigned label.",
                        ));
                    }
                    c
                }
            };
            let k = class_list.len();
            let mut accepted = vec![false; n * k];
            for i in 0..n {
                for (c, class) in class_list.iter().enumerate() {
                    accepted[i * k + c] = !unassigned[i] && text[i] == *class;
                }
            }
            (class_list, accepted, false)
        }
    };
    let k = class_list.len();
    if (0..k).any(|c| class_list[..c].contains(&class_list[c])) {
        return Err(class_order_error("Classes must contain unique labels."));
    }
    let member = |i: usize, c: usize| truth_text[i] == class_list[c];
    let accepted_count: Vec<usize> = (0..n)
        .map(|i| (0..k).filter(|&c| accepted[i * k + c]).count())
        .collect();
    let ratio = |a: f64, b: f64| if b == 0.0 { f64::NAN } else { a / b };
    let mut per_class = Vec::with_capacity(k);
    for (c, class) in class_list.iter().enumerate() {
        let count = |f: &dyn Fn(usize) -> bool| (0..n).filter(|&i| f(i)).count() as f64;
        let support = count(&|i| member(i, c));
        let assigned = count(&|i| accepted[i * k + c]);
        let tp = count(&|i| member(i, c) && accepted[i * k + c]);
        let fn_ = support - tp;
        let fp = assigned - tp;
        let tn = n as f64 - tp - fn_ - fp;
        per_class.push(ClassRow {
            class: class.clone(),
            support,
            assigned,
            tp,
            fn_,
            fp,
            tn,
            sensitivity: ratio(tp, support),
            specificity: ratio(tn, tn + fp),
            precision: ratio(tp, assigned),
            f1: ratio(2.0 * tp, 2.0 * tp + fp + fn_),
            mcc: one_vs_rest_matthews(tp, fn_, fp, tn),
            not_assigned: count(&|i| member(i, c) && accepted_count[i] == 0),
            multiple: count(&|i| member(i, c) && accepted_count[i] > 1),
        });
    }
    let correct = (0..n)
        .filter(|&i| accepted_count[i] == 1 && (0..k).any(|c| member(i, c) && accepted[i * k + c]))
        .count();
    let mean = |values: Vec<f64>| values.iter().fold(0.0, |s, v| s + v) / values.len() as f64;
    let present: Vec<&ClassRow> = per_class.iter().filter(|r| r.support > 0.0).collect();
    let outside: Vec<usize> = (0..n).filter(|&i| !(0..k).any(|c| member(i, c))).collect();
    let mut row_classes = class_list.clone();
    if !outside.is_empty() {
        if let Labels::Text(extra) =
            Labels::Text(outside.iter().map(|&i| truth_text[i].clone()).collect()).unique_sorted()
        {
            row_classes.extend(extra);
        }
    }
    let mut counts = Mat::zeros(row_classes.len(), k + 1);
    for i in 0..n {
        let r = row_classes
            .iter()
            .position(|c| *c == truth_text[i])
            .unwrap();
        for c in 0..k {
            if accepted[i * k + c] {
                counts.data[r * (k + 1) + c] += 1.0;
            }
        }
        if accepted_count[i] == 0 {
            counts.data[r * (k + 1) + k] += 1.0;
        }
    }
    let mcc = if membership {
        f64::NAN
    } else {
        // Square: "Not assigned" is one more class, without members.
        let mut square = Mat::zeros(k + 1, k + 1);
        square.data[..counts.data.len()].copy_from_slice(&counts.data);
        matthews_from_counts(&square)
    };
    Ok(ClassificationReport {
        accuracy: correct as f64 / n as f64,
        balanced_accuracy: mean(present.iter().map(|r| r.sensitivity).collect()),
        macro_f1: mean(present.iter().map(|r| r.f1).collect()),
        mcc,
        num_samples: n,
        num_not_assigned: accepted_count.iter().filter(|c| **c == 0).count(),
        num_multiple: accepted_count.iter().filter(|c| **c > 1).count(),
        num_outside: outside.len(),
        counts,
        row_classes,
        classes: class_list,
        mode: if membership { "membership" } else { "labels" },
        per_class,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(v: &[&str]) -> Labels {
        Labels::Text(v.iter().map(|s| s.to_string()).collect())
    }

    #[test]
    fn number_labels_follow_matlab_string() {
        for (x, s) in [
            (2.0, "2"),
            (-0.0, "0"),
            (1.0 / 3.0, "0.33333"),
            (1.00001, "1"),
            (0.828125, "0.82812"),
            (123456.7, "123456.7"),
            (1e-5, "1e-05"),
            (2.5e20, "2.5e+20"),
            (f64::NAN, "NaN"),
            (f64::NEG_INFINITY, "-Inf"),
        ] {
            assert_eq!(matlab_number_label(x), s, "{x}");
        }
    }

    #[test]
    fn text_sorts_by_utf16_code_units() {
        // U+FF5E sorts after U+1F600 by code point, before it in UTF-16.
        let labels = text(&["\u{1F600}", "\u{FF5E}", "b", "B"]);
        assert_eq!(
            labels.unique_sorted(),
            text(&["B", "b", "\u{1F600}", "\u{FF5E}"])
        );
    }

    #[test]
    fn mixed_families_and_missing_text_are_refused() {
        let mixed = Value::parse(r#"[1, "a"]"#).unwrap();
        assert!(Labels::from_json(&mixed).is_err());
        let missing = Value::parse(r#"["a", null]"#).unwrap();
        assert!(Labels::from_json(&missing).is_err());
        let numbers = Value::parse("[1, null, -0]").unwrap();
        let Labels::Numeric(v) = Labels::from_json(&numbers).unwrap() else {
            panic!()
        };
        assert!(v[1].is_nan() && v[2].to_bits() == 0);
    }
}
