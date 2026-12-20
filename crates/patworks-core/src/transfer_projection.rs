//! Calibration transfer by projection and by canonical correlation, from
//! `patworks.adaptation`:
//!
//! - `TransferOrthogonalProjection.m` (TOP, Andrew and Fearn 2004): the
//!   directions in which two instruments differ, from paired transfer
//!   standards, removed from every spectrum: `X (I - P P')`. Basis "means"
//!   (default) is the PCA of the two instruments' mean standard spectra,
//!   centred over the instruments (one direction, the mean difference);
//!   "differences" the uncentred SVD of the paired differences
//!   `primary - secondary` (default 2 directions);
//! - `DynamicOrthogonalProjection.m` (DOP, Zeaiter, Roger and
//!   Bellon-Maurel 2006): no paired standards; each new-condition sample
//!   gets a virtual standard, the Gaussian-kernel average (in the response)
//!   of the calibration spectra, and the leading directions of the
//!   new-minus-virtual differences are removed;
//! - `CanonicalCorrelationTransfer.m` (Fan, Liang, Yuan and Wang 2008): the
//!   centred standards of each instrument are reduced to A principal
//!   components, the two score sets correlated, and secondary spectra mapped
//!   to `SourceMean + (x - TargetMean) Weights Loadings`.
//!
//! With the helpers they call: `+internal/thinSvd.m` ([`svd_econ`]) and
//! `+internal/differenceBasis.m` ([`difference_basis`]).
//!
//! Departure from PATworks: fitting needs the paired primary standards (for
//! DOP the calibration spectra and responses); PATworks warns `MissingSource`
//! and returns an identity step without them.

use crate::error::{Error, Result};
use crate::influence::eps_of;
use crate::matrix::Mat;
use crate::svd::svd_econ;

fn invalid(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

fn check_block(x: &Mat, what: &str) -> Result<()> {
    if x.rows == 0 || x.cols == 0 {
        return Err(invalid(
            "MATLAB:validators:mustBeNonempty",
            format!("{what} must not be empty."),
        ));
    }
    if !x.is_finite() {
        return Err(invalid(
            "MATLAB:validators:mustBeFinite",
            format!("{what} must be finite (no NaN or Inf)."),
        ));
    }
    Ok(())
}

/// `pairedSource`: the paired standards of both instruments, the same size.
fn check_pair(secondary: &Mat, primary: &Mat) -> Result<()> {
    check_block(secondary, "The secondary standards")?;
    check_block(primary, "The primary standards")?;
    if secondary.rows != primary.rows || secondary.cols != primary.cols {
        return Err(invalid(
            "patworks:adaptation:SourceSize",
            format!(
                "X and Metadata.XSource must contain paired matrices of the same size: the secondary standards are {} x {}, the primary {} x {}.",
                secondary.rows, secondary.cols, primary.rows, primary.cols
            ),
        ));
    }
    Ok(())
}

/// `differenceBasis(D, count)`: at most `count` orthonormal right singular
/// vectors of the uncentred `D` (p x K, as columns) and their singular
/// values. Directions at or below `max(max(size(D)) eps(s1), 1e-12 s1)` are
/// dropped; an all-zero (or empty) `D` gives none.
pub(crate) fn difference_basis(d: &Mat, count: usize) -> (Mat, Vec<f64>) {
    let width = d.cols;
    if d.rows == 0 || d.data.iter().all(|&v| v == 0.0) {
        return (Mat::zeros(width, 0), Vec::new());
    }
    let svd = svd_econ(d);
    let first = svd.s[0];
    let tolerance = (d.rows.max(d.cols) as f64 * eps_of(first)).max(1e-12 * first);
    let available = svd.s.iter().filter(|&&s| s > tolerance).count();
    let keep = count.min(available);
    let mut basis = Mat::zeros(width, keep);
    for j in 0..width {
        for c in 0..keep {
            basis.data[j * keep + c] = svd.v.get(j, c);
        }
    }
    (basis, svd.s[..keep].to_vec())
}

/// `X - (X P) P'` for the rows of `x` and orthonormal columns `p`.
pub(crate) fn project_out(x: &Mat, p: &Mat) -> Mat {
    let k = p.cols;
    let mut out = x.clone();
    if k == 0 {
        return out;
    }
    let mut scores = vec![0.0; k];
    for i in 0..x.rows {
        let row = x.row(i);
        scores.iter_mut().for_each(|s| *s = 0.0);
        for (j, v) in row.iter().enumerate() {
            for (s, pv) in scores.iter_mut().zip(p.row(j)) {
                *s += v * pv;
            }
        }
        let target = out.row_mut(i);
        for (j, t) in target.iter_mut().enumerate() {
            let mut sum = 0.0;
            for (s, pv) in scores.iter().zip(p.row(j)) {
                sum += s * pv;
            }
            *t -= sum;
        }
    }
    out
}

fn check_width(x: &Mat, columns: usize) -> Result<()> {
    if x.cols != columns {
        return Err(invalid(
            "patworks:estimator:FeatureMismatch",
            format!("Expected {} variables, received {}.", columns, x.cols),
        ));
    }
    if !x.is_finite() {
        return Err(invalid(
            "MATLAB:validators:mustBeFinite",
            "Spectra must be finite (no NaN or Inf).",
        ));
    }
    Ok(())
}

fn mean_rows(x: &Mat) -> Vec<f64> {
    x.column_means()
}

fn centred(x: &Mat, mean: &[f64]) -> Mat {
    let mut out = x.clone();
    for i in 0..x.rows {
        for (v, m) in out.row_mut(i).iter_mut().zip(mean) {
            *v -= m;
        }
    }
    out
}

/// The basis of `TransferOrthogonalProjection`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TopBasis {
    /// Andrew and Fearn (2004): PCA of the per-instrument mean spectra.
    Means,
    /// SVD of the paired differences `primary - secondary`.
    Differences,
}

impl TopBasis {
    pub fn parse(text: &str) -> Result<TopBasis> {
        match text {
            "means" => Ok(TopBasis::Means),
            "differences" => Ok(TopBasis::Differences),
            _ => Err(invalid(
                "MATLAB:validators:mustBeMember",
                format!("Basis must be \"means\" or \"differences\"; got \"{text}\"."),
            )),
        }
    }
}

/// A fitted orthogonal projection (TOP or DOP): `transform(X) = X (I - P P')`.
#[derive(Clone, Debug)]
pub struct OrthogonalProjection {
    /// p x K orthonormal removed directions (`XLoadings`).
    pub loadings: Mat,
    /// Singular values of the decomposed matrix (`SingularValues`), K of them.
    pub singular_values: Vec<f64>,
    /// DOP: the virtual standards (n x p), empty for TOP.
    pub virtual_standards: Mat,
    /// DOP: the kernel scale used (`EffectiveKernelScale`), NaN for TOP.
    pub kernel_scale: f64,
}

impl OrthogonalProjection {
    /// `TransferOrthogonalProjection.fitWithContextCore` on paired standards:
    /// `secondary` is PATworks' X, `primary` its Metadata.XSource;
    /// `num_components` None is PATworks' [] (1 for "means", 2 for
    /// "differences").
    pub fn top(
        secondary: &Mat,
        primary: &Mat,
        basis: TopBasis,
        num_components: Option<usize>,
    ) -> Result<OrthogonalProjection> {
        check_pair(secondary, primary)?;
        let (loadings, singular_values) = match basis {
            TopBasis::Means => {
                let available = 1;
                let count = num_components.unwrap_or(available);
                if count > available {
                    return Err(invalid(
                        "patworks:adaptation:TooManyComponents",
                        format!("Basis=\"means\" gives at most {available} direction(s) for two instruments; use Basis=\"differences\" for more."),
                    ));
                }
                let (m1, m2) = (mean_rows(primary), mean_rows(secondary));
                let p = secondary.cols;
                let mut means = Mat::zeros(2, p);
                for j in 0..p {
                    let centre = (m1[j] + m2[j]) / 2.0;
                    means.data[j] = m1[j] - centre;
                    means.data[p + j] = m2[j] - centre;
                }
                difference_basis(&means, count)
            }
            TopBasis::Differences => {
                let count = num_components.unwrap_or(2);
                if count > secondary.rows {
                    return Err(invalid(
                        "patworks:adaptation:TooManyComponents",
                        format!(
                            "NumComponents ({count}) cannot exceed the number of transfer samples ({}).",
                            secondary.rows
                        ),
                    ));
                }
                let mut d = primary.clone();
                for (v, s) in d.data.iter_mut().zip(&secondary.data) {
                    *v -= s;
                }
                difference_basis(&d, count)
            }
        };
        Ok(OrthogonalProjection {
            loadings,
            singular_values,
            virtual_standards: Mat::zeros(0, secondary.cols),
            kernel_scale: f64::NAN,
        })
    }

    /// `DynamicOrthogonalProjection.fitWithContextCore`: new-condition
    /// spectra `x` with responses `y`, calibration spectra `source` with
    /// responses `source_y` (Metadata.XSource, YSource); `kernel_scale`
    /// None is Silverman's rule.
    pub fn dop(
        x: &Mat,
        y: &[f64],
        source: &Mat,
        source_y: &[f64],
        num_components: usize,
        kernel_scale: Option<f64>,
    ) -> Result<OrthogonalProjection> {
        check_block(x, "The new-condition spectra")?;
        check_block(source, "Metadata.XSource")?;
        if source.cols != x.cols {
            return Err(invalid(
                "patworks:adaptation:SourceWidth",
                format!(
                    "Metadata.XSource must have the spectral width of X ({} variables, not {}).",
                    x.cols, source.cols
                ),
            ));
        }
        if y.is_empty() {
            return Err(invalid(
                "patworks:adaptation:MissingResponses",
                "Responses for the new-condition spectra must be supplied.",
            ));
        }
        if y.len() != x.rows || y.iter().any(|v| !v.is_finite()) {
            return Err(invalid(
                "patworks:adaptation:InvalidResponses",
                "Responses for the new-condition spectra must be a finite real vector with one value per spectrum.",
            ));
        }
        if source_y.is_empty() {
            return Err(invalid(
                "patworks:adaptation:MissingSourceResponses",
                "Metadata.YSource must be supplied.",
            ));
        }
        if source_y.len() != source.rows || source_y.iter().any(|v| !v.is_finite()) {
            return Err(invalid(
                "patworks:adaptation:InvalidResponses",
                "Metadata.YSource must be a finite real vector with one value per spectrum.",
            ));
        }
        if num_components > x.rows {
            return Err(invalid(
                "patworks:adaptation:TooManyComponents",
                format!(
                    "NumComponents ({num_components}) cannot exceed the number of new-condition samples ({}).",
                    x.rows
                ),
            ));
        }
        let width = match kernel_scale {
            Some(w) => {
                if !(w.is_finite() && w > 0.0) {
                    return Err(invalid(
                        "patworks:adaptation:InvalidKernelWidth",
                        "KernelScale must be empty or a positive finite scalar.",
                    ));
                }
                w
            }
            None => {
                let m = source_y.len() as f64;
                let w = 1.06 * sample_std(source_y) * m.powf(-1.0 / 5.0);
                if w > 0.0 {
                    w
                } else {
                    1.0
                }
            }
        };
        let (n, p) = (x.rows, x.cols);
        let mut virtual_standards = Mat::zeros(n, p);
        let mut weights = vec![0.0; source.rows];
        for i in 0..n {
            let mut largest = f64::NEG_INFINITY;
            for (w, ys) in weights.iter_mut().zip(source_y) {
                let d = y[i] - ys;
                *w = -(d * d) / (2.0 * width * width);
                largest = largest.max(*w);
            }
            let mut total = 0.0;
            for w in weights.iter_mut() {
                *w = (*w - largest).exp();
                total += *w;
            }
            let target = virtual_standards.row_mut(i);
            for (r, w) in weights.iter().enumerate() {
                let w = w / total;
                for (t, s) in target.iter_mut().zip(source.row(r)) {
                    *t += w * s;
                }
            }
        }
        let mut d = x.clone();
        for (v, s) in d.data.iter_mut().zip(&virtual_standards.data) {
            *v -= s;
        }
        let (loadings, singular_values) = difference_basis(&d, num_components);
        Ok(OrthogonalProjection {
            loadings,
            singular_values,
            virtual_standards,
            kernel_scale: width,
        })
    }

    pub fn columns(&self) -> usize {
        self.loadings.rows
    }

    /// `X - (X P) P'`.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        check_width(x, self.columns())?;
        Ok(project_out(x, &self.loadings))
    }
}

/// MATLAB `std` (n - 1 in the denominator; 0 for one value).
fn sample_std(values: &[f64]) -> f64 {
    let n = values.len();
    if n < 2 {
        return 0.0;
    }
    let mean = values.iter().sum::<f64>() / n as f64;
    let ss: f64 = values.iter().map(|v| (v - mean) * (v - mean)).sum();
    (ss / (n - 1) as f64).sqrt()
}

/// A fitted `CanonicalCorrelationTransfer`.
#[derive(Clone, Debug)]
pub struct CanonicalCorrelationTransfer {
    /// Secondary-standard column means (`TargetMean`).
    pub target_mean: Vec<f64>,
    /// Primary-standard column means (`SourceMean`).
    pub source_mean: Vec<f64>,
    /// Retained canonical correlations.
    pub correlations: Vec<f64>,
    /// p x C map from centred secondary spectra to the predicted primary
    /// canonical variates.
    pub weights: Mat,
    /// C x p reconstruction of primary spectra.
    pub loadings: Mat,
    /// `patworks:adaptation:RankDeficientStandards`, when raised.
    pub warnings: Vec<String>,
}

/// `leadingComponents`: the leading left singular vectors (scores), singular
/// values and right singular vectors of centred standards, numerically null
/// components dropped.
fn leading_components(x: &Mat, count: usize) -> (Mat, Vec<f64>, Mat) {
    let svd = svd_econ(x);
    let keep = match svd.s.first() {
        None => 0,
        Some(&first) if first == 0.0 => 0,
        Some(&first) => {
            let tolerance = (x.rows.max(x.cols) as f64 * eps_of(first)).max(1e-12 * first);
            count.min(svd.s.iter().filter(|&&s| s > tolerance).count())
        }
    };
    let pick = |m: &Mat| {
        let mut out = Mat::zeros(m.rows, keep);
        for i in 0..m.rows {
            for c in 0..keep {
                out.data[i * keep + c] = m.get(i, c);
            }
        }
        out
    };
    (pick(&svd.u), svd.s[..keep].to_vec(), pick(&svd.v))
}

impl CanonicalCorrelationTransfer {
    /// `CanonicalCorrelationTransfer.fitWithContextCore`; `num_canonical`
    /// None is PATworks' Inf (all pairs).
    pub fn fit(
        secondary: &Mat,
        primary: &Mat,
        num_components: usize,
        num_canonical: Option<usize>,
    ) -> Result<CanonicalCorrelationTransfer> {
        check_pair(secondary, primary)?;
        if num_components == 0 {
            return Err(invalid(
                "MATLAB:validators:mustBePositive",
                "NumComponents must be a positive integer.",
            ));
        }
        if num_components + 1 > secondary.rows {
            return Err(invalid(
                "patworks:adaptation:TooManyComponents",
                format!(
                    "NumComponents ({num_components}) cannot exceed the number of transfer samples minus one ({}).",
                    secondary.rows - 1
                ),
            ));
        }
        let p = secondary.cols;
        let target_mean = mean_rows(secondary);
        let source_mean = mean_rows(primary);
        let (ts, tsv, tdir) = leading_components(&centred(secondary, &target_mean), num_components);
        let (ss, ssv, sdir) = leading_components(&centred(primary, &source_mean), num_components);
        let mut warnings = Vec::new();
        if tsv.len() < num_components || ssv.len() < num_components {
            warnings.push(
                "The centered transfer standards have fewer than NumComponents numerically nonzero components; the numerically null components were dropped. (patworks:adaptation:RankDeficientStandards)"
                    .to_string(),
            );
        }
        let empty = CanonicalCorrelationTransfer {
            target_mean: target_mean.clone(),
            source_mean: source_mean.clone(),
            correlations: Vec::new(),
            weights: Mat::zeros(p, 0),
            loadings: Mat::zeros(0, p),
            warnings: warnings.clone(),
        };
        if tsv.is_empty() || ssv.is_empty() {
            return Ok(empty);
        }
        // targetScores' * sourceScores: kt x ks.
        let (kt, ks) = (tsv.len(), ssv.len());
        let mut cross = Mat::zeros(kt, ks);
        for i in 0..ts.rows {
            for a in 0..kt {
                let ta = ts.get(i, a);
                for b in 0..ks {
                    cross.data[a * ks + b] += ta * ss.get(i, b);
                }
            }
        }
        let svd = svd_econ(&cross);
        let pairs = num_canonical.unwrap_or(usize::MAX).min(svd.s.len());
        let correlations = svd.s[..pairs].to_vec();
        // Weights = ((tdir ./ tsv') * left(:, 1:pairs)) .* correlations'.
        let mut weights = Mat::zeros(p, pairs);
        for j in 0..p {
            for c in 0..pairs {
                let mut sum = 0.0;
                for a in 0..kt {
                    sum += tdir.get(j, a) / tsv[a] * svd.u.get(a, c);
                }
                weights.data[j * pairs + c] = sum * correlations[c];
            }
        }
        // Loadings = right(:, 1:pairs)' * (ssv .* sdir').
        let mut loadings = Mat::zeros(pairs, p);
        for c in 0..pairs {
            for j in 0..p {
                let mut sum = 0.0;
                for b in 0..ks {
                    sum += svd.v.get(b, c) * ssv[b] * sdir.get(j, b);
                }
                loadings.data[c * p + j] = sum;
            }
        }
        Ok(CanonicalCorrelationTransfer {
            correlations,
            weights,
            loadings,
            ..empty
        })
    }

    pub fn columns(&self) -> usize {
        self.target_mean.len()
    }

    /// `((X - TargetMean) Weights) Loadings + SourceMean`.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        check_width(x, self.columns())?;
        let (n, p, c) = (x.rows, x.cols, self.correlations.len());
        let mut out = Mat::zeros(n, p);
        let mut scores = vec![0.0; c];
        for i in 0..n {
            scores.iter_mut().for_each(|s| *s = 0.0);
            for (j, (v, m)) in x.row(i).iter().zip(&self.target_mean).enumerate() {
                let centred = v - m;
                for (s, w) in scores.iter_mut().zip(self.weights.row(j)) {
                    *s += centred * w;
                }
            }
            let target = out.row_mut(i);
            target.copy_from_slice(&self.source_mean);
            for (k, s) in scores.iter().enumerate() {
                for (t, l) in target.iter_mut().zip(self.loadings.row(k)) {
                    *t += s * l;
                }
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mat(rows: usize, cols: usize, f: impl Fn(usize, usize) -> f64) -> Mat {
        let mut m = Mat::zeros(rows, cols);
        for i in 0..rows {
            for j in 0..cols {
                m.data[i * cols + j] = f(i, j);
            }
        }
        m
    }

    #[test]
    fn affine_standards_map_exactly() {
        // AdvancedTransferTest affineStandards: X = (1:6)'*(1:5) + (2:6).
        let x = mat(6, 5, |i, j| {
            (i + 1) as f64 * (j + 1) as f64 + (j + 2) as f64
        });
        let source = mat(6, 5, |i, j| 1.5 * x.get(i, j) + 0.1 * (j + 1) as f64);
        let cca = CanonicalCorrelationTransfer::fit(&x, &source, 1, None).unwrap();
        assert!((cca.correlations[0] - 1.0).abs() < 1e-12);
        let test = mat(2, 5, |i, j| {
            (i + 7) as f64 * (j + 1) as f64 + (j + 2) as f64
        });
        let out = cca.transform(&test).unwrap();
        for i in 0..2 {
            for j in 0..5 {
                let expected = 1.5 * test.get(i, j) + 0.1 * (j + 1) as f64;
                assert!((out.get(i, j) - expected).abs() < 1e-10);
            }
        }
    }

    #[test]
    fn top_projection_is_idempotent() {
        let primary = mat(8, 12, |i, j| ((i * 7 + j * 3) as f64).sin());
        let secondary = mat(8, 12, |i, j| {
            0.9 * primary.get(i, j) + 0.05 + 0.01 * ((i + j) as f64).cos()
        });
        let top = OrthogonalProjection::top(&secondary, &primary, TopBasis::Differences, Some(3))
            .unwrap();
        let once = top.transform(&secondary).unwrap();
        let twice = top.transform(&once).unwrap();
        for (a, b) in once.data.iter().zip(&twice.data) {
            assert!((a - b).abs() < 1e-12);
        }
    }
}
