//! HuberPLS, KernelPLS, LocallyWeightedPLS, LSSVM, SBC, DomainInvariantPLS
//! and SPORT against the cases of PATworks' MATLAB tests
//! (`regressors_patworks.json`, written by
//! tools/extract_regressors_fixtures.py): the identities they assert
//! (HuberPLS with an infinite tuning constant, KernelPLS with a linear
//! kernel, LW-PLS with equal weights, di-PLS without penalty and SPORT with
//! one raw view are PLS; LS-SVM is the bordered kernel ridge system and its
//! closed-form leave-one-out residuals are refits), closed forms, bounds
//! and error identifiers, with PATworks' tolerances. The PLS of the
//! identities is the port's own (`Pls`, checked against PATworks
//! elsewhere), as PATworks' tests use its PLS. MultiBlockRegressor and
//! PredictionEnsemble are compositions in web/patworks.js and are checked
//! by tools/check_regressors.mjs.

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
use patworks_core::{Error, Mat, Pls};

fn load(path: &str) -> Value {
    let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get_ci(key).unwrap_or_else(|| panic!("missing {key}"))
}

fn opt<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.get_ci(key).filter(|x| !matches!(x, Value::Null))
}

fn mat(v: &Value) -> Mat {
    let (r, c, d) = v.as_rows().unwrap();
    Mat::new(r, c, d).unwrap()
}

fn vec_of(v: &Value) -> Vec<f64> {
    v.as_f64_vec().unwrap()
}

fn num(v: &Value) -> f64 {
    match v {
        Value::String(s) if s == "Infinity" => f64::INFINITY,
        other => other.as_f64().unwrap(),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    get(v, key).as_str().unwrap()
}

fn close(a: &[f64], b: &[f64], tol: f64, what: &str) {
    assert_eq!(a.len(), b.len(), "{what}: lengths");
    for (i, (x, y)) in a.iter().zip(b).enumerate() {
        assert!((x - y).abs() <= tol, "{what}[{i}]: {x} vs {y} (tol {tol})");
    }
}

fn cases<'a>(fixture: &'a Value, key: &str) -> &'a [Value] {
    get(fixture, key).as_array().unwrap()
}

fn fixture() -> Value {
    load("tests/fixtures/regressors_patworks.json")
}

fn huber_options(o: &Value) -> HuberPlsOptions {
    let mut out = HuberPlsOptions::default();
    if let Some(v) = opt(o, "components") {
        out.num_components = num(v) as usize;
    }
    if let Some(v) = opt(o, "scale") {
        out.scale = v.as_bool().unwrap();
    }
    if let Some(v) = opt(o, "tuningConstant") {
        out.tuning_constant = num(v);
    }
    if let Some(v) = opt(o, "maxIterations") {
        out.max_iterations = num(v) as usize;
    }
    out
}

fn kernel_options(o: &Value) -> KernelPlsOptions {
    let mut out = KernelPlsOptions::default();
    if let Some(v) = opt(o, "components") {
        out.num_components = num(v) as usize;
    }
    if let Some(v) = opt(o, "kernel") {
        out.kernel = KernelKind::parse(v.as_str().unwrap(), false).unwrap();
    }
    if let Some(v) = opt(o, "kernelScale") {
        out.kernel_scale = Some(num(v));
    }
    if let Some(v) = opt(o, "degree") {
        out.degree = num(v) as i32;
    }
    if let Some(v) = opt(o, "scale") {
        out.scale = v.as_bool().unwrap();
    }
    out
}

fn lw_options(o: &Value) -> LwPlsOptions {
    let mut out = LwPlsOptions::default();
    if let Some(v) = opt(o, "components") {
        out.num_components = num(v) as usize;
    }
    if let Some(v) = opt(o, "neighbors") {
        out.num_neighbors = num(v);
    }
    if let Some(v) = opt(o, "localization") {
        out.localization = num(v);
    }
    if let Some(v) = opt(o, "distanceSpace") {
        out.distance_space = if v.as_str() == Some("x") {
            DistanceSpace::X
        } else {
            DistanceSpace::Scores
        };
    }
    if let Some(v) = opt(o, "distance") {
        out.mahalanobis = v.as_str() == Some("mahalanobis");
    }
    if let Some(v) = opt(o, "scale") {
        out.scale = v.as_bool().unwrap();
    }
    out
}

fn lssvm_options(o: &Value) -> LssvmOptions {
    let mut out = LssvmOptions::default();
    if let Some(v) = opt(o, "gamma") {
        out.gamma = num(v);
    }
    if let Some(v) = opt(o, "kernel") {
        out.kernel = KernelKind::parse(v.as_str().unwrap(), true).unwrap();
    }
    if let Some(v) = opt(o, "kernelScale") {
        out.kernel_scale = Some(num(v));
    }
    if let Some(v) = opt(o, "degree") {
        out.degree = num(v) as i32;
    }
    if let Some(v) = opt(o, "coef0") {
        out.coef0 = num(v);
    }
    if let Some(v) = opt(o, "scale") {
        out.scale = v.as_bool().unwrap();
    }
    out
}

fn sbc_options(o: &Value) -> SbcOptions {
    let mut out = SbcOptions {
        analyte_spectrum: vec_of(get(o, "analyteSpectrum")),
        ..SbcOptions::default()
    };
    if let Some(v) = opt(o, "regularization") {
        out.regularization = num(v);
    }
    if let Some(v) = opt(o, "numNoiseComponents") {
        out.num_noise_components = num(v) as usize;
    }
    if let Some(v) = opt(o, "concentrationOffset") {
        out.concentration_offset = num(v);
    }
    out
}

fn pls_of(case: &Value, x: &Mat, y: &[f64]) -> Pls {
    let p = get(case, "pls");
    Pls::fit(
        x,
        y,
        num(get(p, "components")) as usize,
        opt(p, "scale").and_then(Value::as_bool).unwrap_or(false),
    )
    .unwrap()
}

fn r2(y: &[f64], f: &[f64]) -> f64 {
    let mean = y.iter().sum::<f64>() / y.len() as f64;
    let ss_res: f64 = y.iter().zip(f).map(|(a, b)| (a - b) * (a - b)).sum();
    let ss_tot: f64 = y.iter().map(|a| (a - mean) * (a - mean)).sum();
    1.0 - ss_res / ss_tot
}

#[test]
fn huber_pls_cases() {
    let fx = fixture();
    for case in cases(&fx, "huberPls") {
        let name = text(case, "name");
        let x = mat(get(case, "X"));
        let y = vec_of(get(case, "y"));
        let options = huber_options(get(case, "options"));
        let kind = text(case, "kind");
        if kind == "error" {
            let error = HuberPls::fit(&x, &y, &options).unwrap_err();
            assert_eq!(error.id, text(case, "error"), "{name}");
            continue;
        }
        if kind == "crossValidation" {
            continue; // a pipeline check: tools/check_regressors.mjs
        }
        let model = HuberPls::fit(&x, &y, &options).unwrap();
        let e = get(case, "expect");
        if let Some(c) = opt(e, "converged") {
            assert_eq!(model.converged, c.as_bool().unwrap(), "{name}: converged");
        }
        if opt(e, "weightsOnes").is_some() {
            assert!(
                model.training_weights.iter().all(|w| *w == 1.0),
                "{name}: weights"
            );
        }
        match kind {
            "equalsPls" => {
                assert_eq!(model.num_iterations, 1);
                let pls = Pls::fit(&x, &y, options.num_components, options.scale).unwrap();
                close(
                    &model.predict(&x).unwrap(),
                    &pls.predict(&x).unwrap(),
                    num(get(e, "predictTol")),
                    name,
                );
                close(&model.coef, &pls.coef, num(get(e, "coefTol")), name);
            }
            "weightedLeastSquares" => {
                // [intercept; coef] = (sqrt(w) .* [1 X]) \ (sqrt(w) .* y)
                let w: Vec<f64> = model.training_weights.iter().map(|v| v.sqrt()).collect();
                let mut columns = vec![w.clone()];
                for j in 0..x.cols {
                    columns.push((0..x.rows).map(|i| w[i] * x.get(i, j)).collect());
                }
                let qr = patworks_core::lstsq::Qr::new(&columns);
                let rhs: Vec<f64> = y.iter().zip(&w).map(|(a, b)| a * b).collect();
                let solution = qr.solve(&rhs);
                let mut ours = vec![model.intercept];
                ours.extend(&model.coef);
                close(&ours, &solution, num(get(e, "absTol")), name);
                let below = vec_of(get(e, "weightBelow"));
                assert!(
                    model.training_weights[below[0] as usize] < below[1],
                    "{name}: weight"
                );
                assert_eq!(model.transform(&x).unwrap().cols, 3);
            }
            "outlier" => {
                let below = vec_of(get(e, "weightBelow"));
                assert!(
                    model.training_weights[below[0] as usize] < below[1],
                    "{name}: weight"
                );
                let x_new = mat(get(case, "xNew"));
                let clean = vec_of(get(case, "clean"));
                let ordinary = Pls::fit(&x, &y, 1, false).unwrap();
                let dist = |f: &[f64]| {
                    f.iter()
                        .zip(&clean)
                        .map(|(a, b)| (a - b) * (a - b))
                        .sum::<f64>()
                        .sqrt()
                };
                let robust = model.predict(&x_new).unwrap();
                assert!(
                    dist(&robust) < num(get(e, "ratio")) * dist(&ordinary.predict(&x_new).unwrap()),
                    "{name}"
                );
                let one = model.predict(&x_new.select_rows(&[1])).unwrap();
                close(&one, &robust[1..2], num(get(e, "singleRowTol")), name);
            }
            "constant" => {
                assert_eq!(model.num_components_fitted, 0);
                close(&model.coef, &vec_of(get(e, "coef")), 0.0, name);
                let q = mat(get(case, "query"));
                close(
                    &model.predict(&q).unwrap(),
                    &[num(get(e, "prediction"))],
                    0.0,
                    name,
                );
            }
            "iterationLimit" => {
                assert_eq!(model.termination_reason, text(e, "reason"));
                assert!(model.weight_change > num(get(e, "weightChangeAbove")));
            }
            other => panic!("{name}: unknown kind {other}"),
        }
    }
}

#[test]
fn kernel_pls_cases() {
    let fx = fixture();
    for case in cases(&fx, "kernelPls") {
        let name = text(case, "name");
        let x = mat(get(case, "X"));
        let y = vec_of(get(case, "y"));
        match text(case, "kind") {
            "error" => {
                let error =
                    KernelPls::fit(&x, &y, &kernel_options(get(case, "options"))).unwrap_err();
                assert_eq!(error.id, text(case, "error"), "{name}");
            }
            "equalsPls" => {
                let model = KernelPls::fit(&x, &y, &kernel_options(get(case, "options"))).unwrap();
                let pls = pls_of(case, &x, &y);
                let tol = num(get(get(case, "expect"), "absTol"));
                let xn = mat(get(case, "Xnew"));
                close(
                    &model.predict(&xn).unwrap(),
                    &pls.predict(&xn).unwrap(),
                    tol,
                    name,
                );
                close(
                    &model.predict(&x).unwrap(),
                    &pls.predict(&x).unwrap(),
                    tol,
                    name,
                );
            }
            "orthonormal" => {
                let model = KernelPls::fit(&x, &y, &kernel_options(get(case, "options"))).unwrap();
                let e = get(case, "expect");
                let t = &model.x_scores;
                for a in 0..t.cols {
                    for b in 0..t.cols {
                        let g: f64 = (0..t.rows).map(|i| t.get(i, a) * t.get(i, b)).sum();
                        let want = if a == b { 1.0 } else { 0.0 };
                        assert!((g - want).abs() <= num(get(e, "gramTol")), "{name}: T'T");
                    }
                }
                close(
                    &model.transform(&x).unwrap().data,
                    &t.data,
                    num(get(e, "transformTol")),
                    name,
                );
                assert!(model.fitted_kernel_scale > 0.0);
            }
            "nonlinear" => {
                let models = get(case, "models");
                let score = |key: &str| {
                    let m = KernelPls::fit(&x, &y, &kernel_options(get(models, key))).unwrap();
                    r2(&y, &m.predict(&x).unwrap())
                };
                let e = get(case, "expect");
                let (linear, rbf, poly) = (score("linear"), score("rbf"), score("poly"));
                assert!(
                    rbf > linear + num(get(e, "rbfOverLinear")),
                    "{name}: {rbf} vs {linear}"
                );
                assert!(poly > num(get(e, "polyAbove")), "{name}: {poly}");
            }
            other => panic!("{name}: unknown kind {other}"),
        }
    }
}

#[test]
fn lw_pls_cases() {
    let fx = fixture();
    for case in cases(&fx, "lwPls") {
        let name = text(case, "name");
        let x = mat(get(case, "X"));
        let y = vec_of(get(case, "y"));
        let options = lw_options(get(case, "options"));
        match text(case, "kind") {
            "error" => {
                let error = LwPls::fit(&x, &y, &options).unwrap_err();
                assert_eq!(error.id, text(case, "error"), "{name}");
            }
            "equalsPls" => {
                let model = LwPls::fit(&x, &y, &options).unwrap();
                let pls = pls_of(case, &x, &y);
                let xn = mat(get(case, "Xnew"));
                close(
                    &model.predict(&xn).unwrap(),
                    &pls.predict(&xn).unwrap(),
                    num(get(get(case, "expect"), "absTol")),
                    name,
                );
            }
            "neighbors" => {
                let model = LwPls::fit(&x, &y, &options).unwrap();
                let xn = mat(get(case, "Xnew"));
                let d = model.predict_details(&xn).unwrap();
                let e = get(case, "expect");
                let k = num(get(e, "k")) as usize;
                for r in 0..xn.rows {
                    assert_eq!(d.neighbor_indices[r].len(), k);
                    assert_eq!(d.weights[r].iter().copied().fold(0.0, f64::max), 1.0);
                    assert!(d.effective_num_neighbors[r] <= num(get(e, "effectiveMax")));
                    assert_eq!(
                        d.num_components_used[r],
                        num(get(e, "componentsUsed")) as usize
                    );
                }
                let global = model.global_model.as_ref().unwrap();
                let scores = global.transform(&x).unwrap();
                let query = global.transform(&xn.select_rows(&[0])).unwrap();
                let dist: Vec<f64> = (0..x.rows)
                    .map(|i| {
                        (0..scores.cols)
                            .map(|a| (scores.get(i, a) - query.get(0, a)).powi(2))
                            .sum()
                    })
                    .collect();
                let nearest = (0..x.rows).fold(0, |b, i| if dist[i] < dist[b] { i } else { b });
                assert_eq!(d.neighbor_indices[0][0], nearest, "{name}");
            }
            "curved" => {
                let model = LwPls::fit(&x, &y, &options).unwrap();
                let pls = pls_of(case, &x, &y);
                let err = |f: Vec<f64>| {
                    f.iter()
                        .zip(&y)
                        .map(|(a, b)| (a - b) * (a - b))
                        .sum::<f64>()
                };
                assert!(
                    err(model.predict(&x).unwrap()) < err(pls.predict(&x).unwrap()),
                    "{name}"
                );
            }
            other => panic!("{name}: unknown kind {other}"),
        }
    }
}

#[test]
fn lssvm_cases() {
    let fx = fixture();
    for case in cases(&fx, "lssvm") {
        let name = text(case, "name");
        let x = mat(get(case, "X"));
        let y = vec_of(get(case, "y"));
        let options = lssvm_options(get(case, "options"));
        match text(case, "kind") {
            "error" => {
                let error = Lssvm::fit(&x, &y, &options).unwrap_err();
                assert_eq!(error.id, text(case, "error"), "{name}");
            }
            "featureMismatch" => {
                let model = Lssvm::fit(&x, &y, &options).unwrap();
                let narrow = Mat::new(
                    x.rows,
                    3,
                    (0..x.rows).flat_map(|i| x.row(i)[..3].to_vec()).collect(),
                )
                .unwrap();
                assert_eq!(model.predict(&narrow).unwrap_err().id, text(case, "error"));
            }
            "kernelRidge" => {
                let model = Lssvm::fit(&x, &y, &options).unwrap();
                let e = get(case, "expect");
                let tol = num(get(e, "absTol"));
                if let Some(s) = opt(e, "solver") {
                    assert_eq!(model.solver, s.as_str().unwrap(), "{name}");
                }
                close(&[model.bias], &[num(get(e, "bias"))], tol, name);
                close(&model.alpha, &vec_of(get(e, "alpha")), tol, name);
                if let Some(q) = opt(e, "queryPredictions") {
                    let query = mat(get(case, "query"));
                    close(&model.predict(&query).unwrap(), &vec_of(q), tol, name);
                    close(&[model.alpha.iter().sum::<f64>()], &[0.0], tol, name);
                }
            }
            "looRefits" => {
                let model = Lssvm::fit(&x, &y, &options).unwrap();
                let tol = num(get(get(case, "expect"), "absTol"));
                let mut explicit = Vec::new();
                for i in 0..x.rows {
                    let keep: Vec<usize> = (0..x.rows).filter(|r| *r != i).collect();
                    let yk: Vec<f64> = keep.iter().map(|r| y[*r]).collect();
                    let refit = Lssvm::fit(&x.select_rows(&keep), &yk, &options).unwrap();
                    explicit.push(y[i] - refit.predict(&x.select_rows(&[i])).unwrap()[0]);
                }
                close(&model.loo_residuals, &explicit, tol, name);
                let rmse = (explicit.iter().map(|r| r * r).sum::<f64>() / x.rows as f64).sqrt();
                close(&[model.rmse_loo], &[rmse], tol, name);
            }
            "linearCoef" => {
                let model = Lssvm::fit(&x, &y, &options).unwrap();
                let coef = model.coef.clone().unwrap();
                assert_eq!(coef.len(), 3);
                let manual: Vec<f64> = (0..x.rows)
                    .map(|i| {
                        x.row(i).iter().zip(&coef).map(|(a, b)| a * b).sum::<f64>()
                            + model.intercept.unwrap()
                    })
                    .collect();
                close(
                    &model.predict(&x).unwrap(),
                    &manual,
                    num(get(get(case, "expect"), "absTol")),
                    name,
                );
            }
            other => panic!("{name}: unknown kind {other}"),
        }
    }
}

#[test]
fn sbc_cases() {
    let fx = fixture();
    for case in cases(&fx, "sbc") {
        let name = text(case, "name");
        let x = mat(get(case, "X"));
        let options = sbc_options(get(case, "options"));
        if text(case, "kind") == "error" {
            assert_eq!(
                Sbc::fit(&x, &options).unwrap_err().id,
                text(case, "error"),
                "{name}"
            );
            continue;
        }
        let model = Sbc::fit(&x, &options).unwrap();
        let e = get(case, "expect");
        close(
            &model.coef,
            &vec_of(get(e, "coef")),
            num(get(e, "absTol")),
            name,
        );
        if let Some(u) = opt(e, "unitResponse") {
            close(
                &[model.unit_response],
                &[num(u)],
                num(get(e, "unitTol")),
                name,
            );
        }
        if opt(e, "sensitivity").is_some() {
            let norm = model.coef.iter().map(|v| v * v).sum::<f64>().sqrt();
            close(&[model.sensitivity], &[1.0 / norm], 1e-12, name);
        }
        if let Some(p) = opt(e, "predictions") {
            close(
                &model.predict(&mat(get(case, "query"))).unwrap(),
                &vec_of(p),
                num(get(e, "absTol")),
                name,
            );
        }
    }
}

#[test]
fn di_pls_cases() {
    let fx = fixture();
    for case in cases(&fx, "diPls") {
        let name = text(case, "name");
        let x = mat(get(case, "X"));
        let y = vec_of(get(case, "y"));
        let z = mat(get(case, "target"));
        let o = opt(case, "options");
        let components = o
            .and_then(|o| opt(o, "components"))
            .map_or(2, |v| num(v) as usize);
        let gamma = o.and_then(|o| opt(o, "regularization")).map_or(1.0, num);
        match text(case, "kind") {
            "error" => {
                assert_eq!(
                    DiPls::fit(&x, &y, &z, components, gamma).unwrap_err().id,
                    text(case, "error"),
                    "{name}"
                );
            }
            "closedForm" => {
                let m = DiPls::fit(&x, &y, &z, components, gamma).unwrap();
                let e = get(case, "expect");
                let tol = num(get(e, "absTol"));
                close(&m.coef, &vec_of(get(e, "coef")), tol, name);
                close(
                    &m.source_score_variance,
                    &vec_of(get(e, "sourceScoreVariance")),
                    tol,
                    name,
                );
                close(
                    &m.target_score_variance,
                    &vec_of(get(e, "targetScoreVariance")),
                    tol,
                    name,
                );
            }
            "zeroPenalty" => {
                let m = DiPls::fit(&x, &y, &z, components, gamma).unwrap();
                let pls = pls_of(case, &x, &y);
                let tol = num(get(get(case, "expect"), "absTol"));
                close(&m.coef, &pls.coef, tol, name);
                close(
                    &m.predict(&x, false).unwrap(),
                    &pls.predict(&x).unwrap(),
                    tol,
                    name,
                );
                let (zm, xm) = (z.column_means(), x.column_means());
                let mut moved = z.clone();
                for i in 0..z.rows {
                    for j in 0..z.cols {
                        moved.data[i * z.cols + j] = z.get(i, j) - zm[j] + xm[j];
                    }
                }
                close(
                    &m.predict(&z, true).unwrap(),
                    &pls.predict(&moved).unwrap(),
                    tol,
                    name,
                );
            }
            "wide" => {
                let q = mat(get(case, "q")); // 120 x 5
                let qt_rows = |a: &Mat| {
                    let mut out = Mat::zeros(a.rows, q.rows);
                    for i in 0..a.rows {
                        for r in 0..q.rows {
                            out.data[i * q.rows + r] =
                                (0..q.cols).map(|c| a.get(i, c) * q.get(r, c)).sum();
                        }
                    }
                    out
                };
                let narrow = DiPls::fit(&x, &y, &z, components, gamma).unwrap();
                let wide = DiPls::fit(&qt_rows(&x), &y, &qt_rows(&z), components, gamma).unwrap();
                let tol = num(get(get(case, "expect"), "absTol"));
                close(
                    &wide.predict(&qt_rows(&z), true).unwrap(),
                    &narrow.predict(&z, true).unwrap(),
                    tol,
                    name,
                );
                let back: Vec<f64> = (0..q.cols)
                    .map(|c| (0..q.rows).map(|r| wide.coef[r] * q.get(r, c)).sum())
                    .collect();
                close(&back, &narrow.coef, tol, name);
            }
            "heldOut" => {
                let m = DiPls::fit(&x, &y, &z, components, gamma).unwrap();
                let e = get(case, "expect");
                let p = m.predict(&mat(get(case, "rows")), true).unwrap();
                close(&[p[0]], &[p[2]], num(get(e, "absTol")), name);
                close(
                    &m.target_mean,
                    &vec_of(get(e, "targetMean")),
                    num(get(e, "meanTol")),
                    name,
                );
                let at_mean = m
                    .predict(&Mat::new(1, z.cols, m.target_mean.clone()).unwrap(), true)
                    .unwrap();
                close(
                    &at_mean,
                    &[num(get(e, "yMean"))],
                    num(get(e, "absTol")),
                    name,
                );
            }
            "prefix" => {
                // StandardScaler fitted on the source, applied to both (the API's composition).
                let steps = Preprocessing::from_json(get(case, "steps")).unwrap();
                let (fitted, xs) = steps.fit_transform(&x, None).unwrap();
                let zs = fitted.transform(&z).unwrap();
                let m = DiPls::fit(&xs, &y, &zs, components, gamma).unwrap();
                assert!(m.predict(&zs, true).unwrap().iter().all(|v| v.is_finite()));
            }
            "shift" => {
                let plain = DiPls::fit(&x, &y, &z, 1, 0.0).unwrap();
                let adapted = DiPls::fit(&x, &y, &z, 1, 100.0).unwrap();
                let gap =
                    |m: &DiPls| (m.target_score_variance[0] - m.source_score_variance[0]).abs();
                assert!(gap(&adapted) < gap(&plain), "{name}");
                let flat = mat(get(case, "flat"));
                let est = DiPls::fit(&x, &y, &flat, 2, 1.0).unwrap();
                assert_eq!(est.target_score_variance, vec![0.0, 0.0]);
                let e = get(case, "expect");
                let want = vec![num(get(e, "yMean")); flat.rows];
                close(
                    &est.predict(&flat, true).unwrap(),
                    &want,
                    num(get(e, "absTol")),
                    name,
                );
            }
            "constant" => {
                let c = num(get(case, "constant"));
                let m = DiPls::fit(&x, &vec![c; y.len()], &z, components, gamma).unwrap();
                assert_eq!(m.num_components_fitted, 0);
                close(&m.predict(&z, true).unwrap(), &vec![c; z.rows], 0.0, name);
            }
            other => panic!("{name}: unknown kind {other}"),
        }
    }
}

fn views_of(case: &Value) -> Vec<Option<Preprocessing>> {
    get(case, "views")
        .as_array()
        .unwrap()
        .iter()
        .map(|v| match v {
            Value::Null => None,
            other => Some(Preprocessing::from_json(other).unwrap()),
        })
        .collect()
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
fn sport_cases() {
    let fx = fixture();
    for case in cases(&fx, "sport") {
        let name = text(case, "name");
        let x = mat(get(case, "X"));
        let y = vec_of(get(case, "y"));
        let views = views_of(case);
        let counts: Vec<usize> = vec_of(get(case, "components"))
            .iter()
            .map(|c| *c as usize)
            .collect();
        let kind = text(case, "kind");
        if kind == "error" {
            assert_eq!(
                Viewed::fit(&x, &y, &views, &counts).err().unwrap().id,
                text(case, "error"),
                "{name}"
            );
            continue;
        }
        if kind == "crossValidation" {
            continue; // tools/check_regressors.mjs
        }
        let xn = mat(get(case, "Xnew"));
        if kind == "constant" {
            let c = num(get(case, "constant"));
            let m = Viewed::fit(&x, &vec![c; y.len()], &views, &counts).unwrap();
            assert!(m.model.num_components_fitted().iter().all(|k| *k == 0));
            close(&m.predict(&xn).unwrap().0, &vec![c; xn.rows], 0.0, name);
            continue;
        }
        let model = Viewed::fit(&x, &y, &views, &counts).unwrap();
        let (pred, parts) = model.predict(&xn).unwrap();
        let e = get(case, "expect");
        if let Some(f) = opt(e, "fitted") {
            let want: Vec<usize> = vec_of(f).iter().map(|v| *v as usize).collect();
            assert_eq!(model.model.num_components_fitted(), want, "{name}");
        }
        if let Some(z) = opt(e, "zeroPart") {
            let k = num(z) as usize;
            assert!(
                (0..xn.rows).all(|i| parts.get(i, k) == 0.0),
                "{name}: zero part"
            );
        }
        match kind {
            "equalsPls" => {
                let pls = pls_of(case, &x, &y);
                close(
                    &pred,
                    &pls.predict(&xn).unwrap(),
                    num(get(e, "absTol")),
                    name,
                );
                if let Some(t) = opt(e, "partTol") {
                    let sum: Vec<f64> = (0..xn.rows)
                        .map(|i| model.model.y_mean + parts.row(i).iter().sum::<f64>())
                        .collect();
                    close(&pred, &sum, num(t), name);
                }
            }
            "parts" => {
                let tol = num(get(e, "absTol"));
                close(&pred, &vec_of(get(e, "predictions")), tol, name);
                if let Some(p) = opt(e, "parts") {
                    close(&parts.data, &mat(p).data, tol, name);
                    let r = num(get(e, "singleRow")) as usize;
                    let one = model.predict(&xn.select_rows(&[r])).unwrap().0;
                    close(&one, &pred[r..r + 1], num(get(e, "singleTol")), name);
                    let views: Vec<_> = model.model.views.iter().flatten().collect();
                    let product: f64 = (0..x.rows)
                        .map(|i| {
                            views[0].model.x_scores.get(i, 0) * views[1].model.x_scores.get(i, 0)
                        })
                        .sum();
                    assert!(
                        product.abs() < num(get(e, "scoreProduct")),
                        "{name}: {product}"
                    );
                }
            }
            "interceptOnly" => {
                close(
                    &pred,
                    &vec![num(get(e, "yMean")); xn.rows],
                    num(get(e, "absTol")),
                    name,
                );
            }
            other => panic!("{name}: unknown kind {other}"),
        }
    }
}
