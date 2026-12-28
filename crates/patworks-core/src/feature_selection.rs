//! Variable selection from a fitted PLS model: Variable Importance in
//! Projection (VIP) and the selectivity ratio (SR). Ports of
//! `+patworks/+featureSelection/VIPSelector.m`, `SRSelector.m` and their base
//! `+internal/Selector.m`.
//!
//! As in PATworks, the selectors use an already fitted model and never refit
//! it: [`VipSelector::fit`] and [`SrSelector::fit`] take the [`Pls`] model and
//! the data it saw (after any preprocessing) and return a
//! [`FeatureSelection`]. Variables with a score *strictly* above the threshold
//! are kept; a NaN score is never kept.
//!
//! **VIP** (Wold, Johansson & Cocchi 1993), from the unit NIPALS weights
//! `w_a` (the IKPLS `x_weights` are those):
//!
//! `VIP_j = sqrt(p * sum_a SSY_a w_ja^2 / sum_a SSY_a)`,
//! `SSY_a = q_a^2 t_a't_a`,
//!
//! the response sum of squares the component explains, which does not depend
//! on the scale of the scores (nor on autoscaling of y). The mean of `VIP^2`
//! is 1. Components a stopping rule refused have zero scores and add nothing;
//! a model with no stable component has NaN VIP (0/0, as in MATLAB).
//!
//! **Selectivity ratio** (Rajalahti et al. 2009), by target projection on the
//! regression vector `b` (original units): with `X` centred on its own column
//! means (`center = true`, the default) or as given (`center = false`, the
//! upstream chemotools behaviour),
//!
//! `t = X b / ||b||`, `p = X' t / (t't)` (`X' * pinv(t)'`, NumPy's `pinv`
//! cutoff: a zero `t` gives zero loadings),
//! `explained_j = ||t p_j||^2`, `residual_j = max(||x_j||^2 - explained_j, eps(||x_j||^2))`,
//! `SR_j = explained_j / residual_j`.
//!
//! The floor `eps(total)` is relative (MATLAB `eps` of the column's sum of
//! squares), so the ratio does not depend on the units of X.
//!
//! A model whose regression vector is all zero or not finite (a constant
//! response: no stable component, `coef = 0`) has no target projection. In
//! PATworks `b / ||b||` is then NaN and `numpyPinv` fails in `svd`; here
//! [`selectivity_ratios`] returns the same error id,
//! `MATLAB:svd:matrixWithNaNInf`, instead of NaN scores.
//!
//! As PATworks' `Transformer.fit` and `transform` (`patworks.internal.matrix`),
//! the selectors and [`FeatureSelection::transform`] refuse X that is not
//! finite (`MATLAB:validators:mustBeFinite`) or is empty
//! (`MATLAB:validators:mustBeNonempty`) before checking its width.
//!
//! **Several responses** (PLS2, PLS-DA): [`pooled_vip`] sums `SSY_a` over the
//! responses, one VIP per variable; [`pooled_selectivity_ratios`] projects on
//! the q regression vectors together. With one response both are the above.
//!
//! Not ported: pipelines (pass the preprocessed data), feature names and
//! metadata, and the `NoFeaturesSelected` warning (an empty selection is
//! returned silently).

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, Mat};
use crate::pls::Pls;
use crate::pls2::Pls2;
use crate::svd::svd_econ;

/// VIP of every variable of a fitted PLS1 model (`VIPSelector.FeatureScores`).
pub fn vip_scores(model: &Pls) -> Vec<f64> {
    let component_ss = (0..model.num_components)
        .map(|a| {
            let t = model.x_scores.column(a);
            model.y_loadings[a] * model.y_loadings[a] * dot(&t, &t)
        })
        .collect::<Vec<f64>>();
    vip_of(&model.x_weights, &component_ss)
}

/// VIP of every variable of a model of several responses, pooled over them
/// (Wold, Johansson & Cocchi 1993): `SSY_a = sum_k q_ka^2 t_a't_a`, from
/// `YLoadings` as the model holds them (of the scaled responses with Scale).
pub fn pooled_vip(model: &Pls2) -> Vec<f64> {
    let component_ss = (0..model.num_components)
        .map(|a| {
            let (q, t) = (model.y_loadings.column(a), model.x_scores.column(a));
            dot(&q, &q) * dot(&t, &t)
        })
        .collect::<Vec<f64>>();
    vip_of(&model.x_weights, &component_ss)
}

/// VIP from the unit weights and the response sum of squares of each component.
fn vip_of(weights: &Mat, component_ss: &[f64]) -> Vec<f64> {
    let p = weights.rows;
    let total: f64 = component_ss.iter().sum();
    (0..p)
        .map(|j| {
            let numerator: f64 = component_ss
                .iter()
                .enumerate()
                .map(|(a, ss)| {
                    let w = weights.get(j, a);
                    ss * w * w
                })
                .sum::<f64>()
                * p as f64;
            (numerator / total).sqrt()
        })
        .collect()
}

/// Selectivity ratio of every variable (`SRSelector.FeatureScores`).
pub fn selectivity_ratios(model: &Pls, x: &Mat, center: bool) -> Result<Vec<f64>> {
    check_matrix(x)?;
    check_width(x, model.x_mean.len())?;
    selectivity_ratios_of(&model.coef, x, center)
}

/// [`selectivity_ratios`] from the regression vector alone (`coef`, one
/// value per column of `x`; the width is checked): what an `SRSelector`
/// pipeline step holds of its model.
pub fn selectivity_ratios_of(coef: &[f64], x: &Mat, center: bool) -> Result<Vec<f64>> {
    check_matrix(x)?;
    check_width(x, coef.len())?;
    let direction = unit_directions(coef)?;
    let data = projected_data(x, center)?;
    let (n, p) = (x.rows, x.cols);
    let scores: Vec<f64> = (0..n).map(|i| dot(data.row(i), &direction)).collect();
    let tt = dot(&scores, &scores);
    // numpyPinv of the n-by-1 scores: t'/(t't), or zeros when t is zero.
    // Divide rather than multiply by 1/(t't): t't can be subnormal (X near
    // 1e-155), where its reciprocal overflows.
    let mut cross = vec![0.0; p];
    let mut total = vec![0.0; p];
    for (i, &t) in scores.iter().enumerate() {
        for ((c, s), v) in cross.iter_mut().zip(total.iter_mut()).zip(data.row(i)) {
            *c += v * t;
            *s += v * v;
        }
    }
    Ok(cross
        .iter()
        .zip(&total)
        .map(|(c, s)| {
            let loading = if tt > 0.0 { c / tt } else { 0.0 };
            let explained = loading * loading * tt;
            explained / (s - explained).max(spacing(*s))
        })
        .collect())
}

/// Selectivity ratio of every variable for a model of several responses:
/// `coef` is q x p (`Estimator.Coef`), the scores `S = X Coef' / ||Coef||_F`,
/// the loadings `X' pinv(S)'`. `S pinv(S)` is the projection on the left
/// singular vectors `u_c` of S that `pinv` keeps, so
/// `explained_j = sum_c (u_c' x_j)^2`.
///
/// `rank`: how many directions there can be, where that is known (PLS-DA:
/// [`crate::plsda::Plsda::coefficient_rank`]; several responses:
/// [`Pls2::coefficient_rank`]); singular values beyond it are
/// rounding. PATworks' `numpyPinv` cuts at 1e-15 of the largest value, which
/// rounding comes close to, and one direction too many changes the ratios
/// altogether. The others are kept above `max(n, q) eps(largest)`, the rule of
/// MATLAB's own `pinv`: without `rank` that is all there is, and it can miss
/// the rounding of responses that depend on each other.
pub fn pooled_selectivity_ratios(
    coef: &Mat,
    x: &Mat,
    center: bool,
    rank: Option<usize>,
) -> Result<Vec<f64>> {
    check_matrix(x)?;
    check_width(x, coef.cols)?;
    let (n, p, q) = (x.rows, x.cols, coef.rows);
    let directions = Mat::new(q, p, unit_directions(&coef.data)?)?;
    let data = projected_data(x, center)?;
    let mut scores = Mat::zeros(n, q);
    for i in 0..n {
        for k in 0..q {
            scores.data[i * q + k] = dot(data.row(i), directions.row(k));
        }
    }
    let svd = svd_econ(&scores);
    let floor = n.max(q) as f64 * spacing(svd.s[0]);
    let mut explained = vec![0.0; p];
    for c in (0..svd.s.len().min(rank.unwrap_or(q))).filter(|&c| svd.s[c] > floor) {
        let mut cross = vec![0.0; p];
        for (i, u) in svd.u.column(c).iter().enumerate() {
            for (s, v) in cross.iter_mut().zip(data.row(i)) {
                *s += u * v;
            }
        }
        for (e, s) in explained.iter_mut().zip(&cross) {
            *e += s * s;
        }
    }
    let mut total = vec![0.0; p];
    for i in 0..n {
        for (s, v) in total.iter_mut().zip(data.row(i)) {
            *s += v * v;
        }
    }
    Ok(explained
        .iter()
        .zip(&total)
        .map(|(e, s)| e / (s - e).max(spacing(*s)))
        .collect())
}

/// The regression vectors over their Frobenius norm (a scaled 2-norm, as
/// MATLAB's norm: no overflow for large finite entries).
fn unit_directions(coef: &[f64]) -> Result<Vec<f64>> {
    let largest = coef.iter().fold(0.0_f64, |m, b| m.max(b.abs()));
    if coef.iter().any(|b| !b.is_finite()) || largest == 0.0 {
        return Err(Error::new(
            "MATLAB:svd:matrixWithNaNInf",
            "The model's regression vector is zero or not finite (no stable component), \
             so there is no target projection.",
        ));
    }
    let unit: Vec<f64> = coef.iter().map(|b| b / largest).collect();
    let unit_norm = dot(&unit, &unit).sqrt();
    Ok(unit.iter().map(|b| b / unit_norm).collect())
}

/// The rows that are projected: `x`, centred on its column means when `center`.
fn projected_data(x: &Mat, center: bool) -> Result<Mat> {
    let (n, p) = (x.rows, x.cols);
    // The ratios do not change when X is scaled, so far from 1 (beyond
    // 2^+-64) compute them on X times an exact power of two: near 1e-155,
    // t't would otherwise be subnormal and lose digits.
    let largest_x = x.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let exponent = if largest_x > 0.0 {
        largest_x.log2().round() as i32
    } else {
        0
    };
    let mut data = if exponent.abs() > 64 {
        let scaled = x
            .data
            .iter()
            .map(|v| crate::mlr::times_power_of_two(*v, -exponent))
            .collect();
        Mat::new(n, p, scaled)?
    } else {
        x.clone()
    };
    if center {
        let means = data.column_means();
        for i in 0..n {
            for (v, m) in data.row_mut(i).iter_mut().zip(&means) {
                *v -= m;
            }
        }
    }
    Ok(data)
}

/// `patworks.featureSelection.VIPSelector`: keep variables with VIP above
/// `threshold` (default 1, the "above average" rule).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VipSelector {
    pub threshold: f64,
}

impl Default for VipSelector {
    fn default() -> Self {
        Self { threshold: 1.0 }
    }
}

impl VipSelector {
    pub fn new(threshold: f64) -> Result<Self> {
        check_threshold(threshold)?;
        Ok(Self { threshold })
    }

    /// Scores and selection for `model`; `x` must have the model's width
    /// (VIP itself uses only the model).
    pub fn fit(&self, model: &Pls, x: &Mat) -> Result<FeatureSelection> {
        check_threshold(self.threshold)?;
        check_matrix(x)?;
        check_width(x, model.x_mean.len())?;
        Ok(FeatureSelection::new(vip_scores(model), self.threshold))
    }

    /// The same from the model alone: VIP reads no data, so this skips the
    /// checks of `x` (an addition, for callers that do not hold the data).
    pub fn select(&self, model: &Pls) -> Result<FeatureSelection> {
        check_threshold(self.threshold)?;
        Ok(FeatureSelection::new(vip_scores(model), self.threshold))
    }
}

/// `patworks.featureSelection.SRSelector`: keep variables with a selectivity
/// ratio above `threshold` (default 1); `center` (default true) centres X on
/// its own column means first.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SrSelector {
    pub threshold: f64,
    pub center: bool,
}

impl Default for SrSelector {
    fn default() -> Self {
        Self {
            threshold: 1.0,
            center: true,
        }
    }
}

impl SrSelector {
    pub fn new(threshold: f64, center: bool) -> Result<Self> {
        check_threshold(threshold)?;
        Ok(Self { threshold, center })
    }

    /// Scores and selection for `model` on `x`, normally its calibration data.
    pub fn fit(&self, model: &Pls, x: &Mat) -> Result<FeatureSelection> {
        check_threshold(self.threshold)?;
        let scores = selectivity_ratios(model, x, self.center)?;
        Ok(FeatureSelection::new(scores, self.threshold))
    }
}

impl VipSelector {
    /// [`VipSelector::select`] for a model of several responses.
    pub fn select_pooled(&self, model: &Pls2) -> Result<FeatureSelection> {
        check_threshold(self.threshold)?;
        Ok(FeatureSelection::new(pooled_vip(model), self.threshold))
    }
}

impl SrSelector {
    /// [`SrSelector::fit`] for a model of several responses: `coef` and `rank`
    /// as in [`pooled_selectivity_ratios`].
    pub fn fit_pooled(&self, coef: &Mat, x: &Mat, rank: Option<usize>) -> Result<FeatureSelection> {
        check_threshold(self.threshold)?;
        let scores = pooled_selectivity_ratios(coef, x, self.center, rank)?;
        Ok(FeatureSelection::new(scores, self.threshold))
    }
}

/// A fitted selector: scores, the kept variables and the column transform.
#[derive(Clone, Debug, PartialEq)]
pub struct FeatureSelection {
    /// One score per variable (`FeatureScores`).
    pub feature_scores: Vec<f64>,
    /// Kept variables (`SupportMask`).
    pub support_mask: Vec<bool>,
}

impl FeatureSelection {
    fn new(feature_scores: Vec<f64>, threshold: f64) -> Self {
        let support_mask = feature_scores.iter().map(|s| *s > threshold).collect();
        Self {
            feature_scores,
            support_mask,
        }
    }

    /// 0-based indices of the kept variables (`getSupport(Indices=true)`, 1-based there).
    pub fn support_indices(&self) -> Vec<usize> {
        (0..self.support_mask.len())
            .filter(|&j| self.support_mask[j])
            .collect()
    }

    pub fn num_features_in(&self) -> usize {
        self.support_mask.len()
    }

    pub fn num_features_out(&self) -> usize {
        self.support_mask.iter().filter(|k| **k).count()
    }

    /// The kept columns of `x`.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        check_matrix(x)?;
        check_width(x, self.num_features_in())?;
        let kept = self.support_indices();
        let mut data = Vec::with_capacity(x.rows * kept.len());
        for i in 0..x.rows {
            let row = x.row(i);
            data.extend(kept.iter().map(|&j| row[j]));
        }
        Mat::new(x.rows, kept.len(), data)
    }

    /// Selected columns put back in place, zeros elsewhere.
    pub fn inverse_transform(&self, selected: &Mat) -> Result<Mat> {
        let kept = self.support_indices();
        if selected.cols != kept.len() || selected.rows < 1 {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                "Input must have the selected feature count.",
            ));
        }
        if !selected.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Values must be finite (no NaN or Inf).",
            ));
        }
        let mut out = Mat::zeros(selected.rows, self.num_features_in());
        for i in 0..selected.rows {
            let source = selected.row(i);
            let target = out.row_mut(i);
            for (k, &j) in kept.iter().enumerate() {
                target[j] = source[k];
            }
        }
        Ok(out)
    }
}

fn check_threshold(threshold: f64) -> Result<()> {
    if threshold.is_nan() || threshold < 0.0 {
        return Err(Error::new(
            "patworks:featureSelection:InvalidThreshold",
            "Threshold must be nonnegative.",
        ));
    }
    Ok(())
}

/// `patworks.internal.matrix`: finite and nonempty.
fn check_matrix(x: &Mat) -> Result<()> {
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra must be finite (no NaN or Inf).",
        ));
    }
    if x.rows == 0 || x.cols == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Spectra must be nonempty.",
        ));
    }
    Ok(())
}

fn check_width(x: &Mat, width: usize) -> Result<()> {
    if x.cols != width {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            format!("X must have the final PLS model predictor width ({width})."),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn toy() -> (Mat, Vec<f64>) {
        let mut data = Vec::new();
        let mut y = Vec::new();
        for i in 0..14 {
            let t = i as f64;
            let c1 = 0.5 + 0.1 * t + 0.05 * (1.3 * t).sin();
            let c2 = 0.8 + 0.3 * (0.7 * t).cos();
            for j in 0..8 {
                let s = j as f64;
                data.push(
                    c1 * (-(s - 2.0) * (s - 2.0) / 2.0).exp()
                        + c2 * (-(s - 5.0) * (s - 5.0) / 3.0).exp()
                        + 0.01 * (1.7 * t * s + 0.3 * s).sin(),
                );
            }
            y.push(3.0 * c1 + 0.02 * (3.3 * t).sin());
        }
        (Mat::new(14, 8, data).unwrap(), y)
    }

    #[test]
    fn vip_has_unit_mean_square_and_does_not_depend_on_scaling_y() {
        let (x, y) = toy();
        let model = Pls::fit(&x, &y, 3, false).unwrap();
        let vip = vip_scores(&model);
        let mean_square = vip.iter().map(|v| v * v).sum::<f64>() / vip.len() as f64;
        assert!((mean_square - 1.0).abs() < 1e-12);
        let y10: Vec<f64> = y.iter().map(|v| 10.0 * v + 3.0).collect();
        let other = vip_scores(&Pls::fit(&x, &y10, 3, false).unwrap());
        for (a, b) in vip.iter().zip(&other) {
            assert!((a - b).abs() < 1e-12);
        }
    }

    #[test]
    fn selectivity_ratio_by_explicit_target_projection() {
        let (x, y) = toy();
        let model = Pls::fit(&x, &y, 2, false).unwrap();
        let sr = selectivity_ratios(&model, &x, true).unwrap();
        let means = x.column_means();
        let norm = dot(&model.coef, &model.coef).sqrt();
        let t: Vec<f64> = (0..x.rows)
            .map(|i| {
                (0..x.cols)
                    .map(|j| (x.get(i, j) - means[j]) * model.coef[j] / norm)
                    .sum()
            })
            .collect();
        let tt = dot(&t, &t);
        for j in 0..x.cols {
            let column: Vec<f64> = x.column(j).iter().map(|v| v - means[j]).collect();
            let loading = dot(&column, &t) / tt;
            let explained: f64 = t.iter().map(|ti| (ti * loading).powi(2)).sum();
            let residual: f64 = column
                .iter()
                .zip(&t)
                .map(|(v, ti)| (v - ti * loading).powi(2))
                .sum();
            assert!((sr[j] - explained / residual).abs() < 1e-9 * sr[j].max(1.0));
        }
        // Without centring the mean spectrum inflates every ratio.
        let raw = selectivity_ratios(&model, &x, false).unwrap();
        assert!(raw.iter().zip(&sr).all(|(r, s)| r > s));
    }

    #[test]
    fn selection_transforms_and_inverts() {
        let (x, y) = toy();
        let model = Pls::fit(&x, &y, 2, false).unwrap();
        let fitted = VipSelector::default().fit(&model, &x).unwrap();
        let kept = fitted.support_indices();
        assert!(!kept.is_empty() && kept.len() < x.cols);
        assert_eq!(fitted.num_features_out(), kept.len());
        for (j, s) in fitted.feature_scores.iter().enumerate() {
            assert_eq!(fitted.support_mask[j], *s > 1.0);
        }
        let selected = fitted.transform(&x).unwrap();
        assert_eq!((selected.rows, selected.cols), (x.rows, kept.len()));
        let back = fitted.inverse_transform(&selected).unwrap();
        for i in 0..x.rows {
            for j in 0..x.cols {
                let expected = if fitted.support_mask[j] {
                    x.get(i, j)
                } else {
                    0.0
                };
                assert_eq!(back.get(i, j), expected);
            }
        }
        // Threshold zero keeps every positive score.
        let all = VipSelector::new(0.0).unwrap().fit(&model, &x).unwrap();
        assert_eq!(all.num_features_out(), x.cols);
    }

    #[test]
    fn errors_use_patworks_ids() {
        let (x, y) = toy();
        let model = Pls::fit(&x, &y, 2, false).unwrap();
        for bad in [-1.0, f64::NAN, f64::NEG_INFINITY] {
            assert_eq!(
                VipSelector::new(bad).unwrap_err().id,
                "patworks:featureSelection:InvalidThreshold"
            );
            assert_eq!(
                SrSelector::new(bad, true).unwrap_err().id,
                "patworks:featureSelection:InvalidThreshold"
            );
        }
        let narrow = x.select_columns(0, 7);
        assert_eq!(
            VipSelector::default().fit(&model, &narrow).unwrap_err().id,
            "patworks:estimator:FeatureMismatch"
        );
        assert_eq!(
            SrSelector::default().fit(&model, &narrow).unwrap_err().id,
            "patworks:estimator:FeatureMismatch"
        );
        let fitted = SrSelector::default().fit(&model, &x).unwrap();
        assert_eq!(
            fitted.transform(&narrow).unwrap_err().id,
            "patworks:estimator:FeatureMismatch"
        );
        assert_eq!(
            fitted.inverse_transform(&x).unwrap_err().id,
            "patworks:estimator:FeatureMismatch"
        );
    }

    #[test]
    fn constant_response_gives_nan_vip_and_selects_nothing() {
        let (x, _) = toy();
        let model = Pls::fit(&x, &[2.0; 14], 2, false).unwrap();
        let fitted = VipSelector::default().fit(&model, &x).unwrap();
        assert!(fitted.feature_scores.iter().all(|v| v.is_nan()));
        assert_eq!(fitted.num_features_out(), 0);
        assert_eq!(fitted.transform(&x).unwrap().cols, 0);
        // The selectivity ratio has no target projection: PATworks fails in svd.
        for center in [true, false] {
            assert_eq!(
                SrSelector::new(1.0, center)
                    .unwrap()
                    .fit(&model, &x)
                    .unwrap_err()
                    .id,
                "MATLAB:svd:matrixWithNaNInf"
            );
        }
    }

    #[test]
    fn non_finite_or_empty_spectra_are_refused() {
        let (x, y) = toy();
        let model = Pls::fit(&x, &y, 2, false).unwrap();
        let fitted = VipSelector::default().fit(&model, &x).unwrap();
        let mut bad = x.clone();
        bad.data[5] = f64::NAN;
        let empty = Mat::zeros(0, x.cols);
        for (input, id) in [
            (&bad, "MATLAB:validators:mustBeFinite"),
            (&empty, "MATLAB:validators:mustBeNonempty"),
        ] {
            assert_eq!(
                VipSelector::default().fit(&model, input).unwrap_err().id,
                id
            );
            assert_eq!(SrSelector::default().fit(&model, input).unwrap_err().id, id);
            assert_eq!(fitted.transform(input).unwrap_err().id, id);
        }
        let mut infinite = x.clone();
        infinite.data[0] = f64::INFINITY;
        assert_eq!(
            selectivity_ratios(&model, &infinite, false).unwrap_err().id,
            "MATLAB:validators:mustBeFinite"
        );
    }

    #[test]
    fn selectivity_ratio_is_scale_invariant_down_to_subnormal_scores() {
        let (x, y) = toy();
        let model = Pls::fit(&x, &y, 2, false).unwrap();
        let reference = selectivity_ratios(&model, &x, true).unwrap();
        // At 1e-155 the scores' t't is subnormal: its reciprocal overflows.
        for scale in [1e-150, 1e-155, 1e-158, 1e150] {
            let small =
                Mat::new(x.rows, x.cols, x.data.iter().map(|v| v * scale).collect()).unwrap();
            let model = Pls::fit(&small, &y, 2, false).unwrap();
            let sr = selectivity_ratios(&model, &small, true).unwrap();
            for (a, b) in sr.iter().zip(&reference) {
                // The PLS fit itself loses a few digits near 1e-155 (6e-8 here).
                assert!((a - b).abs() <= 1e-6 * b.abs(), "scale {scale}: {a} vs {b}");
            }
        }
    }

    #[test]
    fn selectivity_ratio_refuses_any_non_finite_coefficient() {
        let (x, y) = toy();
        let mut model = Pls::fit(&x, &y, 2, false).unwrap();
        model.coef[2] = f64::NAN;
        assert_eq!(
            selectivity_ratios(&model, &x, true).unwrap_err().id,
            "MATLAB:svd:matrixWithNaNInf"
        );
    }
}
