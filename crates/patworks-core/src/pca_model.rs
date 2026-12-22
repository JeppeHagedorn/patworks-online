//! `patworks.decomposition.PCA` with every deterministic option: a count, a
//! variance fraction or all components (`NumComponents`), whitening
//! (`Whiten`), the solvers "full" and "covariance_eigh" (and this port's
//! "auto"), the covariance factor (`StoreCovariance`), EM imputation of
//! calibration gaps (`MissingX="em"`, Walczak & Massart 2001) and the scores
//! of new rows with gaps (`MissingX="tsr"` / `"pmp"`).
//!
//! The decomposition is [`crate::pca::Pca`] (unchanged): "full" is its exact
//! SVD route, "auto" its fastest certified route. "covariance_eigh" is the
//! eigendecomposition of `Xc'Xc/(n-1)` (as PATworks, `XScores = Xc V`); this
//! port takes it from the SVD of that symmetric positive semidefinite
//! matrix, so eigenvalues below rounding are their magnitudes where MATLAB
//! clips negative rounding to 0. "randomized" is not ported: it draws from
//! MATLAB's `randn` stream, which this port does not reproduce.
//!
//! A fraction keeps the fewest components whose cumulative explained
//! variance exceeds it (PATworks: `find(cumsum(v)/total > f, 1)`, all when
//! none does); it needs every variance, so "auto" with a fraction uses the
//! exact route. EM: gaps start at their column means; a model with the
//! asked components is fitted to the completed data (centring re-estimated
//! each time) and the gaps replaced by its reconstruction until the
//! relative change `||new - old|| / max(||new||, realmin)` is at most
//! `tolerance`, or `max_iterations`; the stored model is the fit to the
//! completed data, with the covariance factor always kept.

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::missing::{covariance_factor, covariance_factor_from, missing_scores, missing_start, MissingMethod};
use crate::pca::{Pca, Solver};
use crate::spectral_precision::format_g;
use crate::svd::svd_econ;

/// PATworks' `NumComponents`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ComponentCount {
    /// `[]`: all `min(n, p)`.
    All,
    Count(usize),
    /// A variance fraction in (0, 1).
    Fraction(f64),
}

impl ComponentCount {
    /// From a number: NaN is `[]`; positive integers are counts, values in
    /// (0, 1) fractions; anything else `patworks:decomposition:InvalidComponentCount`.
    pub fn from_number(value: f64) -> Result<Self> {
        if value.is_nan() {
            return Ok(Self::All);
        }
        if !value.is_finite() || value <= 0.0 || (value >= 1.0 && value.fract() != 0.0) {
            return Err(Error::new(
                "patworks:decomposition:InvalidComponentCount",
                "NumComponents must be empty, a positive integer, or a variance fraction.",
            ));
        }
        Ok(if value < 1.0 {
            Self::Fraction(value)
        } else {
            Self::Count(value as usize)
        })
    }
}

/// PATworks' `Solver` (deterministic ones) plus this port's "auto".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PcaSolverOption {
    Full,
    CovarianceEigh,
    Auto,
}

impl PcaSolverOption {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "full" => Ok(Self::Full),
            "covariance_eigh" => Ok(Self::CovarianceEigh),
            "auto" => Ok(Self::Auto),
            "randomized" => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                "Solver \"randomized\" is not ported (it draws from MATLAB's randn stream); use \"full\", \"covariance_eigh\" or \"auto\".",
            )),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Solver must be \"full\", \"covariance_eigh\" or \"auto\"; got \"{name}\"."),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::CovarianceEigh => "covariance_eigh",
            Self::Auto => "auto",
        }
    }
}

/// Options of `patworks.decomposition.PCA`; defaults as in PATworks.
#[derive(Clone, Debug, PartialEq)]
pub struct PcaOptions {
    pub num_components: ComponentCount,
    pub whiten: bool,
    pub solver: PcaSolverOption,
    pub store_covariance: bool,
    /// `MissingX="em"` when true (else "error").
    pub missing_em: bool,
    pub max_iterations: usize,
    pub tolerance: f64,
}

impl Default for PcaOptions {
    fn default() -> Self {
        PcaOptions {
            num_components: ComponentCount::All,
            whiten: false,
            solver: PcaSolverOption::Full,
            store_covariance: false,
            missing_em: false,
            max_iterations: 500,
            tolerance: 1e-8,
        }
    }
}

impl PcaOptions {
    pub fn validate(&self) -> Result<()> {
        if self.max_iterations < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "MaxIterations must be a positive integer.",
            ));
        }
        if !(self.tolerance.is_finite() && self.tolerance > 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "Tolerance must be a positive finite number.",
            ));
        }
        if let ComponentCount::Count(0) = self.num_components {
            return Err(Error::new(
                "patworks:decomposition:InvalidComponentCount",
                "NumComponents must be empty, a positive integer, or a variance fraction.",
            ));
        }
        Ok(())
    }
}

/// A fitted PCA with its options and imputation report.
#[derive(Clone, Debug)]
pub struct PcaModel {
    pub options: PcaOptions,
    /// Components, scores, variances (never whitened).
    pub pca: Pca,
    /// p x r factor of the calibration covariance (StoreCovariance or EM).
    pub covariance_factor: Option<Mat>,
    pub num_iterations: usize,
    /// "complete-data", "relative-change" or "maximum-iterations".
    pub termination_reason: &'static str,
    pub num_missing: usize,
    pub missing_fraction: f64,
    /// (row, column), 0-based, in MATLAB's column-major order of `find`.
    pub missing_entries: Vec<(usize, usize)>,
    pub imputed_values: Vec<f64>,
    /// `LastRelativeChange`: relative update of the imputed values in the
    /// last iteration (0 when nothing was imputed).
    pub last_relative_change: f64,
    /// `MaxAbsImputed`: largest |imputed value| (0 when nothing was imputed).
    pub max_abs_imputed: f64,
    /// `MaxAbsObserved`: largest |observed value| of the variables with gaps
    /// (0 when nothing was imputed).
    pub max_abs_observed: f64,
    /// patworks:missing:NotConverged, when it applies.
    pub warnings: Vec<String>,
}

/// The imputation of a calibration block with gaps.
#[derive(Default)]
struct Imputation {
    iterations: usize,
    reason: &'static str,
    entries: Vec<(usize, usize)>,
    values: Vec<f64>,
    change: f64,
    max_abs_observed: f64,
}

/// `emNotConvergedMessage.m` for a PCA on its own, without its last
/// sentence (gridSearch and randomSearch rejecting such candidates): this
/// port has no PCA step that a search could reach.
fn not_converged_message(components: usize, options: &PcaOptions, em: &Imputation) -> String {
    format!(
        "The MissingX=\"em\" imputation of patworks.decomposition.PCA ({components} components) did not converge: \
         it stopped at MaxIterations={} with a last relative update of {} (Tolerance {}). \
         Largest imputed |value| {}; largest observed |value| of the variables with gaps {}. \
         The {} imputed values and the model fitted to them may be unreliable, and more iterations or a looser \
         Tolerance can make a diverging imputation worse. Check ImputedValues, try fewer components, or fill the \
         gaps in a separate Pipeline step before the model (FittedImputer). (patworks:missing:NotConverged)",
        options.max_iterations,
        format_g(em.change, 3),
        format_g(options.tolerance, 3),
        format_g(max_abs(&em.values), 4),
        format_g(em.max_abs_observed, 4),
        em.values.len(),
    )
}

fn max_abs(values: &[f64]) -> f64 {
    values.iter().fold(0.0, |m, v| m.max(v.abs()))
}

/// Diagnostics of rows (PATworks `diagnostics`).
#[derive(Clone, Debug)]
pub struct PcaModelDiagnostics {
    pub scores: Mat,
    pub reconstruction: Mat,
    /// NaN at missing variables.
    pub residuals: Mat,
    pub q_residuals: Vec<f64>,
    pub hotelling_t2: Vec<f64>,
    /// Some row needed the minimum-norm score estimate.
    pub ill_conditioned: bool,
}

fn centred(x: &Mat, mean: &[f64]) -> Mat {
    let mut c = x.clone();
    for i in 0..x.rows {
        for (v, m) in c.row_mut(i).iter_mut().zip(mean) {
            *v -= m;
        }
    }
    c
}

/// The informative-component mask of PATworks (`scale > 1e-12 max scale`).
fn informative(variances: &[f64]) -> Vec<bool> {
    let scale: Vec<f64> = variances.iter().map(|v| v.sqrt()).collect();
    let largest = scale.iter().cloned().fold(0.0, f64::max);
    scale.iter().map(|s| *s > 1e-12 * largest).collect()
}

/// Keep the leading `count` components of a model fitted with all of them.
fn truncate(full: &Pca, count: usize) -> Pca {
    let p = full.mean.len();
    let n = full.x_scores.rows;
    let mut components = Mat::zeros(count, p);
    for a in 0..count {
        components.row_mut(a).copy_from_slice(full.components.row(a));
    }
    let mut x_scores = Mat::zeros(n, count);
    for i in 0..n {
        for a in 0..count {
            x_scores.data[i * count + a] = full.x_scores.get(i, a);
        }
    }
    let rest = &full.explained_variance[count..];
    let noise_variance = if rest.is_empty() {
        0.0
    } else {
        rest.iter().sum::<f64>() / rest.len() as f64
    };
    Pca {
        num_components: count,
        num_samples: full.num_samples,
        mean: full.mean.clone(),
        components,
        singular_values: full.singular_values[..count].to_vec(),
        explained_variance: full.explained_variance[..count].to_vec(),
        explained_variance_ratio: full.explained_variance_ratio[..count].to_vec(),
        noise_variance,
        x_scores,
    }
}

/// `find(cumsum(v)/total > f, 1)`, or all.
fn fraction_count(variances: &[f64], total: f64, fraction: f64) -> Result<usize> {
    if total <= 0.0 {
        return Err(Error::new(
            "patworks:decomposition:ZeroVariance",
            "A variance-fraction component count requires varying data.",
        ));
    }
    let mut sum = 0.0;
    for (k, v) in variances.iter().enumerate() {
        sum += v;
        if sum / total > fraction {
            return Ok(k + 1);
        }
    }
    Ok(variances.len())
}

/// PCA.m `fitComplete`: the model of complete data and, when asked, the
/// covariance factor of its centred rows.
fn fit_complete(x: &Mat, options: &PcaOptions, factor: bool) -> Result<(Pca, Option<Mat>)> {
    let (n, p) = (x.rows, x.cols);
    if n < 2 {
        return Err(Error::new(
            "patworks:decomposition:TooFewSamples",
            "PCA requires at least two calibration samples.",
        ));
    }
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra must be finite (no NaN or Inf); fit with MissingX=\"em\" for calibration gaps.",
        ));
    }
    let max_rank = n.min(p);
    if let ComponentCount::Count(c) = options.num_components {
        if c > max_rank {
            return Err(Error::new(
                "patworks:decomposition:TooManyComponents",
                "NumComponents must not exceed min(samples,features).",
            ));
        }
    }
    match options.solver {
        PcaSolverOption::CovarianceEigh => covariance_eigh(x, options, factor),
        solver => {
            let route = if solver == PcaSolverOption::Auto && !matches!(options.num_components, ComponentCount::Fraction(_)) {
                Solver::Auto
            } else {
                Solver::Full
            };
            let model = match options.num_components {
                ComponentCount::All => Pca::fit_with(x, Some(max_rank), route)?,
                ComponentCount::Count(c) => Pca::fit_with(x, Some(c), route)?,
                ComponentCount::Fraction(f) => {
                    let full = Pca::fit_with(x, Some(max_rank), Solver::Full)?;
                    let total: f64 = full.explained_variance.iter().sum();
                    let count = fraction_count(&full.explained_variance, total, f)?;
                    truncate(&full, count)
                }
            };
            let f = if factor {
                Some(covariance_factor(&centred(x, &model.mean)))
            } else {
                None
            };
            Ok((model, f))
        }
    }
}

/// `Solver="covariance_eigh"`.
fn covariance_eigh(x: &Mat, options: &PcaOptions, factor: bool) -> Result<(Pca, Option<Mat>)> {
    let (n, p) = (x.rows, x.cols);
    let max_rank = n.min(p);
    let mean = x.column_means();
    let c = centred(x, &mean);
    let mut cov = Mat::zeros(p, p);
    for i in 0..n {
        let row = c.row(i);
        for a in 0..p {
            let ra = row[a];
            if ra == 0.0 {
                continue;
            }
            for b in 0..p {
                cov.data[a * p + b] += ra * row[b];
            }
        }
    }
    let denom = (n - 1) as f64;
    for a in 0..p {
        for b in 0..=a {
            let v = (cov.data[a * p + b] / denom + cov.data[b * p + a] / denom) / 2.0;
            cov.data[a * p + b] = v;
            cov.data[b * p + a] = v;
        }
    }
    let svd = svd_econ(&cov);
    let variances: Vec<f64> = svd.s[..max_rank].iter().map(|v| v.max(0.0)).collect();
    let total: f64 = variances.iter().sum();
    let count = match options.num_components {
        ComponentCount::All => max_rank,
        ComponentCount::Count(k) => k,
        ComponentCount::Fraction(f) => fraction_count(&variances, total, f)?,
    };
    // right = V(:, 1:maxRank), sign: largest |loading| positive.
    let mut right = Mat::zeros(p, max_rank);
    for k in 0..max_rank.min(svd.v.cols) {
        let column = svd.v.column(k);
        let mut best = 0;
        for (j, value) in column.iter().enumerate() {
            if value.abs() > column[best].abs() {
                best = j;
            }
        }
        let sign = if column[best] < 0.0 { -1.0 } else { 1.0 };
        for j in 0..p {
            right.data[j * max_rank + k] = sign * column[j];
        }
    }
    let values: Vec<f64> = variances.iter().map(|v| (v * denom).sqrt()).collect();
    let mut components = Mat::zeros(count, p);
    for a in 0..count {
        for j in 0..p {
            components.data[a * p + j] = right.get(j, a);
        }
    }
    let mut x_scores = Mat::zeros(n, count);
    for i in 0..n {
        for a in 0..count {
            x_scores.data[i * count + a] = (0..p).map(|j| c.get(i, j) * right.get(j, a)).sum();
        }
    }
    let noise_variance = if count < variances.len() {
        variances[count..].iter().sum::<f64>() / (variances.len() - count) as f64
    } else {
        0.0
    };
    let f = if factor {
        Some(covariance_factor_from(&right, &values, n))
    } else {
        None
    };
    Ok((
        Pca {
            num_components: count,
            num_samples: n,
            mean,
            components,
            singular_values: values[..count].to_vec(),
            explained_variance: variances[..count].to_vec(),
            explained_variance_ratio: variances[..count].iter().map(|v| v / total).collect(),
            noise_variance,
            x_scores,
        },
        f,
    ))
}

impl PcaModel {
    /// Fit; calibration NaN only with `missing_em`.
    pub fn fit(x: &Mat, options: &PcaOptions) -> Result<Self> {
        options.validate()?;
        let (n, p) = (x.rows, x.cols);
        let has_gaps = x.data.iter().any(|v| v.is_nan());
        let mut em = Imputation { reason: "complete-data", ..Imputation::default() };
        let mut data = x.clone();
        if options.missing_em && has_gaps {
            if x.data.iter().any(|v| v.is_infinite()) {
                return Err(Error::new(
                    "MATLAB:validators:mustBeFinite",
                    "Spectra must not contain Inf.",
                ));
            }
            let (mut filled, gaps) = missing_start(x)?;
            // Column-major order of MATLAB's find(gaps).
            let mut order = Vec::new();
            for j in 0..p {
                for i in 0..n {
                    if gaps[i * p + j] {
                        order.push(i * p + j);
                    }
                }
            }
            let gapped: Vec<bool> = (0..p).map(|j| (0..n).any(|i| gaps[i * p + j])).collect();
            let max_abs_observed = (0..n * p)
                .filter(|&k| gapped[k % p] && !gaps[k])
                .fold(0.0, |m: f64, k| m.max(x.data[k].abs()));
            let mut previous: Vec<f64> = order.iter().map(|&k| filled.data[k]).collect();
            let mut change = 0.0;
            let mut reason = "maximum-iterations";
            let mut iterations = 0;
            for iteration in 1..=options.max_iterations {
                let (work, _) = fit_complete(&filled, options, false)?;
                if iteration == 1 && work.num_components >= (n - 1).min(p) {
                    return Err(Error::new(
                        "patworks:missing:TooManyComponents",
                        format!(
                            "MissingX=\"em\" needs fewer than min(samples-1, variables) = {} components; with {} the model reproduces the mean-filled data and cannot impute.",
                            (n - 1).min(p),
                            work.num_components
                        ),
                    ));
                }
                let rebuilt = work.inverse_transform(&work.x_scores)?;
                let current: Vec<f64> = order.iter().map(|&k| rebuilt.data[k]).collect();
                let diff: f64 = current
                    .iter()
                    .zip(&previous)
                    .map(|(a, b)| (a - b) * (a - b))
                    .sum::<f64>()
                    .sqrt();
                let size = dot(&current, &current).sqrt();
                change = diff / size.max(f64::MIN_POSITIVE);
                for (&k, v) in order.iter().zip(&current) {
                    filled.data[k] = *v;
                }
                previous = current;
                iterations = iteration;
                if change <= options.tolerance {
                    reason = "relative-change";
                    break;
                }
            }
            em = Imputation {
                iterations,
                reason,
                entries: order.iter().map(|&k| (k / p, k % p)).collect(),
                values: previous,
                change,
                max_abs_observed,
            };
            data = filled;
        }
        let keep_factor = options.store_covariance || options.missing_em;
        let (pca, factor) = fit_complete(&data, options, keep_factor)?;
        let warnings = if em.reason == "maximum-iterations" {
            vec![not_converged_message(pca.num_components, options, &em)]
        } else {
            Vec::new()
        };
        Ok(PcaModel {
            options: options.clone(),
            pca,
            covariance_factor: factor,
            num_iterations: em.iterations,
            termination_reason: em.reason,
            num_missing: em.values.len(),
            missing_fraction: em.values.len() as f64 / (n * p) as f64,
            missing_entries: em.entries,
            last_relative_change: em.change,
            max_abs_imputed: max_abs(&em.values),
            max_abs_observed: em.max_abs_observed,
            imputed_values: em.values,
            warnings,
        })
    }

    /// `Converged`: false when the imputation stopped at MaxIterations.
    pub fn converged(&self) -> bool {
        self.termination_reason != "maximum-iterations"
    }

    pub fn num_components(&self) -> usize {
        self.pca.num_components
    }

    /// MissingX of a prediction method: as given, else "tsr" for input with
    /// NaN of an EM model, else "error".
    pub fn missing_method(&self, given: Option<MissingMethod>, x: &Mat) -> MissingMethod {
        if let Some(m) = given {
            return m;
        }
        if self.options.missing_em && x.data.iter().any(|v| v.is_nan()) {
            MissingMethod::Tsr
        } else {
            MissingMethod::Error
        }
    }

    fn check_width(&self, x: &Mat) -> Result<()> {
        if x.cols != self.pca.mean.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.pca.mean.len(),
                    x.cols
                ),
            ));
        }
        Ok(())
    }

    /// Raw scores (`transformLatent`) and whether some row was ill conditioned.
    pub fn transform_latent(&self, x: &Mat, missing: Option<MissingMethod>) -> Result<(Mat, bool)> {
        self.check_width(x)?;
        let method = self.missing_method(missing, x);
        if method == MissingMethod::Error {
            if !x.is_finite() {
                return Err(Error::new(
                    "MATLAB:validators:mustBeFinite",
                    "Spectra must be finite (no NaN or Inf); give missingX \"tsr\" or \"pmp\" for rows with gaps.",
                ));
            }
            return Ok((self.pca.transform(x)?, false));
        }
        if x.data.iter().any(|v| v.is_infinite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must not contain Inf.",
            ));
        }
        let (m, p) = (x.rows, x.cols);
        let mut filled = x.clone();
        filled.data.iter_mut().for_each(|v| {
            if v.is_nan() {
                *v = 0.0
            }
        });
        let mut scores = self.pca.transform(&filled)?;
        let incomplete: Vec<usize> = (0..m)
            .filter(|&i| x.row(i).iter().any(|v| v.is_nan()))
            .collect();
        let mut ill = false;
        if !incomplete.is_empty() {
            let mut gapped = x.select_rows(&incomplete);
            for r in 0..gapped.rows {
                for (v, mu) in gapped.row_mut(r).iter_mut().zip(&self.pca.mean) {
                    *v -= mu;
                }
            }
            let a = self.pca.num_components;
            let mut loadings = Mat::zeros(p, a);
            for c in 0..a {
                for j in 0..p {
                    loadings.data[j * a + c] = self.pca.components.get(c, j);
                }
            }
            let (est, warned) = missing_scores(
                &gapped,
                method,
                &loadings,
                &loadings,
                self.covariance_factor.as_ref(),
            )?;
            ill = warned;
            for (k, &i) in incomplete.iter().enumerate() {
                scores.row_mut(i).copy_from_slice(est.row(k));
            }
        }
        Ok((scores, ill))
    }

    /// Scores, whitened when `whiten` (numerically null components 0).
    pub fn transform(&self, x: &Mat, missing: Option<MissingMethod>) -> Result<(Mat, bool)> {
        let (mut scores, ill) = self.transform_latent(x, missing)?;
        if self.options.whiten {
            let mask = informative(&self.pca.explained_variance);
            let a = scores.cols;
            for i in 0..scores.rows {
                for c in 0..a {
                    let v = &mut scores.data[i * a + c];
                    *v = if mask[c] {
                        *v / self.pca.explained_variance[c].sqrt()
                    } else {
                        0.0
                    };
                }
            }
        }
        Ok((scores, ill))
    }

    /// Spectra from scores (whitened scores when `whiten`).
    pub fn inverse_transform(&self, scores: &Mat) -> Result<Mat> {
        if !scores.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Scores must be finite.",
            ));
        }
        if scores.cols != self.pca.num_components {
            return Err(Error::new(
                "patworks:decomposition:ScoreSize",
                "Scores must have one column per retained component.",
            ));
        }
        if self.options.whiten {
            let mut s = scores.clone();
            let a = s.cols;
            for i in 0..s.rows {
                for c in 0..a {
                    s.data[i * a + c] *= self.pca.explained_variance[c].sqrt();
                }
            }
            return self.pca.inverse_transform(&s);
        }
        self.pca.inverse_transform(scores)
    }

    /// Scores (raw), reconstruction, residuals, Q (observed variables) and T².
    pub fn diagnostics(&self, x: &Mat, missing: Option<MissingMethod>) -> Result<PcaModelDiagnostics> {
        let (scores, ill) = self.transform_latent(x, missing)?;
        let reconstruction = self.pca.inverse_transform(&scores)?;
        let (m, p) = (x.rows, x.cols);
        let mut residuals = Mat::zeros(m, p);
        for k in 0..m * p {
            residuals.data[k] = x.data[k] - reconstruction.data[k];
        }
        let q_residuals = (0..m)
            .map(|i| {
                residuals
                    .row(i)
                    .iter()
                    .filter(|v| !v.is_nan())
                    .map(|v| v * v)
                    .sum()
            })
            .collect();
        let mask = informative(&self.pca.explained_variance);
        let a = scores.cols;
        let hotelling_t2 = (0..m)
            .map(|i| {
                (0..a)
                    .filter(|&c| mask[c])
                    .map(|c| {
                        let t = scores.get(i, c);
                        t * t / self.pca.explained_variance[c]
                    })
                    .sum()
            })
            .collect();
        Ok(PcaModelDiagnostics {
            scores,
            reconstruction,
            residuals,
            q_residuals,
            hotelling_t2,
            ill_conditioned: ill,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(n: usize, p: usize) -> Mat {
        let mut x = Vec::new();
        for i in 0..n {
            let fi = i as f64;
            for j in 0..p {
                let fj = j as f64;
                x.push(
                    (0.5 * fi).sin() * (0.3 * fj).cos()
                        + 0.4 * (0.2 * fi).cos() * (0.7 * fj).sin()
                        + 0.05 * ((fi * 1.3 + fj * 0.7).sin())
                        + 0.1 * fj,
                );
            }
        }
        Mat::new(n, p, x).unwrap()
    }

    #[test]
    fn full_solver_with_a_count_is_the_existing_pca() {
        let x = data(15, 8);
        let model = PcaModel::fit(
            &x,
            &PcaOptions {
                num_components: ComponentCount::Count(3),
                ..PcaOptions::default()
            },
        )
        .unwrap();
        let reference = Pca::fit_with(&x, Some(3), Solver::Full).unwrap();
        assert_eq!(model.pca.components.data, reference.components.data);
        assert_eq!(model.pca.x_scores.data, reference.x_scores.data);
        assert_eq!(model.pca.noise_variance, reference.noise_variance);
    }

    #[test]
    fn fraction_keeps_the_fewest_components_above_it() {
        let x = data(15, 8);
        let model = PcaModel::fit(
            &x,
            &PcaOptions {
                num_components: ComponentCount::Fraction(0.9),
                ..PcaOptions::default()
            },
        )
        .unwrap();
        let k = model.pca.num_components;
        let total: f64 = model.pca.explained_variance_ratio.iter().sum();
        assert!(total > 0.9);
        let less: f64 = model.pca.explained_variance_ratio[..k - 1].iter().sum();
        assert!(less <= 0.9);
        let flat = Mat::new(4, 3, vec![3.0, 5.0, 7.0].repeat(4)).unwrap();
        let err = PcaModel::fit(
            &flat,
            &PcaOptions {
                num_components: ComponentCount::Fraction(0.9),
                ..PcaOptions::default()
            },
        )
        .unwrap_err();
        assert_eq!(err.id, "patworks:decomposition:ZeroVariance");
    }

    #[test]
    fn covariance_eigh_agrees_with_full() {
        let x = data(15, 8);
        let opts = |solver| PcaOptions {
            num_components: ComponentCount::Count(3),
            solver,
            ..PcaOptions::default()
        };
        let a = PcaModel::fit(&x, &opts(PcaSolverOption::Full)).unwrap();
        let b = PcaModel::fit(&x, &opts(PcaSolverOption::CovarianceEigh)).unwrap();
        for (u, v) in a.pca.components.data.iter().zip(&b.pca.components.data) {
            assert!((u - v).abs() < 1e-10);
        }
        assert!((a.pca.noise_variance - b.pca.noise_variance).abs() < 1e-12);
    }

    #[test]
    fn whitened_scores_have_unit_variance_and_invert() {
        let x = data(15, 8);
        let model = PcaModel::fit(
            &x,
            &PcaOptions {
                num_components: ComponentCount::Count(3),
                whiten: true,
                ..PcaOptions::default()
            },
        )
        .unwrap();
        let (t, _) = model.transform(&x, None).unwrap();
        for c in 0..3 {
            let col = t.column(c);
            let mean = col.iter().sum::<f64>() / 15.0;
            let var = col.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / 14.0;
            assert!((var - 1.0).abs() < 1e-12);
        }
        let back = model.inverse_transform(&t).unwrap();
        let plain = model.pca.inverse_transform(&model.pca.transform(&x).unwrap()).unwrap();
        for (a, b) in back.data.iter().zip(&plain.data) {
            assert!((a - b).abs() < 1e-12);
        }
        // Constant data: whitened scores stay zero.
        let flat = Mat::new(8, 3, vec![3.0, 5.0, 7.0].repeat(8)).unwrap();
        let m = PcaModel::fit(&flat, &PcaOptions { whiten: true, ..PcaOptions::default() }).unwrap();
        let (s, _) = m.transform(&flat, None).unwrap();
        assert!(s.data.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn em_on_complete_data_is_the_plain_model_and_recovers_low_rank_gaps() {
        let x = data(20, 10);
        let plain = PcaModel::fit(&x, &PcaOptions { num_components: ComponentCount::Count(3), ..PcaOptions::default() }).unwrap();
        let em_opts = PcaOptions {
            num_components: ComponentCount::Count(3),
            missing_em: true,
            max_iterations: 5000,
            tolerance: 1e-13,
            ..PcaOptions::default()
        };
        let em = PcaModel::fit(&x, &em_opts).unwrap();
        assert_eq!(em.pca.components.data, plain.pca.components.data);
        assert_eq!(em.termination_reason, "complete-data");
        // Exact rank-2 data with gaps.
        let (n, p) = (20, 10);
        let mut low = Vec::new();
        for i in 0..n {
            for j in 0..p {
                let (fi, fj) = (i as f64, j as f64);
                low.push(1.0 + (0.5 * fi).sin() * (0.3 * fj).cos() + (0.2 * fi).cos() * (0.7 * fj).sin());
            }
        }
        // The largest values lie in a column without gaps, which max_abs_observed leaves out (centring removes the 100).
        for i in 0..n {
            low[i * p + 3] += 100.0;
        }
        let low = Mat::new(n, p, low).unwrap();
        let mut gapped = low.clone();
        for &(i, j) in &[(1usize, 2usize), (4, 7), (9, 0), (13, 5), (17, 9)] {
            gapped.data[i * p + j] = f64::NAN;
        }
        let model = PcaModel::fit(&gapped, &PcaOptions { num_components: ComponentCount::Count(2), ..em_opts.clone() }).unwrap();
        assert_eq!(model.num_missing, 5);
        assert!(model.converged() && model.last_relative_change <= 1e-13 && model.warnings.is_empty());
        assert_eq!(model.max_abs_imputed, max_abs(&model.imputed_values));
        let gapped_columns = [0usize, 2, 5, 7, 9];
        let observed = (0..n * p)
            .filter(|k| gapped_columns.contains(&(k % p)))
            .map(|k| gapped.data[k])
            .filter(|v| !v.is_nan())
            .fold(0.0, |m: f64, v| m.max(v.abs()));
        assert_eq!(model.max_abs_observed, observed);
        assert!(observed < 10.0 && max_abs(&low.data) > 90.0);
        assert!(em.converged() && em.last_relative_change == 0.0 && em.max_abs_imputed == 0.0 && em.max_abs_observed == 0.0);
        let limited = PcaModel::fit(&gapped, &PcaOptions { num_components: ComponentCount::Count(2), max_iterations: 2, ..em_opts.clone() }).unwrap();
        assert!(!limited.converged() && limited.num_iterations == 2 && limited.last_relative_change > 1e-13);
        for part in [
            "patworks.decomposition.PCA (2 components) did not converge: it stopped at MaxIterations=2 with a last relative update of ".to_string(),
            format!("last relative update of {} (Tolerance 1e-13)", format_g(limited.last_relative_change, 3)),
            format!("Largest imputed |value| {}; largest observed |value| of the variables with gaps {}.", format_g(limited.max_abs_imputed, 4), format_g(observed, 4)),
            "The 5 imputed values".to_string(),
        ] {
            assert!(limited.warnings[0].contains(&part), "{part}\n{}", limited.warnings[0]);
        }
        for (&(i, j), v) in model.missing_entries.iter().zip(&model.imputed_values) {
            assert!((v - low.get(i, j)).abs() < 1e-6, "{i} {j}");
        }
        // Too many components cannot impute.
        let err = PcaModel::fit(&gapped, &PcaOptions { num_components: ComponentCount::All, ..em_opts }).unwrap_err();
        assert_eq!(err.id, "patworks:missing:TooManyComponents");
    }

    /// TrimmedScoreRankTest.weakObservedBandStillDeterminesTheSecondContrast:
    /// orthogonal Hadamard contrasts, column 4 a 1e-4 copy of column 2.
    /// Observing columns 1 and 4 fixes both; the reconstruction was
    /// [3 0 0 0] with the pseudo-inverse of the Gram matrix (AbsTol 1e-10).
    #[test]
    fn tsr_reconstructs_from_a_weak_observed_band() {
        // Columns 2, 3 and 4 of hadamard(8) (Sylvester's construction).
        let sign = |i: usize, j: usize| if (i & j).count_ones() % 2 == 0 { 1.0 } else { -1.0 };
        let mut x = Vec::new();
        for i in 0..8 {
            x.extend([3.0 * sign(i, 1), 2.0 * sign(i, 2), sign(i, 3), 2e-4 * sign(i, 2)]);
        }
        let x = Mat::new(8, 4, x).unwrap();
        for solver in [PcaSolverOption::Full, PcaSolverOption::CovarianceEigh] {
            let model = PcaModel::fit(
                &x,
                &PcaOptions {
                    num_components: ComponentCount::Count(3),
                    store_covariance: true,
                    solver,
                    ..PcaOptions::default()
                },
            )
            .unwrap();
            let query = Mat::new(1, 4, vec![3.0, f64::NAN, f64::NAN, 2e-4]).unwrap();
            let (t, ill) = model.transform(&query, Some(MissingMethod::Tsr)).unwrap();
            assert!(ill);
            let rebuilt = model.inverse_transform(&t).unwrap();
            for (a, b) in rebuilt.data.iter().zip([3.0, 2.0, 0.0, 2e-4]) {
                assert!((a - b).abs() <= 1e-10, "{solver:?}: {:?}", rebuilt.data);
            }
        }
    }
}
