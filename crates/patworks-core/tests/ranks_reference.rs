//! Limits that are order statistics, distances of classes close together and
//! detection limits with small error rates: PATworks' tests of 1.2.0
//! (`ranks_patworks.json`, tools/extract_ranks_fixtures.py) and SciPy
//! (`ranks_reference.json`, tools/make_ranks_reference.py). The same cases
//! run through the public API in tools/check_ranks.mjs.
//!
//! Tolerances: PATworks' own (in the fixture); 1e-14 relative against SciPy,
//! two evaluations of one quantile. Ranks and labels are exact.

use patworks_core::batch_monitor::{BatchMonitor, BatchMonitorOptions, LimitMethod};
use patworks_core::class_metrics::Labels;
use patworks_core::conformal::{Calibration, Method};
use patworks_core::json::Value;
use patworks_core::linear::RegressionOptions;
use patworks_core::lod::{limit_of_detection, LodModel, LodOptions};
use patworks_core::mlr::Mlr;
use patworks_core::pls2::Pls2Options;
use patworks_core::plsda::Plsda;
use patworks_core::Mat;

fn load(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// The value at a dotted path.
fn at<'a>(v: &'a Value, path: &str) -> &'a Value {
    path.split('.').fold(v, |v, key| {
        v.get_ci(key).unwrap_or_else(|| panic!("no {path}"))
    })
}

fn vector(v: &Value, path: &str) -> Vec<f64> {
    at(v, path).as_f64_vec().unwrap()
}

fn matrix(v: &Value, path: &str) -> Mat {
    let (rows, cols, data) = at(v, path).as_rows().unwrap();
    Mat::new(rows, cols, data).unwrap()
}

fn number(v: &Value, path: &str) -> f64 {
    at(v, path).as_f64().unwrap()
}

fn close(what: &str, actual: &[f64], expected: &[f64], tolerance: f64) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        let off = (a - e).abs();
        assert!(
            off <= tolerance,
            "{what}[{k}]: {a} against {e} (tolerance {tolerance:e})"
        );
    }
}

#[test]
fn an_attainable_coverage_has_its_own_rank() {
    let f = load("ranks_patworks.json");
    let calibration = Calibration {
        method: Method::Marginal,
        scores: Mat::new(99, 1, (1..=99).map(f64::from).collect()).unwrap(),
        count: 99,
        grouped: false,
        scale: vec![1.0],
        num_training_rows: 20,
        num_calibration_rows: 99,
    };
    let (_, _, ranks) = at(&f, "coverage.ranks").as_rows().unwrap();
    for pair in ranks.chunks(2) {
        let quantile = calibration.quantile(pair[0]).unwrap();
        // The scores are 1 to 99, so the width is the rank.
        assert_eq!(
            (quantile.rank as f64, quantile.widths[0]),
            (pair[1], pair[1]),
            "{}",
            pair[0]
        );
    }
}

#[test]
fn a_batch_limit_is_the_distance_its_confidence_names() {
    let f = load("ranks_patworks.json");
    let options = BatchMonitorOptions {
        num_components: number(&f, "ownRows.numComponents") as usize,
        confidence: number(&f, "ownRows.confidence"),
        limit_method: LimitMethod::Resubstitution,
        ..Default::default()
    };
    let monitor = BatchMonitor::fit(&options, &matrix(&f, "ownRows.X"), None).unwrap();
    let mut ordered = monitor.calibration_q.clone();
    ordered.sort_by(f64::total_cmp);
    let position = number(&f, "ownRows.position") as usize;
    assert_eq!(monitor.q_limit, ordered[position - 1]);
    assert!(ordered[position] > ordered[position - 1]);
}

#[test]
fn classes_close_together_and_far_from_the_mean_stay_apart() {
    let f = load("ranks_patworks.json");
    let labels = Labels::Numeric(vector(&f, "classes.labels"));
    let options = Pls2Options {
        num_components: 1,
        ..Default::default()
    };
    let model = Plsda::fit(&matrix(&f, "classes.X"), &labels, &options).unwrap();
    let query = matrix(&f, "classes.query");
    let label = Labels::Numeric(vec![number(&f, "classes.label")]);
    assert_eq!(model.predict(&query).unwrap(), label);
    let path = model.predict_class_path(&query).unwrap();
    assert_eq!(model.classes.select(&path.indices[0]), label);
    let (decisions, probabilities) = (
        vector(&f, "classes.decisions"),
        vector(&f, "classes.probabilities"),
    );
    close(
        "decisions",
        &path.decisions[0].data,
        &decisions,
        number(&f, "classes.decisionTol"),
    );
    let tolerance = number(&f, "classes.probabilityTol");
    close(
        "probabilities",
        &path.probabilities[0].data,
        &probabilities,
        tolerance,
    );
}

#[test]
fn small_error_rates_keep_their_digits() {
    let f = load("ranks_patworks.json");
    let r = load("ranks_reference.json");
    let (x, y) = (matrix(&f, "detection.X"), vector(&f, "detection.y"));
    let model = Mlr::fit(&x, &y, RegressionOptions::default()).unwrap();
    let cases = at(&r, "multipliers").as_array().unwrap();
    let tails = vector(&f, "detection.tails");
    for case in cases {
        let (alpha, beta, k) = (
            number(case, "alpha"),
            number(case, "beta"),
            number(case, "k"),
        );
        let options = LodOptions {
            multiplier: None,
            alpha,
            beta,
            spectral_variance: Some(number(&f, "detection.spectralVariance")),
            response_variance: Some(number(&f, "detection.responseVariance")),
            ..Default::default()
        };
        let got = limit_of_detection(LodModel::Mlr(&model), &x, &y, &options)
            .unwrap()
            .multiplier;
        assert!(
            (got / k - 1.0).abs() <= 1e-14,
            "alpha {alpha}, beta {beta}: {got} against {k}"
        );
    }
    assert!(tails.iter().all(|t| cases
        .iter()
        .any(|c| number(c, "alpha") == *t && number(c, "beta") == *t)));
}
