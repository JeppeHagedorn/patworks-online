//! Bindings for the influence and sample diagnostics of batch 2: PATworks'
//! `regressionInfluence` and `CooksDistance`, `StudentizedResiduals`,
//! `sampleDiagnostics`, `latentDiagnostics` and `scoreEllipse`
//! (`patworks_core::{influence, sample_diagnostics, latent_diagnostics}`).
//!
//! Every call returns a [`Diagnostics`]: numbers (f64, so NaN and
//! infinities cross unchanged), byte codes and a JSON text, laid out as each
//! method documents; `web/patworks.js` unpacks them. Counts cross as JS
//! numbers (f64) and are checked by `whole`, so 2^32 + 2 cannot wrap to 2.

use super::models::PcaEstimator;
use super::{js_error, matrix_of, whole, JsError, MlrModel, PcaModel, PcrModel, Pls2Model, PlsModel};
use patworks_core as core;
use patworks_core::influence::{CooksDistance, Influence, RefitPlan, Regression};
use patworks_core::json::Value;
use patworks_core::outliers::Latent;
use patworks_core::sample_diagnostics::{SampleDiagnosticsOptions, StudentizedResiduals};
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

/// A packed diagnostics result (layout: see the method that made it).
#[wasm_bindgen]
pub struct Diagnostics {
    numbers: Vec<f64>,
    codes: Vec<u8>,
    text: String,
}

#[wasm_bindgen]
impl Diagnostics {
    #[wasm_bindgen(getter)]
    pub fn numbers(&self) -> Vec<f64> {
        self.numbers.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn codes(&self) -> Vec<u8> {
        self.codes.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn text(&self) -> String {
        self.text.clone()
    }
}

/// Counts or indices given as JS numbers; empty means none given.
fn counts(name: &str, values: &[f64], minimum: usize) -> Result<Option<Vec<usize>>, JsError> {
    if values.is_empty() {
        return Ok(None);
    }
    values
        .iter()
        .map(|&v| whole(name, v, minimum))
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// The deletion-refit inputs: raw calibration rows, the steps (JSON) and what
/// they read (groups, nuisance matrices, shapes), all as
/// `SupervisedPreprocessor.fitGrouped` takes them, the axis (empty for none),
/// and the responses they learn from where the model has one of several.
struct Refit {
    x: Mat,
    chain: core::supervised_pipeline::Chain,
    groups: Option<Vec<usize>>,
    axis: Vec<f64>,
    rows: Option<Vec<usize>>,
    responses: Option<Mat>,
}

#[allow(clippy::too_many_arguments)]
fn refit_of(
    refit: bool,
    steps_json: &str,
    raw: &[f64],
    rows: f64,
    raw_cols: f64,
    axis: &[f64],
    refit_rows: &[f64],
    groups: &[u32],
    nuisance: Vec<f64>,
    shapes: &[u32],
    learned: Option<Vec<f64>>,
) -> Result<Option<Refit>, JsError> {
    if !refit {
        return Ok(None);
    }
    Ok(Some(Refit {
        x: matrix_of(raw, rows, raw_cols)?,
        chain: crate::orthogonal::chain_of(steps_json, nuisance, shapes)?,
        groups: crate::orthogonal::groups_of(groups),
        axis: axis.to_vec(),
        rows: counts("refit rows", refit_rows, 0)?,
        responses: learned
            .map(|y| matrix_of(&y, rows, (y.len() as f64 / rows).floor()))
            .transpose()?,
    }))
}

impl Refit {
    fn plan(&self) -> RefitPlan<'_> {
        RefitPlan {
            x: &self.x,
            axis: (!self.axis.is_empty()).then_some(self.axis.as_slice()),
            chain: &self.chain,
            groups: self.groups.as_deref(),
            rows: self.rows.as_deref(),
            responses: self.responses.as_ref(),
        }
    }
}

/// regressionInfluence / CooksDistance. Numbers: `[n, q, paths,
/// threshold, critical value]`, then per path `[count, design rank,
/// residual df, valid]`, then per path the n x q Cook's distances, the n
/// leverages, the n x q residuals, the n x q least-squares fit, the q error
/// variances, then (detector only) per path the n x q labels. Codes: per
/// path, per row and response, bit 0 defined, bit 1 high leverage, bit 2
/// perfect fit of the response; then per path and row the refit status (0
/// none, 1 ok, 2 failed, 3 unstable deleted components, 4 deleted design not
/// estimable, 5 not requested). Text: JSON `{definition, failures}`, the
/// failures `[[row, id, message], ...]` of the refits that failed.
#[allow(clippy::too_many_arguments)]
fn influence(
    model: Regression,
    x: &[f64],
    rows: f64,
    y: &[f64],
    components: &[f64],
    detector: bool,
    threshold: f64,
    refit: Option<Refit>,
) -> Result<Diagnostics, JsError> {
    let x = matrix_of(x, rows, model.num_features() as f64)?;
    let y = matrix_of(y, rows, model.num_responses() as f64)?;
    let components = counts("components", components, 1)?;
    let plan = refit.as_ref().map(Refit::plan);
    let (data, critical, labels): (Influence, f64, Option<Vec<Mat>>) = if detector {
        let threshold = (!threshold.is_nan()).then_some(threshold);
        let d = CooksDistance::fit(
            model,
            &x,
            &y,
            components.as_deref(),
            threshold,
            plan.as_ref(),
        )
        .map_err(js_error)?;
        let labels = d.labels();
        (d.statistics, d.critical_value, Some(labels))
    } else {
        let d = core::influence::regression_influence(
            model,
            &x,
            &y,
            components.as_deref(),
            plan.as_ref(),
        )
        .map_err(js_error)?;
        let t = d.threshold;
        (d, t, None)
    };
    let (n, q, paths) = (data.num_samples, data.num_responses, data.counts.len());
    let mut numbers = vec![n as f64, q as f64, paths as f64, data.threshold, critical];
    for p in 0..paths {
        numbers.extend([
            data.counts[p] as f64,
            data.design_rank[p] as f64,
            data.residual_df[p] as f64,
            f64::from(u8::from(data.valid_components[p])),
        ]);
    }
    for p in 0..paths {
        numbers.extend(&data.cooks_distance[p].data);
        numbers.extend(&data.leverage[p]);
        numbers.extend(&data.residuals[p].data);
        numbers.extend(&data.predictions[p].data);
        numbers.extend(&data.error_variance[p]);
    }
    for m in labels.iter().flatten() {
        numbers.extend(&m.data);
    }
    let mut codes = Vec::with_capacity(paths * n * (q + 1));
    for p in 0..paths {
        for i in 0..n {
            for k in 0..q {
                codes.push(
                    u8::from(data.defined[p][i * q + k])
                        | u8::from(data.high_leverage[p][i]) << 1
                        | u8::from(data.perfect_fit[p][k]) << 2,
                );
            }
        }
    }
    for p in 0..paths {
        codes.extend(data.refit_status[p].iter().map(|s| *s as u8));
    }
    let failures: Vec<Value> = data
        .refit_errors
        .iter()
        .enumerate()
        .filter_map(|(row, e)| {
            e.as_ref().map(|(id, message)| {
                Value::Array(vec![
                    Value::Number(row as f64),
                    Value::String(id.clone()),
                    Value::String(message.clone()),
                ])
            })
        })
        .collect();
    let text = Value::Object(vec![
        ("definition".into(), Value::String(data.definition().into())),
        ("failures".into(), Value::Array(failures)),
    ]);
    Ok(Diagnostics {
        numbers,
        codes,
        text: text.to_json(),
    })
}

/// StudentizedResiduals fitted on the calibration rows. Numbers: `[n, m, q,
/// critical value]`, the q spreads, the n x q calibration (workset) values,
/// then the m x q values of the other rows as new samples.
#[allow(clippy::too_many_arguments)]
fn studentized(
    model: Regression,
    x: &[f64],
    rows: f64,
    y: &[f64],
    other: &[f64],
    other_rows: f64,
    other_y: &[f64],
    confidence: f64,
) -> Result<Diagnostics, JsError> {
    let (p, q) = (model.num_features() as f64, model.num_responses() as f64);
    let (x, y) = (matrix_of(x, rows, p)?, matrix_of(y, rows, q)?);
    let (xo, yo) = (
        matrix_of(other, other_rows, p)?,
        matrix_of(other_y, other_rows, q)?,
    );
    let d = StudentizedResiduals::fit(model, &x, &y, confidence).map_err(js_error)?;
    let mut numbers = vec![x.rows as f64, xo.rows as f64, q, d.critical_value];
    numbers.extend(&d.spread);
    numbers.extend(d.values(model, &x, &y, true).map_err(js_error)?);
    if xo.rows > 0 {
        numbers.extend(d.values(model, &xo, &yo, false).map_err(js_error)?);
    }
    Ok(Diagnostics {
        numbers,
        codes: Vec::new(),
        text: String::new(),
    })
}

/// sampleDiagnostics. Numbers: the limits `[T² calibration, T² prediction,
/// Q critical, Cook cutoff, studentized cutoff, confidence, training rows,
/// components, stable components]`, then per row (training rows, then the
/// others) `[reference, predicted, residual, leverage, studentized, T², Q,
/// Cook, reduced T², reduced Q, normalized Cook, |studentized|]`. Codes: the
/// archetype of each row (0 inlier, 1 good leverage, 2 spectral residual,
/// 3 influential assay suspect, 4 not assessed). Text: the model kind.
#[allow(clippy::too_many_arguments)]
fn sample(
    model: Regression,
    x: &[f64],
    rows: f64,
    y: &[f64],
    other: &[f64],
    other_rows: f64,
    other_y: &[f64],
    confidence: f64,
    response: f64,
    refit: Option<Refit>,
) -> Result<Diagnostics, JsError> {
    let (p, q) = (model.num_features() as f64, model.num_responses() as f64);
    let (x, y) = (matrix_of(x, rows, p)?, matrix_of(y, rows, q)?);
    let (xo, yo) = (
        matrix_of(other, other_rows, p)?,
        matrix_of(other_y, other_rows, q)?,
    );
    let plan = refit.as_ref().map(Refit::plan);
    let options = SampleDiagnosticsOptions {
        confidence,
        response: whole("response", response, 1)? - 1,
        refit: plan.as_ref(),
    };
    let d = core::sample_diagnostics::sample_diagnostics(model, &x, &y, &xo, &yo, options)
        .map_err(js_error)?;
    let l = &d.limits;
    let mut numbers = vec![
        l.t2_calibration_limit,
        l.t2_prediction_limit,
        l.q_critical,
        l.cooks_d_cutoff,
        l.studentized_cutoff,
        l.confidence,
        l.num_training as f64,
        l.num_components as f64,
        l.stable_components as f64,
    ];
    let mut codes = Vec::with_capacity(d.rows.len());
    for r in &d.rows {
        numbers.extend([
            r.reference,
            r.predicted,
            r.residual,
            r.leverage,
            r.studentized_residual,
            r.t2,
            r.q,
            r.cooks_distance,
            r.reduced_t2,
            r.reduced_q,
            r.normalized_cooks_d,
            r.abs_studentized_y,
        ]);
        codes.push(r.archetype as u8);
    }
    Ok(Diagnostics {
        numbers,
        codes,
        text: d.model_kind.to_string(),
    })
}

/// latentDiagnostics. Numbers: `[k, stable components]`, the k counts, the
/// k Q limits, the k T² limits, then per cohort (calibration, test,
/// validation; m rows each, `[m]` first) its m x k Q, T², T² increments and
/// scores. Codes: per count, 1 when valid. Text: JSON `{kind, label,
/// reasons}`.
#[allow(clippy::too_many_arguments)]
fn latent(
    model: Latent,
    width: usize,
    x: &[f64],
    rows: f64,
    test: &[f64],
    test_rows: f64,
    validation: &[f64],
    validation_rows: f64,
    components: &[f64],
    confidence: f64,
) -> Result<Diagnostics, JsError> {
    let w = width as f64;
    let x = matrix_of(x, rows, w)?;
    let test = matrix_of(test, test_rows, w)?;
    let validation = matrix_of(validation, validation_rows, w)?;
    let components = counts("components", components, 1)?;
    let d = core::latent_diagnostics::latent_diagnostics(
        model,
        &x,
        &[&test, &validation],
        components.as_deref(),
        confidence,
    )
    .map_err(js_error)?;
    let k = d.components.len();
    let mut numbers = vec![k as f64, d.num_stable_components as f64];
    numbers.extend(d.components.iter().map(|c| *c as f64));
    numbers.extend(&d.q_limit);
    numbers.extend(&d.t2_limit);
    for c in std::iter::once(&d.calibration).chain(&d.others) {
        numbers.push(c.q.rows as f64);
        for m in [&c.q, &c.t2, &c.t2_increment, &c.scores] {
            numbers.extend(&m.data);
        }
    }
    let text = Value::Object(vec![
        ("kind".into(), Value::String(d.kind.into())),
        ("label".into(), Value::String(d.component_label.into())),
        (
            "reasons".into(),
            Value::Array(
                d.invalid_reasons
                    .iter()
                    .map(|r| Value::String((*r).into()))
                    .collect(),
            ),
        ),
    ])
    .to_json();
    Ok(Diagnostics {
        numbers,
        codes: d.valid_components.iter().map(|v| u8::from(*v)).collect(),
        text,
    })
}

/// scoreEllipse of the rows x cols `scores` (PATworks
/// `patworks.outliers.scoreEllipse`); `components` 1-based; `points`
/// point_rows x point_cols (0 rows: none). Numbers: `[k,
/// limit]`, the k centre values, the k x k covariance, the k radii, then the
/// curve (num_vertices x 2, or the interval [low, high] for one component).
/// Codes: 1 for each point beyond the limit.
#[wasm_bindgen(js_name = scoreEllipse)]
#[allow(clippy::too_many_arguments)]
pub fn score_ellipse(
    scores: &[f64],
    rows: f64,
    cols: f64,
    components: &[f64],
    confidence: f64,
    points: &[f64],
    point_rows: f64,
    point_cols: f64,
    num_vertices: f64,
) -> Result<Diagnostics, JsError> {
    let scores = matrix_of(scores, rows, cols)?;
    let points = matrix_of(points, point_rows, point_cols)?;
    let components = counts("components", components, 1)?.unwrap_or_default();
    let columns: Vec<usize> = components.iter().map(|c| c - 1).collect();
    let e = core::latent_diagnostics::score_ellipse(
        &scores,
        &columns,
        confidence,
        (points.rows > 0).then_some(&points),
        whole("numVertices", num_vertices, 3)?,
    )
    .map_err(js_error)?;
    let mut numbers = vec![e.center.len() as f64, e.limit];
    numbers.extend(&e.center);
    numbers.extend(&e.covariance.data);
    numbers.extend(&e.radii);
    numbers.extend(&e.curve.data);
    Ok(Diagnostics {
        numbers,
        codes: e.outside.iter().map(|o| u8::from(*o)).collect(),
        text: String::new(),
    })
}

/// The methods every regression binding shares.
macro_rules! regression_methods {
    ($model:ident, $variant:ident) => {
        #[wasm_bindgen]
        impl $model {
            /// regressionInfluence (or, with `detector`, CooksDistance with
            /// `threshold`, NaN for 4/N) of the calibration rows `x` (model
            /// input) and their responses `y` (rows x q). `components`:
            /// counts (empty: all). With `refit`, the deletion refits of the
            /// raw rows `raw` through `steps_json` (rows `refit_rows`,
            /// 0-based; empty: all). See [`Diagnostics`] for the layout.
            #[wasm_bindgen(js_name = regressionInfluence)]
            #[allow(clippy::too_many_arguments)]
            pub fn regression_influence(
                &self,
                x: &[f64],
                rows: f64,
                y: &[f64],
                components: &[f64],
                detector: bool,
                threshold: f64,
                refit: bool,
                steps_json: &str,
                raw: &[f64],
                raw_cols: f64,
                axis: &[f64],
                refit_rows: &[f64],
                groups: &[u32],
                nuisance: Vec<f64>,
                shapes: &[u32],
                learned: Option<Vec<f64>>,
            ) -> Result<Diagnostics, JsError> {
                let refit = refit_of(
                    refit, steps_json, raw, rows, raw_cols, axis, refit_rows, groups, nuisance,
                    shapes, learned,
                )?;
                influence(
                    Regression::$variant(&self.0),
                    x,
                    rows,
                    y,
                    components,
                    detector,
                    threshold,
                    refit,
                )
            }
        }
    };
}

/// The methods of the latent regression bindings.
macro_rules! latent_methods {
    ($model:ident, $variant:ident) => {
        #[wasm_bindgen]
        impl $model {
            /// sampleDiagnostics of the calibration rows `x`, `y` and the
            /// other rows `other`, `other_y` (NaN: no reference); `response`
            /// 1-based. Refit arguments as in `regressionInfluence`.
            #[wasm_bindgen(js_name = sampleDiagnostics)]
            #[allow(clippy::too_many_arguments)]
            pub fn sample_diagnostics(
                &self,
                x: &[f64],
                rows: f64,
                y: &[f64],
                other: &[f64],
                other_rows: f64,
                other_y: &[f64],
                confidence: f64,
                response: f64,
                refit: bool,
                steps_json: &str,
                raw: &[f64],
                raw_cols: f64,
                axis: &[f64],
                groups: &[u32],
                nuisance: Vec<f64>,
                shapes: &[u32],
                learned: Option<Vec<f64>>,
            ) -> Result<Diagnostics, JsError> {
                let refit = refit_of(
                    refit, steps_json, raw, rows, raw_cols, axis, &[], groups, nuisance, shapes,
                    learned,
                )?;
                sample(
                    Regression::$variant(&self.0),
                    x,
                    rows,
                    y,
                    other,
                    other_rows,
                    other_y,
                    confidence,
                    response,
                    refit,
                )
            }

            /// latentDiagnostics with the reference rows `x` and the test and
            /// validation cohorts (0 rows: none); `components` counts (empty:
            /// every valid one).
            #[wasm_bindgen(js_name = latentDiagnostics)]
            #[allow(clippy::too_many_arguments)]
            pub fn latent_diagnostics(
                &self,
                x: &[f64],
                rows: f64,
                test: &[f64],
                test_rows: f64,
                validation: &[f64],
                validation_rows: f64,
                components: &[f64],
                confidence: f64,
            ) -> Result<Diagnostics, JsError> {
                latent(
                    Latent::$variant(&self.0),
                    self.0.x_mean.len(),
                    x,
                    rows,
                    test,
                    test_rows,
                    validation,
                    validation_rows,
                    components,
                    confidence,
                )
            }
        }
    };
}

regression_methods!(MlrModel, Mlr);
regression_methods!(PcrModel, Pcr);
regression_methods!(PlsModel, Pls);
regression_methods!(Pls2Model, Pls2);
latent_methods!(PcrModel, Pcr);
latent_methods!(PlsModel, Pls);
latent_methods!(Pls2Model, Pls2);

/// StudentizedResiduals of the PLS bindings.
macro_rules! studentized_method {
    ($model:ident, $variant:ident) => {
        #[wasm_bindgen]
        impl $model {
            /// StudentizedResiduals fitted on the calibration rows `x`, `y`;
            /// `other`, `other_y` scored as new samples.
            #[wasm_bindgen(js_name = studentizedResiduals)]
            #[allow(clippy::too_many_arguments)]
            pub fn studentized_residuals(
                &self,
                x: &[f64],
                rows: f64,
                y: &[f64],
                other: &[f64],
                other_rows: f64,
                other_y: &[f64],
                confidence: f64,
            ) -> Result<Diagnostics, JsError> {
                studentized(
                    Regression::$variant(&self.0),
                    x,
                    rows,
                    y,
                    other,
                    other_rows,
                    other_y,
                    confidence,
                )
            }
        }
    };
}

studentized_method!(PlsModel, Pls);
studentized_method!(Pls2Model, Pls2);

/// latentDiagnostics of a PCA (see `PlsModel.latentDiagnostics`).
macro_rules! pca_latent_method {
    ($model:ident, |$m:ident| $pca:expr) => {
        #[wasm_bindgen]
        impl $model {
            #[wasm_bindgen(js_name = latentDiagnostics)]
            #[allow(clippy::too_many_arguments)]
            pub fn latent_diagnostics(
                &self,
                x: &[f64],
                rows: f64,
                test: &[f64],
                test_rows: f64,
                validation: &[f64],
                validation_rows: f64,
                components: &[f64],
                confidence: f64,
            ) -> Result<Diagnostics, JsError> {
                let $m = self;
                let pca = $pca;
                latent(
                    Latent::Pca(pca),
                    pca.mean.len(),
                    x,
                    rows,
                    test,
                    test_rows,
                    validation,
                    validation_rows,
                    components,
                    confidence,
                )
            }
        }
    };
}

pca_latent_method!(PcaModel, |m| &m.0);
pca_latent_method!(PcaEstimator, |m| &m.0.pca);
