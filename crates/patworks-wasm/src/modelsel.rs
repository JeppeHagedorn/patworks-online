//! Bindings of the model-selection completions (extras module, wave 8):
//! every design of `makeSplits` (`patworks_core::split_designs`). Options are
//! checked in JavaScript as `makeSplits`' arguments block checks them; the
//! design's own checks raise PATworks' ids here. Results cross as JSON.

use crate::{js_error, JsError};
use patworks_core::json::Value;
use patworks_core::split_designs::{self, Method, Options};
use wasm_bindgen::prelude::*;

fn rows(v: &[usize]) -> Value {
    Value::Array(v.iter().map(|x| Value::Number(*x as f64)).collect())
}

fn codes(values: &[u32]) -> Option<Vec<usize>> {
    (!values.is_empty()).then(|| values.iter().map(|c| *c as usize).collect())
}

/// `makeSplits(n, ...)`. `num_folds` 0 = not given; `initial_train_size`
/// and `test_size` NaN = not given; empty arrays = not given. Returns
/// `{ splits: [{ train, test, gap?, repeat?, fold? }], testCounts }`
/// (0-based rows).
#[wasm_bindgen(js_name = makeSplitDesigns)]
#[allow(clippy::too_many_arguments)]
pub fn make_split_designs(
    n: f64,
    method: &str,
    num_folds: f64,
    block_size: f64,
    seed: f64,
    test_fraction: f64,
    num_repeats: f64,
    initial_train_size: f64,
    test_size: f64,
    gap: f64,
    groups: &[u32],
    labels: &[u32],
    fold_codes: &[u32],
    fold_locks: &[f64],
) -> Result<String, JsError> {
    let mut o = Options::new(Method::parse(method).map_err(js_error)?);
    o.num_folds = (num_folds > 0.0).then_some(num_folds as usize);
    o.block_size = block_size as usize;
    o.seed = seed as u32;
    o.test_fraction = test_fraction;
    o.num_repeats = num_repeats as usize;
    o.initial_train_size = (!initial_train_size.is_nan()).then_some(initial_train_size);
    o.test_size = (!test_size.is_nan()).then_some(test_size);
    o.gap = gap as usize;
    o.groups = codes(groups);
    o.labels = codes(labels);
    o.fold_codes = codes(fold_codes);
    o.fold_locks = (!fold_locks.is_empty()).then(|| fold_locks.to_vec());
    let n = n as usize;
    let splits = split_designs::make_splits(n, &o).map_err(js_error)?;
    let counts = split_designs::test_counts(&splits, n);
    let list = splits
        .iter()
        .map(|s| {
            let mut members = vec![
                ("train".to_string(), rows(&s.train)),
                ("test".to_string(), rows(&s.test)),
            ];
            if let Some(gap) = &s.gap {
                members.push(("gap".to_string(), rows(gap)));
            }
            if let (Some(r), Some(f)) = (s.repeat, s.fold) {
                members.push(("repeat".to_string(), Value::Number(r as f64)));
                members.push(("fold".to_string(), Value::Number(f as f64)));
            }
            Value::Object(members)
        })
        .collect();
    Ok(Value::Object(vec![
        ("splits".to_string(), Value::Array(list)),
        ("testCounts".to_string(), rows(&counts)),
    ])
    .to_json())
}
