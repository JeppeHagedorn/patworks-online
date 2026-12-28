//! Baselines, smoothers, a derivative, scatter corrections and band
//! features of `patworks.preprocessing` that run in the extras module:
//! `SplineBaseline`, `IModPolyBaseline`, `SNIPBaseline`, `TopHatBaseline`,
//! `GaussianSmoother`, `LOWESSSmoother`, `PSplineSmoother`,
//! `ModifiedSincFilter`, `WaveletDenoiser`, `SIMCADerivative`, `EISC`,
//! `OPLEC`, `SpectralBandFeatures`, `BackgroundFit` ([`crate::background_fit`]),
//! `BEADS` ([`crate::beads`]) and `VSN` ([`crate::vsn`]).
//!
//! [`Smoother`] holds a step's options (PATworks' option names in JSON, keys
//! in any case, `{"step": "SNIPBaseline", "MaxHalfWidth": 30}`),
//! [`Smoother::fit`] learns what the step learns from the calibration rows
//! (and, for EISC and OPLEC, their responses) and returns a
//! [`FittedSmoother`] that transforms rows of the calibration width. In a
//! pipeline they are steps of a [`crate::supervised_pipeline::Chain`],
//! refitted inside every training fold.
//!
//! Row-wise (each output row depends on its input row alone): the four
//! baselines, BackgroundFit, BEADS, the Gaussian, LOWESS and wavelet smoothers, the P-spline
//! smoother with a fixed or per-spectrum lambda, ModifiedSincFilter along
//! the spectra, SIMCADerivative and SpectralBandFeatures. EISC (reference
//! and constituent spectra), OPLEC (loadings and path-length model, from the
//! responses), VSN (weights of the variables) and a P-spline lambda chosen on
//! the calibration rows learn from the data; ModifiedSincFilter with `Dimension = 1` smooths across the
//! rows it is given.
//!
//! Indices are 0-based (PATworks' are 1-based): SplineBaseline's `Indices`
//! and SIMCADerivative's `OutputIndices`. Widths given in axis units (SNIP,
//! top-hat, Gaussian, and the positions of LOWESS and P-splines) follow
//! PATworks' `resolveWidth`/`resolvePositionAxis`: with `PositionUnits`
//! "auto" the data's axis is used when there is one, and an index axis
//! `0, 1, ..., p-1` counts as none (PATworks' `1:p`).

mod portable;

use crate::background_fit::{BackgroundFit, Baseline, FittedBackground};
use crate::beads::{Beads, FittedBeads, Solver, DOUBTFUL};
use crate::error::{Error, Result};
use crate::json::Value;
use crate::lstsq::Qr;
use crate::matrix::Mat;
use crate::preprocess::{PositionUnits, SmoothingLambda};
use crate::supervised_pipeline::one_response;
use crate::svd::{jacobi, svd_econ};
use crate::vsn::{FittedVsn, Vsn, MOST_DRAWS};

const INVALID_OPTION: &str = "patworks:preprocessing:InvalidOption";

/// PSplineSmoother's default `LambdaGrid`, PATworks' `10.^(-4:0.25:6)`, each
/// value correctly rounded (written out, as `DEFAULT_LAMBDA_GRID` of the
/// Whittaker filter, so that no build's `pow` changes a bit).
pub const PSPLINE_LAMBDA_GRID: [f64; 41] = [
    0.0001,
    0.00017782794100389227,
    0.00031622776601683794,
    0.0005623413251903491,
    0.001,
    0.0017782794100389228,
    0.0031622776601683794,
    0.005623413251903491,
    0.01,
    0.01778279410038923,
    0.03162277660168379,
    0.05623413251903491,
    0.1,
    0.1778279410038923,
    0.31622776601683794,
    0.5623413251903491,
    1.0,
    1.7782794100389228,
    3.1622776601683795,
    5.623413251903491,
    10.0,
    17.78279410038923,
    31.622776601683793,
    56.23413251903491,
    100.0,
    177.82794100389228,
    316.22776601683796,
    562.341325190349,
    1000.0,
    1778.2794100389228,
    3162.2776601683795,
    5623.413251903491,
    10000.0,
    17782.794100389227,
    31622.776601683792,
    56234.13251903491,
    100000.0,
    177827.94100389228,
    316227.7660168379,
    562341.3251903491,
    1000000.0,
];

/// Most candidates of a P-spline `LambdaGrid` (each costs a factorisation).
pub const MAX_PSPLINE_GRID: usize = 10_000;

/// ModifiedSincFilter's end handling (`padRows`): "interp" extrapolates
/// linearly with the slope of the two end values (not SavGol's polynomial).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SincPadding {
    Interp,
    Nearest,
    Mirror,
    Constant,
    Wrap,
}

impl SincPadding {
    fn name(self) -> &'static str {
        match self {
            SincPadding::Interp => "interp",
            SincPadding::Nearest => "nearest",
            SincPadding::Mirror => "mirror",
            SincPadding::Constant => "constant",
            SincPadding::Wrap => "wrap",
        }
    }
}

/// A SpectralBandFeatures measure.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Measure {
    Area,
    Height,
    Position,
}

impl Measure {
    pub fn name(self) -> &'static str {
        match self {
            Measure::Area => "area",
            Measure::Height => "height",
            Measure::Position => "position",
        }
    }
}

/// A step of this module and its options.
#[derive(Clone, Debug, PartialEq)]
pub enum Smoother {
    /// Each spectrum minus MATLAB's `spline` (not-a-knot cubic) through its
    /// values at the anchor variables, extrapolated past the end anchors.
    SplineBaseline { indices: Option<Vec<usize>> },
    /// I-ModPoly (Zhao et al. 2007) over `linspace(-1, 1, p)`.
    IModPolyBaseline {
        order: usize,
        tolerance: f64,
        max_iterations: usize,
    },
    /// SNIP peak clipping (Ryan et al. 1988; Morhac et al. 1997).
    SnipBaseline {
        max_half_width: f64,
        decreasing: bool,
        lls: bool,
        units: PositionUnits,
        axis: Option<Vec<f64>>,
    },
    /// Morphological opening (moving minimum, then maximum), optionally
    /// smoothed by a moving mean over the same window.
    TopHatBaseline {
        half_width: f64,
        smooth: bool,
        units: PositionUnits,
        axis: Option<Vec<f64>>,
    },
    /// Nadaraya-Watson smoothing with a truncated Gaussian kernel.
    GaussianSmoother {
        sigma: f64,
        truncate: f64,
        units: PositionUnits,
        axis: Option<Vec<f64>>,
    },
    /// LOWESS (Cleveland 1979): local lines with tricube weights.
    LowessSmoother {
        span: f64,
        robust_iterations: usize,
        units: PositionUnits,
        axis: Option<Vec<f64>>,
    },
    /// P-splines (Eilers and Marx 1996).
    PSplineSmoother {
        num_knots: usize,
        degree: usize,
        order: usize,
        lambda: SmoothingLambda,
        grid: Vec<f64>,
        calibration_scope: bool,
        units: PositionUnits,
        axis: Option<Vec<f64>>,
    },
    /// Modified sinc kernel (Schmid, Rath and Diebold 2022).
    ModifiedSincFilter {
        window: usize,
        n: usize,
        alpha: f64,
        use_corrections: bool,
        padding: SincPadding,
        /// `Dimension = 1`: smooth each variable across the rows.
        across_samples: bool,
    },
    /// Wavelet shrinkage (Donoho and Johnstone 1994, 1995).
    WaveletDenoiser {
        wavelet: String,
        level: usize,
        visu: bool,
        hard: bool,
        periodic: bool,
        level_noise: bool,
    },
    /// Quadratic Savitzky-Golay first derivative, as SIMCA.
    SimcaDerivative { window: usize, crop: bool },
    /// Extended inverted signal correction (Pedersen et al. 2002).
    Eisc {
        order: usize,
        median: bool,
        reference: Option<Vec<f64>>,
        constituents: Option<Vec<Vec<f64>>>,
    },
    /// Optical path-length estimation and correction (Chen et al. 2006).
    Oplec { num_components: usize },
    /// Area, height and peak position of bands given in axis units.
    SpectralBandFeatures {
        bands: Vec<[f64; 2]>,
        names: Vec<String>,
        measures: Vec<Measure>,
        baseline_correction: bool,
    },
    /// Measured backgrounds and a smooth baseline, fitted to each spectrum.
    BackgroundFit(BackgroundFit),
    /// Baseline, sparse peaks and noise (Ning et al. 2014).
    Beads(Beads),
    /// Variable sorting for normalization (Rabatel et al. 2020).
    Vsn(Vsn),
}

/// The class names of this module's steps.
pub const STEP_NAMES: [&str; 16] = [
    "SplineBaseline",
    "IModPolyBaseline",
    "SNIPBaseline",
    "TopHatBaseline",
    "GaussianSmoother",
    "LOWESSSmoother",
    "PSplineSmoother",
    "ModifiedSincFilter",
    "WaveletDenoiser",
    "SIMCADerivative",
    "EISC",
    "OPLEC",
    "SpectralBandFeatures",
    "BackgroundFit",
    "BEADS",
    "VSN",
];

/// The step of this module a JSON step object names, if it is one
/// (`step`, `op` or `kind`; any case; `patworks.preprocessing.` prefix allowed).
pub fn step_name(value: &Value) -> Option<&'static str> {
    let raw = ["step", "op", "kind"]
        .iter()
        .find_map(|k| value.get_ci(k).and_then(Value::as_str))?;
    let name = raw.strip_prefix("patworks.preprocessing.").unwrap_or(raw);
    STEP_NAMES
        .into_iter()
        .find(|n| n.eq_ignore_ascii_case(name))
}

// ------------------------------------------------------------------ options

struct Opts<'a> {
    value: &'a Value,
    step: &'static str,
}

fn option_error(message: impl Into<String>) -> Error {
    Error::new(INVALID_OPTION, message)
}

impl Opts<'_> {
    fn get(&self, key: &str) -> Option<&Value> {
        self.value
            .members()
            .iter()
            .find(|(k, v)| k.eq_ignore_ascii_case(key) && !matches!(v, Value::Null))
            .map(|(_, v)| v)
    }

    fn only(&self, keys: &[&str]) -> Result<()> {
        for (key, _) in self.value.members() {
            let known = ["step", "op", "kind", "version"]
                .iter()
                .chain(keys)
                .any(|k| k.eq_ignore_ascii_case(key));
            if !known {
                return Err(option_error(format!(
                    "{} takes no option \"{key}\" (it takes {}).",
                    self.step,
                    keys.join(", ")
                )));
            }
        }
        Ok(())
    }

    fn number(&self, key: &str, default: f64) -> Result<f64> {
        match self.get(key) {
            None => Ok(default),
            Some(v) => v.as_f64().filter(|x| x.is_finite()).ok_or_else(|| {
                option_error(format!("{}: {key} must be a finite number.", self.step))
            }),
        }
    }

    /// A finite number above 0 (`mustBePositive`).
    fn positive(&self, key: &str, default: f64) -> Result<f64> {
        let v = self.number(key, default)?;
        if v > 0.0 {
            Ok(v)
        } else {
            Err(option_error(format!(
                "{}: {key} must be positive; got {v}.",
                self.step
            )))
        }
    }

    fn whole(&self, key: &str, default: usize, minimum: usize, maximum: usize) -> Result<usize> {
        let v = self.number(key, default as f64)?;
        if v.fract() != 0.0 || v < minimum as f64 || v > maximum as f64 {
            let upper = if maximum >= 1_000_000_000 {
                String::new()
            } else {
                format!(" and at most {maximum}")
            };
            return Err(option_error(format!(
                "{}: {key} must be a whole number of at least {minimum}{upper}; got {v}.",
                self.step
            )));
        }
        Ok(v as usize)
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

    /// One of `allowed`, case sensitive (`mustBeMember`).
    fn member(&self, key: &str, default: &str, allowed: &[&str]) -> Result<String> {
        let value = self.text(key, default)?;
        if allowed.contains(&value.as_str()) {
            Ok(value)
        } else {
            Err(option_error(format!(
                "{}: {key} must be one of \"{}\"; got \"{value}\".",
                self.step,
                allowed.join("\", \"")
            )))
        }
    }

    fn units(&self) -> Result<PositionUnits> {
        Ok(
            match self
                .member("PositionUnits", "auto", &["auto", "index", "axis"])?
                .as_str()
            {
                "index" => PositionUnits::Index,
                "axis" => PositionUnits::Axis,
                _ => PositionUnits::Auto,
            },
        )
    }

    /// A list of finite numbers (a single number is a list of one); empty
    /// or absent is `None`.
    fn vector(&self, key: &str) -> Result<Option<Vec<f64>>> {
        let Some(v) = self.get(key) else {
            return Ok(None);
        };
        let values = match v {
            Value::Number(x) => vec![*x],
            other => other.as_f64_vec().ok_or_else(|| {
                Error::new(
                    "patworks:preprocessing:ExpectedVector",
                    format!("{}: {key} must be a vector or empty.", self.step),
                )
            })?,
        };
        if values.iter().any(|x| !x.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                format!("{}: {key} must be finite.", self.step),
            ));
        }
        Ok(if values.is_empty() {
            None
        } else {
            Some(values)
        })
    }

    /// VSN's settings: "auto" (or nothing: an empty list), a positive number,
    /// or, where `list` says so, several to choose from.
    fn settings(&self, key: &str, integer: bool, list: bool) -> Result<Vec<f64>> {
        let given = match self.get(key) {
            None => Some(Vec::new()),
            Some(Value::String(s)) if s == "auto" => Some(Vec::new()),
            Some(Value::Number(v)) => Some(vec![*v]),
            Some(v) => v.as_f64_vec().filter(|v| list || v.len() < 2),
        };
        given
            .filter(|v| {
                v.iter().all(|v| {
                    v.is_finite()
                        && *v > 0.0
                        && (!integer || (v.fract() == 0.0 && *v <= MOST_DRAWS as f64))
                })
            })
            .ok_or_else(|| {
                let kind = if integer { "whole number" } else { "number" };
                Error::new(
                    "patworks:preprocessing:VSNInvalidSetting",
                    format!(
                        "{}: {key} must be a positive {kind}{}{} or \"auto\".",
                        self.step,
                        if integer {
                            format!(" of at most {MOST_DRAWS}")
                        } else {
                            String::new()
                        },
                        if list { ", a list of them" } else { "" },
                    ),
                )
            })
    }

    /// Rows of a matrix (a flat list is one row); empty or absent is `None`.
    fn rows(&self, key: &str, shape_id: &'static str) -> Result<Option<Vec<Vec<f64>>>> {
        let Some(v) = self.get(key) else {
            return Ok(None);
        };
        let shape = || {
            Error::new(
                shape_id,
                format!(
                    "{}: {key} must be a matrix with one row per item.",
                    self.step
                ),
            )
        };
        let items = match v {
            Value::Number(x) => return Ok(Some(vec![vec![*x]])),
            other => other.as_array().ok_or_else(shape)?,
        };
        if items.is_empty() {
            return Ok(None);
        }
        let rows: Vec<Vec<f64>> = if items.iter().all(|x| matches!(x, Value::Number(_))) {
            vec![v.as_f64_vec().ok_or_else(shape)?]
        } else {
            items
                .iter()
                .map(|r| r.as_f64_vec().ok_or_else(shape))
                .collect::<Result<_>>()?
        };
        if rows.iter().any(|r| r.len() != rows[0].len()) {
            return Err(shape());
        }
        if rows.iter().flatten().any(|x| !x.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                format!("{}: {key} must be finite.", self.step),
            ));
        }
        Ok(Some(rows))
    }

    /// The step's own `Axis` option.
    fn axis(&self) -> Result<Option<Vec<f64>>> {
        self.vector("Axis")
    }

    /// Text values: a string or a list of strings.
    fn texts(&self, key: &str) -> Result<Option<Vec<String>>> {
        let Some(v) = self.get(key) else {
            return Ok(None);
        };
        let bad = || {
            option_error(format!(
                "{}: {key} must be text or a list of text.",
                self.step
            ))
        };
        match v {
            Value::String(s) => Ok(Some(vec![s.clone()])),
            Value::Array(items) => items
                .iter()
                .map(|i| i.as_str().map(str::to_string).ok_or_else(bad))
                .collect::<Result<Vec<_>>>()
                .map(Some),
            _ => Err(bad()),
        }
    }
}

fn units_name(units: PositionUnits) -> &'static str {
    match units {
        PositionUnits::Auto => "auto",
        PositionUnits::Index => "index",
        PositionUnits::Axis => "axis",
    }
}

/// Every Haar/Daubechies/symlet name `waveletFilter` knows.
const WAVELETS: [&str; 16] = [
    "haar", "db1", "db2", "db3", "db4", "db5", "db6", "db7", "db8", "sym2", "sym3", "sym4", "sym5",
    "sym6", "sym7", "sym8",
];

impl Smoother {
    /// Parse a step object of this module.
    pub fn from_json(value: &Value) -> Result<Smoother> {
        let Some(name) = step_name(value) else {
            return Err(option_error("Not a step of this module."));
        };
        let o = Opts { value, step: name };
        Ok(match name {
            "SplineBaseline" => {
                o.only(&["Indices"])?;
                let indices = match o.vector("Indices")? {
                    None => None,
                    Some(v) => {
                        if v.iter().any(|i| i.fract() != 0.0 || *i < 0.0 || *i > 1e9) {
                            return Err(option_error(
                                "SplineBaseline: Indices must be whole numbers of at least 0 (0-based).",
                            ));
                        }
                        Some(v.iter().map(|i| *i as usize).collect())
                    }
                };
                Smoother::SplineBaseline { indices }
            }
            "IModPolyBaseline" => {
                o.only(&["Order", "Tolerance", "MaxIterations"])?;
                let tolerance = o.number("Tolerance", 0.05)?;
                if tolerance < 0.0 {
                    return Err(option_error(format!(
                        "IModPolyBaseline: Tolerance must be at least 0; got {tolerance}."
                    )));
                }
                Smoother::IModPolyBaseline {
                    order: o.whole("Order", 5, 0, 15)?,
                    tolerance,
                    max_iterations: o.whole("MaxIterations", 100, 1, 1_000_000_000)?,
                }
            }
            "SNIPBaseline" => {
                o.only(&[
                    "MaxHalfWidth",
                    "Decreasing",
                    "Transform",
                    "PositionUnits",
                    "Axis",
                ])?;
                Smoother::SnipBaseline {
                    max_half_width: o.positive("MaxHalfWidth", 20.0)?,
                    decreasing: o.flag("Decreasing", false)?,
                    lls: o.member("Transform", "none", &["none", "lls"])? == "lls",
                    units: o.units()?,
                    axis: o.axis()?,
                }
            }
            "TopHatBaseline" => {
                o.only(&["HalfWidth", "SmoothBaseline", "PositionUnits", "Axis"])?;
                Smoother::TopHatBaseline {
                    half_width: o.positive("HalfWidth", 25.0)?,
                    smooth: o.flag("SmoothBaseline", false)?,
                    units: o.units()?,
                    axis: o.axis()?,
                }
            }
            "GaussianSmoother" => {
                o.only(&["Sigma", "Truncate", "PositionUnits", "Axis"])?;
                Smoother::GaussianSmoother {
                    sigma: o.positive("Sigma", 2.0)?,
                    truncate: o.positive("Truncate", 4.0)?,
                    units: o.units()?,
                    axis: o.axis()?,
                }
            }
            "LOWESSSmoother" => {
                o.only(&["Span", "RobustIterations", "PositionUnits", "Axis"])?;
                let span = o.positive("Span", 0.05)?;
                if span > 1.0 {
                    return Err(option_error(format!(
                        "LOWESSSmoother: Span must be at most 1; got {span}."
                    )));
                }
                Smoother::LowessSmoother {
                    span,
                    robust_iterations: o.whole("RobustIterations", 0, 0, 1_000_000_000)?,
                    units: o.units()?,
                    axis: o.axis()?,
                }
            }
            "PSplineSmoother" => {
                o.only(&[
                    "NumKnots",
                    "Degree",
                    "Order",
                    "Lambda",
                    "LambdaGrid",
                    "LambdaScope",
                    "PositionUnits",
                    "Axis",
                ])?;
                let invalid_lambda = || {
                    Error::new(
                        "patworks:preprocessing:InvalidLambda",
                        "Lambda must be a finite non-negative number, \"gcv\" or \"cv\".",
                    )
                };
                let lambda = match o.get("Lambda") {
                    None => SmoothingLambda::Fixed(1.0),
                    Some(Value::Number(v)) if v.is_finite() && *v >= 0.0 => {
                        SmoothingLambda::Fixed(*v)
                    }
                    Some(Value::String(s)) if s.eq_ignore_ascii_case("gcv") => SmoothingLambda::Gcv,
                    Some(Value::String(s)) if s.eq_ignore_ascii_case("cv") => SmoothingLambda::Cv,
                    Some(_) => return Err(invalid_lambda()),
                };
                let grid = match o.vector("LambdaGrid")? {
                    None if o.get("LambdaGrid").is_some() => {
                        return Err(option_error(
                            "PSplineSmoother: LambdaGrid must not be empty.",
                        ))
                    }
                    None => PSPLINE_LAMBDA_GRID.to_vec(),
                    Some(mut g) => {
                        if g.iter().any(|v| *v <= 0.0) {
                            return Err(option_error(
                                "PSplineSmoother: LambdaGrid values must be positive.",
                            ));
                        }
                        if g.len() > MAX_PSPLINE_GRID {
                            return Err(option_error(format!(
                                "PSplineSmoother: LambdaGrid takes at most {MAX_PSPLINE_GRID} values."
                            )));
                        }
                        crate::sort::sort_f64(&mut g);
                        g
                    }
                };
                Smoother::PSplineSmoother {
                    num_knots: o.whole("NumKnots", 101, 2, 1_000_000_000)?,
                    degree: o.whole("Degree", 3, 0, 5)?,
                    order: o.whole("Order", 2, 1, 4)?,
                    lambda,
                    grid,
                    calibration_scope: o.member(
                        "LambdaScope",
                        "spectrum",
                        &["spectrum", "calibration"],
                    )? == "calibration",
                    units: o.units()?,
                    axis: o.axis()?,
                }
            }
            "ModifiedSincFilter" => {
                o.only(&[
                    "Window",
                    "N",
                    "Alpha",
                    "UseCorrections",
                    "PaddingMode",
                    "Dimension",
                ])?;
                let window = o.whole("Window", 21, 3, 1_000_000_000)?;
                let n = o.whole("N", 6, 2, 1_000_000_000)?;
                if window % 2 == 0 {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidWindowLength",
                        "Window must be odd for ModifiedSincFilter.",
                    ));
                }
                if n % 2 != 0 {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidSincOrder",
                        "N must be an even integer.",
                    ));
                }
                let padding = match o
                    .member(
                        "PaddingMode",
                        "interp",
                        &["interp", "nearest", "mirror", "constant", "wrap"],
                    )?
                    .as_str()
                {
                    "nearest" => SincPadding::Nearest,
                    "mirror" => SincPadding::Mirror,
                    "constant" => SincPadding::Constant,
                    "wrap" => SincPadding::Wrap,
                    _ => SincPadding::Interp,
                };
                let dimension = o.number("Dimension", 2.0)?;
                if dimension != 1.0 && dimension != 2.0 {
                    return Err(option_error(format!(
                        "ModifiedSincFilter: Dimension must be 1 or 2; got {dimension}."
                    )));
                }
                Smoother::ModifiedSincFilter {
                    window,
                    n,
                    alpha: o.positive("Alpha", 4.0)?,
                    use_corrections: o.flag("UseCorrections", true)?,
                    padding,
                    across_samples: dimension == 1.0,
                }
            }
            "WaveletDenoiser" => {
                o.only(&[
                    "Wavelet",
                    "Level",
                    "Threshold",
                    "ThresholdRule",
                    "Extension",
                    "NoiseEstimate",
                ])?;
                let wavelet = o.text("Wavelet", "sym8")?.to_lowercase();
                if !WAVELETS.contains(&wavelet.as_str()) {
                    return Err(Error::new(
                        "patworks:preprocessing:UnknownWavelet",
                        format!(
                            "Wavelet \"{wavelet}\" is not available; use \"haar\", \"db1\" to \"db8\" or \"sym2\" to \"sym8\"."
                        ),
                    ));
                }
                Smoother::WaveletDenoiser {
                    wavelet,
                    level: o.whole("Level", 0, 0, 1_000_000_000)?,
                    visu: o.member("Threshold", "sure", &["visu", "sure"])? == "visu",
                    hard: o.member("ThresholdRule", "soft", &["soft", "hard"])? == "hard",
                    periodic: o.member("Extension", "symmetric", &["symmetric", "periodic"])?
                        == "periodic",
                    level_noise: o.member("NoiseEstimate", "finest", &["finest", "level"])?
                        == "level",
                }
            }
            "SIMCADerivative" => {
                o.only(&["Window", "PaddingMode"])?;
                Smoother::SimcaDerivative {
                    window: o.whole("Window", 17, 3, 1_000_000_000)?,
                    crop: o.member("PaddingMode", "crop", &["crop", "nan"])? == "crop",
                }
            }
            "EISC" => {
                o.only(&["Order", "Method", "Reference", "ConstituentSpectra"])?;
                Smoother::Eisc {
                    order: o.whole("Order", 2, 0, 10)?,
                    median: o.member("Method", "mean", &["mean", "median"])? == "median",
                    reference: o.vector("Reference")?,
                    constituents: o.rows(
                        "ConstituentSpectra",
                        "patworks:preprocessing:InterferenceSize",
                    )?,
                }
            }
            "OPLEC" => {
                o.only(&["NumComponents"])?;
                Smoother::Oplec {
                    num_components: o.whole("NumComponents", 3, 1, 1_000_000_000)?,
                }
            }
            "BackgroundFit" => {
                o.only(&[
                    "Background",
                    "BackgroundAxis",
                    "Baseline",
                    "Order",
                    "Lambda",
                    "Asymmetry",
                    "NonNegativeScale",
                    "RemoveBaseline",
                    "MaxIterations",
                ])?;
                let baseline = match o
                    .member(
                        "Baseline",
                        "polynomial",
                        &["polynomial", "whittaker", "none"],
                    )?
                    .as_str()
                {
                    "whittaker" => Baseline::Whittaker,
                    "none" => Baseline::None,
                    _ => Baseline::Polynomial,
                };
                let asymmetry = o.number("Asymmetry", 0.01)?;
                if !(0.0..=1.0).contains(&asymmetry) {
                    return Err(option_error(format!(
                        "BackgroundFit: Asymmetry must be from 0 to 1; got {asymmetry}."
                    )));
                }
                Smoother::BackgroundFit(BackgroundFit {
                    background: o
                        .rows("Background", "patworks:preprocessing:BackgroundSize")?
                        .unwrap_or_default(),
                    background_axis: o.vector("BackgroundAxis")?,
                    baseline,
                    order: o.whole("Order", 2, 0, 15)?,
                    lambda: o.positive("Lambda", 1e6)?,
                    asymmetry,
                    non_negative: o.flag("NonNegativeScale", true)?,
                    remove_baseline: o.flag("RemoveBaseline", true)?,
                    max_iterations: o.whole("MaxIterations", 50, 1, 1_000_000_000)?,
                })
            }
            "BEADS" => {
                o.only(&[
                    "Solver",
                    "Cutoff",
                    "FilterOrder",
                    "Asymmetry",
                    "Lambdas",
                    "MaxIterations",
                    "Padding",
                    "Output",
                ])?;
                let pcg = o.member("Solver", "original", &["original", "pcg"])? == "pcg";
                let cutoff = o.number("Cutoff", 0.006)?;
                if !(cutoff > 0.0 && cutoff < 0.5) {
                    return Err(option_error(format!(
                        "BEADS: Cutoff must be over 0 and under 0.5 (cycles per variable); got {cutoff}."
                    )));
                }
                let lambdas = o.vector("Lambdas")?.unwrap_or(vec![0.4, 4.0, 3.2]);
                let lambdas: [f64; 3] = lambdas
                    .try_into()
                    .ok()
                    .filter(|l: &[f64; 3]| l.iter().all(|v| *v >= 0.0))
                    .ok_or_else(|| {
                        option_error(
                            "BEADS: Lambdas must be three numbers of at least 0: for the peaks, their first and their second differences.",
                        )
                    })?;
                let padding = match o.get("Padding") {
                    None => None,
                    Some(Value::Array(v)) if v.is_empty() => None,
                    Some(v) => match v.as_f64() {
                        Some(m) if m >= 0.0 && m.fract() == 0.0 && m < 1e9 => Some(m as usize),
                        _ => {
                            return Err(Error::new(
                                "patworks:preprocessing:InvalidPadding",
                                "BEADS: Padding must be one whole number of at least 0.",
                            ))
                        }
                    },
                };
                Smoother::Beads(Beads {
                    solver: if pcg { Solver::Pcg } else { Solver::Original },
                    cutoff,
                    filter_order: o.whole("FilterOrder", 1, 1, 2)?,
                    asymmetry: o.positive("Asymmetry", 6.0)?,
                    lambdas,
                    max_iterations: o.whole("MaxIterations", 30, 1, 1_000_000_000)?,
                    padding,
                    denoised: o.member("Output", "corrected", &["corrected", "denoised"])?
                        == "denoised",
                })
            }
            "VSN" => {
                o.only(&[
                    "NumParameters",
                    "ResidualTolerance",
                    "NumCouples",
                    "NumIterations",
                    "Seed",
                    "ZeroScale",
                ])?;
                let whole = |v: Vec<f64>| v.into_iter().map(|v| v as usize).collect::<Vec<_>>();
                Smoother::Vsn(Vsn {
                    num_parameters: if o.get("NumParameters").is_none() {
                        vec![2]
                    } else {
                        whole(o.settings("NumParameters", true, true)?)
                    },
                    tolerances: o.settings("ResidualTolerance", false, true)?,
                    num_couples: whole(o.settings("NumCouples", true, false)?).pop(),
                    num_iterations: whole(o.settings("NumIterations", true, false)?).pop(),
                    seed: match o.number("Seed", 2300.0)? {
                        v if v.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&v) => {
                            v as u32
                        }
                        v => {
                            return Err(option_error(format!(
                                "VSN: Seed must be a whole number from 0 to {}; got {v}.",
                                u32::MAX
                            )))
                        }
                    },
                    zero: o.member("ZeroScale", "error", &["error", "zero"])? == "zero",
                })
            }
            _ => {
                o.only(&["Bands", "BandNames", "Measures", "BaselineCorrection"])?;
                let windows = || {
                    Error::new(
                        "patworks:preprocessing:BandWindows",
                        "Supply lower and upper coordinates for each band.",
                    )
                };
                let bands: Vec<[f64; 2]> =
                    match o.rows("Bands", "patworks:preprocessing:BandWindows")? {
                        None => return Err(windows()),
                        Some(rows) => {
                            if rows[0].len() != 2 {
                                return Err(windows());
                            }
                            rows.iter().map(|r| [r[0], r[1]]).collect()
                        }
                    };
                if bands.iter().any(|b| b[0] >= b[1]) {
                    return Err(windows());
                }
                let names = match o.texts("BandNames")? {
                    None => (1..=bands.len()).map(|k| format!("Band{k}")).collect(),
                    Some(v) if v.is_empty() => {
                        (1..=bands.len()).map(|k| format!("Band{k}")).collect()
                    }
                    Some(v) => v,
                };
                let distinct = |items: &[String]| {
                    let mut order: Vec<usize> = (0..items.len()).collect();
                    crate::sort::sort_indices_by(&mut order, &mut |a, b| items[a].cmp(&items[b]));
                    order.windows(2).all(|w| items[w[0]] != items[w[1]])
                };
                if names.len() != bands.len()
                    || names.iter().any(|n| n.trim().is_empty())
                    || !distinct(&names)
                {
                    return Err(Error::new(
                        "patworks:preprocessing:BandNames",
                        "Supply one distinct name per band.",
                    ));
                }
                let measure_names = o
                    .texts("Measures")?
                    .unwrap_or_else(|| vec!["area".into(), "height".into(), "position".into()]);
                let mut measures = Vec::new();
                for m in &measure_names {
                    measures.push(match m.as_str() {
                        "area" => Measure::Area,
                        "height" => Measure::Height,
                        "position" => Measure::Position,
                        other => {
                            return Err(option_error(format!(
                                "SpectralBandFeatures: Measures must be \"area\", \"height\" or \"position\"; got \"{other}\"."
                            )))
                        }
                    });
                }
                if measures.is_empty() || !distinct(&measure_names) {
                    return Err(Error::new(
                        "patworks:preprocessing:BandMeasures",
                        "Choose one or more distinct measures.",
                    ));
                }
                Smoother::SpectralBandFeatures {
                    bands,
                    names,
                    measures,
                    baseline_correction: o.flag("BaselineCorrection", true)?,
                }
            }
        })
    }

    /// The class name.
    pub fn name(&self) -> &'static str {
        match self {
            Smoother::SplineBaseline { .. } => "SplineBaseline",
            Smoother::IModPolyBaseline { .. } => "IModPolyBaseline",
            Smoother::SnipBaseline { .. } => "SNIPBaseline",
            Smoother::TopHatBaseline { .. } => "TopHatBaseline",
            Smoother::GaussianSmoother { .. } => "GaussianSmoother",
            Smoother::LowessSmoother { .. } => "LOWESSSmoother",
            Smoother::PSplineSmoother { .. } => "PSplineSmoother",
            Smoother::ModifiedSincFilter { .. } => "ModifiedSincFilter",
            Smoother::WaveletDenoiser { .. } => "WaveletDenoiser",
            Smoother::SimcaDerivative { .. } => "SIMCADerivative",
            Smoother::Eisc { .. } => "EISC",
            Smoother::Oplec { .. } => "OPLEC",
            Smoother::SpectralBandFeatures { .. } => "SpectralBandFeatures",
            Smoother::BackgroundFit(_) => "BackgroundFit",
            Smoother::Beads(_) => "BEADS",
            Smoother::Vsn(_) => "VSN",
        }
    }

    /// Whether each output row depends on its input row alone (and the
    /// step learns nothing from the calibration rows but their width and
    /// axis).
    pub fn is_rowwise(&self) -> bool {
        match self {
            Smoother::Eisc { .. } | Smoother::Oplec { .. } | Smoother::Vsn(_) => false,
            Smoother::PSplineSmoother {
                lambda,
                calibration_scope,
                ..
            } => matches!(lambda, SmoothingLambda::Fixed(_)) || !calibration_scope,
            Smoother::ModifiedSincFilter { across_samples, .. } => !across_samples,
            _ => true,
        }
    }

    /// Whether fitting needs the responses.
    pub fn needs_responses(&self) -> bool {
        match self {
            Smoother::Oplec { .. } => true,
            Smoother::Eisc { constituents, .. } => constituents.is_none(),
            _ => false,
        }
    }

    /// Every option resolved, with PATworks' names.
    pub fn to_json(&self) -> Value {
        let s = |t: &str| Value::String(t.to_string());
        let n = |v: f64| Value::Number(v);
        let b = Value::Bool;
        let list = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        let axis = |a: &Option<Vec<f64>>| a.as_ref().map_or(Value::Array(Vec::new()), |v| list(v));
        let mut m: Vec<(&str, Value)> = vec![("step", s(self.name()))];
        match self {
            Smoother::SplineBaseline { indices } => m.push((
                "Indices",
                indices.as_ref().map_or(Value::Array(Vec::new()), |v| {
                    Value::Array(v.iter().map(|i| Value::Number(*i as f64)).collect())
                }),
            )),
            Smoother::IModPolyBaseline {
                order,
                tolerance,
                max_iterations,
            } => m.extend([
                ("Order", n(*order as f64)),
                ("Tolerance", n(*tolerance)),
                ("MaxIterations", n(*max_iterations as f64)),
            ]),
            Smoother::SnipBaseline {
                max_half_width,
                decreasing,
                lls,
                units,
                axis: a,
            } => m.extend([
                ("MaxHalfWidth", n(*max_half_width)),
                ("Decreasing", b(*decreasing)),
                ("Transform", s(if *lls { "lls" } else { "none" })),
                ("PositionUnits", s(units_name(*units))),
                ("Axis", axis(a)),
            ]),
            Smoother::TopHatBaseline {
                half_width,
                smooth,
                units,
                axis: a,
            } => m.extend([
                ("HalfWidth", n(*half_width)),
                ("SmoothBaseline", b(*smooth)),
                ("PositionUnits", s(units_name(*units))),
                ("Axis", axis(a)),
            ]),
            Smoother::GaussianSmoother {
                sigma,
                truncate,
                units,
                axis: a,
            } => m.extend([
                ("Sigma", n(*sigma)),
                ("Truncate", n(*truncate)),
                ("PositionUnits", s(units_name(*units))),
                ("Axis", axis(a)),
            ]),
            Smoother::LowessSmoother {
                span,
                robust_iterations,
                units,
                axis: a,
            } => m.extend([
                ("Span", n(*span)),
                ("RobustIterations", n(*robust_iterations as f64)),
                ("PositionUnits", s(units_name(*units))),
                ("Axis", axis(a)),
            ]),
            Smoother::PSplineSmoother {
                num_knots,
                degree,
                order,
                lambda,
                grid,
                calibration_scope,
                units,
                axis: a,
            } => m.extend([
                ("NumKnots", n(*num_knots as f64)),
                ("Degree", n(*degree as f64)),
                ("Order", n(*order as f64)),
                (
                    "Lambda",
                    match lambda {
                        SmoothingLambda::Fixed(v) => n(*v),
                        SmoothingLambda::Gcv => s("gcv"),
                        SmoothingLambda::Cv => s("cv"),
                    },
                ),
                ("LambdaGrid", list(grid)),
                (
                    "LambdaScope",
                    s(if *calibration_scope {
                        "calibration"
                    } else {
                        "spectrum"
                    }),
                ),
                ("PositionUnits", s(units_name(*units))),
                ("Axis", axis(a)),
            ]),
            Smoother::ModifiedSincFilter {
                window,
                n: order,
                alpha,
                use_corrections,
                padding,
                across_samples,
            } => m.extend([
                ("Window", n(*window as f64)),
                ("N", n(*order as f64)),
                ("Alpha", n(*alpha)),
                ("UseCorrections", b(*use_corrections)),
                ("PaddingMode", s(padding.name())),
                ("Dimension", n(if *across_samples { 1.0 } else { 2.0 })),
            ]),
            Smoother::WaveletDenoiser {
                wavelet,
                level,
                visu,
                hard,
                periodic,
                level_noise,
            } => m.extend([
                ("Wavelet", s(wavelet)),
                ("Level", n(*level as f64)),
                ("Threshold", s(if *visu { "visu" } else { "sure" })),
                ("ThresholdRule", s(if *hard { "hard" } else { "soft" })),
                (
                    "Extension",
                    s(if *periodic { "periodic" } else { "symmetric" }),
                ),
                (
                    "NoiseEstimate",
                    s(if *level_noise { "level" } else { "finest" }),
                ),
            ]),
            Smoother::SimcaDerivative { window, crop } => m.extend([
                ("Window", n(*window as f64)),
                ("PaddingMode", s(if *crop { "crop" } else { "nan" })),
            ]),
            Smoother::Eisc {
                order,
                median,
                reference,
                constituents,
            } => m.extend([
                ("Order", n(*order as f64)),
                ("Method", s(if *median { "median" } else { "mean" })),
                ("Reference", axis(reference)),
                (
                    "ConstituentSpectra",
                    constituents
                        .as_ref()
                        .map_or(Value::Array(Vec::new()), |rows| {
                            Value::Array(rows.iter().map(|r| list(r)).collect())
                        }),
                ),
            ]),
            Smoother::Oplec { num_components } => {
                m.push(("NumComponents", n(*num_components as f64)))
            }
            Smoother::SpectralBandFeatures {
                bands,
                names,
                measures,
                baseline_correction,
            } => m.extend([
                (
                    "Bands",
                    Value::Array(bands.iter().map(|w| list(w)).collect()),
                ),
                (
                    "BandNames",
                    Value::Array(names.iter().map(|t| s(t)).collect()),
                ),
                (
                    "Measures",
                    Value::Array(measures.iter().map(|t| s(t.name())).collect()),
                ),
                ("BaselineCorrection", b(*baseline_correction)),
            ]),
            Smoother::BackgroundFit(f) => m.extend([
                (
                    "Background",
                    Value::Array(f.background.iter().map(|r| list(r)).collect()),
                ),
                ("BackgroundAxis", axis(&f.background_axis)),
                ("Baseline", s(f.baseline.name())),
                ("Order", n(f.order as f64)),
                ("Lambda", n(f.lambda)),
                ("Asymmetry", n(f.asymmetry)),
                ("NonNegativeScale", b(f.non_negative)),
                ("RemoveBaseline", b(f.remove_baseline)),
                ("MaxIterations", n(f.max_iterations as f64)),
            ]),
            Smoother::Beads(f) => m.extend([
                (
                    "Solver",
                    s(match f.solver {
                        Solver::Original => "original",
                        Solver::Pcg => "pcg",
                    }),
                ),
                ("Cutoff", n(f.cutoff)),
                ("FilterOrder", n(f.filter_order as f64)),
                ("Asymmetry", n(f.asymmetry)),
                ("Lambdas", list(&f.lambdas)),
                ("MaxIterations", n(f.max_iterations as f64)),
                (
                    "Padding",
                    f.padding.map_or(Value::Array(Vec::new()), |v| n(v as f64)),
                ),
                (
                    "Output",
                    s(if f.denoised { "denoised" } else { "corrected" }),
                ),
            ]),
            Smoother::Vsn(f) => {
                let auto = |v: Vec<f64>| match v[..] {
                    [] => s("auto"),
                    [one] => n(one),
                    _ => list(&v),
                };
                let counts = |v: &[usize]| auto(v.iter().map(|v| *v as f64).collect());
                m.extend([
                    ("NumParameters", counts(&f.num_parameters)),
                    ("ResidualTolerance", auto(f.tolerances.clone())),
                    ("NumCouples", counts(f.num_couples.as_slice())),
                    ("NumIterations", counts(f.num_iterations.as_slice())),
                    ("Seed", n(f64::from(f.seed))),
                    ("ZeroScale", s(if f.zero { "zero" } else { "error" })),
                ]);
            }
        }
        Value::Object(m.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }
}

// ------------------------------------------------------------------ helpers

fn require_finite(x: &Mat) -> Result<()> {
    if x.rows == 0 || x.cols == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Value must not be empty.",
        ));
    }
    if x.is_finite() {
        Ok(())
    } else {
        Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Value must be finite.",
        ))
    }
}

/// MATLAB `eps(x)`: the distance from |x| to the next larger double.
pub(crate) fn eps_of(x: f64) -> f64 {
    let x = x.abs();
    if !x.is_finite() {
        return f64::NAN;
    }
    if x < f64::MIN_POSITIVE {
        return f64::from_bits(1);
    }
    let exponent = ((x.to_bits() >> 52) & 0x7ff) as i32 - 1023;
    2f64.powi(exponent - 52)
}

/// MATLAB `linspace(a, b, n)`: `a + k (b - a) / (n - 1)`, ends exact.
pub(crate) fn linspace(a: f64, b: f64, n: usize) -> Vec<f64> {
    if n == 1 {
        return vec![b];
    }
    let n1 = (n - 1) as f64;
    let mut out: Vec<f64> = (0..n).map(|k| a + (k as f64 * (b - a)) / n1).collect();
    out[0] = a;
    out[n - 1] = b;
    out
}

/// MATLAB `median` of a non-empty list (the mean of the two middle values
/// for an even count).
fn median(values: &[f64]) -> f64 {
    let mut v = values.to_vec();
    crate::sort::sort_f64(&mut v);
    let n = v.len();
    if n % 2 == 1 {
        v[n / 2]
    } else {
        (v[n / 2 - 1] + v[n / 2]) / 2.0
    }
}

/// PATworks `resolvePositionAxis` (no positions): the coordinates the step
/// reads and whether they are an axis. `own` is the step's Axis option,
/// `data` the data's axis; an index axis `0..p` from the data is no axis.
fn position_axis(
    units: PositionUnits,
    own: Option<&[f64]>,
    data: Option<&[f64]>,
    p: usize,
) -> Result<Option<Vec<f64>>> {
    let coordinates: Option<Vec<f64>> = match own {
        Some(a) if a.len() != p => {
            return Err(Error::new(
                "patworks:preprocessing:InvalidAxis",
                format!("XAxis must contain one value per spectral variable ({p})."),
            ))
        }
        Some(a) => Some(a.to_vec()),
        None if units == PositionUnits::Index => None,
        None => data
            .filter(|a| a.len() == p && a.iter().all(|v| v.is_finite()))
            .map(<[f64]>::to_vec),
    };
    match units {
        PositionUnits::Index => Ok(None),
        PositionUnits::Axis => match coordinates {
            None => Err(Error::new(
                "patworks:preprocessing:NoAxis",
                format!(
                    "PositionUnits=\"axis\" needs an axis with one value per variable ({p}): give Axis, or fit on data with an axis."
                ),
            )),
            some => Ok(some),
        },
        PositionUnits::Auto => match coordinates {
            Some(a) if own.is_none() && a.iter().enumerate().all(|(j, v)| *v == j as f64) => {
                Ok(None)
            }
            other => Ok(other),
        },
    }
}

/// PATworks `resolveWidth`: a width in points and the coordinates (the
/// axis, or `1..=p` when the width is in points).
fn resolve_width(
    value: f64,
    units: PositionUnits,
    own: Option<&[f64]>,
    data: Option<&[f64]>,
    p: usize,
) -> Result<(f64, Vec<f64>, bool)> {
    match position_axis(units, own, data, p)? {
        None => Ok((value, (1..=p).map(|j| j as f64).collect(), false)),
        Some(coordinates) => {
            let steps: Vec<f64> = coordinates
                .windows(2)
                .map(|w| (w[1] - w[0]).abs())
                .collect();
            let step = if steps.is_empty() {
                f64::NAN
            } else {
                median(&steps)
            };
            if !(step > 0.0) {
                return Err(Error::new(
                    "patworks:preprocessing:InvalidAxis",
                    "The axis must change from variable to variable to convert a width in axis units.",
                ));
            }
            Ok((value / step, coordinates, true))
        }
    }
}

/// The `FittedAxis` property: the axis used, or with no axis the variables
/// 0..p-1 (the port's 0-based convention; PATworks reports 1:p and the fit
/// uses 1..p internally, where only differences matter).
fn fitted_axis(axis: &[f64], indexed: bool) -> Value {
    Value::Array(
        axis.iter()
            .map(|v| Value::Number(if indexed { v - 1.0 } else { *v }))
            .collect(),
    )
}

fn require_monotonic(coordinates: &[f64]) -> Result<()> {
    let up = coordinates.windows(2).all(|w| w[1] - w[0] > 0.0);
    let down = coordinates.windows(2).all(|w| w[1] - w[0] < 0.0);
    if up || down {
        Ok(())
    } else {
        Err(Error::new(
            "patworks:preprocessing:AxisNotMonotonic",
            "The axis must be strictly increasing or decreasing.",
        ))
    }
}

/// The responses of a supervised step, one row per spectrum
/// (`decomposition.internal.response`).
fn response<'a>(x: &Mat, y: Option<&'a Mat>) -> Result<&'a Mat> {
    let Some(y) = y else {
        return Err(Error::new(
            "patworks:preprocessing:MissingResponse",
            "This projection requires calibration responses Y.",
        ));
    };
    if y.data.is_empty() {
        return Err(Error::new(
            "patworks:preprocessing:MissingResponse",
            "This projection requires calibration responses Y.",
        ));
    }
    if !y.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Responses must be finite.",
        ));
    }
    if y.rows != x.rows {
        return Err(Error::new(
            "patworks:preprocessing:ResponseSize",
            "Y must contain one row per calibration spectrum.",
        ));
    }
    if x.rows < 2 {
        return Err(Error::new(
            "patworks:preprocessing:TooFewSamples",
            "At least two calibration samples are required.",
        ));
    }
    Ok(y)
}

// ------------------------------------------------------------------ spline

/// MATLAB `spline(x, y, xx)` (not-a-knot), evaluated piecewise as `ppval`:
/// points left of the first knot use the first piece, right of the last the
/// last piece.
fn spline_eval(x: &[f64], y: &[f64], xx: &[f64], out: &mut [f64]) {
    let n = x.len();
    let s = crate::interpolate::spline_slopes(x, y);
    // pwch coefficients per piece: [a, b, c, d] for ((a t + b) t + c) t + d.
    let mut coefs = Vec::with_capacity(n - 1);
    for k in 0..n - 1 {
        let dx = x[k + 1] - x[k];
        let divdif = (y[k + 1] - y[k]) / dx;
        let dzzdx = (divdif - s[k]) / dx;
        let dzdxdx = (s[k + 1] - divdif) / dx;
        coefs.push([(dzdxdx - dzzdx) / dx, 2.0 * dzzdx - dzdxdx, s[k], y[k]]);
    }
    for (value, &t) in out.iter_mut().zip(xx) {
        // ppval: the last break at or below t (the first piece below x[0]).
        let mut piece = 0;
        while piece + 1 < n - 1 && t >= x[piece + 1] {
            piece += 1;
        }
        let d = t - x[piece];
        let c = &coefs[piece];
        *value = ((c[0] * d + c[1]) * d + c[2]) * d + c[3];
    }
}

// ------------------------------------------------------------------ I-ModPoly

fn imodpoly(
    spectrum: &[f64],
    design: &[Vec<f64>],
    tolerance: f64,
    max_iterations: usize,
) -> Vec<f64> {
    let p = spectrum.len();
    let terms = design.len();
    let mut working = spectrum.to_vec();
    let mut keep = vec![true; p];
    let mut previous = f64::INFINITY;
    let mut coefficients = vec![0.0; terms];
    let fit = |keep: &[bool], working: &[f64]| -> Vec<f64> {
        let rows: Vec<usize> = (0..p).filter(|&i| keep[i]).collect();
        let columns: Vec<Vec<f64>> = design
            .iter()
            .map(|c| rows.iter().map(|&i| c[i]).collect())
            .collect();
        let b: Vec<f64> = rows.iter().map(|&i| working[i]).collect();
        Qr::new(&columns).solve(&b)
    };
    let evaluate = |coefficients: &[f64], i: usize| -> f64 {
        design.iter().zip(coefficients).map(|(c, a)| c[i] * a).sum()
    };
    for iteration in 1..=max_iterations {
        coefficients = fit(&keep, &working);
        let mut fitted: Vec<f64> = (0..p)
            .map(|i| {
                if keep[i] {
                    evaluate(&coefficients, i)
                } else {
                    0.0
                }
            })
            .collect();
        // std of the residual over kept points (n - 1).
        let rows: Vec<usize> = (0..p).filter(|&i| keep[i]).collect();
        let m = rows.len() as f64;
        let mean = rows.iter().map(|&i| working[i] - fitted[i]).sum::<f64>() / m;
        let deviation = if rows.len() > 1 {
            (rows
                .iter()
                .map(|&i| {
                    let r = working[i] - fitted[i] - mean;
                    r * r
                })
                .sum::<f64>()
                / (m - 1.0))
                .sqrt()
        } else {
            0.0
        };
        if iteration == 1 {
            let peaks: Vec<bool> = (0..p)
                .map(|i| keep[i] && working[i] > fitted[i] + deviation)
                .collect();
            let remaining = (0..p).filter(|&i| keep[i] && !peaks[i]).count();
            if remaining > terms {
                for i in 0..p {
                    keep[i] = keep[i] && !peaks[i];
                }
                for i in 0..p {
                    fitted[i] = if keep[i] {
                        evaluate(&coefficients, i)
                    } else {
                        0.0
                    };
                }
            }
        }
        for i in 0..p {
            if keep[i] {
                working[i] = working[i].min(fitted[i] + deviation);
            }
        }
        if deviation == 0.0 || (deviation - previous).abs() / deviation < tolerance {
            break;
        }
        previous = deviation;
    }
    (0..p).map(|i| evaluate(&coefficients, i)).collect()
}

// ------------------------------------------------------------------ morphology

/// MATLAB `movmin`/`movmax(x, [w w])` (windows shrink at the ends).
fn moving_extreme(row: &[f64], w: usize, out: &mut [f64], max: bool) {
    let p = row.len();
    // Monotone deque of indices over the window [j - w, j + w].
    let mut deque: std::collections::VecDeque<usize> = std::collections::VecDeque::new();
    let better = |a: f64, b: f64| if max { a >= b } else { a <= b };
    let mut next = 0;
    for j in 0..p {
        let hi = (j + w).min(p - 1);
        while next <= hi {
            while let Some(&back) = deque.back() {
                if better(row[next], row[back]) {
                    deque.pop_back();
                } else {
                    break;
                }
            }
            deque.push_back(next);
            next += 1;
        }
        let lo = j.saturating_sub(w);
        while let Some(&front) = deque.front() {
            if front < lo {
                deque.pop_front();
            } else {
                break;
            }
        }
        out[j] = row[*deque.front().expect("non-empty window")];
    }
}

/// MATLAB `movmean(x, [w w])` (windows shrink at the ends).
fn moving_mean(row: &[f64], w: usize, out: &mut [f64]) {
    let p = row.len();
    for (j, value) in out.iter_mut().enumerate() {
        let lo = j.saturating_sub(w);
        let hi = (j + w).min(p - 1);
        *value = row[lo..=hi].iter().sum::<f64>() / (hi - lo + 1) as f64;
    }
}

// ------------------------------------------------------------------ LOWESS

/// `localLinearCoefficients`: weights `l_ij` (rows of length q) such that
/// the weighted local line at x_i is `sum_j l_ij y_j`.
fn local_linear(coordinates: &[f64], starts: &[usize], q: usize, weights: &[f64]) -> Vec<f64> {
    let p = starts.len();
    let mut out = vec![0.0; p * q];
    for i in 0..p {
        let w = &weights[i * q..(i + 1) * q];
        let x = &coordinates[starts[i]..starts[i] + q];
        let mut total: f64 = w.iter().sum();
        if total == 0.0 {
            total = 1.0;
        }
        let center = w.iter().zip(x).map(|(a, b)| a * b).sum::<f64>() / total;
        let deviation: Vec<f64> = x.iter().map(|v| v - center).collect();
        let spread: f64 = w.iter().zip(&deviation).map(|(a, d)| a * d * d).sum();
        let here = coordinates[i] - center;
        let extent = deviation.iter().fold(0.0f64, |m, d| m.max(d.abs()));
        let usable = spread > (1e-10 * extent) * (1e-10 * extent) * total;
        let row = &mut out[i * q..(i + 1) * q];
        for j in 0..q {
            let slope = if usable {
                here * w[j] * deviation[j] / spread
            } else {
                0.0
            };
            row[j] = w[j] / total + slope;
        }
    }
    out
}

// ------------------------------------------------------------------ P-splines

/// `uniformBSplineBasis`: the degree+1 nonzero B-splines at each point and
/// the 0-based index of the first.
fn bspline_basis(
    x: &[f64],
    lower: f64,
    upper: f64,
    segments: usize,
    degree: usize,
) -> (Vec<Vec<f64>>, Vec<usize>) {
    let mut step = (upper - lower) / segments as f64;
    if step <= 0.0 {
        step = 1.0;
    }
    let mut values = Vec::with_capacity(x.len());
    let mut first = Vec::with_capacity(x.len());
    for &xi in x {
        let position = (xi - lower) / step;
        let segment = position.floor().max(0.0).min((segments - 1) as f64);
        let u = position - segment;
        let mut v = vec![0.0; degree + 1];
        v[0] = 1.0;
        let mut left = vec![0.0; degree + 1];
        let mut right = vec![0.0; degree + 1];
        for d in 1..=degree {
            left[d] = u + d as f64 - 1.0;
            right[d] = d as f64 - u;
            let mut saved = 0.0;
            for r in 0..d {
                let temp = v[r] / (right[r + 1] + left[d - r]);
                v[r] = saved + right[r + 1] * temp;
                saved = left[d - r] * temp;
            }
            v[d] = saved;
        }
        values.push(v);
        first.push(segment as usize);
    }
    (values, first)
}

/// A symmetric band matrix by its lower diagonals: `a[i][d] = A(i + d, i)`.
#[derive(Clone, Debug, PartialEq)]
struct Band {
    n: usize,
    width: usize,
    a: Vec<Vec<f64>>,
}

impl Band {
    fn zeros(n: usize, width: usize) -> Band {
        Band {
            n,
            width,
            a: vec![vec![0.0; width + 1]; n],
        }
    }

    fn at(&self, i: usize, j: usize) -> f64 {
        // Lower triangle, i >= j.
        let d = i - j;
        if d > self.width {
            0.0
        } else {
            self.a[j][d]
        }
    }

    /// Lower Cholesky factor in the same layout (`chol(A, 'lower')`);
    /// `None` when a pivot is not positive (not positive definite).
    fn cholesky(&self) -> Option<Band> {
        let (n, b) = (self.n, self.width);
        let mut l = Band::zeros(n, b);
        for j in 0..n {
            let lo = j.saturating_sub(b);
            let mut pivot = self.at(j, j);
            for k in lo..j {
                let v = l.at(j, k);
                pivot -= v * v;
            }
            if !(pivot > 0.0) {
                return None;
            }
            let diagonal = pivot.sqrt();
            l.a[j][0] = diagonal;
            for i in j + 1..(j + b + 1).min(n) {
                let mut value = self.at(i, j);
                let lo = i.saturating_sub(b);
                for k in lo..j {
                    value -= l.at(i, k) * l.at(j, k);
                }
                l.a[j][i - j] = value / diagonal;
            }
        }
        Some(l)
    }

    /// Solve `L L' x = b` in place with this lower factor.
    fn cholesky_solve(&self, x: &mut [f64]) {
        let (n, b) = (self.n, self.width);
        for i in 0..n {
            let mut v = x[i];
            for k in i.saturating_sub(b)..i {
                v -= self.at(i, k) * x[k];
            }
            x[i] = v / self.a[i][0];
        }
        for i in (0..n).rev() {
            let mut v = x[i];
            for k in i + 1..(i + b + 1).min(n) {
                v -= self.at(k, i) * x[k];
            }
            x[i] = v / self.a[i][0];
        }
    }

    /// `bandedSelectedInverse`: `out[i][d] = inv(A)(i + d, i)` within the
    /// band, from this lower factor (Takahashi, Fagan and Chin 1973).
    fn selected_inverse(&self) -> Vec<Vec<f64>> {
        let (n, b) = (self.n, self.width);
        let fb = |i: usize, e: usize| if i + e < n { self.a[i][e] } else { 0.0 };
        let mut band = vec![vec![0.0; b + 1]; n];
        for i in (0..n).rev() {
            let kmax = b.min(n - 1 - i);
            let lii = fb(i, 0);
            for d in (1..=kmax).rev() {
                let j = i + d;
                let mut total = 0.0;
                for e in 1..=kmax {
                    let k = i + e;
                    if j >= k {
                        total += band[k][j - k] * fb(i, e);
                    } else {
                        total += band[j][k - j] * fb(i, e);
                    }
                }
                band[i][d] = -total / lii;
            }
            let total: f64 = (1..=kmax).map(|e| band[i][e] * fb(i, e)).sum();
            band[i][0] = (1.0 / lii - total) / lii;
        }
        band
    }

    fn dense(&self) -> Vec<Vec<f64>> {
        let mut out = vec![vec![0.0; self.n]; self.n];
        for (j, column) in self.a.iter().enumerate() {
            for (d, v) in column.iter().enumerate() {
                if j + d < self.n {
                    out[j + d][j] = *v;
                    out[j][j + d] = *v;
                }
            }
        }
        out
    }
}

/// Dense LU with partial pivoting (the fallback of a singular P-spline
/// system, as PATworks' `System_ \ rhs`).
#[derive(Clone, Debug, PartialEq)]
struct DenseLu {
    lu: Vec<Vec<f64>>,
    pivots: Vec<usize>,
}

impl DenseLu {
    fn new(mut a: Vec<Vec<f64>>) -> DenseLu {
        let n = a.len();
        let mut pivots = vec![0; n];
        for k in 0..n {
            let mut best = k;
            for i in k + 1..n {
                if a[i][k].abs() > a[best][k].abs() {
                    best = i;
                }
            }
            pivots[k] = best;
            a.swap(k, best);
            let pivot = a[k][k];
            if pivot == 0.0 {
                continue;
            }
            for i in k + 1..n {
                let factor = a[i][k] / pivot;
                a[i][k] = factor;
                if factor != 0.0 {
                    let (top, bottom) = a.split_at_mut(i);
                    let row_k = &top[k];
                    for (target, v) in bottom[0][k + 1..].iter_mut().zip(&row_k[k + 1..]) {
                        *target -= factor * v;
                    }
                }
            }
        }
        DenseLu { lu: a, pivots }
    }

    fn solve(&self, b: &mut [f64]) {
        let n = self.lu.len();
        for k in 0..n {
            b.swap(k, self.pivots[k]);
        }
        for i in 0..n {
            let mut v = b[i];
            for k in 0..i {
                v -= self.lu[i][k] * b[k];
            }
            b[i] = v;
        }
        for i in (0..n).rev() {
            let mut v = b[i];
            for k in i + 1..n {
                v -= self.lu[i][k] * b[k];
            }
            b[i] = v / self.lu[i][i];
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
struct PSplineBasis {
    values: Vec<Vec<f64>>,
    first: Vec<usize>,
    num_basis: usize,
    gram: Band,
    penalty: Band,
    bandwidth: usize,
}

impl PSplineBasis {
    fn system(&self, lambda: f64) -> Band {
        let mut a = Band::zeros(self.num_basis, self.bandwidth);
        for j in 0..self.num_basis {
            for d in 0..=self.bandwidth {
                if j + d >= self.num_basis {
                    break;
                }
                let g = if d <= self.gram.width {
                    self.gram.a[j][d]
                } else {
                    0.0
                };
                let p = if d <= self.penalty.width {
                    self.penalty.a[j][d]
                } else {
                    0.0
                };
                a.a[j][d] = g + lambda * p;
            }
        }
        a
    }

    /// `B' x` for one spectrum.
    fn rhs(&self, row: &[f64]) -> Vec<f64> {
        let mut out = vec![0.0; self.num_basis];
        for (i, x) in row.iter().enumerate() {
            for (r, v) in self.values[i].iter().enumerate() {
                out[self.first[i] + r] += v * x;
            }
        }
        out
    }

    /// `B c` for one coefficient vector.
    fn evaluate(&self, coefficients: &[f64], out: &mut [f64]) {
        for (i, value) in out.iter_mut().enumerate() {
            *value = self.values[i]
                .iter()
                .enumerate()
                .map(|(r, v)| v * coefficients[self.first[i] + r])
                .sum();
        }
    }

    /// `psplineAt`: smoothed rows and the hat-matrix diagonal at `lambda`
    /// (`None` when the system is not positive definite: ruled out).
    fn smooth_at(&self, lambda: f64, x: &Mat) -> Option<(Mat, Vec<f64>)> {
        let factor = self.system(lambda).cholesky()?;
        let mut z = Mat::zeros(x.rows, x.cols);
        for i in 0..x.rows {
            let mut c = self.rhs(x.row(i));
            factor.cholesky_solve(&mut c);
            self.evaluate(&c, z.row_mut(i));
        }
        let band = factor.selected_inverse();
        let leverage = self
            .values
            .iter()
            .zip(&self.first)
            .map(|(n, &f)| {
                let mut h = 0.0;
                for (r, nr) in n.iter().enumerate() {
                    for (s, ns) in n.iter().enumerate() {
                        let low = f + r.min(s);
                        let offset = r.abs_diff(s);
                        h += nr * ns * band[low][offset];
                    }
                }
                h
            })
            .collect();
        Some((z, leverage))
    }
}

/// `searchSmoothingLambda` with unit weights: the criterion of every row at
/// every grid value (rows x grid), the per-row choice and its smoothed rows.
fn search_lambda(basis: &PSplineBasis, x: &Mat, grid: &[f64], gcv: bool) -> (Mat, Vec<usize>, Mat) {
    let (n, p) = (x.rows, x.cols);
    let m = p as f64;
    let mut criteria = Mat::zeros(n, grid.len());
    let mut best = vec![f64::INFINITY; n];
    let mut chosen = vec![0usize; n];
    let mut out = x.clone();
    for (k, &lambda) in grid.iter().enumerate() {
        let (z, h) = basis
            .smooth_at(lambda, x)
            .unwrap_or_else(|| (x.clone(), vec![1.0; p]));
        let trace: f64 = h.iter().sum();
        let denominator = (1.0 - trace / m) * (1.0 - trace / m);
        let degenerate = h.iter().any(|v| *v >= 1.0 - f64::EPSILON);
        for i in 0..n {
            let (xi, zi) = (x.row(i), z.row(i));
            let mut value = if gcv {
                let ss: f64 = xi.iter().zip(zi).map(|(a, b)| (a - b) * (a - b)).sum();
                if denominator <= f64::EPSILON {
                    f64::INFINITY
                } else {
                    (ss / m) / denominator
                }
            } else if degenerate {
                f64::INFINITY
            } else {
                let ss: f64 = xi
                    .iter()
                    .zip(zi)
                    .zip(&h)
                    .map(|((a, b), hj)| {
                        let r = (a - b) / (1.0 - hj);
                        r * r
                    })
                    .sum();
                (ss / m).sqrt()
            };
            if value.is_nan() {
                value = f64::INFINITY;
            }
            criteria.row_mut(i)[k] = value;
            if value < best[i] {
                best[i] = value;
                chosen[i] = k;
                out.row_mut(i).copy_from_slice(zi);
            }
        }
    }
    (criteria, chosen, out)
}

#[derive(Clone, Debug, PartialEq)]
enum PSplineSolver {
    /// Per-spectrum lambda chosen at transform.
    PerSpectrum,
    Cholesky(Band),
    Lu(DenseLu),
}

// ------------------------------------------------------------------ sinc

fn sinc_kernel(window: usize, order: usize, alpha: f64, use_corrections: bool) -> Result<Vec<f64>> {
    let half = (window - 1) / 2;
    let x: Vec<f64> = (0..window)
        .map(|k| (k as f64 - half as f64) / (half as f64 + 1.0))
        .collect();
    let mut kernel: Vec<f64> = x
        .iter()
        .map(|&xi| {
            let argument = 0.5 * (order as f64 + 4.0) * xi;
            if argument != 0.0 {
                (std::f64::consts::PI * argument).sin() / (std::f64::consts::PI * argument)
            } else {
                1.0
            }
        })
        .collect();
    let e1 = (-alpha).exp();
    let e4 = (-4.0 * alpha).exp();
    let e9 = (-9.0 * alpha).exp();
    let c = solve3(
        [
            [1.0, 2.0 * e4, 1.0],
            [e1, e1 + e9, 1.0],
            [-2.0 * alpha * e1, 2.0 * alpha * (e1 - 3.0 * e9), 0.0],
        ],
        [1.0, 0.0, 0.0],
    );
    let window_values: Vec<f64> = x
        .iter()
        .map(|&xi| {
            c[0] * (-alpha * xi * xi).exp()
                + c[1]
                    * ((-alpha * (xi - 2.0) * (xi - 2.0)).exp()
                        + (-alpha * (xi + 2.0) * (xi + 2.0)).exp())
                + c[2]
        })
        .collect();
    for (k, w) in kernel.iter_mut().zip(&window_values) {
        *k *= w;
    }
    if use_corrections && matches!(order, 6 | 8 | 10) && half >= order / 2 + 2 {
        let table: &[[f64; 3]] = match order {
            6 => &[[0.00172, 0.02437, 1.64375]],
            8 => &[[0.00440, 0.08821, 2.35938], [0.00615, 0.02472, 3.63594]],
            _ => &[[0.00118, 0.04219, 2.74688], [0.00367, 0.12780, 2.77031]],
        };
        let nu = 2.0 - ((order / 2) % 2) as f64;
        for (index, row) in table.iter().enumerate() {
            let kappa = row[0] + row[1] / (row[2] - half as f64).powi(3);
            for ((k, w), xi) in kernel.iter_mut().zip(&window_values).zip(&x) {
                *k +=
                    kappa * w * xi * ((2.0 * index as f64 + nu) * std::f64::consts::PI * xi).sin();
            }
        }
    }
    let symmetric: Vec<f64> = (0..window)
        .map(|k| 0.5 * (kernel[k] + kernel[window - 1 - k]))
        .collect();
    let normalization: f64 = symmetric.iter().sum();
    if !normalization.is_finite() || normalization.abs() < 1e-15 {
        return Err(Error::new(
            "patworks:preprocessing:KernelNormalization",
            "Kernel normalization failed; try different parameters.",
        ));
    }
    Ok(symmetric.iter().map(|k| k / normalization).collect())
}

/// Gaussian elimination with partial pivoting for a 3-by-3 system.
fn solve3(mut a: [[f64; 3]; 3], mut b: [f64; 3]) -> [f64; 3] {
    for k in 0..3 {
        let mut best = k;
        for i in k + 1..3 {
            if a[i][k].abs() > a[best][k].abs() {
                best = i;
            }
        }
        a.swap(k, best);
        b.swap(k, best);
        for i in k + 1..3 {
            let f = a[i][k] / a[k][k];
            for j in k..3 {
                a[i][j] -= f * a[k][j];
            }
            b[i] -= f * b[k];
        }
    }
    let mut x = [0.0; 3];
    for i in (0..3).rev() {
        let mut v = b[i];
        for j in i + 1..3 {
            v -= a[i][j] * x[j];
        }
        x[i] = v / a[i][i];
    }
    x
}

/// `padRows` for one row.
fn pad_row(row: &[f64], width: usize, mode: SincPadding) -> Vec<f64> {
    let p = row.len() as i64;
    let w = width as i64;
    if mode == SincPadding::Interp {
        if p == 1 {
            return vec![row[0]; row.len() + 2 * width];
        }
        let left_slope = row[1] - row[0];
        let right_slope = row[row.len() - 1] - row[row.len() - 2];
        let mut out = Vec::with_capacity(row.len() + 2 * width);
        for k in (1..=width).rev() {
            out.push(row[0] - left_slope * k as f64);
        }
        out.extend_from_slice(row);
        for k in 1..=width {
            out.push(row[row.len() - 1] + right_slope * k as f64);
        }
        return out;
    }
    (-w..p + w)
        .map(|position| match mode {
            SincPadding::Nearest => row[position.clamp(0, p - 1) as usize],
            SincPadding::Constant => {
                if (0..p).contains(&position) {
                    row[position as usize]
                } else {
                    0.0
                }
            }
            SincPadding::Wrap => row[position.rem_euclid(p) as usize],
            _ => {
                if p == 1 {
                    row[0]
                } else {
                    let period = 2 * (p - 1);
                    let folded = position.rem_euclid(period);
                    row[folded.min(period - folded) as usize]
                }
            }
        })
        .collect()
}

// ------------------------------------------------------------------ wavelets

/// `waveletFilter`: the scaling (low-pass) filter of an orthogonal wavelet,
/// PATworks' coefficient table.
pub fn wavelet_filter(name: &str) -> Option<Vec<f64>> {
    let h: &[f64] = match name {
        "haar" | "db1" => &[0.70710678118654757, 0.70710678118654757],
        "db2" | "sym2" => &[
            0.48296291314453416,
            0.83651630373780794,
            0.22414386804201339,
            -0.12940952255126037,
        ],
        "db3" | "sym3" => &[
            0.33267055295008263,
            0.80689150931109255,
            0.45987750211849154,
            -0.13501102001025458,
            -0.085441273882026658,
            0.035226291885709533,
        ],
        "db4" => &[
            0.23037781330889651,
            0.71484657055291567,
            0.63088076792985892,
            -0.027983769416859854,
            -0.18703481171909309,
            0.030841381835560764,
            0.032883011666885197,
            -0.010597401785069032,
        ],
        "sym4" => &[
            0.032223100604051466,
            -0.012603967262031304,
            -0.099219543576633526,
            0.29785779560530606,
            0.8037387518051321,
            0.49761866763277501,
            -0.029635527646002493,
            -0.075765714789502212,
        ],
        "db5" => &[
            0.16010239797419293,
            0.60382926979718965,
            0.72430852843777294,
            0.13842814590132074,
            -0.24229488706638203,
            -0.032244869584638375,
            0.077571493840045719,
            -0.0062414902127982744,
            -0.012580751999081999,
            0.0033357252854737712,
        ],
        "sym5" => &[
            0.019538882735249827,
            -0.021101834024689042,
            -0.17532808990805623,
            0.016602105764510849,
            0.63397896345679206,
            0.72340769040404074,
            0.19939753397685558,
            -0.039134249302313844,
            0.029519490925706261,
            0.027333068344998768,
        ],
        "db6" => &[
            0.11154074335010947,
            0.49462389039845306,
            0.75113390802109536,
            0.31525035170919763,
            -0.22626469396543983,
            -0.12976686756726194,
            0.097501605587323043,
            0.027522865530305727,
            -0.03158203931748603,
            0.00055384220116149613,
            0.0047772575109455108,
            -0.0010773010853084796,
        ],
        "sym6" => &[
            -0.0078007083250323803,
            0.0017677118642540077,
            0.044724901770781388,
            -0.021060292512370848,
            -0.072637522786376585,
            0.33792942172816581,
            0.78764114102865102,
            0.49105594192797375,
            -0.048311742585698057,
            -0.11799011114852002,
            0.0034907120842221626,
            0.015404109327044824,
        ],
        "db7" => &[
            0.077852054085009184,
            0.39653931948191729,
            0.72913209084623509,
            0.46978228740519312,
            -0.14390600392856498,
            -0.22403618499387498,
            0.071309219266830259,
            0.080612609151083078,
            -0.038029936935014413,
            -0.016574541630666881,
            0.01255099855609984,
            0.00042957797292136651,
            -0.0018016407040474908,
            0.00035371379997452024,
        ],
        "sym7" => &[
            0.010268176708464817,
            0.0040102448715223955,
            -0.10780823770328972,
            -0.14004724044293365,
            0.28862963175064787,
            0.7677643170048829,
            0.5361019170905692,
            0.017441255086835708,
            -0.049552834937042829,
            0.067892693501220569,
            0.030515513165877885,
            -0.012636303403240567,
            -0.001047384888679738,
            0.0026818145682601471,
        ],
        "db8" => &[
            0.054415842243104008,
            0.31287159091429995,
            0.67563073629728976,
            0.58535468365420673,
            -0.015829105256349306,
            -0.28401554296154691,
            0.00047248457391328279,
            0.12874742662047847,
            -0.017369301001807547,
            -0.044088253930794755,
            0.013981027917398282,
            0.0087460940474057766,
            -0.0048703529934515741,
            -0.00039174037337694705,
            0.00067544940645056933,
            -0.00011747678412476953,
        ],
        "sym8" => &[
            0.0018899503327676891,
            -0.00030292051472413309,
            -0.014952258337062199,
            0.0038087520138944896,
            0.04913717967373029,
            -0.027219029917103486,
            -0.051945838107881802,
            0.36444189483617895,
            0.777185751699628,
            0.48135965125905339,
            -0.061273359067811076,
            -0.14329423835127267,
            0.0076074873249766086,
            0.031695087811525989,
            -0.00054213233180001072,
            -0.0033824159510050028,
        ],
        _ => return None,
    };
    Some(h.to_vec())
}

fn high_pass(h: &[f64]) -> Vec<f64> {
    let l = h.len();
    (0..l)
        .map(|k| {
            if k % 2 == 0 {
                h[l - 1 - k]
            } else {
                -h[l - 1 - k]
            }
        })
        .collect()
}

/// `waveletDecompose` of one row: the approximation, the details (finest
/// first) and the input length at each level.
pub fn wavelet_decompose(
    row: &[f64],
    h: &[f64],
    levels: usize,
    periodic: bool,
) -> (Vec<f64>, Vec<Vec<f64>>, Vec<usize>) {
    let g = high_pass(h);
    let mut approximation: Vec<f64> = row.to_vec();
    if !periodic {
        approximation.extend(row.iter().rev());
    }
    let mut details = Vec::with_capacity(levels);
    let mut lengths = Vec::with_capacity(levels);
    for _ in 0..levels {
        lengths.push(approximation.len());
        if approximation.len() % 2 == 1 {
            let last = approximation[approximation.len() - 1];
            approximation.push(last);
        }
        let n = approximation.len();
        let half = n / 2;
        let mut a = vec![0.0; half];
        let mut d = vec![0.0; half];
        for k in 0..h.len() {
            for m in 0..half {
                let v = approximation[(2 * m + k) % n];
                a[m] += h[k] * v;
                d[m] += g[k] * v;
            }
        }
        approximation = a;
        details.push(d);
    }
    (approximation, details, lengths)
}

/// `waveletReconstruct` of one row.
pub fn wavelet_reconstruct(
    approximation: &[f64],
    details: &[Vec<f64>],
    lengths: &[usize],
    original: usize,
    h: &[f64],
) -> Vec<f64> {
    let g = high_pass(h);
    let mut x = approximation.to_vec();
    for level in (0..details.len()).rev() {
        let half = x.len();
        let n = 2 * half;
        let mut out = vec![0.0; n];
        for k in 0..h.len() {
            for m in 0..half {
                out[(2 * m + k) % n] += h[k] * x[m] + g[k] * details[level][m];
            }
        }
        out.truncate(lengths[level]);
        x = out;
    }
    x.truncate(original);
    x
}

fn mad_sigma(detail: &[f64]) -> f64 {
    let a: Vec<f64> = detail.iter().map(|v| v.abs()).collect();
    median(&a) / 0.6744897501960817
}

/// `sureThreshold` of one row of unit-noise coefficients.
fn sure_threshold(x: &[f64]) -> f64 {
    let n = x.len();
    let nf = n as f64;
    let mut squares: Vec<f64> = x.iter().map(|v| v * v).collect();
    crate::sort::sort_f64(&mut squares);
    let mut cumulative = 0.0;
    let mut best = 0;
    let mut best_risk = f64::INFINITY;
    for k in 1..=n {
        cumulative += squares[k - 1];
        let risk = (nf - 2.0 * k as f64 + cumulative + (nf - k as f64) * squares[k - 1]) / nf;
        if risk < best_risk || (k == 1 && risk.is_nan()) {
            best_risk = risk;
            best = k - 1;
        }
    }
    let universal = (2.0 * nf.ln()).sqrt();
    let mut t = squares[best].sqrt().min(universal);
    let energy = (x.iter().map(|v| v * v).sum::<f64>() - nf) / nf;
    if energy < nf.log2().powf(1.5) / nf.sqrt() {
        t = universal;
    }
    if !t.is_finite() {
        t = 0.0;
    }
    t
}

// ------------------------------------------------------------------ SVD helpers

/// MATLAB `orth`: an orthonormal basis of the range of the `p x k` matrix
/// given by its columns.
fn orth(columns: &[Vec<f64>], p: usize) -> Vec<Vec<f64>> {
    if columns.is_empty() {
        return Vec::new();
    }
    let a = Mat::from_columns(p, columns);
    let svd = svd_econ(&a);
    let largest = svd.s.first().copied().unwrap_or(0.0);
    let tolerance = p.max(columns.len()) as f64 * eps_of(largest);
    (0..svd.s.len())
        .filter(|&c| svd.s[c] > tolerance)
        .map(|c| svd.u.column(c))
        .collect()
}

/// MATLAB `pinv` of the `p x k` matrix given by its columns, as `k` rows of
/// length `p`.
fn pinv_rows(columns: &[Vec<f64>], p: usize) -> Vec<Vec<f64>> {
    let k = columns.len();
    if k == 0 {
        return Vec::new();
    }
    let a = Mat::from_columns(p, columns);
    let svd = svd_econ(&a);
    let largest = svd.s.first().copied().unwrap_or(0.0);
    let tolerance = p.max(k) as f64 * eps_of(largest);
    let mut out = vec![vec![0.0; p]; k];
    for c in 0..svd.s.len() {
        if svd.s[c] <= tolerance {
            continue;
        }
        let u = svd.u.column(c);
        for (r, row) in out.iter_mut().enumerate() {
            let factor = svd.v.get(r, c) / svd.s[c];
            for (target, ui) in row.iter_mut().zip(&u) {
                *target += factor * ui;
            }
        }
    }
    out
}

// ------------------------------------------------------------------ fitted

#[derive(Clone, Debug, PartialEq)]
struct BandSupport {
    /// The band's axis: [low, interior points, high].
    axis: Vec<f64>,
    /// Columns of the input, in ascending axis order, spanning the band.
    channels: Vec<usize>,
}

#[derive(Clone, Debug, PartialEq)]
enum State {
    Spline {
        indices: Vec<usize>,
    },
    IModPoly {
        design: Vec<Vec<f64>>,
    },
    Snip {
        half_width: usize,
    },
    TopHat {
        half_width: usize,
    },
    Gaussian {
        axis: Vec<f64>,
        /// No axis was used: `axis` is PATworks' 1..p (reported as 0..p-1).
        indexed: bool,
        /// Per output point: first input column and normalised weights.
        rows: Vec<(usize, Vec<f64>)>,
    },
    Lowess {
        axis: Vec<f64>,
        indexed: bool,
        q: usize,
        starts: Vec<usize>,
        tricube: Vec<f64>,
        smoother: Vec<f64>,
    },
    PSpline {
        axis: Vec<f64>,
        indexed: bool,
        basis: PSplineBasis,
        lambda: f64,
        solver: PSplineSolver,
    },
    Sinc {
        kernel: Vec<f64>,
    },
    Wavelet {
        level: usize,
        filter: Vec<f64>,
    },
    Simca {
        coefficients: Vec<f64>,
        half: usize,
    },
    Eisc {
        reference: Vec<f64>,
        /// Columns `[polynomial, -constituents]`.
        fixed: Vec<Vec<f64>>,
        pinv: Vec<Vec<f64>>,
        orth: Vec<Vec<f64>>,
        constituents: Vec<Vec<f64>>,
    },
    Oplec {
        loadings: Vec<Vec<f64>>,
        alpha: Vec<f64>,
        beta: Vec<f64>,
        path_lengths: Vec<f64>,
        /// `Loadings * Alpha`.
        direction: Vec<f64>,
    },
    Bands {
        axis: Vec<f64>,
        supports: Vec<BandSupport>,
    },
    Background(Box<FittedBackground>),
    Beads(Box<FittedBeads>),
    Vsn(Box<FittedVsn>),
}

/// A fitted step.
#[derive(Clone, Debug, PartialEq)]
pub struct FittedSmoother {
    pub step: Smoother,
    pub columns_in: usize,
    /// Warnings raised at fit (PATworks `warning`), with their identifiers.
    pub warnings: Vec<String>,
    state: State,
}

/// Fit a P-spline basis (the shared part of `fitWithContextCore`).
fn pspline_basis(
    coordinates: &[f64],
    num_knots: usize,
    degree: usize,
    order: usize,
) -> Result<PSplineBasis> {
    let p = coordinates.len();
    let segments = (num_knots.min(p)).saturating_sub(1).max(1);
    let lower = coordinates.iter().cloned().fold(f64::INFINITY, f64::min);
    let upper = coordinates
        .iter()
        .cloned()
        .fold(f64::NEG_INFINITY, f64::max);
    let (values, first) = bspline_basis(coordinates, lower, upper, segments, degree);
    let num_basis = segments + degree;
    if order >= num_basis {
        return Err(Error::new(
            "patworks:preprocessing:InvalidPenaltyOrder",
            format!("Order ({order}) must be smaller than the number of B-splines ({num_basis})."),
        ));
    }
    let mut gram = Band::zeros(num_basis, degree);
    for (n, &f) in values.iter().zip(&first) {
        for a in 0..=degree {
            for b in a..=degree {
                gram.a[f + a][b - a] += n[a] * n[b];
            }
        }
    }
    // D'D for the order-th difference: coefficients (-1)^(order - t) C(order, t).
    let mut c = vec![1.0f64];
    for _ in 0..order {
        let mut next = vec![0.0; c.len() + 1];
        for (t, v) in c.iter().enumerate() {
            next[t] -= v;
            next[t + 1] += v;
        }
        c = next;
    }
    let mut penalty = Band::zeros(num_basis, order);
    for k in 0..num_basis - order {
        for a in 0..=order {
            for b in a..=order {
                penalty.a[k + a][b - a] += c[a] * c[b];
            }
        }
    }
    Ok(PSplineBasis {
        values,
        first,
        num_basis,
        gram,
        penalty,
        bandwidth: degree.max(order),
    })
}

impl Smoother {
    /// Fit on the calibration rows `x`, with their responses `y` (EISC
    /// without ConstituentSpectra and OPLEC need them) and the data's axis.
    pub fn fit(
        &self,
        x: &Mat,
        y: Option<&Mat>,
        data_axis: Option<&[f64]>,
    ) -> Result<FittedSmoother> {
        require_finite(x)?;
        let p = x.cols;
        let mut warnings = Vec::new();
        let state = match self {
            Smoother::SplineBaseline { indices } => {
                let indices = indices.clone().unwrap_or_else(|| vec![0, p - 1]);
                if indices.len() < 2
                    || indices.windows(2).any(|w| w[1] <= w[0])
                    || indices[indices.len() - 1] > p - 1
                {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidIndices",
                        "Need at least two increasing anchor indices within the spectrum.",
                    ));
                }
                State::Spline { indices }
            }
            Smoother::IModPolyBaseline { order, .. } => {
                if p <= order + 1 {
                    return Err(Error::new(
                        "patworks:preprocessing:TooFewFeatures",
                        format!(
                            "I-ModPoly of order {order} needs more than {} variables.",
                            order + 1
                        ),
                    ));
                }
                let position = linspace(-1.0, 1.0, p);
                let design = (0..=*order)
                    .map(|k| position.iter().map(|t| t.powi(k as i32)).collect())
                    .collect();
                State::IModPoly { design }
            }
            Smoother::SnipBaseline {
                max_half_width,
                units,
                axis,
                ..
            } => {
                let (points, _, _) =
                    resolve_width(*max_half_width, *units, axis.as_deref(), data_axis, p)?;
                let upper = ((p - 1) / 2).max(1) as f64;
                State::Snip {
                    half_width: points.round().max(1.0).min(upper) as usize,
                }
            }
            Smoother::TopHatBaseline {
                half_width,
                units,
                axis,
                ..
            } => {
                let (points, _, _) =
                    resolve_width(*half_width, *units, axis.as_deref(), data_axis, p)?;
                let w = points.round().max(1.0);
                State::TopHat {
                    half_width: if w > 1e9 { 1_000_000_000 } else { w as usize },
                }
            }
            Smoother::GaussianSmoother {
                sigma,
                truncate,
                units,
                axis,
            } => {
                let (_, coordinates, on_axis) =
                    resolve_width(*sigma, *units, axis.as_deref(), data_axis, p)?;
                require_monotonic(&coordinates)?;
                let reach = truncate * sigma;
                let min_step = coordinates
                    .windows(2)
                    .map(|w| (w[1] - w[0]).abs())
                    .fold(f64::INFINITY, f64::min);
                let half = if p < 2 {
                    0
                } else {
                    let h = (reach / min_step).ceil();
                    if h >= (p - 1) as f64 {
                        p - 1
                    } else {
                        h as usize
                    }
                };
                let rows = (0..p)
                    .map(|i| {
                        let lo = i.saturating_sub(half);
                        let hi = (i + half).min(p - 1);
                        let mut w: Vec<f64> = (lo..=hi)
                            .map(|j| {
                                let d = coordinates[i] - coordinates[j];
                                if d.abs() > reach {
                                    0.0
                                } else {
                                    (-0.5 * (d / sigma) * (d / sigma)).exp()
                                }
                            })
                            .collect();
                        let scale = 1.0 / w.iter().sum::<f64>();
                        for v in &mut w {
                            *v *= scale;
                        }
                        (lo, w)
                    })
                    .collect();
                State::Gaussian {
                    axis: coordinates,
                    indexed: !on_axis,
                    rows,
                }
            }
            Smoother::LowessSmoother {
                span, units, axis, ..
            } => {
                let (_, coordinates, on_axis) =
                    resolve_width(1.0, *units, axis.as_deref(), data_axis, p)?;
                require_monotonic(&coordinates)?;
                let q = ((span * p as f64).round().max(2.0) as usize).min(p);
                let mut starts = vec![0usize; p];
                let mut first = 0usize;
                for (i, start) in starts.iter_mut().enumerate() {
                    while first + q < p
                        && (coordinates[i] - coordinates[first]).abs()
                            > (coordinates[first + q] - coordinates[i]).abs()
                    {
                        first += 1;
                    }
                    *start = first;
                }
                let mut tricube = vec![0.0; p * q];
                for i in 0..p {
                    let distance: Vec<f64> = (0..q)
                        .map(|j| (coordinates[starts[i] + j] - coordinates[i]).abs())
                        .collect();
                    let radius = distance.iter().cloned().fold(0.0f64, f64::max);
                    for j in 0..q {
                        let scaled = if radius == 0.0 {
                            0.0
                        } else {
                            distance[j] / radius
                        };
                        let t = (1.0 - scaled * scaled * scaled).max(0.0);
                        tricube[i * q + j] = t * t * t;
                    }
                }
                let smoother = local_linear(&coordinates, &starts, q, &tricube);
                State::Lowess {
                    axis: coordinates,
                    indexed: !on_axis,
                    q,
                    starts,
                    tricube,
                    smoother,
                }
            }
            Smoother::PSplineSmoother {
                num_knots,
                degree,
                order,
                lambda,
                grid,
                calibration_scope,
                units,
                axis,
            } => {
                let on_axis = position_axis(*units, axis.as_deref(), data_axis, p)?;
                let indexed = on_axis.is_none();
                let coordinates = on_axis.unwrap_or_else(|| (1..=p).map(|j| j as f64).collect());
                let basis = pspline_basis(&coordinates, *num_knots, *degree, *order)?;
                let fitted_lambda = match lambda {
                    SmoothingLambda::Fixed(v) => Some(*v),
                    _ if *calibration_scope => {
                        let (criteria, _, _) =
                            search_lambda(&basis, x, grid, *lambda == SmoothingLambda::Gcv);
                        let totals: Vec<f64> = (0..grid.len())
                            .map(|k| (0..criteria.rows).map(|i| criteria.get(i, k)).sum())
                            .collect();
                        let mut best = 0;
                        for k in 1..totals.len() {
                            if totals[k] < totals[best]
                                || (totals[best].is_nan() && !totals[k].is_nan())
                            {
                                best = k;
                            }
                        }
                        Some(grid[best])
                    }
                    _ => None,
                };
                let (lambda_value, solver) = match fitted_lambda {
                    None => (f64::NAN, PSplineSolver::PerSpectrum),
                    Some(l) => {
                        let system = basis.system(l);
                        match system.cholesky() {
                            Some(factor) => (l, PSplineSolver::Cholesky(factor)),
                            None => (l, PSplineSolver::Lu(DenseLu::new(system.dense()))),
                        }
                    }
                };
                State::PSpline {
                    axis: coordinates,
                    indexed,
                    basis,
                    lambda: lambda_value,
                    solver,
                }
            }
            Smoother::ModifiedSincFilter {
                window,
                n,
                alpha,
                use_corrections,
                ..
            } => State::Sinc {
                kernel: sinc_kernel(*window, *n, *alpha, *use_corrections)?,
            },
            Smoother::WaveletDenoiser { wavelet, level, .. } => {
                if p < 2 {
                    return Err(Error::new(
                        "patworks:preprocessing:TooFewFeatures",
                        "Wavelet denoising needs at least two variables.",
                    ));
                }
                let filter = wavelet_filter(wavelet).expect("validated wavelet");
                let max_level = (p as f64).log2().floor() as usize;
                let fitted = if *level == 0 {
                    ((p as f64 / (filter.len() - 1) as f64)
                        .log2()
                        .floor()
                        .max(1.0)) as usize
                } else if *level > max_level {
                    return Err(Error::new(
                        "patworks:preprocessing:InvalidLevel",
                        format!(
                            "Level must be at most floor(log2(p)) = {max_level} for {p} variables."
                        ),
                    ));
                } else {
                    *level
                };
                State::Wavelet {
                    level: fitted,
                    filter,
                }
            }
            Smoother::SimcaDerivative { window, .. } => {
                let width = window + (window % 2 == 0) as usize;
                if p < width {
                    return Err(Error::new(
                        "patworks:preprocessing:WindowTooWide",
                        "The derivative window exceeds the spectral width.",
                    ));
                }
                let half = (width - 1) / 2;
                let t: Vec<f64> = (0..width).map(|k| k as f64 - half as f64).collect();
                let design = vec![
                    vec![1.0; width],
                    t.clone(),
                    t.iter().map(|v| v * v).collect(),
                ];
                // Row 2 of pinv([1 t t^2]): the minimum-norm h of A' h = e2.
                let coefficients = Qr::new(&design).min_norm_transposed(&[0.0, 1.0, 0.0]);
                State::Simca { coefficients, half }
            }
            Smoother::Eisc {
                order,
                median: use_median,
                reference,
                constituents,
            } => {
                let reference = match reference {
                    Some(r) if r.len() != p => {
                        return Err(Error::new(
                            "patworks:preprocessing:ReferenceSize",
                            "Reference must contain one value per spectral variable.",
                        ))
                    }
                    Some(r) => r.clone(),
                    None if *use_median => (0..p).map(|j| median(&x.column(j))).collect(),
                    None => x.column_means(),
                };
                let position = if p == 1 {
                    vec![0.0]
                } else {
                    linspace(-1.0, 1.0, p)
                };
                let polynomial: Vec<Vec<f64>> = (0..=*order)
                    .map(|k| position.iter().map(|t| t.powi(k as i32)).collect())
                    .collect();
                let constituents: Vec<Vec<f64>> = match constituents {
                    Some(rows) => {
                        if rows[0].len() != p {
                            return Err(Error::new(
                                "patworks:preprocessing:InterferenceSize",
                                "ConstituentSpectra must match the spectral width.",
                            ));
                        }
                        rows.clone()
                    }
                    None => {
                        let y = response(x, y)?;
                        // With one direction beside the polynomial every
                        // corrected spectrum is the reference itself, and the
                        // constituents would be its rounding.
                        if p <= order + 2 {
                            return Err(Error::new(
                                "patworks:preprocessing:SingularSystem",
                                format!(
                                    "EISC with Order {order} needs at least {} variables to find constituent spectra from the responses; there are {p}: its polynomial alone makes every spectrum the reference. Use {}more variables.",
                                    order + 3,
                                    if *order > 0 { "a lower Order or " } else { "" }
                                ),
                            ));
                        }
                        let first = eisc_state(&reference, polynomial.clone(), Vec::new());
                        let (corrected, _) = eisc_correct(&first, *order, x)?;
                        let z_mean = corrected.column_means();
                        // One spectrum per response: pinv(Yc) (Z - mean(Z)).
                        centred_pinv(y)
                            .iter()
                            .map(|inverse| {
                                (0..p)
                                    .map(|j| {
                                        (0..x.rows)
                                            .map(|i| inverse[i] * (corrected.get(i, j) - z_mean[j]))
                                            .sum()
                                    })
                                    .collect()
                            })
                            .collect()
                    }
                };
                eisc_state(&reference, polynomial, constituents)
            }
            Smoother::Oplec { num_components } => {
                let y = one_response(response(x, y)?, self.name())?;
                let j = *num_components;
                if j >= x.rows.min(p) {
                    return Err(Error::new(
                        "patworks:preprocessing:TooManyComponents",
                        format!(
                            "NumComponents must be smaller than the number of samples and variables ({}).",
                            x.rows.min(p)
                        ),
                    ));
                }
                // The leading right singular vectors of the (uncentred) rows,
                // by PCA's routes (leading triplets when they are accurate).
                let svd = crate::pca::decompose(x, j, crate::pca::Route::Auto);
                let loadings: Vec<Vec<f64>> = (0..j).map(|c| svd.v.column(c)).collect();
                let scores: Vec<Vec<f64>> = loadings
                    .iter()
                    .map(|v| {
                        (0..x.rows)
                            .map(|i| crate::matrix::dot(x.row(i), v))
                            .collect()
                    })
                    .collect();
                let mut columns = scores.clone();
                for t in &scores {
                    columns.push(t.iter().zip(y).map(|(a, b)| -b * a).collect());
                }
                let (_, _, right, _) = jacobi(columns, x.rows);
                let solution = &right[right.len() - 1];
                let beta = solution[..j].to_vec();
                let alpha = solution[j..].to_vec();
                let factors: Vec<f64> = (0..x.rows)
                    .map(|i| scores.iter().zip(&alpha).map(|(t, a)| t[i] * a).sum())
                    .collect();
                let scale = factors.iter().sum::<f64>() / x.rows as f64;
                if !(scale.abs() > 0.0) {
                    return Err(Error::new(
                        "patworks:preprocessing:SingularSystem",
                        "The path-length factors could not be estimated; check NumComponents and the responses.",
                    ));
                }
                let alpha: Vec<f64> = alpha.iter().map(|a| a / scale).collect();
                let beta: Vec<f64> = beta.iter().map(|b| b / scale).collect();
                let path_lengths: Vec<f64> = factors.iter().map(|f| f / scale).collect();
                let bad = path_lengths.iter().filter(|b| **b <= 0.0).count();
                if bad > 0 {
                    warnings.push(format!(
                        "{bad} calibration spectra have a non-positive path-length factor. (patworks:preprocessing:NonPositivePathLength)"
                    ));
                }
                let direction = (0..p)
                    .map(|r| loadings.iter().zip(&alpha).map(|(v, a)| v[r] * a).sum())
                    .collect();
                State::Oplec {
                    loadings,
                    alpha,
                    beta,
                    path_lengths,
                    direction,
                }
            }
            Smoother::SpectralBandFeatures { bands, names, .. } => {
                let axis = match data_axis {
                    Some(a) if a.len() == p && a.iter().all(|v| v.is_finite()) => a.to_vec(),
                    _ => {
                        return Err(Error::new(
                            "patworks:data:SpectralAxis",
                            "Supply a strictly monotone physical XAxis and its XAxisUnits.",
                        ))
                    }
                };
                if p < 2 || require_monotonic(&axis).is_err() {
                    return Err(Error::new(
                        "patworks:data:SpectralAxis",
                        "Supply a strictly monotone physical XAxis and its XAxisUnits.",
                    ));
                }
                let order: Vec<usize> = if axis[1] > axis[0] {
                    (0..p).collect()
                } else {
                    (0..p).rev().collect()
                };
                let sorted: Vec<f64> = order.iter().map(|&j| axis[j]).collect();
                let mut supports = Vec::with_capacity(bands.len());
                for (band, name) in bands.iter().zip(names) {
                    let (lo, hi) = (band[0], band[1]);
                    let interior: Vec<f64> = sorted
                        .iter()
                        .cloned()
                        .filter(|v| *v > lo && *v < hi)
                        .collect();
                    if lo < sorted[0] || hi > sorted[p - 1] || interior.is_empty() {
                        return Err(Error::new(
                            "patworks:preprocessing:BandSupport",
                            format!(
                                "Band \"{name}\" needs both endpoints in range and at least one measured interior channel."
                            ),
                        ));
                    }
                    let first = (0..p)
                        .rev()
                        .find(|&k| sorted[k] <= lo)
                        .expect("lo in range");
                    let last = (0..p).find(|&k| sorted[k] >= hi).expect("hi in range");
                    let mut band_axis = vec![lo];
                    band_axis.extend(interior);
                    band_axis.push(hi);
                    supports.push(BandSupport {
                        axis: band_axis,
                        channels: (first..=last).map(|k| order[k]).collect(),
                    });
                }
                State::Bands { axis, supports }
            }
            Smoother::BackgroundFit(f) => {
                let (fitted, doubts) = f.fit(p, data_axis)?;
                warnings = doubts;
                State::Background(Box::new(fitted))
            }
            Smoother::Beads(f) => {
                let heights: Vec<f64> = (0..x.rows)
                    .map(|i| x.row(i).iter().fold(0.0f64, |m, v| m.max(v.abs())))
                    .collect();
                warnings.extend(f.weigh(median(&heights)));
                State::Beads(Box::new(f.fit(p)?))
            }
            Smoother::Vsn(f) => State::Vsn(Box::new(f.fit(x)?)),
        };
        Ok(FittedSmoother {
            step: self.clone(),
            columns_in: p,
            warnings,
            state,
        })
    }
}

/// `pinv` of the centred responses, one row per response.
fn centred_pinv(y: &Mat) -> Vec<Vec<f64>> {
    let n = y.rows;
    let mut columns: Vec<Vec<f64>> = (0..y.cols)
        .map(|k| {
            let column = y.column(k);
            let mean = column.iter().sum::<f64>() / n as f64;
            column.iter().map(|v| v - mean).collect()
        })
        .collect();
    if columns.len() > 1 {
        return pinv_rows(&columns, n);
    }
    let yc = columns.remove(0);
    let norm2: f64 = yc.iter().map(|v| v * v).sum();
    let tolerance = n as f64 * eps_of(norm2.sqrt());
    vec![if norm2.sqrt() > tolerance {
        yc.iter().map(|v| v / norm2).collect()
    } else {
        vec![0.0; n]
    }]
}

fn eisc_state(reference: &[f64], polynomial: Vec<Vec<f64>>, constituents: Vec<Vec<f64>>) -> State {
    let p = reference.len();
    let mut fixed = polynomial;
    for k in &constituents {
        fixed.push(k.iter().map(|v| -v).collect());
    }
    State::Eisc {
        reference: reference.to_vec(),
        pinv: pinv_rows(&fixed, p),
        orth: orth(&fixed, p),
        fixed,
        constituents,
    }
}

/// EISC's `correct`: corrected rows and, per row, b and the coefficients of
/// the fixed terms.
fn eisc_correct(state: &State, order: usize, x: &Mat) -> Result<(Mat, Vec<(f64, Vec<f64>)>)> {
    let State::Eisc {
        reference,
        fixed,
        pinv,
        orth,
        ..
    } = state
    else {
        unreachable!("EISC state")
    };
    let p = reference.len();
    let project = |v: &[f64]| -> Vec<f64> {
        let mut out = v.to_vec();
        for q in orth {
            let c = crate::matrix::dot(q, v);
            for (o, qi) in out.iter_mut().zip(q) {
                *o -= c * qi;
            }
        }
        out
    };
    // PATworks compares what is left of a spectrum with the largest such rest
    // alone, and that may be rounding too: where the terms span every channel,
    // or for a flat spectrum by itself.
    if orth.len() >= p {
        return Err(Error::new(
            "patworks:preprocessing:SingularSystem",
            format!(
                "The polynomial and constituent terms span all {p} variables, so nothing is left of a spectrum to correct it by: use a lower Order, fewer constituents or responses, or more variables."
            ),
        ));
    }
    let m_residual = project(reference);
    let residuals: Vec<Vec<f64>> = (0..x.rows).map(|i| project(x.row(i))).collect();
    let energy: Vec<f64> = residuals.iter().map(|r| crate::matrix::dot(r, r)).collect();
    let largest = energy.iter().cloned().fold(0.0f64, f64::max);
    let rounding = (p as f64 * f64::EPSILON).powi(2);
    if let Some(i) = energy.iter().enumerate().position(|(i, e)| {
        *e <= eps_of(largest) * p as f64
            || *e <= rounding * crate::matrix::dot(x.row(i), x.row(i))
    }) {
        return Err(Error::new(
            "patworks:preprocessing:SingularSystem",
            format!(
                "A spectrum lies in the span of the polynomial and constituent terms: row {i} (0-based)."
            ),
        )
        .at_row(i));
    }
    let n_poly = order + 1;
    let mut z = Mat::zeros(x.rows, p);
    let mut parameters = Vec::with_capacity(x.rows);
    for i in 0..x.rows {
        let b = crate::matrix::dot(&m_residual, &residuals[i]) / energy[i];
        let row = x.row(i);
        let target: Vec<f64> = reference.iter().zip(row).map(|(m, v)| m - v * b).collect();
        let coefficients: Vec<f64> = pinv
            .iter()
            .map(|r| crate::matrix::dot(r, &target))
            .collect();
        let out = z.row_mut(i);
        for j in 0..p {
            let mut value = row[j] * b;
            for (t, c) in coefficients.iter().take(n_poly).enumerate() {
                value += fixed[t][j] * c;
            }
            out[j] = value;
        }
        parameters.push((b, coefficients));
    }
    Ok((z, parameters))
}

thread_local! {
    static ROWS_SMOOTHED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// How many spectra have gone through a step of this module so far (in this
/// thread): what the checks count to see that a leading step is applied once
/// per validation, not once per fold.
pub fn rows_smoothed() -> usize {
    ROWS_SMOOTHED.get()
}

impl FittedSmoother {
    fn check(&self, x: &Mat) -> Result<()> {
        require_finite(x)?;
        if x.cols != self.columns_in {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.columns_in, x.cols
                ),
            ));
        }
        Ok(())
    }

    /// The input columns that reach the output, in order (SIMCADerivative
    /// with "crop" drops its ends); `None` for SpectralBandFeatures, whose
    /// outputs are band measures.
    pub fn kept(&self) -> Option<Vec<usize>> {
        match (&self.step, &self.state) {
            (Smoother::SimcaDerivative { crop: true, .. }, State::Simca { half, .. }) => {
                Some((*half..self.columns_in - half).collect())
            }
            (_, State::Bands { .. }) => None,
            _ => Some((0..self.columns_in).collect()),
        }
    }

    /// SpectralBandFeatures' `OutputNames` (`BAND_measure`, band after band);
    /// empty for the other steps.
    pub fn feature_names(&self) -> Vec<String> {
        match &self.step {
            Smoother::SpectralBandFeatures {
                names, measures, ..
            } => names
                .iter()
                .flat_map(|n| measures.iter().map(move |m| format!("{n}_{}", m.name())))
                .collect(),
            _ => Vec::new(),
        }
    }

    /// Number of output columns.
    pub fn output_columns(&self) -> usize {
        match (&self.step, &self.state) {
            (
                Smoother::SpectralBandFeatures {
                    bands, measures, ..
                },
                _,
            ) => bands.len() * measures.len(),
            _ => self.kept().map_or(0, |k| k.len()),
        }
    }

    /// Apply to rows of the calibration width.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        self.transform_with_warnings(x).map(|(z, _)| z)
    }

    /// [`FittedSmoother::transform`] with the warnings PATworks raises
    /// (OPLEC's non-positive path lengths).
    pub fn transform_with_warnings(&self, x: &Mat) -> Result<(Mat, Vec<String>)> {
        self.check(x)?;
        ROWS_SMOOTHED.set(ROWS_SMOOTHED.get().wrapping_add(x.rows));
        let mut warnings = Vec::new();
        let (n, p) = (x.rows, x.cols);
        let z = match &self.state {
            State::Spline { indices } => {
                let xs: Vec<f64> = indices.iter().map(|&i| i as f64).collect();
                let all: Vec<f64> = (0..p).map(|j| j as f64).collect();
                let mut z = x.clone();
                let mut baseline = vec![0.0; p];
                for i in 0..n {
                    let row = x.row(i);
                    let ys: Vec<f64> = indices.iter().map(|&k| row[k]).collect();
                    spline_eval(&xs, &ys, &all, &mut baseline);
                    let out = z.row_mut(i);
                    for (v, b) in out.iter_mut().zip(&baseline) {
                        *v -= b;
                    }
                    // The spline passes through its anchors: exactly 0 there,
                    // or a later scaler makes a predictor of the rounding.
                    indices.iter().for_each(|&k| out[k] = 0.0);
                }
                z
            }
            State::Wavelet { .. } => self.wavelet_rows(x).0,
            State::Sinc { kernel } => {
                let Smoother::ModifiedSincFilter {
                    padding,
                    across_samples,
                    window,
                    ..
                } = &self.step
                else {
                    unreachable!()
                };
                let half = (window - 1) / 2;
                let smooth = |rows: &Mat| -> Mat {
                    let mut out = Mat::zeros(rows.rows, rows.cols);
                    for i in 0..rows.rows {
                        let padded = pad_row(rows.row(i), half, *padding);
                        let target = out.row_mut(i);
                        for (j, t) in target.iter_mut().enumerate() {
                            *t = kernel
                                .iter()
                                .enumerate()
                                .map(|(k, c)| c * padded[j + k])
                                .sum();
                        }
                    }
                    out
                };
                if *across_samples {
                    transpose(&smooth(&transpose(x)))
                } else {
                    smooth(x)
                }
            }
            State::Simca { coefficients, half } => {
                let crop = matches!(self.step, Smoother::SimcaDerivative { crop: true, .. });
                let width = coefficients.len();
                let valid = p - width + 1;
                let mut z = if crop {
                    Mat::zeros(n, valid)
                } else {
                    Mat::new(n, p, vec![f64::NAN; n * p])?
                };
                let offset = if crop { 0 } else { *half };
                for i in 0..n {
                    let row = x.row(i);
                    let out = z.row_mut(i);
                    if crate::snv::constant_to_rounding(row) {
                        // The derivative of a constant is 0, not rounding.
                        out[offset..offset + valid].fill(0.0);
                        continue;
                    }
                    for j in 0..valid {
                        out[offset + j] = coefficients
                            .iter()
                            .enumerate()
                            .map(|(k, c)| row[j + k] * c)
                            .sum();
                    }
                }
                z
            }
            State::Eisc { .. } => {
                let Smoother::Eisc { order, .. } = &self.step else {
                    unreachable!()
                };
                eisc_correct(&self.state, *order, x)?.0
            }
            State::Oplec { direction, .. } => {
                let mut z = x.clone();
                let mut bad = 0;
                for i in 0..n {
                    let mut factor = crate::matrix::dot(x.row(i), direction);
                    if !(factor > 0.0) {
                        bad += 1;
                        factor = f64::NAN;
                    }
                    for v in z.row_mut(i) {
                        *v /= factor;
                    }
                }
                if bad > 0 {
                    warnings.push(format!(
                        "{bad} spectra have a non-positive path-length factor; they are returned as NaN. (patworks:preprocessing:NonPositivePathLength)"
                    ));
                }
                z
            }
            State::Bands { .. } => self.band_rows(x, true)?.0,
            State::PSpline { basis, solver, .. } => match solver {
                PSplineSolver::PerSpectrum => {
                    let Smoother::PSplineSmoother { lambda, grid, .. } = &self.step else {
                        unreachable!()
                    };
                    search_lambda(basis, x, grid, *lambda == SmoothingLambda::Gcv).2
                }
                PSplineSolver::Cholesky(factor) => {
                    let mut z = Mat::zeros(n, p);
                    for i in 0..n {
                        let mut c = basis.rhs(x.row(i));
                        factor.cholesky_solve(&mut c);
                        basis.evaluate(&c, z.row_mut(i));
                    }
                    z
                }
                PSplineSolver::Lu(lu) => {
                    let mut z = Mat::zeros(n, p);
                    for i in 0..n {
                        let mut c = basis.rhs(x.row(i));
                        lu.solve(&mut c);
                        basis.evaluate(&c, z.row_mut(i));
                    }
                    z
                }
            },
            State::Gaussian { rows, .. } => {
                let mut z = Mat::zeros(n, p);
                for i in 0..n {
                    let row = x.row(i);
                    let out = z.row_mut(i);
                    for (j, (lo, w)) in rows.iter().enumerate() {
                        out[j] = w.iter().zip(&row[*lo..]).map(|(a, b)| a * b).sum();
                    }
                }
                z
            }
            State::Lowess { .. } => self.lowess_rows(x),
            State::Background(f) => {
                let mut z = Mat::zeros(n, p);
                let mut open = Vec::new();
                for i in 0..n {
                    let split = f.split(x.row(i)).map_err(|e| about_row(e, i))?;
                    if !split.settled {
                        open.push(i);
                    }
                    z.row_mut(i).copy_from_slice(&split.corrected);
                }
                if let (Some(first), Smoother::BackgroundFit(o)) = (open.first(), &self.step) {
                    warnings.push(format!(
                        "BackgroundFit stopped at maxIterations ({}) with weights that still changed, in {} of {n} spectra; the first is row {first} (0-based).",
                        o.max_iterations,
                        open.len()
                    ));
                }
                z
            }
            State::Beads(f) => {
                let denoised = matches!(&self.step, Smoother::Beads(o) if o.denoised);
                let mut z = Mat::zeros(n, p);
                let mut worst = 0.0f64;
                let mut doubtful = Vec::new();
                for i in 0..n {
                    let split = f.split(x.row(i)).map_err(|e| about_row(e, i))?;
                    if let Some(off) = split.error.filter(|off| *off > DOUBTFUL) {
                        doubtful.push(i);
                        worst = worst.max(off);
                    }
                    let row = z.row_mut(i);
                    if denoised {
                        row.copy_from_slice(&split.signal);
                    } else {
                        for ((z, x), b) in row.iter_mut().zip(x.row(i)).zip(&split.baseline) {
                            *z = x - b;
                        }
                    }
                }
                if let Some(first) = doubtful.first() {
                    warnings.push(format!(
                        "The original solver of BEADS is off by about {worst:.0e} of the highest value in the last round, in {} of {n} spectra, and the rounds before it can add several times that; the first is row {first} (0-based). Use solver: \"pcg\".",
                        doubtful.len()
                    ));
                }
                z
            }
            State::Vsn(f) => {
                let mut c = f.apply(x);
                for i in (0..n).filter(|i| c.flat[*i]) {
                    if !matches!(&self.step, Smoother::Vsn(o) if o.zero) {
                        return Err(Error::new(
                            "patworks:preprocessing:VSNZeroScale",
                            format!("VSN: no spread is left on the weighted variables of row {i} (0-based) beside its baseline. Set ZeroScale to \"zero\" to return zeros for such spectra."),
                        )
                        .at_row(i));
                    }
                    c.y.row_mut(i).fill(0.0);
                }
                c.y
            }
            _ => {
                let baseline = self.baselines(x)?;
                let mut z = x.clone();
                for (v, b) in z.data.iter_mut().zip(&baseline.data) {
                    *v -= b;
                }
                z
            }
        };
        Ok((z, warnings))
    }

    /// The baselines a baseline step subtracts (`decompose`), for
    /// SplineBaseline, IModPolyBaseline, SNIPBaseline and TopHatBaseline.
    pub fn baselines(&self, x: &Mat) -> Result<Mat> {
        self.check(x)?;
        let (n, p) = (x.rows, x.cols);
        Ok(match &self.state {
            State::Spline { .. } => {
                let z = self.transform(x)?;
                let mut b = x.clone();
                for (v, c) in b.data.iter_mut().zip(&z.data) {
                    *v -= c;
                }
                b
            }
            State::IModPoly { design } => {
                let Smoother::IModPolyBaseline {
                    tolerance,
                    max_iterations,
                    ..
                } = &self.step
                else {
                    unreachable!()
                };
                let mut b = Mat::zeros(n, p);
                for i in 0..n {
                    let baseline = imodpoly(x.row(i), design, *tolerance, *max_iterations);
                    b.row_mut(i).copy_from_slice(&baseline);
                }
                b
            }
            State::Snip { half_width } => {
                let Smoother::SnipBaseline {
                    decreasing, lls, ..
                } = &self.step
                else {
                    unreachable!()
                };
                if *lls && x.data.iter().any(|v| *v < -1.0) {
                    return Err(Error::new(
                        "patworks:preprocessing:LLSDomain",
                        "Transform=\"lls\" needs every value to be at least -1.",
                    ));
                }
                let widths: Vec<usize> = if *decreasing {
                    (1..=*half_width).rev().collect()
                } else {
                    (1..=*half_width).collect()
                };
                let mut b = Mat::zeros(n, p);
                for i in 0..n {
                    let row = x.row(i);
                    let mut v: Vec<f64> = if *lls {
                        row.iter()
                            .map(|x| (((x + 1.0).sqrt() + 1.0).ln() + 1.0).ln())
                            .collect()
                    } else {
                        row.to_vec()
                    };
                    let start = lls.then(|| v.clone());
                    for &k in &widths {
                        if 2 * k >= p {
                            continue;
                        }
                        let old = v.clone();
                        for j in k..p - k {
                            v[j] = old[j].min((old[j - k] + old[j + k]) / 2.0);
                        }
                    }
                    if let Some(start) = &start {
                        for ((value, original), s) in v.iter_mut().zip(row).zip(start) {
                            // A value that was never clipped (always the two
                            // ends) is its own baseline: the way there and
                            // back would leave rounding.
                            *value = if value == s {
                                *original
                            } else {
                                let e = ((*value).exp() - 1.0).exp() - 1.0;
                                (e * e - 1.0).min(*original)
                            };
                        }
                    }
                    b.row_mut(i).copy_from_slice(&v);
                }
                b
            }
            State::TopHat { half_width } => {
                let Smoother::TopHatBaseline { smooth, .. } = &self.step else {
                    unreachable!()
                };
                let w = *half_width;
                let mut b = Mat::zeros(n, p);
                let mut eroded = vec![0.0; p];
                let mut opened = vec![0.0; p];
                for i in 0..n {
                    moving_extreme(x.row(i), w, &mut eroded, false);
                    moving_extreme(&eroded, w, &mut opened, true);
                    if *smooth {
                        moving_mean(&opened, w, b.row_mut(i));
                    } else {
                        b.row_mut(i).copy_from_slice(&opened);
                    }
                }
                b
            }
            _ => {
                return Err(Error::new(
                    INVALID_OPTION,
                    format!("{} is not a baseline step.", self.step.name()),
                ))
            }
        })
    }

    fn lowess_rows(&self, x: &Mat) -> Mat {
        let State::Lowess {
            axis,
            q,
            starts,
            tricube,
            smoother,
            ..
        } = &self.state
        else {
            unreachable!()
        };
        let Smoother::LowessSmoother {
            robust_iterations, ..
        } = &self.step
        else {
            unreachable!()
        };
        let (n, p, q) = (x.rows, x.cols, *q);
        let mut z = Mat::zeros(n, p);
        for i in 0..n {
            let spectrum = x.row(i);
            let apply = |coefficients: &[f64], j: usize| -> f64 {
                coefficients[j * q..(j + 1) * q]
                    .iter()
                    .zip(&spectrum[starts[j]..starts[j] + q])
                    .map(|(a, b)| a * b)
                    .sum()
            };
            let mut fitted: Vec<f64> = (0..p).map(|j| apply(smoother, j)).collect();
            for _ in 0..*robust_iterations {
                let residual: Vec<f64> = spectrum.iter().zip(&fitted).map(|(a, b)| a - b).collect();
                let absolute: Vec<f64> = residual.iter().map(|r| r.abs()).collect();
                let scale = 6.0 * median(&absolute);
                if scale == 0.0 {
                    break;
                }
                let robustness: Vec<f64> = residual
                    .iter()
                    .map(|r| {
                        let t = (1.0 - (r / scale) * (r / scale)).max(0.0);
                        t * t
                    })
                    .collect();
                let mut weights = vec![0.0; p * q];
                for j in 0..p {
                    for k in 0..q {
                        weights[j * q + k] = tricube[j * q + k] * robustness[starts[j] + k];
                    }
                }
                let coefficients = local_linear(axis, starts, q, &weights);
                let updated: Vec<f64> = (0..p)
                    .map(|j| {
                        let dead = weights[j * q..(j + 1) * q].iter().sum::<f64>() == 0.0;
                        if dead {
                            fitted[j]
                        } else {
                            apply(&coefficients, j)
                        }
                    })
                    .collect();
                fitted = updated;
            }
            z.row_mut(i).copy_from_slice(&fitted);
        }
        z
    }

    /// WaveletDenoiser's rows with the finest-level noise estimate (per row)
    /// and the thresholds (rows x levels), as `denoise`.
    fn wavelet_rows(&self, x: &Mat) -> (Mat, Vec<f64>, Mat) {
        let State::Wavelet { level, filter } = &self.state else {
            unreachable!()
        };
        let Smoother::WaveletDenoiser {
            visu,
            hard,
            periodic,
            level_noise,
            ..
        } = &self.step
        else {
            unreachable!()
        };
        let (n, p) = (x.rows, x.cols);
        let mut z = Mat::zeros(n, p);
        let mut sigmas = vec![0.0; n];
        let mut thresholds = Mat::zeros(n, *level);
        for i in 0..n {
            let (approximation, mut details, lengths) =
                wavelet_decompose(x.row(i), filter, *level, *periodic);
            let finest = mad_sigma(&details[0]);
            sigmas[i] = finest;
            for (l, detail) in details.iter_mut().enumerate() {
                let sigma = if *level_noise {
                    mad_sigma(detail)
                } else {
                    finest
                };
                let t = if *visu {
                    sigma * (2.0 * (p as f64).ln()).sqrt()
                } else if sigma == 0.0 {
                    0.0
                } else {
                    let scaled: Vec<f64> = detail.iter().map(|d| d / sigma).collect();
                    sigma * sure_threshold(&scaled)
                };
                thresholds.row_mut(i)[l] = t;
                for d in detail.iter_mut() {
                    if *hard {
                        if d.abs() <= t {
                            *d = 0.0;
                        }
                    } else {
                        let shrunk = (d.abs() - t).max(0.0);
                        *d = if *d > 0.0 {
                            shrunk
                        } else if *d < 0.0 {
                            -shrunk
                        } else {
                            0.0
                        };
                    }
                }
            }
            let row = wavelet_reconstruct(&approximation, &details, &lengths, p, filter);
            z.row_mut(i).copy_from_slice(&row);
        }
        (z, sigmas, thresholds)
    }

    /// SpectralBandFeatures' `extractBands`: the features, and per row and
    /// band whether the peak is defined and at a band limit. `strict`
    /// refuses an undefined peak position (`BandPeak`).
    fn band_rows(&self, x: &Mat, strict: bool) -> Result<(Mat, Vec<Vec<bool>>, Vec<Vec<bool>>)> {
        let State::Bands { axis, supports } = &self.state else {
            unreachable!()
        };
        let Smoother::SpectralBandFeatures {
            names,
            measures,
            baseline_correction,
            ..
        } = &self.step
        else {
            unreachable!()
        };
        let n = x.rows;
        let k = measures.len();
        let mut out = Mat::zeros(n, supports.len() * k);
        let mut defined = vec![vec![false; supports.len()]; n];
        let mut at_edge = vec![vec![false; supports.len()]; n];
        for (b, support) in supports.iter().enumerate() {
            let band_axis = &support.axis;
            let m = band_axis.len();
            let channel_axis: Vec<f64> = support.channels.iter().map(|&c| axis[c]).collect();
            for i in 0..n {
                let row = x.row(i);
                let ys: Vec<f64> = support.channels.iter().map(|&c| row[c]).collect();
                let mut values: Vec<f64> = band_axis
                    .iter()
                    .map(|&t| interp_linear(&channel_axis, &ys, t))
                    .collect();
                let largest = values.iter().fold(0.0f64, |a, v| a.max(v.abs()));
                let tolerance = 8.0 * eps_of(largest);
                if *baseline_correction {
                    let (v0, v1) = (values[0], values[m - 1]);
                    let (a0, a1) = (band_axis[0], band_axis[m - 1]);
                    for (v, t) in values.iter_mut().zip(band_axis) {
                        let fraction = (t - a0) / (a1 - a0);
                        *v = *v - v0 - (v1 - v0) * fraction;
                    }
                    values[0] = 0.0;
                    values[m - 1] = 0.0;
                }
                let height = values.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
                let maxima: Vec<bool> = values.iter().map(|v| height - v <= tolerance).collect();
                let first = maxima.iter().position(|v| *v).unwrap_or(0);
                let last = maxima.iter().rposition(|v| *v).unwrap_or(0);
                let count = maxima.iter().filter(|v| **v).count();
                let ok = count == last - first + 1 && count < m;
                let position = if ok {
                    (band_axis[first] + band_axis[last]) / 2.0
                } else {
                    f64::NAN
                };
                defined[i][b] = ok;
                at_edge[i][b] = ok && (first == 0 || last == m - 1);
                let target = &mut out.row_mut(i)[b * k..(b + 1) * k];
                for (slot, measure) in target.iter_mut().zip(measures) {
                    *slot = match measure {
                        Measure::Area => (0..m - 1)
                            .map(|j| {
                                (band_axis[j + 1] - band_axis[j]) * (values[j] + values[j + 1])
                                    / 2.0
                            })
                            .sum(),
                        Measure::Height => height,
                        Measure::Position => {
                            if strict && !ok {
                                return Err(Error::new(
                                    "patworks:preprocessing:BandPeak",
                                    format!(
                                        "Row {i} (0-based), band \"{}\" has no unique peak. Inspect with extract.",
                                        names[b]
                                    ),
                                ));
                            }
                            position
                        }
                    };
                }
            }
        }
        Ok((out, defined, at_edge))
    }

    /// What the step learned, as JSON (PATworks' property names; indices
    /// 0-based).
    pub fn properties(&self) -> Value {
        let n = Value::Number;
        let list = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        let ints = |v: &[usize]| Value::Array(v.iter().map(|x| Value::Number(*x as f64)).collect());
        let matrix = |rows: &[Vec<f64>]| Value::Array(rows.iter().map(|r| list(r)).collect());
        let mut m: Vec<(&str, Value)> = vec![
            ("step", Value::String(self.step.name().to_string())),
            ("NumFeaturesIn", n(self.columns_in as f64)),
            ("NumFeaturesOut", n(self.output_columns() as f64)),
        ];
        match &self.state {
            State::Spline { indices } => m.push(("Indices", ints(indices))),
            State::IModPoly { .. } => {}
            State::Snip { half_width } | State::TopHat { half_width } => {
                m.push(("FittedHalfWidth", n(*half_width as f64)))
            }
            State::Gaussian { axis, indexed, .. } => {
                m.push(("FittedAxis", fitted_axis(axis, *indexed)))
            }
            State::Lowess {
                axis, indexed, q, ..
            } => {
                m.push(("FittedAxis", fitted_axis(axis, *indexed)));
                m.push(("NumNeighbors", n(*q as f64)));
            }
            State::PSpline {
                axis,
                indexed,
                basis,
                lambda,
                ..
            } => {
                m.push(("FittedAxis", fitted_axis(axis, *indexed)));
                m.push(("NumBasis", n(basis.num_basis as f64)));
                m.push(("FittedLambda", n(*lambda)));
            }
            State::Sinc { kernel } => m.push(("Kernel", list(kernel))),
            State::Wavelet { level, filter } => {
                m.push(("FittedLevel", n(*level as f64)));
                m.push(("Filter", list(filter)));
            }
            State::Simca { coefficients, .. } => {
                m.push(("ActualWindow", n(coefficients.len() as f64)));
                m.push(("FilterCoefficients", list(coefficients)));
                m.push(("OutputIndices", ints(&self.kept().unwrap_or_default())));
            }
            State::Eisc {
                reference,
                constituents,
                ..
            } => {
                m.push(("ReferenceSpectrum", list(reference)));
                // p-by-r in PATworks: here one row per constituent.
                m.push(("FittedConstituents", matrix(constituents)));
            }
            State::Oplec {
                loadings,
                alpha,
                beta,
                path_lengths,
                ..
            } => {
                m.push(("Loadings", matrix(loadings)));
                m.push(("Alpha", list(alpha)));
                m.push(("Beta", list(beta)));
                m.push(("PathLengths", list(path_lengths)));
            }
            State::Bands { axis, supports } => {
                let out_names = self
                    .feature_names()
                    .into_iter()
                    .map(Value::String)
                    .collect();
                m.push(("OutputNames", Value::Array(out_names)));
                m.push(("InputAxis", list(axis)));
                m.push((
                    "BandAxes",
                    Value::Array(supports.iter().map(|s| list(&s.axis)).collect()),
                ));
            }
            State::Background(_) => {
                if let Smoother::BackgroundFit(f) = &self.step {
                    m.push(("BackgroundSpectra", matrix(&f.background)));
                }
            }
            State::Beads(f) => m.push(("FittedPadding", Value::Number(f.padding as f64))),
            State::Vsn(f) => m.extend([
                ("Weights", list(&f.weights)),
                ("InlierProbability", list(&f.probability)),
                ("NumParametersFitted", n(f.order as f64)),
                ("ToleranceFitted", n(f.tolerance)),
                (
                    "PairIndices",
                    Value::Array(f.pairs.iter().map(|q| ints(q)).collect()),
                ),
                ("NumIterationsFitted", n(f.iterations as f64)),
                ("ValidCouples", n(f.valid_couples as f64)),
                ("ValidTrials", n(f.valid_trials as f64)),
                (
                    "Candidates",
                    Value::Array(
                        f.candidates
                            .iter()
                            .map(|c| {
                                Value::Object(vec![
                                    ("NumParameters".into(), n(c.order as f64)),
                                    ("Tolerance".into(), n(c.tolerance)),
                                    ("Score".into(), c.score.map_or(Value::Null, n)),
                                    ("ValidCouples".into(), n(c.couples as f64)),
                                ])
                            })
                            .collect(),
                    ),
                ),
            ]),
        }
        if !self.warnings.is_empty() {
            m.push((
                "Warnings",
                Value::Array(
                    self.warnings
                        .iter()
                        .map(|w| Value::String(w.clone()))
                        .collect(),
                ),
            ));
        }
        Value::Object(m.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }

    /// The per-row details PATworks returns beside the result, as JSON:
    /// baselines (`decompose` of the four baseline steps), `denoise`
    /// (Sigma, Thresholds), EISC's `decompose` (Multiplicative,
    /// Polynomial, Constituent), OPLEC's `pathLengths`, PSplineSmoother's
    /// `selectLambda` (Lambdas, Criteria) and SpectralBandFeatures'
    /// `extract` (Features, PeakDefined, AtEdge). Matrices row by row.
    pub fn details(&self, x: &Mat) -> Result<Value> {
        self.check(x)?;
        let list = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        let rows = |m: &Mat| Value::Array((0..m.rows).map(|i| list(m.row(i))).collect());
        let flags = |v: &[Vec<bool>]| {
            Value::Array(
                v.iter()
                    .map(|r| Value::Array(r.iter().map(|b| Value::Bool(*b)).collect()))
                    .collect(),
            )
        };
        let obj = |m: Vec<(&str, Value)>| {
            Value::Object(m.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
        };
        Ok(match &self.state {
            State::Spline { .. }
            | State::IModPoly { .. }
            | State::Snip { .. }
            | State::TopHat { .. } => obj(vec![("Baseline", rows(&self.baselines(x)?))]),
            State::Wavelet { .. } => {
                let (_, sigma, thresholds) = self.wavelet_rows(x);
                obj(vec![
                    ("Sigma", list(&sigma)),
                    ("Thresholds", rows(&thresholds)),
                ])
            }
            State::Eisc { .. } => {
                let Smoother::Eisc { order, .. } = &self.step else {
                    unreachable!()
                };
                let (_, parameters) = eisc_correct(&self.state, *order, x)?;
                let n_poly = order + 1;
                obj(vec![
                    (
                        "Multiplicative",
                        list(&parameters.iter().map(|(b, _)| *b).collect::<Vec<_>>()),
                    ),
                    (
                        "Polynomial",
                        Value::Array(parameters.iter().map(|(_, c)| list(&c[..n_poly])).collect()),
                    ),
                    (
                        "Constituent",
                        Value::Array(parameters.iter().map(|(_, c)| list(&c[n_poly..])).collect()),
                    ),
                ])
            }
            State::Oplec { direction, .. } => obj(vec![(
                "PathLengths",
                list(
                    &(0..x.rows)
                        .map(|i| crate::matrix::dot(x.row(i), direction))
                        .collect::<Vec<_>>(),
                ),
            )]),
            State::PSpline { basis, .. } => {
                let Smoother::PSplineSmoother { lambda, grid, .. } = &self.step else {
                    unreachable!()
                };
                match lambda {
                    SmoothingLambda::Fixed(v) => obj(vec![
                        ("Lambdas", list(&vec![*v; x.rows])),
                        ("Criteria", Value::Array(Vec::new())),
                    ]),
                    _ => {
                        let (criteria, chosen, _) =
                            search_lambda(basis, x, grid, *lambda == SmoothingLambda::Gcv);
                        obj(vec![
                            (
                                "Lambdas",
                                list(&chosen.iter().map(|&k| grid[k]).collect::<Vec<_>>()),
                            ),
                            ("Criteria", rows(&criteria)),
                        ])
                    }
                }
            }
            State::Bands { .. } => {
                let (features, defined, at_edge) = self.band_rows(x, false)?;
                obj(vec![
                    ("Features", rows(&features)),
                    ("PeakDefined", flags(&defined)),
                    ("AtEdge", flags(&at_edge)),
                ])
            }
            State::Beads(f) => {
                let splits = (0..x.rows)
                    .map(|i| f.split(x.row(i)).map_err(|e| about_row(e, i)))
                    .collect::<Result<Vec<_>>>()?;
                let part = |of: &dyn Fn(&crate::beads::Split) -> Value| {
                    Value::Array(splits.iter().map(of).collect())
                };
                obj(vec![
                    ("Baseline", part(&|s| list(&s.baseline))),
                    ("Signal", part(&|s| list(&s.signal))),
                    ("Residual", part(&|s| Value::Number(s.residual))),
                ])
            }
            State::Vsn(f) => {
                let c = f.apply(x);
                let divisor: Vec<f64> = (0..x.rows)
                    .map(|i| {
                        if c.flat[i] {
                            f64::NAN
                        } else {
                            c.amplitude[i] * c.spread[i]
                        }
                    })
                    .collect();
                obj(vec![
                    ("Amplitude", list(&c.amplitude)),
                    ("ScaledSpread", list(&c.spread)),
                    ("Divisor", list(&divisor)),
                    (
                        "Flat",
                        Value::Array(c.flat.iter().map(|b| Value::Bool(*b)).collect()),
                    ),
                ])
            }
            State::Background(f) => {
                let splits = (0..x.rows)
                    .map(|i| f.split(x.row(i)).map_err(|e| about_row(e, i)))
                    .collect::<Result<Vec<_>>>()?;
                let each = |of: &dyn Fn(&crate::background_fit::Split) -> Vec<f64>| {
                    Value::Array(splits.iter().map(|s| list(&of(s))).collect())
                };
                obj(vec![
                    ("Scale", each(&|s| s.amounts.clone())),
                    ("Background", each(&|s| f.background_of(&s.amounts))),
                    ("Baseline", each(&|s| s.baseline.clone())),
                    (
                        "Iterations",
                        list(
                            &splits
                                .iter()
                                .map(|s| s.iterations as f64)
                                .collect::<Vec<_>>(),
                        ),
                    ),
                ])
            }
            _ => obj(Vec::new()),
        })
    }
}

/// An error met on row `i`, which its message then names.
fn about_row(error: Error, i: usize) -> Error {
    let mut error = error.at_row(i);
    error.message.push_str(&format!(" (row {i} (0-based))"));
    error
}

/// `interp1(x, y, t, 'linear')` for `t` within `[x(1), x(end)]`, `x` ascending.
fn interp_linear(x: &[f64], y: &[f64], t: f64) -> f64 {
    let n = x.len();
    let mut k = 0;
    while k + 2 < n && t >= x[k + 1] {
        k += 1;
    }
    if t == x[k] {
        return y[k];
    }
    if t == x[k + 1] {
        return y[k + 1];
    }
    y[k] + (t - x[k]) * (y[k + 1] - y[k]) / (x[k + 1] - x[k])
}

fn transpose(x: &Mat) -> Mat {
    let mut out = Mat::zeros(x.cols, x.rows);
    for i in 0..x.rows {
        for j in 0..x.cols {
            out.data[j * x.rows + i] = x.get(i, j);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(json: &str) -> Smoother {
        Smoother::from_json(&Value::parse(json).unwrap()).unwrap()
    }

    fn row(values: &[f64]) -> Mat {
        Mat::new(1, values.len(), values.to_vec()).unwrap()
    }

    #[test]
    fn json_round_trip() {
        for json in [
            r#"{"step":"SplineBaseline","Indices":[0,3,6]}"#,
            r#"{"step":"IModPolyBaseline","order":3}"#,
            r#"{"step":"SNIPBaseline","MaxHalfWidth":30,"Transform":"lls","Decreasing":true}"#,
            r#"{"step":"TopHatBaseline","HalfWidth":40,"SmoothBaseline":true}"#,
            r#"{"step":"GaussianSmoother","Sigma":1.5,"Truncate":3}"#,
            r#"{"step":"LOWESSSmoother","Span":0.1,"RobustIterations":2}"#,
            r#"{"step":"PSplineSmoother","NumKnots":20,"Lambda":"GCV","LambdaGrid":[10,1,100]}"#,
            r#"{"step":"ModifiedSincFilter","Window":11,"N":8,"PaddingMode":"wrap","Dimension":1}"#,
            r#"{"step":"WaveletDenoiser","Wavelet":"DB4","Threshold":"visu","ThresholdRule":"hard"}"#,
            r#"{"step":"SIMCADerivative","Window":4,"PaddingMode":"nan"}"#,
            r#"{"step":"EISC","Order":1,"ConstituentSpectra":[[1,2,3]]}"#,
            r#"{"step":"OPLEC","NumComponents":2}"#,
            r#"{"step":"SpectralBandFeatures","Bands":[[1,5],[6,9]],"Measures":["height","area"]}"#,
            r#"{"step":"BackgroundFit","Background":[1,2,4],"BackgroundAxis":[5,6,7],"Baseline":"whittaker","Lambda":100}"#,
            r#"{"step":"BEADS"}"#,
            r#"{"step":"BEADS","Solver":"pcg","Cutoff":0.02,"FilterOrder":2,"Asymmetry":3,"Lambdas":[0,1,2],"MaxIterations":5,"Padding":0,"Output":"denoised"}"#,
        ] {
            let s = step(json);
            assert_eq!(Smoother::from_json(&s.to_json()).unwrap(), s, "{json}");
        }
    }

    #[test]
    fn option_errors() {
        let id = |json: &str| {
            Smoother::from_json(&Value::parse(json).unwrap())
                .unwrap_err()
                .id
        };
        assert_eq!(
            id(r#"{"step":"ModifiedSincFilter","N":5}"#),
            "patworks:preprocessing:InvalidSincOrder"
        );
        assert_eq!(
            id(r#"{"step":"ModifiedSincFilter","Window":8}"#),
            "patworks:preprocessing:InvalidWindowLength"
        );
        assert_eq!(
            id(r#"{"step":"WaveletDenoiser","Wavelet":"coif3"}"#),
            "patworks:preprocessing:UnknownWavelet"
        );
        assert_eq!(
            id(r#"{"step":"PSplineSmoother","Lambda":"aic"}"#),
            "patworks:preprocessing:InvalidLambda"
        );
        assert_eq!(
            id(r#"{"step":"SpectralBandFeatures","Bands":[[5,1]]}"#),
            "patworks:preprocessing:BandWindows"
        );
        assert_eq!(
            id(r#"{"step":"SpectralBandFeatures"}"#),
            "patworks:preprocessing:BandWindows"
        );
        assert_eq!(
            id(r#"{"step":"SpectralBandFeatures","Bands":[[1,5],[6,9]],"BandNames":["a","a"]}"#),
            "patworks:preprocessing:BandNames"
        );
        assert_eq!(
            id(r#"{"step":"SpectralBandFeatures","Bands":[[1,5],[6,9],[2,3]],"BandNames":["b","a","b"]}"#),
            "patworks:preprocessing:BandNames"
        );
        assert_eq!(
            id(r#"{"step":"SpectralBandFeatures","Bands":[[1,5]],"Measures":["area","area"]}"#),
            "patworks:preprocessing:BandMeasures"
        );
        assert_eq!(id(r#"{"step":"SNIPBaseline","Width":3}"#), INVALID_OPTION);
    }

    #[test]
    fn spline_default_is_the_endpoint_line() {
        let x = Mat::new(2, 3, vec![1.0, 4.0, 3.0, 2.0, 7.0, 4.0]).unwrap();
        let z = step(r#"{"step":"SplineBaseline"}"#)
            .fit(&x, None, None)
            .unwrap()
            .transform(&x)
            .unwrap();
        for (a, b) in z.data.iter().zip([0.0, 2.0, 0.0, 0.0, 4.0, 0.0]) {
            assert!((a - b).abs() < 1e-12);
        }
        // Three anchors reproduce a quadratic and extrapolate it.
        let q = row(&(0..7).map(|t| (t * t) as f64).collect::<Vec<_>>());
        let z = step(r#"{"step":"SplineBaseline","Indices":[1,3,5]}"#)
            .fit(&q, None, None)
            .unwrap()
            .transform(&q)
            .unwrap();
        assert!(z.data.iter().all(|v| v.abs() < 1e-11), "{:?}", z.data);
    }

    #[test]
    fn eisc_names_the_flat_spectrum() {
        let wave = |phase: f64| (0..30).map(move |j| (0.5 * j as f64 + phase).sin());
        let good = Mat::new(3, 30, (0..3).flat_map(|i| wave(i as f64)).collect()).unwrap();
        let fitted = step(r#"{"step":"EISC","Order":0}"#);
        let fitted = fitted.fit(&good, Some(&crate::supervised_pipeline::one_column(&[1.0, 2.0, 4.0])), None).unwrap();
        let flat = std::iter::repeat_n(0.5, 30);
        let mixed = Mat::new(3, 30, wave(0.0).chain(wave(1.0)).chain(flat).collect()).unwrap();
        let error = fitted.transform(&mixed).unwrap_err();
        assert_eq!((error.id, error.row), ("patworks:preprocessing:SingularSystem", Some(2)));
        assert!(error.message.ends_with("terms: row 2 (0-based)."), "{error}");
        // By itself too, where its own rounding is the largest rest.
        let alone = Mat::new(1, 30, vec![0.1; 30]).unwrap();
        assert_eq!(fitted.transform(&alone).unwrap_err().row, Some(0));
    }

    #[test]
    fn eisc_refuses_terms_that_span_every_channel() {
        // Order 2 and q responses on 6 channels: one direction is left with 2, none with 3.
        let x = Mat::new(12, 6, (0..72).map(|k| (1.7 * (k * k) as f64).sin() + 2.0).collect()).unwrap();
        let y = |q: usize| Mat::new(12, q, (0..12 * q).map(|k| (0.9 * (k * k + 3 * k) as f64).cos()).collect()).unwrap();
        let eisc = step(r#"{"step":"EISC"}"#);
        assert!(eisc.fit(&x, Some(&y(2)), None).unwrap().transform(&x).is_ok());
        let error = eisc.fit(&x, Some(&y(3)), None).and_then(|f| f.transform(&x)).unwrap_err();
        assert_eq!((error.id, error.row), ("patworks:preprocessing:SingularSystem", None));
        assert!(error.message.contains("span all 6 variables"), "{error}");
        // On order + 2 channels the polynomial makes every spectrum the reference,
        // so there is no constituent to find, of one response or of three.
        for (p, order) in [(4usize, 2usize), (3, 1), (2, 0), (1, 0)] {
            let few = Mat::new(12, p, (0..12 * p).map(|k| (1.7 * (k * k) as f64).sin() + 2.0).collect()).unwrap();
            let eisc = step(&format!(r#"{{"step":"EISC","Order":{order}}}"#));
            for q in [1, 3] {
                let error = eisc.fit(&few, Some(&y(q)), None).map(|_| ()).unwrap_err();
                assert_eq!(error.id, "patworks:preprocessing:SingularSystem");
                assert!(error.message.contains(&format!("needs at least {} variables", order + 3)), "{error}");
                // (Constituents that are given need order + 3 variables too, and there is no Order below 0.)
                assert!(error.message.ends_with(if order > 0 { "Use a lower Order or more variables." } else { "Use more variables." }), "{error}");
            }
        }
        let enough = Mat::new(12, 5, (0..60).map(|k| (1.7 * (k * k) as f64).sin() + 2.0).collect()).unwrap();
        assert!(eisc.fit(&enough, Some(&y(1)), None).unwrap().transform(&enough).is_ok());
    }

    #[test]
    fn wavelets_reconstruct_perfectly() {
        for name in WAVELETS {
            let h = wavelet_filter(name).unwrap();
            assert!(
                (h.iter().sum::<f64>() - 2f64.sqrt()).abs() < 1e-14,
                "{name}"
            );
            for p in [128usize, 101] {
                let x: Vec<f64> = (0..p)
                    .map(|j| ((j * 37 % 11) as f64).sin() + j as f64 * 0.01)
                    .collect();
                let levels = (p as f64).log2().floor() as usize;
                for periodic in [false, true] {
                    let (a, d, l) = wavelet_decompose(&x, &h, levels, periodic);
                    let back = wavelet_reconstruct(&a, &d, &l, p, &h);
                    for (u, v) in back.iter().zip(&x) {
                        assert!((u - v).abs() < 1e-12, "{name} {p} {periodic}");
                    }
                }
            }
        }
    }

    #[test]
    fn selected_inverse_matches_the_dense_inverse() {
        // A = diag(w) + 10 D'D, n = 12.
        let n = 12;
        let mut a = Band::zeros(n, 2);
        for i in 0..n {
            a.a[i][0] = 0.2 + 0.1 * i as f64;
        }
        let c = [1.0, -2.0, 1.0];
        for k in 0..n - 2 {
            for s in 0..3 {
                for t in s..3 {
                    a.a[k + s][t - s] += 10.0 * c[s] * c[t];
                }
            }
        }
        let l = a.cholesky().unwrap();
        let band = l.selected_inverse();
        let lu = DenseLu::new(a.dense());
        for j in 0..n {
            let mut e = vec![0.0; n];
            e[j] = 1.0;
            lu.solve(&mut e);
            for d in 0..=2 {
                if j + d < n {
                    assert!((band[j][d] - e[j + d]).abs() < 1e-12);
                }
            }
        }
    }

    /// LOWESSSmoother's window slide moves right only while the left end is
    /// strictly farther than the next point on the right (`>`), so on an
    /// evenly spaced axis with an even q a tie keeps the left neighbour
    /// (PATworks: `first = 3` for i = 5, q = 4, 0-based). The transform cannot
    /// show the rule: the tied point lies at the window's radius, whose
    /// tricube weight is 0, so either choice gives the same fit. Hence a test
    /// on the windows themselves.
    #[test]
    fn lowess_ties_keep_the_left_neighbour() {
        let x = row(&(0..12).map(|i| (i as f64).sin()).collect::<Vec<_>>());
        // Span 4/12 gives q = 4.
        let fitted = step(r#"{"step":"LOWESSSmoother","Span":0.3333333333333333}"#)
            .fit(&x, None, None)
            .unwrap();
        let State::Lowess { q, starts, .. } = &fitted.state else {
            panic!("not a LOWESS state")
        };
        assert_eq!(*q, 4);
        assert_eq!(starts, &vec![0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 8]);
    }

    /// With no axis, FittedAxis lists the variables 0-based (PATworks: 1:p);
    /// with an axis it is that axis.
    #[test]
    fn fitted_axis_is_zero_based_without_an_axis() {
        let x = row(&(0..10).map(|i| (i as f64 * 0.7).cos()).collect::<Vec<_>>());
        let zero_based: Vec<f64> = (0..10).map(|j| j as f64).collect();
        let axis: Vec<f64> = (0..10).map(|j| 1000.0 + 2.0 * j as f64).collect();
        for json in [
            r#"{"step":"GaussianSmoother","Sigma":1}"#,
            r#"{"step":"LOWESSSmoother","Span":0.5}"#,
            r#"{"step":"PSplineSmoother","NumKnots":5,"Lambda":1}"#,
        ] {
            let s = step(json);
            for (data_axis, expected) in [(None, &zero_based), (Some(&axis[..]), &axis)] {
                let fitted = s.fit(&x, None, data_axis).unwrap();
                let got = fitted
                    .properties()
                    .get_ci("FittedAxis")
                    .and_then(Value::as_f64_vec)
                    .unwrap();
                assert_eq!(&got, expected, "{json}");
            }
        }
    }
}
