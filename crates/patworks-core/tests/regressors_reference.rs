//! The wave-7 regressors on beer against an independent NumPy/SciPy
//! reference (`regressors_reference.json`, tools/make_regressors_reference.py:
//! NIPALS PLS, kernel PLS as a Krylov problem, LS-SVM by a dense bordered
//! solve with leave-one-out refits, dense covariance SBC, full-space di-PLS).
//!
//! Tolerances, relative to max(1, |value|): 1e-9 for predictions of the
//! PLS-based models and of the kernel models (different algorithms that
//! agree to rounding; worst observed about 1e-11 on beer's collinear
//! spectra, see tools/check_regressors.mjs for the observed values);
//! 1e-7 for di-PLS, whose reference works in the 926-dimensional space
//! with a dense eigendecomposition while the port works in the
//! 60-dimensional span of the rows (observed about 1e-10); 1e-8 for
//! HuberPLS, whose weights stop changing at 1e-6 (both stop at the same
//! pass). Neighbour sets must be identical.

use patworks_core::json::Value;
use patworks_core::pipeline::{FittedPreprocessing, Preprocessing};
use patworks_core::regressors::di_pls::DiPls;
use patworks_core::regressors::huber_pls::{HuberPls, HuberPlsOptions};
use patworks_core::regressors::kernel::KernelKind;
use patworks_core::regressors::kernel_pls::{KernelPls, KernelPlsOptions};
use patworks_core::regressors::lssvm::{Lssvm, LssvmOptions};
use patworks_core::regressors::lw_pls::{DistanceSpace, LwPls, LwPlsOptions};
use patworks_core::regressors::sbc::{Sbc, SbcOptions};
use patworks_core::regressors::sport::{Sport, SportFit};
use patworks_core::{Error, Mat};

fn load(path: &str) -> Value {
    let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get_ci(key).unwrap_or_else(|| panic!("missing {key}"))
}

fn vec_of(v: &Value) -> Vec<f64> {
    v.as_f64_vec().unwrap()
}

fn mat(v: &Value) -> Mat {
    let (r, c, d) = v.as_rows().unwrap();
    Mat::new(r, c, d).unwrap()
}

fn worst(a: &[f64], b: &[f64]) -> f64 {
    assert_eq!(a.len(), b.len());
    a.iter()
        .zip(b)
        .map(|(x, y)| (x - y).abs() / y.abs().max(1.0))
        .fold(0.0, f64::max)
}

fn check(what: &str, a: &[f64], b: &[f64], tol: f64) {
    let w = worst(a, b);
    assert!(
        w <= tol,
        "{what}: worst relative difference {w:e} (limit {tol:e})"
    );
}

struct Beer {
    x: Mat,
    y: Vec<f64>,
    xt: Mat,
}

fn beer() -> Beer {
    let b = load("../../web/data/beer.json");
    let cal = get(&b, "calibration");
    let test = get(&b, "test");
    Beer {
        x: mat(get(cal, "X")),
        y: vec_of(get(cal, "y")),
        xt: mat(get(test, "X")),
    }
}

fn reference() -> Value {
    load("tests/fixtures/regressors_reference.json")
}

fn num(v: &Value, key: &str) -> f64 {
    get(v, key).as_f64().unwrap()
}

#[test]
fn huber_pls_matches_irls_nipals() {
    let (b, r) = (beer(), reference());
    let h = get(&r, "huber");
    let y = vec_of(get(h, "y"));
    let options = HuberPlsOptions {
        num_components: 4,
        ..HuberPlsOptions::default()
    };
    let m = HuberPls::fit(&b.x, &y, &options).unwrap();
    assert_eq!(m.num_iterations as f64, num(h, "iterations"));
    assert!(m.converged);
    check(
        "weights",
        &m.training_weights,
        &vec_of(get(h, "weights")),
        1e-8,
    );
    check(
        "predictions",
        &m.predict(&b.xt).unwrap(),
        &vec_of(get(h, "predictions")),
        1e-8,
    );
}

#[test]
fn kernel_pls_matches_krylov_formulation() {
    let (b, r) = (beer(), reference());
    for case in get(&r, "kernelPls").as_array().unwrap() {
        let o = get(case, "options");
        let kind = get(o, "kernel").as_str().unwrap();
        let options = KernelPlsOptions {
            num_components: num(o, "components") as usize,
            kernel: KernelKind::parse(kind, false).unwrap(),
            degree: o.get_ci("degree").and_then(Value::as_f64).unwrap_or(2.0) as i32,
            ..KernelPlsOptions::default()
        };
        let m = KernelPls::fit(&b.x, &b.y, &options).unwrap();
        check(
            &format!("{kind} width"),
            &[m.fitted_kernel_scale],
            &[num(case, "kernelScale")],
            1e-12,
        );
        check(
            &format!("{kind} test"),
            &m.predict(&b.xt).unwrap(),
            &vec_of(get(case, "predictions")),
            1e-9,
        );
        check(
            &format!("{kind} fitted"),
            &m.predict(&b.x).unwrap(),
            &vec_of(get(case, "fitted")),
            1e-9,
        );
    }
}

#[test]
fn lssvm_matches_dense_bordered_solve_and_refits() {
    let (b, r) = (beer(), reference());
    for case in get(&r, "lssvm").as_array().unwrap() {
        let o = get(case, "options");
        let kind = get(o, "kernel").as_str().unwrap();
        let options = LssvmOptions {
            gamma: num(o, "gamma"),
            kernel: KernelKind::parse(kind, true).unwrap(),
            kernel_scale: o.get_ci("kernelScale").and_then(Value::as_f64),
            degree: o.get_ci("degree").and_then(Value::as_f64).unwrap_or(3.0) as i32,
            ..LssvmOptions::default()
        };
        let m = Lssvm::fit(&b.x, &b.y, &options).unwrap();
        check(
            &format!("{kind} test"),
            &m.predict(&b.xt).unwrap(),
            &vec_of(get(case, "predictions")),
            1e-9,
        );
        check(
            &format!("{kind} alpha"),
            &m.alpha,
            &vec_of(get(case, "alpha")),
            1e-9,
        );
        check(
            &format!("{kind} loo"),
            &m.loo_residuals,
            &vec_of(get(case, "looResiduals")),
            1e-9,
        );
    }
}

#[test]
fn lw_pls_matches_weighted_nipals() {
    let (b, r) = (beer(), reference());
    let case = get(&r, "lwPls");
    let options = LwPlsOptions {
        num_components: 3,
        num_neighbors: 20.0,
        localization: 0.5,
        ..LwPlsOptions::default()
    };
    let m = LwPls::fit(&b.x, &b.y, &options).unwrap();
    let d = m.predict_details(&b.xt).unwrap();
    check(
        "predictions",
        &d.values,
        &vec_of(get(case, "predictions")),
        1e-9,
    );
    for (k, row) in get(case, "neighbors")
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let want: Vec<usize> = vec_of(row).iter().map(|v| *v as usize).collect();
        assert_eq!(d.neighbor_indices[k], want, "neighbours of test row {k}");
    }
}

#[test]
fn sbc_matches_dense_covariance() {
    let (b, r) = (beer(), reference());
    for case in get(&r, "sbc").as_array().unwrap() {
        let o = get(case, "options");
        let options = SbcOptions {
            analyte_spectrum: vec_of(get(o, "analyteSpectrum")),
            regularization: o
                .get_ci("regularization")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
            num_noise_components: o
                .get_ci("numNoiseComponents")
                .and_then(Value::as_f64)
                .unwrap_or(0.0) as usize,
            concentration_offset: o
                .get_ci("concentrationOffset")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
            ..SbcOptions::default()
        };
        let m = Sbc::fit(&b.x, &options).unwrap();
        // Coefficients relative to their largest magnitude.
        let want = vec_of(get(case, "coef"));
        let top = want.iter().fold(0.0f64, |t, v| t.max(v.abs()));
        let rel = m
            .coef
            .iter()
            .zip(&want)
            .map(|(a, w)| (a - w).abs() / top)
            .fold(0.0, f64::max);
        assert!(rel <= 1e-8, "SBC coefficients: {rel:e}");
        check(
            "SBC predictions",
            &m.predict(&b.xt).unwrap(),
            &vec_of(get(case, "predictions")),
            1e-8,
        );
    }
}

#[test]
fn di_pls_matches_full_space_solution() {
    let (b, r) = (beer(), reference());
    let mut target = b.xt.clone();
    for v in &mut target.data {
        *v = *v * 1.03 + 0.02;
    }
    for case in get(&r, "diPls").as_array().unwrap() {
        let o = get(case, "options");
        let m = DiPls::fit(&b.x, &b.y, &target, 3, num(o, "regularization")).unwrap();
        check(
            "target predictions",
            &m.predict(&target, true).unwrap(),
            &vec_of(get(case, "predictionsTarget")),
            1e-7,
        );
        check(
            "source predictions",
            &m.predict(&b.xt, false).unwrap(),
            &vec_of(get(case, "predictionsSource")),
            1e-7,
        );
        check(
            "source score variance",
            &m.source_score_variance,
            &vec_of(get(case, "sourceScoreVariance")),
            1e-7,
        );
        check(
            "target score variance",
            &m.target_score_variance,
            &vec_of(get(case, "targetScoreVariance")),
            1e-7,
        );
    }
}

/// SPORT with the preprocessing of its views, which the caller fits and applies.
struct Viewed {
    model: Sport,
    fitted: Vec<Option<FittedPreprocessing>>,
}

impl Viewed {
    fn fit(
        x: &Mat,
        y: &[f64],
        views: &[Option<Preprocessing>],
        counts: &[usize],
    ) -> Result<Viewed, Error> {
        let mut fit = SportFit::new(y, counts, views.len())?;
        let mut fitted = Vec::new();
        for view in views {
            if !fit.wants() {
                fitted.push(None);
                continue;
            }
            let (steps, block) = match view {
                Some(steps) => {
                    let (f, b) = steps.fit_transform(x, None)?;
                    (Some(f), b)
                }
                None => (None, x.clone()),
            };
            fit.add(block)?;
            fitted.push(steps);
        }
        Ok(Viewed {
            model: fit.finish(),
            fitted,
        })
    }

    fn predict(&self, x: &Mat) -> Result<(Vec<f64>, Mat), Error> {
        let mut blocks = Vec::new();
        for (view, fitted) in self.model.views.iter().zip(&self.fitted) {
            if view.is_some() {
                blocks.extend(match fitted {
                    Some(f) => f.transform(x)?.data,
                    None => x.data.clone(),
                });
            }
        }
        self.model.predict(&blocks, x.rows)
    }
}

#[test]
fn sport_matches_sequential_nipals() {
    let (b, r) = (beer(), reference());
    let case = get(&r, "sport");
    let snv = Preprocessing::from_json(&Value::parse(r#"[{"step":"SNV"}]"#).unwrap()).unwrap();
    let m = Viewed::fit(&b.x, &b.y, &[None, Some(snv)], &[2, 2]).unwrap();
    let (pred, parts) = m.predict(&b.xt).unwrap();
    check(
        "predictions",
        &pred,
        &vec_of(get(case, "predictions")),
        1e-9,
    );
    check(
        "contributions",
        &parts.data,
        &mat(get(case, "contributions")).data,
        1e-9,
    );
}

/// Options the cases above leave at their defaults (`branches` in the
/// fixture): HuberPLS with Scale and two moved references, KernelPLS rbf on
/// autoscaled spectra, LS-SVM without scaling, LW-PLS in X space and with
/// Mahalanobis distances, SBC on autoscaled noise. Same limits as above.
#[test]
fn option_branches_match_reference() {
    let (b, r) = (beer(), reference());
    let br = get(&r, "branches");

    let h = get(br, "huberScale");
    let options = HuberPlsOptions {
        num_components: 4,
        scale: true,
        ..HuberPlsOptions::default()
    };
    let m = HuberPls::fit(&b.x, &vec_of(get(h, "y")), &options).unwrap();
    assert_eq!(m.num_iterations as f64, num(h, "iterations"));
    assert!(m.converged);
    check(
        "huber scale weights",
        &m.training_weights,
        &vec_of(get(h, "weights")),
        1e-8,
    );
    check(
        "huber scale predictions",
        &m.predict(&b.xt).unwrap(),
        &vec_of(get(h, "predictions")),
        1e-8,
    );

    let k = get(br, "kernelPlsScale");
    let options = KernelPlsOptions {
        num_components: 5,
        kernel: KernelKind::Rbf,
        scale: true,
        ..KernelPlsOptions::default()
    };
    let m = KernelPls::fit(&b.x, &b.y, &options).unwrap();
    check(
        "kernel pls scale width",
        &[m.fitted_kernel_scale],
        &[num(k, "kernelScale")],
        1e-12,
    );
    check(
        "kernel pls scale test",
        &m.predict(&b.xt).unwrap(),
        &vec_of(get(k, "predictions")),
        1e-9,
    );

    let l = get(br, "lssvmNoScale");
    let options = LssvmOptions {
        gamma: 20.0,
        kernel: KernelKind::Rbf,
        scale: false,
        ..LssvmOptions::default()
    };
    let m = Lssvm::fit(&b.x, &b.y, &options).unwrap();
    check(
        "lssvm no scaling test",
        &m.predict(&b.xt).unwrap(),
        &vec_of(get(l, "predictions")),
        1e-9,
    );
    check(
        "lssvm no scaling loo",
        &m.loo_residuals,
        &vec_of(get(l, "looResiduals")),
        1e-9,
    );

    for case in get(br, "lwPls").as_array().unwrap() {
        let o = get(case, "options");
        let x_space = o.get_ci("distanceSpace").and_then(Value::as_str) == Some("x");
        let options = LwPlsOptions {
            num_components: num(o, "components") as usize,
            num_neighbors: num(o, "numNeighbors"),
            localization: num(o, "localization"),
            distance_space: if x_space {
                DistanceSpace::X
            } else {
                DistanceSpace::Scores
            },
            mahalanobis: o.get_ci("distance").and_then(Value::as_str) == Some("mahalanobis"),
            scale: o.get_ci("scale").and_then(Value::as_bool).unwrap_or(false),
            ..LwPlsOptions::default()
        };
        let m = LwPls::fit(&b.x, &b.y, &options).unwrap();
        let d = m.predict_details(&b.xt).unwrap();
        check(
            "lw-pls branch predictions",
            &d.values,
            &vec_of(get(case, "predictions")),
            1e-9,
        );
        for (i, row) in get(case, "neighbors")
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            let want: Vec<usize> = vec_of(row).iter().map(|v| *v as usize).collect();
            assert_eq!(d.neighbor_indices[i], want, "neighbours of test row {i}");
        }
    }

    let s = get(br, "sbcScale");
    let options = SbcOptions {
        analyte_spectrum: vec_of(get(get(s, "options"), "analyteSpectrum")),
        regularization: 0.1,
        scale: true,
        ..SbcOptions::default()
    };
    let m = Sbc::fit(&b.x, &options).unwrap();
    let want = vec_of(get(s, "coef"));
    let top = want.iter().fold(0.0f64, |t, v| t.max(v.abs()));
    let rel = m
        .coef
        .iter()
        .zip(&want)
        .map(|(a, w)| (a - w).abs() / top)
        .fold(0.0, f64::max);
    assert!(rel <= 1e-8, "SBC scale coefficients: {rel:e}");
    check(
        "SBC scale predictions",
        &m.predict(&b.xt).unwrap(),
        &vec_of(get(s, "predictions")),
        1e-8,
    );
}
