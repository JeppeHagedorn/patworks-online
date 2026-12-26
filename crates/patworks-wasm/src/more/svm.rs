//! Bindings for `patworks_core::svm`.

use super::{num, numbers, object, rows_of_x};
use crate::{js_error, matrix_of, whole, JsError};
use patworks_core::json::Value;
use patworks_core::regressors::kernel::KernelKind;
use patworks_core::svm::one_class::{OneClass, OneClassOptions};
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

/// PATworks' `Convergence`, in camelCase.
fn convergence(c: &Convergence) -> Value {
    let members = [
        ("converged", Value::Bool(c.converged)),
        ("kktResidual", num(c.kkt_residual)),
        ("iterations", num(c.iterations as f64)),
        ("stopReason", Value::String(c.stop_reason.to_string())),
        ("dualObjective", num(c.dual_objective)),
        ("supportVectorCount", num(c.support_vectors as f64)),
        ("boundedSupportVectorCount", num(c.bounded as f64)),
        ("kernelCacheBytes", num(c.kernel_cache_bytes as f64)),
        ("solver", Value::String("smo-wss2".to_string())),
    ];
    Value::Object(members.map(|(k, v)| (k.to_string(), v)).into())
}

/// What every machine learned of its calibration rows. `support`: their places.
fn learned(
    inputs: &Inputs,
    support: &[usize],
    coefficients: &[f64],
    report: &Convergence,
) -> Vec<(&'static str, Value)> {
    let places: Vec<f64> = support.iter().map(|i| *i as f64).collect();
    vec![
        ("xMean", numbers(&inputs.x_mean)),
        ("xScale", numbers(&inputs.x_scale)),
        (
            "fittedKernelScale",
            inputs.kernel_scale.map_or(Value::Null, num),
        ),
        ("supportIndices", numbers(&places)),
        ("coefficients", numbers(coefficients)),
        ("converged", Value::Bool(report.converged)),
        ("convergence", convergence(report)),
    ]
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
