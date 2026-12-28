//! Limits that are order statistics, distances of classes and neighbours
//! close together, detection limits with small error rates, and p-values and
//! Q limits in extreme units: PATworks' tests of 1.2.0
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
use patworks_core::knn::{neighbor_search, DistanceWeight, KnnOptions, KnnRegressor};
use patworks_core::linear::RegressionOptions;
use patworks_core::lod::{limit_of_detection, LodModel, LodOptions};
use patworks_core::mlr::Mlr;
use patworks_core::outliers::{jackson_mudholkar, Latent, QResiduals};
use patworks_core::pca::Pca;
use patworks_core::permutation::{randomization_test, Loss, RandomizationOptions};
use patworks_core::pls2::Pls2Options;
use patworks_core::plsda::Plsda;
use patworks_core::regressors::lw_pls;
use patworks_core::simca::{Simca, SimcaOptions};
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
            response_variance: Some(vec![number(&f, "detection.responseVariance")]),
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

fn scaled(x: &Mat, unit: f64) -> Mat {
    Mat::new(x.rows, x.cols, x.data.iter().map(|v| v * unit).collect()).unwrap()
}

#[test]
fn stored_rows_and_close_rows_keep_their_distances() {
    let f = load("ranks_patworks.json");
    let (x, y) = (matrix(&f, "neighbours.stored"), vector(&f, "neighbours.y"));
    let options = KnnOptions {
        num_neighbors: number(&f, "neighbours.k") as usize,
        weight: DistanceWeight::Inverse,
        ..Default::default()
    };
    let responses = Mat::new(y.len(), 1, y.clone()).unwrap();
    let model = KnnRegressor::fit(&x, &responses, &options).unwrap();
    let found = model.find_neighbors(&x).unwrap();
    for i in 0..x.rows {
        assert_eq!(
            (found.index[i * found.k], found.distance[i * found.k]),
            (i, 0.0),
            "row {i}"
        );
    }
    assert_eq!(model.predict(&x).unwrap().data, y);

    // One remote row must not merge the neighbours of the others.
    let (rows, query) = (matrix(&f, "neighbours.x"), matrix(&f, "neighbours.query"));
    let index = matrix(&f, "neighbours.index").data; // MATLAB's, from 1
    let distance = matrix(&f, "neighbours.distance").data;
    let tolerance = number(&f, "neighbours.absTol");
    let found = neighbor_search(&query, &rows, 2, false);
    assert_eq!(
        found
            .index
            .iter()
            .map(|k| *k as f64 + 1.0)
            .collect::<Vec<_>>(),
        index
    );
    close("distance", &found.distance, &distance, tolerance);
    let (local, away) = lw_pls::neighbor_search(&query, &rows, 2);
    assert_eq!(local.concat(), found.index);
    close(
        "distance in LocallyWeightedPLS",
        &away.concat(),
        &distance,
        tolerance,
    );
}

#[test]
fn a_p_value_does_not_depend_on_the_units() {
    let f = load("ranks_patworks.json");
    let (units, rows) = (
        vector(&f, "randomization.units"),
        number(&f, "randomization.rows") as usize,
    );
    let tolerance = number(&f, "randomization.relTol");
    let zero = Mat::zeros(rows, units.len());
    let b = Mat::new(rows, units.len(), units.repeat(rows)).unwrap();
    for loss in [Loss::Squared, Loss::Absolute] {
        let options = RandomizationOptions {
            loss,
            ..Default::default()
        };
        let r = randomization_test(&zero, &zero, &b, &options).unwrap();
        assert_eq!(
            r.p_value,
            vec![number(&f, "randomization.pValue"); units.len()]
        );
        for (c, unit) in units.iter().enumerate() {
            assert!(
                (r.score_b[c] / unit - 1.0).abs() <= tolerance,
                "score in {unit:e}: {}",
                r.score_b[c]
            );
            assert_eq!(r.score_a[c], 0.0);
        }
        // Every column has the same signs, so its null values are those of the first times the unit.
        let power = if loss == Loss::Squared { 2 } else { 1 };
        let expected = units[2].powi(power);
        assert!(
            (r.difference[2] / expected - 1.0).abs() <= tolerance,
            "{}",
            r.difference[2]
        );
        for row in r.null.data.chunks(units.len()) {
            assert!((row[2] - row[0] * expected).abs() <= 1e-14 * expected);
        }
    }
}

#[test]
fn q_limits_hold_in_extreme_units() {
    let f = load("ranks_patworks.json");
    let (x, rows) = (matrix(&f, "qLimits.X"), matrix(&f, "qLimits.rows"));
    let (jackson, chi) = (number(&f, "qLimits.jackson"), number(&f, "qLimits.box"));
    let tolerance = number(&f, "qLimits.relTol");
    for unit in vector(&f, "qLimits.units") {
        let calibration = scaled(&x, unit);
        let pca = Pca::fit(&calibration, Some(1)).unwrap();
        let limits = QResiduals::limits(Latent::Pca(&pca), &calibration, 0.95).unwrap();
        for (what, limit, expected) in [
            ("Jackson-Mudholkar", limits[0], jackson),
            ("chi-square", limits[1], chi),
        ] {
            let got = limit / (unit * unit);
            assert!(
                (got / expected - 1.0).abs() <= tolerance,
                "{what} in {unit:e}: {got} against {expected}"
            );
        }
        let alone = jackson_mudholkar(&[2.0 / 3.0 * unit * unit], 0.95) / (unit * unit);
        assert!(
            (alone / jackson - 1.0).abs() <= tolerance,
            "from the eigenvalue in {unit:e}: {alone}"
        );
        let residuals = QResiduals::fit(
            Latent::Pca(&pca),
            &calibration,
            patworks_core::outliers::QLimit::JacksonMudholkar,
            0.95,
        )
        .unwrap();
        let q = residuals
            .statistics(Latent::Pca(&pca), &scaled(&rows, unit))
            .unwrap();
        assert!(q[0] <= limits[0] && q[1] > limits[0], "in {unit:e}: {q:?}");
    }
}

#[test]
fn simca_limits_already_hold_in_extreme_units() {
    // residual_limit() divides by the largest eigenvalue itself (PATworks'
    // residualLimit); the class's Q limit follows the square of the unit.
    let rows = [
        3.0, 0.0, 0.2, -3.0, 0.1, 0.1, 0.0, 1.0, -0.3, 0.2, -1.0, 0.1, 1.0, 0.5, 0.4,
    ];
    let x = Mat::new(5, 3, rows.to_vec()).unwrap();
    let labels = Labels::Numeric(vec![1.0; 5]);
    let options = SimcaOptions {
        num_components: vec![1],
        ..Default::default()
    };
    let limits = |unit: f64| {
        let simca = Simca::fit(&scaled(&x, unit), &labels, &options).unwrap();
        (
            simca.models[0].q_limit / (unit * unit),
            simca.models[0].t2_limit,
        )
    };
    let one = limits(1.0);
    for unit in [1e-100, 1e-50, 1e50, 1e100] {
        let got = limits(unit);
        assert!(
            (got.0 / one.0 - 1.0).abs() <= 1e-12,
            "Q limit in {unit:e}: {} against {}",
            got.0,
            one.0
        );
        assert_eq!(got.1, one.1);
    }
}
