//! Bindings for `patworks_core::{tsne, umap, embedding}`.
//!
//! A map is made in portions: `step(work)` goes on for a while and says
//! whether the map is ready, `progress()` how far it is.

use super::{num, numbers, object, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::embedding::{Progress, Trustworthiness};
use patworks_core::json::Value;
use patworks_core::tsne::{Tsne, TsneOptions};
use patworks_core::umap::{Umap, UmapOptions};
use wasm_bindgen::prelude::*;

/// The stage, and how much of how much of it is done (JSON).
fn told(p: Progress) -> String {
    object(vec![
        ("stage", Value::String(p.stage.into())),
        ("done", num(p.done as f64)),
        ("total", num(p.total as f64)),
    ])
}

fn flags(list: &[bool]) -> Value {
    Value::Array(list.iter().map(|b| Value::Bool(*b)).collect())
}

fn seed_of(seed: f64) -> Result<u32, JsError> {
    Ok(whole("seed", seed, 0)?.min(u32::MAX as usize) as u32)
}

/// `patworks.decomposition.TSNE`, fitted in portions.
#[wasm_bindgen]
pub struct TsneModel(Tsne);

#[wasm_bindgen]
impl TsneModel {
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        x: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        perplexity: f64,
        max_iterations: f64,
        learning_rate: f64,
        early_exaggeration: f64,
        exaggeration_iterations: f64,
        min_gradient_norm: f64,
        seed: f64,
        random_start: bool,
        standardize: bool,
        max_memory_mb: f64,
    ) -> Result<TsneModel, JsError> {
        let options = TsneOptions {
            num_components: whole("numComponents", num_components, 1)?,
            perplexity,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            learning_rate,
            early_exaggeration,
            exaggeration_iterations: whole("exaggerationIterations", exaggeration_iterations, 0)?,
            min_gradient_norm,
            seed: seed_of(seed)?,
            random_start,
            standardize,
            max_memory_mb,
        };
        Tsne::new(&matrix_of(x, rows, cols)?, &options)
            .map(TsneModel)
            .map_err(js_error)
    }

    pub fn step(&mut self, work: f64) -> Result<bool, JsError> {
        self.0.step(work).map_err(js_error)
    }

    pub fn progress(&self) -> String {
        told(self.0.progress())
    }

    /// Mean and scale of the variables (p each), widths and entropies of the
    /// samples (n each), the map (n x k, row-major), then the KL after every
    /// step.
    pub fn numbers(&self) -> Vec<f64> {
        let m = &self.0;
        [
            &m.mean[..],
            &m.scale,
            &m.bandwidths,
            &m.conditional_entropy,
            &m.embedding.data,
            &m.cost_history,
        ]
        .concat()
    }

    pub fn details(&self) -> String {
        let m = &self.0;
        object(vec![
            ("klDivergence", num(m.kl_divergence)),
            ("initialKLDivergence", num(m.initial_kl_divergence)),
            ("numIterations", num(m.cost_history.len() as f64)),
            (
                "terminationReason",
                Value::String(m.termination_reason.into()),
            ),
            ("entropyConverged", flags(&m.entropy_converged)),
            ("estimatedMemoryMB", num(m.estimated_mb)),
        ])
    }

    /// The joint probabilities, n x n, row-major.
    pub fn probabilities(&self) -> Vec<f64> {
        self.0.probabilities().data
    }

    /// KL of these coordinates (rows x k, row-major) and then its gradient.
    pub fn objective(&self, y: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let (cost, mut gradient) = self.0.objective(&rows_of_x(y, rows)?).map_err(js_error)?;
        gradient.data.insert(0, cost);
        Ok(gradient.data)
    }
}

/// `patworks.decomposition.UMAP`, fitted in portions.
#[wasm_bindgen]
pub struct UmapModel(Umap);

#[wasm_bindgen]
impl UmapModel {
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        x: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        num_neighbors: f64,
        min_dist: f64,
        spread: f64,
        local_connectivity: f64,
        max_iterations: f64,
        transform_epochs: f64,
        learning_rate: f64,
        negative_sample_rate: f64,
        repulsion_strength: f64,
        random_start: bool,
        standardize: bool,
        seed: f64,
        max_memory_mb: f64,
    ) -> Result<UmapModel, JsError> {
        let options = UmapOptions {
            num_components: whole("numComponents", num_components, 1)?,
            num_neighbors: whole("numNeighbors", num_neighbors, 2)?,
            min_dist,
            spread,
            local_connectivity,
            max_iterations: whole("maxIterations", max_iterations, 1)?,
            transform_epochs: whole("transformEpochs", transform_epochs, 1)?,
            learning_rate,
            negative_sample_rate: whole("negativeSampleRate", negative_sample_rate, 1)?,
            repulsion_strength,
            random_start,
            standardize,
            seed: seed_of(seed)?,
            max_memory_mb,
        };
        Umap::new(&matrix_of(x, rows, cols)?, &options)
            .map(UmapModel)
            .map_err(js_error)
    }

    pub fn step(&mut self, work: f64) -> Result<bool, JsError> {
        self.0.step(work).map_err(js_error)
    }

    pub fn progress(&self) -> String {
        told(self.0.progress())
    }

    /// Mean and scale of the variables (p each), then rho and sigma of the
    /// samples (n each), the map (n x components) and the distances of the
    /// neighbours (n x neighbours), row-major.
    pub fn numbers(&self) -> Vec<f64> {
        let m = &self.0;
        [
            &m.mean[..],
            &m.scale,
            &m.rho,
            &m.sigma,
            &m.embedding.data,
            &m.neighbor_distances,
        ]
        .concat()
    }

    /// The map alone, row-major.
    pub fn embedding(&self) -> Vec<f64> {
        self.0.embedding.data.clone()
    }

    /// The neighbours (n x neighbours, row-major), as places of rows from 0.
    pub fn neighbors(&self) -> Vec<u32> {
        places(&self.0.neighbor_indices)
    }

    /// The nonzero entries of the graph: all rows, then all columns.
    #[wasm_bindgen(js_name = graphPlaces)]
    pub fn graph_places(&self) -> Vec<u32> {
        let g = &self.0.graph;
        [places(&g.rows()), places(&g.column)].concat()
    }

    /// Their weights.
    #[wasm_bindgen(js_name = graphWeights)]
    pub fn graph_weights(&self) -> Vec<f64> {
        self.0.graph.weight.clone()
    }

    pub fn details(&self) -> String {
        let m = &self.0;
        let (positive, negative, pairs) = m.updates();
        object(vec![
            ("curve", numbers(&[m.curve_a, m.curve_b])),
            ("membershipConverged", flags(&m.membership_converged)),
            ("positiveUpdates", num(positive)),
            ("negativeUpdates", num(negative)),
            ("retainedPairs", num(pairs as f64)),
        ])
    }

    /// The places of new rows on the map (rows x components).
    pub fn transform(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let places = self.0.transform(&rows_of_x(x, rows)?);
        Ok(places.map_err(js_error)?.data)
    }
}

fn places(list: &[usize]) -> Vec<u32> {
    list.iter().map(|v| *v as u32).collect()
}

/// `patworks.metrics.trustworthiness`, in portions.
#[wasm_bindgen]
pub struct TrustRun(Trustworthiness);

#[wasm_bindgen]
impl TrustRun {
    /// `mean` and `scale` of the model that made the map, or both empty.
    pub fn start(
        x: &[f64],
        rows: usize,
        map: &[f64],
        map_rows: usize,
        neighbors: Vec<usize>,
        mean: &[f64],
        scale: &[f64],
    ) -> Result<TrustRun, JsError> {
        let fitted = (!mean.is_empty()).then_some((mean, scale));
        Trustworthiness::new(
            rows_of_x(x, rows)?,
            rows_of_x(map, map_rows)?,
            &neighbors,
            fitted,
        )
        .map(TrustRun)
        .map_err(js_error)
    }

    pub fn step(&mut self, work: f64) -> Result<bool, JsError> {
        self.0.step(work).map_err(js_error)
    }

    pub fn progress(&self) -> String {
        told(self.0.progress())
    }

    /// Trustworthiness for each number of neighbours, then continuity.
    pub fn scores(&self) -> Vec<f64> {
        [self.0.trustworthiness(), self.0.continuity()].concat()
    }
}
