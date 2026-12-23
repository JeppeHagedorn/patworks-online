//! A fitted regression model as plain numbers, and back.
//!
//! The diagnostics run in the extras module, but the models are fitted in
//! the start module, and two WebAssembly modules share no memory. So the
//! start module exports a fitted model's complete state (`state()`, a flat
//! `Float64Array`) and the extras module rebuilds the same model from it
//! (`fromState()`): every field is copied bit for bit, nothing is refitted.
//! The encoders destructure every field, so a field added to a model and
//! not carried here is a compile error.

use crate::{JsError, MlrModel, PcrModel, PlsModel};
use patworks_core as core;
use patworks_core::{Mat, RegressionOptions};
use wasm_bindgen::prelude::*;

const PLS: f64 = 1.0;
const PCR: f64 = 2.0;
const MLR: f64 = 3.0;
/// Bumped when a layout changes: a state is only read by the build that wrote it.
const VERSION: f64 = 1.0;

struct Writer(Vec<f64>);

impl Writer {
    fn new(kind: f64) -> Writer {
        Writer(vec![kind, VERSION])
    }
    fn count(&mut self, v: usize) {
        self.0.push(v as f64);
    }
    fn flag(&mut self, v: bool) {
        self.0.push(if v { 1.0 } else { 0.0 });
    }
    fn number(&mut self, v: f64) {
        self.0.push(v);
    }
    fn vector(&mut self, v: &[f64]) {
        self.count(v.len());
        self.0.extend_from_slice(v);
    }
    fn matrix(&mut self, m: &Mat) {
        self.count(m.rows);
        self.count(m.cols);
        self.0.extend_from_slice(&m.data);
    }
}

struct Reader<'a> {
    data: &'a [f64],
    at: usize,
}

fn invalid() -> JsError {
    JsError::new("Not a model state written by this engine build (patworks:internal:ModelState)")
}

impl<'a> Reader<'a> {
    fn new(data: &'a [f64], kind: f64) -> Result<Reader<'a>, JsError> {
        if data.len() < 2 || data[0] != kind || data[1] != VERSION {
            return Err(invalid());
        }
        Ok(Reader { data, at: 2 })
    }
    fn number(&mut self) -> Result<f64, JsError> {
        let v = *self.data.get(self.at).ok_or_else(invalid)?;
        self.at += 1;
        Ok(v)
    }
    fn count(&mut self) -> Result<usize, JsError> {
        let v = self.number()?;
        if !(v >= 0.0 && v.fract() == 0.0 && v <= 9_007_199_254_740_992.0) {
            return Err(invalid());
        }
        Ok(v as usize)
    }
    fn flag(&mut self) -> Result<bool, JsError> {
        match self.number()? {
            0.0 => Ok(false),
            1.0 => Ok(true),
            _ => Err(invalid()),
        }
    }
    fn take(&mut self, len: usize) -> Result<Vec<f64>, JsError> {
        let end = self.at.checked_add(len).ok_or_else(invalid)?;
        let v = self.data.get(self.at..end).ok_or_else(invalid)?.to_vec();
        self.at = end;
        Ok(v)
    }
    fn vector(&mut self) -> Result<Vec<f64>, JsError> {
        let len = self.count()?;
        self.take(len)
    }
    fn matrix(&mut self) -> Result<Mat, JsError> {
        let rows = self.count()?;
        let cols = self.count()?;
        let data = self.take(rows.checked_mul(cols).ok_or_else(invalid)?)?;
        Ok(Mat { rows, cols, data })
    }
    fn options(&mut self) -> Result<RegressionOptions, JsError> {
        Ok(RegressionOptions {
            fit_intercept: self.flag()?,
            scale: self.flag()?,
        })
    }
    fn finish<T>(self, value: T) -> Result<T, JsError> {
        if self.at != self.data.len() {
            return Err(invalid());
        }
        Ok(value)
    }
}

// Both modules (wave 8): the extras module fits PLS with the other
// algorithms and the start module rebuilds the model from this state.
#[wasm_bindgen]
impl PlsModel {
    /// The fitted model as numbers, for `fromState` in another module.
    pub fn state(&self) -> Vec<f64> {
        let core::Pls {
            num_components,
            scale,
            x_mean,
            x_std,
            y_mean,
            y_std,
            x_scores,
            x_weights,
            x_loadings,
            x_rotations,
            y_loadings,
            component_coefficients,
            coef,
            intercept,
            explained_x_variance_ratio,
            explained_y_variance_ratio,
            max_stable_components,
        } = &self.0;
        let mut w = Writer::new(PLS);
        w.count(*num_components);
        w.flag(*scale);
        w.vector(x_mean);
        w.vector(x_std);
        w.number(*y_mean);
        w.number(*y_std);
        w.matrix(x_scores);
        w.matrix(x_weights);
        w.matrix(x_loadings);
        w.matrix(x_rotations);
        w.vector(y_loadings);
        w.matrix(component_coefficients);
        w.vector(coef);
        w.number(*intercept);
        w.vector(explained_x_variance_ratio);
        w.vector(explained_y_variance_ratio);
        w.count(*max_stable_components);
        w.0
    }
}

#[wasm_bindgen]
impl PlsModel {
    /// The model `state()` describes, the same bit for bit.
    #[wasm_bindgen(js_name = fromState)]
    pub fn from_state(state: &[f64]) -> Result<PlsModel, JsError> {
        let mut r = Reader::new(state, PLS)?;
        let model = core::Pls {
            num_components: r.count()?,
            scale: r.flag()?,
            x_mean: r.vector()?,
            x_std: r.vector()?,
            y_mean: r.number()?,
            y_std: r.number()?,
            x_scores: r.matrix()?,
            x_weights: r.matrix()?,
            x_loadings: r.matrix()?,
            x_rotations: r.matrix()?,
            y_loadings: r.vector()?,
            component_coefficients: r.matrix()?,
            coef: r.vector()?,
            intercept: r.number()?,
            explained_x_variance_ratio: r.vector()?,
            explained_y_variance_ratio: r.vector()?,
            max_stable_components: r.count()?,
        };
        r.finish(PlsModel(model))
    }
}

#[cfg(feature = "start")]
#[wasm_bindgen]
impl PcrModel {
    /// The fitted model as numbers, for `fromState` in another module.
    pub fn state(&self) -> Vec<f64> {
        let core::Pcr {
            num_components,
            options,
            num_samples,
            x_mean,
            x_scale,
            y_mean,
            x_loadings,
            x_scores,
            singular_values,
            explained_variance,
            explained_variance_ratio,
            score_coefficients,
            component_coefficients,
            coef,
            intercept,
        } = &self.0;
        let RegressionOptions {
            fit_intercept,
            scale,
        } = options;
        let mut w = Writer::new(PCR);
        w.count(*num_components);
        w.flag(*fit_intercept);
        w.flag(*scale);
        w.count(*num_samples);
        w.vector(x_mean);
        w.vector(x_scale);
        w.number(*y_mean);
        w.matrix(x_loadings);
        w.matrix(x_scores);
        w.vector(singular_values);
        w.vector(explained_variance);
        w.vector(explained_variance_ratio);
        w.vector(score_coefficients);
        w.matrix(component_coefficients);
        w.vector(coef);
        w.number(*intercept);
        w.0
    }
}

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl PcrModel {
    /// The model `state()` describes, the same bit for bit.
    #[wasm_bindgen(js_name = fromState)]
    pub fn from_state(state: &[f64]) -> Result<PcrModel, JsError> {
        let mut r = Reader::new(state, PCR)?;
        let model = core::Pcr {
            num_components: r.count()?,
            options: r.options()?,
            num_samples: r.count()?,
            x_mean: r.vector()?,
            x_scale: r.vector()?,
            y_mean: r.number()?,
            x_loadings: r.matrix()?,
            x_scores: r.matrix()?,
            singular_values: r.vector()?,
            explained_variance: r.vector()?,
            explained_variance_ratio: r.vector()?,
            score_coefficients: r.vector()?,
            component_coefficients: r.matrix()?,
            coef: r.vector()?,
            intercept: r.number()?,
        };
        r.finish(PcrModel(model))
    }
}

#[cfg(feature = "start")]
#[wasm_bindgen]
impl MlrModel {
    /// The fitted model as numbers, for `fromState` in another module.
    pub fn state(&self) -> Vec<f64> {
        let core::Mlr {
            options,
            num_samples,
            x_mean,
            x_scale,
            y_mean,
            rank,
            coef,
            intercept,
        } = &self.0;
        let RegressionOptions {
            fit_intercept,
            scale,
        } = options;
        let mut w = Writer::new(MLR);
        w.flag(*fit_intercept);
        w.flag(*scale);
        w.count(*num_samples);
        w.vector(x_mean);
        w.vector(x_scale);
        w.number(*y_mean);
        w.count(*rank);
        w.vector(coef);
        w.number(*intercept);
        w.0
    }
}

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl MlrModel {
    /// The model `state()` describes, the same bit for bit.
    #[wasm_bindgen(js_name = fromState)]
    pub fn from_state(state: &[f64]) -> Result<MlrModel, JsError> {
        let mut r = Reader::new(state, MLR)?;
        let model = core::Mlr {
            options: r.options()?,
            num_samples: r.count()?,
            x_mean: r.vector()?,
            x_scale: r.vector()?,
            y_mean: r.number()?,
            rank: r.count()?,
            coef: r.vector()?,
            intercept: r.number()?,
        };
        r.finish(MlrModel(model))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data() -> (Vec<f64>, Vec<f64>) {
        let (n, p) = (12, 7);
        let x: Vec<f64> = (0..n * p)
            .map(|k| ((k * 7919 % 97) as f64).sin() + k as f64 * 0.01)
            .collect();
        let y: Vec<f64> = (0..n)
            .map(|i| x[i * p] - 2.0 * x[i * p + 3] + 0.1 * i as f64)
            .collect();
        (x, y)
    }

    #[test]
    fn states_rebuild_the_same_models() {
        let (x, y) = data();
        let x = Mat {
            rows: 12,
            cols: 7,
            data: x,
        };
        let pls = PlsModel(core::Pls::fit(&x, &y, 4, true).unwrap());
        let again = PlsModel::from_state(&pls.state()).ok().unwrap();
        assert_eq!(format!("{:?}", pls.0), format!("{:?}", again.0));
        assert_eq!(pls.state(), again.state());
        let options = RegressionOptions {
            fit_intercept: true,
            scale: true,
        };
        let pcr = PcrModel(core::Pcr::fit(&x, &y, 3, options).unwrap());
        let again = PcrModel::from_state(&pcr.state()).ok().unwrap();
        assert_eq!(format!("{:?}", pcr.0), format!("{:?}", again.0));
        let mlr = MlrModel(core::Mlr::fit(&x, &y, options).unwrap());
        let again = MlrModel::from_state(&mlr.state()).ok().unwrap();
        assert_eq!(format!("{:?}", mlr.0), format!("{:?}", again.0));
    }
}
