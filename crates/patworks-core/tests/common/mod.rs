//! Helpers shared by the reference tests.
#![allow(dead_code)]

use patworks_core::json;
use patworks_core::Mat;
use serde_json::Value;

pub fn load(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

pub fn load_beer() -> Value {
    let path = format!("{}/../../web/data/beer.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// A file of numbers, each the double nearest to its decimals. (serde_json reads
/// some a unit off in the last place, and the cuts of a tree are compared exactly.) The path starts at this crate.
pub fn exact(path: &str) -> Value {
    fn of(value: &json::Value) -> Value {
        match value {
            json::Value::Number(v) if v.fract() == 0.0 && v.abs() < 1e15 => Value::from(*v as i64),
            json::Value::Number(v) => Value::from(*v),
            json::Value::String(s) => Value::from(s.as_str()),
            json::Value::Bool(b) => Value::from(*b),
            json::Value::Null => Value::Null,
            json::Value::Array(items) => items.iter().map(of).collect(),
            json::Value::Object(members) => {
                members.iter().map(|(k, v)| (k.clone(), of(v))).collect()
            }
        }
    }
    let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).unwrap();
    of(&json::Value::parse(&text).unwrap())
}

/// Number, or NaN for JSON null.
pub fn number(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

/// Flatten a (nested) JSON array of numbers in row-major order.
pub fn flat(value: &Value) -> Vec<f64> {
    match value {
        Value::Array(items) => items.iter().flat_map(flat).collect(),
        other => vec![number(other)],
    }
}

pub fn matrix(value: &Value) -> Mat {
    let rows = value.as_array().unwrap();
    let cols = rows[0].as_array().map_or(1, |r| r.len());
    Mat::new(rows.len(), cols, flat(value)).unwrap()
}

/// Largest absolute difference; panics when NaN patterns differ.
pub fn max_abs_diff(actual: &[f64], expected: &[f64]) -> f64 {
    assert_eq!(actual.len(), expected.len(), "length");
    let mut worst = 0.0f64;
    for (a, e) in actual.iter().zip(expected) {
        assert_eq!(a.is_nan(), e.is_nan(), "NaN pattern: {a} vs {e}");
        if !a.is_nan() {
            worst = worst.max((a - e).abs());
        }
    }
    worst
}

/// MATLAB `verifyEqual(..., AbsTol, RelTol)`: each element must satisfy
/// either tolerance. Returns the largest absolute difference.
pub fn assert_close(
    what: &str,
    actual: &[f64],
    expected: &[f64],
    abs_tol: f64,
    rel_tol: f64,
) -> f64 {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    let mut worst = 0.0f64;
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        if e.is_nan() {
            assert!(a.is_nan(), "{what}[{k}]: expected NaN, got {a}");
            continue;
        }
        let diff = (a - e).abs();
        assert!(
            diff <= abs_tol || diff <= rel_tol * e.abs(),
            "{what}[{k}]: {a} vs {e} (difference {diff:e})"
        );
        worst = worst.max(diff);
    }
    worst
}

/// Transpose a row-major matrix given as flat data.
pub fn transpose(m: &Mat) -> Mat {
    let mut out = Mat::zeros(m.cols, m.rows);
    for i in 0..m.rows {
        for j in 0..m.cols {
            out.data[j * m.rows + i] = m.data[i * m.cols + j];
        }
    }
    out
}

/// A chain with every step, those that compute features too.
pub fn chain_with(
    steps: &str,
    matrices: &[&Mat],
) -> patworks_core::Result<patworks_core::supervised_pipeline::Chain> {
    patworks_core::supervised_pipeline::Chain::from_json_with(
        &patworks_core::json::Value::parse(steps)?,
        &matrices
            .iter()
            .map(|m| std::rc::Rc::new((*m).clone()))
            .collect::<Vec<_>>(),
    )
}

pub fn chain(steps: &str) -> patworks_core::supervised_pipeline::Chain {
    chain_with(steps, &[]).unwrap_or_else(|e| panic!("{steps}: {e:?}"))
}
