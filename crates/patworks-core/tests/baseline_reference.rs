//! The baseline and Raman preprocessing steps (porting batch 5) against an
//! independent NumPy/SciPy reimplementation written from the papers
//! (tools/make_baseline_reference.py), on beer NIR and synthetic Raman
//! spectra, and a cross-validation with EMSC refitted in every fold.
//!
//! Errors are relative to the largest |value| of each expected output.
//! Tolerances, by what limits the agreement:
//! - 1e-15 to 1e-12: no linear system (Hampel, peak and band normalisers,
//!   RNV, rubber band): only summation order differs.
//! - 1e-10: one Whittaker solve. The reference factors the same system
//!   with SciPy's sparse LU, the port with a banded L D L' (Cholesky
//!   without square roots); both are
//!   backward stable, and the solutions differ by up to cond(A) * eps,
//!   with cond(A) about 16 lambda for unit weights (1.6e7 at lambda 1e6).
//!   Smooth right-hand sides do much better than that bound.
//! - 1e-9: EMSC (an SVD pseudo-inverse here, LAPACK's lstsq there) and the
//!   GCV / CV choices, whose criteria the reference computes from a dense
//!   inverse.
//! - 1e-8, and 1e-6 from lambda 1e6 up: the reweighted baselines. Each
//!   iteration's weights depend on the signs (AsLS) or values (ArPLS,
//!   AirPLS) of the previous residuals, so rounding differences of the
//!   solves carry through the iterations; lambda up to 1e7 and AsLS weights
//!   down to 0.001 give cond(A) up to about 1e11. At lambda 1e7 SciPy's
//!   sparse LU and LAPACK's banded Cholesky alone differ by 5e-8 (same
//!   iteration counts). A different stopping decision would show as an
//!   error of order one.

use patworks_core::json::Value;
use patworks_core::pipeline::{cross_validate_pipeline_pls, Preprocessing};
use patworks_core::preprocess::Step;
use patworks_core::Mat;

fn matrix(v: &Value) -> Mat {
    let (rows, cols, data) = v.as_rows().expect("numeric rows");
    Mat::new(rows, cols, data).unwrap()
}

fn fixture() -> Value {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/baseline_reference.json"
    ))
    .unwrap();
    Value::parse(&text).unwrap()
}

fn relative_error(actual: &Mat, expected: &Mat) -> f64 {
    if (actual.rows, actual.cols) != (expected.rows, expected.cols) {
        return f64::INFINITY;
    }
    let scale = expected
        .data
        .iter()
        .fold(0.0f64, |m, v| m.max(v.abs()))
        .max(f64::MIN_POSITIVE);
    actual
        .data
        .iter()
        .zip(&expected.data)
        .map(|(a, e)| (a - e).abs())
        .fold(0.0, f64::max)
        / scale
}

#[test]
fn batch5_steps_match_the_independent_numpy_scipy_reference() {
    let fixture = fixture();
    let datasets = fixture.get_ci("datasets").unwrap();
    let mut failures = Vec::new();
    let mut worst: Vec<(String, f64)> = Vec::new();
    let cases = fixture.get_ci("cases").unwrap().as_array().unwrap();
    for case in cases {
        let name = case.get_ci("name").unwrap().as_str().unwrap();
        let group = case.get_ci("group").unwrap().as_str().unwrap().to_string();
        let data = datasets
            .get_ci(case.get_ci("data").unwrap().as_str().unwrap())
            .unwrap();
        let (train, test) = (
            matrix(data.get_ci("Xtrain").unwrap()),
            matrix(data.get_ci("Xtest").unwrap()),
        );
        let axis = data.get_ci("axis").unwrap().as_f64_vec().unwrap();
        let with_axis = case.get_ci("withAxis").unwrap().as_bool().unwrap();
        let tolerance = case.get_ci("tolerance").unwrap().as_f64().unwrap();
        let fitted = Step::from_json(case.get_ci("step").unwrap())
            .and_then(|s| s.fit(&train, with_axis.then_some(axis.as_slice())));
        let fitted = match fitted {
            Ok(f) => f,
            Err(e) => {
                failures.push(format!("{name}: {e}"));
                continue;
            }
        };
        let mut checks = vec![(test.clone(), case.get_ci("expectedTest").unwrap())];
        if let Some(expected) = case.get_ci("expectedTrain").filter(|v| **v != Value::Null) {
            checks.push((train.clone(), expected));
        }
        for (input, expected) in checks {
            let error = match fitted.transform(&input) {
                Ok(actual) => relative_error(&actual, &matrix(expected)),
                Err(e) => {
                    failures.push(format!("{name}: {e}"));
                    continue;
                }
            };
            match worst.iter_mut().find(|(g, _)| *g == group) {
                Some((_, w)) => *w = w.max(error),
                None => worst.push((group.clone(), error)),
            }
            if error.is_nan() || error > tolerance {
                failures.push(format!(
                    "{name}: relative error {error:.2e} > {tolerance:.0e}"
                ));
            }
        }
    }
    println!("independent batch-5 references: {} cases", cases.len());
    for (group, error) in &worst {
        println!("  {group:<20} worst relative error {error:.1e}");
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn emsc_cross_validation_refits_inside_every_fold() {
    let fixture = fixture();
    let cv = fixture.get_ci("crossValidation").unwrap();
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../web/data/beer.json"
    ))
    .unwrap();
    let beer = Value::parse(&text).unwrap();
    let calibration = beer.get_ci("calibration").unwrap();
    let x = matrix(calibration.get_ci("X").unwrap());
    let y = calibration.get_ci("y").unwrap().as_f64_vec().unwrap();
    let steps = Preprocessing::from_json(cv.get_ci("steps").unwrap()).unwrap();
    assert_eq!(
        steps.rowwise_prefix(),
        1,
        "Whittaker row-wise, EMSC per fold"
    );
    let folds: Vec<usize> = cv
        .get_ci("foldIds")
        .unwrap()
        .as_f64_vec()
        .unwrap()
        .iter()
        .map(|v| *v as usize)
        .collect();
    let max_components = cv.get_ci("maxComponents").unwrap().as_f64().unwrap() as usize;
    let result =
        cross_validate_pipeline_pls(&x, &y, None, &steps, &folds, max_components, false).unwrap();
    let expected = matrix(cv.get_ci("outOfFoldPredictions").unwrap());
    let leaky = matrix(cv.get_ci("leakyOutOfFoldPredictions").unwrap());
    let error = result
        .out_of_fold_predictions
        .data
        .iter()
        .zip(&expected.data)
        .map(|(a, e)| (a - e).abs())
        .fold(0.0, f64::max);
    let leak = leaky
        .data
        .iter()
        .zip(&expected.data)
        .map(|(a, e)| (a - e).abs())
        .fold(0.0, f64::max);
    let rmsecv = cv.get_ci("rmsecv").unwrap().as_f64_vec().unwrap();
    let rmse_error = result
        .rmsecv
        .iter()
        .zip(&rmsecv)
        .map(|(a, e)| (a - e).abs())
        .fold(0.0, f64::max);
    println!(
        "Whittaker + EMSC + PLS, 5-fold CV: max |prediction difference| {error:.1e} % Plato, \
         RMSECV {rmse_error:.1e}; EMSC fitted on all rows first would differ by {leak:.1e}"
    );
    // Predictions of about 10 % Plato; PLS on corrected spectra amplifies
    // the EMSC differences (1e-12 relative) by the regression vector.
    assert!(error < 1e-8, "{error}");
    assert!(rmse_error < 1e-9, "{rmse_error}");
    assert!(leak > 1e-6, "the per-fold refit must matter: {leak}");
}
