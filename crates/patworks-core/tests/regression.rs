//! The regressors of the family `regression` against
//!
//! - what PATworks' own tests state (`regression_patworks.json`,
//!   tools/extract_regression_fixtures.py), with their tolerances;
//! - independent calculations (`regression_reference.json`,
//!   tools/make_regression_reference.py; what each is, stands there);
//! - what must hold whatever the numbers are.

mod common;

use common::{assert_close, flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::consistency::{
    synthetic_pairs, Consistency, ConsistencyMethod, ConsistencyOptions,
};
use patworks_core::gaussian_process::{GaussianProcess, GpKernel, GpOptions, Likelihood};
use patworks_core::paired_barlow::{leading, Barlow, BarlowOptions, PairedBarlow};
use patworks_core::pca::{decompose, Route};
use patworks_core::Mat;
use serde_json::Value;

fn worst(name: &str, observed: f64, limit: f64) {
    println!("{name}: {observed:.1e} (limit {limit:.0e})");
    assert!(observed <= limit, "{name}: {observed:e} above {limit:e}");
}

// ---------------------------------------------------------- GaussianProcess

const KERNELS: [&str; 3] = ["squaredexponential", "matern32", "matern52"];

/// Options as PATworks' tests give them: a number or a list as LengthScale.
fn gp_options(o: &Value) -> GpOptions {
    let of = |name: &str| o[name].as_f64();
    let flag = |name: &str, default| o[name].as_bool().unwrap_or(default);
    GpOptions {
        length_scale: (!o["lengthScale"].is_null()).then(|| flat(&o["lengthScale"])),
        signal_sd: of("signalSD"),
        noise_sd: of("noiseSD"),
        optimize: flag("optimize", true),
        scale: flag("scale", true),
        ..GpOptions::default()
    }
}

#[test]
fn gaussian_process_as_patworks_tests_state() {
    let all = load("regression_patworks.json");
    let all = &all["gaussianProcess"];
    let case = &all["interpolates"];
    let (x, y, expect) = (matrix(&case["X"]), flat(&case["y"]), &case["expect"]);
    for kernel in KERNELS {
        let options = GpOptions {
            kernel: GpKernel::parse(kernel).unwrap(),
            ..gp_options(&case["options"])
        };
        let model = GaussianProcess::fit(&x, &y, &options).unwrap();
        let (own, sd) = model.predict_sd(&x, true).unwrap();
        assert_eq!(own, model.predict(&x).unwrap());
        assert_close(kernel, &own, &y, expect["tol"].as_f64().unwrap(), 0.0);
        assert!(sd.iter().all(|v| *v < expect["sdBelow"].as_f64().unwrap()));
        let (_, between) = model.predict_sd(&matrix(&case["between"]), true).unwrap();
        let most = sd.iter().fold(0.0f64, |m, v| m.max(*v));
        assert!(between.iter().all(|v| *v > most), "{kernel}");
        let (far, far_sd) = model.predict_sd(&matrix(&case["far"]), true).unwrap();
        assert_close(kernel, &far, &[expect["far"].as_f64().unwrap()], 1e-6, 0.0);
        assert_close(
            kernel,
            &far_sd,
            &[expect["sdFar"].as_f64().unwrap()],
            0.0,
            1e-6,
        );
        let (_, latent) = model.predict_sd(&x, false).unwrap();
        assert!(latent.iter().zip(&sd).all(|(a, b)| *a <= b + 1e-15));
    }

    let case = &all["density"];
    let expect = &case["expect"];
    let (x, y) = (matrix(&case["X"]), flat(&case["y"]));
    let model = GaussianProcess::fit(&x, &y, &gp_options(&case["options"])).unwrap();
    let is = |name: &str, value: f64, rel: f64| {
        assert_close(name, &[value], &[expect[name].as_f64().unwrap()], 0.0, rel);
    };
    is(
        "logMarginalLikelihood",
        model.log_marginal_likelihood,
        1e-10,
    );
    is("signalSD", model.signal_sd, 1e-14);
    is("noiseSD", model.noise_sd, 1e-14);
    let predicted = model.predict(&matrix(&case["new"])).unwrap();
    assert_close(
        "predictions",
        &predicted,
        &flat(&expect["predictions"]),
        1e-10,
        0.0,
    );

    let case = &all["search"];
    let (x, y) = (matrix(&case["X"]), flat(&case["y"]));
    let fit = |options: GpOptions| GaussianProcess::fit(&x, &y, &options).unwrap();
    let fixed = fit(GpOptions {
        optimize: false,
        ..Default::default()
    });
    let tuned = fit(GpOptions::default());
    assert!(tuned.log_marginal_likelihood >= fixed.log_marginal_likelihood);
    assert!(fixed.searches.is_empty() && fixed.converged);
    assert_eq!(tuned.searches.len(), 3);
    assert!(tuned.noise_sd >= case["expect"]["noiseAtLeast"].as_f64().unwrap());
    let again = fit(GpOptions::default());
    assert_eq!(
        (&again.theta, again.predict(&x)),
        (&tuned.theta, tuned.predict(&x))
    );
    let other = fit(GpOptions {
        seed: 1,
        ..Default::default()
    });
    assert_ne!(other.searches[1].start, tuned.searches[1].start);
    assert_eq!(other.searches[0].theta, tuned.searches[0].theta);
    let ard = fit(GpOptions {
        ard: true,
        kernel: GpKernel::Matern52,
        ..Default::default()
    });
    assert_eq!(ard.length_scale.len(), 2);

    let case = &all["interval"];
    let (x, y) = (matrix(&case["X"]), flat(&case["y"]));
    let model = GaussianProcess::fit(&x, &y, &GpOptions::default()).unwrap();
    let new = matrix(&case["new"]);
    let found = model.predict_interval(&new, 0.9, true).unwrap();
    let quantile = case["expect"]["quantile"].as_f64().unwrap();
    assert_eq!(
        (found.values.clone(), found.sd.clone()),
        model.predict_sd(&new, true).unwrap()
    );
    assert_close("quantile", &[found.quantile], &[quantile], 0.0, 1e-12);
    let width: Vec<f64> = found
        .upper
        .iter()
        .zip(&found.lower)
        .map(|(a, b)| a - b)
        .collect();
    let expected: Vec<f64> = found.sd.iter().map(|s| 2.0 * quantile * s).collect();
    assert_close("width", &width, &expected, 0.0, 1e-12);
    assert!(model.predict_interval(&new, 1.0, true).is_err());
}

fn gp_data(reference: &Value, name: &str) -> (Mat, Vec<f64>, Mat) {
    if name == "beer" {
        let beer = load_beer();
        let cal = &beer["calibration"];
        return (
            matrix(&cal["X"]),
            flat(&cal["y"]),
            matrix(&beer["test"]["X"]),
        );
    }
    let data = &reference["data"][name];
    (matrix(&data["X"]), flat(&data["y"]), matrix(&data["new"]))
}

#[test]
fn gaussian_process_with_given_settings() {
    let all = load("regression_reference.json");
    let all = &all["gaussianProcess"];
    let mut worst_of = [0.0f64; 4];
    for case in all["fixed"].as_array().unwrap() {
        let (x, y, new) = gp_data(all, case["data"].as_str().unwrap());
        let options = GpOptions {
            kernel: GpKernel::parse(case["kernel"].as_str().unwrap()).unwrap(),
            ard: case["ard"].as_bool().unwrap(),
            length_scale: (!case["given"].is_null()).then(|| flat(&case["given"])),
            signal_sd: case["signalSD"].as_f64(),
            noise_sd: case["noiseSD"].as_f64(),
            scale: case["scale"].as_bool().unwrap(),
            optimize: false,
            ..Default::default()
        };
        let model = GaussianProcess::fit(&x, &y, &options).unwrap();
        let (values, sd) = model.predict_sd(&new, true).unwrap();
        let (_, latent) = model.predict_sd(&new, false).unwrap();
        let found = [
            max_abs_diff(&values, &flat(&case["predicted"])),
            max_abs_diff(&sd, &flat(&case["sd"])),
            max_abs_diff(&latent, &flat(&case["sdLatent"])),
            (model.log_marginal_likelihood - case["logMarginalLikelihood"].as_f64().unwrap()).abs(),
        ];
        assert_close(
            "length",
            &model.length_scale,
            &flat(&case["lengthScale"]),
            0.0,
            1e-13,
        );
        for (w, f) in worst_of.iter_mut().zip(found) {
            *w = w.max(f);
        }
    }
    // The covariances are well conditioned (the noise is a tenth of the signal or more).
    for (what, found) in [
        "predictions",
        "SD",
        "SD of the mean",
        "log marginal likelihood",
    ]
    .iter()
    .zip(worst_of)
    {
        worst(what, found, 1e-11);
    }
}

#[test]
fn gaussian_process_gradient() {
    let all = load("regression_reference.json");
    let all = &all["gaussianProcess"];
    let (x, z) = (
        matrix(&all["data"]["few"]["X"]),
        flat(&all["data"]["few"]["z"]),
    );
    let mut most = 0.0f64;
    for case in all["gradient"].as_array().unwrap() {
        let kernel = GpKernel::parse(case["kernel"].as_str().unwrap()).unwrap();
        let of = Likelihood::new(&x, &z, kernel, case["ard"].as_bool().unwrap());
        let theta = flat(&case["theta"]);
        let (value, state) = of.at(&theta);
        most = most.max((value - case["value"].as_f64().unwrap()).abs());
        let gradient = of.gradient(&theta, &state.unwrap());
        most = most.max(max_abs_diff(&gradient, &flat(&case["gradient"])));
    }
    worst(
        "the likelihood and its gradient against 60-digit arithmetic",
        most,
        1e-11,
    );
}

#[test]
fn gaussian_process_search_ends_no_worse_than_scipy() {
    let all = load("regression_reference.json");
    let all = &all["gaussianProcess"];
    for case in all["search"].as_array().unwrap() {
        let (x, y, _) = gp_data(all, case["data"].as_str().unwrap());
        let options = GpOptions {
            kernel: GpKernel::parse(case["kernel"].as_str().unwrap()).unwrap(),
            ard: case["ard"].as_bool().unwrap(),
            ..Default::default()
        };
        let model = GaussianProcess::fit(&x, &y, &options).unwrap();
        let ends = case["ends"].as_array().unwrap();
        let name = format!("{} {options:?}", case["data"]);
        assert_eq!(model.searches.len(), ends.len());
        let lowest = |values: &[f64]| values.iter().fold(f64::INFINITY, |m, v| m.min(*v));
        for (search, end) in model.searches.iter().zip(ends) {
            assert_close(&name, &search.start, &flat(&end["start"]), 1e-12, 0.0);
            println!(
                "{} {:?} ard {}: {:.9} after {} steps, {} evaluations ({}, gradient {:.1e}); SciPy {:.9}",
                case["data"], options.kernel, options.ard, search.value, search.iterations, search.evaluations,
                search.stop_reason, search.projected_gradient_norm, end["value"]
            );
        }
        let ours = lowest(&model.searches.iter().map(|s| s.value).collect::<Vec<_>>());
        let theirs = lowest(
            &ends
                .iter()
                .map(|e| e["value"].as_f64().unwrap())
                .collect::<Vec<_>>(),
        );
        assert!(ours <= theirs + 1e-8, "{name}: {ours} above {theirs}");
        assert!(model.converged, "{name}");
        // The model is that of the best start: its settings give its likelihood.
        let spread =
            y.iter().map(|v| (v - model.y_mean).powi(2)).sum::<f64>() / (y.len() - 1) as f64;
        let expected = -ours - y.len() as f64 * spread.sqrt().ln();
        assert!(
            (model.log_marginal_likelihood - expected).abs() < 1e-10,
            "{name}"
        );
        // A second response starts from the draws after those of the first.
        let short = GpOptions {
            max_iterations: 1,
            ..options.clone()
        };
        let second = GaussianProcess::fit_response(&x, &y, &short, 1).unwrap();
        let starts = case["secondStarts"].as_array().unwrap();
        assert_eq!(second.searches.len(), starts.len() + 1);
        for (search, start) in second.searches[1..].iter().zip(starts) {
            assert_close(&name, &search.start, &flat(start), 1e-12, 0.0);
        }
    }
}

#[test]
fn gaussian_process_edges() {
    let id = |x: &Mat, y: &[f64], o: GpOptions| GaussianProcess::fit(x, y, &o).unwrap_err().id;
    let x = Mat::new(4, 2, vec![1.0, 2.0, 2.0, 1.0, 3.0, 5.0, 4.0, 4.0]).unwrap();
    let y = [1.0, 2.0, 3.0, 5.0];
    let defaults = GpOptions::default;
    let hyper = "patworks:regression:InvalidHyperparameter";
    for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(
            id(
                &x,
                &y,
                GpOptions {
                    noise_sd: Some(bad),
                    ..defaults()
                }
            ),
            hyper
        );
        assert_eq!(
            id(
                &x,
                &y,
                GpOptions {
                    signal_sd: Some(bad),
                    ..defaults()
                }
            ),
            hyper
        );
        assert_eq!(
            id(
                &x,
                &y,
                GpOptions {
                    length_scale: Some(vec![bad]),
                    ..defaults()
                }
            ),
            hyper
        );
    }
    assert_eq!(
        id(
            &x,
            &y,
            GpOptions {
                length_scale: Some(vec![1.0, 2.0]),
                ..defaults()
            }
        ),
        hyper
    );
    assert_eq!(
        id(
            &x,
            &y,
            GpOptions {
                ard: true,
                length_scale: Some(vec![1.0; 3]),
                ..defaults()
            }
        ),
        hyper
    );
    let one = Mat::new(1, 2, vec![1.0, 2.0]).unwrap();
    assert_eq!(
        id(&one, &[1.0], defaults()),
        "patworks:regression:TooFewSamples"
    );
    assert_eq!(
        id(&x, &y[..3], defaults()),
        "patworks:regression:ResponseSize"
    );

    // One length scale given for all variables is one for each.
    let given = |length: Vec<f64>| GpOptions {
        ard: true,
        length_scale: Some(length),
        ..defaults()
    };
    let same = GaussianProcess::fit(&x, &y, &given(vec![0.7])).unwrap();
    assert_eq!(
        same.theta,
        GaussianProcess::fit(&x, &y, &given(vec![0.7; 2]))
            .unwrap()
            .theta
    );

    // A constant response: its value everywhere, whatever the settings are.
    let flat_y = GaussianProcess::fit(&x, &[3.0; 4], &defaults()).unwrap();
    assert_eq!(
        (flat_y.y_scale, flat_y.predict(&x).unwrap()),
        (1.0, vec![3.0; 4])
    );

    // Two equal rows and noise below rounding: the covariance is singular, and jitter is added.
    let twice = Mat::new(4, 1, vec![0.0, 0.0, 1.0, 2.0]).unwrap();
    let tiny = GpOptions {
        optimize: false,
        noise_sd: Some(1e-12),
        ..defaults()
    };
    let model = GaussianProcess::fit(&twice, &y, &tiny).unwrap();
    assert!(
        model.jitter >= 1e-10 && model.jitter <= 1e-2,
        "{}",
        model.jitter
    );
    let between = model.predict(&Mat::new(1, 1, vec![0.0]).unwrap()).unwrap()[0];
    assert!(
        (between - 1.5).abs() < 1e-3,
        "the mean of the two values: {between}"
    );

    // Far from the data the SD is that of the signal and the prediction the mean.
    let model = GaussianProcess::fit(&x, &y, &defaults()).unwrap();
    let (far, sd) = model
        .predict_sd(&Mat::new(1, 2, vec![1e6, -1e6]).unwrap(), true)
        .unwrap();
    assert_eq!(far, [model.y_mean]);
    assert!((sd[0] - model.signal_sd.hypot(model.noise_sd)).abs() < 1e-12);
    assert_eq!(
        model.predict(&Mat::zeros(1, 3)).unwrap_err().id,
        "patworks:estimator:FeatureMismatch"
    );

    // Units of the spectra and the response: the same model.
    let mut other = x.clone();
    other.data.iter_mut().for_each(|v| *v = 1000.0 * *v + 7.0);
    let scaled: Vec<f64> = y.iter().map(|v| 50.0 - 4.0 * v).collect();
    let moved = GaussianProcess::fit(&other, &scaled, &defaults()).unwrap();
    let expected: Vec<f64> = model
        .predict(&x)
        .unwrap()
        .iter()
        .map(|v| 50.0 - 4.0 * v)
        .collect();
    assert_close(
        "units",
        &moved.predict(&other).unwrap(),
        &expected,
        1e-7,
        0.0,
    );
}

/// The value and gradient of 101 samples (over several blocks of rows) by the
/// likelihood of a permutation of the same samples: the same but for rounding.
#[test]
fn gaussian_process_does_not_depend_on_the_order_of_the_samples() {
    let n = 101;
    let row = |i: usize| [(0.7 * i as f64).sin(), (1.3 * i as f64).cos()];
    let value = |i: usize| (2.0 * row(i)[0]).sin() + 0.1 * (17.0 * i as f64).sin();
    let of = |order: &[usize]| {
        let x = Mat::new(n, 2, order.iter().flat_map(|i| row(*i)).collect()).unwrap();
        let y: Vec<f64> = order.iter().map(|i| value(*i)).collect();
        let theta = [-0.4, 0.2, -1.5];
        let likelihood = Likelihood::new(&x, &y, GpKernel::Matern52, false);
        let (value, state) = likelihood.at(&theta);
        let gradient = likelihood.gradient(&theta, &state.unwrap());
        [vec![value], gradient].concat()
    };
    let forward: Vec<usize> = (0..n).collect();
    let mixed: Vec<usize> = (0..n).map(|i| 37 * i % n).collect();
    worst(
        "the order of the samples",
        max_abs_diff(&of(&forward), &of(&mixed)),
        1e-10,
    );
}

// ----------------------------------------------------- ConsistencyRegressor

/// Options as the fixtures write them (PATworks' names in camelCase).
fn pair_options(o: &Value) -> ConsistencyOptions {
    let of = |name: &str, default: f64| o[name].as_f64().unwrap_or(default);
    let whole = |name: &str, default: usize| o[name].as_u64().map_or(default, |v| v as usize);
    let d = ConsistencyOptions::default();
    ConsistencyOptions {
        method: match o["method"].as_str() {
            Some("teacher") => ConsistencyMethod::Teacher,
            _ => ConsistencyMethod::Paired,
        },
        regularization: of("regularization", d.regularization),
        consistency_weight: of("consistencyWeight", d.consistency_weight),
        teacher_updates: whole("teacherUpdates", d.teacher_updates),
        max_disagreement: of("maxDisagreement", d.max_disagreement),
        synthetic_count: whole("syntheticCount", d.synthetic_count),
        gan_epochs: whole("ganEpochs", d.gan_epochs),
        seed: whole("seed", d.seed as usize) as u32,
    }
}

/// `null` is a pair without a reference value.
fn with_gaps(y: &Value) -> Vec<f64> {
    let values = y.as_array().unwrap().iter();
    values.map(|v| v.as_f64().unwrap_or(f64::NAN)).collect()
}

/// The second view of the reference script: another gain, a sloping background, a shifted channel.
fn other_instrument(x: &Mat) -> Mat {
    let mut out = x.clone();
    for i in 0..x.rows {
        for j in 0..x.cols {
            let shifted = if j > 0 {
                0.3 * (x.get(i, j - 1) - x.get(i, j))
            } else {
                0.0
            };
            out.row_mut(i)[j] = 1.02 * x.get(i, j) + 0.01 * (j as f64 / 150.0).sin() + shifted;
        }
    }
    out
}

fn offset_by(values: Vec<f64>, offset: f64) -> Vec<f64> {
    values.iter().map(|v| v + offset).collect()
}

#[test]
fn consistency_as_patworks_tests_state() {
    let all = load("regression_patworks.json");
    let all = &all["consistency"];
    let (x, y) = (matrix(&all["X"]), with_gaps(&all["y"]));
    let fit = |v: &Mat, o: &Value| Consistency::fit(&x, v, &y, &pair_options(o)).unwrap();

    let case = &all["supervised"];
    let ridge = flat(&case["expect"]["coefficients"]);
    let own = fit(&x, &case["options"]);
    assert_close("ridge", &own.coefficients, &ridge, 1e-8, 0.0);
    assert_eq!(
        (own.labeled_count, own.pair_count, own.view_offset),
        (16, 32, 0.0)
    );
    let pulled = fit(&matrix(&case["other"]["V"]), &case["other"]["options"]);
    assert!(pulled.coefficients[2].abs() < ridge[2].abs());
    let gone = Consistency::fit(&x, &x, &vec![f64::NAN; 32], &pair_options(&case["options"]));
    assert_eq!(gone.unwrap_err().id, "patworks:regression:Labels");

    let case = &all["teacher"];
    let v = matrix(&case["V"]);
    let one = fit(&v, &case["options"]);
    let expect = &case["expect"];
    assert_close(
        "teacher",
        &one.coefficients,
        &flat(&expect["coefficients"]),
        1e-10,
        0.0,
    );
    assert_close(
        "offset",
        &[one.view_offset],
        &[expect["viewOffset"].as_f64().unwrap()],
        1e-10,
        0.0,
    );
    assert_close(
        "intercept",
        &[one.intercept],
        &[expect["intercept"].as_f64().unwrap()],
        1e-12,
        0.0,
    );
    let settled = fit(&v, &case["settled"]["options"]);
    let shift = flat(&case["shift"]);
    let bias: f64 = shift
        .iter()
        .zip(&settled.coefficients)
        .map(|(s, b)| -s * b)
        .sum();
    assert_close("bias", &[settled.view_offset], &[bias], 1e-4, 0.0);
    assert_close(
        "near the truth",
        &settled.coefficients,
        &[2.0, -0.4, 1.0],
        0.06,
        0.0,
    );
    let second = offset_by(settled.predict(&v).unwrap(), settled.view_offset);
    assert_close(
        "both views",
        &second,
        &settled.predict(&x).unwrap(),
        1e-4,
        0.0,
    );

    let case = &all["synthetic"];
    let made = fit(&matrix(&case["V"]), &case["options"]);
    assert!(made.predict(&x).unwrap().iter().all(|v| v.is_finite()));
    assert_eq!(made.synthetic_count_used, 8);
    assert!(made.pseudo_label_counts.iter().all(|c| *c <= 16 + 8));
}

#[test]
fn consistency_against_stacked_least_squares() {
    let all = load("regression_reference.json");
    let all = &all["consistency"];
    let beer = load_beer();
    let (cal, new) = (
        matrix(&beer["calibration"]["X"]),
        matrix(&beer["test"]["X"]),
    );
    let few: Vec<f64> = flat(&beer["calibration"]["y"]);
    let few = few
        .iter()
        .enumerate()
        .map(|(i, v)| if i % 3 == 0 { *v } else { f64::NAN });
    let few: Vec<f64> = few.collect();
    let small = (
        matrix(&all["small"]["X"]),
        matrix(&all["small"]["V"]),
        with_gaps(&all["small"]["y"]),
    );
    let mut most = [0.0f64; 3];
    for case in all["cases"].as_array().unwrap() {
        let options = pair_options(&case["options"]);
        let (x, v, y, first, second) = if case["data"] == "small" {
            (
                small.0.clone(),
                small.1.clone(),
                &small.2,
                small.0.clone(),
                small.1.clone(),
            )
        } else {
            let step = if case["data"] == "beer" { 1 } else { 4 };
            let of = |m: &Mat| {
                let rows = (0..m.rows).flat_map(|i| m.row(i).iter().step_by(step).copied());
                let counts = |v: f64| (1e6 * v + 0.5).floor();
                let rows = rows.map(|v| {
                    if case["data"] == "counts" {
                        counts(v)
                    } else {
                        v
                    }
                });
                Mat::new(m.rows, m.cols.div_ceil(step), rows.collect()).unwrap()
            };
            (
                of(&cal),
                of(&other_instrument(&cal)),
                &few,
                of(&new),
                of(&other_instrument(&new)),
            )
        };
        let model = Consistency::fit(&x, &v, y, &options).unwrap();
        let counts: Vec<f64> = model
            .pseudo_label_counts
            .iter()
            .map(|c| *c as f64)
            .collect();
        assert_eq!(
            counts,
            flat(&case["pseudoLabelCounts"]),
            "{}",
            case["options"]
        );
        let norm = model.coefficients.iter().map(|b| b * b).sum::<f64>().sqrt();
        let found = [
            max_abs_diff(&model.predict(&first).unwrap(), &flat(&case["first"])),
            max_abs_diff(&model.predict(&second).unwrap(), &flat(&case["second"])),
            (model.view_offset - case["viewOffset"].as_f64().unwrap()).abs()
                + (norm / case["norm"].as_f64().unwrap() - 1.0).abs(),
        ];
        println!("{} {}: {found:?}", case["data"], case["options"]);
        for (m, f) in most.iter_mut().zip(found) {
            *m = m.max(f);
        }
    }
    for (what, found) in [
        "first view",
        "second view",
        "offset and size of the coefficients",
    ]
    .iter()
    .zip(most)
    {
        worst(what, found, 1e-7);
    }
    for case in all["pairs"].as_array().unwrap() {
        let o = pair_options(&case["options"]);
        let (first, second) =
            synthetic_pairs(&small.0, &small.1, o.synthetic_count, o.gan_epochs, o.seed).unwrap();
        let found = max_abs_diff(&first.data, &flat(&case["first"]))
            .max(max_abs_diff(&second.data, &flat(&case["second"])));
        worst(
            "made-up pairs, trained by gradients of a complex step",
            found,
            1e-10,
        );
    }
}

#[test]
fn consistency_edges() {
    let x = Mat::new(4, 1, vec![1.0, 2.0, 3.0, 5.0]).unwrap();
    let y = [1.0, f64::NAN, 3.0, 4.0];
    let id =
        |v: &Mat, y: &[f64], o: ConsistencyOptions| Consistency::fit(&x, v, y, &o).unwrap_err().id;
    let defaults = ConsistencyOptions::default;
    let labels = "patworks:regression:Labels";
    assert_eq!(
        id(&Mat::zeros(3, 1), &y, defaults()),
        "patworks:regression:Pairs"
    );
    assert_eq!(
        id(&Mat::zeros(4, 2), &y, defaults()),
        "patworks:regression:Pairs"
    );
    assert_eq!(id(&x, &y[..3], defaults()), labels);
    assert_eq!(
        id(&x, &[1.0, f64::NAN, f64::NAN, f64::NAN], defaults()),
        labels
    );
    assert_eq!(id(&x, &[2.0, f64::NAN, 2.0, 2.0], defaults()), labels);
    assert_eq!(id(&x, &[1.0, f64::INFINITY, 2.0, 2.0], defaults()), labels);
    let made = ConsistencyOptions {
        synthetic_count: 3,
        ..defaults()
    };
    assert_eq!(id(&x, &y, made.clone()), "patworks:regression:Generator");
    let flat_x = Mat::new(4, 1, vec![2.0; 4]).unwrap();
    let made = ConsistencyOptions {
        method: ConsistencyMethod::Teacher,
        ..made
    };
    assert_eq!(
        Consistency::fit(&flat_x, &flat_x, &y, &made)
            .unwrap_err()
            .id,
        "patworks:regression:Rank"
    );

    // Every pair has a reference: "teacher" has nothing to add, and says so by its counts.
    let teacher = ConsistencyOptions {
        method: ConsistencyMethod::Teacher,
        ..defaults()
    };
    let full = [1.0, 2.0, 3.0, 4.0];
    let model = Consistency::fit(&x, &x, &full, &teacher).unwrap();
    assert_eq!(
        (model.pseudo_label_counts, model.view_offset),
        (vec![0; 8], 0.0)
    );

    // Counts of ten million with the default penalty: the normal equations lose
    // it to rounding. Two equal channels predict as one that is the root of 2 larger.
    let one: Vec<f64> = [1.0, 2.0, 3.0, 5.0, 4.0, 2.5]
        .iter()
        .map(|v| 1e7 * v)
        .collect();
    let y = [1.0, 2.2, f64::NAN, 4.9, f64::NAN, 2.4];
    let two = Mat::new(6, 2, one.iter().flat_map(|v| [*v, *v]).collect()).unwrap();
    let single = Mat::new(6, 1, one.iter().map(|v| v * 2f64.sqrt()).collect()).unwrap();
    for options in [defaults(), teacher] {
        let both = Consistency::fit(&two, &two, &y, &options).unwrap();
        let alone = Consistency::fit(&single, &single, &y, &options).unwrap();
        let (both, alone) = (both.predict(&two).unwrap(), alone.predict(&single).unwrap());
        assert_close("equal channels", &both, &alone, 1e-10, 0.0);
    }
}

// ---------------------------------------------------- PairedBarlowRegressor

fn barlow_options(o: &Value) -> BarlowOptions {
    let whole = |name: &str, default: usize| o[name].as_u64().map_or(default, |v| v as usize);
    let d = BarlowOptions::default();
    BarlowOptions {
        dimension: whole("dimension", d.dimension),
        num_basis: whole("numBasis", d.num_basis),
        epochs: whole("epochs", d.epochs),
        redundancy: o["redundancy"].as_f64().unwrap_or(d.redundancy),
        supervised_weight: o["supervisedWeight"]
            .as_f64()
            .unwrap_or(d.supervised_weight),
    }
}

/// Every `step`th channel.
fn every(x: &Mat, step: usize) -> Mat {
    let rows = (0..x.rows).flat_map(|i| x.row(i).iter().step_by(step).copied());
    Mat::new(x.rows, x.cols.div_ceil(step), rows.collect()).unwrap()
}

#[test]
fn paired_barlow_as_patworks_tests_state() {
    let all = load("regression_patworks.json");
    let case = &all["pairedBarlow"];
    let (x, v, y) = (
        matrix(&case["X"]),
        matrix(&case["V"]),
        with_gaps(&case["y"]),
    );
    let options = barlow_options(&case["options"]);
    let fit = || PairedBarlow::fit(&x, &v, &y, &options).unwrap();
    let (one, again) = (fit(), fit());
    assert_eq!(one.predict(&x).unwrap(), again.predict(&x).unwrap());
    assert_eq!((one.labeled_count, one.pair_count), (16, 32));
    assert!(*one.loss.last().unwrap() <= one.loss[0] + 1e-10);
    let id = |v: &Mat| PairedBarlow::fit(&x, v, &y, &options).unwrap_err().id;
    assert_eq!(id(&Mat::zeros(31, 3)), "patworks:regression:Pairs");
}

/// The loss and its gradient against the same loss differentiated by a complex
/// step (2e-15), and against central differences of our own loss.
#[test]
fn paired_barlow_gradient() {
    let all = load("regression_reference.json");
    let [mut loss, mut slope, mut differences] = [0.0f64; 3];
    for case in all["pairedBarlow"]["gradient"].as_array().unwrap() {
        let problem = Barlow {
            a: matrix(&case["a"]),
            b: matrix(&case["b"]),
            assayed: matrix(&case["h"]),
            target: flat(&case["y"]),
            redundancy: case["redundancy"].as_f64().unwrap(),
            supervised_weight: case["supervisedWeight"].as_f64().unwrap(),
        };
        let w = matrix(&case["w"]);
        let at = problem.at(&w);
        loss = loss.max((at.loss - case["loss"].as_f64().unwrap()).abs());
        slope = slope.max(max_abs_diff(&at.gradient.data, &flat(&case["gradient"])));
        for k in 0..w.data.len() {
            let moved = |by: f64| {
                let mut there = w.clone();
                there.data[k] += by;
                problem.at(&there).loss
            };
            let found = (moved(1e-5) - moved(-1e-5)) / 2e-5;
            differences = differences.max((found - at.gradient.data[k]).abs());
        }
    }
    worst("loss", loss, 1e-12);
    worst("gradient, complex step", slope, 1e-12);
    worst("gradient, central differences", differences, 1e-7);
}

#[test]
fn paired_barlow_against_numpy() {
    let all = load("regression_reference.json");
    let all = &all["pairedBarlow"];
    let beer = load_beer();
    let (cal, new) = (
        matrix(&beer["calibration"]["X"]),
        matrix(&beer["test"]["X"]),
    );
    let references = flat(&beer["calibration"]["y"]);
    let few = references.iter().enumerate();
    let few: Vec<f64> = few
        .map(|(i, v)| if i % 3 == 0 { *v } else { f64::NAN })
        .collect();
    let small = &all["small"];
    let [mut losses, mut predictions, mut size] = [0.0f64; 3];
    for case in all["cases"].as_array().unwrap() {
        let step = if case["data"] == "quarter" { 4 } else { 1 };
        let views = |of: &Mat| [every(of, step), every(&other_instrument(of), step)];
        let ([x, v], y, [first, second]) = if case["data"] == "small" {
            let both = || [matrix(&small["X"]), matrix(&small["V"])];
            (both(), with_gaps(&small["y"]), both())
        } else {
            (views(&cal), few.clone(), views(&new))
        };
        let model = PairedBarlow::fit(&x, &v, &y, &barlow_options(&case["options"])).unwrap();
        let expected = flat(&case["loss"]);
        assert_eq!(model.loss.len(), expected.len(), "{}", case["options"]);
        assert_eq!(model.converged, expected.len() - 1 < model.options.epochs);
        assert!(model.loss.windows(2).all(|w| w[1] < w[0]));
        let own = model.coefficients.iter().map(|b| b * b).sum::<f64>().sqrt();
        let found = [
            max_abs_diff(&model.loss, &expected),
            max_abs_diff(&model.predict(&first).unwrap(), &flat(&case["first"])).max(max_abs_diff(
                &model.predict(&second).unwrap(),
                &flat(&case["second"]),
            )),
            (own / case["norm"].as_f64().unwrap() - 1.0).abs(),
        ];
        println!("{} {}: {found:?}", case["data"], case["options"]);
        losses = losses.max(found[0]);
        predictions = predictions.max(found[1]);
        size = size.max(found[2]);
    }
    worst("the loss of every step", losses, 1e-9);
    worst("predictions of both views", predictions, 1e-7);
    worst("size of the coefficients", size, 1e-7);
}

#[test]
fn paired_barlow_edges() {
    let all = load("regression_patworks.json");
    let case = &all["pairedBarlow"];
    let (x, v, y) = (
        matrix(&case["X"]),
        matrix(&case["V"]),
        with_gaps(&case["y"]),
    );
    let options = |dimension| BarlowOptions {
        dimension,
        ..BarlowOptions::default()
    };
    let model = PairedBarlow::fit(&x, &v, &y, &options(3)).unwrap();
    // What the encoding says is what is predicted, in both views; units do not matter.
    let scaled = |m: &Mat| Mat::new(m.rows, m.cols, m.data.iter().map(|v| 1e-9 * v).collect());
    let (tiny, other) = (scaled(&x).unwrap(), scaled(&v).unwrap());
    let small = PairedBarlow::fit(&tiny, &other, &y, &options(3)).unwrap();
    let apart = max_abs_diff(&small.predict(&other).unwrap(), &model.predict(&v).unwrap());
    worst("spectra in other units", apart, 1e-9);
    let too_many = PairedBarlow::fit(&x, &v, &y, &options(4)).unwrap_err();
    assert_eq!(too_many.id, "patworks:regression:Rank");
    let flat_x = Mat::new(32, 3, vec![2.0; 96]).unwrap();
    let id = |a: &Mat, b: &Mat, y: &[f64], o| PairedBarlow::fit(a, b, y, &o).unwrap_err().id;
    assert_eq!(
        id(&flat_x, &flat_x, &y, options(1)),
        "patworks:regression:Rank"
    );
    assert_eq!(
        id(&x, &v, &[1.0; 32], options(1)),
        "patworks:regression:Labels"
    );
    let negative = BarlowOptions {
        redundancy: -1.0,
        ..options(1)
    };
    assert_eq!(
        id(&x, &v, &y, negative),
        "MATLAB:validators:mustBeNonnegative"
    );
    assert_eq!(
        id(&x, &v, &y, options(0)),
        "MATLAB:validators:mustBePositive"
    );
    // One identical view twice: the correlations are 1 from the start, and only the references move the encoder.
    let same = PairedBarlow::fit(&x, &x, &y, &options(1)).unwrap();
    assert!(same.converged && same.loss.last() < same.loss.first());
}

/// The components of noisy spectra, many of them in the noise, without the full
/// SVD: as that finds them. Tall and wide, a large and a small mean.
#[test]
fn paired_barlow_components_without_the_full_svd() {
    let mut state = patworks_core::augment::RandomState::new(4);
    for (n, p, noise, size) in [
        (150, 320, 1e-3, 1.0),
        (300, 130, 1e-4, 1e3),
        (150, 200, 1e-2, 1e-4),
    ] {
        let amounts: Vec<f64> = (0..8 * n).map(|_| state.standard_normal()).collect();
        let band = |k: usize, j: usize| ((j * (k + 1)) as f64 / 17.0 + k as f64).sin();
        let data = (0..n * p).map(|at| {
            let (i, j) = (at / p, at % p);
            let clean: f64 = (0..8)
                .map(|k| amounts[8 * i + k] * band(k, j) / (1 << k) as f64)
                .sum();
            size * (clean + noise * state.standard_normal())
        });
        let x = Mat::new(n, p, data.collect()).unwrap();
        let found = leading(&x, 24);
        assert!(!found.exact, "{n} x {p}: the full SVD was taken");
        let full = decompose(&x, 24, Route::Exact);
        let values = found
            .s
            .iter()
            .zip(&full.s)
            .map(|(a, b)| (a / b - 1.0).abs());
        worst("singular values", values.fold(0.0, f64::max), 1e-12);
        let vectors = (0..24).map(|k| {
            let (a, b) = (found.v.column(k), full.v.column(k));
            let along: f64 = a.iter().zip(&b).map(|(a, b)| a * b).sum();
            let rest = a.iter().zip(&b).map(|(a, b)| (a - along * b).powi(2));
            rest.sum::<f64>().sqrt()
        });
        worst("singular vectors", vectors.fold(0.0, f64::max), 1e-9);
    }
}
