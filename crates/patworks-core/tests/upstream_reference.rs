//! Every upstream reference case (chemotools / scikit-learn numbers pinned in
//! PATworks' tests/fixtures/upstream_reference.json) of a ported
//! preprocessing class, run as PATworks' ReferenceTest.m runs it: construct
//! from the case's options, fit on Xtrain, transform Xtrain and Xtest, and
//! compare with AbsTol from the case or RelTol 1e-8.
//!
//! Differences in how the case is read, all from ReferenceTest.m or from
//! index conventions:
//! - PATworks indices are 1-based, the port's 0-based: Indices, Features and
//!   index Start/End are shifted by one (negative values count from the end
//!   in both).
//! - RangeSelector positions with an Axis are read as the nearest variable's
//!   index (ReferenceTest's `chemotoolsPositions`).
//! - The three Norris-Williams second-derivative cases PATworks rejects
//!   (`knownDeparture`) must raise patworks:preprocessing:InvalidGapSize.
//! - BandNormalizer and PeakNormalizer positions get ReferenceTest's
//!   `chemotoolsPositions` too: with an Axis, the nearest variable's index;
//!   without, the 1-based index shifted down; PositionUnits "index" either
//!   way (the Axis stays, for areas).
//! - The AsLS, ArPLS and AirPLS cases (`airpls_`, `arpls_`, `asls_`) are
//!   checked as ReferenceTest checks them: chemotools warm-starts every
//!   spectrum from the first calibration spectrum's weights, PATworks (since
//!   1.0) starts each from unit weights, so the pinned numbers do not apply.
//!   Each transformed row must equal the row transformed alone, and a refit
//!   on the rows in reverse order must give the same output (AbsTol 1e-12).

use patworks_core::json::Value;
use patworks_core::preprocess::Step;
use patworks_core::Mat;

fn matrix(v: &Value) -> Mat {
    let (rows, cols, data) = v.as_rows().expect("numeric rows");
    Mat::new(rows, cols, data).unwrap()
}

fn shift_down(v: &Value) -> Value {
    // 1-based to 0-based; negative values keep their meaning.
    match v {
        Value::Number(x) if *x > 0.0 => Value::Number(x - 1.0),
        Value::Array(items) => Value::Array(items.iter().map(shift_down).collect()),
        other => other.clone(),
    }
}

fn nearest(axis: &[f64], value: f64) -> usize {
    let mut best = 0;
    for (j, a) in axis.iter().enumerate() {
        if (a - value).abs() < (axis[best] - value).abs() {
            best = j;
        }
    }
    best
}

/// The case's options as a step specification for the port.
fn specification(class: &str, options: &Value) -> Value {
    let mut members: Vec<(String, Value)> = vec![("step".into(), Value::String(class.into()))];
    let axis = options.get_ci("Axis").and_then(Value::as_f64_vec);
    for (key, value) in options.members() {
        let value = match (class, key.as_str()) {
            ("PolynomialBaseline", "Indices") => shift_down(value),
            ("IndexSelector", "Features") if axis.is_none() && value.as_f64_vec().is_some() => {
                shift_down(value)
            }
            ("RangeSelector", "Start" | "End") => match &axis {
                // chemotoolsPositions: the nearest variable, as a 1-based index.
                Some(a) => Value::Number(nearest(a, value.as_f64().unwrap()) as f64),
                None => shift_down(value),
            },
            ("RangeSelector", "Axis") => continue,
            ("BandNormalizer", "Start" | "End") | ("PeakNormalizer", "Point") => match &axis {
                Some(a) => Value::Number(nearest(a, value.as_f64().unwrap()) as f64),
                None => shift_down(value),
            },
            _ => value.clone(),
        };
        members.push((key.clone(), value));
    }
    if matches!(class, "RangeSelector" | "BandNormalizer" | "PeakNormalizer") {
        members.push(("PositionUnits".into(), Value::String("index".into())));
    }
    Value::Object(members)
}

thread_local! {
    /// Largest |actual - expected| of the compared numbers.
    static WORST: std::cell::Cell<f64> = const { std::cell::Cell::new(0.0) };
}

fn close(actual: &Mat, expected: &Mat, tolerance: f64) -> Result<(), String> {
    if (actual.rows, actual.cols) != (expected.rows, expected.cols) {
        return Err(format!(
            "size {}x{} != {}x{}",
            actual.rows, actual.cols, expected.rows, expected.cols
        ));
    }
    for (k, (a, e)) in actual.data.iter().zip(&expected.data).enumerate() {
        if a.is_finite() && e.is_finite() {
            WORST.with(|w| w.set(w.get().max((a - e).abs())));
        }
        let ok = (a.is_nan() && e.is_nan())
            || a == e
            || (a - e).abs() <= tolerance
            || (a - e).abs() <= 1e-8 * e.abs();
        if !ok {
            return Err(format!("entry {k}: {a} != {e}"));
        }
    }
    Ok(())
}

/// ReferenceTest's check of the reweighted Whittaker baselines: every row
/// on its own, whatever the fit.
fn row_independent(step: &Step, train: &Mat, test: &Mat) -> Result<(), String> {
    // These comparisons are of the port with itself, not of pinned numbers.
    let worst = WORST.with(|w| w.get());
    let result = row_independent_check(step, train, test);
    WORST.with(|w| w.set(worst));
    result
}

fn row_independent_check(step: &Step, train: &Mat, test: &Mat) -> Result<(), String> {
    let fitted = step.fit(train, None).map_err(|e| e.to_string())?;
    let batch = fitted.transform(test).map_err(|e| e.to_string())?;
    let mut alone = Vec::new();
    for i in 0..test.rows {
        alone.extend(
            fitted
                .transform(&test.select_rows(&[i]))
                .map_err(|e| e.to_string())?
                .data,
        );
    }
    let reversed: Vec<usize> = (0..test.rows).rev().collect();
    let refitted = step
        .fit(&test.select_rows(&reversed), None)
        .and_then(|f| f.transform(test))
        .map_err(|e| e.to_string())?;
    let alone = Mat::new(test.rows, test.cols, alone).unwrap();
    close(&batch, &alone, 1e-12).map_err(|e| format!("row by row: {e}"))?;
    close(&refitted, &batch, 1e-12).map_err(|e| format!("refitted: {e}"))?;
    Ok(())
}

#[test]
fn ported_preprocessing_matches_every_upstream_case() {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/upstream_preprocessing.json"
    ))
    .unwrap();
    let fixture = Value::parse(&text).unwrap();
    let departures = [
        "norris_width4_gap2_deriv2",
        "norris_width3_gap1_deriv2",
        "norris_width3_gap4_deriv2",
    ];
    let mut failures = Vec::new();
    let mut passed = 0;
    let cases = fixture.get_ci("cases").unwrap().as_array().unwrap();
    for case in cases {
        let name = case.get_ci("name").unwrap().as_str().unwrap();
        let class = case
            .get_ci("matlabClass")
            .unwrap()
            .as_str()
            .unwrap()
            .trim_start_matches("patworks.preprocessing.");
        let spec = specification(class, case.get_ci("options").unwrap());
        let parsed = Step::from_json(&spec);
        if departures.contains(&name) {
            match parsed {
                Err(e) if e.id == "patworks:preprocessing:InvalidGapSize" => passed += 1,
                other => failures.push(format!("{name}: expected InvalidGapSize, got {other:?}")),
            }
            continue;
        }
        let step = match parsed {
            Ok(step) => step,
            Err(e) => {
                failures.push(format!("{name}: {e}"));
                continue;
            }
        };
        if ["airpls_", "arpls_", "asls_"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
        {
            match row_independent(
                &step,
                &matrix(case.get_ci("Xtrain").unwrap()),
                &matrix(case.get_ci("Xtest").unwrap()),
            ) {
                Ok(()) => passed += 1,
                Err(e) => failures.push(format!("{name}: {e}")),
            }
            continue;
        }
        let tolerance = case
            .get_ci("absoluteTolerance")
            .and_then(Value::as_f64)
            .unwrap_or(1e-10);
        let train = matrix(case.get_ci("Xtrain").unwrap());
        let test = matrix(case.get_ci("Xtest").unwrap());
        let result = step
            .fit(&train, None)
            .and_then(|fitted| Ok((fitted.transform(&train)?, fitted.transform(&test)?)));
        match result {
            Err(e) => failures.push(format!("{name}: {e}")),
            Ok((actual_train, actual_test)) => {
                let check = close(
                    &actual_train,
                    &matrix(case.get_ci("expectedTrain").unwrap()),
                    tolerance,
                )
                .map_err(|e| format!("train {e}"))
                .and_then(|_| {
                    close(
                        &actual_test,
                        &matrix(case.get_ci("expectedTest").unwrap()),
                        tolerance,
                    )
                    .map_err(|e| format!("test {e}"))
                });
                match check {
                    Ok(()) => passed += 1,
                    Err(e) => failures.push(format!("{name}: {e}")),
                }
            }
        }
    }
    let total = fixture
        .get_ci("totalCases")
        .and_then(Value::as_f64)
        .unwrap();
    println!(
        "upstream preprocessing: {passed} of {} ported cases pass ({total} cases in PATworks' fixture); \
         largest |difference| of the pinned numbers {:.1e}",
        cases.len(),
        WORST.with(|w| w.get())
    );
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
