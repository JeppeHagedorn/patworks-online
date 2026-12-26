//! Bindings for `patworks_core::trees`. A model is made without a tree and
//! grown by `grow(count)`, so that a page can say how far it is and stop.

use super::{num, numbers, object, rows_of_x};
use crate::{js_error, matrix_of, JsError};
use patworks_core::class_metrics::Labels;
use patworks_core::json::Value;
use patworks_core::trees::forest::{Forest, ForestOptions, Growing, Tried};
use patworks_core::trees::grow::Criterion;
use patworks_core::trees::{Tree, LEAF};
use patworks_core::Error;
use wasm_bindgen::prelude::*;

/// The options of a step (JSON, as patworks.js checked them) over `start`.
fn options(step: &str, start: ForestOptions) -> Result<ForestOptions, JsError> {
    let step = Value::parse(step).map_err(js_error)?;
    let of = |name: &str| step.get_ci(name);
    // (Infinity becomes null in JSON: no limit.)
    let whole = |name: &str| match of(name) {
        Some(Value::Number(v)) => Some(*v as usize),
        _ => None,
    };
    let flag = |name: &str| of(name).and_then(Value::as_bool).unwrap_or(false);
    Ok(ForestOptions {
        num_trees: whole("numTrees").unwrap_or(start.num_trees),
        tried: match of("numPredictorsToSample") {
            Some(Value::Number(v)) => Tried::Count(*v as usize),
            Some(Value::String(all)) if all == "all" => Tried::All,
            _ => Tried::Auto,
        },
        criterion: match of("splitCriterion").and_then(Value::as_str) {
            Some("entropy") => Criterion::Entropy,
            _ => start.criterion,
        },
        min_leaf: whole("minLeafSize").unwrap_or(start.min_leaf),
        max_depth: whole("maxDepth"),
        max_splits: whole("maxNumSplits"),
        num_bins: whole("numBins"),
        bootstrap: flag("bootstrap"),
        permutation_importance: flag("permutationImportance"),
        seed: whole("seed").map_or(start.seed, |s| s as u32),
    })
}

/// A forest: `growing` until its last tree is grown, then `grown`.
struct Planted {
    total: usize,
    growing: Option<Growing>,
    grown: Option<Forest>,
}

impl Planted {
    fn new(growing: Growing) -> Planted {
        Planted {
            total: growing.num_trees(),
            growing: Some(growing),
            grown: None,
        }
    }

    fn grow(&mut self, count: usize) -> usize {
        let done = self.growing.as_mut().map_or(self.total, |g| g.grow(count));
        if done == self.total {
            if let Some(growing) = self.growing.take() {
                self.grown = Some(growing.finish());
            }
        }
        done
    }

    fn forest(&self) -> Result<&Forest, JsError> {
        self.grown.as_ref().ok_or_else(|| {
            js_error(Error::new(
                "patworks:estimator:NotFitted",
                "The trees of this forest are not all grown.",
            ))
        })
    }

    /// What both kinds learned; `rows`: their own names for what they say of the rows.
    fn details(&self, rows: Vec<(&'static str, Value)>) -> Result<String, JsError> {
        let forest = self.forest()?;
        let mut members = vec![
            ("numTrees", num(self.total as f64)),
            (
                "numPredictorsSampled",
                num(forest.num_predictors_sampled as f64),
            ),
            ("numOutOfBag", num(forest.num_out_of_bag as f64)),
            ("oobError", num(forest.oob_error)),
        ];
        members.extend(rows);
        members.push(("impurityImportance", numbers(&forest.impurity_importance)));
        let shuffled = forest.permutation_importance.as_deref();
        members.push((
            "oobPermutationImportance",
            shuffled.map_or(Value::Null, numbers),
        ));
        Ok(object(members))
    }
}

/// One tree as JSON; `variable` is -1 in a leaf.
fn tree_json(tree: &Tree) -> String {
    let places = |v: &[u32]| Value::Array(v.iter().map(|k| num(f64::from(*k))).collect());
    let variable = tree.variable.iter().map(|v| match *v {
        LEAF => num(-1.0),
        v => num(f64::from(v)),
    });
    object(vec![
        ("variable", Value::Array(variable.collect())),
        ("threshold", numbers(&tree.threshold)),
        ("left", places(&tree.left)),
        ("right", places(&tree.right)),
        ("value", numbers(&tree.value)),
        ("numSamples", places(&tree.num_samples)),
        ("gain", numbers(&tree.gain)),
        ("depth", places(&tree.depth)),
    ])
}

/// What both structs have beside fitting and predicting.
macro_rules! forest_methods {
    ($model:ident) => {
        #[wasm_bindgen]
        impl $model {
            /// How many trees there will be.
            #[wasm_bindgen(getter)]
            pub fn total(&self) -> usize {
                self.planted.total
            }

            /// Grow up to `count` trees more; how many there are then.
            pub fn grow(&mut self, count: usize) -> usize {
                self.planted.grow(count)
            }

            /// Tree `k`, from 0, as JSON.
            pub fn tree(&self, k: usize) -> Result<String, JsError> {
                Ok(tree_json(&self.planted.forest()?.trees[k]))
            }

            /// How often each tree drew each calibration row, tree after tree.
            #[wasm_bindgen(js_name = inBag)]
            pub fn in_bag(&self) -> Result<Vec<u16>, JsError> {
                Ok(self.planted.forest()?.in_bag.clone())
            }

            /// The cuts of every variable, one variable after the other.
            #[wasm_bindgen(js_name = binEdges)]
            pub fn bin_edges(&self) -> Result<Vec<f64>, JsError> {
                Ok(self.planted.forest()?.bin_edges.clone())
            }
        }
    };
}

/// A random forest for a response.
#[wasm_bindgen]
pub struct ForestRegressor {
    planted: Planted,
}

forest_methods!(ForestRegressor);

#[wasm_bindgen]
impl ForestRegressor {
    /// The start of a forest on rows x cols spectra and one response.
    pub fn plant(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        step: &str,
    ) -> Result<ForestRegressor, JsError> {
        let options = options(step, ForestOptions::regression())?;
        Growing::regression(matrix_of(x, rows, cols)?, y.to_vec(), options)
            .map(|growing| ForestRegressor {
                planted: Planted::new(growing),
            })
            .map_err(js_error)
    }

    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let said = self.planted.forest()?.predict(&rows_of_x(x, rows)?);
        Ok(said.map_err(js_error)?.data)
    }

    /// The standard deviation of the trees' predictions of every row.
    #[wasm_bindgen(js_name = treeStd)]
    pub fn tree_std(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        self.planted
            .forest()?
            .tree_std(&rows_of_x(x, rows)?)
            .map_err(js_error)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> Result<String, JsError> {
        let forest = self.planted.forest()?;
        self.planted.details(vec![
            ("oobR2", num(forest.oob_r2)),
            ("oobPredictions", numbers(&forest.oob_values)),
        ])
    }
}

/// A random forest for classes.
#[wasm_bindgen]
pub struct ForestClassifier {
    planted: Planted,
    classes: Labels,
}

forest_methods!(ForestClassifier);

#[wasm_bindgen]
impl ForestClassifier {
    /// The start of a forest on rows x cols spectra and their `labels` (JSON).
    pub fn plant(
        x: &[f64],
        labels: &str,
        rows: f64,
        cols: f64,
        step: &str,
    ) -> Result<ForestClassifier, JsError> {
        let options = options(step, ForestOptions::classification())?;
        let labels = Value::parse(labels)
            .and_then(|v| Labels::from_json(&v))
            .map_err(js_error)?;
        let (classes, growing) =
            Growing::classification(matrix_of(x, rows, cols)?, &labels, options)
                .map_err(js_error)?;
        Ok(ForestClassifier {
            planted: Planted::new(growing),
            classes,
        })
    }

    /// The classes in order, as JSON.
    #[wasm_bindgen(getter)]
    pub fn classes(&self) -> String {
        self.classes.to_json().to_json()
    }

    /// The most probable class of every row (its place), and the mean class
    /// shares of the trees, row by row.
    pub fn classify(&self, x: &[f64], rows: usize) -> Result<String, JsError> {
        let (places, shares) = self
            .planted
            .forest()?
            .classify(&rows_of_x(x, rows)?)
            .map_err(js_error)?;
        let places = places.into_iter().map(|k| num(k as f64)).collect();
        Ok(object(vec![
            ("labels", Value::Array(places)),
            ("probabilities", numbers(&shares.data)),
        ]))
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> Result<String, JsError> {
        let forest = self.planted.forest()?;
        let class = |k: &Option<usize>| k.map_or(Value::Null, |k| num(k as f64));
        self.planted.details(vec![
            ("oobProbabilities", numbers(&forest.oob_values)),
            (
                "oobClassIndex",
                Value::Array(forest.oob_class.iter().map(class).collect()),
            ),
        ])
    }
}
