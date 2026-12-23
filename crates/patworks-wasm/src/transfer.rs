//! Bindings for calibration transfer (`patworks_core::transfer`) and axis
//! resampling (`patworks_core::interpolate`). Options arrive checked and
//! resolved by `web/patworks.js`; counts cross as JS numbers (see `whole`).

use super::{js_error, number, whole, JsError};
use patworks_core::interpolate::{Fill, Interpolator, Method};
use patworks_core::transfer::{DsOptions, PdsOptions, SstOptions, Transfer};
use patworks_core::{Error, Mat};
use wasm_bindgen::prelude::*;

/// A row-major matrix whose shape crosses as JS numbers; a wrong count of
/// values is reported with the numbers given (not clamped to usize).
fn shaped(x: &[f64], rows: f64, cols: f64) -> Result<Mat, JsError> {
    let (r, c) = (whole("rows", rows, 0)?, whole("cols", cols, 0)?);
    if rows * cols != x.len() as f64 || r.checked_mul(c) != Some(x.len()) {
        return Err(js_error(Error::new(
            "patworks:arguments:Size",
            format!(
                "Expected {} x {} values, received {}.",
                number(rows),
                number(cols),
                x.len()
            ),
        )));
    }
    Mat::new(r, c, x.to_vec()).map_err(js_error)
}

#[cfg(feature = "extra")]
/// A count as given, for messages: above usize::MAX `whole` clamps it, and
/// the engine's message would show the clamped value.
fn given(result: Result<Transfer, Error>, count: f64) -> Result<TransferModel, JsError> {
    result.map(TransferModel).map_err(|mut error| {
        if count > usize::MAX as f64 {
            error.message = error
                .message
                .replace(&usize::MAX.to_string(), &number(count));
        }
        js_error(error)
    })
}

#[cfg(feature = "extra")]
/// A fitted transfer map from the secondary to the primary instrument.
#[wasm_bindgen]
pub struct TransferModel(Transfer);

#[cfg(feature = "extra")]
#[wasm_bindgen]
impl TransferModel {
    /// `DirectStandardization` on paired standards (row-major, rows x cols
    /// each): `secondary` is PATworks' X, `primary` its Metadata.XSource.
    #[wasm_bindgen(js_name = fitDirect)]
    pub fn fit_direct(
        secondary: &[f64],
        primary: &[f64],
        rows: f64,
        cols: f64,
        background_correction: bool,
    ) -> Result<TransferModel, JsError> {
        let options = DsOptions {
            background_correction,
        };
        Transfer::direct(
            &shaped(secondary, rows, cols)?,
            &shaped(primary, rows, cols)?,
            options,
        )
        .map(TransferModel)
        .map_err(js_error)
    }

    /// `PiecewiseDirectStandardization`.
    #[wasm_bindgen(js_name = fitPiecewise)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_piecewise(
        secondary: &[f64],
        primary: &[f64],
        rows: f64,
        cols: f64,
        window_length: f64,
        num_components: f64,
        scale: bool,
        pooling_window: f64,
        background_correction: bool,
    ) -> Result<TransferModel, JsError> {
        let options = PdsOptions {
            window_length: whole("WindowLength", window_length, 1)?,
            num_components: whole("NumComponents", num_components, 1)?,
            scale,
            pooling_window: whole("PoolingWindow", pooling_window, 1)?,
            background_correction,
        };
        given(
            Transfer::piecewise(
                &shaped(secondary, rows, cols)?,
                &shaped(primary, rows, cols)?,
                options,
            ),
            num_components,
        )
    }

    /// `SpectralSpaceTransform`.
    #[wasm_bindgen(js_name = fitSpectralSpace)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_spectral_space(
        secondary: &[f64],
        primary: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        with_mean: bool,
        with_std: bool,
    ) -> Result<TransferModel, JsError> {
        let options = SstOptions {
            num_components: whole("NumComponents", num_components, 1)?,
            with_mean,
            with_std,
        };
        given(
            Transfer::spectral_space(
                &shaped(secondary, rows, cols)?,
                &shaped(primary, rows, cols)?,
                options,
            ),
            num_components,
        )
    }

    /// Map secondary spectra (rows x cols, the standards' width) into the
    /// primary space.
    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = shaped(x, rows, self.0.columns as f64)?;
        Ok(self.0.transform(&x).map_err(js_error)?.data)
    }

    /// The dense p x p map T (row-major): transform(X) = X T + bias.
    /// Refused above 2^25 values (`patworks:adaptation:TooLarge`).
    #[wasm_bindgen(js_name = denseMap)]
    pub fn dense_map(&self) -> Result<Vec<f64>, JsError> {
        Ok(self.0.dense().map_err(js_error)?.data)
    }

    #[wasm_bindgen(getter)]
    pub fn bias(&self) -> Vec<f64> {
        self.0.bias.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn columns(&self) -> usize {
        self.0.columns
    }

    /// PATworks' warnings, one per entry.
    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> Vec<String> {
        self.0.warnings.clone()
    }

    /// PDS windows with fewer stable components than asked (0 otherwise).
    #[wasm_bindgen(getter, js_name = unstableWindows)]
    pub fn unstable_windows(&self) -> usize {
        self.0.unstable_windows
    }
}

#[cfg(feature = "start")]
/// Resample rows onto `common` (`XAxisInterpolator`). `axis` has one value
/// per column, or one per value of `x` (an axis per row). `left` / `right`:
/// a fill value (NaN by default in JS) or undefined for the end value.
#[wasm_bindgen(js_name = interpolateAxis)]
#[allow(clippy::too_many_arguments)]
pub fn interpolate_axis(
    x: &[f64],
    rows: f64,
    cols: f64,
    axis: &[f64],
    common: Vec<f64>,
    method: &str,
    left: Option<f64>,
    right: Option<f64>,
) -> Result<Vec<f64>, JsError> {
    let fill = |value: Option<f64>| value.map_or(Fill::End, Fill::Value);
    let interpolator = Interpolator::new(
        common,
        Method::parse(method).map_err(js_error)?,
        fill(left),
        fill(right),
    )
    .map_err(js_error)?;
    let x = shaped(x, rows, cols)?;
    Ok(interpolator.transform(&x, axis).map_err(js_error)?.data)
}
