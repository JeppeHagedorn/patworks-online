//! Cosmic-ray repair and detector noise against PATworks' own numbers
//! (raman_patworks.json, tools/extract_raman_fixtures.py) and against an
//! independent NumPy reference on other data (raman_reference.json,
//! tools/make_raman_reference.py).

use patworks_core::baselines::{hampel, hampel_points};
use patworks_core::cosmic_rays::{repair_group, GroupRepair, Method, Options};
use patworks_core::detector_noise::{darks, transfer, Transfer, TransferOptions};
use serde_json::Value;

fn load(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn list(v: &Value) -> Vec<f64> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect()
}

fn indices(v: &Value) -> Vec<usize> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_u64().unwrap() as usize)
        .collect()
}

/// A list of rows as (row-major values, rows, columns).
fn matrix(v: &Value) -> (Vec<f64>, usize, usize) {
    let rows: Vec<Vec<f64>> = v.as_array().unwrap().iter().map(list).collect();
    (rows.concat(), rows.len(), rows[0].len())
}

#[track_caller]
fn close(name: &str, actual: f64, expected: f64, relative: f64, absolute: f64) {
    let bound = absolute.max(relative * expected.abs());
    assert!(
        (actual - expected).abs() <= bound,
        "{name}: {actual} for {expected}"
    );
}

/// The options of a case under their JavaScript names, for a group of `m`.
fn options(given: &Value, m: usize) -> Options {
    let method = match given["method"].as_str().unwrap_or("auto") {
        "ubs" => Method::Ubs,
        "replicates" => Method::Replicates,
        "pair" => Method::Pair,
        _ if m == 2 => Method::Pair,
        _ => Method::Replicates,
    };
    let mut o = Options::new(method);
    for (key, value) in given.as_object().unwrap() {
        let number = value.as_f64().unwrap_or(f64::NAN);
        match key.as_str() {
            "method" | "detectOnly" => {}
            "threshold" => o.threshold = number,
            "gain" => o.gain = number,
            "readVariance" | "sigNu" => o.read_variance = number,
            "readNoise" => o.read_variance = number * number,
            "width" => o.width = number as usize,
            "maxEventWidth" => o.max_event_width = number as usize,
            "offset" => o.offset = value.as_bool().unwrap(),
            "saturationLevel" => o.saturation_level = number,
            _ => panic!("unknown option {key}"),
        }
    }
    o
}

/// Every group of a case, with the dataset's rows in group order.
fn groups_of(case: &Value) -> Vec<Vec<usize>> {
    let labels = case["groups"].as_array().unwrap();
    let mut distinct: Vec<&Value> = Vec::new();
    for label in labels {
        if !distinct.contains(&label) {
            distinct.push(label);
        }
    }
    distinct.sort_by_key(|v| (v.as_u64(), v.as_str().map(str::to_owned)));
    let ids = case.get("scanIds").map(|v| v.as_array().unwrap());
    distinct
        .iter()
        .map(|label| {
            let mut rows: Vec<usize> = (0..labels.len())
                .filter(|&i| labels[i] == **label)
                .collect();
            if let Some(ids) = ids {
                rows.sort_by_key(|&i| (ids[i].as_u64(), ids[i].as_str().map(str::to_owned)));
            }
            rows
        })
        .collect()
}

/// (rows, repair) of every group with more than one scan. `detail` is a row.
fn repairs(case: &Value, detail: Option<usize>) -> Vec<(Vec<usize>, GroupRepair)> {
    let (x, _, p) = matrix(&case["X"]);
    groups_of(case)
        .into_iter()
        .filter(|rows| rows.len() > 1)
        .map(|rows| {
            let group: Vec<f64> = rows
                .iter()
                .flat_map(|&i| x[i * p..(i + 1) * p].to_vec())
                .collect();
            let wanted = detail.and_then(|row| rows.iter().position(|&i| i == row));
            let o = options(&case["options"], rows.len());
            let repair = repair_group(&group, rows.len(), p, &o, wanted).unwrap();
            (rows, repair)
        })
        .collect()
}

#[test]
fn cosmic_rays_meet_patworks() {
    let fixture = load("raman_patworks.json");
    let mean = list(&fixture["cosmicRays"]["mean"]);
    for case in fixture["cosmicRays"]["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let e = &case["expected"];
        let (x, n, p) = matrix(&case["X"]);
        let found = repairs(case, Some(0));
        let mut corrected = x.clone();
        let mut flagged = vec![Vec::new(); n];
        let mut reviewed = vec![Vec::new(); n];
        let mut events = Vec::new();
        for (rows, repair) in &found {
            for c in &repair.changes {
                corrected[rows[c.scan] * p + c.column] = c.replacement;
                flagged[rows[c.scan]].push(c.column);
            }
            for v in &repair.events {
                if !v.reason.is_empty() {
                    reviewed[rows[v.scan]].extend(v.first..=v.last);
                }
                events.push((
                    rows[v.scan],
                    v.first,
                    v.last - v.first + 1,
                    v.reason,
                    v.peak,
                ));
            }
        }
        if let Some(rows) = e["flagged"].as_array() {
            let expected: Vec<Vec<usize>> = rows.iter().map(indices).collect();
            assert_eq!(flagged, expected, "{name}: flagged");
        }
        if let Some(list) = e["events"].as_array() {
            let expected: Vec<_> = list
                .iter()
                .map(|v| {
                    let at = |key: &str| v[key].as_u64().unwrap() as usize;
                    (
                        at("row"),
                        at("first"),
                        at("width"),
                        v["reason"].as_str().unwrap(),
                    )
                })
                .collect();
            let actual: Vec<_> = events.iter().map(|v| (v.0, v.1, v.2, v.3)).collect();
            assert_eq!(actual, expected, "{name}: events");
        }
        if e["peaks"].is_array() {
            assert_eq!(
                events.iter().map(|v| v.4).collect::<Vec<_>>(),
                indices(&e["peaks"]),
                "{name}"
            );
        }
        for (key, has, wanted) in [
            ("reviewed", &reviewed, true),
            ("mustFlag", &flagged, true),
            ("notFlagged", &flagged, false),
        ] {
            for (row, columns) in e[key].as_array().into_iter().flatten().enumerate() {
                for column in indices(columns) {
                    assert_eq!(
                        has[row].contains(&column),
                        wanted,
                        "{name}: {key} {row} {column}"
                    );
                }
            }
        }
        if let Some(count) = e["reviewCount"].as_u64() {
            assert_eq!(reviewed.concat().len() as u64, count, "{name}: review");
        }
        if let Some(channel) = e["notReviewed"].as_u64() {
            assert!(!reviewed.concat().contains(&(channel as usize)), "{name}");
        }
        if let Some(width) = e["minWidth"].as_u64() {
            assert!(events[0].2 as u64 >= width, "{name}: width {}", events[0].2);
        }
        if let Some(list) = e["eventReasons"].as_array() {
            assert_eq!(
                events.iter().map(|v| v.3).collect::<Vec<_>>(),
                list.iter().map(|v| v.as_str().unwrap()).collect::<Vec<_>>(),
                "{name}"
            );
        }
        if e["eventRows"].is_array() {
            assert_eq!(
                events.iter().map(|v| v.0).collect::<Vec<_>>(),
                indices(&e["eventRows"]),
                "{name}"
            );
        }
        if e["firstChannels"].is_array() {
            assert_eq!(
                events.iter().map(|v| v.1).collect::<Vec<_>>(),
                indices(&e["firstChannels"]),
                "{name}"
            );
        }
        if let Some(reason) = e["everyReason"].as_str() {
            assert!(
                !events.is_empty() && events.iter().all(|v| v.3 == reason),
                "{name}"
            );
        }
        if let Some(reason) = e["someReason"].as_str() {
            assert!(events.iter().any(|v| v.3 == reason), "{name}");
        }
        let (rows, repair) = &found[0];
        for (key, value) in [("scale", 0), ("offset", 1)] {
            for (row, expected) in e[key].as_array().into_iter().flatten().enumerate() {
                let scan = &repair.scans[rows.iter().position(|&i| i == row).unwrap()];
                let actual = if value == 0 { scan.scale } else { scan.offset };
                close(name, actual, expected.as_f64().unwrap(), 0.0, 1e-12);
            }
        }
        if let Some(limit) = e["limit"].as_f64() {
            for v in &repair.detail.as_ref().unwrap().limit {
                close(name, *v, limit, 1e-12, 0.0);
            }
        }
        if let Some(score) = e["peakScore"].as_f64() {
            close(name, repair.events[0].peak_score, score, 1e-12, 0.0);
        }
        if e["corrected"].is_array() && case["options"]["detectOnly"].is_null() {
            for (actual, expected) in corrected.iter().zip(matrix(&e["corrected"]).0) {
                close(name, *actual, expected, 0.0, 1e-9);
            }
        }
        if let [low, high] = list_or_empty(&e["noiseRatio"])[..] {
            assert!(
                repair
                    .scans
                    .iter()
                    .all(|s| s.noise_ratio > low && s.noise_ratio < high),
                "{name}"
            );
        }
        if e["clean"].is_object() {
            // The repaired channels lie within 5 standard deviations of the truth.
            let gains = list(&e["clean"]["gains"]);
            for (row, columns) in flagged.iter().enumerate() {
                for &j in columns {
                    let truth = gains[row] * mean[j];
                    let deviation = (corrected[row * p + j] - truth).abs() / truth.sqrt();
                    assert!(
                        deviation < e["clean"]["maxDeviation"].as_f64().unwrap(),
                        "{name}: {deviation}"
                    );
                }
            }
        }
        for d in e["donors"].as_array().into_iter().flatten() {
            let at = |key: &str| d[key].as_u64().unwrap() as usize;
            let change = repair
                .changes
                .iter()
                .find(|c| rows[c.scan] == at("row") && c.column == at("column"))
                .unwrap();
            assert_eq!(
                (rows[change.donor], change.donor_count),
                (at("donor"), at("count")),
                "{name}"
            );
        }
        if let Some(value) = e["replacement"]["donorValue"].as_f64() {
            let column = e["replacement"]["column"].as_u64().unwrap() as usize;
            let change = repair
                .changes
                .iter()
                .find(|c| c.scan == 0 && c.column == column)
                .unwrap();
            close(
                name,
                change.replacement,
                repair.scans[0].scale * value,
                1e-12,
                0.0,
            );
        }
        if e["lastScan"].is_object() {
            assert!(repair.scans.last().unwrap().mismatch, "{name}");
        }
    }
}

fn list_or_empty(v: &Value) -> Vec<f64> {
    if v.is_array() {
        list(v)
    } else {
        Vec::new()
    }
}

#[test]
fn ubs_meets_patworks_independent_search() {
    let fixture = load("raman_patworks.json");
    let ubs = &fixture["cosmicRays"]["ubs"];
    let (absolute, relative) = (
        ubs["scaleAbsTol"].as_f64().unwrap(),
        ubs["relTol"].as_f64().unwrap(),
    );
    for c in ubs["cases"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let (x, _, p) = matrix(&c["X"]);
        let mut o = Options::new(Method::Ubs);
        o.read_variance = c["sigNu"].as_f64().unwrap();
        for scan in 0..2 {
            let r = repair_group(&x, 2, p, &o, Some(scan)).unwrap();
            close(
                name,
                r.scans[scan].scale,
                c["scale"][scan].as_f64().unwrap(),
                0.0,
                absolute,
            );
            for (actual, expected) in r.detail.unwrap().limit.iter().zip(list(&c["limit"][scan])) {
                close(name, *actual, expected, relative, 0.0);
            }
            let changes: Vec<_> = r.changes.iter().filter(|v| v.scan == scan).collect();
            assert_eq!(
                changes.iter().map(|v| v.column).collect::<Vec<_>>(),
                indices(&c["flagged"][scan]),
                "{name}"
            );
            for change in changes {
                close(
                    name,
                    change.replacement,
                    c["corrected"][scan][change.column].as_f64().unwrap(),
                    relative,
                    0.0,
                );
            }
        }
    }
}

/// Everything the NumPy reference holds: the line, the limits and scores,
/// the events and every repaired value. 1e-9 relative: the reference solves
/// each round by an orthogonal factorisation, here closed formulas; the
/// rounds stop at 1e-12 of the scale.
#[test]
fn cosmic_rays_meet_the_independent_reference() {
    let reference = load("raman_reference.json");
    for case in reference["cosmicRays"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let e = &case["expected"];
        let found = repairs(case, None);
        let mut events = Vec::new();
        let mut changes = Vec::new();
        for (rows, repair) in &found {
            for (scan, row) in repair.scans.iter().zip(rows) {
                let at = |key: &str| e[key][*row].as_f64();
                for (key, actual, absolute) in [
                    ("scale", scan.scale, 0.0),
                    ("offset", scan.offset, 1e-7),
                    ("noiseRatio", scan.noise_ratio, 0.0),
                ] {
                    match at(key) {
                        Some(expected) => {
                            close(&format!("{name} {key}"), actual, expected, 1e-9, absolute)
                        }
                        None => assert!(actual.is_nan(), "{name} {key}: {actual}"),
                    }
                }
                assert_eq!(
                    scan.offset_fitted,
                    e["offsetFitted"][*row].as_bool().unwrap(),
                    "{name}"
                );
                assert_eq!(
                    scan.mismatch,
                    e["scans"][*row]["reason"] == "GlobalMismatch",
                    "{name}"
                );
                if !repair.reason.is_empty() {
                    assert_eq!(e["scans"][*row]["reason"], repair.reason, "{name}");
                }
            }
            events.extend(repair.events.iter().map(|v| (rows, v)));
            changes.extend(repair.changes.iter().map(|c| {
                (
                    rows[c.scan],
                    c.column,
                    c.replacement,
                    rows[c.donor],
                    c.donor_count,
                )
            }));
        }
        let expected = e["events"].as_array().unwrap();
        assert_eq!(events.len(), expected.len(), "{name}: events");
        for ((rows, v), w) in events.iter().zip(expected) {
            let at = |key: &str| w[key].as_u64().unwrap() as usize;
            assert_eq!(
                [
                    rows[v.scan],
                    v.first,
                    v.last,
                    v.peak,
                    v.repair_first,
                    v.repair_last
                ],
                [
                    at("row"),
                    at("first"),
                    at("last"),
                    at("peak"),
                    at("repairFirst"),
                    at("repairLast")
                ],
                "{name}"
            );
            assert_eq!(v.reason, w["reason"], "{name}");
            assert_eq!(
                v.donors.iter().map(|&k| rows[k]).collect::<Vec<_>>(),
                indices(&w["donors"]),
                "{name}: donors"
            );
            match w["peakScore"].as_f64() {
                Some(score) => close(name, v.peak_score, score, 1e-9, 0.0),
                None => assert!(v.peak_score.is_nan(), "{name}"),
            }
        }
        changes.sort_by_key(|c| (c.0, c.1));
        let expected = e["changes"].as_array().unwrap();
        assert_eq!(changes.len(), expected.len(), "{name}: changes");
        for (c, w) in changes.iter().zip(expected) {
            let at = |key: &str| w[key].as_u64().unwrap() as usize;
            assert_eq!(
                (c.0, c.1, c.3, c.4),
                (at("row"), at("column"), at("donor"), at("donorCount")),
                "{name}"
            );
            close(name, c.2, w["replacement"].as_f64().unwrap(), 1e-9, 0.0);
        }
        for d in e["detail"].as_array().unwrap() {
            let row = d["row"].as_u64().unwrap() as usize;
            let detail = repairs(case, Some(row))
                .into_iter()
                .find_map(|(_, r)| r.detail)
                .unwrap();
            for (key, actual, absolute) in [
                ("limit", &detail.limit, 0.0),
                ("score", &detail.score, 1e-8),
            ] {
                if d[key].is_null() {
                    assert!(actual.iter().all(|v| v.is_nan()), "{name}: {key}");
                } else {
                    for (a, b) in actual.iter().zip(list(&d[key])) {
                        close(&format!("{name} {key}"), *a, b, 1e-9, absolute);
                    }
                }
            }
        }
    }
}

/// The result of a pair is the same whatever unit the counts are in, with
/// the gain in the same unit. PATworks drops the offset at high counts.
#[test]
fn large_counts_keep_the_offset() {
    let fixture = load("raman_patworks.json");
    let case = &fixture["cosmicRays"]["cases"][0];
    let (x, _, p) = matrix(&case["X"]);
    let run = |unit: f64| {
        let scaled: Vec<f64> = x
            .iter()
            .enumerate()
            .map(|(k, v)| (v + if k < p { 400.0 } else { 0.0 }) * unit)
            .collect();
        let mut o = Options::new(Method::Pair);
        o.gain = unit;
        repair_group(&scaled, 2, p, &o, Some(0)).unwrap()
    };
    let one = run(1.0);
    assert!(one.scans[0].offset_fitted && (one.scans[0].offset - 400.0).abs() < 60.0);
    for unit in [10.0, 100.0, 1000.0, 10000.0] {
        let r = run(unit);
        assert_eq!(
            r.changes
                .iter()
                .map(|c| (c.scan, c.column))
                .collect::<Vec<_>>(),
            one.changes
                .iter()
                .map(|c| (c.scan, c.column))
                .collect::<Vec<_>>()
        );
        assert!(r.scans[0].offset_fitted);
        for (a, b) in r
            .detail
            .unwrap()
            .score
            .iter()
            .zip(&one.detail.as_ref().unwrap().score)
        {
            close("score", *a, *b, 1e-10, 1e-10);
        }
    }
}

#[test]
fn other_order_same_repair() {
    let fixture = load("raman_patworks.json");
    let case = fixture["cosmicRays"]["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "three_scans")
        .unwrap();
    let (x, m, p) = matrix(&case["X"]);
    let run = |order: &[usize]| {
        let rows: Vec<f64> = order
            .iter()
            .flat_map(|&i| x[i * p..(i + 1) * p].to_vec())
            .collect();
        let r = repair_group(&rows, m, p, &Options::new(Method::Replicates), None).unwrap();
        let mut all: Vec<_> = r
            .changes
            .iter()
            .map(|c| (order[c.scan], c.column, c.replacement))
            .collect();
        all.sort_by_key(|c| (c.0, c.1));
        all
    };
    for (a, b) in run(&[0, 1, 2]).iter().zip(run(&[2, 0, 1])) {
        assert_eq!((a.0, a.1), (b.0, b.1));
        close("replacement", a.2, b.2, 1e-10, 0.0);
    }
}

#[test]
fn cosmic_ray_refusals() {
    let o = Options::new(Method::Pair);
    let id = |x: &[f64], m, p, o: &Options| repair_group(x, m, p, o, None).unwrap_err().id;
    assert_eq!(
        id(&[1.0; 6], 3, 2, &o),
        "patworks:preprocessing:CosmicRayChannels"
    );
    assert_eq!(
        id(&[1.0; 9], 3, 3, &o),
        "patworks:preprocessing:CosmicRayGroupSize"
    );
    assert_eq!(
        id(&[1.0, f64::NAN, 1.0, 1.0, 1.0, 1.0], 2, 3, &o),
        "patworks:preprocessing:CosmicRayNonFinite"
    );
    assert_eq!(
        id(&[-9.0; 6], 2, 3, &Options::new(Method::Ubs)),
        "patworks:preprocessing:CosmicRayNegativeVariance"
    );
}

fn check_darks(name: &str, x: &Value, given: &Value, e: &Value, tolerance: f64) {
    let (x, k, p) = matrix(x);
    let r = darks(
        &x,
        k,
        p,
        given["threshold"].as_f64().unwrap_or(5.0),
        given["saturationLevel"].as_f64().unwrap_or(f64::INFINITY),
    )
    .unwrap();
    for (key, actual) in [
        ("readVariance", r.read_variance),
        ("readVarianceSE", r.read_variance_se),
        ("nominalSE", r.nominal_se),
        ("medianReadVariance", r.median_read_variance),
        ("consistencyConstant", r.consistency_constant),
        ("dispersion", r.dispersion),
    ] {
        if let Some(expected) = e[key].as_f64() {
            close(&format!("{name} {key}"), actual, expected, tolerance, 0.0);
        }
    }
    assert_eq!(r.used as u64, e["used"].as_u64().unwrap(), "{name}");
    assert_eq!(
        r.degrees_of_freedom as u64,
        e["degreesOfFreedom"].as_u64().unwrap(),
        "{name}"
    );
    assert_eq!(
        (0..p)
            .filter(|&j| !r.reasons[j].is_empty())
            .collect::<Vec<_>>(),
        indices(&e["excluded"]),
        "{name}"
    );
    let hits: Vec<_> = e["flagged"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            (
                v["row"].as_u64().unwrap() as usize,
                v["column"].as_u64().unwrap() as usize,
            )
        })
        .collect();
    assert_eq!(r.hits, hits, "{name}");
    for (key, actual) in [("meanDark", &r.mean_dark), ("channelVariance", &r.variance)] {
        for (a, b) in actual.iter().zip(list(&e[key])) {
            close(&format!("{name} {key}"), *a, b, tolerance, 1e-12);
        }
    }
}

#[test]
fn dark_scans() {
    let fixture = load("raman_patworks.json");
    let noise = &fixture["detectorNoise"];
    check_darks(
        "darks",
        &noise["darks"]["X"],
        &Value::Null,
        &noise["darks"],
        1e-10,
    );
    check_darks(
        "two darks",
        &noise["twoDarks"]["X"],
        &Value::Null,
        &noise["twoDarks"],
        1e-12,
    );
    for case in load("raman_reference.json")["detectorNoise"]["darks"]
        .as_array()
        .unwrap()
    {
        check_darks(
            case["name"].as_str().unwrap(),
            &case["X"],
            &case["options"],
            &case["expected"],
            1e-10,
        );
    }
}

fn check_transfer(name: &str, r: &Transfer, e: &Value) {
    // PATworks' tolerances for its own reference: 1e-8, and 1e-6 for what
    // depends on the square root of the information.
    for (key, actual, tolerance) in [
        ("gain", r.gain, 1e-8),
        ("readVariance", r.read_variance, 1e-8),
        ("gainSE", r.gain_se, 1e-6),
        ("readVarianceSE", r.read_variance_se, 1e-6),
        ("dispersion", r.dispersion, 1e-6),
        ("scaleStatistic", r.scale_check.statistic, 1e-6),
    ] {
        close(
            &format!("{name} {key}"),
            actual,
            e[key].as_f64().unwrap(),
            tolerance,
            0.0,
        );
    }
    close(
        name,
        r.curvature.z_score,
        e["curvatureZ"].as_f64().unwrap(),
        1e-6,
        1e-7,
    );
    close(
        name,
        r.scale_check.p_value,
        e["scalePValue"].as_f64().unwrap(),
        1e-5,
        1e-300,
    );
    assert_eq!(
        r.scale_check.degrees_of_freedom as u64,
        e["scaleDegreesOfFreedom"].as_u64().unwrap(),
        "{name}"
    );
    assert_eq!(r.used as u64, e["used"].as_u64().unwrap(), "{name}");
    let left_out: Vec<_> = (0..r.reasons.len())
        .filter(|&k| !r.reasons[k].is_empty())
        .collect();
    assert_eq!(left_out, indices(&e["excluded"]), "{name}");
    for (a, b) in r.fitted.iter().zip(list(&e["fitted"])) {
        close(name, *a, b, 1e-8, 0.0);
    }
    for (a, b) in r.scale_check.scales.iter().zip(list(&e["scales"])) {
        close(name, *a, b, 1e-6, 1e-12);
    }
}

fn numbered(labels: &Value) -> Vec<usize> {
    let all: Vec<String> = labels
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.to_string())
        .collect();
    let mut distinct = all.clone();
    distinct.sort();
    distinct.dedup();
    all.iter()
        .map(|v| distinct.iter().position(|d| d == v).unwrap())
        .collect()
}

#[test]
fn photon_transfer() {
    let fixture = load("raman_patworks.json");
    let noise = &fixture["detectorNoise"];
    let groups = numbered(&noise["groups"]);
    let dark = list(&noise["trueDark"]);
    for name in ["transfer", "transferFixed", "flicker"] {
        let e = &noise[name];
        let (x, n, p) = matrix(&noise[e["X"].as_str().unwrap()]);
        let o = TransferOptions {
            groups: &groups,
            dark: Some(&dark),
            read_variance: e["fixedReadVariance"].as_f64(),
            threshold: 5.0,
            saturation_level: f64::INFINITY,
        };
        let r = transfer(&x, n, p, &o).unwrap();
        check_transfer(name, &r, e);
        let codes: Vec<_> = r
            .warnings
            .iter()
            .map(|w| w.split(':').next().unwrap())
            .collect();
        // Flicker bends the line so far that its start falls below zero.
        assert_eq!(
            codes,
            if name == "flicker" {
                vec!["Curvature", "ScaleVariation", "ReadVarianceNegative"]
            } else {
                vec![]
            },
            "{name}"
        );
        assert_eq!(
            codes.contains(&"ReadVarianceNegative"),
            r.read_variance < 0.0
        );
        assert_eq!(r.curvature.significant, name == "flicker");
    }
    let (x, n, p) = matrix(&noise["raw"]);
    let level = noise["saturation"]["level"].as_f64().unwrap();
    let o = TransferOptions {
        groups: &groups,
        dark: Some(&dark),
        read_variance: None,
        threshold: 5.0,
        saturation_level: level,
    };
    let r = transfer(&x, n, p, &o).unwrap();
    assert!(r.reasons.contains(&"Saturated"));
    assert!(
        (r.gain - noise["truth"]["gain"].as_f64().unwrap()).abs()
            < noise["saturation"]["maxGainError"].as_f64().unwrap()
    );
    for case in load("raman_reference.json")["detectorNoise"]["transfer"]
        .as_array()
        .unwrap()
    {
        let (x, n, p) = matrix(&case["X"]);
        let given = &case["options"];
        let o = TransferOptions {
            groups: &numbered(&case["groups"]),
            dark: Some(&list(&case["dark"])),
            read_variance: given["readVariance"].as_f64(),
            threshold: given["threshold"].as_f64().unwrap_or(5.0),
            saturation_level: given["saturationLevel"].as_f64().unwrap_or(f64::INFINITY),
        };
        check_transfer(
            case["name"].as_str().unwrap(),
            &transfer(&x, n, p, &o).unwrap(),
            &case["expected"],
        );
    }
}

#[test]
fn detector_noise_refusals() {
    let o = |groups| TransferOptions {
        groups,
        dark: None,
        read_variance: None,
        threshold: 5.0,
        saturation_level: f64::INFINITY,
    };
    let id = |x: &[f64], n, p, o: &TransferOptions| transfer(x, n, p, o).unwrap_err().id;
    let ramp: Vec<f64> = (0..20)
        .map(|k| (k % 10) as f64 * 10.0 + (k / 10) as f64)
        .collect();
    assert_eq!(
        id(&ramp, 2, 10, &o(&[0])),
        "patworks:preprocessing:DetectorNoiseGroups"
    );
    assert_eq!(
        id(&ramp, 2, 10, &o(&[0, 1])),
        "patworks:preprocessing:DetectorNoiseRepeats"
    );
    assert_eq!(
        id(&ramp[..10], 2, 5, &o(&[0, 0])),
        "patworks:preprocessing:DetectorNoiseTooFew"
    );
    assert_eq!(
        id(&[5.0; 20], 2, 10, &o(&[0, 0])),
        "patworks:preprocessing:DetectorNoiseLevels"
    );
    let short = TransferOptions {
        dark: Some(&[1.0]),
        ..o(&[0, 0])
    };
    assert_eq!(
        id(&ramp, 2, 10, &short),
        "patworks:preprocessing:DetectorNoiseWidth"
    );
    let full = TransferOptions {
        saturation_level: -1.0,
        ..o(&[0, 0])
    };
    assert_eq!(
        id(&ramp, 2, 10, &full),
        "patworks:preprocessing:DetectorNoiseSaturated"
    );
    let dark = |x: &[f64], k, p, level| darks(x, k, p, 5.0, level).unwrap_err().id;
    assert_eq!(
        dark(&[1.0, 2.0], 1, 2, f64::INFINITY),
        "patworks:preprocessing:DetectorNoiseRepeats"
    );
    assert_eq!(
        dark(&[1.0, 2.0], 2, 1, 0.0),
        "patworks:preprocessing:DetectorNoiseSaturated"
    );
    assert_eq!(
        dark(&[1.0, f64::NAN], 2, 1, 9.0),
        "patworks:preprocessing:DetectorNoiseNonFinite"
    );
}

/// The band PATworks' test shows the filter cutting, and every point the
/// NumPy reference finds; the step gives the same values.
#[test]
fn hampel_points_are_what_the_filter_replaces() {
    let fixture = &load("raman_patworks.json")["hampel"];
    let (x, _, p) = matrix(&fixture["X"]);
    for case in load("raman_reference.json")["hampel"].as_array().unwrap() {
        let row = case["row"].as_u64().unwrap() as usize;
        let spectrum = &x[row * p..(row + 1) * p];
        let o = &case["options"];
        let window = o["window"].as_u64().unwrap_or(7) as usize;
        let (threshold, least) = (
            o["threshold"].as_f64().unwrap_or(3.0),
            o["minDeviation"].as_f64().unwrap_or(0.0),
        );
        let mut filtered = spectrum.to_vec();
        let mut found = Vec::new();
        hampel_points(spectrum, window, threshold, least, |j, centre, sigma| {
            filtered[j] = centre;
            found.push((j, centre, sigma));
        });
        let mut step = vec![0.0; p];
        hampel(spectrum, window, threshold, least, &mut step);
        assert_eq!(step, filtered);
        let expected = case["replaced"].as_array().unwrap();
        assert_eq!(found.len(), expected.len());
        for ((j, centre, sigma), e) in found.iter().zip(expected) {
            assert_eq!(*j as u64, e["column"].as_u64().unwrap());
            close(
                "median",
                *centre,
                e["localMedian"].as_f64().unwrap(),
                1e-15,
                0.0,
            );
            close(
                "sigma",
                *sigma,
                e["robustSigma"].as_f64().unwrap(),
                1e-14,
                0.0,
            );
        }
        if row == 0 {
            let apex = fixture["column"].as_u64().unwrap() as usize;
            assert!(spectrum[apex] - step[apex] > fixture["cutByMoreThan"].as_f64().unwrap());
            assert!(found.len() as u64 > fixture["replacedMoreThan"].as_u64().unwrap());
        }
    }
}
