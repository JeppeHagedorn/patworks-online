//! The wave-8 preprocessing completions (`patworks_core::prep_completions`
//! and the chain items it adds) against PATworks' own cases
//! (tests/fixtures/prep_patworks.json, written by
//! tools/extract_prep_fixtures.py from PATworks' MATLAB tests) and against
//! the independent NumPy reference (tests/fixtures/prep_reference.json,
//! written by tools/make_prep_reference.py from the definitions).
//!
//! PATworks' cases are held to the tolerance its test uses (`absTol`); the
//! reference to 1e-12 max(1, |value|) for the inverse transforms and
//! factors and 1e-9 relative for RMSECV, predictions and selector scores
//! (see that fixture's `tolerance` note).

use patworks_core::cv::CvModel;
use patworks_core::json::Value;
use patworks_core::pipeline::Preprocessing;
use patworks_core::pls::Pls;
use patworks_core::prep_completions::{fiber_centers, inverse_transform, scale_factors};
use patworks_core::preprocess::normalization::dilution_factors;
use patworks_core::preprocess::Fitted;
use patworks_core::supervised_pipeline::{cross_validate_chain_grouped, Chain};
use patworks_core::Mat;

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn number(v: &Value) -> f64 {
    match v {
        Value::Null => f64::NAN,
        other => other.as_f64().expect("a number"),
    }
}

fn numbers(v: &Value) -> Vec<f64> {
    match v {
        Value::Array(items) => items
            .iter()
            .flat_map(|i| match i {
                Value::Array(_) => numbers(i),
                other => vec![number(other)],
            })
            .collect(),
        other => vec![number(other)],
    }
}

fn matrix(v: &Value) -> Mat {
    let rows = v.as_array().expect("rows");
    let data: Vec<f64> = rows.iter().flat_map(numbers).collect();
    let cols = data.len() / rows.len();
    Mat::new(rows.len(), cols, data).unwrap()
}

fn close(what: &str, actual: &[f64], expected: &[f64], tol: impl Fn(f64) -> f64) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        assert!(
            (a - e).abs() <= tol(*e),
            "{what}[{k}]: {a} vs {e} (|d| = {:e})",
            (a - e).abs()
        );
    }
}

/// One step fitted on `x`: its `Fitted` and the transform of `query`.
fn fit_one(step: &Value, x: &Mat) -> patworks_core::pipeline::FittedPreprocessing {
    let steps = Preprocessing::from_json(&Value::Array(vec![step.clone()])).unwrap();
    steps.fit_transform(x, None).unwrap().0
}

fn factors_of(fitted: &Fitted, method: &str, x: &Mat) -> Vec<f64> {
    match method {
        "scaleFactors" => scale_factors(fitted, x).unwrap(),
        "dilutionFactors" => dilution_factors(fitted, x).unwrap(),
        "fiberCenters" => fiber_centers(fitted, x).unwrap().data,
        other => panic!("{other}"),
    }
}

#[test]
fn inverse_transforms_and_factors_match_patworks_cases() {
    let all = fixture("prep_patworks.json");
    let cases = all.get_ci("steps").unwrap().as_array().unwrap();
    assert!(cases.len() >= 20);
    for c in cases {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let tol = number(c.get_ci("absTol").unwrap());
        let chain = fit_one(c.get_ci("step").unwrap(), &matrix(c.get_ci("X").unwrap()));
        let fitted = &chain.fitted[0];
        let query = c.get_ci("query").map(matrix);
        let expected = numbers(c.get_ci("expected").unwrap());
        if c.get_ci("kind").unwrap().as_str() == Some("factors") {
            let method = c.get_ci("method").unwrap().as_str().unwrap();
            let got = factors_of(fitted, method, query.as_ref().unwrap());
            close(name, &got, &expected, |_| tol);
            continue;
        }
        let y = match c.get_ci("Y") {
            Some(y) => matrix(y),
            None => chain.transform(query.as_ref().unwrap()).unwrap(),
        };
        let (mut factors, mut centers) = (None, None);
        if let Some(f) = c.get_ci("factors") {
            if let Some(method) = f.get_ci("from").and_then(Value::as_str) {
                let q = query.as_ref().unwrap();
                if method == "fiberCenters" {
                    centers = Some(fiber_centers(fitted, q).unwrap());
                } else {
                    factors = Some(factors_of(fitted, method, q));
                }
            } else {
                centers = Some(matrix(f.get_ci("given").unwrap()));
            }
        }
        let got = inverse_transform(fitted, &y, factors.as_deref(), centers.as_ref())
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        close(name, &got.data, &expected, |_| tol);
    }
}

#[test]
fn inverse_transform_errors_carry_patworks_ids() {
    let x = Mat::new(3, 2, vec![1.0, 2.0, 2.0, 5.0, 3.0, 4.0]).unwrap();
    let pqn = fit_one(&Value::parse(r#"{"step":"PQN"}"#).unwrap(), &x);
    let id = |r: patworks_core::error::Result<Mat>| r.unwrap_err().id;
    assert_eq!(
        id(inverse_transform(&pqn.fitted[0], &x, None, None)),
        "MATLAB:minrhs"
    );
    assert_eq!(
        id(inverse_transform(
            &pqn.fitted[0],
            &x,
            Some(&[1.0, 1.0]),
            None
        )),
        "MATLAB:incorrectNumel"
    );
    assert_eq!(
        id(inverse_transform(
            &pqn.fitted[0],
            &x,
            Some(&[1.0, -1.0, 1.0]),
            None
        )),
        "MATLAB:expectedPositive"
    );
    let poisson = fit_one(&Value::parse(r#"{"step":"PoissonScaler"}"#).unwrap(), &x);
    assert_eq!(
        id(inverse_transform(
            &poisson.fitted[0],
            &x,
            Some(&[1.0; 3]),
            None
        )),
        "patworks:preprocessing:UnexpectedRowFactors"
    );
    let fm = fit_one(
        &Value::parse(r#"{"step":"FeatureModeScaler"}"#).unwrap(),
        &x,
    );
    assert_eq!(
        id(inverse_transform(&fm.fitted[0], &x, None, None)),
        "MATLAB:incorrectSize"
    );
    // Empty factors or centers are MATLAB's defaults ([]), so absent:
    // PoissonScaler.m:76 (~isempty(RowFactors)), FeatureModeScaler.m:90.
    let poisson_back = inverse_transform(&poisson.fitted[0], &x, Some(&[]), None).unwrap();
    assert_eq!(
        poisson_back.data,
        inverse_transform(&poisson.fitted[0], &x, None, None)
            .unwrap()
            .data
    );
    assert_eq!(
        id(inverse_transform(
            &fm.fitted[0],
            &x,
            None,
            Some(&Mat::zeros(0, 0))
        )),
        "MATLAB:incorrectSize"
    );
    let fm_none = fit_one(
        &Value::parse(r#"{"step":"FeatureModeScaler","Center":"none"}"#).unwrap(),
        &x,
    );
    assert_eq!(
        inverse_transform(&fm_none.fitted[0], &x, None, Some(&Mat::zeros(0, 0)))
            .unwrap()
            .data,
        inverse_transform(&fm_none.fitted[0], &x, None, None)
            .unwrap()
            .data
    );
    let snv = fit_one(&Value::parse(r#"{"step":"SNV"}"#).unwrap(), &x);
    assert_eq!(
        id(inverse_transform(&snv.fitted[0], &x, None, None)),
        "MATLAB:noSuchMethodOrField"
    );
    let wide = Mat::zeros(1, 3);
    assert_eq!(
        id(inverse_transform(&poisson.fitted[0], &wide, None, None)),
        "patworks:estimator:FeatureMismatch"
    );
}

struct Beer {
    cal: Mat,
    test: Mat,
    full: Mat,
    full_test: Mat,
    y: Vec<f64>,
}

fn beer() -> Beer {
    let path = format!("{}/../../web/data/beer.json", env!("CARGO_MANIFEST_DIR"));
    let json = Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
    let part = |name: &str| matrix(json.get_ci(name).unwrap().get_ci("X").unwrap());
    let window = |m: &Mat, rows: usize| {
        let mut out = Mat::zeros(rows, 60);
        for i in 0..rows {
            out.row_mut(i).copy_from_slice(&m.row(i)[300..360]);
        }
        out
    };
    let full = part("calibration");
    let full_test = part("test");
    Beer {
        cal: window(&full, 40),
        test: window(&full_test, 5),
        y: numbers(json.get_ci("calibration").unwrap().get_ci("y").unwrap()),
        full,
        full_test,
    }
}

const SCALED: fn(f64) -> f64 = |e| 1e-12 * e.abs().max(1.0);
const RELATIVE: fn(f64) -> f64 = |e| 1e-9 * e.abs();

#[test]
fn inverse_transforms_match_the_independent_reference() {
    let all = fixture("prep_reference.json");
    let b = beer();
    let mut y = b.test.clone();
    y.data.iter_mut().for_each(|v| *v = 0.01 * *v + 0.5);
    for c in all.get_ci("inverse").unwrap().as_array().unwrap() {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let chain = fit_one(c.get_ci("step").unwrap(), &b.cal);
        let fitted = &chain.fitted[0];
        let (mut factors, mut centers) = (None, None);
        if let Some(method) = c.get_ci("method").and_then(Value::as_str) {
            let got = factors_of(fitted, method, &b.test);
            close(name, &got, &numbers(c.get_ci("factors").unwrap()), SCALED);
            let samples = c
                .get_ci("step")
                .unwrap()
                .get_ci("Dimension")
                .and_then(Value::as_str)
                == Some("samples");
            match method {
                "fiberCenters" => centers = Some(fiber_centers(fitted, &b.test).unwrap()),
                "scaleFactors" if !samples => {}
                _ => factors = Some(got),
            }
        }
        let got = inverse_transform(fitted, &y, factors.as_deref(), centers.as_ref()).unwrap();
        close(
            name,
            &got.data,
            &numbers(c.get_ci("expected").unwrap()),
            SCALED,
        );
    }
}

/// The fixture's calibration and test lot names as group codes, numbered by
/// first appearance in the calibration rows (as patworks.js codes them).
fn lot_codes(data: &Value) -> (Vec<usize>, Vec<usize>) {
    let names = |key: &str| -> Vec<String> {
        data.get_ci(key)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect()
    };
    let (cal, test) = (names("lots"), names("testLots"));
    let mut order: Vec<String> = Vec::new();
    for n in &cal {
        if !order.contains(n) {
            order.push(n.clone());
        }
    }
    let code = |n: &String| {
        order
            .iter()
            .position(|o| o == n)
            .expect("a calibration lot")
    };
    (
        cal.iter().map(code).collect(),
        test.iter().map(code).collect(),
    )
}

/// Every 97th (calibration) or 89th (test) value NaN, row-major.
fn gappy(x: &Mat, every: usize) -> Mat {
    let mut out = x.clone();
    for (k, v) in out.data.iter_mut().enumerate() {
        if k % every == 0 {
            *v = f64::NAN;
        }
    }
    out
}

#[test]
fn chains_with_group_center_and_imputer_match_the_independent_reference() {
    let all = fixture("prep_reference.json");
    let b = beer();
    let folds: Vec<usize> = (0..b.full.rows).map(|i| i % 5).collect();
    let (lots, test_lots) = lot_codes(all.get_ci("data").unwrap());
    for c in all.get_ci("crossValidation").unwrap().as_array().unwrap() {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let chain = Chain::from_json(c.get_ci("steps").unwrap()).unwrap();
        let grouped = c.get_ci("groups").unwrap().as_bool() == Some(true);
        let (x, x_test) = if grouped {
            (b.full.clone(), b.full_test.clone())
        } else {
            (gappy(&b.full, 97), gappy(&b.full_test, 89))
        };
        let groups = grouped.then(|| lots.clone());
        let cv = cross_validate_chain_grouped(
            &x,
            &b.y,
            None,
            groups.as_deref(),
            &chain,
            &folds,
            &CvModel::Pls { scale: false },
            5,
        )
        .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        close(
            name,
            &cv.rmsecv,
            &numbers(c.get_ci("rmsecv").unwrap()),
            RELATIVE,
        );
        // The pipeline fitted on all rows predicts the test rows.
        let (fitted, out) = chain
            .fit_transform_grouped(&x, &b.y, None, groups.as_deref())
            .unwrap();
        let model = Pls::fit(&out, &b.y, 3, false).unwrap();
        let test_groups = grouped.then(|| test_lots.clone());
        let t = fitted
            .transform_grouped(&x_test, test_groups.as_deref())
            .unwrap();
        let predicted: Vec<f64> = (0..t.rows)
            .map(|i| {
                t.row(i)
                    .iter()
                    .zip(&model.coef)
                    .map(|(a, b)| a * b)
                    .sum::<f64>()
                    + model.intercept
            })
            .collect();
        close(
            &format!("{name}: test predictions"),
            &predicted,
            &numbers(c.get_ci("testPredictions3").unwrap()),
            RELATIVE,
        );
    }
}

#[test]
fn group_center_is_refitted_on_each_training_fold() {
    // PATworks crossValidationSlicesGroupMetadataInTrainAndPrediction: the
    // chain fitted on each fold's training rows has that fold's group means.
    let all = fixture("prep_patworks.json");
    let c = &all.get_ci("pipelines").unwrap().as_array().unwrap()[0];
    let x = matrix(c.get_ci("X").unwrap());
    let y = numbers(c.get_ci("y").unwrap());
    let chain = Chain::from_json(c.get_ci("steps").unwrap()).unwrap();
    let groups: Vec<usize> = (0..8).map(|i| i % 2).collect();
    for g in c
        .get_ci("assert")
        .unwrap()
        .get_ci("groupMeans")
        .unwrap()
        .as_array()
        .unwrap()
    {
        let fold = number(g.get_ci("fold").unwrap()) as usize;
        let train: Vec<usize> = (0..8).filter(|i| (i / 4) != fold).collect();
        let tg: Vec<usize> = train.iter().map(|&i| groups[i]).collect();
        let ty: Vec<f64> = train.iter().map(|&i| y[i]).collect();
        let (fitted, _) = chain
            .fit_transform_grouped(&x.select_rows(&train), &ty, None, Some(&tg))
            .unwrap();
        let json = fitted.prep_items()[0].to_json();
        close(
            "group means",
            &numbers(json.get_ci("groupMeans").unwrap()),
            &numbers(g.get_ci("means").unwrap()),
            |_| 0.0,
        );
    }
    let folds: Vec<usize> = (0..8).map(|i| i / 4).collect();
    let cv = cross_validate_chain_grouped(
        &x,
        &y,
        None,
        Some(&groups),
        &chain,
        &folds,
        &CvModel::Pls { scale: false },
        1,
    )
    .unwrap();
    assert!(cv
        .out_of_fold_predictions
        .data
        .iter()
        .all(|v| v.is_finite()));
}

#[test]
fn selector_steps_match_the_references_and_refuse_cross_validation() {
    let all = fixture("prep_reference.json");
    let b = beer();
    let model = Pls::fit(&b.full, &b.y, 3, false).unwrap();
    let vip = patworks_core::feature_selection::vip_scores(&model);
    let list = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
    for c in all.get_ci("selectors").unwrap().as_array().unwrap() {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let threshold = number(c.get_ci("threshold").unwrap());
        let step = if name == "VIPSelector" {
            Value::Object(vec![
                ("step".into(), Value::String(name.into())),
                ("Threshold".into(), Value::Number(threshold)),
                ("FeatureScores".into(), list(&vip)),
            ])
        } else {
            Value::Object(vec![
                ("step".into(), Value::String(name.into())),
                ("Threshold".into(), Value::Number(threshold)),
                ("Coef".into(), list(&model.coef)),
            ])
        };
        let chain = Chain::from_json(&Value::Array(vec![step])).unwrap();
        let (fitted, _) = chain.fit_transform(&b.full, &b.y, None).unwrap();
        close(
            name,
            &fitted.selectors[0].scores,
            &numbers(c.get_ci("scores").unwrap()),
            RELATIVE,
        );
        let kept: Vec<usize> = numbers(c.get_ci("kept").unwrap())
            .iter()
            .map(|v| *v as usize)
            .collect();
        assert_eq!(fitted.layout.columns, Some(kept), "{name}");
        let folds: Vec<usize> = (0..b.full.rows).map(|i| i % 5).collect();
        let error = cross_validate_chain_grouped(
            &b.full,
            &b.y,
            None,
            None,
            &chain,
            &folds,
            &CvModel::Pls { scale: false },
            3,
        )
        .unwrap_err();
        assert_eq!(error.id, "patworks:modelSelection:FittedTemplate");
    }
}
