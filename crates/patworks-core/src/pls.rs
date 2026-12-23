//! PLS1 regression by Improved Kernel PLS, algorithm 1.
//!
//! Port of `patworks.regression.PLS` with `Algorithm=1` ("ikpls1", the
//! PATworks default) for one response, i.e. of
//! `+patworks/+regression/+internal/fitIKPLS.m`, `preparePLSBlocks.m` and
//! `finalizePLSState.m`. PATworks adapted that kernel from IKPLS 6.1.2 by
//! Ole-Christian Galbo Engstrøm (Apache License 2.0); see
//! `third_party/NOTICE.md` and `third_party/IKPLS_LICENSE.txt`.
//!
//! The recurrence (Dayal & MacGregor 1997), per component `a`:
//!
//! 1. `w_a = s / ||s||` with `s = (X'y)_a` of the deflated data;
//! 2. `r_a = w_a - sum_{j<a} (p_j' w_a) r_j`, so that `t_a = X r_a` on the
//!    *undeflated* X;
//! 3. `t_a = X r_a`, `tt = t_a' t_a`, `p_a = X' t_a / tt`;
//! 4. `q_a = ||s|| / tt`;
//! 5. `s <- s - p_a q_a tt` (only X'y is deflated, never X or y);
//! 6. `b_a = b_{a-1} + r_a q_a`.
//!
//! Scores are *not* normalised (PATworks "Score scale"): `T'T` is diagonal
//! and the scores carry the units of X.
//!
//! Stopping rule, as in PATworks: a component is refused when `||s||` is
//! below `eps * S0`, `S0 = max(||X'y||, 4 sqrt(n) ||X||_F |mean(y)/std(y)|)`,
//! or when `t't` is below `eps` times the largest so far. The number
//! extracted is [`Pls::max_stable_components`]; later scores, weights and
//! loadings are zero and later coefficients repeat the last stable fit.
//!
//! Elsewhere: several responses and algorithm 2 ([`crate::pls2`]), SIMPLS
//! ([`crate::pls_algorithms`]), missing values ([`crate::pls_missing`]). Not
//! ported: single precision.

use crate::agreement;
use crate::error::{Error, Result};
use crate::matrix::{dot, norm, Mat};

#[derive(Clone, Debug)]
pub struct Pls {
    pub num_components: usize,
    pub scale: bool,
    /// Training column means of X.
    pub x_mean: Vec<f64>,
    /// Training column standard deviations (n - 1) of X, or ones.
    pub x_std: Vec<f64>,
    pub y_mean: f64,
    pub y_std: f64,
    /// n x A calibration scores (orthogonal, unnormalised).
    pub x_scores: Mat,
    /// p x A unit-norm weights.
    pub x_weights: Mat,
    /// p x A loadings.
    pub x_loadings: Mat,
    /// p x A rotations, `T = Xc * R`.
    pub x_rotations: Mat,
    /// A response loadings.
    pub y_loadings: Vec<f64>,
    /// A x p coefficients in the centred (scaled) space; row `a` uses `a + 1` LVs.
    pub component_coefficients: Mat,
    /// p coefficients in original units, all components.
    pub coef: Vec<f64>,
    /// `y = x . coef + intercept`.
    pub intercept: f64,
    pub explained_x_variance_ratio: Vec<f64>,
    pub explained_y_variance_ratio: Vec<f64>,
    /// Components extracted before a stopping rule fired.
    pub max_stable_components: usize,
}

impl Pls {
    /// Fit `num_components` latent variables of `y` on `x`.
    ///
    /// `scale = false` mean-centres only (the PATworks default for spectra);
    /// `scale = true` also divides X and y by their standard deviations.
    pub fn fit(x: &Mat, y: &[f64], num_components: usize, scale: bool) -> Result<Self> {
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
        if num_components < 1 || num_components > n.min(p) {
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
        // MATLAB's norm(X'y) neither overflows nor underflows; the plain one
        // below would for responses beyond about 1e±154. Unscaled PLS is
        // linear in y, so there it is fitted to y times an exact power of two.
        let k = agreement::exponent(agreement::max_abs(y));
        if !scale && k.abs() > 256 {
            let down = agreement::Factor::new(-k);
            let y: Vec<f64> = y.iter().map(|v| down.of(*v)).collect();
            let mut model = Self::fit(x, &y, num_components, scale)?;
            let up = agreement::Factor::new(k);
            let restored = [&mut model.y_mean, &mut model.intercept];
            for v in restored
                .into_iter()
                .chain(&mut model.y_loadings)
                .chain(&mut model.component_coefficients.data)
                .chain(&mut model.coef)
            {
                *v = up.of(*v);
            }
            return Ok(model);
        }
        let count = num_components;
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

        // s = X'y of the centred data; only this vector is deflated.
        let mut cross = xt_times(&xc, &yc);
        let cross_norm = norm(&cross);
        let initial_norm =
            cross_norm.max(4.0 * (n as f64).sqrt() * norm(&xc.data) * (y_mean / y_std).abs());

        let mut weights: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut loadings: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut rotations: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut scores: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut hx_all: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut y_loadings: Vec<f64> = Vec::with_capacity(count);
        let mut coefficients = vec![0.0; p];
        let mut component_coefficients = Mat::zeros(count, p);
        let mut stable = count;
        let mut largest_score_norm = 0.0f64;

        for component in 0..count {
            // Step 1: PLS1 weight, the normalised cross-covariance.
            let weight_norm = norm(&cross);
            if weight_norm <= eps * initial_norm {
                stable = component;
                break;
            }
            let weight: Vec<f64> = cross.iter().map(|v| v / weight_norm).collect();

            // Step 2: rotation on the undeflated X (makes R'P = I).
            let mut rotation = weight.clone();
            for j in 0..component {
                let projection = dot(&loadings[j], &weight);
                for (r, rj) in rotation.iter_mut().zip(&rotations[j]) {
                    *r -= projection * rj;
                }
            }

            // Step 3: score and its squared norm.
            let score: Vec<f64> = (0..n).map(|i| dot(xc.row(i), &rotation)).collect();
            let score_norm = dot(&score, &score);
            largest_score_norm = largest_score_norm.max(score_norm);
            if score_norm <= eps * largest_score_norm {
                stable = component;
                break;
            }
            let hx = xt_times(&xc, &score);
            let loading: Vec<f64> = hx.iter().map(|v| v / score_norm).collect();

            // Step 4: response loading; r'(X'y)_a equals w'(X'y)_a = ||s||.
            let response_loading = weight_norm / score_norm;

            // Step 5: deflate X'y. Step 6: accumulate coefficients.
            for (s, l) in cross.iter_mut().zip(&loading) {
                *s -= (l * response_loading) * score_norm;
            }
            for (b, r) in coefficients.iter_mut().zip(&rotation) {
                *b += r * response_loading;
            }
            component_coefficients
                .row_mut(component)
                .copy_from_slice(&coefficients);

            weights.push(weight);
            loadings.push(loading);
            rotations.push(rotation);
            scores.push(score);
            hx_all.push(hx);
            y_loadings.push(response_loading);
        }

        // finalizePLSState: later coefficient rows repeat the last stable fit.
        if stable < count && stable > 0 {
            let last = component_coefficients.row(stable - 1).to_vec();
            for a in stable..count {
                component_coefficients.row_mut(a).copy_from_slice(&last);
            }
        }

        let explained_x =
            explained_variance_ratio(&xc.data, n, p, &scores, &loadings, &hx_all, stable, count);
        let hy: Vec<Vec<f64>> = scores.iter().map(|t| vec![dot(&yc, t)]).collect();
        let q_columns: Vec<Vec<f64>> = y_loadings.iter().map(|q| vec![*q]).collect();
        let explained_y =
            explained_variance_ratio(&yc, n, 1, &scores, &q_columns, &hy, stable, count);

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

        Ok(Self {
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
        })
    }

    fn check_features(&self, x: &Mat) -> Result<()> {
        if x.cols != self.x_mean.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.x_mean.len(),
                    x.cols
                ),
            ));
        }
        Ok(())
    }

    fn scaled_row(&self, row: &[f64], buffer: &mut [f64]) {
        for j in 0..row.len() {
            buffer[j] = (row[j] - self.x_mean[j]) / self.x_std[j];
        }
    }

    /// Predicted responses with all fitted components.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        self.predict_with(x, self.num_components)
    }

    /// Predicted responses with the leading `components` latent variables.
    pub fn predict_with(&self, x: &Mat, components: usize) -> Result<Vec<f64>> {
        self.check_features(x)?;
        if components < 1 || components > self.num_components {
            return Err(Error::new(
                "patworks:regression:ComponentCount",
                format!("Choose between 1 and {} components.", self.num_components),
            ));
        }
        let coefficients = self.component_coefficients.row(components - 1);
        let mut buffer = vec![0.0; x.cols];
        Ok((0..x.rows)
            .map(|i| {
                self.scaled_row(x.row(i), &mut buffer);
                dot(&buffer, coefficients) * self.y_std + self.y_mean
            })
            .collect())
    }

    /// A x n predictions: row `a` uses the leading `a + 1` latent variables.
    pub fn predict_all_components(&self, x: &Mat) -> Result<Mat> {
        self.check_features(x)?;
        let mut out = Mat::zeros(self.num_components, x.rows);
        let mut buffer = vec![0.0; x.cols];
        for i in 0..x.rows {
            self.scaled_row(x.row(i), &mut buffer);
            for a in 0..self.num_components {
                out.data[a * x.rows + i] =
                    dot(&buffer, self.component_coefficients.row(a)) * self.y_std + self.y_mean;
            }
        }
        Ok(out)
    }

    /// n x A scores of new samples, `((X - mean) / std) * R`.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        self.check_features(x)?;
        let count = self.num_components;
        let rotations: Vec<Vec<f64>> = (0..count).map(|a| self.x_rotations.column(a)).collect();
        let mut out = Mat::zeros(x.rows, count);
        let mut buffer = vec![0.0; x.cols];
        for i in 0..x.rows {
            self.scaled_row(x.row(i), &mut buffer);
            for a in 0..count {
                out.data[i * count + a] = dot(&buffer, &rotations[a]);
            }
        }
        Ok(out)
    }

    /// Coefficients in original units for the leading `components` LVs.
    pub fn coef_with(&self, components: usize) -> Vec<f64> {
        self.component_coefficients
            .row(components - 1)
            .iter()
            .zip(&self.x_std)
            .map(|(b, sd)| (b / sd) * self.y_std)
            .collect()
    }
}

/// `X' * v` for row-major X.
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

/// Explained variance per component in O(A) from scores and loadings, without
/// deflating the n-by-p block. Port of `explainedVarianceRatio` in
/// `fitIKPLS.m`: with `E_a = E_{a-1} - t_a l_a'`,
/// `||E_a||^2 = ||E_{a-1}||^2 - (2 t_a' E_{a-1} l_a - (t_a't_a)(l_a'l_a))` and
/// `t_a' E_{a-1} l_a = c_a' l_a - sum_{j<a} (t_a't_j)(l_j'l_a)`, `c_a = block' t_a`.
/// The variance also subtracts the squared column means of the residual.
#[allow(clippy::too_many_arguments)]
fn explained_variance_ratio(
    block: &[f64],
    n: usize,
    width: usize,
    scores: &[Vec<f64>],
    loadings: &[Vec<f64>],
    cross_block: &[Vec<f64>],
    stable: usize,
    count: usize,
) -> Vec<f64> {
    let nf = n as f64;
    let mut col_sum = vec![0.0; width];
    for i in 0..n {
        for (s, v) in col_sum.iter_mut().zip(&block[i * width..(i + 1) * width]) {
            *s += v;
        }
    }
    let sum_squares = dot(block, block);
    let total = (sum_squares - dot(&col_sum, &col_sum) / nf) / nf;
    let mut ratios = vec![0.0 / total; count];
    if stable == 0 || total == 0.0 {
        return ratios;
    }
    for r in ratios.iter_mut() {
        *r = 0.0;
    }

    let mut frob_after = sum_squares;
    let mut running_sum = col_sum;
    let mut previous = total;
    for a in 0..stable {
        let mut cross_term = dot(&cross_block[a], &loadings[a]);
        for j in 0..a {
            cross_term -= dot(&scores[a], &scores[j]) * dot(&loadings[j], &loadings[a]);
        }
        let delta =
            2.0 * cross_term - dot(&scores[a], &scores[a]) * dot(&loadings[a], &loadings[a]);
        frob_after -= delta;
        let score_sum: f64 = scores[a].iter().sum();
        for (s, l) in running_sum.iter_mut().zip(&loadings[a]) {
            *s -= score_sum * l;
        }
        let var_after = (frob_after - dot(&running_sum, &running_sum) / nf) / nf;
        ratios[a] = (previous - var_after) / total;
        previous = var_after;
    }
    ratios
}

#[cfg(test)]
mod tests {
    use super::*;

    fn toy() -> (Mat, Vec<f64>) {
        // 8 samples, 5 variables, y a noisy combination.
        let data = vec![
            1.0, 2.0, 0.5, 3.1, 0.2, //
            2.1, 1.9, 0.7, 2.9, 0.4, //
            2.9, 2.2, 0.4, 3.3, 0.1, //
            4.2, 1.8, 0.9, 2.7, 0.5, //
            5.0, 2.4, 0.3, 3.0, 0.3, //
            6.1, 1.7, 0.8, 3.4, 0.6, //
            6.8, 2.3, 0.6, 2.8, 0.2, //
            8.2, 2.0, 0.2, 3.2, 0.7,
        ];
        let x = Mat::new(8, 5, data).unwrap();
        let y: Vec<f64> = (0..8)
            .map(|i| {
                let r = x.row(i);
                1.5 * r[0] - 0.7 * r[2] + 0.3 * r[3] + 0.05 * (i as f64).sin()
            })
            .collect();
        (x, y)
    }

    #[test]
    fn scores_are_orthogonal_and_rotations_invert_loadings() {
        let (x, y) = toy();
        let model = Pls::fit(&x, &y, 4, false).unwrap();
        assert_eq!(model.max_stable_components, 4);
        for a in 0..4 {
            for b in 0..4 {
                let ta = model.x_scores.column(a);
                let tb = model.x_scores.column(b);
                if a != b {
                    assert!(dot(&ta, &tb).abs() < 1e-10, "T'T not diagonal");
                }
                let rp = dot(&model.x_rotations.column(a), &model.x_loadings.column(b));
                let expected = if a == b { 1.0 } else { 0.0 };
                assert!((rp - expected).abs() < 1e-10, "R'P != I");
            }
            assert!((norm(&model.x_weights.column(a)) - 1.0).abs() < 1e-14);
        }
    }

    #[test]
    fn full_rank_pls_equals_least_squares() {
        let (x, y) = toy();
        let model = Pls::fit(&x, &y, 5, false).unwrap();
        // With p components (p < n) PLS is OLS: residuals orthogonal to X.
        let fitted = model.predict(&x).unwrap();
        let residual: Vec<f64> = y.iter().zip(&fitted).map(|(a, b)| a - b).collect();
        for j in 0..5 {
            let centred: Vec<f64> = x.column(j).iter().map(|v| v - model.x_mean[j]).collect();
            assert!(dot(&centred, &residual).abs() < 1e-9);
        }
        assert!(residual.iter().sum::<f64>().abs() < 1e-10);
    }

    #[test]
    fn predictions_agree_between_paths() {
        let (x, y) = toy();
        for scale in [false, true] {
            let model = Pls::fit(&x, &y, 3, scale).unwrap();
            let all = model.predict_all_components(&x).unwrap();
            let direct = model.predict(&x).unwrap();
            let via_coef: Vec<f64> = (0..x.rows)
                .map(|i| dot(x.row(i), &model.coef) + model.intercept)
                .collect();
            let scores = model.transform(&x).unwrap();
            for i in 0..x.rows {
                assert!((all.get(2, i) - direct[i]).abs() < 1e-12);
                assert!((via_coef[i] - direct[i]).abs() < 1e-11);
                let from_scores: f64 = (0..3)
                    .map(|a| scores.get(i, a) * model.y_loadings[a])
                    .sum::<f64>()
                    * model.y_std
                    + model.y_mean;
                assert!((from_scores - direct[i]).abs() < 1e-11);
                for a in 0..3 {
                    assert!((scores.get(i, a) - model.x_scores.get(i, a)).abs() < 1e-11);
                }
            }
            assert_eq!(model.coef_with(3), model.coef);
        }
    }

    #[test]
    fn explained_variance_matches_explicit_deflation() {
        let (x, y) = toy();
        let model = Pls::fit(&x, &y, 4, false).unwrap();
        let n = x.rows;
        let mut e = Mat::zeros(n, x.cols);
        for i in 0..n {
            for j in 0..x.cols {
                e.data[i * x.cols + j] = x.get(i, j) - model.x_mean[j];
            }
        }
        let total = dot(&e.data, &e.data);
        let mut previous = total;
        for a in 0..4 {
            let t = model.x_scores.column(a);
            let p = model.x_loadings.column(a);
            for i in 0..n {
                for j in 0..x.cols {
                    e.data[i * x.cols + j] -= t[i] * p[j];
                }
            }
            let now = dot(&e.data, &e.data);
            assert!(((previous - now) / total - model.explained_x_variance_ratio[a]).abs() < 1e-12);
            previous = now;
        }
        assert!(model.explained_y_variance_ratio.iter().sum::<f64>() <= 1.0 + 1e-12);
    }

    #[test]
    fn rank_deficiency_stops_early_and_repeats_coefficients() {
        // Column 2 = 2 * column 1 and y depends on them only: one component.
        let x = Mat::new(
            5,
            2,
            vec![1.0, 2.0, 2.0, 4.0, 3.0, 6.0, 5.0, 10.0, 8.0, 16.0],
        )
        .unwrap();
        let y = [1.1, 2.3, 2.9, 5.2, 7.9];
        let model = Pls::fit(&x, &y, 2, false).unwrap();
        assert_eq!(model.max_stable_components, 1);
        assert_eq!(
            model.component_coefficients.row(0),
            model.component_coefficients.row(1)
        );
        assert!(model.x_scores.column(1).iter().all(|v| *v == 0.0));
    }

    #[test]
    fn constant_response_extracts_nothing() {
        let (x, _) = toy();
        let model = Pls::fit(&x, &[3.0; 8], 2, false).unwrap();
        assert_eq!(model.max_stable_components, 0);
        assert!(model
            .predict(&x)
            .unwrap()
            .iter()
            .all(|v| (*v - 3.0).abs() < 1e-15));
    }

    #[test]
    fn argument_errors_use_patworks_ids() {
        let (x, y) = toy();
        assert_eq!(
            Pls::fit(&x, &y, 6, false).unwrap_err().id,
            "patworks:regression:TooManyComponents"
        );
        assert_eq!(
            Pls::fit(&x, &y[..7], 2, false).unwrap_err().id,
            "patworks:regression:ResponseSize"
        );
        let model = Pls::fit(&x, &y, 2, false).unwrap();
        let narrow = x.select_columns(0, 4);
        assert_eq!(
            model.predict(&narrow).unwrap_err().id,
            "patworks:estimator:FeatureMismatch"
        );
    }

    #[test]
    fn extreme_response_units_scale_the_fit_exactly() {
        let x = Mat::new(
            6,
            3,
            (0..18).map(|i| (f64::from(i) * 1.7).sin() + 0.1 * f64::from(i % 5)).collect(),
        )
        .unwrap();
        let y: Vec<f64> = (0..6).map(|i| 3.0 + (f64::from(i) * 0.9).cos()).collect();
        let base = Pls::fit(&x, &y, 2, false).unwrap();
        for k in [-565, -200, 200, 531] {
            let s = 2f64.powi(k);
            let scaled: Vec<f64> = y.iter().map(|v| v * s).collect();
            let model = Pls::fit(&x, &scaled, 2, false).unwrap();
            assert_eq!(model.max_stable_components, 2);
            assert_eq!(model.x_scores.data, base.x_scores.data);
            for (a, b) in model.coef.iter().zip(&base.coef) {
                assert_eq!(*a, b * s);
            }
            for (a, b) in model.predict(&x).unwrap().iter().zip(base.predict(&x).unwrap()) {
                assert_eq!(*a, b * s);
            }
        }
    }
}
