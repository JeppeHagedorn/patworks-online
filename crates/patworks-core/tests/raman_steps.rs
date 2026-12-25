//! BackgroundFit, BEADS and VSN as pipeline steps, against PATworks' own numbers
//! (raman_patworks.json, tools/extract_raman_fixtures.py) and an independent
//! NumPy/SciPy reference on noisy data (raman_reference.json,
//! tools/make_raman_reference.py).

use patworks_core::json::Value as Json;
use patworks_core::smoothers::{FittedSmoother, Smoother};
use patworks_core::supervised_pipeline::Chain;
use patworks_core::Mat;
use serde_json::{json, Value};

fn load(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// Numbers of a list or of a list of rows, in order.
fn flat(v: &Value) -> Vec<f64> {
    match v {
        Value::Array(items) => items.iter().flat_map(flat).collect(),
        other => vec![other.as_f64().unwrap()],
    }
}

fn mat(v: &Value) -> Mat {
    let rows = v.as_array().unwrap().len();
    let data = flat(v);
    Mat::new(rows, data.len() / rows, data).unwrap()
}

fn step(name: &str, options: &Value) -> Smoother {
    let mut o = options.clone();
    o["step"] = json!(name);
    Smoother::from_json(&Json::parse(&o.to_string()).unwrap()).unwrap()
}

fn details(fitted: &FittedSmoother, x: &Mat) -> Value {
    serde_json::from_str(&fitted.details(x).unwrap().to_json()).unwrap()
}

#[track_caller]
fn close(name: &str, actual: &[f64], expected: &[f64], relative: f64, absolute: f64) {
    assert_eq!(actual.len(), expected.len(), "{name}");
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        assert!(
            (a - e).abs() <= absolute.max(relative * e.abs()),
            "{name}[{k}]: {a} for {e}"
        );
    }
}

fn refusal(name: &str, options: Value, x: &Mat) -> &'static str {
    let mut o = options;
    o["step"] = json!(name);
    match Smoother::from_json(&Json::parse(&o.to_string()).unwrap()) {
        Err(e) => e.id,
        Ok(s) => s.fit(x, None, None).unwrap_err().id,
    }
}

/// The five cases of BackgroundRemovalTest.m, at its own tolerances.
#[test]
fn background_fit_matches_patworks() {
    for case in load("raman_patworks.json")["backgroundFit"]
        .as_array()
        .unwrap()
    {
        let name = case["name"].as_str().unwrap();
        let x = mat(&case["X"]);
        let fitted = step("BackgroundFit", &case["options"])
            .fit(&x, None, None)
            .unwrap();
        assert!(fitted.warnings.is_empty(), "{name}: {:?}", fitted.warnings);
        let d = details(&fitted, &x);
        let (relative, absolute) = (
            case["relTol"].as_f64().unwrap_or(0.0),
            case["absTol"].as_f64().unwrap_or(0.0),
        );
        close(
            name,
            &flat(&d["Scale"]),
            &flat(&case["scale"]),
            relative,
            absolute,
        );
        if let Some(corrected) = case.get("corrected") {
            let z = fitted.transform(&x).unwrap();
            close(name, &z.data, &flat(corrected), 0.0, absolute);
        }
    }
}

/// Amounts, baselines, corrected spectra and rounds on noisy spectra: 1e-9 of
/// spectra of height 1, where the reference solves dense systems and its
/// amounts by scipy's nnls.
#[test]
fn background_fit_matches_numpy() {
    let reference = &load("raman_reference.json")["backgroundFit"];
    let x = mat(&reference["X"]);
    for case in reference["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let mut options = case["options"].clone();
        options["background"] = reference["background"].clone();
        let fitted = step("BackgroundFit", &options).fit(&x, None, None).unwrap();
        let d = details(&fitted, &x);
        let e = &case["expected"];
        close(
            name,
            &flat(&d["Iterations"]),
            &flat(&e["iterations"]),
            0.0,
            0.0,
        );
        close(name, &flat(&d["Scale"]), &flat(&e["scale"]), 0.0, 1e-9);
        close(
            name,
            &flat(&d["Baseline"]),
            &flat(&e["baseline"]),
            0.0,
            1e-9,
        );
        let (z, warnings) = fitted.transform_with_warnings(&x).unwrap();
        assert!(warnings.is_empty());
        // In other units, by a power of two each: the same bits.
        let many = |m: &Mat, by: f64| {
            Mat::new(m.rows, m.cols, m.data.iter().map(|v| v * by).collect()).unwrap()
        };
        let (counts, tiny) = (2f64.powi(300), 2f64.powi(-300));
        let mut other = options.clone();
        let backgrounds: Vec<Vec<f64>> = options["background"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| flat(r).iter().map(|v| v * tiny).collect())
            .collect();
        other["background"] = json!(backgrounds);
        let elsewhere = step("BackgroundFit", &other).fit(&x, None, None).unwrap();
        assert_eq!(
            elsewhere.transform(&many(&x, counts)).unwrap().data,
            many(&z, counts).data,
            "{name}"
        );
        close(name, &z.data, &flat(&e["corrected"]), 0.0, 1e-9);
        // One row at a time: the same bits.
        for i in 0..x.rows {
            let alone = fitted.transform(&x.select_rows(&[i])).unwrap();
            assert_eq!(alone.data, z.row(i), "{name}");
        }
    }
}

fn wave(p: usize, f: impl Fn(f64) -> f64) -> Vec<f64> {
    (0..p)
        .map(|j| f(-1.0 + 2.0 * j as f64 / (p - 1) as f64))
        .collect()
}

/// What rounding would decide in PATworks: a background inside the baseline,
/// two that are the same, a spectrum that is background and baseline only.
#[test]
fn background_fit_leaves_nothing_to_rounding() {
    let p = 120;
    let glass = wave(p, |x| (-((x + 0.2) / 0.4).powi(2)).exp());
    let peak = wave(p, |x| (-((x - 0.3) / 0.03).powi(2)).exp());
    let x = Mat::new(
        1,
        p,
        (0..p).map(|j| peak[j] + 0.7 * glass[j] + 0.2).collect(),
    )
    .unwrap();
    for free in [false, true] {
        for baseline in ["polynomial", "whittaker"] {
            let o = json!({ "background": [vec![5.0; p], glass], "baseline": baseline, "lambda": 1e7, "asymmetry": 0.001, "nonNegativeScale": !free });
            let fitted = step("BackgroundFit", &o).fit(&x, None, None).unwrap();
            assert_eq!(fitted.warnings.len(), 1, "{:?}", fitted.warnings);
            assert!(fitted.warnings[0].starts_with("Background 1 lies inside the baseline"));
            let scale = flat(&details(&fitted, &x)["Scale"]);
            assert_eq!(scale[0], 0.0);
            assert!((scale[1] - 0.7).abs() < 0.05, "{baseline} {scale:?}");
        }
        let o = json!({ "background": [glass, glass], "asymmetry": 0, "nonNegativeScale": !free });
        let fitted = step("BackgroundFit", &o).fit(&x, None, None).unwrap();
        assert_eq!(fitted.warnings.len(), 2, "{:?}", fitted.warnings);
        let scale = flat(&details(&fitted, &x)["Scale"]);
        close("twice the same", &scale, &[0.35, 0.35], 0.0, 1e-6);
    }
    let only = Mat::new(
        2,
        p,
        (0..2 * p)
            .map(|k| if k < p { 0.1 } else { 0.4 + 1.3 * glass[k - p] })
            .collect(),
    )
    .unwrap();
    for o in [
        json!({ "background": glass }),
        json!({ "background": glass, "baseline": "whittaker" }),
    ] {
        let z = step("BackgroundFit", &o)
            .fit(&only, None, None)
            .unwrap()
            .transform(&only)
            .unwrap();
        assert_eq!(z.data, vec![0.0; 2 * p]);
    }
}

#[test]
fn background_fit_says_what_is_wrong() {
    let x = Mat::new(
        2,
        6,
        vec![1.0, 2.0, 4.0, 3.0, 2.0, 1.0, 1.0, 3.0, 5.0, 2.0, 1.0, 1.5],
    )
    .unwrap();
    let id = |o: Value| refusal("BackgroundFit", o, &x);
    let area = |name: &str| format!("patworks:preprocessing:{name}");
    assert_eq!(id(json!({})), area("MissingBackground"));
    assert_eq!(
        id(json!({ "background": [1, 1, 1, 1, 1] })),
        area("BackgroundSize")
    );
    assert_eq!(
        id(json!({ "background": [[1, 1], [2, 2]] })),
        area("BackgroundSize")
    );
    assert_eq!(
        id(json!({ "background": [[1, 1], [2]] })),
        area("BackgroundSize")
    );
    assert_eq!(
        id(json!({ "background": [0, 0, 0, 0, 0, 0] })),
        area("BackgroundSize")
    );
    assert_eq!(
        id(json!({ "background": [1, 2, 1, 2, 1, 3], "order": 4 })),
        area("TooFewFeatures")
    );
    for (key, value) in [
        ("order", json!(16)),
        ("order", json!(1.5)),
        ("asymmetry", json!(1.1)),
        ("lambda", json!(0)),
        ("baseline", json!("asls")),
        ("maxIterations", json!(0)),
        ("indices", json!(1)),
    ] {
        let mut o = json!({ "background": [1, 2, 1, 2, 1, 3] });
        o[key] = value;
        assert_eq!(id(o), area("InvalidOption"), "{key}");
    }
    // Another axis, and the same one.
    let o = json!({ "background": [1, 2, 1, 2, 1, 3], "backgroundAxis": [1, 2, 3, 4, 5, 6] });
    let s = step("BackgroundFit", &o);
    assert!(s
        .fit(&x, None, Some(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]))
        .is_ok());
    let error = s
        .fit(&x, None, Some(&[6.0, 5.0, 4.0, 3.0, 2.0, 1.0]))
        .unwrap_err();
    assert!(
        error.message.contains("another axis (1 to 6 in 5 steps)"),
        "{error}"
    );
    // No point has a weight: the row is named.
    let o = json!({ "background": [1, 2, 1, 2, 1, 3], "baseline": "whittaker", "asymmetry": 1 });
    let below = Mat::new(
        2,
        6,
        vec![
            0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 0.0, -1.0, 0.0, -1.0, 0.0, -1.0,
        ],
    )
    .unwrap();
    if let Err(error) = step("BackgroundFit", &o)
        .fit(&x, None, None)
        .unwrap()
        .transform(&below)
    {
        assert_eq!(
            (error.id, error.row.is_some()),
            ("patworks:preprocessing:SingularSystem", true)
        );
        assert!(
            error.message.contains("raise asymmetry or lower lambda")
                && error.message.contains("(0-based)")
        );
    }
    // One round is never enough here.
    let o = json!({ "background": [1, 2, 1, 2, 1, 3], "maxIterations": 1 });
    let fitted = step("BackgroundFit", &o).fit(&x, None, None).unwrap();
    let (_, warnings) = fitted.transform_with_warnings(&x).unwrap();
    assert!(
        warnings[0].contains("in 2 of 2 spectra; the first is row 0 (0-based)"),
        "{warnings:?}"
    );
}

/// A very stiff Whittaker curve is a straight line, which the polynomial of
/// order 1 gives with all its digits: what is lost is of the size that the
/// warning says.
#[test]
fn background_fit_tells_what_a_stiff_curve_loses() {
    let p = 100;
    let glass = wave(p, |x| (-((x + 0.2) / 0.3).powi(2)).exp());
    let x = Mat::new(
        1,
        p,
        (0..p)
            .map(|j| {
                let t = -1.0 + 2.0 * j as f64 / (p - 1) as f64;
                let noise = 0.01 * ((j * j) as f64 * 0.7).sin();
                (-((t - 0.3) / 0.03).powi(2)).exp() + glass[j] + 0.2 + 0.1 * t + noise
            })
            .collect(),
    )
    .unwrap();
    let run = |o: Value| {
        let fitted = step("BackgroundFit", &o).fit(&x, None, None).unwrap();
        (fitted.transform(&x).unwrap(), fitted.warnings)
    };
    let (line, _) = run(json!({ "background": glass, "order": 1 }));
    for (lambda, said, least) in [(1e14, "1e-2", 1e-4), (1e13, "1e-3", 1e-5), (1e10, "", 0.0)] {
        let (z, warnings) =
            run(json!({ "background": glass, "baseline": "whittaker", "lambda": lambda }));
        let off = z
            .data
            .iter()
            .zip(&line.data)
            .fold(0.0f64, |m, (a, b)| m.max((a - b).abs()));
        if said.is_empty() {
            assert!(warnings.is_empty(), "{warnings:?}");
            continue;
        }
        assert_eq!(warnings.len(), 1, "{warnings:?}");
        assert!(
            warnings[0].contains(&format!("off by about {said} of their height")),
            "{warnings:?}"
        );
        assert!(off > least && off < 1000.0 * least, "{lambda}: {off}");
    }
}

/// In a chain the background must fit the columns that arrive.
#[test]
fn background_fit_in_a_chain() {
    let p = 40;
    let glass = wave(p, |x| (-((x + 0.2) / 0.4).powi(2)).exp());
    let x = Mat::new(
        3,
        p,
        (0..3 * p)
            .map(|k| (k as f64 * 0.7).sin() + (k / p) as f64 * glass[k % p])
            .collect(),
    )
    .unwrap();
    let chain = |steps: Value| Chain::from_json(&Json::parse(&steps.to_string()).unwrap()).unwrap();
    let y = [1.0, 2.0, 4.0];
    let own = json!({ "step": "BackgroundFit", "background": glass });
    let (_, z) = chain(json!([own, { "step": "SNV" }]))
        .fit_transform(&x, &y, None)
        .unwrap();
    assert_eq!(z.cols, p);
    let cut = json!({ "step": "RangeSelector", "Start": 0, "End": 30, "PositionUnits": "index" });
    let error = chain(json!([cut, own]))
        .fit_transform(&x, &y, None)
        .unwrap_err();
    assert_eq!(error.id, "patworks:preprocessing:BackgroundSize");
    assert!(error.message.ends_with("The step before it changed the number of variables: give the background on those that are left."), "{error}");
    let error = chain(json!([{ "step": "PCA", "NumComponents": 2 }, { "step": "BackgroundFit", "background": [1, 2] }]))
        .fit_transform(&x, &y, None)
        .unwrap_err();
    assert!(error.message.contains("gives computed features"), "{error}");
}

/// PATworks' stableBeads (71 points, against the dense system), and its
/// scene: how near the baseline and the peaks come to what was put in.
#[test]
fn beads_matches_patworks() {
    let fixture = &load("raman_patworks.json")["beads"];
    let dense = &fixture["dense"];
    let x = mat(&json!([dense["X"]]));
    let fitted = step("BEADS", &dense["options"])
        .fit(&x, None, None)
        .unwrap();
    let d = details(&fitted, &x);
    let tolerance = dense["absTol"].as_f64().unwrap();
    close(
        "dense",
        &flat(&d["Signal"]),
        &flat(&dense["signal"]),
        0.0,
        tolerance,
    );

    let scene = &fixture["scene"];
    let x = mat(&json!([load("raman_reference.json")["beads"]["long"]["X"]]));
    for solver in ["original", "pcg"] {
        let o = json!({ "solver": solver, "lambdas": scene["lambdas"] });
        let d = details(&step("BEADS", &o).fit(&x, None, None).unwrap(), &x);
        let miss = |part: &Value, truth: &dyn Fn(f64) -> f64| {
            let part = flat(part);
            let sum: f64 = (0..800)
                .map(|j| (part[j] - truth(j as f64 + 1.0)).powi(2))
                .sum();
            (sum / 800.0).sqrt()
        };
        let peaks = |t: f64| {
            (-((t - 250.0) / 5.0).powi(2)).exp() + 0.7 * (-((t - 520.0) / 8.0).powi(2)).exp()
        };
        let base = |t: f64| 0.6 + 0.5 * (std::f64::consts::PI * t / 800.0).sin();
        assert!(miss(&d["Baseline"], &base) < scene["maxBaselineError"].as_f64().unwrap());
        assert!(miss(&d["Signal"], &peaks) < scene["maxSignalError"].as_f64().unwrap());
    }
}

/// Both solvers against a dense solve refined in more digits. `original` to
/// 1e-6 at the default cutoff, as the condition of its filter allows, and to
/// 1e-9 at 0.045; `pcg` to 1e-9 everywhere.
#[test]
fn beads_matches_numpy() {
    let reference = &load("raman_reference.json")["beads"];
    let long = &reference["long"];
    let short = |c: &Value| {
        (
            c["name"].as_str().unwrap().to_string(),
            mat(&json!([reference["X"]])),
            c.clone(),
        )
    };
    let mut cases: Vec<(String, Mat, Value)> = reference["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(short)
        .collect();
    cases.push(("long".into(), mat(&json!([long["X"]])), long.clone()));
    for (name, x, case) in cases {
        for solver in ["original", "pcg"] {
            let mut options = case["options"].clone();
            options["solver"] = json!(solver);
            let fitted = step("BEADS", &options).fit(&x, None, None).unwrap();
            let what = format!("{name}, {solver}");
            if solver == "original" && options["filterOrder"] == json!(2) {
                let error = fitted.transform(&x).unwrap_err();
                assert_eq!(error.id, "patworks:preprocessing:BEADSConvergence");
                assert!(error.message.contains("Use solver: \"pcg\"."), "{error}");
                continue;
            }
            let tolerance = if solver == "pcg" || options["cutoff"] == json!(0.045) {
                1e-9
            } else {
                1e-6
            };
            let d = details(&fitted, &x);
            for part in ["Signal", "Baseline"] {
                let expected = &case["expected"][part.to_lowercase()];
                close(&what, &flat(&d[part]), &flat(expected), 0.0, tolerance);
            }
            let (z, warnings) = fitted.transform_with_warnings(&x).unwrap();
            assert!(warnings.is_empty(), "{what}: {warnings:?}");
            let kept: Vec<f64> = x
                .data
                .iter()
                .zip(flat(&d["Baseline"]))
                .map(|(x, b)| x - b)
                .collect();
            close(&what, &z.data, &kept, 0.0, 1e-14); // (serde_json reads the last digit loosely)
            options["output"] = json!("denoised");
            let peaks = step("BEADS", &options)
                .fit(&x, None, None)
                .unwrap()
                .transform(&x)
                .unwrap();
            close(&what, &peaks.data, &flat(&d["Signal"]), 0.0, 1e-14);
        }
    }
}

/// Counts of 11,000 with weights to match: PATworks' check of `pcg` (a
/// residual of 1e-9) cannot be met with 16 digits. The answer is right to 1e-7
/// of the height against the dense reference, that of `original` to 1e-3.
#[test]
fn beads_on_counts_matches_numpy() {
    let case = &load("raman_reference.json")["beads"]["counts"];
    let x = mat(&case["X"]);
    for (solver, tolerance) in [("pcg", 1e-7), ("original", 1e-3)] {
        let mut options = case["options"].clone();
        options["solver"] = json!(solver);
        let d = details(&step("BEADS", &options).fit(&x, None, None).unwrap(), &x);
        for part in ["Signal", "Baseline"] {
            let expected = &case["expected"][part.to_lowercase()];
            close(
                solver,
                &flat(&d[part]),
                &flat(expected),
                0.0,
                tolerance * 1e4,
            );
        }
    }
}

/// In these settings `original` gives an answer that is right to 0.001 of the
/// height beside `pcg`, which NumPy confirms on counts (above), or none. (Not in
/// all settings: see tools/check_raman.mjs.) They are those where the equations
/// were met to between 8e-6 and 2e-3 and the corrected spectra were off by 1 to
/// 9 % of the height, and others around them.
#[test]
fn beads_original_refuses_where_it_was_wrong() {
    // Noise from sines without a common period.
    let noise = |i: usize| ((i * i) as f64 * 0.7).sin() + (i as f64 * 1.9).sin();
    let mut refused = 0;
    for (height, p, cutoff, order, must) in [
        (3e5, 3000, 0.003, 1, true),
        (1e3, 1000, 0.02, 2, true),
        (1e4, 1000, 0.003, 1, true),
        (1e4, 1000, 0.02, 2, true),
        (1e2, 400, 0.001, 1, false),
        (1e4, 1000, 0.006, 1, false),
        (1e2, 1000, 0.006, 1, false),
        (1.0, 1000, 0.006, 1, false),
        (1.0, 400, 0.003, 1, false),
    ] {
        let peak = |i: usize, at: f64, w: f64| (-((i as f64 - at * p as f64) / w).powi(2)).exp();
        let row: Vec<f64> = (0..p)
            .map(|i| {
                let drift = 0.6 + 0.5 * (std::f64::consts::PI * i as f64 / p as f64).sin();
                let v = height * (peak(i, 0.3, 5.0) + 0.7 * peak(i, 0.65, 8.0) + drift)
                    + height * 0.007 * noise(i);
                if height >= 1000.0 {
                    v.round()
                } else {
                    v
                }
            })
            .collect();
        let x = Mat::new(1, p, row).unwrap();
        let run = |solver: &str| {
            let o = json!({ "solver": solver, "cutoff": cutoff, "filterOrder": order });
            step("BEADS", &o)
                .fit(&x, None, None)
                .unwrap()
                .transform_with_warnings(&x)
        };
        let what = format!("height {height}, {p} variables, cutoff {cutoff}, order {order}");
        let right = run("pcg").unwrap().0;
        match run("original") {
            Ok((z, _)) => {
                close(&what, &z.data, &right.data, 0.0, 1e-3 * height);
                assert!(!must, "{what}");
            }
            Err(error) => {
                assert_eq!(error.id, "patworks:preprocessing:BEADSConvergence");
                assert!(error.message.contains("large counts"), "{error}");
                refused += 1;
            }
        }
        // The rule holds for the height of the spectrum, whatever its unit.
        assert!(must || height > 1.0 || run("original").is_ok(), "{what}");
    }
    assert!((4..=6).contains(&refused), "{refused}");
}

/// 1,000,000 counts at the default cutoff: the height is named as a cause.
#[test]
fn beads_original_does_not_blame_the_cutoff_alone() {
    let p = 1000;
    let x = Mat::new(
        1,
        p,
        (0..p)
            .map(|i| {
                let i = i as f64;
                (1e6 * ((-((i - 300.0) / 5.0).powi(2)).exp()
                    + 0.6
                    + 0.5 * (i / 318.0).sin()
                    + 0.01 * (i * i * 0.7).sin()))
                .round()
            })
            .collect(),
    )
    .unwrap();
    let error = step("BEADS", &json!({ "lambdas": [40000, 400000, 320000] }))
        .fit(&x, None, None)
        .unwrap()
        .transform(&x)
        .unwrap_err();
    assert!(
        error.message.contains("% of the highest value")
            && error.message.contains("runs out of digits on large counts, at a low cutoff and with filter order 2. Use solver: \"pcg\". On large counts it also helps to divide the spectra by their height, with lambdas of about [0.04, 0.4, 0.32]: they are in the units of the spectra."),
        "{error}"
    );
}

/// The answer is checked after the last round: a warning, then an error.
#[test]
fn beads_original_says_when_it_fails() {
    let x = mat(&json!([load("raman_reference.json")["beads"]["long"]["X"]]));
    let run = |o: Value| {
        step("BEADS", &o)
            .fit(&x, None, None)
            .unwrap()
            .transform_with_warnings(&x)
    };
    let small = json!([0.04, 0.4, 0.32]);
    let (_, warnings) = run(json!({ "cutoff": 0.001, "lambdas": small })).unwrap();
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(
        warnings[0].starts_with("The original solver of BEADS is off by about ")
            && warnings[0].contains(
                " of the highest value in the last round, in 1 of 1 spectra, and the rounds before it can add several times that; the first is row 0 (0-based). Use solver: \"pcg\"."
            ),
        "{warnings:?}"
    );
    let error = run(json!({ "cutoff": 0.006, "filterOrder": 2, "lambdas": small })).unwrap_err();
    assert_eq!(
        (error.id, error.row),
        ("patworks:preprocessing:BEADSConvergence", Some(0))
    );
    for (cutoff, order) in [(0.001, 1), (0.002, 2), (0.006, 2)] {
        let o =
            json!({ "solver": "pcg", "cutoff": cutoff, "filterOrder": order, "lambdas": small });
        assert!(run(o).unwrap().1.is_empty());
    }
}

/// The weights are in the units of the spectra.
#[test]
fn beads_warns_of_weights_too_small() {
    let p = 60;
    let high = |h: f64| {
        Mat::new(
            3,
            p,
            (0..3 * p)
                .map(|k| {
                    if k % p == 30 {
                        h * (1 + k / p) as f64
                    } else {
                        0.0
                    }
                })
                .collect(),
        )
        .unwrap()
    };
    let said = |h: f64, o: Value| {
        step("BEADS", &o)
            .fit(&high(h), None, None)
            .unwrap()
            .warnings
    };
    assert!(said(1.0, json!({})).is_empty());
    let warnings = said(5000.0, json!({}));
    assert_eq!(warnings.len(), 1);
    assert_eq!(warnings[0], "The spectra are about 10,000 high and the first weight is 0.4. BEADS will keep part of the background in the corrected spectra. Try lambdas: [400, 4000, 3200] with solver: \"pcg\", or normalise the spectra before this step, with lambdas of about 0.04, 0.4 and 0.32 times their new height.");
    assert!(said(5000.0, json!({ "lambdas": [400, 4000, 3200] })).is_empty());
}

#[test]
fn beads_says_what_is_wrong() {
    let x = Mat::new(1, 6, vec![1.0, 2.0, 4.0, 3.0, 2.0, 1.0]).unwrap();
    let id = |o: Value| refusal("BEADS", o, &x);
    let area = |name: &str| format!("patworks:preprocessing:{name}");
    assert_eq!(id(json!({ "filterOrder": 2 })), area("TooFewFeatures"));
    for padding in [json!(-1), json!(1.5), json!([1, 2])] {
        assert_eq!(id(json!({ "padding": padding })), area("InvalidPadding"));
    }
    for (key, value) in [
        ("cutoff", json!(0)),
        ("cutoff", json!(0.5)),
        ("filterOrder", json!(3)),
        ("asymmetry", json!(0)),
        ("lambdas", json!([1, 2])),
        ("lambdas", json!([1, 2, -1])),
        ("solver", json!("lu")),
        ("output", json!("signal")),
        ("tolerance", json!(1)),
    ] {
        let mut o = json!({});
        o[key] = value;
        assert_eq!(id(o), area("InvalidOption"), "{key}");
    }
    // Five variables, all of them mirrored; and nothing at all.
    let five = Mat::new(2, 5, vec![1.0, 2.0, 1.0, 3.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0]).unwrap();
    for solver in ["original", "pcg"] {
        let fitted = step("BEADS", &json!({ "solver": solver }))
            .fit(&five, None, None)
            .unwrap();
        assert!(fitted
            .properties()
            .to_json()
            .contains("\"FittedPadding\":4"));
        let z = fitted.transform(&five).unwrap();
        assert!(
            z.data.iter().all(|v| v.is_finite()) && z.row(1).iter().all(|v| v.abs() < 1e-6),
            "{z:?}"
        );
    }
}

// ---------------------------------------------------------------------- VSN

fn vsn(x: &Mat, options: &Value) -> (FittedSmoother, Value) {
    let fitted = step("VSN", options).fit(x, None, None).unwrap();
    let learned = serde_json::from_str(&fitted.properties().to_json()).unwrap();
    (fitted, learned)
}

/// PATworks' formula for a corrected spectrum, written out for the constant
/// and the slope: `Z = X - X W L pinv(L' W L) L'`, then the spread of `Z W`.
fn corrected(x: &[f64], w: &[f64], order: usize) -> Vec<f64> {
    let p = x.len();
    let t: Vec<f64> = (0..p)
        .map(|j| -1.0 + 2.0 * j as f64 / (p - 1) as f64)
        .collect();
    let mut z = x.to_vec();
    // Weighted Gram-Schmidt over 1, t, t^2, ...
    let inner = |a: &[f64], b: &[f64]| -> f64 { (0..p).map(|j| w[j] * a[j] * b[j]).sum() };
    let mut terms: Vec<Vec<f64>> = Vec::new();
    for k in 0..order - 1 {
        let mut term: Vec<f64> = t.iter().map(|t| t.powi(k as i32)).collect();
        for _ in 0..2 {
            for q in &terms {
                let c = inner(&term, q) / inner(q, q);
                term.iter_mut().zip(q).for_each(|(a, b)| *a -= c * b);
            }
        }
        let c = inner(&z, &term) / inner(&term, &term);
        z.iter_mut().zip(&term).for_each(|(a, b)| *a -= c * b);
        terms.push(term);
    }
    let zw: Vec<f64> = z.iter().zip(w).map(|(a, b)| a * b).collect();
    let mean = zw.iter().sum::<f64>() / p as f64;
    let sd = (zw.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / (p - 1) as f64).sqrt();
    z.iter().map(|v| v / sd).collect()
}

/// PATworks' constructed cases: what a seed draws does not matter there, so
/// its assertions hold for ours, for any seed.
#[test]
fn vsn_matches_patworks() {
    let fixture = &load("raman_patworks.json")["vsn"];
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, future) = (mat(&case["X"]), mat(&case["future"]));
        for seed in [0, 2, 4, 9, 2300, 4294967295u32] {
            let mut options = case["options"].clone();
            options["seed"] = json!(seed);
            let (fitted, learned) = vsn(&x, &options);
            let weights = flat(&learned["Weights"]);
            let z = fitted.transform(&future).unwrap();
            if let Some(tolerance) = case["weightsAbsTol"].as_f64() {
                close(name, &weights, &flat(&case["weights"]), 0.0, tolerance);
                let order = options["numParameters"].as_u64().unwrap() as usize;
                let tolerance = case["transformTol"].as_f64().unwrap();
                for i in 0..future.rows {
                    let expected = corrected(future.row(i), &weights, order);
                    close(name, z.row(i), &expected, tolerance, tolerance);
                }
            } else {
                for (key, weight) in [("unitWeights", 1.0), ("zeroWeights", 0.0)] {
                    for j in flat(&case[key]) {
                        assert_eq!(weights[j as usize], weight, "{name}, seed {seed}");
                    }
                }
                let tolerance = case["equalRowsTol"].as_f64().unwrap();
                close(name, z.row(0), z.row(1), 0.0, tolerance);
            }
        }
    }
    let grid = &fixture["grid"];
    let (_, learned) = vsn(&mat(&grid["X"]), &grid["options"]);
    let tried = learned["Candidates"].as_array().unwrap();
    assert_eq!(tried.len(), 35);
    let best = tried
        .iter()
        .filter_map(|c| c["Score"].as_f64())
        .fold(0.0, f64::max);
    let kept = tried
        .iter()
        .find(|c| c["Score"].as_f64() == Some(best))
        .unwrap();
    assert_eq!(kept["NumParameters"], learned["NumParametersFitted"]);
    assert_eq!(kept["Tolerance"], learned["ToleranceFitted"]);
    let errors = &fixture["errors"];
    for case in errors["cases"].as_array().unwrap() {
        let mut o = errors["options"].clone();
        for (k, v) in case["options"].as_object().unwrap() {
            o[k] = v.clone();
        }
        assert_eq!(
            refusal("VSN", o, &mat(&case["X"])),
            format!("patworks:preprocessing:{}", case["id"].as_str().unwrap()),
            "{}",
            case["name"]
        );
    }
}

/// Noisy spectra against NumPy, which has the same generator: the couples and
/// the shares (counts over counts) exactly, scores and spectra to rounding.
#[test]
fn vsn_matches_numpy() {
    let reference = &load("raman_reference.json")["vsn"];
    let x = mat(&reference["X"]);
    for case in reference["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let expected = &case["expected"];
        let (fitted, learned) = vsn(&x, &case["options"]);
        assert_eq!(
            flat(&learned["PairIndices"]),
            flat(&expected["pairs"]),
            "{name}"
        );
        assert_eq!(
            learned["NumParametersFitted"].as_f64(),
            expected["numParameters"].as_f64(),
            "{name}"
        );
        let one = |v: &Value| vec![v.as_f64().unwrap()];
        close(
            name,
            &one(&learned["ToleranceFitted"]),
            &one(&expected["tolerance"]),
            1e-14,
            0.0,
        );
        close(
            name,
            &flat(&learned["InlierProbability"]),
            &flat(&expected["probability"]),
            1e-15,
            0.0,
        );
        let tried = learned["Candidates"].as_array().unwrap();
        let theirs = expected["candidates"].as_array().unwrap();
        assert_eq!(tried.len(), theirs.len(), "{name}");
        for (a, e) in tried.iter().zip(theirs) {
            assert_eq!(a["NumParameters"].as_f64(), e["order"].as_f64(), "{name}");
            assert_eq!(a["ValidCouples"].as_f64(), e["couples"].as_f64(), "{name}");
            close(
                name,
                &one(&a["Tolerance"]),
                &one(&e["tolerance"]),
                1e-14,
                0.0,
            );
            assert_eq!(a["Score"].is_null(), e["score"].is_null(), "{name}");
            if !e["score"].is_null() {
                close(name, &one(&a["Score"]), &one(&e["score"]), 1e-12, 1e-15);
            }
        }
        let first = x.select_rows(&[0, 1, 2, 3]);
        close(
            name,
            &fitted.transform(&first).unwrap().data,
            &flat(&expected["corrected"]),
            1e-10,
            1e-11,
        );
        let d = details(&fitted, &first);
        let divisor: Vec<f64> = flat(&d["Amplitude"])
            .iter()
            .zip(flat(&d["ScaledSpread"]))
            .map(|(a, s)| a * s)
            .collect();
        close(name, &flat(&d["Divisor"]), &divisor, 1e-15, 0.0);
    }
}

/// An order gives the same alone and among others, and the seed decides.
#[test]
fn vsn_draws_the_same_for_every_order() {
    let x = mat(&load("raman_reference.json")["vsn"]["X"]);
    let run = |order: Value, seed: u32| {
        vsn(
            &x,
            &json!({ "numParameters": order, "residualTolerance": 0.02, "numCouples": 9, "numIterations": 20, "seed": seed }),
        )
        .1
    };
    let all = run(json!("auto"), 7);
    for k in 1..=5 {
        let alone = run(json!(k), 7);
        assert_eq!(alone["Candidates"][0], all["Candidates"][k - 1]);
        assert_eq!(alone["PairIndices"], all["PairIndices"]);
    }
    assert_ne!(run(json!(2), 7)["Weights"], run(json!(2), 8)["Weights"]);
    assert_eq!(run(json!(2), 0), run(json!(2), 5489), "MATLAB's seed 0");
}

#[test]
fn vsn_says_what_is_wrong() {
    let rows = |v: Vec<Vec<f64>>| Mat::new(v.len(), v[0].len(), v.concat()).unwrap();
    let wave = |a: f64, b: f64| -> Vec<f64> {
        (0..40)
            .map(|j| a * (2.0 + (j as f64 / 5.0).sin()) + b)
            .collect()
    };
    let x = rows(
        (1..7)
            .map(|i| wave(1.0 + 0.1 * i as f64, 0.3 * i as f64))
            .collect(),
    );
    let id = |o: Value| refusal("VSN", o, &x);
    let area = |name: &str| format!("patworks:preprocessing:{name}");
    for (key, value) in [
        ("numParameters", json!("prompt")),
        ("numParameters", json!(1.5)),
        ("numParameters", json!([2, 0])),
        ("residualTolerance", json!(0)),
        ("residualTolerance", json!([0.1, -1])),
        ("numCouples", json!(2.5)),
        ("numCouples", json!([5, 6])),
        ("numCouples", json!(1_000_001)),
        ("numIterations", json!(true)),
    ] {
        assert_eq!(
            id(json!({ key: value })),
            area("VSNInvalidSetting"),
            "{key}"
        );
    }
    for (key, value) in [
        ("seed", json!(-1)),
        ("seed", json!(1.5)),
        ("seed", json!(4294967296u64)),
        ("zeroScale", json!("nan")),
        ("nJobs", json!(1)),
    ] {
        assert_eq!(id(json!({ key: value })), area("InvalidOption"), "{key}");
    }
    // An empty list and nothing are "auto", as in PATworks.
    let auto = json!({ "numParameters": [], "numCouples": [], "residualTolerance": null });
    let written = step("VSN", &auto).to_json().to_json();
    assert_eq!(
        written,
        r#"{"step":"VSN","NumParameters":"auto","ResidualTolerance":"auto","NumCouples":"auto","NumIterations":"auto","Seed":2300,"ZeroScale":"error"}"#
    );
    // Counts of "auto": 200 log10(6) couples and 100 log10(40) trials.
    let (fitted, learned) = vsn(&x, &json!({}));
    assert_eq!(learned["PairIndices"].as_array().unwrap().len(), 156);
    assert_eq!(learned["NumIterationsFitted"], 160.0);
    assert_eq!(learned["ValidCouples"], 156.0);
    // A flat spectrum among others: named, or zeros.
    let some = rows(vec![
        wave(1.0, 0.0),
        vec![3.0; 40],
        wave(2.0, 1.0),
        vec![0.0; 40],
    ]);
    let error = fitted.transform(&some).unwrap_err();
    assert_eq!(
        (error.id, error.row),
        ("patworks:preprocessing:VSNZeroScale", Some(1))
    );
    let zero = vsn(&x, &json!({ "zeroScale": "zero" })).0;
    let z = zero.transform(&some).unwrap();
    assert!([1, 3].iter().all(|i| z.row(*i).iter().all(|v| *v == 0.0)));
    assert!(z
        .row(0)
        .iter()
        .zip(z.row(2))
        .all(|(a, b)| (a - b).abs() < 1e-12));
    let d = details(&zero, &some);
    assert_eq!(d["Flat"], json!([false, true, false, true]));
    // Weights on one variable alone cannot hold a line.
    let mut spikes = vec![vec![0.0; 6]; 4];
    for (i, row) in spikes.iter_mut().enumerate() {
        for (j, v) in row.iter_mut().enumerate() {
            *v = ((i * 7 + j * j * 3) % 11) as f64;
        }
    }
    let tight = json!({ "numParameters": 4, "residualTolerance": 1e-300, "numCouples": 1, "numIterations": 1 });
    let given = refusal("VSN", tight, &rows(spikes));
    assert!(
        ["VSNBaselineSupport", "VSNNoConsensus"]
            .map(|n| area(n))
            .contains(&given.to_string()),
        "{given}"
    );
}

/// PATworks' NormalizationReportTest, vsnRetainsSequentialFactorsAndFlatStatus:
/// the report keeps both factors of the divisor, and says which row is flat.
#[test]
fn vsn_in_a_normalization_report() {
    use patworks_core::preprocess::normalization::{report_after, Reported};
    let base = [2.0, 6.0, 3.0, 5.0, 4.0, 7.0];
    let rows: Vec<f64> = [(1.0, 0.0), (2.0, 2.0), (3.0, -1.0), (4.0, 1.0)]
        .iter()
        .flat_map(|(a, b)| base.map(|v| a * v + b))
        .collect();
    let x = Mat::new(4, 6, rows.clone()).unwrap();
    let scans = Mat::new(5, 6, [rows, vec![1.0; 6]].concat()).unwrap();
    let options = json!({ "numParameters": 2, "numCouples": 6, "numIterations": 32, "residualTolerance": 1e-8, "seed": 4 });
    let Smoother::Vsn(vsn) = step("VSN", &options) else {
        panic!("not VSN")
    };
    let report = |steps: &[_]| {
        report_after(
            steps,
            Reported::Vsn(&vsn),
            &x,
            None,
            &scans,
            None,
            [0.0, f64::INFINITY],
        )
        .unwrap()
        .0
    };
    let r = report(&[]);
    assert_eq!((r.method, r.action[4]), ("VSN", "reject"));
    assert_eq!(r.needs_review(), [false, false, false, false, true]);
    let fitted = vsn.fit(&x).unwrap();
    let used: Vec<usize> = (0..6).filter(|j| fitted.weights[*j] != 0.0).collect();
    assert_eq!(r.band_sets[0].indices, used);
    let (amplitude, spread) = (r.amplitude.unwrap(), r.scaled_spread.unwrap());
    for i in 0..4 {
        assert_eq!(r.divisor[i], amplitude[i] * spread[i]);
        assert_eq!(r.y.row(i), fitted.apply(&x).y.row(i));
    }
}
