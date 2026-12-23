//! `patworks.decomposition.PCA` as a step of a chain: the scores of the rows
//! it receives (named `pca0`, `pca1`, ...; no axis), refitted in every
//! training fold. The model is [`crate::pca_model`]; here are its options as
//! a step object, `{ step: "PCA", NumComponents, Whiten, ... }`.

use crate::error::{Error, Result};
use crate::json::Value;
use crate::pca_model::{ComponentCount, PcaOptions, PcaSolverOption};
use crate::supervised_pipeline::Opts;

/// Whether a step object names PCA (`step`, `op` or `kind`).
pub fn is_pca(value: &Value) -> bool {
    ["step", "op", "kind"]
        .iter()
        .find_map(|k| value.get_ci(k).and_then(Value::as_str))
        .is_some_and(|raw| {
            raw.strip_prefix("patworks.decomposition.")
                .unwrap_or(raw)
                .eq_ignore_ascii_case("PCA")
        })
}

pub(crate) fn from_json(value: &Value) -> Result<PcaOptions> {
    let o = Opts { value, what: "PCA" };
    o.only(&[
        "NumComponents",
        "Whiten",
        "Solver",
        "StoreCovariance",
        "MissingX",
        "MaxIterations",
        "Tolerance",
    ])?;
    let d = PcaOptions::default();
    let options = PcaOptions {
        num_components: match o.number("NumComponents")? {
            None => ComponentCount::All,
            Some(k) => ComponentCount::from_number(k)?,
        },
        whiten: o.flag("Whiten", d.whiten)?,
        solver: PcaSolverOption::parse(&o.text("Solver", d.solver.name())?)?,
        store_covariance: o.flag("StoreCovariance", d.store_covariance)?,
        missing_em: match o.text("MissingX", "error")?.as_str() {
            "error" => false,
            "em" => true,
            other => {
                return Err(Error::new(
                    "MATLAB:validators:mustBeMember",
                    format!("PCA: MissingX must be \"error\" or \"em\"; got \"{other}\"."),
                ))
            }
        },
        max_iterations: o.whole("MaxIterations", 1)?.unwrap_or(d.max_iterations),
        tolerance: o.number("Tolerance")?.unwrap_or(d.tolerance),
    };
    check(&options)?;
    Ok(options)
}

/// The options a step can have.
pub(crate) fn check(options: &PcaOptions) -> Result<()> {
    options.validate()?;
    if options.missing_em {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "PCA with MissingX=\"em\" cannot be a step of a pipeline yet: the steps before and after it take complete spectra only.",
        ));
    }
    Ok(())
}

pub(crate) fn to_json(options: &PcaOptions) -> Value {
    let text = |s: &str| Value::String(s.to_string());
    let members = vec![
        ("step", text("PCA")),
        (
            "NumComponents",
            match options.num_components {
                ComponentCount::All => Value::Null,
                ComponentCount::Count(k) => Value::Number(k as f64),
                ComponentCount::Fraction(f) => Value::Number(f),
            },
        ),
        ("Whiten", Value::Bool(options.whiten)),
        ("Solver", text(options.solver.name())),
        ("StoreCovariance", Value::Bool(options.store_covariance)),
        (
            "MissingX",
            text(if options.missing_em { "em" } else { "error" }),
        ),
        (
            "MaxIterations",
            Value::Number(options.max_iterations as f64),
        ),
        ("Tolerance", Value::Number(options.tolerance)),
    ];
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

/// The most scores of `width` variables.
pub(crate) fn widest_output(options: &PcaOptions, width: usize) -> usize {
    match options.num_components {
        ComponentCount::Count(k) => k.min(width),
        _ => width,
    }
}
