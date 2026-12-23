//! What a binding throws. (A module of its own: the macro on an `extern`
//! block needs the name `core` for the standard library.)

use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

/// A JavaScript `Error` with the engine's text and, for an error about one
/// row, that row (0-based) as its property `row`. (It holds the JavaScript
/// value, one word: every binding returns it.)
pub struct JsError(JsValue);

impl JsError {
    pub fn new(message: &str) -> JsError {
        JsError(wasm_bindgen::JsError::new(message).into())
    }
}

#[wasm_bindgen]
extern "C" {
    type RowError;
    #[wasm_bindgen(method, setter)]
    fn set_row(this: &RowError, row: f64);
}

impl From<JsError> for JsValue {
    fn from(error: JsError) -> JsValue {
        error.0
    }
}

pub fn js_error(error: patworks_core::Error) -> JsError {
    let thrown = JsError::new(&error.to_string());
    if let Some(row) = error.row {
        thrown.0.unchecked_ref::<RowError>().set_row(row as f64);
    }
    thrown
}
