//! Bindings for `patworks_core::explain`.

use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::explain::{
    bins, group_orders, importance, local_effects, quantile_grid, row_orders, shapley,
};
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

/// `count` quantiles of a variable from the least to the greatest, each value once.
#[wasm_bindgen(js_name = explainQuantiles)]
pub fn explain_quantiles(values: &[f64], count: f64) -> Result<Vec<f64>, JsError> {
    Ok(quantile_grid(values, whole("count", count, 2)?))
}

/// The bin of each value, 0 to edges - 2.
#[wasm_bindgen(js_name = explainBins)]
pub fn explain_bins(values: &[f64], edges: &[f64]) -> Vec<u32> {
    bins(values, edges).into_iter().map(|b| b as u32).collect()
}

/// Of all bins the counts, then the centres, the local differences, the effects and the segments. `bins`: as explainBins() gives them; `lower`, `upper`: the predictions with the variable at the edges of the bin of each row.
#[wasm_bindgen(js_name = explainLocalEffects)]
pub fn explain_local_effects(
    edges: &[f64],
    bins: &[u32],
    lower: &[f64],
    upper: &[f64],
) -> Result<Vec<f64>, JsError> {
    let bins: Vec<usize> = bins.iter().map(|b| *b as usize).collect();
    let found = local_effects(edges, &bins, lower, upper).map_err(js_error)?;
    let numbers = |values: Vec<usize>| values.into_iter().map(|v| v as f64).collect();
    Ok([
        numbers(found.counts),
        found.centers,
        found.differences,
        found.effects,
        numbers(found.segments),
    ]
    .concat())
}
