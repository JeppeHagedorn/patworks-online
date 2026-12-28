//! Column scalers, row normalisers and fixed baselines of
//! `patworks.preprocessing` as pipeline steps ([`Step::Scaler`](super::Step)):
//! MinMaxScaler, VastScaler, PoissonScaler, BlockScaler, FeatureModeScaler,
//! PQN, SubsetSNV, CenteredVectorNormalizer, ConstantBaseline and
//! ReferenceBaseline, with PATworks' option names, defaults, checks and
//! error identifiers.
//!
//! The scalers that learn column statistics (MinMaxScaler, VastScaler,
//! PoissonScaler, BlockScaler, FeatureModeScaler with a Scaling) and PQN
//! without a given Reference learn from the calibration rows, so a
//! cross-validation refits them inside every training fold; the others treat
//! each spectrum on its own (row-wise).
//!
//! Index conventions of the port: `Variables` (PQN, SubsetSNV,
//! CenteredVectorNormalizer) are 0-based indices or a full-width mask; index
//! positions of ConstantBaseline are 0-based and inclusive (default 0 to 1,
//! PATworks' 1 to 2); ReferenceBaseline's index Start is 0-based and its End
//! exclusive (PATworks' 1-based exclusive End shifted down; End = -1, the
//! default, keeps every variable from Start). Axis positions are axis values
//! as in PATworks. FeatureModeScaler's `Mode` is a dimension number of
//! `FeatureShape`, 1-based as in PATworks, and a row is unfolded column-major
//! (MATLAB's `reshape(X, [n S])`).

// Without `scaler-steps` only the parsing is compiled (see `Scaler::fit`).
#![cfg_attr(not(feature = "scaler-steps"), allow(dead_code, unused_imports))]

use super::{axis_interval, option_error, position_axis, Options, PositionUnits, State};
use crate::bias_correction::median;
use crate::columns::constant_columns;
use crate::error::{Error, Result};
use crate::json::Value;
use crate::matrix::Mat;
use crate::snv::{deviation, is_flat_at};

/// The step names of this module, in PATworks' spelling.
pub const NAMES: &[&str] = &[
    "MinMaxScaler",
    "VastScaler",
    "PoissonScaler",
    "BlockScaler",
    "FeatureModeScaler",
    "PQN",
    "SubsetSNV",
    "CenteredVectorNormalizer",
    "ConstantBaseline",
    "ReferenceBaseline",
];

/// VastScaler's and FeatureModeScaler's `Center`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Location {
    None,
    Mean,
    Median,
}

/// VastScaler's `Scaling`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Dispersion {
    None,
    SampleStd,
    Mad,
    Iqr,
    Range,
    MaxAbs,
    Rms,
    Level,
    Vast,
    LogDecay,
}

const DISPERSIONS: [(&str, Dispersion); 10] = [
    ("none", Dispersion::None),
    ("sample-std", Dispersion::SampleStd),
    ("mad", Dispersion::Mad),
    ("iqr", Dispersion::Iqr),
    ("range", Dispersion::Range),
    ("maxabs", Dispersion::MaxAbs),
    ("rms", Dispersion::Rms),
    ("level", Dispersion::Level),
    ("vast", Dispersion::Vast),
    ("log-decay", Dispersion::LogDecay),
];

/// FeatureModeScaler's `Scaling`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ModeScaling {
    None,
    Rms,
    SampleStd,
    Poisson,
}

const MODE_SCALINGS: [(&str, ModeScaling); 4] = [
    ("none", ModeScaling::None),
    ("rms", ModeScaling::Rms),
    ("sample-std", ModeScaling::SampleStd),
    ("poisson", ModeScaling::Poisson),
];

const LOCATIONS: [(&str, Location); 3] = [
    ("none", Location::None),
    ("mean", Location::Mean),
    ("median", Location::Median),
];

/// PATworks `normalizationVariables`: the variables a row normaliser reads,
/// checked against the width at fit.
#[derive(Clone, Debug, PartialEq)]
pub enum Variables {
    All,
    Mask(Vec<bool>),
    /// 0-based indices as given (checked at fit: whole, in range, distinct).
    Indices(Vec<f64>),
}

/// A step of this module and its options.
#[derive(Clone, Debug, PartialEq)]
pub enum Scaler {
    /// Each variable to `[low, high]` from the calibration minimum and
    /// maximum (a range below 10 eps divides by 1), optionally clipped.
    MinMax { low: f64, high: f64, clip: bool },
    /// Each variable minus a calibration location, divided by a calibration
    /// dispersion (`Scaling`); a zero scale divides by 1.
    Vast {
        center: Location,
        scaling: Dispersion,
        decay: f64,
    },
    /// Poisson scaling (Keenan and Kotula 2004): divide by
    /// `sqrt(|mean| + offset)`, the offset `OffsetPercent`% of the largest
    /// calibration level; per variable (calibration means) or per sample
    /// (each spectrum's own mean, the offset from the calibration rows).
    Poisson { offset_percent: f64, samples: bool },
    /// Each block divided by the square root of its summed sample variances.
    Block {
        /// One label per variable (numbers, text or true/false); none = one block.
        groups: Option<Vec<Value>>,
        with_mean: bool,
    },
    /// Scale each level of mode `mode` of the unfolded array and centre the
    /// fibers along it within each sample.
    FeatureMode {
        shape: Option<Vec<usize>>,
        /// 1-based, as PATworks.
        mode: usize,
        center: Location,
        scaling: ModeScaling,
    },
    /// Probabilistic quotient normalisation (Dieterle et al. 2006).
    Pqn {
        l1: bool,
        variables: Variables,
        reference: Option<Vec<f64>>,
        tolerance: f64,
    },
    /// SNV on selected variables (sample standard deviation, N - 1).
    SubsetSnv { variables: Variables, zero: bool },
    /// Centre on the selected variables' mean, then unit length on them.
    CenteredVector { variables: Variables, zero: bool },
    /// Each spectrum minus its mean over an interval.
    ConstantBaseline {
        start: Option<f64>,
        end: Option<f64>,
        units: PositionUnits,
        axis: Option<Vec<f64>>,
    },
    /// Each spectrum minus a reference spectrum, optionally scaled to it by
    /// least squares over an interval.
    ReferenceBaseline {
        reference: Option<Vec<f64>>,
        scale: bool,
        start: Option<f64>,
        end: Option<f64>,
        units: PositionUnits,
        axis: Option<Vec<f64>>,
    },
}

/// What a step of this module learned at fit.
#[derive(Clone, Debug)]
pub enum Fit {
    /// `(x - center) / scale` per variable (VastScaler, BlockScaler; PATworks
    /// `CenterValues` and `Scale`, a zero scale replaced by 1).
    Columns { center: Vec<f64>, scale: Vec<f64> },
    /// `x * scale + offset` per variable (MinMaxScaler).
    MinMax {
        /// The calibration minima and maxima (PATworks `DataMin`, `DataMax`).
        data: [Vec<f64>; 2],
        scale: Vec<f64>,
        offset: Vec<f64>,
        low: f64,
        high: f64,
        clip: bool,
    },
    /// `x / scale` per variable (PoissonScaler, variables).
    Divide(Vec<f64>),
    /// PoissonScaler per sample: the calibration offset.
    PoissonRows { offset: f64 },
    FeatureMode {
        shape: Vec<usize>,
        mode: usize,
        center: Location,
        scale: Vec<f64>,
    },
    Pqn {
        reference: Vec<f64>,
        usable: Vec<usize>,
    },
    /// The variables read (SubsetSNV, CenteredVectorNormalizer,
    /// ConstantBaseline), 0-based.
    Indices(Vec<usize>),
    /// ReferenceBaseline: the scaling variables (empty without ScaleReference).
    Reference(Vec<usize>),
}

impl Fit {
    /// (These steps are fitted in the extras module only.)
    #[cfg(not(feature = "scaler-steps"))]
    pub(super) fn learned(&self) -> Vec<(&'static str, Vec<f64>)> {
        Vec::new()
    }

    /// The members of [`super::Fitted::learned`].
    #[cfg(feature = "scaler-steps")]
    pub(super) fn learned(&self) -> Vec<(&'static str, Vec<f64>)> {
        match self {
            Fit::Columns { center, scale } => {
                vec![("centerValues", center.clone()), ("scale", scale.clone())]
            }
            Fit::MinMax {
                data: [min, max],
                scale,
                offset,
                ..
            } => vec![
                ("dataMin", min.clone()),
                ("dataMax", max.clone()),
                ("scale", scale.clone()),
                ("offset", offset.clone()),
            ],
            Fit::Pqn { reference, usable } => vec![
                ("reference", reference.clone()),
                (
                    "usableVariables",
                    usable.iter().map(|j| *j as f64).collect(),
                ),
            ],
            _ => Vec::new(),
        }
    }
}

fn pick<T: Copy>(table: &[(&str, T)], text: &str) -> T {
    table
        .iter()
        .find(|(n, _)| *n == text)
        .map(|(_, v)| *v)
        .unwrap()
}

fn names<T>(table: &[(&'static str, T)]) -> Vec<&'static str> {
    table.iter().map(|(n, _)| *n).collect()
}

fn name_of<T: PartialEq>(table: &[(&'static str, T)], value: &T) -> &'static str {
    table
        .iter()
        .find(|(_, v)| v == value)
        .map(|(n, _)| *n)
        .unwrap()
}

/// `Axis` (or its deprecated alias `XAxis`), a non-vector raising `id`.
fn axis_with(o: &Options, id: &'static str) -> Result<Option<Vec<f64>>> {
    let axis = o.shaped("Axis", id, "Axis must be a vector.")?;
    match (o.shaped("XAxis", id, "XAxis must be a vector.")?, &axis) {
        (Some(old), Some(new)) if &old != new => Err(Error::new(
            "patworks:arguments:AliasConflict",
            format!("{}: give Axis or its old name XAxis, not both.", o.step),
        )),
        (Some(old), None) => Ok(Some(old)),
        _ => Ok(axis),
    }
}

const VARIABLES: &str = "patworks:preprocessing:NormalizationVariables";

fn variables(o: &Options) -> Result<Variables> {
    let bad = || Error::new(VARIABLES, "Use valid indices or a full-width logical mask.");
    match o.get("Variables") {
        None => Ok(Variables::All),
        Some(Value::Number(v)) => Ok(Variables::Indices(vec![*v])),
        Some(Value::Array(items)) if items.is_empty() => Ok(Variables::All),
        Some(Value::Array(items)) if items.iter().all(|v| matches!(v, Value::Bool(_))) => Ok(
            Variables::Mask(items.iter().map(|v| v.as_bool() == Some(true)).collect()),
        ),
        Some(v) => v.as_f64_vec().map(Variables::Indices).ok_or_else(bad),
    }
}

fn write_variables(v: &Variables) -> Value {
    match v {
        Variables::All => Value::Null,
        Variables::Mask(m) => Value::Array(m.iter().map(|b| Value::Bool(*b)).collect()),
        Variables::Indices(i) => Value::Array(i.iter().map(|x| Value::Number(*x)).collect()),
    }
}

/// PATworks `normalizationVariables`, 0-based.
pub fn resolve_variables(v: &Variables, p: usize) -> Result<Vec<usize>> {
    let indices: Vec<usize> = match v {
        Variables::All => return Ok((0..p).collect()),
        Variables::Mask(m) => {
            if m.len() != p {
                return Err(Error::new(
                    VARIABLES,
                    "A logical mask must match the input width.",
                ));
            }
            (0..p).filter(|&j| m[j]).collect()
        }
        Variables::Indices(values) => {
            if values
                .iter()
                .any(|v| !(v.is_finite() && v.fract() == 0.0 && *v >= 0.0 && *v < p as f64))
            {
                return Err(Error::new(
                    VARIABLES,
                    format!("Use valid indices (whole numbers from 0 to {}) or a full-width logical mask.", p as f64 - 1.0),
                ));
            }
            values.iter().map(|v| *v as usize).collect()
        }
    };
    let mut seen = vec![false; p];
    let distinct = indices
        .iter()
        .all(|&j| !std::mem::replace(&mut seen[j], true));
    if indices.is_empty() || !distinct {
        return Err(Error::new(
            VARIABLES,
            "Select at least one distinct variable.",
        ));
    }
    Ok(indices)
}

/// PATworks `nativeClassLabels` for BlockScaler's VariableGroups: one label
/// per variable, numbers (finite), text (nonempty) or true/false, all of
/// one kind.
fn check_labels(items: &[Value]) -> Result<()> {
    let invalid = || {
        Error::new(
            "patworks:classification:InvalidLabels",
            "Supply one finite, nonmissing discrete class label per variable (numbers or text).",
        )
    };
    let numbers = items
        .iter()
        .all(|v| matches!(v, Value::Number(x) if x.is_finite()));
    let text = items
        .iter()
        .all(|v| matches!(v, Value::String(s) if !s.is_empty()));
    let flags = items.iter().all(|v| matches!(v, Value::Bool(_)));
    if items.is_empty() || !(numbers || text || flags) {
        return Err(invalid());
    }
    Ok(())
}

/// Codes 0.. of the distinct labels (in order of first appearance; the
/// order does not matter to the scales).
fn label_codes(items: &[Value]) -> Vec<usize> {
    let mut distinct: Vec<&Value> = Vec::new();
    items
        .iter()
        .map(|v| match distinct.iter().position(|d| *d == v) {
            Some(k) => k,
            None => {
                distinct.push(v);
                distinct.len() - 1
            }
        })
        .collect()
}

impl Scaler {
    pub(super) fn from_json(o: &Options) -> Result<Scaler> {
        Ok(match o.step {
            "MinMaxScaler" => {
                o.only(&["FeatureRange", "Clip"])?;
                let range = "patworks:preprocessing:InvalidRange";
                let message = "FeatureRange must contain two strictly increasing limits.";
                let limits = match o.get("FeatureRange") {
                    None => vec![0.0, 1.0],
                    Some(_) => o
                        .shaped("FeatureRange", range, message)?
                        .unwrap_or_default(),
                };
                if limits.len() != 2 || limits[0] >= limits[1] {
                    return Err(Error::new(range, message));
                }
                Scaler::MinMax {
                    low: limits[0],
                    high: limits[1],
                    clip: o.flag("Clip", false)?,
                }
            }
            "VastScaler" => {
                o.only(&["Center", "Scaling", "DecayConstant"])?;
                Scaler::Vast {
                    center: pick(
                        &LOCATIONS,
                        &o.member("Center", "median", &names(&LOCATIONS))?,
                    ),
                    scaling: pick(
                        &DISPERSIONS,
                        &o.member("Scaling", "none", &names(&DISPERSIONS))?,
                    ),
                    decay: o.nonnegative("DecayConstant", 0.3, true)?,
                }
            }
            "PoissonScaler" => {
                o.only(&["OffsetPercent", "Dimension"])?;
                Scaler::Poisson {
                    offset_percent: o.nonnegative("OffsetPercent", 3.0, false)?,
                    samples: o.member("Dimension", "variables", &["variables", "samples"])?
                        == "samples",
                }
            }
            "BlockScaler" => {
                o.only(&["VariableGroups", "WithMean"])?;
                let groups = match o.get("VariableGroups") {
                    None => None,
                    Some(Value::Array(items)) if items.is_empty() => None,
                    Some(Value::Array(items)) => {
                        check_labels(items)?;
                        Some(items.clone())
                    }
                    Some(single) => {
                        check_labels(std::slice::from_ref(single))?;
                        Some(vec![single.clone()])
                    }
                };
                Scaler::Block {
                    groups,
                    with_mean: o.flag("WithMean", true)?,
                }
            }
            "FeatureModeScaler" => {
                o.only(&["FeatureShape", "Mode", "Center", "Scaling"])?;
                let shape = o.vector("FeatureShape")?;
                if let Some(s) = &shape {
                    if s.iter().any(|v| v.fract() != 0.0 || *v < 1.0 || *v > 1e9) {
                        return Err(option_error(
                            "FeatureModeScaler: FeatureShape must hold positive whole numbers.",
                        ));
                    }
                }
                Scaler::FeatureMode {
                    shape: shape.map(|s| s.iter().map(|v| *v as usize).collect()),
                    mode: o.whole("Mode", 1, 1)?,
                    center: pick(&LOCATIONS, &o.member("Center", "mean", &names(&LOCATIONS))?),
                    scaling: pick(
                        &MODE_SCALINGS,
                        &o.member("Scaling", "none", &names(&MODE_SCALINGS))?,
                    ),
                }
            }
            "PQN" => {
                o.only(&[
                    "InitialNormalization",
                    "Variables",
                    "Reference",
                    "RelativeTolerance",
                ])?;
                let tolerance = o.number("RelativeTolerance", f64::EPSILON.sqrt())?;
                if !(0.0..1.0).contains(&tolerance) {
                    return Err(option_error(format!(
                        "PQN: RelativeTolerance must be at least 0 and below 1; got {tolerance}."
                    )));
                }
                Scaler::Pqn {
                    l1: o.member("InitialNormalization", "l1", &["l1", "none"])? == "l1",
                    variables: variables(o)?,
                    reference: o.shaped(
                        "Reference",
                        "patworks:preprocessing:ReferenceSize",
                        "Reference must be a vector with one value per variable.",
                    )?,
                    tolerance,
                }
            }
            "SubsetSNV" | "CenteredVectorNormalizer" => {
                o.only(&["Variables", "ZeroScale"])?;
                let variables = variables(o)?;
                let zero = o.member("ZeroScale", "error", &["error", "zero"])? == "zero";
                if o.step == "SubsetSNV" {
                    Scaler::SubsetSnv { variables, zero }
                } else {
                    Scaler::CenteredVector { variables, zero }
                }
            }
            "ConstantBaseline" => {
                o.only(&["Start", "End", "PositionUnits", "Axis", "XAxis"])?;
                let interval = "patworks:preprocessing:InvalidInterval";
                Scaler::ConstantBaseline {
                    start: o.scalar("Start", interval, "Start and End must be scalars.")?,
                    end: o.scalar("End", interval, "Start and End must be scalars.")?,
                    units: o.strict_position_units()?,
                    axis: axis_with(o, "patworks:preprocessing:InvalidAxis")?,
                }
            }
            "ReferenceBaseline" => {
                o.only(&[
                    "Reference",
                    "ScaleReference",
                    "Start",
                    "End",
                    "PositionUnits",
                    "Axis",
                    "XAxis",
                ])?;
                let interval = "patworks:preprocessing:InvalidInterval";
                let message = "Start and End must be scalar indices or coordinates.";
                Scaler::ReferenceBaseline {
                    reference: o.shaped(
                        "Reference",
                        "patworks:preprocessing:InvalidReference",
                        "Reference must be a vector or empty.",
                    )?,
                    scale: o.flag("ScaleReference", false)?,
                    start: o.scalar("Start", interval, message)?,
                    end: o.scalar("End", interval, message)?,
                    units: o.strict_position_units()?,
                    axis: axis_with(o, "patworks:preprocessing:InvalidAxis")?,
                }
            }
            other => unreachable!("not a scaler step: {other}"),
        })
    }

    /// PATworks' class name.
    pub fn name(&self) -> &'static str {
        match self {
            Scaler::MinMax { .. } => "MinMaxScaler",
            Scaler::Vast { .. } => "VastScaler",
            Scaler::Poisson { .. } => "PoissonScaler",
            Scaler::Block { .. } => "BlockScaler",
            Scaler::FeatureMode { .. } => "FeatureModeScaler",
            Scaler::Pqn { .. } => "PQN",
            Scaler::SubsetSnv { .. } => "SubsetSNV",
            Scaler::CenteredVector { .. } => "CenteredVectorNormalizer",
            Scaler::ConstantBaseline { .. } => "ConstantBaseline",
            Scaler::ReferenceBaseline { .. } => "ReferenceBaseline",
        }
    }

    /// Every option, defaults included, as `from_json` reads them.
    pub(super) fn write(&self, put: &mut impl FnMut(&str, Value)) {
        let num = Value::Number;
        let text = |s: &str| Value::String(s.to_string());
        let list = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        let optional = |v: &Option<Vec<f64>>| v.as_deref().map_or(Value::Null, list);
        let units = |u: &PositionUnits| {
            text(match u {
                PositionUnits::Auto => "auto",
                PositionUnits::Index => "index",
                PositionUnits::Axis => "axis",
            })
        };
        let zero_scale = |zero: bool| text(if zero { "zero" } else { "error" });
        match self {
            Scaler::MinMax { low, high, clip } => {
                put("FeatureRange", list(&[*low, *high]));
                put("Clip", Value::Bool(*clip));
            }
            Scaler::Vast {
                center,
                scaling,
                decay,
            } => {
                put("Center", text(name_of(&LOCATIONS, center)));
                put("Scaling", text(name_of(&DISPERSIONS, scaling)));
                put("DecayConstant", num(*decay));
            }
            Scaler::Poisson {
                offset_percent,
                samples,
            } => {
                put("OffsetPercent", num(*offset_percent));
                put(
                    "Dimension",
                    text(if *samples { "samples" } else { "variables" }),
                );
            }
            Scaler::Block { groups, with_mean } => {
                put(
                    "VariableGroups",
                    groups.clone().map_or(Value::Null, Value::Array),
                );
                put("WithMean", Value::Bool(*with_mean));
            }
            Scaler::FeatureMode {
                shape,
                mode,
                center,
                scaling,
            } => {
                put(
                    "FeatureShape",
                    shape.as_ref().map_or(Value::Null, |s| {
                        Value::Array(s.iter().map(|v| Value::Number(*v as f64)).collect())
                    }),
                );
                put("Mode", num(*mode as f64));
                put("Center", text(name_of(&LOCATIONS, center)));
                put("Scaling", text(name_of(&MODE_SCALINGS, scaling)));
            }
            Scaler::Pqn {
                l1,
                variables,
                reference,
                tolerance,
            } => {
                put(
                    "InitialNormalization",
                    text(if *l1 { "l1" } else { "none" }),
                );
                put("Variables", write_variables(variables));
                put("Reference", optional(reference));
                put("RelativeTolerance", num(*tolerance));
            }
            Scaler::SubsetSnv { variables, zero } | Scaler::CenteredVector { variables, zero } => {
                put("Variables", write_variables(variables));
                put("ZeroScale", zero_scale(*zero));
            }
            Scaler::ConstantBaseline {
                start,
                end,
                units: u,
                axis,
            } => {
                put("Start", start.map_or(Value::Null, num));
                put("End", end.map_or(Value::Null, num));
                put("PositionUnits", units(u));
                put("Axis", optional(axis));
            }
            Scaler::ReferenceBaseline {
                reference,
                scale,
                start,
                end,
                units: u,
                axis,
            } => {
                put("Reference", optional(reference));
                put("ScaleReference", Value::Bool(*scale));
                put("Start", start.map_or(Value::Null, num));
                put("End", end.map_or(Value::Null, num));
                put("PositionUnits", units(u));
                put("Axis", optional(axis));
            }
        }
    }

    /// True when each output row depends on its own input row alone.
    pub fn is_rowwise(&self) -> bool {
        match self {
            Scaler::MinMax { .. }
            | Scaler::Vast { .. }
            | Scaler::Poisson { .. }
            | Scaler::Block { .. } => false,
            Scaler::FeatureMode { scaling, .. } => *scaling == ModeScaling::None,
            Scaler::Pqn { reference, .. } => reference.is_some(),
            Scaler::SubsetSnv { .. }
            | Scaler::CenteredVector { .. }
            | Scaler::ConstantBaseline { .. }
            | Scaler::ReferenceBaseline { .. } => true,
        }
    }

    /// Learn from the calibration rows `x` (`axis`: the data's axis).
    /// Without the `scaler-steps` feature (the WebAssembly start module) an
    /// error: the extras module fits these steps.
    pub(super) fn fit(&self, x: &Mat, axis: Option<&[f64]>) -> Result<State> {
        #[cfg(not(feature = "scaler-steps"))]
        {
            let _ = (x, axis);
            Err(Error::new(
                "patworks:preprocessing:NeedsExtras",
                format!("{} runs in the engine's extras module.", self.name()),
            ))
        }
        #[cfg(feature = "scaler-steps")]
        self.fit_steps(x, axis)
    }

    #[cfg(feature = "scaler-steps")]
    fn fit_steps(&self, x: &Mat, axis: Option<&[f64]>) -> Result<State> {
        let (n, p) = (x.rows, x.cols);
        let fit = match self {
            Scaler::MinMax { low, high, clip } => {
                let (min, max) = column_extremes(x);
                let mut scale = vec![0.0; p];
                let mut offset = vec![0.0; p];
                for j in 0..p {
                    let range = max[j] - min[j];
                    let divisor = if range < 10.0 * f64::EPSILON {
                        1.0
                    } else {
                        range
                    };
                    scale[j] = (high - low) / divisor;
                    offset[j] = low - min[j] * scale[j];
                }
                Fit::MinMax {
                    data: [min, max],
                    scale,
                    offset,
                    low: *low,
                    high: *high,
                    clip: *clip,
                }
            }
            Scaler::Vast {
                center,
                scaling,
                decay,
            } => return vast(x, *center, *scaling, *decay),
            Scaler::Poisson {
                offset_percent,
                samples,
            } => {
                let levels: Vec<f64> = if *samples {
                    (0..n).map(|i| row_mean(x.row(i)).abs()).collect()
                } else {
                    x.column_means().iter().map(|m| m.abs()).collect()
                };
                let offset = (offset_percent / 100.0) * max_of(&levels);
                if !offset.is_finite() {
                    return Err(numerical_range(
                        "Poisson offset exceeds floating-point range.",
                    ));
                }
                if *samples {
                    Fit::PoissonRows { offset }
                } else {
                    let mut scale = Vec::with_capacity(p);
                    for level in levels {
                        scale.push(poisson_divisor(level, offset, None)?);
                    }
                    Fit::Divide(scale)
                }
            }
            Scaler::Block { groups, with_mean } => {
                if n < 2 {
                    return Err(Error::new(
                        "patworks:preprocessing:InsufficientRows",
                        "Block scaling needs at least two calibration rows.",
                    ));
                }
                let codes = match groups {
                    None => vec![0; p],
                    Some(items) => {
                        if items.len() != p {
                            return Err(Error::new(
                                "patworks:classification:InvalidLabels",
                                format!(
                                    "VariableGroups must hold one label per variable: {} labels for {p} variables.",
                                    items.len()
                                ),
                            ));
                        }
                        label_codes(items)
                    }
                };
                let mean = x.column_means();
                let mut spread = sample_std(x, &mean);
                zero_constant_columns(x, &mut spread);
                let blocks = codes.iter().max().map_or(0, |m| m + 1);
                let mut norms = vec![0.0; blocks];
                for (j, s) in spread.iter().enumerate() {
                    norms[codes[j]] += s * s;
                }
                let scale: Vec<f64> = codes.iter().map(|&c| norms[c].sqrt()).collect();
                let center = if *with_mean { mean } else { vec![0.0; p] };
                return column_affine(center, scale);
            }
            Scaler::FeatureMode {
                shape,
                mode,
                center,
                scaling,
            } => {
                let shape = shape.clone().unwrap_or_else(|| vec![p]);
                let product = shape
                    .iter()
                    .try_fold(1usize, |a, s| a.checked_mul(*s))
                    .unwrap_or(0);
                if product != p || *mode > shape.len() {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidFeatureShape",
                        "FeatureShape and Mode must agree with the spectral width.",
                    ));
                }
                let layout = ModeLayout::new(&shape, *mode);
                let scale = layout.level_scales(x, *scaling)?;
                Fit::FeatureMode {
                    shape,
                    mode: *mode,
                    center: *center,
                    scale,
                }
            }
            Scaler::Pqn {
                l1,
                variables,
                reference,
                tolerance,
            } => {
                let indices = resolve_variables(variables, p)?;
                let mut calibration = match reference {
                    Some(r) => {
                        if r.len() != p {
                            return Err(Error::new(
                                "patworks:preprocessing:ReferenceSize",
                                format!(
                                    "Reference must hold one value per variable ({p}); it has {}.",
                                    r.len()
                                ),
                            ));
                        }
                        Mat::new(1, p, r.clone())?
                    }
                    None => x.clone(),
                };
                if *l1 {
                    for i in 0..calibration.rows {
                        let row = calibration.row_mut(i);
                        let norm: f64 = indices.iter().map(|&j| row[j].abs()).sum();
                        if !norm.is_finite() || norm <= 0.0 {
                            return Err(Error::new(
                                "patworks:preprocessing:InvalidPQNCalibration",
                                "Reference construction requires finite, positive L1 sums on the selected bands.",
                            ));
                        }
                        row.iter_mut().for_each(|v| *v /= norm);
                    }
                }
                let reference: Vec<f64> = (0..p).map(|j| median(&calibration.column(j))).collect();
                let largest = indices
                    .iter()
                    .map(|&j| reference[j].abs())
                    .fold(f64::NEG_INFINITY, f64::max);
                let usable: Vec<usize> = indices
                    .iter()
                    .copied()
                    .filter(|&j| reference[j].abs() > tolerance * largest)
                    .collect();
                if usable.is_empty() {
                    return Err(Error::new(
                        "patworks:preprocessing:EmptyPQNReference",
                        "No selected reference band exceeds the relative threshold.",
                    ));
                }
                Fit::Pqn { reference, usable }
            }
            Scaler::SubsetSnv { variables, .. } => {
                let indices = resolve_variables(variables, p)?;
                if indices.len() < 2 {
                    return Err(Error::new(
                        VARIABLES,
                        "Sample deviation requires at least two selected variables.",
                    ));
                }
                Fit::Indices(indices)
            }
            Scaler::CenteredVector { variables, .. } => {
                Fit::Indices(resolve_variables(variables, p)?)
            }
            Scaler::ConstantBaseline {
                start,
                end,
                units,
                axis: own,
            } => {
                let positions: Vec<f64> = start.iter().chain(end.iter()).copied().collect();
                let (coordinates, use_axis) = position_axis(
                    *units,
                    own.as_deref(),
                    axis,
                    p,
                    "patworks:preprocessing:InvalidAxis",
                    &positions,
                )?;
                let interval = "patworks:preprocessing:InvalidInterval";
                if use_axis {
                    let c = coordinates.unwrap();
                    let first = start.unwrap_or(c[0]);
                    let last = end.unwrap_or(c[1.min(p - 1)]);
                    Fit::Indices(axis_interval(c, Some(first), Some(last), interval)?)
                } else {
                    let limit = |v: Option<f64>, default: f64| -> Result<f64> {
                        match v {
                            None => Ok(default),
                            Some(v) if v < 0.0 || v.fract() != 0.0 => Err(Error::new(
                                interval,
                                "Start and End must be whole indices from 0.",
                            )),
                            Some(v) => Ok(v),
                        }
                    };
                    let (first, last) = (limit(*start, 0.0)?, limit(*end, 1.0)?);
                    if first > last || last >= p as f64 {
                        return Err(Error::new(
                            interval,
                            "The baseline interval must be ordered and within the spectrum.",
                        ));
                    }
                    Fit::Indices((first as usize..=last as usize).collect())
                }
            }
            Scaler::ReferenceBaseline {
                reference,
                scale,
                start,
                end,
                units,
                axis: own,
            } => {
                if let Some(r) = reference {
                    if r.len() != p {
                        return Err(Error::new(
                            "patworks:preprocessing:ReferenceSize",
                            "Reference must contain one value per spectral variable.",
                        ));
                    }
                }
                if !*scale {
                    Fit::Reference(Vec::new())
                } else {
                    let positions: Vec<f64> = start.iter().chain(end.iter()).copied().collect();
                    let (coordinates, use_axis) = position_axis(
                        *units,
                        own.as_deref(),
                        axis,
                        p,
                        "patworks:preprocessing:InvalidAxis",
                        &positions,
                    )?;
                    let interval = "patworks:preprocessing:InvalidInterval";
                    if use_axis {
                        Fit::Reference(axis_interval(coordinates.unwrap(), *start, *end, interval)?)
                    } else {
                        let first = match start {
                            None => 0.0,
                            Some(v) if *v < 0.0 || v.fract() != 0.0 => {
                                return Err(Error::new(
                                    interval,
                                    "Start must be a whole index from 0.",
                                ))
                            }
                            Some(v) => *v,
                        };
                        let last = match end {
                            None | Some(-1.0) => p as f64,
                            Some(v) if v.fract() != 0.0 => {
                                return Err(Error::new(interval, "End must be a whole index."))
                            }
                            Some(v) => *v,
                        };
                        if first >= last {
                            return Err(Error::new(
                                interval,
                                "The scaling start must precede the exclusive end.",
                            ));
                        }
                        let stop = last.min(p as f64);
                        Fit::Reference(if first < stop {
                            (first as usize..stop as usize).collect()
                        } else {
                            Vec::new()
                        })
                    }
                }
            }
        };
        Ok(State::Scaler(fit))
    }

    /// Apply to rows of the fitted width.
    #[cfg(not(feature = "scaler-steps"))]
    pub(super) fn transform(&self, _fit: &Fit, _x: &Mat) -> Result<Mat> {
        unreachable!("{} is fitted in the extras module only", self.name())
    }

    #[cfg(feature = "scaler-steps")]
    pub(super) fn transform(&self, fit: &Fit, x: &Mat) -> Result<Mat> {
        let (n, p) = (x.rows, x.cols);
        let mut out = x.clone();
        match (self, fit) {
            (_, Fit::Columns { center, scale }) => {
                for i in 0..n {
                    for ((v, c), s) in out.row_mut(i).iter_mut().zip(center).zip(scale) {
                        *v = (*v - c) / s;
                    }
                }
            }
            (
                _,
                Fit::MinMax {
                    scale,
                    offset,
                    low,
                    high,
                    clip,
                    ..
                },
            ) => {
                for i in 0..n {
                    for ((v, s), o) in out.row_mut(i).iter_mut().zip(scale).zip(offset) {
                        *v = *v * s + o;
                        if *clip {
                            *v = v.max(*low).min(*high);
                        }
                    }
                }
            }
            (_, Fit::Divide(scale)) => {
                for i in 0..n {
                    for (v, s) in out.row_mut(i).iter_mut().zip(scale) {
                        *v /= s;
                    }
                }
            }
            (_, Fit::PoissonRows { offset }) => {
                for i in 0..n {
                    let level = row_mean(x.row(i)).abs();
                    let divisor = poisson_divisor(level, *offset, Some(i))?;
                    out.row_mut(i).iter_mut().for_each(|v| *v /= divisor);
                }
            }
            (
                _,
                Fit::FeatureMode {
                    shape,
                    mode,
                    center,
                    scale,
                },
            ) => {
                ModeLayout::new(shape, *mode).center_fibers(x, scale, *center, &mut out);
            }
            (_, Fit::Pqn { reference, usable }) => {
                for i in 0..n {
                    let row = out.row_mut(i);
                    let factor = pqn_factor(row, reference, usable);
                    if !factor.is_finite() || factor <= 0.0 {
                        return Err(Error::new(
                            "patworks:preprocessing:InvalidDilution",
                            format!("Each spectrum needs a finite, positive median quotient on the selected reference bands; row {i} (0-based) has {factor}."),
                        ));
                    }
                    row.iter_mut().for_each(|v| *v /= factor);
                }
            }
            (Scaler::SubsetSnv { zero, .. }, Fit::Indices(indices)) => {
                for i in 0..n {
                    let row = out.row_mut(i);
                    let (location, spread) = mean_and_sample_std(row, indices);
                    if spread == 0.0 {
                        if !*zero {
                            return Err(flat_row(
                                "Selected spectral variables have zero spread",
                                i,
                            ));
                        }
                        row.fill(0.0);
                    } else {
                        row.iter_mut().for_each(|v| *v = (*v - location) / spread);
                    }
                }
            }
            (Scaler::CenteredVector { zero, .. }, Fit::Indices(indices)) => {
                for i in 0..n {
                    let row = out.row_mut(i);
                    match centered_unit(row, indices) {
                        Some(_) => {}
                        None if *zero => row.fill(0.0),
                        None => {
                            return Err(flat_row(
                                "Selected spectral variables have zero centered energy",
                                i,
                            ))
                        }
                    }
                }
            }
            (Scaler::ConstantBaseline { .. }, Fit::Indices(indices)) => {
                for i in 0..n {
                    let row = out.row_mut(i);
                    let level = indices.iter().map(|&j| row[j]).sum::<f64>() / indices.len() as f64;
                    row.iter_mut().for_each(|v| *v -= level);
                }
            }
            (
                Scaler::ReferenceBaseline {
                    reference, scale, ..
                },
                Fit::Reference(indices),
            ) => {
                let Some(reference) = reference else {
                    return Ok(out);
                };
                if !*scale {
                    for i in 0..n {
                        for (v, r) in out.row_mut(i).iter_mut().zip(reference) {
                            *v -= r;
                        }
                    }
                    return Ok(out);
                }
                let denominator: f64 = indices.iter().map(|&j| reference[j] * reference[j]).sum();
                let largest = reference.iter().fold(0.0f64, |m, v| m.max(v.abs()));
                if denominator.sqrt() <= indices.len() as f64 * super::ulp(largest) {
                    return Err(Error::new(
                        "patworks:preprocessing:ZeroReferenceNorm",
                        "Reference has zero or near-zero norm in the scaling interval.",
                    ));
                }
                for i in 0..n {
                    let row = out.row_mut(i);
                    let factor =
                        indices.iter().map(|&j| row[j] * reference[j]).sum::<f64>() / denominator;
                    for (v, r) in row.iter_mut().zip(reference) {
                        *v -= factor * r;
                    }
                }
            }
            _ => unreachable!("scaler step and fitted state disagree"),
        }
        let _ = p;
        Ok(out)
    }
}

fn numerical_range(message: &str) -> Error {
    Error::new("patworks:preprocessing:NumericalRange", message.to_string())
}

fn flat_row(what: &str, i: usize) -> Error {
    Error::new(
        "patworks:preprocessing:ZeroNormalizationScale",
        format!("{what}: row {i} (0-based). Set ZeroScale to \"zero\" to return zeros for such spectra."),
    )
}

fn max_of(values: &[f64]) -> f64 {
    // MATLAB max ignores NaN; an empty or all-NaN list gives NaN.
    values
        .iter()
        .filter(|v| !v.is_nan())
        .copied()
        .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))))
        .unwrap_or(f64::NAN)
}

fn row_mean(row: &[f64]) -> f64 {
    row.iter().sum::<f64>() / row.len() as f64
}

/// `poissonDivisors`: `hypot(sqrt(level), sqrt(offset))`, a zero divisor
/// replaced by 1; a non-finite one is an error (`row`: the row it belongs to).
fn poisson_divisor(level: f64, offset: f64, row: Option<usize>) -> Result<f64> {
    let divisor = level.sqrt().hypot(offset.sqrt());
    if !divisor.is_finite() {
        return Err(numerical_range(&match row {
            Some(i) => format!("Poisson divisors exceed floating-point range: row {i} (0-based)."),
            None => "Poisson divisors exceed floating-point range.".to_string(),
        }));
    }
    Ok(if divisor == 0.0 { 1.0 } else { divisor })
}

/// Column minima and maxima.
fn column_extremes(x: &Mat) -> (Vec<f64>, Vec<f64>) {
    let mut min = vec![f64::INFINITY; x.cols];
    let mut max = vec![f64::NEG_INFINITY; x.cols];
    for i in 0..x.rows {
        for (j, v) in x.row(i).iter().enumerate() {
            min[j] = min[j].min(*v);
            max[j] = max[j].max(*v);
        }
    }
    (min, max)
}

/// Column sample standard deviations (N - 1) about `mean`.
fn sample_std(x: &Mat, mean: &[f64]) -> Vec<f64> {
    let mut sum = vec![0.0; x.cols];
    for i in 0..x.rows {
        for ((s, v), m) in sum.iter_mut().zip(x.row(i)).zip(mean) {
            *s += (v - m) * (v - m);
        }
    }
    let d = (x.rows as f64 - 1.0).max(1.0);
    sum.iter().map(|s| (s / d).sqrt()).collect()
}

/// The spread of a column that repeats one value is 0, though computed as
/// about eps (`scale(all(X == X(1, :), 1)) = 0`); every scaler divides by 1
/// there.
fn zero_constant_columns(x: &Mat, spread: &mut [f64]) {
    for (s, constant) in spread.iter_mut().zip(constant_columns(x)) {
        if constant {
            *s = 0.0;
        }
    }
}

/// `ColumnAffine.setAffine`: refuse non-finite statistics, divide by 1
/// where the scale is 0.
fn column_affine(center: Vec<f64>, mut scale: Vec<f64>) -> Result<State> {
    if center.iter().chain(&scale).any(|v| !v.is_finite()) {
        return Err(numerical_range(
            "Fitted column statistics exceed floating-point range. Rescale the input units.",
        ));
    }
    scale
        .iter_mut()
        .filter(|s| **s == 0.0)
        .for_each(|s| *s = 1.0);
    Ok(State::Scaler(Fit::Columns { center, scale }))
}

/// `sampleQuantile` of VastScaler: linear between the order statistics at
/// 1-based position `1 + (n - 1) q`.
fn sample_quantile(sorted: &[f64], q: f64) -> f64 {
    let index = (sorted.len() - 1) as f64 * q;
    let weight = index - index.floor();
    (1.0 - weight) * sorted[index.floor() as usize] + weight * sorted[index.ceil() as usize]
}

fn vast(x: &Mat, center: Location, scaling: Dispersion, decay: f64) -> Result<State> {
    let (n, p) = (x.rows, x.cols);
    let mean = x.column_means();
    let columns: Vec<Vec<f64>> = (0..p).map(|j| x.column(j)).collect();
    let medians = || -> Vec<f64> { columns.iter().map(|c| median(c)).collect() };
    let location = match center {
        Location::Mean => mean.clone(),
        Location::Median => medians(),
        Location::None => vec![0.0; p],
    };
    if matches!(scaling, Dispersion::SampleStd | Dispersion::Vast) && n < 2 {
        return Err(Error::new(
            "patworks:preprocessing:InsufficientRows",
            "Sample dispersion needs at least two calibration rows.",
        ));
    }
    let peak = || -> Vec<f64> {
        columns
            .iter()
            .map(|c| c.iter().fold(0.0f64, |m, v| m.max(v.abs())))
            .collect()
    };
    let mut scale: Vec<f64> = match scaling {
        Dispersion::None => vec![1.0; p],
        Dispersion::SampleStd => sample_std(x, &mean),
        Dispersion::Mad => {
            let m = medians();
            columns
                .iter()
                .zip(&m)
                .map(|(c, m)| median(&c.iter().map(|v| (v - m).abs()).collect::<Vec<f64>>()))
                .collect()
        }
        Dispersion::Iqr => columns
            .iter()
            .map(|c| {
                let mut sorted = c.clone();
                crate::sort::sort_f64(&mut sorted);
                sample_quantile(&sorted, 0.75) - sample_quantile(&sorted, 0.25)
            })
            .collect(),
        Dispersion::Range => {
            let (min, max) = column_extremes(x);
            max.iter().zip(&min).map(|(a, b)| a - b).collect()
        }
        Dispersion::MaxAbs => peak(),
        Dispersion::Rms => columns
            .iter()
            .zip(peak())
            .map(|(c, peak)| {
                let safe = if peak == 0.0 { 1.0 } else { peak };
                let mean_square = c.iter().map(|v| (v / safe) * (v / safe)).sum::<f64>() / n as f64;
                peak * mean_square.sqrt()
            })
            .collect(),
        Dispersion::Level => mean.clone(),
        Dispersion::Vast => sample_std(x, &mean)
            .iter()
            .zip(&mean)
            .map(|(s, m)| if *m != 0.0 { s * (s / m) } else { 0.0 })
            .collect(),
        Dispersion::LogDecay => {
            let span = (p.max(2) - 1) as f64;
            let scale: Vec<f64> = (0..p).map(|j| (-(j as f64 / span) / decay).exp()).collect();
            if scale.contains(&0.0) {
                return Err(numerical_range(
                    "DecayConstant is too small for this feature axis.",
                ));
            }
            scale
        }
    };
    if matches!(
        scaling,
        Dispersion::SampleStd | Dispersion::Iqr | Dispersion::Vast
    ) {
        zero_constant_columns(x, &mut scale);
    }
    column_affine(location, scale)
}

/// Mean and sample standard deviation (N - 1) of `row` at `indices`; the
/// deviation is 0 where the row is flat there ([`is_flat_at`]).
pub(super) fn mean_and_sample_std(row: &[f64], indices: &[usize]) -> (f64, f64) {
    let m = indices.len() as f64;
    let mean = indices.iter().map(|&j| row[j]).sum::<f64>() / m;
    if is_flat_at(row, indices) {
        return (mean, 0.0);
    }
    (
        mean,
        deviation(indices.iter().map(|&j| row[j]), mean, m - 1.0),
    )
}

/// CenteredVectorNormalizer on one row, in place: centre on the mean at
/// `indices`, divide by the largest |value| there, then by the length
/// there. Returns `(amplitude, spread)`, or `None` (row untouched) when it is
/// flat there ([`is_flat_at`]).
pub(super) fn centered_unit(row: &mut [f64], indices: &[usize]) -> Option<(f64, f64)> {
    if is_flat_at(row, indices) {
        return None;
    }
    let mean = indices.iter().map(|&j| row[j]).sum::<f64>() / indices.len() as f64;
    let amplitude = indices
        .iter()
        .fold(0.0f64, |m, &j| m.max((row[j] - mean).abs()));
    if amplitude == 0.0 {
        return None;
    }
    row.iter_mut().for_each(|v| *v = (*v - mean) / amplitude);
    let spread = indices.iter().map(|&j| row[j] * row[j]).sum::<f64>().sqrt();
    row.iter_mut().for_each(|v| *v /= spread);
    Some((amplitude, spread))
}

/// PQN's dilution factor of one row: the median quotient on the usable
/// reference variables.
pub(super) fn pqn_factor(row: &[f64], reference: &[f64], usable: &[usize]) -> f64 {
    let quotients: Vec<f64> = usable.iter().map(|&j| row[j] / reference[j]).collect();
    if quotients.iter().any(|q| q.is_nan()) {
        return f64::NAN;
    }
    median(&quotients)
}

/// The column-major unfolding of a row into an array of `shape`, along
/// 1-based dimension `mode`.
struct ModeLayout {
    /// Distance between neighbouring levels of the mode.
    stride: usize,
    levels: usize,
    /// First variable of each fiber, in MATLAB's unfolding order.
    bases: Vec<usize>,
}

impl ModeLayout {
    fn new(shape: &[usize], mode: usize) -> ModeLayout {
        let stride: usize = shape[..mode - 1].iter().product();
        let levels = shape[mode - 1];
        let p: usize = shape.iter().product();
        let bases = (0..p)
            .filter(|j| (j / stride).is_multiple_of(levels))
            .collect();
        ModeLayout {
            stride,
            levels,
            bases,
        }
    }

    /// One scale per level from all fibers of all calibration rows.
    fn level_scales(&self, x: &Mat, scaling: ModeScaling) -> Result<Vec<f64>> {
        let count = (x.rows * self.bases.len()) as f64;
        let each = |f: &mut dyn FnMut(usize, f64)| {
            for &base in &self.bases {
                for i in 0..x.rows {
                    let row = x.row(i);
                    for l in 0..self.levels {
                        f(l, row[base + l * self.stride]);
                    }
                }
            }
        };
        let mut sums = vec![0.0; self.levels];
        each(&mut |l, v| sums[l] += v);
        let means: Vec<f64> = sums.iter().map(|s| s / count).collect();
        let mut scale = match scaling {
            ModeScaling::None => vec![1.0; self.levels],
            ModeScaling::Rms => {
                let mut peak = vec![0.0f64; self.levels];
                each(&mut |l, v| peak[l] = peak[l].max(v.abs()));
                let mut squares = vec![0.0; self.levels];
                each(&mut |l, v| {
                    let safe = if peak[l] == 0.0 { 1.0 } else { peak[l] };
                    squares[l] += (v / safe) * (v / safe);
                });
                peak.iter()
                    .zip(&squares)
                    .map(|(p, s)| p * (s / count).sqrt())
                    .collect()
            }
            ModeScaling::SampleStd => {
                if count < 2.0 {
                    return Err(Error::new(
                        "patworks:preprocessing:InsufficientRows",
                        "Each feature level needs at least two calibration entries.",
                    ));
                }
                let mut squares = vec![0.0; self.levels];
                each(&mut |l, v| squares[l] += (v - means[l]) * (v - means[l]));
                // A level that repeats one value has spread 0, computed as
                // about eps.
                let first = &x.row(0)[self.bases[0]..];
                let mut varies = vec![false; self.levels];
                each(&mut |l, v| varies[l] |= v != first[l * self.stride]);
                squares
                    .iter()
                    .zip(&varies)
                    .map(|(s, varies)| {
                        if *varies {
                            (s / (count - 1.0)).sqrt()
                        } else {
                            0.0
                        }
                    })
                    .collect()
            }
            ModeScaling::Poisson => means.iter().map(|m| m.abs().sqrt()).collect(),
        };
        if scale.iter().any(|s| !s.is_finite()) {
            return Err(numerical_range(
                "Feature mode scales exceed floating-point range.",
            ));
        }
        scale
            .iter_mut()
            .filter(|s| **s == 0.0)
            .for_each(|s| *s = 1.0);
        Ok(scale)
    }

    /// Divide each level by its scale and subtract each fiber's location.
    fn center_fibers(&self, x: &Mat, scale: &[f64], center: Location, out: &mut Mat) {
        let mut fiber = vec![0.0; self.levels];
        for i in 0..x.rows {
            let row = x.row(i);
            for &base in &self.bases {
                for (l, f) in fiber.iter_mut().enumerate() {
                    *f = row[base + l * self.stride] / scale[l];
                }
                let location = match center {
                    Location::None => 0.0,
                    Location::Mean => fiber.iter().sum::<f64>() / self.levels as f64,
                    Location::Median => median(&fiber),
                };
                let target = out.row_mut(i);
                for (l, f) in fiber.iter().enumerate() {
                    target[base + l * self.stride] = f - location;
                }
            }
        }
    }
}
