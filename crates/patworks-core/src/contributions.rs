//! Per-variable contributions to Q and Hotelling T², and the inner
//! relations of PLS. Ports of `patworks.diagnostics.modelContributions`
//! (PLS and, as the port's diagnostics do, PCR read as the PCA of its X) and
//! `patworks.diagnostics.plsInnerRelations` (one or more responses).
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
//! the model scales them: "deflated" (default) `u_a = R_(a-1) q_a / q_a'q_a`,
//! R the residuals of the responses after the earlier components and q_a
//! their loadings; "unit-direction" `R_(a-1) q_a / ||q_a||`; "direct-scores"
//! the unit-direction u against t divided by the calibration score norm;
//! "projection" `Y_s pinv(Q')`, no deflation. The residual sums of squares of
//! a row are over all responses. Components that are past the stable ones or have a zero
//! response loading are invalid (NaN u, with a reason).

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::outliers::Latent;
use crate::pls::Pls;
use crate::pls2::Pls2;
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
    /// The q used per selected component (scaled responses), and as fitted:
    /// responses x selected, row by row.
    pub response_loadings: Vec<f64>,
    pub raw_response_loadings: Vec<f64>,
    /// n x selected squared response residuals before and after each LV.
    pub residual_yss_before: Mat,
    pub residual_yss_after: Mat,
    pub regression_map_relative_residual: f64,
    pub num_components_total: usize,
}

/// What the inner relations need of a fitted PLS of q responses.
struct Factors<'a> {
    /// n x A scores of the rows asked about, and those of the calibration.
    t: Mat,
    calibration: &'a Mat,
    /// q x A loadings of the scaled responses, and the norm of each column.
    q: &'a Mat,
    lengths: Vec<f64>,
    /// n x q observed responses, scaled as the model scales them.
    scaled: Mat,
    max_stable: usize,
    map_residual: f64,
}

fn check_observed(x: &Mat, rows: usize, finite: bool, q: usize) -> Result<()> {
    if rows != x.rows {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            format!(
                "Y must have {} rows and {q} column{}.",
                x.rows,
                if q == 1 { "" } else { "s" }
            ),
        ));
    }
    if !x.is_finite() || !finite || x.rows == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "X and Y must be nonempty and finite.",
        ));
    }
    Ok(())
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
    check_observed(x, y.len(), y.iter().all(|v| v.is_finite()), 1)?;
    let q = Mat::new(1, model.y_loadings.len(), model.y_loadings.clone())?;
    let scaled: Vec<f64> = y.iter().map(|v| (v - model.y_mean) / model.y_std).collect();
    let factors = Factors {
        t: model.transform(x)?,
        calibration: &model.x_scores,
        lengths: q.data.iter().map(|v| v.abs()).collect(),
        q: &q,
        scaled: Mat::new(x.rows, 1, scaled)?,
        max_stable: model.max_stable_components,
        map_residual: map_residual(&model.x_rotations, &q, &|j, _| {
            model.coef[j] * model.x_std[j] / model.y_std
        }),
    };
    relations(&factors, components, mode, &|| {
        // pinv(q') for the A x 1 matrix q': q / (q'q), zero when q = 0.
        let qq: f64 = q.data.iter().map(|v| v * v).sum();
        let mut u = Mat::zeros(x.rows, q.cols);
        if qq > 0.0 {
            for i in 0..x.rows {
                for a in 0..q.cols {
                    u.data[i * q.cols + a] = factors.scaled.data[i] * q.data[a] / qq;
                }
            }
        }
        u
    })
}

/// [`pls_inner_relations`] of a PLS of several responses: `y` rows x q.
pub fn pls2_inner_relations(
    model: &Pls2,
    x: &Mat,
    y: &Mat,
    components: &[usize],
    mode: YScoreMode,
) -> Result<InnerRelations> {
    let q = model.num_responses();
    if y.cols != q {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            format!("Expected {q} response columns, received {}.", y.cols),
        ));
    }
    check_observed(x, y.rows, y.is_finite(), q)?;
    let loadings = &model.y_loadings;
    let mut scaled = y.clone();
    for row in scaled.data.chunks_mut(q) {
        for (k, v) in row.iter_mut().enumerate() {
            *v = (*v - model.y_mean[k]) / model.y_std[k];
        }
    }
    let factors = Factors {
        t: model.transform(x)?,
        calibration: &model.x_scores,
        lengths: (0..loadings.cols).map(|a| norm(loadings, a)).collect(),
        q: loadings,
        scaled,
        max_stable: model.max_stable_components,
        map_residual: map_residual(&model.x_rotations, loadings, &|j, k| {
            model.coef.get(k, j) * model.x_std[j] / model.y_std[k]
        }),
    };
    relations(&factors, components, mode, &|| {
        crate::regressors::linalg::matmul(&factors.scaled, &model.y_rotations())
    })
}

/// The Euclidean norm of column `a`.
fn norm(m: &Mat, a: usize) -> f64 {
    m.column(a).iter().map(|v| v * v).sum::<f64>().sqrt()
}

/// `||R Q' - B||_F / max(1, ||B||_F)`, B (variables x responses) the
/// coefficients in scaled units.
fn map_residual(rotations: &Mat, q: &Mat, b: &dyn Fn(usize, usize) -> f64) -> f64 {
    let mut map = 0.0;
    let mut bnorm = 0.0;
    for j in 0..rotations.rows {
        for k in 0..q.rows {
            let b = b(j, k);
            let rq: f64 = (0..q.cols).map(|a| rotations.get(j, a) * q.get(k, a)).sum();
            map += (rq - b) * (rq - b);
            bnorm += b * b;
        }
    }
    map.sqrt() / bnorm.sqrt().max(1.0)
}

/// The scores of [`pls_inner_relations`]; `projected`: `Y_s pinv(Q')`.
fn relations(
    factors: &Factors,
    components: &[usize],
    mode: YScoreMode,
    projected: &dyn Fn() -> Mat,
) -> Result<InnerRelations> {
    let Factors {
        t,
        calibration,
        q,
        lengths,
        scaled,
        ..
    } = factors;
    if !t.is_finite() {
        return Err(Error::new(
            "patworks:diagnostics:NonFiniteScores",
            "The fitted model produced nonfinite predictor scores.",
        ));
    }
    let (rows, count, responses) = (t.rows, t.cols, q.rows);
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
    let calibration_norm: Vec<f64> = (0..count).map(|a| norm(calibration, a)).collect();
    let valid: Vec<bool> = (0..count)
        .map(|a| {
            lengths[a] > 0.0
                && lengths[a].is_finite()
                && calibration_norm[a] > 0.0
                && a < factors.max_stable
        })
        .collect();
    let mut u = Mat::new(rows, count, vec![f64::NAN; rows * count])?;
    let mut before = Mat::zeros(rows, count);
    let mut after = Mat::zeros(rows, count);
    let mut residual = scaled.clone();
    let energy = |row: &[f64]| row.iter().map(|v| v * v).sum::<f64>();
    for a in 0..count {
        let loading = q.column(a);
        for i in 0..rows {
            let row = &mut residual.data[i * responses..(i + 1) * responses];
            before.data[i * count + a] = energy(row);
            if valid[a] && mode != YScoreMode::Projection {
                let mut value: f64 = row
                    .iter()
                    .zip(&loading)
                    .map(|(r, q)| r * (q / lengths[a]))
                    .sum();
                if mode == YScoreMode::Deflated {
                    value /= lengths[a];
                }
                u.data[i * count + a] = value;
            }
            for (r, q) in row.iter_mut().zip(&loading) {
                *r -= t.get(i, a) * q;
            }
            after.data[i * count + a] = energy(row);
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
        u = projected();
        for (k, v) in u.data.iter_mut().enumerate() {
            if !valid[k % count] {
                *v = f64::NAN;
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
        let mut out = Mat::zeros(m.rows, k);
        for i in 0..m.rows {
            for (c, &s) in selected.iter().enumerate() {
                out.data[i * k + c] = m.get(i, s - 1);
            }
        }
        out
    };
    let loadings = pick(q).data;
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
        response_loadings: loadings.clone(),
        raw_response_loadings: loadings,
        components: selected,
        mode,
        regression_map_relative_residual: factors.map_residual,
        num_components_total: count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pls2::{Algorithm, Pls2Options};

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

    /// InnerRelationsDataTest's `data()`: 40 rows of five curves, two responses.
    fn curves(ts: &[f64]) -> (Mat, Mat) {
        let x = ts
            .iter()
            .flat_map(|t| [*t, t * t, (2.0 * t).sin(), (3.0 * t).cos(), (0.4 * t).exp()])
            .collect();
        let y = ts
            .iter()
            .flat_map(|t| {
                [
                    2.0 * t - 0.1 * t * t + 0.6 * (2.0 * t).sin(),
                    -t + 0.4 * (3.0 * t).cos(),
                ]
            })
            .collect();
        (
            Mat::new(ts.len(), 5, x).unwrap(),
            Mat::new(ts.len(), 2, y).unwrap(),
        )
    }

    fn near(a: &[f64], b: &[f64], abs: f64, rel: f64) {
        assert_eq!(a.len(), b.len());
        for (a, b) in a.iter().zip(b) {
            assert!((a - b).abs() <= abs.max(rel * b.abs()), "{a} {b}");
        }
    }

    #[test]
    fn several_responses_follow_inner_relations_data_test() {
        let ts: Vec<f64> = (0..40).map(|i| -1.0 + 2.0 * i as f64 / 39.0).collect();
        let (x, y) = curves(&ts);
        let (xt, yt) = curves(&[-0.91, -0.27, 0.37, 1.12]);
        for algorithm in [Algorithm::Ikpls1, Algorithm::Ikpls2] {
            for scale in [true, false] {
                let options = Pls2Options {
                    num_components: 3,
                    scale,
                    algorithm,
                };
                let model = Pls2::fit(&x, &y, &options).unwrap();
                for (x, y) in [(&x, &y), (&xt, &yt)] {
                    // independentDeflatedScores
                    let t = model.transform(x).unwrap();
                    let q = &model.y_loadings;
                    let mut expected = vec![0.0; x.rows * 3];
                    for i in 0..x.rows {
                        for c in 0..3 {
                            let norm2: f64 = (0..2).map(|k| q.get(k, c).powi(2)).sum();
                            for k in 0..2 {
                                let mut r = (y.get(i, k) - model.y_mean[k]) / model.y_std[k];
                                for a in 0..c {
                                    r -= t.get(i, a) * q.get(k, a);
                                }
                                expected[i * 3 + c] += r * q.get(k, c) / norm2;
                            }
                        }
                    }
                    let run = |components: &[usize], mode| {
                        pls2_inner_relations(&model, x, y, components, mode).unwrap()
                    };
                    let own = run(&[], YScoreMode::Deflated);
                    near(&own.x_scores.data, &t.data, 2e-11, 0.0);
                    near(&own.y_scores.data, &expected, 2e-9, 2e-9);
                    assert!(own.valid_components.iter().all(|v| *v));
                    assert!(own.regression_map_relative_residual < 1e-12);
                    // unitDirectionScoresRetainResponseLoadingMagnitude
                    let unit = run(&[], YScoreMode::UnitDirection);
                    let times: Vec<f64> = own
                        .y_scores
                        .data
                        .iter()
                        .enumerate()
                        .map(|(i, u)| u * norm(q, i % 3))
                        .collect();
                    near(&unit.y_scores.data, &times, 2e-10, 0.0);
                    // projectionModePreservesExistingPublicResponseProjection: with two responses and
                    // three components U is the smallest solution of U Q' = Y_s
                    let u = run(&[], YScoreMode::Projection).y_scores;
                    for i in 0..x.rows {
                        for k in 0..2 {
                            let back: f64 = (0..3).map(|a| u.get(i, a) * q.get(k, a)).sum();
                            assert!(
                                (back - (y.get(i, k) - model.y_mean[k]) / model.y_std[k]).abs()
                                    < 2e-11
                            );
                        }
                    }
                    // nonconsecutiveComponentsStillDeflateTheirPredecessors
                    let some = run(&[3, 1], YScoreMode::Deflated);
                    for i in 0..x.rows {
                        for (k, a) in [(0, 2), (1, 0)] {
                            assert_eq!(some.y_scores.get(i, k), own.y_scores.get(i, a));
                            assert_eq!(
                                some.residual_yss_before.get(i, k),
                                own.residual_yss_before.get(i, a)
                            );
                        }
                    }
                    for k in 0..2 {
                        assert_eq!(
                            some.response_loadings[2 * k..2 * k + 2],
                            [q.get(k, 2), q.get(k, 0)]
                        );
                    }
                }
                // rejectsResponseSizeMismatch
                for bad in [
                    Mat::new(40, 1, y.column(0)).unwrap(),
                    y.select_rows(&(0..39).collect::<Vec<_>>()),
                ] {
                    let e = pls2_inner_relations(&model, &x, &bad, &[], YScoreMode::Deflated)
                        .unwrap_err();
                    assert_eq!(e.id, "patworks:regression:ResponseSize");
                }
            }
        }
    }
}
