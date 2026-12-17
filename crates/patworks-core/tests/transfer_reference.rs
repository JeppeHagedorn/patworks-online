//! Calibration transfer (DS, PDS, SST) and axis resampling against two
//! references:
//!
//! - `transfer_patworks.json` (tools/extract_transfer_fixtures.py): every
//!   "adaptation_*" case of PATworks' upstream_reference.json, held to
//!   ReferenceTest.m's tolerances (AbsTol per case, RelTol 1e-8), and the hand
//!   cases of AdaptationTest.m, AdvancedTransferTest.m, AxisAndBugFixesTest.m
//!   and NativeReviewContractsTest.m with the tests' own tolerances, errors
//!   and warnings.
//! - `transfer_reference.json` (tools/make_transfer_reference.py): an
//!   independent NumPy/SciPy implementation of the papers on synthetic paired
//!   instruments and on beer with a simulated second instrument.
//!
//! The reference helpers (subtractReference and the like) are elementwise
//! JavaScript in web/patworks.js and are checked by tools/check_transfer.mjs.

mod common;

use common::{flat, load, matrix};
use patworks_core::interpolate::{Fill, Interpolator, Method};
use patworks_core::transfer::{DsOptions, PdsOptions, SstOptions, Transfer};
use patworks_core::{Mat, Pls};
use serde_json::Value;

fn option<'a>(options: &'a Value, key: &str) -> Option<&'a Value> {
    options
        .as_object()
        .unwrap()
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v)
}

fn flag(options: &Value, key: &str, default: bool) -> bool {
    option(options, key).map_or(default, |v| v.as_bool().unwrap())
}

fn count(options: &Value, key: &str, default: usize) -> usize {
    option(options, key).map_or(default, |v| v.as_f64().unwrap() as usize)
}

fn fit(
    method: &str,
    options: &Value,
    secondary: &Mat,
    primary: &Mat,
) -> patworks_core::Result<Transfer> {
    match method {
        "DirectStandardization" => Transfer::direct(
            secondary,
            primary,
            DsOptions {
                background_correction: flag(options, "BackgroundCorrection", false),
            },
        ),
        "PiecewiseDirectStandardization" => {
            if let Some(storage) = option(options, "Storage") {
                assert!(matches!(storage.as_str(), Some("dense" | "band")));
            }
            let d = PdsOptions::default();
            Transfer::piecewise(
                secondary,
                primary,
                PdsOptions {
                    window_length: count(options, "WindowLength", d.window_length),
                    num_components: count(options, "NumComponents", d.num_components),
                    scale: flag(options, "Scale", d.scale),
                    pooling_window: count(options, "PoolingWindow", d.pooling_window),
                    background_correction: flag(
                        options,
                        "BackgroundCorrection",
                        d.background_correction,
                    ),
                },
            )
        }
        "SpectralSpaceTransform" => {
            let d = SstOptions::default();
            Transfer::spectral_space(
                secondary,
                primary,
                SstOptions {
                    num_components: count(options, "NumComponents", d.num_components),
                    with_mean: flag(options, "WithMean", d.with_mean),
                    with_std: flag(options, "WithStd", d.with_std),
                },
            )
        }
        other => panic!("unknown method {other}"),
    }
}

/// MATLAB verifyEqual: each element within AbsTol or within RelTol.
fn compare(what: &str, actual: &[f64], expected: &[f64], abs_tol: f64, rel_tol: f64) -> f64 {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    let mut worst = 0.0f64;
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        if e.is_nan() {
            assert!(a.is_nan(), "{what}[{k}]: expected NaN, got {a}");
            continue;
        }
        let d = (a - e).abs();
        assert!(
            d <= abs_tol || d <= rel_tol * e.abs(),
            "{what}[{k}]: {a} vs {e} (|d| = {d:e}, AbsTol {abs_tol:e}, RelTol {rel_tol:e})"
        );
        worst = worst.max(d);
    }
    worst
}

fn largest_abs(values: &[f64]) -> f64 {
    values.iter().fold(0.0f64, |m, v| m.max(v.abs()))
}

#[test]
fn patworks_transfer_cases() {
    let fixture = load("transfer_patworks.json");
    let cases = fixture["transfer"].as_array().unwrap();
    assert_eq!(cases.len(), 44);
    let (mut worst_upstream, mut worst_hand) = (0.0f64, 0.0f64);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let method = case["method"].as_str().unwrap();
        let secondary = matrix(&case["secondary"]);
        let primary = matrix(&case["primary"]);
        let result = fit(method, &case["options"], &secondary, &primary);
        if let Some(id) = case.get("error").and_then(Value::as_str) {
            let error = result.expect_err(name);
            assert_eq!(error.id, id, "{name}: {}", error.message);
            continue;
        }
        let fitted = result.unwrap_or_else(|e| panic!("{name}: {e}"));
        if let Some(text) = case.get("warning").and_then(Value::as_str) {
            assert!(
                fitted.warnings.iter().any(|w| w.contains(text)),
                "{name}: no warning containing {text:?} in {:?}",
                fitted.warnings
            );
        } else {
            assert!(fitted.warnings.is_empty(), "{name}: {:?}", fitted.warnings);
        }
        if case.get("biasZero").and_then(Value::as_bool) == Some(true) {
            assert!(fitted.bias.iter().all(|b| *b == 0.0), "{name}: bias");
        }
        if let Some(rank) = case.get("rank").and_then(Value::as_u64) {
            match &fitted.map {
                patworks_core::transfer::TransferMap::Direct { v, .. } => {
                    assert_eq!(v.cols, rank as usize)
                }
                _ => panic!("{name}: not DS"),
            }
        }
        let upstream = case["source"]["file"] == "tests/fixtures/upstream_reference.json";
        for (k, apply) in case["apply"].as_array().unwrap().iter().enumerate() {
            let x = matrix(&apply["X"]);
            let expected = flat(&apply["expected"]);
            let actual = fitted.transform(&x).unwrap();
            let d = compare(
                &format!("{name} apply {k}"),
                &actual.data,
                &expected,
                case["absTol"].as_f64().unwrap(),
                case["relTol"].as_f64().unwrap(),
            );
            // The dense map gives the same numbers (rounding only).
            let dense = fitted.dense().unwrap();
            for i in 0..x.rows {
                for j in 0..x.cols {
                    let value: f64 = (0..x.cols)
                        .map(|l| x.get(i, l) * dense.get(l, j))
                        .sum::<f64>()
                        + fitted.bias[j];
                    let scale = largest_abs(&expected).max(1.0);
                    assert!(
                        (value - actual.get(i, j)).abs() <= 1e-12 * scale,
                        "{name}: dense map"
                    );
                }
            }
            if upstream {
                worst_upstream = worst_upstream.max(d);
            } else {
                worst_hand = worst_hand.max(d);
            }
        }
    }
    let skipped = fixture["skipped"].as_array().unwrap();
    assert_eq!(
        skipped.len(),
        3,
        "only the three identity cases are skipped"
    );
    println!("PATworks transfer cases: worst |difference| upstream {worst_upstream:.2e}, hand cases {worst_hand:.2e}");
}

fn fill(value: &Value) -> Fill {
    match value {
        Value::String(s) if s == "end" => Fill::End,
        Value::String(s) if s == "nan" => Fill::Value(f64::NAN),
        other => Fill::Value(other.as_f64().unwrap()),
    }
}

fn run_interpolation(case: &Value) -> patworks_core::Result<Mat> {
    let common = flat(&case["common"]);
    let method = Method::parse(case["method"].as_str().unwrap())?;
    let interpolator =
        Interpolator::new(common, method, fill(&case["left"]), fill(&case["right"]))?;
    let x = matrix(&case["X"]);
    interpolator.transform(&x, &flat(&case["axis"]))
}

#[test]
fn patworks_interpolation_cases() {
    let fixture = load("transfer_patworks.json");
    let cases = fixture["interpolation"].as_array().unwrap();
    assert_eq!(cases.len(), 39);
    let mut worst = 0.0f64;
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let result = run_interpolation(case);
        if let Some(id) = case.get("error").and_then(Value::as_str) {
            assert_eq!(result.expect_err(name).id, id, "{name}");
            continue;
        }
        let actual = result.unwrap_or_else(|e| panic!("{name}: {e}"));
        let rel = case.get("relTol").and_then(Value::as_f64).unwrap_or(0.0);
        worst = worst.max(compare(
            name,
            &actual.data,
            &flat(&case["expected"]),
            case["absTol"].as_f64().unwrap(),
            rel,
        ));
    }
    println!("PATworks interpolation cases: worst |difference| {worst:.2e}");
}

#[test]
fn independent_interpolation_cases() {
    let fixture = load("transfer_reference.json");
    let mut worst = 0.0f64;
    for case in fixture["interpolation"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let actual = run_interpolation(case).unwrap_or_else(|e| panic!("{name}: {e}"));
        let expected = flat(&case["expected"]);
        // Same algorithms in a different order of operations (SciPy's
        // spline solve and polynomial form): relative rounding agreement.
        let scale = largest_abs(&expected).max(1.0);
        worst = worst.max(compare(name, &actual.data, &expected, 1e-12 * scale, 0.0) / scale);
    }
    println!("independent interpolation cases: worst relative difference {worst:.2e}");
}

#[test]
fn independent_transfer_cases() {
    let fixture = load("transfer_reference.json");
    let data = &fixture["synthetic"];
    let secondary = matrix(&data["transferSecondary"]);
    let primary = matrix(&data["transferPrimary"]);
    let test = matrix(&data["testSecondary"]);
    let mut worst = 0.0f64;
    for case in fixture["transfer"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let fitted = fit(
            case["method"].as_str().unwrap(),
            &case["options"],
            &secondary,
            &primary,
        )
        .unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(fitted.warnings.is_empty(), "{name}: {:?}", fitted.warnings);
        let actual = fitted.transform(&test).unwrap();
        let expected = flat(&case["expected"]);
        // Spectra of order 1. The NumPy reference solves the same least
        // squares by LAPACK's SVD (DS, SST) and by NIPALS (PDS) where the
        // port uses Jacobi SVD and IKPLS: agreement to rounding, amplified by
        // the conditioning of the 12 standards: 2e-13 seen, limit 1e-11.
        worst = worst.max(compare(name, &actual.data, &expected, 1e-11, 0.0));
    }
    println!("independent transfer cases: worst |difference| {worst:.2e}");
}

/// SNV of every row (population SD), as `snv()`.
fn snv(x: &Mat) -> Mat {
    patworks_core::snv(x).unwrap()
}

/// The fixture's simulated second instrument, rebuilt from its description
/// with the port's own linear interpolation (NumPy's interp: end values
/// repeated, so End fills).
fn second_instrument(x: &Mat, axis: &[f64], simulation: &Value) -> Mat {
    let shift = simulation["shiftNm"].as_f64().unwrap();
    let sd = simulation["broadeningSdChannels"].as_f64().unwrap();
    let half = simulation["kernelHalfWidth"].as_u64().unwrap() as isize;
    let gain = flat(&simulation["gain"]);
    let offset = simulation["offset"].as_f64().unwrap();
    let grid: Vec<f64> = axis.iter().map(|a| a - shift).collect();
    let shifted = Interpolator::new(grid, Method::Linear, Fill::End, Fill::End)
        .unwrap()
        .transform(x, axis)
        .unwrap();
    let mut kernel: Vec<f64> = (-half..=half)
        .map(|k| (-(k * k) as f64 / (2.0 * sd * sd)).exp())
        .collect();
    let total: f64 = kernel.iter().sum();
    kernel.iter_mut().for_each(|k| *k /= total);
    let p = axis.len();
    let mut out = Mat::zeros(x.rows, p);
    for i in 0..x.rows {
        let row = shifted.row(i);
        for j in 0..p {
            let mut value = 0.0;
            for (k, w) in kernel.iter().enumerate() {
                let index = (j as isize + k as isize - half).clamp(0, p as isize - 1) as usize;
                value += w * row[index];
            }
            let g = gain[0] + (gain[1] - gain[0]) * (axis[j] - axis[0]) / (axis[p - 1] - axis[0]);
            out.data[i * p + j] = value * g + offset;
        }
    }
    out
}

#[test]
fn beer_with_a_simulated_second_instrument() {
    let fixture = load("transfer_reference.json");
    let reference = &fixture["beer"];
    let beer = common::load_beer();
    let axis = flat(&beer["axis"]);
    let cal = matrix(&beer["calibration"]["X"]);
    let test = matrix(&beer["test"]["X"]);
    let y_cal = flat(&beer["calibration"]["y"]);
    let simulation = &reference["simulation"];
    let cal2 = second_instrument(&cal, &axis, simulation);
    let test2 = second_instrument(&test, &axis, simulation);
    // The re-simulation agrees with NumPy's (convolution order: rounding).
    compare(
        "secondary C1",
        cal2.row(0),
        &flat(&reference["secondaryC1"]),
        1e-14,
        0.0,
    );
    compare(
        "secondary T1",
        test2.row(0),
        &flat(&reference["secondaryT1"]),
        1e-14,
        0.0,
    );
    let standards: Vec<usize> = reference["standardIds"]
        .as_array()
        .unwrap()
        .iter()
        .map(|id| id.as_str().unwrap()[1..].parse::<usize>().unwrap() - 1)
        .collect();
    let s2 = cal2.select_rows(&standards);
    let s1 = cal.select_rows(&standards);
    let model = Pls::fit(&snv(&cal), &y_cal, 4, false).unwrap();
    let mut worst_mapped = 0.0f64;
    let mut worst_prediction = 0.0f64;
    for (key, result) in reference["results"].as_object().unwrap() {
        let mapped = if key == "none" {
            test2.clone()
        } else {
            fit(
                result["method"].as_str().unwrap(),
                &result["options"],
                &s2,
                &s1,
            )
            .unwrap()
            .transform(&test2)
            .unwrap()
        };
        let shown = mapped.select_rows(&[0, 1]);
        // Absorbances of order 1: rounding of two least-squares solvers
        // (2e-14 seen, limit 1e-12).
        worst_mapped = worst_mapped.max(compare(
            key,
            &shown.data,
            &flat(&result["mapped"]),
            1e-12,
            0.0,
        ));
        let predicted = model.predict(&snv(&mapped)).unwrap();
        // % Plato; IKPLS versus NIPALS on top of the transfer (7e-13 seen).
        worst_prediction = worst_prediction.max(compare(
            &format!("{key} predictions"),
            &predicted,
            &flat(&result["predictions"]),
            1e-10,
            0.0,
        ));
    }
    println!("beer, second instrument: worst |difference| mapped {worst_mapped:.2e}, predictions {worst_prediction:.2e} % Plato");
}

/// AdvancedTransferTest's doubleWindowPoolsShiftedWindows and
/// secondWindowOfOneIsPlainPDS on the synthetic standards (the MATLAB data
/// come from randn): the map of one variable is the PLS of the stacked
/// shifted windows, and PoolingWindow = 1 is plain PDS.
#[test]
fn double_window_is_a_pls_of_stacked_windows() {
    let fixture = load("transfer_reference.json");
    let data = &fixture["synthetic"];
    let xs = matrix(&data["transferSecondary"]);
    let xp = matrix(&data["transferPrimary"]);
    let (half, variable) = (5usize, 39usize); // MATLAB variable 40
    let options = PdsOptions {
        window_length: half,
        num_components: 3,
        scale: false,
        pooling_window: 3,
        background_correction: true,
    };
    let fitted = Transfer::piecewise(&xs, &xp, options).unwrap();
    let mut rows = Vec::new();
    let mut response = Vec::new();
    for neighbour in variable - 1..=variable + 1 {
        for i in 0..xs.rows {
            rows.extend_from_slice(&xs.row(i)[neighbour - half..=neighbour + half]);
            response.push(xp.get(i, neighbour));
        }
    }
    let predictors = Mat::new(response.len(), 2 * half + 1, rows).unwrap();
    let model = Pls::fit(&predictors, &response, 3, false).unwrap();
    let dense = fitted.dense().unwrap();
    for (k, c) in model.coef.iter().enumerate() {
        assert!((dense.get(variable - half + k, variable) - c).abs() < 1e-10);
    }
    let means = predictors.column_means();
    let bias = model.y_mean
        - means
            .iter()
            .zip(&model.coef)
            .map(|(m, c)| m * c)
            .sum::<f64>();
    assert!((fitted.bias[variable] - bias).abs() < 1e-10);

    let plain = Transfer::piecewise(
        &xs,
        &xp,
        PdsOptions {
            pooling_window: 1,
            ..options
        },
    )
    .unwrap();
    let explicit = Transfer::piecewise(
        &xs,
        &xp,
        PdsOptions {
            pooling_window: 1,
            background_correction: true,
            ..options
        },
    )
    .unwrap();
    assert_eq!(plain.dense().unwrap(), explicit.dense().unwrap());
    assert_eq!(plain.bias, explicit.bias);
}

#[test]
fn validation_follows_patworks() {
    let x = Mat::new(3, 2, vec![1., 2., 3., 4., 5., 7.]).unwrap();
    let nan = Mat::new(3, 2, vec![1., f64::NAN, 3., 4., 5., 7.]).unwrap();
    let id = |r: patworks_core::Result<Transfer>| r.unwrap_err().id;
    assert_eq!(
        id(Transfer::direct(
            &nan,
            &x,
            DsOptions {
                background_correction: false
            }
        )),
        "MATLAB:validators:mustBeFinite"
    );
    assert_eq!(
        id(Transfer::direct(
            &x,
            &nan,
            DsOptions {
                background_correction: false
            }
        )),
        "MATLAB:validators:mustBeFinite"
    );
    // NumComponents above the number of standards, checked before the window.
    let pds = PdsOptions {
        window_length: 5,
        num_components: 4,
        ..PdsOptions::default()
    };
    assert_eq!(
        id(Transfer::piecewise(&x, &x, pds)),
        "patworks:adaptation:TooManyComponents"
    );
    let sst = SstOptions {
        num_components: 4,
        ..SstOptions::default()
    };
    assert_eq!(
        id(Transfer::spectral_space(&x, &x, sst)),
        "patworks:adaptation:TooManyComponents"
    );
    // PDS with one standard: PATworks' PLS needs two samples.
    let one = Mat::new(1, 2, vec![1., 2.]).unwrap();
    let pds = PdsOptions {
        window_length: 1,
        num_components: 1,
        ..PdsOptions::default()
    };
    assert_eq!(
        id(Transfer::piecewise(&one, &one, pds)),
        "patworks:regression:TooFewSamples"
    );
    let fitted = Transfer::direct(
        &x,
        &x,
        DsOptions {
            background_correction: false,
        },
    )
    .unwrap();
    let wide = Mat::new(1, 3, vec![1., 2., 3.]).unwrap();
    assert_eq!(
        fitted.transform(&wide).unwrap_err().id,
        "patworks:estimator:FeatureMismatch"
    );
    // A one-point axis: linear repeats the value, the cubics need two points.
    let point = Mat::new(1, 1, vec![4.0]).unwrap();
    let linear = Interpolator::new(
        vec![0.0, 1.0, 2.0],
        Method::Linear,
        Fill::Value(-1.0),
        Fill::End,
    )
    .unwrap();
    assert_eq!(
        linear.transform(&point, &[1.0]).unwrap().data,
        vec![-1.0, 4.0, 4.0]
    );
    let cubic = Interpolator::new(vec![0.0, 1.0], Method::Cubic, Fill::End, Fill::End).unwrap();
    assert_eq!(
        cubic.transform(&point, &[1.0]).unwrap_err().id,
        "MATLAB:chckxy:NotEnoughPts"
    );
}

/// Review finding: with WithMean the centred standards have rank n - 1, so
/// NumComponents = n asks for a direction of a round-off singular value.
/// It is set to zero, so the map equals the one with n - 1 components
/// (before, Jacobi round-off chose a unit direction: 3.5e-3 apart on beer).
#[test]
fn sst_beyond_the_rank_equals_the_rank_map() {
    let beer = common::load_beer();
    let cal = matrix(&beer["calibration"]["X"]);
    let fixture = load("transfer_reference.json");
    let data = &fixture["synthetic"];
    let synthetic = (
        matrix(&data["transferSecondary"]),
        matrix(&data["transferPrimary"]),
    );
    let three = cal.select_rows(&[0, 1, 2]);
    let mut secondary = three.clone();
    for (k, v) in secondary.data.iter_mut().enumerate() {
        *v = 1.02 * *v + 0.01 + 1e-3 * (k as f64).sin();
    }
    for (x2, x1) in [(secondary, three), synthetic] {
        let n = x1.rows;
        let map = |k: usize| {
            let options = SstOptions {
                num_components: k,
                ..SstOptions::default()
            };
            let t = Transfer::spectral_space(&x2, &x1, options).unwrap();
            (t.dense().unwrap(), t.bias)
        };
        let (full, full_bias) = map(n);
        let (rank, rank_bias) = map(n - 1);
        let scale = largest_abs(&rank.data).max(1.0);
        let d = full
            .data
            .iter()
            .zip(&rank.data)
            .chain(full_bias.iter().zip(&rank_bias))
            .map(|(a, b)| (a - b).abs())
            .fold(0.0, f64::max);
        assert!(d <= 1e-12 * scale, "n = {n}: {d:e}");
    }
}

/// Review findings: maps too large for the engine are refused before
/// anything is allocated, and a pooling window near usize::MAX pools every
/// neighbour (it overflowed isize before).
#[test]
fn sizes_are_bounded_and_pooling_saturates() {
    let p = 6000; // 3.6e7 > 2^25 dense values
    let wide = Mat::new(3, p, (0..3 * p).map(|k| (k as f64 * 0.37).sin()).collect()).unwrap();
    let ds = Transfer::direct(
        &wide,
        &wide,
        DsOptions {
            background_correction: false,
        },
    )
    .unwrap();
    assert_eq!(ds.dense().unwrap_err().id, "patworks:adaptation:TooLarge");
    let pds = PdsOptions {
        window_length: usize::MAX,
        num_components: 1,
        ..PdsOptions::default()
    };
    assert_eq!(
        Transfer::piecewise(&wide, &wide, pds).unwrap_err().id,
        "patworks:adaptation:TooLarge"
    );
    let x = Mat::new(
        5,
        20,
        (0..100).map(|k| (k as f64 * 0.71).cos() + 2.0).collect(),
    )
    .unwrap();
    let y = Mat::new(
        5,
        20,
        (0..100).map(|k| (k as f64 * 0.53).sin() + 2.0).collect(),
    )
    .unwrap();
    let pooled = |pooling_window| {
        let options = PdsOptions {
            window_length: 3,
            num_components: 2,
            pooling_window,
            ..PdsOptions::default()
        };
        Transfer::piecewise(&x, &y, options).unwrap()
    };
    let all = pooled(41);
    for huge in [usize::MAX, (u32::MAX as usize) | 1] {
        let t = pooled(huge);
        assert_eq!(t.dense().unwrap(), all.dense().unwrap());
        assert_eq!(t.bias, all.bias);
    }
}
