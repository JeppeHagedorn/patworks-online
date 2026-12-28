//! Preprocessing chains whose steps may learn from the responses:
//! `FoldPLSSelector`, `IntervalPLSSelector`, `CARSSelector`, `MCUVESelector`
//! and `SPASelector` as pipeline steps, as in `patworks.Pipeline`. The other
//! steps are [`crate::preprocess`] steps, the orthogonal filters, and the
//! steps of [`crate::smoothers`] (baselines, smoothers, EISC, OPLEC), which
//! are chain items of their own, fitted with the rows' responses. CARS and MC-UVE with a
//! `GroupField` draw whole groups: the chain is then fitted with one group
//! label per row ([`Chain::fit_transform_grouped`],
//! [`cross_validate_chain_grouped`]), and each selector codes the labels of
//! the rows it is fitted on, as PATworks passes the training rows' Metadata.
//!
//! A chain is fitted step by step; a selector is fitted on the rows it
//! receives (after the steps before it) together with their responses, and
//! keeps the variables it selects. In a cross-validation
//! ([`cross_validate_chain`]) the leading row-wise steps are applied once to
//! all rows, as in [`crate::pipeline`] (baselines and smoothers that treat
//! every spectrum by itself too: [`SplitChain`]), and everything from the
//! first step that learns from the data onwards (so every selector) is
//! refitted on each training fold and only applied to its held-out rows: a
//! selection never sees the rows it is scored on.
//!
//! The responses are a matrix with a row per spectrum
//! ([`Chain::fit_transform_several`]). The orthogonal filters, CovSel and
//! MC-UVE learn from all its columns together, as in PATworks; the other
//! steps that learn from responses take one column.
//!
//! Departure: a selector that keeps no variable is an error
//! (`patworks:featureSelection:NoFeaturesSelected`) when it is fitted;
//! PATworks warns with that identifier and the next step then fails.
//!
//! The orthogonal filters of [`crate::orthogonal`] (OSC, OPLSFilter,
//! DirectOrthogonalization, EPO, GLSW) are chain items too: each is fitted
//! on the rows it receives with their responses and, for GLSW's grouped
//! mode, their group codes; in a cross-validation, on the training rows of
//! each fold with those rows' responses and groups only. Their nuisance
//! spectra (`XExternal`, `XReference`) are options of the step, whole in
//! every fold; a selection before the filter keeps the same variables of
//! them (PATworks' `Selector.transformMetadata`).

use crate::cv::{check_folds, run_folds, CvModel, CvResult};
use crate::error::{Error, Result};
use crate::fold_pls_selector::{FoldPlsMethod, FoldPlsSelector, Support};
use crate::interval_pls::gather;
use crate::interval_pls::{FeatureSpec, IntervalPlsSelector, SelectorStrategy};
use crate::json::Value;
use crate::layout::{Layout, State};
use crate::matrix::Mat;
use crate::orthogonal::{filter_name, Filter, FittedFilter};
use crate::pipeline::{check_axis, remap_row, FittedPreprocessing, Preprocessing};
use crate::pls2::Algorithm;
use crate::pls_algorithms::PlsAlgorithm;
use crate::preprocess::Step;
use crate::variable_selection::{
    validate_number, CarsSelector, McuveSelector, SpaSelector, Validator, SEED_RULES,
};
use std::rc::Rc;

/// A step that learns from the responses.
#[derive(Clone, Debug, PartialEq)]
pub enum Selector {
    FoldPls(FoldPlsSelector),
    IntervalPls(IntervalPlsSelector),
    Cars(CarsSelector),
    Mcuve(McuveSelector),
    Spa(SpaSelector),
    // ---- selection workflows (CovSel, rPLS): crate::covsel, crate::recursive_pls
    CovSel(crate::covsel::CovSelOptions),
    RecursivePls(crate::recursive_pls::RecursivePlsOptions),
}

#[derive(Clone, Debug, PartialEq)]
pub enum ChainItem {
    Steps(Preprocessing),
    Selector(Selector),
    /// An orthogonal or interference-removal filter.
    Filter(Filter),
    /// A step of [`crate::smoothers`] (baselines, smoothers, EISC, OPLEC):
    /// fitted with the rows' responses, refitted in every training fold.
    Smoother(crate::smoothers::Smoother),
    /// GroupCenter, FittedImputer, VIPSelector, SRSelector
    /// ([`crate::prep_completions`]).
    Prep(crate::prep_completions::PrepStep),
    /// PCA scores ([`crate::pca_step`]).
    Pca(crate::pca_model::PcaOptions),
    /// ColumnTransformer or FeatureUnion ([`crate::compose`]).
    Composite(crate::compose::Composite),
}

/// A chain of preprocessing steps and selectors.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Chain {
    pub items: Vec<ChainItem>,
}

fn option_error(message: impl Into<String>) -> Error {
    Error::new("patworks:featureSelection:InvalidOption", message)
}

/// Option reader for one JSON object of options (keys in any case; null is
/// "not given"); also used by the WebAssembly bindings of the searches.
pub struct Opts<'a> {
    pub value: &'a Value,
    pub what: &'a str,
}

impl Opts<'_> {
    pub fn get(&self, key: &str) -> Option<&Value> {
        self.value.get_ci(key).filter(|v| !matches!(v, Value::Null))
    }

    pub fn only(&self, keys: &[&str]) -> Result<()> {
        for (key, _) in self.value.members() {
            let known = ["step", "op", "kind", "version"]
                .iter()
                .chain(keys)
                .any(|k| k.eq_ignore_ascii_case(key));
            if !known {
                return Err(option_error(format!(
                    "{} takes no option \"{key}\" (it takes {}).",
                    self.what,
                    keys.join(", ")
                )));
            }
        }
        Ok(())
    }

    pub fn number(&self, key: &str) -> Result<Option<f64>> {
        match self.get(key) {
            None => Ok(None),
            Some(v) => v
                .as_f64()
                .filter(|x| !x.is_nan())
                .map(Some)
                .ok_or_else(|| option_error(format!("{}: {key} must be a number.", self.what))),
        }
    }

    pub fn whole(&self, key: &str, minimum: usize) -> Result<Option<usize>> {
        match self.number(key)? {
            None => Ok(None),
            Some(v) if v.is_finite() && v.fract() == 0.0 && v >= minimum as f64 && v <= 1e9 => {
                Ok(Some(v as usize))
            }
            Some(v) => Err(option_error(format!(
                "{}: {key} must be a whole number of at least {minimum}; got {v}.",
                self.what
            ))),
        }
    }

    pub fn flag(&self, key: &str, default: bool) -> Result<bool> {
        match self.get(key) {
            None => Ok(default),
            Some(v) => v.as_bool().ok_or_else(|| {
                option_error(format!("{}: {key} must be true or false.", self.what))
            }),
        }
    }

    pub fn text(&self, key: &str, default: &str) -> Result<String> {
        match self.get(key) {
            None => Ok(default.to_string()),
            Some(v) => v
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| option_error(format!("{}: {key} must be text.", self.what))),
        }
    }

    /// 0-based indices, or a mask of booleans.
    pub fn features(&self, key: &str) -> Result<FeatureSpec> {
        let Some(v) = self.get(key) else {
            return Ok(FeatureSpec::None);
        };
        let bad = || {
            option_error(format!(
                "{}: {key} must be a list of indices or a mask.",
                self.what
            ))
        };
        let items = v.as_array().ok_or_else(bad)?;
        if !items.is_empty() && items.iter().all(|i| matches!(i, Value::Bool(_))) {
            return Ok(FeatureSpec::Mask(
                items.iter().map(|i| i.as_bool() == Some(true)).collect(),
            ));
        }
        Ok(FeatureSpec::Indices(v.as_f64_vec().ok_or_else(bad)?))
    }

    /// A list of whole numbers of at least `minimum` (a single number too).
    pub fn wholes(&self, key: &str, minimum: usize) -> Result<Option<Vec<usize>>> {
        let Some(v) = self.get(key) else {
            return Ok(None);
        };
        let values = match v {
            Value::Number(x) => vec![*x],
            other => other.as_f64_vec().ok_or_else(|| {
                option_error(format!(
                    "{}: {key} must be a list of whole numbers.",
                    self.what
                ))
            })?,
        };
        values
            .iter()
            .map(|x| {
                if x.is_finite() && x.fract() == 0.0 && *x >= minimum as f64 && *x <= 1e9 {
                    Ok(*x as usize)
                } else {
                    Err(option_error(format!(
                        "{}: {key} must hold whole numbers of at least {minimum}; got {x}.",
                        self.what
                    )))
                }
            })
            .collect::<Result<Vec<_>>>()
            .map(Some)
    }
}

/// IntervalPLSSelector's `Step` option. The step's name is also under a
/// key "step" (any case), so the option is the member of that name whose
/// value is not text.
fn interval_step(value: &Value) -> Result<Option<usize>> {
    let found = value.members().iter().find(|(k, v)| {
        k.eq_ignore_ascii_case("step") && !matches!(v, Value::String(_) | Value::Null)
    });
    match found.and_then(|(_, v)| v.as_f64()) {
        None if found.is_some() => Err(option_error("IntervalPLSSelector: Step must be a number.")),
        None => Ok(None),
        Some(x) if x.is_finite() && x.fract() == 0.0 && (1.0..=1e9).contains(&x) => {
            Ok(Some(x as usize))
        }
        Some(x) => Err(option_error(format!(
            "IntervalPLSSelector: Step must be a whole number of at least 1; got {x}."
        ))),
    }
}

/// The selector named by a step object, if it is one.
fn selector_name(value: &Value) -> Option<&'static str> {
    let raw = ["step", "op", "kind"]
        .iter()
        .find_map(|k| value.get_ci(k).and_then(Value::as_str))?;
    let name = raw
        .strip_prefix("patworks.featureSelection.")
        .unwrap_or(raw);
    [
        "FoldPLSSelector",
        "IntervalPLSSelector",
        "CARSSelector",
        "MCUVESelector",
        "SPASelector",
        // ---- selection workflows
        "CovSelSelector",
        "RecursivePLSSelector",
    ]
    .into_iter()
    .find(|n| n.eq_ignore_ascii_case(name))
}

/// The supporting model of a FoldPLSSelector: `{ components | NumComponents,
/// scale | Scale }` (a `pls()` step or PATworks' option names), with
/// `op: "plsda"` a PLS-DA, which has an `algorithm` too.
fn support_model(value: Option<&Value>) -> Result<(usize, bool, Support)> {
    let Some(v) = value else {
        return Ok((2, false, Support::Pls));
    };
    if v.members().is_empty() && !matches!(v, Value::Object(_)) {
        return Err(Error::new(
            "patworks:featureSelection:InvalidSupportingModel",
            "SupportModel must be an unfitted PLS model (for example patworks.regression.PLS(NumComponents=3)).",
        ));
    }
    let o = Opts {
        value: v,
        what: "SupportModel",
    };
    let support = match o.get("op").and_then(Value::as_str) {
        None | Some("pls1") => {
            o.only(&["components", "NumComponents", "scale", "center"])?;
            Support::Pls
        }
        Some("plsda") => {
            o.only(&["components", "NumComponents", "scale", "algorithm"])?;
            Support::Plsda(match o.number("algorithm")? {
                None | Some(1.0) => Algorithm::Ikpls1,
                Some(2.0) => Algorithm::Ikpls2,
                Some(v) => {
                    return Err(option_error(format!(
                        "SupportModel: Algorithm must be 1 or 2; got {v}."
                    )))
                }
            })
        }
        Some(_) => {
            return Err(Error::new(
                "patworks:featureSelection:InvalidSupportingModel",
                "The supporting model (SupportModel) must be a PLS model, pls() or plsda().",
            ))
        }
    };
    if o.get("center").is_some_and(|c| c.as_bool() != Some(true)) {
        return Err(option_error("SupportModel: PLS is always mean-centred."));
    }
    let components = match (o.whole("components", 1)?, o.whole("NumComponents", 1)?) {
        (Some(a), None) | (None, Some(a)) => a,
        (None, None) => 2,
        (Some(_), Some(_)) => {
            return Err(option_error(
                "SupportModel: give components or NumComponents, not both.",
            ))
        }
    };
    Ok((components, o.flag("scale", false)?, support))
}

impl Selector {
    /// Parse a `FoldPLSSelector` or `IntervalPLSSelector` step object.
    pub fn from_json(value: &Value) -> Result<Selector> {
        match selector_name(value) {
            Some("FoldPLSSelector") => {
                let o = Opts {
                    value,
                    what: "FoldPLSSelector",
                };
                o.only(&["Method", "Threshold", "TopK", "SupportModel"])?;
                let method = FoldPlsMethod::parse(&o.text("Method", "vip")?)?;
                let threshold = o.number("Threshold")?;
                let top_k = o.whole("TopK", 1)?;
                let (components, scale, support) = support_model(o.get("SupportModel"))?;
                let selector = FoldPlsSelector::new(method, threshold, top_k, components, scale)?;
                Ok(Selector::FoldPls(match support {
                    Support::Pls => selector,
                    Support::Plsda(algorithm) => selector.for_classes(algorithm)?,
                }))
            }
            Some("CARSSelector") => cars_from_json(value).map(Selector::Cars),
            Some("MCUVESelector") => mcuve_from_json(value).map(Selector::Mcuve),
            Some("SPASelector") => spa_from_json(value).map(Selector::Spa),
            // ---- selection workflows: CovSelSelector, RecursivePLSSelector
            Some("CovSelSelector") => {
                let o = Opts {
                    value,
                    what: "CovSelSelector",
                };
                o.only(&["TopK", "ScaleResponses", "ResponseWeights"])?;
                let weights = match o.get("ResponseWeights") {
                    None => Vec::new(),
                    Some(v) => v.as_f64_vec().ok_or_else(|| {
                        option_error("CovSelSelector: ResponseWeights must be a list of numbers.")
                    })?,
                };
                crate::covsel::CovSelOptions::new(
                    o.whole("TopK", 1)?.unwrap_or(1),
                    o.flag("ScaleResponses", true)?,
                    weights,
                )
                .map(Selector::CovSel)
            }
            Some("RecursivePLSSelector") => {
                let o = Opts {
                    value,
                    what: "RecursivePLSSelector",
                };
                o.only(&["NumComponents", "MaxIterations", "Threshold", "Tolerance"])?;
                let d = crate::recursive_pls::RecursivePlsOptions::default();
                crate::recursive_pls::RecursivePlsOptions::new(
                    o.whole("NumComponents", 1)?.unwrap_or(d.components),
                    o.whole("MaxIterations", 1)?.unwrap_or(d.max_iterations),
                    o.number("Threshold")?.unwrap_or(d.threshold),
                    o.number("Tolerance")?.unwrap_or(d.tolerance),
                )
                .map(Selector::RecursivePls)
            }
            Some(_) => {
                let o = Opts {
                    value,
                    what: "IntervalPLSSelector",
                };
                o.only(&[
                    "Strategy",
                    "Width",
                    "Step",
                    "MinIntervals",
                    "MaxIntervals",
                    "Components",
                    "NumFolds",
                    "ModelOptions",
                ])?;
                let (mut scale, mut algorithm) = (false, PlsAlgorithm::default());
                if let Some(m) = o.get("ModelOptions") {
                    let mo = Opts {
                        value: m,
                        what: "IntervalPLSSelector ModelOptions",
                    };
                    if mo.get("NumComponents").is_some() || mo.get("components").is_some() {
                        return Err(Error::new(
                            "patworks:featureSelection:InvalidModelOptions",
                            "Give the LV counts in Components, not ModelOptions.",
                        ));
                    }
                    mo.only(&["Scale", "Algorithm"])?;
                    scale = mo.flag("Scale", false)?;
                    algorithm = match mo.get("Algorithm") {
                        Some(Value::Number(v)) => PlsAlgorithm::from_number(*v)?,
                        _ => PlsAlgorithm::parse(&mo.text("Algorithm", "ikpls1")?)?,
                    };
                }
                let d = IntervalPlsSelector::default();
                IntervalPlsSelector {
                    strategy: SelectorStrategy::parse(&o.text("Strategy", "forward")?)?,
                    width: o.whole("Width", 1)?.unwrap_or(d.width),
                    step: interval_step(value)?,
                    min_intervals: o.whole("MinIntervals", 1)?.unwrap_or(d.min_intervals),
                    max_intervals: o.whole("MaxIntervals", 1)?,
                    components: o.wholes("Components", 1)?.unwrap_or(d.components),
                    num_folds: o.whole("NumFolds", 2)?.unwrap_or(d.num_folds),
                    scale,
                    algorithm,
                }
                .new()
                .map(Selector::IntervalPls)
            }
            None => Err(option_error("Not a selector step.")),
        }
    }

    /// Every option resolved, as a recipe records it.
    pub fn to_json(&self) -> Value {
        let s = |t: &str| Value::String(t.to_string());
        let num = |v: usize| Value::Number(v as f64);
        let opt = |v: Option<usize>| v.map_or(Value::Null, num);
        match self {
            Selector::FoldPls(f) => {
                let mut members = vec![
                    ("step".to_string(), s("FoldPLSSelector")),
                    ("Method".to_string(), s(f.method.name())),
                ];
                match f.top_k {
                    Some(k) => members.push(("TopK".to_string(), num(k))),
                    None => members.push(("Threshold".to_string(), Value::Number(f.threshold))),
                }
                let mut model = vec![
                    ("NumComponents".to_string(), num(f.components)),
                    ("Scale".to_string(), Value::Bool(f.scale)),
                ];
                if let Support::Plsda(algorithm) = f.support {
                    model.insert(0, ("op".to_string(), s("plsda")));
                    let number = if algorithm == Algorithm::Ikpls2 { 2 } else { 1 };
                    model.push(("Algorithm".to_string(), num(number)));
                }
                members.push(("SupportModel".to_string(), Value::Object(model)));
                Value::Object(members)
            }
            Selector::IntervalPls(i) => Value::Object(vec![
                ("step".to_string(), s("IntervalPLSSelector")),
                ("Strategy".to_string(), s(i.strategy.name())),
                ("Width".to_string(), num(i.width)),
                ("Step".to_string(), opt(i.step)),
                ("MinIntervals".to_string(), num(i.min_intervals)),
                ("MaxIntervals".to_string(), opt(i.max_intervals)),
                (
                    "Components".to_string(),
                    Value::Array(i.components.iter().map(|c| num(*c)).collect()),
                ),
                ("NumFolds".to_string(), num(i.num_folds)),
                (
                    "ModelOptions".to_string(),
                    Value::Object(
                        [("Scale".to_string(), Value::Bool(i.scale))]
                            .into_iter()
                            .chain(
                                // (named only where it is not the default, as pls() does)
                                (i.algorithm != PlsAlgorithm::default())
                                    .then(|| ("Algorithm".to_string(), s(i.algorithm.name()))),
                            )
                            .collect(),
                    ),
                ),
            ]),
            Selector::Cars(c) => Value::Object(vec![
                ("step".to_string(), s("CARSSelector")),
                ("NumIterations".to_string(), num(c.num_iterations)),
                ("StopIteration".to_string(), opt(c.stop_iteration)),
                ("NumComponents".to_string(), num(c.num_components)),
                ("NumFolds".to_string(), num(c.num_folds)),
                (
                    "SampleFraction".to_string(),
                    Value::Number(c.sample_fraction),
                ),
                ("Seed".to_string(), Value::Number(c.seed as f64)),
                ("GroupField".to_string(), s(&c.group_field)),
                ("ReturnSamples".to_string(), Value::Bool(c.return_samples)),
            ]),
            Selector::Mcuve(m) => {
                let mut members = vec![("step".to_string(), s("MCUVESelector"))];
                match m.top_k {
                    Some(k) => members.push(("TopK".to_string(), num(k))),
                    None => members.push(("Threshold".to_string(), Value::Number(m.threshold))),
                }
                members.extend([
                    ("NumComponents".to_string(), num(m.num_components)),
                    ("Scale".to_string(), Value::Bool(m.scale)),
                    ("NumResamples".to_string(), num(m.num_resamples)),
                    (
                        "SampleFraction".to_string(),
                        Value::Number(m.sample_fraction),
                    ),
                    ("Seed".to_string(), Value::Number(m.seed as f64)),
                    ("GroupField".to_string(), s(&m.group_field)),
                    ("ReturnSamples".to_string(), Value::Bool(m.return_samples)),
                ]);
                Value::Object(members)
            }
            Selector::Spa(p) => Value::Object(vec![
                ("step".to_string(), s("SPASelector")),
                ("NumVariables".to_string(), num(p.num_variables)),
                ("StartIndex".to_string(), opt(p.start_index)),
            ]),
            // ---- selection workflows
            Selector::CovSel(c) => Value::Object(vec![
                ("step".to_string(), s("CovSelSelector")),
                ("TopK".to_string(), num(c.top_k)),
                ("ScaleResponses".to_string(), Value::Bool(c.scale_responses)),
                (
                    "ResponseWeights".to_string(),
                    Value::Array(
                        c.response_weights
                            .iter()
                            .map(|w| Value::Number(*w))
                            .collect(),
                    ),
                ),
            ]),
            Selector::RecursivePls(r) => Value::Object(vec![
                ("step".to_string(), s("RecursivePLSSelector")),
                ("NumComponents".to_string(), num(r.components)),
                ("MaxIterations".to_string(), num(r.max_iterations)),
                ("Threshold".to_string(), Value::Number(r.threshold)),
                ("Tolerance".to_string(), Value::Number(r.tolerance)),
            ]),
        }
    }

    /// PATworks' class name.
    pub fn name(&self) -> &'static str {
        match self {
            Selector::FoldPls(_) => "FoldPLSSelector",
            Selector::IntervalPls(_) => "IntervalPLSSelector",
            Selector::Cars(_) => "CARSSelector",
            Selector::Mcuve(_) => "MCUVESelector",
            Selector::Spa(_) => "SPASelector",
            Selector::CovSel(_) => "CovSelSelector",
            Selector::RecursivePls(_) => "RecursivePLSSelector",
        }
    }

    /// The selector's `GroupField` ("" for none).
    pub fn group_field(&self) -> &str {
        match self {
            Selector::Cars(c) => &c.group_field,
            Selector::Mcuve(m) => &m.group_field,
            _ => "",
        }
    }

    /// Fit on the selector's input rows and their responses (`None` only for
    /// a selector that reads none): what it chose.
    pub fn fit(
        &self,
        input: &Mat,
        y: Option<&Mat>,
        groups: Option<&[u64]>,
        input_columns: Vec<usize>,
    ) -> Result<SelectorFit> {
        let base = |kind: &'static str, mask: Vec<bool>| SelectorFit {
            kind,
            input_columns: input_columns.clone(),
            input_names: None,
            branch: None,
            mask,
            scores: Vec::new(),
            selected_intervals: Vec::new(),
            best_components: None,
            details: Value::Null,
            selection_order: Vec::new(),
        };
        let all = || y.ok_or_else(|| no_responses(self.name()));
        let one = || one_response(all()?, self.name());
        Ok(match self {
            Selector::FoldPls(f) => {
                let y = all()?;
                let (scores, mask) = if y.cols > 1 {
                    f.fit_several(input, y)?
                } else {
                    let fitted = f.fit(input, &y.data)?;
                    (fitted.scores, fitted.mask)
                };
                SelectorFit {
                    scores,
                    ..base("FoldPLSSelector", mask)
                }
            }
            Selector::IntervalPls(i) => {
                let fitted = i.fit_several(input, all()?)?;
                SelectorFit {
                    selected_intervals: fitted.selected_intervals,
                    best_components: Some(fitted.best_components),
                    ..base("IntervalPLSSelector", fitted.mask)
                }
            }
            Selector::Cars(c) => {
                let fitted = c.fit(input, one()?, groups)?;
                SelectorFit {
                    details: fitted.details(),
                    ..base("CARSSelector", fitted.mask)
                }
            }
            Selector::Mcuve(m) => {
                let fitted = m.fit(input, all()?, groups)?;
                SelectorFit {
                    details: fitted.details(),
                    scores: fitted.feature_scores,
                    ..base("MCUVESelector", fitted.mask)
                }
            }
            Selector::Spa(p) => {
                let fitted = p.fit(input)?;
                SelectorFit {
                    details: fitted.details(),
                    ..base("SPASelector", fitted.mask)
                }
            }
            // ---- selection workflows
            Selector::CovSel(c) => {
                let fitted = crate::covsel::fit(input, all()?, c)?;
                SelectorFit {
                    selection_order: fitted.selection_order,
                    ..base("CovSelSelector", fitted.mask)
                }
            }
            Selector::RecursivePls(r) => {
                let fitted = crate::recursive_pls::fit(input, one()?, r)?;
                let last = fitted.weight_path.rows - 1;
                SelectorFit {
                    scores: fitted.weight_path.row(last).to_vec(),
                    ..base("RecursivePLSSelector", fitted.mask)
                }
            }
        })
    }
}

/// An option of a CARS, MC-UVE or SPA step with the MATLAB validators of its
/// `arguments` block (their identifiers, as PATworks raises them).
fn checked(o: &Opts, key: &str, rules: &[Validator]) -> Result<Option<f64>> {
    match o.number(key)? {
        None => Ok(None),
        Some(v) => validate_number(key, v, rules).map(|_| Some(v)),
    }
}

/// `{mustBeInteger, mustBePositive, mustBeFinite}` counts.
const POSITIVE_COUNT: [Validator; 3] = [Validator::Integer, Validator::Positive, Validator::Finite];
/// `{mustBeInteger, mustBeFinite, mustBeGreaterThanOrEqual(x, 2)}` counts.
const AT_LEAST_TWO: [Validator; 3] = [
    Validator::Integer,
    Validator::Finite,
    Validator::GreaterThanOrEqual(2.0),
];

/// A validated count; above 1e9 (the bound of the other steps' counts) it is
/// refused, so that a count cannot run the engine for ever.
fn count(v: Option<f64>) -> Result<Option<usize>> {
    match v {
        Some(x) if x > 1e9 => Err(option_error(format!(
            "Counts above 1e9 are not supported; got {x}."
        ))),
        other => Ok(other.map(|x| x as usize)),
    }
}

fn cars_from_json(value: &Value) -> Result<CarsSelector> {
    let o = Opts {
        value,
        what: "CARSSelector",
    };
    o.only(&[
        "NumIterations",
        "StopIteration",
        "NumComponents",
        "NumFolds",
        "SampleFraction",
        "Seed",
        "GroupField",
        "ReturnSamples",
    ])?;
    let d = CarsSelector::default();
    let selector = CarsSelector {
        num_iterations: count(checked(&o, "NumIterations", &AT_LEAST_TWO)?)?
            .unwrap_or(d.num_iterations),
        stop_iteration: count(checked(&o, "StopIteration", &POSITIVE_COUNT)?)?,
        num_components: count(checked(&o, "NumComponents", &POSITIVE_COUNT)?)?
            .unwrap_or(d.num_components),
        num_folds: count(checked(&o, "NumFolds", &AT_LEAST_TWO)?)?.unwrap_or(d.num_folds),
        sample_fraction: checked(
            &o,
            "SampleFraction",
            &[Validator::GreaterThan(0.0), Validator::LessThanOrEqual(1.0)],
        )?
        .unwrap_or(d.sample_fraction),
        seed: checked(&o, "Seed", &SEED_RULES)?.map_or(d.seed, |s| s as u32),
        group_field: o.text("GroupField", "")?,
        return_samples: o.flag("ReturnSamples", false)?,
    };
    selector.validate()?;
    Ok(selector)
}

fn mcuve_from_json(value: &Value) -> Result<McuveSelector> {
    let o = Opts {
        value,
        what: "MCUVESelector",
    };
    o.only(&[
        "TopK",
        "Threshold",
        "NumComponents",
        "Scale",
        "NumResamples",
        "SampleFraction",
        "Seed",
        "GroupField",
        "ReturnSamples",
    ])?;
    let d = McuveSelector::default();
    McuveSelector::new(
        count(checked(
            &o,
            "TopK",
            &[Validator::Finite, Validator::Integer, Validator::Positive],
        )?)?,
        checked(
            &o,
            "Threshold",
            &[Validator::Finite, Validator::Nonnegative],
        )?,
        count(checked(&o, "NumComponents", &POSITIVE_COUNT)?)?.unwrap_or(d.num_components),
        o.flag("Scale", false)?,
        count(checked(&o, "NumResamples", &AT_LEAST_TWO)?)?.unwrap_or(d.num_resamples),
        checked(
            &o,
            "SampleFraction",
            &[Validator::GreaterThan(0.0), Validator::LessThan(1.0)],
        )?
        .unwrap_or(d.sample_fraction),
        checked(&o, "Seed", &SEED_RULES)?.map_or(d.seed, |s| s as u32),
        o.text("GroupField", "")?,
        o.flag("ReturnSamples", false)?,
    )
}

fn spa_from_json(value: &Value) -> Result<SpaSelector> {
    let o = Opts {
        value,
        what: "SPASelector",
    };
    o.only(&["NumVariables", "StartIndex"])?;
    // StartIndex is 0-based here: PATworks' 1-based value is StartIndex + 1,
    // which must pass {mustBeInteger, mustBePositive, mustBeFinite}.
    let start = o.number("StartIndex")?;
    if let Some(s) = start {
        validate_number(
            "StartIndex + 1 (PATworks' 1-based StartIndex)",
            s + 1.0,
            &POSITIVE_COUNT,
        )?;
    }
    let selector = SpaSelector {
        num_variables: count(checked(&o, "NumVariables", &POSITIVE_COUNT)?)?.unwrap_or(2),
        start_index: count(start)?,
    };
    selector.validate()?;
    Ok(selector)
}

/// Whether a JSON list of steps holds a selector, an orthogonal filter, a
/// step of [`crate::smoothers`], PCA or a composite (a chain, not a plain [`Preprocessing`]).
pub fn has_selector(value: &Value) -> bool {
    value.as_array().is_some_and(|items| {
        items.iter().any(|v| {
            selector_name(v).is_some()
                || crate::prep_completions::step_name(v).is_some()
                || filter_name(v).is_some()
                || crate::smoothers::step_name(v).is_some()
                || crate::pca_step::is_pca(v)
                || crate::compose::step_name(v).is_some()
        })
    })
}

/// A fitted orthogonal filter of a chain.
#[derive(Clone, Debug, PartialEq)]
pub struct FilterFit {
    /// The filter's input variables as columns of the chain's input; empty
    /// after a feature step, where `input_names` has them.
    pub input_columns: Vec<usize>,
    pub input_names: Option<Vec<String>>,
    /// The branch it stands in (`outer__inner` when nested).
    pub branch: Option<String>,
    pub fitted: FittedFilter,
}

/// A smoother's calibration output must be finite for the steps after it
/// (OPLEC returns NaN rows for non-positive path lengths, SIMCADerivative
/// "nan" pads with NaN): an error naming the first such row, with the
/// step's fit warnings (OPLEC's NonPositivePathLength) as the cause.
fn smoother_output_finite(fitted: &crate::smoothers::FittedSmoother, out: &Mat) -> Result<()> {
    if let Some(i) = (0..out.rows).find(|&i| out.row(i).iter().any(|v| !v.is_finite())) {
        let mut message = format!(
            "{} gave NaN or infinite values in row {i} (0-based)",
            fitted.step.name()
        );
        if fitted.warnings.is_empty() {
            message.push('.');
        } else {
            message.push_str(": ");
            message.push_str(&fitted.warnings.join(" "));
        }
        return Err(Error::new("patworks:preprocessing:NonFiniteOutput", message).at_row(i));
    }
    Ok(())
}

/// A row OPLEC cannot correct (a non-positive path length) stops the chain
/// directly after OPLEC: it leaves as NaN, and a FittedImputer after it would
/// fill it with the calibration means and give a plausible prediction.
/// PATworks warns; its next finite check then stops, but not an imputer.
fn oplec_rows_corrected(
    fitted: &crate::smoothers::FittedSmoother,
    input: &Mat,
    out: &Mat,
) -> Result<()> {
    if !matches!(fitted.step, crate::smoothers::Smoother::Oplec { .. }) {
        return Ok(());
    }
    let failed = |i: &usize| {
        out.row(*i).iter().any(|v| v.is_nan()) && input.row(*i).iter().all(|v| v.is_finite())
    };
    match (0..out.rows).find(failed) {
        Some(i) => Err(Error::new(
            "patworks:preprocessing:NonPositivePathLength",
            format!(
                "OPLEC cannot correct row {i} (0-based): its estimated path-length factor is not positive."
            ),
        )
        .at_row(i)),
        None => Ok(()),
    }
}

/// What a fitted selector chose.
#[derive(Clone, Debug, PartialEq)]
pub struct SelectorFit {
    /// "FoldPLSSelector" or "IntervalPLSSelector".
    pub kind: &'static str,
    /// The selector's input variables as columns of the chain's input; empty
    /// after a feature step, where `input_names` has them.
    pub input_columns: Vec<usize>,
    pub input_names: Option<Vec<String>>,
    /// The branch it stands in (`outer__inner` when nested).
    pub branch: Option<String>,
    /// Kept positions among its input variables (`getSupport`).
    pub mask: Vec<bool>,
    /// FoldPLSSelector: `FeatureScores`.
    pub scores: Vec<f64>,
    /// IntervalPLSSelector: `SelectedIntervals` (0-based windows of its input).
    pub selected_intervals: Vec<usize>,
    /// IntervalPLSSelector: `BestNumComponents`.
    pub best_components: Option<usize>,
    /// CARSSelector, MCUVESelector, SPASelector: their fitted properties
    /// (Path, BestIteration, coefficient moments, ProjectionOrder, ...) as
    /// JSON, indices among the selector's input variables; Null otherwise.
    pub details: Value,
    /// CovSelSelector: `SelectionOrder` (0-based positions of its input).
    pub selection_order: Vec<usize>,
}

#[derive(Clone, Debug)]
enum FittedItem {
    Steps(FittedPreprocessing),
    Mask(Vec<usize>),
    /// Index into `FittedChain::filters`.
    Filter(usize),
    Smoother(crate::smoothers::FittedSmoother),
    Prep(Box<crate::prep_completions::FittedPrep>),
    Pca(Box<crate::pca_model::PcaModel>),
    Composite(crate::compose::FittedComposite),
}

/// A fitted chain.
#[derive(Clone, Debug)]
pub struct FittedChain {
    items: Vec<FittedItem>,
    pub columns_in: usize,
    /// What the outputs are: their number, the input column of each (or none,
    /// after a feature step), axis and names.
    pub layout: Layout,
    /// Every selector and filter, those of branches at their place.
    pub selectors: Vec<SelectorFit>,
    pub filters: Vec<FilterFit>,
    /// The columns that reach each item.
    before: Vec<Layout>,
}

/// Sum of squares of `x` about its column means.
fn centred_squares(x: &Mat) -> f64 {
    let mean = x.column_means();
    (0..x.rows)
        .map(|i| {
            x.row(i)
                .iter()
                .zip(&mean)
                .map(|(v, m)| (v - m) * (v - m))
                .sum::<f64>()
        })
        .sum()
}

/// Group codes of the rows, checked against the row count.
pub(crate) fn check_groups(groups: Option<&[usize]>, rows: usize) -> Result<()> {
    match groups {
        Some(g) if g.len() != rows => Err(Error::new(
            "patworks:preprocessing:SampleIDsSize",
            format!(
                "Groups must have one value per sample: {rows} rows, {} groups.",
                g.len()
            ),
        )),
        _ => Ok(()),
    }
}

/// A step that needs numeric responses where there are none.
pub(crate) fn no_responses(step: &str) -> Error {
    Error::new(
        "patworks:preprocessing:MissingResponse",
        format!("{step} learns from numeric reference values, and there are none here (class labels are not reference values). Leave it out, or select or correct the variables first, on a response you choose."),
    )
}

/// The one response of `y`, for a step that learns from no more.
pub(crate) fn one_response<'a>(y: &'a Mat, step: &str) -> Result<&'a [f64]> {
    if y.cols == 1 {
        return Ok(&y.data);
    }
    Err(Error::new(
        "patworks:regression:ResponseSize",
        format!("{step} learns from one response; got {}.", y.cols),
    ))
}

/// One response as the n x 1 matrix that a chain is fitted with.
pub(crate) fn one_column(y: &[f64]) -> Mat {
    Mat {
        rows: y.len(),
        cols: 1,
        data: y.to_vec(),
    }
}

impl ChainItem {
    /// PATworks' class name (of the first plain step).
    pub fn name(&self) -> &'static str {
        match self {
            ChainItem::Steps(p) => p.steps.first().map_or("Pipeline", Step::name),
            ChainItem::Selector(s) => s.name(),
            ChainItem::Filter(f) => f.name(),
            ChainItem::Smoother(s) => s.name(),
            ChainItem::Prep(p) => p.name(),
            ChainItem::Pca(_) => "PCA",
            ChainItem::Composite(c) => c.name(),
        }
    }

    /// This leading step (one of [`Chain::leading`]) applied to `input`, on
    /// its own: what it gives and the columns after it. As inside
    /// [`Chain::fit_from`], refusals included.
    pub(crate) fn apply_once(&self, input: &Mat, state: &State) -> Result<(Mat, State)> {
        match self {
            ChainItem::Steps(p) => {
                state.check_positions(&p.steps)?;
                let (fitted, out) = p.fit_transform(input, state.layout.axis.as_deref())?;
                Ok((out, state.after_steps(&fitted)))
            }
            // (It learns no response: is_rowwise.)
            ChainItem::Smoother(s) => {
                fit_smoother(s, input, None, state).map(|(_, out, after)| (out, after))
            }
            _ => unreachable!("Chain::leading gives plain steps and smoothers"),
        }
    }

    /// Whether the item itself reads the responses (a composite: see
    /// [`Chain::uses_responses`]).
    fn uses_responses(&self) -> bool {
        match self {
            ChainItem::Selector(s) => !matches!(s, Selector::Spa(_)),
            ChainItem::Filter(f) => f.uses_response(),
            ChainItem::Smoother(s) => s.needs_responses(),
            _ => false,
        }
    }

    /// Whether the responses it reads are numbers. A FoldPLSSelector with a
    /// PLS-DA reads the codes of the classes, a value for each row.
    fn uses_numbers(&self) -> bool {
        self.uses_responses()
            && !matches!(self, ChainItem::Selector(Selector::FoldPls(f)) if f.support != Support::Pls)
    }

    /// Whether the item gives features of its own number, which
    /// [`Chain::widest_output`] can only bound before the fit.
    fn gives_features(&self) -> bool {
        matches!(
            self,
            ChainItem::Pca(_)
                | ChainItem::Composite(_)
                | ChainItem::Smoother(crate::smoothers::Smoother::SpectralBandFeatures { .. })
        )
    }
}

/// A smoother fitted on `input`, its output there, and the columns after it.
fn fit_smoother(
    s: &crate::smoothers::Smoother,
    input: &Mat,
    y: Option<&Mat>,
    state: &State,
) -> Result<(crate::smoothers::FittedSmoother, Mat, State)> {
    state.check_background(s)?;
    let y = y.filter(|_| s.needs_responses());
    let fitted = s
        .fit(input, y, state.layout.axis.as_deref())
        .map_err(|e| state.background_was_cut(e))?;
    let out = fitted.transform(input)?;
    smoother_output_finite(&fitted, &out)?;
    let after = match fitted.kept() {
        // SIMCADerivative "crop": later filters' nuisance matrices are cut to
        // the kept variables, as after a selector.
        Some(positions) if positions.len() != input.cols => state.selected(&positions),
        Some(_) => state.clone(),
        None => state.computed(fitted.feature_names()),
    };
    Ok((fitted, out, after))
}

impl Chain {
    /// The leading steps, one by one, that treat every spectrum by itself and
    /// learn nothing from the others: what may be applied once to all rows
    /// before a refit on some of them. Plain steps, and the smoothers that
    /// keep the variables (SIMCADerivative and SpectralBandFeatures change
    /// them and stay where they are).
    pub(crate) fn leading(&self) -> Vec<ChainItem> {
        use crate::smoothers::Smoother;
        let mut out = Vec::new();
        for item in &self.items {
            match item {
                ChainItem::Steps(p) => {
                    let split = p.rowwise_prefix();
                    out.extend(
                        p.steps[..split]
                            .iter()
                            .map(|s| ChainItem::Steps(Preprocessing::new(vec![s.clone()]))),
                    );
                    if split < p.steps.len() {
                        break;
                    }
                }
                ChainItem::Smoother(s)
                    if s.is_rowwise()
                        && !matches!(
                            s,
                            Smoother::SimcaDerivative { .. }
                                | Smoother::SpectralBandFeatures { .. }
                        ) =>
                {
                    out.push(item.clone())
                }
                _ => break,
            }
        }
        out
    }

    /// The chain without its first `count` steps ([`Chain::leading`]'s).
    pub(crate) fn without_leading(&self, mut count: usize) -> Chain {
        let mut items = Vec::new();
        for item in &self.items {
            match item {
                ChainItem::Steps(p) => {
                    let gone = count.min(p.steps.len());
                    count -= gone;
                    if gone < p.steps.len() {
                        items.push(ChainItem::Steps(Preprocessing::new(
                            p.steps[gone..].to_vec(),
                        )));
                    }
                }
                _ if count > 0 => count -= 1,
                _ => items.push(item.clone()),
            }
        }
        Chain { items }
    }

    /// A JSON array of step objects. Steps that compute features (PCA,
    /// SpectralBandFeatures and the composites) leave outputs without a
    /// wavelength: a caller reads [`FittedChain::layout`], whose
    /// [`Layout::columns`] is `None` after one.
    pub fn from_json(value: &Value) -> Result<Chain> {
        Chain::from_json_with(value, &[])
    }

    /// [`Chain::from_json`] with the filters' nuisance matrices passed beside
    /// the JSON (see `Filter::from_json_with`).
    /// Filters, in branches and in other chains too, may share a matrix.
    pub fn from_json_with(value: &Value, matrices: &[Rc<Mat>]) -> Result<Chain> {
        let items = value.as_array().ok_or_else(|| {
            Error::new(
                "patworks:preprocessing:InvalidOption",
                "Preprocessing must be a list of steps.",
            )
        })?;
        let mut chain = Chain::default();
        let mut pending: Vec<Step> = Vec::new();
        for item in items {
            // ---- steps that compute features
            let feature_item = if crate::pca_step::is_pca(item) {
                Some(ChainItem::Pca(crate::pca_step::from_json(item)?))
            } else if crate::compose::step_name(item).is_some() {
                let mut branch = |steps: &Value| Chain::from_json_with(steps, matrices);
                Some(ChainItem::Composite(crate::compose::Composite::from_json(
                    item,
                    &mut branch,
                )?))
            } else {
                None
            };
            if let Some(feature_item) = feature_item {
                if !pending.is_empty() {
                    chain
                        .items
                        .push(ChainItem::Steps(Preprocessing::new(std::mem::take(
                            &mut pending,
                        ))));
                }
                chain.items.push(feature_item);
                continue;
            }
            // ---- GroupCenter, FittedImputer, VIPSelector, SRSelector (crate::prep_completions)
            if crate::prep_completions::step_name(item).is_some() {
                if !pending.is_empty() {
                    chain
                        .items
                        .push(ChainItem::Steps(Preprocessing::new(std::mem::take(
                            &mut pending,
                        ))));
                }
                chain.items.push(ChainItem::Prep(
                    crate::prep_completions::PrepStep::from_json(item)?,
                ));
                continue;
            }
            // ---- smoothers (crate::smoothers): their own chain items.
            if crate::smoothers::step_name(item).is_some() {
                if !pending.is_empty() {
                    chain
                        .items
                        .push(ChainItem::Steps(Preprocessing::new(std::mem::take(
                            &mut pending,
                        ))));
                }
                chain
                    .items
                    .push(ChainItem::Smoother(crate::smoothers::Smoother::from_json(
                        item,
                    )?));
                continue;
            }
            // ---- end smoothers
            if filter_name(item).is_some() {
                if !pending.is_empty() {
                    chain
                        .items
                        .push(ChainItem::Steps(Preprocessing::new(std::mem::take(
                            &mut pending,
                        ))));
                }
                chain
                    .items
                    .push(ChainItem::Filter(Filter::from_json_with(item, matrices)?));
            } else if selector_name(item).is_some() {
                if !pending.is_empty() {
                    chain
                        .items
                        .push(ChainItem::Steps(Preprocessing::new(std::mem::take(
                            &mut pending,
                        ))));
                }
                chain
                    .items
                    .push(ChainItem::Selector(Selector::from_json(item)?));
            } else {
                pending.push(Step::from_json(item)?);
            }
        }
        if !pending.is_empty() {
            chain
                .items
                .push(ChainItem::Steps(Preprocessing::new(pending)));
        }
        Ok(chain)
    }

    /// The steps with every option resolved, as JSON.
    pub fn to_json(&self) -> Value {
        let mut out = Vec::new();
        for item in &self.items {
            match item {
                ChainItem::Steps(p) => out.extend(p.steps.iter().map(Step::to_json)),
                ChainItem::Selector(s) => out.push(s.to_json()),
                ChainItem::Filter(f) => out.push(f.to_json()),
                ChainItem::Smoother(s) => out.push(s.to_json()),
                ChainItem::Prep(s) => out.push(s.to_json()),
                ChainItem::Pca(o) => out.push(crate::pca_step::to_json(o)),
                ChainItem::Composite(c) => out.push(c.to_json()),
            }
        }
        Value::Array(out)
    }

    /// The first item, in branches too, that `test` holds for.
    pub fn find_item(&self, test: &dyn Fn(&ChainItem) -> bool) -> Option<&ChainItem> {
        self.items.iter().find_map(|item| match item {
            _ if test(item) => Some(item),
            ChainItem::Composite(c) => c.chains().find_map(|b| b.find_item(test)),
            _ => None,
        })
    }

    /// The step, in branches too, that holds a model fitted before
    /// (VIPSelector, SRSelector): any refitting of the chain would leak.
    pub fn holds_fitted_model(&self) -> Option<&'static str> {
        self.find_item(&|i| matches!(i, ChainItem::Prep(p) if p.holds_fitted_model()))
            .map(ChainItem::name)
    }

    /// The step, in branches too, that learns from numeric responses.
    pub fn uses_responses(&self) -> Option<&'static str> {
        self.find_item(&ChainItem::uses_responses)
            .map(ChainItem::name)
    }

    /// [`Chain::uses_responses`], but not for a step that learns the classes.
    pub fn uses_numbers(&self) -> Option<&'static str> {
        self.find_item(&ChainItem::uses_numbers)
            .map(ChainItem::name)
    }

    /// An upper bound of the number of outputs for `input` columns, before
    /// anything is fitted. Only PCA, band features and composites move it:
    /// the other steps never widen the data, and what they drop is known
    /// after the fit.
    pub fn widest_output(&self, input: usize) -> usize {
        self.items.iter().fold(input, |width, item| match item {
            ChainItem::Pca(o) => crate::pca_step::widest_output(o, width),
            ChainItem::Smoother(crate::smoothers::Smoother::SpectralBandFeatures {
                bands,
                measures,
                ..
            }) => bands.len() * measures.len(),
            ChainItem::Composite(c) => c.widest_output(width),
            _ => width,
        })
    }

    /// Fit every step on `x` (and selectors with `y`) and return the fitted
    /// chain with the transformed `x`.
    pub fn fit_transform(
        &self,
        x: &Mat,
        y: &[f64],
        axis: Option<&[f64]>,
    ) -> Result<(FittedChain, Mat)> {
        self.fit_transform_grouped(x, y, axis, None)
    }

    /// `fit_transform` with a group code per row of `x`: the labels that
    /// selectors with a `GroupField` draw by (without them they raise their
    /// Groups error), and PATworks' `SampleIDs` of the fitted rows, which GLSW
    /// `Mode="grouped"` without `XExternal` groups the rows by.
    pub fn fit_transform_grouped(
        &self,
        x: &Mat,
        y: &[f64],
        axis: Option<&[f64]>,
        groups: Option<&[usize]>,
    ) -> Result<(FittedChain, Mat)> {
        self.fit_transform_several(x, &one_column(y), axis, groups)
    }

    /// `fit_transform_grouped` with several responses, a row of `y` per row
    /// of `x`.
    pub fn fit_transform_several(
        &self,
        x: &Mat,
        y: &Mat,
        axis: Option<&[f64]>,
        groups: Option<&[usize]>,
    ) -> Result<(FittedChain, Mat)> {
        self.fit_from(x, Some(y), groups, State::input(x.cols, axis))
    }

    /// Fit on columns that are already the outputs of something (`state`): the
    /// steps hoisted out of a cross-validation, or the columns of a branch.
    /// Without `y` a step that learns from the responses is refused.
    pub(crate) fn fit_from(
        &self,
        x: &Mat,
        y: Option<&Mat>,
        groups: Option<&[usize]>,
        mut state: State,
    ) -> Result<(FittedChain, Mat)> {
        check_groups(groups, x.rows)?;
        if let (None, Some(step)) = (y, self.uses_responses()) {
            return Err(no_responses(step));
        }
        if let Some(y) = y.filter(|y| y.rows != x.rows) {
            return Err(Error::new(
                "patworks:regression:ResponseSize",
                format!(
                    "Responses must have one value per sample: {} rows, {} responses.",
                    x.rows, y.rows
                ),
            ));
        }
        let mut current: Option<Mat> = None;
        let mut items = Vec::with_capacity(self.items.len());
        let mut selectors = Vec::new();
        let mut filters: Vec<FilterFit> = Vec::new();
        let mut before = Vec::with_capacity(self.items.len());
        for item in &self.items {
            let input = current.as_ref().unwrap_or(x);
            before.push(state.layout.clone());
            match item {
                ChainItem::Filter(filter) => {
                    let filter = state.cut_filter(filter)?;
                    let fitted = filter.fit(input, y, groups)?;
                    let out = fitted.transform(input)?;
                    if let Some(i) =
                        (0..out.rows).find(|&i| out.row(i).iter().any(|v| !v.is_finite()))
                    {
                        return Err(Error::new(
                            "patworks:preprocessing:NonFiniteOutput",
                            format!(
                                "{} gave NaN or infinite values in row {i} (0-based).",
                                filter.name()
                            ),
                        ));
                    }
                    // A filter that leaves only rounding noise (all the
                    // variation removed: too many components for these rows)
                    // would let the model fit that noise: predictions of
                    // 1e14. Refused (a port addition; PATworks has no guard).
                    let (before, after) = (centred_squares(input), centred_squares(&out));
                    if before > 0.0 && after <= 1e-20 * before {
                        // GLSW shrinks rather than removes: a tiny Alpha on all
                        // directions leaves nothing; fewer components keep the rest.
                        let advice = match filter {
                            Filter::Glsw(_) => "Use a larger Alpha or fewer components.",
                            _ => "Use fewer components or more rows.",
                        };
                        return Err(Error::new(
                            "patworks:preprocessing:NoVariationLeft",
                            format!(
                                "{} removed all the variation of the {} rows it was fitted on (retained {after:.1e} of {before:.1e}); a model after it would fit rounding noise. {advice}",
                                filter.name(),
                                input.rows
                            ),
                        ));
                    }
                    items.push(FittedItem::Filter(filters.len()));
                    filters.push(FilterFit {
                        input_columns: state.layout.columns.clone().unwrap_or_default(),
                        input_names: state.layout.names.clone(),
                        branch: None,
                        fitted,
                    });
                    current = Some(out);
                }
                ChainItem::Steps(p) => {
                    state.check_positions(&p.steps)?;
                    let (fitted, out) = p.fit_transform(input, state.layout.axis.as_deref())?;
                    state = state.after_steps(&fitted);
                    items.push(FittedItem::Steps(fitted));
                    current = Some(out);
                }
                ChainItem::Smoother(s) => {
                    let (fitted, out, after) = fit_smoother(s, input, y, &state)?;
                    state = after;
                    items.push(FittedItem::Smoother(fitted));
                    current = Some(out);
                }
                ChainItem::Prep(step) => {
                    let (fitted, out) = step.fit(input, groups, state.layout.axis.as_deref())?;
                    if let Some((kind, mask, scores, positions)) = fitted.selected() {
                        if positions.is_empty() {
                            return Err(Error::new(
                                "patworks:featureSelection:NoFeaturesSelected",
                                format!("{kind}: no variables meet the selection criteria."),
                            ));
                        }
                        selectors.push(SelectorFit {
                            kind,
                            input_columns: state.layout.columns.clone().unwrap_or_default(),
                            input_names: state.layout.names.clone(),
                            branch: None,
                            mask: mask.to_vec(),
                            scores: scores.to_vec(),
                            selected_intervals: Vec::new(),
                            best_components: None,
                            details: Value::Null,
                            selection_order: Vec::new(),
                        });
                        state = state.selected(positions);
                    }
                    items.push(FittedItem::Prep(Box::new(fitted)));
                    current = Some(out);
                }
                ChainItem::Selector(s) => {
                    let labels: Option<Vec<u64>> =
                        groups.map(|g| g.iter().map(|&v| v as u64).collect());
                    let mut fit = s.fit(
                        input,
                        y,
                        labels.as_deref(),
                        state.layout.columns.clone().unwrap_or_default(),
                    )?;
                    fit.input_names = state.layout.names.clone();
                    let positions: Vec<usize> =
                        (0..fit.mask.len()).filter(|&j| fit.mask[j]).collect();
                    if positions.is_empty() {
                        return Err(Error::new(
                            "patworks:featureSelection:NoFeaturesSelected",
                            format!("{}: no variables meet the selection criteria.", fit.kind),
                        ));
                    }
                    let all: Vec<usize> = (0..input.rows).collect();
                    let out = gather(input, &all, &positions);
                    state = state.selected(&positions);
                    items.push(FittedItem::Mask(positions));
                    selectors.push(fit);
                    current = Some(out);
                }
                ChainItem::Pca(options) => {
                    crate::pca_step::check(options)?;
                    crate::compose::require_finite("PCA", input)?;
                    let fitted = crate::pca_model::PcaModel::fit(input, options)?;
                    let (out, _) = fitted.transform(input, None)?;
                    state = state.computed((0..out.cols).map(|a| format!("pca{a}")).collect());
                    items.push(FittedItem::Pca(Box::new(fitted)));
                    current = Some(out);
                }
                ChainItem::Composite(c) => {
                    let (fitted, out, after) = c.fit(input, y, groups, &state)?;
                    for b in &fitted.branches {
                        let Some(chain) = &b.chain else { continue };
                        let path = |inner: &Option<String>| {
                            Some(match inner {
                                Some(inner) => format!("{}__{inner}", b.name),
                                None => b.name.clone(),
                            })
                        };
                        selectors.extend(chain.selectors.iter().cloned().map(|s| SelectorFit {
                            branch: path(&s.branch),
                            ..s
                        }));
                        filters.extend(chain.filters.iter().cloned().map(|f| FilterFit {
                            branch: path(&f.branch),
                            ..f
                        }));
                    }
                    state = after;
                    items.push(FittedItem::Composite(fitted));
                    current = Some(out);
                }
            }
        }
        let out = current.unwrap_or_else(|| x.clone());
        Ok((
            FittedChain {
                items,
                columns_in: x.cols,
                layout: state.layout,
                selectors,
                filters,
                before,
            },
            out,
        ))
    }
}

impl FittedChain {
    /// Apply the fitted chain to new rows of the calibration width.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        self.transform_grouped(x, None)
    }

    /// [`FittedChain::transform`] with a group code per row of `x` (codes of
    /// the fit's coding; a code absent at fit is an unseen group), which
    /// GroupCenter in Mode "within" needs.
    pub fn transform_grouped(&self, x: &Mat, groups: Option<&[usize]>) -> Result<Mat> {
        check_groups(groups, x.rows)?;
        if x.cols != self.columns_in {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.columns_in, x.cols
                ),
            ));
        }
        let mut current: Option<Mat> = None;
        for item in &self.items {
            let input = current.as_ref().unwrap_or(x);
            current = Some(match item {
                FittedItem::Steps(f) => f.transform(input)?,
                FittedItem::Filter(k) => self.filters[*k].fitted.transform(input)?,
                FittedItem::Smoother(f) => {
                    let out = f.transform(input)?;
                    oplec_rows_corrected(f, input, &out)?;
                    out
                }
                FittedItem::Prep(f) => f.transform(input, groups)?,
                FittedItem::Pca(f) => {
                    crate::compose::require_finite("PCA", input)?;
                    f.transform(input, None)?.0
                }
                FittedItem::Composite(f) => f.transform(input, groups)?,
                FittedItem::Mask(positions) => {
                    let all: Vec<usize> = (0..input.rows).collect();
                    gather(input, &all, positions)
                }
            });
        }
        Ok(current.unwrap_or_else(|| x.clone()))
    }

    pub fn output_columns(&self) -> usize {
        self.layout.width
    }

    /// The fitted composites, in order (of this chain itself, not of its
    /// branches).
    pub fn composites(&self) -> Vec<&crate::compose::FittedComposite> {
        self.items
            .iter()
            .filter_map(|i| match i {
                FittedItem::Composite(f) => Some(f),
                _ => None,
            })
            .collect()
    }

    /// The fitted PCA steps, in order (of this chain itself).
    pub fn pca_items(&self) -> Vec<&crate::pca_model::PcaModel> {
        self.items
            .iter()
            .filter_map(|i| match i {
                FittedItem::Pca(f) => Some(&**f),
                _ => None,
            })
            .collect()
    }

    /// The fitted step of a chain of exactly one plain preprocessing step
    /// (the inverse transforms of [`crate::prep_completions`]), else `None`.
    pub fn single_step(&self) -> Option<&crate::preprocess::Fitted> {
        match self.items.as_slice() {
            [FittedItem::Steps(p)] if p.fitted.len() == 1 => p.fitted.first().map(|f| &**f),
            _ => None,
        }
    }

    /// A chain that ends in a PCA as the steps before it, for `transform` and
    /// `portable_stages` alone, with the columns that reach the PCA as its
    /// layout, and the PCA: an exported program has it as its model.
    pub fn split_scores(&self) -> Option<(FittedChain, crate::pca_model::PcaModel)> {
        let mut before = self.clone();
        match before.items.pop() {
            Some(FittedItem::Pca(model)) => {
                before.layout = before.before.pop()?;
                Some((before, *model))
            }
            _ => None,
        }
    }

    /// The first `count` steps, fitted as they are here, with the columns that
    /// come out of them, for `transform` (PATworks `transformThrough`).
    pub fn first(&self, count: usize) -> FittedChain {
        let mut out = FittedChain {
            items: Vec::new(),
            ..self.clone()
        };
        let mut left = count;
        for (item, before) in self.items.iter().zip(&self.before) {
            if left == 0 {
                out.layout = before.clone();
                break;
            }
            match item {
                FittedItem::Steps(f) if f.fitted.len() > left => {
                    let part = f.first(left);
                    out.layout = before.select(&part.kept);
                    out.layout.axis = part.axis.clone();
                    out.items.push(FittedItem::Steps(part));
                    break;
                }
                FittedItem::Steps(f) => left -= f.fitted.len(),
                _ => left -= 1,
            }
            out.items.push(item.clone());
        }
        out
    }

    /// What the plain steps learned ([`FittedPreprocessing::learned`]), with
    /// their places in the chain; not those inside a composite.
    pub fn learned(&self) -> String {
        let mut all = String::new();
        let mut at = 0;
        for item in &self.items {
            at += match item {
                FittedItem::Steps(f) => {
                    all.push_str(&f.learned(at));
                    f.fitted.len()
                }
                _ => 1,
            };
        }
        all
    }

    /// Every item as stages of an exported model (PATworks
    /// `io.internal.exportPlan`); a step without one is refused by name.
    pub fn portable_stages(&self) -> Result<Vec<crate::preprocess::portable::Stage>> {
        use crate::preprocess::portable::{component_scores, unsupported, Stage};
        let mut stages = Vec::new();
        let mut next = 1;
        for item in &self.items {
            // The steps before this item, whatever stages they became.
            let position = next;
            next += match item {
                FittedItem::Steps(f) => f.fitted.len(),
                _ => 1,
            };
            match item {
                FittedItem::Steps(f) => stages.extend(f.portable_stages(position)?),
                FittedItem::Mask(kept) => stages.push(Stage::Select(kept.clone()).checked()?),
                FittedItem::Filter(k) => stages.push(self.filters[*k].fitted.portable_stage()?),
                FittedItem::Smoother(f) => stages.extend(f.portable_stages(position)?),
                FittedItem::Prep(f) => stages.push(f.portable_stage(position)?),
                FittedItem::Pca(model) => stages.extend(component_scores(model)?),
                FittedItem::Composite(f) => return Err(unsupported(position, f.name(), "")),
            }
        }
        Ok(stages)
    }

    /// The fitted GroupCenter, FittedImputer, VIPSelector and SRSelector
    /// items, in order, those of branches at their place.
    pub fn prep_items(&self) -> Vec<&crate::prep_completions::FittedPrep> {
        self.items
            .iter()
            .flat_map(|i| match i {
                FittedItem::Prep(f) => vec![&**f],
                FittedItem::Composite(c) => c
                    .branches
                    .iter()
                    .filter_map(|b| b.chain.as_ref())
                    .flat_map(FittedChain::prep_items)
                    .collect(),
                _ => Vec::new(),
            })
            .collect()
    }
}

/// Leading row-by-row steps ([`Chain::leading`]) applied so far, one output
/// per step: a chain that begins as the one before it reuses the longest
/// common beginning.
#[derive(Default)]
pub(crate) struct Leading {
    steps: Vec<ChainItem>,
    outputs: Vec<(Mat, State)>,
    /// For one chain alone: only the last output is kept.
    once: bool,
}

impl Leading {
    pub fn for_one() -> Leading {
        Leading {
            once: true,
            ..Leading::default()
        }
    }

    /// `other` after the steps applied last, or `None` when one fails there.
    pub fn apply_to(&self, other: &Mat, axis: Option<&[f64]>) -> Option<Mat> {
        let mut state = State::input(other.cols, axis);
        let mut out: Option<Mat> = None;
        for step in &self.steps {
            let applied = step
                .apply_once(out.as_ref().unwrap_or(other), &state)
                .ok()?;
            (out, state) = (Some(applied.0), applied.1);
        }
        Some(out.unwrap_or_else(|| other.clone()))
    }

    /// `x` after the leading steps of `chain`, the columns there, and the
    /// rest of the chain.
    ///
    /// A plain step before any smoother that fails on a row is an error, as
    /// it always was here. From the first smoother on, the first step that
    /// fails and all after it stay in the rest: the refit that holds the row
    /// then fails, and says so.
    pub fn apply(
        &mut self,
        chain: &Chain,
        x: &Mat,
        axis: Option<&[f64]>,
    ) -> Result<(Mat, State, Chain)> {
        let leading = chain.leading();
        let common = self
            .steps
            .iter()
            .zip(&leading)
            .take_while(|(a, b)| a == b)
            .count();
        self.steps.truncate(common);
        self.outputs.truncate(common);
        for step in &leading[common..] {
            let start;
            let (input, state) = match self.outputs.last() {
                Some((m, s)) => (m, s),
                None => {
                    start = State::input(x.cols, axis);
                    (x, &start)
                }
            };
            match step.apply_once(input, state) {
                Ok(output) => {
                    self.steps.push(step.clone());
                    if let (true, Some(before)) = (self.once, self.outputs.last_mut()) {
                        before.0 = Mat::zeros(0, 0);
                    }
                    self.outputs.push(output);
                }
                Err(e) => {
                    let plain = |s: &ChainItem| matches!(s, ChainItem::Steps(_));
                    if plain(step) && self.steps.iter().all(plain) {
                        return Err(e);
                    }
                    break;
                }
            }
        }
        let rest = chain.without_leading(self.steps.len());
        let last = match self.once {
            true => self.outputs.pop(),
            false => self.outputs.last().cloned(),
        };
        let (x, state) = last.unwrap_or_else(|| (x.clone(), State::input(x.cols, axis)));
        Ok((x, state, rest))
    }
}

/// A chain to refit on many subsets of the same rows. Its leading row-by-row
/// steps learn nothing from other rows: they are applied once to all rows
/// ([`Leading`]), which gives the numbers of a refit on every subset.
pub(crate) struct SplitChain {
    /// All rows after the leading steps.
    pub x: Mat,
    /// What is refitted.
    pub rest: Chain,
    pub state: State,
}

impl SplitChain {
    pub fn new(chain: &Chain, x: &Mat, axis: Option<&[f64]>) -> Result<SplitChain> {
        // (The axis is checked whether or not a step reads it.)
        check_axis(x, axis)?;
        let (x, state, rest) = Leading::for_one().apply(chain, x, axis)?;
        Ok(SplitChain { x, rest, state })
    }

    /// The rest fitted on the rows `rows`, and these rows after it. `y` and
    /// `groups` have a value per row of the whole data, whose rows an error
    /// names.
    pub fn fit(
        &self,
        y: Option<&Mat>,
        groups: Option<&[usize]>,
        rows: &[usize],
    ) -> Result<(FittedChain, Mat)> {
        let y = y.map(|y| y.select_rows(rows));
        self.rest
            .fit_from(
                &self.x.select_rows(rows),
                y.as_ref(),
                pick_groups(groups, rows).as_deref(),
                self.state.clone(),
            )
            .map_err(|e| remap_row(e, rows))
    }

    /// The rows `rows` after the fitted rest.
    pub fn apply(
        &self,
        fitted: &FittedChain,
        groups: Option<&[usize]>,
        rows: &[usize],
    ) -> Result<Mat> {
        fitted
            .transform_grouped(
                &self.x.select_rows(rows),
                pick_groups(groups, rows).as_deref(),
            )
            .map_err(|e| remap_row(e, rows))
    }
}

pub(crate) fn pick_groups(groups: Option<&[usize]>, rows: &[usize]) -> Option<Vec<usize>> {
    groups.map(|g| rows.iter().map(|&i| g[i]).collect())
}

/// Cross-validate `chain` followed by `model` with 1..`max_components`
/// components. Leading row-wise steps run once on all rows; everything from
/// the first step that learns from the data (every selector included) is
/// refitted on each training fold.
pub fn cross_validate_chain(
    x: &Mat,
    y: &[f64],
    axis: Option<&[f64]>,
    chain: &Chain,
    fold_ids: &[usize],
    model: &CvModel,
    max_components: usize,
) -> Result<CvResult> {
    cross_validate_chain_grouped(x, y, axis, None, chain, fold_ids, model, max_components)
}

/// [`cross_validate_chain`] with a group code per row (see
/// [`Chain::fit_transform_grouped`]): each fold's chain (its selectors and
/// filters) sees the codes of its training rows only.
#[allow(clippy::too_many_arguments)]
pub fn cross_validate_chain_grouped(
    x: &Mat,
    y: &[f64],
    axis: Option<&[f64]>,
    groups: Option<&[usize]>,
    chain: &Chain,
    fold_ids: &[usize],
    model: &CvModel,
    max_components: usize,
) -> Result<CvResult> {
    check_groups(groups, x.rows)?;
    // VIPSelector and SRSelector hold a model fitted on all the rows.
    if let Some(step) = chain.holds_fitted_model() {
        return Err(Error::new(
            "patworks:modelSelection:FittedTemplate",
            format!("Every model and pipeline step must be unfitted before cross-validation: {step} holds a PLS model fitted on all its data, so its selection would see the held-out rows. Use FoldPLSSelector, which is refitted on each training fold."),
        ));
    }
    if y.len() != x.rows {
        return Err(Error::new(
            "patworks:modelSelection:InvalidSplits",
            "Fold ids and responses must have one value per sample.",
        ));
    }
    model.check_components(max_components)?;
    let split = SplitChain::new(chain, x, axis)?;
    let responses = one_column(y);
    let mut prepare = |train: &[usize], test: &[usize]| {
        let (fitted, train_out) = split.fit(Some(&responses), groups, train)?;
        Ok((train_out, split.apply(&fitted, groups, test)?))
    };
    // Selections differ between folds, so the component count is checked in
    // each fold's fit (as PATworks' crossValidate, which fits the folds
    // only); here the widest the chain can give bounds it.
    let widest = split.rest.widest_output(split.x.cols);
    let num_folds = match check_folds(x.rows, widest, y.len(), fold_ids, max_components) {
        // The bound of a PCA, band or composite step that is itself wrong
        // (more components than variables, no output, columns that do not
        // exist) says nothing: the first fold's fit does.
        Err(e)
            if e.id == "patworks:regression:TooManyComponents"
                && split.rest.items.iter().any(ChainItem::gives_features) =>
        {
            let (test, train): (Vec<usize>, Vec<usize>) =
                (0..x.rows).partition(|&i| fold_ids[i] == 0);
            prepare(&train, &test)?;
            return Err(e);
        }
        other => other?,
    };
    let mut result = run_folds(
        y,
        fold_ids,
        num_folds,
        max_components,
        model,
        &mut prepare,
        None,
    )?;
    // RMSEC from the chain and model refitted on all rows: not part of
    // PATworks' cross-validation, so it never fails the run. Counts the
    // all-rows selection cannot fit (narrower than in the folds), or a
    // refit that fails, give NaN.
    let all = split
        .rest
        .fit_from(&split.x, Some(&responses), groups, split.state.clone());
    if let Ok((_, full)) = all {
        let feasible = max_components.min(full.cols).min(full.rows);
        if feasible >= 1 {
            if let Ok(fitted) = model.fit_predict_all(&full, y, feasible, &full) {
                for a in 0..fitted.rows {
                    result.rmsec[a] = crate::metrics::rmse(y, fitted.row(a));
                }
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chain(json: &str) -> Chain {
        Chain::from_json(&Value::parse(json).unwrap()).unwrap()
    }

    #[test]
    fn a_fold_error_names_the_row_of_the_whole_data() {
        // Row 13 is flat after the selection of the fold that holds it out
        // (that fold selects columns 2 and 3, where row 13 is 5, 5): SNV
        // must name row 13, not its position among the held-out rows.
        let mut s = 7u64;
        let mut rnd = || {
            s = (s * 1103515245 + 12345) % 2147483648;
            s as f64 / 2147483648.0 - 0.5
        };
        let (n, p) = (20, 6);
        let mut x = Mat::zeros(n, p);
        let mut y = vec![0.0; n];
        for (i, yi) in y.iter_mut().enumerate() {
            for v in x.row_mut(i) {
                *v = rnd();
            }
            *yi = 3.0 * x.get(i, 2) + 3.0 * x.get(i, 3) + 0.01 * rnd();
        }
        x.row_mut(13)[..4].copy_from_slice(&[100.0, 90.0, 5.0, 5.0]);
        y[13] = 1000.0;
        let c = chain(r#"[{"step":"FoldPLSSelector","TopK":2},{"step":"SNV"}]"#);
        let folds: Vec<usize> = (0..n).map(|i| i % 4).collect();
        let error =
            cross_validate_chain(&x, &y, None, &c, &folds, &CvModel::Pls { scale: false }, 1)
                .unwrap_err();
        assert_eq!(error.id, "patworks:preprocessing:FlatSpectrum");
        assert!(
            error.message.contains("row 13 (0-based)"),
            "{}",
            error.message
        );
    }

    #[test]
    fn several_responses_reach_the_steps_that_take_them() {
        let (n, p) = (12, 5);
        let wave = |i: usize, j: usize| ((i * (j + 2) + j) as f64 * 0.7).sin();
        let x = Mat::new(n, p, (0..n * p).map(|k| wave(k / p, k % p)).collect()).unwrap();
        let y = Mat::new(n, 2, (0..n * 2).map(|k| wave(k / 2, 7 + k % 2)).collect()).unwrap();
        let several = |json: &str| chain(json).fit_transform_several(&x, &y, None, None);
        // The filter gets both columns, and so does a selector behind another step.
        let filter = Filter::from_json(&Value::parse(r#"{"step":"OPLSFilter"}"#).unwrap()).unwrap();
        let direct = filter
            .fit(&x, Some(&y), None)
            .unwrap()
            .transform(&x)
            .unwrap();
        let (_, out) = several(
            r#"[{"step":"SNIPBaseline","MaxHalfWidth":1},{"step":"CovSelSelector","TopK":2}]"#,
        )
        .unwrap();
        assert_eq!(out.cols, 2);
        assert_eq!(several(r#"[{"step":"OPLSFilter"}]"#).unwrap().1, direct);
        let one = chain(r#"[{"step":"OPLSFilter"}]"#)
            .fit_transform(&x, &y.column(0), None)
            .unwrap();
        assert_ne!(one.1, direct);
        // The windows are chosen by both columns: their order does not matter, and the one
        // column twice decides as it does alone.
        let windows = r#"[{"step":"IntervalPLSSelector","Width":1,"Components":[1],"MaxIntervals":2,"NumFolds":3}]"#;
        let swapped = Mat::new(n, 2, (0..n * 2).map(|k| y.data[k ^ 1]).collect()).unwrap();
        let twice = Mat::new(n, 2, (0..n * 2).map(|k| y.data[k & !1]).collect()).unwrap();
        let mask = |y: &Mat| {
            let fitted = chain(windows).fit_transform_several(&x, y, None, None);
            fitted.unwrap().0.selectors[0].mask.clone()
        };
        assert_eq!(mask(&y), mask(&swapped));
        let alone = chain(windows).fit_transform(&x, &y.column(0), None);
        assert_eq!(mask(&twice), alone.unwrap().0.selectors[0].mask);
        // A step of one response refuses them, and never takes the first.
        for step in ["RecursivePLSSelector", "OPLEC"] {
            let error = several(&format!(r#"[{{"step":"{step}"}}]"#)).unwrap_err();
            assert_eq!(error.id, "patworks:regression:ResponseSize", "{step}");
            assert!(error.message.starts_with(step), "{}", error.message);
        }
    }

    #[test]
    fn json_round_trip_and_errors() {
        let c = chain(
            r#"[{"step":"SNV"},{"step":"FoldPLSSelector","method":"sr","topK":3,"supportModel":{"op":"pls1","components":3,"scale":false,"center":true}},{"step":"IntervalPLSSelector","width":4,"components":[3,1,1]}]"#,
        );
        assert_eq!(c.items.len(), 3);
        let again = Chain::from_json(&c.to_json()).unwrap();
        assert_eq!(again, c);
        let bad = Value::parse(r#"[{"step":"FoldPLSSelector","Method":"sr"}]"#).unwrap();
        assert_eq!(
            Chain::from_json(&bad).unwrap_err().id,
            "patworks:featureSelection:ThresholdRequired"
        );
        let bad =
            Value::parse(r#"[{"step":"IntervalPLSSelector","MinIntervals":3,"MaxIntervals":2}]"#)
                .unwrap();
        assert_eq!(
            Chain::from_json(&bad).unwrap_err().id,
            "patworks:featureSelection:IntervalCount"
        );
        let bad =
            Value::parse(r#"[{"step":"IntervalPLSSelector","ModelOptions":{"NumComponents":2}}]"#)
                .unwrap();
        assert_eq!(
            Chain::from_json(&bad).unwrap_err().id,
            "patworks:featureSelection:InvalidModelOptions"
        );
        // The algorithm of its searches: a number or a name, told where it is not the default.
        let of = |algorithm: &str| {
            let json = format!(
                r#"[{{"step":"IntervalPLSSelector","ModelOptions":{{"Algorithm":{algorithm}}}}}]"#
            );
            Chain::from_json(&Value::parse(&json).unwrap()).map(|c| (c.to_json().to_json(), c))
        };
        let (told, simpls) = of(r#""SIMPLS""#).unwrap();
        assert!(told.contains(r#""Algorithm":"simpls""#));
        let read = Chain::from_json(&Value::parse(&told).unwrap()).unwrap();
        assert_eq!(read, simpls);
        assert!(of("2").unwrap().0.contains(r#""Algorithm":"ikpls2""#));
        assert!(!of("1").unwrap().0.contains("Algorithm"));
        assert_eq!(
            of("3").unwrap_err().id,
            "patworks:regression:InvalidAlgorithm"
        );
        assert!(has_selector(
            &Value::parse(r#"[{"op":"FoldPLSSelector"}]"#).unwrap()
        ));
        assert!(!has_selector(&Value::parse(r#"[{"step":"SNV"}]"#).unwrap()));
    }
}
