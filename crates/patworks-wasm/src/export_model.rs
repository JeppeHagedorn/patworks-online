//! Bindings of the model export (extras module): Python source, limits and
//! verifier of a fitted PLS (of one response or several), PCR, MLR or PCA
//! pipeline (`patworks_core::export_model`). The preprocessing arrives as the numbers
//! of `SupervisedPreprocessor.portable()`;
//! `web/patworks.js` checks the arguments and writes the manifest.

use super::models::PcaEstimator;
use super::{js_error, matrix_of, JsError, MlrModel, PcrModel, Pls2Model, PlsModel};
use patworks_core::export_model::{
    joined, model_stages, Domain, Final, LimitMethod, Program, Schema,
};
use patworks_core::json::Value;
use patworks_core::outliers::Latent;
use patworks_core::preprocess::portable::{decode, encode, Stage};
use wasm_bindgen::prelude::*;

/// An exportable calibration and, once `setDomain` has run, its limits.
#[wasm_bindgen]
pub struct ExportProgram {
    program: Program,
    domain: Option<Domain>,
    reference: Vec<f64>,
}

macro_rules! export_methods {
    ($model:ident, $variant:ident, |$m:ident, $x:ident| $width:expr, $numbers:expr, $finish:expr) => {
        #[wasm_bindgen]
        impl $model {
            /// This model behind the fitted preprocessing `stages` (empty:
            /// none) on raw rows of `width` values.
            #[wasm_bindgen(js_name = exportProgram)]
            pub fn export_program(
                &self,
                stages: &[f64],
                width: usize,
            ) -> Result<ExportProgram, JsError> {
                let mut stages = decode(stages).map_err(js_error)?;
                stages.extend(model_stages(Final::$variant(&self.0)).map_err(js_error)?);
                let finish: fn(Program) -> Program = $finish;
                Ok(ExportProgram {
                    program: finish(Program::new(width, stages).map_err(js_error)?),
                    domain: None,
                    reference: vec![],
                })
            }

            /// Refuse `program` unless it computes what this model does on
            /// the calibration rows: `raw` unprocessed, `input` as model
            /// input.
            #[wasm_bindgen(js_name = exportCheck)]
            pub fn export_check(
                &self,
                program: &ExportProgram,
                input: &[f64],
                raw: &[f64],
                rows: f64,
                abs_tol: f64,
                rel_tol: f64,
            ) -> Result<(), JsError> {
                let $m = &self.0;
                let input = matrix_of(input, rows, $width as f64)?;
                let $x = &input;
                let engine: Vec<f64> = $numbers;
                let inner = &program.program;
                let raw = matrix_of(raw, rows, inner.width as f64)?;
                let domain = program.domain.as_ref();
                inner
                    .check(&raw, &input, &engine, domain, abs_tol, rel_tol)
                    .map_err(js_error)
            }
        }
    };
}

export_methods!(
    PlsModel,
    Pls,
    |m, x| m.x_mean.len(),
    m.predict(x).map_err(js_error)?,
    |p| p
);
export_methods!(
    PcrModel,
    Pcr,
    |m, x| m.x_mean.len(),
    m.predict(x).map_err(js_error)?,
    |p| p
);
export_methods!(
    MlrModel,
    Mlr,
    |m, x| m.x_mean.len(),
    m.predict(x).map_err(js_error)?,
    |p| p
);
export_methods!(
    Pls2Model,
    Pls2,
    |m, x| m.x_mean.len(),
    m.predict(x).map_err(js_error)?.data,
    |p| p
);
export_methods!(
    PcaEstimator,
    Pca,
    |m, x| m.pca.mean.len(),
    m.transform(x, None).map_err(js_error)?.0.data,
    Program::of_scores
);

macro_rules! portable_methods {
    ($($model:ident, $variant:ident;)*) => {
        $(#[wasm_bindgen]
        impl $model {
            /// The model for `ExportProgram.ofMachine`: of several responses,
            /// that of one of them.
            pub fn portable(&self) -> Result<Vec<f64>, JsError> {
                let stages = model_stages(Final::$variant(&self.0)).map_err(js_error)?;
                Ok(encode(&stages))
            }
        })*
    };
}

portable_methods!(
    PcrModel, Pcr;
    MlrModel, Mlr;
);

macro_rules! domain_methods {
    ($model:ident, |$m:ident| $width:expr, $latent:expr) => {
        #[wasm_bindgen]
        impl $model {
            /// Give `program` the limits of the calibration rows `x` and
            /// the verification columns of `probes` (both model input); T2
            /// and Q as `percentile` of those rows, or else the limits of a
            /// new sample.
            #[wasm_bindgen(js_name = exportDomain)]
            #[allow(clippy::too_many_arguments)]
            pub fn export_domain(
                &self,
                program: &mut ExportProgram,
                x: &[f64],
                rows: f64,
                confidence: f64,
                percentile: bool,
                probes: &[f64],
                probe_rows: f64,
            ) -> Result<(), JsError> {
                let $m = &self.0;
                let width = $width as f64;
                let (domain, reference) = Domain::new(
                    $latent,
                    &matrix_of(x, rows, width)?,
                    confidence,
                    if percentile {
                        LimitMethod::Percentile
                    } else {
                        LimitMethod::Parametric
                    },
                    &matrix_of(probes, probe_rows, width)?,
                )
                .map_err(js_error)?;
                program.domain = Some(domain);
                program.reference = reference.concat();
                Ok(())
            }
        }
    };
}

domain_methods!(PlsModel, |m| m.x_mean.len(), Latent::Pls(m));
domain_methods!(PcrModel, |m| m.x_mean.len(), Latent::Pcr(m));
domain_methods!(Pls2Model, |m| m.x_mean.len(), Latent::Pls2(m));
domain_methods!(PcaEstimator, |m| m.pca.mean.len(), Latent::Pca(&m.pca));

#[wasm_bindgen]
impl ExportProgram {
    /// A kernel model, `machine` its `portable()` (which may come from another
    /// module), behind the fitted preprocessing `stages` on raw rows of `width`
    /// values; or the models of several responses, one after another, as one.
    /// `classes`: the labels of a classifier as a JSON list of texts,
    /// else null.
    #[wasm_bindgen(js_name = ofMachine)]
    pub fn of_machine(
        stages: &[f64],
        width: usize,
        machine: &[f64],
        classes: &str,
    ) -> Result<ExportProgram, JsError> {
        let mut stages = decode(stages).map_err(js_error)?;
        let mut models: Vec<Vec<Stage>> = vec![];
        for stage in decode(machine).map_err(js_error)? {
            match models.last_mut() {
                Some(own) if !matches!(stage, Stage::Scale { .. }) => own.push(stage),
                _ => models.push(vec![stage]),
            }
        }
        stages.extend(joined(models).map_err(js_error)?);
        let mut program = Program::new(width, stages).map_err(js_error)?;
        if let Value::Array(names) = Value::parse(classes).map_err(js_error)? {
            let names = names.iter().map(|v| v.as_str().unwrap_or("").to_string());
            program = program.of_classes(names.collect()).map_err(js_error)?;
        }
        Ok(ExportProgram {
            program,
            domain: None,
            reference: vec![],
        })
    }

    /// The fitted preprocessing `stages` alone, on raw rows of `width` values.
    #[wasm_bindgen(js_name = ofSteps)]
    pub fn of_steps(stages: &[f64], width: usize) -> Result<ExportProgram, JsError> {
        let stages = decode(stages).map_err(js_error)?;
        Ok(ExportProgram {
            program: Program::of_steps(width, stages).map_err(js_error)?,
            domain: None,
            reference: vec![],
        })
    }

    /// As `exportCheck` of the other models, with what the engine said of the
    /// calibration rows, `engine`, row by row.
    pub fn check(
        &self,
        input: &[f64],
        raw: &[f64],
        rows: f64,
        engine: &[f64],
        abs_tol: f64,
        rel_tol: f64,
    ) -> Result<(), JsError> {
        let input = matrix_of(input, rows, input.len() as f64 / rows)?;
        let raw = matrix_of(raw, rows, self.program.width as f64)?;
        self.program
            .check(&raw, &input, engine, self.domain.as_ref(), abs_tol, rel_tol)
            .map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = acceptsMissing)]
    pub fn accepts_missing(&self) -> bool {
        self.program.accepts_missing()
    }

    /// Let the program check the axis of each row: `axis` and its `unit` (none
    /// without one) as the calibration had them, and whether other orders of
    /// the channels are put right.
    pub fn align(
        &mut self,
        axis: &[f64],
        unit: Option<String>,
        tolerance: f64,
        reorder: bool,
    ) -> Result<(), JsError> {
        Schema::new(axis.to_vec(), unit, tolerance, reorder)
            .and_then(|schema| self.program.align(schema))
            .map_err(js_error)
    }

    /// The Python module's text.
    pub fn python(&self) -> String {
        self.program.python(self.domain.as_ref())
    }

    /// The outputs of the exported arithmetic on each row, one for each
    /// response; NaN where it refuses the row.
    pub fn run(&self, x: &[f64]) -> Vec<f64> {
        let refused = || vec![f64::NAN; self.program.outputs()];
        x.chunks(self.program.width)
            .flat_map(|row| self.program.run(row).unwrap_or_else(refused))
            .collect()
    }

    /// The exported outputs, T², Q and leverage of each row; NaN where the
    /// program refuses the row. Empty without limits.
    pub fn assess(&self, x: &[f64]) -> Vec<f64> {
        let refused = || (vec![f64::NAN; self.program.outputs()], [f64::NAN; 3]);
        self.domain.as_ref().map_or(vec![], |d| {
            x.chunks(self.program.width)
                .flat_map(|row| {
                    let (mut out, metrics) = self.program.assess(row, d).unwrap_or_else(refused);
                    out.extend(metrics);
                    out
                })
                .collect()
        })
    }

    /// The limits as JSON, "null" without them.
    #[wasm_bindgen(getter)]
    pub fn domain(&self) -> String {
        self.domain
            .as_ref()
            .map_or(Value::Null, Domain::summary)
            .to_json()
    }

    /// Ten verification columns per probe.
    #[wasm_bindgen(getter)]
    pub fn reference(&self) -> Vec<f64> {
        self.reference.clone()
    }

    /// `verify.py` for `rows` reference rows.
    pub fn verifier(&self, rows: usize, abs_tol: f64, rel_tol: f64) -> Result<String, JsError> {
        self.program
            .verifier(self.domain.as_ref(), rows, abs_tol, rel_tol)
            .map_err(js_error)
    }
}
