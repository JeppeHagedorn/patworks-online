//! The model-selection workflows against two references:
//!
//! - `workflows_patworks.json` (tools/extract_workflow_fixtures.py): the
//!   cases of PATworks' MATLAB tests of randomizationTest, permutationTest,
//!   gridSearch (with crossValidate's scoring) and stepGrid's equivalent
//!   filters, with their tolerances and error identifiers; the callbacks of
//!   those tests are written out here from the quoted MATLAB lines;
//! - `workflows_reference.json` (tools/make_workflow_reference.py): an
//!   independent NumPy / SciPy / ikpls recomputation on beer: grid searches
//!   with several scorings and weights, nested validation, permutation tests
//!   (row orders from NumPy's RandomState, MATLAB's mt19937ar) and
//!   randomization tests.
//!
//! The searches' loops live in `web/patworks.js` (tools/check_workflows.mjs
//! runs them end to end); here they are composed from the core pieces they
//! call (`search::GridSearch`, `cv_score`, `rank`, `PreparedCv`,
//! `permutation::Exchangeability`, `randomization_test`).
//!
//! Tolerances (absolute, relative to the value above 1): predictions 1e-10
//! % Plato and scores 1e-11 (IKPLS and SciPy against the port differ by
//! about 1e-13); null values of the
//! randomization test 1e-12 relative to their largest magnitude (the sign
//! sums are accumulated in a different order); row orders, ranks, chosen
//! candidates and p-values exactly. Run with `--nocapture` to print the
//! observed differences.

mod common;

use common::{flat, load, load_beer, matrix};
use patworks_core::json::Value as CoreValue;
use patworks_core::mt19937::Mt19937;
use patworks_core::permutation::{
    p_value, randomization_test, Exchangeability, Loss, RandomizationOptions, Tail,
};
use patworks_core::pipeline::Preprocessing;
use patworks_core::search::{
    cv_score, maximizes, rank, Aggregation, Candidate, Folds, GridSearch, PreparedCv,
};
use patworks_core::splits::{make_fold_ids, SplitMethod};
use patworks_core::{CvModel, Mat, Pls, RegressionOptions};
use serde_json::Value;

/// Largest difference seen, with what it was.
#[derive(Default)]
struct Worst(f64, String);

impl Worst {
    fn check(&mut self, what: &str, actual: f64, expected: f64, tol: f64) {
        if expected.is_nan() {
            assert!(actual.is_nan(), "{what}: expected NaN, got {actual}");
            return;
        }
        // Absolute below 1, relative above (an R² of -68 has fewer decimals).
        let diff = (actual - expected).abs() / expected.abs().max(1.0);
        assert!(
            diff <= tol,
            "{what}: {actual} vs {expected} (difference {diff:e})"
        );
        if diff > self.0 {
            *self = Worst(diff, what.to_string());
        }
    }

    fn report(&self, title: &str) {
        println!("{title}: worst difference {:.2e} ({})", self.0, self.1);
    }
}

fn number(v: &Value) -> f64 {
    v.as_f64().unwrap_or(f64::NAN)
}

/// A vector or a matrix (rows) as a Mat; a flat list is one column.
fn mat_of(v: &Value) -> Mat {
    let rows = v.as_array().unwrap();
    if rows.iter().all(Value::is_array) {
        matrix(v)
    } else {
        Mat::new(rows.len(), 1, flat(v)).unwrap()
    }
}

/// Labels (strings or numbers) as numbers coded by first appearance.
fn label_codes(v: &Value) -> Option<Vec<u64>> {
    let items = v.as_array()?;
    let text: Vec<String> = items.iter().map(Value::to_string).collect();
    let mut seen: Vec<&String> = Vec::new();
    Some(
        text.iter()
            .map(|t| match seen.iter().position(|s| *s == t) {
                Some(k) => k as u64,
                None => {
                    seen.push(t);
                    (seen.len() - 1) as u64
                }
            })
            .collect(),
    )
}

fn core_steps(steps: &Value) -> Preprocessing {
    Preprocessing::from_json(&CoreValue::parse(&steps.to_string()).unwrap()).unwrap()
}

fn model_of(name: &str) -> CvModel {
    match name {
        "pls" => CvModel::Pls { scale: false },
        "pcr" => CvModel::Pcr(RegressionOptions::default()),
        "mlr" => CvModel::Mlr(RegressionOptions::default()),
        other => panic!("model {other}"),
    }
}

fn randomization_options(o: &Value) -> RandomizationOptions {
    let mut options = RandomizationOptions::default();
    if let Some(groups) = o.get("groups").and_then(label_codes) {
        options.groups = Some(groups);
    }
    match o.get("loss").and_then(Value::as_str) {
        Some("absolute") => options.loss = Loss::Absolute,
        Some("squared") | None => {}
        Some(other) => panic!("loss {other}"),
    }
    options.tail = match o.get("tail").and_then(Value::as_str) {
        Some("left") => Tail::Left,
        Some("right") => Tail::Right,
        _ => Tail::Both,
    };
    if let Some(n) = o.get("numPermutations").and_then(Value::as_u64) {
        options.num_permutations = n as usize;
    }
    if let Some(s) = o.get("seed").and_then(Value::as_u64) {
        options.seed = s as u32;
    }
    options
}

#[test]
fn patworks_randomization_test_cases() {
    let fixture = load("workflows_patworks.json");
    let mut worst = Worst::default();
    let mut ran = 0;
    for case in fixture["randomizationTest"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let options = &case["options"];
        // A missing (NaN) group label cannot be a number here: JavaScript
        // refuses it before the engine (tools/check_workflows.mjs).
        if options["groups"]
            .as_array()
            .is_some_and(|g| g.iter().any(Value::is_null))
        {
            continue;
        }
        let result = randomization_test(
            &mat_of(&case["y"]),
            &mat_of(&case["a"]),
            &mat_of(&case["b"]),
            &randomization_options(options),
        );
        ran += 1;
        if let Some(id) = case.get("error").and_then(Value::as_str) {
            assert_eq!(result.unwrap_err().id, id, "{name}");
            continue;
        }
        let r = result.unwrap();
        let e = &case["expect"];
        let tol = number(&case["absTol"]);
        if let Some(v) = e.get("exact") {
            assert_eq!(r.exact, v.as_bool().unwrap(), "{name}");
        }
        for (key, value) in [
            ("numUnits", r.num_units),
            ("numSamples", r.num_samples),
            ("numPermutations", r.num_permutations),
        ] {
            if let Some(v) = e.get(key) {
                assert_eq!(value as u64, v.as_u64().unwrap(), "{name} {key}");
            }
        }
        for (key, value) in [
            ("difference", &r.difference),
            ("scoreA", &r.score_a),
            ("scoreB", &r.score_b),
            ("pValue", &r.p_value),
        ] {
            if let Some(v) = e.get(key) {
                let expected = flat(v);
                assert_eq!(expected.len(), value.len(), "{name} {key}");
                for (a, x) in value.iter().zip(&expected) {
                    worst.check(&format!("{name} {key}"), *a, *x, tol);
                }
            }
        }
        if let Some(v) = e.get("sortedNull") {
            let mut null = r.null.data.clone();
            null.sort_by(f64::total_cmp);
            for (a, x) in null.iter().zip(flat(v)) {
                worst.check(&format!("{name} null"), *a, x, tol);
            }
        }
        if let Some(v) = e.get("nullSize") {
            assert_eq!(
                [r.null.rows, r.null.cols],
                [
                    v[0].as_u64().unwrap() as usize,
                    v[1].as_u64().unwrap() as usize
                ]
            );
        }
        if let Some(v) = e.get("nullMean") {
            let mean = r.null.data.iter().sum::<f64>() / r.null.data.len() as f64;
            assert!(
                (mean - number(&v[0])).abs() <= number(&v[1]),
                "{name} mean {mean}"
            );
        }
        if let Some(v) = e.get("nullVarRel") {
            let n = r.null.data.len() as f64;
            let mean = r.null.data.iter().sum::<f64>() / n;
            let var = r.null.data.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / (n - 1.0);
            assert!(
                (var - number(&v[0])).abs() <= number(&v[1]) * number(&v[0]),
                "{name} var {var}"
            );
        }
        if e.get("repeatable").is_some() {
            let again = randomization_test(
                &mat_of(&case["y"]),
                &mat_of(&case["a"]),
                &mat_of(&case["b"]),
                &randomization_options(options),
            )
            .unwrap();
            assert_eq!(again.null.data, r.null.data, "{name}");
        }
    }
    assert!(ran >= 17);
    worst.report("PATworks randomizationTest cases");
}

/// The tests' workflow callbacks, from the MATLAB lines in the fixture:
/// dotScore `X(:,1).'*y(:,1)` and `sum((X-y).^2)`; the "As" forms return
/// them with a named Scoring.
fn statistic(name: &str, x: &[f64], y: &[f64]) -> (f64, &'static str) {
    let dot: f64 = x.iter().zip(y).map(|(a, b)| a * b).sum();
    let sse: f64 = x.iter().zip(y).map(|(a, b)| (a - b) * (a - b)).sum();
    match name {
        "dot" => (dot, ""),
        "sse" => (sse, ""),
        "sseAsRmse" => (sse, "rmse"),
        "dotAsR2" => (dot, "r2"),
        other => panic!("statistic {other}"),
    }
}

fn codes_or_none(v: &Value) -> Option<Vec<u64>> {
    v.as_array()
        .map(|items| items.iter().map(|i| i.as_u64().unwrap()).collect())
}

#[test]
fn patworks_permutation_test_cases() {
    let fixture = load("workflows_patworks.json");
    for case in fixture["permutationTest"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let options = &case["options"];
        if case["statistic"] == "crossValidatePls" {
            let x = matrix(&case["X"]);
            let y = flat(&case["y"]);
            let ids: Vec<usize> = flat(&case["foldIds"]).iter().map(|v| *v as usize).collect();
            let prepared = PreparedCv::new(&x, None, &Preprocessing::default(), &ids).unwrap();
            let folds = Folds::new(&ids).unwrap();
            let stat = |y: &[f64]| {
                let p = prepared.run(y, &CvModel::Pls { scale: false }, 1).unwrap();
                cv_score(y, p.row(0), &folds, "rmse", Aggregation::Pooled, None)
                    .unwrap()
                    .score
            };
            let observed = stat(&y);
            let ex = Exchangeability::new(y.len(), None, None).unwrap();
            let mut stream = Mt19937::matlab(options["seed"].as_u64().unwrap() as u32);
            let count = options["numPermutations"].as_u64().unwrap() as usize;
            let null: Vec<f64> = (0..count)
                .map(|_| {
                    let rows = ex.draw(&mut stream);
                    stat(&rows.iter().map(|r| y[*r]).collect::<Vec<_>>())
                })
                .collect();
            assert!(!maximizes("rmse").unwrap(), "{name}: rmse is minimised");
            let (extreme, p) = p_value(observed, &null, false);
            assert_eq!(
                p,
                (1 + null.iter().filter(|v| **v <= observed).count()) as f64 / 5.0
            );
            assert_eq!(extreme + 1, (p * 5.0).round() as usize);
            continue;
        }
        let x = flat(&case["x"]);
        let y = flat(&case["y"]);
        let n = x.len();
        let blocks = codes_or_none(&options["exchangeabilityBlocks"]);
        let groups = codes_or_none(&options["groups"]);
        let ex = Exchangeability::new(n, blocks.as_deref(), groups.as_deref());
        let error = case.get("error").and_then(Value::as_str);
        let ex = match (ex, error) {
            (Err(e), Some(id)) => {
                assert_eq!(e.id, id, "{name}");
                continue;
            }
            (ex, _) => ex.unwrap(),
        };
        let rows: Vec<Vec<usize>> = match case["permutations"].as_array() {
            Some(list) => list
                .iter()
                .map(|r| flat(r).iter().map(|v| *v as usize).collect())
                .collect(),
            None => {
                let mut stream = Mt19937::matlab(options["seed"].as_u64().unwrap_or(2300) as u32);
                let count = options["numPermutations"].as_u64().unwrap_or(199) as usize;
                (0..count).map(|_| ex.draw(&mut stream)).collect()
            }
        };
        let checked: Result<(), _> = rows.iter().try_for_each(|r| ex.check(r));
        if let Some(id) = error {
            match checked {
                Err(e) => assert_eq!(e.id, id, "{name}"),
                // MissingDirection is decided by the JavaScript layer.
                Ok(()) => assert_eq!(id, "patworks:modelSelection:MissingDirection", "{name}"),
            }
            continue;
        }
        checked.unwrap();
        let kind = case["statistic"].as_str().unwrap();
        let (observed, scoring) = statistic(kind, &x, &y);
        let null: Vec<f64> = rows
            .iter()
            .map(|r| statistic(kind, &x, &r.iter().map(|i| y[*i]).collect::<Vec<_>>()).0)
            .collect();
        let maximize = match options["direction"].as_str() {
            Some(d) => d == "maximize",
            None => maximizes(scoring).unwrap(),
        };
        let (_, p) = p_value(observed, &null, maximize);
        let e = &case["expect"];
        if let Some(v) = e.get("observed") {
            assert_eq!(observed, number(v), "{name}");
        }
        if let Some(v) = e.get("null") {
            assert_eq!(null, flat(v), "{name}");
        }
        if let Some(v) = e.get("pValue") {
            assert!((p - number(v)).abs() <= 1e-15, "{name}: p {p}");
        }
        if let Some(v) = e.get("permutations") {
            let expected: Vec<Vec<usize>> = v
                .as_array()
                .unwrap()
                .iter()
                .map(|r| flat(r).iter().map(|x| *x as usize).collect())
                .collect();
            assert_eq!(rows, expected, "{name}");
        }
        if let Some(v) = e.get("direction") {
            assert_eq!(
                if maximize { "maximize" } else { "minimize" },
                v.as_str().unwrap(),
                "{name}"
            );
        }
        if let Some(v) = e.get("numEvaluations") {
            assert_eq!(rows.len() + 1, v.as_u64().unwrap() as usize, "{name}");
        }
        if e.get("repeatable").is_some() {
            let mut stream = Mt19937::matlab(options["seed"].as_u64().unwrap() as u32);
            let again: Vec<Vec<usize>> = (0..rows.len()).map(|_| ex.draw(&mut stream)).collect();
            assert_eq!(again, rows, "{name}");
        }
    }
}

/// Fit `steps` + PLS(`count`) on the rows `train` and predict `test`.
fn refit_predict(
    x: &Mat,
    y: &[f64],
    steps: &Preprocessing,
    model: &CvModel,
    count: usize,
    train: &[usize],
    test: &Mat,
) -> Vec<f64> {
    let (fitted, xt) = steps.fit_transform(&x.select_rows(train), None).unwrap();
    let yt: Vec<f64> = train.iter().map(|i| y[*i]).collect();
    let xs = fitted.transform(test).unwrap();
    match model {
        CvModel::Pls { scale } => Pls::fit(&xt, &yt, count, *scale)
            .unwrap()
            .predict_with(&xs, count)
            .unwrap(),
        CvModel::Pcr(o) => patworks_core::Pcr::fit(&xt, &yt, count, *o)
            .unwrap()
            .predict_with(&xs, count)
            .unwrap(),
        CvModel::Mlr(o) => patworks_core::Mlr::fit(&xt, &yt, *o)
            .unwrap()
            .predict(&xs)
            .unwrap(),
    }
}

#[test]
fn patworks_grid_search_cases() {
    let fixture = load("workflows_patworks.json");
    let grid = &fixture["gridSearch"];
    let data = &grid["regressionData"];
    let x = matrix(&data["X"]);
    let y = flat(&data["y"]);
    let ids: Vec<usize> = flat(&data["foldIds"]).iter().map(|v| *v as usize).collect();
    let folds = Folds::new(&ids).unwrap();
    // componentPipeline: StandardScaler(WithStd=false), PLS(Scale=false).
    let steps = Preprocessing::from_json(
        &CoreValue::parse(r#"[{"step":"StandardScaler","WithStd":false}]"#).unwrap(),
    )
    .unwrap();
    let all: Vec<usize> = (0..y.len()).collect();
    for case in grid["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let options = &case["options"];
        let scoring = options["scoring"].as_str().unwrap_or("rmse");
        if case.get("error").is_some() {
            // Construction (a factory error) and direction checks happen
            // before the engine: tools/check_workflows.mjs runs these.
            continue;
        }
        let counts: Vec<i64> = case["components"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c.as_i64().unwrap())
            .collect();
        // A component count below 1 is the test's failing factory.
        let built: Vec<usize> = (0..counts.len()).filter(|k| counts[*k] >= 1).collect();
        let candidates: Vec<Candidate> = built
            .iter()
            .map(|k| Candidate {
                preprocessing: steps.clone(),
                model: CvModel::Pls { scale: false },
                components: counts[*k] as usize,
            })
            .collect();
        let mut search =
            GridSearch::new(x.clone(), y.clone(), None, ids.clone(), candidates).unwrap();
        search.run();
        let weights = options.get("weights").map(flat);
        let mut scores = vec![f64::NAN; counts.len()];
        let mut means = vec![f64::NAN; counts.len()];
        for (j, k) in built.iter().enumerate() {
            let p = search.outcome(j).unwrap().as_ref().unwrap();
            let (score, mean) = if scoring == "meanAbs" {
                // mean(abs(truth - prediction)) of every fold and pooled.
                let f = |rows: &[usize]| {
                    rows.iter().map(|i| (y[*i] - p[*i]).abs()).sum::<f64>() / rows.len() as f64
                };
                let order: Vec<usize> = folds.test.iter().flatten().copied().collect();
                (
                    f(&order),
                    folds.test.iter().map(|r| f(r)).sum::<f64>() / 3.0,
                )
            } else {
                let s = cv_score(
                    &y,
                    p,
                    &folds,
                    scoring,
                    Aggregation::Pooled,
                    weights.as_deref(),
                )
                .unwrap();
                if let Some(callback) = case["expect"].get("foldScoresEqualCallback") {
                    assert_eq!(callback, "weightedRmse");
                    let w = weights.as_ref().unwrap();
                    for (f, rows) in folds.test.iter().enumerate() {
                        let num: f64 = rows.iter().map(|i| w[*i] * (y[*i] - p[*i]).powi(2)).sum();
                        let den: f64 = rows.iter().map(|i| w[*i]).sum();
                        assert!(
                            (s.folds[f] - (num / den).sqrt()).abs() <= 1e-12,
                            "{name} fold {f}"
                        );
                    }
                }
                (s.score, s.mean)
            };
            scores[*k] = score;
            means[*k] = mean;
        }
        let maximize = match options["direction"].as_str() {
            Some(d) => d == "maximize",
            None => maximizes(scoring).unwrap(),
        };
        let (best, ranks) = rank(&scores, maximize).unwrap();
        let e = &case["expect"];
        if let Some(v) = e.get("bestIndex") {
            assert_eq!(best as u64, v.as_u64().unwrap(), "{name}");
        }
        if let Some(v) = e.get("bestScoreBelow") {
            assert!(scores[best] < number(v), "{name}: {}", scores[best]);
        }
        if let Some(v) = e.get("bestScore") {
            assert!(
                (scores[best] - number(&v[0])).abs() <= number(&v[1]),
                "{name}: {}",
                scores[best]
            );
        }
        if let Some(v) = e.get("direction") {
            assert_eq!(
                if maximize { "maximize" } else { "minimize" },
                v.as_str().unwrap()
            );
        }
        if e.get("meanScoreDecreases").is_some() {
            assert!(means[0] > means[1], "{name}");
        }
        if e.get("equalMeanScores").is_some() {
            assert_eq!(means[0], means[1], "{name}");
        }
        if let Some(v) = e.get("ranks") {
            let expected: Vec<Option<usize>> = v
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r.as_u64().map(|r| r as usize))
                .collect();
            assert_eq!(ranks, expected, "{name}");
        }
        if e.get("failedMeanScoreNaN").is_some() {
            assert!(means[0].is_nan());
        }
        if let Some(v) = e.get("refitPredictsWithin") {
            let count = counts[best] as usize;
            let p = refit_predict(
                &x,
                &y,
                &steps,
                &CvModel::Pls { scale: false },
                count,
                &all,
                &x,
            );
            for (a, b) in p.iter().zip(&y) {
                assert!((a - b).abs() <= number(v), "{name}: refit {a} vs {b}");
            }
        }
    }
    // Leave-one-out R² (ChemometricCVTest): undefined fold scores, pooled 1.
    let loo = &grid["leaveOneOut"];
    let x = matrix(&loo["X"]);
    let y = flat(&loo["y"]);
    let ids: Vec<usize> = flat(&loo["foldIds"]).iter().map(|v| *v as usize).collect();
    let candidate = Candidate {
        preprocessing: Preprocessing::default(),
        model: CvModel::Pls { scale: false },
        components: 1,
    };
    let mut search = GridSearch::new(x, y.clone(), None, ids.clone(), vec![candidate]).unwrap();
    search.run();
    let p = search.outcome(0).unwrap().as_ref().unwrap();
    let s = cv_score(
        &y,
        p,
        &Folds::new(&ids).unwrap(),
        "r2",
        Aggregation::Pooled,
        None,
    )
    .unwrap();
    assert!(s.folds.iter().all(|v| v.is_nan()) && s.mean.is_nan());
    assert!((s.score - 1.0).abs() <= 1e-12, "{}", s.score);
}

#[test]
fn reference_grid_searches_on_beer() {
    let fixture = load("workflows_reference.json");
    let beer = load_beer();
    let x = matrix(&beer["calibration"]["X"]);
    let y = flat(&beer["calibration"]["y"]);
    let mut predictions = Worst::default();
    let mut scores = Worst::default();
    for case in fixture["gridSearch"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let ids: Vec<usize> = flat(&case["foldIds"]).iter().map(|v| *v as usize).collect();
        let method = case["split"]["method"].as_str().unwrap();
        let k = case["split"]["folds"].as_u64().unwrap() as usize;
        let split = match method {
            "venetian" => SplitMethod::Venetian { block_size: 1 },
            _ => SplitMethod::Contiguous,
        };
        assert_eq!(
            make_fold_ids(y.len(), split, k).unwrap(),
            ids,
            "{name}: folds"
        );
        let candidates: Vec<Candidate> = case["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| Candidate {
                preprocessing: core_steps(&c["steps"]),
                model: model_of(c["model"].as_str().unwrap()),
                components: c["components"].as_u64().unwrap() as usize,
            })
            .collect();
        let count = candidates.len();
        let mut search =
            GridSearch::new(x.clone(), y.clone(), None, ids.clone(), candidates).unwrap();
        assert!(search.num_units() <= count);
        search.run();
        let folds = Folds::new(&ids).unwrap();
        let ours: Vec<Vec<f64>> = (0..count)
            .map(|j| search.outcome(j).unwrap().clone().unwrap())
            .collect();
        for (j, expected) in case["predictions"].as_array().unwrap().iter().enumerate() {
            for (a, b) in ours[j].iter().zip(flat(expected)) {
                predictions.check(&format!("{name} candidate {j}"), *a, b, 1e-10);
            }
        }
        for scoring in case["scorings"].as_array().unwrap() {
            let metric = scoring["scoring"].as_str().unwrap();
            let aggregation = match scoring["aggregation"].as_str().unwrap() {
                "pooled" => Aggregation::Pooled,
                _ => Aggregation::MeanFold,
            };
            let weights = scoring["weights"]
                .as_array()
                .map(|_| flat(&scoring["weights"]));
            let mut selection = Vec::new();
            for (j, expected) in scoring["scores"].as_array().unwrap().iter().enumerate() {
                let s = cv_score(
                    &y,
                    &ours[j],
                    &folds,
                    metric,
                    aggregation,
                    weights.as_deref(),
                )
                .unwrap();
                let what = format!("{name} {metric} {:?} candidate {j}", aggregation);
                scores.check(&what, s.score, number(&expected["score"]), 1e-11);
                scores.check(&what, s.pooled, number(&expected["pooled"]), 1e-11);
                scores.check(&what, s.mean, number(&expected["mean"]), 1e-11);
                for (a, b) in s.folds.iter().zip(flat(&expected["folds"])) {
                    scores.check(&what, *a, b, 1e-11);
                }
                selection.push(s.score);
            }
            let (best, ranks) = rank(&selection, maximizes(metric).unwrap()).unwrap();
            assert_eq!(
                best as u64,
                scoring["bestIndex"].as_u64().unwrap(),
                "{name} {metric}"
            );
            let expected: Vec<Option<usize>> = flat(&scoring["ranks"])
                .iter()
                .map(|r| Some(*r as usize))
                .collect();
            assert_eq!(ranks, expected, "{name} {metric} ranks");
        }
    }
    predictions.report("grid search out-of-fold predictions (% Plato)");
    scores.report("grid search scores");
}

#[test]
fn reference_nested_validation_on_beer() {
    let fixture = load("workflows_reference.json");
    let beer = load_beer();
    let x = matrix(&beer["calibration"]["X"]);
    let y = flat(&beer["calibration"]["y"]);
    let n = y.len();
    let mut worst = Worst::default();
    for case in fixture["nestedValidate"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let outer_k = case["outer"]["folds"].as_u64().unwrap() as usize;
        let inner_k = case["inner"]["folds"].as_u64().unwrap() as usize;
        let outer = match case["outer"]["method"].as_str().unwrap() {
            "venetian" => make_fold_ids(n, SplitMethod::Venetian { block_size: 1 }, outer_k),
            _ => make_fold_ids(n, SplitMethod::Contiguous, outer_k),
        }
        .unwrap();
        let candidates: Vec<Candidate> = case["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| Candidate {
                preprocessing: core_steps(&c["steps"]),
                model: model_of(c["model"].as_str().unwrap()),
                components: c["components"].as_u64().unwrap() as usize,
            })
            .collect();
        let mut predicted = vec![0.0; n];
        for (f, expected) in case["outerFolds"].as_array().unwrap().iter().enumerate() {
            let train: Vec<usize> = (0..n).filter(|i| outer[*i] != f).collect();
            let test: Vec<usize> = (0..n).filter(|i| outer[*i] == f).collect();
            // The search sees the outer training rows only.
            let xt = x.select_rows(&train);
            let yt: Vec<f64> = train.iter().map(|i| y[*i]).collect();
            let inner = make_fold_ids(
                train.len(),
                SplitMethod::Venetian { block_size: 1 },
                inner_k,
            )
            .unwrap();
            assert_eq!(
                inner,
                flat(&expected["innerFoldIds"])
                    .iter()
                    .map(|v| *v as usize)
                    .collect::<Vec<_>>()
            );
            let mut search =
                GridSearch::new(xt, yt.clone(), None, inner.clone(), candidates.clone()).unwrap();
            search.run();
            let folds = Folds::new(&inner).unwrap();
            let selection: Vec<f64> = (0..candidates.len())
                .map(|j| {
                    cv_score(
                        &yt,
                        search.outcome(j).unwrap().as_ref().unwrap(),
                        &folds,
                        "rmse",
                        Aggregation::Pooled,
                        None,
                    )
                    .unwrap()
                    .score
                })
                .collect();
            for (j, s) in flat(&expected["innerScores"]).iter().enumerate() {
                worst.check(
                    &format!("{name} outer {f} inner score {j}"),
                    selection[j],
                    *s,
                    1e-11,
                );
            }
            let (best, _) = rank(&selection, false).unwrap();
            assert_eq!(
                best as u64,
                expected["bestIndex"].as_u64().unwrap(),
                "{name} outer fold {f}"
            );
            let c = &candidates[best];
            let p = refit_predict(
                &x,
                &y,
                &c.preprocessing,
                &c.model,
                c.components,
                &train,
                &x.select_rows(&test),
            );
            for (k, i) in test.iter().enumerate() {
                predicted[*i] = p[k];
            }
        }
        for (a, b) in predicted.iter().zip(flat(&case["predictions"])) {
            worst.check(&format!("{name} outer prediction"), *a, b, 1e-10);
        }
        let s = cv_score(
            &y,
            &predicted,
            &Folds::new(&outer).unwrap(),
            "rmse",
            Aggregation::Pooled,
            None,
        )
        .unwrap();
        worst.check(
            &format!("{name} pooled"),
            s.pooled,
            number(&case["pooledScore"]),
            1e-11,
        );
        worst.check(
            &format!("{name} mean"),
            s.mean,
            number(&case["meanScore"]),
            1e-11,
        );
    }
    worst.report("nested validation");
}

#[test]
fn reference_permutation_tests() {
    let fixture = load("workflows_reference.json");
    let beer = load_beer();
    let mut worst = Worst::default();
    for case in fixture["permutationTest"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, y) = if case["X"].is_array() {
            (matrix(&case["X"]), flat(&case["y"]))
        } else {
            (
                matrix(&beer["calibration"]["X"]),
                flat(&beer["calibration"]["y"]),
            )
        };
        let n = y.len();
        let k = case["split"]["folds"].as_u64().unwrap() as usize;
        let ids = match case["split"]["method"].as_str().unwrap() {
            "venetian" => make_fold_ids(n, SplitMethod::Venetian { block_size: 1 }, k),
            _ => make_fold_ids(n, SplitMethod::Contiguous, k),
        }
        .unwrap();
        let components = case["components"].as_u64().unwrap() as usize;
        let prepared = PreparedCv::new(&x, None, &core_steps(&case["steps"]), &ids).unwrap();
        let folds = Folds::new(&ids).unwrap();
        let stat = |y: &[f64]| {
            let p = prepared
                .run(y, &CvModel::Pls { scale: false }, components)
                .unwrap();
            cv_score(
                y,
                p.row(components - 1),
                &folds,
                "rmse",
                Aggregation::Pooled,
                None,
            )
            .unwrap()
            .score
        };
        let ex = Exchangeability::new(
            n,
            label_codes(&case["blocks"]).as_deref(),
            label_codes(&case["groups"]).as_deref(),
        )
        .unwrap();
        let mut stream = Mt19937::matlab(case["seed"].as_u64().unwrap() as u32);
        let observed = stat(&y);
        worst.check(
            &format!("{name} observed"),
            observed,
            number(&case["observed"]),
            1e-11,
        );
        let mut null = Vec::new();
        for (d, expected) in case["permutations"].as_array().unwrap().iter().enumerate() {
            let rows = ex.draw(&mut stream);
            let want: Vec<usize> = flat(expected).iter().map(|v| *v as usize).collect();
            assert_eq!(rows, want, "{name}: row order {d}");
            let value = stat(&rows.iter().map(|r| y[*r]).collect::<Vec<_>>());
            worst.check(
                &format!("{name} null {d}"),
                value,
                number(&case["null"][d]),
                1e-11,
            );
            null.push(value);
        }
        let (extreme, p) = p_value(observed, &null, false);
        assert_eq!(
            extreme as u64,
            case["extremeCount"].as_u64().unwrap(),
            "{name}"
        );
        assert_eq!(p, number(&case["pValue"]), "{name}");
    }
    worst.report("permutation tests (RMSECV)");
}

#[test]
fn reference_randomization_tests() {
    let fixture = load("workflows_reference.json");
    let r = &fixture["randomizationTest"];
    let col = |key: &str| Mat::new(flat(&r[key]).len(), 1, flat(&r[key])).unwrap();
    let (y, a, b) = (col("y"), col("a"), col("b"));
    let mut worst = Worst::default();
    for case in r["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let out = randomization_test(&y, &a, &b, &randomization_options(&case["options"])).unwrap();
        assert_eq!(out.exact, case["exact"].as_bool().unwrap(), "{name}");
        assert_eq!(
            out.num_units as u64,
            case["numUnits"].as_u64().unwrap(),
            "{name}"
        );
        assert_eq!(
            out.num_permutations as u64,
            case["numPermutations"].as_u64().unwrap(),
            "{name}"
        );
        assert_eq!(out.p_value[0], number(&case["pValue"]), "{name}: p-value");
        worst.check(
            &format!("{name} difference"),
            out.difference[0],
            number(&case["difference"]),
            1e-14,
        );
        worst.check(
            &format!("{name} scoreA"),
            out.score_a[0],
            number(&case["scoreA"]),
            1e-14,
        );
        worst.check(
            &format!("{name} scoreB"),
            out.score_b[0],
            number(&case["scoreB"]),
            1e-14,
        );
        let expected = flat(&case["null"]);
        let scale = expected.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        for (k, (v, e)) in out.null.data.iter().zip(&expected).enumerate() {
            worst.check(
                &format!("{name} null {k} / max"),
                v / scale,
                e / scale,
                1e-12,
            );
        }
    }
    worst.report("randomization tests");
}
