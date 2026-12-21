//! Seeded draws of the model-selection workflows: the settings of
//! `+patworks/+modelSelection/sampleParameters.m`, the candidate subset of
//! `randomSearch.m` and the subsamples of `selectionStability.m`, all on
//! MATLAB's `mt19937ar` stream ([`crate::mt19937`]).
//!
//! `sampleParameters` is reproduced exactly: one `rand(stream, 1, N)` per
//! setting, in the order the settings are given, mapped as PATworks maps it.
//!
//! `randomSearch` and `selectionStability` draw with MATLAB's
//! `randperm(stream, n, k)` for `k < n`, a different algorithm from
//! `randperm(stream, n)` that this port cannot reproduce (the documentation's
//! `randperm(8, 4)` is `6 4 7 3`, which no reading of `n` sorted draws
//! gives). Here a subset of `k` is the first `k` positions of the port's
//! `randperm(n)` (the order of `n` sorted `rand` draws, see
//! [`crate::permutation::randperm`]): a uniformly random subset in drawn
//! order, but not the one PATworks draws. Supplied subsets (`Resamples`)
//! are used as given.

use crate::error::{Error, Result};
use crate::mt19937::Mt19937;
use crate::permutation::randperm;

/// The distribution `Type` of one setting.
#[derive(Clone, Debug, PartialEq)]
pub enum Distribution {
    /// Real values evenly in [lower, upper].
    Uniform { lower: f64, upper: f64 },
    /// Evenly on a log scale; bounds > 0.
    LogUniform { lower: f64, upper: f64 },
    /// Integers lower..=upper.
    Integer { lower: f64, upper: f64 },
    /// One of `count` values (positions are returned).
    Categorical { count: usize },
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new("patworks:modelSelection:InvalidDistribution", message)
}

impl Distribution {
    /// parseDescriptor's checks for the numeric types.
    pub fn numeric(kind: &str, lower: f64, upper: f64, name: &str) -> Result<Self> {
        if !lower.is_finite() || !upper.is_finite() || lower >= upper {
            return Err(invalid(format!(
                "Parameter {name} needs finite scalar Lower < Upper."
            )));
        }
        match kind {
            "uniform" => Ok(Self::Uniform { lower, upper }),
            "loguniform" => {
                if lower <= 0.0 {
                    return Err(invalid("Loguniform bounds must be positive."));
                }
                Ok(Self::LogUniform { lower, upper })
            }
            "integer" => {
                let flintmax = 9007199254740992.0_f64;
                if lower.trunc() != lower
                    || upper.trunc() != upper
                    || lower.abs() > flintmax / 2.0
                    || upper.abs() > flintmax / 2.0
                    || upper - lower + 1.0 > flintmax
                {
                    return Err(invalid(
                        "Integer bounds must be exact integers within half flintmax.",
                    ));
                }
                Ok(Self::Integer { lower, upper })
            }
            _ => Err(invalid(format!(
                "Parameter {name} has an unsupported distribution Type."
            ))),
        }
    }
}

/// `sampleParameters`: for each setting (in order) `count` values; a
/// categorical setting gives 0-based positions into its values.
pub fn sample_parameters(
    distributions: &[Distribution],
    count: usize,
    seed: u32,
) -> Result<Vec<Vec<f64>>> {
    if count < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "NumCandidates must be a positive whole number.",
        ));
    }
    let mut stream = Mt19937::matlab(seed);
    Ok(distributions
        .iter()
        .map(|d| {
            let draws: Vec<f64> = (0..count).map(|_| stream.rand()).collect();
            draws
                .iter()
                .map(|&u| match *d {
                    Distribution::Categorical { count } => (u * count as f64).floor(),
                    Distribution::Integer { lower, upper } => {
                        lower + (u * (upper - lower + 1.0)).floor()
                    }
                    Distribution::Uniform { lower, upper } => lower * (1.0 - u) + upper * u,
                    Distribution::LogUniform { lower, upper } => {
                        let v = (lower.ln() * (1.0 - u) + upper.ln() * u).exp();
                        v.max(lower).min(upper)
                    }
                })
                .collect()
        })
        .collect())
}

/// The port's stand-in for `randperm(stream, n, k)`: the first `k` of
/// `randperm(stream, n)` (0-based, in drawn order).
pub fn random_subset(stream: &mut Mt19937, n: usize, k: usize) -> Vec<usize> {
    let mut order = randperm(stream, n);
    order.truncate(k);
    order
}

/// randomSearch's draw: `k` of `n` candidates from `seed` (0-based).
pub fn random_search_indices(n: usize, k: usize, seed: u32) -> Result<Vec<usize>> {
    if k > n {
        return Err(Error::new(
            "patworks:modelSelection:InvalidCandidateCount",
            "NumCandidates exceeds the finite candidate list.",
        ));
    }
    if k < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "NumCandidates must be a positive whole number.",
        ));
    }
    let mut stream = Mt19937::matlab(seed);
    Ok(random_subset(&mut stream, n, k))
}

/// selectionStability's subsamples: `num_resamples` subsets of
/// `max(1, floor(fraction * units))` sampling units, each returned as the
/// ascending rows of its units. `units[i]` is row `i`'s 0-based unit (the
/// row itself without groups).
pub fn stability_resamples(
    units: &[usize],
    num_resamples: usize,
    fraction: f64,
    seed: u32,
) -> Result<Vec<Vec<usize>>> {
    if !(fraction > 0.0 && fraction <= 1.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBeLessThanOrEqual",
            "SampleFraction must be in (0, 1].",
        ));
    }
    let count = units.iter().copied().max().map_or(0, |u| u + 1);
    let take = ((fraction * count as f64).floor() as usize).max(1);
    let mut stream = Mt19937::matlab(seed);
    Ok((0..num_resamples)
        .map(|_| {
            let chosen = random_subset(&mut stream, count, take);
            let mut keep = vec![false; count];
            for c in chosen {
                keep[c] = true;
            }
            (0..units.len()).filter(|&i| keep[units[i]]).collect()
        })
        .collect())
}
