//! `reference_run` (patworks.monitoring.replayReferenceRun) against the
//! "referenceRun" cases of `adaptation_patworks.json` (ReferenceRunTest's
//! hand cases, tools/extract_adaptation_fixtures.py) and the independent
//! NumPy reference of `adaptation_reference.json`
//! (tools/make_adaptation_reference.py). tools/check_adaptation.mjs runs the
//! same cases through web/patworks.js, with the ID and table handling of
//! the JavaScript side.

mod common;

use common::{assert_close, flat, load, matrix, number};
use patworks_core::reference_run::{
    endpoint_weights, match_assays, reference_scores, replay_analyte, AnalyteReplay, Anchor, Assay,
    Initial, ScoreOptions, SpectralMethod,
};
use serde_json::Value;

struct Replay {
    status: Vec<&'static str>,
    scores: patworks_core::Mat,
    assays: Vec<(Option<usize>, Option<usize>, &'static str)>,
    analytes: Vec<AnalyteReplay>,
}

fn optional(v: &Value) -> f64 {
    v.as_f64().unwrap_or(f64::NAN)
}

/// The engine's part of replayReferenceRun on a fixture case (numeric
/// clocks; IDs resolved here as the JavaScript side does).
fn replay(case: &Value, options: &Value) -> patworks_core::Result<Replay> {
    let x = matrix(&case["X"]);
    let library = matrix(&case["library"]);
    let scans = case["scans"].as_array().unwrap();
    let ids: Vec<&str> = scans
        .iter()
        .map(|s| s["ScanID"].as_str().unwrap())
        .collect();
    let clock: Vec<f64> = scans.iter().map(|s| number(&s["ScanTime"])).collect();
    let reference = options
        .get("referenceScanId")
        .and_then(Value::as_str)
        .map_or(0, |id| {
            ids.iter().position(|s| *s == id).unwrap_or(usize::MAX)
        });
    let window = options.get("predictionWindow").map_or(1.0, number) as usize;
    let min_assays = options.get("minAssays").map_or(4.0, number) as usize;
    let o = ScoreOptions {
        library_variables: options
            .get("libraryVariables")
            .map(|v| flat(v).iter().map(|&c| c as usize).collect()),
        scan_axis: options.get("scanAxis").map(flat),
        library_axis: options.get("libraryAxis").map(flat),
        method: if options.get("spectralMethod").and_then(Value::as_str)
            == Some("centered-gradient")
        {
            SpectralMethod::CenteredGradient
        } else {
            SpectralMethod::Direct
        },
        window: 1,
    };
    let s = reference_scores(&x, reference, &library, &o)?;
    let initial: Vec<(String, Initial)> = case["initial"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            (
                i["Analyte"].as_str().unwrap().to_string(),
                Initial {
                    component: number(&i["Component"]) as usize,
                    slope: number(&i["Slope"]),
                    intercept: number(&i["Intercept"]),
                },
            )
        })
        .collect();
    let rows = case["assays"].as_array().unwrap();
    let mut sorted: Vec<&str> = rows
        .iter()
        .map(|a| a["AssayID"].as_str().unwrap())
        .collect();
    sorted.sort();
    let origin = clock[0];
    let assays: Vec<Assay> = rows
        .iter()
        .map(|a| Assay {
            analyte: initial
                .iter()
                .position(|(n, _)| n == a["Analyte"].as_str().unwrap())
                .unwrap(),
            sample: optional(&a["SampleTime"]) - origin,
            available: optional(&a["AvailableTime"]) - origin,
            value: optional(&a["Value"]),
            evaluation: a["Role"] == "evaluation",
            anchor: match a.get("AnchorScanID").and_then(Value::as_str) {
                None => Anchor::None,
                Some(id) => ids
                    .iter()
                    .position(|s| *s == id)
                    .map_or(Anchor::Unknown, Anchor::Row),
            },
            id_rank: sorted
                .iter()
                .position(|s| *s == a["AssayID"].as_str().unwrap())
                .unwrap() as f64,
        })
        .collect();
    let shifted: Vec<f64> = clock.iter().map(|t| t - origin).collect();
    let matches = match_assays(&shifted, &s.status, &assays)?;
    let weights = endpoint_weights(window);
    let analytes = initial
        .iter()
        .enumerate()
        .map(|(j, (_, init))| {
            replay_analyte(
                &s.status,
                &s.scores.column(init.component),
                j,
                *init,
                &assays,
                &matches,
                min_assays,
                &weights,
            )
        })
        .collect();
    Ok(Replay {
        status: s.status.iter().map(|t| t.label()).collect(),
        scores: s.scores,
        assays: matches
            .iter()
            .map(|m| (m.matched_row, m.first_eligible, m.status.label()))
            .collect(),
        analytes,
    })
}

fn pair(v: &Value) -> (Vec<f64>, f64) {
    (flat(&v[0]), number(&v[1]))
}

#[test]
fn patworks_reference_run_cases() {
    let fixture = load("adaptation_patworks.json");
    let cases = fixture["referenceRun"].as_array().unwrap();
    assert_eq!(cases.len(), 17);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let e = &case["expect"];
        let r = replay(case, &case["options"]).unwrap_or_else(|err| panic!("{name}: {err}"));
        if let Some(v) = e.get("gScore") {
            let (want, tol) = pair(v);
            assert_close(name, &r.scores.column(0), &want, tol, 0.0);
        }
        if let Some(v) = e.get("gVersion") {
            let want: Vec<usize> = flat(v).iter().map(|&x| x as usize).collect();
            assert_eq!(r.analytes[0].version, want, "{name}");
        }
        if let Some(v) = e.get("gPrediction") {
            let (want, tol) = pair(v);
            assert_close(name, &r.analytes[0].prediction, &want, tol, 0.0);
        }
        if let Some(v) = e.get("traceSlope") {
            let row = number(&e["traceRow"]) as usize;
            let g = &r.analytes[0];
            let c = &g.calibrations[g.version[row]];
            let (slope, tol) = pair(v);
            assert!(
                (c.slope - slope[0]).abs() <= tol,
                "{name}: slope {}",
                c.slope
            );
            let (intercept, tol) = pair(&e["traceIntercept"]);
            assert!(
                (c.intercept - intercept[0]).abs() <= tol,
                "{name}: intercept {}",
                c.intercept
            );
        }
        if let Some(v) = e.get("firstEligible") {
            let k = number(&v[0]) as usize;
            assert_eq!(r.assays[k].1, Some(number(&v[1]) as usize), "{name}");
            let g = &r.analytes[0];
            let first = g.calibrations[1].first_row;
            assert_eq!(
                number(&case["scans"][first]["ScanTime"]),
                number(&e["version1Time"]),
                "{name}"
            );
        }
        if let Some(v) = e.get("weights") {
            let (want, tol) = pair(v);
            let row = number(&e["traceRow"]) as usize;
            let g = &r.analytes[0];
            assert_eq!(g.window_start[row], row - 2, "{name}");
            let w = endpoint_weights(3);
            assert_close(name, &w, &want, tol, 0.0);
            let combined: f64 = w
                .iter()
                .zip(&g.raw[row - 2..=row])
                .map(|(a, b)| a * b)
                .sum();
            assert!(
                (combined - g.prediction[row]).abs() <= number(&e["weightedPrediction"]),
                "{name}"
            );
            let versions: Vec<usize> = g.version[row - 2..=row].to_vec();
            assert_eq!(versions, vec![0, 0, 1], "{name}");
        }
        if let Some(v) = e.get("assayStatus") {
            let want: Vec<&str> = v
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s.as_str().unwrap())
                .collect();
            let got: Vec<&str> = r.assays.iter().map(|a| a.2).collect();
            assert_eq!(got, want, "{name}");
        }
        if e.get("updates").is_some() {
            assert!(
                r.analytes
                    .iter()
                    .all(|a| a.updates.is_empty() && a.calibrations.len() == 1),
                "{name}"
            );
        }
        if e.get("gStatus3").is_some() {
            let g = &r.analytes[0];
            let labels: Vec<&str> = g.status[..3].iter().map(|s| s.label()).collect();
            assert_eq!(
                labels,
                ["awaiting reference", "awaiting reference", "scored"],
                "{name}"
            );
            assert!((g.raw[2] - 1.0).abs() <= 1e-14, "{name}");
            assert!(g.prediction[5].is_nan(), "{name}");
            assert_eq!(r.assays[0].2, "unusable matched scan", "{name}");
            let bad = replay(case, &e["error"]["options"]).err().unwrap();
            assert_eq!(bad.id, "patworks:monitoring:RunReference", "{name}");
        }
        if e.get("predictionIsRaw").is_some() {
            let g = &r.analytes[0];
            assert_eq!(g.window_start[7], 7, "{name}");
            assert_eq!(g.prediction[7], g.raw[7], "{name}");
            assert_eq!(r.status[5], "invalid intensity", "{name}");
        }
        if let Some(v) = e.get("lastUpdate") {
            let u = r.analytes[0].updates.last().unwrap();
            assert_eq!(u.status.label(), v[0].as_str().unwrap(), "{name}");
            assert_eq!(u.active_version, 0, "{name}");
        }
        if let Some(v) = e.get("scores") {
            let (want, tol) = pair(v);
            assert_close(name, &r.scores.data, &want, tol, 0.0);
        }
        if let Some(v) = e.get("score3") {
            let (want, tol) = pair(v);
            assert_eq!(r.status[3], "scored", "{name}");
            assert_close(name, r.scores.row(3), &want, tol, 0.0);
        }
        if let Some(errors) = e.get("errors") {
            let grid = replay(case, &errors[0]["options"]).err().unwrap();
            assert_eq!(grid.id, "patworks:monitoring:RunGrid", "{name}");
            let mut late = case.clone();
            late["assays"] = errors[1]["assays"].clone();
            let clock = replay(&late, &errors[1]["options"]).err().unwrap();
            assert_eq!(clock.id, "patworks:monitoring:RunClock", "{name}");
        }
    }
}

#[test]
fn smoothing_windows_and_dependent_libraries_are_refused() {
    let fixture = load("adaptation_patworks.json");
    let case = &fixture["referenceRun"][0];
    let x = matrix(&case["X"]);
    let library = matrix(&case["library"]);
    let mut o = ScoreOptions {
        method: SpectralMethod::CenteredGradient,
        window: 3,
        ..ScoreOptions::default()
    };
    assert_eq!(
        reference_scores(&x, 0, &library, &o).unwrap_err().id,
        "patworks:online:LoessSmoothing"
    );
    o.method = SpectralMethod::Direct;
    assert_eq!(
        reference_scores(&x, 0, &library, &o).unwrap_err().id,
        "patworks:monitoring:RunPreprocessing"
    );
    o.window = 1;
    let twice = patworks_core::Mat::new(2, 3, vec![1.0, 0.0, 0.0, 2.0, 0.0, 0.0]).unwrap();
    assert_eq!(
        reference_scores(&x, 0, &twice, &o).unwrap_err().id,
        "patworks:regression:RankDeficientSpectra"
    );
    o.library_variables = Some(vec![1, 0, 2]);
    assert_eq!(
        reference_scores(&x, 0, &library, &o).unwrap_err().id,
        "patworks:monitoring:RunGrid"
    );
}

#[test]
fn independent_reference() {
    let reference = load("adaptation_reference.json");
    let r = &reference["referenceRun"];
    let tol = &r["tolerances"];
    for (method, want) in r["runs"].as_object().unwrap() {
        let mut options = r["options"].clone();
        options["libraryVariables"] = r["variables"].clone();
        options["spectralMethod"] = Value::String(method.clone());
        let got = replay(r, &options).unwrap();
        let scores = flat(&want["scores"]);
        assert_close(
            method,
            &got.scores.data,
            &scores,
            number(&tol["scores"]),
            0.0,
        );
        let status: Vec<&str> = want["scanStatus"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap())
            .collect();
        assert_eq!(got.status, status, "{method}");
        for (k, (matched, first, label)) in got.assays.iter().enumerate() {
            assert_eq!(
                matched.map(|v| v as f64),
                want["assayMatched"][k].as_f64(),
                "{method} assay {k}"
            );
            assert_eq!(
                first.map(|v| v as f64),
                want["assayFirst"][k].as_f64(),
                "{method} assay {k}"
            );
            assert_eq!(
                *label,
                want["assayStatus"][k].as_str().unwrap(),
                "{method} assay {k}"
            );
        }
        for (j, a) in got.analytes.iter().enumerate() {
            let w = &want["analytes"][j];
            let version: Vec<usize> = flat(&w["version"]).iter().map(|&v| v as usize).collect();
            assert_eq!(a.version, version, "{method} analyte {j}");
            let start: Vec<usize> = flat(&w["windowStart"])
                .iter()
                .map(|&v| v as usize)
                .collect();
            assert_eq!(a.window_start, start, "{method} analyte {j}");
            assert_close(
                method,
                &a.raw,
                &flat(&w["raw"]),
                number(&tol["prediction"]),
                0.0,
            );
            assert_close(
                method,
                &a.prediction,
                &flat(&w["prediction"]),
                number(&tol["prediction"]),
                0.0,
            );
            let calibrations = w["calibrations"].as_array().unwrap();
            assert_eq!(
                a.calibrations.len(),
                calibrations.len(),
                "{method} analyte {j}"
            );
            for (c, e) in a.calibrations.iter().zip(calibrations) {
                assert_eq!(c.first_row as f64, number(&e["firstRow"]));
                assert!(
                    (c.slope - number(&e["slope"])).abs()
                        <= number(&tol["slope"]) * number(&e["slope"]).abs().max(1.0)
                );
                assert!(
                    (c.intercept - number(&e["intercept"])).abs()
                        <= number(&tol["slope"]) * number(&e["intercept"]).abs().max(1.0)
                );
            }
            assert_eq!(
                a.updates.len(),
                w["updates"].as_array().unwrap().len(),
                "{method} analyte {j}"
            );
        }
    }
}
