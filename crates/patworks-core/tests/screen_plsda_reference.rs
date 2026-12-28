//! screenPLSDA ([`Screen::classes`], [`rank_classes`]) on beer.
//!
//! - `screen_plsda_reference.json` (tools/make_screen_plsda_reference.py,
//!   NumPy): held-out classes and ranks exact, scores to 1e-11 relative, with
//!   and without weights, and 400 drawn rankings;
//! - ScreenPLSDATest's assertions, whose data come from MATLAB's randn: every
//!   model against its pipeline cross-validated by hand (1e-12), the sweet
//!   spot, "1se", and the inputs it rejects.

mod common;

use common::{chain, flat, load, load_beer, matrix, number};
use patworks_core::class_metrics::Labels;
use patworks_core::pls2::Pls2Options;
use patworks_core::plsda::Plsda;
use patworks_core::screening::{
    rank_classes, ClassChoose, ClassMetrics, ClassRankInput, ErrorTolerance, Screen,
};
use patworks_core::search::Folds;
use patworks_core::Mat;
use serde_json::Value;

fn labels(v: &Value) -> Labels {
    Labels::Text(
        v.as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap().to_string())
            .collect(),
    )
}

fn spectra() -> Mat {
    matrix(&load_beer()["calibration"]["X"])
}

fn options(num_components: usize) -> Pls2Options {
    Pls2Options {
        num_components,
        ..Pls2Options::default()
    }
}

fn usizes(v: &Value) -> Vec<usize> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_u64().unwrap() as usize)
        .collect()
}

fn tolerance(v: &Value) -> ErrorTolerance {
    v.as_f64()
        .map_or(ErrorTolerance::OneStandardError, ErrorTolerance::Absolute)
}

/// Relative to the larger of the value and one: error rates can be 0.
fn close(what: &str, got: f64, want: f64, worst: &mut f64) {
    assert_eq!(got.is_nan(), want.is_nan(), "{what}: {got} vs {want}");
    if want.is_nan() {
        return;
    }
    let d = (got - want).abs() / want.abs().max(1e-3);
    assert!(d <= 1e-11, "{what}: {got} vs {want} ({d:e})");
    *worst = worst.max(d);
}

fn check_ranking(what: &str, models: &[ClassRankInput], case: &Value) {
    let r = rank_classes(
        models,
        tolerance(&case["tolerance"]),
        number(&case["maxRatio"]),
        ClassChoose::parse(case["choose"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    let e = &case["expect"];
    let ranks: Vec<usize> = r.rank.iter().map(|x| x.unwrap_or(0)).collect();
    assert_eq!(ranks, usizes(&e["rank"]), "{what}");
    let set = |v: &[bool]| (0..v.len()).filter(|&i| v[i]).collect::<Vec<_>>();
    assert_eq!(set(&r.is_pareto), usizes(&e["pareto"]), "{what}");
    assert_eq!(set(&r.in_sweet_spot), usizes(&e["sweet"]), "{what}");
    assert_eq!(r.min_error_model as u64, e["lowest"].as_u64().unwrap());
    assert_eq!(r.rank[r.best], Some(1));
    let mut worst = 0.0;
    close(what, r.tolerance, number(&e["tolerance"]), &mut worst);
    close(what, r.limit, number(&e["limit"]), &mut worst);
}

#[test]
fn screens_match_numpy() {
    let x = spectra();
    let f = load("screen_plsda_reference.json");
    let count = f["components"].as_u64().unwrap() as usize;
    for case in f["screens"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let folds = case["folds"].as_u64().unwrap() as usize;
        let mut screen = Screen::classes(
            x.clone(),
            labels(&f["labels"]),
            None,
            Folds::new(&(0..x.rows).map(|i| i % folds).collect::<Vec<_>>()).unwrap(),
            f["pipelines"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| chain(&p.to_string()))
                .collect(),
            (1..=count).collect(),
            Pls2Options::default(),
            case["weights"].as_array().map(|_| flat(&case["weights"])),
        )
        .unwrap();
        while screen.step() {}
        assert_eq!(screen.class_labels().unwrap(), &labels(&f["classes"]));
        let mut worst = 0.0;
        let mut inputs = Vec::new();
        for (k, m) in case["models"].as_array().unwrap().iter().enumerate() {
            let o = &screen.class_outcome(k / count).unwrap().counts[k % count];
            let s = o.result.as_ref().unwrap();
            let what = format!("{name}, {} {}", m["pipeline"], m["components"]);
            assert_eq!(o.oof.as_ref().unwrap(), &usizes(&m["outOfFold"]), "{what}");
            for (got, key) in [
                (s.error_rate_cal, "errorRateCal"),
                (s.error_rate_cv, "errorRateCV"),
                (s.balanced_error_cv, "balancedErrorCV"),
                (s.rmsec, "rmsec"),
                (s.rmsecv, "rmsecv"),
                (s.ratio, "ratio"),
            ] {
                close(&what, got, number(&m[key]), &mut worst);
            }
            for (got, want) in o.fold_errors.iter().zip(flat(&m["foldErrors"])) {
                close(&what, *got, want, &mut worst);
            }
            assert_eq!(s.accuracy_cv, 1.0 - s.error_rate_cv);
            inputs.push(ClassRankInput {
                balanced_error: s.balanced_error_cv,
                ratio: s.ratio,
                components: k % count + 1,
                status_passed: true,
                fold_errors: o.fold_errors.clone(),
            });
        }
        println!("{name}: {worst:e}");
        let rankings = case["rankings"].as_array().unwrap();
        for r in rankings {
            check_ranking(name, &inputs, r);
        }
        if rankings.is_empty() {
            let e = rank_classes(
                &inputs,
                ErrorTolerance::Absolute(0.02),
                1.25,
                ClassChoose::FewestComponents,
            )
            .unwrap_err();
            assert_eq!(e.id, "patworks:modelSelection:NoSuccessfulCandidates");
        }
    }
}

#[test]
fn drawn_rankings_match_python() {
    let f = load("screen_plsda_reference.json");
    let drawn = f["drawn"].as_array().unwrap();
    assert_eq!(drawn.len(), 400);
    for (k, case) in drawn.iter().enumerate() {
        let (error, ratio) = (flat(&case["error"]), flat(&case["ratio"]));
        let models: Vec<ClassRankInput> = (0..error.len())
            .map(|i| ClassRankInput {
                balanced_error: error[i],
                ratio: ratio[i],
                components: case["components"][i].as_u64().unwrap() as usize,
                status_passed: true,
                fold_errors: flat(&case["foldErrors"][i]),
            })
            .collect();
        check_ranking(&format!("drawn {k}"), &models, case);
    }
}

/// everyModelMatchesItsCrossValidatedPipeline, by hand from the public parts.
#[test]
fn every_model_is_its_pipeline_cross_validated() {
    let x = spectra();
    let truth = labels(&load("screen_plsda_reference.json")["labels"]);
    let (_, codes) = truth.classes_and_codes();
    let folds: Vec<usize> = (0..x.rows).map(|i| i % 4).collect();
    let recipes = [
        r#"[{"step":"SavGol","Window":7,"PolyOrder":2,"Derivative":1},{"step":"MSC"},{"step":"StandardScaler"}]"#,
        r#"[{"step":"SNV"},{"step":"FeatureUnion","Branches":[
            {"name":"scores","steps":[{"step":"PCA","NumComponents":3}]},
            {"name":"spa","steps":[{"step":"SPASelector","NumVariables":6}]}]}]"#,
    ];
    let mut screen = Screen::classes(
        x.clone(),
        truth.clone(),
        None,
        Folds::new(&folds).unwrap(),
        recipes.iter().map(|r| chain(r)).collect(),
        vec![1, 3, 4],
        Pls2Options::default(),
        None,
    )
    .unwrap();
    while screen.step() {}
    let zeros = vec![0.0; x.rows];
    for (p, recipe) in recipes.iter().enumerate() {
        for (c, count) in [1, 3, 4].into_iter().enumerate() {
            let model = |rows: &[usize], new: &Mat| {
                let (f, z) = chain(recipe)
                    .fit_transform(&x.select_rows(rows), &zeros[..rows.len()], None)
                    .unwrap();
                Plsda::fit(&z, &truth.select(rows), &options(count))
                    .unwrap()
                    .predict_indices(&f.transform(new).unwrap())
                    .unwrap()
            };
            let mut held = vec![0; x.rows];
            for f in 0..4 {
                let (test, train): (Vec<usize>, Vec<usize>) =
                    (0..x.rows).partition(|i| folds[*i] == f);
                for (v, &i) in model(&train, &x.select_rows(&test)).into_iter().zip(&test) {
                    held[i] = v;
                }
            }
            let o = &screen.class_outcome(p).unwrap().counts[c];
            assert_eq!(o.oof.as_ref().unwrap(), &held);
            let s: &ClassMetrics = o.result.as_ref().unwrap();
            let rate = |v: &[usize]| {
                v.iter().zip(&codes).filter(|(a, b)| a != b).count() as f64 / v.len() as f64
            };
            assert!((s.error_rate_cv - rate(&held)).abs() <= 1e-12);
            let all: Vec<usize> = (0..x.rows).collect();
            assert!((s.error_rate_cal - rate(&model(&all, &x))).abs() <= 1e-12);
        }
    }
}

#[test]
fn invalid_inputs_are_rejected() {
    let x = spectra();
    let n = x.rows;
    let good = labels(&load("screen_plsda_reference.json")["labels"]);
    let id = |labels: Labels, folds: Vec<usize>, steps: &str| {
        Screen::classes(
            x.clone(),
            labels,
            None,
            Folds::new(&folds).unwrap(),
            vec![chain(steps)],
            vec![1, 2, 60],
            Pls2Options::default(),
            None,
        )
        .map(|mut s| {
            while s.step() {}
            s.class_outcome(0)
                .unwrap()
                .counts
                .iter()
                .map(|c| c.result.as_ref().err().map(|e| e.id))
                .collect::<Vec<_>>()
        })
        .map_err(|e| e.id)
    };
    let split = |k: usize| (0..n).map(|i| i % k).collect::<Vec<_>>();
    assert_eq!(
        id(Labels::Text(vec!["A".into(); n]), split(5), "[]"),
        Err("patworks:modelSelection:TooFewClasses")
    );
    let mut missing = vec![0.0; n];
    missing[1] = 1.0;
    missing[n - 1] = f64::NAN;
    assert_eq!(
        id(Labels::Numeric(missing), split(5), "[]"),
        Err("patworks:modelSelection:InvalidClassLabels")
    );
    assert_eq!(
        id(
            good.clone(),
            split(5),
            &format!(
                r#"[{{"step":"VIPSelector","FeatureScores":{:?}}}]"#,
                vec![1.0; x.cols]
            )
        ),
        Err("patworks:modelSelection:FittedTemplate")
    );
    // Folds in class order leave a class out of a training set; a count no
    // training set can have fails alone.
    let (_, codes) = good.classes_and_codes();
    let missing = Some("patworks:modelSelection:MissingTrainingClass");
    let many = Some("patworks:regression:TooManyComponents");
    assert_eq!(
        id(good.clone(), codes, "[]"),
        Ok(vec![missing, missing, many])
    );
    assert_eq!(id(good, split(5), "[]"), Ok(vec![None, None, many]));

    let model = |folds: usize| ClassRankInput {
        balanced_error: 0.1,
        ratio: 1.0,
        components: 1,
        status_passed: true,
        fold_errors: vec![0.1; folds],
    };
    let rank = |t, folds| {
        rank_classes(&[model(folds)], t, 1.25, ClassChoose::LowestError)
            .map(|r| r.best)
            .map_err(|e| e.id)
    };
    for bad in [-1.0, f64::NAN] {
        assert_eq!(
            rank(ErrorTolerance::Absolute(bad), 3),
            Err("patworks:modelSelection:InvalidErrorTolerance")
        );
    }
    assert_eq!(
        rank(ErrorTolerance::OneStandardError, 1),
        Err("patworks:modelSelection:TooFewFolds")
    );
    assert_eq!(rank(ErrorTolerance::OneStandardError, 2), Ok(0));
}
