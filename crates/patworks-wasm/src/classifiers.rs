//! Bindings for SIMCA (`core::simca`), k nearest neighbours
//! (`core::knn`, classification and regression) and discriminant analysis
//! (`core::discriminant`). Class labels cross as JSON lists of numbers or of
//! strings; predicted classes come back as indices into the model's sorted
//! classes, which cross as JSON. Matrices are flat row-major arrays.

use crate::{js_error, matrix_of, whole, JsError};
use patworks_core as core;
use patworks_core::class_metrics::Labels;
use patworks_core::json::Value;
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

fn labels(json: &str) -> Result<Labels, JsError> {
    Value::parse(json)
        .and_then(|v| Labels::from_json(&v))
        .map_err(js_error)
}

fn indices(v: &[usize]) -> Vec<u32> {
    v.iter().map(|i| *i as u32).collect()
}

fn num(x: f64) -> Value {
    Value::Number(x)
}

fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| num(*x)).collect())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

/// A number in [0, 1] (Pooling, Regularization), as MATLAB's validators.
fn unit_interval(name: &str, value: f64) -> Result<f64, JsError> {
    if value.is_finite() && (0.0..=1.0).contains(&value) {
        Ok(value)
    } else {
        Err(js_error(core::Error::new(
            "MATLAB:validators:mustBeLessThanOrEqual",
            format!("{name} must be a number from 0 to 1; got {value}."),
        )))
    }
}

// ------------------------------------------------------------------ SIMCA

/// Fitted SIMCA classifier. Port of `patworks.classification.SIMCA`.
#[wasm_bindgen]
pub struct SimcaModel(pub(crate) core::simca::Simca);

/// Diagnostics of rows against a SIMCA model (`diagnostics`): every matrix
/// rows x classes, row-major.
#[wasm_bindgen]
pub struct SimcaOutput(core::simca::SimcaDiagnostics);

#[wasm_bindgen]
impl SimcaModel {
    /// Fit one PCA per class. `components`: one count, or one per sorted
    /// class; `rule`: "both", "q", "t2" or "combined".
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        labels_json: &str,
        components: &[f64],
        scale: bool,
        confidence: f64,
        rule: &str,
    ) -> Result<SimcaModel, JsError> {
        let num_components = components
            .iter()
            .map(|c| whole("NumComponents", *c, 1))
            .collect::<Result<Vec<_>, _>>()?;
        let options = core::simca::SimcaOptions {
            num_components,
            scale,
            confidence,
            rule: core::simca::Rule::parse(rule).map_err(js_error)?,
        };
        core::simca::Simca::fit(&matrix_of(x, rows, cols)?, &labels(labels_json)?, &options)
            .map(SimcaModel)
            .map_err(js_error)
    }

    /// The sorted classes as a JSON list.
    #[wasm_bindgen(getter)]
    pub fn classes(&self) -> String {
        self.0.classes.to_json().to_json()
    }

    /// The class models as JSON: one object per class with numComponents,
    /// requestedComponents, numericalRank, numSamples, qLimit, t2Limit,
    /// qLimitMethod, mean, scale, eigenvalues, loadings (p x A, row-major),
    /// xScores (n_k x A, row-major) and trainingQ.
    #[wasm_bindgen(getter)]
    pub fn models(&self) -> String {
        let models = self
            .0
            .models
            .iter()
            .map(|m| {
                object(vec![
                    ("numComponents", num(m.num_components as f64)),
                    ("requestedComponents", num(m.requested_components as f64)),
                    ("numericalRank", num(m.numerical_rank as f64)),
                    ("numSamples", num(m.num_samples as f64)),
                    ("qLimit", num(m.q_limit)),
                    ("t2Limit", num(m.t2_limit)),
                    ("qLimitMethod", Value::String(m.q_limit_method.into())),
                    ("mean", numbers(&m.mean)),
                    ("scale", numbers(&m.scale)),
                    ("eigenvalues", numbers(&m.eigenvalues)),
                    ("loadings", numbers(&m.loadings.data)),
                    ("xScores", numbers(&m.x_scores.data)),
                    ("trainingQ", numbers(&m.training_q)),
                ])
            })
            .collect();
        Value::Array(models).to_json()
    }

    /// Q, T², their reduced forms, membership and the nearest class of rows.
    pub fn diagnostics(&self, x: &[f64], rows: f64) -> Result<SimcaOutput, JsError> {
        let x = matrix_of(x, rows, self.0.num_features as f64)?;
        self.0.diagnostics(&x).map(SimcaOutput).map_err(js_error)
    }
}

#[wasm_bindgen]
impl SimcaOutput {
    #[wasm_bindgen(getter)]
    pub fn q(&self) -> Vec<f64> {
        self.0.q.data.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn t2(&self) -> Vec<f64> {
        self.0.t2.data.clone()
    }

    #[wasm_bindgen(getter, js_name = reducedQ)]
    pub fn reduced_q(&self) -> Vec<f64> {
        self.0.reduced_q.data.clone()
    }

    #[wasm_bindgen(getter, js_name = reducedT2)]
    pub fn reduced_t2(&self) -> Vec<f64> {
        self.0.reduced_t2.data.clone()
    }

    #[wasm_bindgen(getter, js_name = qLimits)]
    pub fn q_limits(&self) -> Vec<f64> {
        self.0.q_limits.clone()
    }

    #[wasm_bindgen(getter, js_name = t2Limits)]
    pub fn t2_limits(&self) -> Vec<f64> {
        self.0.t2_limits.clone()
    }

    /// Rows x classes, 1 where the class model accepts the row.
    #[wasm_bindgen(getter)]
    pub fn membership(&self) -> Vec<u8> {
        self.0.membership.iter().map(|m| *m as u8).collect()
    }

    /// The nearest class of every row (index into the classes).
    #[wasm_bindgen(getter)]
    pub fn nearest(&self) -> Vec<u32> {
        indices(&self.0.nearest)
    }

    /// The strict label: the one accepting class, or -1 (no class or several).
    #[wasm_bindgen(getter)]
    pub fn strict(&self) -> Vec<i32> {
        self.0
            .strict()
            .iter()
            .map(|s| s.map_or(-1, |k| k as i32))
            .collect()
    }
}

// ------------------------------------------------------------------ k-NN

fn knn_options(
    neighbors: f64,
    distance: &str,
    weight: &str,
    scale: bool,
    regularization: f64,
) -> Result<core::knn::KnnOptions, JsError> {
    Ok(core::knn::KnnOptions {
        num_neighbors: whole("NumNeighbors", neighbors, 1)?,
        distance: core::knn::Distance::parse(distance).map_err(js_error)?,
        weight: core::knn::DistanceWeight::parse(weight).map_err(js_error)?,
        scale,
        regularization: unit_interval("Regularization", regularization)?,
    })
}

/// Neighbours of rows: `index` (rows x k, 0-based calibration rows, nearest
/// first) and `distance`.
#[wasm_bindgen]
pub struct KnnNeighbors(core::knn::Neighbors);

#[wasm_bindgen]
impl KnnNeighbors {
    #[wasm_bindgen(getter)]
    pub fn k(&self) -> usize {
        self.0.k
    }

    #[wasm_bindgen(getter)]
    pub fn index(&self) -> Vec<u32> {
        indices(&self.0.index)
    }

    #[wasm_bindgen(getter)]
    pub fn distance(&self) -> Vec<f64> {
        self.0.distance.clone()
    }
}

/// Fitted k-NN classifier. Port of `patworks.classification.KNN`.
#[wasm_bindgen]
pub struct KnnModel(core::knn::KnnClassifier);

#[wasm_bindgen]
impl KnnModel {
    /// Store the calibration rows in the distance space. `distance`:
    /// "euclidean", "cosine" or "mahalanobis"; `weight`: "equal", "inverse"
    /// or "squaredinverse".
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        labels_json: &str,
        neighbors: f64,
        distance: &str,
        weight: &str,
        scale: bool,
        regularization: f64,
    ) -> Result<KnnModel, JsError> {
        let options = knn_options(neighbors, distance, weight, scale, regularization)?;
        core::knn::KnnClassifier::fit(&matrix_of(x, rows, cols)?, &labels(labels_json)?, &options)
            .map(KnnModel)
            .map_err(js_error)
    }

    #[wasm_bindgen(getter)]
    pub fn classes(&self) -> String {
        self.0.classes.to_json().to_json()
    }

    #[wasm_bindgen(getter, js_name = appliedRegularization)]
    pub fn applied_regularization(&self) -> f64 {
        self.0.space.applied_regularization
    }

    /// The class of every row (index into `classes`).
    pub fn predict(&self, x: &[f64], rows: f64) -> Result<Vec<u32>, JsError> {
        let x = self.input(x, rows)?;
        self.0
            .predict_indices(&x)
            .map(|v| indices(&v))
            .map_err(js_error)
    }

    /// Rows x classes weighted vote shares.
    #[wasm_bindgen(js_name = predictProba)]
    pub fn predict_proba(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = self.input(x, rows)?;
        self.0.predict_proba(&x).map(|m| m.data).map_err(js_error)
    }

    #[wasm_bindgen(js_name = findNeighbors)]
    pub fn find_neighbors(&self, x: &[f64], rows: f64) -> Result<KnnNeighbors, JsError> {
        let x = self.input(x, rows)?;
        self.0
            .find_neighbors(&x)
            .map(KnnNeighbors)
            .map_err(js_error)
    }

    /// Labels and vote shares from one neighbour search.
    pub fn classify(&self, x: &[f64], rows: f64) -> Result<ClassOutput, JsError> {
        let x = self.input(x, rows)?;
        let (labels, proba) = self.0.classify(&x).map_err(js_error)?;
        Ok(ClassOutput {
            labels: indices(&labels),
            probabilities: proba.data,
            decision: Vec::new(),
            distances: Vec::new(),
        })
    }

    fn input(&self, x: &[f64], rows: f64) -> Result<Mat, JsError> {
        matrix_of(x, rows, self.0.num_features as f64)
    }
}

/// One prediction pass of k-NN or discriminant analysis: `labels` (indices
/// into the classes), `probabilities` (rows x classes), and for discriminant
/// analysis `decision` (log posterior up to a constant) and `distances`
/// (squared Mahalanobis), rows x classes.
#[wasm_bindgen]
pub struct ClassOutput {
    labels: Vec<u32>,
    probabilities: Vec<f64>,
    decision: Vec<f64>,
    distances: Vec<f64>,
}

#[wasm_bindgen]
impl ClassOutput {
    #[wasm_bindgen(getter)]
    pub fn labels(&self) -> Vec<u32> {
        self.labels.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn probabilities(&self) -> Vec<f64> {
        self.probabilities.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn decision(&self) -> Vec<f64> {
        self.decision.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn distances(&self) -> Vec<f64> {
        self.distances.clone()
    }
}

/// Fitted k-NN regressor. Port of `patworks.regression.KNN`.
#[wasm_bindgen]
pub struct KnnRegressorModel(core::knn::KnnRegressor);

#[wasm_bindgen]
impl KnnRegressorModel {
    /// `y`: rows x `responses`, row-major.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        responses: f64,
        neighbors: f64,
        distance: &str,
        weight: &str,
        scale: bool,
        regularization: f64,
    ) -> Result<KnnRegressorModel, JsError> {
        let options = knn_options(neighbors, distance, weight, scale, regularization)?;
        let y = matrix_of(y, rows, responses)?;
        core::knn::KnnRegressor::fit(&matrix_of(x, rows, cols)?, &y, &options)
            .map(KnnRegressorModel)
            .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = appliedRegularization)]
    pub fn applied_regularization(&self) -> f64 {
        self.0.space.applied_regularization
    }

    /// Rows x responses predictions, row-major.
    pub fn predict(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = self.input(x, rows)?;
        self.0.predict(&x).map(|m| m.data).map_err(js_error)
    }

    #[wasm_bindgen(js_name = findNeighbors)]
    pub fn find_neighbors(&self, x: &[f64], rows: f64) -> Result<KnnNeighbors, JsError> {
        let x = self.input(x, rows)?;
        self.0
            .find_neighbors(&x)
            .map(KnnNeighbors)
            .map_err(js_error)
    }

    fn input(&self, x: &[f64], rows: f64) -> Result<Mat, JsError> {
        matrix_of(x, rows, self.0.num_features as f64)
    }
}

// ------------------------------------------------------------------ discriminant analysis

/// Fitted discriminant analysis. Port of
/// `patworks.classification.DiscriminantAnalysis`.
#[wasm_bindgen]
pub struct DiscriminantModel(core::discriminant::DiscriminantAnalysis);

#[wasm_bindgen]
impl DiscriminantModel {
    /// `kind`: "linear" or "quadratic"; `priors_json`: "\"empirical\"",
    /// "\"uniform\"" or a JSON list of positive numbers, one per sorted class.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        labels_json: &str,
        kind: &str,
        pooling: f64,
        regularization: f64,
        priors_json: &str,
    ) -> Result<DiscriminantModel, JsError> {
        let priors_error = || {
            js_error(core::Error::new(
                "patworks:classification:Priors",
                "Priors must be \"empirical\", \"uniform\" or positive values, one per class.",
            ))
        };
        let priors = match Value::parse(priors_json).map_err(js_error)? {
            Value::String(s) if s == "empirical" => core::discriminant::Priors::Empirical,
            Value::String(s) if s == "uniform" => core::discriminant::Priors::Uniform,
            Value::Array(items) => core::discriminant::Priors::Given(
                items
                    .iter()
                    .map(|v| v.as_f64().ok_or_else(priors_error))
                    .collect::<Result<_, _>>()?,
            ),
            _ => return Err(priors_error()),
        };
        let options = core::discriminant::DaOptions {
            kind: core::discriminant::DaType::parse(kind).map_err(js_error)?,
            pooling: unit_interval("Pooling", pooling)?,
            regularization: unit_interval("Regularization", regularization)?,
            priors,
        };
        core::discriminant::DiscriminantAnalysis::fit(
            &matrix_of(x, rows, cols)?,
            &labels(labels_json)?,
            &options,
        )
        .map(DiscriminantModel)
        .map_err(js_error)
    }

    #[wasm_bindgen(getter)]
    pub fn classes(&self) -> String {
        self.0.classes.to_json().to_json()
    }

    #[wasm_bindgen(getter)]
    pub fn priors(&self) -> Vec<f64> {
        self.0.priors.clone()
    }

    /// Classes x variables means, row-major.
    #[wasm_bindgen(getter)]
    pub fn means(&self) -> Vec<f64> {
        self.0.means.data.clone()
    }

    #[wasm_bindgen(getter, js_name = appliedRegularization)]
    pub fn applied_regularization(&self) -> Vec<f64> {
        self.0.applied_regularization.clone()
    }

    #[wasm_bindgen(getter, js_name = logDeterminants)]
    pub fn log_determinants(&self) -> Vec<f64> {
        self.0.log_determinants.clone()
    }

    /// Linear only: variables x classes coefficients, row-major (empty for
    /// quadratic).
    #[wasm_bindgen(getter)]
    pub fn coefficients(&self) -> Vec<f64> {
        self.0
            .coefficients
            .as_ref()
            .map_or_else(Vec::new, |m| m.data.clone())
    }

    /// Linear only: one constant per class (empty for quadratic).
    #[wasm_bindgen(getter)]
    pub fn constants(&self) -> Vec<f64> {
        self.0.constants.clone().unwrap_or_default()
    }

    /// The class of the largest posterior (index into `classes`).
    pub fn predict(&self, x: &[f64], rows: f64) -> Result<Vec<u32>, JsError> {
        let x = self.input(x, rows)?;
        self.0
            .predict_indices(&x)
            .map(|v| indices(&v))
            .map_err(js_error)
    }

    /// Rows x classes posterior probabilities.
    #[wasm_bindgen(js_name = predictProba)]
    pub fn predict_proba(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = self.input(x, rows)?;
        self.0.predict_proba(&x).map(|m| m.data).map_err(js_error)
    }

    /// Rows x classes log posterior up to a common constant.
    #[wasm_bindgen(js_name = decisionFunction)]
    pub fn decision_function(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = self.input(x, rows)?;
        self.0
            .discriminants(&x)
            .map(|(s, _)| s.data)
            .map_err(js_error)
    }

    /// Labels, posteriors, decision values and squared Mahalanobis
    /// distances from one pass.
    pub fn classify(&self, x: &[f64], rows: f64) -> Result<ClassOutput, JsError> {
        let x = self.input(x, rows)?;
        let p = self.0.classify(&x).map_err(js_error)?;
        Ok(ClassOutput {
            labels: indices(&p.labels),
            probabilities: p.posteriors.data,
            decision: p.scores.data,
            distances: p.distances.data,
        })
    }

    /// Rows x classes squared Mahalanobis distances to the class means.
    #[wasm_bindgen(js_name = squaredMahalanobis)]
    pub fn squared_mahalanobis(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = self.input(x, rows)?;
        self.0
            .discriminants(&x)
            .map(|(_, d)| d.data)
            .map_err(js_error)
    }

    fn input(&self, x: &[f64], rows: f64) -> Result<Mat, JsError> {
        matrix_of(x, rows, self.0.num_features as f64)
    }
}
