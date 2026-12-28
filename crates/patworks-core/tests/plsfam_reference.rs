//! Slope/bias correction, FoldPLSSelector, interval PLS searches,
//! IntervalPLSSelector and intervalSteps against two references:
//!
//! - `plsfam_patworks.json` (tools/extract_plsfam_fixtures.py): the cases of
//!   PATworks' MATLAB tests (CalibrationTransferDiagnosticsTest,
//!   FoldPLSSelectorTest, IntervalSelectionExpansionTest,
//!   MultiIntervalSearchTest, ...) with their tolerances, expected
//!   selections and error identifiers;
//! - `plsfam_reference.json` (tools/make_plsfam_reference.py): an independent
//!   NumPy recomputation on beer (NIPALS PLS1, written from the definitions).
//!
//! Tolerances: PATworks' own where it states one. Against NumPy, scores and
//! predictions must agree to 1e-10 relative to max(1, |value|): NIPALS and
//! IKPLS are different algorithms whose results differ by rounding, and 8
//! components on windows of 60-100 strongly collinear NIR variables lose a
//! few digits (worst observed 2.7e-12, so the limit leaves a margin of about
//! 40). Robust bias fits stop at a relative coefficient change of 1e-10, so
//! they are held to 1e-8 (observed 3e-15: both stop at the same iteration).
//! Selections (windows, counts, variables) must be identical.

use patworks_core::bias_correction::{BiasCorrection, BiasMethod, BiasOptions};
use patworks_core::cv::{cross_validate_pls, CvModel};
use patworks_core::feature_selection::{selectivity_ratios, vip_scores};
use patworks_core::fold_pls_selector::{FoldPlsMethod, FoldPlsSelector};
use patworks_core::interval_pls::{
    interval_pls_search, interval_steps, interval_windows, multi_interval_pls_search, Aggregation,
    Direction, FeatureSpec, HeldOut, MultiOptions, PathOptions, Strategy, WindowSpec,
};
use patworks_core::json::Value;
use patworks_core::pipeline::Preprocessing;
use patworks_core::supervised_pipeline::{cross_validate_chain, Chain};
use patworks_core::{Mat, Pls};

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

fn usizes(v: &Value) -> Vec<usize> {
    vec_of(v).into_iter().map(|x| x as usize).collect()
}

fn name(case: &Value) -> String {
    get(case, "name").as_str().unwrap().to_string()
}

#[derive(Default)]
struct Worst(f64, String);

impl Worst {
    fn close(&mut self, what: &str, actual: f64, expected: f64, tol: f64) {
        let diff = (actual - expected).abs() / expected.abs().max(1.0);
        assert!(diff <= tol, "{what}: {actual} vs {expected} ({diff:e})");
        if diff > self.0 {
            *self = Worst(diff, what.to_string());
        }
    }

    fn all(&mut self, what: &str, actual: &[f64], expected: &[f64], tol: f64) {
        assert_eq!(actual.len(), expected.len(), "{what}: lengths");
        for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
            self.close(&format!("{what}[{k}]"), *a, *e, tol);
        }
    }
}

fn snv_steps() -> Preprocessing {
    Preprocessing::from_json(&Value::parse(r#"[{"step":"SNV"}]"#).unwrap()).unwrap()
}

fn recipe(name: &str) -> Vec<Chain> {
    let json = match name {
        "none" => return vec![],
        "snv" => r#"[{"step":"SNV"}]"#,
        "msc" => r#"[{"step":"MSC"}]"#,
        other => panic!("{other}"),
    };
    vec![Chain::from_json(&Value::parse(json).unwrap()).unwrap()]
}

/// Options shared by the fixture's search cases.
fn path_options(o: &Value) -> PathOptions {
    // A number is that count alone (PATworks' `Components=2`).
    let components = match get(o, "components") {
        Value::Number(n) => vec![*n as usize],
        list => usizes(list),
    };
    let mut out = PathOptions {
        components,
        ..PathOptions::default()
    };
    if let Some(s) = opt(o, "scoring") {
        out.scoring = s.as_str().unwrap().to_string();
    }
    if let Some(s) = opt(o, "scale") {
        out.scale = s.as_bool().unwrap();
    }
    if opt(o, "aggregation").and_then(Value::as_str) == Some("mean-fold") {
        out.aggregation = Aggregation::MeanFold;
    }
    if opt(o, "errorAction").and_then(Value::as_str) == Some("error") {
        out.raise_errors = true;
    }
    out
}

fn window_spec(o: &Value) -> WindowSpec {
    let features =
        |key: &str| opt(o, key).map_or(FeatureSpec::None, |v| FeatureSpec::Indices(vec_of(v)));
    WindowSpec {
        width: opt(o, "width").map(|v| v.as_f64().unwrap() as usize),
        step: opt(o, "step").map(|v| v.as_f64().unwrap()),
        ranges: opt(o, "ranges").map_or(vec![], |v| {
            v.as_array()
                .unwrap()
                .iter()
                .map(|r| {
                    let r = vec_of(r);
                    [r[0], r[1]]
                })
                .collect()
        }),
        mandatory: features("mandatoryFeatures"),
        excluded: features("excludedFeatures"),
    }
}

fn multi_options(o: &Value) -> MultiOptions {
    let mut m = MultiOptions::default();
    if let Some(s) = opt(o, "strategy") {
        m.strategy = Strategy::parse(s.as_str().unwrap()).unwrap();
    }
    if let Some(v) = opt(o, "minIntervals") {
        m.min_intervals = v.as_f64().unwrap() as usize;
    }
    m.max_intervals = opt(o, "maxIntervals").map(|v| v.as_f64().unwrap() as usize);
    if let Some(v) = opt(o, "maxCandidates") {
        m.max_candidates = v.as_f64().unwrap() as usize;
    }
    if let Some(v) = opt(o, "stopOnNoImprovement") {
        m.stop_on_no_improvement = v.as_bool().unwrap();
    }
    if let Some(v) = opt(o, "improvementTolerance") {
        m.improvement_tolerance = v.as_f64().unwrap();
    }
    m
}

struct Beer {
    axis: Vec<f64>,
    x: Mat,
    y: Vec<f64>,
    x_test: Mat,
}

fn beer() -> Beer {
    let b = load("../../web/data/beer.json");
    let part = |k: &str| {
        let p = get(&b, k);
        (mat(get(p, "X")), vec_of(get(p, "y")))
    };
    let (x, y) = part("calibration");
    let (x_test, _) = part("test");
    Beer {
        axis: vec_of(get(&b, "axis")),
        x,
        y,
        x_test,
    }
}

fn column(m: &Mat) -> Mat {
    m.clone()
}

// ------------------------------------------------------------------ bias

#[test]
fn bias_correction_against_patworks_tests() {
    let fixture = load("tests/fixtures/plsfam_patworks.json");
    for case in get(&fixture, "bias").as_array().unwrap() {
        let what = name(case);
        let o = get(case, "options");
        let options = BiasOptions {
            use_slope: opt(o, "useSlope").is_none_or(|v| v.as_bool().unwrap()),
            method: BiasMethod::parse(
                opt(o, "method").map_or("least-squares", |v| v.as_str().unwrap()),
            )
            .unwrap(),
            ..BiasOptions::default()
        };
        let prediction = mat(get(case, "prediction"));
        let reference = mat(get(case, "reference"));
        let fitted = BiasCorrection::fit(&prediction, &reference, options);
        if let Some(id) = opt(case, "error") {
            assert_eq!(fitted.unwrap_err().id, id.as_str().unwrap(), "{what}");
            continue;
        }
        let fitted = fitted.unwrap();
        let expect = get(case, "expect");
        let tol = opt(case, "absTol").map_or(0.0, |v| v.as_f64().unwrap());
        let near = |a: f64, b: f64| assert!((a - b).abs() <= tol, "{what}: {a} vs {b}");
        if let Some(raw) = opt(case, "newRaw") {
            let out = fitted.apply(&mat(raw)).unwrap();
            if let Some(e) = opt(expect, "corrected") {
                for (a, b) in out.data.iter().zip(&mat(e).data) {
                    near(*a, *b);
                }
            }
            if let Some(e) = opt(expect, "correctedMean") {
                for (j, m) in vec_of(e).iter().enumerate() {
                    let mean = out.column(j).iter().sum::<f64>() / out.rows as f64;
                    near(mean, *m);
                }
            }
        }
        if let Some(e) = opt(expect, "slope") {
            for (a, b) in fitted.slope.iter().zip(vec_of(e)) {
                near(*a, b);
            }
        }
        if let Some(e) = opt(expect, "intercept") {
            for (a, b) in fitted.intercept.iter().zip(vec_of(e)) {
                near(*a, b);
            }
        }
        if let Some(i) = opt(expect, "weightZero") {
            assert_eq!(
                fitted.statistics.weights.data[i.as_f64().unwrap() as usize],
                0.0,
                "{what}"
            );
        }
        if opt(expect, "converged").is_some() {
            assert!(fitted.statistics.converged[0], "{what}");
        }
        if let Some(target) = opt(expect, "interceptCloserTo") {
            let ordinary =
                BiasCorrection::fit(&prediction, &reference, BiasOptions::default()).unwrap();
            let t = target.as_f64().unwrap();
            assert!(
                (fitted.intercept[0] - t).abs() < (ordinary.intercept[0] - t).abs(),
                "{what}"
            );
            let w = vec_of(get(expect, "weightBelow"));
            assert!(
                fitted.statistics.weights.data[w[0] as usize] < w[1],
                "{what}"
            );
        }
    }
}

#[test]
fn bias_correction_against_numpy() {
    let fixture = load("tests/fixtures/plsfam_reference.json");
    let mut worst = Worst::default();
    for case in get(get(&fixture, "bias"), "cases").as_array().unwrap() {
        let what = name(case);
        let options = BiasOptions {
            use_slope: get(case, "useSlope").as_bool().unwrap(),
            method: BiasMethod::parse(get(case, "method").as_str().unwrap()).unwrap(),
            ..BiasOptions::default()
        };
        let robust = options.method == BiasMethod::Robust;
        let tol = if robust { 1e-8 } else { 1e-12 };
        let col = |k: &str| {
            let v = vec_of(get(case, k));
            Mat::new(v.len(), 1, v).unwrap()
        };
        let fitted = BiasCorrection::fit(&col("prediction"), &col("reference"), options).unwrap();
        worst.close(
            &format!("{what} intercept"),
            fitted.intercept[0],
            get(case, "intercept").as_f64().unwrap(),
            tol,
        );
        worst.close(
            &format!("{what} slope"),
            fitted.slope[0],
            get(case, "slope").as_f64().unwrap(),
            tol,
        );
        worst.all(
            &format!("{what} weights"),
            &fitted.statistics.weights.data,
            &vec_of(get(case, "weights")),
            tol.max(1e-8),
        );
        worst.close(
            &format!("{what} rmse before"),
            fitted.statistics.calibration_rmse_before[0],
            get(case, "rmseBefore").as_f64().unwrap(),
            1e-13,
        );
        worst.close(
            &format!("{what} rmse after"),
            fitted.statistics.calibration_rmse_after[0],
            get(case, "rmseAfter").as_f64().unwrap(),
            tol,
        );
        let corrected = fitted.apply(&column(&col("newRaw"))).unwrap();
        worst.all(
            &format!("{what} corrected"),
            &corrected.data,
            &vec_of(get(case, "newCorrected")),
            tol,
        );
    }
    println!("bias vs NumPy: worst {:e} at {}", worst.0, worst.1);
}

// ------------------------------------------------------------------ FoldPLSSelector

fn selector(o: &Value) -> FoldPlsSelector {
    let threshold = match opt(o, "threshold") {
        Some(Value::String(s)) if s == "Infinity" => Some(f64::INFINITY),
        Some(v) => Some(v.as_f64().unwrap()),
        None => None,
    };
    FoldPlsSelector::new(
        FoldPlsMethod::parse(opt(o, "method").map_or("vip", |v| v.as_str().unwrap())).unwrap(),
        threshold,
        opt(o, "topK").map(|v| v.as_f64().unwrap() as usize),
        opt(o, "components").map_or(2, |v| v.as_f64().unwrap() as usize),
        opt(o, "scale").is_some_and(|v| v.as_bool().unwrap()),
    )
    .unwrap()
}

#[test]
fn fold_pls_selector_against_patworks_tests() {
    let fixture = load("tests/fixtures/plsfam_patworks.json");
    for case in get(&fixture, "foldPls").as_array().unwrap() {
        let what = name(case);
        if let Some(list) = opt(case, "constructor") {
            for c in list.as_array().unwrap() {
                let o = get(c, "options");
                let result = FoldPlsSelector::new(
                    FoldPlsMethod::parse(get(o, "method").as_str().unwrap()).unwrap(),
                    opt(o, "threshold").map(|v| v.as_f64().unwrap()),
                    opt(o, "topK").map(|v| v.as_f64().unwrap() as usize),
                    2,
                    false,
                );
                match opt(c, "error") {
                    Some(id) => assert_eq!(result.unwrap_err().id, id.as_str().unwrap(), "{what}"),
                    None => {
                        let s = result.unwrap();
                        if let Some(t) = opt(c, "threshold") {
                            assert_eq!(s.threshold, t.as_f64().unwrap());
                        }
                        if let Some(k) = opt(c, "topK") {
                            assert_eq!(s.top_k, Some(k.as_f64().unwrap() as usize));
                        }
                    }
                }
            }
            continue;
        }
        let data = get(case, "data");
        let x = mat(get(data, "X"));
        let y = vec_of(get(data, "y"));
        let expect = get(case, "expect");
        if let Some(steps) = opt(case, "pipeline") {
            // Fold 0 of the cross-validated pipeline against explicit fits.
            let folds = usizes(get(data, "folds"));
            let chain = Chain::from_json(steps).unwrap();
            let model = get(case, "model");
            let count = get(model, "components").as_f64().unwrap() as usize;
            let cv = cross_validate_chain(
                &x,
                &y,
                None,
                &chain,
                &folds,
                &CvModel::Pls { scale: false },
                count,
            )
            .unwrap();
            let train: Vec<usize> = (0..y.len()).filter(|&i| folds[i] != 0).collect();
            let test: Vec<usize> = (0..y.len()).filter(|&i| folds[i] == 0).collect();
            let y_train: Vec<f64> = train.iter().map(|&i| y[i]).collect();
            let xtr = x.select_rows(&train);
            let means = xtr.column_means();
            let centre = |m: &Mat| {
                let mut out = m.clone();
                for i in 0..out.rows {
                    for (v, mu) in out.row_mut(i).iter_mut().zip(&means) {
                        *v -= mu;
                    }
                }
                out
            };
            let training = centre(&xtr);
            let support = Pls::fit(&training, &y_train, 2, false).unwrap();
            let step = &steps.as_array().unwrap()[1];
            let scores = match get(step, "Method").as_str().unwrap() {
                "vip" => vip_scores(&support),
                _ => selectivity_ratios(&support, &training, true).unwrap(),
            };
            let keep: Vec<usize> = (0..scores.len()).filter(|&j| scores[j] > 0.0).collect();
            let pick = |m: &Mat| {
                let rows: Vec<Vec<f64>> = (0..m.rows)
                    .map(|i| keep.iter().map(|&j| m.get(i, j)).collect())
                    .collect();
                Mat::new(m.rows, keep.len(), rows.concat()).unwrap()
            };
            let final_model = Pls::fit(&pick(&training), &y_train, count, false).unwrap();
            let expected = final_model
                .predict(&pick(&centre(&x.select_rows(&test))))
                .unwrap();
            let tol = get(expect, "absTol").as_f64().unwrap();
            for (k, &i) in test.iter().enumerate() {
                let got = cv.out_of_fold_predictions.get(count - 1, i);
                assert!(
                    (got - expected[k]).abs() <= tol,
                    "{what}: row {i} {got} vs {}",
                    expected[k]
                );
            }
            continue;
        }
        let s = selector(get(case, "selector"));
        let fitted = s.fit(&x, &y).unwrap();
        if opt(expect, "scoresOfSupportModel").is_some() {
            let model = Pls::fit(&x, &y, s.components, false).unwrap();
            let expected = match s.method {
                FoldPlsMethod::Vip => vip_scores(&model),
                _ => selectivity_ratios(&model, &x, true).unwrap(),
            };
            assert_eq!(fitted.scores, expected, "{what}: AbsTol=0");
        }
        if let Some(e) = opt(expect, "support") {
            let e: Vec<bool> = e
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_bool().unwrap())
                .collect();
            assert_eq!(fitted.mask, e, "{what}");
        }
    }
    // Departure: in a pipeline an empty selection is an error at fit time.
    let chain = Chain::from_json(
        &Value::parse(r#"[{"step":"FoldPLSSelector","Threshold":1e308}]"#).unwrap(),
    )
    .unwrap();
    let x = Mat::new(4, 2, vec![-1.0, 0.0, 0.0, -1.0, 1.0, 0.0, 0.0, 1.0]).unwrap();
    let error = chain
        .fit_transform(&x, &[-2.0, 0.0, 2.0, 0.0], None)
        .unwrap_err();
    assert_eq!(error.id, "patworks:featureSelection:NoFeaturesSelected");
}

#[test]
fn fold_pls_selector_against_numpy() {
    let fixture = load("tests/fixtures/plsfam_reference.json");
    let f = get(&fixture, "foldPls");
    let b = beer();
    let snv = snv_steps();
    let (_, s) = snv.fit_transform(&b.x, None).unwrap();
    let mut worst = Worst::default();
    for (method, key, select) in [
        (FoldPlsMethod::Vip, "vip", ("vipAbove1", None, None)),
        (FoldPlsMethod::Sr, "sr", ("srTop50", None, Some(50))),
        (
            FoldPlsMethod::Coefficient,
            "coefficient",
            ("coefficientTop20", None, Some(20)),
        ),
    ] {
        let threshold = if select.2.is_some() { None } else { Some(1.0) };
        let sel = FoldPlsSelector::new(method, threshold.or(select.1), select.2, 3, false).unwrap();
        let fitted = sel.fit(&s, &b.y).unwrap();
        worst.all(key, &fitted.scores, &vec_of(get(f, key)), 1e-10);
        let kept: Vec<usize> = (0..fitted.mask.len()).filter(|&j| fitted.mask[j]).collect();
        assert_eq!(kept, usizes(get(f, select.0)), "{key} selection");
    }
    // In a pipeline, refitted per fold.
    let p = get(&fixture, "foldPlsPipeline");
    let chain = Chain::from_json(
        &Value::parse(r#"[{"step":"SNV"},{"step":"FoldPLSSelector","Method":"vip","Threshold":1,"SupportModel":{"NumComponents":3}}]"#)
            .unwrap(),
    )
    .unwrap();
    let folds = usizes(get(p, "folds"));
    let cv = cross_validate_chain(
        &b.x,
        &b.y,
        Some(&b.axis),
        &chain,
        &folds,
        &CvModel::Pls { scale: false },
        3,
    )
    .unwrap();
    worst.all(
        "pipeline OOF",
        cv.out_of_fold_predictions.row(2),
        &vec_of(get(p, "predictions")),
        1e-10,
    );
    let (fitted, xs) = chain.fit_transform(&b.x, &b.y, Some(&b.axis)).unwrap();
    assert_eq!(fitted.layout.columns, Some(usizes(get(p, "kept"))));
    let model = Pls::fit(&xs, &b.y, 3, false).unwrap();
    let test = model
        .predict(&fitted.transform(&b.x_test).unwrap())
        .unwrap();
    worst.all(
        "pipeline test",
        &test,
        &vec_of(get(p, "testPredictions")),
        1e-10,
    );
    println!(
        "FoldPLSSelector vs NumPy: worst {:e} at {}",
        worst.0, worst.1
    );
}

// ------------------------------------------------------------------ interval searches

#[test]
fn interval_searches_against_patworks_tests() {
    let fixture = load("tests/fixtures/plsfam_patworks.json");
    for case in get(&fixture, "interval").as_array().unwrap() {
        let what = name(case);
        let data = get(case, "data");
        let mut x = mat(get(data, "X"));
        if let Some(c) = opt(data, "columns") {
            let c = c.as_f64().unwrap() as usize;
            x = x.select_columns(0, c);
        }
        let y = vec_of(get(data, "y"));
        let folds = usizes(get(data, "folds"));
        let o = get(case, "options");
        let options = path_options(o);
        let spec = window_spec(o);
        let recipes: Vec<Chain> =
            opt(o, "steps").map_or(vec![], |s| vec![Chain::from_json(s).unwrap()]);
        let single = get(case, "kind").as_str() == Some("single");
        if single {
            let result = interval_pls_search(
                &x,
                &y,
                None,
                None,
                &spec,
                &recipes,
                None,
                HeldOut::FoldIds(&folds),
                &options,
            );
            if let Some(id) = opt(case, "error") {
                assert_eq!(result.unwrap_err().id, id.as_str().unwrap(), "{what}");
                continue;
            }
            let r = result.unwrap();
            let e = get(case, "expect");
            if let Some(v) = opt(e, "selected") {
                assert_eq!(r.selected, usizes(v), "{what}");
            }
            if let Some(v) = opt(e, "bestScoreBelow") {
                assert!(r.best_score < v.as_f64().unwrap(), "{what}");
            }
            if let Some(v) = opt(e, "testRmseBelow") {
                let pick = |m: &Mat| {
                    let rows: Vec<f64> = (0..m.rows)
                        .flat_map(|i| r.selected.iter().map(move |&j| m.get(i, j)))
                        .collect();
                    Mat::new(m.rows, r.selected.len(), rows).unwrap()
                };
                let model = Pls::fit(&pick(&x), &y, r.best_components, false).unwrap();
                let pred = model.predict(&pick(&mat(get(data, "Xtest")))).unwrap();
                let truth = vec_of(get(data, "ytest"));
                let rmse = (pred
                    .iter()
                    .zip(&truth)
                    .map(|(a, b)| (a - b).powi(2))
                    .sum::<f64>()
                    / truth.len() as f64)
                    .sqrt();
                assert!(rmse < v.as_f64().unwrap(), "{what}: {rmse}");
            }
            if let Some(v) = opt(e, "bestScoreIsDirectCv") {
                let cols = usizes(v);
                let sub = x.select_columns(cols[0], cols[cols.len() - 1] + 1);
                let cv = cross_validate_pls(&sub, &y, &folds, r.best_components, false).unwrap();
                let tol = get(e, "absTol").as_f64().unwrap();
                assert!(
                    (r.best_score - cv.rmsecv[r.best_components - 1]).abs() <= tol,
                    "{what}"
                );
            }
            if let Some(v) = opt(e, "interval") {
                let pair = v.as_array().unwrap();
                assert_eq!(
                    r.intervals[pair[0].as_f64().unwrap() as usize],
                    usizes(&pair[1]),
                    "{what}"
                );
            }
            if let Some(v) = opt(e, "resultRows") {
                assert_eq!(r.path.rows.len(), v.as_f64().unwrap() as usize, "{what}");
            }
            if let Some(v) = opt(e, "everyIntervalHas") {
                let j = v.as_f64().unwrap() as usize;
                assert!(r.intervals.iter().all(|w| w.contains(&j)), "{what}");
                let k = get(e, "noIntervalHas").as_f64().unwrap() as usize;
                assert!(r.intervals.iter().all(|w| !w.contains(&k)), "{what}");
                assert!(r
                    .selected
                    .contains(&(get(e, "selectedHas").as_f64().unwrap() as usize)));
            }
            if opt(e, "refitEqualsPipeline").is_some() {
                // MeanFilter, then the window, then PLS: refit equals that pipeline.
                let steps = Preprocessing::from_json(get(o, "steps")).unwrap();
                let (fitted, xf) = steps.fit_transform(&x, None).unwrap();
                let pick = |m: &Mat| {
                    let rows: Vec<f64> = (0..m.rows)
                        .flat_map(|i| r.selected.iter().map(move |&j| m.get(i, j)))
                        .collect();
                    Mat::new(m.rows, r.selected.len(), rows).unwrap()
                };
                let model = Pls::fit(&pick(&xf), &y, r.best_components, false).unwrap();
                let again = model
                    .predict(&pick(&fitted.transform(&x).unwrap()))
                    .unwrap();
                let direct = model.predict(&pick(&xf)).unwrap();
                for (a, b) in again.iter().zip(&direct) {
                    assert!((a - b).abs() <= 1e-10, "{what}");
                }
                // and the window was chosen on MeanFilter output: a different
                // window score than without the filter.
                let plain = interval_pls_search(
                    &x,
                    &y,
                    None,
                    None,
                    &spec,
                    &[],
                    None,
                    HeldOut::FoldIds(&folds),
                    &options,
                )
                .unwrap();
                assert_ne!(
                    plain.path.rows[0].selection_score, r.path.rows[0].selection_score,
                    "{what}"
                );
            }
            continue;
        }
        let multi = multi_options(o);
        let result = multi_interval_pls_search(
            &x,
            &y,
            None,
            None,
            &spec,
            &recipes,
            None,
            HeldOut::FoldIds(&folds),
            &options,
            &multi,
        );
        if let Some(id) = opt(case, "error") {
            assert_eq!(result.unwrap_err().id, id.as_str().unwrap(), "{what}");
            continue;
        }
        let r = result.unwrap();
        let e = get(case, "expect");
        if let Some(v) = opt(e, "selectedIntervals") {
            assert_eq!(r.selected_intervals, usizes(v), "{what}");
        }
        if let Some(v) = opt(e, "selected") {
            assert_eq!(r.selected, usizes(v), "{what}");
        }
        if let Some(v) = opt(e, "evaluated") {
            assert_eq!(r.records.len(), v.as_f64().unwrap() as usize, "{what}");
        }
        if let Some(v) = opt(e, "bestScoreBelow") {
            assert!(
                r.best_score < v.as_f64().unwrap(),
                "{what}: {}",
                r.best_score
            );
        }
        if let Some(v) = opt(e, "bestScoreIsMinCvOver") {
            let mut best = f64::INFINITY;
            for subset in v.as_array().unwrap() {
                let cols = usizes(subset);
                let rows: Vec<f64> = (0..x.rows)
                    .flat_map(|i| cols.iter().map(|&j| x.get(i, j)).collect::<Vec<_>>())
                    .collect();
                let sub = Mat::new(x.rows, cols.len(), rows).unwrap();
                let cv = cross_validate_pls(&sub, &y, &folds, 3, false).unwrap();
                best = cv.rmsecv.iter().fold(best, |m, v| m.min(*v));
            }
            assert!(
                (r.best_score - best).abs() <= get(e, "absTol").as_f64().unwrap(),
                "{what}"
            );
        }
        if let Some(v) = opt(e, "selectedHas") {
            assert!(
                r.selected.contains(&(v.as_f64().unwrap() as usize)),
                "{what}"
            );
            for j in usizes(get(e, "selectedLacks")) {
                assert!(!r.selected.contains(&j), "{what}");
            }
        }
        if let Some(v) = opt(e, "interval") {
            let pair = v.as_array().unwrap();
            assert_eq!(
                r.intervals[pair[0].as_f64().unwrap() as usize],
                usizes(&pair[1]),
                "{what}"
            );
            let max = get(e, "selectedMax").as_f64().unwrap() as usize;
            assert!(r.selected.iter().all(|&j| j <= max), "{what}");
            assert!(r.rows.iter().any(|row| !row.row.passed), "{what}");
        }
        if opt(e, "uniqueSelected").is_some() {
            let mut u = r.selected.clone();
            u.dedup();
            assert_eq!(u, r.selected, "{what}");
            assert_eq!(r.support.iter().filter(|v| **v).count(), r.selected.len());
        }
    }
}

#[test]
fn windows_against_patworks_tests() {
    let fixture = load("tests/fixtures/plsfam_patworks.json");
    for case in get(&fixture, "windows").as_array().unwrap() {
        let what = name(case);
        let p = get(case, "p").as_f64().unwrap() as usize;
        let e = get(case, "expect");
        if let Some(c) = opt(e, "count") {
            let steps = interval_steps(
                p,
                &usizes(get(case, "widths")),
                &vec_of(get(case, "steps")),
                &WindowSpec::default(),
                None,
                None,
            )
            .unwrap();
            assert_eq!(steps.len(), c.as_f64().unwrap() as usize, "{what}");
            continue;
        }
        let axis = vec_of(get(case, "axis"));
        let units = get(case, "units").as_str();
        let spec = window_spec(case);
        let w = interval_windows(p, &spec, Some(&axis), units).unwrap();
        let expected: Vec<Vec<usize>> = get(e, "windows")
            .as_array()
            .unwrap()
            .iter()
            .map(usizes)
            .collect();
        assert_eq!(w.windows, expected, "{what}");
        let with_width = WindowSpec {
            width: Some(2),
            ..spec
        };
        assert_eq!(
            interval_windows(p, &with_width, Some(&axis), units)
                .unwrap_err()
                .id,
            get(e, "withWidthError").as_str().unwrap()
        );
    }
}

#[test]
fn interval_searches_against_numpy() {
    let fixture = load("tests/fixtures/plsfam_reference.json");
    let b = beer();
    let mut worst = Worst::default();
    for case in get(&fixture, "intervalSearch").as_array().unwrap() {
        let what = name(case);
        let mut options = path_options(case);
        if options.scoring == "r2" {
            options.direction = Some(Direction::Maximize);
        }
        let spec = window_spec(case);
        let folds = usizes(get(case, "folds"));
        let recipes = recipe(get(case, "recipe").as_str().unwrap());
        let r = interval_pls_search(
            &b.x,
            &b.y,
            Some(&b.axis),
            Some("nm"),
            &spec,
            &recipes,
            None,
            HeldOut::FoldIds(&folds),
            &options,
        )
        .unwrap();
        assert_eq!(
            r.best_interval,
            get(case, "bestWindow").as_f64().unwrap() as usize,
            "{what}"
        );
        assert_eq!(
            r.best_components,
            get(case, "bestComponents").as_f64().unwrap() as usize,
            "{what}"
        );
        worst.close(
            &format!("{what} best"),
            r.best_score,
            get(case, "bestScore").as_f64().unwrap(),
            1e-10,
        );
        if let Some(w) = opt(case, "windows") {
            let expected: Vec<Vec<usize>> = w.as_array().unwrap().iter().map(usizes).collect();
            assert_eq!(r.intervals, expected, "{what}");
        }
        let a = options.components.len();
        for row in get(case, "table").as_array().unwrap() {
            let k = get(row, "window").as_f64().unwrap() as usize;
            let candidate = r.candidates.iter().position(|c| c.0 == k).unwrap();
            for (c, s) in get(row, "scores").as_array().unwrap().iter().enumerate() {
                let got = &r.path.rows[candidate * a + c];
                match s {
                    Value::Null => assert!(!got.passed, "{what} window {k} count {}", c + 1),
                    v => worst.close(
                        &format!("{what} window {k} count {}", c + 1),
                        got.selection_score,
                        v.as_f64().unwrap(),
                        1e-10,
                    ),
                }
            }
        }
        worst.all(
            &format!("{what} OOF"),
            &r.path.best_predictions,
            &vec_of(get(case, "bestPredictions")),
            1e-10,
        );
        if let Some(t) = opt(case, "testPredictions") {
            // The refit: the recipe on all rows, the window, PLS.
            let recipe = recipes.first().cloned().unwrap_or_default();
            let (fitted, xf) = recipe.fit_transform(&b.x, &b.y, Some(&b.axis)).unwrap();
            let pick = |m: &Mat| {
                let rows: Vec<f64> = (0..m.rows)
                    .flat_map(|i| r.selected.iter().map(move |&j| m.get(i, j)))
                    .collect();
                Mat::new(m.rows, r.selected.len(), rows).unwrap()
            };
            let model = Pls::fit(&pick(&xf), &b.y, r.best_components, options.scale).unwrap();
            let pred = model
                .predict(&pick(&fitted.transform(&b.x_test).unwrap()))
                .unwrap();
            worst.all(&format!("{what} test"), &pred, &vec_of(t), 1e-10);
        }
    }
    for case in get(&fixture, "multiSearch").as_array().unwrap() {
        let what = name(case);
        let options = path_options(case);
        let r = multi_interval_pls_search(
            &b.x,
            &b.y,
            None,
            None,
            &window_spec(case),
            &recipe("snv"),
            None,
            HeldOut::FoldIds(&usizes(get(case, "folds"))),
            &options,
            &multi_options(case),
        )
        .unwrap();
        assert_eq!(
            r.selected_intervals,
            usizes(get(case, "selectedIntervals")),
            "{what}"
        );
        assert_eq!(r.selected, usizes(get(case, "selected")), "{what}");
        assert_eq!(
            r.best_components,
            get(case, "bestComponents").as_f64().unwrap() as usize,
            "{what}"
        );
        assert_eq!(
            r.records.len(),
            get(case, "evaluated").as_f64().unwrap() as usize,
            "{what}"
        );
        worst.close(
            &format!("{what} best"),
            r.best_score,
            get(case, "bestScore").as_f64().unwrap(),
            1e-10,
        );
        for (got, rec) in r
            .records
            .iter()
            .zip(get(case, "records").as_array().unwrap())
        {
            assert_eq!(
                got.intervals,
                usizes(get(rec, "intervals")),
                "{what}: evaluation order"
            );
            worst.close(
                &format!("{what} {:?}", got.intervals),
                got.best_score,
                get(rec, "bestScore").as_f64().unwrap(),
                1e-10,
            );
        }
    }
    println!(
        "interval searches vs NumPy: worst {:e} at {}",
        worst.0, worst.1
    );
}

#[test]
fn interval_selector_pipelines_against_numpy() {
    let fixture = load("tests/fixtures/plsfam_reference.json");
    let b = beer();
    let mut worst = Worst::default();
    for case in get(&fixture, "intervalSelector").as_array().unwrap() {
        let strategy = get(case, "strategy").as_str().unwrap();
        let json = format!(
            r#"[{{"step":"SNV"}},{{"step":"IntervalPLSSelector","Strategy":"{strategy}","Width":100,"Components":[1,2,3,4,5]}}]"#
        );
        let chain = Chain::from_json(&Value::parse(&json).unwrap()).unwrap();
        let folds = usizes(get(case, "folds"));
        let cv = cross_validate_chain(
            &b.x,
            &b.y,
            Some(&b.axis),
            &chain,
            &folds,
            &CvModel::Pls { scale: false },
            3,
        )
        .unwrap();
        worst.all(
            &format!("{strategy} OOF"),
            cv.out_of_fold_predictions.row(2),
            &vec_of(get(case, "predictions")),
            1e-10,
        );
    }
    let steps = get(&fixture, "intervalSteps");
    let got = interval_steps(
        926,
        &usizes(get(steps, "widths")),
        &[],
        &WindowSpec::default(),
        None,
        None,
    )
    .unwrap();
    let expected: Vec<Vec<usize>> = get(steps, "windows")
        .as_array()
        .unwrap()
        .iter()
        .map(usizes)
        .collect();
    assert_eq!(got, expected);
    println!(
        "IntervalPLSSelector pipelines vs NumPy: worst {:e} at {}",
        worst.0, worst.1
    );
}

#[test]
fn selection_narrower_on_all_rows_than_in_every_fold_still_cross_validates() {
    // PATworks' crossValidate fits the training folds only: PLS(3) after a
    // VIP threshold keeping >= 3 variables in every fold but 2 on all rows is
    // cross-validated; RMSEC (the all-rows refit) is then undefined.
    let fixture = load("tests/fixtures/plsfam_reference.json");
    let c = get(&fixture, "foldWidthCase");
    let x = mat(get(c, "X"));
    let y = vec_of(get(c, "y"));
    let json = format!(
        r#"[{{"step":"FoldPLSSelector","Threshold":{},"SupportModel":{{"NumComponents":1}}}}]"#,
        get(c, "threshold").as_f64().unwrap()
    );
    let chain = Chain::from_json(&Value::parse(&json).unwrap()).unwrap();
    let folds = usizes(get(c, "folds"));
    let cv = cross_validate_chain(
        &x,
        &y,
        None,
        &chain,
        &folds,
        &CvModel::Pls { scale: false },
        3,
    )
    .unwrap();
    let mut worst = Worst::default();
    worst.all(
        "OOF",
        cv.out_of_fold_predictions.row(2),
        &vec_of(get(c, "predictions")),
        1e-10,
    );
    assert!(
        cv.rmsec[2].is_nan(),
        "RMSEC with 3 LV on a 2-variable selection"
    );
    let (fitted, _) = chain.fit_transform(&x, &y, None).unwrap();
    assert_eq!(fitted.layout.columns, Some(usizes(get(c, "allRowsKept"))));
    println!("selection narrower on all rows: worst {:e}", worst.0);
}
