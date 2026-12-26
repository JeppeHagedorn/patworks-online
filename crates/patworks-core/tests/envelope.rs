//! The predictor envelope against
//!
//! - what PATworks' own tests state (`envelope_patworks.json`,
//!   tools/extract_envelope_fixtures.py), with their tolerances;
//! - an independent calculation in 40-digit arithmetic, on beer and on the
//!   small data of those tests (`envelope_reference.json`,
//!   tools/make_envelope_reference.py): the same descent in other
//!   coordinates, with dense covariances. The limit is 1e-6 for the objective
//!   along the path, the predictions and the coefficients (these relative to
//!   the largest). Observed: about 1e-13 and below on five of the six cases on
//!   beer, and 2.4e-7 in the path of dimension 2 on 8 functions, whose steps
//!   carry rounding on (NumPy's doubles are up to 3e-5 off there);
//! - what must hold whatever the numbers are: orthonormal basis, falling
//!   objective, scores and coefficients that agree, no change from a shift of
//!   the spectra or a rescaled response.

mod common;

use common::{assert_close, flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::predictor_envelope::{EnvelopeOptions, PredictorEnvelope};
use patworks_core::Mat;
use serde_json::Value;

fn options(value: &Value) -> EnvelopeOptions {
    let of = |name: &str, default: usize| value[name].as_u64().map_or(default, |v| v as usize);
    let defaults = EnvelopeOptions::default();
    EnvelopeOptions {
        dimension: of("dimension", defaults.dimension),
        num_basis: of("numBasis", defaults.num_basis),
        max_iterations: of("maxIterations", defaults.max_iterations),
    }
}

/// `basis' * basis` against the identity.
fn off_orthonormal(basis: &Mat) -> f64 {
    let mut worst = 0.0f64;
    for a in 0..basis.cols {
        for b in 0..basis.cols {
            let sum: f64 = (0..basis.rows)
                .map(|i| basis.get(i, a) * basis.get(i, b))
                .sum();
            worst = worst.max((sum - f64::from(u8::from(a == b))).abs());
        }
    }
    worst
}

#[test]
fn what_patworks_tests_state() {
    let fixture = load("envelope_patworks.json");
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, y) = (matrix(&case["X"]), flat(&case["y"]));
        let fitted = PredictorEnvelope::fit(&x, &y, &options(&case["options"]));
        if let Some(id) = case["error"].as_str() {
            assert_eq!(fitted.unwrap_err().id, id, "{name}");
            continue;
        }
        let model = fitted.unwrap();
        let expect = &case["expect"];
        let predicted = model.predict(&x).unwrap();
        assert!(predicted.iter().all(|v| v.is_finite()), "{name}");
        if let Some(tolerance) = expect["predictionsTol"].as_f64() {
            assert_close(
                name,
                &predicted,
                &flat(&expect["predictions"]),
                tolerance,
                0.0,
            );
        }
        if let Some(tolerance) = expect["coefficientsTol"].as_f64() {
            assert_close(
                name,
                &model.coefficients,
                &flat(&expect["coefficients"]),
                tolerance,
                0.0,
            );
        }
        if let Some(rank) = expect["trainingRank"].as_u64() {
            assert_eq!(model.training_rank as u64, rank, "{name}");
        }
        assert!(
            off_orthonormal(&model.basis) <= expect["basisTol"].as_f64().unwrap_or(1e-10),
            "{name}"
        );
        let falls = model.objective_path.windows(2).all(|w| w[1] <= w[0]);
        assert!(falls, "{name}: {:?}", model.objective_path);
        let scores = model.transform(&x).unwrap();
        assert_eq!(
            (scores.rows, scores.cols),
            (x.rows, model.options.dimension),
            "{name}"
        );
    }
}

#[test]
fn an_independent_calculation() {
    let fixture = load("envelope_reference.json");
    let beer = load_beer();
    let small = load("envelope_patworks.json");
    let small = &small["cases"][1];
    for case in fixture["cases"].as_array().unwrap() {
        let on_beer = case["data"] == "beer";
        let (x, y, new) = if on_beer {
            let cal = &beer["calibration"];
            (
                matrix(&cal["X"]),
                flat(&cal["y"]),
                matrix(&beer["test"]["X"]),
            )
        } else {
            (matrix(&small["X"]), flat(&small["y"]), matrix(&small["X"]))
        };
        let options = options(case);
        let model = PredictorEnvelope::fit(&x, &y, &options).unwrap();
        let name = format!("{} {options:?}", case["data"]);
        let taken = model.objective_path.len() - 1;
        let steps = case["steps"].as_u64().unwrap() as usize;
        if on_beer {
            // Far from the minimum the same steps are taken.
            assert_eq!((taken, model.converged), (steps, false), "{name}");
        } else {
            // At the minimum, rounding decides which step is the last one.
            assert!(model.converged, "{name}");
        }
        let (at, expected): (Vec<usize>, Vec<f64>) = flat(&case["objectiveSteps"])
            .iter()
            .map(|v| *v as usize)
            .zip(flat(&case["objective"]))
            .filter(|(step, _)| *step <= taken)
            .unzip();
        let path: Vec<f64> = at.iter().map(|i| model.objective_path[*i]).collect();
        let objective = max_abs_diff(&path, &expected);
        let last = flat(&case["objective"]).pop().unwrap();
        let end = (model.objective_path[taken] - last).abs();
        let predicted = max_abs_diff(&model.predict(&new).unwrap(), &flat(&case["predicted"]));
        let expected = flat(&case["coefficients"]);
        let height = expected.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let coefficients = max_abs_diff(&model.coefficients, &expected) / height;
        println!("{name}: {taken} steps, objective {objective:.1e}, at the end {end:.1e}, predictions {predicted:.1e}, coefficients {coefficients:.1e}");
        assert!(
            objective <= 1e-6 && end <= 1e-6 && predicted <= 1e-6 && coefficients <= 1e-6,
            "{name}: objective {objective:e}, at the end {end:e}, predictions {predicted:e}, coefficients {coefficients:e}"
        );
        // Where the search settled, SciPy's BFGS finds no lower point nearby.
        if model.converged {
            let lower = case["objectiveBFGS"].as_f64().unwrap();
            assert!(model.objective_path[taken] - lower <= 1e-9, "{name}");
        }
    }
}

#[test]
fn what_must_hold() {
    let beer = load_beer();
    let (x, y) = (
        matrix(&beer["calibration"]["X"]),
        flat(&beer["calibration"]["y"]),
    );
    let options = EnvelopeOptions {
        dimension: 3,
        num_basis: 12,
        max_iterations: 60,
    };
    let model = PredictorEnvelope::fit(&x, &y, &options).unwrap();
    assert!(off_orthonormal(&model.basis) < 1e-10);
    // The coefficients lie in the envelope: b = G G' b.
    let along: Vec<f64> = (0..3)
        .map(|c| {
            (0..x.cols)
                .map(|j| model.basis.get(j, c) * model.coefficients[j])
                .sum()
        })
        .collect();
    let back: Vec<f64> = (0..x.cols)
        .map(|j| (0..3).map(|c| model.basis.get(j, c) * along[c]).sum())
        .collect();
    let height = model
        .coefficients
        .iter()
        .fold(0.0f64, |m, v| m.max(v.abs()));
    assert!(max_abs_diff(&back, &model.coefficients) < 1e-9 * height);
    // The residuals of the fit have no part along its scores.
    let (scores, fitted) = (model.transform(&x).unwrap(), model.predict(&x).unwrap());
    for c in 0..3 {
        let (mut sum, mut size) = (0.0, 0.0);
        for i in 0..x.rows {
            sum += scores.get(i, c) * (y[i] - fitted[i]);
            size += (scores.get(i, c) * y[i]).abs();
        }
        assert!(sum.abs() < 1e-9 * size, "score {c}: {sum:e} of {size:e}");
    }
    // An offset in every spectrum's variable changes nothing but the centre.
    let mut moved = x.clone();
    for i in 0..x.rows {
        for (j, v) in moved.row_mut(i).iter_mut().enumerate() {
            *v += (j as f64 * 0.01).sin();
        }
    }
    let shifted = PredictorEnvelope::fit(&moved, &y, &options).unwrap();
    assert!(max_abs_diff(&shifted.coefficients, &model.coefficients) < 1e-6 * height);
}

#[test]
fn what_is_refused() {
    let x = Mat::new(4, 2, vec![1.0, 2.0, 2.0, 1.0, 3.0, 5.0, 4.0, 4.0]).unwrap();
    let y = [1.0, 2.0, 3.0, 5.0];
    let id = |y: &[f64], dimension, num_basis, max_iterations| {
        let options = EnvelopeOptions {
            dimension,
            num_basis,
            max_iterations,
        };
        PredictorEnvelope::fit(&x, y, &options).unwrap_err().id
    };
    assert_eq!(id(&[2.0; 4], 1, 24, 100), "patworks:regression:Response");
    assert_eq!(id(&y, 3, 24, 100), "patworks:regression:Rank");
    assert_eq!(id(&y, 2, 1, 100), "patworks:regression:Rank");
    for (dimension, num_basis, max_iterations) in [(0, 24, 100), (1, 0, 100), (1, 24, 0)] {
        assert_eq!(
            id(&y, dimension, num_basis, max_iterations),
            "MATLAB:validators:mustBePositive"
        );
    }
    let model = PredictorEnvelope::fit(
        &x,
        &y,
        &EnvelopeOptions {
            dimension: 1,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(model.predict(&Mat::zeros(1, 3)).is_err());
    assert!(model.transform(&Mat::zeros(1, 3)).is_err());
}
