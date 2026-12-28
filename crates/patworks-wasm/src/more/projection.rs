//! Bindings for `patworks_core::{rotation, sparse_pca, kernel_pca}`.

use super::{num, numbers, object, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::kernel_pca::{KernelPca, KernelPcaOptions};
use patworks_core::regressors::kernel::KernelKind;
use patworks_core::rotation::{
    self, orthomax_of, LatentProjection, Orthomax, OrthomaxMethod, OrthomaxOptions,
};
use patworks_core::sparse_pca::{SparseAlgorithm, SparsePca, SparsePcaOptions};
use patworks_core::Mat;
use wasm_bindgen::prelude::*;

/// Options of a rotation as they cross: `gamma` NaN for the method's own.
fn rotation_options(
    method: &str,
    gamma: f64,
    normalize: bool,
    tolerance: f64,
    max_iterations: f64,
) -> Result<OrthomaxOptions, JsError> {
    Ok(OrthomaxOptions {
        method: OrthomaxMethod::parse(method).map_err(js_error)?,
        gamma: (!gamma.is_nan()).then_some(gamma),
        normalize,
        tolerance,
        max_iterations: whole("maxIterations", max_iterations, 1)?,
    })
}

/// What `orthomax` found. Its history can exceed the numbers of JSON.
#[wasm_bindgen]
pub struct Rotation(Orthomax);

#[wasm_bindgen]
impl Rotation {
    /// Rotate rows x cols loadings (variables x components), of a model with
    /// these scores (samples x cols) unless there are none.
    #[allow(clippy::too_many_arguments)]
    pub fn of(
        loadings: &[f64],
        rows: f64,
        cols: f64,
        scores: &[f64],
        method: &str,
        gamma: f64,
        normalize: bool,
        tolerance: f64,
        max_iterations: f64,
    ) -> Result<Rotation, JsError> {
        let options = rotation_options(method, gamma, normalize, tolerance, max_iterations)?;
        let loadings = matrix_of(loadings, rows, cols)?;
        let scores = match scores {
            [] => None,
            given => Some(columns_matrix(given, loadings.cols)?),
        };
        orthomax_of(&loadings, scores.as_ref(), &options)
            .map(Rotation)
            .map_err(js_error)
    }

    /// The rotated loadings, rows x cols, row-major.
    pub fn rotated(&self) -> Vec<f64> {
        self.0.rotated.data.clone()
    }

    /// The rotation, cols x cols, row-major.
    pub fn matrix(&self) -> Vec<f64> {
        self.0.rotation.data.clone()
    }

    pub fn history(&self) -> Vec<f64> {
        self.0.history()
    }

    #[wasm_bindgen(js_name = normalizedHistory)]
    pub fn normalized_history(&self) -> Vec<f64> {
        self.0.normalized_history.clone()
    }

    pub fn details(&self) -> String {
        let r = &self.0;
        object(vec![
            ("gamma", num(r.gamma)),
            ("converged", Value::Bool(r.converged)),
            ("iterations", num(r.iterations as f64)),
            ("terminationReason", Value::String(r.reason.into())),
            ("criterionScale", num(r.criterion_scale)),
        ])
    }
}

/// What a loadings matrix of `k` columns (or its rows) is made of.
fn columns_matrix(values: &[f64], k: usize) -> Result<Mat, JsError> {
    rows_of_x(values, if k == 0 { 0 } else { values.len() / k })
}

/// A rotation given row by row.
fn square(rotation: &[f64]) -> Result<Mat, JsError> {
    columns_matrix(rotation, (rotation.len() as f64).sqrt().round() as usize)
}

/// Rows of k values times a k x k rotation.
#[wasm_bindgen(js_name = turnRows)]
pub fn turn_rows(values: &[f64], rotation: &[f64]) -> Result<Vec<f64>, JsError> {
    let r = square(rotation)?;
    rotation::turn_rows(&columns_matrix(values, r.rows)?, &r)
        .map(|m| m.data)
        .map_err(js_error)
}

/// The shares of components dealt out by the squares of a rotation.
#[wasm_bindgen(js_name = dealShares)]
pub fn deal_shares(shares: &[f64], rotation: &[f64]) -> Result<Vec<f64>, JsError> {
    Ok(rotation::shares_by_squares(&square(rotation)?, shares))
}

/// A linear latent model with the metric of its scores: a rotated PCA, a
/// sparse PCA, or a PLS or PCR in rotated coordinates.
#[wasm_bindgen]
pub struct LatentModel {
    latent: LatentProjection,
    ratio: Vec<f64>,
    turned: Option<Orthomax>,
    sparse: Option<Search>,
}

/// What the search of a sparse PCA says beside the model.
struct Search {
    scores: Vec<f64>,
    history: Vec<f64>,
    details: String,
}

impl LatentModel {
    fn of(latent: LatentProjection, ratio: Vec<f64>) -> Self {
        Self {
            latent,
            ratio,
            turned: None,
            sparse: None,
        }
    }
}

#[wasm_bindgen]
impl LatentModel {
    /// `RotatedPCA.fit`.
    #[wasm_bindgen(js_name = rotatedPca)]
    #[allow(clippy::too_many_arguments)]
    pub fn rotated_pca(
        x: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        method: &str,
        gamma: f64,
        normalize: bool,
        tolerance: f64,
        max_iterations: f64,
    ) -> Result<LatentModel, JsError> {
        let options = rotation_options(method, gamma, normalize, tolerance, max_iterations)?;
        let count = whole("numComponents", num_components, 1)?;
        let (latent, turned, ratio) =
            rotation::rotated_pca(&matrix_of(x, rows, cols)?, count, &options).map_err(js_error)?;
        Ok(LatentModel {
            turned: Some(turned),
            ..LatentModel::of(latent, ratio)
        })
    }

    /// `RotatedPCA.fromPCA`: the PCA of these numbers turned by `rotation`.
    #[wasm_bindgen(js_name = fromPca)]
    pub fn from_pca(
        mean: &[f64],
        loadings: &[f64],
        scores: &[f64],
        rotation: &[f64],
        variance: &[f64],
        ratio: &[f64],
    ) -> Result<LatentModel, JsError> {
        let ones = vec![1.0; mean.len()];
        let mut model = LatentModel::turned(mean, &ones, loadings, loadings, scores, rotation)?;
        model.ratio = rotation::variance_shares(&model.latent, variance, ratio);
        Ok(model)
    }

    /// The latent model of these numbers turned by `rotation`.
    pub fn turned(
        mean: &[f64],
        scale: &[f64],
        loadings: &[f64],
        projection: &[f64],
        scores: &[f64],
        rotation: &[f64],
    ) -> Result<LatentModel, JsError> {
        let r = square(rotation)?;
        let of = |values: &[f64]| columns_matrix(values, r.rows);
        LatentProjection::rotated(
            mean.to_vec(),
            scale.to_vec(),
            &of(loadings)?,
            &of(projection)?,
            &of(scores)?,
            &r,
        )
        .map(|latent| LatentModel::of(latent, Vec::new()))
        .map_err(js_error)
    }

    /// `SparsePCA.fit`. `l1_bound`: none, one or one for each component;
    /// `initial_loadings`: `initial_rows` rows of components, or none.
    #[wasm_bindgen(js_name = sparsePca)]
    #[allow(clippy::too_many_arguments)]
    pub fn sparse_pca(
        x: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        l1_bound: &[f64],
        algorithm: &str,
        nonnegative: bool,
        orthogonal_scores: bool,
        center: bool,
        scale: bool,
        initial_loadings: &[f64],
        initial_rows: usize,
        tolerance: f64,
        max_iterations: f64,
    ) -> Result<LatentModel, JsError> {
        let options = SparsePcaOptions {
            num_components: whole("numComponents", num_components, 1)?,
            l1_bound: l1_bound.to_vec(),
            algorithm: SparseAlgorithm::parse(algorithm).map_err(js_error)?,
            nonnegative,
            orthogonal_scores,
            center,
            scale,
            initial_loadings: (!initial_loadings.is_empty())
                .then(|| rows_of_x(initial_loadings, initial_rows))
                .transpose()?,
            tolerance,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
        };
        let m = SparsePca::fit(&matrix_of(x, rows, cols)?, &options).map_err(js_error)?;
        let counts = |list: &[usize]| Value::Array(list.iter().map(|v| num(*v as f64)).collect());
        let details = object(vec![
            ("numIterations", counts(&m.iterations)),
            ("converged", Value::Bool(m.converged)),
            ("terminationReason", Value::String(m.reason.into())),
            ("nonzeroLoadings", counts(&m.nonzero_loadings)),
            ("l1Bound", numbers(&m.l1_bound)),
        ]);
        Ok(LatentModel {
            sparse: Some(Search {
                scores: m.algorithm_scores.data,
                history: m.objective_history,
                details,
            }),
            ..LatentModel::of(m.latent, m.explained_variance_ratio)
        })
    }

    /// Calibration rows, variables, components.
    pub fn shape(&self) -> Vec<f64> {
        let m = &self.latent;
        [m.scores.rows, m.loadings.rows, m.loadings.cols]
            .map(|v| v as f64)
            .to_vec()
    }

    /// Mean and scale (p each), loadings and projection (p x k), scores
    /// (n x k), their mean (k), covariance and whitening (k x k); row-major.
    pub fn numbers(&self) -> Vec<f64> {
        let m = &self.latent;
        [
            &m.mean[..],
            &m.scale,
            &m.loadings.data,
            &m.projection.data,
            &m.scores.data,
            &m.score_mean,
            &m.score_covariance.data,
            &m.score_whitening.data,
        ]
        .concat()
    }

    /// Shares of the total variance, where the model has them.
    pub fn ratio(&self) -> Vec<f64> {
        self.ratio.clone()
    }

    /// The rotation that `rotatedPca` found.
    pub fn rotation(&self) -> Option<Rotation> {
        self.turned.clone().map(Rotation)
    }

    /// The scores a sparse search left (rows x components), its residual sum
    /// of squares after each step, and what is said of it (JSON).
    #[wasm_bindgen(js_name = searchScores)]
    pub fn search_scores(&self) -> Vec<f64> {
        self.sparse
            .as_ref()
            .map_or(Vec::new(), |s| s.scores.clone())
    }

    #[wasm_bindgen(js_name = searchHistory)]
    pub fn search_history(&self) -> Vec<f64> {
        self.sparse
            .as_ref()
            .map_or(Vec::new(), |s| s.history.clone())
    }

    #[wasm_bindgen(js_name = searchDetails)]
    pub fn search_details(&self) -> String {
        self.sparse
            .as_ref()
            .map_or(String::new(), |s| s.details.clone())
    }

    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let scores = self.latent.transform(&rows_of_x(x, rows)?);
        Ok(scores.map_err(js_error)?.data)
    }

    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(&self, scores: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let x = self.latent.inverse_transform(&rows_of_x(scores, rows)?);
        Ok(x.map_err(js_error)?.data)
    }

    /// Scores, reconstruction, residuals, Q and T2, one after the other.
    pub fn diagnostics(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let d = self.latent.diagnostics(&rows_of_x(x, rows)?);
        let d = d.map_err(js_error)?;
        Ok([
            d.scores.data,
            d.reconstruction.data,
            d.residuals.data,
            d.q_residuals,
            d.hotelling_t2,
        ]
        .concat())
    }

    /// The limits of T2, Q and DModX with Q and DModX from the rows `x`: see
    /// `ModelLimits::numbers`.
    #[wasm_bindgen(js_name = outlierLimits)]
    pub fn outlier_limits(
        &self,
        x: &[f64],
        rows: usize,
        mean_centered: bool,
        confidence: f64,
    ) -> Result<Vec<f64>, JsError> {
        let limits = self
            .latent
            .limits(&rows_of_x(x, rows)?, mean_centered, confidence);
        Ok(limits.map_err(js_error)?.numbers())
    }

    /// `[rows, variables, components, 1]`, Q and T2 amplitudes, Q, T2, scores.
    pub fn contributions(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let c = self.latent.contributions(&rows_of_x(x, rows)?);
        let c = c.map_err(js_error)?;
        let head = [c.q_amplitude.rows, c.q_amplitude.cols, c.scores.cols, 1].map(|v| v as f64);
        Ok([
            &head[..],
            &c.q_amplitude.data,
            &c.t2_amplitude.data,
            &rotation::row_squares(&c.q_amplitude),
            &rotation::row_squares(&c.t2_amplitude),
            &c.scores.data,
        ]
        .concat())
    }
}

/// `patworks.decomposition.KernelPCA`, fitted.
#[wasm_bindgen]
pub struct KernelPcaModel(KernelPca);

#[wasm_bindgen]
impl KernelPcaModel {
    /// `kernel_scale` NaN: from the rows.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        kernel: &str,
        kernel_scale: f64,
        degree: f64,
        offset: f64,
        scale: bool,
    ) -> Result<KernelPcaModel, JsError> {
        let options = KernelPcaOptions {
            num_components: whole("numComponents", num_components, 1)?,
            kernel: KernelKind::parse(kernel, false).map_err(js_error)?,
            kernel_scale: (!kernel_scale.is_nan()).then_some(kernel_scale),
            degree: whole("degree", degree, 1)?.min(i32::MAX as usize) as i32,
            offset,
            scale,
        };
        KernelPca::fit(&matrix_of(x, rows, cols)?, &options)
            .map(KernelPcaModel)
            .map_err(js_error)
    }

    /// The kernel's width; rows, variables, components; then the mean and the
    /// scale of the variables, the eigenvalues and their shares, the scores
    /// and the dual coefficients (rows x components, row-major).
    pub fn numbers(&self) -> Vec<f64> {
        let m = &self.0;
        let head = [m.training.rows, m.training.cols, m.eigenvalues.len()].map(|v| v as f64);
        [
            &[m.kernel.scale][..],
            &head,
            &m.mean,
            &m.scale,
            &m.eigenvalues,
            &m.explained_variance_ratio,
            &m.scores.data,
            &m.dual_coefficients.data,
        ]
        .concat()
    }

    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let scores = self.0.transform(&rows_of_x(x, rows)?);
        Ok(scores.map_err(js_error)?.data)
    }
}
