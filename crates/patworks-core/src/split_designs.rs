//! Every design of `patworks.modelSelection.makeSplits`: shuffled k-fold
//! ("kfold", "random", "group", "stratified"), ordered blinds and blocks
//! ("venetian", "contiguous", class-wise with Labels), leave-one-out,
//! predefined folds, holdout, forward time windows ("time", "group-time"),
//! with Groups (whole units), Labels (strata), partial FoldIDs (locks),
//! NumRepeats and the time options. A port of `makeSplits.m` line by line.
//!
//! Random draws are MATLAB's: `RandStream('mt19937ar', 'Seed', Seed)` and
//! `randperm(stream, n)` (the order of `n` sorted `rand` draws,
//! [`crate::permutation::randperm`]), one stream for the whole design, in
//! PATworks' order (per class: the unit shuffle, then the fold priority).
//! `makeSplits` never calls `randperm(n, k)` with `k < n`, so the designs
//! are PATworks' own, not only the same algorithm. (The older row-wise
//! "kfold" of [`crate::splits`], behind `crossValidate`'s `method: "kfold"`,
//! keeps its own generator.)
//!
//! Rows, units, folds and repeats are 0-based here (PATworks: 1-based).
//! Groups, Labels and predefined FoldIDs arrive as codes in order of first
//! appearance (`unique(x, 'stable')`, `splitLabelCodes`); partial FoldIDs
//! as the numbers given (0 = free, k = locked to fold k, 1-based as in
//! PATworks).

use crate::error::{Error, Result};
use crate::mt19937::Mt19937;
use crate::permutation::randperm;
use crate::sort::order_by_f64_keys;

const INVALID: &str = "patworks:modelSelection:InvalidSplitSettings";

fn invalid(message: &str) -> Error {
    Error::new(INVALID, message)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    KFold,
    Random,
    Group,
    Stratified,
    Contiguous,
    Venetian,
    Loo,
    Predefined,
    Holdout,
    Time,
    GroupTime,
}

impl Method {
    pub fn parse(name: &str) -> Result<Self> {
        Ok(match name {
            "kfold" => Self::KFold,
            "random" => Self::Random,
            "group" => Self::Group,
            "stratified" => Self::Stratified,
            "contiguous" => Self::Contiguous,
            "venetian" => Self::Venetian,
            "loo" => Self::Loo,
            "predefined" => Self::Predefined,
            "holdout" => Self::Holdout,
            "time" => Self::Time,
            "group-time" => Self::GroupTime,
            _ => {
                return Err(Error::new(
                    "MATLAB:validators:mustBeMember",
                    "Method must be one of kfold, random, group, stratified, contiguous, venetian, loo, predefined, holdout, time, group-time.",
                ))
            }
        })
    }
}

/// The options of `makeSplits` (validated by the caller as its `arguments`
/// block does: NumFolds an integer >= 2, BlockSize and NumRepeats positive
/// integers, Seed in 0..2^32-1, TestFraction in (0, 1), Gap a nonnegative
/// integer).
#[derive(Clone, Debug)]
pub struct Options {
    pub method: Method,
    /// `None`: not given (5, or implied by "loo" / "predefined").
    pub num_folds: Option<usize>,
    pub block_size: usize,
    /// Predefined folds: one code per row, 0-based by first appearance.
    pub fold_codes: Option<Vec<usize>>,
    /// Partial folds of the shuffled and ordered methods: one number per
    /// row, 0 = free, k = fold k (1-based). Checked here as `lockedFolds`.
    pub fold_locks: Option<Vec<f64>>,
    pub groups: Option<Vec<usize>>,
    pub labels: Option<Vec<usize>>,
    pub seed: u32,
    pub test_fraction: f64,
    pub num_repeats: usize,
    /// "time": `InitialTrainSize`, `TestSize` (checked as positive whole numbers here).
    pub initial_train_size: Option<f64>,
    pub test_size: Option<f64>,
    pub gap: usize,
}

impl Options {
    pub fn new(method: Method) -> Self {
        Self {
            method,
            num_folds: None,
            block_size: 1,
            fold_codes: None,
            fold_locks: None,
            groups: None,
            labels: None,
            seed: 2300,
            test_fraction: 0.2,
            num_repeats: 1,
            initial_train_size: None,
            test_size: None,
            gap: 0,
        }
    }
}

/// One split: training and test rows (ascending), the rows a group-time
/// gap leaves out, and the repeat and fold (with NumRepeats > 1).
#[derive(Clone, Debug, PartialEq)]
pub struct Split {
    pub train: Vec<usize>,
    pub test: Vec<usize>,
    /// "group-time" only (possibly empty).
    pub gap: Option<Vec<usize>>,
    /// With NumRepeats > 1: 0-based repeat and fold within it.
    pub repeat: Option<usize>,
    pub fold: Option<usize>,
}

/// How often each row is tested over `splits`.
pub fn test_counts(splits: &[Split], n: usize) -> Vec<usize> {
    let mut counts = vec![0; n];
    for split in splits {
        for &row in &split.test {
            counts[row] += 1;
        }
    }
    counts
}

/// `makeSplits(n, options)`.
pub fn make_splits(n: usize, options: &Options) -> Result<Vec<Split>> {
    if n < 2 {
        return Err(Error::new(
            "MATLAB:validators:mustBeGreaterThanOrEqual",
            "The sample count must be at least 2.",
        ));
    }
    let method = options.method;
    let folds = options.num_folds.unwrap_or(5);
    let repeats = options.num_repeats;
    for (codes, name) in [(&options.groups, "Groups"), (&options.labels, "Labels")] {
        if let Some(codes) = codes {
            if codes.len() != n {
                return Err(invalid(&format!(
                    "{name} must contain one numeric or text label per sample."
                )));
            }
        }
    }
    let groups = options.groups.as_deref();
    let labels = options.labels.as_deref();
    let has_fold_ids = options.fold_codes.is_some() || options.fold_locks.is_some();

    // validateSplitMethodOptions
    if method != Method::Venetian && options.block_size != 1 {
        return Err(invalid("BlockSize applies only to venetian blinds."));
    }
    if has_fold_ids
        && matches!(
            method,
            Method::Time | Method::GroupTime | Method::Holdout | Method::Loo
        )
    {
        return Err(invalid("This method does not accept FoldIDs."));
    }
    if matches!(
        method,
        Method::Contiguous | Method::Venetian | Method::Predefined | Method::Loo
    ) && repeats != 1
    {
        return Err(invalid(
            "Ordered and predefined partitions require NumRepeats=1.",
        ));
    }
    if matches!(method, Method::Time | Method::GroupTime) {
        let splits = time_splits(n, folds, options, groups, labels)?;
        check_nonempty(&splits)?;
        return Ok(splits);
    }

    // validateNonTimeOptions
    if options.initial_train_size.is_some() || options.test_size.is_some() || options.gap != 0 {
        return Err(invalid(
            "InitialTrainSize, TestSize and Gap apply only to time splits.",
        ));
    }
    if method == Method::Group && groups.is_none() {
        return Err(invalid("Group splitting requires Groups."));
    }
    if method == Method::Stratified && labels.is_none() {
        return Err(invalid("Stratified splitting requires Labels."));
    }
    if labels.is_some()
        && !matches!(
            method,
            Method::Stratified
                | Method::Holdout
                | Method::Random
                | Method::Contiguous
                | Method::Venetian
        )
    {
        return Err(invalid(
            "Use Labels with stratified, random, holdout, contiguous or venetian splitting.",
        ));
    }

    let units: Vec<usize> = match groups {
        Some(g) => g.to_vec(),
        None => (0..n).collect(),
    };
    let unit_count = units.iter().max().map_or(0, |m| m + 1);
    let mut sizes = vec![0usize; unit_count];
    for &u in &units {
        sizes[u] += 1;
    }
    let unit_labels = match labels {
        Some(l) => Some(labels_for_units(l, &units, unit_count)?),
        None => None,
    };

    if matches!(method, Method::Loo | Method::Predefined) {
        return deterministic_splits(method, &units, unit_count, options);
    }

    let locks = match &options.fold_locks {
        Some(ids) => Some(locked_folds(ids, &units, unit_count, folds)?),
        None => None,
    };
    if options.fold_codes.is_some() {
        // Codes are only for "predefined"; the caller passes numbers as locks.
        return Err(invalid(
            "Partial FoldIDs must contain one integer in 0:NumFolds per row.",
        ));
    }
    let mut stream = Mt19937::matlab(options.seed);
    let mut splits = Vec::new();
    if method == Method::Holdout {
        for _ in 0..repeats {
            let chosen = holdout_units(
                unit_labels.as_deref(),
                unit_count,
                options.test_fraction,
                &mut stream,
            )?;
            let mut is_test = vec![false; unit_count];
            for u in chosen {
                is_test[u] = true;
            }
            splits.push(row_split(&units, |u| is_test[u]));
        }
    } else {
        if unit_count < folds {
            return Err(invalid(
                "NumFolds cannot exceed the number of samples or distinct groups.",
            ));
        }
        if let Some(ul) = &unit_labels {
            let classes = ul.iter().max().map_or(0, |m| m + 1);
            let mut counts = vec![0usize; classes];
            for &c in ul {
                counts[c] += 1;
            }
            if counts.iter().any(|&c| c < folds) {
                return Err(Error::new(
                    "patworks:modelSelection:InsufficientClasses",
                    "Every class needs at least NumFolds samples or groups.",
                ));
            }
        }
        for _ in 0..repeats {
            let mut assignment = if matches!(method, Method::Contiguous | Method::Venetian) {
                ordered_assignments(
                    unit_count,
                    unit_labels.as_deref(),
                    folds,
                    method,
                    options.block_size,
                )?
            } else {
                fold_assignments(&sizes, unit_labels.as_deref(), folds, &mut stream)
            };
            if let Some(locks) = &locks {
                apply_locks(&mut assignment, locks, unit_labels.as_deref(), folds)?;
            }
            for fold in 0..folds {
                splits.push(row_split(&units, |u| assignment[u] == fold));
            }
        }
    }
    check_nonempty(&splits)?;
    if repeats > 1 {
        let per_repeat = splits.len() / repeats;
        for (index, split) in splits.iter_mut().enumerate() {
            split.repeat = Some(index / per_repeat);
            split.fold = Some(index % per_repeat);
        }
    }
    Ok(splits)
}

/// `validateSplits`' check that no split is empty.
fn check_nonempty(splits: &[Split]) -> Result<()> {
    if splits
        .iter()
        .any(|s| s.train.is_empty() || s.test.is_empty())
    {
        return Err(Error::new(
            "patworks:modelSelection:InvalidSplits",
            "Each split requires nonempty, distinct training and validation indices.",
        ));
    }
    Ok(())
}

fn row_split(units: &[usize], is_test: impl Fn(usize) -> bool) -> Split {
    let (mut train, mut test) = (Vec::new(), Vec::new());
    for (row, &u) in units.iter().enumerate() {
        if is_test(u) {
            test.push(row);
        } else {
            train.push(row);
        }
    }
    Split {
        train,
        test,
        gap: None,
        repeat: None,
        fold: None,
    }
}

/// `labelsForUnits`: the one class (or predefined fold) of each unit.
fn labels_for_units(rows: &[usize], units: &[usize], unit_count: usize) -> Result<Vec<usize>> {
    let mut low = vec![usize::MAX; unit_count];
    let mut high = vec![0usize; unit_count];
    for (&label, &u) in rows.iter().zip(units) {
        low[u] = low[u].min(label);
        high[u] = high[u].max(label);
    }
    if low.iter().zip(&high).any(|(a, b)| a != b) {
        return Err(invalid(
            "All rows within a group must have the same class or predefined fold.",
        ));
    }
    Ok(low)
}

fn deterministic_splits(
    method: Method,
    units: &[usize],
    unit_count: usize,
    options: &Options,
) -> Result<Vec<Split>> {
    let assignment: Vec<usize> = if method == Method::Loo {
        (0..unit_count).collect()
    } else {
        let codes = options
            .fold_codes
            .as_deref()
            .ok_or_else(|| invalid("Predefined splits require FoldIDs."))?;
        if codes.len() != units.len() {
            return Err(invalid(
                "FoldIDs must contain one numeric or text label per sample.",
            ));
        }
        labels_for_units(codes, units, unit_count)?
    };
    let fold_count = assignment.iter().max().map_or(0, |m| m + 1);
    if fold_count < 2 || options.num_folds.is_some_and(|k| k != fold_count) {
        return Err(invalid(
            "The implied number of folds must be at least two and match any explicit NumFolds.",
        ));
    }
    Ok((0..fold_count)
        .map(|fold| row_split(units, |u| assignment[u] == fold))
        .collect())
}

/// `orderedAssignments`: contiguous blocks or venetian blinds within each class.
fn ordered_assignments(
    n: usize,
    labels: Option<&[usize]>,
    folds: usize,
    method: Method,
    width: usize,
) -> Result<Vec<usize>> {
    let ones = vec![0usize; n];
    let labels = labels.unwrap_or(&ones);
    let classes = labels.iter().max().map_or(0, |m| m + 1);
    let mut assignment = vec![0usize; n];
    for c in 0..classes {
        let members: Vec<usize> = (0..n).filter(|&u| labels[u] == c).collect();
        let m = members.len();
        if method == Method::Contiguous {
            let mut position = 0;
            for fold in 0..folds {
                let size = m / folds + usize::from(fold < m % folds);
                for &u in &members[position..position + size] {
                    assignment[u] = fold;
                }
                position += size;
            }
        } else {
            if m.div_ceil(width) < folds {
                return Err(invalid(
                    "Each stratum needs at least one blind block per fold. Reduce BlockSize or NumFolds.",
                ));
            }
            for (i, &u) in members.iter().enumerate() {
                assignment[u] = (i / width) % folds;
            }
        }
    }
    Ok(assignment)
}

/// `lockedFolds`: the lock of each unit (0 = free, k = fold k, 1-based).
fn locked_folds(
    ids: &[f64],
    units: &[usize],
    unit_count: usize,
    folds: usize,
) -> Result<Vec<usize>> {
    if ids.len() != units.len()
        || ids
            .iter()
            .any(|&v| !v.is_finite() || v.fract() != 0.0 || v < 0.0 || v > folds as f64)
    {
        return Err(invalid(
            "Partial FoldIDs must contain one integer in 0:NumFolds per row.",
        ));
    }
    let mut locks = vec![0usize; unit_count];
    for (&v, &u) in ids.iter().zip(units) {
        locks[u] = locks[u].max(v as usize);
    }
    if ids
        .iter()
        .zip(units)
        .any(|(&v, &u)| v > 0.0 && v as usize != locks[u])
    {
        return Err(Error::new(
            "patworks:modelSelection:ConflictingFolds",
            "Rows in one group cannot be locked to different folds.",
        ));
    }
    Ok(locks)
}

/// `applyLocks`: locked units to their folds, then each stratum's empty
/// folds repaired by moving the last free unit of a largest fold.
fn apply_locks(
    assignment: &mut [usize],
    locks: &[usize],
    labels: Option<&[usize]>,
    folds: usize,
) -> Result<()> {
    for (a, &lock) in assignment.iter_mut().zip(locks) {
        if lock > 0 {
            *a = lock - 1;
        }
    }
    let ones = vec![0usize; assignment.len()];
    let labels = labels.unwrap_or(&ones);
    let classes = labels.iter().max().map_or(0, |m| m + 1);
    for c in 0..classes {
        let mut loads = vec![0usize; folds];
        for (u, &a) in assignment.iter().enumerate() {
            if labels[u] == c {
                loads[a] += 1;
            }
        }
        let empty: Vec<usize> = (0..folds).filter(|&f| loads[f] == 0).collect();
        for empty_fold in empty {
            let free: Vec<usize> = (0..assignment.len())
                .filter(|&u| labels[u] == c && locks[u] == 0 && loads[assignment[u]] > 1)
                .collect();
            if free.is_empty() {
                return Err(Error::new(
                    "patworks:modelSelection:ConflictingFolds",
                    "Locked units prevent representation of every stratum in every fold.",
                ));
            }
            let largest = free.iter().map(|&u| loads[assignment[u]]).max().unwrap();
            let unit = *free
                .iter()
                .rev()
                .find(|&&u| loads[assignment[u]] == largest)
                .unwrap();
            let donor = assignment[unit];
            assignment[unit] = empty_fold;
            loads[donor] -= 1;
            loads[empty_fold] = 1;
        }
    }
    Ok(())
}

/// `foldAssignments`: per class, the units shuffled and then ordered
/// largest first (stable), a shuffled fold priority, and each unit to the
/// fold with the smallest class load, then the smallest total load, first
/// in priority order. Loads count rows.
fn fold_assignments(
    sizes: &[usize],
    labels: Option<&[usize]>,
    folds: usize,
    stream: &mut Mt19937,
) -> Vec<usize> {
    let ones = vec![0usize; sizes.len()];
    let labels = labels.unwrap_or(&ones);
    let classes = labels.iter().max().map_or(0, |m| m + 1);
    let mut assignment = vec![0usize; sizes.len()];
    let mut total = vec![0usize; folds];
    for c in 0..classes {
        let units: Vec<usize> = (0..sizes.len()).filter(|&u| labels[u] == c).collect();
        let shuffled: Vec<usize> = randperm(stream, units.len())
            .into_iter()
            .map(|k| units[k])
            .collect();
        let keys: Vec<f64> = shuffled.iter().map(|&u| -(sizes[u] as f64)).collect();
        let order: Vec<usize> = order_by_f64_keys(&keys)
            .into_iter()
            .map(|k| shuffled[k])
            .collect();
        let priority = randperm(stream, folds);
        let mut class_loads = vec![0usize; folds];
        for unit in order {
            let least = *class_loads.iter().min().unwrap();
            let least_total = (0..folds)
                .filter(|&f| class_loads[f] == least)
                .map(|f| total[f])
                .min()
                .unwrap();
            let choice = *priority
                .iter()
                .find(|&&f| class_loads[f] == least && total[f] == least_total)
                .unwrap();
            assignment[unit] = choice;
            class_loads[choice] += sizes[unit];
            total[choice] += sizes[unit];
        }
    }
    assignment
}

/// MATLAB's `round` (half away from zero), as `f64::round`.
fn holdout_units(
    labels: Option<&[usize]>,
    unit_count: usize,
    fraction: f64,
    stream: &mut Mt19937,
) -> Result<Vec<usize>> {
    if unit_count < 2 {
        return Err(invalid(
            "Holdout splitting requires at least two distinct samples or groups.",
        ));
    }
    let ones = vec![0usize; unit_count];
    let labels = labels.unwrap_or(&ones);
    let classes = labels.iter().max().map_or(0, |m| m + 1);
    let mut selected = Vec::new();
    for c in 0..classes {
        let members: Vec<usize> = (0..unit_count).filter(|&u| labels[u] == c).collect();
        let m = members.len();
        if m < 2 {
            return Err(Error::new(
                "patworks:modelSelection:InsufficientClasses",
                "Stratified holdout needs at least two samples or groups in every class.",
            ));
        }
        let number = ((fraction * m as f64).round() as usize).clamp(1, m - 1);
        let order = randperm(stream, m);
        selected.extend(order[..number].iter().map(|&k| members[k]));
    }
    Ok(selected)
}

/// A positive whole time size, or the time error.
fn time_size(value: f64) -> Result<usize> {
    if !(value >= 1.0 && value.fract() == 0.0 && value.is_finite()) {
        return Err(invalid(
            "Time windows require positive integer sizes fitting within the available rows or batches.",
        ));
    }
    Ok(value as usize)
}

/// `timeSplits`: forward chaining over rows ("time") or batches ("group-time").
fn time_splits(
    n: usize,
    folds: usize,
    options: &Options,
    groups: Option<&[usize]>,
    labels: Option<&[usize]>,
) -> Result<Vec<Split>> {
    let by_group = options.method == Method::GroupTime;
    if options.num_repeats != 1 || labels.is_some() || (!by_group && groups.is_some()) {
        return Err(invalid(
            "Time designs require NumRepeats=1 and no Labels. For whole batches use Method=\"group-time\".",
        ));
    }
    // Boundaries of the batches (0-based first rows, then n).
    let mut boundaries: Vec<usize> = Vec::new();
    let mut count = n;
    if by_group {
        let g = match groups {
            Some(g) if g.windows(2).all(|w| w[1] >= w[0]) => g,
            _ => {
                return Err(Error::new(
                    "patworks:modelSelection:InvalidGroupTimeOrder",
                    "Supply one chronological run of rows per batch in Groups.",
                ))
            }
        };
        boundaries.push(0);
        for i in 1..n {
            if g[i] != g[i - 1] {
                boundaries.push(i);
            }
        }
        boundaries.push(n);
        count = boundaries.len() - 1;
    }
    let gap = options.gap;
    let too_large = || {
        invalid("Time windows require positive integer sizes fitting within the available rows or batches.")
    };
    let initial = match options.initial_train_size {
        Some(v) => v,
        None => (count / (folds + 1)) as f64,
    };
    let block = match options.test_size {
        Some(v) => v,
        None => ((count as f64 - initial - gap as f64) / folds as f64).floor(),
    };
    let initial = time_size(initial)?;
    let block = time_size(block)?;
    if initial + gap + folds * block > count {
        return Err(too_large());
    }
    let mut splits = Vec::with_capacity(folds);
    for fold in 0..folds {
        // PATworks' 1-based `first`, as a 0-based batch (or row) index.
        let first = initial + gap + fold * block;
        let split = if by_group {
            Split {
                train: (0..boundaries[first - gap]).collect(),
                test: (boundaries[first]..boundaries[first + block]).collect(),
                gap: Some((boundaries[first - gap]..boundaries[first]).collect()),
                repeat: None,
                fold: None,
            }
        } else {
            Split {
                train: (0..first - gap).collect(),
                test: (first..first + block).collect(),
                gap: None,
                repeat: None,
                fold: None,
            }
        };
        splits.push(split);
    }
    Ok(splits)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tests_of(splits: &[Split]) -> Vec<Vec<usize>> {
        splits
            .iter()
            .map(|s| s.test.iter().map(|r| r + 1).collect())
            .collect()
    }

    #[test]
    fn contiguous_and_venetian_match_chemometric_cv_test() {
        let mut o = Options::new(Method::Contiguous);
        o.num_folds = Some(3);
        let s = make_splits(10, &o).unwrap();
        assert_eq!(
            tests_of(&s),
            vec![vec![1, 2, 3, 4], vec![5, 6, 7], vec![8, 9, 10]]
        );
        let mut o = Options::new(Method::Venetian);
        o.num_folds = Some(3);
        o.block_size = 2;
        let s = make_splits(15, &o).unwrap();
        assert_eq!(
            tests_of(&s),
            vec![
                vec![1, 2, 7, 8, 13, 14],
                vec![3, 4, 9, 10, 15],
                vec![5, 6, 11, 12]
            ]
        );
    }

    #[test]
    fn forward_time_windows_and_group_time() {
        let mut o = Options::new(Method::Time);
        o.num_folds = Some(3);
        o.initial_train_size = Some(10.0);
        o.test_size = Some(5.0);
        o.gap = 2;
        let s = make_splits(30, &o).unwrap();
        assert_eq!(s[0].train, (0..10).collect::<Vec<_>>());
        assert_eq!(s[0].test, (12..17).collect::<Vec<_>>());
        assert_eq!(s[2].train, (0..20).collect::<Vec<_>>());
        // Release013SelectionTest: batches z a c q r b of 2 1 3 1 4 2 rows.
        let groups = [0, 0, 1, 2, 2, 2, 3, 4, 4, 4, 4, 5, 5];
        let mut o = Options::new(Method::GroupTime);
        o.groups = Some(groups.to_vec());
        o.num_folds = Some(2);
        o.initial_train_size = Some(2.0);
        o.test_size = Some(1.0);
        o.gap = 1;
        let s = make_splits(13, &o).unwrap();
        assert_eq!(s[0].train, vec![0, 1, 2]);
        assert_eq!(s[0].gap.as_deref(), Some(&[3, 4, 5][..]));
        assert_eq!(s[0].test, vec![6]);
        assert_eq!(s[1].train, (0..6).collect::<Vec<_>>());
        assert_eq!(s[1].test, vec![7, 8, 9, 10]);
    }

    #[test]
    fn stratified_kfold_balances_classes() {
        let labels: Vec<usize> = (0..45).map(|i| i / 15).collect();
        let mut o = Options::new(Method::Stratified);
        o.labels = Some(labels.clone());
        let s = make_splits(45, &o).unwrap();
        for split in &s {
            for c in 0..3 {
                assert_eq!(split.test.iter().filter(|&&r| labels[r] == c).count(), 3);
            }
        }
        assert_eq!(test_counts(&s, 45), vec![1; 45]);
    }

    #[test]
    fn locks_and_conflicts() {
        let mut o = Options::new(Method::Venetian);
        o.num_folds = Some(2);
        o.fold_locks = Some(vec![1.0; 4]);
        assert_eq!(
            make_splits(4, &o).unwrap_err().id,
            "patworks:modelSelection:ConflictingFolds"
        );
        let mut o = Options::new(Method::Venetian);
        o.num_folds = Some(3);
        o.fold_locks = Some(vec![0.0, 1.0, 0.0, 0.0, 1.0, 0.0]);
        let s = make_splits(6, &o).unwrap();
        assert!(s[0].test.contains(&1) && s[0].test.contains(&4));
        assert!(!s[1].test.is_empty());
    }
}
