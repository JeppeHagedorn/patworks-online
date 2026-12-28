//! Orthogonal rotation of loadings, and the latent models that keep the fit
//! of the model they were rotated from. Ports of
//! `patworks.decomposition.orthomax`, `RotatedPCA` (`fromPCA`),
//! `RotatedPredictor` and of their internal functions `latentScoreMetric` and
//! `latentDiagnostics`, with the score part of `modelContributions`.
//!
//! For loadings P (p x k), scores T and an orthogonal R, `T P' = (T R)(P R)'`:
//! the fit, the residuals and everything predicted from T stay the same. What
//! changes is the share of each component, and that the rotated scores are
//! correlated, so Hotelling's T2 needs their full covariance
//! ([`LatentProjection`]).
//!
//! [`orthomax`] maximises `sum(A^4) - gamma/n sum_j (sum_i A_ij^2)^2` over R by
//! plane rotations of every pair of columns (Kaiser 1958; Clarkson and
//! Jennrich 1988), as PATworks does, which adapted it from the algorithms of
//! the chemometrics group of the University of Copenhagen
//! (third_party/NOTICE.md).

use crate::error::{Error, Result};
use crate::linear::spacing;
use crate::matrix::{dot, Mat};
use crate::outliers::{check_confidence, hotelling_limits, ModelLimits};
use crate::pca::{Pca, Solver};
use crate::regressors::linalg::{frobenius, matmul, mul_bt, transpose};
use crate::sort::order_by_f64_keys;
use crate::svd::svd_econ;

/// Which orthomax criterion: how strongly unequal columns are penalised.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum OrthomaxMethod {
    /// gamma 1: a few large loadings in each column.
    #[default]
    Varimax,
    /// gamma 0: each variable on few components.
    Quartimax,
    /// gamma k/2.
    Equamax,
    /// gamma n(k-1)/(n+k-2).
    Parsimax,
}

impl OrthomaxMethod {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "varimax" => Ok(Self::Varimax),
            "quartimax" => Ok(Self::Quartimax),
            "equamax" => Ok(Self::Equamax),
            "parsimax" => Ok(Self::Parsimax),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Method must be \"varimax\", \"quartimax\", \"equamax\" or \"parsimax\"; got \"{name}\"."),
            )),
        }
    }

    /// `resolveGamma` for loadings of `n` variables on `k` components.
    fn gamma(self, n: usize, k: usize) -> f64 {
        let (n, k) = (n as f64, k as f64);
        match self {
            Self::Varimax => 1.0,
            Self::Quartimax => 0.0,
            Self::Equamax => k / 2.0,
            Self::Parsimax if n + k > 2.0 => n * (k - 1.0) / (n + k - 2.0),
            Self::Parsimax => 0.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct OrthomaxOptions {
    pub method: OrthomaxMethod,
    /// Takes the place of the method's own weight.
    pub gamma: Option<f64>,
    /// Kaiser normalisation: every variable at unit length during the search.
    /// One that the model holds nothing of but rounding stays as it is
    /// (`held`), where PATworks leaves out only lengths of exactly zero.
    pub normalize: bool,
    pub tolerance: f64,
    pub max_iterations: usize,
}

impl Default for OrthomaxOptions {
    fn default() -> Self {
        Self {
            method: OrthomaxMethod::Varimax,
            gamma: None,
            normalize: false,
            tolerance: 1e-6,
            max_iterations: 1000,
        }
    }
}

/// What [`orthomax`] found.
#[derive(Clone, Debug)]
pub struct Orthomax {
    /// The loadings times `rotation`.
    pub rotated: Mat,
    /// k x k orthogonal.
    pub rotation: Mat,
    pub gamma: f64,
    pub converged: bool,
    /// Sweeps over all pairs of columns.
    pub iterations: usize,
    /// "criterion-tolerance", "roundoff-stagnation" or "iteration-limit".
    pub reason: &'static str,
    /// The criterion of the scaled loadings at the start and after each sweep.
    pub normalized_history: Vec<f64>,
    /// The scaled loadings times this are the loadings (1 with `normalize`).
    pub criterion_scale: f64,
}

impl Orthomax {
    /// The criterion in the units of the loadings given.
    pub fn history(&self) -> Vec<f64> {
        let s = self.criterion_scale;
        let fourth = s.powi(4);
        self.normalized_history.iter().map(|v| v * fourth).collect()
    }
}

fn range_error(message: &str) -> Error {
    Error::new("patworks:decomposition:OrthomaxRange", message)
}

/// The criterion of loadings given by columns of length `n`.
fn objective(columns: &[Vec<f64>], gamma: f64) -> Result<f64> {
    let n = columns[0].len() as f64;
    let (mut fourth, mut spread) = (0.0, 0.0);
    for column in columns {
        let mut square = 0.0;
        for v in column {
            let s = v * v;
            fourth += s * s;
            square += s;
        }
        spread += square * square;
    }
    let value = fourth - gamma / n * spread;
    if value.is_finite() {
        Ok(value)
    } else {
        Err(range_error("Criterion exceeds numeric range."))
    }
}

/// `[x y] <- [x y] [c -s; s c]`.
fn turn(columns: &mut [Vec<f64>], first: usize, second: usize, c: f64, s: f64) {
    let (head, tail) = columns.split_at_mut(second);
    for (x, y) in head[first].iter_mut().zip(tail[0].iter_mut()) {
        (*x, *y) = (c * *x + s * *y, c * *y - s * *x);
    }
}

fn columns_of(m: &Mat) -> Vec<Vec<f64>> {
    (0..m.cols).map(|j| m.column(j)).collect()
}

/// Which variables a model with these loadings (p x k) and scores (n x k; if
/// none, of unit covariance) holds more of than rounding. A constant variable
/// has loadings of zero, but those that a PCA computes are rounding of the
/// largest component, about `eps s_1 / s_a` on component a: far above the
/// rounding of the loadings themselves on the last ones. At unit length they
/// would turn the components by many degrees. What the model holds of a
/// variable, `|| T p_j ||`, is then `eps s_1` or so, and that much of the
/// whole is no variation: the limit is `p eps`, as in the rank of a matrix.
fn held(loadings: &Mat, scores: Option<&Mat>) -> Vec<bool> {
    let near_one = |m: &Mat| {
        let largest = m.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let mut m = m.clone();
        if largest > 0.0 {
            m.data.iter_mut().for_each(|v| *v /= largest);
        }
        m
    };
    let loadings = near_one(loadings);
    let spread = match scores {
        Some(t) => {
            let t = near_one(t);
            matmul(&transpose(&t), &t)
        }
        None => identity(loadings.cols),
    };
    let part = matmul(&loadings, &spread);
    let squares: Vec<f64> = (0..loadings.rows)
        .map(|j| dot(part.row(j), loadings.row(j)).max(0.0))
        .collect();
    let whole = squares.iter().sum::<f64>().sqrt();
    let rounding = loadings.rows as f64 * f64::EPSILON * whole;
    squares.iter().map(|v| v.sqrt() > rounding).collect()
}

/// Rotate the p x k `loadings` towards a simple structure.
pub fn orthomax(loadings: &Mat, options: &OrthomaxOptions) -> Result<Orthomax> {
    orthomax_of(loadings, None, options)
}

/// [`orthomax`] of the loadings of a model with these scores (n x k), which
/// tell the constant variables from the others (`held`).
pub fn orthomax_of(
    loadings: &Mat,
    scores: Option<&Mat>,
    options: &OrthomaxOptions,
) -> Result<Orthomax> {
    let (n, k) = (loadings.rows, loadings.cols);
    if n == 0 || k == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "The loadings must have at least one variable and one component.",
        ));
    }
    if !loadings.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Loadings must be finite (no NaN or Inf).",
        ));
    }
    let gamma = match options.gamma {
        None => options.method.gamma(n, k),
        Some(g) if g.is_finite() && g >= 0.0 => g,
        Some(_) => {
            return Err(Error::new(
                "patworks:decomposition:OrthomaxGamma",
                "Gamma must be a finite nonnegative numeric scalar.",
            ))
        }
    };
    let largest = loadings.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let scale = if largest == 0.0 { 1.0 } else { largest };
    let mut a = columns_of(loadings);
    a.iter_mut().flatten().for_each(|v| *v /= scale);
    let mut criterion_scale = scale;
    if options.normalize {
        let held = held(loadings, scores);
        for i in 0..n {
            let length = a.iter().map(|c| c[i] * c[i]).sum::<f64>().sqrt();
            if length > 0.0 && held[i] {
                a.iter_mut().for_each(|c| c[i] /= length);
            }
        }
        criterion_scale = 1.0;
    }
    let mut r = columns_of(&identity(k));
    let mut value = objective(&a, gamma)?;
    let mut history = vec![value];
    let mut converged = k == 1 || largest == 0.0;
    let mut iterations = 0;
    let mut reason = "criterion-tolerance";
    while !converged && iterations < options.max_iterations {
        let previous = (a.clone(), r.clone(), value);
        for first in 0..k - 1 {
            for second in first + 1..k {
                let (mut uu, mut vv, mut uv, mut su, mut sv) = (0.0, 0.0, 0.0, 0.0, 0.0);
                for (x, y) in a[first].iter().zip(&a[second]) {
                    let u = x * x - y * y;
                    let v = 2.0 * x * y;
                    uu += u * u;
                    vv += v * v;
                    uv += u * v;
                    su += u;
                    sv += v;
                }
                let cross = uv - gamma * su * sv / n as f64;
                let contrast = uu - vv - gamma * (su * su - sv * sv) / n as f64;
                let (s, c) = ((2.0 * cross).atan2(contrast) / 4.0).sin_cos();
                turn(&mut a, first, second, c, s);
                turn(&mut r, first, second, c, s);
            }
        }
        value = objective(&a, gamma)?;
        iterations += 1;
        if value < previous.2 - 64.0 * spacing(value.abs().max(previous.2.abs())) {
            (a, r, value) = previous;
            reason = "roundoff-stagnation";
            converged = true;
        } else {
            converged =
                (value - previous.2).abs() <= options.tolerance * value.abs().max(f64::EPSILON);
        }
        history.push(value);
    }
    if !converged {
        reason = "iteration-limit";
    }

    // Columns by falling sum of squares, each with a sum of cubes that is not negative.
    let turned = matmul(loadings, &Mat::from_columns(k, &r));
    let moment = |j: usize, power: i32| -> f64 {
        (0..n)
            .map(|i| (turned.get(i, j) / scale).powi(power))
            .sum::<f64>()
    };
    let falling: Vec<f64> = (0..k).map(|j| -moment(j, 2)).collect();
    let ordered: Vec<Vec<f64>> = order_with_ties(&falling, n.max(k))
        .into_iter()
        .map(|j| {
            let sign = if moment(j, 3) < 0.0 { -1.0 } else { 1.0 };
            r[j].iter().map(|v| v * sign).collect()
        })
        .collect();
    let rotation = Mat::from_columns(k, &ordered);
    let rotated = matmul(loadings, &rotation);
    if !rotated.is_finite() {
        return Err(range_error(
            "Rotated values exceed numeric range; rescale loadings.",
        ));
    }
    Ok(Orthomax {
        rotated,
        rotation,
        gamma,
        converged,
        iterations,
        reason,
        normalized_history: history,
        criterion_scale,
    })
}

/// Positions by ascending `keys`, where keys that differ by no more than the
/// rounding of a sum of `terms` count as equal and keep their order. The
/// loadings of a PCA have length 1, and so has every rotation of them: PATworks'
/// sort by length then goes by the last bits, which another order of the
/// variables or another processor changes. In exact arithmetic its rule keeps
/// the order of the columns, and so does this.
fn order_with_ties(keys: &[f64], terms: usize) -> Vec<usize> {
    let mut order = order_by_f64_keys(keys);
    let mut first = 0;
    for i in 1..=order.len() {
        let head = keys[order[first]];
        let near = 64.0 * terms as f64 * f64::EPSILON * head.abs();
        if i == order.len() || keys[order[i]] - head > near {
            crate::sort::sort_usize(&mut order[first..i]);
            first = i;
        }
    }
    order
}

fn identity(k: usize) -> Mat {
    let mut out = Mat::zeros(k, k);
    for i in 0..k {
        out.data[i * k + i] = 1.0;
    }
    out
}

/// PATworks' condition on a rotation of k components: k x k, and
/// `||R'R - I||_F <= 1e-8`.
pub fn check_rotation(r: &Mat, k: usize) -> Result<()> {
    let fits = r.rows == k && r.cols == k && r.is_finite() && {
        let mut off = matmul(&transpose(r), r);
        for (v, e) in off.data.iter_mut().zip(&identity(k).data) {
            *v -= e;
        }
        frobenius(&off) <= 1e-8
    };
    if fits {
        return Ok(());
    }
    let (rows, cols) = (r.rows, r.cols);
    Err(Error::new(
        "patworks:decomposition:RotationMatrix",
        if (rows, cols) == (k, k) {
            "Rotation must be a matching orthogonal matrix: R'R differs from the identity.".into()
        } else {
            format!("Rotation must be a matching orthogonal matrix: the model has {k} components and R is {rows} by {cols}.")
        },
    ))
}

/// A linear latent model `x = mean + scale .* (t P')`, `t = ((x - mean) ./
/// scale) W`, whose scores may be correlated.
#[derive(Clone, Debug)]
pub struct LatentProjection {
    pub mean: Vec<f64>,
    pub scale: Vec<f64>,
    /// P, p x k.
    pub loadings: Mat,
    /// W, p x k: gives the scores.
    pub projection: Mat,
    /// n x k calibration scores.
    pub scores: Mat,
    pub score_mean: Vec<f64>,
    /// k x k, on an n - 1 divisor.
    pub score_covariance: Mat,
    /// k x k, symmetric: `(t - score_mean) score_whitening` has unit covariance.
    pub score_whitening: Mat,
}

/// `latentDiagnostics`.
pub struct LatentDiagnostics {
    pub scores: Mat,
    pub reconstruction: Mat,
    pub residuals: Mat,
    pub q_residuals: Vec<f64>,
    pub hotelling_t2: Vec<f64>,
}

/// `modelContributions`: Q and T2 over the variables.
pub struct LatentContributions {
    /// Residuals in the units of the model's input, n x p.
    pub q_amplitude: Mat,
    /// n x p, dimensionless.
    pub t2_amplitude: Mat,
    pub scores: Mat,
}

/// Sum of squares of each row.
pub fn row_squares(m: &Mat) -> Vec<f64> {
    (0..m.rows).map(|i| dot(m.row(i), m.row(i))).collect()
}

/// `v * diag(d) * v'`.
fn weighted_outer(v: &Mat, d: &[f64]) -> Mat {
    let mut left = v.clone();
    for i in 0..v.rows {
        for (x, w) in left.row_mut(i).iter_mut().zip(d) {
            *x *= w;
        }
    }
    mul_bt(&left, v)
}

impl LatentProjection {
    /// The model with the metric of its scores (`latentScoreMetric`), which
    /// must vary in every direction.
    pub fn new(
        mean: Vec<f64>,
        scale: Vec<f64>,
        loadings: Mat,
        projection: Mat,
        scores: Mat,
    ) -> Result<Self> {
        let (n, k) = (scores.rows, scores.cols);
        let score_mean = scores.column_means();
        let mut centered = scores.clone();
        for i in 0..n {
            for (v, m) in centered.row_mut(i).iter_mut().zip(&score_mean) {
                *v -= m;
            }
        }
        // At a power of two near the largest score, so that no square leaves
        // the range; exact, so ordinary scores give the same numbers.
        let largest = centered.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let unit = if largest > 0.0 && largest.is_finite() {
            2f64.powi((largest.log2().round() as i32).clamp(-1000, 1000))
        } else {
            1.0
        };
        centered.data.iter_mut().for_each(|v| *v /= unit);
        let short = |found: String| {
            Err(Error::new(
                "patworks:decomposition:LatentRank",
                format!("Retained latent scores must have independent positive-variance columns: {found}"),
            ))
        };
        if n <= k || k == 0 {
            return short(format!("{n} samples can determine {} components at most, not {k}; take fewer components, or more samples.", n.saturating_sub(1)));
        }
        let svd = svd_econ(&centered);
        let cut = n as f64 * spacing(svd.s[0]);
        let vary = svd.s.iter().filter(|v| **v > cut).count();
        if vary < k {
            return short(match vary {
                0 => format!("the scores of these {n} samples do not differ."),
                1 => format!("in these {n} samples the scores of the {k} components vary in 1 direction only; take 1 component."),
                _ => format!("in these {n} samples the scores of the {k} components vary in {vary} directions only; take {vary} components or fewer."),
            });
        }
        let dof = (n - 1) as f64;
        let s: Vec<f64> = svd.s.iter().map(|v| v * unit).collect();
        let variance: Vec<f64> = s.iter().map(|v| v * v / dof).collect();
        if variance.iter().any(|v| !v.is_finite() || *v == 0.0) {
            return Err(Error::new(
                "patworks:decomposition:LatentRange",
                "Score covariance exceeds numeric range; rescale data.",
            ));
        }
        let inverse: Vec<f64> = s.iter().map(|v| dof.sqrt() / v).collect();
        Ok(Self {
            score_covariance: weighted_outer(&svd.v, &variance),
            score_whitening: weighted_outer(&svd.v, &inverse),
            mean,
            scale,
            loadings,
            projection,
            scores,
            score_mean,
        })
    }

    /// The latent model `loadings, projection, scores` turned by `r`: the
    /// same fit in other coordinates.
    pub fn rotated(
        mean: Vec<f64>,
        scale: Vec<f64>,
        loadings: &Mat,
        projection: &Mat,
        scores: &Mat,
        r: &Mat,
    ) -> Result<Self> {
        check_rotation(r, loadings.cols)?;
        Self::new(
            mean,
            scale,
            matmul(loadings, r),
            matmul(projection, r),
            matmul(scores, r),
        )
    }

    pub fn num_components(&self) -> usize {
        self.loadings.cols
    }

    /// The variances of the scores (the diagonal of their covariance).
    pub fn explained_variance(&self) -> Vec<f64> {
        let k = self.num_components();
        (0..k).map(|j| self.score_covariance.get(j, j)).collect()
    }

    /// Scores of new rows.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        if x.cols != self.mean.len() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.mean.len(),
                    x.cols
                ),
            ));
        }
        Ok(matmul(
            &crate::regressors::linalg::standardize(x, &self.mean, &self.scale),
            &self.projection,
        ))
    }

    /// The limits of T², Q and DModX (`HotellingT2`, `QResiduals`, `DModX`):
    /// T² sums over every component, as the metric of the scores has full
    /// rank; Q and DModX are set by the rows `xcal`.
    pub fn limits(&self, xcal: &Mat, mean_centered: bool, confidence: f64) -> Result<ModelLimits> {
        check_confidence(confidence)?;
        let k = self.num_components();
        let (own, new) = hotelling_limits(self.scores.rows, k, confidence);
        let residual = self.diagnostics(xcal)?.residuals;
        ModelLimits::of_residuals(&residual, xcal, [new, own], k, mean_centered, confidence)
    }

    /// Rows from scores.
    pub fn inverse_transform(&self, scores: &Mat) -> Result<Mat> {
        if scores.cols != self.num_components() {
            return Err(Error::new(
                "patworks:decomposition:ScoreSize",
                format!(
                    "Scores have the wrong width: {} columns for {} components.",
                    scores.cols,
                    self.num_components()
                ),
            ));
        }
        let mut out = mul_bt(scores, &self.loadings);
        for i in 0..out.rows {
            for ((v, s), m) in out.row_mut(i).iter_mut().zip(&self.scale).zip(&self.mean) {
                *v = *v * s + m;
            }
        }
        Ok(out)
    }

    /// `(scores - score_mean) score_whitening`.
    fn whitened(&self, scores: &Mat) -> Mat {
        let ones = vec![1.0; scores.cols];
        matmul(
            &crate::regressors::linalg::standardize(scores, &self.score_mean, &ones),
            &self.score_whitening,
        )
    }

    /// Reconstruction, Q in the units of the input, and T2 with the full
    /// covariance of the calibration scores.
    pub fn diagnostics(&self, x: &Mat) -> Result<LatentDiagnostics> {
        let scores = self.transform(x)?;
        let reconstruction = self.inverse_transform(&scores)?;
        let mut residuals = x.clone();
        for (r, v) in residuals.data.iter_mut().zip(&reconstruction.data) {
            *r -= v;
        }
        Ok(LatentDiagnostics {
            q_residuals: row_squares(&residuals),
            hotelling_t2: row_squares(&self.whitened(&scores)),
            scores,
            reconstruction,
            residuals,
        })
    }

    /// Q and T2 split over the variables: the whitened scores times the
    /// orthonormal polar factor of the loadings, as PATworks allots T2.
    pub fn contributions(&self, x: &Mat) -> Result<LatentContributions> {
        let d = self.diagnostics(x)?;
        let svd = svd_econ(&self.loadings);
        let cut = self.loadings.rows.max(self.loadings.cols) as f64 * spacing(svd.s[0]);
        if svd.s.iter().any(|s| *s <= cut) {
            return Err(Error::new(
                "patworks:diagnostics:RankDeficientLoadings",
                "A wavelength T2 decomposition requires independent retained loadings.",
            ));
        }
        let polar = mul_bt(&svd.v, &svd.u);
        Ok(LatentContributions {
            t2_amplitude: matmul(&self.whitened(&d.scores), &polar),
            q_amplitude: d.residuals,
            scores: d.scores,
        })
    }
}

/// `RotatedPCA.fit`: the exact PCA of `x`, and the rotation of its loadings.
/// The model, the rotation and the shares of the total variance.
pub fn rotated_pca(
    x: &Mat,
    num_components: usize,
    options: &OrthomaxOptions,
) -> Result<(LatentProjection, Orthomax, Vec<f64>)> {
    let base = Pca::fit_with(x, Some(num_components), Solver::Full)?;
    let loadings = transpose(&base.components);
    let found = orthomax_of(&loadings, Some(&base.x_scores), options)?;
    let latent = LatentProjection::rotated(
        base.mean.clone(),
        vec![1.0; base.mean.len()],
        &loadings,
        &loadings,
        &base.x_scores,
        &found.rotation,
    )?;
    let ratio = variance_shares(
        &latent,
        &base.explained_variance,
        &base.explained_variance_ratio,
    );
    Ok((latent, found, ratio))
}

/// The shares of the total variance after a rotation: that total is what the
/// variances and shares before it say it is.
pub fn variance_shares(latent: &LatentProjection, variance: &[f64], ratio: &[f64]) -> Vec<f64> {
    let total = variance.iter().sum::<f64>() / ratio.iter().sum::<f64>();
    let own = latent.explained_variance();
    own.iter().map(|v| v / total).collect()
}

/// `rows * r`: scores or loadings in the rotated coordinates.
pub fn turn_rows(rows: &Mat, r: &Mat) -> Result<Mat> {
    check_rotation(r, rows.cols)?;
    Ok(matmul(rows, r))
}

/// The shares of `ratio` after a rotation: every component gives of its share
/// by the squares of its row of `r` (`RotatedPredictor`).
pub fn shares_by_squares(r: &Mat, ratio: &[f64]) -> Vec<f64> {
    (0..r.cols)
        .map(|j| {
            (0..r.rows)
                .map(|i| r.get(i, j) * r.get(i, j) * ratio[i])
                .sum()
        })
        .collect()
}
