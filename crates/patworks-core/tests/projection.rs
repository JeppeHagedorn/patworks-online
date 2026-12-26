//! Rotated, sparse and kernel PCA against
//!
//! - what PATworks' own tests state (`projection_patworks.json`,
//!   tools/extract_projection_fixtures.py), with their tolerances;
//! - an independent calculation (`projection_reference.json`,
//!   tools/make_projection_reference.py): the whole rotation at once by
//!   gradient projection from 12 starts, where the port turns pairs of
//!   columns. The rotated loadings must agree to 1e-9 (observed 2e-11 and
//!   below) and the criterion must be the highest of all starts. Loadings of a
//!   PCA stay of length 1, so their order is left out of it: every column has
//!   its like. Sparse PCA (its bounded loadings by a root finder, its scores by
//!   least squares) and kernel PCA (scikit-learn) must agree to 1e-8, relative
//!   to the largest value (observed: rotated PCA 4e-14, sparse PCA 6e-13,
//!   kernel PCA 1e-14 and below);
//! - what must hold whatever the numbers are.

mod common;

use common::{flat, load, load_beer, matrix, max_abs_diff, transpose};
use patworks_core::kernel_pca::{KernelPca, KernelPcaOptions};
use patworks_core::pca::{Pca, Solver};
use patworks_core::regressors::kernel::{center_kernel, kernel_matrix_pls, KernelKind};
use patworks_core::rotation::{
    check_rotation, orthomax, rotated_pca, shares_by_squares, LatentProjection, OrthomaxMethod,
    OrthomaxOptions,
};
use patworks_core::sparse_pca::{sparse_loading, SparseAlgorithm, SparsePca, SparsePcaOptions};
use patworks_core::svd::svd_partial;
use patworks_core::Mat;
use serde_json::Value;

fn times(a: &Mat, b: &Mat) -> Mat {
    let mut out = Mat::zeros(a.rows, b.cols);
    for i in 0..a.rows {
        for j in 0..b.cols {
            out.data[i * b.cols + j] = (0..a.cols).map(|k| a.get(i, k) * b.get(k, j)).sum();
        }
    }
    out
}

fn identity(k: usize) -> Mat {
    let mut out = Mat::zeros(k, k);
    (0..k).for_each(|i| out.data[i * k + i] = 1.0);
    out
}

/// `||R'R - I||`, the largest entry.
fn off_orthogonal(r: &Mat) -> f64 {
    max_abs_diff(&times(&transpose(r), r).data, &identity(r.cols).data)
}

/// `criterion()` of PATworks' test.
fn criterion(a: &Mat, gamma: f64) -> f64 {
    let fourth: f64 = a.data.iter().map(|v| v.powi(4)).sum();
    let spread: f64 = (0..a.cols)
        .map(|j| a.column(j).iter().map(|v| v * v).sum::<f64>().powi(2))
        .sum();
    fourth - gamma / a.rows as f64 * spread
}

fn rotation_options(value: &Value) -> OrthomaxOptions {
    let defaults = OrthomaxOptions::default();
    OrthomaxOptions {
        method: value["method"]
            .as_str()
            .map_or(defaults.method, |m| OrthomaxMethod::parse(m).unwrap()),
        gamma: value["gamma"].as_f64(),
        normalize: value["normalize"].as_bool().unwrap_or(false),
        tolerance: value["tolerance"].as_f64().unwrap_or(defaults.tolerance),
        ..defaults
    }
}

#[test]
fn orthomax_as_patworks_tests_state() {
    let fixture = load("projection_patworks.json");
    for case in fixture["rotations"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let a = matrix(&case["loadings"]);
        let options = rotation_options(&case["options"]);
        let found = orthomax(&a, &options);
        if let Some(id) = case["error"].as_str() {
            assert_eq!(found.unwrap_err().id, id, "{name}");
            continue;
        }
        let found = found.unwrap();
        let history = found.history();
        let last = *history.last().unwrap();
        assert!(found.converged, "{name}");
        assert!(off_orthogonal(&found.rotation) <= 2e-12, "{name}");
        assert!(
            max_abs_diff(&found.rotated.data, &times(&a, &found.rotation).data) <= 1e-13,
            "{name}"
        );
        assert!(history.windows(2).all(|w| w[1] - w[0] >= -1e-11), "{name}");
        if let Some(gamma) = case["gamma"].as_f64() {
            assert!(
                (last - criterion(&found.rotated, gamma)).abs() <= 1e-11,
                "{name}"
            );
        }
        if let Some(least) = case["atLeast"].as_f64() {
            assert!(last >= least, "{name}");
        }
        if let Some(value) = case["last"].as_f64() {
            assert!((last - value).abs() <= 2e-12 && last > history[0], "{name}");
        }
        if !case["rotated"].is_null() {
            assert!(
                max_abs_diff(&found.rotated.data, &flat(&case["rotated"])) <= 1e-12,
                "{name}"
            );
        }
        if !case["sameAs"].is_null() {
            let other = orthomax(&a, &rotation_options(&case["sameAs"])).unwrap();
            assert!(
                max_abs_diff(&found.rotated.data, &other.rotated.data) <= 1e-12,
                "{name}"
            );
            assert!(
                max_abs_diff(&found.rotation.data, &other.rotation.data) <= 1e-12,
                "{name}"
            );
        }
        if let Some(factor) = case["scaled"].as_f64() {
            let mut large = a.clone();
            large.data.iter_mut().for_each(|v| *v *= factor);
            let mut second = orthomax(&large, &options).unwrap().rotated;
            second.data.iter_mut().for_each(|v| *v /= factor);
            assert!(
                max_abs_diff(&second.data, &found.rotated.data) <= 1e-12,
                "{name}"
            );
            assert!(
                found.rotated.row(a.rows - 1).iter().all(|v| *v == 0.0),
                "{name}"
            );
        }
    }
}

/// p x k loadings of the beer spectra.
fn beer_loadings(k: usize) -> Mat {
    let x = matrix(&load_beer()["calibration"]["X"]);
    transpose(&Pca::fit_with(&x, Some(k), Solver::Full).unwrap().components)
}

#[test]
fn orthomax_against_another_method() {
    let fixture = load("projection_reference.json");
    let table = matrix(&fixture["table"]);
    for case in fixture["rotations"].as_array().unwrap() {
        let options = OrthomaxOptions {
            tolerance: 1e-15,
            ..rotation_options(
                &serde_json::json!({"method": case["method"], "normalize": case["normalize"]}),
            )
        };
        let loadings = if case["data"] == "beer" {
            beer_loadings(3)
        } else {
            table.clone()
        };
        let found = orthomax(&loadings, &options).unwrap();
        let every = case["every"].as_u64().unwrap() as usize;
        let rows: Vec<usize> = (0..loadings.rows).step_by(every).collect();
        let (own, other) = (found.rotated.select_rows(&rows), matrix(&case["rotated"]));
        let off = if case["data"] == "beer" {
            let apart = |a: usize, b: usize| max_abs_diff(&own.column(a), &other.column(b));
            (0..3)
                .map(|a| (0..3).map(|b| apart(a, b)).fold(f64::INFINITY, f64::min))
                .fold(0.0, f64::max)
        } else {
            max_abs_diff(&own.data, &other.data)
        };
        let best = case["criterion"].as_f64().unwrap();
        let reached = *found.history().last().unwrap();
        println!(
            "{} {} {}: loadings {off:.1e}, criterion {:.1e}, {} sweeps",
            case["data"],
            case["method"],
            case["normalize"],
            reached - best,
            found.iterations
        );
        assert!((found.gamma - case["gamma"].as_f64().unwrap()).abs() < 1e-12);
        assert!(off <= 1e-9, "{off:e}");
        assert!(
            (reached - best).abs() <= 1e-12 * best.abs(),
            "{reached} {best}"
        );
    }
}

#[test]
fn orthomax_at_its_edges() {
    let a = beer_loadings(3);
    // One sweep only, said so.
    let stopped = orthomax(
        &a,
        &OrthomaxOptions {
            max_iterations: 1,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        (stopped.converged, stopped.iterations, stopped.reason),
        (false, 1, "iteration-limit")
    );
    // One component has nothing to turn; its sign follows the sum of cubes.
    let one = orthomax(
        &Mat::new(2, 1, vec![-2.0, 1.0]).unwrap(),
        &OrthomaxOptions::default(),
    )
    .unwrap();
    assert_eq!(
        (one.rotated.data, one.rotation.data, one.iterations),
        (vec![2.0, -1.0], vec![-1.0], 0)
    );
    // All zeros stay.
    let zero = orthomax(&Mat::zeros(4, 2), &OrthomaxOptions::default()).unwrap();
    assert_eq!(
        (zero.rotated.data, zero.rotation, zero.converged),
        (vec![0.0; 8], identity(2), true)
    );
    // Infinite numbers, and a result beyond the numbers there are.
    let error = |data: Vec<f64>| {
        orthomax(
            &Mat::new(1, 2, data).unwrap(),
            &OrthomaxOptions {
                method: OrthomaxMethod::Quartimax,
                ..Default::default()
            },
        )
        .unwrap_err()
        .id
    };
    assert_eq!(
        error(vec![1.0, f64::INFINITY]),
        "MATLAB:validators:mustBeFinite"
    );
    assert_eq!(
        error(vec![1.7e308, 1.7e308]),
        "patworks:decomposition:OrthomaxRange"
    );
    // Parsimax of one variable on one component has the weight 0.
    let least = OrthomaxOptions {
        method: OrthomaxMethod::Parsimax,
        ..Default::default()
    };
    assert_eq!(
        orthomax(&Mat::new(1, 1, vec![3.0]).unwrap(), &least)
            .unwrap()
            .gamma,
        0.0
    );
}

#[test]
fn a_constant_variable_does_not_turn_normalised_components() {
    // Wide, tall and small sets of three directions, the second and third ever
    // weaker, with five constant variables among the first and in the middle.
    // The truth: the PCA of the other variables, its loadings with rows of zero.
    let mut state = 7u64;
    let mut next = || {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (state >> 11) as f64 / (1u64 << 53) as f64 - 0.5
    };
    let options = OrthomaxOptions {
        normalize: true,
        tolerance: 1e-14,
        ..Default::default()
    };
    for (n, p) in [(40, 200), (200, 40), (30, 2000), (6, 12_usize)] {
        for step in [1.0, 0.1, 0.01, 0.001] {
            let (a, b): (Vec<f64>, Vec<f64>) = (
                (0..3 * n)
                    .map(|at| next() * [1.0, step, step * step][at % 3])
                    .collect(),
                (0..3 * p).map(|_| next()).collect(),
            );
            let mut x = times(&Mat::new(n, 3, a).unwrap(), &Mat::new(3, p, b).unwrap());
            let constant = |j: usize| j < 3 || j == p / 2 || j == p / 2 + 1;
            let others: Vec<usize> = (0..p).filter(|j| !constant(*j)).collect();
            let rows = transpose(&x).select_rows(&others);
            let pca = Pca::fit_with(&transpose(&rows), Some(3), Solver::Full).unwrap();
            let mut padded = Mat::zeros(p, 3);
            for (row, j) in others.iter().enumerate() {
                for a in 0..3 {
                    padded.data[3 * j + a] = pca.components.get(a, row);
                }
            }
            let truth = orthomax(&padded, &options).unwrap().rotated;
            let mut seen = Vec::new();
            for value in [0.0, 0.1, 0.3, 123.456] {
                for i in 0..n {
                    for j in (0..p).filter(|j| constant(*j)) {
                        x.data[p * i + j] = value;
                    }
                }
                let model = rotated_pca(&x, 3, &options).unwrap().0;
                seen.push(max_abs_diff(&model.loadings.data, &truth.data));
            }
            println!(
                "normalised, constant variables, {n} x {p}, directions {step} apart: {}",
                said(&seen)
            );
            // (The search ends when the criterion, flat at its top, changes by
            // 1e-14: an angle of 1e-7. Turned by rounding they are 0.01 to 1 off.)
            assert!(seen.iter().all(|v| *v <= 1e-6), "{}", said(&seen));
        }
    }
}

#[test]
fn the_order_of_columns_of_one_length_is_no_accident() {
    // Every rotation of a PCA's loadings has columns of length 1. The columns
    // keep the order the search left them in, whatever the order of the
    // variables, which changes the last bits of their lengths.
    for k in 2..6 {
        let a = beer_loadings(k);
        let as_given = orthomax(&a, &OrthomaxOptions::default()).unwrap();
        for step in [1, 7, 11, 13, 17, 19, 23] {
            let rows: Vec<usize> = (0..a.rows).rev().map(|i| i * step % a.rows).collect();
            let other = orthomax(&a.select_rows(&rows), &OrthomaxOptions::default()).unwrap();
            assert!(
                max_abs_diff(&other.rotation.data, &as_given.rotation.data) < 1e-10,
                "{k} {step}"
            );
        }
    }
    // Columns of other lengths go by length.
    let a = Mat::new(4, 2, vec![0.0, 3.0, 0.1, 0.0, 0.0, 2.0, 0.2, 0.0]).unwrap();
    let found = orthomax(&a, &OrthomaxOptions::default()).unwrap();
    assert!(found.rotated.column(0)[0] > 2.9 && found.rotated.column(1)[3] > 0.19);
}

/// The PCA of `x` turned by `r`.
fn turned_pca(x: &Mat, r: &Mat) -> (Pca, LatentProjection) {
    let base = Pca::fit_with(x, Some(r.rows), Solver::Full).unwrap();
    let p = transpose(&base.components);
    let ones = vec![1.0; x.cols];
    let latent = LatentProjection::rotated(base.mean.clone(), ones, &p, &p, &base.x_scores, r);
    (base, latent.unwrap())
}

#[test]
fn rotated_pca_as_patworks_tests_state() {
    let fixture = load("projection_patworks.json");
    let x = matrix(&fixture["spectra"]["X"]);
    let r = matrix(&fixture["turned"]["rotation"]);
    let case = &fixture["turned"]["pca"];
    let limit = |name: &str| case["limits"][name].as_f64().unwrap();
    let (base, turned) = turned_pca(&x, &r);
    let mut probe =
        x.select_rows(&(0..case["probe"]["rows"].as_u64().unwrap() as usize).collect::<Vec<_>>());
    probe
        .data
        .iter_mut()
        .for_each(|v| *v += case["probe"]["plus"].as_f64().unwrap());

    let before = base
        .inverse_transform(&base.transform(&probe).unwrap())
        .unwrap();
    let d = turned.diagnostics(&probe).unwrap();
    assert!(max_abs_diff(&d.reconstruction.data, &before.data) <= limit("reconstruction"));
    let own = base.diagnostics(&probe).unwrap();
    assert!(max_abs_diff(&d.hotelling_t2, &own.hotelling_t2) <= limit("hotellingT2"));
    assert!(max_abs_diff(&d.q_residuals, &own.q_residuals) <= limit("qResiduals"));
    assert!(turned.score_covariance.get(0, 1).abs() > case["covarianceAbove"].as_f64().unwrap());
    assert!(
        max_abs_diff(
            &turned.loadings.data,
            &times(&transpose(&base.components), &r).data
        ) <= limit("loadings")
    );
    // The contributions add up to both statistics.
    let c = turned.contributions(&probe).unwrap();
    for i in 0..probe.rows {
        let sum = |m: &Mat| m.row(i).iter().map(|v| v * v).sum::<f64>();
        assert!((sum(&c.t2_amplitude) - own.hotelling_t2[i]).abs() <= limit("t2Contributions"));
        assert!((sum(&c.q_amplitude) - own.q_residuals[i]).abs() <= limit("qResiduals"));
    }
}

#[test]
fn rotated_pca_against_an_independent_calculation() {
    let case = &load("projection_reference.json")["rotatedPca"];
    let beer = load_beer();
    let (x, new) = (
        matrix(&beer["calibration"]["X"]),
        matrix(&beer["test"]["X"]),
    );
    let tight = OrthomaxOptions {
        tolerance: 1e-15,
        ..Default::default()
    };
    let (latent, found, ratio) = rotated_pca(&x, 3, &tight).unwrap();
    assert!(found.converged);
    let d = latent.diagnostics(&new).unwrap();
    let relative = |a: &[f64], b: &[f64]| {
        a.iter()
            .zip(b)
            .map(|(x, y)| (x - y).abs() / y.abs())
            .fold(0.0, f64::max)
    };
    // (Columns in another order there: their variances and shares by size.)
    let sorted = |mut v: Vec<f64>| {
        v.sort_by(f64::total_cmp);
        v
    };
    let covariance = matrix(&case["covariance"]);
    let own = sorted(latent.explained_variance());
    let other = sorted((0..3).map(|j| covariance.get(j, j)).collect());
    let off = [
        relative(&d.hotelling_t2, &flat(&case["t2"])),
        relative(&d.q_residuals, &flat(&case["q"])),
        relative(&own, &other),
        relative(&sorted(ratio), &sorted(flat(&case["ratio"]))),
        relative(
            &sorted(
                latent
                    .score_covariance
                    .data
                    .iter()
                    .map(|v| v.abs())
                    .collect(),
            ),
            &sorted(covariance.data.iter().map(|v| v.abs()).collect()),
        ),
    ];
    println!(
        "rotated PCA of beer: T2, Q, variances, shares, covariances {}",
        said(&off)
    );
    assert!(off.iter().all(|v| *v <= 1e-8), "{}", said(&off));
}

#[test]
fn what_a_rotation_must_be() {
    let id = |r: &[f64], rows: usize| {
        check_rotation(&Mat::new(rows, r.len() / rows, r.to_vec()).unwrap(), 2).map_err(|e| e.id)
    };
    assert_eq!(id(&[0.0, 1.0, 1.0, 0.0], 2), Ok(())); // a swap is one, too
    let wrong = Err("patworks:decomposition:RotationMatrix");
    assert_eq!(id(&[1.0, 0.0, 0.0, 1.0 + 1e-8], 2), wrong);
    assert_eq!(id(&[1.0, 0.0, 0.0, 1.0 + 1e-9], 2), Ok(()));
    assert_eq!(id(&[1.0, 0.0], 1), wrong);
    assert_eq!(id(&[f64::NAN, 0.0, 0.0, 1.0], 2), wrong);
    // The shares keep their sum.
    let r = Mat::new(2, 2, vec![0.6, -0.8, 0.8, 0.6]).unwrap();
    let shares = shares_by_squares(&r, &[0.7, 0.2]);
    assert!(max_abs_diff(&shares, &[0.36 * 0.7 + 0.64 * 0.2, 0.64 * 0.7 + 0.36 * 0.2]) < 1e-15);
    // Scores that do not vary in every direction have no metric.
    let x = matrix(&load("projection_patworks.json")["spectra"]["X"]);
    let error = |rows: usize, k: usize| {
        rotated_pca(
            &x.select_rows(&(0..rows).collect::<Vec<_>>()),
            k,
            &OrthomaxOptions::default(),
        )
        .unwrap_err()
        .id
    };
    assert_eq!(error(3, 3), "patworks:decomposition:LatentRank");
    assert_eq!(error(3, 4), "patworks:decomposition:TooManyComponents");
    // Large and small numbers keep their metric; beyond the range it is refused.
    let sized = |factor: f64| {
        let mut y = x.clone();
        y.data.iter_mut().for_each(|v| *v *= factor);
        rotated_pca(&y, 2, &OrthomaxOptions::default())
            .map(|(m, _, _)| m.diagnostics(&y).unwrap().hotelling_t2)
    };
    let plain = sized(1.0).unwrap();
    for factor in [1e-120, 1e120] {
        assert!(
            max_abs_diff(&sized(factor).unwrap(), &plain) < 1e-9,
            "{factor}"
        );
    }
    assert_eq!(
        sized(1e160).unwrap_err().id,
        "patworks:decomposition:LatentRange"
    );
}

fn sparse_options(value: &Value) -> SparsePcaOptions {
    let number = |key: &str| value[key].as_f64();
    let flag = |key: &str| value[key].as_bool().unwrap_or(false);
    let default = SparsePcaOptions::default();
    SparsePcaOptions {
        num_components: number("numComponents").map_or(default.num_components, |v| v as usize),
        l1_bound: number("l1Bound").into_iter().collect(),
        algorithm: SparseAlgorithm::parse(value["algorithm"].as_str().unwrap_or("deflation"))
            .unwrap(),
        nonnegative: flag("nonnegative"),
        orthogonal_scores: flag("orthogonalScores"),
        scale: flag("scale"),
        max_iterations: number("maxIterations").map_or(default.max_iterations, |v| v as usize),
        ..default
    }
}

/// The first rows of `x`, moved by `plus`.
fn probe_of(x: &Mat, case: &Value) -> Mat {
    let rows: Vec<usize> = (0..case["rows"].as_u64().unwrap() as usize).collect();
    let mut out = x.select_rows(&rows);
    let plus = case["plus"].as_f64().unwrap();
    out.data.iter_mut().for_each(|v| *v += plus);
    out
}

fn total_of_squares(m: &Mat) -> f64 {
    m.data.iter().map(|v| v * v).sum()
}

#[test]
fn sparse_pca_as_patworks_tests_state() {
    let fixture = load("projection_patworks.json");
    let x = matrix(&fixture["spectra"]["X"]);
    let cases = &fixture["sparse"];
    let limit = |case: &Value, name: &str| case["limits"][name].as_f64().unwrap();
    let fitted = |case: &Value, algorithm: &str| {
        let options = SparsePcaOptions {
            algorithm: SparseAlgorithm::parse(algorithm).unwrap(),
            ..sparse_options(&case["options"])
        };
        SparsePca::fit(&x, &options).unwrap()
    };

    // A bound that does not bind: PCA's fit.
    let case = &cases["relaxed"];
    let base = Pca::fit_with(&x, Some(2), Solver::Full).unwrap();
    let plain = base.inverse_transform(&base.x_scores).unwrap();
    for algorithm in ["deflation", "als"] {
        let model = fitted(case, algorithm);
        let own = model
            .latent
            .inverse_transform(&model.latent.scores)
            .unwrap();
        assert!(max_abs_diff(&own.data, &plain.data) <= limit(case, "reconstruction"));
        let shares: f64 = model.explained_variance_ratio.iter().sum();
        let of_pca: f64 = base.explained_variance_ratio.iter().sum();
        assert!((shares - of_pca).abs() <= limit(case, "ratio"));
    }

    let case = &cases["bounded"];
    for algorithm in ["deflation", "als"] {
        let model = fitted(case, algorithm);
        for j in 0..2 {
            let v = model.latent.loadings.column(j);
            let length: f64 = v.iter().map(|w| w * w).sum();
            let sum: f64 = v.iter().map(|w| w.abs()).sum();
            assert!((length - 1.0).abs() <= limit(case, "length"));
            assert!(sum <= 1.4 + limit(case, "sum"), "{algorithm} {j}: {sum}");
        }
    }

    // Scores by the normal equations of the 6 x 2 loadings, T2 by the inverse of S.
    let case = &cases["algebra"];
    let model = fitted(case, "deflation");
    let probe = probe_of(&x, &case["probe"]);
    let inverse = |m: &Mat| {
        let (a, b, c, d) = (m.data[0], m.data[1], m.data[2], m.data[3]);
        let det = a * d - b * c;
        Mat::new(2, 2, vec![d / det, -b / det, -c / det, a / det]).unwrap()
    };
    let centred = |rows: &Mat| {
        let mut out = rows.clone();
        for i in 0..out.rows {
            for j in 0..out.cols {
                out.data[i * rows.cols + j] -= model.latent.mean[j];
            }
        }
        out
    };
    let v = &model.latent.loadings;
    let least_squares = |rows: &Mat, v: &Mat| {
        let gram = times(&transpose(v), v);
        let own = if v.cols == 1 {
            Mat::new(1, 1, vec![1.0 / gram.data[0]]).unwrap()
        } else {
            inverse(&gram)
        };
        times(&times(rows, v), &own)
    };
    let scores = least_squares(&centred(&probe), v);
    let d = model.latent.diagnostics(&probe).unwrap();
    assert!(max_abs_diff(&d.scores.data, &scores.data) <= limit(case, "scores"));
    let metric = inverse(&model.latent.score_covariance);
    let t2: Vec<f64> = (0..probe.rows)
        .map(|i| {
            let t = [0, 1].map(|j| scores.get(i, j) - model.latent.score_mean[j]);
            (0..2)
                .flat_map(|a| (0..2).map(move |b| (a, b)))
                .map(|(a, b)| t[a] * metric.get(a, b) * t[b])
                .sum()
        })
        .collect();
    assert!(max_abs_diff(&d.hotelling_t2, &t2) <= limit(case, "hotellingT2"));
    let c = model.latent.contributions(&x).unwrap();
    let own = model.latent.diagnostics(&x).unwrap();
    let sums: Vec<f64> = (0..x.rows)
        .map(|i| c.t2_amplitude.row(i).iter().map(|w| w * w).sum())
        .collect();
    assert!(max_abs_diff(&sums, &own.hotelling_t2) <= limit(case, "hotellingT2"));
    // The shares are those of nested fits.
    let z = centred(&x);
    let mut so_far = 0.0;
    for count in 1..=2 {
        let first = Mat::from_columns(6, &(0..count).map(|j| v.column(j)).collect::<Vec<_>>());
        let fit = times(&least_squares(&z, &first), &transpose(&first));
        let mut left = z.clone();
        left.data
            .iter_mut()
            .zip(&fit.data)
            .for_each(|(a, b)| *a -= b);
        let ratio = model.explained_variance_ratio[count - 1];
        assert!(ratio >= limit(case, "ratioAbove"));
        so_far += ratio;
        let nested = 1.0 - total_of_squares(&left) / total_of_squares(&z);
        assert!((so_far - nested).abs() <= limit(case, "cumulative"));
    }

    let case = &cases["nonnegative"];
    let model = fitted(case, "als");
    assert!(model.latent.loadings.data.iter().all(|w| *w >= 0.0));
    let mut t = model.algorithm_scores.clone();
    for j in 0..2 {
        let length = t.column(j).iter().map(|w| w * w).sum::<f64>().sqrt();
        (0..t.rows).for_each(|i| t.data[i * 2 + j] /= length);
    }
    assert!(
        max_abs_diff(&times(&transpose(&t), &t).data, &identity(2).data)
            <= limit(case, "orthogonal")
    );
    let again = model.latent.transform(&x).unwrap();
    assert!(max_abs_diff(&again.data, &model.latent.scores.data) <= limit(case, "scores"));

    let case = &cases["refused"];
    let error = SparsePca::fit(&x, &sparse_options(&case["options"])).unwrap_err();
    assert_eq!(error.id, case["error"].as_str().unwrap());
}

/// Differences in few digits.
fn said(seen: &[f64]) -> String {
    seen.iter()
        .map(|v| format!("{v:.1e}"))
        .collect::<Vec<_>>()
        .join(" ")
}

/// The largest difference, relative to the largest expected value.
fn off(actual: &[f64], expected: &[f64]) -> f64 {
    let size = expected.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    max_abs_diff(actual, expected) / size
}

/// Calibration rows and new rows of a reference case.
fn reference_rows(reference: &Value, name: &str) -> (Mat, Mat) {
    if name == "beer" {
        let beer = load_beer();
        return (
            matrix(&beer["calibration"]["X"]),
            matrix(&beer["test"]["X"]),
        );
    }
    let table = matrix(&reference["table"]);
    let part = |from: usize, to: usize| table.select_rows(&(from..to).collect::<Vec<_>>());
    (part(0, 32), part(32, 40))
}

#[test]
fn sparse_pca_against_another_calculation() {
    let reference = load("projection_reference.json");
    for case in reference["sparse"].as_array().unwrap() {
        let (x, new) = reference_rows(&reference, case["data"].as_str().unwrap());
        // To the end of the search, or that many sweeps of "als".
        let options = SparsePcaOptions {
            tolerance: 1e-15,
            max_iterations: case["options"]["maxIterations"].as_u64().unwrap_or(20000) as usize,
            ..sparse_options(&case["options"])
        };
        let model = SparsePca::fit(&x, &options).unwrap();
        let every = case["every"].as_u64().unwrap() as usize;
        let p = x.cols;
        let some: Vec<usize> = (0..p).step_by(every).collect();
        let d = model.latent.diagnostics(&new).unwrap();
        let search = flat(&case["algorithmScores"]);
        let seen = [
            off(
                &model.latent.loadings.select_rows(&some).data,
                &flat(&case["loadings"]),
            ),
            off(&model.algorithm_scores.data[..search.len()], &search),
            off(&d.scores.data, &flat(&case["scores"])),
            off(&model.explained_variance_ratio, &flat(&case["ratio"])),
            off(&d.hotelling_t2, &flat(&case["t2"])),
            off(&d.q_residuals, &flat(&case["q"])),
        ];
        println!(
            "sparse PCA {} {}: loadings, search scores, scores, shares, T2, Q {}; {:?} iterations",
            case["data"],
            case["options"],
            said(&seen),
            model.iterations
        );
        let nonzero: Vec<f64> = model.nonzero_loadings.iter().map(|v| *v as f64).collect();
        assert_eq!(nonzero, flat(&case["nonzero"]));
        assert!(seen.iter().all(|v| *v <= 1e-8), "{}", said(&seen));
    }
}

#[test]
fn sparse_pca_at_its_edges() {
    let x = matrix(&load("projection_patworks.json")["spectra"]["X"]);
    let of = |change: &dyn Fn(&mut SparsePcaOptions)| {
        let mut options = SparsePcaOptions::default();
        change(&mut options);
        options
    };
    let id = |x: &Mat, o: &SparsePcaOptions| SparsePca::fit(x, o).map(|_| ()).map_err(|e| e.id);
    // One variable for each component, a bound for each, and the default bound.
    let one = SparsePca::fit(&x, &of(&|o| o.l1_bound = vec![1.0])).unwrap();
    assert_eq!(one.nonzero_loadings, [1, 1]);
    let two = SparsePca::fit(&x, &of(&|o| o.l1_bound = vec![1.0, 2.0])).unwrap();
    assert_eq!(two.nonzero_loadings[0], 1);
    assert!(two.nonzero_loadings[1] > 1);
    let default = SparsePca::fit(&x, &SparsePcaOptions::default()).unwrap();
    assert_eq!(default.l1_bound, [6f64.sqrt() / 2.0; 2]);
    assert!(default.converged && default.reason == "component-tolerance");
    assert_eq!(default.objective_history.len(), 3);
    assert!(default.objective_history.windows(2).all(|w| w[1] <= w[0]));
    // An unbound search is none at all, and one stopped early says so.
    let wide = SparsePca::fit(&x, &of(&|o| o.l1_bound = vec![6f64.sqrt()])).unwrap();
    assert_eq!(
        (wide.reason, &wide.iterations[..]),
        ("unconstrained-SVD-optimum", &[0][..])
    );
    let short = SparsePca::fit(&x, &of(&|o| o.max_iterations = 1)).unwrap();
    assert_eq!((short.converged, short.reason), (false, "iteration-limit"));
    // A start of one's own: PCA's loadings give what the default gives.
    let base = Pca::fit_with(&x, Some(2), Solver::Full).unwrap();
    let start = transpose(&base.components);
    let given = SparsePca::fit(&x, &of(&|o| o.initial_loadings = Some(start.clone()))).unwrap();
    assert!(max_abs_diff(&given.latent.loadings.data, &default.latent.loadings.data) < 1e-7);
    // The size of the numbers is no matter.
    let mut large = x.clone();
    large.data.iter_mut().for_each(|v| *v *= 1e100);
    let big = SparsePca::fit(&large, &SparsePcaOptions::default()).unwrap();
    assert!(max_abs_diff(&big.latent.loadings.data, &default.latent.loadings.data) < 1e-12);
    // Without centring, the reconstruction has no offset.
    let raw = SparsePca::fit(&x, &of(&|o| o.center = false)).unwrap();
    assert!(raw.latent.mean.iter().all(|v| *v == 0.0));

    let name = |s: &'static str| Err(s);
    assert_eq!(
        id(&x.select_rows(&[0, 1]), &SparsePcaOptions::default()),
        name("patworks:decomposition:SparseComponents")
    );
    assert_eq!(
        id(&x, &of(&|o| o.num_components = 7)),
        name("patworks:decomposition:SparseComponents")
    );
    for bound in [vec![0.5], vec![2.5], vec![1.2, 1.2, 1.2], vec![f64::NAN]] {
        assert_eq!(
            id(&x, &of(&|o| o.l1_bound = bound.clone())),
            name("patworks:decomposition:SparseL1Bound")
        );
    }
    assert_eq!(
        id(&x, &of(&|o| o.initial_loadings = Some(Mat::zeros(5, 2)))),
        name("patworks:decomposition:SparseInitialLoadings")
    );
    let flat_rows = Mat::new(4, 3, [1.0, 2.0, 3.0].repeat(4)).unwrap();
    assert_eq!(
        id(&flat_rows, &SparsePcaOptions::default()),
        name("patworks:decomposition:SparseRank")
    );
    let line = Mat::new(
        4,
        3,
        (0..4)
            .flat_map(|i| [1.0, 2.0, 3.0].map(|v| v * i as f64))
            .collect(),
    )
    .unwrap();
    assert_eq!(
        id(&line, &SparsePcaOptions::default()),
        name("patworks:decomposition:SparseRank")
    );
}

#[test]
fn a_bounded_loading_is_the_best_there_is() {
    // Among many vectors of length 1 within the bound, none lies closer.
    let direction = [0.9, -0.7, 0.35, 0.1, -0.02];
    let value = |u: &[f64]| u.iter().zip(&direction).map(|(a, b)| a * b).sum::<f64>();
    for nonnegative in [false, true] {
        for bound in [1.0, 1.1, 1.4, 1.7, 2.3] {
            let best = sparse_loading(&direction, bound, nonnegative);
            let length: f64 = best.iter().map(|v| v * v).sum();
            assert!((length - 1.0).abs() < 1e-12);
            assert!(best.iter().map(|v| v.abs()).sum::<f64>() <= bound + 1e-12);
            assert!(!nonnegative || best.iter().all(|v| *v >= 0.0));
            // (A fixed walk through the sphere, no random numbers.)
            for step in 0..20000 {
                let t = step as f64;
                let mut u: Vec<f64> = (0..5)
                    .map(|j| (t * (0.7548 + 0.3 * j as f64) + j as f64).sin().powi(3))
                    .collect();
                if nonnegative {
                    u.iter_mut().for_each(|v| *v = v.abs());
                }
                let size = u.iter().map(|v| v * v).sum::<f64>().sqrt();
                u.iter_mut().for_each(|v| *v /= size);
                if u.iter().map(|v| v.abs()).sum::<f64>() <= bound {
                    assert!(value(&u) <= value(&best) + 1e-12);
                }
            }
        }
    }
    // Equal values that a threshold cannot part: the bound is met with as few as it takes.
    let tied = sparse_loading(&[1.0, -1.0, 1.0, 0.2], 1.3, false);
    assert!(
        max_abs_diff(
            &[
                tied.iter().map(|v| v.abs()).sum(),
                tied.iter().map(|v| v * v).sum()
            ],
            &[1.3, 1.0]
        ) < 1e-12
    );
    assert_eq!(tied[2..], [0.0, 0.0]);
    // Nothing to go by.
    assert_eq!(sparse_loading(&[0.0, 0.0], 1.2, false), [1.0, 0.0]);
    assert_eq!(sparse_loading(&[-2.0, -1.0], 1.2, true), [0.0, 1.0]);
}

fn kernel_options(value: &Value) -> KernelPcaOptions {
    let default = KernelPcaOptions::default();
    KernelPcaOptions {
        num_components: value["numComponents"].as_u64().unwrap() as usize,
        kernel: KernelKind::parse(value["kernel"].as_str().unwrap(), false).unwrap(),
        kernel_scale: value["kernelScale"].as_f64(),
        degree: value["degree"]
            .as_i64()
            .map_or(default.degree, |v| v as i32),
        offset: value["offset"].as_f64().unwrap_or(default.offset),
        scale: value["scale"].as_bool().unwrap_or(false),
    }
}

#[test]
fn kernel_pca_as_patworks_tests_state() {
    let cases = &load("projection_patworks.json")["kernel"];
    let x = matrix(&cases["linearData"]["X"]);
    let new = matrix(&cases["linearData"]["Xnew"]);
    // A linear kernel: PCA, up to signs.
    let case = &cases["linear"];
    let limit = |name: &str| case["limits"][name].as_f64().unwrap();
    let base = Pca::fit_with(&x, Some(3), Solver::Full).unwrap();
    let model = KernelPca::fit(&x, &kernel_options(&case["options"])).unwrap();
    let (own, theirs) = (
        model.transform(&new).unwrap(),
        base.transform(&new).unwrap(),
    );
    let size = |m: &Mat| m.data.iter().map(|v| v.abs()).collect::<Vec<_>>();
    assert!(max_abs_diff(&size(&own), &size(&theirs)) <= limit("scores"));
    assert!(max_abs_diff(&size(&model.scores), &size(&base.x_scores)) <= limit("scores"));
    for (value, variance) in model.eigenvalues.iter().zip(&base.explained_variance) {
        assert!((value / 29.0 - variance).abs() <= limit("variance") * variance);
    }
    // The calibration rows as new ones.
    let case = &cases["rbf"];
    let model = KernelPca::fit(&x, &kernel_options(&case["options"])).unwrap();
    let again = model.transform(&x).unwrap();
    assert!(
        max_abs_diff(&again.data, &model.scores.data) <= case["limits"]["scores"].as_f64().unwrap()
    );
    assert!(model.eigenvalues.windows(2).all(|w| w[1] <= w[0]));
    let case = &cases["refused"];
    let error = KernelPca::fit(&x, &kernel_options(&case["options"])).unwrap_err();
    assert_eq!(error.id, case["error"].as_str().unwrap());
}

#[test]
fn kernel_pca_against_scikit_learn() {
    let reference = load("projection_reference.json");
    let (x, new) = reference_rows(&reference, "beer");
    for case in reference["kernel"].as_array().unwrap() {
        let model = KernelPca::fit(&x, &kernel_options(&case["options"])).unwrap();
        let some = flat(&case["scores"]);
        let mut seen = vec![
            off(&model.eigenvalues, &flat(&case["eigenvalues"])),
            off(&model.explained_variance_ratio, &flat(&case["ratio"])),
            off(&model.scores.data[..some.len()], &some),
            off(&model.transform(&new).unwrap().data, &flat(&case["of"])),
        ];
        if let Some(width) = case["width"].as_f64() {
            seen.push((model.kernel.scale - width).abs() / width);
        }
        println!(
            "kernel PCA {}: eigenvalues, shares, scores, new scores, width {}",
            case["options"],
            said(&seen)
        );
        assert!(seen.iter().all(|v| *v <= 1e-8), "{}", said(&seen));
    }
}

#[test]
fn kernel_pca_by_another_method_for_the_eigenvalues() {
    // All components there are, against the one-sided Jacobi method on the
    // same centred kernel: the values, the shares, and that the scores give
    // the kernel back.
    let x = matrix(&load_beer()["calibration"]["X"]);
    let cases = [
        (KernelKind::Rbf, None),
        (KernelKind::Rbf, Some(1e-9)),
        (KernelKind::Polynomial, None),
        (KernelKind::Linear, None),
    ];
    for (kernel, kernel_scale) in cases {
        let options = |num_components| KernelPcaOptions {
            num_components,
            kernel,
            kernel_scale,
            ..Default::default()
        };
        let most = x.rows - 1;
        let model = KernelPca::fit(&x, &options(most)).unwrap();
        let (k, _, _) = center_kernel(&kernel_matrix_pls(
            &model.training,
            &model.training,
            &model.kernel,
        ));
        let svd = svd_partial(&k, most);
        let largest = svd.s[0];
        let values = max_abs_diff(&model.eigenvalues, &svd.s[..most]) / largest;
        let all: f64 = svd.s[..most].iter().sum();
        let shares = (model.eigenvalues[0] / all - model.explained_variance_ratio[0]).abs();
        let back = times(&model.scores, &transpose(&model.scores));
        let kernels = max_abs_diff(&back.data, &k.data) / largest;
        let few = KernelPca::fit(&x, &options(2)).unwrap();
        let first = few.eigenvalues == model.eigenvalues[..2]
            && (0..x.rows).all(|i| few.scores.row(i) == &model.scores.row(i)[..2]);
        println!(
            "kernel PCA {}, {kernel_scale:?}, {most} components: values, share, kernel {}",
            kernel.name(),
            said(&[values, shares, kernels])
        );
        assert!(values <= 1e-13 && shares <= 1e-13 && kernels <= 1e-12);
        assert!(
            first,
            "the first two do not depend on how many are asked for"
        );
    }
}

#[test]
fn kernel_pca_at_its_edges() {
    let x = matrix(&load("projection_patworks.json")["spectra"]["X"]);
    let id = |x: &Mat, o: KernelPcaOptions| KernelPca::fit(x, &o).map(|_| ()).map_err(|e| e.id);
    let default = KernelPcaOptions::default;
    assert_eq!(
        id(&x.select_rows(&[0]), default()),
        Err("patworks:decomposition:TooFewSamples")
    );
    assert_eq!(
        id(&x.select_rows(&[0, 1]), default()),
        Err("patworks:decomposition:TooManyComponents")
    );
    assert_eq!(
        id(
            &x.select_rows(&[0, 0, 0]),
            KernelPcaOptions {
                num_components: 1,
                ..default()
            }
        ),
        Err("patworks:decomposition:TooManyComponents")
    );
    let steep = KernelPcaOptions {
        kernel: KernelKind::Polynomial,
        kernel_scale: Some(1e-3),
        degree: 200,
        ..default()
    };
    assert_eq!(id(&x, steep), Err("MATLAB:eig:matrixWithNaNInf"));
    let model = KernelPca::fit(&x, &default()).unwrap();
    assert_eq!(
        model.transform(&Mat::zeros(1, 5)).unwrap_err().id,
        "patworks:estimator:FeatureMismatch"
    );
}
