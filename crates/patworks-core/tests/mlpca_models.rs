//! MLPCA against
//!
//! - what PATworks' own tests state ("mlpca" of `multiway_patworks.json`,
//!   tools/extract_multiway_fixtures.py), with their tolerances;
//! - an independent calculation in NumPy and SciPy (`mlpca_reference.json`,
//!   tools/make_mlpca_reference.py): the least sum of squares that a direct
//!   minimisation over all scores and loadings finds, the closed form where
//!   the standard deviations are a product of rows and columns, and the sum
//!   after every iteration. The limits are at the comparisons, with what was
//!   observed.
//!
//! And properties: equal standard deviations give the uncentered singular
//! value decomposition, a matrix of exact rank is found again, and a value
//! with a very large standard deviation does not count.

mod common;

use common::{assert_close, flat, load, matrix, max_abs_diff};
use patworks_core::augment::RandomState;
use patworks_core::mlpca::{fit_mlpca, MlpcaModel, MlpcaOptions};
use patworks_core::svd::svd_econ;
use patworks_core::{Mat, Result};
use serde_json::Value;

fn options(given: &Value) -> MlpcaOptions {
    let d = MlpcaOptions::default();
    let whole = |name: &str, default: usize| given[name].as_u64().map_or(default, |v| v as usize);
    MlpcaOptions {
        num_components: whole("numComponents", d.num_components),
        max_iterations: whole("maxIterations", d.max_iterations),
        tolerance: given["tolerance"].as_f64().unwrap_or(d.tolerance),
    }
}

fn product(a: &Mat, b_turned: &Mat) -> Mat {
    let mut out = Mat::zeros(a.rows, b_turned.rows);
    for i in 0..a.rows {
        for j in 0..b_turned.rows {
            out.row_mut(i)[j] = (0..a.cols).map(|r| a.get(i, r) * b_turned.get(j, r)).sum();
        }
    }
    out
}

fn turned(a: &Mat) -> Mat {
    let columns: Vec<f64> = (0..a.cols).flat_map(|j| a.column(j)).collect();
    Mat::new(a.cols, a.rows, columns).unwrap()
}

fn squares(x: &Mat, s: &Mat, model: &Mat) -> f64 {
    let cells = x.data.iter().zip(&model.data).zip(&s.data);
    cells.map(|((x, m), s)| ((x - m) / s).powi(2)).sum()
}

fn reconstruct(model: &MlpcaModel) -> Mat {
    model.inverse_transform(&model.training_scores).unwrap()
}

/// The weighted regression of each row on one or two columns, by the normal
/// equations.
fn weighted(x: &Mat, s: &Mat, v: &Mat) -> Mat {
    let mut out = Mat::zeros(x.rows, v.cols);
    for i in 0..x.rows {
        let along = |a: &[f64], b: &[f64]| -> f64 {
            (0..x.cols).map(|j| a[j] * b[j] / s.get(i, j).powi(2)).sum()
        };
        let first = v.column(0);
        if v.cols == 1 {
            out.row_mut(i)[0] = along(&first, x.row(i)) / along(&first, &first);
        } else {
            let second = v.column(1);
            let (aa, ab, bb) = (
                along(&first, &first),
                along(&first, &second),
                along(&second, &second),
            );
            let (ax, bx) = (along(&first, x.row(i)), along(&second, x.row(i)));
            let det = aa * bb - ab * ab;
            out.row_mut(i)[0] = (ax * bb - bx * ab) / det;
            out.row_mut(i)[1] = (bx * aa - ax * ab) / det;
        }
    }
    out
}

fn scaled(m: Mat, by: Option<f64>) -> Mat {
    let data = m.data.iter().map(|v| v * by.unwrap_or(1.0)).collect();
    Mat::new(m.rows, m.cols, data).unwrap()
}

fn rises(values: &[f64]) -> f64 {
    values
        .windows(2)
        .map(|w| w[1] - w[0])
        .fold(f64::NEG_INFINITY, f64::max)
}

#[test]
fn what_patworks_tests_state() {
    let fixture = &load("multiway_patworks.json")["mlpca"];
    let of = |name: &Value| match name.as_str() {
        Some(name) => matrix(&fixture["matrices"][name]),
        None => Mat::zeros(0, 0),
    };
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let expect = &case["expect"];
        let x = scaled(of(&case["x"]), case["xScale"].as_f64());
        let s = scaled(of(&case["s"]), case["sScale"].as_f64());
        let fitted: Result<MlpcaModel> = fit_mlpca(&x, &s, &options(&case["options"]));
        if let Some(id) = expect["error"].as_str() {
            assert_eq!(fitted.unwrap_err().id, id, "{name}");
            continue;
        }
        let model = fitted.unwrap();
        let tol = |key: &str| expect[key].as_f64();
        let close = |found: &[f64], wanted: &[f64], abs: f64, rel: f64| {
            assert_close(name, found, wanted, abs, rel)
        };
        assert_eq!(
            model.objective_history.len(),
            model.num_iterations + 1,
            "{name}"
        );
        if expect["reconstructs"].is_object() {
            let given = &expect["reconstructs"];
            close(
                &reconstruct(&model).data,
                &of(&given["gives"]).data,
                given["tol"].as_f64().unwrap(),
                0.0,
            );
        }
        if expect["projector"].is_object() {
            let given = &expect["projector"];
            let found = product(&model.loadings, &model.loadings);
            close(
                &found.data,
                &of(&given["gives"]).data,
                given["tol"].as_f64().unwrap(),
                0.0,
            );
        }
        for (key, found) in [
            ("objective", model.objective),
            ("logObjective", model.log_objective),
        ] {
            if let Some(value) = expect[key]["value"].as_f64() {
                close(
                    &[found],
                    &[value],
                    expect[key]["tol"].as_f64().unwrap(),
                    0.0,
                );
            }
        }
        if let Some(limit) = tol("sumOfSquares") {
            close(
                &[model.objective],
                &[squares(&x, &s, &reconstruct(&model))],
                limit,
                0.0,
            );
        }
        if let Some(count) = expect["iterations"].as_u64() {
            assert_eq!(model.num_iterations as u64, count, "{name}");
        }
        if let Some(count) = expect["iterationsAbove"].as_u64() {
            assert!(model.num_iterations as u64 > count, "{name}");
        }
        if let Some(converged) = expect["converged"].as_bool() {
            assert_eq!(model.converged, converged, "{name}");
        }
        if let Some(reason) = expect["reason"].as_str() {
            assert_eq!(model.termination_reason, reason, "{name}");
        }
        if let Some(limit) = tol("historyRise") {
            assert!(rises(&model.objective_history) <= limit, "{name}");
        }
        if let Some(limit) = tol("logTol") {
            let logs: Vec<f64> = model.objective_history.iter().map(|v| v.ln()).collect();
            close(&model.log_objective_history, &logs, limit, 0.0);
            close(&[model.log_objective], &[model.objective.ln()], 1e-12, 0.0);
            let last = model.objective_history[model.num_iterations];
            close(&[last], &[model.objective], 0.0, tol("endRelTol").unwrap());
        }
        for given in expect["projections"].as_array().unwrap_or(&Vec::new()) {
            let (query, noise) = (of(&given["x"]), of(&given["s"]));
            let (found, _) = model.transform(&query, &noise).unwrap();
            let wanted = weighted(&query, &noise, &model.loadings);
            let limit = given["tol"].as_f64().unwrap();
            close(&found.data, &wanted.data, limit, 0.0);
            let rows = model.inverse_transform(&found).unwrap();
            close(
                &rows.data,
                &product(&wanted, &model.loadings).data,
                limit,
                0.0,
            );
            let plain = product(&query, &turned(&model.loadings));
            assert!(
                max_abs_diff(&found.data, &plain.data) > given["plainFurther"].as_f64().unwrap(),
                "{name}"
            );
        }
        if let Some(limit) = tol("ownScores") {
            let wanted = weighted(&x, &s, &model.loadings);
            let result = model.diagnostics(&x, &s).unwrap();
            close(&model.training_scores.data, &wanted.data, limit, 0.0);
            close(&result.scores.data, &wanted.data, limit, 0.0);
            let rows: Vec<f64> = (0..x.rows)
                .map(|i| {
                    let cells = x
                        .row(i)
                        .iter()
                        .zip(result.reconstruction.row(i))
                        .zip(s.row(i));
                    cells.map(|((x, m), s)| ((x - m) / s).powi(2)).sum()
                })
                .collect();
            close(&result.weighted_residuals, &rows, limit, 0.0);
            if let Some(limit) = tol("residualSum") {
                close(&[rows.iter().sum()], &[model.objective], limit, 0.0);
            }
            if let Some(count) = expect["patternCount"].as_u64() {
                assert_eq!(result.pattern_count as u64, count, "{name}");
            }
        }
        if let Some(limit) = tol("orthonormal") {
            let square = product(&turned(&model.loadings), &turned(&model.loadings));
            close(&square.data, &[1.0, 0.0, 0.0, 1.0], limit, 0.0);
        }
        if let Some(limit) = expect["sameFit"]["tol"].as_f64() {
            // (Of the same data and errors in their own units.)
            let base =
                fit_mlpca(&of(&case["x"]), &of(&case["s"]), &options(&case["options"])).unwrap();
            let unit = case["xScale"].as_f64().unwrap();
            let own: Vec<f64> = reconstruct(&model).data.iter().map(|v| v / unit).collect();
            close(&own, &reconstruct(&base).data, limit, 0.0);
            let noise = case["sScale"].as_f64().unwrap() / unit;
            let relative = expect["sameFit"]["objectiveRelTol"].as_f64().unwrap();
            close(
                &[model.objective * noise * noise],
                &[base.objective],
                0.0,
                relative,
            );
        }
        for given in expect["sameScores"].as_array().unwrap_or(&Vec::new()) {
            let (found, _) = model.transform(&of(&given["x"]), &of(&given["s"])).unwrap();
            let from = given["row"].as_u64().unwrap() as usize * model.loadings.cols;
            let wanted = &model.training_scores.data[from..from + found.data.len()];
            close(&found.data, wanted, given["tol"].as_f64().unwrap(), 0.0);
        }
        if expect["sizes"].is_object() {
            let given = &expect["sizes"];
            let (q, noise) = (of(&given["x"]), of(&given["s"]));
            let relative = given["relTol"].as_f64().unwrap();
            let (all, _) = model.transform(&q, &noise).unwrap();
            let sizes: Vec<f64> = all.data.iter().map(|v| v.abs()).collect();
            close(&sizes, &flat(&given["gives"]), 0.0, relative);
            let (one, _) = model
                .transform(&q.select_rows(&[0]), &noise.select_rows(&[0]))
                .unwrap();
            close(&one.data, &all.data[..1], 0.0, relative);
        }
        if let Some(limit) = tol("startAtMost") {
            assert!(
                model.objective <= limit && model.objective_history[0] <= limit,
                "{name}"
            );
        }
        if let Some(limit) = tol("stationary") {
            let columns = weighted(&turned(&x), &turned(&s), &model.training_scores);
            close(&columns.data, &model.loadings.data, limit, 0.0);
        }
        for given in expect["refused"].as_array().unwrap_or(&Vec::new()) {
            let error = model
                .transform(&of(&given["x"]), &of(&given["s"]))
                .unwrap_err();
            assert_eq!(error.id, given["error"].as_str().unwrap(), "{name}");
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
fn it_ends_at_the_least_sum_of_squares_that_a_direct_search_finds() {
    let fixture = load("mlpca_reference.json");
    for case in fixture["problems"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let say = |what: &str| format!("{name}: {what}");
        let (x, s) = (matrix(&case["x"]), matrix(&case["s"]));
        let best = case["objective"].as_f64().unwrap();

        // With PATworks' defaults: the same sums after every iteration
        // (observed: 5e-15), and an end at most 1.4e-9 of it above the least.
        let model = fit_mlpca(&x, &s, &options(case)).unwrap();
        let ran = if case["secondStart"].is_null() {
            &case["firstStart"]
        } else {
            &case["secondStart"]
        };
        let history = flat(ran);
        assert_eq!(model.num_iterations + 1, history.len(), "{name}");
        near(
            &say("the sum after every iteration"),
            &model.objective_history,
            &history,
            1e-9,
        );
        println!(
            "{name}: above the least by {:.1e} of it",
            model.objective / best - 1.0
        );
        assert!(model.objective <= best * (1.0 + 1e-8), "{name}");
        assert!(best <= model.objective * (1.0 + 1e-12), "{name}");

        // To the end: the same model. (The sum depends on the model by the
        // square, so the model is less certain: 2e-14 and 2e-7 were observed.)
        let mut given = case.clone();
        given["tolerance"] = 1e-15.into();
        given["maxIterations"] = 20000.into();
        let model = fit_mlpca(&x, &s, &options(&given)).unwrap();
        near(&say("the least sum"), &[model.objective], &[best], 1e-12);
        near(
            &say("the model"),
            &reconstruct(&model).data,
            &matrix(&case["model"]).data,
            1e-6,
        );
        near(
            &say("the loadings"),
            &model.loadings.data,
            &matrix(&case["loadings"]).data,
            1e-6,
        );
        near(
            &say("the singular values"),
            &model.singular_values,
            &flat(&case["singularValues"]),
            1e-6,
        );
        let (scores, _) = model
            .transform(&matrix(&case["new"]), &matrix(&case["newS"]))
            .unwrap();
        near(
            &say("scores of new rows"),
            &scores.data,
            &matrix(&case["newScores"]).data,
            1e-6,
        );
    }
}

/// Rows x columns of standard normal numbers.
fn normal(stream: &mut RandomState, rows: usize, cols: usize) -> Mat {
    Mat::new(rows, cols, stream.normal(0.0, 1.0, rows * cols).unwrap()).unwrap()
}

#[test]
fn equal_errors_exact_rank_and_a_value_that_does_not_count() {
    let mut stream = RandomState::new(5);
    let clean = product(&normal(&mut stream, 12, 3), &normal(&mut stream, 9, 3));
    let noise = normal(&mut stream, 12, 9);
    let errors = Mat::new(
        12,
        9,
        noise
            .data
            .iter()
            .map(|v| 0.02 * 5f64.powf(v.clamp(-1.5, 1.5)))
            .collect(),
    )
    .unwrap();
    let noisy = Mat::new(
        12,
        9,
        clean
            .data
            .iter()
            .zip(&noise.data)
            .map(|(c, e)| c + 0.1 * e)
            .collect(),
    )
    .unwrap();

    // Equal errors: the leading singular vectors, whatever the error is.
    for count in 1..=4 {
        let options = MlpcaOptions {
            num_components: count,
            ..Default::default()
        };
        let same = Mat::new(12, 9, vec![0.3; 108]).unwrap();
        let model = fit_mlpca(&noisy, &same, &options).unwrap();
        let svd = svd_econ(&noisy);
        assert_close(
            "singular values",
            &model.singular_values,
            &svd.s[..count],
            0.0,
            1e-13,
        );
        let v = svd.v.select_columns(0, count);
        let projectors = [product(&model.loadings, &model.loadings), product(&v, &v)];
        assert_close(
            "loadings",
            &projectors[0].data,
            &projectors[1].data,
            1e-13,
            0.0,
        );
        let left: f64 = svd.s[count..].iter().map(|s| s * s).sum();
        assert_close("objective", &[model.objective], &[left / 0.09], 0.0, 1e-12);
    }

    // A matrix of rank three is found again whatever the errors are.
    let three = MlpcaOptions {
        num_components: 3,
        ..Default::default()
    };
    let model = fit_mlpca(&clean, &errors, &three).unwrap();
    // (What is left is rounding error, which can rise: that ends the search.)
    assert_eq!(model.input_rank, 3);
    assert!(model.objective < 1e-20, "{:e}", model.objective);
    assert_close(
        "rank three",
        &reconstruct(&model).data,
        &clean.data,
        1e-13,
        0.0,
    );

    // One value wrong by 100, with a standard deviation that says so.
    let (mut x, mut s) = (clean.clone(), errors.clone());
    x.row_mut(4)[2] += 100.0;
    s.row_mut(4)[2] = 1e9;
    let strict = MlpcaOptions {
        tolerance: 1e-14,
        ..three
    };
    let model = fit_mlpca(&x, &s, &strict).unwrap();
    let off = max_abs_diff(&reconstruct(&model).data, &clean.data);
    println!(
        "one value wrong by 100: {off:.1e} from the truth in {} iterations ({})",
        model.num_iterations, model.termination_reason
    );
    assert!(off < 1e-6, "{off:e}");
}
