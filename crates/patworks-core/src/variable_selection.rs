//! Randomised and projection variable selectors: competitive adaptive
//! reweighted sampling (CARS), Monte-Carlo uninformative variable
//! elimination (MC-UVE) and the successive projections algorithm (SPA).
//! Ports of `+patworks/+featureSelection/CARSSelector.m`,
//! `MCUVESelector.m`, `SPASelector.m` and their helpers
//! `+internal/{sampleUnitRows,resolveGroupUnits,scoreSupportMask,orthogonalizeColumn}.m`.
//!
//! **Random stream.** CARS and MC-UVE draw from a private
//! `RandStream('mt19937ar', 'Seed', Seed)` ([`Mt19937`], the generator of
//! `permutationTest`), never a global one, so a seed gives the same rounds.
//! The calls are PATworks' calls in PATworks' order: per round (draw) one
//! `randperm(stream, units, k)` of the sampling units, and for CARS then
//! `rand(stream, p, 1)` for the wavelength draws. `rand` is MATLAB's
//! bit for bit. `randperm(stream, n, k)` is not, for any `k`, `k = n`
//! included (MathWorks: `randperm(n, n)` is not `randperm(n)`): MATLAB
//! implements it with an undocumented algorithm (the published outputs
//! after `rng default`, `randperm(8, 4)` = `6 4 7 3` and next `8 7 5 4`,
//! fit none of the Fisher-Yates, Floyd, pool or rejection variants tried
//! on either the 53-bit or the 32-bit draws), so [`randperm_k`] takes the first `k` of
//! `randperm(stream, n)` (the order of `n` sorted `rand` draws, which
//! reproduces MATLAB's published `randperm(n)` outputs). It draws a
//! uniformly random `k`-subset as MATLAB does, but not the same subset, and
//! it uses `n` draws of the stream where MATLAB's count is unknown. So for a
//! seed the rounds follow the same distribution as PATworks', not the same
//! draws; everything after a draw (the PLS fits, the coefficient ranking,
//! the inverse-CDF wavelength sampling, the internal cross-validation) is
//! PATworks' computation.
//!
//! **CARS** (Li, Liang, Xu and Cao 2009). Round `k` of `N` draws
//! `round(units * SampleFraction)` units without replacement, fits a
//! mean-centred PLS1 with `min(NumComponents, rows - 1, varying columns)`
//! LVs on the surviving wavelengths that vary in the draw, keeps the
//! `round(p (2/p)^((k-1)/(N-1)))` largest |coefficients| and samples `p`
//! wavelengths with replacement in proportion to them (inverse CDF,
//! `histcounts` bins). Without `StopIteration` every round's subset is
//! scored by venetian RMSECV over units (`fold = unit mod F`), the lowest over
//! 1..NumComponents LVs, and the first round with the lowest RMSECV is kept.
//! PATworks shares per-fold Gram matrices between rounds when its cost model
//! predicts a win (equal to per-fold fits to about 1e-12); the port always
//! refits each fold.
//!
//! **MC-UVE** (Cai, Li and Shao 2008). `NumResamples` draws of
//! `min(units - 1, max(1, round(units * SampleFraction)))` units; a PLS model
//! with `NumComponents` LVs per draw on the columns that vary in it;
//! Welford moments of the coefficients (zero for columns constant in a draw);
//! score `|mean| / SD` (sample SD; 0 when both are 0, Inf for a nonzero
//! constant coefficient); the maximum over responses. Keeps the `TopK`
//! best varying columns or those strictly above `Threshold` (default 1).
//! PATworks solves one-response draws in one batched PLS1 run, equal to the
//! per-draw fits to round-off; the port fits each draw.
//!
//! **SPA** (Araujo et al. 2001). One chain on the column-centred X from
//! `StartIndex` (default: the largest centred norm), adding at each step the
//! column with the largest norm after projecting out the chosen ones
//! (tracked norms, twice-orthogonalised candidates, a full refresh when the
//! tracked norm drifts by more than 1e-6 of the column's norm). Responses are
//! not used.
//!
//! Indices are 0-based (PATworks' are 1-based). Group labels are coded in
//! order of first appearance (`unique(labels, 'stable')`).

use crate::error::{Error, Result};
use crate::fold_pls_selector::score_support_mask;
use crate::json::Value;
use crate::linear::spacing;
use crate::matrix::{dot, Mat};
use crate::mt19937::Mt19937;
use crate::permutation::{randperm, stable_codes};
use crate::pls::Pls;
use crate::pls2::{Pls2, Pls2Options};

fn err(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// `randperm(stream, n, k)` as 0-based indices: the first `k` of
/// [`randperm`]`(stream, n)` (see the module notes: the subset is uniformly
/// random, but not MATLAB's for the seed).
pub fn randperm_k(stream: &mut Mt19937, n: usize, k: usize) -> Vec<usize> {
    let mut order = randperm(stream, n);
    order.truncate(k);
    order
}

/// Sampling units of the rows: `resolveGroupUnits`. Without labels every row
/// is a unit; with labels (one per row) the units are the groups, coded in
/// order of first appearance.
pub fn resolve_units(
    n: usize,
    groups: Option<&[u64]>,
    error_id: &'static str,
) -> Result<(Vec<usize>, usize)> {
    match groups {
        None => Ok(((0..n).collect(), n)),
        Some(labels) => {
            if labels.len() != n {
                return Err(err(
                    error_id,
                    format!(
                        "Supply row-aligned training group labels: {} labels for {n} rows.",
                        labels.len()
                    ),
                ));
            }
            let codes = stable_codes(labels);
            let count = codes.iter().max().map_or(0, |m| m + 1);
            Ok((codes, count))
        }
    }
}

/// `sampleUnitRows`: draw `draw_count` units without replacement and return
/// their rows, ascending.
pub fn sample_unit_rows(
    stream: &mut Mt19937,
    units: &[usize],
    unit_count: usize,
    draw_count: usize,
) -> Vec<usize> {
    let mut chosen = vec![false; unit_count];
    for u in randperm_k(stream, unit_count, draw_count) {
        chosen[u] = true;
    }
    (0..units.len()).filter(|&i| chosen[units[i]]).collect()
}

fn check_finite(x: &Mat, y: Option<&Mat>) -> Result<()> {
    if x.rows == 0 || x.cols == 0 {
        return Err(err(
            "MATLAB:validators:mustBeNonempty",
            "Spectra must not be empty.",
        ));
    }
    if !x.is_finite() || y.is_some_and(|y| !y.is_finite()) {
        return Err(err(
            "MATLAB:validators:mustBeFinite",
            "Spectra and responses must be finite (no NaN or Inf).",
        ));
    }
    Ok(())
}

/// Columns of `x` restricted to `rows` that are not constant over them
/// (`any(block ~= block(1, :), 1)`).
fn varying_columns(x: &Mat, rows: &[usize], columns: &[usize]) -> Vec<bool> {
    columns
        .iter()
        .map(|&j| {
            let first = x.get(rows[0], j);
            rows.iter().any(|&i| x.get(i, j) != first)
        })
        .collect()
}

fn gather(x: &Mat, rows: &[usize], columns: &[usize]) -> Mat {
    let mut out = Mat::zeros(rows.len(), columns.len());
    for (r, &i) in rows.iter().enumerate() {
        let source = x.row(i);
        let target = out.row_mut(r);
        for (t, &j) in target.iter_mut().zip(columns) {
            *t = source[j];
        }
    }
    out
}

/// A MATLAB argument validator (`mustBeInteger`, ...), for the options of
/// the selectors' `arguments` blocks.
#[derive(Clone, Copy, Debug)]
pub enum Validator {
    Integer,
    Finite,
    Positive,
    Nonnegative,
    GreaterThan(f64),
    GreaterThanOrEqual(f64),
    LessThan(f64),
    LessThanOrEqual(f64),
}

/// Run `validators` in their order, as MATLAB does: the first that fails
/// gives its `MATLAB:validators:mustBe...` identifier.
pub fn validate_number(name: &str, value: f64, validators: &[Validator]) -> Result<()> {
    for v in validators {
        let (ok, id, rule): (bool, &'static str, String) = match *v {
            Validator::Integer => (
                value.is_finite() && value.fract() == 0.0,
                "MATLAB:validators:mustBeInteger",
                "an integer".to_string(),
            ),
            Validator::Finite => (
                value.is_finite(),
                "MATLAB:validators:mustBeFinite",
                "finite".to_string(),
            ),
            Validator::Positive => (
                value > 0.0,
                "MATLAB:validators:mustBePositive",
                "positive".to_string(),
            ),
            Validator::Nonnegative => (
                value >= 0.0,
                "MATLAB:validators:mustBeNonnegative",
                "nonnegative".to_string(),
            ),
            Validator::GreaterThan(c) => (
                value > c,
                "MATLAB:validators:mustBeGreaterThan",
                format!("greater than {c}"),
            ),
            Validator::GreaterThanOrEqual(c) => (
                value >= c,
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                format!("greater than or equal to {c}"),
            ),
            Validator::LessThan(c) => (
                value < c,
                "MATLAB:validators:mustBeLessThan",
                format!("less than {c}"),
            ),
            Validator::LessThanOrEqual(c) => (
                value <= c,
                "MATLAB:validators:mustBeLessThanOrEqual",
                format!("less than or equal to {c}"),
            ),
        };
        if !ok {
            return Err(err(id, format!("{name} must be {rule}; got {value}.")));
        }
    }
    Ok(())
}

/// `Seed (1,1) double {mustBeInteger, mustBeNonnegative, mustBeLessThanOrEqual(Seed, 4294967295)}`.
pub const SEED_RULES: [Validator; 3] = [
    Validator::Integer,
    Validator::Nonnegative,
    Validator::LessThanOrEqual(4294967295.0),
];

fn seed_of(value: f64) -> Result<u32> {
    validate_number("Seed", value, &SEED_RULES)?;
    Ok(value as u32)
}

/// A number as JSON: NaN as null, infinities as the strings "Infinity" and
/// "-Infinity" (JSON has no non-finite numbers).
pub fn number_value(v: f64) -> Value {
    if v.is_finite() {
        Value::Number(v)
    } else if v.is_nan() {
        Value::Null
    } else if v > 0.0 {
        Value::String("Infinity".to_string())
    } else {
        Value::String("-Infinity".to_string())
    }
}

fn numbers(v: &[f64]) -> Value {
    Value::Array(v.iter().map(|x| number_value(*x)).collect())
}

fn counts(v: &[usize]) -> Value {
    Value::Array(v.iter().map(|x| Value::Number(*x as f64)).collect())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn rows_value(m: &Mat) -> Value {
    Value::Array((0..m.rows).map(|r| numbers(m.row(r))).collect())
}

// ------------------------------------------------------------------ CARS

/// An unfitted CARSSelector.
#[derive(Clone, Debug, PartialEq)]
pub struct CarsSelector {
    /// Length N of the schedule (50, at least 2).
    pub num_iterations: usize,
    /// Round whose survivors are returned (no internal CV); None: lowest RMSECV.
    pub stop_iteration: Option<usize>,
    /// LVs of each round's PLS model and most LVs of the internal CV (2).
    pub num_components: usize,
    /// Folds of the internal CV (5, at least 2).
    pub num_folds: usize,
    /// Share of the units drawn per round (0.8, in (0, 1]).
    pub sample_fraction: f64,
    /// Seed of the private mt19937ar stream (2300).
    pub seed: u32,
    /// `GroupField`: draw whole groups (labels given to `fit`); "" for rows.
    pub group_field: String,
    /// Keep the rows drawn in each round in the step's record.
    pub return_samples: bool,
}

impl Default for CarsSelector {
    fn default() -> Self {
        CarsSelector {
            num_iterations: 50,
            stop_iteration: None,
            num_components: 2,
            num_folds: 5,
            sample_fraction: 0.8,
            seed: 2300,
            group_field: String::new(),
            return_samples: false,
        }
    }
}

/// One row of CARS's `Path`.
#[derive(Clone, Debug, PartialEq)]
pub struct CarsRound {
    /// 1-based round number (`Iteration`).
    pub iteration: usize,
    /// `EDFTarget`: the schedule's cap on the kept wavelengths.
    pub edf_target: usize,
    /// `NumEligible`: wavelengths eligible for the weighted draw.
    pub num_eligible: usize,
    /// `ComponentsUsed`: stable LVs of the round's PLS model.
    pub components_used: usize,
    /// `SelectedIndices` (0-based, ascending); `NumSelected` is its length.
    pub selected: Vec<usize>,
    /// `RMSECV` (NaN with StopIteration).
    pub rmsecv: f64,
}

/// A fitted CARSSelector.
#[derive(Clone, Debug, PartialEq)]
pub struct FittedCars {
    pub path: Vec<CarsRound>,
    /// `BestIteration` (1-based round number).
    pub best_iteration: usize,
    /// `SampleRows`: rows drawn per round (0-based, ascending).
    pub sample_rows: Vec<Vec<usize>>,
    /// `SupportMask`.
    pub mask: Vec<bool>,
}

impl FittedCars {
    /// The fitted properties as JSON: `path` (one array per column of
    /// `Path`), `bestIteration`, `sampleRows`.
    pub fn details(&self) -> Value {
        let path = &self.path;
        object(vec![
            (
                "path",
                object(vec![
                    (
                        "iteration",
                        counts(&path.iter().map(|r| r.iteration).collect::<Vec<_>>()),
                    ),
                    (
                        "edfTarget",
                        counts(&path.iter().map(|r| r.edf_target).collect::<Vec<_>>()),
                    ),
                    (
                        "numEligible",
                        counts(&path.iter().map(|r| r.num_eligible).collect::<Vec<_>>()),
                    ),
                    (
                        "numSelected",
                        counts(&path.iter().map(|r| r.selected.len()).collect::<Vec<_>>()),
                    ),
                    (
                        "componentsUsed",
                        counts(&path.iter().map(|r| r.components_used).collect::<Vec<_>>()),
                    ),
                    (
                        "selected",
                        Value::Array(path.iter().map(|r| counts(&r.selected)).collect()),
                    ),
                    (
                        "rmsecv",
                        numbers(&path.iter().map(|r| r.rmsecv).collect::<Vec<_>>()),
                    ),
                ]),
            ),
            ("bestIteration", Value::Number(self.best_iteration as f64)),
            (
                "sampleRows",
                Value::Array(self.sample_rows.iter().map(|r| counts(r)).collect()),
            ),
        ])
    }
}

impl CarsSelector {
    /// The constructor's checks.
    pub fn validate(&self) -> Result<()> {
        if self.num_iterations < 2 {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "NumIterations must be at least 2.",
            ));
        }
        if self.num_components < 1 {
            return Err(err(
                "MATLAB:validators:mustBePositive",
                "NumComponents must be a positive whole number.",
            ));
        }
        if self.num_folds < 2 {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "NumFolds must be at least 2.",
            ));
        }
        validate_number(
            "SampleFraction",
            self.sample_fraction,
            &[Validator::GreaterThan(0.0), Validator::LessThanOrEqual(1.0)],
        )?;
        match self.stop_iteration {
            Some(0) => Err(err(
                "MATLAB:validators:mustBePositive",
                "StopIteration must be a positive whole number.",
            )),
            Some(k) if k > self.num_iterations => Err(err(
                "patworks:featureSelection:CARSSchedule",
                "StopIteration must be at most NumIterations.",
            )),
            _ => Ok(()),
        }
    }

    /// `seed` from a number, with the constructor's range check.
    pub fn seed_from(value: f64) -> Result<u32> {
        seed_of(value)
    }

    /// Fit on `x` and one response `y`; `groups` are the labels of the
    /// `GroupField` (required when it is set, ignored otherwise).
    pub fn fit(&self, x: &Mat, y: &[f64], groups: Option<&[u64]>) -> Result<FittedCars> {
        self.validate()?;
        let (n, p) = (x.rows, x.cols);
        if y.len() != n {
            return Err(err(
                "patworks:featureSelection:CARSResponse",
                format!("CARS requires one varying calibration response per row: {n} rows, {} responses.", y.len()),
            ));
        }
        check_finite(x, None)?;
        if !y.iter().all(|v| v.is_finite()) {
            return Err(err(
                "MATLAB:validators:mustBeFinite",
                "Spectra and responses must be finite (no NaN or Inf).",
            ));
        }
        if y.iter().all(|v| *v == y[0]) {
            return Err(err(
                "patworks:featureSelection:CARSResponse",
                "CARS requires one varying calibration response.",
            ));
        }
        if p < 2 {
            return Err(err(
                "patworks:featureSelection:CARSPredictors",
                "The exponential schedule requires at least two input columns.",
            ));
        }
        let group_labels = self.group_labels(groups, "patworks:featureSelection:CARSGroups")?;
        let (unit, unit_count) =
            resolve_units(n, group_labels, "patworks:featureSelection:CARSGroups")?;
        let draw_count = (unit_count as f64 * self.sample_fraction).round() as usize;
        if draw_count < 2 {
            return Err(err(
                "patworks:featureSelection:CARSSamples",
                "Each draw requires at least two independent training units.",
            ));
        }

        let mut stream = Mt19937::matlab(self.seed);
        let choose_by_cv = self.stop_iteration.is_none();
        let rounds = self.stop_iteration.unwrap_or(self.num_iterations);
        let schedule_base = 2.0 / p as f64;
        let mut active: Vec<usize> = (0..p).collect();
        let mut path: Vec<CarsRound> = Vec::with_capacity(rounds);
        let mut sample_rows = Vec::new();
        for k in 1..=rounds {
            let exponent = (k - 1) as f64 / (self.num_iterations - 1) as f64;
            let target = (p as f64 * schedule_base.powf(exponent)).round() as usize;
            let rows = sample_unit_rows(&mut stream, &unit, unit_count, draw_count);
            let varying = varying_columns(x, &rows, &active);
            let columns: Vec<usize> = active
                .iter()
                .zip(&varying)
                .filter(|(_, v)| **v)
                .map(|(c, _)| *c)
                .collect();
            let response: Vec<f64> = rows.iter().map(|&i| y[i]).collect();
            let rank_cap = self.num_components.min(rows.len() - 1).min(columns.len());
            if rank_cap == 0 || response.iter().all(|v| *v == response[0]) {
                if choose_by_cv && k > 1 {
                    break; // keep the rounds that could be drawn
                }
                return Err(err(
                    "patworks:featureSelection:CARSDraw",
                    format!("Round {k} has constant predictors or response."),
                ));
            }
            let model = Pls::fit(&gather(x, &rows, &columns), &response, rank_cap, false)?;
            let magnitude: Vec<f64> = model.coef.iter().map(|b| b.abs()).collect();
            // sort(abs(Coef), 'descend'): stable; NaN first.
            let negated: Vec<f64> = magnitude
                .iter()
                .map(|v| if v.is_nan() { f64::NEG_INFINITY } else { -v })
                .collect();
            let order = crate::sort::order_by_f64_keys(&negated);
            let slopes: Vec<f64> = order.iter().map(|&j| magnitude[j]).collect();
            if slopes.iter().any(|v| !v.is_finite()) || !slopes.iter().any(|v| *v > 0.0) {
                if choose_by_cv && k > 1 {
                    break;
                }
                return Err(err(
                    "patworks:featureSelection:CARSDraw",
                    format!("Round {k} has no finite usable slope vector."),
                ));
            }
            let positive = slopes.iter().filter(|v| **v > 0.0).count();
            let eligible_count = target.min(positive);
            let eligible: Vec<usize> = order[..eligible_count]
                .iter()
                .map(|&j| columns[j])
                .collect();
            active = sample_wavelengths(&mut stream, &eligible, &slopes[..eligible_count], p);
            path.push(CarsRound {
                iteration: k,
                edf_target: target,
                num_eligible: eligible_count,
                components_used: model.max_stable_components,
                selected: active.clone(),
                rmsecv: f64::NAN,
            });
            sample_rows.push(rows);
        }

        let best = if choose_by_cv {
            let (folds, fold_count) = inner_folds(&unit, unit_count, self.num_folds);
            for round in path.iter_mut() {
                round.rmsecv = subset_rmsecv(
                    x,
                    y,
                    &folds,
                    fold_count,
                    self.num_components,
                    &round.selected,
                )?;
            }
            // [~, best] = min(rmsecv): the first minimum, the larger subset on ties.
            let mut best = 0;
            for (k, round) in path.iter().enumerate() {
                if round.rmsecv < path[best].rmsecv {
                    best = k;
                }
            }
            best
        } else {
            path.len() - 1
        };
        let mut mask = vec![false; p];
        for &j in &path[best].selected {
            mask[j] = true;
        }
        Ok(FittedCars {
            best_iteration: best + 1,
            path,
            sample_rows: if self.return_samples {
                sample_rows
            } else {
                Vec::new()
            },
            mask,
        })
    }

    fn group_labels<'a>(
        &self,
        groups: Option<&'a [u64]>,
        id: &'static str,
    ) -> Result<Option<&'a [u64]>> {
        group_labels(&self.group_field, groups, id)
    }
}

fn group_labels<'a>(
    field: &str,
    groups: Option<&'a [u64]>,
    id: &'static str,
) -> Result<Option<&'a [u64]>> {
    if field.is_empty() {
        return Ok(None);
    }
    match groups {
        Some(g) if !g.is_empty() => Ok(Some(g)),
        _ => Err(err(
            id,
            format!("Supply row-aligned training group labels ({field})."),
        )),
    }
}

/// CARS's inner folds: `mod(unit - 1, min(NumFolds, units)) + 1`, 0-based,
/// and their count. (With fewer units than NumFolds, `unit mod NumFolds`
/// would give the same folds plus empty ones, which add nothing to the
/// RMSECV; the count is PATworks' all the same.)
pub(crate) fn inner_folds(
    units: &[usize],
    unit_count: usize,
    num_folds: usize,
) -> (Vec<usize>, usize) {
    let count = num_folds.min(unit_count);
    (units.iter().map(|u| u % count).collect(), count)
}

/// `sampleWavelengths`: `p` draws with replacement from the truncated slope
/// CDF (`histcounts` bins, zero-width bins ignored); the distinct columns
/// hit, ascending.
fn sample_wavelengths(
    stream: &mut Mt19937,
    columns: &[usize],
    weights: &[f64],
    p: usize,
) -> Vec<usize> {
    let largest = weights.iter().fold(f64::NEG_INFINITY, |m, w| m.max(*w));
    let mut upper = Vec::with_capacity(weights.len());
    let mut total = 0.0;
    for w in weights {
        total += w / largest;
        upper.push(total);
    }
    let last = upper[upper.len() - 1];
    for u in upper.iter_mut() {
        *u /= last;
    }
    let mut edges = Vec::with_capacity(upper.len());
    let mut kept = Vec::with_capacity(upper.len());
    let mut previous = 0.0;
    for (u, c) in upper.iter().zip(columns) {
        if u - previous > 0.0 {
            edges.push(*u);
            kept.push(*c);
        }
        previous = *u;
    }
    let mut hit = vec![false; kept.len()];
    let m = edges.len();
    for _ in 0..p {
        let u = stream.rand();
        // Bins [0, e1), [e1, e2), ..., [e(m-1), em]: the number of edges <= u.
        let (mut lo, mut hi) = (0, m);
        while lo < hi {
            let mid = (lo + hi) / 2;
            if edges[mid] <= u {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo < m {
            hit[lo] = true;
        } else if m > 0 && u == edges[m - 1] {
            hit[m - 1] = true;
        }
    }
    let mut selected: Vec<usize> = kept
        .iter()
        .zip(&hit)
        .filter(|(_, h)| **h)
        .map(|(c, _)| *c)
        .collect();
    crate::sort::sort_usize(&mut selected);
    selected
}

/// `subsetRMSECV`: the lowest RMSECV over 1..`max_components` LVs of
/// mean-centred PLS on `columns`, `folds[i]` the fold of row `i`.
fn subset_rmsecv(
    x: &Mat,
    y: &[f64],
    folds: &[usize],
    fold_count: usize,
    max_components: usize,
    columns: &[usize],
) -> Result<f64> {
    let n = x.rows;
    let mut limit = max_components.min(columns.len());
    let mut members: Vec<(Vec<usize>, Vec<usize>)> = Vec::with_capacity(fold_count);
    for fold in 0..fold_count {
        let train: Vec<usize> = (0..n).filter(|&i| folds[i] != fold).collect();
        let test: Vec<usize> = (0..n).filter(|&i| folds[i] == fold).collect();
        limit = limit.min(train.len().saturating_sub(1));
        members.push((train, test));
    }
    if limit < 1 {
        return Ok(f64::INFINITY);
    }
    let mut squared = vec![0.0; limit];
    for (train, test) in &members {
        let y_train: Vec<f64> = train.iter().map(|&i| y[i]).collect();
        let model = Pls::fit(&gather(x, train, columns), &y_train, limit, false)?;
        let predicted = model.predict_all_components(&gather(x, test, columns))?;
        for (a, total) in squared.iter_mut().enumerate() {
            for (t, &i) in test.iter().enumerate() {
                let r = predicted.get(a, t) - y[i];
                *total += r * r;
            }
        }
    }
    let mut best = f64::INFINITY;
    for total in squared {
        let e = (total / n as f64).sqrt();
        let e = if e.is_finite() { e } else { f64::INFINITY };
        if e < best {
            best = e;
        }
    }
    Ok(best)
}

// ------------------------------------------------------------------ MC-UVE

/// An unfitted MCUVESelector.
#[derive(Clone, Debug, PartialEq)]
pub struct McuveSelector {
    /// Keep the `k` best (None: use the threshold).
    pub top_k: Option<usize>,
    /// Keep scores strictly above it (1 unless given).
    pub threshold: f64,
    /// LVs of each PLS model (2).
    pub num_components: usize,
    /// Autoscale each PLS model (false).
    pub scale: bool,
    /// Number of subsets (100, at least 2).
    pub num_resamples: usize,
    /// Share of the units per subset (0.75, in (0, 1)).
    pub sample_fraction: f64,
    /// Seed of the private mt19937ar stream (2300).
    pub seed: u32,
    /// `GroupField`: draw whole groups; "" for rows.
    pub group_field: String,
    /// Keep the rows of each subset in the record.
    pub return_samples: bool,
}

impl Default for McuveSelector {
    fn default() -> Self {
        McuveSelector {
            top_k: None,
            threshold: 1.0,
            num_components: 2,
            scale: false,
            num_resamples: 100,
            sample_fraction: 0.75,
            seed: 2300,
            group_field: String::new(),
            return_samples: false,
        }
    }
}

/// A fitted MCUVESelector. Matrices are q x p (responses by variables).
#[derive(Clone, Debug, PartialEq)]
pub struct FittedMcuve {
    pub coefficient_mean: Mat,
    /// Sample standard deviation (n - 1) of the coefficients over the subsets.
    pub coefficient_sd: Mat,
    pub response_scores: Mat,
    /// `FeatureScores`: the maximum over responses.
    pub feature_scores: Vec<f64>,
    pub sample_rows: Vec<Vec<usize>>,
    pub mask: Vec<bool>,
}

impl FittedMcuve {
    /// The fitted properties as JSON: `featureScores`, `responseScores`,
    /// `coefficientMean`, `coefficientSD` (one array per response),
    /// `sampleRows`.
    pub fn details(&self) -> Value {
        object(vec![
            ("featureScores", numbers(&self.feature_scores)),
            ("responseScores", rows_value(&self.response_scores)),
            ("coefficientMean", rows_value(&self.coefficient_mean)),
            ("coefficientSD", rows_value(&self.coefficient_sd)),
            (
                "sampleRows",
                Value::Array(self.sample_rows.iter().map(|r| counts(r)).collect()),
            ),
        ])
    }
}

impl McuveSelector {
    /// The constructor: `threshold` (None for "not given") and `top_k` exclusive.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        top_k: Option<usize>,
        threshold: Option<f64>,
        num_components: usize,
        scale: bool,
        num_resamples: usize,
        sample_fraction: f64,
        seed: u32,
        group_field: String,
        return_samples: bool,
    ) -> Result<Self> {
        if top_k == Some(0) {
            return Err(err(
                "MATLAB:validators:mustBePositive",
                "TopK must be a positive whole number.",
            ));
        }
        if let Some(t) = threshold {
            validate_number("Threshold", t, &[Validator::Finite, Validator::Nonnegative])?;
        }
        if top_k.is_some() && threshold.is_some() {
            return Err(err(
                "patworks:featureSelection:MonteCarloCutoff",
                "Choose one TopK count or one score threshold.",
            ));
        }
        if num_components < 1 {
            return Err(err(
                "MATLAB:validators:mustBePositive",
                "NumComponents must be a positive whole number.",
            ));
        }
        if num_resamples < 2 {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "NumResamples must be at least 2.",
            ));
        }
        validate_number(
            "SampleFraction",
            sample_fraction,
            &[Validator::GreaterThan(0.0), Validator::LessThan(1.0)],
        )?;
        Ok(McuveSelector {
            top_k,
            threshold: threshold.unwrap_or(1.0),
            num_components,
            scale,
            num_resamples,
            sample_fraction,
            seed,
            group_field,
            return_samples,
        })
    }

    /// Fit on `x` and the n x q responses `y`.
    pub fn fit(&self, x: &Mat, y: &Mat, groups: Option<&[u64]>) -> Result<FittedMcuve> {
        let (n, p) = (x.rows, x.cols);
        let q = y.cols;
        if y.rows != n || q == 0 {
            return Err(err(
                "patworks:featureSelection:MonteCarloResponse",
                format!(
                    "Supply one response row per sample: {n} rows, {} response rows.",
                    y.rows
                ),
            ));
        }
        check_finite(x, Some(y))?;
        let response_varies = (0..q).any(|r| (0..n).any(|i| y.get(i, r) != y.get(0, r)));
        if !response_varies {
            return Err(err(
                "patworks:featureSelection:MonteCarloResponse",
                "At least one calibration response must vary.",
            ));
        }
        let labels = group_labels(
            &self.group_field,
            groups,
            "patworks:featureSelection:MonteCarloGroups",
        )?;
        let (units, unit_count) =
            resolve_units(n, labels, "patworks:featureSelection:MonteCarloGroups")?;
        let draw_count = (unit_count as i64 - 1)
            .min(((unit_count as f64 * self.sample_fraction).round() as i64).max(1));
        if draw_count < 1 {
            return Err(err(
                "patworks:featureSelection:MonteCarloSamples",
                "At least two independent sampling units are required.",
            ));
        }
        let draw_count = draw_count as usize;
        let a = self.num_components;
        let mut stream = Mt19937::matlab(self.seed);
        let mut mean = Mat::zeros(q, p);
        let mut squared = Mat::zeros(q, p);
        let mut sample_rows = Vec::new();
        let all: Vec<usize> = (0..p).collect();
        for run in 1..=self.num_resamples {
            let rows = sample_unit_rows(&mut stream, &units, unit_count, draw_count);
            let varying = varying_columns(x, &rows, &all);
            let columns: Vec<usize> = (0..p).filter(|&j| varying[j]).collect();
            let varying_y: Vec<usize> = (0..q)
                .filter(|&r| rows.iter().any(|&i| y.get(i, r) != y.get(rows[0], r)))
                .collect();
            if (rows.len() - 1).min(columns.len()) < a || varying_y.is_empty() {
                return Err(err(
                    "patworks:featureSelection:MonteCarloRank",
                    format!("Draw {run} cannot fit {a} components to its varying training data."),
                ));
            }
            let block = gather(x, &rows, &columns);
            let response = gather(y, &rows, &varying_y);
            // q' x p' coefficients in original units.
            let (coef, stable) = if varying_y.len() == 1 {
                let model = Pls::fit(&block, &response.data, a, self.scale)?;
                (
                    Mat::new(1, columns.len(), model.coef)?,
                    model.max_stable_components,
                )
            } else {
                let options = Pls2Options {
                    num_components: a,
                    scale: self.scale,
                    ..Pls2Options::default()
                };
                let model = Pls2::fit(&block, &response, &options)?;
                (model.coef, model.max_stable_components)
            };
            if stable < a {
                return Err(err(
                    "patworks:featureSelection:MonteCarloRank",
                    format!("Draw {run} supplied {stable} stable components of {a} requested."),
                ));
            }
            let mut slopes = Mat::zeros(q, p);
            for (r_out, &r) in varying_y.iter().enumerate() {
                for (c, &j) in columns.iter().enumerate() {
                    slopes.data[r * p + j] = coef.get(r_out, c);
                }
            }
            // Welford: mean += delta / run; M2 += delta (slope - new mean).
            for k in 0..q * p {
                let delta = slopes.data[k] - mean.data[k];
                mean.data[k] += delta / run as f64;
                squared.data[k] += delta * (slopes.data[k] - mean.data[k]);
            }
            if self.return_samples {
                sample_rows.push(rows);
            }
        }
        let denominator = (self.num_resamples - 1) as f64;
        let mut sd = Mat::zeros(q, p);
        let mut scores = Mat::zeros(q, p);
        for k in 0..q * p {
            sd.data[k] = (squared.data[k].max(0.0) / denominator).sqrt();
            scores.data[k] = if sd.data[k] == 0.0 && mean.data[k] == 0.0 {
                0.0
            } else {
                mean.data[k].abs() / sd.data[k]
            };
        }
        let feature_scores: Vec<f64> = (0..p)
            .map(|j| {
                (0..q)
                    .map(|r| scores.get(r, j))
                    .fold(f64::NEG_INFINITY, f64::max)
            })
            .collect();
        // Constant columns are never eligible (scoreSupportMask's eligibleMask).
        let all_rows: Vec<usize> = (0..n).collect();
        let varying = varying_columns(x, &all_rows, &all);
        let eligible_scores: Vec<f64> = feature_scores
            .iter()
            .zip(&varying)
            .map(|(s, v)| if *v { *s } else { f64::NAN })
            .collect();
        let mask = score_support_mask(&eligible_scores, self.threshold, self.top_k)?;
        if !mask.iter().any(|m| *m) {
            return Err(err(
                "patworks:featureSelection:MonteCarloEmpty",
                "No wavelength exceeds the requested stability threshold.",
            ));
        }
        Ok(FittedMcuve {
            coefficient_mean: mean,
            coefficient_sd: sd,
            response_scores: scores,
            feature_scores,
            sample_rows,
            mask,
        })
    }

    /// `seed` from a number, with the constructor's range check.
    pub fn seed_from(value: f64) -> Result<u32> {
        seed_of(value)
    }
}

// ------------------------------------------------------------------ SPA

/// An unfitted SPASelector.
#[derive(Clone, Debug, PartialEq)]
pub struct SpaSelector {
    /// Number of variables K (2; at most min(n - 1, p)).
    pub num_variables: usize,
    /// First variable (0-based); None: the largest centred norm.
    pub start_index: Option<usize>,
}

impl Default for SpaSelector {
    fn default() -> Self {
        SpaSelector {
            num_variables: 2,
            start_index: None,
        }
    }
}

/// A fitted SPASelector.
#[derive(Clone, Debug, PartialEq)]
pub struct FittedSpa {
    /// `ProjectionOrder`: the K chosen variables in the order chosen (0-based).
    pub projection_order: Vec<usize>,
    /// `ResidualNorms`: each one's norm after projecting out earlier choices.
    pub residual_norms: Vec<f64>,
    pub mask: Vec<bool>,
}

impl FittedSpa {
    /// The fitted properties as JSON: `projectionOrder`, `residualNorms`.
    pub fn details(&self) -> Value {
        object(vec![
            ("projectionOrder", counts(&self.projection_order)),
            ("residualNorms", numbers(&self.residual_norms)),
        ])
    }
}

impl SpaSelector {
    pub fn validate(&self) -> Result<()> {
        if self.num_variables < 1 {
            return Err(err(
                "MATLAB:validators:mustBePositive",
                "NumVariables must be a positive whole number.",
            ));
        }
        Ok(())
    }

    /// Fit on `x` (responses are not used).
    pub fn fit(&self, x: &Mat) -> Result<FittedSpa> {
        self.fit_with_drift(x, 1e-6)
    }

    /// The chain with `orthogonalizeColumn`'s drift limit `drift` (PATworks:
    /// 1e-6 of the column's norm). When the tracked norm of the chosen
    /// candidate differs from its re-orthogonalised norm by more than that,
    /// every residual norm is recomputed and the candidate chosen again.
    /// With the 1e-6 limit this is unreachable in practice: the tracked
    /// norms lose at most about sqrt(K eps) of the column norm after K
    /// steps (rounding of `normSq - proj^2`), about 1e-8 for any chain of
    /// spectra, so the refresh needs ~10^4 times more rounding than a
    /// chain can accumulate. Tests reach it with a negative limit.
    pub(crate) fn fit_with_drift(&self, x: &Mat, drift: f64) -> Result<FittedSpa> {
        self.validate()?;
        check_finite(x, None)?;
        let (n, p) = (x.rows, x.cols);
        let k_total = self.num_variables;
        if k_total > (n - 1).min(p) {
            return Err(err(
                "patworks:featureSelection:ProjectionRank",
                "Requested more columns than the maximum centered rank.",
            ));
        }
        if self.start_index.is_some_and(|s| s >= p) {
            return Err(err(
                "patworks:featureSelection:ProjectionStart",
                "Starting column exceeds the predictor width.",
            ));
        }
        // Column-major centred copy: column j is xc[j*n..(j+1)*n].
        let means = x.column_means();
        let mut xc = vec![0.0; n * p];
        for i in 0..n {
            for (j, v) in x.row(i).iter().enumerate() {
                xc[j * n + i] = v - means[j];
            }
        }
        let col = |xc: &[f64], j: usize| -> Vec<f64> { xc[j * n..(j + 1) * n].to_vec() };
        let mut norm_sq: Vec<f64> = (0..p)
            .map(|j| dot(&xc[j * n..(j + 1) * n], &xc[j * n..(j + 1) * n]))
            .collect();
        let initial: Vec<f64> = norm_sq.iter().map(|s| s.sqrt()).collect();
        let largest = initial.iter().fold(f64::NEG_INFINITY, |m, v| m.max(*v));
        let threshold = n.max(p) as f64 * spacing(largest);
        let mut chosen = vec![false; p];
        let mut basis: Vec<Vec<f64>> = Vec::with_capacity(k_total);
        let mut order = Vec::with_capacity(k_total);
        let mut norms = Vec::with_capacity(k_total);
        let argmax = |values: &[f64]| -> usize {
            let mut best = 0;
            for (j, v) in values.iter().enumerate() {
                if *v > values[best] {
                    best = j;
                }
            }
            best
        };
        // v - Q (Q' v)
        let project_out = |basis: &[Vec<f64>], v: &mut [f64]| {
            let coefficients: Vec<f64> = basis.iter().map(|q| dot(q, v)).collect();
            for (i, vi) in v.iter_mut().enumerate() {
                let mut s = 0.0;
                for (q, c) in basis.iter().zip(&coefficients) {
                    s += q[i] * c;
                }
                *vi -= s;
            }
        };
        for k in 0..k_total {
            for j in 0..p {
                if chosen[j] {
                    norm_sq[j] = f64::NEG_INFINITY;
                }
            }
            let mut column = match (k, self.start_index) {
                (0, Some(s)) => s,
                _ => argmax(&norm_sq),
            };
            // orthogonalizeColumn(Xc, column, basis, normSq(column), initialNorms(column), -1)
            let mut v = col(&xc, column);
            let mut refresh = false;
            if !basis.is_empty() {
                project_out(&basis, &mut v);
                project_out(&basis, &mut v);
            }
            let mut exact = crate::matrix::norm(&v);
            if !basis.is_empty() {
                let tracked = norm_sq[column].max(0.0).sqrt();
                refresh = (tracked - exact).abs() > drift * initial[column];
            }
            if refresh {
                for j in 0..p {
                    let mut r = col(&xc, j);
                    project_out(&basis, &mut r);
                    norm_sq[j] = if chosen[j] {
                        f64::NEG_INFINITY
                    } else {
                        dot(&r, &r)
                    };
                }
                column = argmax(&norm_sq);
                v = col(&xc, column);
                project_out(&basis, &mut v);
                exact = crate::matrix::norm(&v);
            }
            if exact <= threshold {
                return Err(err(
                    "patworks:featureSelection:ProjectionRank",
                    "The requested chain exceeds the available numerical rank or starts at a constant band.",
                ));
            }
            chosen[column] = true;
            order.push(column);
            norms.push(exact);
            let direction: Vec<f64> = v.iter().map(|vi| vi / exact).collect();
            if k + 1 < k_total {
                for (j, s) in norm_sq.iter_mut().enumerate() {
                    let proj = dot(&direction, &xc[j * n..(j + 1) * n]);
                    *s = (*s - proj * proj).max(0.0);
                }
            }
            basis.push(direction);
        }
        Ok(FittedSpa {
            projection_order: order,
            residual_norms: norms,
            mask: chosen,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spa_release013_case() {
        // Release013SelectionTest: x=[-1;0;1;0]; z=[0;1;0;-1]; X=[x,2*x,3*z];
        // SPASelector(NumVariables=2,StartIndex=3) -> ProjectionOrder [3 2].
        let x = Mat::new(
            4,
            3,
            vec![
                -1.0, -2.0, 0.0, 0.0, 0.0, 3.0, 1.0, 2.0, 0.0, 0.0, 0.0, -3.0,
            ],
        )
        .unwrap();
        let fit = SpaSelector {
            num_variables: 2,
            start_index: Some(2),
        }
        .fit(&x)
        .unwrap();
        assert_eq!(fit.projection_order, vec![2, 1]);
        assert_eq!(fit.mask, vec![false, true, true]);
        // SPASelector(NumVariables=2).fit([x x]) -> ProjectionRank.
        let xx = Mat::new(4, 2, vec![-1.0, -1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0]).unwrap();
        assert_eq!(
            SpaSelector::default().fit(&xx).unwrap_err().id,
            "patworks:featureSelection:ProjectionRank"
        );
    }

    #[test]
    fn spa_refresh_branch_gives_the_same_chain() {
        // Force the refresh at every step (a negative drift limit): the
        // recomputed residual norms choose the same chain as the tracked ones.
        let mut s = 11u64;
        let mut rnd = || {
            s = (s * 1103515245 + 12345) % 2147483648;
            s as f64 / 2147483648.0 - 0.5
        };
        let mut x = Mat::zeros(12, 30);
        for v in x.data.iter_mut() {
            *v = rnd();
        }
        for start in [None, Some(4)] {
            let spa = SpaSelector {
                num_variables: 9,
                start_index: start,
            };
            let tracked = spa.fit(&x).unwrap();
            let refreshed = spa.fit_with_drift(&x, -1.0).unwrap();
            assert_eq!(tracked.projection_order, refreshed.projection_order);
            for (a, b) in tracked.residual_norms.iter().zip(&refreshed.residual_norms) {
                assert!((a - b).abs() <= 1e-12 * a, "{a} vs {b}");
            }
        }
    }

    #[test]
    fn cars_inner_folds_are_venetian_over_at_most_units_folds() {
        // mod(unit - 1, min(NumFolds, units)) + 1
        assert_eq!(
            inner_folds(&[0, 1, 2, 0, 1, 2], 3, 5),
            (vec![0, 1, 2, 0, 1, 2], 3)
        );
        assert_eq!(
            inner_folds(&[0, 1, 2, 3, 4, 5, 6], 7, 5),
            (vec![0, 1, 2, 3, 4, 0, 1], 5)
        );
    }

    #[test]
    fn option_validators_give_matlab_identifiers() {
        let id = |r: Result<()>| r.unwrap_err().id;
        assert_eq!(
            id(validate_number("Seed", -1.0, &SEED_RULES)),
            "MATLAB:validators:mustBeNonnegative"
        );
        assert_eq!(
            id(validate_number("Seed", 1.5, &SEED_RULES)),
            "MATLAB:validators:mustBeInteger"
        );
        assert_eq!(
            id(validate_number("Seed", 2f64.powi(32), &SEED_RULES)),
            "MATLAB:validators:mustBeLessThanOrEqual"
        );
        let cars = |f: f64| {
            CarsSelector {
                sample_fraction: f,
                ..Default::default()
            }
            .validate()
            .unwrap_err()
            .id
        };
        assert_eq!(cars(0.0), "MATLAB:validators:mustBeGreaterThan");
        assert_eq!(cars(-0.5), "MATLAB:validators:mustBeGreaterThan");
        assert_eq!(cars(1.5), "MATLAB:validators:mustBeLessThanOrEqual");
        let d = McuveSelector::default();
        let mcuve = |f: f64| {
            McuveSelector::new(None, None, 2, false, 100, f, d.seed, String::new(), false)
                .unwrap_err()
                .id
        };
        assert_eq!(mcuve(0.0), "MATLAB:validators:mustBeGreaterThan");
        assert_eq!(mcuve(1.0), "MATLAB:validators:mustBeLessThan");
    }

    #[test]
    fn wavelength_draws_follow_histcounts_bins() {
        // Weights 4, 2, 2 on columns 7, 3, 5: edges 0.5, 0.75, 1.
        let mut s = Mt19937::matlab(0);
        let picked = sample_wavelengths(&mut s, &[7, 3, 5], &[4.0, 2.0, 2.0], 5);
        // rng default; rand(5,1) = .8147 .9058 .1270 .9134 .6324:
        // bins 3, 3, 1, 3, 2 -> columns 5, 7, 3.
        assert_eq!(picked, vec![3, 5, 7]);
    }
}
