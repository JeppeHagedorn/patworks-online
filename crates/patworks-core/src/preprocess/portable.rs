//! The fitted parameters of a preprocessing step as one row-wise stage of an
//! exported model (PATworks `io.internal.exportPlan` and `exportWindow`).
//! [`crate::export_model`] turns the stages into Python source.
//!
//! A step without a stage is refused by name: nothing is skipped or
//! approximated. That the whole then computes what the engine computes is
//! tested on the calibration rows by [`crate::export_model::Program::check`].

use super::{pad_row, savgol_rows, scalers, zeros_of, Fitted, Padding, State, Step};
use crate::error::{Error, Result};
use crate::matrix::Mat;

/// One operation on one row.
#[derive(Clone, Debug, PartialEq)]
pub enum Stage {
    /// Standard normal variate (population standard deviation).
    Snv,
    /// Keep these columns (0-based), in order.
    Select(Vec<usize>),
    /// `(x - center) / scale` per variable.
    Scale { center: Vec<f64>, scale: Vec<f64> },
    /// NaN replaced by the variable's fitted value.
    Impute(Vec<f64>),
    /// A correlation with `kernel` over the padded row: `indices` holds the
    /// 1-based input column of every padded position, 0 for a zero. `edges`:
    /// empty, or the w weights of each of the h first and h last outputs on
    /// the first and last w inputs (Savitzky-Golay "interp").
    Window {
        indices: Vec<usize>,
        kernel: Vec<f64>,
        edges: Vec<f64>,
    },
    /// These columns (0-based) set to exactly 0: the ends of a derivative
    /// that the [`Stage::Window`] before it leaves at rounding.
    Zero(Vec<usize>),
    /// MSC and EMSC: the row's coefficients on the terms of the correction,
    /// from the row times `weights`; then the row minus every term but the
    /// `reference`, divided by the coefficient of that one. `basis`: the
    /// fitted least-squares operator, p numbers for each term, then the terms
    /// themselves in the same order, zeros for the reference.
    Scatter {
        weights: Vec<f64>,
        reference: usize,
        basis: Vec<f64>,
    },
    /// One output for each value of `bias`: `(row . coef_k) * gain_k +
    /// bias_k`, the coefficients of one output after those of another.
    Linear {
        bias: Vec<f64>,
        gain: Vec<f64>,
        coef: Vec<f64>,
    },
}

pub(crate) fn unsupported(position: usize, name: &str, why: &str) -> Error {
    let gap = if why.is_empty() { "" } else { " " };
    Error::new(
        "patworks:io:UnsupportedExport",
        format!(
            "Step {position} ({name}) cannot be exported.{gap}{why} No steps have been skipped."
        ),
    )
}

pub(crate) fn invalid(message: &str) -> Error {
    Error::new("patworks:io:InvalidExportState", message)
}

impl Stage {
    /// PATworks `stage`: finite values and nonzero divisors only.
    pub fn checked(self) -> Result<Stage> {
        let finite = |v: &[f64]| v.iter().all(|x| x.is_finite());
        let ok = match &self {
            Stage::Snv => true,
            Stage::Zero(_) => true,
            Stage::Select(columns) => {
                if columns.is_empty() {
                    return Err(invalid("A selector keeps no variable."));
                }
                true
            }
            Stage::Scale { center, scale } => {
                finite(center) && finite(scale) && scale.iter().all(|s| *s != 0.0)
            }
            Stage::Impute(fill) => finite(fill),
            Stage::Window { kernel, edges, .. } => finite(kernel) && finite(edges),
            Stage::Scatter { weights, basis, .. } => finite(weights) && finite(basis),
            Stage::Linear { bias, gain, coef } => finite(bias) && finite(gain) && finite(coef),
        };
        if ok {
            Ok(self)
        } else {
            Err(invalid(
                "Fitted values must be finite and divisors nonzero.",
            ))
        }
    }

    /// Append `[kind, count, values, count, values, count, values]`: how a
    /// stage crosses from the object of the steps to that of the model.
    fn encode(&self, out: &mut Vec<f64>) {
        let whole = |v: &[usize]| v.iter().map(|&i| i as f64).collect::<Vec<f64>>();
        let (kind, parts): (f64, [Vec<f64>; 3]) = match self {
            Stage::Snv => (0.0, Default::default()),
            Stage::Select(c) => (1.0, [whole(c), vec![], vec![]]),
            Stage::Scale { center, scale } => (2.0, [center.clone(), scale.clone(), vec![]]),
            Stage::Impute(fill) => (3.0, [fill.clone(), vec![], vec![]]),
            Stage::Window {
                indices,
                kernel,
                edges,
            } => (4.0, [whole(indices), kernel.clone(), edges.clone()]),
            Stage::Scatter {
                weights,
                reference,
                basis,
            } => (
                5.0,
                [weights.clone(), basis.clone(), vec![*reference as f64]],
            ),
            Stage::Linear { bias, gain, coef } => {
                (6.0, [[&bias[..], gain].concat(), coef.clone(), vec![]])
            }
            Stage::Zero(columns) => (7.0, [whole(columns), vec![], vec![]]),
        };
        out.push(kind);
        for part in parts {
            out.push(part.len() as f64);
            out.extend(part);
        }
    }
}

/// The stages as one vector of numbers.
pub fn encode(stages: &[Stage]) -> Vec<f64> {
    let mut out = Vec::new();
    for stage in stages {
        stage.encode(&mut out);
    }
    out
}

/// The stages [`encode`] wrote.
pub fn decode(data: &[f64]) -> Result<Vec<Stage>> {
    let bad = || invalid("Not the stages of a fitted chain.");
    let mut stages = Vec::new();
    let mut at = 0;
    while at < data.len() {
        let kind = data[at];
        at += 1;
        let mut parts: [Vec<f64>; 3] = Default::default();
        for part in &mut parts {
            let count = *data.get(at).ok_or_else(bad)?;
            at += 1;
            if count < 0.0 || count.fract() != 0.0 || count > (data.len() - at) as f64 {
                return Err(bad());
            }
            *part = data[at..at + count as usize].to_vec();
            at += count as usize;
        }
        let [a, b, c] = parts;
        let whole = |v: Vec<f64>| v.into_iter().map(|x| x as usize).collect::<Vec<usize>>();
        stages.push(match kind as i64 {
            0 => Stage::Snv,
            1 => Stage::Select(whole(a)),
            2 => Stage::Scale {
                center: a,
                scale: b,
            },
            3 => Stage::Impute(a),
            4 => Stage::Window {
                indices: whole(a),
                kernel: b,
                edges: c,
            },
            5 if c.len() == 1 => Stage::Scatter {
                weights: a,
                reference: c[0] as usize,
                basis: b,
            },
            6 if a.len() >= 2 && a.len().is_multiple_of(2) => Stage::Linear {
                bias: a[..a.len() / 2].to_vec(),
                gain: a[a.len() / 2..].to_vec(),
                coef: b,
            },
            7 => Stage::Zero(whole(a)),
            _ => return Err(bad()),
        });
    }
    Ok(stages)
}

/// The padded row's input columns (1-based, 0 for a zero).
fn indices(p: usize, left: usize, right: usize, mode: Padding) -> Vec<usize> {
    let columns: Vec<f64> = (1..=p).map(|j| j as f64).collect();
    let mut padded = Vec::new();
    pad_row(&columns, left, right, mode, &mut padded);
    padded.into_iter().map(|v| v as usize).collect()
}

impl Fitted {
    /// This step as a stage, and a second one for the channels a derivative
    /// sets to exactly 0; `position` (1-based, in the whole pipeline) names
    /// it in a refusal (`patworks:io:UnsupportedExport`).
    pub fn portable_stages(&self, position: usize) -> Result<Vec<Stage>> {
        let p = self.columns;
        let mut zeros = Vec::new();
        let stage = match (&self.step, &self.state) {
            (Step::Snv, _) => Stage::Snv,
            (_, State::Select(columns)) => Stage::Select(columns.clone()),
            (
                Step::MeanCenter | Step::StandardScaler { .. } | Step::ParetoScaler { .. },
                State::Affine { center, scale },
            )
            | (Step::Scaler(_), State::Scaler(scalers::Fit::Columns { center, scale })) => {
                Stage::Scale {
                    center: center.clone(),
                    scale: scale.clone(),
                }
            }
            (Step::Msc { .. }, State::Msc { qr, weights, .. }) => {
                let mut basis = qr.min_norm_transposed(&[1.0, 0.0]);
                basis.extend(qr.min_norm_transposed(&[0.0, 1.0]));
                basis.extend(std::iter::repeat_n(0.0, p));
                basis.extend(std::iter::repeat_n(1.0, p));
                Stage::Scatter {
                    weights: weights.clone(),
                    reference: 0,
                    basis,
                }
            }
            (Step::Emsc { .. }, State::Emsc(model)) => {
                let mut basis = model.operator.data.clone();
                for term in 0..model.design.cols {
                    if term == model.reference_term {
                        basis.extend(std::iter::repeat_n(0.0, p));
                    } else {
                        basis.extend(model.design.column(term));
                    }
                }
                Stage::Scatter {
                    weights: model.weights.clone(),
                    reference: model.reference_term,
                    basis,
                }
            }
            (
                Step::SavGol {
                    window,
                    poly_order,
                    derivative,
                    padding,
                    across_samples,
                },
                State::SavGol(h),
            ) => {
                if *across_samples {
                    return Err(unsupported(
                        position,
                        self.step.name(),
                        "SavGol across samples needs neighbouring rows.",
                    ));
                }
                zeros = zeros_of(h, *padding, p).0;
                let w = *window;
                let left = (w - 1) / 2;
                let right = w - left - 1;
                let mut edges = Vec::new();
                let mode = if *padding == Padding::Interp {
                    // Rows shorter than the window: "nearest", as the step does.
                    if p >= w && derivative <= poly_order {
                        // The step's own operation on a basis of w points
                        // gives the end stencils; no data are involved.
                        let mut unit = Mat::zeros(w, w);
                        (0..w).for_each(|i| unit.data[i * w + i] = 1.0);
                        let ends = savgol_rows(&unit, h, w, *poly_order, *derivative, *padding);
                        let half = w / 2;
                        for t in (0..half).chain(w - half..w) {
                            edges.extend(ends.column(t));
                        }
                    }
                    Padding::Nearest
                } else {
                    *padding
                };
                Stage::Window {
                    indices: indices(p, left, right, mode),
                    kernel: h.clone(),
                    edges,
                }
            }
            (Step::NorrisWilliams { padding, .. }, State::Kernel(kernel)) => {
                zeros = zeros_of(kernel, *padding, p).0;
                let left = (kernel.len() - 1) / 2;
                Stage::Window {
                    indices: indices(p, left, kernel.len() - left - 1, *padding),
                    kernel: kernel.iter().rev().copied().collect(),
                    edges: vec![],
                }
            }
            (Step::MeanFilter { window, padding }, _) => {
                let left = window / 2;
                Stage::Window {
                    indices: indices(p, left, window - left - 1, *padding),
                    kernel: vec![1.0 / *window as f64; *window],
                    edges: vec![],
                }
            }
            _ => return Err(unsupported(position, self.step.name(), "")),
        };
        let mut stages = vec![stage.checked()?];
        if !zeros.is_empty() {
            stages.push(Stage::Zero(zeros));
        }
        Ok(stages)
    }
}
