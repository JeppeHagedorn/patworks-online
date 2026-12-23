//! PATworks' own monitoring tests (BatchMonitorTest, ResidualControlChartTest,
//! KalmanFilterTest with its two NumPy fixtures, MeasurementAlignmentTest), as
//! transcribed by tools/extract_monitoring_fixtures.py, each with the
//! MATLAB test's tolerance. Indices in the fixture are 0-based.

mod common;

use common::{assert_close, flat, load, matrix, number};
use patworks_core::align::{
    align_measurements, Aggregation, AlignOptions, Alignment, Samples, Scans,
};
use patworks_core::batch_monitor::{BatchMonitor, BatchMonitorOptions, LimitMethod};
use patworks_core::control_chart::{ChartOptions, ResidualControlChart};
use patworks_core::json::Value as Json;
use patworks_core::kalman::{
    kalman_filter, symmetric_eigenvalues, KalmanFilter, KalmanModel, KalmanOptions, KalmanResult,
    ModelInput,
};
use patworks_core::mt19937::Mt19937;
use patworks_core::supervised_pipeline::Chain;
use patworks_core::Mat;
use serde_json::Value;

fn f(v: &Value, key: &str) -> f64 {
    number(&v[key])
}

fn n(v: &Value, key: &str) -> usize {
    f(v, key) as usize
}

/// A number, "Infinity" or null (NaN).
fn num(v: &Value) -> f64 {
    match v.as_str() {
        Some("Infinity") => f64::INFINITY,
        _ => number(v),
    }
}

fn nums(v: &Value) -> Vec<f64> {
    match v {
        Value::Array(items) => items.iter().flat_map(nums).collect(),
        other => vec![num(other)],
    }
}

/// A matrix from rows, a flat list (one column) or a number (1 x 1).
fn mat(v: &Value) -> Mat {
    match v {
        Value::Number(_) => Mat::new(1, 1, vec![num(v)]).unwrap(),
        Value::Object(_) => Mat::zeros(n(v, "rows"), n(v, "cols")),
        Value::Array(items) if items.is_empty() => Mat::zeros(0, 0),
        Value::Array(items) if !items[0].is_array() => Mat::new(items.len(), 1, nums(v)).unwrap(),
        _ => {
            let rows = v.as_array().unwrap();
            Mat::new(rows.len(), rows[0].as_array().unwrap().len(), nums(v)).unwrap()
        }
    }
}

fn m(rows: usize, cols: usize, data: &[f64]) -> Mat {
    Mat::new(rows, cols, data.to_vec()).unwrap()
}

fn bools(v: &Value) -> Vec<bool> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|b| b.as_bool().unwrap())
        .collect()
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap().to_string())
        .collect()
}

// ------------------------------------------------------------ BatchMonitor

fn bm(components: usize) -> BatchMonitorOptions {
    BatchMonitorOptions {
        num_components: components,
        ..Default::default()
    }
}

#[test]
fn batch_monitor_cases_of_batch_monitor_test() {
    let fixture = load("monitoring_patworks.json");
    let c = &fixture["batchMonitor"];
    let x = matrix(&c["data"]["X"]);

    let case = &c["identical"];
    let monitor = BatchMonitor::fit(&bm(n(case, "numComponents")), &x, None).unwrap();
    let r = monitor.compare(&x).unwrap();
    assert_close(
        "shift",
        &r.standardized_mean_shift,
        &[0.0; 4],
        f(case, "shiftTol"),
        0.0,
    );
    assert_close("psi", &r.psi, &[0.0; 4], f(case, "psiTol"), 0.0);
    assert_close(
        "Q",
        &r.q,
        &monitor.calibration_q,
        f(case, "distanceTol"),
        0.0,
    );
    assert_close(
        "T2",
        &r.t2,
        &monitor.calibration_t2,
        f(case, "distanceTol"),
        0.0,
    );

    let case = &c["proportions"];
    let small = matrix(&case["X"]);
    let options = BatchMonitorOptions {
        num_components: n(case, "numComponents"),
        num_bins: n(case, "numBins"),
        ..Default::default()
    };
    let monitor = BatchMonitor::fit(&options, &small, None).unwrap();
    let repeated: Vec<f64> = (0..n(case, "repeat"))
        .flat_map(|_| small.data.clone())
        .collect();
    let r = monitor
        .compare(&m(2 * n(case, "repeat"), 2, &repeated))
        .unwrap();
    assert_close("psi", &r.psi, &[0.0, 0.0], f(case, "tol"), 0.0);
    assert!(!r.psi_flag);
    assert_close(
        "shift",
        &r.standardized_mean_shift,
        &[0.0, 0.0],
        f(case, "tol"),
        0.0,
    );

    let case = &c["future"];
    let monitor = BatchMonitor::fit(&bm(n(case, "numComponents")), &x, None).unwrap();
    let before = monitor.reference_mean.clone();
    let mut shifted = x.clone();
    shifted
        .data
        .iter_mut()
        .for_each(|v| *v += f(case, "offset"));
    assert!(monitor.compare(&shifted).unwrap().mean_shift_flag);
    let r = monitor.compare(&x).unwrap();
    assert_eq!(monitor.reference_mean, before);
    assert_close(
        "shift",
        &r.standardized_mean_shift,
        &[0.0; 4],
        f(case, "tol"),
        0.0,
    );

    let case = &c["psiTwoBins"];
    let options = BatchMonitorOptions {
        num_components: n(case, "numComponents"),
        num_bins: n(case, "numBins"),
        pseudo_count: f(case, "pseudoCount"),
        ..Default::default()
    };
    let monitor = BatchMonitor::fit(&options, &matrix(&case["X"]), None).unwrap();
    let r = monitor.compare(&matrix(&case["new"])).unwrap();
    assert_close("psi", &r.psi, &[f(case, "psi")], f(case, "tol"), 0.0);
    let counts = |c: &[usize]| c.iter().map(|v| *v as f64).collect::<Vec<_>>();
    assert_eq!(
        counts(&r.batch_bin_counts[0]),
        flat(&case["batchBinCounts"])
    );
    assert_eq!(
        counts(&monitor.reference_bin_counts[0]),
        flat(&case["referenceBinCounts"])
    );

    let case = &c["constant"];
    let monitor =
        BatchMonitor::fit(&bm(n(case, "numComponents")), &matrix(&case["X"]), None).unwrap();
    let r = monitor.compare(&matrix(&case["new"])).unwrap();
    assert!(!r.defined_t2 && r.t2.iter().all(|v| v.is_nan()) && r.mean_shift_flag);
    assert_eq!(r.standardized_mean_shift, flat(&case["shift"]));
    assert!(r.psi.iter().all(|v| v.is_finite()));

    let case = &c["prefix"];
    let steps = Json::parse(&case["steps"].to_string()).unwrap();
    let options = BatchMonitorOptions {
        num_components: n(case, "numComponents"),
        ..Default::default()
    };
    let axis = flat(&case["axis"]);
    let chain = Chain::from_json(&steps).unwrap();
    let monitor = BatchMonitor::fit_after(&options, &chain, &x, Some(&axis), None).unwrap();
    assert_eq!(monitor.axis, flat(&case["expectedAxis"]));
    // The scaler's mean is the mean of the selected columns: the
    // preprocessed calibration rows are centred.
    let centred = monitor.prefix.as_ref().unwrap().transform(&x).unwrap();
    assert_close(
        "centred",
        &centred.column_means(),
        &[0.0, 0.0],
        f(case, "tol"),
        0.0,
    );

    let case = &c["resubstitution"];
    let options = BatchMonitorOptions {
        num_components: n(case, "numComponents"),
        confidence: f(case, "confidence"),
        limit_method: LimitMethod::Resubstitution,
        ..Default::default()
    };
    let monitor = BatchMonitor::fit(&options, &x, None).unwrap();
    let sorted = |v: &[f64]| {
        let mut s = v.to_vec();
        s.sort_by(f64::total_cmp);
        s
    };
    let position = n(case, "position") - 1;
    assert_eq!(monitor.q_limit, sorted(&monitor.calibration_q)[position]);
    assert_eq!(monitor.t2_limit, sorted(&monitor.calibration_t2)[position]);
    assert_eq!(
        monitor.threshold_method,
        case["thresholdMethod"].as_str().unwrap()
    );

    let case = &c["leaveOneOut"];
    let options = BatchMonitorOptions {
        num_components: n(case, "numComponents"),
        confidence: f(case, "confidence"),
        ..Default::default()
    };
    let monitor = BatchMonitor::fit(&options, &x, None).unwrap();
    let tol = f(case, "absTol");
    let d1 = assert_close("LOO Q", &monitor.limit_q, &flat(&case["limitQ"]), tol, 0.0);
    let d2 = assert_close(
        "LOO T2",
        &monitor.limit_t2,
        &flat(&case["limitT2"]),
        tol,
        0.0,
    );
    assert_close("QLimit", &[monitor.q_limit], &[f(case, "qLimit")], tol, 0.0);
    assert_close(
        "T2Limit",
        &[monitor.t2_limit],
        &[f(case, "t2Limit")],
        tol,
        0.0,
    );
    assert_eq!(
        monitor.threshold_method,
        case["thresholdMethod"].as_str().unwrap()
    );
    println!(
        "leave-one-out limits: worst {:e} of AbsTol {tol:e}",
        d1.max(d2)
    );

    let case = &c["mscPerFold"];
    let s = matrix(&c["scatterData"]["X"]);
    let options = BatchMonitorOptions {
        num_components: n(case, "numComponents"),
        confidence: f(case, "confidence"),
        ..Default::default()
    };
    let chain = Chain::from_json(&Json::parse(r#"[{"step":"MSC"}]"#).unwrap()).unwrap();
    let monitor = BatchMonitor::fit_after(&options, &chain, &s, None, None).unwrap();
    let (rel, abs) = (f(case, "relTol"), f(case, "absTol"));
    let d1 = assert_close("MSC Q", &monitor.limit_q, &flat(&case["limitQ"]), abs, rel);
    let d2 = assert_close(
        "MSC T2",
        &monitor.limit_t2,
        &flat(&case["limitT2"]),
        abs,
        rel,
    );
    assert_close(
        "MSC QLimit",
        &[monitor.q_limit],
        &[f(case, "qLimit")],
        0.0,
        rel,
    );
    let leak = flat(&case["leakQ"]);
    let gap = leak
        .iter()
        .zip(&monitor.limit_q)
        .map(|(a, b)| (a - b).abs() / b)
        .fold(0.0, f64::max);
    assert!(
        gap > f(case, "leakAbove"),
        "per-fold MSC differs from MSC fitted once: {gap}"
    );
    println!("MSC per fold: worst {:e}", d1.max(d2));

    let case = &c["degenerate"];
    let options = BatchMonitorOptions {
        num_components: n(case, "numComponents"),
        confidence: f(case, "confidence"),
        ..Default::default()
    };
    let monitor = BatchMonitor::fit(&options, &matrix(&case["X"]), None).unwrap();
    assert!(monitor
        .warnings
        .iter()
        .any(|w| w.contains("patworks:monitoring:LimitFallback")));
    assert!(monitor.defined_t2 && monitor.limit_t2[0].is_nan());
    assert!(monitor.limit_t2[1..].iter().all(|v| v.is_finite()));
    assert_eq!(
        monitor.t2_limit,
        monitor.limit_t2[1..]
            .iter()
            .cloned()
            .fold(f64::MIN, f64::max)
    );
    assert!(monitor
        .threshold_method
        .contains(case["contains"].as_str().unwrap()));
    assert!(monitor.compare(&matrix(&case["new"])).unwrap().t2_exceeded[1]);

    let case = &c["fallback"];
    let monitor =
        BatchMonitor::fit(&bm(n(case, "numComponents")), &matrix(&case["X"]), None).unwrap();
    assert!(monitor
        .warnings
        .iter()
        .any(|w| w.contains("patworks:monitoring:LimitFallback")));
    assert_eq!(
        monitor.threshold_method,
        case["thresholdMethod"].as_str().unwrap()
    );
    assert_eq!(monitor.limit_q, monitor.calibration_q);
}

/// Standard normal deviates (Box-Muller on MATLAB's mt19937ar `rand`).
struct Normal(Mt19937, Option<f64>);

impl Normal {
    fn next(&mut self) -> f64 {
        if let Some(v) = self.1.take() {
            return v;
        }
        let (u, v) = (self.0.rand(), self.0.rand());
        let r = (-2.0 * u.ln()).sqrt();
        self.1 = Some(r * (2.0 * std::f64::consts::PI * v).sin());
        r * (2.0 * std::f64::consts::PI * v).cos()
    }
}

#[test]
fn batch_monitor_cross_validated_limits_hold_the_false_alarm_rate() {
    // The design of crossValidatedLimitsHoldNominalFalseAlarmRate (3 factors,
    // 60 variables, 40 calibration rows, 500 new in-control rows, 95 %) on
    // this port's own random stream (the test's mrg32k3a randn cannot be
    // reproduced), fewer repetitions in a debug build; the test's bands.
    let fixture = load("monitoring_patworks.json");
    let case = &fixture["batchMonitor"]["falseAlarms"];
    let (rows, p, future) = (n(case, "n"), n(case, "p"), n(case, "future"));
    let scales = flat(&case["scales"]);
    let reps = if cfg!(debug_assertions) { 6 } else { 30 };
    let mut normal = Normal(Mt19937::matlab(11), None);
    let mut loadings = vec![0.0; p * 3];
    for (k, l) in loadings.iter_mut().enumerate() {
        *l = normal.next() * scales[k % 3];
    }
    let mut draw = |count: usize| {
        let mut x = Mat::zeros(count, p);
        for i in 0..count {
            let factors = [normal.next(), normal.next(), normal.next()];
            for j in 0..p {
                x.data[i * p + j] = (0..3)
                    .map(|a| factors[a] * loadings[j * 3 + a])
                    .sum::<f64>()
                    + normal.next();
            }
        }
        x
    };
    let mut rate = [0.0; 4];
    for _ in 0..reps {
        let (x, new) = (draw(rows), draw(future));
        for (k, method) in [LimitMethod::CrossValidated, LimitMethod::Resubstitution]
            .into_iter()
            .enumerate()
        {
            let options = BatchMonitorOptions {
                num_components: n(case, "numComponents"),
                confidence: f(case, "confidence"),
                limit_method: method,
                ..Default::default()
            };
            let r = BatchMonitor::fit(&options, &x, None)
                .unwrap()
                .compare(&new)
                .unwrap();
            let share = |v: &[bool]| v.iter().filter(|b| **b).count() as f64 / v.len() as f64;
            rate[2 * k] += share(&r.q_exceeded) / reps as f64;
            rate[2 * k + 1] += share(&r.t2_exceeded) / reps as f64;
        }
    }
    println!("false-alarm rates (CV Q, CV T2, resubstitution Q, T2): {rate:?}");
    let band = flat(&case["crossValidatedBand"]);
    assert!(
        rate[..2].iter().all(|r| *r > band[0] && *r < band[1]),
        "{rate:?}"
    );
    assert!(
        rate[2] > f(case, "resubstitutionQAbove") && rate[3] > f(case, "resubstitutionT2Above"),
        "{rate:?}"
    );
}

// ----------------------------------------------------- ResidualControlChart

#[test]
fn residual_control_chart_cases_of_its_test() {
    let fixture = load("monitoring_patworks.json");
    let c = &fixture["controlChart"];
    let case = &c["recurrences"];
    let o = &case["options"];
    let options = ChartOptions {
        lambda: f(o, "lambda"),
        limit_multiplier: f(o, "limitMultiplier"),
        allowance: f(o, "allowance"),
        decision_interval: f(o, "decisionInterval"),
    };
    let chart = ResidualControlChart::fit(options, &mat(&case["reference"]), None).unwrap();
    let mut next = chart.clone();
    let r = next.update(&mat(&case["residuals"])).unwrap();
    assert_eq!(r.ewma, flat(&case["ewma"]));
    assert_eq!(r.upper_limit, flat(&case["upperLimit"]));
    assert_eq!(r.cusum_positive, flat(&case["cusumPositive"]));
    assert_eq!(r.cusum_negative, flat(&case["cusumNegative"]));
    assert_eq!(r.cusum_alarm, bools(&case["cusumAlarm"]));
    assert_eq!(r.ewma_alarm, bools(&case["ewmaAlarm"]));
    assert_eq!(next.rows_seen, n(case, "rowsSeen"));
    assert_eq!(chart.rows_seen, 0);

    let case = &c["chunks"];
    let chart =
        ResidualControlChart::fit(ChartOptions::default(), &mat(&case["reference"]), None).unwrap();
    let x = mat(&case["residuals"]);
    let full = chart.clone().update(&x).unwrap();
    let mut continued = chart.clone();
    continued.update(&x.select_rows(&[0, 1])).unwrap();
    let tail = continued.update(&x.select_rows(&[2, 3])).unwrap();
    let rows: Vec<f64> = tail.row.iter().map(|r| *r as f64).collect();
    assert_eq!(rows, flat(&case["tailRows0Based"]));
    let same = |a: &[f64], b: &[f64]| {
        a.iter()
            .zip(b)
            .all(|(x, y)| x == y || (x.is_nan() && y.is_nan()))
    };
    assert!(same(&tail.ewma, &full.ewma[4..]));
    assert!(same(&tail.cusum_positive, &full.cusum_positive[4..]));
    assert!(same(&tail.upper_limit, &full.upper_limit[4..]));
    assert_eq!(
        continued
            .valid_count
            .iter()
            .map(|v| *v as f64)
            .collect::<Vec<_>>(),
        flat(&case["validCount"])
    );
    assert_eq!(
        tail.valid_count[..2]
            .iter()
            .map(|v| *v as f64)
            .collect::<Vec<_>>(),
        flat(&case["tailFirstValidCount"])
    );
    assert!(!tail.cusum_alarm[0]);

    let case = &c["target"];
    let o = &case["options"];
    let options = ChartOptions {
        lambda: f(o, "lambda"),
        limit_multiplier: f(o, "limitMultiplier"),
        ..Default::default()
    };
    let base = mat(&case["reference"]);
    let residual = m(1, 1, &[f(case, "residual")]);
    let r = ResidualControlChart::fit(options, &base, Some(&[0.0]))
        .unwrap()
        .update(&residual)
        .unwrap();
    assert_eq!(r.ewma, vec![f(case, "ewma")]);
    assert_eq!(r.ewma_alarm[0], case["alarmWithTarget"].as_bool().unwrap());
    let r = ResidualControlChart::fit(options, &base, None)
        .unwrap()
        .update(&residual)
        .unwrap();
    assert_eq!(
        r.ewma_alarm[0],
        case["alarmWithoutTarget"].as_bool().unwrap()
    );

    let case = &c["errors"];
    for e in case["fit"].as_array().unwrap() {
        let err = ResidualControlChart::fit(ChartOptions::default(), &mat(&e["reference"]), None)
            .unwrap_err();
        assert_eq!(err.id, e["id"].as_str().unwrap());
    }
    let mut chart =
        ResidualControlChart::fit(ChartOptions::default(), &mat(&case["chartReference"]), None)
            .unwrap();
    for e in case["update"].as_array().unwrap() {
        assert_eq!(
            chart.update(&mat(&e["residuals"])).unwrap_err().id,
            e["id"].as_str().unwrap()
        );
    }
}

// ------------------------------------------------------------------ Kalman

fn constant(
    z: &Mat,
    fm: &Mat,
    h: &Mat,
    q: &Mat,
    r: &Mat,
    x0: &[f64],
    p0: &Mat,
) -> patworks_core::Result<KalmanResult> {
    kalman_filter(
        z,
        &ModelInput::Matrix(fm.clone()),
        h,
        &ModelInput::Matrix(q.clone()),
        r,
        x0,
        p0,
        &KalmanOptions::default(),
    )
}

/// Steps of a result in the fixtures' layout: matrices column-major (MATLAB).
fn column_major(a: &Mat) -> Vec<f64> {
    let mut out = Vec::with_capacity(a.data.len());
    for j in 0..a.cols {
        for i in 0..a.rows {
            out.push(a.data[i * a.cols + j]);
        }
    }
    out
}

/// Compare with a PATworks NumPy fixture (entries of missing channels 0 there).
fn against_fixture(
    label: &str,
    r: &KalmanResult,
    e: &Value,
    state_tol: (f64, f64),
    cov_tol: (f64, f64),
) -> f64 {
    let missing = flat(&e["Missing"]);
    let s = &r.steps;
    let m = s[0].innovation.len();
    let mut worst = 0.0f64;
    let mut close = |what: &str, a: Vec<f64>, key: &str, tol: (f64, f64)| {
        worst = worst.max(assert_close(
            &format!("{label} {what}"),
            &a,
            &flat(&e[key]),
            tol.0,
            tol.1,
        ));
    };
    close(
        "prior state",
        s.iter().flat_map(|k| k.prior_state.clone()).collect(),
        "PriorState",
        state_tol,
    );
    close(
        "state",
        s.iter().flat_map(|k| k.state.clone()).collect(),
        "State",
        state_tol,
    );
    close(
        "prior covariance",
        s.iter()
            .flat_map(|k| column_major(&k.prior_covariance))
            .collect(),
        "PriorCovariance",
        cov_tol,
    );
    close(
        "covariance",
        s.iter().flat_map(|k| column_major(&k.covariance)).collect(),
        "Covariance",
        cov_tol,
    );
    close(
        "gain",
        s.iter().flat_map(|k| column_major(&k.gain)).collect(),
        "Gain",
        cov_tol,
    );
    let innovation: Vec<f64> = s.iter().flat_map(|k| k.innovation.clone()).collect();
    let expected = flat(&e["Innovation"]);
    let s_mine: Vec<Vec<f64>> = s
        .iter()
        .map(|k| column_major(&k.innovation_covariance))
        .collect();
    let s_ref = flat(&e["InnovationCovariance"]);
    for (k, step) in s.iter().enumerate() {
        for c in 0..m {
            if missing[k * m + c] == 1.0 {
                assert!(innovation[k * m + c].is_nan());
                for d in 0..m {
                    assert!(s_mine[k][c * m + d].is_nan() && s_mine[k][d * m + c].is_nan());
                }
            } else {
                assert_close(
                    label,
                    &[innovation[k * m + c]],
                    &[expected[k * m + c]],
                    state_tol.0,
                    state_tol.1,
                );
                for d in 0..m {
                    if missing[k * m + d] == 0.0 {
                        let i = k * m * m + d * m + c;
                        assert_close(
                            label,
                            &[s_mine[k][d * m + c]],
                            &[s_ref[i]],
                            cov_tol.0,
                            cov_tol.1,
                        );
                    }
                }
            }
        }
        let observed = (0..m).any(|c| missing[k * m + c] == 0.0);
        assert_eq!(step.updated, observed);
    }
    worst
}

fn not_updated(r: &KalmanResult) -> Vec<f64> {
    r.steps
        .iter()
        .enumerate()
        .filter(|(_, s)| !s.updated)
        .map(|(k, _)| k as f64)
        .collect()
}

fn same_run(a: &KalmanResult, b: &KalmanResult) {
    assert_eq!(a.steps.len(), b.steps.len());
    for (x, y) in a.steps.iter().zip(&b.steps) {
        assert_eq!(x.prior_state, y.prior_state);
        assert_eq!(x.prior_covariance, y.prior_covariance);
        assert_eq!(x.state, y.state);
        assert_eq!(x.covariance, y.covariance);
        assert_eq!(x.gain, y.gain);
        assert_eq!(x.updated, y.updated);
        let bits = |v: &[f64]| v.iter().map(|f| f.to_bits()).collect::<Vec<_>>();
        assert_eq!(bits(&x.innovation), bits(&y.innovation));
        assert_eq!(
            bits(&x.innovation_covariance.data),
            bits(&y.innovation_covariance.data)
        );
    }
    assert_eq!(a.final_state, b.final_state);
    assert_eq!(a.final_covariance, b.final_covariance);
}

#[test]
fn kalman_filter_cases_of_kalman_filter_test() {
    let fixture = load("monitoring_patworks.json");
    let c = &fixture["kalman"];

    let case = &c["scalar"];
    let r = constant(
        &mat(&case["Z"]),
        &mat(&case["F"]),
        &mat(&case["H"]),
        &mat(&case["Q"]),
        &mat(&case["R"]),
        &[f(case, "x0")],
        &mat(&case["P0"]),
    )
    .unwrap();
    let tol = f(case, "tol");
    let s = &r.steps;
    let get =
        |g: &dyn Fn(&patworks_core::kalman::KalmanStep) -> f64| s.iter().map(g).collect::<Vec<_>>();
    assert_close(
        "prior",
        &get(&|k| k.prior_state[0]),
        &flat(&case["priorState"]),
        tol,
        0.0,
    );
    assert_close(
        "prior P",
        &get(&|k| k.prior_covariance.data[0]),
        &flat(&case["priorCovariance"]),
        tol,
        0.0,
    );
    assert_close(
        "innovation",
        &get(&|k| k.innovation[0]),
        &flat(&case["innovation"]),
        tol,
        0.0,
    );
    assert_close(
        "S",
        &get(&|k| k.innovation_covariance.data[0]),
        &flat(&case["innovationCovariance"]),
        tol,
        0.0,
    );
    assert_close(
        "gain",
        &get(&|k| k.gain.data[0]),
        &flat(&case["gain"]),
        tol,
        0.0,
    );
    assert_close(
        "state",
        &get(&|k| k.state[0]),
        &flat(&case["state"]),
        tol,
        0.0,
    );
    assert_close(
        "P",
        &get(&|k| k.covariance.data[0]),
        &flat(&case["covariance"]),
        tol,
        0.0,
    );
    assert_eq!(
        s.iter().map(|k| k.updated).collect::<Vec<_>>(),
        bools(&case["updated"])
    );
    assert_close(
        "final",
        &[r.final_state[0], r.final_covariance.data[0]],
        &[2.0, 2.0],
        tol,
        0.0,
    );

    // PATworks' NumPy fixture: constant velocity with missing channels.
    let reference = &c["reference"];
    let missing = flat(&reference["Missing"]);
    let mut z = matrix(&reference["Z"]);
    for (v, miss) in z.data.iter_mut().zip(&missing) {
        if *miss == 1.0 {
            *v = f64::NAN;
        }
    }
    let (fm, h, q, rm, p0) = (
        matrix(&reference["F"]),
        matrix(&reference["H"]),
        matrix(&reference["Q"]),
        matrix(&reference["R"]),
        matrix(&reference["P0"]),
    );
    let x0 = flat(&reference["x0"]);
    let case = &c["fixedReference"];
    let (st, ct) = (flat(&case["stateTol"]), flat(&case["covarianceTol"]));
    let whole = constant(&z, &fm, &h, &q, &rm, &x0, &p0).unwrap();
    let worst = against_fixture("fixed", &whole, reference, (st[0], st[1]), (ct[0], ct[1]));
    assert_eq!(not_updated(&whole), flat(&case["notUpdated0Based"]));
    assert_close(
        "pinned",
        &whole.final_state,
        &flat(&case["pinnedFinal"]),
        f(case, "pinnedTol"),
        0.0,
    );
    println!("Kalman (PATworks NumPy fixture): worst {worst:e}");
    // missingRowOnlyPredicts
    for k in [4, 17, 18] {
        let s = &whole.steps[k];
        assert_eq!(s.state, s.prior_state);
        assert_eq!(s.covariance, s.prior_covariance);
        assert!(s.gain.data.iter().all(|g| *g == 0.0));
    }
    // laterObservationsDoNotChangeEarlierOutputs
    let mut changed = z.clone();
    for i in 12..changed.rows {
        for v in changed.row_mut(i) {
            *v = 100.0 + 3.0 * *v;
        }
    }
    changed.row_mut(19).fill(f64::NAN);
    let other = constant(&changed, &fm, &h, &q, &rm, &x0, &p0).unwrap();
    for k in 0..12 {
        assert_eq!(other.steps[k].state, whole.steps[k].state);
        assert_eq!(other.steps[k].covariance, whole.steps[k].covariance);
        assert_eq!(other.steps[k].gain, whole.steps[k].gain);
    }
    assert_ne!(other.steps[12].state, whole.steps[12].state);
    // restartFromFinalStateEqualsOneRun: three parts, then one row at a time.
    let part = |rows: std::ops::Range<usize>, x0: &[f64], p0: &Mat| {
        constant(
            &z.select_rows(&rows.collect::<Vec<_>>()),
            &fm,
            &h,
            &q,
            &rm,
            x0,
            p0,
        )
        .unwrap()
    };
    let first = part(0..5, &x0, &p0);
    let second = part(5..11, &first.final_state, &first.final_covariance);
    let third = part(11..z.rows, &second.final_state, &second.final_covariance);
    let mut joined = first.clone();
    joined.steps.extend(second.steps.clone());
    joined.steps.extend(third.steps.clone());
    joined.final_state = third.final_state.clone();
    joined.final_covariance = third.final_covariance.clone();
    same_run(&joined, &whole);
    let mut filter = KalmanFilter::new(&h, &rm, &x0, &p0, 1e-10).unwrap();
    let qc = patworks_core::kalman::checked_covariance(&q, "Q", 1e-10).unwrap();
    for k in 0..z.rows {
        let step = filter.step(z.row(k), &fm, &qc).unwrap();
        assert_eq!(step.state, whole.steps[k].state);
        assert_eq!(step.covariance, whole.steps[k].covariance);
    }
    assert_eq!(filter.state, whole.final_state);
    assert_eq!(filter.covariance, whole.final_covariance);

    // partiallyMissingRowUsesObservedChannelsOnly
    let case = &c["partial"];
    let (fp, hp, qp, rp, pp) = (
        mat(&case["F"]),
        mat(&case["H"]),
        mat(&case["Q"]),
        mat(&case["R"]),
        mat(&case["P0"]),
    );
    let xp = flat(&case["x0"]);
    let tol = f(case, "tol");
    for (z, channel) in [
        ([f(case, "first"), f64::NAN], 0usize),
        ([f64::NAN, f(case, "second")], 1),
    ] {
        let both = constant(&m(1, 2, &z), &fp, &hp, &qp, &rp, &xp, &pp).unwrap();
        let h1 = m(1, 2, hp.row(channel));
        let r1 = m(1, 1, &[rp.get(channel, channel)]);
        let one = constant(&m(1, 1, &[z[channel]]), &fp, &h1, &qp, &r1, &xp, &pp).unwrap();
        assert_close("state", &both.steps[0].state, &one.steps[0].state, tol, 0.0);
        assert_close(
            "P",
            &both.steps[0].covariance.data,
            &one.steps[0].covariance.data,
            tol,
            0.0,
        );
        let gain: Vec<f64> = (0..2).map(|i| both.steps[0].gain.get(i, channel)).collect();
        assert_close("gain", &gain, &one.steps[0].gain.data, tol, 0.0);
        let other: Vec<f64> = (0..2)
            .map(|i| both.steps[0].gain.get(i, 1 - channel))
            .collect();
        assert_eq!(other, vec![0.0, 0.0]);
        assert_close(
            "e",
            &[both.steps[0].innovation[channel]],
            &one.steps[0].innovation,
            tol,
            0.0,
        );
        assert!(both.steps[0].innovation[1 - channel].is_nan());
        assert!(both.steps[0].updated);
    }

    // emptyObservationsReturnTheInitialState
    let case = &c["empty"];
    let r = constant(
        &Mat::zeros(0, 2),
        &mat(&case["F"]),
        &mat(&case["H"]),
        &mat(&case["Q"]),
        &mat(&case["R"]),
        &flat(&case["x0"]),
        &mat(&case["P0"]),
    )
    .unwrap();
    assert!(r.steps.is_empty());
    assert_eq!(r.final_state, flat(&case["x0"]));
    assert_eq!(r.final_covariance.data, flat(&case["P0"]));

    // longRunStaysSymmetricPositiveSemidefinite
    let case = &c["longRun"];
    let t = n(case, "T");
    let mut zl = Mat::zeros(t, 2);
    for k in 1..=t {
        let kf = k as f64;
        let row = zl.row_mut(k - 1);
        row[0] = (kf / 50.0).sin() + 1e-3 * (3.1 * kf).sin();
        row[1] = (kf / 7.0).cos() + 2.0 * (1.7 * kf).sin();
        if k % 37 == 0 {
            row.fill(f64::NAN);
        }
        if k % 11 == 0 {
            row[1] = f64::NAN;
        }
    }
    let mut p0 = Mat::zeros(3, 3);
    for i in 0..3 {
        p0.data[i * 4] = f(case, "P0scale");
    }
    let r = constant(
        &zl,
        &mat(&case["F"]),
        &mat(&case["H"]),
        &mat(&case["Q"]),
        &mat(&case["R"]),
        &[0.0; 3],
        &p0,
    )
    .unwrap();
    let mut worst = f64::INFINITY;
    for s in &r.steps {
        for (a, b) in [(&s.covariance, 3), (&s.prior_covariance, 3)] {
            for i in 0..b {
                for j in 0..b {
                    assert_eq!(a.data[i * b + j], a.data[j * b + i], "symmetric");
                }
            }
        }
        let l = symmetric_eigenvalues(&s.covariance);
        let (lo, hi) = l.iter().fold((f64::INFINITY, 0.0f64), |(lo, hi), v| {
            (lo.min(*v), hi.max(*v))
        });
        worst = worst.min(lo / hi);
    }
    assert!(worst >= f(case, "worstAbove"), "{worst}");
    assert!(r
        .steps
        .iter()
        .all(|s| s.state.iter().all(|v| v.is_finite())));
    let period = n(case, "period");
    assert_close(
        "settled",
        &r.steps[t - 1].covariance.data,
        &r.steps[t - 1 - period].covariance.data,
        f(case, "settleAbsTol"),
        f(case, "settleRelTol"),
    );

    // covarianceWithinToleranceIsSymmetrised
    let case = &c["tolerance"];
    let run = |tolerance: f64| {
        kalman_filter(
            &Mat::zeros(0, 1),
            &ModelInput::Matrix(mat(&case["F"])),
            &mat(&case["H"]),
            &ModelInput::Matrix(mat(&case["Q"])),
            &mat(&case["R"]),
            &flat(&case["x0"]),
            &mat(&case["P0"]),
            &KalmanOptions {
                tolerance,
                ..Default::default()
            },
        )
    };
    let r = run(1e-10).unwrap();
    assert_eq!(r.final_covariance.data[1], r.final_covariance.data[2]);
    assert_eq!(
        run(f(case, "strict")).unwrap_err().id,
        case["id"].as_str().unwrap()
    );

    // dimensionErrors and covarianceErrors
    let case = &c["dimensions"];
    for e in case["cases"].as_array().unwrap() {
        let err = constant(
            &mat(&e["Z"]),
            &mat(&e["F"]),
            &mat(&e["H"]),
            &mat(&e["Q"]),
            &mat(&e["R"]),
            &flat(&e["x0"]),
            &mat(&e["P0"]),
        )
        .unwrap_err();
        assert_eq!(err.id, case["id"].as_str().unwrap(), "{e}");
    }
    let case = &c["covariances"];
    let eye = m(2, 2, &[1.0, 0.0, 0.0, 1.0]);
    for e in case["cases"].as_array().unwrap() {
        let err = constant(
            &m(2, 1, &[1.0, 2.0]),
            &eye,
            &m(1, 2, &[1.0, 0.0]),
            &mat(&e["Q"]),
            &mat(&e["R"]),
            &[0.0, 0.0],
            &mat(&e["P0"]),
        )
        .unwrap_err();
        assert_eq!(err.id, case["id"].as_str().unwrap(), "{e}");
    }
    // observationAndInputErrors
    let case = &c["inputs"];
    let one = m(1, 1, &[1.0]);
    let err = constant(
        &m(2, 1, &[1.0, f64::INFINITY]),
        &one,
        &one,
        &one,
        &one,
        &[0.0],
        &one,
    )
    .unwrap_err();
    assert_eq!(err.id, case["observations"].as_str().unwrap());
    let err = constant(
        &m(2, 1, &[1.0, 2.0]),
        &m(1, 1, &[f64::NAN]),
        &one,
        &one,
        &one,
        &[0.0],
        &one,
    )
    .unwrap_err();
    assert_eq!(err.id, case["finite"].as_str().unwrap());
    let err = kalman_filter(
        &m(2, 1, &[1.0, 2.0]),
        &ModelInput::Matrix(one.clone()),
        &one,
        &ModelInput::Matrix(one.clone()),
        &one,
        &[0.0],
        &one,
        &KalmanOptions {
            tolerance: 0.0,
            ..Default::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.id, case["positive"].as_str().unwrap());
    // singularInnovationCovarianceIsAnError
    let case = &c["singular"];
    let id = case["id"].as_str().unwrap();
    let zero = m(1, 1, &[0.0]);
    assert_eq!(
        constant(&one, &one, &one, &zero, &zero, &[0.0], &zero)
            .unwrap_err()
            .id,
        id
    );
    let twice = m(2, 1, &[1.0, 1.0]);
    assert_eq!(
        constant(
            &m(1, 2, &[1.0, 1.0]),
            &one,
            &twice,
            &one,
            &Mat::zeros(2, 2),
            &[0.0],
            &one
        )
        .unwrap_err()
        .id,
        id
    );
    let r = constant(
        &m(1, 2, &[1.0, f64::NAN]),
        &one,
        &twice,
        &one,
        &Mat::zeros(2, 2),
        &[0.0],
        &one,
    )
    .unwrap();
    assert_close("state", &r.steps[0].state, &[1.0], f(case, "tol"), 0.0);
    assert_close("P", &r.final_covariance.data, &[0.0], f(case, "tol"), 0.0);
    // overflowIsAnError
    let case = &c["overflow"];
    let err = constant(
        &m(3, 1, &[f64::NAN; 3]),
        &m(1, 1, &[f(case, "F")]),
        &one,
        &one,
        &one,
        &[1.0],
        &one,
    )
    .unwrap_err();
    assert_eq!(err.id, case["id"].as_str().unwrap());
}

#[allow(clippy::too_many_arguments)]
fn timed(
    z: &Mat,
    model: KalmanModel,
    h: &Mat,
    r: &Mat,
    x0: &[f64],
    p0: &Mat,
    times: &[f64],
    t0: f64,
) -> patworks_core::Result<KalmanResult> {
    let fun_f = |dt: f64| model.transition(dt);
    let fun_q = |dt: f64| model.process_noise(dt);
    kalman_filter(
        z,
        &ModelInput::Function(&fun_f),
        h,
        &ModelInput::Function(&fun_q),
        r,
        x0,
        p0,
        &KalmanOptions {
            times: Some(times),
            initial_time: Some(t0),
            ..Default::default()
        },
    )
}

#[test]
fn kalman_filter_on_irregular_times_and_kalman_model() {
    let fixture = load("monitoring_patworks.json");
    let c = &fixture["kalman"];
    for name in ["RandomWalk", "ConstantVelocity"] {
        let e = &c["irregular"][name];
        let key = if name == "RandomWalk" {
            "randomWalk"
        } else {
            "constantVelocity"
        };
        let case = &c[key];
        let missing = flat(&e["Missing"]);
        let mut z = matrix(&e["Z"]);
        for (v, miss) in z.data.iter_mut().zip(&missing) {
            if *miss == 1.0 {
                *v = f64::NAN;
            }
        }
        let model = KalmanModel::new(key, f(e, "q")).unwrap();
        let times = flat(&e["Times"]);
        let r = timed(
            &z,
            model,
            &mat(&e["H"]),
            &mat(&e["R"]),
            &flat(&e["x0"]),
            &mat(&e["P0"]),
            &times,
            f(e, "InitialTime"),
        )
        .unwrap();
        let tol = (f(case, "absTol"), f(case, "relTol"));
        let worst = against_fixture(name, &r, e, tol, tol);
        println!("Kalman {name} (PATworks irregular fixture): worst {worst:e}");
        assert_eq!(not_updated(&r), flat(&case["notUpdated0Based"]));
        assert_close(
            "final",
            &r.final_state,
            &flat(&case["finalState"]),
            0.0,
            f(case, "relTol"),
        );
        assert_close(
            "final P",
            &r.final_covariance.data,
            &flat(&case["finalCovariance"]),
            0.0,
            f(case, "relTol"),
        );
        assert_eq!(r.final_time, Some(f(case, "finalTime")));
        if key == "randomWalk" {
            let g = n(case, "gapRow0Based");
            let gained = r.steps[g].prior_covariance.data[0] - r.steps[g - 1].covariance.data[0];
            assert_close(
                "gap",
                &[gained],
                &[6.0 * f(e, "q")],
                0.0,
                f(case, "gapRelTol"),
            );
        }
        // restartWithTimesEqualsOneRun (three parts; then an empty one).
        if key == "constantVelocity" {
            let (h, rr) = (mat(&e["H"]), mat(&e["R"]));
            let part = |rows: std::ops::Range<usize>, x0: &[f64], p0: &Mat, t0: f64| {
                let idx: Vec<usize> = rows.clone().collect();
                timed(
                    &z.select_rows(&idx),
                    model,
                    &h,
                    &rr,
                    x0,
                    p0,
                    &times[rows],
                    t0,
                )
                .unwrap()
            };
            let first = part(0..6, &flat(&e["x0"]), &mat(&e["P0"]), f(e, "InitialTime"));
            assert_eq!(first.final_time, Some(times[5]));
            let second = part(
                6..12,
                &first.final_state,
                &first.final_covariance,
                first.final_time.unwrap(),
            );
            let third = part(
                12..z.rows,
                &second.final_state,
                &second.final_covariance,
                second.final_time.unwrap(),
            );
            let mut joined = first.clone();
            joined.steps.extend(second.steps.clone());
            joined.steps.extend(third.steps.clone());
            joined.final_state = third.final_state.clone();
            joined.final_covariance = third.final_covariance.clone();
            same_run(&joined, &r);
            let none = timed(
                &Mat::zeros(0, 2),
                model,
                &h,
                &rr,
                &r.final_state,
                &r.final_covariance,
                &[],
                r.final_time.unwrap(),
            )
            .unwrap();
            assert_eq!(none.final_state, r.final_state);
            assert_eq!(none.final_time, r.final_time);
        }
    }

    // equallySpacedTimesEqualConstantMatrices
    let reference = &c["reference"];
    let missing = flat(&reference["Missing"]);
    let mut z = matrix(&reference["Z"]);
    for (v, miss) in z.data.iter_mut().zip(&missing) {
        if *miss == 1.0 {
            *v = f64::NAN;
        }
    }
    let case = &c["equallySpaced"];
    let q = f(case, "q");
    let fixed_q = m(2, 2, &[q / 3.0, q / 2.0, q / 2.0, q]);
    let (h, r, x0, p0) = (
        matrix(&reference["H"]),
        matrix(&reference["R"]),
        flat(&reference["x0"]),
        matrix(&reference["P0"]),
    );
    let fixed = constant(
        &z,
        &m(2, 2, &[1.0, 1.0, 0.0, 1.0]),
        &h,
        &fixed_q,
        &r,
        &x0,
        &p0,
    )
    .unwrap();
    let times: Vec<f64> = (1..=z.rows).map(|t| t as f64).collect();
    let model = KalmanModel::new("constantVelocity", q).unwrap();
    // MATLAB's 0.05*[1/3 1/2; 1/2 1] and q*[dt^3/3 ...] agree bit for bit at dt = 1.
    assert_eq!(model.process_noise(1.0), fixed_q);
    let run = timed(&z, model, &h, &r, &x0, &p0, &times, 0.0).unwrap();
    same_run(&run, &fixed);
    assert_eq!(run.final_time, Some(z.rows as f64));
    let mut zw = Mat::new(30, 1, (1..=30).map(|k| (k as f64 / 3.0).sin()).collect()).unwrap();
    for k in 11..14 {
        zw.data[k] = f64::NAN;
    }
    let walk_q = f(case, "walkQ");
    let one = m(1, 1, &[1.0]);
    let r1 = m(1, 1, &[f(case, "walkR")]);
    let p1 = m(1, 1, &[f(case, "walkP0")]);
    let times: Vec<f64> = (1..=30).map(|t| t as f64 + 100.0).collect();
    let walk = timed(
        &zw,
        KalmanModel::new("randomWalk", walk_q).unwrap(),
        &one,
        &r1,
        &[f(case, "walkX0")],
        &p1,
        &times,
        100.0,
    )
    .unwrap();
    same_run(
        &walk,
        &constant(
            &zw,
            &one,
            &one,
            &m(1, 1, &[walk_q]),
            &r1,
            &[f(case, "walkX0")],
            &p1,
        )
        .unwrap(),
    );

    // kalmanModelMatchesClosedForms
    let case = &c["model"];
    let model = KalmanModel::new("constantVelocity", f(case, "q")).unwrap();
    let dt = f(case, "dt");
    assert_eq!(model.transition(dt).data, flat(&case["F"]));
    assert_close(
        "Q(0.5)",
        &model.process_noise(dt).data,
        &flat(&case["Q"]),
        0.0,
        1e-15,
    );
    let (a, b) = (f(case, "a"), f(case, "b"));
    let mul = |x: &Mat, y: &Mat| {
        let mut out = Mat::zeros(x.rows, y.cols);
        for i in 0..x.rows {
            for k in 0..x.cols {
                for j in 0..y.cols {
                    out.data[i * y.cols + j] += x.get(i, k) * y.get(k, j);
                }
            }
        }
        out
    };
    assert_eq!(
        mul(&model.transition(b), &model.transition(a)),
        model.transition(a + b)
    );
    let fb = model.transition(b);
    let ft = m(2, 2, &[fb.data[0], fb.data[2], fb.data[1], fb.data[3]]);
    let mut composed = mul(&mul(&fb, &model.process_noise(a)), &ft);
    for (x, y) in composed.data.iter_mut().zip(&model.process_noise(b).data) {
        *x += y;
    }
    assert_close(
        "Q(a+b)",
        &composed.data,
        &model.process_noise(a + b).data,
        0.0,
        1e-14,
    );
    let walk = KalmanModel::new("randomWalk", f(case, "q")).unwrap();
    assert_eq!(walk.transition(dt).data, vec![1.0]);
    assert_eq!(walk.process_noise(dt).data, vec![f(case, "walkQ")]);
    assert_close(
        "additive",
        &[walk.process_noise(a).data[0] + walk.process_noise(b).data[0]],
        &walk.process_noise(a + b).data,
        0.0,
        1e-15,
    );

    // timeErrors
    let case = &c["timeErrors"];
    let walk = KalmanModel::new("randomWalk", f(case, "q")).unwrap();
    let z = mat(&case["Z"]);
    let fun_f = |dt: f64| walk.transition(dt);
    let fun_q = |dt: f64| walk.process_noise(dt);
    let one = m(1, 1, &[1.0]);
    for e in case["cases"].as_array().unwrap() {
        let times = e.get("times").map(nums);
        let initial = e.get("initialTime").map(num);
        let (fi, qi) = match e["model"].as_str() {
            Some("handlesWithoutTimes") => {
                (ModelInput::Function(&fun_f), ModelInput::Function(&fun_q))
            }
            Some("handleQWithoutTimes") => (
                ModelInput::Matrix(one.clone()),
                ModelInput::Function(&fun_q),
            ),
            Some("constantWithTimes") | Some("constantWithInitialTime") => (
                ModelInput::Matrix(one.clone()),
                ModelInput::Matrix(m(1, 1, &[0.1])),
            ),
            _ => (ModelInput::Function(&fun_f), ModelInput::Function(&fun_q)),
        };
        let options = KalmanOptions {
            times: times.as_deref(),
            initial_time: initial,
            ..Default::default()
        };
        let err = kalman_filter(&z, &fi, &one, &qi, &one, &[0.0], &one, &options).unwrap_err();
        assert_eq!(err.id, e["id"].as_str().unwrap(), "{e}");
    }

    // modelFunctionErrors
    let case = &c["modelErrors"];
    let times = flat(&case["times"]);
    let options = KalmanOptions {
        times: Some(&times),
        initial_time: Some(0.0),
        ..Default::default()
    };
    let z = m(3, 1, &[1.0, 2.0, 3.0]);
    let model_id = case["model"].as_str().unwrap();
    let cov_id = case["covariance"].as_str().unwrap();
    let with = |fi: &ModelInput, qi: &ModelInput| {
        kalman_filter(&z, fi, &one, qi, &one, &[0.0], &one, &options)
    };
    let wide = |dt: f64| m(1, 2, &[1.0, dt]);
    let square = |dt: f64| m(2, 2, &[dt, 0.0, 0.0, dt]);
    let nan = |dt: f64| m(1, 1, &[f64::NAN * dt]);
    let shrinking = |dt: f64| m(1, 1, &[2.0 - dt]);
    let q01 = ModelInput::Matrix(m(1, 1, &[0.1]));
    let f1 = ModelInput::Matrix(one.clone());
    assert_eq!(
        with(&ModelInput::Function(&wide), &q01).unwrap_err().id,
        model_id
    );
    assert_eq!(
        with(&f1, &ModelInput::Function(&square)).unwrap_err().id,
        model_id
    );
    assert_eq!(
        with(&f1, &ModelInput::Function(&nan)).unwrap_err().id,
        model_id
    );
    assert_eq!(
        with(&f1, &ModelInput::Function(&shrinking)).unwrap_err().id,
        cov_id
    );
    let two = KalmanOptions {
        times: Some(&times[..2]),
        initial_time: Some(0.0),
        ..Default::default()
    };
    let r = kalman_filter(
        &m(2, 1, &[1.0, 2.0]),
        &f1,
        &one,
        &ModelInput::Function(&shrinking),
        &one,
        &[0.0],
        &one,
        &two,
    )
    .unwrap();
    let prior: Vec<f64> = r.steps.iter().map(|s| s.prior_covariance.data[0]).collect();
    assert_close(
        "prior",
        &prior,
        &flat(&case["priorCovariance"]),
        0.0,
        f(case, "relTol"),
    );
    let skew = |dt: f64| m(2, 2, &[dt, 1.0, 0.0, dt]);
    let eye = m(2, 2, &[1.0, 0.0, 0.0, 1.0]);
    let err = kalman_filter(
        &z,
        &ModelInput::Matrix(eye.clone()),
        &m(1, 2, &[1.0, 0.0]),
        &ModelInput::Function(&skew),
        &one,
        &[0.0, 0.0],
        &eye,
        &options,
    )
    .unwrap_err();
    assert_eq!(err.id, cov_id);
}

// ------------------------------------------------------- alignMeasurements

fn scans_of(v: &Value) -> Scans {
    Scans {
        run: strings(&v["run"]),
        id: strings(&v["id"]),
        time: nums(&v["time"]),
        exposure: v.get("start").map(|s| (nums(s), nums(&v["end"]))),
        excluded: v.get("excluded").map(bools),
        sequence: v.get("sequence").map(nums),
    }
}

fn samples_of(v: &Value) -> Samples {
    Samples {
        run: strings(&v["run"]),
        id: strings(&v["id"]),
        time: nums(&v["time"]),
        available: v.get("available").map(nums),
        role: v.get("role").map(strings),
        value: v.get("value").map(nums),
    }
}

fn audit_ids(r: &Alignment, scans: &Scans, sample: usize) -> Vec<String> {
    r.audit
        .iter()
        .filter(|a| a.sample == sample)
        .filter_map(|a| a.scan.map(|s| scans.id[s].clone()))
        .collect()
}

fn opts(window: f64, lag: f64) -> AlignOptions {
    AlignOptions {
        window,
        lag,
        ..Default::default()
    }
}

#[test]
fn align_measurements_cases_of_measurement_alignment_test() {
    let fixture = load("monitoring_patworks.json");
    let c = &fixture["alignment"];

    let case = &c["impulse"];
    let scans = scans_of(&case["scans"]);
    let values = mat(&case["values"]);
    let o = opts(f(case, "window"), f(case, "lag"));
    let r = align_measurements(&scans, &samples_of(&case["samples"]), Some(&values), &o).unwrap();
    assert_eq!(r.corrected_time, flat(&case["correctedTime"]));
    assert_eq!(r.window_start, flat(&case["windowStart"]));
    assert_eq!(r.window_end, flat(&case["windowEnd"]));
    assert_eq!(
        r.num_scans.iter().map(|v| *v as f64).collect::<Vec<_>>(),
        flat(&case["numScans"])
    );
    assert_eq!(r.status, vec!["matched"; 3]);
    assert_eq!(r.reason, vec![""; 3]);
    assert!(r.adequate.iter().all(|a| *a) && r.coverage.iter().all(|c| c.is_nan()));
    assert_close(
        "averaged",
        &r.averaged.as_ref().unwrap().data,
        &flat(&case["averaged"]),
        f(case, "averagedTol"),
        0.0,
    );
    assert_eq!(audit_ids(&r, &scans, 1), strings(&case["at100"]));
    assert!(r
        .audit
        .iter()
        .filter(|a| a.sample == 1)
        .all(|a| a.weight == f(case, "at100Weight") && a.note == "contributes"));
    for i in 0..3 {
        let total: f64 = r.weights.iter().filter(|w| w.0 == i).map(|w| w.2).sum();
        assert_close("sum", &[total], &[1.0], f(case, "sumTol"), 0.0);
    }
    let sweep = flat(&case["sweep"]);
    let many = Samples {
        run: vec!["r".into(); sweep.len()],
        id: sweep.iter().map(|t| format!("t{t}")).collect(),
        time: sweep.clone(),
        ..Default::default()
    };
    let r = align_measurements(&scans, &many, Some(&values), &o).unwrap();
    let positive: Vec<f64> = sweep
        .iter()
        .zip(&r.averaged.unwrap().data)
        .filter(|(_, a)| **a > 0.0)
        .map(|(t, _)| *t)
        .collect();
    assert_eq!(positive, flat(&case["sweepPositive"]));

    let case = &c["irregular"];
    let scans = scans_of(&case["scans"]);
    let r = align_measurements(
        &scans,
        &samples_of(&case["samples"]),
        Some(&mat(&case["values"])),
        &opts(f(case, "window"), 0.0),
    )
    .unwrap();
    assert_eq!(audit_ids(&r, &scans, 0), strings(&case["first"]));
    assert_eq!(audit_ids(&r, &scans, 1), strings(&case["second"]));
    assert_close(
        "averaged",
        &r.averaged.unwrap().data,
        &flat(&case["averaged"]),
        f(case, "tol"),
        0.0,
    );
    // Numeric minutes: the same scans (lag 1, window 4, in minutes).
    let mut minutes = samples_of(&case["samples"]);
    minutes.time = flat(&case["minutesSamples"]);
    let r = align_measurements(
        &scans,
        &minutes,
        None,
        &opts(f(case, "window"), f(case, "minutesLag")),
    )
    .unwrap();
    assert_eq!(audit_ids(&r, &scans, 0), strings(&case["first"]));

    let case = &c["clockErrors"];
    let w = opts(f(case, "window"), 0.0);
    let sample = samples_of(&case["sample"]);
    let id = |s: &Value, a: &Samples| {
        align_measurements(&scans_of(s), a, None, &w)
            .unwrap_err()
            .id
    };
    assert_eq!(
        id(&case["duplicate"], &sample),
        "patworks:monitoring:AlignDuplicateTime"
    );
    let two = scans_of(&case["twoRuns"]);
    let r = align_measurements(&two, &samples_of(&case["sample5"]), None, &w).unwrap();
    assert_eq!(audit_ids(&r, &two, 0), vec!["x"]);
    assert_eq!(
        id(&case["reversed"], &sample),
        "patworks:monitoring:AlignReversedClock"
    );
    let mut unordered = scans_of(&case["reversed"]);
    unordered.sequence = None;
    let r = align_measurements(&unordered, &samples_of(&case["sample5"]), None, &w).unwrap();
    assert_eq!(audit_ids(&r, &unordered, 0), vec!["z"]);
    assert_eq!(id(&case["gap"], &sample), "patworks:monitoring:AlignClock");
    assert_eq!(id(&case["sameId"], &sample), "patworks:monitoring:AlignID");
    assert_eq!(
        id(&case["backwards"], &sample),
        "patworks:monitoring:AlignExposure"
    );

    let case = &c["exposures"];
    let scans = scans_of(&case["scans"]);
    let samples = samples_of(&case["samples"]);
    let values = mat(&case["values"]);
    let mut o = opts(f(case, "window"), f(case, "lag"));
    o.aggregation = Aggregation::Overlap;
    let r = align_measurements(&scans, &samples, Some(&values), &o).unwrap();
    assert_eq!(audit_ids(&r, &scans, 0), strings(&case["ids"]));
    assert_eq!(
        r.audit.iter().map(|a| a.overlap).collect::<Vec<_>>(),
        flat(&case["overlap"])
    );
    let weights: Vec<f64> = r.audit.iter().map(|a| a.weight).collect();
    assert_close(
        "overlap weights",
        &weights,
        &flat(&case["overlapWeight"]),
        f(case, "weightTol"),
        0.0,
    );
    assert_close(
        "coverage",
        &r.coverage,
        &[f(case, "coverage")],
        f(case, "coverageTol"),
        0.0,
    );
    assert_close(
        "averaged",
        &r.averaged.unwrap().data,
        &[f(case, "overlapAveraged")],
        f(case, "averagedTol"),
        0.0,
    );
    o.aggregation = Aggregation::Mean;
    let r = align_measurements(&scans, &samples, Some(&values), &o).unwrap();
    assert_eq!(audit_ids(&r, &scans, 0), strings(&case["ids"]));
    assert_close(
        "equal weights",
        &r.audit.iter().map(|a| a.weight).collect::<Vec<_>>(),
        &[1.0 / 3.0; 3],
        1e-15,
        0.0,
    );
    assert_close(
        "averaged",
        &r.averaged.unwrap().data,
        &[f(case, "meanAveraged")],
        f(case, "averagedTol"),
        0.0,
    );
    assert_close(
        "coverage",
        &r.coverage,
        &[f(case, "coverage")],
        f(case, "coverageTol"),
        0.0,
    );
    o.min_coverage = f(case, "minCoverage");
    let r = align_measurements(&scans, &samples, None, &o).unwrap();
    assert!(!r.adequate[0]);
    assert_eq!(r.status, vec!["inadequate support"]);
    assert_eq!(r.reason, vec![case["reason"].as_str().unwrap()]);
    assert_eq!(r.num_scans, vec![3]);

    let case = &c["gaps"];
    let scans = scans_of(&case["scans"]);
    let mut o = opts(f(case, "window"), 0.0);
    o.min_scans = n(case, "minScans");
    let r = align_measurements(&scans, &samples_of(&case["samples"]), None, &o).unwrap();
    assert_eq!(r.status, strings(&case["status"]));
    assert_eq!(r.reason, strings(&case["reason"]));
    assert_eq!(
        r.num_scans.iter().map(|v| *v as f64).collect::<Vec<_>>(),
        flat(&case["numScans"])
    );
    assert_eq!(r.adequate, bools(&case["adequate"]));
    let ok: Vec<_> = r.audit.iter().filter(|a| a.sample == 5).collect();
    assert_eq!(ok.len(), n(case, "okAudit"));
    let excluded: Vec<_> = ok.iter().filter(|a| !a.included).collect();
    assert_eq!(excluded.len(), 1);
    assert_eq!(
        scans.id[excluded[0].scan.unwrap()],
        case["okExcluded"].as_str().unwrap()
    );
    assert_eq!(
        (excluded[0].note.as_str(), excluded[0].weight),
        ("excluded scan", 0.0)
    );
    let w: Vec<f64> = ok.iter().filter(|a| a.included).map(|a| a.weight).collect();
    assert_close(
        "1/9",
        &w,
        &[f(case, "okWeight"); 9],
        f(case, "weightTol"),
        0.0,
    );
    let gap: Vec<_> = r.audit.iter().filter(|a| a.sample == 0).collect();
    assert_eq!(gap.len(), 1);
    assert!(gap[0].scan.is_none() && !gap[0].included && gap[0].weight.is_nan());
    assert_eq!(gap[0].note, "no scans in window (gap)");
    assert_eq!(r.weights.iter().filter(|w| w.0 == 5).count(), 9);
    assert!(r.weights.iter().all(|w| ![0, 2, 3, 6, 7].contains(&w.0)));

    let case = &c["causal"];
    let scans = scans_of(&case["scans"]);
    let samples = samples_of(&case["samples"]);
    let when = flat(&case["when"]);
    let mut o = opts(f(case, "window"), 0.0);
    o.causal = true;
    o.prediction_times = Some((vec!["r".into(); when.len()], when.clone()));
    let r = align_measurements(&scans, &samples, None, &o).unwrap();
    assert_close(
        "usable",
        r.usable_from.as_ref().unwrap(),
        &flat(&case["usableFrom"]),
        0.0,
        0.0,
    );
    assert_eq!(
        r.update_status.clone().unwrap(),
        strings(&case["updateStatus"])
    );
    let v = r.availability.clone().unwrap();
    let ids = |rows: &[usize]| {
        rows.iter()
            .map(|i| samples.id[*i].clone())
            .collect::<Vec<_>>()
    };
    for (k, a) in v.iter().enumerate() {
        assert_eq!(ids(&a.available), strings(&case["available"][k]));
        assert_eq!(ids(&a.pending), strings(&case["pending"][k]));
        assert_eq!(
            a.latest.map(|i| samples.id[i].clone()),
            case["latest"][k].as_str().map(String::from)
        );
        assert!(a.scan.is_none());
    }
    assert_close(
        "latest value",
        &v.iter().map(|a| a.latest_value).collect::<Vec<_>>(),
        &flat(&case["latestValue"]),
        0.0,
        0.0,
    );
    let far = &case["far"];
    let mut more = samples.clone();
    more.run.push(far["run"].as_str().unwrap().into());
    more.id.push(far["id"].as_str().unwrap().into());
    more.time.push(f(far, "time"));
    more.available.as_mut().unwrap().push(f(far, "available"));
    more.role
        .as_mut()
        .unwrap()
        .push(far["role"].as_str().unwrap().into());
    more.value.as_mut().unwrap().push(f(far, "value"));
    let r = align_measurements(&scans, &more, None, &o).unwrap();
    assert_eq!(r.update_status.unwrap()[4], "unmatched");
    let pending: Vec<f64> = r
        .availability
        .unwrap()
        .iter()
        .map(|a| a.pending.len() as f64)
        .collect();
    assert_eq!(pending, flat(&case["numPending"]));
    o.prediction_times = None;
    let d = align_measurements(&scans, &samples, None, &o)
        .unwrap()
        .availability
        .unwrap();
    assert_eq!(d.len(), n(case, "everyScanRows"));
    assert_eq!(
        vec![
            scans.id[d[0].scan.unwrap()].clone(),
            scans.id[d[1].scan.unwrap()].clone()
        ],
        strings(&case["firstScans"])
    );
    let at = |t: f64| d.iter().find(|a| a.time == t).unwrap().available.len() as f64;
    assert_eq!((at(180.0), at(190.0)), (f(case, "at180"), f(case, "at190")));
    let down = &case["downstream"];
    let mut o2 = opts(f(case, "window"), f(down, "lag"));
    o2.causal = true;
    let b = align_measurements(&scans, &samples_of(&down["sample"]), None, &o2).unwrap();
    assert_eq!(b.corrected_time, vec![f(down, "correctedTime")]);
    assert_eq!(b.usable_from.unwrap(), vec![f(down, "usableFrom")]);
    let by = b.availability.unwrap();
    let at = |t: f64| by.iter().find(|a| a.time == t).unwrap().available.len() as f64;
    assert_eq!((at(130.0), at(140.0)), (f(down, "at130"), f(down, "at140")));

    let case = &c["future"];
    let scans = scans_of(&case["scans"]);
    let before_samples = samples_of(&case["samples"]);
    let scan_values = Mat::new(scans.time.len(), 1, scans.time.clone()).unwrap();
    let mut o = opts(f(case, "window"), 0.0);
    o.causal = true;
    let before = align_measurements(&scans, &before_samples, Some(&scan_values), &o).unwrap();
    let cutoff = f(case, "cutoff");
    let mut changed = before_samples.clone();
    for i in 0..changed.time.len() {
        if changed.time[i] > cutoff {
            changed.value.as_mut().unwrap()[i] *= -7.0;
            changed.time[i] += 5.0;
            changed.available.as_mut().unwrap()[i] += 50.0;
        }
    }
    let extra = &case["extra"];
    changed.run.push("r".into());
    changed.id.push(extra["id"].as_str().unwrap().into());
    changed.time.push(f(extra, "time"));
    changed
        .available
        .as_mut()
        .unwrap()
        .push(f(extra, "available"));
    changed.value.as_mut().unwrap().push(f(extra, "value"));
    let after = align_measurements(&scans, &changed, Some(&scan_values), &o).unwrap();
    let a1 = before.availability.unwrap();
    let a2 = after.availability.unwrap();
    let early: Vec<usize> = (0..a1.len()).filter(|&k| a1[k].time <= cutoff).collect();
    assert_eq!(early.len(), n(case, "early"));
    for &k in &early {
        let named = |a: &patworks_core::align::Availability, s: &Samples| {
            (
                a.available
                    .iter()
                    .map(|i| s.id[*i].clone())
                    .collect::<Vec<_>>(),
                a.pending
                    .iter()
                    .map(|i| s.id[*i].clone())
                    .collect::<Vec<_>>(),
                a.latest_value.to_bits(),
            )
        };
        assert_eq!(named(&a1[k], &before_samples), named(&a2[k], &changed));
    }
    for i in (0..before_samples.time.len()).filter(|&i| before_samples.time[i] <= cutoff) {
        assert_eq!(before.status[i], after.status[i]);
        assert_eq!(
            before.usable_from.as_ref().unwrap()[i],
            after.usable_from.as_ref().unwrap()[i]
        );
        assert_eq!(
            before.averaged.as_ref().unwrap().row(i),
            after.averaged.as_ref().unwrap().row(i)
        );
    }
    let last = a1.iter().find(|a| a.time == cutoff).unwrap();
    assert_eq!(last.latest_value, 1.0);

    let case = &c["runs"];
    let scans = scans_of(&case["scans"]);
    let r = align_measurements(
        &scans,
        &samples_of(&case["samples"]),
        Some(&mat(&case["values"])),
        &opts(f(case, "window"), 0.0),
    )
    .unwrap();
    assert_eq!(audit_ids(&r, &scans, 0), strings(&case["A"]));
    assert_eq!(audit_ids(&r, &scans, 1), strings(&case["B"]));
    assert_close(
        "averaged",
        &r.averaged.unwrap().data,
        &flat(&case["averaged"]),
        f(case, "tol"),
        0.0,
    );
    assert_eq!(r.reason[2], case["reason3"].as_str().unwrap());

    let case = &c["permutation"];
    let scans = scans_of(&case["scans"]);
    let samples = samples_of(&case["samples"]);
    let values = mat(&case["values"]);
    let mut o = opts(f(case, "window"), f(case, "lag"));
    o.aggregation = Aggregation::Overlap;
    o.min_scans = n(case, "minScans");
    let r = align_measurements(&scans, &samples, Some(&values), &o).unwrap();
    let cp: Vec<usize> = flat(&case["scanPermutation0Based"])
        .iter()
        .map(|v| *v as usize)
        .collect();
    let sp: Vec<usize> = flat(&case["samplePermutation0Based"])
        .iter()
        .map(|v| *v as usize)
        .collect();
    let pick = |v: &[String], k: &[usize]| k.iter().map(|i| v[*i].clone()).collect::<Vec<_>>();
    let pickf = |v: &[f64], k: &[usize]| k.iter().map(|i| v[*i]).collect::<Vec<_>>();
    let ps = Scans {
        run: pick(&scans.run, &cp),
        id: pick(&scans.id, &cp),
        time: pickf(&scans.time, &cp),
        exposure: scans
            .exposure
            .as_ref()
            .map(|(s, e)| (pickf(s, &cp), pickf(e, &cp))),
        ..Default::default()
    };
    let pa = Samples {
        run: pick(&samples.run, &sp),
        id: pick(&samples.id, &sp),
        time: pickf(&samples.time, &sp),
        ..Default::default()
    };
    let p = align_measurements(&ps, &pa, Some(&values.select_rows(&cp)), &o).unwrap();
    for (k, &orig) in sp.iter().enumerate() {
        let rows = |x: &Alignment, s: &Scans, i: usize| {
            x.audit
                .iter()
                .filter(|a| a.sample == i)
                .map(|a| {
                    (
                        a.scan.map(|j| s.id[j].clone()),
                        a.included,
                        a.weight.to_bits(),
                        a.overlap.to_bits(),
                        a.note.clone(),
                    )
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(
            rows(&r, &scans, orig),
            rows(&p, &ps, k),
            "contributors of {}",
            samples.id[orig]
        );
        assert_eq!(
            (r.status[orig], &r.reason[orig], r.num_scans[orig]),
            (p.status[k], &p.reason[k], p.num_scans[k])
        );
        assert_eq!(r.coverage[orig].to_bits(), p.coverage[k].to_bits());
        assert_eq!(
            r.averaged.as_ref().unwrap().row(orig),
            p.averaged.as_ref().unwrap().row(k)
        );
    }
    assert!(r.weights.len() > n(case, "weightsAbove"));

    let case = &c["settings"];
    let scans = scans_of(&case["scans"]);
    for e in case["cases"].as_array().unwrap() {
        let mut samples = samples_of(&case["samples"]);
        let mut o = opts(
            e.get("window").map_or(f(case, "window"), num),
            e.get("lag").map_or(0.0, num),
        );
        if e["aggregation"] == "overlap" {
            o.aggregation = Aggregation::Overlap;
        }
        o.min_coverage = e.get("minCoverage").map_or(0.0, num);
        o.causal = e.get("causal").is_some();
        if let Some(p) = e.get("predictionTimes") {
            o.prediction_times =
                Some((vec![p[0][0].as_str().unwrap().into()], vec![num(&p[0][1])]));
        }
        samples.available = e.get("available").map(nums);
        samples.role = e.get("role").map(strings);
        let values = e.get("values").map(mat);
        let err = align_measurements(&scans, &samples, values.as_ref(), &o).unwrap_err();
        assert_eq!(err.id, e["id"].as_str().unwrap(), "{e}");
    }

    let case = &c["kept"];
    let scans = scans_of(&case["scans"]);
    let r = align_measurements(
        &scans,
        &samples_of(&case["samples"]),
        None,
        &opts(f(case, "window"), 0.0),
    )
    .unwrap();
    assert_eq!(audit_ids(&r, &scans, 0), strings(&case["audit"]));
    assert!(r.averaged.is_none() && r.availability.is_none());
}
