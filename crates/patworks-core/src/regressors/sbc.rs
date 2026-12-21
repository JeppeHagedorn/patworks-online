//! `patworks.regression.SBC`: science-based calibration (Marbach 2005).
//!
//! From noise spectra (in which the analyte does not vary) and the analyte's
//! response per unit concentration g, the regression vector is
//! `b = S^+ g / (g' S^+ g)` with S the noise covariance, so that `g' b = 1`
//! while noise directions are suppressed. S comes from a thin SVD of the
//! centred (optionally scaled) noise spectra divided by their largest
//! absolute value; its directions above `max(n, p) eps(max s)` form the
//! span, of which `num_noise_components` (0 = all) are kept. A ridge
//! `regularization * trace(S) / p` is added; with all components and a
//! ridge, the part of g outside the noise span counts with `1 / ridge`
//! ("full-space-ridge"), otherwise the pseudo-inverse on the kept span is
//! used ("retained-span-pseudoinverse").

use super::linalg::{column_means, column_scales};
use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, norm, Mat};
use crate::svd::svd_econ;

#[derive(Clone, Debug, PartialEq)]
pub struct SbcOptions {
    /// Response per unit concentration, one value per variable (required).
    pub analyte_spectrum: Vec<f64>,
    /// 0: all numerically stable directions.
    pub num_noise_components: usize,
    pub regularization: f64,
    pub center: bool,
    pub scale: bool,
    pub concentration_offset: f64,
}

impl Default for SbcOptions {
    fn default() -> Self {
        SbcOptions {
            analyte_spectrum: vec![],
            num_noise_components: 0,
            regularization: 0.0,
            center: true,
            scale: false,
            concentration_offset: 0.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Sbc {
    pub options: SbcOptions,
    pub noise_mean: Vec<f64>,
    pub x_scale: Vec<f64>,
    /// Regression vector in original units.
    pub coef: Vec<f64>,
    pub intercept: f64,
    /// `g' coef`, 1 by construction.
    pub unit_response: f64,
    pub sensitivity: f64,
    pub noise_variance: f64,
    pub noise_standard_deviation: f64,
    /// p x retained noise directions.
    pub noise_loadings: Mat,
    /// Noise covariance eigenvalues (units of the scaled spectra squared).
    pub noise_eigenvalues: Vec<f64>,
    pub scaled_noise_eigenvalues: Vec<f64>,
    pub noise_scale: f64,
    pub num_noise_components_fitted: usize,
    pub noise_rank: usize,
    pub explained_noise_variance_fraction: f64,
    pub condition_number: f64,
    /// "full-space-ridge" or "retained-span-pseudoinverse".
    pub covariance_mode: &'static str,
    pub num_samples: usize,
}

impl Sbc {
    /// Fit on noise spectra only (no responses).
    pub fn fit(x: &Mat, options: &SbcOptions) -> Result<Sbc> {
        if !(options.regularization.is_finite() && options.regularization >= 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonnegative",
                "Regularization must be a finite number of at least 0.",
            ));
        }
        if !options.concentration_offset.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "ConcentrationOffset must be finite.",
            ));
        }
        if !options.analyte_spectrum.iter().all(|v| v.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "AnalyteSpectrum must be finite.",
            ));
        }
        let (n, p) = (x.rows, x.cols);
        if n < 2 {
            return Err(Error::new(
                "patworks:regression:NoiseSamples",
                "At least two noise spectra are required.",
            ));
        }
        let g = &options.analyte_spectrum;
        if g.len() != p || g.iter().all(|v| *v == 0.0) {
            return Err(Error::new(
                "patworks:regression:AnalyteSpectrum",
                "Supply one nonzero finite analyte response per input variable.",
            ));
        }
        let noise_mean = if options.center {
            column_means(x)
        } else {
            vec![0.0; p]
        };
        let x_scale = if options.scale {
            column_scales(x, &column_means(x))
        } else {
            vec![1.0; p]
        };
        let mut z = x.clone();
        for i in 0..n {
            for ((v, m), s) in z.row_mut(i).iter_mut().zip(&noise_mean).zip(&x_scale) {
                *v = (*v - m) / s;
            }
        }
        let amplitude =
            z.data.iter().fold(
                0.0f64,
                |m, v| if v.is_nan() { f64::NAN } else { m.max(v.abs()) },
            );
        if !amplitude.is_finite() || amplitude == 0.0 {
            return Err(Error::new(
                "patworks:regression:NoiseRank",
                "Noise covariance must contain finite nonzero variation.",
            ));
        }
        let mut normalized = z;
        for v in &mut normalized.data {
            *v /= amplitude;
        }
        let svd = svd_econ(&normalized);
        let top = svd.s.first().copied().unwrap_or(0.0);
        let threshold = n.max(p) as f64 * spacing(top);
        let rank = svd.s.iter().filter(|s| **s > threshold).count();
        if rank == 0 {
            return Err(Error::new(
                "patworks:regression:NoiseRank",
                "Noise covariance has no stable directions.",
            ));
        }
        let eigenvalues: Vec<f64> = svd.s[..rank]
            .iter()
            .map(|s| s * s / (n - 1) as f64)
            .collect();
        let retained = if options.num_noise_components > 0 {
            rank.min(options.num_noise_components)
        } else {
            rank
        };
        let basis: Vec<Vec<f64>> = (0..retained).map(|k| svd.v.column(k)).collect();
        let g_scaled: Vec<f64> = g.iter().zip(&x_scale).map(|(v, s)| v / s).collect();
        let g_amplitude = g_scaled.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let unit_signal: Vec<f64> = g_scaled.iter().map(|v| v / g_amplitude).collect();
        let ridge = options.regularization * eigenvalues.iter().sum::<f64>() / p as f64;
        let projected: Vec<f64> = basis.iter().map(|b| dot(b, &unit_signal)).collect();
        let proj_tol = n.max(p) as f64 * f64::EPSILON * norm(&unit_signal);
        let mut raw = vec![0.0; p];
        let mode;
        if options.num_noise_components == 0 && ridge > 0.0 {
            for (k, b) in basis.iter().enumerate() {
                let f = projected[k] / (eigenvalues[k] + ridge);
                for (r, v) in raw.iter_mut().zip(b) {
                    *r += v * f;
                }
            }
            if retained < p {
                let mut remainder = unit_signal.clone();
                for (k, b) in basis.iter().enumerate() {
                    for (r, v) in remainder.iter_mut().zip(b) {
                        *r -= v * projected[k];
                    }
                }
                if norm(&remainder) <= proj_tol {
                    remainder.iter_mut().for_each(|v| *v = 0.0);
                }
                for (r, v) in raw.iter_mut().zip(&remainder) {
                    *r += v / ridge;
                }
            }
            mode = "full-space-ridge";
        } else {
            if norm(&projected) <= proj_tol {
                return Err(Error::new(
                    "patworks:regression:UnidentifiableSignal",
                    "Analyte response has no stable projection in the retained noise covariance span.",
                ));
            }
            for (k, b) in basis.iter().enumerate() {
                let f = projected[k] / (eigenvalues[k] + ridge);
                for (r, v) in raw.iter_mut().zip(b) {
                    *r += v * f;
                }
            }
            mode = "retained-span-pseudoinverse";
        }
        let denominator = dot(&unit_signal, &raw);
        if !denominator.is_finite() || denominator <= 0.0 {
            return Err(Error::new(
                "patworks:regression:UnidentifiableSignal",
                "The retained covariance cannot normalize the analyte response.",
            ));
        }
        let scaled_coefficient: Vec<f64> = raw
            .iter()
            .map(|v| (v / denominator) / g_amplitude)
            .collect();
        let coef: Vec<f64> = scaled_coefficient
            .iter()
            .zip(&x_scale)
            .map(|(v, s)| v / s)
            .collect();
        if !coef.iter().all(|v| v.is_finite()) {
            return Err(Error::new(
                "patworks:regression:CalibrationRange",
                "Calibration coefficients exceed numeric range.",
            ));
        }
        let intercept = options.concentration_offset - dot(&noise_mean, &coef);
        let unit_response = dot(g, &coef);
        let sensitivity = 1.0 / norm(&coef);
        let projected_noise: Vec<f64> = (0..n)
            .map(|i| dot(normalized.row(i), &scaled_coefficient))
            .collect();
        let noise_standard_deviation = norm(&projected_noise) / ((n - 1) as f64).sqrt() * amplitude;
        let mut minimum = eigenvalues[retained - 1] + ridge;
        if options.num_noise_components == 0 && retained < p && ridge > 0.0 {
            minimum = ridge;
        }
        Ok(Sbc {
            options: options.clone(),
            noise_mean,
            x_scale,
            coef,
            intercept,
            unit_response,
            sensitivity,
            noise_variance: noise_standard_deviation * noise_standard_deviation,
            noise_standard_deviation,
            noise_loadings: Mat::from_columns(p, &basis),
            noise_eigenvalues: eigenvalues
                .iter()
                .map(|e| e * amplitude * amplitude)
                .collect(),
            explained_noise_variance_fraction: eigenvalues[..retained].iter().sum::<f64>()
                / eigenvalues.iter().sum::<f64>(),
            condition_number: (eigenvalues[0] + ridge) / minimum,
            scaled_noise_eigenvalues: eigenvalues,
            noise_scale: amplitude,
            num_noise_components_fitted: retained,
            noise_rank: rank,
            covariance_mode: mode,
            num_samples: n,
        })
    }

    /// Concentrations: `(X - NoiseMean) * coef + ConcentrationOffset`.
    pub fn predict(&self, x: &Mat) -> Result<Vec<f64>> {
        if x.cols != self.coef.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                "Input width differs from the calibrated noise block.",
            ));
        }
        Ok((0..x.rows)
            .map(|i| {
                x.row(i)
                    .iter()
                    .zip(&self.noise_mean)
                    .zip(&self.coef)
                    .map(|((v, m), b)| (v - m) * b)
                    .sum::<f64>()
                    + self.options.concentration_offset
            })
            .collect())
    }
}
