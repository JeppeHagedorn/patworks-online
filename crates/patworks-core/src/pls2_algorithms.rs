//! SIMPLS ("simpls", de Jong 1993) and Direct-Scores PLS ("dspls", Andersson
//! 2009) for several responses: `+patworks/+regression/+internal/fitSIMPLS.m`.
//! One response has its own code in [`crate::pls_algorithms`].
//!
//! Both start from `S = X'Y` of the centred (scaled) blocks and take as
//! direction its leading left singular vector; the scores are orthonormal
//! (`T'T = I`) and the Y loadings `q_a = Y't_a`.
//!
//! DSPLS maps the direction to a rotation as IKPLS does and deflates
//! `S <- S - p_a q_a'`: it is the model of IKPLS with other score lengths.
//!
//! SIMPLS applies the direction to the undeflated X and projects S on the
//! complement of the X loadings. With several responses that is another model
//! than PLS2, whose predictions are usually very close; its `x_weights` are its
//! directions orthonormalised in order (sign `w'r > 0`).
//!
//! The stopping rules are those of IKPLS.

use crate::matrix::{dot, norm, Mat};
use crate::pls2::{dominant_direction, independent_columns, prepare_block, xt_times};
use crate::pls2::{Algorithm, Pls2, Pls2Options};

/// `v` less its projections on the orthonormal `basis`, twice ("twice is
/// enough"), with the same multiples of `along` taken from `with`.
fn orthogonalise(v: &mut [f64], basis: &[Vec<f64>], mut with: Option<(&mut [f64], &[Vec<f64>])>) {
    for _ in 0..2 {
        let projections: Vec<f64> = basis.iter().map(|b| dot(b, v)).collect();
        for (k, c) in projections.iter().enumerate() {
            v.iter_mut().zip(&basis[k]).for_each(|(a, b)| *a -= c * b);
            if let Some((other, along)) = &mut with {
                other
                    .iter_mut()
                    .zip(&along[k])
                    .for_each(|(a, b)| *a -= c * b);
            }
        }
    }
}

/// `matrix <- matrix - a b'`, row-major.
fn less_outer(matrix: &mut [f64], a: &[f64], b: &[f64]) {
    for (row, x) in matrix.chunks_exact_mut(b.len()).zip(a) {
        row.iter_mut().zip(b).for_each(|(v, y)| *v -= x * y);
    }
}

/// Shares of the variance of the block (`orthonormalVarianceRatio`), of which
/// `loadings` belong to orthonormal scores.
fn variance_ratios(block: &Mat, loadings: &[Vec<f64>], count: usize) -> Vec<f64> {
    let n = block.rows as f64;
    let total: f64 = (0..block.cols)
        .map(|j| {
            let column = block.column(j);
            let mean = column.iter().sum::<f64>() / n;
            column.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / n
        })
        .sum();
    if loadings.is_empty() || total == 0.0 {
        return vec![0.0 / total; count];
    }
    let mut ratios: Vec<f64> = loadings.iter().map(|l| dot(l, l) / n / total).collect();
    ratios.resize(count, 0.0);
    ratios
}

/// The fit of [`Pls2::fit`] by "simpls" or "dspls", which has checked `x` and `y`.
pub(crate) fn fit_orthonormal(x: &Mat, y: &Mat, options: &Pls2Options) -> Pls2 {
    let (n, p, q) = (x.rows, x.cols, y.cols);
    let count = options.num_components;
    let scale = options.scale;
    let simpls = options.algorithm == Algorithm::Simpls;
    let eps = f64::EPSILON;
    let (xc, x_mean, x_std) = prepare_block(x, scale);
    let (yc, y_mean, y_std) = prepare_block(y, scale);
    let response_rank = independent_columns(y, &yc, &y_std);

    // S = X'Y, p x q.
    let mut cross = vec![0.0; p * q];
    for i in 0..n {
        for (row, xv) in cross.chunks_exact_mut(q).zip(xc.row(i)) {
            row.iter_mut()
                .zip(yc.row(i))
                .for_each(|(s, yv)| *s += xv * yv);
        }
    }
    let cross_norm = norm(&cross);
    let mean_ratio: Vec<f64> = y_mean.iter().zip(&y_std).map(|(m, s)| m / s).collect();
    let initial_norm = cross_norm.max(4.0 * (n as f64).sqrt() * norm(&xc.data) * norm(&mean_ratio));

    let mut weights: Vec<Vec<f64>> = Vec::with_capacity(count);
    let mut loadings: Vec<Vec<f64>> = Vec::with_capacity(count);
    let mut rotations: Vec<Vec<f64>> = Vec::with_capacity(count);
    let mut scores: Vec<Vec<f64>> = Vec::with_capacity(count);
    let mut y_loadings: Vec<Vec<f64>> = Vec::with_capacity(count);
    // SIMPLS's v_a: an orthonormal basis of the X loadings.
    let mut basis: Vec<Vec<f64>> = Vec::new();
    let mut coefficients = Mat::zeros(p, q);
    let mut component_coefficients: Vec<Mat> = Vec::with_capacity(count);
    let mut largest_score_norm = 0.0f64;

    for _ in 0..count {
        let Some(direction) = dominant_direction(&cross, p, q, eps, initial_norm, cross_norm)
        else {
            break;
        };
        let unit = direction.weight;
        let mut rotation = unit.clone();
        if !simpls {
            // r = w - R (P'w).
            for (loading, earlier) in loadings.iter().zip(&rotations) {
                let projection = dot(loading, &unit);
                rotation
                    .iter_mut()
                    .zip(earlier)
                    .for_each(|(r, e)| *r -= projection * e);
            }
        }
        let mut score: Vec<f64> = (0..n).map(|i| dot(xc.row(i), &rotation)).collect();
        orthogonalise(&mut score, &scores, Some((&mut rotation, &rotations)));
        let size = norm(&score);
        largest_score_norm = largest_score_norm.max(size * size);
        if size * size <= eps * largest_score_norm {
            break;
        }
        score.iter_mut().for_each(|v| *v /= size);
        rotation.iter_mut().for_each(|v| *v /= size);
        let loading = xt_times(&xc, &score);
        let y_loading = xt_times(&yc, &score);

        if simpls {
            let mut weight = rotation.clone();
            orthogonalise(&mut weight, &weights, None);
            let mut length = norm(&weight);
            if dot(&weight, &rotation) < 0.0 {
                length = -length;
            }
            weight.iter_mut().for_each(|v| *v /= length);
            weights.push(weight);
            // (A loading within rounding of the span of the earlier ones would
            // deflate S along noise: skipped.)
            let mut v = loading.clone();
            orthogonalise(&mut v, &basis, None);
            let length = norm(&v);
            if length > eps * norm(&loading) {
                v.iter_mut().for_each(|e| *e /= length);
                for _ in 0..2 {
                    let mut along = vec![0.0; q];
                    for (row, e) in cross.chunks_exact(q).zip(&v) {
                        along.iter_mut().zip(row).for_each(|(a, s)| *a += e * s);
                    }
                    less_outer(&mut cross, &v, &along);
                }
                basis.push(v);
            }
        } else {
            weights.push(unit);
            less_outer(&mut cross, &loading, &y_loading);
        }

        for (row, r) in coefficients.data.chunks_exact_mut(q).zip(&rotation) {
            row.iter_mut()
                .zip(&y_loading)
                .for_each(|(b, c)| *b += r * c);
        }
        component_coefficients.push(coefficients.clone());
        loadings.push(loading);
        rotations.push(rotation);
        scores.push(score);
        y_loadings.push(y_loading);
    }

    // finalizePLSState: later coefficients repeat the last stable fit.
    let stable = scores.len();
    component_coefficients.resize(count, coefficients.clone());
    let explained_x = variance_ratios(&xc, &loadings, count);
    let explained_y = variance_ratios(&yc, &y_loadings, count);
    let mut coef = Mat::zeros(q, p);
    for j in 0..p {
        for k in 0..q {
            coef.data[k * p + j] = coefficients.get(j, k) / x_std[j] * y_std[k];
        }
    }
    let intercept = (0..q)
        .map(|k| y_mean[k] - dot(&x_mean, coef.row(k)))
        .collect();
    let block = |mut columns: Vec<Vec<f64>>, rows: usize| {
        columns.resize(count, vec![0.0; rows]);
        Mat::from_columns(rows, &columns)
    };
    Pls2 {
        num_components: count,
        scale,
        algorithm: options.algorithm,
        x_mean,
        x_std,
        y_mean,
        y_std,
        x_scores: block(scores, n),
        x_weights: block(weights, p),
        x_loadings: block(loadings, p),
        x_rotations: block(rotations, p),
        y_loadings: block(y_loadings, q),
        component_coefficients,
        coef,
        intercept,
        explained_x_variance_ratio: explained_x,
        explained_y_variance_ratio: explained_y,
        max_stable_components: stable,
        response_rank,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(n: usize, p: usize, q: usize) -> (Mat, Mat) {
        let wave = |i: usize, j: usize, a: f64, b: f64| ((i as f64) * a + (j as f64) * b).sin();
        let mut x = Mat::zeros(n, p);
        let mut y = Mat::zeros(n, q);
        for i in 0..n {
            for j in 0..p {
                x.data[i * p + j] = 3.0 + wave(i, j, 0.7, 0.3) + 0.4 * wave(i * j, i, 0.37, 1.1);
            }
            for k in 0..q {
                y.data[i * q + k] =
                    9.0 * k as f64 + wave(i, k, 0.7, 1.9) + 0.3 * wave(i, k * i, 2.1, 0.8);
            }
        }
        (x, y)
    }

    fn fit(x: &Mat, y: &Mat, num_components: usize, scale: bool, algorithm: Algorithm) -> Pls2 {
        let options = Pls2Options {
            num_components,
            scale,
            algorithm,
        };
        Pls2::fit(x, y, &options).unwrap()
    }

    fn close(a: &[f64], b: &[f64], tolerance: f64) {
        assert_eq!(a.len(), b.len());
        for (u, v) in a.iter().zip(b) {
            assert!((u - v).abs() <= tolerance, "{u} {v}");
        }
    }

    #[test]
    fn direct_scores_give_the_model_of_ikpls_and_unit_scores() {
        // (More responses than variables too: the other eigenproblem.)
        for (p, q) in [(9, 3), (4, 6)] {
            let (x, y) = data(14, p, q);
            for scale in [false, true] {
                let base = fit(&x, &y, 4, scale, Algorithm::Ikpls1);
                let model = fit(&x, &y, 4, scale, Algorithm::Dspls);
                for (a, b) in base
                    .component_coefficients
                    .iter()
                    .zip(&model.component_coefficients)
                {
                    close(&a.data, &b.data, 1e-11);
                }
                close(&base.coef.data, &model.coef.data, 1e-11);
                close(
                    &base.explained_x_variance_ratio,
                    &model.explained_x_variance_ratio,
                    1e-12,
                );
                close(
                    &base.explained_y_variance_ratio,
                    &model.explained_y_variance_ratio,
                    1e-12,
                );
            }
        }
    }

    #[test]
    fn one_response_is_that_of_the_one_response_code() {
        let (x, y) = data(14, 9, 1);
        for (algorithm, one) in [
            (
                Algorithm::Simpls,
                crate::pls_algorithms::PlsAlgorithm::Simpls,
            ),
            (Algorithm::Dspls, crate::pls_algorithms::PlsAlgorithm::Dspls),
        ] {
            let base = crate::pls_algorithms::fit_pls(&x, &y.data, 5, true, one).unwrap();
            let model = fit(&x, &y, 5, true, algorithm);
            close(&base.coef, &model.coef.data, 1e-12);
            close(&base.x_weights.data, &model.x_weights.data, 1e-11);
            close(&base.x_scores.data, &model.x_scores.data, 1e-11);
        }
    }

    #[test]
    fn components_beyond_the_rank_repeat_the_last() {
        let (x, y) = data(5, 9, 2);
        for algorithm in [Algorithm::Simpls, Algorithm::Dspls] {
            let model = fit(&x, &y, 5, false, algorithm);
            assert_eq!(model.max_stable_components, 4);
            assert_eq!(
                model.component_coefficients[3],
                model.component_coefficients[4]
            );
            assert!(model.x_scores.column(4).iter().all(|v| *v == 0.0));
        }
        let constant = Mat::new(5, 2, [2.0, 7.0].repeat(5)).unwrap();
        let model = fit(&x, &constant, 2, false, Algorithm::Simpls);
        assert_eq!(model.max_stable_components, 0);
        assert!(model.coef.data.iter().all(|v| *v == 0.0));
        assert_eq!(model.component_coefficients.len(), 2);
    }
}
