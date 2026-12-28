//! Orthogonal and interference-removal filters of `patworks.preprocessing`:
//! `OSC`, `OPLSFilter`, `DirectOrthogonalization` (learned from the
//! responses), `EPO` and `GLSW` (learned from nuisance spectra supplied with
//! the step). Each is fitted on calibration rows and then applied to any rows
//! of the same width; as pipeline steps they live in
//! [`crate::supervised_pipeline`], which refits them inside every training
//! fold with that fold's rows, responses and groups only.
//!
//! The extra inputs are PATworks' fit metadata, given here as step options
//! with PATworks' field names: `XExternal` (nuisance spectra, one per row),
//! `ExternalSampleIDs` (one label per `XExternal` row) and `XReference`
//! (GLSW paired mode). They are static: every fold of a cross-validation
//! sees them whole, as PATworks' `splitRowMetadata` keeps them whole, and they
//! never hold the rows being fitted. GLSW `Mode="grouped"` without
//! `XExternal` groups the fitted rows themselves by labels the caller passes
//! with the rows (PATworks' `SampleIDs`), sliced to the training rows of
//! each fold.
//!
//! The numerics follow the `.m` files line by line, with PATworks' pseudo-
//! inverse and least-squares cutoffs (`pseudoInverse.m`, `leastSquares.m`:
//! `eps * max(size) * s_max`), its relative zero-norm checks and its
//! rank rules for EPO and GLSW (`max(size) * eps(s_max)`). Departures, all
//! where PATworks' result depends on LAPACK's choice of arbitrary vectors:
//!
//! - Singular vectors of numerically zero singular values come back as zero
//!   columns from [`crate::svd`] where MATLAB returns an arbitrary orthonormal
//!   completion. `DirectOrthogonalization` with more components than the rank
//!   of the response-free residual therefore removes nothing along the extra
//!   directions (PATworks removes arbitrary directions); OPLS with `X'Y = 0`
//!   is refused (`ZeroNorm`).
//! - `OSC` `Method="fearn"` with more components than `min(n, p)` is refused
//!   (`TooManyComponents`); PATworks fits it and then fails in `transform`
//!   (an index beyond its weights).

use std::rc::Rc;

use crate::error::{Error, Result};
use crate::json::Value;
use crate::matrix::{dot, norm, Mat};
use crate::pca::{decompose, Route};
use crate::preprocess::portable::Stage;
use crate::svd::svd_econ;

/// The filters' PATworks class names.
pub const FILTER_NAMES: &[&str] = &[
    "OSC",
    "OPLSFilter",
    "EPO",
    "GLSW",
    "DirectOrthogonalization",
];

const ZERO_NORM: &str = "patworks:preprocessing:ZeroNorm";
const SAMPLE_IDS_SIZE: &str = "patworks:preprocessing:SampleIDsSize";
const EXTERNAL_WIDTH: &str = "patworks:preprocessing:ExternalWidth";
const TOO_MANY: &str = "patworks:preprocessing:TooManyComponents";

fn option_error(message: impl Into<String>) -> Error {
    Error::new("patworks:preprocessing:InvalidOption", message)
}

/// The filter a step object names (`step`, `op` or `kind`; any case, with or
/// without `patworks.preprocessing.`), if it names one.
pub fn filter_name(value: &Value) -> Option<&'static str> {
    let raw = ["step", "op", "kind"]
        .iter()
        .find_map(|k| value.get_ci(k).and_then(Value::as_str))?;
    let name = raw.strip_prefix("patworks.preprocessing.").unwrap_or(raw);
    FILTER_NAMES
        .iter()
        .find(|n| n.eq_ignore_ascii_case(name))
        .copied()
}

/// A group label of an external row: PATworks' numeric or string IDs.
#[derive(Clone, Debug, PartialEq)]
pub enum Label {
    /// `null` (MATLAB `NaN` or `<missing>`).
    Missing,
    Number(f64),
    Text(String),
}

impl Label {
    fn to_json(&self) -> Value {
        match self {
            Label::Missing => Value::Null,
            Label::Number(x) => Value::Number(*x),
            Label::Text(s) => Value::String(s.clone()),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum OscMethod {
    Wold,
    Sjoblom,
    Fearn,
}

impl OscMethod {
    pub fn name(self) -> &'static str {
        match self {
            OscMethod::Wold => "wold",
            OscMethod::Sjoblom => "sjoblom",
            OscMethod::Fearn => "fearn",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum GlswMode {
    Single,
    Paired,
    Grouped,
}

impl GlswMode {
    pub fn name(self) -> &'static str {
        match self {
            GlswMode::Single => "single",
            GlswMode::Paired => "paired",
            GlswMode::Grouped => "grouped",
        }
    }
}

/// GLSW's options and nuisance inputs.
#[derive(Clone, Debug, PartialEq)]
pub struct Glsw {
    pub alpha: f64,
    pub mode: GlswMode,
    /// `Normalization="relative"` (variances over the largest), else
    /// `"covariance"`.
    pub relative: bool,
    pub center: bool,
    /// Most directions used; `None` is PATworks' `Inf` (all).
    pub components: Option<usize>,
    pub apply_mean: bool,
    pub external: Option<Rc<Mat>>,
    pub external_ids: Option<Vec<Label>>,
    pub reference: Option<Rc<Mat>>,
}

/// One of the five filters with its options.
#[derive(Clone, Debug, PartialEq)]
pub enum Filter {
    Osc {
        components: usize,
        method: OscMethod,
        max_iterations: usize,
        tolerance: f64,
    },
    Opls {
        components: usize,
    },
    Direct {
        components: usize,
    },
    Epo {
        components: usize,
        external: Option<Rc<Mat>>,
        external_ids: Option<Vec<Label>>,
    },
    Glsw(Glsw),
}

// ------------------------------------------------------------------ options

struct Reader<'a> {
    value: &'a Value,
    step: &'static str,
    /// Nuisance matrices passed beside the JSON (`{"$matrix": k}` is the
    /// k-th), so that large spectra never travel as JSON numbers.
    matrices: &'a [Rc<Mat>],
}

/// `a, b, c` with each item between `quote`s (a plain loop: `join` would
/// add its own generic code to the start module, which parses these steps).
fn listed(items: &[&str], quote: &str) -> String {
    let mut out = String::new();
    for (k, item) in items.iter().enumerate() {
        if k > 0 {
            out.push_str(", ");
        }
        out.push_str(quote);
        out.push_str(item);
        out.push_str(quote);
    }
    out
}

impl Reader<'_> {
    fn get(&self, key: &str) -> Option<&Value> {
        self.value.get_ci(key).filter(|v| !matches!(v, Value::Null))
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
                    listed(keys, "")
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

    /// `mustBeInteger, mustBePositive` (and finite).
    fn count(&self, key: &str, default: usize) -> Result<usize> {
        let value = self.number(key, default as f64)?;
        if value.fract() != 0.0 || !(1.0..=1e9).contains(&value) {
            return Err(option_error(format!(
                "{}: {key} must be a positive whole number; got {value}.",
                self.step
            )));
        }
        Ok(value as usize)
    }

    fn flag(&self, key: &str, default: bool) -> Result<bool> {
        match self.get(key) {
            None => Ok(default),
            Some(v) => v.as_bool().ok_or_else(|| {
                option_error(format!(
                    "{}: {key} must be true or false (logical).",
                    self.step
                ))
            }),
        }
    }

    /// `mustBeMember`, case sensitive as in PATworks.
    fn member(&self, key: &str, default: &str, allowed: &[&'static str]) -> Result<&'static str> {
        let text = match self.get(key) {
            None => default,
            Some(v) => v
                .as_str()
                .ok_or_else(|| option_error(format!("{}: {key} must be text.", self.step)))?,
        };
        allowed
            .iter()
            .find(|a| **a == text)
            .copied()
            .ok_or_else(|| {
                option_error(format!(
                    "{}: {key} must be one of {}; got \"{text}\".",
                    self.step,
                    listed(allowed, "\"")
                ))
            })
    }

    /// A matrix of finite numbers: rows of equal length, or one flat row;
    /// or `{"$matrix": k}`, the k-th matrix passed beside the JSON.
    /// `[]` is a 0 x 0 matrix (given, but empty).
    fn matrix(&self, key: &str) -> Result<Option<Rc<Mat>>> {
        let Some(v) = self.get(key) else {
            return Ok(None);
        };
        let bad = || {
            option_error(format!(
                "{}: {key} must be a matrix of finite numbers (rows of equal length).",
                self.step
            ))
        };
        if let Some(slot) = v.get_ci("$matrix") {
            let k = slot
                .as_f64()
                .filter(|k| k.fract() == 0.0 && *k >= 0.0)
                .ok_or_else(bad)? as usize;
            let shared = self.matrices.get(k).ok_or_else(|| {
                option_error(format!(
                    "{}: {key} names nuisance matrix {k}, which was not passed.",
                    self.step
                ))
            })?;
            if shared.data.iter().any(|x| !x.is_finite()) {
                return Err(bad());
            }
            return Ok(Some(Rc::clone(shared)));
        }
        let items = v.as_array().ok_or_else(bad)?;
        let (rows, cols, data) = if items.iter().all(|x| matches!(x, Value::Number(_))) {
            if items.is_empty() {
                (0, 0, Vec::new())
            } else {
                let row = v.as_f64_vec().ok_or_else(bad)?;
                (1, row.len(), row)
            }
        } else if items.iter().all(|x| matches!(x, Value::Array(_))) {
            v.as_rows().ok_or_else(bad)?
        } else {
            return Err(bad());
        };
        if data.iter().any(|x| !x.is_finite()) {
            return Err(bad());
        }
        Mat::new(rows, cols, data)
            .map(|m| Some(Rc::new(m)))
            .map_err(|_| bad())
    }

    /// GLSW's nuisance blocks go through `patworks.internal.matrix`, whose
    /// arguments block has `mustBeNonempty`: given but empty is refused.
    fn nonempty_matrix(&self, key: &str) -> Result<Option<Rc<Mat>>> {
        let m = self.matrix(key)?;
        if m.as_ref().is_some_and(|m| m.rows == 0 || m.cols == 0) {
            return Err(option_error(format!(
                "{}: {key} must be nonempty (mustBeNonempty).",
                self.step
            )));
        }
        Ok(m)
    }

    /// One label per row: numbers, text or null (missing). A single value
    /// is one label.
    fn labels(&self, key: &str) -> Result<Option<Vec<Label>>> {
        let Some(v) = self.get(key) else {
            return Ok(None);
        };
        let one = |x: &Value| match x {
            Value::Null => Ok(Label::Missing),
            Value::Number(n) if n.is_finite() => Ok(Label::Number(*n)),
            Value::String(s) => Ok(Label::Text(s.clone())),
            _ => Err(option_error(format!(
                "{}: {key} must hold one label (a number or text) per external row.",
                self.step
            ))),
        };
        let labels = match v {
            Value::Array(items) => items.iter().map(one).collect::<Result<Vec<_>>>()?,
            other => vec![one(other)?],
        };
        // PATworks: an empty ExternalSampleIDs is "not given".
        Ok(if labels.is_empty() {
            None
        } else {
            Some(labels)
        })
    }
}

fn matrix_json(m: &Option<Rc<Mat>>) -> Value {
    match m {
        None => Value::Null,
        Some(m) => Value::Array(
            (0..m.rows)
                .map(|i| Value::Array(m.row(i).iter().map(|v| Value::Number(*v)).collect()))
                .collect(),
        ),
    }
}

fn labels_json(labels: &Option<Vec<Label>>) -> Value {
    labels.as_ref().map_or(Value::Null, |l| {
        Value::Array(l.iter().map(Label::to_json).collect())
    })
}

impl Filter {
    /// Parse a step object naming one of [`FILTER_NAMES`], with PATworks'
    /// option names (any case) and its fit metadata `XExternal`,
    /// `ExternalSampleIDs` and `XReference` as options.
    pub fn from_json(value: &Value) -> Result<Filter> {
        Filter::from_json_with(value, &[])
    }

    /// [`Filter::from_json`] with nuisance matrices passed beside the JSON:
    /// an option `{"$matrix": k}` is `matrices[k]`, shared with every other
    /// filter that names it.
    pub fn from_json_with(value: &Value, matrices: &[Rc<Mat>]) -> Result<Filter> {
        let step =
            filter_name(value).ok_or_else(|| option_error("Not an orthogonal filter step."))?;
        let r = Reader {
            value,
            step,
            matrices,
        };
        match step {
            "OSC" => {
                r.only(&["NumComponents", "Method", "MaxIterations", "Tolerance"])?;
                let method = match r.member("Method", "wold", &["wold", "sjoblom", "fearn"])? {
                    "wold" => OscMethod::Wold,
                    "sjoblom" => OscMethod::Sjoblom,
                    _ => OscMethod::Fearn,
                };
                let tolerance = r.number("Tolerance", 1e-6)?;
                if tolerance < 0.0 {
                    return Err(option_error(format!(
                        "OSC: Tolerance must be at least 0; got {tolerance}."
                    )));
                }
                Ok(Filter::Osc {
                    components: r.count("NumComponents", 2)?,
                    method,
                    max_iterations: r.count("MaxIterations", 500)?,
                    tolerance,
                })
            }
            "OPLSFilter" => {
                r.only(&["NumComponents"])?;
                Ok(Filter::Opls {
                    components: r.count("NumComponents", 1)?,
                })
            }
            "DirectOrthogonalization" => {
                r.only(&["NumComponents"])?;
                Ok(Filter::Direct {
                    components: r.count("NumComponents", 1)?,
                })
            }
            "EPO" => {
                r.only(&["NumComponents", "XExternal", "ExternalSampleIDs"])?;
                Ok(Filter::Epo {
                    components: r.count("NumComponents", 2)?,
                    external: r.matrix("XExternal")?,
                    external_ids: r.labels("ExternalSampleIDs")?,
                })
            }
            _ => {
                r.only(&[
                    "Alpha",
                    "Mode",
                    "Normalization",
                    "Center",
                    "NumComponents",
                    "ApplyMean",
                    "XExternal",
                    "ExternalSampleIDs",
                    "XReference",
                ])?;
                let alpha = r.number("Alpha", 0.02)?;
                if alpha <= 0.0 {
                    return Err(option_error(format!(
                        "GLSW: Alpha must be positive; got {alpha}."
                    )));
                }
                let mode = match r.member("Mode", "single", &["single", "paired", "grouped"])? {
                    "single" => GlswMode::Single,
                    "paired" => GlswMode::Paired,
                    _ => GlswMode::Grouped,
                };
                let relative =
                    r.member("Normalization", "relative", &["relative", "covariance"])?
                        == "relative";
                // NumComponents: positive, a whole number or Inf (null or
                // absent here, since JSON has no Inf).
                let components = match r.get("NumComponents") {
                    None => None,
                    Some(v) => {
                        let x = v
                            .as_f64()
                            .ok_or_else(|| option_error("GLSW: NumComponents must be a number."))?;
                        if x.is_nan() || x <= 0.0 {
                            return Err(option_error(format!(
                                "GLSW: NumComponents must be positive; got {x}."
                            )));
                        }
                        if x.is_infinite() {
                            None
                        } else if x.fract() != 0.0 {
                            return Err(Error::new(
                                "patworks:preprocessing:InvalidComponents",
                                "NumComponents must be a positive integer or Inf.",
                            ));
                        } else {
                            Some(x.min(1e9) as usize)
                        }
                    }
                };
                let apply_mean = r.flag("ApplyMean", false)?;
                if apply_mean && mode != GlswMode::Paired {
                    return Err(Error::new(
                        "patworks:preprocessing:MeanCorrectionMode",
                        "ApplyMean is available only for explicitly paired target/reference standards.",
                    ));
                }
                Ok(Filter::Glsw(Glsw {
                    alpha,
                    mode,
                    relative,
                    center: r.flag("Center", true)?,
                    components,
                    apply_mean,
                    external: r.nonempty_matrix("XExternal")?,
                    external_ids: r.labels("ExternalSampleIDs")?,
                    reference: r.nonempty_matrix("XReference")?,
                }))
            }
        }
    }

    /// PATworks' class name.
    pub fn name(&self) -> &'static str {
        match self {
            Filter::Osc { .. } => "OSC",
            Filter::Opls { .. } => "OPLSFilter",
            Filter::Direct { .. } => "DirectOrthogonalization",
            Filter::Epo { .. } => "EPO",
            Filter::Glsw(_) => "GLSW",
        }
    }

    /// Whether `fit` needs the calibration responses.
    pub fn uses_response(&self) -> bool {
        matches!(
            self,
            Filter::Osc { .. } | Filter::Opls { .. } | Filter::Direct { .. }
        )
    }

    /// Every option resolved, as a recipe records it (`NumComponents: null`
    /// is GLSW's Inf; absent nuisance inputs are null).
    pub fn to_json(&self) -> Value {
        let s = |t: &str| Value::String(t.to_string());
        let n = |v: f64| Value::Number(v);
        let mut m: Vec<(&str, Value)> = vec![("step", s(self.name()))];
        match self {
            Filter::Osc {
                components,
                method,
                max_iterations,
                tolerance,
            } => {
                m.push(("NumComponents", n(*components as f64)));
                m.push(("Method", s(method.name())));
                m.push(("MaxIterations", n(*max_iterations as f64)));
                m.push(("Tolerance", n(*tolerance)));
            }
            Filter::Opls { components } | Filter::Direct { components } => {
                m.push(("NumComponents", n(*components as f64)));
            }
            Filter::Epo {
                components,
                external,
                external_ids,
            } => {
                m.push(("NumComponents", n(*components as f64)));
                m.push(("XExternal", matrix_json(external)));
                m.push(("ExternalSampleIDs", labels_json(external_ids)));
            }
            Filter::Glsw(g) => {
                m.push(("Alpha", n(g.alpha)));
                m.push(("Mode", s(g.mode.name())));
                m.push((
                    "Normalization",
                    s(if g.relative { "relative" } else { "covariance" }),
                ));
                m.push(("Center", Value::Bool(g.center)));
                m.push((
                    "NumComponents",
                    g.components.map_or(Value::Null, |c| n(c as f64)),
                ));
                m.push(("ApplyMean", Value::Bool(g.apply_mean)));
                m.push(("XExternal", matrix_json(&g.external)));
                m.push(("ExternalSampleIDs", labels_json(&g.external_ids)));
                m.push(("XReference", matrix_json(&g.reference)));
            }
        }
        Value::Object(m.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }

    /// Whether the step brings nuisance spectra (`XExternal`, `XReference`).
    pub fn has_nuisance_spectra(&self) -> bool {
        match self {
            Filter::Epo { external, .. } => external.is_some(),
            Filter::Glsw(g) => g.external.is_some() || g.reference.is_some(),
            _ => false,
        }
    }

    /// Keep the columns `positions` of the nuisance matrices that are
    /// `width` wide: a selection of `width` input variables before this
    /// step (PATworks' `Selector.transformMetadata` cuts `XExternal`, and
    /// the port also `XReference`, so paired GLSW works after a selection).
    pub fn select_columns(&mut self, width: usize, positions: &[usize]) {
        let cut = |m: &mut Option<Rc<Mat>>| {
            if let Some(x) = m {
                if x.cols == width && x.rows > 0 {
                    let mut data = Vec::with_capacity(x.rows * positions.len());
                    for i in 0..x.rows {
                        let row = x.row(i);
                        data.extend(positions.iter().map(|&j| row[j]));
                    }
                    *x = Rc::new(Mat {
                        rows: x.rows,
                        cols: positions.len(),
                        data,
                    });
                }
            }
        };
        match self {
            Filter::Epo { external, .. } => cut(external),
            Filter::Glsw(g) => {
                cut(&mut g.external);
                cut(&mut g.reference);
            }
            _ => {}
        }
    }

    /// Fit on calibration rows `x`. `y` (rows x responses) is needed by OSC,
    /// OPLSFilter and DirectOrthogonalization; `groups` (one group code per
    /// row of `x`) by GLSW `Mode="grouped"` without `XExternal`.
    pub fn fit(&self, x: &Mat, y: Option<&Mat>, groups: Option<&[usize]>) -> Result<FittedFilter> {
        if let Some(g) = groups {
            if g.len() != x.rows {
                return Err(Error::new(
                    SAMPLE_IDS_SIZE,
                    "SampleIDs must contain one identifier per calibration row.",
                ));
            }
        }
        match self {
            Filter::Osc {
                components,
                method,
                max_iterations,
                tolerance,
            } => fit_osc(
                x,
                response(x, y)?,
                *components,
                *method,
                *max_iterations,
                *tolerance,
            ),
            Filter::Opls { components } => fit_opls(x, response(x, y)?, *components),
            Filter::Direct { components } => fit_direct(x, response(x, y)?, *components),
            Filter::Epo {
                components,
                external,
                external_ids,
            } => fit_epo(x, *components, external.as_deref(), external_ids.as_deref()),
            Filter::Glsw(g) => fit_glsw(x, g, groups),
        }
    }
}

// ------------------------------------------------------------------ fitted

/// A warning PATworks raises with `warning(id, ...)`.
#[derive(Clone, Debug, PartialEq)]
pub struct Warning {
    pub id: &'static str,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq)]
enum Apply {
    /// About the mean: `t = Xc w_k; Xc -= t p_k'` for each component in turn.
    Sequential,
    /// About the mean: `Xc - (Xc W) P'`.
    Simultaneous,
    /// `X (- Offset) + ((X B) .* (a' - 1)) B'` (GLSW, not centred).
    Shrink { apply_mean: bool },
}

/// A fitted filter, with the properties PATworks exposes.
#[derive(Clone, Debug, PartialEq)]
pub struct FittedFilter {
    pub kind: &'static str,
    /// Width of the rows it was fitted on.
    pub columns: usize,
    /// `MeanX` (empty for GLSW).
    pub mean_x: Vec<f64>,
    /// `MeanY` (OSC, OPLSFilter, DirectOrthogonalization).
    pub mean_y: Vec<f64>,
    /// Columns of the weights: OSC `Weights`, OPLS `XWeightsOrth`, DO
    /// `XWeightsOrth`, EPO `VExternal`, GLSW `Basis`.
    pub weights: Vec<Vec<f64>>,
    /// Columns of the loadings (OSC `Loadings`, OPLS and DO `XLoadingsOrth`;
    /// EPO and GLSW: the weights again).
    pub loadings: Vec<Vec<f64>>,
    /// Calibration scores of the removed components (OSC `Scores`, OPLS and
    /// DO `XScoresOrth`).
    pub scores: Vec<Vec<f64>>,
    /// OPLS: the predictive `XWeights`, `XLoadings`, `XScores` of each step.
    pub predictive_weights: Vec<Vec<f64>>,
    pub predictive_loadings: Vec<Vec<f64>>,
    pub predictive_scores: Vec<Vec<f64>>,
    /// OSC `NumIterations` (Fearn: 1 per component) and whether each
    /// iterative component met the tolerance.
    pub num_iterations: Vec<usize>,
    pub converged: Vec<bool>,
    /// `RetainedVarianceRatio` (OSC, OPLSFilter, DirectOrthogonalization).
    pub retained_variance_ratio: Option<f64>,
    /// GLSW `Eigenvalues`, `Attenuations`, `Offset`, `NumNuisanceRows`.
    pub eigenvalues: Vec<f64>,
    pub attenuations: Vec<f64>,
    pub offset: Vec<f64>,
    pub num_nuisance_rows: usize,
    pub warnings: Vec<Warning>,
    apply: Apply,
}

impl FittedFilter {
    fn new(kind: &'static str, columns: usize, apply: Apply) -> FittedFilter {
        FittedFilter {
            kind,
            columns,
            mean_x: Vec::new(),
            mean_y: Vec::new(),
            weights: Vec::new(),
            loadings: Vec::new(),
            scores: Vec::new(),
            predictive_weights: Vec::new(),
            predictive_loadings: Vec::new(),
            predictive_scores: Vec::new(),
            num_iterations: Vec::new(),
            converged: Vec::new(),
            retained_variance_ratio: None,
            eigenvalues: Vec::new(),
            attenuations: Vec::new(),
            offset: Vec::new(),
            num_nuisance_rows: 0,
            warnings: Vec::new(),
            apply,
        }
    }

    /// Apply the filter to rows of the fitted width.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        if x.cols != self.columns {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!("Expected {} variables, received {}.", self.columns, x.cols),
            ));
        }
        let mut out = x.clone();
        match &self.apply {
            Apply::Sequential | Apply::Simultaneous => {
                let sequential = self.apply == Apply::Sequential;
                for i in 0..out.rows {
                    let row = out.row_mut(i);
                    for (v, m) in row.iter_mut().zip(&self.mean_x) {
                        *v -= m;
                    }
                    if sequential {
                        for (w, p) in self.weights.iter().zip(&self.loadings) {
                            let t = dot(row, w);
                            for (v, pj) in row.iter_mut().zip(p) {
                                *v -= t * pj;
                            }
                        }
                    } else {
                        let t: Vec<f64> = self.weights.iter().map(|w| dot(row, w)).collect();
                        for (tk, p) in t.iter().zip(&self.loadings) {
                            for (v, pj) in row.iter_mut().zip(p) {
                                *v -= tk * pj;
                            }
                        }
                    }
                    for (v, m) in row.iter_mut().zip(&self.mean_x) {
                        *v += m;
                    }
                }
            }
            Apply::Shrink { apply_mean } => {
                for i in 0..out.rows {
                    let row = out.row_mut(i);
                    if *apply_mean {
                        for (v, o) in row.iter_mut().zip(&self.offset) {
                            *v -= o;
                        }
                    }
                    let t: Vec<f64> = self
                        .weights
                        .iter()
                        .zip(&self.attenuations)
                        .map(|(b, a)| dot(row, b) * (a - 1.0))
                        .collect();
                    for (tk, b) in t.iter().zip(&self.weights) {
                        for (v, bj) in row.iter_mut().zip(b) {
                            *v += tk * bj;
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    /// The filter as one stage of an exported model.
    pub fn portable_stage(&self) -> Result<Stage> {
        let joined = |columns: &[Vec<f64>]| columns.concat();
        let (mean, loadings, sequential, restore) = match &self.apply {
            Apply::Sequential => (self.mean_x.clone(), joined(&self.loadings), true, true),
            Apply::Simultaneous => (self.mean_x.clone(), joined(&self.loadings), false, true),
            Apply::Shrink { apply_mean } => {
                let mean = if *apply_mean {
                    self.offset.clone()
                } else {
                    vec![0.0; self.columns]
                };
                let taken = self.weights.iter().zip(&self.attenuations);
                let loadings = taken
                    .flat_map(|(b, a)| b.iter().map(move |v| v * (1.0 - a)))
                    .collect();
                (mean, loadings, false, false)
            }
        };
        Stage::Filter {
            mean,
            weights: joined(&self.weights),
            loadings,
            sequential,
            restore,
        }
        .checked()
    }

    /// `RemovedVarianceRatio`.
    pub fn removed_variance_ratio(&self) -> Option<f64> {
        self.retained_variance_ratio.map(|r| 1.0 - r)
    }

    /// The fitted properties as JSON; `full` adds the calibration scores
    /// and the means (n- and p-long vectors) for checks.
    pub fn to_json(&self, full: bool) -> Value {
        let nums = |v: &[f64]| Value::Array(v.iter().map(|x| Value::Number(*x)).collect());
        // p x k matrices as rows (variables) of k values, as MATLAB shows them.
        let cols = |c: &[Vec<f64>], len: usize| {
            Value::Array(
                (0..len)
                    .map(|i| Value::Array(c.iter().map(|col| Value::Number(col[i])).collect()))
                    .collect(),
            )
        };
        let opt = |x: Option<f64>| x.map_or(Value::Null, Value::Number);
        let mut m: Vec<(&str, Value)> = vec![
            ("kind", Value::String(self.kind.to_string())),
            ("numRemoved", Value::Number(self.weights.len() as f64)),
            ("retainedVarianceRatio", opt(self.retained_variance_ratio)),
            ("removedVarianceRatio", opt(self.removed_variance_ratio())),
            (
                "numIterations",
                Value::Array(
                    self.num_iterations
                        .iter()
                        .map(|k| Value::Number(*k as f64))
                        .collect(),
                ),
            ),
            (
                "converged",
                Value::Array(self.converged.iter().map(|b| Value::Bool(*b)).collect()),
            ),
            ("weights", cols(&self.weights, self.columns)),
            ("loadings", cols(&self.loadings, self.columns)),
            ("eigenvalues", nums(&self.eigenvalues)),
            ("attenuations", nums(&self.attenuations)),
            ("offset", nums(&self.offset)),
            (
                "numNuisanceRows",
                Value::Number(self.num_nuisance_rows as f64),
            ),
            (
                "warnings",
                Value::Array(
                    self.warnings
                        .iter()
                        .map(|w| {
                            Value::Object(vec![
                                ("id".to_string(), Value::String(w.id.to_string())),
                                ("message".to_string(), Value::String(w.message.clone())),
                            ])
                        })
                        .collect(),
                ),
            ),
        ];
        if full {
            let n = self.scores.first().map_or(0, Vec::len);
            m.push(("meanX", nums(&self.mean_x)));
            m.push(("meanY", nums(&self.mean_y)));
            m.push(("scores", cols(&self.scores, n)));
            m.push((
                "predictiveWeights",
                cols(&self.predictive_weights, self.columns),
            ));
            m.push((
                "predictiveLoadings",
                cols(&self.predictive_loadings, self.columns),
            ));
            let n = self.predictive_scores.first().map_or(0, Vec::len);
            m.push(("predictiveScores", cols(&self.predictive_scores, n)));
        }
        Value::Object(m.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }
}

// ------------------------------------------------------------------ numerics

/// MATLAB `eps(x)`: the spacing of doubles at |x| (`eps(0)` is the smallest
/// subnormal).
fn matlab_eps(x: f64) -> f64 {
    let bits = x.abs().to_bits();
    let exponent = (bits >> 52) & 0x7ff;
    if exponent == 0 {
        f64::from_bits(1)
    } else if exponent > 52 {
        f64::from_bits((exponent - 52) << 52)
    } else {
        f64::from_bits(1u64 << (exponent - 1))
    }
}

fn center(x: &Mat) -> (Vec<f64>, Mat) {
    let mean = x.column_means();
    let mut c = x.clone();
    for i in 0..c.rows {
        for (v, m) in c.row_mut(i).iter_mut().zip(&mean) {
            *v -= m;
        }
    }
    (mean, c)
}

fn sum_squares(x: &Mat) -> f64 {
    dot(&x.data, &x.data)
}

/// `X w` (n values).
fn times(x: &Mat, w: &[f64]) -> Vec<f64> {
    (0..x.rows).map(|i| dot(x.row(i), w)).collect()
}

/// `X' t` (p values).
fn times_t(x: &Mat, t: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; x.cols];
    for (i, ti) in t.iter().enumerate() {
        for (o, v) in out.iter_mut().zip(x.row(i)) {
            *o += ti * v;
        }
    }
    out
}

/// `X -= t p'`.
fn deflate(x: &mut Mat, t: &[f64], p: &[f64]) {
    for (i, ti) in t.iter().enumerate() {
        for (v, pj) in x.row_mut(i).iter_mut().zip(p) {
            *v -= ti * pj;
        }
    }
}

/// `A B` for row-major matrices.
fn matmul(a: &Mat, b: &Mat) -> Mat {
    let mut out = Mat::zeros(a.rows, b.cols);
    for i in 0..a.rows {
        let row = out.row_mut(i);
        for (k, aik) in a.row(i).iter().enumerate() {
            if *aik != 0.0 {
                for (o, bkj) in row.iter_mut().zip(b.row(k)) {
                    *o += aik * bkj;
                }
            }
        }
    }
    out
}

fn transpose(a: &Mat) -> Mat {
    let mut out = Mat::zeros(a.cols, a.rows);
    for i in 0..a.rows {
        for (j, v) in a.row(i).iter().enumerate() {
            out.data[j * a.rows + i] = *v;
        }
    }
    out
}

/// `pseudoInverse.m`: SciPy pinv's default cutoff `eps * max(size) * s_max`.
fn pinv(a: &Mat) -> Mat {
    let svd = svd_econ(a);
    let s_max = svd.s.first().copied().unwrap_or(0.0);
    let tolerance = f64::EPSILON * a.rows.max(a.cols) as f64 * s_max;
    let mut out = Mat::zeros(a.cols, a.rows);
    for (k, s) in svd.s.iter().enumerate() {
        if *s > tolerance {
            for i in 0..a.cols {
                let vik = svd.v.get(i, k) / s;
                if vik != 0.0 {
                    for (o, u) in out.row_mut(i).iter_mut().zip(0..a.rows) {
                        *o += vik * svd.u.get(u, k);
                    }
                }
            }
        }
    }
    out
}

fn columns_of(m: &Mat, count: usize) -> Vec<Vec<f64>> {
    (0..count).map(|k| m.column(k)).collect()
}

/// The leading `count` right singular vectors of `a` (columns) and their
/// singular values. A few of a large matrix come from PCA's fast routes
/// (`pca::decompose` with `Route::Auto`: block Lanczos or the cross-product
/// route, each only when its error bound holds); everything else from the
/// exact Jacobi SVD, as PATworks' `svd(A, 'econ')`.
fn leading(a: &Mat, count: usize) -> (Vec<Vec<f64>>, Vec<f64>) {
    let d = decompose(a, count, Route::Auto);
    (columns_of(&d.v, count), d.s)
}

/// `decomposition/+internal/response.m`.
fn response<'a>(x: &Mat, y: Option<&'a Mat>) -> Result<&'a Mat> {
    let y = match y {
        Some(y) if y.rows > 0 && y.cols > 0 => y,
        _ => {
            return Err(Error::new(
                "patworks:preprocessing:MissingResponse",
                "This projection requires calibration responses Y.",
            ))
        }
    };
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

/// OSC's `requireNonzero`: score sums of squares against `1e-12 * total`,
/// weight norms against the absolute `1e-8` (`total = 1e4`).
fn require_nonzero(value: f64, label: &str, total: f64) -> Result<()> {
    if value.abs() <= 1e-12 * total {
        return Err(Error::new(
            ZERO_NORM,
            format!("{label} has zero or near-zero norm."),
        ));
    }
    Ok(())
}

/// `Y (pinv(Y) t)`: the part of `t` in the column space of `Y`.
fn y_part(y: &Mat, y_inverse: &Mat, t: &[f64]) -> Vec<f64> {
    let z = times(y_inverse, t);
    times(y, &z)
}

fn fit_osc(
    x: &Mat,
    y: &Mat,
    components: usize,
    method: OscMethod,
    max_iterations: usize,
    tolerance: f64,
) -> Result<FittedFilter> {
    let (mean_x, xc) = center(x);
    let (mean_y, yc) = center(y);
    let total = sum_squares(&xc);
    let mut fitted = FittedFilter::new("OSC", x.cols, Apply::Sequential);
    fitted.mean_x = mean_x;
    fitted.mean_y = mean_y;
    let residual = if method == OscMethod::Fearn {
        fearn(
            &xc,
            &even_units(&yc, &fitted.mean_y),
            components,
            &mut fitted,
        )?
    } else {
        iterative(
            &xc,
            &yc,
            components,
            method == OscMethod::Wold,
            max_iterations,
            tolerance,
            &mut fitted,
        )?
    };
    fitted.retained_variance_ratio = Some(sum_squares(&residual) / total);
    Ok(fitted)
}

#[allow(clippy::too_many_arguments)]
fn iterative(
    x: &Mat,
    y: &Mat,
    components: usize,
    wold: bool,
    max_iterations: usize,
    tolerance: f64,
    fitted: &mut FittedFilter,
) -> Result<Mat> {
    let mut xk = x.clone();
    let total = sum_squares(x);
    let y_inverse = pinv(y);
    let label = if wold { "Wold" } else { "Sjoblom" };
    let (n, p) = (x.rows, x.cols);
    let orthogonalize = |scores: &[f64]| -> Vec<f64> {
        let mean = scores.iter().sum::<f64>() / scores.len() as f64;
        let centered: Vec<f64> = scores.iter().map(|s| s - mean).collect();
        let part = y_part(y, &y_inverse, &centered);
        centered
            .iter()
            .zip(&part)
            .map(|(c, q)| c - q + mean)
            .collect()
    };
    for _ in 0..components {
        // Wold needs every singular triplet (the generalised inverse);
        // Sjoblom only the first principal direction.
        let svd = wold.then(|| svd_econ(&xk));
        let first: Vec<f64> = match &svd {
            Some(svd) => svd.v.column(0),
            None => leading(&xk, 1).0.remove(0),
        };
        let mut current = times(&xk, &first);
        let mut weight = vec![0.0; p];
        let mut converged = false;
        let mut iteration = 0;
        for it in 1..=max_iterations {
            iteration = it;
            if wold {
                // Wold et al. (1998) steps 2-6: t* = t orthogonalised to Y;
                // w = X^+ t* (generalised inverse); t = X w.
                let part = y_part(y, &y_inverse, &current);
                let target: Vec<f64> = current.iter().zip(&part).map(|(c, q)| c - q).collect();
                require_nonzero(dot(&target, &target), "Wold orthogonal score", total)?;
                let svd = svd.as_ref().expect("Wold has its SVD");
                weight = generalized_inverse_weight(svd, &target, n.max(p));
                let candidate = times(&xk, &weight);
                let change = relative_change(&candidate, &current);
                current = candidate;
                if change < tolerance {
                    converged = true;
                    break;
                }
            } else {
                let orth = orthogonalize(&current);
                weight = normalized_weight(&xk, &orth, label, total)?;
                let candidate = times(&xk, &weight);
                if relative_change(&candidate, &current) < tolerance {
                    converged = true;
                    break;
                }
                current = candidate;
            }
        }
        if !converged {
            fitted.warnings.push(Warning {
                id: "patworks:preprocessing:Convergence",
                message: format!(
                    "{label} method did not converge after {max_iterations} iterations."
                ),
            });
        }
        let (weight, scores, square) = if wold {
            let weight_norm = norm(&weight);
            require_nonzero(weight_norm, "Wold final weight", 1e4)?;
            let weight: Vec<f64> = weight.iter().map(|w| w / weight_norm).collect();
            let scores = times(&xk, &weight);
            let square = dot(&scores, &scores);
            require_nonzero(square, "Wold final score", total)?;
            (weight, scores, square)
        } else {
            let orth = orthogonalize(&current);
            let weight = times_t(&xk, &orth);
            let weight_norm = norm(&weight);
            let weight: Vec<f64> = weight.iter().map(|w| w / weight_norm).collect();
            let scores = times(&xk, &weight);
            let square = dot(&scores, &scores);
            require_nonzero(square, "Sjoblom final score", total)?;
            (weight, scores, square)
        };
        let loading: Vec<f64> = times_t(&xk, &scores).iter().map(|v| v / square).collect();
        deflate(&mut xk, &scores, &loading);
        fitted.weights.push(weight);
        fitted.loadings.push(loading);
        fitted.scores.push(scores);
        fitted.num_iterations.push(iteration);
        fitted.converged.push(converged);
    }
    Ok(xk)
}

fn relative_change(candidate: &[f64], current: &[f64]) -> f64 {
    let difference: Vec<f64> = candidate.iter().zip(current).map(|(a, b)| a - b).collect();
    norm(&difference) / norm(current).max(f64::EPSILON)
}

/// Minimum-norm least-squares `w` for `X w = target` from the SVD of X,
/// dropping singular values at or below `max(max(n, p) eps, 1e-12) s_1`.
fn generalized_inverse_weight(svd: &crate::svd::Svd, target: &[f64], size: usize) -> Vec<f64> {
    let p = svd.v.rows;
    let mut weight = vec![0.0; p];
    let s1 = svd.s.first().copied().unwrap_or(0.0);
    if s1 <= 0.0 {
        return weight;
    }
    let tolerance = (size as f64 * f64::EPSILON).max(1e-12) * s1;
    for (k, s) in svd.s.iter().enumerate() {
        if *s > tolerance {
            let c = (0..svd.u.rows)
                .map(|i| svd.u.get(i, k) * target[i])
                .sum::<f64>()
                / s;
            for (j, w) in weight.iter_mut().enumerate() {
                *w += svd.v.get(j, k) * c;
            }
        }
    }
    weight
}

fn normalized_weight(xk: &Mat, orth: &[f64], label: &str, total: f64) -> Result<Vec<f64>> {
    let square = dot(orth, orth);
    require_nonzero(square, &format!("{label} orthogonal score"), total)?;
    let weight: Vec<f64> = times_t(xk, orth).iter().map(|v| v / square).collect();
    let weight_norm = norm(&weight);
    require_nonzero(weight_norm, &format!("{label} weight"), 1e4)?;
    Ok(weight.iter().map(|w| w / weight_norm).collect())
}

/// The centred responses in units of like size: each of several times the power
/// of two that brings its largest value to between 1 and 2, a constant one
/// zero. `pinv(W'W)` takes a direction for zero below 3e-16 of the largest, in
/// squares: PATworks so loses a response 1e-8 the size of another, and the
/// filter takes from the spectra what is related to it. The span of `W = X'Y`,
/// and so the filter, has no units. One response stays as it is.
fn even_units(y: &Mat, means: &[f64]) -> Mat {
    let mut out = y.clone();
    if y.cols == 1 {
        return out;
    }
    let unit = y.rows.max(y.cols) as f64 * f64::EPSILON;
    for (k, mean) in means.iter().enumerate() {
        let peak = y.column(k).iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let factor = if peak <= unit * (mean.abs() + peak) {
            0.0
        } else {
            2f64.powi(-(peak.log2().floor().clamp(-1000.0, 1000.0) as i32))
        };
        for v in out.data.iter_mut().skip(k).step_by(y.cols) {
            *v *= factor;
        }
    }
    out
}

/// How many directions the rows of the centred `x` have beside those of `w`,
/// which are among them: rank(X) - rank(W), W's as [`pinv`] of `W'W` counts it.
fn directions_beside(x: &Mat, gram: &Mat) -> usize {
    let above = |s: &[f64], cut: f64| s.iter().filter(|v| **v > cut).count();
    let largest = |s: &[f64]| s.first().copied().unwrap_or(0.0);
    let of_x = svd_econ(x).s;
    let cut = x.rows.max(x.cols) as f64 * matlab_eps(largest(&of_x));
    let of_w = svd_econ(gram).s;
    above(&of_x, cut).min(x.rows - 1).saturating_sub(above(
        &of_w,
        f64::EPSILON * gram.rows as f64 * largest(&of_w),
    ))
}

/// Fearn (2000): the leading right singular vectors of X with the part along
/// `W = X'Y` removed, `Z = X - X W pinv(W'W) W'`.
fn fearn(x: &Mat, y: &Mat, components: usize, fitted: &mut FittedFilter) -> Result<Mat> {
    let w = matmul(&transpose(x), y);
    let gram = matmul(&transpose(&w), &w);
    let inverse = pinv(&gram);
    let projected = matmul(&matmul(x, &w), &matmul(&inverse, &transpose(&w)));
    let mut z = x.clone();
    for (v, q) in z.data.iter_mut().zip(&projected.data) {
        *v -= q;
    }
    let rank_bound = z.rows.min(z.cols);
    if components > rank_bound {
        return Err(Error::new(
            TOO_MANY,
            format!(
                "Method=\"fearn\" removes at most min(number of samples, variables) = {rank_bound} components."
            ),
        ));
    }
    let (mut weights, values) = leading(&z, components);
    // Beyond the rank of Z (at most n - 1 - rank(Y) for centred X) MATLAB's
    // svd returns arbitrary orthonormal directions, which PATworks would
    // remove; the port refuses (its SVD returns zero vectors there). Rank as
    // MATLAB's rank(): singular values above max(n, p) eps(s_1). An all-zero
    // Z (zero X) is left to the ZeroNorm checks below, as in PATworks.
    let s_max = values.first().copied().unwrap_or(0.0);
    let tolerance = z.rows.max(z.cols) as f64 * matlab_eps(s_max);
    let mut rank = values.iter().filter(|v| **v > tolerance).count();
    // Where X has nothing beside W, Z is rounding, and so may be its largest
    // singular value: the rank of X tells. (It takes an exact SVD, so it is
    // asked only where a direction is small enough for that.)
    let smallest = values.get(components - 1).copied().unwrap_or(0.0);
    if smallest <= 1e-6 * norm(&x.data) {
        rank = rank.min(directions_beside(x, &gram));
    }
    if s_max > 0.0 && rank < components {
        return Err(Error::new(
            TOO_MANY,
            format!(
                "Method=\"fearn\" finds {rank} directions in X with its part along X'Y removed (the rank of Z); {components} components were asked for."
            ),
        ));
    }
    for w in &mut weights {
        let length = norm(w);
        if length.abs() <= 1e-8 {
            return Err(Error::new(
                ZERO_NORM,
                "Fearn method encountered a zero-norm weight vector.",
            ));
        }
        for v in w.iter_mut() {
            *v /= length;
        }
    }
    let scores: Vec<Vec<f64>> = weights.iter().map(|w| times(x, w)).collect();
    let k = scores.len();
    let total = sum_squares(x);
    let mut gram = Mat::zeros(k, k);
    for a in 0..k {
        for b in 0..k {
            gram.data[a * k + b] = dot(&scores[a], &scores[b]);
        }
        if gram.get(a, a) <= 1e-12 * total {
            return Err(Error::new(
                ZERO_NORM,
                "Fearn method encountered a zero-norm score vector.",
            ));
        }
    }
    // loadings = X' S pinv(S'S)
    let gram_inverse = pinv(&gram);
    let xs: Vec<Vec<f64>> = scores.iter().map(|s| times_t(x, s)).collect();
    let loadings: Vec<Vec<f64>> = (0..k)
        .map(|b| {
            let mut column = vec![0.0; x.cols];
            for (a, xa) in xs.iter().enumerate() {
                let g = gram_inverse.get(a, b);
                for (c, v) in column.iter_mut().zip(xa) {
                    *c += v * g;
                }
            }
            column
        })
        .collect();
    let mut residual = x.clone();
    for (s, l) in scores.iter().zip(&loadings) {
        deflate(&mut residual, s, l);
    }
    fitted.num_iterations = vec![1; components];
    fitted.converged = vec![true; components];
    fitted.weights = weights;
    fitted.loadings = loadings;
    fitted.scores = scores;
    Ok(residual)
}

/// Trygg and Wold (2002), one orthogonal component at a time.
fn fit_opls(x: &Mat, y: &Mat, components: usize) -> Result<FittedFilter> {
    let (n, p) = (x.rows, x.cols);
    if components > (n - 1).min(p) {
        return Err(Error::new(
            TOO_MANY,
            "NumComponents cannot exceed min(number of samples minus one, variables).",
        ));
    }
    let (mean_x, mut xk) = center(x);
    let (mean_y, yc) = center(y);
    let total = sum_squares(&xk);
    if total == 0.0 {
        return Err(Error::new(
            "patworks:preprocessing:ZeroVariance",
            "X has zero variance after mean centering.",
        ));
    }
    let mut fitted = FittedFilter::new("OPLSFilter", p, Apply::Sequential);
    fitted.mean_x = mean_x;
    fitted.mean_y = mean_y;
    let require = |enough: bool, component: usize| {
        if enough {
            Ok(())
        } else {
            Err(Error::new(
                ZERO_NORM,
                format!(
                    "Component {component} has no variation orthogonal to the response; use fewer components."
                ),
            ))
        }
    };
    for component in 1..=components {
        let covariance = matmul(&transpose(&xk), &yc);
        let svd = svd_econ(&covariance);
        let mut weight = svd.u.column(0);
        let length = norm(&weight);
        // X'Y = 0: no predictive direction (PATworks: an arbitrary one).
        require(length > 0.0, component)?;
        for v in &mut weight {
            *v /= length;
        }
        let ww = dot(&weight, &weight);
        let scores: Vec<f64> = times(&xk, &weight).iter().map(|v| v / ww).collect();
        let tt = dot(&scores, &scores);
        require(tt > 1e-12 * total, component)?;
        let loading: Vec<f64> = times_t(&xk, &scores).iter().map(|v| v / tt).collect();
        let along = dot(&weight, &loading) / ww;
        let mut orthogonal: Vec<f64> = loading
            .iter()
            .zip(&weight)
            .map(|(l, w)| l - along * w)
            .collect();
        require(norm(&orthogonal) > 1e-8 * norm(&loading), component)?;
        let length = norm(&orthogonal);
        for v in &mut orthogonal {
            *v /= length;
        }
        let oo = dot(&orthogonal, &orthogonal);
        let orthogonal_scores: Vec<f64> = times(&xk, &orthogonal).iter().map(|v| v / oo).collect();
        let ss = dot(&orthogonal_scores, &orthogonal_scores);
        let orthogonal_loading: Vec<f64> = times_t(&xk, &orthogonal_scores)
            .iter()
            .map(|v| v / ss)
            .collect();
        deflate(&mut xk, &orthogonal_scores, &orthogonal_loading);
        fitted.predictive_weights.push(weight);
        fitted.predictive_loadings.push(loading);
        fitted.predictive_scores.push(scores);
        fitted.weights.push(orthogonal);
        fitted.loadings.push(orthogonal_loading);
        fitted.scores.push(orthogonal_scores);
    }
    fitted.retained_variance_ratio = Some(sum_squares(&xk) / total);
    Ok(fitted)
}

/// Andersson (1999): the leading principal directions of centred X with its
/// least-squares fit on Y removed; the removed scores are those of X.
fn fit_direct(x: &Mat, y: &Mat, components: usize) -> Result<FittedFilter> {
    let (mean_x, xc) = center(x);
    let (mean_y, yc) = center(y);
    let total = sum_squares(&xc);
    if total == 0.0 {
        return Err(Error::new(
            "patworks:preprocessing:ZeroVariance",
            "X has zero variance after mean centering.",
        ));
    }
    // leastSquares(Yc, Xc): minimum-norm, rcond = eps * max(size(Yc)).
    let coefficients = matmul(&pinv(&yc), &xc);
    let fit = matmul(&yc, &coefficients);
    let mut residual = xc.clone();
    for (v, f) in residual.data.iter_mut().zip(&fit.data) {
        *v -= f;
    }
    if components > residual.rows.min(residual.cols) {
        return Err(Error::new(
            TOO_MANY,
            "NumComponents cannot exceed min(number of samples, variables).",
        ));
    }
    let mut fitted = FittedFilter::new("DirectOrthogonalization", x.cols, Apply::Simultaneous);
    let directions = leading(&residual, components).0;
    let scores: Vec<Vec<f64>> = directions.iter().map(|d| times(&xc, d)).collect();
    let mut corrected = xc;
    for (s, d) in scores.iter().zip(&directions) {
        deflate(&mut corrected, s, d);
    }
    fitted.retained_variance_ratio = Some(sum_squares(&corrected) / total);
    fitted.mean_x = mean_x;
    fitted.mean_y = mean_y;
    fitted.weights = directions.clone();
    fitted.loadings = directions;
    fitted.scores = scores;
    Ok(fitted)
}

/// Group codes of labels in order of first appearance. With
/// `merge_missing` the `Missing` labels form one group (numeric IDs: EPO's
/// `groupIdentifiers` coalesces NaN, as NumPy's `unique` does); without, each
/// is a group of its own (text IDs: MATLAB's `unique` keeps every
/// `<missing>` apart).
fn group_codes(labels: &[Label], merge_missing: bool) -> (Vec<usize>, usize) {
    let mut seen: Vec<&Label> = Vec::new();
    let codes = labels
        .iter()
        .map(|l| {
            let known = if *l == Label::Missing && !merge_missing {
                None
            } else {
                seen.iter().position(|s| *s == l)
            };
            known.unwrap_or_else(|| {
                seen.push(l);
                seen.len() - 1
            })
        })
        .collect();
    (codes, seen.len())
}

fn singleton_warning(step: &str) -> Warning {
    Warning {
        id: "patworks:preprocessing:SingletonGroups",
        message: format!(
            "{step}: every group has a single nuisance row, so there is no within-group \
             variation to remove and the step returns spectra unchanged. Give \
             ExternalSampleIDs that repeat for spectra of the same sample."
        ),
    }
}

/// Right singular vectors of `variation` above `max(size) * eps(s_max)`, at
/// most `limit`, with their singular values.
fn supported_directions(variation: &Mat, limit: usize) -> (Vec<Vec<f64>>, Vec<f64>) {
    let rank_bound = variation.rows.min(variation.cols);
    let (directions, s) = if limit < rank_bound {
        leading(variation, limit)
    } else {
        let svd = svd_econ(variation);
        (columns_of(&svd.v, rank_bound), svd.s)
    };
    // s is descending: its first value is the largest of all.
    let s_max = s.first().copied().unwrap_or(0.0);
    let tolerance = variation.rows.max(variation.cols) as f64 * matlab_eps(s_max);
    let count = s.iter().filter(|v| **v > tolerance).count().min(limit);
    (directions[..count].to_vec(), s[..count].to_vec())
}

/// Roger et al. (2003): the main directions of the within-sample variation
/// of the external spectra, projected out about the calibration mean.
fn fit_epo(
    x: &Mat,
    components: usize,
    external: Option<&Mat>,
    ids: Option<&[Label]>,
) -> Result<FittedFilter> {
    let mut fitted = FittedFilter::new("EPO", x.cols, Apply::Simultaneous);
    fitted.mean_x = x.column_means();
    let external = match external {
        Some(e) if e.rows > 0 && e.cols > 0 => e,
        _ => return Ok(fitted),
    };
    if external.cols != x.cols {
        return Err(Error::new(
            EXTERNAL_WIDTH,
            "XExternal must have the same spectral width as X.",
        ));
    }
    let variation = match ids {
        Some(ids) => {
            if ids.len() != external.rows {
                return Err(Error::new(
                    SAMPLE_IDS_SIZE,
                    "ExternalSampleIDs must contain one identifier per external row.",
                ));
            }
            // Numeric IDs (or none but missing ones) coalesce NaN; text IDs
            // keep each missing label apart (EPO.m groupIdentifiers).
            let numeric = !ids.iter().any(|l| matches!(l, Label::Text(_)));
            let (codes, count) = group_codes(ids, numeric);
            // warnSingletonGroups compares unique(ids) with numel(ids), and
            // MATLAB's unique keeps every missing label apart.
            let missing = ids.iter().filter(|l| **l == Label::Missing).count();
            let unique_matlab = if numeric {
                count + missing.saturating_sub(1)
            } else {
                count
            };
            if unique_matlab == ids.len() {
                fitted.warnings.push(singleton_warning("EPO"));
            }
            let mut sums = vec![vec![0.0; x.cols]; count];
            let mut sizes = vec![0usize; count];
            for (i, c) in codes.iter().enumerate() {
                sizes[*c] += 1;
                for (s, v) in sums[*c].iter_mut().zip(external.row(i)) {
                    *s += v;
                }
            }
            let mut data = Vec::new();
            let mut rows = 0;
            for (i, c) in codes.iter().enumerate() {
                if sizes[*c] >= 2 {
                    let size = sizes[*c] as f64;
                    data.extend(
                        external
                            .row(i)
                            .iter()
                            .zip(&sums[*c])
                            .map(|(v, s)| v - s / size),
                    );
                    rows += 1;
                }
            }
            Mat {
                rows,
                cols: x.cols,
                data,
            }
        }
        None => center(external).1,
    };
    if variation.rows == 0 {
        return Ok(fitted);
    }
    let (directions, _) = supported_directions(&variation, components);
    fitted.weights = directions.clone();
    fitted.loadings = directions;
    Ok(fitted)
}

/// Martens et al. (2003): shrink every spectrum along the main directions
/// of a nuisance covariance by `1 / sqrt(1 + d / alpha^2)`.
fn fit_glsw(x: &Mat, g: &Glsw, groups: Option<&[usize]>) -> Result<FittedFilter> {
    let mut fitted = FittedFilter::new(
        "GLSW",
        x.cols,
        Apply::Shrink {
            apply_mean: g.apply_mean,
        },
    );
    let has_external = g.external.is_some();
    let mut nuisance = g.external.as_deref().cloned().unwrap_or_else(|| x.clone());
    if nuisance.cols != x.cols {
        return Err(Error::new(
            EXTERNAL_WIDTH,
            "The nuisance block must have the input spectral width.",
        ));
    }
    fitted.num_nuisance_rows = nuisance.rows;
    fitted.offset = vec![0.0; x.cols];
    let mut divisor = (nuisance.rows as f64 - if g.center { 1.0 } else { 0.0 }).max(1.0);
    match g.mode {
        GlswMode::Paired => {
            let reference = g.reference.as_ref().ok_or_else(|| {
                Error::new(
                    "patworks:preprocessing:PairedReferenceRequired",
                    "Paired mode requires Metadata.XReference.",
                )
            })?;
            if reference.rows != nuisance.rows || reference.cols != nuisance.cols {
                return Err(Error::new(
                    "patworks:preprocessing:PairedReferenceSize",
                    "XReference must match every paired nuisance row and variable.",
                ));
            }
            for (v, r) in nuisance.data.iter_mut().zip(&reference.data) {
                *v -= r;
            }
            fitted.offset = if nuisance.rows > 0 {
                nuisance.column_means()
            } else {
                vec![f64::NAN; x.cols]
            };
            if g.center {
                nuisance = center(&nuisance).1;
            }
        }
        GlswMode::Grouped => {
            nuisance = grouped_variation(&nuisance, g, groups, has_external, &mut fitted)?;
            divisor = 1.0;
        }
        GlswMode::Single => {
            if g.center && nuisance.rows > 0 {
                nuisance = center(&nuisance).1;
            }
        }
    }
    if nuisance.rows == 0 || nuisance.cols == 0 || nuisance.data.iter().all(|v| *v == 0.0) {
        return Ok(fitted);
    }
    let (basis, values) = supported_directions(&nuisance, g.components.unwrap_or(usize::MAX));
    if basis.is_empty() {
        return Ok(fitted);
    }
    fitted.eigenvalues = values.iter().map(|s| s * s / divisor).collect();
    let largest = fitted
        .eigenvalues
        .iter()
        .copied()
        .fold(f64::NEG_INFINITY, f64::max);
    fitted.attenuations = fitted
        .eigenvalues
        .iter()
        .map(|d| {
            let d = if g.relative { d / largest } else { *d };
            1.0 / (1.0 + d / (g.alpha * g.alpha)).sqrt()
        })
        .collect();
    fitted.weights = basis.clone();
    fitted.loadings = basis;
    Ok(fitted)
}

/// GLSW's `groupedVariation`: within-group deviations, each group scaled by
/// `1 / sqrt(n_g - 1)` (`1 / sqrt(n_g)` without centring), stacked and
/// divided by `sqrt(groups used)`, so the covariance is the plain average of
/// the group covariances.
fn grouped_variation(
    block: &Mat,
    g: &Glsw,
    groups: Option<&[usize]>,
    external: bool,
    fitted: &mut FittedFilter,
) -> Result<Mat> {
    let codes: Vec<usize> = if external {
        // externalGroupIDs: ExternalSampleIDs (the labels of the fitted rows
        // describe those rows, never the external ones).
        let ids = g.external_ids.as_ref().ok_or_else(group_ids_required)?;
        if ids.len() != block.rows {
            return Err(Error::new(
                SAMPLE_IDS_SIZE,
                "ExternalSampleIDs must contain one identifier per external row.",
            ));
        }
        if ids.contains(&Label::Missing) {
            return Err(Error::new(
                SAMPLE_IDS_SIZE,
                "SampleIDs must contain one nonmissing identifier per nuisance row.",
            ));
        }
        group_codes(ids, true).0
    } else {
        let codes = groups.ok_or_else(group_ids_required)?;
        if codes.len() != block.rows {
            return Err(Error::new(
                SAMPLE_IDS_SIZE,
                "SampleIDs must contain one nonmissing identifier per nuisance row.",
            ));
        }
        codes.to_vec()
    };
    let count = codes.iter().map(|c| c + 1).max().unwrap_or(0);
    let mut members: Vec<Vec<usize>> = vec![Vec::new(); count];
    for (i, c) in codes.iter().enumerate() {
        members[*c].push(i);
    }
    let present: Vec<&Vec<usize>> = members.iter().filter(|m| !m.is_empty()).collect();
    if g.center && present.iter().all(|m| m.len() == 1) && !present.is_empty() {
        fitted.warnings.push(singleton_warning("GLSW"));
    }
    let mut data = Vec::new();
    let mut rows = 0;
    let mut used = 0usize;
    for m in present {
        let size = m.len();
        if g.center && size < 2 {
            continue;
        }
        let mut mean = vec![0.0; block.cols];
        if g.center {
            for &i in m {
                for (s, v) in mean.iter_mut().zip(block.row(i)) {
                    *s += v;
                }
            }
            for s in &mut mean {
                *s /= size as f64;
            }
        }
        let scale = if g.center {
            ((size - 1) as f64).sqrt()
        } else {
            (size as f64).sqrt()
        };
        for &i in m {
            data.extend(block.row(i).iter().zip(&mean).map(|(v, c)| (v - c) / scale));
            rows += 1;
        }
        used += 1;
    }
    let root = (used.max(1) as f64).sqrt();
    for v in &mut data {
        *v /= root;
    }
    Ok(Mat {
        rows,
        cols: block.cols,
        data,
    })
}

fn group_ids_required() -> Error {
    Error::new(
        "patworks:preprocessing:GroupIDsRequired",
        "Grouped mode requires one identifier per nuisance row (ExternalSampleIDs or SampleIDs).",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(json: &str) -> Filter {
        Filter::from_json(&Value::parse(json).unwrap()).unwrap()
    }

    fn mat(rows: &[&[f64]]) -> Mat {
        Mat::new(rows.len(), rows[0].len(), rows.concat()).unwrap()
    }

    #[test]
    fn matlab_eps_matches_spacing() {
        assert_eq!(matlab_eps(1.0), f64::EPSILON);
        assert_eq!(matlab_eps(1.5), f64::EPSILON);
        assert_eq!(matlab_eps(2.0), 2.0 * f64::EPSILON);
        assert_eq!(matlab_eps(0.0), f64::from_bits(1));
        assert_eq!(matlab_eps(1e-310), f64::from_bits(1));
        assert_eq!(matlab_eps(2.0f64.powi(-1020)), f64::from_bits(4));
    }

    #[test]
    fn round_trip_and_option_errors() {
        for json in [
            r#"{"step":"OSC","NumComponents":1,"Method":"fearn"}"#,
            r#"{"step":"patworks.preprocessing.oplsfilter","numComponents":2}"#,
            r#"{"op":"DirectOrthogonalization"}"#,
            r#"{"step":"EPO","XExternal":[[1,2],[3,4]],"ExternalSampleIDs":["a",1]}"#,
            r#"{"step":"GLSW","Mode":"paired","XExternal":[1,2],"XReference":[0,1],"ApplyMean":true,"NumComponents":3}"#,
        ] {
            let f = parse(json);
            assert_eq!(Filter::from_json(&f.to_json()).unwrap(), f, "{json}");
        }
        let bad = |json: &str| {
            Filter::from_json(&Value::parse(json).unwrap())
                .unwrap_err()
                .id
        };
        assert_eq!(
            bad(r#"{"step":"OSC","Method":"Wold"}"#),
            "patworks:preprocessing:InvalidOption"
        );
        assert_eq!(
            bad(r#"{"step":"OSC","NumComponents":0}"#),
            "patworks:preprocessing:InvalidOption"
        );
        assert_eq!(
            bad(r#"{"step":"OPLSFilter","Alpha":1}"#),
            "patworks:preprocessing:InvalidOption"
        );
        assert_eq!(
            bad(r#"{"step":"GLSW","NumComponents":1.5}"#),
            "patworks:preprocessing:InvalidComponents"
        );
        assert_eq!(
            bad(r#"{"step":"GLSW","ApplyMean":true}"#),
            "patworks:preprocessing:MeanCorrectionMode"
        );
        assert_eq!(
            bad(r#"{"step":"GLSW","Center":1}"#),
            "patworks:preprocessing:InvalidOption"
        );
        assert_eq!(
            bad(r#"{"step":"EPO","XExternal":[[1,2],[3]]}"#),
            "patworks:preprocessing:InvalidOption"
        );
    }

    #[test]
    fn epo_and_glsw_cut_their_matrices_after_a_selection() {
        let mut f = parse(
            r#"{"step":"GLSW","Mode":"paired","XExternal":[[1,2,3]],"XReference":[[4,5,6]]}"#,
        );
        f.select_columns(3, &[0, 2]);
        let Filter::Glsw(g) = &f else { unreachable!() };
        assert_eq!(g.external.as_ref().unwrap().data, vec![1.0, 3.0]);
        assert_eq!(g.reference.as_ref().unwrap().data, vec![4.0, 6.0]);
        f.select_columns(3, &[0]);
        let Filter::Glsw(g) = &f else { unreachable!() };
        assert_eq!(g.external.as_ref().unwrap().cols, 2);
    }

    #[test]
    fn epo_closed_forms_of_projection_test() {
        // ProjectionTest epoUsesWithinGroupVariationAndDropsSingletons.
        let x = mat(&[&[1.0, 2.0, 3.0], &[3.0, 4.0, 5.0], &[5.0, 6.0, 7.0]]);
        let f = parse(
            r#"{"step":"EPO","NumComponents":1,"XExternal":[[0,0,0],[2,0,0],[0,10,0],[-2,10,0],[999,999,999]],"ExternalSampleIDs":[1,1,2,2,3]}"#,
        );
        let fitted = f.fit(&x, None, None).unwrap();
        let out = fitted.transform(&mat(&[&[10.0, 20.0, 30.0]])).unwrap();
        for (a, e) in out.data.iter().zip([3.0, 20.0, 30.0]) {
            assert!((a - e).abs() < 1e-12, "{out:?}");
        }
    }
}
