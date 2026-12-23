//! The iterative imputation of calibration spectra with gaps, shared by
//! every latent-variable model with PATworks' `MissingX="em"` (Walczak &
//! Massart 2001): [`crate::pca_model`], and PLS and PLS-DA in
//! [`crate::pls_missing`]. Ports `imputeCalibration` of `PLS.m` and of
//! `PCA.m`, and `+internal/emNotConvergedMessage.m`.
//!
//! Gaps start at their column's observed mean. The model is fitted to the
//! completed data (its centre and scale re-estimated each time) and the gaps
//! are replaced by its reconstruction `T P' .* std + mean`, until the relative
//! change `||new - old|| / max(||new||, realmin)` over the gaps is at most the
//! tolerance, or the iteration limit. The caller then fits once more to the
//! completed data, also after a stop at the limit: that fit is the model.
//!
//! The imputed values need not converge, and then can leave the range of the
//! data; [`Imputation`] keeps the size of both beside the last change.

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::missing::missing_start;
use crate::spectral_precision::format_g;

/// `MaxIterations` and `Tolerance`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EmOptions {
    pub max_iterations: usize,
    pub tolerance: f64,
}

impl Default for EmOptions {
    fn default() -> Self {
        Self {
            max_iterations: 500,
            tolerance: 1e-8,
        }
    }
}

impl EmOptions {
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
        Ok(())
    }
}

/// What the imputation did: PATworks' properties of a fitted model.
#[derive(Clone, Debug, PartialEq)]
pub struct Imputation {
    pub num_iterations: usize,
    /// "complete-data", "relative-change" or "maximum-iterations".
    pub termination_reason: &'static str,
    /// (row, column) of the gaps, 0-based, in the column-major order of
    /// MATLAB's `find` (`MissingIndices`).
    pub missing_entries: Vec<(usize, usize)>,
    /// Their final values, in that order.
    pub imputed_values: Vec<f64>,
    /// Share of the calibration entries that are gaps.
    pub missing_fraction: f64,
    /// Relative update of the imputed values in the last iteration (0
    /// without gaps).
    pub last_relative_change: f64,
    /// Largest |observed value| of the variables with gaps (0 without gaps).
    pub max_abs_observed: f64,
}

impl Imputation {
    /// The report on data without gaps.
    pub fn complete() -> Self {
        Self {
            num_iterations: 0,
            termination_reason: "complete-data",
            missing_entries: Vec::new(),
            imputed_values: Vec::new(),
            missing_fraction: 0.0,
            last_relative_change: 0.0,
            max_abs_observed: 0.0,
        }
    }

    /// `Converged`: false when it stopped at `MaxIterations`.
    pub fn converged(&self) -> bool {
        self.termination_reason != "maximum-iterations"
    }

    pub fn num_missing(&self) -> usize {
        self.imputed_values.len()
    }

    /// `MaxAbsImputed` (0 without gaps).
    pub fn max_abs_imputed(&self) -> f64 {
        self.imputed_values.iter().fold(0.0, |m, v| m.max(v.abs()))
    }
}

/// Impute the NaN entries of `x`. `rebuild(Z, gaps)` fits the model to the
/// completed matrix `Z` and returns its reconstruction of the entries `gaps`,
/// (row, column) in the order given. Returns the completed matrix and the
/// report; `x` without a NaN comes back unchanged and `rebuild` is not called.
///
/// The component limit belongs to the caller: PLS checks it before this call,
/// PCA in its first fit, where a variance fraction becomes a count.
pub fn impute<F>(x: &Mat, options: &EmOptions, mut rebuild: F) -> Result<(Mat, Imputation)>
where
    F: FnMut(&Mat, &[(usize, usize)]) -> Result<Vec<f64>>,
{
    let (n, p) = (x.rows, x.cols);
    if !x.data.iter().any(|v| v.is_nan()) {
        return Ok((x.clone(), Imputation::complete()));
    }
    refuse_infinite(x)?;
    let (mut filled, gaps) = missing_start(x)?;
    // The column-major order of MATLAB's find(gaps).
    let entries: Vec<(usize, usize)> = (0..p)
        .flat_map(|j| (0..n).map(move |i| (i, j)))
        .filter(|&(i, j)| gaps[i * p + j])
        .collect();
    let mut gapped = vec![false; p];
    entries.iter().for_each(|&(_, j)| gapped[j] = true);
    let max_abs_observed = (0..n * p)
        .filter(|&k| gapped[k % p] && !gaps[k])
        .fold(0.0, |m: f64, k| m.max(x.data[k].abs()));
    let mut previous: Vec<f64> = entries.iter().map(|&(i, j)| filled.get(i, j)).collect();
    let mut change = 0.0;
    let mut reason = "maximum-iterations";
    let mut iterations = 0;
    for iteration in 1..=options.max_iterations {
        let current = rebuild(&filled, &entries)?;
        let difference = current
            .iter()
            .zip(&previous)
            .map(|(a, b)| (a - b) * (a - b))
            .sum::<f64>()
            .sqrt();
        let size = dot(&current, &current).sqrt();
        change = difference / size.max(f64::MIN_POSITIVE);
        for (&(i, j), v) in entries.iter().zip(&current) {
            filled.data[i * p + j] = *v;
        }
        previous = current;
        iterations = iteration;
        if change <= options.tolerance {
            reason = "relative-change";
            break;
        }
    }
    let report = Imputation {
        num_iterations: iterations,
        termination_reason: reason,
        missing_fraction: entries.len() as f64 / (n * p) as f64,
        missing_entries: entries,
        imputed_values: previous,
        last_relative_change: change,
        max_abs_observed,
    };
    Ok((filled, report))
}

/// Inf is never a gap.
pub(crate) fn refuse_infinite(x: &Mat) -> Result<()> {
    match x.data.iter().position(|v| v.is_infinite()) {
        Some(k) => Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra must not contain Inf.",
        )
        .at_row(k / x.cols)),
        None => Ok(()),
    }
}

/// Rows for a method that takes no gaps ("error"). Only a row with a gap gets
/// the advice to name another method: every method refuses Inf.
pub(crate) fn refuse_gaps(x: &Mat) -> Result<()> {
    let Some(k) = x.data.iter().position(|v| !v.is_finite()) else {
        return Ok(());
    };
    if x.data[k].is_infinite() {
        return refuse_infinite(x);
    }
    Err(Error::new(
        "MATLAB:validators:mustBeFinite",
        "Spectra must be finite (no NaN or Inf); give missingX \"tsr\" or \"pmp\" for rows with gaps.",
    )
    .at_row(k / x.cols))
}

/// `patworks:missing:TooManyComponents`: with `components` the model
/// reproduces the mean-filled data of n x p and cannot impute.
pub(crate) fn check_components(components: usize, n: usize, p: usize) -> Result<()> {
    let limit = (n - 1).min(p);
    if components < limit {
        return Ok(());
    }
    Err(Error::new(
        "patworks:missing:TooManyComponents",
        format!(
            "MissingX=\"em\" needs fewer than min(samples-1, variables) = {limit} components; with {components} the model reproduces the mean-filled data and cannot impute."
        ),
    ))
}

/// `emNotConvergedMessage.m`: the text of `patworks:missing:NotConverged` for
/// `model` (its MATLAB name) with `components` components. `step` names its
/// place in a pipeline ("Pipeline step 2", or empty) and `place` the fit
/// ("cross-validation fold 2 of 4", or empty). `searchable` adds the sentence
/// on `gridSearch` and `randomSearch`, for a model that a search can reach.
pub fn not_converged_message(
    model: &str,
    components: usize,
    step: &str,
    place: &str,
    searchable: bool,
    options: &EmOptions,
    report: &Imputation,
) -> String {
    let step = if step.is_empty() { String::new() } else { format!(", {step}") };
    let place = if place.is_empty() { String::new() } else { format!(" in {place}") };
    let search = if searchable {
        " gridSearch and randomSearch reject such candidates unless AllowNonconvergedEM=true (patworks:modelSelection:EMNotConverged)."
    } else {
        ""
    };
    format!(
        "The MissingX=\"em\" imputation of {model} ({components} components{step}){place} did not converge: \
         it stopped at MaxIterations={} with a last relative update of {} (Tolerance {}). \
         Largest imputed |value| {}; largest observed |value| of the variables with gaps {}. \
         The {} imputed values and the model fitted to them may be unreliable, and more iterations or a looser \
         Tolerance can make a diverging imputation worse. Check ImputedValues, try fewer components, or fill the \
         gaps in a separate Pipeline step before the model (FittedImputer).{search} (patworks:missing:NotConverged)",
        options.max_iterations,
        format_g(report.last_relative_change, 3),
        format_g(options.tolerance, 3),
        format_g(report.max_abs_imputed(), 4),
        format_g(report.max_abs_observed, 4),
        report.num_missing(),
    )
}
