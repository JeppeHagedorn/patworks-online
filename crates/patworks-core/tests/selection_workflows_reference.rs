//! The selection workflows natively, against two references:
//!
//! - `selection_workflows_patworks.json`
//!   (tools/extract_selection_workflow_fixtures.py): the cases of PATworks'
//!   MATLAB tests of CovSelSelector, RecursivePLSSelector,
//!   nextReferenceSample, selectAssayBatch and the selectionStability
//!   summaries, with their tolerances and error identifiers;
//! - `selection_workflows_reference.json`
//!   (tools/make_selection_workflow_reference.py): an independent NumPy /
//!   SciPy / ikpls recomputation on beer (CovSel by a least-squares
//!   projector, rPLS on NIPALS, iGS, the assay batch, the mt19937ar draws,
//!   the stability summaries and two screens with their ranking).
//!
//! The JavaScript layer (plans, labels, callbacks) is checked end to end by
//! tools/check_selection_workflows.mjs. Tolerances: CovSel contributions
//! 1e-9 of the first step's (Gram-Schmidt updates against a fresh
//! projection of collinear spectra; observed about 1e-14), rPLS weights 1e-9
//! (IKPLS against NIPALS over eight rounds; observed 2e-13), screen
//! statistics 1e-10 (observed 7e-12), distances and variances 1e-12
//! relative; orders, selections, draws and ranks exactly.

mod common;

use common::{flat, load, load_beer, matrix};
use patworks_core::acquisition::{next_reference_sample, select_assay_batch, AcquisitionMethod};
use patworks_core::covsel::{self, CovSelOptions};
use patworks_core::json::Value as CoreValue;
use patworks_core::recursive_pls::{self, RecursivePlsOptions};
use patworks_core::sampling::{
    random_search_indices, sample_parameters, stability_resamples, Distribution,
};
use patworks_core::screening::{rank, Choose, RankInput, Screen, Tolerance};
use patworks_core::search::Folds;
use patworks_core::stability::summarize;
use patworks_core::supervised_pipeline::Chain;
use patworks_core::Mat;
use serde_json::Value;

fn usizes(v: &Value) -> Vec<usize> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_u64().unwrap() as usize)
        .collect()
}

fn close(what: &str, actual: &[f64], expected: &[f64], tol: f64) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    for (a, e) in actual.iter().zip(expected) {
        if e.is_nan() {
            assert!(a.is_nan(), "{what}: expected NaN, got {a}");
            continue;
        }
        let d = (a - e).abs() / e.abs().max(1.0);
        assert!(
            d <= tol,
            "{what}: {a} vs {e} (difference {d:e}, limit {tol:e})"
        );
    }
}

fn beer() -> (Mat, Vec<f64>, Mat) {
    let b = load_beer();
    (
        matrix(&b["calibration"]["X"]),
        flat(&b["calibration"]["y"]),
        matrix(&b["test"]["X"]),
    )
}

fn snv(x: &Mat) -> Mat {
    let mut out = x.clone();
    for i in 0..x.rows {
        let r = x.row(i);
        let m = r.iter().sum::<f64>() / r.len() as f64;
        let s = (r.iter().map(|v| (v - m).powi(2)).sum::<f64>() / r.len() as f64).sqrt();
        for (o, v) in out.row_mut(i).iter_mut().zip(r) {
            *o = (v - m) / s;
        }
    }
    out
}

fn covsel_options(o: &Value) -> CovSelOptions {
    CovSelOptions::new(
        o["topK"].as_u64().unwrap_or(1) as usize,
        o["scaleResponses"].as_bool().unwrap_or(true),
        o.get("responseWeights").map(flat).unwrap_or_default(),
    )
    .unwrap()
}

#[test]
fn covsel_matches_patworks_tests() {
    let f = load("selection_workflows_patworks.json");
    for c in f["covSel"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let x = matrix(&c["X"]);
        let y = matrix(&c["Y"]);
        let o = &c["options"];
        let options = CovSelOptions::new(
            o["topK"].as_u64().unwrap_or(1) as usize,
            o["scaleResponses"].as_bool().unwrap_or(true),
            o.get("responseWeights").map(flat).unwrap_or_default(),
        );
        let fitted = options.and_then(|opts| covsel::fit(&x, &y, &opts));
        if let Some(id) = c["error"].as_str() {
            assert_eq!(fitted.unwrap_err().id, id, "{name}");
            continue;
        }
        let fitted = fitted.unwrap();
        let e = &c["expect"];
        assert_eq!(fitted.selection_order, usizes(&e["order"]), "{name}");
        if !e["contributions"].is_null() {
            close(
                name,
                &fitted.contributions.data,
                &flat(&e["contributions"]),
                1e-12,
            );
        }
        if !e["responseScale"].is_null() {
            close(
                name,
                &fitted.response_scale,
                &flat(&e["responseScale"]),
                1e-12,
            );
        }
        if !e["contributionZero"].is_null() {
            let z = usizes(&e["contributionZero"]);
            assert_eq!(fitted.contributions.get(z[0], z[1]), 0.0, "{name}");
        }
    }
}

#[test]
fn covsel_matches_least_squares_projection() {
    let (x, _, _) = beer();
    let xs = snv(&x);
    let r = load("selection_workflows_reference.json");
    for c in r["covSel"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let data = if c["snv"].as_bool().unwrap() { &xs } else { &x };
        let fitted = covsel::fit(
            data,
            &matrix(&c["responses"]),
            &covsel_options(&c["options"]),
        )
        .unwrap();
        let e = &c["expect"];
        assert_eq!(fitted.selection_order, usizes(&e["order"]), "{name}");
        let expected = flat(&e["contributions"]);
        let scale = expected[..fitted.contributions.cols]
            .iter()
            .cloned()
            .fold(0.0, f64::max);
        for (a, b) in fitted.contributions.data.iter().zip(&expected) {
            assert!((a - b).abs() <= 1e-9 * scale, "{name}: {a} vs {b}");
        }
    }
}

#[test]
fn recursive_pls_matches_both_references() {
    let f = load("selection_workflows_patworks.json");
    for c in f["recursivePLS"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let o = &c["options"];
        let d = RecursivePlsOptions::default();
        let options = RecursivePlsOptions::new(
            o["numComponents"]
                .as_u64()
                .map_or(d.components, |v| v as usize),
            o["maxIterations"]
                .as_u64()
                .map_or(d.max_iterations, |v| v as usize),
            o["threshold"].as_f64().unwrap_or(d.threshold),
            d.tolerance,
        )
        .unwrap();
        let fitted = recursive_pls::fit(&matrix(&c["X"]), &flat(&c["y"]), &options);
        if let Some(id) = c["error"].as_str() {
            assert_eq!(fitted.unwrap_err().id, id, "{name}");
            continue;
        }
        let fitted = fitted.unwrap();
        close(
            name,
            &fitted.weight_path.data,
            &flat(&c["expect"]["weightPath"]),
            1e-9,
        );
        let support: Vec<bool> = c["expect"]["support"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_bool().unwrap())
            .collect();
        assert_eq!(fitted.mask, support, "{name}");
    }
    let (x, y, _) = beer();
    let xs = snv(&x);
    let r = load("selection_workflows_reference.json");
    for c in r["recursivePLS"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let o = &c["options"];
        let d = RecursivePlsOptions::default();
        let options = RecursivePlsOptions::new(
            o["numComponents"]
                .as_u64()
                .map_or(d.components, |v| v as usize),
            o["maxIterations"]
                .as_u64()
                .map_or(d.max_iterations, |v| v as usize),
            o["threshold"].as_f64().unwrap_or(d.threshold),
            d.tolerance,
        )
        .unwrap();
        let data = if c["snv"].as_bool().unwrap() { &xs } else { &x };
        let fitted = recursive_pls::fit(data, &y, &options).unwrap();
        close(
            name,
            &fitted.weight_path.data,
            &flat(&c["expect"]["weightPath"]),
            1e-9,
        );
        let support: Vec<bool> = c["expect"]["support"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_bool().unwrap())
            .collect();
        assert_eq!(fitted.mask, support, "{name}");
    }
}

#[test]
fn next_reference_sample_matches_both_references() {
    let f = load("selection_workflows_patworks.json");
    let c = &f["nextReferenceSample"][0];
    let args = c["args"].as_array().unwrap();
    let col = |v: &Value| Mat::new(flat(v).len(), 1, flat(v)).unwrap();
    let r = next_reference_sample(
        &col(&args[0]),
        &flat(&args[1]),
        &col(&args[2]),
        &flat(&args[3]),
        AcquisitionMethod::Igs,
        None,
        None,
    )
    .unwrap();
    assert_eq!(r.rows, usizes(&c["expect"]["rows"]));
    assert_eq!(
        r.ranking.iter().map(|x| x.pool_unit).collect::<Vec<_>>(),
        usizes(&c["expect"]["poolUnit"])
    );
    assert_eq!(
        r.ranking.iter().map(|x| x.score).collect::<Vec<_>>(),
        flat(&c["expect"]["score"])
    );
    assert_eq!(
        r.ranking
            .iter()
            .map(|x| x.limiting_calibration)
            .collect::<Vec<_>>(),
        usizes(&c["expect"]["limiting"])
    );
    // Grouped: low/high calibration, B/A/B pool (codes in first-appearance order).
    let g = next_reference_sample(
        &col(&serde_json::json!([0, 10, 10])),
        &[0.0, 10.0, 10.0],
        &col(&serde_json::json!([7, 5, 9])),
        &[3.0, 1.0, 5.0],
        AcquisitionMethod::Igs,
        Some(&[0, 1, 1]),
        Some(&[0, 1, 0]),
    )
    .unwrap();
    assert_eq!(g.rows, vec![0, 2]);
    assert_eq!(
        g.ranking
            .iter()
            .map(|x| (x.scan_count, x.predicted, x.score))
            .collect::<Vec<_>>(),
        vec![(2, 4.0, 12.0), (1, 1.0, 5.0)]
    );
    let conflict = next_reference_sample(
        &col(&serde_json::json!([0, 1])),
        &[2.0, 3.0],
        &col(&serde_json::json!([8])),
        &[7.0],
        AcquisitionMethod::Igs,
        Some(&[0, 0]),
        Some(&[0]),
    );
    assert_eq!(
        conflict.unwrap_err().id,
        "patworks:modelSelection:ReferenceConflict"
    );

    let r = load("selection_workflows_reference.json");
    let a = &r["nextReferenceSample"];
    let (_, y, _) = beer();
    for c in a["cases"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let method = AcquisitionMethod::parse(c["method"].as_str().unwrap()).unwrap();
        let (cal_codes, pool_codes) = if c["poolGroups"].is_null() {
            (None, None)
        } else {
            let codes = |v: &Value| {
                let mut seen: Vec<String> = Vec::new();
                v.as_array()
                    .unwrap()
                    .iter()
                    .map(|s| {
                        let s = s.as_str().unwrap().to_string();
                        if !seen.contains(&s) {
                            seen.push(s.clone());
                        }
                        seen.iter().position(|x| *x == s).unwrap()
                    })
                    .collect::<Vec<usize>>()
            };
            (
                Some(codes(&c["calibrationGroups"])),
                Some(codes(&c["poolGroups"])),
            )
        };
        let out = next_reference_sample(
            &matrix(&a["xCal"]),
            &y,
            &matrix(&a["xPool"]),
            &flat(&a["predicted"]),
            method,
            cal_codes.as_deref(),
            pool_codes.as_deref(),
        )
        .unwrap();
        let e = &c["expect"];
        assert_eq!(out.rows, usizes(&e["rows"]), "{name}");
        assert_eq!(
            out.ranking.iter().map(|x| x.pool_unit).collect::<Vec<_>>(),
            usizes(&e["poolUnit"]),
            "{name}"
        );
        close(
            name,
            &out.ranking.iter().map(|x| x.score).collect::<Vec<_>>(),
            &flat(&e["score"]),
            1e-12,
        );
    }
}

#[test]
fn assay_batch_matches_reference() {
    let (x, y, test) = beer();
    let r = load("selection_workflows_reference.json");
    for c in r["selectAssayBatch"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let (cal, pool) = if c["snv"].as_bool().unwrap() {
            (snv(&x), snv(&test))
        } else {
            (x.clone(), test.clone())
        };
        let mut seen: Vec<String> = Vec::new();
        let codes: Vec<usize> = c["ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| {
                let s = s.as_str().unwrap().to_string();
                if !seen.contains(&s) {
                    seen.push(s.clone());
                }
                seen.iter().position(|v| *v == s).unwrap()
            })
            .collect();
        let noise = c["noise"].as_f64().unwrap_or(0.01);
        let out = select_assay_batch(
            &cal,
            &y,
            &pool,
            &codes,
            c["batchSize"].as_u64().unwrap() as usize,
            noise,
        )
        .unwrap();
        let e = &c["expect"];
        let ids: Vec<String> = out.selected.iter().map(|k| seen[*k].clone()).collect();
        let expected: Vec<String> = e["ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap().to_string())
            .collect();
        assert_eq!(ids, expected, "{name}");
        assert_eq!(
            out.ranking.iter().map(|s| s.cluster).collect::<Vec<_>>(),
            usizes(&e["cluster"]),
            "{name}"
        );
        close(
            name,
            &out.ranking
                .iter()
                .map(|s| s.predictive_variance)
                .collect::<Vec<_>>(),
            &flat(&e["predictiveVariance"]),
            1e-9,
        );
        close(
            name,
            &out.ranking.iter().map(|s| s.silhouette).collect::<Vec<_>>(),
            &flat(&e["silhouette"]),
            1e-9,
        );
    }
}

#[test]
fn draws_match_numpy_randomstate() {
    let r = load("selection_workflows_reference.json");
    let d = &r["draws"];
    for c in d["sampleParameters"].as_array().unwrap() {
        let dists = vec![
            Distribution::numeric("integer", 1.0, 4.0, "Components").unwrap(),
            Distribution::numeric("loguniform", 1e-3, 1e3, "Lambda").unwrap(),
            Distribution::numeric("uniform", -2.0, 3.0, "Shift").unwrap(),
            Distribution::Categorical { count: 2 },
        ];
        let n = c["numCandidates"].as_u64().unwrap() as usize;
        let v = sample_parameters(&dists, n, c["seed"].as_u64().unwrap() as u32).unwrap();
        let e = c["expect"].as_array().unwrap();
        for (k, row) in e.iter().enumerate() {
            assert_eq!(v[0][k], row["Components"].as_f64().unwrap());
            close(
                "Lambda",
                &[v[1][k]],
                &[row["Lambda"].as_f64().unwrap()],
                1e-15,
            );
            close(
                "Shift",
                &[v[2][k]],
                &[row["Shift"].as_f64().unwrap()],
                1e-15,
            );
            assert_eq!(
                ["a", "b"][v[3][k] as usize],
                row["Scheme"].as_str().unwrap()
            );
        }
    }
    for c in d["randomSearch"].as_array().unwrap() {
        let got = random_search_indices(
            c["n"].as_u64().unwrap() as usize,
            c["k"].as_u64().unwrap() as usize,
            c["seed"].as_u64().unwrap() as u32,
        )
        .unwrap();
        assert_eq!(got, usizes(&c["expect"]));
    }
    for c in d["stabilityResamples"].as_array().unwrap() {
        let got = stability_resamples(
            &usizes(&c["units"]),
            c["numResamples"].as_u64().unwrap() as usize,
            c["sampleFraction"].as_f64().unwrap(),
            c["seed"].as_u64().unwrap() as u32,
        )
        .unwrap();
        let expected: Vec<Vec<usize>> =
            c["expect"].as_array().unwrap().iter().map(usizes).collect();
        assert_eq!(got, expected);
    }
    assert_eq!(
        random_search_indices(2, 3, 1).unwrap_err().id,
        "patworks:modelSelection:InvalidCandidateCount"
    );
}

#[test]
fn stability_summaries_match_both_references() {
    // SelectionStabilityTest: supports [1 0 1; 0 0 1; 0 1 1].
    let s = summarize(
        &[
            vec![true, false, true],
            vec![false, false, true],
            vec![false, true, true],
        ],
        3,
        &[],
    )
    .unwrap();
    close(
        "frequency",
        &s.frequency,
        &[1.0 / 3.0, 1.0 / 3.0, 1.0],
        1e-14,
    );
    close("jaccard", &[s.mean_jaccard], &[4.0 / 9.0], 1e-14);
    let empty = summarize(&[vec![false, false], vec![false, false]], 2, &[]).unwrap();
    assert_eq!(
        (empty.frequency.clone(), empty.mean_jaccard),
        (vec![0.0, 0.0], 1.0)
    );
    assert_eq!(
        summarize(&[], 2, &[]).unwrap_err().id,
        "patworks:modelSelection:StabilityNoSuccess"
    );
    let r = load("selection_workflows_reference.json");
    let c = &r["selectionStability"];
    let masks: Vec<Vec<bool>> = c["expect"]["supports"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            m.as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_bool().unwrap())
                .collect()
        })
        .collect();
    let mut seen: Vec<String> = Vec::new();
    let bands: Vec<usize> = c["bands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            let s = s.as_str().unwrap().to_string();
            if !seen.contains(&s) {
                seen.push(s.clone());
            }
            seen.iter().position(|v| *v == s).unwrap()
        })
        .collect();
    let p = masks[0].len();
    let s = summarize(&masks, p, &bands).unwrap();
    close(
        "frequency",
        &s.frequency,
        &flat(&c["expect"]["frequency"]),
        1e-15,
    );
    close(
        "jaccard",
        &s.jaccard.concat(),
        &flat(&c["expect"]["jaccard"]),
        1e-15,
    );
    close(
        "summaries",
        &[s.mean_jaccard, s.chance_adjusted, s.band_chance_adjusted],
        &[
            c["expect"]["meanJaccard"].as_f64().unwrap(),
            c["expect"]["chanceAdjusted"].as_f64().unwrap(),
            c["expect"]["bandChanceAdjusted"].as_f64().unwrap(),
        ],
        1e-14,
    );
    close(
        "band frequency",
        &s.band_frequency,
        &flat(&c["expect"]["bandFrequency"]),
        1e-14,
    );
}

/// A recipe of the reference's screens as the engine's chain JSON.
fn chain_of(recipe: &str) -> Chain {
    if recipe == "Raw" {
        return Chain::from_json(&CoreValue::parse("[]").unwrap()).unwrap();
    }
    let steps: Vec<String> = recipe
        .split(" -> ")
        .map(|label| match label {
            "SNV" => r#"{"step":"snv"}"#.to_string(),
            "MSC" => r#"{"step":"MSC"}"#.to_string(),
            "MeanCenter" => r#"{"step":"MeanCenter"}"#.to_string(),
            "AutoScale" => r#"{"step":"StandardScaler"}"#.to_string(),
            "SavGol(W=11,P=2,D=1)" => {
                r#"{"step":"SavGol","Window":11,"PolyOrder":2,"Derivative":1}"#.to_string()
            }
            "SavGol(W=15,P=2,D=2)" => {
                r#"{"step":"SavGol","Window":15,"PolyOrder":2,"Derivative":2}"#.to_string()
            }
            "VIP(TopK=100)" => {
                r#"{"step":"FoldPLSSelector","Method":"vip","TopK":100}"#.to_string()
            }
            other => panic!("unknown label {other}"),
        })
        .collect();
    Chain::from_json(&CoreValue::parse(&format!("[{}]", steps.join(","))).unwrap()).unwrap()
}

#[test]
fn screens_match_reference() {
    let (x, y, _) = beer();
    let r = load("selection_workflows_reference.json");
    for c in r["screenPLS"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        if ![
            "default",
            "1se",
            "weighted",
            "1se, weight on one fold",
            "selector stage",
        ]
        .contains(&name)
        {
            continue;
        }
        let folds = c["folds"].as_u64().unwrap() as usize;
        let fold_ids: Vec<usize> = (0..x.rows).map(|i| i % folds).collect();
        let pipelines: Vec<Chain> = c["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| chain_of(r.as_str().unwrap()))
            .collect();
        let counts = usizes(&c["components"]);
        let weights = c["weights"].as_array().map(|_| flat(&c["weights"]));
        let mut screen = Screen::new(
            x.clone(),
            Mat::new(y.len(), 1, y.clone()).unwrap(),
            None,
            Folds::new(&fold_ids).unwrap(),
            pipelines,
            counts.clone(),
            false,
            weights,
        )
        .unwrap();
        while screen.step() {}
        let e = c["expect"]["models"].as_array().unwrap();
        let mut inputs = Vec::new();
        for p in 0..screen.num_pipelines() {
            let o = screen.outcome(p).unwrap();
            for (ci, count) in o.counts.iter().enumerate() {
                let m = &e[p * counts.len() + ci];
                match &count.result {
                    Ok(s) => {
                        assert_eq!(m["status"], "passed", "{name}");
                        let got = [
                            s.rmsec, s.rmsecv, s.ratio, s.r2_cal, s.r2_cv, s.bias_cv, s.sep_cv,
                            s.syx_cv, s.slope_cv,
                        ];
                        let want: Vec<f64> = [
                            "rmsec", "rmsecv", "ratio", "r2Cal", "r2CV", "biasCV", "sepCV",
                            "syxCV", "slopeCV",
                        ]
                        .iter()
                        .map(|k| m[*k].as_f64().unwrap())
                        .collect();
                        close(name, &got, &want, 1e-10);
                        inputs.push(RankInput {
                            rmsecv: s.rmsecv,
                            ratio: s.ratio,
                            components: counts[ci],
                            status_passed: true,
                            fold_rmse: count.fold_rmse.clone(),
                        });
                    }
                    Err(_) => {
                        assert_eq!(m["status"], "failed", "{name}");
                        inputs.push(RankInput {
                            rmsecv: f64::NAN,
                            ratio: f64::NAN,
                            components: counts[ci],
                            status_passed: false,
                            fold_rmse: Vec::new(),
                        });
                    }
                }
            }
        }
        let opts = &c["options"];
        let tolerance = match opts["tolerance"].as_str() {
            Some("1se") => Tolerance::OneStandardError,
            _ => Tolerance::Fraction(opts["tolerance"].as_f64().unwrap_or(0.05)),
        };
        let ranking = rank(
            &inputs,
            tolerance,
            opts["max_ratio"].as_f64().unwrap_or(1.25),
            Choose::FewestComponents,
        )
        .unwrap();
        assert_eq!(
            ranking.best,
            c["expect"]["best"].as_u64().unwrap() as usize,
            "{name}"
        );
        assert_eq!(
            ranking.min_rmsecv_model,
            c["expect"]["minRmsecvModel"].as_u64().unwrap() as usize,
            "{name}"
        );
        for (i, m) in e.iter().enumerate() {
            assert_eq!(
                ranking.is_pareto[i],
                m["isPareto"].as_bool().unwrap(),
                "{name} model {i}"
            );
            assert_eq!(
                ranking.in_sweet_spot[i],
                m["inSweetSpot"].as_bool().unwrap(),
                "{name} model {i}"
            );
            assert_eq!(
                ranking.rank[i],
                m["rank"].as_u64().map(|v| v as usize),
                "{name} model {i}"
            );
        }
        close(
            name,
            &[ranking.limit],
            &[c["expect"]["limit"].as_f64().unwrap()],
            1e-10,
        );
        // 1se with one weighted fold: MATLAB's std of one fold RMSE is 0,
        // so the standard error is 0, not NaN.
        if let Some(se) = c["expect"]["standardError"].as_f64() {
            close(name, &[ranking.standard_error], &[se], 1e-10);
        }
    }
}

/// GroupCenter in a screened pipeline (wave-8 merge): the screen passes the
/// rows' groups to every fold's chain, sliced to its rows, as
/// cross_validate_chain_grouped does; the RMSECV agree to rounding. Without
/// groups GroupCenter raises its MissingGroupLabels.
#[test]
fn screen_passes_the_groups_to_group_center() {
    use patworks_core::cv::CvModel;
    use patworks_core::supervised_pipeline::cross_validate_chain_grouped;
    let (x, y, _) = beer();
    let groups: Vec<usize> = (0..x.rows).map(|i| i % 4).collect();
    let fold_ids: Vec<usize> = (0..x.rows).map(|i| (i / 2) % 5).collect();
    for json in [
        r#"[{"step": "snv"}, {"step": "GroupCenter", "mode": "centroid"}]"#,
        r#"[{"step": "snv"}, {"step": "GroupCenter", "mode": "within"}]"#,
    ] {
        let chain = Chain::from_json(&CoreValue::parse(json).unwrap()).unwrap();
        let cv = cross_validate_chain_grouped(
            &x,
            &y,
            None,
            Some(&groups),
            &chain,
            &fold_ids,
            &CvModel::Pls { scale: false },
            3,
        )
        .unwrap();
        let make = || {
            Screen::new(
                x.clone(),
                Mat::new(y.len(), 1, y.clone()).unwrap(),
                None,
                Folds::new(&fold_ids).unwrap(),
                vec![chain.clone()],
                vec![1, 3],
                false,
                None,
            )
            .unwrap()
        };
        let mut screen = make().with_groups(Some(groups.clone())).unwrap();
        while screen.step() {}
        let o = screen.outcome(0).unwrap();
        for (ci, a) in [1usize, 3].iter().enumerate() {
            let s = o.counts[ci]
                .result
                .as_ref()
                .unwrap_or_else(|e| panic!("{json}: {}", e.message));
            assert!(
                (s.rmsecv - cv.rmsecv[a - 1]).abs() <= 1e-10 * cv.rmsecv[a - 1],
                "{json} {a}: {} vs {}",
                s.rmsecv,
                cv.rmsecv[a - 1]
            );
        }
        let mut bare = make();
        while bare.step() {}
        let e = bare.outcome(0).unwrap().counts[0]
            .result
            .as_ref()
            .unwrap_err();
        assert_eq!(e.id, "patworks:preprocessing:MissingGroupLabels", "{json}");
        assert!(make().with_groups(Some(vec![0; 3])).is_err());
    }
}
