//! What the preprocessing steps say beside their numbers: PATworks' warnings
//! (`preprocess::notes`), the values they learned, and the first steps of a
//! fitted chain. The cases quote PATworks' tests RemainingNormalizationTest,
//! AxisAndBugFixesTest, PhysicsTest and ScalingTest.

use patworks_core::json::Value;
use patworks_core::pipeline::Preprocessing;
use patworks_core::preprocess::notes::heard;
use patworks_core::supervised_pipeline::Chain;
use patworks_core::Mat;

/// One note: its text and its rows.
struct Note {
    text: String,
    rows: Vec<f64>,
}

fn read(notes: &str) -> Vec<Note> {
    let list = Value::parse(&format!("[{notes}]")).unwrap();
    let note = |v: &Value| Note {
        text: v
            .get_ci("text")
            .and_then(Value::as_str)
            .unwrap()
            .to_string(),
        rows: v.get_ci("rows").and_then(Value::as_f64_vec).unwrap(),
    };
    list.as_array().unwrap().iter().map(note).collect()
}

fn steps(json: &str) -> Preprocessing {
    Preprocessing::from_json(&Value::parse(json).unwrap()).unwrap()
}

fn mat(rows: usize, data: &[f64]) -> Mat {
    Mat::new(rows, data.len() / rows, data.to_vec()).unwrap()
}

/// The output and the notes of a fit on `x`.
fn run(json: &str, x: &Mat, axis: Option<&[f64]>) -> (Vec<f64>, Vec<Note>) {
    let (made, notes) = heard(|| steps(json).fit_transform(x, axis));
    (made.unwrap().1.data, read(&notes))
}

#[test]
fn zero_divisors_are_said_with_their_rows() {
    let (y, notes) = run(
        r#"[{"step":"PeakNormalizer","Point":1,"PositionUnits":"index"}]"#,
        &mat(2, &[1.0, 0.0, 3.0, 2.0, 4.0, 6.0]),
        None,
    );
    assert_eq!(y, [1.0, 0.0, 3.0, 0.5, 1.0, 1.5]);
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].rows, [0.0]);
    assert!(notes[0].text.contains("ZeroPeakFactor") && notes[0].text.contains("{}"));

    let (y, notes) = run(
        r#"[{"step":"BandNormalizer","End":-1}]"#,
        &mat(1, &[0.0, 0.0, 10.0]),
        None,
    );
    assert_eq!(y, [0.0, 0.0, 10.0]);
    assert!(notes[0].text.contains("ZeroBandFactor"));

    let (_, notes) = run(
        r#"[{"step":"RNV","Percentile":0}]"#,
        &mat(1, &[1.0, 2.0, 3.0]),
        None,
    );
    assert!(notes[0].text.contains("ZeroRobustSpread"));
    let (_, notes) = run(
        r#"[{"step":"RNV"}]"#,
        &mat(1, &[1.0, 2.0, 3.0, 4.0, 5.0]),
        None,
    );
    assert!(notes.is_empty());
}

#[test]
fn pareto_names_the_variables_it_leaves_unscaled() {
    let x = mat(2, &[1.0, 2.0, 1.0, 4.0]);
    let (_, notes) = run(r#"[{"step":"ParetoScaler"}]"#, &x, Some(&[500.0, 502.0]));
    assert!(notes[0].rows.is_empty());
    assert!(notes[0].text.contains("1 variable, constant") && notes[0].text.contains(": 500."));
    assert!(notes[0].text.contains("ConstantFeatures"));
    // P = 0 scales nothing, so nothing is said (`& obj.P > 0`).
    assert!(run(r#"[{"step":"ParetoScaler","P":0}]"#, &x, None)
        .1
        .is_empty());
}

#[test]
fn intensities_below_zero_are_said_or_refused_by_name() {
    let kubelka =
        r#"[{"step":"IntensityConverter","InputUnit":"reflectance","OutputUnit":"kubelka_munk"}]"#;
    let (y, notes) = run(kubelka, &mat(2, &[0.5, 0.2, -1.0, -0.5]), None);
    assert_eq!(y[2..], [-2.0, -2.25]);
    assert_eq!(notes[0].rows, [1.0]);
    assert!(
        notes[0].text.contains("reflectance at or below 0")
            && notes[0].text.contains("NonPhysicalInput")
    );
    let back =
        r#"[{"step":"IntensityConverter","InputUnit":"kubelka_munk","OutputUnit":"reflectance"}]"#;
    let (y, notes) = run(back, &mat(1, &[-3.0, 0.0]), None);
    assert!((y[0] + 2.0 + 3f64.sqrt()).abs() < 1e-13 && y[1] == 1.0);
    assert_eq!(notes.len(), 1);
    assert!(run(back, &mat(1, &[0.0, 1.0]), None).1.is_empty());

    // The refusal of what has no finite value names the value and its place.
    let error = steps(kubelka)
        .fit_transform(&mat(1, &[0.5, 0.0]), Some(&[500.0, 502.0]))
        .unwrap_err();
    assert_eq!(error.id, "patworks:preprocessing:NonFiniteOutput");
    assert!(
        error.message.contains("the reflectance 0 at 502 cannot"),
        "{}",
        error.message
    );
    assert!(!error.message.contains("norm"));
    let (fitted, _) = steps(kubelka)
        .fit_transform(&mat(1, &[0.5, 0.4]), None)
        .unwrap();
    let error = fitted.transform(&mat(1, &[0.0, 0.4])).unwrap_err();
    assert!(
        error.message.contains("of variable 0 (counted from 0)"),
        "{}",
        error.message
    );
}

#[test]
fn nobody_listening_nothing_is_kept() {
    let x = mat(1, &[1.0, 2.0, 3.0]);
    steps(r#"[{"step":"RNV","Percentile":0}]"#)
        .fit_transform(&x, None)
        .unwrap();
    assert!(heard(|| ()).1.is_empty());
}

#[test]
fn the_first_steps_of_a_chain_are_those_of_a_shorter_one() {
    let x = mat(
        4,
        &(0..24)
            .map(|k| ((k * 7) % 11) as f64 + 0.1 * k as f64)
            .collect::<Vec<_>>(),
    );
    let y = [1.0, 3.0, 2.0, 5.0];
    let axis: Vec<f64> = (0..6).map(|j| 500.0 + 2.0 * j as f64).collect();
    let json = r#"[{"step":"SNV"},{"step":"IndexSelector","Features":[0,2,3,5]},{"step":"OSC","NumComponents":1},{"step":"MeanCenter"},{"step":"StandardScaler"}]"#;
    let all = Value::parse(json).unwrap();
    let (fitted, _) = Chain::from_json(&all)
        .unwrap()
        .fit_transform(&x, &y, Some(&axis))
        .unwrap();
    for count in 0..=5 {
        let part = Value::Array(all.as_array().unwrap()[..count].to_vec());
        let (shorter, out) = Chain::from_json(&part)
            .unwrap()
            .fit_transform(&x, &y, Some(&axis))
            .unwrap();
        let first = fitted.first(count);
        assert_eq!(first.transform(&x).unwrap().data, out.data, "{count} steps");
        assert_eq!(first.layout, shorter.layout, "{count} steps");
    }
    let learned = Value::parse(&format!("[{}null]", fitted.learned())).unwrap();
    let learned = learned.as_array().unwrap();
    let at = |k: usize| learned[k].get_ci("step").and_then(Value::as_f64_vec);
    assert_eq!(
        (learned.len() - 1, at(0), at(1)),
        (2, Some(vec![3.0]), Some(vec![4.0]))
    );
}
