//! Regression metrics and `regressionStatistics` against two references:
//!
//! - `metrics_patworks.json` (tools/extract_metrics_fixtures.py): the cases
//!   of PATworks' MATLAB tests RegressionStatisticsTest,
//!   SpecimenRegressionTest, SepSyxSlopeReportingTest, MetricsTest,
//!   MetricScaleStabilityTest, NumericalSentinelTest, RPDTest and
//!   RPDStagesTest, with their tolerances and error identifiers;
//! - `metrics_reference.json` (tools/make_metrics_reference.py): an
//!   independent recomputation with scikit-learn, scipy.stats, NumPy and
//!   pandas, with weights, groups, NaN pairs, n = 1 and 2, constant
//!   references, specimens and the batch bootstrap; its section "exact" is
//!   rational arithmetic on the stored doubles, at extreme units and offsets.

use patworks_core::json::Value;
use patworks_core::metrics::{definition, evaluate, regression_scores, RegressionScores};
use patworks_core::model_completions::prediction_metrics;
use patworks_core::regression_statistics::METRIC_KEYS;
use patworks_core::{regression_statistics, Mat, RegressionStatisticsOptions};

fn load(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    revive(Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap())
}

/// The fixtures write infinities as text (JSON has none).
fn revive(v: Value) -> Value {
    match v {
        Value::String(s) if s == "Infinity" => Value::Number(f64::INFINITY),
        Value::Array(items) => Value::Array(items.into_iter().map(revive).collect()),
        Value::Object(m) => Value::Object(m.into_iter().map(|(k, v)| (k, revive(v))).collect()),
        other => other,
    }
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get_ci(key).unwrap_or_else(|| panic!("missing {key}"))
}

fn mat(v: &Value) -> Mat {
    let (r, c, d) = v.as_rows().unwrap();
    Mat::new(r, c, d).unwrap()
}

fn weights(case: &Value) -> Option<Vec<f64>> {
    match get(case, "weights") {
        Value::Null => None,
        w => Some(w.as_f64_vec().unwrap()),
    }
}

fn name(case: &Value) -> &str {
    get(case, "name").as_str().unwrap()
}

/// Worst difference relative to max(1, |expected|).
#[derive(Default)]
struct Worst(f64, String);

impl Worst {
    fn number(&mut self, what: &str, actual: f64, expected: f64, tol: f64) {
        if expected.is_nan() {
            assert!(actual.is_nan(), "{what}: expected NaN, got {actual}");
            return;
        }
        if expected.is_infinite() {
            assert_eq!(actual, expected, "{what}");
            return;
        }
        let diff = (actual - expected).abs() / expected.abs().max(1.0);
        assert!(diff <= tol, "{what}: {actual} vs {expected} ({diff:e})");
        if diff > self.0 {
            *self = Worst(diff, what.to_string());
        }
    }

    /// Two JSON trees: same keys and strings, numbers within `tol`.
    fn tree(&mut self, what: &str, actual: &Value, expected: &Value, tol: f64) {
        match (actual, expected) {
            (Value::Object(a), Value::Object(e)) => {
                let keys =
                    |m: &[(String, Value)]| m.iter().map(|(k, _)| k.clone()).collect::<Vec<_>>();
                assert_eq!(keys(a), keys(e), "{what}: keys");
                for ((k, av), (_, ev)) in a.iter().zip(e) {
                    self.tree(&format!("{what}.{k}"), av, ev, tol);
                }
            }
            (Value::Array(a), Value::Array(e)) => {
                assert_eq!(a.len(), e.len(), "{what}: length");
                for (k, (av, ev)) in a.iter().zip(e).enumerate() {
                    self.tree(&format!("{what}[{k}]"), av, ev, tol);
                }
            }
            (Value::String(a), Value::String(e)) => assert_eq!(a, e, "{what}"),
            (a, e) => self.number(what, a.as_f64().unwrap(), e.as_f64().unwrap(), tol),
        }
    }
}

fn run_statistics(case: &Value) -> patworks_core::Result<patworks_core::RegressionStatistics> {
    let options = RegressionStatisticsOptions::from_json(get(case, "options")).unwrap();
    regression_statistics(
        &mat(get(case, "observed")),
        &mat(get(case, "predicted")),
        &options,
    )
}

#[test]
fn regression_statistics_matches_patworks_tests() {
    let fixture = load("metrics_patworks.json");
    for case in get(&fixture, "regressionStatistics").as_array().unwrap() {
        let label = name(case);
        let result = run_statistics(case);
        if let Some(id) = case.get_ci("error") {
            assert_eq!(result.unwrap_err().id, id.as_str().unwrap(), "{label}");
            continue;
        }
        let result = result.unwrap_or_else(|e| panic!("{label}: {e}"));
        let json = result.to_json();
        for check in case
            .get_ci("checks")
            .and_then(Value::as_array)
            .unwrap_or(&[])
        {
            let table = get(check, "table").as_str().unwrap();
            let column = get(check, "column").as_str().unwrap();
            let rows: Vec<&Value> = get(&json, table)
                .as_array()
                .unwrap()
                .iter()
                .filter(|row| {
                    check
                        .get_ci("where")
                        .is_none_or(|w| w.members().iter().all(|(k, v)| get(row, k) == v))
                })
                .collect();
            let expected = get(check, "expected").as_array().unwrap();
            assert_eq!(rows.len(), expected.len(), "{label}: {table}.{column} rows");
            let abs = get(check, "absTol").as_f64().unwrap();
            let rel = check
                .get_ci("relTol")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            for (row, e) in rows.iter().zip(expected) {
                let a = get(row, column);
                match e {
                    Value::String(s) => {
                        assert_eq!(a.as_str(), Some(s.as_str()), "{label}: {column}")
                    }
                    _ => {
                        let (a, e) = (a.as_f64().unwrap(), e.as_f64().unwrap());
                        if e.is_nan() {
                            assert!(a.is_nan(), "{label}: {table}.{column} {a} should be NaN");
                        } else {
                            let diff = (a - e).abs();
                            assert!(
                                diff <= abs || diff <= rel * e.abs(),
                                "{label}: {table}.{column} {a} vs {e}"
                            );
                        }
                    }
                }
            }
        }
        if let Some(counts) = case.get_ci("rows") {
            for (table, count) in counts.members() {
                let n = get(&json, table).as_array().unwrap().len();
                assert_eq!(
                    n as f64,
                    count.as_f64().unwrap(),
                    "{label}: rows of {table}"
                );
            }
        }
        if let Some(tol) = case.get_ci("rmseIdentity").and_then(Value::as_f64) {
            // RMSE² = Bias² + (N-1)/N SEP²
            for row in &result.summary {
                let [rmse, _, bias, sep, ..] = row.values;
                let n = row.n as f64;
                assert!((rmse * rmse - (bias * bias + (n - 1.0) / n * sep * sep)).abs() <= tol);
            }
        }
        if let Some(residuals) = case.get_ci("residuals") {
            let expected = residuals.as_f64_vec().unwrap();
            for (a, e) in result.residuals.data.iter().zip(&expected) {
                assert!(a == e || (a.is_nan() && e.is_nan()), "{label}: residuals");
            }
        }
    }
}

#[test]
fn evaluate_matches_patworks_tests() {
    let fixture = load("metrics_patworks.json");
    for case in get(&fixture, "evaluate").as_array().unwrap() {
        let label = name(case);
        let w = weights(case);
        let result = evaluate(
            &mat(get(case, "truth")),
            &mat(get(case, "prediction")),
            get(case, "metric").as_str().unwrap(),
            w.as_deref(),
        );
        if let Some(id) = case.get_ci("error") {
            assert_eq!(result.unwrap_err().id, id.as_str().unwrap(), "{label}");
            continue;
        }
        let result = result.unwrap_or_else(|e| panic!("{label}: {e}"));
        let abs = get(case, "absTol").as_f64().unwrap();
        let rel = get(case, "relTol").as_f64().unwrap();
        let close = |a: f64, e: f64| {
            if e.is_nan() {
                a.is_nan()
            } else {
                let d = (a - e).abs();
                d <= abs || d <= rel * e.abs()
            }
        };
        let expected = get(case, "expected").as_f64().unwrap();
        assert!(
            close(result.value, expected),
            "{label}: {} vs {expected}",
            result.value
        );
        if let Some(per) = case.get_ci("perOutput") {
            for (a, e) in result.per_output.iter().zip(per.as_f64_vec().unwrap()) {
                assert!(close(*a, e), "{label}: per output {a} vs {e}");
            }
        }
        if let Some(count) = case.get_ci("sampleCount") {
            assert_eq!(
                result.sample_count as f64,
                count.as_f64().unwrap(),
                "{label}"
            );
        }
        if let Some(total) = case.get_ci("totalWeight") {
            assert!(
                (result.total_weight - total.as_f64().unwrap()).abs() < 1e-14,
                "{label}"
            );
        }
    }
    for case in get(&fixture, "definition").as_array().unwrap() {
        let result = definition(name(case));
        if let Some(id) = case.get_ci("error") {
            assert_eq!(result.unwrap_err().id, id.as_str().unwrap());
            continue;
        }
        let d = result.unwrap();
        for (key, value) in get(case, "expected").members() {
            let actual = match key.as_str() {
                "name" => d.name,
                "task" => d.task,
                "direction" => d.direction,
                other => panic!("{other}"),
            };
            assert_eq!(Some(actual), value.as_str(), "{}: {key}", name(case));
        }
    }
}

/// Every statistic of one response, by the fixtures' names.
fn statistic(s: &RegressionScores, key: &str) -> f64 {
    match key {
        "mse" => s.mse,
        "rmse" => s.rmse,
        "mae" => s.mae,
        "bias" => s.bias,
        "r2" => s.r2,
        "sep" => s.sep,
        "slope" => s.slope,
        "intercept" => s.intercept,
        "syx" => s.syx,
        "rpd" => s.rpd,
        "rpdsep" => s.rpd_sep,
        "referenceSD" => s.reference_sd,
        other => panic!("{other}"),
    }
}

/// verifyEqual: within the absolute or the relative tolerance.
fn verify(what: &str, a: f64, e: f64, abs: f64, rel: f64) {
    let ok = if e.is_nan() {
        a.is_nan()
    } else {
        a == e || (a - e).abs() <= abs || (a - e).abs() <= rel * e.abs()
    };
    assert!(ok, "{what}: {a} vs {e}");
}

#[test]
fn agreement_matches_patworks_scale_and_offset_tests() {
    let fixture = load("metrics_patworks.json");
    for case in get(&fixture, "agreement").as_array().unwrap() {
        let label = name(case);
        let (t, p) = (mat(get(case, "truth")), mat(get(case, "prediction")));
        let w = weights(case);
        let report_only = case.get_ci("reportOnly").is_some();
        let report =
            (w.is_none()).then(|| regression_statistics(&t, &p, &Default::default()).unwrap());
        for (metric, check) in get(case, "checks").members() {
            let expected = get(check, "expected").as_f64_vec().unwrap();
            assert_eq!(expected.len(), t.cols, "{label}");
            let abs = get(check, "absTol").as_f64().unwrap();
            let rel = get(check, "relTol").as_f64().unwrap();
            for (j, e) in expected.iter().enumerate() {
                let what = format!("{label}: {metric}[{j}]");
                let (tj, pj) = (t.column(j), p.column(j));
                if !report_only {
                    let s = regression_scores(&tj, &pj, w.as_deref()).unwrap();
                    verify(&what, statistic(&s, metric), *e, abs, rel);
                    if !matches!(metric.as_str(), "bias" | "intercept") {
                        let v = evaluate(&t, &p, metric, w.as_deref()).unwrap();
                        verify(&what, v.per_output[j], *e, abs, rel);
                    }
                    if w.is_none() && metric != "mse" {
                        let m = prediction_metrics(&tj, &pj).unwrap();
                        let v = match metric.as_str() {
                            "rmse" => m.rmse,
                            "mae" => m.mae,
                            "bias" => m.bias,
                            "sep" => m.sep,
                            "syx" => m.syx,
                            "r2" => m.r2,
                            "slope" => m.slope,
                            _ => m.intercept,
                        };
                        verify(&format!("{what} (predictionMetrics)"), v, *e, abs, rel);
                    }
                }
                // The report has no MSE and gives NaN R2 for a constant reference.
                let constant = tj.iter().all(|v| *v == tj[0]);
                let column = METRIC_KEYS.iter().position(|k| k == metric);
                if let (Some(r), Some(k)) = (&report, column) {
                    if report_only || !(constant && metric == "r2") {
                        let v = r.summary[j].values[k];
                        verify(&format!("{what} (report)"), v, *e, abs, rel);
                    }
                }
            }
        }
    }
}

#[test]
fn rpd_matches_patworks_tests() {
    let fixture = load("metrics_patworks.json");
    for case in get(&fixture, "rpd").as_array().unwrap() {
        let label = name(case);
        let w = weights(case);
        let result = evaluate(
            &mat(get(case, "truth")),
            &mat(get(case, "prediction")),
            get(case, "metric").as_str().unwrap(),
            w.as_deref(),
        );
        if let Some(id) = case.get_ci("error") {
            assert_eq!(result.unwrap_err().id, id.as_str().unwrap(), "{label}");
            continue;
        }
        let r = result.unwrap();
        let terms = r.ratio.as_ref().unwrap();
        let abs = get(case, "absTol").as_f64().unwrap();
        let rel = get(case, "relTol").as_f64().unwrap();
        let all = |key: &str, a: &[f64], e: &Value| {
            let e = match e {
                Value::Array(_) => e.as_f64_vec().unwrap(),
                scalar => vec![scalar.as_f64().unwrap()],
            };
            assert_eq!(a.len(), e.len(), "{label}: {key}");
            for (a, e) in a.iter().zip(e) {
                verify(&format!("{label}: {key}"), *a, e, abs, rel);
            }
        };
        for (key, e) in get(case, "expected").members() {
            match key.as_str() {
                "value" => all(key, &[r.value], e),
                "perOutput" => all(key, &r.per_output, e),
                "referenceSD" => all(key, &terms.reference_sd, e),
                "predictionError" => all(key, &terms.prediction_error, e),
                "positiveWeightCount" => {
                    assert_eq!(r.positive_weight_count as f64, e.as_f64().unwrap())
                }
                "direction" => assert_eq!(Some(r.definition.direction), e.as_str()),
                "denominator" => assert_eq!(Some(terms.denominator), e.as_str()),
                "label" => assert_eq!(Some(terms.label.as_str()), e.as_str()),
                other => panic!("{other}"),
            }
        }
    }
}

#[test]
fn scores_match_exact_arithmetic() {
    // Rational arithmetic on the stored doubles (exact_response in the
    // script). The kernel's rounding error is a few n eps (1e-14 for n = 40)
    // of the largest term a statistic is formed from; 1e-13 of that term is
    // allowed. For most that is the value itself; the others subtract: R2 =
    // 1 - x (1), the bias (the mean absolute error), the intercept (the means
    // it subtracts) and Syx, whose residuals are what the line leaves of the
    // errors or of the predictions (the smaller of their spreads).
    let fixture = load("metrics_reference.json");
    let mut worst = Worst::default();
    for case in get(&fixture, "exact").as_array().unwrap() {
        let label = name(case);
        let t = get(case, "truth").as_f64_vec().unwrap();
        let p = get(case, "prediction").as_f64_vec().unwrap();
        let s = regression_scores(&t, &p, weights(case).as_deref()).unwrap();
        let expected = get(case, "expected");
        let value = |key: &str| get(expected, key).as_f64().unwrap();
        let largest = |v: &[f64]| v.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        for (key, e) in expected.members() {
            let (a, e) = (statistic(&s, key), e.as_f64().unwrap());
            if !e.is_finite() || e == 0.0 {
                verify(&format!("{label} {key}"), a, e, 0.0, 0.0);
                continue;
            }
            let size = match key.as_str() {
                "r2" => e.abs().max(1.0),
                "bias" => value("mae"),
                "syx" => e.max(value("sep").min(value("slope").abs() * value("referenceSD"))),
                "intercept" => largest(&p).max(value("slope").abs() * largest(&t)),
                _ => e.abs(),
            };
            // Subnormal results have fewer bits: at most one unit off.
            let diff = ((a - e).abs() - 5e-324).max(0.0) / size;
            assert!(diff <= 1e-13, "{label} {key}: {a:e} vs {e:e} ({diff:e})");
            if diff > worst.0 {
                worst = Worst(diff, format!("{label} {key}"));
            }
        }
    }
    eprintln!("exact arithmetic: worst {:e} ({})", worst.0, worst.1);
}

#[test]
fn syx_of_a_nearly_exact_fit_is_accurate_relative_to_itself() {
    // Errors of 4e-10 that the line does not explain, on predictions of 2 to
    // 12: Syx is as large as the errors' spread, so a line fitted to the
    // errors (via_errors) loses a few n eps of Syx (1e-14 for n = 40; 1e-13
    // allowed). Fitted to the predictions it would lose eps x their spread /
    // Syx, about 1e-6.
    let fixture = load("metrics_reference.json");
    let mut cases = 0;
    for case in get(&fixture, "exact").as_array().unwrap() {
        if !name(case).starts_with("nearly exact, scattered") {
            continue;
        }
        cases += 1;
        let t = get(case, "truth").as_f64_vec().unwrap();
        let p = get(case, "prediction").as_f64_vec().unwrap();
        let s = regression_scores(&t, &p, weights(case).as_deref()).unwrap();
        let e = get(get(case, "expected"), "syx").as_f64().unwrap();
        assert!(e > 1e-10 && e < 1e-9, "{}: Syx {e:e}", name(case));
        let relative = (s.syx - e).abs() / e;
        eprintln!("{}: Syx {e:e}, relative error {relative:e}", name(case));
        assert!(relative <= 1e-13, "{}: {:e} vs {e:e}", name(case), s.syx);
    }
    assert_eq!(cases, 2);
}

#[test]
fn sep_syx_slope_agree_with_regression_statistics() {
    // SepSyxSlopeReportingTest.randomScatterMultiResponseAndEdgeCasesMatchDefinitions,
    // on the independent fixture's two-response data (the test's own data
    // come from MATLAB's randn): per-output SEP, Syx and slope equal the
    // regressionStatistics columns, and uniform weights equal no weights.
    let fixture = load("metrics_reference.json");
    let case = get(&fixture, "evaluate")
        .as_array()
        .unwrap()
        .iter()
        .find(|c| name(c) == "two_responses")
        .unwrap();
    let (t, p) = (mat(get(case, "truth")), mat(get(case, "prediction")));
    let stats = regression_statistics(&t, &p, &Default::default()).unwrap();
    for (metric, column) in [("sep", 3), ("syx", 4), ("slope", 6)] {
        let e = evaluate(&t, &p, metric, None).unwrap();
        for (j, row) in stats.summary.iter().enumerate() {
            assert!(
                (e.per_output[j] - row.values[column]).abs() <= 1e-15,
                "{metric}"
            );
        }
        let uniform = evaluate(&t, &p, metric, Some(&vec![3.0; t.rows])).unwrap();
        assert!(
            (uniform.value - e.value).abs() <= 1e-14,
            "{metric} with uniform weights"
        );
    }
}

#[test]
fn evaluate_matches_independent_reference() {
    let fixture = load("metrics_reference.json");
    let mut worst = Worst::default();
    for case in get(&fixture, "evaluate").as_array().unwrap() {
        let label = name(case);
        let (t, p) = (mat(get(case, "truth")), mat(get(case, "prediction")));
        let w = weights(case);
        let expected = get(case, "expected");
        for metric in [
            "mse", "rmse", "mae", "r2", "sep", "slope", "syx", "rpd", "rpdsep",
        ] {
            let e = evaluate(&t, &p, metric, w.as_deref()).unwrap();
            let reference = get(expected, metric);
            let per = get(reference, "perOutput").as_f64_vec().unwrap();
            for (j, (a, x)) in e.per_output.iter().zip(&per).enumerate() {
                worst.number(&format!("{label} {metric}[{j}]"), *a, *x, 1e-12);
            }
            let value = get(reference, "value").as_f64().unwrap();
            worst.number(&format!("{label} {metric}"), e.value, value, 1e-12);
            assert_eq!(
                e.sample_count as f64,
                get(case, "sampleCount").as_f64().unwrap()
            );
            assert_eq!(
                e.positive_weight_count as f64,
                get(case, "positiveWeightCount").as_f64().unwrap()
            );
            worst.number(
                &format!("{label} total weight"),
                e.total_weight,
                get(case, "totalWeight").as_f64().unwrap(),
                1e-15,
            );
        }
        let bias = get(get(expected, "bias"), "perOutput")
            .as_f64_vec()
            .unwrap();
        for (j, b) in bias.iter().enumerate() {
            let s = regression_scores(&t.column(j), &p.column(j), w.as_deref()).unwrap();
            worst.number(&format!("{label} bias[{j}]"), s.bias, *b, 1e-12);
        }
    }
    for case in get(&fixture, "grouped").as_array().unwrap() {
        let label = name(case);
        let t = get(case, "truth").as_f64_vec().unwrap();
        let p = get(case, "prediction").as_f64_vec().unwrap();
        let groups: Vec<&str> = get(case, "groups")
            .as_array()
            .unwrap()
            .iter()
            .map(|g| g.as_str().unwrap())
            .collect();
        let w = weights(case);
        let compare = |worst: &mut Worst, what: &str, s: &RegressionScores, e: &Value| {
            let got = [
                s.mse, s.rmse, s.mae, s.r2, s.sep, s.slope, s.syx, s.bias, s.rpd, s.rpd_sep,
            ];
            for (key, a) in [
                "mse", "rmse", "mae", "r2", "sep", "slope", "syx", "bias", "rpd", "rpdsep",
            ]
            .iter()
            .zip(got)
            {
                worst.number(
                    &format!("{what} {key}"),
                    a,
                    get(e, key).as_f64().unwrap(),
                    1e-12,
                );
            }
        };
        let pooled = regression_scores(&t, &p, w.as_deref()).unwrap();
        compare(&mut worst, label, &pooled, get(case, "pooled"));
        for (group, expected) in get(case, "byGroup").members() {
            let rows: Vec<usize> = (0..t.len()).filter(|&i| groups[i] == group).collect();
            let pick = |v: &[f64]| rows.iter().map(|&i| v[i]).collect::<Vec<f64>>();
            let gw = w.as_ref().map(|w| pick(w));
            let result = regression_scores(&pick(&t), &pick(&p), gw.as_deref());
            match expected {
                // Every weight of the group is zero: no scores.
                Value::Null => {
                    assert_eq!(result.unwrap_err().id, "patworks:metrics:InvalidWeights")
                }
                e => compare(&mut worst, &format!("{label} {group}"), &result.unwrap(), e),
            }
        }
    }
    eprintln!(
        "evaluate: worst relative difference {:e} ({})",
        worst.0, worst.1
    );
}

#[test]
fn regression_statistics_matches_independent_reference() {
    let fixture = load("metrics_reference.json");
    let mut worst = Worst::default();
    for case in get(&fixture, "regressionStatistics").as_array().unwrap() {
        let label = name(case);
        let result = run_statistics(case).unwrap_or_else(|e| panic!("{label}: {e}"));
        let json = result.to_json();
        for (table, expected) in get(case, "expected").members() {
            worst.tree(
                &format!("{label} {table}"),
                get(&json, table),
                expected,
                1e-12,
            );
        }
    }
    eprintln!(
        "regressionStatistics: worst relative difference {:e} ({})",
        worst.0, worst.1
    );
}
