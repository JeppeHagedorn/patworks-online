//! BackgroundFit and BEADS as pipeline steps, against PATworks' own numbers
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
        assert!(error.message.contains("raise asymmetry") && error.message.contains("(0-based)"));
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

/// The equations are checked after the last round: a warning, then an error.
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
        warnings[0]
            .contains("in 1 of 1 spectra; the first is row 0 (0-based). Use solver: \"pcg\"."),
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
    assert_eq!(warnings[0], "The spectra are about 10,000 high and the first weight is 0.4. BEADS will keep part of the background in the corrected spectra. Try lambdas: [400, 4000, 3200] with solver: \"pcg\", or normalise the spectra before this step.");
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
