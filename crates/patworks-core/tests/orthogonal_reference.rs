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
    let test_taus = flat(&t["testTaus"]);
    let mut warm_test = b.test.clone();
    for (i, tau) in test_taus.iter().enumerate() {
        let row = warm(b.test.row(i), *tau);
        warm_test.row_mut(i).copy_from_slice(&row);
    }
    Nuisance {
        external,
        labels,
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
