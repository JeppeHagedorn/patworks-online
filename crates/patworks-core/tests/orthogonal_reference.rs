//! The orthogonal filters (OSC, OPLSFilter, DirectOrthogonalization, EPO,
//! GLSW) against two references:
//!
//! - `orthogonal_patworks.json` (tools/extract_orthogonal_fixtures.py): every
//!   "projection_*" case of PATworks' upstream_reference.json, held to
//!   ReferenceTest.m's tolerances (AbsTol per case, RelTol 1e-8; the two
//!   Wold cases by the fit's own deflation, as ReferenceTest does), and the
//!   hand cases of ProjectionTest.m, GLSWExpansionTest.m,
//!   AuditNumericsFixesTest.m, CoreReviewFixesTest.m, ApiAliasTest.m and
//!   NativeReviewContractsTest.m with the tests' own tolerances, errors and
//!   warnings.
//! - `orthogonal_reference.json` (tools/make_orthogonal_reference.py): an
//!   independent NumPy implementation of each filter from its published
//!   definition with PATworks' choices, on beer and synthetic nuisance data,
//!   and cross-validations of filter + PLS pipelines with the filters
//!   refitted on every training fold.
//!
//! Also here: the cross-validation contract (CrossValidationTest's
//! forwardsObservedTrainingResponsesToSupervisedOSC): a chain's
//! cross-validation equals fitting it on each fold's training rows and
//! predicting the held-out rows, and the held-out rows' responses never
//! reach a fit.

mod common;

use common::{assert_close, flat, load, matrix};
use patworks_core::json::Value as CoreValue;
use patworks_core::orthogonal::{Filter, FittedFilter};
use patworks_core::supervised_pipeline::{cross_validate_chain_grouped, Chain};
use patworks_core::{CvModel, Mat, Pls};
use serde_json::Value;

fn core_json(value: &Value) -> CoreValue {
    CoreValue::parse(&value.to_string()).unwrap()
}

fn opt_matrix(value: &Value) -> Option<Mat> {
    (!value.is_null()).then(|| matrix(value))
}

fn groups(case: &Value) -> Option<Vec<usize>> {
    case.get("groups")
        .filter(|g| !g.is_null())
        .map(|g| flat(g).iter().map(|v| *v as usize).collect())
}

fn fit_case(case: &Value) -> patworks_core::Result<FittedFilter> {
    let filter = Filter::from_json(&core_json(&case["step"]))?;
    let x = matrix(&case["X"]);
    let y = opt_matrix(&case["Y"]);
    filter.fit(&x, y.as_ref(), groups(case).as_deref())
}

fn scale(m: &Mat, s: f64) -> Mat {
    Mat::new(m.rows, m.cols, m.data.iter().map(|v| v * s).collect()).unwrap()
}

#[test]
fn patworks_cases() {
    let fixture = load("orthogonal_patworks.json");
    let cases = fixture["cases"].as_array().unwrap();
    let by_name = |name: &str| cases.iter().find(|c| c["name"] == name).unwrap();
    let mut checked = 0;
    let mut worst_apply: Vec<(String, f64)> = Vec::new();
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let result = fit_case(case);
        if let Some(id) = case.get("error").and_then(Value::as_str) {
            assert_eq!(result.unwrap_err().id, id, "{name}");
            checked += 1;
            continue;
        }
        let fitted = result.unwrap_or_else(|e| panic!("{name}: {e}"));
        let x = matrix(&case["X"]);
        if let Some(id) = case.get("warning").and_then(Value::as_str) {
            assert!(
                fitted.warnings.iter().any(|w| w.id == id),
                "{name}: no warning {id}"
            );
        }
        for item in case
            .get("apply")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let input = matrix(&item["X"]);
            match item.get("error").and_then(Value::as_str) {
                Some(id) => assert_eq!(fitted.transform(&input).unwrap_err().id, id, "{name}"),
                None => {
                    let out = fitted.transform(&input).unwrap();
                    worst_apply.push((
                        name.to_string(),
                        assert_close(
                            name,
                            &out.data,
                            &flat(&item["expected"]),
                            item["absTol"].as_f64().unwrap(),
                            item["relTol"].as_f64().unwrap(),
                        ),
                    ));
                }
            }
        }
        if let Some(props) = case.get("properties").and_then(Value::as_object) {
            for (key, value) in props {
                match key.as_str() {
                    "numRemoved" => assert_eq!(
                        fitted.weights.len() as f64,
                        value.as_f64().unwrap(),
                        "{name}"
                    ),
                    "numIterations" => assert_eq!(
                        fitted
                            .num_iterations
                            .iter()
                            .map(|k| *k as f64)
                            .collect::<Vec<_>>(),
                        flat(value),
                        "{name}"
                    ),
                    other => {
                        let actual = match other {
                            "retainedVarianceRatio" => {
                                vec![fitted.retained_variance_ratio.unwrap()]
                            }
                            "removedVarianceRatio" => {
                                vec![fitted.removed_variance_ratio().unwrap()]
                            }
                            "eigenvalues" => fitted.eigenvalues.clone(),
                            "offset" => fitted.offset.clone(),
                            "meanX" => fitted.mean_x.clone(),
                            _ => panic!("{name}: unknown property {other}"),
                        };
                        assert_close(
                            &format!("{name} {other}"),
                            &actual,
                            &flat(&value[0]),
                            value[1].as_f64().unwrap(),
                            0.0,
                        );
                    }
                }
            }
        }
        if let Some(d) = case.get("deflation") {
            // transform(fit(X), X) == Xc - Scores * Loadings' + mean, and
            // Xc * Weights(:, 1) == Scores(:, 1).
            let out = fitted.transform(&x).unwrap();
            let mut expected = x.clone();
            for i in 0..x.rows {
                for j in 0..x.cols {
                    let removed: f64 = fitted
                        .scores
                        .iter()
                        .zip(&fitted.loadings)
                        .map(|(t, p)| t[i] * p[j])
                        .sum();
                    expected.data[i * x.cols + j] -= removed;
                }
            }
            assert_close(
                name,
                &out.data,
                &expected.data,
                d["absTol"].as_f64().unwrap(),
                0.0,
            );
            if let Some(tol) = d["scoresTol"].as_f64() {
                let t1 = &fitted.scores[0];
                let w1 = &fitted.weights[0];
                let t: Vec<f64> = (0..x.rows)
                    .map(|i| {
                        (0..x.cols)
                            .map(|j| (x.get(i, j) - fitted.mean_x[j]) * w1[j])
                            .sum()
                    })
                    .collect();
                let norm = t1.iter().map(|v| v * v).sum::<f64>().sqrt();
                assert_close(name, &t, t1, tol * norm, 0.0);
            }
        }
        if let Some(tol) = case.get("keepsCovariance").and_then(Value::as_f64) {
            let y = flat(&case["Y"]);
            let my = y.iter().sum::<f64>() / y.len() as f64;
            let yc: Vec<f64> = y.iter().map(|v| v - my).collect();
            let out = fitted.transform(&x).unwrap();
            let cov = |m: &Mat| -> Vec<f64> {
                (0..m.cols)
                    .map(|j| {
                        (0..m.rows)
                            .map(|i| (m.get(i, j) - fitted.mean_x[j]) * yc[i])
                            .sum()
                    })
                    .collect()
            };
            let before = cov(&x);
            let norm = before.iter().map(|v| v * v).sum::<f64>().sqrt();
            assert_close(name, &cov(&out), &before, tol * norm, 0.0);
            let yn = yc.iter().map(|v| v * v).sum::<f64>().sqrt();
            let tn = fitted
                .scores
                .iter()
                .flatten()
                .map(|v| v * v)
                .sum::<f64>()
                .sqrt();
            for t in &fitted.scores {
                let ty: f64 = t.iter().zip(&yc).map(|(a, b)| a * b).sum();
                assert!(ty.abs() <= tol * tn * yn, "{name}: scores'y = {ty}");
            }
        }
        if let Some(tol) = case.get("restoresMean").and_then(Value::as_f64) {
            let out = fitted.transform(&x).unwrap();
            assert_close(name, &out.column_means(), &x.column_means(), tol, 0.0);
        }
        if let Some(r) = case.get("rowIndependent") {
            let probe = matrix(&r["X"]);
            let batch = fitted.transform(&probe).unwrap();
            assert!(batch.is_finite(), "{name}");
            let single = fitted.transform(&probe.select_rows(&[0])).unwrap();
            assert_close(
                name,
                &single.data,
                batch.row(0),
                r["absTol"].as_f64().unwrap(),
                0.0,
            );
        }
        if let Some(s) = case.get("sameAs") {
            let other = fit_case(by_name(s["case"].as_str().unwrap())).unwrap();
            let probe = matrix(&s["X"]);
            assert_close(
                name,
                &fitted.transform(&probe).unwrap().data,
                &other.transform(&probe).unwrap().data,
                s["absTol"].as_f64().unwrap(),
                0.0,
            );
        }
        if let Some(s) = case.get("scaled") {
            let k = s["scale"].as_f64().unwrap();
            let probe = matrix(&s["X"]);
            let filter = Filter::from_json(&core_json(&case["step"])).unwrap();
            let y = opt_matrix(&case["Y"]);
            let small = filter.fit(&scale(&x, k), y.as_ref(), None).unwrap();
            let expected = scale(&fitted.transform(&probe).unwrap(), k);
            assert_close(
                name,
                &small.transform(&scale(&probe, k)).unwrap().data,
                &expected.data,
                s["absTol"].as_f64().unwrap(),
                s["relTol"].as_f64().unwrap(),
            );
        }
        if let Some(c) = case.get("chain") {
            let chain = Chain::from_json(&core_json(&c["steps"])).unwrap();
            let y = flat(&case["Y"]);
            let (fit, _) = chain.fit_transform(&matrix(&c["X"]), &y, None).unwrap();
            let tol = c["absTol"].as_f64().unwrap();
            assert_close(
                name,
                &fit.transform(&matrix(&c["probe"])).unwrap().data,
                &fitted.transform(&matrix(&c["directProbe"])).unwrap().data,
                tol,
                0.0,
            );
        }
        checked += 1;
    }
    assert_eq!(checked, cases.len());
    assert!(checked >= 80, "{checked} cases");
    let worst = worst_apply
        .iter()
        .fold(("", 0.0f64), |w, (n, d)| if *d > w.1 { (n, *d) } else { w });
    println!(
        "{checked} PATworks cases, {} transform comparisons; largest difference {:.1e} ({})",
        worst_apply.len(),
        worst.1,
        worst.0
    );
}

// ------------------------------------------------------------------ the cross-validation contract

/// A small calibration with structured variation unrelated to y.
fn synthetic(n: usize, p: usize) -> (Mat, Vec<f64>) {
    let mut x = Mat::zeros(n, p);
    let mut y = vec![0.0; n];
    for (i, yi) in y.iter_mut().enumerate() {
        let a = (0.7 * i as f64).sin();
        let b = (1.3 * i as f64 + 0.4).cos() * 3.0;
        *yi = a + 0.05 * (2.9 * i as f64).cos();
        for j in 0..p {
            let t = j as f64 / p as f64;
            x.data[i * p + j] = a * (-((t - 0.3) / 0.1).powi(2)).exp()
                + b * (-((t - 0.6) / 0.2).powi(2)).exp()
                + 0.01 * ((i * 7 + j * 3) as f64).sin();
        }
    }
    (x, y)
}

fn manual_cv(
    chain: &Chain,
    x: &Mat,
    y: &[f64],
    groups: Option<&[usize]>,
    folds: &[usize],
    components: usize,
) -> Vec<f64> {
    let mut predictions = vec![f64::NAN; x.rows];
    for k in 0..=*folds.iter().max().unwrap() {
        let train: Vec<usize> = (0..x.rows).filter(|&i| folds[i] != k).collect();
        let test: Vec<usize> = (0..x.rows).filter(|&i| folds[i] == k).collect();
        let y_train: Vec<f64> = train.iter().map(|&i| y[i]).collect();
        let g_train: Option<Vec<usize>> = groups.map(|g| train.iter().map(|&i| g[i]).collect());
        let (fitted, out) = chain
            .fit_transform_grouped(&x.select_rows(&train), &y_train, None, g_train.as_deref())
            .unwrap();
        let model = Pls::fit(&out, &y_train, components, false).unwrap();
        let test_out = fitted.transform(&x.select_rows(&test)).unwrap();
        let p = model.predict_with(&test_out, components).unwrap();
        for (r, i) in test.iter().enumerate() {
            predictions[*i] = p[r];
        }
    }
    predictions
}

#[test]
fn cross_validation_refits_every_filter_on_the_training_rows_alone() {
    let (x, y) = synthetic(24, 30);
    let folds: Vec<usize> = (0..24).map(|i| i % 4).collect();
    let groups: Vec<usize> = (0..24).map(|i| i / 2).collect();
    let external: Vec<Vec<f64>> = (0..6)
        .map(|r| {
            (0..30)
                .map(|j| ((r * 30 + j) as f64 * 0.37).sin())
                .collect()
        })
        .collect();
    let ext = serde_json::to_string(&external).unwrap();
    for steps in [
        r#"[{"step":"OSC","NumComponents":1,"Method":"fearn"}]"#.to_string(),
        r#"[{"step":"SNV"},{"step":"OSC","NumComponents":2}]"#.to_string(),
        r#"[{"step":"OSC","NumComponents":1,"Method":"sjoblom"}]"#.to_string(),
        r#"[{"step":"MeanCenter"},{"step":"OPLSFilter","NumComponents":2}]"#.to_string(),
        r#"[{"step":"DirectOrthogonalization","NumComponents":2}]"#.to_string(),
        format!(r#"[{{"step":"EPO","NumComponents":2,"XExternal":{ext}}}]"#),
        format!(r#"[{{"step":"GLSW","Alpha":0.1,"XExternal":{ext}}}]"#),
        r#"[{"step":"GLSW","Alpha":0.1,"Mode":"grouped"}]"#.to_string(),
        r#"[{"step":"IndexSelector","Features":[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20]},{"step":"OSC","NumComponents":1},{"step":"FoldPLSSelector","TopK":12},{"step":"OPLSFilter"}]"#.to_string(),
    ] {
        let chain = Chain::from_json(&CoreValue::parse(&steps).unwrap()).unwrap();
        let cv = cross_validate_chain_grouped(
            &x,
            &y,
            None,
            Some(&groups),
            &chain,
            &folds,
            &CvModel::Pls { scale: false },
            3,
        )
        .unwrap();
        let manual = manual_cv(&chain, &x, &y, Some(&groups), &folds, 3);
        let n = x.rows;
        let oof = &cv.out_of_fold_predictions.data[2 * n..3 * n];
        assert_close(&steps, oof, &manual, 1e-10, 0.0);
        // The held-out rows' responses never reach a fit: changing them
        // leaves their out-of-fold predictions as they were.
        for k in 0..4 {
            let mut shifted = y.clone();
            for i in (0..n).filter(|&i| folds[i] == k) {
                shifted[i] += 100.0 * (i as f64 + 1.0);
            }
            let again = cross_validate_chain_grouped(
                &x,
                &shifted,
                None,
                Some(&groups),
                &chain,
                &folds,
                &CvModel::Pls { scale: false },
                3,
            )
            .unwrap();
            for i in (0..n).filter(|&i| folds[i] == k) {
                for a in 0..3 {
                    assert_eq!(
                        again.out_of_fold_predictions.data[a * n + i].to_bits(),
                        cv.out_of_fold_predictions.data[a * n + i].to_bits(),
                        "{steps}: row {i}"
                    );
                }
            }
        }
    }
}

#[test]
fn chain_reports_filters_and_cuts_external_spectra() {
    let (x, y) = synthetic(12, 10);
    let external: Vec<Vec<f64>> = (0..4)
        .map(|r| (0..10).map(|j| ((r * 10 + j) as f64).cos()).collect())
        .collect();
    let reference: Vec<Vec<f64>> = (0..4)
        .map(|r| (0..10).map(|j| ((r * 10 + j) as f64 * 0.5).sin()).collect())
        .collect();
    let steps = format!(
        r#"[{{"step":"RangeSelector","Start":2,"End":8,"PositionUnits":"index"}},{{"step":"GLSW","Mode":"paired","XExternal":{},"XReference":{}}},{{"step":"OSC","NumComponents":1}}]"#,
        serde_json::to_string(&external).unwrap(),
        serde_json::to_string(&reference).unwrap()
    );
    let chain = Chain::from_json(&CoreValue::parse(&steps).unwrap()).unwrap();
    let (fitted, out) = chain.fit_transform(&x, &y, None).unwrap();
    assert_eq!(fitted.filters.len(), 2);
    assert_eq!(fitted.filters[0].fitted.kind, "GLSW");
    assert_eq!(fitted.filters[0].input_columns, (2..8).collect::<Vec<_>>());
    assert_eq!(out.cols, 6);
    // Fitted directly on the selected columns of everything:
    let cut = |m: &[Vec<f64>]| -> Vec<Vec<f64>> { m.iter().map(|r| r[2..8].to_vec()).collect() };
    let direct = format!(
        r#"{{"step":"GLSW","Mode":"paired","XExternal":{},"XReference":{}}}"#,
        serde_json::to_string(&cut(&external)).unwrap(),
        serde_json::to_string(&cut(&reference)).unwrap()
    );
    let glsw = Filter::from_json(&CoreValue::parse(&direct).unwrap()).unwrap();
    let narrow = Mat::from_columns(12, &(2..8).map(|j| x.column(j)).collect::<Vec<_>>());
    let g = glsw.fit(&narrow, None, None).unwrap();
    assert_close(
        "paired GLSW after a selection",
        &fitted.filters[0].fitted.weights.concat(),
        &g.weights.concat(),
        1e-13,
        0.0,
    );
    // Resolved options round-trip.
    let again = Chain::from_json(&chain.to_json()).unwrap();
    assert_eq!(again, chain);
    // GLSW grouped without XExternal needs the rows' groups.
    let grouped =
        Chain::from_json(&CoreValue::parse(r#"[{"step":"GLSW","Mode":"grouped"}]"#).unwrap())
            .unwrap();
    assert_eq!(
        grouped.fit_transform(&x, &y, None).unwrap_err().id,
        "patworks:preprocessing:GroupIDsRequired"
    );
}

// ------------------------------------------------------------------ the NumPy reference

struct Beer {
    cal: Mat,
    y: Vec<f64>,
    test: Mat,
    y_test: Vec<f64>,
}

fn beer() -> Beer {
    let b = common::load_beer();
    Beer {
        cal: matrix(&b["calibration"]["X"]),
        y: flat(&b["calibration"]["y"]),
        test: matrix(&b["test"]["X"]),
        y_test: flat(&b["test"]["y"]),
    }
}

/// The reference's named inputs: the simulated temperature effect.
struct Nuisance {
    external: Vec<Vec<f64>>,
    labels: Vec<String>,
    external_plus: Vec<Vec<f64>>,
    labels_plus: Vec<String>,
    target: Vec<Vec<f64>>,
    reference: Vec<Vec<f64>>,
    warm_test: Mat,
}

fn nuisance(r: &Value, b: &Beer) -> Nuisance {
    let t = &r["temperature"];
    let shapes = matrix(&t["shapes"]);
    let warm = |row: &[f64], tau: f64| -> Vec<f64> {
        (0..row.len())
            .map(|j| {
                row[j]
                    + tau * shapes.get(0, j)
                    + tau * tau * shapes.get(1, j)
                    + tau * shapes.get(2, j)
            })
            .collect()
    };
    let chosen: Vec<usize> = flat(&t["chosen"]).iter().map(|v| *v as usize).collect();
    let taus = flat(&t["taus"]);
    let mut external = Vec::new();
    let mut labels = Vec::new();
    for &i in &chosen {
        for &tau in &taus {
            external.push(warm(b.cal.row(i), tau));
            labels.push(format!("C{}", i + 1));
        }
    }
    let target_taus = flat(&t["targetTaus"]);
    let target = chosen
        .iter()
        .zip(&target_taus)
        .map(|(&i, &tau)| warm(b.cal.row(i), tau))
        .collect();
    let reference = chosen.iter().map(|&i| warm(b.cal.row(i), -1.0)).collect();
    let single = &r["singleton"];
    let row = single["row"].as_u64().unwrap() as usize;
    let mut external_plus = external.clone();
    external_plus.push(warm(b.cal.row(row), single["tau"].as_f64().unwrap()));
    let mut labels_plus = labels.clone();
    labels_plus.push(format!("C{}", row + 1));
    let test_taus = flat(&t["testTaus"]);
    let mut warm_test = b.test.clone();
    for (i, tau) in test_taus.iter().enumerate() {
        let row = warm(b.test.row(i), *tau);
        warm_test.row_mut(i).copy_from_slice(&row);
    }
    Nuisance {
        external,
        labels,
        external_plus,
        labels_plus,
        target,
        reference,
        warm_test,
    }
}

/// A reference step with its named inputs ("external", ...) filled in.
fn resolve(step: &Value, n: &Nuisance) -> String {
    let mut step = step.clone();
    for (_, value) in step.as_object_mut().unwrap().iter_mut() {
        let named = match value.as_str() {
            Some("external") => Some(serde_json::to_value(&n.external).unwrap()),
            Some("externalLabels") => Some(serde_json::to_value(&n.labels).unwrap()),
            Some("externalPlus") => Some(serde_json::to_value(&n.external_plus).unwrap()),
            Some("externalLabelsPlus") => Some(serde_json::to_value(&n.labels_plus).unwrap()),
            Some("target") => Some(serde_json::to_value(&n.target).unwrap()),
            Some("reference") => Some(serde_json::to_value(&n.reference).unwrap()),
            _ => None,
        };
        if let Some(v) = named {
            *value = v;
        }
    }
    step.to_string()
}

fn stack(a: &Mat, b: &Mat) -> Mat {
    let mut data = a.data.clone();
    data.extend_from_slice(&b.data);
    Mat::new(a.rows + b.rows, a.cols, data).unwrap()
}

#[test]
fn numpy_reference() {
    let r = load("orthogonal_reference.json");
    let b = beer();
    let n = nuisance(&r, &b);
    let projection = matrix(&r["projection"]);
    let all = stack(&b.cal, &b.test);
    let ycol = Mat::new(b.y.len(), 1, b.y.clone()).unwrap();
    let mut worst = (0.0f64, String::new());
    for case in r["filters"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let filter =
            Filter::from_json(&CoreValue::parse(&resolve(&case["step"], &n)).unwrap()).unwrap();
        let fitted = filter.fit(&b.cal, Some(&ycol), None).unwrap();
        // Spectra of order 1 (absorbance): 1e-9 absolute leaves room for the
        // SVDs (LAPACK against one-sided Jacobi) and for pinv/eigh against
        // the port's formulas; the projections sum 926 such values times
        // N(0, 1) weights (sqrt(926) ~ 30).
        let first = fitted.transform(&b.test.select_rows(&[0])).unwrap();
        let last = fitted
            .transform(&b.test.select_rows(&[b.test.rows - 1]))
            .unwrap();
        let d1 = assert_close(name, &first.data, &flat(&case["testFirst"]), 1e-9, 0.0);
        let d2 = assert_close(name, &last.data, &flat(&case["testLast"]), 1e-9, 0.0);
        let out = fitted.transform(&all).unwrap();
        let mut projected = Vec::with_capacity(all.rows * 3);
        for i in 0..all.rows {
            for k in 0..3 {
                projected.push(
                    (0..all.cols)
                        .map(|j| out.get(i, j) * projection.get(j, k))
                        .sum(),
                );
            }
        }
        let d3 = assert_close(name, &projected, &flat(&case["projection"]), 3e-8, 0.0);
        for d in [d1, d2] {
            if d > worst.0 {
                worst = (d, name.to_string());
            }
        }
        let _ = d3;
        if let Some(v) = case.get("retainedVarianceRatio") {
            assert_close(
                name,
                &[fitted.retained_variance_ratio.unwrap()],
                &[v.as_f64().unwrap()],
                1e-10,
                0.0,
            );
        }
        if let Some(v) = case.get("numIterations") {
            let iterations: Vec<f64> = fitted.num_iterations.iter().map(|k| *k as f64).collect();
            assert_eq!(iterations, flat(v), "{name}");
        }
        if let Some(v) = case.get("eigenvalues") {
            let e = flat(v);
            let scale = e[0];
            assert_close(
                name,
                &fitted.eigenvalues[..e.len().min(fitted.eigenvalues.len())],
                &e[..e.len().min(fitted.eigenvalues.len())],
                1e-9 * scale,
                0.0,
            );
            let a = flat(&case["attenuations"]);
            assert_close(
                name,
                &fitted.attenuations[..a.len().min(fitted.attenuations.len())],
                &a[..a.len().min(fitted.attenuations.len())],
                1e-9,
                0.0,
            );
        }
        if let Some(rmsep) = case.get("warmRMSEP").and_then(Value::as_f64) {
            let filtered = fitted.transform(&b.cal).unwrap();
            let model = Pls::fit(&filtered, &b.y, 4, false).unwrap();
            let p = model
                .predict_with(&fitted.transform(&n.warm_test).unwrap(), 4)
                .unwrap();
            let actual = (p
                .iter()
                .zip(&b.y_test)
                .map(|(a, e)| (a - e).powi(2))
                .sum::<f64>()
                / p.len() as f64)
                .sqrt();
            assert_close(name, &[actual], &[rmsep], 1e-9, 0.0);
        }
    }
    println!(
        "filters: largest difference in the test rows {:.1e} ({})",
        worst.0, worst.1
    );
    // Exactly low-rank spectra on an offset: Wold's 1e-12 floor decides.
    let low = &r["lowRank"];
    let x = matrix(&low["X"]);
    let y = Mat::new(x.rows, 1, flat(&low["y"])).unwrap();
    let f = Filter::from_json(&core_json(&low["step"]))
        .unwrap()
        .fit(&x, Some(&y), None)
        .unwrap();
    let d = assert_close(
        "lowRank",
        &f.transform(&x).unwrap().data,
        &flat(&low["transformed"]),
        1e-9,
        0.0,
    );
    let iterations: Vec<f64> = f.num_iterations.iter().map(|k| *k as f64).collect();
    assert_eq!(iterations, flat(&low["numIterations"]));
    // The weights show the floor (the spectra do not): up to sign.
    for (k, expected) in low["weights"].as_array().unwrap().iter().enumerate() {
        let e = flat(expected);
        let w = &f.weights[k];
        let sign = if w.iter().zip(&e).map(|(a, b)| a * b).sum::<f64>() < 0.0 {
            -1.0
        } else {
            1.0
        };
        let w: Vec<f64> = w.iter().map(|v| sign * v).collect();
        assert_close("lowRank weights", &w, &e, 1e-9, 0.0);
    }
    println!(
        "lowRank Wold OSC: within {d:.1e} (singular value ratios {:?})",
        flat(&low["singularRatios"])
    );
    // Cross-validations.
    let reps = &r["replicates"];
    let groups_of = |labels: &[String]| -> Vec<usize> {
        let mut seen: Vec<&String> = Vec::new();
        labels
            .iter()
            .map(|l| {
                seen.iter().position(|s| *s == l).unwrap_or_else(|| {
                    seen.push(l);
                    seen.len() - 1
                })
            })
            .collect()
    };
    for case in r["crossValidations"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let steps: Vec<String> = case["steps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| resolve(s, &n))
            .collect();
        let chain = Chain::from_json(&CoreValue::parse(&format!("[{}]", steps.join(","))).unwrap())
            .unwrap();
        let (x, y, folds, groups): (Mat, Vec<f64>, Vec<usize>, Option<Vec<usize>>) =
            if case["data"] == "beer" {
                (
                    b.cal.clone(),
                    b.y.clone(),
                    (0..b.y.len()).map(|i| i % 5).collect(),
                    None,
                )
            } else {
                let labels: Vec<String> = reps["groups"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap().to_string())
                    .collect();
                (
                    matrix(&reps["X"]),
                    flat(&reps["y"]),
                    flat(&reps["folds"]).iter().map(|v| *v as usize).collect(),
                    Some(groups_of(&labels)),
                )
            };
        let count = case["components"].as_u64().unwrap() as usize;
        let cv = cross_validate_chain_grouped(
            &x,
            &y,
            None,
            groups.as_deref(),
            &chain,
            &folds,
            &CvModel::Pls { scale: false },
            count,
        )
        .unwrap();
        // RMSECV of order 1 (% Plato): rounding in PLS and the filters.
        let d = assert_close(name, &cv.rmsecv, &flat(&case["rmsecv"]), 1e-9, 0.0);
        let rows = x.rows;
        let p = assert_close(
            name,
            &cv.out_of_fold_predictions.data[3 * rows..4 * rows],
            &flat(&case["predictions"]),
            1e-8,
            0.0,
        );
        println!("{name}: RMSECV within {d:.1e}, predictions within {p:.1e}");
    }
}

// ------------------------------------------------------------------ contracts the fixtures cannot tell apart

fn filter(json: &str) -> Filter {
    Filter::from_json(&CoreValue::parse(json).unwrap()).unwrap()
}

fn column(v: &[f64]) -> Mat {
    Mat::new(v.len(), 1, v.to_vec()).unwrap()
}

/// Deterministic numbers in (-0.5, 0.5).
fn noise(rows: usize, cols: usize, seed: u64) -> Mat {
    let mut s = seed;
    let data = (0..rows * cols)
        .map(|_| {
            s = s
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (s >> 11) as f64 / (1u64 << 53) as f64 - 0.5
        })
        .collect();
    Mat::new(rows, cols, data).unwrap()
}

#[test]
fn opls_bound_is_rows_minus_one() {
    // n = 3, p = 5: min(n - 1, p) = 2 tells n from n - 1 (PATworks' own
    // case, 3 x 2, cannot).
    let x = noise(3, 5, 1);
    let y = column(&[1.0, 2.0, 4.0]);
    let three = filter(r#"{"step":"OPLSFilter","NumComponents":3}"#).fit(&x, Some(&y), None);
    assert_eq!(
        three.unwrap_err().id,
        "patworks:preprocessing:TooManyComponents"
    );
    // Two passes the bound (and then finds no second orthogonal direction
    // in three rows: ZeroNorm, not TooManyComponents).
    let two = filter(r#"{"step":"OPLSFilter","NumComponents":2}"#).fit(&x, Some(&y), None);
    assert_eq!(two.unwrap_err().id, "patworks:preprocessing:ZeroNorm");
    assert_eq!(
        filter(r#"{"step":"OPLSFilter","NumComponents":1}"#)
            .fit(&x, Some(&y), None)
            .unwrap()
            .weights
            .len(),
        1
    );
}

#[test]
fn fearn_beyond_the_rank_of_z_is_refused_naming_it() {
    // X 10 x 50, y from two columns: centred X has rank 9, Z rank 8.
    let x = noise(10, 50, 7);
    let y = column(
        &(0..10)
            .map(|i| 2.0 * x.get(i, 0) + x.get(i, 3))
            .collect::<Vec<_>>(),
    );
    let fearn = |k: usize| {
        filter(&format!(
            r#"{{"step":"OSC","Method":"fearn","NumComponents":{k}}}"#
        ))
        .fit(&x, Some(&y), None)
    };
    assert_eq!(fearn(8).unwrap().weights.len(), 8);
    for k in [9, 10] {
        let e = fearn(k).unwrap_err();
        assert_eq!(e.id, "patworks:preprocessing:TooManyComponents", "{k}");
        assert!(e.message.contains("finds 8 directions"), "{}", e.message);
    }
    assert!(fearn(11)
        .unwrap_err()
        .message
        .contains("min(number of samples, variables) = 10"));
}

/// Several responses: their units do not matter, and with as many of them as
/// variables no direction is left. PATworks loses the small one, and removes
/// rounding.
#[test]
fn fearn_of_several_responses_has_no_units_and_ends_where_none_is_left() {
    let x = noise(20, 9, 21);
    let e = noise(20, 3, 22);
    let responses = |unit: f64| {
        let mut y = Mat::zeros(20, 3);
        for i in 0..20 {
            for k in 0..3 {
                y.data[3 * i + k] = (5.0 + x.get(i, k) + x.get(i, 8) + 0.1 * e.get(i, k))
                    * if k == 2 { unit } else { 1.0 };
            }
        }
        y
    };
    let fit = |x: &Mat, y: &Mat, k: usize| {
        filter(&format!(
            r#"{{"step":"OSC","Method":"fearn","NumComponents":{k}}}"#
        ))
        .fit(x, Some(y), None)
    };
    let plain = fit(&x, &responses(1.0), 2).unwrap();
    for unit in [1e-5, 1e-9, 1e-150, 1e9, 1e150] {
        let other = fit(&x, &responses(unit), 2).unwrap();
        for (a, b) in plain
            .weights
            .iter()
            .flatten()
            .zip(other.weights.iter().flatten())
        {
            assert!((a - b).abs() < 1e-11, "{unit}: {a} {b}");
        }
        // The scores are unrelated to every response.
        let y = responses(unit);
        for (scores, k) in other
            .scores
            .iter()
            .flat_map(|t| (0..3).map(move |k| (t, k)))
        {
            let own = y.column(k);
            let mean = own.iter().sum::<f64>() / 20.0;
            let product: f64 = own.iter().zip(scores).map(|(v, t)| (v - mean) * t).sum();
            let size: f64 = own.iter().map(|v| (v - mean).powi(2)).sum::<f64>().sqrt();
            assert!((product / size).abs() < 1e-12, "{unit} {k}: {product}");
        }
    }
    // A constant response has no direction, whatever its rounding.
    let mut constant = responses(1.0);
    let mut two = Mat::zeros(20, 2);
    for i in 0..20 {
        constant.data[3 * i + 2] = 0.1;
        two.data[2 * i..2 * i + 2].copy_from_slice(&constant.data[3 * i..3 * i + 2]);
    }
    let (three, both) = (fit(&x, &constant, 2).unwrap(), fit(&x, &two, 2).unwrap());
    for (a, b) in three
        .weights
        .iter()
        .flatten()
        .zip(both.weights.iter().flatten())
    {
        assert!((a - b).abs() < 1e-11, "{a} {b}");
    }
    // Nine variables less three responses leave six; three variables none.
    assert_eq!(fit(&x, &responses(1.0), 6).unwrap().weights.len(), 6);
    let few = Mat::from_columns(20, &[x.column(0), x.column(1), x.column(8)]);
    for (x, k, found) in [
        (&x, 7, "finds 6 directions"),
        (&few, 1, "finds 0 directions"),
    ] {
        let e = fit(x, &responses(1.0), k).unwrap_err();
        assert_eq!(e.id, "patworks:preprocessing:TooManyComponents");
        assert!(e.message.contains(found), "{}", e.message);
    }
}

#[test]
fn epo_keeps_missing_text_labels_apart_and_merges_missing_numbers() {
    let x = noise(20, 50, 3);
    let ext = noise(6, 50, 4);
    let rows =
        serde_json::to_string(&(0..6).map(|i| ext.row(i).to_vec()).collect::<Vec<_>>()).unwrap();
    let removed = |ids: &str| {
        filter(&format!(
            r#"{{"step":"EPO","NumComponents":3,"XExternal":{rows},"ExternalSampleIDs":{ids}}}"#
        ))
        .fit(&x, None, None)
        .unwrap()
        .weights
        .len()
    };
    // Text: each missing label alone (dropped), as MATLAB's unique.
    assert_eq!(removed(r#"["a","a","b",null,null,"c"]"#), 1);
    assert_eq!(removed(r#"["a","a","b","d","e","c"]"#), 1);
    // Numbers: missing ones coalesce (EPO.m groupIdentifiers, NumPy's unique).
    assert_eq!(removed(r#"[1,1,2,null,null,3]"#), 2);
}

#[test]
fn epo_singleton_warning_counts_labels_as_matlab_unique() {
    // warnSingletonGroups warns when numel(unique(ids)) == numel(ids).
    // MATLAB's unique keeps every <missing> text label and every NaN apart,
    // so a missing label is always a label of its own there (whereas EPO's
    // grouping merges missing numbers).
    let x = noise(20, 50, 3);
    let ext = noise(4, 50, 4);
    let rows =
        serde_json::to_string(&(0..4).map(|i| ext.row(i).to_vec()).collect::<Vec<_>>()).unwrap();
    let warns = |ids: &str| {
        filter(&format!(
            r#"{{"step":"EPO","XExternal":{rows},"ExternalSampleIDs":{ids}}}"#
        ))
        .fit(&x, None, None)
        .unwrap()
        .warnings
        .iter()
        .any(|w| w.id == "patworks:preprocessing:SingletonGroups")
    };
    // Text: unique(["a" "b" <missing> <missing>]) has 4 elements.
    assert!(warns(r#"["a","b",null,null]"#));
    assert!(warns(r#"["a",null,null,null]"#));
    // unique(["a" "a" <missing> "b"]) has 3 elements of 4.
    assert!(!warns(r#"["a","a",null,"b"]"#));
    assert!(!warns(r#"["a","a",null,null]"#));
    // Numbers: unique([1 2 NaN NaN]) has 4 elements too.
    assert!(warns(r#"[1,2,null,null]"#));
    assert!(!warns(r#"[1,1,null,null]"#));
    assert!(!warns(r#"["a","a","b","b"]"#));
}

#[test]
fn glsw_refuses_empty_nuisance_blocks() {
    for json in [
        r#"{"step":"GLSW","XExternal":[]}"#,
        r#"{"step":"GLSW","Mode":"paired","XReference":[]}"#,
    ] {
        let e = Filter::from_json(&CoreValue::parse(json).unwrap()).unwrap_err();
        assert_eq!(e.id, "patworks:preprocessing:InvalidOption", "{json}");
        assert!(e.message.contains("mustBeNonempty"));
    }
    // EPO checks isempty first: no direction, no error.
    let x = noise(5, 4, 2);
    assert!(filter(r#"{"step":"EPO","XExternal":[]}"#)
        .fit(&x, None, None)
        .unwrap()
        .weights
        .is_empty());
}

#[test]
fn nuisance_matrices_passed_beside_the_json_match_json_numbers() {
    let x = noise(12, 10, 5);
    let ext = noise(6, 10, 6);
    let rows =
        serde_json::to_string(&(0..6).map(|i| ext.row(i).to_vec()).collect::<Vec<_>>()).unwrap();
    let a = filter(&format!(r#"{{"step":"EPO","XExternal":{rows}}}"#))
        .fit(&x, None, None)
        .unwrap();
    let passed = [std::rc::Rc::new(ext.clone())];
    let b = Filter::from_json_with(
        &CoreValue::parse(r#"{"step":"EPO","XExternal":{"$matrix":0}}"#).unwrap(),
        &passed,
    )
    .unwrap()
    .fit(&x, None, None)
    .unwrap();
    assert_eq!(a.weights, b.weights);
    // Filters share a matrix, not copies of it.
    let steps =
        r#"[{"step":"EPO","XExternal":{"$matrix":0}},{"step":"GLSW","XExternal":{"$matrix":0}}]"#;
    let chain = Chain::from_json_with(&CoreValue::parse(steps).unwrap(), &passed).unwrap();
    assert_eq!(std::rc::Rc::strong_count(&passed[0]), 3);
    drop(chain);
    assert_eq!(std::rc::Rc::strong_count(&passed[0]), 1);
    // One that was not passed is an option error.
    let e = Filter::from_json_with(
        &CoreValue::parse(r#"{"step":"EPO","XExternal":{"$matrix":1}}"#).unwrap(),
        &passed,
    )
    .unwrap_err();
    assert_eq!(e.id, "patworks:preprocessing:InvalidOption");
}

#[test]
fn pls_selectors_before_a_filter_cut_its_nuisance_matrices() {
    let (x, y) = synthetic(20, 30);
    let ext = noise(6, 30, 8);
    let reference = noise(6, 30, 9);
    let rows = |m: &Mat| {
        serde_json::to_string(&(0..m.rows).map(|i| m.row(i).to_vec()).collect::<Vec<_>>()).unwrap()
    };
    for selector in [
        r#"{"step":"FoldPLSSelector","TopK":12}"#,
        r#"{"step":"IntervalPLSSelector","Width":6,"Components":[1,2],"MaxIntervals":2}"#,
    ] {
        let steps = format!(
            r#"[{selector},{{"step":"GLSW","Mode":"paired","XExternal":{},"XReference":{}}},{{"step":"EPO","XExternal":{}}}]"#,
            rows(&ext),
            rows(&reference),
            rows(&ext)
        );
        let chain = Chain::from_json(&CoreValue::parse(&steps).unwrap()).unwrap();
        let (fitted, _) = chain.fit_transform(&x, &y, None).unwrap();
        let kept = &fitted.filters[0].input_columns;
        assert!(kept.len() < 30, "{selector}: kept {}", kept.len());
        let cut = |m: &Mat| {
            Mat::from_columns(
                m.rows,
                &kept.iter().map(|&j| m.column(j)).collect::<Vec<_>>(),
            )
        };
        let narrow = cut(&x);
        let glsw = filter(&format!(
            r#"{{"step":"GLSW","Mode":"paired","XExternal":{},"XReference":{}}}"#,
            rows(&cut(&ext)),
            rows(&cut(&reference))
        ))
        .fit(&narrow, None, None)
        .unwrap();
        assert_eq!(fitted.filters[0].fitted.weights, glsw.weights, "{selector}");
        let epo = filter(&format!(
            r#"{{"step":"EPO","XExternal":{}}}"#,
            rows(&cut(&ext))
        ))
        .fit(&glsw.transform(&narrow).unwrap(), None, None)
        .unwrap();
        assert_eq!(fitted.filters[1].fitted.weights, epo.weights, "{selector}");
    }
}

#[test]
fn a_filter_that_leaves_no_variation_is_refused_in_a_chain() {
    // Two distinct spectra, three copies each: one direction is all there is.
    let base = noise(2, 8, 11);
    let x = Mat::new(
        6,
        8,
        (0..6).flat_map(|i| base.row(i % 2).to_vec()).collect(),
    )
    .unwrap();
    let y = vec![1.0, 2.0, 1.1, 2.1, 0.9, 1.9];
    let chain =
        Chain::from_json(&CoreValue::parse(r#"[{"step":"DirectOrthogonalization"}]"#).unwrap())
            .unwrap();
    let e = chain.fit_transform(&x, &y, None).unwrap_err();
    assert_eq!(
        e.id, "patworks:preprocessing:NoVariationLeft",
        "{}",
        e.message
    );
    assert!(
        e.message.ends_with("Use fewer components or more rows."),
        "{}",
        e.message
    );
    // On its own (PATworks' fit) the filter fits.
    assert!(filter(r#"{"step":"DirectOrthogonalization"}"#)
        .fit(&x, Some(&column(&y)), None)
        .is_ok());
    // GLSW with a tiny Alpha shrinks every direction to nothing, whatever its
    // component count: the advice is a larger Alpha.
    let x = noise(12, 8, 12);
    let y: Vec<f64> = (0..12).map(|i| i as f64).collect();
    let chain =
        Chain::from_json(&CoreValue::parse(r#"[{"step":"GLSW","Alpha":1e-11}]"#).unwrap()).unwrap();
    let e = chain.fit_transform(&x, &y, None).unwrap_err();
    assert_eq!(
        e.id, "patworks:preprocessing:NoVariationLeft",
        "{}",
        e.message
    );
    assert!(
        e.message.starts_with("GLSW removed all the variation")
            && e.message
                .ends_with("Use a larger Alpha or fewer components."),
        "{}",
        e.message
    );
    let chain =
        Chain::from_json(&CoreValue::parse(r#"[{"step":"GLSW","Alpha":1e-3}]"#).unwrap()).unwrap();
    assert!(chain.fit_transform(&x, &y, None).is_ok());
}

/// RMSE of `predicted` against `y`.
fn rmse(predicted: &[f64], y: &[f64]) -> f64 {
    let ss: f64 = predicted
        .iter()
        .zip(y)
        .map(|(p, v)| (p - v) * (p - v))
        .sum();
    (ss / y.len() as f64).sqrt()
}

#[test]
fn a_filter_after_a_selector_gets_the_rows_groups() {
    // GLSW Mode="grouped" without XExternal groups the fitted rows by their
    // group codes. After a selector (one that draws by groups or not) it
    // must still get them: the chain equals GLSW grouped fitted directly on
    // the selected columns with the same codes; its cross-validation equals
    // the per-fold fits; and RMSEC is the chain and PLS refitted on all rows
    // with the groups (cross_validate_chain_grouped's all-rows refit).
    // The synthetic spectra with noise of full rank (SPA needs the rank).
    let (base, y) = synthetic(24, 30);
    let jitter = noise(24, 30, 5);
    let x = Mat::new(
        24,
        30,
        base.data
            .iter()
            .zip(&jitter.data)
            .map(|(v, e)| v + 0.1 * e)
            .collect(),
    )
    .unwrap();
    let groups: Vec<usize> = (0..24).map(|i| i / 2).collect();
    let folds: Vec<usize> = (0..24).map(|i| i % 4).collect();
    let glsw = r#"{"step":"GLSW","Mode":"grouped","Alpha":0.1}"#;
    for selector in [
        r#"{"step":"SPASelector","NumVariables":8}"#,
        r#"{"step":"CARSSelector","NumIterations":10,"StopIteration":3,"GroupField":"group"}"#,
        r#"{"step":"MCUVESelector","TopK":12,"NumResamples":20,"GroupField":"group"}"#,
    ] {
        let steps = format!("[{selector},{glsw}]");
        let chain = Chain::from_json(&CoreValue::parse(&steps).unwrap()).unwrap();
        let (fitted, out) = chain
            .fit_transform_grouped(&x, &y, None, Some(&groups))
            .unwrap();
        let kept = &fitted.filters[0].input_columns;
        assert!(kept.len() < 30, "{selector}: kept {}", kept.len());
        let narrow = Mat::from_columns(
            x.rows,
            &kept.iter().map(|&j| x.column(j)).collect::<Vec<_>>(),
        );
        let direct = filter(glsw)
            .fit(&narrow, Some(&column(&y)), Some(&groups))
            .unwrap();
        assert_eq!(
            fitted.filters[0].fitted.weights, direct.weights,
            "{selector}"
        );
        assert_eq!(
            out.data,
            direct.transform(&narrow).unwrap().data,
            "{selector}"
        );

        let model = CvModel::Pls { scale: false };
        let cv =
            cross_validate_chain_grouped(&x, &y, None, Some(&groups), &chain, &folds, &model, 3)
                .unwrap();
        let manual = manual_cv(&chain, &x, &y, Some(&groups), &folds, 3);
        let n = x.rows;
        assert_close(
            &format!("{steps}: out-of-fold"),
            &cv.out_of_fold_predictions.data[2 * n..3 * n],
            &manual,
            1e-10,
            0.0,
        );
        // The same computation on the same rows: equal to rounding.
        let rmsec: Vec<f64> = (1..=3)
            .map(|a| {
                let pls = Pls::fit(&out, &y, a, false).unwrap();
                rmse(&pls.predict_with(&out, a).unwrap(), &y)
            })
            .collect();
        assert!(
            cv.rmsec.iter().all(|v| v.is_finite()),
            "{steps}: RMSEC {:?}",
            cv.rmsec
        );
        assert_close(&format!("{steps}: RMSEC"), &cv.rmsec, &rmsec, 0.0, 1e-12);
    }
}

#[test]
fn group_codes_of_another_length_are_refused() {
    // One code per row, or none: the chain's fit and its cross-validation
    // refuse any other count (patworks:preprocessing:SampleIDsSize), even
    // when no step uses the groups.
    let (x, y) = synthetic(12, 10);
    let folds: Vec<usize> = (0..12).map(|i| i % 3).collect();
    let short: Vec<usize> = (0..7).collect();
    for steps in [
        r#"[{"step":"SNV"}]"#,
        r#"[{"step":"GLSW","Mode":"grouped"}]"#,
        r#"[{"step":"CARSSelector","NumIterations":5,"GroupField":"group"}]"#,
    ] {
        let chain = Chain::from_json(&CoreValue::parse(steps).unwrap()).unwrap();
        let e = chain
            .fit_transform_grouped(&x, &y, None, Some(&short))
            .unwrap_err();
        assert_eq!(
            e.id, "patworks:preprocessing:SampleIDsSize",
            "{steps}: {}",
            e.message
        );
        assert!(
            e.message.contains("12 rows, 7 groups"),
            "{steps}: {}",
            e.message
        );
        let e = cross_validate_chain_grouped(
            &x,
            &y,
            None,
            Some(&short),
            &chain,
            &folds,
            &CvModel::Pls { scale: false },
            1,
        )
        .unwrap_err();
        assert_eq!(
            e.id, "patworks:preprocessing:SampleIDsSize",
            "{steps}: {}",
            e.message
        );
    }
}
