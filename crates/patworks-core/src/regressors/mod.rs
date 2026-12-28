//! Regressors of `patworks.regression` beyond PLS, PCR and MLR (wave 7):
//!
//! | Module          | PATworks source                                           |
//! |-----------------|-----------------------------------------------------------|
//! | [`huber_pls`]   | `HuberPLS.m` (iteratively reweighted PLS1, Huber weights) |
//! | [`kernel`]      | `+internal/{kernelMatrix,kernelScale,centerKernel}.m`, `+internal/+kernel/{kernelMatrix,medianScale}.m` |
//! | [`kernel_pls`]  | `KernelPLS.m` (kernel NIPALS, Rosipal & Trejo 2001)       |
//! | [`lssvm`]       | `LSSVM.m`, `+internal/kernelPredict.m`                    |
//! | [`lw_pls`]      | `LocallyWeightedPLS.m`, `+internal/{neighborSearch,shrinkCovariance}.m` |
//! | [`sbc`]         | `SBC.m` (science-based calibration)                       |
//! | [`di_pls`]      | `DomainInvariantPLS.m` (di-PLS)                           |
//! | [`sport`]       | `SPORT.m` (sequential preprocessing through orthogonalisation) |
//!
//! One response each (the JavaScript API's datasets carry one); PATworks'
//! KernelPLS, LSSVM and LocallyWeightedPLS also take several. The
//! meta-estimators MultiBlockRegressor and PredictionEnsemble are composed
//! in `web/patworks.js` from these models and the pipeline.

// Index loops mirror the MATLAB they port; `!(x > 0)` keeps NaN refused.
#![allow(clippy::needless_range_loop, clippy::neg_cmp_op_on_partial_ord)]

pub mod di_pls;
pub mod huber_pls;
pub mod kernel;
pub mod kernel_pls;
pub(crate) mod linalg;
pub mod lssvm;
pub mod lw_pls;
pub mod sbc;
pub mod sport;

use crate::error::{Error, Result};
use crate::matrix::Mat;

/// Calibration rows and responses: finite, one response per row.
/// [`check_xy`] for a matrix of responses, one row per input sample.
pub(crate) fn check_responses(x: &Mat, y: &Mat) -> Result<()> {
    let first = if y.cols == 0 { &[] } else { &y.data[..y.rows] };
    check_xy(x, first)?;
    if !y.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Value must be finite.",
        ));
    }
    Ok(())
}

pub(crate) fn check_xy(x: &Mat, y: &[f64]) -> Result<()> {
    if y.len() != x.rows {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            "Responses must have one row per input sample.",
        ));
    }
    if y.is_empty() {
        return Err(Error::new(
            "patworks:estimator:MissingResponses",
            "Supply responses Y (or a SpectralData with responses).",
        ));
    }
    if !x.is_finite() || !y.iter().all(|v| v.is_finite()) {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Value must be finite.",
        ));
    }
    Ok(())
}

/// New rows: the fitted width, finite.
pub(crate) fn check_features(x: &Mat, width: usize) -> Result<()> {
    if x.cols != width {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            format!("Expected {width} variables, received {}.", x.cols),
        ));
    }
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Value must be finite.",
        ));
    }
    Ok(())
}

/// At least two calibration rows (`NativeRegressorBase.beginFit`).
pub(crate) fn check_two_rows(n: usize) -> Result<()> {
    if n < 2 {
        return Err(Error::new(
            "patworks:regression:TooFewSamples",
            "At least two calibration rows are required.",
        ));
    }
    Ok(())
}
