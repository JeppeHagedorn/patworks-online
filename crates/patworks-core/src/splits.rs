//! Cross-validation fold assignment. Port of the row-wise designs of
//! `patworks.modelSelection.makeSplits` (no Groups, Labels or FoldIDs).
//!
//! Fold ids are 0-based here; fold `f` is PATworks fold `f + 1`.
//!
//! The deterministic designs (venetian blinds, contiguous blocks,
//! leave-one-out) reproduce PATworks exactly. The shuffled k-fold keeps the
//! PATworks assignment *algorithm* (shuffle the rows, shuffle a fold priority,
//! then give each row to the least-loaded fold) but draws from its own seeded
//! generator: MATLAB's `randperm(RandStream('mt19937ar'))` is not reproduced,
//! so the same seed gives a different, equally valid, partition.

use crate::error::{Error, Result};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SplitMethod {
    /// Row `i` goes to fold `floor(i / block_size) mod k`. For rows sorted
    /// by time or response.
    Venetian { block_size: usize },
    /// `k` consecutive blocks in row order.
    Contiguous,
    /// Leave one row out (`k` is ignored).
    Loo,
    /// Shuffled folds of nearly equal size.
    KFold { seed: u64 },
}

/// Fold id (0-based) of each of the `n` rows.
pub fn make_fold_ids(n: usize, method: SplitMethod, num_folds: usize) -> Result<Vec<usize>> {
    let invalid =
        |message: &str| Error::new("patworks:modelSelection:InvalidSplitSettings", message);
    if n < 2 {
        return Err(invalid("At least two samples are required."));
    }
    if let SplitMethod::Loo = method {
        return Ok((0..n).collect());
    }
    if num_folds < 2 {
        return Err(invalid("NumFolds must be at least two."));
    }
    if n < num_folds {
        return Err(invalid(
            "NumFolds cannot exceed the number of samples or distinct groups.",
        ));
    }
    match method {
        SplitMethod::Venetian { block_size } => {
            if block_size < 1 || n.div_ceil(block_size) < num_folds {
                return Err(invalid(
                    "Each stratum needs at least one blind block per fold. Reduce BlockSize or NumFolds.",
                ));
            }
            Ok((0..n).map(|i| (i / block_size) % num_folds).collect())
        }
        SplitMethod::Contiguous => {
            let mut ids = Vec::with_capacity(n);
            for fold in 0..num_folds {
                let size = n / num_folds + usize::from(fold < n % num_folds);
                ids.extend(std::iter::repeat(fold).take(size));
            }
            Ok(ids)
        }
        SplitMethod::KFold { seed } => {
            let mut rng = SplitMix64(seed);
            let order = rng.permutation(n);
            let priority = rng.permutation(num_folds);
            let mut loads = vec![0usize; num_folds];
            let mut ids = vec![0usize; n];
            for row in order {
                let least = *loads.iter().min().unwrap();
                let choice = *priority.iter().find(|fold| loads[**fold] == least).unwrap();
                ids[row] = choice;
                loads[choice] += 1;
            }
            Ok(ids)
        }
        SplitMethod::Loo => unreachable!(),
    }
}

/// SplitMix64 (Steele, Lea & Flood 2014): small, seedable, good enough for
/// shuffling folds.
struct SplitMix64(u64);

impl SplitMix64 {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform integer in `0..bound` without modulo bias.
    fn below(&mut self, bound: u64) -> u64 {
        let zone = u64::MAX - u64::MAX % bound;
        loop {
            let value = self.next();
            if value < zone {
                return value % bound;
            }
        }
    }

    /// Fisher-Yates shuffle of `0..n`.
    fn permutation(&mut self, n: usize) -> Vec<usize> {
        let mut values: Vec<usize> = (0..n).collect();
        for i in (1..n).rev() {
            let j = self.below(i as u64 + 1) as usize;
            values.swap(i, j);
        }
        values
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn venetian_matches_patworks_formula() {
        // PATworks: assignments = 1 + mod(floor((0:m-1)/width), folds).
        let ids = make_fold_ids(7, SplitMethod::Venetian { block_size: 1 }, 3).unwrap();
        assert_eq!(ids, vec![0, 1, 2, 0, 1, 2, 0]);
        let ids = make_fold_ids(8, SplitMethod::Venetian { block_size: 2 }, 3).unwrap();
        assert_eq!(ids, vec![0, 0, 1, 1, 2, 2, 0, 0]);
    }

    #[test]
    fn contiguous_puts_the_remainder_in_the_first_folds() {
        // PATworks: sizes = floor(m/folds) + ((1:folds) <= mod(m, folds)).
        let ids = make_fold_ids(8, SplitMethod::Contiguous, 3).unwrap();
        assert_eq!(ids, vec![0, 0, 0, 1, 1, 1, 2, 2]);
    }

    #[test]
    fn loo_gives_every_row_its_own_fold() {
        assert_eq!(
            make_fold_ids(4, SplitMethod::Loo, 0).unwrap(),
            vec![0, 1, 2, 3]
        );
    }

    #[test]
    fn kfold_is_balanced_reproducible_and_seed_dependent() {
        let a = make_fold_ids(40, SplitMethod::KFold { seed: 7201 }, 5).unwrap();
        let b = make_fold_ids(40, SplitMethod::KFold { seed: 7201 }, 5).unwrap();
        let c = make_fold_ids(40, SplitMethod::KFold { seed: 7202 }, 5).unwrap();
        assert_eq!(a, b);
        assert_ne!(a, c);
        for fold in 0..5 {
            assert_eq!(a.iter().filter(|f| **f == fold).count(), 8);
        }
        let uneven = make_fold_ids(11, SplitMethod::KFold { seed: 1 }, 4).unwrap();
        let mut sizes: Vec<usize> = (0..4)
            .map(|f| uneven.iter().filter(|x| **x == f).count())
            .collect();
        sizes.sort();
        assert_eq!(sizes, vec![2, 3, 3, 3]);
    }

    #[test]
    fn invalid_settings_use_the_patworks_id() {
        let id = "patworks:modelSelection:InvalidSplitSettings";
        assert_eq!(
            make_fold_ids(3, SplitMethod::Contiguous, 4).unwrap_err().id,
            id
        );
        assert_eq!(
            make_fold_ids(6, SplitMethod::Venetian { block_size: 3 }, 3)
                .unwrap_err()
                .id,
            id
        );
    }
}
