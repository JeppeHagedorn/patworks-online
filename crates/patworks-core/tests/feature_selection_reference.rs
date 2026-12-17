//! VIP, selectivity ratio and PCR against PATworks' own reference fixtures,
//! with the tolerances of the PATworks MATLAB tests that use them.
//!
//! Fixture: tests/fixtures/patworks_selection.json, extracted from the
//! PATworks repository by tools/extract_selection_fixtures.py.

mod common;

use common::{assert_close, flat, load, matrix, number};
use patworks_core::{Mat, Pcr, Pls, RegressionOptions, SrSelector, VipSelector};

/// Single-response regression cases the port runs, and the cases of
/// model_selection_reference.json it cannot (PLS2, PLS-DA, pipelines).
const SELECTION_CASES: usize = 10;
const SELECTION_SKIPPED: usize = 16;

#[test]
fn selectors_match_patworks_model_selection_reference_test() {
    // PATworks ModelSelectionReferenceTest (oracle: chemotools d6e26c5,
    // IKPLS 6.1.2). As in the MATLAB test, SRSelector uses Center=false:
    // the upstream reference computes the ratio on X as given.
    let fixture = load("patworks_selection.json");
    let block = &fixture["modelSelection"];
    let cases = block["cases"].as_array().unwrap();
    let skipped = block["skipped"].as_array().unwrap();
    assert_eq!(cases.len(), SELECTION_CASES, "runnable cases");
    assert_eq!(skipped.len(), SELECTION_SKIPPED, "skipped cases");
    assert_eq!(
        block["totalCases"].as_u64().unwrap() as usize,
        SELECTION_CASES + SELECTION_SKIPPED
    );
    for item in skipped {
        let name = item["name"].as_str().unwrap();
        let reason = item["reason"].as_str().unwrap();
        assert!(
            name.contains("multi")
                || name.contains("pipeline")
                || name.contains("classification")
                || name.contains("independently"),
            "unexpected skip: {name}"
        );
        println!("  skipped {name}: {reason}");
    }

    let x = matrix(&block["Xtrain"]);
    let y = flat(&block["Ytrain"]);
    let x_test = matrix(&block["Xtest"]);
    let (mut worst_scores, mut worst_coef) = (0.0f64, 0.0f64);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let count = case["numComponents"].as_u64().unwrap() as usize;
        let scale = case["scale"].as_bool().unwrap();
        let threshold = number(&case["threshold"]);
        // Algorithm 2 cases run on the Algorithm 1 port: for one response
        // IKPLS 1 and 2 fit the same model (checked by Coef below).
        let model = Pls::fit(&x, &y, count, scale).unwrap();
        let fitted = match case["selector"].as_str().unwrap() {
            "VIPSelector" => VipSelector::new(threshold).unwrap().fit(&model, &x),
            "SRSelector" => SrSelector::new(threshold, false).unwrap().fit(&model, &x),
            other => panic!("unknown selector {other}"),
        }
        .unwrap();
        worst_scores = worst_scores.max(assert_close(
            &format!("{name}: FeatureScores"),
            &fitted.feature_scores,
            &flat(&case["featureScores"]),
            1e-8,
            1e-8,
        ));
        let mask: Vec<bool> = flat(&case["supportMask"])
            .iter()
            .map(|v| *v != 0.0)
            .collect();
        assert_eq!(fitted.support_mask, mask, "{name}: SupportMask");
        let indices: Vec<usize> = flat(&case["supportIndices"])
            .iter()
            .map(|v| *v as usize)
            .collect();
        assert_eq!(fitted.support_indices(), indices, "{name}: indices");
        assert_eq!(fitted.num_features_in(), x.cols);
        assert_eq!(fitted.num_features_out(), indices.len());
        let selected_train = fitted.transform(&x).unwrap();
        let selected_test = fitted.transform(&x_test).unwrap();
        assert_eq!(
            selected_train.data,
            flat(&case["selectedTrain"]),
            "{name}: selected train"
        );
        assert_eq!(
            selected_test.data,
            flat(&case["selectedTest"]),
            "{name}: selected test"
        );
        assert_eq!(
            fitted.inverse_transform(&selected_test).unwrap().data,
            flat(&case["inverseTest"]),
            "{name}: inverse"
        );
        worst_coef = worst_coef.max(assert_close(
            &format!("{name}: Coef"),
            &model.coef,
            &flat(&case["modelCoef"]),
            2e-10,
            2e-9,
        ));
    }
    println!(
        "VIP/SR selectors, {} cases: FeatureScores max |difference| {worst_scores:.2e} \
         (PATworks 1e-8 abs/rel), Coef {worst_coef:.2e} (2e-10 abs / 2e-9 rel)",
        cases.len()
    );
}

#[test]
fn vip_matches_patworks_pls_vip_algorithm_test() {
    // PATworks PLSVIPAlgorithmTest.weightsAndVIPMatchNipalsReference,
    // algorithm "ikpls1" (the only one ported; the test pins the same
    // weights and VIP for all four).
    let fixture = load("patworks_selection.json");
    let case = &fixture["plsVip"];
    let x = matrix(&case["X"]);
    let y = flat(&case["y"]);
    let count = case["NumComponents"].as_u64().unwrap() as usize;
    let model = Pls::fit(&x, &y, count, false).unwrap();
    let weights = assert_close(
        "XWeights",
        &model.x_weights.data,
        &flat(&case["XWeights"]),
        1e-10,
        0.0,
    );
    let selector = VipSelector::default().fit(&model, &x).unwrap();
    let expected = flat(&case["VIP"]);
    let vip = assert_close("VIP", &selector.feature_scores, &expected, 1e-10, 0.0);
    let mean_square = selector.feature_scores.iter().map(|v| v * v).sum::<f64>()
        / selector.feature_scores.len() as f64;
    assert!(
        (mean_square - 1.0).abs() <= 1e-12,
        "mean(VIP^2) {mean_square}"
    );
    // The pre-1.0 SIMPLS-direction VIP differs by more than the tolerance.
    let old = flat(&case["SIMPLSDirectionVIP"]);
    let gap = expected
        .iter()
        .zip(&old)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0, f64::max);
    assert!(gap > 1e-3);
    println!("PLS VIP: XWeights {weights:.2e}, VIP {vip:.2e} (PATworks 1e-10)");
}

#[test]
fn pcr_matches_patworks_sample_diagnostics_test() {
    // PATworks SampleDiagnosticsTest.pcrMatchesIndependentReference: the
    // predictions, Hotelling T2 and Q residuals of PCR(NumComponents=2) on
    // 14 calibration rows, for all 18 rows (the fixture's order; the MATLAB
    // test only interleaves the test rows). Leverage, studentized residuals
    // and Cook's distance belong to sampleDiagnostics, not ported.
    let fixture = load("patworks_selection.json");
    let case = &fixture["pcrDiagnostics"];
    let x = matrix(&case["X"]);
    let y = flat(&case["y"]);
    let calibration = case["NumCalibration"].as_u64().unwrap() as usize;
    let count = case["NumComponents"].as_u64().unwrap() as usize;
    let rows: Vec<usize> = (0..calibration).collect();
    let model = Pcr::fit(
        &x.select_rows(&rows),
        &y[..calibration],
        count,
        RegressionOptions::default(),
    )
    .unwrap();
    let predicted = model.predict(&x).unwrap();
    let scores = model.transform(&x).unwrap();
    let t2: Vec<f64> = (0..x.rows)
        .map(|i| {
            (0..count)
                .map(|a| scores.get(i, a).powi(2) / model.explained_variance[a])
                .sum()
        })
        .collect();
    let q = q_residuals(&model, &x, &scores);
    let mut worst = 0.0f64;
    for (what, actual, key) in [
        ("Predicted", &predicted, "Predicted"),
        ("T2", &t2, "T2"),
        ("Q", &q, "Q"),
    ] {
        let observed = assert_close(what, actual, &flat(&case[key]), 1e-12, 1e-8);
        println!("PCR {what}: max |difference| {observed:.2e}");
        worst = worst.max(observed);
    }
    println!("PCR: max |difference| {worst:.2e} (PATworks RelTol 1e-8, AbsTol 1e-12)");
}

/// Squared residual of each row after reconstruction from the PCR components.
fn q_residuals(model: &Pcr, x: &Mat, scores: &Mat) -> Vec<f64> {
    (0..x.rows)
        .map(|i| {
            (0..x.cols)
                .map(|j| {
                    let centred = (x.get(i, j) - model.x_mean[j]) / model.x_scale[j];
                    let rebuilt: f64 = (0..model.num_components)
                        .map(|a| scores.get(i, a) * model.x_loadings.get(j, a))
                        .sum();
                    (centred - rebuilt).powi(2)
                })
                .sum()
        })
        .collect()
}
