//! Bindings (extras module) for `patworks_core::{augment, multiway, doe}`:
//! the augmenters and their random stream, MultiwayPCA, and the design of
//! experiments numerics (model matrices, response surfaces, diagnostics,
//! desirability, ASCA). Options arrive checked by `web/patworks.js`; the
//! engine checks values again with PATworks' error ids.
//!
//! A random stream lives in JS as `RandomState::WORDS` 32-bit words: every
//! call that draws takes them as a `Uint32Array`, which wasm-bindgen copies
//! back after the call. `augmentTransform` stores the words also when it
//! fails, so the stream keeps every draw made before the error, as PATworks'
//! handle stream does (an IndexShift or FractionalShift row that fails has
//! drawn its shift first); checks made before any draw leave it unchanged.

use super::{js_error, number, whole, JsError};
use patworks_core::augment::{scatter_basis, Augmenter, RandomState};
use patworks_core::doe::{
    self, DesignDiagnostics, Factor, FactorKind, Goal, Model, ModelMatrix, ResponseSurface,
};
use patworks_core::json::Value;
use patworks_core::multiway::MultiwayPca;
use patworks_core::{Error, Mat};
use wasm_bindgen::prelude::*;

pub(crate) fn shaped(x: &[f64], rows: f64, cols: f64) -> Result<Mat, JsError> {
    let (r, c) = (whole("rows", rows, 0)?, whole("cols", cols, 0)?);
    if r.checked_mul(c) != Some(x.len()) {
        return Err(js_error(Error::new(
            "patworks:arguments:Size",
            format!(
                "Expected {} x {} values, received {}.",
                number(rows),
                number(cols),
                x.len()
            ),
        )));
    }
    Mat::new(r, c, x.to_vec()).map_err(js_error)
}

fn stream_of(words: &[u32]) -> Result<RandomState, JsError> {
    RandomState::from_words(words).map_err(js_error)
}

fn store(stream: &RandomState, words: &mut [u32]) {
    words.copy_from_slice(&stream.words());
}

pub(crate) fn parse(text: &str) -> Result<Value, JsError> {
    Value::parse(text).map_err(js_error)
}

pub(crate) fn numbers(values: &[f64]) -> Value {
    Value::Array(values.iter().map(|&v| Value::Number(v)).collect())
}

pub(crate) fn texts(values: &[String]) -> Value {
    Value::Array(values.iter().map(|v| Value::String(v.clone())).collect())
}

pub(crate) fn object(members: Vec<(&str, Value)>) -> String {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
    .to_json()
}

// ------------------------------------------------------------ augmentation

/// The words of `RandomState(seed)` (seed: integer 0..2^32-1).
#[wasm_bindgen(js_name = augmentSeedState)]
pub fn augment_seed_state(seed: f64) -> Result<Vec<u32>, JsError> {
    let seed = RandomState::seed_of(seed).map_err(js_error)?;
    Ok(RandomState::new(seed).words())
}

/// Check a stream's words (setState): an error unless they are a stream's.
#[wasm_bindgen(js_name = augmentCheckState)]
pub fn augment_check_state(words: &[u32]) -> Result<(), JsError> {
    stream_of(words).map(|_| ())
}

/// One augmenter's transform: `op` is `{"op": "AddNoise", "Scale": 0.01, ...}`.
#[wasm_bindgen(js_name = augmentTransform)]
pub fn augment_transform(
    op: &str,
    x: &[f64],
    rows: f64,
    cols: f64,
    words: &mut [u32],
) -> Result<Vec<f64>, JsError> {
    let augmenter = Augmenter::from_json(&parse(op)?).map_err(js_error)?;
    let x = shaped(x, rows, cols)?;
    let mut stream = stream_of(words)?;
    let out = augmenter.transform(&x, &mut stream);
    store(&stream, words);
    Ok(out.map_err(js_error)?.data)
}

/// Check an augmenter's options (the constructor): its name, or an error.
#[wasm_bindgen(js_name = augmentCheck)]
pub fn augment_check(op: &str) -> Result<String, JsError> {
    Ok(Augmenter::from_json(&parse(op)?)
        .map_err(js_error)?
        .name()
        .to_string())
}

/// ScatterShift's PolynomialBasis for `cols` variables: cols x (order+1), row-major.
#[wasm_bindgen(js_name = augmentScatterBasis)]
pub fn augment_scatter_basis(cols: f64, order: f64) -> Result<Vec<f64>, JsError> {
    Ok(scatter_basis(
        whole("cols", cols, 1)?,
        whole("order", order, 0)?,
    ))
}

/// RandomState draws: `kind` uniform (a = low, b = high), normal (a =
/// location, b = scale), exponential (a = scale), randint (a = low, b =
/// exclusive high), choice (from `values`), poisson (one count per entry of
/// `values`, the rates); `count` values (poisson: one per rate).
#[wasm_bindgen(js_name = augmentDraw)]
pub fn augment_draw(
    kind: &str,
    a: f64,
    b: f64,
    count: f64,
    values: &[f64],
    words: &mut [u32],
) -> Result<Vec<f64>, JsError> {
    let mut stream = stream_of(words)?;
    let count = whole("count", count, 0)?;
    let out = match kind {
        "uniform" => stream.uniform(a, b, count),
        "normal" => stream.normal(a, b, count),
        "exponential" => stream.exponential(a, count),
        "randint" => stream.randint(a, b, count),
        "choice" => stream.choice(values, count),
        "poisson" => stream.poisson(values),
        _ => Err(Error::new(
            "MATLAB:validators:mustBeMember",
            format!("Unknown draw \"{kind}\"."),
        )),
    }
    .map_err(js_error)?;
    store(&stream, words);
    Ok(out)
}

// ------------------------------------------------------------ MultiwayPCA

fn shape_of(shape: &[f64]) -> Result<Vec<usize>, JsError> {
    shape.iter().map(|&d| whole("shape", d, 0)).collect()
}

/// A fitted `patworks.multiway.MultiwayPCA`.
#[wasm_bindgen]
pub struct MultiwayPcaModel(MultiwayPca);

#[wasm_bindgen]
impl MultiwayPcaModel {
    /// Fit on C-order `data` of `shape`; SampleMode 1-based.
    pub fn fit(
        data: &[f64],
        shape: &[f64],
        num_components: f64,
        sample_mode: f64,
    ) -> Result<MultiwayPcaModel, JsError> {
        let shape = shape_of(shape)?;
        MultiwayPca::fit(
            data,
            &shape,
            whole("NumComponents", num_components, 1)?,
            whole("SampleMode", sample_mode, 1)?,
        )
        .map(MultiwayPcaModel)
        .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = numModes)]
    pub fn num_modes(&self) -> usize {
        self.0.num_modes
    }

    #[wasm_bindgen(getter, js_name = numSamples)]
    pub fn num_samples(&self) -> usize {
        self.0.num_samples
    }

    #[wasm_bindgen(getter, js_name = featureShape)]
    pub fn feature_shape(&self) -> Vec<u32> {
        self.0.feature_shape.iter().map(|&d| d as u32).collect()
    }

    #[wasm_bindgen(getter, js_name = modeOrder)]
    pub fn mode_order(&self) -> Vec<u32> {
        self.0.mode_order.iter().map(|&d| d as u32).collect()
    }

    #[wasm_bindgen(getter)]
    pub fn mean(&self) -> Vec<f64> {
        self.0.pca.mean.clone()
    }

    /// A x (unfolded variables) loadings, row-major (PATworks' Loadings').
    #[wasm_bindgen(getter)]
    pub fn components(&self) -> Vec<f64> {
        self.0.pca.components.data.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedVariance)]
    pub fn explained_variance(&self) -> Vec<f64> {
        self.0.pca.explained_variance.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedVarianceRatio)]
    pub fn explained_variance_ratio(&self) -> Vec<f64> {
        self.0.pca.explained_variance_ratio.clone()
    }

    #[wasm_bindgen(getter, js_name = trainingScores)]
    pub fn training_scores(&self) -> Vec<f64> {
        self.0.pca.x_scores.data.clone()
    }

    /// Scores (samples x A, row-major) of new samples.
    pub fn transform(&self, data: &[f64], shape: &[f64]) -> Result<Vec<f64>, JsError> {
        Ok(self
            .0
            .transform(data, &shape_of(shape)?)
            .map_err(js_error)?
            .data)
    }

    /// The C-order array rebuilt from scores (rows x A).
    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(&self, scores: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let a = self.0.pca.num_components as f64;
        let scores = shaped(scores, rows, a)?;
        Ok(self.0.inverse_transform(&scores).map_err(js_error)?.0)
    }

    /// `[Hotelling T2 (n), Q residuals (n)]`.
    pub fn diagnostics(&self, data: &[f64], shape: &[f64]) -> Result<Vec<f64>, JsError> {
        let d = self
            .0
            .diagnostics(data, &shape_of(shape)?)
            .map_err(js_error)?;
        let mut out = d.hotelling_t2;
        out.extend(d.q_residuals);
        Ok(out)
    }
}

// ------------------------------------------------------------ design of experiments

pub(crate) fn factors_of(json: &str) -> Result<Vec<Factor>, JsError> {
    let value = parse(json)?;
    let bad = || {
        js_error(Error::new(
            "patworks:doe:FactorNames",
            "Factors must be a list of { name, type, levels, group }.",
        ))
    };
    let items = value.as_array().ok_or_else(bad)?;
    items
        .iter()
        .map(|item| {
            let name = item
                .get_ci("name")
                .and_then(Value::as_str)
                .ok_or_else(bad)?
                .to_string();
            let kind = match item
                .get_ci("type")
                .and_then(Value::as_str)
                .unwrap_or("continuous")
            {
                "continuous" => FactorKind::Continuous,
                "mixture" => FactorKind::Mixture(
                    item.get_ci("group")
                        .and_then(Value::as_str)
                        .unwrap_or("mixture")
                        .to_string(),
                ),
                "categorical" => FactorKind::Categorical(
                    item.get_ci("levels")
                        .and_then(Value::as_array)
                        .ok_or_else(bad)?
                        .iter()
                        .map(|l| l.as_str().map(str::to_string).ok_or_else(bad))
                        .collect::<Result<Vec<_>, _>>()?,
                ),
                _ => {
                    return Err(js_error(Error::new(
                        "patworks:doe:FactorTypes",
                        "Declare one supported type per factor.",
                    )))
                }
            };
            Ok(Factor { name, kind })
        })
        .collect()
}

fn matrix_value(m: &Mat) -> Value {
    numbers(&m.data)
}

/// Explicit exponent rows (`Terms`).
pub(crate) fn term_rows(value: &Value) -> Result<Vec<Vec<f64>>, JsError> {
    let rows = value.as_array().ok_or_else(|| {
        js_error(Error::new(
            "patworks:doe:ModelTerms",
            "Terms must be rows of exponents.",
        ))
    })?;
    rows.iter()
        .map(|r| r.as_f64_vec().ok_or_else(|| js_error(Error::new("patworks:doe:ModelTerms", "Terms must be unique nonnegative integer exponent rows over the reported basis."))))
        .collect()
}

/// `INFO` of `modelMatrix`, without the model's name.
pub(crate) fn model_members(m: &ModelMatrix) -> Vec<(&'static str, Value)> {
    vec![
        (
            "terms",
            Value::Array(
                m.terms
                    .iter()
                    .map(|r| Value::Array(r.iter().map(|&e| Value::Number(e as f64)).collect()))
                    .collect(),
            ),
        ),
        ("termNames", texts(&m.term_names)),
        ("basisNames", texts(&m.basis_names)),
        (
            "basisFactorIndices",
            numbers(
                &m.basis_factor_indices
                    .iter()
                    .map(|&k| k as f64)
                    .collect::<Vec<_>>(),
            ),
        ),
        ("droppedMixtureFactors", texts(&m.dropped_mixture_factors)),
    ]
}

/// `modelMatrix`: coded runs (rows x factors), the factors as JSON, the
/// model, and explicit exponent rows (`terms`: JSON rows, or "" for none).
#[wasm_bindgen(js_name = doeModelMatrix)]
pub fn doe_model_matrix(
    coded: &[f64],
    rows: f64,
    cols: f64,
    factors: &str,
    model: &str,
    terms: &str,
) -> Result<String, JsError> {
    let coded = shaped(coded, rows, cols)?;
    let factors = factors_of(factors)?;
    let model = Model::parse(model).map_err(js_error)?;
    let explicit = if terms.is_empty() {
        None
    } else {
        Some(term_rows(&parse(terms)?)?)
    };
    let m = doe::model_matrix(&coded, &factors, model, explicit.as_deref()).map_err(js_error)?;
    let mut members = vec![
        ("matrix", matrix_value(&m.matrix)),
        ("rows", Value::Number(m.matrix.rows as f64)),
        ("cols", Value::Number(m.matrix.cols as f64)),
    ];
    members.extend(model_members(&m));
    Ok(object(members))
}

/// `ResponseSurfaceModel`: OLS of `y` (rows x ycols) on the model matrix.
#[wasm_bindgen(js_name = doeFitSurface)]
pub fn doe_fit_surface(
    matrix: &[f64],
    rows: f64,
    cols: f64,
    y: &[f64],
    ycols: f64,
) -> Result<String, JsError> {
    let m = shaped(matrix, rows, cols)?;
    let y = shaped(y, rows, ycols)?;
    let s = ResponseSurface::fit(&m, &y).map_err(js_error)?;
    Ok(object(vec![
        ("coefficients", matrix_value(&s.coefficients)),
        ("dfe", Value::Number(s.dfe as f64)),
        ("residualVariance", numbers(&s.residual_variance)),
        ("residuals", matrix_value(&s.residuals)),
        ("fitted", matrix_value(&s.fitted)),
        ("rank", Value::Number(s.rank as f64)),
        ("conditionNumber", Value::Number(s.condition_number)),
        ("rFactor", numbers(&s.r_factor)),
    ]))
}

/// `predict` of a response surface given by its parts (from doeFitSurface).
#[wasm_bindgen(js_name = doePredictSurface)]
#[allow(clippy::too_many_arguments)]
pub fn doe_predict_surface(
    matrix: &[f64],
    rows: f64,
    cols: f64,
    coefficients: &[f64],
    ycols: f64,
    r_factor: &[f64],
    dfe: f64,
    residual_variance: &[f64],
    confidence: f64,
    prediction_interval: bool,
) -> Result<String, JsError> {
    let m = shaped(matrix, rows, cols)?;
    let coefficients = shaped(coefficients, cols, ycols)?;
    let q = coefficients.rows;
    if r_factor.len() != q * q
        || residual_variance.len() != coefficients.cols
        || !(dfe.is_finite() && dfe.fract() == 0.0)
    {
        return Err(js_error(Error::new(
            "patworks:doe:MissingRFactor",
            "The model has no stored R factor; refit it with fitResponseSurface.",
        )));
    }
    let model = ResponseSurface {
        coefficients,
        dfe: dfe as i64,
        residual_variance: residual_variance.to_vec(),
        residuals: Mat::zeros(0, 0),
        fitted: Mat::zeros(0, 0),
        rank: q,
        condition_number: f64::NAN,
        r_factor: r_factor.to_vec(),
    };
    let p = model
        .predict(&m, confidence, prediction_interval)
        .map_err(js_error)?;
    Ok(object(vec![
        ("prediction", matrix_value(&p.prediction)),
        ("lower", matrix_value(&p.lower)),
        ("upper", matrix_value(&p.upper)),
        ("leverage", numbers(&p.leverage)),
        ("alpha", Value::Number(p.alpha)),
        ("criticalValue", Value::Number(p.critical_value)),
        ("uncertaintyDefined", Value::Bool(p.uncertainty_defined)),
    ]))
}

/// `diagnostics` of a model matrix; `prediction` (prows x cols) may be empty
/// with prows = -1 for none.
#[wasm_bindgen(js_name = doeDiagnostics)]
pub fn doe_diagnostics(
    matrix: &[f64],
    rows: f64,
    cols: f64,
    prediction: &[f64],
    prows: f64,
) -> Result<String, JsError> {
    let m = shaped(matrix, rows, cols)?;
    let p = if prows < 0.0 {
        None
    } else {
        Some(shaped(prediction, prows, cols)?)
    };
    let d = doe::design_diagnostics(&m, p.as_ref()).map_err(js_error)?;
    Ok(object(diagnostics_members(&d)))
}

/// `diagnostics` as JSON members.
pub(crate) fn diagnostics_members(d: &DesignDiagnostics) -> Vec<(&'static str, Value)> {
    vec![
        ("rank", Value::Number(d.rank as f64)),
        ("numTerms", Value::Number(d.num_terms as f64)),
        ("numRuns", Value::Number(d.num_runs as f64)),
        (
            "residualDegreesOfFreedom",
            Value::Number(d.residual_degrees_of_freedom as f64),
        ),
        ("isFullRank", Value::Bool(d.is_full_rank)),
        ("conditionNumber", Value::Number(d.condition_number)),
        ("singularValues", numbers(&d.singular_values)),
        ("aliasDirections", matrix_value(&d.alias_directions)),
        ("aliasCount", Value::Number(d.alias_directions.cols as f64)),
        ("normalizedTermGram", matrix_value(&d.normalized_term_gram)),
        ("predictionVariance", numbers(&d.prediction_variance)),
        ("leverage", numbers(&d.leverage)),
        ("logDetInformation", Value::Number(d.log_det_information)),
    ]
}

/// `desirability`: `settings` is `{ goals: [...], bounds: [[lo, hi], ...],
/// targets: [...] (null where unused), weights: [...], importance: [...] }`,
/// one entry per response.
#[wasm_bindgen(js_name = doeDesirability)]
pub fn doe_desirability(
    prediction: &[f64],
    rows: f64,
    cols: f64,
    settings: &str,
) -> Result<String, JsError> {
    let p = shaped(prediction, rows, cols)?;
    let s = parse(settings)?;
    let bad = |m: &str| {
        js_error(Error::new(
            "patworks:doe:DesirabilitySettings",
            m.to_string(),
        ))
    };
    let list = |key: &str| {
        s.get_ci(key)
            .and_then(Value::as_f64_vec)
            .ok_or_else(|| bad("Settings are incomplete."))
    };
    let targets = list("targets")?;
    let goals = s
        .get_ci("goals")
        .and_then(Value::as_array)
        .ok_or_else(|| bad("Goals must be text labels."))?
        .iter()
        .enumerate()
        .map(|(k, g)| match g.as_str() {
            Some("maximize") => Ok(Goal::Maximize),
            Some("minimize") => Ok(Goal::Minimize),
            Some("target") => Ok(Goal::Target(targets.get(k).copied().unwrap_or(f64::NAN))),
            _ => Err(bad(
                "Declare supported goals and finite increasing bounds per response.",
            )),
        })
        .collect::<Result<Vec<_>, _>>()?;
    let (brows, bcols, bvalues) = s
        .get_ci("bounds")
        .and_then(Value::as_rows)
        .ok_or_else(|| bad("Declare supported goals and finite increasing bounds per response."))?;
    if bcols != 2 && brows > 0 {
        return Err(bad(
            "Declare supported goals and finite increasing bounds per response.",
        ));
    }
    let bounds: Vec<[f64; 2]> = (0..brows)
        .map(|k| [bvalues[2 * k], bvalues[2 * k + 1]])
        .collect();
    let (overall, individual) =
        doe::desirability(&p, &goals, &bounds, &list("weights")?, &list("importance")?)
            .map_err(js_error)?;
    Ok(object(vec![
        ("overall", numbers(&overall)),
        ("individual", matrix_value(&individual)),
    ]))
}

/// `asca`: `codes` holds 0-based level codes, rows x factors row-major;
/// `levels` the level count of each factor.
#[wasm_bindgen(js_name = doeAsca)]
pub fn doe_asca(
    x: &[f64],
    rows: f64,
    cols: f64,
    codes: &[u32],
    levels: &[u32],
    num_components: f64,
    scale: bool,
) -> Result<String, JsError> {
    let x = shaped(x, rows, cols)?;
    let n = x.rows;
    let nf = levels.len();
    if codes.len() != n * nf {
        return Err(js_error(Error::new(
            "patworks:doe:ASCADesign",
            "Supply one or two factor columns and one design row per spectrum.",
        )));
    }
    let per_factor: Vec<Vec<usize>> = (0..nf)
        .map(|f| (0..n).map(|i| codes[i * nf + f] as usize).collect())
        .collect();
    let levels: Vec<usize> = levels.iter().map(|&l| l as usize).collect();
    let a = doe::asca(
        &x,
        &per_factor,
        &levels,
        whole("NumComponents", num_components, 1)?,
        scale,
    )
    .map_err(js_error)?;
    let effects = a
        .effects
        .iter()
        .map(|e| {
            Value::Object(
                vec![
                    ("term", Value::String(e.term.to_string())),
                    (
                        "factor",
                        e.factor.map_or(Value::Null, |f| Value::Number(f as f64)),
                    ),
                    ("df", Value::Number(e.df as f64)),
                    ("matrix", matrix_value(&e.matrix)),
                    ("sumSquares", Value::Number(e.sum_squares)),
                    ("fractionOfTotal", Value::Number(e.fraction_of_total)),
                    ("numComponents", Value::Number(e.num_components as f64)),
                    ("scores", matrix_value(&e.scores)),
                    ("loadings", matrix_value(&e.loadings)),
                    ("singularValues", numbers(&e.singular_values)),
                ]
                .into_iter()
                .map(|(k, v)| (k.to_string(), v))
                .collect(),
            )
        })
        .collect();
    Ok(object(vec![
        ("effects", Value::Array(effects)),
        ("grandMean", numbers(&a.grand_mean)),
        ("scale", numbers(&a.scale)),
        (
            "cellIndex",
            numbers(&a.cell_index.iter().map(|&c| c as f64).collect::<Vec<_>>()),
        ),
        (
            "replicatesPerCell",
            Value::Number(a.replicates_per_cell as f64),
        ),
        ("totalSumSquares", Value::Number(a.total_sum_squares)),
    ]))
}
