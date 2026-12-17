//! PLS-DA, the classification metrics and the PLS-DA path search against
//! PATworks' own test cases: the five PLS-DA cases of
//! tests/fixtures/models_reference.json (tolerances of
//! ModelsReferenceTest.m: AbsTol 2e-10, RelTol 2e-9), the MCC fixture of
//! ClassificationMetricsTest.m (AbsTol 1e-12) and the cases written into
//! MetricsTest.m, ClassificationMetricsTest.m, ClassificationReportTest.m,
//! PLSModelTest.m, PLSDAPathSearchTest.m and CrossValidationTest.m (their
//! own tolerances, 1e-14 or 1e-15). Fixture:
//! tests/fixtures/plsda_patworks.json, written by
//! tools/extract_plsda_fixtures.py.

mod common;

use common::{assert_close, flat, load, matrix};
use patworks_core::class_metrics::{
    classification_report, confusion_matrix, evaluate_classes, Assignment, Labels,
};
use patworks_core::json::Value as JsonValue;
use patworks_core::pipeline::Preprocessing;
use patworks_core::pls2::Algorithm;
use patworks_core::plsda::Plsda;
use patworks_core::plsda_search::{plsda_path_search, PathSearchOptions};
use patworks_core::{Mat, Pls2Options};
use serde_json::Value;

/// Labels from a JSON list of strings or numbers (null: NaN).
pub fn labels(value: &Value) -> Labels {
    Labels::from_json(&JsonValue::parse(&value.to_string()).unwrap()).unwrap()
}

fn option_labels(value: &Value) -> Option<Labels> {
    (!value.is_null()).then(|| labels(value))
}

fn weights(value: &Value) -> Option<Vec<f64>> {
    (!value.is_null()).then(|| flat(value))
}

fn number(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

fn close(what: &str, actual: f64, expected: &Value, tol: f64) {
    let e = number(expected);
    if e.is_nan() {
        assert!(actual.is_nan(), "{what}: expected NaN, got {actual}");
    } else {
        assert!((actual - e).abs() <= tol, "{what}: {actual} vs {e}");
    }
}

fn options(count: usize, scale: bool, algorithm: u64) -> Pls2Options {
    Pls2Options {
        num_components: count,
        scale,
        algorithm: if algorithm == 2 {
            Algorithm::Ikpls2
        } else {
            Algorithm::Ikpls1
        },
    }
}

#[test]
fn plsda_matches_the_models_reference_cases() {
    let fixture = load("plsda_patworks.json");
    let cases = fixture["models"].as_array().unwrap();
    assert_eq!(cases.len(), 5);
    let mut worst = 0.0f64;
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let (abs_tol, rel_tol) = (2e-10, 2e-9);
        let count = case["numComponents"].as_u64().unwrap() as usize;
        let x = matrix(&case["Xtrain"]);
        let xt = matrix(&case["Xtest"]);
        let y = labels(&case["labels"]);
        let model = Plsda::fit(
            &x,
            &y,
            &options(
                count,
                case["scale"].as_bool().unwrap(),
                case["algorithm"].as_u64().unwrap(),
            ),
        )
        .unwrap();
        assert_eq!(model.classes, labels(&case["classes"]), "{name}: classes");
        assert_eq!(
            model.pls.max_stable_components as u64,
            case["maxStableComponents"].as_u64().unwrap(),
            "{name}"
        );
        // Column signs of the weights (ModelsReferenceTest: sign(sum(W .* W_ref)), 0 -> 1).
        let reference_weights = matrix(&case["xWeights"]);
        let signs: Vec<f64> = (0..count)
            .map(|a| {
                let s: f64 = (0..x.cols)
                    .map(|j| model.pls.x_weights.get(j, a) * reference_weights.get(j, a))
                    .sum();
                if s < 0.0 {
                    -1.0
                } else {
                    1.0
                }
            })
            .collect();
        let signed = |m: &Mat| -> Vec<f64> {
            (0..m.rows)
                .flat_map(|i| (0..m.cols).map(move |a| (i, a)))
                .map(|(i, a)| m.get(i, a) * signs[a])
                .collect()
        };
        let what = |field: &str| format!("{name}: {field}");
        worst = worst.max(assert_close(
            &what("centroids"),
            &signed(&model.centroids),
            &flat(&case["centroids"]),
            abs_tol,
            rel_tol,
        ));
        worst = worst.max(assert_close(
            &what("trainXScores"),
            &signed(&model.pls.x_scores),
            &flat(&case["trainXScores"]),
            abs_tol,
            rel_tol,
        ));
        worst = worst.max(assert_close(
            &what("testXScores"),
            &signed(&model.transform(&xt).unwrap()),
            &flat(&case["testXScores"]),
            abs_tol,
            rel_tol,
        ));
        worst = worst.max(assert_close(
            &what("probabilities"),
            &model.predict_proba(&xt).unwrap().data,
            &flat(&case["probabilities"]),
            abs_tol,
            rel_tol,
        ));
        worst = worst.max(assert_close(
            &what("decision"),
            &model.decision_function(&xt).unwrap().data,
            &flat(&case["decision"]),
            abs_tol,
            rel_tol,
        ));
        worst = worst.max(assert_close(
            &what("coef"),
            &model.pls.coef.data,
            &flat(&case["coef"]),
            abs_tol,
            rel_tol,
        ));
        let all = model.pls.predict_all_components(&xt).unwrap();
        let expected = case["allPredictions"].as_array().unwrap();
        for (a, m) in all.iter().enumerate() {
            worst = worst.max(assert_close(
                &what("allPredictions"),
                &m.data,
                &flat(&expected[a]),
                abs_tol,
                rel_tol,
            ));
        }
        assert_eq!(
            model.predict(&xt).unwrap(),
            labels(&case["prediction"]),
            "{name}: prediction"
        );
        assert_eq!(
            model.score(&x, &y, None).unwrap(),
            number(&case["score"]),
            "{name}: score"
        );
        let w = flat(&case["scoreWeights"]);
        close(
            &what("weightedScore"),
            model.score(&x, &y, Some(&w)).unwrap(),
            &case["weightedScore"],
            abs_tol,
        );
        let names: Vec<String> = (0..count).map(|a| format!("plsda{a}")).collect();
        let expected_names: Vec<&str> = case["featureNames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(names, expected_names, "{name}: feature names");
    }
    println!("models_reference PLS-DA: worst |difference| {worst:.1e}");
}

#[test]
fn mcc_matches_the_scikit_learn_fixture() {
    let fixture = load("plsda_patworks.json");
    for (k, case) in fixture["mcc"].as_array().unwrap().iter().enumerate() {
        let truth = labels(&case["truth"]);
        let predicted = labels(&case["predicted"]);
        let w = weights(&case["weights"]);
        let value = evaluate_classes(&truth, &predicted, "mcc", w.as_deref(), None)
            .unwrap()
            .value;
        close(&format!("MCC case {k}"), value, &case["mcc"], 1e-12);
        // As text (ClassificationMetricsTest evaluates string labels too).
        let text = |l: &Labels| Labels::Text(l.to_text());
        let as_text = evaluate_classes(&text(&truth), &text(&predicted), "mcc", w.as_deref(), None)
            .unwrap()
            .value;
        close(
            &format!("MCC case {k} as text"),
            as_text,
            &case["mcc"],
            1e-12,
        );
    }
}

#[test]
fn metric_cases_match_the_matlab_tests() {
    let fixture = load("plsda_patworks.json");
    for case in fixture["metrics"].as_array().unwrap() {
        let source = &case["source"];
        let what = format!("{}:{}", source["file"], source["test"]);
        let truth = labels(&case["truth"]);
        let predicted = labels(&case["predicted"]);
        let w = weights(&case["weights"]);
        let order = option_labels(&case["classOrder"]);
        let metric = case["metric"].as_str().unwrap();
        let tol = case["absTol"].as_f64().unwrap();
        let expect = &case["expect"];
        if case["call"] == "confusionMatrix" {
            let result = confusion_matrix(&truth, &predicted, w.as_deref(), order.as_ref());
            if let Some(id) = case["error"].as_str() {
                assert_eq!(result.unwrap_err().id, id, "{what}");
                continue;
            }
            let (counts, classes) = result.unwrap();
            assert_close(&what, &counts.data, &flat(&expect["counts"]), tol, 0.0);
            assert_eq!(classes, labels(&expect["classOrder"]), "{what}");
            continue;
        }
        let result = evaluate_classes(&truth, &predicted, metric, w.as_deref(), order.as_ref());
        if let Some(id) = case["error"].as_str() {
            assert_eq!(result.unwrap_err().id, id, "{what}");
            continue;
        }
        let e = result.unwrap();
        if let Some(value) = expect.get("value") {
            close(&what, e.value, value, tol);
        }
        if let Some(range) = expect.get("between") {
            let (lo, hi) = (number(&range[0]), number(&range[1]));
            assert!(e.value > lo && e.value < hi, "{what}: {}", e.value);
        }
        if let Some(recall) = expect.get("classRecall") {
            for (k, r) in recall.as_array().unwrap().iter().enumerate() {
                close(&what, e.class_recall[k], r, tol);
            }
        }
        if let Some(mcc) = expect.get("classMcc") {
            for (k, r) in mcc.as_array().unwrap().iter().enumerate() {
                close(&what, e.class_mcc[k], r, tol);
            }
        }
        if let Some(finite) = expect.get("classMccFinite") {
            for (k, f) in finite.as_array().unwrap().iter().enumerate() {
                assert_eq!(e.class_mcc[k].is_finite(), f.as_bool().unwrap(), "{what}");
            }
        }
        if let Some(order) = expect.get("classOrder") {
            assert_eq!(e.class_order, labels(order), "{what}");
        }
        if let Some(count) = expect.get("positiveWeightCount") {
            assert_eq!(e.positive_weight_count as u64, count.as_u64().unwrap());
        }
    }
}

#[test]
fn report_cases_match_the_matlab_tests() {
    let fixture = load("plsda_patworks.json");
    for case in fixture["reports"].as_array().unwrap() {
        let source = &case["source"];
        let what = format!("{}:{}", source["file"], source["test"]);
        let mut truth = labels(&case["truth"]);
        if let (Some(inf), Labels::Numeric(v)) = (case.get("truthInfinite"), &mut truth) {
            for k in inf.as_array().unwrap() {
                v[k.as_u64().unwrap() as usize] = f64::INFINITY;
            }
        }
        let classes = option_labels(&case["classes"]);
        let assignment = if case["membership"].is_null() {
            Assignment::Labels(labels(&case["predicted"]))
        } else {
            let rows = case["membership"].as_array().unwrap();
            Assignment::Membership {
                accepted: flat(&case["membership"])
                    .iter()
                    .map(|v| *v != 0.0)
                    .collect(),
                classes: rows[0].as_array().unwrap().len(),
            }
        };
        let result = classification_report(&truth, &assignment, classes.as_ref());
        if let Some(id) = case["error"].as_str() {
            assert_eq!(result.unwrap_err().id, id, "{what}");
            continue;
        }
        let r = result.unwrap();
        let tol = case["absTol"].as_f64().unwrap();
        let expect = &case["expect"];
        let column = |field: &str| -> Vec<f64> {
            r.per_class
                .iter()
                .map(|row| match field {
                    "support" => row.support,
                    "assigned" => row.assigned,
                    "tp" => row.tp,
                    "fn" => row.fn_,
                    "fp" => row.fp,
                    "tn" => row.tn,
                    "sensitivity" => row.sensitivity,
                    "specificity" => row.specificity,
                    "precision" => row.precision,
                    "f1" => row.f1,
                    "classMcc" => row.mcc,
                    "notAssigned" => row.not_assigned,
                    "multiple" => row.multiple,
                    _ => unreachable!("{field}"),
                })
                .collect()
        };
        for field in [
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
            "classMcc",
            "notAssigned",
            "multiple",
        ] {
            if let Some(values) = expect.get(field) {
                let got = column(field);
                for (k, v) in values.as_array().unwrap().iter().enumerate() {
                    close(&format!("{what} {field}[{k}]"), got[k], v, tol);
                }
            }
        }
        for (field, got) in [
            ("accuracy", r.accuracy),
            ("balancedAccuracy", r.balanced_accuracy),
            ("macroF1", r.macro_f1),
            ("mcc", r.mcc),
        ] {
            if let Some(v) = expect.get(field) {
                close(&format!("{what} {field}"), got, v, tol);
            }
        }
        if let Some(nan) = expect.get("precisionNaN") {
            for (k, v) in nan.as_array().unwrap().iter().enumerate() {
                assert_eq!(r.per_class[k].precision.is_nan(), v.as_bool().unwrap());
            }
        }
        let strings = |v: &Value| -> Vec<String> {
            v.as_array()
                .unwrap()
                .iter()
                .map(|s| s.as_str().unwrap().to_string())
                .collect()
        };
        if let Some(classes) = expect.get("classes") {
            assert_eq!(r.classes, strings(classes), "{what}");
        }
        if let Some(rows) = expect.get("rowClasses") {
            assert_eq!(r.row_classes, strings(rows), "{what}");
        }
        if let Some(counts) = expect.get("counts") {
            assert_eq!(r.counts.data, flat(counts), "{what}");
        }
        if let Some(column) = expect.get("notAssignedColumn") {
            let k = r.counts.cols - 1;
            let got: Vec<f64> = (0..r.counts.rows).map(|i| r.counts.get(i, k)).collect();
            assert_eq!(got, flat(column), "{what}");
        }
        if let Some(mode) = expect.get("mode") {
            assert_eq!(r.mode, mode.as_str().unwrap());
        }
        if let Some(numbers) = expect.get("numbers") {
            let got = [
                r.num_samples,
                r.num_not_assigned,
                r.num_multiple,
                r.num_outside,
            ];
            let expected: Vec<usize> = flat(numbers).iter().map(|v| *v as usize).collect();
            assert_eq!(got.to_vec(), expected, "{what}");
        }
    }
}

#[test]
fn plsda_model_tests() {
    let fixture = load("plsda_patworks.json");
    let cases = &fixture["plsda"];
    // PLSModelTest.classifiesStringsUsingScoreCentroids, both algorithms.
    let three = &cases["threeClasses"];
    let x = matrix(&three["X"]);
    let y = labels(&three["labels"]);
    for algorithm in [1, 2] {
        let model = Plsda::fit(&x, &y, &options(2, false, algorithm)).unwrap();
        assert_eq!(model.classes, labels(&three["classes"]));
        assert_eq!(model.predict(&x).unwrap(), y);
        let p = model.predict_proba(&x).unwrap();
        for i in 0..x.rows {
            assert!((p.row(i).iter().sum::<f64>() - 1.0).abs() < 1e-12);
            assert!(p.row(i).iter().all(|v| *v >= 0.0));
        }
        assert!((model.score(&x, &y, None).unwrap() - 1.0).abs() <= f64::EPSILON);
    }
    let tenths = labels(&three["rejectLabels"]);
    let e = Plsda::fit(&x, &tenths, &Pls2Options::default()).unwrap_err();
    assert_eq!(e.id, "patworks:classification:InvalidLabels");
    // PLSModelTest.binaryDecisionSignsMatchPredictedLabels
    let binary = &cases["binary"];
    let x = matrix(&binary["X"]);
    let model = Plsda::fit(&x, &labels(&binary["labels"]), &options(1, false, 1)).unwrap();
    let decision = model.decision_function(&x).unwrap();
    let Labels::Numeric(predicted) = model.predict(&x).unwrap() else {
        panic!()
    };
    for (i, p) in predicted.iter().enumerate() {
        let d = decision.get(i, 0);
        assert!(if *p == 10.0 { d < 0.0 } else { d > 0.0 });
    }
}

#[test]
fn path_search_tests() {
    let fixture = load("plsda_patworks.json");
    let case = &fixture["plsda"]["pathSearch"];
    let x = matrix(&case["X"]);
    let y = labels(&case["labels"]);
    let folds: Vec<usize> = (0..24).map(|i| i % 3).collect();
    let none = [Preprocessing::default()];
    let defaults = PathSearchOptions::default();
    // PLSDAPathSearchTest.infeasibleHighCountsLeaveLowerCandidatesAvailable
    let search = plsda_path_search(&x, None, &y, &none, &[1, 40, 2], &folds, &defaults).unwrap();
    let status: Vec<&str> = search
        .rows
        .iter()
        .map(|r| if r.passed { "passed" } else { "failed" })
        .collect();
    let expected: Vec<&str> = case["infeasible"]["status"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert_eq!(status, expected);
    assert_eq!(
        search.rows[1].error_id,
        case["infeasible"]["errorId"].as_str().unwrap()
    );
    // PLSDAPathSearchTest.wrongScoringAndInvalidLabelsHaveExplicitErrors
    let rmse = PathSearchOptions {
        scoring: "rmse".into(),
        ..Default::default()
    };
    let e = plsda_path_search(&x, None, &y, &none, &[1, 2], &folds, &rmse).unwrap_err();
    assert_eq!(e.id, case["wrongScoring"].as_str().unwrap());
    let Labels::Numeric(v) = &y else { panic!() };
    let shifted = Labels::Numeric(v.iter().map(|x| x + 0.1).collect());
    let e = plsda_path_search(&x, None, &shifted, &none, &[1, 2], &folds, &defaults).unwrap_err();
    assert_eq!(e.id, case["invalidLabels"].as_str().unwrap());
    // PLSDAPathSearchTest.publicClassPathMatchesIndependentModels: the class
    // path of a 4-LV model equals independent 1..4-LV fits (both
    // algorithms, centred and autoscaled; first five rows).
    let test = x.select_rows(&[0, 1, 2, 3, 4]);
    for (scale, algorithm) in [(true, 1), (true, 2), (false, 1), (false, 2)] {
        let big = Plsda::fit(&x, &y, &options(4, scale, algorithm)).unwrap();
        let path = big.predict_class_path(&test).unwrap();
        for a in 1..=4 {
            let small = Plsda::fit(&x, &y, &options(a, scale, algorithm)).unwrap();
            assert_eq!(path.indices[a - 1], small.predict_indices(&test).unwrap());
            assert_close(
                "path probabilities",
                &path.probabilities[a - 1].data,
                &small.predict_proba(&test).unwrap().data,
                2e-11,
                0.0,
            );
            assert_close(
                "path decisions",
                &path.decisions[a - 1].data,
                &small.decision_function(&test).unwrap().data,
                2e-11,
                0.0,
            );
        }
    }
    // PLSDAPathSearchTest.singleClassDegeneratePathsRetainLabelAndProbabilityMeaning
    let single = &case["single"];
    let only = Labels::Text(vec![single["label"].as_str().unwrap().to_string(); 24]);
    let model = Plsda::fit(&x, &only, &options(3, false, 1)).unwrap();
    let path = model
        .predict_class_path(&x.select_rows(&[0, 1, 2, 3]))
        .unwrap();
    for a in 0..3 {
        assert_eq!(path.indices[a], vec![0; 4]);
        assert_eq!(path.probabilities[a].data, vec![1.0; 4]);
        assert!(path.decisions[a].data.iter().all(|d| *d == 0.0));
    }
}

#[test]
fn cross_validation_matches_manual_fold_fits() {
    // CrossValidationTest.preservesClassificationPredictionTypesAndOriginalRowOrder
    // and classifierPipelineRetainsStringLabelsAndFoldScores: out-of-fold
    // predictions and fold scores equal fitting every fold by hand
    // (fold ids 30, 10, 20, ...: folds in sorted order).
    let fixture = load("plsda_patworks.json");
    let case = &fixture["plsda"]["crossValidation"];
    let x = matrix(&case["X"]);
    let values = flat(&case["foldValues"]);
    let mut distinct = values.clone();
    distinct.sort_by(f64::total_cmp);
    distinct.dedup();
    let folds: Vec<usize> = values
        .iter()
        .map(|v| distinct.iter().position(|d| d == v).unwrap())
        .collect();
    let scaler =
        Preprocessing::from_json(&JsonValue::parse(r#"[{"step":"StandardScaler"}]"#).unwrap())
            .unwrap();
    for (label_field, chain) in [
        ("numericLabels", Preprocessing::default()),
        ("labels", Preprocessing::default()),
        ("labels", scaler),
    ] {
        let y = labels(&case[label_field]);
        let search = plsda_path_search(
            &x,
            None,
            &y,
            std::slice::from_ref(&chain),
            &[2],
            &folds,
            &PathSearchOptions {
                scoring: "accuracy".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let row = &search.rows[0];
        for fold in 0..3 {
            let train: Vec<usize> = (0..12).filter(|&i| folds[i] != fold).collect();
            let test: Vec<usize> = (0..12).filter(|&i| folds[i] == fold).collect();
            let (fit, xt) = chain.fit_transform(&x.select_rows(&train), None).unwrap();
            let xs = fit.transform(&x.select_rows(&test)).unwrap();
            let model = Plsda::fit(&xt, &y.select(&train), &options(2, false, 1)).unwrap();
            let predicted = model.predict(&xs).unwrap();
            let got: Vec<usize> = test.iter().map(|&i| row.predictions[i]).collect();
            assert_eq!(search.classes.select(&got), predicted);
            let score = model.score(&xs, &y.select(&test), None).unwrap();
            assert!((row.fold_scores[fold] - score).abs() <= 1e-12);
        }
    }
}
