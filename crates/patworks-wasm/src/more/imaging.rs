//! Bindings for `patworks_core::{spectral_similarity, streaming_rx,
//! target_detection, unmixing}`.

use super::{num, numbers, object, rows_of};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::spectral_similarity::{spectral_similarity, Similarity, SpectralSimilarity};
use patworks_core::streaming_rx::{Background, RxOptions, StreamingRx};
use patworks_core::target_detection::{
    apply_target_detection, iterative_target_detection, Scene, StopReason, TargetDetection,
    TargetModel, TargetOptions,
};
use patworks_core::unmixing::{unmix_successive_projection, Unmixing, UnmixingOptions};
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

/// What `spectralSimilarity()` found.
#[wasm_bindgen]
pub struct SimilarityResult(SpectralSimilarity);

#[wasm_bindgen]
impl SimilarityResult {
    /// The cosines of rows x cols spectra with the targets; `clutter` with no
    /// rows when there is none.
    #[allow(clippy::too_many_arguments)]
    pub fn of(
        x: &[f64],
        rows: f64,
        cols: f64,
        targets: &[f64],
        target_rows: f64,
        target_cols: f64,
        method: &str,
        clutter: &[f64],
        clutter_rows: f64,
        clutter_cols: f64,
        regularization: f64,
    ) -> Result<SimilarityResult, JsError> {
        let clutter: Option<Mat> = if clutter_rows > 0.0 {
            Some(matrix_of(clutter, clutter_rows, clutter_cols)?)
        } else {
            None
        };
        spectral_similarity(
            &matrix_of(x, rows, cols)?,
            &matrix_of(targets, target_rows, target_cols)?,
            Similarity::parse(method).map_err(js_error)?,
            clutter.as_ref(),
            regularization,
        )
        .map(SimilarityResult)
        .map_err(js_error)
    }

    /// Row-major spectra x targets; NaN where one has no direction.
    pub fn scores(&self) -> Vec<f64> {
        self.0.scores.data.clone()
    }

    pub fn details(&self) -> String {
        object(vec![
            ("center", numbers(&self.0.center)),
            ("undefinedSamples", flags(&self.0.undefined_samples)),
            ("undefinedTargets", flags(&self.0.undefined_targets)),
        ])
    }
}

/// What `unmixSuccessiveProjection()` found.
#[wasm_bindgen]
pub struct UnmixingResult(Unmixing);

#[wasm_bindgen]
impl UnmixingResult {
    /// The pure pixels among rows x cols spectra and the fractions of each;
    /// `mask` one byte per pixel (0: left out), or empty for all.
    #[allow(clippy::too_many_arguments)]
    pub fn of(
        x: &[f64],
        rows: f64,
        cols: f64,
        count: f64,
        mask: &[u8],
        max_iterations: f64,
        tolerance: f64,
        tile_size: f64,
    ) -> Result<UnmixingResult, JsError> {
        let options = UnmixingOptions {
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            tolerance,
            tile_size: whole("tileSize", tile_size, 1)?,
        };
        unmix_successive_projection(
            &matrix_of(x, rows, cols)?,
            whole("count", count, 1)?,
            used(mask).as_deref(),
            &options,
        )
        .map(UnmixingResult)
        .map_err(js_error)
    }

    /// Row-major count x bands.
    pub fn endmembers(&self) -> Vec<f64> {
        self.0.endmembers.data.clone()
    }

    /// Row-major pixels x count; NaN for a pixel left out.
    pub fn abundances(&self) -> Vec<f64> {
        self.0.abundances.data.clone()
    }

    pub fn residual(&self) -> Vec<f64> {
        self.0.residual.clone()
    }

    pub fn details(&self) -> String {
        let pixels: Vec<f64> = self.0.pixels.iter().map(|i| *i as f64).collect();
        object(vec![
            ("pixelIndices", numbers(&pixels)),
            ("converged", Value::Bool(self.0.converged)),
            ("iterations", num(self.0.iterations as f64)),
        ])
    }
}

/// Every pixel of an image with what it is called: what
/// `iterativeTargetDetection()` and `applyTargetDetection()` found.
#[wasm_bindgen]
pub struct TargetResult {
    scene: Scene,
    /// Of a fit: the JSON of the model, the passes and why they ended.
    fitted: String,
}

#[wasm_bindgen]
impl TargetResult {
    /// The targets (target_rows x cols) in rows x cols spectra; `mask` as in [`UnmixingResult::of`].
    #[allow(clippy::too_many_arguments)]
    pub fn of(
        x: &[f64],
        rows: f64,
        cols: f64,
        targets: &[f64],
        target_rows: f64,
        target_cols: f64,
        mask: &[u8],
        clutter_components: f64,
        weighted: bool,
        max_condition: f64,
        low_threshold: f64,
        high_threshold: f64,
        confidence: f64,
        max_iterations: f64,
    ) -> Result<TargetResult, JsError> {
        let options = TargetOptions {
            clutter_components: whole("clutterComponents", clutter_components, 1)?,
            weighted,
            max_condition,
            low_threshold,
            high_threshold,
            confidence,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
        };
        let found = iterative_target_detection(
            matrix_of(x, rows, cols)?,
            &matrix_of(targets, target_rows, target_cols)?,
            used(mask).as_deref(),
            &options,
        )
        .map_err(js_error)?;
        Ok(TargetResult {
            fitted: fitted(&found),
            scene: found.scene,
        })
    }

    /// The same of a fitted model: targets x cols, directions of the background
    /// x cols, directions with a weight x cols and these weights; `scale` and
    /// `mean` one number per target; `limits` the smallest amount that is not
    /// rounding, the low and the high threshold, and the limit of Q.
    #[allow(clippy::too_many_arguments)]
    pub fn apply(
        x: &[f64],
        rows: f64,
        cols: f64,
        mask: &[u8],
        targets: &[f64],
        basis: &[f64],
        directions: &[f64],
        factors: &[f64],
        mean: &[f64],
        scale: &[f64],
        limits: &[f64],
    ) -> Result<TargetResult, JsError> {
        let bands = |values: &[f64], count: usize| matrix_of(values, count as f64, cols);
        let basis_rows = whole("cols", cols, 1).map(|cols| basis.len() / cols)?;
        let [resolution, low, high, q] = <[f64; 4]>::try_from(limits)
            .map_err(|_| JsError::new("limits: 4 numbers are needed."))?;
        let model = TargetModel {
            targets: bands(targets, scale.len())?,
            clutter_basis: bands(basis, basis_rows)?,
            whitening_directions: bands(directions, factors.len())?,
            whitening_factors: factors.to_vec(),
            clutter_mean: mean.to_vec(),
            clutter_sd: Vec::new(),
            score_scale: scale.to_vec(),
            coefficient_resolution: resolution,
            net_singular_values: Vec::new(),
            low_threshold: low,
            high_threshold: high,
            q_limit: q,
        };
        let x = matrix_of(x, rows, cols)?;
        let scene = apply_target_detection(&model, x, used(mask).as_deref()).map_err(js_error)?;
        Ok(TargetResult {
            scene,
            fitted: String::new(),
        })
    }

    /// Row-major pixels x targets: 0 clutter, 1 possible, 2 detected, 3 no-call, 4 excluded.
    pub fn classes(&self) -> Vec<u8> {
        self.scene.classes.clone()
    }

    pub fn pixel_class(&self) -> Vec<u8> {
        self.scene.pixel_class.clone()
    }

    /// Row-major pixels x targets; NaN for a pixel left out.
    pub fn contributions(&self) -> Vec<f64> {
        self.scene.contributions.data.clone()
    }

    pub fn scores(&self) -> Vec<f64> {
        self.scene.scores.data.clone()
    }

    pub fn q(&self) -> Vec<f64> {
        self.scene.q.clone()
    }

    pub fn fitted(&self) -> String {
        self.fitted.clone()
    }
}

fn fitted(found: &TargetDetection) -> String {
    let m = &found.model;
    let model = Value::Object(
        [
            ("targets", rows_of(&m.targets)),
            ("clutterBasis", rows_of(&m.clutter_basis)),
            ("whiteningDirections", rows_of(&m.whitening_directions)),
            ("whiteningFactors", numbers(&m.whitening_factors)),
            ("clutterMeanContribution", numbers(&m.clutter_mean)),
            ("clutterSD", numbers(&m.clutter_sd)),
            ("scoreScale", numbers(&m.score_scale)),
            ("coefficientResolution", num(m.coefficient_resolution)),
            ("netTargetSingularValues", numbers(&m.net_singular_values)),
            ("lowThreshold", num(m.low_threshold)),
            ("highThreshold", num(m.high_threshold)),
            ("qLimit", num(m.q_limit)),
        ]
        .map(|(name, value)| (name.to_string(), value))
        .into(),
    );
    let passes = found.history.iter().map(|p| {
        let counts = [p.fitted_clutter, p.retained_clutter, p.no_calls].map(|n| n as f64);
        numbers(&[&counts[..], &[p.q_limit]].concat())
    });
    let reason = match found.stop_reason {
        StopReason::Stable => "stable",
        StopReason::InsufficientClutter => "insufficient-clutter",
        StopReason::IterationLimit => "iteration-limit",
    };
    object(vec![
        ("model", model),
        ("modelClutterMask", flags(&found.model_clutter)),
        ("history", Value::Array(passes.collect())),
        ("converged", Value::Bool(found.converged)),
        ("stopReason", Value::String(reason.to_string())),
        ("finalRefit", Value::Bool(found.final_refit)),
    ])
}

/// The distances of the pixels of some lines to the background of the lines
/// before, and the background after them: what `score()` of a `streamingRx()`
/// takes and leaves.
#[wasm_bindgen]
pub struct StreamingResult {
    distances: Vec<f64>,
    detector: StreamingRx,
}

#[wasm_bindgen]
impl StreamingResult {
    /// `height` lines of rows x cols spectra. `projection` (cols x mean.len()),
    /// `mean` and `covariance` as the lines before left them; empty, with
    /// `lines_seen` 0, for the first ones.
    #[allow(clippy::too_many_arguments)]
    pub fn of(
        x: &[f64],
        rows: f64,
        cols: f64,
        height: f64,
        num_projections: f64,
        momentum: f64,
        warmup_lines: f64,
        regularization: f64,
        seed: f64,
        update_limit: f64,
        projection: &[f64],
        mean: &[f64],
        covariance: &[f64],
        lines_seen: f64,
    ) -> Result<StreamingResult, JsError> {
        let options = RxOptions {
            num_projections: whole("numProjections", num_projections, 1)?,
            momentum,
            warmup_lines: whole("warmupLines", warmup_lines, 1)?,
            regularization,
            seed: whole("seed", seed, 0)? as u32,
            update_limit,
        };
        let count = mean.len() as f64;
        let background = if mean.is_empty() {
            None
        } else {
            Some(Background {
                projection: matrix_of(projection, (projection.len() / mean.len()) as f64, count)?,
                mean: mean.to_vec(),
                covariance: matrix_of(covariance, count, count)?,
            })
        };
        let seen = whole("linesSeen", lines_seen, 0)?;
        let mut detector = StreamingRx::resume(options, background, seen).map_err(js_error)?;
        let distances = detector
            .score(&matrix_of(x, rows, cols)?, whole("height", height, 1)?)
            .map_err(js_error)?;
        Ok(StreamingResult {
            distances,
            detector,
        })
    }

    pub fn distances(&self) -> Vec<f64> {
        self.distances.clone()
    }

    /// Row-major bands x projections.
    pub fn projection(&self) -> Vec<f64> {
        self.of_background(|b| &b.projection.data)
    }

    pub fn mean(&self) -> Vec<f64> {
        self.of_background(|b| &b.mean)
    }

    pub fn covariance(&self) -> Vec<f64> {
        self.of_background(|b| &b.covariance.data)
    }

    pub fn lines_seen(&self) -> f64 {
        self.detector.lines_seen() as f64
    }
}

impl StreamingResult {
    fn of_background(&self, what: impl Fn(&Background) -> &Vec<f64>) -> Vec<f64> {
        self.detector
            .background()
            .map_or(Vec::new(), |b| what(b).clone())
    }
}

/// A mask of one byte per pixel; None when it is empty.
fn used(mask: &[u8]) -> Option<Vec<bool>> {
    (!mask.is_empty()).then(|| mask.iter().map(|m| *m != 0).collect())
}

fn flags(v: &[bool]) -> Value {
    Value::Array(v.iter().map(|b| Value::Bool(*b)).collect())
}
