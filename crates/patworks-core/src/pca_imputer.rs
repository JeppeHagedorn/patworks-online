//! `patworks.preprocessing.PCAImputer`: the gaps of spectra filled from a
//! principal component model of the calibration rows.
//!
//! The fit is a PCA with `MissingX="em"` (Walczak & Massart 2001; see
//! [`crate::em`]): gaps start at their column means and are replaced by the
//! reconstruction of a PCA of the completed rows until they settle or
//! `MaxIterations`; the model is the PCA of the rows as filled last.
//! `fitTransform` gives the calibration rows with the values of that
//! iteration.
//!
//! A new row is not iterated: its scores come from the variables it has, by
//! trimmed score regression ([`crate::missing`], Arteaga & Ferrer 2002) on the
//! fitted model, and its gaps from their reconstruction. So the calibration
//! rows given again get other values than in the fit. Observed values, and
//! rows without a gap, pass bit for bit.
//!
//! MATLAB takes the complete singular value decomposition in every iteration
//! (`Solver="full"`), and once more for the covariance factor that new rows
//! need. Here it is the leading part alone where that is quicker and certified
//! ([`crate::pca::Solver::Auto`]), and the factor is the centred rows
//! themselves, as for PLS ([`crate::missing::direct_covariance_factor`]). On
//! 786 rows of 2,729 variables the filled values then differ by 2e-13; below
//! 64 rows or variables the iteration is the same calculation.
//!
//! The errors that name `NumComponents` say its limit in this step's words;
//! all keep PATworks' identifiers.

use crate::em::{self, not_converged_message, EmOptions, Imputation};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::missing::{direct_covariance_factor, missing_scores_rows, MissingMethod};
use crate::pca::{Pca, Solver};

/// The MATLAB class, as a report of convergence names it.
pub const NAME: &str = "patworks.preprocessing.PCAImputer";

/// The options, with PATworks' defaults.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PcaImputerOptions {
    pub num_components: usize,
    pub max_iterations: usize,
    pub tolerance: f64,
}

impl Default for PcaImputerOptions {
    fn default() -> Self {
        let em = EmOptions::default();
        Self {
            num_components: 2,
            max_iterations: em.max_iterations,
            tolerance: em.tolerance,
        }
    }
}

impl PcaImputerOptions {
    fn em(&self) -> Result<EmOptions> {
        let options = EmOptions {
            max_iterations: self.max_iterations,
            tolerance: self.tolerance,
        };
        options.validate()?;
        Ok(options)
    }
}

/// A fitted imputer.
#[derive(Clone, Debug)]
pub struct PcaImputer {
    pub options: PcaImputerOptions,
    /// `PCAModel`: the PCA of the rows as filled last.
    pub model: Pca,
    /// How the iteration fared, with the gaps and what they were filled with.
    pub report: Imputation,
    /// p x a, the loadings by columns.
    loadings: Mat,
    /// p x n, `F F'` is the covariance of the filled rows.
    factor: Mat,
}

impl PcaImputer {
    /// Fit on the calibration rows `x` (NaN is a gap). Also gives the rows
    /// with their gaps filled (`fitTransform`).
    pub fn fit(x: &Mat, options: &PcaImputerOptions) -> Result<(Self, Mat)> {
        refuse_infinite(x)?;
        let (n, p, k) = (x.rows, x.cols, options.num_components);
        let own_words = |e| in_own_words(e, k, x);
        let pca = |rows: &Mat| Pca::fit_with(rows, Some(k), Solver::Auto);
        let (filled, report) = em::impute(x, &options.em()?, |filled, gaps| {
            let work = pca(filled)?;
            em::check_components(k, n, p)?;
            let rebuilt = |&(i, j): &(usize, usize)| {
                (0..k).fold(work.mean[j], |sum, a| sum + work.x_scores.get(i, a) * work.components.get(a, j))
            };
            Ok(gaps.iter().map(rebuilt).collect())
        })
        .map_err(own_words)?;
        let model = pca(&filled).map_err(own_words)?;
        let rows: Vec<Vec<f64>> = (0..k).map(|a| model.components.row(a).to_vec()).collect();
        let mut centred = filled.clone();
        for i in 0..n {
            for (v, m) in centred.row_mut(i).iter_mut().zip(&model.mean) {
                *v -= m;
            }
        }
        Ok((
            Self {
                options: *options,
                model,
                report,
                loadings: Mat::from_columns(p, &rows),
                factor: direct_covariance_factor(&centred),
            },
            filled,
        ))
    }

    /// `Converged`: false when the imputation stopped at `MaxIterations`.
    pub fn converged(&self) -> bool {
        self.report.converged()
    }

    /// The gaps of the rows of `x` filled, and the rows (0-based, ascending)
    /// whose observed variables do not determine all scores: PATworks warns
    /// `patworks:missing:IllConditioned` of them and fills with the
    /// minimum-norm estimate.
    pub fn transform(&self, x: &Mat) -> Result<(Mat, Vec<usize>)> {
        let mean = &self.model.mean;
        if x.cols != mean.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "The imputer was fitted on {} variables; these rows have {}.",
                    mean.len(),
                    x.cols
                ),
            ));
        }
        refuse_infinite(x)?;
        let mut filled = x.clone();
        let gapped: Vec<usize> = (0..x.rows)
            .filter(|&i| x.row(i).iter().any(|v| v.is_nan()))
            .collect();
        if gapped.is_empty() {
            return Ok((filled, Vec::new()));
        }
        let mut centred = x.select_rows(&gapped);
        for r in 0..centred.rows {
            for (v, m) in centred.row_mut(r).iter_mut().zip(mean) {
                *v -= m;
            }
        }
        let (scores, ill) = missing_scores_rows(
            &centred,
            MissingMethod::Tsr,
            &self.loadings,
            &self.loadings,
            Some(&self.factor),
        )
        .map_err(|e| e.remap_rows(&gapped))?;
        let rebuilt = self.model.inverse_transform(&scores)?;
        for (r, &i) in gapped.iter().enumerate() {
            for (v, estimate) in filled.row_mut(i).iter_mut().zip(rebuilt.row(r)) {
                if v.is_nan() {
                    *v = *estimate;
                }
            }
        }
        Ok((filled, ill.into_iter().map(|r| gapped[r]).collect()))
    }

    /// PATworks' warning `patworks:missing:NotConverged`, or `None` when the
    /// imputation settled. `step` and `place` as in [`not_converged_message`].
    pub fn not_converged(&self, step: &str, place: &str) -> Option<String> {
        if self.converged() {
            return None;
        }
        let options = self.options.em().ok()?;
        let k = self.options.num_components;
        Some(not_converged_message(NAME, k, step, place, true, &options, &self.report))
    }
}

/// `missingMatrix`: NaN is a gap, Inf is refused.
fn refuse_infinite(x: &Mat) -> Result<()> {
    match x.data.iter().position(|v| v.is_infinite()) {
        Some(k) => Err(Error::new(
            "patworks:preprocessing:InvalidMissingData",
            "Spectra to fill must not contain Inf; NaN stands for a gap.",
        )
        .at_row(k / x.cols)),
        None => Ok(()),
    }
}

/// The two limits of `NumComponents` with the numbers of this fit.
fn in_own_words(error: Error, k: usize, x: &Mat) -> Error {
    let (n, p) = (x.rows, x.cols);
    let said = match error.id {
        "patworks:missing:TooManyComponents" => format!(
            "To fill gaps PCAImputer needs fewer components than min(samples - 1, variables) = {}, here from {n} calibration rows of {p} variables; got {k}. With as many the PCA gives back the column means it starts from.",
            (n - 1).min(p)
        ),
        "patworks:decomposition:TooManyComponents" => format!(
            "PCAImputer can have at most min(samples, variables) = {} components, here from {n} calibration rows of {p} variables; got {k}.",
            n.min(p)
        ),
        "patworks:decomposition:TooFewSamples" => "PCAImputer needs at least two calibration rows.".to_string(),
        _ => return error,
    };
    Error::new(error.id, said)
}
