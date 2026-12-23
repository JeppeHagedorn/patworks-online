//! Missing predictor values of `patworks.regression.PLS` and
//! `patworks.classification.PLSDA`: `MissingX` at fit ("error" or "em") and
//! at prediction ("error", "tsr" or "pmp"), and `StoreCovariance`.
//!
//! [`Gapped`] holds the fitted model unchanged ([`Pls`] with any of the four
//! algorithms, [`Pls2`] or [`Plsda`]) with what PATworks stores beside it:
//! the report of the imputation and what TSR needs. Without gaps in the
//! calibration spectra the model is the plain model bit for bit, whatever the
//! options; after an imputation ([`crate::em`]) it is the plain model of the
//! completed spectra ([`Gapped::completed`]), which every diagnostic of the
//! calibration rows must read instead of the spectra with gaps.
//!
//! New rows. Complete rows go through the plain model's own code, so their
//! results keep their bits whatever the other rows hold. The scores of a row
//! with gaps are estimated ([`missing_scores_rows`]) with the loadings and
//! rotations of the leading `min(count, MaxStableComponents)` components; the
//! other scores are zero, and with no stable component all are, without an
//! error. Its responses are `T Q'` in the units of Y. For a curve over
//! component counts the scores are estimated again for every count. The
//! default method is "tsr" for a model fitted with "em" and rows with gaps,
//! else "error".
//!
//! TSR takes the covariance factor `Zc'/sqrt(n-1)` of the centred, scaled and
//! completed calibration spectra, formed on the first row with gaps
//! ([`direct_covariance_factor`]). PATworks' factor, from an SVD, gives the
//! same scores up to rounding; [`Gapped::covariance_factor`] computes it for
//! a reader of `CovarianceFactor`.
//!
//! Not ported: `MissingY`.

use std::sync::OnceLock;

use crate::class_metrics::Labels;
use crate::em::{self, EmOptions, Imputation};
use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::missing::{
    covariance_factor, direct_covariance_factor, missing_scores_rows, MissingMethod,
};
use crate::pls::Pls;
use crate::pls2::{reconstruct, Pls2, Pls2Options};
use crate::pls_algorithms::{fit_pls, PlsAlgorithm};
use crate::plsda::{self, Plsda};

/// The options of a PLS or PLS-DA on missing values; defaults as PATworks.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct MissingOptions {
    /// `MissingX="em"` when true (else "error").
    pub em: bool,
    pub iteration: EmOptions,
    /// Keep what TSR needs without "em" (which always keeps it). PLSDA has
    /// no such option in PATworks.
    pub store_covariance: bool,
}

/// The X side of a fitted latent-variable model.
pub trait LatentModel {
    /// The model's name in PATworks, for messages.
    const NAME: &'static str;
    fn x_mean(&self) -> &[f64];
    fn x_std(&self) -> &[f64];
    /// n x A calibration scores.
    fn x_scores(&self) -> &Mat;
    /// p x A.
    fn x_loadings(&self) -> &Mat;
    /// p x A, `T = Xs R`.
    fn x_rotations(&self) -> &Mat;
    fn max_stable_components(&self) -> usize;
    /// The scores of complete rows.
    fn complete_scores(&self, x: &Mat) -> Result<Mat>;
}

macro_rules! latent_model {
    ($type:ty, $name:literal, $($path:ident)?) => {
        impl LatentModel for $type {
            const NAME: &'static str = $name;
            fn x_mean(&self) -> &[f64] { &self$(.$path)?.x_mean }
            fn x_std(&self) -> &[f64] { &self$(.$path)?.x_std }
            fn x_scores(&self) -> &Mat { &self$(.$path)?.x_scores }
            fn x_loadings(&self) -> &Mat { &self$(.$path)?.x_loadings }
            fn x_rotations(&self) -> &Mat { &self$(.$path)?.x_rotations }
            fn max_stable_components(&self) -> usize { self$(.$path)?.max_stable_components }
            fn complete_scores(&self, x: &Mat) -> Result<Mat> { self.transform(x) }
        }
    };
}

latent_model!(Pls, "patworks.regression.PLS",);
latent_model!(Pls2, "patworks.regression.PLS",);
latent_model!(Plsda, "patworks.classification.PLSDA", pls);

/// A result over rows, some of which may have gaps.
#[derive(Clone, Debug, PartialEq)]
pub struct Estimate<T> {
    pub value: T,
    /// Rows (0-based, ascending) whose observed variables do not determine
    /// all scores: the minimum-norm estimate was used (PATworks warns
    /// `patworks:missing:IllConditioned`).
    pub ill_conditioned: Vec<usize>,
}

/// `diagnostics` of rows: PATworks' `Scores`, `Reconstruction` and
/// `QResiduals`, with the residuals of the spectra.
#[derive(Clone, Debug)]
pub struct GappedDiagnostics {
    pub scores: Mat,
    /// In the units of X, the gaps included.
    pub reconstruction: Mat,
    /// NaN at the gaps.
    pub residuals: Mat,
    /// Sums over the observed variables, in the units of X.
    pub q_residuals: Vec<f64>,
    pub ill_conditioned: Vec<usize>,
}

/// A fitted model with its handling of missing values.
#[derive(Clone, Debug)]
pub struct Gapped<M> {
    pub model: M,
    pub options: MissingOptions,
    /// The report of `MissingX="em"` ("complete-data" when there was nothing
    /// to impute); `None` without that option.
    pub imputation: Option<Imputation>,
    /// The calibration spectra with their gaps imputed, for a model that
    /// keeps the covariance.
    pub completed: Option<Mat>,
    /// `patworks:missing:NotConverged`, when it applies.
    pub warnings: Vec<String>,
    /// p x n, on the first row with gaps.
    factor: OnceLock<Mat>,
}

/// The checks of a PLS fit that do not read the spectra, in PATworks' order,
/// with the identifiers and messages of [`Pls2::fit`]: the plain fit makes
/// them on complete spectra.
fn check_fit(n: usize, p: usize, y: &Mat, components: usize) -> Result<()> {
    if n < 2 {
        return Err(Error::new(
            "patworks:regression:TooFewSamples",
            "PLS regression requires at least two calibration samples.",
        ));
    }
    if y.rows == 0 || y.cols == 0 {
        return Err(Error::new(
            "patworks:regression:MissingResponses",
            "PLS regression fitting requires responses.",
        ));
    }
    if y.rows != n {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            format!(
                "Responses must have one row per input sample: {n} samples, {} response rows.",
                y.rows
            ),
        ));
    }
    if !y.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Responses must be finite (no NaN or Inf).",
        ));
    }
    if components < 1 || components > n.min(p) {
        return Err(Error::new(
            "patworks:regression:TooManyComponents",
            format!(
                "NumComponents must be between 1 and min(samples, features) = {}.",
                n.min(p)
            ),
        ));
    }
    em::check_components(components, n, p)
}

/// The model's reconstruction of the calibration entries `gaps`.
fn rebuild<M: LatentModel>(model: &M, gaps: &[(usize, usize)]) -> Vec<f64> {
    gaps.iter()
        .map(|&(i, j)| {
            dot(model.x_scores().row(i), model.x_loadings().row(j)) * model.x_std()[j]
                + model.x_mean()[j]
        })
        .collect()
}

impl<M: LatentModel> Gapped<M> {
    /// A model fitted without these options, for the methods that take rows
    /// with gaps: "pmp" needs nothing more, "tsr" raises
    /// `patworks:missing:CovarianceNotStored`.
    pub fn of(model: M) -> Self {
        Gapped {
            model,
            options: MissingOptions::default(),
            imputation: None,
            completed: None,
            warnings: Vec::new(),
            factor: OnceLock::new(),
        }
    }

    /// Fit with `fit`, after imputing the gaps of `x` with the models of
    /// `inner` when the options ask for it. `check` makes the checks that
    /// come before the imputation.
    fn fit_with<L: LatentModel>(
        x: &Mat,
        options: &MissingOptions,
        check: impl FnOnce() -> Result<()>,
        inner: impl Fn(&Mat) -> Result<L>,
        fit: impl FnOnce(&Mat) -> Result<M>,
    ) -> Result<Self> {
        options.iteration.validate()?;
        let (completed, imputation) = if options.em {
            if x.data.iter().any(|v| v.is_nan()) {
                em::refuse_infinite(x)?;
                check()?;
            }
            let (filled, report) = em::impute(x, &options.iteration, |filled, gaps| {
                inner(filled).map(|model| rebuild(&model, gaps))
            })?;
            (Some(filled), Some(report))
        } else {
            (options.store_covariance.then(|| x.clone()), None)
        };
        let model = fit(completed.as_ref().unwrap_or(x))?;
        let mut fitted = Gapped {
            model,
            options: *options,
            imputation,
            completed,
            warnings: Vec::new(),
            factor: OnceLock::new(),
        };
        fitted.warnings = fitted.not_converged("", "").into_iter().collect();
        Ok(fitted)
    }

    /// The text of `patworks:missing:NotConverged` when the imputation
    /// stopped at its limit, else `None`: `step` is the model's place in a
    /// pipeline ("Pipeline step 2") and `place` the fit ("cross-validation
    /// fold 2 of 4"), each empty when there is none to name.
    pub fn not_converged(&self, step: &str, place: &str) -> Option<String> {
        let report = self.imputation.as_ref().filter(|r| !r.converged())?;
        Some(em::not_converged_message(
            M::NAME,
            self.model.x_loadings().cols,
            step,
            place,
            true,
            &self.options.iteration,
            report,
        ))
    }

    /// The centred and scaled rows of `x`; gaps stay NaN.
    fn scaled(&self, x: &Mat) -> Mat {
        let mut out = x.clone();
        for i in 0..x.rows {
            for ((v, m), s) in out
                .row_mut(i)
                .iter_mut()
                .zip(self.model.x_mean())
                .zip(self.model.x_std())
            {
                *v = (*v - m) / s;
            }
        }
        out
    }

    /// PATworks' `CovarianceFactor`: p x r from the SVD of the centred and
    /// scaled calibration spectra; `None` when the model does not keep them.
    /// Computed at each call: predictions use a cheaper factor.
    pub fn covariance_factor(&self) -> Option<Mat> {
        self.completed.as_ref().map(|z| covariance_factor(&self.scaled(z)))
    }

    /// `MissingX` of a prediction method: as given, else "tsr" for rows with
    /// gaps of a model fitted with "em", else "error".
    pub fn missing_method(&self, given: Option<MissingMethod>, x: &Mat) -> MissingMethod {
        given.unwrap_or(if self.options.em && x.data.iter().any(|v| v.is_nan()) {
            MissingMethod::Tsr
        } else {
            MissingMethod::Error
        })
    }

    /// Check the rows and split them: the method, the rows with gaps, and
    /// all rows with zero at the gaps (for the plain model's code).
    fn split(
        &self,
        x: &Mat,
        given: Option<MissingMethod>,
    ) -> Result<(MissingMethod, Vec<usize>, Mat)> {
        let p = self.model.x_mean().len();
        if x.cols != p {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!("Expected {p} variables, received {}.", x.cols),
            ));
        }
        let method = self.missing_method(given, x);
        if method == MissingMethod::Error {
            em::refuse_gaps(x)?;
            return Ok((method, Vec::new(), x.clone()));
        }
        em::refuse_infinite(x)?;
        let incomplete = (0..x.rows)
            .filter(|&i| x.row(i).iter().any(|v| v.is_nan()))
            .collect();
        let mut filled = x.clone();
        for v in filled.data.iter_mut().filter(|v| v.is_nan()) {
            *v = 0.0;
        }
        Ok((method, incomplete, filled))
    }

    /// The scores of the rows `incomplete` of `x`, one row each, with the
    /// `count`-component submodel (`missingLatent` in PLS.m), and which of
    /// them are ill conditioned.
    fn latent(
        &self,
        x: &Mat,
        incomplete: &[usize],
        method: MissingMethod,
        count: usize,
    ) -> Result<(Mat, Vec<usize>)> {
        let mut scores = Mat::zeros(incomplete.len(), count);
        let stable = count.min(self.model.max_stable_components());
        if incomplete.is_empty() || stable < 1 {
            return Ok((scores, Vec::new()));
        }
        let factor = match (&self.completed, method) {
            (Some(z), MissingMethod::Tsr) => Some(
                self.factor
                    .get_or_init(|| direct_covariance_factor(&self.scaled(z))),
            ),
            _ => None,
        };
        let (estimate, ill) = missing_scores_rows(
            &self.scaled(&x.select_rows(incomplete)),
            method,
            &self.model.x_loadings().select_columns(0, stable),
            &self.model.x_rotations().select_columns(0, stable),
            factor,
        )
        .map_err(|e| e.remap_rows(incomplete))?;
        for i in 0..incomplete.len() {
            scores.row_mut(i)[..stable].copy_from_slice(estimate.row(i));
        }
        Ok((scores, ill.iter().map(|&k| incomplete[k]).collect()))
    }

    /// m x A scores (`transform`).
    pub fn transform(&self, x: &Mat, missing: Option<MissingMethod>) -> Result<Estimate<Mat>> {
        let (method, incomplete, filled) = self.split(x, missing)?;
        let mut value = self.model.complete_scores(&filled)?;
        let (scores, ill_conditioned) = self.latent(x, &incomplete, method, value.cols)?;
        for (k, &i) in incomplete.iter().enumerate() {
            value.row_mut(i).copy_from_slice(scores.row(k));
        }
        Ok(Estimate {
            value,
            ill_conditioned,
        })
    }

    /// Scores, reconstruction, residuals and Q of the rows.
    pub fn diagnostics(&self, x: &Mat, missing: Option<MissingMethod>) -> Result<GappedDiagnostics> {
        let Estimate {
            value: scores,
            ill_conditioned,
        } = self.transform(x, missing)?;
        let m = &self.model;
        let reconstruction = reconstruct(&scores, m.x_loadings(), m.x_std(), m.x_mean());
        let mut residuals = x.clone();
        for (r, v) in residuals.data.iter_mut().zip(&reconstruction.data) {
            *r -= v;
        }
        let q_residuals = (0..x.rows)
            .map(|i| {
                let observed = residuals.row(i).iter().filter(|v| !v.is_nan());
                observed.map(|v| v * v).sum()
            })
            .collect();
        Ok(GappedDiagnostics {
            scores,
            reconstruction,
            residuals,
            q_residuals,
            ill_conditioned,
        })
    }
}

/// `T Q(:, 1:k)' .* YStd + YMean` of one row of k scores and response `r`.
fn response(scores: &[f64], loadings: &[f64], std: f64, mean: f64) -> f64 {
    dot(scores, &loadings[..scores.len()]) * std + mean
}

/// Rows of every count's ill-conditioned rows, once each and ascending.
fn merge(mut rows: Vec<usize>) -> Vec<usize> {
    crate::sort::sort_usize(&mut rows);
    rows.dedup();
    rows
}

impl Gapped<Pls> {
    /// Fit `components` latent variables of one response with any of
    /// PATworks' algorithms; NaN in `x` only with `options.em`.
    pub fn fit(
        x: &Mat,
        y: &[f64],
        components: usize,
        scale: bool,
        algorithm: PlsAlgorithm,
        options: &MissingOptions,
    ) -> Result<Self> {
        let fit = |z: &Mat| fit_pls(z, y, components, scale, algorithm);
        let check = || {
            check_fit(x.rows, x.cols, &Mat::new(y.len(), 1, y.to_vec())?, components)
        };
        Self::fit_with(x, options, check, fit, fit)
    }

    /// Predicted responses with all components.
    pub fn predict(
        &self,
        x: &Mat,
        missing: Option<MissingMethod>,
    ) -> Result<Estimate<Vec<f64>>> {
        let count = self.model.num_components;
        let (method, incomplete, filled) = self.split(x, missing)?;
        let mut value = self.model.predict(&filled)?;
        let (scores, ill_conditioned) = self.latent(x, &incomplete, method, count)?;
        for (k, &i) in incomplete.iter().enumerate() {
            let m = &self.model;
            value[i] = response(scores.row(k), &m.y_loadings, m.y_std, m.y_mean);
        }
        Ok(Estimate {
            value,
            ill_conditioned,
        })
    }

    /// A x m predictions: row `a` uses the leading `a + 1` components, and
    /// for rows with gaps the scores of that submodel.
    pub fn predict_all_components(
        &self,
        x: &Mat,
        missing: Option<MissingMethod>,
    ) -> Result<Estimate<Mat>> {
        let (method, incomplete, filled) = self.split(x, missing)?;
        let mut value = self.model.predict_all_components(&filled)?;
        let mut ill = Vec::new();
        for a in 0..value.rows {
            let (scores, rows) = self.latent(x, &incomplete, method, a + 1)?;
            for (k, &i) in incomplete.iter().enumerate() {
                let m = &self.model;
                value.row_mut(a)[i] = response(scores.row(k), &m.y_loadings, m.y_std, m.y_mean);
            }
            ill.extend(rows);
        }
        Ok(Estimate {
            value,
            ill_conditioned: merge(ill),
        })
    }
}

impl Gapped<Pls2> {
    /// Fit the n x q responses `y`; NaN in `x` only with `missing.em`.
    pub fn fit(x: &Mat, y: &Mat, options: &Pls2Options, missing: &MissingOptions) -> Result<Self> {
        let fit = |z: &Mat| Pls2::fit(z, y, options);
        let check = || check_fit(x.rows, x.cols, y, options.num_components);
        Self::fit_with(x, missing, check, fit, fit)
    }

    fn respond(&self, scores: &Mat, incomplete: &[usize], out: &mut Mat) {
        let m = &self.model;
        for (k, &i) in incomplete.iter().enumerate() {
            for (r, v) in out.row_mut(i).iter_mut().enumerate() {
                *v = response(scores.row(k), m.y_loadings.row(r), m.y_std[r], m.y_mean[r]);
            }
        }
    }

    /// m x q predicted responses with all components.
    pub fn predict(&self, x: &Mat, missing: Option<MissingMethod>) -> Result<Estimate<Mat>> {
        let (method, incomplete, filled) = self.split(x, missing)?;
        let mut value = self.model.predict(&filled)?;
        let count = self.model.num_components;
        let (scores, ill_conditioned) = self.latent(x, &incomplete, method, count)?;
        self.respond(&scores, &incomplete, &mut value);
        Ok(Estimate {
            value,
            ill_conditioned,
        })
    }

    /// A predictions of m x q: entry `a` uses the leading `a + 1` components,
    /// and for rows with gaps the scores of that submodel.
    pub fn predict_all_components(
        &self,
        x: &Mat,
        missing: Option<MissingMethod>,
    ) -> Result<Estimate<Vec<Mat>>> {
        let (method, incomplete, filled) = self.split(x, missing)?;
        let mut value = self.model.predict_all_components(&filled)?;
        let mut ill = Vec::new();
        for (a, out) in value.iter_mut().enumerate() {
            let (scores, rows) = self.latent(x, &incomplete, method, a + 1)?;
            self.respond(&scores, &incomplete, out);
            ill.extend(rows);
        }
        Ok(Estimate {
            value,
            ill_conditioned: merge(ill),
        })
    }
}

impl Gapped<Plsda> {
    /// Fit the classes `labels`; NaN in `x` only with `missing.em`. The gaps
    /// are imputed by the PLS of the class indicators, and the centroids are
    /// those of the completed spectra.
    ///
    /// `predictClassPath` has no `MissingX` in PATworks: use
    /// `model.predict_class_path`, which refuses NaN.
    pub fn fit(
        x: &Mat,
        labels: &Labels,
        options: &Pls2Options,
        missing: &MissingOptions,
    ) -> Result<Self> {
        let (_, _, indicator) = plsda::class_indicator(labels, x.rows)?;
        Self::fit_with(
            x,
            missing,
            || check_fit(x.rows, x.cols, &indicator, options.num_components),
            |z| Pls2::fit(z, &indicator, options),
            |z| Plsda::fit(z, labels, options),
        )
    }

    fn with_distances<T>(
        &self,
        x: &Mat,
        missing: Option<MissingMethod>,
        read: impl FnOnce(&Mat) -> T,
    ) -> Result<Estimate<T>> {
        let scores = self.transform(x, missing)?;
        let count = self.model.num_components();
        Ok(Estimate {
            value: read(&plsda::score_distances(
                &scores.value,
                &self.model.centroids,
                count,
            )),
            ill_conditioned: scores.ill_conditioned,
        })
    }

    /// m x C Euclidean distances to the class centroids.
    pub fn distances(&self, x: &Mat, missing: Option<MissingMethod>) -> Result<Estimate<Mat>> {
        self.with_distances(x, missing, Mat::clone)
    }

    /// The nearest class of each row, as an index into `model.classes`.
    pub fn predict_indices(
        &self,
        x: &Mat,
        missing: Option<MissingMethod>,
    ) -> Result<Estimate<Vec<usize>>> {
        self.with_distances(x, missing, plsda::nearest)
    }

    /// m x C pseudo-probabilities (`predictProba`).
    pub fn predict_proba(&self, x: &Mat, missing: Option<MissingMethod>) -> Result<Estimate<Mat>> {
        self.with_distances(x, missing, plsda::distances_to_proba)
    }

    /// `decisionFunction`: m x C, or m x 1 with two classes.
    pub fn decision_function(
        &self,
        x: &Mat,
        missing: Option<MissingMethod>,
    ) -> Result<Estimate<Mat>> {
        self.with_distances(x, missing, plsda::distances_to_decision)
    }
}
