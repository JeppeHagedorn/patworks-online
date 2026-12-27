//! The third module (feature `more`): the families of methods made from
//! wave 12 on, one file each. It loads with the first call of one of them, so
//! that the start and the extras module do not grow with every family.
//! docs/ADDING_A_FAMILY.md says what a family is made of.
//!
//! Numerics that only these bindings call are in this module alone: the
//! linker drops from each module what its bindings do not reach. What the two
//! other modules reach as well (the reader of the pipeline's steps, for one)
//! is in all three, so a later family stays out of there.
//!
//! The JavaScript side of a model (web/patworks.js, `later`) calls
//! `details()`, `predict(x, rows)` and `free()` on what its part file's
//! `fit` gives, so a model's struct has the first two.

// One line per family, under its name. The names keep the places apart, so
// that families made at the same time do not meet in the same lines. (Nothing
// after the `;`: source_id.rs reads the line.)
// ---- envelope: PredictorEnvelope
mod envelope;
// ---- robust: RobustPCA, RobustPLS
mod robust;
// ---- explain: partial dependence, accumulated local effects, permutation importance, Shapley values
mod explain;
// ---- impute: PCAImputer and column steps
mod impute;
// ---- svm: SVR, SVMDA, OneClassSVM
mod svm;
// ---- projection: orthomax, RotatedPCA, RotatedPredictor, SparsePCA, KernelPCA
mod projection;
// ---- maps: TSNE, UMAP, trustworthiness
mod maps;
// ---- multiway: PARAFAC, Tucker, NPLS, MLPCA
mod multiway;
// ---- imaging: spectral similarity, target detection, streaming RX, pure pixels
mod imaging;
// ---- trees: RandomForest, GradientBoosting
mod trees;
// ---- regression: GaussianProcess, ConsistencyRegressor, PairedBarlowRegressor, bayesianCLS
mod regression;

// ---- performance: the numbers of assessMethodPerformance
mod performance;

use crate::{js_error, JsError};
use patworks_core::json::Value;
use patworks_core::{Error, Mat};

/// Row-major `x` as a matrix of `rows` rows.
fn rows_of_x(x: &[f64], rows: usize) -> Result<Mat, JsError> {
    let cols = if rows == 0 { 0 } else { x.len() / rows };
    if rows * cols != x.len() {
        return Err(js_error(Error::new(
            "patworks:arguments:Size",
            format!("{} values do not fill {rows} rows.", x.len()),
        )));
    }
    Mat::new(rows, cols, x.to_vec()).map_err(js_error)
}

fn num(x: f64) -> Value {
    Value::Number(x)
}

fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| num(*x)).collect())
}

/// A matrix as a list of its rows.
fn rows_of(m: &Mat) -> Value {
    Value::Array((0..m.rows).map(|i| numbers(m.row(i))).collect())
}

/// The text of a JSON object: what a model's `details()` gives.
fn object(members: Vec<(&str, Value)>) -> String {
    let named = members.into_iter().map(|(k, v)| (k.to_string(), v));
    Value::Object(named.collect()).to_json()
}
