//! The numbers of `assessMethodPerformance` against
//!
//! - what PATworks' own tests state (`performance_patworks.json`,
//!   tools/extract_performance_fixtures.py), with their tolerances;
//! - an independent calculation by NumPy and SciPy
//!   (`performance_reference.json`, tools/make_performance_reference.py):
//!   the sandwich as matrices, the Deming line as a principal axis, the lack
//!   of fit as an F test between two models, the variance components from
//!   every pair of scans written out. The limit is 1e-9 of the value, or 1e-12
//!   of the study's largest number where a value may be 0;
//! - the closed form of the simulated intervals where there is one, and the
//!   intervals that NumPy finds from the same draws
//!   (`precision_reference.json`, the reference of assessSpectralPrecision);
//! - what must hold whatever the numbers are: an offset moves the bias and the
//!   intercept alone, other units scale every number (those of the precision
//!   from 1e-170 to 1e150), and the order of the reports does nothing.

mod common;

use common::{assert_close, flat, load, number};
use patworks_core::method_performance::{
    agreement_study, coverage_factor, precision_study, reused_identity, signal_evidence, Agreement,
    AgreementOptions, Level, Precision, PrecisionOptions,
};
use patworks_core::spectral_precision::{format_g, FACTORS};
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

fn precision_notes(case: &Value) -> Vec<String> {
    let scans = Scans::new(&case["study"]);
    scans.precision(&precision_options(&case["options"])).notes
}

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

/// The labels of a study's scans that the precision rests on.
struct Scans {
    result: Vec<f64>,
    level: Labels,
    factors: Vec<(&'static str, Labels)>,
}

impl Scans {
    /// Columns with PATworks' names; without a Level it is the reference.
    fn new(study: &Value) -> Scans {
        let level = match study.get("Level") {
            Some(level) => labels(level),
            None => flat(&study["Reference"])
                .iter()
                .map(|v| v.is_finite().then(|| format_g(*v, 17)))
                .collect(),
        };
        let factors = FACTORS
            .into_iter()
            .filter_map(|name| Some((name, labels(study.get(name)?))));
        Scans {
            result: flat(&study["Result"]),
            level,
            factors: factors.collect(),
        }
    }

    fn factors(&self) -> Vec<(&str, Vec<Option<&str>>)> {
        self.factors
            .iter()
            .map(|(n, ids)| (*n, refs(ids)))
            .collect()
    }

    fn precision(&self, o: &PrecisionOptions) -> Precision {
        precision_study(&self.result, &refs(&self.level), &self.factors(), o)
    }
}

fn precision_options(value: &Value) -> PrecisionOptions {
    let whole = |name: &str, default| value[name].as_u64().unwrap_or(default);
    PrecisionOptions {
        scans_per_result: whole("scansPerResult", 1) as usize,
        num_simulations: whole("numSimulations", 200) as usize,
        seed: whole("seed", 150) as u32,
        confidence: value["confidence"].as_f64().unwrap_or(0.95),
    }
}

fn scopes(p: &Precision, value: impl Fn(f64) -> f64) -> Vec<f64> {
    p.scopes.iter().map(|s| value(s.sd)).collect()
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
        // A system check may lack its IDs; the studies here with factors have none.
        let precision = || Scans::new(&case["study"]).precision(&precision_options(given));
        let scope = |name: &str| {
            let p = precision();
            vec![p.scopes.iter().find(|s| s.scope == name).unwrap().sd]
        };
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
            // Words that a sentence must hold.
            let sentence = match field.as_str() {
                "notes" => Some(precision_notes(case).join(" ")),
                "reusedIdentity" => reused_identity(&Scans::new(&case["study"]).factors()),
                _ => None,
            };
            if let Some(sentence) = sentence {
                for word in labels(expected) {
                    assert!(sentence.contains(&word.unwrap()), "{what}: {sentence}");
                }
                continue;
            }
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
                ("components", "variance") => {
                    precision().components.iter().map(|c| c.variance).collect()
                }
                ("precision", "sd") => scopes(&precision(), |v| v),
                ("precision", "variance") => scopes(&precision(), |v| v * v),
                ("precision", "upperAboveLower") => {
                    let (p, again) = (precision(), precision());
                    for (s, other) in p.scopes.iter().zip(&again.scopes) {
                        assert!(s.interval[1] > s.interval[0], "{what}");
                        assert_eq!(s.interval, other.interval, "{what}");
                    }
                    continue;
                }
                ("precision", name) => scope(name),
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
    assert_eq!(checked, 72);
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

#[test]
fn variance_components_from_every_pair() {
    let fixture = load("performance_reference.json");
    for case in fixture["precision"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let mut study = case["factors"].clone();
        study["Level"] = case["level"].clone();
        study["Result"] = case["result"].clone();
        let scans = Scans::new(&study);
        let o = PrecisionOptions {
            num_simulations: 0,
            ..precision_options(case)
        };
        let p = scans.precision(&o);
        let variance: Vec<f64> = p.components.iter().map(|c| c.variance).collect();
        let expected = flat(&case["variance"]);
        let worst = assert_close(name, &variance, &expected, 1e-12, 1e-10);
        // A component on the boundary is 0 itself, not a small number.
        for (v, e) in variance.iter().zip(&expected) {
            assert_eq!(*v == 0.0, *e == 0.0, "{name}: {variance:?}");
        }
        let of_scopes = scopes(&p, |v| v * v);
        let other = assert_close(name, &of_scopes, &flat(&case["scopes"]), 1e-12, 1e-10);
        println!("{name}: components {worst:.1e}, scopes {other:.1e}");
        let groups: Vec<f64> = p.components.iter().map(|c| c.groups as f64).collect();
        assert_eq!(groups, flat(&case["groups"]), "{name}");
        let omitted = case["omitted"].as_u64().unwrap();
        let note = format!("{omitted} validation rows omitted from precision (missing result, material level or factor ID).");
        assert_eq!(
            p.notes.contains(&note),
            omitted > 0,
            "{name}: {:?}",
            p.notes
        );
        assert!(p.scopes.iter().all(|s| s.interval[0].is_nan()), "{name}");
        // The order of the rows does nothing.
        let n = scans.result.len();
        let order: Vec<usize> = (0..n).map(|i| (i * 5 + 2) % n).collect();
        assert!(n % 5 != 0);
        let mixed = |v: &Labels| order.iter().map(|&i| v[i].clone()).collect::<Labels>();
        let mixed = Scans {
            result: order.iter().map(|&i| scans.result[i]).collect(),
            level: mixed(&scans.level),
            factors: scans.factors.iter().map(|(f, v)| (*f, mixed(v))).collect(),
        };
        let again = scopes(&mixed.precision(&o), |v| v * v);
        assert_close(name, &again, &of_scopes, 1e-12, 1e-10);
    }
}

/// Micromoles written in mol/L are the same results as in µmol/L: every SD and
/// interval is that number of times as large, and what is 0 in one unit is 0 in
/// all. (PATworks gives its least squares the results as they are; their fixed
/// tolerance then finds no variance in results of 1e-6 and below.)
#[test]
fn precision_in_any_unit() {
    let fixture = load("performance_reference.json");
    for case in fixture["precision"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let mut study = case["factors"].clone();
        study["Level"] = case["level"].clone();
        study["Result"] = case["result"].clone();
        let o = PrecisionOptions {
            num_simulations: 40,
            ..precision_options(case)
        };
        let of = |times: f64| {
            let mut scans = Scans::new(&study);
            scans.result.iter_mut().for_each(|v| *v *= times);
            let p = scans.precision(&o);
            let components = p.components.iter().map(|c| (c.sd, c.interval));
            let scopes = p.scopes.iter().map(|s| (s.sd, s.interval));
            let numbers = components.chain(scopes);
            let sds: Vec<f64> = numbers.flat_map(|(sd, i)| [sd, i[0], i[1]]).collect();
            let variance: Vec<f64> = p.components.iter().map(|c| c.variance).collect();
            (sds, variance)
        };
        let (sds, variance) = of(1.0);
        assert!(sds.iter().any(|v| *v > 0.0), "{name}: {sds:?}");
        for times in [1e-170, 1e-12, 1e-8, 1e-6, 1e-5, 1e-3, 1e3, 1e9, 1e150] {
            let what = format!("{name}, times {times:e}");
            let (actual, squares) = of(times);
            let expected: Vec<f64> = sds.iter().map(|v| v * times).collect();
            let worst = assert_close(&what, &actual, &expected, 0.0, 1e-9);
            println!("{what}: {:.1e}", worst / times);
            for (a, e) in actual.iter().zip(&expected) {
                assert_eq!(*a == 0.0, *e == 0.0, "{what}: {actual:?}");
            }
            if times > 1e-100 {
                let expected: Vec<f64> = variance.iter().map(|v| v * times * times).collect();
                assert_close(&what, &squares, &expected, 0.0, 1e-9);
            }
        }
    }
}

#[test]
fn simulated_intervals() {
    // Where the preparations lie far apart the intervals have a closed form.
    let fixture = load("performance_reference.json");
    let case = &fixture["bounds"];
    let study = serde_json::json!({
        "Result": case["result"],
        "Level": vec!["a"; case["result"].as_array().unwrap().len()],
        "Preparation": case["preparations"],
    });
    let scans = Scans::new(&study);
    let run = |num_simulations, seed, confidence| {
        scans.precision(&PrecisionOptions {
            num_simulations,
            seed,
            confidence,
            ..precision_options(case)
        })
    };
    let p = run(20_000, 150, 0.95);
    let scan = &p.components[0];
    assert_close(
        "scan",
        &[scan.variance],
        &flat(&case["scanVariance"]),
        0.0,
        1e-9,
    );
    assert_close(
        "scan",
        &scan.interval,
        &flat(&case["scanInterval"]),
        0.0,
        0.02,
    );
    let repeatability = &p.scopes[1];
    let expected = case["repeatabilityVariance"].as_f64().unwrap().sqrt();
    assert_close("repeatability", &[repeatability.sd], &[expected], 0.0, 1e-9);
    let expected = flat(&case["repeatabilityInterval"]);
    assert_close(
        "repeatability",
        &repeatability.interval,
        &expected,
        0.0,
        0.02,
    );
    println!("{:?} {:?}", scan.interval, repeatability.interval);
    // A lower confidence gives a narrower interval, another seed another one.
    let (wide, narrow, other) = (run(500, 1, 0.95), run(500, 1, 0.5), run(500, 2, 0.95));
    let of = |p: &Precision| p.components[0].interval;
    assert!(of(&narrow)[0] > of(&wide)[0] && of(&narrow)[1] < of(&wide)[1]);
    assert!(of(&other) != of(&wide));

    // NumPy's bootstrap with the same draws, on the predictions of a model.
    let fixture = load("precision_reference.json");
    let case = &fixture["precision"][0];
    assert_eq!(case["name"], "crossed, Model, 60 draws");
    let coefficients = flat(&case["coefficients"]);
    let predicted: Vec<f64> = flat(&case["X"])
        .chunks(coefficients.len())
        .map(|row| row.iter().zip(&coefficients).map(|(a, b)| a * b).sum())
        .collect();
    let mut study = case["study"].clone();
    study["Level"] = study["Material"].clone();
    study["Result"] = serde_json::json!(predicted);
    let expected = &case["expected"];
    let p = Scans::new(&study).precision(&PrecisionOptions {
        scans_per_result: 2,
        num_simulations: 60,
        seed: 7,
        confidence: 0.95,
    });
    let part = |k: usize| {
        p.components
            .iter()
            .map(|c| c.interval[k])
            .collect::<Vec<f64>>()
    };
    let variance: Vec<f64> = p.components.iter().map(|c| c.variance).collect();
    // The tolerances of PATworks' bootstrapEqualsScalarAssessment.
    assert_close(
        "variance",
        &variance,
        &flat(&expected["responseVariance"]),
        1e-10,
        0.0,
    );
    assert_close(
        "lower",
        &part(0),
        &flat(&expected["responseLower"]),
        1e-8,
        0.0,
    );
    assert_close(
        "upper",
        &part(1),
        &flat(&expected["responseUpper"]),
        1e-8,
        0.0,
    );
    let labels = expected["scopes"].as_array().unwrap();
    for s in &p.scopes {
        let k = labels
            .iter()
            .position(|l| *l == serde_json::json!([s.scope, 1, 2]));
        let k = k.unwrap();
        let bounds = ["responseScopeLower", "responseScopeUpper"].map(|f| number(&expected[f][k]));
        assert_close(s.scope, &s.interval, &bounds, 1e-8, 0.0);
    }
}

#[test]
fn what_a_layout_cannot_say() {
    const MORE: &str =
        "Repeat preparations/scans or cross the affected factors on common material.";
    let say = |study: Value| {
        let p = Scans::new(&study).precision(&PrecisionOptions {
            scans_per_result: 1,
            num_simulations: 20,
            seed: 150,
            confidence: 0.95,
        });
        let reasons: Vec<&str> = p.scopes.iter().map(|s| s.reason).collect();
        (
            p.scopes
                .iter()
                .map(|s| s.sd.is_finite())
                .collect::<Vec<bool>>(),
            reasons,
            p.notes,
        )
    };
    const ESTIMATED: &str = "Estimated from independent random effects at a common material level.";
    const CONFOUNDED: &str = "Required contrasts are confounded or lack independent replicates.";
    const PREPARATION: &str = "Supply Preparation IDs to separate rescans from fresh preparations.";
    const WITHIN: &str = "Vary day, analyst or instrument within a laboratory.";
    const LABS: &str =
        "Measure common materials in multiple independently identified laboratories.";
    let (result, level) = (vec![1.0, 2.0, 4.0, 3.0], vec!["a"; 4]);
    // No factor at all.
    let bare = serde_json::json!({ "Result": result, "Level": level });
    assert_eq!(
        say(bare),
        (
            vec![false; 4],
            vec![PREPARATION, PREPARATION, WITHIN, LABS],
            vec![]
        )
    );
    // Days, but no preparations: the sentence about the preparations, where PATworks prints it.
    let days = serde_json::json!({ "Result": result, "Level": level, "Day": ["1", "1", "2", "2"] });
    let reasons = vec![PREPARATION, PREPARATION, PREPARATION, LABS];
    assert_eq!(say(days), (vec![false; 4], reasons, vec![]));
    // Rescans of two preparations.
    let two = serde_json::json!({ "Result": result, "Level": level, "Preparation": ["1", "1", "2", "2"] });
    let reasons = vec![ESTIMATED, ESTIMATED, WITHIN, LABS];
    assert_eq!(say(two), (vec![true, true, false, false], reasons, vec![]));
    // Rescans of one preparation.
    let one = serde_json::json!({ "Result": result, "Level": level, "Preparation": vec!["1"; 4] });
    let reasons = vec![ESTIMATED, CONFOUNDED, WITHIN, LABS];
    assert_eq!(say(one), (vec![true, false, false, false], reasons, vec![]));
    // Every scan a preparation of its own.
    let single = serde_json::json!({ "Result": result, "Level": level, "Preparation": ["1", "2", "3", "4"] });
    let note = format!("Scan, Preparation cannot be separated. {MORE}");
    let reasons = vec![CONFOUNDED, ESTIMATED, WITHIN, LABS];
    assert_eq!(
        say(single),
        (vec![false, true, false, false], reasons, vec![note])
    );
    // No two scans of one material, and no scan at all.
    let apart = serde_json::json!({ "Result": result, "Level": ["a", "b", "c", "d"], "Preparation": ["1", "2", "3", "4"] });
    let note = format!("Scan, Preparation cannot be separated. {MORE}");
    let reasons = vec![CONFOUNDED, CONFOUNDED, WITHIN, LABS];
    assert_eq!(say(apart), (vec![false; 4], reasons.clone(), vec![note]));
    let nothing = serde_json::json!({ "Result": [null], "Level": ["a"], "Preparation": ["1"] });
    let note =
        "1 validation rows omitted from precision (missing result, material level or factor ID).";
    assert_eq!(
        say(nothing),
        (vec![false; 4], reasons, vec![note.to_string()])
    );
    // Scans without any spread: an SD of 0 and no interval.
    let same = serde_json::json!({ "Result": [2.0, 2.0, 2.0, 2.0], "Level": level, "Preparation": ["1", "1", "2", "2"] });
    let p = Scans::new(&same).precision(&precision_options(&Value::Null));
    assert!(p
        .components
        .iter()
        .all(|c| c.variance == 0.0 && c.interval[1].is_nan()));
}

#[test]
fn an_id_used_again_under_another_day_or_laboratory() {
    let of = |preparation: [Option<&'static str>; 3], day: [Option<&'static str>; 3]| {
        reused_identity(&[("Preparation", preparation.to_vec()), ("Day", day.to_vec())])
    };
    let sentence = of(
        [Some("2"), Some("1"), Some("1")],
        [Some("a"), Some("a"), Some("b")],
    );
    assert_eq!(sentence.unwrap(), "Preparation ID \"1\" occurs with more than one Day. Preparation IDs must be unique across Day values (the effects are nested); use compound IDs such as \"Day1-1\".");
    // A row without one of the two says nothing.
    assert_eq!(
        of([Some("1"), Some("1"), None], [Some("a"), None, Some("b")]),
        None
    );
    let labs = reused_identity(&[
        ("Day", vec![Some("x"), Some("x")]),
        ("Lab", vec![Some("1"), Some("2")]),
    ]);
    assert!(labs
        .unwrap()
        .starts_with("Day ID \"x\" occurs with more than one Lab."));
}
