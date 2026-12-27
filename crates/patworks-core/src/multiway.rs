//! `patworks.multiway.MultiwayPCA`: PCA of an array after unfolding each
//! sample (a batch, a landscape) into one row (Wold, Geladi, Esbensen and
//! Ohman 1987; Nomikos and MacGregor 1994, whose unit-variance scaling of
//! the unfolded columns PATworks leaves out: columns are only centred).
//!
//! Arrays cross in C order (row-major: the last index varies fastest) with
//! their shape. The unfolding is PATworks'
//! `reshape(permute(X, [SampleMode, others]), n, [])`: MATLAB is column-major,
//! so in a row of the unfolded matrix the first non-sample mode varies
//! fastest. Loadings rows follow that order. The PCA is `Solver="full"`, as
//! PATworks' `patworks.decomposition.PCA` default.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::pca::{Pca, Solver};

/// A fitted MultiwayPCA.
#[derive(Clone, Debug)]
pub struct MultiwayPca {
    /// 1-based, as PATworks.
    pub sample_mode: usize,
    pub num_modes: usize,
    /// Size of one sample: the non-sample modes in order.
    pub feature_shape: Vec<usize>,
    /// 1-based `[SampleMode, the other modes in order]`.
    pub mode_order: Vec<usize>,
    pub num_samples: usize,
    pub pca: Pca,
}

/// Scores, residuals and reconstruction of `diagnostics`.
#[derive(Clone, Debug)]
pub struct MultiwayDiagnostics {
    pub scores: Mat,
    pub q_residuals: Vec<f64>,
    pub hotelling_t2: Vec<f64>,
    /// Reconstruction in C order, with `reconstruction_shape`.
    pub reconstruction: Vec<f64>,
    pub reconstruction_shape: Vec<usize>,
}

fn invalid_tensor() -> Error {
    Error::new(
        "patworks:multiway:InvalidTensor",
        "Supply a finite dense real numeric array.",
    )
}

/// MATLAB's size vector: trailing singleton modes beyond the second dropped
/// (ndims), then padded with ones up to `modes`.
pub(crate) fn matlab_shape(shape: &[usize], modes: usize) -> Vec<usize> {
    let mut s = shape.to_vec();
    while s.len() > 2 && s[s.len() - 1] == 1 {
        s.pop();
    }
    while s.len() < 2 {
        s.push(1);
    }
    while s.len() < modes {
        s.push(1);
    }
    s
}

fn check_tensor(data: &[f64], shape: &[usize]) -> Result<()> {
    let count = shape.iter().try_fold(1usize, |acc, &d| acc.checked_mul(d));
    if shape.is_empty() || count != Some(data.len()) {
        return Err(Error::new(
            "patworks:arguments:Size",
            format!(
                "An array of shape {shape:?} needs {} values; received {}.",
                count.map_or("too many".to_string(), |c| c.to_string()),
                data.len()
            ),
        ));
    }
    if data.is_empty() || data.iter().any(|v| !v.is_finite()) {
        return Err(invalid_tensor());
    }
    Ok(())
}

/// C-order strides of `shape`.
fn strides(shape: &[usize]) -> Vec<usize> {
    let mut s = vec![1; shape.len()];
    for k in (0..shape.len().saturating_sub(1)).rev() {
        s[k] = s[k + 1] * shape[k + 1];
    }
    s
}

/// `reshape(permute(X, order), size(X, order(1)), [])` for C-order data.
pub(crate) fn unfold(data: &[f64], shape: &[usize], order: &[usize]) -> Mat {
    let st = strides(shape);
    let n = shape[order[0]];
    let others: Vec<usize> = order[1..].to_vec();
    let width: usize = others.iter().map(|&m| shape[m]).product();
    let mut out = Mat::zeros(n, width);
    let mut index = vec![0usize; others.len()];
    for c in 0..width {
        // Column c: first non-sample mode fastest.
        let base: usize = others.iter().zip(&index).map(|(&m, &i)| i * st[m]).sum();
        for s in 0..n {
            out.data[s * width + c] = data[base + s * st[order[0]]];
        }
        for (k, &m) in others.iter().enumerate() {
            index[k] += 1;
            if index[k] < shape[m] {
                break;
            }
            index[k] = 0;
        }
    }
    out
}

/// The inverse of [`unfold`]: C-order data of `shape`.
pub(crate) fn fold(matrix: &Mat, shape: &[usize], order: &[usize]) -> Vec<f64> {
    let st = strides(shape);
    let others: Vec<usize> = order[1..].to_vec();
    let width = matrix.cols;
    let mut out = vec![0.0; shape.iter().product()];
    let mut index = vec![0usize; others.len()];
    for c in 0..width {
        let base: usize = others.iter().zip(&index).map(|(&m, &i)| i * st[m]).sum();
        for s in 0..matrix.rows {
            out[base + s * st[order[0]]] = matrix.data[s * width + c];
        }
        for (k, &m) in others.iter().enumerate() {
            index[k] += 1;
            if index[k] < shape[m] {
                break;
            }
            index[k] = 0;
        }
    }
    out
}

impl MultiwayPca {
    /// `fit(MultiwayPCA(NumComponents, SampleMode), X)`.
    pub fn fit(
        data: &[f64],
        shape: &[usize],
        num_components: usize,
        sample_mode: usize,
    ) -> Result<Self> {
        if num_components < 1 || sample_mode < 1 {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumComponents and SampleMode must be positive integers.",
            ));
        }
        check_tensor(data, shape)?;
        let shape_m = matlab_shape(shape, sample_mode);
        let num_modes = shape_m.len().max(sample_mode);
        let mut mode_order = vec![sample_mode];
        mode_order.extend((1..=num_modes).filter(|&m| m != sample_mode));
        let zero: Vec<usize> = mode_order.iter().map(|m| m - 1).collect();
        let feature_shape: Vec<usize> = zero[1..].iter().map(|&m| shape_m[m]).collect();
        let num_samples = shape_m[sample_mode - 1];
        if num_samples < 2 {
            return Err(Error::new(
                "patworks:multiway:TooFewSamples",
                "At least two tensor samples are needed.",
            ));
        }
        let matrix = unfold(data, &shape_m, &zero);
        if num_components > (matrix.rows - 1).min(matrix.cols) {
            return Err(Error::new(
                "patworks:multiway:TooManyComponents",
                "Requested components exceed centered tensor sample/feature dimensions.",
            ));
        }
        let pca = Pca::fit_with(&matrix, Some(num_components), Solver::Full)?;
        Ok(Self {
            sample_mode,
            num_modes,
            feature_shape,
            mode_order,
            num_samples,
            pca,
        })
    }

    /// The unfolded matrix of new samples (shape checked against the fit).
    pub fn unfold(&self, data: &[f64], shape: &[usize]) -> Result<Mat> {
        check_tensor(data, shape)?;
        let trimmed = matlab_shape(shape, 0);
        let shape_m = matlab_shape(shape, self.num_modes);
        let zero: Vec<usize> = self.mode_order.iter().map(|m| m - 1).collect();
        let features: Vec<usize> = zero[1..].iter().map(|&m| shape_m[m]).collect();
        if features != self.feature_shape || trimmed.len() > self.num_modes {
            return Err(Error::new(
                "patworks:multiway:TensorShapeMismatch",
                "Every non-sample tensor dimension must match calibration.",
            ));
        }
        Ok(unfold(data, &shape_m, &zero))
    }

    /// Scores of new samples.
    pub fn transform(&self, data: &[f64], shape: &[usize]) -> Result<Mat> {
        self.pca.transform(&self.unfold(data, shape)?)
    }

    /// The array rebuilt from scores (C order) and its shape (the sample
    /// mode holds one entry per row of `scores`).
    pub fn inverse_transform(&self, scores: &Mat) -> Result<(Vec<f64>, Vec<usize>)> {
        let matrix = self.pca.inverse_transform(scores)?;
        Ok(self.fold(&matrix))
    }

    fn fold(&self, matrix: &Mat) -> (Vec<f64>, Vec<usize>) {
        let mut shape = vec![0usize; self.num_modes];
        shape[self.sample_mode - 1] = matrix.rows;
        for (k, &m) in self.mode_order[1..].iter().enumerate() {
            shape[m - 1] = self.feature_shape[k];
        }
        let zero: Vec<usize> = self.mode_order.iter().map(|m| m - 1).collect();
        (fold(matrix, &shape, &zero), shape)
    }

    /// `diagnostics(X)`: scores, Q residuals (unfolded), Hotelling T2
    /// (`sum(scores.^2 ./ ExplainedVariance)`) and the reconstruction.
    pub fn diagnostics(&self, data: &[f64], shape: &[usize]) -> Result<MultiwayDiagnostics> {
        let matrix = self.unfold(data, shape)?;
        let scores = self.pca.transform(&matrix)?;
        let rebuilt = self.pca.inverse_transform(&scores)?;
        let q_residuals = (0..matrix.rows)
            .map(|i| {
                matrix
                    .row(i)
                    .iter()
                    .zip(rebuilt.row(i))
                    .map(|(a, b)| (a - b) * (a - b))
                    .sum()
            })
            .collect();
        let a = scores.cols;
        let hotelling_t2 = (0..scores.rows)
            .map(|i| {
                (0..a)
                    .map(|k| scores.data[i * a + k].powi(2) / self.pca.explained_variance[k])
                    .sum()
            })
            .collect();
        let (reconstruction, reconstruction_shape) = self.fold(&rebuilt);
        Ok(MultiwayDiagnostics {
            scores,
            q_residuals,
            hotelling_t2,
            reconstruction,
            reconstruction_shape,
        })
    }
}
