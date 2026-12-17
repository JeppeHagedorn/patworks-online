//! The ported preprocessing steps against SciPy, NumPy and scikit-learn
//! called directly (tools/make_preprocessing_reference.py), on real beer
//! spectra at realistic window sizes. Independent of PATworks' own fixtures,
//! whose oracle is chemotools.

use patworks_core::json::Value;
use patworks_core::preprocess::Step;
use patworks_core::Mat;

fn matrix(v: &Value) -> Mat {
    let (rows, cols, data) = v.as_rows().expect("numeric rows");
    Mat::new(rows, cols, data).unwrap()
}

#[test]
fn preprocessing_matches_scipy_numpy_and_scikit_learn() {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/preprocessing_reference.json"
    ))
    .unwrap();
    let fixture = Value::parse(&text).unwrap();
    let train = matrix(fixture.get_ci("Xtrain").unwrap());
    let test = matrix(fixture.get_ci("Xtest").unwrap());
    let tolerance = fixture
        .get_ci("relativeTolerance")
        .unwrap()
        .as_f64()
        .unwrap();
    let mut failures = Vec::new();
    let mut worst: f64 = 0.0;
    let cases = fixture.get_ci("cases").unwrap().as_array().unwrap();
    for case in cases {
        let name = case.get_ci("name").unwrap().as_str().unwrap();
        let fitted =
            Step::from_json(case.get_ci("step").unwrap()).and_then(|s| s.fit(&train, None));
        let fitted = match fitted {
            Ok(f) => f,
            Err(e) => {
                failures.push(format!("{name}: {e}"));
                continue;
            }
        };
        let mut checks = vec![(
            fitted.transform(&test).unwrap(),
            matrix(case.get_ci("expectedTest").unwrap()),
        )];
        if let Some(expected) = case.get_ci("expectedTrain").filter(|v| **v != Value::Null) {
            checks.push((fitted.transform(&train).unwrap(), matrix(expected)));
        }
        for (actual, expected) in checks {
            // Relative to the output's scale (derivatives cross zero).
            let scale = expected
                .data
                .iter()
                .fold(0.0f64, |m, v| m.max(v.abs()))
                .max(f64::MIN_POSITIVE);
            let error = actual
                .data
                .iter()
                .zip(&expected.data)
                .map(|(a, e)| (a - e).abs())
                .fold(0.0, f64::max)
                / scale;
            worst = worst.max(error);
            if (actual.rows, actual.cols) != (expected.rows, expected.cols) || !(error <= tolerance)
            {
                failures.push(format!("{name}: relative error {error:.2e}"));
            }
        }
    }
    println!(
        "independent preprocessing references: {} cases, worst relative error {worst:.1e}",
        cases.len()
    );
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
