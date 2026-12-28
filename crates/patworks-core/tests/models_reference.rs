//! The wave-8 model completions against PATworks' own cases
//! (tests/fixtures/models_patworks.json, written by
//! tools/extract_models_fixtures.py from PATworks' MATLAB tests and the
//! NumPy / scikit-learn oracles they ship, with the tests' tolerances) and
//! against the independent NumPy reference (tests/fixtures/models_reference.json,
//! written by tools/make_models_reference.py from the definitions, with the
//! tolerances it records).

use patworks_core::json::Value;
use patworks_core::model_completions::{
    kernel_pls_sample_diagnostics, plsda_sample_diagnostics, prediction_metrics, r2_score,
    simca_class_contributions,
};
use patworks_core::pca_model::{ComponentCount, PcaModel, PcaOptions, PcaSolverOption};
use patworks_core::pls_algorithms::{fit_pls, PlsAlgorithm};
use patworks_core::Mat;

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get_ci(key).unwrap_or_else(|| panic!("missing {key}"))
}

fn number(v: &Value) -> f64 {
    v.as_f64().expect("a number")
}

fn numbers(v: &Value) -> Vec<f64> {
    match v {
        Value::Array(items) => items.iter().flat_map(numbers).collect(),
        other => vec![number(other)],
    }
}

fn matrix(v: &Value) -> Mat {
    let rows: Vec<Vec<f64>> = v.as_array().expect("rows").iter().map(numbers).collect();
    let cols = rows.first().map_or(0, Vec::len);
    Mat::new(rows.len(), cols, rows.concat()).unwrap()
}

fn worst(a: &[f64], e: &[f64]) -> f64 {
    assert_eq!(a.len(), e.len());
    a.iter()
        .zip(e)
        .map(|(x, y)| if x.is_nan() && y.is_nan() { 0.0 } else { (x - y).abs() })
        .fold(0.0, f64::max)
}

fn rel(a: &[f64], e: &[f64]) -> f64 {
    let scale = e.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    worst(a, e) / scale.max(f64::MIN_POSITIVE)
}

fn beer() -> (Mat, Vec<f64>, Mat, Vec<f64>) {
    let path = format!("{}/../../web/data/beer.json", env!("CARGO_MANIFEST_DIR"));
    let v = Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
    let part = |name: &str| {
        let p = get(&v, name);
        (snv(&matrix(get(p, "X"))), numbers(get(p, "y")))
    };
    let (xc, yc) = part("calibration");
    let (xt, yt) = part("test");
    (xc, yc, xt, yt)
}

fn snv(x: &Mat) -> Mat {
    let mut out = x.clone();
    for i in 0..x.rows {
        let row = x.row(i);
        let m = row.iter().sum::<f64>() / row.len() as f64;
        let sd = (row.iter().map(|v| (v - m) * (v - m)).sum::<f64>() / row.len() as f64).sqrt();
        for (o, v) in out.row_mut(i).iter_mut().zip(row) {
            *o = (v - m) / sd;
        }
    }
    out
}

fn algorithms() -> [PlsAlgorithm; 4] {
    [
        PlsAlgorithm::Ikpls1,
        PlsAlgorithm::Ikpls2,
        PlsAlgorithm::Simpls,
        PlsAlgorithm::Dspls,
    ]
}

#[test]
fn pls_weights_of_every_algorithm_match_patworks_nipals_fixture() {
    let f = fixture("models_patworks.json");
    let c = get(&f, "pls");
    let x = matrix(get(c, "X"));
    let y = numbers(get(c, "y"));
    let a = number(get(c, "numComponents")) as usize;
    let weights = numbers(get(c, "xWeights"));
    let tol = number(get(c, "absTol"));
    for algorithm in algorithms() {
        let m = fit_pls(&x, &y, a, false, algorithm).unwrap();
        let w = worst(&m.x_weights.data, &weights);
        assert!(w <= tol, "{algorithm:?}: {w}");
    }
}

#[test]
fn pca_matches_scikit_learn_cases() {
    let f = fixture("models_patworks.json");
    let c = get(&f, "pca");
    let x = matrix(get(c, "X"));
    let xt = matrix(get(c, "XTest"));
    let tol = get(c, "tolerances");
    for case in get(c, "cases").as_array().unwrap() {
        let solver = PcaSolverOption::parse(get(case, "solver").as_str().unwrap()).unwrap();
        let whiten = get(case, "whiten").as_bool().unwrap();
        let m = PcaModel::fit(
            &x,
            &PcaOptions {
                num_components: ComponentCount::Count(3),
                whiten,
                solver,
                ..PcaOptions::default()
            },
        )
        .unwrap();
        assert!(worst(&m.pca.components.data, &numbers(get(case, "components"))) <= number(get(tol, "components")));
        assert!(worst(&m.pca.explained_variance, &numbers(get(case, "variance"))) <= number(get(tol, "variance")));
        assert!(worst(&m.pca.explained_variance_ratio, &numbers(get(case, "ratio"))) <= number(get(tol, "ratio")));
        assert!((m.pca.noise_variance - number(get(case, "noise"))).abs() <= number(get(tol, "noise")));
        let (s, _) = m.transform(&xt, None).unwrap();
        assert!(worst(&s.data, &numbers(get(case, "transformed"))) <= number(get(tol, "transformed")));
        let back = m.inverse_transform(&s).unwrap();
        assert!(worst(&back.data, &numbers(get(case, "reconstructed"))) <= number(get(tol, "reconstructed")));
    }
    let fraction = get(c, "fraction");
    let m = PcaModel::fit(
        &x,
        &PcaOptions {
            num_components: ComponentCount::from_number(number(get(fraction, "numComponents"))).unwrap(),
            ..PcaOptions::default()
        },
    )
    .unwrap();
    assert_eq!(m.pca.num_components, number(get(fraction, "count")) as usize);
}

#[test]
fn plsda_sample_diagnostics_match_patworks_reference() {
    let f = fixture("models_patworks.json");
    let c = get(&f, "sampleDiagnostics");
    let x = matrix(get(c, "X"));
    let test: Vec<usize> = numbers(get(c, "testPositions")).iter().map(|v| *v as usize).collect();
    let p = get(c, "plsda");
    let labels: Vec<String> = get(p, "labels").as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    let classes = ["a", "b", "c"];
    let index = |l: &str| classes.iter().position(|c| *c == l).unwrap();
    let train: Vec<usize> = (0..x.rows).filter(|i| !test.contains(i)).collect();
    let xt = x.select_rows(&train);
    let xo = x.select_rows(&test);
    let model = patworks_core::plsda::Plsda::fit(
        &xt,
        &patworks_core::class_metrics::Labels::Text(train.iter().map(|&i| labels[i].clone()).collect()),
        &patworks_core::Pls2Options { num_components: 2, scale: false, algorithm: Default::default() },
    )
    .unwrap();
    let lt: Vec<usize> = train.iter().map(|&i| index(&labels[i])).collect();
    let lo: Vec<Option<usize>> = test.iter().map(|&i| Some(index(&labels[i]))).collect();
    let d = plsda_sample_diagnostics(&model, &xt, &lt, &xo, &lo, number(get(p, "response")) as usize - 1, 0.95).unwrap();
    let order: Vec<usize> = train.iter().chain(&test).copied().collect();
    let expect = |name: &str| -> Vec<f64> {
        let v = numbers(get(p, name));
        order.iter().map(|&i| v[i]).collect()
    };
    let (relt, abst) = (number(get(p, "relTol")), number(get(p, "absTol")));
    let close = |a: &[f64], e: &[f64]| a.iter().zip(e).all(|(x, y)| (x - y).abs() <= abst.max(relt * y.abs()));
    let col = |f: fn(&patworks_core::sample_diagnostics::SampleRow) -> f64| d.table.rows.iter().map(f).collect::<Vec<_>>();
    assert!(close(&col(|r| r.reference), &expect("reference")));
    assert!(close(&col(|r| r.predicted), &expect("predicted")));
    assert!(close(&col(|r| r.leverage), &expect("leverage")));
    assert!(close(&col(|r| r.t2), &expect("t2")));
    assert!(close(&col(|r| r.q), &expect("q")));
    let limit_rel = number(get(p, "limitRelTol"));
    assert!((d.table.limits.t2_calibration_limit / number(get(p, "t2CalibrationLimit")) - 1.0).abs() <= limit_rel);
    assert!((d.table.limits.t2_prediction_limit / number(get(p, "t2PredictionLimit")) - 1.0).abs() <= limit_rel);
    assert!((d.table.limits.q_critical / number(get(p, "qCritical")) - 1.0).abs() <= number(get(p, "qRelTol")));
    // A training row that is not the model's is refused.
    let mut moved = xt.clone();
    moved.data[0] += 1.0;
    let err = plsda_sample_diagnostics(&model, &moved, &lt, &xo, &lo, 0, 0.95).unwrap_err();
    assert_eq!(err.id, "patworks:diagnostics:InfluenceCalibrationOnly");
}

#[test]
fn simca_class_contributions_match_each_class_pca() {
    let f = fixture("models_patworks.json");
    let c = get(&f, "simca");
    let x = matrix(get(c, "X"));
    let labels: Vec<String> = get(c, "labels").as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    let tol = number(get(c, "absTol"));
    for scale in [false, true] {
        let options = patworks_core::simca::SimcaOptions {
            num_components: vec![2],
            scale,
            ..Default::default()
        };
        let model = patworks_core::simca::Simca::fit(&x, &patworks_core::class_metrics::Labels::Text(labels.clone()), &options).unwrap();
        let info = model.diagnostics(&x).unwrap();
        for (k, case) in get(c, "cases")
            .as_array()
            .unwrap()
            .iter()
            .filter(|case| get(case, "scale").as_bool() == Some(scale))
            .enumerate()
        {
            let r = simca_class_contributions(&model, k, &x).unwrap();
            assert!(worst(&r.q_amplitude.data, &numbers(get(case, "qAmplitude"))) <= tol);
            assert!(worst(&r.t2_amplitude.data, &numbers(get(case, "t2Amplitude"))) <= tol);
            let kk = model.models.len();
            for i in 0..x.rows {
                assert!((r.q_residuals[i] - info.q.data[i * kk + k]).abs() <= 1e-12f64.max(1e-10 * r.q_residuals[i].abs()));
                assert!((r.hotelling_t2[i] - info.t2.data[i * kk + k]).abs() <= 1e-12f64.max(1e-10 * r.hotelling_t2[i].abs()));
            }
        }
    }
}

#[test]
fn pls_algorithms_match_numpy_nipals_and_simpls_on_beer() {
    let r = fixture("models_reference.json");
    let c = get(&r, "pls");
    let (x, y, xt, _) = beer();
    let a = number(get(c, "components")) as usize;
    let t = get(c, "tolerances");
    for algorithm in algorithms() {
        let m = fit_pls(&x, &y, a, false, algorithm).unwrap();
        assert!(rel(&m.coef, &numbers(get(c, "coef"))) <= number(get(t, "coefRel")), "{algorithm:?} coef");
        assert!(worst(&m.x_weights.data, &numbers(get(c, "xWeights"))) <= number(get(t, "weights")));
        let unit = matches!(algorithm, PlsAlgorithm::Simpls | PlsAlgorithm::Dspls);
        let scores = numbers(get(c, if unit { "unitScores" } else { "scores" }));
        assert!(rel(&m.x_scores.data, &scores) <= number(get(t, "scores")), "{algorithm:?} scores");
        let pred = m.predict(&xt).unwrap();
        assert!(rel(&pred, &numbers(get(c, "testPredictions"))) <= number(get(t, "predictions")));
        assert!(worst(&m.explained_x_variance_ratio, &numbers(get(c, "explainedX"))) <= number(get(t, "explained")));
    }
}

#[test]
fn pca_missing_values_and_contributions_match_numpy_on_beer() {
    let r = fixture("models_reference.json");
    let (x, _, xt, _) = beer();
    let c = get(&r, "pca");
    let m = PcaModel::fit(&x, &PcaOptions { num_components: ComponentCount::Count(3), ..PcaOptions::default() }).unwrap();
    let (s, _) = m.transform(&xt, None).unwrap();
    assert!(rel(&s.data, &numbers(get(c, "scores"))) <= 1e-9);
    let f = PcaModel::fit(&x, &PcaOptions { num_components: ComponentCount::Fraction(number(get(c, "fraction"))), ..PcaOptions::default() }).unwrap();
    assert_eq!(f.pca.num_components, number(get(c, "fractionCount")) as usize);
    let e = PcaModel::fit(&x, &PcaOptions { num_components: ComponentCount::Count(3), solver: PcaSolverOption::CovarianceEigh, ..PcaOptions::default() }).unwrap();
    let mut loadings = vec![0.0; x.cols * 3];
    for a in 0..3 {
        for j in 0..x.cols {
            loadings[j * 3 + a] = e.pca.components.get(a, j);
        }
    }
    assert!(worst(&loadings, &numbers(get(c, "eighLoadings"))) <= 1e-6);

    let mc = get(&r, "missing");
    let mut gapped = x.clone();
    for g in get(mc, "gaps").as_array().unwrap() {
        let v = numbers(g);
        gapped.data[v[0] as usize * x.cols + v[1] as usize] = f64::NAN;
    }
    let em = PcaModel::fit(
        &gapped,
        &PcaOptions { num_components: ComponentCount::Count(4), missing_em: true, tolerance: 1e-12, max_iterations: 20000, ..PcaOptions::default() },
    )
    .unwrap();
    assert!(worst(&em.imputed_values, &numbers(get(mc, "imputed"))) <= 1e-6);

    let kc = get(&r, "kernel");
    let (_, y, _, yt) = beer();
    let model = patworks_core::regressors::kernel_pls::KernelPls::fit(
        &x,
        &y,
        &patworks_core::regressors::kernel_pls::KernelPlsOptions {
            num_components: 3,
            kernel_scale: Some(number(get(kc, "kernelScale"))),
            ..Default::default()
        },
    )
    .unwrap();
    let d = kernel_pls_sample_diagnostics(&model, &x, &y, &xt, &yt, 0).unwrap();
    let lev: Vec<f64> = d.rows.iter().map(|r| r.leverage).collect();
    assert!(rel(&lev, &numbers(get(kc, "leverage"))) <= 1e-8);
}

#[test]
fn prediction_metrics_and_scores_match_numpy() {
    let r = fixture("models_reference.json");
    let c = get(&r, "metrics");
    let (x, y, xt, yt) = beer();
    let m = fit_pls(&x, &y, 4, false, PlsAlgorithm::Ikpls1).unwrap();
    let pred = m.predict(&xt).unwrap();
    let pm = prediction_metrics(&yt, &pred).unwrap();
    for (got, key) in [(pm.rmse, "rmse"), (pm.mae, "mae"), (pm.bias, "bias"), (pm.sep, "sep"), (pm.syx, "syx"), (pm.r2, "r2"), (pm.slope, "slope"), (pm.intercept, "intercept")] {
        let e = number(get(c, key));
        assert!((got - e).abs() <= 1e-9 * e.abs().max(1.0), "{key}");
    }
    let w = numbers(get(c, "weights"));
    let s = r2_score(&yt, &pred, Some(&w), true).unwrap();
    assert!((s - number(get(c, "weightedR2"))).abs() <= 1e-9);
}
