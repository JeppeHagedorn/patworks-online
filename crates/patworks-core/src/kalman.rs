//! Discrete linear Kalman filter and continuous-time models for irregular
//! sampling. Port of `patworks.monitoring.kalmanFilter` and
//! `patworks.monitoring.kalmanModel`.
//!
//! The model is `x(k) = F x(k-1) + w`, `w ~ N(0, Q)`, `z(k) = H x(k) + v`,
//! `v ~ N(0, R)`. `x0`, `P0` are the estimate before the first row: every
//! step predicts, then corrects with the observed (non-NaN) channels of its
//! row (the matching rows of `H` and rows and columns of `R`). A row with no
//! observed channel is not corrected. The covariance correction is the
//! Joseph form `(I - K H) P (I - K H)' + K R K'`, every covariance is
//! symmetrised, and the gain comes from a Cholesky solve with the innovation
//! covariance, as in PATworks.
//!
//! [`KalmanFilter`] is the incremental form: one [`KalmanFilter::step`] per
//! row, with the `F` and `Q` of that step. [`kalman_filter`] runs it over a
//! whole matrix of observations, with constant matrices or (with times) a
//! function of the interval `dt`, and so gives the same numbers.

use crate::error::{Error, Result};
use crate::matrix::Mat;

const DIMENSIONS: &str = "patworks:monitoring:KalmanDimensions";
const COVARIANCE: &str = "patworks:monitoring:KalmanCovariance";

/// `F` or `Q` of [`kalman_filter`]: a constant matrix, or a function of the
/// interval `dt` (seconds), evaluated once per step (needs times).
pub enum ModelInput<'a> {
    Matrix(Mat),
    Function(&'a dyn Fn(f64) -> Mat),
    /// A function the caller evaluates and passes to [`KalmanRun::step`].
    Deferred,
}

/// `patworks.monitoring.kalmanModel`: the exact discretisation of a
/// continuous-time model with white noise of spectral density `q`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum KalmanModel {
    /// One state: `F(dt) = 1`, `Q(dt) = q dt`.
    RandomWalk(f64),
    /// Level and rate: `F(dt) = [1 dt; 0 1]`,
    /// `Q(dt) = q [dt^3/3 dt^2/2; dt^2/2 dt]`.
    ConstantVelocity(f64),
}

impl KalmanModel {
    /// `name` is "randomWalk" or "constantVelocity"; `q` finite and >= 0.
    pub fn new(name: &str, q: f64) -> Result<Self> {
        if !(q.is_finite() && q >= 0.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonnegative",
                "q must be a finite nonnegative number.",
            ));
        }
        match name {
            "randomWalk" => Ok(KalmanModel::RandomWalk(q)),
            "constantVelocity" => Ok(KalmanModel::ConstantVelocity(q)),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                "name must be \"randomWalk\" or \"constantVelocity\".",
            )),
        }
    }

    pub fn states(&self) -> usize {
        match self {
            KalmanModel::RandomWalk(_) => 1,
            KalmanModel::ConstantVelocity(_) => 2,
        }
    }

    pub fn transition(&self, dt: f64) -> Mat {
        match self {
            KalmanModel::RandomWalk(_) => Mat::new(1, 1, vec![1.0]).unwrap(),
            KalmanModel::ConstantVelocity(_) => Mat::new(2, 2, vec![1.0, dt, 0.0, 1.0]).unwrap(),
        }
    }

    pub fn process_noise(&self, dt: f64) -> Mat {
        match *self {
            KalmanModel::RandomWalk(q) => Mat::new(1, 1, vec![q * dt]).unwrap(),
            KalmanModel::ConstantVelocity(q) => {
                // q * [dt^3/3, dt^2/2; dt^2/2, dt], the bracket first.
                let (a, b) = (dt.powi(3) / 3.0, dt.powi(2) / 2.0);
                Mat::new(2, 2, vec![q * a, q * b, q * b, q * dt]).unwrap()
            }
        }
    }
}

/// One step of the filter.
#[derive(Clone, Debug, PartialEq)]
pub struct KalmanStep {
    /// Predicted state and covariance before the correction.
    pub prior_state: Vec<f64>,
    pub prior_covariance: Mat,
    /// Estimate after the correction (the prior when nothing was observed).
    pub state: Vec<f64>,
    pub covariance: Mat,
    /// Observed minus predicted observation (NaN for missing channels).
    pub innovation: Vec<f64>,
    /// m x m, NaN rows and columns for missing channels.
    pub innovation_covariance: Mat,
    /// n x m, zero columns for missing channels.
    pub gain: Mat,
    /// At least one channel was observed.
    pub updated: bool,
}

/// The filter between steps: the model's constant parts and the current
/// estimate. Its state after the last step equals PATworks' `FinalState`, so
/// a run continued from it equals one run over all rows.
#[derive(Clone, Debug)]
pub struct KalmanFilter {
    pub h: Mat,
    pub r: Mat,
    pub state: Vec<f64>,
    pub covariance: Mat,
    pub tolerance: f64,
    /// Steps taken so far.
    pub steps: usize,
}

#[inline(never)]
fn mul(a: &Mat, b: &Mat) -> Mat {
    debug_assert_eq!(a.cols, b.rows);
    let mut out = Mat::zeros(a.rows, b.cols);
    for i in 0..a.rows {
        for k in 0..a.cols {
            let v = a.data[i * a.cols + k];
            for j in 0..b.cols {
                out.data[i * b.cols + j] += v * b.data[k * b.cols + j];
            }
        }
    }
    out
}

#[inline(never)]
fn transpose(a: &Mat) -> Mat {
    let mut out = Mat::zeros(a.cols, a.rows);
    for i in 0..a.rows {
        for j in 0..a.cols {
            out.data[j * a.rows + i] = a.data[i * a.cols + j];
        }
    }
    out
}

#[inline(never)]
fn mul_vec(a: &Mat, x: &[f64]) -> Vec<f64> {
    (0..a.rows)
        .map(|i| {
            a.row(i)
                .iter()
                .zip(x)
                .fold(0.0, |total, (u, v)| total + u * v)
        })
        .collect()
}

/// (A + A') / 2.
#[inline(never)]
fn symmetrise(a: &Mat) -> Mat {
    let n = a.rows;
    let mut out = a.clone();
    for i in 0..n {
        for j in 0..n {
            out.data[i * n + j] = (a.data[i * n + j] + a.data[j * n + i]) / 2.0;
        }
    }
    out
}

fn shape(a: &Mat) -> String {
    format!("{}-by-{}", a.rows, a.cols)
}

fn check_size(a: &Mat, rows: usize, cols: usize, name: &str, description: &str) -> Result<()> {
    if a.rows != rows || a.cols != cols {
        return Err(Error::new(
            DIMENSIONS,
            format!("{name} must be {description}; it is {}.", shape(a)),
        ));
    }
    Ok(())
}

/// Eigenvalues of a symmetric matrix (cyclic Jacobi rotations).
pub fn symmetric_eigenvalues(a: &Mat) -> Vec<f64> {
    let n = a.rows;
    let mut m = a.data.clone();
    for _sweep in 0..100 {
        let mut off = 0.0;
        let mut diagonal = 0.0;
        for i in 0..n {
            diagonal += m[i * n + i] * m[i * n + i];
            for j in 0..n {
                if i != j {
                    off += m[i * n + j] * m[i * n + j];
                }
            }
        }
        if off == 0.0 || off <= f64::EPSILON * f64::EPSILON * diagonal * 1e-4 {
            break;
        }
        for p in 0..n {
            for q in p + 1..n {
                let apq = m[p * n + q];
                if apq == 0.0 {
                    continue;
                }
                let (app, aqq) = (m[p * n + p], m[q * n + q]);
                let theta = (aqq - app) / (2.0 * apq);
                let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let t = if theta == 0.0 { 1.0 } else { t };
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for k in 0..n {
                    let (akp, akq) = (m[k * n + p], m[k * n + q]);
                    m[k * n + p] = c * akp - s * akq;
                    m[k * n + q] = s * akp + c * akq;
                }
                for k in 0..n {
                    let (apk, aqk) = (m[p * n + k], m[q * n + k]);
                    m[p * n + k] = c * apk - s * aqk;
                    m[q * n + k] = s * apk + c * aqk;
                }
            }
        }
    }
    (0..n).map(|i| m[i * n + i]).collect()
}

/// PATworks' `checkedCovariance`: symmetric within `tolerance` of the largest
/// entry, positive semidefinite within `tolerance` of the largest eigenvalue;
/// returned symmetrised.
pub fn checked_covariance(a: &Mat, name: &str, tolerance: f64) -> Result<Mat> {
    let n = a.rows;
    let scale = a.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let mut asymmetry = 0.0f64;
    for i in 0..n {
        for j in 0..n {
            asymmetry = asymmetry.max((a.data[i * n + j] - a.data[j * n + i]).abs());
        }
    }
    if asymmetry > tolerance * scale {
        return Err(Error::new(
            COVARIANCE,
            format!("{name} must be a symmetric covariance matrix."),
        ));
    }
    let a = symmetrise(a);
    let lambda = symmetric_eigenvalues(&a);
    let smallest = lambda.iter().cloned().fold(f64::INFINITY, f64::min);
    let largest = lambda.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    if smallest < -tolerance * largest {
        return Err(Error::new(
            COVARIANCE,
            format!(
                "{name} must be positive semidefinite; its smallest eigenvalue is {smallest:e}."
            ),
        ));
    }
    Ok(a)
}

/// Upper Cholesky factor `U` with `S = U'U`, or `None` when `S` is not
/// positive definite (a pivot that is not positive), as MATLAB's `chol`.
#[inline(never)]
pub(crate) fn cholesky_upper(s: &Mat) -> Option<Mat> {
    let n = s.rows;
    let mut u = Mat::zeros(n, n);
    for j in 0..n {
        let mut d = s.data[j * n + j];
        for k in 0..j {
            d -= u.data[k * n + j] * u.data[k * n + j];
        }
        if d.is_nan() || d <= 0.0 || !d.is_finite() {
            return None;
        }
        let pivot = d.sqrt();
        u.data[j * n + j] = pivot;
        for i in j + 1..n {
            let mut v = s.data[j * n + i];
            for k in 0..j {
                v -= u.data[k * n + j] * u.data[k * n + i];
            }
            u.data[j * n + i] = v / pivot;
        }
    }
    Some(u)
}

/// Solve `U' Y = B` then `U X = Y` (S X = B with S = U'U), column by column.
#[inline(never)]
fn cholesky_solve(u: &Mat, b: &Mat) -> Mat {
    let n = u.rows;
    let mut x = b.clone();
    for c in 0..b.cols {
        // Forward: U' is lower triangular.
        for i in 0..n {
            let mut v = x.data[i * b.cols + c];
            for k in 0..i {
                v -= u.data[k * n + i] * x.data[k * b.cols + c];
            }
            x.data[i * b.cols + c] = v / u.data[i * n + i];
        }
        // Backward with U.
        for i in (0..n).rev() {
            let mut v = x.data[i * b.cols + c];
            for k in i + 1..n {
                v -= u.data[i * n + k] * x.data[k * b.cols + c];
            }
            x.data[i * b.cols + c] = v / u.data[i * n + i];
        }
    }
    x
}

#[inline(never)]
fn one_norm(a: &Mat) -> f64 {
    (0..a.cols)
        .map(|j| {
            (0..a.rows)
                .map(|i| a.data[i * a.cols + j].abs())
                .sum::<f64>()
        })
        .fold(0.0, f64::max)
}

/// Reciprocal 1-norm condition number of `S = U'U`, computed exactly from the
/// inverse (MATLAB's `rcond` estimates it; see the README's differences).
#[inline(never)]
fn reciprocal_condition(s: &Mat, u: &Mat) -> f64 {
    let n = s.rows;
    let mut identity = Mat::zeros(n, n);
    for i in 0..n {
        identity.data[i * n + i] = 1.0;
    }
    let inverse = cholesky_solve(u, &identity);
    1.0 / (one_norm(s) * one_norm(&inverse))
}

impl KalmanFilter {
    /// Check `H`, `R`, `x0` and `P0` (sizes, then `R` and `P0` as
    /// covariances) and start before the first row. `tolerance` is the
    /// relative tolerance of the covariance checks (PATworks' default 1e-10).
    pub fn new(h: &Mat, r: &Mat, x0: &[f64], p0: &Mat, tolerance: f64) -> Result<Self> {
        Self::check_sizes(h, r, x0, p0)?;
        Self::start(h, r, x0, p0, tolerance)
    }

    fn check_sizes(h: &Mat, r: &Mat, x0: &[f64], p0: &Mat) -> Result<()> {
        let n = x0.len();
        let m = h.rows;
        if m < 1 || h.cols != n {
            return Err(Error::new(
                DIMENSIONS,
                format!(
                    "H must be m-by-n with m >= 1 and n = numel(x0) = {n}; it is {}.",
                    shape(h)
                ),
            ));
        }
        check_size(r, m, m, "R", &format!("m-by-m, with m = size(H,1) = {m}"))?;
        check_size(p0, n, n, "P0", &format!("n-by-n, with n = numel(x0) = {n}"))
    }

    fn start(h: &Mat, r: &Mat, x0: &[f64], p0: &Mat, tolerance: f64) -> Result<Self> {
        check_tolerance(tolerance)?;
        if !(h.is_finite() && r.is_finite() && p0.is_finite() && x0.iter().all(|v| v.is_finite()))
            || x0.is_empty()
        {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "H, R, x0 and P0 must be finite, and x0 must have at least one value.",
            ));
        }
        let r = checked_covariance(r, "R", tolerance)?;
        let covariance = checked_covariance(p0, "P0", tolerance)?;
        Ok(KalmanFilter {
            h: h.clone(),
            r,
            state: x0.to_vec(),
            covariance,
            tolerance,
            steps: 0,
        })
    }

    pub fn states(&self) -> usize {
        self.state.len()
    }

    pub fn channels(&self) -> usize {
        self.h.rows
    }

    /// Check the `F` and `Q` of one step as PATworks checks `F(dt)` and
    /// `Q(dt)` (`KalmanModel`: real finite n-by-n; `Q` a covariance). `dt`
    /// is only for the message (NaN without times).
    pub fn check_model(&self, f: &Mat, q: &Mat, dt: f64) -> Result<Mat> {
        let n = self.states();
        let step = self.steps + 1;
        for (name, a) in [("F", f), ("Q", q)] {
            if a.rows != n || a.cols != n || !a.is_finite() {
                return Err(Error::new(
                    "patworks:monitoring:KalmanModel",
                    format!(
                        "{name}(dt) at step {step} (dt = {dt} s) must return a real, finite {n}-by-{n} matrix; it returned a {} matrix{}.",
                        shape(a),
                        if a.is_finite() { "" } else { " with non-finite values" }
                    ),
                ));
            }
        }
        checked_covariance(
            q,
            &format!("Q(dt) at step {step} (dt = {dt} s)"),
            self.tolerance,
        )
    }

    /// Predict with `f` and `q` (an already checked, symmetric `Q`), then
    /// correct with the observed channels of `z` (NaN = missing). `z` must
    /// not hold infinities (see [`kalman_filter`]).
    pub fn step(&mut self, z: &[f64], f: &Mat, q: &Mat) -> Result<KalmanStep> {
        let (n, m) = (self.states(), self.channels());
        assert_eq!(z.len(), m, "one value per channel");
        let k = self.steps + 1;
        // Predict.
        let x = mul_vec(f, &self.state);
        let mut p = mul(&mul(f, &self.covariance), &transpose(f));
        for (a, b) in p.data.iter_mut().zip(&q.data) {
            *a += b;
        }
        let p = symmetrise(&p);
        if !(p.is_finite() && x.iter().all(|v| v.is_finite())) {
            return Err(Error::new(
                "patworks:monitoring:KalmanNonFinite",
                format!("The predicted state or covariance at step {k} is not finite."),
            ));
        }
        let mut out = KalmanStep {
            prior_state: x.clone(),
            prior_covariance: p.clone(),
            state: x,
            covariance: p,
            innovation: vec![f64::NAN; m],
            innovation_covariance: Mat::new(m, m, vec![f64::NAN; m * m]).unwrap(),
            gain: Mat::zeros(n, m),
            updated: false,
        };
        // Correct with the observed channels of this row.
        let observed: Vec<usize> = (0..m).filter(|&c| !z[c].is_nan()).collect();
        if !observed.is_empty() {
            let mo = observed.len();
            let mut hk = Mat::zeros(mo, n);
            let mut rk = Mat::zeros(mo, mo);
            for (a, &i) in observed.iter().enumerate() {
                hk.row_mut(a).copy_from_slice(self.h.row(i));
                for (b, &j) in observed.iter().enumerate() {
                    rk.data[a * mo + b] = self.r.data[i * m + j];
                }
            }
            let predicted = mul_vec(&hk, &out.prior_state);
            let e: Vec<f64> = observed
                .iter()
                .zip(&predicted)
                .map(|(&i, h)| z[i] - h)
                .collect();
            let hp = mul(&hk, &out.prior_covariance);
            let mut s = mul(&hp, &transpose(&hk));
            for (a, b) in s.data.iter_mut().zip(&rk.data) {
                *a += b;
            }
            let s = symmetrise(&s);
            let singular = || {
                Error::new(
                    "patworks:monitoring:KalmanSingularInnovation",
                    format!(
                        "The innovation covariance at step {k} is not positive definite (check R and P0)."
                    ),
                )
            };
            let u = cholesky_upper(&s).ok_or_else(singular)?;
            if reciprocal_condition(&s, &u) < f64::EPSILON {
                return Err(singular());
            }
            // K = (U \ (U' \ HP))' = P H' / S.
            let gain = transpose(&cholesky_solve(&u, &hp));
            let mut a = mul(&gain, &hk);
            for v in a.data.iter_mut() {
                *v = -*v;
            }
            for i in 0..n {
                a.data[i * n + i] += 1.0;
            }
            let mut p = mul(&mul(&a, &out.prior_covariance), &transpose(&a));
            let krk = mul(&mul(&gain, &rk), &transpose(&gain));
            for (x, y) in p.data.iter_mut().zip(&krk.data) {
                *x += y;
            }
            out.covariance = symmetrise(&p);
            let correction = mul_vec(&gain, &e);
            for (x, c) in out.state.iter_mut().zip(&correction) {
                *x += c;
            }
            for (a, &i) in observed.iter().enumerate() {
                out.innovation[i] = e[a];
                for (b, &j) in observed.iter().enumerate() {
                    out.innovation_covariance.data[i * m + j] = s.data[a * mo + b];
                }
                for r in 0..n {
                    out.gain.data[r * m + i] = gain.data[r * mo + a];
                }
            }
            out.updated = true;
        }
        self.state = out.state.clone();
        self.covariance = out.covariance.clone();
        self.steps += 1;
        Ok(out)
    }
}

fn check_tolerance(tolerance: f64) -> Result<()> {
    if !(tolerance.is_finite() && tolerance > 0.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "Tolerance must be a positive finite number.",
        ));
    }
    Ok(())
}

/// Options of [`kalman_filter`].
#[derive(Clone, Debug, PartialEq)]
pub struct KalmanOptions<'a> {
    /// Relative tolerance of the covariance checks (1e-10).
    pub tolerance: f64,
    /// Time of each row (seconds); needs `F` or `Q` as a function.
    pub times: Option<&'a [f64]>,
    /// Time of `x0` and `P0` (required with `times`).
    pub initial_time: Option<f64>,
}

impl Default for KalmanOptions<'_> {
    fn default() -> Self {
        KalmanOptions {
            tolerance: 1e-10,
            times: None,
            initial_time: None,
        }
    }
}

/// The whole run, as `patworks.monitoring.kalmanFilter`.
#[derive(Clone, Debug)]
pub struct KalmanResult {
    pub steps: Vec<KalmanStep>,
    pub final_state: Vec<f64>,
    pub final_covariance: Mat,
    /// The last time (or the initial time without rows), with times.
    pub final_time: Option<f64>,
}

/// Intervals `dt(k) = t(k) - t(k-1)` with `t(0)` the initial time, checked as
/// PATworks' `timeIntervals` (finite, strictly increasing).
pub fn time_intervals(times: &[f64], initial_time: f64) -> Result<Vec<f64>> {
    let mut previous = initial_time;
    let mut out = Vec::with_capacity(times.len());
    for &t in times {
        out.push(t - previous);
        previous = t;
    }
    if !initial_time.is_finite() || out.iter().any(|d| !d.is_finite()) {
        return Err(Error::new(
            "patworks:monitoring:KalmanTimes",
            "Times and InitialTime must be finite (no NaN, NaT or Inf).",
        ));
    }
    if let Some(bad) = out.iter().position(|d| *d <= 0.0) {
        return Err(Error::new(
            "patworks:monitoring:KalmanTimeOrder",
            format!(
                "Times must be strictly increasing and after InitialTime; row {} is {} s after the previous time.",
                bad + 1,
                out[bad]
            ),
        ));
    }
    Ok(out)
}

/// A run being filtered: the checked model and the filter, stepped by the
/// caller. [`kalman_filter`] drives it over a whole matrix; the JavaScript
/// API drives it row by row, evaluating `F(dt)` and `Q(dt)` itself
/// ([`ModelInput::Deferred`]).
#[derive(Clone, Debug)]
pub struct KalmanRun {
    pub filter: KalmanFilter,
    /// Intervals of the rows checked by `prepare` (with times).
    pub intervals: Option<Vec<f64>>,
    fixed_f: Option<Mat>,
    fixed_q: Option<Mat>,
    /// The time of the current estimate (with times).
    pub time: Option<f64>,
}

impl KalmanRun {
    /// Check every input as PATworks does, in its order (the arguments
    /// block's validators, then F and Q, sizes, Z, times, covariances), and
    /// start before the first row of `z`.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare(
        z: &Mat,
        f: &ModelInput,
        h: &Mat,
        q: &ModelInput,
        r: &Mat,
        x0: &[f64],
        p0: &Mat,
        options: &KalmanOptions,
    ) -> Result<Self> {
        let finite = |ok: bool, name: &str| -> Result<()> {
            if ok {
                Ok(())
            } else {
                Err(Error::new(
                    "MATLAB:validators:mustBeFinite",
                    format!("{name} must be finite."),
                ))
            }
        };
        finite(h.is_finite(), "H")?;
        finite(r.is_finite(), "R")?;
        finite(x0.iter().all(|v| v.is_finite()), "x0")?;
        if x0.is_empty() {
            return Err(Error::new(
                "MATLAB:validators:mustBeVector",
                "x0 must be a vector.",
            ));
        }
        finite(p0.is_finite(), "P0")?;
        check_tolerance(options.tolerance)?;
        if let ModelInput::Matrix(a) = f {
            finite(a.is_finite(), "F")?;
        }
        if let ModelInput::Matrix(a) = q {
            finite(a.is_finite(), "Q")?;
        }
        let n = x0.len();
        let m = h.rows;
        let description = format!("n-by-n, with n = numel(x0) = {n}");
        if let ModelInput::Matrix(a) = f {
            check_size(a, n, n, "F", &description)?;
        }
        if m < 1 || h.cols != n {
            return Err(Error::new(
                DIMENSIONS,
                format!(
                    "H must be m-by-n with m >= 1 and n = numel(x0) = {n}; it is {}.",
                    shape(h)
                ),
            ));
        }
        if let ModelInput::Matrix(a) = q {
            check_size(a, n, n, "Q", &description)?;
        }
        KalmanFilter::check_sizes(h, r, x0, p0)?;
        if z.cols != m {
            return Err(Error::new(
                DIMENSIONS,
                format!(
                    "Z must have one column per row of H ({m}); it has {}.",
                    z.cols
                ),
            ));
        }
        if z.data.iter().any(|v| v.is_infinite()) {
            return Err(Error::new(
                "patworks:monitoring:KalmanObservations",
                "Z must not contain Inf; mark missing values with NaN.",
            ));
        }
        let rows = z.rows;
        let timed = options.times.is_some();
        if timed != options.initial_time.is_some() {
            return Err(Error::new(
                "patworks:monitoring:KalmanInitialTime",
                if timed {
                    "InitialTime (the time of x0 and P0) is required with Times."
                } else {
                    "InitialTime is used only with Times."
                },
            ));
        }
        let time_varying =
            !matches!(f, ModelInput::Matrix(_)) || !matches!(q, ModelInput::Matrix(_));
        if time_varying && !timed {
            return Err(Error::new(
                "patworks:monitoring:KalmanTimes",
                "F or Q as a function of the interval dt needs Times and InitialTime.",
            ));
        }
        if timed && !time_varying {
            return Err(Error::new(
                "patworks:monitoring:KalmanTimes",
                "Times needs F or Q as a function handle of the interval dt (see patworks.monitoring.kalmanModel); constant F and Q would ignore the intervals.",
            ));
        }
        let intervals = match options.times {
            Some(times) => {
                if times.len() != rows {
                    return Err(Error::new(
                        "patworks:monitoring:KalmanTimes",
                        format!(
                            "Times must be a numeric, duration or datetime vector with one value per row of Z ({rows})."
                        ),
                    ));
                }
                Some(time_intervals(times, options.initial_time.unwrap())?)
            }
            None => None,
        };
        let fixed_q = match q {
            ModelInput::Matrix(a) => Some(checked_covariance(a, "Q", options.tolerance)?),
            _ => None,
        };
        let fixed_f = match f {
            ModelInput::Matrix(a) => Some(a.clone()),
            _ => None,
        };
        Ok(KalmanRun {
            filter: KalmanFilter::start(h, r, x0, p0, options.tolerance)?,
            intervals,
            fixed_f,
            fixed_q,
            time: options.initial_time,
        })
    }

    /// The interval to a new row at time `t` (streaming with times): it must
    /// be finite and after the current time.
    pub fn interval_to(&self, t: f64) -> Result<f64> {
        let now = self.time.ok_or_else(|| {
            Error::new(
                "patworks:monitoring:KalmanInitialTime",
                "InitialTime is used only with Times.",
            )
        })?;
        let dt = t - now;
        if !dt.is_finite() {
            return Err(Error::new(
                "patworks:monitoring:KalmanTimes",
                "Times and InitialTime must be finite (no NaN, NaT or Inf).",
            ));
        }
        if dt <= 0.0 {
            return Err(Error::new(
                "patworks:monitoring:KalmanTimeOrder",
                format!(
                    "Times must be strictly increasing and after InitialTime; row {} is {dt} s after the previous time.",
                    self.filter.steps + 1
                ),
            ));
        }
        Ok(dt)
    }

    /// One row `z` (NaN = missing, no infinities): predict with the
    /// constant `F` and `Q` or with `f`, `q` (the values of the functions
    /// at this row's `dt`, checked here), then correct. `time` is the row's
    /// time (with times).
    pub fn step(
        &mut self,
        z: &[f64],
        dt: f64,
        f: Option<&Mat>,
        q: Option<&Mat>,
        time: Option<f64>,
    ) -> Result<KalmanStep> {
        if z.len() != self.filter.channels() {
            return Err(Error::new(
                DIMENSIONS,
                format!(
                    "Z must have one column per row of H ({}); it has {}.",
                    self.filter.channels(),
                    z.len()
                ),
            ));
        }
        if z.iter().any(|v| v.is_infinite()) {
            return Err(Error::new(
                "patworks:monitoring:KalmanObservations",
                "Z must not contain Inf; mark missing values with NaN.",
            ));
        }
        let needed = |name: &str| {
            Error::new(
                "patworks:monitoring:KalmanModel",
                format!(
                    "{name}(dt) at step {} is needed: {name} is a function of the interval.",
                    self.filter.steps + 1
                ),
            )
        };
        let fk = match (f, &self.fixed_f) {
            (_, Some(a)) | (Some(a), None) => a.clone(),
            (None, None) => return Err(needed("F")),
        };
        let qk = match (q, &self.fixed_q) {
            (_, Some(a)) | (Some(a), None) => a.clone(),
            (None, None) => return Err(needed("Q")),
        };
        let qk = if self.fixed_f.is_none() || self.fixed_q.is_none() {
            // F(dt) and Q(dt) checked at every step (a constant one passes
            // again unchanged).
            let checked = self.filter.check_model(&fk, &qk, dt)?;
            if self.fixed_q.is_none() {
                checked
            } else {
                qk
            }
        } else {
            qk
        };
        let out = self.filter.step(z, &fk, &qk)?;
        if time.is_some() {
            self.time = time;
        }
        Ok(out)
    }
}

/// Filter the rows of `z` (T x m, NaN = missing). Checks and their order
/// follow PATworks.
#[allow(clippy::too_many_arguments)]
pub fn kalman_filter(
    z: &Mat,
    f: &ModelInput,
    h: &Mat,
    q: &ModelInput,
    r: &Mat,
    x0: &[f64],
    p0: &Mat,
    options: &KalmanOptions,
) -> Result<KalmanResult> {
    let mut run = KalmanRun::prepare(z, f, h, q, r, x0, p0, options)?;
    let mut steps = Vec::with_capacity(z.rows);
    for k in 0..z.rows {
        let dt = run.intervals.as_ref().map_or(f64::NAN, |d| d[k]);
        let fk = match f {
            ModelInput::Function(g) => Some(g(dt)),
            _ => None,
        };
        let qk = match q {
            ModelInput::Function(g) => Some(g(dt)),
            _ => None,
        };
        let time = options.times.map(|t| t[k]);
        steps.push(run.step(z.row(k), dt, fk.as_ref(), qk.as_ref(), time)?);
    }
    Ok(KalmanResult {
        steps,
        final_state: run.filter.state,
        final_covariance: run.filter.covariance,
        final_time: run.time,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(rows: usize, cols: usize, data: &[f64]) -> Mat {
        Mat::new(rows, cols, data.to_vec()).unwrap()
    }

    #[allow(clippy::too_many_arguments)]
    fn run(
        z: &[f64],
        cols: usize,
        f: f64,
        h: &[f64],
        q: f64,
        r: &[f64],
        x0: f64,
        p0: f64,
    ) -> Result<KalmanResult> {
        let hm = m(cols, 1, h);
        kalman_filter(
            &m(z.len() / cols, cols, z),
            &ModelInput::Matrix(m(1, 1, &[f])),
            &hm,
            &ModelInput::Matrix(m(1, 1, &[q])),
            &m(cols, cols, r),
            &[x0],
            &m(1, 1, &[p0]),
            &KalmanOptions::default(),
        )
    }

    #[test]
    fn scalar_hand_calculation() {
        // KalmanFilterTest.scalarHandCalculation.
        let r = run(&[4.0, f64::NAN], 1, 1.0, &[1.0], 1.0, &[2.0], 0.0, 1.0).unwrap();
        let s = &r.steps;
        assert_eq!((s[0].prior_state[0], s[1].prior_state[0]), (0.0, 2.0));
        assert_eq!(
            (s[0].prior_covariance.data[0], s[1].prior_covariance.data[0]),
            (2.0, 2.0)
        );
        assert_eq!(s[0].innovation[0], 4.0);
        assert!(s[1].innovation[0].is_nan());
        assert_eq!(s[0].innovation_covariance.data[0], 4.0);
        assert!(s[1].innovation_covariance.data[0].is_nan());
        assert_eq!((s[0].gain.data[0], s[1].gain.data[0]), (0.5, 0.0));
        assert_eq!((s[0].state[0], s[1].state[0]), (2.0, 2.0));
        assert_eq!(
            (s[0].covariance.data[0], s[1].covariance.data[0]),
            (1.0, 2.0)
        );
        assert_eq!((s[0].updated, s[1].updated), (true, false));
        assert_eq!((r.final_state[0], r.final_covariance.data[0]), (2.0, 2.0));
    }

    #[test]
    fn singular_innovation() {
        let id = "patworks:monitoring:KalmanSingularInnovation";
        assert_eq!(
            run(&[1.0], 1, 1.0, &[1.0], 0.0, &[0.0], 0.0, 0.0)
                .unwrap_err()
                .id,
            id
        );
        assert_eq!(
            run(&[1.0, 1.0], 2, 1.0, &[1.0, 1.0], 1.0, &[0.0; 4], 0.0, 1.0)
                .unwrap_err()
                .id,
            id
        );
        let r = run(
            &[1.0, f64::NAN],
            2,
            1.0,
            &[1.0, 1.0],
            1.0,
            &[0.0; 4],
            0.0,
            1.0,
        )
        .unwrap();
        assert!((r.steps[0].state[0] - 1.0).abs() <= 1e-15);
        assert!(r.final_covariance.data[0].abs() <= 1e-15);
    }

    #[test]
    fn overflow_is_an_error() {
        let e = run(&[f64::NAN; 3], 1, 1e200, &[1.0], 1.0, &[1.0], 1.0, 1.0).unwrap_err();
        assert_eq!(e.id, "patworks:monitoring:KalmanNonFinite");
    }

    #[test]
    fn model_closed_forms() {
        let cv = KalmanModel::new("constantVelocity", 0.3).unwrap();
        assert_eq!(cv.transition(0.5).data, vec![1.0, 0.5, 0.0, 1.0]);
        let q = cv.process_noise(0.5).data;
        for (a, b) in q.iter().zip([0.0125, 0.0375, 0.0375, 0.15]) {
            assert!((a - b).abs() <= 1e-15 * b);
        }
        let rw = KalmanModel::new("randomWalk", 0.3).unwrap();
        assert_eq!(rw.process_noise(0.5).data, vec![0.15]);
        assert_eq!(
            KalmanModel::new("constantAcceleration", 1.0)
                .unwrap_err()
                .id,
            "MATLAB:validators:mustBeMember"
        );
        assert_eq!(
            KalmanModel::new("randomWalk", -1.0).unwrap_err().id,
            "MATLAB:validators:mustBeNonnegative"
        );
    }

    #[test]
    fn eigenvalues_of_symmetric() {
        let a = m(3, 3, &[4.0, 1.0, 0.5, 1.0, 3.0, 0.2, 0.5, 0.2, 1.0]);
        let mut l = symmetric_eigenvalues(&a);
        l.sort_by(f64::total_cmp);
        // numpy.linalg.eigvalsh of the same matrix.
        let expected = [0.9180705192718057, 2.387646931466557, 4.694282549261636];
        for (a, b) in l.iter().zip(expected) {
            assert!((a - b).abs() < 1e-13, "{a} {b}");
        }
    }
}
