//! The steps of this module as stages of an exported program
//! ([`crate::preprocess::portable`]; PATworks `io.internal.exportRowStage`).

use super::{linspace, pad_row, spline_eval, FittedSmoother, PSplineSolver, SincPadding};
use super::{Smoother, State};
use crate::background_fit::Baseline;
use crate::error::Result;
use crate::preprocess::portable::{unsupported, BandPoint, Divisor, Stage};

/// The rows of a smoothing matrix as [`Stage::Local`]: `rows` has the first
/// column and the weights of each output. Zeros at the ends of a row are left
/// out, and rows with the same weights kept once.
fn local(rows: impl Iterator<Item = (usize, Vec<f64>)>) -> Stage {
    let (mut starts, mut which, mut weights) = (vec![], vec![], Vec::<Vec<f64>>::new());
    for (start, row) in rows {
        let used = |v: &f64| *v != 0.0;
        let first = row.iter().position(used).unwrap_or(0);
        let last = row.iter().rposition(used).unwrap_or(0);
        let row = &row[first..=last];
        starts.push(start + first);
        // (equal rows follow each other but for those of the two ends)
        let known = weights.iter().rposition(|w| w == row);
        which.push(known.unwrap_or_else(|| {
            weights.push(row.to_vec());
            weights.len() - 1
        }));
    }
    Stage::Local {
        starts,
        which,
        weights,
    }
}

/// The weights of the output `j` of a `kernel` over a row of `p` values that
/// goes on in a straight line beyond both ends.
fn extended(kernel: &[f64], p: usize, j: usize) -> Vec<f64> {
    let half = (kernel.len() - 1) / 2;
    let mut row = vec![0.0; p];
    for (k, w) in kernel.iter().enumerate() {
        let (at, last) = (j + k, half + p - 1);
        let (end, next, steps) = if at < half {
            (0, 1, half - at)
        } else if at > last {
            (p - 1, p.wrapping_sub(2), at - last)
        } else {
            row[at - half] += w;
            continue;
        };
        if p == 1 {
            row[0] += w;
            continue;
        }
        row[end] += w * (1 + steps) as f64;
        row[next] -= w * steps as f64;
    }
    row
}

impl FittedSmoother {
    /// This step as stages; `position` (1-based, in the whole pipeline) names
    /// it in a refusal.
    pub(crate) fn portable_stages(&self, position: usize) -> Result<Vec<Stage>> {
        let p = self.columns_in;
        let refuse = |why: &str| Err(unsupported(position, self.step.name(), why));
        let mut zeros = Vec::new();
        let stage = match (&self.state, &self.step) {
            (State::Spline { indices }, _) => {
                // The spline is linear in its anchors: one curve for each of them.
                let places: Vec<f64> = indices.iter().map(|&i| i as f64).collect();
                let all: Vec<f64> = (0..p).map(|j| j as f64).collect();
                let mut weights = vec![0.0; indices.len() * p];
                let mut loadings = vec![0.0; indices.len() * p];
                for (k, curve) in loadings.chunks_mut(p).enumerate() {
                    weights[k * p + indices[k]] = 1.0;
                    let unit: Vec<f64> =
                        (0..indices.len()).map(|i| f64::from(i == k)).collect();
                    spline_eval(&places, &unit, &all, curve);
                }
                zeros = indices.clone();
                Stage::Project { weights, loadings }
            }
            (State::Gaussian { rows, .. }, _) => local(rows.iter().cloned()),
            (
                State::Lowess {
                    q,
                    starts,
                    smoother,
                    ..
                },
                Smoother::LowessSmoother {
                    robust_iterations, ..
                },
            ) => {
                if *robust_iterations > 0 {
                    return refuse("Its robust rounds give each spectrum weights of its own; robustIterations: 0, the default, can be exported.");
                }
                let rows = starts.iter().zip(smoother.chunks(*q));
                local(rows.map(|(start, row)| (*start, row.to_vec())))
            }
            (State::PSpline { basis, solver, .. }, _) => match solver {
                PSplineSolver::PerSpectrum => {
                    return refuse("It chooses a lambda for each spectrum; lambdaScope: \"calibration\" chooses one for all, which can be exported.")
                }
                PSplineSolver::Lu(_) => {
                    return refuse("Its curve is not determined where no channel lies under a part of it; use fewer knots or a lambda above 0.")
                }
                PSplineSolver::Cholesky(factor) => Stage::Spline {
                    first: basis.first.clone(),
                    values: basis.values.concat(),
                    factor: factor.a.concat(),
                },
            },
            (
                State::Sinc { kernel },
                Smoother::ModifiedSincFilter {
                    padding,
                    across_samples,
                    ..
                },
            ) => {
                if *across_samples {
                    return refuse("ModifiedSincFilter across samples needs neighbouring rows.");
                }
                let half = (kernel.len() - 1) / 2;
                let columns = linspace(1.0, p as f64, p);
                let padded = |mode| -> Vec<usize> {
                    let out = pad_row(&columns, half, mode);
                    out.into_iter().map(|v| v as usize).collect()
                };
                let extends = *padding == SincPadding::Interp;
                if extends && p < kernel.len() {
                    local((0..p).map(|j| (0, extended(kernel, p, j))))
                } else {
                    let w = kernel.len();
                    let mut edges = Vec::new();
                    if extends {
                        (0..half).for_each(|j| edges.extend(&extended(kernel, p, j)[..w]));
                        (p - half..p).for_each(|j| edges.extend(&extended(kernel, p, j)[p - w..]));
                    }
                    Stage::Window {
                        indices: padded(if extends { SincPadding::Nearest } else { *padding }),
                        kernel: kernel.clone(),
                        edges,
                    }
                }
            }
            (State::Simca { coefficients, .. }, Smoother::SimcaDerivative { crop, .. }) => {
                if !crop {
                    return refuse("It leaves both ends without a number; paddingMode: \"crop\", the default, can be exported.");
                }
                Stage::Window {
                    indices: (1..=p).collect(),
                    kernel: coefficients.clone(),
                    edges: vec![],
                }
            }
            (State::TopHat { half_width }, Smoother::TopHatBaseline { smooth, .. }) => {
                // (no window is wider than the row)
                Stage::TopHat {
                    half: (*half_width).min(p),
                    smooth: *smooth,
                }
            }
            (
                State::Snip { half_width },
                Smoother::SnipBaseline {
                    decreasing, lls, ..
                },
            ) => Stage::Snip {
                half: *half_width,
                decreasing: *decreasing,
                log: *lls,
            },
            (State::Oplec { direction, .. }, _) => Stage::Divide(Divisor::Path(direction.clone())),
            (State::Vsn(f), Smoother::Vsn(options)) => {
                let (operator, terms) = f.map();
                Stage::Sorted {
                    weights: f.weights.clone(),
                    operator: operator.concat(),
                    terms: terms.concat(),
                    zero: options.zero,
                }
            }
            (
                State::Eisc {
                    reference,
                    fixed,
                    pinv,
                    orth,
                    ..
                },
                Smoother::Eisc { order, .. },
            ) => {
                let mut unique = reference.clone();
                for q in orth {
                    let c = crate::matrix::dot(q, reference);
                    unique.iter_mut().zip(q).for_each(|(v, w)| *v -= c * w);
                }
                Stage::Inverse {
                    reference: reference.clone(),
                    unique,
                    basis: orth.concat(),
                    operator: pinv[..=*order].concat(),
                    terms: fixed[..=*order].concat(),
                }
            }
            (
                State::Bands { axis, supports },
                Smoother::SpectralBandFeatures {
                    measures,
                    baseline_correction,
                    ..
                },
            ) => {
                let points = |support: &super::BandSupport| -> Vec<BandPoint> {
                    let channels = &support.channels;
                    let place = |&t: &f64| {
                        // (the channels go up the axis and span the band)
                        let after = channels.iter().position(|&c| axis[c] >= t);
                        let after = after.unwrap_or(channels.len() - 1);
                        let high = channels[after];
                        let low = channels[after - usize::from(axis[high] > t && after > 0)];
                        let part = match low == high {
                            true => 0.0,
                            false => (t - axis[low]) / (axis[high] - axis[low]),
                        };
                        BandPoint {
                            at: t,
                            low,
                            high,
                            part,
                        }
                    };
                    support.axis.iter().map(place).collect()
                };
                Stage::Bands {
                    bands: supports.iter().map(points).collect(),
                    measures: measures.clone(),
                    correct: *baseline_correction,
                }
            }
            (
                State::IModPoly { design },
                Smoother::IModPolyBaseline {
                    tolerance,
                    max_iterations,
                    ..
                },
            ) => Stage::Clipped {
                terms: design.len(),
                rounds: *max_iterations,
                tolerance: *tolerance,
            },
            (State::Background(f), Smoother::BackgroundFit(o)) => {
                if o.asymmetry <= 0.0 || o.asymmetry >= 1.0 {
                    return refuse("BackgroundFit needs an asymmetry above 0 and below 1, so that every channel keeps a weight.");
                }
                if o.background.len() != 1 || o.baseline == Baseline::Whittaker {
                    return refuse("BackgroundFit can be exported with one background and baseline: \"polynomial\" or \"none\".");
                }
                Stage::Background {
                    terms: match o.baseline {
                        Baseline::None => 0,
                        _ => o.order + 1,
                    },
                    rounds: o.max_iterations,
                    high: o.asymmetry,
                    positive: o.non_negative,
                    keep: !o.remove_baseline,
                    // (one that the baseline holds whole has no amount)
                    spectrum: match f.uses_background() {
                        true => o.background[0].clone(),
                        false => vec![],
                    },
                }
            }
            (
                State::Wavelet { level, filter },
                Smoother::WaveletDenoiser {
                    visu,
                    hard,
                    periodic,
                    level_noise,
                    ..
                },
            ) => Stage::Wavelet {
                levels: *level,
                low: filter.clone(),
                mirror: !periodic,
                each: *level_noise,
                soft: !hard,
                fixed: *visu,
            },
            (State::Beads(_), _) => {
                return refuse("BEADS solves a system over the whole spectrum in every round, too long a program for this export, whatever its solver. Subtract the baseline with another step, such as asls() or arpls(), which can be exported.")
            }
            _ => return refuse(""), // (a state that is not the step's)
        };
        let mut stages = vec![stage.checked()?];
        if !zeros.is_empty() {
            stages.push(Stage::Zero(zeros));
        }
        Ok(stages)
    }
}
