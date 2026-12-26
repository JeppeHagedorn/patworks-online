//! PARAFAC and Tucker against
//!
//! - what PATworks' own tests state (`multiway_patworks.json`,
//!   tools/extract_multiway_fixtures.py), with their tolerances;
//! - an independent calculation in NumPy and SciPy (`multiway_reference.json`,
//!   tools/make_multiway_reference.py): the least sum of squares and its
//!   components, found from random starts and with all profiles as unknowns at
//!   once; the sums of squares after every sweep; the core consistency, also
//!   where it depends on how the sizes of the components are shared. The limits
//!   are at the comparisons, with what was observed.

mod common;

use common::{assert_close, flat, load, matrix, max_abs_diff};
use patworks_core::parafac::{fit_parafac, ParafacOptions};
use patworks_core::tensor::TensorModel;
use patworks_core::tucker::{fit_tucker, TuckerOptions};
use patworks_core::{Mat, Result};
use serde_json::Value;

struct Array {
    data: Vec<f64>,
    shape: Vec<usize>,
}

fn array(value: &Value) -> Array {
    Array {
        data: flat(&value["data"]),
        shape: flat(&value["shape"]).iter().map(|v| *v as usize).collect(),
    }
}

fn fit(model: &str, x: &Array, options: &Value) -> Result<TensorModel> {
    let whole = |name: &str, default: usize| options[name].as_u64().map_or(default, |v| v as usize);
    let real = |name: &str, default: f64| options[name].as_f64().unwrap_or(default);
    let flag = |name: &str, default: bool| options[name].as_bool().unwrap_or(default);
    let is = |name: &str, value: &str| options[name].as_str() == Some(value);
    if model == "parafac" {
        let d = ParafacOptions::default();
        let options = ParafacOptions {
            num_components: whole("numComponents", d.num_components),
            sample_mode: whole("sampleMode", d.sample_mode),
            center: flag("center", d.center),
            random_start: is("initialization", "random"),
            seed: whole("seed", d.seed as usize) as u32,
            max_iterations: whole("maxIterations", d.max_iterations),
            tolerance: real("tolerance", d.tolerance),
            missing_x_em: is("missingX", "em"),
        };
        return fit_parafac(&x.data, &x.shape, &options);
    }
    let d = TuckerOptions::default();
    let ranks = options["ranks"].as_array().map_or(Vec::new(), |r| {
        r.iter().map(|v| v.as_u64().unwrap() as usize).collect()
    });
    let options = TuckerOptions {
        ranks,
        sample_mode: whole("sampleMode", d.sample_mode),
        center: flag("center", d.center),
        iterate: is("algorithm", "hooi"),
        max_iterations: whole("maxIterations", d.max_iterations),
        tolerance: real("tolerance", d.tolerance),
        missing_x_em: is("missingX", "em"),
    };
    fit_tucker(&x.data, &x.shape, &options)
}

/// `options` with a stopping rule that lets the fit settle completely.
fn to_the_end(options: &Value) -> Value {
    let mut options = options.clone();
    options["tolerance"] = 1e-15.into();
    options["maxIterations"] = 20000.into();
    options
}

fn total(x: &[f64]) -> f64 {
    x.iter().map(|v| v * v).sum()
}

/// `u' u` against the identity.
fn off_orthonormal(u: &Mat) -> f64 {
    let mut worst = 0.0f64;
    for a in 0..u.cols {
        for b in 0..u.cols {
            let sum: f64 = (0..u.rows).map(|i| u.get(i, a) * u.get(i, b)).sum();
            worst = worst.max((sum - f64::from(u8::from(a == b))).abs());
        }
    }
    worst
}

#[test]
fn what_patworks_tests_state() {
    let fixture = load("multiway_patworks.json");
    let of = |name: &Value| array(&fixture["arrays"][name.as_str().unwrap()]);
    for case in fixture["cases"].as_array().unwrap() {
        let kind = case["model"].as_str().unwrap();
        let name = format!("{kind}: {}", case["name"].as_str().unwrap());
        let (x, options, expect) = (of(&case["array"]), &case["options"], &case["expect"]);
        let fitted = fit(kind, &x, options);
        if let Some(id) = expect["error"].as_str() {
            assert_eq!(fitted.unwrap_err().id, id, "{name}");
            continue;
        }
        let model = fitted.unwrap();
        let tol = |key: &str| expect[key].as_f64();
        let (rebuilt, shape) = model.reconstruct();
        assert_eq!(shape, x.shape, "{name}");
        if let Some(limit) = tol("reconstructTol") {
            assert_close(
                &name,
                &rebuilt,
                &of(&expect["reconstructs"]).data,
                limit,
                0.0,
            );
        }
        if let Some(limit) = tol("objectiveBelow") {
            assert!(*model.objective_history.last().unwrap() < limit, "{name}");
        }
        if let Some(limit) = tol("objectiveIsReconstruction") {
            let apart: Vec<f64> = x.data.iter().zip(&rebuilt).map(|(a, b)| a - b).collect();
            let end = *model.objective_history.last().unwrap();
            assert_close(&name, &[end], &[total(&apart)], limit, 0.0);
        }
        if let Some(limit) = tol("matchesTol") {
            for (mode, truth) in expect["matches"].as_object().unwrap() {
                let (truth, own) = (
                    matrix(truth),
                    &model.factors[mode.parse::<usize>().unwrap() - 1],
                );
                for r in 0..own.cols {
                    let best = (0..truth.cols).map(|c| {
                        (0..own.rows)
                            .map(|i| own.get(i, r) * truth.get(i, c))
                            .sum::<f64>()
                            .abs()
                    });
                    assert_close(&name, &[best.fold(0.0, f64::max)], &[1.0], limit, 0.0);
                }
            }
        }
        if let Some(limit) = tol("unit") {
            for (mode, factor) in model.factors.iter().enumerate() {
                for r in 0..factor.cols {
                    let length = total(&factor.column(r)).sqrt();
                    assert!(
                        mode == model.sample_mode || (length - 1.0).abs() <= limit,
                        "{name}"
                    );
                }
            }
        }
        if let Some(limit) = tol("orthonormal") {
            for factor in &model.factors {
                assert!(off_orthonormal(factor) <= limit, "{name}");
            }
        }
        if let Some(limit) = tol("history") {
            assert!(
                model
                    .objective_history
                    .windows(2)
                    .all(|w| w[1] - w[0] <= limit),
                "{name}"
            );
        }
        if let Some(limit) = tol("meanTol") {
            // The case has the mean sample as an array in C order; two feature modes.
            let mean = flat(&expect["mean"]);
            let features: Vec<usize> = (0..3)
                .filter(|&m| m != model.sample_mode)
                .map(|m| x.shape[m])
                .collect();
            for (k, value) in model.average.iter().enumerate() {
                let place = (k % features[0]) * features[1] + k / features[0];
                assert!((value - mean[place]).abs() <= limit, "{name}");
            }
        }
        if let Some(limit) = tol("residualsTol") {
            let y = of(&expect["residualsOf"]);
            let result = model.diagnostics(&y.data, &y.shape).unwrap();
            // (the samples are the last mode in these cases)
            let n = *y.shape.last().unwrap();
            let mut q = vec![0.0; n];
            for (k, (a, b)) in y.data.iter().zip(&result.reconstruction).enumerate() {
                q[k % n] += (a - b) * (a - b);
            }
            assert_close(&name, &result.q_residuals, &q, limit, 0.0);
        }
        if let Some(limit) = tol("ownScores") {
            let scores = model.transform(&x.data, &x.shape).unwrap();
            assert_close(&name, &model.training_scores.data, &scores.data, limit, 0.0);
        }
        if let Some(limit) = tol("patterns") {
            // kron(B, A) * core', the samples last.
            let (core, ranks) = model.core.as_ref().unwrap();
            let (a, b) = (&model.factors[0], &model.factors[1]);
            for j in 0..b.rows {
                for i in 0..a.rows {
                    for s in 0..ranks[2] {
                        let mut sum = 0.0;
                        for p in 0..ranks[0] {
                            for q in 0..ranks[1] {
                                sum += a.get(i, p)
                                    * b.get(j, q)
                                    * core[(p * ranks[1] + q) * ranks[2] + s];
                            }
                        }
                        assert!(
                            (model.basis_rows.get(s, j * a.rows + i) - sum).abs() <= limit,
                            "{name}"
                        );
                    }
                }
            }
        }
        for query in expect["queries"].as_array().unwrap_or(&Vec::new()) {
            let y = of(&query["array"]);
            let scores = model.transform(&y.data, &y.shape).unwrap();
            assert_eq!(
                scores.rows as u64,
                query["samples"].as_u64().unwrap(),
                "{name}"
            );
            let (back, _) = model.inverse_transform(&scores).unwrap();
            let wanted = if query["gives"].is_null() {
                y
            } else {
                of(&query["gives"])
            };
            assert_close(
                &name,
                &back,
                &wanted.data,
                query["tol"].as_f64().unwrap(),
                0.0,
            );
        }
        if let Some(id) = expect["refusedQuery"]["error"].as_str() {
            let shape: Vec<usize> = flat(&expect["refusedQuery"]["shape"])
                .iter()
                .map(|v| *v as usize)
                .collect();
            let ones = vec![1.0; shape.iter().product()];
            assert_eq!(model.transform(&ones, &shape).unwrap_err().id, id, "{name}");
        }
        if let Some(id) = expect["refusedScores"]["error"].as_str() {
            let size = |key: &str| expect["refusedScores"][key].as_u64().unwrap() as usize;
            let mut scores = Mat::zeros(size("rows"), size("cols"));
            scores.data.fill(1.0);
            assert_eq!(
                model.inverse_transform(&scores).unwrap_err().id,
                id,
                "{name}"
            );
        }
        if let Some(value) = expect["relativeError"]["value"].as_f64() {
            let y = of(&expect["relativeError"]["array"]);
            for unit in flat(&expect["relativeError"]["units"]) {
                let data: Vec<f64> = y.data.iter().map(|v| v * unit).collect();
                let result = model.diagnostics(&data, &y.shape).unwrap();
                assert_close(
                    &name,
                    &[result.relative_error],
                    &[value],
                    0.0,
                    expect["relativeError"]["relTol"].as_f64().unwrap(),
                );
            }
        }
        if let Some(size) = expect["scores"].as_array() {
            assert_eq!(
                model.training_scores.rows as u64,
                size[0].as_u64().unwrap(),
                "{name}"
            );
            assert_eq!(
                model.training_scores.cols as u64,
                size[1].as_u64().unwrap(),
                "{name}"
            );
        }
        if let Some(converged) = expect["converged"].as_bool() {
            assert_eq!(model.converged, converged, "{name}");
            assert_eq!(
                model.termination_reason,
                expect["reason"].as_str().unwrap(),
                "{name}"
            );
        }
        if let Some(iterations) = expect["iterations"].as_u64() {
            assert_eq!(model.num_iterations as u64, iterations, "{name}");
        }
        assert_eq!(
            model.objective_history.len(),
            model.num_iterations + 1,
            "{name}"
        );
        if expect["sameWithEm"].as_bool() == Some(true) {
            let mut with_em = options.clone();
            with_em["missingX"] = "em".into();
            let other = fit(kind, &x, &with_em).unwrap();
            assert_eq!(other.factors, model.factors, "{name}");
            assert_eq!(other.objective_history, model.objective_history, "{name}");
            assert_eq!(other.core, model.core, "{name}");
        }
        if !expect["missing"].is_null() {
            let places: Vec<f64> = model.missing_indices.iter().map(|k| *k as f64).collect();
            assert_eq!(places, flat(&expect["missing"]), "{name}");
            let truth = flat(&expect["imputed"]);
            if let Some(limit) = tol("imputedTol") {
                assert_close(&name, &model.imputed_values, &truth, limit, 0.0);
            }
            if let Some(limit) = tol("imputedNorm") {
                let apart: Vec<f64> = model
                    .imputed_values
                    .iter()
                    .zip(&truth)
                    .map(|(a, b)| a - b)
                    .collect();
                assert!(
                    total(&apart).sqrt() < limit,
                    "{name}: {} {limit}",
                    total(&apart).sqrt()
                );
            }
        }
    }
}

/// The reference's array, with the samples in the second mode when `turned`.
fn reference_array(fixture: &Value, turned: bool) -> Array {
    let x = array(&fixture["array"]);
    if !turned {
        return x;
    }
    let (n, j, k) = (x.shape[0], x.shape[1], x.shape[2]);
    let mut data = Vec::with_capacity(x.data.len());
    for b in 0..j {
        for a in 0..n {
            data.extend_from_slice(&x.data[(a * j + b) * k..(a * j + b + 1) * k]);
        }
    }
    Array {
        data,
        shape: vec![j, n, k],
    }
}

fn close(what: &str, found: f64, wanted: f64, relative: f64) {
    let apart = (found - wanted).abs() / wanted.abs();
    println!("{what}: {apart:.1e}");
    assert!(apart <= relative, "{what}: {found} and {wanted}");
}

fn histories(what: &str, found: &[f64], wanted: &[f64], relative: f64) {
    assert_eq!(found.len(), wanted.len(), "{what}: sweeps");
    let apart = found
        .iter()
        .zip(wanted)
        .map(|(a, b)| (a - b).abs() / b)
        .fold(0.0, f64::max);
    println!("{what}: {} sums of squares, {apart:.1e}", found.len());
    assert!(apart <= relative, "{what}: {apart:e}");
}

fn factors(what: &str, model: &TensorModel, wanted: &Value, limit: f64) {
    for (mode, factor) in model.factors.iter().enumerate() {
        let apart = max_abs_diff(&factor.data, &flat(&wanted[mode]));
        println!("{what}: mode {} {apart:.1e}", mode + 1);
        assert!(apart <= limit, "{what}: mode {}: {apart:e}", mode + 1);
    }
}

#[test]
fn parafac_finds_the_optimum_of_an_independent_search() {
    let fixture = load("multiway_reference.json");
    for case in fixture["parafac"]["optima"].as_array().unwrap() {
        let x = reference_array(&fixture, case["turned"].as_bool() == Some(true));
        let options = to_the_end(&case["options"]);
        let what = format!("optimum {}", case["options"]);
        let model = fit("parafac", &x, &options).unwrap();
        close(
            &what,
            *model.objective_history.last().unwrap(),
            case["objective"].as_f64().unwrap(),
            1e-10,
        );
        factors(&what, &model, &case["factors"], 1e-5);
        close(
            &what,
            model.core_consistency.unwrap(),
            case["coreConsistency"].as_f64().unwrap(),
            1e-4,
        );
    }
}

/// On data that are not quite trilinear, with a weak component, the value
/// depends on how the sizes of the components are shared among the modes. It
/// must not depend on which mode is called the samples.
#[test]
fn core_consistency_is_the_same_whichever_mode_the_samples_are() {
    let fixture = load("multiway_reference.json");
    let case = &fixture["parafac"]["shared"];
    let x = array(&case["array"]);
    let wanted = case["coreConsistency"].as_f64().unwrap();
    for mode in 1..=3 {
        let mut options = to_the_end(&case["options"]);
        options["sampleMode"] = mode.into();
        let what = format!("shared sizes, samples in mode {mode}");
        let model = fit("parafac", &x, &options).unwrap();
        let end = *model.objective_history.last().unwrap();
        close(&what, end, case["objective"].as_f64().unwrap(), 1e-9);
        close(&what, model.core_consistency.unwrap(), wanted, 1e-4);
        // With all of the size in the scores it would be another number.
        let other = case["oneMode"][mode - 1].as_f64().unwrap();
        assert!((other - wanted).abs() > 5.0, "{what}: {other}");
    }
}

#[test]
fn parafac_goes_the_way_the_help_text_says() {
    let fixture = load("multiway_reference.json");
    for case in fixture["parafac"]["paths"].as_array().unwrap() {
        let x = reference_array(&fixture, case["turned"].as_bool() == Some(true));
        let what = format!("path {}", case["options"]);
        let model = fit("parafac", &x, &case["options"]).unwrap();
        // Singular vectors have no sign of their own, and the sum of squares of
        // the start depends on it. What follows does not: in the first mode
        // solved the signs cancel.
        let from = usize::from(case["options"]["initialization"] != "random");
        histories(
            &what,
            &model.objective_history[from..],
            &flat(&case["history"])[from..],
            1e-9,
        );
        assert_eq!(
            model.converged,
            case["converged"].as_bool().unwrap(),
            "{what}"
        );
        factors(&what, &model, &case["factors"], 1e-7);
        close(
            &what,
            model.core_consistency.unwrap(),
            case["coreConsistency"].as_f64().unwrap(),
            1e-7,
        );
    }
}

#[test]
fn parafac_with_gaps_is_the_least_squares_of_the_observed_cells() {
    let fixture = load("multiway_reference.json");
    let mut x = reference_array(&fixture, false);
    for k in flat(&fixture["gaps"]) {
        x.data[k as usize] = f64::NAN;
    }
    for case in fixture["parafac"]["gaps"].as_array().unwrap() {
        let what = format!("gaps {}", case["options"]);
        let mut options = to_the_end(&case["options"]);
        options["missingX"] = "em".into();
        let model = fit("parafac", &x, &options).unwrap();
        close(
            &what,
            *model.objective_history.last().unwrap(),
            case["objective"].as_f64().unwrap(),
            1e-9,
        );
        let apart = max_abs_diff(&model.imputed_values, &flat(&case["imputed"]));
        println!(
            "{what}: imputed {apart:.1e} after {} sweeps",
            model.num_iterations
        );
        assert!(apart <= 1e-4, "{what}: {apart:e}");
    }
}

fn projector(u: &Mat) -> Vec<f64> {
    let mut out = Vec::with_capacity(u.rows * u.rows);
    for a in 0..u.rows {
        for b in 0..u.rows {
            out.push(u.row(a).iter().zip(u.row(b)).map(|(x, y)| x * y).sum());
        }
    }
    out
}

#[test]
fn tucker_finds_the_subspaces_of_an_independent_search() {
    let fixture = load("multiway_reference.json");
    for case in fixture["tucker"]["complete"].as_array().unwrap() {
        let x = reference_array(&fixture, case["turned"].as_bool() == Some(true));
        for algorithm in ["hosvd", "hooi"] {
            let what = format!("{algorithm} {}", case["options"]);
            let wanted = &case[algorithm];
            let mut options = case["options"].clone();
            options["algorithm"] = algorithm.into();
            if algorithm == "hooi" {
                let model = fit("tucker", &x, &options).unwrap();
                histories(
                    &what,
                    &model.objective_history,
                    &flat(&wanted["history"]),
                    1e-10,
                );
                options = to_the_end(&options);
            }
            let model = fit("tucker", &x, &options).unwrap();
            close(
                &what,
                *model.objective_history.last().unwrap(),
                wanted["objective"].as_f64().unwrap(),
                1e-10,
            );
            for (mode, factor) in model.factors.iter().enumerate() {
                let apart = max_abs_diff(&projector(factor), &flat(&wanted["projectors"][mode]));
                println!("{what}: mode {} {apart:.1e}", mode + 1);
                assert!(apart <= 1e-6, "{what}: mode {}: {apart:e}", mode + 1);
            }
            let q = model.diagnostics(&x.data, &x.shape).unwrap().q_residuals;
            let apart = max_abs_diff(&q, &flat(&wanted["qResiduals"]));
            println!("{what}: Q {apart:.1e}");
            assert!(apart <= 1e-8, "{what}: Q {apart:e}");
        }
    }
}

#[test]
fn tucker_with_gaps_goes_the_way_of_the_help_text_and_reaches_the_least_squares() {
    let fixture = load("multiway_reference.json");
    let mut x = reference_array(&fixture, false);
    for k in flat(&fixture["gaps"]) {
        x.data[k as usize] = f64::NAN;
    }
    for case in fixture["tucker"]["gaps"].as_array().unwrap() {
        let what = format!("gaps {}", case["options"]);
        let mut options = case["options"].clone();
        options["missingX"] = "em".into();
        let model = fit("tucker", &x, &options).unwrap();
        histories(
            &what,
            &model.objective_history,
            &flat(&case["history"]),
            1e-10,
        );
        let apart = max_abs_diff(&model.imputed_values, &flat(&case["imputed"]));
        assert!(apart <= 1e-9, "{what}: {apart:e}");
    }
    let case = &fixture["tucker"]["least"];
    let mut options = to_the_end(&case["options"]);
    options["missingX"] = "em".into();
    let model = fit("tucker", &x, &options).unwrap();
    close(
        "least squares of the observed cells",
        *model.objective_history.last().unwrap(),
        case["objective"].as_f64().unwrap(),
        1e-9,
    );
    let apart = max_abs_diff(&model.imputed_values, &flat(&case["imputed"]));
    println!("imputed {apart:.1e} after {} rounds", model.num_iterations);
    assert!(apart <= 1e-4, "{apart:e}");
}
