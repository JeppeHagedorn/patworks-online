//! Process monitoring against the independent NumPy/SciPy recomputation of
//! tools/make_monitoring_reference.py (synthetic batch trajectories and a
//! spectral run with drift, step and noise faults; residual charts; Kalman
//! filters with Van Loan discretisations; measurement alignment).
//!
//! Tolerances: Q and T² come from two different SVDs (one-sided Jacobi here,
//! LAPACK there) and agree to about 1e-12 relative; the bins, counts and
//! flags must agree exactly; the chart recursions and the Kalman filters
//! (Joseph form and Cholesky here, short form and inverse there) to round-off,
//! 1e-12 relative.

mod common;

use common::{assert_close, flat, load, matrix, number};
use patworks_core::align::{align_measurements, Aggregation, AlignOptions, Samples, Scans};
use patworks_core::batch_monitor::{BatchMonitor, BatchMonitorOptions, LimitMethod};
use patworks_core::control_chart::{ChartOptions, ResidualControlChart};
use patworks_core::json::Value as Json;
use patworks_core::kalman::{kalman_filter, KalmanModel, KalmanOptions, ModelInput};
use patworks_core::supervised_pipeline::Chain;
use patworks_core::Mat;
use serde_json::Value;

fn f(v: &Value, key: &str) -> f64 {
    number(&v[key])
}

fn bools(v: &Value) -> Vec<bool> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|b| b.as_bool().unwrap())
        .collect()
}

fn monitor_options(o: &Value) -> BatchMonitorOptions {
    BatchMonitorOptions {
        num_components: f(o, "numComponents") as usize,
        confidence: f(o, "confidence"),
        num_bins: f(o, "numBins") as usize,
        pseudo_count: f(o, "pseudoCount"),
        psi_threshold: f(o, "psiThreshold"),
        mean_shift_threshold: f(o, "meanShiftThreshold"),
        limit_method: if o["limitMethod"] == "resubstitution" {
            LimitMethod::Resubstitution
        } else {
            LimitMethod::CrossValidated
        },
    }
}

/// Fit and compare as the reference case says; returns the worst relative
/// difference of the distances.
fn check_monitor(label: &str, cal: &Mat, batches: &Value, case: &Value) -> f64 {
    let options = monitor_options(&case["options"]);
    let steps = if case["options"]["msc"].as_bool().unwrap() {
        r#"[{"step":"MSC"}]"#
    } else {
        "[]"
    };
    let chain = Chain::from_json(&Json::parse(steps).unwrap()).unwrap();
    let monitor = BatchMonitor::fit_after(&options, &chain, cal, None, None).unwrap();
    let rel = 1e-10;
    let worst = std::cell::Cell::new(0.0f64);
    let rel_diff = |what: &str, a: &[f64], e: &[f64]| {
        let scale = e
            .iter()
            .filter(|v| v.is_finite())
            .fold(0.0f64, |m, v| m.max(v.abs()));
        let d = assert_close(&format!("{label} {what}"), a, e, rel * scale, rel);
        worst.set(worst.get().max(d / scale));
    };
    assert_eq!(
        monitor.model.components.rows,
        f(case, "components") as usize
    );
    rel_diff(
        "referenceMean",
        &monitor.reference_mean,
        &flat(&case["referenceMean"]),
    );
    rel_diff(
        "referenceScale",
        &monitor.reference_scale,
        &flat(&case["referenceScale"]),
    );
    rel_diff(
        "calibrationQ",
        &monitor.calibration_q,
        &flat(&case["calibrationQ"]),
    );
    rel_diff(
        "calibrationT2",
        &monitor.calibration_t2,
        &flat(&case["calibrationT2"]),
    );
    rel_diff("limitQ", &monitor.limit_q, &flat(&case["limitQ"]));
    rel_diff("limitT2", &monitor.limit_t2, &flat(&case["limitT2"]));
    rel_diff("qLimit", &[monitor.q_limit], &[f(case, "qLimit")]);
    rel_diff("t2Limit", &[monitor.t2_limit], &[f(case, "t2Limit")]);
    assert_eq!(monitor.defined_t2, case["definedT2"].as_bool().unwrap());
    assert_eq!(
        monitor.threshold_method,
        case["thresholdMethod"].as_str().unwrap()
    );
    if let Some(edges) = case["binEdges"].as_array() {
        for (j, e) in edges.iter().enumerate() {
            let expected = flat(e);
            let all = &monitor.bin_edges[j];
            assert!(all[0] == f64::NEG_INFINITY && all[all.len() - 1] == f64::INFINITY);
            let actual = &all[1..all.len() - 1];
            assert_eq!(actual.len(), expected.len(), "{label} edges of {j}");
            for (a, b) in actual.iter().zip(&expected) {
                assert!(
                    a == b || (a - b).abs() <= 1e-14 * b.abs(),
                    "{label} edge {j}: {a} vs {b}"
                );
            }
            let counts: Vec<f64> = monitor.reference_bin_counts[j]
                .iter()
                .map(|c| *c as f64)
                .collect();
            assert_eq!(
                counts,
                flat(&case["referenceBinCounts"][j]),
                "{label} counts {j}"
            );
        }
    }
    for (name, expected) in case["batches"].as_object().unwrap() {
        let x = matrix(&batches[name]);
        let r = monitor.compare(&x).unwrap();
        let what = format!("{name} ");
        rel_diff(&(what.clone() + "q"), &r.q, &flat(&expected["q"]));
        rel_diff(&(what.clone() + "t2"), &r.t2, &flat(&expected["t2"]));
        assert_eq!(
            r.q_exceeded,
            bools(&expected["qExceeded"]),
            "{label} {name} qExceeded"
        );
        assert_eq!(
            r.t2_exceeded,
            bools(&expected["t2Exceeded"]),
            "{label} {name} t2Exceeded"
        );
        let d = assert_close(
            &format!("{label} {name} psi"),
            &r.psi,
            &flat(&expected["psi"]),
            1e-13,
            1e-10,
        );
        worst.set(worst.get().max(d));
        let d = assert_close(
            &format!("{label} {name} shift"),
            &r.standardized_mean_shift,
            &flat(&expected["standardizedMeanShift"]),
            1e-12,
            1e-10,
        );
        worst.set(worst.get().max(d));
        assert_eq!(r.psi_flag, expected["psiFlag"].as_bool().unwrap());
        assert_eq!(
            r.mean_shift_flag,
            expected["meanShiftFlag"].as_bool().unwrap()
        );
        for (j, c) in expected["batchBinCounts"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            let counts: Vec<f64> = r.batch_bin_counts[j].iter().map(|c| *c as f64).collect();
            assert_eq!(counts, flat(c), "{label} {name} batch counts {j}");
        }
        // The streaming view: the rows so far, pushed one at a time.
        if let Some(prefixes) = expected["prefixes"].as_array() {
            let mut stream = monitor.stream();
            let mut done = 0;
            for prefix in prefixes {
                let rows = f(prefix, "rows") as usize;
                while done < rows {
                    let row = stream.push(&monitor, x.row(done), None).unwrap();
                    assert_eq!(row.q, r.q[done], "stream q equals compare");
                    done += 1;
                }
                let report = stream.summary(&monitor);
                assert_close(
                    &format!("{name} prefix {rows} psi"),
                    &report.psi,
                    &flat(&prefix["psi"]),
                    1e-13,
                    1e-10,
                );
                assert_close(
                    &format!("{name} prefix {rows} shift"),
                    &report.standardized_mean_shift,
                    &flat(&prefix["standardizedMeanShift"]),
                    1e-12,
                    1e-10,
                );
            }
            let whole = stream.summary(&monitor);
            assert_eq!(
                (
                    whole.psi,
                    whole.standardized_mean_shift,
                    whole.batch_bin_counts
                ),
                (
                    r.psi.clone(),
                    r.standardized_mean_shift.clone(),
                    r.batch_bin_counts.clone()
                ),
                "the whole stream equals compare"
            );
        }
    }
    worst.get()
}

#[test]
fn batch_monitor_matches_numpy_on_batch_trajectories_and_a_spectral_run() {
    let fixture = load("monitoring_reference.json");
    let trajectories = &fixture["batchTrajectories"];
    let cal = matrix(&trajectories["calibration"]);
    let mut worst = 0.0f64;
    for (k, case) in trajectories["cases"].as_array().unwrap().iter().enumerate() {
        worst = worst.max(check_monitor(
            &format!("trajectories {k}"),
            &cal,
            &trajectories["batches"],
            case,
        ));
    }
    let spectral = &fixture["spectralRun"];
    worst = worst.max(check_monitor(
        "spectral",
        &matrix(&spectral["calibration"]),
        &spectral["runs"],
        &spectral["case"],
    ));
    println!("batch monitor: worst relative difference {worst:e}");
}

#[test]
fn batch_monitor_limits_sit_with_nomikos_macgregor() {
    // Context, not parity: on the in-control batches the empirical held-out
    // limits are of the order of the parametric limits of Nomikos &
    // MacGregor (1995) that the generator computed with scipy.stats, and
    // outliers::hotelling_limits gives the same parametric T² limits.
    let fixture = load("monitoring_reference.json");
    let case = &fixture["batchTrajectories"]["cases"][0];
    let nm = &case["nomikosMacGregor"];
    let n = fixture["batchTrajectories"]["calibration"]
        .as_array()
        .unwrap()
        .len();
    let a = f(case, "components") as usize;
    let (calibration, new) =
        patworks_core::outliers::hotelling_limits(n, a, f(&case["options"], "confidence"));
    assert_close(
        "Beta limit",
        &[calibration],
        &[f(nm, "t2CalibrationLimit")],
        0.0,
        1e-12,
    );
    assert_close("F limit", &[new], &[f(nm, "t2NewLimit")], 0.0, 1e-12);
    let ratio = f(case, "t2Limit") / new;
    assert!(
        (0.5..2.0).contains(&ratio),
        "empirical / parametric T² limit {ratio}"
    );
    // Held-out Q is larger than the in-sample Q Box's limit is fitted to.
    let ratio = f(case, "qLimit") / f(nm, "qBoxLimit");
    assert!(
        (1.0..4.0).contains(&ratio),
        "empirical / Box Q limit {ratio}"
    );
}

#[test]
fn residual_charts_match_numpy() {
    let fixture = load("monitoring_reference.json");
    let charts = &fixture["controlChart"];
    let reference = matrix(&charts["reference"]);
    let residuals = matrix(&charts["residuals"]);
    let mut worst = 0.0f64;
    for case in charts["cases"].as_array().unwrap() {
        let o = &case["options"];
        let options = ChartOptions {
            lambda: f(o, "lambda"),
            limit_multiplier: f(o, "limitMultiplier"),
            allowance: f(o, "allowance"),
            decision_interval: f(o, "decisionInterval"),
        };
        let target = if o["target"].is_null() {
            None
        } else {
            Some(flat(&o["target"]))
        };
        let mut chart = ResidualControlChart::fit(options, &reference, target.as_deref()).unwrap();
        assert_close(
            "target",
            &chart.target,
            &flat(&case["target"]),
            1e-15,
            1e-13,
        );
        assert_close(
            "scale",
            &chart.reference_scale,
            &flat(&case["referenceScale"]),
            0.0,
            1e-13,
        );
        // In chunks of 7 rows: the state carries on.
        let mut out = Vec::new();
        for start in (0..residuals.rows).step_by(7) {
            let rows: Vec<usize> = (start..(start + 7).min(residuals.rows)).collect();
            out.push(chart.update(&residuals.select_rows(&rows)).unwrap());
        }
        let cat = |g: &dyn Fn(&patworks_core::control_chart::ChartUpdate) -> Vec<f64>| -> Vec<f64> {
            out.iter().flat_map(g).collect()
        };
        for (key, values) in [
            ("ewma", cat(&|u| u.ewma.clone())),
            ("lower", cat(&|u| u.lower_limit.clone())),
            ("upper", cat(&|u| u.upper_limit.clone())),
            ("cusumPositive", cat(&|u| u.cusum_positive.clone())),
            ("cusumNegative", cat(&|u| u.cusum_negative.clone())),
        ] {
            worst = worst.max(assert_close(key, &values, &flat(&case[key]), 1e-12, 1e-12));
        }
        let ewma_alarm: Vec<bool> = out.iter().flat_map(|u| u.ewma_alarm.clone()).collect();
        let cusum_alarm: Vec<bool> = out.iter().flat_map(|u| u.cusum_alarm.clone()).collect();
        let flat_bools =
            |v: &Value| -> Vec<bool> { v.as_array().unwrap().iter().flat_map(bools).collect() };
        assert_eq!(ewma_alarm, flat_bools(&case["ewmaAlarm"]));
        assert_eq!(cusum_alarm, flat_bools(&case["cusumAlarm"]));
        let counts: Vec<f64> = out
            .iter()
            .flat_map(|u| u.valid_count.iter().map(|c| *c as f64))
            .collect();
        assert_eq!(counts, flat(&case["validCount"]));
        assert_eq!(chart.rows_seen, residuals.rows);
    }
    println!("residual charts: worst difference {worst:e}");
}

fn steps_close(label: &str, r: &patworks_core::kalman::KalmanResult, e: &Value) -> f64 {
    let s = &r.steps;
    let mut worst = 0.0f64;
    let mut check = |what: &str, a: Vec<f64>, key: &str| {
        let expected = flat(&e[key]);
        worst = worst.max(assert_close(
            &format!("{label} {what}"),
            &a,
            &expected,
            1e-12,
            1e-11,
        ));
    };
    check(
        "prior state",
        s.iter().flat_map(|k| k.prior_state.clone()).collect(),
        "priorState",
    );
    check(
        "prior covariance",
        s.iter()
            .flat_map(|k| k.prior_covariance.data.clone())
            .collect(),
        "priorCovariance",
    );
    check(
        "state",
        s.iter().flat_map(|k| k.state.clone()).collect(),
        "state",
    );
    check(
        "covariance",
        s.iter().flat_map(|k| k.covariance.data.clone()).collect(),
        "covariance",
    );
    check(
        "innovation",
        s.iter().flat_map(|k| k.innovation.clone()).collect(),
        "innovation",
    );
    check(
        "innovation covariance",
        s.iter()
            .flat_map(|k| k.innovation_covariance.data.clone())
            .collect(),
        "innovationCovariance",
    );
    check(
        "gain",
        s.iter().flat_map(|k| k.gain.data.clone()).collect(),
        "gain",
    );
    check("final state", r.final_state.clone(), "finalState");
    check(
        "final covariance",
        r.final_covariance.data.clone(),
        "finalCovariance",
    );
    let updated: Vec<bool> = s.iter().map(|k| k.updated).collect();
    assert_eq!(updated, bools(&e["updated"]), "{label} updated");
    worst
}

#[test]
fn kalman_filters_match_numpy_and_van_loan() {
    let fixture = load("monitoring_reference.json");
    let k = &fixture["kalman"];
    let mut worst = 0.0f64;
    let fixed = &k["fixed"];
    let r = kalman_filter(
        &matrix(&fixed["Z"]),
        &ModelInput::Matrix(matrix(&fixed["F"])),
        &matrix(&fixed["H"]),
        &ModelInput::Matrix(matrix(&fixed["Q"])),
        &matrix(&fixed["R"]),
        &flat(&fixed["x0"]),
        &matrix(&fixed["P0"]),
        &KalmanOptions::default(),
    )
    .unwrap();
    worst = worst.max(steps_close("fixed", &r, fixed));
    for name in ["randomWalk", "constantVelocity"] {
        let e = &k[name];
        let model = KalmanModel::new(e["model"].as_str().unwrap(), f(e, "q")).unwrap();
        let fun_f = |dt: f64| model.transition(dt);
        let fun_q = |dt: f64| model.process_noise(dt);
        let times = flat(&e["times"]);
        let options = KalmanOptions {
            times: Some(&times),
            initial_time: Some(f(e, "initialTime")),
            ..Default::default()
        };
        let r = kalman_filter(
            &matrix(&e["Z"]),
            &ModelInput::Function(&fun_f),
            &matrix(&e["H"]),
            &ModelInput::Function(&fun_q),
            &matrix(&e["R"]),
            &flat(&e["x0"]),
            &matrix(&e["P0"]),
            &options,
        )
        .unwrap();
        worst = worst.max(steps_close(name, &r, e));
        assert_eq!(r.final_time, times.last().copied());
        // The closed forms against Van Loan's matrix exponential.
        if let Some(cases) = e["vanLoan"].as_array() {
            for c in cases {
                let dt = f(c, "dt");
                assert_close(
                    "F(dt)",
                    &model.transition(dt).data,
                    &flat(&c["F"]),
                    1e-14,
                    1e-14,
                );
                assert_close(
                    "Q(dt)",
                    &model.process_noise(dt).data,
                    &flat(&c["Q"]),
                    1e-17,
                    1e-12,
                );
            }
        }
        if let Some(cases) = e["vanLoanQ"].as_array() {
            for (dt, q) in [0.5, 6.0].iter().zip(cases) {
                assert_close(
                    "q dt",
                    &model.process_noise(*dt).data,
                    &flat(q),
                    1e-17,
                    1e-12,
                );
            }
        }
    }
    println!("Kalman: worst difference {worst:e}");
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap().to_string())
        .collect()
}

fn scans_of(v: &Value) -> Scans {
    Scans {
        run: strings(&v["run"]),
        id: strings(&v["id"]),
        time: flat(&v["time"]),
        exposure: v.get("start").map(|s| (flat(s), flat(&v["end"]))),
        excluded: v.get("excluded").map(bools),
        sequence: None,
    }
}

fn samples_of(v: &Value) -> Samples {
    Samples {
        run: strings(&v["run"]),
        id: strings(&v["id"]),
        time: flat(&v["time"]),
        available: v.get("available").map(flat),
        role: v.get("role").map(strings),
        value: v.get("value").map(flat),
    }
}

fn check_alignment(
    label: &str,
    scans: &Scans,
    samples: &Samples,
    values: &Mat,
    options: &AlignOptions,
    e: &Value,
) {
    let r = align_measurements(scans, samples, Some(values), options).unwrap();
    assert_close(
        &format!("{label} corrected"),
        &r.corrected_time,
        &flat(&e["correctedTime"]),
        1e-12,
        0.0,
    );
    assert_close(
        &format!("{label} start"),
        &r.window_start,
        &flat(&e["windowStart"]),
        1e-12,
        0.0,
    );
    assert_close(
        &format!("{label} end"),
        &r.window_end,
        &flat(&e["windowEnd"]),
        1e-12,
        0.0,
    );
    let n: Vec<f64> = r.num_scans.iter().map(|v| *v as f64).collect();
    assert_eq!(n, flat(&e["numScans"]), "{label} numScans");
    assert_close(
        &format!("{label} coverage"),
        &r.coverage,
        &flat(&e["coverage"]),
        1e-14,
        0.0,
    );
    assert_eq!(r.adequate, bools(&e["adequate"]), "{label} adequate");
    assert_eq!(r.status, strings(&e["status"]), "{label} status");
    assert_eq!(r.reason, strings(&e["reason"]), "{label} reason");
    for (i, w) in e["weights"].as_array().unwrap().iter().enumerate() {
        let mine: Vec<f64> = r
            .weights
            .iter()
            .filter(|(s, _, _)| *s == i)
            .flat_map(|(_, scan, w)| [*scan as f64, *w])
            .collect();
        assert_close(
            &format!("{label} weights of {i}"),
            &mine,
            &flat(w),
            1e-14,
            0.0,
        );
    }
    assert_close(
        &format!("{label} averaged"),
        &r.averaged.unwrap().data,
        &flat(&e["averaged"]),
        1e-13,
        1e-13,
    );
    if let Some(usable) = e.get("usableFrom") {
        assert_close(
            &format!("{label} usable"),
            r.usable_from.as_ref().unwrap(),
            &flat(usable),
            0.0,
            0.0,
        );
        assert_eq!(
            r.update_status.clone().unwrap(),
            strings(&e["updateStatus"])
        );
        let availability = r.availability.unwrap();
        let expected = e["availability"].as_array().unwrap();
        assert_eq!(availability.len(), expected.len());
        let ids = |rows: &[usize]| -> Vec<String> {
            rows.iter().map(|&i| samples.id[i].clone()).collect()
        };
        for (a, x) in availability.iter().zip(expected) {
            assert_eq!(a.run, x["run"].as_str().unwrap());
            assert_eq!(a.time, f(x, "time"));
            assert_eq!(
                a.scan.map(|s| scans.id[s].clone()),
                x["scanId"].as_str().map(String::from)
            );
            assert_eq!(
                ids(&a.available),
                strings(&x["available"]),
                "{label} available at {}",
                a.time
            );
            assert_eq!(
                ids(&a.pending),
                strings(&x["pending"]),
                "{label} pending at {}",
                a.time
            );
            assert_eq!(
                a.latest.map(|i| samples.id[i].clone()),
                x["latest"].as_str().map(String::from)
            );
            assert_close(
                "latest value",
                &[a.latest_value],
                &[f(x, "latestValue")],
                0.0,
                0.0,
            );
        }
    }
}

#[test]
fn alignment_matches_an_independent_implementation() {
    let fixture = load("monitoring_reference.json");
    let points = &fixture["alignment"]["points"];
    let scans = scans_of(&points["scans"]);
    let samples = samples_of(&points["samples"]);
    let values = matrix(&points["values"]);
    let when: Vec<(String, f64)> = points["predictionTimes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p[0].as_str().unwrap().to_string(), number(&p[1])))
        .collect();
    let mut options = AlignOptions {
        lag: f(points, "lag"),
        window: f(points, "window"),
        min_scans: f(points, "minScans") as usize,
        causal: true,
        prediction_times: Some((
            when.iter().map(|w| w.0.clone()).collect(),
            when.iter().map(|w| w.1).collect(),
        )),
        ..Default::default()
    };
    check_alignment(
        "points",
        &scans,
        &samples,
        &values,
        &options,
        &points["withTimes"],
    );
    options.prediction_times = None;
    check_alignment(
        "every scan",
        &scans,
        &samples,
        &values,
        &options,
        &points["everyScan"],
    );

    let exposures = &fixture["alignment"]["exposures"];
    let scans = scans_of(&exposures["scans"]);
    let samples = samples_of(&exposures["samples"]);
    let values = matrix(&exposures["values"]);
    let mut options = AlignOptions {
        lag: f(exposures, "lag"),
        window: f(exposures, "window"),
        min_scans: f(exposures, "minScans") as usize,
        min_coverage: f(exposures, "minCoverage"),
        aggregation: Aggregation::Overlap,
        causal: true,
        ..Default::default()
    };
    check_alignment(
        "overlap",
        &scans,
        &samples,
        &values,
        &options,
        &exposures["overlap"],
    );
    options.aggregation = Aggregation::Mean;
    options.min_coverage = 0.0;
    options.causal = false;
    check_alignment(
        "mean",
        &scans,
        &samples,
        &values,
        &options,
        &exposures["mean"],
    );
}
