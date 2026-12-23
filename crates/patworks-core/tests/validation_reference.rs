//! The validation group (challengeModel, compareChallenges,
//! spectralDistance, detectionPerformance, pairedClassifierComparison,
//! modelContributions, plsInnerRelations, mccvOutlierMap) against two
//! references:
//!
//! - `validation_patworks.json` (tools/extract_validation_fixtures.py): the
//!   hand cases of PATworks' tests with their tolerances and error ids, and
//!   classification_metrics_reference.json's McNemar p-values;
//! - `validation_reference.json` (tools/make_validation_reference.py): an
//!   independent NumPy/SciPy/ikpls implementation on beer.
//!
//! The JavaScript API on top (models with predict, T² and Q through
//! diagnostics()) is checked by tools/check_validation.mjs.

mod common;

use common::{load, load_beer};
use patworks_core::challenge::{ChallengeOptions, ChallengeStudy, Criterion};
use patworks_core::classifier_comparison::{mcnemar, paired_classifier_comparison};
use patworks_core::contributions::{model_contributions, pls_inner_relations, YScoreMode};
use patworks_core::detection::{detection_performance, DetectionOptions};
use patworks_core::erfc::erfc;
use patworks_core::mccv_outliers::{mccv_outlier_map, MccvOptions, MccvTemplate};
use patworks_core::outliers::Latent;
use patworks_core::spectral_distance::{spectral_distance, DistanceMethod};
use patworks_core::{Mat, Pls};
use serde_json::Value;

/// A fixture number: null is NaN, "Infinity" and "-Infinity" are infinite.
fn num(value: &Value) -> f64 {
    match value {
        Value::String(s) if s == "Infinity" => f64::INFINITY,
        Value::String(s) if s == "-Infinity" => f64::NEG_INFINITY,
        other => other.as_f64().unwrap_or(f64::NAN),
    }
}

fn flat(value: &Value) -> Vec<f64> {
    match value {
        Value::Array(items) => items.iter().flat_map(flat).collect(),
        other => vec![num(other)],
    }
}

fn mat(value: &Value) -> Mat {
    let rows = value.as_array().unwrap();
    let cols = rows[0].as_array().map_or(1, |r| r.len());
    Mat::new(rows.len(), cols, flat(value)).unwrap()
}

fn beer() -> (Mat, Vec<f64>, Mat, Vec<f64>, Vec<f64>) {
    let b = load_beer();
    (
        mat(&b["calibration"]["X"]),
        flat(&b["calibration"]["y"]),
        mat(&b["test"]["X"]),
        flat(&b["test"]["y"]),
        flat(&b["axis"]),
    )
}

/// MATLAB verifyEqual: equal values (infinities too), NaN for NaN, or within absTol or relTol.
fn assert_close(what: &str, actual: &[f64], expected: &[f64], abs_tol: f64, rel_tol: f64) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        if a == e || (a.is_nan() && e.is_nan()) {
            continue;
        }
        let diff = (a - e).abs();
        assert!(
            diff <= abs_tol || diff <= rel_tol * e.abs(),
            "{what}[{k}]: {a} vs {e} (difference {diff:e})"
        );
    }
}

fn tol(c: &Value, key: &str) -> f64 {
    c.get(key).map_or(0.0, num)
}

#[test]
fn erfc_matches_scipy() {
    let r = load("validation_reference.json");
    for (x, want) in flat(&r["erfc"]["x"]).iter().zip(flat(&r["erfc"]["erfc"])) {
        let got = erfc(*x);
        assert!(
            ((got - want) / want).abs() <= 2e-14 || (got - want).abs() < 1e-300,
            "erfc({x}) = {got}, scipy {want}"
        );
    }
}

#[test]
fn spectral_distance_patworks_cases() {
    let f = load("validation_patworks.json");
    for c in f["spectralDistance"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let o = &c["options"];
        let method = DistanceMethod::parse(
            o.get("method")
                .and_then(Value::as_str)
                .unwrap_or("euclidean"),
        )
        .unwrap();
        let calibration = o.get("calibration").map(mat);
        let ridge = o.get("regularization").map_or(0.0, num);
        let x = mat(&c["X"]);
        let y = mat(&c["Y"]);
        let result = spectral_distance(&x, &y, method, calibration.as_ref(), ridge);
        if let Some(id) = c.get("error") {
            assert_eq!(result.unwrap_err().id, id.as_str().unwrap(), "{name}");
            continue;
        }
        let r = result.unwrap();
        assert_close(
            name,
            &r.distances.data,
            &flat(&c["expected"]),
            tol(c, "absTol"),
            tol(c, "relTol"),
        );
        if let Some(rank) = c.get("calibrationRank") {
            assert_eq!(
                r.calibration_rank,
                Some(rank.as_u64().unwrap() as usize),
                "{name}"
            );
        }
        if let Some(u) = c.get("undefinedSamples") {
            let want: Vec<bool> = u
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_bool().unwrap())
                .collect();
            assert_eq!(r.undefined_samples, want, "{name}");
        }
    }
}

#[test]
fn spectral_distance_independent_beer() {
    let (xc, _, xt, _, _) = beer();
    let r = load("validation_reference.json");
    for c in r["spectralDistance"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let range = |v: &Value| {
            (v[0].as_u64().unwrap() as usize..v[1].as_u64().unwrap() as usize).collect::<Vec<_>>()
        };
        let mut a = xt.select_rows(&range(&c["rows"]));
        let mut b = xc.select_rows(&range(&c["references"]));
        let mut calibration = xc.clone();
        if let Some(cols) = c.get("columns") {
            let cols: Vec<usize> = cols
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as usize)
                .collect();
            let pick = |m: &Mat| {
                Mat::new(
                    m.rows,
                    cols.len(),
                    (0..m.rows)
                        .flat_map(|i| cols.iter().map(move |&j| m.get(i, j)))
                        .collect(),
                )
                .unwrap()
            };
            a = pick(&a);
            b = pick(&b);
            calibration = pick(&calibration);
        }
        let method = DistanceMethod::parse(c["method"].as_str().unwrap()).unwrap();
        let cal = c.get("calibration").map(|_| &calibration);
        let out = spectral_distance(
            &a,
            &b,
            method,
            cal,
            c.get("regularization").map_or(0.0, num),
        )
        .unwrap();
        assert_close(
            name,
            &out.distances.data,
            &flat(&c["expected"]),
            tol(c, "absTol"),
            tol(c, "relTol"),
        );
    }
}

fn detection_options(n: usize, o: &Value) -> DetectionOptions {
    let labels = |v: &Value| -> Vec<String> {
        match v {
            Value::String(s) => vec![s.clone(); n],
            Value::Array(items) => items
                .iter()
                .map(|x| {
                    x.as_str()
                        .map_or_else(|| format!("{}", x.as_f64().unwrap()), str::to_string)
                })
                .collect(),
            _ => unreachable!(),
        }
    };
    DetectionOptions {
        cohort: o
            .get("cohort")
            .map_or_else(|| vec!["calibration".into(); n], labels),
        calibration_cohort: "calibration".into(),
        threshold: o.get("threshold").map(num),
        max_false_positive_rate: o.get("maxFalsePositiveRate").map(num),
        specimen_ids: o.get("specimenIds").map(labels),
        calibrate_on_specimens: o.get("calibrationUnit").and_then(Value::as_str)
            == Some("specimen"),
        no_call: o.get("noCall").map_or(vec![false; n], |v| {
            flat(v).iter().map(|x| *x != 0.0).collect()
        }),
    }
}

#[test]
fn detection_patworks_cases() {
    let f = load("validation_patworks.json");
    for c in f["detection"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        if c["options"].get("originalRows").is_some() {
            continue; // OriginalRows are checked by the JavaScript API
        }
        let scores = flat(&c["scores"]);
        let truth: Vec<bool> = flat(&c["truth"]).iter().map(|v| *v != 0.0).collect();
        let result = detection_performance(
            &truth,
            &scores,
            &detection_options(scores.len(), &c["options"]),
        );
        if let Some(id) = c.get("error") {
            assert_eq!(result.unwrap_err().id, id.as_str().unwrap(), "{name}");
            continue;
        }
        let r = result.unwrap();
        let e = &c["expect"];
        if let Some(t) = e.get("threshold") {
            assert_eq!(r.threshold, num(t), "{name}");
        }
        if let Some(o) = e.get("outcomes") {
            let want: Vec<&str> = o
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect();
            assert_eq!(r.rows.outcome, want, "{name}");
        }
        if let Some(curve) = e.get("curve") {
            let got = &r.curves[curve["index"].as_u64().unwrap() as usize];
            if let Some(t) = curve.get("threshold") {
                assert_eq!(got.threshold, flat(t), "{name}");
            }
            if let Some(v) = curve.get("rocArea") {
                assert!((got.roc_area - num(v)).abs() < 1e-14, "{name}");
            }
        }
    }
}

#[test]
fn mcnemar_matches_patworks_and_scipy() {
    let f = load("validation_patworks.json");
    let r = load("validation_reference.json");
    for c in f["paired"]["mcnemar"].as_array().unwrap() {
        let t = mcnemar(
            c["b"].as_u64().unwrap() as usize,
            c["c"].as_u64().unwrap() as usize,
        );
        assert_close(
            "exact",
            &[t.p_value_exact],
            &[num(&c["PValueExact"])],
            0.0,
            1e-10,
        );
        assert_close(
            "mid-p",
            &[t.p_value_mid_p],
            &[num(&c["PValueMidP"])],
            0.0,
            1e-10,
        );
        assert_close(
            "chi2",
            &[t.chi_square_cc],
            &[num(&c["ChiSquareCC"])],
            1e-15,
            1e-12,
        );
        assert_close(
            "chi2 p",
            &[t.p_value_chi_square_cc],
            &[num(&c["PValueChiSquareCC"])],
            0.0,
            1e-10,
        );
    }
    for c in r["mcnemar"]["cases"].as_array().unwrap() {
        let t = mcnemar(
            c["b"].as_u64().unwrap() as usize,
            c["c"].as_u64().unwrap() as usize,
        );
        assert_close(
            "exact",
            &[t.p_value_exact],
            &[num(&c["pValueExact"])],
            0.0,
            1e-11,
        );
        assert_close(
            "mid-p",
            &[t.p_value_mid_p],
            &[num(&c["pValueMidP"])],
            0.0,
            1e-11,
        );
        assert_close(
            "chi2 p",
            &[t.p_value_chi_square_cc],
            &[num(&c["pValueChiSquareCC"])],
            0.0,
            1e-12,
        );
    }
    let k = &r["mcnemar"]["classes"];
    let labels = |v: &Value| -> Vec<String> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_str().unwrap().to_string())
            .collect()
    };
    let observed = labels(&k["observed"]);
    let ids: Vec<String> = (0..observed.len()).map(|i| i.to_string()).collect();
    let out = paired_classifier_comparison(
        &ids,
        None,
        &observed,
        &labels(&k["predictionA"]),
        &labels(&k["predictionB"]),
        None,
    )
    .unwrap();
    assert_close("accuracy", &out.accuracy, &flat(&k["accuracy"]), 1e-15, 0.0);
    assert_close(
        "balanced accuracy",
        &out.balanced_accuracy,
        &flat(&k["balancedAccuracy"]),
        1e-15,
        0.0,
    );
    assert_close("mcc", &out.mcc, &flat(&k["mcc"]), 1e-14, 0.0);
}

#[test]
fn contributions_and_inner_relations_on_beer() {
    let (xc, yc, xt, _, _) = beer();
    let r = load("validation_reference.json");
    let ref_pls = &r["contributions"]["pls"];
    let pls = Pls::fit(&xc, &yc, 4, false).unwrap();
    let rows: Vec<usize> = (0..6).collect();
    let x6 = xt.select_rows(&rows);
    let c = model_contributions(Latent::Pls(&pls), &x6).unwrap();
    let scale = |v: &[f64]| 1e-9 * v.iter().fold(0.0f64, |m, x| m.max(x.abs()));
    let q = flat(&ref_pls["qAmplitude"]);
    let t = flat(&ref_pls["t2Amplitude"]);
    assert_close("Q amplitude", &c.q_amplitude.data, &q, scale(&q), 0.0);
    assert_close("T2 amplitude", &c.t2_amplitude.data, &t, scale(&t), 0.0);
    assert_close("Q", &c.q_residuals, &flat(&ref_pls["q"]), 0.0, 1e-9);
    assert_close("T2", &c.hotelling_t2, &flat(&ref_pls["t2"]), 0.0, 1e-9);
    let inner = &r["contributions"]["inner"];
    let ir = pls_inner_relations(&pls, &xc, &yc, &[], YScoreMode::Deflated).unwrap();
    let u = flat(&inner["deflated"]);
    assert_close("deflated u", &ir.y_scores.data, &u, scale(&u), 0.0);
    let p = pls_inner_relations(&pls, &xc, &yc, &[], YScoreMode::Projection).unwrap();
    let up = flat(&inner["projection"]);
    assert_close("projection u", &p.y_scores.data, &up, scale(&up), 0.0);
}

#[test]
fn mccv_matches_the_independent_reference() {
    let (xc, yc, _, _, _) = beer();
    let r = load("validation_reference.json");
    let c = &r["mccv"]["plain"];
    let template = MccvTemplate::PlainPls {
        components: c["components"].as_u64().unwrap() as usize,
        scale: false,
    };
    let options = MccvOptions {
        num_resamples: c["numResamples"].as_u64().unwrap() as usize,
        seed: c["seed"].as_u64().unwrap() as u32,
        ..MccvOptions::default()
    };
    let out = mccv_outlier_map(&template, &xc, &yc, None, None, &options).unwrap();
    let counts: Vec<f64> = out.test_count.iter().map(|&k| k as f64).collect();
    assert_eq!(counts, flat(&c["testCount"]));
    assert_close(
        "mean abs error",
        &out.mean_abs_error,
        &flat(&c["meanAbsError"]),
        1e-10,
        1e-9,
    );
    assert_close("error SD", &out.error_sd, &flat(&c["errorSD"]), 1e-10, 1e-9);
    assert_close(
        "cut-offs",
        &[out.mean_cutoff, out.sd_cutoff],
        &[num(&c["meanCutoff"]), num(&c["sdCutoff"])],
        0.0,
        1e-9,
    );
    let want: Vec<&str> = c["category"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert_eq!(out.category, want);
}

#[test]
fn challenge_disturbances_match_the_independent_reference() {
    let (xc, yc, xt, yt, axis) = beer();
    let r = load("validation_reference.json");
    let keep: Vec<usize> = flat(&r["challenge"]["model"]["requiredChannels"])
        .iter()
        .map(|v| *v as usize)
        .collect();
    let pick = |m: &Mat| {
        Mat::new(
            m.rows,
            keep.len(),
            (0..m.rows)
                .flat_map(|i| keep.iter().map(move |&j| m.get(i, j)))
                .collect(),
        )
        .unwrap()
    };
    let pls = Pls::fit(&pick(&xc), &yc, 4, false).unwrap();
    let rows: Vec<usize> = (0..8).collect();
    let x = xt.select_rows(&rows);
    let mut required = vec![false; x.cols];
    keep.iter().for_each(|&j| required[j] = true);
    for s in r["challenge"]["studies"].as_array().unwrap() {
        let name = s["name"].as_str().unwrap();
        let combination = s.get("combination").map_or_else(Vec::new, |c| {
            c.as_object()
                .unwrap()
                .iter()
                .map(|(k, v)| (k.clone(), num(v)))
                .collect()
        });
        let options = ChallengeOptions {
            limit: num(&s["limit"]),
            criterion: if s.get("criterion").and_then(Value::as_str) == Some("MaxRMSEP") {
                Criterion::MaxRmsep
            } else {
                Criterion::MaxAbsChange
            },
            y: Some(yt[..8].to_vec()),
            axis: axis.clone(),
            required: Some(required.clone()),
            edge_policy_error: false,
            mandatory: None,
            min_coverage: 1.0,
            noise_sd: s.get("noiseSD").map_or(0.0, num),
            seed: s.get("seed").map_or(2300, |v| v.as_u64().unwrap() as u32),
            combination,
            num_repeats: s.get("repeats").map_or(1, |v| v.as_u64().unwrap() as usize),
            repeat_quantile: s.get("quantile").map_or(0.95, num),
        };
        let kind = s["kind"].as_str().unwrap();
        let study = ChallengeStudy::new(&x, kind, &flat(&s["grid"]), options.clone()).unwrap();
        assert_eq!(study.grid, flat(&s["grid"]), "{name}");
        for (k, row) in s["rows"].as_array().unwrap().iter().enumerate() {
            // A fresh study per severity: repeats are disturbed in order.
            let mut study =
                ChallengeStudy::new(&x, kind, &flat(&s["grid"]), options.clone()).unwrap();
            let want = flat(&row["challenged"]);
            assert_eq!(
                study.abstains(k),
                row["abstained"].as_bool().unwrap(),
                "{name} {k}"
            );
            assert_eq!(
                study.lost[k].iter().map(|&j| j as f64).collect::<Vec<_>>(),
                flat(&row["lost"]),
                "{name} {k} lost"
            );
            assert_eq!(
                study.edge[k].iter().map(|&j| j as f64).collect::<Vec<_>>(),
                flat(&row["edge"]),
                "{name} {k} edge"
            );
            if study.abstains(k) {
                continue;
            }
            let mut got = Vec::new();
            for rep in 1..=study.computed_repeats {
                got.extend(
                    pls.predict(&pick(&study.disturbed(k, rep).unwrap()))
                        .unwrap(),
                );
            }
            let repeats = want.len() / got.len();
            let got: Vec<f64> = (0..repeats).flat_map(|_| got.clone()).collect();
            assert_close(&format!("{name} severity {k}"), &got, &want, 1e-9, 0.0);
        }
    }
}

#[test]
fn compare_challenges_rule() {
    use patworks_core::challenge::{compare_challenges, ProcedureInput};
    // ModelChallengeTest.lowerNominalRMSEPDoesNotOutrankAMandatoryFailure
    let grid = [-0.3, -0.2, -0.1, 0.0, 0.1, 0.2, 0.3];
    let statuses = |v: [&str; 7]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let a = ProcedureInput {
        statuses: statuses(["pass", "pass", "pass", "pass", "fail", "pass", "pass"]),
        nominal_rmsep: 0.0,
        nominal_coverage: 1.0,
        passing_range: [-0.3, 0.0],
    };
    let b = ProcedureInput {
        statuses: statuses(["fail", "fail", "pass", "pass", "pass", "fail", "fail"]),
        nominal_rmsep: 0.1,
        nominal_coverage: 1.0,
        passing_range: [-0.1, 0.1],
    };
    let (rows, recommended) = compare_challenges(&grid, [-0.1, 0.1], [&a, &b]);
    assert_eq!((rows[0].qualified, rows[1].qualified), (false, true));
    assert_eq!((rows[0].mandatory_passed, rows[1].mandatory_passed), (2, 3));
    assert_eq!(rows[0].first_mandatory_failure, 0.1);
    assert!(rows[0].rank.is_nan());
    assert_eq!(rows[1].rank, 1.0);
    assert_eq!(recommended, Some(1));
}
