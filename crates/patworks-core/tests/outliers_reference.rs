//! Outlier statistics and limits against PATworks' OutliersReferenceTest
//! fixtures (chemotools / ikpls / scikit-learn oracles), PCA, PLS and PLS-DA
//! models (two-response cases and PLS-DA through `Pls2`), with PATworks' documented departures
//! applied exactly as the MATLAB test applies them:
//! - Hotelling T²: PLS statistics are the upstream values times (N-1)/N
//!   (N-1 score variances); the limit is the upstream limit times (N+1)/N
//!   (the exact new-row limit).
//! - DModX: statistics are the upstream values times
//!   sqrt((Ncal-A-A0)/(Nmodel-A-A0)) and the limit uses the Ncal degrees.
//!
//! Tolerances AbsTol 2e-9 or RelTol 5e-9, as the MATLAB test.

use patworks_core::class_metrics::Labels;
use patworks_core::json::Value;
use patworks_core::outliers::{DModX, HotellingT2, Latent, Leverage, QLimit, QResiduals};
use patworks_core::pipeline::Preprocessing;
use patworks_core::pls2::{Algorithm, Pls2, Pls2Options};
use patworks_core::plsda::Plsda;
use patworks_core::specfun::f_quantile;
use patworks_core::{Mat, Pca, Pls};

fn matrix(v: &Value) -> Mat {
    match v.as_rows() {
        Some((r, c, d))
            if v.as_array()
                .is_some_and(|a| a.iter().all(|x| x.as_array().is_some())) =>
        {
            Mat::new(r, c, d).unwrap()
        }
        _ => {
            let d = v.as_f64_vec().unwrap();
            Mat::new(d.len(), 1, d).unwrap()
        }
    }
}

fn vector(v: &Value) -> Vec<f64> {
    match v {
        Value::Array(items) if items.first().is_some_and(|x| x.as_array().is_some()) => items
            .iter()
            .flat_map(|row| row.as_f64_vec().unwrap())
            .collect(),
        _ => v.as_f64_vec().unwrap(),
    }
}

fn close(what: &str, actual: &[f64], expected: &[f64], failures: &mut Vec<String>) -> f64 {
    if actual.len() != expected.len() {
        failures.push(format!(
            "{what}: length {} vs {}",
            actual.len(),
            expected.len()
        ));
        return f64::INFINITY;
    }
    let mut worst: f64 = 0.0;
    for (a, e) in actual.iter().zip(expected) {
        if a.is_nan() && e.is_nan() {
            continue;
        }
        let d = (a - e).abs();
        // In units of the MATLAB test's tolerance (AbsTol 2e-9 or RelTol 5e-9): pass <= 1.
        worst = worst.max(d / (2e-9f64).max(5e-9 * e.abs()));
        if !(d <= 2e-9 || d <= 5e-9 * e.abs()) {
            failures.push(format!("{what}: {a} vs {e}"));
            return worst;
        }
    }
    worst
}

#[test]
fn outlier_detectors_match_patworks_reference_cases() {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/outliers_reference.json"
    ))
    .unwrap();
    let fixture = Value::parse(&text).unwrap();
    let mut failures = Vec::new();
    let mut worst: f64 = 0.0;
    let cases = fixture.get_ci("cases").unwrap().as_array().unwrap();
    for case in cases {
        let name = case.get_ci("name").unwrap().as_str().unwrap();
        let kind = case.get_ci("modelKind").unwrap().as_str().unwrap();
        // PLS fitted on several responses goes through Pls2.
        let responses = case
            .get_ci("Ytrain")
            .unwrap()
            .as_array()
            .and_then(|rows| rows.first())
            .and_then(Value::as_array)
            .map_or(1, <[Value]>::len);
        let detector = case.get_ci("detectorKind").unwrap().as_str().unwrap();
        let model_options = case.get_ci("modelOptions").unwrap();
        let options = case.get_ci("detectorOptions").unwrap();
        let confidence = options
            .get_ci("Confidence")
            .and_then(Value::as_f64)
            .unwrap_or(0.95);
        let components = model_options
            .get_ci("NumComponents")
            .unwrap()
            .as_f64()
            .unwrap() as usize;

        // Prefix steps fitted on the model's training rows.
        let steps: Vec<Value> = case
            .get_ci("prefix")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|config| {
                let kind = config.get_ci("kind").unwrap().as_str().unwrap();
                let mut members = vec![("step".to_string(), Value::String(kind.to_string()))];
                if let Some(features) = config.get_ci("features") {
                    let zero_based = features
                        .as_f64_vec()
                        .unwrap()
                        .iter()
                        .map(|f| Value::Number(f - 1.0))
                        .collect();
                    members.push(("Features".into(), Value::Array(zero_based)));
                }
                Value::Object(members)
            })
            .collect();
        let chain = Preprocessing::from_json(&Value::Array(steps)).unwrap();
        let xtrain_raw = matrix(case.get_ci("Xtrain").unwrap());
        let (prefix, xtrain) = chain.fit_transform(&xtrain_raw, None).unwrap();
        let xcal = prefix
            .transform(&matrix(case.get_ci("Xcal").unwrap()))
            .unwrap();
        let xtest = prefix
            .transform(&matrix(case.get_ci("Xtest").unwrap()))
            .unwrap();

        let pca;
        let pls;
        let pls2;
        let plsda;
        let model = if kind == "pca" {
            pca = Pca::fit(&xtrain, Some(components)).unwrap();
            Latent::Pca(&pca)
        } else if kind == "plsda" {
            let labels = Labels::from_json(case.get_ci("Ytrain").unwrap()).unwrap();
            let options = Pls2Options {
                num_components: components,
                scale: true,
                algorithm: Algorithm::Ikpls1,
            };
            plsda = Plsda::fit(&xtrain, &labels, &options).unwrap();
            Latent::Pls2(&plsda.pls)
        } else {
            // Fixtures without Scale were generated with autoscaling; algorithm
            // 2 gives the same model as algorithm 1 in exact arithmetic.
            let scale = model_options
                .get_ci("Scale")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            if responses > 1 {
                let y = matrix(case.get_ci("Ytrain").unwrap());
                let algorithm = match model_options.get_ci("Algorithm").and_then(Value::as_f64) {
                    Some(a) if a == 2.0 => Algorithm::Ikpls2,
                    _ => Algorithm::Ikpls1,
                };
                pls2 = Pls2::fit(
                    &xtrain,
                    &y,
                    &Pls2Options {
                        num_components: components,
                        scale,
                        algorithm,
                    },
                )
                .unwrap();
                Latent::Pls2(&pls2)
            } else {
                let y = vector(case.get_ci("Ytrain").unwrap());
                pls = Pls::fit(&xtrain, &y, components, scale).unwrap();
                Latent::Pls(&pls)
            }
        };
        let n = case.get_ci("numSamples").unwrap().as_f64().unwrap();
        let expected = |field: &str| vector(case.get_ci(field).unwrap());
        let critical = expected("criticalValue")[0];
        let (cal, test, limit) = match detector {
            "HotellingT2" => {
                let d = HotellingT2::fit(model, confidence).unwrap();
                let scale = if kind == "pca" { 1.0 } else { (n - 1.0) / n };
                let scaled = |v: Vec<f64>| v.into_iter().map(|x| x * scale).collect::<Vec<_>>();
                (
                    (
                        d.statistics(model, &xcal).unwrap(),
                        scaled(expected("calStats")),
                    ),
                    (
                        d.statistics(model, &xtest).unwrap(),
                        scaled(expected("testStats")),
                    ),
                    (d.critical_value(), critical * (n + 1.0) / n),
                )
            }
            "QResiduals" => {
                let method = match options
                    .get_ci("Method")
                    .and_then(Value::as_str)
                    .unwrap_or("jackson-mudholkar")
                {
                    "chi-square" => QLimit::ChiSquare,
                    "percentile" => QLimit::Percentile,
                    _ => QLimit::JacksonMudholkar,
                };
                let d = QResiduals::fit(model, &xcal, method, confidence).unwrap();
                (
                    (d.statistics(model, &xcal).unwrap(), expected("calStats")),
                    (d.statistics(model, &xtest).unwrap(), expected("testStats")),
                    (d.critical_value, critical),
                )
            }
            "DModX" => {
                let centered = options
                    .get_ci("MeanCentered")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let d = DModX::fit(model, &xcal, centered, confidence).unwrap();
                let a = components as f64;
                let a0 = f64::from(u8::from(centered));
                let degrees = case.get_ci("numModelFeatures").unwrap().as_f64().unwrap() - a;
                let sample_degrees = xcal.rows as f64 - a - a0;
                let factor = (sample_degrees / (n - a - a0)).sqrt();
                let scaled = |v: Vec<f64>| v.into_iter().map(|x| x * factor).collect::<Vec<_>>();
                let sse = expected("trainSSE")[0];
                worst = worst.max(close(
                    &format!("{name} train SSE"),
                    &[d.train_sse],
                    &[sse],
                    &mut failures,
                ));
                (
                    (
                        d.statistics(model, &xcal, false).unwrap(),
                        scaled(expected("calStats")),
                    ),
                    (
                        d.statistics(model, &xtest, false).unwrap(),
                        scaled(expected("testStats")),
                    ),
                    (
                        d.critical_value,
                        f_quantile(confidence, degrees, sample_degrees * degrees).sqrt(),
                    ),
                )
            }
            _ => {
                let d = Leverage::fit(model, &xcal, confidence).unwrap();
                (
                    (
                        patworks_core::outliers::leverage(model, &xcal).unwrap(),
                        expected("calStats"),
                    ),
                    (
                        patworks_core::outliers::leverage(model, &xtest).unwrap(),
                        expected("testStats"),
                    ),
                    (d.critical_value, critical),
                )
            }
        };
        worst = worst.max(close(
            &format!("{name} critical value"),
            &[limit.0],
            &[limit.1],
            &mut failures,
        ));
        worst = worst.max(close(
            &format!("{name} calibration statistics"),
            &cal.0,
            &cal.1,
            &mut failures,
        ));
        worst = worst.max(close(
            &format!("{name} test statistics"),
            &test.0,
            &test.1,
            &mut failures,
        ));
    }
    println!(
        "outlier detectors: {} cases (PCA, PLS1, two-response PLS and PLS-DA), worst error {worst:.1e} of the tolerance",
        cases.len()
    );
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
