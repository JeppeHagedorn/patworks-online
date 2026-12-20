//! The summaries of `+patworks/+modelSelection/selectionStability.m`: how
//! often each variable is selected over subsamples, the pairwise Jaccard
//! overlaps of the selections, and the chance-adjusted stability of
//! Nogueira, Sechidis and Brown (2018, JMLR 18(174), eq. 2), per variable
//! and per band of variables.
//!
//! The subsamples themselves are drawn by [`crate::sampling`] (or supplied),
//! and the selections are made by the caller.

use crate::error::{Error, Result};

/// The summaries of the successful selections (`supports`, one mask each).
#[derive(Clone, Debug, PartialEq)]
pub struct StabilitySummary {
    /// Share of the selections that keep each variable.
    pub frequency: Vec<f64>,
    /// count x count Jaccard overlaps (1 when both selections are empty).
    pub jaccard: Vec<Vec<f64>>,
    /// Mean of the overlaps above the diagonal (NaN for one selection).
    pub mean_jaccard: f64,
    /// Nogueira et al. (NaN for fewer than two selections or a rate of 0 or 1).
    pub chance_adjusted: f64,
    /// Per band: share of selections keeping any of its variables.
    pub band_frequency: Vec<f64>,
    /// Chance-adjusted stability of the bands (NaN without bands).
    pub band_chance_adjusted: f64,
}

/// `chanceAdjusted(frequency, count)`.
pub fn chance_adjusted(frequency: &[f64], count: usize) -> f64 {
    if frequency.is_empty() {
        return f64::NAN;
    }
    let rate = frequency.iter().sum::<f64>() / frequency.len() as f64;
    if count >= 2 && rate > 0.0 && rate < 1.0 {
        let observed = (count as f64 / (count - 1) as f64)
            * (frequency.iter().map(|f| f * (1.0 - f)).sum::<f64>() / frequency.len() as f64);
        1.0 - observed / (rate * (1.0 - rate))
    } else {
        f64::NAN
    }
}

/// Summaries of `supports` (each `p` long); `bands`: a 0-based band code per
/// variable (first-appearance order) or empty.
pub fn summarize(supports: &[Vec<bool>], p: usize, bands: &[usize]) -> Result<StabilitySummary> {
    let count = supports.len();
    if count == 0 {
        return Err(Error::new(
            "patworks:modelSelection:StabilityNoSuccess",
            "Every selection subsample failed.",
        ));
    }
    if supports.iter().any(|s| s.len() != p) || (!bands.is_empty() && bands.len() != p) {
        return Err(Error::new(
            "patworks:modelSelection:StabilitySupport",
            "Selection must reference original feature columns or a matching logical mask.",
        ));
    }
    let frequency: Vec<f64> = (0..p)
        .map(|j| supports.iter().filter(|s| s[j]).count() as f64 / count as f64)
        .collect();
    let sizes: Vec<usize> = supports
        .iter()
        .map(|s| s.iter().filter(|v| **v).count())
        .collect();
    let mut jaccard = vec![vec![1.0; count]; count];
    let mut pairs = Vec::new();
    for a in 0..count {
        for b in 0..count {
            let inter = (0..p).filter(|&j| supports[a][j] && supports[b][j]).count();
            let union = sizes[a] + sizes[b] - inter;
            if union > 0 {
                jaccard[a][b] = inter as f64 / union as f64;
            }
        }
    }
    // MATLAB's triu order: column by column.
    for b in 0..count {
        for row in jaccard.iter().take(b) {
            pairs.push(row[b]);
        }
    }
    let mean_jaccard = if pairs.is_empty() {
        f64::NAN
    } else {
        pairs.iter().sum::<f64>() / pairs.len() as f64
    };
    let chance = chance_adjusted(&frequency, count);
    let (band_frequency, band_chance) = if bands.is_empty() {
        (Vec::new(), f64::NAN)
    } else {
        let m = bands.iter().copied().max().map_or(0, |b| b + 1);
        let f: Vec<f64> = (0..m)
            .map(|g| {
                supports
                    .iter()
                    .filter(|s| (0..p).any(|j| bands[j] == g && s[j]))
                    .count() as f64
                    / count as f64
            })
            .collect();
        let c = chance_adjusted(&f, count);
        (f, c)
    };
    Ok(StabilitySummary {
        frequency,
        jaccard,
        mean_jaccard,
        chance_adjusted: chance,
        band_frequency,
        band_chance_adjusted: band_chance,
    })
}
