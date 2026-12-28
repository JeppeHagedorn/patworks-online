//! PLS regression of one or more responses by Improved Kernel PLS,
//! algorithm 1 or 2.
//!
//! Port of `patworks.regression.PLS` with `Algorithm=1` ("ikpls1", the
//! PATworks default) or `Algorithm=2` ("ikpls2") for `q >= 1` responses, i.e.
//! of `+patworks/+regression/+internal/fitIKPLS.m`, `preparePLSBlocks.m`,
//! `finalizePLSState.m` and `relativePinv.m`, with the prediction, transform
//! and scoring methods of `PLS.m`. PATworks adapted the kernel from IKPLS
//! 6.1.2 by Ole-Christian Galbo Engstrøm (Apache License 2.0); see
//! `third_party/NOTICE.md` and `third_party/IKPLS_LICENSE.txt`.
//!
//! [`crate::pls::Pls`] is the single-response special case of algorithm 1;
//! with one response and `Algorithm::Ikpls1` this type does the same
//! arithmetic.
//!
//! The recurrence (Dayal & MacGregor 1997), per component `a`, deflates only
//! the p-by-q cross-covariance `S = (X'Y)_a`, never X or Y:
//!
//! 1. `w_a` = the dominant left singular vector of `S`, from the smaller
//!    Gram eigenproblem: `S/||S||` for one response; `S c / ||S c||` with `c`
//!    the dominant eigenvector of `S'S` (q-by-q) when `q < p`; the dominant
//!    eigenvector of `SS'` (p-by-p) when `q >= p`;
//! 2. `r_a = w_a - sum_{j<a} (p_j' w_a) r_j`, so that `t_a = X r_a` on the
//!    *undeflated* X (and `R'P = I`);
//! 3. algorithm 1: `t_a = X r_a`, `tt = t_a't_a`, `p_a = X't_a / tt`;
//!    algorithm 2: `tt = r_a'(X'X) r_a`, `p_a = (X'X) r_a / tt` (X'X is
//!    formed once; the n rows are not touched in the loop, faster when
//!    n >> p);
//! 4. `q_a = S' r_a / tt` (`||S||/tt` for one response, `c sqrt(lambda)/tt`
//!    for `q < p`, equal because `R'P = I`);
//! 5. `S <- S - p_a q_a' tt`;
//! 6. `B_a = B_{a-1} + r_a q_a'`.
//!
//! Scores are *not* normalised (PATworks "Score scale"): `T'T` is diagonal
//! and the scores carry the units of X.
//!
//! Stopping rule, as in PATworks: component `a` is refused when the dominant
//! singular value of `S` is below `eps * S0`,
//! `S0 = max(||X'Y||_F, 4 sqrt(n) ||X||_F ||mean(Y)./std(Y)||)` (for
//! `q >= p` the test is `lambda <= eps * S0 * ||X'Y||_F` on the eigenvalue
//! `lambda = sigma^2`), or when `t't` is below `eps` times the largest so
//! far. The number extracted is [`Pls2::max_stable_components`]; later
//! scores, weights and loadings are zero and later coefficients repeat the
//! last stable fit.
//!
//! With `scale = true` a column that repeats one value, and one whose
//! standard deviation is at most eps, keeps a scale of one
//! ([`crate::columns`]). The mean of repeated decimals is rounded (15 times
//! 1000.1 gives 1000.1000000000003), so their computed deviation is about
//! 1e-13; divided by it, a constant response would raise S0 so far that no
//! component is extracted for any response, as PATworks did up to 1.1.
//!
//! Not ported: SIMPLS and DSPLS, single precision, `MissingY`. `MissingX` and
//! `StoreCovariance` are in [`crate::pls_missing`], PLS-DA in [`crate::plsda`].

use crate::columns::pls_scale;
use crate::error::{Error, Result};
use crate::matrix::{dot, norm, Mat};
use crate::pls_algorithms::{fit_pls, PlsAlgorithm};
use crate::svd::svd_econ;

/// Improved Kernel PLS algorithm (Dayal & MacGregor 1997).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Algorithm {
    /// Algorithm 1 ("ikpls1", PATworks' default): scores from X each component.
    #[default]
    Ikpls1,
    /// Algorithm 2 ("ikpls2"): forms X'X once, faster when n >> p.
    Ikpls2,
    /// "simpls" (de Jong 1993), with several responses a model of its own:
    /// [`crate::pls2_algorithms`].
    Simpls,
    /// "dspls" (Andersson 2009): the model of IKPLS with orthonormal scores.
    Dspls,
}

impl Algorithm {
    /// PATworks' `Algorithm` option: 1, 2, "ikpls1", "ikpls2", "simpls" or
    /// "dspls" (any case).
    pub fn parse(value: &str) -> Result<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "1" | "ikpls1" => Ok(Self::Ikpls1),
            "2" | "ikpls2" => Ok(Self::Ikpls2),
            "simpls" => Ok(Self::Simpls),
            "dspls" => Ok(Self::Dspls),
            _ => Err(Error::new(
                "patworks:regression:InvalidAlgorithm",
                "Algorithm must be 1 (\"ikpls1\"), 2 (\"ikpls2\"), \"simpls\", or \"dspls\".",
            )),
        }
    }

    /// 1 or 2, and 3 and 4 for "simpls" and "dspls", which have no number in
    /// PATworks.
    pub fn number(self) -> usize {
        match self {
            Self::Ikpls1 => 1,
            Self::Ikpls2 => 2,
            Self::Simpls => 3,
            Self::Dspls => 4,
        }
    }
}

/// Options of `patworks.regression.PLS`; defaults as in PATworks.
#[derive(Clone, Debug, PartialEq)]
pub struct Pls2Options {
    /// Number of latent variables (default 2).
    pub num_components: usize,
    /// `false` (default): mean-centre only; `true`: autoscale X and Y.
    pub scale: bool,
    pub algorithm: Algorithm,
}

impl Default for Pls2Options {
    fn default() -> Self {
        Self {
            num_components: 2,
            scale: false,
            algorithm: Algorithm::Ikpls1,
        }
    }
}

/// The predictions (m x q) of `test` with 1 to `count` components of the PLS
/// fitted on `train` and its responses `y` by `algorithm`: one response as
/// `pls()` fits it, several together.
pub(crate) fn prediction_path(
    train: &Mat,
    y: &Mat,
    count: usize,
    scale: bool,
    algorithm: PlsAlgorithm,
    test: &Mat,
) -> Result<Vec<Mat>> {
    if y.cols == 1 {
        let path =
            fit_pls(train, &y.data, count, scale, algorithm)?.predict_all_components(test)?;
        let one = |a| crate::supervised_pipeline::one_column(path.row(a));
        return Ok((0..path.rows).map(one).collect());
    }
    let options = Pls2Options {
        num_components: count,
        scale,
        algorithm: Algorithm::parse(algorithm.name())?,
    };
    Pls2::fit(train, y, &options)?.predict_all_components(test)
}

/// A fitted PLS model of q >= 1 responses. Shapes use n samples, p
/// variables, q responses and A = `num_components`.
#[derive(Clone, Debug)]
pub struct Pls2 {
    pub num_components: usize,
    pub scale: bool,
    pub algorithm: Algorithm,
    /// p training column means of X.
    pub x_mean: Vec<f64>,
    /// p training standard deviations (n - 1) of X, or ones without scaling.
    pub x_std: Vec<f64>,
    /// q training response means.
    pub y_mean: Vec<f64>,
    /// q training response standard deviations (n - 1), or ones.
    pub y_std: Vec<f64>,
    /// n x A calibration scores (orthogonal, unnormalised).
    pub x_scores: Mat,
    /// p x A unit-norm NIPALS weights.
    pub x_weights: Mat,
    /// p x A X loadings.
    pub x_loadings: Mat,
    /// p x A rotations, `T = Xc R` on the centred (scaled) X.
    pub x_rotations: Mat,
    /// q x A response loadings (PATworks' `YLoadings`, also its `YWeights`).
    pub y_loadings: Mat,
    /// A matrices of p x q coefficients in the centred (scaled) space; entry
    /// `a` uses `a + 1` LVs (PATworks' A-by-p-by-q `ComponentCoefficients`).
    pub component_coefficients: Vec<Mat>,
    /// q x p coefficients in original units with all components.
    pub coef: Mat,
    /// q intercepts: `y = x Coef' + intercept` (`YMean - XMean Coef'`).
    pub intercept: Vec<f64>,
    /// A shares of the X variance explained by each LV.
    pub explained_x_variance_ratio: Vec<f64>,
    /// A shares of the (scaled) response variance explained by each LV.
    pub explained_y_variance_ratio: Vec<f64>,
    /// Components extracted before a stopping rule fired.
    pub max_stable_components: usize,
    /// How many of the responses are independent (at least 1): see
    /// [`Pls2::coefficient_rank`].
    pub response_rank: usize,
}

impl Pls2 {
    /// Fit `options.num_components` latent variables of the n x q responses
    /// `y` on the n x p spectra `x`.
    pub fn fit(x: &Mat, y: &Mat, options: &Pls2Options) -> Result<Self> {
        let (n, p) = (x.rows, x.cols);
        let q = y.cols;
        let count = options.num_components;
        let scale = options.scale;
        let algorithm = options.algorithm;
        if n < 2 {
            return Err(Error::new(
                "patworks:regression:TooFewSamples",
                "PLS regression requires at least two calibration samples.",
            ));
        }
        if q == 0 || y.rows == 0 {
            return Err(Error::new(
                "patworks:regression:MissingResponses",
                "PLS regression fitting requires responses.",
            ));
        }
        if y.rows != n {
            return Err(Error::new(
                "patworks:regression:ResponseSize",
                format!(
                    "Responses must have one row per input sample: {n} samples, {} response rows.",
                    y.rows
                ),
            ));
        }
        if count < 1 || count > n.min(p) {
            return Err(Error::new(
                "patworks:regression:TooManyComponents",
                format!(
                    "NumComponents must be between 1 and min(samples, features) = {}.",
                    n.min(p)
                ),
            ));
        }
        if !x.is_finite() || !y.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra and responses must be finite (no NaN or Inf).",
            ));
        }
        if matches!(algorithm, Algorithm::Simpls | Algorithm::Dspls) {
            return Ok(crate::pls2_algorithms::fit_orthonormal(x, y, options));
        }
        let eps = f64::EPSILON;

        // preparePLSBlocks: centre, optionally autoscale (std with n - 1).
        let (xc, x_mean, x_std) = prepare_block(x, scale);
        let (yc, y_mean, y_std) = prepare_block(y, scale);

        let response_rank = independent_columns(y, &yc, &y_std);

        // S = X'Y (p x q, row-major) of the centred data; only S is deflated.
        let mut cross = vec![0.0; p * q];
        for i in 0..n {
            let yi = yc.row(i);
            for (j, xv) in xc.row(i).iter().enumerate() {
                for (s, yv) in cross[j * q..(j + 1) * q].iter_mut().zip(yi) {
                    *s += xv * yv;
                }
            }
        }
        let cross_norm = norm(&cross);
        let mean_ratio: Vec<f64> = y_mean.iter().zip(&y_std).map(|(m, s)| m / s).collect();
        let initial_norm =
            cross_norm.max(4.0 * (n as f64).sqrt() * norm(&xc.data) * norm(&mean_ratio));
        let gram = match algorithm {
            Algorithm::Ikpls2 => gram_matrix(&xc),
            _ => Vec::new(),
        };

        let mut weights: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut loadings: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut rotations: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut scores: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut hx_all: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut y_loadings: Vec<Vec<f64>> = Vec::with_capacity(count);
        let mut coefficients = vec![0.0; p * q];
        let mut component_coefficients: Vec<Mat> = Vec::with_capacity(count);
        let mut stable = count;
        let mut largest_score_norm = 0.0f64;

        for component in 0..count {
            // Step 1: unit weight, the dominant left singular vector of S.
            let Some(direction) = dominant_direction(&cross, p, q, eps, initial_norm, cross_norm)
            else {
                stable = component;
                break;
            };
            let weight = direction.weight;

            // Step 2: rotation on the undeflated X (makes R'P = I). The
            // projections all use the weight, as in fitIKPLS.
            let mut rotation = weight.clone();
            for j in 0..component {
                let projection = dot(&loadings[j], &weight);
                for (r, rj) in rotation.iter_mut().zip(&rotations[j]) {
                    *r -= projection * rj;
                }
            }

            // Step 3: t't (a squared norm) and X't.
            let (score, score_norm, hx) = match algorithm {
                Algorithm::Ikpls1 | Algorithm::Simpls | Algorithm::Dspls => {
                    let score: Vec<f64> = (0..n).map(|i| dot(xc.row(i), &rotation)).collect();
                    let score_norm = dot(&score, &score);
                    (Some(score), score_norm, None)
                }
                Algorithm::Ikpls2 => {
                    // (r'X'X)' = (X'X) r: the Gram matrix is symmetric.
                    let rotation_gram: Vec<f64> = (0..p)
                        .map(|j| dot(&gram[j * p..(j + 1) * p], &rotation))
                        .collect();
                    let score_norm = dot(&rotation_gram, &rotation);
                    (None, score_norm, Some(rotation_gram))
                }
            };
            // A score that is round-off against the largest so far: X has no
            // rank left in the direction r_a (e.g. A >= n).
            largest_score_norm = largest_score_norm.max(score_norm);
            if score_norm <= eps * largest_score_norm {
                stable = component;
                break;
            }
            let hx = match (hx, &score) {
                (Some(hx), _) => hx,
                (None, Some(score)) => xt_times(&xc, score),
                (None, None) => unreachable!(),
            };
            let loading: Vec<f64> = hx.iter().map(|v| v / score_norm).collect();

            // Step 4: response loading q_a = S' r_a / t't.
            let response_loading: Vec<f64> = if q == 1 {
                vec![direction.weight_norm / score_norm]
            } else if q < p {
                let factor = direction.eigenvalue.sqrt() / score_norm;
                direction
                    .eigen_response
                    .iter()
                    .map(|c| c * factor)
                    .collect()
            } else {
                let mut product = vec![0.0; q];
                for (j, r) in rotation.iter().enumerate() {
                    for (o, s) in product.iter_mut().zip(&cross[j * q..(j + 1) * q]) {
                        *o += r * s;
                    }
                }
                product.iter().map(|v| v / score_norm).collect()
            };

            // Step 5: deflate S. Step 6: accumulate coefficients.
            for (j, l) in loading.iter().enumerate() {
                for (s, c) in cross[j * q..(j + 1) * q].iter_mut().zip(&response_loading) {
                    *s -= (l * c) * score_norm;
                }
            }
            for (j, r) in rotation.iter().enumerate() {
                for (b, c) in coefficients[j * q..(j + 1) * q]
                    .iter_mut()
                    .zip(&response_loading)
                {
                    *b += r * c;
                }
            }
            component_coefficients.push(Mat {
                rows: p,
                cols: q,
                data: coefficients.clone(),
            });

            weights.push(weight);
            loadings.push(loading);
            rotations.push(rotation);
            if let Some(score) = score {
                scores.push(score);
            }
            hx_all.push(hx);
            y_loadings.push(response_loading);
        }

        // Algorithm 2 forms the scores once, T = X R.
        if algorithm == Algorithm::Ikpls2 {
            scores = rotations
                .iter()
                .map(|r| (0..n).map(|i| dot(xc.row(i), r)).collect())
                .collect();
        }

        // finalizePLSState: later coefficients repeat the last stable fit
        // (zeros when nothing was extracted).
        while component_coefficients.len() < count {
            let last = component_coefficients
                .last()
                .cloned()
                .unwrap_or_else(|| Mat::zeros(p, q));
            component_coefficients.push(last);
        }

        let explained_x =
            explained_variance_ratio(&xc.data, n, p, &scores, &loadings, &hx_all, stable, count);
        let y_columns: Vec<Vec<f64>> = (0..q).map(|k| yc.column(k)).collect();
        let hy: Vec<Vec<f64>> = scores
            .iter()
            .take(stable)
            .map(|t| y_columns.iter().map(|c| dot(c, t)).collect())
            .collect();
        let explained_y =
            explained_variance_ratio(&yc.data, n, q, &scores, &y_loadings, &hy, stable, count);

        // Coef = ((B ./ XStd') .* YStd)' in original units, q x p.
        let mut coef = Mat::zeros(q, p);
        for j in 0..p {
            for k in 0..q {
                let b = coefficients[j * q + k];
                coef.data[k * p + j] = if scale { (b / x_std[j]) * y_std[k] } else { b };
            }
        }
        let intercept: Vec<f64> = (0..q)
            .map(|k| y_mean[k] - dot(&x_mean, coef.row(k)))
            .collect();

        let pad = |columns: &mut Vec<Vec<f64>>, length: usize| {
            while columns.len() < count {
                columns.push(vec![0.0; length]);
            }
        };
        pad(&mut weights, p);
        pad(&mut loadings, p);
        pad(&mut rotations, p);
        pad(&mut scores, n);
        pad(&mut y_loadings, q);

        Ok(Self {
            num_components: count,
            scale,
            algorithm,
            x_mean,
            x_std,
            y_mean,
            y_std,
            x_scores: Mat::from_columns(n, &scores),
            x_weights: Mat::from_columns(p, &weights),
            x_loadings: Mat::from_columns(p, &loadings),
            x_rotations: Mat::from_columns(p, &rotations),
            y_loadings: Mat::from_columns(q, &y_loadings),
            component_coefficients,
            coef,
            intercept,
            explained_x_variance_ratio: explained_x,
            explained_y_variance_ratio: explained_y,
            max_stable_components: stable,
            response_rank,
        })
    }

    /// Number of variables the model was fitted on (PATworks `NumFeaturesIn`).
    pub fn num_features(&self) -> usize {
        self.x_mean.len()
    }

    /// The most independent rows that `coef` can have: one for each component,
    /// and one for each response that is no sum of multiples of the others. The
    /// coefficients are linear in the centred responses, so a third that is 100
    /// minus the other two adds no direction. It is counted in the responses:
    /// in the coefficients of more components than the spectra have real
    /// directions its rounding is magnified and no longer looks like one. For
    /// [`crate::feature_selection::pooled_selectivity_ratios`].
    pub fn coefficient_rank(&self) -> usize {
        self.max_stable_components.min(self.response_rank)
    }

    /// Number of responses q (PATworks `NumResponses`).
    pub fn num_responses(&self) -> usize {
        self.y_mean.len()
    }

    /// Response weights, equal to the response loadings (PATworks `YWeights`).
    pub fn y_weights(&self) -> &Mat {
        &self.y_loadings
    }

    /// q x A response rotations, `pinv(YLoadings')` with singular values
    /// below `eps * max(s)` dropped (PATworks `YRotations`, `relativePinv`).
    pub fn y_rotations(&self) -> Mat {
        relative_pinv_transposed(&self.y_loadings)
    }

    /// Names of the latent outputs, "plsregression0", "plsregression1", ...
    pub fn feature_names_out(&self) -> Vec<String> {
        (0..self.num_components)
            .map(|a| format!("plsregression{a}"))
            .collect()
    }

    fn check_features(&self, x: &Mat) -> Result<()> {
        if x.cols != self.num_features() {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.num_features(),
                    x.cols
                ),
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

    fn check_responses(&self, y: &Mat, rows: usize) -> Result<()> {
        if y.rows != rows || y.cols != self.num_responses() {
            return Err(Error::new(
                "patworks:regression:ResponseSize",
                format!(
                    "Expected {rows} x {} responses, received {} x {}.",
                    self.num_responses(),
                    y.rows,
                    y.cols
                ),
            ));
        }
        if !y.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Responses must be finite (no NaN or Inf).",
            ));
        }
        Ok(())
    }

    fn check_count(&self, components: usize) -> Result<()> {
        if components < 1 || components > self.num_components {
            return Err(Error::new(
                "patworks:regression:ComponentCount",
                format!("Choose between 1 and {} components.", self.num_components),
            ));
        }
        Ok(())
    }

    /// `(X - XMean) ./ XStd`.
    fn scaled(&self, x: &Mat) -> Mat {
        let mut out = x.clone();
        for i in 0..x.rows {
            for ((v, m), s) in out.row_mut(i).iter_mut().zip(&self.x_mean).zip(&self.x_std) {
                *v = (*v - m) / s;
            }
        }
        out
    }

    /// `Xs * B .* YStd + YMean` for one p x q coefficient matrix.
    fn predict_scaled(&self, xs: &Mat, coefficients: &Mat) -> Mat {
        let (p, q) = (coefficients.rows, coefficients.cols);
        // Columns of B contiguous, so each prediction is one dot product.
        let columns: Vec<Vec<f64>> = (0..q).map(|k| coefficients.column(k)).collect();
        debug_assert_eq!(xs.cols, p);
        let mut out = Mat::zeros(xs.rows, q);
        for i in 0..xs.rows {
            for (k, column) in columns.iter().enumerate() {
                out.data[i * q + k] = dot(xs.row(i), column) * self.y_std[k] + self.y_mean[k];
            }
        }
        out
    }

    /// n x q predicted responses with all fitted components.
    pub fn predict(&self, x: &Mat) -> Result<Mat> {
        self.predict_with(x, self.num_components)
    }

    /// n x q predicted responses with the leading `components` latent variables.
    pub fn predict_with(&self, x: &Mat, components: usize) -> Result<Mat> {
        self.check_features(x)?;
        self.check_count(components)?;
        Ok(self.predict_scaled(
            &self.scaled(x),
            &self.component_coefficients[components - 1],
        ))
    }

    /// A predictions of n x q: entry `a` uses the leading `a + 1` latent
    /// variables (PATworks' A-by-n-by-q `predictAllComponents`).
    pub fn predict_all_components(&self, x: &Mat) -> Result<Vec<Mat>> {
        self.check_features(x)?;
        let xs = self.scaled(x);
        Ok(self
            .component_coefficients
            .iter()
            .map(|b| self.predict_scaled(&xs, b))
            .collect())
    }

    /// n x A scores of new samples, `((X - XMean) ./ XStd) R`.
    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        self.check_features(x)?;
        let count = self.num_components;
        let rotations: Vec<Vec<f64>> = (0..count).map(|a| self.x_rotations.column(a)).collect();
        let xs = self.scaled(x);
        let mut out = Mat::zeros(x.rows, count);
        for i in 0..x.rows {
            for (a, r) in rotations.iter().enumerate() {
                out.data[i * count + a] = dot(xs.row(i), r);
            }
        }
        Ok(out)
    }

    /// n x A response scores, `((Y - YMean) ./ YStd) YRotations` (the second
    /// output of PATworks' `transform(X, Y)`).
    pub fn transform_y(&self, y: &Mat) -> Result<Mat> {
        self.check_responses(y, y.rows)?;
        Ok(response_scores(
            y,
            &self.y_loadings,
            &self.y_mean,
            &self.y_std,
        ))
    }

    /// X reconstructed from n x k scores (k <= A):
    /// `T P(:, 1:k)' .* XStd + XMean`.
    pub fn inverse_transform(&self, scores: &Mat) -> Result<Mat> {
        from_scores(scores, &self.x_loadings, &self.x_std, &self.x_mean)
    }

    /// Responses reconstructed from n x k response scores (k <= A):
    /// `U Q(:, 1:k)' .* YStd + YMean`.
    pub fn inverse_transform_y(&self, scores: &Mat) -> Result<Mat> {
        from_scores(scores, &self.y_loadings, &self.y_std, &self.y_mean)
    }

    /// Coefficients in original units (q x p) for the leading `components` LVs.
    pub fn coef_with(&self, components: usize) -> Result<Mat> {
        self.check_count(components)?;
        let b = &self.component_coefficients[components - 1];
        let (p, q) = (b.rows, b.cols);
        let mut out = Mat::zeros(q, p);
        for j in 0..p {
            for k in 0..q {
                out.data[k * p + j] = (b.data[j * q + k] / self.x_std[j]) * self.y_std[k];
            }
        }
        Ok(out)
    }

    /// R² of the predictions with all components, averaged uniformly over
    /// the responses (PATworks `score`, with optional `SampleWeights`).
    ///
    /// Fewer than two samples give NaN (PATworks warns
    /// `patworks:regression:UndefinedR2`). A response that is constant
    /// over the weighted rows scores 1 when predicted exactly, else 0. With
    /// one positive weight the score is the share of responses predicted
    /// exactly, as in PATworks.
    pub fn score(&self, x: &Mat, y: &Mat, sample_weights: Option<&[f64]>) -> Result<f64> {
        let prediction = self.predict(x)?;
        self.check_responses(y, x.rows)?;
        let n = y.rows;
        let weights: Vec<f64> = match sample_weights {
            None => vec![1.0; n],
            Some(w) => {
                if w.len() != n || w.iter().any(|v| !v.is_finite() || *v < 0.0) {
                    return Err(Error::new(
                        "patworks:regression:InvalidSampleWeight",
                        "SampleWeights must be nonnegative with one value per sample.",
                    ));
                }
                w.to_vec()
            }
        };
        let total: f64 = weights.iter().sum();
        if !total.is_finite() || total <= 0.0 {
            return Err(Error::new(
                "patworks:regression:InvalidSampleWeight",
                "SampleWeights must have a finite positive sum.",
            ));
        }
        if n < 2 {
            return Ok(f64::NAN);
        }
        let active: Vec<usize> = (0..n).filter(|&i| weights[i] > 0.0).collect();
        let q = self.num_responses();
        if active.len() == 1 {
            let i = active[0];
            let exact = (0..q)
                .filter(|&k| y.get(i, k) == prediction.get(i, k))
                .count();
            return Ok(exact as f64 / q as f64);
        }
        // patworks.metrics.evaluate, Metric="r2", weighted branch.
        let normalized: Vec<f64> = active.iter().map(|&i| weights[i] / total).collect();
        let mut sum = 0.0;
        for k in 0..q {
            let mut numerator = 0.0;
            let mut center = 0.0;
            for (&i, w) in active.iter().zip(&normalized) {
                let residual = prediction.get(i, k) - y.get(i, k);
                numerator += w * residual * residual;
                center += w * y.get(i, k);
            }
            let mut denominator = 0.0;
            for (&i, w) in active.iter().zip(&normalized) {
                let d = y.get(i, k) - center;
                denominator += w * d * d;
            }
            let first = y.get(active[0], k);
            let constant = active.iter().all(|&i| y.get(i, k) == first);
            sum += if constant {
                if numerator == 0.0 {
                    1.0
                } else {
                    0.0
                }
            } else {
                1.0 - numerator / denominator
            };
        }
        Ok(sum / q as f64)
    }
}

/// Centre (and with `scale` autoscale, std with n - 1; one for constant
/// columns and deviations at or below eps) as `preparePLSBlocks`.
pub(crate) fn prepare_block(block: &Mat, scale: bool) -> (Mat, Vec<f64>, Vec<f64>) {
    let (n, width) = (block.rows, block.cols);
    let mean = block.column_means();
    let std = if scale {
        pls_scale(block, &mean)
    } else {
        vec![1.0; width]
    };
    let mut centred = Mat::zeros(n, width);
    for i in 0..n {
        let source = block.row(i);
        let target = centred.row_mut(i);
        for j in 0..width {
            target[j] = (source[j] - mean[j]) / std[j];
        }
    }
    (centred, mean, std)
}

/// How many columns of the responses `y` are independent, but for a constant
/// (at least 1), from the centred block `yc` and its scales. The columns are
/// brought to norm one, so units do not matter. A combination `v` of them is
/// taken for zero when it is no larger than the rounding of the values that go
/// into it: `max(n, q) eps (s_1 + sum_k |v_k| max|y_k| / ||yc_k||)`. A sum that
/// holds to two decimals only is far above that, and counts.
pub(crate) fn independent_columns(y: &Mat, yc: &Mat, scales: &[f64]) -> usize {
    let (n, q) = (y.rows, y.cols);
    if q == 1 {
        return 1;
    }
    let unit = n.max(q) as f64 * f64::EPSILON;
    let mut block = Mat::zeros(n, q);
    let mut rounding = vec![0.0; q];
    for k in 0..q {
        let column = yc.column(k);
        // (By its largest value first: no overflow, whatever the unit.)
        let peak = column.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let largest = y.column(k).iter().fold(0.0f64, |m, v| m.max(v.abs())) / scales[k];
        // A constant column is rounding alone: it stays zero.
        if peak > unit * largest {
            let size = norm(&column.iter().map(|v| v / peak).collect::<Vec<f64>>());
            rounding[k] = largest / peak / size;
            for (i, v) in column.iter().enumerate() {
                block.data[i * q + k] = v / peak / size;
            }
        }
    }
    let svd = svd_econ(&block);
    let independent = (0..svd.s.len())
        .filter(|&c| {
            let v = svd.v.column(c);
            let of_values: f64 = v.iter().zip(&rounding).map(|(v, r)| v.abs() * r).sum();
            svd.s[c] > unit * (svd.s[0] + of_values)
        })
        .count();
    independent.max(1)
}

/// `X' * v` for row-major X.
pub(crate) fn xt_times(x: &Mat, v: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; x.cols];
    for (i, scale) in v.iter().enumerate().take(x.rows) {
        for (o, value) in out.iter_mut().zip(x.row(i)) {
            *o += scale * value;
        }
    }
    out
}

/// `X'X` (p x p, row-major), the upper triangle by 4 x 4 tiles: X is packed
/// into panels of four columns stored row by row (zero-padded), so the
/// kernel's loads are contiguous and its 16 accumulators stay in registers
/// (the usual GEMM micro-kernel); the lower triangle is mirrored.
fn gram_matrix(x: &Mat) -> Vec<f64> {
    let (n, p) = (x.rows, x.cols);
    let panels = p.div_ceil(4);
    let mut packed = vec![0.0; panels * n * 4];
    for i in 0..n {
        for (j, v) in x.row(i).iter().enumerate() {
            packed[((j / 4) * n + i) * 4 + j % 4] = *v;
        }
    }
    let panel = |index: usize| &packed[index * n * 4..(index + 1) * n * 4];
    let mut g = vec![0.0; p * p];
    for pj in 0..panels {
        let a = panel(pj);
        for pk in pj..panels {
            let b = panel(pk);
            let mut tile = [[0.0f64; 4]; 4];
            for (ar, bc) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
                for (row, av) in tile.iter_mut().zip(ar) {
                    for (t, bv) in row.iter_mut().zip(bc) {
                        *t += av * bv;
                    }
                }
            }
            for (r, row) in tile.iter().enumerate() {
                for (c, value) in row.iter().enumerate() {
                    let (j, k) = (4 * pj + r, 4 * pk + c);
                    if j < p && k < p {
                        g[j * p + k] = *value;
                        g[k * p + j] = *value;
                    }
                }
            }
        }
    }
    g
}

pub(crate) struct Direction {
    /// p unit weight.
    pub(crate) weight: Vec<f64>,
    /// `||S c||` (q < p) or `||S||` (q = 1); unused for q >= p.
    weight_norm: f64,
    /// Unit dominant eigenvector `c` of `S'S` (q < p only).
    eigen_response: Vec<f64>,
    /// Dominant eigenvalue of `S'S` or `SS'` (q > 1).
    eigenvalue: f64,
}

/// Unit weight `w`, the dominant left singular vector of `S` (p x q), from
/// the smaller Gram eigenproblem, or `None` when the dominant singular value
/// is negligible against `reference` (`dominantDirection` in fitIKPLS.m).
pub(crate) fn dominant_direction(
    s: &[f64],
    p: usize,
    q: usize,
    tol: f64,
    reference: f64,
    cross_norm: f64,
) -> Option<Direction> {
    if q == 1 {
        let weight_norm = norm(s);
        if weight_norm <= tol * reference {
            return None;
        }
        return Some(Direction {
            weight: s.iter().map(|v| v / weight_norm).collect(),
            weight_norm,
            eigen_response: Vec::new(),
            eigenvalue: 0.0,
        });
    }
    if q < p {
        // S'S, q x q.
        let mut gram = vec![0.0; q * q];
        for j in 0..p {
            let row = &s[j * q..(j + 1) * q];
            for a in 0..q {
                for b in 0..q {
                    gram[a * q + b] += row[a] * row[b];
                }
            }
        }
        let (eigenvalue, eigen_response) = dominant_eigenpair(gram, q);
        let mut weight: Vec<f64> = (0..p)
            .map(|j| dot(&s[j * q..(j + 1) * q], &eigen_response))
            .collect();
        let weight_norm = norm(&weight);
        if weight_norm <= tol * reference {
            return None;
        }
        weight.iter_mut().for_each(|w| *w /= weight_norm);
        Some(Direction {
            weight,
            weight_norm,
            eigen_response,
            // sqrt(lambda) enters q_a; a round-off negative lambda cannot
            // pass the test above, but clamp it rather than take a NaN root.
            eigenvalue: eigenvalue.max(0.0),
        })
    } else {
        // SS', p x p.
        let mut gram = vec![0.0; p * p];
        for a in 0..p {
            for b in 0..=a {
                let value = dot(&s[a * q..(a + 1) * q], &s[b * q..(b + 1) * q]);
                gram[a * p + b] = value;
                gram[b * p + a] = value;
            }
        }
        let (eigenvalue, weight) = dominant_eigenpair(gram, p);
        if eigenvalue.abs() <= tol * reference * cross_norm {
            return None;
        }
        Some(Direction {
            weight,
            weight_norm: 0.0,
            eigen_response: Vec::new(),
            eigenvalue,
        })
    }
}

/// Largest eigenvalue of the symmetric k x k matrix `a` (row-major) and its
/// unit eigenvector, by cyclic Jacobi rotations. MATLAB's `eig` (LAPACK
/// `dsyev`) is replaced by Jacobi, which computes every eigenpair of a small
/// symmetric matrix to working accuracy; the eigenvector's sign is
/// arbitrary, as in MATLAB, and the PLS model does not depend on it.
///
/// The matrix is first scaled by a power of two that brings its largest
/// entry near one (exact: no rounding), and the eigenvalue scaled back, so
/// the squared entries of the convergence test neither overflow nor
/// underflow for data in any units (X and Y of order 1e+-40 give Gram
/// entries beyond 1e+-154, whose squares do), as LAPACK scales internally.
pub(crate) fn dominant_eigenpair(mut a: Vec<f64>, k: usize) -> (f64, Vec<f64>) {
    let largest = a.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let exponent = if largest > 0.0 && largest.is_finite() {
        largest.log2().floor() as i32
    } else {
        0
    };
    a.iter_mut()
        .for_each(|x| *x = times_power_of_two(*x, -exponent));
    let mut v = vec![0.0; k * k];
    for i in 0..k {
        v[i * k + i] = 1.0;
    }
    let frobenius = norm(&a);
    // Quadratic convergence: 4-5 sweeps for the matrices of the tests.
    for _sweep in 0..100 {
        let mut off = 0.0;
        for i in 0..k {
            for j in i + 1..k {
                off += a[i * k + j] * a[i * k + j];
            }
        }
        if off.sqrt() <= f64::EPSILON * frobenius * 1e-3 || off == 0.0 {
            break;
        }
        for i in 0..k {
            for j in i + 1..k {
                let aij = a[i * k + j];
                if aij == 0.0 {
                    continue;
                }
                let (aii, ajj) = (a[i * k + i], a[j * k + j]);
                // Zero a_ij with the rotation [c s; -s c] (Golub & Van Loan,
                // Algorithm 8.4.1), the smaller of the two angles.
                let theta = (ajj - aii) / (2.0 * aij);
                let t = theta.signum() / (theta.abs() + theta.hypot(1.0));
                let c = 1.0 / t.hypot(1.0);
                let s = t * c;
                for m in 0..k {
                    let (amk_i, amk_j) = (a[m * k + i], a[m * k + j]);
                    a[m * k + i] = c * amk_i - s * amk_j;
                    a[m * k + j] = s * amk_i + c * amk_j;
                }
                for m in 0..k {
                    let (ai_m, aj_m) = (a[i * k + m], a[j * k + m]);
                    a[i * k + m] = c * ai_m - s * aj_m;
                    a[j * k + m] = s * ai_m + c * aj_m;
                }
                a[i * k + j] = 0.0;
                a[j * k + i] = 0.0;
                for m in 0..k {
                    let (vm_i, vm_j) = (v[m * k + i], v[m * k + j]);
                    v[m * k + i] = c * vm_i - s * vm_j;
                    v[m * k + j] = s * vm_i + c * vm_j;
                }
            }
        }
    }
    // MATLAB's max: the first of equal largest values.
    let mut best = 0;
    for i in 1..k {
        if a[i * k + i] > a[best * k + best] {
            best = i;
        }
    }
    let vector: Vec<f64> = (0..k).map(|m| v[m * k + best]).collect();
    (times_power_of_two(a[best * k + best], exponent), vector)
}

/// `x * 2^e`, exact unless the result over- or underflows; the factor is
/// applied in two halves so that it is itself representable for any
/// exponent of a finite double.
fn times_power_of_two(x: f64, e: i32) -> f64 {
    let half = e / 2;
    x * 2f64.powi(half) * 2f64.powi(e - half)
}

/// `pinv(L')` for the q x A loadings `L`, as PATworks' `relativePinv`:
/// singular values at or below `eps * max(s)` are dropped; a zero matrix
/// gives zeros. Returns q x A.
fn relative_pinv_transposed(loadings: &Mat) -> Mat {
    let (q, count) = (loadings.rows, loadings.cols);
    // M = L' is A x q.
    let mut m = Mat::zeros(count, q);
    for k in 0..q {
        for a in 0..count {
            m.data[a * q + k] = loadings.get(k, a);
        }
    }
    let svd = svd_econ(&m);
    let largest = svd.s.iter().cloned().fold(0.0, f64::max);
    let tolerance = f64::EPSILON * largest;
    // pinv(M) = V diag(1/s) U', q x A.
    let mut out = Mat::zeros(q, count);
    for (index, s) in svd.s.iter().enumerate() {
        if *s <= tolerance || *s == 0.0 {
            continue;
        }
        for k in 0..q {
            let factor = svd.v.get(k, index) / s;
            if factor == 0.0 {
                continue;
            }
            for a in 0..count {
                out.data[k * count + a] += factor * svd.u.get(a, index);
            }
        }
    }
    out
}

/// n x A response scores of a PLS with these q x A loadings:
/// `((Y - mean) ./ std) pinv(Q')`. A row with a NaN has NaN alone.
pub fn response_scores(y: &Mat, y_loadings: &Mat, y_mean: &[f64], y_std: &[f64]) -> Mat {
    let rotations = relative_pinv_transposed(y_loadings);
    let mut out = Mat::zeros(y.rows, y_loadings.cols);
    for i in 0..y.rows {
        let target = out.row_mut(i);
        for (k, v) in y.row(i).iter().enumerate() {
            let scaled = (v - y_mean[k]) / y_std[k];
            for (t, r) in target.iter_mut().zip(rotations.row(k)) {
                *t += scaled * r;
            }
        }
    }
    out
}

/// One block of a PLS, spectra or responses, from n x k scores, k at most
/// the A columns of its loadings.
pub fn from_scores(scores: &Mat, loadings: &Mat, std: &[f64], mean: &[f64]) -> Result<Mat> {
    if scores.cols > loadings.cols {
        return Err(Error::new(
            "patworks:regression:ScoreSize",
            "A score matrix cannot exceed the fitted component count.",
        ));
    }
    if !scores.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Scores must be finite (no NaN or Inf).",
        ));
    }
    Ok(reconstruct(scores, loadings, std, mean))
}

/// `S L(:, 1:k)' .* std + mean` for n x k scores `S`.
pub(crate) fn reconstruct(scores: &Mat, loadings: &Mat, std: &[f64], mean: &[f64]) -> Mat {
    let width = loadings.rows;
    let k = scores.cols;
    let mut out = Mat::zeros(scores.rows, width);
    for i in 0..scores.rows {
        let target = out.row_mut(i);
        for (j, t) in target.iter_mut().enumerate() {
            let value = dot(scores.row(i), &loadings.row(j)[..k]);
            *t = value * std[j] + mean[j];
        }
    }
    out
}

/// Explained variance per component in O(A) from scores and loadings, without
/// deflating the n-by-width block (`explainedVarianceRatio` in fitIKPLS.m):
/// with `E_a = E_{a-1} - t_a l_a'`,
/// `||E_a||^2 = ||E_{a-1}||^2 - (2 t_a' E_{a-1} l_a - (t_a't_a)(l_a'l_a))` and
/// `t_a' E_{a-1} l_a = c_a' l_a - sum_{j<a} (t_a't_j)(l_j'l_a)`, `c_a = block' t_a`.
/// The variance also subtracts the squared column means of the residual.
#[allow(clippy::too_many_arguments)]
fn explained_variance_ratio(
    block: &[f64],
    n: usize,
    width: usize,
    scores: &[Vec<f64>],
    loadings: &[Vec<f64>],
    cross_block: &[Vec<f64>],
    stable: usize,
    count: usize,
) -> Vec<f64> {
    let nf = n as f64;
    let mut col_sum = vec![0.0; width];
    for i in 0..n {
        for (s, v) in col_sum.iter_mut().zip(&block[i * width..(i + 1) * width]) {
            *s += v;
        }
    }
    let sum_squares = dot(block, block);
    let total = (sum_squares - dot(&col_sum, &col_sum) / nf) / nf;
    if stable == 0 || total == 0.0 {
        return vec![0.0 / total; count];
    }
    let mut ratios = vec![0.0; count];
    let mut frob_after = sum_squares;
    let mut running_sum = col_sum;
    let mut previous = total;
    for a in 0..stable {
        let mut cross_term = dot(&cross_block[a], &loadings[a]);
        for j in 0..a {
            cross_term -= dot(&scores[a], &scores[j]) * dot(&loadings[j], &loadings[a]);
        }
        let delta =
            2.0 * cross_term - dot(&scores[a], &scores[a]) * dot(&loadings[a], &loadings[a]);
        frob_after -= delta;
        let score_sum: f64 = scores[a].iter().sum();
        for (s, l) in running_sum.iter_mut().zip(&loadings[a]) {
            *s -= score_sum * l;
        }
        let var_after = (frob_after - dot(&running_sum, &running_sum) / nf) / nf;
        ratios[a] = (previous - var_after) / total;
        previous = var_after;
    }
    ratios
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pls::Pls;

    /// 9 samples, 6 variables, 3 responses (two linear in X plus noise, one
    /// nonlinear).
    fn toy() -> (Mat, Mat) {
        let mut state = 12345u64;
        let mut next = || {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
        };
        let (n, p) = (9, 6);
        let x = Mat::new(n, p, (0..n * p).map(|_| next()).collect()).unwrap();
        let mut y = Mat::zeros(n, 3);
        for i in 0..n {
            let r = x.row(i);
            let noise = 0.05 * next();
            y.data[i * 3] = 1.5 * r[0] - 0.7 * r[2] + noise;
            y.data[i * 3 + 1] = r[1] + 0.3 * r[3] - 0.2 * r[5] + 0.01 * next();
            y.data[i * 3 + 2] = (r[0] * r[4]).exp();
        }
        (x, y)
    }

    /// n x p uniform(-0.5, 0.5) values from a 64-bit LCG.
    fn uniform(n: usize, p: usize, seed: u64) -> Mat {
        let mut state = seed;
        let data = (0..n * p)
            .map(|_| {
                state = state
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
            })
            .collect();
        Mat::new(n, p, data).unwrap()
    }

    /// Sample standard deviation of column j, as prepare_block computes it.
    fn column_std(m: &Mat, j: usize) -> f64 {
        let column = m.column(j);
        let mean = m.column_means()[j];
        let ss: f64 = column.iter().map(|v| (v - mean) * (v - mean)).sum();
        (ss / (m.rows - 1) as f64).sqrt()
    }

    fn options(count: usize, scale: bool, algorithm: Algorithm) -> Pls2Options {
        Pls2Options {
            num_components: count,
            scale,
            algorithm,
        }
    }

    #[test]
    fn jacobi_finds_the_dominant_eigenpair() {
        let a = vec![4.0, 1.0, 0.5, 1.0, 3.0, 0.2, 0.5, 0.2, 1.0];
        let (value, vector) = dominant_eigenpair(a.clone(), 3);
        for i in 0..3 {
            let av: f64 = (0..3).map(|j| a[i * 3 + j] * vector[j]).sum();
            assert!((av - value * vector[i]).abs() < 1e-14);
        }
        assert!((norm(&vector) - 1.0).abs() < 1e-15);
        // Characteristic polynomial check: the trace bounds the others.
        assert!(value > 4.0 && value < 5.0);
    }

    #[test]
    fn jacobi_is_unaffected_by_the_scale_of_the_matrix() {
        // Entries of 1e+-150 square to 1e+-300 in the convergence test; the
        // solver scales by a power of two first, so the eigenvector is the
        // same bits and the eigenvalue exactly scaled.
        let s = uniform(10, 4, 7);
        let mut gram = vec![0.0; 16];
        for i in 0..10 {
            for a in 0..4 {
                for b in 0..4 {
                    gram[a * 4 + b] += s.get(i, a) * s.get(i, b);
                }
            }
        }
        let (value, vector) = dominant_eigenpair(gram.clone(), 4);
        for factor in [1e150, 1e-150, 1e300, 1e-300] {
            let big: Vec<f64> = gram.iter().map(|v| v * factor).collect();
            let (scaled_value, scaled_vector) = dominant_eigenpair(big.clone(), 4);
            for (a, b) in vector.iter().zip(&scaled_vector) {
                assert!((a - b).abs() < 1e-14, "factor {factor:e}");
            }
            assert!((scaled_value / factor - value).abs() < 1e-14 * value);
            for i in 0..4 {
                let av: f64 = (0..4).map(|j| big[i * 4 + j] * scaled_vector[j]).sum();
                assert!((av - scaled_value * scaled_vector[i]).abs() < 1e-13 * scaled_value);
            }
        }
    }

    #[test]
    fn units_of_x_and_y_do_not_change_the_fit() {
        let (x, y) = toy();
        // q = 3 < p = 6 (S'S route) and q = 3 >= p = 3 (SS' route).
        for (xs, count) in [(x.clone(), 4), (x.select_columns(0, 3), 2)] {
            for algorithm in [Algorithm::Ikpls1, Algorithm::Ikpls2] {
                let base = Pls2::fit(&xs, &y, &options(count, false, algorithm)).unwrap();
                let reference = base.predict(&xs).unwrap();
                for factor in [1e40, 1e-40] {
                    let scale = |m: &Mat| {
                        Mat::new(m.rows, m.cols, m.data.iter().map(|v| v * factor).collect())
                            .unwrap()
                    };
                    let (xf, yf) = (scale(&xs), scale(&y));
                    let model = Pls2::fit(&xf, &yf, &options(count, false, algorithm)).unwrap();
                    assert_eq!(model.max_stable_components, count);
                    let predicted = model.predict(&xf).unwrap();
                    for (a, b) in predicted.data.iter().zip(&reference.data) {
                        assert!((a / factor - b).abs() < 1e-12, "factor {factor:e}");
                    }
                }
            }
        }
    }

    #[test]
    fn stopping_reference_floor_stops_on_constant_responses_that_do_not_centre_exactly() {
        // y = [0.1, 0.2] in every row: the mean of ten 0.1 is not 0.1, so
        // the centred Y is round-off (~1e-17), not zero. Only the S0 floor
        // 4 sqrt(n) ||X||_F ||mean(Y)./std(Y)|| recognises its X'Y as
        // negligible; without it, three spurious components are extracted.
        let x = uniform(10, 5, 3);
        let y = Mat::new(10, 2, [0.1, 0.2].repeat(10)).unwrap();
        assert_ne!(
            y.column_means()[0],
            0.1,
            "precondition: the mean must round"
        );
        for scale in [false, true] {
            for algorithm in [Algorithm::Ikpls1, Algorithm::Ikpls2] {
                let model = Pls2::fit(&x, &y, &options(3, scale, algorithm)).unwrap();
                assert_eq!(model.max_stable_components, 0, "scale {scale}");
                assert!(model.coef.data.iter().all(|v| *v == 0.0));
            }
        }
    }

    #[test]
    fn std_floor_leaves_a_constant_column_of_tiny_spread_unscaled() {
        // A constant column of 0.1 has a computed sample std of ~1e-17 (the
        // mean rounds): at or below eps it is replaced by one, so the column
        // stays round-off and the fit equals the fit without it. Without the
        // floor the column is divided by 1e-17 and dominates the model.
        let mut x = uniform(20, 6, 9);
        let y_source = uniform(20, 2, 10);
        let mut y = Mat::zeros(20, 2);
        for i in 0..20 {
            let r = x.row(i);
            y.data[i * 2] = r[0] - 0.5 * r[4] + 0.1 * y_source.get(i, 0);
            y.data[i * 2 + 1] = r[1] + r[5] + 0.1 * y_source.get(i, 1);
        }
        for i in 0..20 {
            x.data[i * 6 + 3] = 0.1;
        }
        let spread = column_std(&x, 3);
        assert!(
            spread > 0.0 && spread <= f64::EPSILON,
            "precondition: {spread:e}"
        );
        let model = Pls2::fit(&x, &y, &options(4, true, Algorithm::Ikpls1)).unwrap();
        assert_eq!(model.x_std[3], 1.0);
        let kept: Vec<usize> = vec![0, 1, 2, 4, 5];
        let mut reduced = Mat::zeros(20, 5);
        for i in 0..20 {
            for (c, &j) in kept.iter().enumerate() {
                reduced.data[i * 5 + c] = x.get(i, j);
            }
        }
        let without = Pls2::fit(&reduced, &y, &options(4, true, Algorithm::Ikpls1)).unwrap();
        for k in 0..2 {
            assert!(model.coef.get(k, 3).abs() < 1e-14);
            for (c, &j) in kept.iter().enumerate() {
                assert!((model.coef.get(k, j) - without.coef.get(k, c)).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn constant_columns_with_a_rounded_mean_keep_scale_one() {
        // PATworks since 1.2.0 (columnSD in preparePLSBlocks): fifteen 1000.1
        // have the mean 1000.1000000000003 and a computed std of ~1e-13, more
        // than eps. Divided by it, a constant response stopped the fit before
        // the first component of EVERY response, and a constant predictor got
        // a coefficient of its own.
        let x = uniform(15, 5, 21);
        let mut y = uniform(15, 3, 22);
        for i in 0..15 {
            y.data[i * 3 + 1] = 1000.1;
        }
        let spread = column_std(&y, 1);
        assert!(
            spread > f64::EPSILON && spread < 1e-10,
            "precondition: {spread:e}"
        );
        for algorithm in [Algorithm::Ikpls1, Algorithm::Ikpls2] {
            let model = Pls2::fit(&x, &y, &options(3, true, algorithm)).unwrap();
            assert_eq!(model.y_std[1], 1.0);
            assert_eq!(model.max_stable_components, 3);
            let predicted = model.predict(&x).unwrap();
            for i in 0..15 {
                assert!((predicted.get(i, 1) - 1000.1).abs() < 1e-9);
            }
        }
        let centred_only = Pls2::fit(&x, &y, &options(3, false, Algorithm::Ikpls1)).unwrap();
        assert_eq!(centred_only.max_stable_components, 3);

        let mut x = uniform(15, 6, 23);
        for i in 0..15 {
            x.data[i * 6 + 2] = 7.3;
        }
        let y = uniform(15, 3, 24);
        let model = Pls2::fit(&x, &y, &options(3, true, Algorithm::Ikpls1)).unwrap();
        assert_eq!(model.x_std[2], 1.0);
        for k in 0..3 {
            let own = model.coef.get(k, 2).abs();
            assert!(own < 1e-12, "constant predictor coefficient {own:e}");
        }
    }

    #[test]
    fn structure_holds_for_both_algorithms_and_every_shape_route() {
        let (x, y) = toy();
        // q = 3 < p = 6 (S'S route) and q = 3 >= p = 3 (SS' route).
        for (xs, count) in [(x.clone(), 5), (x.select_columns(0, 3), 3)] {
            for algorithm in [Algorithm::Ikpls1, Algorithm::Ikpls2] {
                for scale in [false, true] {
                    let model = Pls2::fit(&xs, &y, &options(count, scale, algorithm)).unwrap();
                    assert_eq!(model.max_stable_components, count);
                    for a in 0..count {
                        let ta = model.x_scores.column(a);
                        for b in 0..count {
                            if a != b {
                                let tb = model.x_scores.column(b);
                                assert!(dot(&ta, &tb).abs() < 1e-12, "T'T not diagonal");
                            }
                            let rp = dot(&model.x_rotations.column(a), &model.x_loadings.column(b));
                            let expected = if a == b { 1.0 } else { 0.0 };
                            assert!((rp - expected).abs() < 1e-12, "R'P != I");
                        }
                        assert!((norm(&model.x_weights.column(a)) - 1.0).abs() < 1e-14);
                    }
                    // Predictions agree between the paths.
                    let direct = model.predict(&xs).unwrap();
                    let all = model.predict_all_components(&xs).unwrap();
                    let scores = model.transform(&xs).unwrap();
                    for i in 0..xs.rows {
                        for k in 0..3 {
                            let via_coef = dot(xs.row(i), model.coef.row(k)) + model.intercept[k];
                            assert!((via_coef - direct.get(i, k)).abs() < 1e-11);
                            assert_eq!(all[count - 1].get(i, k), direct.get(i, k));
                            let from_scores: f64 = (0..count)
                                .map(|a| scores.get(i, a) * model.y_loadings.get(k, a))
                                .sum::<f64>()
                                * model.y_std[k]
                                + model.y_mean[k];
                            assert!((from_scores - direct.get(i, k)).abs() < 1e-11);
                        }
                        for a in 0..count {
                            assert!((scores.get(i, a) - model.x_scores.get(i, a)).abs() < 1e-12);
                        }
                    }
                    assert_eq!(model.coef_with(count).unwrap().data.len(), 3 * xs.cols);
                }
            }
        }
    }

    #[test]
    fn algorithms_one_and_two_agree() {
        let (x, y) = toy();
        for scale in [false, true] {
            let one = Pls2::fit(&x, &y, &options(4, scale, Algorithm::Ikpls1)).unwrap();
            let two = Pls2::fit(&x, &y, &options(4, scale, Algorithm::Ikpls2)).unwrap();
            for (a, b) in one.coef.data.iter().zip(&two.coef.data) {
                assert!((a - b).abs() < 1e-11);
            }
            for (a, b) in one
                .explained_y_variance_ratio
                .iter()
                .zip(&two.explained_y_variance_ratio)
            {
                assert!((a - b).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn full_rank_pls2_is_least_squares_for_every_response() {
        let (x, y) = toy();
        let model = Pls2::fit(&x, &y, &options(6, false, Algorithm::Ikpls1)).unwrap();
        let fitted = model.predict(&x).unwrap();
        for k in 0..3 {
            let residual: Vec<f64> = (0..x.rows)
                .map(|i| y.get(i, k) - fitted.get(i, k))
                .collect();
            for j in 0..x.cols {
                let centred: Vec<f64> = x.column(j).iter().map(|v| v - model.x_mean[j]).collect();
                assert!(dot(&centred, &residual).abs() < 1e-9);
            }
        }
    }

    #[test]
    fn explained_variance_matches_explicit_deflation() {
        let (x, y) = toy();
        for algorithm in [Algorithm::Ikpls1, Algorithm::Ikpls2] {
            let model = Pls2::fit(&x, &y, &options(4, true, algorithm)).unwrap();
            let (xc, _, _) = prepare_block(&x, true);
            let (yc, _, _) = prepare_block(&y, true);
            for (block, loadings, expected) in [
                (xc, &model.x_loadings, &model.explained_x_variance_ratio),
                (yc, &model.y_loadings, &model.explained_y_variance_ratio),
            ] {
                let mut e = block.clone();
                let total = dot(&e.data, &e.data);
                let mut previous = total;
                for (a, ratio) in expected.iter().enumerate() {
                    let t = model.x_scores.column(a);
                    let l = loadings.column(a);
                    let width = e.cols;
                    for (row, ti) in e.data.chunks_mut(width).zip(&t) {
                        for (value, lj) in row.iter_mut().zip(&l) {
                            *value -= ti * lj;
                        }
                    }
                    let now = dot(&e.data, &e.data);
                    assert!(((previous - now) / total - ratio).abs() < 1e-12);
                    previous = now;
                }
            }
        }
    }

    #[test]
    fn one_response_reproduces_pls1() {
        let (x, y) = toy();
        let y1 = y.select_columns(0, 1);
        for scale in [false, true] {
            let old = Pls::fit(&x, &y1.data, 4, scale).unwrap();
            let new = Pls2::fit(&x, &y1, &options(4, scale, Algorithm::Ikpls1)).unwrap();
            assert_eq!(old.x_scores.data, new.x_scores.data);
            assert_eq!(old.x_rotations.data, new.x_rotations.data);
            assert_eq!(old.y_loadings, new.y_loadings.data);
            assert_eq!(
                old.component_coefficients.data[..6],
                new.component_coefficients[0].data[..]
            );
            assert_eq!(old.coef, new.coef.data);
            assert_eq!(old.predict(&x).unwrap(), new.predict(&x).unwrap().data);
            assert_eq!(
                old.explained_y_variance_ratio,
                new.explained_y_variance_ratio
            );
        }
    }

    #[test]
    fn y_rotations_invert_y_loadings() {
        let (x, y) = toy();
        let model = Pls2::fit(&x, &y, &options(2, false, Algorithm::Ikpls1)).unwrap();
        // q = 3 > A = 2: Q' (2 x 3) has full row rank, so Q' pinv(Q') = I.
        let rotations = model.y_rotations();
        for a in 0..2 {
            for b in 0..2 {
                let value: f64 = (0..3)
                    .map(|k| model.y_loadings.get(k, a) * rotations.get(k, b))
                    .sum();
                let expected = if a == b { 1.0 } else { 0.0 };
                assert!((value - expected).abs() < 1e-12);
            }
        }
        let u = model.transform_y(&y).unwrap();
        let rebuilt = model.inverse_transform_y(&u).unwrap();
        assert_eq!((rebuilt.rows, rebuilt.cols), (9, 3));
    }

    #[test]
    fn rank_deficiency_and_constant_responses_stop_early() {
        // Column 2 = 2 * column 1: one component.
        let x = Mat::new(
            5,
            2,
            vec![1.0, 2.0, 2.0, 4.0, 3.0, 6.0, 5.0, 10.0, 8.0, 16.0],
        )
        .unwrap();
        let y = Mat::new(5, 2, vec![1.1, 0.3, 2.3, 0.1, 2.9, 0.8, 5.2, 0.4, 7.9, 0.2]).unwrap();
        for algorithm in [Algorithm::Ikpls1, Algorithm::Ikpls2] {
            let model = Pls2::fit(&x, &y, &options(2, false, algorithm)).unwrap();
            assert_eq!(model.max_stable_components, 1);
            assert_eq!(
                model.component_coefficients[0],
                model.component_coefficients[1]
            );
            assert!(model.x_scores.column(1).iter().all(|v| *v == 0.0));
            let constant = Mat::new(5, 2, vec![3.0; 10]).unwrap();
            let flat = Pls2::fit(&x, &constant, &options(2, true, algorithm)).unwrap();
            assert_eq!(flat.max_stable_components, 0);
            assert!(flat.predict(&x).unwrap().data.iter().all(|v| *v == 3.0));
            assert_eq!(flat.score(&x, &constant, None).unwrap(), 1.0);
        }
    }

    #[test]
    fn argument_errors_use_patworks_ids() {
        let (x, y) = toy();
        let fit = |x: &Mat, y: &Mat, count| {
            Pls2::fit(x, y, &options(count, false, Algorithm::Ikpls1))
                .unwrap_err()
                .id
        };
        assert_eq!(fit(&x, &y, 7), "patworks:regression:TooManyComponents");
        assert_eq!(fit(&x, &y, 0), "patworks:regression:TooManyComponents");
        assert_eq!(
            fit(&x, &y.select_rows(&[0, 1, 2]), 2),
            "patworks:regression:ResponseSize"
        );
        assert_eq!(
            fit(&x, &Mat::zeros(9, 0), 2),
            "patworks:regression:MissingResponses"
        );
        assert_eq!(
            fit(&x.select_rows(&[0]), &y.select_rows(&[0]), 1),
            "patworks:regression:TooFewSamples"
        );
        let mut bad = y.clone();
        bad.data[4] = f64::NAN;
        assert_eq!(fit(&x, &bad, 2), "MATLAB:validators:mustBeFinite");
        assert_eq!(Algorithm::parse("simpls").unwrap(), Algorithm::Simpls);
        assert_eq!(
            Algorithm::parse("simpel").unwrap_err().id,
            "patworks:regression:InvalidAlgorithm"
        );
        assert_eq!(Algorithm::parse("IKPLS2").unwrap(), Algorithm::Ikpls2);

        let model = Pls2::fit(&x, &y, &options(2, false, Algorithm::Ikpls1)).unwrap();
        assert_eq!(
            model.predict(&x.select_columns(0, 5)).unwrap_err().id,
            "patworks:estimator:FeatureMismatch"
        );
        assert_eq!(
            model.predict_with(&x, 3).unwrap_err().id,
            "patworks:regression:ComponentCount"
        );
        assert_eq!(
            model.transform_y(&y.select_columns(0, 2)).unwrap_err().id,
            "patworks:regression:ResponseSize"
        );
        assert_eq!(
            model.inverse_transform(&Mat::zeros(2, 3)).unwrap_err().id,
            "patworks:regression:ScoreSize"
        );
        assert_eq!(
            model.score(&x, &y, Some(&[1.0; 8])).unwrap_err().id,
            "patworks:regression:InvalidSampleWeight"
        );
        assert_eq!(
            model.feature_names_out(),
            ["plsregression0", "plsregression1"]
        );
    }
}
