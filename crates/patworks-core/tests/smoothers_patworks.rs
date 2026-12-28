//! The smoothers group (SplineBaseline, IModPolyBaseline, SNIPBaseline,
//! TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother,
//! ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC, OPLEC,
//! SpectralBandFeatures) against `smoothers_patworks.json`
//! (tools/extract_smoothers_fixtures.py): every SplineBaseline and
//! ModifiedSincFilter case of PATworks' upstream_reference.json, held to
//! ReferenceTest.m's tolerances (AbsTol per case, RelTol 1e-8), and the hand
//! cases of the MATLAB tests with their own tolerances and error ids.
//!
//! The independent NumPy/SciPy reference (smoothers_reference.json) is
//! checked through the WebAssembly module by tools/check_smoothers.mjs and
//! here by `independent_reference`.

mod common;

use common::{flat, load, matrix};
use patworks_core::json::Value as Json;
use patworks_core::smoothers::{wavelet_decompose, wavelet_filter, wavelet_reconstruct, Smoother};
use patworks_core::supervised_pipeline::Chain;
use patworks_core::Mat;
use serde_json::Value;

fn step_of(value: &Value) -> patworks_core::Result<Smoother> {
    Smoother::from_json(&Json::parse(&value.to_string()).unwrap())
}

fn axis_of(value: &Value) -> Option<Vec<f64>> {
    value.get("axis").map(flat)
}

/// The index axis 0..p-1 (reads as no axis), as the port's datasets give it.
fn index_axis(p: usize) -> Vec<f64> {
    (0..p).map(|j| j as f64).collect()
}

fn element(value: &Json, i: usize, j: usize) -> f64 {
    let row = &value.as_array().unwrap()[i];
    match row {
        Json::Array(items) => items[j].as_f64().unwrap_or(f64::NAN),
        other => {
            if let Some(b) = other.as_bool() {
                return if b { 1.0 } else { 0.0 };
            }
            assert_eq!(j, 0);
            other.as_f64().unwrap_or(f64::NAN)
        }
    }
}

fn detail_matrix(details: &Json, key: &str, rows: usize) -> Mat {
    let value = details.get_ci(key).unwrap();
    let items = value.as_array().unwrap();
    let cols = match &items[0] {
        Json::Array(r) => r.len(),
        _ => 1,
    };
    // A flat list of per-row values is a column.
    let mut out = Mat::zeros(rows, cols);
    for i in 0..rows {
        for j in 0..cols {
            let v = match &items[i] {
                Json::Array(r) => match &r[j] {
                    Json::Bool(b) => *b as u8 as f64,
                    other => other.as_f64().unwrap_or(f64::NAN),
                },
                Json::Bool(b) => *b as u8 as f64,
                other => other.as_f64().unwrap_or(f64::NAN),
            };
            out.data[i * cols + j] = v;
        }
    }
    let _ = element;
    out
}

/// A fixture matrix: nested rows, "fit" (the fit rows) or rows of beer.
fn resolve(value: &Value, fit: &Mat, beer: &Value) -> Mat {
    if value == "fit" {
        return fit.clone();
    }
    if let Some(role) = value.get("beer").and_then(Value::as_str) {
        let all = matrix(&beer[role]["X"]);
        let rows: Vec<usize> = flat(&value["rows"]).iter().map(|v| *v as usize).collect();
        return all.select_rows(&rows);
    }
    matrix(value)
}

/// Check every case of a fixture; returns the number checked.
fn run_cases(fixture: &Value) -> usize {
    let beer = common::load_beer();
    let mut checked = 0;
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let step = step_of(&case["step"]);
        if case["errorAt"] == "step" {
            assert_eq!(
                step.unwrap_err().id,
                case["error"].as_str().unwrap(),
                "{name}"
            );
            checked += 1;
            continue;
        }
        let step = step.unwrap_or_else(|e| panic!("{name}: {e}"));
        let x = resolve(&case["fit"]["X"], &Mat::zeros(0, 0), &beer);
        let y = case["fit"].get("y").map(flat).map(|v| Mat::new(v.len(), 1, v).unwrap());
        let axis = axis_of(&case["fit"]).unwrap_or_else(|| index_axis(x.cols));
        let fitted = step.fit(&x, y.as_ref(), Some(&axis));
        if case["errorAt"] == "fit" {
            assert_eq!(
                fitted.unwrap_err().id,
                case["error"].as_str().unwrap(),
                "{name}"
            );
            checked += 1;
            continue;
        }
        let fitted = fitted.unwrap_or_else(|e| panic!("{name}: {e}"));
        if case["errorAt"] == "transform" {
            let bad = matrix(&case["errorX"]);
            assert_eq!(
                fitted.transform(&bad).unwrap_err().id,
                case["error"].as_str().unwrap(),
                "{name}"
            );
        }
        let properties = fitted.properties();
        let property_tol = case
            .get("propertiesRelTol")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        if let Some(expected) = case.get("properties").and_then(Value::as_object) {
            for (key, value) in expected {
                let actual = properties
                    .get_ci(key)
                    .unwrap_or_else(|| panic!("{name}: {key}"));
                match value {
                    Value::Array(items) if items.iter().all(Value::is_string) => {
                        let got: Vec<&str> = actual
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|v| v.as_str().unwrap())
                            .collect();
                        let want: Vec<&str> = items.iter().map(|v| v.as_str().unwrap()).collect();
                        assert_eq!(got, want, "{name}: {key}");
                    }
                    _ => {
                        let got = actual
                            .as_f64_vec()
                            .or_else(|| actual.as_f64().map(|v| vec![v]))
                            .unwrap();
                        let want = flat(value);
                        assert_eq!(got.len(), want.len(), "{name}: {key}");
                        for (u, v) in got.iter().zip(&want) {
                            assert!(
                                (u - v).abs() <= property_tol * v.abs(),
                                "{name}: {key} {u} vs {v}"
                            );
                        }
                    }
                }
            }
        }
        if let Some(kernel) = case.get("kernel") {
            let k = properties.get_ci("Kernel").unwrap().as_f64_vec().unwrap();
            assert_eq!(
                k.len(),
                kernel["length"].as_f64().unwrap() as usize,
                "{name}"
            );
            let tol = kernel["symmetricAbsTol"].as_f64().unwrap();
            for j in 0..k.len() {
                assert!((k[j] - k[k.len() - 1 - j]).abs() <= tol, "{name}: symmetry");
            }
            assert!(
                (k.iter().sum::<f64>() - 1.0).abs() <= kernel["sumAbsTol"].as_f64().unwrap(),
                "{name}"
            );
        }
        if let Some(versus) = case.get("kernelVersus") {
            let other = step_of(&versus["step"])
                .unwrap()
                .fit(&x, None, Some(&axis))
                .unwrap();
            let a = properties.get_ci("Kernel").unwrap().as_f64_vec().unwrap();
            let b = other
                .properties()
                .get_ci("Kernel")
                .unwrap()
                .as_f64_vec()
                .unwrap();
            let difference: f64 = a
                .iter()
                .zip(&b)
                .map(|(u, v)| (u - v) * (u - v))
                .sum::<f64>()
                .sqrt();
            if let Some(min) = versus.get("minDifference") {
                assert!(difference > min.as_f64().unwrap(), "{name}: {difference}");
            }
            if let Some(max) = versus.get("maxDifference") {
                let worst = a
                    .iter()
                    .zip(&b)
                    .map(|(u, v)| (u - v).abs())
                    .fold(0.0, f64::max);
                assert!(worst <= max.as_f64().unwrap(), "{name}: {worst}");
            }
        }
        if let Some(same) = case.get("sameAs") {
            // The same result as the step fitted on the matrix in points.
            let other = step_of(same)
                .unwrap()
                .fit(&x, None, Some(&index_axis(x.cols)))
                .unwrap();
            assert_eq!(
                fitted.transform(&x).unwrap().data,
                other.transform(&x).unwrap().data,
                "{name}"
            );
        }
        for item in case["apply"].as_array().unwrap() {
            let xa = resolve(&item["X"], &x, &beer);
            let what = item["what"].as_str().unwrap();
            let actual = match what {
                "transform" => fitted.transform(&xa).unwrap(),
                "baseline" => fitted.baselines(&xa).unwrap(),
                other => {
                    let key = other.strip_prefix("details.").unwrap();
                    let details = fitted.details(&xa).unwrap();
                    detail_matrix(&details, key, xa.rows)
                }
            };
            let expected = matrix(&item["expected"]);
            let abs_tol = item["absTol"].as_f64().unwrap();
            let rel_tol = item["relTol"].as_f64().unwrap();
            let pick = |m: &Mat| -> Vec<f64> {
                let columns: Vec<usize> = if let Some(c) = item.get("columns") {
                    let c = flat(c);
                    (c[0] as usize..c[1] as usize).collect()
                } else if let Some(i) = item.get("indices") {
                    flat(i).iter().map(|v| *v as usize).collect()
                } else {
                    (0..m.cols).collect()
                };
                (0..m.rows)
                    .flat_map(|i| {
                        columns
                            .iter()
                            .map(move |&j| m.get(i, j))
                            .collect::<Vec<_>>()
                    })
                    .collect()
            };
            let a = pick(&actual);
            // Expected values cover either the whole row or just the picked columns.
            let e = if expected.cols == actual.cols {
                pick(&expected)
            } else {
                expected.data.clone()
            };
            assert_eq!(a.len(), e.len(), "{name}: {what} length");
            match item
                .get("relation")
                .and_then(Value::as_str)
                .unwrap_or("equal")
            {
                "atMost" => assert!(
                    a.iter().zip(&e).all(|(u, v)| u <= v),
                    "{name}: {what} atMost"
                ),
                "above" => assert!(a.iter().zip(&e).all(|(u, v)| u > v), "{name}: {what} above"),
                "proportional" => {
                    let ratios: Vec<f64> = a.iter().zip(&e).map(|(u, v)| u / v).collect();
                    let mean = ratios.iter().sum::<f64>() / ratios.len() as f64;
                    for r in &ratios {
                        assert!(
                            (r - mean).abs() <= rel_tol * mean.abs(),
                            "{name}: {what} ratio {r} vs {mean}"
                        );
                    }
                }
                _ => {
                    for (k, (u, v)) in a.iter().zip(&e).enumerate() {
                        if v.is_nan() {
                            assert!(u.is_nan(), "{name}: {what}[{k}] {u} is not NaN");
                            continue;
                        }
                        let d = (u - v).abs();
                        assert!(
                            d <= abs_tol || d <= rel_tol * v.abs(),
                            "{name}: {what}[{k}] {u} vs {v} (|d| = {d:e}, AbsTol {abs_tol:e})"
                        );
                    }
                }
            }
        }
        if let Some(pipe) = case.get("pipelinePLS") {
            // OPLEC then PLS: predictions of the calibration rows.
            let components = pipe["components"].as_f64().unwrap() as usize;
            let chain =
                Chain::from_json(&Json::parse(&format!("[{}]", case["step"])).unwrap()).unwrap();
            let y = y.clone().unwrap().data;
            let (_, out) = chain.fit_transform(&x, &y, Some(&axis)).unwrap();
            let pls = patworks_core::Pls::fit(&out, &y, components, false).unwrap();
            let predicted = pls.predict(&out).unwrap();
            let expected = flat(&pipe["expected"]);
            let tol = pipe["absTol"].as_f64().unwrap();
            for (u, v) in predicted.iter().zip(&expected) {
                assert!((u - v).abs() <= tol, "{name}: PLS prediction {u} vs {v}");
            }
        }
        checked += 1;
    }
    checked
}

#[test]
fn patworks_cases() {
    let fixture = load("smoothers_patworks.json");
    assert_eq!(
        run_cases(&fixture),
        fixture["cases"].as_array().unwrap().len()
    );
    // The port's wavelet filters are PATworks' table, bit for bit (read
    // with the crate's own parser: serde_json's default one can be 1 ulp off).
    let path = format!(
        "{}/tests/fixtures/smoothers_patworks.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let raw = Json::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
    let filters = raw
        .get_ci("waveletFilters")
        .unwrap()
        .get_ci("filters")
        .unwrap();
    for (name, h) in filters.members() {
        assert_eq!(
            wavelet_filter(name).unwrap(),
            h.as_f64_vec().unwrap(),
            "{name}"
        );
    }
}

#[test]
fn independent_reference() {
    let fixture = load("smoothers_reference.json");
    assert_eq!(
        run_cases(&fixture),
        fixture["cases"].as_array().unwrap().len()
    );
    // Pipelines on beer: venetian folds, steps refitted per training fold.
    let beer = common::load_beer();
    let x = matrix(&beer["calibration"]["X"]);
    let y = flat(&beer["calibration"]["y"]);
    let axis = flat(&beer["axis"]);
    for pipe in fixture["pipelines"].as_array().unwrap() {
        let name = pipe["name"].as_str().unwrap();
        let chain = Chain::from_json(&Json::parse(&pipe["steps"].to_string()).unwrap()).unwrap();
        let folds = pipe["folds"].as_f64().unwrap() as usize;
        let ids: Vec<usize> = (0..x.rows).map(|i| i % folds).collect();
        let components = pipe["components"].as_f64().unwrap() as usize;
        let result = patworks_core::supervised_pipeline::cross_validate_chain(
            &x,
            &y,
            Some(&axis),
            &chain,
            &ids,
            &patworks_core::CvModel::Pls { scale: false },
            components,
        )
        .unwrap();
        let expected = flat(&pipe["rmsecv"]);
        let tol = pipe["relTol"].as_f64().unwrap();
        for (a, (u, v)) in result.rmsecv.iter().zip(&expected).enumerate() {
            assert!((u - v).abs() <= tol * v, "{name}: {} LVs {u} vs {v}", a + 1);
        }
    }
}

#[test]
fn bspline_basis_partitions_unity() {
    // SmoothingExtensionsTest psplineBasisPartitionsUnity: every row of the
    // basis sums to one (checked through the smoother: a constant is
    // reproduced exactly by an unpenalised fit).
    let x: Vec<f64> = (0..52).map(|k| ((k * 7919) % 52) as f64 / 51.0).collect();
    let mut sorted = x.clone();
    patworks_core::sort::sort_f64(&mut sorted);
    let step = Smoother::from_json(
        &Json::parse(&format!(
            r#"{{"step":"PSplineSmoother","NumKnots":8,"Lambda":1,"Axis":{:?}}}"#,
            sorted
        ))
        .unwrap(),
    )
    .unwrap();
    let ones = Mat::new(1, 52, vec![3.0; 52]).unwrap();
    let fitted = step.fit(&ones, None, None).unwrap();
    let z = fitted.transform(&ones).unwrap();
    assert!(
        z.data.iter().all(|v| (v - 3.0).abs() < 1e-10),
        "{:?}",
        z.data
    );
}

#[test]
fn wavelet_round_trip_on_every_filter() {
    for name in [
        "haar", "db2", "db3", "db4", "db5", "db6", "db7", "db8", "sym4", "sym5", "sym6", "sym7",
        "sym8",
    ] {
        let h = wavelet_filter(name).unwrap();
        assert!((h.iter().map(|v| v * v).sum::<f64>() - 1.0).abs() < 1e-14);
        for p in [128usize, 101] {
            let x: Vec<f64> = (0..p)
                .map(|j| (j as f64 * 0.37).sin() + (j as f64 * 1.3).cos())
                .collect();
            let levels = (p as f64).log2().floor() as usize;
            for periodic in [false, true] {
                let (a, d, l) = wavelet_decompose(&x, &h, levels, periodic);
                let back = wavelet_reconstruct(&a, &d, &l, p, &h);
                let worst = back
                    .iter()
                    .zip(&x)
                    .map(|(u, v)| (u - v).abs())
                    .fold(0.0, f64::max);
                assert!(worst < 1e-12, "{name} {p} {periodic}: {worst}");
            }
        }
    }
}
