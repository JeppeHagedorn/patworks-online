//! Q and T² of a robust model with its first 1, 2, ..., A components: the part
//! of `patworks.diagnostics.latentDiagnostics` (`latentPathGeometry`) that is
//! about `RobustPCA` and `RobustPLS`. The limits are percentiles of the
//! reference rows, as for the other models
//! ([`crate::latent_diagnostics`]).
//!
//! The scores are measured from the model's robust centre and by its robust
//! covariance. That of a robust PLS is not diagonal, so T² with a components
//! takes its leading a x a block, through the Cholesky factor of its
//! correlation; what component a adds is what it says beyond those before it.

use super::{RobustPca, RobustPls};
use crate::error::Result;
use crate::influence::eps_of;
use crate::latent_diagnostics::{
    along_path, cohort, Geometry, LatentCohort, LatentDiagnostics, BEYOND_STABLE, RANK_DEFICIENT,
    ZERO_VARIANCE,
};
use crate::matrix::Mat;
use crate::missing::rcond_upper;
use crate::regressors::linalg::{cholesky_upper, solve_rt};

/// Where a model's scores have their middle, and how they spread there.
struct Metric {
    center: Vec<f64>,
    /// Upper triangular: the correlation of the first scores is `R' R`.
    factor: Mat,
}

/// The geometry of a model with `n` calibration rows and `count` requested
/// components, and the metric of those that are stable. `eigenvalues`: the
/// covariance is one of principal components, whose rounding is known.
#[allow(clippy::too_many_arguments)]
fn geometry(
    names: (&'static str, &'static str),
    n: usize,
    count: usize,
    origin: &[f64],
    projection: &Mat,
    loadings: &Mat,
    center: &[f64],
    covariance: &Mat,
    eigenvalues: bool,
) -> (Geometry, Metric) {
    let fitted = loadings.cols;
    let mut valid = vec![false; count];
    let mut reasons = vec![BEYOND_STABLE; count];
    let mut stable = 0;
    let mut factor = Mat::zeros(0, 0);
    let scales: Vec<f64> = (0..fitted).map(|a| covariance.get(a, a).sqrt()).collect();
    for a in 1..=fitted.min(count) {
        let block = |i: usize, j: usize| covariance.get(i, j);
        let variances = (0..a).map(|i| block(i, i));
        let largest = variances.clone().fold(f64::NEG_INFINITY, f64::max);
        let least = if eigenvalues {
            n.max(a) as f64 * eps_of(largest)
        } else {
            0.0
        };
        let finite = (0..a).all(|i| (0..a).all(|j| block(i, j).is_finite()));
        if !finite || variances.clone().any(|v| v <= least) {
            reasons[a - 1..].fill(ZERO_VARIANCE);
            break;
        }
        let entries = (0..a * a).map(|at| {
            let (i, j) = (at / a, at % a);
            block(i, j) / scales[i] / scales[j]
        });
        let correlation = Mat {
            rows: a,
            cols: a,
            data: entries.collect(),
        };
        let sound = |r: &Mat| rcond_upper(&r.data, a).powi(2) > n.max(fitted) as f64 * f64::EPSILON;
        let Some(r) = cholesky_upper(&correlation).filter(sound) else {
            reasons[a - 1..].fill(RANK_DEFICIENT);
            break;
        };
        factor = r;
        stable = a;
        valid[a - 1] = true;
        reasons[a - 1] = "";
    }
    let geometry = Geometry {
        kind: names.0,
        label: names.1,
        count,
        stable,
        valid,
        reasons,
        origin: origin.to_vec(),
        scale: vec![1.0; origin.len()],
        projection: projection.clone(),
        loadings: loadings.clone(),
        factor: vec![1.0; stable],
        scales: scales[..stable].to_vec(),
    };
    let center = center.to_vec();
    (geometry, Metric { center, factor })
}

/// Scores and Q of the plain path, T² by the metric.
fn measured(x: &Mat, g: &Geometry, metric: &Metric) -> Result<LatentCohort> {
    let mut c = cohort(x, g)?;
    let finite = |v: f64| if v.is_finite() { v } else { f64::NAN };
    for i in 0..x.rows {
        let from = i * g.count;
        let standardized: Vec<f64> = (0..g.stable)
            .map(|a| (c.scores.data[from + a] - metric.center[a]) / g.scales[a])
            .collect();
        let mut total = 0.0;
        for (a, w) in solve_rt(&metric.factor, &standardized).iter().enumerate() {
            total += w * w;
            c.t2_increment.data[from + a] = finite(w * w);
            c.t2.data[from + a] = finite(total);
        }
    }
    Ok(c)
}

impl RobustPca {
    /// `latentDiagnostics`: see [`crate::latent_diagnostics::latent_diagnostics`].
    pub fn latent_diagnostics(
        &self,
        xcal: &Mat,
        others: &[&Mat],
        components: Option<&[usize]>,
        confidence: f64,
    ) -> Result<LatentDiagnostics> {
        let k = self.num_components();
        let mut covariance = Mat::zeros(k, k);
        for (a, v) in self.explained_variance.iter().enumerate() {
            covariance.data[a * k + a] = *v;
        }
        let (g, metric) = geometry(
            ("robust-pca", "PC"),
            self.scores.rows,
            k,
            &self.mean,
            &self.loadings,
            &self.loadings,
            &vec![0.0; k],
            &covariance,
            true,
        );
        let rows = |x: &Mat| measured(x, &g, &metric);
        along_path(&g, rows, xcal, others, components, confidence)
    }
}

impl RobustPls {
    /// `latentDiagnostics`: see [`crate::latent_diagnostics::latent_diagnostics`].
    /// Components that were asked for and could not be fitted are invalid.
    pub fn latent_diagnostics(
        &self,
        xcal: &Mat,
        others: &[&Mat],
        components: Option<&[usize]>,
        confidence: f64,
    ) -> Result<LatentDiagnostics> {
        let (g, metric) = geometry(
            ("robust-pls", "LV"),
            self.scores.rows,
            self.options.num_components,
            &self.x_mean,
            &self.rotations,
            &self.loadings,
            &self.score_center,
            &self.score_covariance,
            false,
        );
        let rows = |x: &Mat| measured(x, &g, &metric);
        along_path(&g, rows, xcal, others, components, confidence)
    }
}
