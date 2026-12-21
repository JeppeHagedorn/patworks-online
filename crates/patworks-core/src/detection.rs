//! Detection threshold, sensitivity and specificity of a continuous score.
//! Port of `patworks.metrics.detectionPerformance`.
//!
//! Each observation has a score (larger = more likely positive) and a true
//! status. The threshold maximises Youden's J (sensitivity + specificity - 1)
//! on the calibration cohort, or the sensitivity at a false-positive cap, or
//! is given; `score >= threshold` is positive. The threshold is then applied
//! unchanged to every cohort, per row and (with specimen ids) per specimen:
//! a specimen's score is the largest score of its callable rows, it is
//! positive if any of its rows is, and a no-call when none of its rows is
//! callable.
//!
//! Curves follow PATworks exactly: callable rows sorted by descending score,
//! one point per distinct score plus (Inf, 0, 0); ties between equal optima
//! go to the highest threshold (the first point within 8 eps of the best);
//! ROC area by the trapezoid rule, average precision as
//! `sum(diff(recall) .* precision(2:end))`. Sensitivity and specificity leave
//! no-calls out; DetectedPerPositive and FalseAlarmsPerBlank divide by all
//! positives and negatives.
//!
//! Labels (cohorts, specimen ids) arrive as text, already validated by the
//! caller (`web/patworks.js` checks for missing labels and repeated
//! original rows).

use crate::error::{Error, Result};
use crate::sort::sort_indices_by;

/// One population (the rows, or the specimens) of the analysis.
#[derive(Clone, Debug)]
pub struct Population {
    pub cohort: Vec<String>,
    pub truth: Vec<bool>,
    /// NaN for a specimen without a callable row.
    pub score: Vec<f64>,
    pub no_call: Vec<bool>,
    /// "TP", "FP", "TN", "FN" or "no-call".
    pub outcome: Vec<&'static str>,
}

/// Specimen-level columns beyond the population's.
#[derive(Clone, Debug)]
pub struct Specimens {
    pub population: Population,
    /// Specimen ids in first-appearance order.
    pub ids: Vec<String>,
    pub rows: Vec<usize>,
    pub called_rows: Vec<usize>,
    pub no_call_rows: Vec<usize>,
}

/// An operating curve (PATworks `Curves`).
#[derive(Clone, Debug)]
pub struct Curve {
    pub cohort: String,
    /// "row" or "specimen".
    pub unit: &'static str,
    pub threshold: Vec<f64>,
    pub true_positive: Vec<f64>,
    pub false_positive: Vec<f64>,
    pub recall: Vec<f64>,
    pub false_positive_rate: Vec<f64>,
    pub precision: Vec<f64>,
    pub roc_area: f64,
    pub average_precision: f64,
}

/// One row of PATworks' `Summary`.
#[derive(Clone, Debug)]
pub struct OperatingPoint {
    pub cohort: String,
    pub unit: &'static str,
    pub total: usize,
    pub positives: usize,
    pub negatives: usize,
    pub tp: usize,
    pub fp: usize,
    pub tn: usize,
    pub fn_: usize,
    pub positive_no_calls: usize,
    pub negative_no_calls: usize,
    pub coverage: f64,
    pub sensitivity: f64,
    pub specificity: f64,
    pub precision: f64,
    pub detected_per_positive: f64,
    pub false_alarms_per_blank: f64,
    pub roc_area: f64,
    pub average_precision: f64,
}

#[derive(Clone, Debug)]
pub struct DetectionOptions {
    /// One cohort label per row.
    pub cohort: Vec<String>,
    pub calibration_cohort: String,
    pub threshold: Option<f64>,
    pub max_false_positive_rate: Option<f64>,
    /// One specimen id per row, or none.
    pub specimen_ids: Option<Vec<String>>,
    /// Choose the threshold on specimens rather than rows.
    pub calibrate_on_specimens: bool,
    pub no_call: Vec<bool>,
}

#[derive(Clone, Debug)]
pub struct DetectionPerformance {
    pub threshold: f64,
    /// "youden", "max-sensitivity-at-fpr" or "fixed".
    pub selection_method: &'static str,
    pub rows: Population,
    pub specimens: Option<Specimens>,
    pub summary: Vec<OperatingPoint>,
    pub curves: Vec<Curve>,
}

fn identity(message: &str) -> Error {
    Error::new("patworks:metrics:DetectionIdentity", message.to_string())
}

/// First-appearance codes of `labels` and the distinct labels.
fn stable_unique(labels: &[String]) -> (Vec<usize>, Vec<String>) {
    let mut names: Vec<String> = Vec::new();
    let codes = labels
        .iter()
        .map(|label| match names.iter().position(|n| n == label) {
            Some(k) => k,
            None => {
                names.push(label.clone());
                names.len() - 1
            }
        })
        .collect();
    (codes, names)
}

fn aggregate_specimens(rows: &Population, ids: &[String]) -> Result<Specimens> {
    let (group, names) = stable_unique(ids);
    let k = names.len();
    let mut first = vec![usize::MAX; k];
    for (i, &g) in group.iter().enumerate() {
        if first[g] == usize::MAX {
            first[g] = i;
        }
    }
    if group
        .iter()
        .enumerate()
        .any(|(i, &g)| rows.cohort[i] != rows.cohort[first[g]])
    {
        return Err(Error::new(
            "patworks:metrics:DetectionLeakage",
            "All rows of a specimen must share a cohort.",
        ));
    }
    let mut count = vec![0usize; k];
    let mut called = vec![0usize; k];
    let mut positive = vec![false; k];
    let mut score = vec![f64::NEG_INFINITY; k];
    for (i, &g) in group.iter().enumerate() {
        count[g] += 1;
        if !rows.no_call[i] {
            called[g] += 1;
            score[g] = score[g].max(rows.score[i]);
        }
        positive[g] |= rows.truth[i];
    }
    for g in 0..k {
        if called[g] == 0 {
            score[g] = f64::NAN;
        }
    }
    Ok(Specimens {
        population: Population {
            cohort: first.iter().map(|&i| rows.cohort[i].clone()).collect(),
            truth: positive,
            score,
            no_call: called.iter().map(|&c| c == 0).collect(),
            outcome: Vec::new(),
        },
        ids: names,
        no_call_rows: count.iter().zip(&called).map(|(n, c)| n - c).collect(),
        rows: count,
        called_rows: called,
    })
}

/// The operating curve of `members` (positions into `p`).
fn operating_curve(p: &Population, members: &[usize]) -> Curve {
    let mut callable: Vec<usize> = members.iter().copied().filter(|&i| !p.no_call[i]).collect();
    // Descending score, stable (MATLAB sort 'descend' keeps tie order).
    sort_indices_by(&mut callable, &mut |a, b| p.score[b].total_cmp(&p.score[a]));
    let score: Vec<f64> = callable.iter().map(|&i| p.score[i]).collect();
    let truth: Vec<bool> = callable.iter().map(|&i| p.truth[i]).collect();
    let mut threshold = vec![f64::INFINITY];
    let mut tp = vec![0.0];
    let mut fp = vec![0.0];
    let mut positives = 0usize;
    for k in 0..score.len() {
        positives += usize::from(truth[k]);
        let end = k + 1 == score.len() || score[k + 1] != score[k];
        if end {
            threshold.push(score[k]);
            tp.push(positives as f64);
            fp.push((k + 1 - positives) as f64);
        }
    }
    let n_pos = truth.iter().filter(|&&t| t).count() as f64;
    let n_neg = truth.len() as f64 - n_pos;
    let recall: Vec<f64> = tp.iter().map(|t| t / n_pos).collect();
    let fpr: Vec<f64> = fp.iter().map(|f| f / n_neg).collect();
    let precision: Vec<f64> = tp.iter().zip(&fp).map(|(t, f)| t / (t + f)).collect();
    let mut roc = f64::NAN;
    if n_pos > 0.0 && n_neg > 0.0 {
        roc = (1..fpr.len())
            .map(|k| (fpr[k] - fpr[k - 1]) * (recall[k] + recall[k - 1]) / 2.0)
            .sum();
    }
    let mut ap = f64::NAN;
    if n_pos > 0.0 {
        ap = (1..recall.len())
            .map(|k| (recall[k] - recall[k - 1]) * precision[k])
            .sum();
    }
    Curve {
        cohort: String::new(),
        unit: "row",
        threshold,
        true_positive: tp,
        false_positive: fp,
        recall,
        false_positive_rate: fpr,
        precision,
        roc_area: roc,
        average_precision: ap,
    }
}

fn select_threshold(p: &Population, options: &DetectionOptions) -> Result<(f64, &'static str)> {
    if let Some(t) = options.threshold {
        if options.max_false_positive_rate.is_some() {
            return Err(Error::new(
                "patworks:metrics:DetectionThreshold",
                "Use a fixed threshold or a calibration false-positive cap.",
            ));
        }
        if t.is_nan() {
            return Err(Error::new(
                "MATLAB:expectedNonNaN",
                "Threshold must not be NaN.",
            ));
        }
        return Ok((t, "fixed"));
    }
    let members: Vec<usize> = (0..p.truth.len())
        .filter(|&i| p.cohort[i] == options.calibration_cohort)
        .collect();
    let active: Vec<bool> = members
        .iter()
        .filter(|&&i| !p.no_call[i])
        .map(|&i| p.truth[i])
        .collect();
    if !active.iter().any(|&t| t) || !active.iter().any(|&t| !t) {
        return Err(Error::new(
            "patworks:metrics:DetectionCalibration",
            "Threshold selection requires callable positives and negatives in the calibration cohort. Alternatively supply Threshold.",
        ));
    }
    let curve = operating_curve(p, &members);
    let (objective, feasible, method): (Vec<f64>, Vec<bool>, &'static str) =
        match options.max_false_positive_rate {
            None => (
                curve
                    .recall
                    .iter()
                    .zip(&curve.false_positive_rate)
                    .map(|(r, f)| r - f)
                    .collect(),
                vec![true; curve.recall.len()],
                "youden",
            ),
            Some(cap) => {
                if !(cap.is_finite() && (0.0..=1.0).contains(&cap)) {
                    return Err(Error::new(
                        "MATLAB:notLessEqual",
                        "MaxFalsePositiveRate must be a finite number from 0 to 1.",
                    ));
                }
                (
                    curve.recall.clone(),
                    curve
                        .false_positive_rate
                        .iter()
                        .map(|f| *f <= cap)
                        .collect(),
                    "max-sensitivity-at-fpr",
                )
            }
        };
    let best = objective
        .iter()
        .zip(&feasible)
        .filter(|(_, &f)| f)
        .fold(f64::NEG_INFINITY, |m, (v, _)| m.max(*v));
    let tolerance = 8.0 * crate::spectral_distance::spacing(best.abs().max(1.0));
    let index = (0..objective.len())
        .find(|&k| feasible[k] && objective[k] >= best - tolerance)
        .unwrap_or(0);
    Ok((curve.threshold[index], method))
}

fn decisions(p: &mut Population, threshold: f64) {
    p.outcome = (0..p.truth.len())
        .map(|i| {
            if p.no_call[i] {
                return "no-call";
            }
            match (p.score[i] >= threshold, p.truth[i]) {
                (true, true) => "TP",
                (true, false) => "FP",
                (false, true) => "FN",
                (false, false) => "TN",
            }
        })
        .collect();
}

fn operating_point(p: &Population, members: &[usize], curve: &Curve) -> OperatingPoint {
    let total = members.len();
    let count = |f: &dyn Fn(usize) -> bool| members.iter().filter(|&&i| f(i)).count();
    let pos = count(&|i| p.truth[i]);
    let neg = total - pos;
    let tp = count(&|i| p.outcome[i] == "TP");
    let fp = count(&|i| p.outcome[i] == "FP");
    let tn = count(&|i| p.outcome[i] == "TN");
    let fn_ = count(&|i| p.outcome[i] == "FN");
    let pos_nc = count(&|i| p.no_call[i] && p.truth[i]);
    let neg_nc = count(&|i| p.no_call[i] && !p.truth[i]);
    let r = |a: usize, b: usize| a as f64 / b as f64;
    OperatingPoint {
        cohort: curve.cohort.clone(),
        unit: curve.unit,
        total,
        positives: pos,
        negatives: neg,
        tp,
        fp,
        tn,
        fn_,
        positive_no_calls: pos_nc,
        negative_no_calls: neg_nc,
        coverage: r(total - pos_nc - neg_nc, total),
        sensitivity: r(tp, tp + fn_),
        specificity: r(tn, tn + fp),
        precision: r(tp, tp + fp),
        detected_per_positive: r(tp, pos),
        false_alarms_per_blank: r(fp, neg),
        roc_area: curve.roc_area,
        average_precision: curve.average_precision,
    }
}

/// `detectionPerformance(truth, scores, ...)`. NaN scores need a no-call;
/// infinite scores are refused (`patworks:metrics:DetectionScores`).
pub fn detection_performance(
    truth: &[bool],
    scores: &[f64],
    options: &DetectionOptions,
) -> Result<DetectionPerformance> {
    let n = scores.len();
    if n == 0 {
        return Err(Error::new(
            "patworks:metrics:DetectionScores",
            "Supply one continuous score per observation.",
        ));
    }
    if truth.len() != n || options.no_call.len() != n {
        return Err(Error::new(
            "patworks:metrics:DetectionLabels",
            "isPositive and NoCall must contain one logical or 0/1 value per row.",
        ));
    }
    if scores
        .iter()
        .zip(&options.no_call)
        .any(|(s, &nc)| s.is_infinite() || (s.is_nan() && !nc))
    {
        return Err(Error::new(
            "patworks:metrics:DetectionScores",
            "NaN scores require an explicit no-call. Infinite scores are invalid.",
        ));
    }
    if options.cohort.len() != n {
        return Err(identity("Supply one cohort per observation."));
    }
    let mut rows = Population {
        cohort: options.cohort.clone(),
        truth: truth.to_vec(),
        score: scores.to_vec(),
        no_call: options.no_call.clone(),
        outcome: Vec::new(),
    };
    let mut specimens = match &options.specimen_ids {
        Some(ids) => {
            if ids.len() != n {
                return Err(identity("Supply one specimen identifier per observation."));
            }
            Some(aggregate_specimens(&rows, ids)?)
        }
        None if options.calibrate_on_specimens => {
            return Err(identity("Specimen calibration requires SpecimenIDs."));
        }
        None => None,
    };
    let (threshold, method) = match (&specimens, options.calibrate_on_specimens) {
        (Some(s), true) => select_threshold(&s.population, options)?,
        _ => select_threshold(&rows, options)?,
    };
    decisions(&mut rows, threshold);
    if let Some(s) = specimens.as_mut() {
        decisions(&mut s.population, threshold);
    }
    let (_, names) = stable_unique(&options.cohort);
    let mut summary = Vec::new();
    let mut curves = Vec::new();
    let mut populations: Vec<(&Population, &'static str)> = vec![(&rows, "row")];
    if let Some(s) = &specimens {
        populations.push((&s.population, "specimen"));
    }
    for (population, unit) in populations {
        for name in &names {
            let members: Vec<usize> = (0..population.cohort.len())
                .filter(|&i| &population.cohort[i] == name)
                .collect();
            let mut curve = operating_curve(population, &members);
            curve.cohort = name.clone();
            curve.unit = unit;
            summary.push(operating_point(population, &members, &curve));
            curves.push(curve);
        }
    }
    Ok(DetectionPerformance {
        threshold,
        selection_method: method,
        rows,
        specimens,
        summary,
        curves,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(n: usize) -> DetectionOptions {
        DetectionOptions {
            cohort: vec!["calibration".into(); n],
            calibration_cohort: "calibration".into(),
            threshold: None,
            max_false_positive_rate: None,
            specimen_ids: None,
            calibrate_on_specimens: false,
            no_call: vec![false; n],
        }
    }

    #[test]
    fn tie_groups_have_correct_curves_and_areas() {
        // DetectionPerformanceTest.tieGroupsHaveCorrectCurvesAndAreas
        let r = detection_performance(
            &[true, false, true, false],
            &[0.9, 0.7, 0.7, 0.2],
            &options(4),
        )
        .unwrap();
        let c = &r.curves[0];
        assert_eq!(c.threshold, vec![f64::INFINITY, 0.9, 0.7, 0.2]);
        assert_eq!(c.true_positive, vec![0.0, 1.0, 2.0, 2.0]);
        assert_eq!(c.false_positive, vec![0.0, 0.0, 1.0, 2.0]);
        assert!((c.roc_area - 7.0 / 8.0).abs() < 1e-14);
        assert!((c.average_precision - 5.0 / 6.0).abs() < 1e-14);
        assert_eq!(r.threshold, 0.9);
        assert_eq!(r.rows.outcome, vec!["TP", "TN", "FN", "TN"]);
    }
}
