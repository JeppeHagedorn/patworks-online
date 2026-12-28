//! `patworks.regression.SPORT`: sequential preprocessing through
//! orthogonalisation (Roger, Biancolillo & Marini 2020), one response.
//!
//! Views are preprocessings of the same spectra, in order. The caller fits
//! view k when [`SportFit::wants`] it, on the calibration spectra and their
//! responses, and hands its output to [`SportFit::add`]: the block is centred
//! (a constant column on its exact value), orthogonalised against the PLS
//! scores of the earlier views (least squares), and a PLS1 (centring only)
//! with `num_components[k]` latent variables is fitted to what the earlier
//! views left of the centred response; its stable scores join the earlier
//! ones. A view is skipped when its count is 0, when n - 1 components are
//! already used, when the response is explained to rounding (then it is not
//! even fitted), or when the orthogonalised view is zero to rounding.
//! Predictions are the response mean plus each view's contribution.

use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::{norm, Mat};
use crate::pls::Pls;

#[derive(Clone, Debug)]
pub struct SportView {
    pub block_mean: Vec<f64>,
    /// used x p coefficients of the earlier scores.
    pub prior_score_coefficients: Mat,
    pub model: Pls,
    pub retained: usize,
}

#[derive(Clone, Debug)]
pub struct Sport {
    /// One entry per view; `None` when the view was skipped.
    pub views: Vec<Option<SportView>>,
    pub y_mean: f64,
}

/// A fit under way: the views so far, their scores, and what they left of the
/// response.
#[derive(Clone, Debug)]
pub struct SportFit {
    num_components: Vec<usize>,
    views: Vec<Option<SportView>>,
    y_mean: f64,
    residual: Vec<f64>,
    response_floor: f64,
    scores: Vec<Vec<f64>>,
}

impl SportFit {
    /// `y`: one response per calibration row; `num_components`: a count for
    /// each of the `views`.
    pub fn new(y: &[f64], num_components: &[usize], views: usize) -> Result<SportFit> {
        if views == 0 {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonempty",
                "Supply at least one preprocessing view.",
            ));
        }
        if num_components.len() != views {
            return Err(Error::new(
                "patworks:regression:SPORTComponents",
                "Specify one component count per preprocessing view.",
            ));
        }
        let n = y.len();
        if n < 2 {
            return Err(Error::new(
                "patworks:regression:SPORTSamples",
                "Supply at least two training specimens.",
            ));
        }
        if !y.iter().all(|v| v.is_finite()) {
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
        let residual: Vec<f64> = y.iter().map(|v| v - y_mean).collect();
        Ok(SportFit {
            num_components: num_components.to_vec(),
            views: Vec::with_capacity(views),
            y_mean,
            response_floor: n as f64 * f64::EPSILON * norm(&residual),
            residual,
            scores: Vec::new(),
        })
    }

    /// Whether the next view has anything to do; else it is skipped here, and
    /// need not be fitted.
    pub fn wants(&mut self) -> bool {
        let k = self.views.len();
        let wanted = k < self.num_components.len()
            && self.num_components[k] > 0
            && self.scores.len() < self.residual.len() - 1
            && norm(&self.residual) > self.response_floor;
        if !wanted && k < self.num_components.len() {
            self.views.push(None);
        }
        wanted
    }

    /// The next view's output for the calibration rows.
    pub fn add(&mut self, block: Mat) -> Result<()> {
        let view = self.fit_view(block)?;
        self.views.push(view);
        Ok(())
    }

    fn fit_view(&mut self, block: Mat) -> Result<Option<SportView>> {
        let n = self.residual.len();
        let k = self.views.len();
        if block.rows != n {
            return Err(Error::new(
                "patworks:regression:SPORTViewRows",
                "Every preprocessing view must preserve specimens.",
            ));
        }
        if !block.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Value must be finite.",
            ));
        }
        let p = block.cols;
        if self.num_components[k] > (n - 1).min(p) {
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
        let used = self.scores.len();
        let mut adjustment = Mat::zeros(used, p);
        if used > 0 {
            let qr = Qr::new(&self.scores);
            for j in 0..p {
                let column = centred.column(j);
                let c = qr.solve(&column);
                for (a, v) in c.iter().enumerate() {
                    adjustment.data[a * p + j] = *v;
                }
            }
            for i in 0..n {
                for a in 0..used {
                    let s = self.scores[a][i];
                    for j in 0..p {
                        centred.data[i * p + j] -= s * adjustment.data[a * p + j];
                    }
                }
            }
        }
        if norm(&centred.data) <= block_floor {
            return Ok(None);
        }
        let requested = self.num_components[k].min(n - 1 - used);
        let model = Pls::fit(&centred, &self.residual, requested, false)?;
        let retained = model.max_stable_components;
        if retained == 0 {
            return Ok(None);
        }
        for a in 0..retained {
            self.scores.push(model.x_scores.column(a));
        }
        let fitted_values = model.predict(&centred)?;
        for (r, f) in self.residual.iter_mut().zip(&fitted_values) {
            *r -= f;
        }
        Ok(Some(SportView {
            block_mean: center,
            prior_score_coefficients: adjustment,
            model,
            retained,
        }))
    }

    /// The model of the views added so far.
    pub fn finish(self) -> Sport {
        Sport {
            views: self.views,
            y_mean: self.y_mean,
        }
    }
}

impl Sport {
    pub fn num_components_fitted(&self) -> Vec<usize> {
        self.views
            .iter()
            .map(|v| v.as_ref().map_or(0, |v| v.retained))
            .collect()
    }

    /// Predictions of `rows` rows and their rows x views contributions
    /// (row-major). `blocks`: the rows as every view that was not skipped
    /// gives them, one row-major block after the other.
    pub fn predict(&self, blocks: &[f64], rows: usize) -> Result<(Vec<f64>, Mat)> {
        let width: usize = self.views.iter().flatten().map(|v| v.block_mean.len()).sum();
        if blocks.len() != rows * width {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                "Input feature count changed.",
            ));
        }
        let count = self.views.len();
        let mut contributions = Mat::zeros(rows, count);
        let mut scores: Vec<Vec<f64>> = Vec::new();
        let mut rest = blocks;
        for (k, view) in self.views.iter().enumerate() {
            let Some(view) = view else { continue };
            let p = view.block_mean.len();
            let (own, later) = rest.split_at(rows * p);
            rest = later;
            let mut block = Mat {
                rows,
                cols: p,
                data: own.to_vec(),
            };
            let used = scores.len();
            for i in 0..rows {
                for (j, v) in block.row_mut(i).iter_mut().enumerate() {
                    let mut prior = 0.0;
                    for a in 0..used {
                        prior += scores[a][i] * view.prior_score_coefficients.data[a * p + j];
                    }
                    *v = *v - view.block_mean[j] - prior;
                }
            }
            let part = view.model.predict(&block)?;
            for i in 0..rows {
                contributions.data[i * count + k] = part[i];
            }
            let next = view.model.transform(&block)?;
            for a in 0..view.retained {
                scores.push(next.column(a));
            }
        }
        let values = (0..rows)
            .map(|i| self.y_mean + contributions.row(i).iter().sum::<f64>())
            .collect();
        Ok((values, contributions))
    }
}
