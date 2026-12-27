//! Gradient boosting against an independent calculation in Python
//! (`boosting_reference.json`, tools/make_boosting_reference.py), every tree of
//! every stage: with trees from the definition of CART where one split is best
//! at every node (scikit-learn's boosting gives the same there); with equal
//! splits by the rule of PATworks' source; and with the draws of the port. The
//! statements of PATworks' own tests are in tools/check_trees.mjs.
//!
//! Splits, thresholds and row counts must be equal; numbers agree within 1e-9 of
//! the largest (observed: 6e-15 and below).

mod common;

use common::{exact, flat, matrix, max_abs_diff, number};
use patworks_core::class_metrics::Labels;
use patworks_core::trees::boosting::{Boosted, BoostingOptions, Growing};
use patworks_core::trees::forest::Tried;
use patworks_core::trees::{rounded, Tree, LEAF};
use patworks_core::Mat;
use serde_json::Value;

fn count(value: &Value) -> Option<usize> {
    value.as_u64().map(|v| v as usize)
}

fn within(name: &str, actual: &[f64], expected: &[f64]) {
    let scale = expected.iter().fold(1.0f64, |m, v| m.max(v.abs()));
    let off = max_abs_diff(actual, expected);
    assert!(off <= 1e-9 * scale, "{name}: off by {off:e} of {scale:e}");
}

fn options(given: &Value) -> BoostingOptions {
    let start = BoostingOptions::default();
    let share = |name: &str, other: f64| given[name].as_f64().unwrap_or(other);
    let of = |name: &str, other: usize| count(&given[name]).unwrap_or(other);
    BoostingOptions {
        num_trees: of("numTrees", start.num_trees),
        learning_rate: share("rate", start.learning_rate),
        max_depth: match given.get("maxDepth") {
            Some(depth) => count(depth),
            None => start.max_depth,
        },
        min_leaf: of("minLeaf", start.min_leaf),
        max_splits: count(&given["maxSplits"]),
        tried: count(&given["mtry"]).map_or(start.tried, Tried::Count),
        subsample: share("subsample", start.subsample),
        num_bins: count(&given["numBins"]).or(start.num_bins),
        validation_fraction: share("validation", start.validation_fraction),
        patience: of("patience", start.patience),
        seed: of("seed", start.seed as usize) as u32,
    }
}

fn growing(case: &Value, x: Mat, o: BoostingOptions) -> Growing {
    let target = flat(&case["target"]);
    if case["classes"] == 0 {
        Growing::regression(x, target, o).unwrap()
    } else {
        Growing::classification(x, &Labels::Numeric(target), o)
            .unwrap()
            .1
    }
}

fn spectra(case: &Value) -> (Mat, Mat) {
    if case["data"] == "beer" {
        let beer = exact("../../web/data/beer.json");
        (
            matrix(&beer["calibration"]["X"]),
            matrix(&beer["test"]["X"]),
        )
    } else {
        (matrix(&case["X"]), matrix(&case["new"]))
    }
}

/// A tree against nodes `[variable, threshold, left, right, value, rows, gain, depth]`.
fn same_tree(name: &str, tree: &Tree, nodes: &Value) {
    let nodes: Vec<Vec<f64>> = nodes.as_array().unwrap().iter().map(flat).collect();
    let ours = (0..tree.len()).map(|k| {
        let variable = match tree.variable[k] {
            LEAF => -1.0,
            j => f64::from(j),
        };
        let whole = [
            tree.left[k],
            tree.right[k],
            tree.num_samples[k],
            tree.depth[k],
        ];
        let [left, right, rows, depth] = whole.map(f64::from);
        [variable, tree.threshold[k], left, right, rows, depth]
    });
    let ours: Vec<_> = ours.collect();
    let theirs = nodes.iter().map(|n| [n[0], n[1], n[2], n[3], n[5], n[7]]);
    assert_eq!(ours, theirs.collect::<Vec<_>>(), "{name}: splits");
    let of = |k: usize| nodes.iter().map(|n| n[k]).collect::<Vec<f64>>();
    within(name, &tree.gain, &of(6));
    // (What a node that is split would say is of no use for classes: 0 here and there.)
    within(name, &tree.value, &of(4));
}

#[test]
fn every_stage_is_that_of_the_calculation_in_python() {
    let reference = exact("tests/fixtures/boosting_reference.json");
    for case in reference["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, new) = spectra(case);
        let model: Boosted = growing(case, x, options(&case["options"])).finish();
        let of = |key: &str| flat(&case[key]);
        let held: Vec<f64> = model
            .validation_rows
            .iter()
            .map(|h| f64::from(u8::from(*h)))
            .collect();
        assert_eq!(held, of("validationRows"), "{name}: rows held out");
        assert_eq!(Some(model.num_bins), count(&case["numBins"]), "{name}");
        within(name, &model.initial, &of("initial"));
        let stages = case["trees"].as_array().unwrap();
        assert_eq!(model.num_trees_fitted, stages.len(), "{name}: stages");
        let trees = stages.iter().flat_map(|s| s.as_array().unwrap());
        assert_eq!(model.trees.len(), stages.len() * model.width());
        for (k, (tree, nodes)) in model.trees.iter().zip(trees).enumerate() {
            let place = (k / model.width() + 1, k % model.width());
            same_tree(&format!("{name}, tree {place:?}"), tree, nodes);
        }
        within(name, &model.train_loss, &of("trainLoss"));
        within(name, &model.validation_loss, &of("validationLoss"));
        within(name, &model.impurity_importance, &of("impurityImportance"));
        let expected = of("stages");
        let last = &expected[expected.len() - expected.len() / stages.len()..];
        if case["classes"] == 0 {
            within(name, &model.predict_stages(&new).unwrap(), &expected);
            within(name, &model.predict(&new).unwrap(), last);
        } else {
            within(name, &model.classify_stages(&new).unwrap(), &expected);
            within(name, &model.classify(&new).unwrap().1, last);
        }
    }
}

#[test]
fn exp_and_ln_are_the_nearest_doubles() {
    let of = &exact("tests/fixtures/boosting_reference.json")["rounded"];
    for (x, e) in flat(&of["x"]).into_iter().zip(flat(&of["exp"])) {
        assert_eq!(rounded::exp(x), e, "exp({x})");
    }
    for (u, l) in flat(&of["u"]).into_iter().zip(flat(&of["ln"])) {
        assert_eq!(rounded::ln(u), l, "ln({u})");
    }
}

/// A fit made one stage at a time is the fit made at once, and says NumTrees when it is over.
#[test]
fn stages_can_be_asked_for_one_at_a_time() {
    let reference = exact("tests/fixtures/boosting_reference.json");
    let named = |name: &str| {
        let mut cases = reference["cases"].as_array().unwrap().iter();
        cases.find(|c| c["name"] == name).unwrap()
    };
    let case = named("classes, held-out rows end it");
    let o = options(&case["options"]);
    let mut slowly = growing(case, spectra(case).0, o.clone());
    let mut done = Vec::new();
    while done.last() != Some(&200) {
        done.push(slowly.grow(1));
    }
    let run = case["trainLoss"].as_array().unwrap().len();
    assert_eq!(done.len(), run);
    assert_eq!(done[..run - 1], (1..run).collect::<Vec<_>>());
    let (slowly, at_once) = (slowly.finish(), growing(case, spectra(case).0, o).finish());
    assert_eq!(slowly.trees, at_once.trees);
    assert_eq!(slowly.validation_loss, at_once.validation_loss);
}

#[test]
fn what_cannot_be_boosted_is_refused() {
    let x = Mat::new(4, 1, vec![1.0, 2.0, 3.0, 4.0]).unwrap();
    let y = vec![1.0, 2.0, 3.0, 5.0];
    let o = BoostingOptions::default;
    let id = |x: &Mat, y: &[f64], o: BoostingOptions| {
        let made = Growing::regression(x.clone(), y.to_vec(), o);
        made.err().unwrap().id
    };
    let one = Mat::new(1, 1, vec![1.0]).unwrap();
    assert_eq!(id(&one, &[1.0], o()), "patworks:regression:TooFewSamples");
    for validation_fraction in [0.1, 0.7, 0.99] {
        let o = BoostingOptions {
            validation_fraction,
            ..o()
        };
        assert_eq!(id(&x, &y, o), "patworks:regression:ValidationFraction");
    }
    let bad = |change: fn(&mut BoostingOptions)| {
        let mut o = o();
        change(&mut o);
        o
    };
    for bad in [
        bad(|o| o.num_trees = 0),
        bad(|o| o.max_depth = Some(0)),
        bad(|o| o.max_splits = Some(0)),
        bad(|o| o.min_leaf = 0),
        bad(|o| o.patience = 0),
        bad(|o| o.tried = Tried::Count(0)),
        bad(|o| o.num_bins = Some(1)),
        bad(|o| o.learning_rate = 0.0),
        bad(|o| o.learning_rate = 1.5),
        bad(|o| o.subsample = 0.0),
        bad(|o| o.subsample = f64::NAN),
        bad(|o| o.validation_fraction = 1.0),
        bad(|o| o.validation_fraction = -0.1),
    ] {
        assert!(id(&x, &y, bad).starts_with("MATLAB:validators:"));
    }
    let classes = |labels: &[f64], validation_fraction: f64| {
        let o = BoostingOptions {
            validation_fraction,
            ..o()
        };
        Growing::classification(x.clone(), &Labels::Numeric(labels.to_vec()), o)
            .err()
            .map(|e| e.id)
    };
    assert_eq!(
        classes(&[1.0; 4], 0.0),
        Some("patworks:classification:TooFewClasses")
    );
    assert_eq!(
        classes(&[1.0; 3], 0.0),
        Some("patworks:classification:InvalidLabels")
    );
    assert_eq!(
        classes(&[1.0, 1.0, 2.0, 2.0], 0.1),
        Some("patworks:classification:ValidationFraction")
    );
    assert_eq!(classes(&[1.0, 1.0, 2.0, 2.0], 0.5), None);
    let model = Growing::regression(x, y, o()).unwrap().finish();
    let wide = model.predict(&Mat::zeros(1, 3)).unwrap_err();
    assert_eq!(wide.id, "patworks:estimator:FeatureMismatch");
    let hole = Mat::new(1, 1, vec![number(&Value::Null)]).unwrap();
    let hole = model.predict(&hole).unwrap_err();
    assert_eq!(hole.id, "MATLAB:validators:mustBeFinite");
}
