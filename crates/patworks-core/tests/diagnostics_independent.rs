//! Influence, studentized residuals, sample, latent and ellipse diagnostics
//! against an independent recomputation on beer
//! (tools/make_diagnostics_reference.py: NumPy, SciPy, scikit-learn,
//! ikpls), for PLS1, PLS with two responses, PCR, MLR and PCA after SNV, a
//! column standardisation or nothing.
//!
//! Tolerance: every statistic relative to the largest magnitude of its
//! array, limits relative to themselves, at most 1e-10 (the worst is
//! printed). The two implementations fit their models independently (ikpls
//! and NumPy's LAPACK SVD against the port's IKPLS and Jacobi SVD), so they
//! agree to rounding (worst 7.6e-13 on the build VM); the deletion refits,
//! differences of nearly equal predictions, lose the most digits.

mod common;

use common::{flat, load, load_beer, matrix};
use patworks_core::influence::{regression_influence, RefitPlan, Regression};
use patworks_core::latent_diagnostics::{latent_diagnostics, score_ellipse};
use patworks_core::outliers::Latent;
use patworks_core::pipeline::Preprocessing;
use patworks_core::sample_diagnostics::{
    sample_diagnostics, SampleDiagnosticsOptions, StudentizedResiduals,
};
use patworks_core::supervised_pipeline::{Chain, ChainItem};
use patworks_core::{Mat, Mlr, Pca, Pcr, Pls, Pls2, Pls2Options, RegressionOptions};
use serde_json::Value;

const LIMIT: f64 = 1e-10;

fn prefix(name: &str) -> Preprocessing {
    let text = match name {
        "snv" => r#"[{"step":"SNV"}]"#,
        "standardScaler" => r#"[{"step":"StandardScaler"}]"#,
        _ => "[]",
    };
    Preprocessing::from_json(&patworks_core::json::Value::parse(text).unwrap()).unwrap()
}

fn relative(actual: &[f64], expected: &[f64]) -> f64 {
    assert_eq!(actual.len(), expected.len());
    let scale = expected
        .iter()
        .filter(|v| v.is_finite())
        .fold(0.0f64, |m, v| m.max(v.abs()));
    let mut worst = 0.0f64;
    for (a, e) in actual.iter().zip(expected) {
        if e.is_nan() {
            assert!(a.is_nan(), "expected NaN, got {a}");
        } else {
            worst = worst.max((a - e).abs() / scale);
        }
    }
    worst
}

struct Check {
    worst: f64,
    failures: Vec<String>,
}

impl Check {
    fn record(&mut self, what: String, value: f64) {
        self.worst = self.worst.max(value);
        if value.is_nan() || value > LIMIT {
            self.failures.push(format!("{what}: {value:.2e}"));
        }
    }
}

fn select_columns(x: &Mat, columns: &[usize]) -> Mat {
    let mut out = Mat::zeros(x.rows, columns.len());
    for i in 0..x.rows {
        for (k, &c) in columns.iter().enumerate() {
            out.data[i * columns.len() + k] = x.get(i, c);
        }
    }
    out
}

#[test]
fn diagnostics_match_an_independent_recomputation() {
    let beer = load_beer();
    let x_raw = matrix(&beer["calibration"]["X"]);
    let xt_raw = matrix(&beer["test"]["X"]);
    let fixture = load("diagnostics_independent.json");
    let confidence = fixture["confidence"].as_f64().unwrap();
    let mut check = Check {
        worst: 0.0,
        failures: Vec::new(),
    };
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap().to_string();
        let kind = case["model"].as_str().unwrap();
        let steps = prefix(case["prefix"].as_str().unwrap());
        let (fit, xc) = steps.fit_transform(&x_raw, None).unwrap();
        let xt = fit.transform(&xt_raw).unwrap();
        let a = case["components"].as_u64().unwrap_or(0) as usize;
        if kind == "pca" {
            let pca = Pca::fit(&xc, Some(a)).unwrap();
            latent_checks(
                &mut check,
                &name,
                Latent::Pca(&pca),
                &xc,
                &xt,
                &case["latent"],
                confidence,
            );
            let scores = pca.transform(&xc).unwrap();
            let points = pca.transform(&xt).unwrap();
            for e in case["ellipses"].as_array().unwrap() {
                let components: Vec<usize> = e["components"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_u64().unwrap() as usize - 1)
                    .collect();
                let got =
                    score_ellipse(&scores, &components, confidence, Some(&points), 241).unwrap();
                let label = format!("{name} ellipse {components:?}");
                check.record(
                    format!("{label} limit"),
                    relative(&[got.limit], &[e["limit"].as_f64().unwrap()]),
                );
                check.record(
                    format!("{label} center"),
                    // The mean of centred scores is rounding noise: relative to the radii.
                    got.center
                        .iter()
                        .zip(flat(&e["center"]))
                        .map(|(a, b)| (a - b).abs())
                        .fold(0.0, f64::max)
                        / got.radii.iter().fold(0.0f64, |m, r| m.max(*r)),
                );
                check.record(
                    format!("{label} covariance"),
                    relative(&got.covariance.data, &flat(&e["covariance"])),
                );
                check.record(
                    format!("{label} radii"),
                    relative(&got.radii, &flat(&e["radii"])),
                );
                check.record(
                    format!("{label} curve"),
                    relative(&got.curve.data, &flat(&e["curve"])),
                );
                let outside: Vec<bool> = e["outside"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_bool().unwrap())
                    .collect();
                assert_eq!(got.outside, outside, "{label}");
            }
            continue;
        }
        let y = if kind == "mlr" {
            Mat::new(x_raw.rows, 1, flat(&beer["calibration"]["y"])).unwrap()
        } else {
            matrix(&case["Y"])
        };
        let columns: Option<Vec<usize>> = case["columns"]
            .as_array()
            .map(|c| c.iter().map(|v| v.as_u64().unwrap() as usize).collect());
        let (mlr, pcr, pls, pls2);
        let model = match kind {
            "mlr" => {
                let z = select_columns(&xc, columns.as_ref().unwrap());
                mlr = Mlr::fit(&z, &y.column(0), RegressionOptions::default()).unwrap();
                Regression::Mlr(&mlr)
            }
            "pcr" => {
                pcr = Pcr::fit(&xc, &y.column(0), a, RegressionOptions::default()).unwrap();
                Regression::Pcr(&pcr)
            }
            "pls" => {
                pls = Pls::fit(&xc, &y.column(0), a, false).unwrap();
                Regression::Pls(&pls)
            }
            _ => {
                pls2 = Pls2::fit(
                    &xc,
                    &y,
                    &Pls2Options {
                        num_components: a,
                        scale: false,
                        algorithm: patworks_core::pls2::Algorithm::Ikpls1,
                    },
                )
                .unwrap();
                Regression::Pls2(&pls2)
            }
        };
        // MLR on 8 wavelengths: the model input is those columns, and the
        // refit's preprocessing selects them after the prefix.
        let (input, refit_steps) = match &columns {
            Some(c) => {
                let mut text = String::from(match case["prefix"].as_str().unwrap() {
                    "snv" => r#"[{"step":"SNV"},"#,
                    _ => "[",
                });
                text.push_str(&format!(
                    r#"{{"step":"IndexSelector","features":{:?}}}]"#,
                    c
                ));
                (
                    select_columns(&xc, c),
                    Preprocessing::from_json(&patworks_core::json::Value::parse(&text).unwrap())
                        .unwrap(),
                )
            }
            None => (xc.clone(), steps.clone()),
        };
        let conditional = regression_influence(model, &input, &y, None, None).unwrap();
        for (path, expected) in case["cookConditional"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            check.record(
                format!("{name} Cook path {}", path + 1),
                relative(&conditional.cooks_distance[path].data, &flat(expected)),
            );
            check.record(
                format!("{name} leverage path {}", path + 1),
                relative(&conditional.leverage[path], &flat(&case["leverage"][path])),
            );
            assert_eq!(
                conditional.design_rank[path] as u64,
                case["designRank"][path].as_u64().unwrap(),
                "{name}"
            );
        }
        let chain = Chain {
            items: vec![ChainItem::Steps(refit_steps.clone())],
        };
        let plan = RefitPlan {
            x: &x_raw,
            axis: None,
            chain: &chain,
            groups: None,
            rows: None,
            responses: None,
        };
        let refit = regression_influence(model, &input, &y, None, Some(&plan)).unwrap();
        let last = refit.counts.len() - 1;
        assert!(
            refit
                .refit_status
                .iter()
                .flatten()
                .all(|s| s.as_str() == "ok"),
            "{name}"
        );
        check.record(
            format!("{name} Cook refit"),
            relative(&refit.cooks_distance[last].data, &flat(&case["cookRefit"])),
        );
        if kind == "mlr" {
            // OLS without a learning prefix: the refit is the classical formula.
            check.record(
                format!("{name} refit = conditional"),
                relative(
                    &refit.cooks_distance[0].data,
                    &conditional.cooks_distance[0].data,
                ),
            );
            continue;
        }
        let response = case["response"].as_u64().unwrap() as usize;
        let yt = matrix(&case["YTest"]);
        if matches!(model, Regression::Pls(_) | Regression::Pls2(_)) {
            let s = StudentizedResiduals::fit(model, &xc, &y, confidence).unwrap();
            check.record(
                format!("{name} studentized workset"),
                relative(
                    &s.values(model, &xc, &y, true).unwrap(),
                    &flat(&case["studentizedWorkset"]),
                ),
            );
            check.record(
                format!("{name} studentized new"),
                relative(
                    &s.values(model, &xt, &yt, false).unwrap(),
                    &flat(&case["studentizedNew"]),
                ),
            );
            check.record(
                format!("{name} studentized limit"),
                relative(
                    &[s.critical_value],
                    &[case["studentizedLimit"].as_f64().unwrap()],
                ),
            );
        }
        let options = SampleDiagnosticsOptions {
            confidence,
            response,
            refit: None,
        };
        let table = sample_diagnostics(model, &xc, &y, &xt, &yt, options).unwrap();
        let expected = case["table"].as_array().unwrap();
        let column = |k: usize| -> Vec<f64> {
            expected
                .iter()
                .map(|r| r[k].as_f64().unwrap_or(f64::NAN))
                .collect()
        };
        let got: [(&str, Vec<f64>); 10] = [
            (
                "reference",
                table.rows.iter().map(|r| r.reference).collect(),
            ),
            (
                "predicted",
                table.rows.iter().map(|r| r.predicted).collect(),
            ),
            ("leverage", table.rows.iter().map(|r| r.leverage).collect()),
            (
                "studentized",
                table.rows.iter().map(|r| r.studentized_residual).collect(),
            ),
            ("T2", table.rows.iter().map(|r| r.t2).collect()),
            ("Q", table.rows.iter().map(|r| r.q).collect()),
            (
                "Cook",
                table.rows.iter().map(|r| r.cooks_distance).collect(),
            ),
            (
                "reduced T2",
                table.rows.iter().map(|r| r.reduced_t2).collect(),
            ),
            (
                "reduced Q",
                table.rows.iter().map(|r| r.reduced_q).collect(),
            ),
            (
                "normalized Cook",
                table.rows.iter().map(|r| r.normalized_cooks_d).collect(),
            ),
        ];
        for (k, (what, values)) in got.iter().enumerate() {
            check.record(format!("{name} table {what}"), relative(values, &column(k)));
        }
        let archetypes: Vec<&str> = table.rows.iter().map(|r| r.archetype.as_str()).collect();
        let expected_archetypes: Vec<&str> =
            expected.iter().map(|r| r[10].as_str().unwrap()).collect();
        assert_eq!(archetypes, expected_archetypes, "{name}: archetypes");
        let l = &case["limits"];
        for (what, got, key) in [
            (
                "T2 calibration limit",
                table.limits.t2_calibration_limit,
                "t2Calibration",
            ),
            (
                "T2 prediction limit",
                table.limits.t2_prediction_limit,
                "t2Prediction",
            ),
            ("Q limit", table.limits.q_critical, "q"),
            ("Cook cutoff", table.limits.cooks_d_cutoff, "cook"),
        ] {
            check.record(
                format!("{name} {what}"),
                relative(&[got], &[l[key].as_f64().unwrap()]),
            );
        }
        let latent = model.latent().unwrap();
        latent_checks(
            &mut check,
            &name,
            latent,
            &xc,
            &xt,
            &case["latent"],
            confidence,
        );
    }
    eprintln!(
        "diagnostics: largest relative difference from the independent recomputation {:.2e}",
        check.worst
    );
    assert!(check.failures.is_empty(), "{}", check.failures.join("\n"));
}

fn latent_checks(
    check: &mut Check,
    name: &str,
    latent: Latent,
    xc: &Mat,
    xt: &Mat,
    expected: &Value,
    confidence: f64,
) {
    let d = latent_diagnostics(latent, xc, &[xt], None, confidence).unwrap();
    assert!(d.valid_components.iter().all(|v| *v), "{name}");
    let count = expected["q"].as_array().unwrap().len();
    assert_eq!(d.components, (1..=count).collect::<Vec<_>>(), "{name}");
    for c in 0..count {
        let label = format!("{name} latent {} components", c + 1);
        check.record(
            format!("{label} Q"),
            relative(&d.calibration.q.column(c), &flat(&expected["q"][c])),
        );
        check.record(
            format!("{label} T2"),
            relative(&d.calibration.t2.column(c), &flat(&expected["t2"][c])),
        );
        check.record(
            format!("{label} test Q"),
            relative(&d.others[0].q.column(c), &flat(&expected["qTest"][c])),
        );
        check.record(
            format!("{label} test T2"),
            relative(&d.others[0].t2.column(c), &flat(&expected["t2Test"][c])),
        );
        check.record(
            format!("{label} Q limit"),
            relative(&[d.q_limit[c]], &[expected["qLimit"][c].as_f64().unwrap()]),
        );
        check.record(
            format!("{label} T2 limit"),
            relative(
                &[d.t2_limit[c]],
                &[expected["t2Limit"][c].as_f64().unwrap()],
            ),
        );
    }
}
