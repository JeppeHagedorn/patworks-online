//! `patworks.compose.ColumnTransformer` and `FeatureUnion` as one step of a
//! chain ([`crate::supervised_pipeline`]): branches that each take some of the
//! columns, run a chain of their own (or pass them on, or drop them) and are
//! joined side by side in the order declared.
//!
//! A branch is a chain, so it nests, may learn from the responses and the
//! groups, and is refitted in every training fold with everything else: a
//! composite is never moved in front of the fold loop.
//!
//! Departures from PATworks: columns can also be chosen by axis range
//! ([`Columns::Ranges`]); by name only after a feature step, because plain
//! columns have no names here; `Metadata.Branches` is not ported (a branch's
//! steps take their options directly); both nuisance matrices of a paired
//! GLSW are cut to the branch (PATworks cuts `XExternal` only, and fails).

use crate::error::{Error, Result};
use crate::json::Value;
use crate::layout::{Layout, Origin, State};
use crate::matrix::Mat;
use crate::preprocess::{PositionUnits, Step};
use crate::supervised_pipeline::{Chain, FittedChain, Opts};

/// The columns of a branch.
#[derive(Clone, Debug, PartialEq)]
pub enum Columns {
    All,
    /// 0-based, in the order wanted.
    Index(Vec<usize>),
    Mask(Vec<bool>),
    /// Output names of an earlier feature step.
    Names(Vec<String>),
    /// Axis intervals, both ends included; their union in input order, as
    /// `RangeSelector` keeps it.
    Ranges(Vec<[f64; 2]>),
}

/// What a branch does with its columns.
#[derive(Clone, Debug, PartialEq)]
pub enum Part {
    Chain(Chain),
    Passthrough,
    Drop,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Branch {
    pub name: String,
    pub part: Part,
    pub columns: Columns,
}

/// ColumnTransformer or FeatureUnion, not fitted.
#[derive(Clone, Debug, PartialEq)]
pub struct Composite {
    /// Declared as a FeatureUnion (every branch takes all columns).
    pub union: bool,
    pub branches: Vec<Branch>,
    /// `Remainder="passthrough"`: columns no branch names come last.
    pub remainder: bool,
    /// `PrefixFeatureNames`: outputs are called `BRANCH__name`.
    pub prefix_names: bool,
}

const INVALID_BRANCHES: &str = "patworks:compose:InvalidBranches";
const INVALID_NAME: &str = "patworks:compose:InvalidName";
const INVALID_TRANSFORMER: &str = "patworks:compose:InvalidTransformer";
const INVALID_COLUMNS: &str = "patworks:compose:InvalidColumns";
const INVALID_OUTPUT: &str = "patworks:compose:InvalidOutput";

/// MATLAB's `iskeyword` list: `isvarname` refuses these.
const KEYWORDS: [&str; 20] = [
    "break",
    "case",
    "catch",
    "classdef",
    "continue",
    "else",
    "elseif",
    "end",
    "for",
    "function",
    "global",
    "if",
    "otherwise",
    "parfor",
    "persistent",
    "return",
    "spmd",
    "switch",
    "try",
    "while",
];

/// MATLAB `isvarname`.
fn is_identifier(name: &str) -> bool {
    name.len() <= 63
        && name.starts_with(|c: char| c.is_ascii_alphabetic())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !KEYWORDS.contains(&name)
}

/// The composite a step object names, if it is one (`step`, `op` or `kind`).
pub fn step_name(value: &Value) -> Option<&'static str> {
    let raw = ["step", "op", "kind"]
        .iter()
        .find_map(|k| value.get_ci(k).and_then(Value::as_str))?;
    let name = raw.strip_prefix("patworks.compose.").unwrap_or(raw);
    ["ColumnTransformer", "FeatureUnion"]
        .into_iter()
        .find(|n| n.eq_ignore_ascii_case(name))
}

fn in_branch(name: &str, mut error: Error) -> Error {
    error.message = format!("Branch \"{name}\": {}", error.message);
    error
}

fn columns_error(message: impl Into<String>) -> Error {
    Error::new(INVALID_COLUMNS, message)
}

impl Columns {
    /// `"all"`, 0-based indices, a mask, `{start, end}` or a list of them, a
    /// name or a list of names.
    pub fn from_json(value: &Value) -> Result<Columns> {
        let bad = || {
            columns_error(
                "Columns must be \"all\", 0-based indices, a mask, names, or ranges { start, end } on the axis.",
            )
        };
        let range = |v: &Value| -> Result<[f64; 2]> {
            let end = |key: &str| {
                v.get_ci(key)
                    .and_then(Value::as_f64)
                    .filter(|x| x.is_finite())
                    .ok_or_else(bad)
            };
            if v.members().len() != 2 {
                return Err(bad());
            }
            Ok([end("start")?, end("end")?])
        };
        match value {
            Value::String(s) if s == "all" => Ok(Columns::All),
            Value::String(s) => Ok(Columns::Names(vec![s.clone()])),
            Value::Object(_) => Ok(Columns::Ranges(vec![range(value)?])),
            Value::Array(items) => match items.first() {
                None => Ok(Columns::Index(Vec::new())),
                Some(Value::Bool(_)) => items
                    .iter()
                    .map(|v| v.as_bool().ok_or_else(bad))
                    .collect::<Result<_>>()
                    .map(Columns::Mask),
                Some(Value::Object(_)) => items
                    .iter()
                    .map(range)
                    .collect::<Result<_>>()
                    .map(Columns::Ranges),
                Some(Value::String(s)) if s == "all" && items.len() == 1 => Ok(Columns::All),
                Some(Value::String(_)) => items
                    .iter()
                    .map(|v| v.as_str().map(str::to_string).ok_or_else(bad))
                    .collect::<Result<_>>()
                    .map(Columns::Names),
                Some(_) => items
                    .iter()
                    .map(|v| match v.as_f64() {
                        Some(x) if x.fract() == 0.0 && (0.0..=1e9).contains(&x) => Ok(x as usize),
                        _ => Err(bad()),
                    })
                    .collect::<Result<_>>()
                    .map(Columns::Index),
            },
            _ => Err(bad()),
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            Columns::All => Value::String("all".into()),
            Columns::Index(v) => Value::Array(v.iter().map(|i| Value::Number(*i as f64)).collect()),
            Columns::Mask(v) => Value::Array(v.iter().map(|b| Value::Bool(*b)).collect()),
            Columns::Names(v) => Value::Array(v.iter().map(|s| Value::String(s.clone())).collect()),
            Columns::Ranges(v) => Value::Array(
                v.iter()
                    .map(|[a, b]| {
                        Value::Object(vec![
                            ("start".into(), Value::Number(*a)),
                            ("end".into(), Value::Number(*b)),
                        ])
                    })
                    .collect(),
            ),
        }
    }

    /// The positions among the columns of `input` (`resolveColumns`).
    fn resolve(&self, layout: &Layout, input: &Mat) -> Result<Vec<usize>> {
        let width = layout.width;
        let positions: Vec<usize> = match self {
            Columns::All => return Ok((0..width).collect()),
            Columns::Index(v) => {
                if let Some(c) = v.iter().find(|c| **c >= width) {
                    return Err(columns_error(format!(
                        "column {c} (0-based) is beyond the {width} variables it receives."
                    )));
                }
                v.clone()
            }
            Columns::Mask(v) => {
                if v.len() != width {
                    return Err(columns_error(format!(
                        "the mask has {} values for {width} variables.",
                        v.len()
                    )));
                }
                return Ok((0..width).filter(|&j| v[j]).collect());
            }
            Columns::Ranges(ranges) => {
                // The rule of RangeSelector (its ends and rounding slack).
                let selector = Step::RangeSelector {
                    start: None,
                    end: None,
                    units: PositionUnits::Axis,
                    ranges: ranges.clone(),
                    axis: None,
                };
                let fitted = selector
                    .fit(input, layout.axis.as_deref())
                    .map_err(|e| columns_error(e.message.clone()))?;
                return Ok(match fitted.kept_columns() {
                    Some(kept) => kept.to_vec(),
                    None => (0..width).collect(),
                });
            }
            Columns::Names(wanted) => {
                let Some(names) = &layout.names else {
                    return Err(columns_error(
                        "the variables have no names here; choose them by index, mask or axis range. Names exist after a step that computes features.",
                    ));
                };
                wanted
                    .iter()
                    .map(|name| {
                        let mut found = (0..width).filter(|&j| names[j] == *name);
                        match (found.next(), found.next()) {
                            (Some(j), None) => Ok(j),
                            (None, _) => Err(columns_error(format!(
                                "no variable is called \"{name}\"."
                            ))),
                            _ => Err(columns_error(format!(
                                "several variables are called \"{name}\"; keep prefixFeatureNames on, or choose by index."
                            ))),
                        }
                    })
                    .collect::<Result<_>>()?
            }
        };
        let mut seen = vec![false; width];
        for &j in &positions {
            if std::mem::replace(&mut seen[j], true) {
                return Err(columns_error(format!(
                    "column {j} (0-based) is given twice in the same branch."
                )));
            }
        }
        Ok(positions)
    }

    /// At most this many columns of `width`.
    fn most(&self, width: usize) -> usize {
        match self {
            Columns::All | Columns::Ranges(_) => width,
            Columns::Index(v) => v.len(),
            Columns::Names(v) => v.len().min(width),
            Columns::Mask(v) => v.iter().filter(|b| **b).count(),
        }
    }
}

impl Branch {
    fn from_json(value: &Value, union: bool, parse: ParseChain) -> Result<Branch> {
        let shape = || {
            Error::new(
                INVALID_BRANCHES,
                if union {
                    "Each branch of a FeatureUnion is { name, steps }."
                } else {
                    "Each branch of a ColumnTransformer is { name, steps, columns }."
                },
            )
        };
        let given = |key: &str| value.get_ci(key).filter(|v| !matches!(v, Value::Null));
        let known = |k: &str| {
            k.eq_ignore_ascii_case("name")
                || k.eq_ignore_ascii_case("steps")
                || (!union && k.eq_ignore_ascii_case("columns"))
        };
        if value.members().iter().any(|(k, _)| !known(k)) {
            return Err(shape());
        }
        let name = given("name").and_then(Value::as_str).unwrap_or("");
        if !is_identifier(name) || name == "remainder" {
            return Err(Error::new(
                INVALID_NAME,
                format!(
                    "Branch name \"{name}\": use a letter, then letters, digits or _ (at most 63), no MATLAB keyword and not \"remainder\"."
                ),
            ));
        }
        let steps = given("steps").ok_or_else(shape)?;
        let not_a_step = || {
            Error::new(
                INVALID_TRANSFORMER,
                format!("Branch \"{name}\" must be a list of preprocessing steps, \"passthrough\" or \"drop\"."),
            )
        };
        let part = match steps {
            Value::String(s) if s == "passthrough" => Part::Passthrough,
            Value::String(s) if s == "drop" => Part::Drop,
            Value::Array(items) if !items.is_empty() => {
                Part::Chain(parse(steps).map_err(|mut e| {
                    if e.id == "patworks:preprocessing:UnknownStep" {
                        e.id = INVALID_TRANSFORMER;
                    }
                    in_branch(name, e)
                })?)
            }
            _ => return Err(not_a_step()),
        };
        let columns = if union {
            Columns::All
        } else {
            Columns::from_json(given("columns").ok_or_else(shape)?)
                .map_err(|e| in_branch(name, e))?
        };
        Ok(Branch {
            name: name.to_string(),
            part,
            columns,
        })
    }
}

/// How the steps of a branch are read: the chain's parser, which holds the
/// nuisance matrices passed beside the JSON (in the order of the filters,
/// branches depth first).
type ParseChain<'a> = &'a mut dyn FnMut(&Value) -> Result<Chain>;

impl Composite {
    /// Checked branches: at least one, with distinct valid names.
    pub fn new(
        union: bool,
        branches: Vec<Branch>,
        remainder: bool,
        prefix_names: bool,
    ) -> Result<Composite> {
        if branches.is_empty() {
            return Err(Error::new(INVALID_BRANCHES, "Give at least one branch."));
        }
        for (k, b) in branches.iter().enumerate() {
            if !is_identifier(&b.name) || b.name == "remainder" {
                return Err(Error::new(
                    INVALID_NAME,
                    format!("\"{}\" is not a valid branch name.", b.name),
                ));
            }
            if branches[..k].iter().any(|c| c.name == b.name) {
                return Err(Error::new(
                    INVALID_NAME,
                    format!("Branch names must be unique: \"{}\" is used twice.", b.name),
                ));
            }
        }
        Ok(Composite {
            union,
            branches,
            remainder,
            prefix_names,
        })
    }

    pub(crate) fn from_json(value: &Value, parse: ParseChain) -> Result<Composite> {
        let union = step_name(value) == Some("FeatureUnion");
        let o = Opts {
            value,
            what: if union {
                "FeatureUnion"
            } else {
                "ColumnTransformer"
            },
        };
        if union {
            o.only(&["Branches", "PrefixFeatureNames"])?;
        } else {
            o.only(&["Branches", "Remainder", "PrefixFeatureNames"])?;
        }
        let list = o
            .get("Branches")
            .and_then(Value::as_array)
            .filter(|l| !l.is_empty())
            .ok_or_else(|| {
                Error::new(
                    INVALID_BRANCHES,
                    format!("{} needs a list of branches.", o.what),
                )
            })?;
        let branches = list
            .iter()
            .map(|b| Branch::from_json(b, union, &mut *parse))
            .collect::<Result<_>>()?;
        let remainder = match o.text("Remainder", "drop")?.as_str() {
            "drop" => false,
            "passthrough" => true,
            other => {
                return Err(Error::new(
                    "MATLAB:validators:mustBeMember",
                    format!("Remainder must be \"drop\" or \"passthrough\"; got \"{other}\"."),
                ))
            }
        };
        Composite::new(
            union,
            branches,
            remainder,
            o.flag("PrefixFeatureNames", true)?,
        )
    }

    pub fn to_json(&self) -> Value {
        let text = |s: &str| Value::String(s.to_string());
        let branches = self
            .branches
            .iter()
            .map(|b| {
                let mut members = vec![
                    ("name".to_string(), text(&b.name)),
                    (
                        "steps".to_string(),
                        match &b.part {
                            Part::Chain(c) => c.to_json(),
                            Part::Passthrough => text("passthrough"),
                            Part::Drop => text("drop"),
                        },
                    ),
                ];
                if !self.union {
                    members.push(("columns".to_string(), b.columns.to_json()));
                }
                Value::Object(members)
            })
            .collect();
        let mut members = vec![
            ("step".to_string(), text(self.name())),
            ("Branches".to_string(), Value::Array(branches)),
        ];
        if !self.union {
            members.push((
                "Remainder".to_string(),
                text(if self.remainder {
                    "passthrough"
                } else {
                    "drop"
                }),
            ));
        }
        members.push((
            "PrefixFeatureNames".to_string(),
            Value::Bool(self.prefix_names),
        ));
        Value::Object(members)
    }

    pub fn name(&self) -> &'static str {
        if self.union {
            "FeatureUnion"
        } else {
            "ColumnTransformer"
        }
    }

    /// The chains of its branches.
    pub fn chains(&self) -> impl Iterator<Item = &Chain> {
        self.branches.iter().filter_map(|b| match &b.part {
            Part::Chain(c) => Some(c),
            _ => None,
        })
    }

    /// An upper bound of the output width for `width` input columns.
    pub(crate) fn widest_output(&self, width: usize) -> usize {
        let mut total = 0;
        let mut used = vec![false; width];
        for b in &self.branches {
            let columns = b.columns.most(width);
            total += match &b.part {
                Part::Drop => 0,
                Part::Passthrough => columns,
                Part::Chain(_) if columns == 0 => 0,
                Part::Chain(c) => c.widest_output(columns),
            };
            // Ranges and names are known only at the fit.
            match &b.columns {
                Columns::All => used.fill(true),
                Columns::Index(v) => v
                    .iter()
                    .filter(|j| **j < width)
                    .for_each(|&j| used[j] = true),
                Columns::Mask(v) => used.iter_mut().zip(v).for_each(|(u, m)| *u |= *m),
                Columns::Names(_) | Columns::Ranges(_) => {}
            }
        }
        if self.remainder {
            total += used.iter().filter(|u| !**u).count();
        }
        total
    }

    /// Fit every branch on its columns of `x` (with the same responses and
    /// groups) and join the outputs.
    pub(crate) fn fit(
        &self,
        x: &Mat,
        y: Option<&[f64]>,
        groups: Option<&[usize]>,
        state: &State,
    ) -> Result<(FittedComposite, Mat, State)> {
        require_finite(self.name(), x)?;
        let mut used = vec![false; x.cols];
        let mut active: Vec<(&str, Option<&Chain>, Vec<usize>)> = Vec::new();
        for b in &self.branches {
            let columns = b
                .columns
                .resolve(&state.layout, x)
                .map_err(|e| in_branch(&b.name, e))?;
            columns.iter().for_each(|&j| used[j] = true);
            match &b.part {
                _ if columns.is_empty() => {}
                Part::Drop => {}
                Part::Passthrough => active.push((&b.name, None, columns)),
                Part::Chain(c) => active.push((&b.name, Some(c), columns)),
            }
        }
        if self.remainder {
            let rest: Vec<usize> = (0..x.cols).filter(|&j| !used[j]).collect();
            if !rest.is_empty() {
                active.push(("remainder", None, rest));
            }
        }
        if active.is_empty() {
            return Err(Error::new(
                "patworks:compose:EmptyOutput",
                "At least one branch must produce variables.",
            ));
        }
        let mut branches = Vec::with_capacity(active.len());
        let mut outputs = Vec::with_capacity(active.len());
        let mut names = Vec::new();
        let mut origins = Vec::new();
        let mut axis = Some(Vec::new());
        for (name, chain, columns) in active {
            let input = gather(x, &columns);
            let start = state.selected(&columns);
            let (fitted, output) = match chain {
                None => (None, input),
                Some(c) => {
                    let (f, z) = c
                        .fit_from(&input, y, groups, start.clone())
                        .map_err(|e| branch_failure(name, e))?;
                    (Some(f), z)
                }
            };
            check_output(name, &output)?;
            let layout = fitted.as_ref().map_or(&start.layout, |f| &f.layout);
            let prefix = |inner: String| {
                if self.prefix_names {
                    format!("{name}__{inner}")
                } else {
                    inner
                }
            };
            names.extend(layout.feature_names().into_iter().map(prefix));
            origins.extend(layout.feature_origins().into_iter().map(|o| Origin {
                branch: Some(match o.branch {
                    Some(inner) => format!("{name}__{inner}"),
                    None => name.to_string(),
                }),
                ..o
            }));
            axis = match (axis, &layout.axis) {
                (Some(mut joined), Some(part)) => {
                    joined.extend_from_slice(part);
                    Some(joined)
                }
                _ => None,
            };
            branches.push(FittedBranch {
                name: name.to_string(),
                columns,
                chain: fitted,
                width: output.cols,
            });
            outputs.push(output);
        }
        let layout = Layout {
            width: names.len(),
            columns: None,
            axis,
            names: Some(names),
            origins: Some(origins),
        };
        Ok((
            FittedComposite {
                union: self.union,
                branches,
            },
            join(&outputs),
            State::features(layout),
        ))
    }
}

/// One fitted branch that gives columns (PATworks `FittedBranches`,
/// `ColumnIndices`, `OutputSlices`).
#[derive(Clone, Debug)]
pub struct FittedBranch {
    pub name: String,
    /// Its columns among those the composite receives.
    pub columns: Vec<usize>,
    /// `None`: passed on.
    pub chain: Option<FittedChain>,
    pub width: usize,
}

#[derive(Clone, Debug)]
pub struct FittedComposite {
    pub union: bool,
    pub branches: Vec<FittedBranch>,
}

impl FittedComposite {
    pub fn name(&self) -> &'static str {
        if self.union {
            "FeatureUnion"
        } else {
            "ColumnTransformer"
        }
    }

    /// Apply to rows of the fitted width.
    pub(crate) fn transform(&self, x: &Mat, groups: Option<&[usize]>) -> Result<Mat> {
        require_finite(self.name(), x)?;
        let mut outputs = Vec::with_capacity(self.branches.len());
        for b in &self.branches {
            let input = gather(x, &b.columns);
            let output = match &b.chain {
                None => input,
                Some(c) => c
                    .transform_grouped(&input, groups)
                    .map_err(|e| branch_failure(&b.name, e))?,
            };
            check_output(&b.name, &output)?;
            outputs.push(output);
        }
        Ok(join(&outputs))
    }
}

/// An error of a branch's own steps, naming the branch. A step that gave NaN
/// is PATworks' branch output that is not finite.
fn branch_failure(name: &str, mut error: Error) -> Error {
    if error.id == "patworks:preprocessing:NonFiniteOutput" {
        error.id = INVALID_OUTPUT;
    }
    in_branch(name, error)
}

/// `checkOutput`: every value of a branch must be finite.
fn check_output(name: &str, x: &Mat) -> Result<()> {
    match (0..x.rows).find(|&i| x.row(i).iter().any(|v| !v.is_finite())) {
        Some(i) => Err(Error::new(
            INVALID_OUTPUT,
            format!("Branch \"{name}\": NaN or infinite values in row {i} (0-based)."),
        )
        .at_row(i)),
        None => Ok(()),
    }
}

/// Composites take no missing values, even with an imputer in a branch
/// (PATworks: `acceptsMissingX` is not overridden); nor does PCA as a step
/// ([`crate::pca_step`]).
pub(crate) fn require_finite(what: &str, x: &Mat) -> Result<()> {
    match (0..x.rows).find(|&i| x.row(i).iter().any(|v| !v.is_finite())) {
        Some(i) => Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            format!(
                "{what} takes no missing or infinite values: row {i} (0-based). Fill gaps in a step before it."
            ),
        )
        .at_row(i)),
        None => Ok(()),
    }
}

fn gather(x: &Mat, columns: &[usize]) -> Mat {
    let mut data = Vec::with_capacity(x.rows * columns.len());
    for i in 0..x.rows {
        let row = x.row(i);
        data.extend(columns.iter().map(|&j| row[j]));
    }
    Mat {
        rows: x.rows,
        cols: columns.len(),
        data,
    }
}

/// The matrices side by side.
fn join(parts: &[Mat]) -> Mat {
    let rows = parts[0].rows;
    let cols = parts.iter().map(|m| m.cols).sum();
    let mut data = Vec::with_capacity(rows * cols);
    for i in 0..rows {
        for m in parts {
            data.extend_from_slice(m.row(i));
        }
    }
    Mat { rows, cols, data }
}
