//! Validation group, part 2: assessSpectralPrecision and
//! propagateSpectralUncertainty against two references:
//!
//! - `precision_patworks.json` (tools/extract_precision_fixtures.py): the
//!   NumPy reference PATworks pins assessSpectralPrecision to
//!   (spectral_precision_reference.json) and the hand cases of
//!   SpectralPrecisionTest, with PATworks' tolerances;
//! - `precision_reference.json` (tools/make_precision_reference.py): an
//!   independent NumPy/SciPy implementation (explicit pair enumeration,
//!   scipy.optimize.nnls, the documented bootstrap and propagation streams).
//!
//! The JavaScript API on top (study columns, models with predict, the
//! report) is checked by tools/check_validation.mjs.

mod common;

use common::load;
use patworks_core::json::Value as PwValue;
use patworks_core::spectral_precision::{assess, Labels, Model, Options, Study, FACTORS};
use patworks_core::uncertainty_propagation::{summarize, Propagation, PropagationOptions};
use patworks_core::Mat;
use serde_json::Value;

fn num(value: &Value) -> f64 {
    match value {
        Value::String(s) if s == "Infinity" => f64::INFINITY,
        Value::String(s) if s == "-Infinity" => f64::NEG_INFINITY,
        other => other.as_f64().unwrap_or(f64::NAN),
    }
}

fn flat(value: &Value) -> Vec<f64> {
    match value {
        Value::Array(items) => items.iter().flat_map(flat).collect(),
        other => vec![num(other)],
    }
}

fn mat(value: &Value) -> Mat {
    let rows = value.as_array().unwrap();
    let cols = rows[0].as_array().map_or(1, |r| r.len());
    Mat::new(rows.len(), cols, flat(value)).unwrap()
}

fn strings(value: &Value) -> Vec<Option<String>> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().map(|s| s.to_string()))
        .collect()
}

/// A study from fixture columns (names as in PATworks' study table).
fn study(columns: &Value, n: usize) -> Study {
    let get = |name: &str| columns.get(name);
    let mut factors = Vec::new();
    for f in FACTORS {
        if let Some(ids) = get(f) {
            factors.push((f.to_string(), strings(ids)));
        }
    }
    Study {
        material: strings(get("Material").unwrap()),
        scan_id: get("ScanID").map_or_else(
            || (1..=n).map(|i| i.to_string()).collect(),
            |v| strings(v).into_iter().map(Option::unwrap).collect(),
        ),
        condition: get("Condition").map_or_else(
            || vec!["all".to_string(); n],
            |v| strings(v).into_iter().map(Option::unwrap).collect(),
        ),
        factors,
        order: get("AcquisitionOrder").map_or_else(|| (1..=n).map(|i| i as f64).collect(), flat),
        exclusion: get("ExclusionReason").map_or_else(
            || vec![String::new(); n],
            |v| {
                strings(v)
                    .into_iter()
                    .map(|s| s.unwrap_or_default())
                    .collect()
            },
        ),
        alignment: "row order".into(),
        order_basis: if get("AcquisitionOrder").is_some() {
            "AcquisitionOrder".into()
        } else {
            "row order".into()
        },
    }
}

fn options(
    scans: &[usize],
    preps: &[usize],
    target: f64,
    cost: [f64; 2],
    sims: usize,
    seed: u32,
) -> Options {
    Options::new(
        scans,
        preps,
        "repeatability",
        target,
        cost,
        sims,
        seed,
        0.95,
    )
    .unwrap()
}

/// The result as serde_json (NaN as null, infinities as "Infinity" / "-Infinity").
fn run(x: &Mat, s: &Study, model: Model, o: &Options) -> Value {
    convert(&assess(x, s, model, &Labels::default(), o).unwrap())
}

fn convert(v: &PwValue) -> Value {
    match v {
        PwValue::Null => Value::Null,
        PwValue::Bool(b) => Value::Bool(*b),
        PwValue::Number(x) if x.is_finite() && x.fract() == 0.0 && x.abs() < 1e15 => {
            serde_json::json!(*x as i64)
        }
        PwValue::Number(x) if x.is_finite() => serde_json::json!(*x),
        PwValue::Number(x) if x.is_nan() => Value::Null,
        PwValue::Number(x) => Value::String(if *x > 0.0 { "Infinity" } else { "-Infinity" }.into()),
        PwValue::String(s) => Value::String(s.clone()),
        PwValue::Array(a) => Value::Array(a.iter().map(convert).collect()),
        PwValue::Object(m) => {
            Value::Object(m.iter().map(|(k, v)| (k.clone(), convert(v))).collect())
        }
    }
}

fn close(a: f64, b: f64, abs: f64, rel: f64, what: &str) {
    assert!(
        (a.is_nan() && b.is_nan()) || (a - b).abs() <= abs + rel * b.abs(),
        "{what}: {a} vs {b}"
    );
}

fn rows<'a>(table: &'a Value, pred: impl Fn(&Value) -> bool) -> Vec<&'a Value> {
    table
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| pred(r))
        .collect()
}

fn cases() -> Value {
    load("precision_patworks.json")["precision"]["cases"].clone()
}

fn nested() -> (Mat, Study) {
    let f = load("precision_patworks.json");
    let x = mat(&f["precision"]["nestedStudy"]["X"]);
    let s = study(&f["precision"]["nestedStudy"]["study"], 16);
    (x, s)
}

#[test]
fn matches_patworks_numpy_reference() {
    let c = cases();
    for case in c["reference"]["cases"].as_array().unwrap() {
        let name = case["Name"].as_str().unwrap();
        let x = mat(&case["X"]);
        let n = x.rows;
        let p = x.cols;
        let mut cols = serde_json::Map::new();
        cols.insert("Material".into(), case["Material"].clone());
        cols.insert("AcquisitionOrder".into(), case["Order"].clone());
        for (k, v) in case["IDs"].as_object().unwrap() {
            cols.insert(k.clone(), v.clone());
        }
        let s = study(&Value::Object(cols), n);
        let mut scans: Vec<usize> = case["Scans"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as usize)
            .collect();
        scans.dedup();
        let preps: Vec<usize> = case["Preparations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as usize)
            .collect();
        let o = options(&scans, &preps, f64::NAN, [f64::NAN; 2], 0, 150);
        let coef = if case["Coefficients"].is_null() {
            None
        } else {
            Some(Mat::new(p, 1, flat(&case["Coefficients"])).unwrap())
        };
        let r = run(
            &x,
            &s,
            coef.as_ref().map_or(Model::None, Model::Coefficients),
            &o,
        );
        let comps = r["components"].as_array().unwrap();
        let sources: Vec<&str> = comps
            .iter()
            .map(|c| c["source"].as_str().unwrap())
            .collect();
        let expected: Vec<&str> = case["Sources"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(sources, expected, "{name}");
        assert_eq!(
            r["design"]["counts"][0]["pairs"].as_f64().unwrap(),
            num(&case["Pairs"]),
            "{name}"
        );
        assert_eq!(
            r["design"]["counts"][0]["patterns"].as_f64().unwrap(),
            num(&case["Patterns"]),
            "{name}"
        );
        for (j, comp) in comps.iter().enumerate() {
            for ch in 0..p {
                close(
                    num(&comp["signedVariance"][ch]),
                    num(&case["Signed"][ch][j]),
                    1e-10,
                    1e-9,
                    name,
                );
                close(
                    num(&comp["variance"][ch]),
                    num(&case["Constrained"][ch][j]),
                    1e-10,
                    1e-9,
                    name,
                );
            }
            if coef.is_some() {
                let rc = &r["response"]["components"][j];
                close(
                    num(&rc["signedVariance"]),
                    num(&case["Signed"][p][j]),
                    1e-10,
                    1e-9,
                    name,
                );
                close(
                    num(&rc["variance"]),
                    num(&case["Constrained"][p][j]),
                    1e-10,
                    1e-9,
                    name,
                );
            }
        }
        for t in 0..case["Scans"].as_array().unwrap().len() {
            let scope = case["Scope"][t].as_str().unwrap();
            let found = rows(&r["precision"], |row| {
                row["scope"] == scope
                    && row["preparations"] == case["Preparations"][t]
                    && row["scans"] == case["Scans"][t]
            });
            assert_eq!(found.len(), 1, "{name}");
            for ch in 0..p {
                close(
                    num(&found[0]["variance"][ch]),
                    num(&case["ScopeVariance"][ch][t]),
                    1e-10,
                    1e-9,
                    name,
                );
            }
        }
        for a in case["Averaging"].as_array().unwrap() {
            let row = rows(&r["averagingCheck"], |row| row["scans"] == a["Scans"])[0];
            assert_eq!(row["df"], a["DF"], "{name}");
            assert_eq!(row["blocks"], a["Blocks"], "{name}");
            let observed = num(&row["observedMeanVariance"]);
            if a["DF"].as_u64().unwrap() > 0 {
                let want = flat(&a["Observed"])[..p].iter().sum::<f64>() / p as f64;
                close(observed, want, 1e-12, 1e-10, name);
            } else {
                assert!(observed.is_nan(), "{name}");
            }
        }
        if name == "negative" {
            let prep = &comps[1];
            assert!(prep["boundary"]
                .as_array()
                .unwrap()
                .iter()
                .all(|b| b.as_bool().unwrap()));
            assert_eq!(flat(&prep["variance"]), vec![0.0, 0.0]);
        }
    }
}

#[test]
fn nested_study_closed_form_and_planning() {
    let c = cases();
    let (x, s) = nested();
    let r = run(
        &x,
        &s,
        Model::None,
        &options(&[4], &[1], f64::NAN, [f64::NAN; 2], 0, 150),
    );
    let v = flat(&c["nested"]["variance"]);
    for (j, comp) in r["components"].as_array().unwrap().iter().enumerate() {
        close(num(&comp["variance"][0]), v[j], 1e-9, 0.0, "nested");
        close(num(&comp["variance"][1]), 4.0 * v[j], 1e-8, 0.0, "nested");
        close(num(&comp["signedVariance"][0]), v[j], 1e-9, 0.0, "signed");
    }
    let four = rows(&r["precision"], |row| row["scans"] == 4);
    let want = flat(&c["nested"]["fourSD"]);
    for (k, row) in four.iter().enumerate() {
        assert_eq!(row["scope"], c["nested"]["fourScopes"][k]);
        close(num(&row["sd"][0]), want[k], 1e-8, 0.0, "fourSD");
        close(num(&row["sd"][1]), 2.0 * want[k], 1e-8, 0.0, "fourSD 2");
    }
    assert_eq!(four[1]["includes"], c["nested"]["includes2"]);
    assert_eq!(r["design"]["counts"][0]["pairs"], 120);
    let notes: Vec<&str> = r["design"]["notes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n.as_str().unwrap())
        .collect();
    assert!(
        notes
            .iter()
            .any(|n| n.contains('4') && n.contains("projection")),
        "{notes:?}"
    );

    // Projection through b = [2; -1]: every prediction -7, no variance.
    let b = Mat::new(2, 1, vec![2.0, -1.0]).unwrap();
    let r = run(
        &x,
        &s,
        Model::Coefficients(&b),
        &options(&[1, 2, 4, 8], &[1], f64::NAN, [f64::NAN; 2], 0, 150),
    );
    for rc in r["response"]["components"].as_array().unwrap() {
        close(num(&rc["variance"]), 0.0, 1e-12, 0.0, "projection");
    }
    for o in r["observations"].as_array().unwrap() {
        assert_eq!(num(&o["prediction"][0]), -7.0);
    }

    // Planning: only the scan term shrinks.
    let p = &c["planning"];
    let b = Mat::new(2, 1, vec![1.0, 0.0]).unwrap();
    let r = run(
        &x,
        &s,
        Model::Coefficients(&b),
        &options(&[1, 2, 4, 8, 16], &[1, 2], 2.5, [10.0, 1.0], 0, 150),
    );
    let one = rows(&r["planning"], |row| row["preparations"] == 1);
    let two = rows(&r["planning"], |row| row["preparations"] == 2);
    for (k, row) in one.iter().enumerate() {
        close(
            num(&row["sd"]).powi(2),
            num(&p["variance1"][k]),
            1e-9,
            0.0,
            "plan sd",
        );
        close(num(&row["floorSD"]), num(&p["floor"]), 1e-9, 0.0, "floor");
        close(num(&row["cost"]), num(&p["cost"][k]), 0.0, 0.0, "cost");
        close(
            num(&two[k]["sd"]).powi(2),
            num(&p["variance2"][k]),
            1e-9,
            0.0,
            "two",
        );
    }
    close(
        num(&one[0]["scanShare"]),
        num(&p["share"]),
        1e-12,
        0.0,
        "share",
    );
    let a = &r["recommendation"][0];
    assert!(num(&a["firstScansMeetingTarget"]).is_nan());
    assert_eq!(num(&a["requiredScans"]), f64::INFINITY);
    assert_eq!(a["suggestedDesign"], p["suggested"]);
    assert_eq!(a["suggestedBasis"], p["basis"]);
    close(
        num(&a["optimalScansPerPreparation"]),
        num(&p["optimal"]),
        1e-9,
        0.0,
        "optimal",
    );
    assert!(a["decision"]
        .as_str()
        .unwrap()
        .contains("Average preparations"));
    let r = run(
        &x,
        &s,
        Model::Coefficients(&b),
        &options(&[1, 2, 4, 8], &[1], 2.8, [f64::NAN; 2], 0, 150),
    );
    let a = &r["recommendation"][0];
    assert_eq!(num(&a["firstScansMeetingTarget"]), 4.0);
    assert_eq!(num(&a["requiredScans"]), 3.0);
    assert!(a["decision"]
        .as_str()
        .unwrap()
        .starts_with("More scans help"));
    let r = run(
        &x,
        &s,
        Model::Coefficients(&b),
        &options(&[1, 2, 4, 8], &[1], 1.0, [f64::NAN; 2], 0, 150),
    );
    assert!(r["recommendation"][0]["decision"]
        .as_str()
        .unwrap()
        .contains("below the floor"));
    assert_eq!(r["recommendation"][0]["suggestedDesign"], "");

    // Spectra only: the RMS over channels.
    let r = run(
        &x,
        &s,
        Model::None,
        &options(&[1, 2, 4, 8], &[1], f64::NAN, [f64::NAN; 2], 0, 150),
    );
    assert_eq!(r["planning"][0]["quantity"], "RMS over channels");
    close(
        num(&r["planning"][0]["sd"]),
        num(&c["spectraOnly"]["sd"]),
        1e-9,
        0.0,
        "rms",
    );
    for (j, comp) in r["components"].as_array().unwrap().iter().enumerate() {
        close(
            num(&comp["share"]),
            num(&c["spectraOnly"]["share"][j]),
            1e-12,
            0.0,
            "share",
        );
    }
    assert!(r["response"]["components"].as_array().unwrap().is_empty());
}

#[test]
fn aliasing_contrasts_and_materials() {
    let c = cases();
    let (x, s) = nested();
    let o = options(&[1, 2, 4, 8], &[1], f64::NAN, [f64::NAN; 2], 0, 150);
    // Analyst = Day: neither separable, their sum is.
    let mut aliased = s.clone();
    let day = aliased
        .factors
        .iter()
        .find(|f| f.0 == "Day")
        .unwrap()
        .1
        .clone();
    aliased.factors.insert(2, ("Analyst".into(), day));
    let r = run(&x, &aliased, Model::None, &o);
    for comp in rows(&r["components"], |row| {
        row["source"] == "Day" || row["source"] == "Analyst"
    }) {
        assert_eq!(comp["estimable"], false);
        assert!(flat(&comp["variance"]).iter().all(|v| v.is_nan()));
    }
    let inter = rows(&r["precision"], |row| {
        row["scope"] == "intermediate" && row["scans"] == 1
    })[0];
    assert_eq!(inter["estimable"], true);
    close(
        num(&inter["sd"][0]),
        num(&c["aliased"]["interSD"]),
        1e-8,
        0.0,
        "inter",
    );
    let note = rows(&r["design"]["sources"], |row| row["source"] == "Day")[0]["note"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(note.contains("Analyst"), "{note}");

    // Conditions: moving minus static keeps the sign.
    let k = &c["contrasts"];
    let xs = mat(&k["X"]);
    let st = study(&k["study"], xs.rows);
    let r = run(&xs, &st, Model::None, &o);
    let moving = rows(&r["components"], |row| row["condition"] == "moving");
    for (j, comp) in moving.iter().enumerate() {
        close(
            num(&comp["variance"][0]),
            num(&k["moving"][j]),
            1e-9,
            0.0,
            "moving",
        );
    }
    let contrasts = r["contrasts"].as_array().unwrap();
    assert_eq!(contrasts[0]["baseline"], "static");
    for (j, row) in contrasts.iter().enumerate() {
        assert_eq!(row["materials"], 1);
        assert_eq!(row["unmatchedMaterials"], 1);
        close(
            num(&row["signedDifference"][0]),
            num(&k["signed1"][j]),
            1e-9,
            0.0,
            "contrast",
        );
        close(
            num(&row["signedDifference"][1]),
            num(&k["signed2"][j]),
            1e-9,
            0.0,
            "contrast 2",
        );
    }
    let mut rev = o.clone();
    rev.baseline = Some("moving".into());
    let r = run(&xs, &st, Model::None, &rev);
    for (j, row) in r["contrasts"].as_array().unwrap().iter().enumerate() {
        close(
            num(&row["signedDifference"][0]),
            num(&k["reverse1"][j]),
            1e-9,
            0.0,
            "reverse",
        );
    }
    rev.baseline = Some("dynamic".into());
    let e = assess(&xs, &st, Model::None, &Labels::default(), &rev).unwrap_err();
    assert_eq!(e.id, "patworks:validation:Condition");

    // By material: material 2 = 50 + 3 (material 1 - 50).
    let m = &c["byMaterial"];
    let xm = mat(&m["X"]);
    let sm = study(&m["study"], xm.rows);
    let b = Mat::new(2, 1, vec![1.0, 0.0]).unwrap();
    let mut om = options(&[1, 2, 4, 8], &[1], f64::NAN, [f64::NAN; 2], 40, 150);
    om.by_material = true;
    let r = run(&xm, &sm, Model::Coefficients(&b), &om);
    for (j, comp) in r["components"].as_array().unwrap().iter().enumerate() {
        close(
            num(&comp["variance"][0]),
            num(&m["pooled"][j]),
            1e-8,
            0.0,
            "pooled",
        );
    }
    let by = r["byMaterial"]["components"].as_array().unwrap();
    for j in 0..4 {
        assert_eq!(by[j]["material"], "1");
        close(
            num(&by[j]["variance"][0]),
            num(&m["material1"][j]),
            1e-9,
            0.0,
            "m1",
        );
        close(
            num(&by[4 + j]["variance"][0]),
            num(&m["material2"][j]),
            1e-8,
            0.0,
            "m2",
        );
        close(
            num(&by[4 + j]["variance"][1]),
            num(&m["material2ch2"][j]),
            1e-7,
            0.0,
            "m2 ch2",
        );
    }
    let h = r["byMaterial"]["homogeneity"].as_array().unwrap();
    assert_eq!(h.len(), 8);
    for (i, row) in h.iter().enumerate() {
        close(num(&row["ratio"]), 9.0, 0.0, 1e-9, "ratio");
        assert_eq!(row["largestMaterial"], "2");
        assert_eq!(row["smallestMaterial"], "1");
        if i < 4 {
            close(
                num(&row["medianChannelRatio"]),
                9.0,
                0.0,
                1e-9,
                "median ratio",
            );
            assert_eq!(row["check"], "not tested");
        } else {
            assert!(num(&row["medianChannelRatio"]).is_nan());
            assert!(row["check"] == "consistent" || row["check"] == "different");
        }
    }

    // One scan per preparation: scan and preparation aliased.
    let a = &c["aliasedScan"];
    let xa = mat(&a["X"]);
    let sa = study(&a["study"], xa.rows);
    let r = run(
        &xa,
        &sa,
        Model::Coefficients(&b),
        &options(&[1, 2, 4], &[1], 1.0, [f64::NAN; 2], 0, 150),
    );
    let plan = r["planning"].as_array().unwrap();
    close(num(&plan[0]["sd"]), num(&a["sd"]), 1e-12, 0.0, "aliased sd");
    assert!(plan[1..].iter().all(|row| row["estimable"] == false));
    assert!(plan
        .iter()
        .all(|row| num(&row["floorSD"]).is_nan() && num(&row["scanShare"]).is_nan()));
    let advice = &r["recommendation"][0];
    let decision = advice["decision"].as_str().unwrap();
    assert!(
        decision.contains("rescans") && decision.contains("cannot be separated"),
        "{decision}"
    );
    assert!(num(&advice["requiredScans"]).is_nan());
}

#[test]
fn errors_carry_patworks_ids() {
    let (x, s) = nested();
    assert_eq!(
        Options::new(
            &[1],
            &[1],
            "repeatability",
            f64::NAN,
            [f64::NAN; 2],
            1,
            1,
            0.95
        )
        .unwrap_err()
        .id,
        "patworks:validation:Simulations"
    );
    assert_eq!(
        Options::new(&[1], &[1], "repeatability", -1.0, [f64::NAN; 2], 0, 1, 0.95)
            .unwrap_err()
            .id,
        "patworks:validation:Limit"
    );
    assert_eq!(
        Options::new(
            &[1],
            &[1],
            "repeatability",
            f64::NAN,
            [1.0, f64::NAN],
            0,
            1,
            0.95
        )
        .unwrap_err()
        .id,
        "patworks:validation:Cost"
    );
    let o = options(&[1], &[1], f64::NAN, [f64::NAN; 2], 0, 1);
    let three = Mat::new(3, 1, vec![1.0; 3]).unwrap();
    assert_eq!(
        assess(&x, &s, Model::Coefficients(&three), &Labels::default(), &o)
            .unwrap_err()
            .id,
        "patworks:validation:Model"
    );
    let square = Mat::new(2, 2, vec![1.0; 4]).unwrap();
    let names = Labels {
        response_names: vec!["a".into()],
        ..Labels::default()
    };
    assert_eq!(
        assess(&x, &s, Model::Coefficients(&square), &names, &o)
            .unwrap_err()
            .id,
        "patworks:validation:Model"
    );
    let mut bad = s.clone();
    bad.exclusion = vec!["bad".into(); 16];
    assert_eq!(
        assess(&x, &bad, Model::None, &Labels::default(), &o)
            .unwrap_err()
            .id,
        "patworks:validation:NoScans"
    );
    let mut dup = s.clone();
    dup.scan_id[1] = dup.scan_id[0].clone();
    assert_eq!(
        assess(&x, &dup, Model::None, &Labels::default(), &o)
            .unwrap_err()
            .id,
        "patworks:validation:ScanID"
    );
    let c = cases();
    let mut reused = s.clone();
    reused.factors[0].1 = strings(&c["nestedLabels"]["reusedPreparation"]);
    assert_eq!(
        assess(&x, &reused, Model::None, &Labels::default(), &o)
            .unwrap_err()
            .id,
        "patworks:validation:NestedIdentity"
    );
    let mut compound = s.clone();
    compound.factors[0].1 = strings(&c["nestedLabels"]["compound"]);
    let r = run(&x, &compound, Model::None, &o);
    close(
        num(&r["components"][1]["variance"][0]),
        7.0,
        1e-9,
        0.0,
        "compound",
    );
    // Exclusions are traced.
    let mut xe = x.clone();
    xe.data[2 * 2 + 1] = f64::NAN;
    let mut se = s.clone();
    se.exclusion[4] = "probe fouled".into();
    se.factors[0].1[6] = None;
    let r = run(&xe, &se, Model::None, &o);
    let ex = r["exclusions"].as_array().unwrap();
    let got: Vec<(u64, &str)> = ex
        .iter()
        .map(|e| {
            (
                e["originalRow"].as_u64().unwrap(),
                e["reason"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        got,
        vec![
            (2, "non-finite spectral values"),
            (4, "probe fouled"),
            (6, "missing Preparation ID")
        ]
    );
    assert_eq!(r["design"]["counts"][0]["scans"], 13);
}

#[test]
fn bootstrap_matches_the_independent_reference() {
    let f = load("precision_reference.json");
    for case in f["precision"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let x = mat(&case["X"]);
        let s = study(&case["study"], x.rows);
        let scans: Vec<usize> = case["scansPerResult"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as usize)
            .collect();
        let mut o = options(
            &scans,
            &[1],
            num(&case["targetSD"]),
            [f64::NAN; 2],
            case["numSimulations"].as_u64().unwrap() as usize,
            case["seed"].as_u64().unwrap() as u32,
        );
        o.spectral_intervals = case["spectralIntervals"].as_bool().unwrap();
        let coef = if case["coefficients"].is_null() {
            None
        } else {
            Some(Mat::new(x.cols, 1, flat(&case["coefficients"])).unwrap())
        };
        let r = run(
            &x,
            &s,
            coef.as_ref().map_or(Model::None, Model::Coefficients),
            &o,
        );
        let want = &case["expected"];
        let comps = r["components"].as_array().unwrap();
        for (j, comp) in comps.iter().enumerate() {
            for (key, wkey) in [
                ("variance", "variance"),
                ("signedVariance", "signed"),
                ("lower", "componentLower"),
                ("upper", "componentUpper"),
            ] {
                let got = flat(&comp[key]);
                let exp = flat(&want[wkey][j]);
                for ch in 0..got.len() {
                    close(
                        got[ch],
                        exp[ch],
                        1e-10,
                        1e-9,
                        &format!("{name} {key} {j} {ch}"),
                    );
                }
            }
        }
        for (t, row) in r["precision"].as_array().unwrap().iter().enumerate() {
            for (key, wkey) in [
                ("variance", "scopeVariance"),
                ("lower", "scopeLower"),
                ("upper", "scopeUpper"),
            ] {
                let got = flat(&row[key]);
                let exp = flat(&want[wkey][t]);
                for ch in 0..got.len() {
                    close(
                        got[ch],
                        exp[ch],
                        1e-10,
                        1e-9,
                        &format!("{name} {key} {t} {ch}"),
                    );
                }
            }
        }
        if coef.is_some() {
            for (j, rc) in r["response"]["components"]
                .as_array()
                .unwrap()
                .iter()
                .enumerate()
            {
                close(
                    num(&rc["lower"]),
                    num(&want["responseLower"][j]),
                    1e-10,
                    1e-9,
                    name,
                );
                close(
                    num(&rc["upper"]),
                    num(&want["responseUpper"][j]),
                    1e-10,
                    1e-9,
                    name,
                );
            }
        }
    }
}

#[test]
fn propagation_matches_the_independent_reference() {
    let f = load("precision_reference.json");
    for case in f["propagation"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let x = mat(&case["X"]);
        let coef = flat(&case["coefficients"]);
        let intercept = num(&case["intercept"]);
        let o = &case["options"];
        let options = PropagationOptions {
            noise_sd: flat(&o["noiseSD"]),
            shift_sd: num(&o["shiftSD"]),
            offset_sd: num(&o["baselineOffsetSD"]),
            slope_sd: num(&o["baselineSlopeSD"]),
            mult_sd: num(&o["multiplicativeSD"]),
            axis: flat(&case["axis"]),
            num_simulations: o["numSimulations"].as_u64().unwrap() as usize,
            confidence: num(&o["confidence"]),
            decompose: true,
            seed: o["seed"].as_u64().unwrap() as u32,
            max_batch_rows: o["maxBatchRows"].as_u64().unwrap() as usize,
        };
        let mut plan = Propagation::new(&x, options.clone()).unwrap();
        let predict = |m: &Mat| -> Vec<f64> {
            (0..m.rows)
                .map(|i| intercept + m.row(i).iter().zip(&coef).map(|(a, b)| a * b).sum::<f64>())
                .collect()
        };
        let nominal = predict(&x);
        let stages = plan.stages();
        let per = plan.copies_per_batch();
        let mut draws = Vec::new();
        for (s, (_, b)) in stages.iter().enumerate() {
            let mut all = Vec::new();
            let mut done = 0;
            while done < *b {
                let m = per.min(b - done);
                all.extend(predict(&plan.perturbed(s, m).unwrap()));
                done += m;
            }
            draws.push(all);
        }
        let out = summarize(x.rows, 1, &nominal, &stages, &draws, options.confidence);
        let want = &case["expected"];
        for i in 0..x.rows {
            close(out.mean[i], num(&want["mean"][i]), 1e-10, 1e-9, name);
            close(out.sd[i], num(&want["sd"][i]), 1e-12, 1e-8, name);
            close(out.lower[i], num(&want["lower"][i]), 1e-10, 1e-9, name);
            close(out.upper[i], num(&want["upper"][i]), 1e-10, 1e-9, name);
            for (k, key) in ["noiseSD", "shiftSD", "baselineSD", "multiplicativeSD"]
                .iter()
                .enumerate()
            {
                close(
                    out.components[k][i],
                    num(&want["components"][key][i]),
                    1e-12,
                    1e-8,
                    &format!("{name} {key}"),
                );
            }
        }
    }
}
