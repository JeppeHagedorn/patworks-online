//! Q and T² along the component path of a fitted latent model, and the
//! Hotelling T² ellipse of a scores plot. Port of
//! `patworks.diagnostics.latentDiagnostics` (with `latentPathGeometry` and
//! `latentPathCohort`) and `patworks.outliers.scoreEllipse`.
//!
//! latentDiagnostics evaluates, for every count a = 1..A of the fitted
//! components (no refitting), each row's Q (squared residual after the
//! first a components, in the units of the model input) and T² (sum of the
//! first a squared scores over their fitted variances), with the linear
//! percentile of the calibration rows at `confidence` as descriptive
//! limits. The score covariance is that of the fitted model: PCA and PCR
//! eigenvalues (`s^2/(N-1)`), PLS training score variances (N - 1). A count
//! is valid while every variance up to it is positive and finite (PCA and
//! PCR: above `max(N, a, 1) eps(largest)`) and, for PLS, within the stable
//! components; other counts are NaN with a reason.
//!
//! All the covariances these models give are diagonal, so PATworks'
//! Cholesky factor of the score correlation is diagonal too; it is computed
//! as PATworks does (`(d / sqrt d) / sqrt d`, its square root), so the
//! values follow PATworks' rounding.

use crate::error::{Error, Result};
use crate::influence::eps_of;
use crate::matrix::Mat;
use crate::outliers::{check_confidence, column_variances, linear_percentile, Latent};
use crate::specfun::f_quantile;

pub(crate) const ZERO_VARIANCE: &str = "Retained score variance is numerically zero or nonfinite.";
pub(crate) const RANK_DEFICIENT: &str =
    "Leading fitted score covariance is numerically rank deficient.";
pub(crate) const BEYOND_STABLE: &str = "Component exceeds the fitted stable path.";
const NON_FINITE: &str = "Calibration statistics exceed the finite numeric range.";

/// The fixed score geometry of a fitted model (`latentPathGeometry`).
pub(crate) struct Geometry {
    pub(crate) kind: &'static str,
    pub(crate) label: &'static str,
    pub(crate) count: usize,
    pub(crate) stable: usize,
    pub(crate) valid: Vec<bool>,
    pub(crate) reasons: Vec<&'static str>,
    pub(crate) origin: Vec<f64>,
    pub(crate) scale: Vec<f64>,
    /// p x A: scores are `((x - origin) ./ scale) * projection`.
    pub(crate) projection: Mat,
    /// p x A: the reconstruction `t * loadings'`.
    pub(crate) loadings: Mat,
    /// sqrt of the score variances, and the diagonal Cholesky factor of
    /// their correlation, for the stable components.
    pub(crate) scales: Vec<f64>,
    pub(crate) factor: Vec<f64>,
}

pub(crate) fn transpose(m: &Mat) -> Mat {
    let mut out = Mat::zeros(m.cols, m.rows);
    for i in 0..m.rows {
        for j in 0..m.cols {
            out.data[j * m.rows + i] = m.get(i, j);
        }
    }
    out
}

pub(crate) fn geometry(model: Latent) -> Geometry {
    let (kind, label, n, count, maximum, origin, scale, projection, loadings, variances) =
        match model {
            Latent::Pca(m) => {
                let loadings = transpose(&m.components);
                (
                    "pca",
                    "PC",
                    m.x_scores.rows,
                    m.num_components,
                    m.num_components,
                    m.mean.clone(),
                    vec![1.0; m.mean.len()],
                    loadings.clone(),
                    loadings,
                    m.explained_variance.clone(),
                )
            }
            Latent::Pcr(m) => (
                "pcr",
                "PC",
                m.x_scores.rows,
                m.num_components,
                m.num_components,
                m.x_mean.clone(),
                m.x_scale.clone(),
                m.x_loadings.clone(),
                m.x_loadings.clone(),
                m.explained_variance.clone(),
            ),
            Latent::Pls(m) => (
                "pls",
                "LV",
                m.x_scores.rows,
                m.num_components,
                m.max_stable_components,
                m.x_mean.clone(),
                m.x_std.clone(),
                m.x_rotations.clone(),
                m.x_loadings.clone(),
                column_variances(&m.x_scores),
            ),
            Latent::Pls2(m) => (
                "pls",
                "LV",
                m.x_scores.rows,
                m.num_components,
                m.max_stable_components,
                m.x_mean.clone(),
                m.x_std.clone(),
                m.x_rotations.clone(),
                m.x_loadings.clone(),
                column_variances(&m.x_scores),
            ),
        };
    let fitted = loadings.cols;
    let maximum = maximum.min(fitted).min(count);
    let eigenvalue_metric = kind != "pls";
    let mut valid = vec![false; count];
    let mut reasons = vec![BEYOND_STABLE; count];
    let scales: Vec<f64> = variances.iter().map(|v| v.sqrt()).collect();
    let mut factor = Vec::new();
    let mut stable = 0;
    for component in 1..=maximum {
        let block = &variances[..component];
        if block.iter().any(|d| !d.is_finite() || *d <= 0.0) {
            reasons[component - 1..].fill(ZERO_VARIANCE);
            break;
        }
        if eigenvalue_metric {
            let largest = block.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            let tolerance = n.max(component).max(1) as f64 * eps_of(largest);
            if block.iter().any(|d| *d <= tolerance) {
                reasons[component - 1..].fill(ZERO_VARIANCE);
                break;
            }
        }
        // C = D * Correlation * D; the correlation of a diagonal covariance
        // is diagonal, and so is its Cholesky factor.
        let candidate: Vec<f64> = (0..component)
            .map(|k| (block[k] / scales[k] / scales[k]).sqrt())
            .collect();
        let (low, high) = candidate.iter().fold((f64::INFINITY, 0.0f64), |(l, h), v| {
            (l.min(v.abs()), h.max(v.abs()))
        });
        let rcond = low / high;
        if rcond.is_nan() || rcond * rcond <= n.max(fitted).max(1) as f64 * f64::EPSILON {
            reasons[component - 1..].fill(RANK_DEFICIENT);
            break;
        }
        factor = candidate;
        stable = component;
        valid[component - 1] = true;
        reasons[component - 1] = "";
    }
    Geometry {
        kind,
        label,
        count,
        stable,
        valid,
        reasons,
        origin,
        scale,
        projection,
        loadings,
        scales: scales[..stable].to_vec(),
        factor,
    }
}

/// Q, T², the T² increments and the scores of one cohort, rows x counts.
#[derive(Clone, Debug)]
pub struct LatentCohort {
    pub q: Mat,
    pub t2: Mat,
    /// T²(a) - T²(a - 1).
    pub t2_increment: Mat,
    /// The raw scores of the components (NaN beyond the valid ones).
    pub scores: Mat,
}

impl LatentCohort {
    /// The given columns (0-based).
    fn select(&self, columns: &[usize]) -> LatentCohort {
        let pick = |m: &Mat| {
            let mut out = Mat::zeros(m.rows, columns.len());
            for i in 0..m.rows {
                for (k, &c) in columns.iter().enumerate() {
                    out.data[i * columns.len() + k] = m.get(i, c);
                }
            }
            out
        };
        LatentCohort {
            q: pick(&self.q),
            t2: pick(&self.t2),
            t2_increment: pick(&self.t2_increment),
            scores: pick(&self.scores),
        }
    }

    fn mask(&mut self, valid: &[bool]) {
        for m in [
            &mut self.q,
            &mut self.t2,
            &mut self.t2_increment,
            &mut self.scores,
        ] {
            let cols = m.cols;
            for (k, v) in m.data.iter_mut().enumerate() {
                if !valid[k % cols] {
                    *v = f64::NAN;
                }
            }
        }
    }
}

pub(crate) fn cohort(x: &Mat, g: &Geometry) -> Result<LatentCohort> {
    let p = g.origin.len();
    if x.cols != p {
        return Err(Error::new(
            "patworks:estimator:FeatureMismatch",
            "The fitted latent model needs its calibrated feature width.",
        ));
    }
    let (n, count, stable) = (x.rows, g.count, g.stable);
    let mut q = Mat::new(n, count, vec![f64::NAN; n * count])?;
    let mut t2 = q.clone();
    let mut increments = q.clone();
    let mut scores = q.clone();
    let finite = |v: f64| if v.is_finite() { v } else { f64::NAN };
    for i in 0..n {
        let mut residual: Vec<f64> = (0..p)
            .map(|j| (x.get(i, j) - g.origin[j]) / g.scale[j])
            .collect();
        let raw: Vec<f64> = (0..stable)
            .map(|a| (0..p).map(|j| residual[j] * g.projection.get(j, a)).sum())
            .collect();
        let mut total = 0.0;
        for (a, &t) in raw.iter().enumerate() {
            scores.data[i * count + a] = t;
            let whitened = t / g.scales[a] / g.factor[a];
            let increment = whitened * whitened;
            total += increment;
            increments.data[i * count + a] = finite(increment);
            t2.data[i * count + a] = finite(total);
            for (j, r) in residual.iter_mut().enumerate() {
                *r -= t * g.loadings.get(j, a);
            }
            let value: f64 = residual
                .iter()
                .zip(&g.scale)
                .map(|(r, s)| (r * s).powi(2))
                .sum();
            q.data[i * count + a] = finite(value);
        }
    }
    Ok(LatentCohort {
        q,
        t2,
        t2_increment: increments,
        scores,
    })
}

/// `latentDiagnostics` result. Columns follow `components`.
#[derive(Clone, Debug)]
pub struct LatentDiagnostics {
    /// "pca", "pcr", "pls", "robust-pca" or "robust-pls".
    pub kind: &'static str,
    /// "PC" or "LV".
    pub component_label: &'static str,
    /// The component counts returned (1-based counts).
    pub components: Vec<usize>,
    pub valid_components: Vec<bool>,
    /// Why a count is invalid ("" when valid).
    pub invalid_reasons: Vec<&'static str>,
    pub q_limit: Vec<f64>,
    pub t2_limit: Vec<f64>,
    pub num_stable_components: usize,
    pub confidence: f64,
    pub calibration: LatentCohort,
    /// The other cohorts, in the order given (PATworks XTest, XValidation).
    pub others: Vec<LatentCohort>,
}

/// Q and T² with 1, 2, ..., A components (PATworks `latentDiagnostics`).
/// `xcal`: the reference rows (model input) that set the percentile limits;
/// `others`: further cohorts scored with the same fixed geometry;
/// `components`: the counts to return (`None`: every valid one).
pub fn latent_diagnostics(
    model: Latent,
    xcal: &Mat,
    others: &[&Mat],
    components: Option<&[usize]>,
    confidence: f64,
) -> Result<LatentDiagnostics> {
    let g = geometry(model);
    along_path(&g, |x| cohort(x, &g), xcal, others, components, confidence)
}

/// [`latent_diagnostics`] of a geometry whose rows `cohort` evaluates (a
/// robust PLS divides by a covariance that is not diagonal).
pub(crate) fn along_path(
    g: &Geometry,
    cohort: impl Fn(&Mat) -> Result<LatentCohort>,
    xcal: &Mat,
    others: &[&Mat],
    components: Option<&[usize]>,
    confidence: f64,
) -> Result<LatentDiagnostics> {
    check_confidence(confidence)?;
    let requested_explicit = match components {
        None => None,
        Some(c) => {
            let mut seen = c.to_vec();
            crate::sort::sort_usize(&mut seen);
            seen.dedup();
            if c.is_empty() || seen.len() != c.len() || c.iter().any(|&k| k < 1 || k > g.count) {
                return Err(Error::new(
                    "patworks:diagnostics:InvalidComponent",
                    "Components must be distinct fitted-path indices in the configured range.",
                ));
            }
            Some(c.to_vec())
        }
    };
    let mut calibration = cohort(xcal)?;
    let mut valid = g.valid.clone();
    let mut reasons = g.reasons.clone();
    let mut q_limit = vec![f64::NAN; g.count];
    let mut t2_limit = vec![f64::NAN; g.count];
    for c in 0..g.count {
        if valid[c] {
            let q = calibration.q.column(c);
            let t = calibration.t2.column(c);
            if q.iter().chain(&t).any(|v| !v.is_finite()) {
                valid[c] = false;
                reasons[c] = NON_FINITE;
            } else {
                q_limit[c] = linear_percentile(&q, confidence);
                t2_limit[c] = linear_percentile(&t, confidence);
            }
        }
    }
    let requested: Vec<usize> =
        requested_explicit.unwrap_or_else(|| (1..=g.count).filter(|&c| valid[c - 1]).collect());
    let columns: Vec<usize> = requested.iter().map(|c| c - 1).collect();
    calibration.mask(&valid);
    let mut cohorts = Vec::with_capacity(others.len());
    for x in others {
        let mut c = cohort(x)?;
        c.mask(&valid);
        cohorts.push(c.select(&columns));
    }
    Ok(LatentDiagnostics {
        kind: g.kind,
        component_label: g.label,
        valid_components: columns.iter().map(|&c| valid[c]).collect(),
        invalid_reasons: columns.iter().map(|&c| reasons[c]).collect(),
        q_limit: columns.iter().map(|&c| q_limit[c]).collect(),
        t2_limit: columns.iter().map(|&c| t2_limit[c]).collect(),
        components: requested,
        num_stable_components: g.stable,
        confidence,
        calibration: calibration.select(&columns),
        others: cohorts,
    })
}

/// The Hotelling T² confidence ellipse of one or two score columns
/// (PATworks `scoreEllipse`).
#[derive(Clone, Debug)]
pub struct ScoreEllipse {
    /// 0-based columns of the scores.
    pub components: Vec<usize>,
    pub confidence: f64,
    /// k(n² - 1)/(n(n - k)) F⁻¹(confidence; k, n - k), k = 1 or 2.
    pub limit: f64,
    pub center: Vec<f64>,
    /// k x k covariance (n - 1).
    pub covariance: Mat,
    /// sqrt(limit * variance) per column.
    pub radii: Vec<f64>,
    /// Two columns: `num_vertices` x 2 points [x y] of the boundary. One
    /// column: the interval, 2 x 1 [low; high].
    pub curve: Mat,
    /// Per row of the points: beyond the limit.
    pub outside: Vec<bool>,
}

/// Eigenvalues (ascending) and unit eigenvectors (columns, each with its
/// largest-magnitude entry positive) of a symmetric 2 x 2 matrix.
fn eig2(a: f64, b: f64, c: f64) -> ([f64; 2], [[f64; 2]; 2]) {
    if b == 0.0 {
        return if a <= c {
            ([a, c], [[1.0, 0.0], [0.0, 1.0]])
        } else {
            ([c, a], [[0.0, 1.0], [1.0, 0.0]])
        };
    }
    let mean = 0.5 * (a + c);
    let radius = (0.5 * (a - c)).hypot(b);
    let values = [mean - radius, mean + radius];
    let mut vectors = [[0.0; 2]; 2];
    for (k, &lambda) in values.iter().enumerate() {
        // Rows of A - lambda I: take the longer of the two null-vector forms.
        let (u, w) = ((b, lambda - a), (lambda - c, b));
        let mut v = if u.0.hypot(u.1) >= w.0.hypot(w.1) {
            u
        } else {
            w
        };
        let norm = v.0.hypot(v.1);
        v = (v.0 / norm, v.1 / norm);
        if (v.0.abs() >= v.1.abs() && v.0 < 0.0) || (v.1.abs() > v.0.abs() && v.1 < 0.0) {
            v = (-v.0, -v.1);
        }
        vectors[k] = [v.0, v.1];
    }
    // vectors[k] is the k-th eigenvector; return as columns: V[row][col].
    (
        values,
        [
            [vectors[0][0], vectors[1][0]],
            [vectors[0][1], vectors[1][1]],
        ],
    )
}

/// The most vertices `score_ellipse` draws (a port limit; PATworks has none).
pub const MAX_VERTICES: usize = 100_000;

/// PATworks `scoreEllipse(T, Components, Confidence, Points, NumVertices)`
/// with 0-based `components`.
pub fn score_ellipse(
    scores: &Mat,
    components: &[usize],
    confidence: f64,
    points: Option<&Mat>,
    num_vertices: usize,
) -> Result<ScoreEllipse> {
    if scores.data.is_empty() {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Scores must be nonempty.",
        ));
    }
    if !scores.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Scores must be finite.",
        ));
    }
    check_confidence(confidence)?;
    if num_vertices < 3 {
        return Err(Error::new(
            "MATLAB:validators:mustBeGreaterThanOrEqual",
            "NumVertices must be at least 3.",
        ));
    }
    // PATworks sets no upper bound; the curve is allocated here, so a count
    // near 2^32 would exhaust memory or overflow the allocation.
    if num_vertices > MAX_VERTICES {
        return Err(Error::new(
            "MATLAB:validators:mustBeLessThanOrEqual",
            format!("NumVertices must be at most {MAX_VERTICES}."),
        ));
    }
    let (n, a) = (scores.rows, scores.cols);
    let k = components.len();
    if !(1..=2).contains(&k) {
        return Err(Error::new(
            "patworks:outliers:EllipseComponents",
            "Give one or two components.",
        ));
    }
    if components.iter().any(|&c| c >= a) {
        return Err(Error::new(
            "patworks:outliers:Components",
            format!("The scores have {a} components."),
        ));
    }
    if n < k + 1 {
        return Err(Error::new(
            "patworks:outliers:TooFewSamples",
            format!(
                "The confidence limit needs more calibration samples ({n}) than components ({k})."
            ),
        ));
    }
    let widest = components.iter().copied().max().unwrap_or(0);
    if let Some(p) = points {
        if !p.data.is_empty() && p.cols <= widest {
            return Err(Error::new(
                "patworks:outliers:PointsSize",
                format!(
                    "Points must have the score columns of the calibration scores (at least {}).",
                    widest + 1
                ),
            ));
        }
    }
    let (nf, kf) = (n as f64, k as f64);
    let limit = kf * (nf * nf - 1.0) / (nf * (nf - kf)) * f_quantile(confidence, kf, nf - kf);
    let column = |c: usize| scores.column(c);
    let center: Vec<f64> = components
        .iter()
        .map(|&c| column(c).iter().sum::<f64>() / nf)
        .collect();
    let mut covariance = Mat::zeros(k, k);
    for r in 0..k {
        for s in 0..k {
            let (x, y) = (column(components[r]), column(components[s]));
            covariance.data[r * k + s] = x
                .iter()
                .zip(&y)
                .map(|(u, v)| (u - center[r]) * (v - center[s]))
                .sum::<f64>()
                / (nf - 1.0);
        }
    }
    let radii: Vec<f64> = (0..k)
        .map(|r| (limit * covariance.get(r, r)).sqrt())
        .collect();
    let point_rows = points.map_or(0, |p| if p.data.is_empty() { 0 } else { p.rows });
    let mut outside = vec![false; point_rows];
    let curve;
    if k == 1 {
        let half = (limit * covariance.get(0, 0)).sqrt();
        curve = Mat::new(2, 1, vec![center[0] - half, center[0] + half])?;
        if let Some(p) = points {
            for (i, o) in outside.iter_mut().enumerate() {
                *o = (p.get(i, components[0]) - center[0]).abs() > half;
            }
        }
    } else {
        let (a11, a22) = (covariance.get(0, 0), covariance.get(1, 1));
        let a12 = 0.5 * (covariance.get(0, 1) + covariance.get(1, 0));
        let (values, vectors) = eig2(a11, a12, a22);
        let half = [
            (limit * values[0].max(0.0)).sqrt(),
            (limit * values[1].max(0.0)).sqrt(),
        ];
        let last = (num_vertices - 1) as f64;
        let two_pi = 2.0 * std::f64::consts::PI;
        let mut data = Vec::with_capacity(num_vertices * 2);
        for v in 0..num_vertices {
            // MATLAB linspace(0, 2*pi, NumVertices).
            let theta = if v + 1 == num_vertices {
                two_pi
            } else {
                v as f64 * two_pi / last
            };
            let (c, s) = (half[0] * theta.cos(), half[1] * theta.sin());
            data.push(center[0] + vectors[0][0] * c + vectors[0][1] * s);
            data.push(center[1] + vectors[1][0] * c + vectors[1][1] * s);
        }
        curve = Mat::new(num_vertices, 2, data)?;
        if let Some(p) = points {
            // centred / covariance: solve against the 2 x 2 covariance.
            let (c11, c12, c21, c22) = (
                covariance.get(0, 0),
                covariance.get(0, 1),
                covariance.get(1, 0),
                covariance.get(1, 1),
            );
            let det = c11 * c22 - c12 * c21;
            for (i, o) in outside.iter_mut().enumerate() {
                let d0 = p.get(i, components[0]) - center[0];
                let d1 = p.get(i, components[1]) - center[1];
                let s0 = (d0 * c22 - d1 * c21) / det;
                let s1 = (d1 * c11 - d0 * c12) / det;
                *o = s0 * d0 + s1 * d1 > limit;
            }
        }
    }
    Ok(ScoreEllipse {
        components: components.to_vec(),
        confidence,
        limit,
        center,
        covariance,
        radii,
        curve,
        outside,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eig2_orders_ascending_and_signs_the_largest_entry_positive() {
        // A diagonal covariance gives the permutation MATLAB's eig returns.
        let (values, v) = eig2(9.0, 0.0, 4.0);
        assert_eq!(values, [4.0, 9.0]);
        assert_eq!(v, [[0.0, 1.0], [1.0, 0.0]]);
        let (values, v) = eig2(2.0, -1.0, 2.0);
        assert!((values[0] - 1.0).abs() < 1e-15 && (values[1] - 3.0).abs() < 1e-15);
        for k in 0..2 {
            let (x, y) = (v[0][k], v[1][k]);
            assert!((x.hypot(y) - 1.0).abs() < 1e-15);
            // A v = lambda v.
            assert!((2.0 * x - y - values[k] * x).abs() < 1e-14);
            assert!((-x + 2.0 * y - values[k] * y).abs() < 1e-14);
            let largest = if x.abs() >= y.abs() { x } else { y };
            assert!(largest > 0.0);
        }
    }

    #[test]
    fn eps_of_is_matlab_eps() {
        assert_eq!(eps_of(1.0), f64::EPSILON);
        assert_eq!(eps_of(0.0), 5e-324);
        assert_eq!(eps_of(-3.0), 2.0 * f64::EPSILON);
        assert_eq!(eps_of(f64::MAX), 2f64.powi(971));
    }
}
