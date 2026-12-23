//! CARS, MC-UVE and SPA against two references:
//!
//! - `selectors_reference.json` (tools/make_selectors_reference.py): an
//!   independent NumPy recomputation on beer and two generated problems,
//!   driven by the same MATLAB mt19937ar stream (NumPy's RandomState with
//!   init_genrand seeding) and the port's stated `randperm(n, k)` rule;
//! - `selectors_patworks.json` (tools/extract_selectors_fixtures.py): the
//!   cases of PATworks' MATLAB tests; here the case with several responses,
//!   which the JS API (one response) cannot reach. tools/check_selectors.mjs
//!   runs the others through the WebAssembly module.
//!
//! Every random draw and selection must be identical. Numbers a PLS model
//! computes: RMSECV 1e-10 relative to max(1, |value|), MC-UVE moments and
//! scores 1e-9 relative to the vector's largest magnitude (NIPALS in NumPy,
//! IKPLS here; observed below 1e-12), SPA residual norms 1e-12 relative.

mod common;

use common::{flat, load, load_beer, matrix, number};
use patworks_core::json::Value as J;
use patworks_core::supervised_pipeline::{cross_validate_chain_grouped, Chain};
use patworks_core::variable_selection::{CarsSelector, McuveSelector, SpaSelector};
use patworks_core::{CvModel, Mat};
use serde_json::Value;

fn indices(v: &Value) -> Vec<usize> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_u64().unwrap() as usize)
        .collect()
}

fn lists(v: &Value) -> Vec<Vec<usize>> {
    v.as_array().unwrap().iter().map(indices).collect()
}

fn score(v: &Value) -> f64 {
    match v {
        Value::String(s) if s == "Infinity" => f64::INFINITY,
        other => number(other),
    }
}

fn opt_usize(o: &Value, key: &str) -> Option<usize> {
    o.get(key).and_then(Value::as_u64).map(|v| v as usize)
}

fn cars_of(o: &Value) -> CarsSelector {
    let d = CarsSelector::default();
    CarsSelector {
        num_iterations: opt_usize(o, "numIterations").unwrap_or(d.num_iterations),
        stop_iteration: opt_usize(o, "stopIteration"),
        num_components: opt_usize(o, "numComponents").unwrap_or(d.num_components),
        num_folds: opt_usize(o, "numFolds").unwrap_or(d.num_folds),
        sample_fraction: o
            .get("sampleFraction")
            .and_then(Value::as_f64)
            .unwrap_or(d.sample_fraction),
        seed: o
            .get("seed")
            .and_then(Value::as_u64)
            .map_or(d.seed, |s| s as u32),
        group_field: o
            .get("groupField")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        return_samples: true,
    }
}

fn mcuve_of(o: &Value) -> McuveSelector {
    let d = McuveSelector::default();
    McuveSelector::new(
        opt_usize(o, "topK"),
        o.get("threshold").and_then(Value::as_f64),
        opt_usize(o, "numComponents").unwrap_or(d.num_components),
        o.get("scale").and_then(Value::as_bool).unwrap_or(false),
        opt_usize(o, "numResamples").unwrap_or(d.num_resamples),
        o.get("sampleFraction")
            .and_then(Value::as_f64)
            .unwrap_or(d.sample_fraction),
        o.get("seed")
            .and_then(Value::as_u64)
            .map_or(d.seed, |s| s as u32),
        o.get("groupField")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        true,
    )
    .unwrap()
}

fn rel_worst(actual: &[f64], expected: &[f64], scale: &dyn Fn(f64) -> f64) -> f64 {
    assert_eq!(actual.len(), expected.len());
    actual
        .iter()
        .zip(expected)
        .filter(|(a, e)| !(a.is_nan() && e.is_nan()) && a != e)
        .map(|(a, e)| (a - e).abs() / scale(*e))
        .fold(0.0, f64::max)
}

fn vector_worst(actual: &[f64], expected: &[f64]) -> f64 {
    let top = expected
        .iter()
        .filter(|v| v.is_finite())
        .fold(f64::MIN_POSITIVE, |m, v| m.max(v.abs()));
    rel_worst(actual, expected, &|_| top)
}

fn labels(v: &Value) -> Vec<u64> {
    let names: Vec<&str> = v
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap())
        .collect();
    let mut seen: Vec<&str> = Vec::new();
    names
        .iter()
        .map(|n| match seen.iter().position(|s| s == n) {
            Some(k) => k as u64,
            None => {
                seen.push(n);
                (seen.len() - 1) as u64
            }
        })
        .collect()
}

fn check_cars(what: &str, x: &Mat, y: &[f64], groups: Option<&[u64]>, c: &Value) {
    let fit = cars_of(&c["options"]).fit(x, y, groups).unwrap();
    assert_eq!(fit.sample_rows, lists(&c["sampleRows"]), "{what}: rows");
    let path = c["path"].as_array().unwrap();
    assert_eq!(fit.path.len(), path.len(), "{what}: rounds");
    for (r, e) in fit.path.iter().zip(path) {
        assert_eq!(
            r.selected,
            indices(&e["selected"]),
            "{what}: round {}",
            r.iteration
        );
        assert_eq!(r.edf_target, e["edfTarget"].as_u64().unwrap() as usize);
        assert_eq!(r.num_eligible, e["numEligible"].as_u64().unwrap() as usize);
        assert_eq!(
            r.components_used,
            e["componentsUsed"].as_u64().unwrap() as usize
        );
    }
    assert_eq!(
        fit.best_iteration,
        c["bestIteration"].as_u64().unwrap() as usize,
        "{what}"
    );
    let rmsecv: Vec<f64> = fit.path.iter().map(|r| r.rmsecv).collect();
    let expected: Vec<f64> = path.iter().map(|e| number(&e["rmsecv"])).collect();
    let worst = rel_worst(&rmsecv, &expected, &|e| e.abs().max(1.0));
    assert!(worst <= 1e-10, "{what}: RMSECV {worst:e}");
}

fn check_mcuve(what: &str, x: &Mat, y: &[f64], groups: Option<&[u64]>, c: &Value) {
    let ym = Mat::new(y.len(), 1, y.to_vec()).unwrap();
    let fit = mcuve_of(&c["options"]).fit(x, &ym, groups).unwrap();
    assert_eq!(fit.sample_rows, lists(&c["sampleRows"]), "{what}: rows");
    for (name, actual, key) in [
        ("mean", &fit.coefficient_mean.data, "coefficientMean"),
        ("SD", &fit.coefficient_sd.data, "coefficientSD"),
    ] {
        let worst = vector_worst(actual, &flat(&c[key]));
        assert!(worst <= 1e-9, "{what}: {name} {worst:e}");
    }
    let scores: Vec<f64> = c["featureScores"]
        .as_array()
        .unwrap()
        .iter()
        .map(score)
        .collect();
    let worst = vector_worst(&fit.feature_scores, &scores);
    assert!(worst <= 1e-9, "{what}: scores {worst:e}");
    let kept: Vec<usize> = (0..x.cols).filter(|&j| fit.mask[j]).collect();
    assert_eq!(kept, indices(&c["selected"]), "{what}: selection");
}

#[test]
fn numpy_reference_on_beer() {
    let r = load("selectors_reference.json");
    let beer = load_beer();
    let x = matrix(&beer["calibration"]["X"]);
    let y = flat(&beer["calibration"]["y"]);
    for c in r["beer"]["cars"].as_array().unwrap() {
        check_cars(&format!("beer CARS {}", c["options"]), &x, &y, None, c);
    }
    for c in r["beer"]["mcuve"].as_array().unwrap() {
        check_mcuve(&format!("beer MC-UVE {}", c["options"]), &x, &y, None, c);
    }
    for c in r["beer"]["spa"].as_array().unwrap() {
        let o = &c["options"];
        let fit = SpaSelector {
            num_variables: opt_usize(o, "numVariables").unwrap(),
            start_index: opt_usize(o, "startIndex"),
        }
        .fit(&x)
        .unwrap();
        assert_eq!(
            fit.projection_order,
            indices(&c["projectionOrder"]),
            "SPA {o}"
        );
        let worst = rel_worst(&fit.residual_norms, &flat(&c["residualNorms"]), &|e| {
            e.abs()
        });
        assert!(worst <= 1e-12, "SPA {o}: norms {worst:e}");
    }
}

#[test]
fn numpy_reference_with_groups_and_a_zero_column() {
    let r = load("selectors_reference.json");
    let g = &r["grouped"];
    let (x, y, groups) = (matrix(&g["X"]), flat(&g["y"]), labels(&g["groups"]));
    check_cars("grouped CARS", &x, &y, Some(&groups), &g["cars"]);
    check_mcuve("grouped MC-UVE", &x, &y, Some(&groups), &g["mcuve"]);
    let z = &r["zero"];
    check_mcuve(
        "zero column",
        &matrix(&z["X"]),
        &flat(&z["y"]),
        None,
        &z["mcuve"],
    );
}

#[test]
fn numpy_reference_small_cases_pin_the_caps_and_infinite_scores() {
    let r = load("selectors_reference.json");
    let c = &r["small"]["rankCap"];
    // 3 rows per draw and NumComponents=4: min(A, rows - 1, columns) = 2 LVs.
    check_cars(
        "CARS rank cap",
        &matrix(&c["X"]),
        &flat(&c["y"]),
        None,
        &c["cars"],
    );
    let c = &r["small"]["drawCap"];
    // round(10 * 0.95) = 10 units capped at units - 1 = 9 per draw.
    check_mcuve(
        "MC-UVE draw cap",
        &matrix(&c["X"]),
        &flat(&c["y"]),
        None,
        &c["mcuve"],
    );
    let c = &r["small"]["constantCoefficient"];
    let x = matrix(&c["X"]);
    let y = flat(&c["y"]);
    check_mcuve("MC-UVE constant coefficient", &x, &y, None, &c["mcuve"]);
    let fit = mcuve_of(&c["mcuve"]["options"])
        .fit(&x, &Mat::new(y.len(), 1, y.clone()).unwrap(), None)
        .unwrap();
    assert_eq!(fit.feature_scores, vec![f64::INFINITY, 0.0]);
    assert_eq!(fit.coefficient_sd.data, vec![0.0, 0.0]);
}

#[test]
fn patworks_several_responses() {
    // MonteCarloUVESelectorTest.responsewiseScoresIncludeMultipleResponses:
    // Y = [y, 10 X(:,2) + .001 X(:,1), ones]; TopK=2, NumComponents=2,
    // NumResamples=20: ResponseScores 3 x 6, the constant response scores 0,
    // FeatureScores the maximum over responses, support [2 3].
    let u = load("selectors_patworks.json");
    let x = matrix(&u["problems"]["mcuve"]["X"]);
    let y = flat(&u["problems"]["mcuve"]["y"]);
    let n = x.rows;
    let mut ym = Mat::zeros(n, 3);
    for i in 0..n {
        ym.data[i * 3] = y[i];
        ym.data[i * 3 + 1] = 10.0 * x.get(i, 1) + 0.001 * x.get(i, 0);
        ym.data[i * 3 + 2] = 1.0;
    }
    let case = u["mcuve"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "several responses")
        .unwrap();
    let fit = mcuve_of(&case["options"]).fit(&x, &ym, None).unwrap();
    assert_eq!((fit.response_scores.rows, fit.response_scores.cols), (3, 6));
    assert!(fit.response_scores.row(2).iter().all(|v| *v == 0.0));
    for j in 0..6 {
        let top = (0..3)
            .map(|r| fit.response_scores.get(r, j))
            .fold(f64::NEG_INFINITY, f64::max);
        assert_eq!(fit.feature_scores[j], top);
    }
    let kept: Vec<usize> = (0..6).filter(|&j| fit.mask[j]).collect();
    assert_eq!(kept, indices(&case["expect"]["support"]));
}

#[test]
fn chain_steps_round_trip_and_need_their_groups() {
    let steps = J::parse(
        r#"[{"step":"CARSSelector","numIterations":8,"stopIteration":3,"groupField":"group"},
            {"step":"MCUVESelector","topK":4,"numResamples":10},
            {"step":"SPASelector","numVariables":3,"startIndex":0}]"#,
    )
    .unwrap();
    let chain = Chain::from_json(&steps).unwrap();
    assert_eq!(Chain::from_json(&chain.to_json()).unwrap(), chain);
    let bad = J::parse(r#"[{"step":"CARSSelector","NumIterations":5,"StopIteration":6}]"#).unwrap();
    assert_eq!(
        Chain::from_json(&bad).unwrap_err().id,
        "patworks:featureSelection:CARSSchedule"
    );
    let bad = J::parse(r#"[{"step":"MCUVESelector","TopK":1,"Threshold":1}]"#).unwrap();
    assert_eq!(
        Chain::from_json(&bad).unwrap_err().id,
        "patworks:featureSelection:MonteCarloCutoff"
    );
    // Options read from JSON raise the MATLAB validators' identifiers.
    for (step, id) in [
        (r#"{"step":"CARSSelector","Seed":-1}"#, "mustBeNonnegative"),
        (r#"{"step":"CARSSelector","Seed":1.5}"#, "mustBeInteger"),
        (
            r#"{"step":"CARSSelector","Seed":4294967296}"#,
            "mustBeLessThanOrEqual",
        ),
        (
            r#"{"step":"CARSSelector","SampleFraction":0}"#,
            "mustBeGreaterThan",
        ),
        (
            r#"{"step":"CARSSelector","SampleFraction":1.5}"#,
            "mustBeLessThanOrEqual",
        ),
        (
            r#"{"step":"CARSSelector","NumIterations":1.5}"#,
            "mustBeInteger",
        ),
        (
            r#"{"step":"CARSSelector","NumIterations":1}"#,
            "mustBeGreaterThanOrEqual",
        ),
        (
            r#"{"step":"CARSSelector","StopIteration":0}"#,
            "mustBePositive",
        ),
        (
            r#"{"step":"MCUVESelector","SampleFraction":1}"#,
            "mustBeLessThan",
        ),
        (
            r#"{"step":"MCUVESelector","SampleFraction":-0.1}"#,
            "mustBeGreaterThan",
        ),
        (r#"{"step":"MCUVESelector","TopK":0}"#, "mustBePositive"),
        (
            r#"{"step":"MCUVESelector","Threshold":-1}"#,
            "mustBeNonnegative",
        ),
        (
            r#"{"step":"MCUVESelector","NumResamples":1}"#,
            "mustBeGreaterThanOrEqual",
        ),
        (
            r#"{"step":"SPASelector","NumVariables":0}"#,
            "mustBePositive",
        ),
        (
            r#"{"step":"SPASelector","StartIndex":-1}"#,
            "mustBePositive",
        ),
        (
            r#"{"step":"SPASelector","StartIndex":0.5}"#,
            "mustBeInteger",
        ),
    ] {
        let value = J::parse(&format!("[{step}]")).unwrap();
        assert_eq!(
            Chain::from_json(&value).unwrap_err().id,
            format!("MATLAB:validators:{id}"),
            "{step}"
        );
    }
    let u = load("selectors_patworks.json");
    let x = matrix(&u["problems"]["cars"]["X"]);
    let y = flat(&u["problems"]["cars"]["y"]);
    let one = Chain::from_json(
        &J::parse(r#"[{"step":"CARSSelector","NumIterations":8,"StopIteration":3,"GroupField":"Specimen"}]"#).unwrap(),
    )
    .unwrap();
    let folds: Vec<usize> = (0..80).map(|i| (i / 2) % 4).collect();
    let model = CvModel::Pls { scale: false };
    let err =
        cross_validate_chain_grouped(&x, &y, None, None, &one, &folds, &model, 1).unwrap_err();
    assert_eq!(err.id, "patworks:featureSelection:CARSGroups");
    let groups: Vec<usize> = (0..80).map(|i| i / 2).collect();
    let cv =
        cross_validate_chain_grouped(&x, &y, None, Some(&groups), &one, &folds, &model, 1).unwrap();
    assert!(cv.rmsecv[0].is_finite());
}

#[test]
fn chain_selectors_draw_by_every_group_code() {
    // The grouped NumPy case through the chain, with the group codes a
    // dataset gives (first appearance, 0..39): every draw of whole groups
    // and the selection as NumPy's, so the chain hands each code to the
    // selector unchanged (no two groups merged). Its cross-validation then
    // equals the per-fold fits of the selectors themselves on the training
    // rows' labels.
    let r = load("selectors_reference.json");
    let g = &r["grouped"];
    let (x, y) = (matrix(&g["X"]), flat(&g["y"]));
    let labels64 = labels(&g["groups"]);
    let codes: Vec<usize> = labels64.iter().map(|&v| v as usize).collect();
    assert_eq!(*codes.iter().max().unwrap(), 39);
    let folds: Vec<usize> = (0..80).map(|i| (i / 2) % 4).collect();
    let model = CvModel::Pls { scale: false };
    for (step, c) in [
        (
            r#"{"step":"CARSSelector","NumIterations":10,"GroupField":"group","ReturnSamples":true}"#,
            &g["cars"],
        ),
        (
            r#"{"step":"MCUVESelector","TopK":2,"NumComponents":1,"NumResamples":12,"Seed":25,"GroupField":"group","ReturnSamples":true}"#,
            &g["mcuve"],
        ),
    ] {
        let chain = Chain::from_json(&J::parse(&format!("[{step}]")).unwrap()).unwrap();
        let (fitted, _) = chain
            .fit_transform_grouped(&x, &y, None, Some(&codes))
            .unwrap();
        let details: Value = serde_json::from_str(&fitted.selectors[0].details.to_json()).unwrap();
        assert_eq!(
            lists(&details["sampleRows"]),
            lists(&c["sampleRows"]),
            "{step}: draws"
        );
        let kept = fitted.layout.columns.as_ref().unwrap();
        assert_eq!(*kept, indices(&c["selected"]), "{step}: selection");

        // Cross-validation = each fold's selector (fitted directly, the
        // training rows' labels) and a 1-LV PLS on what it kept.
        let cv =
            cross_validate_chain_grouped(&x, &y, None, Some(&codes), &chain, &folds, &model, 1)
                .unwrap();
        let mut by_hand = vec![f64::NAN; 80];
        for k in 0..4 {
            let train: Vec<usize> = (0..80).filter(|&i| folds[i] != k).collect();
            let test: Vec<usize> = (0..80).filter(|&i| folds[i] == k).collect();
            let xt = x.select_rows(&train);
            let yt: Vec<f64> = train.iter().map(|&i| y[i]).collect();
            let lt: Vec<u64> = train.iter().map(|&i| labels64[i]).collect();
            let mask = if c == &g["cars"] {
                cars_of(&c["options"])
                    .fit(&xt, &yt, Some(&lt))
                    .unwrap()
                    .mask
            } else {
                let ym = Mat::new(yt.len(), 1, yt.clone()).unwrap();
                mcuve_of(&c["options"])
                    .fit(&xt, &ym, Some(&lt))
                    .unwrap()
                    .mask
            };
            let cols: Vec<usize> = (0..x.cols).filter(|&j| mask[j]).collect();
            let pick = |m: &Mat| {
                Mat::from_columns(
                    m.rows,
                    &cols.iter().map(|&j| m.column(j)).collect::<Vec<_>>(),
                )
            };
            let pls = patworks_core::Pls::fit(&pick(&xt), &yt, 1, false).unwrap();
            let p = pls.predict_with(&pick(&x.select_rows(&test)), 1).unwrap();
            for (r, &i) in test.iter().enumerate() {
                by_hand[i] = p[r];
            }
        }
        let worst = rel_worst(&cv.out_of_fold_predictions.data, &by_hand, &|e| {
            e.abs().max(1.0)
        });
        assert!(worst <= 1e-12, "{step}: out-of-fold {worst:e}");
    }
}
