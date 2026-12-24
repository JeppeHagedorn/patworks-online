//! Soft independent modelling of class analogy: port of
//! `patworks.classification.SIMCA` (Wold and Sjöström 1977).
//!
//! Every class gets its own PCA (centred; `scale` autoscales within the
//! class, a constant variable keeping 1) with limits on the Q residual
//! (Jackson–Mudholkar on the residual eigenvalues, scaled by the largest
//! for range safety, with PATworks' scaled chi-square moment fallback and
//! its numerical floor) and on Hotelling's T² (`A (n²-1)/(n (n-A))` times
//! the F(A, n-A) quantile). A sample is accepted by every class whose
//! limits it meets under the rule ("both", "q", "t2" or "combined":
//! `hypot(Q/Qlim, T²/T²lim) <= sqrt(2)`), so it can fit one class, several
//! or none. The nearest class is the smallest `hypot(Q/Qlim, T²/T²lim)`.
//!
//! The strict prediction is the class when exactly one accepts the sample
//! and none otherwise (PATworks writes ""); "mostprobable" is always the
//! nearest class. Components per class are capped at the class's
//! numerical rank, `n - 2` and `p - 1`.

use crate::class_metrics::Labels;
use crate::columns::{column_sd, exact_mean};
use crate::discriminant::{check_finite, check_width, native_class_labels};
use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, Mat};
use crate::specfun::{beta_inc_inv, erf_inv, gamma_inc_inv};
use crate::svd::svd_partial;

/// Acceptance rule (`Rule` option).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rule {
    /// Q and T² within their limits (the default).
    Both,
    Q,
    T2,
    /// `sqrt((Q/Qlim)² + (T²/T²lim)²) <= sqrt(2)`.
    Combined,
}

impl Rule {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "both" => Ok(Self::Both),
            "q" => Ok(Self::Q),
            "t2" => Ok(Self::T2),
            "combined" => Ok(Self::Combined),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Rule must be \"both\", \"q\", \"t2\" or \"combined\"; got \"{name}\"."),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Both => "both",
            Self::Q => "q",
            Self::T2 => "t2",
            Self::Combined => "combined",
        }
    }
}

/// Options of [`Simca::fit`] (PATworks' defaults: 2 components, centred,
/// 95 %, rule "both").
#[derive(Clone, Debug)]
pub struct SimcaOptions {
    /// One count for every class, or one per sorted class.
    pub num_components: Vec<usize>,
    pub scale: bool,
    pub confidence: f64,
    pub rule: Rule,
}

impl Default for SimcaOptions {
    fn default() -> Self {
        Self {
            num_components: vec![2],
            scale: false,
            confidence: 0.95,
            rule: Rule::Both,
        }
    }
}

impl SimcaOptions {
    /// The constructor's validation.
    pub fn validate(&self) -> Result<()> {
        if self.num_components.is_empty() {
            return Err(Error::new(
                "patworks:classification:Components",
                "Supply one count or a count per class.",
            ));
        }
        if self.num_components.iter().any(|&c| c == 0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumComponents must be positive whole numbers.",
            ));
        }
        if !(self.confidence.is_finite() && self.confidence > 0.0 && self.confidence < 1.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeGreaterThan",
                format!(
                    "Confidence must be between 0 and 1 (exclusive); got {}.",
                    self.confidence
                ),
            ));
        }
        Ok(())
    }
}

/// The PCA model and limits of one class (PATworks `ClassModels{k}`).
#[derive(Clone, Debug)]
pub struct ClassModel {
    pub mean: Vec<f64>,
    pub scale: Vec<f64>,
    /// p x A loadings.
    pub loadings: Mat,
    /// All `min(n, p)` eigenvalues `s²/(n-1)` of the centred (scaled) class rows.
    pub eigenvalues: Vec<f64>,
    pub num_components: usize,
    pub requested_components: usize,
    pub numerical_rank: usize,
    pub num_samples: usize,
    pub q_limit: f64,
    pub t2_limit: f64,
    /// "Jackson-Mudholkar", "scaled-chi-square-moment-fallback" or
    /// "numerical-residual-floor".
    pub q_limit_method: &'static str,
    /// n x A calibration scores.
    pub x_scores: Mat,
    /// Calibration Q residuals.
    pub training_q: Vec<f64>,
}

/// A fitted SIMCA classifier.
#[derive(Clone, Debug)]
pub struct Simca {
    pub options: SimcaOptions,
    /// Sorted class labels.
    pub classes: Labels,
    pub models: Vec<ClassModel>,
    pub num_features: usize,
    pub num_samples: usize,
}

/// Distances, limits and membership of samples (`diagnostics`).
#[derive(Clone, Debug)]
pub struct SimcaDiagnostics {
    /// n x K acceptance by every class model.
    pub membership: Vec<bool>,
    /// n x K Q residuals and Hotelling T² (row-major).
    pub q: Mat,
    pub t2: Mat,
    /// n x K Q / Qlim and T² / T²lim.
    pub reduced_q: Mat,
    pub reduced_t2: Mat,
    pub q_limits: Vec<f64>,
    pub t2_limits: Vec<f64>,
    /// Nearest class per sample (smallest hypot of the reduced distances).
    pub nearest: Vec<usize>,
}

impl SimcaDiagnostics {
    /// Accepted by no class.
    pub fn rejected(&self, i: usize) -> bool {
        self.accepted_count(i) == 0
    }

    /// Accepted by more than one class.
    pub fn ambiguous(&self, i: usize) -> bool {
        self.accepted_count(i) > 1
    }

    pub fn accepted_count(&self, i: usize) -> usize {
        let k = self.q_limits.len();
        self.membership[i * k..(i + 1) * k]
            .iter()
            .filter(|m| **m)
            .count()
    }

    /// The strict label: the one accepting class, or None (no class or several).
    pub fn strict(&self) -> Vec<Option<usize>> {
        let k = self.q_limits.len();
        (0..self.nearest.len())
            .map(|i| {
                let row = &self.membership[i * k..(i + 1) * k];
                (row.iter().filter(|m| **m).count() == 1)
                    .then(|| row.iter().position(|m| *m).unwrap())
            })
            .collect()
    }
}

fn numerical_range() -> Error {
    Error::new(
        "patworks:classification:NumericalRange",
        "Class covariance exceeded numeric range; rescale predictors.",
    )
}

/// `residualLimit`: the Q limit from the residual eigenvalues and its method.
fn residual_limit(values: &[f64], confidence: f64, floor: f64) -> Result<(f64, &'static str)> {
    let values: Vec<f64> = values.iter().map(|v| v.max(0.0)).collect();
    let maximum = values.iter().fold(0.0f64, |m, v| m.max(*v));
    if maximum <= 0.0 {
        return Ok((floor, "numerical-residual-floor"));
    }
    let scaled: Vec<f64> = values.iter().map(|v| v / maximum).collect();
    let theta1 = scaled.iter().fold(0.0, |s, v| s + v);
    let theta2 = scaled.iter().fold(0.0, |s, v| s + v * v);
    let theta3 = scaled.iter().fold(0.0, |s, v| s + v * v * v);
    if maximum * theta1 <= floor {
        return Ok((floor, "numerical-residual-floor"));
    }
    let h = 1.0 - 2.0 * theta1 * theta3 / (3.0 * theta2 * theta2);
    let normal = std::f64::consts::SQRT_2 * erf_inv(2.0 * confidence - 1.0);
    let term = 1.0
        + normal * (2.0 * theta2).sqrt() * h / theta1
        + theta2 * h * (h - 1.0) / (theta1 * theta1);
    let (unit, method) = if h > 0.0 && term > 0.0 {
        (theta1 * term.powf(1.0 / h), "Jackson-Mudholkar")
    } else {
        let degrees = theta1 * theta1 / theta2;
        (
            (theta2 / theta1) * 2.0 * gamma_inc_inv(confidence, degrees / 2.0),
            "scaled-chi-square-moment-fallback",
        )
    };
    let limit = (maximum * unit).max(floor);
    if !limit.is_finite() {
        return Err(Error::new(
            "patworks:classification:NumericalRange",
            "Residual limit exceeded numeric range; rescale predictors.",
        ));
    }
    Ok((limit, method))
}

/// `fitClass`: the PCA and limits of one class's rows.
fn fit_class(x: &Mat, requested: usize, scale: bool, confidence: f64) -> Result<ClassModel> {
    let (n, p) = (x.rows, x.cols);
    let center = x.column_means();
    let (sd, constant) = column_sd(x, &center);
    // A constant channel is centred exactly, so that a class of identical
    // rows has rank zero.
    let center = exact_mean(x, center, &constant);
    let sd = if scale { sd } else { vec![1.0; p] };
    let mut z = x.clone();
    for i in 0..n {
        for ((v, c), s) in z.row_mut(i).iter_mut().zip(&center).zip(&sd) {
            *v = (*v - c) / s;
        }
    }
    let keep = requested.min(n.saturating_sub(2)).min(p.saturating_sub(1));
    let svd = svd_partial(&z, keep);
    let values: Vec<f64> = svd.s.iter().map(|s| s * s / (n as f64 - 1.0)).collect();
    if values.iter().any(|v| !v.is_finite()) {
        return Err(numerical_range());
    }
    let largest = values.iter().fold(0.0f64, |m, v| m.max(*v));
    let rank = if values.is_empty() {
        0
    } else {
        let tol = n.max(p) as f64 * spacing(largest);
        values.iter().filter(|v| **v > tol).count()
    };
    let count = keep.min(rank);
    let mut loadings = Mat::zeros(p, count);
    for j in 0..p {
        for a in 0..count {
            loadings.data[j * count + a] = svd.v.data[j * svd.v.cols + a];
        }
    }
    let (x_scores, training_q) = project(&z, &loadings);
    let energy = values
        .iter()
        .fold(0.0, |s, v| s + v)
        .max(z.data.iter().fold(0.0f64, |m, v| m.max(v.abs())).powi(2))
        .max(f64::MIN_POSITIVE);
    let floor = f64::MIN_POSITIVE.max(64.0 * p as f64 * spacing(energy));
    let (q_limit, q_limit_method) = residual_limit(&values[count..], confidence, floor)?;
    let mut t2_limit = 1.0;
    if count > 0 {
        let (a, nf) = (count as f64, n as f64);
        let z = beta_inc_inv(confidence, a / 2.0, (nf - a) / 2.0);
        let quantile = ((nf - a) / a) * z / (1.0 - z);
        t2_limit = a * (nf * nf - 1.0) / (nf * (nf - a)) * quantile;
    }
    Ok(ClassModel {
        mean: center,
        scale: sd,
        loadings,
        eigenvalues: values,
        num_components: count,
        requested_components: requested,
        numerical_rank: rank,
        num_samples: n,
        q_limit,
        t2_limit,
        q_limit_method,
        x_scores,
        training_q,
    })
}

/// Scores `z L` and Q residuals `sum((z - z L L')²)` of the rows of `z`.
fn project(z: &Mat, loadings: &Mat) -> (Mat, Vec<f64>) {
    let (n, p, a) = (z.rows, z.cols, loadings.cols);
    let columns: Vec<Vec<f64>> = (0..a).map(|c| loadings.column(c)).collect();
    let mut scores = Mat::zeros(n, a);
    let mut q = vec![0.0; n];
    let mut residual = vec![0.0; p];
    for i in 0..n {
        let row = z.row(i);
        for (c, col) in columns.iter().enumerate() {
            scores.data[i * a + c] = dot(row, col);
        }
        residual.copy_from_slice(row);
        for (j, r) in residual.iter_mut().enumerate() {
            let fitted = (0..a).fold(0.0, |s, c| {
                s + scores.data[i * a + c] * loadings.data[j * a + c]
            });
            *r -= fitted;
        }
        q[i] = residual.iter().fold(0.0, |s, v| s + v * v);
    }
    (scores, q)
}

impl Simca {
    pub fn fit(x: &Mat, labels: &Labels, options: &SimcaOptions) -> Result<Self> {
        options.validate()?;
        check_finite(x)?;
        let (classes, codes) = native_class_labels(labels, x.rows)?;
        let k_count = classes.len();
        let counts = &options.num_components;
        if counts.len() != 1 && counts.len() != k_count {
            return Err(Error::new(
                "patworks:classification:Components",
                "Supply one component count per observed class.",
            ));
        }
        let members: Vec<Vec<usize>> = (0..k_count)
            .map(|k| (0..x.rows).filter(|&i| codes[i] == k).collect())
            .collect();
        if members.iter().any(|m| m.len() < 3) {
            return Err(Error::new(
                "patworks:classification:ClassSamples",
                "Every modeled class requires at least three training rows.",
            ));
        }
        let models = members
            .iter()
            .enumerate()
            .map(|(k, rows)| {
                let requested = if counts.len() == 1 {
                    counts[0]
                } else {
                    counts[k]
                };
                fit_class(
                    &x.select_rows(rows),
                    requested,
                    options.scale,
                    options.confidence,
                )
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Self {
            options: options.clone(),
            classes,
            models,
            num_features: x.cols,
            num_samples: x.rows,
        })
    }

    /// Q, T², reduced distances, membership and nearest class of every row.
    pub fn diagnostics(&self, x: &Mat) -> Result<SimcaDiagnostics> {
        check_width(x, self.num_features)?;
        check_finite(x)?;
        let (n, k_count) = (x.rows, self.models.len());
        let mut q = Mat::zeros(n, k_count);
        let mut t2 = Mat::zeros(n, k_count);
        for (k, model) in self.models.iter().enumerate() {
            let mut z = x.clone();
            for i in 0..n {
                for ((v, c), s) in z.row_mut(i).iter_mut().zip(&model.mean).zip(&model.scale) {
                    *v = (*v - c) / s;
                }
            }
            let (scores, residual) = project(&z, &model.loadings);
            let a = model.num_components;
            for i in 0..n {
                q.data[i * k_count + k] = residual[i];
                t2.data[i * k_count + k] = (0..a).fold(0.0, |s, c| {
                    let t = scores.data[i * a + c];
                    s + t * t / model.eigenvalues[c]
                });
            }
        }
        let q_limits: Vec<f64> = self.models.iter().map(|m| m.q_limit).collect();
        let t2_limits: Vec<f64> = self.models.iter().map(|m| m.t2_limit).collect();
        let mut reduced_q = q.clone();
        let mut reduced_t2 = t2.clone();
        for i in 0..n {
            for k in 0..k_count {
                reduced_q.data[i * k_count + k] /= q_limits[k];
                reduced_t2.data[i * k_count + k] /= t2_limits[k];
            }
        }
        let mut membership = vec![false; n * k_count];
        let mut nearest = vec![0; n];
        for i in 0..n {
            let mut best = f64::NAN;
            for k in 0..k_count {
                let (rq, rt) = (
                    reduced_q.data[i * k_count + k],
                    reduced_t2.data[i * k_count + k],
                );
                let combined = rq.hypot(rt);
                let accepted = match self.options.rule {
                    Rule::Both => rq <= 1.0 && rt <= 1.0,
                    Rule::Q => rq <= 1.0,
                    Rule::T2 => rt <= 1.0,
                    Rule::Combined => combined <= std::f64::consts::SQRT_2,
                };
                membership[i * k_count + k] = accepted && rq.is_finite() && rt.is_finite();
                // MATLAB min: NaN ignored, the first on ties.
                if !combined.is_nan() && (best.is_nan() || combined < best) {
                    best = combined;
                    nearest[i] = k;
                }
            }
        }
        Ok(SimcaDiagnostics {
            membership,
            q,
            t2,
            reduced_q,
            reduced_t2,
            q_limits,
            t2_limits,
            nearest,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn t2_limit_matches_the_f_quantile_of_the_patworks_test() {
        // NativeClassifiersTest.simcaT2LimitAgreesWithIndependentFQuantile.
        let x = Mat::new(
            6,
            3,
            vec![
                3., 0., 0., 0., 2., 0., 0., 0., 1., -3., 0., 0., 0., -2., 0., 0., 0., -1.,
            ],
        )
        .unwrap();
        let labels = Labels::Numeric(vec![1.0; 6]);
        let options = SimcaOptions {
            num_components: vec![1],
            ..Default::default()
        };
        let model = Simca::fit(&x, &labels, &options).unwrap();
        let expected = (35.0 / 30.0) * 6.607890973703367;
        assert!((model.models[0].t2_limit - expected).abs() <= 1e-10 * expected);
        assert!((model.models[0].eigenvalues[0] - 18.0 / 5.0).abs() <= 1e-14);
    }
}
