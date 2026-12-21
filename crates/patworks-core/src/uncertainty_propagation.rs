//! Monte Carlo propagation of instrument errors into predictions. Port of
//! `patworks.validation.propagateSpectralUncertainty`.
//!
//! Every spectrum gets random perturbations, as PATworks applies them in
//! this order: a horizontal shift `delta ~ N(0, ShiftSD^2)` by the
//! second-order Taylor expansion `x + delta dx/da + delta^2/2 d2x/da2`
//! (central differences along the axis, one-sided at the ends, only with
//! at least three channels), a gain `x (1 + MultiplicativeSD z)`, an offset
//! `x + BaselineOffsetSD z`, a tilt `x + BaselineSlopeSD z g` (g from -1 to
//! +1 over the channels) and detector noise of `NoiseSD` per channel. The
//! caller predicts every perturbed copy with the fixed model; [`summarize`]
//! gives PATworks' mean, SD (N - 1), bias, percentile interval
//! (`1 + (B - 1) p` on the sorted draws), the SD of each perturbation alone
//! (up to 250 copies each) and the summary table.
//!
//! Random draws. PATworks draws each chunk of copies from its own local
//! `mrg32k3a` substream with MATLAB's `randn`, so its draws depend on
//! `MaxBatchRows`. This port uses one `mt19937ar` stream
//! (`RandStream('mt19937ar', Seed=seed)`) for the whole study, each standard
//! normal the inverse normal CDF of one `rand`, in this order: the B copies
//! of the total study, then each decomposition study (noise, shift,
//! baseline, multiplicative, those with a nonzero SD); per copy, for its N
//! rows, the shifts, gains, offsets and slopes (each N draws, those with a
//! nonzero SD) and then the N-by-p noise (column-major, as MATLAB fills a
//! matrix). The draws therefore do not depend on the batch size, and the
//! numbers are not PATworks'.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::sort::sort_f64;
use crate::specfun::norm_ppf;

fn err(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

#[derive(Clone, Debug)]
pub struct PropagationOptions {
    /// One value, or one per channel.
    pub noise_sd: Vec<f64>,
    pub shift_sd: f64,
    pub offset_sd: f64,
    pub slope_sd: f64,
    pub mult_sd: f64,
    /// One value per channel.
    pub axis: Vec<f64>,
    pub num_simulations: usize,
    pub confidence: f64,
    pub decompose: bool,
    pub seed: u32,
    pub max_batch_rows: usize,
}

/// The studies, in the order their draws are made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    Total,
    Noise,
    Shift,
    Baseline,
    Multiplicative,
}

impl Stage {
    pub fn name(self) -> &'static str {
        match self {
            Stage::Total => "total",
            Stage::Noise => "noiseSD",
            Stage::Shift => "shiftSD",
            Stage::Baseline => "baselineSD",
            Stage::Multiplicative => "multiplicativeSD",
        }
    }
}

#[derive(Clone, Debug)]
struct Spec {
    noise: Vec<f64>,
    shift: f64,
    offset: f64,
    slope: f64,
    mult: f64,
}

pub struct Propagation {
    x: Mat,
    dx: Mat,
    d2x: Mat,
    grid: Vec<f64>,
    options: PropagationOptions,
    stream: Mt19937,
    stages: Vec<(Stage, Spec, usize)>,
    /// Next copy to draw: (stage index, copy).
    cursor: (usize, usize),
}

/// `gradientAlongAxis`: central differences inside, one-sided at the ends.
fn gradient(y: &Mat, axis: &[f64]) -> Mat {
    let (n, p) = (y.rows, y.cols);
    let mut g = Mat::zeros(n, p);
    for i in 0..n {
        let r = y.row(i);
        let out = &mut g.data[i * p..(i + 1) * p];
        for j in 1..p - 1 {
            out[j] = (r[j + 1] - r[j - 1]) / (axis[j + 1] - axis[j - 1]);
        }
        out[0] = (r[1] - r[0]) / (axis[1] - axis[0]);
        out[p - 1] = (r[p - 1] - r[p - 2]) / (axis[p - 1] - axis[p - 2]);
    }
    g
}

fn normal(stream: &mut Mt19937) -> f64 {
    let u = stream.rand();
    norm_ppf(if u == 0.0 { 2f64.powi(-54) } else { u })
}

impl Propagation {
    pub fn new(x: &Mat, options: PropagationOptions) -> Result<Propagation> {
        let (n, p) = (x.rows, x.cols);
        if n == 0 || p == 0 || !x.is_finite() {
            return Err(err(
                "MATLAB:validators:mustBeFinite",
                "X must be a nonempty matrix of finite numbers.",
            ));
        }
        if options.axis.len() != p {
            return Err(err(
                "patworks:validation:AxisMismatch",
                format!(
                    "Axis length ({}) must match spectral width ({p}).",
                    options.axis.len()
                ),
            ));
        }
        if options.noise_sd.len() != 1 && options.noise_sd.len() != p {
            return Err(err(
                "patworks:validation:NoiseDimension",
                format!("NoiseSD must be scalar or match spectral width ({p})."),
            ));
        }
        let sds = [
            options.shift_sd,
            options.offset_sd,
            options.slope_sd,
            options.mult_sd,
        ];
        if options
            .noise_sd
            .iter()
            .chain(&sds)
            .any(|v| !(v.is_finite() && *v >= 0.0))
            || !options.axis.iter().all(|v| v.is_finite())
        {
            return Err(err(
                "MATLAB:validators:mustBeNonnegative",
                "The perturbation SDs must be finite and nonnegative, the axis finite.",
            ));
        }
        if options.num_simulations < 20 {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "NumSimulations must be at least 20.",
            ));
        }
        if !(options.confidence > 0.0 && options.confidence < 1.0) {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThan",
                "Confidence must be between 0 and 1.",
            ));
        }
        if options.max_batch_rows < 32 {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "MaxBatchRows must be at least 32.",
            ));
        }
        let (dx, d2x) = if options.shift_sd > 0.0 && p >= 3 {
            let d = gradient(x, &options.axis);
            let d2 = gradient(&d, &options.axis);
            (d, d2)
        } else {
            (Mat::zeros(n, p), Mat::zeros(n, p))
        };
        // MATLAB's linspace(-1, 1, 1) is 1.
        let grid: Vec<f64> = if p == 1 {
            vec![1.0]
        } else {
            (0..p)
                .map(|j| -1.0 + 2.0 * j as f64 / (p - 1) as f64)
                .collect()
        };
        let all = Spec {
            noise: options.noise_sd.clone(),
            shift: options.shift_sd,
            offset: options.offset_sd,
            slope: options.slope_sd,
            mult: options.mult_sd,
        };
        let zero = Spec {
            noise: vec![0.0],
            shift: 0.0,
            offset: 0.0,
            slope: 0.0,
            mult: 0.0,
        };
        let b = options.num_simulations;
        let sub = b.min(250);
        let mut stages = vec![(Stage::Total, all, b)];
        if options.decompose {
            if options.noise_sd.iter().any(|v| *v > 0.0) {
                stages.push((
                    Stage::Noise,
                    Spec {
                        noise: options.noise_sd.clone(),
                        ..zero.clone()
                    },
                    sub,
                ));
            }
            if options.shift_sd > 0.0 {
                stages.push((
                    Stage::Shift,
                    Spec {
                        shift: options.shift_sd,
                        ..zero.clone()
                    },
                    sub,
                ));
            }
            if options.offset_sd > 0.0 || options.slope_sd > 0.0 {
                stages.push((
                    Stage::Baseline,
                    Spec {
                        offset: options.offset_sd,
                        slope: options.slope_sd,
                        ..zero.clone()
                    },
                    sub,
                ));
            }
            if options.mult_sd > 0.0 {
                stages.push((
                    Stage::Multiplicative,
                    Spec {
                        mult: options.mult_sd,
                        ..zero.clone()
                    },
                    sub,
                ));
            }
        }
        Ok(Propagation {
            x: x.clone(),
            dx,
            d2x,
            grid,
            stream: Mt19937::matlab(options.seed),
            options,
            stages,
            cursor: (0, 0),
        })
    }

    /// The studies and their numbers of copies, in draw order.
    pub fn stages(&self) -> Vec<(Stage, usize)> {
        self.stages.iter().map(|(s, _, b)| (*s, *b)).collect()
    }

    /// Copies per predict call: `max(1, floor(MaxBatchRows / N))`.
    pub fn copies_per_batch(&self) -> usize {
        (self.options.max_batch_rows / self.x.rows).max(1)
    }

    /// The next `count` perturbed copies of study `stage` (an index into
    /// [`stages`](Self::stages)), stacked: copy 1's N rows, copy 2's, ...
    /// Copies are drawn in order; asking out of order is an error.
    pub fn perturbed(&mut self, stage: usize, count: usize) -> Result<Mat> {
        if stage != self.cursor.0
            || stage >= self.stages.len()
            || self.cursor.1 + count > self.stages[stage].2
        {
            return Err(err(
                "patworks:validation:DrawOrder",
                "Perturbed copies must be drawn in order, study by study.",
            ));
        }
        let (n, p) = (self.x.rows, self.x.cols);
        let spec = self.stages[stage].1.clone();
        let mut out = Mat::zeros(n * count, p);
        let draw = |stream: &mut Mt19937, sd: f64| -> Vec<f64> {
            if sd > 0.0 {
                (0..n).map(|_| sd * normal(stream)).collect()
            } else {
                Vec::new()
            }
        };
        for c in 0..count {
            let delta = draw(&mut self.stream, spec.shift);
            let gain = draw(&mut self.stream, spec.mult);
            let offset = draw(&mut self.stream, spec.offset);
            let slope = draw(&mut self.stream, spec.slope);
            let noisy = spec.noise.iter().any(|v| *v > 0.0);
            let noise: Vec<f64> = if noisy {
                (0..n * p).map(|_| normal(&mut self.stream)).collect()
            } else {
                Vec::new()
            };
            for i in 0..n {
                let row = &mut out.data[(c * n + i) * p..(c * n + i + 1) * p];
                row.copy_from_slice(self.x.row(i));
                if spec.shift > 0.0 {
                    let d = delta[i];
                    let (g1, g2) = (self.dx.row(i), self.d2x.row(i));
                    for j in 0..p {
                        row[j] = row[j] + d * g1[j] + (0.5 * d * d) * g2[j];
                    }
                }
                if spec.mult > 0.0 {
                    let g = 1.0 + gain[i];
                    row.iter_mut().for_each(|v| *v *= g);
                }
                if spec.offset > 0.0 {
                    row.iter_mut().for_each(|v| *v += offset[i]);
                }
                if spec.slope > 0.0 {
                    for j in 0..p {
                        row[j] += slope[i] * self.grid[j];
                    }
                }
                if noisy {
                    for j in 0..p {
                        let sd = if spec.noise.len() == 1 {
                            spec.noise[0]
                        } else {
                            spec.noise[j]
                        };
                        // Column-major n-by-p block: entry (i, j) is draw j*n + i.
                        row[j] += noise[j * n + i] * sd;
                    }
                }
            }
        }
        self.cursor.1 += count;
        if self.cursor.1 == self.stages[stage].2 {
            self.cursor = (stage + 1, 0);
        }
        Ok(out)
    }
}

/// The result of one response column over all studies.
#[derive(Clone, Debug)]
pub struct Summary {
    /// N x Q each (row-major).
    pub mean: Vec<f64>,
    pub sd: Vec<f64>,
    pub bias: Vec<f64>,
    pub lower: Vec<f64>,
    pub upper: Vec<f64>,
    /// SD of each perturbation alone: noise, shift, baseline, multiplicative (N x Q, 0 when not simulated).
    pub components: [Vec<f64>; 4],
    /// Per response: total, noise, shift, baseline, multiplicative RMSD over samples, mean |bias|.
    pub table: Vec<[f64; 6]>,
}

fn sample_sd(values: &[f64]) -> f64 {
    let b = values.len() as f64;
    let m = values.iter().sum::<f64>() / b;
    (values.iter().map(|v| (v - m) * (v - m)).sum::<f64>() / (b - 1.0)).sqrt()
}

/// Summarize the predictions. `nominal`: N x Q; `draws[s]`: the predictions
/// of study s (as [`Propagation::stages`]), copy-major: copy c's N x Q block
/// at `c * N * Q`.
pub fn summarize(
    n: usize,
    q: usize,
    nominal: &[f64],
    stages: &[(Stage, usize)],
    draws: &[Vec<f64>],
    confidence: f64,
) -> Summary {
    let cells = n * q;
    let collect = |s: usize, cell: usize| -> Vec<f64> {
        (0..stages[s].1)
            .map(|c| draws[s][c * cells + cell])
            .collect()
    };
    let b = stages[0].1;
    let lo_p = (1.0 - confidence) / 2.0;
    let hi_p = 1.0 - lo_p;
    let lo_h = (1.0 + (b as f64 - 1.0) * lo_p).clamp(1.0, b as f64);
    let hi_h = (1.0 + (b as f64 - 1.0) * hi_p).clamp(1.0, b as f64);
    let slice = |sorted: &[f64], h: f64| -> f64 {
        let lo = h.floor();
        let frac = h - lo;
        let (l, u) = (lo as usize - 1, h.ceil() as usize - 1);
        sorted[l] + frac * (sorted[u] - sorted[l])
    };
    let (mut mean, mut sd, mut bias, mut lower, mut upper) = (
        vec![0.0; cells],
        vec![0.0; cells],
        vec![0.0; cells],
        vec![0.0; cells],
        vec![0.0; cells],
    );
    let mut components = [
        vec![0.0; cells],
        vec![0.0; cells],
        vec![0.0; cells],
        vec![0.0; cells],
    ];
    for cell in 0..cells {
        let mut values = collect(0, cell);
        mean[cell] = values.iter().sum::<f64>() / b as f64;
        sd[cell] = sample_sd(&values);
        bias[cell] = mean[cell] - nominal[cell];
        sort_f64(&mut values);
        lower[cell] = slice(&values, lo_h);
        upper[cell] = slice(&values, hi_h);
        for (s, (stage, _)) in stages.iter().enumerate().skip(1) {
            let k = match stage {
                Stage::Noise => 0,
                Stage::Shift => 1,
                Stage::Baseline => 2,
                Stage::Multiplicative => 3,
                Stage::Total => continue,
            };
            components[k][cell] = sample_sd(&collect(s, cell));
        }
    }
    let rms = |m: &[f64], r: usize| -> f64 {
        ((0..n).map(|i| m[i * q + r] * m[i * q + r]).sum::<f64>() / n as f64).sqrt()
    };
    let table = (0..q)
        .map(|r| {
            [
                rms(&sd, r),
                rms(&components[0], r),
                rms(&components[1], r),
                rms(&components[2], r),
                rms(&components[3], r),
                (0..n).map(|i| bias[i * q + r].abs()).sum::<f64>() / n as f64,
            ]
        })
        .collect();
    Summary {
        mean,
        sd,
        bias,
        lower,
        upper,
        components,
        table,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(p: usize) -> PropagationOptions {
        PropagationOptions {
            noise_sd: vec![0.01],
            shift_sd: 0.5,
            offset_sd: 0.02,
            slope_sd: 0.01,
            mult_sd: 0.03,
            axis: (0..p).map(|j| 1000.0 + 2.0 * j as f64).collect(),
            num_simulations: 40,
            confidence: 0.95,
            decompose: true,
            seed: 2300,
            max_batch_rows: 4096,
        }
    }

    #[test]
    fn draws_do_not_depend_on_the_batches() {
        let x = Mat::new(
            3,
            5,
            (0..15).map(|v| (v as f64 * 0.37).sin() + 2.0).collect(),
        )
        .unwrap();
        let mut a = Propagation::new(&x, options(5)).unwrap();
        let mut b = Propagation::new(&x, options(5)).unwrap();
        let whole = a.perturbed(0, 40).unwrap();
        let mut parts = Vec::new();
        for _ in 0..8 {
            parts.extend(b.perturbed(0, 5).unwrap().data);
        }
        assert_eq!(whole.data, parts);
        assert!(b.perturbed(2, 1).is_err());
        assert_eq!(a.stages().len(), 5);
    }

    #[test]
    fn interval_uses_the_linear_rule() {
        let stages = [(Stage::Total, 21)];
        let draws = vec![(0..21).map(|v| v as f64).collect::<Vec<_>>()];
        let s = summarize(1, 1, &[10.0], &stages, &draws, 0.9);
        assert!((s.lower[0] - 1.0).abs() < 1e-12 && (s.upper[0] - 19.0).abs() < 1e-12);
        assert_eq!(s.mean[0], 10.0);
        assert_eq!(s.bias[0], 0.0);
    }
}
