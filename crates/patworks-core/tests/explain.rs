//! The orders and the sums of an explanation against
//!
//! - an independent calculation in NumPy (`explain_reference.json`,
//!   tools/make_explain_reference.py): the orders exactly, the sums to
//!   rounding (1e-12, on predictions of about 10; the largest difference
//!   seen is printed);
//! - Shapley's definition: the mean over every order of the groups is the
//!   weighted sum over the coalitions;
//! - what must hold: the parts add up to the prediction minus the base, a row
//!   changes places within its block, the effects of a function of one variable
//!   are that function at the edges, halfway, and what is too large is refused.
//!
//! With real models: tools/check_explain.mjs.

mod common;

use common::load;
use patworks_core::explain::{
    bins, group_orders, importance, local_effects, quantile_grid, row_orders, shapley,
};
use patworks_core::Mat;
use serde_json::Value;

fn whole(value: &Value) -> usize {
    value.as_u64().unwrap() as usize
}

fn wholes(value: &Value) -> Vec<usize> {
    value.as_array().unwrap().iter().map(whole).collect()
}

fn lists(value: &Value) -> Vec<Vec<usize>> {
    value.as_array().unwrap().iter().map(wholes).collect()
}

/// All numbers of a list of lists, however deep.
fn all(value: &Value) -> Vec<f64> {
    match value {
        Value::Array(items) => items.iter().flat_map(all).collect(),
        other => vec![other.as_f64().unwrap()],
    }
}

fn close(what: &str, found: &[f64], wanted: &[f64], limit: f64) {
    assert_eq!(found.len(), wanted.len(), "{what}");
    let gaps = found.iter().zip(wanted).map(|(a, b)| (a - b).abs());
    let worst = gaps.fold(0.0f64, f64::max);
    println!("{what}: {worst:.1e}");
    assert!(worst <= limit, "{what}: {worst:e}");
}

#[test]
fn orders_are_those_of_the_sorted_draws() {
    let orders = &load("explain_reference.json")["orders"];
    for case in orders["rows"].as_array().unwrap() {
        let (blocks, seed) = (wholes(&case["blocks"]), whole(&case["seed"]) as u32);
        let found = row_orders(&blocks, whole(&case["repeats"]), seed);
        assert_eq!(found, lists(&case["orders"]));
        for order in &found {
            assert!((0..blocks.len()).all(|row| blocks[order[row]] == blocks[row]));
        }
    }
    for case in orders["groups"].as_array().unwrap() {
        let seed = whole(&case["seed"]) as u32;
        let found = group_orders(whole(&case["groups"]), whole(&case["permutations"]), seed);
        assert_eq!(found, lists(&case["orders"]));
    }
}

#[test]
fn importance_sums_up_the_scores() {
    for case in load("explain_reference.json")["importance"]
        .as_array()
        .unwrap()
    {
        let name = case["name"].as_str().unwrap();
        let (groups, repeats) = (lists(&case["groups"]).len(), whole(&case["numRepeats"]));
        let scores = Mat::new(groups, repeats, all(&case["permutedScores"])).unwrap();
        let maximize = case["direction"] == "maximize";
        let found = importance(case["baselineScore"].as_f64().unwrap(), &scores, maximize).unwrap();
        close(name, &found.changes.data, &all(&case["importance"]), 1e-12);
        close(name, &found.mean, &all(&case["meanImportance"]), 1e-12);
        let spread = all(&case["standardDeviation"]);
        close(name, &found.standard_deviation, &spread, 1e-12);
        assert!(repeats > 1 || spread.iter().all(|v| *v == 0.0));
    }
}

#[test]
fn parts_are_the_differences_along_the_orders() {
    let reference = load("explain_reference.json");
    let case = &reference["shapley"][1];
    let (base, predictions) = (
        case["baseValue"].as_f64().unwrap(),
        all(&case["prediction"]),
    );
    let orders = lists(&case["groupOrders"]);
    let found = shapley(base, &predictions, &orders, &all(&case["means"])).unwrap();
    close("values", &found.values.data, &all(&case["values"]), 1e-12);
    let spread = all(&case["standardDeviation"]);
    close("spread", &found.standard_deviation.data, &spread, 1e-12);
    let size = all(&case["meanAbsoluteValue"]);
    close("mean absolute", &found.mean_absolute, &size, 1e-12);
    for (row, prediction) in predictions.iter().enumerate() {
        let sum: f64 = base + found.values.row(row).iter().sum::<f64>();
        assert!((sum - prediction).abs() <= 1e-12);
    }
}

/// Every order of 0..n.
fn every_order(n: usize) -> Vec<Vec<usize>> {
    if n == 0 {
        return vec![Vec::new()];
    }
    let with_last = |order: Vec<usize>| {
        (0..n).map(move |at| {
            let mut longer = order.clone();
            longer.insert(at, n - 1);
            longer
        })
    };
    every_order(n - 1).into_iter().flat_map(with_last).collect()
}

#[test]
fn every_order_once_gives_the_shapley_values() {
    let reference = load("explain_reference.json");
    let case = &reference["exact"];
    let orders = every_order(lists(&case["groups"]).len());
    assert_eq!(orders.len(), 120);
    for row in case["rows"].as_array().unwrap() {
        let worth = |taken: &[usize]| {
            let mut taken = taken.to_vec();
            taken.sort_unstable();
            let known = row["worth"].as_array().unwrap();
            let found = known.iter().find(|entry| wholes(&entry[0]) == taken);
            found.unwrap()[1].as_f64().unwrap()
        };
        let steps = |order: &Vec<usize>| (1..order.len()).map(|k| worth(&order[..k])).collect();
        let means: Vec<f64> = orders.iter().flat_map::<Vec<f64>, _>(steps).collect();
        let found = shapley(worth(&[]), &[worth(&[0, 1, 2, 3, 4])], &orders, &means).unwrap();
        close(
            "every order",
            &found.values.data,
            &all(&row["values"]),
            1e-12,
        );
    }
}

#[test]
fn what_is_too_large_or_does_not_fit_is_refused() {
    let id =
        |result: patworks_core::Result<patworks_core::explain::Shapley>| result.err().unwrap().id;
    let orders = vec![vec![0, 1]];
    let numerics = "patworks:explain:Numerics";
    assert_eq!(id(shapley(-1e308, &[0.0], &orders, &[1e308])), numerics);
    assert_eq!(
        id(shapley(0.0, &[f64::INFINITY], &orders, &[1.0])),
        numerics
    );
    assert_eq!(
        id(shapley(0.0, &[1.0], &orders, &[1.0, 2.0])),
        "patworks:arguments:Size"
    );
    // Each part is a number, their sum over the orders is not.
    let twice = vec![vec![0, 1], vec![0, 1]];
    assert_eq!(
        id(shapley(0.0, &[0.0], &twice, &[1.5e308, 1.5e308])),
        numerics
    );
}

#[test]
fn one_group_has_the_whole_difference() {
    let found = shapley(2.0, &[9.0, 1.0], &[vec![0], vec![0]], &[]).unwrap();
    assert_eq!(found.values.data, [7.0, -1.0]);
    assert_eq!(found.standard_deviation.data, [0.0, 0.0]);
    assert_eq!(found.mean_absolute, [4.0]);
}

#[test]
fn quantiles_have_each_value_once() {
    let reference = load("explain_reference.json");
    for case in reference["quantiles"].as_array().unwrap() {
        let values = all(&case["values"]);
        let found = quantile_grid(&values, whole(&case["count"]));
        close("quantiles", &found, &all(&case["quantiles"]), 1e-15);
        assert!(found.windows(2).all(|pair| pair[0] < pair[1]));
    }
    // 17 of 91 rows share the value 63, from where the quantile of 0.7 falls: its place worked out
    // in rounded numbers, 1 + 90 * 0.7, is just before it, and gives an edge and an empty bin more.
    assert!((1.0f64 + 90.0 * 0.7).floor() == 63.0);
    let tied = all(&reference["quantiles"][5]["values"]);
    let edges = quantile_grid(&tied, 11);
    let places = bins(&tied, &edges);
    assert!((0..edges.len() - 1).all(|bin| places.contains(&bin)));
}

#[test]
fn bins_hold_their_left_edge_and_the_last_one_both() {
    let edges = [0.0, 1.0, 2.0, 4.0];
    let values = [0.0, 0.999, 1.0, 2.0, 3.5, 4.0];
    assert_eq!(bins(&values, &edges), [0, 0, 1, 2, 2, 2]);
    assert_eq!(bins(&[5.0, 5.0], &[4.0, 6.0]), [0, 0]);
}

/// The effects, NaN as None.
fn numbers(values: &[f64]) -> Vec<Option<f64>> {
    let number = |v: &f64| if v.is_nan() { None } else { Some(*v) };
    values.iter().map(number).collect()
}

#[test]
fn local_effects_of_a_function_of_one_variable_are_that_function() {
    // At the middle of a bin the mean of its values at both edges, less the mean over the rows.
    let edges = [0.0, 0.5, 2.0, 2.5, 7.0];
    let values = [0.1, 0.2, 0.4, 0.5, 1.9, 2.0, 2.1, 2.6, 6.0, 7.0];
    let places = bins(&values, &edges);
    let at = |shift: usize| -> Vec<f64> { places.iter().map(|b| edges[b + shift].exp()).collect() };
    let found = local_effects(&edges, &places, &at(0), &at(1)).unwrap();
    assert_eq!(found.counts, [3, 2, 2, 3]);
    assert_eq!(found.segments, [1; 4]);
    let middles: Vec<f64> = edges
        .windows(2)
        .map(|e| (e[0].exp() + e[1].exp()) / 2.0)
        .collect();
    let mean = places.iter().map(|b| middles[*b]).sum::<f64>() / 10.0;
    let wanted: Vec<f64> = middles.iter().map(|m| m - mean).collect();
    close("exp", &found.effects, &wanted, 1e-12 * 7f64.exp());
}

#[test]
fn empty_bins_part_the_curve() {
    // f = 2 x.
    let edges = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0];
    let places = bins(&[0.5, 3.5, 4.5, 4.6], &edges);
    let at =
        |shift: usize| -> Vec<f64> { places.iter().map(|b| 2.0 * (b + shift) as f64).collect() };
    let found = local_effects(&edges, &places, &at(0), &at(1)).unwrap();
    assert_eq!(found.counts, [1, 0, 0, 1, 2]);
    assert_eq!(found.segments, [1, 0, 0, 2, 2]);
    assert_eq!(found.centers, [0.5, 1.5, 2.5, 3.5, 4.5]);
    let change = [Some(2.0), None, None, Some(2.0), Some(2.0)];
    assert_eq!(numbers(&found.differences), change);
    let effects = numbers(&found.effects);
    assert_eq!(effects[..3], [Some(0.0), None, None]);
    let last: Vec<f64> = effects[3..].iter().map(|v| v.unwrap()).collect();
    close("after the gap", &last, &[-4.0 / 3.0, 2.0 / 3.0], 1e-15);
}

#[test]
fn local_effects_that_are_too_large_or_do_not_fit_are_refused() {
    let id = |lower: &[f64], upper: &[f64]| {
        let edges = [0.0, 1.0, 2.0, 3.0];
        let result = local_effects(&edges, &[0, 1, 2], lower, upper);
        result.err().unwrap().id
    };
    let numerics = "patworks:explain:Numerics";
    assert_eq!(id(&[-1e308; 3], &[1e308; 3]), numerics); // one difference
    assert_eq!(id(&[0.0; 3], &[1e308; 3]), numerics); // their sum
    assert_eq!(id(&[0.0; 2], &[1.0; 3]), "patworks:arguments:Size");
}
