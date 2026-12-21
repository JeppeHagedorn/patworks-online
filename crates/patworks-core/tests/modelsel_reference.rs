//! makeSplits designs natively, against two references:
//!
//! - `modelsel_patworks.json` (tools/extract_modelsel_fixtures.py): the cases
//!   of PATworks' MATLAB tests (SplitsTest, ChemometricCVTest,
//!   Release013SelectionTest, DemoNumbersTest): error identifiers, exact
//!   ordered, predefined, locked and time designs;
//! - `modelsel_reference.json` (tools/make_modelsel_reference.py): an
//!   independent NumPy recomputation of the shuffled designs on MATLAB's
//!   mt19937ar stream (kfold, random, group, stratified, holdout, repeats)
//!   and of the demo's class-wise blinds and group-time windows.
//!
//! Designs are integers: compared exactly. The workflows built on them
//! (crossValidate of any design, the searches) are checked end to end by
//! tools/check_modelsel.mjs.

mod common;

use common::load;
use patworks_core::split_designs::{make_splits, Method, Options, Split};
use serde_json::Value;

/// One label per row in order of first appearance (`unique(x, 'stable')`).
fn codes(values: &Value) -> Option<Vec<usize>> {
    let list = values.as_array()?;
    if list.iter().any(Value::is_null) {
        return None;
    }
    let mut seen: Vec<String> = Vec::new();
    Some(
        list.iter()
            .map(|v| {
                let key = v.to_string();
                match seen.iter().position(|s| *s == key) {
                    Some(k) => k,
                    None => {
                        seen.push(key);
                        seen.len() - 1
                    }
                }
            })
            .collect(),
    )
}

/// The options of a fixture case, or None when only the JavaScript layer
/// can express them (NaN labels, a list as a time size).
fn options(o: &Value) -> Option<Options> {
    let method = Method::parse(o.get("method").and_then(Value::as_str).unwrap_or("kfold")).unwrap();
    let mut out = Options::new(method);
    let num = |k: &str| o.get(k).and_then(Value::as_f64);
    if let Some(k) = num("numFolds") {
        out.num_folds = Some(k as usize);
    }
    if let Some(v) = num("blockSize") {
        out.block_size = v as usize;
    }
    if let Some(v) = num("seed") {
        out.seed = v as u32;
    }
    if let Some(v) = num("testFraction") {
        out.test_fraction = v;
    }
    if let Some(v) = num("numRepeats") {
        out.num_repeats = v as usize;
    }
    if let Some(v) = num("gap") {
        out.gap = v as usize;
    }
    for (key, slot) in [
        ("initialTrainSize", &mut out.initial_train_size),
        ("testSize", &mut out.test_size),
    ] {
        if let Some(v) = o.get(key) {
            *slot = Some(v.as_f64()?);
        }
    }
    if let Some(g) = o.get("groups") {
        out.groups = Some(codes(g)?);
    }
    if let Some(l) = o.get("labels") {
        out.labels = Some(codes(l)?);
    }
    if let Some(ids) = o.get("foldIds") {
        if method == Method::Predefined {
            out.fold_codes = Some(codes(ids)?);
        } else {
            out.fold_locks = Some(
                ids.as_array()?
                    .iter()
                    .map(|v| v.as_f64().unwrap())
                    .collect(),
            );
        }
    }
    Some(out)
}

fn rows(v: &Value) -> Vec<usize> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_u64().unwrap() as usize)
        .collect()
}

fn design(c: &Value) -> Vec<Split> {
    let n = c["n"].as_u64().unwrap() as usize;
    make_splits(n, &options(&c["options"]).unwrap()).unwrap()
}

#[test]
fn patworks_error_identifiers() {
    let fixture = load("modelsel_patworks.json");
    let mut run = 0;
    for c in fixture["errors"].as_array().unwrap() {
        let Some(o) = options(&c["options"]) else {
            continue;
        };
        let n = c["n"].as_u64().unwrap() as usize;
        let err = make_splits(n, &o).expect_err(c["name"].as_str().unwrap());
        assert_eq!(err.id, c["id"].as_str().unwrap(), "{}", c["name"]);
        run += 1;
    }
    assert!(run >= 18, "{run} error cases run");
}

#[test]
fn patworks_exact_designs() {
    let fixture = load("modelsel_patworks.json");
    for c in fixture["designs"].as_array().unwrap() {
        let s = design(c);
        let name = c["name"].as_str().unwrap();
        match &c["tests"] {
            Value::Array(all) => {
                let expected: Vec<Vec<usize>> = all.iter().map(rows).collect();
                let got: Vec<Vec<usize>> = s.iter().map(|x| x.test.clone()).collect();
                assert_eq!(got, expected, "{name}");
            }
            Value::Object(map) => {
                for (k, v) in map {
                    assert_eq!(s[k.parse::<usize>().unwrap()].test, rows(v), "{name}");
                }
            }
            _ => {}
        }
        if let Some(map) = c.get("trains").and_then(Value::as_object) {
            for (k, v) in map {
                assert_eq!(s[k.parse::<usize>().unwrap()].train, rows(v), "{name}");
            }
        }
        if let Some(map) = c.get("gaps").and_then(Value::as_object) {
            for (k, v) in map {
                assert_eq!(
                    s[k.parse::<usize>().unwrap()].gap.clone().unwrap(),
                    rows(v),
                    "{name}"
                );
            }
        }
        if let Some(r) = c.get("repeats") {
            assert_eq!(
                s.iter().map(|x| x.repeat.unwrap()).collect::<Vec<_>>(),
                rows(r),
                "{name}"
            );
            assert_eq!(
                s.iter().map(|x| x.fold.unwrap()).collect::<Vec<_>>(),
                rows(&c["folds"]),
                "{name}"
            );
        }
    }
}

#[test]
fn numpy_shuffled_designs_on_matlabs_stream() {
    let fixture = load("modelsel_reference.json");
    for c in fixture["designs"].as_array().unwrap() {
        let s = design(c);
        let expected = c["splits"].as_array().unwrap();
        assert_eq!(s.len(), expected.len(), "{}", c["name"]);
        for (got, want) in s.iter().zip(expected) {
            assert_eq!(got.train, rows(&want["train"]), "{}", c["name"]);
            assert_eq!(got.test, rows(&want["test"]), "{}", c["name"]);
        }
    }
}

#[test]
fn numpy_demo_designs() {
    let fixture = load("modelsel_reference.json");
    let demo = &fixture["demo"];
    let n = demo["y"].as_array().unwrap().len();
    let mut o = Options::new(Method::Venetian);
    o.num_folds = Some(3);
    o.labels = codes(&demo["material"]);
    o.groups = codes(&demo["specimen"]);
    let mut locks = vec![0.0; n];
    locks[0] = 3.0;
    o.fold_locks = Some(locks);
    let blinds = make_splits(n, &o).unwrap();
    for (got, want) in blinds.iter().zip(demo["blinds"].as_array().unwrap()) {
        assert_eq!(got.test, rows(&want["test"]));
    }
    let mut o = Options::new(Method::GroupTime);
    o.num_folds = Some(3);
    o.groups = codes(&demo["specimen"]);
    o.initial_train_size = Some(5.0);
    o.test_size = Some(2.0);
    o.gap = 1;
    let forward = make_splits(n, &o).unwrap();
    for (got, want) in forward.iter().zip(demo["forward"].as_array().unwrap()) {
        assert_eq!(got.train, rows(&want["train"]));
        assert_eq!(got.gap.clone().unwrap(), rows(&want["gap"]));
        assert_eq!(got.test, rows(&want["test"]));
    }
}
