//! Recursive weighted PLS (rPLS) variable selection. Port of
//! `+patworks/+featureSelection/RecursivePLSSelector.m` (Rinnan, Andersson,
//! Ridder and Engelsen 2014, J. Chemometrics 28, 439-447).
//!
//! Starting from unit weights, each round fits a mean-centred, unscaled PLS
//! model to the weighted spectra `X .* w`, multiplies each weight by the
//! absolute regression coefficient of the model with its stable components
//! (`MaxStableComponents`), and divides the weights by their maximum. It
//! stops after `max_iterations` rounds or when no weight changes by more
//! than `tolerance`; the variables whose final weight is at least
//! `threshold` are kept. One response, which must vary.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::pls::Pls;

/// Options of `RecursivePLSSelector`.
#[derive(Clone, Debug, PartialEq)]
pub struct RecursivePlsOptions {
    /// LVs of each PLS model (2).
    pub components: usize,
    /// Maximum number of reweighting rounds (8).
    pub max_iterations: usize,
    /// Keep weights at or above it, in (0, 1] (0.01).
    pub threshold: f64,
    /// Stop when no weight changes by more (1e-8).
    pub tolerance: f64,
}

impl Default for RecursivePlsOptions {
    fn default() -> Self {
        Self {
            components: 2,
            max_iterations: 8,
            threshold: 0.01,
            tolerance: 1e-8,
        }
    }
}

impl RecursivePlsOptions {
    /// The constructor's checks.
    pub fn new(
        components: usize,
        max_iterations: usize,
        threshold: f64,
        tolerance: f64,
    ) -> Result<Self> {
        if components < 1 || max_iterations < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumComponents and MaxIterations must be positive whole numbers.",
            ));
        }
        if !(threshold > 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeGreaterThan",
                "Threshold must be greater than 0.",
            ));
        }
        if threshold > 1.0 {
            return Err(Error::new(
                "MATLAB:validators:mustBeLessThanOrEqual",
                "Threshold must be at most 1.",
            ));
        }
        if !tolerance.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Tolerance must be finite.",
            ));
        }
        if tolerance < 0.0 {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonnegative",
                "Tolerance must be nonnegative.",
            ));
        }
        Ok(Self {
            components,
            max_iterations,
            threshold,
            tolerance,
        })
    }
}

/// A fitted rPLS selection.
#[derive(Clone, Debug, PartialEq)]
pub struct RecursivePls {
    /// (rounds + 1) x p weights, starting at all ones.
    pub weight_path: Mat,
    /// LVs used in each round (`ComponentsUsed`).
    pub components_used: Vec<usize>,
    /// Whether it stopped on the tolerance.
    pub converged: bool,
    /// Kept variables (final weight >= threshold).
    pub mask: Vec<bool>,
}

fn rank_error(message: &str) -> Error {
    Error::new("patworks:featureSelection:Rank", message)
}

/// Fit rPLS on `x` (n x p) and one response `y`.
pub fn fit(x: &Mat, y: &[f64], options: &RecursivePlsOptions) -> Result<RecursivePls> {
    let (n, p) = (x.rows, x.cols);
    if y.len() != n || y.iter().any(|v| !v.is_finite()) || y.iter().all(|v| *v == y[0]) {
        return Err(Error::new(
            "patworks:featureSelection:Response",
            "Supply one varying finite response per spectrum.",
        ));
    }
    if options.components > (n - 1).min(p) {
        return Err(rank_error(
            "Component count exceeds centered matrix dimensions.",
        ));
    }
    let mut weights = vec![1.0; p];
    let mut path = vec![weights.clone()];
    let mut counts = Vec::new();
    let mut converged = false;
    let mut weighted = x.clone();
    for _ in 0..options.max_iterations {
        for i in 0..n {
            for ((v, xv), w) in weighted.row_mut(i).iter_mut().zip(x.row(i)).zip(&weights) {
                *v = xv * w;
            }
        }
        let model = Pls::fit(&weighted, y, options.components, false)?;
        let stable = model.max_stable_components;
        if stable < 1 {
            return Err(rank_error("No predictive component remains."));
        }
        let coefficients = model.coef_with(stable);
        let updated: Vec<f64> = weights
            .iter()
            .zip(&coefficients)
            .map(|(w, b)| w * b.abs())
            .collect();
        let peak = updated.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        if !peak.is_finite() || peak == 0.0 {
            return Err(rank_error("No finite wavelength weight remains."));
        }
        let updated: Vec<f64> = updated.iter().map(|w| w / peak).collect();
        let change = updated
            .iter()
            .zip(&weights)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0, f64::max);
        converged = change <= options.tolerance;
        counts.push(stable);
        path.push(updated.clone());
        weights = updated;
        if converged {
            break;
        }
    }
    let rounds = path.len();
    let weight_path = Mat::new(rounds, p, path.concat())?;
    let mask = weights.iter().map(|w| *w >= options.threshold).collect();
    Ok(RecursivePls {
        weight_path,
        components_used: counts,
        converged,
        mask,
    })
}
