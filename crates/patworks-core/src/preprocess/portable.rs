//! The fitted parameters of a preprocessing step as one row-wise stage of an
//! exported model (PATworks `io.internal.exportPlan` and `exportWindow`).
//! [`crate::export_model`] turns the stages into Python source.
//!
//! A step without a stage is refused by name: nothing is skipped or
//! approximated. That the whole then computes what the engine computes is
//! tested on the calibration rows by [`crate::export_model::Program::check`].

use super::{pad_row, savgol_rows, scalers, zeros_of, Fitted, Padding, State, Step};
use super::{Reweight, Solver};
use crate::baselines::Reweighting;
use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::Mat;
use crate::regressors::kernel::{KernelKind, KernelSpec};
use crate::smoothers::Measure;

/// The number, computed from the row, by which a normalisation divides it. A
/// row without one is refused, where the step does not say otherwise.
#[derive(Clone, Debug, PartialEq)]
pub enum Divisor {
    /// The norm of this order (VectorNormalizer).
    Norm(f64),
    /// The largest value; `from_min`: after the smallest is subtracted, and
    /// not of a flat row (RangeNormalizer).
    Range { from_min: bool },
    /// The sum of these columns times `weights`: one value, or the mean or
    /// area of a band (PeakNormalizer, BandNormalizer). A row where that is
    /// only rounding for a band of width `span` stays as it is.
    Factor {
        columns: Vec<usize>,
        weights: Vec<f64>,
        span: f64,
    },
    /// The spread of these columns about their mean, which is subtracted from
    /// the whole row: the sample standard deviation (`sample`, SubsetSNV) or
    /// the length (CenteredVectorNormalizer). A row that is flat there is
    /// refused, or becomes 0 with `zero`.
    Interval {
        columns: Vec<usize>,
        sample: bool,
        zero: bool,
    },
    /// The median of these columns, each over its value in `reference`, which
    /// must be above 0 (PQN).
    Quotient {
        columns: Vec<usize>,
        reference: Vec<f64>,
    },
    /// The spread (population) of the values up to this percentile, plus
    /// `epsilon`; the percentile itself is subtracted (RNV).
    Tail { percentile: f64, epsilon: f64 },
    /// The root of the mean (without its sign) plus this number; 1 where both
    /// are 0 (PoissonScaler, each spectrum).
    Level(f64),
    /// The sum of the row times these weights, which must be above 0 (OPLEC).
    Path(Vec<f64>),
}

/// A point of a band: its coordinate and where its value is, `part` of the
/// way from the channel `low` to the channel `high`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BandPoint {
    pub at: f64,
    pub low: usize,
    pub high: usize,
    pub part: f64,
}

/// One function of each value alone (IntensityConverter, NonNegativeClip).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Map {
    /// `10^-v`.
    Transmittance,
    /// `-log10(v)`.
    Absorbance,
    /// `(1 - v)^2 / (2 v)`.
    KubelkaMunk,
    /// The reflectance of a Kubelka-Munk value.
    Reflectance,
    /// Negative values to 0.
    Clip,
    Abs,
}

impl Map {
    /// In the order of the numbers by which they are encoded.
    const ALL: [Map; 6] = [
        Map::Transmittance,
        Map::Absorbance,
        Map::KubelkaMunk,
        Map::Reflectance,
        Map::Clip,
        Map::Abs,
    ];
}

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
    /// 1-based input column of every padded position, 0 for a zero (with no
    /// place beyond the row it gives fewer outputs than inputs). `edges`:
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
    /// A baseline that is linear in the row, taken away: `x - V (W' x)`, p
    /// numbers for each column of W and of V. A row of which only rounding is
    /// left, such as a flat scan, becomes exactly 0: a scatter correction
    /// after it then refuses the row, as it does a flat one.
    Project {
        weights: Vec<f64>,
        loadings: Vec<f64>,
    },
    /// An orthogonal filter: the row minus `mean`, without its components (p
    /// numbers of `weights` and of `loadings` for each), plus the mean again
    /// with `restore`. `sequential`: the score of a component is taken of what
    /// the ones before it left (OPLS, OSC), else of the whole row.
    Filter {
        mean: Vec<f64>,
        weights: Vec<f64>,
        loadings: Vec<f64>,
        sequential: bool,
        restore: bool,
    },
    /// `x * scale + offset` per variable, then kept within `limits` (the lower
    /// and the upper one, or none) (MinMaxScaler).
    MinMax {
        scale: Vec<f64>,
        offset: Vec<f64>,
        limits: Vec<f64>,
    },
    /// The row divided by a number of its own.
    Divide(Divisor),
    /// Each value by itself.
    Map(Map),
    /// The Whittaker smoother: the curve nearest to the row, by the `weights`
    /// of the channels, whose second differences are small (`lambda`).
    Smooth { lambda: f64, weights: Vec<f64> },
    /// The row minus a curve of that kind below its peaks, whose weights are
    /// found by `rule` in at most `rounds` rounds (AsLS, AirPLS, ArPLS).
    Baseline {
        lambda: f64,
        rounds: usize,
        rule: Reweighting,
    },
    /// A smoother: the output `k` is a sum over the channels from `starts[k]`
    /// on, times the `weights` with the number `which[k]`.
    Local {
        starts: Vec<usize>,
        which: Vec<usize>,
        weights: Vec<Vec<f64>>,
    },
    /// A P-spline: `values` has the B-splines that are not 0 at each channel,
    /// the first of them the number `first`; `factor` the lower factor of the
    /// equations for their sizes, the diagonal and what stands below it for
    /// each spline.
    Spline {
        first: Vec<usize>,
        values: Vec<f64>,
        factor: Vec<f64>,
    },
    /// The median of each `window` of the padded row, `indices` as in
    /// [`Stage::Window`].
    Median { indices: Vec<usize>, window: usize },
    /// A value further from the median of the channels up to `half` away than
    /// `least` and than `threshold` times their spread becomes that median.
    Hampel {
        half: usize,
        threshold: f64,
        least: f64,
    },
    /// The row minus its morphological opening over `half` channels to either
    /// side, or minus the moving mean of that (TopHatBaseline).
    TopHat { half: usize, smooth: bool },
    /// The row minus what is left of it when its peaks are clipped at every
    /// distance up to `half`, on the logarithms with `log` (SNIPBaseline).
    Snip {
        half: usize,
        decreasing: bool,
        log: bool,
    },
    /// The row minus its lower convex hull (RubberbandBaseline).
    Hull,
    /// VSN: the row over its largest value, minus a baseline (p numbers of
    /// `operator` and of `terms` for each of its terms), divided by the spread
    /// of it times `weights`. Without a spread the row is refused, or becomes
    /// 0 with `zero`.
    Sorted {
        weights: Vec<f64>,
        operator: Vec<f64>,
        terms: Vec<f64>,
        zero: bool,
    },
    /// EISC: a number times the row plus `terms` (p numbers for each), nearest
    /// to `reference`. The number comes from what `basis` (orthonormal, p
    /// numbers for each) leaves of the row and of the reference (`unique`),
    /// the size of the terms from the rows of `operator`.
    Inverse {
        reference: Vec<f64>,
        unique: Vec<f64>,
        basis: Vec<f64>,
        operator: Vec<f64>,
        terms: Vec<f64>,
    },
    /// The `measures` of each band, one after the other, above the line
    /// through its ends with `correct` (SpectralBandFeatures).
    Bands {
        bands: Vec<Vec<BandPoint>>,
        measures: Vec<Measure>,
        correct: bool,
    },
    /// The row minus a polynomial of so many `terms` under its peaks, found in
    /// at most `rounds` rounds or until their spread changes by less than
    /// `tolerance` of it (IModPolyBaseline).
    Clipped {
        terms: usize,
        rounds: usize,
        tolerance: f64,
    },
    /// The row minus the background `spectrum` (or none) in the amount found
    /// in it, not below 0 with `positive`, and unless `keep` minus a
    /// polynomial of so many `terms` too; channels above both count `high`,
    /// others `1 - high` (BackgroundFit).
    Background {
        terms: usize,
        rounds: usize,
        high: f64,
        positive: bool,
        keep: bool,
        spectrum: Vec<f64>,
    },
    /// Wavelet shrinkage with the filter `low` over so many `levels`
    /// (WaveletDenoiser): `mirror` for the symmetric extension, `each` for a
    /// noise of each level, `soft` thresholds, `fixed` for the universal one.
    Wavelet {
        levels: usize,
        low: Vec<f64>,
        mirror: bool,
        each: bool,
        soft: bool,
        fixed: bool,
    },
    /// One output for each value of `bias`: `(row . coef_k) * gain_k +
    /// bias_k`, the coefficients of one output after those of another.
    Linear {
        bias: Vec<f64>,
        gain: Vec<f64>,
        coef: Vec<f64>,
    },
    /// A kernel model: how alike the row is to each of `centers` (calibration
    /// rows as the model sees them, one after the other), by `spec`. One output
    /// for each value of `bias`: `(alike . coef_k + bias_k) * gain_k +
    /// mean_k`, the coefficients of one output after those of another.
    Kernel {
        spec: KernelSpec,
        centers: Vec<f64>,
        coef: Vec<f64>,
        bias: Vec<f64>,
        gain: Vec<f64>,
        mean: Vec<f64>,
    },
    /// The decision values of this many classes from the outputs of a machine
    /// for each pair of them, (1, 2), (1, 3), ..., (2, 3), ... (SVMDA): its votes,
    /// with a part below 1/3 that decides between equal ones.
    Votes(usize),
}

/// In the order of the numbers by which they are encoded.
const KERNELS: [KernelKind; 4] = [
    KernelKind::Linear,
    KernelKind::Rbf,
    KernelKind::Polynomial,
    KernelKind::Sigmoid,
];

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
            Stage::Snv | Stage::Zero(_) | Stage::Votes(_) => true,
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
            Stage::Project { weights, loadings } => finite(weights) && finite(loadings),
            Stage::Filter {
                mean,
                weights,
                loadings,
                ..
            } => finite(mean) && finite(weights) && finite(loadings),
            Stage::MinMax {
                scale,
                offset,
                limits,
            } => {
                [scale, offset, limits].iter().all(|v| finite(v)) && scale.iter().all(|s| *s != 0.0)
            }
            Stage::Divide(Divisor::Factor { weights, span, .. }) => {
                finite(weights) && span.is_finite()
            }
            Stage::Divide(Divisor::Quotient { reference, .. }) => {
                finite(reference) && reference.iter().all(|r| *r != 0.0)
            }
            Stage::Divide(Divisor::Level(offset)) => offset.is_finite(),
            Stage::Divide(Divisor::Path(weights)) => finite(weights),
            Stage::Divide(_) | Stage::Map(_) => true,
            Stage::Local { weights, .. } => weights.iter().all(|w| finite(w)),
            Stage::Spline { values, factor, .. } => finite(values) && finite(factor),
            Stage::Median { .. } | Stage::TopHat { .. } | Stage::Snip { .. } | Stage::Hull => true,
            Stage::Hampel {
                threshold, least, ..
            } => threshold.is_finite() && least.is_finite(),
            Stage::Sorted {
                weights,
                operator,
                terms,
                ..
            } => [weights, operator, terms].iter().all(|v| finite(v)),
            Stage::Inverse {
                reference,
                unique,
                basis,
                operator,
                terms,
            } => {
                let all = [reference, unique, basis, operator, terms];
                all.iter().all(|v| finite(v))
            }
            Stage::Bands { bands, .. } => {
                let known = |b: &BandPoint| b.at.is_finite() && b.part.is_finite();
                bands.iter().flatten().all(known)
            }
            Stage::Clipped { tolerance, .. } => tolerance.is_finite(),
            Stage::Background { high, spectrum, .. } => high.is_finite() && finite(spectrum),
            Stage::Wavelet { low, .. } => finite(low),
            Stage::Smooth { lambda, weights } => lambda.is_finite() && finite(weights),
            Stage::Baseline { lambda, .. } => lambda.is_finite(),
            Stage::Linear { bias, gain, coef } => finite(bias) && finite(gain) && finite(coef),
            Stage::Kernel {
                spec,
                centers,
                coef,
                bias,
                gain,
                mean,
            } => {
                let all = [centers, coef, bias, gain, mean];
                all.iter().all(|v| finite(v))
                    && spec.offset.is_finite()
                    && spec.scale.is_finite()
                    && spec.scale > 0.0
            }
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
        let flags = |v: &[bool]| v.iter().map(|&f| f64::from(f)).collect::<Vec<f64>>();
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
            Stage::Project { weights, loadings } => {
                (8.0, [weights.clone(), loadings.clone(), vec![]])
            }
            Stage::Filter {
                mean,
                weights,
                loadings,
                sequential,
                restore,
            } => (
                9.0,
                [
                    mean.clone(),
                    [&weights[..], loadings].concat(),
                    flags(&[*sequential, *restore]),
                ],
            ),
            Stage::MinMax {
                scale,
                offset,
                limits,
            } => (10.0, [scale.clone(), offset.clone(), limits.clone()]),
            Stage::Divide(Divisor::Norm(order)) => (11.0, [vec![*order], vec![], vec![]]),
            Stage::Divide(Divisor::Range { from_min }) => {
                (12.0, [flags(&[*from_min]), vec![], vec![]])
            }
            Stage::Divide(Divisor::Factor {
                columns,
                weights,
                span,
            }) => (13.0, [whole(columns), weights.clone(), vec![*span]]),
            Stage::Divide(Divisor::Interval {
                columns,
                sample,
                zero,
            }) => (14.0, [whole(columns), flags(&[*sample, *zero]), vec![]]),
            Stage::Divide(Divisor::Quotient { columns, reference }) => {
                (15.0, [whole(columns), reference.clone(), vec![]])
            }
            Stage::Divide(Divisor::Tail {
                percentile,
                epsilon,
            }) => (16.0, [vec![*percentile, *epsilon], vec![], vec![]]),
            Stage::Map(map) => (17.0, [vec![f64::from(*map as u8)], vec![], vec![]]),
            Stage::Smooth { lambda, weights } => (18.0, [vec![*lambda], weights.clone(), vec![]]),
            Stage::Baseline {
                lambda,
                rounds,
                rule,
            } => {
                let (kind, parameter) = match rule {
                    Reweighting::AsLS { asymmetry } => (0.0, *asymmetry),
                    Reweighting::AirPLS => (1.0, 0.0),
                    Reweighting::ArPLS { tolerance } => (2.0, *tolerance),
                };
                (
                    19.0,
                    [
                        vec![*lambda, *rounds as f64, kind, parameter],
                        vec![],
                        vec![],
                    ],
                )
            }
            Stage::Kernel {
                spec,
                centers,
                coef,
                bias,
                gain,
                mean,
            } => {
                let kind = KERNELS.iter().position(|k| *k == spec.kind).unwrap_or(0);
                let head = [kind as f64, spec.scale, f64::from(spec.degree), spec.offset];
                let numbers = [&head[..], bias, gain, mean].concat();
                (20.0, [numbers, centers.clone(), coef.clone()])
            }
            Stage::Votes(classes) => (21.0, [vec![*classes as f64], vec![], vec![]]),
            Stage::Local {
                starts,
                which,
                weights,
            } => {
                let lengths: Vec<usize> = weights.iter().map(Vec::len).collect();
                let places = [&starts[..], which].concat();
                (22.0, [whole(&places), whole(&lengths), weights.concat()])
            }
            Stage::Spline {
                first,
                values,
                factor,
            } => (23.0, [whole(first), values.clone(), factor.clone()]),
            Stage::Median { indices, window } => {
                (24.0, [whole(indices), vec![*window as f64], vec![]])
            }
            Stage::Hampel {
                half,
                threshold,
                least,
            } => (
                25.0,
                [vec![*half as f64, *threshold, *least], vec![], vec![]],
            ),
            Stage::TopHat { half, smooth } => {
                (26.0, [vec![*half as f64], flags(&[*smooth]), vec![]])
            }
            Stage::Snip {
                half,
                decreasing,
                log,
            } => (
                27.0,
                [vec![*half as f64], flags(&[*decreasing, *log]), vec![]],
            ),
            Stage::Hull => (28.0, Default::default()),
            Stage::Clipped {
                terms,
                rounds,
                tolerance,
            } => {
                let numbers = vec![*terms as f64, *rounds as f64, *tolerance];
                (34.0, [numbers, vec![], vec![]])
            }
            Stage::Background {
                terms,
                rounds,
                high,
                positive,
                keep,
                spectrum,
            } => {
                let numbers = vec![*terms as f64, *rounds as f64, *high];
                (
                    35.0,
                    [numbers, flags(&[*positive, *keep]), spectrum.clone()],
                )
            }
            Stage::Wavelet {
                levels,
                low,
                mirror,
                each,
                soft,
                fixed,
            } => (
                36.0,
                [
                    vec![*levels as f64],
                    flags(&[*mirror, *each, *soft, *fixed]),
                    low.clone(),
                ],
            ),
            Stage::Divide(Divisor::Level(offset)) => (29.0, [vec![*offset], vec![], vec![]]),
            Stage::Divide(Divisor::Path(weights)) => (30.0, [weights.clone(), vec![], vec![]]),
            Stage::Sorted {
                weights,
                operator,
                terms,
                zero,
            } => (
                31.0,
                [
                    weights.clone(),
                    [&operator[..], terms].concat(),
                    flags(&[*zero]),
                ],
            ),
            Stage::Inverse {
                reference,
                unique,
                basis,
                operator,
                terms,
            } => (
                32.0,
                [
                    [&reference[..], unique].concat(),
                    basis.clone(),
                    [&operator[..], terms].concat(),
                ],
            ),
            Stage::Bands {
                bands,
                measures,
                correct,
            } => {
                let mut head = flags(&[*correct]);
                head.extend(measures.iter().map(|m| f64::from(*m as u8)));
                let points = bands.iter().flatten();
                let four = |b: &BandPoint| [b.at, b.low as f64, b.high as f64, b.part];
                let lengths: Vec<usize> = bands.iter().map(Vec::len).collect();
                (
                    33.0,
                    [head, whole(&lengths), points.flat_map(four).collect()],
                )
            }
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
            8 => Stage::Project {
                weights: a,
                loadings: b,
            },
            9 if c.len() == 2 && b.len().is_multiple_of(2) => Stage::Filter {
                mean: a,
                weights: b[..b.len() / 2].to_vec(),
                loadings: b[b.len() / 2..].to_vec(),
                sequential: c[0] != 0.0,
                restore: c[1] != 0.0,
            },
            10 => Stage::MinMax {
                scale: a,
                offset: b,
                limits: c,
            },
            11 if a.len() == 1 => Stage::Divide(Divisor::Norm(a[0])),
            12 if a.len() == 1 => Stage::Divide(Divisor::Range {
                from_min: a[0] != 0.0,
            }),
            13 if c.len() == 1 => Stage::Divide(Divisor::Factor {
                columns: whole(a),
                weights: b,
                span: c[0],
            }),
            14 if b.len() == 2 => Stage::Divide(Divisor::Interval {
                columns: whole(a),
                sample: b[0] != 0.0,
                zero: b[1] != 0.0,
            }),
            15 => Stage::Divide(Divisor::Quotient {
                columns: whole(a),
                reference: b,
            }),
            16 if a.len() == 2 => Stage::Divide(Divisor::Tail {
                percentile: a[0],
                epsilon: a[1],
            }),
            17 if a.len() == 1 => Stage::Map(*Map::ALL.get(a[0] as usize).ok_or_else(bad)?),
            18 if a.len() == 1 => Stage::Smooth {
                lambda: a[0],
                weights: b,
            },
            19 if a.len() == 4 => Stage::Baseline {
                lambda: a[0],
                rounds: a[1] as usize,
                rule: match a[2] as i64 {
                    0 => Reweighting::AsLS { asymmetry: a[3] },
                    1 => Reweighting::AirPLS,
                    2 => Reweighting::ArPLS { tolerance: a[3] },
                    _ => return Err(bad()),
                },
            },
            20 if a.len() >= 7 && (a.len() - 4).is_multiple_of(3) => {
                let part = |k: usize| {
                    let q = (a.len() - 4) / 3;
                    a[4 + k * q..4 + (k + 1) * q].to_vec()
                };
                Stage::Kernel {
                    spec: KernelSpec {
                        kind: *KERNELS.get(a[0] as usize).ok_or_else(bad)?,
                        scale: a[1],
                        degree: a[2] as i32,
                        offset: a[3],
                    },
                    centers: b,
                    coef: c,
                    bias: part(0),
                    gain: part(1),
                    mean: part(2),
                }
            }
            21 if a.len() == 1 => Stage::Votes(a[0] as usize),
            22 if a.len().is_multiple_of(2) => {
                let half = a.len() / 2;
                let mut rest = &c[..];
                let mut weights = Vec::with_capacity(b.len());
                for length in whole(b) {
                    let (own, left) = rest.split_at_checked(length).ok_or_else(bad)?;
                    weights.push(own.to_vec());
                    rest = left;
                }
                Stage::Local {
                    starts: whole(a[..half].to_vec()),
                    which: whole(a[half..].to_vec()),
                    weights,
                }
            }
            23 => Stage::Spline {
                first: whole(a),
                values: b,
                factor: c,
            },
            24 if b.len() == 1 => Stage::Median {
                indices: whole(a),
                window: b[0] as usize,
            },
            25 if a.len() == 3 => Stage::Hampel {
                half: a[0] as usize,
                threshold: a[1],
                least: a[2],
            },
            26 if a.len() == 1 && b.len() == 1 => Stage::TopHat {
                half: a[0] as usize,
                smooth: b[0] != 0.0,
            },
            27 if a.len() == 1 && b.len() == 2 => Stage::Snip {
                half: a[0] as usize,
                decreasing: b[0] != 0.0,
                log: b[1] != 0.0,
            },
            28 => Stage::Hull,
            34 if a.len() == 3 => Stage::Clipped {
                terms: a[0] as usize,
                rounds: a[1] as usize,
                tolerance: a[2],
            },
            35 if a.len() == 3 && b.len() == 2 => Stage::Background {
                terms: a[0] as usize,
                rounds: a[1] as usize,
                high: a[2],
                positive: b[0] != 0.0,
                keep: b[1] != 0.0,
                spectrum: c,
            },
            36 if a.len() == 1 && b.len() == 4 => Stage::Wavelet {
                levels: a[0] as usize,
                low: c,
                mirror: b[0] != 0.0,
                each: b[1] != 0.0,
                soft: b[2] != 0.0,
                fixed: b[3] != 0.0,
            },
            29 if a.len() == 1 => Stage::Divide(Divisor::Level(a[0])),
            30 => Stage::Divide(Divisor::Path(a)),
            31 if c.len() == 1 && b.len().is_multiple_of(2) => Stage::Sorted {
                weights: a,
                operator: b[..b.len() / 2].to_vec(),
                terms: b[b.len() / 2..].to_vec(),
                zero: c[0] != 0.0,
            },
            32 if a.len().is_multiple_of(2) && c.len().is_multiple_of(2) => Stage::Inverse {
                reference: a[..a.len() / 2].to_vec(),
                unique: a[a.len() / 2..].to_vec(),
                basis: b,
                operator: c[..c.len() / 2].to_vec(),
                terms: c[c.len() / 2..].to_vec(),
            },
            33 if a.len() > 1 && b.iter().sum::<f64>() * 4.0 == c.len() as f64 => {
                const ALL: [Measure; 3] = [Measure::Area, Measure::Height, Measure::Position];
                let of = |m: &f64| ALL.get(*m as usize).copied().ok_or_else(bad);
                let mut points = c.chunks(4).map(|v| BandPoint {
                    at: v[0],
                    low: v[1] as usize,
                    high: v[2] as usize,
                    part: v[3],
                });
                let lengths = whole(b).into_iter();
                Stage::Bands {
                    bands: lengths.map(|n| points.by_ref().take(n).collect()).collect(),
                    measures: a[1..].iter().map(of).collect::<Result<_>>()?,
                    correct: a[0] != 0.0,
                }
            }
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

/// The scores of a PCA: the row minus the mean, then one output for each
/// component. Whitened, each is divided by its standard deviation, and one
/// without variance is 0.
pub(crate) fn component_scores(model: &crate::pca_model::PcaModel) -> Result<[Stage; 2]> {
    let pca = &model.pca;
    let mut gain = vec![1.0; pca.num_components];
    if model.options.whiten {
        let known = crate::pca_model::informative(&pca.explained_variance);
        for ((g, variance), known) in gain.iter_mut().zip(&pca.explained_variance).zip(known) {
            *g = if known { 1.0 / variance.sqrt() } else { 0.0 };
        }
    }
    let center = Stage::Scale {
        center: pca.mean.clone(),
        scale: vec![1.0; pca.mean.len()],
    };
    let project = Stage::Linear {
        bias: vec![0.0; gain.len()],
        gain,
        coef: pca.components.data.clone(),
    };
    Ok([center.checked()?, project.checked()?])
}

/// The least-squares fit of the terms `design` (each at every channel) to the
/// channels `positions` of a row, taken from all of it. With the QR of the
/// design at those channels W is Q there, 0 elsewhere (a channel given twice
/// counts twice), and V is the design times the inverse of R, so that neither
/// has the large numbers of the powers themselves.
fn polynomial(qr: &Qr, design: &[Vec<f64>], positions: &[usize], p: usize) -> Stage {
    let (k, r) = (design.len(), qr.r_by_rows());
    let mut weights = vec![0.0; k * p];
    for (term, q) in qr.q_columns().iter().enumerate() {
        for (value, &at) in q.iter().zip(positions) {
            weights[term * p + at] += value;
        }
    }
    let mut loadings: Vec<f64> = Vec::with_capacity(k * p);
    for (term, column) in design.iter().enumerate() {
        for (j, value) in column.iter().enumerate() {
            let before: f64 = (0..term)
                .map(|c| loadings[c * p + j] * r[c * k + term])
                .sum();
            loadings.push((value - before) / r[term * k + term]);
        }
    }
    Stage::Project { weights, loadings }
}

/// The stage of a baseline of [`scalers`]: minus the mean of an interval, or
/// minus a reference spectrum, as it is or times its coefficient in the row.
fn baseline(scaler: &scalers::Scaler, fit: &scalers::Fit, p: usize) -> Option<Stage> {
    use scalers::{Fit, Scaler};
    let unscaled = |center: Vec<f64>| Stage::Scale {
        center,
        scale: vec![1.0; p],
    };
    match (scaler, fit) {
        (Scaler::ConstantBaseline { .. }, Fit::Indices(indices)) => {
            let mut weights = vec![0.0; p];
            for &j in indices {
                weights[j] += 1.0 / indices.len() as f64;
            }
            Some(Stage::Project {
                weights,
                loadings: vec![1.0; p],
            })
        }
        (
            Scaler::ReferenceBaseline {
                reference, scale, ..
            },
            Fit::Reference(indices),
        ) => Some(match reference {
            None => unscaled(vec![0.0; p]),
            Some(reference) if !scale => unscaled(reference.clone()),
            Some(reference) => {
                let size: f64 = indices.iter().map(|&j| reference[j] * reference[j]).sum();
                let mut weights = vec![0.0; p];
                for &j in indices {
                    weights[j] = reference[j] / size;
                }
                Stage::Project {
                    weights,
                    loadings: reference.clone(),
                }
            }
        }),
        _ => None,
    }
}

/// BandNormalizer's divisor as weights of the band's channels: a mean, or an
/// area over increasing `coordinates`; with `baseline`, of what lies above the
/// line through both ends of the band.
fn band(columns: &[usize], coordinates: Option<&[f64]>, area: bool, baseline: bool) -> Stage {
    let m = columns.len();
    let mut span = 1.0;
    let mut weights = vec![1.0 / m as f64; m];
    // (an area without coordinates is refused by the fit)
    if let (true, Some(c)) = (area, coordinates) {
        weights = vec![0.0; m];
        if m > 1 {
            span = c[m - 1] - c[0];
        }
        for t in 1..m {
            let half = (c[t] - c[t - 1]) * span.signum() / 2.0;
            weights[t - 1] += half;
            weights[t] += half;
        }
    }
    if baseline {
        let line = match coordinates {
            Some(c) if c[m - 1] != c[0] => {
                c.iter().map(|v| (v - c[0]) / (c[m - 1] - c[0])).collect()
            }
            _ => super::linspace(0.0, 1.0, m),
        };
        let of = |f: &dyn Fn(f64) -> f64| -> f64 {
            weights.iter().zip(&line).map(|(w, l)| w * f(*l)).sum()
        };
        let (first, last) = (of(&|l| 1.0 - l), of(&|l| l));
        weights[0] -= first;
        weights[m - 1] -= last;
        if m == 1 {
            weights[0] = 0.0;
        }
    }
    Stage::Divide(Divisor::Factor {
        columns: columns.to_vec(),
        weights,
        span,
    })
}

/// A baseline that is reweighted round by round. Only the solver that refuses a
/// system without a solution has a program, as in PATworks.
fn reweighted(
    step: &Reweight,
    rule: Reweighting,
    position: usize,
    name: &'static str,
) -> Result<Stage> {
    if step.solver != Solver::Banded {
        return Err(unsupported(
            position,
            name,
            "Fit it with solver: \"banded\", the default: adaptive baselines require it.",
        ));
    }
    Ok(Stage::Baseline {
        lambda: step.lambda,
        rounds: step.max_iterations,
        rule,
    })
}

impl Fitted {
    /// This step as a stage, and a second one for the channels a derivative
    /// or a line through both ends sets to exactly 0; `position` (1-based, in the whole pipeline) names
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
                Step::PolynomialBaseline { .. },
                State::Polynomial {
                    qr,
                    design,
                    positions,
                },
            ) => polynomial(qr, design, positions, p),
            (Step::LinearBaseline, _) => {
                // first + (last - first) f = first (1 - f) + last f
                zeros = vec![0, p - 1];
                let mut weights = vec![0.0; 2 * p];
                weights[0] = 1.0;
                weights[2 * p - 1] = 1.0;
                let fraction = super::linspace(0.0, 1.0, p);
                let mut loadings: Vec<f64> = fraction.iter().map(|f| 1.0 - f).collect();
                loadings.extend(fraction);
                Stage::Project { weights, loadings }
            }
            (
                Step::Scaler(_),
                State::Scaler(scalers::Fit::MinMax {
                    scale,
                    offset,
                    low,
                    high,
                    clip,
                    ..
                }),
            ) => Stage::MinMax {
                scale: scale.clone(),
                offset: offset.clone(),
                limits: if *clip { vec![*low, *high] } else { vec![] },
            },
            (Step::Scaler(scaler), State::Scaler(scalers::Fit::Indices(columns)))
                if !matches!(scaler, scalers::Scaler::ConstantBaseline { .. }) =>
            {
                let (sample, zero) = match scaler {
                    scalers::Scaler::SubsetSnv { zero, .. } => (true, *zero),
                    scalers::Scaler::CenteredVector { zero, .. } => (false, *zero),
                    _ => return Err(unsupported(position, self.step.name(), "")),
                };
                Stage::Divide(Divisor::Interval {
                    columns: columns.clone(),
                    sample,
                    zero,
                })
            }
            (_, State::Scaler(scalers::Fit::Divide(scale))) => Stage::Scale {
                center: vec![0.0; p],
                scale: scale.clone(),
            },
            (_, State::Scaler(scalers::Fit::PoissonRows { offset })) => {
                Stage::Divide(Divisor::Level(*offset))
            }
            (_, State::Scaler(scalers::Fit::Pqn { reference, usable })) => {
                Stage::Divide(Divisor::Quotient {
                    columns: usable.clone(),
                    reference: usable.iter().map(|&j| reference[j]).collect(),
                })
            }
            (
                Step::Rnv {
                    percentile,
                    epsilon,
                },
                _,
            ) => Stage::Divide(Divisor::Tail {
                percentile: *percentile,
                epsilon: *epsilon,
            }),
            (
                Step::AsLS {
                    asymmetry,
                    reweight,
                },
                _,
            ) => {
                let asymmetry = *asymmetry;
                reweighted(reweight, Reweighting::AsLS { asymmetry }, position, "AsLS")?
            }
            (Step::AirPLS { reweight }, _) => {
                reweighted(reweight, Reweighting::AirPLS, position, "AirPLS")?
            }
            (
                Step::ArPLS {
                    tolerance,
                    reweight,
                },
                _,
            ) => {
                let tolerance = *tolerance;
                reweighted(reweight, Reweighting::ArPLS { tolerance }, position, "ArPLS")?
            }
            (
                Step::WhittakerFilter { .. },
                State::Whittaker {
                    lambda, weights, ..
                },
            ) => match lambda {
                Some(lambda) => Stage::Smooth {
                    lambda: *lambda,
                    weights: weights.clone(),
                },
                None => {
                    return Err(unsupported(
                        position,
                        self.step.name(),
                        "It chooses a lambda for each spectrum; lambdaScope: \"calibration\" chooses one for all, which can be exported.",
                    ))
                }
            },
            (Step::MedianFilter { window, padding }, _) => {
                let half = (window - 1) / 2;
                Stage::Median {
                    indices: indices(p, half, half, *padding),
                    window: *window,
                }
            }
            (
                Step::HampelFilter {
                    window,
                    threshold,
                    min_deviation,
                },
                _,
            ) => Stage::Hampel {
                half: window / 2,
                threshold: *threshold,
                least: *min_deviation,
            },
            (Step::RubberbandBaseline, _) => Stage::Hull,
            (Step::NonNegativeClip { abs }, _) => {
                Stage::Map(if *abs { Map::Abs } else { Map::Clip })
            }
            (Step::IntensityConverter { input, output }, _) => {
                use super::IntensityUnit as Unit;
                // (the fit refuses every other pair)
                Stage::Map(match (input, output) {
                    (Unit::Absorbance | Unit::Pseudoabsorbance, _) => Map::Transmittance,
                    (Unit::Reflectance, Unit::KubelkaMunk) => Map::KubelkaMunk,
                    (Unit::KubelkaMunk, _) => Map::Reflectance,
                    (Unit::Transmittance | Unit::Reflectance, _) => Map::Absorbance,
                })
            }
            (Step::VectorNormalizer { l_norm }, _) => {
                Stage::Divide(Divisor::Norm(f64::from(*l_norm)))
            }
            (Step::RangeNormalizer { use_min }, _) => {
                Stage::Divide(Divisor::Range { from_min: *use_min })
            }
            (Step::PeakNormalizer { .. }, State::Peak(at)) => Stage::Divide(Divisor::Factor {
                columns: vec![*at],
                weights: vec![1.0],
                span: 1.0,
            }),
            (
                Step::BandNormalizer {
                    area,
                    baseline_correction,
                    ..
                },
                State::Band {
                    indices,
                    coordinates,
                },
            ) => band(indices, coordinates.as_deref(), *area, *baseline_correction),
            (Step::Scaler(scaler), State::Scaler(fit)) => baseline(scaler, fit, p)
                .ok_or_else(|| unsupported(position, self.step.name(), ""))?,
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
