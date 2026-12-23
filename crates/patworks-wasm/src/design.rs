//! Bindings (extras module) for `patworks_core::{design, design_space}`:
//! planned experiments and the Monte Carlo design space. Both run in steps,
//! so that `web/patworks.js` can report progress and stop between them.
//!
//! The factors arrive as `FactorSchema.engineJSON()` writes them, tables of
//! runs as their physical values row by row, a category as the 1-based index
//! of its level. Indices leave 0-based.

use super::augment::{
    diagnostics_members, factors_of, model_members, numbers, object, parse, shaped, term_rows,
    texts,
};
use super::{js_error, JsError};
use patworks_core::design::{
    Constraint, DesignOptions, Family, Plan, Planner, RunType, Schema, SchemaFactor,
};
use patworks_core::design_space::{
    DesignSpaceOptions, DesignSpaceRun as Run, FactorRef, Setting, SurfaceModel,
};
use patworks_core::doe::{FactorKind, Model, ResponseSurface};
use patworks_core::json::Value;
use patworks_core::{Error, Mat};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    /// `(values, rows) => Uint8Array`, a wrapper `web/patworks.js` puts
    /// around the caller's constraint. It must not throw: it keeps the
    /// caller's exception and returns an empty array, which is refused here.
    pub type ConstraintFunction;
    #[wasm_bindgen(method, structural, js_name = call)]
    fn call(this: &ConstraintFunction, context: &JsValue, values: &[f64], rows: f64) -> Vec<u8>;
}

fn invalid(what: &str) -> JsError {
    js_error(Error::new(
        "patworks:doe:Options",
        format!("The option {what} did not arrive as expected."),
    ))
}

/// Number, NaN for `null` (how JSON writes NaN).
fn real(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

fn count(o: &Value, name: &str) -> Result<usize, JsError> {
    super::whole(name, o.get_ci(name).map_or(f64::NAN, real), 0)
}

fn flag(o: &Value, name: &str) -> Result<bool, JsError> {
    o.get_ci(name)
        .and_then(Value::as_bool)
        .ok_or_else(|| invalid(name))
}

fn text<'a>(o: &'a Value, name: &str) -> Result<&'a str, JsError> {
    o.get_ci(name)
        .and_then(Value::as_str)
        .ok_or_else(|| invalid(name))
}

/// A list, or `None` for `null`.
fn list<'a>(o: &'a Value, name: &str) -> Option<&'a [Value]> {
    o.get_ci(name).and_then(Value::as_array)
}

fn text_list(o: &Value, name: &str) -> Result<Vec<String>, JsError> {
    list(o, name)
        .unwrap_or_default()
        .iter()
        .map(|v| v.as_str().map(str::to_string).ok_or_else(|| invalid(name)))
        .collect()
}

fn terms_of(o: &Value) -> Result<Option<Vec<Vec<f64>>>, JsError> {
    match o.get_ci("terms") {
        None | Some(Value::Null) => Ok(None),
        Some(rows) => term_rows(rows).map(Some),
    }
}

fn schema_of(json: &str) -> Result<Schema, JsError> {
    let items = parse(json)?;
    let factors = factors_of(json)?
        .into_iter()
        .zip(items.as_array().unwrap_or_default())
        .map(|(factor, item)| {
            let values = |name: &str| list(item, name).unwrap_or_default().iter().map(real);
            let bounds: Vec<f64> = values("bounds").collect();
            let categorical = matches!(factor.kind, FactorKind::Categorical(_));
            SchemaFactor {
                bounds: [0, 1].map(|k| bounds.get(k).copied().unwrap_or(f64::NAN)),
                levels: if categorical {
                    Vec::new()
                } else {
                    values("levels").collect()
                },
                name: factor.name,
                kind: factor.kind,
            }
        })
        .collect();
    Schema::new(factors).map_err(js_error)
}

fn flags(values: &[bool]) -> impl Iterator<Item = f64> + '_ {
    values.iter().map(|&v| f64::from(u8::from(v)))
}

fn indices(values: &[usize]) -> Value {
    Value::Array(values.iter().map(|&v| Value::Number(v as f64)).collect())
}

fn plan_json(plan: &Plan) -> String {
    let n = |v: usize| Value::Number(v as f64);
    let of_type = |t: RunType| n(plan.run_types.iter().filter(|&&v| v == t).count());
    let members = |m: Vec<(&str, Value)>| {
        Value::Object(m.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    };
    let confounding = plan.confounding.as_ref().map_or(Value::Null, |c| {
        let rows = (0..c.terms.len()).map(|e| {
            members(vec![
                ("term", Value::String(c.terms[e].clone())),
                ("generator", Value::String(c.words[e].clone())),
                ("confounding", Value::String(c.text(e))),
            ])
        });
        Value::Array(rows.collect())
    });
    object(vec![
        ("rows", n(plan.physical.rows)),
        ("runOrder", indices(&plan.run_order)),
        // Forced runs first, centre runs last.
        ("forcedRuns", of_type(RunType::Forced)),
        ("centerRuns", of_type(RunType::Center)),
        ("replicateGroup", indices(&plan.replicate_group)),
        ("replicateIndex", indices(&plan.replicate_index)),
        ("modelInfo", members(model_members(&plan.model))),
        (
            "diagnostics",
            members(diagnostics_members(&plan.diagnostics)),
        ),
        ("engine", Value::String(plan.engine.to_string())),
        ("candidateCount", n(plan.candidate_count)),
        ("rejectedCandidateCount", n(plan.rejected_candidate_count)),
        ("selectedCandidates", indices(&plan.selected_candidates)),
        (
            "search",
            plan.selection.as_ref().map_or(Value::Null, |s| {
                members(vec![
                    ("startsAtBest", n(s.starts_at_best())),
                    ("unfinishedStarts", n(s.unfinished_starts)),
                ])
            }),
        ),
        ("confounding", confounding),
    ])
}

/// `design`: the constructor does everything before the D-optimal search
/// (the constraint is called there and nowhere else), `step` the search in
/// portions, `finish` the rest. The other families need no steps.
#[wasm_bindgen]
pub struct DesignPlanner {
    planner: Option<Planner>,
    values: Vec<f64>,
}

#[wasm_bindgen]
impl DesignPlanner {
    /// `forced` and `candidates`: physical settings, empty for none.
    #[wasm_bindgen(constructor)]
    pub fn new(
        schema: &str,
        options: &str,
        forced: &[f64],
        candidates: &[f64],
        constraint: Option<ConstraintFunction>,
    ) -> Result<DesignPlanner, JsError> {
        let schema = schema_of(schema)?;
        let o = parse(options)?;
        let columns = schema.len() as f64;
        let runs = |values: &[f64]| -> Result<Option<Mat>, JsError> {
            let rows = values.len() as f64 / columns;
            Ok((!values.is_empty())
                .then(|| shaped(values, rows, columns))
                .transpose()?)
        };
        let options = DesignOptions {
            family: Family::parse(text(&o, "family")?).map_err(js_error)?,
            // `null` reads as NaN: no budget.
            num_runs: Some(o.get_ci("numRuns").map_or(f64::NAN, real)).filter(|n| !n.is_nan()),
            replicates: count(&o, "replicates")?,
            center_points: count(&o, "centerPoints")?,
            forced_runs: runs(forced)?,
            candidates: runs(candidates)?,
            model: Model::parse(text(&o, "model")?).map_err(js_error)?,
            terms: terms_of(&o)?,
            generators: text(&o, "generators")?.to_string(),
            mixture_degree: count(&o, "mixtureDegree")?,
            num_starts: count(&o, "numStarts")?,
            avoid_duplicates: flag(&o, "avoidDuplicates")?,
            max_candidates: count(&o, "maxCandidates")?,
            randomize: flag(&o, "randomize")?,
            blocks: list(&o, "blocks").map(|b| b.iter().map(|v| real(v) as u64).collect()),
            hard_to_change: text_list(&o, "hardToChange")?,
            seed: count(&o, "seed")? as u32,
        };
        let mut call = constraint.map(|f| {
            move |runs: &Mat| {
                Ok(f.call(&JsValue::NULL, &runs.data, runs.rows as f64)
                    .into_iter()
                    .map(|v| v != 0)
                    .collect())
            }
        });
        let constraint = call.as_mut().map(|f| f as &mut Constraint);
        let planner = Planner::new(schema, options, constraint).map_err(js_error)?;
        Ok(DesignPlanner {
            planner: Some(planner),
            values: Vec::new(),
        })
    }

    /// About `work` multiply-adds of the search; true when it is finished.
    /// The plan does not depend on the size of the steps.
    pub fn step(&mut self, work: f64) -> Result<bool, JsError> {
        self.planner
            .as_mut()
            .map_or(Ok(true), |p| p.step(work))
            .map_err(js_error)
    }

    /// Share of the starts that are finished, 0 to 1.
    pub fn progress(&self) -> f64 {
        self.planner.as_ref().map_or(1.0, Planner::progress)
    }

    /// The plan as JSON; its settings are then in `values`.
    pub fn finish(&mut self) -> Result<String, JsError> {
        let planner = self.planner.take().ok_or_else(|| invalid("finish"))?;
        let plan = planner.finish().map_err(js_error)?;
        self.values = [&plan.physical.data[..], &plan.coded.data].concat();
        Ok(plan_json(&plan))
    }

    /// After `finish`, once: the physical, then the coded settings, each runs
    /// x factors.
    pub fn values(&mut self) -> Vec<f64> {
        std::mem::take(&mut self.values)
    }
}

/// One fitted surface: `{ factors (as text), model, terms, coefficients,
/// responses, dfe, residualVariance, residuals, rFactor }`.
fn surface_model(m: &Value) -> Result<SurfaceModel, JsError> {
    let schema = schema_of(text(m, "factors")?)?;
    let values = |name: &str| -> Vec<f64> {
        let values = list(m, name).unwrap_or_default();
        values.iter().map(real).collect()
    };
    let q = count(m, "responses")?.max(1) as f64;
    let matrix = |name: &str| {
        let v = values(name);
        shaped(&v, v.len() as f64 / q, q)
    };
    let coefficients = matrix("coefficients")?;
    let r_factor = values("rFactor");
    if r_factor.len() != coefficients.rows * coefficients.rows {
        return Err(js_error(Error::new(
            "patworks:doe:MissingRFactor",
            "The model has no stored R factor; refit it with fitResponseSurface.",
        )));
    }
    Ok(SurfaceModel {
        model: Model::parse(text(m, "model")?).map_err(js_error)?,
        terms: terms_of(m)?,
        schema,
        surface: ResponseSurface {
            rank: coefficients.rows,
            coefficients,
            dfe: m.get_ci("dfe").map_or(0.0, real) as i64,
            residual_variance: values("residualVariance"),
            residuals: matrix("residuals")?,
            fitted: Mat::zeros(0, 0),
            condition_number: f64::NAN,
            r_factor,
        },
    })
}

/// `designSpaceMC`: `new` checks and prepares, `step` draws, `finish` sums up.
#[wasm_bindgen]
pub struct DesignSpaceRun {
    run: Option<Run>,
    values: Vec<f64>,
}

#[wasm_bindgen]
impl DesignSpaceRun {
    /// `models`: a JSON list (see `surface_model`); `specs`: lower and upper
    /// limit of each response, infinite for none.
    #[wasm_bindgen(constructor)]
    pub fn new(models: &str, specs: &[f64], options: &str) -> Result<DesignSpaceRun, JsError> {
        let models = parse(models)?
            .as_array()
            .unwrap_or_default()
            .iter()
            .map(surface_model)
            .collect::<Result<Vec<_>, _>>()?;
        let specs: Vec<[f64; 2]> = specs.chunks_exact(2).map(|s| [s[0], s[1]]).collect();
        let o = parse(options)?;
        let plot_factors = list(&o, "plotFactors").map(|items| {
            let factor = |v: &Value| match v.as_str() {
                Some(name) => FactorRef::Name(name.to_string()),
                None => FactorRef::Index(real(v)),
            };
            items.iter().map(factor).collect()
        });
        let fixed = o.get_ci("fixedValues").map_or(&[][..], Value::members);
        let fixed_values = fixed.iter().map(|(name, v)| {
            let setting = match v.as_str() {
                Some(label) => Setting::Label(label.to_string()),
                None => Setting::Number(real(v)),
            };
            (name.clone(), setting)
        });
        let options = DesignSpaceOptions {
            plot_factors,
            fixed_values: fixed_values.collect(),
            grid_size: count(&o, "gridSize")?,
            num_simulations: count(&o, "numSimulations")?,
            predictive: text(&o, "mode")? == "predictive",
            min_probability: o.get_ci("minProbability").map_or(f64::NAN, real),
            response_names: Some(text_list(&o, "responseNames")?),
            seed: count(&o, "seed")? as u32,
        };
        Ok(DesignSpaceRun {
            run: Some(Run::new(&models, &specs, options).map_err(js_error)?),
            values: Vec::new(),
        })
    }

    /// `draws` more draws (at least one); true when all are made. The result
    /// does not depend on the size of the steps.
    pub fn step(&mut self, draws: f64) -> bool {
        // `as` saturates, and makes 0 of NaN.
        self.run.as_mut().map_or(true, |r| r.step(draws as usize))
    }

    /// Finished draws over all draws.
    pub fn progress(&self) -> f64 {
        self.run.as_ref().map_or(1.0, Run::progress)
    }

    /// Everything but the grids as JSON; the grids are then in `values`.
    pub fn finish(&mut self) -> Result<String, JsError> {
        let ds = self.run.take().ok_or_else(|| invalid("finish"))?.finish();
        let warning = |(id, message): &(&'static str, String)| {
            Value::Array(vec![
                Value::String(id.to_string()),
                Value::String(message.clone()),
            ])
        };
        let json = object(vec![
            ("best", Value::Number(ds.best as f64)),
            (
                "designSpaceFraction",
                Value::Number(ds.design_space_fraction),
            ),
            ("plotFactors", indices(&ds.plot_factors)),
            ("axis1", numbers(&ds.axis1)),
            ("axis2", numbers(&ds.axis2)),
            ("responseNames", texts(&ds.response_names)),
            (
                "compliance",
                Value::Array(ds.compliance.iter().map(|c| numbers(c)).collect()),
            ),
            (
                "warnings",
                Value::Array(ds.warnings.iter().map(warning).collect()),
            ),
        ]);
        let mut values = ds.joint_probability;
        values.extend(flags(&ds.in_design_space));
        values.extend(flags(&ds.feasible));
        for m in [
            ds.marginal_probability,
            ds.mean_predictions,
            ds.prediction_sd,
            ds.grid,
        ] {
            values.extend(m.data);
        }
        self.values = values;
        Ok(json)
    }

    /// After `finish`, once, for the grid's rows (second factor fastest): the joint
    /// probability; inside the design space; feasible; then row by row the
    /// marginal probabilities, mean predictions and their SD (one column per
    /// response) and the settings (one per factor).
    pub fn values(&mut self) -> Vec<f64> {
        std::mem::take(&mut self.values)
    }
}
