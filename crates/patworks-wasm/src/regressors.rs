//! Bindings for the regressors of wave 7 (`patworks_core::regressors`):
//! HuberPLS, KernelPLS, LSSVM, LocallyWeightedPLS, SPORT, SBC and
//! DomainInvariantPLS. Options arrive checked by `web/patworks.js`; the
//! engine checks them again with PATworks' identifiers. A fitted model
//! stays behind one handle; `details()` returns its properties as JSON.
//! Extras module only.

use super::{js_error, JsError};
use patworks_core::json::Value;
use patworks_core::pipeline::Preprocessing;
use patworks_core::regressors::di_pls::DiPls;
use patworks_core::regressors::huber_pls::{HuberPls, HuberPlsOptions};
use patworks_core::preprocess::portable::encode;
use patworks_core::regressors::kernel::KernelKind;
use patworks_core::regressors::kernel_pls::{KernelPls, KernelPlsOptions};
use patworks_core::regressors::lssvm::{Lssvm, LssvmOptions};
use patworks_core::regressors::lw_pls::{DistanceSpace, LwPls, LwPlsOptions};
use patworks_core::regressors::sbc::{Sbc, SbcOptions};
use patworks_core::regressors::sport::Sport;
use patworks_core::{Error, Mat};
use wasm_bindgen::prelude::*;

enum Inner {
    Huber(HuberPls),
    Kernel(KernelPls),
    Lssvm(Lssvm),
    Lw(LwPls),
    Sport(Sport),
    Sbc(Sbc),
    DiPls(DiPls),
}

/// A fitted regressor of this group.
#[wasm_bindgen]
pub struct RegressorModel(Inner);

impl RegressorModel {
    /// The KernelPLS model, for its sampleDiagnostics (wave 8, models.rs).
    pub(crate) fn kernel_pls(&self) -> Option<&KernelPls> {
        match &self.0 {
            Inner::Kernel(m) => Some(m),
            _ => None,
        }
    }
}

fn shaped(x: &[f64], rows: usize, cols: usize) -> Result<Mat, JsError> {
    Mat::new(rows, cols, x.to_vec()).map_err(js_error)
}

fn rows_in(x: &[f64], rows: usize) -> Result<usize, JsError> {
    if rows == 0 {
        return Ok(0);
    }
    if x.len() % rows != 0 {
        return Err(js_error(Error::new(
            "patworks:arguments:Size",
            format!("{} values do not fill {rows} rows.", x.len()),
        )));
    }
    Ok(x.len() / rows)
}

/// A count crossing as a JS number.
fn count(name: &str, value: f64, minimum: usize) -> Result<usize, JsError> {
    super::whole(name, value, minimum)
}

/// A kernel width: NaN is "auto".
fn width(value: f64) -> Option<f64> {
    if value.is_nan() {
        None
    } else {
        Some(value)
    }
}

fn degree(value: f64) -> Result<i32, JsError> {
    if !(value.is_finite() && value.fract() == 0.0 && value >= 1.0 && value <= 1e6) {
        return Err(js_error(Error::new(
            "MATLAB:validators:mustBePositive",
            "Degree must be a positive whole number.",
        )));
    }
    Ok(value as i32)
}

fn num(x: f64) -> Value {
    Value::Number(x)
}

fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| num(*x)).collect())
}

fn rows_of(m: &Mat) -> Value {
    Value::Array((0..m.rows).map(|i| numbers(m.row(i))).collect())
}

/// What each response has: of one its own, of several a list.
fn per_response(count: usize, of: impl Fn(usize) -> Value) -> Value {
    if count == 1 {
        return of(0);
    }
    Value::Array((0..count).map(of).collect())
}

fn text(s: &str) -> Value {
    Value::String(s.to_string())
}

fn object(members: Vec<(&str, Value)>) -> String {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
    .to_json()
}

#[wasm_bindgen]
impl RegressorModel {
    /// HuberPLS on rows x cols spectra and one response.
    #[wasm_bindgen(js_name = fitHuber)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_huber(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        components: f64,
        scale: bool,
        tuning_constant: f64,
        max_iterations: f64,
        tolerance: f64,
    ) -> Result<RegressorModel, JsError> {
        let x = shaped(x, count("rows", rows, 0)?, count("cols", cols, 0)?)?;
        let options = HuberPlsOptions {
            num_components: count("components", components, 1)?,
            scale,
            tuning_constant,
            max_iterations: count("maxIterations", max_iterations, 1)?,
            tolerance,
        };
        HuberPls::fit(&x, y, &options)
            .map(|m| RegressorModel(Inner::Huber(m)))
            .map_err(js_error)
    }

    /// KernelPLS; `kernel_scale` NaN is "auto". `y` holds `responses` values
    /// a row (one unless given).
    #[wasm_bindgen(js_name = fitKernelPls)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_kernel_pls(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        components: f64,
        kernel: &str,
        kernel_scale: f64,
        degree_value: f64,
        offset: f64,
        scale: bool,
        responses: Option<f64>,
    ) -> Result<RegressorModel, JsError> {
        let x = shaped(x, count("rows", rows, 0)?, count("cols", cols, 0)?)?;
        let y = shaped(y, x.rows, count("responses", responses.unwrap_or(1.0), 1)?)?;
        let options = KernelPlsOptions {
            num_components: count("components", components, 1)?,
            kernel: KernelKind::parse(kernel, false).map_err(js_error)?,
            kernel_scale: width(kernel_scale),
            degree: degree(degree_value)?,
            offset,
            scale,
        };
        KernelPls::fit_responses(&x, &y, &options)
            .map(|m| RegressorModel(Inner::Kernel(m)))
            .map_err(js_error)
    }

    /// LSSVM; `kernel_scale` NaN is "auto".
    #[wasm_bindgen(js_name = fitLssvm)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_lssvm(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        gamma: f64,
        kernel: &str,
        kernel_scale: f64,
        degree_value: f64,
        coef0: f64,
        scale: bool,
        cache_size_mb: f64,
    ) -> Result<RegressorModel, JsError> {
        let x = shaped(x, count("rows", rows, 0)?, count("cols", cols, 0)?)?;
        let options = LssvmOptions {
            gamma,
            kernel: KernelKind::parse(kernel, true).map_err(js_error)?,
            kernel_scale: width(kernel_scale),
            degree: degree(degree_value)?,
            coef0,
            scale,
            cache_size_mb,
        };
        Lssvm::fit(&x, y, &options)
            .map(|m| RegressorModel(Inner::Lssvm(m)))
            .map_err(js_error)
    }

    /// LocallyWeightedPLS; `neighbors` and `localization` may be Infinity,
    /// `global_components` NaN is "as components". `y` as for KernelPLS.
    #[wasm_bindgen(js_name = fitLwPls)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_lw_pls(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        components: f64,
        neighbors: f64,
        localization: f64,
        distance_space: &str,
        distance: &str,
        global_components: f64,
        scale: bool,
        responses: Option<f64>,
    ) -> Result<RegressorModel, JsError> {
        let x = shaped(x, count("rows", rows, 0)?, count("cols", cols, 0)?)?;
        let y = shaped(y, x.rows, count("responses", responses.unwrap_or(1.0), 1)?)?;
        let space = match distance_space {
            "scores" => DistanceSpace::Scores,
            "x" => DistanceSpace::X,
            _ => {
                return Err(js_error(Error::new(
                    "MATLAB:validators:mustBeMember",
                    "DistanceSpace must be \"scores\" or \"x\".",
                )))
            }
        };
        let mahalanobis = match distance {
            "euclidean" => false,
            "mahalanobis" => true,
            _ => {
                return Err(js_error(Error::new(
                    "MATLAB:validators:mustBeMember",
                    "Distance must be \"euclidean\" or \"mahalanobis\".",
                )))
            }
        };
        let options = LwPlsOptions {
            num_components: count("components", components, 1)?,
            num_neighbors: neighbors,
            localization,
            distance_space: space,
            mahalanobis,
            num_global_components: if global_components.is_nan() {
                None
            } else {
                Some(count("globalComponents", global_components, 0)?)
            },
            scale,
        };
        LwPls::fit_responses(&x, &y, &options)
            .map(|m| RegressorModel(Inner::Lw(m)))
            .map_err(js_error)
    }

    /// SPORT: `views_json` is a JSON list with, per view, null (the raw
    /// spectra) or a list of preprocessing steps; `axis` the spectra's axis
    /// (empty: none).
    #[wasm_bindgen(js_name = fitSport)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_sport(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        views_json: &str,
        components: &[f64],
    ) -> Result<RegressorModel, JsError> {
        let x = shaped(x, count("rows", rows, 0)?, count("cols", cols, 0)?)?;
        let parsed = Value::parse(views_json).map_err(js_error)?;
        let items = parsed.as_array().ok_or_else(|| {
            js_error(Error::new(
                "patworks:regression:SpectralView",
                "Views must be a list.",
            ))
        })?;
        let views = items
            .iter()
            .map(|v| match v {
                Value::Null => Ok(None),
                other => Preprocessing::from_json(other).map(Some),
            })
            .collect::<Result<Vec<_>, _>>()
            .map_err(js_error)?;
        let counts = components
            .iter()
            .map(|c| count("components", *c, 0))
            .collect::<Result<Vec<_>, _>>()?;
        let axis = if axis.is_empty() { None } else { Some(axis) };
        Sport::fit(&x, y, &views, &counts, axis)
            .map(|m| RegressorModel(Inner::Sport(m)))
            .map_err(js_error)
    }

    /// SBC on noise spectra (no responses).
    #[wasm_bindgen(js_name = fitSbc)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_sbc(
        x: &[f64],
        rows: f64,
        cols: f64,
        analyte_spectrum: &[f64],
        num_noise_components: f64,
        regularization: f64,
        center: bool,
        scale: bool,
        concentration_offset: f64,
    ) -> Result<RegressorModel, JsError> {
        let x = shaped(x, count("rows", rows, 0)?, count("cols", cols, 0)?)?;
        let options = SbcOptions {
            analyte_spectrum: analyte_spectrum.to_vec(),
            num_noise_components: count("numNoiseComponents", num_noise_components, 0)?,
            regularization,
            center,
            scale,
            concentration_offset,
        };
        Sbc::fit(&x, &options)
            .map(|m| RegressorModel(Inner::Sbc(m)))
            .map_err(js_error)
    }

    /// DomainInvariantPLS on source rows (with responses) and target rows.
    #[wasm_bindgen(js_name = fitDiPls)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_di_pls(
        source: &[f64],
        y: &[f64],
        source_rows: f64,
        cols: f64,
        target: &[f64],
        target_rows: f64,
        components: f64,
        regularization: f64,
    ) -> Result<RegressorModel, JsError> {
        let cols = count("cols", cols, 0)?;
        let source = shaped(source, count("rows", source_rows, 0)?, cols)?;
        let target_rows = count("rows", target_rows, 0)?;
        let target = if target.len() == target_rows * cols {
            shaped(target, target_rows, cols)?
        } else {
            // A target of another width: PATworks' TransferData.
            let width = if target_rows == 0 {
                0
            } else {
                target.len() / target_rows
            };
            shaped(target, target_rows, width)?
        };
        DiPls::fit(
            &source,
            y,
            &target,
            count("components", components, 1)?,
            regularization,
        )
        .map(|m| RegressorModel(Inner::DiPls(m)))
        .map_err(js_error)
    }

    /// Predictions for row-major rows of the fitted width, every response of
    /// a row beside each other.
    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let m = shaped(x, rows, rows_in(x, rows)?)?;
        match &self.0 {
            Inner::Huber(model) => model.predict(&m),
            Inner::Kernel(model) => model.predict(&m),
            Inner::Lssvm(model) => model.predict(&m),
            Inner::Lw(model) => model.predict(&m),
            Inner::Sport(model) => model.predict(&m).map(|(v, _)| v),
            Inner::Sbc(model) => model.predict(&m),
            Inner::DiPls(model) => model.predict(&m, true),
        }
        .map_err(js_error)
    }

    /// LSSVM: the model as the stages of an exported program, for
    /// `ExportProgram.ofMachine`.
    pub fn portable(&self) -> Result<Vec<f64>, JsError> {
        match &self.0 {
            Inner::Lssvm(model) => model.portable().map(|stages| encode(&stages)),
            _ => Err(Error::new(
                "patworks:io:UnsupportedExport",
                "This model cannot be exported.",
            )),
        }
        .map_err(js_error)
    }

    /// DomainInvariantPLS: predictions centred on the target (or source) mean.
    #[wasm_bindgen(js_name = predictDomain)]
    pub fn predict_domain(
        &self,
        x: &[f64],
        rows: usize,
        target: bool,
    ) -> Result<Vec<f64>, JsError> {
        let m = shaped(x, rows, rows_in(x, rows)?)?;
        match &self.0 {
            Inner::DiPls(model) => model.predict(&m, target).map_err(js_error),
            _ => self.predict(x, rows),
        }
    }

    /// Scores of new rows (HuberPLS, KernelPLS), row-major rows x components.
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let m = shaped(x, rows, rows_in(x, rows)?)?;
        match &self.0 {
            Inner::Huber(model) => model.transform(&m).map(|t| t.data),
            Inner::Kernel(model) => model.transform(&m).map(|t| t.data),
            _ => Err(Error::new(
                "patworks:estimator:Unsupported",
                "This model has no scores.",
            )),
        }
        .map_err(js_error)
    }

    /// SPORT: each view's contribution, row-major rows x views.
    pub fn contributions(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let m = shaped(x, rows, rows_in(x, rows)?)?;
        match &self.0 {
            Inner::Sport(model) => model.predict(&m).map(|(_, c)| c.data).map_err(js_error),
            _ => Err(js_error(Error::new(
                "patworks:estimator:Unsupported",
                "Only SPORT has contributions.",
            ))),
        }
    }

    /// LocallyWeightedPLS: predictions with the neighbours (0-based), their
    /// weights, the effective number of neighbours and the components used.
    #[wasm_bindgen(js_name = localDetails)]
    pub fn local_details(&self, x: &[f64], rows: usize) -> Result<String, JsError> {
        let m = shaped(x, rows, rows_in(x, rows)?)?;
        let Inner::Lw(model) = &self.0 else {
            return Err(js_error(Error::new(
                "patworks:estimator:Unsupported",
                "Only LocallyWeightedPLS has local details.",
            )));
        };
        let d = model.predict_details(&m).map_err(js_error)?;
        Ok(object(vec![
            ("predictions", numbers(&d.values)),
            (
                "neighborIndices",
                Value::Array(
                    d.neighbor_indices
                        .iter()
                        .map(|r| Value::Array(r.iter().map(|i| num(*i as f64)).collect()))
                        .collect(),
                ),
            ),
            (
                "weights",
                Value::Array(d.weights.iter().map(|r| numbers(r)).collect()),
            ),
            ("effectiveNumNeighbors", numbers(&d.effective_num_neighbors)),
            (
                "numComponentsUsed",
                Value::Array(
                    d.num_components_used
                        .iter()
                        .map(|c| num(*c as f64))
                        .collect(),
                ),
            ),
        ]))
    }

    /// Of an SBC the directions of the noise that it keeps, variables x
    /// directions, row-major; else empty.
    #[wasm_bindgen(getter, js_name = noiseLoadings)]
    pub fn noise_loadings(&self) -> Vec<f64> {
        match &self.0 {
            Inner::Sbc(m) => m.noise_loadings.data.clone(),
            _ => Vec::new(),
        }
    }

    /// The fitted model's properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> String {
        match &self.0 {
            Inner::Huber(m) => object(vec![
                ("kind", text("HuberPLS")),
                ("coef", numbers(&m.coef)),
                ("intercept", num(m.intercept)),
                ("xMean", numbers(&m.x_mean)),
                ("xScale", numbers(&m.x_scale)),
                ("yMean", num(m.y_mean)),
                ("trainingWeights", numbers(&m.training_weights)),
                ("residualScale", num(m.residual_scale)),
                ("numIterations", num(m.num_iterations as f64)),
                ("weightChange", num(m.weight_change)),
                ("converged", Value::Bool(m.converged)),
                ("terminationReason", text(m.termination_reason)),
                ("numComponentsFitted", num(m.num_components_fitted as f64)),
                ("xRotations", rows_of(&m.x_rotations)),
            ]),
            Inner::Kernel(m) => object(vec![
                ("kind", text("KernelPLS")),
                ("fittedKernelScale", num(m.fitted_kernel_scale)),
                ("numComponentsFitted", num(m.num_components_fitted as f64)),
                (
                    "dualCoefficients",
                    per_response(m.y_mean.len(), |k| numbers(&m.dual_coefficients.column(k))),
                ),
                ("xScores", rows_of(&m.x_scores)),
                ("yScores", rows_of(&m.y_scores)),
                ("xMean", numbers(&m.x_mean)),
                ("xScale", numbers(&m.x_scale)),
                ("yMean", per_response(m.y_mean.len(), |k| num(m.y_mean[k]))),
                ("kernelMean", num(m.kernel_mean)),
            ]),
            Inner::Lssvm(m) => object(vec![
                ("kind", text("LSSVM")),
                ("alpha", numbers(&m.alpha)),
                ("bias", num(m.bias)),
                ("looResiduals", numbers(&m.loo_residuals)),
                ("looPredictions", numbers(&m.loo_predictions)),
                ("press", num(m.press)),
                ("rmseLoo", num(m.rmse_loo)),
                ("coef", m.coef.as_deref().map_or(Value::Null, numbers)),
                ("intercept", m.intercept.map_or(Value::Null, num)),
                ("solver", text(m.solver)),
                (
                    "fittedKernelScale",
                    m.fitted_kernel_scale.map_or(Value::Null, num),
                ),
                ("xMean", numbers(&m.x_mean)),
                ("xScale", numbers(&m.x_scale)),
            ]),
            Inner::Lw(m) => object(vec![
                ("kind", text("LocallyWeightedPLS")),
                ("appliedRegularization", num(m.applied_regularization)),
                ("numSamples", num(m.training_x.rows as f64)),
                ("xMean", numbers(&m.x_mean)),
                ("xScale", numbers(&m.x_scale)),
                ("coordinates", rows_of(&m.coordinates)),
            ]),
            Inner::Sport(m) => object(vec![
                ("kind", text("SPORT")),
                (
                    "numComponentsFitted",
                    Value::Array(
                        m.num_components_fitted()
                            .iter()
                            .map(|c| num(*c as f64))
                            .collect(),
                    ),
                ),
                ("yMean", num(m.y_mean)),
                (
                    "xScores",
                    Value::Array(
                        m.views
                            .iter()
                            .map(|v| match v {
                                Some(v) => {
                                    let cols: Vec<Vec<f64>> = (0..v.retained)
                                        .map(|a| v.model.x_scores.column(a))
                                        .collect();
                                    rows_of(&Mat::from_columns(v.model.x_scores.rows, &cols))
                                }
                                None => Value::Null,
                            })
                            .collect(),
                    ),
                ),
                (
                    "blockMeans",
                    Value::Array(
                        m.views
                            .iter()
                            .map(|v| v.as_ref().map_or(Value::Null, |v| numbers(&v.block_mean)))
                            .collect(),
                    ),
                ),
            ]),
            Inner::Sbc(m) => object(vec![
                ("kind", text("SBC")),
                ("coef", numbers(&m.coef)),
                ("intercept", num(m.intercept)),
                ("unitResponse", num(m.unit_response)),
                ("sensitivity", num(m.sensitivity)),
                ("noiseVariance", num(m.noise_variance)),
                ("noiseStandardDeviation", num(m.noise_standard_deviation)),
                ("noiseEigenvalues", numbers(&m.noise_eigenvalues)),
                ("noiseRank", num(m.noise_rank as f64)),
                (
                    "numNoiseComponentsFitted",
                    num(m.num_noise_components_fitted as f64),
                ),
                (
                    "explainedNoiseVarianceFraction",
                    num(m.explained_noise_variance_fraction),
                ),
                ("conditionNumber", num(m.condition_number)),
                ("covarianceMode", text(m.covariance_mode)),
                ("noiseMean", numbers(&m.noise_mean)),
            ]),
            Inner::DiPls(m) => object(vec![
                ("kind", text("DomainInvariantPLS")),
                ("coef", numbers(&m.coef)),
                ("sourceMean", numbers(&m.source_mean)),
                ("targetMean", numbers(&m.target_mean)),
                ("yMean", num(m.y_mean)),
                ("sourceScoreVariance", numbers(&m.source_score_variance)),
                ("targetScoreVariance", numbers(&m.target_score_variance)),
                ("numComponentsFitted", num(m.num_components_fitted as f64)),
            ]),
        }
    }
}
