//! Decision trees and random forests against
//!
//! - what PATworks' own tests state (`trees_patworks.json`,
//!   tools/extract_trees_fixtures.py), with their tolerances;
//! - independent calculations in Python (`trees_reference.json`,
//!   tools/make_trees_reference.py): one tree by a grower written from the
//!   definition of CART, on data without equal splits (scikit-learn's trees part
//!   the rows in the same way); with equal splits, the rule of PATworks' source
//!   line by line in NumPy; whole forests, with the random numbers of NumPy's
//!   RandomState; and the level of the error of scikit-learn's forests over 20
//!   seeds.
//!
//! Splits, thresholds and row counts must be equal; numbers agree within 1e-9
//! of the largest (observed for the forests: 7e-16 and below).

mod common;

use common::{flat, matrix, max_abs_diff, number};
use patworks_core::class_metrics::Labels;
use patworks_core::json;
use patworks_core::mt19937::Mt19937;
use patworks_core::trees::bins::Bins;
use patworks_core::trees::forest::{Forest, ForestOptions, Growing, Tried};
use patworks_core::trees::grow::{Criterion, Grower, Settings, Target};
use patworks_core::trees::{Tree, LEAF};
use patworks_core::Mat;
use serde_json::Value;

/// A file of numbers, each the double nearest to its decimals. (serde_json reads
/// some a unit off in the last place, and thresholds are compared exactly.)
fn read(path: &str) -> Value {
    fn exact(value: &json::Value) -> Value {
        match value {
            json::Value::Number(v) if v.fract() == 0.0 && v.abs() < 1e15 => Value::from(*v as i64),
            json::Value::Number(v) => Value::from(*v),
            json::Value::String(s) => Value::from(s.as_str()),
            json::Value::Bool(b) => Value::from(*b),
            json::Value::Null => Value::Null,
            json::Value::Array(items) => items.iter().map(exact).collect(),
            json::Value::Object(members) => {
                members.iter().map(|(k, v)| (k.clone(), exact(v))).collect()
            }
        }
    }
    let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).unwrap();
    exact(&json::Value::parse(&text).unwrap())
}

fn load(name: &str) -> Value {
    read(&format!("tests/fixtures/{name}"))
}

fn load_beer() -> Value {
    read("../../web/data/beer.json")
}

fn criterion(case: &Value) -> Criterion {
    match case["criterion"].as_str() {
        Some("gini") => Criterion::Gini,
        Some("entropy") => Criterion::Entropy,
        _ => Criterion::SquaredError,
    }
}

fn count(value: &Value) -> Option<usize> {
    value.as_u64().map(|v| v as usize)
}

/// One tree on all rows and all variables.
fn one_tree(case: &Value, x: &Mat) -> Tree {
    let settings = &case["settings"];
    let numbers = flat(&case["target"]);
    let codes: Vec<u32> = numbers.iter().map(|v| *v as u32).collect();
    let criterion = criterion(case);
    let target = match criterion {
        Criterion::SquaredError => Target::Response(&numbers),
        _ => Target::Classes(&codes, count(&case["classes"]).unwrap()),
    };
    let bins = Bins::new(x, count(&case["numBins"]));
    let settings = Settings {
        criterion,
        min_leaf: count(&settings["minLeaf"]).unwrap(),
        max_depth: count(&settings["maxDepth"]),
        max_splits: count(&settings["maxSplits"]),
        tried: x.cols,
    };
    let rows = (0..x.rows as u32).collect();
    Grower::new(&bins, target).grow(&bins, target, rows, &settings, &mut Mt19937::matlab(1))
}

fn within(name: &str, actual: &[f64], expected: &[f64]) {
    let scale = expected
        .iter()
        .filter(|v| v.is_finite())
        .fold(1.0f64, |m, v| m.max(v.abs()));
    let off = max_abs_diff(actual, expected);
    assert!(off <= 1e-9 * scale, "{name}: off by {off:e} of {scale:e}");
}

/// The same nodes in the same order: splits exactly, numbers to rounding.
fn same_tree(name: &str, tree: &Tree, nodes: &Value) {
    let nodes = nodes.as_array().unwrap();
    assert_eq!(tree.len(), nodes.len(), "{name}: nodes");
    for (k, node) in nodes.iter().enumerate() {
        let what = format!("{name}, node {k}");
        let variable = node["variable"].as_i64().unwrap();
        let ours = tree.variable[k];
        assert_eq!(
            if ours == LEAF { -1 } else { i64::from(ours) },
            variable,
            "{what}"
        );
        assert_eq!(tree.threshold[k], number(&node["threshold"]), "{what}");
        let whole = |own: u32, key: &str| {
            assert_eq!(Some(u64::from(own)), node[key].as_u64(), "{what}: {key}")
        };
        whole(tree.left[k], "left");
        whole(tree.right[k], "right");
        whole(tree.num_samples[k], "numSamples");
        whole(tree.depth[k], "depth");
        within(&what, &[tree.gain[k]], &[number(&node["gain"])]);
    }
    let values: Vec<f64> = nodes.iter().flat_map(|n| flat(&n["value"])).collect();
    within(name, &tree.value, &values);
}

fn beer(part: &str) -> Mat {
    matrix(&load_beer()[part]["X"])
}

/// The spectra of a case: its own, or those of beer.
fn spectra(case: &Value) -> (Mat, Mat) {
    if case["data"] == "beer" {
        (beer("calibration"), beer("test"))
    } else {
        let new = if case["new"].is_null() {
            &case["X"]
        } else {
            &case["new"]
        };
        (matrix(&case["X"]), matrix(new))
    }
}

#[test]
fn without_equal_splits_a_tree_is_that_of_the_definition() {
    for case in load("trees_reference.json")["trees"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, new) = spectra(case);
        let tree = one_tree(case, &x);
        same_tree(name, &tree, &case["nodes"]);
        let said: Vec<f64> = (0..new.rows)
            .flat_map(|i| tree.predict(new.row(i)).to_vec())
            .collect();
        within(name, &said, &flat(&case["predicted"]));
    }
}

#[test]
fn of_equal_splits_the_one_that_patworks_takes_first() {
    for case in load("trees_reference.json")["ties"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        same_tree(name, &one_tree(case, &spectra(case).0), &case["nodes"]);
    }
}

#[test]
fn cuts_stand_at_the_ranks_of_the_values() {
    let case = &load("trees_patworks.json")["cases"]["bins"];
    let x = matrix(&case["X"]);
    for (bins, cuts) in case["expect"].as_object().unwrap() {
        assert_eq!(Bins::new(&x, bins.parse().ok()).cuts, flat(cuts));
    }
}

fn options(case: &Value, start: ForestOptions) -> ForestOptions {
    let given = &case["options"];
    let of = |name: &str, other: usize| count(&given[name]).unwrap_or(other);
    ForestOptions {
        num_trees: of("numTrees", start.num_trees),
        tried: count(&given["mtry"]).map_or(start.tried, Tried::Count),
        criterion: match given["criterion"].as_str() {
            Some(_) => criterion(given),
            None => start.criterion,
        },
        min_leaf: of("minLeaf", start.min_leaf),
        max_depth: count(&given["maxDepth"]),
        max_splits: count(&given["maxSplits"]),
        num_bins: if given.get("numBins").is_some_and(Value::is_null) {
            None
        } else {
            count(&given["numBins"]).or(start.num_bins)
        },
        bootstrap: given["bootstrap"].as_bool().unwrap_or(start.bootstrap),
        permutation_importance: true,
        seed: of("seed", start.seed as usize) as u32,
    }
}

fn of_response(x: Mat, y: Vec<f64>, o: ForestOptions) -> Forest {
    Growing::regression(x, y, o).unwrap().finish()
}

fn of_classes(x: Mat, labels: &Labels, o: ForestOptions) -> Forest {
    Growing::classification(x, labels, o).unwrap().1.finish()
}

fn fit(case: &Value, x: Mat) -> Forest {
    let target = flat(&case["target"]);
    if case["options"]["criterion"].is_string() {
        let start = ForestOptions::classification();
        of_classes(x, &Labels::Numeric(target), options(case, start))
    } else {
        of_response(x, target, options(case, ForestOptions::regression()))
    }
}

#[test]
fn a_forest_is_that_of_numpy_with_the_same_random_numbers() {
    for case in load("trees_reference.json")["forests"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, new) = spectra(case);
        let model = fit(case, x);
        let of = |key: &str| flat(&case[key]);
        let drawn: Vec<f64> = model.in_bag.iter().map(|c| f64::from(*c)).collect();
        assert_eq!(drawn, of("inBag"), "{name}: rows drawn");
        assert_eq!(
            Some(model.num_predictors_sampled),
            count(&case["numPredictorsSampled"])
        );
        assert_eq!(Some(model.num_bins), count(&case["numBins"]));
        let nodes: Vec<f64> = model.trees.iter().map(|t| t.len() as f64).collect();
        assert_eq!(nodes, of("nodes"), "{name}: nodes");
        same_tree(name, &model.trees[0], &case["tree"]);
        within(name, &model.predict(&new).unwrap().data, &of("predicted"));
        within(name, &model.oob_values, &of("oob"));
        within(name, &[model.oob_error], &of("oobError"));
        within(name, &model.impurity_importance, &of("impurityImportance"));
        let shuffled = model.permutation_importance.as_ref().unwrap();
        if case["permutationImportance"].is_null() {
            assert!(shuffled.iter().all(|v| v.is_nan()), "{name}");
        } else {
            within(name, shuffled, &of("permutationImportance"));
        }
        if model.width == 1 {
            within(name, &[model.oob_r2], &of("oobR2"));
            within(name, &model.tree_std(&new).unwrap(), &of("treeStd"));
        }
    }
}

#[test]
fn the_error_is_at_the_level_of_scikit_learns_forests() {
    for case in load("trees_reference.json")["level"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, new) = spectra(case);
        let (target, truth) = if case["data"] == "beer" {
            let beer = load_beer();
            (flat(&beer["calibration"]["y"]), flat(&beer["test"]["y"]))
        } else {
            (flat(&case["target"]), flat(&case["truth"]))
        };
        let seeds = 1..=8u32;
        let many = f64::from(*seeds.end());
        let (mut oob, mut test) = (0.0, 0.0);
        for seed in seeds {
            if criterion(case) == Criterion::SquaredError {
                let o = ForestOptions {
                    seed,
                    ..ForestOptions::regression()
                };
                let model = of_response(x.clone(), target.clone(), o);
                let said = model.predict(&new).unwrap().data;
                let squares: f64 = said.iter().zip(&truth).map(|(a, b)| (a - b).powi(2)).sum();
                oob += model.oob_error / many;
                test += (squares / truth.len() as f64).sqrt() / many;
            } else {
                let o = ForestOptions {
                    seed,
                    ..ForestOptions::classification()
                };
                let labels = Labels::Numeric(target.clone());
                let model = of_classes(x.clone(), &labels, o);
                let (places, _) = model.classify(&new).unwrap();
                let wrong = places
                    .iter()
                    .zip(&truth)
                    .filter(|(a, b)| **a as f64 != **b)
                    .count();
                oob += model.oob_error / many;
                test += wrong as f64 / truth.len() as f64 / many;
            }
        }
        for (what, own) in [("oob", oob), ("test", test)] {
            let (mean, sd) = (
                number(&case[format!("{what}Mean")]),
                number(&case[format!("{what}Sd")]),
            );
            // Four standard errors of the difference of two means over seeds.
            let limit = 4.0 * sd * (1.0 / many + 1.0 / number(&case["forests"])).sqrt();
            println!("{name}, {what}: {own:.4}, scikit-learn {mean:.4}, limit {limit:.4}");
            assert!(
                (own - mean).abs() < limit,
                "{name}, {what}: {own} vs {mean}, limit {limit}"
            );
        }
    }
}

#[test]
fn a_tree_depends_on_the_seed_and_its_number_alone() {
    let fixture = load("trees_patworks.json");
    let case = &fixture["cases"]["response"];
    let (x, y) = (matrix(&case["X"]), flat(&case["y"]));
    let grown = |num_trees, permutation_importance, seed, at_once| {
        let o = ForestOptions {
            num_trees,
            permutation_importance,
            seed,
            ..ForestOptions::regression()
        };
        let mut growing = Growing::regression(x.clone(), y.clone(), o).unwrap();
        while growing.grow(at_once) < num_trees {}
        growing.finish()
    };
    let short = grown(10, false, 5, 10);
    let long = grown(25, true, 5, 3);
    assert_eq!(short.trees[..], long.trees[..10]);
    assert_eq!(short.in_bag[..], long.in_bag[..800]);
    // Another seed shares no tree with it, in no place.
    let other = grown(25, false, 6, 25);
    assert!(other.trees.iter().all(|t| !long.trees.contains(t)));
}

#[test]
fn what_cannot_be_grown_is_refused() {
    let x = Mat::new(3, 2, vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0]).unwrap();
    let y = vec![1.0, 2.0, 3.0];
    let o = ForestOptions::regression;
    let id = |x: Mat, y: Vec<f64>, o: ForestOptions| Growing::regression(x, y, o).err().unwrap().id;
    let row = Mat::new(1, 2, vec![1.0, 2.0]).unwrap();
    assert_eq!(
        id(row.clone(), vec![1.0], o()),
        "patworks:regression:TooFewSamples"
    );
    let holed = Mat::new(3, 2, vec![1.0, f64::NAN, 3.0, 4.0, 5.0, 6.0]).unwrap();
    assert_eq!(
        id(holed.clone(), y.clone(), o()),
        "MATLAB:validators:mustBeFinite"
    );
    for bad in [
        ForestOptions {
            num_trees: 0,
            ..o()
        },
        ForestOptions { min_leaf: 0, ..o() },
        ForestOptions {
            num_bins: Some(1),
            ..o()
        },
        ForestOptions {
            tried: Tried::Count(0),
            ..o()
        },
    ] {
        assert!(id(x.clone(), y.clone(), bad).starts_with("MATLAB:validators:"));
    }
    let model = of_response(x, y, o());
    assert_eq!(
        model.predict(&holed).unwrap_err().id,
        "MATLAB:validators:mustBeFinite"
    );
    assert_eq!(
        model.predict(&Mat::zeros(1, 3)).unwrap_err().id,
        "patworks:estimator:FeatureMismatch"
    );
    // One class, and one row, are allowed for classes, as in PATworks.
    let one = Labels::Text(vec!["a".into()]);
    let model = of_classes(row.clone(), &one, ForestOptions::classification());
    assert_eq!(model.classify(&row).unwrap().0, [0]);
    assert!(model.oob_error.is_nan());
}
