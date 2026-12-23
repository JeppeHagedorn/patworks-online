//! Bindings of `patworks_core::prep_completions` (wave 8), in the extras
//! module: the inverse transforms and factor methods of one fitted scaler
//! step (PATworks' `inverseTransform`, `scaleFactors`, `dilutionFactors`,
//! `fiberCenters`), and the chain's transform with group codes and the
//! fitted GroupCenter / FittedImputer / VIPSelector / SRSelector items.
//! They are methods of the chain (`SupervisedPreprocessor`) that
//! `web/patworks.js` fits steps with.

use super::{js_error, matrix_of, JsError};
use crate::plsfam::SupervisedPreprocessor;
use patworks_core::error::Error;
use patworks_core::json::Value;
use patworks_core::matrix::Mat;
use patworks_core::preprocess::Fitted;
use patworks_core::{prep_completions as prep, preprocess::normalization};
use wasm_bindgen::prelude::*;

impl SupervisedPreprocessor {
    fn single(&self) -> Result<&Fitted, JsError> {
        self.fitted.single_step().ok_or_else(|| {
            js_error(Error::new(
                "patworks:preprocessing:InvalidOption",
                "These methods need fitted steps of exactly one step (fit the scaler on its own).",
            ))
        })
    }
}

#[wasm_bindgen]
impl SupervisedPreprocessor {
    /// PATworks `inverseTransform` of the one fitted step: `factors`
    /// (PoissonScaler's RowFactors, PQN's dilution factors) and `centers`
    /// (FeatureModeScaler's fiber centres, rows x `centers_cols`, row-major)
    /// as given, `None` when not.
    #[wasm_bindgen(js_name = inverseTransform)]
    pub fn inverse_transform(
        &self,
        y: &[f64],
        rows: f64,
        factors: Option<Vec<f64>>,
        centers: Option<Vec<f64>>,
        centers_cols: f64,
    ) -> Result<Vec<f64>, JsError> {
        let fitted = self.single()?;
        let y = matrix_of(y, rows, fitted.columns as f64)?;
        let centers = match centers {
            Some(c) => {
                let cols = if centers_cols > 0.0 {
                    centers_cols
                } else {
                    0.0
                };
                let rows = if cols > 0.0 {
                    c.len() as f64 / cols
                } else {
                    0.0
                };
                Some(if c.is_empty() {
                    Mat::zeros(0, 0)
                } else {
                    matrix_of(&c, rows.floor(), cols)?
                })
            }
            None => None,
        };
        prep::inverse_transform(fitted, &y, factors.as_deref(), centers.as_ref())
            .map(|m| m.data)
            .map_err(js_error)
    }

    /// `PoissonScaler.scaleFactors` of rows `x`.
    #[wasm_bindgen(js_name = scaleFactors)]
    pub fn scale_factors(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let fitted = self.single()?;
        let x = matrix_of(x, rows, fitted.columns as f64)?;
        prep::scale_factors(fitted, &x).map_err(js_error)
    }

    /// `PQN.dilutionFactors` of rows `x`.
    #[wasm_bindgen(js_name = dilutionFactors)]
    pub fn dilution_factors(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let fitted = self.single()?;
        let x = matrix_of(x, rows, fitted.columns as f64)?;
        normalization::dilution_factors(fitted, &x).map_err(js_error)
    }

    /// `FeatureModeScaler.fiberCenters` of rows `x`: rows x fibers, row-major.
    #[wasm_bindgen(js_name = fiberCenters)]
    pub fn fiber_centers(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let fitted = self.single()?;
        let x = matrix_of(x, rows, fitted.columns as f64)?;
        prep::fiber_centers(fitted, &x)
            .map(|m| m.data)
            .map_err(js_error)
    }

    /// `transform` with one group code per row (the fit's coding; empty for
    /// none), for GroupCenter in Mode "within".
    #[wasm_bindgen(js_name = transformGrouped)]
    pub fn transform_grouped(
        &self,
        x: &[f64],
        rows: f64,
        groups: &[u32],
    ) -> Result<Vec<f64>, JsError> {
        let x = matrix_of(x, rows, self.fitted.columns_in as f64)?;
        let codes: Option<Vec<usize>> =
            (!groups.is_empty()).then(|| groups.iter().map(|g| *g as usize).collect());
        self.fitted
            .transform_grouped(&x, codes.as_deref())
            .map(|m| m.data)
            .map_err(js_error)
    }

    /// What the chain's GroupCenter, FittedImputer, VIPSelector and
    /// SRSelector items learned, in order, as JSON (`FittedPrep::to_json`).
    #[wasm_bindgen(getter, js_name = prepSteps)]
    pub fn prep_steps(&self) -> String {
        Value::Array(
            self.fitted
                .prep_items()
                .iter()
                .map(|f| f.to_json())
                .collect(),
        )
        .to_json()
    }
}
