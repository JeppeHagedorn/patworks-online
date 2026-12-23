//! Bindings of mixture analysis (`patworks_core::mixture`): CLS, PACLS and
//! MCR-ALS, all in the extras module. Options arrive as JSON, checked and
//! resolved by `web/patworks.js`; matrices cross as flat row-major arrays
//! with their shapes (counts as JS numbers, see `whole`). An optional matrix
//! is given with 0 rows.

use crate::{js_error, whole, JsError};
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::mixture::{
    prediction_metrics, Cls, ClsAlgorithm, ClsOptions, Mcr, McrOptions, Pacls, PaclsOptions,
};
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

fn invalid(message: impl Into<String>) -> JsError {
    js_error(core::Error::new("patworks:mixture:InvalidOption", message))
}

/// A row-major matrix; `rows` x `cols` must account for every value.
fn shaped(x: &[f64], rows: f64, cols: f64) -> Result<Mat, JsError> {
    let (r, c) = (whole("rows", rows, 0)?, whole("cols", cols, 0)?);
    if r.checked_mul(c) != Some(x.len()) {
        return Err(js_error(core::Error::new(
            "patworks:arguments:Size",
            format!("Expected {r} x {c} values, received {}.", x.len()),
        )));
    }
    Mat::new(r, c, x.to_vec()).map_err(js_error)
}

/// An optional matrix of `rows` rows (0 = not given) of `x.len() / rows` columns.
fn optional(x: &[f64], rows: f64) -> Result<Option<Mat>, JsError> {
    let r = whole("rows", rows, 0)?;
    if r == 0 {
        return Ok(None);
    }
    if x.len() % r != 0 {
        return Err(js_error(core::Error::new(
            "patworks:arguments:Size",
            format!("{} values do not fill {r} rows.", x.len()),
        )));
    }
    Ok(Some(
        Mat::new(r, x.len() / r, x.to_vec()).map_err(js_error)?,
    ))
}

fn options(json: &str) -> Result<Value, JsError> {
    Value::parse(json).map_err(js_error)
}

fn number(o: &Value, key: &str, default: f64) -> Result<f64, JsError> {
    match o.get_ci(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => v
            .as_f64()
            .ok_or_else(|| invalid(format!("{key} must be a number."))),
    }
}

fn count(o: &Value, key: &str, default: usize, minimum: usize) -> Result<usize, JsError> {
    match o.get_ci(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => whole(key, v.as_f64().unwrap_or(f64::NAN), minimum),
    }
}

fn flag(o: &Value, key: &str, default: bool) -> Result<bool, JsError> {
    match o.get_ci(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => v
            .as_bool()
            .ok_or_else(|| invalid(format!("{key} must be true or false."))),
    }
}

/// A list of booleans (or one boolean).
fn flags(o: &Value, key: &str) -> Result<Option<Vec<bool>>, JsError> {
    match o.get_ci(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(vec![*b])),
        Some(Value::Array(items)) => items
            .iter()
            .map(|v| {
                v.as_bool()
                    .ok_or_else(|| invalid(format!("{key} must hold true or false values.")))
            })
            .collect::<Result<Vec<_>, _>>()
            .map(Some),
        Some(_) => Err(invalid(format!(
            "{key} must be true, false or a list of them."
        ))),
    }
}

fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| Value::Number(*x)).collect())
}

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(
        fields
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

/// Concentrations and residuals of a mixture model for some spectra.
#[cfg(feature = "extra")]
#[wasm_bindgen]
pub struct MixtureOutput {
    concentrations: Vec<f64>,
    components: usize,
    scale: Vec<f64>,
    reconstruction: Vec<f64>,
    residuals: Vec<f64>,
    q_residuals: Vec<f64>,
    selected: Vec<u8>,
    augmentation_scores: Vec<f64>,
    augmentation_columns: usize,
    zero_scale: usize,
}

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl MixtureOutput {
    /// rows x components, row-major.
    #[wasm_bindgen(getter)]
    pub fn concentrations(&self) -> Vec<f64> {
        self.concentrations.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn components(&self) -> usize {
        self.components
    }
    /// CLS: the fitted scale per row (ones unless EstimateScale); else empty.
    #[wasm_bindgen(getter)]
    pub fn scale(&self) -> Vec<f64> {
        self.scale.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn reconstruction(&self) -> Vec<f64> {
        self.reconstruction.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn residuals(&self) -> Vec<f64> {
        self.residuals.clone()
    }
    #[wasm_bindgen(getter, js_name = qResiduals)]
    pub fn q_residuals(&self) -> Vec<f64> {
        self.q_residuals.clone()
    }
    /// CLS: 1 where a component is selected (rows x components); else empty.
    #[wasm_bindgen(getter)]
    pub fn selected(&self) -> Vec<u8> {
        self.selected.clone()
    }
    /// PACLS: coefficients of the added shapes (rows x augmentationColumns).
    #[wasm_bindgen(getter, js_name = augmentationScores)]
    pub fn augmentation_scores(&self) -> Vec<f64> {
        self.augmentation_scores.clone()
    }
    #[wasm_bindgen(getter, js_name = augmentationColumns)]
    pub fn augmentation_columns(&self) -> usize {
        self.augmentation_columns
    }
    /// CLS EstimateScale: rows with no positive scale (their fractions are NaN).
    #[wasm_bindgen(getter, js_name = zeroScale)]
    pub fn zero_scale(&self) -> usize {
        self.zero_scale
    }
}

#[cfg(feature = "extra")]
fn cls_output(d: core::mixture::ClsDetail) -> MixtureOutput {
    MixtureOutput {
        components: d.concentrations.cols,
        concentrations: d.concentrations.data,
        scale: d.scale,
        reconstruction: d.reconstruction.data,
        residuals: d.residuals.data,
        q_residuals: d.q_residuals,
        selected: d.selected.iter().map(|b| *b as u8).collect(),
        augmentation_scores: vec![],
        augmentation_columns: 0,
        zero_scale: d.zero_scale,
    }
}

// ------------------------------------------------------------------ CLS

#[cfg(feature = "extra")]
/// A fitted `patworks.regression.CLS`.
#[wasm_bindgen]
pub struct ClsModel(Cls);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl ClsModel {
    /// Fit on `x` (rows x cols) with calibration concentrations `c` (rows x
    /// cCols, cCols 0 = none) or the fixed library `pure` (pureRows x cols,
    /// pureRows 0 = none). Options: algorithm, nonnegativeComponents,
    /// stepwiseConfidence, tolerance, maxIterations, estimateScale,
    /// conditionTolerance.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        c: &[f64],
        c_cols: f64,
        pure: &[f64],
        pure_rows: f64,
        options_json: &str,
    ) -> Result<ClsModel, JsError> {
        let o = options(options_json)?;
        let x = shaped(x, rows, cols)?;
        let c = if whole("cCols", c_cols, 0)? == 0 {
            None
        } else {
            Some(shaped(c, rows, c_cols)?)
        };
        let algorithm = match o.get_ci("algorithm").and_then(|v| v.as_str()) {
            None => ClsAlgorithm::Cnnls,
            Some(name) => ClsAlgorithm::parse(name).map_err(js_error)?,
        };
        let options = ClsOptions {
            algorithm,
            pure_spectra: optional(pure, pure_rows)?,
            nonnegative_components: flags(&o, "nonnegativeComponents")?,
            stepwise_confidence: number(&o, "stepwiseConfidence", 0.95)?,
            tolerance: number(&o, "tolerance", 1e-10)?,
            max_iterations: count(&o, "maxIterations", 500, 1)?,
            estimate_scale: flag(&o, "estimateScale", false)?,
            condition_tolerance: number(&o, "conditionTolerance", 1e-10)?,
        };
        Cls::fit(&x, c.as_ref(), options)
            .map(ClsModel)
            .map_err(js_error)
    }

    /// The k x cols library used for prediction (row-major).
    #[wasm_bindgen(getter)]
    pub fn spectra(&self) -> Vec<f64> {
        self.0.spectra.data.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn components(&self) -> usize {
        self.0.num_components()
    }

    #[wasm_bindgen(getter)]
    pub fn columns(&self) -> usize {
        self.0.spectra.cols
    }

    /// "iot": the singular-value ratio checked at fit; NaN otherwise.
    #[wasm_bindgen(getter, js_name = conditionRatio)]
    pub fn condition_ratio(&self) -> f64 {
        self.0.condition_ratio
    }

    /// "fixed" or "estimated".
    #[wasm_bindgen(getter, js_name = spectraSource)]
    pub fn spectra_source(&self) -> String {
        self.0.spectra_source.to_string()
    }

    /// Concentrations of the calibration spectra.
    pub fn calibration(&self) -> MixtureOutput {
        cls_output(self.0.calibration.clone())
    }

    /// Concentrations of new spectra (rows x columns).
    pub fn predict(&self, x: &[f64], rows: f64) -> Result<MixtureOutput, JsError> {
        let x = shaped(x, rows, self.0.spectra.cols as f64)?;
        self.0.diagnostics(&x).map(cls_output).map_err(js_error)
    }
}

// ------------------------------------------------------------------ PACLS

#[cfg(feature = "extra")]
fn pacls_output(d: core::mixture::PaclsDetail) -> MixtureOutput {
    MixtureOutput {
        components: d.concentrations.cols,
        concentrations: d.concentrations.data,
        scale: vec![],
        reconstruction: d.reconstruction.data,
        residuals: d.residuals.data,
        q_residuals: d.q_residuals,
        selected: vec![],
        augmentation_columns: d.augmentation_scores.cols,
        augmentation_scores: d.augmentation_scores.data,
        zero_scale: 0,
    }
}

#[cfg(feature = "extra")]
/// A fitted `patworks.regression.PACLS`.
#[wasm_bindgen]
pub struct PaclsModel(Pacls);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl PaclsModel {
    /// Fit with calibration spectra `x` (rows 0 = none), concentrations `c`
    /// (cCols 0 = none), the fixed library `pure` (pureRows 0 = none) and
    /// the shapes `augmentation` (augRows 0 = none). Options:
    /// numAugmentationComponents (0 = all rows as given),
    /// numResidualComponents, conditionTolerance.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        c: &[f64],
        c_cols: f64,
        pure: &[f64],
        pure_rows: f64,
        augmentation: &[f64],
        augmentation_rows: f64,
        options_json: &str,
    ) -> Result<PaclsModel, JsError> {
        let o = options(options_json)?;
        let x = if whole("rows", rows, 0)? == 0 {
            None
        } else {
            Some(shaped(x, rows, cols)?)
        };
        let c = if whole("cCols", c_cols, 0)? == 0 {
            None
        } else {
            Some(shaped(c, c.len() as f64 / c_cols, c_cols)?)
        };
        let n_aug = count(&o, "numAugmentationComponents", 0, 0)?;
        let options = PaclsOptions {
            pure_spectra: optional(pure, pure_rows)?,
            augmentation: optional(augmentation, augmentation_rows)?,
            num_augmentation_components: if n_aug == 0 { None } else { Some(n_aug) },
            num_residual_components: count(&o, "numResidualComponents", 0, 0)?,
            condition_tolerance: number(&o, "conditionTolerance", 1e-8)?,
        };
        Pacls::fit(x.as_ref(), c.as_ref(), options)
            .map(PaclsModel)
            .map_err(js_error)
    }

    #[wasm_bindgen(getter)]
    pub fn spectra(&self) -> Vec<f64> {
        self.0.spectra.data.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn components(&self) -> usize {
        self.0.num_components()
    }

    #[wasm_bindgen(getter)]
    pub fn columns(&self) -> usize {
        self.0.spectra.cols
    }

    /// Supplied shapes after reduction (rows x columns).
    #[wasm_bindgen(getter, js_name = suppliedAugmentation)]
    pub fn supplied_augmentation(&self) -> Vec<f64> {
        self.0.supplied_augmentation.data.clone()
    }

    /// Shapes from the calibration residuals (rows x columns).
    #[wasm_bindgen(getter, js_name = residualShapes)]
    pub fn residual_shapes(&self) -> Vec<f64> {
        self.0.residual_shapes.data.clone()
    }

    #[wasm_bindgen(getter, js_name = residualSingularValues)]
    pub fn residual_singular_values(&self) -> Vec<f64> {
        self.0.residual_singular_values.clone()
    }

    /// Whether residualSingularValues holds all min(n, p) values.
    #[wasm_bindgen(getter, js_name = residualSingularValuesComplete)]
    pub fn residual_singular_values_complete(&self) -> bool {
        self.0.residual_singular_values_complete
    }

    #[wasm_bindgen(getter, js_name = conditionRatio)]
    pub fn condition_ratio(&self) -> f64 {
        self.0.condition_ratio
    }

    /// PATworks warning ids raised by fit, as JSON.
    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> String {
        Value::Array(
            self.0
                .warnings
                .iter()
                .map(|w| Value::String(w.to_string()))
                .collect(),
        )
        .to_json()
    }

    /// Concentrations of `x` (rows x columns); `extra` (extraRows 0 = none)
    /// adds shapes for this call (PATworks' predict Augmentation=Q).
    pub fn predict(
        &self,
        x: &[f64],
        rows: f64,
        extra: &[f64],
        extra_rows: f64,
    ) -> Result<MixtureOutput, JsError> {
        let x = shaped(x, rows, self.0.spectra.cols as f64)?;
        let extra = optional(extra, extra_rows)?;
        self.0
            .diagnostics(&x, extra.as_ref())
            .map(pacls_output)
            .map_err(js_error)
    }
}

// ------------------------------------------------------------------ MCR

#[cfg(feature = "extra")]
/// A fitted `patworks.decomposition.MCR`.
#[wasm_bindgen]
pub struct McrModel(Mcr);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl McrModel {
    /// Resolve `x` (rows x cols). Options: numComponents,
    /// concentrationNonnegative, spectrumNonnegative (a boolean or one per
    /// component), closure, closureTotal, maxIterations, tolerance, seed,
    /// numStarts. `initial` (initialRows 0 = random starts) and `known`
    /// (knownRows 0 = none; NaN entries free) are k x cols.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        options_json: &str,
        initial: &[f64],
        initial_rows: f64,
        known: &[f64],
        known_rows: f64,
    ) -> Result<McrModel, JsError> {
        let o = options(options_json)?;
        let x = shaped(x, rows, cols)?;
        let seed = number(&o, "seed", 0.0)?;
        if !(seed.is_finite() && seed >= 0.0 && seed <= 4294967295.0 && seed.fract() == 0.0) {
            return Err(js_error(core::Error::new(
                "MATLAB:validators:mustBeLessThanOrEqual",
                "Seed must be a whole number from 0 to 4294967295.",
            )));
        }
        let options = McrOptions {
            num_components: count(&o, "numComponents", 2, 1)?,
            initial_spectra: optional(initial, initial_rows)?,
            known_spectra: optional(known, known_rows)?,
            concentration_nonnegative: flags(&o, "concentrationNonnegative")?
                .unwrap_or_else(|| vec![true]),
            spectrum_nonnegative: flags(&o, "spectrumNonnegative")?.unwrap_or_else(|| vec![true]),
            closure: flag(&o, "closure", false)?,
            closure_total: number(&o, "closureTotal", 1.0)?,
            max_iterations: count(&o, "maxIterations", 200, 1)?,
            tolerance: number(&o, "tolerance", 1e-8)?,
            seed: seed as u32,
            num_starts: count(&o, "numStarts", 1, 1)?,
        };
        Mcr::fit(&x, options).map(McrModel).map_err(js_error)
    }

    /// k x cols resolved spectra.
    #[wasm_bindgen(getter)]
    pub fn spectra(&self) -> Vec<f64> {
        self.0.spectra.data.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn components(&self) -> usize {
        self.0.spectra.rows
    }

    #[wasm_bindgen(getter)]
    pub fn columns(&self) -> usize {
        self.0.spectra.cols
    }

    /// rows x k concentrations of the fitted spectra.
    #[wasm_bindgen(getter, js_name = calibrationConcentrations)]
    pub fn calibration_concentrations(&self) -> Vec<f64> {
        self.0.calibration_concentrations.data.clone()
    }

    /// The run as JSON: objectiveHistory, normalizedObjectiveHistory,
    /// numIterations, converged, terminationReason, startObjectives,
    /// normalizedStartObjectives, selectedStart (0-based), rejectedObjective
    /// (the normalised objective of the step the rule rejected, or null).
    #[wasm_bindgen(getter)]
    pub fn history(&self) -> String {
        let m = &self.0;
        obj(vec![
            ("objectiveHistory", numbers(&m.objective_history)),
            (
                "normalizedObjectiveHistory",
                numbers(&m.normalized_objective_history),
            ),
            ("numIterations", Value::Number(m.num_iterations as f64)),
            ("converged", Value::Bool(m.converged)),
            (
                "terminationReason",
                Value::String(m.termination_reason.to_string()),
            ),
            ("startObjectives", numbers(&m.start_objectives)),
            (
                "normalizedStartObjectives",
                numbers(&m.normalized_start_objectives),
            ),
            ("selectedStart", Value::Number(m.selected_start as f64)),
            (
                "rejectedObjective",
                m.rejected_objective.map_or(Value::Null, Value::Number),
            ),
        ])
        .to_json()
    }

    /// Concentrations of new spectra with the resolved spectra fixed.
    pub fn predict(&self, x: &[f64], rows: f64) -> Result<MixtureOutput, JsError> {
        let x = shaped(x, rows, self.0.spectra.cols as f64)?;
        let d = self.0.diagnostics(&x).map_err(js_error)?;
        Ok(MixtureOutput {
            components: d.concentrations.cols,
            concentrations: d.concentrations.data,
            scale: vec![],
            reconstruction: d.reconstruction.data,
            residuals: d.residuals.data,
            q_residuals: d.q_residuals,
            selected: vec![],
            augmentation_scores: vec![],
            augmentation_columns: 0,
            zero_scale: 0,
        })
    }
}

#[cfg(feature = "extra")]
/// `predictionMetrics` of concentrations (rows x cols each) as JSON: RMSE,
/// MAE, Bias, SEP, Syx, R2, Slope, Intercept, ReferenceSD, RPD (one per
/// column), NumSamples.
#[wasm_bindgen(js_name = mixtureMetrics)]
pub fn mixture_metrics(
    truth: &[f64],
    prediction: &[f64],
    rows: f64,
    cols: f64,
) -> Result<String, JsError> {
    let m = prediction_metrics(
        &shaped(truth, rows, cols)?,
        &shaped(prediction, rows, cols)?,
    )
    .map_err(js_error)?;
    Ok(crate::infinities_as_text(obj(vec![
        ("RMSE", numbers(&m.rmse)),
        ("MAE", numbers(&m.mae)),
        ("Bias", numbers(&m.bias)),
        ("SEP", numbers(&m.sep)),
        ("Syx", numbers(&m.syx)),
        ("R2", numbers(&m.r2)),
        ("Slope", numbers(&m.slope)),
        ("Intercept", numbers(&m.intercept)),
        ("ReferenceSD", numbers(&m.reference_sd)),
        ("RPD", numbers(&m.rpd)),
        ("NumSamples", Value::Number(m.num_samples as f64)),
    ]))
    .to_json())
}
