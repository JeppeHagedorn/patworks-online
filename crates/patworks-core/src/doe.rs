//! `patworks.doe`: polynomial model matrices of designed runs, their
//! diagnostics, ordinary least-squares response surfaces with Student-t
//! intervals, bounded desirability, and ASCA (ANOVA-simultaneous component
//! analysis; Smilde et al. 2005, Jansen et al. 2005).
//!
//! Factor coding (`FactorSchema.encode`) happens in `web/patworks.js`; this
//! module starts from the coded settings: continuous factors in [-1, 1],
//! mixture fractions as they are, categorical factors as 1-based level
//! indices.
//!
//! Linear algebra is this crate's: singular values by one-sided Jacobi
//! ([`svd_partial`]), the R factor by an unpivoted Householder QR (as MATLAB's
//! `qr(C, 0)`; only products that do not depend on its signs are reported).
//! ASCA's components follow the sign convention of this crate's PCA (the
//! loading of largest magnitude is positive); MATLAB's `svd` signs are
//! LAPACK's.

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::specfun::beta_inc_inv;
use crate::svd::svd_partial;

/// MATLAB `eps(x)`: the spacing of doubles at |x|.
pub fn eps(x: f64) -> f64 {
    let x = x.abs();
    if !x.is_finite() {
        return f64::NAN;
    }
    if x < f64::MIN_POSITIVE {
        return f64::from_bits(1); // 2^-1074
    }
    let exponent = ((x.to_bits() >> 52) & 0x7ff) as i32 - 1023;
    2f64.powi(exponent - 52)
}

// ------------------------------------------------------------ model matrix

/// A factor as the model matrix needs it.
#[derive(Clone, Debug, PartialEq)]
pub enum FactorKind {
    Continuous,
    /// Mixture fraction in the named sum-to-one group.
    Mixture(String),
    /// Categorical with these level labels (the first is the reference).
    Categorical(Vec<String>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Factor {
    pub name: String,
    pub kind: FactorKind,
}

/// `Model`: the default term set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Model {
    Linear,
    Interactions,
    Quadratic,
}

impl Model {
    pub fn parse(text: &str) -> Result<Model> {
        match text {
            "linear" => Ok(Model::Linear),
            "interactions" => Ok(Model::Interactions),
            "quadratic" => Ok(Model::Quadratic),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!(
                    "Model must be \"linear\", \"interactions\" or \"quadratic\"; got \"{text}\"."
                ),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Model::Linear => "linear",
            Model::Interactions => "interactions",
            Model::Quadratic => "quadratic",
        }
    }
}

/// `[C, INFO] = modelMatrix(...)`.
#[derive(Clone, Debug, PartialEq)]
pub struct ModelMatrix {
    pub matrix: Mat,
    /// Exponent rows, one per term, over the basis.
    pub terms: Vec<Vec<u32>>,
    pub term_names: Vec<String>,
    pub basis_names: Vec<String>,
    /// 1-based factor of each basis column.
    pub basis_factor_indices: Vec<usize>,
    pub dropped_mixture_factors: Vec<String>,
}

fn terms_error() -> Error {
    Error::new(
        "patworks:doe:ModelTerms",
        "Terms must be unique nonnegative integer exponent rows over the reported basis.",
    )
}

/// The mixture factor left out of each group (its last member; groups in
/// order of first appearance).
pub fn dropped_mixture_factors(factors: &[Factor]) -> Vec<String> {
    let mut groups: Vec<&str> = Vec::new();
    for f in factors {
        if let FactorKind::Mixture(g) = &f.kind {
            if !groups.contains(&g.as_str()) {
                groups.push(g);
            }
        }
    }
    groups
        .iter()
        .map(|g| {
            factors
                .iter()
                .filter(|f| matches!(&f.kind, FactorKind::Mixture(h) if h == g))
                .last()
                .map(|f| f.name.clone())
                .unwrap_or_default()
        })
        .collect()
}

/// `modelMatrix(schema, runs, Model=, Terms=)` from coded settings
/// (`coded` has one column per factor). `terms`: explicit exponent rows over
/// the basis, or `None` for the model's default set.
pub fn model_matrix(
    coded: &Mat,
    factors: &[Factor],
    model: Model,
    terms: Option<&[Vec<f64>]>,
) -> Result<ModelMatrix> {
    if coded.cols != factors.len() {
        return Err(Error::new(
            "patworks:doe:FactorNames",
            "Run columns must match the declared factor names.",
        ));
    }
    let n = coded.rows;
    let dropped = dropped_mixture_factors(factors);
    let mut basis: Vec<Vec<f64>> = Vec::new();
    let mut names: Vec<String> = Vec::new();
    let mut source: Vec<usize> = Vec::new();
    let mut category: Vec<bool> = Vec::new();
    for (k, f) in factors.iter().enumerate() {
        if dropped.contains(&f.name) {
            continue;
        }
        let value = coded.column(k);
        match &f.kind {
            FactorKind::Categorical(levels) => {
                for (level, label) in levels.iter().enumerate().skip(1) {
                    basis.push(
                        value
                            .iter()
                            .map(|&v| if v == (level + 1) as f64 { 1.0 } else { 0.0 })
                            .collect(),
                    );
                    names.push(format!("{}={}", f.name, label));
                    source.push(k + 1);
                    category.push(true);
                }
            }
            _ => {
                basis.push(value);
                names.push(f.name.clone());
                source.push(k + 1);
                category.push(false);
            }
        }
    }
    let d = basis.len();
    let terms: Vec<Vec<u32>> = match terms {
        None => {
            let mut t = vec![vec![0u32; d]];
            for j in 0..d {
                let mut row = vec![0; d];
                row[j] = 1;
                t.push(row);
            }
            if model != Model::Linear {
                for left in 0..d {
                    for right in left + 1..d {
                        if category[left] && category[right] && source[left] == source[right] {
                            continue;
                        }
                        let mut row = vec![0; d];
                        row[left] = 1;
                        row[right] = 1;
                        t.push(row);
                    }
                }
            }
            if model == Model::Quadratic {
                for j in 0..d {
                    if category[j] {
                        continue;
                    }
                    let mut row = vec![0; d];
                    row[j] = 2;
                    t.push(row);
                }
            }
            t
        }
        Some(rows) => {
            let mut t = Vec::with_capacity(rows.len());
            for row in rows {
                if row.len() != d
                    || row
                        .iter()
                        .any(|&e| !e.is_finite() || e < 0.0 || e.fract() != 0.0 || e > 1e6)
                {
                    return Err(terms_error());
                }
                t.push(row.iter().map(|&e| e as u32).collect::<Vec<u32>>());
            }
            for a in 0..t.len() {
                for b in a + 1..t.len() {
                    if t[a] == t[b] {
                        return Err(terms_error());
                    }
                }
            }
            t
        }
    };
    let q = terms.len();
    let mut matrix = Mat::zeros(n, q);
    let mut term_names = Vec::with_capacity(q);
    for (j, row) in terms.iter().enumerate() {
        let mut column = vec![1.0; n];
        let mut parts = Vec::new();
        for (c, &power) in row.iter().enumerate() {
            if power == 0 {
                continue;
            }
            for (value, b) in column.iter_mut().zip(&basis[c]) {
                *value *= if power == 1 { *b } else { b.powf(power as f64) };
            }
            parts.push(if power > 1 {
                format!("{}^{}", names[c], power)
            } else {
                names[c].clone()
            });
        }
        for i in 0..n {
            matrix.data[i * q + j] = column[i];
        }
        term_names.push(if parts.is_empty() {
            "Intercept".to_string()
        } else {
            parts.join(":")
        });
    }
    Ok(ModelMatrix {
        matrix,
        terms,
        term_names,
        basis_names: names,
        basis_factor_indices: source,
        dropped_mixture_factors: dropped,
    })
}

// ------------------------------------------------------------ QR, rank

/// Unpivoted Householder QR of an m x q matrix (m >= q): R and Q' b.
struct Householder {
    vectors: Vec<Vec<f64>>,
    betas: Vec<f64>,
    /// q x q, row-major, upper triangular.
    r: Vec<f64>,
    q: usize,
}

impl Householder {
    fn new(a: &Mat) -> Householder {
        let (m, q) = (a.rows, a.cols);
        let mut columns: Vec<Vec<f64>> = (0..q).map(|j| a.column(j)).collect();
        let mut vectors = Vec::with_capacity(q);
        let mut betas = Vec::with_capacity(q);
        let mut r = vec![0.0; q * q];
        for j in 0..q.min(m) {
            let x = columns[j][j..].to_vec();
            let norm = dot(&x, &x).sqrt();
            let mut v = x.clone();
            let beta = if norm == 0.0 {
                0.0
            } else {
                let alpha = if x[0] > 0.0 { -norm } else { norm };
                v[0] -= alpha;
                2.0 / dot(&v, &v)
            };
            for column in columns.iter_mut().skip(j) {
                let tail = &mut column[j..];
                let projection = beta * dot(&v, tail);
                for (t, vi) in tail.iter_mut().zip(&v) {
                    *t -= projection * vi;
                }
            }
            for c in j..q {
                r[j * q + c] = columns[c][j];
            }
            vectors.push(v);
            betas.push(beta);
        }
        Householder {
            vectors,
            betas,
            r,
            q,
        }
    }

    /// The first q entries of Q' b.
    fn qt(&self, b: &[f64]) -> Vec<f64> {
        let mut work = b.to_vec();
        for (j, (v, beta)) in self.vectors.iter().zip(&self.betas).enumerate() {
            let tail = &mut work[j..];
            let projection = beta * dot(v, tail);
            for (t, vi) in tail.iter_mut().zip(v) {
                *t -= projection * vi;
            }
        }
        work.truncate(self.q);
        work
    }

    /// R \ z.
    fn back(&self, z: &[f64]) -> Vec<f64> {
        let q = self.q;
        let mut x = vec![0.0; q];
        for i in (0..q).rev() {
            let mut value = z[i];
            for c in i + 1..q {
                value -= self.r[i * q + c] * x[c];
            }
            x[i] = value / self.r[i * q + i];
        }
        x
    }
}

/// `sum((M / R).^2, 2)` for an upper-triangular q x q `r` (row-major).
fn row_leverage(m: &Mat, r: &[f64]) -> Vec<f64> {
    let q = m.cols;
    (0..m.rows)
        .map(|i| {
            // z R = m_i: forward substitution on R'.
            let row = m.row(i);
            let mut z = vec![0.0; q];
            for c in 0..q {
                let mut value = row[c];
                for k in 0..c {
                    value -= z[k] * r[k * q + c];
                }
                z[c] = value / r[c * q + c];
            }
            dot(&z, &z)
        })
        .collect()
}

/// All singular values (descending) and the rank at MATLAB's tolerance
/// `max(size) * eps(max([s; 1]))`.
fn singular_rank(m: &Mat) -> (Vec<f64>, usize, f64) {
    let s = if m.rows == 0 || m.cols == 0 {
        Vec::new()
    } else {
        svd_partial(m, 0).s
    };
    let largest = s.iter().cloned().fold(1.0, f64::max);
    let tolerance = m.rows.max(m.cols) as f64 * eps(largest);
    let rank = s.iter().filter(|&&v| v > tolerance).count();
    (s, rank, tolerance)
}

// ------------------------------------------------------------ response surface

/// `ResponseSurfaceModel` (one or more responses): OLS on the model matrix.
#[derive(Clone, Debug, PartialEq)]
pub struct ResponseSurface {
    /// q x r, row-major.
    pub coefficients: Mat,
    pub dfe: i64,
    /// One per response; NaN when DFE is 0.
    pub residual_variance: Vec<f64>,
    pub residuals: Mat,
    pub fitted: Mat,
    pub rank: usize,
    pub condition_number: f64,
    /// q x q upper triangular, row-major (signs as an unpivoted Householder QR).
    pub r_factor: Vec<f64>,
}

/// `predict`'s results.
#[derive(Clone, Debug, PartialEq)]
pub struct SurfacePrediction {
    pub prediction: Mat,
    pub lower: Mat,
    pub upper: Mat,
    pub leverage: Vec<f64>,
    pub alpha: f64,
    pub critical_value: f64,
    pub uncertainty_defined: bool,
}

impl ResponseSurface {
    /// Fit `y` (runs x responses) on the model matrix.
    pub fn fit(matrix: &Mat, y: &Mat) -> Result<ResponseSurface> {
        if y.rows != matrix.rows || y.cols == 0 {
            return Err(Error::new(
                "patworks:doe:ResponseSize",
                "Supply one finite response row per design run.",
            ));
        }
        if !y.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Responses must be finite.",
            ));
        }
        let (s, rank, _) = singular_rank(matrix);
        if rank != matrix.cols {
            return Err(Error::new(
                "patworks:doe:RankDeficient",
                "Response surface terms are aliased; inspect design diagnostics.",
            ));
        }
        let qr = Householder::new(matrix);
        let (n, q, r) = (matrix.rows, matrix.cols, y.cols);
        let mut coefficients = Mat::zeros(q, r);
        for k in 0..r {
            let b = qr.back(&qr.qt(&y.column(k)));
            for j in 0..q {
                coefficients.data[j * r + k] = b[j];
            }
        }
        let mut fitted = Mat::zeros(n, r);
        let mut residuals = Mat::zeros(n, r);
        for i in 0..n {
            for k in 0..r {
                let f: f64 = (0..q)
                    .map(|j| matrix.get(i, j) * coefficients.get(j, k))
                    .sum();
                fitted.data[i * r + k] = f;
                residuals.data[i * r + k] = y.get(i, k) - f;
            }
        }
        let dfe = n as i64 - q as i64;
        let residual_variance = (0..r)
            .map(|k| {
                if dfe > 0 {
                    residuals.column(k).iter().map(|e| e * e).sum::<f64>() / dfe as f64
                } else {
                    f64::NAN
                }
            })
            .collect();
        Ok(ResponseSurface {
            coefficients,
            dfe,
            residual_variance,
            residuals,
            fitted,
            rank,
            condition_number: s[0] / s[s.len() - 1],
            r_factor: qr.r,
        })
    }

    /// `predict(model, runs, Confidence=, Interval=)` on the runs' model
    /// matrix; `prediction_interval` adds 1 to the leverage.
    pub fn predict(
        &self,
        matrix: &Mat,
        confidence: f64,
        prediction_interval: bool,
    ) -> Result<SurfacePrediction> {
        if !(confidence > 0.0 && confidence < 1.0) {
            return Err(Error::new(
                "MATLAB:validators:mustBeGreaterThan",
                "Confidence must be between 0 and 1 (exclusive).",
            ));
        }
        let q = self.coefficients.rows;
        if matrix.cols != q {
            return Err(Error::new(
                "patworks:doe:ModelTerms",
                "The runs' model matrix has another number of terms than the model.",
            ));
        }
        let r = self.coefficients.cols;
        let n = matrix.rows;
        // Exactly the earlier default 0.05 (1 - 0.95 differs by one ulp).
        let alpha = if confidence == 0.95 {
            0.05
        } else {
            1.0 - confidence
        };
        let mut prediction = Mat::zeros(n, r);
        for i in 0..n {
            for k in 0..r {
                prediction.data[i * r + k] = (0..q)
                    .map(|j| matrix.get(i, j) * self.coefficients.get(j, k))
                    .sum();
            }
        }
        let leverage = row_leverage(matrix, &self.r_factor);
        let defined = self.dfe > 0;
        let mut lower = Mat::new(n, r, vec![f64::NAN; n * r])?;
        let mut upper = lower.clone();
        let mut critical = f64::NAN;
        if defined {
            let dfe = self.dfe as f64;
            let tail = beta_inc_inv(alpha, dfe / 2.0, 0.5);
            critical = (dfe * (1.0 / tail - 1.0)).sqrt();
            for i in 0..n {
                let factor = leverage[i] + if prediction_interval { 1.0 } else { 0.0 };
                for k in 0..r {
                    let half = critical * (factor * self.residual_variance[k]).sqrt();
                    let p = prediction.data[i * r + k];
                    lower.data[i * r + k] = p - half;
                    upper.data[i * r + k] = p + half;
                }
            }
        }
        Ok(SurfacePrediction {
            prediction,
            lower,
            upper,
            leverage,
            alpha,
            critical_value: critical,
            uncertainty_defined: defined,
        })
    }
}

// ------------------------------------------------------------ diagnostics

/// `patworks.doe.diagnostics` of a plan's model matrix.
#[derive(Clone, Debug, PartialEq)]
pub struct DesignDiagnostics {
    pub rank: usize,
    pub num_terms: usize,
    pub num_runs: usize,
    pub residual_degrees_of_freedom: i64,
    pub is_full_rank: bool,
    pub condition_number: f64,
    pub singular_values: Vec<f64>,
    /// q x (q - rank): an orthonormal basis of the terms' null space; each
    /// column's entry of largest magnitude is positive (any orthonormal basis
    /// of that space is as valid: compare projectors).
    pub alias_directions: Mat,
    /// q x q.
    pub normalized_term_gram: Mat,
    /// Empty without prediction runs; NaN when not full rank.
    pub prediction_variance: Vec<f64>,
    /// NaN when not full rank.
    pub leverage: Vec<f64>,
    pub log_det_information: f64,
}

/// An orthonormal basis of the complement of the columns of `v` (n x r,
/// orthonormal) in R^n: Gram-Schmidt (twice) of the unit vectors.
fn complement(v: &Mat) -> Mat {
    let n = v.rows;
    let mut basis: Vec<Vec<f64>> = (0..v.cols).map(|j| v.column(j)).collect();
    let mut found: Vec<Vec<f64>> = Vec::new();
    let mut unit = 0;
    while basis.len() < n && unit < n {
        let mut e = vec![0.0; n];
        e[unit] = 1.0;
        unit += 1;
        for _ in 0..2 {
            for b in &basis {
                let p = dot(&e, b);
                for (x, y) in e.iter_mut().zip(b) {
                    *x -= p * y;
                }
            }
        }
        let norm = dot(&e, &e).sqrt();
        if norm > 1e-8 {
            e.iter_mut().for_each(|x| *x /= norm);
            let mut best = 0;
            for (k, x) in e.iter().enumerate() {
                if x.abs() > e[best].abs() + 1e-12 {
                    best = k;
                }
            }
            if e[best] < 0.0 {
                e.iter_mut().for_each(|x| *x = -*x);
            }
            basis.push(e.clone());
            found.push(e);
        }
    }
    Mat::from_columns(n, &found)
}

/// Diagnostics of `matrix` (runs x terms); `prediction`: the model matrix
/// of prediction runs, if any.
pub fn design_diagnostics(matrix: &Mat, prediction: Option<&Mat>) -> Result<DesignDiagnostics> {
    let (m, q) = (matrix.rows, matrix.cols);
    let (s, rank, _) = singular_rank(matrix);
    let full = rank == q;
    // Right singular vectors of the nonzero singular values, then the rest.
    let v = if rank > 0 {
        svd_partial(matrix, rank).v
    } else {
        Mat::zeros(q, 0)
    };
    let aliases = complement(&v);
    let mut condition = f64::INFINITY;
    let mut leverage = vec![f64::NAN; m];
    let mut log_det = f64::NEG_INFINITY;
    let mut variance = Vec::new();
    if full {
        condition = s[0] / s[q - 1];
        let qr = Householder::new(matrix);
        leverage = row_leverage(matrix, &qr.r);
        log_det = 2.0 * (0..q).map(|i| qr.r[i * q + i].abs().ln()).sum::<f64>();
        if let Some(p) = prediction {
            variance = row_leverage(p, &qr.r);
        }
    } else if let Some(p) = prediction {
        variance = vec![f64::NAN; p.rows];
    }
    let norms: Vec<f64> = (0..q)
        .map(|j| {
            let c = matrix.column(j);
            dot(&c, &c).sqrt().max(f64::EPSILON)
        })
        .collect();
    let mut gram = Mat::zeros(q, q);
    for a in 0..q {
        for b in 0..q {
            let mut sum = 0.0;
            for i in 0..m {
                sum += (matrix.get(i, a) / norms[a]) * (matrix.get(i, b) / norms[b]);
            }
            gram.data[a * q + b] = sum;
        }
    }
    Ok(DesignDiagnostics {
        rank,
        num_terms: q,
        num_runs: m,
        residual_degrees_of_freedom: m as i64 - rank as i64,
        is_full_rank: full,
        condition_number: condition,
        singular_values: s,
        alias_directions: aliases,
        normalized_term_gram: gram,
        prediction_variance: variance,
        leverage,
        log_det_information: log_det,
    })
}

// ------------------------------------------------------------ desirability

/// A response's goal.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Goal {
    Maximize,
    Minimize,
    /// With its target, strictly inside the bounds.
    Target(f64),
}

fn settings(message: &str) -> Error {
    Error::new("patworks:doe:DesirabilitySettings", message)
}

/// `desirability(prediction, Goals=, Bounds=, Targets=, Weights=,
/// Importance=)`: the overall (weighted geometric mean) and individual
/// desirabilities. `bounds` holds one [low, high] per response; `weights` and
/// `importance` one positive value per response.
pub fn desirability(
    prediction: &Mat,
    goals: &[Goal],
    bounds: &[[f64; 2]],
    weights: &[f64],
    importance: &[f64],
) -> Result<(Vec<f64>, Mat)> {
    let q = prediction.cols;
    if prediction.rows == 0 || q == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Predictions must not be empty.",
        ));
    }
    if !prediction.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Predictions must be finite.",
        ));
    }
    if goals.len() != q
        || bounds.len() != q
        || bounds
            .iter()
            .any(|b| !b[0].is_finite() || !b[1].is_finite() || b[0] >= b[1])
    {
        return Err(settings(
            "Declare supported goals and finite increasing bounds per response.",
        ));
    }
    for v in weights.iter().chain(importance) {
        if !v.is_finite() || *v <= 0.0 {
            return Err(settings(
                "Weights and importance must be finite positive numeric values.",
            ));
        }
    }
    if weights.len() != q || importance.len() != q {
        return Err(settings(
            "Supply a scalar or one positive value per response.",
        ));
    }
    for (g, b) in goals.iter().zip(bounds) {
        if let Goal::Target(t) = g {
            if !t.is_finite() || *t <= b[0] || *t >= b[1] {
                return Err(settings(
                    "Every target must lie strictly inside its response bounds.",
                ));
            }
        }
    }
    let n = prediction.rows;
    let small = 32.0 * f64::EPSILON;
    let mut individual = Mat::zeros(n, q);
    for k in 0..q {
        let [low, high] = bounds[k];
        for i in 0..n {
            let value = prediction.get(i, k);
            let fraction = match goals[k] {
                Goal::Maximize => (value - low) / (high - low),
                Goal::Minimize => (high - value) / (high - low),
                Goal::Target(t) => ((value - low) / (t - low)).min((high - value) / (high - t)),
            };
            let mut f = fraction.min(1.0).max(0.0);
            if f <= small {
                f = 0.0;
            }
            if 1.0 - f <= small {
                f = 1.0;
            }
            individual.data[i * q + k] = f.powf(weights[k]);
        }
    }
    let top = importance.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let scaled: Vec<f64> = importance.iter().map(|v| v / top).collect();
    let total: f64 = scaled.iter().sum();
    let mut normalized: Vec<f64> = scaled
        .iter()
        .map(|v| (v / total).max(f64::MIN_POSITIVE))
        .collect();
    let total: f64 = normalized.iter().sum();
    normalized.iter_mut().for_each(|v| *v /= total);
    let overall = (0..n)
        .map(|i| {
            let s: f64 = (0..q)
                .map(|k| individual.get(i, k).ln() * normalized[k])
                .sum();
            s.exp()
        })
        .collect();
    Ok((overall, individual))
}

// ------------------------------------------------------------ ASCA

/// One effect of an ASCA decomposition.
#[derive(Clone, Debug, PartialEq)]
pub struct AscaEffect {
    /// "main", "interaction" or "residual".
    pub term: &'static str,
    /// 0-based factor of a main effect.
    pub factor: Option<usize>,
    pub df: i64,
    pub matrix: Mat,
    pub sum_squares: f64,
    /// NaN when the total sum of squares is 0.
    pub fraction_of_total: f64,
    pub num_components: usize,
    pub scores: Mat,
    /// p x components.
    pub loadings: Mat,
    pub singular_values: Vec<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Asca {
    pub effects: Vec<AscaEffect>,
    pub grand_mean: Vec<f64>,
    pub scale: Vec<f64>,
    /// 0-based cell of each row (`sub2ind` of the level codes).
    pub cell_index: Vec<usize>,
    pub replicates_per_cell: usize,
    pub total_sum_squares: f64,
}

/// `asca(X, design, NumComponents=, Scale=)` with the design as 0-based
/// level codes per factor (levels numbered in order of first appearance)
/// and the level counts.
pub fn asca(
    x: &Mat,
    codes: &[Vec<usize>],
    levels: &[usize],
    num_components: usize,
    scale: bool,
) -> Result<Asca> {
    let (n, p) = (x.rows, x.cols);
    if n == 0 || p == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "X must not be empty.",
        ));
    }
    if !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "X must be finite.",
        ));
    }
    if num_components < 1 {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "NumComponents must be a positive integer.",
        ));
    }
    let nf = codes.len();
    if !(nf == 1 || nf == 2) || levels.len() != nf || codes.iter().any(|c| c.len() != n) {
        return Err(Error::new(
            "patworks:doe:ASCADesign",
            "Supply one or two factor columns and one design row per spectrum.",
        ));
    }
    for (c, &l) in codes.iter().zip(levels) {
        if l < 2 {
            return Err(Error::new(
                "patworks:doe:ASCAFactor",
                "Each factor needs at least two levels.",
            ));
        }
        if c.iter().any(|&v| v >= l) {
            return Err(Error::new(
                "patworks:doe:ASCAFactor",
                "Each factor must contain one valid discrete level per row.",
            ));
        }
    }
    let cells: Vec<usize> = (0..n)
        .map(|i| {
            if nf == 2 {
                codes[0][i] + levels[0] * codes[1][i]
            } else {
                codes[0][i]
            }
        })
        .collect();
    let cell_count: usize = levels.iter().product();
    let mut counts = vec![0usize; cell_count];
    for &c in &cells {
        counts[c] += 1;
    }
    if counts.iter().any(|&c| c != counts[0] || c == 0) {
        return Err(Error::new(
            "patworks:doe:ASCABalance",
            "Classical ASCA requires all cells with equal replication.",
        ));
    }
    let means = x.column_means();
    let mut grand_mean = means.clone();
    let constant: Vec<bool> = (0..p)
        .map(|j| (0..n).all(|i| x.get(i, j) == x.get(0, j)))
        .collect();
    for j in 0..p {
        if constant[j] {
            grand_mean[j] = x.get(0, j);
        }
    }
    let mut scales = vec![1.0; p];
    if scale {
        for j in 0..p {
            if n > 1 {
                let ss: f64 = (0..n).map(|i| (x.get(i, j) - means[j]).powi(2)).sum();
                let sd = (ss / (n - 1) as f64).sqrt();
                if !constant[j] && sd != 0.0 {
                    scales[j] = sd;
                }
            }
        }
    }
    let mut centered = Mat::zeros(n, p);
    for i in 0..n {
        for j in 0..p {
            centered.data[i * p + j] = (x.get(i, j) - grand_mean[j]) / scales[j];
        }
    }
    let total: f64 = centered.data.iter().map(|v| v * v).sum();
    let tolerance = n.max(p) as f64 * eps(total.sqrt());
    let describe =
        |term: &'static str, factor: Option<usize>, df: i64, matrix: Mat| -> AscaEffect {
            let ss: f64 = matrix.data.iter().map(|v| v * v).sum();
            let fraction = if total > 0.0 { ss / total } else { f64::NAN };
            let k = n.min(p);
            let svd = svd_partial(&matrix, num_components.min(k));
            let components = num_components.min(svd.s.iter().filter(|&&s| s > tolerance).count());
            let mut scores = Mat::zeros(n, components);
            let mut loadings = Mat::zeros(p, components);
            for a in 0..components {
                let right = svd.v.column(a);
                let mut best = 0;
                for (j, v) in right.iter().enumerate() {
                    if v.abs() > right[best].abs() {
                        best = j;
                    }
                }
                let sign = if right[best] < 0.0 { -1.0 } else { 1.0 };
                for j in 0..p {
                    loadings.data[j * components + a] = sign * right[j];
                }
                for i in 0..n {
                    scores.data[i * components + a] = sign * svd.u.get(i, a) * svd.s[a];
                }
            }
            AscaEffect {
                term,
                factor,
                df,
                matrix,
                sum_squares: ss,
                fraction_of_total: fraction,
                num_components: components,
                scores,
                loadings,
                singular_values: svd.s[..components].to_vec(),
            }
        };
    let level_means = |data: &Mat, codes: &[usize], count: usize| -> Mat {
        let mut sums = vec![0.0; count * p];
        let mut sizes = vec![0usize; count];
        for i in 0..n {
            sizes[codes[i]] += 1;
            for j in 0..p {
                sums[codes[i] * p + j] += data.get(i, j);
            }
        }
        let mut out = Mat::zeros(n, p);
        for i in 0..n {
            for j in 0..p {
                out.data[i * p + j] = sums[codes[i] * p + j] / sizes[codes[i]] as f64;
            }
        }
        out
    };
    let mut residual = centered.clone();
    let mut effects = Vec::new();
    for f in 0..nf {
        let matrix = level_means(&centered, &codes[f], levels[f]);
        for (r, m) in residual.data.iter_mut().zip(&matrix.data) {
            *r -= m;
        }
        effects.push(describe("main", Some(f), levels[f] as i64 - 1, matrix));
    }
    if nf == 2 {
        let matrix = level_means(&residual, &cells, cell_count);
        for (r, m) in residual.data.iter_mut().zip(&matrix.data) {
            *r -= m;
        }
        effects.push(describe(
            "interaction",
            None,
            ((levels[0] - 1) * (levels[1] - 1)) as i64,
            matrix,
        ));
    }
    effects.push(describe(
        "residual",
        None,
        n as i64 - cell_count as i64,
        residual,
    ));
    Ok(Asca {
        effects,
        grand_mean,
        scale: scales,
        cell_index: cells,
        replicates_per_cell: counts[0],
        total_sum_squares: total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eps_matches_matlab() {
        assert_eq!(eps(1.0), f64::EPSILON);
        assert_eq!(eps(0.0), 4.9406564584124654e-324);
        assert_eq!(eps(1e-15), 1.9721522630525295e-31);
    }

    #[test]
    fn student_t_critical_value() {
        // DOEResponseSurfaceTest: t(0.975, 4).
        let tail = beta_inc_inv(0.05, 2.0, 0.5);
        let t = (4.0 * (1.0 / tail - 1.0)).sqrt();
        assert!((t - 2.7764451051977987).abs() < 1e-13, "{t}");
    }
}
