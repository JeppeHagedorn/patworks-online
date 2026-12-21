//! The wave-7 adaptation group in patworks-core (TOP, DOP, CCA, LSS,
//! spectral and piecewise registration, variogram, kernel two-sample test,
//! net analyte signal) against two references:
//!
//! - `adaptation_patworks.json` (tools/extract_adaptation_fixtures.py): the
//!   hand cases of PATworks' MATLAB tests with their tolerances and error ids;
//! - `adaptation_reference.json` (tools/make_adaptation_reference.py): an
//!   independent NumPy/SciPy implementation with its stated tolerances.
//!
//! tools/check_adaptation.mjs runs every case through web/patworks.js; this
//! test covers the engine's numbers and errors directly.

mod common;

use common::{assert_close, flat, load, matrix, max_abs_diff};
use patworks_core::kernel_two_sample::{kernel_two_sample_test, KernelTestOptions};
use patworks_core::lss::{Extrapolation, Lss, LssOptions};
use patworks_core::net_analyte::NetAnalyteSignal;
use patworks_core::registration::{
    AnchorStatus, PiecewiseOptions, PiecewiseRegistration, Polarity, RegistrationOptions,
    SpectralRegistration,
};
use patworks_core::transfer_projection::{
    CanonicalCorrelationTransfer, OrthogonalProjection, TopBasis,
};
use patworks_core::variogram::{variogram, VariogramOptions};
use patworks_core::Mat;
use serde_json::Value;

fn shared<'a>(fixture: &'a Value, x: &'a Value) -> &'a Value {
    match x.get("ref") {
        Some(r) => &fixture["shared"][r.as_u64().unwrap() as usize],
        None => x,
    }
}

fn column(values: &Value) -> Mat {
    let v = flat(values);
    Mat::new(v.len(), 1, v).unwrap()
}

fn get_f64(options: &Value, key: &str) -> Option<f64> {
    options.get(key).and_then(Value::as_f64)
}

/// Sample labels (numbers or strings) as 0-based codes of their sorted unique values.
fn codes(labels: &Value) -> Vec<usize> {
    let list = labels.as_array().unwrap();
    let keys: Vec<String> = list
        .iter()
        .map(|v| match v {
            Value::String(s) => s.clone(),
            other => format!("{:020.6}", other.as_f64().unwrap()),
        })
        .collect();
    let mut distinct = keys.clone();
    distinct.sort();
    distinct.dedup();
    keys.iter()
        .map(|k| distinct.iter().position(|d| d == k).unwrap())
        .collect()
}

fn lss_options(options: &Value) -> LssOptions {
    LssOptions {
        num_components: get_f64(options, "numComponents").unwrap_or(2.0) as usize,
        polynomial_order: get_f64(options, "polynomialOrder").unwrap_or(2.0) as usize,
        reference_temperature: get_f64(options, "referenceTemperature"),
        extrapolation: Extrapolation::parse(
            options
                .get("extrapolation")
                .and_then(Value::as_str)
                .unwrap_or("error"),
        )
        .unwrap(),
        level_tolerance: get_f64(options, "levelTolerance").unwrap_or(0.0),
    }
}

fn fit_lss(fixture: &Value, options: &Value, design: &Value) -> patworks_core::Result<Lss> {
    let x = matrix(shared(fixture, &design["X"]));
    let t = design.get("temperature").map(flat).unwrap_or_default();
    Lss::fit(&x, &codes(&design["sampleIds"]), &t, lss_options(options))
}

#[test]
fn patworks_transfer_cases() {
    let f = load("adaptation_patworks.json");
    for c in f["transfer"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let (secondary, primary) = (matrix(&c["secondary"]), matrix(&c["primary"]));
        let options = &c["options"];
        let components = get_f64(options, "numComponents").map(|v| v as usize);
        match c["method"].as_str().unwrap() {
            "CanonicalCorrelationTransfer" => {
                let cca = CanonicalCorrelationTransfer::fit(
                    &secondary,
                    &primary,
                    components.unwrap_or(3),
                    None,
                )
                .unwrap();
                if let Some(w) = c.get("warning") {
                    assert!(
                        cca.warnings.iter().any(|m| m.contains(w.as_str().unwrap())),
                        "{name}: warning"
                    );
                }
                for apply in c["apply"].as_array().unwrap() {
                    let out = cca.transform(&matrix(&apply["X"])).unwrap();
                    assert_close(
                        name,
                        &out.data,
                        &flat(&apply["expected"]),
                        apply["absTol"].as_f64().unwrap(),
                        0.0,
                    );
                }
                if let Some(r) = c.get("canonicalCorrelations") {
                    assert_close(
                        name,
                        &cca.correlations,
                        &flat(&r["expected"]),
                        r["absTol"].as_f64().unwrap(),
                        0.0,
                    );
                }
            }
            "TransferOrthogonalProjection" => {
                let top =
                    OrthogonalProjection::top(&secondary, &primary, TopBasis::Means, components)
                        .unwrap();
                assert_eq!((top.loadings.rows, top.loadings.cols), (30, 1), "{name}");
                let direction = flat(&c["direction"]["expected"]);
                let cosine: f64 = (0..30).map(|j| top.loadings.get(j, 0) * direction[j]).sum();
                assert!((cosine.abs() - 1.0).abs() <= 1e-12, "{name}: direction");
                let error =
                    OrthogonalProjection::top(&secondary, &primary, TopBasis::Means, Some(2))
                        .unwrap_err();
                assert_eq!(error.id, "patworks:adaptation:TooManyComponents");
                let differences =
                    OrthogonalProjection::top(&secondary, &primary, TopBasis::Differences, None)
                        .unwrap();
                assert_eq!(differences.loadings.cols, 2);
            }
            other => panic!("{other}"),
        }
    }
}

#[test]
fn patworks_lss_cases() {
    let f = load("adaptation_patworks.json");
    let mut checked = 0;
    for c in f["lss"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let fitted = fit_lss(&f, &c["options"], &c["design"]).unwrap();
        for apply in c["apply"].as_array().unwrap() {
            let Some(expected) = apply.get("expected") else {
                continue;
            };
            let x = matrix(shared(&f, &apply["X"]));
            let (out, warnings) = fitted.transform(&x, &flat(&apply["temperature"])).unwrap();
            assert!(warnings.is_empty());
            let tol = apply["absTol"].as_f64().unwrap();
            if tol == 0.0 {
                assert!(
                    out.data
                        .iter()
                        .zip(&x.data)
                        .all(|(a, b)| a.to_bits() == b.to_bits()),
                    "{name}: unchanged"
                );
            } else {
                assert_close(name, &out.data, &flat(expected), tol, 0.0);
            }
            checked += 1;
        }
        if let Some(p) = c.get("properties") {
            if let Some(levels) = p.get("temperatureLevels") {
                assert_eq!(fitted.levels, flat(levels), "{name}");
                assert_eq!(fitted.reference_temperature, 37.5);
                assert_eq!((fitted.center, fitted.half_width), (40.0, 20.0));
                assert_eq!(fitted.coefficients.len(), 3);
                assert_eq!(fitted.num_design_samples, 6);
                assert!(fitted.singular_values[3] < 1e-10 * fitted.singular_values[0]);
            }
        }
    }
    assert!(checked >= 6);
    // Errors of invalidDesignsRaiseAdaptationErrors with numeric labels.
    for e in f["lssErrors"]["fit"].as_array().unwrap() {
        let Some(id) = e.get("error").and_then(Value::as_str) else {
            continue;
        };
        let design = &e["design"];
        let labels_ok = design
            .get("sampleIds")
            .is_some_and(|ids| ids.as_array().unwrap().iter().all(Value::is_number));
        let temps_ok = design
            .get("temperature")
            .is_some_and(|t| t.is_array() && t.as_array().unwrap().iter().all(Value::is_number));
        if !labels_ok || !temps_ok {
            continue; // label and temperature types are checked in JavaScript
        }
        let options = e
            .get("options")
            .cloned()
            .unwrap_or(serde_json::json!({"numComponents": 3}));
        let error = fit_lss(&f, &options, design).unwrap_err();
        assert_eq!(error.id, id, "{}", e["what"]);
    }
}

fn registration_options(options: &Value) -> RegistrationOptions {
    RegistrationOptions {
        max_shift: options["maxShift"].as_f64().unwrap(),
        reference: options.get("reference").map(flat),
        search_points: 21,
        shift_tolerance: get_f64(options, "shiftTolerance").unwrap_or(1e-5),
    }
}

#[test]
fn patworks_registration_cases() {
    let f = load("adaptation_patworks.json");
    for c in f["registration"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let axis = flat(&c["axis"]);
        let fitted = SpectralRegistration::fit(
            &matrix(&c["fit"]),
            &axis,
            registration_options(&c["options"]),
        );
        if let Some(id) = c.get("fitError") {
            assert_eq!(fitted.unwrap_err().id, id.as_str().unwrap(), "{name}");
            continue;
        }
        let fitted = fitted.unwrap();
        if let Some(observed) = c.get("register") {
            let r = fitted.register(&matrix(observed)).unwrap();
            assert_close(
                name,
                &r.shifts,
                &flat(&c["shifts"]),
                c["shiftsAbsTol"].as_f64().unwrap(),
                0.0,
            );
        }
    }
    for c in f["piecewise"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let o = &c["options"];
        let windows: Vec<[f64; 2]> = o["windows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| [w[0].as_f64().unwrap(), w[1].as_f64().unwrap()])
            .collect();
        let n = windows.len();
        let polarity = match o.get("polarity") {
            Some(Value::Array(list)) => list
                .iter()
                .map(|p| {
                    if p == "min" {
                        Polarity::Min
                    } else {
                        Polarity::Max
                    }
                })
                .collect(),
            _ => vec![Polarity::Max; n],
        };
        let options = PiecewiseOptions {
            windows,
            max_shift: get_f64(o, "maxShift").unwrap_or(1.0),
            polarity,
            min_prominence: vec![get_f64(o, "minProminence").unwrap_or(0.0); n],
            reference: o.get("reference").map(flat),
        };
        let names: Vec<String> = (1..=n).map(|k| format!("Anchor {k}")).collect();
        let fitted =
            PiecewiseRegistration::fit(&matrix(&c["fit"]), &flat(&c["axis"]), options, &names);
        if let Some(id) = c.get("fitErrorOnly") {
            assert_eq!(fitted.unwrap_err().id, id.as_str().unwrap(), "{name}");
            continue;
        }
        let fitted = fitted.unwrap();
        let r = fitted
            .register(&matrix(&c["register"]), false, &names)
            .unwrap();
        if let Some(d) = c.get("displacements") {
            let displacement: Vec<f64> = (0..r.positions.rows)
                .flat_map(|i| (0..n).map(move |k| (i, k)))
                .map(|(i, k)| r.positions.get(i, k) - fitted.reference_positions[k])
                .collect();
            assert_close(
                name,
                &displacement,
                &flat(d),
                c["displacementsAbsTol"].as_f64().unwrap(),
                0.0,
            );
        }
        if let Some(statuses) = c.get("firstAnchorStatus") {
            let first: Vec<&str> = (0..4).map(|i| r.status[i * n].name()).collect();
            let expected: Vec<&str> = statuses
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s.as_str().unwrap())
                .collect();
            assert_eq!(first, expected, "{name}");
            let error = fitted
                .register(&matrix(&c["transformError"]["X"]), true, &names)
                .unwrap_err();
            assert_eq!(error.id, "patworks:adaptation:UnresolvedAnchor");
        }
        if let Some(status) = c.get("status") {
            let expected: Vec<&str> = status[0]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s.as_str().unwrap())
                .collect();
            let got: Vec<&str> = r.status.iter().map(|s| s.name()).collect();
            assert_eq!(got, expected, "{name}");
        }
        if c.get("allMatched").is_some() {
            assert!(r.status.iter().all(|s| *s == AnchorStatus::Matched));
        }
    }
}

fn kernel_input(v: &Value) -> Mat {
    if v[0].is_array() {
        matrix(v)
    } else {
        column(v)
    }
}

#[test]
fn patworks_kernel_variogram_and_nas_cases() {
    let f = load("adaptation_patworks.json");
    for c in f["kernel"].as_array().unwrap() {
        let Some(expected) = c.get("mmd2").and_then(Value::as_f64) else {
            continue;
        };
        if c["options"].get("referenceSpecimenIds").is_some() {
            continue;
        }
        let o = &c["options"];
        let options = KernelTestOptions {
            num_permutations: get_f64(o, "numPermutations").unwrap_or(0.0) as usize,
            kernel_scale: get_f64(o, "kernelScale"),
            ..KernelTestOptions::default()
        };
        let r = kernel_two_sample_test(
            &kernel_input(&c["reference"]),
            &kernel_input(&c["incoming"]),
            None,
            None,
            &options,
        )
        .unwrap();
        assert!(
            (r.mmd2 - expected).abs() <= c["absTol"].as_f64().unwrap(),
            "{}: {} vs {expected}",
            c["name"],
            r.mmd2
        );
    }
    for c in f["variogram"].as_array().unwrap() {
        let Some(x) = c.get("expect") else { continue };
        let Some(v) = x.get("V") else { continue };
        let o = &c["options"];
        let options = VariogramOptions {
            max_lag: get_f64(o, "maxLag").map(|m| m as usize),
            relative: o.get("relative").and_then(Value::as_bool).unwrap_or(true),
            mass: o.get("mass").map(flat),
            nugget_lags: get_f64(o, "nuggetLags").unwrap_or(5.0) as usize,
            spacing: get_f64(o, "spacing").unwrap_or(1.0),
            num_increments: get_f64(o, "numIncrements").unwrap_or(1.0) as usize,
        };
        let r = variogram(&column(&c["series"]), &options).unwrap();
        let rel = v.get(2).and_then(Value::as_f64).unwrap_or(0.0);
        assert_close(
            c["name"].as_str().unwrap(),
            &r.v.data,
            &flat(&v[0]),
            v[1].as_f64().unwrap(),
            rel,
        );
    }
    for c in f["nas"].as_array().unwrap() {
        let blanks = c["options"].get("evaluationBlanks").map(matrix);
        let k = get_f64(&c["options"], "numBackgroundComponents").map(|v| v as usize);
        let fitted = NetAnalyteSignal::fit(
            &matrix(&c["reference"]),
            &matrix(&c["background"]),
            blanks.as_ref(),
            k,
        );
        if let Some(id) = c.get("error") {
            assert_eq!(fitted.unwrap_err().id, id.as_str().unwrap());
            continue;
        }
        let m = fitted.unwrap();
        if let Some(a) = c.get("apply") {
            let (signal, _, _) = m.apply(&matrix(&a["X"]), false).unwrap();
            assert_close(
                c["name"].as_str().unwrap(),
                &signal,
                &flat(&a["signal"][0]),
                a["signal"][1].as_f64().unwrap(),
                0.0,
            );
        }
    }
}

#[test]
fn independent_reference() {
    let r = load("adaptation_reference.json");
    let t = &r["transfer"];
    let data = |set: &str, which: &str| matrix(&t["data"][set][which]);
    let tol = t["tolerances"]["transform"].as_f64().unwrap();
    let top = OrthogonalProjection::top(
        &data("transfer", "Xs"),
        &data("transfer", "Xp"),
        TopBasis::Differences,
        Some(5),
    )
    .unwrap();
    assert_close(
        "TOP",
        &top.transform(&data("test", "Xs")).unwrap().data,
        &flat(&t["topDifferences"]["testSecondary"]),
        tol,
        0.0,
    );
    let new = &t["data"]["newCondition"];
    let cal = &t["data"]["calibration"];
    let dop = OrthogonalProjection::dop(
        &matrix(&new["Xs"]),
        &flat(&new["y"]),
        &matrix(&cal["Xp"]),
        &flat(&cal["y"]),
        7,
        Some(0.03),
    )
    .unwrap();
    assert_close(
        "DOP",
        &dop.transform(&data("test", "Xs")).unwrap().data,
        &flat(&t["dop"]["testSecondary"]),
        tol,
        0.0,
    );
    assert_close(
        "DOP virtual",
        &dop.virtual_standards.data,
        &flat(&t["dop"]["virtualStandards"]),
        1e-12,
        0.0,
    );
    let cca = CanonicalCorrelationTransfer::fit(
        &data("transfer", "Xs"),
        &data("transfer", "Xp"),
        5,
        None,
    )
    .unwrap();
    assert_close(
        "CCA",
        &cca.transform(&data("test", "Xs")).unwrap().data,
        &flat(&t["cca"]["testSecondary"]),
        tol,
        0.0,
    );
    let c2 = &t["cca2"];
    let cca2 = CanonicalCorrelationTransfer::fit(
        &matrix(&c2["secondary"]),
        &matrix(&c2["primary"]),
        5,
        Some(2),
    )
    .unwrap();
    assert_close(
        "CCA 2 pairs",
        &cca2.transform(&matrix(&c2["test"])).unwrap().data,
        &flat(&c2["testSecondary"]),
        tol,
        0.0,
    );

    let l = &r["lss"];
    let lss = Lss::fit(
        &matrix(&l["design"]),
        &codes(&l["sampleIds"]),
        &flat(&l["temperature"]),
        lss_options(&l["options"]),
    )
    .unwrap();
    let (out, _) = lss
        .transform(&matrix(&l["X"]), &flat(&l["testTemperature"]))
        .unwrap();
    assert_close(
        "LSS",
        &out.data,
        &flat(&l["expected"]),
        l["tolerance"].as_f64().unwrap(),
        0.0,
    );

    let s = &r["registration"]["spectral"];
    let reg = SpectralRegistration::fit(
        &matrix(&s["fit"]),
        &flat(&s["axis"]),
        registration_options(&s["options"]),
    )
    .unwrap();
    let out = reg.register(&matrix(&s["register"])).unwrap();
    assert!(
        max_abs_diff(&out.shifts, &flat(&s["shifts"])) <= s["shiftTolerance"].as_f64().unwrap()
    );

    let v = &r["variogram"];
    let o = &v["options"];
    let options = VariogramOptions {
        max_lag: Some(o["maxLag"].as_f64().unwrap() as usize),
        mass: Some(flat(&o["mass"])),
        spacing: o["spacing"].as_f64().unwrap(),
        num_increments: o["numIncrements"].as_f64().unwrap() as usize,
        ..VariogramOptions::default()
    };
    let out = variogram(&matrix(&v["series"]), &options).unwrap();
    assert_close("variogram V", &out.v.data, &flat(&v["V"]), 1e-13, 1e-12);
    let integrals = v["tolerance"]["integrals"].as_f64().unwrap();
    assert_close(
        "systematic",
        &out.systematic.data,
        &flat(&v["systematic"]),
        integrals,
        0.0,
    );
    assert_close(
        "stratified",
        &out.stratified.data,
        &flat(&v["stratified"]),
        integrals,
        0.0,
    );

    let k = &r["kernel"]["cases"][0];
    let options = KernelTestOptions {
        num_permutations: k["options"]["numPermutations"].as_f64().unwrap() as usize,
        seed: k["options"]["seed"].as_f64().unwrap() as u32,
        ..KernelTestOptions::default()
    };
    let out = kernel_two_sample_test(
        &matrix(&k["reference"]),
        &matrix(&k["incoming"]),
        None,
        None,
        &options,
    )
    .unwrap();
    assert!((out.mmd2 - k["mmd2"].as_f64().unwrap()).abs() <= 1e-12);
    assert!(max_abs_diff(&out.null_statistics, &flat(&k["nullStatistics"])) <= 1e-12);
    assert_eq!(out.p_value, k["pValue"].as_f64().unwrap());

    let n = &r["nas"];
    let m = NetAnalyteSignal::fit(
        &matrix(&n["reference"]),
        &matrix(&n["background"]),
        Some(&matrix(&n["blanks"])),
        None,
    )
    .unwrap();
    let (signal, ratio, _) = m.apply(&matrix(&n["future"]), false).unwrap();
    assert_close("NAS signal", &signal, &flat(&n["signal"]), 1e-12, 0.0);
    assert_close("NAS ratio", &ratio, &flat(&n["signalToError"]), 1e-12, 0.0);
}
