//! `patworks.doe.design`: planned experiments with replicates, centre runs,
//! forced runs, constraints, blocks, whole plots and a randomised run order.
//!
//! Families whose code is in PATworks itself (`design.m`), ported line by
//! line: full factorial, simplex-lattice mixture (Scheffe 1958), Latin
//! hypercube (McKay, Beckman and Conover 1979) and the candidate handling of
//! D-optimal plans. Four families call the Statistics Toolbox there, whose
//! source is not available; they are built here from published definitions:
//!
//! | Family | Source | Not verified against MATLAB |
//! |---|---|---|
//! | fractional factorial (`fracfact`) | Box, Hunter and Hunter (1978), Statistics for Experimenters: columns are products of the +-1 columns of the generator letters | row order equals MathWorks' two printed examples (a b c abc; a b c d bcd acd); letters with a gap ("a c ac") are taken as two letters, 4 runs; signs and repeated letters are refused |
//! | central composite, faced (`ccdesign`) | Box and Wilson (1951), JRSS B 13, 1-45: the 2^p cube, then -1 and +1 on each axis. The axial distance is 1 by definition of "faced", so it is not rotatable | row order equals the 14 printed rows for three factors |
//! | Box-Behnken (`bbdesign`) | Box and Behnken (1960), Technometrics 2, 455-475, Table 4 for 6, 7, 9, 10, 11, 12 and 16 factors; all pairs for 3, 4 and 5 (in the paper) and for the others (not in the paper: it follows from the run count in `design.m`) | the order of the rows, and for 11 factors which half of each 2^5 is run (the paper does not print the sign; here the fifth is the product of the four others) |
//! | D-optimal (`candexch`) | Fedorov (1972), Cook and Nachtsheim (1980), see [`crate::d_optimal`] | the plan a seed gives, its row order, the run order after it |
//!
//! Without a centre run no Box-Behnken plan can estimate the full quadratic
//! model, and `center_points` defaults to 0 as in PATworks.
//!
//! Random draws are MATLAB's `RandStream('mt19937ar', 'Seed', s)`: `rand`
//! bit for bit, `randperm(n)` as the order of `n` sorted `rand` draws, which
//! reproduces MATLAB's published outputs for n up to 10 and was not compared
//! for larger n (nor whether `randperm(1)` uses a draw, which matters with
//! `hard_to_change`). Latin hypercubes and run orders are therefore expected,
//! not proven, to equal PATworks' for a seed; D-optimal plans and the run
//! orders after them are not.
//!
//! Settings are compared exactly after coding, with PATworks' arithmetic.
//! The middle of a factor's range is reached by three routes: the default
//! D-optimal grid, `center_points`, and a number typed in `forced_runs`. For
//! bounds with decimals they can differ by a rounding step and then count as
//! different settings, for `avoid_duplicates` and for `replicate_group`. A
//! centre run misses the grid's middle for about 1 in 100 such bounds
//! ([3.6, 29.9]: 16.75 and 16.750000000000004), a forced run for about 1 in 4
//! ([4.67, 7.89]: 6.28 and 6.279999999999999). What always agrees is the same
//! number typed twice: declare the factor's levels as low, middle, high and
//! give the centre in `forced_runs` with the same middle. Declared levels
//! with `center_points` do not help.
//!
//! Settings travel as matrices with one column per factor: physical values,
//! and for a categorical factor the 1-based index of its level.

use crate::d_optimal::{ExchangeSearch, Selection};
use crate::doe::{
    design_diagnostics, eps, householder, model_matrix, singular_rank, DesignDiagnostics, Factor,
    FactorKind, Model, ModelMatrix,
};
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::permutation::randperm;
use crate::registration::linspace;
use crate::sort::sort_indices_by;
use std::cmp::Ordering;

/// Largest matrix (runs or candidates times factors or model terms) a plan
/// may need: 2^23 values, 64 MiB a copy. This port's limit; PATworks has none.
pub const MAX_VALUES: usize = 1 << 23;

fn err(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

fn run_budget(message: &str) -> Error {
    err("patworks:doe:RunBudget", message)
}

pub(crate) fn check_values(what: &str, rows: f64, cols: usize) -> Result<()> {
    if rows * cols as f64 > MAX_VALUES as f64 {
        return Err(err(
            "patworks:doe:TooLarge",
            format!(
                "{what} would hold {rows:.0} x {cols} values; at most {MAX_VALUES} are allowed."
            ),
        ));
    }
    Ok(())
}

// ------------------------------------------------------------ factor schema

/// A declared factor (`FactorSchema`, already validated by the caller).
#[derive(Clone, Debug, PartialEq)]
pub struct SchemaFactor {
    pub name: String,
    pub kind: FactorKind,
    /// Physical bounds (ignored for a categorical factor).
    pub bounds: [f64; 2],
    /// Declared numeric candidate levels; empty for none.
    pub levels: Vec<f64>,
}

impl SchemaFactor {
    fn is_mixture(&self) -> bool {
        matches!(self.kind, FactorKind::Mixture(_))
    }
}

/// The factors of a plan, with `FactorSchema`'s coding.
#[derive(Clone, Debug, PartialEq)]
pub struct Schema {
    pub factors: Vec<SchemaFactor>,
}

impl Schema {
    pub fn new(factors: Vec<SchemaFactor>) -> Result<Schema> {
        if factors.is_empty() {
            return Err(err(
                "patworks:doe:FactorNames",
                "A plan needs at least one factor.",
            ));
        }
        for f in &factors {
            let [low, high] = f.bounds;
            let numeric = !matches!(f.kind, FactorKind::Categorical(_));
            if numeric && !(low.is_finite() && high.is_finite() && low < high) {
                return Err(err(
                    "patworks:doe:FactorBounds",
                    "Numeric factors need finite increasing bounds.",
                ));
            }
        }
        Ok(Schema { factors })
    }

    pub fn len(&self) -> usize {
        self.factors.len()
    }

    pub fn is_empty(&self) -> bool {
        self.factors.is_empty()
    }

    /// The factors as the model matrix needs them.
    pub fn model_factors(&self) -> Vec<Factor> {
        self.factors
            .iter()
            .map(|f| Factor {
                name: f.name.clone(),
                kind: f.kind.clone(),
            })
            .collect()
    }

    /// Members of each mixture group, groups in order of first appearance.
    pub fn mixture_groups(&self) -> Vec<Vec<usize>> {
        let mut groups: Vec<(&str, Vec<usize>)> = Vec::new();
        for (k, f) in self.factors.iter().enumerate() {
            if let FactorKind::Mixture(name) = &f.kind {
                match groups.iter_mut().find(|g| g.0 == name) {
                    Some(g) => g.1.push(k),
                    None => groups.push((name, vec![k])),
                }
            }
        }
        groups.into_iter().map(|g| g.1).collect()
    }

    fn check_columns(&self, runs: &Mat) -> Result<()> {
        if runs.cols != self.len() {
            return Err(err(
                "patworks:doe:FactorNames",
                "Run columns must match the declared factor names.",
            ));
        }
        Ok(())
    }

    /// `encode`: physical settings to coded ones, checked.
    pub fn encode(&self, runs: &Mat) -> Result<Mat> {
        self.check_columns(runs)?;
        let mut out = runs.clone();
        for (k, f) in self.factors.iter().enumerate() {
            let [low, high] = f.bounds;
            let mut tolerance = 1e-12;
            if f.kind == FactorKind::Continuous {
                let mut precision = eps(low).max(eps(high));
                if (high - low).is_finite() {
                    precision = precision.min(eps(high - low));
                }
                tolerance = 8.0 * precision;
            }
            for i in 0..runs.rows {
                let v = runs.get(i, k);
                if let FactorKind::Categorical(levels) = &f.kind {
                    if !(v >= 1.0 && v <= levels.len() as f64 && v.fract() == 0.0) {
                        return Err(err(
                            "patworks:doe:FactorLevel",
                            "An unknown category was supplied.",
                        ));
                    }
                    continue;
                }
                if !(v.is_finite() && v >= low - tolerance && v <= high + tolerance) {
                    return Err(err(
                        "patworks:doe:FactorBounds",
                        "Numeric settings must be finite columns in physical bounds.",
                    ));
                }
                if f.kind == FactorKind::Continuous {
                    out.row_mut(i)[k] = 2.0 * (v - low) / (high - low) - 1.0;
                }
            }
        }
        for group in self.mixture_groups() {
            for i in 0..runs.rows {
                let sum: f64 = group.iter().map(|&k| runs.get(i, k)).sum();
                if (sum - 1.0).abs() > 1e-10 {
                    return Err(err(
                        "patworks:doe:MixtureSum",
                        "Mixture fractions in each group must sum to one.",
                    ));
                }
            }
        }
        Ok(out)
    }

    /// `decode`: coded settings to physical ones, checked; nothing is clipped.
    pub fn decode(&self, coded: &Mat) -> Result<Mat> {
        self.check_columns(coded)?;
        let mut out = coded.clone();
        for (k, f) in self.factors.iter().enumerate() {
            if f.kind == FactorKind::Continuous {
                let [low, high] = f.bounds;
                for i in 0..coded.rows {
                    out.row_mut(i)[k] = low + (coded.get(i, k) + 1.0) * (high - low) / 2.0;
                }
            }
        }
        self.encode(&out)?;
        Ok(out)
    }
}

// ------------------------------------------------------------ families

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    FullFactorial,
    FractionalFactorial,
    CentralComposite,
    BoxBehnken,
    LatinHypercube,
    DOptimal,
    Mixture,
}

impl Family {
    const ALL: [Family; 7] = [
        Family::FullFactorial,
        Family::FractionalFactorial,
        Family::CentralComposite,
        Family::BoxBehnken,
        Family::LatinHypercube,
        Family::DOptimal,
        Family::Mixture,
    ];

    pub fn parse(text: &str) -> Result<Family> {
        Family::ALL
            .into_iter()
            .find(|f| f.name() == text)
            .ok_or_else(|| {
                err(
                    "MATLAB:validators:mustBeMember",
                    format!("\"{text}\" is not a design family."),
                )
            })
    }

    pub fn name(self) -> &'static str {
        match self {
            Family::FullFactorial => "full-factorial",
            Family::FractionalFactorial => "fractional-factorial",
            Family::CentralComposite => "central-composite",
            Family::BoxBehnken => "box-behnken",
            Family::LatinHypercube => "latin-hypercube",
            Family::DOptimal => "d-optimal",
            Family::Mixture => "mixture",
        }
    }
}

fn candidate_budget(count: f64, limit: usize) -> Result<()> {
    if count > limit as f64 {
        return Err(err(
            "patworks:doe:CandidateBudget",
            format!(
                "The requested design has {count:.0} settings, more than MaxCandidates ({limit})."
            ),
        ));
    }
    Ok(())
}

/// The compositions of `total` into `parts` whole parts: first part
/// ascending and slowest.
fn compositions(total: usize, parts: usize) -> Vec<Vec<f64>> {
    if parts == 1 {
        return vec![vec![total as f64]];
    }
    (0..=total)
        .flat_map(|first| {
            compositions(total - first, parts - 1)
                .into_iter()
                .map(move |rest| {
                    let mut row = vec![first as f64];
                    row.extend(rest);
                    row
                })
        })
        .collect()
}

/// `gridRuns`: levels (declared, or two or three between the bounds),
/// category labels and mixture lattices crossed, first factor fastest;
/// physical settings.
fn grid_runs(schema: &Schema, degree: usize, three_levels: bool, limit: usize) -> Result<Mat> {
    let p = schema.len();
    let groups = schema.mixture_groups();
    let mut units: Vec<(Vec<usize>, Vec<Vec<f64>>)> = Vec::new();
    for (k, f) in schema.factors.iter().enumerate() {
        if f.is_mixture() {
            let Some(members) = groups.iter().find(|g| g[0] == k) else {
                continue; // handled with its group's first member
            };
            let m = members.len();
            // binomial(degree + m - 1, m - 1)
            let expected = (1..m).fold(1.0, |c, i| c * (degree as f64 + i as f64) / i as f64);
            if expected > limit as f64 + 1e-6 {
                return Err(err(
                    "patworks:doe:CandidateBudget",
                    "Mixture lattice exceeds MaxCandidates.",
                ));
            }
            check_values("The mixture lattice", expected, m)?;
            let lattice = compositions(degree, m)
                .into_iter()
                .map(|row| row.iter().map(|v| v / degree as f64).collect::<Vec<f64>>())
                .filter(|row| {
                    row.iter().zip(members).all(|(v, &j)| {
                        let [low, high] = schema.factors[j].bounds;
                        *v >= low - 1e-12 && *v <= high + 1e-12
                    })
                })
                .collect();
            units.push((members.clone(), lattice));
        } else {
            let [low, high] = f.bounds;
            let values: Vec<f64> = match &f.kind {
                FactorKind::Categorical(labels) => (1..=labels.len()).map(|v| v as f64).collect(),
                _ => {
                    let physical = if f.levels.is_empty() {
                        linspace(low, high, if three_levels { 3 } else { 2 })
                    } else {
                        f.levels.clone()
                    };
                    physical
                        .iter()
                        .map(|v| 2.0 * (v - low) / (high - low) - 1.0)
                        .collect()
                }
            };
            units.push((vec![k], values.into_iter().map(|v| vec![v]).collect()));
        }
    }
    let count: f64 = units.iter().map(|u| u.1.len() as f64).product();
    if count < 1.0 {
        return Err(err(
            "patworks:doe:NoFeasibleRuns",
            "The selected mixture lattice has no feasible settings.",
        ));
    }
    candidate_budget(count, limit)?;
    check_values("The candidate grid", count, p)?;
    let mut coded = Mat::zeros(count as usize, p);
    let mut previous = 1;
    for (columns, values) in &units {
        for i in 0..coded.rows {
            let value = &values[i / previous % values.len()];
            for (&j, &v) in columns.iter().zip(value) {
                coded.row_mut(i)[j] = v;
            }
        }
        previous *= values.len();
    }
    schema.decode(&coded)
}

/// The 2^k table of -1 and +1, first column slowest.
fn two_level(k: usize) -> Vec<Vec<f64>> {
    (0..1usize << k)
        .map(|i| {
            (0..k)
                .map(|j| if i >> (k - 1 - j) & 1 == 1 { 1.0 } else { -1.0 })
                .collect()
        })
        .collect()
}

/// The words of a generator text as sets of letters (bit 0 is `a`, bit 26 is
/// `A`).
fn generator_words(generators: &str) -> Result<Vec<u64>> {
    let mut words = Vec::new();
    for word in generators.split_whitespace() {
        let mut mask = 0u64;
        for c in word.chars() {
            let bit = match c {
                'a'..='z' => c as u32 - 'a' as u32,
                'A'..='Z' => c as u32 - 'A' as u32 + 26,
                _ => 64,
            };
            if bit == 64 || mask >> bit & 1 == 1 {
                return Err(err(
                    "patworks:doe:Generators",
                    format!("Generator \"{word}\": use each of the letters a to z and A to Z at most once per word, words apart by spaces."),
                ));
            }
            mask |= 1 << bit;
        }
        words.push(mask);
    }
    if words.is_empty() {
        return Err(err(
            "patworks:doe:Generators",
            "Fractional factorial planning requires explicit generators.",
        ));
    }
    Ok(words)
}

fn word_text(mask: u64) -> String {
    ('a'..='z')
        .chain('A'..='Z')
        .enumerate()
        .filter(|(bit, _)| mask >> bit & 1 == 1)
        .map(|(_, c)| c)
        .collect()
}

/// `fracfact(generators)`: 2^K rows for K distinct letters, the first letter
/// (a to z, then A to Z) slowest, one column per word.
pub fn fractional_factorial(generators: &str, factors: usize, limit: usize) -> Result<Mat> {
    let words = generator_words(generators)?;
    let letters = words.iter().fold(0, |all, w| all | w);
    let bits: Vec<u32> = (0..52).filter(|b| letters >> b & 1 == 1).collect();
    let count = 2f64.powi(bits.len() as i32);
    candidate_budget(count, limit)?;
    if words.len() != factors {
        return Err(err(
            "patworks:doe:Generators",
            "The generator must supply one column per factor.",
        ));
    }
    check_values("The design", count, factors)?;
    let mut out = Mat::zeros(count as usize, factors);
    for (i, base) in two_level(bits.len()).iter().enumerate() {
        for (o, word) in out.row_mut(i).iter_mut().zip(&words) {
            *o = bits
                .iter()
                .zip(base)
                .filter(|(b, _)| word >> **b & 1 == 1)
                .map(|(_, v)| v)
                .product();
        }
    }
    Ok(out)
}

/// The confounding pattern: every main effect and two-factor interaction,
/// and which of them share a column (`fracfact`'s second output at its
/// default `MaxInt=2`, with the factors' own names).
#[derive(Clone, Debug, PartialEq)]
pub struct Confounding {
    /// `A`, `A*B`, main effects first.
    pub terms: Vec<String>,
    /// The letters of each effect's column; empty for a constant column.
    pub words: Vec<String>,
    /// Alias group of each effect.
    pub group: Vec<usize>,
    /// The effects of each group; groups in order of first appearance.
    pub groups: Vec<Vec<usize>>,
}

impl Confounding {
    /// `A*B + C*D`: everything that shares the effect's column.
    pub fn text(&self, effect: usize) -> String {
        let names: Vec<&str> = self.groups[self.group[effect]]
            .iter()
            .map(|&e| self.terms[e].as_str())
            .collect();
        names.join(" + ")
    }
}

pub fn confounding(generators: &str, names: &[String]) -> Result<Confounding> {
    let words = generator_words(generators)?;
    let p = words.len();
    if p != names.len() {
        return Err(err(
            "patworks:doe:Generators",
            "The generator must supply one column per factor.",
        ));
    }
    let mut terms = names.to_vec();
    let mut masks = words.clone();
    for a in 0..p {
        for b in a + 1..p {
            terms.push(format!("{}*{}", names[a], names[b]));
            masks.push(words[a] ^ words[b]);
        }
    }
    let group = first_appearance_codes(&masks);
    let mut groups = vec![Vec::new(); group.iter().max().map_or(0, |g| g + 1)];
    for (effect, &g) in group.iter().enumerate() {
        groups[g].push(effect);
    }
    Ok(Confounding {
        words: masks.iter().map(|&m| word_text(m)).collect(),
        terms,
        group,
        groups,
    })
}

/// `ccdesign(p, Type="faced", Fraction=0, Center=0)`.
pub fn central_composite(p: usize, limit: usize) -> Result<Mat> {
    let count = 2f64.powi(p.min(1000) as i32) + 2.0 * p as f64;
    candidate_budget(count, limit)?;
    if p < 2 {
        return Err(err(
            "patworks:doe:UnsupportedFamily",
            "A central composite design needs at least two factors.",
        ));
    }
    check_values("The design", count, p)?;
    let mut data: Vec<f64> = two_level(p).concat();
    for k in 0..p {
        for v in [-1.0, 1.0] {
            let mut row = vec![0.0; p];
            row[k] = v;
            data.extend(row);
        }
    }
    Mat::new(count as usize, p, data)
}

/// Box and Behnken (1960), Table 4: the factors varied together in each
/// block of runs. Other factor counts use all pairs.
#[rustfmt::skip]
fn box_behnken_blocks(p: usize) -> Vec<Vec<usize>> {
    let table: &[&[usize]] = match p {
        6 => &[&[1, 2, 4], &[2, 3, 5], &[3, 4, 6], &[1, 4, 5], &[2, 5, 6], &[1, 3, 6]],
        7 => &[
            &[4, 5, 6], &[1, 6, 7], &[2, 5, 7], &[1, 2, 4], &[3, 4, 7], &[1, 3, 5], &[2, 3, 6],
        ],
        9 => &[
            &[1, 4, 7], &[2, 5, 8], &[3, 6, 9], &[1, 2, 3], &[4, 5, 6], &[7, 8, 9], &[1, 5, 9],
            &[3, 4, 8], &[2, 6, 7], &[1, 6, 8], &[2, 4, 9], &[3, 5, 7], &[1, 4, 7], &[2, 5, 8],
            &[3, 6, 9],
        ],
        10 => &[
            &[2, 6, 7, 10], &[1, 2, 5, 10], &[2, 3, 7, 8], &[2, 4, 6, 9], &[1, 8, 9, 10],
            &[3, 4, 5, 10], &[1, 4, 7, 8], &[3, 5, 7, 9], &[1, 3, 6, 9], &[4, 5, 6, 8],
        ],
        11 => &[
            &[3, 7, 8, 9, 11], &[1, 4, 8, 9, 10], &[2, 5, 9, 10, 11], &[1, 3, 6, 10, 11],
            &[1, 2, 4, 7, 11], &[1, 2, 3, 5, 8], &[2, 3, 4, 6, 9], &[3, 4, 5, 7, 10],
            &[4, 5, 6, 8, 11], &[1, 5, 6, 7, 9], &[2, 6, 7, 8, 10],
        ],
        12 => &[
            &[1, 2, 5, 7], &[2, 3, 6, 8], &[3, 4, 7, 9], &[4, 5, 8, 10], &[5, 6, 9, 11],
            &[6, 7, 10, 12], &[1, 7, 8, 11], &[2, 8, 9, 12], &[1, 3, 9, 10], &[2, 4, 10, 11],
            &[3, 5, 11, 12], &[1, 4, 6, 12],
        ],
        16 => &[
            &[1, 2, 6, 9], &[3, 4, 8, 11], &[5, 10, 13, 14], &[7, 12, 15, 16], &[2, 3, 7, 10],
            &[1, 4, 5, 12], &[6, 11, 14, 15], &[8, 9, 13, 16], &[2, 5, 6, 13], &[4, 7, 8, 15],
            &[1, 9, 10, 14], &[3, 11, 12, 16], &[3, 6, 7, 14], &[1, 5, 8, 16], &[2, 10, 11, 15],
            &[4, 9, 12, 13], &[1, 3, 13, 15], &[2, 4, 14, 16], &[5, 7, 9, 11], &[6, 8, 10, 12],
            &[4, 6, 10, 16], &[3, 5, 9, 15], &[1, 7, 11, 13], &[2, 8, 12, 14],
        ],
        _ => {
            return (0..p)
                .flat_map(|a| (a + 1..p).map(move |b| vec![a, b]))
                .collect()
        }
    };
    table
        .iter()
        .map(|b| b.iter().map(|f| f - 1).collect())
        .collect()
}

/// `boxBehnkenCount`: the run counts written in `design.m`.
fn box_behnken_count(p: usize) -> f64 {
    match p {
        6 => 48.0,
        7 => 56.0,
        9 => 120.0,
        10 => 160.0,
        11 => 176.0,
        12 => 192.0,
        16 => 384.0,
        _ => 2.0 * p as f64 * (p as f64 - 1.0),
    }
}

/// `bbdesign(p, Center=0)`: block by block, the first factor of a block
/// slowest, the factors outside it at their middle.
pub fn box_behnken(p: usize, limit: usize) -> Result<Mat> {
    let count = box_behnken_count(p);
    candidate_budget(count, limit)?;
    if p < 3 {
        return Err(err(
            "patworks:doe:UnsupportedFamily",
            "A Box-Behnken design needs at least three factors.",
        ));
    }
    check_values("The design", count, p)?;
    let mut data = Vec::with_capacity(count as usize * p);
    for block in box_behnken_blocks(p) {
        // Five factors: the half fraction of 2^5 with x1 x2 x3 x4 x5 = +1.
        for mut levels in two_level(block.len().min(4)) {
            if block.len() == 5 {
                levels.push(levels.iter().product());
            }
            let mut row = vec![0.0; p];
            for (&f, v) in block.iter().zip(levels) {
                row[f] = v;
            }
            data.extend(row);
        }
    }
    Mat::new(count as usize, p, data)
}

/// One value in each of `count` equal strata per factor: `randperm(count)`,
/// then `rand(count, 1)`, factor by factor.
fn latin_hypercube(stream: &mut Mt19937, count: usize, p: usize) -> Mat {
    let mut out = Mat::zeros(count, p);
    for k in 0..p {
        for (i, stratum) in randperm(stream, count).into_iter().enumerate() {
            out.row_mut(i)[k] = stratum as f64;
        }
        for i in 0..count {
            let v = &mut out.row_mut(i)[k];
            *v = 2.0 * ((*v + stream.rand()) / count as f64) - 1.0;
        }
    }
    out
}

// ------------------------------------------------------------ rows

/// Lexicographic order of two rows over `columns` (-0 equals 0).
fn compare_rows(m: &Mat, columns: &[usize], a: usize, b: usize) -> Ordering {
    columns
        .iter()
        .map(|&k| {
            m.get(a, k)
                .partial_cmp(&m.get(b, k))
                .unwrap_or(Ordering::Equal)
        })
        .find(|o| *o != Ordering::Equal)
        .unwrap_or(Ordering::Equal)
}

/// `[~, ~, group] = unique(M(rows, columns), 'rows')`: the 0-based index of
/// each of `rows` among the sorted distinct settings.
fn sorted_groups(m: &Mat, columns: &[usize], rows: &[usize]) -> Vec<usize> {
    let mut order: Vec<usize> = (0..rows.len()).collect();
    sort_indices_by(&mut order, &mut |a, b| {
        compare_rows(m, columns, rows[a], rows[b])
    });
    let mut group = vec![0; rows.len()];
    for w in 1..order.len() {
        let same = compare_rows(m, columns, rows[order[w - 1]], rows[order[w]]) == Ordering::Equal;
        group[order[w]] = group[order[w - 1]] + usize::from(!same);
    }
    group
}

/// `[~, ~, codes] = unique(labels, 'stable')`, 0-based, by sorting (there may
/// be as many labels as runs).
fn first_appearance_codes(labels: &[u64]) -> Vec<usize> {
    let mut order: Vec<usize> = (0..labels.len()).collect();
    sort_indices_by(&mut order, &mut |a, b| labels[a].cmp(&labels[b]));
    // The first row with each row's label (the sort is stable).
    let mut first = vec![0; labels.len()];
    for w in 0..order.len() {
        first[order[w]] = if w > 0 && labels[order[w - 1]] == labels[order[w]] {
            first[order[w - 1]]
        } else {
            order[w]
        };
    }
    let mut codes = vec![0; labels.len()];
    let mut next = 0;
    for i in 0..labels.len() {
        codes[i] = if first[i] == i {
            next += 1;
            next - 1
        } else {
            codes[first[i]]
        };
    }
    codes
}

fn stack(parts: &[&Mat]) -> Mat {
    Mat {
        rows: parts.iter().map(|m| m.rows).sum(),
        cols: parts[0].cols,
        data: parts.iter().flat_map(|m| m.data.iter().copied()).collect(),
    }
}

/// `randomizedOrder`: blocks in order of first appearance; inside each a
/// random order, or whole plots (the settings of `hard`) in random order
/// with the runs of each shuffled.
fn randomized_order(
    codes: &Mat,
    blocks: &[usize],
    hard: &[usize],
    stream: &mut Mt19937,
) -> Vec<usize> {
    let mut members = vec![Vec::new(); blocks.iter().max().map_or(0, |b| b + 1)];
    for (row, &block) in blocks.iter().enumerate() {
        members[block].push(row);
    }
    let mut order = Vec::with_capacity(codes.rows);
    for rows in members {
        if hard.is_empty() {
            order.extend(randperm(stream, rows.len()).into_iter().map(|i| rows[i]));
            continue;
        }
        let group = sorted_groups(codes, hard, &rows);
        let mut plots = vec![Vec::new(); group.iter().max().map_or(0, |g| g + 1)];
        for (&row, &g) in rows.iter().zip(&group) {
            plots[g].push(row);
        }
        for unit in randperm(stream, plots.len()) {
            let plot = &plots[unit];
            order.extend(randperm(stream, plot.len()).into_iter().map(|i| plot[i]));
        }
    }
    order
}

// ------------------------------------------------------------ the plan

/// `ConstraintFcn`: physical settings in, one flag per row out.
pub type Constraint<'a> = dyn FnMut(&Mat) -> Result<Vec<bool>> + 'a;

/// `design`'s options; defaults as PATworks'.
#[derive(Clone, Debug, PartialEq)]
pub struct DesignOptions {
    pub family: Family,
    /// Total runs, forced, replicated and centre runs included.
    pub num_runs: Option<f64>,
    pub replicates: usize,
    pub center_points: usize,
    /// Physical settings, one column per factor.
    pub forced_runs: Option<Mat>,
    pub candidates: Option<Mat>,
    pub model: Model,
    pub terms: Option<Vec<Vec<f64>>>,
    pub generators: String,
    pub mixture_degree: usize,
    pub num_starts: usize,
    pub avoid_duplicates: bool,
    pub max_candidates: usize,
    pub randomize: bool,
    /// One label (any code) per run in standard order; empty as none.
    pub blocks: Option<Vec<u64>>,
    pub hard_to_change: Vec<String>,
    /// 0 and 5489 are the same stream, as MATLAB's.
    pub seed: u32,
}

impl Default for DesignOptions {
    fn default() -> Self {
        DesignOptions {
            family: Family::FullFactorial,
            num_runs: None,
            replicates: 1,
            center_points: 0,
            forced_runs: None,
            candidates: None,
            model: Model::Linear,
            terms: None,
            generators: String::new(),
            mixture_degree: 3,
            num_starts: 10,
            avoid_duplicates: true,
            max_candidates: 50000,
            randomize: true,
            blocks: None,
            hard_to_change: Vec::new(),
            seed: 2300,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunType {
    Forced,
    Design,
    Center,
}

impl RunType {
    pub fn name(self) -> &'static str {
        match self {
            RunType::Forced => "forced",
            RunType::Design => "design",
            RunType::Center => "center",
        }
    }
}

/// `design`'s result. Indices are 0-based here; rows are in standard order.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    pub physical: Mat,
    pub coded: Mat,
    /// Execution order: a permutation of the rows.
    pub run_order: Vec<usize>,
    /// Block of each run, coded in order of first appearance.
    pub blocks: Vec<usize>,
    pub run_types: Vec<RunType>,
    /// Index among the sorted distinct coded settings.
    pub replicate_group: Vec<usize>,
    /// 1, 2, ... within the group, in standard order.
    pub replicate_index: Vec<usize>,
    pub model: ModelMatrix,
    pub diagnostics: DesignDiagnostics,
    /// This port's own name for the code that made the plan.
    pub engine: &'static str,
    /// Fixed families: generated settings before the constraint. D-optimal:
    /// candidates left after constraint, duplicates and fixed settings.
    pub candidate_count: usize,
    pub rejected_candidate_count: usize,
    pub forced_run_count: usize,
    pub constraint_applied: bool,
    /// D-optimal: rows of the candidate list as given (or of the default
    /// grid), before the constraint.
    pub selected_candidates: Vec<usize>,
    /// D-optimal: the search (`None` when only fixed runs were asked for).
    pub selection: Option<Selection>,
    pub confounding: Option<Confounding>,
}

fn feasible(constraint: &mut Option<&mut Constraint>, runs: &Mat) -> Result<Vec<bool>> {
    let mask = match constraint {
        Some(f) if runs.rows > 0 => f(runs)?,
        _ => return Ok(vec![true; runs.rows]),
    };
    if mask.len() != runs.rows {
        return Err(err(
            "patworks:doe:Constraint",
            "ConstraintFcn must return one logical column per run.",
        ));
    }
    Ok(mask)
}

fn kept(mask: &[bool]) -> Vec<usize> {
    (0..mask.len()).filter(|&i| mask[i]).collect()
}

fn center_runs(schema: &Schema, count: usize) -> Result<Mat> {
    let p = schema.len();
    if count == 0 {
        return Ok(Mat::zeros(0, p));
    }
    if schema
        .factors
        .iter()
        .any(|f| matches!(f.kind, FactorKind::Categorical(_)))
    {
        return Err(err(
            "patworks:doe:CenterPoints",
            "Categorical factors have no unique center; supply explicit ForcedRuns.",
        ));
    }
    check_values("The centre runs", count as f64, p)?;
    let mut values = vec![0.0; p];
    for group in schema.mixture_groups() {
        let bounds = |k: usize| schema.factors[k].bounds;
        let low: f64 = group.iter().map(|&k| bounds(k)[0]).sum();
        let capacity: f64 = group.iter().map(|&k| bounds(k)[1] - bounds(k)[0]).sum();
        for &k in &group {
            let [a, b] = bounds(k);
            values[k] = a + (1.0 - low) * (b - a) / capacity;
        }
    }
    schema.decode(&Mat {
        rows: count,
        cols: p,
        data: values.repeat(count),
    })
}

/// MATLAB's `rank([a; b]) == columns`, with an R factor of the two stacked.
fn full_rank_factor(a: &Mat, b: &Mat) -> Option<Vec<f64>> {
    let q = a.cols;
    let all = stack(&[a, b]);
    if all.rows < q {
        return None;
    }
    let r = Mat {
        rows: q,
        cols: q,
        data: householder(&all).r_by_rows(),
    };
    let (s, _, _) = singular_rank(&r);
    let tolerance = all.rows.max(q) as f64 * eps(s[0]);
    s.iter().all(|&v| v > tolerance).then_some(r.data)
}

/// A plan in the making. [`Planner::new`] does everything before the
/// D-optimal search (constraints included), [`Planner::step`] the search in
/// portions, [`Planner::finish`] the rest; the other families need no steps.
pub struct Planner {
    schema: Schema,
    options: DesignOptions,
    stream: Mt19937,
    forced: Mat,
    center: Mat,
    /// Generated runs (fixed families), or the D-optimal candidates.
    base: Mat,
    /// D-optimal: row of each candidate in the list as given.
    original: Vec<usize>,
    search: Option<ExchangeSearch>,
    engine: &'static str,
    candidate_count: usize,
    removed: usize,
    hard: Vec<usize>,
    constrained: bool,
}

impl Planner {
    pub fn new(
        schema: Schema,
        mut options: DesignOptions,
        mut constraint: Option<&mut Constraint>,
    ) -> Result<Planner> {
        // As upstream: empty means the model's own terms, and one block.
        options.terms = options.terms.filter(|t| !t.is_empty());
        options.blocks = options.blocks.filter(|b| !b.is_empty());
        let o = &options;
        let p = schema.len();
        if let Some(n) = o.num_runs {
            if !(n.is_finite() && n >= 1.0 && n.fract() == 0.0) {
                return Err(run_budget(
                    "NumRuns must be a positive integer total budget.",
                ));
            }
        }
        if o.replicates == 0 || o.mixture_degree == 0 || o.num_starts == 0 || o.max_candidates == 0
        {
            return Err(err(
                "MATLAB:validators:mustBePositive",
                "Replicates, MixtureDegree, NumStarts and MaxCandidates must be positive.",
            ));
        }
        if o.family != Family::DOptimal && o.candidates.as_ref().is_some_and(|m| m.rows > 0) {
            return Err(err(
                "patworks:doe:Candidates",
                "Candidates is supported only for d-optimal designs.",
            ));
        }
        let mut stream = Mt19937::matlab(o.seed);
        let physical_runs = |runs: &Option<Mat>| match runs {
            Some(m) if m.rows > 0 => schema.decode(&schema.encode(m)?),
            _ => Ok(Mat::zeros(0, p)),
        };
        let forced = physical_runs(&o.forced_runs)?;
        let center = center_runs(&schema, o.center_points)?;
        let fixed = stack(&[&forced, &center]);
        if feasible(&mut constraint, &fixed)?.contains(&false) {
            return Err(err(
                "patworks:doe:InfeasibleForcedRun",
                "A forced or center setting violates ConstraintFcn.",
            ));
        }
        // Runs left for the family: budget less fixed, per replicate.
        let additional = o
            .num_runs
            .map(|n| (n - fixed.rows as f64) / o.replicates as f64);
        let mut search = None;
        let mut original = Vec::new();
        let mut engine = "native";
        let (base, candidate_count, removed);
        if o.family == Family::DOptimal {
            let (Some(budget), Some(additional)) = (o.num_runs, additional) else {
                return Err(run_budget("D-optimal planning requires a total NumRuns."));
            };
            if additional < 0.0 || additional.fract() != 0.0 {
                return Err(run_budget(
                    "Budget cannot accommodate forced, replicated and center runs.",
                ));
            }
            let candidates = match &o.candidates {
                Some(m) if m.rows > 0 => {
                    let runs = physical_runs(&o.candidates)?;
                    if m.rows > o.max_candidates {
                        return Err(err(
                            "patworks:doe:CandidateBudget",
                            "Explicit candidate count exceeds MaxCandidates.",
                        ));
                    }
                    runs
                }
                _ => grid_runs(&schema, o.mixture_degree, true, o.max_candidates)?,
            };
            original = kept(&feasible(&mut constraint, &candidates)?);
            removed = candidates.rows - original.len();
            if original.is_empty() && additional > 0.0 {
                return Err(err(
                    "patworks:doe:NoFeasibleRuns",
                    "No feasible candidate settings remain.",
                ));
            }
            // The first of each distinct coded setting; with
            // AvoidDuplicates none that a fixed run already has.
            let columns: Vec<usize> = (0..p).collect();
            let coded = schema.encode(&candidates.select_rows(&original))?;
            let group = sorted_groups(&coded, &columns, &(0..coded.rows).collect::<Vec<_>>());
            let mut seen = vec![false; group.len()];
            let first: Vec<usize> = (0..group.len())
                .filter(|&i| !std::mem::replace(&mut seen[group[i]], true))
                .collect();
            original = first.iter().map(|&i| original[i]).collect();
            let coded = coded.select_rows(&first);
            let coded_fixed = schema.encode(&fixed)?;
            let factors = schema.model_factors();
            let terms = o.terms.as_deref();
            let q = model_matrix(&Mat::zeros(0, p), &factors, o.model, terms)?
                .terms
                .len();
            check_values("The candidates' model matrix", coded.rows as f64, q)?;
            check_values("The plan's model matrix", budget, q)?;
            let matrix = model_matrix(&coded, &factors, o.model, terms)?.matrix;
            let mut fixed_matrix = model_matrix(&coded_fixed, &factors, o.model, terms)?.matrix;
            let Some(r) = full_rank_factor(&matrix, &fixed_matrix) else {
                return Err(err(
                    "patworks:doe:RankDeficient",
                    "Feasible candidates cannot identify the stated model terms.",
                ));
            };
            if budget < q as f64 {
                return Err(run_budget("Total runs cannot be fewer than model terms."));
            }
            let mut keep: Vec<usize> = (0..coded.rows).collect();
            if o.avoid_duplicates && fixed.rows > 0 {
                let both = stack(&[&coded_fixed, &coded]);
                let group = sorted_groups(&both, &columns, &(0..both.rows).collect::<Vec<_>>());
                let mut taken = vec![false; both.rows];
                group[..fixed.rows].iter().for_each(|&g| taken[g] = true);
                keep.retain(|&i| !taken[group[fixed.rows + i]]);
            }
            original = keep.iter().map(|&i| original[i]).collect();
            candidate_count = keep.len();
            if o.avoid_duplicates && additional > candidate_count as f64 {
                return Err(run_budget(
                    "Not enough unique feasible candidates for the requested runs.",
                ));
            }
            base = candidates.select_rows(&original);
            if additional == 0.0 {
                engine = "native:fixed-runs";
            } else {
                engine = "patworks-online:row-exchange";
                // K copies of the plan beside the fixed runs have information
                // K (X'X + F'F / K).
                let scale = (o.replicates as f64).sqrt();
                fixed_matrix.data.iter_mut().for_each(|v| *v /= scale);
                search = Some(ExchangeSearch::new(
                    matrix.select_rows(&keep),
                    fixed_matrix,
                    &r,
                    additional as usize,
                    o.num_starts,
                    o.avoid_duplicates,
                ));
            }
        } else {
            let mixture = schema.factors.iter().any(SchemaFactor::is_mixture);
            let continuous_only = || {
                let all = schema
                    .factors
                    .iter()
                    .all(|f| f.kind == FactorKind::Continuous);
                all.then_some(()).ok_or_else(|| {
                    err(
                        "patworks:doe:UnsupportedFamily",
                        "This family supports continuous process factors only.",
                    )
                })
            };
            let runs = match o.family {
                Family::FullFactorial if mixture => {
                    return Err(err(
                        "patworks:doe:UnsupportedFamily",
                        "Use mixture or d-optimal for compositional factors.",
                    ))
                }
                Family::Mixture if !mixture => {
                    return Err(err(
                        "patworks:doe:UnsupportedFamily",
                        "A mixture design requires mixture factors.",
                    ))
                }
                Family::FullFactorial | Family::Mixture => {
                    grid_runs(&schema, o.mixture_degree, false, o.max_candidates)?
                }
                Family::LatinHypercube => {
                    continuous_only()?;
                    let Some(count) = additional else {
                        return Err(run_budget(
                            "Latin hypercube planning requires a total NumRuns.",
                        ));
                    };
                    if count < 1.0 || count.fract() != 0.0 {
                        return Err(run_budget(
                            "The LHS budget must accommodate the fixed and replicated rows.",
                        ));
                    }
                    candidate_budget(count, o.max_candidates)?;
                    check_values("The design", count, p)?;
                    schema.decode(&latin_hypercube(&mut stream, count as usize, p))?
                }
                Family::FractionalFactorial => {
                    continuous_only()?;
                    engine = "patworks-online:fractional-factorial";
                    schema.decode(&fractional_factorial(&o.generators, p, o.max_candidates)?)?
                }
                Family::CentralComposite => {
                    continuous_only()?;
                    engine = "patworks-online:central-composite:faced";
                    schema.decode(&central_composite(p, o.max_candidates)?)?
                }
                Family::BoxBehnken => {
                    continuous_only()?;
                    engine = "patworks-online:box-behnken";
                    schema.decode(&box_behnken(p, o.max_candidates)?)?
                }
                Family::DOptimal => unreachable!("handled above"),
            };
            candidate_count = runs.rows;
            let rows = kept(&feasible(&mut constraint, &runs)?);
            removed = runs.rows - rows.len();
            if rows.is_empty() {
                return Err(err(
                    "patworks:doe:NoFeasibleRuns",
                    "No feasible generated settings remain.",
                ));
            }
            base = runs.select_rows(&rows);
        }
        // Everything that can be refused without the search, before it.
        let per_replicate = match (&search, o.family, additional) {
            (None, Family::DOptimal, _) => 0.0,
            (Some(_), _, Some(additional)) => additional,
            _ => base.rows as f64,
        };
        let total = fixed.rows as f64 + per_replicate * o.replicates as f64;
        if o.num_runs.is_some_and(|budget| budget != total) {
            return Err(run_budget(
                "Feasible design size differs from the explicit total budget.",
            ));
        }
        check_values("The plan", total, p)?;
        if o.blocks.as_ref().is_some_and(|b| b.len() as f64 != total) {
            return Err(err(
                "patworks:doe:Blocks",
                "Blocks requires one finite/nonmissing label per standard-order run.",
            ));
        }
        let mut hard = Vec::new();
        for name in &o.hard_to_change {
            match schema.factors.iter().position(|f| f.name == *name) {
                Some(k) if !hard.contains(&k) => hard.push(k),
                _ => {
                    return Err(err(
                        "patworks:doe:HardToChange",
                        "Declare unique known hard-to-change factor names.",
                    ))
                }
            }
        }
        Ok(Planner {
            schema,
            stream,
            forced,
            center,
            base,
            original,
            search,
            engine,
            candidate_count,
            removed,
            hard,
            constrained: constraint.is_some(),
            options,
        })
    }

    /// Search for about `work` multiply-adds, at least one unit; true when
    /// nothing is left to do. The plan does not depend on the size of the steps.
    pub fn step(&mut self, work: f64) -> Result<bool> {
        match &mut self.search {
            Some(search) => search.step(&mut self.stream, work),
            None => Ok(true),
        }
    }

    /// Share of the search that is finished, 0 to 1.
    pub fn progress(&self) -> f64 {
        self.search.as_ref().map_or(1.0, ExchangeSearch::progress)
    }

    pub fn finish(mut self) -> Result<Plan> {
        while !self.step(f64::INFINITY)? {}
        let Planner {
            schema,
            options: o,
            mut stream,
            forced,
            center,
            mut base,
            original,
            search,
            hard,
            ..
        } = self;
        let mut selected_candidates = Vec::new();
        let mut selection = None;
        if o.family == Family::DOptimal {
            selection = search.and_then(ExchangeSearch::finish);
            let rows = selection.as_ref().map_or(&[][..], |s| &s.rows);
            selected_candidates = rows.iter().map(|&i| original[i]).collect();
            base = base.select_rows(rows);
        }
        let mut parts = vec![&forced];
        parts.extend(std::iter::repeat(&base).take(o.replicates));
        parts.push(&center);
        let physical = stack(&parts);
        let n = physical.rows;
        let coded = schema.encode(&physical)?;
        let run_types = (0..n)
            .map(|i| match i {
                i if i < forced.rows => RunType::Forced,
                i if i >= n - center.rows => RunType::Center,
                _ => RunType::Design,
            })
            .collect();
        let columns: Vec<usize> = (0..schema.len()).collect();
        let replicate_group = sorted_groups(&coded, &columns, &(0..n).collect::<Vec<_>>());
        let mut seen = vec![0; n];
        let replicate_index = replicate_group
            .iter()
            .map(|&g| {
                seen[g] += 1;
                seen[g]
            })
            .collect();
        let blocks = match &o.blocks {
            Some(labels) => first_appearance_codes(labels),
            None => vec![0; n],
        };
        let run_order = if o.randomize {
            randomized_order(&coded, &blocks, &hard, &mut stream)
        } else {
            (0..n).collect()
        };
        let factors = schema.model_factors();
        let terms = o.terms.as_deref();
        let q = model_matrix(&Mat::zeros(0, schema.len()), &factors, o.model, terms)?
            .terms
            .len();
        check_values("The plan's model matrix", n as f64, q)?;
        let model = model_matrix(&coded, &factors, o.model, terms)?;
        let diagnostics = design_diagnostics(&model.matrix, None)?;
        if o.family == Family::DOptimal && !diagnostics.is_full_rank {
            return Err(err(
                "patworks:doe:RankDeficient",
                "The selected design cannot estimate the stated model.",
            ));
        }
        let confounding = if o.family == Family::FractionalFactorial {
            let names: Vec<String> = factors.into_iter().map(|f| f.name).collect();
            Some(confounding(&o.generators, &names)?)
        } else {
            None
        };
        Ok(Plan {
            physical,
            coded,
            run_order,
            blocks,
            run_types,
            replicate_group,
            replicate_index,
            model,
            diagnostics,
            engine: self.engine,
            candidate_count: self.candidate_count,
            rejected_candidate_count: self.removed,
            forced_run_count: forced.rows,
            constraint_applied: self.constrained,
            selected_candidates,
            selection,
            confounding,
        })
    }
}

/// `patworks.doe.design(SCHEMA, ...)` in one call.
pub fn design(
    schema: Schema,
    options: DesignOptions,
    constraint: Option<&mut Constraint>,
) -> Result<Plan> {
    Planner::new(schema, options, constraint)?.finish()
}
