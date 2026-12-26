//! The orders and the sums of an explanation against
//!
//! - an independent calculation in NumPy (`explain_reference.json`,
//!   tools/make_explain_reference.py): the orders exactly, the sums to
//!   rounding (1e-12, on predictions of about 10; the largest difference
//!   seen is printed);
//! - Shapley's definition: the mean over every order of the groups is the
//!   weighted sum over the coalitions;
//! - what must hold: the parts add up to the prediction minus the base, a row
//!   changes places within its block, and what is too large is refused.
//!
//! With real models: tools/check_explain.mjs.

mod common;

use common::load;
use patworks_core::explain::{group_orders, importance, row_orders, shapley};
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
