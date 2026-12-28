//! Preprocessing steps of `patworks.preprocessing`, fitted and applied as in
//! PATworks: `Step` holds a step's options, `Step::fit` learns from the
//! calibration rows (if the step learns anything) and returns a `Fitted`
//! step whose `transform` applies to any rows of the same width.
//!
//! A step is *row-wise* when each output row depends on that input row
//! alone (SNV, derivatives, smoothing, row normalisation, fixed and
//! reweighted baselines, selection). Row-wise steps learn nothing from other
//! samples, so a cross-validation may apply them to all rows once; the
//! others (MSC, EMSC, column scaling, a Whittaker lambda chosen on the
//! calibration rows) must be refitted inside every training fold.
//!
//! The baseline and Raman steps (AsLS, ArPLS, AirPLS, WhittakerFilter, EMSC,
//! RNV, RubberbandBaseline, HampelFilter, BandNormalizer, PeakNormalizer)
//! refuse NaN and infinite input (`MATLAB:validators:mustBeFinite`), as
//! PATworks does; their kernels are in [`crate::baselines`] and the
//! factorisations of the Whittaker system in [`crate::banded`]. `NJobs` is
//! checked as PATworks checks it and ignored (one thread). Their text
//! option values follow PATworks' `mustBeMember`, which is case sensitive
//! (`Solver`, `LambdaScope`, `Method`, `Aggregation`, `PositionUnits`);
//! only WhittakerFilter's Lambda "gcv"/"cv" ignores case, as there. (Option
//! *keys* ignore case throughout, and the older steps' values keep their
//! lenient reading.)
//!
//! Indices are 0-based. A step is specified in JSON as
//! `{"step": "SavGol", "Window": 15, "PolyOrder": 2, "Derivative": 1}`, with
//! PATworks' class and option names (case is ignored, so `polyOrder` works
//! too).

use crate::banded::{Method, Penalty, WhittakerFactor};
use crate::baselines::{
    first_minimum, hampel, interferent_loadings, pooled_choice, reweighted_baseline, rnv,
    rubberband, search_lambda, EmscModel, Reweighting, WhittakerSmoother,
};
use crate::columns::constant_columns;
use crate::error::{Error, Result};
use crate::json::Value;
use crate::lstsq::Qr;
use crate::matrix::Mat;
use crate::snv::{is_flat, undefined_slope};

// ---- wave 7: scalers, row normalisers, fixed baselines (scalers.rs)
pub mod normalization;
pub mod notes;
pub mod portable;
pub mod scalers;
// ---- end wave 7 scalers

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

/// PATworks' `Solver` option of the Whittaker steps: "banded" factors the
/// system as `chol` does and refuses one that is not positive definite
/// (`SingularSystem`); "sparse" uses a pivoted LU with no such check, as
/// PATworks' `A \ b` and `lu`: a singular or nearly singular system gives
/// whatever numbers the elimination produces, non-finite only when a pivot
/// is exactly zero (see [`crate::banded`]).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Solver {
    Banded,
    Sparse,
}

/// Options shared by the reweighted Whittaker baselines (AsLS, ArPLS,
/// AirPLS).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Reweight {
    /// Baseline stiffness, at least 0.
    pub lambda: f64,
    /// Reweighting iterations per spectrum, at least 1.
    pub max_iterations: usize,
    /// Accepted and ignored, as in PATworks since 1.0 (no warm start).
    pub max_iterations_after_warm_start: usize,
    pub solver: Solver,
}

/// The Whittaker smoother's lambda: a number, or chosen from a grid.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SmoothingLambda {
    Fixed(f64),
    /// Generalised cross-validation.
    Gcv,
    /// Leave-one-out cross-validation from the hat-matrix diagonal.
    Cv,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum IntensityUnit {
    Absorbance,
    Transmittance,
    Reflectance,
    KubelkaMunk,
    Pseudoabsorbance,
}

/// WhittakerFilter's default LambdaGrid, PATworks' `10.^(-2:0.25:8)`:
/// 10^(-2 + k/4) for k = 0..=40, each correctly rounded (as glibc's `pow`
/// and an exact decimal computation give them; NumPy 2.5's vectorised
/// `np.power` is 1 ulp off at k = 3, 11, 18 and 34). Written out rather than
/// computed with `powf`: an optimised build may fold that call with the
/// build machine's math library or call the module's own `pow`, which
/// differ in the last bit for some of these.
const DEFAULT_LAMBDA_GRID: [f64; 41] = [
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
    1778279.410038923,
    3162277.6601683795,
    5623413.251903491,
    10000000.0,
    17782794.100389227,
    31622776.60168379,
    56234132.51903491,
    100000000.0,
];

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
    /// Asymmetric least squares baseline (Eilers and Boelens 2005): each
    /// spectrum minus a Whittaker baseline fitted from unit weights,
    /// reweighted `Asymmetry` where the residual is at least 0 and
    /// `1 - Asymmetry` where it is negative, until the weights repeat or
    /// `MaxIterations`. PATworks departs from the paper's
    /// `p (y > z) + (1 - p) (y < z)` only at an exact tie `y == z` (weight `p`,
    /// not 0). Lambda acts on variable position.
    AsLS {
        asymmetry: f64,
        reweight: Reweight,
    },
    /// Asymmetrically reweighted penalised least squares (Baek et al.
    /// 2015): logistic weights `1 / (1 + exp(2 (d - (2 s - m)) / s))` from the
    /// mean `m` and population standard deviation `s` of the negative
    /// residuals, until `|w - w_new| < Tolerance |w|`. As in PATworks, the
    /// exponent is clamped to +-709, and a spectrum with no negative residual
    /// (or a zero spread) stops with the current baseline.
    ArPLS {
        tolerance: f64,
        reweight: Reweight,
    },
    /// Adaptive iteratively reweighted penalised least squares (Zhang et
    /// al. 2010): weight 0 at or above the baseline, `exp(t |d| / sum|d_neg|)`
    /// below it and at both ends the largest of these; stop when
    /// `sum|d_neg| < 0.001 sum|x|`. Departure from the paper, kept from
    /// PATworks (and chemotools): `t` counts from 0, so the first
    /// reweighting gives every point below the baseline weight 1.
    AirPLS {
        reweight: Reweight,
    },
    /// Whittaker smoother (Eilers 2003): `(W + lambda D'D) z = W x` with
    /// second differences; Lambda "gcv" or "cv" picks it from `grid` by
    /// generalised or leave-one-out cross-validation, with the hat-matrix
    /// diagonal from the banded inverse (PATworks `searchSmoothingLambda`;
    /// ties go to the smaller lambda).
    WhittakerFilter {
        lambda: SmoothingLambda,
        /// Ascending candidate lambdas for "gcv" and "cv".
        grid: Vec<f64>,
        /// "gcv"/"cv": one lambda from all calibration rows (learns from
        /// the data), instead of one per transformed spectrum.
        calibration_scope: bool,
        weights: Option<Vec<f64>>,
        solver: Solver,
    },
    /// Extended multiplicative scatter correction (Martens and Stark 1991).
    /// Departure: a design with more terms (Order + 2, interferents and
    /// interferent components) than variables is refused at fit with
    /// `patworks:preprocessing:TooManyTerms`, before anything is allocated;
    /// PATworks has no bound and fits such a design by minimum norm (with an
    /// arbitrary reference coefficient), or runs out of memory for a huge
    /// Order.
    ///
    /// each spectrum regressed on `[1, t, ..., t^Order, reference,
    /// interferents]` over `t = linspace(-1, 1, p)` by the pseudo-inverse of
    /// the weighted design (NumPy lstsq's rank cutoff, so a rank-deficient
    /// design gets the minimum-norm fit), then baseline and interferents
    /// removed and the result divided by the reference coefficient. The
    /// reference is the calibration mean or median unless given, so EMSC
    /// learns from the data (not row-wise).
    Emsc {
        median: bool,
        order: usize,
        reference: Option<Vec<f64>>,
        /// Known interferent spectra, one per row.
        interferences: Vec<Vec<f64>>,
        weights: Option<Vec<f64>>,
        /// "Bad" spectra whose leading right singular vectors are removed.
        interferent_samples: Vec<Vec<f64>>,
        num_interferent_components: usize,
    },
    /// Robust normal variate (Guo et al. 1999), PATworks' definition: each
    /// spectrum minus its `Percentile` (linear interpolation between sorted
    /// values, numpy's default; not MATLAB's `prctile`), divided by the
    /// population standard deviation of the values at or below it plus
    /// `Epsilon` (always added; PATworks warns on a zero spread, the port
    /// does not).
    Rnv {
        percentile: f64,
        epsilon: f64,
    },
    /// Each spectrum minus its lower convex hull over variable position,
    /// interpolated linearly.
    RubberbandBaseline,
    /// Hampel identifier (Hampel 1974; Pearson 2002): a value more than
    /// `max(MinDeviation, Threshold * 1.4826 * MAD)` from its window median
    /// is replaced by that median; windows shrink at the ends (`movmedian`,
    /// `movmad` with `Endpoints="shrink"`). `MinDeviation` is a PATworks
    /// addition.
    HampelFilter {
        window: usize,
        threshold: f64,
        min_deviation: f64,
    },
    /// Each spectrum divided by its mean (or trapezoidal area) over a band,
    /// optionally after removing the straight line between the band's ends.
    /// Axis positions select the inclusive interval; index positions are
    /// 0-based, `end` exclusive (-1 stops before the last variable). A
    /// factor zero up to round-off leaves the spectrum unscaled.
    BandNormalizer {
        start: Option<f64>,
        end: Option<f64>,
        units: PositionUnits,
        axis: Option<Vec<f64>>,
        /// Trapezoidal area instead of the mean.
        area: bool,
        baseline_correction: bool,
    },
    /// Each spectrum divided by its value at one point (the nearest variable
    /// to an axis value, or a 0-based index; default the first variable).
    PeakNormalizer {
        point: Option<f64>,
        units: PositionUnits,
        axis: Option<Vec<f64>>,
    },
    // ---- wave 7 scalers
    /// MinMaxScaler, VastScaler, PoissonScaler, BlockScaler,
    /// FeatureModeScaler, PQN, SubsetSNV, CenteredVectorNormalizer,
    /// ConstantBaseline and ReferenceBaseline (see [`scalers`]).
    Scaler(scalers::Scaler),
    // ---- end wave 7 scalers
}

const INTERFERENCE_SIZE: &str = "patworks:preprocessing:InterferenceSize";

/// Most candidate lambdas a WhittakerFilter takes (PATworks has no limit;
/// its default grid has 41). Every candidate costs a factorisation and a
/// solve per spectrum, so a longer grid would run for hours.
pub const MAX_LAMBDA_GRID: usize = 10_000;

/// Largest rows x grid criteria matrix kept to reuse a calibration lambda
/// search across cross-validation folds (2^24 values, 128 MB).
const CRITERIA_CACHE_LIMIT: usize = 1 << 24;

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

    /// A number in `[low, high]`.
    fn bounded(&self, key: &str, default: f64, low: f64, high: f64) -> Result<f64> {
        let value = self.number(key, default)?;
        if !(low..=high).contains(&value) {
            return Err(option_error(format!(
                "{}: {key} must lie between {low} and {high}; got {value}.",
                self.step
            )));
        }
        Ok(value)
    }

    /// A non-negative number (`positive`: greater than 0).
    fn nonnegative(&self, key: &str, default: f64, positive: bool) -> Result<f64> {
        let value = self.number(key, default)?;
        if value < 0.0 || (positive && value == 0.0) {
            return Err(option_error(format!(
                "{}: {key} must be {}; got {value}.",
                self.step,
                if positive { "positive" } else { "at least 0" }
            )));
        }
        Ok(value)
    }

    /// A list of rows (a flat list is one row); empty means none. Anything
    /// that is not a two-dimensional matrix of numbers raises `shape_id`.
    fn rows(&self, key: &str, shape_id: &'static str) -> Result<Vec<Vec<f64>>> {
        let Some(v) = self.get(key) else {
            return Ok(Vec::new());
        };
        let flat = v
            .as_array()
            .is_some_and(|items| items.iter().all(|x| matches!(x, Value::Number(_))));
        let parsed = match v {
            Value::Number(x) => Some(vec![vec![*x]]),
            _ if flat => v
                .as_f64_vec()
                .map(|r| if r.is_empty() { vec![] } else { vec![r] }),
            _ => v
                .as_rows()
                .map(|(r, c, data)| (0..r).map(|i| data[i * c..(i + 1) * c].to_vec()).collect()),
        };
        let rows: Vec<Vec<f64>> = parsed.ok_or_else(|| {
            Error::new(
                shape_id,
                format!(
                    "{}: {key} must be a two-dimensional matrix (rows of equal length).",
                    self.step
                ),
            )
        })?;
        if rows.iter().flatten().any(|x| !x.is_finite()) {
            return Err(option_error(format!(
                "{}: {key} must be finite.",
                self.step
            )));
        }
        Ok(rows)
    }

    /// A numeric vector option: a number, a flat list, or a list of rows
    /// that is one row or one column (MATLAB's `isvector`). Another shape
    /// raises `shape_id` with `message` (the step's own check); non-numbers
    /// or non-finite values are validator errors (InvalidOption). Empty means
    /// none.
    fn shaped(&self, key: &str, shape_id: &'static str, message: &str) -> Result<Option<Vec<f64>>> {
        let numbers = || option_error(format!("{}: {key} must be finite numbers.", self.step));
        let values = match self.get(key) {
            None => return Ok(None),
            Some(Value::Number(v)) => vec![*v],
            Some(Value::Array(items)) if items.iter().all(|x| matches!(x, Value::Number(_))) => {
                items.iter().filter_map(Value::as_f64).collect()
            }
            Some(Value::Array(items)) if items.iter().all(|x| matches!(x, Value::Array(_))) => {
                let nested_numbers = items.iter().all(|row| {
                    row.as_array()
                        .is_some_and(|r| r.iter().all(|x| matches!(x, Value::Number(_))))
                });
                if !nested_numbers {
                    return Err(Error::new(shape_id, message.to_string()));
                }
                match items
                    .iter()
                    .map(Value::as_f64_vec)
                    .collect::<Option<Vec<_>>>()
                {
                    Some(rows) if rows.len() == 1 || rows.iter().all(|r| r.len() == 1) => {
                        rows.concat()
                    }
                    Some(rows) if rows.iter().all(|r| r.is_empty()) => Vec::new(),
                    _ => return Err(Error::new(shape_id, message.to_string())),
                }
            }
            Some(_) => return Err(numbers()),
        };
        if values.iter().any(|v| !v.is_finite()) {
            return Err(numbers());
        }
        Ok((!values.is_empty()).then_some(values))
    }

    /// A scalar option given as a number, a one-element list or nothing;
    /// a longer list raises `shape_id` with `message`.
    fn scalar(&self, key: &str, shape_id: &'static str, message: &str) -> Result<Option<f64>> {
        match self.shaped(key, shape_id, message)? {
            None => Ok(None),
            Some(v) if v.len() == 1 => Ok(Some(v[0])),
            Some(_) => Err(Error::new(shape_id, message.to_string())),
        }
    }

    /// One of `allowed`, matched exactly: PATworks' `mustBeMember` is case
    /// sensitive.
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

    /// PATworks' `Solver`: "banded" or "sparse" (case sensitive).
    fn solver(&self) -> Result<Solver> {
        match self
            .member("Solver", "banded", &["banded", "sparse"])?
            .as_str()
        {
            "banded" => Ok(Solver::Banded),
            "sparse" => Ok(Solver::Sparse),
            other => Err(option_error(format!(
                "{}: Solver must be \"banded\" or \"sparse\"; got \"{other}\".",
                self.step
            ))),
        }
    }

    /// PATworks' `NJobs` (`mustBeParallelJobs`): "auto" or a nonzero whole
    /// number. Checked and ignored: the port runs on one thread.
    fn njobs(&self) -> Result<()> {
        let ok = match self.get("NJobs") {
            None => true,
            Some(Value::String(s)) => s == "auto",
            Some(Value::Number(v)) => v.is_finite() && *v != 0.0 && v.fract() == 0.0,
            Some(Value::Array(items)) => items.is_empty(),
            Some(_) => false,
        };
        if ok {
            Ok(())
        } else {
            Err(Error::new(
                "patworks:parallel:InvalidNJobs",
                "NJobs must be auto, empty numeric input, or a finite nonzero real integer.",
            ))
        }
    }

    /// `Lambda`, `MaxIterations`, `MaxIterationsAfterWarmStart`, `Solver`
    /// and `NJobs` of the reweighted Whittaker baselines.
    fn reweight(&self) -> Result<Reweight> {
        self.njobs()?;
        Ok(Reweight {
            lambda: self.nonnegative("Lambda", 1e4, false)?,
            max_iterations: self.whole("MaxIterations", 100, 1)?,
            max_iterations_after_warm_start: self.whole("MaxIterationsAfterWarmStart", 20, 1)?,
            solver: self.solver()?,
        })
    }

    fn position_units(&self) -> Result<PositionUnits> {
        match self
            .text("PositionUnits", "auto")?
            .to_ascii_lowercase()
            .as_str()
        {
            "auto" => Ok(PositionUnits::Auto),
            "index" => Ok(PositionUnits::Index),
            "axis" => Ok(PositionUnits::Axis),
            other => Err(option_error(format!(
                "{}: unknown PositionUnits \"{other}\".",
                self.step
            ))),
        }
    }

    /// PositionUnits of BandNormalizer and PeakNormalizer, case sensitive
    /// as PATworks' `mustBeMember` (RangeSelector keeps its older, lenient
    /// reading).
    fn strict_position_units(&self) -> Result<PositionUnits> {
        Ok(
            match self
                .member("PositionUnits", "auto", &["auto", "index", "axis"])?
                .as_str()
            {
                "auto" => PositionUnits::Auto,
                "index" => PositionUnits::Index,
                _ => PositionUnits::Axis,
            },
        )
    }

    /// `Axis`, or its deprecated alias `XAxis` (PATworks
    /// `deprecatedOption`: both given and different is an error); a
    /// non-vector raises `AxisSize`.
    fn axis_option(&self) -> Result<Option<Vec<f64>>> {
        let id = "patworks:preprocessing:AxisSize";
        let axis = self.shaped("Axis", id, "Axis must be a vector.")?;
        match (self.shaped("XAxis", id, "XAxis must be a vector.")?, &axis) {
            (Some(old), Some(new)) if &old != new => Err(Error::new(
                "patworks:arguments:AliasConflict",
                format!("{}: give Axis or its old name XAxis, not both.", self.step),
            )),
            (Some(old), None) => Ok(Some(old)),
            _ => Ok(axis),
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
    "AsLS",
    "ArPLS",
    "AirPLS",
    "WhittakerFilter",
    "EMSC",
    "RNV",
    "RubberbandBaseline",
    "HampelFilter",
    "BandNormalizer",
    "PeakNormalizer",
    // ---- wave 7 scalers (scalers::NAMES)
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
    // ---- end wave 7 scalers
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
                "whittaker" => Some("WhittakerFilter"),
                "rubberband" => Some("RubberbandBaseline"),
                "hampel" => Some("HampelFilter"),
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
                let units = o.position_units()?;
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
            "AsLS" => {
                o.only(&[
                    "Lambda",
                    "Asymmetry",
                    "MaxIterations",
                    "MaxIterationsAfterWarmStart",
                    "Solver",
                    "NJobs",
                ])?;
                Step::AsLS {
                    asymmetry: o.bounded("Asymmetry", 0.01, 0.0, 1.0)?,
                    reweight: o.reweight()?,
                }
            }
            "ArPLS" => {
                o.only(&[
                    "Lambda",
                    "Tolerance",
                    "MaxIterations",
                    "MaxIterationsAfterWarmStart",
                    "Solver",
                    "NJobs",
                ])?;
                Step::ArPLS {
                    tolerance: o.bounded("Tolerance", 0.01, 0.0, 1.0)?,
                    reweight: o.reweight()?,
                }
            }
            "AirPLS" => {
                o.only(&[
                    "Lambda",
                    "MaxIterations",
                    "MaxIterationsAfterWarmStart",
                    "Solver",
                    "NJobs",
                ])?;
                Step::AirPLS {
                    reweight: o.reweight()?,
                }
            }
            "WhittakerFilter" => {
                o.only(&[
                    "Lambda",
                    "LambdaGrid",
                    "LambdaScope",
                    "Weights",
                    "Solver",
                    "NJobs",
                ])?;
                o.njobs()?;
                // mustBeSmoothingLambda, then the constructor's Lambda > 0.
                let invalid = |message: &str| {
                    Error::new("patworks:preprocessing:InvalidLambda", message.to_string())
                };
                let general = "Lambda must be a finite non-negative number, \"gcv\" or \"cv\".";
                let lambda = match o.get("Lambda") {
                    None => SmoothingLambda::Fixed(1e4),
                    Some(Value::Number(v)) if !v.is_finite() || *v < 0.0 => {
                        return Err(invalid(general))
                    }
                    Some(Value::Number(v)) if *v == 0.0 => {
                        return Err(invalid("Lambda must be positive, \"gcv\" or \"cv\"."))
                    }
                    Some(Value::Number(v)) => SmoothingLambda::Fixed(*v),
                    Some(Value::String(s)) if s.eq_ignore_ascii_case("gcv") => SmoothingLambda::Gcv,
                    Some(Value::String(s)) if s.eq_ignore_ascii_case("cv") => SmoothingLambda::Cv,
                    Some(_) => return Err(invalid(general)),
                };
                if o.get("LambdaGrid")
                    .is_some_and(|g| g.as_array().is_some_and(<[Value]>::is_empty))
                {
                    // mustBeVector refuses [].
                    return Err(option_error(
                        "WhittakerFilter: LambdaGrid must be a non-empty vector.",
                    ));
                }
                if o.get("LambdaGrid")
                    .and_then(Value::as_array)
                    .is_some_and(|g| g.len() > MAX_LAMBDA_GRID)
                {
                    return Err(Error::new(
                        "patworks:preprocessing:LambdaGridTooLong",
                        format!(
                            "WhittakerFilter: LambdaGrid holds at most {MAX_LAMBDA_GRID} values (each costs a smoothing of every spectrum)."
                        ),
                    ));
                }
                let mut grid = o
                    .vector("LambdaGrid")?
                    .unwrap_or_else(|| DEFAULT_LAMBDA_GRID.to_vec());
                if grid.iter().any(|v| *v <= 0.0) {
                    return Err(option_error(
                        "WhittakerFilter: LambdaGrid must hold positive numbers.",
                    ));
                }
                crate::sort::sort_f64(&mut grid);
                let scope = o.member("LambdaScope", "spectrum", &["spectrum", "calibration"])?;
                let weights = o.shaped(
                    "Weights",
                    "patworks:preprocessing:InvalidWeights",
                    "Weights must be a vector.",
                )?;
                if weights.iter().flatten().any(|w| *w < 0.0) {
                    return Err(option_error(
                        "WhittakerFilter: Weights must be non-negative.",
                    ));
                }
                Step::WhittakerFilter {
                    lambda,
                    grid,
                    calibration_scope: scope == "calibration",
                    weights,
                    solver: o.solver()?,
                }
            }
            "EMSC" => {
                o.only(&[
                    "Method",
                    "Order",
                    "Reference",
                    "Interferences",
                    "Weights",
                    "InterferentSamples",
                    "NumInterferentComponents",
                ])?;
                let method = o.member("Method", "mean", &["mean", "median"])?;
                let vector = |key: &str| {
                    o.shaped(
                        key,
                        "patworks:preprocessing:ExpectedVector",
                        &format!("{key} must be a vector or empty."),
                    )
                };
                Step::Emsc {
                    median: method == "median",
                    order: o.whole("Order", 2, 0)?,
                    reference: vector("Reference")?,
                    interferences: o.rows("Interferences", INTERFERENCE_SIZE)?,
                    weights: vector("Weights")?,
                    interferent_samples: o.rows("InterferentSamples", INTERFERENCE_SIZE)?,
                    num_interferent_components: o.whole("NumInterferentComponents", 1, 1)?,
                }
            }
            "RNV" => {
                o.only(&["Percentile", "Epsilon", "NJobs"])?;
                o.njobs()?;
                Step::Rnv {
                    percentile: o.bounded("Percentile", 25.0, 0.0, 100.0)?,
                    epsilon: o.nonnegative("Epsilon", 1e-10, false)?,
                }
            }
            "RubberbandBaseline" => {
                o.only(&["NJobs"])?;
                o.njobs()?;
                Step::RubberbandBaseline
            }
            "HampelFilter" => {
                o.only(&["Window", "Threshold", "MinDeviation"])?;
                let window = o.whole("Window", 7, 3)?;
                if window % 2 == 0 {
                    return Err(Error::new(
                        "patworks:preprocessing:HampelWindow",
                        "Window must be odd.",
                    ));
                }
                Step::HampelFilter {
                    window,
                    threshold: o.nonnegative("Threshold", 3.0, true)?,
                    min_deviation: o.nonnegative("MinDeviation", 0.0, false)?,
                }
            }
            "BandNormalizer" => {
                o.only(&[
                    "Start",
                    "End",
                    "PositionUnits",
                    "Axis",
                    "XAxis",
                    "Aggregation",
                    "BaselineCorrection",
                ])?;
                let aggregation = o.member("Aggregation", "mean", &["mean", "area"])?;
                let band = "patworks:preprocessing:InvalidBand";
                Step::BandNormalizer {
                    start: o.scalar("Start", band, "Start must be scalar.")?,
                    end: o.scalar("End", band, "End must be scalar.")?,
                    units: o.strict_position_units()?,
                    axis: o.axis_option()?,
                    area: aggregation == "area",
                    baseline_correction: o.flag("BaselineCorrection", false)?,
                }
            }
            "PeakNormalizer" => {
                o.only(&["Point", "PositionUnits", "Axis", "XAxis"])?;
                Step::PeakNormalizer {
                    point: o.scalar(
                        "Point",
                        "patworks:preprocessing:PointOutOfRange",
                        "Point must be scalar.",
                    )?,
                    units: o.strict_position_units()?,
                    axis: o.axis_option()?,
                }
            }
            // ---- wave 7 scalers
            name if scalers::NAMES.contains(&name) => Step::Scaler(scalers::Scaler::from_json(&o)?),
            // ---- end wave 7 scalers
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
        fn position_units(units: PositionUnits) -> Value {
            text(match units {
                PositionUnits::Auto => "auto",
                PositionUnits::Index => "index",
                PositionUnits::Axis => "axis",
            })
        }
        fn solver(s: Solver) -> Value {
            text(match s {
                Solver::Banded => "banded",
                Solver::Sparse => "sparse",
            })
        }
        fn reweighting(r: &Reweight, put: &mut impl FnMut(&str, Value)) {
            put("MaxIterations", num(r.max_iterations as f64));
            put(
                "MaxIterationsAfterWarmStart",
                num(r.max_iterations_after_warm_start as f64),
            );
            put("Solver", solver(r.solver));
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
                put("PositionUnits", position_units(*units));
                put(
                    "Ranges",
                    Value::Array(ranges.iter().map(|r| list(r)).collect()),
                );
                put("Axis", optional(axis));
            }
            Step::AsLS {
                asymmetry,
                reweight,
            } => {
                put("Lambda", num(reweight.lambda));
                put("Asymmetry", num(*asymmetry));
                reweighting(reweight, &mut put);
            }
            Step::ArPLS {
                tolerance,
                reweight,
            } => {
                put("Lambda", num(reweight.lambda));
                put("Tolerance", num(*tolerance));
                reweighting(reweight, &mut put);
            }
            Step::AirPLS { reweight } => {
                put("Lambda", num(reweight.lambda));
                reweighting(reweight, &mut put);
            }
            Step::WhittakerFilter {
                lambda,
                grid,
                calibration_scope,
                weights,
                solver: s,
            } => {
                put(
                    "Lambda",
                    match lambda {
                        SmoothingLambda::Fixed(v) => num(*v),
                        SmoothingLambda::Gcv => text("gcv"),
                        SmoothingLambda::Cv => text("cv"),
                    },
                );
                put("LambdaGrid", list(grid));
                put(
                    "LambdaScope",
                    text(if *calibration_scope {
                        "calibration"
                    } else {
                        "spectrum"
                    }),
                );
                put("Weights", optional(weights));
                put("Solver", solver(*s));
            }
            Step::Emsc {
                median,
                order,
                reference,
                interferences,
                weights,
                interferent_samples,
                num_interferent_components,
            } => {
                let rows = |r: &Vec<Vec<f64>>| Value::Array(r.iter().map(|v| list(v)).collect());
                put("Method", text(if *median { "median" } else { "mean" }));
                put("Order", num(*order as f64));
                put("Reference", optional(reference));
                put("Interferences", rows(interferences));
                put("Weights", optional(weights));
                put("InterferentSamples", rows(interferent_samples));
                put(
                    "NumInterferentComponents",
                    num(*num_interferent_components as f64),
                );
            }
            Step::Rnv {
                percentile,
                epsilon,
            } => {
                put("Percentile", num(*percentile));
                put("Epsilon", num(*epsilon));
            }
            Step::RubberbandBaseline => {}
            Step::HampelFilter {
                window,
                threshold,
                min_deviation,
            } => {
                put("Window", num(*window as f64));
                put("Threshold", num(*threshold));
                put("MinDeviation", num(*min_deviation));
            }
            Step::BandNormalizer {
                start,
                end,
                units,
                axis,
                area,
                baseline_correction,
            } => {
                put("Start", start.map_or(Value::Null, num));
                put("End", end.map_or(Value::Null, num));
                put("PositionUnits", position_units(*units));
                put("Axis", optional(axis));
                put("Aggregation", text(if *area { "area" } else { "mean" }));
                put("BaselineCorrection", Value::Bool(*baseline_correction));
            }
            Step::PeakNormalizer { point, units, axis } => {
                put("Point", point.map_or(Value::Null, num));
                put("PositionUnits", position_units(*units));
                put("Axis", optional(axis));
            }
            // ---- wave 7 scalers
            Step::Scaler(s) => s.write(&mut put),
            // ---- end wave 7 scalers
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
            Step::AsLS { .. } => "AsLS",
            Step::ArPLS { .. } => "ArPLS",
            Step::AirPLS { .. } => "AirPLS",
            Step::WhittakerFilter { .. } => "WhittakerFilter",
            Step::Emsc { .. } => "EMSC",
            Step::Rnv { .. } => "RNV",
            Step::RubberbandBaseline => "RubberbandBaseline",
            Step::HampelFilter { .. } => "HampelFilter",
            Step::BandNormalizer { .. } => "BandNormalizer",
            Step::PeakNormalizer { .. } => "PeakNormalizer",
            // ---- wave 7 scalers
            Step::Scaler(s) => s.name(),
            // ---- end wave 7 scalers
        }
    }

    /// A step of porting batch 5 (baselines and Raman preprocessing).
    fn is_batch5(&self) -> bool {
        matches!(
            self,
            Step::AsLS { .. }
                | Step::ArPLS { .. }
                | Step::AirPLS { .. }
                | Step::WhittakerFilter { .. }
                | Step::Emsc { .. }
                | Step::Rnv { .. }
                | Step::RubberbandBaseline
                | Step::HampelFilter { .. }
                | Step::BandNormalizer { .. }
                | Step::PeakNormalizer { .. }
        )
    }

    /// The position this step reads as an axis value or, on data without an
    /// axis, as an index: given, with PositionUnits "auto" and no Axis option.
    pub(crate) fn auto_position(&self) -> Option<&'static str> {
        let interval = |start: &Option<f64>, end: &Option<f64>| match (start, end) {
            (Some(_), _) => Some("Start"),
            (_, Some(_)) => Some("End"),
            _ => None,
        };
        match self {
            Step::RangeSelector {
                start,
                end,
                units: PositionUnits::Auto,
                ranges,
                axis: None,
            } if ranges.is_empty() => interval(start, end),
            Step::BandNormalizer {
                start,
                end,
                units: PositionUnits::Auto,
                axis: None,
                ..
            } => interval(start, end),
            Step::PeakNormalizer {
                point: Some(_),
                units: PositionUnits::Auto,
                axis: None,
            } => Some("Point"),
            Step::Scaler(
                scalers::Scaler::ConstantBaseline {
                    start,
                    end,
                    units: PositionUnits::Auto,
                    axis: None,
                }
                | scalers::Scaler::ReferenceBaseline {
                    scale: true,
                    start,
                    end,
                    units: PositionUnits::Auto,
                    axis: None,
                    ..
                },
            ) => interval(start, end),
            _ => None,
        }
    }

    /// Whether a selector gives the columns it keeps an axis of its own.
    pub(crate) fn brings_axis(&self) -> bool {
        matches!(
            self,
            Step::RangeSelector { axis: Some(_), .. } | Step::IndexSelector { axis: Some(_), .. }
        )
    }

    /// True when every output row depends on its own input row alone, so the
    /// step may be applied to all rows before a cross-validation.
    pub fn is_rowwise(&self) -> bool {
        // ---- wave 7 scalers
        if let Step::Scaler(s) = self {
            return s.is_rowwise();
        }
        // ---- end wave 7 scalers
        !matches!(
            self,
            Step::Msc { .. }
                | Step::Emsc { .. }
                | Step::WhittakerFilter {
                    lambda: SmoothingLambda::Gcv | SmoothingLambda::Cv,
                    calibration_scope: true,
                    ..
                }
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
        self.fit_with(x, axis, None)
    }

    /// For a WhittakerFilter whose lambda is chosen on the calibration rows
    /// ("gcv"/"cv", LambdaScope "calibration"): the criterion of every row
    /// of `x` at every grid value. A row's criterion depends on that row
    /// alone, so a cross-validation computes them once and sums each fold's
    /// training rows ([`Step::fit_with_criteria`]) instead of searching
    /// again in every fold. `None` for other steps.
    pub fn calibration_criteria(&self, x: &Mat) -> Result<Option<Mat>> {
        match self {
            Step::WhittakerFilter {
                lambda: lambda @ (SmoothingLambda::Gcv | SmoothingLambda::Cv),
                grid,
                calibration_scope: true,
                weights,
                ..
            } => {
                require_finite(x)?;
                let weights = whittaker_weights(weights, x.cols)?;
                let gcv = *lambda == SmoothingLambda::Gcv;
                // Kept for reuse only while it is small (128 MB of
                // criteria); past that the folds search again.
                if x.rows.saturating_mul(grid.len()) > CRITERIA_CACHE_LIMIT {
                    return Ok(None);
                }
                Ok(search_lambda(x, grid, gcv, &weights, true, false)?.criteria)
            }
            _ => Ok(None),
        }
    }

    /// [`Step::fit`] with the criteria of [`Step::calibration_criteria`]
    /// computed on a larger matrix, of which `x` holds rows `rows` (in that
    /// order): the same lambda as fitting on `x`, without the search.
    pub fn fit_with_criteria(
        &self,
        x: &Mat,
        axis: Option<&[f64]>,
        criteria: &Mat,
        rows: &[usize],
    ) -> Result<Fitted> {
        self.fit_with(x, axis, Some((criteria, rows)))
    }

    fn fit_with(
        &self,
        x: &Mat,
        axis: Option<&[f64]>,
        criteria: Option<(&Mat, &[usize])>,
    ) -> Result<Fitted> {
        let (n, p) = (x.rows, x.cols);
        if n == 0 || p == 0 {
            return Err(Error::new(
                "patworks:estimator:EmptyInput",
                "No data to fit.",
            ));
        }
        if self.is_batch5() {
            require_finite(x)?;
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
                crate::sort::sort_usize(&mut distinct);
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
                let mut unscaled = Vec::new();
                let mut j = 0;
                let scale: Vec<f64> = variance
                    .iter()
                    .zip(constant_columns(x))
                    .map(|(v, constant)| {
                        let s = v.sqrt().powf(*power);
                        j += 1;
                        // (1000.1 in every row has s about 3e-7 with P = 0.5.)
                        if s.abs() <= 1e-8 || (constant && *power > 0.0) {
                            unscaled.push(axis.map_or((j - 1) as f64, |a| a[j - 1]));
                            1.0
                        } else {
                            s
                        }
                    })
                    .collect();
                if !unscaled.is_empty() {
                    notes::say(&[], &unscaled_text(&unscaled, axis.is_some()));
                }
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
            Step::WhittakerFilter {
                lambda,
                grid,
                calibration_scope,
                weights,
                solver,
            } => {
                let weights = whittaker_weights(weights, p)?;
                let fitted = match lambda {
                    SmoothingLambda::Fixed(v) => Some(*v),
                    _ if *calibration_scope => Some(
                        grid[match criteria {
                            Some((criteria, rows)) => pooled_choice(criteria, rows),
                            None => {
                                let gcv = *lambda == SmoothingLambda::Gcv;
                                let search = search_lambda(x, grid, gcv, &weights, false, false)?;
                                first_minimum(&search.totals)
                            }
                        }],
                    ),
                    _ => None,
                };
                // The search is always by Cholesky (PATworks `smootherAt`);
                // the smoother itself follows Solver.
                let smoother = fitted
                    .map(|l| WhittakerSmoother::new(l, &weights, method(*solver)))
                    .transpose()?;
                State::Whittaker {
                    lambda: fitted,
                    smoother,
                    weights,
                }
            }
            Step::Emsc {
                median,
                order,
                reference,
                interferences,
                weights,
                interferent_samples,
                num_interferent_components,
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
                if interferences.iter().any(|r| r.len() != p) {
                    return Err(Error::new(
                        "patworks:preprocessing:InterferenceSize",
                        "Interference spectra must match the spectral width.",
                    ));
                }
                // Refused before anything is allocated: the design has a
                // column per term, and more terms than variables cannot be
                // fitted (PATworks would return a minimum-norm fit, in which
                // the reference coefficient is arbitrary, or run out of
                // memory for a huge Order).
                let terms = order
                    .saturating_add(2)
                    .saturating_add(interferences.len())
                    .saturating_add((*num_interferent_components).min(interferent_samples.len()));
                if terms > p {
                    return Err(Error::new(
                        "patworks:preprocessing:TooManyTerms",
                        format!(
                            "EMSC with Order {order} fits {terms} terms (the polynomial, the reference and the interferents), \
                             more than the {p} variables of the spectra. Lower Order."
                        ),
                    ));
                }
                let mut extra = interferences.clone();
                if !interferent_samples.is_empty() {
                    if interferent_samples[0].len() != p {
                        return Err(Error::new(
                            "patworks:preprocessing:InterferenceSize",
                            "InterferentSamples must match the spectral width.",
                        ));
                    }
                    let samples =
                        Mat::new(interferent_samples.len(), p, interferent_samples.concat())?;
                    extra.extend(interferent_loadings(&samples, *num_interferent_components));
                }
                State::Emsc(EmscModel::new(*order, reference, &extra, weights))
            }
            Step::HampelFilter { window, .. } => {
                if p < *window {
                    return Err(Error::new(
                        "patworks:preprocessing:HampelWindow",
                        "Window exceeds the number of channels.",
                    ));
                }
                State::None
            }
            Step::BandNormalizer {
                start,
                end,
                units,
                axis: own_axis,
                area,
                ..
            } => {
                let positions: Vec<f64> = start.iter().chain(end).copied().collect();
                let (coordinates, use_axis) = position_axis(
                    *units,
                    own_axis.as_deref(),
                    axis,
                    p,
                    "patworks:preprocessing:AxisSize",
                    &positions,
                )?;
                if *area && coordinates.is_none() {
                    return Err(Error::new(
                        "patworks:preprocessing:AreaRequiresAxis",
                        "Area aggregation needs an axis: give Axis or fit with an axis.",
                    ));
                }
                let indices = if use_axis {
                    axis_interval(
                        coordinates.unwrap(),
                        *start,
                        *end,
                        "patworks:preprocessing:InvalidBand",
                    )?
                } else {
                    band_indices(*start, *end, p)?
                };
                State::Band {
                    coordinates: coordinates.map(|c| indices.iter().map(|j| c[*j]).collect()),
                    indices,
                }
            }
            Step::PeakNormalizer {
                point,
                units,
                axis: own_axis,
            } => {
                let (coordinates, use_axis) = position_axis(
                    *units,
                    own_axis.as_deref(),
                    axis,
                    p,
                    "patworks:preprocessing:AxisSize",
                    &point.iter().copied().collect::<Vec<f64>>(),
                )?;
                let index = match point {
                    None => 0,
                    Some(v) if use_axis => axis_point(coordinates.unwrap(), *v, "Point")?,
                    Some(v) if *v < 0.0 || v.fract() != 0.0 || *v >= p as f64 => {
                        return Err(Error::new(
                            "patworks:preprocessing:PointOutOfRange",
                            "Point must be a zero-based index within the spectral width.",
                        ))
                    }
                    Some(v) => *v as usize,
                };
                State::Peak(index)
            }
            // ---- wave 7 scalers
            Step::Scaler(s) => s.fit(x, axis)?,
            // ---- end wave 7 scalers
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
    Whittaker {
        /// The fitted lambda; `None` when chosen per spectrum.
        lambda: Option<f64>,
        smoother: Option<WhittakerSmoother>,
        weights: Vec<f64>,
    },
    Emsc(EmscModel),
    Band {
        indices: Vec<usize>,
        /// Axis values of the band, when the step has an axis.
        coordinates: Option<Vec<f64>>,
    },
    Peak(usize),
    // ---- wave 7 scalers
    Scaler(scalers::Fit),
    // ---- end wave 7 scalers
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
            State::Emsc(model) => Some(&model.reference),
            State::Affine { center, .. } => Some(center),
            _ => None,
        }
    }

    /// The lambda a WhittakerFilter uses: its Lambda, the calibration
    /// choice ("gcv"/"cv" with LambdaScope "calibration"), or `None` when
    /// chosen per spectrum (PATworks `FittedLambda`, NaN there).
    pub fn fitted_lambda(&self) -> Option<f64> {
        match &self.state {
            State::Whittaker { lambda, .. } => *lambda,
            _ => None,
        }
    }

    /// PATworks `WhittakerFilter.selectLambda`: the lambda for each row of
    /// `x` and the criterion of every row at every LambdaGrid value (rows x
    /// grid). A numeric Lambda is repeated, with no criteria; "gcv" and "cv"
    /// pick per row, whatever the LambdaScope. `None` for other steps.
    pub fn select_lambda(&self, x: &Mat) -> Result<Option<(Vec<f64>, Mat)>> {
        let (Step::WhittakerFilter { lambda, grid, .. }, State::Whittaker { weights, .. }) =
            (&self.step, &self.state)
        else {
            return Ok(None);
        };
        if x.cols != self.columns {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!("Expected {} variables, received {}.", self.columns, x.cols),
            ));
        }
        require_finite(x)?;
        Ok(Some(match lambda {
            SmoothingLambda::Fixed(v) => (vec![*v; x.rows], Mat::zeros(x.rows, 0)),
            _ => {
                let gcv = *lambda == SmoothingLambda::Gcv;
                let search = search_lambda(x, grid, gcv, weights, true, true)?;
                let chosen = search.best.map(|(_, chosen)| chosen).unwrap_or_default();
                (
                    chosen.iter().map(|k| grid[*k]).collect(),
                    search.criteria.unwrap_or_else(|| Mat::zeros(x.rows, 0)),
                )
            }
        }))
    }

    /// The variables a BandNormalizer averages or a PeakNormalizer divides
    /// by (0-based; PATworks `Indices`, `PointIndex`).
    pub fn normalization_indices(&self) -> Option<Vec<usize>> {
        match &self.state {
            State::Band { indices, .. } => Some(indices.clone()),
            State::Peak(index) => Some(vec![*index]),
            _ => None,
        }
    }

    /// Has this spectrum no slope against the reference of this MSC or EMSC
    /// step ([`undefined_slope`])? Its output is then NaN.
    pub(crate) fn slope_is_undefined(&self, row: &[f64]) -> bool {
        match &self.state {
            State::Msc { qr, weights, .. } => {
                let weighted: Vec<f64> = row.iter().zip(weights).map(|(v, w)| v * w).collect();
                let operator = qr.min_norm_transposed(&[1.0, 0.0]);
                undefined_slope(row, weights, qr.solve(&weighted)[0], &operator)
            }
            State::Emsc(model) => model.slope(row).is_none(),
            _ => false,
        }
    }

    /// What a column scaler, MSC, EMSC, PQN or a WhittakerFilter with one
    /// lambda for all spectra learned at fit, by PATworks' names in camelCase;
    /// nothing for other steps. `scale` is what the values are divided by, 1
    /// for a variable without a scale (MinMaxScaler's is multiplied with).
    pub fn learned(&self) -> Vec<(&'static str, Vec<f64>)> {
        match &self.state {
            State::Affine { center, scale } => {
                let mut all = vec![("mean", center.clone())];
                if !matches!(self.step, Step::MeanCenter) {
                    all.push(("scale", scale.clone()));
                }
                all
            }
            State::Msc {
                reference, weights, ..
            }
            | State::Emsc(EmscModel {
                reference, weights, ..
            }) => vec![
                ("referenceSpectrum", reference.clone()),
                ("fittedWeights", weights.clone()),
            ],
            State::Whittaker {
                lambda: Some(lambda),
                ..
            } => vec![("fittedLambda", vec![*lambda])],
            State::Scaler(fit) => fit.learned(),
            _ => Vec::new(),
        }
    }

    // ---- wave 7 scalers
    /// What a step of [`scalers`] learned at fit.
    pub fn scaler_fit(&self) -> Option<&scalers::Fit> {
        match &self.state {
            State::Scaler(fit) => Some(fit),
            _ => None,
        }
    }
    // ---- end wave 7 scalers

    /// Steps of porting batch 5 (input already checked to be finite).
    fn transform_batch5(&self, x: &Mat) -> Result<Mat> {
        let (n, p) = (x.rows, x.cols);
        let mut out = Mat::zeros(n, p);
        let reweighted = |reweight: &Reweight, rule: Reweighting, out: &mut Mat| -> Result<()> {
            // lambda * D'D and the factor's storage, once for all rows.
            let penalty = Penalty::second_difference(p, reweight.lambda);
            let mut factor = WhittakerFactor::new(method(reweight.solver), p);
            for i in 0..n {
                reweighted_baseline(
                    x.row(i),
                    &penalty,
                    &mut factor,
                    reweight.max_iterations,
                    rule,
                    out.row_mut(i),
                )
                .map_err(|mut error| {
                    let message = error.message.trim_end_matches('.');
                    error.message = format!("{message}: row {i} (0-based).");
                    error.at_row(i)
                })?;
            }
            Ok(())
        };
        match (&self.step, &self.state) {
            (
                Step::AsLS {
                    asymmetry,
                    reweight,
                },
                _,
            ) => reweighted(
                reweight,
                Reweighting::AsLS {
                    asymmetry: *asymmetry,
                },
                &mut out,
            )?,
            (
                Step::ArPLS {
                    tolerance,
                    reweight,
                },
                _,
            ) => reweighted(
                reweight,
                Reweighting::ArPLS {
                    tolerance: *tolerance,
                },
                &mut out,
            )?,
            (Step::AirPLS { reweight }, _) => reweighted(reweight, Reweighting::AirPLS, &mut out)?,
            (
                Step::WhittakerFilter { lambda, grid, .. },
                State::Whittaker {
                    smoother, weights, ..
                },
            ) => match smoother {
                Some(smoother) => {
                    for i in 0..n {
                        smoother.smooth(x.row(i), out.row_mut(i));
                    }
                }
                None => {
                    let gcv = *lambda == SmoothingLambda::Gcv;
                    if let Some((smoothed, _)) =
                        search_lambda(x, grid, gcv, weights, false, true)?.best
                    {
                        out = smoothed;
                    }
                }
            },
            (Step::Emsc { .. }, State::Emsc(model)) => {
                for i in 0..n {
                    model.correct(x.row(i), out.row_mut(i));
                }
            }
            (
                Step::Rnv {
                    percentile,
                    epsilon,
                },
                _,
            ) => {
                // (PATworks warns at exactly 0, where rounding decides for a
                // constant spectrum; here also at that rounding.)
                let mut zero = Vec::new();
                for i in 0..n {
                    let spread = rnv(x.row(i), *percentile, *epsilon, out.row_mut(i));
                    if near_zero(spread, x.row(i), 1.0) {
                        zero.push(i);
                    }
                }
                self.warn(zero, "the lower-tail spread is zero in {}; epsilon is added to it, which makes very large values", "ZeroRobustSpread");
            }
            (Step::RubberbandBaseline, _) => {
                for i in 0..n {
                    let baseline = rubberband(x.row(i));
                    for ((o, v), b) in out.row_mut(i).iter_mut().zip(x.row(i)).zip(&baseline) {
                        *o = v - b;
                    }
                }
            }
            (
                Step::HampelFilter {
                    window,
                    threshold,
                    min_deviation,
                },
                _,
            ) => {
                for i in 0..n {
                    hampel(
                        x.row(i),
                        *window,
                        *threshold,
                        *min_deviation,
                        out.row_mut(i),
                    );
                }
            }
            (
                Step::BandNormalizer {
                    area,
                    baseline_correction,
                    ..
                },
                State::Band {
                    indices,
                    coordinates,
                },
            ) => {
                let k = indices.len();
                let fraction: Vec<f64> = match coordinates {
                    Some(c) if c[k - 1] != c[0] => {
                        c.iter().map(|v| (v - c[0]) / (c[k - 1] - c[0])).collect()
                    }
                    _ => linspace(0.0, 1.0, k),
                };
                let mut band = vec![0.0; k];
                let mut zero = Vec::new();
                for i in 0..n {
                    let row = x.row(i);
                    for (b, j) in band.iter_mut().zip(indices) {
                        *b = row[*j];
                    }
                    if *baseline_correction {
                        let (first, last) = (band[0], band[k - 1]);
                        for (b, f) in band.iter_mut().zip(&fraction) {
                            *b -= first + (last - first) * f;
                        }
                    }
                    let (factor, span) = if !*area {
                        (band.iter().sum::<f64>() / k as f64, 1.0)
                    } else {
                        let c = coordinates.as_ref().unwrap();
                        let integral: f64 = (1..k)
                            .map(|t| (c[t] - c[t - 1]) * (band[t - 1] + band[t]) / 2.0)
                            .sum();
                        if k > 1 {
                            // A descending axis integrates over increasing values.
                            let span = c[k - 1] - c[0];
                            (integral * span.signum() * f64::from(span != 0.0), span)
                        } else {
                            (integral, 1.0)
                        }
                    };
                    let factor = if near_zero(factor, row, span) {
                        zero.push(i);
                        1.0
                    } else {
                        factor
                    };
                    for (o, v) in out.row_mut(i).iter_mut().zip(row) {
                        *o = v / factor;
                    }
                }
                self.warn(
                    zero,
                    "the band factor is zero in {}; not scaled there",
                    "ZeroBandFactor",
                );
            }
            (Step::PeakNormalizer { .. }, State::Peak(index)) => {
                let mut zero = Vec::new();
                for i in 0..n {
                    let row = x.row(i);
                    let factor = if near_zero(row[*index], row, 1.0) {
                        zero.push(i);
                        1.0
                    } else {
                        row[*index]
                    };
                    for (o, v) in out.row_mut(i).iter_mut().zip(row) {
                        *o = v / factor;
                    }
                }
                self.warn(
                    zero,
                    "the value at the point is zero in {}; not scaled there",
                    "ZeroPeakFactor",
                );
            }
            _ => unreachable!("step and fitted state disagree"),
        }
        Ok(out)
    }

    /// PATworks' warning `id` of the rows `rows`, if any: `{}` in `text` is
    /// their place.
    fn warn(&self, rows: Vec<usize>, text: &str, id: &str) {
        if !rows.is_empty() {
            let name = self.step.name();
            notes::say(
                &rows,
                &format!("{name}: {text}. (patworks:preprocessing:{id})"),
            );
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
        if self.step.is_batch5() {
            require_finite(x)?;
            return self.transform_batch5(x);
        }
        // ---- wave 7 scalers
        if let (Step::Scaler(s), State::Scaler(fit)) = (&self.step, &self.state) {
            return s.transform(fit, x);
        }
        // ---- end wave 7 scalers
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
                let operator = qr.min_norm_transposed(&[1.0, 0.0]);
                for i in 0..n {
                    let weighted: Vec<f64> =
                        x.row(i).iter().zip(weights).map(|(v, w)| v * w).collect();
                    let c = qr.solve(&weighted);
                    if undefined_slope(x.row(i), weights, c[0], &operator) {
                        out.row_mut(i).fill(f64::NAN);
                        continue;
                    }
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
                derivative_zeros(x, &mut out, kernel, *padding);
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
                        crate::sort::sort_f64(&mut buffer);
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
                    // The line passes through both ends. Rounding there would
                    // become a predictor when a later step scales it.
                    row[0] = 0.0;
                    row[p - 1] = 0.0;
                }
            }
            (Step::VectorNormalizer { l_norm }, _) => {
                for i in 0..n {
                    let row = out.row_mut(i);
                    let (peak, norm) = vector_norm(row, *l_norm);
                    row.iter_mut().for_each(|v| *v = *v / peak / norm);
                }
            }
            (Step::RangeNormalizer { use_min }, _) => {
                for i in 0..n {
                    let row = out.row_mut(i);
                    if *use_min && is_flat(row) {
                        row.fill(f64::NAN);
                        continue;
                    }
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
                if let Some((unit, limit)) = physical(*input) {
                    let mut rows = Vec::new();
                    for i in 0..n {
                        for v in x.row(i) {
                            let below = *v < 0.0 || (*v == 0.0 && *input != KubelkaMunk);
                            if below && rows.last() != Some(&i) {
                                rows.push(i);
                            }
                        }
                    }
                    self.warn(rows, &format!("{unit} {limit} in {{}}, which no spectrum has; what became of it means nothing"), "NonPhysicalInput");
                }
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

/// PATworks' `ConstantFeatures` of ParetoScaler, naming the variables: their
/// axis values, or counted from 0.
fn unscaled_text(variables: &[f64], axis: bool) -> String {
    let count = variables.len();
    let plural = if count == 1 { "" } else { "s" };
    let mut text = format!("ParetoScaler: the scale is zero for {count} variable{plural}, constant or almost so in the calibration rows and left unscaled");
    if !axis {
        text.push_str(" (counted from 0)");
    }
    for (k, v) in variables.iter().take(5).enumerate() {
        text.push_str(if k == 0 { ": " } else { ", " });
        text.push_str(&v.to_string());
    }
    if count > 5 {
        text.push_str(&format!(" and {} more", count - 5));
    }
    text.push_str(". (patworks:preprocessing:ConstantFeatures)");
    text
}

/// What a unit is called, and the values that PATworks' IntensityConverter
/// warns of; `None` for a unit that may have any value.
pub(crate) fn physical(unit: IntensityUnit) -> Option<(&'static str, &'static str)> {
    match unit {
        IntensityUnit::Transmittance => Some(("transmittance", "at or below 0")),
        IntensityUnit::Reflectance => Some(("reflectance", "at or below 0")),
        IntensityUnit::KubelkaMunk => Some(("Kubelka-Munk values", "below 0")),
        _ => None,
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

/// The factorisation of PATworks' `Solver`: "banded" is `chol`, "sparse"
/// an LU without a definiteness check (see [`crate::banded`]).
fn method(solver: Solver) -> Method {
    match solver {
        Solver::Banded => Method::Cholesky,
        Solver::Sparse => Method::Lu,
    }
}

/// WhittakerFilter's per-variable weights at fit (all 1 by default).
fn whittaker_weights(weights: &Option<Vec<f64>>, p: usize) -> Result<Vec<f64>> {
    match weights {
        None => Ok(vec![1.0; p]),
        Some(w) if w.len() != p => Err(Error::new(
            "patworks:preprocessing:InvalidWeights",
            "Weights must contain one value per feature.",
        )),
        Some(w) => Ok(w.clone()),
    }
}

/// The steps of porting batch 5 refuse NaN and infinite input, as every
/// PATworks transformer does (`patworks.internal.matrix`).
fn require_finite(x: &Mat) -> Result<()> {
    if x.is_finite() {
        Ok(())
    } else {
        Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Value must be finite.",
        ))
    }
}

/// PATworks `resolvePositionAxis` for steps that take positions (Start,
/// End, Point): the axis they read and whether the positions are axis
/// values. `own` is the step's Axis option, `data` the data's axis. With
/// "auto" and no axis, a position past the end (`> p`, 0-based) is an axis
/// value without an axis (`NoAxis`); an index axis `0..p` read from the data
/// keeps index rules, as PATworks does for its `1:p`.
fn position_axis<'a>(
    units: PositionUnits,
    own: Option<&'a [f64]>,
    data: Option<&'a [f64]>,
    p: usize,
    mismatch_id: &'static str,
    positions: &[f64],
) -> Result<(Option<&'a [f64]>, bool)> {
    let coordinates = match own {
        Some(a) if a.len() != p => {
            return Err(Error::new(
                mismatch_id,
                format!("Axis must contain one value per spectral variable ({p})."),
            ))
        }
        Some(a) => Some(a),
        None if units == PositionUnits::Index => None,
        None => data.filter(|a| a.len() == p && a.iter().all(|v| v.is_finite())),
    };
    let no_axis = |message: String| Error::new("patworks:preprocessing:NoAxis", message);
    match units {
        PositionUnits::Index => Ok((coordinates, false)),
        PositionUnits::Axis => match coordinates {
            None => Err(no_axis(format!(
                "PositionUnits=\"axis\" needs an axis with one value per variable ({p})."
            ))),
            some => Ok((some, true)),
        },
        PositionUnits::Auto => match coordinates {
            None => {
                if let Some(v) = positions.iter().find(|v| **v > p as f64) {
                    return Err(no_axis(format!(
                        "Position {v} exceeds the {p} variables, so it looks like an axis value, \
                         but the data has no axis. Give Axis, or set PositionUnits=\"index\"."
                    )));
                }
                Ok((None, false))
            }
            Some(a) if own.is_none() && a.iter().enumerate().all(|(j, v)| *v == j as f64) => {
                Ok((None, false))
            }
            some => Ok((some, true)),
        },
    }
}

/// PATworks `axisInterval`: the ascending indices of the variables whose
/// axis value lies in `[min(start, end), max(start, end)]` (either order,
/// either axis direction); an omitted limit is the first or last variable's
/// value. Limits off the axis raise `OutsideAxis`, an empty interval `empty_id`.
fn axis_interval(
    coordinates: &[f64],
    start: Option<f64>,
    end: Option<f64>,
    empty_id: &'static str,
) -> Result<Vec<usize>> {
    let low = match start {
        Some(v) => {
            axis_point(coordinates, v, "Start")?;
            v
        }
        None => coordinates[0],
    };
    let high = match end {
        Some(v) => {
            axis_point(coordinates, v, "End")?;
            v
        }
        None => coordinates[coordinates.len() - 1],
    };
    let (bottom, top) = (low.min(high), low.max(high));
    let slack = 4.0 * ulp(bottom.abs().max(top.abs()));
    let indices: Vec<usize> = (0..coordinates.len())
        .filter(|j| coordinates[*j] >= bottom - slack && coordinates[*j] <= top + slack)
        .collect();
    if indices.is_empty() {
        return Err(Error::new(
            empty_id,
            format!("No axis value lies between {bottom} and {top}; widen Start and End."),
        ));
    }
    Ok(indices)
}

/// BandNormalizer's index band (`resolveBandBounds`), 0-based: `start`
/// inclusive (default 0), `end` exclusive (default `p`; -1 stops before the
/// last variable; past the end means the end).
fn band_indices(start: Option<f64>, end: Option<f64>, p: usize) -> Result<Vec<usize>> {
    let invalid = |message: String| Error::new("patworks:preprocessing:InvalidBand", message);
    let whole = |v: f64| v >= 0.0 && v.fract() == 0.0;
    let first = match start {
        None => 0.0,
        Some(v) if !whole(v) => return Err(invalid("Use whole indices from 0, or End=-1.".into())),
        Some(v) => v,
    };
    let last = match end {
        None => p as f64,
        Some(-1.0) => p as f64 - 1.0,
        Some(v) if !whole(v) => return Err(invalid("Use whole indices from 0, or End=-1.".into())),
        Some(v) => {
            if first >= v {
                return Err(invalid(
                    "Start must precede the exclusive End boundary.".into(),
                ));
            }
            v
        }
    };
    let stop = last.min(p as f64);
    if first >= stop {
        return Err(invalid(format!(
            "The band (Start={first}) holds no variable of a {p}-variable spectrum."
        )));
    }
    Ok((first as usize..stop as usize).collect())
}

/// VectorNormalizer's divisor of a row as two factors, `(peak, norm)`. The
/// peak is 1 unless the sum of the powers overflows or vanishes, as for a high
/// `l_norm` and ordinary values (5000^100, 1e-4^100): then it is the largest
/// absolute value, and the norm is that of the row divided by it.
fn vector_norm(row: &[f64], l_norm: u32) -> (f64, f64) {
    let powers = |peak: f64| -> f64 {
        row.iter()
            .map(|v| (v / peak).abs().powi(l_norm as i32))
            .sum()
    };
    let root = |sum: f64| {
        if l_norm == 1 {
            sum
        } else {
            sum.powf(1.0 / l_norm as f64)
        }
    };
    let sum = powers(1.0);
    if sum.is_finite() && sum >= f64::MIN_POSITIVE {
        return (1.0, root(sum));
    }
    let peak = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let peak = if peak == 0.0 { 1.0 } else { peak };
    (peak, root(powers(peak)))
}

/// PATworks `nearZeroFactor`: a divisor at round-off level relative to its
/// spectrum, `|f| <= p * eps(max|x|) * |span|`.
pub(crate) fn near_zero(factor: f64, row: &[f64], span: f64) -> bool {
    let scale = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    factor.abs() <= row.len() as f64 * ulp(scale) * span.abs()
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
    crate::sort::sort_f64(&mut sorted);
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
            crate::sort::sort_f64(&mut column);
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

/// Where the filter `kernel` gives 0 for every spectrum, in exact arithmetic
/// (PATworks `derivativeZeros`): the output channels, and whether a constant
/// spectrum gives 0 everywhere.
///
/// An odd derivative vanishes where the padding reflects the spectrum about
/// the point at which it is evaluated: both ends with `mirror` and an odd
/// kernel, the last channel with `reflect` and an even one (which evaluates
/// half a channel to the right). A constant spectrum has no derivative, unless
/// the padding puts zeros beside it.
fn zeros_of(kernel: &[f64], padding: Padding, p: usize) -> (Vec<usize>, bool) {
    let tolerance = 1e-8 * kernel.iter().map(|h| h.abs()).sum::<f64>();
    let constants = padding != Padding::Constant && kernel.iter().sum::<f64>().abs() <= tolerance;
    let mirrored = kernel.iter().zip(kernel.iter().rev());
    let odd = mirrored.map(|(a, b)| (a + b).abs()).sum::<f64>() <= tolerance;
    let ends = match (padding, kernel.len() % 2) {
        (Padding::Mirror, 1) if odd => vec![0, p - 1],
        (Padding::Reflect, 0) if odd => vec![p - 1],
        _ => vec![],
    };
    (ends, constants)
}

/// Set what [`zeros_of`] names in `out`, the filtered rows of `x`, to exactly
/// 0. As a sum of products it is about 1e-17, which scaling each channel to
/// unit variance turns into a predictor, and SNV into a spectrum.
fn derivative_zeros(x: &Mat, out: &mut Mat, kernel: &[f64], padding: Padding) {
    let (ends, constants) = zeros_of(kernel, padding, x.cols);
    for i in 0..x.rows {
        let flat = constants && crate::snv::constant_to_rounding(x.row(i));
        let row = out.row_mut(i);
        if flat {
            row.fill(0.0);
        }
        ends.iter().for_each(|&j| row[j] = 0.0);
    }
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
    derivative_zeros(x, &mut out, h, padding);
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
                "EMSC" => r#","Interferences":[[1,2],[3,4]],"InterferentSamples":[1,2]"#,
                "WhittakerFilter" => r#","Lambda":"gcv","LambdaGrid":[10,1],"Weights":[1,0]"#,
                "BandNormalizer" => r#","Start":1,"End":-1,"Aggregation":"area","XAxis":[1,2]"#,
                "PeakNormalizer" => r#","Point":2,"PositionUnits":"index""#,
                "AsLS" => r#","Solver":"sparse","NJobs":2"#,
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
        for rowwise in [
            "AsLS",
            "ArPLS",
            "AirPLS",
            "WhittakerFilter",
            "RNV",
            "RubberbandBaseline",
            "HampelFilter",
            "BandNormalizer",
            "PeakNormalizer",
        ] {
            assert!(step(&format!(r#"{{"step":"{rowwise}"}}"#)).is_rowwise());
        }
        assert!(step(r#"{"step":"WhittakerFilter","Lambda":"cv"}"#).is_rowwise());
        assert!(
            !step(r#"{"step":"WhittakerFilter","Lambda":"cv","LambdaScope":"calibration"}"#)
                .is_rowwise()
        );
        assert!(!step(r#"{"step":"EMSC","Reference":[1,2,3]}"#).is_rowwise());
    }
}
