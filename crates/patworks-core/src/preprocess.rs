//! Preprocessing steps of `patworks.preprocessing`, fitted and applied as in
//! PATworks: `Step` holds a step's options, `Step::fit` learns from the
//! calibration rows (if the step learns anything) and returns a `Fitted`
//! step whose `transform` applies to any rows of the same width.
//!
//! A step is *row-wise* when each output row depends on that input row
//! alone (SNV, derivatives, smoothing, row normalisation, fixed baselines,
//! selection). Row-wise steps learn nothing from other samples, so a
//! cross-validation may apply them to all rows once; the others (MSC,
//! column scaling) must be refitted inside every training fold.
//!
//! Indices are 0-based. A step is specified in JSON as
//! `{"step": "SavGol", "Window": 15, "PolyOrder": 2, "Derivative": 1}`, with
//! PATworks' class and option names (case is ignored, so `polyOrder` works
//! too).

use crate::error::{Error, Result};
use crate::json::Value;
use crate::lstsq::Qr;
use crate::matrix::Mat;

/// End handling of the window filters (scipy.ndimage names).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Padding {
    /// Repeat the end value.
    Nearest,
    /// Zeros (`constant` and `grid-constant`).
    Constant,
    /// Periodic (`wrap` and `grid-wrap`).
    Wrap,
    /// Half-sample symmetric, end value repeated (`reflect`, `grid-mirror`).
    Reflect,
    /// Whole-sample symmetric, end value not repeated.
    Mirror,
    /// Savitzky-Golay only: polynomial fit to the first and last windows.
    Interp,
}

impl Padding {
    fn parse(text: &str, allowed: &[&str]) -> Result<Padding> {
        let lower = text.to_ascii_lowercase();
        if !allowed.contains(&lower.as_str()) {
            return Err(Error::new(
                "patworks:preprocessing:PaddingMode",
                format!(
                    "PaddingMode must be one of {}; got \"{text}\".",
                    allowed.join(", ")
                ),
            ));
        }
        Ok(match lower.as_str() {
            "nearest" => Padding::Nearest,
            "constant" | "grid-constant" => Padding::Constant,
            "wrap" | "grid-wrap" => Padding::Wrap,
            "reflect" | "grid-mirror" => Padding::Reflect,
            "mirror" => Padding::Mirror,
            _ => Padding::Interp,
        })
    }
}

/// Which columns `IndexSelector` keeps.
#[derive(Clone, Debug, PartialEq)]
pub enum Features {
    All,
    Mask(Vec<bool>),
    /// 0-based; negative counts from the end (-1 is the last variable).
    Indices(Vec<i64>),
    /// Axis values; each selects the nearest variable.
    AxisValues(Vec<f64>),
}

/// How `RangeSelector` reads `start` and `end`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PositionUnits {
    /// Axis values when an axis is known, else indices.
    Auto,
    Index,
    Axis,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum IntensityUnit {
    Absorbance,
    Transmittance,
    Reflectance,
    KubelkaMunk,
    Pseudoabsorbance,
}

/// A preprocessing step and its options.
#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    Snv,
    Msc {
        median: bool,
        reference: Option<Vec<f64>>,
        weights: Option<Vec<f64>>,
    },
    SavGol {
        window: usize,
        poly_order: usize,
        derivative: usize,
        padding: Padding,
        /// `Dimension = 1`: filter each variable across the samples.
        across_samples: bool,
    },
    NorrisWilliams {
        window: usize,
        gap: usize,
        derivative: usize,
        padding: Padding,
    },
    PolynomialBaseline {
        order: usize,
        indices: Option<Vec<usize>>,
    },
    LinearBaseline,
    VectorNormalizer {
        l_norm: u32,
    },
    RangeNormalizer {
        use_min: bool,
    },
    StandardScaler {
        with_mean: bool,
        with_std: bool,
    },
    ParetoScaler {
        p: f64,
        with_mean: bool,
    },
    MeanCenter,
    NonNegativeClip {
        abs: bool,
    },
    MeanFilter {
        window: usize,
        padding: Padding,
    },
    MedianFilter {
        window: usize,
        padding: Padding,
    },
    IntensityConverter {
        input: IntensityUnit,
        output: IntensityUnit,
    },
    IndexSelector {
        features: Features,
        axis: Option<Vec<f64>>,
    },
    RangeSelector {
        start: Option<f64>,
        end: Option<f64>,
        units: PositionUnits,
        /// K axis intervals [low, high]; their union is kept.
        ranges: Vec<[f64; 2]>,
        axis: Option<Vec<f64>>,
    },
}

fn option_error(message: impl Into<String>) -> Error {
    Error::new("patworks:preprocessing:InvalidOption", message)
}

struct Options<'a> {
    value: &'a Value,
    step: &'a str,
}

impl Options<'_> {
    fn get(&self, key: &str) -> Option<&Value> {
        self.value.get_ci(key).filter(|v| !matches!(v, Value::Null))
    }

    fn number(&self, key: &str, default: f64) -> Result<f64> {
        match self.get(key) {
            None => Ok(default),
            Some(v) => v.as_f64().filter(|x| x.is_finite()).ok_or_else(|| {
                option_error(format!("{}: {key} must be a finite number.", self.step))
            }),
        }
    }

    fn whole(&self, key: &str, default: usize, minimum: usize) -> Result<usize> {
        let value = self.number(key, default as f64)?;
        if value.fract() != 0.0 || value < minimum as f64 || value > 1e9 {
            return Err(option_error(format!(
                "{}: {key} must be a whole number of at least {minimum}; got {value}.",
                self.step
            )));
        }
        Ok(value as usize)
    }

    fn flag(&self, key: &str, default: bool) -> Result<bool> {
        match self.get(key) {
            None => Ok(default),
            Some(v) => v.as_bool().ok_or_else(|| {
                option_error(format!("{}: {key} must be true or false.", self.step))
            }),
        }
    }

    fn text(&self, key: &str, default: &str) -> Result<String> {
        match self.get(key) {
            None => Ok(default.to_string()),
            Some(v) => v
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| option_error(format!("{}: {key} must be text.", self.step))),
        }
    }

    fn vector(&self, key: &str) -> Result<Option<Vec<f64>>> {
        match self.get(key) {
            None => Ok(None),
            Some(v) => {
                let values = v.as_f64_vec().ok_or_else(|| {
                    option_error(format!("{}: {key} must be a list of numbers.", self.step))
                })?;
                if values.iter().any(|x| !x.is_finite()) {
                    return Err(option_error(format!(
                        "{}: {key} must be finite.",
                        self.step
                    )));
                }
                Ok(if values.is_empty() {
                    None
                } else {
                    Some(values)
                })
            }
        }
    }

    /// Reject keys the step does not take, so a typo is not silently ignored.
    fn only(&self, keys: &[&str]) -> Result<()> {
        for (key, _) in self.value.members() {
            let known = ["step", "op", "kind"]
                .iter()
                .chain(keys)
                .any(|k| k.eq_ignore_ascii_case(key));
            if !known {
                return Err(option_error(format!(
                    "{} takes no option \"{key}\"{}.",
                    self.step,
                    if keys.is_empty() {
                        String::new()
                    } else {
                        format!(" (it takes {})", keys.join(", "))
                    }
                )));
            }
        }
        Ok(())
    }
}

fn unit(text: &str) -> Result<IntensityUnit> {
    Ok(match text.to_ascii_lowercase().as_str() {
        "absorbance" => IntensityUnit::Absorbance,
        "transmittance" => IntensityUnit::Transmittance,
        "reflectance" => IntensityUnit::Reflectance,
        "kubelka_munk" => IntensityUnit::KubelkaMunk,
        "pseudoabsorbance" => IntensityUnit::Pseudoabsorbance,
        _ => {
            return Err(option_error(format!(
                "IntensityConverter: unknown unit \"{text}\"."
            )))
        }
    })
}

/// Every step name `Step::from_json` accepts, in PATworks' spelling.
pub const STEP_NAMES: &[&str] = &[
    "SNV",
    "MSC",
    "SavGol",
    "NorrisWilliamsDerivative",
    "PolynomialBaseline",
    "LinearBaseline",
    "VectorNormalizer",
    "RangeNormalizer",
    "StandardScaler",
    "ParetoScaler",
    "MeanCenter",
    "NonNegativeClip",
    "MeanFilter",
    "MedianFilter",
    "IntensityConverter",
    "IndexSelector",
    "RangeSelector",
];

impl Step {
    /// Parse `{"step": name, ...options}` (also `op` or `kind` for the name).
    pub fn from_json(value: &Value) -> Result<Step> {
        let raw = ["step", "op", "kind"]
            .iter()
            .find_map(|k| value.get_ci(k).and_then(Value::as_str))
            .ok_or_else(|| {
                option_error("A step needs a \"step\" name, such as \"SNV\" or \"SavGol\".")
            })?;
        let name = raw.strip_prefix("patworks.preprocessing.").unwrap_or(raw);
        let canonical = STEP_NAMES
            .iter()
            .find(|n| n.eq_ignore_ascii_case(name))
            .copied()
            .or(match name.to_ascii_lowercase().as_str() {
                "savitzkygolay" | "sg" => Some("SavGol"),
                "norriswilliams" => Some("NorrisWilliamsDerivative"),
                "detrend" => Some("PolynomialBaseline"),
                _ => None,
            })
            .ok_or_else(|| {
                Error::new(
                    "patworks:preprocessing:UnknownStep",
                    format!(
                        "Unknown step \"{raw}\". Known steps: {}.",
                        STEP_NAMES.join(", ")
                    ),
                )
            })?;
        let o = Options {
            value,
            step: canonical,
        };
        let step = match canonical {
            "SNV" => {
                o.only(&[])?;
                Step::Snv
            }
            "MSC" => {
                o.only(&["Method", "Reference", "Weights"])?;
                let method = o.text("Method", "mean")?.to_ascii_lowercase();
                if method != "mean" && method != "median" {
                    return Err(option_error("MSC: Method must be \"mean\" or \"median\"."));
                }
                Step::Msc {
                    median: method == "median",
                    reference: o.vector("Reference")?,
                    weights: o.vector("Weights")?,
                }
            }
            "SavGol" => {
                o.only(&[
                    "Window",
                    "PolyOrder",
                    "Derivative",
                    "PaddingMode",
                    "Dimension",
                ])?;
                let window = o.whole("Window", 3, 3)?;
                let poly_order = o.whole("PolyOrder", 1, 0)?;
                let derivative = o.whole("Derivative", 0, 0)?;
                let dimension = o.whole("Dimension", 2, 1)?;
                if dimension > 2 {
                    return Err(option_error("SavGol: Dimension must be 1 or 2."));
                }
                if derivative == 0 && window % 2 == 0 {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidWindowLength",
                        "Window must be odd when Derivative is 0.",
                    ));
                }
                if poly_order >= window {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidPolynomialOrder",
                        "PolyOrder must be less than Window.",
                    ));
                }
                let padding = Padding::parse(
                    &o.text("PaddingMode", "nearest")?,
                    &["nearest", "mirror", "constant", "wrap", "interp"],
                )?;
                Step::SavGol {
                    window,
                    poly_order,
                    derivative,
                    padding,
                    across_samples: dimension == 1,
                }
            }
            "NorrisWilliamsDerivative" => {
                o.only(&["Window", "GapSize", "Derivative", "PaddingMode"])?;
                let window = o.whole("Window", 5, 3)?;
                let gap = o.whole("GapSize", 3, 1)?;
                let derivative = o.whole("Derivative", 1, 1)?;
                if derivative > 2 {
                    return Err(option_error(
                        "NorrisWilliamsDerivative: Derivative must be 1 or 2.",
                    ));
                }
                if derivative == 2 && (gap < 3 || gap % 2 == 0) {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidGapSize",
                        "Derivative=2 needs an odd GapSize of at least 3 (a symmetric second difference).",
                    ));
                }
                let padding = Padding::parse(
                    &o.text("PaddingMode", "nearest")?,
                    &["nearest", "constant", "reflect", "mirror", "wrap"],
                )?;
                Step::NorrisWilliams {
                    window,
                    gap,
                    derivative,
                    padding,
                }
            }
            "PolynomialBaseline" => {
                o.only(&["Order", "Indices"])?;
                let order = o.whole("Order", 1, 0)?;
                let indices = match o.vector("Indices")? {
                    None => None,
                    Some(values) => {
                        if values.iter().any(|v| v.fract() != 0.0 || *v < 0.0) {
                            return Err(Error::new(
                                "patworks:preprocessing:InvalidIndices",
                                "Indices must be whole numbers from 0.",
                            ));
                        }
                        Some(values.iter().map(|v| *v as usize).collect())
                    }
                };
                Step::PolynomialBaseline { order, indices }
            }
            "LinearBaseline" => {
                o.only(&[])?;
                Step::LinearBaseline
            }
            "VectorNormalizer" => {
                o.only(&["LNorm"])?;
                Step::VectorNormalizer {
                    l_norm: o.whole("LNorm", 2, 1)? as u32,
                }
            }
            "RangeNormalizer" => {
                o.only(&["UseMin"])?;
                Step::RangeNormalizer {
                    use_min: o.flag("UseMin", true)?,
                }
            }
            "StandardScaler" => {
                o.only(&["WithMean", "WithStd"])?;
                Step::StandardScaler {
                    with_mean: o.flag("WithMean", true)?,
                    with_std: o.flag("WithStd", true)?,
                }
            }
            "ParetoScaler" => {
                o.only(&["P", "WithMean"])?;
                let p = o.number("P", 0.5)?;
                if !(0.0..=1.0).contains(&p) {
                    return Err(option_error("ParetoScaler: P must lie between 0 and 1."));
                }
                Step::ParetoScaler {
                    p,
                    with_mean: o.flag("WithMean", true)?,
                }
            }
            "MeanCenter" => {
                o.only(&[])?;
                Step::MeanCenter
            }
            "NonNegativeClip" => {
                o.only(&["Mode"])?;
                let mode = o.text("Mode", "zero")?.to_ascii_lowercase();
                if mode != "zero" && mode != "abs" {
                    return Err(option_error(
                        "NonNegativeClip: Mode must be \"zero\" or \"abs\".",
                    ));
                }
                Step::NonNegativeClip { abs: mode == "abs" }
            }
            "MeanFilter" => {
                o.only(&["Window", "PaddingMode"])?;
                Step::MeanFilter {
                    window: o.whole("Window", 3, 1)?,
                    padding: Padding::parse(
                        &o.text("PaddingMode", "nearest")?,
                        &["nearest", "constant", "reflect", "mirror", "wrap"],
                    )?,
                }
            }
            "MedianFilter" => {
                o.only(&["Window", "PaddingMode"])?;
                let window = o.whole("Window", 3, 3)?;
                if window % 2 == 0 {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidWindowLength",
                        "Window must be odd for MedianFilter.",
                    ));
                }
                Step::MedianFilter {
                    window,
                    padding: Padding::parse(
                        &o.text("PaddingMode", "nearest")?,
                        &[
                            "nearest",
                            "constant",
                            "reflect",
                            "mirror",
                            "wrap",
                            "grid-constant",
                            "grid-mirror",
                            "grid-wrap",
                        ],
                    )?,
                }
            }
            "IntensityConverter" => {
                o.only(&["InputUnit", "OutputUnit"])?;
                let input = unit(&o.text("InputUnit", "absorbance")?)?;
                let output = unit(&o.text("OutputUnit", "transmittance")?)?;
                use IntensityUnit::*;
                let supported = matches!(
                    (input, output),
                    (Absorbance, Transmittance)
                        | (Transmittance, Absorbance)
                        | (Reflectance, KubelkaMunk)
                        | (KubelkaMunk, Reflectance)
                        | (Reflectance, Pseudoabsorbance)
                        | (Pseudoabsorbance, Reflectance)
                );
                if !supported {
                    return Err(Error::new(
                        "patworks:preprocessing:UnsupportedConversion",
                        format!("Conversion from {input:?} to {output:?} is unsupported."),
                    ));
                }
                Step::IntensityConverter { input, output }
            }
            "IndexSelector" => {
                o.only(&["Features", "Axis"])?;
                let axis = o.vector("Axis")?;
                let features = match o.get("Features") {
                    None => Features::All,
                    Some(Value::String(s)) if s.eq_ignore_ascii_case("all") => Features::All,
                    Some(Value::Array(items))
                        if !items.is_empty() && items.iter().all(|v| v.as_bool().is_some()) =>
                    {
                        Features::Mask(items.iter().map(|v| v.as_bool().unwrap()).collect())
                    }
                    Some(v) => {
                        let values = v.as_f64_vec().ok_or_else(|| {
                            Error::new(
                                "patworks:preprocessing:InvalidFeatures",
                                "Features must be \"all\", a list of indices, a mask or axis values.",
                            )
                        })?;
                        if values.iter().any(|x| !x.is_finite()) {
                            return Err(Error::new(
                                "patworks:preprocessing:InvalidFeatures",
                                "Features must be finite.",
                            ));
                        }
                        if axis.is_some() {
                            Features::AxisValues(values)
                        } else {
                            if values.iter().any(|x| x.fract() != 0.0) {
                                return Err(Error::new(
                                    "patworks:preprocessing:InvalidFeatures",
                                    "Feature indices must be whole numbers (give Axis to select by axis value).",
                                ));
                            }
                            Features::Indices(values.iter().map(|x| *x as i64).collect())
                        }
                    }
                };
                Step::IndexSelector { features, axis }
            }
            "RangeSelector" => {
                o.only(&["Start", "End", "PositionUnits", "Ranges", "Axis"])?;
                let units = match o
                    .text("PositionUnits", "auto")?
                    .to_ascii_lowercase()
                    .as_str()
                {
                    "auto" => PositionUnits::Auto,
                    "index" => PositionUnits::Index,
                    "axis" => PositionUnits::Axis,
                    other => {
                        return Err(option_error(format!(
                            "RangeSelector: unknown PositionUnits \"{other}\"."
                        )))
                    }
                };
                let mut ranges = Vec::new();
                if let Some(v) = o.get("Ranges") {
                    // [[lo, hi], ...] or one flat pair [lo, hi] (or flat pairs).
                    let flat = v
                        .as_array()
                        .is_some_and(|items| items.iter().all(|x| x.as_f64().is_some()));
                    let parsed = if flat {
                        v.as_f64_vec()
                            .filter(|d| d.len() % 2 == 0)
                            .map(|d| (d.len() / 2, 2, d))
                    } else {
                        v.as_rows()
                    };
                    let (rows, cols, data) = parsed.ok_or_else(|| {
                        Error::new(
                            "patworks:preprocessing:InvalidRange",
                            "Ranges must be [low, high] pairs.",
                        )
                    })?;
                    if rows > 0 && cols != 2 || data.iter().any(|x| !x.is_finite()) {
                        return Err(Error::new(
                            "patworks:preprocessing:InvalidRange",
                            "Ranges must be finite [low, high] pairs.",
                        ));
                    }
                    ranges = data.chunks(2).map(|c| [c[0], c[1]]).collect();
                }
                let start = o.get("Start").map(|_| o.number("Start", 0.0)).transpose()?;
                let end = o.get("End").map(|_| o.number("End", 0.0)).transpose()?;
                if !ranges.is_empty() && (start.is_some() || end.is_some()) {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidRange",
                        "Give either Ranges or Start and End, not both.",
                    ));
                }
                if !ranges.is_empty() && units == PositionUnits::Index {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidRange",
                        "Ranges are axis values; PositionUnits=\"index\" does not apply.",
                    ));
                }
                Step::RangeSelector {
                    start,
                    end,
                    units,
                    ranges,
                    axis: o.vector("Axis")?,
                }
            }
            _ => unreachable!(),
        };
        Ok(step)
    }

    /// The step with every option written out, defaults included, in the
    /// form `from_json` reads: what a recipe records.
    pub fn to_json(&self) -> Value {
        fn num(v: f64) -> Value {
            Value::Number(v)
        }
        fn text(s: &str) -> Value {
            Value::String(s.to_string())
        }
        fn list(v: &[f64]) -> Value {
            Value::Array(v.iter().map(|x| Value::Number(*x)).collect())
        }
        fn padding(p: Padding) -> Value {
            text(match p {
                Padding::Nearest => "nearest",
                Padding::Constant => "constant",
                Padding::Wrap => "wrap",
                Padding::Reflect => "reflect",
                Padding::Mirror => "mirror",
                Padding::Interp => "interp",
            })
        }
        fn intensity(u: IntensityUnit) -> Value {
            text(match u {
                IntensityUnit::Absorbance => "absorbance",
                IntensityUnit::Transmittance => "transmittance",
                IntensityUnit::Reflectance => "reflectance",
                IntensityUnit::KubelkaMunk => "kubelka_munk",
                IntensityUnit::Pseudoabsorbance => "pseudoabsorbance",
            })
        }
        let optional = |v: &Option<Vec<f64>>| v.as_deref().map_or(Value::Null, list);
        let mut members: Vec<(String, Value)> = vec![("step".into(), text(self.name()))];
        let mut put = |key: &str, value: Value| members.push((key.to_string(), value));
        match self {
            Step::Snv | Step::LinearBaseline | Step::MeanCenter => {}
            Step::Msc {
                median,
                reference,
                weights,
            } => {
                put("Method", text(if *median { "median" } else { "mean" }));
                put("Reference", optional(reference));
                put("Weights", optional(weights));
            }
            Step::SavGol {
                window,
                poly_order,
                derivative,
                padding: pad,
                across_samples,
            } => {
                put("Window", num(*window as f64));
                put("PolyOrder", num(*poly_order as f64));
                put("Derivative", num(*derivative as f64));
                put("PaddingMode", padding(*pad));
                put("Dimension", num(if *across_samples { 1.0 } else { 2.0 }));
            }
            Step::NorrisWilliams {
                window,
                gap,
                derivative,
                padding: pad,
            } => {
                put("Window", num(*window as f64));
                put("GapSize", num(*gap as f64));
                put("Derivative", num(*derivative as f64));
                put("PaddingMode", padding(*pad));
            }
            Step::PolynomialBaseline { order, indices } => {
                put("Order", num(*order as f64));
                put(
                    "Indices",
                    indices.as_ref().map_or(Value::Null, |i| {
                        Value::Array(i.iter().map(|v| num(*v as f64)).collect())
                    }),
                );
            }
            Step::VectorNormalizer { l_norm } => put("LNorm", num(*l_norm as f64)),
            Step::RangeNormalizer { use_min } => put("UseMin", Value::Bool(*use_min)),
            Step::StandardScaler {
                with_mean,
                with_std,
            } => {
                put("WithMean", Value::Bool(*with_mean));
                put("WithStd", Value::Bool(*with_std));
            }
            Step::ParetoScaler { p, with_mean } => {
                put("P", num(*p));
                put("WithMean", Value::Bool(*with_mean));
            }
            Step::NonNegativeClip { abs } => put("Mode", text(if *abs { "abs" } else { "zero" })),
            Step::MeanFilter {
                window,
                padding: pad,
            }
            | Step::MedianFilter {
                window,
                padding: pad,
            } => {
                put("Window", num(*window as f64));
                put("PaddingMode", padding(*pad));
            }
            Step::IntensityConverter { input, output } => {
                put("InputUnit", intensity(*input));
                put("OutputUnit", intensity(*output));
            }
            Step::IndexSelector { features, axis } => {
                put(
                    "Features",
                    match features {
                        Features::All => text("all"),
                        Features::Mask(m) => {
                            Value::Array(m.iter().map(|b| Value::Bool(*b)).collect())
                        }
                        Features::Indices(i) => {
                            Value::Array(i.iter().map(|v| num(*v as f64)).collect())
                        }
                        Features::AxisValues(v) => list(v),
                    },
                );
                put("Axis", optional(axis));
            }
            Step::RangeSelector {
                start,
                end,
                units,
                ranges,
                axis,
            } => {
                put("Start", start.map_or(Value::Null, num));
                put("End", end.map_or(Value::Null, num));
                put(
                    "PositionUnits",
                    text(match units {
                        PositionUnits::Auto => "auto",
                        PositionUnits::Index => "index",
                        PositionUnits::Axis => "axis",
                    }),
                );
                put(
                    "Ranges",
                    Value::Array(ranges.iter().map(|r| list(r)).collect()),
                );
                put("Axis", optional(axis));
            }
        }
        Value::Object(members)
    }

    /// PATworks' class name.
    pub fn name(&self) -> &'static str {
        match self {
            Step::Snv => "SNV",
            Step::Msc { .. } => "MSC",
            Step::SavGol { .. } => "SavGol",
            Step::NorrisWilliams { .. } => "NorrisWilliamsDerivative",
            Step::PolynomialBaseline { .. } => "PolynomialBaseline",
            Step::LinearBaseline => "LinearBaseline",
            Step::VectorNormalizer { .. } => "VectorNormalizer",
            Step::RangeNormalizer { .. } => "RangeNormalizer",
            Step::StandardScaler { .. } => "StandardScaler",
            Step::ParetoScaler { .. } => "ParetoScaler",
            Step::MeanCenter => "MeanCenter",
            Step::NonNegativeClip { .. } => "NonNegativeClip",
            Step::MeanFilter { .. } => "MeanFilter",
            Step::MedianFilter { .. } => "MedianFilter",
            Step::IntensityConverter { .. } => "IntensityConverter",
            Step::IndexSelector { .. } => "IndexSelector",
            Step::RangeSelector { .. } => "RangeSelector",
        }
    }

    /// True when every output row depends on its own input row alone, so the
    /// step may be applied to all rows before a cross-validation.
    pub fn is_rowwise(&self) -> bool {
        !matches!(
            self,
            Step::Msc { .. }
                | Step::StandardScaler { .. }
                | Step::ParetoScaler { .. }
                | Step::MeanCenter
                | Step::SavGol {
                    across_samples: true,
                    ..
                }
        )
    }

    /// Learn from the calibration rows `x`; `axis` is the spectral axis of
    /// `x` when known (one value per column).
    pub fn fit(&self, x: &Mat, axis: Option<&[f64]>) -> Result<Fitted> {
        let (n, p) = (x.rows, x.cols);
        if n == 0 || p == 0 {
            return Err(Error::new(
                "patworks:estimator:EmptyInput",
                "No data to fit.",
            ));
        }
        let state = match self {
            Step::Snv => {
                if p < 2 {
                    return Err(Error::new(
                        "patworks:preprocessing:TooFewFeatures",
                        "SNV needs at least two variables.",
                    ));
                }
                State::None
            }
            Step::Msc {
                median,
                reference,
                weights,
            } => {
                let reference = match reference {
                    Some(r) if r.len() != p => {
                        return Err(Error::new(
                            "patworks:preprocessing:ReferenceSize",
                            "Reference must contain one value per spectral variable.",
                        ))
                    }
                    Some(r) => r.clone(),
                    None if *median => column_medians(x),
                    None => x.column_means(),
                };
                let weights = match weights {
                    Some(w) if w.len() != p => {
                        return Err(Error::new(
                            "patworks:preprocessing:WeightsSize",
                            "Weights must contain one value per spectral variable.",
                        ))
                    }
                    Some(w) => w.clone(),
                    None => vec![1.0; p],
                };
                let design = vec![
                    reference
                        .iter()
                        .zip(&weights)
                        .map(|(r, w)| r * w)
                        .collect::<Vec<f64>>(),
                    weights.clone(),
                ];
                if p < 2 {
                    return Err(Error::new(
                        "patworks:preprocessing:SingularReference",
                        "Weighted MSC reference must be nonconstant and have rank two.",
                    ));
                }
                let qr = Qr::new(&design);
                if qr.rank() < 2 {
                    return Err(Error::new(
                        "patworks:preprocessing:SingularReference",
                        "Weighted MSC reference must be nonconstant and have rank two.",
                    ));
                }
                State::Msc {
                    qr,
                    weights,
                    reference,
                }
            }
            Step::SavGol {
                window,
                poly_order,
                derivative,
                padding,
                across_samples,
            } => {
                let length = if *across_samples { n } else { p };
                if *padding == Padding::Interp && length < *window && *derivative > 0 {
                    return Err(Error::new(
                        "patworks:preprocessing:WindowTooLong",
                        "Window cannot exceed the feature count in interp mode.",
                    ));
                }
                State::SavGol(savgol_coefficients(*window, *poly_order, *derivative))
            }
            Step::NorrisWilliams {
                window,
                gap,
                derivative,
                ..
            } => {
                let smoothing = vec![1.0 / *window as f64; *window];
                let mut difference = vec![0.0; *gap];
                difference[0] = 1.0 / *gap as f64;
                if *derivative == 1 {
                    difference[*gap - 1] = -1.0 / *gap as f64;
                } else {
                    difference[*gap - 1] = 1.0 / *gap as f64;
                    difference[(*gap - 1) / 2] = -2.0 / *gap as f64;
                }
                State::Kernel(convolve_full(&smoothing, &difference))
            }
            Step::PolynomialBaseline { order, indices } => {
                let positions: Vec<usize> = indices.clone().unwrap_or_else(|| (0..p).collect());
                let mut distinct = positions.clone();
                distinct.sort_unstable();
                distinct.dedup();
                if positions.iter().any(|i| *i >= p) || distinct.len() < order + 1 {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidIndices",
                        "Need Order+1 distinct indices within the spectral width.",
                    ));
                }
                let grid = linspace(-1.0, 1.0, p);
                let design: Vec<Vec<f64>> = (0..=*order)
                    .map(|k| grid.iter().map(|g| g.powi(k as i32)).collect())
                    .collect();
                let subset: Vec<Vec<f64>> = design
                    .iter()
                    .map(|c| positions.iter().map(|i| c[*i]).collect())
                    .collect();
                State::Polynomial {
                    qr: Qr::new(&subset),
                    design,
                    positions,
                }
            }
            Step::LinearBaseline => {
                if p < 2 {
                    return Err(Error::new(
                        "patworks:preprocessing:TooFewFeatures",
                        "Endpoint correction requires at least two variables.",
                    ));
                }
                State::None
            }
            Step::RangeNormalizer { use_min } => {
                if *use_min && p < 2 {
                    return Err(Error::new(
                        "patworks:preprocessing:TooFewFeatures",
                        "Range normalization needs at least two variables (one variable has zero range).",
                    ));
                }
                State::None
            }
            Step::StandardScaler {
                with_mean,
                with_std,
            } => {
                let mean = x.column_means();
                let mut center = vec![0.0; p];
                let mut scale = vec![1.0; p];
                if *with_std {
                    let variance = column_variances(x, &mean);
                    let nf = n as f64;
                    for j in 0..p {
                        // scikit-learn's test for a constant column.
                        let constant = variance[j]
                            <= nf * f64::EPSILON * variance[j]
                                + (nf * mean[j] * f64::EPSILON).powi(2);
                        scale[j] = if constant { 1.0 } else { variance[j].sqrt() };
                    }
                    if *with_mean {
                        center = mean;
                    }
                } else if *with_mean {
                    center = mean;
                }
                affine(center, scale)?
            }
            Step::ParetoScaler {
                p: power,
                with_mean,
            } => {
                let mean = x.column_means();
                let variance = column_variances(x, &mean);
                let scale: Vec<f64> = variance
                    .iter()
                    .map(|v| {
                        let s = v.sqrt().powf(*power);
                        if s.abs() <= 1e-8 {
                            1.0
                        } else {
                            s
                        }
                    })
                    .collect();
                affine(if *with_mean { mean } else { vec![0.0; p] }, scale)?
            }
            Step::MeanCenter => affine(x.column_means(), vec![1.0; p])?,
            Step::IndexSelector {
                features,
                axis: own_axis,
            } => {
                let mut mask = vec![false; p];
                match features {
                    Features::All => mask.fill(true),
                    Features::Mask(m) => {
                        if m.len() != p {
                            return Err(Error::new(
                                "patworks:preprocessing:InvalidFeatures",
                                "The logical mask must match the feature width.",
                            ));
                        }
                        mask.copy_from_slice(m);
                    }
                    Features::Indices(indices) => {
                        for &i in indices {
                            let index = if i < 0 { p as i64 + i } else { i };
                            if index < 0 || index >= p as i64 {
                                return Err(Error::new(
                                    "patworks:preprocessing:InvalidFeatures",
                                    "Feature indices must be within the spectrum.",
                                ));
                            }
                            mask[index as usize] = true;
                        }
                    }
                    Features::AxisValues(values) => {
                        let coordinates = match own_axis {
                            Some(a) if a.len() != p => {
                                return Err(Error::new(
                                    "patworks:preprocessing:InvalidAxis",
                                    "Axis must match the original width.",
                                ))
                            }
                            Some(a) => a.as_slice(),
                            None => axis.ok_or_else(|| {
                                Error::new(
                                    "patworks:preprocessing:NoAxis",
                                    "Selecting by axis value needs an axis.",
                                )
                            })?,
                        };
                        for v in values {
                            mask[axis_point(coordinates, *v, "Features")?] = true;
                        }
                    }
                }
                State::Select(selected(&mask))
            }
            Step::RangeSelector {
                start,
                end,
                units,
                ranges,
                axis: own_axis,
            } => {
                let given = match own_axis {
                    Some(a) if a.len() != p => {
                        return Err(Error::new(
                            "patworks:preprocessing:InvalidAxis",
                            format!("Axis must contain one value per spectral variable ({p})."),
                        ))
                    }
                    Some(a) => Some(a.as_slice()),
                    None if *units == PositionUnits::Index => None,
                    None => axis.filter(|a| a.len() == p && a.iter().all(|v| v.is_finite())),
                };
                let mut mask = vec![false; p];
                if !ranges.is_empty() {
                    let coordinates = given.ok_or_else(|| {
                        Error::new(
                            "patworks:preprocessing:NoAxis",
                            "Ranges are axis values and need an axis with one value per variable.",
                        )
                    })?;
                    for (k, [a, b]) in ranges.iter().enumerate() {
                        let (bottom, top) = (a.min(*b), a.max(*b));
                        let slack = 4.0 * ulp(bottom.abs().max(top.abs()));
                        let mut any = false;
                        for (j, c) in coordinates.iter().enumerate() {
                            if *c >= bottom - slack && *c <= top + slack {
                                mask[j] = true;
                                any = true;
                            }
                        }
                        if !any {
                            return Err(Error::new(
                                "patworks:preprocessing:EmptyRange",
                                format!("Range {} [{bottom} {top}] holds no axis value.", k + 1),
                            ));
                        }
                    }
                } else {
                    let use_axis = match units {
                        PositionUnits::Index => false,
                        PositionUnits::Axis => {
                            if given.is_none() {
                                return Err(Error::new(
                                    "patworks:preprocessing:NoAxis",
                                    format!("PositionUnits=\"axis\" needs an axis with one value per variable ({p})."),
                                ));
                            }
                            true
                        }
                        PositionUnits::Auto => {
                            let is_index_axis = own_axis.is_none()
                                && given.is_some_and(|a| {
                                    a.iter().enumerate().all(|(j, v)| *v == j as f64)
                                });
                            if given.is_none() {
                                // An index past the end (+1 for an exclusive end) is an axis value.
                                if start.iter().chain(end).any(|v| *v > p as f64) {
                                    return Err(Error::new(
                                        "patworks:preprocessing:NoAxis",
                                        "A position exceeds the variables, so it looks like an axis value, but the data has no axis.",
                                    ));
                                }
                                false
                            } else {
                                !is_index_axis
                            }
                        }
                    };
                    if use_axis {
                        let coordinates = given.unwrap();
                        let low = match start {
                            Some(v) => {
                                axis_point(coordinates, *v, "Start")?;
                                *v
                            }
                            None => coordinates[0],
                        };
                        let high = match end {
                            Some(v) => {
                                axis_point(coordinates, *v, "End")?;
                                *v
                            }
                            None => coordinates[p - 1],
                        };
                        let (bottom, top) = (low.min(high), low.max(high));
                        let slack = 4.0 * ulp(bottom.abs().max(top.abs()));
                        for (j, c) in coordinates.iter().enumerate() {
                            mask[j] = *c >= bottom - slack && *c <= top + slack;
                        }
                        if !mask.iter().any(|m| *m) {
                            return Err(Error::new(
                                "patworks:preprocessing:InvalidRange",
                                format!("No axis value lies between {bottom} and {top}; widen Start and End."),
                            ));
                        }
                    } else {
                        let first = match start {
                            None => 0.0,
                            Some(v) if *v < 0.0 || v.fract() != 0.0 => {
                                return Err(Error::new(
                                    "patworks:preprocessing:InvalidRange",
                                    "Start must be a whole index from 0.",
                                ))
                            }
                            Some(v) => *v,
                        };
                        let last = match end {
                            None => p as f64,
                            Some(v) if v.fract() != 0.0 => {
                                return Err(Error::new(
                                    "patworks:preprocessing:InvalidRange",
                                    "End must be a whole index.",
                                ))
                            }
                            Some(v) if *v < 0.0 => p as f64 + v,
                            Some(v) => *v,
                        };
                        let first = first.clamp(0.0, p as f64) as usize;
                        let last = last.clamp(0.0, p as f64) as usize;
                        for m in mask.iter_mut().take(last).skip(first) {
                            *m = true;
                        }
                    }
                }
                State::Select(selected(&mask))
            }
            _ => State::None,
        };
        Ok(Fitted {
            step: self.clone(),
            columns: p,
            state,
        })
    }
}

#[derive(Clone, Debug)]
enum State {
    None,
    Msc {
        qr: Qr,
        weights: Vec<f64>,
        reference: Vec<f64>,
    },
    SavGol(Vec<f64>),
    Kernel(Vec<f64>),
    Polynomial {
        qr: Qr,
        design: Vec<Vec<f64>>,
        positions: Vec<usize>,
    },
    Affine {
        center: Vec<f64>,
        scale: Vec<f64>,
    },
    Select(Vec<usize>),
}

/// A fitted step.
#[derive(Clone, Debug)]
pub struct Fitted {
    pub step: Step,
    /// Width of the data it was fitted on.
    pub columns: usize,
    state: State,
}

impl Fitted {
    /// The input columns the output keeps, in order (selectors), or `None`
    /// when the output has the input's columns.
    pub fn kept_columns(&self) -> Option<&[usize]> {
        match &self.state {
            State::Select(columns) => Some(columns),
            _ => None,
        }
    }

    /// A selector's own `Axis` option (the axis of its input), if given.
    pub fn own_axis(&self) -> Option<&[f64]> {
        match &self.step {
            Step::IndexSelector { axis, .. } | Step::RangeSelector { axis, .. } => axis.as_deref(),
            _ => None,
        }
    }

    /// Output width.
    pub fn output_columns(&self) -> usize {
        self.kept_columns().map_or(self.columns, <[usize]>::len)
    }

    /// The fitted MSC reference spectrum, column centre or scale, when the
    /// step has one.
    pub fn reference(&self) -> Option<&[f64]> {
        match &self.state {
            State::Msc { reference, .. } => Some(reference),
            State::Affine { center, .. } => Some(center),
            _ => None,
        }
    }

    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        if x.cols != self.columns {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!("Expected {} variables, received {}.", self.columns, x.cols),
            ));
        }
        let (n, p) = (x.rows, x.cols);
        if n == 0 {
            return Ok(Mat::zeros(0, self.output_columns()));
        }
        if let Step::SavGol {
            window,
            derivative,
            padding: Padding::Interp,
            across_samples,
            ..
        } = self.step
        {
            // PATworks savitzkyGolayCore refuses at transform time: a
            // derivative cannot fall back to "nearest" for short data.
            let length = if across_samples { n } else { p };
            if derivative > 0 && length < window {
                return Err(Error::new(
                    "patworks:preprocessing:WindowTooLong",
                    "Window cannot exceed the feature count in interp mode.",
                ));
            }
        }
        let mut out = match &self.state {
            State::Select(columns) => {
                let mut out = Mat::zeros(n, columns.len());
                for i in 0..n {
                    let row = x.row(i);
                    for (o, c) in out.row_mut(i).iter_mut().zip(columns) {
                        *o = row[*c];
                    }
                }
                return Ok(out);
            }
            // Filters and SNV write every entry themselves.
            State::SavGol(_) | State::Kernel(_) => Mat::zeros(n, p),
            _ if matches!(
                self.step,
                Step::Snv | Step::MeanFilter { .. } | Step::MedianFilter { .. }
            ) =>
            {
                Mat::zeros(n, p)
            }
            _ => x.clone(),
        };
        match (&self.step, &self.state) {
            (Step::Snv, _) => out = crate::snv::snv(x)?,
            (Step::Msc { .. }, State::Msc { qr, weights, .. }) => {
                for i in 0..n {
                    let weighted: Vec<f64> =
                        x.row(i).iter().zip(weights).map(|(v, w)| v * w).collect();
                    let c = qr.solve(&weighted);
                    out.row_mut(i)
                        .iter_mut()
                        .for_each(|v| *v = (*v - c[1]) / c[0]);
                }
            }
            (
                Step::SavGol {
                    window,
                    poly_order,
                    derivative,
                    padding,
                    across_samples,
                },
                State::SavGol(h),
            ) => {
                let filter =
                    |data: &Mat| savgol_rows(data, h, *window, *poly_order, *derivative, *padding);
                out = if *across_samples {
                    transpose(&filter(&transpose(x)))
                } else {
                    filter(x)
                };
            }
            (Step::NorrisWilliams { padding, .. }, State::Kernel(kernel)) => {
                // conv2(padded, kernel, 'valid'): a true convolution.
                let flipped: Vec<f64> = kernel.iter().rev().copied().collect();
                let left = (kernel.len() - 1) / 2;
                let right = kernel.len() - left - 1;
                correlate_rows(x, &mut out, &flipped, left, right, *padding);
            }
            (Step::MeanFilter { window, padding }, _) => {
                let kernel = vec![1.0 / *window as f64; *window];
                let left = window / 2;
                let right = window - left - 1;
                correlate_rows(x, &mut out, &kernel, left, right, *padding);
            }
            (Step::MedianFilter { window, padding }, _) => {
                let half = (window - 1) / 2;
                let mut padded = Vec::with_capacity(p + 2 * half);
                let mut buffer = vec![0.0; *window];
                for i in 0..n {
                    pad_row(x.row(i), half, half, *padding, &mut padded);
                    for (j, o) in out.row_mut(i).iter_mut().enumerate() {
                        buffer.copy_from_slice(&padded[j..j + window]);
                        // movmedian's default: a window holding NaN gives NaN.
                        if buffer.iter().any(|v| v.is_nan()) {
                            *o = f64::NAN;
                            continue;
                        }
                        buffer.sort_unstable_by(|a, b| a.total_cmp(b));
                        *o = buffer[half];
                    }
                }
            }
            (
                Step::PolynomialBaseline { .. },
                State::Polynomial {
                    qr,
                    design,
                    positions,
                },
            ) => {
                for i in 0..n {
                    let values: Vec<f64> = positions.iter().map(|j| x.get(i, *j)).collect();
                    let c = qr.solve(&values);
                    for (j, o) in out.row_mut(i).iter_mut().enumerate() {
                        *o -= design
                            .iter()
                            .zip(&c)
                            .map(|(column, ck)| column[j] * ck)
                            .sum::<f64>();
                    }
                }
            }
            (Step::LinearBaseline, _) => {
                let fraction = linspace(0.0, 1.0, p);
                for i in 0..n {
                    let row = out.row_mut(i);
                    let (first, last) = (row[0], row[p - 1]);
                    for (v, f) in row.iter_mut().zip(&fraction) {
                        *v -= first + (last - first) * f;
                    }
                }
            }
            (Step::VectorNormalizer { l_norm }, _) => {
                for i in 0..n {
                    let row = out.row_mut(i);
                    let norm = if *l_norm == 1 {
                        row.iter().map(|v| v.abs()).sum::<f64>()
                    } else {
                        row.iter()
                            .map(|v| v.abs().powi(*l_norm as i32))
                            .sum::<f64>()
                            .powf(1.0 / *l_norm as f64)
                    };
                    row.iter_mut().for_each(|v| *v /= norm);
                }
            }
            (Step::RangeNormalizer { use_min }, _) => {
                for i in 0..n {
                    let row = out.row_mut(i);
                    let max = row.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
                    let (offset, factor) = if *use_min {
                        let min = row.iter().cloned().fold(f64::INFINITY, f64::min);
                        (min, max - min)
                    } else {
                        (0.0, max)
                    };
                    row.iter_mut().for_each(|v| *v = (*v - offset) / factor);
                }
            }
            (_, State::Affine { center, scale }) => {
                for i in 0..n {
                    for ((v, c), s) in out.row_mut(i).iter_mut().zip(center).zip(scale) {
                        *v = (*v - c) / s;
                    }
                }
            }
            (Step::NonNegativeClip { abs }, _) => {
                out.data
                    .iter_mut()
                    .for_each(|v| *v = if *abs { v.abs() } else { v.max(0.0) });
            }
            (Step::IntensityConverter { input, output }, _) => {
                use IntensityUnit::*;
                out.data.iter_mut().for_each(|v| {
                    *v = match (input, output) {
                        (Absorbance, Transmittance) | (Pseudoabsorbance, Reflectance) => {
                            10f64.powf(-*v)
                        }
                        (Transmittance, Absorbance) | (Reflectance, Pseudoabsorbance) => {
                            if *v < 0.0 {
                                f64::NAN
                            } else {
                                -v.log10()
                            }
                        }
                        (Reflectance, KubelkaMunk) => (1.0 - *v) * (1.0 - *v) / (2.0 * *v),
                        _ => {
                            let radicand = (1.0 + *v) * (1.0 + *v) - 1.0;
                            (1.0 + *v)
                                - if radicand < 0.0 {
                                    f64::NAN
                                } else {
                                    radicand.sqrt()
                                }
                        }
                    }
                });
            }
            _ => unreachable!("step and fitted state disagree"),
        }
        Ok(out)
    }
}

fn affine(center: Vec<f64>, scale: Vec<f64>) -> Result<State> {
    if center.iter().chain(&scale).any(|v| !v.is_finite()) {
        return Err(Error::new(
            "patworks:preprocessing:NumericalRange",
            "Fitted column statistics exceed floating-point range. Rescale the input units.",
        ));
    }
    Ok(State::Affine { center, scale })
}

fn selected(mask: &[bool]) -> Vec<usize> {
    mask.iter()
        .enumerate()
        .filter(|(_, m)| **m)
        .map(|(j, _)| j)
        .collect()
}

fn ulp(x: f64) -> f64 {
    if x == 0.0 {
        f64::MIN_POSITIVE * f64::EPSILON
    } else {
        let bits = x.abs().to_bits();
        f64::from_bits(bits + 1) - x.abs()
    }
}

/// Nearest variable to an axis value; the value may lie at most half an
/// axis step outside the axis (PATworks `axisPoint`).
pub fn axis_point(coordinates: &[f64], value: f64, label: &str) -> Result<usize> {
    let mut sorted = coordinates.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let (low, high) = (sorted[0], sorted[sorted.len() - 1]);
    let (low_step, high_step) = if sorted.len() > 1 {
        (
            sorted[1] - sorted[0],
            sorted[sorted.len() - 1] - sorted[sorted.len() - 2],
        )
    } else {
        (0.0, 0.0)
    };
    let slack = 4.0 * ulp(low.abs().max(high.abs()).max(value.abs()));
    if value < low - low_step / 2.0 - slack || value > high + high_step / 2.0 + slack {
        return Err(Error::new(
            "patworks:preprocessing:OutsideAxis",
            format!(
                "{label} = {value} lies outside the axis ({low} to {high}). Positions are axis values here; \
                 pass PositionUnits=\"index\" to give variable indices."
            ),
        ));
    }
    let mut best = 0;
    for (j, c) in coordinates.iter().enumerate() {
        if (c - value).abs() < (coordinates[best] - value).abs() {
            best = j;
        }
    }
    Ok(best)
}

/// MATLAB `linspace(a, b, n)`.
fn linspace(a: f64, b: f64, n: usize) -> Vec<f64> {
    if n == 1 {
        return vec![b];
    }
    let step = (b - a) / (n - 1) as f64;
    let mut out: Vec<f64> = (0..n).map(|i| a + i as f64 * step).collect();
    out[n - 1] = b;
    out
}

fn column_medians(x: &Mat) -> Vec<f64> {
    (0..x.cols)
        .map(|j| {
            let mut column = x.column(j);
            column.sort_by(|a, b| a.total_cmp(b));
            let m = column.len();
            if m % 2 == 1 {
                column[m / 2]
            } else {
                0.5 * (column[m / 2 - 1] + column[m / 2])
            }
        })
        .collect()
}

/// Population variances (divisor n).
fn column_variances(x: &Mat, mean: &[f64]) -> Vec<f64> {
    let mut variance = vec![0.0; x.cols];
    for i in 0..x.rows {
        for ((v, value), m) in variance.iter_mut().zip(x.row(i)).zip(mean) {
            *v += (value - m) * (value - m);
        }
    }
    variance.iter_mut().for_each(|v| *v /= x.rows as f64);
    variance
}

fn transpose(x: &Mat) -> Mat {
    let mut out = Mat::zeros(x.cols, x.rows);
    for i in 0..x.rows {
        for j in 0..x.cols {
            out.data[j * x.rows + i] = x.data[i * x.cols + j];
        }
    }
    out
}

fn convolve_full(a: &[f64], b: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; a.len() + b.len() - 1];
    for (i, x) in a.iter().enumerate() {
        for (j, y) in b.iter().enumerate() {
            out[i + j] += x * y;
        }
    }
    out
}

/// One row extended by `left` and `right` values (scipy.ndimage modes).
fn pad_row(row: &[f64], left: usize, right: usize, mode: Padding, out: &mut Vec<f64>) {
    let p = row.len() as i64;
    out.clear();
    if p == 0 {
        return;
    }
    for position in -(left as i64)..p + right as i64 {
        let value = match mode {
            Padding::Nearest | Padding::Interp => row[position.clamp(0, p - 1) as usize],
            Padding::Constant => {
                if (0..p).contains(&position) {
                    row[position as usize]
                } else {
                    0.0
                }
            }
            Padding::Wrap => row[position.rem_euclid(p) as usize],
            Padding::Reflect => {
                let folded = position.rem_euclid(2 * p);
                row[folded.min(2 * p - 1 - folded) as usize]
            }
            Padding::Mirror => {
                if p == 1 {
                    row[0]
                } else {
                    let period = 2 * (p - 1);
                    let folded = position.rem_euclid(period);
                    row[folded.min(period - folded) as usize]
                }
            }
        };
        out.push(value);
    }
}

/// out(i, j) = sum_k kernel[k] * padded_i[j + k].
fn correlate_rows(
    x: &Mat,
    out: &mut Mat,
    kernel: &[f64],
    left: usize,
    right: usize,
    mode: Padding,
) {
    let mut padded = Vec::with_capacity(x.cols + left + right);
    let p = x.cols;
    for i in 0..x.rows {
        pad_row(x.row(i), left, right, mode, &mut padded);
        let row = out.row_mut(i);
        row.fill(0.0);
        // One kernel weight at a time over the whole row (an axpy, which
        // vectorises), rather than one output at a time.
        for (k, w) in kernel.iter().enumerate() {
            for (o, v) in row.iter_mut().zip(&padded[k..k + p]) {
                *o += w * v;
            }
        }
    }
}

/// Savitzky-Golay coefficients h with `y_i = sum_j h_j x_(i - left + j)`
/// (PATworks `savitzkyGolayCore`): `pinv(A') * e_D * D!`, normalised to sum
/// 1 for smoothing.
fn savgol_coefficients(window: usize, poly_order: usize, derivative: usize) -> Vec<f64> {
    if derivative > poly_order {
        return vec![0.0; window];
    }
    let centre = (window as f64 - 1.0) / 2.0;
    let offsets: Vec<f64> = (0..window).map(|j| j as f64 - centre).collect();
    let design: Vec<Vec<f64>> = (0..=poly_order)
        .map(|k| offsets.iter().map(|o| o.powi(k as i32)).collect())
        .collect();
    let mut target = vec![0.0; poly_order + 1];
    target[derivative] = factorial(derivative);
    let mut h = Qr::new(&design).min_norm_transposed(&target);
    if derivative == 0 {
        let sum: f64 = h.iter().sum();
        h.iter_mut().for_each(|v| *v /= sum);
    }
    h
}

fn factorial(k: usize) -> f64 {
    (1..=k).map(|v| v as f64).product()
}

fn savgol_rows(
    x: &Mat,
    h: &[f64],
    window: usize,
    poly_order: usize,
    derivative: usize,
    padding: Padding,
) -> Mat {
    let (n, p) = (x.rows, x.cols);
    let mut out = Mat::zeros(n, p);
    if derivative > poly_order {
        return out;
    }
    // Rows shorter than the window fall back to "nearest" (smoothing only;
    // derivatives were refused at fit time).
    let interp = padding == Padding::Interp && p >= window;
    let left = (window - 1) / 2;
    let right = window - left - 1;
    correlate_rows(
        x,
        &mut out,
        h,
        left,
        right,
        if padding == Padding::Interp {
            Padding::Nearest
        } else {
            padding
        },
    );
    if interp {
        let half = window / 2;
        let positions: Vec<f64> = (0..window).map(|t| t as f64).collect();
        let design: Vec<Vec<f64>> = (0..=poly_order)
            .map(|k| positions.iter().map(|t| t.powi(k as i32)).collect())
            .collect();
        let qr = Qr::new(&design);
        let evaluate = |c: &[f64], t: f64| -> f64 {
            (derivative..=poly_order)
                .map(|k| {
                    c[k] * factorial(k) / factorial(k - derivative)
                        * t.powi((k - derivative) as i32)
                })
                .sum()
        };
        for i in 0..n {
            let row = x.row(i);
            let left_fit = qr.solve(&row[..window]);
            let right_fit = qr.solve(&row[p - window..]);
            let target = out.row_mut(i);
            for t in 0..half {
                target[t] = evaluate(&left_fit, t as f64);
                target[p - half + t] = evaluate(&right_fit, (window - half + t) as f64);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(json: &str) -> Step {
        Step::from_json(&Value::parse(json).unwrap()).unwrap()
    }

    #[test]
    fn parses_names_aliases_and_case() {
        assert_eq!(step(r#"{"step":"snv"}"#), Step::Snv);
        assert_eq!(
            step(
                r#"{"op":"patworks.preprocessing.SavGol","window":7,"polyOrder":2,"derivative":1}"#
            ),
            Step::SavGol {
                window: 7,
                poly_order: 2,
                derivative: 1,
                padding: Padding::Nearest,
                across_samples: false
            }
        );
        assert!(matches!(
            step(r#"{"step":"detrend","Order":2}"#),
            Step::PolynomialBaseline { order: 2, .. }
        ));
        let bad =
            Step::from_json(&Value::parse(r#"{"step":"SavGol","Windw":7}"#).unwrap()).unwrap_err();
        assert!(bad.message.contains("Windw"), "{}", bad.message);
        assert!(
            matches!(step(r#"{"step":"RangeSelector","Ranges":[1000,1100]}"#), Step::RangeSelector { ref ranges, .. } if ranges == &[[1000.0, 1100.0]])
        );
        let unknown = Step::from_json(&Value::parse(r#"{"step":"Wavelet"}"#).unwrap()).unwrap_err();
        assert_eq!(unknown.id, "patworks:preprocessing:UnknownStep");
        let even =
            Step::from_json(&Value::parse(r#"{"step":"SavGol","Window":6}"#).unwrap()).unwrap_err();
        assert_eq!(even.id, "patworks:preprocessing:InvalidWindowLength");
    }

    #[test]
    fn padding_modes_match_scipy_ndimage() {
        let row = [1.0, 2.0, 3.0, 4.0];
        let mut out = Vec::new();
        let cases = [
            (
                Padding::Nearest,
                [1.0, 1.0, 1.0, 1.0, 2.0, 3.0, 4.0, 4.0, 4.0, 4.0],
            ),
            (
                Padding::Constant,
                [0.0, 0.0, 0.0, 1.0, 2.0, 3.0, 4.0, 0.0, 0.0, 0.0],
            ),
            (
                Padding::Wrap,
                [2.0, 3.0, 4.0, 1.0, 2.0, 3.0, 4.0, 1.0, 2.0, 3.0],
            ),
            (
                Padding::Reflect,
                [3.0, 2.0, 1.0, 1.0, 2.0, 3.0, 4.0, 4.0, 3.0, 2.0],
            ),
            (
                Padding::Mirror,
                [4.0, 3.0, 2.0, 1.0, 2.0, 3.0, 4.0, 3.0, 2.0, 1.0],
            ),
        ];
        for (mode, expected) in cases {
            pad_row(&row, 3, 3, mode, &mut out);
            assert_eq!(out, expected, "{mode:?}");
        }
    }

    #[test]
    fn to_json_round_trips_every_step() {
        for name in STEP_NAMES {
            let extra = match *name {
                "IntensityConverter" => r#","InputUnit":"reflectance","OutputUnit":"kubelka_munk""#,
                "RangeSelector" => r#","Ranges":[[1000,1100],[1200,1300]]"#,
                "IndexSelector" => r#","Features":[0,-1]"#,
                "MSC" => r#","Weights":[1,0.5]"#,
                _ => "",
            };
            let original = step(&format!(r#"{{"step":"{name}"{extra}}}"#));
            let written = original.to_json();
            assert_eq!(
                Step::from_json(&written).unwrap(),
                original,
                "{name}: {}",
                written.to_json()
            );
        }
    }

    #[test]
    fn rowwise_flags() {
        assert!(Step::Snv.is_rowwise());
        assert!(!step(r#"{"step":"MSC"}"#).is_rowwise());
        assert!(!step(r#"{"step":"SavGol","Dimension":1}"#).is_rowwise());
        assert!(step(r#"{"step":"RangeSelector","Start":2,"End":5}"#).is_rowwise());
    }
}
