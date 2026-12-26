//! Bindings for `patworks_core::explain`.

use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::explain::{group_orders, importance, row_orders, shapley};
use wasm_bindgen::prelude::*;

/// Lists of whole numbers one after another.
fn flat(lists: Vec<Vec<usize>>) -> Vec<u32> {
    lists.into_iter().flatten().map(|v| v as u32).collect()
}

/// The row orders of permutationImportance(), repeats x rows; `blocks`: one code per row, 0 to count - 1.
#[wasm_bindgen(js_name = explainRowOrders)]
pub fn explain_row_orders(blocks: &[u32], repeats: f64, seed: u32) -> Result<Vec<u32>, JsError> {
    let blocks: Vec<usize> = blocks.iter().map(|b| *b as usize).collect();
    Ok(flat(row_orders(
        &blocks,
        whole("numRepeats", repeats, 1)?,
        seed,
    )))
}

/// The orders of the groups of permutationShapley(), permutations x groups.
#[wasm_bindgen(js_name = explainGroupOrders)]
pub fn explain_group_orders(
    groups: f64,
    permutations: f64,
    seed: u32,
) -> Result<Vec<u32>, JsError> {
    let (groups, permutations) = (
        whole("groups", groups, 1)?,
        whole("numPermutations", permutations, 1)?,
    );
    Ok(flat(group_orders(groups, permutations, seed)))
}

/// Of every group its changes, their mean and their standard deviation: groups x (repeats + 2). `permuted`: the scores, groups x repeats.
#[wasm_bindgen(js_name = explainImportance)]
pub fn explain_importance(
    baseline: f64,
    permuted: &[f64],
    groups: f64,
    repeats: f64,
    maximize: bool,
) -> Result<Vec<f64>, JsError> {
    let found =
        importance(baseline, &matrix_of(permuted, groups, repeats)?, maximize).map_err(js_error)?;
    let ends = found.mean.iter().zip(&found.standard_deviation);
    Ok((0..found.changes.rows)
        .zip(ends)
        .flat_map(|(g, (mean, sd))| [found.changes.row(g), &[*mean, *sd]].concat())
        .collect())
}

/// The parts (rows x groups), then their standard deviations (likewise), then the mean absolute part of each group. `orders`: as explainGroupOrders() gives them.
#[wasm_bindgen(js_name = explainShapley)]
pub fn explain_shapley(
    base: f64,
    predictions: &[f64],
    orders: &[u32],
    groups: f64,
    means: &[f64],
) -> Result<Vec<f64>, JsError> {
    let orders: Vec<Vec<usize>> = orders
        .chunks(whole("groups", groups, 1)?)
        .map(|order| order.iter().map(|g| *g as usize).collect())
        .collect();
    let found = shapley(base, predictions, &orders, means).map_err(js_error)?;
    Ok([
        found.values.data,
        found.standard_deviation.data,
        found.mean_absolute,
    ]
    .concat())
}
