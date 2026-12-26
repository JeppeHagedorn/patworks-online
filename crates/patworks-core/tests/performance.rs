//! The numbers of `assessMethodPerformance` against
//!
//! - what PATworks' own tests state (`performance_patworks.json`,
//!   tools/extract_performance_fixtures.py), with their tolerances;
//! - an independent calculation by NumPy and SciPy
//!   (`performance_reference.json`, tools/make_performance_reference.py):
//!   the sandwich as matrices, the Deming line as a principal axis, the lack
//!   of fit as an F test between two models. The limit is 1e-9 of the value,
//!   or 1e-12 of the study's largest number where a value may be 0;
//! - what must hold whatever the numbers are: an offset moves the bias and the
//!   intercept alone, other units scale every number, and the order of the
//!   reports does nothing.

mod common;

use common::{assert_close, flat, load, number};
use patworks_core::method_performance::{
    agreement_study, coverage_factor, signal_evidence, Agreement, AgreementOptions, Level,
};
use serde_json::Value;
use std::collections::BTreeMap;

type Labels = Vec<Option<String>>;

fn labels(value: &Value) -> Labels {
    let list = value.as_array().unwrap();
    list.iter()
        .map(|v| v.as_str().map(str::to_string))
        .collect()
}

fn refs(labels: &Labels) -> Vec<Option<&str>> {
    labels.iter().map(|v| v.as_deref()).collect()
}

/// A study of the fixture as its reports: the scans of one ReportID (else
/// each scan by itself) averaged, in the order of their first scan.
struct Reports {
    numbers: BTreeMap<String, Vec<f64>>,
    texts: BTreeMap<String, Labels>,
}

impl Reports {
    fn new(study: &Value) -> Reports {
        let study = study.as_object().unwrap();
        let rows = study["Result"].as_array().unwrap().len();
        let mut groups: Vec<Vec<usize>> = Vec::new();
        match study.get("ReportID") {
            None => groups.extend((0..rows).map(|i| vec![i])),
            Some(ids) => {
                let ids = labels(ids);
                for i in 0..rows {
                    match groups.iter_mut().find(|g| ids[g[0]] == ids[i]) {
                        Some(group) => group.push(i),
                        None => groups.push(vec![i]),
                    }
                }
            }
        }
        let (mut numbers, mut texts) = (BTreeMap::new(), BTreeMap::new());
        for (name, column) in study {
            if ["Result", "Reference", "Signal"].contains(&name.as_str()) {
                let v = flat(column);
                let mean = |g: &Vec<usize>| {
                    // One reference per report, kept exactly.
                    if name == "Reference" {
                        v[g[0]]
                    } else {
                        g.iter().map(|&i| v[i]).sum::<f64>() / g.len() as f64
                    }
                };
                numbers.insert(name.clone(), groups.iter().map(mean).collect());
            } else {
                let v = labels(column);
                texts.insert(
                    name.clone(),
                    groups.iter().map(|g| v[g[0]].clone()).collect(),
                );
            }
        }
        let default = vec![Some("validation".to_string()); groups.len()];
        texts.entry("Role".to_string()).or_insert(default);
        Reports { numbers, texts }
    }

    fn rows(&self, roles: &[&str]) -> Vec<usize> {
        let role = &self.texts["Role"];
        (0..role.len())
            .filter(|&i| roles.contains(&role[i].as_deref().unwrap()))
            .collect()
    }

    fn numbers(&self, name: &str, roles: &[&str]) -> Vec<f64> {
        let rows = self.rows(roles);
        match self.numbers.get(name) {
            Some(v) => rows.iter().map(|&i| v[i]).collect(),
            None => vec![f64::NAN; rows.len()],
        }
    }

    fn units(&self, name: Option<&str>, roles: &[&str]) -> Option<Labels> {
        let v = &self.texts[name?];
        Some(self.rows(roles).iter().map(|&i| v[i].clone()).collect())
    }

    fn agreement(&self, role: &str, unit: Option<&str>, o: &AgreementOptions) -> Study {
        let units = self.units(unit, &[role]);
        let units = units.as_ref().map(refs);
        let (x, y) = (
            self.numbers("Reference", &[role]),
            self.numbers("Result", &[role]),
        );
        agreement_study(&x, &y, units.as_deref(), o)
    }
}

type Study = (Agreement, Vec<Level>);

fn options(value: &Value) -> AgreementOptions {
    AgreementOptions {
        confidence: value["confidence"].as_f64().unwrap_or(0.95),
        coverage: value["coverage"].as_f64().unwrap_or(0.95),
        error_limit: number(&value["errorLimit"]),
        variance_ratio: number(&value["varianceRatio"]),
    }
}

/// A field of the summary by the name it has in the result.
fn summary(a: &Agreement, name: &str) -> Vec<f64> {
    match name {
        "reports" => vec![a.reports as f64],
        "levels" => vec![a.levels as f64],
        "bias" => vec![a.bias],
        "rmse" => vec![a.rmse],
        "slope" => vec![a.slope],
        "intercept" => vec![a.intercept],
        "slopeInterval" => a.slope_interval.to_vec(),
        "interceptInterval" => a.intercept_interval.to_vec(),
        "demingSlope" => vec![a.deming_slope],
        "demingIntercept" => vec![a.deming_intercept],
        "maxDeparture" => vec![a.max_departure],
        "lackOfFitF" => vec![a.lack_of_fit_f],
        "lackOfFitP" => vec![a.lack_of_fit_p],
        _ => panic!("{name}"),
    }
}

fn level(l: &Level, name: &str) -> Vec<f64> {
    match name {
        "reference" => vec![l.reference],
        "attemptedReports" => vec![l.attempted_reports as f64],
        "missingPairs" => vec![l.missing_pairs as f64],
        "reports" => vec![l.reports as f64],
        "independentUnits" => vec![l.independent_units],
        "bias" => vec![l.bias],
        "biasInterval" => l.bias_interval.to_vec(),
        "recoveryPercent" => vec![l.recovery_percent],
        "rmse" => vec![l.rmse],
        "sd" => vec![l.sd],
        "rsdPercent" => vec![l.rsd_percent],
        "futureInterval" => l.future_interval.to_vec(),
        "futureLower" => vec![l.future_interval[0]],
        "fractionWithinLimit" => vec![l.fraction_within_limit],
        "departure" => vec![l.departure],
        _ => panic!("{name}"),
    }
}

fn column(levels: &[Level], name: &str) -> Vec<f64> {
    levels.iter().flat_map(|l| level(l, name)).collect()
}

#[test]
fn what_patworks_tests_state() {
    let fixture = load("performance_patworks.json");
    let mut checked = 0;
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let reports = Reports::new(&case["study"]);
        let given = &case["options"];
        let (o, unit) = (options(given), given["independentUnit"].as_str());
        let (fit, levels) = reports.agreement("validation", unit, &o);
        let signals = || {
            let standards = ["validation", "low-level"];
            let units = reports.units(unit, &["blank"]);
            signal_evidence(
                &reports.numbers("Reference", &standards),
                &reports.numbers("Signal", &standards),
                &reports.numbers("Signal", &["blank"]),
                units.as_ref().map(refs).as_deref(),
            )
        };
        for (field, expected) in case["expect"].as_object().unwrap() {
            let (expected, tolerance) = (&expected[0], expected[1].as_f64().unwrap());
            let what = format!("{name}: {field}");
            checked += 1;
            let actual = match field.split_once('.').unwrap() {
                ("levels", "futureWiderThanBias") => {
                    let wider = |l: &Level| {
                        l.future_interval[1] > l.bias_interval[1]
                            && l.future_interval[0].is_finite()
                    };
                    assert!(levels.iter().all(wider), "{what}");
                    continue;
                }
                ("agreement", "demingSlopePositive") => {
                    assert!(fit.deming_slope > 0.0, "{what}");
                    continue;
                }
                ("agreement", field) => summary(&fit, field),
                ("levels", field) => column(&levels, field),
                ("lowLevels", field) => column(&reports.agreement("low-level", unit, &o).1, field),
                ("sensitivity", "slope") => vec![signals().slope],
                ("sensitivity", "blankSD") => vec![signals().blank_sd],
                ("sensitivity", "estimatedDL") => vec![signals().detection_limit],
                ("sensitivity", "estimatedQL") => vec![signals().quantitation_limit],
                ("signalResponse", "adjacentSlope") => signals()
                    .response
                    .iter()
                    .map(|r| r.adjacent_slope)
                    .collect(),
                _ => panic!("{what}"),
            };
            assert_close(&what, &actual, &flat(expected), tolerance, 0.0);
        }
    }
    assert_eq!(checked, 59);
}

#[test]
fn an_independent_calculation() {
    let fixture = load("performance_reference.json");
    for case in fixture["agreement"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (x, y) = (flat(&case["reference"]), flat(&case["result"]));
        let units = (!case["units"].is_null()).then(|| labels(&case["units"]));
        let units = units.as_ref().map(refs);
        let (fit, levels) = agreement_study(&x, &y, units.as_deref(), &options(case));
        let largest = x.iter().chain(&y).fold(0.0f64, |m, v| m.max(v.abs()));
        let mut worst = 0.0f64;
        let mut compare = |what: String, actual: Vec<f64>, expected: &Value| {
            let expected = flat(expected);
            assert_close(&what, &actual, &expected, 1e-12 * largest, 1e-9);
            for (a, e) in actual.iter().zip(&expected).filter(|(_, e)| !e.is_nan()) {
                worst = worst.max((a - e).abs() / e.abs().max(1e-3 * largest));
            }
        };
        for (field, expected) in case["agreement"].as_object().unwrap() {
            compare(format!("{name}: {field}"), summary(&fit, field), expected);
        }
        let rows = case["levelRows"].as_array().unwrap();
        assert_eq!(levels.len(), rows.len(), "{name}");
        for (l, row) in levels.iter().zip(rows) {
            for (field, expected) in row.as_object().unwrap() {
                let what = format!("{name}, level {}: {field}", l.reference);
                compare(what, level(l, field), expected);
            }
        }
        println!("{name}: {worst:.1e}");
    }
    let s = &fixture["signals"];
    let units = labels(&s["units"]);
    let evidence = signal_evidence(
        &flat(&s["reference"]),
        &flat(&s["signal"]),
        &flat(&s["blanks"]),
        Some(&refs(&units)),
    );
    let of = |f: fn(&patworks_core::method_performance::SignalLevel) -> f64| {
        evidence.response.iter().map(f).collect::<Vec<f64>>()
    };
    for (what, actual) in [
        ("standards", vec![evidence.standards as f64]),
        ("slope", vec![evidence.slope]),
        ("blankSD", vec![evidence.blank_sd]),
        ("estimatedDL", vec![evidence.detection_limit]),
        ("estimatedQL", vec![evidence.quantitation_limit]),
        ("levels", of(|r| r.reference)),
        ("reports", of(|r| r.reports as f64)),
        ("meanSignal", of(|r| r.mean_signal)),
        ("signalSD", of(|r| r.signal_sd)),
        ("adjacentSlope", of(|r| r.adjacent_slope)),
    ] {
        assert_close(what, &actual, &flat(&s[what]), 0.0, 1e-12);
    }
    assert_eq!((evidence.levels, evidence.blanks), (4, 4));
}

/// The study of unequal size of the reference, as a base to change.
fn unequal() -> (Vec<f64>, Vec<f64>, Labels, AgreementOptions) {
    let fixture = load("performance_reference.json");
    let case = &fixture["agreement"][1];
    (
        flat(&case["reference"]),
        flat(&case["result"]),
        labels(&case["units"]),
        options(case),
    )
}

const SUMMARY: [&str; 13] = [
    "reports",
    "levels",
    "bias",
    "rmse",
    "slope",
    "intercept",
    "slopeInterval",
    "interceptInterval",
    "demingSlope",
    "demingIntercept",
    "maxDeparture",
    "lackOfFitF",
    "lackOfFitP",
];
const LEVELS: [&str; 14] = [
    "reference",
    "attemptedReports",
    "missingPairs",
    "reports",
    "independentUnits",
    "bias",
    "biasInterval",
    "recoveryPercent",
    "rmse",
    "sd",
    "rsdPercent",
    "futureInterval",
    "fractionWithinLimit",
    "departure",
];

#[test]
fn what_must_hold() {
    let (x, y, units, o) = unequal();
    let units = refs(&units);
    let (fit, levels) = agreement_study(&x, &y, Some(&units), &o);
    let same = |what: &str, a: &Study, moved: &[(&str, f64)], scale: f64, free: &[&str]| {
        for (field, b) in SUMMARY
            .iter()
            .map(|f| (f, summary(&fit, f)))
            .chain(LEVELS.iter().map(|f| (f, column(&levels, f))))
        {
            if free.contains(field) {
                continue;
            }
            let of_levels = SUMMARY.iter().all(|f| f != field) || b.len() > 2;
            let actual = if of_levels {
                column(&a.1, field)
            } else {
                summary(&a.0, field)
            };
            let by = moved
                .iter()
                .find(|(f, _)| f == field)
                .map_or(0.0, |(_, v)| *v);
            let dimensionless = [
                "reports",
                "levels",
                "slope",
                "slopeInterval",
                "demingSlope",
                "lackOfFitF",
                "lackOfFitP",
                "attemptedReports",
                "missingPairs",
                "independentUnits",
                "recoveryPercent",
                "rsdPercent",
                "fractionWithinLimit",
            ]
            .contains(field);
            let factor = if dimensionless { 1.0 } else { scale };
            let expected: Vec<f64> = b.iter().map(|v| v * factor + by).collect();
            assert_close(
                &format!("{what}: {field}"),
                &actual,
                &expected,
                1e-11 * scale,
                1e-11,
            );
        }
    };
    // An offset in every result moves the biases and the intercepts by as much.
    let shifted: Vec<f64> = y.iter().map(|v| v + 3.0).collect();
    let by = [
        "bias",
        "biasInterval",
        "futureInterval",
        "intercept",
        "interceptInterval",
        "demingIntercept",
    ]
    .map(|f| (f, 3.0));
    let of_the_value = [
        "rmse",
        "recoveryPercent",
        "rsdPercent",
        "fractionWithinLimit",
    ];
    same(
        "offset",
        &agreement_study(&x, &shifted, Some(&units), &o),
        &by,
        1.0,
        &of_the_value,
    );
    // Other units: results, references and the limit times 1000.
    let times = |v: &[f64]| v.iter().map(|v| v * 1000.0).collect::<Vec<f64>>();
    let limit = AgreementOptions {
        error_limit: o.error_limit * 1000.0,
        ..o
    };
    let scaled = agreement_study(&times(&x), &times(&y), Some(&units), &limit);
    same("units", &scaled, &[], 1000.0, &[]);
    // The order of the reports.
    let order: Vec<usize> = (0..x.len()).map(|i| (i * 7 + 3) % x.len()).collect();
    let pick = |v: &[f64]| order.iter().map(|&i| v[i]).collect::<Vec<f64>>();
    let mixed: Vec<Option<&str>> = order.iter().map(|&i| units[i]).collect();
    same(
        "order",
        &agreement_study(&pick(&x), &pick(&y), Some(&mixed), &o),
        &[],
        1.0,
        &[],
    );
}

#[test]
fn what_is_not_known_stays_nan() {
    let (x, y, units, o) = unequal();
    let mut units = refs(&units);
    // One missing unit: no interval of the line; its level has none either.
    let first = units[0].take();
    let (fit, levels) = agreement_study(&x, &y, Some(&units), &o);
    assert!(fit.slope.is_finite() && fit.slope_interval[0].is_nan());
    assert!(levels[0].independent_units.is_nan() && levels[0].bias_interval[0].is_nan());
    assert!(levels[1].bias_interval[0].is_finite());
    // The missing one belongs to a report without a result: it is not used.
    units[0] = first;
    units[4] = None;
    let (fit, _) = agreement_study(&x, &y, Some(&units), &o);
    assert!(fit.slope_interval[0].is_finite());
    // Two units are too few for the line, enough for a level.
    let two: Vec<Option<&str>> = (0..x.len()).map(|i| Some(["a", "b"][i % 2])).collect();
    let (fit, levels) = agreement_study(&x, &y, Some(&two), &o);
    assert!(fit.intercept_interval[0].is_nan() && levels[0].bias_interval[0].is_finite());
    assert!(levels[0].future_interval[0].is_nan());
    // Nothing at all.
    let (fit, levels) = agreement_study(&[f64::NAN], &[1.0], None, &o);
    assert!(levels.is_empty() && fit.reports == 0 && fit.bias.is_nan() && fit.slope.is_nan());
    let none = signal_evidence(&[], &[], &[], None);
    assert!(none.slope.is_nan() && none.blank_sd.is_nan() && none.response.is_empty());
    // Two blanks of one preparation, and blanks without a unit, say nothing of the noise.
    let blanks = [0.1, 0.3];
    for units in [
        None,
        Some(&[Some("a"), Some("a")][..]),
        Some(&[Some("a"), None][..]),
    ] {
        let s = signal_evidence(&[1.0, 2.0], &[1.0, 3.0], &blanks, units);
        assert!(s.slope == 2.0 && s.blank_sd.is_nan() && s.detection_limit.is_nan());
    }
    // Blanks without noise, and a signal that does not move: no limit.
    let own = [Some("a"), Some("b")];
    let still = signal_evidence(&[1.0, 2.0], &[1.0, 3.0], &[0.1, 0.1], Some(&own));
    assert!(still.blank_sd == 0.0 && still.detection_limit.is_nan());
    let flat = signal_evidence(&[1.0, 2.0], &[3.0, 3.0], &blanks, Some(&own));
    assert!(flat.slope == 0.0 && flat.quantitation_limit.is_nan());
}

#[test]
fn a_normal_distribution_holds_95_percent_within_1_96_sd() {
    assert!((coverage_factor(0.95) - 1.959_963_984_540_054).abs() < 1e-14);
}
