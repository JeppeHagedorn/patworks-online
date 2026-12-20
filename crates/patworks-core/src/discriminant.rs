//! Gaussian discriminant analysis: port of
//! `patworks.classification.DiscriminantAnalysis` (LDA, QDA and Friedman's
//! regularised DA), with the helpers it shares with k-NN and SIMCA:
//! `internal/shrinkCovariance.m` ([`shrink_covariance`]) and
//! `classification/internal/nativeClassLabels.m` ([`native_class_labels`]).
//!
//! Every class is a normal distribution: its mean, and the shared (pooled,
//! `n - K` divisor) covariance for `Type="linear"` or its own (`n_k - 1`
//! divisor) for `"quadratic"`, blended with the pooled one by `Pooling`
//! (Friedman's lambda) and shrunk towards `trace/p * I` by `Regularization`
//! (his gamma). A singular covariance raises gamma along the ladder
//! `1e-10, 1e-8, ..., 1` until its Cholesky factor is well conditioned.
//! The discriminant score of class k is `log(prior_k) - log det(S_k)/2 -
//! (x - m_k)' S_k^-1 (x - m_k)/2`; the posteriors are its softmax and the
//! predicted class the largest posterior (the first on ties).

use crate::class_metrics::Labels;
use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};

/// `nativeClassLabels.m`: one label per row, numbers finite, text not
/// empty; the sorted classes and each row's class index.
pub fn native_class_labels(labels: &Labels, count: usize) -> Result<(Labels, Vec<usize>)> {
    let invalid = |message: &str| Error::new("patworks:classification:InvalidLabels", message);
    if labels.is_empty() || labels.len() != count {
        return Err(invalid(
            "Supply one finite, nonmissing discrete class label per row.",
        ));
    }
    let bad = match labels {
        Labels::Numeric(v) => v.iter().any(|x| !x.is_finite()),
        Labels::Text(v) => v.iter().any(|s| s.is_empty()),
    };
    if bad {
        return Err(invalid(
            "Class labels must be finite, present and nonempty.",
        ));
    }
    Ok(labels.classes_and_codes())
}

/// Refuse a matrix whose width differs from the fitted one, or an
/// unfitted model's (`patworks:estimator:FeatureMismatch`).
pub(crate) fn check_width(x: &Mat, expected: usize) -> Result<()> {
    if x.cols != expected {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            format!("Expected {expected} variables, received {}.", x.cols),
        ));
    }
    Ok(())
}

/// Refuse NaN and infinite predictors (`mustBeFinite`).
pub(crate) fn check_finite(x: &Mat) -> Result<()> {
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Predictors must be finite (no NaN or Inf).",
        ));
    }
    Ok(())
}

/// Cholesky factor of a shrunk covariance (`shrinkCovariance.m`).
#[derive(Clone, Debug)]
pub struct ShrunkCovariance {
    /// Lower triangular `L = R'` with `L L'` the shrunk covariance (p x p),
    /// the transpose of MATLAB's upper factor `R`, kept lower so that every
    /// solve runs along rows.
    pub factor: Mat,
    /// The shrinkage actually used.
    pub applied: f64,
    /// `log det` of the shrunk covariance.
    pub log_determinant: f64,
}

/// `shrinkCovariance(S, gamma, fallbackScale)`: the Cholesky factor
/// of `(1-g) S + g (trace(S)/p) I` (Friedman 1989) for the smallest `g` of
/// `[gamma 1e-10 1e-8 1e-6 1e-4 1e-3 1e-2 0.1 0.5 1]` not below `gamma`
/// whose factor exists and has `(min diag / max diag)^2 > 1e-12`. The
/// target is `fallback_scale * I` when the trace is zero, `I` when that is
/// zero too; `sqrt(target) I` with `g = 1` if no step succeeds.
pub fn shrink_covariance(s: &Mat, gamma: f64, fallback_scale: f64) -> ShrunkCovariance {
    let p = s.rows;
    let mut sym = s.clone();
    for i in 0..p {
        for j in 0..p {
            sym.data[i * p + j] = (s.data[i * p + j] + s.data[j * p + i]) / 2.0;
        }
    }
    let trace = (0..p).fold(0.0, |t, i| t + sym.data[i * p + i]);
    let mut target = trace / p.max(1) as f64;
    if !(target > 0.0) {
        target = fallback_scale;
    }
    if !(target > 0.0) {
        target = 1.0;
    }
    let ladder = [gamma, 1e-10, 1e-8, 1e-6, 1e-4, 1e-3, 1e-2, 0.1, 0.5, 1.0];
    for &g in ladder.iter().filter(|&&g| g >= gamma) {
        let mut shrunk = sym.clone();
        shrunk.data.iter_mut().for_each(|v| *v *= 1.0 - g);
        for i in 0..p {
            shrunk.data[i * p + i] += g * target;
        }
        if let Some(r) = cholesky_lower(&shrunk) {
            let diag: Vec<f64> = (0..p).map(|i| r.data[i * p + i].abs()).collect();
            let low = diag.iter().fold(f64::INFINITY, |m, d| m.min(*d));
            let high = diag.iter().fold(0.0f64, |m, d| m.max(*d));
            if p == 0 || (low / high).powi(2) > 1e-12 {
                return ShrunkCovariance {
                    log_determinant: log_determinant(&r),
                    factor: r,
                    applied: g,
                };
            }
        }
    }
    let mut r = Mat::zeros(p, p);
    for i in 0..p {
        r.data[i * p + i] = target.sqrt();
    }
    ShrunkCovariance {
        log_determinant: log_determinant(&r),
        factor: r,
        applied: 1.0,
    }
}

/// Lower Cholesky factor `L` with `S = L L'` (`chol(S)'`), row by row so that
/// every inner product runs over contiguous memory; `None` when a pivot is
/// not positive (or not finite), where MATLAB's `chol` reports failure.
pub(crate) fn cholesky_lower(s: &Mat) -> Option<Mat> {
    let n = s.rows;
    let mut l = Mat::zeros(n, n);
    for i in 0..n {
        for j in 0..=i {
            let (upper, lower) = l.data.split_at_mut(i * n);
            let row_i = &lower[..j];
            let row_j = if j == i {
                row_i
            } else {
                &upper[j * n..j * n + j]
            };
            let v = s.data[i * n + j] - dot(row_i, row_j);
            if j == i {
                if !(v > 0.0 && v.is_finite()) {
                    return None;
                }
                lower[i] = v.sqrt();
            } else {
                lower[j] = v / upper[j * n + j];
            }
        }
    }
    Some(l)
}

fn log_determinant(r: &Mat) -> f64 {
    2.0 * (0..r.rows).fold(0.0, |s, i| s + r.data[i * r.cols + i].abs().ln())
}

/// MATLAB's `Z / R` with `R = L'` upper triangular: every row `z` replaced
/// by the `w` with `w R = z`, i.e. forward substitution `L w' = z'` along
/// the rows of `L` (contiguous).
pub(crate) fn right_divide_upper(z: &mut Mat, l: &Mat) {
    let p = l.rows;
    for i in 0..z.rows {
        let row = z.row_mut(i);
        for j in 0..p {
            let lj = &l.data[j * p..j * p + j];
            row[j] = (row[j] - dot(&row[..j], lj)) / l.data[j * p + j];
        }
    }
}

/// Column means of the rows `rows` of `x`.
pub(crate) fn mean_of_rows(x: &Mat, rows: &[usize]) -> Vec<f64> {
    let mut mean = vec![0.0; x.cols];
    for &i in rows {
        for (m, v) in mean.iter_mut().zip(x.row(i)) {
            *m += v;
        }
    }
    let n = rows.len() as f64;
    mean.iter_mut().for_each(|m| *m /= n);
    mean
}

/// Linear (LDA) or quadratic (QDA) class covariances.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DaType {
    Linear,
    Quadratic,
}

impl DaType {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "linear" => Ok(Self::Linear),
            "quadratic" => Ok(Self::Quadratic),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Type must be \"linear\" or \"quadratic\"; got \"{name}\"."),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Linear => "linear",
            Self::Quadratic => "quadratic",
        }
    }
}

/// Class priors as requested (`Priors` option).
#[derive(Clone, Debug, PartialEq)]
pub enum Priors {
    /// Class shares of the calibration set (the default).
    Empirical,
    /// `1/K` each.
    Uniform,
    /// One positive number per sorted class, normalised to sum 1.
    Given(Vec<f64>),
}

/// Options of [`DiscriminantAnalysis::fit`] (PATworks' defaults: linear,
/// Pooling 0, Regularization 0, empirical priors).
#[derive(Clone, Debug)]
pub struct DaOptions {
    pub kind: DaType,
    /// lambda in [0, 1] (quadratic only).
    pub pooling: f64,
    /// gamma in [0, 1].
    pub regularization: f64,
    pub priors: Priors,
}

impl Default for DaOptions {
    fn default() -> Self {
        Self {
            kind: DaType::Linear,
            pooling: 0.0,
            regularization: 0.0,
            priors: Priors::Empirical,
        }
    }
}

impl DaOptions {
    /// The constructor's validation.
    pub fn validate(&self) -> Result<()> {
        let unit = |name: &str, v: f64| {
            if v.is_finite() && (0.0..=1.0).contains(&v) {
                Ok(())
            } else {
                Err(Error::new(
                    "MATLAB:validators:mustBeLessThanOrEqual",
                    format!("{name} must be a number from 0 to 1; got {v}."),
                ))
            }
        };
        unit("Pooling", self.pooling)?;
        unit("Regularization", self.regularization)?;
        if let Priors::Given(v) = &self.priors {
            if v.is_empty() || v.iter().any(|x| !(x.is_finite() && *x > 0.0)) {
                return Err(Error::new(
                    "patworks:classification:Priors",
                    "Priors must be \"empirical\", \"uniform\" or positive values, one per class.",
                ));
            }
        }
        Ok(())
    }
}

/// A fitted discriminant analysis.
#[derive(Clone, Debug)]
pub struct DiscriminantAnalysis {
    pub options: DaOptions,
    /// Sorted class labels.
    pub classes: Labels,
    /// K x p class means.
    pub means: Mat,
    /// Prior probabilities used (1 x K).
    pub priors: Vec<f64>,
    /// Lower Cholesky factors `L = R'` of the covariances: one per class
    /// for QDA, one shared for LDA.
    pub factors: Vec<Mat>,
    /// `log det` of each class covariance.
    pub log_determinants: Vec<f64>,
    /// The shrinkage actually used per class.
    pub applied_regularization: Vec<f64>,
    /// Linear only: p x K coefficients and K constants, class score
    /// `x * coefficients + constants` (the log posterior up to a common term).
    pub coefficients: Option<Mat>,
    pub constants: Option<Vec<f64>>,
    pub num_features: usize,
    pub num_samples: usize,
}

/// Row-wise softmax.
pub(crate) fn softmax_rows(scores: &Mat) -> Mat {
    let mut out = scores.clone();
    for i in 0..out.rows {
        let row = out.row_mut(i);
        let top = row.iter().fold(f64::NEG_INFINITY, |m, v| m.max(*v));
        row.iter_mut().for_each(|v| *v = (*v - top).exp());
        let total = row.iter().fold(0.0, |s, v| s + v);
        row.iter_mut().for_each(|v| *v /= total);
    }
    out
}

/// Index of the largest value of each row (MATLAB `max`: the first on ties).
pub(crate) fn argmax_rows(m: &Mat) -> Vec<usize> {
    (0..m.rows)
        .map(|i| {
            let row = m.row(i);
            let mut best = 0;
            for (k, v) in row.iter().enumerate().skip(1) {
                if *v > row[best] {
                    best = k;
                }
            }
            best
        })
        .collect()
}

impl DiscriminantAnalysis {
    pub fn fit(x: &Mat, labels: &Labels, options: &DaOptions) -> Result<Self> {
        options.validate()?;
        check_finite(x)?;
        let (n, p) = (x.rows, x.cols);
        let (classes, codes) = native_class_labels(labels, n)?;
        let k_count = classes.len();
        if k_count < 2 {
            return Err(Error::new(
                "patworks:classification:Classes",
                "DiscriminantAnalysis needs at least two observed classes.",
            ));
        }
        let members: Vec<Vec<usize>> = (0..k_count)
            .map(|k| (0..n).filter(|&i| codes[i] == k).collect())
            .collect();
        let counts: Vec<f64> = members.iter().map(|m| m.len() as f64).collect();
        let priors = match &options.priors {
            Priors::Given(v) => {
                if v.len() != k_count {
                    return Err(Error::new(
                        "patworks:classification:Priors",
                        format!("Supply one prior per observed class ({k_count})."),
                    ));
                }
                let total = v.iter().fold(0.0, |s, x| s + x);
                v.iter().map(|x| x / total).collect()
            }
            Priors::Uniform => vec![1.0 / k_count as f64; k_count],
            Priors::Empirical => counts.iter().map(|c| c / n as f64).collect(),
        };
        let mut means = Mat::zeros(k_count, p);
        let mut scatter = Mat::zeros(p, p);
        let quadratic = options.kind == DaType::Quadratic;
        let mut class_cov = Vec::with_capacity(if quadratic { k_count } else { 0 });
        for (k, rows) in members.iter().enumerate() {
            let mean = mean_of_rows(x, rows);
            means.row_mut(k).copy_from_slice(&mean);
            let cross = cross_products(x, rows, &mean);
            for (s, c) in scatter.data.iter_mut().zip(&cross.data) {
                *s += c;
            }
            if quadratic {
                let mut cov = cross;
                let divisor = (counts[k] - 1.0).max(1.0);
                cov.data.iter_mut().for_each(|v| *v /= divisor);
                class_cov.push(cov);
            }
        }
        let mut pooled = scatter;
        let pooled_divisor = (n as f64 - k_count as f64).max(1.0);
        pooled.data.iter_mut().for_each(|v| *v /= pooled_divisor);
        let pooled_scale = (0..p).fold(0.0, |t, i| t + pooled.data[i * p + i]) / p as f64;

        let (factors, log_determinants, applied, coefficients, constants) = match options.kind {
            DaType::Linear => {
                let shrunk = shrink_covariance(&pooled, options.regularization, 0.0);
                // whitened means m_k R^-1; coefficients S^-1 m_k' = R^-1 (R'^-1 m_k').
                let mut whitened = means.clone();
                right_divide_upper(&mut whitened, &shrunk.factor);
                let mut coefficients = Mat::zeros(p, k_count);
                let l = &shrunk.factor;
                for k in 0..k_count {
                    // Solve R c = w' with R = L' (back substitution by rows of L).
                    let mut c = whitened.row(k).to_vec();
                    for a in (0..p).rev() {
                        c[a] /= l.data[a * p + a];
                        let ca = c[a];
                        for (cb, lab) in c[..a].iter_mut().zip(&l.data[a * p..a * p + a]) {
                            *cb -= lab * ca;
                        }
                    }
                    for (a, v) in c.iter().enumerate() {
                        coefficients.data[a * k_count + k] = *v;
                    }
                }
                let constants = (0..k_count)
                    .map(|k| {
                        -0.5 * whitened.row(k).iter().fold(0.0, |s, v| s + v * v) + priors[k].ln()
                    })
                    .collect::<Vec<f64>>();
                (
                    vec![shrunk.factor],
                    vec![shrunk.log_determinant; k_count],
                    vec![shrunk.applied; k_count],
                    Some(coefficients),
                    Some(constants),
                )
            }
            DaType::Quadratic => {
                let mut factors = Vec::with_capacity(k_count);
                let mut lds = Vec::with_capacity(k_count);
                let mut applied = Vec::with_capacity(k_count);
                for cov in &class_cov {
                    let mut blended = cov.clone();
                    for (b, s) in blended.data.iter_mut().zip(&pooled.data) {
                        *b = (1.0 - options.pooling) * *b + options.pooling * s;
                    }
                    let shrunk = shrink_covariance(&blended, options.regularization, pooled_scale);
                    factors.push(shrunk.factor);
                    lds.push(shrunk.log_determinant);
                    applied.push(shrunk.applied);
                }
                (factors, lds, applied, None, None)
            }
        };
        Ok(Self {
            options: options.clone(),
            classes,
            means,
            priors,
            factors,
            log_determinants,
            applied_regularization: applied,
            coefficients,
            constants,
            num_features: p,
            num_samples: n,
        })
    }

    pub fn num_classes(&self) -> usize {
        self.classes.len()
    }

    /// Discriminant scores (n x K, `decisionFunction`) and squared
    /// Mahalanobis distances to every class mean (n x K).
    pub fn discriminants(&self, x: &Mat) -> Result<(Mat, Mat)> {
        check_width(x, self.num_features)?;
        check_finite(x)?;
        let (m, k_count, p) = (x.rows, self.num_classes(), self.num_features);
        let mut distances = Mat::zeros(m, k_count);
        for k in 0..k_count {
            let mut z = x.clone();
            let mean = self.means.row(k);
            for i in 0..m {
                for (v, mu) in z.row_mut(i).iter_mut().zip(mean) {
                    *v -= mu;
                }
            }
            right_divide_upper(&mut z, &self.factors[k.min(self.factors.len() - 1)]);
            for i in 0..m {
                distances.data[i * k_count + k] = z.data[i * p..(i + 1) * p]
                    .iter()
                    .fold(0.0, |s, v| s + v * v);
            }
        }
        let mut scores = distances.clone();
        for i in 0..m {
            for k in 0..k_count {
                scores.data[i * k_count + k] = self.priors[k].ln()
                    - 0.5 * self.log_determinants[k]
                    - 0.5 * distances.data[i * k_count + k];
            }
        }
        Ok((scores, distances))
    }

    /// Posterior probabilities (n x K).
    pub fn predict_proba(&self, x: &Mat) -> Result<Mat> {
        Ok(softmax_rows(&self.discriminants(x)?.0))
    }

    /// The class of the largest posterior (index into `classes`).
    pub fn predict_indices(&self, x: &Mat) -> Result<Vec<usize>> {
        Ok(argmax_rows(&self.predict_proba(x)?))
    }

    /// Everything a prediction reports, from one pass: labels, posteriors,
    /// scores and squared Mahalanobis distances.
    pub fn classify(&self, x: &Mat) -> Result<DaPrediction> {
        let (scores, distances) = self.discriminants(x)?;
        let posteriors = softmax_rows(&scores);
        Ok(DaPrediction {
            labels: argmax_rows(&posteriors),
            posteriors,
            scores,
            distances,
        })
    }
}

/// One pass of [`DiscriminantAnalysis::classify`].
#[derive(Clone, Debug)]
pub struct DaPrediction {
    /// Class of the largest posterior (the first on ties).
    pub labels: Vec<usize>,
    pub posteriors: Mat,
    /// Log posterior up to a common constant (`decisionFunction`).
    pub scores: Mat,
    /// Squared Mahalanobis distances to the class means.
    pub distances: Mat,
}

/// `C'C` of the rows `rows` of `x` centred by `mean` (p x p): the centred
/// columns stored contiguously, one inner product per pair, symmetric.
fn cross_products(x: &Mat, rows: &[usize], mean: &[f64]) -> Mat {
    let p = x.cols;
    let n = rows.len();
    let mut columns = vec![0.0; p * n];
    for (t, &i) in rows.iter().enumerate() {
        for (j, (v, m)) in x.row(i).iter().zip(mean).enumerate() {
            columns[j * n + t] = v - m;
        }
    }
    let mut out = Mat::zeros(p, p);
    for a in 0..p {
        let ca = &columns[a * n..(a + 1) * n];
        for b in a..p {
            let v = dot(ca, &columns[b * n..(b + 1) * n]);
            out.data[a * p + b] = v;
            out.data[b * p + a] = v;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shrinkage_ladder_and_fallback_target() {
        // Rank one: g rises above zero.
        let s = Mat::new(2, 2, vec![1.0, 1.0, 1.0, 1.0]).unwrap();
        let r = shrink_covariance(&s, 0.0, 0.0);
        assert!(r.applied > 0.0);
        // Zero covariance: target from the fallback scale; g = 1e-10 works.
        let z = Mat::zeros(2, 2);
        let r = shrink_covariance(&z, 0.0, 4.0);
        assert_eq!(r.applied, 1e-10);
        assert!((r.factor.data[0] - (1e-10f64 * 4.0).sqrt()).abs() < 1e-20);
        // Well conditioned: g = gamma.
        let s = Mat::new(2, 2, vec![2.0, 0.5, 0.5, 1.0]).unwrap();
        let r = shrink_covariance(&s, 0.0, 0.0);
        assert_eq!(r.applied, 0.0);
        assert!((r.log_determinant - (2.0f64 - 0.25).ln()).abs() < 1e-14);
    }
}
