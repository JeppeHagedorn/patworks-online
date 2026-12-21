//! SIMCA, k-NN and discriminant analysis against PATworks' own test cases
//! (tests/fixtures/classifiers_patworks.json, written by
//! tools/extract_classifiers_fixtures.py from NativeClassifiersTest.m,
//! KNNAndDiscriminantTest.m and ClassificationReportTest.m), with their
//! tolerances: exact labels and memberships, the SIMCA T² limit to 1e-10
//! relative and its eigenvalue to 1e-14, rescaled limits to 1e-12
//! relative, k-NN votes and averages to 1e-12. The properties of the tests
//! that PATworks checks on randn data run on the fixture's deterministic
//! stand-ins and on iris.

mod common;

use common::{flat, load, matrix};
use patworks_core::class_metrics::{classification_report, Assignment, Labels};
use patworks_core::discriminant::{DaOptions, DaType, DiscriminantAnalysis, Priors};
use patworks_core::json::Value as JsonValue;
use patworks_core::knn::{Distance, DistanceWeight, KnnClassifier, KnnOptions, KnnRegressor};
use patworks_core::simca::{Simca, SimcaOptions};
use patworks_core::Mat;
use serde_json::Value;

fn labels(value: &Value) -> Labels {
    Labels::from_json(&JsonValue::parse(&value.to_string()).unwrap()).unwrap()
}

fn texts(labels: &Labels) -> Vec<String> {
    labels.to_text()
}

fn simca(components: usize) -> SimcaOptions {
    SimcaOptions {
        num_components: vec![components],
        ..Default::default()
    }
}

fn strict_labels(model: &Simca, x: &Mat) -> Vec<String> {
    let classes = texts(&model.classes);
    model
        .diagnostics(x)
        .unwrap()
        .strict()
        .iter()
        .map(|s| s.map_or(String::new(), |k| classes[k].clone()))
        .collect()
}

#[test]
fn simca_cases() {
    let f = load("classifiers_patworks.json");
    let s = &f["simca"];
    let data = &s["simcaData"];
    let x = matrix(&data["X"]);
    let y = labels(&data["labels"]);

    // Centres accepted by their own class only, a far point rejected.
    let c = &s["recognize"];
    let model = Simca::fit(&x, &y, &simca(1)).unwrap();
    let q = matrix(&c["queries"]);
    let d = model.diagnostics(&q).unwrap();
    for i in 0..2 {
        for k in 0..2 {
            assert_eq!(
                d.membership[i * 2 + k],
                c["membership"][i][k].as_bool().unwrap()
            );
        }
    }
    for i in 0..3 {
        assert_eq!(d.rejected(i), c["rejected"][i].as_bool().unwrap());
    }
    let strict: Vec<String> = c["strict"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().into())
        .collect();
    assert_eq!(strict_labels(&model, &q), strict);

    // One class under two names: ambiguous, no strict label.
    let c = &s["ambiguous"];
    let model = Simca::fit(&matrix(&c["X"]), &labels(&c["labels"]), &simca(1)).unwrap();
    let d = model.diagnostics(&matrix(&c["query"])).unwrap();
    assert!(d.ambiguous(0) && !d.rejected(0));
    assert_eq!(
        strict_labels(&model, &matrix(&c["query"])),
        vec![String::new()]
    );

    // Rank one: one component kept.
    let c = &s["rankOne"];
    let model = Simca::fit(&matrix(&c["X"]), &labels(&c["labels"]), &simca(2)).unwrap();
    assert_eq!(model.models[0].num_components, 1);
    let d = model.diagnostics(&matrix(&c["queries"])).unwrap();
    assert_eq!(d.membership, vec![true, false]);

    // T² limit and eigenvalue.
    let c = &s["t2Limit"];
    let model = Simca::fit(&matrix(&c["X"]), &labels(&c["labels"]), &simca(1)).unwrap();
    let t2 = c["t2Limit"].as_f64().unwrap();
    let got = model.models[0].t2_limit;
    assert!((got - t2).abs() <= 1e-10 * t2, "T2 limit {got} vs {t2}");
    let e = model.models[0].eigenvalues[0];
    assert!((e - 3.6).abs() <= 1e-14, "eigenvalue {e}");
    println!(
        "T2 limit |rel diff| {:.1e}, eigenvalue |diff| {:.1e}",
        (got - t2).abs() / t2,
        (e - 3.6).abs()
    );

    // Rescaling by 1e80 and 1e-80.
    let c = &s["rescale"];
    let base_x = matrix(&c["X"]);
    let queries = matrix(&c["queries"]);
    let base = Simca::fit(&base_x, &labels(&c["labels"]), &simca(1)).unwrap();
    let expected = base.diagnostics(&queries).unwrap();
    for factor in flat(&c["factors"]) {
        let scale = |m: &Mat| {
            Mat::new(m.rows, m.cols, m.data.iter().map(|v| v * factor).collect()).unwrap()
        };
        let model = Simca::fit(&scale(&base_x), &labels(&c["labels"]), &simca(1)).unwrap();
        let actual = model.diagnostics(&scale(&queries)).unwrap();
        let ql = actual.q_limits[0] / (factor * factor);
        assert!(
            ql.is_finite() && (ql - expected.q_limits[0]).abs() <= 1e-12 * expected.q_limits[0],
            "{factor}: Q limit {ql}"
        );
        assert!(
            (actual.t2_limits[0] - expected.t2_limits[0]).abs() <= 1e-12 * expected.t2_limits[0]
        );
        assert_eq!(actual.membership, expected.membership, "{factor}");
    }

    // Most probable: always the nearest class.
    let model = Simca::fit(&x, &y, &simca(1)).unwrap();
    let d = model.diagnostics(&matrix(&data["centers"])).unwrap();
    let classes = texts(&model.classes);
    let nearest: Vec<&str> = d.nearest.iter().map(|k| classes[*k].as_str()).collect();
    assert_eq!(nearest, ["amber", "violet"]);

    // Errors.
    for case in s["errors"]["cases"].as_array().unwrap() {
        let err = Simca::fit(&matrix(&case["X"]), &labels(&case["labels"]), &simca(1)).unwrap_err();
        assert_eq!(err.id, case["error"].as_str().unwrap());
    }

    // Iris rows 1:3:150 through the membership report.
    let c = &s["irisMembership"];
    let y = labels(&c["labels"]);
    let x = matrix(&c["X"]);
    let model = Simca::fit(&x, &y, &simca(2)).unwrap();
    assert_eq!(texts(&model.classes), ["setosa", "versicolor", "virginica"]);
    let d = model.diagnostics(&x).unwrap();
    let membership = classification_report(
        &y,
        &Assignment::Membership {
            accepted: d.membership.clone(),
            classes: 3,
        },
        Some(&model.classes),
    )
    .unwrap();
    let support: Vec<f64> = membership.per_class.iter().map(|r| r.support).collect();
    assert_eq!(support, [17.0, 17.0, 16.0]);
    let strict = Labels::Text(strict_labels(&model, &x));
    let report = classification_report(&y, &Assignment::Labels(strict), None).unwrap();
    assert!((report.accuracy - membership.accuracy).abs() <= 1e-15);
    let own = texts(&y);
    for (k, row) in membership.per_class.iter().enumerate() {
        let hits = (0..x.rows)
            .filter(|&i| d.membership[i * 3 + k] && own[i] == classes_of(&model)[k])
            .count();
        assert!((row.sensitivity - hits as f64 / row.support).abs() <= 1e-15);
    }
    println!(
        "iris membership accuracy {:.4}, strict {:.4}",
        membership.accuracy, report.accuracy
    );
}

fn classes_of(model: &Simca) -> Vec<String> {
    texts(&model.classes)
}

fn knn(neighbors: usize, weight: &str) -> KnnOptions {
    KnnOptions {
        num_neighbors: neighbors,
        weight: DistanceWeight::parse(weight).unwrap(),
        ..Default::default()
    }
}

#[test]
fn knn_votes_weights_and_ties() {
    let f = load("classifiers_patworks.json");
    let c = &f["knn"];
    let x = matrix(&c["X"]);
    let y = labels(&c["labels"]);
    for case in c["classify"].as_array().unwrap() {
        let k = case["neighbors"].as_u64().unwrap() as usize;
        let model = KnnClassifier::fit(&x, &y, &knn(k, case["weight"].as_str().unwrap())).unwrap();
        let q = Mat::new(1, 1, vec![case["query"].as_f64().unwrap()]).unwrap();
        if let Some(label) = case["label"].as_str() {
            let index = model.predict_indices(&q).unwrap()[0];
            assert_eq!(texts(&model.classes)[index], label, "{case}");
        }
        if !case["proba"].is_null() {
            let p = model.predict_proba(&q).unwrap();
            let want = flat(&case["proba"]);
            for (a, b) in p.data.iter().zip(&want) {
                if case["exact"].as_bool() == Some(true) {
                    assert_eq!(a, b);
                } else {
                    assert!((a - b).abs() <= 1e-12, "{case}: {a} vs {b}");
                }
            }
        }
    }
    let n = &c["neighbors"];
    let model = KnnClassifier::fit(&x, &y, &knn(3, "inverse")).unwrap();
    let found = model
        .find_neighbors(&Mat::new(1, 1, vec![0.9]).unwrap())
        .unwrap();
    let want: Vec<usize> = flat(&n["index"]).iter().map(|v| *v as usize).collect();
    assert_eq!(found.index, want);
    for (a, b) in found.distance.iter().zip(flat(&n["distance"])) {
        assert!((a - b).abs() <= 1e-12);
    }
    let response = Mat::new(5, 1, flat(&c["y"])).unwrap();
    for case in c["regress"].as_array().unwrap() {
        let k = case["neighbors"].as_u64().unwrap() as usize;
        let model =
            KnnRegressor::fit(&x, &response, &knn(k, case["weight"].as_str().unwrap())).unwrap();
        let v = model
            .predict(&Mat::new(1, 1, vec![case["query"].as_f64().unwrap()]).unwrap())
            .unwrap()
            .data[0];
        let want = case["value"].as_f64().unwrap();
        if case["exact"].as_bool() == Some(true) {
            assert_eq!(v, want);
        } else {
            assert!((v - want).abs() <= 1e-12, "{case}: {v}");
        }
    }
}

fn iris() -> (Mat, Labels) {
    let f = load("classifiers_reference.json");
    (
        matrix(&f["data"]["iris"]["X"]),
        labels(&f["data"]["iris"]["labels"]),
    )
}

#[test]
fn knn_one_neighbour_reproduces_training_labels() {
    let (x, y) = iris();
    let (_, codes) = y.classes_and_codes();
    for distance in ["euclidean", "cosine", "mahalanobis"] {
        let options = KnnOptions {
            num_neighbors: 1,
            distance: Distance::parse(distance).unwrap(),
            ..Default::default()
        };
        let model = KnnClassifier::fit(&x, &y, &options).unwrap();
        assert_eq!(model.predict_indices(&x).unwrap(), codes, "{distance}");
    }
    let targets = Mat::new(x.rows, 1, (1..=x.rows).map(|i| i as f64).collect()).unwrap();
    // Iris has duplicate rows (102 and 143): the first of them is the neighbour of both.
    let model = KnnRegressor::fit(&x, &targets, &knn(1, "equal")).unwrap();
    let p = model.predict(&x).unwrap();
    let mismatched: Vec<usize> = (0..x.rows)
        .filter(|&i| p.data[i] != (i + 1) as f64)
        .collect();
    for &i in &mismatched {
        assert!(
            (0..i).any(|j| x.row(j) == x.row(i)),
            "row {i} is not a duplicate"
        );
    }
}

fn mat_t(m: &Mat) -> Mat {
    let mut out = Mat::zeros(m.cols, m.rows);
    for i in 0..m.rows {
        for j in 0..m.cols {
            out.data[j * m.rows + i] = m.data[i * m.cols + j];
        }
    }
    out
}

/// Solve the small symmetric system S a = b by Gaussian elimination.
fn solve(s: &Mat, b: &[f64]) -> Vec<f64> {
    let n = s.rows;
    let mut a = s.data.clone();
    let mut x = b.to_vec();
    for c in 0..n {
        let p = (c..n)
            .max_by(|&i, &j| a[i * n + c].abs().total_cmp(&a[j * n + c].abs()))
            .unwrap();
        for k in 0..n {
            a.swap(c * n + k, p * n + k);
        }
        x.swap(c, p);
        for r in c + 1..n {
            let f = a[r * n + c] / a[c * n + c];
            for k in c..n {
                a[r * n + k] -= f * a[c * n + k];
            }
            x[r] -= f * x[c];
        }
    }
    for c in (0..n).rev() {
        let mut v = x[c];
        for k in c + 1..n {
            v -= a[c * n + k] * x[k];
        }
        x[c] = v / a[c * n + c];
    }
    x
}

#[test]
fn lda_is_fishers_discriminant() {
    let f = load("classifiers_patworks.json");
    let c = &f["properties"]["fisher"];
    let x = matrix(&c["X"]);
    let y = labels(&c["labels"]);
    let model = DiscriminantAnalysis::fit(&x, &y, &DaOptions::default()).unwrap();
    let (n, p) = (x.rows, x.cols);
    let first: Vec<usize> = (0..n).filter(|&i| i < 30).collect();
    let second: Vec<usize> = (30..n).collect();
    let mean = |rows: &[usize]| {
        (0..p)
            .map(|j| rows.iter().map(|&i| x.get(i, j)).sum::<f64>() / rows.len() as f64)
            .collect::<Vec<f64>>()
    };
    let (m1, m2) = (mean(&first), mean(&second));
    let mut sw = Mat::zeros(p, p);
    for (rows, m) in [(&first, &m1), (&second, &m2)] {
        for &i in rows.iter() {
            for a in 0..p {
                for b in 0..p {
                    sw.data[a * p + b] += (x.get(i, a) - m[a]) * (x.get(i, b) - m[b]);
                }
            }
        }
    }
    sw.data.iter_mut().for_each(|v| *v /= (n - 2) as f64);
    let diff: Vec<f64> = m1.iter().zip(&m2).map(|(a, b)| a - b).collect();
    let fisher = solve(&sw, &diff);
    let coef = model.coefficients.as_ref().unwrap();
    for a in 0..p {
        let direction = coef.get(a, 0) - coef.get(a, 1);
        assert!(
            (direction - fisher[a]).abs() <= 1e-10 * fisher[a].abs(),
            "{direction} vs {}",
            fisher[a]
        );
    }
    assert_eq!(model.applied_regularization, vec![0.0, 0.0]);
    let quad = |m: &[f64]| m.iter().zip(solve(&sw, m)).map(|(a, b)| a * b).sum::<f64>();
    let constant = -0.5 * (quad(&m1) - quad(&m2)) + (model.priors[0] / model.priors[1]).ln();
    let predicted = model.predict_indices(&x).unwrap();
    let (scores, _) = model.discriminants(&x).unwrap();
    let constants = model.constants.as_ref().unwrap();
    for i in 0..n {
        let s: f64 = (0..p).map(|a| x.get(i, a) * fisher[a]).sum::<f64>() + constant;
        assert_eq!(predicted[i] == 0, s > 0.0, "row {i}");
        let linear =
            |k: usize| (0..p).map(|a| x.get(i, a) * coef.get(a, k)).sum::<f64>() + constants[k];
        let gap = (scores.get(i, 0) - scores.get(i, 1)) - (linear(0) - linear(1));
        assert!(gap.abs() <= 1e-9, "row {i}: {gap}");
    }
    let _ = mat_t(&x);
}

#[test]
fn qda_posteriors_pooling_and_priors() {
    let (x, y) = iris();
    let options = DaOptions {
        kind: DaType::Quadratic,
        ..Default::default()
    };
    let qda = DiscriminantAnalysis::fit(&x, &y, &options).unwrap();
    let p = qda.predict_proba(&x).unwrap();
    let (classes, codes) = y.classes_and_codes();
    let k_count = classes.len();
    let predicted = qda.predict_indices(&x).unwrap();
    let accuracy =
        predicted.iter().zip(&codes).filter(|(a, b)| a == b).count() as f64 / x.rows as f64;
    assert!(accuracy >= 0.95, "accuracy {accuracy}");
    // Gaussian densities from cov(rows) directly.
    let mut densities = Mat::zeros(x.rows, k_count);
    for k in 0..k_count {
        let rows: Vec<usize> = (0..x.rows).filter(|&i| codes[i] == k).collect();
        let d = x.cols;
        let m: Vec<f64> = (0..d)
            .map(|j| rows.iter().map(|&i| x.get(i, j)).sum::<f64>() / rows.len() as f64)
            .collect();
        let mut s = Mat::zeros(d, d);
        for &i in &rows {
            for a in 0..d {
                for b in 0..d {
                    s.data[a * d + b] +=
                        (x.get(i, a) - m[a]) * (x.get(i, b) - m[b]) / (rows.len() - 1) as f64;
                }
            }
        }
        // det by elimination
        let det = {
            let mut a = s.data.clone();
            let mut det = 1.0;
            for c in 0..d {
                det *= a[c * d + c];
                for r in c + 1..d {
                    let f = a[r * d + c] / a[c * d + c];
                    for kk in c..d {
                        a[r * d + kk] -= f * a[c * d + kk];
                    }
                }
            }
            det
        };
        for i in 0..x.rows {
            let c: Vec<f64> = (0..d).map(|j| x.get(i, j) - m[j]).collect();
            let q: f64 = c.iter().zip(solve(&s, &c)).map(|(a, b)| a * b).sum();
            densities.data[i * k_count + k] = qda.priors[k] * (-0.5 * q).exp() / det.sqrt();
        }
    }
    for i in 0..x.rows {
        let total: f64 = densities.row(i).iter().sum();
        let sum: f64 = p.row(i).iter().sum();
        assert!((sum - 1.0).abs() <= 1e-12);
        for k in 0..k_count {
            assert!((p.get(i, k) - densities.get(i, k) / total).abs() <= 1e-9);
        }
    }
    let pooled = DiscriminantAnalysis::fit(
        &x,
        &y,
        &DaOptions {
            kind: DaType::Quadratic,
            pooling: 1.0,
            ..Default::default()
        },
    )
    .unwrap();
    let lda = DiscriminantAnalysis::fit(&x, &y, &DaOptions::default()).unwrap();
    let (a, b) = (
        pooled.predict_proba(&x).unwrap(),
        lda.predict_proba(&x).unwrap(),
    );
    assert!(a
        .data
        .iter()
        .zip(&b.data)
        .all(|(u, v)| (u - v).abs() <= 1e-10));
    let uniform = DiscriminantAnalysis::fit(
        &x,
        &y,
        &DaOptions {
            priors: Priors::Uniform,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(uniform
        .priors
        .iter()
        .all(|v| (v - 1.0 / 3.0).abs() <= 1e-15));
}

#[test]
fn singular_covariances_are_shrunk() {
    let f = load("classifiers_patworks.json");
    let c = &f["properties"]["singular"];
    let x = matrix(&c["X"]);
    let y = labels(&c["labels"]);
    let lda = DiscriminantAnalysis::fit(&x, &y, &DaOptions::default()).unwrap();
    assert!(lda.applied_regularization[0] > 0.0);
    assert!(lda.predict_proba(&x).unwrap().is_finite());
    let qda = DiscriminantAnalysis::fit(
        &x,
        &y,
        &DaOptions {
            kind: DaType::Quadratic,
            regularization: 0.5,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(qda.applied_regularization, vec![0.5, 0.5]);
    let (_, codes) = y.classes_and_codes();
    let right = qda
        .predict_indices(&x)
        .unwrap()
        .iter()
        .zip(&codes)
        .filter(|(a, b)| a == b)
        .count();
    assert!(right as f64 / 12.0 >= 0.75);
    let knn = KnnClassifier::fit(
        &x,
        &y,
        &KnnOptions {
            num_neighbors: 1,
            distance: Distance::Mahalanobis,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(knn.space.applied_regularization > 0.0);
    let err = DiscriminantAnalysis::fit(
        &x,
        &y,
        &DaOptions {
            priors: Priors::Given(vec![1.0, 2.0, 3.0]),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.id, "patworks:classification:Priors");
    let err = DaOptions {
        priors: Priors::Given(vec![1.0, -1.0]),
        ..Default::default()
    }
    .validate()
    .unwrap_err();
    assert_eq!(err.id, "patworks:classification:Priors");
}

#[test]
fn simca_and_discriminant_exact_ties_go_to_the_first_class() {
    // One class fitted under two names: SIMCA's nearest class (MATLAB min)
    // and the largest DA posterior (MATLAB max) are the first of the two.
    let f = load("classifiers_patworks.json");
    let a = &f["simca"]["ambiguous"];
    let x = matrix(&a["X"]);
    let y = labels(&a["labels"]);
    let model = Simca::fit(&x, &y, &simca(1)).unwrap();
    let d = model.diagnostics(&x).unwrap();
    assert!(
        d.nearest.iter().all(|k| *k == 0),
        "SIMCA nearest: {:?}",
        d.nearest
    );
    let da = DiscriminantAnalysis::fit(&x, &y, &DaOptions::default()).unwrap();
    let p = da.classify(&x).unwrap();
    assert!(p.posteriors.data.chunks(2).all(|r| r[0] == r[1]));
    assert!(
        p.labels.iter().all(|k| *k == 0),
        "DA labels: {:?}",
        p.labels
    );
}

#[test]
fn discriminant_knn_simca_refuse_non_finite_predictors() {
    // MATLAB's mustBeFinite: no class for a NaN or infinite row.
    let (x, y) = iris();
    let mut bad = Mat::new(1, 4, x.row(0).to_vec()).unwrap();
    for v in [f64::NAN, f64::INFINITY] {
        bad.data[2] = v;
        for kind in [DaType::Linear, DaType::Quadratic] {
            let da = DiscriminantAnalysis::fit(
                &x,
                &y,
                &DaOptions {
                    kind,
                    ..Default::default()
                },
            )
            .unwrap();
            for err in [
                da.predict_indices(&bad).unwrap_err(),
                da.classify(&bad).unwrap_err(),
                da.discriminants(&bad).unwrap_err(),
            ] {
                assert_eq!(err.id, "MATLAB:validators:mustBeFinite");
            }
        }
        let knn = KnnClassifier::fit(&x, &y, &KnnOptions::default()).unwrap();
        assert_eq!(
            knn.classify(&bad).unwrap_err().id,
            "MATLAB:validators:mustBeFinite"
        );
        let simca = Simca::fit(&x, &y, &simca(2)).unwrap();
        assert_eq!(
            simca.diagnostics(&bad).unwrap_err().id,
            "MATLAB:validators:mustBeFinite"
        );
    }
}

#[test]
fn knn_votes_equal_up_to_rounding_are_tied() {
    // KNN.m: classes within 1e-12 * max(best, 1) of the most votes are tied.
    // Inverse weights at distances 0.3 and 1.2 (class A) and 0.4 and 0.6
    // (class B) give 1/0.3 + 1/1.2 = 1/0.4 + 1/0.6 exactly, but the rounded
    // sums put B ahead by one ulp; the tie goes to A, the nearest neighbour.
    let x = Mat::new(4, 1, vec![0.3, 0.4, 0.6, 1.2]).unwrap();
    let y = Labels::Text(["A", "B", "B", "A"].map(String::from).to_vec());
    let model = KnnClassifier::fit(&x, &y, &knn(4, "inverse")).unwrap();
    let (labels, shares) = model.classify(&Mat::new(1, 1, vec![0.0]).unwrap()).unwrap();
    assert!(
        shares.data[0] < shares.data[1],
        "B ahead after rounding: {:?}",
        shares.data
    );
    assert_eq!(labels, vec![0]);
}
