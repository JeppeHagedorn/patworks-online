//! Bindings for `patworks_core::svm`.

use super::{num, numbers, object, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::class_metrics::Labels;
use patworks_core::json::Value;
use patworks_core::preprocess::portable::encode;
use patworks_core::regressors::kernel::KernelKind;
use patworks_core::svm::one_class::{OneClass, OneClassOptions};
use patworks_core::svm::svmda::{ClassWeights, Penalty, SolverChoice, Svmda, SvmdaOptions};
use patworks_core::svm::svr::{Svr, SvrOptions, Tube};
use patworks_core::svm::{Convergence, Inputs, MachineOptions};
use wasm_bindgen::prelude::*;

/// The options that the models share; a `kernel_scale` of NaN is "auto".
#[allow(clippy::too_many_arguments)]
fn machine_options(
    kernel: &str,
    kernel_scale: f64,
    degree: f64,
    coef0: f64,
    scale: bool,
    tolerance: f64,
    max_iterations: f64,
    cache_size_mb: f64,
) -> Result<MachineOptions, JsError> {
    Ok(MachineOptions {
        kernel: KernelKind::parse(kernel, true).map_err(js_error)?,
        kernel_scale: (!kernel_scale.is_nan()).then_some(kernel_scale),
        degree: whole("degree", degree, 1)?.min(i32::MAX as usize) as i32,
        coef0,
        scale,
        tolerance,
        max_iterations: whole("maxIterations", max_iterations, 1)?,
        cache_size_mb,
    })
}

/// A JSON object, inside another.
fn members_of(members: Vec<(&str, Value)>) -> Value {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

/// PATworks' `Convergence`, in camelCase.
fn convergence(c: &Convergence, solver: &str) -> Vec<(&'static str, Value)> {
    vec![
        ("converged", Value::Bool(c.converged)),
        ("kktResidual", num(c.kkt_residual)),
        ("iterations", num(c.iterations as f64)),
        ("stopReason", Value::String(c.stop_reason.to_string())),
        ("dualObjective", num(c.dual_objective)),
        ("supportVectorCount", num(c.support_vectors as f64)),
        ("boundedSupportVectorCount", num(c.bounded as f64)),
        ("kernelCacheBytes", num(c.kernel_cache_bytes as f64)),
        ("solver", Value::String(solver.to_string())),
    ]
}

fn places(rows: &[usize]) -> Value {
    Value::Array(rows.iter().map(|i| num(*i as f64)).collect())
}

/// What the kernel sees of a row.
fn seen(inputs: &Inputs) -> Vec<(&'static str, Value)> {
    vec![
        ("xMean", numbers(&inputs.x_mean)),
        ("xScale", numbers(&inputs.x_scale)),
        (
            "fittedKernelScale",
            inputs.kernel_scale.map_or(Value::Null, num),
        ),
    ]
}

/// What every machine learned of its calibration rows. `support`: their places.
fn learned(
    inputs: &Inputs,
    support: &[usize],
    coefficients: &[f64],
    report: &Convergence,
) -> Vec<(&'static str, Value)> {
    let mut members = seen(inputs);
    members.extend([
        ("supportIndices", places(support)),
        ("coefficients", numbers(coefficients)),
        ("converged", Value::Bool(report.converged)),
        ("convergence", members_of(convergence(report, "smo-wss2"))),
    ]);
    members
}

/// A fitted SVR.
#[wasm_bindgen]
pub struct SvrModel(Svr);

#[wasm_bindgen]
impl SvrModel {
    /// Fit on rows x cols spectra and one response; `kind`: "epsilon" or "nu".
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        y: &[f64],
        rows: f64,
        cols: f64,
        kind: &str,
        box_constraint: f64,
        epsilon: f64,
        nu: f64,
        kernel: &str,
        kernel_scale: f64,
        degree: f64,
        coef0: f64,
        scale: bool,
        tolerance: f64,
        max_iterations: f64,
        cache_size_mb: f64,
    ) -> Result<SvrModel, JsError> {
        let options = SvrOptions {
            tube: if kind == "nu" {
                Tube::Nu(nu)
            } else {
                Tube::Epsilon(epsilon)
            },
            box_constraint,
            machine: machine_options(
                kernel,
                kernel_scale,
                degree,
                coef0,
                scale,
                tolerance,
                max_iterations,
                cache_size_mb,
            )?,
        };
        Svr::fit(&matrix_of(x, rows, cols)?, y, &options)
            .map(SvrModel)
            .map_err(js_error)
    }

    pub fn predict(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        self.0.predict(&rows_of_x(x, rows)?).map_err(js_error)
    }

    /// The model for `ExportProgram.ofMachine` of the extras module.
    pub fn portable(&self) -> Result<Vec<f64>, JsError> {
        self.0
            .portable()
            .map(|stages| encode(&stages))
            .map_err(js_error)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> String {
        let m = &self.0;
        let mut members = learned(&m.inputs, &m.support, &m.coefficients, &m.convergence);
        members.extend([
            ("yMean", num(m.y_mean)),
            ("yScale", num(m.y_scale)),
            ("bias", num(m.bias)),
            ("fittedEpsilon", num(m.fitted_epsilon)),
        ]);
        if let Some((coef, intercept)) = &m.linear {
            members.extend([("coef", numbers(coef)), ("intercept", num(*intercept))]);
        }
        object(members)
    }
}

/// A fitted OneClassSVM.
#[wasm_bindgen]
pub struct OneClassModel(OneClass);

#[wasm_bindgen]
impl OneClassModel {
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        nu: f64,
        kernel: &str,
        kernel_scale: f64,
        degree: f64,
        coef0: f64,
        scale: bool,
        tolerance: f64,
        max_iterations: f64,
        cache_size_mb: f64,
    ) -> Result<OneClassModel, JsError> {
        let options = OneClassOptions {
            nu,
            machine: machine_options(
                kernel,
                kernel_scale,
                degree,
                coef0,
                scale,
                tolerance,
                max_iterations,
                cache_size_mb,
            )?,
        };
        OneClass::fit(&matrix_of(x, rows, cols)?, &options)
            .map(OneClassModel)
            .map_err(js_error)
    }

    /// The decision value of each row: above 0 inside.
    pub fn decision(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        self.0.decision(&rows_of_x(x, rows)?).map_err(js_error)
    }

    /// The anomaly score of each decision value: above 0 outside.
    pub fn anomaly(&self, decision: &[f64]) -> Vec<f64> {
        decision.iter().map(|f| self.0.anomaly(*f)).collect()
    }

    /// The fitted properties as JSON (PATworks' names, camelCase).
    pub fn details(&self) -> String {
        let m = &self.0;
        let mut members = learned(&m.inputs, &m.support, &m.coefficients, &m.convergence);
        members.push(("rho", num(m.rho)));
        object(members)
    }
}

/// A fitted SVMDA.
#[wasm_bindgen]
pub struct SvmdaModel(Svmda);

#[wasm_bindgen]
impl SvmdaModel {
    /// Fit on rows x cols spectra and a class label per row (JSON). `kind`: "c"
    /// or "nu"; `class_weights` (JSON): null, "balanced" or one number per
    /// class; `seed`: of the inner folds of the probabilities, NaN for none.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        labels: &str,
        kind: &str,
        box_constraint: f64,
        nu: f64,
        class_weights: &str,
        seed: f64,
        solver: &str,
        kernel: &str,
        kernel_scale: f64,
        degree: f64,
        coef0: f64,
        scale: bool,
        tolerance: f64,
        max_iterations: f64,
        cache_size_mb: f64,
    ) -> Result<SvmdaModel, JsError> {
        let json = |text: &str| Value::parse(text).map_err(js_error);
        let weights = match json(class_weights)? {
            Value::Array(list) => ClassWeights::Each(
                list.iter()
                    .map(|v| v.as_f64().unwrap_or(f64::NAN))
                    .collect(),
            ),
            Value::String(_) => ClassWeights::Balanced,
            _ => ClassWeights::Equal,
        };
        let options = SvmdaOptions {
            penalty: if kind == "nu" {
                Penalty::Nu(nu)
            } else {
                Penalty::Cost {
                    box_constraint,
                    weights,
                }
            },
            solver: match solver {
                "platt" => SolverChoice::Platt,
                "wss2" => SolverChoice::Wss2,
                _ => SolverChoice::Auto,
            },
            probability: (!seed.is_nan()).then_some(seed as u32),
            machine: machine_options(
                kernel,
                kernel_scale,
                degree,
                coef0,
                scale,
                tolerance,
                max_iterations,
                cache_size_mb,
            )?,
        };
        let labels = Labels::from_json(&json(labels)?).map_err(js_error)?;
        Svmda::fit(&matrix_of(x, rows, cols)?, &labels, &options)
            .map(SvmdaModel)
            .map_err(js_error)
    }

    /// The sorted classes as a JSON list.
    #[wasm_bindgen(getter)]
    pub fn classes(&self) -> String {
        self.0.classes.to_json().to_json()
    }

    /// The model for `ExportProgram.ofMachine` of the extras module.
    pub fn portable(&self) -> Result<Vec<f64>, JsError> {
        self.0
            .portable()
            .map(|stages| encode(&stages))
            .map_err(js_error)
    }

    /// What the machines say of rows, one list after the other, each row by
    /// row: the place of the class (1 value a row), scores and votes (one per
    /// class), decision values (one per pair of classes) and, of a model fitted
    /// with them, probabilities (one per class).
    pub fn classify(&self, x: &[f64], rows: usize) -> Result<Vec<f64>, JsError> {
        let said = self.0.diagnose(&rows_of_x(x, rows)?).map_err(js_error)?;
        let mut out: Vec<f64> = said.labels.iter().map(|k| *k as f64).collect();
        let more = [said.scores, said.votes, said.margins];
        for list in more.into_iter().chain(said.probabilities) {
            out.extend(list.data);
        }
        Ok(out)
    }

    /// The fitted properties as JSON (PATworks' names, camelCase), the pairs in
    /// the order (1, 2), (1, 3), ..., (2, 3), ....
    pub fn details(&self) -> String {
        let m = &self.0;
        let each = |of: &dyn Fn(&patworks_core::svm::svmda::PairMachine) -> Value| {
            Value::Array(m.machines.iter().map(of).collect())
        };
        let with = |name, value: Option<f64>| value.map(|v| (name, num(v)));
        let mut members = seen(&m.inputs);
        members.extend([
            ("classWeights", numbers(&m.weights)),
            (
                "classPairs",
                each(&|p| m.classes.select(&[p.classes.0, p.classes.1]).to_json()),
            ),
            ("converged", Value::Bool(m.converged())),
            (
                "binaryModels",
                each(&|p| {
                    let solver = if p.primal.is_some() {
                        "platt"
                    } else {
                        "smo-wss2"
                    };
                    let mut report = convergence(&p.convergence, solver);
                    report.push(("equalityResidual", num(p.equality_residual)));
                    report.extend(with("primalObjective", p.primal.map(|v| v.0)));
                    report.extend(with("dualityGap", p.primal.map(|v| v.1)));
                    report.extend(with("sweeps", p.primal.map(|v| v.2 as f64)));
                    report.extend(with("margin", p.margin));
                    report.extend(with("marginFound", p.margin_found));
                    members_of(vec![
                        ("supportIndices", places(&p.support)),
                        ("coefficients", numbers(&p.coefficients)),
                        ("upperBounds", numbers(&p.upper_bounds)),
                        ("bias", num(p.bias)),
                        ("convergence", members_of(report)),
                    ])
                }),
            ),
        ]);
        if m.machines.iter().all(|p| p.linear.is_some()) {
            let linear = |of: &dyn Fn(&(Vec<f64>, f64)) -> Value| {
                each(&|p| p.linear.as_ref().map_or(Value::Null, of))
            };
            members.extend([
                ("pairwiseWeights", linear(&|(weight, _)| numbers(weight))),
                ("pairwiseIntercept", linear(&|(_, offset)| num(*offset))),
            ]);
        }
        if m.machines.iter().all(|p| p.sigmoid.is_some()) {
            let sigmoid = |of: &dyn Fn((f64, f64)) -> f64| {
                each(&|p| p.sigmoid.map_or(Value::Null, |ab| num(of(ab))))
            };
            members.extend([
                ("probabilityA", sigmoid(&|ab| ab.0)),
                ("probabilityB", sigmoid(&|ab| ab.1)),
            ]);
        }
        object(members)
    }
}
