//! `patworks.detection.spectralSimilarity`: the cosine of the angle between
//! every spectrum and every target spectrum.
//!
//! - SAM (spectral angle mapper; Kruse et al. 1993): the cosine as it is.
//! - GSAM: the cosine after whitening with the covariance S of background
//!   spectra (the clutter), `x' S⁻¹ t / √(x' S⁻¹ x · t' S⁻¹ t)`.
//! - ACE (adaptive cosine estimator; Kraut and Scharf 1999): GSAM with the
//!   mean of the clutter subtracted from both; signed, so its square is the
//!   published statistic.
//!
//! S is taken as `Σ (d_k/d_1 + ridge) v_k v_k' + ridge (I - V V')`, with d and
//! V its variances and directions: from the SVD of the clutter, no covariance
//! is formed. The scale of S cancels in a cosine. As in PATworks, the clutter
//! is centred for both GSAM and ACE, directions below
//! `max(size) · eps(s_1)` count as absent, and every row is divided by its
//! largest value before anything is squared, so that spectra from 1e-308 to
//! 1e308 have a direction. A spectrum without one (all zero, for ACE equal to
//! the mean of the clutter) has NaN scores and is reported.
//!
//! One departure: PATworks squares the singular values before it divides them
//! by the largest square, which is 0/0 for a clutter that varies by less than
//! about 1e-160 of its level; here such a clutter counts as any other.

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::spectral_distance::{binary_exponent, ldexp, spacing};
use crate::svd::svd_econ;

/// PATworks' `Method`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Similarity {
    Sam,
    Gsam,
    Ace,
}

impl Similarity {
    /// PATworks' names: "sam", "gsam", "ace".
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "sam" => Ok(Similarity::Sam),
            "gsam" => Ok(Similarity::Gsam),
            "ace" => Ok(Similarity::Ace),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Method must be \"sam\", \"gsam\" or \"ace\"; got \"{name}\"."),
            )),
        }
    }
}

/// The cosines and PATworks' `DETAILS`.
#[derive(Clone, Debug)]
pub struct SpectralSimilarity {
    /// One row per spectrum, one column per target.
    pub scores: Mat,
    /// What was subtracted: the mean of the clutter for ACE, else zeros.
    pub center: Vec<f64>,
    /// Spectra without a direction (NaN rows).
    pub undefined_samples: Vec<bool>,
    /// Targets without a direction (NaN columns).
    pub undefined_targets: Vec<bool>,
}

/// The cosines of the rows of `x` with the rows of `targets`. `clutter` (at
/// least two rows) and `regularization` (>= 0, a fraction of the largest
/// variance of the clutter) are for GSAM and ACE; SAM does not look at them.
pub fn spectral_similarity(
    x: &Mat,
    targets: &Mat,
    method: Similarity,
    clutter: Option<&Mat>,
    regularization: f64,
) -> Result<SpectralSimilarity> {
    if !(regularization.is_finite() && regularization >= 0.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonnegative",
            "Regularization must be a finite number of at least 0.",
        ));
    }
    finite("Spectra", x)?;
    finite("Targets", targets)?;
    let bands = x.cols;
    if targets.cols != bands {
        return Err(Error::new(
            "patworks:detection:SimilarityWidth",
            format!(
                "Targets and spectra must have the same variables: {} and {bands}.",
                targets.cols
            ),
        ));
    }
    let mut center = vec![0.0; bands];
    let mut whitening = None;
    if method != Similarity::Sam {
        let clutter = clutter.filter(|c| c.rows > 0).ok_or_else(|| {
            Error::new(
                "patworks:detection:SimilarityClutter",
                "GSAM and ACE need the spectra of the background (clutter), at least two of them.",
            )
        })?;
        finite("Clutter", clutter)?;
        if clutter.rows < 2 || clutter.cols != bands {
            return Err(Error::new(
                "patworks:detection:SimilarityClutter",
                format!(
                    "Clutter must have at least two rows and the {bands} variables of the spectra; it has {} x {}.",
                    clutter.rows, clutter.cols
                ),
            ));
        }
        let background = Background::of(clutter);
        if method == Similarity::Ace {
            center = background.mean;
        }
        whitening = Whitening::of(&background.deviations, regularization)?;
    }

    let largest_center = largest(&center);
    let direction = |row: &[f64]| -> Option<Vec<f64>> {
        // Scaled before the mean is taken off, so that no difference overflows.
        let scale = match largest(row).max(largest_center) {
            0.0 => return None,
            scale => scale,
        };
        let mut vector: Vec<f64> = row
            .iter()
            .zip(&center)
            .map(|(v, c)| v / scale - c / scale)
            .collect();
        if let Some(whitening) = &whitening {
            vector = whitening.apply(&vector);
        }
        let scale = largest(&vector);
        if scale == 0.0 {
            return None;
        }
        vector.iter_mut().for_each(|v| *v /= scale);
        let length = dot(&vector, &vector).sqrt();
        vector.iter_mut().for_each(|v| *v /= length);
        Some(vector)
    };

    let library: Vec<Option<Vec<f64>>> = (0..targets.rows)
        .map(|j| direction(targets.row(j)))
        .collect();
    let mut scores = Mat::zeros(x.rows, targets.rows);
    let mut undefined_samples = vec![false; x.rows];
    for i in 0..x.rows {
        let sample = direction(x.row(i));
        undefined_samples[i] = sample.is_none();
        for (score, target) in scores.row_mut(i).iter_mut().zip(&library) {
            *score = match (&sample, target) {
                (Some(s), Some(t)) => dot(s, t).clamp(-1.0, 1.0),
                _ => f64::NAN,
            };
        }
    }
    Ok(SpectralSimilarity {
        scores,
        center,
        undefined_samples,
        undefined_targets: library.iter().map(Option::is_none).collect(),
    })
}

fn finite(what: &str, m: &Mat) -> Result<()> {
    if m.rows > 0 && m.cols > 0 && m.is_finite() {
        return Ok(());
    }
    Err(Error::new(
        "MATLAB:validators:mustBeFinite",
        format!("{what} must be a matrix of finite numbers that is not empty."),
    ))
}

fn largest(row: &[f64]) -> f64 {
    row.iter().fold(0.0f64, |m, v| m.max(v.abs()))
}

struct Background {
    /// The mean of the clutter, in its own units.
    mean: Vec<f64>,
    /// The clutter minus its mean, divided by a power of two that makes the largest about 1.
    deviations: Mat,
}

impl Background {
    fn of(clutter: &Mat) -> Background {
        let exponent = binary_exponent(largest(&clutter.data)) - 1;
        // The first row is taken off first: a constant band stays exactly 0.
        let first: Vec<f64> = clutter
            .row(0)
            .iter()
            .map(|v| ldexp(*v, -exponent))
            .collect();
        let mut deviations = clutter.clone();
        let mut varies = vec![false; clutter.cols];
        for i in 0..clutter.rows {
            for ((v, f), varies) in deviations
                .row_mut(i)
                .iter_mut()
                .zip(&first)
                .zip(&mut varies)
            {
                *v = ldexp(*v, -exponent) - f;
                *varies |= *v != 0.0;
            }
        }
        let offsets = deviations.column_means();
        for i in 0..clutter.rows {
            for (v, m) in deviations.row_mut(i).iter_mut().zip(&offsets) {
                *v -= m;
            }
        }
        // (Small beside the level, their squares would vanish.)
        let own = binary_exponent(largest(&deviations.data));
        deviations
            .data
            .iter_mut()
            .for_each(|v| *v = ldexp(*v, -own));
        let mut mean = clutter.column_means();
        for (j, m) in mean.iter_mut().enumerate() {
            if !varies[j] {
                *m = clutter.get(0, j);
            } else if !m.is_finite() {
                *m = ldexp(first[j] + offsets[j], exponent);
            }
        }
        Background { mean, deviations }
    }
}

/// `S^(-1/2)` up to a common factor, in the coordinates of the directions of
/// the clutter (and what is left beside them).
struct Whitening {
    /// The directions, each as long as a spectrum.
    basis: Vec<Vec<f64>>,
    /// The factor of the part along each.
    weights: Vec<f64>,
    /// The directions are all there are: nothing is left beside them.
    full: bool,
}

impl Whitening {
    /// None where the clutter does not vary: every direction counts the same.
    fn of(deviations: &Mat, ridge: f64) -> Result<Option<Whitening>> {
        let svd = svd_econ(deviations);
        let first = svd.s.iter().fold(0.0f64, |m, v| m.max(*v));
        let cutoff = deviations.rows.max(deviations.cols) as f64 * spacing(first);
        let rank = svd.s.iter().filter(|s| **s > cutoff).count();
        let full = rank == deviations.cols;
        if ridge == 0.0 && !full {
            return Err(Error::new(
                "patworks:detection:SingularClutter",
                format!(
                    "The clutter varies in {rank} of {} directions, so its covariance has no inverse. Give a regularization above 0, or more background spectra than variables.",
                    deviations.cols
                ),
            ));
        }
        if rank == 0 {
            return Ok(None);
        }
        let weights = svd.s[..rank].iter().map(|s| {
            let variance = (s / first) * (s / first) + ridge;
            if full {
                1.0 / variance.sqrt()
            } else {
                ridge.sqrt() / variance.sqrt()
            }
        });
        Ok(Some(Whitening {
            basis: (0..rank).map(|k| svd.v.column(k)).collect(),
            weights: weights.collect(),
            full,
        }))
    }

    fn apply(&self, vector: &[f64]) -> Vec<f64> {
        let mut out: Vec<f64> = self.basis.iter().map(|b| dot(b, vector)).collect();
        let mut rest = if self.full {
            Vec::new()
        } else {
            vector.to_vec()
        };
        for (b, along) in self.basis.iter().zip(&out) {
            for (r, v) in rest.iter_mut().zip(b) {
                *r -= along * v;
            }
        }
        for (v, w) in out.iter_mut().zip(&self.weights) {
            *v *= w;
        }
        out.extend(rest);
        out
    }
}
