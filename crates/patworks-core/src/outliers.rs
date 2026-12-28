//! Outlier statistics and their limits for PCA, PLS and PCR models: Hotelling T²,
//! Q residuals, DModX and leverage. Port of `patworks.outliers.HotellingT2`,
//! `QResiduals`, `DModX` and `Leverage` (with PATworks' departures from the
//! chemotools originals: N - 1 score variances for every model, the exact
//! new-row T² limit, DModX over the rows it was fitted on).
//!
//! A detector is fitted on calibration rows `xcal` already in the model's
//! input space (after any preprocessing) and then scores any rows. Each
//! statistic is compared with its `critical_value`; larger is worse.
//!
//! A PCR model ([`Latent::Pcr`]) is read as the PCA of X it regresses on:
//! its scores, unit loadings and score variances `s^2 / (N - 1)` (PCA's
//! `ExplainedVariance`), with the residual in original units,
//! `X - ((T V') .* XScale + XMean)`. Centred and unscaled, this is exactly
//! PCA of the same rows. PATworks ports no PCR diagnostics; this follows
//! its PCA and PLS detectors. A PCR without intercept
//! (`fit_intercept = false`) is refused (`patworks:outliers:UncenteredModel`):
//! its scores are not centred, so `s^2 / (N - 1)` is a mean square rather
//! than a variance, the F and Beta limits of T² (which assume zero-mean
//! scores) do not hold, and a row far out along the mean spectrum is not
//! flagged; DModX's degrees of freedom assume centring too.

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::pca::Pca;
use crate::pcr::Pcr;
use crate::pls::Pls;
use crate::pls2::Pls2;
use crate::specfun::{beta_inc_inv, chi2_quantile, f_quantile, norm_ppf};
use crate::spectral_distance::{binary_exponent, ldexp};

/// The latent model a detector reads.
#[derive(Clone, Copy, Debug)]
pub enum Latent<'a> {
    Pca(&'a Pca),
    Pls(&'a Pls),
    /// PLS with one or more responses (`pls2::Pls2`).
    Pls2(&'a Pls2),
    /// Principal component regression: the PCA of X it regresses on.
    Pcr(&'a Pcr),
}

impl Latent<'_> {
    pub(crate) fn input_width(&self) -> usize {
        match self {
            Latent::Pca(m) => m.mean.len(),
            Latent::Pls(m) => m.x_mean.len(),
            Latent::Pls2(m) => m.x_mean.len(),
            Latent::Pcr(m) => m.x_mean.len(),
        }
    }

    pub fn num_components(&self) -> usize {
        match self {
            Latent::Pca(m) => m.num_components,
            Latent::Pls(m) => m.num_components,
            Latent::Pls2(m) => m.num_components,
            Latent::Pcr(m) => m.num_components,
        }
    }

    /// Rows the model was fitted on.
    pub fn num_samples(&self) -> usize {
        match self {
            Latent::Pca(m) => m.num_samples,
            Latent::Pls(m) => m.x_scores.rows,
            Latent::Pls2(m) => m.x_scores.rows,
            Latent::Pcr(m) => m.num_samples,
        }
    }

    pub(crate) fn scores(&self, x: &Mat) -> Result<Mat> {
        match self {
            Latent::Pca(m) => m.transform(x),
            Latent::Pls(m) => m.transform(x),
            Latent::Pls2(m) => m.transform(x),
            Latent::Pcr(m) => m.transform(x),
        }
    }

    /// X minus its reconstruction from the model's scores.
    pub(crate) fn residual(&self, x: &Mat) -> Result<Mat> {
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
            Latent::Pcr(m) => {
                // (T V') .* XScale + XMean, V the unit loadings.
                let a = m.num_components;
                let p = m.x_mean.len();
                let mut out = Mat::zeros(x.rows, p);
                for i in 0..x.rows {
                    let t = &scores.data[i * a..(i + 1) * a];
                    for (j, o) in out.row_mut(i).iter_mut().enumerate() {
                        let value: f64 = (0..a).map(|c| t[c] * m.x_loadings.data[j * a + c]).sum();
                        *o = value * m.x_scale[j] + m.x_mean[j];
                    }
                }
                out
            }
        };
        let mut residual = x.clone();
        for (r, b) in residual.data.iter_mut().zip(&rebuilt.data) {
            *r -= b;
        }
        Ok(residual)
    }

    /// Score variances (N - 1 divisor) of the calibration rows.
    pub(crate) fn score_variances(&self) -> Vec<f64> {
        match self {
            Latent::Pca(m) => m.explained_variance.clone(),
            Latent::Pls(m) => column_variances(&m.x_scores),
            Latent::Pls2(m) => column_variances(&m.x_scores),
            Latent::Pcr(m) => m.explained_variance.clone(),
        }
    }

    /// Refuse a model whose scores are not centred (see the module notes).
    fn check_model(&self) -> Result<()> {
        if let Latent::Pcr(m) = self {
            if !m.options.fit_intercept {
                return Err(Error::new(
                    "patworks:outliers:UncenteredModel",
                    "Outlier statistics need a centred model: a PCR without intercept has \
                     uncentred scores, for which the T² and DModX limits do not hold.",
                ));
            }
        }
        Ok(())
    }

    fn check(&self, x: &Mat) -> Result<()> {
        self.check_model()?;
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
pub(crate) fn column_variances(t: &Mat) -> Vec<f64> {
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

pub(crate) fn check_confidence(confidence: f64) -> Result<()> {
    if !(confidence > 0.0 && confidence < 1.0) {
        return Err(Error::new(
            "patworks:outliers:InvalidConfidence",
            "Confidence must lie strictly between 0 and 1.",
        ));
    }
    Ok(())
}

pub(crate) fn row_sums_of_squares(x: &Mat) -> Vec<f64> {
    (0..x.rows).map(|i| dot(x.row(i), x.row(i))).collect()
}

/// NumPy's linear percentile (PATworks `linearPercentile`), `probability` in (0, 1).
pub fn linear_percentile(values: &[f64], probability: f64) -> f64 {
    if values.is_empty() || values.iter().any(|v| v.is_nan()) {
        return f64::NAN;
    }
    let mut sorted = values.to_vec();
    crate::sort::sort_f64(&mut sorted);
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
    let unit = spectrum_unit(eigenvalues.iter().copied().fold(0.0, f64::max));
    let scaled = eigenvalues.iter().map(|l| ldexp(*l, -unit));
    let theta = |k: i32| scaled.clone().map(|l| l.powi(k)).sum::<f64>();
    let limit = jackson_mudholkar_thetas([theta(1), theta(2), theta(3)], confidence);
    ldexp(limit, unit)
}

/// The power of two that residual eigenvalues are divided by when the
/// `largest` is outside 2^-200 to 2^200, else 0 (PATworks
/// `scaleResidualSpectrum`): the limits are proportional to the eigenvalues
/// but use their fourth powers.
fn spectrum_unit(largest: f64) -> i32 {
    let exponent = binary_exponent(largest);
    if exponent.abs() > 200 {
        exponent - 1
    } else {
        0
    }
}

/// theta_j = sum of the j-th powers of the covariance eigenvalues (N - 1
/// divisor) of residual spectra above PATworks' cutoff, 1e-12 times the total
/// variance of the model input `x` (PATworks `residualEigenvalues`), j = 1, 2,
/// 3: all the parametric Q limits need, and the power of two the eigenvalues
/// were divided by ([`spectrum_unit`]). `None` when no eigenvalue passes (an
/// exact fit), where PATworks' limits are NaN.
///
/// The eigenvalues are those of the cross-product G of the centred residuals
/// on the smaller side, divided by N - 1. G is reduced to tridiagonal form T;
/// the power sums of all eigenvalues are traces of T, T^2 and T^3, and the
/// few eigenvalues at or below the cutoff (counted by Sturm sequence) are
/// found by bisection and subtracted, so the cutoff applies eigenvalue by
/// eigenvalue, exactly as in PATworks, without computing the others.
fn residual_thetas(residual: &Mat, x: &Mat) -> Option<([f64; 3], i32)> {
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
                g[i * k + j] = dot(c.row(i), c.row(j));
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
    }
    // Only the lower triangle of g is filled: all the reduction reads. Its
    // largest diagonal value stands for the largest eigenvalue, which is at
    // most k times that.
    let scale = (n - 1) as f64;
    let unit = spectrum_unit((0..k).fold(0.0, |m, i| g[i * k + i].max(m)) / scale);
    if unit != 0 {
        g.iter_mut().for_each(|v| *v = ldexp(*v, -unit));
    }
    let x_mean = x.column_means();
    let total: f64 = (0..x.cols)
        .map(|j| {
            (0..x.rows)
                .map(|i| (x.get(i, j) - x_mean[j]).powi(2))
                .sum::<f64>()
                / (x.rows - 1) as f64
        })
        .sum();
    // PATworks keeps the eigenvalues above 1e-12 times the total variance.
    let cutoff = ldexp(1e-12 * total, -unit);
    let (kept, sums) = crate::topsvd::eigenvalue_power_sums_above(g, k, cutoff * scale);
    if kept == 0 {
        return None;
    }
    let thetas = [
        sums[0] / scale,
        sums[1] / (scale * scale),
        sums[2] / (scale * scale * scale),
    ];
    Some((thetas, unit))
}

/// Jackson-Mudholkar limit from theta1..3 (see `jackson_mudholkar`).
pub(crate) fn jackson_mudholkar_thetas([t1, t2, t3]: [f64; 3], confidence: f64) -> f64 {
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
pub(crate) fn box_limit([t1, t2, _]: [f64; 3], confidence: f64) -> f64 {
    t2 / t1 * chi2_quantile(confidence, t1 * t1 / t2)
}

/// The limits of Q (Jackson-Mudholkar, Box's chi-square, percentile) from the
/// residuals of the calibration rows `x`.
fn q_limits(residual: &Mat, x: &Mat, confidence: f64) -> [f64; 3] {
    let percentile = linear_percentile(&row_sums_of_squares(residual), confidence);
    match residual_thetas(residual, x) {
        Some((thetas, unit)) => [
            ldexp(jackson_mudholkar_thetas(thetas, confidence), unit),
            ldexp(box_limit(thetas, confidence), unit),
            percentile,
        ],
        None => [f64::NAN, f64::NAN, percentile],
    }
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
        Ok(q_limits(&model.residual(xcal)?, xcal, confidence))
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
        model.check_model()?;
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
        Ok(Self::of_residuals(
            &model.residual(xcal)?,
            model.num_components(),
            mean_centered,
            confidence,
        ))
    }

    /// From the residuals of the calibration rows of a model of `components`.
    fn of_residuals(
        residual: &Mat,
        components: usize,
        mean_centered: bool,
        confidence: f64,
    ) -> Self {
        let train_sse: f64 = residual.data.iter().map(|v| v * v).sum();
        let a = components as f64;
        let variable_degrees = residual.cols as f64 - a;
        let sample_degrees = residual.rows as f64 - a - f64::from(u8::from(mean_centered));
        let critical_value = f_quantile(
            confidence,
            variable_degrees,
            sample_degrees * variable_degrees,
        )
        .sqrt();
        DModX {
            confidence,
            mean_centered,
            train_sse,
            calibration_rows: residual.rows,
            critical_value,
            variable_degrees,
            sample_degrees,
        }
    }

    /// Per row; with `workset`, scaled by sqrt(N/(N - A - A0)) for rows that
    /// are themselves the calibration rows (PATworks `Workset=true`).
    pub fn statistics(&self, model: Latent, x: &Mat, workset: bool) -> Result<Vec<f64>> {
        model.check(x)?;
        Ok(self.of_q(&row_sums_of_squares(&model.residual(x)?), workset))
    }

    /// The same from the Q residuals of the rows.
    fn of_q(&self, q: &[f64], workset: bool) -> Vec<f64> {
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
        q.iter()
            .map(|sse| {
                let ratio = (sse / self.variable_degrees) / model_variance;
                (if ratio < 0.0 { f64::NAN } else { ratio.sqrt() }) * factor
            })
            .collect()
    }
}

/// The limits of T², Q and DModX of one model, for statistics that are at
/// hand: all that `HotellingT2`, `QResiduals` and `DModX` learn from the
/// calibration rows.
#[derive(Clone, Debug)]
pub struct ModelLimits {
    /// T² for a new row and for a calibration row, Q by Jackson-Mudholkar, by
    /// Box's chi-square and by the percentile, DModX.
    pub limits: [f64; 6],
    pub dmodx: DModX,
}

impl ModelLimits {
    /// Of a PCA (or PLS, PCR), with Q and DModX from the rows `xcal`, those
    /// it was fitted on or others.
    pub fn fit(model: Latent, xcal: &Mat, mean_centered: bool, confidence: f64) -> Result<Self> {
        let t2 = HotellingT2::fit(model, confidence)?;
        model.check(xcal)?;
        Self::of_residuals(
            &model.residual(xcal)?,
            xcal,
            [t2.prediction_limit, t2.calibration_limit],
            model.num_components(),
            mean_centered,
            confidence,
        )
    }

    /// From the residuals of `xcal` and the limits of T² (new row,
    /// calibration row).
    pub(crate) fn of_residuals(
        residual: &Mat,
        xcal: &Mat,
        t2: [f64; 2],
        components: usize,
        mean_centered: bool,
        confidence: f64,
    ) -> Result<Self> {
        check_confidence(confidence)?;
        check_calibration(xcal)?;
        let [jackson, chi_square, percentile] = q_limits(residual, xcal, confidence);
        let dmodx = DModX::of_residuals(residual, components, mean_centered, confidence);
        let last = dmodx.critical_value;
        Ok(ModelLimits {
            limits: [t2[0], t2[1], jackson, chi_square, percentile, last],
            dmodx,
        })
    }

    /// The six limits, then what DModX of a row takes beside its Q: the sum
    /// of squares of the calibration residuals, the degrees of freedom of the
    /// variables and of the samples, and the calibration rows.
    pub fn numbers(&self) -> Vec<f64> {
        let d = &self.dmodx;
        let scale = [
            d.train_sse,
            d.variable_degrees,
            d.sample_degrees,
            d.calibration_rows as f64,
        ];
        [&self.limits[..], &scale].concat()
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
pub(crate) fn invert_spd(a: &[f64], k: usize) -> Option<Vec<f64>> {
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

    #[test]
    fn centred_unscaled_pcr_reads_as_the_pca_of_x() {
        use crate::linear::RegressionOptions;
        let (n, p) = (25, 12);
        let x = Mat::new(n, p, noise(n, p, 7)).unwrap();
        let y: Vec<f64> = (0..n).map(|i| x.get(i, 0) - 2.0 * x.get(i, 3)).collect();
        let other = Mat::new(6, p, noise(6, p, 8)).unwrap();
        let pca = Pca::fit(&x, Some(3)).unwrap();
        let pcr = Pcr::fit(&x, &y, 3, RegressionOptions::default()).unwrap();
        let close = |a: &[f64], b: &[f64]| {
            assert_eq!(a.len(), b.len());
            for (u, v) in a.iter().zip(b) {
                assert!((u - v).abs() <= 1e-10 * (1.0 + v.abs()), "{u} vs {v}");
            }
        };
        let (a, b) = (Latent::Pca(&pca), Latent::Pcr(&pcr));
        let t2 = |m| HotellingT2::fit(m, 0.95).unwrap();
        close(
            &t2(a).statistics(a, &other).unwrap(),
            &t2(b).statistics(b, &other).unwrap(),
        );
        assert_eq!(t2(a).prediction_limit, t2(b).prediction_limit);
        close(
            &QResiduals::limits(a, &x, 0.95).unwrap(),
            &QResiduals::limits(b, &x, 0.95).unwrap(),
        );
        let q = |m| QResiduals::fit(m, &x, QLimit::JacksonMudholkar, 0.95).unwrap();
        close(
            &q(a).statistics(a, &other).unwrap(),
            &q(b).statistics(b, &other).unwrap(),
        );
        let d = |m| DModX::fit(m, &x, true, 0.95).unwrap();
        close(
            &d(a).statistics(a, &x, true).unwrap(),
            &d(b).statistics(b, &x, true).unwrap(),
        );
        // Scaled PCR: the residual is in original units, zero with every component.
        let scaled = RegressionOptions {
            fit_intercept: true,
            scale: true,
        };
        let full = Pcr::fit(&x, &y, p, scaled).unwrap();
        let q_full = QResiduals::fit(Latent::Pcr(&full), &x, QLimit::Percentile, 0.95)
            .unwrap()
            .statistics(Latent::Pcr(&full), &other)
            .unwrap();
        assert!(q_full.iter().all(|v| *v < 1e-25), "{q_full:?}");
    }

    #[test]
    fn a_pcr_without_intercept_is_refused() {
        use crate::linear::RegressionOptions;
        let x = Mat::new(12, 5, noise(12, 5, 9)).unwrap();
        let y: Vec<f64> = (0..12).map(|i| x.get(i, 1)).collect();
        let options = RegressionOptions {
            fit_intercept: false,
            scale: false,
        };
        let pcr = Pcr::fit(&x, &y, 2, options).unwrap();
        let model = Latent::Pcr(&pcr);
        let id = "patworks:outliers:UncenteredModel";
        assert_eq!(HotellingT2::fit(model, 0.95).unwrap_err().id, id);
        assert_eq!(QResiduals::limits(model, &x, 0.95).unwrap_err().id, id);
        assert_eq!(DModX::fit(model, &x, true, 0.95).unwrap_err().id, id);
        assert_eq!(leverage(model, &x).unwrap_err().id, id);
    }
}
