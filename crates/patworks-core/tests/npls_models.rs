//! N-PLS against
//!
//! - what PATworks' own tests state ("npls" of `multiway_patworks.json`,
//!   tools/extract_multiway_fixtures.py), with their tolerances;
//! - an independent calculation in NumPy and SciPy (`npls_reference.json`,
//!   tools/make_npls_reference.py): the weights as the maximum of a direct
//!   search over all profiles, the core by one regression on the whole
//!   Kronecker product, PLS2 by NIPALS, and cross-validation by refits. The
//!   limits are at the comparisons, with what was observed.

mod common;

use common::{assert_close, flat, load, matrix, max_abs_diff};
use patworks_core::npls::{fit_npls, NplsModel, NplsOptions};
use patworks_core::{Mat, Pls, Result};
use serde_json::Value;

fn sizes(value: &Value) -> Vec<usize> {
    flat(value).iter().map(|v| *v as usize).collect()
}

struct Array {
    data: Vec<f64>,
    shape: Vec<usize>,
}

fn array(value: &Value) -> Array {
    Array {
        data: flat(&value["data"]),
        shape: sizes(&value["shape"]),
    }
}

fn options(given: &Value) -> NplsOptions {
    let d = NplsOptions::default();
    let whole = |name: &str, default: usize| given[name].as_u64().map_or(default, |v| v as usize);
    let real = |name: &str, default: f64| given[name].as_f64().unwrap_or(default);
    NplsOptions {
        num_components: whole("numComponents", d.num_components),
        sample_mode: whole("sampleMode", d.sample_mode),
        center: given["center"].as_bool().unwrap_or(d.center),
        feature_shape: if given["featureShape"].is_null() {
            Vec::new()
        } else {
            sizes(&given["featureShape"])
        },
        seed: whole("seed", d.seed as usize) as u32,
        max_iterations: whole("maxIterations", d.max_iterations),
        tolerance: real("tolerance", d.tolerance),
        max_bytes: real("maxBytes", d.max_bytes),
    }
}

fn fit(x: &Array, y: &Mat, given: &Value) -> Result<NplsModel> {
    fit_npls(&x.data, &x.shape, y, &options(given))
}

fn total(x: &[f64]) -> f64 {
    x.iter().map(|v| v * v).sum()
}

fn apart(a: &[f64], b: &[f64]) -> Vec<f64> {
    assert_eq!(a.len(), b.len());
    a.iter().zip(b).map(|(x, y)| x - y).collect()
}

fn falls(values: &[f64], limit: f64) -> bool {
    values.windows(2).all(|w| w[1] - w[0] <= limit)
}

/// The samples of an array of two feature modes in rows, C order.
fn as_rows(data: &[f64], shape: &[usize], samples: usize) -> Mat {
    let n = shape[samples];
    let strides = [shape[1] * shape[2], shape[2], 1];
    let others: Vec<usize> = (0..3).filter(|&m| m != samples).collect();
    let mut out = Mat::zeros(n, data.len() / n);
    for i in 0..n {
        for a in 0..shape[others[0]] {
            for b in 0..shape[others[1]] {
                out.row_mut(i)[a * shape[others[1]] + b] =
                    data[i * strides[samples] + a * strides[others[0]] + b * strides[others[1]]];
            }
        }
    }
    out
}

#[test]
fn what_patworks_tests_state() {
    let fixture = load("multiway_patworks.json");
    let of = |name: &Value| array(&fixture["arrays"][name.as_str().unwrap()]);
    let cases = fixture["npls"].as_array().unwrap();
    assert_eq!(cases.len(), 23);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let (x, y, expect) = (of(&case["array"]), matrix(&case["y"]), &case["expect"]);
        let fitted = fit(&x, &y, &case["options"]);
        if let Some(id) = expect["error"].as_str() {
            assert_eq!(fitted.unwrap_err().id, id, "{name}");
            continue;
        }
        let model = fitted.unwrap();
        let tol = |key: &str| expect[key].as_f64();
        for query in expect["predicts"].as_array().unwrap_or(&Vec::new()) {
            let q = of(&query["array"]);
            let predicted = model.predict(&q.data, &q.shape).unwrap();
            let wanted = matrix(&query["gives"]);
            assert_eq!(
                (predicted.rows, predicted.cols),
                (wanted.rows, wanted.cols),
                "{name}"
            );
            let limit = query["tol"].as_f64().unwrap();
            assert_close(name, &predicted.data, &wanted.data, limit, 0.0);
            let result = model.diagnostics(&q.data, &q.shape, Some(&wanted)).unwrap();
            assert_eq!(result.predictions, predicted, "{name}");
            if let Some(limit) = tol("r2Tol") {
                let r2 = result.metrics.unwrap().r2;
                let mean = r2.iter().sum::<f64>() / r2.len() as f64;
                assert_close(name, &[mean], &[1.0], limit, 0.0);
            }
        }
        if let Some(limit) = tol("yMeanTol") {
            assert_close(name, &model.y_mean, &y.column_means(), limit, 0.0);
        }
        if let Some(limit) = tol("ownScores") {
            let scores = model.transform(&x.data, &x.shape).unwrap();
            assert_close(name, &scores.data, &model.training_scores.data, limit, 0.0);
        }
        if let Some(limit) = tol("reconstructNorm") {
            let (rebuilt, shape) = model.reconstruct().unwrap();
            assert_eq!(shape, x.shape, "{name}");
            assert!(total(&apart(&rebuilt, &x.data)).sqrt() < limit, "{name}");
        }
        if let Some(count) = expect["components"].as_u64() {
            assert_eq!(model.components() as u64, count, "{name}");
        }
        if let Some(converged) = expect["converged"].as_bool() {
            assert_eq!(model.converged, converged, "{name}");
        }
        if let Some(reason) = expect["reason"].as_str() {
            assert_eq!(model.termination_reason, reason, "{name}");
        }
        if let Some(given) = expect["factorSizes"].as_array() {
            let mut factors: Vec<&Mat> = model.weights.iter().collect();
            factors.insert(model.sample_mode, &model.training_scores);
            for (factor, size) in factors.iter().zip(given) {
                assert_eq!(vec![factor.rows, factor.cols], sizes(size), "{name}");
            }
        }
        if let Some(id) = expect["refusedQuery"]["error"].as_str() {
            let shape = sizes(&expect["refusedQuery"]["shape"]);
            let ones = vec![1.0; shape.iter().product()];
            assert_eq!(model.predict(&ones, &shape).unwrap_err().id, id, "{name}");
        }
        if let Some(limit) = tol("yFalls") {
            assert!(falls(&model.y_residual_sum_squares, limit), "{name}");
        }
        if let Some(limit) = tol("regressionTol") {
            // The regression of the centred responses on the two scores, by
            // the two normal equations.
            let t = &model.training_scores;
            let (one, two) = (t.column(0), t.column(1));
            let along = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f64>();
            let (aa, ab, bb) = (along(&one, &one), along(&one, &two), along(&two, &two));
            for r in 0..y.cols {
                let own: Vec<f64> = y.column(r).iter().map(|v| v - model.y_mean[r]).collect();
                let (ay, by) = (along(&one, &own), along(&two, &own));
                let det = aa * bb - ab * ab;
                let wanted = [(ay * bb - by * ab) / det, (by * aa - ay * ab) / det];
                let found = [0, 1].map(|a| model.score_coefficients.get(a, r));
                assert_close(name, &found, &wanted, limit, 0.0);
            }
        }
        if let Some(limit) = tol("coreOrthogonal") {
            let (rebuilt, _) = model.reconstruct().unwrap();
            let left = apart(&x.data, &rebuilt);
            let rows = as_rows(&left, &x.shape, model.sample_mode);
            let (t, w1, w2) = (&model.training_scores, &model.weights[0], &model.weights[1]);
            for a in 0..t.cols {
                for b in 0..w1.cols {
                    for c in 0..w2.cols {
                        let mut sum = 0.0;
                        for i in 0..t.rows {
                            for j in 0..w1.rows {
                                for k in 0..w2.rows {
                                    sum += t.get(i, a)
                                        * w1.get(j, b)
                                        * w2.get(k, c)
                                        * rows.get(i, j * w2.rows + k);
                                }
                            }
                        }
                        assert!(sum.abs() < limit, "{name}: {sum:e}");
                    }
                }
            }
            let last = *model.x_residual_sum_squares.last().unwrap();
            let relative = tol("xResidualRelTol").unwrap();
            assert_close(name, &[last], &[total(&left)], 0.0, relative);
            let falling = tol("xFalls").unwrap();
            assert!(falls(&model.x_residual_sum_squares, falling), "{name}");
            for w in [w1, w2] {
                for a in 0..w.cols {
                    let length = total(&w.column(a)).sqrt();
                    assert_close(name, &[length], &[1.0], tol("unit").unwrap(), 0.0);
                }
            }
            assert_eq!(
                model.core.len(),
                sizes(&expect["coreSize"]).iter().product::<usize>()
            );
        }
        if let Some(limit) = expect["samePls"]["tol"].as_f64() {
            let count = expect["samePls"]["components"].as_u64().unwrap() as usize;
            let calibration = Mat::new(x.shape[0], x.shape[1], x.data.clone()).unwrap();
            let pls = Pls::fit(&calibration, &y.data, count, false).unwrap();
            let query = of(&expect["samePls"]["query"]);
            for a in [&x, &query] {
                let rows = Mat::new(a.shape[0], a.shape[1], a.data.clone()).unwrap();
                let own = model.predict(&a.data, &a.shape).unwrap().data;
                let other = pls.predict(&rows).unwrap();
                println!("PLS: {:.1e}", max_abs_diff(&own, &other));
                assert_close(name, &own, &other, limit, 0.0);
            }
        }
    }
}

/// `found` and `wanted`, relative to the largest wanted value.
fn near(what: &str, found: &[f64], wanted: &[f64], limit: f64) {
    let size = wanted.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let off = max_abs_diff(found, wanted) / size;
    println!("{what}: {off:.1e}");
    assert!(off <= limit, "{what}: {off:e}");
}

#[test]
fn the_weights_are_those_of_a_direct_search() {
    let fixture = load("npls_reference.json");
    let y = matrix(&fixture["y"]);
    for case in fixture["models"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let x = array(&fixture[case["array"].as_str().unwrap()]);
        let new = array(&fixture[case["new"].as_str().unwrap()]);
        let y = if x.shape.len() == 4 {
            matrix(&fixture["y4"])
        } else {
            y.select_columns(0, case["responses"].as_u64().unwrap() as usize)
        };
        // With several responses the default rule stops the alternation while
        // the weights still move by about its tolerance.
        let mut given = case["options"].clone();
        given["tolerance"] = 1e-14.into();
        given["maxIterations"] = 5000.into();
        let model = fit(&x, &y, &given).unwrap();
        assert_eq!(model.termination_reason, "component-limit", "{name}");
        let say = |what: &str| format!("{name}: {what}");
        // With four modes the profiles alternate too, and end when their
        // covariance settles, which it does before they do (it depends on
        // them by the square): 1.8e-10 was observed, 8e-15 with three modes.
        let limit = if x.shape.len() == 4 { 1e-9 } else { 1e-12 };
        for (mode, w) in model.weights.iter().enumerate() {
            let what = say(&format!("weights of mode {}", mode + 2));
            near(
                &what,
                &w.data,
                &flat(&matrix_of(&case["weights"][mode])),
                limit,
            );
        }
        let scores = &model.training_scores.data;
        near(&say("scores"), scores, &matrix(&case["scores"]).data, limit);
        let new_scores = model.transform(&new.data, &new.shape).unwrap();
        let wanted = matrix(&case["newScores"]);
        near(&say("new scores"), &new_scores.data, &wanted.data, limit);
        for (what, a, key) in [
            ("fitted", &x, "fitted"),
            ("predictions", &new, "predictions"),
        ] {
            let found = model.predict(&a.data, &a.shape).unwrap();
            near(&say(what), &found.data, &matrix(&case[key]).data, limit);
        }
        for (what, found, key) in [
            (
                "responses left",
                &model.y_residual_sum_squares,
                "yResidualSumSquares",
            ),
            (
                "array left",
                &model.x_residual_sum_squares,
                "xResidualSumSquares",
            ),
            ("core", &model.core, "core"),
        ] {
            let wanted = if key == "core" {
                &case[key]["data"]
            } else {
                &case[key]
            };
            near(&say(what), found, &flat(wanted), 1e-9);
        }
        // The samples in another mode are the same model.
        if x.shape.len() == 3 {
            let (n, j, k) = (x.shape[0], x.shape[1], x.shape[2]);
            let mut turned = Array {
                data: Vec::new(),
                shape: vec![j, n, k],
            };
            for b in 0..j {
                for a in 0..n {
                    let from = (a * j + b) * k;
                    turned.data.extend_from_slice(&x.data[from..from + k]);
                }
            }
            given["sampleMode"] = 2.into();
            let other = fit(&turned, &y, &given).unwrap();
            near(
                &say("samples in mode 2"),
                &other.training_scores.data,
                scores,
                1e-10,
            );
        }
    }
}

/// Rows of rows, as one flat list value.
fn matrix_of(value: &Value) -> Value {
    Value::from(matrix(value).data)
}

#[test]
fn the_alternation_goes_round_as_the_help_text_says() {
    let fixture = load("npls_reference.json");
    let (x, y) = (array(&fixture["x"]), matrix(&fixture["y"]));
    let given = serde_json::json!({ "numComponents": fixture["rounds"]["numComponents"] });
    let model = fit(&x, &y, &given).unwrap();
    assert_eq!(
        model.component_iterations,
        sizes(&fixture["rounds"]["counts"])
    );
}

#[test]
fn with_a_mode_of_size_one_it_is_pls_of_several_responses() {
    let fixture = load("npls_reference.json");
    let own = &fixture["pls2"];
    let (x, new, y) = (array(&own["x"]), array(&own["new"]), matrix(&fixture["y"]));
    for (count, wanted) in own["predictions"].as_object().unwrap() {
        let given = serde_json::json!({
            "numComponents": count.parse::<usize>().unwrap(), "featureShape": [x.shape[1], 1],
            "tolerance": 1e-14, "maxIterations": 5000,
        });
        let model = fit(&x, &y, &given).unwrap();
        let found = model.predict(&new.data, &new.shape).unwrap();
        let what = format!("PLS2 of {count} components");
        near(&what, &found.data, &matrix(wanted).data, 1e-12); // (5e-16 was observed)
    }
}

#[test]
fn an_early_end_says_why() {
    let fixture = load("npls_reference.json");
    let (x, y) = (array(&fixture["x"]), matrix(&fixture["y"]));
    // Three samples, not centered, have three directions.
    let few = Array {
        data: x.data[..3 * 63].to_vec(),
        shape: vec![3, 9, 7],
    };
    let responses = y.select_rows(&[0, 1, 2]);
    let given = serde_json::json!({ "numComponents": 5, "center": false });
    let model = fit(&few, &responses, &given).unwrap();
    assert!(model.components() <= 3);
    assert_ne!(model.termination_reason, "component-limit");
    // A response that the array has nothing to do with.
    let mut beside = Array {
        data: vec![0.0; 4 * 2 * 2],
        shape: vec![4, 2, 2],
    };
    for (i, v) in [1.0, -1.0, 1.0, -1.0].iter().enumerate() {
        beside.data[i * 4..i * 4 + 4].fill(*v);
    }
    let other = Mat::new(4, 1, vec![1.0, 1.0, -1.0, -1.0]).unwrap();
    let model = fit(&beside, &other, &serde_json::json!({})).unwrap();
    assert_eq!(model.components(), 0);
    assert_eq!(model.termination_reason, "no-predictive-covariance");
    let back = model.inverse_transform(&Mat::zeros(2, 0)).unwrap();
    assert_eq!(back, (vec![0.0; 8], vec![2, 2, 2]));
    assert_eq!(
        model.inverse_transform(&Mat::zeros(2, 1)).unwrap_err().id,
        "patworks:multiway:ScoreShape"
    );
}
