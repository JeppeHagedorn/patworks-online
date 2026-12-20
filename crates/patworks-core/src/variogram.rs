//! `patworks.monitoring.variogram`: the process variogram of a series in
//! process order and Gy's sampling-error variances (theory of sampling; Gy
//! 1998, Esbensen et al. 2007, Minkkinen 2004).
//!
//! Heterogeneity contributions `h = (a - LotMean) .* Mass/mean(Mass)`
//! (divided by LotMean when relative); `V(j) = sum((h(q+j) - h(q))^2) /
//! (2 (N - j))`; the nugget is the intercept of a least-squares line through
//! the first NuggetLags points (zero when negative); the error variances are
//! the auxiliary functions of the broken line through (0, Nugget) and
//! (j, V(j)), integrated exactly. One series per column.

use crate::error::{Error, Result};
use crate::matrix::Mat;

fn invalid(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// `variogram` options (defaults: floor(N/2), true, equal, 5, 1, 1).
#[derive(Clone, Debug, PartialEq)]
pub struct VariogramOptions {
    pub max_lag: Option<usize>,
    pub relative: bool,
    /// One positive mass per increment, or None for equal masses.
    pub mass: Option<Vec<f64>>,
    pub nugget_lags: usize,
    pub spacing: f64,
    pub num_increments: usize,
}

impl Default for VariogramOptions {
    fn default() -> Self {
        VariogramOptions {
            max_lag: None,
            relative: true,
            mass: None,
            nugget_lags: 5,
            spacing: 1.0,
            num_increments: 1,
        }
    }
}

/// The result, one column per series (matrices MaxLag x p).
#[derive(Clone, Debug)]
pub struct Variogram {
    pub lag: Vec<usize>,
    pub v: Mat,
    pub num_pairs: Vec<usize>,
    pub nugget: Vec<f64>,
    pub nugget_truncated: Vec<bool>,
    pub sill: Vec<f64>,
    /// NaN where V never reaches the sill.
    pub range: Vec<f64>,
    pub systematic: Mat,
    pub stratified: Mat,
    pub random: Vec<f64>,
    pub lot_mean: Vec<f64>,
    /// N x p.
    pub heterogeneity: Mat,
    pub nugget_lags: usize,
}

/// The variogram of the columns of `a` (N x p, rows in process order).
pub fn variogram(a: &Mat, options: &VariogramOptions) -> Result<Variogram> {
    let (n, p) = (a.rows, a.cols);
    if n == 0 || p == 0 {
        return Err(invalid(
            "MATLAB:validators:mustBeNonempty",
            "The series must not be empty.",
        ));
    }
    if !a.is_finite() {
        return Err(invalid(
            "MATLAB:validators:mustBeFinite",
            "The series must be finite (no NaN or Inf).",
        ));
    }
    if options.nugget_lags < 2 {
        return Err(invalid(
            "MATLAB:validators:mustBeGreaterThanOrEqual",
            "NuggetLags must be a whole number of at least 2.",
        ));
    }
    if !(options.spacing.is_finite() && options.spacing > 0.0) {
        return Err(invalid(
            "MATLAB:validators:mustBePositive",
            "Spacing must be a positive finite number.",
        ));
    }
    if options.num_increments == 0 {
        return Err(invalid(
            "MATLAB:validators:mustBePositive",
            "NumIncrements must be a positive whole number.",
        ));
    }
    if n < 4 {
        return Err(invalid(
            "patworks:monitoring:VariogramLength",
            format!("A variogram needs at least four successive values; {n} were given."),
        ));
    }
    let max_lag = options.max_lag.unwrap_or(n / 2);
    if max_lag < 2 || max_lag > n - 1 {
        return Err(invalid(
            "patworks:monitoring:VariogramMaxLag",
            format!("MaxLag must lie between 2 and N - 1 = {}.", n - 1),
        ));
    }
    let mass = match &options.mass {
        None => vec![1.0; n],
        Some(m) => {
            if m.iter().any(|v| !(v.is_finite() && *v > 0.0)) {
                return Err(invalid(
                    "MATLAB:validators:mustBePositive",
                    "Mass must hold positive finite values.",
                ));
            }
            if m.len() != n {
                return Err(invalid(
                    "patworks:monitoring:VariogramMass",
                    format!("Mass must hold one positive value per increment ({n})."),
                ));
            }
            m.clone()
        }
    };
    let mass_total: f64 = mass.iter().sum();
    let mass_mean = mass_total / n as f64;
    let mut lot_mean = vec![0.0; p];
    for i in 0..n {
        for (l, v) in lot_mean.iter_mut().zip(a.row(i)) {
            *l += mass[i] * v;
        }
    }
    lot_mean.iter_mut().for_each(|l| *l /= mass_total);
    if options.relative && lot_mean.iter().any(|&l| l == 0.0) {
        return Err(invalid(
            "patworks:monitoring:VariogramZeroMean",
            "Relative=true needs a lot mean different from zero; use Relative=false.",
        ));
    }
    let mut h = Mat::zeros(n, p);
    for i in 0..n {
        let weight = mass[i] / mass_mean;
        for j in 0..p {
            let mut value = (a.get(i, j) - lot_mean[j]) * weight;
            if options.relative {
                value /= lot_mean[j];
            }
            h.data[i * p + j] = value;
        }
    }
    let mut v = Mat::zeros(max_lag, p);
    for lag in 1..=max_lag {
        for j in 0..p {
            let mut sum = 0.0;
            for q in 0..n - lag {
                let d = h.get(q + lag, j) - h.get(q, j);
                sum += d * d;
            }
            v.data[(lag - 1) * p + j] = sum / (2 * (n - lag)) as f64;
        }
    }
    // Least-squares line through (j, V(j)), j = 1..L.
    let l = options.nugget_lags.min(max_lag);
    let mut nugget = vec![0.0; p];
    let mut truncated = vec![false; p];
    let xbar = (l + 1) as f64 / 2.0;
    let sxx: f64 = (1..=l).map(|j| (j as f64 - xbar) * (j as f64 - xbar)).sum();
    for j in 0..p {
        let ybar = (0..l).map(|k| v.get(k, j)).sum::<f64>() / l as f64;
        let sxy: f64 = (0..l)
            .map(|k| ((k + 1) as f64 - xbar) * (v.get(k, j) - ybar))
            .sum();
        let intercept = ybar - sxy / sxx * xbar;
        truncated[j] = intercept < 0.0;
        nugget[j] = intercept.max(0.0);
    }
    let sill: Vec<f64> = (0..p)
        .map(|j| (0..n).map(|i| h.get(i, j) * h.get(i, j)).sum::<f64>() / (n - 1) as f64)
        .collect();
    let range: Vec<f64> = (0..p)
        .map(|j| {
            if sill[j] > 0.0 {
                (0..max_lag)
                    .find(|&k| v.get(k, j) >= sill[j])
                    .map_or(f64::NAN, |k| (k + 1) as f64 * options.spacing)
            } else {
                f64::NAN
            }
        })
        .collect();
    let increments = options.num_increments as f64;
    let mut systematic = Mat::zeros(max_lag, p);
    let mut stratified = Mat::zeros(max_lag, p);
    for j in 0..p {
        // nodes(0) = nugget, nodes(k) = V(k).
        let nodes: Vec<f64> = std::iter::once(nugget[j])
            .chain((0..max_lag).map(|k| v.get(k, j)))
            .collect();
        let mut s = vec![0.0; max_lag + 1];
        for k in 0..max_lag {
            s[k + 1] = s[k] + (nodes[k] + nodes[k + 1]) / 2.0;
        }
        let mut double = 0.0;
        for lag in 1..=max_lag {
            let k = lag - 1;
            double += s[k] + nodes[k] / 3.0 + nodes[k + 1] / 6.0;
            let w_prime = 2.0 * double / (lag * lag) as f64;
            let half = lag / 2;
            let mut half_integral = s[half];
            if lag % 2 == 1 {
                let (left, right) = (nodes[half], nodes[half + 1]);
                half_integral += left / 2.0 + (right - left) / 8.0;
            }
            let w_half = half_integral / (lag as f64 / 2.0);
            systematic.data[k * p + j] = (2.0 * w_half - w_prime) / increments;
            stratified.data[k * p + j] = w_prime / increments;
        }
    }
    Ok(Variogram {
        lag: (1..=max_lag).collect(),
        v,
        num_pairs: (1..=max_lag).map(|lag| n - lag).collect(),
        nugget,
        nugget_truncated: truncated,
        random: sill.iter().map(|s| s / increments).collect(),
        sill,
        range,
        systematic,
        stratified,
        lot_mean,
        heterogeneity: h,
        nugget_lags: l,
    })
}
