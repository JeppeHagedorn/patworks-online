//! `patworks.regression.bayesianCLS`: how much of each pure spectrum is in a
//! spectrum, with an interval for every amount, by Markov chain Monte Carlo.
//!
//! For one spectrum x of P channels, S the K pure spectra, a polynomial of the
//! channel number taken out of both first (`baseline_order`):
//!
//! ```text
//! x = c S + noise,  noise ~ N(0, sigma^2) on every channel
//! sigma^2 ~ scaled inverse chi-square (2, s0^2)
//! c on the simplex, Dirichlet(alpha); or c >= 0, or free, flat
//! ```
//!
//! s0^2 is the residual variance at the point estimate (the chains start
//! there too). With sigma^2 integrated out (Gelman et al. 2013, ch. 14)
//!
//! ```text
//! log p(c | x) = -(P + 2)/2 log(2 s0^2 + |x - c S|^2) + sum (alpha - 1) log c
//! ```
//!
//! `prior_precision` l adds `l |c|^2` to the residual: the prior `c | sigma ~
//! N(0, sigma^2 / l)`, whose K dimensions count in the exponent, but on the
//! simplex, where that does not hold, only the residual changes.
//!
//! - unconstrained: a multivariate t distribution, drawn from directly;
//! - nonnegative: random-walk Metropolis, a proposal with a negative amount is
//!   rejected;
//! - simplex: random-walk Metropolis on the K - 1 logs of the amounts over the
//!   last one, with the Jacobian of that map.
//!
//! The proposals have the shape of the Gaussian approximation at the start,
//! 2.38 / sqrt(dim) times its size, which the warm-up changes every 50 steps.
//! The arithmetic is that of PATworks, with two exceptions:
//!
//! - Random numbers. PATworks gives chain c of spectrum i substream
//!   `(i - 1) num_chains + c` of `mrg32k3a`. Here it is a Mersenne Twister
//!   started from that number and the seed ([`Mt19937::init_by_array`]), with
//!   normal numbers by the polar method, so other draws than MATLAB's; a
//!   spectrum's result does not depend on those after it either way. A
//!   chi-square is drawn as a gamma (Marsaglia and Tsang 2000), not as the sum
//!   of P + 2 squared normals: the same distribution, some hundred times
//!   faster on whole spectra. All as NumPy's `RandomState([seed, number])`.
//! - No limit depends on the units. The smallest residual counted is 1e-15 of
//!   `|x|^2`, also where that is below 1 and PATworks takes 1e-15 itself, more
//!   than the noise of spectra of small numbers (second derivatives). Amounts
//!   of at least zero start at 1e-6 of the amount that would make the whole
//!   spectrum, where PATworks starts at 1e-6: far too much for mol/L and molar
//!   absorptivities, and as s0^2 is taken there, all noise came out too large.
//!   The ridge that keeps the start solvable is 1e-10 of the squares of the
//!   pure spectra, never of `eps`.
//!
//! A pure spectrum that is zero, or that the baseline takes out whole, says
//! nothing about its amount: refused, but on the simplex, where the others do.

use crate::augment::RandomState;
use crate::error::{Error, Result};
use crate::lstsq::Qr;
use crate::matrix::{dot, Mat};
use crate::mt19937::Mt19937;
use crate::regressors::linalg::{a_v, cholesky_upper, solve_r, solve_rt, sym_eig};
use crate::sort::{order_by_f64_keys, sort_f64};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Constraint {
    /// Not negative, and they sum to one.
    Simplex,
    Nonnegative,
    Unconstrained,
}

#[derive(Clone, Debug, PartialEq)]
pub struct BayesOptions {
    pub constraint: Constraint,
    /// Order of the polynomial taken out of the spectra; -1 for none.
    pub baseline_order: i32,
    /// Level of the credible intervals.
    pub confidence: f64,
    pub num_draws: usize,
    pub num_warmup: usize,
    pub num_chains: usize,
    /// Dirichlet prior on the simplex: one number, or one for each component.
    pub prior_alpha: Vec<f64>,
    pub prior_precision: f64,
    pub keep_draws: bool,
    pub seed: u32,
}

impl Default for BayesOptions {
    fn default() -> Self {
        BayesOptions {
            constraint: Constraint::Simplex,
            baseline_order: -1,
            confidence: 0.95,
            num_draws: 1000,
            num_warmup: 400,
            num_chains: 4,
            prior_alpha: vec![1.0],
            prior_precision: 0.0,
            keep_draws: false,
            seed: 2300,
        }
    }
}

/// The posterior of one spectrum; a number for each component, unless said otherwise.
#[derive(Clone, Debug)]
pub struct Posterior {
    pub mean: Vec<f64>,
    pub median: Vec<f64>,
    pub sd: Vec<f64>,
    pub lower: Vec<f64>,
    pub upper: Vec<f64>,
    /// The draw with the largest density where the chain walks; unconstrained:
    /// the most probable amounts. On the simplex that density, of the logs of
    /// the amounts over the last one, is zero at the edge, so a component that
    /// is absent has a small amount here, where the most probable one is 0.
    pub map: Vec<f64>,
    /// K x K, by rows.
    pub correlation: Vec<f64>,
    /// Posterior mean of the noise SD of a channel.
    pub noise: f64,
    pub convergence: Convergence,
    /// Accepted share of the proposals after the warm-up; 1 where every draw is one.
    pub acceptance: f64,
    /// The residual at the start is below what the arithmetic tells from none.
    pub no_residual: bool,
    /// The pure spectra depend on each other, on the simplex with the sum known:
    /// some amounts are not known apart.
    pub dependent: bool,
    /// (num_draws num_chains) x K, chain after chain; empty unless kept.
    pub draws: Vec<f64>,
}

/// `patworks.internal.mcmcDiagnostics`, one number for each parameter.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Convergence {
    /// Effective sample size.
    pub ess: Vec<f64>,
    /// Potential scale reduction of the chains cut in halves; near 1 when settled.
    pub split_r_hat: Vec<f64>,
    /// Monte Carlo standard error of the mean.
    pub mcse: Vec<f64>,
}

/// Most numbers that one call may keep in memory (400 MB).
const MOST: f64 = 5e7;

fn refuse<T>(id: &'static str, message: String) -> Result<T> {
    Err(Error::new(id, message))
}

/// The amounts of `pure` (one spectrum for each component) in every spectrum of `x`.
pub fn bayesian_cls(x: &Mat, pure: &Mat, options: &BayesOptions) -> Result<Vec<Posterior>> {
    let o = options;
    let (n, p, k) = (x.rows, x.cols, pure.rows);
    if !(-1..=4).contains(&o.baseline_order)
        || !(o.confidence > 0.0 && o.confidence < 1.0)
        || o.num_draws < 50
        || o.num_chains < 1
        || !(o.prior_precision >= 0.0 && o.prior_precision.is_finite())
        || !o.prior_alpha.iter().all(|a| *a > 0.0 && a.is_finite())
    {
        return refuse(
            "patworks:regression:InvalidHyperparameter",
            "BaselineOrder must be a whole number from -1 to 4, Confidence between 0 and 1, NumDraws at least 50, NumChains at least 1, PriorPrecision at least 0 and PriorAlpha positive.".into(),
        );
    }
    if n == 0 || k == 0 || !x.is_finite() || !pure.is_finite() {
        return refuse(
            "MATLAB:validators:mustBeFinite",
            "Spectra and pure spectra must be finite, one at least of each.".into(),
        );
    }
    if pure.cols != p {
        return refuse(
            "patworks:regression:FeatureMismatch",
            format!(
                "The spectra have {p} channels, the pure spectra {}: they need the same.",
                pure.cols
            ),
        );
    }
    let baseline = (o.baseline_order + 1) as usize;
    let channels = p.saturating_sub(baseline);
    if channels <= k {
        return refuse(
            "patworks:regression:InsufficientChannels",
            format!(
                "{k} components need more than {k} channels{}; got {channels}.",
                if baseline > 0 {
                    format!(" beside the {baseline} that the baseline takes")
                } else {
                    String::new()
                }
            ),
        );
    }
    let alpha = match o.prior_alpha.len() {
        1 => vec![o.prior_alpha[0]; k],
        count if count == k => o.prior_alpha.clone(),
        count => {
            return refuse(
                "patworks:regression:PriorDimension",
                format!(
                "PriorAlpha needs one number, or one for each of the {k} components; got {count}."
            ),
            )
        }
    };
    let total = o.num_draws as f64 * o.num_chains as f64;
    let kept = total * k as f64 * if o.keep_draws { n as f64 } else { 1.0 };
    if kept > MOST {
        return refuse("patworks:regression:TooManyDraws", format!("{total} draws of {k} components{} are {:.1} GB: {}ask for fewer NumDraws or NumChains.", if o.keep_draws { format!(" for {n} spectra") } else { String::new() }, kept * 8e-9, if o.keep_draws { "leave KeepDraws out, take fewer spectra at once, or " } else { "" }));
    }

    let basis = (baseline > 0).then(|| {
        let at = |j: usize| {
            if p > 1 {
                2.0 * j as f64 / (p - 1) as f64 - 1.0
            } else {
                1.0
            }
        };
        let powers: Vec<Vec<f64>> = (0..baseline as i32)
            .map(|d| (0..p).map(|j| at(j).powi(d)).collect())
            .collect();
        Qr::new(&powers).q_columns()
    });
    let without = |row: &[f64]| -> Vec<f64> {
        let mut out = row.to_vec();
        for q in basis.iter().flatten() {
            let along = dot(row, q);
            out.iter_mut().zip(q).for_each(|(v, q)| *v -= along * q);
        }
        out
    };
    let mut spectra: Vec<Vec<f64>> = (0..k).map(|i| without(pure.row(i))).collect();
    // What the baseline leaves of its own polynomials is rounding.
    let nothing: Vec<usize> = (0..k)
        .filter(|i| dot(&spectra[*i], &spectra[*i]) <= 1e-24 * dot(pure.row(*i), pure.row(*i)))
        .collect();
    nothing.iter().for_each(|i| spectra[*i].fill(0.0));
    let sum_known = o.constraint == Constraint::Simplex || o.prior_precision > 0.0;
    if nothing.len() == k || !nothing.is_empty() && !sum_known {
        return refuse("patworks:regression:NoSignal", format!("Pure spectrum {} is zero on every channel{}: the spectra say nothing about its amount.", nothing[0] + 1, if baseline > 0 { " once the baseline is taken out" } else { "" }));
    }
    let mut g = Mat::zeros(k, k);
    for i in 0..k {
        for j in 0..=i {
            let v = dot(&spectra[i], &spectra[j]);
            (g.data[i * k + j], g.data[j * k + i]) = (v, v);
        }
    }
    let model = Model {
        g,
        alpha,
        channels,
        options: o,
    };
    (0..n)
        .map(|i| {
            let row = without(x.row(i));
            let h: Vec<f64> = spectra.iter().map(|s| dot(&row, s)).collect();
            let square = dot(&row, &row);
            if !(square.is_finite() && model.g.is_finite() && h.iter().all(|v| v.is_finite())) {
                return refuse("patworks:regression:NumericalRange", format!("The squares of spectrum {} or of the pure spectra exceed the range of numbers; rescale both alike.", i + 1));
            }
            model.posterior(i, &h, square)
        })
        .collect()
}

/// What all spectra share.
struct Model<'a> {
    /// The products of the pure spectra.
    g: Mat,
    alpha: Vec<f64>,
    /// P, less the numbers of the baseline.
    channels: usize,
    options: &'a BayesOptions,
}

/// The posterior of the amounts of one spectrum.
struct Target<'a> {
    /// The products of the pure spectra, with the prior precision, and theirs with the spectrum.
    g: &'a Mat,
    h: &'a [f64],
    square: f64,
    /// `2 s0^2`.
    prior: f64,
    s0: f64,
    /// Degrees of freedom of the noise variance given the amounts.
    freedom: f64,
    /// Weights of the logs of the amounts, on the simplex.
    alpha: Option<&'a [f64]>,
}

/// `c' G c`.
fn quadratic(g: &Mat, c: &[f64]) -> f64 {
    c.iter()
        .enumerate()
        .map(|(i, v)| v * dot(g.row(i), c))
        .sum()
}

impl Target<'_> {
    fn residual(&self, c: &[f64]) -> f64 {
        (self.square - 2.0 * dot(self.h, c) + quadratic(self.g, c)).max(0.0)
    }

    fn log(&self, c: &[f64]) -> f64 {
        let noise = -0.5 * self.freedom * (self.prior + self.residual(c)).ln();
        let logs = |alpha: &[f64]| -> f64 {
            alpha
                .iter()
                .zip(c)
                .map(|(a, c)| a * c.max(f64::MIN_POSITIVE).ln())
                .sum()
        };
        noise + self.alpha.map_or(0.0, logs)
    }
}

/// The draws of all chains, what is known of them together, and what the sampler says.
struct Sample {
    /// chain x draw x component
    chains: Vec<f64>,
    acceptance: f64,
    map: Vec<f64>,
    noise: f64,
}

impl Model<'_> {
    fn posterior(&self, spectrum: usize, h: &[f64], square: f64) -> Result<Posterior> {
        let o = self.options;
        let k = h.len();
        let total = o.num_draws * o.num_chains;
        if o.constraint == Constraint::Simplex && k == 1 {
            // Nothing is unknown but the noise.
            let residual = (square - 2.0 * h[0] + self.g.data[0]).max(0.0);
            let one = || vec![1.0];
            return Ok(Posterior {
                mean: one(),
                median: one(),
                sd: vec![0.0],
                lower: one(),
                upper: one(),
                map: one(),
                correlation: one(),
                noise: (residual / self.channels.saturating_sub(2).max(1) as f64).sqrt(),
                convergence: Convergence {
                    ess: vec![total as f64],
                    split_r_hat: one(),
                    mcse: vec![0.0],
                },
                acceptance: 1.0,
                no_residual: residual <= 1e-15 * square,
                dependent: false,
                draws: if o.keep_draws {
                    vec![1.0; total]
                } else {
                    Vec::new()
                },
            });
        }
        let mut g = self.g.clone();
        (0..k).for_each(|i| g.data[i * k + i] += o.prior_precision);
        let largest = (0..k).map(|i| g.data[i * k + i]).fold(0.0, f64::max);
        let small = 1e-6 * (square / largest).sqrt();
        let start = start(&g, h, o.constraint, small);
        let dependent = dependent(&g, o.constraint == Constraint::Simplex);
        let conjugate = o.prior_precision > 0.0 && o.constraint != Constraint::Simplex;
        let prior_dims = if conjugate { k } else { 0 };
        let of = if conjugate { &self.g } else { &g };
        let residual = |c: &[f64]| square - 2.0 * dot(h, c) + quadratic(of, c);
        let found = residual(&start);
        let least = 1e-15 * if square > 0.0 { square } else { 1.0 };
        let s0 = found.max(least) / (self.channels - k) as f64;
        let target = Target {
            g: &g,
            h,
            square,
            prior: 2.0 * s0,
            s0,
            freedom: (self.channels + 2 + prior_dims) as f64,
            alpha: (o.constraint == Constraint::Simplex).then_some(&self.alpha),
        };
        let stream = |chain: usize| {
            stream(
                o.seed,
                spectrum as u64 * o.num_chains as u64 + chain as u64 + 1,
            )
        };
        let sample = if o.constraint == Constraint::Unconstrained {
            // The amounts are integrated out of the variance's degrees of freedom too.
            let freedom = (self.channels - k + 2 + prior_dims).max(3) as f64;
            unconstrained(&target, freedom, o, stream)?
        } else {
            constrained(&target, &start, o, stream)
        };
        // (An amount that only starts above zero is none.)
        let positive = o.constraint == Constraint::Nonnegative;
        let bare = |v: &f64| if positive && *v <= small { 0.0 } else { *v };
        let bare: Vec<f64> = start.iter().map(bare).collect();
        Ok(summary(sample, o, k, residual(&bare) <= least, dependent))
    }
}

/// `computeConstrainedInit`: least squares, then the nearest allowed amounts;
/// `least`: the smallest where they cannot be negative.
fn start(g: &Mat, h: &[f64], constraint: Constraint, least: f64) -> Vec<f64> {
    let k = h.len();
    let trace: f64 = (0..k).map(|i| g.data[i * k + i]).sum();
    let mut ridge = g.clone();
    (0..k).for_each(|i| ridge.data[i * k + i] += 1e-10 * trace / k as f64);
    let mut c = match cholesky_upper(&ridge) {
        Some(r) => solve_r(&r, &solve_rt(&r, h)),
        None => vec![0.0; k], // (rounding alone; the ridge makes it positive definite)
    };
    match constraint {
        Constraint::Unconstrained => {}
        Constraint::Nonnegative => c.iter_mut().for_each(|v| *v = v.max(least)),
        Constraint::Simplex => {
            // The Euclidean projection on the simplex.
            let order = order_by_f64_keys(&c);
            let mut sum = 0.0;
            let mut shift = 0.0;
            for (count, i) in order.iter().rev().enumerate() {
                sum += c[*i];
                let level = (sum - 1.0) / (count + 1) as f64;
                if c[*i] - level > 0.0 {
                    shift = level;
                }
            }
            c.iter_mut().for_each(|v| *v = (*v - shift).max(0.0));
            let sum: f64 = c.iter().sum();
            c.iter_mut()
                .for_each(|v| *v = if sum > 0.0 { *v / sum } else { 1.0 / k as f64 });
        }
    }
    c
}

/// The random numbers of chain `number` (from 1, over all spectra) under `seed`.
fn stream(seed: u32, number: u64) -> RandomState {
    let mut words = Mt19937::init_by_array(&[seed, number as u32]).state_words();
    words.extend([0, 0, 0]); // no normal number held back
    RandomState::from_words(&words).expect("the words of a stream")
}

/// A chi-square of `freedom >= 2` degrees: twice a gamma, by Marsaglia and
/// Tsang (2000), as NumPy's `RandomState.chisquare`.
fn chi_square(stream: &mut RandomState, freedom: f64) -> f64 {
    let b = freedom / 2.0 - 1.0 / 3.0;
    let c = 1.0 / (9.0 * b).sqrt();
    loop {
        let x = stream.standard_normal();
        let root = 1.0 + c * x;
        if root <= 0.0 {
            continue;
        }
        let v = root * root * root;
        let u = stream.rand();
        if u < 1.0 - 0.0331 * (x * x) * (x * x) || u.ln() < 0.5 * x * x + b * (1.0 - v + v.ln()) {
            return 2.0 * b * v;
        }
    }
}

/// `R \ I`, times `factor`: with `A = R' R`, normal numbers times this have
/// the covariance `factor^2 inv(A)`. Upper triangular.
fn spread(r: &Mat, factor: f64) -> Mat {
    let k = r.rows;
    let columns: Vec<Vec<f64>> = (0..k)
        .map(|j| {
            let unit: Vec<f64> = (0..k).map(|i| if i == j { factor } else { 0.0 }).collect();
            solve_r(r, &unit)
        })
        .collect();
    Mat::from_columns(k, &columns)
}

/// `factor I`.
fn round(k: usize, factor: f64) -> Mat {
    let mut out = Mat::zeros(k, k);
    (0..k).for_each(|i| out.data[i * k + i] = factor);
    out
}

/// `cholesky_upper`, where every pivot is more than the rounding of `size`.
fn settled(g: &Mat, size: impl Fn(usize) -> f64) -> Option<Mat> {
    let k = g.rows;
    cholesky_upper(g).filter(|r| (0..k).all(|i| r.data[i * k + i].powi(2) > 1e-13 * size(i)))
}

/// Whether some amounts can trade places without a change of the spectrum, by
/// the products `g` of the pure spectra (and the prior). With a known sum that
/// takes a mixture of the others whose amounts sum to one: the differences
/// from the last pure spectrum depend on each other.
fn dependent(g: &Mat, sum_known: bool) -> bool {
    let k = g.rows;
    let at = |i: usize, j: usize| g.data[i * k + j];
    if !sum_known {
        return settled(g, |i| at(i, i)).is_none();
    }
    let last = k - 1;
    let mut apart = Mat::zeros(last, last);
    for i in 0..last {
        for j in 0..last {
            apart.data[i * last + j] = at(i, j) - at(i, last) - at(last, j) + at(last, last);
        }
    }
    settled(&apart, |i| at(i, i).max(at(last, last))).is_none()
}

fn unconstrained(
    target: &Target,
    freedom: f64,
    o: &BayesOptions,
    stream: impl Fn(usize) -> RandomState,
) -> Result<Sample> {
    let (g, h) = (target.g, target.h);
    let k = h.len();
    // A pivot of rounding alone is none, whatever its sign.
    let factor = settled(g, |i| g.data[i * k + i]);
    let (centre, shape) = match factor {
        Some(r) => (solve_r(&r, &solve_rt(&r, h)), spread(&r, 1.0)),
        None => {
            // Pure spectra that depend on each other: eigenvalues of 1e-12 of the largest at least.
            let (mut values, vectors) = sym_eig(g);
            let most = values.iter().copied().fold(0.0, f64::max);
            values.iter_mut().for_each(|v| *v = v.max(1e-12 * most));
            let mut covariance = Mat::zeros(k, k);
            let mut centre = vec![0.0; k];
            for (e, value) in values.iter().enumerate() {
                let v = vectors.column(e);
                let along = dot(&v, h) / value;
                for i in 0..k {
                    centre[i] += along * v[i];
                    for j in 0..k {
                        covariance.data[i * k + j] += v[i] * v[j] / value;
                    }
                }
            }
            let widest = (0..k)
                .map(|i| covariance.data[i * k + i])
                .fold(0.0, f64::max);
            (0..k).for_each(|i| covariance.data[i * k + i] += 1e-15 * widest);
            let Some(r) = cholesky_upper(&covariance) else {
                return refuse(
                    "patworks:regression:NumericalRange",
                    "The pure spectra are too alike to tell their amounts apart.".into(),
                );
            };
            (centre, crate::regressors::linalg::transpose(&r))
        }
    };
    let sum = target.prior + target.residual(&centre);
    let mut chains = Vec::with_capacity(o.num_chains * o.num_draws * k);
    let mut noise = 0.0;
    for chain in 0..o.num_chains {
        let mut stream = stream(chain);
        let from = chains.len();
        for _ in 0..o.num_draws {
            let z: Vec<f64> = (0..k).map(|_| stream.standard_normal()).collect();
            chains.extend(a_v(&shape, &z));
        }
        for draw in chains[from..].chunks_exact_mut(k) {
            // The noise variance of the draw is sum / chi.
            let sigma = (sum / chi_square(&mut stream, freedom)).sqrt();
            draw.iter_mut()
                .zip(&centre)
                .for_each(|(v, c)| *v = c + sigma * *v);
            noise += sigma;
        }
    }
    Ok(Sample {
        chains,
        acceptance: 1.0,
        map: centre,
        noise: noise / (o.num_chains * o.num_draws) as f64,
    })
}

/// The amounts of logs over the last one.
fn softmax(z: &[f64], c: &mut [f64]) {
    let most = z.iter().fold(0.0f64, |m, v| m.max(*v));
    let k = z.len();
    c[..k]
        .iter_mut()
        .zip(z)
        .for_each(|(c, z)| *c = (z - most).exp());
    c[k] = (-most).exp();
    let sum: f64 = c.iter().sum();
    c.iter_mut().for_each(|v| *v /= sum);
}

fn constrained(
    target: &Target,
    start: &[f64],
    o: &BayesOptions,
    stream: impl Fn(usize) -> RandomState,
) -> Sample {
    let k = start.len();
    let simplex = target.alpha.is_some();
    let dim = if simplex { k - 1 } else { k };
    let hessian = |i: usize, j: usize| target.g.data[i * k + j] / target.s0.max(f64::MIN_POSITIVE);
    let mut origin = start.to_vec();
    let mut curvature = Mat::zeros(dim, dim);
    let otherwise;
    if simplex {
        origin.iter_mut().for_each(|v| *v = v.max(1e-4));
        let sum: f64 = origin.iter().sum();
        origin.iter_mut().for_each(|v| *v /= sum);
        // How the amounts move with the logs: J = diag(c) - c c'.
        let c = &origin;
        let j = |a: usize, b: usize| {
            if a == b {
                c[a] - c[a] * c[a]
            } else {
                -c[a] * c[b]
            }
        };
        for a in 0..dim {
            for b in 0..dim {
                let all = (0..k).flat_map(|s| (0..k).map(move |t| (s, t)));
                let sum: f64 = all.map(|(s, t)| j(s, a) * hessian(s, t) * j(t, b)).sum();
                curvature.data[a * dim + b] = sum + if a == b { 0.25 } else { 0.0 };
            }
        }
        let last = origin[k - 1];
        origin.truncate(dim);
        origin.iter_mut().for_each(|v| *v = (*v / last).ln());
        otherwise = 0.2;
    } else {
        let trace: f64 = (0..k).map(|i| hessian(i, i)).sum();
        for a in 0..k {
            for b in 0..k {
                curvature.data[a * k + b] =
                    hessian(a, b) + if a == b { 1e-6 * trace / k as f64 } else { 0.0 };
            }
        }
        let most = (0..k).map(|i| target.g.data[i * k + i]).fold(0.0, f64::max);
        otherwise = (target.s0 / most).sqrt();
    }
    let proposal = match cholesky_upper(&curvature) {
        Some(r) => spread(&r, 2.38 / (dim as f64).sqrt()),
        None => round(dim, otherwise),
    };

    let mut chains = Vec::with_capacity(o.num_chains * o.num_draws * k);
    let (mut accepted_all, mut noise, mut best) = (0usize, 0.0, f64::NEG_INFINITY);
    let mut map = start.to_vec();
    let warmup = o.num_warmup as u64;
    let mut normal = vec![0.0; dim];
    // `at` is what walks: the logs on the simplex, else the amounts; `c` the amounts.
    let (mut at, mut there) = (vec![0.0; dim], vec![0.0; dim]);
    let (mut c, mut moved) = (vec![0.0; k], vec![0.0; k]);
    let step =
        |stream: &mut RandomState, normal: &mut [f64], size: f64, from: &[f64], to: &mut [f64]| {
            normal
                .iter_mut()
                .for_each(|z| *z = stream.standard_normal());
            for (i, (t, f)) in to.iter_mut().zip(from).enumerate() {
                *t = f + size * dot(&proposal.row(i)[i..], &normal[i..]);
            }
        };
    for chain in 0..o.num_chains {
        let mut stream = stream(chain);
        step(
            &mut stream,
            &mut normal,
            if simplex { 0.15 } else { 0.1 },
            &origin,
            &mut at,
        );
        if simplex {
            softmax(&at, &mut c);
        } else {
            at.iter_mut().for_each(|v| *v = v.abs());
            c.copy_from_slice(&at);
        }
        let mut log = target.log(&c);
        let mut size = 1.0f64;
        let mut accepted = 0;
        for count in 1..=warmup + o.num_draws as u64 {
            step(&mut stream, &mut normal, size, &at, &mut there);
            let allowed = if simplex {
                there.iter().all(|z| z.abs() < 40.0)
            } else {
                there.iter().all(|c| *c >= 0.0)
            };
            if allowed {
                if simplex {
                    softmax(&there, &mut moved);
                } else {
                    moved.copy_from_slice(&there);
                }
                let next = target.log(&moved);
                if stream.rand().ln() < next - log {
                    std::mem::swap(&mut at, &mut there);
                    std::mem::swap(&mut c, &mut moved);
                    log = next;
                    accepted += 1;
                }
            }
            if count <= warmup {
                if count % 50 == 0 {
                    if accepted < 10 {
                        size = (size * 0.75).max(0.05);
                    } else if accepted > 27 {
                        size = (size * 1.25).min(5.0);
                    }
                    accepted = 0;
                }
                if count == warmup {
                    accepted = 0;
                }
                continue;
            }
            chains.extend_from_slice(&c);
            if log > best {
                best = log;
                map.copy_from_slice(&c);
            }
            let chi = chi_square(&mut stream, target.freedom).max(1.0);
            noise += ((target.prior + target.residual(&c)) / chi).sqrt();
        }
        accepted_all += accepted;
    }
    let total = (o.num_chains * o.num_draws) as f64;
    Sample {
        chains,
        acceptance: accepted_all as f64 / total,
        map,
        noise: noise / total,
    }
}

fn summary(
    sample: Sample,
    o: &BayesOptions,
    k: usize,
    no_residual: bool,
    dependent: bool,
) -> Posterior {
    let total = o.num_draws * o.num_chains;
    let draws = Mat {
        rows: total,
        cols: k,
        data: sample.chains,
    };
    let columns: Vec<Vec<f64>> = (0..k).map(|j| draws.column(j)).collect();
    let mean: Vec<f64> = columns
        .iter()
        .map(|c| c.iter().sum::<f64>() / total as f64)
        .collect();
    let product = |i: usize, j: usize| -> f64 {
        let pairs = columns[i].iter().zip(&columns[j]);
        pairs
            .map(|(a, b)| (a - mean[i]) * (b - mean[j]))
            .sum::<f64>()
            / (total - 1) as f64
    };
    let sd: Vec<f64> = (0..k).map(|j| product(j, j).sqrt()).collect();
    let mut correlation = round(k, 1.0).data;
    for i in 0..k {
        for j in 0..i {
            let size = sd[i] * sd[j];
            let r = if size > 0.0 {
                (product(i, j) / size).clamp(-1.0, 1.0)
            } else {
                0.0
            };
            (correlation[i * k + j], correlation[j * k + i]) = (r, r);
        }
    }
    let tail = (1.0 - o.confidence) / 2.0;
    let [mut lower, mut median, mut upper] = [vec![], vec![], vec![]];
    for column in &columns {
        let mut sorted = column.clone();
        sort_f64(&mut sorted);
        let at = |share: f64| {
            let place = (total - 1) as f64 * share;
            let (low, high) = (place.floor(), place.ceil());
            let (a, b) = (sorted[low as usize], sorted[high as usize]);
            a + (place - low) * (b - a)
        };
        lower.push(at(tail));
        median.push(at(0.5));
        upper.push(at(1.0 - tail));
    }
    let convergence = convergence(&columns, o.num_chains);
    Posterior {
        mean,
        median,
        sd,
        lower,
        upper,
        map: sample.map,
        correlation,
        noise: sample.noise,
        convergence,
        acceptance: sample.acceptance,
        no_residual,
        dependent,
        draws: if o.keep_draws { draws.data } else { Vec::new() },
    }
}

/// `mcmcDiagnostics`: for each parameter the draws of `chains` chains, one after
/// another. The potential scale reduction of the halves of the chains (Gelman
/// et al. 2013, eq. 11.4), the effective sample size from the autocorrelations
/// up to the first pair whose sum is not positive, made to fall (Geyer 1992),
/// and the standard error of the mean that follows. NaN with fewer than 4
/// draws in a chain.
pub fn convergence(parameters: &[Vec<f64>], chains: usize) -> Convergence {
    let mut out = Convergence::default();
    for draws in parameters {
        let (total, length) = (draws.len(), draws.len() / chains.max(1));
        if length < 4 {
            out.ess.push(f64::NAN);
            out.split_r_hat.push(f64::NAN);
            out.mcse.push(f64::NAN);
            continue;
        }
        let half = length / 2;
        let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
        let variance = |v: &[f64]| {
            let m = mean(v);
            v.iter().map(|x| (x - m) * (x - m)).sum::<f64>() / (v.len() - 1) as f64
        };
        let halves: Vec<&[f64]> = draws
            .chunks_exact(length)
            .flat_map(|c| [&c[..half], &c[length - half..]])
            .collect();
        let means: Vec<f64> = halves.iter().map(|h| mean(h)).collect();
        let within = halves.iter().map(|h| variance(h)).sum::<f64>() / halves.len() as f64;
        let size = half as f64;
        let between = size * variance(&means);
        let pooled = (size - 1.0) / size * within + between / size;
        let constant = within == 0.0 && between == 0.0;
        out.split_r_hat.push(if constant {
            1.0
        } else {
            (pooled / within.max(f64::MIN_POSITIVE)).sqrt()
        });
        let ess = if constant || pooled <= 0.0 {
            total as f64
        } else {
            let correlation = |lag: usize| {
                if lag == 0 {
                    return 1.0;
                }
                let of = |(h, m): (&&[f64], &f64)| {
                    let pairs = h.iter().zip(&h[lag..]);
                    pairs.map(|(a, b)| (a - m) * (b - m)).sum::<f64>() / (half - lag) as f64
                };
                let covariance =
                    halves.iter().zip(&means).map(of).sum::<f64>() / halves.len() as f64;
                1.0 - (within - covariance) / pooled
            };
            let (mut sum, mut least) = (0.0, f64::INFINITY);
            for pair in 0..half / 2 {
                let both = correlation(2 * pair) + correlation(2 * pair + 1);
                if both <= 0.0 {
                    break;
                }
                least = least.min(both);
                sum += least;
            }
            let split = (half * halves.len()) as f64;
            let time = if sum == 0.0 {
                1.0
            } else {
                (2.0 * sum - 1.0).max(1.0 / split.log10())
            };
            (split / time).max(1.0).min(total as f64)
        };
        out.ess.push(ess);
        out.mcse.push((variance(draws) / ess).sqrt());
    }
    out
}
