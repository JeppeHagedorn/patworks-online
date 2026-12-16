//! WebAssembly bindings for `patworks-core`.
//!
//! Matrices cross the JS boundary as flat row-major `Float64Array`s plus
//! their row and column counts (samples in rows, as in PATworks). Every call
//! copies its inputs into WASM memory and its outputs back out; fitted models
//! stay in WASM memory behind a handle that JS must `free()`.

use patworks_core as core;
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

fn js_error(error: core::Error) -> JsError {
    JsError::new(&error.to_string())
}

fn matrix(x: &[f64], rows: usize, cols: usize) -> Result<Mat, JsError> {
    Mat::new(rows, cols, x.to_vec()).map_err(js_error)
}

/// Crate version, to check that the page and the module match.
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Standard normal variate of every row. Port of `patworks.preprocessing.SNV`.
#[wasm_bindgen]
pub fn snv(x: &[f64], rows: usize, cols: usize) -> Result<Vec<f64>, JsError> {
    Ok(core::snv(&matrix(x, rows, cols)?).map_err(js_error)?.data)
}

/// Fold id (0-based) per row. `method` is "venetian", "contiguous", "loo" or
/// "kfold". Port of `patworks.modelSelection.makeSplits`.
/// Rows (0-based) whose spread is numerically zero, so that SNV is undefined
/// for them; see `snv::flat_rows`. Rows with non-finite values are not listed.
#[wasm_bindgen(js_name = flatRows)]
pub fn flat_rows(x: &[f64], rows: usize, cols: usize) -> Result<Vec<u32>, JsError> {
    Ok(core::snv::flat_rows(&matrix(x, rows, cols)?)
        .into_iter()
        .map(|i| i as u32)
        .collect())
}

#[wasm_bindgen(js_name = makeFoldIds)]
pub fn make_fold_ids(
    n: usize,
    method: &str,
    num_folds: usize,
    block_size: usize,
    seed: u32,
) -> Result<Vec<u32>, JsError> {
    let method = match method {
        "venetian" => core::SplitMethod::Venetian { block_size },
        "contiguous" => core::SplitMethod::Contiguous,
        "loo" => core::SplitMethod::Loo,
        "kfold" => core::SplitMethod::KFold {
            seed: u64::from(seed),
        },
        other => return Err(JsError::new(&format!("Unknown split method \"{other}\"."))),
    };
    let ids = core::make_fold_ids(n, method, num_folds).map_err(js_error)?;
    Ok(ids.into_iter().map(|id| id as u32).collect())
}

/// `[RMSE, R2, bias]` of predictions against reference values. Ports of
/// `patworks.metrics.rmse` and `r2`; bias is `mean(prediction - y)`.
#[wasm_bindgen(js_name = regressionMetrics)]
pub fn regression_metrics(y: &[f64], prediction: &[f64]) -> Result<Vec<f64>, JsError> {
    if y.len() != prediction.len() || y.is_empty() {
        return Err(JsError::new(
            "Reference values and predictions must have the same, non-zero length.",
        ));
    }
    Ok(vec![
        core::metrics::rmse(y, prediction),
        core::metrics::r2(y, prediction),
        core::metrics::bias(y, prediction),
    ])
}

/// Fitted PCA model. Port of `patworks.decomposition.PCA`.
#[wasm_bindgen]
pub struct PcaModel(core::Pca);

#[wasm_bindgen]
impl PcaModel {
    /// Fit `num_components` principal components to the rows of `x`.
    pub fn fit(
        x: &[f64],
        rows: usize,
        cols: usize,
        num_components: usize,
    ) -> Result<PcaModel, JsError> {
        core::Pca::fit(&matrix(x, rows, cols)?, Some(num_components))
            .map(PcaModel)
            .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = numComponents)]
    pub fn num_components(&self) -> usize {
        self.0.num_components
    }

    /// n x A calibration scores, row-major.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.x_scores.data.clone()
    }

    /// A x p principal axes (one loading vector per row), row-major.
    #[wasm_bindgen(getter)]
    pub fn components(&self) -> Vec<f64> {
        self.0.components.data.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedVariance)]
    pub fn explained_variance(&self) -> Vec<f64> {
        self.0.explained_variance.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedVarianceRatio)]
    pub fn explained_variance_ratio(&self) -> Vec<f64> {
        self.0.explained_variance_ratio.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn mean(&self) -> Vec<f64> {
        self.0.mean.clone()
    }

    /// Scores of new samples, rows x A row-major.
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let cols = self.0.mean.len();
        Ok(self
            .0
            .transform(&matrix(x, rows, cols)?)
            .map_err(js_error)?
            .data)
    }

    /// Hotelling T2 then Q residuals of the samples: `[t2 (rows), q (rows)]`.
    pub fn diagnostics(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let cols = self.0.mean.len();
        let d = self
            .0
            .diagnostics(&matrix(x, rows, cols)?)
            .map_err(js_error)?;
        let mut out = d.hotelling_t2;
        out.extend(d.q_residuals);
        Ok(out)
    }
}

/// Fitted PLS1 model (IKPLS algorithm 1). Port of `patworks.regression.PLS`.
#[wasm_bindgen]
pub struct PlsModel(core::Pls);

#[wasm_bindgen]
impl PlsModel {
    /// Fit `num_components` latent variables of `y` on the rows of `x`.
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: usize,
        cols: usize,
        num_components: usize,
        scale: bool,
    ) -> Result<PlsModel, JsError> {
        core::Pls::fit(&matrix(x, rows, cols)?, y, num_components, scale)
            .map(PlsModel)
            .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = numComponents)]
    pub fn num_components(&self) -> usize {
        self.0.num_components
    }

    /// Components extracted before the PATworks stopping rule fired.
    #[wasm_bindgen(getter, js_name = maxStableComponents)]
    pub fn max_stable_components(&self) -> usize {
        self.0.max_stable_components
    }

    /// n x A calibration scores, row-major.
    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.0.x_scores.data.clone()
    }

    /// p x A weights, row-major.
    #[wasm_bindgen(getter)]
    pub fn weights(&self) -> Vec<f64> {
        self.0.x_weights.data.clone()
    }

    /// p x A loadings, row-major.
    #[wasm_bindgen(getter)]
    pub fn loadings(&self) -> Vec<f64> {
        self.0.x_loadings.data.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedX)]
    pub fn explained_x(&self) -> Vec<f64> {
        self.0.explained_x_variance_ratio.clone()
    }

    #[wasm_bindgen(getter, js_name = explainedY)]
    pub fn explained_y(&self) -> Vec<f64> {
        self.0.explained_y_variance_ratio.clone()
    }

    /// Regression coefficients in original units using `components` LVs.
    pub fn coef(&self, components: usize) -> Result<Vec<f64>, JsError> {
        if components < 1 || components > self.0.num_components {
            return Err(JsError::new("Component count outside the fitted range."));
        }
        Ok(self.0.coef_with(components))
    }

    /// Intercept in original units using `components` LVs, so that
    /// `prediction = x . coef(components) + intercept(components)`.
    pub fn intercept(&self, components: usize) -> Result<f64, JsError> {
        if components < 1 || components > self.0.num_components {
            return Err(JsError::new("Component count outside the fitted range."));
        }
        let coef = self.0.coef_with(components);
        Ok(self.0.y_mean
            - self
                .0
                .x_mean
                .iter()
                .zip(&coef)
                .map(|(m, c)| m * c)
                .sum::<f64>())
    }

    /// Mean of each predictor in the training rows (the centring learned at fit).
    #[wasm_bindgen(getter, js_name = xMean)]
    pub fn x_mean(&self) -> Vec<f64> {
        self.0.x_mean.clone()
    }

    /// Predictions of `rows` samples using `components` LVs.
    pub fn predict(&self, x: &[f64], rows: usize, components: usize) -> Result<Vec<f64>, JsError> {
        let cols = self.0.x_mean.len();
        self.0
            .predict_with(&matrix(x, rows, cols)?, components)
            .map_err(js_error)
    }

    /// A x rows predictions, row `a` using `a + 1` LVs, row-major.
    #[wasm_bindgen(js_name = predictAll)]
    pub fn predict_all(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let cols = self.0.x_mean.len();
        Ok(self
            .0
            .predict_all_components(&matrix(x, rows, cols)?)
            .map_err(js_error)?
            .data)
    }

    /// Scores of new samples, rows x A row-major.
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let cols = self.0.x_mean.len();
        Ok(self
            .0
            .transform(&matrix(x, rows, cols)?)
            .map_err(js_error)?
            .data)
    }
}

/// Cross-validation result. Port of the pooled `plsPathSearch` summary.
#[wasm_bindgen]
pub struct CvOutput(core::CvResult);

#[wasm_bindgen]
impl CvOutput {
    #[wasm_bindgen(getter, js_name = maxComponents)]
    pub fn max_components(&self) -> usize {
        self.0.max_components
    }

    #[wasm_bindgen(getter, js_name = numFolds)]
    pub fn num_folds(&self) -> usize {
        self.0.num_folds
    }

    /// Component count (1-based) with the lowest pooled RMSECV.
    #[wasm_bindgen(getter, js_name = bestNumComponents)]
    pub fn best_num_components(&self) -> usize {
        self.0.best_num_components
    }

    #[wasm_bindgen(getter)]
    pub fn rmsecv(&self) -> Vec<f64> {
        self.0.rmsecv.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn rmsec(&self) -> Vec<f64> {
        self.0.rmsec.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn r2cv(&self) -> Vec<f64> {
        self.0.r2cv.clone()
    }

    #[wasm_bindgen(getter, js_name = biasCv)]
    pub fn bias_cv(&self) -> Vec<f64> {
        self.0.bias_cv.clone()
    }

    /// A x n out-of-fold predictions, row-major.
    #[wasm_bindgen(getter, js_name = outOfFoldPredictions)]
    pub fn out_of_fold_predictions(&self) -> Vec<f64> {
        self.0.out_of_fold_predictions.data.clone()
    }

    /// K x A held-out RMSE per fold, row-major.
    #[wasm_bindgen(getter, js_name = foldRmse)]
    pub fn fold_rmse(&self) -> Vec<f64> {
        self.0.fold_rmse.data.clone()
    }
}

/// Cross-validate PLS with 1..`max_components` latent variables; `fold_ids`
/// holds the 0-based fold of every row.
#[wasm_bindgen(js_name = crossValidatePls)]
pub fn cross_validate_pls(
    x: &[f64],
    y: &[f64],
    rows: usize,
    cols: usize,
    fold_ids: &[u32],
    max_components: usize,
    scale: bool,
) -> Result<CvOutput, JsError> {
    let ids: Vec<usize> = fold_ids.iter().map(|id| *id as usize).collect();
    core::cross_validate_pls(&matrix(x, rows, cols)?, y, &ids, max_components, scale)
        .map(CvOutput)
        .map_err(js_error)
}
