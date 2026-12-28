//! `patworks.preprocessing.BackgroundFit`: subtract measured background
//! spectra (glass, container, solvent) by the amount found in each spectrum,
//! with a smooth baseline fitted beside them.
//!
//! A spectrum `y` is modelled as `R a + b`: `R` the backgrounds, `a` their
//! amounts (not negative by default) and `b` a polynomial over
//! `linspace(-1, 1, p)`, a Whittaker curve or nothing. The fit is weighted
//! least squares; points above the model then get weight `asymmetry`, the
//! others `1 - asymmetry`, until the weights stay the same (Eilers and
//! Boelens 2005). The baseline is eliminated first, as in PATworks: with `S`
//! the smoother that gives the best baseline of any curve, the amounts minimise
//! `(y - R a)' M (y - R a)`, `M = W - W S`, and the baseline is `S (y - R a)`.
//!
//! Nothing is learned from the spectra. The fit looks at the backgrounds only.
//!
//! Two things that PATworks leaves to rounding are settled here. A background
//! that lies inside the baseline (a constant beside a polynomial) has no amount
//! of its own: PATworks divides rounding by rounding (an amount of -3e10 was
//! seen); here its amount is 0 and a warning says so. And a spectrum that is
//! background and baseline to rounding, within PATworks' own deadband of
//! `1e-10 max|y|`, leaves exactly 0, so that no SNV after it blows up the
//! rounding.
//!
//! One thing is left as in PATworks: with an asymmetry of exactly 0 or 1 the
//! points on one side of the fit have no weight. On noisy spectra the few that
//! keep theirs are met exactly, and rounding decides on which side they lie.

use crate::banded::{Method, Penalty, WhittakerFactor};
use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::{dot, Mat};
use crate::mixture::{linear_solve, solve_rows, BlockSettings};

/// The smooth curve fitted beside the backgrounds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Baseline {
    Polynomial,
    Whittaker,
    None,
}

impl Baseline {
    pub fn name(self) -> &'static str {
        match self {
            Baseline::Polynomial => "polynomial",
            Baseline::Whittaker => "whittaker",
            Baseline::None => "none",
        }
    }
}

/// The options, PATworks' names.
#[derive(Clone, Debug, PartialEq)]
pub struct BackgroundFit {
    /// One background per row (PATworks: per column, or either way round).
    pub background: Vec<Vec<f64>>,
    /// The axis the backgrounds were given on, if known (not in PATworks):
    /// the spectra must be on the same one.
    pub background_axis: Option<Vec<f64>>,
    pub baseline: Baseline,
    pub order: usize,
    pub lambda: f64,
    pub asymmetry: f64,
    pub non_negative: bool,
    pub remove_baseline: bool,
    pub max_iterations: usize,
}

/// The backgrounds, checked against the variables they are used on.
#[derive(Clone, Debug, PartialEq)]
pub struct FittedBackground {
    options: BackgroundFit,
    /// The backgrounds divided by their [`unit`], and those units: a limit of
    /// the fit then means the same in counts and in absorbance.
    rows: Vec<Vec<f64>>,
    units: Vec<f64>,
    /// `position^k` for a polynomial, else empty.
    basis: Vec<Vec<f64>>,
    penalty: Penalty,
    /// The backgrounds that keep something beside the baseline.
    used: Vec<usize>,
}

/// One spectrum's fit.
pub struct Split {
    pub amounts: Vec<f64>,
    pub baseline: Vec<f64>,
    pub corrected: Vec<f64>,
    pub iterations: usize,
    /// Whether the weights settled before the last iteration allowed.
    pub settled: bool,
}

/// What rounding leaves of a background (squared, of its own square) that the
/// baseline holds whole is about 1e-30 for a polynomial, 1e-18 for a stiff
/// Whittaker curve.
const NOTHING_LEFT: f64 = 1e-14;
/// Below this share (not squared) the amount means little: a warning.
const LITTLE_LEFT: f64 = 1e-3;

/// What a stiff Whittaker curve loses to rounding, of the height of the
/// spectrum, for each unit of lambda: against solutions in 40 digits 1.1e-8 at
/// lambda 1e8, 9e-7 at 1e10, 1.3e-4 at 1e12 and 2e-2 at 1e14, much the same for
/// 100 to 3,000 variables. (There some noisy spectra give no factor at all.) PATworks solves the same kind of system in the same
/// 16 digits.
const ROUNDING: f64 = 1e-16;
/// The lambda from which the loss is told: 1e-5 of the height.
const DIGITS_LOST: f64 = 1e11;

fn size_error(message: String) -> Error {
    Error::new("patworks:preprocessing:BackgroundSize", message)
}

/// The best baseline of any curve, under one set of weights.
enum Curve<'a> {
    Polynomial {
        basis: &'a [Vec<f64>],
        weighted: Vec<Vec<f64>>,
        qr: Qr,
        full_rank: bool,
        root: Vec<f64>,
    },
    Whittaker {
        factor: WhittakerFactor,
        lambda: f64,
    },
    None,
}

impl Curve<'_> {
    /// What the best baseline of `v` leaves of it.
    fn left(&self, v: &[f64]) -> Vec<f64> {
        match self {
            Curve::Polynomial {
                basis,
                weighted,
                qr,
                full_rank,
                root,
            } => {
                let target: Vec<f64> = v.iter().zip(root).map(|(v, r)| v * r).collect();
                let coefficients = if *full_rank {
                    qr.solve(&target)
                } else {
                    // Too few points with a weight: the shortest solution.
                    let (m, k) = (target.len(), weighted.len());
                    let mut a = Mat::zeros(m, k);
                    for (j, column) in weighted.iter().enumerate() {
                        for (i, value) in column.iter().enumerate() {
                            a.data[i * k + j] = *value;
                        }
                    }
                    let b = Mat {
                        rows: m,
                        cols: 1,
                        data: target,
                    };
                    linear_solve(&a, &b).data
                };
                (0..v.len())
                    .map(|i| {
                        let fit: f64 = basis.iter().zip(&coefficients).map(|(c, a)| c[i] * a).sum();
                        v[i] - fit
                    })
                    .collect()
            }
            // v - C^-1 W v = C^-1 (lambda D'D v), with C = W + lambda D'D: the
            // same in exact arithmetic, and without the difference of two
            // nearly equal curves, which kept 1e-9 of a flat spectrum.
            Curve::Whittaker { factor, lambda } => {
                let mut out = vec![0.0; v.len()];
                for (i, s) in v.windows(3).enumerate() {
                    let bend = lambda * (s[0] - 2.0 * s[1] + s[2]);
                    out[i] += bend;
                    out[i + 1] -= 2.0 * bend;
                    out[i + 2] += bend;
                }
                factor.solve_in_place(&mut out);
                out
            }
            Curve::None => v.to_vec(),
        }
    }
}

impl BackgroundFit {
    /// Check the backgrounds against `p` variables (on `axis`, if known), and
    /// say which of them the baseline can hardly be told from.
    pub fn fit(&self, p: usize, axis: Option<&[f64]>) -> Result<(FittedBackground, Vec<String>)> {
        if self.background.is_empty() {
            return Err(Error::new(
                "patworks:preprocessing:MissingBackground",
                "BackgroundFit needs the measured background: give one spectrum, or one row per background, as background.",
            ));
        }
        let given = self.background[0].len();
        if given != p {
            return Err(size_error(format!(
                "BackgroundFit: background must have {p} values per spectrum; it has {given}. Give one row per background."
            )));
        }
        if let (Some(own), Some(axis)) = (&self.background_axis, axis) {
            if own.as_slice() != axis {
                let ends = |a: &[f64]| match a {
                    [] => "none".to_string(),
                    [first, .., last] => format!("{first} to {last} in {} steps", a.len() - 1),
                    [only] => format!("{only}"),
                };
                return Err(size_error(format!(
                    "BackgroundFit: the background is on another axis ({}) than the spectra ({}). Measure or interpolate it on theirs.",
                    ends(own),
                    ends(axis)
                )));
            }
        }
        if let Some(k) = self
            .background
            .iter()
            .position(|r| r.iter().all(|v| *v == 0.0))
        {
            return Err(size_error(format!(
                "BackgroundFit: background {} is all zeros.",
                k + 1
            )));
        }
        let smooth = match self.baseline {
            Baseline::Polynomial => self.order + 1,
            Baseline::Whittaker => 2,
            Baseline::None => 0,
        };
        let least = smooth + self.background.len() + 1;
        if p < least {
            return Err(Error::new(
                "patworks:preprocessing:TooFewFeatures",
                format!("BackgroundFit needs at least {least} variables for this baseline and {} background(s); there are {p}.", self.background.len()),
            ));
        }
        let position = |i: usize| -1.0 + 2.0 * i as f64 / (p as f64 - 1.0);
        let basis = match self.baseline {
            Baseline::Polynomial => (0..=self.order)
                .map(|k| (0..p).map(|i| position(i).powi(k as i32)).collect())
                .collect(),
            _ => Vec::new(),
        };
        let units: Vec<f64> = self.background.iter().map(|r| unit(r)).collect();
        let mut fitted = FittedBackground {
            options: self.clone(),
            rows: self
                .background
                .iter()
                .zip(&units)
                .map(|(r, u)| r.iter().map(|v| v / u).collect())
                .collect(),
            units,
            basis,
            penalty: Penalty::second_difference(
                if self.baseline == Baseline::Whittaker {
                    p
                } else {
                    0
                },
                self.lambda,
            ),
            used: (0..self.background.len()).collect(),
        };
        let mut warnings = fitted.compare_with_baseline()?;
        if self.baseline == Baseline::Whittaker && self.lambda >= DIGITS_LOST {
            warnings.push(format!(
                "BackgroundFit: lambda {:e} is so stiff that the corrected spectra are off by about {:.0e} of their height. Where a polynomial can follow the baseline, baseline: \"polynomial\" keeps the digits.",
                self.lambda,
                ROUNDING * self.lambda
            ));
        }
        Ok((fitted, warnings))
    }
}

impl FittedBackground {
    fn curve(&self, weights: &[f64]) -> Result<Curve<'_>> {
        Ok(match self.options.baseline {
            Baseline::Polynomial => {
                let root: Vec<f64> = weights.iter().map(|w| w.sqrt()).collect();
                let weighted: Vec<Vec<f64>> = self
                    .basis
                    .iter()
                    .map(|c| c.iter().zip(&root).map(|(c, r)| c * r).collect())
                    .collect();
                let qr = Qr::new(&weighted);
                Curve::Polynomial {
                    basis: &self.basis,
                    full_rank: qr.rank() == weighted.len(),
                    weighted,
                    qr,
                    root,
                }
            }
            Baseline::Whittaker => {
                let mut factor = WhittakerFactor::new(Method::Cholesky, weights.len());
                factor.factor(&self.penalty, weights).map_err(|e| {
                    Error::new(
                        e.id,
                        "BackgroundFit: the weighted Whittaker system is not positive definite; raise asymmetry or lower lambda.",
                    )
                })?;
                Curve::Whittaker {
                    factor,
                    lambda: self.options.lambda,
                }
            }
            Baseline::None => Curve::None,
        })
    }

    /// `R'MR` of the used backgrounds and `R'My`, as products of what the
    /// baseline leaves of each curve: `sqrt(W) (v - S v)` and, for a Whittaker
    /// curve, its roughness `sqrt(lambda) D S v`. PATworks forms
    /// `R'(W R - W S R)`; the products keep more digits when the baseline
    /// holds nearly all of a background.
    fn normal_equations(&self, curve: &Curve, weights: &[f64], y: &[f64]) -> (Mat, Vec<f64>) {
        let left = |v: &[f64]| -> Vec<f64> {
            let mut out = curve.left(v);
            let smooth: Vec<f64> = v.iter().zip(&out).map(|(v, r)| v - r).collect();
            out.iter_mut()
                .zip(weights)
                .for_each(|(r, w)| *r *= w.sqrt());
            if self.options.baseline == Baseline::Whittaker {
                let stiff = self.options.lambda.sqrt();
                out.extend(
                    smooth
                        .windows(3)
                        .map(|s| stiff * (s[0] - 2.0 * s[1] + s[2])),
                );
            }
            out
        };
        let rows: Vec<Vec<f64>> = self.used.iter().map(|&j| left(&self.rows[j])).collect();
        let k = rows.len();
        let mut g = Mat::zeros(k, k);
        for i in 0..k {
            for j in 0..=i {
                let v = dot(&rows[i], &rows[j]);
                g.data[i * k + j] = v;
                g.data[j * k + i] = v;
            }
        }
        let y = left(y);
        (g, rows.iter().map(|r| dot(r, &y)).collect())
    }

    /// Leave out the backgrounds that the baseline holds whole, and warn about
    /// those that are nearly a mix of the baseline and the other backgrounds.
    fn compare_with_baseline(&mut self) -> Result<Vec<String>> {
        let p = self.options.background[0].len();
        let weights = vec![1.0; p];
        let curve = self.curve(&weights)?;
        let (g, _) = self.normal_equations(&curve, &weights, &vec![0.0; p]);
        let size: Vec<f64> = self.rows.iter().map(|r| dot(r, r)).collect();
        let k = size.len();
        let (inside, used): (Vec<usize>, Vec<usize>) =
            (0..k).partition(|&j| g.get(j, j) <= NOTHING_LEFT * size[j]);
        let mut warnings: Vec<String> = inside
            .iter()
            .map(|j| format!("Background {} lies inside the baseline: no fit can tell the two apart, so its amount is 0 and the baseline takes it. Use a stiffer baseline, or \"none\".", j + 1))
            .collect();
        for &j in &used {
            // What is left of it when the others explain it too.
            let others: Vec<usize> = used.iter().copied().filter(|&o| o != j).collect();
            let mut own = g.get(j, j);
            if !others.is_empty() {
                let m = others.len();
                let mut a = Mat::zeros(m, m);
                let mut b = Mat::zeros(m, 1);
                for (r, &o) in others.iter().enumerate() {
                    b.data[r] = g.get(o, j);
                    for (c, &q) in others.iter().enumerate() {
                        a.data[r * m + c] = g.get(o, q);
                    }
                }
                own -= dot(&linear_solve(&a, &b).data, &b.data);
            }
            let share = (own.max(0.0) / size[j]).sqrt();
            if share <= LITTLE_LEFT {
                let mix = match (self.options.baseline, others.is_empty()) {
                    (Baseline::None, _) => "the other backgrounds",
                    (_, true) => "the baseline",
                    (_, false) => "the baseline and the other backgrounds",
                };
                warnings.push(format!(
                    "Background {} is almost a mix of {mix}: only {:.1e} of it is its own, so its amount means little.",
                    j + 1,
                    share
                ));
            }
        }
        self.used = used;
        Ok(warnings)
    }

    fn amounts(&self, g: &Mat, h: &[f64]) -> Result<Vec<f64>> {
        let k = h.len();
        let mut all = vec![0.0; self.options.background.len()];
        if k == 0 {
            return Ok(all);
        }
        // |L'a - L^-1 h| with G = L L'; G itself when it has no factor (backgrounds
        // that repeat each other), as PATworks.
        let (at, b) = match cholesky(g) {
            Some(l) => {
                let mut b = h.to_vec();
                for i in 0..k {
                    for m in 0..i {
                        b[i] -= l.data[i * k + m] * b[m];
                    }
                    b[i] /= l.data[i * k + i];
                }
                (l, b)
            }
            None => (g.clone(), h.to_vec()),
        };
        let bt = Mat {
            rows: 1,
            cols: k,
            data: b,
        };
        let settings = BlockSettings {
            tolerance: 1e-14,
            max_iterations: 500.max(10 * k),
        };
        let bounded = vec![self.options.non_negative; k];
        let a = solve_rows(&at, &bt, &bounded, None, None, settings)?;
        for (&j, v) in self.used.iter().zip(&a.data) {
            all[j] = *v;
        }
        Ok(all)
    }

    /// Fit one spectrum.
    pub fn split(&self, y: &[f64]) -> Result<Split> {
        let o = &self.options;
        let p = y.len();
        let own = unit(y);
        let y: Vec<f64> = y.iter().map(|v| v / own).collect();
        let deadband = 1e-10 * y.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let mut weights = vec![1.0; p];
        let mut iterations = 0;
        loop {
            iterations += 1;
            let curve = self.curve(&weights)?;
            let (g, h) = self.normal_equations(&curve, &weights, &y);
            let amounts = self.amounts(&g, &h)?;
            // y - R a, then its baseline.
            let mut rest = y.clone();
            for (a, r) in amounts.iter().zip(&self.rows) {
                if *a != 0.0 {
                    rest.iter_mut().zip(r).for_each(|(v, r)| *v -= a * r);
                }
            }
            let residual = curve.left(&rest);
            let next: Vec<f64> = residual
                .iter()
                .map(|r| {
                    if *r > deadband {
                        o.asymmetry
                    } else {
                        1.0 - o.asymmetry
                    }
                })
                .collect();
            let settled = next == weights;
            if settled || iterations == o.max_iterations {
                let baseline: Vec<f64> = rest.iter().zip(&residual).map(|(v, r)| v - r).collect();
                let corrected = if !o.remove_baseline {
                    rest
                } else if residual.iter().all(|r| r.abs() <= deadband) {
                    vec![0.0; p]
                } else {
                    residual
                };
                let back = |v: Vec<f64>| v.into_iter().map(|v| v * own).collect();
                return Ok(Split {
                    amounts: amounts
                        .iter()
                        .zip(&self.units)
                        .map(|(a, u)| a * (own / u))
                        .collect(),
                    baseline: back(baseline),
                    corrected: back(corrected),
                    iterations,
                    settled,
                });
            }
            drop(curve);
            weights = next;
        }
    }

    /// Whether the baseline leaves something of a background.
    pub(crate) fn uses_background(&self) -> bool {
        !self.used.is_empty()
    }

    /// `R a` of one spectrum.
    pub fn background_of(&self, amounts: &[f64]) -> Vec<f64> {
        let mut out = vec![0.0; self.options.background[0].len()];
        for (a, r) in amounts.iter().zip(&self.options.background) {
            out.iter_mut().zip(r).for_each(|(v, r)| *v += a * r);
        }
        out
    }
}

/// The power of two at or below the largest absolute value (1 for zeros):
/// dividing by it changes no digit.
fn unit(values: &[f64]) -> f64 {
    let top = values.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    if top == 0.0 {
        return 1.0;
    }
    2f64.powi((top.log2().floor() as i32).clamp(-1000, 1000))
}

/// Lower factor of a symmetric matrix; `None` unless positive definite beyond
/// rounding: a pivot of rounding would give amounts of 1e8 and their opposites
/// to backgrounds that repeat each other.
fn cholesky(g: &Mat) -> Option<Mat> {
    let k = g.rows;
    let mut l = Mat::zeros(k, k);
    for i in 0..k {
        for j in 0..=i {
            let mut v = g.get(i, j);
            for m in 0..j {
                v -= l.get(i, m) * l.get(j, m);
            }
            if i > j {
                l.data[i * k + j] = v / l.get(j, j);
            } else if v > NOTHING_LEFT * g.get(i, i) {
                l.data[i * k + i] = v.sqrt();
            } else {
                return None;
            }
        }
    }
    Some(l)
}
