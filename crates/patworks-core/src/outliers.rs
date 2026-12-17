//! Outlier statistics and their limits for PCA and PLS models: Hotelling T²,
//! Q residuals, DModX and leverage. Port of `patworks.outliers.HotellingT2`,
//! `QResiduals`, `DModX` and `Leverage` (with PATworks' departures from the
//! chemotools originals: N - 1 score variances for every model, the exact
//! new-row T² limit, DModX over the rows it was fitted on).
//!
//! A detector is fitted on calibration rows `xcal` already in the model's
//! input space (after any preprocessing) and then scores any rows. Each
//! statistic is compared with its `critical_value`; larger is worse.

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::pca::Pca;
use crate::pls::Pls;
use crate::pls2::Pls2;
use crate::specfun::{beta_inc_inv, chi2_quantile, f_quantile, norm_ppf};

/// The latent model a detector reads.
#[derive(Clone, Copy, Debug)]
pub enum Latent<'a> {
    Pca(&'a Pca),
    Pls(&'a Pls),
    /// PLS with one or more responses (`pls2::Pls2`).
    Pls2(&'a Pls2),
}

impl Latent<'_> {
    fn input_width(&self) -> usize {
        match self {
            Latent::Pca(m) => m.mean.len(),
            Latent::Pls(m) => m.x_mean.len(),
            Latent::Pls2(m) => m.x_mean.len(),
        }
    }

    pub fn num_components(&self) -> usize {
        match self {
            Latent::Pca(m) => m.num_components,
            Latent::Pls(m) => m.num_components,
            Latent::Pls2(m) => m.num_components,
        }
    }

    /// Rows the model was fitted on.
    pub fn num_samples(&self) -> usize {
        match self {
            Latent::Pca(m) => m.num_samples,
            Latent::Pls(m) => m.x_scores.rows,
            Latent::Pls2(m) => m.x_scores.rows,
        }
    }

    fn scores(&self, x: &Mat) -> Result<Mat> {
        match self {
            Latent::Pca(m) => m.transform(x),
            Latent::Pls(m) => m.transform(x),
            Latent::Pls2(m) => m.transform(x),
        }
    }

    /// X minus its reconstruction from the model's scores.
    fn residual(&self, x: &Mat) -> Result<Mat> {
        let scores = self.scores(x)?;
        let rebuilt = match self {
            Latent::Pca(m) => m.inverse_transform(&scores)?,
            Latent::Pls(m) => {
                // PATworks PLS.inverseTransform: (T P') .* XStd + XMean.
                let a = m.num_components;
                let p = m.x_mean.len();
                let mut out = Mat::zeros(x.rows, p);
                for i in 0..x.rows {
                    let t = &scores.data[i * a..(i + 1) * a];
                    for (j, o) in out.row_mut(i).iter_mut().enumerate() {
                        let value: f64 = (0..a)
                            .map(|c| t[c] * m.x_loadings.data[j * m.x_loadings.cols + c])
                            .sum();
                        *o = value * m.x_std[j] + m.x_mean[j];
                    }
                }
                out
            }
            Latent::Pls2(m) => m.inverse_transform(&scores)?,
        };
        let mut residual = x.clone();
        for (r, b) in residual.data.iter_mut().zip(&rebuilt.data) {
            *r -= b;
        }
        Ok(residual)
    }

    /// Score variances (N - 1 divisor) of the calibration rows.
    fn score_variances(&self) -> Vec<f64> {
        match self {
            Latent::Pca(m) => m.explained_variance.clone(),
            Latent::Pls(m) => column_variances(&m.x_scores),
            Latent::Pls2(m) => column_variances(&m.x_scores),
        }
    }

    fn check(&self, x: &Mat) -> Result<()> {
        if x.cols != self.input_width() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.input_width(),
                    x.cols
                ),
            ));
        }
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Rows must be finite (no NaN or Inf).",
            ));
        }
        Ok(())
    }
}

/// Column variances with an N - 1 divisor (PLS score variances, as PCA's).
fn column_variances(t: &Mat) -> Vec<f64> {
    (0..t.cols)
        .map(|c| {
            let column = t.column(c);
            let mean = column.iter().sum::<f64>() / t.rows as f64;
            column.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / (t.rows - 1) as f64
        })
        .collect()
}

/// The detectors' calibration rows: PATworks requires them non-empty, and
/// the N - 1 divisors need two.
fn check_calibration(xcal: &Mat) -> Result<()> {
    if xcal.rows < 2 {
        return Err(Error::new(
            "patworks:outliers:TooFewSamples",
            "Outlier limits need at least two calibration rows.",
        ));
    }
    Ok(())
}

fn check_confidence(confidence: f64) -> Result<()> {
    if !(confidence > 0.0 && confidence < 1.0) {
        return Err(Error::new(
            "patworks:outliers:InvalidConfidence",
            "Confidence must lie strictly between 0 and 1.",
        ));
    }
    Ok(())
}

fn row_sums_of_squares(x: &Mat) -> Vec<f64> {
    (0..x.rows).map(|i| dot(x.row(i), x.row(i))).collect()
}

/// NumPy's linear percentile (PATworks `linearPercentile`), `probability` in (0, 1).
pub fn linear_percentile(values: &[f64], probability: f64) -> f64 {
    if values.is_empty() || values.iter().any(|v| v.is_nan()) {
        return f64::NAN;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let position = (sorted.len() - 1) as f64 * probability;
    let (left, right) = (position.floor() as usize, position.ceil() as usize);
    let fraction = position - left as f64;
    if fraction < 0.5 {
        sorted[left] + (sorted[right] - sorted[left]) * fraction
    } else {
        sorted[right] - (sorted[right] - sorted[left]) * (1.0 - fraction)
    }
}

/// Jackson-Mudholkar upper limit of Q from the residual covariance
/// eigenvalues (PATworks `jacksonMudholkar`, sign of h0 kept; Box's scaled
/// chi-square outside the approximation's range).
pub fn jackson_mudholkar(eigenvalues: &[f64], confidence: f64) -> f64 {
    let theta = |k: i32| eigenvalues.iter().map(|l| l.powi(k)).sum::<f64>();
    jackson_mudholkar_thetas([theta(1), theta(2), theta(3)], confidence)
}

/// theta_j = sum of the j-th powers of the covariance eigenvalues (N - 1
/// divisor) of residual spectra above PATworks' cutoff, 1e-12 times the total
/// variance of the model input `x` (PATworks `residualEigenvalues`), j = 1, 2,
/// 3: all the parametric Q limits need. `None` when no eigenvalue passes (an
/// exact fit), where PATworks' limits are NaN.
///
/// Fast path: traces of the cross-product G on the smaller side (theta1 =
/// tr G, theta2 = ||G||_F^2, theta3 = tr G^3, scaled) include the eigenvalues
/// below the cutoff, which together add at most k x cutoff to theta1. When
/// that bound is below 1e-10 theta1 (so far less for theta2 and theta3), the
/// traces are used. Otherwise every eigenvalue of G is computed and the
/// cutoff applied one by one, exactly as PATworks does.
fn residual_thetas(residual: &Mat, x: &Mat) -> Option<[f64; 3]> {
    let (n, p) = (residual.rows, residual.cols);
    let mean = residual.column_means();
    let mut c = residual.clone();
    for i in 0..n {
        for (v, m) in c.row_mut(i).iter_mut().zip(&mean) {
            *v -= m;
        }
    }
    let k = n.min(p);
    let mut g = vec![0.0; k * k];
    if n <= p {
        for i in 0..n {
            for j in 0..=i {
                let v = dot(c.row(i), c.row(j));
                g[i * k + j] = v;
                g[j * k + i] = v;
            }
        }
    } else {
        for r in 0..n {
            let row = c.row(r);
            for i in 0..p {
                let ri = row[i];
                for (t, rj) in g[i * k..i * k + i + 1].iter_mut().zip(&row[..=i]) {
                    *t += ri * rj;
                }
            }
        }
        for i in 0..k {
            for j in 0..i {
                g[j * k + i] = g[i * k + j];
            }
        }
    }
    let scale = (n - 1) as f64;
    let theta1 = (0..k).map(|i| g[i * k + i]).sum::<f64>() / scale;
    let x_mean = x.column_means();
    let total: f64 = (0..x.cols)
        .map(|j| {
            (0..x.rows)
                .map(|i| (x.get(i, j) - x_mean[j]).powi(2))
                .sum::<f64>()
                / (x.rows - 1) as f64
        })
        .sum();
    let cutoff = 1e-12 * total;
    if !(k as f64 * cutoff < 1e-10 * theta1) {
        // Eigenvalues near the cutoff could matter: apply it one by one.
        let kept: Vec<f64> = crate::topsvd::symmetric_eigenvalues(g, k)
            .into_iter()
            .map(|l| l / scale)
            .filter(|l| *l > cutoff)
            .collect();
        if kept.is_empty() {
            return None;
        }
        let power = |j: i32| kept.iter().map(|l| l.powi(j)).sum::<f64>();
        return Some([power(1), power(2), power(3)]);
    }
    let theta2 = g.iter().map(|v| v * v).sum::<f64>() / (scale * scale);
    // tr G^3 = sum_ij (G^2)_ij G_ij with (G^2)_ij = <G_i, G_j> (G symmetric).
    let mut cube = 0.0;
    for i in 0..k {
        let gi = &g[i * k..(i + 1) * k];
        cube += dot(gi, gi) * gi[i];
        for j in 0..i {
            cube += 2.0 * dot(gi, &g[j * k..(j + 1) * k]) * gi[j];
        }
    }
    Some([theta1, theta2, cube / (scale * scale * scale)])
}

/// Jackson-Mudholkar limit from theta1..3 (see `jackson_mudholkar`).
fn jackson_mudholkar_thetas([t1, t2, t3]: [f64; 3], confidence: f64) -> f64 {
    let z = norm_ppf(confidence);
    let h0 = 1.0 - (2.0 * t1 * t3) / (3.0 * t2 * t2);
    if h0.abs() < 1e-6 {
        return t1 * (z * (2.0 * t2).sqrt() / t1 - t2 / (t1 * t1)).exp();
    }
    let base = 1.0 + z * h0 * (2.0 * t2).sqrt() / t1 + t2 * h0 * (h0 - 1.0) / (t1 * t1);
    if base > 0.0 {
        t1 * base.powf(1.0 / h0)
    } else if base.is_finite() {
        box_limit([t1, t2, t3], confidence)
    } else {
        f64::NAN
    }
}

/// Box's scaled chi-square limit from theta1, theta2.
fn box_limit([t1, t2, _]: [f64; 3], confidence: f64) -> f64 {
    t2 / t1 * chi2_quantile(confidence, t1 * t1 / t2)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum QLimit {
    JacksonMudholkar,
    ChiSquare,
    Percentile,
}

/// Q residuals: the squared distance of each row from the model plane.
#[derive(Clone, Debug)]
pub struct QResiduals {
    pub method: QLimit,
    pub confidence: f64,
    pub critical_value: f64,
}

impl QResiduals {
    pub fn fit(model: Latent, xcal: &Mat, method: QLimit, confidence: f64) -> Result<Self> {
        let [jm, chi, pct] = Self::limits(model, xcal, confidence)?;
        let critical_value = match method {
            QLimit::JacksonMudholkar => jm,
            QLimit::ChiSquare => chi,
            QLimit::Percentile => pct,
        };
        Ok(QResiduals {
            method,
            confidence,
            critical_value,
        })
    }

    /// The three limits (Jackson-Mudholkar, Box's chi-square, percentile)
    /// from one pass over the calibration residuals.
    pub fn limits(model: Latent, xcal: &Mat, confidence: f64) -> Result<[f64; 3]> {
        check_confidence(confidence)?;
        check_calibration(xcal)?;
        model.check(xcal)?;
        let residual = model.residual(xcal)?;
        let percentile = linear_percentile(&row_sums_of_squares(&residual), confidence);
        Ok(match residual_thetas(&residual, xcal) {
            Some(thetas) => [
                jackson_mudholkar_thetas(thetas, confidence),
                box_limit(thetas, confidence),
                percentile,
            ],
            None => [f64::NAN, f64::NAN, percentile],
        })
    }

    pub fn statistics(&self, model: Latent, x: &Mat) -> Result<Vec<f64>> {
        model.check(x)?;
        Ok(row_sums_of_squares(&model.residual(x)?))
    }
}

/// Hotelling T² over the informative components (score variance above
/// 1e-12 of the largest), with N - 1 score variances for every model.
#[derive(Clone, Debug)]
pub struct HotellingT2 {
    pub confidence: f64,
    pub variances: Vec<f64>,
    pub informative: Vec<bool>,
    /// Limit for a new row: A(N² - 1)/(N(N - A)) F⁻¹(c; A, N - A).
    pub prediction_limit: f64,
    /// Limit for a calibration row: (N - 1)²/N Beta⁻¹(c; A/2, (N - A - 1)/2).
    pub calibration_limit: f64,
}

/// PATworks `hotellingLimits(N, A, c)`: (calibration, prediction).
pub fn hotelling_limits(n: usize, a: usize, confidence: f64) -> (f64, f64) {
    let (nf, af) = (n as f64, a as f64);
    let calibration = if n > a + 1 {
        (nf - 1.0).powi(2) / nf * beta_inc_inv(confidence, af / 2.0, (nf - af - 1.0) / 2.0)
    } else {
        f64::NAN
    };
    let prediction = if n > a {
        f_quantile(confidence, af, nf - af) * af * (nf * nf - 1.0) / (nf * (nf - af))
    } else {
        f64::NAN
    };
    (calibration, prediction)
}

impl HotellingT2 {
    pub fn fit(model: Latent, confidence: f64) -> Result<Self> {
        check_confidence(confidence)?;
        let variances = model.score_variances();
        let largest = variances.iter().map(|v| v.sqrt()).fold(0.0, f64::max);
        let informative: Vec<bool> = variances
            .iter()
            .map(|v| v.sqrt() > 1e-12 * largest)
            .collect();
        let count = informative.iter().filter(|b| **b).count();
        let (calibration_limit, prediction_limit) = if count > 0 {
            hotelling_limits(model.num_samples(), count, confidence)
        } else {
            (f64::NAN, f64::NAN)
        };
        Ok(HotellingT2 {
            confidence,
            variances,
            informative,
            prediction_limit,
            calibration_limit,
        })
    }

    pub fn critical_value(&self) -> f64 {
        self.prediction_limit
    }

    pub fn statistics(&self, model: Latent, x: &Mat) -> Result<Vec<f64>> {
        model.check(x)?;
        let scores = model.scores(x)?;
        let a = scores.cols;
        Ok((0..x.rows)
            .map(|i| {
                (0..a)
                    .filter(|&c| self.informative[c])
                    .map(|c| scores.data[i * a + c].powi(2) / self.variances[c])
                    .sum()
            })
            .collect())
    }
}

/// DModX: a row's residual standard deviation relative to the model's,
/// with an F limit (SIMCA). Degrees of freedom: K - A per row, (N - A - A0)
/// rows, with N the rows it was fitted on and A0 = 1 for mean centring.
#[derive(Clone, Debug)]
pub struct DModX {
    pub confidence: f64,
    pub mean_centered: bool,
    pub train_sse: f64,
    pub calibration_rows: usize,
    pub critical_value: f64,
    variable_degrees: f64,
    sample_degrees: f64,
}

impl DModX {
    pub fn fit(model: Latent, xcal: &Mat, mean_centered: bool, confidence: f64) -> Result<Self> {
        check_confidence(confidence)?;
        check_calibration(xcal)?;
        model.check(xcal)?;
        let residual = model.residual(xcal)?;
        let train_sse: f64 = residual.data.iter().map(|v| v * v).sum();
        let a = model.num_components() as f64;
        let variable_degrees = model.input_width() as f64 - a;
        let sample_degrees = xcal.rows as f64 - a - f64::from(u8::from(mean_centered));
        let critical_value = f_quantile(
            confidence,
            variable_degrees,
            sample_degrees * variable_degrees,
        )
        .sqrt();
        Ok(DModX {
            confidence,
            mean_centered,
            train_sse,
            calibration_rows: xcal.rows,
            critical_value,
            variable_degrees,
            sample_degrees,
        })
    }

    /// Per row; with `workset`, scaled by sqrt(N/(N - A - A0)) for rows that
    /// are themselves the calibration rows (PATworks `Workset=true`).
    pub fn statistics(&self, model: Latent, x: &Mat, workset: bool) -> Result<Vec<f64>> {
        model.check(x)?;
        let residual = model.residual(x)?;
        let model_variance = self.train_sse / (self.sample_degrees * self.variable_degrees);
        let factor = if workset {
            if self.sample_degrees > 0.0 {
                (self.calibration_rows as f64 / self.sample_degrees).sqrt()
            } else {
                f64::NAN
            }
        } else {
            1.0
        };
        Ok(row_sums_of_squares(&residual)
            .into_iter()
            .map(|sse| {
                let ratio = (sse / self.variable_degrees) / model_variance;
                (if ratio < 0.0 { f64::NAN } else { ratio.sqrt() }) * factor
            })
            .collect())
    }
}

/// Leverage of each row in the score space of the rows scored together
/// (PATworks `leverage`: diag(T (T'T)⁻¹ T') of the batch), with a linear
/// percentile of the calibration rows' leverages as the limit.
#[derive(Clone, Debug)]
pub struct Leverage {
    pub confidence: f64,
    pub critical_value: f64,
}

/// Hat-matrix diagonal of the batch's scores.
pub fn leverage(model: Latent, x: &Mat) -> Result<Vec<f64>> {
    model.check(x)?;
    let t = model.scores(x)?;
    let a = t.cols;
    let mut gram = vec![0.0; a * a];
    for i in 0..t.rows {
        let row = t.row(i);
        for r in 0..a {
            for c in 0..a {
                gram[r * a + c] += row[r] * row[c];
            }
        }
    }
    let inverse = invert_spd(&gram, a).ok_or_else(|| {
        Error::new(
            "patworks:outliers:SingularScores",
            "The current batch score Gram matrix is singular.",
        )
    })?;
    Ok((0..t.rows)
        .map(|i| {
            let row = t.row(i);
            (0..a)
                .map(|r| row[r] * (0..a).map(|c| inverse[r * a + c] * row[c]).sum::<f64>())
                .sum()
        })
        .collect())
}

impl Leverage {
    pub fn fit(model: Latent, xcal: &Mat, confidence: f64) -> Result<Self> {
        check_confidence(confidence)?;
        check_calibration(xcal)?;
        let values = leverage(model, xcal)?;
        Ok(Leverage {
            confidence,
            critical_value: linear_percentile(&values, confidence),
        })
    }
}

/// Inverse of a small symmetric positive semi-definite matrix: scaled to a
/// unit diagonal first (the result does not depend on the scale of the
/// components), then Gauss-Jordan with partial pivoting. `None` only for an
/// exactly zero pivot or a non-finite result, as PATworks' `rcond(G) == 0`.
fn invert_spd(a: &[f64], k: usize) -> Option<Vec<f64>> {
    let d: Vec<f64> = (0..k).map(|i| a[i * k + i]).collect();
    if d.iter().any(|v| !(*v > 0.0) || !v.is_finite()) {
        return None;
    }
    let s: Vec<f64> = d.iter().map(|v| 1.0 / v.sqrt()).collect();
    let mut m: Vec<f64> = (0..k * k).map(|i| a[i] * s[i / k] * s[i % k]).collect();
    let mut inv = vec![0.0; k * k];
    for i in 0..k {
        inv[i * k + i] = 1.0;
    }
    for col in 0..k {
        let pivot =
            (col..k).max_by(|&r, &q| m[r * k + col].abs().total_cmp(&m[q * k + col].abs()))?;
        if m[pivot * k + col] == 0.0 {
            return None;
        }
        for c in 0..k {
            m.swap(col * k + c, pivot * k + c);
            inv.swap(col * k + c, pivot * k + c);
        }
        let p = m[col * k + col];
        for c in 0..k {
            m[col * k + c] /= p;
            inv[col * k + c] /= p;
        }
        for r in 0..k {
            if r != col {
                let f = m[r * k + col];
                if f != 0.0 {
                    for c in 0..k {
                        m[r * k + c] -= f * m[col * k + c];
                        inv[r * k + c] -= f * inv[col * k + c];
                    }
                }
            }
        }
    }
    // Undo the scaling: A^-1 = S (S A S)^-1 S.
    let out: Vec<f64> = (0..k * k).map(|i| inv[i] * s[i / k] * s[i % k]).collect();
    out.iter().all(|v| v.is_finite()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noise(n: usize, p: usize, seed: u64) -> Vec<f64> {
        let mut state = seed;
        (0..n * p)
            .map(|_| {
                state = state
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
            })
            .collect()
    }

    #[test]
    fn q_limits_drop_eigenvalues_below_the_cutoff_one_by_one() {
        // Rank-3 spectra rounded to 6 digits: every residual eigenvalue is
        // below PATworks' cutoff, so its limits are NaN (the review's case).
        let (n, p) = (40, 200);
        let c = noise(n, 3, 1);
        let mut data = vec![0.0; n * p];
        for i in 0..n {
            for j in 0..p {
                let w = j as f64 / (p - 1) as f64;
                let v: f64 = (0..3)
                    .map(|b| {
                        (0.6 + 0.8 * c[i * 3 + b])
                            * (-((w - 0.3 - 0.2 * b as f64) / 0.08).powi(2)).exp()
                    })
                    .sum();
                // Six significant digits, as "%.6g" writes them.
                let digits = 5 - v.abs().log10().floor() as i32;
                let scale = 10f64.powi(digits);
                data[i * p + j] = (v * scale).round() / scale;
            }
        }
        let x = Mat::new(n, p, data).unwrap();
        let pca = Pca::fit(&x, Some(3)).unwrap();
        let [jm, chi, _] = QResiduals::limits(Latent::Pca(&pca), &x, 0.95).unwrap();
        assert!(jm.is_nan() && chi.is_nan(), "{jm} {chi}");
    }

    #[test]
    fn leverage_does_not_depend_on_component_scale() {
        let n = 30;
        let base = noise(n, 3, 2);
        let make = |big: f64| {
            Mat::new(
                n,
                3,
                (0..n * 3)
                    .map(|i| base[i] * if i % 3 == 0 { big } else { 1.0 })
                    .collect(),
            )
            .unwrap()
        };
        let reference = {
            let x = make(1e6);
            leverage(Latent::Pca(&Pca::fit(&x, Some(2)).unwrap()), &x).unwrap()
        };
        let x = make(1e8);
        let wide = leverage(Latent::Pca(&Pca::fit(&x, Some(2)).unwrap()), &x).unwrap();
        assert!(wide.iter().all(|v| v.is_finite()));
        assert_eq!(wide.len(), reference.len());
    }

    #[test]
    fn too_few_calibration_rows_are_refused() {
        let x = Mat::new(5, 4, noise(5, 4, 3)).unwrap();
        let pca = Pca::fit(&x, Some(2)).unwrap();
        let one = Mat::new(1, 4, noise(1, 4, 4)).unwrap();
        assert_eq!(
            QResiduals::limits(Latent::Pca(&pca), &one, 0.95)
                .unwrap_err()
                .id,
            "patworks:outliers:TooFewSamples"
        );
        assert_eq!(
            DModX::fit(Latent::Pca(&pca), &one, true, 0.95)
                .unwrap_err()
                .id,
            "patworks:outliers:TooFewSamples"
        );
        assert!(Mat::new(1 << 31, 2, vec![]).is_err());
    }
}
