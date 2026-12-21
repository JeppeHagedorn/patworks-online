//! Per-variable contributions to Q and Hotelling T², and the inner
//! relations of PLS. Ports of `patworks.diagnostics.modelContributions`
//! (PLS and, as the port's diagnostics do, PCR read as the PCA of its X) and
//! `patworks.diagnostics.plsInnerRelations` (PLS1).
//!
//! Both work on the model's input rows (after the fitted preprocessing,
//! which the caller applies) and never refit.
//!
//! modelContributions. The Q amplitude of a row is its residual spectrum
//! `x - x_hat` in model-input units (QResiduals); its squares sum to Q. The
//! T² amplitude is `(t ./ sqrt(var(T_cal))) W`, with `W = V U'` the
//! orthonormal polar factor of the transposed loadings (`P' = V S U'`):
//! since `W W' = I`, its squares sum to T² (HotellingT2, score variances on
//! an N - 1 divisor). It is one well-defined allocation, not a unique
//! physical attribution. Loadings that are not independent (a singular value
//! at most `max(p, A) eps(s_max)`) are refused
//! (`patworks:diagnostics:RankDeficientLoadings`); a zero or non-finite score
//! variance (a PLS component past the stable ones) leaves T² undefined (NaN).
//!
//! plsInnerRelations. For each latent variable a, the X score t_a and the
//! response score u_a of every row, from the observed responses scaled as
//! the model scales them: "deflated" (default) `u_a = r_(a-1) q_a / q_a^2`,
//! r the response residual after the earlier components; "unit-direction"
//! `r_(a-1) q_a / |q_a|`; "direct-scores" the unit-direction u against t
//! divided by the calibration score norm; "projection" `y_s pinv(q')`, no
//! deflation. Components that are past the stable ones or have a zero
//! response loading are invalid (NaN u, with a reason).

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::outliers::Latent;
use crate::pls::Pls;
use crate::spectral_distance::spacing;
use crate::svd::svd_econ;

#[derive(Clone, Debug)]
pub struct ModelContributions {
    /// n x p signed residuals (Q amplitudes).
    pub q_amplitude: Mat,
    /// n x p normalized-score amplitudes (NaN when T² is undefined).
    pub t2_amplitude: Mat,
    pub q_residuals: Vec<f64>,
    pub hotelling_t2: Vec<f64>,
    /// n x A scores.
    pub scores: Mat,
    /// Per component: finite, positive score variance.
    pub valid_components: Vec<bool>,
    pub defined_t2: bool,
}

/// modelContributions of the model-input rows `x`.
pub fn model_contributions(model: Latent, x: &Mat) -> Result<ModelContributions> {
    if x.rows == 0 || !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "X must be a nonempty matrix of finite numbers.",
        ));
    }
    if let Latent::Pcr(m) = model {
        if !m.options.fit_intercept {
            return Err(Error::new(
                "patworks:outliers:UncenteredModel",
                "Contributions need a centred model: a PCR without intercept has uncentred scores.",
            ));
        }
    }
    if x.cols != model.input_width() {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            format!(
                "Expected {} variables, received {}.",
                model.input_width(),
                x.cols
            ),
        ));
    }
    let scores = model.scores(x)?;
    let residual = model.residual(x)?;
    let variances = model.score_variances();
    let loadings = match model {
        Latent::Pls(m) => m.x_loadings.clone(),
        Latent::Pcr(m) => m.x_loadings.clone(),
        Latent::Pca(m) => {
            // p x A: PCA components are rows.
            let (a, p) = (m.components.rows, m.components.cols);
            let mut out = Mat::zeros(p, a);
            for c in 0..a {
                for j in 0..p {
                    out.data[j * a + c] = m.components.get(c, j);
                }
            }
            out
        }
        Latent::Pls2(m) => m.x_loadings.clone(),
    };
    let valid: Vec<bool> = variances
        .iter()
        .map(|v| v.is_finite() && *v > 0.0)
        .collect();
    let defined = valid.iter().all(|&v| v);
    let (n, p, a) = (x.rows, x.cols, scores.cols);
    let mut t_amplitude = Mat::zeros(n, p);
    let mut t2 = vec![0.0; n];
    if defined && a > 0 {
        let svd = svd_econ(&loadings);
        let largest = svd.s.iter().fold(0.0f64, |m, v| m.max(*v));
        let cutoff = p.max(a) as f64 * spacing(largest);
        if svd.s.iter().any(|&s| s <= cutoff) {
            return Err(Error::new(
                "patworks:diagnostics:RankDeficientLoadings",
                "A wavelength T2 decomposition requires independent retained loadings.",
            ));
        }
        // P = U S V' (p x A), so P' = V S U' and the polar factor of P' is V U'.
        let k = svd.s.len();
        let mut polar = Mat::zeros(a, p); // A x p
        for r in 0..a {
            for j in 0..p {
                let mut sum = 0.0;
                for c in 0..k {
                    sum += svd.v.get(r, c) * svd.u.get(j, c);
                }
                polar.data[r * p + j] = sum;
            }
        }
        let sd: Vec<f64> = variances.iter().map(|v| v.sqrt()).collect();
        for i in 0..n {
            let z: Vec<f64> = (0..a).map(|c| scores.get(i, c) / sd[c]).collect();
            let row = t_amplitude.row_mut(i);
            for (c, zc) in z.iter().enumerate() {
                let w = polar.row(c);
                for j in 0..p {
                    row[j] += zc * w[j];
                }
            }
            t2[i] = row.iter().map(|v| v * v).sum();
        }
    } else if !defined {
        t_amplitude.data.iter_mut().for_each(|v| *v = f64::NAN);
        t2.iter_mut().for_each(|v| *v = f64::NAN);
    }
    let q = (0..n)
        .map(|i| residual.row(i).iter().map(|v| v * v).sum())
        .collect();
    Ok(ModelContributions {
        q_amplitude: residual,
        t2_amplitude: t_amplitude,
        q_residuals: q,
        hotelling_t2: t2,
        scores,
        valid_components: valid,
        defined_t2: defined,
    })
}

/// How plsInnerRelations computes the response scores (PATworks `YScoreMode`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum YScoreMode {
    Deflated,
    UnitDirection,
    DirectScores,
    Projection,
}

impl YScoreMode {
    pub fn parse(name: &str) -> Result<Self> {
        Ok(match name {
            "deflated" => YScoreMode::Deflated,
            "unit-direction" => YScoreMode::UnitDirection,
            "direct-scores" => YScoreMode::DirectScores,
            "projection" => YScoreMode::Projection,
            _ => {
                return Err(Error::new(
                    "MATLAB:validators:mustBeMember",
                    format!("YScoreMode must be \"deflated\", \"unit-direction\", \"direct-scores\" or \"projection\"; got \"{name}\"."),
                ))
            }
        })
    }

    /// PATworks' `ScoreDefinition`.
    pub fn definition(&self) -> &'static str {
        match self {
            YScoreMode::Deflated => "Sequential observed-Y residual projection; regression-loading scaling",
            YScoreMode::UnitDirection => "Sequential observed-Y residual projection onto a unit response direction",
            YScoreMode::DirectScores => "Orthonormal Direct-Scores X coordinate (||t_cal||=1) vs unit-direction Y residual (slope = sqrt(SSQ_Y))",
            YScoreMode::Projection => "Global observed-Y rotation projection; no sequential deflation",
        }
    }
}

#[derive(Clone, Debug)]
pub struct InnerRelations {
    /// The selected components (1-based), in the order asked.
    pub components: Vec<usize>,
    /// n x selected t and u.
    pub x_scores: Mat,
    pub y_scores: Mat,
    pub valid_components: Vec<bool>,
    pub invalid_reasons: Vec<&'static str>,
    pub mode: YScoreMode,
    /// The q used per selected component (scaled responses), and as fitted.
    pub response_loadings: Vec<f64>,
    pub raw_response_loadings: Vec<f64>,
    /// n x selected squared response residuals before and after each LV.
    pub residual_yss_before: Mat,
    pub residual_yss_after: Mat,
    pub regression_map_relative_residual: f64,
    pub num_components_total: usize,
}

/// plsInnerRelations of the model-input rows `x` with observed responses
/// `y`; `components` 1-based (empty: all).
pub fn pls_inner_relations(
    model: &Pls,
    x: &Mat,
    y: &[f64],
    components: &[usize],
    mode: YScoreMode,
) -> Result<InnerRelations> {
    let rows = x.rows;
    if y.len() != rows {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            format!("Y must have {rows} rows and 1 column."),
        ));
    }
    if !x.is_finite() || y.iter().any(|v| !v.is_finite()) || rows == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "X and Y must be nonempty and finite.",
        ));
    }
    let t = model.transform(x)?;
    if !t.is_finite() {
        return Err(Error::new(
            "patworks:diagnostics:NonFiniteScores",
            "The fitted model produced nonfinite predictor scores.",
        ));
    }
    let count = t.cols;
    let selected: Vec<usize> = if components.is_empty() {
        (1..=count).collect()
    } else {
        let mut seen = vec![false; count + 1];
        for &c in components {
            if c < 1 || c > count || seen[c] {
                return Err(Error::new(
                    "patworks:diagnostics:InvalidComponent",
                    "Components must be distinct one-based integers within the fitted model.",
                ));
            }
            seen[c] = true;
        }
        components.to_vec()
    };
    let q = &model.y_loadings;
    let scaled: Vec<f64> = y.iter().map(|v| (v - model.y_mean) / model.y_std).collect();
    // ||R q' - b||_F / max(1, ||b||_F), b the coefficients in scaled units.
    let p = model.x_mean.len();
    let mut map = 0.0;
    let mut bnorm = 0.0;
    for j in 0..p {
        let b = model.coef[j] * model.x_std[j] / model.y_std;
        let rq: f64 = (0..count).map(|a| model.x_rotations.get(j, a) * q[a]).sum();
        map += (rq - b) * (rq - b);
        bnorm += b * b;
    }
    let map_residual = map.sqrt() / bnorm.sqrt().max(1.0);
    let lengths: Vec<f64> = q.iter().map(|v| v.abs()).collect();
    let calibration_norm: Vec<f64> = (0..count)
        .map(|a| {
            model
                .x_scores
                .column(a)
                .iter()
                .map(|v| v * v)
                .sum::<f64>()
                .sqrt()
        })
        .collect();
    let valid: Vec<bool> = (0..count)
        .map(|a| {
            lengths[a] > 0.0
                && lengths[a].is_finite()
                && calibration_norm[a] > 0.0
                && a < model.max_stable_components
        })
        .collect();
    let mut u = Mat::new(rows, count, vec![f64::NAN; rows * count])?;
    let mut before = Mat::zeros(rows, count);
    let mut after = Mat::zeros(rows, count);
    let mut residual = scaled.clone();
    for a in 0..count {
        for i in 0..rows {
            before.data[i * count + a] = residual[i] * residual[i];
        }
        if valid[a] && mode != YScoreMode::Projection {
            let direction = q[a] / lengths[a];
            for i in 0..rows {
                let mut value = residual[i] * direction;
                if mode == YScoreMode::Deflated {
                    value /= lengths[a];
                }
                u.data[i * count + a] = value;
            }
        }
        for i in 0..rows {
            residual[i] -= t.get(i, a) * q[a];
            after.data[i * count + a] = residual[i] * residual[i];
        }
    }
    let mut t_out = t.clone();
    if mode == YScoreMode::DirectScores {
        for a in 0..count {
            for i in 0..rows {
                t_out.data[i * count + a] = if valid[a] {
                    t.get(i, a) / calibration_norm[a]
                } else {
                    f64::NAN
                };
            }
        }
    }
    if mode == YScoreMode::Projection {
        // pinv(q') for the A x 1 matrix q': q / (q'q), zero when q = 0.
        let qq: f64 = q.iter().map(|v| v * v).sum();
        for a in 0..count {
            for i in 0..rows {
                u.data[i * count + a] = if !valid[a] {
                    f64::NAN
                } else if qq > 0.0 {
                    scaled[i] * q[a] / qq
                } else {
                    0.0
                };
            }
        }
    }
    for a in 0..count {
        if valid[a] && (0..rows).any(|i| !u.get(i, a).is_finite()) {
            return Err(Error::new(
                "patworks:diagnostics:NonFiniteScores",
                "The fitted model produced nonfinite response scores.",
            ));
        }
    }
    let pick = |m: &Mat| {
        let k = selected.len();
        let mut out = Mat::zeros(rows, k);
        for i in 0..rows {
            for (c, &s) in selected.iter().enumerate() {
                out.data[i * k + c] = m.get(i, s - 1);
            }
        }
        out
    };
    Ok(InnerRelations {
        x_scores: pick(&t_out),
        y_scores: pick(&u),
        residual_yss_before: pick(&before),
        residual_yss_after: pick(&after),
        valid_components: selected.iter().map(|&s| valid[s - 1]).collect(),
        invalid_reasons: selected
            .iter()
            .map(|&s| {
                if valid[s - 1] {
                    ""
                } else {
                    "The fitted component is unstable or has zero response loading."
                }
            })
            .collect(),
        response_loadings: selected.iter().map(|&s| q[s - 1]).collect(),
        raw_response_loadings: selected.iter().map(|&s| q[s - 1]).collect(),
        components: selected,
        mode,
        regression_map_relative_residual: map_residual,
        num_components_total: count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_component_matches_hand_calculated_scores() {
        // InnerRelationsDataTest.firstComponentMatchesHandCalculatedScores
        let base = [[-1., -2.], [-1., 2.], [1., -2.], [1., 2.]];
        let x: Vec<f64> = base.iter().flat_map(|r| [r[0] + 9.0, r[1] - 3.0]).collect();
        let x = Mat::new(4, 2, x).unwrap();
        let y: Vec<f64> = (0..4)
            .map(|i| 2.0 * (x.get(i, 0) - 9.0) + (x.get(i, 1) + 3.0) + 7.0)
            .collect();
        let model = Pls::fit(&x, &y, 2, false).unwrap();
        let r = pls_inner_relations(&model, &x, &y, &[], YScoreMode::Deflated).unwrap();
        let q = 10.0 * 5f64.sqrt() / 17.0;
        for i in 0..4 {
            let t = ((x.get(i, 0) - 9.0) + 2.0 * (x.get(i, 1) + 3.0)) / 5f64.sqrt();
            assert!((r.x_scores.get(i, 0) - t).abs() < 2e-13);
            assert!((r.y_scores.get(i, 0) - (y[i] - 7.0) / q).abs() < 2e-13);
        }
        assert!((r.response_loadings[0] - q).abs() < 2e-13);
    }
}
