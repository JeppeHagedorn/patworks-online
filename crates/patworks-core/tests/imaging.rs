//! The detection functions against
//!
//! - what PATworks' own tests state (`imaging_patworks.json`,
//!   tools/extract_imaging_fixtures.py), with their tolerances;
//! - an independent calculation in NumPy and SciPy (`imaging_reference.json`,
//!   tools/make_imaging_reference.py; for the similarities on the dense
//!   covariance of the clutter, for the fractions of pixels by trying every
//!   set of materials, for the target detection by both, for the streaming
//!   detector with NumPy's own random numbers and every line weighed at once);
//! - what must hold whatever the numbers are.

mod common;

use common::{assert_close, flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::spectral_similarity::{spectral_similarity, Similarity};
use patworks_core::streaming_rx::{Background, RxOptions, StreamingRx};
use patworks_core::target_detection::{
    apply_target_detection, iterative_target_detection, Scene, StopReason, TargetOptions, CLUTTER,
    DETECTED, EXCLUDED, NO_CALL,
};
use patworks_core::unmixing::{unmix_successive_projection, Unmixing, UnmixingOptions};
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

/// The spectra that the fractions make of the pure pixels.
fn mixed(found: &Unmixing) -> Vec<f64> {
    let (a, e) = (&found.abundances, &found.endmembers);
    let of = |i: usize, j: usize| (0..e.rows).map(|k| a.get(i, k) * e.get(k, j)).sum::<f64>();
    (0..a.rows)
        .flat_map(|i| (0..e.cols).map(move |j| (i, j)))
        .map(|(i, j)| of(i, j))
        .collect()
}

/// No fraction below 0, and all of a pixel sum to one.
fn assert_fractions(what: &str, found: &Unmixing) {
    for i in 0..found.abundances.rows {
        let row = found.abundances.row(i);
        assert_eq!(
            row[0].is_nan(),
            found.residual[i].is_nan(),
            "{what}, pixel {i}"
        );
        if !row[0].is_nan() {
            assert!(row.iter().all(|v| *v >= 0.0), "{what}, pixel {i}");
            assert!(
                (row.iter().sum::<f64>() - 1.0).abs() < 1e-14,
                "{what}, pixel {i}"
            );
        }
    }
}

#[test]
fn unmixing_patworks_tests_state() {
    let fixture = load("imaging_patworks.json");
    for case in fixture["unmixing"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let x = matrix(&case["X"]);
        let mask = case.get("mask").map(flags);
        let count = case["count"].as_u64().unwrap() as usize;
        let found =
            unmix_successive_projection(&x, count, mask.as_deref(), &UnmixingOptions::default());
        if let Some(id) = case["error"].as_str() {
            assert_eq!(found.unwrap_err().id, id, "{name}");
            continue;
        }
        let found = found.unwrap();
        assert!(found.converged, "{name}");
        assert_fractions(name, &found);
        if let Some(pixels) = case.get("sortedPixels") {
            let expected: Vec<usize> = flat(pixels).iter().map(|v| *v as usize).collect();
            let chosen: Vec<usize> = (0..x.rows).filter(|i| found.pixels.contains(i)).collect();
            assert_eq!(chosen, expected, "{name}");
        }
        if let Some(tolerance) = case["reconstructionTol"].as_f64() {
            assert_close(name, &mixed(&found), &x.data, tolerance, 0.0);
        }
        for i in case.get("withoutFractions").map(flat).unwrap_or_default() {
            assert!(
                found.abundances.row(i as usize).iter().all(|v| v.is_nan()),
                "{name}"
            );
        }
    }
}

#[test]
fn unmixing_of_every_set_of_materials() {
    let fixture = load("imaging_reference.json");
    let noisy = matrix(&fixture["image"]["noisy"]);
    for case in fixture["unmixing"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let out = flat(&case["leftOut"]);
        let mask: Vec<bool> = (0..noisy.rows)
            .map(|i| !out.contains(&(i as f64)))
            .collect();
        let options = UnmixingOptions {
            tile_size: case["tileSize"].as_u64().unwrap() as usize,
            ..UnmixingOptions::default()
        };
        let count = case["count"].as_u64().unwrap() as usize;
        let found = unmix_successive_projection(&noisy, count, Some(&mask), &options).unwrap();
        assert_fractions(name, &found);
        let pixels: Vec<f64> = found.pixels.iter().map(|i| *i as f64).collect();
        assert_eq!(pixels, flat(&case["pixelIndices"]), "{name}");
        let used: Vec<usize> = (0..noisy.rows).filter(|i| mask[*i]).collect();
        let fractions = found.abundances.select_rows(&used).data;
        let residual: Vec<f64> = used.iter().map(|i| found.residual[*i]).collect();
        let worst = max_abs_diff(&fractions, &flat(&case["abundances"]));
        let misfit = max_abs_diff(&residual, &flat(&case["residual"]));
        println!(
            "{name}: fractions {worst:.1e}, residual {misfit:.1e}, {} steps",
            found.iterations
        );
        // The steps end when none changes a fraction by 1e-8.
        assert!(worst < 1e-7, "{name}: {worst:e}");
        assert!(misfit < 1e-9, "{name}: {misfit:e}");
        assert_eq!(
            found.converged,
            case["converged"].as_bool().unwrap(),
            "{name}"
        );
        assert_eq!(
            found.iterations as u64,
            case["iterations"].as_u64().unwrap(),
            "{name}"
        );
    }
}

#[test]
fn unmixing_finds_known_fractions() {
    let fixture = load("imaging_reference.json");
    let image = &fixture["image"];
    let (exact, shares) = (matrix(&image["exact"]), matrix(&image["shares"]));
    let of = |x: &Mat, mask: Option<&[bool]>, options: &UnmixingOptions| {
        unmix_successive_projection(x, 3, mask, options).unwrap()
    };
    let defaults = UnmixingOptions::default();
    let found = of(&exact, None, &defaults);
    // Which material each chosen pixel is made of.
    let material: Vec<usize> = found
        .pixels
        .iter()
        .map(|i| {
            (0..3)
                .find(|k| shares.get(*i, *k) == 1.0)
                .expect("a pure pixel")
        })
        .collect();
    for i in 0..exact.rows {
        for (k, m) in material.iter().enumerate() {
            let gap = (found.abundances.get(i, k) - shares.get(i, *m)).abs();
            assert!(gap < 1e-7, "pixel {i}: {gap:e}");
        }
        assert!(found.residual[i] < 1e-7);
    }
    // In other units it is the same image.
    let units = Mat::new(48, 15, exact.data.iter().map(|v| v * 1e6).collect()).unwrap();
    let other = of(&units, None, &defaults);
    assert_eq!(other.pixels, found.pixels);
    assert!(max_abs_diff(&other.abundances.data, &found.abundances.data) < 1e-9);
    // What stands in a pixel that is left out does not matter; the rows keep their numbers.
    let mut damaged = exact.clone();
    damaged.row_mut(0).fill(f64::NAN);
    damaged.row_mut(5).fill(1e9);
    let mask: Vec<bool> = (0..48).map(|i| i != 0 && i != 5).collect();
    let rest = of(&damaged, Some(&mask), &defaults);
    assert_eq!(rest.pixels, found.pixels);
    assert!(rest.residual[0].is_nan() && rest.abundances.row(5).iter().all(|v| v.is_nan()));
    assert!(max_abs_diff(rest.abundances.row(6), found.abundances.row(6)) < 1e-7);
}

#[test]
fn unmixing_refuses() {
    let fixture = load("imaging_reference.json");
    let x = matrix(&fixture["image"]["exact"]);
    let id = |x: &Mat, count, mask: Option<&[bool]>, options: &UnmixingOptions| {
        unmix_successive_projection(x, count, mask, options)
            .unwrap_err()
            .id
            .to_string()
    };
    let defaults = UnmixingOptions::default();
    // Three materials without noise: no fourth; and more than there are bands or pixels.
    assert_eq!(id(&x, 4, None, &defaults), "patworks:detection:Rank");
    assert_eq!(id(&x, 16, None, &defaults), "patworks:detection:Rank");
    assert_eq!(
        id(&x, 1, Some(&[false; 48]), &defaults),
        "patworks:detection:Rank"
    );
    assert_eq!(
        id(&x, 1, Some(&[true; 47]), &defaults),
        "patworks:detection:Mask"
    );
    assert_eq!(
        id(&Mat::zeros(4, 3), 1, None, &defaults),
        "patworks:detection:Rank"
    );
    let large = Mat::new(48, 15, x.data.iter().map(|v| v * 1e200).collect()).unwrap();
    assert_eq!(
        id(&large, 1, None, &defaults),
        "MATLAB:validators:mustBeFinite"
    );
}

/// Spectra (and those of a second image) and targets of a case of the reference.
fn detection_data(case: &Value, fixture: &Value) -> (Mat, Option<Mat>, Mat) {
    let count = case["targets"].as_u64().unwrap() as usize;
    let first = |m: Mat| m.select_rows(&(0..count).collect::<Vec<_>>());
    match case["data"].as_str().unwrap() {
        "patworks" => {
            let scene = &load("imaging_patworks.json")["targetDetection"]["scene"];
            (matrix(&scene["X"]), None, first(matrix(&scene["targets"])))
        }
        "image" => {
            let images = &fixture["images"];
            (
                matrix(&images["first"]["X"]),
                Some(matrix(&images["second"]["X"])),
                first(matrix(&images["targets"])),
            )
        }
        _ => {
            let beer = matrix(&load_beer()["calibration"]["X"]);
            let bands = beer.cols.div_ceil(8);
            let narrow: Vec<f64> = (0..bands)
                .map(|j| {
                    let position = -1.0 + 2.0 * j as f64 / (bands - 1) as f64;
                    (-((position - 0.2) / 0.03).powi(2)).exp()
                })
                .collect();
            let mut x = Mat::zeros(beer.rows, bands);
            for i in 0..beer.rows {
                for j in 0..bands {
                    x.data[i * bands + j] = beer.get(i, 8 * j);
                }
            }
            for i in flat(&fixture["images"]["planted"]) {
                let row = x.row_mut(i as usize);
                let share = 0.04 * row.iter().sum::<f64>() / narrow.iter().sum::<f64>();
                row.iter_mut()
                    .zip(&narrow)
                    .for_each(|(v, b)| *v += share * b);
            }
            (x, None, Mat::new(1, bands, narrow).unwrap())
        }
    }
}

fn detection_options(given: &Value) -> TargetOptions {
    let mut o = TargetOptions::default();
    for (name, value) in given.as_object().unwrap() {
        let v = value.as_f64().unwrap_or(f64::NAN);
        match name.as_str() {
            "k" => o.clutter_components = v as usize,
            "weighted" => o.weighted = value.as_bool().unwrap(),
            "condition" => o.max_condition = v,
            "low" => o.low_threshold = v,
            "high" => o.high_threshold = v,
            "confidence" => o.confidence = v,
            "limit" => o.max_iterations = v as usize,
            other => panic!("{other}"),
        }
    }
    o
}

/// The calls and numbers of one image against the reference's; gives the largest gaps.
fn assert_scene(name: &str, found: &Scene, expected: &Value) -> [f64; 3] {
    let targets = found.scores.cols;
    for (j, calls) in expected["calls"].as_array().unwrap().iter().enumerate() {
        let text: String = (0..found.q.len())
            .map(|i| char::from(b'0' + found.classes[i * targets + j]))
            .collect();
        assert_eq!(text, calls.as_str().unwrap(), "{name}, target {j}");
    }
    for (i, class) in found.pixel_class.iter().enumerate() {
        let row = &found.classes[i * targets..(i + 1) * targets];
        assert_eq!(class, row.iter().max().unwrap(), "{name}, pixel {i}");
    }
    let score = flat(&expected["scores"]);
    let largest = score.iter().fold(1.0f64, |m, v| m.max(v.abs()));
    let limit = found.q.iter().fold(0.0f64, |m, v| m.max(*v));
    [
        max_abs_diff(&found.contributions.data, &flat(&expected["contributions"])),
        max_abs_diff(&found.scores.data, &score) / largest,
        max_abs_diff(&found.q, &flat(&expected["q"])) / limit,
    ]
}

#[test]
fn detection_of_the_dense_covariance() {
    let fixture = load("imaging_reference.json");
    for case in fixture["targetDetection"].as_array().unwrap() {
        let name = format!("{}, {}", case["data"], case["name"]);
        let (x, fresh, targets) = detection_data(case, &fixture);
        let options = detection_options(&case["options"]);
        let found = iterative_target_detection(x, &targets, None, &options).unwrap();
        let mut worst = assert_scene(&name, &found.scene, case);
        if let Some(expected) = case.get("fresh") {
            let scored = apply_target_detection(&found.model, fresh.unwrap(), None).unwrap();
            let other = assert_scene(&name, &scored, expected);
            worst = std::array::from_fn(|k| worst[k].max(other[k]));
        }
        let limit = case["qLimit"].as_f64().unwrap();
        let relative = |found: f64, expected: f64| (found - expected).abs() / expected.abs();
        let model = &found.model;
        let sd = flat(&case["clutterSD"]);
        let mean = max_abs_diff(&model.clutter_mean, &flat(&case["clutterMean"]));
        println!(
            "{name}: amounts {:.1e}, scores {:.1e}, Q {:.1e}, its limit {:.1e}, blanks {:.1e}",
            worst[0],
            worst[1],
            worst[2],
            relative(model.q_limit, limit),
            mean / sd[0]
        );
        assert!(worst.iter().all(|gap| *gap < 1e-9), "{name}: {worst:?}");
        assert!(relative(model.q_limit, limit) < 1e-9, "{name}");
        for (j, sd) in sd.iter().enumerate() {
            assert!(relative(model.clutter_sd[j], *sd) < 1e-9, "{name}");
            assert!(mean < 1e-9 * sd, "{name}");
            assert_eq!(model.score_scale[j], model.clutter_sd[j], "{name}");
        }
        let clutter: Vec<f64> = (0..found.model_clutter.len())
            .filter(|i| found.model_clutter[*i])
            .map(|i| i as f64)
            .collect();
        assert_eq!(clutter, flat(&case["clutter"]), "{name}");
        let history = case["history"].as_array().unwrap();
        assert_eq!(found.history.len(), history.len(), "{name}");
        for (pass, expected) in found.history.iter().zip(history) {
            let expected = flat(expected);
            let counts = [pass.fitted_clutter, pass.retained_clutter, pass.no_calls];
            assert_eq!(counts.map(|v| v as f64), expected[..3], "{name}");
            assert!(relative(pass.q_limit, expected[3]) < 1e-9, "{name}");
        }
        // The reference says why the passes ended; that a last fit makes the calls agree is "stable" too.
        let reason = case["stopReason"].as_str().unwrap();
        assert_eq!(found.final_refit, reason == "iteration-limit", "{name}");
        let same = (0..found.model_clutter.len())
            .all(|i| found.model_clutter[i] == (found.scene.pixel_class[i] == CLUTTER));
        assert_eq!(found.converged, same, "{name}");
        let expected = match reason {
            _ if same => StopReason::Stable,
            "insufficient-clutter" => StopReason::InsufficientClutter,
            _ => StopReason::IterationLimit,
        };
        assert_eq!(found.stop_reason, expected, "{name}");
    }
}

/// Background (1, 0, 0) that varies by d in the second band, or in the third.
fn detection_by_hand(d: f64) -> (Mat, Mat) {
    let e = 1.0 - d;
    let x = vec![e, d, 0.0, e, -d, 0.0, e, 0.0, d, e, 0.0, -d];
    (
        Mat::new(4, 3, x).unwrap(),
        // (Divided by the sum of its values it is 1/2, 1/2, 0.)
        Mat::new(1, 3, vec![3.0, 3.0, 0.0]).unwrap(),
    )
}

#[test]
fn detection_by_hand_calculation() {
    let d = 0.01;
    let (x, target) = detection_by_hand(d);
    // The background direction is the first band, by symmetry. Beside it the target is 1/2 in the
    // second, so a pixel's amount is twice its second value: 2d, -2d, 0, 0, whose SD is 2d sqrt(2/3).
    // Left over: 0, d2, d2, d2. Second moments d2 and 2 d2: theta = 3, 5, 9 and h0 = 1 - 54/75.
    let sd = 2.0 * d * (2.0f64 / 3.0).sqrt();
    let (z, h) = (3.090232306167813, 1.0 - 54.0 / 75.0);
    let limit =
        3.0 * (1.0 + z * h * 10f64.sqrt() / 3.0 + 5.0 * h * (h - 1.0) / 9.0f64).powf(1.0 / h);
    // Both directions vary alike, so els-gls gives both the weight 1/sqrt(10), and Q is a tenth.
    for (weighted, tenth) in [(false, 1.0), (true, 0.1)] {
        let options = TargetOptions {
            weighted,
            ..TargetOptions::default()
        };
        let found = iterative_target_detection(x.clone(), &target, None, &options).unwrap();
        let near = |a: &[f64], b: &[f64]| assert_close("by hand", a, b, 1e-14, 1e-12);
        near(&found.scene.contributions.data, &[2.0 * d, 0.0, 0.0, 0.0]);
        near(&found.model.clutter_mean, &[0.0]);
        near(&found.model.clutter_sd, &[sd]);
        near(&found.scene.scores.data, &[2.0 * d / sd, 0.0, 0.0, 0.0]);
        let q = tenth * d * d;
        for (a, b) in found.scene.q.iter().zip([0.0, q, q, q]) {
            assert!((a - b).abs() < 1e-12 * q, "{a} and {b}");
        }
        near(&[found.model.q_limit / (tenth * d * d)], &[limit / 4.0]);
        assert_eq!(found.scene.pixel_class, [CLUTTER; 4]);
        assert!(found.converged && !found.final_refit && found.history.len() == 1);

        // The target itself, in any intensity, has the amount 1; its negative none, and all of it is left.
        let image = Mat::new(2, 3, vec![7.0, 7.0, 0.0, 0.5, -0.5, 0.0]).unwrap();
        let scored = apply_target_detection(&found.model, image, None).unwrap();
        near(&scored.contributions.data, &[1.0, 0.0]);
        near(&scored.scores.data, &[1.0 / sd, 0.0]);
        near(&[scored.q[1]], &[tenth / 4.0]);
        assert_eq!(scored.pixel_class, [DETECTED, NO_CALL]);
    }
}

#[test]
fn detection_keeps_what_does_not_matter() {
    let fixture = load("imaging_reference.json");
    let images = &fixture["images"];
    let (x, targets) = (matrix(&images["first"]["X"]), matrix(&images["targets"]));
    let options = TargetOptions {
        clutter_components: 2,
        ..TargetOptions::default()
    };
    let of = |x: &Mat, mask: Option<&[bool]>| {
        iterative_target_detection(x.clone(), &targets, mask, &options).unwrap()
    };
    let plain = of(&x, None);
    // Every pixel by its own power of ten, also where a sum of the values would overflow.
    let mut units = x.clone();
    for i in 0..x.rows {
        let by = 10f64.powi(if i == 0 { 308 } else { (i % 9) as i32 - 200 });
        units.row_mut(i).iter_mut().for_each(|v| *v *= by);
    }
    let other = of(&units, None);
    assert_eq!(other.scene.classes, plain.scene.classes);
    assert!(
        max_abs_diff(
            &other.scene.contributions.data,
            &plain.scene.contributions.data
        ) < 1e-12
    );
    // A pixel that is left out may hold anything, and the others are as if it were not there.
    let mask: Vec<bool> = (0..x.rows).map(|i| i % 7 != 3).collect();
    let mut damaged = x.clone();
    for i in (3..x.rows).step_by(7) {
        damaged
            .row_mut(i)
            .fill(if i % 2 == 0 { f64::NAN } else { 0.0 });
    }
    let used: Vec<usize> = (0..x.rows).filter(|i| mask[*i]).collect();
    let (masked, alone) = (of(&damaged, Some(&mask)), of(&x.select_rows(&used), None));
    assert_eq!(
        masked.scene.scores.select_rows(&used).data,
        alone.scene.scores.data
    );
    assert_eq!(masked.model.q_limit, alone.model.q_limit);
    for i in (0..x.rows).filter(|i| !mask[*i]) {
        assert_eq!(masked.scene.classes[2 * i..2 * i + 2], [EXCLUDED; 2]);
        assert_eq!(masked.scene.pixel_class[i], EXCLUDED);
        assert!(masked.scene.q[i].is_nan() && masked.scene.scores.get(i, 1).is_nan());
        assert!(!masked.model_clutter[i]);
    }
    // With the model of the image, its pixels get the same numbers; the calls are those of the last pass alone.
    let scored = apply_target_detection(&plain.model, x.clone(), None).unwrap();
    assert_eq!(scored.scores.data, plain.scene.scores.data);
    assert_eq!(scored.q, plain.scene.q);
    for (now, all) in scored.pixel_class.iter().zip(&plain.scene.pixel_class) {
        assert!(now <= all);
    }
    // An image without a pixel in use has nothing to call.
    let nothing =
        apply_target_detection(&plain.model, damaged, Some(&vec![false; x.rows])).unwrap();
    assert!(nothing.pixel_class.iter().all(|c| *c == EXCLUDED));
}

#[test]
fn detection_refuses() {
    let (x, target) = detection_by_hand(0.01);
    let defaults = TargetOptions::default();
    let id = |x: &Mat, targets: &Mat, mask: Option<&[bool]>, options: &TargetOptions| {
        iterative_target_detection(x.clone(), targets, mask, options)
            .unwrap_err()
            .id
            .to_string()
    };
    let of = |id: &str| format!("patworks:detection:{id}");
    assert_eq!(
        id(&x, &Mat::zeros(1, 2), None, &defaults),
        of("BandMismatch")
    );
    assert_eq!(
        id(&x, &Mat::zeros(1, 3), None, &defaults),
        of("ZeroSpectrum")
    );
    assert_eq!(
        id(&x, &target, Some(&[true; 3]), &defaults),
        of("InvalidMask")
    );
    let two = [true, true, false, false];
    assert_eq!(
        id(&x, &target, Some(&two), &defaults),
        of("InsufficientData")
    );
    let crossed = TargetOptions {
        high_threshold: 2.5,
        ..defaults.clone()
    };
    assert_eq!(id(&x, &target, None, &crossed), of("InvalidThresholds"));
    // The background itself as the target.
    let same = Mat::new(1, 3, vec![2.0, 0.0, 0.0]).unwrap();
    assert_eq!(id(&x, &same, None, &defaults), of("UnidentifiableTargets"));
    // Pixels that are all alike have one direction, not two.
    let alike = Mat::new(5, 4, [1.0, 2.0, 3.0, 4.0].repeat(5)).unwrap();
    let wide = Mat::new(1, 4, vec![4.0, 1.0, 1.0, 1.0]).unwrap();
    let both = TargetOptions {
        clutter_components: 2,
        ..defaults.clone()
    };
    assert_eq!(id(&alike, &wide, None, &both), of("ClutterRank"));
}

/// Strips of lines: the rows that `lines` (from 0) of an image of `height` lines are, column by column.
fn strip(x: &Mat, height: usize, lines: std::ops::Range<usize>) -> Mat {
    let width = x.rows / height;
    let rows: Vec<usize> = (0..width)
        .flat_map(|pixel| lines.clone().map(move |line| line + height * pixel))
        .collect();
    x.select_rows(&rows)
}

#[test]
fn streaming_of_every_line_at_once() {
    let fixture = load("imaging_reference.json");
    let lines = fixture["scan"]["lines"].as_array().unwrap();
    for case in fixture["streaming"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let given = &case["options"];
        let number = |key: &str, default: f64| given[key].as_f64().unwrap_or(default);
        let options = RxOptions {
            num_projections: number("projections", 8.0) as usize,
            momentum: number("momentum", 0.1),
            warmup_lines: number("warmup", 10.0) as usize,
            regularization: number("ridge", 1e-6),
            seed: number("seed", 380.0) as u32,
            update_limit: number("limit", f64::INFINITY),
        };
        let bands = case["bands"].as_u64().unwrap() as usize;
        // The fixture has a line after the other; an image goes down its columns.
        let mut x = Mat::zeros(lines.len() * 12, bands);
        for (line, pixels) in lines.iter().enumerate() {
            let pixels = matrix(pixels);
            for pixel in 0..12 {
                let row = x.row_mut(line + lines.len() * pixel);
                row.copy_from_slice(&pixels.row(pixel)[..bands]);
            }
        }
        let mut detector = StreamingRx::new(options.clone()).unwrap();
        let distances = detector.score(&x, lines.len()).unwrap();
        let expected = matrix(&case["distances"]);
        let by_column: Vec<f64> = (0..12).flat_map(|pixel| expected.column(pixel)).collect();
        let largest = by_column.iter().fold(0.0f64, |m, v| m.max(*v));
        let gap = max_abs_diff(&distances, &by_column) / largest;
        let Background {
            projection,
            mean,
            covariance,
        } = detector.background().unwrap();
        let state = [
            max_abs_diff(&projection.data, &flat(&case["projection"])),
            max_abs_diff(mean, &flat(&case["mean"])),
            max_abs_diff(&covariance.data, &flat(&case["covariance"])),
        ];
        println!(
            "{name}: distances {gap:.1e}, projection, mean and covariance {:.1e} {:.1e} {:.1e}",
            state[0], state[1], state[2]
        );
        assert!(gap < 1e-9, "{name}: {gap:e}");
        assert!(state.iter().all(|gap| *gap < 1e-12), "{name}: {state:?}");
        assert_eq!(detector.lines_seen(), lines.len());

        // In strips, with the detector put together anew from its parts between them.
        let mut detector = StreamingRx::new(options.clone()).unwrap();
        for lines in [0..1, 1..4, 4..11, 11..16] {
            let given = strip(&x, 16, lines.clone());
            let found = detector.score(&given, lines.len()).unwrap();
            for (k, row) in found.iter().enumerate() {
                let (line, pixel) = (lines.start + k % lines.len(), k / lines.len());
                let whole = distances[line + 16 * pixel];
                assert!(*row == whole || (row.is_nan() && whole.is_nan()), "{name}");
            }
            let background = detector.background().cloned();
            let seen = detector.lines_seen();
            detector = StreamingRx::resume(options.clone(), background, seen).unwrap();
        }
    }
}

#[test]
fn streaming_by_hand_calculation() {
    // One line of three pixels: mean (1, 2), covariance ((1, 0.5), (0.5, 1)), of which 1 is added to the variances.
    let line = Mat::new(3, 2, vec![0.0, 1.0, 1.0, 3.0, 2.0, 2.0]).unwrap();
    let options = RxOptions {
        warmup_lines: 1,
        momentum: 0.25,
        regularization: 1.0,
        update_limit: 1.0,
        ..RxOptions::default()
    };
    let mut detector = StreamingRx::new(options).unwrap();
    assert!(detector.score(&line, 1).unwrap().iter().all(|v| v.is_nan()));
    let Background {
        mean, covariance, ..
    } = detector.background().unwrap();
    assert_close("mean", mean, &[1.0, 2.0], 1e-15, 0.0);
    assert_close(
        "covariance",
        &covariance.data,
        &[1.0, 0.5, 0.5, 1.0],
        1e-15,
        0.0,
    );
    // The inverse of ((2, 0.5), (0.5, 2)) is ((2, -0.5), (-0.5, 2)) / 3.75.
    let next = Mat::new(3, 2, vec![1.0, 2.0, 2.0, 2.0, 4.0, 2.0]).unwrap();
    let found = detector.score(&next, 1).unwrap();
    let expected = [0.0, (2.0f64 / 3.75).sqrt(), (18.0f64 / 3.75).sqrt()];
    assert_close("distances", &found, &expected, 1e-15, 1e-14);
    // The third pixel is farther than 1; the two others have mean (1.5, 2) and covariance ((0.5, 0), (0, 0)).
    let Background {
        mean, covariance, ..
    } = detector.background().unwrap();
    assert_close("mean", mean, &[1.125, 2.0], 1e-15, 0.0);
    assert_close(
        "covariance",
        &covariance.data,
        &[0.875, 0.375, 0.375, 0.75],
        1e-15,
        0.0,
    );
    // Two far pixels change nothing but the count of the lines.
    let far = Mat::new(3, 2, vec![90.0, 2.0, 1.0, 90.0, 1.0, 2.0]).unwrap();
    detector.score(&far, 1).unwrap();
    assert_eq!(detector.background().unwrap().mean, [1.125, 2.0]);
    assert_eq!(detector.lines_seen(), 3);
}

#[test]
fn streaming_refuses() {
    let id = |detector: &mut StreamingRx, x: &Mat, height| {
        detector.score(x, height).unwrap_err().id.to_string()
    };
    let new = || StreamingRx::new(RxOptions::default()).unwrap();
    let x = Mat::new(4, 2, vec![1.0, 2.0, 2.0, 1.0, 3.0, 5.0, 4.0, 4.0]).unwrap();
    assert_eq!(id(&mut new(), &x, 4), "patworks:detection:Line");
    assert_eq!(id(&mut new(), &x, 3), "patworks:detection:Line");
    let mut detector = new();
    detector.score(&x, 1).unwrap();
    assert_eq!(
        id(&mut detector, &Mat::zeros(4, 3), 1),
        "patworks:detection:Bands"
    );
    assert_eq!(detector.lines_seen(), 1);
    // A regularization that is lost beside the variances: no inverse, and the detector stays as it was.
    // (Two bands that say the same: their covariance is 2^80 everywhere.)
    let c = 2f64.powi(40);
    let large = Mat::new(3, 2, vec![c, c, -c, -c, 0.0, 0.0]).unwrap();
    let mut detector = StreamingRx::new(RxOptions {
        warmup_lines: 1,
        ..RxOptions::default()
    })
    .unwrap();
    detector.score(&large, 1).unwrap();
    assert_eq!(id(&mut detector, &large, 1), "MATLAB:posdef");
    assert_eq!(detector.lines_seen(), 1);
    for options in [
        RxOptions {
            momentum: 1.5,
            ..RxOptions::default()
        },
        RxOptions {
            update_limit: f64::NAN,
            ..RxOptions::default()
        },
    ] {
        assert!(StreamingRx::new(options).is_err());
    }
}
