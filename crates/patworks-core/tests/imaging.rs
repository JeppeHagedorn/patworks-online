//! The detection functions against
//!
//! - what PATworks' own tests state (`imaging_patworks.json`,
//!   tools/extract_imaging_fixtures.py), with their tolerances;
//! - an independent calculation in NumPy and SciPy (`imaging_reference.json`,
//!   tools/make_imaging_reference.py; for the similarities on the dense
//!   covariance of the clutter);
//! - what must hold whatever the numbers are.

mod common;

use common::{assert_close, flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::spectral_similarity::{spectral_similarity, Similarity};
use patworks_core::Mat;
use serde_json::Value;

fn flags(value: &Value) -> Vec<bool> {
    let list = value.as_array().unwrap();
    list.iter().map(|v| v.as_bool().unwrap()).collect()
}

#[test]
fn similarities_patworks_tests_state() {
    let fixture = load("imaging_patworks.json");
    for case in fixture["similarity"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let options = &case["options"];
        let method = Similarity::parse(options["method"].as_str().unwrap_or("sam")).unwrap();
        let clutter = case.get("clutter").map(matrix);
        let found = spectral_similarity(
            &matrix(&case["X"]),
            &matrix(&case["targets"]),
            method,
            clutter.as_ref(),
            options["regularization"].as_f64().unwrap_or(0.01),
        );
        if let Some(id) = case["error"].as_str() {
            assert_eq!(found.unwrap_err().id, id, "{name}");
            continue;
        }
        let found = found.unwrap();
        let tolerance = case["tolerance"].as_f64().unwrap();
        assert_close(
            name,
            &found.scores.data,
            &flat(&case["scores"]),
            tolerance,
            0.0,
        );
        if let Some(center) = case.get("center") {
            assert_close(name, &found.center, &flat(center), 1e-14, 0.0);
        }
        if let Some(expected) = case.get("undefinedSamples") {
            assert_eq!(found.undefined_samples, flags(expected), "{name}");
            assert_eq!(
                found.undefined_targets,
                flags(&case["undefinedTargets"]),
                "{name}"
            );
        }
    }
}

/// Spectra, targets and clutter of a case of the reference.
fn reference_data(name: &str, fixture: &Value) -> [Mat; 3] {
    if name == "scene" {
        let scene = &fixture["scene"];
        return ["X", "targets", "clutter"].map(|field| matrix(&scene[field]));
    }
    let beer = load_beer();
    let clutter = matrix(&beer["calibration"]["X"]);
    let p = clutter.cols;
    let position: Vec<f64> = (0..p)
        .map(|j| -1.0 + 2.0 * j as f64 / (p - 1) as f64)
        .collect();
    let band = |v: &f64| 0.05 * (-((v - 0.2) / 0.1).powi(2)).exp();
    let first: Vec<f64> = clutter
        .column_means()
        .iter()
        .zip(&position)
        .map(|(m, v)| m + band(v))
        .collect();
    let targets = [first, clutter.row(7).to_vec(), position].concat();
    [
        matrix(&beer["test"]["X"]),
        Mat::new(3, p, targets).unwrap(),
        clutter,
    ]
}

#[test]
fn similarities_of_the_dense_covariance() {
    let fixture = load("imaging_reference.json");
    for case in fixture["similarity"].as_array().unwrap() {
        let [x, targets, clutter] = reference_data(case["data"].as_str().unwrap(), &fixture);
        let method = case["method"].as_str().unwrap();
        let ridge = case["regularization"].as_f64().unwrap();
        let found = spectral_similarity(
            &x,
            &targets,
            Similarity::parse(method).unwrap(),
            Some(&clutter),
            ridge,
        )
        .unwrap();
        let worst = max_abs_diff(&found.scores.data, &flat(&case["scores"]));
        println!("{} {method} ridge {ridge}: {worst:.1e}", case["data"]);
        // The covariance of beer with a ridge of 1e-5 has condition 1e5.
        assert!(
            worst < 1e-10,
            "{} {method} {ridge}: {worst:e}",
            case["data"]
        );
    }
}

#[test]
fn similarities_keep_what_does_not_matter() {
    let fixture = load("imaging_reference.json");
    let [x, targets, clutter] = reference_data("scene", &fixture);
    let of = |x: &Mat, targets: &Mat, method, clutter: &Mat, ridge| {
        spectral_similarity(x, targets, method, Some(clutter), ridge)
            .unwrap()
            .scores
            .data
    };
    let scaled = |m: &Mat, by: f64| {
        Mat::new(m.rows, m.cols, m.data.iter().map(|v| v * by).collect()).unwrap()
    };
    for method in [Similarity::Sam, Similarity::Gsam, Similarity::Ace] {
        let plain = of(&x, &targets, method, &clutter, 0.01);
        // One factor for everything: also where squares would overflow or vanish.
        for by in [2f64.powi(-700), 1e-3, 1e200] {
            let other = of(
                &scaled(&x, by),
                &scaled(&targets, by),
                method,
                &scaled(&clutter, by),
                0.01,
            );
            assert!(max_abs_diff(&other, &plain) < 1e-12, "{method:?} by {by:e}");
        }
        // The other way round it is the same angle.
        let turned = of(&targets, &x, method, &clutter, 0.01);
        for i in 0..x.rows {
            for j in 0..targets.rows {
                assert!((turned[j * x.rows + i] - plain[i * targets.rows + j]).abs() < 1e-14);
            }
        }
    }
    // For SAM and GSAM the intensity of a spectrum alone changes nothing, and a huge ridge makes GSAM SAM.
    let bright = of(&scaled(&x, 7.0), &targets, Similarity::Gsam, &clutter, 0.01);
    assert!(max_abs_diff(&bright, &of(&x, &targets, Similarity::Gsam, &clutter, 0.01)) < 1e-14);
    let sam = of(&x, &targets, Similarity::Sam, &clutter, 0.0);
    assert!(max_abs_diff(&of(&x, &targets, Similarity::Gsam, &clutter, 1e13), &sam) < 1e-12);
    // An invertible change of the variables leaves GSAM and ACE without a ridge as they are.
    let mixed = |m: &Mat| {
        let mut out = m.clone();
        for i in 0..m.rows {
            for j in 1..m.cols {
                out.data[i * m.cols + j] = 3.0 * m.get(i, j) - 0.5 * m.get(i, j - 1);
            }
        }
        out
    };
    for method in [Similarity::Gsam, Similarity::Ace] {
        let other = of(&mixed(&x), &mixed(&targets), method, &mixed(&clutter), 0.0);
        assert!(max_abs_diff(&other, &of(&x, &targets, method, &clutter, 0.0)) < 1e-9);
    }
}

#[test]
fn clutter_that_hardly_varies_beside_its_level() {
    // The variances are 1e-320 of the squared level: their ratio must not be 0/0.
    let clutter = Mat::new(
        3,
        3,
        vec![1.0, 1e-160, 0.0, 1.0, -1e-160, 0.0, 1.0, 0.0, 0.0],
    )
    .unwrap();
    let x = Mat::new(1, 3, vec![0.0, 1.0, 1.0]).unwrap();
    let target = Mat::new(1, 3, vec![0.0, 1.0, 0.0]).unwrap();
    let found = spectral_similarity(&x, &target, Similarity::Gsam, Some(&clutter), 0.25).unwrap();
    // Along the second band the weight is sqrt(0.25 / 1.25), beside it 1.
    assert!((found.scores.data[0] - (1.0f64 / 6.0).sqrt()).abs() < 1e-14);
}
