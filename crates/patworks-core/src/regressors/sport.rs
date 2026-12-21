//! `patworks.regression.SPORT`: sequential preprocessing through
//! orthogonalisation (Roger, Biancolillo & Marini 2020), one response.
//!
//! Views are preprocessings of the same spectra (none for the raw
//! spectra), in order. View k is fitted on the calibration spectra, centred
//! (a constant column on its exact value), orthogonalised against the PLS
//! scores of the earlier views (least squares), and a PLS1 (centring only)
//! with `num_components[k]` latent variables is fitted to what the earlier
//! views left of the centred response; its stable scores join the earlier
//! ones. A view is skipped when its count is 0, when n - 1 components are
//! already used, when the response is explained to rounding, or when the
//! orthogonalised view is zero to rounding. Predictions are the response
//! mean plus each view's contribution.

use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::{norm, Mat};
use crate::pipeline::{FittedPreprocessing, Preprocessing};
use crate::pls::Pls;

#[derive(Clone, Debug)]
pub struct SportView {
    /// The view's preprocessing, `None` for the raw spectra.
    pub fitted: Option<FittedPreprocessing>,
    pub block_mean: Vec<f64>,
    /// used x p coefficients of the earlier scores.
    pub prior_score_coefficients: Mat,
    pub model: Pls,
    pub retained: usize,
}

#[derive(Clone, Debug)]
pub struct Sport {
    pub num_components: Vec<usize>,
    /// One entry per view; `None` when the view was skipped.
    pub views: Vec<Option<SportView>>,
    pub y_mean: f64,
    pub num_features_in: usize,
}

impl Sport {
    pub fn num_components_fitted(&self) -> Vec<usize> {
        self.views
            .iter()
            .map(|v| v.as_ref().map_or(0, |v| v.retained))
            .collect()
    }

    /// Fit on `x` (n x p) and `y`; `views[k]` is the preprocessing of view k
    /// (`None`: raw spectra), `axis` the spectra's axis for steps that use it.
    pub fn fit(
        x: &Mat,
        y: &[f64],
        views: &[Option<Preprocessing>],
        num_components: &[usize],
        axis: Option<&[f64]>,
    ) -> Result<Sport> {
        if views.is_empty() {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonempty",
                "Supply at least one preprocessing view.",
            ));
        }
        if num_components.len() != views.len() {
            return Err(Error::new(
                "patworks:regression:SPORTComponents",
                "Specify one component count per preprocessing view.",
            ));
        }
        let n = x.rows;
        if n < 2 {
            return Err(Error::new(
                "patworks:regression:SPORTSamples",
                "Supply at least two training specimens.",
            ));
        }
        if y.len() != n {
            return Err(Error::new(
                "patworks:regression:ResponseSize",
                "Responses must have one row per input sample.",
            ));
        }
        if !x.is_finite() || !y.iter().all(|v| v.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Value must be finite.",
            ));
        }
        let y_mean = if y.iter().all(|v| *v == y[0]) {
            y[0]
        } else {
            y.iter().sum::<f64>() / n as f64
        };
        let mut residual: Vec<f64> = y.iter().map(|v| v - y_mean).collect();
        let response_floor = n as f64 * f64::EPSILON * norm(&residual);
        let mut scores: Vec<Vec<f64>> = Vec::new();
        let mut fitted_views: Vec<Option<SportView>> = Vec::with_capacity(views.len());
        for (k, view) in views.iter().enumerate() {
            if num_components[k] == 0 || scores.len() == n - 1 || norm(&residual) <= response_floor
            {
                fitted_views.push(None);
                continue;
            }
            let (fitted, block) = match view {
                Some(steps) => {
                    let (f, b) = steps.fit_transform(x, axis)?;
                    (Some(f), b)
                }
                None => (None, x.clone()),
            };
            if block.rows != n {
                return Err(Error::new(
                    "patworks:regression:SPORTViewRows",
                    "Every preprocessing view must preserve specimens.",
                ));
            }
            let p = block.cols;
            if num_components[k] > (n - 1).min(p) {
                return Err(Error::new(
                    "patworks:regression:TooManyComponents",
                    format!(
                        "Requested components exceed the centered dimensions of view {}.",
                        k + 1
                    ),
                ));
            }
            let mut center = block.column_means();
            for (j, c) in center.iter_mut().enumerate() {
                let first = block.data[j];
                if (0..n).all(|i| block.data[i * p + j] == first) {
                    *c = first;
                }
            }
            let mut centred = block;
            for i in 0..n {
                for (v, c) in centred.row_mut(i).iter_mut().zip(&center) {
                    *v -= c;
                }
            }
            let block_floor = n.max(p) as f64 * f64::EPSILON * norm(&centred.data);
            let used = scores.len();
            let mut adjustment = Mat::zeros(used, p);
            if used > 0 {
                let qr = Qr::new(&scores);
                for j in 0..p {
                    let column = centred.column(j);
                    let c = qr.solve(&column);
                    for (a, v) in c.iter().enumerate() {
                        adjustment.data[a * p + j] = *v;
                    }
                }
                for i in 0..n {
                    for a in 0..used {
                        let s = scores[a][i];
                        for j in 0..p {
                            centred.data[i * p + j] -= s * adjustment.data[a * p + j];
                        }
                    }
                }
            }
            if norm(&centred.data) <= block_floor {
                fitted_views.push(None);
                continue;
            }
            let requested = num_components[k].min(n - 1 - used);
            let model = Pls::fit(&centred, &residual, requested, false)?;
            let retained = model.max_stable_components;
            if retained == 0 {
                fitted_views.push(None);
                continue;
            }
            for a in 0..retained {
                scores.push(model.x_scores.column(a));
            }
            let fitted_values = model.predict(&centred)?;
            for (r, f) in residual.iter_mut().zip(&fitted_values) {
                *r -= f;
            }
            fitted_views.push(Some(SportView {
                fitted,
                block_mean: center,
                prior_score_coefficients: adjustment,
                model,
                retained,
            }));
        }
        Ok(Sport {
            num_components: num_components.to_vec(),
            views: fitted_views,
            y_mean,
            num_features_in: x.cols,
        })
    }

    /// Predictions and the n x views contributions (row-major).
    pub fn predict(&self, x: &Mat) -> Result<(Vec<f64>, Mat)> {
        if x.cols != self.num_features_in {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                "Input feature count changed.",
            ));
        }
        let n = x.rows;
        let count = self.views.len();
        let mut contributions = Mat::zeros(n, count);
        let mut scores: Vec<Vec<f64>> = Vec::new();
        for (k, view) in self.views.iter().enumerate() {
            let Some(view) = view else { continue };
            let mut block = match &view.fitted {
                Some(f) => f.transform(x)?,
                None => x.clone(),
            };
            let p = block.cols;
            let used = scores.len();
            for i in 0..n {
                for (j, v) in block.row_mut(i).iter_mut().enumerate() {
                    let mut prior = 0.0;
                    for a in 0..used {
                        prior += scores[a][i] * view.prior_score_coefficients.data[a * p + j];
                    }
                    *v = *v - view.block_mean[j] - prior;
                }
            }
            let part = view.model.predict(&block)?;
            for i in 0..n {
                contributions.data[i * count + k] = part[i];
            }
            let next = view.model.transform(&block)?;
            for a in 0..view.retained {
                scores.push(next.column(a));
            }
        }
        let values = (0..n)
            .map(|i| self.y_mean + contributions.row(i).iter().sum::<f64>())
            .collect();
        Ok((values, contributions))
    }
}
