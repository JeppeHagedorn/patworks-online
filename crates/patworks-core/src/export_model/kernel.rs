//! Kernel models in an exported program (PATworks' `exportSVM` and the
//! operation "kernel" of `rowRuntime`).
//!
//! With the linear kernel the weights of the variables say all there is to a
//! model, and no calibration row leaves. Any other kernel compares a new row
//! with stored calibration rows: the caller asks before it exports those
//! (`requireDisclosure`, in `web/model-export.js`).

use super::{total, Noise};
use crate::error::Result;
use crate::matrix::Mat;
use crate::preprocess::portable::Stage;
use crate::regressors::kernel::{KernelKind, KernelSpec};
use crate::regressors::linalg::at_v;

/// A fitted kernel model: `(K(z, centers) . coef_k + bias_k) * gain_k + mean_k`
/// for each output k, z the row minus `center` over `scale`.
pub struct Expansion<'a> {
    pub center: &'a [f64],
    pub scale: &'a [f64],
    pub spec: KernelSpec,
    /// Calibration rows, standardised.
    pub centers: &'a Mat,
    /// One number for each of `centers`, those of one output after those of
    /// another.
    pub coef: Vec<f64>,
    pub bias: Vec<f64>,
    pub gain: Vec<f64>,
    pub mean: Vec<f64>,
}

impl Expansion<'_> {
    /// The scaling of the model and its outputs.
    pub fn stages(self) -> Result<Vec<Stage>> {
        let scaling = Stage::Scale {
            center: self.center.to_vec(),
            scale: self.scale.to_vec(),
        };
        let (rows, outputs) = (self.centers.rows, self.bias.len());
        let model = if self.spec.kind == KernelKind::Linear {
            let weights = |k: usize| at_v(self.centers, &self.coef[k * rows..(k + 1) * rows]);
            let whole = self.mean.iter().zip(&self.gain).zip(&self.bias);
            Stage::Linear {
                bias: whole.map(|((m, g), b)| m + g * b).collect(),
                coef: (0..outputs).flat_map(weights).collect(),
                gain: self.gain,
            }
        } else {
            Stage::Kernel {
                spec: self.spec,
                centers: self.centers.data.clone(),
                coef: self.coef,
                bias: self.bias,
                gain: self.gain,
                mean: self.mean,
            }
        };
        Ok(vec![scaling.checked()?, model.checked()?])
    }
}

/// How alike `x` is to each of `centers`.
pub(super) fn alike(
    x: &[f64],
    spec: &KernelSpec,
    centers: &[f64],
    noise: &mut Option<Noise>,
) -> Vec<f64> {
    let p = x.len();
    centers
        .chunks(p)
        .map(|center| {
            let pairs = x.iter().zip(center);
            let value = if spec.kind == KernelKind::Rbf {
                // (every term is above 0: a running sum loses nothing that counts)
                let mut distance = 0.0;
                for (v, w) in pairs {
                    let d = (v - w) / spec.scale;
                    distance += d * d;
                }
                if let Some(noise) = noise {
                    distance += noise.one(distance * (1.0 + (p as f64).sqrt() / 8.0));
                }
                (-0.5 * distance).exp()
            } else {
                let inner = total(pairs.map(|(v, w)| v * w), noise);
                let inner = inner / (spec.scale * spec.scale) + spec.offset;
                match spec.kind {
                    KernelKind::Polynomial => inner.powi(spec.degree),
                    _ => inner.tanh(),
                }
            };
            value + noise.as_mut().map_or(0.0, |n| n.one(value))
        })
        .collect()
}

/// The sum of each output over `alike`.
pub(super) fn sums(
    alike: &[f64],
    coef: &[f64],
    outputs: usize,
    noise: &mut Option<Noise>,
) -> Vec<f64> {
    let m = alike.len();
    (0..outputs)
        .map(|k| {
            let own = &coef[k * m..(k + 1) * m];
            total(alike.iter().zip(own).map(|(a, c)| a * c), noise)
        })
        .collect()
}
