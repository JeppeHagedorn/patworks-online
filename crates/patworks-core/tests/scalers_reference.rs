//! The wave-7 scalers, row normalisers and fixed baselines against
//! PATworks' own cases (tests/fixtures/scalers_patworks.json, written by
//! tools/extract_scalers_fixtures.py from PATworks' MATLAB tests and its
//! chemotools / scikit-learn oracles) and against the independent NumPy
//! reference (tests/fixtures/scalers_reference.json, written by
//! tools/make_scalers_reference.py from the definitions).
//!
//! PATworks' cases are held to the tolerance its test uses (`absTol`); the
//! independent reference to 1e-12 relative to the data's scale (see that
//! fixture's `tolerance` note).

use patworks_core::fitted_scalers::{FittedImputer, GroupCenter, GroupLabels, ImputerOptions};
use patworks_core::json::Value;
use patworks_core::preprocess::normalization;
use patworks_core::preprocess::scalers::Fit;
use patworks_core::preprocess::Step;
use patworks_core::Mat;

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn number(v: &Value) -> f64 {
    match v {
        Value::Null => f64::NAN,
        Value::String(s) if s == "Infinity" => f64::INFINITY,
        Value::String(s) if s == "-Infinity" => f64::NEG_INFINITY,
        other => other.as_f64().expect("a number"),
    }
}

fn numbers(v: &Value) -> Vec<f64> {
    v.as_array().expect("a list").iter().map(number).collect()
}

fn matrix(v: &Value) -> Mat {
    let rows: Vec<Vec<f64>> = v.as_array().expect("rows").iter().map(numbers).collect();
    let cols = rows.first().map_or(0, Vec::len);
    Mat::new(rows.len(), cols, rows.concat()).unwrap()
}

fn close(what: &str, actual: &[f64], expected: &[f64], tol: f64) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        if e.is_nan() {
            assert!(a.is_nan(), "{what}[{k}]: {a}, expected NaN");
        } else {
            assert!(
                (a - e).abs() <= tol,
                "{what}[{k}]: {a} vs {e} (|d| = {:e} > {tol:e})",
                (a - e).abs()
            );
        }
    }
}

fn indices(v: &Value) -> Vec<usize> {
    numbers(v).iter().map(|x| *x as usize).collect()
}

#[test]
fn steps_match_patworks_cases() {
    let all = fixture("scalers_patworks.json");
    let cases = all.get_ci("steps").unwrap().as_array().unwrap();
    assert!(cases.len() >= 60);
    let (mut outputs, mut errors, mut states) = (0, 0, 0);
    for c in cases {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let error = c.get_ci("error");
        let at = error.map(|e| e.get_ci("at").unwrap().as_str().unwrap());
        let id = error.map(|e| e.get_ci("id").unwrap().as_str().unwrap());
        let step = Step::from_json(c.get_ci("step").unwrap());
        errors += usize::from(at.is_some());
        if at == Some("parse") {
            assert_eq!(step.unwrap_err().id, id.unwrap(), "{name}");
            continue;
        }
        let step = step.unwrap_or_else(|e| panic!("{name}: {e:?}"));
        // The specification survives a round trip through its JSON.
        assert_eq!(Step::from_json(&step.to_json()).unwrap(), step, "{name}");
        let x = matrix(c.get_ci("X").unwrap());
        let axis = c.get_ci("axis").map(numbers);
        let fitted = step.fit(&x, axis.as_deref());
        if at == Some("fit") {
            assert_eq!(fitted.unwrap_err().id, id.unwrap(), "{name}");
            continue;
        }
        let fitted = fitted.unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let query = c.get_ci("query").map_or_else(|| x.clone(), matrix);
        let out = fitted.transform(&query);
        if at == Some("transform") {
            assert_eq!(out.unwrap_err().id, id.unwrap(), "{name}");
            continue;
        }
        let out = out.unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let tol = number(c.get_ci("absTol").unwrap());
        if let Some(expected) = c.get_ci("Y") {
            outputs += 1;
            let expected = matrix(expected);
            let rows: Vec<usize> = c
                .get_ci("rowsChecked")
                .map_or_else(|| (0..query.rows).collect(), indices);
            for (k, &i) in rows.iter().enumerate() {
                close(&format!("{name} row {i}"), out.row(i), expected.row(k), tol);
            }
        }
        if let Some(train) = c.get_ci("trainExpected") {
            let y = fitted.transform(&x).unwrap();
            close(
                &format!("{name} (train)"),
                &y.data,
                &matrix(train).data,
                tol,
            );
        }
        if let Some(properties) = c.get_ci("properties").and_then(Value::as_array) {
            for p in properties {
                match p.get_ci("kind").unwrap().as_str().unwrap() {
                    "blockVariance" => {
                        let columns = indices(p.get_ci("columns").unwrap());
                        let total: f64 = columns
                            .iter()
                            .map(|&j| {
                                let col = out.column(j);
                                let m = col.iter().sum::<f64>() / col.len() as f64;
                                col.iter().map(|v| (v - m) * (v - m)).sum::<f64>()
                                    / (col.len() - 1) as f64
                            })
                            .sum();
                        let want = number(p.get_ci("value").unwrap());
                        assert!(
                            (total - want).abs() <= 1e-12,
                            "{name}: block variance {total}"
                        );
                    }
                    "zeroColumn" => {
                        let j = number(p.get_ci("column").unwrap()) as usize;
                        assert!(
                            out.column(j).iter().all(|v| *v == 0.0),
                            "{name}: column {j}"
                        );
                    }
                    other => panic!("unknown property {other}"),
                }
            }
        }
        if let Some(state) = c.get_ci("state") {
            states += 1;
            let fit = fitted.scaler_fit().expect("a scaler fit");
            let state_tol = |key: &str| state.get_ci(key).map_or(1e-12, number);
            if let Some(scale) = state.get_ci("scale") {
                let actual = match fit {
                    Fit::Columns { scale, .. } | Fit::Divide(scale) | Fit::MinMax { scale, .. } => {
                        scale
                    }
                    Fit::FeatureMode { scale, .. } => scale,
                    other => panic!("{name}: no scale in {other:?}"),
                };
                close(
                    &format!("{name} scale"),
                    actual,
                    &numbers(scale),
                    state_tol("scaleTol"),
                );
            }
            if let Some(center) = state.get_ci("center") {
                let Fit::Columns { center: actual, .. } = fit else {
                    panic!("{name}: no centre")
                };
                close(&format!("{name} centre"), actual, &numbers(center), 1e-12);
            }
            if let Some(offset) = state.get_ci("offset") {
                match fit {
                    Fit::MinMax { offset: actual, .. } => close(
                        &format!("{name} offset"),
                        actual,
                        &numbers(offset),
                        state_tol("scaleTol"),
                    ),
                    Fit::PoissonRows { offset: actual } => {
                        assert_eq!(*actual, number(offset), "{name} offset")
                    }
                    other => panic!("{name}: no offset in {other:?}"),
                }
            }
            if let Some(expected) = state.get_ci("indices") {
                let actual = match fit {
                    Fit::Indices(i) | Fit::Reference(i) => i,
                    other => panic!("{name}: no indices in {other:?}"),
                };
                assert_eq!(actual, &indices(expected), "{name} indices");
            }
            if let Some(expected) = state.get_ci("reference") {
                let Fit::Pqn { reference, .. } = fit else {
                    panic!("{name}: no PQN reference")
                };
                close(
                    &format!("{name} reference"),
                    reference,
                    &numbers(expected),
                    state_tol("referenceTol"),
                );
            }
            if let Some(expected) = state.get_ci("usable") {
                let Fit::Pqn { usable, .. } = fit else {
                    panic!("{name}: no PQN usable variables")
                };
                assert_eq!(usable, &indices(expected), "{name} usable");
            }
            if let Some(expected) = state.get_ci("factors") {
                let factors = normalization::dilution_factors(&fitted, &query).unwrap();
                close(
                    &format!("{name} factors"),
                    &factors,
                    &numbers(expected),
                    state_tol("factorsTol"),
                );
            }
        }
    }
    println!("{outputs} outputs, {errors} errors, {states} fitted states checked");
    assert!(outputs >= 45 && errors >= 12 && states >= 25);
}

#[test]
fn pqn_is_refitted_on_each_training_fold() {
    let all = fixture("scalers_patworks.json");
    for c in all.get_ci("crossValidation").unwrap().as_array().unwrap() {
        let x = matrix(c.get_ci("X").unwrap());
        let folds = indices(c.get_ci("folds").unwrap());
        let steps = c.get_ci("steps").unwrap().as_array().unwrap();
        let step = Step::from_json(&steps[0]).unwrap();
        for (k, reference) in c
            .get_ci("foldReferences")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            let train: Vec<usize> = (0..x.rows).filter(|&i| folds[i] != k).collect();
            let fitted = step.fit(&x.select_rows(&train), None).unwrap();
            let Some(Fit::Pqn {
                reference: actual, ..
            }) = fitted.scaler_fit()
            else {
                panic!("PQN fit")
            };
            close(
                &format!("fold {k} reference"),
                actual,
                &numbers(reference),
                1e-15,
            );
        }
        assert!(!step.is_rowwise(), "PQN learns its reference: not row-wise");
    }
}

#[test]
fn group_center_matches_patworks_cases() {
    let all = fixture("scalers_patworks.json");
    for c in all.get_ci("groupCenter").unwrap().as_array().unwrap() {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let template = GroupCenter::from_json(c.get_ci("options").unwrap()).unwrap();
        let x = matrix(c.get_ci("X").unwrap());
        let labels = GroupLabels::from_json(c.get_ci("groups").unwrap()).unwrap();
        if let Some(folds) = c.get_ci("folds") {
            let folds = indices(folds);
            let means = c.get_ci("foldMeans").unwrap().as_array().unwrap();
            for (k, expected) in means.iter().enumerate() {
                let train: Vec<usize> = (0..x.rows).filter(|&i| folds[i] != k).collect();
                let fitted = template
                    .fit(&x.select_rows(&train), &labels.select(&train))
                    .unwrap();
                close(
                    &format!("{name} fold {k}"),
                    &fitted.group_means.data,
                    &matrix(expected).data,
                    1e-15,
                );
            }
            continue;
        }
        let fitted = template.fit(&x, &labels).unwrap();
        let query = matrix(c.get_ci("query").unwrap());
        let query_labels = match c.get_ci("queryGroups") {
            None | Some(Value::Null) => None,
            Some(v) => Some(GroupLabels::from_json(v).unwrap()),
        };
        let out = fitted.transform(&query, query_labels.as_ref());
        if let Some(id) = c.get_ci("error") {
            assert_eq!(out.unwrap_err().id, id.as_str().unwrap(), "{name}");
            continue;
        }
        let out = out.unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let tol = number(c.get_ci("absTol").unwrap());
        close(name, &out.data, &matrix(c.get_ci("Y").unwrap()).data, tol);
        let back = fitted
            .inverse_transform(&out, query_labels.as_ref())
            .unwrap();
        close(&format!("{name} inverse"), &back.data, &query.data, 1e-12);
        if let Some(state) = c.get_ci("state") {
            close(
                &format!("{name} centroid"),
                &fitted.centroid,
                &numbers(state.get_ci("centroid").unwrap()),
                1e-15,
            );
            close(
                &format!("{name} scale"),
                &fitted.scale,
                &numbers(state.get_ci("scale").unwrap()),
                number(state.get_ci("scaleTol").unwrap()),
            );
        }
    }
}

#[test]
fn imputer_matches_patworks_cases() {
    let all = fixture("scalers_patworks.json");
    for c in all.get_ci("imputer").unwrap().as_array().unwrap() {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let options = ImputerOptions::from_json(c.get_ci("options").unwrap()).unwrap();
        let x = matrix(c.get_ci("X").unwrap());
        let axis = c.get_ci("axis").map(numbers);
        let fitted = FittedImputer::fit(&options, &x, axis.as_deref());
        let error = c.get_ci("error").and_then(Value::as_str);
        let fitted = match (fitted, error) {
            (Err(e), Some(id)) => {
                assert_eq!(e.id, id, "{name}");
                continue;
            }
            (fitted, _) => fitted.unwrap_or_else(|e| panic!("{name}: {e:?}")),
        };
        let query = matrix(c.get_ci("query").unwrap());
        let out = fitted.transform(&query, axis.as_deref());
        if let Some(id) = error {
            assert_eq!(out.unwrap_err().id, id, "{name}");
            continue;
        }
        let out = out.unwrap_or_else(|e| panic!("{name}: {e:?}"));
        close(
            name,
            &out.data,
            &matrix(c.get_ci("Y").unwrap()).data,
            number(c.get_ci("absTol").unwrap()),
        );
        if let Some(statistics) = c.get_ci("statistics") {
            close(
                &format!("{name} statistics"),
                &fitted.statistics,
                &numbers(statistics),
                0.0,
            );
        }
    }
}

fn row_map(v: Option<&Value>) -> Vec<(usize, &Value)> {
    v.map_or_else(Vec::new, |v| {
        v.members()
            .iter()
            .map(|(k, v)| (k.parse::<usize>().unwrap(), v))
            .collect()
    })
}

#[test]
fn normalization_reports_match_patworks_cases() {
    use patworks_core::pipeline::Preprocessing;
    let all = fixture("scalers_patworks.json");
    let cases = all.get_ci("reports").unwrap().as_array().unwrap();
    for c in cases {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let steps = Preprocessing::from_json(c.get_ci("steps").unwrap()).unwrap();
        let step = c.get_ci("step").map_or(0, |s| number(s) as usize);
        let fit = matrix(c.get_ci("fit").unwrap());
        let x = matrix(c.get_ci("X").unwrap());
        let axis = c.get_ci("axis").map(numbers);
        let options = c.get_ci("options");
        let limits =
            options
                .and_then(|o| o.get_ci("absDivisorLimits"))
                .map_or([0.0, f64::INFINITY], |l| {
                    let l = numbers(l);
                    [l[0], if l[1].is_nan() { f64::INFINITY } else { l[1] }]
                });
        let result =
            normalization::report_for_steps(&steps, &fit, None, step, &x, axis.as_deref(), limits);
        if let Some(id) = c.get_ci("error").and_then(Value::as_str) {
            // Scan ids are checked by the JavaScript API.
            if id == "patworks:preprocessing:NormalizationIDs" {
                continue;
            }
            assert_eq!(result.unwrap_err().id, id, "{name}");
            continue;
        }
        let (report, _, _) = result.unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let e = c.get_ci("expect").unwrap();
        let tol = number(c.get_ci("absTol").unwrap());
        let picked = |key: &str, rows_key: &str, values: &[f64]| -> (Vec<f64>, Vec<f64>) {
            let expected = numbers(e.get_ci(key).unwrap());
            let rows: Vec<usize> = e
                .get_ci(rows_key)
                .map_or_else(|| (0..expected.len()).collect(), indices);
            (
                rows.iter().map(|&i| values[i]).collect(),
                rows.iter().map(|&i| expected[i]).collect(),
            )
        };
        if e.get_ci("divisor").is_some() {
            let (a, b) = picked("divisor", "divisorRows", &report.divisor);
            close(&format!("{name} divisor"), &a, &b, tol);
        }
        if e.get_ci("rawDivisor").is_some() {
            let (a, b) = picked("rawDivisor", "rawDivisorRows", &report.raw_divisor);
            let t = e.get_ci("rawDivisorTol").map_or(tol, number);
            close(&format!("{name} raw divisor"), &a, &b, t);
        }
        if let Some(review) = e.get_ci("needsReview") {
            let want: Vec<bool> = review
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_bool().unwrap())
                .collect();
            assert_eq!(report.needs_review(), want, "{name} needsReview");
        }
        if let Some(sets) = e.get_ci("bandSet") {
            let want: Vec<usize> = indices(sets);
            assert_eq!(report.band_set, want, "{name} bandSet");
        }
        if let Some(sets) = e.get_ci("bandSetIndices") {
            let want: Vec<Vec<usize>> = sets.as_array().unwrap().iter().map(indices).collect();
            let got: Vec<Vec<usize>> = report.band_sets.iter().map(|b| b.indices.clone()).collect();
            assert_eq!(got, want, "{name} band sets");
        }
        if let Some(sets) = e.get_ci("bandSetWeights") {
            let want: Vec<Vec<f64>> = sets.as_array().unwrap().iter().map(numbers).collect();
            let got: Vec<Vec<f64>> = report
                .band_sets
                .iter()
                .map(|b| b.weights.clone().unwrap())
                .collect();
            assert_eq!(got, want, "{name} band-set weights");
        }
        if let Some(scans) = e.get_ci("scanBandIndices") {
            for (i, want) in scans.as_array().unwrap().iter().enumerate() {
                assert_eq!(
                    report.band_sets[report.band_set[i] - 1].indices,
                    indices(want),
                    "{name} scan {i}"
                );
            }
        }
        for (i, action) in row_map(e.get_ci("action")) {
            assert_eq!(
                report.action[i],
                action.as_str().unwrap(),
                "{name} action {i}"
            );
        }
        for (i, text) in row_map(e.get_ci("reasonContains")) {
            assert!(
                report.reason[i].contains(text.as_str().unwrap()),
                "{name} reason {i}"
            );
        }
        for i in e.get_ci("rowsEqualInput").map_or_else(Vec::new, indices) {
            assert_eq!(report.y.row(i), x.row(i), "{name} row {i}");
        }
        for i in e.get_ci("rowsNaN").map_or_else(Vec::new, indices) {
            assert!(report.y.row(i).iter().all(|v| v.is_nan()), "{name} row {i}");
        }
        for (i, values) in row_map(e.get_ci("Yrows")) {
            close(
                &format!("{name} Y row {i}"),
                report.y.row(i),
                &numbers(values),
                tol,
            );
        }
        if let Some(y) = e.get_ci("Y") {
            close(&format!("{name} Y"), &report.y.data, &matrix(y).data, tol);
        }
        // The chain's own transform (a one-step chain fitted without
        // transforming its calibration rows, as PATworks' fit).
        let transform = |x: &Mat| match steps.steps.as_slice() {
            [only] => only.fit(&fit, None).unwrap().transform(x),
            _ => steps.fit_transform(&fit, None).unwrap().0.transform(x),
        };
        if e.get_ci("sameAsTransform").is_some() {
            let y = transform(&x).unwrap();
            close(&format!("{name} = transform"), &report.y.data, &y.data, tol);
        }
        if let Some(id) = e.get_ci("transformError") {
            assert_eq!(
                transform(&x).unwrap_err().id,
                id.as_str().unwrap(),
                "{name}"
            );
        }
        if let Some(k) = e.get_ci("rowAlone") {
            let k = number(k) as usize;
            let one = x.select_rows(&[k]);
            let (alone, _, _) =
                normalization::report_for_steps(&steps, &fit, None, step, &one, None, limits)
                    .unwrap();
            close(
                &format!("{name} row alone"),
                &alone.divisor,
                &report.divisor[k..=k],
                tol,
            );
        }
    }
}

// ---------------------------------------------------------------- independent reference

/// Beer: calibration rows (all 40) and the first five test rows, variables
/// 300..360, with their axis; and the full calibration rows and responses.
struct Beer {
    cal: Mat,
    test: Mat,
    axis: Vec<f64>,
    full: Mat,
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
    let test = part("test");
    Beer {
        cal: window(&full, 40),
        test: window(&test, 5),
        axis: numbers(json.get_ci("axis").unwrap())[300..360].to_vec(),
        y: numbers(json.get_ci("calibration").unwrap().get_ci("y").unwrap()),
        full,
    }
}

/// `|a - e| <= 1e-12 max(1, |e|)` (see the fixture's `tolerance`).
fn close_scaled(what: &str, actual: &[f64], expected: &[f64]) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        if e.is_nan() {
            assert!(a.is_nan(), "{what}[{k}]: {a}, expected NaN");
        } else {
            let tol = 1e-12 * e.abs().max(1.0);
            assert!((a - e).abs() <= tol, "{what}[{k}]: {a} vs {e}");
        }
    }
}

/// The calibration and test windows with a case's `columns` replaced
/// (`{ "j": { fit, test } }`).
fn with_columns(c: &Value, b: &Beer) -> (Mat, Mat) {
    let (mut cal, mut test) = (b.cal.clone(), b.test.clone());
    if let Some(Value::Object(columns)) = c.get_ci("columns") {
        for (j, v) in columns {
            let j: usize = j.parse().unwrap();
            for (m, part) in [(&mut cal, "fit"), (&mut test, "test")] {
                for (i, x) in numbers(v.get_ci(part).unwrap()).into_iter().enumerate() {
                    m.row_mut(i)[j] = x;
                }
            }
        }
    }
    (cal, test)
}

#[test]
fn steps_match_the_independent_reference() {
    let all = fixture("scalers_reference.json");
    let b = beer();
    let cases = all.get_ci("steps").unwrap().as_array().unwrap();
    assert!(cases.len() >= 90);
    for c in cases {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let step = Step::from_json(c.get_ci("step").unwrap()).unwrap();
        let axis =
            (c.get_ci("axis").and_then(Value::as_bool) == Some(true)).then_some(b.axis.as_slice());
        let (cal, test) = with_columns(c, &b);
        let fitted = step
            .fit(&cal, axis)
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let out = fitted.transform(&test).unwrap();
        close_scaled(name, &out.data, &matrix(c.get_ci("expected").unwrap()).data);
    }
}

#[test]
fn reports_match_the_independent_reference() {
    use patworks_core::pipeline::Preprocessing;
    let all = fixture("scalers_reference.json");
    let b = beer();
    let x = matrix(all.get_ci("reportX").unwrap());
    for c in all.get_ci("reports").unwrap().as_array().unwrap() {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let steps = Preprocessing::from_json(c.get_ci("steps").unwrap()).unwrap();
        let limits = c
            .get_ci("absDivisorLimits")
            .map_or([0.0, f64::INFINITY], |l| {
                let l = numbers(l);
                [l[0], if l[1].is_nan() { f64::INFINITY } else { l[1] }]
            });
        // "beer": the window's nm axis; "index": 0..59 (no axis); absent: none.
        let index: Vec<f64> = (0..b.axis.len()).map(|j| j as f64).collect();
        let axis_of = |part: &str| match c
            .get_ci("axes")
            .and_then(|a| a.get_ci(part))
            .and_then(Value::as_str)
        {
            Some("beer") => Some(b.axis.as_slice()),
            Some("index") => Some(index.as_slice()),
            _ => None,
        };
        let at = c.get_ci("step").map_or(0, |v| number(v) as usize);
        let (report, _, _) = normalization::report_for_steps(
            &steps,
            &b.cal,
            axis_of("fit"),
            at,
            &x,
            axis_of("scans"),
            limits,
        )
        .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let reasons = c.get_ci("reason").unwrap().as_array().unwrap();
        let rows: Vec<usize> = c
            .get_ci("rows")
            .map_or_else(|| (0..x.rows).collect(), indices);
        let divisor = numbers(c.get_ci("divisor").unwrap());
        let raw = numbers(c.get_ci("rawDivisor").unwrap());
        let y = matrix(c.get_ci("Y").unwrap());
        let actions = c.get_ci("action").unwrap().as_array().unwrap();
        let review = c.get_ci("needsReview").unwrap().as_array().unwrap();
        let needs = report.needs_review();
        for &i in &rows {
            close_scaled(
                &format!("{name} divisor {i}"),
                &[report.divisor[i]],
                &[divisor[i]],
            );
            close_scaled(
                &format!("{name} raw {i}"),
                &[report.raw_divisor[i]],
                &[raw[i]],
            );
            close_scaled(&format!("{name} row {i}"), report.y.row(i), y.row(i));
            assert_eq!(
                report.action[i],
                actions[i].as_str().unwrap(),
                "{name} action {i}"
            );
            assert_eq!(Some(needs[i]), review[i].as_bool(), "{name} review {i}");
            if let Some(want) = reasons[i].as_str() {
                assert_eq!(report.reason[i], want, "{name} reason {i}");
            }
        }
        if let Some(sets) = c.get_ci("bandSetIndices") {
            let want: Vec<Vec<usize>> = sets.as_array().unwrap().iter().map(indices).collect();
            let got: Vec<Vec<usize>> = report.band_sets.iter().map(|s| s.indices.clone()).collect();
            assert_eq!(got, want, "{name} band sets");
        }
    }
}

/// The scans' axis is compared with a BandNormalizer's own Axis after the
/// steps before it; a real difference is still refused.
#[test]
fn report_axis_is_compared_after_the_prefix() {
    use patworks_core::pipeline::Preprocessing;
    let b = beer();
    let cut: Vec<f64> = b
        .axis
        .iter()
        .copied()
        .filter(|v| (1050.0..=1100.0).contains(v))
        .collect();
    let chain = |axis: &[f64]| {
        let list = |v: &[f64]| {
            v.iter()
                .map(|x| x.to_string())
                .collect::<Vec<_>>()
                .join(",")
        };
        Preprocessing::from_json(
            &Value::parse(&format!(
                r#"[{{"step":"RangeSelector","Start":1050,"End":1100,"PositionUnits":"axis"}},
                    {{"step":"BandNormalizer","Start":1060,"End":1080,"PositionUnits":"axis","Axis":[{}]}}]"#,
                list(axis)
            ))
            .unwrap(),
        )
        .unwrap()
    };
    let limits = [0.0, f64::INFINITY];
    let run = |steps: &Preprocessing, scans: &[f64]| {
        normalization::report_for_steps(
            steps,
            &b.cal,
            Some(&b.axis),
            1,
            &b.test,
            Some(scans),
            limits,
        )
    };
    let (ok, axis, _) = run(&chain(&cut), &b.axis).unwrap();
    assert_eq!(axis.as_deref(), Some(cut.as_slice()));
    assert!(ok.divisor.iter().all(|d| d.is_finite() && *d > 0.0));
    let shifted: Vec<f64> = b.axis.iter().map(|v| v + 0.5).collect();
    let err = run(&chain(&cut), &shifted).unwrap_err();
    assert_eq!(err.id, "patworks:preprocessing:NormalizationAxis");
    let short = run(&chain(&cut), &b.axis[1..]).unwrap_err();
    assert_eq!(short.id, "patworks:preprocessing:InvalidAxis");
}

#[test]
fn group_center_and_imputer_match_the_independent_reference() {
    let all = fixture("scalers_reference.json");
    let b = beer();
    for c in all.get_ci("groupCenter").unwrap().as_array().unwrap() {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let fitted = GroupCenter::from_json(c.get_ci("options").unwrap())
            .unwrap()
            .fit(
                &b.cal,
                &GroupLabels::from_json(c.get_ci("groups").unwrap()).unwrap(),
            )
            .unwrap();
        close_scaled(
            name,
            &fitted.group_means.data,
            &matrix(c.get_ci("groupMeans").unwrap()).data,
        );
        close_scaled(name, &fitted.scale, &numbers(c.get_ci("scale").unwrap()));
        let labels = GroupLabels::from_json(c.get_ci("testGroups").unwrap()).unwrap();
        let out = fitted.transform(&b.test, Some(&labels)).unwrap();
        close_scaled(name, &out.data, &matrix(c.get_ci("expected").unwrap()).data);
    }
    for c in all.get_ci("imputer").unwrap().as_array().unwrap() {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let options = ImputerOptions::from_json(c.get_ci("options").unwrap()).unwrap();
        let axis =
            (c.get_ci("axis").and_then(Value::as_bool) == Some(true)).then_some(b.axis.as_slice());
        let fitted = FittedImputer::fit(&options, &matrix(c.get_ci("fit").unwrap()), axis).unwrap();
        if let Some(stats) = c.get_ci("statistics") {
            close_scaled(name, &fitted.statistics, &numbers(stats));
        }
        let out = fitted
            .transform(&matrix(c.get_ci("test").unwrap()), axis)
            .unwrap();
        close_scaled(name, &out.data, &matrix(c.get_ci("expected").unwrap()).data);
    }
}

#[test]
fn cross_validation_refits_the_scalers_in_each_fold() {
    use patworks_core::cv::CvModel;
    use patworks_core::pipeline::{cross_validate_pipeline, Preprocessing};
    let all = fixture("scalers_reference.json");
    let b = beer();
    let folds: Vec<usize> = (0..b.full.rows).map(|i| i % 5).collect();
    for c in all.get_ci("crossValidation").unwrap().as_array().unwrap() {
        let name = c.get_ci("name").unwrap().as_str().unwrap();
        let steps = Preprocessing::from_json(c.get_ci("steps").unwrap()).unwrap();
        let cv = cross_validate_pipeline(
            &b.full,
            &b.y,
            None,
            &steps,
            &folds,
            &CvModel::Pls { scale: false },
            5,
        )
        .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        for (a, (got, want)) in cv
            .rmsecv
            .iter()
            .zip(numbers(c.get_ci("rmsecv").unwrap()))
            .enumerate()
        {
            assert!(
                (got - want).abs() <= 1e-9 * want,
                "{name} {} LV: {got} vs {want}",
                a + 1
            );
        }
    }
}
