//! regressionInfluence, CooksDistance, StudentizedResiduals, scoreEllipse,
//! latentDiagnostics and sampleDiagnostics against the cases of PATworks'
//! own tests (tests/fixtures/diagnostics_patworks.json, transcribed by
//! tools/extract_diagnostics_fixtures.py), with the tolerances of those
//! tests. Cases marked "consistency" compute their expectation from the
//! port's own model, as the MATLAB test computes it from PATworks'.

#![allow(
    clippy::needless_range_loop,
    clippy::type_complexity,
    clippy::large_enum_variant
)]

mod common;

use common::{assert_close, flat, load, matrix, number};
use patworks_core::influence::{
    regression_influence, CooksDistance, Influence, RefitPlan, RefitStatus, Regression,
};
use patworks_core::latent_diagnostics::{latent_diagnostics, score_ellipse};
use patworks_core::outliers::{hotelling_limits, Latent};
use patworks_core::pipeline::Preprocessing;
use patworks_core::pls2::Algorithm;
use patworks_core::sample_diagnostics::{
    sample_diagnostics, Archetype, SampleDiagnosticsOptions, StudentizedResiduals,
};
use patworks_core::supervised_pipeline::{Chain, ChainItem};
use patworks_core::{Mat, Mlr, Pca, Pcr, Pls, Pls2, Pls2Options, RegressionOptions};
use serde_json::Value;

fn fixture() -> Value {
    load("diagnostics_patworks.json")
}

fn column(m: &Mat, k: usize) -> Mat {
    Mat::new(m.rows, 1, m.column(k)).unwrap()
}

fn options(model: &Value) -> RegressionOptions {
    RegressionOptions {
        fit_intercept: model["fitIntercept"].as_bool().unwrap_or(true),
        scale: model["scale"].as_bool().unwrap_or(false),
    }
}

/// The fitted models of a case: one per response for MLR and PCR (the port
/// fits one response), one PLS2 for several.
enum Models {
    Mlr(Vec<Mlr>),
    Pcr(Vec<Pcr>),
    Pls(Pls),
    Pls2(Pls2),
}

impl Models {
    fn fit(model: &Value, x: &Mat, y: &Mat) -> Models {
        let kind = model["kind"].as_str().unwrap();
        let a = model["components"].as_u64().unwrap_or(1) as usize;
        let scale = model["scale"].as_bool().unwrap_or(false);
        match kind {
            "mlr" => Models::Mlr(
                (0..y.cols)
                    .map(|k| Mlr::fit(x, &y.column(k), options(model)).unwrap())
                    .collect(),
            ),
            "pcr" => Models::Pcr(
                (0..y.cols)
                    .map(|k| Pcr::fit(x, &y.column(k), a, options(model)).unwrap())
                    .collect(),
            ),
            "pls" => Models::Pls(Pls::fit(x, &y.column(0), a, scale).unwrap()),
            "pls2" => {
                let algorithm = match model["algorithm"].as_u64() {
                    Some(2) => Algorithm::Ikpls2,
                    _ => Algorithm::Ikpls1,
                };
                Models::Pls2(
                    Pls2::fit(
                        x,
                        y,
                        &Pls2Options {
                            num_components: a,
                            scale,
                            algorithm,
                        },
                    )
                    .unwrap(),
                )
            }
            other => panic!("unknown model {other}"),
        }
    }

    /// (model, response columns of y it explains).
    fn each(&self) -> Vec<(Regression<'_>, Vec<usize>)> {
        match self {
            Models::Mlr(v) => v
                .iter()
                .enumerate()
                .map(|(k, m)| (Regression::Mlr(m), vec![k]))
                .collect(),
            Models::Pcr(v) => v
                .iter()
                .enumerate()
                .map(|(k, m)| (Regression::Pcr(m), vec![k]))
                .collect(),
            Models::Pls(m) => vec![(Regression::Pls(m), vec![0])],
            Models::Pls2(m) => vec![(Regression::Pls2(m), (0..m.num_responses()).collect())],
        }
    }
}

fn counts_of(case: &Value) -> Option<Vec<usize>> {
    case["options"]["components"]
        .as_array()
        .map(|c| c.iter().map(|v| v.as_u64().unwrap() as usize).collect())
}

fn prefix_of(case: &Value) -> Preprocessing {
    let text = serde_json::to_string(case.get("prefix").unwrap_or(&Value::Array(vec![]))).unwrap();
    Preprocessing::from_json(&patworks_core::json::Value::parse(&text).unwrap()).unwrap()
}

/// Influence of every response: (per path, n x q Cook) and the parts.
struct Run {
    parts: Vec<(Influence, Vec<usize>)>,
    q: usize,
    n: usize,
}

impl Run {
    fn cook(&self, path: usize) -> Vec<f64> {
        let mut out = vec![f64::NAN; self.n * self.q];
        for (inf, cols) in &self.parts {
            for i in 0..self.n {
                for (k, &c) in cols.iter().enumerate() {
                    out[i * self.q + c] = inf.cooks_distance[path].get(i, k);
                }
            }
        }
        out
    }
}

/// The deletion oracle of NativeCooksDistanceTest (pinv-based least squares).
fn deleted_case_oracle(design: &Mat, y: &Mat) -> Vec<f64> {
    let n = design.rows;
    let q = y.cols;
    let fit_rows = |rows: &[usize]| -> Vec<Vec<f64>> {
        // Least squares by the normal equations on an orthonormal basis.
        let d = design.select_rows(rows);
        let basis = orthonormal_columns(&d);
        (0..q)
            .map(|k| {
                let yk: Vec<f64> = rows.iter().map(|&i| y.get(i, k)).collect();
                // Coefficients on the basis, then the fitted design map.
                let coef: Vec<f64> = basis
                    .iter()
                    .map(|b| b.iter().zip(&yk).map(|(u, v)| u * v).sum())
                    .collect();
                // Predict every row of the full design: solve d beta = basis coef.
                let fitted: Vec<f64> = (0..rows.len())
                    .map(|i| basis.iter().zip(&coef).map(|(b, c)| b[i] * c).sum())
                    .collect();
                let beta = least_squares(&d, &fitted);
                (0..n)
                    .map(|i| design.row(i).iter().zip(&beta).map(|(a, b)| a * b).sum())
                    .collect()
            })
            .collect()
    };
    let all: Vec<usize> = (0..n).collect();
    let full = fit_rows(&all);
    let rank = orthonormal_columns(design).len() as f64;
    let variance: Vec<f64> = (0..q)
        .map(|k| {
            (0..n)
                .map(|i| (y.get(i, k) - full[k][i]).powi(2))
                .sum::<f64>()
                / (n as f64 - rank)
        })
        .collect();
    let mut out = vec![0.0; n * q];
    for row in 0..n {
        let keep: Vec<usize> = (0..n).filter(|&i| i != row).collect();
        let deleted = fit_rows(&keep);
        for k in 0..q {
            let s: f64 = (0..n).map(|i| (full[k][i] - deleted[k][i]).powi(2)).sum();
            out[row * q + k] = s / (rank * variance[k]);
        }
    }
    out
}

/// Orthonormal basis of the column space (modified Gram-Schmidt with a
/// relative rank cutoff), as columns.
fn orthonormal_columns(d: &Mat) -> Vec<Vec<f64>> {
    let mut basis: Vec<Vec<f64>> = Vec::new();
    let scale = d
        .data
        .iter()
        .fold(0.0f64, |m, v| m.max(v.abs()))
        .max(f64::MIN_POSITIVE);
    for j in 0..d.cols {
        let mut v = d.column(j);
        for _ in 0..2 {
            for b in &basis {
                let p: f64 = b.iter().zip(&v).map(|(x, y)| x * y).sum();
                for (vi, bi) in v.iter_mut().zip(b) {
                    *vi -= p * bi;
                }
            }
        }
        let norm = v.iter().map(|x| x * x).sum::<f64>().sqrt();
        if norm > 1e-10 * scale * (d.rows as f64).sqrt() {
            basis.push(v.iter().map(|x| x / norm).collect());
        }
    }
    basis
}

/// Minimum-norm least-squares coefficients (via the pseudo-inverse of D'D).
fn least_squares(d: &Mat, y: &[f64]) -> Vec<f64> {
    let p = d.cols;
    let mut g = Mat::zeros(p, p);
    let mut b = vec![0.0; p];
    for i in 0..d.rows {
        for r in 0..p {
            b[r] += d.get(i, r) * y[i];
            for c in 0..p {
                g.data[r * p + c] += d.get(i, r) * d.get(i, c);
            }
        }
    }
    let svd = patworks_core::svd::svd_econ(&g);
    let tol = p as f64 * f64::EPSILON * svd.s[0];
    let mut out = vec![0.0; p];
    for (k, &s) in svd.s.iter().enumerate() {
        if s > tol {
            let ub: f64 = (0..p).map(|r| svd.u.get(r, k) * b[r]).sum();
            for (r, o) in out.iter_mut().enumerate() {
                *o += svd.v.get(r, k) * ub / s;
            }
        }
    }
    out
}

fn with_ones(m: &Mat) -> Mat {
    let mut out = Mat::zeros(m.rows, m.cols + 1);
    for i in 0..m.rows {
        out.data[i * (m.cols + 1)] = 1.0;
        out.row_mut(i)[1..].copy_from_slice(m.row(i));
    }
    out
}

#[test]
fn regression_influence_matches_patworks_cases() {
    let fixture = fixture();
    let mut worst = 0.0f64;
    for case in fixture["regressionInfluence"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let x = matrix(&case["X"]);
        let y = matrix(&case["Y"]);
        let (n, q) = (y.rows, y.cols);
        let expect = &case["expect"];
        let models = Models::fit(&case["model"], &x, &y);
        let counts = counts_of(case);
        let prefix = prefix_of(case);
        let refit = case["options"]["method"].as_str() == Some("refit");
        // A prefix: the model was fitted on its output.
        let (models, prepared) = if prefix.steps.is_empty() {
            (models, x.clone())
        } else {
            let (_, z) = prefix.fit_transform(&x, None).unwrap();
            (Models::fit(&case["model"], &z, &y), z)
        };
        let chain = Chain {
            items: vec![ChainItem::Steps(prefix.clone())],
        };
        let plan = RefitPlan {
            x: &x,
            axis: None,
            chain: &chain,
            groups: None,
            rows: None,
            responses: None,
        };
        if case["detector"].as_bool() == Some(true) {
            let threshold = case["options"]["threshold"].as_f64();
            for (model, cols) in models.each() {
                let detector = CooksDistance::fit(
                    model,
                    &prepared,
                    &select(&y, &cols),
                    counts.as_deref(),
                    threshold,
                    None,
                )
                .unwrap();
                if let Some(c) = expect["criticalValue"].as_f64() {
                    assert_eq!(detector.critical_value, c, "{name}: critical value");
                }
                if let Some(c) = expect["counts"].as_array() {
                    let c: Vec<usize> = c.iter().map(|v| v.as_u64().unwrap() as usize).collect();
                    assert_eq!(detector.statistics.counts, c, "{name}: counts");
                }
                if expect["finalPathOf"].is_array() {
                    let full =
                        regression_influence(model, &prepared, &select(&y, &cols), None, None)
                            .unwrap();
                    assert_eq!(
                        detector.statistics.counts,
                        vec![*full.counts.last().unwrap()]
                    );
                    let last = full.cooks_distance.last().unwrap();
                    assert_close(
                        name,
                        &detector.statistics.cooks_distance[0].data,
                        &last.data,
                        0.0,
                        0.0,
                    );
                }
                if expect["allLabelsNaN"].as_bool() == Some(true) {
                    assert!(
                        detector.labels()[0].data.iter().all(|v| v.is_nan()),
                        "{name}: labels"
                    );
                }
            }
            continue;
        }
        let mut parts = Vec::new();
        for (model, cols) in models.each() {
            let inf = regression_influence(
                model,
                &prepared,
                &select(&y, &cols),
                counts.as_deref(),
                refit.then_some(&plan),
            )
            .unwrap_or_else(|e| panic!("{name}: {e}"));
            parts.push((inf, cols));
        }
        let run = Run { parts, q, n };
        let first = &run.parts[0].0;
        let paths = first.counts.len();
        if let Some(expected) = expect["cooksDistance"].as_array() {
            let tol = expect["cookAbsTol"].as_f64().unwrap();
            for (path, e) in expected.iter().enumerate() {
                worst = worst.max(assert_close(name, &run.cook(path), &flat(e), tol, 0.0));
            }
        }
        if case.get("consistency").is_some() && expect["cookAbsTol"].is_number() {
            let tol = expect["cookAbsTol"].as_f64().unwrap();
            for path in 0..paths {
                let count = first.counts[path];
                let expected = match case["model"]["kind"].as_str().unwrap() {
                    "pcr" => {
                        let Models::Pcr(m) = &models else {
                            unreachable!()
                        };
                        let t = m[0].x_scores.select_columns(0, count);
                        deleted_case_oracle(&with_ones(&t), &y)
                    }
                    _ if refit => manual_pipeline_deletions(&x, &y, &prefix, count, first, path),
                    _ => {
                        let Models::Pls2(m) = &models else {
                            unreachable!()
                        };
                        let t = m.x_scores.select_columns(0, count);
                        deleted_case_oracle(&with_ones(&t), &y)
                    }
                };
                worst = worst.max(assert_close(name, &run.cook(path), &expected, tol, 0.0));
            }
        }
        if let Some(c) = expect["counts"].as_array() {
            let c: Vec<usize> = c.iter().map(|v| v.as_u64().unwrap() as usize).collect();
            assert_eq!(first.counts, c, "{name}: counts");
        }
        if let Some(d) = expect["definition"].as_str() {
            assert_eq!(first.definition(), d, "{name}");
        }
        if let Some(t) = expect["threshold"].as_f64() {
            assert_eq!(first.threshold, t, "{name}");
        }
        if let Some(tol) = expect["predictionsAbsTol"].as_f64() {
            let last = paths - 1;
            for (inf, cols) in &run.parts {
                let Models::Pls2(m) = &models else {
                    unreachable!()
                };
                let p = m.predict(&prepared).unwrap();
                assert_close(
                    name,
                    &inf.predictions[last].data,
                    &select(&p, cols).data,
                    tol,
                    0.0,
                );
            }
        }
        if let Some(h) = expect["leverage"].as_array() {
            let tol = expect["leverageAbsTol"].as_f64().unwrap();
            for (path, e) in h.iter().enumerate() {
                worst = worst.max(assert_close(
                    name,
                    &first.leverage[path],
                    &flat(e),
                    tol,
                    0.0,
                ));
            }
        }
        if let Some(s) = expect["leverageSum"].as_array() {
            let tol = expect["leverageSumAbsTol"].as_f64().unwrap();
            for (path, e) in s.iter().enumerate() {
                let sum: f64 = first.leverage[path].iter().sum();
                assert!(
                    (sum - e.as_f64().unwrap()).abs() <= tol,
                    "{name}: sum h = {sum}"
                );
            }
        }
        if let Some(r) = expect["designRank"].as_array() {
            let r: Vec<usize> = r.iter().map(|v| v.as_u64().unwrap() as usize).collect();
            assert_eq!(first.design_rank, r, "{name}: design rank");
        }
        if let Some(r) = expect["residualDf"].as_array() {
            let r: Vec<isize> = r.iter().map(|v| v.as_i64().unwrap() as isize).collect();
            assert_eq!(first.residual_df, r, "{name}: df");
        }
        if let Some(b) = expect["fitIntercept"].as_bool() {
            assert_eq!(first.fit_intercept, b, "{name}");
        }
        if expect["allNaN"].as_bool() == Some(true) {
            for path in 0..paths {
                assert!(run.cook(path).iter().all(|v| v.is_nan()), "{name}: all NaN");
            }
        }
        if expect["anyDefined"].as_bool() == Some(false) {
            assert!(run
                .parts
                .iter()
                .all(|(i, _)| i.defined.iter().flatten().all(|d| !d)));
        }
        if expect["allDefined"].as_bool() == Some(true) {
            assert!(
                run.parts
                    .iter()
                    .all(|(i, _)| i.defined.iter().flatten().all(|d| *d)),
                "{name}"
            );
        }
        if let Some(p) = expect["perfectFit"].as_array() {
            for (path, e) in p.iter().enumerate() {
                let perfect: Vec<bool> = (0..q)
                    .map(|c| {
                        let (inf, cols) = run
                            .parts
                            .iter()
                            .find(|(_, cols)| cols.contains(&c))
                            .unwrap();
                        inf.perfect_fit[path][cols.iter().position(|&k| k == c).unwrap()]
                    })
                    .collect();
                let e: Vec<bool> = e
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_bool().unwrap())
                    .collect();
                assert_eq!(perfect, e, "{name}: perfect fit");
            }
        }
        let cook = run.cook(paths - 1);
        for r in expect["highLeverageRows"].as_array().into_iter().flatten() {
            assert!(
                first.high_leverage[paths - 1][r.as_u64().unwrap() as usize],
                "{name}"
            );
        }
        for r in expect["nanRows"].as_array().into_iter().flatten() {
            let r = r.as_u64().unwrap() as usize;
            assert!(
                (0..q).all(|k| cook[r * q + k].is_nan()),
                "{name}: row {r} NaN"
            );
        }
        for r in expect["definedRows"].as_array().into_iter().flatten() {
            let r = r.as_u64().unwrap() as usize;
            assert!(
                first.defined[paths - 1][r * first.num_responses],
                "{name}: row {r} defined"
            );
        }
        for c in expect["nanColumns"].as_array().into_iter().flatten() {
            let c = c.as_u64().unwrap() as usize;
            assert!(
                (0..n).all(|i| cook[i * q + c].is_nan()),
                "{name}: column {c}"
            );
        }
        for c in expect["definedColumns"].as_array().into_iter().flatten() {
            let c = c.as_u64().unwrap() as usize;
            assert!(
                (0..n).all(|i| cook[i * q + c].is_finite()),
                "{name}: column {c}"
            );
        }
        if let Some(s) = expect["allStatus"].as_str() {
            for (inf, _) in &run.parts {
                assert!(
                    inf.refit_status.iter().flatten().all(|t| t.as_str() == s),
                    "{name}: statuses {:?}",
                    inf.refit_status
                );
            }
        }
        if let Some(rows) = expect["statusRows"].as_object() {
            for (row, s) in rows {
                let row: usize = row.parse().unwrap();
                assert_eq!(
                    first.refit_status[0][row].as_str(),
                    s.as_str().unwrap(),
                    "{name}"
                );
                assert!(first.refit_errors[row].is_some());
            }
        }
    }
    eprintln!("regressionInfluence: largest difference from PATworks' oracles {worst:.2e}");
}

fn select(y: &Mat, cols: &[usize]) -> Mat {
    let mut out = Mat::zeros(y.rows, cols.len());
    for i in 0..y.rows {
        for (k, &c) in cols.iter().enumerate() {
            out.data[i * cols.len() + k] = y.get(i, c);
        }
    }
    out
}

/// manualPipelineDeletions of NativeCooksDistanceTest: the pipeline refitted
/// without each row, predictions of all rows compared with the full fit.
fn manual_pipeline_deletions(
    x: &Mat,
    y: &Mat,
    prefix: &Preprocessing,
    count: usize,
    data: &Influence,
    path: usize,
) -> Vec<f64> {
    let (n, q) = (y.rows, y.cols);
    let fit = |rows: &[usize]| {
        let (f, z) = prefix.fit_transform(&x.select_rows(rows), None).unwrap();
        let model = Pls2::fit(
            &z,
            &y.select_rows(rows),
            &Pls2Options {
                num_components: count,
                scale: false,
                algorithm: Algorithm::Ikpls1,
            },
        )
        .unwrap();
        model.predict(&f.transform(x).unwrap()).unwrap()
    };
    let all: Vec<usize> = (0..n).collect();
    let baseline = fit(&all);
    let rank = data.design_rank[path] as f64;
    let mut out = vec![0.0; n * q];
    for row in 0..n {
        let keep: Vec<usize> = (0..n).filter(|&i| i != row).collect();
        let deleted = fit(&keep);
        for k in 0..q {
            let s: f64 = (0..n)
                .map(|i| (baseline.get(i, k) - deleted.get(i, k)).powi(2))
                .sum();
            out[row * q + k] = s / (rank * data.error_variance[path][k]);
        }
    }
    out
}

#[test]
fn studentized_residuals_match_patworks_cases() {
    let fixture = fixture();
    for case in fixture["studentizedResiduals"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let x = matrix(&case["X"]);
        let y = matrix(&case["Y"]);
        let a = case["components"].as_u64().unwrap() as usize;
        let model = Pls2::fit(
            &x,
            &y,
            &Pls2Options {
                num_components: a,
                scale: false,
                algorithm: Algorithm::Ikpls1,
            },
        )
        .unwrap();
        let pls1;
        let reg = if y.cols == 1 {
            pls1 = Pls::fit(&x, &y.column(0), a, false).unwrap();
            Regression::Pls(&pls1)
        } else {
            Regression::Pls2(&model)
        };
        let confidence = case["confidence"].as_f64().unwrap();
        let detector = StudentizedResiduals::fit(reg, &x, &y, confidence).unwrap();
        if let Some(w) = case.get("workset") {
            let v = detector.values(reg, &x, &y, true).unwrap();
            assert_close(
                name,
                &v,
                &flat(&w["expected"]),
                w["absTol"].as_f64().unwrap(),
                0.0,
            );
        }
        if let Some(c) = case["criticalValue"].as_f64() {
            assert!(
                (detector.critical_value - c).abs() <= case["criticalAbsTol"].as_f64().unwrap(),
                "{name}"
            );
        }
        let new = &case["new"];
        let xn = matrix(&new["X"]);
        // y = prediction + residual (or the calibration rows themselves).
        let yn = if new.get("residual").is_some() {
            let mut p = reg.predict(&xn).unwrap();
            for (v, r) in p.data.iter_mut().zip(flat(&new["residual"])) {
                *v += r;
            }
            p
        } else {
            matrix(&new["Y"])
        };
        let values = detector.values(reg, &xn, &yn, false).unwrap();
        if new.get("expected").is_some() {
            assert_close(
                name,
                &values,
                &flat(&new["expected"]),
                new["absTol"].as_f64().unwrap(),
                0.0,
            );
        }
        if let Some(at) = new["expectedAt"].as_object() {
            for (k, e) in at {
                let k: usize = k.parse().unwrap();
                assert_close(
                    name,
                    &values[k..k + 1],
                    &[e.as_f64().unwrap()],
                    0.0,
                    new["relTol"].as_f64().unwrap(),
                );
            }
        }
        if new["allFinite"].as_bool() == Some(true) {
            assert!(values.iter().all(|v| v.is_finite()), "{name}");
        }
        for (k, label) in new["labels"].as_object().into_iter().flatten() {
            let k: usize = k.parse().unwrap();
            let flag = if values[k] > detector.critical_value {
                -1
            } else {
                1
            };
            assert_eq!(flag, label.as_i64().unwrap(), "{name}: label {k}");
        }
    }
    // Errors: responses required; PLS only.
    let x = Mat::new(6, 1, (1..=6).map(f64::from).collect()).unwrap();
    let y = Mat::new(6, 1, (1..=6).map(|v| 2.0 * f64::from(v)).collect()).unwrap();
    let pls = Pls::fit(&x, &y.column(0), 1, false).unwrap();
    let reg = Regression::Pls(&pls);
    let d = StudentizedResiduals::fit(reg, &x, &y, 0.95).unwrap();
    let empty = Mat::new(0, 0, vec![]).unwrap();
    assert_eq!(
        d.values(reg, &x, &empty, false).unwrap_err().id,
        "patworks:outliers:MissingResponses"
    );
    let pcr = Pcr::fit(&x, &y.column(0), 1, RegressionOptions::default()).unwrap();
    assert_eq!(
        StudentizedResiduals::fit(Regression::Pcr(&pcr), &x, &y, 0.95)
            .unwrap_err()
            .id,
        "patworks:outliers:ContinuousPLSRequired"
    );
}

#[test]
fn score_ellipse_matches_patworks_cases() {
    let fixture = fixture();
    for case in fixture["scoreEllipse"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let scores = matrix(&case["scores"]);
        let components: Vec<usize> = case["components"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as usize - 1)
            .collect();
        let points = case.get("points").map(matrix);
        let e = score_ellipse(
            &scores,
            &components,
            case["confidence"].as_f64().unwrap(),
            points.as_ref(),
            case["numVertices"].as_u64().unwrap() as usize,
        )
        .unwrap();
        let expect = &case["expect"];
        if let Some(l) = expect["limit"].as_f64() {
            assert_close(
                name,
                &[e.limit],
                &[l],
                0.0,
                expect["limitRelTol"].as_f64().unwrap(),
            );
        }
        if expect.get("center").is_some() {
            assert_close(name, &e.center, &flat(&expect["center"]), 1e-15, 0.0);
            assert_close(
                name,
                &e.covariance.data,
                &flat(&expect["covariance"]),
                1e-15,
                0.0,
            );
        }
        if expect.get("radii").is_some() {
            assert_close(
                name,
                &e.radii,
                &flat(&expect["radii"]),
                0.0,
                expect["radiiRelTol"].as_f64().unwrap(),
            );
        }
        if let Some(rows) = expect["curveRows"].as_u64() {
            assert_eq!((e.curve.rows, e.curve.cols), (rows as usize, 2), "{name}");
        }
        if let Some(tol) = expect["curveOnLimitRelTol"].as_f64() {
            // Every point of the curve lies on the limit.
            let c = &e.covariance;
            let det = c.get(0, 0) * c.get(1, 1) - c.get(0, 1) * c.get(1, 0);
            let t2: Vec<f64> = (0..e.curve.rows)
                .map(|i| {
                    let d0 = e.curve.get(i, 0) - e.center[0];
                    let d1 = e.curve.get(i, 1) - e.center[1];
                    (d0 * d0 * c.get(1, 1) - 2.0 * d0 * d1 * c.get(0, 1) + d1 * d1 * c.get(0, 0))
                        / det
                })
                .collect();
            assert_close(name, &t2, &vec![e.limit; t2.len()], 0.0, tol);
        }
        if expect.get("curve").is_some() {
            assert_close(
                name,
                &e.curve.data,
                &flat(&expect["curve"]),
                0.0,
                expect["curveRelTol"].as_f64().unwrap(),
            );
        }
        let outside: Vec<bool> = expect["outside"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_bool().unwrap())
            .collect();
        assert_eq!(e.outside, outside, "{name}: outside");
    }
    for case in fixture["scoreEllipseErrors"]["cases"].as_array().unwrap() {
        let scores = matrix(&case["scores"]);
        let components: Vec<usize> = case["components"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as usize - 1)
            .collect();
        let points = case.get("points").map(matrix);
        let error = score_ellipse(&scores, &components, 0.95, points.as_ref(), 241).unwrap_err();
        assert_eq!(error.id, case["id"].as_str().unwrap());
    }
}

#[test]
fn latent_diagnostics_match_patworks_cases() {
    let fixture = fixture();
    for case in fixture["latentDiagnostics"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let x = matrix(&case["X"]);
        let model = &case["model"];
        let a = model["components"].as_u64().unwrap() as usize;
        let y = case.get("Y").map(matrix);
        let fitted = match model["kind"].as_str().unwrap() {
            "pca" => Fitted::Pca(Pca::fit(&x, Some(a)).unwrap()),
            _ => Fitted::Model(Models::fit(model, &x, y.as_ref().unwrap())),
        };
        let components = counts_of(case);
        let test = case.get("test").map(matrix).or_else(|| {
            case["testRows"].as_array().map(|rows| {
                x.select_rows(
                    &rows
                        .iter()
                        .map(|r| r.as_u64().unwrap() as usize)
                        .collect::<Vec<_>>(),
                )
            })
        });
        let reference = case["reference"]
            .as_u64()
            .map(|r| x.select_rows(&(0..r as usize).collect::<Vec<_>>()))
            .unwrap_or_else(|| x.clone());
        let confidence = case["confidence"].as_f64().unwrap_or(0.95);
        let latent = fitted.latent();
        let others: Vec<&Mat> = test.iter().collect();
        let d = latent_diagnostics(
            latent,
            &reference,
            &others,
            components.as_deref(),
            confidence,
        )
        .unwrap_or_else(|e| panic!("{name}: {e}"));
        let expect = &case["expect"];
        if let Some(c) = expect["components"].as_array() {
            let c: Vec<usize> = c.iter().map(|v| v.as_u64().unwrap() as usize).collect();
            assert_eq!(d.components, c, "{name}");
        }
        if let Some(v) = expect["valid"].as_array() {
            let v: Vec<bool> = v.iter().map(|b| b.as_bool().unwrap()).collect();
            assert_eq!(d.valid_components, v, "{name}: valid");
            for (k, ok) in v.iter().enumerate() {
                assert_eq!(d.invalid_reasons[k].is_empty(), *ok, "{name}: reason");
            }
        }
        if expect["allValid"].as_bool() == Some(true) {
            assert!(d.valid_components.iter().all(|v| *v));
        }
        if let Some(tol) = expect["absTol"].as_f64() {
            if expect.get("testQ").is_some() {
                let t = &d.others[0];
                assert_close(name, &t.q.data, &flat(&expect["testQ"]), tol, 0.0);
                assert_close(name, &t.t2.data, &flat(&expect["testT2"]), tol, 0.0);
                assert_close(
                    name,
                    &t.t2_increment.data,
                    &flat(&expect["testT2Increment"]),
                    tol,
                    0.0,
                );
                assert_close(name, &d.q_limit, &flat(&expect["qLimit"]), tol, 0.0);
                assert_close(name, &d.t2_limit, &flat(&expect["t2Limit"]), tol, 0.0);
                assert_eq!(
                    (d.kind, d.component_label),
                    (
                        expect["kind"].as_str().unwrap(),
                        expect["label"].as_str().unwrap()
                    )
                );
            }
            if expect["independentFits"].as_bool() == Some(true) {
                // Q and T² of the same model refitted with 1, 2, 3 components.
                let t = &d.others[0];
                let q_test = t.q.clone();
                for count in 1..=a {
                    let sub = Models::fit(&with_components(model, count), &x, y.as_ref().unwrap());
                    let sub = Fitted::Model(sub);
                    let sub_latent = sub.latent();
                    let (q, t2) = single_count(sub_latent, test.as_ref().unwrap());
                    assert_close(name, &q_test.column(count - 1), &q, tol, 0.0);
                    assert_close(name, &t.t2.column(count - 1), &t2, tol, 0.0);
                }
            }
        }
        for c in expect["testNaNColumns"].as_array().into_iter().flatten() {
            let c = c.as_u64().unwrap() as usize;
            assert!(
                d.others[0].q.column(c).iter().all(|v| v.is_nan())
                    && d.others[0].t2.column(c).iter().all(|v| v.is_nan()),
                "{name}"
            );
        }
        for c in expect["t2LimitNaN"].as_array().into_iter().flatten() {
            assert!(d.t2_limit[c.as_u64().unwrap() as usize].is_nan(), "{name}");
        }
        for c in expect["calibrationT2NaNColumns"]
            .as_array()
            .into_iter()
            .flatten()
        {
            assert!(
                d.calibration
                    .t2
                    .column(c.as_u64().unwrap() as usize)
                    .iter()
                    .all(|v| v.is_nan()),
                "{name}"
            );
        }
        for c in expect["calibrationNaNColumns"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let c = c.as_u64().unwrap() as usize;
            assert!(
                d.calibration.q.column(c).iter().all(|v| v.is_nan())
                    && d.calibration.t2.column(c).iter().all(|v| v.is_nan()),
                "{name}"
            );
        }
        if let Some(s) = expect["stable"].as_u64() {
            assert_eq!(d.num_stable_components, s as usize, "{name}");
        }
        if let Some(s) = expect["maxStable"].as_u64() {
            let Fitted::Model(Models::Pls2(m)) = &fitted else {
                panic!()
            };
            assert_eq!(m.max_stable_components, s as usize);
        }
        if let Some(tol) = expect["t2AbsTol"].as_f64() {
            let Fitted::Model(Models::Pls2(m)) = &fitted else {
                panic!()
            };
            let scores = m.transform(test.as_ref().unwrap()).unwrap();
            let var = patworks_core_column_variances(&m.x_scores);
            for i in 0..scores.rows {
                let mut total = 0.0;
                for c in 0..scores.cols {
                    total += scores.get(i, c).powi(2) / var[c];
                    assert!((d.others[0].t2.get(i, c) - total).abs() <= tol, "{name}");
                }
            }
        }
        if let Some(tol) = expect["percentileAbsTol"].as_f64() {
            for (k, _) in d.components.iter().enumerate() {
                let q = d.calibration.q.column(k);
                let t = d.calibration.t2.column(k);
                assert!(
                    (d.q_limit[k] - independent_percentile(&q, confidence)).abs() <= tol,
                    "{name}"
                );
                assert!(
                    (d.t2_limit[k] - independent_percentile(&t, confidence)).abs() <= tol,
                    "{name}"
                );
            }
        }
    }
    // invalidRequestsAndPrematureUseAreRejected.
    let x = Mat::new(8, 3, (0..24).map(|v| ((v * 7 % 11) as f64).sin()).collect()).unwrap();
    let pca = Pca::fit(&x, Some(3)).unwrap();
    let id = |r: Result<_, patworks_core::Error>| {
        r.map(|_: patworks_core::latent_diagnostics::LatentDiagnostics| ())
            .unwrap_err()
            .id
    };
    assert_eq!(
        id(latent_diagnostics(
            Latent::Pca(&pca),
            &x,
            &[],
            Some(&[1, 1]),
            0.95
        )),
        "patworks:diagnostics:InvalidComponent"
    );
    assert_eq!(
        id(latent_diagnostics(
            Latent::Pca(&pca),
            &x,
            &[],
            Some(&[4]),
            0.95
        )),
        "patworks:diagnostics:InvalidComponent"
    );
    let narrow = x.select_columns(0, 2);
    assert_eq!(
        id(latent_diagnostics(
            Latent::Pca(&pca),
            &x,
            &[&narrow],
            None,
            0.95
        )),
        "patworks:estimator:FeatureMismatch"
    );
}

/// MATLAB's interpolated percentile of NativeLatentDiagnosticsTest
/// (independentPercentiles): sorted(low) + (position - low) * (sorted(high) - sorted(low)).
fn independent_percentile(values: &[f64], probability: f64) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let position = 1.0 + (sorted.len() - 1) as f64 * probability;
    let (low, high) = (position.floor(), position.ceil());
    sorted[low as usize - 1]
        + (position - low) * (sorted[high as usize - 1] - sorted[low as usize - 1])
}

fn patworks_core_column_variances(t: &Mat) -> Vec<f64> {
    let mean = t.column_means();
    (0..t.cols)
        .map(|c| {
            (0..t.rows)
                .map(|i| (t.get(i, c) - mean[c]).powi(2))
                .sum::<f64>()
                / (t.rows - 1) as f64
        })
        .collect()
}

fn with_components(model: &Value, count: usize) -> Value {
    let mut m = model.clone();
    m["components"] = Value::from(count);
    m
}

/// Q and T² of a model with all its components (the independent fits of
/// NativeLatentDiagnosticsTest).
fn single_count(latent: Latent, x: &Mat) -> (Vec<f64>, Vec<f64>) {
    let a = latent.num_components();
    // Directly from the model: scores over their variances and the residual.
    let (q, t2) = match latent {
        Latent::Pcr(m) => {
            let scores = m.transform(x).unwrap();
            let t2 = (0..x.rows)
                .map(|i| {
                    (0..a)
                        .map(|c| scores.get(i, c).powi(2) / m.explained_variance[c])
                        .sum()
                })
                .collect();
            let q = (0..x.rows)
                .map(|i| {
                    (0..x.cols)
                        .map(|j| {
                            let rebuilt: f64 = (0..a)
                                .map(|c| scores.get(i, c) * m.x_loadings.get(j, c))
                                .sum::<f64>()
                                * m.x_scale[j]
                                + m.x_mean[j];
                            (x.get(i, j) - rebuilt).powi(2)
                        })
                        .sum()
                })
                .collect();
            (q, t2)
        }
        Latent::Pls2(m) => {
            let scores = m.transform(x).unwrap();
            let var = patworks_core_column_variances(&m.x_scores);
            let rebuilt = m.inverse_transform(&scores).unwrap();
            let t2 = (0..x.rows)
                .map(|i| (0..a).map(|c| scores.get(i, c).powi(2) / var[c]).sum())
                .collect();
            let q = (0..x.rows)
                .map(|i| {
                    (0..x.cols)
                        .map(|j| (x.get(i, j) - rebuilt.get(i, j)).powi(2))
                        .sum()
                })
                .collect();
            (q, t2)
        }
        _ => unreachable!(),
    };
    (q, t2)
}

enum Fitted {
    Pca(Pca),
    Model(Models),
}

impl Fitted {
    fn latent(&self) -> Latent<'_> {
        match self {
            Fitted::Pca(m) => Latent::Pca(m),
            Fitted::Model(Models::Pcr(v)) => Latent::Pcr(&v[0]),
            Fitted::Model(Models::Pls(m)) => Latent::Pls(m),
            Fitted::Model(Models::Pls2(m)) => Latent::Pls2(m),
            Fitted::Model(Models::Mlr(_)) => unreachable!(),
        }
    }
}

#[test]
fn sample_diagnostics_match_patworks_cases() {
    let fixture = fixture();
    let mut worst_rel = 0.0f64;
    for case in fixture["sampleDiagnostics"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let n_cal = case["numCalibration"].as_u64().unwrap() as usize;
        let mut x = matrix(&case["X"]);
        let y_all = flat(&case["y"]);
        if let Some(columns) = case["columns"].as_array() {
            let keep: Vec<usize> = columns
                .iter()
                .map(|c| c.as_u64().unwrap() as usize)
                .collect();
            let mut narrow = Mat::zeros(x.rows, keep.len());
            for i in 0..x.rows {
                for (k, &c) in keep.iter().enumerate() {
                    narrow.data[i * keep.len() + k] = x.get(i, c);
                }
            }
            x = narrow;
        }
        let prefix = prefix_of(case);
        let (fit, z_cal) = prefix
            .fit_transform(&x.select_rows(&(0..n_cal).collect::<Vec<_>>()), None)
            .unwrap();
        let z = fit.transform(&x).unwrap();
        let y = Mat::new(x.rows, 1, y_all.clone()).unwrap();
        let cal: Vec<usize> = (0..n_cal).collect();
        let test: Vec<usize> = (n_cal..x.rows).collect();
        let models = Models::fit(&case["model"], &z_cal, &y.select_rows(&cal));
        let (model, _) = models.each().into_iter().next().unwrap();
        let confidence = case["confidence"].as_f64().unwrap();
        let options = SampleDiagnosticsOptions {
            confidence,
            ..Default::default()
        };
        let expect = &case["expect"];
        let mut x_other = z.select_rows(&test);
        let mut y_other = y.select_rows(&test);
        if case["name"] == "farTestRowIsFiniteAndFlagged" {
            // far = cal.X(1,:) + 10*(cal.X(1,:) - mean(cal.X)); yFar = predict(far) + 5 std(cal.Y).
            let mean = z_cal.column_means();
            let far: Vec<f64> = z_cal
                .row(0)
                .iter()
                .zip(&mean)
                .map(|(v, m)| v + 10.0 * (v - m))
                .collect();
            x_other = Mat::new(1, far.len(), far).unwrap();
            let yc = y.select_rows(&cal).column(0);
            let ym = yc.iter().sum::<f64>() / n_cal as f64;
            let sd = (yc.iter().map(|v| (v - ym).powi(2)).sum::<f64>() / (n_cal - 1) as f64).sqrt();
            let p = model.predict(&x_other).unwrap().data[0];
            y_other = Mat::new(1, 1, vec![p + 5.0 * sd]).unwrap();
        }
        if let Some(row) = expect["gapTestRow"].as_u64() {
            let full = sample_diagnostics(
                model,
                &z_cal,
                &y.select_rows(&cal),
                &x_other,
                &y_other,
                options,
            )
            .unwrap();
            y_other.data[row as usize] = f64::NAN;
            let gap = sample_diagnostics(
                model,
                &z_cal,
                &y.select_rows(&cal),
                &x_other,
                &y_other,
                options,
            )
            .unwrap();
            let k = n_cal + row as usize;
            let (a, b) = (&gap.rows[k], &full.rows[k]);
            assert!(
                a.residual.is_nan() && a.studentized_residual.is_nan() && a.cooks_distance.is_nan(),
                "{name}"
            );
            assert_eq!(
                (a.t2, a.q, a.leverage, a.predicted),
                (b.t2, b.q, b.leverage, b.predicted),
                "{name}"
            );
            for (i, (u, v)) in gap.rows.iter().zip(&full.rows).enumerate() {
                if i != k {
                    assert_eq!(
                        u.cooks_distance.to_bits(),
                        v.cooks_distance.to_bits(),
                        "{name}"
                    );
                    assert_eq!(format!("{u:?}"), format!("{v:?}"), "{name}: row {i}");
                }
            }
            continue;
        }
        let d = sample_diagnostics(
            model,
            &z_cal,
            &y.select_rows(&cal),
            &x_other,
            &y_other,
            options,
        )
        .unwrap_or_else(|e| panic!("{name}: {e}"));
        let tol = &case["tolerance"];
        let columns: [(
            &str,
            fn(&patworks_core::sample_diagnostics::SampleRow) -> f64,
        ); 6] = [
            ("Predicted", |r| r.predicted),
            ("Leverage", |r| r.leverage),
            ("StudentizedResidual", |r| r.studentized_residual),
            ("T2", |r| r.t2),
            ("Q", |r| r.q),
            ("CooksDistance", |r| r.cooks_distance),
        ];
        for (key, get) in columns {
            if expect.get(key).is_some() {
                let actual: Vec<f64> = d.rows.iter().map(get).collect();
                let e = flat(&expect[key]);
                let (abs, rel) = (tol["abs"].as_f64().unwrap(), tol["rel"].as_f64().unwrap());
                assert_close(&format!("{name} {key}"), &actual, &e, abs, rel);
                for (a, e) in actual.iter().zip(&e) {
                    if e.is_finite() && e.abs() > 1e-6 {
                        worst_rel = worst_rel.max((a - e).abs() / e.abs());
                    }
                }
            }
        }
        let l = &d.limits;
        if let Some(c) = expect["T2CalibrationLimit"].as_f64() {
            let rel = tol["t2LimitRel"]
                .as_f64()
                .or(expect["calRel"].as_f64())
                .unwrap();
            assert_close(name, &[l.t2_calibration_limit], &[c], 0.0, rel);
            let rel = tol["t2LimitRel"]
                .as_f64()
                .or(expect["predRel"].as_f64())
                .unwrap();
            assert_close(
                name,
                &[l.t2_prediction_limit],
                &[number(&expect["T2PredictionLimit"])],
                0.0,
                rel,
            );
        }
        if let Some(c) = expect["QCritical"].as_f64() {
            assert_close(
                name,
                &[l.q_critical],
                &[c],
                0.0,
                tol["qCriticalRel"].as_f64().unwrap(),
            );
            assert_eq!(l.cooks_d_cutoff, 4.0 / 14.0);
            assert_eq!(l.studentized_cutoff, 2.0);
            // Training references, residuals and the scaled columns.
            for (i, r) in d.rows.iter().enumerate() {
                assert_eq!(r.reference, y_all[i]);
                assert!((r.residual - (r.reference - r.predicted)).abs() <= 1e-14);
                let limit = if r.training {
                    l.t2_calibration_limit
                } else {
                    l.t2_prediction_limit
                };
                assert_eq!(r.reduced_t2, r.t2 / limit);
                assert_eq!(r.reduced_q, r.q / l.q_critical);
                assert_eq!(r.abs_studentized_y, r.studentized_residual.abs());
                assert_eq!(r.training, i < n_cal);
                assert_eq!(r.cooks_distance.is_nan(), !r.training);
            }
        }
        if let Some(outside) = expect["outside"].as_array() {
            let flags: Vec<bool> = d.rows.iter().map(|r| r.reduced_t2 > 1.0).collect();
            let e: Vec<bool> = outside.iter().map(|v| v.as_bool().unwrap()).collect();
            assert_eq!(flags, e, "{name}: T² flags");
        }
        if let Some(rel) = expect["relTol"].as_f64() {
            // farTestRowIsFiniteAndFlagged, closed forms on the port's PLS.
            let Models::Pls(m) = &models else { panic!() };
            let tcal = m.transform(&z_cal).unwrap();
            let t = m.transform(&x_other).unwrap();
            let h = 1.0 / n_cal as f64 + quad_uncentred(&tcal, t.row(0));
            let e: Vec<f64> = (0..n_cal)
                .map(|i| y_all[i] - m.predict(&z_cal).unwrap()[i])
                .collect();
            let s2 = e.iter().map(|v| v * v).sum::<f64>() / (n_cal as f64 - 3.0);
            let far = d.rows.last().unwrap();
            let expected =
                (y_other.data[0] - m.predict(&x_other).unwrap()[0]) / (s2 * (1.0 + h)).sqrt();
            assert!(far.studentized_residual.is_finite());
            assert_close(name, &[far.studentized_residual], &[expected], 0.0, rel);
            assert!(h > expect["leverageAbove"].as_f64().unwrap());
            assert_close(name, &[far.leverage], &[h], 0.0, rel);
            assert!(far.cooks_distance.is_nan());
            assert_eq!(far.archetype, Archetype::InfluentialAssaySuspect);
            assert_eq!(
                far.archetype.as_str(),
                expect["archetype"].as_str().unwrap()
            );
        }
        if let Some(stable) = expect["stable"].as_u64() {
            // rankDeficientPLSUsesItsStableComponentsThroughout.
            let Models::Pls(m) = &models else { panic!() };
            assert_eq!(
                m.max_stable_components,
                expect["maxStable"].as_u64().unwrap() as usize
            );
            assert_eq!(l.stable_components, stable as usize);
            assert_eq!(l.num_components, 3);
            let (cal_limit, pred_limit) = hotelling_limits(n_cal, 2, 0.95);
            assert_close(name, &[l.t2_calibration_limit], &[cal_limit], 0.0, 1e-12);
            assert_close(name, &[l.t2_prediction_limit], &[pred_limit], 0.0, 1e-10);
            let scores = m.x_scores.select_columns(0, 2);
            let var = patworks_core_column_variances(&scores);
            let t2: Vec<f64> = (0..n_cal)
                .map(|i| (0..2).map(|c| scores.get(i, c).powi(2) / var[c]).sum())
                .collect();
            let train: Vec<&_> = d.rows.iter().filter(|r| r.training).collect();
            assert_close(
                name,
                &train.iter().map(|r| r.t2).collect::<Vec<_>>(),
                &t2,
                0.0,
                expect["t2Rel"].as_f64().unwrap(),
            );
            // Cook (1977) on [1 T1 T2], p' = 3.
            let design = with_ones(&scores);
            let basis = orthonormal_columns(&design);
            let h: Vec<f64> = (0..n_cal)
                .map(|i| basis.iter().map(|b| b[i] * b[i]).sum())
                .collect();
            let fitted: Vec<f64> = (0..n_cal)
                .map(|i| {
                    basis
                        .iter()
                        .map(|b| b[i] * b.iter().zip(&y_all).map(|(u, v)| u * v).sum::<f64>())
                        .sum()
                })
                .collect();
            let e: Vec<f64> = (0..n_cal).map(|i| y_all[i] - fitted[i]).collect();
            let s2 = e.iter().map(|v| v * v).sum::<f64>() / (n_cal as f64 - 3.0);
            let cook: Vec<f64> = (0..n_cal)
                .map(|i| e[i] * e[i] / (3.0 * s2) * h[i] / (1.0 - h[i]).powi(2))
                .collect();
            assert_close(
                name,
                &train.iter().map(|r| r.cooks_distance).collect::<Vec<_>>(),
                &cook,
                0.0,
                expect["cookRel"].as_f64().unwrap(),
            );
            assert_close(
                name,
                &train.iter().map(|r| r.leverage).collect::<Vec<_>>(),
                &h,
                0.0,
                expect["leverageRel"].as_f64().unwrap(),
            );
            assert!(d
                .rows
                .iter()
                .filter(|r| !r.training)
                .all(|r| r.cooks_distance.is_nan()));
        }
    }
    eprintln!("sampleDiagnostics: largest relative difference from PATworks' NumPy oracle {worst_rel:.2e}");
}

/// t inv(T'T) t' of the uncentred calibration scores (centred scores have
/// mean zero for a centred PLS, so this is the test's expression).
fn quad_uncentred(t: &Mat, row: &[f64]) -> f64 {
    let a = t.cols;
    let mut g = vec![0.0; a * a];
    for i in 0..t.rows {
        for r in 0..a {
            for c in 0..a {
                g[r * a + c] += t.get(i, r) * t.get(i, c);
            }
        }
    }
    // 2 x 2 (or small) inverse by Gauss-Jordan.
    let mut m = g.clone();
    let mut inv = vec![0.0; a * a];
    for i in 0..a {
        inv[i * a + i] = 1.0;
    }
    for col in 0..a {
        let p = m[col * a + col];
        for c in 0..a {
            m[col * a + c] /= p;
            inv[col * a + c] /= p;
        }
        for r in 0..a {
            if r != col {
                let f = m[r * a + col];
                for c in 0..a {
                    m[r * a + c] -= f * m[col * a + c];
                    inv[r * a + c] -= f * inv[col * a + c];
                }
            }
        }
    }
    (0..a)
        .map(|r| row[r] * (0..a).map(|c| inv[r * a + c] * row[c]).sum::<f64>())
        .sum()
}

#[test]
fn influence_refuses_rows_that_are_not_the_calibration_rows() {
    let fixture = fixture();
    let case = &fixture["regressionInfluence"][0];
    let x = matrix(&case["X"]);
    let y = matrix(&case["Y"]);
    let id = "patworks:diagnostics:InfluenceCalibrationOnly";
    // PLS: fewer rows, shifted X, shifted Y.
    let pls = Pls2::fit(
        &x,
        &y,
        &Pls2Options {
            num_components: 2,
            scale: false,
            algorithm: Algorithm::Ikpls1,
        },
    )
    .unwrap();
    let m = Regression::Pls2(&pls);
    let n = x.rows;
    let fewer: Vec<usize> = (0..n - 1).collect();
    assert_eq!(
        regression_influence(
            m,
            &x.select_rows(&fewer),
            &y.select_rows(&fewer),
            None,
            None
        )
        .unwrap_err()
        .id,
        id
    );
    let mut shifted = x.clone();
    shifted.data.iter_mut().for_each(|v| *v += 1.0);
    assert_eq!(
        regression_influence(m, &shifted, &y, None, None)
            .unwrap_err()
            .id,
        id
    );
    let mut y3 = y.clone();
    y3.data.iter_mut().for_each(|v| *v += 3.0);
    assert_eq!(
        regression_influence(m, &x, &y3, None, None).unwrap_err().id,
        id
    );
    // PCR: reordered rows.
    let pcr = Pcr::fit(&x, &y.column(0), 2, RegressionOptions::default()).unwrap();
    let order: Vec<usize> = (0..n).rev().collect();
    assert_eq!(
        regression_influence(
            Regression::Pcr(&pcr),
            &x.select_rows(&order),
            &column(&y, 0).select_rows(&order),
            None,
            None
        )
        .unwrap_err()
        .id,
        id
    );
    // MLR: responses inconsistent with the fit (same means).
    let mlr = Mlr::fit(&x, &y.column(0), RegressionOptions::default()).unwrap();
    let mut changed = column(&y, 0);
    for i in 0..n {
        changed.data[i] += 2.0 * x.get(i, 0);
    }
    // Keep the mean: PATworks' Y + X(:,1)*[2 3] also moves it, so either check fires.
    assert_eq!(
        regression_influence(Regression::Mlr(&mlr), &x, &changed, None, None)
            .unwrap_err()
            .id,
        id
    );
    // Status of a refit and the RefitStatus text.
    assert_eq!(RefitStatus::NotRequested.as_str(), "not-requested");
}
