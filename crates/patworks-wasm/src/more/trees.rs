//! Bindings for `patworks_core::trees`. A model is made without a tree and
//! grown by `grow(count)`, so that a page can say how far it is and stop.

use super::{num, numbers, object, rows_of_x};
use crate::{js_error, matrix_of, JsError};
use patworks_core::class_metrics::Labels;
use patworks_core::json::Value;
use patworks_core::trees::boosting::{self, Boosted, BoostingOptions};
use patworks_core::trees::forest::{Forest, ForestOptions, Growing, Tried};
use patworks_core::trees::grow::Criterion;
use patworks_core::trees::{Tree, LEAF};
use patworks_core::Error;
use wasm_bindgen::prelude::*;

/// A step's options as JSON, as patworks.js checked them.
struct Step(Value);

impl Step {
    fn of(step: &str) -> Result<Step, JsError> {
        Value::parse(step).map(Step).map_err(js_error)
    }

    fn number(&self, name: &str) -> Option<f64> {
        match self.0.get_ci(name) {
            Some(Value::Number(v)) => Some(*v),
            _ => None,
        }
    }

    /// (Infinity becomes null in JSON: no limit.)
    fn whole(&self, name: &str) -> Option<usize> {
        self.number(name).map(|v| v as usize)
    }

    fn tried(&self) -> Tried {
        match self.0.get_ci("numPredictorsToSample") {
            Some(Value::Number(v)) => Tried::Count(*v as usize),
            Some(Value::String(all)) if all == "all" => Tried::All,
            _ => Tried::Auto,
        }
    }
}

/// The options of a forest over `start`.
fn options(step: &str, start: ForestOptions) -> Result<ForestOptions, JsError> {
    let step = Step::of(step)?;
    let whole = |name: &str| step.whole(name);
    let of = |name: &str| step.0.get_ci(name);
    let flag = |name: &str| of(name).and_then(Value::as_bool).unwrap_or(false);
    Ok(ForestOptions {
        num_trees: whole("numTrees").unwrap_or(start.num_trees),
        tried: step.tried(),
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

/// The options of boosting.
fn boosting_options(step: &str) -> Result<BoostingOptions, JsError> {
    let (step, start) = (Step::of(step)?, BoostingOptions::default());
    let whole = |name: &str| step.whole(name);
    let share = |name: &str, other: f64| step.number(name).unwrap_or(other);
    Ok(BoostingOptions {
        num_trees: whole("numTrees").unwrap_or(start.num_trees),
        learning_rate: share("learningRate", start.learning_rate),
        max_depth: whole("maxDepth"),
        min_leaf: whole("minLeafSize").unwrap_or(start.min_leaf),
        max_splits: whole("maxNumSplits"),
        tried: step.tried(),
        subsample: share("subsample", start.subsample),
        num_bins: whole("numBins"),
        validation_fraction: share("validationFraction", start.validation_fraction),
        patience: whole("numIterationsNoChange").unwrap_or(start.patience),
        seed: whole("seed").map_or(start.seed, |s| s as u32),
    })
}

/// Trees that are made a few at a time, and the model they are in the end.
trait Grows {
    type Model;
    fn num_trees(&self) -> usize;
    fn grow(&mut self, count: usize) -> usize;
    fn finish(self) -> Self::Model;
}

macro_rules! grows {
    ($growing:ty, $model:ty) => {
        impl Grows for $growing {
            type Model = $model;
            fn num_trees(&self) -> usize {
                self.num_trees()
            }
            fn grow(&mut self, count: usize) -> usize {
                self.grow(count)
            }
            fn finish(self) -> $model {
                self.finish()
            }
        }
    };
}
grows!(Growing, Forest);
grows!(boosting::Growing, Boosted);

/// A model: `growing` until its last tree is grown, then `grown`.
struct Planted<G: Grows> {
    total: usize,
    growing: Option<G>,
    grown: Option<G::Model>,
}

impl<G: Grows> Planted<G> {
    fn new(growing: G) -> Planted<G> {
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

    fn model(&self) -> Result<&G::Model, JsError> {
        self.grown.as_ref().ok_or_else(|| {
            js_error(Error::new(
                "patworks:estimator:NotFitted",
                "The trees of this model are not all grown.",
            ))
        })
    }
}

impl Planted<Growing> {
    /// What both kinds learned; `rows`: their own names for what they say of the rows.
    fn details(&self, rows: Vec<(&'static str, Value)>) -> Result<String, JsError> {
        let forest = self.model()?;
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

/// Labels from JSON.
fn labels_of(labels: &str) -> Result<Labels, JsError> {
    Value::parse(labels)
        .and_then(|v| Labels::from_json(&v))
        .map_err(js_error)
}

fn counts(v: Vec<usize>) -> Value {
    Value::Array(v.into_iter().map(|k| num(k as f64)).collect())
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

/// What every struct has beside fitting and predicting.
macro_rules! tree_methods {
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
                Ok(tree_json(&self.planted.model()?.trees[k]))
            }

            /// The cuts of every variable, one variable after the other.
            #[wasm_bindgen(js_name = binEdges)]
            pub fn bin_edges(&self) -> Result<Vec<f64>, JsError> {
                Ok(self.planted.model()?.bin_edges.clone())
            }
        }
    };
}

/// A random forest for a response.
#[wasm_bindgen]
pub struct ForestRegressor {
    planted: Planted<Growing>,
}

tree_methods!(ForestRegressor);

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
        let said = self.planted.model()?.predict(&rows_of_x(x, rows)?);
        Ok(said.map_err(js_error)?.data)
    }

    /// How often each tree drew each calibration row, tree after tree.
    #[wasm_bindgen(js_name = inBag)]
    pub fn in_bag(&self) -> Result<Vec<u16>, JsError> {
        Ok(self.planted.model()?.in_bag.clone())
    }

    /// The standard deviation of the trees' predictions of every row.
    #[wasm_bindgen(js_name = treeStd)]
    pub fn tree_std(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        self.planted
            .model()?
            .tree_std(&rows_of_x(x, rows)?)
            .map_err(js_error)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> Result<String, JsError> {
        let forest = self.planted.model()?;
        self.planted.details(vec![
            ("oobR2", num(forest.oob_r2)),
            ("oobPredictions", numbers(&forest.oob_values)),
        ])
    }
}

/// A random forest for classes.
#[wasm_bindgen]
pub struct ForestClassifier {
    planted: Planted<Growing>,
    classes: Labels,
}

tree_methods!(ForestClassifier);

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
        let labels = labels_of(labels)?;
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

    /// How often each tree drew each calibration row, tree after tree.
    #[wasm_bindgen(js_name = inBag)]
    pub fn in_bag(&self) -> Result<Vec<u16>, JsError> {
        Ok(self.planted.model()?.in_bag.clone())
    }

    /// The most probable class of every row (its place), and the mean class
    /// shares of the trees, row by row.
    pub fn classify(&self, x: &[f64], rows: usize) -> Result<String, JsError> {
        let (places, shares) = self
            .planted
            .model()?
            .classify(&rows_of_x(x, rows)?)
            .map_err(js_error)?;
        Ok(object(vec![
            ("labels", counts(places)),
            ("probabilities", numbers(&shares.data)),
        ]))
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> Result<String, JsError> {
        let forest = self.planted.model()?;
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

/// What boosting learned; `initial`: PATworks' name for what it starts from.
fn boosted_details(
    planted: &Planted<boosting::Growing>,
    initial: (&'static str, Value),
) -> Result<String, JsError> {
    let model = planted.model()?;
    let held = model.validation_rows.iter().map(|h| usize::from(*h));
    Ok(object(vec![
        initial,
        ("numTreesFitted", num(model.num_trees_fitted as f64)),
        ("trainLoss", numbers(&model.train_loss)),
        ("validationLoss", numbers(&model.validation_loss)),
        ("validationRows", counts(held.collect())),
        ("impurityImportance", numbers(&model.impurity_importance)),
    ]))
}

/// Gradient boosting for a response.
#[wasm_bindgen]
pub struct BoostingRegressor {
    planted: Planted<boosting::Growing>,
}

tree_methods!(BoostingRegressor);

#[wasm_bindgen]
impl BoostingRegressor {
    /// The start of a model of rows x cols spectra and one response.
    pub fn plant(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        step: &str,
    ) -> Result<BoostingRegressor, JsError> {
        let (x, options) = (matrix_of(x, rows, cols)?, boosting_options(step)?);
        boosting::Growing::regression(x, y.to_vec(), options)
            .map(|growing| BoostingRegressor {
                planted: Planted::new(growing),
            })
            .map_err(js_error)
    }

    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let model = self.planted.model()?;
        model.predict(&rows_of_x(x, rows)?).map_err(js_error)
    }

    /// The predictions after every stage, one stage after the other.
    #[wasm_bindgen(js_name = predictStages)]
    pub fn predict_stages(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let model = self.planted.model()?;
        model.predict_stages(&rows_of_x(x, rows)?).map_err(js_error)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> Result<String, JsError> {
        let mean = self.planted.model()?.initial[0];
        boosted_details(&self.planted, ("initialPrediction", num(mean)))
    }
}

/// Gradient boosting for classes.
#[wasm_bindgen]
pub struct BoostingClassifier {
    planted: Planted<boosting::Growing>,
    classes: Labels,
}

tree_methods!(BoostingClassifier);

#[wasm_bindgen]
impl BoostingClassifier {
    /// The start of a model of rows x cols spectra and their `labels` (JSON).
    pub fn plant(
        x: &[f64],
        labels: &str,
        rows: f64,
        cols: f64,
        step: &str,
    ) -> Result<BoostingClassifier, JsError> {
        let (x, options) = (matrix_of(x, rows, cols)?, boosting_options(step)?);
        let (classes, growing) =
            boosting::Growing::classification(x, &labels_of(labels)?, options).map_err(js_error)?;
        Ok(BoostingClassifier {
            planted: Planted::new(growing),
            classes,
        })
    }

    /// The classes in order, as JSON.
    #[wasm_bindgen(getter)]
    pub fn classes(&self) -> String {
        self.classes.to_json().to_json()
    }

    /// The most probable class of every row (its place), the probabilities and
    /// the scores that they are the softmax of, row by row.
    pub fn classify(&self, x: &[f64], rows: usize) -> Result<String, JsError> {
        let model = self.planted.model()?;
        let (places, shares, scores) = model.classify(&rows_of_x(x, rows)?).map_err(js_error)?;
        Ok(object(vec![
            ("labels", counts(places)),
            ("probabilities", numbers(&shares)),
            ("decision", numbers(&scores)),
            ("decisionColumns", num(model.initial.len() as f64)),
        ]))
    }

    /// The probabilities after every stage, one stage after the other.
    #[wasm_bindgen(js_name = predictStages)]
    pub fn predict_stages(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let model = self.planted.model()?;
        model
            .classify_stages(&rows_of_x(x, rows)?)
            .map_err(js_error)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> Result<String, JsError> {
        let initial = numbers(&self.planted.model()?.initial);
        boosted_details(&self.planted, ("initialScores", initial))
    }
}
