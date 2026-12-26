//! Robust PLS (RSIMPLS), with its part of sampleDiagnostics and of
//! latentDiagnostics, against
//!
//! - an independent version of the whole algorithm in NumPy with the same
//!   random subsets (`robust_pls_reference.json`,
//!   tools/make_robust_reference.py): 16 fits, on beer as it is, with wrong
//!   reference values, with a band planted in the spectra and with both, on
//!   80 samples of two responses and on 1600 rows. The same samples in the
//!   regression and outside, and numbers within 1e-9 of the largest (observed
//!   5e-13);
//! - what PATworks' own tests state, and what they ask of normal numbers, as
//!   for robust PCA;
//! - what must hold whatever the numbers are: PLS at `alpha = 1`, and shifted,
//!   turned, rescaled and reordered data.

use super::{
    data as spectra_of, distance, matrix, moved, norm, of_mask, places, plus, relative, rows,
    scaled, stacked, times, typical, Normal,
};
use crate::common::{assert_close, flat, load, load_beer, max_abs_diff, transpose};
use patworks_core::pls::Pls;
use patworks_core::robust::rsimpls::{archetype, Archetype, SampleTable, Termination};
use patworks_core::robust::{RobustPca, RobustPls, RobustPlsOptions};
use patworks_core::specfun::chi2_quantile;
use patworks_core::svd::svd_econ;
use patworks_core::Mat;
use serde_json::Value;

fn column(values: Vec<f64>) -> Mat {
    Mat {
        rows: values.len(),
        cols: 1,
        data: values,
    }
}

fn with(num_components: usize, seed: u32) -> RobustPlsOptions {
    RobustPlsOptions {
        num_components,
        seed,
        ..RobustPlsOptions::default()
    }
}

fn all_kept(num_components: usize) -> RobustPlsOptions {
    RobustPlsOptions {
        alpha: 1.0,
        ..with(num_components, 0)
    }
}

/// Options by the names of the reference, or by those of the fixture of
/// PATworks' tests.
fn options(value: &Value) -> RobustPlsOptions {
    let defaults = RobustPlsOptions::default();
    let whole = |names: [&str; 2]| {
        let found = names.iter().find_map(|name| value[*name].as_u64());
        found.map(|v| v as usize)
    };
    let part = |name: &str, default: f64| value[name].as_f64().unwrap_or(default);
    RobustPlsOptions {
        num_components: whole(["a", "numComponents"]).unwrap_or(defaults.num_components),
        robust_components: whole(["robust", "robustComponents"]),
        alpha: part("alpha", defaults.alpha),
        confidence: part("confidence", defaults.confidence),
        num_trials: whole(["trials", "numTrials"]).unwrap_or(defaults.num_trials),
        seed: whole(["seed", "seed"]).unwrap_or(0) as u32,
    }
}

/// Calibration spectra and references, then fresh ones, of a data set of the
/// reference.
fn data(fixture: &Value, name: &str) -> (Mat, Mat, Mat, Mat) {
    let small = &fixture["data"][name];
    if small.is_object() {
        let [x, y, fresh, fresh_y] = ["X", "Y", "fresh", "freshY"].map(|part| matrix(&small[part]));
        return (x, y, fresh, fresh_y);
    }
    let banded = name == "beer with a band" || name == "beer with both";
    let (x, fresh) = spectra_of(fixture, if banded { "beer with a band" } else { "beer" });
    let beer = load_beer();
    let [mut y, fresh_y] = ["calibration", "test"].map(|role| flat(&beer[role]["y"]));
    if name == "beer with wrong values" || name == "beer with both" {
        let values = flat(&fixture["wrong"]["values"]);
        for (i, v) in places(&fixture["wrong"]["rows"]).iter().zip(values) {
            y[*i] = v;
        }
    }
    (x, column(y), fresh, column(fresh_y))
}

fn outside(inliers: &[bool]) -> Vec<usize> {
    of_mask(&inliers.iter().map(|i| !i).collect::<Vec<_>>())
}

/// Every 40th row where the reference keeps only those.
fn thinned(m: &Mat, expected: &Value) -> Vec<f64> {
    let kept = expected.as_array().unwrap().len();
    let step = m.rows.div_ceil(kept);
    let some: Vec<usize> = (0..m.rows).step_by(step).collect();
    m.select_rows(&some).data
}

#[test]
fn the_independent_version_gives_the_same() {
    let fixture = load("robust_pls_reference.json");
    let mut worst = 0.0f64;
    for case in fixture["cases"].as_array().unwrap() {
        let name = format!("{} {}", case["data"], case["options"]);
        let (x, y, fresh, fresh_y) = data(&fixture, case["data"].as_str().unwrap());
        let model = RobustPls::fit(&x, &y, &options(&case["options"])).unwrap();
        let route = model
            .route
            .map_or("classical".to_string(), |r| format!("robpca-{}", r.name()));
        assert_eq!(route, case["route"].as_str().unwrap(), "{name}");
        for (what, own) in [
            ("rank", model.rank),
            ("jointRank", model.joint_rank),
            ("jointH", model.joint_subset_size),
            ("h", model.subset_size),
            ("robustComponents", model.robust_components),
        ] {
            assert_eq!(own as u64, case[what].as_u64().unwrap(), "{name}: {what}");
        }
        assert_eq!(of_mask(&model.weights), places(&case["kept"]), "{name}");
        assert_eq!(outside(&model.inliers), places(&case["outliers"]), "{name}");
        let some = places(&case["variables"]);
        let center = some.iter().map(|&j| model.x_mean[j]).collect();
        let part = |m: &Mat| m.select_rows(&some).data;
        let mut compare = |what: &str, actual: Vec<f64>, expected: &Value| {
            let off = relative(&actual, &flat(expected));
            println!("{name} {what}: {off:.1e}");
            worst = worst.max(off);
        };
        let limits = [
            model.score_cutoff,
            model.orthogonal_cutoff,
            model.response_cutoff,
        ];
        compare("limits", limits.to_vec(), &case["limits"]);
        compare("center", center, &case["center"]);
        compare("coef", part(&model.coefficients), &case["coef"]);
        compare("rotations", part(&model.rotations), &case["rotations"]);
        compare("loadings", part(&model.loadings), &case["loadings"]);
        compare("offset", model.y_mean.clone(), &case["offset"]);
        compare("intercept", model.intercept.clone(), &case["intercept"]);
        // The centre of the scores is 0 but for rounding where nothing is
        // trimmed: it is measured on the scale of the scores.
        let spread = flat(&case["scoreCovariance"]);
        let sd = (0..model.num_components()).map(|k| spread[k * model.num_components() + k].sqrt());
        let sd: Vec<f64> = sd.collect();
        let expected = [flat(&case["scoreCenter"]), sd.clone()].concat();
        let center = [model.score_center.clone(), sd].concat();
        compare("score center", center, &Value::from(expected));
        let spread = model.score_covariance.data.clone();
        compare("score covariance", spread, &case["scoreCovariance"]);
        let spread = model.residual_covariance.data.clone();
        compare("residual covariance", spread, &case["residualCovariance"]);
        for (which, x, y) in [("own", &x, &y), ("fresh", &fresh, &fresh_y)] {
            let expected = &case[which];
            let d = model.diagnostics(x, Some(y)).unwrap();
            let response = d.response.unwrap();
            for (what, actual) in [
                ("scores", d.scores),
                ("predicted", d.predictions),
                ("sd", column(d.score_distance)),
                ("od", column(d.orthogonal_distance)),
                ("rd", column(response.distance)),
            ] {
                compare(
                    &format!("{which} {what}"),
                    thinned(&actual, &expected[what]),
                    &expected[what],
                );
            }
            if which == "own" {
                assert_eq!(response.inliers, model.inliers, "{name}");
                assert_eq!(
                    thinned(&model.scores, &expected["scores"]).len(),
                    flat(&expected["scores"]).len()
                );
            }
        }
        // sampleDiagnostics at another level.
        let map = &case["map"];
        let table = model
            .sample_diagnostics(
                &x,
                &y,
                &fresh,
                &fresh_y,
                0,
                map["confidence"].as_f64().unwrap(),
            )
            .unwrap();
        let limits = [
            table.score_cutoff,
            table.orthogonal_cutoff,
            table.standardized_residual_cutoff,
        ];
        compare("limits of the map", limits.to_vec(), &map["limits"]);
        let expected = map["rows"].as_array().unwrap();
        let step = (x.rows).div_ceil(expected.len() - fresh.rows);
        let listed = (0..x.rows).step_by(step).chain(x.rows..x.rows + fresh.rows);
        for (row, expected) in listed.map(|i| &table.rows[i]).zip(expected) {
            assert_eq!(
                row.archetype.name(),
                expected[3].as_str().unwrap(),
                "{name}"
            );
        }
        let listed = (0..x.rows).step_by(step).chain(x.rows..x.rows + fresh.rows);
        let picked: Vec<_> = listed.map(|i| table.rows[i].clone()).collect();
        for (at, own) in [
            picked.iter().map(|r| r.reduced_t2).collect::<Vec<_>>(),
            picked.iter().map(|r| r.reduced_q).collect(),
            picked.iter().map(|r| r.standardized_residual).collect(),
        ]
        .into_iter()
        .enumerate()
        {
            let expected: Vec<f64> = expected.iter().map(|r| r[at].as_f64().unwrap()).collect();
            compare("the map", own, &Value::from(expected));
        }
        // latentDiagnostics.
        let path = model.latent_diagnostics(&x, &[&fresh], None, 0.95).unwrap();
        assert_eq!((path.kind, path.component_label), ("robust-pls", "LV"));
        assert_eq!(path.components.len(), model.num_components());
        for (which, cohort) in [("own", &path.calibration), ("fresh", &path.others[0])] {
            let expected = &case["path"][which];
            compare(
                &format!("{which} q"),
                thinned(&cohort.q, &expected["q"]),
                &expected["q"],
            );
            compare(
                &format!("{which} t2"),
                thinned(&cohort.t2, &expected["t2"]),
                &expected["t2"],
            );
        }
        compare(
            "q limits",
            path.q_limit.clone(),
            &case["path"]["own"]["qLimit"],
        );
        compare(
            "t2 limits",
            path.t2_limit.clone(),
            &case["path"]["own"]["t2Limit"],
        );
        // scikit-learn's PLS, where nothing is trimmed.
        if case["byNipals"].is_array() {
            let predicted = model.predict(&fresh).unwrap().data;
            compare("as NIPALS", predicted, &case["byNipals"]);
        }
    }
    println!("worst {worst:.1e}");
    assert!(worst < 1e-9, "{worst:e}");
}

#[test]
fn the_fits_of_patworks_tests() {
    let fixture = load("robust_patworks.json");
    for case in fixture["regressions"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, y) = (matrix(&case["X"]), matrix(&case["Y"]));
        let fitted = RobustPls::fit(&x, &y, &options(&case["options"]));
        if let Some(id) = case["error"].as_str() {
            assert_eq!(fitted.unwrap_err().id, id, "{name}");
            continue;
        }
        let model = fitted.unwrap();
        let expect = &case["expect"];
        let tol = expect["tol"].as_f64();
        if expect["coef"].is_array() {
            let coef = &model.coefficients.data;
            assert_close(name, coef, &flat(&expect["coef"]), tol.unwrap(), 0.0);
            assert_close(
                name,
                &model.intercept,
                &flat(&expect["intercept"]),
                tol.unwrap(),
                0.0,
            );
        }
        if expect["outliers"].is_array() {
            assert_eq!(
                outside(&model.inliers),
                places(&expect["outliers"]),
                "{name}"
            );
        }
        if expect["predictions"].is_array() {
            let queries = matrix(&expect["queries"]);
            let predicted = model.predict(&queries).unwrap().data;
            assert_close(
                name,
                &predicted,
                &flat(&expect["predictions"]),
                tol.unwrap(),
                0.0,
            );
            // The scores and the reconstruction by their definitions.
            let scores = model.transform(&queries).unwrap();
            let minus: Vec<f64> = model.x_mean.iter().map(|m| -m).collect();
            let by_hand = times(&moved(queries.clone(), &minus), &model.rotations);
            assert_close(name, &scores.data, &by_hand.data, 1e-11, 0.0);
            let back = moved(times(&scores, &transpose(&model.loadings)), &model.x_mean);
            let own = model.inverse_transform(&scores).unwrap();
            assert_close(name, &own.data, &back.data, 1e-11, 0.0);
        }
        let own = model.diagnostics(&x, Some(&y)).unwrap();
        let response = own.response.as_ref().unwrap();
        let rest: Vec<f64> = y
            .data
            .iter()
            .zip(&own.predictions.data)
            .map(|(y, p)| y - p)
            .collect();
        assert_close(name, &response.residuals.data, &rest, 1e-12, 0.0);
        if let Some(tol) = expect["distanceTol"].as_f64() {
            let sd = model.residual_covariance.data[0].sqrt();
            let expected: Vec<f64> = rest.iter().map(|r| r.abs() / sd).collect();
            assert_close(name, &response.distance, &expected, tol, 0.0);
        }
        if let Some(divisor) = expect["divisor"].as_f64() {
            let expected = rest.iter().map(|r| r * r).sum::<f64>() / divisor;
            let off = model.residual_covariance.data[0] / expected - 1.0;
            assert!(off.abs() < 1e-10, "{name}: {off:e}");
        }
        if let Some(error) = expect["novelError"].as_f64() {
            assert_close(name, &own.predictions.data, &y.data, 1e-11, 0.0);
            assert!(response.distance.iter().all(|d| *d == 0.0), "{name}");
            let novel = model
                .diagnostics(&x, Some(&plus(y.clone(), error)))
                .unwrap();
            let distance = novel.response.unwrap().distance;
            assert!(distance.iter().all(|d| *d == f64::INFINITY), "{name}");
        }
        if let Some(fitted) = expect["fitted"].as_u64() {
            assert_eq!(model.num_components() as u64, fitted, "{name}");
            assert_eq!(model.options.num_components, 2, "{name}");
            assert_eq!(
                model.termination.name(),
                expect["termination"].as_str().unwrap()
            );
            assert_close(name, &own.predictions.data, &y.data, 1e-11, 0.0);
            assert_eq!(model.transform(&x).unwrap().cols as u64, fitted);
            // latentDiagnostics names the component that is not there.
            let path = model
                .latent_diagnostics(&x, &[], Some(&[1, 2]), 0.95)
                .unwrap();
            assert_eq!(path.valid_components, [true, false]);
            assert!(path.invalid_reasons[1].contains("exceeds"), "{name}");
            let path = model.latent_diagnostics(&x, &[], None, 0.95).unwrap();
            assert_eq!(path.components, [1]);
        }
        if expect["companion"].is_object() {
            let queries = matrix(&expect["companion"]["queries"]);
            let mut observed = model.predict(&queries).unwrap();
            let errors = flat(&expect["companion"]["errors"]);
            observed
                .data
                .iter_mut()
                .zip(&errors)
                .for_each(|(v, e)| *v += e);
            let judge = |x: &Mat, y: &Mat| model.diagnostics(x, Some(y)).unwrap().response.unwrap();
            let alone = judge(&rows(&queries, 0, 1), &rows(&observed, 0, 1));
            let together = judge(&queries, &observed);
            assert_eq!(alone.distance[0], f64::INFINITY, "{name}");
            assert_eq!(together.distance[0], alone.distance[0], "{name}");
            assert_eq!(together.inliers[0], alone.inliers[0], "{name}");
        }
        if expect["path"].is_object() {
            let queries = matrix(&expect["path"]["queries"]);
            let of = |name: &str| expect["path"][name].as_f64().unwrap();
            let d = model.diagnostics(&queries, None).unwrap();
            let path = model
                .latent_diagnostics(&x, &[&queries], None, 0.95)
                .unwrap();
            let new = &path.others[0];
            let variance = model.score_covariance.data[0];
            let first = d.scores.column(0);
            let first: Vec<f64> = first
                .iter()
                .map(|t| (t - model.score_center[0]).powi(2) / variance)
                .collect();
            let square = |v: &[f64]| v.iter().map(|v| v * v).collect::<Vec<_>>();
            assert_close(name, &new.t2.column(0), &first, 2e-10, 0.0);
            assert_close(
                name,
                &new.t2.column(1),
                &square(&d.score_distance),
                of("t2Tol"),
                0.0,
            );
            assert_close(
                name,
                &new.q.column(1),
                &square(&d.orthogonal_distance),
                of("qTol"),
                0.0,
            );
            assert!(new.t2_increment.data.iter().all(|v| *v >= -1e-12), "{name}");
        }
    }
    let map = &fixture["places"];
    let limits = flat(&map["limits"]);
    for row in map["rows"].as_array().unwrap() {
        let value = |at: usize| row[at].as_f64().unwrap_or(f64::NAN);
        let found = archetype(
            value(0),
            value(1),
            value(2),
            [limits[0], limits[1], limits[2]],
        );
        assert_eq!(found.name(), row[3].as_str().unwrap());
    }
}

/// RobustPCA in latentDiagnostics, as NativeLatentDiagnosticsTest asks: with
/// all components Q and T² are the squares of its two distances.
#[test]
fn robust_pca_along_its_components() {
    let fixture = load("robust_patworks.json");
    let case = fixture["regressions"].as_array().unwrap();
    let case = case
        .iter()
        .find(|c| c["expect"]["path"].is_object())
        .unwrap();
    let (x, queries) = (
        matrix(&case["X"]),
        matrix(&case["expect"]["path"]["queries"]),
    );
    let options = patworks_core::robust::RobustPcaOptions {
        num_trials: 30,
        ..super::with(2, 17)
    };
    let model = RobustPca::fit(&x, &options).unwrap();
    let path = model
        .latent_diagnostics(&x, &[&queries], None, 0.95)
        .unwrap();
    assert_eq!((path.kind, path.component_label), ("robust-pca", "PC"));
    assert_eq!(path.components, [1, 2]);
    let d = model.diagnostics(&queries).unwrap();
    let square = |v: &[f64]| v.iter().map(|v| v * v).collect::<Vec<_>>();
    let new = &path.others[0];
    assert_close(
        "Q",
        &new.q.column(1),
        &square(&d.orthogonal_distance),
        2e-10,
        0.0,
    );
    assert_close(
        "T2",
        &new.t2.column(1),
        &square(&d.score_distance),
        2e-10,
        0.0,
    );
}

fn linear(x: &Mat, slopes: &[f64], offset: f64) -> Vec<f64> {
    (0..x.rows)
        .map(|i| offset + x.row(i).iter().zip(slopes).map(|(v, b)| v * b).sum::<f64>())
        .collect()
}

fn with_noise(mut y: Vec<f64>, sd: f64, normal: &mut Normal) -> Mat {
    let noise = normal.matrix(y.len(), 1);
    y.iter_mut()
        .zip(&noise.data)
        .for_each(|(v, e)| *v += sd * e);
    column(y)
}

/// plsResistsBadLeverageAndResponseContamination.
#[test]
fn bad_leverage_does_not_turn_the_fit() {
    for seed in [92, 1, 2, 3] {
        let mut normal = Normal::new(seed);
        let clean = normal.matrix(80, 2);
        let y_clean = with_noise(linear(&clean, &[3.0, -2.0], 2.0), 0.03, &mut normal);
        let bad = plus(normal.matrix(14, 2), 8.0);
        let y_bad = plus(scaled(normal.matrix(14, 1), &[2.0]), -100.0);
        let (x, y) = (stacked(&clean, &bad), stacked(&y_clean, &y_bad));
        let fresh = normal.matrix(30, 2);
        let truth = linear(&fresh, &[3.0, -2.0], 2.0);
        let options = RobustPlsOptions {
            num_trials: 100,
            ..with(2, 0)
        };
        let robust = RobustPls::fit(&x, &y, &options).unwrap();
        let classical = RobustPls::fit(&x, &y, &all_kept(2)).unwrap();
        let error = |m: &RobustPls| distance(&m.predict(&fresh).unwrap().data, &truth);
        assert!(error(&robust) < 0.25 * error(&classical), "{seed}");
        assert!(robust.weights[80..].iter().filter(|w| **w).count() <= 2);
        assert!(!robust.inliers[80..].iter().any(|i| *i), "{seed}");
    }
}

/// plsResponseLimitHoldsItsLevelOnCleanData.
#[test]
fn the_response_limit_holds_its_level() {
    let mut normal = Normal::new(2027);
    let x = normal.matrix(3000, 4);
    let y = with_noise(linear(&x, &[1.0, -0.5, 0.3, 0.0], 0.0), 1.0, &mut normal);
    let options = RobustPlsOptions {
        num_trials: 50,
        ..with(2, 1)
    };
    let model = RobustPls::fit(&x, &y, &options).unwrap();
    let beyond = model
        .response_distance
        .iter()
        .filter(|d| **d > model.response_cutoff);
    let rate = beyond.count() as f64 / 3000.0;
    println!("{rate}");
    assert!(rate > 0.016 && rate < 0.034, "{rate}");
}

/// plsIllConditionedRankAFlagsAnOffSpanRow.
#[test]
fn a_row_off_an_ill_conditioned_span_is_seen() {
    for seed in 1..=5 {
        let mut normal = Normal::new(950 + seed);
        let scores = scaled(normal.matrix(40, 2), &[1.0, 1e-5]);
        let x = plus(times(&scores, &normal.matrix(2, 6)), 3.0);
        let y = with_noise(linear(&scores, &[1.0, 3e4], 0.0), 0.01, &mut normal);
        let model = RobustPls::fit(&x, &y, &all_kept(2)).unwrap();
        assert_eq!(model.num_components(), 2, "{seed}");
        assert_eq!(model.span.as_ref().unwrap().basis.cols, 2, "{seed}");
        let mean: Vec<f64> = x.column_means().iter().map(|m| -m).collect();
        let v = svd_econ(&moved(x.clone(), &mean)).v;
        let size = typical(&x);
        let new = |third: f64| -> Vec<f64> {
            (0..6)
                .map(|j| model.x_mean[j] + size * (v.get(j, 1) + third * v.get(j, 2)))
                .collect()
        };
        let fresh = Mat {
            rows: 2,
            cols: 6,
            data: [new(0.0), new(1e-3)].concat(),
        };
        let fresh_y = model.predict(&fresh).unwrap();
        let d = model.diagnostics(&fresh, Some(&fresh_y)).unwrap();
        assert!(d.orthogonal_distance[0] < 1e-9 * size, "{seed}");
        let off = d.orthogonal_distance[1] / (1e-3 * size) - 1.0;
        assert!(off.abs() < 1e-6, "{seed}: {off:e}");
        let table = model
            .sample_diagnostics(&x, &y, &fresh, &fresh_y, 0, 0.975)
            .unwrap();
        assert_eq!(table.orthogonal_cutoff, 0.0);
        assert!(
            table.rows[..41].iter().all(|r| r.reduced_q == 0.0),
            "{seed}"
        );
        assert!(table.rows[41].reduced_q > 1.0, "{seed}");
    }
}

/// plsSpanComesFromTheRowsTheRobustFitKeeps.
#[test]
fn the_span_is_that_of_the_rows_the_fit_keeps() {
    for seed in 1..=3 {
        let mut normal = Normal::new(990 + seed);
        let q = normal.rotation(6);
        let scores = scaled(normal.matrix(40, 2), &[2.0, 1.0]);
        let mut x = plus(times(&scores, &rows(&q, 0, 2)), 1.0);
        x.row_mut(39)
            .iter_mut()
            .zip(q.row(2))
            .for_each(|(v, d)| *v += 5.0 * d);
        let y = with_noise(linear(&scores, &[1.0, -0.5], 0.0), 0.1, &mut normal);
        let options = RobustPlsOptions {
            robust_components: Some(3),
            ..with(2, seed)
        };
        let model = RobustPls::fit(&x, &y, &options).unwrap();
        assert_eq!(model.span.as_ref().unwrap().basis.cols, 2, "{seed}");
        assert_eq!(model.orthogonal_cutoff, 0.0, "{seed}");
        let d = model.diagnostics(&x, Some(&y)).unwrap();
        assert!((d.orthogonal_distance[39] / 5.0 - 1.0).abs() < 1e-10);
        let response = d.response.unwrap();
        let mut expected: Vec<bool> = response
            .distance
            .iter()
            .map(|r| *r <= model.response_cutoff)
            .collect();
        expected[39] = false;
        assert_eq!(model.inliers, expected, "{seed}");
        assert_eq!(response.inliers, model.inliers, "{seed}");
    }
}

fn exceeds(table: &SampleTable) -> Vec<bool> {
    let limit = table.orthogonal_cutoff;
    table
        .rows
        .iter()
        .map(|r| r.orthogonal_distance > limit)
        .collect()
}

/// robustReducedQAgreesWithTheArchetypeAtAZeroCutoff: 24 fits of spectra of
/// rank 2 exactly, of sizes 1e-3 to 1e3, on offsets, well and badly
/// conditioned.
#[test]
fn a_limit_of_zero_is_kept_by_every_statistic() {
    let shape = Mat {
        rows: 2,
        cols: 4,
        data: vec![1.0, 0.5, -0.3, 0.2, 0.0, 1.0, 0.4, -0.6],
    };
    for seed in 1..=24u32 {
        let at = seed as usize - 1;
        let magnitude = [1e-3, 1.0, 1e3][at % 3];
        let offset = [0.0, 1.0, 3.0][at / 3 % 3];
        let spread = [[2.0, 1.0], [20.0, 1.0]][at / 9 % 2];
        let mut normal = Normal::new(22 + seed);
        let scores = scaled(normal.matrix(40, 2), &spread);
        let by = [3.0, 2.0, 1.0, 2.0].map(|v| v * offset);
        let x = scaled(moved(times(&scores, &shape), &by), &[magnitude; 4]);
        let y = with_noise(linear(&scores, &[1.0, -0.5], 0.0), 0.1, &mut normal);
        let model = RobustPls::fit(&x, &y, &with(2, seed)).unwrap();
        assert_eq!(model.orthogonal_cutoff, 0.0, "{seed}");
        assert!(model.rounding_level >= 0.0);
        // A direction that the model leaves out.
        let v = [0.3, -0.7, 0.5, 0.4];
        let along: Vec<f64> = (0..2)
            .map(|a| (0..4).map(|j| v[j] * model.rotations.get(j, a)).sum())
            .collect();
        let mut r: Vec<f64> = (0..4)
            .map(|j| {
                v[j] - (0..2)
                    .map(|a| along[a] * model.loadings.get(j, a))
                    .sum::<f64>()
            })
            .collect();
        let length = norm(&r);
        r.iter_mut().for_each(|v| *v /= length);
        let size = x.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        let m = &model.x_mean;
        let mut fresh: Vec<f64> = (0..4).map(|j| (x.get(0, j) + x.get(1, j)) / 2.0).collect();
        fresh.extend((0..4).map(|j| m[j] + 10.0 * (x.get(2, j) - m[j])));
        for step in [1e-17, 1e-10, 1e-3] {
            fresh.extend((0..4).map(|j| m[j] + size * step * r[j]));
        }
        let fresh = Mat {
            rows: 5,
            cols: 4,
            data: fresh,
        };
        let fresh_y = model.predict(&fresh).unwrap();
        let table = model
            .sample_diagnostics(&x, &y, &fresh, &fresh_y, 0, 0.975)
            .unwrap();
        assert_eq!(table.orthogonal_cutoff, 0.0, "{seed}");
        assert_eq!(table.q_critical, f64::MIN_POSITIVE, "{seed}");
        let off = exceeds(&table);
        for (row, off) in table.rows.iter().zip(&off) {
            assert_eq!(row.reduced_q > 1.0, *off, "{seed}");
            let wrong = row.standardized_residual.abs() > table.standardized_residual_cutoff;
            assert_eq!(
                row.archetype == Archetype::SpectralResidual,
                *off && !wrong,
                "{seed}"
            );
        }
        assert_eq!(off[40..], [false, false, false, true, true], "{seed}");
        assert!(!off[..40].iter().any(|o| *o), "{seed}");
        assert!(table.rows[40..43]
            .iter()
            .all(|r| r.orthogonal_distance == 0.0));
        for (row, step) in table.rows[43..].iter().zip([1e-10, 1e-3]) {
            assert!(
                (row.orthogonal_distance / (size * step) - 1.0).abs() < 1e-4,
                "{seed}"
            );
        }
        let both = |a: &Mat, b: &Mat| stacked(a, b);
        let d = model
            .diagnostics(&both(&x, &fresh), Some(&both(&y, &fresh_y)))
            .unwrap()
            .response
            .unwrap();
        for (i, off) in off.iter().enumerate() {
            let near = d.distance[i] <= model.response_cutoff;
            assert_eq!(d.inliers[i], near && !off, "{seed}");
            assert!(i >= 40 || model.inliers[i] == near, "{seed}");
        }
    }
}

/// robustOrthogonalOutliersMatchTheInlierMask.
#[test]
fn orthogonal_outliers_are_the_same_in_the_table() {
    for seed in 1..=10 {
        let mut normal = Normal::new(100 + seed);
        let scores = scaled(normal.matrix(40, 3), &[2.0, 1.0, 0.05]);
        let mut x = plus(times(&scores, &normal.matrix(3, 6)), 1.0);
        let noise = normal.matrix(40, 6);
        x.data
            .iter_mut()
            .zip(&noise.data)
            .for_each(|(v, e)| *v += 0.01 * e);
        let push = normal.matrix(3, 6);
        for i in 0..3 {
            x.row_mut(i)
                .iter_mut()
                .zip(push.row(i))
                .for_each(|(v, e)| *v += 2.0 * e);
        }
        let y = with_noise(linear(&scores, &[1.0, -0.5, 0.0], 0.0), 0.1, &mut normal);
        let model = RobustPls::fit(&x, &y, &with(2, seed)).unwrap();
        assert_eq!(model.rounding_level, 0.0);
        let none = Mat::zeros(0, 6);
        let table = model
            .sample_diagnostics(&x, &y, &none, &Mat::zeros(0, 1), 0, 0.975)
            .unwrap();
        let off = exceeds(&table);
        assert!((table.orthogonal_cutoff / model.orthogonal_cutoff - 1.0).abs() < 1e-10);
        for i in 0..40 {
            let near = model.response_distance[i] <= model.response_cutoff;
            assert_eq!(model.inliers[i], near && !off[i], "{seed}: {i}");
            assert_eq!(table.rows[i].reduced_q > 1.0, off[i]);
        }
        assert!(off[..3].iter().all(|o| *o), "{seed}: {off:?}");
    }
}

/// robustPLSDistancesAndCutoffs and the end of
/// robustArchetypesFollowTheOutlierMaps, on beer.
#[test]
fn sample_diagnostics_of_beer() {
    let (x, y, fresh, fresh_y) = data(&Value::Null, "beer");
    let model = RobustPls::fit(&x, &y, &with(2, 0)).unwrap();
    let table = model
        .sample_diagnostics(&x, &y, &fresh, &fresh_y, 0, 0.975)
        .unwrap();
    assert!((table.score_cutoff / model.score_cutoff - 1.0).abs() < 1e-12);
    assert!((table.orthogonal_cutoff / model.orthogonal_cutoff - 1.0).abs() < 1e-10);
    assert!((table.score_cutoff - chi2_quantile(0.975, 2.0).sqrt()).abs() < 1e-12);
    let own: Vec<f64> = table.rows[..x.rows]
        .iter()
        .map(|r| r.score_distance)
        .collect();
    assert!(relative(&own, &model.score_distance) < 1e-12);
    let other = model
        .sample_diagnostics(&x, &y, &fresh, &fresh_y, 0, 0.95)
        .unwrap();
    assert!(other.score_cutoff < table.score_cutoff);
    assert!(other.orthogonal_cutoff <= table.orthogonal_cutoff);
    // Four spectra on the model's plane.
    let median = |k: usize| {
        let mut v = model.scores.column(k);
        v.sort_by(f64::total_cmp);
        (v[19] + v[20]) / 2.0
    };
    let ordinary = [median(0), median(1)];
    let far: Vec<f64> = (0..2)
        .map(|k| {
            let c = model.score_center[k];
            c + 8.0 * (ordinary[k] - c) + 8.0 * model.score_covariance.get(k, k).sqrt()
        })
        .collect();
    let scores = Mat {
        rows: 4,
        cols: 2,
        data: [&ordinary[..], &ordinary, &far, &far].concat(),
    };
    let made = model.inverse_transform(&scores).unwrap();
    let sigma = model.residual_covariance.data[0].sqrt();
    let mut made_y = model.predict(&made).unwrap();
    made_y.data[1] += 12.0 * sigma;
    made_y.data[3] += 12.0 * sigma;
    let found = model
        .sample_diagnostics(&x, &y, &made, &made_y, 0, 0.95)
        .unwrap();
    let names: Vec<_> = found.rows[40..]
        .iter()
        .map(|r| r.archetype.name())
        .collect();
    assert_eq!(
        names,
        [
            "inlier",
            "vertical-outlier",
            "good-leverage",
            "bad-leverage"
        ]
    );
    // A new sample without a reference is placed by its spectrum alone.
    let unknown = column(vec![f64::NAN; 4]);
    let found = model
        .sample_diagnostics(&x, &y, &made, &unknown, 0, 0.95)
        .unwrap();
    assert!(found.rows[40..]
        .iter()
        .all(|r| r.standardized_residual.is_nan() && r.residual.is_nan()));
    assert_eq!(found.rows[41].archetype, Archetype::Inlier);
    assert_eq!(found.rows[43].archetype, Archetype::GoodLeverage);
    // Other rows, or another order, are not the calibration.
    let id = |x: &Mat, y: &Mat, k: usize| {
        let e = model
            .sample_diagnostics(x, y, &fresh, &fresh_y, k, 0.95)
            .unwrap_err();
        e.id
    };
    let turned: Vec<usize> = (0..40).rev().collect();
    let only = "patworks:diagnostics:InfluenceCalibrationOnly";
    assert_eq!(
        id(&x.select_rows(&turned), &y.select_rows(&turned), 0),
        only
    );
    assert_eq!(id(&rows(&x, 0, 30), &rows(&y, 0, 30), 0), only);
    assert_eq!(id(&x, &y, 1), "patworks:diagnostics:InvalidTarget");
}

#[test]
fn nothing_trimmed_is_pls() {
    let (x, y, fresh, _) = data(&Value::Null, "beer");
    for a in [1, 2, 4, 6] {
        let model = RobustPls::fit(&x, &y, &all_kept(a)).unwrap();
        let plain = Pls::fit(&x, &y.data, a, false).unwrap();
        let off = max_abs_diff(
            &model.predict(&fresh).unwrap().data,
            &plain.predict(&fresh).unwrap(),
        );
        println!("{a}: {off:.1e}");
        assert!(off < 1e-9, "{a}: {off:e}");
        assert!(model.weights.iter().all(|w| *w));
        assert_eq!(model.termination, Termination::RequestedComponents);
    }
}

/// Scores of variance 1 that are uncorrelated under the robust covariance:
/// `R' P = I`, whatever the data. And predicting through the scores or the
/// coefficients is one thing.
#[test]
fn rotations_and_loadings_belong_together() {
    let fixture = load("robust_pls_reference.json");
    for (name, a) in [
        ("beer", 4),
        ("beer with both", 3),
        ("two responses", 3),
        ("long", 2),
    ] {
        let (x, y, _, _) = data(&fixture, name);
        let model = RobustPls::fit(&x, &y, &with(a, 0)).unwrap();
        let gram = times(&transpose(&model.rotations), &model.loadings);
        let unit: Vec<f64> = (0..a * a)
            .map(|at| f64::from(u8::from(at / a == at % a)))
            .collect();
        assert_close(name, &gram.data, &unit, 1e-9, 0.0);
        let by_intercept = moved(times(&x, &model.coefficients), &model.intercept);
        assert!(relative(&by_intercept.data, &model.predict(&x).unwrap().data) < 1e-10);
    }
}

#[test]
fn shifted_and_turned_data_give_the_same_answer() {
    let fixture = load("robust_pls_reference.json");
    let (beer, y, _, _) = data(&fixture, "beer with both");
    let (small, two, _, _) = data(&fixture, "two responses");
    let p = beer.cols;
    let slope: Vec<f64> = (0..p).map(|j| 0.5 - j as f64 / 300.0).collect();
    let mut reflected = beer.clone();
    let direction: Vec<f64> = (0..p).map(|j| (j as f64 / 50.0).sin()).collect();
    let square = norm(&direction).powi(2);
    for row in reflected.data.chunks_exact_mut(p) {
        let along: f64 = row.iter().zip(&direction).map(|(v, d)| v * d).sum::<f64>() / square;
        row.iter_mut()
            .zip(&direction)
            .for_each(|(v, d)| *v -= 2.0 * along * d);
    }
    let mut backwards = beer.clone();
    backwards
        .data
        .chunks_exact_mut(p)
        .for_each(|row| row.reverse());
    let turn = Normal::new(42).rotation(6);
    // (what, spectra, responses, theirs changed, options, how much larger the
    // orthogonal distances are)
    type Case<'a> = (&'a str, &'a Mat, &'a Mat, Mat, Mat, RobustPlsOptions, f64);
    let cases: Vec<Case> = vec![
        (
            "beer, spectra and references shifted",
            &beer,
            &y,
            moved(beer.clone(), &slope),
            plus(y.clone(), 100.0),
            with(3, 0),
            1.0,
        ),
        (
            "beer, turned",
            &beer,
            &y,
            reflected,
            y.clone(),
            with(3, 0),
            1.0,
        ),
        (
            "beer, backwards",
            &beer,
            &y,
            backwards,
            y.clone(),
            with(2, 3),
            1.0,
        ),
        (
            "beer, all times 1000",
            &beer,
            &y,
            scaled(beer.clone(), &vec![1e3; p]),
            scaled(y.clone(), &[1e3]),
            with(3, 1),
            1e3,
        ),
        (
            "two responses, turned and shifted",
            &small,
            &two,
            plus(times(&small, &turn), 7.0),
            moved(two.clone(), &[3.0, -9.0]),
            with(3, 0),
            1.0,
        ),
    ];
    for (name, x, y, other_x, other_y, options, scale) in cases {
        let first = RobustPls::fit(x, y, &options).unwrap();
        let second = RobustPls::fit(&other_x, &other_y, &options).unwrap();
        assert_eq!(second.weights, first.weights, "{name}");
        assert_eq!(second.inliers, first.inliers, "{name}");
        // Residuals: the predictions follow the references.
        let rest = |m: &RobustPls, x: &Mat, y: &Mat, by: f64| -> Vec<f64> {
            let predicted = m.predict(x).unwrap().data;
            y.data
                .iter()
                .zip(&predicted)
                .map(|(y, p)| (y - p) / by)
                .collect()
        };
        let back: Vec<f64> = second
            .orthogonal_distance
            .iter()
            .map(|v| v / scale)
            .collect();
        let off = [
            relative(&second.score_distance, &first.score_distance),
            relative(&back, &first.orthogonal_distance),
            relative(&second.response_distance, &first.response_distance),
            (second.orthogonal_cutoff / scale / first.orthogonal_cutoff - 1.0).abs(),
            relative(
                &rest(&second, &other_x, &other_y, scale),
                &rest(&first, x, y, 1.0),
            ),
        ];
        println!("{name}: {:.1e}", off.iter().copied().fold(0.0, f64::max));
        assert!(off.iter().all(|v| *v < 1e-9), "{name}: {off:?}");
    }
}

/// Another seed: other subsets. NumPy's version with the same draws says the
/// same for every seed.
#[test]
fn what_another_seed_changes() {
    let fixture = load("robust_pls_reference.json");
    for case in fixture["seeds"].as_array().unwrap() {
        let (x, y, fresh, _) = data(&fixture, case["data"].as_str().unwrap());
        let a = case["a"].as_u64().unwrap() as usize;
        for (seed, expected) in case["outliers"].as_array().unwrap().iter().enumerate() {
            let model = RobustPls::fit(&x, &y, &with(a, seed as u32)).unwrap();
            assert_eq!(
                outside(&model.inliers),
                places(expected),
                "{} {seed}",
                case["data"]
            );
            let predicted = model.predict(&fresh).unwrap().data;
            let off = max_abs_diff(&predicted, &flat(&case["predicted"][seed]));
            println!("{} {seed}: {off:.1e}", case["data"]);
            assert!(off < 1e-9, "{off:e}");
        }
    }
}

#[test]
fn what_is_refused() {
    let (x, y, _, _) = data(&Value::Null, "beer");
    let id = |x: &Mat, y: &Mat, o: RobustPlsOptions| {
        let e = RobustPls::fit(x, y, &o).unwrap_err();
        println!("{}: {}", e.id, e.message);
        e.id
    };
    let of = |n: usize| (rows(&x, 0, n), rows(&y, 0, n));
    let too_many = "patworks:robust:TooManyComponents";
    let (x3, y3) = of(3);
    assert_eq!(id(&x3, &y3, all_kept(1)), "patworks:robust:TooFewSamples");
    let (x7, y7) = of(7);
    assert_eq!(id(&x7, &y7, with(4, 0)), too_many);
    assert_eq!(id(&x7, &y7, all_kept(7)), too_many);
    assert!(RobustPls::fit(&x7, &y7, &all_kept(5)).is_ok());
    let joint = |k: usize| RobustPlsOptions {
        robust_components: Some(k),
        ..with(3, 0)
    };
    assert_eq!(id(&x, &y, joint(2)), too_many);
    assert_eq!(id(&x, &y, joint(21)), too_many);
    assert_eq!(id(&x, &y, joint(0)), "MATLAB:validators:mustBePositive");
    let same = Mat::new(40, x.cols, x.row(0).repeat(40)).unwrap();
    assert_eq!(id(&same, &y, with(1, 0)), "patworks:robust:ZeroRank");
    // (The mean of 40 times 12.1 is not 12.1.)
    let flat_y = column(vec![12.1; 40]);
    let nothing = "patworks:robust:NoPredictiveCovariance";
    assert_eq!(id(&x, &flat_y, with(2, 0)), nothing);
    assert_eq!(id(&x, &flat_y, all_kept(2)), nothing);
    assert_eq!(
        id(&x, &Mat::zeros(40, 0), with(2, 0)),
        "patworks:regression:MissingResponses"
    );
    assert_eq!(
        id(&x, &rows(&y, 0, 39), with(2, 0)),
        "patworks:regression:ResponseSize"
    );
    let mut gap = y.clone();
    gap.data[3] = f64::NAN;
    assert_eq!(id(&x, &gap, with(2, 0)), "MATLAB:validators:mustBeFinite");
    let mut wide = with(2, 0);
    wide.alpha = 0.4;
    assert_eq!(id(&x, &y, wide), "MATLAB:validators:mustBeInRange");
    let model = RobustPls::fit(&x, &y, &with(2, 0)).unwrap();
    assert_eq!(
        model.predict(&Mat::zeros(1, 5)).unwrap_err().id,
        "patworks:estimator:FeatureMismatch"
    );
    assert_eq!(
        model.inverse_transform(&Mat::zeros(1, 3)).unwrap_err().id,
        "patworks:regression:ScoreSize"
    );
    assert!(model.inverse_transform(&Mat::zeros(1, 1)).is_ok());
}

/// Three quarters or more with one reference value, as of blanks beside spiked
/// samples: what agrees with one another says nothing of the reference. The
/// covariance is then rounding, and so is the size PATworks measures it by; it
/// goes on, and predicts one value for everything, or what the rounding makes
/// of it. Refused here; and a fit that is not refused predicts.
#[test]
fn references_that_do_not_vary_are_refused() {
    let nothing = "patworks:robust:NoPredictiveCovariance";
    let peak = |at: f64, width: f64| -> Vec<f64> {
        (0..80)
            .map(|j| (-((j as f64 - at) / width).powi(2)).exp())
            .collect()
    };
    let (water, band) = (peak(30.0, 12.0), peak(55.0, 6.0));
    let made = |blanks: usize, spiked: usize, blank: f64, seed: u32| -> (Mat, Mat) {
        let mut normal = Normal::new(seed);
        let n = blanks + spiked;
        let (level, mut x) = (normal.matrix(n, 1), normal.matrix(n, 80));
        let y: Vec<f64> = (0..n)
            .map(|i| match i.checked_sub(blanks) {
                None => blank,
                Some(k) => blank + 5.0 * (k + 1) as f64,
            })
            .collect();
        for i in 0..n {
            for (j, v) in x.row_mut(i).iter_mut().enumerate() {
                *v = 5e-4 * *v
                    + (1.0 + 0.05 * level.data[i]) * water[j]
                    + 0.01 * (y[i] - blank) * band[j];
            }
        }
        (x, column(y))
    };
    for seed in 1..=8 {
        // (0.1 + 0.2 is not 0.3: references that were computed differ by rounding.)
        for (blanks, spiked, blank) in [(30, 10, 0.0), (32, 8, 12.1), (40, 10, 0.3)] {
            let (x, mut y) = made(blanks, spiked, blank, seed);
            if blank == 0.3 {
                y.data[4] = 0.1 + 0.2;
                assert_ne!(y.data[4], y.data[5]);
            }
            for a in [1, 2] {
                let error = RobustPls::fit(&x, &y, &with(a, seed)).unwrap_err();
                let name = format!("{blanks} + {spiked}, {a}, {seed}: {}", error.message);
                assert_eq!(error.id, nothing, "{name}");
                let value = format!("the reference value {blank}:");
                assert!(error.message.contains(&value), "{name}");
                let of = format!(" of {} samples", blanks + spiked);
                assert!(error.message.contains(&of), "{name}");
            }
            let all = RobustPls::fit(&x, &y, &all_kept(2)).unwrap();
            let off = relative(&all.predict(&x).unwrap().data, &y.data);
            assert!(off < 0.2, "{off}");
        }
    }
    // Whatever the shares are: refused, or the samples of the regression have
    // references that differ.
    let (mut refused, mut fitted) = (0, 0);
    for seed in 1..=6 {
        for blanks in [16, 20, 24, 26, 28, 29, 30, 31, 34] {
            let (x, y) = made(blanks, 40 - blanks, 0.0, seed);
            match RobustPls::fit(&x, &y, &with(2, seed)) {
                Err(error) => {
                    assert_eq!(error.id, nothing, "{blanks} {seed}: {}", error.message);
                    assert!(blanks >= 20, "{blanks} {seed}");
                    refused += 1;
                }
                Ok(model) => {
                    let of = |i: usize| (model.weights[i], y.data[i]);
                    assert!((0..40).any(|i| of(i).0 && of(i).1 > 0.0));
                    let predicted = model.predict(&x).unwrap().data;
                    assert!(max_abs_diff(&predicted, &[predicted[0]; 40]) > 0.1);
                    fitted += 1;
                }
            }
        }
    }
    println!("{refused} refused, {fitted} fitted");
    assert!(refused >= 12 && fitted >= 12);

    // Of two responses, one that the samples of the regression do not vary in.
    let (x, y) = made(34, 6, 0.0, 3);
    let water_too: Vec<f64> = (0..40)
        .map(|i| x.get(i, 30) * 100.0 + 0.1 * (i as f64).sin())
        .collect();
    let both = Mat::from_columns(40, &[water_too.clone(), y.data.clone()]);
    let error = RobustPls::fit(&x, &both, &with(2, 0)).unwrap_err();
    assert_eq!(error.id, nothing);
    assert!(error.message.contains("of response 2"), "{}", error.message);
    // One that no sample varies in is a constant, as in PATworks.
    let both = Mat::from_columns(40, &[water_too, vec![7.0; 40]]);
    let model = RobustPls::fit(&x, &both, &with(2, 0)).unwrap();
    let second = model.predict(&x).unwrap().column(1);
    assert!(max_abs_diff(&second, &[7.0; 40]) < 1e-10);
}

/// `max(A, min(rank, max(A + q, 10), n / 2))` components for the covariances.
#[test]
fn how_many_robust_components_are_taken() {
    let (x, y, _, _) = data(&Value::Null, "beer");
    for (n, a, taken) in [
        (40, 2, 10),
        (40, 11, 12),
        (14, 2, 7),
        (12, 2, 6),
        (12, 6, 6),
    ] {
        let model = RobustPls::fit(&rows(&x, 0, n), &rows(&y, 0, n), &with(a, 0));
        let model = model.unwrap_or_else(|e| panic!("{n} {a}: {}", e.message));
        assert_eq!(model.robust_components, taken, "{n} {a}");
    }
}

/// The unit of the references alone, and another order of the samples, change
/// which samples agree: spectra and references are searched together. (PLS
/// knows neither.) What does not change it is above.
#[test]
fn another_unit_of_the_references_is_another_fit() {
    let (x, y, _, _) = data(&Value::Null, "beer");
    // Every pair of samples is looked at, so it is not the draws.
    let every = RobustPlsOptions {
        num_trials: 780,
        ..with(3, 0)
    };
    let fit = |x: &Mat, y: &Mat| RobustPls::fit(x, y, &every).unwrap();
    let base = outside(&fit(&x, &y).inliers);
    let fraction = scaled(y.clone(), &[0.01]);
    assert_ne!(outside(&fit(&x, &fraction).inliers), base);
    let together = outside(&fit(&scaled(x.clone(), &vec![0.01; x.cols]), &fraction).inliers);
    assert_eq!(together, base);
    let turned: Vec<usize> = (0..40).rev().collect();
    let other = fit(&x.select_rows(&turned), &y.select_rows(&turned));
    let back: Vec<usize> = outside(&other.inliers)
        .iter()
        .map(|i| 39 - i)
        .rev()
        .collect();
    assert_ne!(back, base);
}
