//! Channels that repeat one value, in every scaled model, channels that a
//! derivative or a baseline makes exactly 0, and spectra too flat for a
//! scatter correction: PATworks' tests of 1.2.0 (`constant_patworks.json`,
//! tools/extract_constant_fixtures.py: ConstantChannelScalingTest,
//! PLSModelTest, FiltersTest, RemainingBaselineTest, ScatterTest and
//! ScalingTest) and NumPy numbers that never round a constant channel's mean
//! (`constant_reference.json`, tools/make_constant_reference.py). The same
//! cases run through the public API in tools/check_constant.mjs.
//!
//! Tolerances: PATworks' own (AbsTol, in the fixture) for its cases; 1e-9
//! against NumPy, which solves the same small, well-conditioned problems by
//! other routes, and 1e-8 where 1e-9 was added to the constant channels of
//! a model that measures distances. Scales, ranks and component counts are
//! exact.

use patworks_core::batch_monitor::{BatchMonitor, BatchMonitorOptions, LimitMethod};
use patworks_core::class_metrics::Labels;
use patworks_core::fitted_scalers::{GroupCenter, GroupLabels};
use patworks_core::json::Value;
use patworks_core::knn::{KnnOptions, KnnRegressor};
use patworks_core::linear::RegressionOptions;
use patworks_core::mlr::Mlr;
use patworks_core::pcr::Pcr;
use patworks_core::pls::Pls;
use patworks_core::pls2::{Algorithm, Pls2, Pls2Options};
use patworks_core::pls_algorithms::{fit_pls, PlsAlgorithm};
use patworks_core::preprocess::{normalization, scalers::Fit, Fitted, Step};
use patworks_core::regressors::kernel_pls::{KernelPls, KernelPlsOptions};
use patworks_core::regressors::lssvm::{Lssvm, LssvmOptions};
use patworks_core::regressors::lw_pls::{DistanceSpace, LwPls, LwPlsOptions};
use patworks_core::regressors::sbc::{Sbc, SbcOptions};
use patworks_core::simca::{Simca, SimcaOptions};
use patworks_core::supervised_pipeline::Chain;
use patworks_core::transfer::{SstOptions, Transfer};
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
        assert!(
            (a - e).abs() <= tolerance,
            "{what}[{k}]: {a} against {e} (tolerance {tolerance:e})"
        );
    }
}

/// `x` with the channels `extra` (plus `add`) behind it in every row.
fn join(x: &Mat, extra: &[f64], add: f64) -> Mat {
    let mut data = Vec::new();
    for i in 0..x.rows {
        data.extend_from_slice(x.row(i));
        data.extend(extra.iter().map(|v| v + add));
    }
    Mat::new(x.rows, x.cols + extra.len(), data).unwrap()
}

struct Spectra {
    x: Mat,
    y: Vec<f64>,
    new: Mat,
    dead: Vec<f64>,
    wide: Vec<f64>,
}

fn spectra() -> (Value, Spectra) {
    let f = load("constant_patworks.json");
    let s = Spectra {
        x: matrix(&f, "data.X"),
        y: vector(&f, "data.y"),
        new: matrix(&f, "data.Xnew"),
        dead: vector(&f, "data.dead"),
        wide: vector(&f, "data.wide"),
    };
    (f, s)
}

const ALGORITHMS: [PlsAlgorithm; 4] = [
    PlsAlgorithm::Ikpls1,
    PlsAlgorithm::Ikpls2,
    PlsAlgorithm::Simpls,
    PlsAlgorithm::Dspls,
];

const LINEAR: [RegressionOptions; 2] = [
    RegressionOptions {
        fit_intercept: true,
        scale: false,
    },
    RegressionOptions {
        fit_intercept: true,
        scale: true,
    },
];

type Predict = Box<dyn Fn(&Mat) -> Vec<f64>>;

/// Fit the model a reference case names on `x`: its scales and its predictions.
fn fitted(name: &str, x: &Mat, y: &[f64]) -> (Vec<f64>, Predict) {
    let y_column = Mat::new(y.len(), 1, y.to_vec()).unwrap();
    match name {
        "pls" => {
            let m = Pls::fit(x, y, 2, true).unwrap();
            (m.x_std.clone(), Box::new(move |q| m.predict(q).unwrap()))
        }
        "pcr" | "pcr3" | "pcrUnscaled" => {
            let count = if name == "pcr3" { 3 } else { 2 };
            let m = Pcr::fit(x, y, count, LINEAR[usize::from(name != "pcrUnscaled")]).unwrap();
            (m.x_scale.clone(), Box::new(move |q| m.predict(q).unwrap()))
        }
        "mlr" | "mlrScaled" => {
            let m = Mlr::fit(x, y, LINEAR[usize::from(name == "mlrScaled")]).unwrap();
            (m.x_scale.clone(), Box::new(move |q| m.predict(q).unwrap()))
        }
        "lssvm" => {
            let m = Lssvm::fit(x, y, &LssvmOptions::default()).unwrap();
            (m.x_scale.clone(), Box::new(move |q| m.predict(q).unwrap()))
        }
        "kernelPls" => {
            let o = KernelPlsOptions {
                scale: true,
                ..KernelPlsOptions::default()
            };
            let m = KernelPls::fit(x, y, &o).unwrap();
            (m.x_scale.clone(), Box::new(move |q| m.predict(q).unwrap()))
        }
        "locallyWeightedPls" => {
            let o = LwPlsOptions {
                num_neighbors: 15.0,
                distance_space: DistanceSpace::X,
                scale: true,
                ..LwPlsOptions::default()
            };
            let m = LwPls::fit(x, y, &o).unwrap();
            (m.x_scale.clone(), Box::new(move |q| m.predict(q).unwrap()))
        }
        "knnRegression" => {
            let o = KnnOptions {
                scale: true,
                ..KnnOptions::default()
            };
            let m = KnnRegressor::fit(x, &y_column, &o).unwrap();
            let scale = patworks_core::knn::NeighborSpace::fit(x, true, o.distance, 0.0)
                .0
                .scale;
            (scale, Box::new(move |q| m.predict(q).unwrap().data))
        }
        other => panic!("unknown model {other}"),
    }
}

#[test]
fn scaled_models_ignore_constant_channels() {
    let (_, s) = spectra();
    let reference = load("constant_reference.json");
    let models = at(&reference, "regression").members();
    assert_eq!(models.len(), 10);
    for (name, case) in models {
        let want = vector(case, "predictions");
        let distances = matches!(
            name.as_str(),
            "lssvm" | "kernelPls" | "locallyWeightedPls" | "knnRegression"
        );
        let (_, alone) = fitted(name, &s.x, &s.y);
        close(&format!("{name} alone"), &alone(&s.new), &want, 1e-9);
        for dead in [&s.dead, &s.wide] {
            let what = format!("{name} with {} constant channels", dead.len());
            let (scale, predict) = fitted(name, &join(&s.x, dead, 0.0), &s.y);
            assert_eq!(scale[s.x.cols..], vec![1.0; dead.len()], "{what}: scale");
            close(&what, &predict(&join(&s.new, dead, 0.0)), &want, 1e-9);
            let tolerance = if distances { 1e-8 } else { 1e-9 };
            close(
                &format!("{what}, moved by 1e-9"),
                &predict(&join(&s.new, dead, 1e-9)),
                &vector(case, "moved"),
                tolerance,
            );
        }
    }
}

#[test]
fn least_squares_models_do_not_count_constant_channels() {
    let (f, s) = spectra();
    let p = s.x.cols;
    for dead in [&s.wide, &s.dead] {
        let x = join(&s.x, dead, 0.0);
        for options in LINEAR {
            let m = Mlr::fit(&x, &s.y, options).unwrap();
            assert_eq!(m.rank as f64, number(&f, "leastSquares.rank"));
            close(
                "MLR",
                &m.coef[..p],
                &vector(&f, "leastSquares.coef"),
                number(&f, "leastSquares.absTol"),
            );
            // (PATworks allows 1e-12; centred exactly, they are 0.)
            assert_eq!(m.coef[p..], vec![0.0; dead.len()]);
            assert!(Pcr::fit(&x, &s.y, 3, options).is_ok());
            let refused = Pcr::fit(&x, &s.y, 4, options).unwrap_err();
            assert_eq!(refused.id, "patworks:regression:TooManyComponents");
        }
    }
}

#[test]
fn pls_keeps_unit_scale_for_constant_columns() {
    let (f, s) = spectra();
    let p = s.x.cols;
    let x = join(&s.x, &s.dead, 0.0);
    let count = number(&f, "pls.components") as usize;
    for algorithm in ALGORITHMS {
        let what = algorithm.name();
        let alone = fit_pls(&s.x, &s.y, count, true, algorithm).unwrap();
        let m = fit_pls(&x, &s.y, count, true, algorithm).unwrap();
        assert_eq!(m.x_std[p..], vec![1.0; s.dead.len()], "{what}");
        assert_eq!(m.max_stable_components, count, "{what}");
        close(what, &m.coef[..p], &alone.coef, 1e-10);
        close(what, &m.coef[p..], &vec![0.0; s.dead.len()], 1e-12);
        // A constant response is its value: no component, scale 1.
        let flat = fit_pls(&x, &[1000.1; 24], count, true, algorithm).unwrap();
        assert_eq!((flat.y_std, flat.max_stable_components), (1.0, 0), "{what}");
        // Columns of rounding error only: not constant, but their SD is below eps.
        let noise = matrix(&f, "pls.roundingColumns");
        let mut data = Vec::new();
        for i in 0..s.x.rows {
            data.extend_from_slice(s.x.row(i));
            data.extend_from_slice(noise.row(i));
        }
        let noisy = Mat::new(s.x.rows, p + 3, data).unwrap();
        let m = fit_pls(&noisy, &s.y, count, true, algorithm).unwrap();
        assert_eq!(m.x_std[p..], [1.0; 3], "{what}");
        close(
            what,
            &m.predict(&join(&s.new, &[0.0; 3], 0.0)).unwrap(),
            &alone.predict(&s.new).unwrap(),
            number(&f, "pls.roundingAbsTol"),
        );
        // The two halves of the rows (the batched engines of PATworks).
        for half in at(&f, "pls.halves").as_array().unwrap() {
            let rows: Vec<usize> = half
                .as_f64_vec()
                .unwrap()
                .iter()
                .map(|v| *v as usize)
                .collect();
            let y: Vec<f64> = rows.iter().map(|&i| s.y[i]).collect();
            let want = fit_pls(&s.x.select_rows(&rows), &y, count, true, algorithm).unwrap();
            let got = fit_pls(&x.select_rows(&rows), &y, count, true, algorithm).unwrap();
            let tolerance = number(&f, "pls.halvesAbsTol");
            close(what, &got.coef[..p], &want.coef, tolerance);
            close(what, &got.coef[p..], &vec![0.0; s.dead.len()], tolerance);
        }
    }
    // Three constant responses beside one that varies.
    let constant = vector(&f, "pls.constantResponses");
    let y = join(&Mat::new(24, 1, s.y.clone()).unwrap(), &constant, 0.0);
    let alone = Pls::fit(&s.x, &s.y, count, true).unwrap();
    let own = alone.predict(&s.x).unwrap();
    for algorithm in [Algorithm::Ikpls1, Algorithm::Ikpls2] {
        let options = Pls2Options {
            num_components: count,
            scale: true,
            algorithm,
        };
        let m = Pls2::fit(&x, &y, &options).unwrap();
        assert_eq!(m.x_std[p..], vec![1.0; s.dead.len()]);
        assert_eq!(m.y_std[1..], [1.0; 3]);
        assert_eq!(m.max_stable_components, count);
        let predicted = m.predict(&x).unwrap();
        for i in 0..24 {
            let want = [&own[i..=i], &constant[..]].concat();
            close("PLS2", predicted.row(i), &want, number(&f, "pls.absTol"));
        }
    }
}

#[test]
fn simca_keeps_components_for_the_varying_channels() {
    let (f, s) = spectra();
    let reference = load("constant_reference.json");
    let p = s.x.cols;
    let x = join(&s.x, &s.dead, 0.0);
    let options = SimcaOptions {
        scale: true,
        ..SimcaOptions::default()
    };
    let labels = Labels::Text(vec!["a".into(); 24]);
    let m = Simca::fit(&x, &labels, &options).unwrap();
    let class = &m.models[0];
    assert_eq!(class.scale[p..], vec![1.0; s.dead.len()]);
    assert_eq!(class.mean[p..], s.dead, "centred on the value itself");
    close(
        "eigenvalues (PATworks: of the correlation matrix)",
        &class.eigenvalues[..p],
        &vector(&f, "simca.eigenvalues"),
        number(&f, "simca.absTol"),
    );
    let rest = class.eigenvalues[p..].iter().cloned().fold(0.0, f64::max);
    assert!(rest < number(&f, "simca.restBelow"), "{rest:e}");
    let limits = [class.q_limit, class.t2_limit];
    let want = [
        number(&reference, "simca.qLimit"),
        number(&reference, "simca.t2Limit"),
    ];
    close("limits", &limits, &want, 1e-9);
    let moved = join(&s.x, &s.dead, number(&f, "simca.moved"));
    for (name, rows) in [("own", &x), ("moved", &moved)] {
        let d = m.diagnostics(rows).unwrap();
        let column = |m: &Mat| (0..24).map(|i| m.get(i, 0)).collect::<Vec<f64>>();
        let q = vector(&reference, &format!("simca.{name}.q"));
        let t2 = vector(&reference, &format!("simca.{name}.t2"));
        close(&format!("Q, {name}"), &column(&d.q), &q, 1e-9);
        close(&format!("T2, {name}"), &column(&d.t2), &t2, 1e-9);
    }
    // A class of identical rows has rank zero.
    let same = matrix(&f, "simca.identicalRows");
    for scale in [false, true] {
        let options = SimcaOptions {
            scale,
            ..SimcaOptions::default()
        };
        let m = Simca::fit(&same, &Labels::Text(vec!["a".into(); 3]), &options).unwrap();
        assert_eq!(m.models[0].num_components, 0, "scale {scale}");
        assert_eq!(m.models[0].training_q, [0.0; 3], "scale {scale}");
    }
}

#[test]
fn batch_monitor_gives_a_constant_channel_no_weight() {
    let (_, s) = spectra();
    let reference = load("constant_reference.json");
    let x = matrix(&reference, "monitor.X");
    let rows: Vec<usize> = (0..number(&reference, "monitor.batchRows") as usize).collect();
    let moved = number(&reference, "monitor.moved");
    for (name, limit_method) in [
        ("crossvalidated", LimitMethod::CrossValidated),
        ("resubstitution", LimitMethod::Resubstitution),
    ] {
        let case = at(&reference, &format!("monitor.{name}"));
        let options = BatchMonitorOptions {
            num_components: 2,
            confidence: 0.95,
            limit_method,
            ..BatchMonitorOptions::default()
        };
        let m = BatchMonitor::fit(&options, &join(&x, &s.dead, 0.0), None).unwrap();
        assert_eq!(m.reference_scale[x.cols..], vec![1.0; s.dead.len()]);
        let want = [number(case, "qLimit"), number(case, "t2Limit")];
        close(name, &[m.q_limit, m.t2_limit], &want, 1e-10);
        for (batch, add) in [("own", 0.0), ("moved", moved)] {
            let b = m
                .compare(&join(&x.select_rows(&rows), &s.dead, add))
                .unwrap();
            let what = format!("{name}, {batch}");
            close(&what, &b.q, &vector(case, &format!("q.{batch}")), 1e-10);
            close(&what, &b.t2, &vector(case, &format!("t2.{batch}")), 1e-10);
        }
    }
}

#[test]
fn sbc_and_the_spectral_space_transform_leave_them_alone() {
    let (_, s) = spectra();
    let reference = load("constant_reference.json");
    let x = join(&s.x, &s.dead, 0.0);
    let options = SbcOptions {
        analyte_spectrum: vector(&reference, "sbc.options.analyteSpectrum"),
        num_noise_components: 2,
        scale: true,
        ..SbcOptions::default()
    };
    let m = Sbc::fit(&x, &options).unwrap();
    assert_eq!(m.x_scale[s.x.cols..], vec![1.0; s.dead.len()]);
    close("SBC", &m.coef, &vector(&reference, "sbc.coef"), 1e-9);
    let intercept = number(&reference, "sbc.intercept");
    close("SBC intercept", &[m.intercept], &[intercept], 1e-9);

    let mut data = Vec::new();
    for i in 0..s.x.rows {
        let factor = number(&reference, "sst.sourceFactor");
        data.extend(s.x.row(i).iter().map(|v| factor * v));
        let factor = number(&reference, "sst.sourceDeadFactor");
        data.extend(s.dead.iter().map(|v| factor * v));
    }
    let source = Mat::new(x.rows, x.cols, data).unwrap();
    let options = SstOptions {
        num_components: 1,
        with_mean: true,
        with_std: true,
    };
    let t = Transfer::spectral_space(&x, &source, options).unwrap();
    // ConstantTarget and ConstantSource.
    assert_eq!(t.warnings.len(), 2, "{:?}", t.warnings);
    for (name, add) in [("mapped", 0.0), ("moved", 1e-9)] {
        let got = t.transform(&join(&s.new, &s.dead, add)).unwrap();
        let want = matrix(&reference, &format!("sst.{name}"));
        close(name, &got.data, &want.data, 1e-9);
    }
}

#[test]
fn simpls_deflates_predictors_in_small_units() {
    // As many components as variables is least squares. Below about 1e-16
    // SIMPLS skipped its deflation and extracted the first direction again
    // and again (PATworks' test does it in single precision at 1e-8).
    let (f, _) = spectra();
    let z = matrix(&f, "simpls.Z");
    let y = vector(&f, "simpls.y");
    let expected = vector(&f, "simpls.expected");
    let count = number(&f, "simpls.components") as usize;
    for algorithm in ALGORITHMS {
        for unit in vector(&f, "simpls.units") {
            let data = z.data.iter().map(|v| v * unit).collect();
            let x = Mat::new(z.rows, z.cols, data).unwrap();
            let m = fit_pls(&x, &y, count, false, algorithm).unwrap();
            let what = format!("{}, unit {unit:e}", algorithm.name());
            close(&what, &m.predict(&x).unwrap(), &expected, 1e-8);
        }
    }
}

#[test]
fn scalers_leave_constant_channels_unscaled() {
    let (f, s) = spectra();
    let reference = load("constant_reference.json");
    let p = s.x.cols;
    let moved = number(&reference, "moved");
    let x = join(&s.x, &s.dead, 0.0);
    // PATworks: scale 1.
    let steps = at(&f, "scalers.steps").as_array().unwrap();
    assert_eq!(steps.len(), 6);
    for spec in steps {
        let fitted = Step::from_json(spec).unwrap().fit(&x, None).unwrap();
        if let Some(Fit::Columns { scale, .. } | Fit::FeatureMode { scale, .. }) =
            fitted.scaler_fit()
        {
            assert_eq!(scale[p..], vec![1.0; s.dead.len()], "{}", spec.to_json());
            continue;
        }
        // ParetoScaler: a value that moves by 1 comes out 1 higher.
        let own = fitted.transform(&x).unwrap();
        let one_up = fitted.transform(&join(&s.x, &s.dead, 1.0)).unwrap();
        let change: Vec<f64> = (p..x.cols)
            .map(|j| one_up.get(0, j) - own.get(0, j))
            .collect();
        close(&spec.to_json(), &change, &vec![1.0; s.dead.len()], 1e-12);
    }
    // NumPy: centre and scale of every channel.
    for case in at(&reference, "scalers").as_array().unwrap() {
        let spec = at(case, "spec");
        let fitted = Step::from_json(spec).unwrap().fit(&x, None).unwrap();
        let (center, scale) = (vector(case, "center"), vector(case, "scale"));
        for add in [0.0, moved] {
            let rows = join(&s.new, &s.dead, add);
            let out = fitted.transform(&rows).unwrap();
            for i in 0..rows.rows {
                let want: Vec<f64> = (0..rows.cols)
                    .map(|j| (rows.get(i, j) - center[j]) / scale[j])
                    .collect();
                close(&spec.to_json(), out.row(i), &want, 1e-10);
            }
        }
    }
    // Levels of a feature mode: over all their fibers, one of them constant.
    let rows = matrix(&reference, "featureMode.X");
    let step = Step::from_json(at(&reference, "featureMode.spec")).unwrap();
    let fitted = step.fit(&rows, None).unwrap();
    let Some(Fit::FeatureMode { scale, .. }) = fitted.scaler_fit() else {
        panic!("FeatureModeScaler's fit")
    };
    close(
        "levels",
        scale,
        &vector(&reference, "featureMode.scale"),
        1e-12,
    );
}

#[test]
fn group_center_gives_a_channel_constant_within_groups_scale_one() {
    let (_, s) = spectra();
    let reference = load("constant_reference.json");
    let groups = vector(&reference, "groupCenter.groups");
    let mut data = Vec::new();
    for (i, g) in groups.iter().enumerate() {
        data.extend_from_slice(s.x.row(i));
        data.extend(s.dead.iter().map(|v| v * g));
    }
    let x = Mat::new(s.x.rows, s.x.cols + s.dead.len(), data).unwrap();
    let options = GroupCenter {
        centroid: false,
        pooled_scale: true,
        unseen_centroid: false,
    };
    let m = options.fit(&x, &GroupLabels::Numbers(groups)).unwrap();
    let means = matrix(&reference, "groupCenter.groupMeans");
    close("group means", &m.group_means.data, &means.data, 1e-12);
    for g in 0..2 {
        let own: Vec<f64> = s.dead.iter().map(|v| v * (g + 1) as f64).collect();
        assert_eq!(m.group_means.row(g)[s.x.cols..], own, "the value itself");
    }
    let scale = vector(&reference, "groupCenter.scale");
    close("pooled scale", &m.scale, &scale, 1e-12);
    assert_eq!(m.scale[s.x.cols..], vec![1.0; s.dead.len()]);
}

/// One step, fitted on the rows it transforms.
fn apply(step: &Value, x: &Mat) -> Mat {
    let chain = Chain::from_json(&Value::Array(vec![step.clone()])).unwrap();
    let y = vec![0.0; x.rows];
    let (fitted, out) = chain.fit_transform(x, &y, None).unwrap();
    assert_eq!(fitted.transform(x).unwrap().data, out.data);
    out
}

#[test]
fn derivatives_are_exactly_zero_where_they_are_zero_by_definition() {
    let f = load("constant_patworks.json");
    // At the ends that the padding mirrors.
    let x = matrix(&f, "zeros.mirrored.X");
    let least = number(&f, "zeros.mirrored.atLeast");
    let largest = |z: &Mat, j: usize| z.column(j).iter().fold(0.0f64, |m, v| m.max(v.abs()));
    for step in at(&f, "zeros.mirrored.steps").as_array().unwrap() {
        let z = apply(step, &x);
        for j in 0..z.cols {
            if j == 0 || j == z.cols - 1 {
                assert_eq!(largest(&z, j), 0.0, "{} channel {j}", step.to_json());
            } else {
                assert!(largest(&z, j) > least, "{} channel {j}", step.to_json());
            }
        }
        let scaler = Step::from_json(&Value::parse(r#"{"step":"StandardScaler"}"#).unwrap());
        let scaled = scaler.unwrap().fit(&z, None).unwrap().transform(&z).unwrap();
        assert_eq!((largest(&scaled, 0), largest(&scaled, z.cols - 1)), (0.0, 0.0));
    }
    let z = apply(at(&f, "zeros.mirrored.even"), &x);
    assert_eq!(largest(&z, z.cols - 1), 0.0);
    assert!(largest(&z, 0) > least);
    // Across samples the first and the last row are the ends.
    let across = r#"{"step":"SavGol","window":5,"polyOrder":3,"derivative":1,"paddingMode":"mirror","dimension":1}"#;
    let z = apply(&Value::parse(across).unwrap(), &x);
    assert!([0, 19].iter().all(|&i| z.row(i).iter().all(|v| *v == 0.0)));
    assert!(z.row(1).iter().any(|v| v.abs() > least));
    // Of a constant spectrum, also with rounding on it.
    let x = matrix(&f, "zeros.constants.X");
    let least = number(&f, "zeros.constants.atLeast");
    for step in at(&f, "zeros.constants.steps").as_array().unwrap() {
        let z = apply(step, &x);
        for i in 0..4 {
            assert!(z.row(i).iter().all(|v| *v == 0.0), "{} row {i}", step.to_json());
        }
        // PATworks asks it of SavGol only; of all of them, that the rule stops there.
        let floor = if step.to_json().contains("SavGol") { least } else { 0.0 };
        assert!(z.row(4).iter().any(|v| v.abs() > floor), "{}", step.to_json());
    }
    // Not where the padding puts zeros beside it.
    let case = at(&f, "zeros.constants.zeroPadding");
    let width = number(case, "width") as usize;
    let z = apply(at(case, "step"), &Mat::new(1, width, vec![1.0; width]).unwrap());
    let own: Vec<f64> = vector(case, "at").iter().map(|j| z.data[*j as usize]).collect();
    close("zero padding", &own, &vector(case, "expected"), number(case, "absTol"));
}

#[test]
fn baselines_are_exact_where_they_touch_the_spectrum() {
    let f = load("constant_patworks.json");
    let x = matrix(&f, "zeros.baselines.X");
    for case in at(&f, "zeros.baselines.steps").as_array().unwrap() {
        let z = apply(at(case, "step"), &x);
        for j in vector(case, "zeros") {
            let column = z.column(j as usize);
            assert!(column.iter().all(|v| *v == 0.0), "{} {j}", case.to_json());
        }
        if case.to_json().contains("LinearBaseline") {
            let middle = z.column(number(&f, "zeros.baselines.middle") as usize);
            let expected = vector(&f, "zeros.baselines.expected");
            close("the middle", &middle, &expected, number(&f, "zeros.baselines.absTol"));
        }
    }
}

#[test]
fn derivatives_and_baselines_against_numpy() {
    let (f, reference) = (load("constant_patworks.json"), load("constant_reference.json"));
    let cases = at(&reference, "zeros").as_array().unwrap();
    assert_eq!(cases.len(), 17);
    for case in cases {
        let name = at(case, "case").as_str().unwrap();
        let x = matrix(&f, &format!("zeros.{name}.X"));
        let z = apply(at(case, "step"), &x);
        let expected = matrix(case, "expected");
        assert_eq!(z.cols, expected.cols);
        for i in 0..expected.rows {
            // Values near 1 (the constant 1e5 gives exact zeros), third
            // derivatives and a cubic spline of 23 channels: a few eps times
            // sums of at most 1e2 terms.
            close(&at(case, "step").to_json(), z.row(i), expected.row(i), 1e-12);
        }
    }
}

fn from_rows(rows: &[Vec<f64>]) -> Mat {
    Mat::new(rows.len(), rows[0].len(), rows.concat()).unwrap()
}

fn parsed(json: &str) -> Value {
    Value::parse(json).unwrap()
}

/// One step fitted on `x`, outside a chain: no row is refused, as in PATworks.
fn single_step(step: &Value, x: &Mat) -> Fitted {
    Step::from_json(step).unwrap().fit(x, None).unwrap()
}

/// Fitting a chain of one step on `x`, or transforming `rows` with one fitted
/// on `x`: the error's id, the row its message counts, and the message.
fn refusal(step: &Value, x: &Mat, rows: Option<&Mat>) -> (String, Option<usize>, String) {
    let chain = Chain::from_json(&Value::Array(vec![step.clone()])).unwrap();
    let fit = chain.fit_transform(x, &vec![0.0; x.rows], None);
    let error = match rows {
        None => fit.map(|_| ()).unwrap_err(),
        Some(rows) => fit.unwrap().0.transform(rows).map(|_| ()).unwrap_err(),
    };
    let row = error.message.split("row ").nth(1).and_then(|rest| {
        let (row, _) = rest.split_once(" (0-based)")?;
        row.parse().ok()
    });
    (error.id.to_string(), row, error.message.clone())
}

const FLAT: &str = "patworks:preprocessing:FlatSpectrum";
const ZERO: &str = "patworks:preprocessing:ZeroNormalizationScale";

#[test]
fn constant_up_to_rounding_counts_as_flat() {
    let f = load("constant_patworks.json");
    let (noisy, shape) = (vector(&f, "flat.rounded.noisy"), vector(&f, "flat.rounded.shape"));
    let both = from_rows(&[noisy.clone(), shape.clone()]);
    let good = from_rows(&[shape.clone(), shape.iter().map(|v| 2.0 * v).collect()]);
    let snv = parsed(r#"{"step":"SNV"}"#);
    let z = single_step(&snv, &good).transform(&both).unwrap();
    assert!(z.row(0).iter().all(|v| v.is_nan()));
    close("SNV", z.row(1), &vector(&f, "flat.rounded.snv"), number(&f, "flat.rounded.absTol"));
    let subset = parsed(&format!(
        r#"{{"step":"SubsetSNV","Variables":{}}}"#,
        at(&f, "flat.rounded.variables").to_json()
    ));
    let zeroed = r#"{"step":"CenteredVectorNormalizer","ZeroScale":"zero"}"#;
    let z = apply(&parsed(zeroed), &both);
    assert!(z.row(0).iter().all(|v| *v == 0.0) && z.row(1).iter().any(|v| *v != 0.0));
    // Every step that divides by the spread refuses it, at fit and later.
    for (step, id) in [
        (snv, FLAT),
        (parsed(r#"{"step":"MSC"}"#), FLAT),
        (parsed(r#"{"step":"EMSC"}"#), FLAT),
        (parsed(r#"{"step":"RangeNormalizer"}"#), FLAT),
        (subset, ZERO),
        (parsed(r#"{"step":"CenteredVectorNormalizer"}"#), ZERO),
    ] {
        let name = step.to_json();
        for (x, rows) in [(&both, None), (&good, Some(&both))] {
            let (own, row, message) = refusal(&step, x, rows);
            assert_eq!((own.as_str(), row), (id, Some(0)), "{name}: {message}");
        }
        let report = normalization::report(&single_step(&step, &good), &both, [0.0, f64::INFINITY]);
        let report = report.unwrap();
        assert_eq!(report.needs_review(), [true, false], "{name}");
        assert_eq!(report.raw_divisor[0], 0.0, "{name}");
        if id == FLAT {
            assert_eq!(report.divisor[0], 0.0, "{name}");
        }
        assert!(report.amplitude.is_none_or(|a| a[0] == 0.0));
        assert!(report.y.row(0).iter().all(|v| v.is_nan()), "{name}");
    }
    // Division by the maximum needs no spread.
    let maximum = apply(&parsed(r#"{"step":"RangeNormalizer","UseMin":false}"#), &both);
    assert!(maximum.row(0).iter().all(|v| (v - 1.0).abs() < 1e-15));
}

#[test]
fn scatter_correction_needs_contrast_where_it_is_weighted() {
    let (f, reference) = (load("constant_patworks.json"), load("constant_reference.json"));
    let x = matrix(&f, "flat.scatter.X");
    let flat = matrix(&f, "flat.scatter.flat");
    let mut all = x.data.clone();
    all.extend(&flat.data);
    let all = Mat::new(x.rows + flat.rows, x.cols, all).unwrap();
    let mut first = x.row(0).to_vec();
    first.extend(&flat.data);
    let first = Mat::new(1 + flat.rows, x.cols, first).unwrap();
    let cases = at(&reference, "flat.scatter").as_array().unwrap();
    assert_eq!(cases.len(), 2);
    for case in cases {
        let step = at(case, "step");
        let name = step.to_json();
        let model = single_step(step, &x);
        let (z, alone) = (model.transform(&all).unwrap(), model.transform(&x).unwrap());
        assert_eq!(z.data[..x.data.len()], alone.data[..]);
        assert!(z.data[x.data.len()..].iter().all(|v| v.is_nan()), "{name}");
        // Values near 200, slopes near 1 and a 31 x 4 regression: 1e-12 of them.
        close(&name, &alone.data, &matrix(case, "expected").data, 1e-9);
        let report = normalization::report(&model, &first, [0.0, f64::INFINITY]).unwrap();
        assert_eq!(report.needs_review(), [false, true, true, true, true]);
        assert_eq!(report.divisor[1..], [0.0; 4]);
        for k in 0..flat.rows {
            let (id, row, message) = refusal(step, &x, Some(&flat.select_rows(&[k])));
            assert_eq!((id.as_str(), row), (FLAT, Some(0)));
            let words = if k < 3 { "a flat spectrum" } else { "flat on the channels it uses" };
            assert!(message.contains(words), "{message}");
        }
        // At fit too, before the reference learns from it.
        assert_eq!(refusal(step, &all, None).1, Some(6));
    }
}

#[test]
fn scatter_correction_needs_a_slope_against_the_reference() {
    let r = load("constant_reference.json");
    let of = |key: &str| matrix(&r, &format!("flat.described.{key}"));
    let list = |key: &str| at(&r, &format!("flat.described.{key}")).to_json();
    let emsc = parsed(&format!(r#"{{"step":"EMSC","Reference":{}}}"#, list("reference")));
    let (described, almost) = (of("X"), of("almost"));
    for i in 1..described.rows {
        let row = described.select_rows(&[i]);
        let (id, _, message) = refusal(&emsc, &row, None);
        assert_eq!(id, FLAT, "row {i}: {message}");
        assert!(message.contains("without a slope against the reference"), "{message}");
        let report = normalization::report(&single_step(&emsc, &row), &row, [0.0, f64::INFINITY]);
        let report = report.unwrap();
        assert_eq!((report.divisor[0], report.needs_review()[0]), (0.0, true));
    }
    // A trace of the reference is a slope: the correction gives the reference.
    let z = apply(&emsc, &almost);
    let expected = vector(&r, "flat.described.reference");
    for i in 0..z.rows {
        // Rounding of values up to 500 over a slope of 1e-4.
        close("a trace of the reference", z.row(i), &expected, 1e-7);
    }
    // MSC has a constant term only: it takes these rows, but not one that is
    // uncorrelated with its reference.
    let msc = parsed(&format!(r#"{{"step":"MSC","Reference":{}}}"#, list("even")));
    apply(&msc, &described.select_rows(&[2, 3]));
    let odd = from_rows(&[vector(&r, "flat.described.odd")]);
    let (id, _, message) = refusal(&msc, &odd, None);
    assert!(id == FLAT && message.contains("without a slope"), "{message}");
}

#[test]
fn norms_whose_powers_leave_the_range_of_a_double() {
    let (f, r) = (load("constant_patworks.json"), load("constant_reference.json"));
    let step = at(&f, "flat.highNorm.step");
    let z = apply(step, &matrix(&f, "flat.highNorm.X"));
    for i in 0..z.rows {
        let expected = vector(&f, "flat.highNorm.expected");
        close("L100", z.row(i), &expected, number(&f, "flat.highNorm.absTol"));
    }
    for case in at(&r, "flat.norms").as_array().unwrap() {
        let order = at(case, "lNorm").to_json();
        let step = parsed(&format!(r#"{{"step":"VectorNormalizer","LNorm":{order}}}"#));
        let x = matrix(case, "X");
        close(&order, &apply(&step, &x).data, &matrix(case, "expected").data, 1e-15);
        let report = normalization::report(&single_step(&step, &x), &x, [0.0, f64::INFINITY]).unwrap();
        close(&order, &report.y.data, &matrix(case, "expected").data, 1e-15);
        for (d, e) in report.divisor.iter().zip(at(case, "divisors").as_array().unwrap()) {
            match e.as_f64() {
                Some(e) if e.is_finite() => assert!((d - e).abs() <= 1e-15 * e, "{d} {e}"),
                _ => assert_eq!(*d, f64::INFINITY),
            }
        }
    }
    let zero = Mat::new(1, 3, vec![0.0; 3]).unwrap();
    assert_eq!(refusal(step, &zero, None).0, "patworks:preprocessing:NonFiniteOutput");
}
