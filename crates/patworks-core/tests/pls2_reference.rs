//! `Pls2` against PATworks' own multi-response PLS reference cases, with the
//! checks and tolerances of PATworks' tests/ModelsReferenceTest.m.
//!
//! Fixture: tests/fixtures/pls2_patworks_reference.json, every regression
//! case of PATworks' tests/fixtures/models_reference.json (oracle: IKPLS
//! 6.1.2 and scikit-learn), extracted by tools/extract_pls2_fixtures.py.
//! The five PLS-DA cases are skipped here (tests/plsda_patworks.rs runs
//! them); the count is asserted below.
//!
//! Case "single_precision" fits in MATLAB with DType="single" and is
//! compared there with AbsTol = RelTol = 3e-5. `Pls2` has no single
//! precision: it fits in f64 and is held to that case's tolerances against
//! the float32 reference (MATLAB's `verifyClass(..., 'single')` has no
//! counterpart). The f64 fit is about 1e-6 from it, the size of float32
//! rounding through the fit, so the case passes on its own tolerance, not
//! by loosening any other case.

mod common;

use common::{assert_close, flat, load, matrix};
use patworks_core::pls2::Algorithm;
use patworks_core::{Mat, Pls2, Pls2Options};
use serde_json::Value;

/// Column `a` of a row-major matrix multiplied by `signs[a]`, flattened.
fn signed(m: &Mat, signs: &[f64]) -> Vec<f64> {
    (0..m.rows)
        .flat_map(|i| (0..m.cols).map(move |a| (i, a)))
        .map(|(i, a)| m.get(i, a) * signs[a])
        .collect()
}

#[test]
fn pls2_matches_every_patworks_models_reference_regression_case() {
    let fixture = load("pls2_patworks_reference.json");
    let cases = fixture["cases"].as_array().unwrap();
    let skipped: Vec<&str> = fixture["skipped"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect();
    // ModelsReferenceTest.m checks the oracle's provenance for every case.
    assert_eq!(
        fixture["generator"]["sourceCommit"].as_str(),
        Some("d6e26c5bd5e652722e74d242021f8b327de34599"),
        "generator.sourceCommit"
    );
    assert_eq!(
        fixture["generator"]["ikplsVersion"].as_str(),
        Some("6.1.2"),
        "generator.ikplsVersion"
    );
    // 22 cases: 17 regression cases run here, 5 PLS-DA cases skipped.
    assert_eq!(fixture["totalCases"].as_u64(), Some(22));
    assert_eq!(cases.len(), 17);
    assert_eq!(
        skipped,
        [
            "multiclass_strings_alg1",
            "multiclass_strings_alg2",
            "binary_numeric",
            "multiclass_centered",
            "one_class"
        ]
    );

    // field -> (worst absolute difference, case), double cases and the
    // single-precision case apart.
    type Worst = std::collections::BTreeMap<&'static str, (f64, String)>;
    let mut worst_double = Worst::new();
    let mut worst_single = Worst::new();
    for case in cases {
        let name = case["name"].as_str().unwrap().to_string();
        let count = case["numComponents"].as_u64().unwrap() as usize;
        let single = case["dtype"].as_str() == Some("single");
        let (abs_tol, rel_tol) = if single { (3e-5, 3e-5) } else { (2e-10, 2e-9) };
        let algorithm = match case["algorithm"].as_u64().unwrap() {
            1 => Algorithm::Ikpls1,
            2 => Algorithm::Ikpls2,
            other => panic!("{name}: algorithm {other}"),
        };
        let options = Pls2Options {
            num_components: count,
            scale: case["scale"].as_bool().unwrap(),
            algorithm,
        };
        let x = matrix(&case["Xtrain"]);
        let y = matrix(&case["Ytrain"]);
        let x_test = matrix(&case["Xtest"]);
        let y_test = matrix(&case["Ytest"]);
        let model = Pls2::fit(&x, &y, &options).unwrap();

        assert_eq!(model.num_features(), x.cols, "{name}: NumFeaturesIn");
        assert_eq!(model.num_components, count, "{name}: NumFeaturesOut");
        assert_eq!(model.num_responses(), model.y_loadings.rows, "{name}");
        assert_eq!(model.num_responses(), y.cols, "{name}: NumResponses");
        assert_eq!(
            model.max_stable_components,
            case["maxStableComponents"].as_u64().unwrap() as usize,
            "{name}: MaxStableComponents"
        );
        let names: Vec<String> = case["featureNames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert_eq!(model.feature_names_out(), names, "{name}: feature names");

        // Signs aligned on the weights, as in the MATLAB test (0 -> +1).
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

        let worst = if single {
            &mut worst_single
        } else {
            &mut worst_double
        };
        let mut check = |field: &'static str, actual: &[f64], expected: &Value| {
            let expected = flat(expected);
            let label = format!("{name}: {field}");
            let diff = assert_close(&label, actual, &expected, abs_tol, rel_tol);
            let entry = worst.entry(field).or_insert((0.0, String::new()));
            if diff > entry.0 || entry.1.is_empty() {
                *entry = (diff.max(entry.0), name.clone());
            }
        };
        check(
            "XWeights",
            &signed(&model.x_weights, &signs),
            &case["xWeights"],
        );
        check(
            "XLoadings",
            &signed(&model.x_loadings, &signs),
            &case["xLoadings"],
        );
        check(
            "XRotations",
            &signed(&model.x_rotations, &signs),
            &case["xRotations"],
        );
        check(
            "YWeights",
            &signed(model.y_weights(), &signs),
            &case["yWeights"],
        );
        check(
            "YLoadings",
            &signed(&model.y_loadings, &signs),
            &case["yLoadings"],
        );
        check(
            "YRotations",
            &signed(&model.y_rotations(), &signs),
            &case["yRotations"],
        );
        check(
            "XScores",
            &signed(&model.x_scores, &signs),
            &case["trainXScores"],
        );
        let t_test = model.transform(&x_test).unwrap();
        check(
            "transform(Xtest)",
            &signed(&t_test, &signs),
            &case["testXScores"],
        );
        check("Coef", &model.coef.data, &case["coef"]);
        // scikit-learn's intercept_ is the response mean.
        check("YMean vs intercept_", &model.y_mean, &case["intercept"]);
        check("XMean", &model.x_mean, &case["xMean"]);
        check("YMean", &model.y_mean, &case["yMean"]);
        check("XStd", &model.x_std, &case["xStd"]);
        check("YStd", &model.y_std, &case["yStd"]);
        let path: Vec<f64> = model
            .component_coefficients
            .iter()
            .flat_map(|b| b.data.iter().copied())
            .collect();
        check(
            "ComponentCoefficients",
            &path,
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
            &model.predict(&x_test).unwrap().data,
            &case["prediction"],
        );
        let all: Vec<f64> = model
            .predict_all_components(&x_test)
            .unwrap()
            .iter()
            .flat_map(|m| m.data.iter().copied())
            .collect();
        check("predictAllComponents(Xtest)", &all, &case["allPredictions"]);
        check(
            "score(Xtrain, Ytrain)",
            &[model.score(&x, &y, None).unwrap()],
            &case["score"],
        );
        let weights = flat(&case["scoreWeights"]);
        check(
            "score(..., SampleWeights)",
            &[model.score(&x, &y, Some(&weights)).unwrap()],
            &case["weightedScore"],
        );
        // [T, U] = transform(Xtest, Ytest); inverseTransform(T, U).
        let u_test = model.transform_y(&y_test).unwrap();
        check(
            "transform(Xtest, Ytest) U",
            &signed(&u_test, &signs),
            &case["testYScores"],
        );
        check(
            "inverseTransform Y",
            &model.inverse_transform_y(&u_test).unwrap().data,
            &case["reconstructedY"],
        );
        check(
            "inverseTransform X",
            &model.inverse_transform(&t_test).unwrap().data,
            &case["reconstructedX"],
        );

        // Intercept = YMean - XMean*Coef', AbsTol max(tol, 1e-5 max|YMean|).
        let y_scale = model.y_mean.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let expected_intercept: Vec<f64> = (0..y.cols)
            .map(|k| {
                model.y_mean[k]
                    - (0..x.cols)
                        .map(|j| model.x_mean[j] * model.coef.get(k, j))
                        .sum::<f64>()
            })
            .collect();
        assert_close(
            &format!("{name}: Intercept"),
            &model.intercept,
            &expected_intercept,
            abs_tol.max(1e-5 * y_scale),
            rel_tol,
        );
        // fitTransform: the training scores and U of the training responses.
        let refit = Pls2::fit(&x, &y, &options).unwrap();
        assert_close(
            &format!("{name}: fitTransform T"),
            &refit.transform(&x).unwrap().data,
            &refit.x_scores.data,
            abs_tol,
            rel_tol,
        );
        let u_fit = refit.transform_y(&y).unwrap();
        assert_eq!((u_fit.rows, u_fit.cols), (x.rows, count), "{name}: U size");
        println!(
            "{name}: q = {}, A = {count}, algorithm {}, scale {}, stable {}{}",
            y.cols,
            algorithm.number(),
            options.scale,
            model.max_stable_components,
            if single {
                " (float32 reference, tolerances 3e-5)"
            } else {
                ""
            }
        );
    }
    println!("Worst |difference| per field, 16 double cases (AbsTol 2e-10 / RelTol 2e-9):");
    for (field, (diff, case)) in &worst_double {
        println!("  {field:30} {diff:.2e}  ({case})");
    }
    println!("single_precision, f64 fit vs float32 reference (AbsTol = RelTol = 3e-5):");
    for (field, (diff, _)) in &worst_single {
        println!("  {field:30} {diff:.2e}");
    }
}
