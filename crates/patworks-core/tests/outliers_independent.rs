//! Outlier statistics and limits against an independent recomputation on
//! beer (tools/make_outlier_reference.py: NumPy, scikit-learn, scipy.stats
//! quantiles, ikpls), PCA and PLS1 with 4 and 8 components, raw and SNV,
//! 95 % and 99 %.

use patworks_core::json::Value;
use patworks_core::outliers::{DModX, HotellingT2, Latent, QLimit, QResiduals};
use patworks_core::{snv, Mat, Pca, Pls};

fn rows(v: &Value) -> Mat {
    let (r, c, d) = v.as_rows().unwrap();
    Mat::new(r, c, d).unwrap()
}

fn relative(actual: &[f64], expected: &[f64]) -> f64 {
    let scale = expected.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    actual
        .iter()
        .zip(expected)
        .map(|(a, e)| (a - e).abs())
        .fold(0.0, f64::max)
        / scale
}

#[test]
fn outlier_statistics_match_an_independent_recomputation() {
    let beer = Value::parse(
        &std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../web/data/beer.json"
        ))
        .unwrap(),
    )
    .unwrap();
    let x_raw = rows(beer.get_ci("calibration").unwrap().get_ci("X").unwrap());
    let y = beer
        .get_ci("calibration")
        .unwrap()
        .get_ci("y")
        .unwrap()
        .as_f64_vec()
        .unwrap();
    let xt_raw = rows(beer.get_ci("test").unwrap().get_ci("X").unwrap());
    let fixture = Value::parse(
        &std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/outliers_independent.json"
        ))
        .unwrap(),
    )
    .unwrap();
    let mut worst: f64 = 0.0;
    let mut failures = Vec::new();
    for case in fixture.get_ci("cases").unwrap().as_array().unwrap() {
        let name = case.get_ci("name").unwrap().as_str().unwrap();
        let get = |k: &str| case.get_ci(k).unwrap();
        let a = get("components").as_f64().unwrap() as usize;
        let confidence = get("confidence").as_f64().unwrap();
        let (x, xt) = if get("preprocess").as_str() == Some("snv") {
            (snv(&x_raw).unwrap(), snv(&xt_raw).unwrap())
        } else {
            (x_raw.clone(), xt_raw.clone())
        };
        let pca;
        let pls;
        let model = if get("model").as_str() == Some("pca") {
            pca = Pca::fit(&x, Some(a)).unwrap();
            Latent::Pca(&pca)
        } else {
            pls = Pls::fit(&x, &y, a, false).unwrap();
            Latent::Pls(&pls)
        };
        let t2 = HotellingT2::fit(model, confidence).unwrap();
        let qjm = QResiduals::fit(model, &x, QLimit::JacksonMudholkar, confidence).unwrap();
        let qbox = QResiduals::fit(model, &x, QLimit::ChiSquare, confidence).unwrap();
        let qpct = QResiduals::fit(model, &x, QLimit::Percentile, confidence).unwrap();
        let dmodx = DModX::fit(model, &x, true, confidence).unwrap();
        let v = |k: &str| get(k).as_f64_vec().unwrap();
        let s = |k: &str| get(k).as_f64().unwrap();
        // Statistics relative to their largest value; limits relative to themselves.
        let checks = [
            (
                "T² calibration",
                relative(&t2.statistics(model, &x).unwrap(), &v("t2Cal")),
                1e-9,
            ),
            (
                "T² test",
                relative(&t2.statistics(model, &xt).unwrap(), &v("t2Test")),
                1e-9,
            ),
            (
                "T² new-row limit",
                relative(&[t2.prediction_limit], &[s("t2PredictionLimit")]),
                1e-12,
            ),
            (
                "T² calibration limit",
                relative(&[t2.calibration_limit], &[s("t2CalibrationLimit")]),
                1e-12,
            ),
            (
                "Q calibration",
                relative(&qjm.statistics(model, &x).unwrap(), &v("qCal")),
                1e-9,
            ),
            (
                "Q test",
                relative(&qjm.statistics(model, &xt).unwrap(), &v("qTest")),
                1e-9,
            ),
            (
                "Q Jackson-Mudholkar limit",
                relative(&[qjm.critical_value], &[s("qJacksonMudholkar")]),
                1e-9,
            ),
            (
                "Q chi-square limit",
                relative(&[qbox.critical_value], &[s("qChiSquare")]),
                1e-9,
            ),
            (
                "Q percentile limit",
                relative(&[qpct.critical_value], &[s("qPercentile")]),
                1e-9,
            ),
            (
                "DModX calibration",
                relative(&dmodx.statistics(model, &x, true).unwrap(), &v("dmodxCal")),
                1e-9,
            ),
            (
                "DModX test",
                relative(
                    &dmodx.statistics(model, &xt, false).unwrap(),
                    &v("dmodxTest"),
                ),
                1e-9,
            ),
            (
                "DModX limit",
                relative(&[dmodx.critical_value], &[s("dmodxLimit")]),
                1e-12,
            ),
        ];
        for (what, error, tolerance) in checks {
            worst = worst.max(error);
            if !(error <= tolerance) {
                failures.push(format!(
                    "{name} {what}: relative {error:.2e} > {tolerance:.0e}"
                ));
            }
        }
    }
    println!("independent outlier references: worst relative difference {worst:.1e}");
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
