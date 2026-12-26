//! Bindings for `patworks_core::robust`.

use super::{num, numbers, object, rows_of, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::latent_diagnostics::LatentDiagnostics;
use patworks_core::model_completions::{prediction_metrics, r2_score};
use patworks_core::robust::rsimpls::Archetype;
use patworks_core::robust::{RobustPca, RobustPcaOptions, RobustPls, RobustPlsOptions};
use patworks_core::{Error, Mat};
use wasm_bindgen::prelude::*;

/// A fitted RobustPCA.
#[wasm_bindgen]
pub struct RobustPcaModel(RobustPca);

fn seed_of(seed: f64) -> Result<u32, JsError> {
    u32::try_from(whole("seed", seed, 0)?).map_err(|_| {
        js_error(Error::new(
            "MATLAB:validators:mustBeInRange",
            "seed must be a whole number from 0 to 4294967295.",
        ))
    })
}

/// 1 for a row that is in, else 0.
fn flags(mask: &[bool]) -> Vec<f64> {
    mask.iter().map(|i| f64::from(u8::from(*i))).collect()
}

/// Q and T² along the components, as `latentDiagnostics` of the other models
/// gives them.
#[wasm_bindgen]
pub struct RobustPath {
    text: String,
    numbers: Vec<f64>,
}

#[wasm_bindgen]
impl RobustPath {
    /// JSON `{ kind, componentLabel, components, validComponents,
    /// invalidReasons, stableComponents }`.
    #[wasm_bindgen(getter)]
    pub fn text(&self) -> String {
        self.text.clone()
    }

    /// The k limits of Q and those of T², then of every cohort its rows x k Q,
    /// T², increments of T² and scores.
    #[wasm_bindgen(getter)]
    pub fn numbers(&self) -> Vec<f64> {
        self.numbers.clone()
    }
}

impl RobustPath {
    /// `run(reference, others, components)` on the cohorts in `x`, one after
    /// the other with `rows` rows each, the reference first.
    fn of(
        x: &[f64],
        rows: &[usize],
        components: &[usize],
        run: impl Fn(&Mat, &[&Mat], Option<&[usize]>) -> patworks_core::Result<LatentDiagnostics>,
    ) -> Result<RobustPath, JsError> {
        let width = x.len() / rows.iter().sum::<usize>().max(1);
        let mut cohorts = Vec::with_capacity(rows.len());
        let mut from = 0;
        for n in rows {
            let to = from + n * width;
            let part = x.get(from..to).unwrap_or_default().to_vec();
            cohorts.push(Mat::new(*n, width, part).map_err(js_error)?);
            from = to;
        }
        let others: Vec<&Mat> = cohorts.iter().skip(1).collect();
        let counts = (!components.is_empty()).then_some(components);
        let d = run(&cohorts[0], &others, counts).map_err(js_error)?;
        let text = |v: &str| Value::String(v.into());
        let list = |v: Vec<Value>| Value::Array(v);
        let mut out = [&d.q_limit[..], &d.t2_limit].concat();
        for c in std::iter::once(&d.calibration).chain(&d.others) {
            for m in [&c.q, &c.t2, &c.t2_increment, &c.scores] {
                out.extend(&m.data);
            }
        }
        Ok(RobustPath {
            text: object(vec![
                ("kind", text(d.kind)),
                ("componentLabel", text(d.component_label)),
                (
                    "components",
                    list(d.components.iter().map(|c| num(*c as f64)).collect()),
                ),
                (
                    "validComponents",
                    list(d.valid_components.iter().map(|v| Value::Bool(*v)).collect()),
                ),
                (
                    "invalidReasons",
                    list(d.invalid_reasons.iter().map(|r| text(r)).collect()),
                ),
                ("stableComponents", num(d.num_stable_components as f64)),
            ]),
            numbers: out,
        })
    }
}

/// The places of the rows that are in.
fn places(mask: &[bool]) -> Value {
    let rows = (0..mask.len()).filter(|&i| mask[i]);
    Value::Array(rows.map(|i| num(i as f64)).collect())
}

#[wasm_bindgen]
impl RobustPcaModel {
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        alpha: f64,
        confidence: f64,
        num_trials: f64,
        seed: f64,
        use_mcd: bool,
    ) -> Result<RobustPcaModel, JsError> {
        let options = RobustPcaOptions {
            num_components: whole("numComponents", num_components, 1)?,
            alpha,
            confidence,
            num_trials: whole("numTrials", num_trials, 1)?,
            seed: seed_of(seed)?,
            use_mcd,
        };
        RobustPca::fit(&matrix_of(x, rows, cols)?, &options)
            .map(RobustPcaModel)
            .map_err(js_error)
    }

    /// Scores, row-major rows x numComponents.
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let scores = self.0.transform(&rows_of_x(x, rows)?).map_err(js_error)?;
        Ok(scores.data)
    }

    /// The scores of the calibration rows.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.scores.data.clone()
    }

    /// Spectra from `cols` columns of scores.
    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(&self, scores: &[f64], cols: usize) -> Result<Vec<f64>, JsError> {
        let scores = Mat::new(scores.len() / cols.max(1), cols, scores.to_vec());
        let spectra = self.0.inverse_transform(&scores.map_err(js_error)?);
        Ok(spectra.map_err(js_error)?.data)
    }

    /// Of every row: its scores, reconstruction and residuals (each a matrix,
    /// row-major), then the score distances, the orthogonal distances and 1
    /// for a row within both limits, else 0.
    pub fn diagnostics(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let d = self.0.diagnostics(&rows_of_x(x, rows)?).map_err(js_error)?;
        Ok([
            &d.scores.data[..],
            &d.reconstruction.data,
            &d.residuals.data,
            &d.score_distance,
            &d.orthogonal_distance,
            &flags(&d.inliers),
        ]
        .concat())
    }

    /// Q and T² with the first 1, 2, ... components: see [`RobustPath`].
    #[wasm_bindgen(js_name = latentDiagnostics)]
    pub fn latent_diagnostics(
        &self,
        x: &[f64],
        rows: &[usize],
        components: &[usize],
        confidence: f64,
    ) -> Result<RobustPath, JsError> {
        RobustPath::of(x, rows, components, |x, others, counts| {
            self.0.latent_diagnostics(x, others, counts, confidence)
        })
    }

    /// The fitted properties as JSON (PATworks' names, camelCase); rows by
    /// their place.
    pub fn details(&self) -> String {
        let m = &self.0;
        object(vec![
            ("route", Value::String(m.route.name().into())),
            ("rank", num(m.rank as f64)),
            ("subsetSize", num(m.subset_size as f64)),
            ("numDirections", num(m.num_directions as f64)),
            ("mean", numbers(&m.mean)),
            ("loadings", rows_of(&m.loadings)),
            ("explainedVariance", numbers(&m.explained_variance)),
            ("scoreCutoff", num(m.score_cutoff)),
            ("orthogonalCutoff", num(m.orthogonal_cutoff)),
            ("orthogonalRoundingLevel", num(m.rounding_level)),
            ("exactPlane", Value::Bool(m.span.is_some())),
            ("scoreDistance", numbers(&m.score_distance)),
            ("orthogonalDistance", numbers(&m.orthogonal_distance)),
            ("inliers", places(&m.inliers)),
            (
                "initial",
                Value::Array(m.initial_subset.iter().map(|i| num(*i as f64)).collect()),
            ),
            ("refined", places(&m.refined_subset)),
            ("reweighted", places(&m.weights)),
        ])
    }
}

/// A fitted RobustPLS of one response.
#[wasm_bindgen]
pub struct RobustPlsModel(RobustPls);

fn column(y: &[f64]) -> Mat {
    Mat {
        rows: y.len(),
        cols: 1,
        data: y.to_vec(),
    }
}

#[wasm_bindgen]
impl RobustPlsModel {
    /// `robust_components` 0: as many as PATworks takes.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        robust_components: f64,
        alpha: f64,
        confidence: f64,
        num_trials: f64,
        seed: f64,
    ) -> Result<RobustPlsModel, JsError> {
        let joint = whole("robustComponents", robust_components, 0)?;
        let options = RobustPlsOptions {
            num_components: whole("numComponents", num_components, 1)?,
            robust_components: (joint > 0).then_some(joint),
            alpha,
            confidence,
            num_trials: whole("numTrials", num_trials, 1)?,
            seed: seed_of(seed)?,
        };
        RobustPls::fit(&matrix_of(x, rows, cols)?, &column(y), &options)
            .map(RobustPlsModel)
            .map_err(js_error)
    }

    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let predicted = self.0.predict(&rows_of_x(x, rows)?);
        Ok(predicted.map_err(js_error)?.data)
    }

    /// Scores, row-major rows x components.
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let scores = self.0.transform(&rows_of_x(x, rows)?).map_err(js_error)?;
        Ok(scores.data)
    }

    /// Spectra from `cols` columns of scores.
    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(&self, scores: &[f64], cols: usize) -> Result<Vec<f64>, JsError> {
        let scores = Mat::new(scores.len() / cols.max(1), cols, scores.to_vec());
        let spectra = self.0.inverse_transform(&scores.map_err(js_error)?);
        Ok(spectra.map_err(js_error)?.data)
    }

    /// Of every row: its scores, reconstruction and residuals (each a matrix,
    /// row-major), then the predictions, the score distances, the orthogonal
    /// distances and 1 for a row within both limits, else 0; with references
    /// `y` also the residuals, their distances and 1 for a row within the
    /// limits of the orthogonal and this distance, and at the end the 11
    /// numbers of `predictionMetrics`. A row whose reference is NaN has NaN
    /// in these, and is left out of the metrics.
    pub fn diagnostics(&self, x: &[f64], rows: usize, y: &[f64]) -> Result<Vec<f64>, JsError> {
        // (Every row is judged by itself, so any value does for a row without one.)
        let known: Vec<usize> = (0..y.len()).filter(|&i| !y[i].is_nan()).collect();
        let filled = || {
            y.iter()
                .map(|v| if v.is_nan() { 0.0 } else { *v })
                .collect()
        };
        let given = (!known.is_empty()).then(|| Mat {
            rows: y.len(),
            cols: 1,
            data: filled(),
        });
        let d = self.0.diagnostics(&rows_of_x(x, rows)?, given.as_ref());
        let d = d.map_err(js_error)?;
        let mut out = [
            &d.scores.data[..],
            &d.reconstruction.data,
            &d.residuals.data,
            &d.predictions.data,
            &d.score_distance,
            &d.orthogonal_distance,
            &flags(&d.predictor_inliers),
        ]
        .concat();
        if let Some(r) = d.response {
            for values in [&r.residuals.data, &r.distance, &flags(&r.inliers)] {
                out.extend((0..rows).map(|i| if y[i].is_nan() { f64::NAN } else { values[i] }));
            }
            let of = |v: &[f64]| known.iter().map(|&i| v[i]).collect::<Vec<_>>();
            let m = prediction_metrics(&of(y), &of(&d.predictions.data)).map_err(js_error)?;
            out.extend([
                m.rmse,
                m.mae,
                m.bias,
                m.sep,
                m.syx,
                m.r2,
                m.slope,
                m.intercept,
            ]);
            out.extend([m.reference_sd, m.rpd, m.num_samples as f64]);
        }
        Ok(out)
    }

    /// R² of predictions, with a weight for every row or none.
    pub fn score(y: &[f64], predictions: &[f64], weights: &[f64]) -> Result<f64, JsError> {
        let weights = (!weights.is_empty()).then_some(weights);
        r2_score(y, predictions, weights, false).map_err(js_error)
    }

    /// sampleDiagnostics: the limits of the score distance, the orthogonal
    /// distance, the standardised residual, T² and Q; then of every row (the
    /// calibration rows, then the others) reference, prediction, residual, T²,
    /// Q, both over their limits, score distance, orthogonal distance,
    /// standardised residual and the place of its archetype in `archetypes()`.
    #[wasm_bindgen(js_name = sampleDiagnostics)]
    pub fn sample_diagnostics(
        &self,
        x: &[f64],
        y: &[f64],
        others: &[f64],
        others_y: &[f64],
        confidence: f64,
    ) -> Result<Vec<f64>, JsError> {
        let table = self.0.sample_diagnostics(
            &rows_of_x(x, y.len())?,
            &column(y),
            &rows_of_x(others, others_y.len())?,
            &column(others_y),
            0,
            confidence,
        );
        let table = table.map_err(js_error)?;
        let mut out = vec![
            table.score_cutoff,
            table.orthogonal_cutoff,
            table.standardized_residual_cutoff,
            table.t2_limit,
            table.q_critical,
        ];
        for r in &table.rows {
            let place = Archetype::ALL.iter().position(|a| *a == r.archetype);
            out.extend([
                r.reference,
                r.predicted,
                r.residual,
                r.t2,
                r.q,
                r.reduced_t2,
                r.reduced_q,
                r.score_distance,
                r.orthogonal_distance,
                r.standardized_residual,
                place.unwrap_or(0) as f64,
            ]);
        }
        Ok(out)
    }

    /// The names of the archetypes, in the order of their places.
    pub fn archetypes() -> String {
        Archetype::ALL.map(Archetype::name).join(" ")
    }

    /// Q and T² with the first 1, 2, ... components: see [`RobustPath`].
    #[wasm_bindgen(js_name = latentDiagnostics)]
    pub fn latent_diagnostics(
        &self,
        x: &[f64],
        rows: &[usize],
        components: &[usize],
        confidence: f64,
    ) -> Result<RobustPath, JsError> {
        RobustPath::of(x, rows, components, |x, others, counts| {
            self.0.latent_diagnostics(x, others, counts, confidence)
        })
    }

    /// The fitted properties as JSON (PATworks' names, camelCase); rows by
    /// their place.
    pub fn details(&self) -> String {
        let m = &self.0;
        let route = m
            .route
            .map_or("classical".to_string(), |r| format!("robpca-{}", r.name()));
        object(vec![
            ("route", Value::String(route)),
            ("rank", num(m.rank as f64)),
            ("jointRank", num(m.joint_rank as f64)),
            ("numComponentsFitted", num(m.num_components() as f64)),
            (
                "terminationReason",
                Value::String(m.termination.name().into()),
            ),
            ("robustComponentsFitted", num(m.robust_components as f64)),
            ("jointSubsetSize", num(m.joint_subset_size as f64)),
            ("robustSubsetSize", num(m.subset_size as f64)),
            ("coef", numbers(&m.coefficients.data)),
            ("intercept", num(m.intercept[0])),
            ("xMean", numbers(&m.x_mean)),
            ("yMean", num(m.y_mean[0])),
            ("xRotations", rows_of(&m.rotations)),
            ("xLoadings", rows_of(&m.loadings)),
            ("xScores", rows_of(&m.scores)),
            ("scoreCenter", numbers(&m.score_center)),
            ("scoreCovariance", rows_of(&m.score_covariance)),
            ("residualVariance", num(m.residual_covariance.data[0])),
            ("scoreDistance", numbers(&m.score_distance)),
            ("orthogonalDistance", numbers(&m.orthogonal_distance)),
            ("responseDistance", numbers(&m.response_distance)),
            ("scoreCutoff", num(m.score_cutoff)),
            ("orthogonalCutoff", num(m.orthogonal_cutoff)),
            ("responseCutoff", num(m.response_cutoff)),
            ("orthogonalRoundingLevel", num(m.rounding_level)),
            ("exactPlane", Value::Bool(m.span.is_some())),
            ("inliers", places(&m.inliers)),
            ("reweighted", places(&m.weights)),
        ])
    }
}
