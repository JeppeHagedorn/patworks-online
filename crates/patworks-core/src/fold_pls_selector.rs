//! Variable selection by a PLS model fitted on the data it selects from.
//! Port of `+patworks/+featureSelection/FoldPLSSelector.m` and
//! `+internal/scoreSupportMask.m`, for one response or several, or for class labels.
//!
//! Unlike [`crate::feature_selection`]'s `VipSelector` and `SrSelector`,
//! which score a model fitted beforehand, [`FoldPlsSelector::fit`] fits a
//! fresh supporting PLS1 model (default 2 latent variables, no scaling, as
//! `patworks.regression.PLS()`) on the rows it is given and scores every
//! variable with it: VIP, selectivity ratio (with centring, `SRSelector`'s
//! default) or the coefficient times the variable's standard deviation over
//! the response's (`|b_j| sd(x_j) / sd(y)`, sample standard deviations, a
//! zero response SD read as 1). The variables strictly above `threshold`,
//! or the `top_k` best, are kept. In a pipeline that is cross-validated it is
//! refitted on every training fold (see [`crate::supervised_pipeline`]), so
//! the selection never sees the held-out rows.
//!
//! Several responses ([`FoldPlsSelector::fit_several`]) are fitted together
//! (PLS2) and give one score per variable: the VIP and the selectivity ratio
//! pooled over them ([`pooled_vip`], [`pooled_selectivity_ratios`]), or the
//! norm over the responses of the scaled coefficients.
//!
//! With a PLS-DA as supporting model ([`FoldPlsSelector::for_classes`]) the
//! responses are the rows' class codes, and the scores are those of all
//! classes together: the same numbers as `VIPSelector` and `SRSelector` of
//! that model. PATworks refuses "coefficient" there.
//!
//! Not ported: RobustPLS and HuberPLS supporting models, and `ModelFactory`
//! (a function handle); the supporting model is given by its component count,
//! `Scale` and, of a PLS-DA, `Algorithm`, as `SupportModel`.

use crate::class_metrics::Labels;
use crate::error::{Error, Result};
use crate::feature_selection::{
    pooled_selectivity_ratios, pooled_vip, selectivity_ratios, vip_scores,
};
use crate::matrix::Mat;
use crate::pls::Pls;
use crate::pls2::{Algorithm, Pls2, Pls2Options};
use crate::plsda::Plsda;

/// `Method` of FoldPLSSelector.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FoldPlsMethod {
    Vip,
    Sr,
    Coefficient,
}

impl FoldPlsMethod {
    pub fn parse(text: &str) -> Result<Self> {
        match text {
            "vip" => Ok(FoldPlsMethod::Vip),
            "sr" => Ok(FoldPlsMethod::Sr),
            "coefficient" => Ok(FoldPlsMethod::Coefficient),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Method must be \"vip\", \"sr\" or \"coefficient\"; got \"{text}\"."),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            FoldPlsMethod::Vip => "vip",
            FoldPlsMethod::Sr => "sr",
            FoldPlsMethod::Coefficient => "coefficient",
        }
    }
}

/// Why a supporting PLS-DA says nothing of rows of a single class.
const ONE_CLASS: &str = "These rows are all of one class, and the PLS-DA behind FoldPLSSelector finds the variables that separate at least two: give rows of two classes or more, or use SPASelector, which needs no classes.";

/// The kind of the supporting model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Support {
    /// PLS on the response.
    Pls,
    /// PLS-DA: the responses are class codes, a whole number per row.
    Plsda(Algorithm),
}

/// An unfitted FoldPLSSelector.
#[derive(Clone, Debug, PartialEq)]
pub struct FoldPlsSelector {
    pub method: FoldPlsMethod,
    /// Keep scores strictly above it (1 unless given).
    pub threshold: f64,
    /// Keep the `k` best instead.
    pub top_k: Option<usize>,
    /// Latent variables of the supporting model (2).
    pub components: usize,
    /// `Scale` of the supporting model (false).
    pub scale: bool,
    pub support: Support,
}

impl FoldPlsSelector {
    /// The constructor's checks: `threshold` (None for "not given") and
    /// `top_k` exclusive; "sr" and "coefficient" need one of them.
    pub fn new(
        method: FoldPlsMethod,
        threshold: Option<f64>,
        top_k: Option<usize>,
        components: usize,
        scale: bool,
    ) -> Result<Self> {
        if let Some(t) = threshold {
            if t.is_nan() {
                return Err(Error::new(
                    "patworks:featureSelection:InvalidThreshold",
                    "Threshold must be nonnegative.",
                ));
            }
            if t < 0.0 {
                return Err(Error::new(
                    "MATLAB:validators:mustBeNonnegative",
                    "Threshold must be nonnegative.",
                ));
            }
        }
        if top_k == Some(0) {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "TopK must be a positive whole number.",
            ));
        }
        if top_k.is_some() && threshold.is_some() {
            return Err(Error::new(
                "patworks:featureSelection:InvalidTopK",
                "Choose one TopK value or one threshold.",
            ));
        }
        if method != FoldPlsMethod::Vip && threshold.is_none() && top_k.is_none() {
            return Err(Error::new(
                "patworks:featureSelection:ThresholdRequired",
                format!(
                    "Method=\"{}\" has no standard cut-off: give Threshold (e.g. an F-test limit for selectivity ratios) or TopK.",
                    method.name()
                ),
            ));
        }
        if components < 1 {
            return Err(Error::new(
                "patworks:featureSelection:InvalidSupportingModel",
                "SupportModel must be an unfitted PLS model (for example patworks.regression.PLS(NumComponents=3)).",
            ));
        }
        Ok(FoldPlsSelector {
            method,
            threshold: threshold.unwrap_or(1.0),
            top_k,
            components,
            scale,
            support: Support::Pls,
        })
    }

    /// The same selector with a PLS-DA as supporting model.
    pub fn for_classes(self, algorithm: Algorithm) -> Result<Self> {
        if self.method == FoldPlsMethod::Coefficient {
            return Err(Error::new(
                "patworks:featureSelection:InvalidSupportingModel",
                "Use a regression model for coefficient selection.",
            ));
        }
        Ok(FoldPlsSelector {
            support: Support::Plsda(algorithm),
            ..self
        })
    }

    /// Fit the supporting model on `x`, `y` (class codes for a PLS-DA) and
    /// select.
    pub fn fit(&self, x: &Mat, y: &[f64]) -> Result<FittedFoldPls> {
        if y.is_empty() {
            return Err(Error::new(
                "patworks:featureSelection:MissingResponse",
                "Supply training responses or class labels to fit.",
            ));
        }
        let Support::Plsda(algorithm) = self.support else {
            let scores = self.scores(x, y)?;
            let mask = score_support_mask(&scores, self.threshold, self.top_k)?;
            return Ok(FittedFoldPls { scores, mask });
        };
        let fitted = self.class_scores(x, y, algorithm).and_then(|scores| {
            let mask = score_support_mask(&scores, self.threshold, self.top_k)?;
            Ok(FittedFoldPls { scores, mask })
        });
        let single = y.iter().all(|code| *code == y[0]);
        match fitted {
            Ok(f) if single && !f.mask.contains(&true) => Err(Error::new(
                "patworks:featureSelection:NoFeaturesSelected",
                format!("No score is defined. {ONE_CLASS}"),
            )),
            Err(e) if single => Err(Error::new(e.id, format!("{} {ONE_CLASS}", e.message))),
            Err(e) if e.id == "patworks:regression:TooManyComponents" => Err(Error::new(
                e.id,
                format!("The supporting model of the selector: {}", e.message),
            )),
            fitted => fitted,
        }
    }

    fn scores(&self, x: &Mat, y: &[f64]) -> Result<Vec<f64>> {
        let model = Pls::fit(x, y, self.components, self.scale)?;
        Ok(match self.method {
            FoldPlsMethod::Vip => vip_scores(&model),
            FoldPlsMethod::Sr => selectivity_ratios(&model, x, true)?,
            FoldPlsMethod::Coefficient => {
                let mut response_sd = sample_sd(y);
                if response_sd == 0.0 {
                    response_sd = 1.0;
                }
                (0..x.cols)
                    .map(|j| (model.coef[j] * sample_sd(&x.column(j)) / response_sd).abs())
                    .collect()
            }
        })
    }

    /// [`FoldPlsSelector::fit`] on the n x q responses `y`, fitted together:
    /// the score of every variable and whether it is kept.
    pub fn fit_several(&self, x: &Mat, y: &Mat) -> Result<(Vec<f64>, Vec<bool>)> {
        let options = Pls2Options {
            num_components: self.components,
            scale: self.scale,
            ..Pls2Options::default()
        };
        let model = Pls2::fit(x, y, &options)?;
        let scores = match self.method {
            FoldPlsMethod::Vip => pooled_vip(&model),
            FoldPlsMethod::Sr => {
                pooled_selectivity_ratios(&model.coef, x, true, Some(model.coefficient_rank()))?
            }
            FoldPlsMethod::Coefficient => {
                let response_sd: Vec<f64> = (0..y.cols)
                    .map(|k| sample_sd(&y.column(k)))
                    .map(|sd| if sd == 0.0 { 1.0 } else { sd })
                    .collect();
                (0..x.cols)
                    .map(|j| {
                        let sd = sample_sd(&x.column(j));
                        let effects: Vec<f64> = response_sd
                            .iter()
                            .enumerate()
                            .map(|(k, of)| model.coef.get(k, j) * sd / of)
                            .collect();
                        crate::matrix::norm(&effects)
                    })
                    .collect()
            }
        };
        let mask = score_support_mask(&scores, self.threshold, self.top_k)?;
        Ok((scores, mask))
    }

    fn class_scores(&self, x: &Mat, codes: &[f64], algorithm: Algorithm) -> Result<Vec<f64>> {
        let options = Pls2Options {
            num_components: self.components,
            scale: self.scale,
            algorithm,
        };
        let model = Plsda::fit(x, &Labels::Numeric(codes.to_vec()), &options)?;
        match self.method {
            FoldPlsMethod::Vip => Ok(pooled_vip(&model.pls)),
            // (`for_classes` lets no "coefficient" through.)
            _ => {
                let rank = Some(model.coefficient_rank());
                pooled_selectivity_ratios(&model.pls.coef, x, true, rank)
            }
        }
    }
}

/// A fitted FoldPLSSelector.
#[derive(Clone, Debug)]
pub struct FittedFoldPls {
    /// `FeatureScores`, one per variable.
    pub scores: Vec<f64>,
    /// `SupportMask`.
    pub mask: Vec<bool>,
}

/// Sample standard deviation (n - 1), MATLAB `std(v, 0)`; 0 for one value.
fn sample_sd(v: &[f64]) -> f64 {
    let n = v.len();
    if n < 2 {
        return 0.0;
    }
    let mean = v.iter().sum::<f64>() / n as f64;
    (v.iter().map(|x| (x - mean) * (x - mean)).sum::<f64>() / (n - 1) as f64).sqrt()
}

/// Port of `scoreSupportMask`: scores strictly above `threshold` (NaN never),
/// or with `top_k` the `k` highest. Scores within `1e-10` of the largest
/// finite magnitude of each other are ties and keep column order.
pub fn score_support_mask(
    scores: &[f64],
    threshold: f64,
    top_k: Option<usize>,
) -> Result<Vec<bool>> {
    let eligible: Vec<usize> = (0..scores.len()).filter(|&j| !scores[j].is_nan()).collect();
    let Some(k) = top_k else {
        return Ok(scores.iter().map(|s| *s > threshold).collect());
    };
    if eligible.len() < k {
        return Err(Error::new(
            "patworks:featureSelection:InvalidTopK",
            "TopK exceeds the number of eligible variables with defined scores.",
        ));
    }
    let largest = eligible
        .iter()
        .map(|&j| scores[j])
        .filter(|v| v.is_finite())
        .fold(0.0f64, |m, v| m.max(v.abs()));
    let tolerance = 1e-10 * largest;
    // sort(values, 'descend'): stable, equal values keep column order.
    let mut by_value: Vec<usize> = eligible.clone();
    let negated: Vec<f64> = scores.iter().map(|v| -v).collect();
    crate::sort::sort_by_f64_keys(&mut by_value, &negated);
    // A gap within the tolerance (or Inf - Inf) continues a run of ties;
    // ties keep column order.
    let mut order: Vec<usize> = Vec::with_capacity(by_value.len());
    let mut run_start = 0;
    for k2 in 1..=by_value.len() {
        let ends = k2 == by_value.len() || {
            let gap = scores[by_value[k2 - 1]] - scores[by_value[k2]];
            !gap.is_nan() && gap > tolerance
        };
        if ends {
            let mut run = by_value[run_start..k2].to_vec();
            crate::sort::sort_usize(&mut run);
            order.extend(run);
            run_start = k2;
        }
    }
    let mut mask = vec![false; scores.len()];
    for &j in order.iter().take(k) {
        mask[j] = true;
    }
    Ok(mask)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constructor_rules() {
        let id = |r: Result<FoldPlsSelector>| r.unwrap_err().id;
        assert_eq!(
            id(FoldPlsSelector::new(
                FoldPlsMethod::Sr,
                None,
                None,
                2,
                false
            )),
            "patworks:featureSelection:ThresholdRequired"
        );
        assert_eq!(
            id(FoldPlsSelector::new(
                FoldPlsMethod::Coefficient,
                None,
                None,
                2,
                false
            )),
            "patworks:featureSelection:ThresholdRequired"
        );
        assert_eq!(
            id(FoldPlsSelector::new(
                FoldPlsMethod::Vip,
                Some(1.0),
                Some(2),
                2,
                false
            )),
            "patworks:featureSelection:InvalidTopK"
        );
        assert_eq!(
            id(FoldPlsSelector::new(
                FoldPlsMethod::Vip,
                Some(f64::NAN),
                None,
                2,
                false
            )),
            "patworks:featureSelection:InvalidThreshold"
        );
        let vip = FoldPlsSelector::new(FoldPlsMethod::Vip, None, None, 2, false).unwrap();
        assert_eq!(vip.threshold, 1.0);
        let sr = FoldPlsSelector::new(FoldPlsMethod::Sr, None, Some(3), 2, false).unwrap();
        assert_eq!(sr.top_k, Some(3));
    }

    #[test]
    fn top_k_ties_keep_column_order() {
        let mask =
            score_support_mask(&[1.0, 3.0, 3.0 + 1e-13, 2.0, f64::NAN], 1.0, Some(2)).unwrap();
        assert_eq!(mask, vec![false, true, true, false, false]);
        let mask = score_support_mask(&[5.0, 5.0, 5.0], 1.0, Some(2)).unwrap();
        assert_eq!(mask, vec![true, true, false]);
        assert_eq!(
            score_support_mask(&[1.0, f64::NAN], 0.0, Some(2))
                .unwrap_err()
                .id,
            "patworks:featureSelection:InvalidTopK"
        );
        let mask = score_support_mask(&[1.0, f64::NAN, 2.0], 1.0, None).unwrap();
        assert_eq!(mask, vec![false, false, true]);
    }
}
