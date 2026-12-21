//! McNemar's test of two classifiers on the same held-out samples. Port of
//! the numerical part of `patworks.metrics.pairedClassifierComparison`.
//!
//! The caller (`web/patworks.js`) pairs the two runs' predictions scan by
//! scan (by sample id); this module forms the independent units (samples,
//! or specimens by majority vote of their scans: a tie gives no class),
//! counts the units only one model classifies correctly (b: only A, c: only
//! B) and tests equal error rates:
//!
//! - `PValueExact = min(1, 2 P(X <= min(b, c)))`, X ~ Binomial(b + c, 1/2),
//!   with the binomial probabilities in logs (`gammaln`), as PATworks;
//! - `PValueMidP = 2 P(X <= min(b, c)) - P(X = min(b, c))` (Fagerland,
//!   Lydersen and Laake 2013);
//! - `ChiSquareCC = max(|b - c| - 1, 0)^2 / (b + c)` (Edwards 1948) and its
//!   chi-square (1 df) p-value `erfc(sqrt(s / 2))`, NaN when b + c = 0.
//!
//! It also gives each model's accuracy, balanced accuracy and Matthews
//! correlation (Gorodkin's R_K) over the units, with "" (no class assigned)
//! as an extra predicted class with no members.

use crate::class_metrics::matthews_from_counts;
use crate::erfc::erfc;
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::sort::sort_indices_by;
use crate::specfun::ln_gamma;

#[derive(Clone, Debug, PartialEq)]
pub struct McNemar {
    pub b: usize,
    pub c: usize,
    pub discordant: usize,
    pub p_value_exact: f64,
    pub p_value_mid_p: f64,
    pub chi_square_cc: f64,
    pub p_value_chi_square_cc: f64,
}

/// PATworks' `mcnemar(b, c)`.
pub fn mcnemar(b: usize, c: usize) -> McNemar {
    let n = b + c;
    let m = b.min(c);
    let nf = n as f64;
    let pmf: Vec<f64> = (0..=m)
        .map(|x| {
            let x = x as f64;
            (ln_gamma(nf + 1.0) - ln_gamma(x + 1.0) - ln_gamma(nf - x + 1.0) - nf * 2f64.ln()).exp()
        })
        .collect();
    let tail: f64 = pmf.iter().sum();
    let (chi, p_chi) = if n > 0 {
        let excess = (b as f64 - c as f64).abs() - 1.0;
        let statistic = excess.max(0.0).powi(2) / nf;
        (statistic, erfc((statistic / 2.0).sqrt()))
    } else {
        (f64::NAN, f64::NAN)
    };
    McNemar {
        b,
        c,
        discordant: n,
        p_value_exact: (2.0 * tail).min(1.0),
        p_value_mid_p: (2.0 * tail - pmf[m]).min(1.0),
        chi_square_cc: chi,
        p_value_chi_square_cc: p_chi,
    }
}

/// The tested units (PATworks `Units`).
#[derive(Clone, Debug, PartialEq)]
pub struct ComparisonUnits {
    pub ids: Vec<String>,
    pub scans: Vec<usize>,
    pub observed: Vec<String>,
    pub prediction_a: Vec<String>,
    pub prediction_b: Vec<String>,
    pub correct_a: Vec<bool>,
    pub correct_b: Vec<bool>,
}

#[derive(Clone, Debug)]
pub struct PairedClassifierComparison {
    /// "sample" or "specimen".
    pub unit: &'static str,
    pub units: ComparisonUnits,
    pub test: McNemar,
    pub both_correct: usize,
    pub both_wrong: usize,
    /// Class order of the confusion matrices; "" last when a unit has no class.
    pub class_order: Vec<String>,
    pub confusion_a: Mat,
    pub confusion_b: Mat,
    pub accuracy: [f64; 2],
    pub balanced_accuracy: [f64; 2],
    pub mcc: [f64; 2],
}

fn identity(message: String) -> Error {
    Error::new("patworks:metrics:PairIdentity", message)
}

/// The most frequent label; a tie gives "" (no class). Candidates in sorted
/// order, as MATLAB's `unique`.
fn majority(labels: &[&String]) -> String {
    let mut values: Vec<&String> = Vec::new();
    let mut votes: Vec<usize> = Vec::new();
    for label in labels {
        match values.iter().position(|v| v == label) {
            Some(k) => votes[k] += 1,
            None => {
                values.push(label);
                votes.push(1);
            }
        }
    }
    let best = votes.iter().copied().max().unwrap_or(0);
    let winners: Vec<&String> = values
        .iter()
        .zip(&votes)
        .filter(|(_, &v)| v == best)
        .map(|(l, _)| *l)
        .collect();
    if winners.len() == 1 {
        winners[0].clone()
    } else {
        String::new()
    }
}

fn sorted_unique(labels: impl Iterator<Item = String>) -> Vec<String> {
    let mut all: Vec<String> = labels.collect();
    let mut order: Vec<usize> = (0..all.len()).collect();
    sort_indices_by(&mut order, &mut |a, b| all[a].cmp(&all[b]));
    let mut out: Vec<String> = Vec::new();
    for k in order {
        if out.last() != Some(&all[k]) {
            out.push(std::mem::take(&mut all[k]));
        }
    }
    out
}

fn class_metrics(
    observed: &[String],
    predicted: &[String],
    classes: &[String],
) -> (f64, f64, f64, Mat) {
    let k = classes.len();
    let index = |label: &String| classes.iter().position(|c| c == label).unwrap();
    let mut counts = Mat::zeros(k, k);
    for (t, p) in observed.iter().zip(predicted) {
        counts.data[index(t) * k + index(p)] += 1.0;
    }
    let n = observed.len() as f64;
    let trace: f64 = (0..k).map(|i| counts.get(i, i)).sum();
    let support: Vec<f64> = (0..k).map(|i| counts.row(i).iter().sum()).collect();
    let present: Vec<f64> = (0..k)
        .filter(|&i| support[i] > 0.0)
        .map(|i| counts.get(i, i) / support[i])
        .collect();
    let balanced = present.iter().sum::<f64>() / present.len() as f64;
    let mcc = matthews_from_counts(&counts);
    (trace / n, balanced, mcc, counts)
}

/// Compare two classifiers' predictions of the same scans. `observed`,
/// `prediction_a`, `prediction_b` hold one label per scan ("" for a
/// prediction that assigned no class; true classes must not be empty);
/// with `specimen_ids` the unit is the specimen. `class_order` (default the
/// sorted labels) must hold every true and predicted label.
pub fn paired_classifier_comparison(
    sample_ids: &[String],
    specimen_ids: Option<&[String]>,
    observed: &[String],
    prediction_a: &[String],
    prediction_b: &[String],
    class_order: Option<&[String]>,
) -> Result<PairedClassifierComparison> {
    let n = sample_ids.len();
    if observed.len() != n || prediction_a.len() != n || prediction_b.len() != n {
        return Err(Error::new(
            "patworks:metrics:PairEvidence",
            "Expected one class label per held-out sample.",
        ));
    }
    if n == 0 {
        return Err(Error::new(
            "patworks:metrics:PairEvidence",
            "There are no held-out samples to compare.",
        ));
    }
    if observed.iter().any(String::is_empty) {
        return Err(Error::new(
            "patworks:metrics:PairEvidence",
            "Every held-out sample needs a true class.",
        ));
    }
    let (unit, units) = match specimen_ids {
        Some(specimens) => {
            if specimens.len() != n {
                return Err(identity("Supply one SpecimenID per sample.".into()));
            }
            let mut ids: Vec<String> = Vec::new();
            let mut members: Vec<Vec<usize>> = Vec::new();
            for (i, s) in specimens.iter().enumerate() {
                match ids.iter().position(|x| x == s) {
                    Some(k) => members[k].push(i),
                    None => {
                        ids.push(s.clone());
                        members.push(vec![i]);
                    }
                }
            }
            let mut u = ComparisonUnits {
                ids: Vec::new(),
                scans: Vec::new(),
                observed: Vec::new(),
                prediction_a: Vec::new(),
                prediction_b: Vec::new(),
                correct_a: Vec::new(),
                correct_b: Vec::new(),
            };
            for (id, rows) in ids.into_iter().zip(members) {
                let truth = &observed[rows[0]];
                if rows.iter().any(|&i| &observed[i] != truth) {
                    return Err(identity(format!(
                        "All scans of specimen {id} must have the same true class."
                    )));
                }
                u.scans.push(rows.len());
                u.observed.push(truth.clone());
                let pick = |labels: &[String]| {
                    majority(&rows.iter().map(|&i| &labels[i]).collect::<Vec<_>>())
                };
                u.prediction_a.push(pick(prediction_a));
                u.prediction_b.push(pick(prediction_b));
                u.ids.push(id);
            }
            ("specimen", u)
        }
        None => (
            "sample",
            ComparisonUnits {
                ids: sample_ids.to_vec(),
                scans: vec![1; n],
                observed: observed.to_vec(),
                prediction_a: prediction_a.to_vec(),
                prediction_b: prediction_b.to_vec(),
                correct_a: Vec::new(),
                correct_b: Vec::new(),
            },
        ),
    };
    let mut units = units;
    units.correct_a = units
        .prediction_a
        .iter()
        .zip(&units.observed)
        .map(|(p, o)| p == o)
        .collect();
    units.correct_b = units
        .prediction_b
        .iter()
        .zip(&units.observed)
        .map(|(p, o)| p == o)
        .collect();
    let pairs = units.correct_a.iter().zip(&units.correct_b);
    let only_a = pairs.clone().filter(|(a, b)| **a && !**b).count();
    let only_b = pairs.clone().filter(|(a, b)| !**a && **b).count();
    let both_correct = pairs.clone().filter(|(a, b)| **a && **b).count();
    let both_wrong = pairs.filter(|(a, b)| !**a && !**b).count();

    let labels = || {
        units
            .observed
            .iter()
            .chain(&units.prediction_a)
            .chain(&units.prediction_b)
    };
    let present = sorted_unique(labels().filter(|l| !l.is_empty()).cloned());
    let mut classes = match class_order {
        None => present,
        Some(order) => {
            let unique = sorted_unique(order.iter().cloned());
            if unique.len() != order.len() {
                return Err(Error::new(
                    "patworks:metrics:ClassOrder",
                    "ClassOrder must contain unique labels.",
                ));
            }
            if present.iter().any(|p| !order.contains(p)) {
                return Err(Error::new(
                    "patworks:metrics:UnknownClass",
                    "ClassOrder must include every true and predicted label.",
                ));
            }
            order.to_vec()
        }
    };
    if labels().any(String::is_empty) && !classes.iter().any(String::is_empty) {
        classes.push(String::new());
    }
    let (acc_a, bal_a, mcc_a, conf_a) =
        class_metrics(&units.observed, &units.prediction_a, &classes);
    let (acc_b, bal_b, mcc_b, conf_b) =
        class_metrics(&units.observed, &units.prediction_b, &classes);
    Ok(PairedClassifierComparison {
        unit,
        test: mcnemar(only_a, only_b),
        units,
        both_correct,
        both_wrong,
        class_order: classes,
        confusion_a: conf_a,
        confusion_b: conf_b,
        accuracy: [acc_a, acc_b],
        balanced_accuracy: [bal_a, bal_b],
        mcc: [mcc_a, mcc_b],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn specimens_are_the_independent_unit() {
        // ClassificationMetricsTest.specimensAreTheIndependentUnit
        let sample: Vec<String> = (1..=9).map(|i| i.to_string()).collect();
        let specimen = s(&["s1", "s1", "s1", "s2", "s2", "s2", "s3", "s3", "s3"]);
        let observed = s(&["x", "x", "x", "y", "y", "y", "x", "x", "x"]);
        let a = s(&["x", "x", "y", "y", "y", "y", "y", "y", "x"]);
        let b = s(&["x", "y", "y", "y", "x", "", "x", "x", "x"]);
        let r = paired_classifier_comparison(&sample, Some(&specimen), &observed, &a, &b, None)
            .unwrap();
        assert_eq!(r.unit, "specimen");
        assert_eq!(r.units.prediction_a, s(&["x", "y", "y"]));
        assert_eq!(r.units.prediction_b, s(&["y", "", "x"]));
        assert_eq!((r.test.b, r.test.c), (2, 1));
        assert_eq!(r.test.p_value_exact, 1.0);
        assert!((r.accuracy[0] - 2.0 / 3.0).abs() < 1e-15);
    }
}
