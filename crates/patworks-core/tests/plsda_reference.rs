//! PLS-DA, its path search and the classification metrics against the
//! independent Python reference tests/fixtures/plsda_reference.json
//! (tools/make_plsda_reference.py: an SVD-deflation PLS2 cross-checked with
//! ikpls 6.1.2 and scikit-learn, scikit-learn's metrics).
//!
//! Tolerances, and why:
//!   * labels, ranks, best rows, confusion counts: exact. Every label is
//!     decided by distances whose nearest and second-nearest centroids
//!     differ far beyond rounding on these data (checked: the smallest
//!     relative gap is printed).
//!   * metric values from labels: 1e-14 (sums of the same terms in another
//!     order).
//!   * scores and centroids: 1e-10 relative to the largest |score| of the
//!     case, after aligning column signs; probabilities and decisions:
//!     1e-10 absolute. Two different PLS2 algorithms (kernel deflation of
//!     X'Y here, explicit X deflation with an SVD there) agree to about
//!     1e-13 on these well-conditioned sets; the limit leaves room for
//!     other BLAS orders without hiding a real error (a wrong centring or
//!     scaling moves scores by 1e-3 or more).

mod common;

use common::{flat, load, load_beer, matrix};
use patworks_core::class_metrics::{classification_report, evaluate_classes, Assignment, Labels};
use patworks_core::json::Value as JsonValue;
use patworks_core::pipeline::Preprocessing;
use patworks_core::plsda::Plsda;
use patworks_core::plsda_search::{plsda_path_search, Aggregation, PathSearchOptions};
use patworks_core::{Mat, Pls2Options};
use serde_json::Value;

fn labels(value: &Value) -> Labels {
    Labels::from_json(&JsonValue::parse(&value.to_string()).unwrap()).unwrap()
}

fn number(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

fn same(what: &str, actual: f64, expected: &Value, tol: f64) -> f64 {
    let e = number(expected);
    if e.is_nan() {
        assert!(actual.is_nan(), "{what}: expected NaN, got {actual}");
        return 0.0;
    }
    let d = (actual - e).abs();
    assert!(d <= tol, "{what}: {actual} vs {e}");
    d
}

#[test]
fn classification_metrics_match_scikit_learn() {
    let fixture = load("plsda_reference.json");
    let mut worst = 0.0f64;
    for (k, case) in fixture["metrics"].as_array().unwrap().iter().enumerate() {
        let truth = labels(&case["truth"]);
        let predicted = labels(&case["predicted"]);
        let w = (!case["weights"].is_null()).then(|| flat(&case["weights"]));
        let order = (!case["classOrder"].is_null()).then(|| labels(&case["classOrder"]));
        for metric in ["accuracy", "balancedAccuracy", "mcc"] {
            let e =
                evaluate_classes(&truth, &predicted, metric, w.as_deref(), order.as_ref()).unwrap();
            worst = worst.max(same(
                &format!("case {k} {metric}"),
                e.value,
                &case[metric],
                1e-14,
            ));
            assert_eq!(
                e.confusion_matrix.data.len(),
                flat(&case["confusion"]).len()
            );
            for (a, b) in e.confusion_matrix.data.iter().zip(flat(&case["confusion"])) {
                worst = worst.max(same(
                    &format!("case {k} confusion"),
                    *a,
                    &Value::from(b),
                    1e-12,
                ));
            }
            assert_eq!(e.class_order, labels(&case["classOrder"]), "case {k}");
            for (c, r) in case["classRecall"].as_array().unwrap().iter().enumerate() {
                worst = worst.max(same(
                    &format!("case {k} recall {c}"),
                    e.class_recall[c],
                    r,
                    1e-14,
                ));
            }
            for (c, r) in case["classMcc"].as_array().unwrap().iter().enumerate() {
                worst = worst.max(same(
                    &format!("case {k} class MCC {c}"),
                    e.class_mcc[c],
                    r,
                    1e-14,
                ));
            }
        }
        check_report(&format!("case {k}"), &truth, &predicted, &case["report"]);
    }
    for case in fixture["reports"].as_array().unwrap() {
        check_report(
            "unassigned",
            &labels(&case["truth"]),
            &labels(&case["predicted"]),
            &case["report"],
        );
    }
    println!("metrics: worst |difference| {worst:.1e}");
}

fn check_report(what: &str, truth: &Labels, predicted: &Labels, expected: &Value) {
    let r = classification_report(truth, &Assignment::Labels(predicted.clone()), None).unwrap();
    let classes: Vec<String> = expected["classes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert_eq!(r.classes, classes, "{what}");
    for (row, e) in r
        .per_class
        .iter()
        .zip(expected["perClass"].as_array().unwrap())
    {
        for (field, got) in [
            ("support", row.support),
            ("assigned", row.assigned),
            ("tp", row.tp),
            ("fn", row.fn_),
            ("fp", row.fp),
            ("tn", row.tn),
            ("sensitivity", row.sensitivity),
            ("specificity", row.specificity),
            ("precision", row.precision),
            ("f1", row.f1),
            ("mcc", row.mcc),
            ("notAssigned", row.not_assigned),
        ] {
            same(
                &format!("{what} {} {field}", row.class),
                got,
                &e[field],
                1e-14,
            );
        }
    }
    for (field, got) in [
        ("accuracy", r.accuracy),
        ("balancedAccuracy", r.balanced_accuracy),
        ("macroF1", r.macro_f1),
        ("mcc", r.mcc),
    ] {
        same(&format!("{what} {field}"), got, &expected[field], 1e-14);
    }
    assert_eq!(
        r.num_not_assigned as u64,
        expected["numNotAssigned"].as_u64().unwrap()
    );
}

/// Largest |a - s*b| over columns with the best sign s per column, relative
/// to the largest |b|.
fn signed_gap(a: &Mat, b: &Mat) -> f64 {
    assert_eq!((a.rows, a.cols), (b.rows, b.cols));
    let scale = b.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let mut worst = 0.0f64;
    for j in 0..a.cols {
        let dot: f64 = (0..a.rows).map(|i| a.get(i, j) * b.get(i, j)).sum();
        let s = if dot < 0.0 { -1.0 } else { 1.0 };
        for i in 0..a.rows {
            worst = worst.max((a.get(i, j) - s * b.get(i, j)).abs() / scale);
        }
    }
    worst
}

fn snv(x: &Mat) -> Mat {
    patworks_core::snv(x).unwrap()
}

/// The beer study's calibration and test spectra in the reference's window.
fn beer(fixture: &Value) -> (Mat, Mat) {
    let beer = load_beer();
    let columns: Vec<usize> = flat(&fixture["beer"]["columns"])
        .iter()
        .map(|c| *c as usize)
        .collect();
    let part = |name: &str| {
        let full = matrix(&beer[name]["X"]);
        let mut out = Mat::zeros(full.rows, columns.len());
        for i in 0..full.rows {
            for (k, &j) in columns.iter().enumerate() {
                out.data[i * columns.len() + k] = full.get(i, j);
            }
        }
        out
    };
    (part("calibration"), part("test"))
}

/// Training and test X of a model case.
fn model_data(fixture: &Value, name: &str) -> (Mat, Labels, Mat) {
    let every =
        |m: &Mat, step: usize| m.select_rows(&(0..m.rows).step_by(step).collect::<Vec<_>>());
    if name.starts_with("iris") {
        let x = matrix(&fixture["iris"]["X"]);
        let t = every(&x, 7);
        (x, labels(&fixture["iris"]["labels"]), t)
    } else if name.starts_with("synthetic") {
        let x = matrix(&fixture["synthetic"]["X"]);
        let t = every(&x, 5);
        (x, labels(&fixture["synthetic"]["labels"]), t)
    } else {
        let (cal, test) = beer(fixture);
        (
            snv(&cal),
            labels(&fixture["beer"]["calibrationLabels"]),
            snv(&test),
        )
    }
}

#[test]
fn plsda_models_match_the_python_reference() {
    let fixture = load("plsda_reference.json");
    let mut worst_scores = 0.0f64;
    let mut worst_values = 0.0f64;
    let mut tightest = f64::INFINITY;
    for case in fixture["models"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, y, xt) = model_data(&fixture, name);
        let count = case["numComponents"].as_u64().unwrap() as usize;
        let options = Pls2Options {
            num_components: count,
            scale: case["scale"].as_bool().unwrap(),
            ..Default::default()
        };
        let model = Plsda::fit(&x, &y, &options).unwrap();
        assert_eq!(model.classes, labels(&case["classes"]), "{name}");
        let gaps = [
            signed_gap(&model.centroids, &matrix(&case["centroids"])),
            signed_gap(&model.pls.x_scores, &matrix(&case["trainScores"])),
            signed_gap(&model.transform(&xt).unwrap(), &matrix(&case["testScores"])),
        ];
        for g in gaps {
            assert!(g <= 1e-10, "{name}: scores {g:e}");
            worst_scores = worst_scores.max(g);
        }
        assert_eq!(
            model.predict(&x).unwrap(),
            labels(&case["trainLabels"]),
            "{name}"
        );
        let path = model.predict_class_path(&xt).unwrap();
        for (a, step) in case["path"].as_array().unwrap().iter().enumerate() {
            assert_eq!(
                model.classes.select(&path.indices[a]),
                labels(&step["labels"]),
                "{name}: {} LV",
                a + 1
            );
            for (got, expected) in [
                (&path.probabilities[a], &step["probabilities"]),
                (&path.decisions[a], &step["decision"]),
            ] {
                for (g, e) in got.data.iter().zip(flat(expected)) {
                    let d = (g - e).abs();
                    assert!(d <= 1e-10, "{name}: {g} vs {e}");
                    worst_values = worst_values.max(d);
                }
            }
            // How decisive the labels are: nearest vs second-nearest.
            let d = model.distances(&xt, a + 1).unwrap();
            for i in 0..d.rows {
                let mut row = d.row(i).to_vec();
                row.sort_by(f64::total_cmp);
                if row.len() > 1 {
                    tightest = tightest.min((row[1] - row[0]) / row[1]);
                }
            }
        }
    }
    println!(
        "models: scores {worst_scores:.1e} (relative), probabilities/decisions {worst_values:.1e}, smallest relative distance gap {tightest:.1e}"
    );
}

fn candidate(name: &str) -> Preprocessing {
    let json = match name {
        "none" => "[]",
        "snv" => r#"[{"step":"SNV"}]"#,
        "msc" => r#"[{"step":"MSC"}]"#,
        "standardScale" => r#"[{"step":"StandardScaler"}]"#,
        other => panic!("{other}"),
    };
    Preprocessing::from_json(&JsonValue::parse(json).unwrap()).unwrap()
}

#[test]
fn path_searches_match_the_python_reference() {
    let fixture = load("plsda_reference.json");
    let mut worst = 0.0f64;
    for (k, search) in fixture["searches"].as_array().unwrap().iter().enumerate() {
        let (x, y) = match search["data"].as_str().unwrap() {
            "iris" => (
                matrix(&fixture["iris"]["X"]),
                labels(&fixture["iris"]["labels"]),
            ),
            "synthetic" => (
                matrix(&fixture["synthetic"]["X"]),
                labels(&fixture["synthetic"]["labels"]),
            ),
            _ => (
                beer(&fixture).0,
                labels(&fixture["beer"]["calibrationLabels"]),
            ),
        };
        let candidates: Vec<Preprocessing> = search["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| candidate(c.as_str().unwrap()))
            .collect();
        let components: Vec<usize> = flat(&search["components"])
            .iter()
            .map(|c| *c as usize)
            .collect();
        let folds: Vec<usize> = flat(&search["foldIds"])
            .iter()
            .map(|c| *c as usize)
            .collect();
        let options = PathSearchOptions {
            scale: search["scale"].as_bool().unwrap(),
            scoring: search["scoring"].as_str().unwrap().into(),
            aggregation: if search["aggregation"] == "pooled" {
                Aggregation::Pooled
            } else {
                Aggregation::MeanFold
            },
            score_tolerance: search["scoreTolerance"].as_f64(),
            sample_weights: (!search["weights"].is_null()).then(|| flat(&search["weights"])),
            ..Default::default()
        };
        let result =
            plsda_path_search(&x, None, &y, &candidates, &components, &folds, &options).unwrap();
        let rows = search["rows"].as_array().unwrap();
        assert_eq!(result.rows.len(), rows.len());
        for (r, (row, e)) in result.rows.iter().zip(rows).enumerate() {
            let what = format!("search {k} row {r}");
            assert!(row.passed, "{what}: {}", row.error_message);
            assert_eq!(
                row.candidate as u64,
                e["candidate"].as_u64().unwrap(),
                "{what}"
            );
            assert_eq!(
                row.num_components as u64,
                e["numComponents"].as_u64().unwrap()
            );
            assert_eq!(
                result.classes.select(&row.predictions),
                labels(&e["predictions"]),
                "{what}"
            );
            for (field, got) in [
                ("meanScore", row.mean_score),
                ("pooledScore", row.pooled_score),
                ("selectionScore", row.selection_score),
            ] {
                worst = worst.max(same(&format!("{what} {field}"), got, &e[field], 1e-14));
            }
            for (f, s) in e["foldScores"].as_array().unwrap().iter().enumerate() {
                worst = worst.max(same(
                    &format!("{what} fold {f}"),
                    row.fold_scores[f],
                    s,
                    1e-14,
                ));
            }
            assert_eq!(
                row.rank.map(|r| r as u64),
                e["rank"].as_u64(),
                "{what}: rank"
            );
        }
        assert_eq!(
            result.best_index as u64,
            search["bestIndex"].as_u64().unwrap(),
            "search {k}"
        );
        assert_eq!(
            result.optimal_index as u64,
            search["optimalIndex"].as_u64().unwrap()
        );
    }
    println!("path searches: worst |difference| {worst:.1e}");
}

#[test]
fn beer_test_predictions_match_the_python_reference() {
    let fixture = load("plsda_reference.json");
    let (cal, test) = beer(&fixture);
    let y = labels(&fixture["beer"]["calibrationLabels"]);
    let truth = labels(&fixture["beer"]["testLabels"]);
    for case in fixture["beer"]["test"].as_array().unwrap() {
        let count = case["numComponents"].as_u64().unwrap() as usize;
        let options = Pls2Options {
            num_components: count,
            ..Default::default()
        };
        let model = Plsda::fit(&snv(&cal), &y, &options).unwrap();
        let predicted = model.predict(&snv(&test)).unwrap();
        assert_eq!(predicted, labels(&case["predicted"]), "{count} LV");
        for metric in ["accuracy", "balancedAccuracy", "mcc"] {
            let e = evaluate_classes(&truth, &predicted, metric, None, None).unwrap();
            same(
                &format!("{count} LV {metric}"),
                e.value,
                &case[metric],
                1e-14,
            );
        }
        check_report(
            &format!("beer {count} LV"),
            &truth,
            &predicted,
            &case["report"],
        );
    }
}
