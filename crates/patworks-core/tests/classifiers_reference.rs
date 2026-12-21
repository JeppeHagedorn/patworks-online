//! SIMCA, k-NN and discriminant analysis against the independent Python
//! reference (tests/fixtures/classifiers_reference.json, written by
//! tools/make_classifiers_reference.py from PATworks' definitions with
//! numpy, scipy and scikit-learn).
//!
//! Tolerances: labels, memberships, numbers of components, limit methods
//! and the applied shrinkage exactly. SIMCA limits, eigenvalues, Q and T²
//! within 1e-10 relative (to the largest value of each class column; two
//! different SVDs, observed 5e-14). k-NN neighbours exactly, except in a
//! row where the reference flags a near tie (equal distances to 1e-9
//! relative, whose order rounding decides); distances, vote shares and
//! averages within 1e-9 relative (the port expands the square as PATworks
//! does, scipy's cdist does not: about eps |x|²/d² relative at the closest
//! neighbours, observed 1e-11). DA scores, distances, posteriors,
//! log-determinants and coefficients within 1e-10 relative to the largest
//! magnitude (observed 3e-14), except where the shrinkage stopped at 1e-10:
//! a covariance that close to singular (condition up to 1e12, PATworks'
//! limit) amplifies rounding, so the scores there are compared within 1e-4
//! (observed 4e-6) and the labels exactly. See the printed worst
//! differences.

mod common;

use common::{flat, load, load_beer, matrix};
use patworks_core::class_metrics::Labels;
use patworks_core::discriminant::{DaOptions, DaType, DiscriminantAnalysis, Priors};
use patworks_core::json::Value as JsonValue;
use patworks_core::knn::{Distance, DistanceWeight, KnnClassifier, KnnOptions, KnnRegressor};
use patworks_core::simca::{Rule, Simca, SimcaOptions};
use patworks_core::Mat;
use serde_json::Value;

fn labels(value: &Value) -> Labels {
    Labels::from_json(&JsonValue::parse(&value.to_string()).unwrap()).unwrap()
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect()
}

/// Training rows, their labels and the test rows of a case.
fn data(f: &Value, case: &Value) -> (Mat, Labels, Mat) {
    let name = case["data"].as_str().unwrap();
    let d = &f["data"][name];
    if name.starts_with("beer") {
        let snv = case["prep"] == "snv";
        let beer = load_beer();
        let columns: Vec<usize> = flat(&d["columns"]).iter().map(|v| *v as usize).collect();
        let pick = |part: &Value| {
            let rows = part["X"].as_array().unwrap();
            let values: Vec<f64> = rows
                .iter()
                .flat_map(|r| columns.iter().map(move |&j| r[j].as_f64().unwrap()))
                .collect();
            let x = Mat::new(rows.len(), columns.len(), values).unwrap();
            if snv {
                patworks_core::snv(&x).unwrap()
            } else {
                x
            }
        };
        (
            pick(&beer["calibration"]),
            labels(&d["labels"]),
            pick(&beer["test"]),
        )
    } else {
        let mut test = matrix(&d["test"]);
        if let Some(rows) = case["testRows"].as_u64() {
            test = Mat::new(
                rows as usize,
                test.cols,
                test.data[..rows as usize * test.cols].to_vec(),
            )
            .unwrap();
        }
        (matrix(&d["X"]), labels(&d["labels"]), test)
    }
}

/// Largest |a - b| / scale over the entries of a nested array.
fn rel_gap(actual: &[f64], expected: &Value, scale: f64) -> f64 {
    let e = flat(expected);
    assert_eq!(actual.len(), e.len());
    actual
        .iter()
        .zip(&e)
        .fold(0.0f64, |m, (a, b)| m.max((a - b).abs() / scale))
}

/// Largest elementwise relative difference.
fn each_rel(actual: &[f64], expected: &Value) -> f64 {
    actual
        .iter()
        .zip(flat(expected))
        .fold(0.0f64, |m, (a, b)| m.max((a - b).abs() / b.abs()))
}

fn max_abs(v: &[f64]) -> f64 {
    v.iter().fold(0.0f64, |m, x| m.max(x.abs()))
}

/// Per class column relative difference of n x K matrices.
fn column_gap(actual: &Mat, expected: &Value) -> f64 {
    let e = matrix(expected);
    let mut worst = 0.0f64;
    for k in 0..actual.cols {
        let col: Vec<f64> = (0..e.rows).map(|i| e.get(i, k)).collect();
        let scale = max_abs(&col).max(f64::MIN_POSITIVE);
        for i in 0..e.rows {
            worst = worst.max((actual.get(i, k) - e.get(i, k)).abs() / scale);
        }
    }
    worst
}

#[test]
fn simca_matches_reference() {
    let f = load("classifiers_reference.json");
    let mut worst = 0.0f64;
    for case in f["simca"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, y, test) = data(&f, case);
        let o = &case["options"];
        let options = SimcaOptions {
            num_components: flat(&o["components"]).iter().map(|v| *v as usize).collect(),
            scale: o["scale"].as_bool().unwrap(),
            confidence: o["confidence"].as_f64().unwrap(),
            rule: Rule::parse(o["rule"].as_str().unwrap()).unwrap(),
        };
        let model = Simca::fit(&x, &y, &options).unwrap();
        assert_eq!(model.classes.to_text(), strings(&case["classes"]), "{name}");
        let counts: Vec<f64> = model
            .models
            .iter()
            .map(|m| m.num_components as f64)
            .collect();
        assert_eq!(counts, flat(&case["numComponents"]), "{name}");
        let methods: Vec<String> = model
            .models
            .iter()
            .map(|m| m.q_limit_method.to_string())
            .collect();
        assert_eq!(methods, strings(&case["qLimitMethods"]), "{name}");
        let mut gap = 0.0f64;
        for (k, m) in model.models.iter().enumerate() {
            let e = flat(&case["eigenvalues"][k]);
            gap = gap.max(rel_gap(
                &m.eigenvalues[..e.len()],
                &case["eigenvalues"][k],
                m.eigenvalues[0],
            ));
        }
        let d = model.diagnostics(&test).unwrap();
        gap = gap
            .max(each_rel(&d.q_limits, &case["qLimits"]))
            .max(each_rel(&d.t2_limits, &case["t2Limits"]))
            .max(column_gap(&d.q, &case["q"]))
            .max(column_gap(&d.t2, &case["t2"]));
        assert!(gap <= 1e-10, "{name}: relative difference {gap:e}");
        worst = worst.max(gap);
        let membership: Vec<bool> = case["membership"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|r| r.as_array().unwrap().iter().map(|v| v.as_bool().unwrap()))
            .collect();
        assert_eq!(d.membership, membership, "{name}");
        let classes = model.classes.to_text();
        let nearest: Vec<String> = d.nearest.iter().map(|k| classes[*k].clone()).collect();
        assert_eq!(nearest, strings(&case["nearest"]), "{name}");
        let strict: Vec<String> = d
            .strict()
            .iter()
            .map(|s| s.map_or(String::new(), |k| classes[k].clone()))
            .collect();
        assert_eq!(strict, strings(&case["strict"]), "{name}");
    }
    println!("SIMCA: worst relative difference {worst:.1e} (limit 1e-10)");
}

fn knn_options(o: &Value) -> KnnOptions {
    KnnOptions {
        num_neighbors: o["neighbors"].as_u64().unwrap() as usize,
        distance: Distance::parse(o["distance"].as_str().unwrap()).unwrap(),
        weight: DistanceWeight::parse(o["distanceWeight"].as_str().unwrap()).unwrap(),
        scale: o["scale"].as_bool().unwrap(),
        regularization: o["regularization"].as_f64().unwrap(),
    }
}

#[test]
fn knn_matches_reference() {
    let f = load("classifiers_reference.json");
    let mut worst = 0.0f64;
    let mut skipped = 0;
    let mut worst_ill = 0.0f64;
    for case in f["knn"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, y, test) = data(&f, case);
        let model = KnnClassifier::fit(&x, &y, &knn_options(&case["options"])).unwrap();
        assert_eq!(
            model.space.applied_regularization,
            case["appliedRegularization"].as_f64().unwrap(),
            "{name}"
        );
        let n = model.find_neighbors(&test).unwrap();
        let k = n.k;
        let ties: Vec<usize> = flat(&case["nearTies"])
            .iter()
            .map(|v| *v as usize)
            .collect();
        let proba = model.predict_proba(&test).unwrap();
        let predicted = model.predict_indices(&test).unwrap();
        let classes = model.classes.to_text();
        let want = strings(&case["labels"]);
        let ill = case["options"]["distance"] == "mahalanobis"
            && model.space.applied_regularization == 1e-10;
        let tol = if ill { 1e-4 } else { 1e-9 };
        for i in 0..test.rows {
            let expected = flat(&case["distance"][i]);
            let scale = max_abs(&expected).max(1e-300);
            let gap = n.distance[i * k..(i + 1) * k]
                .iter()
                .zip(&expected)
                .fold(0.0f64, |m, (a, b)| m.max((a - b).abs() / scale));
            assert!(gap <= tol, "{name} row {i}: distances {gap:e}");
            worst = worst.max(if ill { 0.0 } else { gap });
            if ill {
                worst_ill = worst_ill.max(gap);
            }
            let index: Vec<usize> = flat(&case["index"][i])
                .iter()
                .map(|v| *v as usize)
                .collect();
            let same = n.index[i * k..(i + 1) * k] == index[..];
            if !same {
                // Only where rounding can order equal distances differently.
                assert!(
                    ties.contains(&i) || ill,
                    "{name} row {i}: neighbours differ without a near tie"
                );
                skipped += 1;
                continue;
            }
            let g = rel_gap(proba.row(i), &case["proba"][i], 1.0);
            assert!(g <= 1e-9, "{name} row {i}: proba {g:e}");
            assert_eq!(classes[predicted[i]], want[i], "{name} row {i}");
        }
    }
    for case in f["knnRegression"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (mut x, _, mut test) = data(&f, case);
        if case["data"] == "iris" {
            // Petal width from the first three variables.
            let keep = |m: &Mat| {
                Mat::new(
                    m.rows,
                    3,
                    (0..m.rows).flat_map(|i| m.row(i)[..3].to_vec()).collect(),
                )
                .unwrap()
            };
            x = keep(&x);
            test = keep(&test);
        }
        let y = flat(&case["y"]);
        let model = KnnRegressor::fit(
            &x,
            &Mat::new(y.len(), 1, y.clone()).unwrap(),
            &knn_options(&case["options"]),
        )
        .unwrap();
        let p = model.predict(&test).unwrap();
        let g = rel_gap(&p.data, &case["predictions"], max_abs(&y));
        assert!(g <= 1e-9, "{name}: {g:e}");
        worst = worst.max(g);
    }
    println!("k-NN: worst relative difference {worst:.1e} (limit 1e-9), {worst_ill:.1e} with a metric shrunk by only 1e-10 (limit 1e-4); {skipped} rows whose neighbour order differs at a near tie (or with an ill-conditioned metric) compared by distances only");
}

#[test]
fn discriminant_analysis_matches_reference() {
    let f = load("classifiers_reference.json");
    let mut worst = 0.0f64;
    let mut worst_ill = 0.0f64;
    for case in f["da"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, y, test) = data(&f, case);
        let o = &case["options"];
        let priors = match &o["priors"] {
            Value::String(s) if s == "uniform" => Priors::Uniform,
            Value::String(_) => Priors::Empirical,
            v => Priors::Given(flat(v)),
        };
        let options = DaOptions {
            kind: DaType::parse(o["type"].as_str().unwrap()).unwrap(),
            pooling: o["pooling"].as_f64().unwrap(),
            regularization: o["regularization"].as_f64().unwrap(),
            priors,
        };
        let model = DiscriminantAnalysis::fit(&x, &y, &options).unwrap();
        assert_eq!(
            model.applied_regularization,
            flat(&case["appliedRegularization"]),
            "{name}"
        );
        let ill = model.applied_regularization.iter().any(|g| *g == 1e-10);
        let tol = if ill { 1e-4 } else { 1e-10 };
        let (scores, distances) = model.discriminants(&test).unwrap();
        let post = model.predict_proba(&test).unwrap();
        let s_scale = max_abs(&flat(&case["scores"]));
        let d_scale = max_abs(&flat(&case["mahalanobis"]));
        let gap = rel_gap(&scores.data, &case["scores"], s_scale)
            .max(rel_gap(&distances.data, &case["mahalanobis"], d_scale))
            .max(rel_gap(&model.priors, &case["priors"], 1.0))
            .max(rel_gap(
                &model.means.data,
                &case["means"],
                max_abs(&model.means.data),
            ))
            .max(rel_gap(
                &model.log_determinants,
                &case["logDeterminants"],
                max_abs(&model.log_determinants).max(1.0),
            ));
        let gap = if ill {
            gap
        } else {
            gap.max(rel_gap(&post.data, &case["posteriors"], 1.0))
        };
        assert!(gap <= tol, "{name}: {gap:e}");
        if let Some(c) = &model.coefficients {
            let g = rel_gap(
                &c.data,
                &case["coefficients"],
                max_abs(&flat(&case["coefficients"])),
            );
            assert!(g <= tol, "{name}: coefficients {g:e}");
        }
        if ill {
            worst_ill = worst_ill.max(gap);
        } else {
            worst = worst.max(gap);
        }
        let classes = model.classes.to_text();
        let predicted: Vec<String> = model
            .predict_indices(&test)
            .unwrap()
            .iter()
            .map(|k| classes[*k].clone())
            .collect();
        assert_eq!(predicted, strings(&case["labels"]), "{name}");
    }
    println!("DA: worst relative difference {worst:.1e} (limit 1e-10), {worst_ill:.1e} with a covariance shrunk by only 1e-10 (limit 1e-4)");
}
