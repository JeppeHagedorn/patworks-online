//! The other `Algorithm`s of `patworks.regression.PLS` for one response:
//! IKPLS algorithm 2 ("ikpls2"), SIMPLS ("simpls", de Jong 1993) and
//! Direct-Scores PLS ("dspls", Andersson 2009).
//!
//! Port of `+patworks/+regression/+internal/fitSIMPLS.m` (with
//! `preparePLSBlocks.m` and `finalizePLSState.m`) for q = 1, and of
//! `fitIKPLS.m` algorithm 2 through [`crate::pls2::Pls2`]. Every algorithm
//! returns a [`Pls`], so prediction, transform, the outlier statistics, VIP,
//! selectivity ratio and the inner relations read it as they read the
//! default IKPLS algorithm 1 ([`Pls::fit`], unchanged).
//!
//! Score scale, as PATworks documents it: "ikpls1" and "ikpls2" leave the
//! scores unnormalised (`T'T` diagonal); "simpls" and "dspls" return
//! orthonormal scores (`T'T = I`), rotations scaled like the scores, and X
//! and Y loadings scaled inversely. Coefficients, predictions, Q, Hotelling
//! T² and VIP do not depend on the scale. For one response all four give the
//! same model in exact arithmetic; `x_weights` are the unit NIPALS weights
//! for every algorithm (for SIMPLS the directions `r_a` orthonormalised in
//! order, sign `w'r > 0`).
//!
//! SIMPLS (q = 1), with `s_1 = X'y`: `r_a = s_a / ||s_a||`; `t_a = X r_a`,
//! re-orthogonalised against the earlier scores twice (classical
//! Gram-Schmidt, "twice is enough"), with the same updates to `r_a`;
//! `t_a` and `r_a` divided by `||t_a||`; `p_a = X't_a`, `q_a = y't_a`;
//! `v_a = p_a` orthogonalised (twice) against `v_1..v_{a-1}` and normalised
//! (skipped when `p_a` lies in their span to round-off), `s <- s - v (v's)`
//! twice. DSPLS keeps the IKPLS rotation `r_a = w_a - R (P'w_a)` and deflates
//! `s <- s - p_a q_a`. The stopping rules are those of IKPLS. The explained
//! variance ratios of SIMPLS and DSPLS are `(||p_a||^2 / n) / total` (and
//! `q_a^2 / n` for y), with `total` the summed population variance of the
//! centred (scaled) block, as `orthonormalVarianceRatio` in fitSIMPLS.m.

use crate::error::{Error, Result};
use crate::matrix::{dot, norm, Mat};
use crate::pls::Pls;
use crate::pls2::{Algorithm, Pls2, Pls2Options};

/// PATworks' `Algorithm` option of PLS.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PlsAlgorithm {
    /// 1 or "ikpls1" (default): [`Pls::fit`].
    #[default]
    Ikpls1,
    /// 2 or "ikpls2": forms X'X once.
    Ikpls2,
    /// "simpls" (de Jong 1993).
    Simpls,
    /// "dspls" (Direct-Scores PLS, Andersson 2009).
    Dspls,
}

impl PlsAlgorithm {
    /// The text form of `parsePLSAlgorithm` in PLS.m: "ikpls1", "ikpls2",
    /// "simpls" or "dspls" in any case, nothing else (no trimming; the
    /// string "1" is refused there too, since only the numbers 1 and 2 are
    /// accepted: see [`PlsAlgorithm::from_number`]).
    pub fn parse(value: &str) -> Result<Self> {
        match value.to_ascii_lowercase().as_str() {
            "ikpls1" => Ok(Self::Ikpls1),
            "ikpls2" => Ok(Self::Ikpls2),
            "simpls" => Ok(Self::Simpls),
            "dspls" => Ok(Self::Dspls),
            _ => Err(invalid_algorithm()),
        }
    }

    /// The numeric form of `parsePLSAlgorithm`: 1 or 2.
    pub fn from_number(value: f64) -> Result<Self> {
        if value == 1.0 {
            Ok(Self::Ikpls1)
        } else if value == 2.0 {
            Ok(Self::Ikpls2)
        } else {
            Err(invalid_algorithm())
        }
    }

    /// The option text.
    pub fn name(self) -> &'static str {
        match self {
            Self::Ikpls1 => "ikpls1",
            Self::Ikpls2 => "ikpls2",
            Self::Simpls => "simpls",
            Self::Dspls => "dspls",
        }
    }
}

fn invalid_algorithm() -> Error {
    Error::new(
        "patworks:regression:InvalidAlgorithm",
        "Algorithm must be 1 (\"ikpls1\"), 2 (\"ikpls2\"), \"simpls\", or \"dspls\".",
    )
}

/// Fit a one-response PLS with any of PATworks' four algorithms.
/// `PlsAlgorithm::Ikpls1` is exactly [`Pls::fit`].
pub fn fit_pls(
    x: &Mat,
    y: &[f64],
    num_components: usize,
    scale: bool,
    algorithm: PlsAlgorithm,
) -> Result<Pls> {
    match algorithm {
        PlsAlgorithm::Ikpls1 => Pls::fit(x, y, num_components, scale),
        PlsAlgorithm::Ikpls2 => {
            check_inputs(x, y, num_components)?;
            let yy = Mat::new(y.len(), 1, y.to_vec())?;
            let model = Pls2::fit(
                x,
                &yy,
                &Pls2Options {
                    num_components,
                    scale,
                    algorithm: Algorithm::Ikpls2,
                },
            )?;
            Ok(from_pls2(model))
        }
        PlsAlgorithm::Simpls | PlsAlgorithm::Dspls => {
            check_inputs(x, y, num_components)?;
            Ok(fit_orthonormal(
                x,
                y,
                num_components,
                scale,
                algorithm == PlsAlgorithm::Simpls,
            ))
        }
    }
}

/// The checks of `Pls::fit`, with its identifiers and messages.
fn check_inputs(x: &Mat, y: &[f64], count: usize) -> Result<()> {
    let (n, p) = (x.rows, x.cols);
    if y.len() != n {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            format!(
                "Responses must have one value per sample: {n} rows, {} responses.",
                y.len()
            ),
        ));
    }
    if n < 2 {
        return Err(Error::new(
            "patworks:regression:TooFewSamples",
            "PLS regression requires at least two calibration samples.",
        ));
    }
    if count < 1 || count > n.min(p) {
        return Err(Error::new(
            "patworks:regression:TooManyComponents",
            format!(
                "NumComponents must be between 1 and min(samples, features) = {}.",
                n.min(p)
            ),
        ));
    }
    if !x.is_finite() || !y.iter().all(|v| v.is_finite()) {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra and responses must be finite (no NaN or Inf).",
        ));
    }
    Ok(())
}

/// A one-response `Pls2` as a `Pls` (every field carried over).
fn from_pls2(m: Pls2) -> Pls {
    let count = m.num_components;
    let p = m.x_mean.len();
    let mut component_coefficients = Mat::zeros(count, p);
    for (a, b) in m.component_coefficients.iter().enumerate() {
        component_coefficients.row_mut(a).copy_from_slice(&b.data);
    }
    Pls {
        num_components: count,
        scale: m.scale,
        x_mean: m.x_mean,
        x_std: m.x_std,
        y_mean: m.y_mean[0],
        y_std: m.y_std[0],
        x_scores: m.x_scores,
        x_weights: m.x_weights,
        x_loadings: m.x_loadings,
        x_rotations: m.x_rotations,
        y_loadings: m.y_loadings.data,
        component_coefficients,
        coef: m.coef.data,
        intercept: m.intercept[0],
        explained_x_variance_ratio: m.explained_x_variance_ratio,
        explained_y_variance_ratio: m.explained_y_variance_ratio,
        max_stable_components: m.max_stable_components,
    }
}

fn xt_times(x: &Mat, v: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; x.cols];
    for i in 0..x.rows {
        let scale = v[i];
        for (o, value) in out.iter_mut().zip(x.row(i)) {
            *o += scale * value;
        }
    }
    out
}

/// `a <- a - b * c` elementwise.
fn axpy(a: &mut [f64], c: f64, b: &[f64]) {
    for (x, y) in a.iter_mut().zip(b) {
        *x -= c * y;
    }
}

/// fitSIMPLS.m for q = 1: `simpls` true for "simpls", false for "dspls".
fn fit_orthonormal(x: &Mat, y: &[f64], count: usize, scale: bool, simpls: bool) -> Pls {
    let (n, p) = (x.rows, x.cols);
    let eps = f64::EPSILON;

    // preparePLSBlocks: centre, optionally autoscale (std with n - 1).
    let x_mean = x.column_means();
    let y_mean = y.iter().sum::<f64>() / n as f64;
    let mut x_std = vec![1.0; p];
    let mut y_std = 1.0;
    if scale {
        let denom = (n - 1) as f64;
        let mut ss = vec![0.0; p];
        for i in 0..n {
            for ((s, v), m) in ss.iter_mut().zip(x.row(i)).zip(&x_mean) {
                *s += (v - m) * (v - m);
            }
        }
        for (sd, s) in x_std.iter_mut().zip(&ss) {
            let value = (s / denom).sqrt();
            *sd = if value <= eps { 1.0 } else { value };
        }
        let value = (y.iter().map(|v| (v - y_mean) * (v - y_mean)).sum::<f64>() / denom).sqrt();
        y_std = if value <= eps { 1.0 } else { value };
    }
    let mut xc = Mat::zeros(n, p);
    for i in 0..n {
        let source = x.row(i);
        let target = xc.row_mut(i);
        for j in 0..p {
            target[j] = (source[j] - x_mean[j]) / x_std[j];
        }
    }
    let yc: Vec<f64> = y.iter().map(|v| (v - y_mean) / y_std).collect();

    let mut cross = xt_times(&xc, &yc);
    let cross_norm = norm(&cross);
    let initial_norm =
        cross_norm.max(4.0 * (n as f64).sqrt() * norm(&xc.data) * (y_mean / y_std).abs());

    let mut weights: Vec<Vec<f64>> = Vec::with_capacity(count);
    let mut loadings: Vec<Vec<f64>> = Vec::with_capacity(count);
    let mut rotations: Vec<Vec<f64>> = Vec::with_capacity(count);
    let mut scores: Vec<Vec<f64>> = Vec::with_capacity(count);
    let mut y_loadings: Vec<f64> = Vec::with_capacity(count);
    let mut basis: Vec<Vec<f64>> = Vec::new(); // SIMPLS's v_a (those kept)
    let mut coefficients = vec![0.0; p];
    let mut component_coefficients = Mat::zeros(count, p);
    let mut stable = count;
    let mut largest_score_norm = 0.0f64;

    for a in 0..count {
        // dominantDirection for one response.
        let s_norm = norm(&cross);
        if s_norm <= eps * initial_norm {
            stable = a;
            break;
        }
        let unit: Vec<f64> = cross.iter().map(|v| v / s_norm).collect();

        let mut rot = unit.clone();
        if !simpls && a > 0 {
            // r = w - R (P'w)
            let projections: Vec<f64> = loadings.iter().map(|l| dot(l, &unit)).collect();
            for (rj, c) in rotations.iter().zip(&projections) {
                axpy(&mut rot, *c, rj);
            }
        }

        let mut t: Vec<f64> = (0..n).map(|i| dot(xc.row(i), &rot)).collect();
        if a > 0 {
            let proj1: Vec<f64> = scores.iter().map(|s| dot(s, &t)).collect();
            if proj1.iter().any(|v| v.abs() > 0.0) {
                for ((s, r), c) in scores.iter().zip(&rotations).zip(&proj1) {
                    axpy(&mut t, *c, s);
                    axpy(&mut rot, *c, r);
                }
                let proj2: Vec<f64> = scores.iter().map(|s| dot(s, &t)).collect();
                for ((s, r), c) in scores.iter().zip(&rotations).zip(&proj2) {
                    axpy(&mut t, *c, s);
                    axpy(&mut rot, *c, r);
                }
            }
        }

        let t_norm = norm(&t);
        largest_score_norm = largest_score_norm.max(t_norm * t_norm);
        if t_norm * t_norm <= eps * largest_score_norm {
            stable = a;
            break;
        }
        t.iter_mut().for_each(|v| *v /= t_norm);
        rot.iter_mut().for_each(|v| *v /= t_norm);
        let p_load = xt_times(&xc, &t);
        let q_load = dot(&yc, &t);

        let weight = if simpls {
            let mut w = rot.clone();
            if a > 0 {
                for _ in 0..2 {
                    let c: Vec<f64> = weights.iter().map(|wb| dot(wb, &w)).collect();
                    for (wb, cb) in weights.iter().zip(&c) {
                        axpy(&mut w, *cb, wb);
                    }
                }
            }
            let w_norm = norm(&w);
            w.iter_mut().for_each(|v| *v /= w_norm);
            if dot(&w, &rot) < 0.0 {
                w.iter_mut().for_each(|v| *v = -*v);
            }
            w
        } else {
            unit
        };

        if simpls {
            let mut v = p_load.clone();
            if a > 0 {
                for _ in 0..2 {
                    let c: Vec<f64> = basis.iter().map(|vb| dot(vb, &v)).collect();
                    for (vb, cb) in basis.iter().zip(&c) {
                        axpy(&mut v, *cb, vb);
                    }
                }
            }
            let v_norm = norm(&v);
            if v_norm > eps * norm(&p_load).max(1.0) {
                v.iter_mut().for_each(|e| *e /= v_norm);
                for _ in 0..2 {
                    let c = dot(&v, &cross);
                    axpy(&mut cross, c, &v);
                }
                basis.push(v);
            } else {
                // MATLAB keeps a zero column in V: it changes no later projection.
            }
        } else {
            axpy(&mut cross, q_load, &p_load);
        }

        for (b, r) in coefficients.iter_mut().zip(&rot) {
            *b += r * q_load;
        }
        component_coefficients.row_mut(a).copy_from_slice(&coefficients);

        weights.push(weight);
        loadings.push(p_load);
        rotations.push(rot);
        scores.push(t);
        y_loadings.push(q_load);
    }

    if stable < count && stable > 0 {
        let last = component_coefficients.row(stable - 1).to_vec();
        for a in stable..count {
            component_coefficients.row_mut(a).copy_from_slice(&last);
        }
    }

    let explained_x = orthonormal_variance_ratio(&xc.data, n, p, &loadings, stable, count);
    let q_columns: Vec<Vec<f64>> = y_loadings.iter().map(|q| vec![*q]).collect();
    let explained_y = orthonormal_variance_ratio(&yc, n, 1, &q_columns, stable, count);

    let coef: Vec<f64> = if scale {
        coefficients
            .iter()
            .zip(&x_std)
            .map(|(b, sd)| (b / sd) * y_std)
            .collect()
    } else {
        coefficients
    };
    let intercept = y_mean - dot(&x_mean, &coef);

    let pad = |columns: &mut Vec<Vec<f64>>, length: usize| {
        while columns.len() < count {
            columns.push(vec![0.0; length]);
        }
    };
    pad(&mut weights, p);
    pad(&mut loadings, p);
    pad(&mut rotations, p);
    pad(&mut scores, n);
    y_loadings.resize(count, 0.0);

    Pls {
        num_components: count,
        scale,
        x_mean,
        x_std,
        y_mean,
        y_std,
        x_scores: Mat::from_columns(n, &scores),
        x_weights: Mat::from_columns(p, &weights),
        x_loadings: Mat::from_columns(p, &loadings),
        x_rotations: Mat::from_columns(p, &rotations),
        y_loadings,
        component_coefficients,
        coef,
        intercept,
        explained_x_variance_ratio: explained_x,
        explained_y_variance_ratio: explained_y,
        max_stable_components: stable,
    }
}

/// `orthonormalVarianceRatio` of fitSIMPLS.m: the block's summed population
/// variance (`var(block, 1, 1)`) and `(||l_a||^2 / n) / total` per LV.
fn orthonormal_variance_ratio(
    block: &[f64],
    n: usize,
    width: usize,
    loadings: &[Vec<f64>],
    stable: usize,
    count: usize,
) -> Vec<f64> {
    let nf = n as f64;
    let mut total = 0.0;
    for j in 0..width {
        let mean = (0..n).map(|i| block[i * width + j]).sum::<f64>() / nf;
        total += (0..n)
            .map(|i| {
                let d = block[i * width + j] - mean;
                d * d
            })
            .sum::<f64>()
            / nf;
    }
    if stable == 0 || total == 0.0 {
        return vec![0.0 / total; count];
    }
    let mut ratios = vec![0.0; count];
    for a in 0..stable {
        ratios[a] = (dot(&loadings[a], &loadings[a]) / nf) / total;
    }
    ratios
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data() -> (Mat, Vec<f64>) {
        let (n, p) = (14, 9);
        let mut x = Vec::new();
        let mut y = Vec::new();
        for i in 0..n {
            let fi = i as f64;
            for j in 0..p {
                let fj = j as f64;
                x.push((0.7 * fi + 0.3 * fj).sin() + 0.1 * (fi * fj * 0.37).cos() + 0.05 * fj);
            }
            y.push(2.0 * (0.7 * fi).sin() - 0.4 * (fi * 0.21).cos() + 0.01 * fi);
        }
        (Mat::new(n, p, x).unwrap(), y)
    }

    #[test]
    fn every_algorithm_gives_the_same_predictions_and_weights() {
        let (x, y) = data();
        for scale in [false, true] {
            let base = Pls::fit(&x, &y, 4, scale).unwrap();
            for algorithm in [PlsAlgorithm::Ikpls2, PlsAlgorithm::Simpls, PlsAlgorithm::Dspls] {
                let m = fit_pls(&x, &y, 4, scale, algorithm).unwrap();
                for (a, b) in m.coef.iter().zip(&base.coef) {
                    assert!((a - b).abs() < 1e-9 * (1.0 + b.abs()), "{algorithm:?} coef");
                }
                for (a, b) in m.x_weights.data.iter().zip(&base.x_weights.data) {
                    assert!((a - b).abs() < 1e-9, "{algorithm:?} weights");
                }
                for (a, b) in m
                    .explained_x_variance_ratio
                    .iter()
                    .zip(&base.explained_x_variance_ratio)
                {
                    assert!((a - b).abs() < 1e-10, "{algorithm:?} explained X");
                }
                assert_eq!(m.max_stable_components, 4);
            }
        }
    }

    #[test]
    fn simpls_and_dspls_scores_are_orthonormal() {
        let (x, y) = data();
        for algorithm in [PlsAlgorithm::Simpls, PlsAlgorithm::Dspls] {
            let m = fit_pls(&x, &y, 5, false, algorithm).unwrap();
            for a in 0..5 {
                for b in 0..5 {
                    let g = dot(&m.x_scores.column(a), &m.x_scores.column(b));
                    let expected = if a == b { 1.0 } else { 0.0 };
                    assert!((g - expected).abs() < 1e-12);
                }
            }
            // T = Xc R
            let t = m.transform(&x).unwrap();
            for (a, b) in t.data.iter().zip(&m.x_scores.data) {
                assert!((a - b).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn ikpls1_is_the_default_fit_and_names_parse() {
        let (x, y) = data();
        let a = fit_pls(&x, &y, 3, false, PlsAlgorithm::Ikpls1).unwrap();
        let b = Pls::fit(&x, &y, 3, false).unwrap();
        assert_eq!(a.coef, b.coef);
        assert_eq!(PlsAlgorithm::parse("SIMPLS").unwrap(), PlsAlgorithm::Simpls);
        assert_eq!(PlsAlgorithm::parse("IKPLS2").unwrap(), PlsAlgorithm::Ikpls2);
        assert_eq!(PlsAlgorithm::from_number(2.0).unwrap(), PlsAlgorithm::Ikpls2);
        assert_eq!(PlsAlgorithm::from_number(1.0).unwrap(), PlsAlgorithm::Ikpls1);
        // PLS.m:785-805 takes only the numbers 1 and 2 and the four names:
        // the strings "1"/"2", padded names and other numbers are refused.
        for text in ["nipals", "1", "2", " simpls", "dspls "] {
            assert_eq!(
                PlsAlgorithm::parse(text).unwrap_err().id,
                "patworks:regression:InvalidAlgorithm",
                "{text:?}"
            );
        }
        for number in [0.0, 3.0, 1.5, f64::NAN] {
            assert_eq!(
                PlsAlgorithm::from_number(number).unwrap_err().id,
                "patworks:regression:InvalidAlgorithm"
            );
        }
    }

    #[test]
    fn constant_response_extracts_nothing() {
        let (x, _) = data();
        let y = vec![3.0; x.rows];
        for algorithm in [PlsAlgorithm::Simpls, PlsAlgorithm::Dspls] {
            let m = fit_pls(&x, &y, 2, false, algorithm).unwrap();
            assert_eq!(m.max_stable_components, 0);
            assert!(m.explained_y_variance_ratio.iter().all(|v| v.is_nan()));
        }
    }
}
