//! The regressors of the family `regression` against
//!
//! - what PATworks' own tests state (`regression_patworks.json`,
//!   tools/extract_regression_fixtures.py), with their tolerances;
//! - independent calculations (`regression_reference.json`,
//!   tools/make_regression_reference.py; what each is, stands there);
//! - what must hold whatever the numbers are.

mod common;

use common::{assert_close, flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::gaussian_process::{GaussianProcess, GpKernel, GpOptions, Likelihood};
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
