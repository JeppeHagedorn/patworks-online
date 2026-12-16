//! The Rust port against PATworks' own reference fixtures, with the
//! tolerances of the PATworks MATLAB tests that use them.
//!
//! Fixture: tests/fixtures/patworks_reference.json, extracted from the
//! PATworks repository by tools/extract_patworks_fixtures.py.

mod common;

use common::{assert_close, flat, load, matrix, number};
use patworks_core::{snv, Pca, Pls};

#[test]
fn snv_matches_patworks_reference_test() {
    // PATworks ReferenceTest, case "snv" (oracle: chemotools).
    let fixture = load("patworks_reference.json");
    let case = &fixture["snv"];
    let tolerance = number(&case["absoluteTolerance"]);
    let mut worst = 0.0f64;
    for (input, expected) in [("Xtrain", "expectedTrain"), ("Xtest", "expectedTest")] {
        let actual = snv(&matrix(&case[input])).unwrap();
        worst = worst.max(assert_close(
            input,
            &actual.data,
            &flat(&case[expected]),
            tolerance,
            0.0,
        ));
    }
    println!("SNV: max |difference| {worst:.2e} (PATworks tolerance {tolerance:.0e})");
}

#[test]
fn pls_matches_patworks_models_reference_test() {
    // PATworks ModelsReferenceTest (oracle: IKPLS 6.1.2, scikit-learn).
    let fixture = load("patworks_reference.json");
    let abs_tol = number(&fixture["pls"]["absoluteTolerance"]);
    let rel_tol = number(&fixture["pls"]["relativeTolerance"]);
    for case in fixture["pls"]["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let count = case["numComponents"].as_u64().unwrap() as usize;
        let scale = case["scale"].as_bool().unwrap();
        let x = matrix(&case["Xtrain"]);
        let y = flat(&case["Ytrain"]);
        let x_test = matrix(&case["Xtest"]);
        let model = Pls::fit(&x, &y, count, scale).unwrap();
        assert_eq!(
            model.max_stable_components,
            case["maxStableComponents"].as_u64().unwrap() as usize,
            "{name}: MaxStableComponents"
        );

        // Component signs are aligned on the weights, as in the MATLAB test.
        let expected_weights = matrix(&case["xWeights"]);
        let signs: Vec<f64> = (0..count)
            .map(|a| {
                let sum: f64 = (0..x.cols)
                    .map(|j| model.x_weights.get(j, a) * expected_weights.get(j, a))
                    .sum();
                if sum < 0.0 {
                    -1.0
                } else {
                    1.0
                }
            })
            .collect();
        let signed = |m: &patworks_core::Mat| -> Vec<f64> {
            (0..m.rows)
                .flat_map(|i| (0..m.cols).map(move |a| (i, a)))
                .map(|(i, a)| m.get(i, a) * signs[a])
                .collect()
        };
        let mut worst = 0.0f64;
        let mut check = |what: &str, actual: &[f64], expected: &serde_json::Value| {
            let label = format!("{name}: {what}");
            worst = worst.max(assert_close(
                &label,
                actual,
                &flat(expected),
                abs_tol,
                rel_tol,
            ));
        };
        check("XWeights", &signed(&model.x_weights), &case["xWeights"]);
        check("XLoadings", &signed(&model.x_loadings), &case["xLoadings"]);
        check(
            "XRotations",
            &signed(&model.x_rotations),
            &case["xRotations"],
        );
        check("XScores", &signed(&model.x_scores), &case["trainXScores"]);
        check(
            "transform(Xtest)",
            &signed(&model.transform(&x_test).unwrap()),
            &case["testXScores"],
        );
        let y_loadings: Vec<f64> = model
            .y_loadings
            .iter()
            .zip(&signs)
            .map(|(q, s)| q * s)
            .collect();
        check("YLoadings", &y_loadings, &case["yLoadings"]);
        check("Coef", &model.coef, &case["coef"]);
        check("XMean", &model.x_mean, &case["xMean"]);
        check("YMean", &[model.y_mean], &case["yMean"]);
        check("XStd", &model.x_std, &case["xStd"]);
        check("YStd", &[model.y_std], &case["yStd"]);
        check(
            "ComponentCoefficients",
            &model.component_coefficients.data,
            &case["componentCoefficients"],
        );
        check(
            "ExplainedXVarianceRatio",
            &model.explained_x_variance_ratio,
            &case["explainedX"],
        );
        check(
            "ExplainedYVarianceRatio",
            &model.explained_y_variance_ratio,
            &case["explainedY"],
        );
        check(
            "predict(Xtest)",
            &model.predict(&x_test).unwrap(),
            &case["prediction"],
        );
        check(
            "predictAllComponents(Xtest)",
            &model.predict_all_components(&x_test).unwrap().data,
            &case["allPredictions"],
        );
        println!("PLS {name}: max |difference| {worst:.2e} (PATworks tolerance abs {abs_tol:.0e} / rel {rel_tol:.0e})");
    }
}

#[test]
fn pca_matches_patworks_ecosystem_companion_test() {
    // PATworks EcosystemCompanionTest.pcaMatchesActualSklearn, Solver="full".
    let fixture = load("patworks_reference.json");
    let case = &fixture["pca"];
    let x = matrix(&case["X"]);
    let x_test = matrix(&case["XTest"]);
    let model = Pca::fit(&x, Some(case["numComponents"].as_u64().unwrap() as usize)).unwrap();
    let scores = model.transform(&x_test).unwrap();
    let rebuilt = model.inverse_transform(&scores).unwrap();
    let mut worst = 0.0f64;
    worst = worst.max(assert_close(
        "Components",
        &model.components.data,
        &flat(&case["components"]),
        3e-12,
        0.0,
    ));
    worst = worst.max(assert_close(
        "ExplainedVariance",
        &model.explained_variance,
        &flat(&case["variance"]),
        2e-12,
        0.0,
    ));
    worst = worst.max(assert_close(
        "ExplainedVarianceRatio",
        &model.explained_variance_ratio,
        &flat(&case["ratio"]),
        2e-12,
        0.0,
    ));
    worst = worst.max(assert_close(
        "NoiseVariance",
        &[model.noise_variance],
        &[number(&case["noise"])],
        2e-12,
        0.0,
    ));
    worst = worst.max(assert_close(
        "transform(XTest)",
        &scores.data,
        &flat(&case["transformed"]),
        2e-11,
        0.0,
    ));
    worst = worst.max(assert_close(
        "inverseTransform",
        &rebuilt.data,
        &flat(&case["reconstructed"]),
        2e-11,
        0.0,
    ));
    println!("PCA: max |difference| {worst:.2e} (PATworks tolerances 2e-12 to 2e-11)");
}
