//! BackgroundFit as a pipeline step, against PATworks' own numbers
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
