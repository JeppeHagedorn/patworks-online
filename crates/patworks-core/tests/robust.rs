//! Robust PCA (ROBPCA) and FAST-MCD (robust PLS is in robust/pls.rs) against
//!
//! - an independent version of the whole algorithm in NumPy, with the same
//!   random subsets (`robust_reference.json`, tools/make_robust_reference.py):
//!   17 fits, on beer, on beer with a band planted in five spectra, on clouds
//!   with outliers, on 1600 rows and on whole numbers. The same samples at
//!   every stage, and numbers within 1e-9 of the largest (observed: 3e-14);
//! - the best of all subsets of small clouds, and scikit-learn's FAST-MCD;
//! - what PATworks' own tests state (`robust_patworks.json`,
//!   tools/extract_robust_fixtures.py). Where these draw normal numbers, which
//!   MATLAB's `randn` cannot be asked for again, the data are made here in the
//!   same way and the same is asked of them;
//! - what must hold whatever the numbers are: shifted, turned, rescaled and
//!   reordered data, and classical PCA at `alpha = 1`.

mod common;
#[path = "robust/pls.rs"]
mod pls;

use common::{assert_close, flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::mt19937::Mt19937;
use patworks_core::pca::Pca;
use patworks_core::robust::mcd::{fast_mcd, mahalanobis, mcd_consistency, uni_mcd};
use patworks_core::robust::robpca::orthogonal_refinement;
use patworks_core::robust::span::{consistent_span, orthogonal_distance, orthogonal_span};
use patworks_core::robust::{RobustPca, RobustPcaOptions};
use patworks_core::specfun::{chi2_quantile, norm_ppf};
use patworks_core::Mat;
use serde_json::Value;

fn options(value: &Value) -> RobustPcaOptions {
    let whole = |name: &str, default: usize| value[name].as_u64().map_or(default, |v| v as usize);
    let part = |name: &str, default: f64| value[name].as_f64().unwrap_or(default);
    RobustPcaOptions {
        num_components: whole("k", 2),
        alpha: part("alpha", 0.75),
        confidence: part("confidence", 0.975),
        num_trials: whole("trials", 250),
        seed: whole("seed", 0) as u32,
        use_mcd: value["use_mcd"].as_bool().unwrap_or(true),
    }
}

fn places(value: &Value) -> Vec<usize> {
    flat(value).iter().map(|v| *v as usize).collect()
}

fn of_mask(mask: &[bool]) -> Vec<usize> {
    (0..mask.len()).filter(|&i| mask[i]).collect()
}

/// (calibration, fresh rows) of a data set of the reference.
fn data(fixture: &Value, name: &str) -> (Mat, Mat) {
    if let Some(rows) = fixture["data"].get(name) {
        let x = matrix(rows);
        let fresh = x.select_rows(&(0..20).collect::<Vec<_>>());
        return (x, fresh);
    }
    let beer = load_beer();
    let mut out = ["calibration", "test"].map(|role| matrix(&beer[role]["X"]));
    if name == "beer with a band" {
        let band = &fixture["band"];
        let of = |field: &str| band[field].as_f64().unwrap();
        for (x, role) in out.iter_mut().zip(["calibration", "test"]) {
            for i in places(&band["rows"][role]) {
                for (j, v) in x.row_mut(i).iter_mut().enumerate() {
                    let z = (j as f64 - of("center")) / of("width");
                    *v += of("height") * (-(z * z)).exp();
                }
            }
        }
    }
    let [calibration, test] = out;
    (calibration, test)
}

fn relative(actual: &[f64], expected: &[f64]) -> f64 {
    let size = expected.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    max_abs_diff(actual, expected) / size
}

#[test]
fn the_independent_version_gives_the_same() {
    let fixture = load("robust_reference.json");
    let mut worst = 0.0f64;
    for case in fixture["cases"].as_array().unwrap() {
        let name = format!("{} {}", case["data"], case["options"]);
        let (x, fresh) = data(&fixture, case["data"].as_str().unwrap());
        let model = RobustPca::fit(&x, &options(&case["options"])).unwrap();
        assert_eq!(model.rank as u64, case["rank"].as_u64().unwrap(), "{name}");
        assert_eq!(
            model.route.name(),
            case["route"].as_str().unwrap(),
            "{name}"
        );
        assert_eq!(
            model.subset_size as u64,
            case["h"].as_u64().unwrap(),
            "{name}"
        );
        assert_eq!(
            model.num_directions as u64,
            case["directions"].as_u64().unwrap(),
            "{name}"
        );
        assert_eq!(
            model.initial_subset,
            places(&case["initial"]),
            "{name}: initial"
        );
        assert_eq!(
            of_mask(&model.refined_subset),
            places(&case["refined"]),
            "{name}: refined"
        );
        assert_eq!(
            of_mask(&model.weights),
            places(&case["kept"]),
            "{name}: weights"
        );
        let outside: Vec<bool> = model.inliers.iter().map(|i| !i).collect();
        assert_eq!(
            of_mask(&outside),
            places(&case["outliers"]),
            "{name}: outliers"
        );
        let some = places(&case["variables"]);
        let center: Vec<f64> = some.iter().map(|&j| model.mean[j]).collect();
        let loadings: Vec<f64> = some
            .iter()
            .flat_map(|&j| model.loadings.row(j).to_vec())
            .collect();
        let of_fresh = model.diagnostics(&fresh).unwrap();
        for (what, actual, expected) in [
            (
                "limits",
                vec![model.score_cutoff, model.orthogonal_cutoff],
                &case["limits"],
            ),
            (
                "variances",
                model.explained_variance.clone(),
                &case["variances"],
            ),
            ("center", center, &case["center"]),
            ("loadings", loadings, &case["loadings"]),
            ("sd", model.score_distance.clone(), &case["sd"]),
            ("od", model.orthogonal_distance.clone(), &case["od"]),
            ("scores", model.scores.data.clone(), &case["scores"]),
            (
                "fresh scores",
                of_fresh.scores.data,
                &case["fresh"]["scores"],
            ),
            ("fresh sd", of_fresh.score_distance, &case["fresh"]["sd"]),
            (
                "fresh od",
                of_fresh.orthogonal_distance,
                &case["fresh"]["od"],
            ),
        ] {
            let off = relative(&actual, &flat(expected));
            println!("{name} {what}: {off:.1e}");
            worst = worst.max(off);
        }
    }
    println!("worst {worst:.1e}");
    assert!(worst < 1e-9, "{worst:e}");
}

// ------------------------------------------------------------- the search

fn support_of(x: &Mat, h: usize, trials: usize, seed: u32) -> patworks_core::robust::mcd::Mcd {
    fast_mcd(x, h, trials, &mut Mt19937::matlab(seed)).unwrap()
}

#[test]
fn the_search_ends_at_the_best_of_all_subsets() {
    let fixture = load("robust_reference.json");
    for case in fixture["exhaustive"].as_array().unwrap() {
        let x = matrix(&case["X"]);
        let found = support_of(&x, case["h"].as_u64().unwrap() as usize, 250, 0);
        assert_eq!(found.subset, places(&case["subset"]));
        assert_close(
            "centre",
            &found.raw_center,
            &flat(&case["center"]),
            1e-13,
            0.0,
        );
        let volume = case["logDeterminant"].as_f64().unwrap();
        assert!((found.log_determinant - volume).abs() < 1e-12);
    }
    // PATworks' set of 13 rows, all 1287 subsets of 8 enumerated there.
    let case = &load("robust_patworks.json")["mcd"];
    let count = |name: &str| case[name].as_u64().unwrap() as usize;
    let x = matrix(&case["X"]);
    let found = support_of(&x, count("h"), count("numTrials"), count("seed") as u32);
    assert_eq!(found.subset, places(&case["subset"]));
    assert!(!found.exact_fit);
    assert_eq!(of_mask(&found.weights), places(&case["weights"]));
    assert_close(
        "determinant",
        &[found.log_determinant.exp()],
        &flat(&case["determinant"]),
        0.0,
        1e-12,
    );
    for (name, actual) in [
        ("rawCenter", &found.raw_center),
        ("rawCovariance", &found.raw_covariance.data),
        ("center", &found.center),
        ("covariance", &found.covariance.data),
        ("distances", &found.distances),
    ] {
        assert!(relative(actual, &flat(&case[name])) < 1e-12, "{name}");
    }
}

/// Its search ends at this subset for the best of 20 random states, at one of
/// a larger determinant for others, and never at a smaller one.
#[test]
fn scikit_learn_finds_no_better_subset() {
    let case = &load("robust_reference.json")["sklearn"];
    let x = matrix(&case["X"]);
    let found = support_of(&x, case["h"].as_u64().unwrap() as usize, 250, 0);
    for volume in flat(&case["logDeterminants"]) {
        assert!(found.log_determinant < volume + 1e-12);
    }
    assert_eq!(found.subset, places(&case["subset"]));
    assert_close(
        "centre",
        &found.raw_center,
        &flat(&case["center"]),
        1e-12,
        0.0,
    );
    // scikit-learn's covariance has another correction: compared without it.
    let scale = |c: &[f64]| c.iter().map(|v| v / c[0]).collect::<Vec<_>>();
    let theirs = scale(&flat(&case["covariance"]));
    assert_close(
        "shape",
        &scale(&found.raw_covariance.data),
        &theirs,
        1e-11,
        0.0,
    );
}

#[test]
fn exact_fits_are_those_of_the_independent_version() {
    let fixture = load("robust_reference.json");
    for case in fixture["exact"].as_array().unwrap() {
        let of = |name: &str| case[name].as_u64().unwrap() as usize;
        let found = support_of(
            &matrix(&case["X"]),
            of("h"),
            of("trials"),
            of("seed") as u32,
        );
        let name = format!("{} {}", case["name"], case["seed"]);
        assert_eq!(found.exact_fit, case["exact"].as_bool().unwrap(), "{name}");
        assert_eq!(found.subset, places(&case["subset"]), "{name}");
        assert_eq!(of_mask(&found.weights), places(&case["kept"]), "{name}");
        assert_close(&name, &found.center, &flat(&case["center"]), 1e-13, 0.0);
        let expected = flat(&case["covariance"]);
        assert_close(&name, &found.covariance.data, &expected, 1e-12, 0.0);
    }
}

// ---------------------------------------------- what PATworks' tests state

#[test]
fn the_helpers_of_patworks_core_test() {
    let fixture = load("robust_patworks.json");
    let case = &fixture["helpers"];
    for row in case["normalQuantile"].as_array().unwrap() {
        let v = flat(row);
        assert!((norm_ppf(v[0]) - v[1]).abs() < 1e-12);
    }
    for row in case["chi2Quantile"].as_array().unwrap() {
        let v = flat(row);
        assert!((chi2_quantile(v[0], v[1]) / v[2] - 1.0).abs() < 1e-12);
    }
    assert_eq!(mcd_consistency(1.0, 3), 1.0);
    // For two variables F4(F2^-1(a)) = a + (1 - a) log(1 - a).
    for a in [0.5, 0.75, 0.975] {
        let closed = a / (a + (1.0f64 - a) * (-a).ln_1p());
        assert!((mcd_consistency(a, 2) / closed - 1.0).abs() < 1e-12, "{a}");
    }
    let zero = &case["zeroScale"];
    let h = zero["h"].as_u64().unwrap() as usize;
    assert_eq!(uni_mcd(&flat(&zero["x"]), h).scale, 0.0);
    for c in case["mahalanobis"]["cases"].as_array().unwrap() {
        let d = mahalanobis(&matrix(&c["E"]), &matrix(&c["S"]));
        for (actual, expected) in d.iter().zip(c["d"].as_array().unwrap()) {
            match expected.as_f64() {
                Some(v) => assert!((actual - v).abs() < 1e-14),
                None => assert_eq!(*actual, f64::INFINITY),
            }
        }
    }
}

fn patworks_options(value: &Value) -> RobustPcaOptions {
    let defaults = RobustPcaOptions::default();
    let whole = |name: &str, default: usize| value[name].as_u64().map_or(default, |v| v as usize);
    RobustPcaOptions {
        num_components: whole("numComponents", defaults.num_components),
        alpha: value["alpha"].as_f64().unwrap_or(defaults.alpha),
        confidence: value["confidence"].as_f64().unwrap_or(defaults.confidence),
        num_trials: whole("numTrials", defaults.num_trials),
        seed: whole("seed", 0) as u32,
        use_mcd: value["useMCD"].as_bool().unwrap_or(true),
    }
}

#[test]
fn the_fits_of_patworks_tests() {
    let fixture = load("robust_patworks.json");
    for case in fixture["models"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let x = matrix(&case["X"]);
        let fitted = RobustPca::fit(&x, &patworks_options(&case["options"]));
        if let Some(id) = case["error"].as_str() {
            assert_eq!(fitted.unwrap_err().id, id, "{name}");
            continue;
        }
        let model = fitted.unwrap();
        let expect = &case["expect"];
        if let Some(tol) = expect["tol"].as_f64() {
            let projector = projector(&model.loadings);
            assert_close(name, &projector.data, &flat(&expect["projector"]), tol, 0.0);
            let variance = flat(&expect["explainedVariance"]);
            assert_close(name, &model.explained_variance, &variance, tol, 0.0);
            assert_close(name, &model.mean, &flat(&expect["mean"]), tol, 0.0);
        }
        if let Some(rank) = expect["rank"].as_u64() {
            assert_eq!(model.rank as u64, rank, "{name}");
        }
        if let Some(rank) = expect["rankAtLeast"].as_u64() {
            assert!(model.rank as u64 >= rank, "{name}: {}", model.rank);
        }
        if expect["outliers"].is_array() {
            let outside: Vec<bool> = model.inliers.iter().map(|i| !i).collect();
            assert_eq!(of_mask(&outside), places(&expect["outliers"]), "{name}");
            let queries = matrix(&expect["queries"]);
            let back = model
                .inverse_transform(&model.transform(&queries).unwrap())
                .unwrap();
            let expected = flat(&expect["reconstruction"]);
            assert!(relative(&back.data, &expected) < 1e-10, "{name}");
        }
        if expect["companion"].is_object() {
            let pair = &expect["companion"];
            let alone = model.diagnostics(&matrix(&pair["alone"])).unwrap();
            let together = model.diagnostics(&matrix(&pair["together"])).unwrap();
            assert!(!alone.inliers[0] && !together.inliers[0], "{name}");
            let off = alone.orthogonal_distance[0] - together.orthogonal_distance[0];
            assert!(off.abs() < 1e-12, "{name}");
        }
    }
}

// Normal numbers (Box and Muller), in place of MATLAB's randn.
struct Normal(Mt19937);

impl Normal {
    fn new(seed: u32) -> Normal {
        Normal(Mt19937::matlab(seed))
    }
    fn matrix(&mut self, n: usize, p: usize) -> Mat {
        let data = (0..n * p).map(|_| {
            let (a, b) = (1.0 - self.0.rand(), self.0.rand());
            (-2.0 * a.ln()).sqrt() * (2.0 * std::f64::consts::PI * b).cos()
        });
        Mat {
            rows: n,
            cols: p,
            data: data.collect(),
        }
    }
    /// A random orthogonal matrix (Gram and Schmidt, twice).
    fn rotation(&mut self, p: usize) -> Mat {
        let mut q = self.matrix(p, p);
        for i in 0..p {
            for _ in 0..2 {
                for k in 0..i {
                    let along: f64 = (0..p).map(|j| q.get(i, j) * q.get(k, j)).sum();
                    (0..p).for_each(|j| q.data[i * p + j] -= along * q.data[k * p + j]);
                }
            }
            let length = q.row(i).iter().map(|v| v * v).sum::<f64>().sqrt();
            q.row_mut(i).iter_mut().for_each(|v| *v /= length);
        }
        q
    }
}

/// `a * b`.
fn times(a: &Mat, b: &Mat) -> Mat {
    let mut out = Mat::zeros(a.rows, b.cols);
    for i in 0..a.rows {
        for j in 0..b.cols {
            out.data[i * b.cols + j] = (0..a.cols).map(|k| a.get(i, k) * b.get(k, j)).sum();
        }
    }
    out
}

fn scaled(mut m: Mat, columns: &[f64]) -> Mat {
    for row in m.data.chunks_exact_mut(columns.len()) {
        row.iter_mut().zip(columns).for_each(|(v, s)| *v *= s);
    }
    m
}

fn plus(mut m: Mat, by: f64) -> Mat {
    m.data.iter_mut().for_each(|v| *v += by);
    m
}

fn moved(mut m: Mat, by: &[f64]) -> Mat {
    for row in m.data.chunks_exact_mut(by.len()) {
        row.iter_mut().zip(by).for_each(|(v, s)| *v += s);
    }
    m
}

fn stacked(a: &Mat, b: &Mat) -> Mat {
    Mat {
        rows: a.rows + b.rows,
        cols: a.cols,
        data: [&a.data[..], &b.data[..]].concat(),
    }
}

fn rows(m: &Mat, from: usize, to: usize) -> Mat {
    m.select_rows(&(from..to).collect::<Vec<_>>())
}

fn projector(p: &Mat) -> Mat {
    times(p, &common::transpose(p))
}

fn norm(v: &[f64]) -> f64 {
    v.iter().map(|x| x * x).sum::<f64>().sqrt()
}

fn distance(a: &[f64], b: &[f64]) -> f64 {
    norm(&a.iter().zip(b).map(|(a, b)| a - b).collect::<Vec<_>>())
}

/// Median length of the rows about their mean.
fn typical(x: &Mat) -> f64 {
    let mean = x.column_means();
    let mut lengths: Vec<f64> = (0..x.rows).map(|i| distance(x.row(i), &mean)).collect();
    lengths.sort_by(f64::total_cmp);
    (lengths[(x.rows - 1) / 2] + lengths[x.rows / 2]) / 2.0
}

fn with(num_components: usize, seed: u32) -> RobustPcaOptions {
    RobustPcaOptions {
        num_components,
        seed,
        ..RobustPcaOptions::default()
    }
}

/// 80 rows about the origin and 20 about (9, 9, -9).
fn contaminated_cloud(seed: u32) -> Mat {
    let mut normal = Normal::new(seed);
    stacked(
        &normal.matrix(80, 3),
        &moved(normal.matrix(20, 3), &[9.0, 9.0, -9.0]),
    )
}

/// 80 rows about a plane in 8 dimensions, and 14 moved 35 off it.
fn contaminated_predictors() -> (Mat, Mat, Mat) {
    let mut normal = Normal::new(123);
    let q = normal.rotation(8);
    let truth = rows(&q, 0, 2);
    let mut clean = times(&scaled(normal.matrix(80, 2), &[3.0, 1.5]), &truth);
    let noise = normal.matrix(80, 8);
    clean
        .data
        .iter_mut()
        .zip(&noise.data)
        .for_each(|(v, e)| *v += 0.015 * e);
    let mut bad = times(&normal.matrix(14, 2), &truth);
    let noise = normal.matrix(14, 8);
    bad.data
        .iter_mut()
        .zip(&noise.data)
        .for_each(|(v, e)| *v += 0.02 * e);
    let by: Vec<f64> = q.row(2).iter().map(|v| 35.0 * v).collect();
    let x = stacked(&clean, &moved(bad, &by));
    (clean, x, common::transpose(&truth))
}

#[test]
fn one_variable_equals_every_window_by_itself() {
    let mut normal = Normal::new(5);
    let mut x = normal.matrix(33, 1).data;
    x.extend(normal.matrix(8, 1).data.iter().map(|v| v + 12.0));
    let mut sorted = x.clone();
    sorted.sort_by(f64::total_cmp);
    let moments = |w: &[f64]| {
        let mean = w.iter().sum::<f64>() / w.len() as f64;
        (mean, w.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>())
    };
    let best = sorted
        .windows(30)
        .map(moments)
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .unwrap();
    let found = uni_mcd(&x, 30);
    assert!((found.location - best.0).abs() < 1e-12);
    let scale = (mcd_consistency(30.0 / 41.0, 1) * best.1 / 30.0).sqrt();
    assert!((found.scale - scale).abs() < 1e-12);
    let all = uni_mcd(&x, 41);
    let (mean, squares) = moments(&x);
    assert!((all.location - mean).abs() < 1e-12);
    assert!((all.scale - (squares / 40.0).sqrt()).abs() < 1e-12);
}

#[test]
fn fast_mcd_as_patworks_core_test_asks() {
    // Everything kept is mean and covariance.
    let mut normal = Normal::new(6);
    let turn = Mat::new(3, 3, vec![2.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.5, 3.0]).unwrap();
    let x = times(&normal.matrix(30, 3), &turn);
    let full = support_of(&x, 30, 20, 1);
    let mean = x.column_means();
    let d = moved(x.clone(), &mean.iter().map(|v| -v).collect::<Vec<_>>());
    let mut cov = times(&common::transpose(&d), &d);
    cov.data.iter_mut().for_each(|v| *v /= 29.0);
    assert_close("mean", &full.center, &mean, 1e-12, 0.0);
    assert_close("covariance", &full.covariance.data, &cov.data, 1e-12, 0.0);
    assert!(full.weights.iter().all(|w| *w) && !full.exact_fit);

    // Affine data, affine answer.
    let x = contaminated_cloud(7);
    let a = Mat::new(3, 3, vec![2.0, 0.3, 0.0, -0.4, 1.0, 0.2, 0.1, 0.0, 0.5]).unwrap();
    let b = [10.0, -3.0, 7.0];
    let first = support_of(&x, 77, 100, 3);
    let second = support_of(&moved(times(&x, &a), &b), 77, 100, 3);
    assert_eq!(second.subset, first.subset);
    let center = Mat {
        rows: 1,
        cols: 3,
        data: first.center.clone(),
    };
    let center = moved(times(&center, &a), &b).data;
    assert_close("centre", &second.center, &center, 1e-9, 0.0);
    let covariance = times(&times(&common::transpose(&a), &first.covariance), &a);
    assert_close(
        "covariance",
        &second.covariance.data,
        &covariance.data,
        1e-9,
        0.0,
    );
    assert_close("distances", &second.distances, &first.distances, 1e-8, 0.0);

    // The outliers are left out, and the centre is that of the rest.
    let found = support_of(&contaminated_cloud(8), 77, 200, 0);
    assert!(!found.weights[80..].iter().any(|w| *w));
    assert!(found.weights[..80].iter().filter(|w| **w).count() > 72);
    assert!(norm(&found.center) < 0.4);
    assert!(found.subset.iter().all(|i| *i < 80));

    // 85 of 100 rows on a plane.
    let mut normal = Normal::new(10);
    let two = normal.matrix(85, 2);
    let mut x = Mat::zeros(85, 3);
    for i in 0..85 {
        let (u, v) = (two.get(i, 0), two.get(i, 1));
        x.row_mut(i).copy_from_slice(&[u, v, u + v]);
    }
    let x = stacked(&x, &moved(normal.matrix(15, 3), &[0.0, 0.0, 6.0]));
    let found = support_of(&x, 77, 50, 2);
    assert!(found.exact_fit);
    let n = &found.hyperplane;
    assert!(((n[0] + n[1] - n[2]).abs() / 3f64.sqrt() - 1.0).abs() < 1e-8);
    assert!(found.weights[..85].iter().all(|w| *w));
    assert!(found.distances[85..].iter().all(|d| *d == f64::INFINITY));
}

#[test]
fn robust_pca_recovers_the_plane_that_most_rows_share() {
    let (clean, x, truth) = contaminated_predictors();
    let robust = RobustPca::fit(&x, &with(2, 0)).unwrap();
    let classical = Pca::fit(&x, Some(2)).unwrap();
    let off = |p: &Mat| distance(&projector(p).data, &projector(&truth).data);
    let theirs = off(&common::transpose(&classical.components));
    assert!(off(&robust.loadings) < 0.25 * theirs);
    assert!(distance(&robust.mean, &clean.column_means()) < 1.0);
    assert!(!robust.inliers[80..].iter().any(|i| *i));

    let mut normal = Normal::new(12);
    let q = normal.rotation(10);
    let truth = rows(&q, 0, 2);
    let mut clean = times(&scaled(normal.matrix(80, 2), &[4.0, 2.0]), &truth);
    let mut bad = times(&normal.matrix(20, 2), &truth);
    for part in [&mut clean, &mut bad] {
        let noise = normal.matrix(part.rows, 10);
        part.data
            .iter_mut()
            .zip(&noise.data)
            .for_each(|(v, e)| *v += 0.05 * e);
    }
    let by: Vec<f64> = q.row(2).iter().map(|v| 20.0 * v).collect();
    let x = stacked(&clean, &moved(bad, &by));
    for (use_mcd, route) in [(false, "projection-pursuit"), (true, "mcd")] {
        let model = RobustPca::fit(
            &x,
            &RobustPcaOptions {
                use_mcd,
                ..with(2, 0)
            },
        )
        .unwrap();
        assert_eq!(model.route.name(), route);
        let truth = common::transpose(&truth);
        assert!(distance(&projector(&model.loadings).data, &projector(&truth).data) < 0.1);
        assert!(!model.inliers[80..].iter().any(|i| *i), "{route}");
        assert!(
            model.inliers[..80].iter().filter(|i| **i).count() > 68,
            "{route}"
        );
    }
}

#[test]
fn new_rows_are_measured_from_the_model() {
    let mut normal = Normal::new(111);
    let mut x = times(&normal.matrix(48, 3), &normal.matrix(3, 90));
    let noise = normal.matrix(48, 90);
    x.data
        .iter_mut()
        .zip(&noise.data)
        .for_each(|(v, e)| *v += 0.02 * e);
    let model = RobustPca::fit(&x, &with(3, 17)).unwrap();
    let gram = times(&common::transpose(&model.loadings), &model.loadings);
    assert_close(
        "P'P",
        &gram.data,
        &[1., 0., 0., 0., 1., 0., 0., 0., 1.],
        1e-10,
        0.0,
    );
    let future = plus(normal.matrix(4, 90), 10.0);
    let d = model.diagnostics(&future).unwrap();
    let minus: Vec<f64> = model.mean.iter().map(|v| -v).collect();
    let scores = times(&moved(future.clone(), &minus), &model.loadings);
    assert_close("scores", &d.scores.data, &scores.data, 1e-10, 0.0);
    for i in 0..4 {
        let off = distance(future.row(i), d.reconstruction.row(i));
        assert!((d.orthogonal_distance[i] - off).abs() < 1e-10);
        assert!((norm(d.residuals.row(i)) - off).abs() < 1e-10);
        let sd = scores.row(i).iter().zip(&model.explained_variance);
        let sd = sd.map(|(t, v)| t * t / v).sum::<f64>().sqrt();
        assert!((d.score_distance[i] - sd).abs() < 1e-10);
    }
    // The calibration rows get what the fit found.
    let own = model.diagnostics(&x).unwrap();
    assert_eq!(own.inliers, model.inliers);
    assert_close("sd", &own.score_distance, &model.score_distance, 1e-12, 0.0);
    assert_close(
        "od",
        &own.orthogonal_distance,
        &model.orthogonal_distance,
        1e-12,
        0.0,
    );
}

/// `x` has exactly as many dimensions as the model has components: no
/// calibration row is off the plane, whatever the size, offset and condition.
#[test]
fn data_of_the_rank_of_the_model_have_no_orthogonal_outliers() {
    let v = [0.3, -0.7, 0.5, 0.4, -0.2, 0.6];
    for magnitude in [1e-3, 1.0, 1e3] {
        for offset in [0.0, 3.0] {
            for condition in [1.0, 1e-2] {
                for seed in 1..=3u32 {
                    let label = format!("{magnitude} {offset} {condition} {seed}");
                    let mut normal = Normal::new(1000 * seed + 10 * offset as u32 + 1);
                    let p = normal.matrix(2, 6);
                    let mut x = times(&scaled(normal.matrix(40, 2), &[2.0, condition]), &p);
                    for row in x.data.chunks_exact_mut(6) {
                        for (j, v) in row.iter_mut().enumerate() {
                            *v = magnitude * (*v + offset * (1.0 + j as f64 / 5.0));
                        }
                    }
                    let options = match seed {
                        1 => with(2, seed),
                        2 => RobustPcaOptions {
                            use_mcd: false,
                            ..with(2, seed)
                        },
                        _ => RobustPcaOptions {
                            alpha: 1.0,
                            ..with(2, 0)
                        },
                    };
                    let model = RobustPca::fit(&x, &options).unwrap();
                    assert_eq!(model.orthogonal_cutoff, 0.0, "{label}");
                    assert!(
                        model.span.is_some() && model.rounding_level < 1e-10,
                        "{label}"
                    );
                    // Rows of the plane, and 1e-10 and 1e-3 off it.
                    let l = &model.loadings;
                    let along: Vec<f64> = (0..2)
                        .map(|a| (0..6).map(|j| v[j] * l.get(j, a)).sum())
                        .collect();
                    let r: Vec<f64> = (0..6)
                        .map(|j| v[j] - along[0] * l.get(j, 0) - along[1] * l.get(j, 1))
                        .collect();
                    let length = norm(&r);
                    let mut fresh = Mat::zeros(4, 6);
                    for j in 0..6 {
                        let m = model.mean[j];
                        fresh.data[j] = (x.get(0, j) + x.get(1, j)) / 2.0;
                        fresh.data[6 + j] = m + 10.0 * (x.get(2, j) - m);
                        fresh.data[12 + j] = m + magnitude * 1e-10 * r[j] / length;
                        fresh.data[18 + j] = m + magnitude * 1e-3 * r[j] / length;
                    }
                    let d = model.diagnostics(&stacked(&x, &fresh)).unwrap();
                    for i in 0..44 {
                        let near = d.score_distance[i] <= model.score_cutoff;
                        assert_eq!(d.inliers[i], near && i < 42, "{label}: {i}");
                        if i < 40 {
                            assert_eq!(model.inliers[i], near, "{label}: {i}");
                        }
                    }
                    assert_close(
                        &label,
                        &d.orthogonal_distance[42..],
                        &[magnitude * 1e-10, magnitude * 1e-3],
                        0.0,
                        1e-4,
                    );
                }
            }
        }
    }
}

#[test]
fn an_exact_majority_keeps_its_plane() {
    // 30 rows of three dimensions, the third as weak as 1e-6, 5 rows far off.
    for weak in [1.0, 1e-2, 1e-4, 1e-6] {
        for offset in [0.0, 5.0, 1e4] {
            for seed in 1..=3 {
                let label = format!("weak {weak}, offset {offset}, seed {seed}");
                let mut normal = Normal::new(700 + seed);
                let q = normal.rotation(6);
                let (inside, off) = (rows(&q, 0, 3), rows(&q, 3, 6));
                let clean = plus(
                    times(&scaled(normal.matrix(30, 3), &[1.0, 0.5, weak]), &inside),
                    offset,
                );
                let far = 10.0 * typical(&clean) / 3f64.sqrt();
                let mut bad = plus(
                    times(&scaled(normal.matrix(5, 3), &[1.0, 0.5, weak]), &inside),
                    offset,
                );
                let away = times(&normal.matrix(5, 3), &off);
                bad.data
                    .iter_mut()
                    .zip(&away.data)
                    .for_each(|(v, a)| *v += far * a);
                let x = stacked(&clean, &bad);
                let model = RobustPca::fit(
                    &x,
                    &RobustPcaOptions {
                        use_mcd: false,
                        ..with(3, seed)
                    },
                )
                .unwrap();
                assert_eq!(model.route.name(), "projection-pursuit", "{label}");
                assert_eq!(model.rank, 6, "{label}");
                assert_eq!(
                    of_mask(&model.refined_subset),
                    (0..30).collect::<Vec<_>>(),
                    "{label}"
                );
                assert_eq!(model.orthogonal_cutoff, 0.0, "{label}");
                assert!(model.span.is_some(), "{label}");
                let d = model.diagnostics(&x).unwrap();
                assert_eq!(d.inliers, model.inliers, "{label}");
                for i in 0..35 {
                    let near = d.score_distance[i] <= model.score_cutoff;
                    assert_eq!(model.inliers[i], near && i < 30, "{label}: {i}");
                }
            }
        }
    }
    // 92 rows of a plane and 8 of size 1e4 or 1e6, whose rounding is in the mean.
    for big in [1e4, 1e6] {
        for seed in 1..=3 {
            let mut normal = Normal::new(800 + seed);
            let q = normal.rotation(6);
            let clean = plus(
                times(&scaled(normal.matrix(92, 2), &[2.0, 1.0]), &rows(&q, 0, 2)),
                3.0,
            );
            let x = stacked(&clean, &scaled(normal.matrix(8, 6), &[big; 6]));
            let model = RobustPca::fit(&x, &with(2, seed)).unwrap();
            assert_eq!(model.orthogonal_cutoff, 0.0, "{big} {seed}");
            assert!(model.span.is_some(), "{big} {seed}");
            let d = model.diagnostics(&x).unwrap();
            assert_eq!(d.inliers, model.inliers, "{big} {seed}");
            for i in 0..100 {
                let near = d.score_distance[i] <= model.score_cutoff;
                assert_eq!(model.inliers[i], near && i < 92, "{big} {seed}: {i}");
            }
        }
    }
}

#[test]
fn the_reported_distance_is_that_of_the_model() {
    // Rows off a plane by 0.3 to 3 can be in FAST-MCD's best subset; the span
    // of the kept rows is then not the model's, and is not used.
    for seed in 1..=5 {
        let mut normal = Normal::new(1100 + seed);
        let q = normal.rotation(6);
        let inside = rows(&q, 0, 2);
        let planar = plus(
            times(&scaled(normal.matrix(70, 2), &[2.0, 1.0]), &inside),
            5.0,
        );
        let mut off = plus(
            times(&scaled(normal.matrix(30, 2), &[2.0, 1.0]), &inside),
            5.0,
        );
        let by: Vec<f64> = (0..30)
            .map(|_| (0.3 + 2.7 * normal.0.rand()) / 2.0)
            .collect();
        let away = times(&normal.matrix(30, 4), &rows(&q, 2, 6));
        for i in 0..30 {
            for (v, a) in off.row_mut(i).iter_mut().zip(away.row(i)) {
                *v += by[i] * a;
            }
        }
        let x = stacked(&planar, &off);
        let model = RobustPca::fit(&x, &with(2, seed)).unwrap();
        let d = model.diagnostics(&x).unwrap();
        for i in 0..100 {
            let own = norm(d.residuals.row(i));
            assert!((d.orthogonal_distance[i] - own).abs() < 1e-8, "{seed}: {i}");
        }
        assert!(model.rounding_level < 1e-9);
    }
}

#[test]
fn offset_spectra_of_the_rank_of_the_model() {
    for (offset, use_mcd) in [(1.0, true), (10.0, false)] {
        for seed in 1..=3 {
            let mut normal = Normal::new(900 + seed);
            let t = scaled(normal.matrix(40, 2), &[0.02, 0.01]);
            let x = plus(times(&t, &normal.matrix(2, 50)), offset);
            let model = RobustPca::fit(
                &x,
                &RobustPcaOptions {
                    use_mcd,
                    ..with(2, seed)
                },
            )
            .unwrap();
            // Without FAST-MCD the rounding still counts as directions.
            assert_eq!(
                model.rank > 2,
                !use_mcd,
                "{offset} {seed}: rank {}",
                model.rank
            );
            assert!(model.span.is_some(), "{offset} {seed}");
            assert_eq!(model.orthogonal_cutoff, 0.0, "{offset} {seed}");
            let d = model.diagnostics(&x).unwrap();
            for i in 0..40 {
                assert_eq!(model.inliers[i], d.score_distance[i] <= model.score_cutoff);
            }
        }
    }
    // A constant added to every spectrum changes nothing (RobustOffsetTest).
    let mut normal = Normal::new(901);
    let t = scaled(normal.matrix(40, 2), &[0.02, 0.01]);
    let x = times(&t, &normal.matrix(2, 50));
    let model = RobustPca::fit(&x, &with(2, 1)).unwrap();
    for offset in [2.0, 10.0, 100.0] {
        let shifted = RobustPca::fit(&plus(x.clone(), offset), &with(2, 1)).unwrap();
        assert_eq!(shifted.rank, 2);
        assert_eq!(shifted.route.name(), "mcd");
        assert_eq!(shifted.inliers, model.inliers);
        assert_eq!(shifted.orthogonal_cutoff, 0.0);
        assert_close(
            "sd",
            &shifted.score_distance,
            &model.score_distance,
            1e-10,
            0.0,
        );
    }
}

#[test]
fn full_rank_data_have_the_limit_of_their_raw_distances() {
    for magnitude in [1e-3, 1.0, 1e3] {
        for seed in 1..=3 {
            let mut normal = Normal::new(500 + seed);
            let q = normal.rotation(8);
            let mut x = times(&scaled(normal.matrix(60, 2), &[3.0, 1.5]), &rows(&q, 0, 2));
            let noise = normal.matrix(60, 8);
            for i in 0..60 {
                for j in 0..8 {
                    let bad = if i < 4 { 5.0 * q.get(2, j) } else { 0.0 };
                    let v = &mut x.data[i * 8 + j];
                    *v = magnitude * (*v + 0.05 * noise.get(i, j) + 4.0 + bad);
                }
            }
            let model = RobustPca::fit(
                &x,
                &RobustPcaOptions {
                    use_mcd: seed != 2,
                    ..with(2, seed)
                },
            )
            .unwrap();
            assert!(model.span.is_none() && model.rounding_level == 0.0);
            let d = model.diagnostics(&x).unwrap();
            let powers: Vec<f64> = d
                .orthogonal_distance
                .iter()
                .map(|v| v.powf(2.0 / 3.0))
                .collect();
            let middle = uni_mcd(&powers, model.subset_size);
            let limit = (middle.location + middle.scale * norm_ppf(0.975))
                .max(0.0)
                .powf(1.5);
            assert!((model.orthogonal_cutoff / limit - 1.0).abs() < 1e-10);
            for i in 0..60 {
                let raw =
                    d.score_distance[i] <= model.score_cutoff && d.orthogonal_distance[i] <= limit;
                assert_eq!(model.inliers[i], raw);
                assert_eq!(d.inliers[i], raw);
                assert!(i >= 4 || !raw);
            }
        }
    }
}

#[test]
fn spans_and_their_distances() {
    // A refinement keeps the rows of an exact plane, weak as it may be, and
    // leaves out rows 1 % off it.
    for weak in [1e-2, 1e-6, 1e-9, 1e-10] {
        for offset in [0.0, 5.0] {
            for seed in 1..=5 {
                let mut normal = Normal::new(300 + seed);
                let q = normal.rotation(6);
                let (inside, off) = (rows(&q, 0, 3), rows(&q, 3, 6));
                let clean = plus(
                    times(&scaled(normal.matrix(30, 3), &[1.0, 0.5, weak]), &inside),
                    offset,
                );
                let near = 0.01 * typical(&clean) / 3f64.sqrt();
                let mut bad = plus(
                    times(&scaled(normal.matrix(5, 3), &[1.0, 0.5, weak]), &inside),
                    offset,
                );
                let away = times(&normal.matrix(5, 3), &off);
                bad.data
                    .iter_mut()
                    .zip(&away.data)
                    .for_each(|(v, a)| *v += near * a);
                let x = stacked(&clean, &bad);
                let sizes: Vec<f64> = (0..35)
                    .map(|i| x.row(i).iter().fold(0.0f64, |m, v| m.max(v.abs())))
                    .collect();
                let refined =
                    orthogonal_refinement(&x, &(0..26).collect::<Vec<_>>(), 3, 26, &sizes);
                assert_eq!(
                    of_mask(&refined),
                    (0..30).collect::<Vec<_>>(),
                    "{weak} {offset} {seed}"
                );
            }
        }
    }

    // A loading tilted 45 degrees out of the span: the distance is the one to
    // the span.
    let mut normal = Normal::new(31);
    let q = normal.rotation(5);
    let x = plus(
        times(&scaled(normal.matrix(40, 2), &[1.0, 1e-4]), &rows(&q, 0, 2)),
        2.0,
    );
    let sizes = |x: &Mat| -> Vec<f64> {
        (0..x.rows)
            .map(|i| x.row(i).iter().fold(0.0f64, |m, v| m.max(v.abs())))
            .collect()
    };
    let (span, rank) = orthogonal_span(&x, 2, &sizes(&x));
    let span = span.unwrap();
    assert_eq!(rank, 2);
    let mut loadings = Mat::zeros(5, 2);
    let mut rotations = Mat::zeros(5, 2);
    for j in 0..5 {
        loadings.data[2 * j] = q.get(0, j);
        loadings.data[2 * j + 1] = (q.get(1, j) + q.get(3, j)) / 2f64.sqrt();
        rotations.data[2 * j] = loadings.data[2 * j];
        rotations.data[2 * j + 1] = loadings.data[2 * j + 1];
    }
    let length = typical(&x);
    let mut extra = Mat::zeros(2, 5);
    for j in 0..5 {
        extra.data[j] = span.center[j] + length * q.get(1, j);
        extra.data[5 + j] = extra.data[j] + 0.01 * length * q.get(4, j);
    }
    let all = stacked(&x, &extra);
    let (od, level) =
        orthogonal_distance(&all, &span.center, &rotations, &loadings, Some(&span), None);
    assert!((0..41).all(|i| od[i] <= level[i]));
    assert!((od[41] / (0.01 * length) - 1.0).abs() < 1e-8);
    assert!(od[41] > 1e5 * level[41]);
    let (own, _) = orthogonal_distance(&all, &span.center, &rotations, &loadings, None, None);
    assert!(own[40] > 0.5 * length);

    // A span is the model's only when loadings and centre lie on it.
    let mut normal = Normal::new(41);
    let q = normal.rotation(6);
    let x = plus(
        times(&scaled(normal.matrix(70, 2), &[2.0, 1.0]), &rows(&q, 0, 2)),
        5.0,
    );
    let span = orthogonal_span(&x, 2, &sizes(&x)).0.unwrap();
    let largest = x.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let turn = Mat::new(
        2,
        2,
        vec![0.3f64.cos(), -(0.3f64.sin()), 0.3f64.sin(), 0.3f64.cos()],
    )
    .unwrap();
    let inside = times(&span.basis, &turn);
    let shifted = |by: f64, k: usize| -> Vec<f64> {
        (0..6).map(|j| span.center[j] + by * q.get(k, j)).collect()
    };
    let holds =
        |p: &Mat, c: &[f64]| consistent_span(Some(span.clone()), p, c, largest, None).is_some();
    assert!(holds(&inside, &shifted(0.5, 0)));
    let mut tilted = inside.clone();
    for j in 0..6 {
        let v = &mut tilted.data[2 * j + 1];
        *v = 0.0138f64.cos() * *v + 0.0138f64.sin() * q.get(2, j);
    }
    assert!(!holds(&tilted, &span.center));
    assert!(!holds(&inside, &shifted(0.029, 2)));

    // Rounding of large entries over many rows is no third direction, a
    // direction of 1e-10 of the largest entry is one.
    let mut normal = Normal::new(43);
    let x = plus(
        times(
            &scaled(normal.matrix(50_000, 2), &[2.0, 1.0]),
            &normal.matrix(2, 10),
        ),
        1e8,
    );
    assert_eq!(orthogonal_span(&x, 2, &sizes(&x)).1, 2);
    let largest = x.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let mut direction = normal.matrix(1, 10);
    let length = norm(&direction.data);
    direction
        .data
        .iter_mut()
        .for_each(|v| *v *= 1e-10 * largest / length);
    let third = times(&normal.matrix(50_000, 1), &direction);
    let mut x = x;
    x.data
        .iter_mut()
        .zip(&third.data)
        .for_each(|(v, t)| *v += t);
    assert_eq!(orthogonal_span(&x, 2, &sizes(&x)).1, 3);
}

// ------------------------------------------------------ whatever the numbers

#[test]
fn nothing_trimmed_is_classical_pca() {
    let beer = data(&Value::Null.clone(), "beer").0;
    let mut normal = Normal::new(13);
    let cloud = scaled(normal.matrix(25, 4), &[3.0, 2.0, 1.0, 0.5]);
    for x in [&beer, &cloud] {
        for k in [1, 2, 3] {
            let robust = RobustPca::fit(
                x,
                &RobustPcaOptions {
                    alpha: 1.0,
                    ..with(k, 0)
                },
            )
            .unwrap();
            let classical = Pca::fit(x, Some(k)).unwrap();
            assert_eq!(robust.route.name(), "classical");
            assert_eq!(robust.subset_size, x.rows);
            let theirs = common::transpose(&classical.components);
            let size = |m: &Mat| {
                (0..k)
                    .map(|a| m.column(a).iter().sum::<f64>().signum())
                    .collect::<Vec<_>>()
            };
            // The signs have another rule.
            let turned = scaled(
                theirs.clone(),
                &size(&theirs)
                    .iter()
                    .zip(size(&robust.loadings))
                    .map(|(a, b)| a * b)
                    .collect::<Vec<_>>(),
            );
            assert!(max_abs_diff(&robust.loadings.data, &turned.data) < 1e-12);
            assert_close("mean", &robust.mean, &classical.mean, 1e-15, 1e-14);
            assert_close(
                "variance",
                &robust.explained_variance,
                &classical.explained_variance,
                0.0,
                1e-12,
            );
        }
    }
}

/// A shift, a rotation, a scale and another order of variables leave the
/// samples' distances, limits and flags as they are; centre and plane follow.
#[test]
fn shifted_and_turned_data_give_the_same_answer() {
    let fixture = load("robust_reference.json");
    let beer = data(&fixture, "beer with a band").0;
    let cloud = data(&fixture, "cloud").0;
    let mut normal = Normal::new(42);
    let turn = normal.rotation(6);
    let p = beer.cols;
    let slope: Vec<f64> = (0..p).map(|j| 0.5 - j as f64 / 300.0).collect();
    let mut reflected = beer.clone();
    // A rotation of 926 variables by one Householder reflection.
    let direction: Vec<f64> = (0..p).map(|j| (j as f64 / 50.0).sin()).collect();
    let length = norm(&direction);
    for row in reflected.data.chunks_exact_mut(p) {
        let along: f64 =
            row.iter().zip(&direction).map(|(v, d)| v * d).sum::<f64>() / (length * length);
        row.iter_mut()
            .zip(&direction)
            .for_each(|(v, d)| *v -= 2.0 * along * d);
    }
    let reversed = Mat {
        rows: beer.rows,
        cols: p,
        data: beer
            .data
            .chunks_exact(p)
            .flat_map(|r| r.iter().rev().copied().collect::<Vec<_>>())
            .collect(),
    };
    let cases: Vec<(&str, &Mat, Mat, RobustPcaOptions, f64)> = vec![
        (
            "beer, shifted",
            &beer,
            moved(beer.clone(), &slope),
            with(2, 0),
            1.0,
        ),
        ("beer, turned", &beer, reflected, with(3, 0), 1.0),
        (
            "beer, times 1e-4",
            &beer,
            scaled(beer.clone(), &vec![1e-4; p]),
            with(3, 1),
            1e-4,
        ),
        ("beer, backwards", &beer, reversed, with(2, 3), 1.0),
        (
            "cloud, turned and shifted",
            &cloud,
            plus(times(&cloud, &turn), 7.0),
            with(2, 0),
            1.0,
        ),
        (
            "cloud by projection, turned and shifted",
            &cloud,
            plus(times(&cloud, &turn), 7.0),
            RobustPcaOptions {
                use_mcd: false,
                ..with(2, 0)
            },
            1.0,
        ),
    ];
    for (name, x, changed, options, scale) in cases {
        let first = RobustPca::fit(x, &options).unwrap();
        let second = RobustPca::fit(&changed, &options).unwrap();
        assert_eq!(second.initial_subset, first.initial_subset, "{name}");
        assert_eq!(second.refined_subset, first.refined_subset, "{name}");
        assert_eq!(second.weights, first.weights, "{name}");
        assert_eq!(second.inliers, first.inliers, "{name}");
        let back: Vec<f64> = second
            .orthogonal_distance
            .iter()
            .map(|v| v / scale)
            .collect();
        let off = [
            relative(&second.score_distance, &first.score_distance),
            relative(&back, &first.orthogonal_distance),
            (second.orthogonal_cutoff / scale / first.orthogonal_cutoff - 1.0).abs(),
            (second.score_cutoff - first.score_cutoff).abs(),
        ];
        println!("{name}: {off:.1?}");
        assert!(off.iter().all(|v| *v < 1e-9), "{name}: {off:?}");
    }
    let shifted = RobustPca::fit(&moved(beer.clone(), &slope), &with(2, 0)).unwrap();
    let first = RobustPca::fit(&beer, &with(2, 0)).unwrap();
    let follows: Vec<f64> = first.mean.iter().zip(&slope).map(|(m, s)| m + s).collect();
    assert_close("centre", &shifted.mean, &follows, 1e-10, 0.0);
    assert_close(
        "plane",
        &shifted.loadings.data,
        &first.loadings.data,
        1e-10,
        0.0,
    );
}

/// Another seed: other subsets, so a plane that can differ, on beer by
/// degrees. NumPy's version with the same draws says the same for every seed.
#[test]
fn what_another_seed_changes() {
    let fixture = load("robust_reference.json");
    for case in fixture["seeds"].as_array().unwrap() {
        let x = data(&fixture, case["data"].as_str().unwrap()).0;
        let k = case["k"].as_u64().unwrap() as usize;
        let angles = flat(&case["angles"]);
        let first = RobustPca::fit(&x, &with(k, 0)).unwrap();
        for (seed, expected) in case["outliers"].as_array().unwrap().iter().enumerate() {
            let model = RobustPca::fit(&x, &with(k, seed as u32)).unwrap();
            let outside: Vec<bool> = model.inliers.iter().map(|i| !i).collect();
            assert_eq!(
                of_mask(&outside),
                places(expected),
                "{} {k} {seed}",
                case["data"]
            );
            // The sine of the largest angle, by the difference of projectors.
            let difference: Vec<f64> = {
                let gram = times(&common::transpose(&first.loadings), &model.loadings);
                let mut rest = model.loadings.clone();
                let along = times(&first.loadings, &gram);
                rest.data
                    .iter_mut()
                    .zip(&along.data)
                    .for_each(|(v, a)| *v -= a);
                patworks_core::svd::svd_econ(&rest).s
            };
            let angle = difference[0].min(1.0).asin().to_degrees();
            assert!(
                (angle - angles[seed]).abs() < 1e-5,
                "{angle} {}",
                angles[seed]
            );
        }
    }
}

#[test]
fn what_is_refused() {
    let x = data(&Value::Null, "beer").0;
    let id = |x: &Mat, o: RobustPcaOptions| RobustPca::fit(x, &o).unwrap_err().id;
    assert_eq!(
        id(&rows(&x, 0, 1), with(1, 0)),
        "patworks:robust:TooFewSamples"
    );
    assert_eq!(
        id(&rows(&x, 0, 7), with(4, 0)),
        "patworks:robust:TooManyComponents"
    );
    assert_eq!(
        id(
            &rows(&x, 0, 7),
            RobustPcaOptions {
                alpha: 1.0,
                ..with(7, 0)
            }
        ),
        "patworks:robust:TooManyComponents"
    );
    assert_eq!(
        id(
            &x,
            RobustPcaOptions {
                alpha: 0.4,
                ..with(2, 0)
            }
        ),
        "MATLAB:validators:mustBeInRange"
    );
    assert_eq!(
        id(
            &x,
            RobustPcaOptions {
                confidence: 0.5,
                ..with(2, 0)
            }
        ),
        "MATLAB:validators:mustBeInRange"
    );
    assert_eq!(id(&x, with(0, 0)), "MATLAB:validators:mustBePositive");
    let mut gap = x.clone();
    gap.data[5] = f64::NAN;
    assert_eq!(id(&gap, with(2, 0)), "MATLAB:validators:mustBeFinite");
    let model = RobustPca::fit(&x, &with(2, 0)).unwrap();
    assert_eq!(
        model.transform(&Mat::zeros(1, 5)).unwrap_err().id,
        "patworks:estimator:FeatureMismatch"
    );
    assert_eq!(
        model.inverse_transform(&Mat::zeros(1, 3)).unwrap_err().id,
        "patworks:decomposition:ScoreSize"
    );
    assert!(model.inverse_transform(&Mat::zeros(1, 1)).is_ok());
    // Half of the samples and more at one place.
    let mut same = rows(&x, 0, 20);
    for i in 1..16 {
        let first = same.row(0).to_vec();
        same.row_mut(i).copy_from_slice(&first);
    }
    assert_eq!(id(&same, with(1, 0)), "patworks:robust:DegenerateSubset");
}

/// The mean of equal numbers need not be that number: what is left after
/// centring is rounding, not a component.
#[test]
fn samples_that_are_all_the_same_are_refused() {
    let row = [0.1, 0.3, 0.7, 1.1, 2.3];
    for n in 2..=12 {
        for (alpha, use_mcd) in [(1.0, true), (0.75, true), (0.75, false)] {
            let options = RobustPcaOptions {
                alpha,
                use_mcd,
                ..with(1, 0)
            };
            let same = Mat::new(n, 5, row.repeat(n)).unwrap();
            let error = RobustPca::fit(&same, &options).map(|m| m.explained_variance);
            assert_eq!(error.unwrap_err().id, "patworks:robust:ZeroRank", "{n}");
        }
    }
}
