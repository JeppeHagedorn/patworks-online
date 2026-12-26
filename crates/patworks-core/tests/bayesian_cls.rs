//! `bayesian_cls` against
//!
//! - what PATworks' own tests state (`regression_patworks.json`, key
//!   `bayesianCLS`, tools/extract_regression_fixtures.py), with their tolerances;
//! - posteriors that need no sampling, the same sampler written again with
//!   NumPy, and convergence measures by its FFT (`bayesian_cls_reference.json`,
//!   tools/make_bayesian_cls_reference.py);
//! - what must hold whatever the numbers are.

mod common;

use common::{assert_close, flat, load, matrix, max_abs_diff};
use patworks_core::bayesian_cls::{bayesian_cls, convergence, BayesOptions, Constraint, Posterior};
use patworks_core::Mat;
use serde_json::Value;

fn options(o: &Value) -> BayesOptions {
    let default = BayesOptions::default();
    let of = |name: &str| o[name].as_f64();
    let count = |name: &str, default: usize| of(name).map_or(default, |v| v as usize);
    BayesOptions {
        constraint: match o["constraint"].as_str() {
            Some("unconstrained") => Constraint::Unconstrained,
            Some("nonnegative") => Constraint::Nonnegative,
            _ => Constraint::Simplex,
        },
        baseline_order: of("baselineOrder").map_or(-1, |v| v as i32),
        confidence: of("confidence").unwrap_or(0.95),
        num_draws: count("numDraws", default.num_draws),
        num_warmup: count("numWarmup", default.num_warmup),
        num_chains: count("numChains", default.num_chains),
        prior_alpha: if o["priorAlpha"].is_null() {
            vec![1.0]
        } else {
            flat(&o["priorAlpha"])
        },
        prior_precision: of("priorPrecision").unwrap_or(0.0),
        keep_draws: false,
        seed: of("seed").map_or(default.seed, |v| v as u32),
    }
}

/// One line for each spectrum, and one name of what it is.
fn all(found: &[Posterior], of: impl Fn(&Posterior) -> Vec<f64>) -> Vec<f64> {
    found.iter().flat_map(of).collect()
}

fn random(seed: u32, rows: usize, cols: usize) -> Mat {
    let mut state = patworks_core::augment::RandomState::new(seed);
    Mat::new(
        rows,
        cols,
        (0..rows * cols).map(|_| state.standard_normal()).collect(),
    )
    .unwrap()
}

/// `amounts` of three bands of 60 channels, with noise.
fn mixture(amounts: &[f64], noise: f64, seed: u32) -> (Mat, Mat) {
    let band =
        |k: usize, j: usize| (-((j as f64 / 59.0 - 0.25 * (k + 1) as f64) / 0.15).powi(2)).exp();
    let pure = Mat::new(3, 60, (0..180).map(|i| band(i / 60, i % 60)).collect()).unwrap();
    let mut x = random(seed, amounts.len() / 3, 60);
    for i in 0..x.rows {
        for j in 0..60 {
            let sum: f64 = (0..3)
                .map(|k| amounts[3 * i + k] * pure.data[60 * k + j])
                .sum();
            x.data[60 * i + j] = sum + noise * x.data[60 * i + j];
        }
    }
    (x, pure)
}

#[test]
fn as_patworks_tests_state() {
    let cases = &load("regression_patworks.json")["bayesianCLS"];
    let run = |name: &str| {
        let case = &cases[name];
        let found = bayesian_cls(
            &matrix(&case["X"]),
            &matrix(&case["S"]),
            &options(&case["options"]),
        );
        (found.unwrap(), case["expect"].clone())
    };
    let number = |v: &Value| v.as_f64().unwrap();

    let (found, expect) = run("conjugate");
    assert_close(
        "MAP",
        &all(&found, |p| p.map.clone()),
        &flat(&expect["map"]),
        number(&expect["mapAbs"]),
        0.0,
    );
    assert_close(
        "PosteriorSD",
        &all(&found, |p| p.sd.clone()),
        &flat(&expect["posteriorSD"]),
        0.0,
        number(&expect["sdRel"]),
    );
    assert_close(
        "NoiseSigmaMean",
        &all(&found, |p| vec![p.noise]),
        &flat(&expect["noiseSigmaMean"]),
        0.0,
        number(&expect["noiseRel"]),
    );

    let (found, expect) = run("shrinkage");
    assert_close(
        "MAP",
        &found[0].map,
        &flat(&expect["map"]),
        0.0,
        number(&expect["mapRel"]),
    );
    assert_close(
        "PosteriorSD",
        &found[0].sd,
        &flat(&expect["posteriorSD"]),
        0.0,
        number(&expect["sdRel"]),
    );

    let (found, expect) = run("simplex");
    assert_close(
        "PosteriorMean",
        &found[0].mean[..1],
        &[number(&expect["mean"])],
        number(&expect["meanAbs"]),
        0.0,
    );
    assert_close(
        "PosteriorSD",
        &found[0].sd[..1],
        &[number(&expect["sd"])],
        0.0,
        number(&expect["sdRel"]),
    );

    let (found, expect) = run("nonnegative");
    assert_close(
        "PosteriorMean",
        &found[0].mean,
        &flat(&expect["posteriorMean"]),
        0.0,
        number(&expect["meanRel"]),
    );
    assert!(found[0].lower.iter().all(|v| *v >= 0.0));

    for name in ["drift", "repeats"] {
        let (found, expect) = run(name);
        let truth = matrix(&expect["truth"]);
        for (i, p) in found.iter().enumerate() {
            assert!((p.mean.iter().sum::<f64>() - 1.0).abs() < number(&expect["sumAbs"]));
            assert_close(
                "PosteriorMean",
                &p.mean,
                truth.row(i),
                number(&expect["meanAbs"]),
                0.0,
            );
        }
        let (again, _) = run(name);
        assert_eq!(
            all(&found, |p| p.mean.clone()),
            all(&again, |p| p.mean.clone())
        );
        if name == "drift" {
            for (i, p) in found.iter().enumerate() {
                for (k, truth) in truth.row(i).iter().enumerate() {
                    assert!(p.lower[k] >= 0.0 && p.upper[k] <= 1.0);
                    let sds = (p.mean[k] - truth).abs() / p.sd[k];
                    assert!(sds < number(&expect["withinSD"]), "{sds}");
                    assert!(p.convergence.split_r_hat[k] < number(&expect["splitRHatBelow"]));
                    assert!(p.convergence.ess[k] > number(&expect["essAbove"]));
                }
            }
        }
    }
}

/// Mean, SD, limits, correlations and noise of the posterior itself. What a
/// sampled number may differ is known from the effective sample size n: SD /
/// sqrt(n) for the mean, about SD / sqrt(2 n) (more for heavy tails) for the
/// SD, 2.7 SD / sqrt(n) for a 95 % limit.
#[test]
fn against_posteriors_without_sampling() {
    let reference = load("bayesian_cls_reference.json");
    for case in reference["exact"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let o = BayesOptions {
            num_draws: 20000,
            num_warmup: 1000,
            ..options(&case["options"])
        };
        let x = Mat::new(1, flat(&case["x"]).len(), flat(&case["x"])).unwrap();
        let p = &bayesian_cls(&x, &matrix(&case["S"]), &o).unwrap()[0];
        let of = |name: &str| flat(&case["posterior"][name]);
        let k = p.mean.len();
        let mut far = [0.0f64; 5];
        for i in 0..k {
            let (sd, n) = (of("sd")[i], p.convergence.ess[i]);
            assert!(n > 1000.0, "{name}: {n} effective draws");
            assert!(p.convergence.split_r_hat[i] < 1.01, "{name}");
            let error = sd / n.sqrt();
            far[0] = far[0].max((p.mean[i] - of("mean")[i]).abs() / error);
            far[1] = far[1].max((p.sd[i] - sd).abs() / error);
            for (own, name) in [
                (&p.lower, "lower"),
                (&p.median, "median"),
                (&p.upper, "upper"),
            ] {
                far[2] = far[2].max((own[i] - of(name)[i]).abs() / error);
            }
            for j in 0..k {
                far[3] = far[3].max(
                    (p.correlation[k * i + j] - of("correlation")[k * i + j]).abs() * n.sqrt(),
                );
            }
        }
        far[4] = (p.noise / case["posterior"]["noise"].as_f64().unwrap() - 1.0).abs();
        println!("{name}: in standard errors of the mean, mean {:.1}, SD {:.1}, limits {:.1}, correlations {:.1}; noise {:.1e}; R-hat {:.4}, {:.0} effective draws of 80000", far[0], far[1], far[2], far[3], far[4], p.convergence.split_r_hat.iter().fold(0.0f64, |m, v| m.max(*v)), p.convergence.ess.iter().fold(f64::INFINITY, |m, v| m.min(*v)));
        assert!(
            far[0] < 4.0 && far[1] < 5.0 && far[2] < 12.0 && far[3] < 5.0,
            "{name}: {far:?}"
        );
        assert!(far[4] < 0.003, "{name}: {far:?}");
    }
}

/// With NumPy's `RandomState([seed, number])` for its random numbers, the
/// sampler written again gives the same chains.
#[test]
fn draw_for_draw_as_numpy() {
    let reference = load("bayesian_cls_reference.json");
    for case in reference["draws"].as_array().unwrap() {
        let o = BayesOptions {
            keep_draws: true,
            ..options(&case["options"])
        };
        let found = bayesian_cls(&matrix(&case["X"]), &matrix(&case["S"]), &o).unwrap();
        let mut worst = 0.0f64;
        for (p, expect) in found.iter().zip(case["spectra"].as_array().unwrap()) {
            let c = &p.convergence;
            for (own, name) in [
                (&p.mean, "posteriorMean"),
                (&p.median, "posteriorMedian"),
                (&p.sd, "posteriorSD"),
                (&p.lower, "credibleLower"),
                (&p.upper, "credibleUpper"),
                (&p.map, "map"),
                (&p.correlation, "posteriorCorrelation"),
                (&c.split_r_hat, "splitRHat"),
                (&c.mcse, "mcse"),
            ] {
                worst = worst.max(max_abs_diff(own, &flat(&expect[name])));
            }
            for (own, expect) in c.ess.iter().zip(flat(&expect["ess"])) {
                worst = worst.max((own / expect - 1.0).abs());
            }
            worst = worst.max((p.noise - expect["noiseSigmaMean"].as_f64().unwrap()).abs());
            assert_eq!(p.acceptance, expect["acceptanceRate"].as_f64().unwrap());
            let k = p.mean.len();
            assert_eq!(p.draws.len(), k * o.num_draws * o.num_chains);
            worst = worst.max(max_abs_diff(
                &p.draws[p.draws.len() - k..],
                &flat(&expect["last"]),
            ));
        }
        println!("{}: {worst:.1e} (limit 1e-9)", case["options"]);
        assert!(worst < 1e-9, "{}: {worst:e}", case["options"]);
    }
}

#[test]
fn convergence_measures() {
    for case in load("bayesian_cls_reference.json")["chains"]
        .as_array()
        .unwrap()
    {
        let chains = matrix(&case["chains"]);
        let found = convergence(&[chains.data.clone()], chains.rows);
        for (own, name) in [
            (&found.ess, "ess"),
            (&found.split_r_hat, "splitRHat"),
            (&found.mcse, "mcse"),
        ] {
            assert_close(name, own, &[case[name].as_f64().unwrap()], 0.0, 1e-11);
        }
    }
    let still = convergence(&[vec![0.5; 100]], 2);
    assert_eq!(
        (still.ess[0], still.split_r_hat[0], still.mcse[0]),
        (100.0, 1.0, 0.0)
    );
    // Two chains that stand still in different places have not met.
    let apart: Vec<f64> = (0..100).map(|i| (i / 50) as f64).collect();
    assert!(convergence(&[apart], 2).split_r_hat[0] > 1e100);
    assert!(convergence(&[vec![1.0, 2.0, 3.0]], 1).ess[0].is_nan());
}

/// Intervals of 90 % hold the true amounts in 90 % of simulated mixtures.
/// (Simplex and free amounts: the prior noise scale comes from the data, which
/// widens them a little with few channels; 60 here.)
#[test]
fn intervals_hold_the_truth_as_often_as_they_say() {
    let count = 400;
    let mut state = patworks_core::augment::RandomState::new(17);
    let mut amounts = Vec::new();
    for _ in 0..count {
        let parts: Vec<f64> = (0..3).map(|_| -(1.0 - state.rand()).ln()).collect();
        let sum: f64 = parts.iter().sum();
        amounts.extend(parts.iter().map(|v| v / sum));
    }
    let (x, pure) = mixture(&amounts, 0.1, 18);
    for constraint in [Constraint::Simplex, Constraint::Unconstrained] {
        let o = BayesOptions {
            constraint,
            confidence: 0.9,
            num_draws: 500,
            ..Default::default()
        };
        let found = bayesian_cls(&x, &pure, &o).unwrap();
        for k in 0..3 {
            let held = found.iter().enumerate().filter(|(i, p)| {
                let truth = amounts[3 * i + k];
                p.lower[k] <= truth && truth <= p.upper[k]
            });
            let share = held.count() as f64 / count as f64;
            println!("{constraint:?}, component {k}: {share}");
            // 0.9 within 3 SD of 400 trials, 0.045
            assert!((share - 0.9).abs() < 0.045, "{constraint:?}: {share}");
        }
        let noise = found.iter().map(|p| p.noise).sum::<f64>() / count as f64;
        assert!((noise - 0.1).abs() < 0.002, "{noise}");
    }
}

/// The units of the spectra, and of the amounts, change nothing but themselves.
#[test]
fn units_do_not_matter() {
    let (x, pure) = mixture(&[0.2, 0.8, 0.0, 0.0, 0.3, 0.7], 0.02, 3);
    let times = |m: &Mat, factor: f64| Mat {
        data: m.data.iter().map(|v| v * factor).collect(),
        ..m.clone()
    };
    for constraint in [
        Constraint::Simplex,
        Constraint::Nonnegative,
        Constraint::Unconstrained,
    ] {
        let o = BayesOptions {
            constraint,
            num_draws: 100,
            ..Default::default()
        };
        let plain = bayesian_cls(&x, &pure, &o).unwrap();
        // A power of two is exact in every step; others end draws apart where a step hangs on a last bit.
        for unit in [2f64.powi(-40), 2f64.powi(30)] {
            let other = bayesian_cls(&times(&x, unit), &times(&pure, unit), &o).unwrap();
            for (a, b) in plain.iter().zip(&other) {
                let far = max_abs_diff(&a.mean, &b.mean).max(max_abs_diff(&a.sd, &b.sd));
                assert!(far < 1e-9, "{constraint:?}, {unit:e}: {far:e}");
                assert!((b.noise / unit / a.noise - 1.0).abs() < 1e-9);
            }
        }
        if constraint != Constraint::Simplex {
            let (up, down) = (2f64.powi(18), 2f64.powi(-18));
            for (a, b) in plain
                .iter()
                .zip(bayesian_cls(&x, &times(&pure, up), &o).unwrap())
            {
                for k in 0..3 {
                    let far = (b.mean[k] - down * a.mean[k]).abs() / (down * a.sd[k]);
                    assert!(far < 1e-9, "{constraint:?}: {far:e}");
                }
                assert!((b.noise / a.noise - 1.0).abs() < 1e-9);
            }
        }
    }
}

#[test]
fn edges() {
    let (x, pure) = mixture(&[0.2, 0.8, 0.0, 0.0, 0.3, 0.7], 0.02, 3);
    let run = |o: BayesOptions| bayesian_cls(&x, &pure, &o);
    let few = || BayesOptions {
        num_draws: 60,
        ..Default::default()
    };

    // A spectrum's result does not depend on the others after it.
    let both = run(few()).unwrap();
    let alone = bayesian_cls(&x.select_rows(&[0]), &pure, &few()).unwrap();
    assert_eq!(both[0].mean, alone[0].mean);
    assert!(both[0].draws.is_empty());
    assert_ne!(
        run(BayesOptions { seed: 1, ..few() }).unwrap()[0].mean,
        both[0].mean
    );

    // One component on the simplex: nothing to sample.
    let one = pure.select_rows(&[2]);
    let p = &bayesian_cls(
        &x,
        &one,
        &BayesOptions {
            keep_draws: true,
            ..few()
        },
    )
    .unwrap()[1];
    let rest: f64 = x
        .row(1)
        .iter()
        .zip(one.row(0))
        .map(|(a, b)| (a - b).powi(2))
        .sum();
    assert_close("noise", &[p.noise], &[(rest / 58.0).sqrt()], 0.0, 1e-12);
    assert_eq!(
        (
            p.mean[0],
            p.sd[0],
            p.lower[0],
            p.convergence.ess[0],
            p.draws.len()
        ),
        (1.0, 0.0, 1.0, 240.0, 240)
    );

    // A baseline of any size changes nothing once it is taken out.
    let tilted = Mat {
        data: x
            .data
            .iter()
            .enumerate()
            .map(|(i, v)| v + 3.0 - 0.1 * (i % 60) as f64)
            .collect(),
        ..x.clone()
    };
    let line = || BayesOptions {
        baseline_order: 1,
        ..few()
    };
    let (a, b) = (
        run(line()).unwrap(),
        bayesian_cls(&tilted, &pure, &line()).unwrap(),
    );
    assert_close("baseline", &a[1].mean, &b[1].mean, 1e-9, 0.0);

    // A mixture without noise, and a spectrum of zeros.
    let exact = Mat {
        rows: 1,
        cols: 60,
        data: (0..60)
            .map(|j| 0.25 * pure.data[j] + 0.75 * pure.data[60 + j])
            .collect(),
    };
    for constraint in [
        Constraint::Simplex,
        Constraint::Nonnegative,
        Constraint::Unconstrained,
    ] {
        let o = BayesOptions {
            constraint,
            ..few()
        };
        let p = &bayesian_cls(&exact, &pure, &o).unwrap()[0];
        assert!(p.no_residual, "{constraint:?}");
        assert_close("no noise", &p.mean, &[0.25, 0.75, 0.0], 2e-4, 0.0);
        let nothing = Mat {
            rows: 1,
            cols: 60,
            data: vec![0.0; 60],
        };
        let p = &bayesian_cls(&nothing, &pure, &o).unwrap()[0];
        assert!(p.mean.iter().all(|v| v.is_finite()) && p.noise.is_finite());
        assert!(!run(o).unwrap()[0].no_residual);
    }

    // The same pure spectrum twice: together they are known, apart not.
    let twice = pure.select_rows(&[1, 1, 2]);
    let o = BayesOptions {
        constraint: Constraint::Unconstrained,
        keep_draws: true,
        num_draws: 500,
        ..Default::default()
    };
    let p = &bayesian_cls(&x, &twice, &o).unwrap()[1];
    assert!(p.dependent && p.sd[0] > 100.0 * p.sd[2]);
    assert!(
        !run(BayesOptions {
            constraint: Constraint::Unconstrained,
            ..few()
        })
        .unwrap()[0]
            .dependent
    );
    let p = &bayesian_cls(
        &x,
        &twice,
        &BayesOptions {
            num_draws: 4000,
            ..Default::default()
        },
    )
    .unwrap()[1];
    assert_close("half each", &p.mean[..2], &[0.15, 0.15], 0.02, 0.0);
    assert!(p.correlation[1] < -0.9);

    // Whether that is said, by what the pure spectra are, the limits and the prior.
    let row = |a: f64, b: f64, c: f64| -> Vec<f64> {
        let at = |k: usize, j: usize| pure.data[60 * k + j];
        (0..60)
            .map(|j| a * at(0, j) + b * at(1, j) + c * at(2, j))
            .collect()
    };
    let [free, positive, sum] = [
        Constraint::Unconstrained,
        Constraint::Nonnegative,
        Constraint::Simplex,
    ];
    let with = |extra: Vec<f64>, constraint, prior_precision| {
        let pure = Mat {
            rows: 4,
            cols: 60,
            data: [pure.data.as_slice(), &extra].concat(),
        };
        let o = BayesOptions {
            constraint,
            prior_precision,
            ..few()
        };
        bayesian_cls(&x, &pure, &o).unwrap()[0].dependent
    };
    for constraint in [free, positive, sum] {
        assert!(with(row(0.4, 0.6, 0.0), constraint, 0.0), "{constraint:?}");
        // One percent of something else is enough to tell them apart, as a prior is.
        let mut other = row(0.4, 0.6, 0.0);
        other[30] += 0.01;
        assert!(!with(other, constraint, 0.0), "{constraint:?}");
        assert!(
            !with(row(0.4, 0.6, 0.0), constraint, 0.01),
            "{constraint:?}"
        );
    }
    // Twice a pure spectrum is no mixture of the others where the sum is known.
    let doubled = || row(2.0, 0.0, 0.0);
    assert!(with(doubled(), free, 0.0) && with(doubled(), positive, 0.0));
    assert!(!with(doubled(), sum, 0.0));

    // What is refused, by its identifier.
    let refused = |x: &Mat, pure: &Mat, o: BayesOptions, id: &str, words: &str| {
        let e = bayesian_cls(x, pure, &o)
            .err()
            .unwrap_or_else(|| panic!("{id}: not refused"));
        assert!(
            e.id == id && e.message.contains(words),
            "{}: {}",
            e.id,
            e.message
        );
    };
    refused(
        &x.select_columns(0, 59),
        &pure,
        few(),
        "patworks:regression:FeatureMismatch",
        "59 channels, the pure spectra 60",
    );
    let (narrow, narrow_pure) = (x.select_columns(20, 25), pure.select_columns(20, 25));
    assert!(bayesian_cls(&narrow, &narrow_pure, &few()).is_ok());
    let id = "patworks:regression:InsufficientChannels";
    refused(
        &narrow,
        &narrow_pure,
        line(),
        id,
        "3 components need more than 3 channels beside the 2",
    );
    refused(
        &x,
        &pure,
        BayesOptions {
            prior_alpha: vec![1.0, 2.0],
            ..few()
        },
        "patworks:regression:PriorDimension",
        "3 components; got 2",
    );
    let id = "patworks:regression:InvalidHyperparameter";
    for o in [
        BayesOptions {
            baseline_order: 5,
            ..few()
        },
        BayesOptions {
            confidence: 1.0,
            ..few()
        },
        BayesOptions {
            num_draws: 49,
            ..few()
        },
        BayesOptions {
            num_chains: 0,
            ..few()
        },
        BayesOptions {
            prior_alpha: vec![0.0],
            ..few()
        },
        BayesOptions {
            prior_precision: -1.0,
            ..few()
        },
    ] {
        refused(&x, &pure, o, id, "NumDraws at least 50");
    }
    let gap = Mat {
        data: vec![f64::NAN; 120],
        ..x.clone()
    };
    refused(
        &gap,
        &pure,
        few(),
        "MATLAB:validators:mustBeFinite",
        "finite",
    );
    refused(
        &x,
        &pure,
        BayesOptions {
            num_draws: 20_000_000,
            ..few()
        },
        "patworks:regression:TooManyDraws",
        "fewer NumDraws",
    );
    let huge = Mat {
        data: x.data.iter().map(|v| v * 1e200).collect(),
        ..x.clone()
    };
    refused(
        &huge,
        &pure,
        few(),
        "patworks:regression:NumericalRange",
        "spectrum 1",
    );

    // Of a flat pure spectrum a constant baseline leaves nothing: known on the simplex only.
    let mut flat = pure.clone();
    flat.data[60..120].fill(0.7);
    let level = |constraint| BayesOptions {
        constraint,
        baseline_order: 0,
        ..few()
    };
    let id = "patworks:regression:NoSignal";
    refused(
        &x,
        &flat,
        level(Constraint::Nonnegative),
        id,
        "Pure spectrum 2 is zero on every channel once the baseline",
    );
    refused(
        &x,
        &flat,
        level(Constraint::Unconstrained),
        id,
        "Pure spectrum 2",
    );
    assert!(bayesian_cls(&x, &flat, &level(Constraint::Simplex)).is_ok());
    assert!(bayesian_cls(
        &x,
        &flat,
        &BayesOptions {
            prior_precision: 1.0,
            ..level(Constraint::Unconstrained)
        }
    )
    .is_ok());
    refused(
        &x,
        &Mat::zeros(2, 60),
        few(),
        id,
        "Pure spectrum 1 is zero on every channel:",
    );
}
