//! Net analyte signal detection (`patworks.detection.fitNetAnalyteSignal`
//! and `applyNetAnalyteSignal`; Lorber 1986, Lorber, Faber and Kowalski
//! 1997, with the background spanned by blank spectra).
//!
//! The mean reference spectrum minus its projection on the leading K right
//! singular vectors of the uncentred blanks (projected twice, to
//! reorthogonalise a weak target in a strong background) is the net analyte
//! direction; its coefficients `net / ||net||^2` give a signal of 1 for the
//! mean reference. Optional evaluation blanks give the blank RMS of the
//! signal, and so a signal-to-error ratio.

use crate::error::{Error, Result};
use crate::influence::eps_of;
use crate::matrix::Mat;
use crate::svd::svd_econ;

fn invalid(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// A fitted net analyte signal model.
#[derive(Clone, Debug)]
pub struct NetAnalyteSignal {
    /// p x K orthonormal background basis.
    pub background_basis: Mat,
    pub background_rank: usize,
    pub background_numerical_rank: usize,
    pub reference_spectrum: Vec<f64>,
    pub net_reference_spectrum: Vec<f64>,
    /// signal = X * coefficients.
    pub coefficients: Vec<f64>,
    pub reference_net_fraction: f64,
    pub evaluation_blank_scores: Vec<f64>,
    /// NaN without evaluation blanks.
    pub blank_rms: f64,
    /// "no evaluation blanks", "blank error unresolved" or "available".
    pub status: &'static str,
}

fn norm(v: &[f64]) -> f64 {
    v.iter().map(|x| x * x).sum::<f64>().sqrt()
}

fn check_finite(x: &Mat, what: &str) -> Result<()> {
    if !x.is_finite() {
        return Err(invalid(
            "MATLAB:validators:mustBeFinite",
            format!("{what} must be finite (no NaN or Inf)."),
        ));
    }
    Ok(())
}

/// `x - (x B) B'` for one row and orthonormal columns B.
fn remove(x: &[f64], basis: &Mat) -> Vec<f64> {
    let k = basis.cols;
    let mut scores = vec![0.0; k];
    for (j, v) in x.iter().enumerate() {
        for (s, b) in scores.iter_mut().zip(basis.row(j)) {
            *s += v * b;
        }
    }
    x.iter()
        .enumerate()
        .map(|(j, v)| {
            v - scores
                .iter()
                .zip(basis.row(j))
                .map(|(s, b)| s * b)
                .sum::<f64>()
        })
        .collect()
}

impl NetAnalyteSignal {
    /// `fitNetAnalyteSignal(reference, background, EvaluationBlanks=...,
    /// NumBackgroundComponents=...)`; `components` None is the numerical
    /// rank of the background.
    pub fn fit(
        reference: &Mat,
        background: &Mat,
        evaluation_blanks: Option<&Mat>,
        components: Option<usize>,
    ) -> Result<NetAnalyteSignal> {
        check_finite(reference, "The reference spectra")?;
        check_finite(background, "The background spectra")?;
        if reference.rows == 0 || reference.cols == 0 {
            return Err(invalid(
                "MATLAB:validators:mustBeNonempty",
                "The reference spectra must not be empty.",
            ));
        }
        let width = reference.cols;
        if background.cols != width {
            return Err(invalid(
                "patworks:detection:NASWidth",
                "Reference and background spectra must share a spectral grid.",
            ));
        }
        let (singular, right) = if background.rows == 0 {
            (Vec::new(), Mat::zeros(width, 0))
        } else {
            let svd = svd_econ(background);
            (svd.s, svd.v)
        };
        let largest = singular.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let numerical_rank = if singular.is_empty() {
            0
        } else {
            let tolerance = background.rows.max(background.cols) as f64 * eps_of(largest);
            singular.iter().filter(|&&s| s > tolerance).count()
        };
        let count = match components {
            None => numerical_rank,
            Some(c) => {
                if c > numerical_rank {
                    return Err(invalid(
                        "patworks:detection:NASRank",
                        format!(
                            "Choose a scalar background rank between zero and {numerical_rank}."
                        ),
                    ));
                }
                c
            }
        };
        let mut basis = Mat::zeros(width, count);
        for j in 0..width {
            for c in 0..count {
                basis.data[j * count + c] = right.get(j, c);
            }
        }
        let target = reference.column_means();
        let net = remove(&remove(&target, &basis), &basis);
        let net_norm = norm(&net);
        let target_norm = norm(&target);
        if net_norm <= background.rows.max(background.cols) as f64 * eps_of(target_norm)
            || !net_norm.is_finite()
        {
            return Err(invalid(
                "patworks:detection:UnresolvedNAS",
                "The reference has no distinguishable net analyte direction.",
            ));
        }
        let coefficients: Vec<f64> = net.iter().map(|v| (v / net_norm) / net_norm).collect();
        if coefficients.iter().any(|v| !v.is_finite()) {
            return Err(invalid(
                "patworks:detection:UnresolvedNAS",
                "The signal scale exceeds numeric range. Rescale the spectra.",
            ));
        }
        let mut scores = Vec::new();
        let mut blank_rms = f64::NAN;
        let mut status = "no evaluation blanks";
        if let Some(blanks) = evaluation_blanks.filter(|b| b.rows > 0) {
            check_finite(blanks, "The evaluation blanks")?;
            if blanks.cols != width {
                return Err(invalid(
                    "patworks:detection:NASWidth",
                    "Evaluation blanks must have the same channels as the reference.",
                ));
            }
            scores = (0..blanks.rows)
                .map(|i| {
                    blanks
                        .row(i)
                        .iter()
                        .zip(&coefficients)
                        .map(|(a, b)| a * b)
                        .sum()
                })
                .collect();
            let rows = (blanks.rows as f64).sqrt();
            blank_rms = norm(&scores) / rows;
            let rms_input = norm(&blanks.data) / rows;
            let roundoff = width as f64 * f64::EPSILON * rms_input * norm(&coefficients);
            if !blank_rms.is_finite() || !roundoff.is_finite() {
                return Err(invalid(
                    "patworks:detection:NASRange",
                    "Blank scores exceed numeric range. Rescale the spectra.",
                ));
            } else if blank_rms <= roundoff {
                status = "blank error unresolved";
            } else {
                status = "available";
            }
        }
        Ok(NetAnalyteSignal {
            background_basis: basis,
            background_rank: count,
            background_numerical_rank: numerical_rank,
            reference_net_fraction: net_norm / target_norm,
            reference_spectrum: target,
            net_reference_spectrum: net,
            coefficients,
            evaluation_blank_scores: scores,
            blank_rms,
            status,
        })
    }

    /// `applyNetAnalyteSignal`: the signal of each row, its ratio to the
    /// blank RMS (NaN unless available) and, when asked, the net spectra.
    pub fn apply(&self, x: &Mat, net_spectra: bool) -> Result<(Vec<f64>, Vec<f64>, Option<Mat>)> {
        check_finite(x, "The spectra")?;
        if x.cols != self.coefficients.len() {
            return Err(invalid(
                "patworks:detection:NASWidth",
                "The number of channels must match the fitted model.",
            ));
        }
        let signal: Vec<f64> = (0..x.rows)
            .map(|i| {
                x.row(i)
                    .iter()
                    .zip(&self.coefficients)
                    .map(|(a, b)| a * b)
                    .sum()
            })
            .collect();
        if signal.iter().any(|v: &f64| !v.is_finite()) {
            return Err(invalid(
                "patworks:detection:NASRange",
                "Projected signals exceed numeric range.",
            ));
        }
        let ratio = signal
            .iter()
            .map(|s| {
                if self.status == "available" {
                    s / self.blank_rms
                } else {
                    f64::NAN
                }
            })
            .collect();
        let net = net_spectra.then(|| {
            let mut out = Mat::zeros(x.rows, x.cols);
            for i in 0..x.rows {
                out.row_mut(i)
                    .copy_from_slice(&remove(x.row(i), &self.background_basis));
            }
            out
        });
        Ok((signal, ratio, net))
    }
}
