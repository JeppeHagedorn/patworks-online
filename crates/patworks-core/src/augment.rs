//! `patworks.augmentation`: random perturbations of spectra (Bjerrum,
//! Glahder and Skov 2017) and the private random stream they draw from
//! (`patworks.augmentation.internal.RandomState`).
//!
//! The stream is MATLAB's `RandStream("mt19937ar", "Seed", s)`
//! ([`Mt19937`]), and every uniform draw is MATLAB's `rand` bit for bit
//! (`genrand_res53`), so the augmenters that draw only uniforms
//! (`BaselineShift`, `SpectrumScale`, `ScatterShift`, `IndexShift`,
//! `FractionalShift`, `GaussianBroadening`, and `AddNoise` with exponential or
//! Poisson noise) draw the same numbers as PATworks for the same seed.
//! Integers are `low - 1 + ceil(n * rand)` (MATLAB's `randi` for one stream,
//! as [`Mt19937::randi`]).
//!
//! Gaussian draws are not MATLAB's: `randn` on an `mt19937ar` stream uses
//! MATLAB's Ziggurat, whose exact algorithm is not published, so it cannot be
//! reproduced and verified bit for bit. This port draws standard normals with
//! the Marsaglia polar method on the same stream, exactly as NumPy's legacy
//! `RandomState(s).standard_normal` (two uniforms `2u - 1` per attempt,
//! rejection outside the unit disc, the second value of each pair kept for
//! the next draw). Same distribution, different numbers: Gaussian `AddNoise`
//! does not reproduce PATworks' values for a seed.
//!
//! Draws fill a result in MATLAB's column-major order (an `n x p` noise
//! matrix is drawn column by column), so mixed draws advance the stream as
//! PATworks does.

use crate::error::{Error, Result};
use crate::interpolate::spline_at;
use crate::json::Value;
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::specfun::ln_gamma;

const FLINTMAX: f64 = 9007199254740992.0;
/// The largest GaussianBroadening kernel radius (this port's limit: memory).
const MAX_RADIUS: f64 = 1_000_000.0;
/// The most multiply-adds one GaussianBroadening transform may take, rows x
/// variables x (2 radius + 1) at the widest kernel `Sigma` allows (this
/// port's limit: a page that does not hang; about seconds in WebAssembly).
pub const MAX_BROADENING_WORK: f64 = 2e9;

/// The augmentation stream: MATLAB's `mt19937ar` and the polar method's
/// spare normal.
pub struct RandomState {
    mt: Mt19937,
    spare: Option<f64>,
}

impl Clone for RandomState {
    fn clone(&self) -> Self {
        Self::from_words(&self.words()).expect("a stream's own words")
    }
}

fn bounds_error(message: &str) -> Error {
    Error::new("patworks:augmentation:InvalidRandomBounds", message)
}

fn validator(id: &'static str, what: &str) -> Error {
    Error::new(id, what.to_string())
}

impl RandomState {
    /// Words of [`RandomState::words`]: MT19937's 624 words and position,
    /// whether a spare normal is held, and its bits (low word, high word).
    pub const WORDS: usize = Mt19937::STATE_WORDS + 3;

    /// `RandomState(SEED)`: seed 0 to 2^32 - 1 (0 is MATLAB's default stream).
    pub fn new(seed: u32) -> Self {
        Self {
            mt: Mt19937::matlab(seed),
            spare: None,
        }
    }

    /// The seed as a JS number: an integer from 0 to 2^32 - 1.
    pub fn seed_of(value: f64) -> Result<u32> {
        if !(value.is_finite() && value >= 0.0 && value <= 4294967295.0 && value.fract() == 0.0) {
            return Err(Error::new(
                "patworks:augmentation:InvalidRandomState",
                "RandomState must be empty, a uint32-range integer seed, or a native RandomState handle.",
            ));
        }
        Ok(value as u32)
    }

    /// The state as words (see [`RandomState::WORDS`]).
    pub fn words(&self) -> Vec<u32> {
        let mut words = self.mt.state_words();
        match self.spare {
            Some(value) => {
                let bits = value.to_bits();
                words.extend([1, bits as u32, (bits >> 32) as u32]);
            }
            None => words.extend([0, 0, 0]),
        }
        words
    }

    /// A stream from [`RandomState::words`].
    pub fn from_words(words: &[u32]) -> Result<Self> {
        let invalid = || {
            Error::new(
                "patworks:augmentation:InvalidRandomState",
                "State must come from getState of an mt19937ar RandomState.",
            )
        };
        if words.len() != Self::WORDS {
            return Err(invalid());
        }
        let n = Mt19937::STATE_WORDS;
        let mt = Mt19937::from_state_words(&words[..n]).ok_or_else(invalid)?;
        let spare = match words[n] {
            0 => None,
            1 => Some(f64::from_bits(
                (words[n + 1] as u64) | ((words[n + 2] as u64) << 32),
            )),
            _ => return Err(invalid()),
        };
        Ok(Self { mt, spare })
    }

    /// MATLAB `rand(stream)`, in (0, 1).
    pub fn rand(&mut self) -> f64 {
        self.mt.rand()
    }

    /// `uniform(low, high, count)`: `low + (high - low) * rand`.
    pub fn uniform(&mut self, low: f64, high: f64, count: usize) -> Result<Vec<f64>> {
        if !low.is_finite() || !high.is_finite() {
            return Err(validator(
                "MATLAB:validators:mustBeFinite",
                "Uniform bounds must be finite.",
            ));
        }
        if high < low || !(high - low).is_finite() {
            return Err(bounds_error(
                "Uniform bounds must define a finite nonnegative interval.",
            ));
        }
        Ok((0..count)
            .map(|_| low + (high - low) * self.rand())
            .collect())
    }

    /// One standard normal: Marsaglia's polar method as NumPy's legacy
    /// `RandomState.standard_normal` (see the module documentation).
    pub fn standard_normal(&mut self) -> f64 {
        if let Some(value) = self.spare.take() {
            return value;
        }
        loop {
            let x1 = 2.0 * self.rand() - 1.0;
            let x2 = 2.0 * self.rand() - 1.0;
            let r2 = x1 * x1 + x2 * x2;
            if r2 < 1.0 && r2 != 0.0 {
                let f = (-2.0 * r2.ln() / r2).sqrt();
                self.spare = Some(f * x1);
                return f * x2;
            }
        }
    }

    /// `normal(location, scale, count)`.
    pub fn normal(&mut self, location: f64, scale: f64, count: usize) -> Result<Vec<f64>> {
        if !location.is_finite() || !scale.is_finite() {
            return Err(validator(
                "MATLAB:validators:mustBeFinite",
                "Location and scale must be finite.",
            ));
        }
        if scale < 0.0 {
            return Err(validator(
                "MATLAB:validators:mustBeNonnegative",
                "Scale must be nonnegative.",
            ));
        }
        Ok((0..count)
            .map(|_| location + scale * self.standard_normal())
            .collect())
    }

    /// `exponential(scale, count)`: `-scale * log(rand)`.
    pub fn exponential(&mut self, scale: f64, count: usize) -> Result<Vec<f64>> {
        if !scale.is_finite() {
            return Err(validator(
                "MATLAB:validators:mustBeFinite",
                "Scale must be finite.",
            ));
        }
        if scale < 0.0 {
            return Err(validator(
                "MATLAB:validators:mustBeNonnegative",
                "Scale must be nonnegative.",
            ));
        }
        Ok((0..count).map(|_| -scale * self.rand().ln()).collect())
    }

    /// `poisson(rates)`: one count per rate, in order; Knuth's product of
    /// uniforms below rate 10, Hormann's PTRS from 10; rate 0 draws nothing.
    pub fn poisson(&mut self, rates: &[f64]) -> Result<Vec<f64>> {
        if rates.iter().any(|r| !r.is_finite()) {
            return Err(validator(
                "MATLAB:validators:mustBeFinite",
                "Rates must be finite.",
            ));
        }
        if rates.iter().any(|&r| r < 0.0) {
            return Err(validator(
                "MATLAB:validators:mustBeNonnegative",
                "Rates must be nonnegative.",
            ));
        }
        if rates.iter().any(|&r| r > FLINTMAX / 2.0) {
            return Err(Error::new(
                "patworks:augmentation:InvalidPoissonRate",
                "Rates must be a matrix of finite rates below flintmax/2.",
            ));
        }
        Ok(rates
            .iter()
            .map(|&rate| {
                if rate == 0.0 {
                    0.0
                } else if rate < 10.0 {
                    self.knuth(rate)
                } else {
                    self.ptrs(rate)
                }
            })
            .collect())
    }

    fn knuth(&mut self, rate: f64) -> f64 {
        let limit = (-rate).exp();
        let mut product = self.rand();
        let mut count = 0.0;
        while product > limit {
            count += 1.0;
            product *= self.rand();
        }
        count
    }

    fn ptrs(&mut self, rate: f64) -> f64 {
        let log_rate = rate.ln();
        let b = 0.931 + 2.53 * rate.sqrt();
        let a = -0.059 + 0.02483 * b;
        let inverse_alpha = 1.1239 + 1.1328 / (b - 3.4);
        let vr = 0.9277 - 3.6224 / (b - 2.0);
        loop {
            let u = self.rand() - 0.5;
            let v = self.rand();
            let us = 0.5 - u.abs();
            let count = ((2.0 * a / us + b) * u + rate + 0.43).floor();
            if us >= 0.07 && v <= vr {
                return count;
            }
            if count < 0.0 || (us < 0.013 && v > us) {
                continue;
            }
            if v.ln() + inverse_alpha.ln() - (a / (us * us) + b).ln()
                <= -rate + count * log_rate - ln_gamma(count + 1.0)
            {
                return count;
            }
        }
    }

    /// `randint(low, exclusiveHigh, count)`: integers in `low..exclusiveHigh`;
    /// a single possible value draws nothing.
    pub fn randint(&mut self, low: f64, exclusive_high: f64, count: usize) -> Result<Vec<f64>> {
        if !low.is_finite()
            || !exclusive_high.is_finite()
            || low.fract() != 0.0
            || exclusive_high.fract() != 0.0
        {
            return Err(validator(
                "MATLAB:validators:mustBeInteger",
                "Integer bounds must be finite integers.",
            ));
        }
        if exclusive_high - low < 1.0 || low.abs() > FLINTMAX || exclusive_high.abs() > FLINTMAX {
            return Err(bounds_error(
                "Integer bounds must have positive exactly representable span.",
            ));
        }
        if exclusive_high - low == 1.0 {
            return Ok(vec![low; count]);
        }
        let span = exclusive_high - low;
        Ok((0..count)
            .map(|_| {
                let k = (self.rand() * span).ceil().clamp(1.0, span);
                low + k - 1.0
            })
            .collect())
    }

    /// `choice(values, count)`: values drawn independently with replacement.
    pub fn choice(&mut self, values: &[f64], count: usize) -> Result<Vec<f64>> {
        if values.is_empty() {
            return Err(validator(
                "MATLAB:validators:mustBeNonempty",
                "Values must not be empty.",
            ));
        }
        let picks = self.randint(1.0, values.len() as f64 + 1.0, count)?;
        Ok(picks.iter().map(|&k| values[k as usize - 1]).collect())
    }
}

/// `AddNoise`'s Distribution.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Noise {
    Gaussian,
    Poisson,
    Exponential,
}

/// `IndexShift` and `FractionalShift`'s PaddingMode (FractionalShift has no
/// `Wrap`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShiftPadding {
    Linear,
    Zeros,
    Constant,
    Wrap,
    Extend,
    Mirror,
}

/// `GaussianBroadening`'s Mode (scipy.ndimage names).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Boundary {
    Reflect,
    Constant,
    Nearest,
    Mirror,
    Wrap,
}

/// An augmenter with its options (the constructor's checks done).
#[derive(Clone, Debug, PartialEq)]
pub enum Augmenter {
    AddNoise {
        distribution: Noise,
        scale: f64,
    },
    BaselineShift {
        scale: f64,
    },
    SpectrumScale {
        scale: f64,
    },
    ScatterShift {
        order: usize,
        multiplicative_scale: f64,
        additive_scale: f64,
    },
    IndexShift {
        shift: f64,
        padding: ShiftPadding,
        pad_value: f64,
    },
    FractionalShift {
        shift: f64,
        min_shift: Option<f64>,
        padding: ShiftPadding,
        pad_value: f64,
    },
    GaussianBroadening {
        sigma: f64,
        mode: Boundary,
        pad_value: f64,
        truncate: f64,
    },
}

/// The augmenters' names, as PATworks' classes.
pub const AUGMENTERS: [&str; 7] = [
    "AddNoise",
    "BaselineShift",
    "SpectrumScale",
    "ScatterShift",
    "IndexShift",
    "FractionalShift",
    "GaussianBroadening",
];

struct Options<'a> {
    value: &'a Value,
    name: &'static str,
}

impl Options<'_> {
    fn only(&self, allowed: &[&str]) -> Result<()> {
        for (key, _) in self.value.members() {
            let known = ["op", "step", "kind", "seed"]
                .iter()
                .any(|k| k.eq_ignore_ascii_case(key))
                || allowed.iter().any(|k| k.eq_ignore_ascii_case(key));
            if !known {
                return Err(Error::new(
                    "MATLAB:TooManyInputs",
                    format!(
                        "\"{key}\" is not an option of {} ({}).",
                        self.name,
                        if allowed.is_empty() {
                            "Seed".to_string()
                        } else {
                            format!("{}, Seed", allowed.join(", "))
                        }
                    ),
                ));
            }
        }
        Ok(())
    }

    fn raw(&self, key: &str) -> Option<&Value> {
        self.value.get_ci(key).filter(|v| !matches!(v, Value::Null))
    }

    fn number(&self, key: &str, default: f64) -> Result<f64> {
        let Some(value) = self.raw(key) else {
            return Ok(default);
        };
        let x = value.as_f64().ok_or_else(|| {
            Error::new(
                "MATLAB:validators:mustBeNumeric",
                format!("{} of {} must be a number.", key, self.name),
            )
        })?;
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                format!("{key} of {} must be finite.", self.name),
            ));
        }
        Ok(x)
    }

    fn nonnegative(&self, key: &str, default: f64) -> Result<f64> {
        let x = self.number(key, default)?;
        if x < 0.0 {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonnegative",
                format!("{key} of {} must be nonnegative.", self.name),
            ));
        }
        Ok(x)
    }

    fn integer(&self, key: &str, default: f64) -> Result<f64> {
        let x = self.nonnegative(key, default)?;
        if x.fract() != 0.0 {
            return Err(Error::new(
                "MATLAB:validators:mustBeInteger",
                format!("{key} of {} must be a whole number.", self.name),
            ));
        }
        Ok(x)
    }

    fn member<'b>(&self, key: &str, default: &'b str, allowed: &[&'b str]) -> Result<&'b str> {
        let Some(value) = self.raw(key) else {
            return Ok(default);
        };
        let text = value.as_str().ok_or_else(|| {
            Error::new(
                "MATLAB:validators:mustBeTextScalar",
                format!("{key} of {} must be text.", self.name),
            )
        })?;
        allowed
            .iter()
            .find(|a| **a == text)
            .copied()
            .ok_or_else(|| {
                Error::new(
                    "MATLAB:validators:mustBeMember",
                    format!(
                        "{key} of {} must be one of {}; got \"{text}\".",
                        self.name,
                        allowed
                            .iter()
                            .map(|a| format!("\"{a}\""))
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                )
            })
    }
}

fn shift_padding(text: &str) -> ShiftPadding {
    match text {
        "zeros" => ShiftPadding::Zeros,
        "constant" => ShiftPadding::Constant,
        "wrap" => ShiftPadding::Wrap,
        "extend" => ShiftPadding::Extend,
        "mirror" => ShiftPadding::Mirror,
        _ => ShiftPadding::Linear,
    }
}

impl Augmenter {
    /// `{"op": name, ...options}` with PATworks' option names (any case);
    /// `Seed` is accepted and ignored here (the stream is the caller's).
    pub fn from_json(value: &Value) -> Result<Augmenter> {
        let raw = ["op", "step", "kind"]
            .iter()
            .find_map(|k| value.get_ci(k).and_then(Value::as_str))
            .unwrap_or("");
        let short = raw.strip_prefix("patworks.augmentation.").unwrap_or(raw);
        let name = AUGMENTERS
            .iter()
            .find(|n| n.eq_ignore_ascii_case(short))
            .copied()
            .ok_or_else(|| {
                Error::new(
                    "patworks:augmentation:UnknownAugmenter",
                    format!(
                        "Unknown augmenter \"{raw}\". Known: {}.",
                        AUGMENTERS.join(", ")
                    ),
                )
            })?;
        let o = Options { value, name };
        Ok(match name {
            "AddNoise" => {
                o.only(&["Distribution", "Scale"])?;
                let distribution = match o.member(
                    "Distribution",
                    "gaussian",
                    &["gaussian", "poisson", "exponential"],
                )? {
                    "poisson" => Noise::Poisson,
                    "exponential" => Noise::Exponential,
                    _ => Noise::Gaussian,
                };
                Augmenter::AddNoise {
                    distribution,
                    scale: o.nonnegative("Scale", 0.0)?,
                }
            }
            "BaselineShift" => {
                o.only(&["Scale"])?;
                Augmenter::BaselineShift {
                    scale: o.nonnegative("Scale", 0.0)?,
                }
            }
            "SpectrumScale" => {
                o.only(&["Scale"])?;
                Augmenter::SpectrumScale {
                    scale: o.nonnegative("Scale", 0.0)?,
                }
            }
            "ScatterShift" => {
                o.only(&["Order", "MultiplicativeScale", "AdditiveScale"])?;
                let order = o.integer("Order", 2.0)?;
                if order > 64.0 {
                    return Err(Error::new(
                        "patworks:augmentation:InvalidOrder",
                        "Order of ScatterShift above 64 is refused (a polynomial basis of that degree is numerically meaningless).",
                    ));
                }
                Augmenter::ScatterShift {
                    order: order as usize,
                    multiplicative_scale: o.nonnegative("MultiplicativeScale", 0.0)?,
                    additive_scale: o.nonnegative("AdditiveScale", 0.0)?,
                }
            }
            "IndexShift" => {
                o.only(&["Shift", "PaddingMode", "PadValue"])?;
                let shift = o.integer("Shift", 0.0)?;
                if shift > FLINTMAX / 2.0 {
                    return Err(bounds_error(
                        "Integer bounds must have positive exactly representable span.",
                    ));
                }
                let padding = shift_padding(o.member(
                    "PaddingMode",
                    "linear",
                    &["linear", "zeros", "constant", "wrap", "extend", "mirror"],
                )?);
                Augmenter::IndexShift {
                    shift,
                    padding,
                    pad_value: o.number("PadValue", 0.0)?,
                }
            }
            "FractionalShift" => {
                o.only(&["Shift", "MinShift", "PaddingMode", "PadValue"])?;
                let shift = o.nonnegative("Shift", 0.0)?;
                let min_shift = match o.raw("MinShift") {
                    None => None,
                    Some(Value::Array(items)) if items.is_empty() => None,
                    Some(_) => Some(o.nonnegative("MinShift", 0.0)?),
                };
                if min_shift.is_some_and(|m| m > shift) {
                    return Err(Error::new(
                        "patworks:augmentation:InvalidMinimumShift",
                        "MinShift must be empty or a scalar no greater than Shift.",
                    ));
                }
                let padding = shift_padding(o.member(
                    "PaddingMode",
                    "linear",
                    &["linear", "zeros", "constant", "extend", "mirror"],
                )?);
                Augmenter::FractionalShift {
                    shift,
                    min_shift,
                    padding,
                    pad_value: o.number("PadValue", 0.0)?,
                }
            }
            _ => {
                o.only(&["Sigma", "Mode", "PadValue", "Truncate"])?;
                let mode = match o.member(
                    "Mode",
                    "reflect",
                    &["reflect", "constant", "nearest", "mirror", "wrap"],
                )? {
                    "constant" => Boundary::Constant,
                    "nearest" => Boundary::Nearest,
                    "mirror" => Boundary::Mirror,
                    "wrap" => Boundary::Wrap,
                    _ => Boundary::Reflect,
                };
                Augmenter::GaussianBroadening {
                    sigma: o.nonnegative("Sigma", 1.0)?,
                    mode,
                    pad_value: o.number("PadValue", 0.0)?,
                    truncate: o.nonnegative("Truncate", 4.0)?,
                }
            }
        })
    }

    pub fn name(&self) -> &'static str {
        match self {
            Augmenter::AddNoise { .. } => "AddNoise",
            Augmenter::BaselineShift { .. } => "BaselineShift",
            Augmenter::SpectrumScale { .. } => "SpectrumScale",
            Augmenter::ScatterShift { .. } => "ScatterShift",
            Augmenter::IndexShift { .. } => "IndexShift",
            Augmenter::FractionalShift { .. } => "FractionalShift",
            Augmenter::GaussianBroadening { .. } => "GaussianBroadening",
        }
    }

    /// `transform`: draw new values from `stream` and return a perturbed
    /// copy of `x` (finite, nonempty). The stream advances as PATworks'.
    pub fn transform(&self, x: &Mat, stream: &mut RandomState) -> Result<Mat> {
        check_matrix(x)?;
        let (n, p) = (x.rows, x.cols);
        let mut out = x.clone();
        match *self {
            Augmenter::AddNoise {
                distribution,
                scale,
            } => {
                // Column-major draws, as MATLAB fills size(X).
                let noise = match distribution {
                    Noise::Gaussian => stream.normal(0.0, scale, n * p)?,
                    Noise::Exponential => stream
                        .exponential(scale, n * p)?
                        .into_iter()
                        .map(|e| e - scale)
                        .collect(),
                    Noise::Poisson => {
                        let rates: Vec<f64> = (0..n * p).map(|k| x.get(k % n, k / n)).collect();
                        if rates.iter().any(|&r| r < 0.0) {
                            return Err(Error::new(
                                "MATLAB:validators:mustBeNonnegative",
                                "Poisson noise needs nonnegative spectra (each value is a rate).",
                            ));
                        }
                        let counts = stream.poisson(&rates)?;
                        counts
                            .iter()
                            .zip(&rates)
                            .map(|(c, r)| (c - r) * scale)
                            .collect()
                    }
                };
                for (k, e) in noise.iter().enumerate() {
                    out.data[(k % n) * p + k / n] += e;
                }
            }
            Augmenter::BaselineShift { scale } => {
                let offsets = stream.uniform(0.0, scale, n)?;
                for (i, offset) in offsets.iter().enumerate() {
                    out.row_mut(i).iter_mut().for_each(|v| *v += offset);
                }
            }
            Augmenter::SpectrumScale { scale } => {
                let multipliers = stream.uniform(1.0 - scale, 1.0 + scale, n)?;
                for (i, m) in multipliers.iter().enumerate() {
                    out.row_mut(i).iter_mut().for_each(|v| *v *= m);
                }
            }
            Augmenter::ScatterShift {
                order,
                multiplicative_scale,
                additive_scale,
            } => {
                let basis = scatter_basis(p, order);
                let multipliers =
                    stream.uniform(1.0 - multiplicative_scale, 1.0 + multiplicative_scale, n)?;
                let coefficients =
                    stream.uniform(-additive_scale, additive_scale, n * (order + 1))?;
                for i in 0..n {
                    for j in 0..p {
                        let mut added = 0.0;
                        for d in 0..=order {
                            added += coefficients[d * n + i] * basis[j * (order + 1) + d];
                        }
                        out.data[i * p + j] = multipliers[i] * x.get(i, j) + added;
                    }
                }
            }
            Augmenter::IndexShift {
                shift,
                padding,
                pad_value,
            } => {
                for i in 0..n {
                    let s = stream.randint(-shift, shift + 1.0, 1)?[0];
                    let row = index_shift_row(x.row(i), s as i64, padding, pad_value)?;
                    out.row_mut(i).copy_from_slice(&row);
                }
            }
            Augmenter::FractionalShift {
                shift,
                min_shift,
                padding,
                pad_value,
            } => {
                // fractional_shift_row refuses fewer than two variables
                // after the row's shift is drawn, as PATworks'.
                for i in 0..n {
                    let s = match min_shift {
                        None => stream.uniform(-shift, shift, 1)?[0],
                        Some(minimum) => {
                            let magnitude = stream.uniform(minimum, shift, 1)?[0];
                            let direction = stream.choice(&[-1.0, 1.0], 1)?[0];
                            direction * magnitude
                        }
                    };
                    let row = fractional_shift_row(x.row(i), s, padding, pad_value)?;
                    out.row_mut(i).copy_from_slice(&row);
                }
            }
            Augmenter::GaussianBroadening {
                sigma,
                mode,
                pad_value,
                truncate,
            } => {
                // Refused before any draw: the widest kernel Sigma allows
                // (a drawn width is below Sigma) over every value.
                let widest = (truncate * sigma + 0.5).floor();
                let work = n as f64 * p as f64 * (2.0 * widest + 1.0);
                if work > MAX_BROADENING_WORK {
                    return Err(Error::new(
                        "patworks:augmentation:TooLarge",
                        format!("GaussianBroadening of {n} x {p} values with kernels up to radius floor(Truncate*Sigma + 0.5) = {widest} takes up to {work:e} multiply-adds, above this port's {MAX_BROADENING_WORK:e} (lower Sigma or Truncate, or transform fewer rows at a time)."),
                    ));
                }
                for i in 0..n {
                    let s = stream.uniform(0.0, sigma, 1)?[0];
                    if s == 0.0 {
                        continue;
                    }
                    let row = broaden_row(x.row(i), s, truncate, mode, pad_value)?;
                    out.row_mut(i).copy_from_slice(&row);
                }
            }
        }
        Ok(out)
    }
}

/// `patworks.internal.matrix`: finite and nonempty.
pub fn check_matrix(x: &Mat) -> Result<()> {
    if x.rows == 0 || x.cols == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Spectra must not be empty.",
        ));
    }
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Spectra must be finite (no NaN or Inf).",
        ));
    }
    Ok(())
}

/// MATLAB `linspace(-1, 1, p)` (`-1` for one variable).
fn linspace_pm1(p: usize) -> Vec<f64> {
    if p == 1 {
        return vec![-1.0];
    }
    let n1 = (p - 1) as f64;
    let mut out: Vec<f64> = (0..p).map(|k| -1.0 + k as f64 * (2.0 / n1)).collect();
    out[0] = -1.0;
    out[p - 1] = 1.0;
    out
}

/// `ScatterShift`'s PolynomialBasis, `positions.^(0:Order)`, p x (Order+1)
/// row-major.
pub fn scatter_basis(p: usize, order: usize) -> Vec<f64> {
    let positions = linspace_pm1(p);
    let mut basis = Vec::with_capacity(p * (order + 1));
    for t in positions {
        for d in 0..=order {
            basis.push(match d {
                0 => 1.0,
                1 => t,
                _ => t.powf(d as f64),
            });
        }
    }
    basis
}

/// `regressionLine`: the least-squares line through `points` at positions
/// 0.. evaluated at `positions`.
fn regression_line(points: &[f64], positions: &[f64]) -> Result<Vec<f64>> {
    let count = points.len();
    if count < 2 {
        return Err(Error::new(
            "patworks:augmentation:TooFewFeatures",
            "Endpoint regression requires at least two spectral variables.",
        ));
    }
    let cmean = (0..count).map(|k| k as f64).sum::<f64>() / count as f64;
    let imean = points.iter().sum::<f64>() / count as f64;
    let mut num = 0.0;
    let mut den = 0.0;
    for (k, &v) in points.iter().enumerate() {
        let c = k as f64 - cmean;
        num += c * (v - imean);
        den += c * c;
    }
    let slope = num / den;
    let intercept = imean - slope * cmean;
    Ok(positions.iter().map(|&q| slope * q + intercept).collect())
}

/// `indexShiftRow`: shift by whole variables (positive towards higher
/// variable numbers) and pad the vacated end.
pub fn index_shift_row(
    spectrum: &[f64],
    shift: i64,
    padding: ShiftPadding,
    pad_value: f64,
) -> Result<Vec<f64>> {
    let count = spectrum.len();
    if shift == 0 {
        return Ok(spectrum.to_vec());
    }
    if padding == ShiftPadding::Wrap {
        let c = count as i64;
        let s = shift.rem_euclid(c) as usize;
        return Ok((0..count)
            .map(|j| spectrum[(j + count - s) % count])
            .collect());
    }
    let mut out = vec![0.0; count];
    let pad = shift.unsigned_abs() as usize;
    if shift > 0 {
        if pad < count {
            out[pad..].copy_from_slice(&spectrum[..count - pad]);
        }
    } else if pad < count {
        out[..count - pad].copy_from_slice(&spectrum[pad..]);
    }
    let extent = pad.min(count);
    match padding {
        ShiftPadding::Zeros | ShiftPadding::Wrap => {}
        ShiftPadding::Constant => {
            if shift > 0 {
                out[..extent].iter_mut().for_each(|v| *v = pad_value);
            } else {
                out[count - extent..]
                    .iter_mut()
                    .for_each(|v| *v = pad_value);
            }
        }
        ShiftPadding::Extend => {
            if shift > 0 {
                out[..extent].iter_mut().for_each(|v| *v = spectrum[0]);
            } else {
                out[count - extent..]
                    .iter_mut()
                    .for_each(|v| *v = spectrum[count - 1]);
            }
        }
        ShiftPadding::Mirror => {
            if shift < 0 && pad >= count {
                return Err(Error::new(
                    "patworks:augmentation:InvalidMirrorShift",
                    "The upstream mirror rule cannot assign this shift to the spectrum.",
                ));
            }
            if shift > 0 {
                for k in 0..extent {
                    out[k] = spectrum[extent - 1 - k];
                }
            } else {
                // reversed = fliplr(spectrum(1:end-1)); its first pad values.
                for k in 0..pad {
                    out[count - pad + k] = spectrum[count - 2 - k];
                }
            }
        }
        ShiftPadding::Linear => {
            if pad > count {
                return Err(Error::new(
                    "patworks:augmentation:ShiftTooLarge",
                    "The upstream linear rule cannot assign a shift longer than the spectrum.",
                ));
            }
            let fitting = (pad + 1).max(2).min(count);
            if shift > 0 {
                let positions: Vec<f64> = (0..pad).map(|k| k as f64 - pad as f64).collect();
                let values = regression_line(&spectrum[..fitting], &positions)?;
                out[..pad].copy_from_slice(&values);
            } else {
                let positions: Vec<f64> = (0..pad).map(|k| (fitting + k) as f64).collect();
                let values = regression_line(&spectrum[count - fitting..], &positions)?;
                out[count - pad..].copy_from_slice(&values);
            }
        }
    }
    Ok(out)
}

/// `fractionalShiftRow`: output variable k takes the not-a-knot spline value
/// at k - shift; positions outside the spectrum are padded.
pub fn fractional_shift_row(
    spectrum: &[f64],
    shift: f64,
    padding: ShiftPadding,
    pad_value: f64,
) -> Result<Vec<f64>> {
    let count = spectrum.len();
    if count < 2 {
        return Err(Error::new(
            "patworks:augmentation:TooFewFeatures",
            "FractionalShift requires at least two spectral variables.",
        ));
    }
    let knots: Vec<f64> = (0..count).map(|k| k as f64).collect();
    let positions: Vec<f64> = knots.iter().map(|k| k - shift).collect();
    let mut out = spline_at(&knots, spectrum, &positions);
    let last = (count - 1) as f64;
    let left: Vec<bool> = positions.iter().map(|&q| q < 0.0).collect();
    let right: Vec<bool> = positions.iter().map(|&q| q > last).collect();
    match padding {
        ShiftPadding::Zeros | ShiftPadding::Constant => {
            let v = if padding == ShiftPadding::Zeros {
                0.0
            } else {
                pad_value
            };
            for k in 0..count {
                if left[k] || right[k] {
                    out[k] = v;
                }
            }
        }
        ShiftPadding::Extend => {
            for k in 0..count {
                if left[k] {
                    out[k] = spectrum[0];
                } else if right[k] {
                    out[k] = spectrum[count - 1];
                }
            }
        }
        ShiftPadding::Mirror => {
            let outside: Vec<usize> = (0..count).filter(|&k| left[k] || right[k]).collect();
            if !outside.is_empty() {
                let period = 2.0 * last;
                let folded: Vec<f64> = outside
                    .iter()
                    .map(|&k| {
                        // MATLAB mod: result has the sign of the divisor.
                        let q = positions[k];
                        let mut f = q - (q / period).floor() * period;
                        if f > last {
                            f = period - f;
                        }
                        f
                    })
                    .collect();
                let values = spline_at(&knots, spectrum, &folded);
                for (&k, v) in outside.iter().zip(values) {
                    out[k] = v;
                }
            }
        }
        ShiftPadding::Linear | ShiftPadding::Wrap => {
            let fitting = count.min(5);
            let lefts: Vec<usize> = (0..count).filter(|&k| left[k]).collect();
            if !lefts.is_empty() {
                let q: Vec<f64> = lefts.iter().map(|&k| positions[k]).collect();
                let values = regression_line(&spectrum[..fitting], &q)?;
                for (&k, v) in lefts.iter().zip(values) {
                    out[k] = v;
                }
            }
            let rights: Vec<usize> = (0..count).filter(|&k| right[k]).collect();
            if !rights.is_empty() {
                let q: Vec<f64> = rights
                    .iter()
                    .map(|&k| positions[k] - (count - fitting) as f64)
                    .collect();
                let values = regression_line(&spectrum[count - fitting..], &q)?;
                for (&k, v) in rights.iter().zip(values) {
                    out[k] = v;
                }
            }
        }
    }
    Ok(out)
}

/// `padRows` for one row (scipy.ndimage modes; constant pads zeros).
fn pad_row(row: &[f64], width: usize, mode: Boundary) -> Vec<f64> {
    let n = row.len() as i64;
    let w = width as i64;
    (-w..n + w)
        .map(|position| {
            let index = match mode {
                Boundary::Nearest => position.clamp(0, n - 1),
                Boundary::Constant => {
                    if (0..n).contains(&position) {
                        position
                    } else {
                        return 0.0;
                    }
                }
                Boundary::Wrap => position.rem_euclid(n),
                Boundary::Reflect => {
                    let folded = position.rem_euclid(2 * n);
                    folded.min(2 * n - 1 - folded)
                }
                Boundary::Mirror => {
                    if n == 1 {
                        0
                    } else {
                        let period = 2 * (n - 1);
                        let folded = position.rem_euclid(period);
                        folded.min(period - folded)
                    }
                }
            };
            row[index as usize]
        })
        .collect()
}

/// One row of `GaussianBroadening` with width `sigma`: a normalised
/// Gaussian kernel of radius `floor(Truncate * sigma + 0.5)`.
fn broaden_row(
    row: &[f64],
    sigma: f64,
    truncate: f64,
    mode: Boundary,
    pad_value: f64,
) -> Result<Vec<f64>> {
    let radius = (truncate * sigma + 0.5).floor();
    if radius > MAX_RADIUS {
        return Err(Error::new(
            "patworks:augmentation:TooLarge",
            format!("GaussianBroadening's kernel radius floor(Truncate*sigma + 0.5) = {radius} exceeds {MAX_RADIUS} points (lower Sigma or Truncate)."),
        ));
    }
    let radius = radius as usize;
    let mut kernel: Vec<f64> = (0..=2 * radius)
        .map(|k| {
            let t = k as f64 - radius as f64;
            ((-0.5 / (sigma * sigma)) * (t * t)).exp()
        })
        .collect();
    let total: f64 = kernel.iter().sum();
    kernel.iter_mut().for_each(|v| *v /= total);
    let mut padded = pad_row(row, radius, mode);
    if mode == Boundary::Constant && radius > 0 {
        let len = padded.len();
        padded[..radius].iter_mut().for_each(|v| *v = pad_value);
        padded[len - radius..]
            .iter_mut()
            .for_each(|v| *v = pad_value);
    }
    // conv2(padded, kernel, 'valid'): out(i) = sum_k padded(i + k) kernel(end - k).
    let width = 2 * radius + 1;
    Ok((0..row.len())
        .map(|i| {
            let mut s = 0.0;
            for k in 0..width {
                s += padded[i + k] * kernel[width - 1 - k];
            }
            s
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uniform_is_matlab_rand() {
        let mut s = RandomState::new(0);
        let u = s.uniform(0.0, 1.0, 2).unwrap();
        assert_eq!(u[0], 0.8147236863931789);
        assert_eq!(
            RandomState::new(1).uniform(0.0, 1.0, 1).unwrap()[0],
            0.417022004702574
        );
    }

    #[test]
    fn words_round_trip_with_a_spare_normal() {
        let mut s = RandomState::new(17);
        s.normal(0.0, 1.0, 3).unwrap();
        let saved = s.words();
        assert_eq!(saved.len(), RandomState::WORDS);
        let a = s.normal(0.0, 1.0, 4).unwrap();
        let mut t = RandomState::from_words(&saved).unwrap();
        assert_eq!(t.normal(0.0, 1.0, 4).unwrap(), a);
    }

    #[test]
    fn singleton_integer_ranges_and_zero_rates_draw_nothing() {
        let mut s = RandomState::new(1);
        let before = s.words();
        assert_eq!(s.randint(5.0, 6.0, 6).unwrap(), vec![5.0; 6]);
        assert_eq!(s.poisson(&[0.0; 6]).unwrap(), vec![0.0; 6]);
        assert_eq!(s.words(), before);
    }

    /// The stream after a failed transform holds every draw made before the
    /// error (PATworks' stream is a handle): one rand per row drawn.
    #[test]
    fn a_failing_row_keeps_the_draws_before_it() {
        let one = Mat::new(2, 1, vec![1.0, 2.0]).unwrap();
        let fractional = Augmenter::from_json(
            &Value::parse(r#"{"op": "FractionalShift", "Shift": 1, "Seed": 1}"#).unwrap(),
        )
        .unwrap();
        let mut s = RandomState::new(1);
        let error = fractional.transform(&one, &mut s).unwrap_err();
        assert_eq!(error.id, "patworks:augmentation:TooFewFeatures");
        let mut t = RandomState::new(1);
        t.uniform(0.0, 1.0, 1).unwrap();
        assert_eq!(
            s.words(),
            t.words(),
            "FractionalShift draws row 1's shift before refusing it"
        );
        // IndexShift, mirror padding, 2 variables: the first row whose shift is
        // -2 or lower is refused after its draw.
        let x = Mat::new(10, 2, (0..20).map(f64::from).collect()).unwrap();
        let index = Augmenter::from_json(
            &Value::parse(r#"{"op": "IndexShift", "Shift": 3, "PaddingMode": "mirror"}"#).unwrap(),
        )
        .unwrap();
        let shifts = RandomState::new(5).randint(-3.0, 4.0, 10).unwrap();
        let failing = shifts
            .iter()
            .position(|&v| v <= -2.0)
            .expect("seed 5 draws a shift of -2 or lower");
        let mut s = RandomState::new(5);
        let error = index.transform(&x, &mut s).unwrap_err();
        assert_eq!(error.id, "patworks:augmentation:InvalidMirrorShift");
        let mut t = RandomState::new(5);
        t.randint(-3.0, 4.0, failing + 1).unwrap();
        assert_eq!(s.words(), t.words());
    }

    #[test]
    fn gaussian_broadening_bounds_the_work_before_drawing() {
        let x = Mat::new(100, 1000, vec![1.0; 100_000]).unwrap();
        // 100 x 1000 x (2 * floor(4 * 2500 + 0.5) + 1) = 2.0001e9 > 2e9.
        let wide = Augmenter::from_json(
            &Value::parse(r#"{"op": "GaussianBroadening", "Sigma": 2500}"#).unwrap(),
        )
        .unwrap();
        let mut s = RandomState::new(3);
        let before = s.words();
        let error = wide.transform(&x, &mut s).unwrap_err();
        assert_eq!(error.id, "patworks:augmentation:TooLarge");
        assert_eq!(s.words(), before, "refused before any draw");
        // The same kernels on one row (2e7 multiply-adds) run.
        let row = Mat::new(1, 1000, vec![1.0; 1000]).unwrap();
        assert!(wide.transform(&row, &mut RandomState::new(3)).is_ok());
    }

    #[test]
    fn index_shift_padding_rules() {
        let x = [1.0, 2.0, 3.0, 4.0, 5.0];
        assert_eq!(
            index_shift_row(&x, 2, ShiftPadding::Zeros, 0.0).unwrap(),
            [0.0, 0.0, 1.0, 2.0, 3.0]
        );
        assert_eq!(
            index_shift_row(&x, -2, ShiftPadding::Extend, 0.0).unwrap(),
            [3.0, 4.0, 5.0, 5.0, 5.0]
        );
        assert_eq!(
            index_shift_row(&x, 2, ShiftPadding::Mirror, 0.0).unwrap(),
            [2.0, 1.0, 1.0, 2.0, 3.0]
        );
        assert_eq!(
            index_shift_row(&x, -2, ShiftPadding::Mirror, 0.0).unwrap(),
            [3.0, 4.0, 5.0, 4.0, 3.0]
        );
        assert_eq!(
            index_shift_row(&x, 1, ShiftPadding::Wrap, 0.0).unwrap(),
            [5.0, 1.0, 2.0, 3.0, 4.0]
        );
        // A line stays a line.
        let line = index_shift_row(&x, 2, ShiftPadding::Linear, 0.0).unwrap();
        for (a, b) in line.iter().zip([-1.0, 0.0, 1.0, 2.0, 3.0]) {
            assert!((a - b).abs() < 1e-12);
        }
    }

    #[test]
    fn fractional_shift_of_a_line_is_a_line() {
        let x: Vec<f64> = (0..9).map(|k| 2.0 + 0.5 * k as f64).collect();
        let y = fractional_shift_row(&x, 1.25, ShiftPadding::Linear, 0.0).unwrap();
        for (k, v) in y.iter().enumerate() {
            assert!((v - (2.0 + 0.5 * (k as f64 - 1.25))).abs() < 1e-12);
        }
    }
}
