//! PATworks' own unit tests of the batch-5 steps, ported: the closed forms
//! and error identifiers of FiltersTest, SmoothingExtensionsTest,
//! RemainingBaselineTest, RemainingNormalizationTest, AxisFromDataTest,
//! AxisAndBugFixesTest, AuditNumericsFixesTest, SpectralPreprocessing013Test,
//! ScatterTest and BackgroundRemovalTest (PATworks 987286c). Indices are
//! 0-based here (PATworks' are 1-based); MATLAB's RandStream noise is
//! replaced by a fixed generator where a test only needs some noise.

use patworks_core::json::Value;
use patworks_core::preprocess::{Fitted, Step};
use patworks_core::Mat;

fn step(json: &str) -> Step {
    Step::from_json(&Value::parse(json).unwrap()).unwrap()
}

fn step_error(json: &str) -> &'static str {
    Step::from_json(&Value::parse(json).unwrap())
        .unwrap_err()
        .id
}

fn mat(rows: &[&[f64]]) -> Mat {
    Mat::new(rows.len(), rows[0].len(), rows.concat()).unwrap()
}

fn fit(json: &str, x: &Mat) -> Fitted {
    step(json).fit(x, None).unwrap()
}

fn fit_transform(json: &str, x: &Mat) -> Mat {
    fit(json, x).transform(x).unwrap()
}

fn fit_error(json: &str, x: &Mat, axis: Option<&[f64]>) -> &'static str {
    step(json).fit(x, axis).unwrap_err().id
}

#[track_caller]
fn assert_close(actual: &Mat, expected: &[f64], tolerance: f64) {
    assert_eq!(actual.data.len(), expected.len());
    for (k, (a, e)) in actual.data.iter().zip(expected).enumerate() {
        assert!(
            (a - e).abs() <= tolerance,
            "entry {k}: {a} vs {e} (|difference| {:.2e})",
            (a - e).abs()
        );
    }
}

/// RemainingBaselineTest's positiveSpectra: 3 x 17.
fn positive_spectra() -> Mat {
    let grid: Vec<f64> = (0..17).map(|j| -1.0 + j as f64 / 8.0).collect();
    let mut data = Vec::new();
    for k in 1..=3 {
        let k = k as f64;
        for g in &grid {
            data.push(
                2.0 + 0.1 * k
                    + (0.8 + 0.05 * k) * (-((g + 0.2) / 0.3).powi(2)).exp()
                    + 0.1 * g
                    + 0.02 * ((5.0 + k) * g).cos(),
            );
        }
    }
    Mat::new(3, 17, data).unwrap()
}

/// SmoothingExtensionsTest's noisySignals, with a fixed generator for the
/// noise.
fn noisy_signals(sigma: f64, rows: usize, p: usize, seed: u64) -> Mat {
    let mut state = seed;
    let mut uniform = || {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((state >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    };
    let mut data = Vec::new();
    for _ in 0..rows {
        for j in 0..p {
            let t = j as f64 / (p - 1) as f64;
            let clean =
                (2.0 * std::f64::consts::PI * t).sin() + (-((t - 0.5) / 0.05).powi(2)).exp();
            // Box-Muller.
            let normal =
                (-2.0 * uniform().ln()).sqrt() * (2.0 * std::f64::consts::PI * uniform()).cos();
            data.push(clean + sigma * normal);
        }
    }
    Mat::new(rows, p, data).unwrap()
}

/// Dense `(diag(w) + lambda D'D) \ (w .* y)` by Gaussian elimination.
fn dense_whittaker(y: &[f64], w: &[f64], lambda: f64) -> Vec<f64> {
    let p = y.len();
    let mut a = vec![vec![0.0; p + 1]; p];
    for k in 0..p.saturating_sub(2) {
        let d = [(k, 1.0), (k + 1, -2.0), (k + 2, 1.0)];
        for (i, di) in d {
            for (j, dj) in d {
                a[i][j] += lambda * di * dj;
            }
        }
    }
    for i in 0..p {
        a[i][i] += w[i];
        a[i][p] = w[i] * y[i];
    }
    for c in 0..p {
        let pivot = (c..p)
            .max_by(|r, s| a[*r][c].abs().total_cmp(&a[*s][c].abs()))
            .unwrap();
        a.swap(c, pivot);
        let pivot_row = a[c].clone();
        for row in a.iter_mut().skip(c + 1) {
            let f = row[c] / pivot_row[c];
            for (v, q) in row.iter_mut().zip(&pivot_row).skip(c) {
                *v -= f * q;
            }
        }
    }
    let mut z = vec![0.0; p];
    for i in (0..p).rev() {
        let s: f64 = (i + 1..p).map(|j| a[i][j] * z[j]).sum();
        z[i] = (a[i][p] - s) / a[i][i];
    }
    z
}

// ------------------------------------------------------------- Whittaker

#[test]
fn whittaker_closed_forms() {
    // FiltersTest: both solvers give (I + D'D) \ x on three points.
    for solver in ["banded", "sparse"] {
        let y = fit_transform(
            &format!(r#"{{"step":"WhittakerFilter","Lambda":1,"Solver":"{solver}"}}"#),
            &mat(&[&[0.0, 1.0, 0.0]]),
        );
        assert_close(&y, &[2.0 / 7.0, 3.0 / 7.0, 2.0 / 7.0], 1e-12);
    }
    let line: Vec<f64> = (0..20).map(|j| 4.0 + 2.0 * j as f64).collect();
    let y = fit_transform(r#"{"step":"WhittakerFilter"}"#, &mat(&[&line]));
    assert_close(&y, &line, 1e-8);
    let y = fit_transform(
        r#"{"step":"WhittakerFilter","Lambda":1,"Weights":[1,1,0,1,1]}"#,
        &mat(&[&[0.0, 1.0, 999.0, 3.0, 4.0]]),
    );
    assert_close(&y, &[0.0, 1.0, 2.0, 3.0, 4.0], 1e-12);
    assert_eq!(
        fit_error(
            r#"{"step":"WhittakerFilter","Weights":[1,1]}"#,
            &mat(&[&[1.0, 2.0, 3.0]]),
            None
        ),
        "patworks:preprocessing:InvalidWeights"
    );
    // SmoothingExtensionsTest.whittakerRejectsBadLambda.
    for bad in [r#""aic""#, "0", "-1"] {
        assert_eq!(
            step_error(&format!(r#"{{"step":"WhittakerFilter","Lambda":{bad}}}"#)),
            "patworks:preprocessing:InvalidLambda"
        );
    }
}

#[test]
fn whittaker_numeric_lambda_matches_the_dense_solution() {
    let x = noisy_signals(0.05, 2, 60, 7);
    let fitted = fit(r#"{"step":"WhittakerFilter","Lambda":100}"#, &x);
    let y = fitted.transform(&x).unwrap();
    for i in 0..2 {
        let expected = dense_whittaker(x.row(i), &[1.0; 60], 100.0);
        for (a, e) in y.row(i).iter().zip(&expected) {
            assert!((a - e).abs() < 1e-10);
        }
    }
    assert_eq!(fitted.fitted_lambda(), Some(100.0));
    let (lambdas, criteria) = fitted.select_lambda(&x).unwrap().unwrap();
    assert_eq!(lambdas, vec![100.0, 100.0]);
    assert_eq!(criteria.cols, 0);
}

#[test]
fn gcv_and_cv_choose_larger_lambdas_for_noisier_data() {
    let quiet = noisy_signals(0.01, 1, 300, 11);
    let noisy = noisy_signals(0.1, 1, 300, 12);
    let both = Mat::new(2, 300, [quiet.data.clone(), noisy.data.clone()].concat()).unwrap();
    for criterion in ["gcv", "cv"] {
        let fitted = fit(
            &format!(r#"{{"step":"WhittakerFilter","Lambda":"{criterion}"}}"#),
            &quiet,
        );
        let (lambdas, criteria) = fitted.select_lambda(&both).unwrap().unwrap();
        assert!(lambdas[1] > lambdas[0], "{criterion}: {lambdas:?}");
        assert_eq!((criteria.rows, criteria.cols), (2, 41));
    }
    // GCV against a dense computation of the criterion on three grid values.
    let fitted = fit(
        r#"{"step":"WhittakerFilter","Lambda":"gcv","LambdaGrid":[1,100,10000]}"#,
        &noisy,
    );
    let (_, criteria) = fitted.select_lambda(&noisy).unwrap().unwrap();
    for (k, lambda) in [1.0, 100.0, 10000.0].iter().enumerate() {
        // H = inv(I + lambda D'D) by Gauss-Jordan.
        let n = 300;
        let mut a = vec![vec![0.0; 2 * n]; n];
        for (i, row) in a.iter_mut().enumerate() {
            row[i] = 1.0;
            row[n + i] = 1.0;
        }
        for r in 0..n - 2 {
            let d = [(r, 1.0), (r + 1, -2.0), (r + 2, 1.0)];
            for (i, di) in d {
                for (j, dj) in d {
                    a[i][j] += lambda * di * dj;
                }
            }
        }
        for c in 0..n {
            let pivot = a[c][c];
            a[c].iter_mut().for_each(|v| *v /= pivot);
            let pivot_row = a[c].clone();
            for (r, row) in a.iter_mut().enumerate() {
                if r != c && row[c] != 0.0 {
                    let f = row[c];
                    row.iter_mut()
                        .zip(&pivot_row)
                        .for_each(|(v, p)| *v -= f * p);
                }
            }
        }
        let trace: f64 = (0..n).map(|i| a[i][n + i]).sum();
        let z: Vec<f64> = (0..n)
            .map(|i| (0..n).map(|j| a[i][n + j] * noisy.get(0, j)).sum())
            .collect();
        let sse: f64 = noisy
            .row(0)
            .iter()
            .zip(&z)
            .map(|(a, b)| (a - b) * (a - b))
            .sum();
        let expected = sse / 300.0 / (1.0 - trace / 300.0).powi(2);
        let got = criteria.get(0, k);
        assert!((got / expected - 1.0).abs() < 1e-8, "{got} vs {expected}");
    }
}

#[test]
fn automatic_lambda_outputs_use_the_chosen_lambda() {
    let x = Mat::new(
        2,
        200,
        [
            noisy_signals(0.01, 1, 200, 3).data,
            noisy_signals(0.1, 1, 200, 4).data,
        ]
        .concat(),
    )
    .unwrap();
    let per_spectrum = fit(r#"{"step":"WhittakerFilter","Lambda":"gcv"}"#, &x);
    assert_eq!(per_spectrum.fitted_lambda(), None);
    assert!(per_spectrum.step.is_rowwise());
    let (lambdas, _) = per_spectrum.select_lambda(&x).unwrap().unwrap();
    let y = per_spectrum.transform(&x).unwrap();
    for (i, lambda) in lambdas.iter().enumerate() {
        let fixed = fit(
            &format!(r#"{{"step":"WhittakerFilter","Lambda":{lambda}}}"#),
            &x,
        );
        let row = fixed.transform(&x.select_rows(&[i])).unwrap();
        for (a, e) in y.row(i).iter().zip(&row.data) {
            assert!((a - e).abs() < 1e-10);
        }
    }
    let shared = fit(
        r#"{"step":"WhittakerFilter","Lambda":"cv","LambdaScope":"calibration"}"#,
        &x,
    );
    assert!(!shared.step.is_rowwise(), "a calibration lambda is learned");
    let lambda = shared.fitted_lambda().unwrap();
    let fixed = fit(
        &format!(r#"{{"step":"WhittakerFilter","Lambda":{lambda}}}"#),
        &x,
    );
    assert_eq!(shared.transform(&x).unwrap(), fixed.transform(&x).unwrap());
}

// ------------------------------------------------- reweighted baselines

const ITERATIVE: [&str; 4] = [
    r#"{"step":"ArPLS","Lambda":9,"MaxIterations":4,"MaxIterationsAfterWarmStart":2,"Solver":"banded"}"#,
    r#"{"step":"ArPLS","Lambda":9,"MaxIterations":4,"MaxIterationsAfterWarmStart":2,"Solver":"sparse"}"#,
    r#"{"step":"AsLS","Lambda":9,"MaxIterations":4,"MaxIterationsAfterWarmStart":2,"Solver":"banded"}"#,
    r#"{"step":"AsLS","Lambda":9,"MaxIterations":4,"MaxIterationsAfterWarmStart":2,"Solver":"sparse"}"#,
];

#[test]
fn iterative_results_depend_only_on_the_spectrum() {
    let x = positive_spectra();
    for json in ITERATIVE {
        let s = step(json);
        assert!(s.is_rowwise());
        let from_first = s
            .fit(&x.select_rows(&[0]), None)
            .unwrap()
            .transform(&x.select_rows(&[1]))
            .unwrap();
        let from_last = s
            .fit(&x.select_rows(&[2, 0]), None)
            .unwrap()
            .transform(&x.select_rows(&[1]))
            .unwrap();
        let alone = fit_transform(json, &x.select_rows(&[1]));
        assert_close(&from_last, &from_first.data, 1e-12);
        assert_close(&alone, &from_first.data, 1e-12);
        // iterativePredictionIsRowIndependent
        let fitted = s.fit(&x, None).unwrap();
        let batch = fitted.transform(&x.select_rows(&[2, 0])).unwrap();
        let separate = [
            fitted.transform(&x.select_rows(&[2])).unwrap().data,
            fitted.transform(&x.select_rows(&[0])).unwrap().data,
        ]
        .concat();
        assert_close(&batch, &separate, 1e-10);
        // iterativeZeroSpectraStayZero
        assert_close(&fit_transform(json, &Mat::zeros(2, 9)), &[0.0; 18], 1e-12);
    }
}

#[test]
fn asls_matches_the_published_iteration() {
    // Eilers and Boelens (2005): z = (W + lambda D'D) \ (W y), weight p
    // above z and 1 - p below, from unit weights until the weights repeat.
    let x = positive_spectra();
    let (lambda, p) = (9.0, 0.05);
    let mut expected = Vec::new();
    for i in 0..3 {
        let y = x.row(i);
        let mut w = vec![1.0; 17];
        let mut z = Vec::new();
        for _ in 0..50 {
            z = dense_whittaker(y, &w, lambda);
            let next: Vec<f64> = y
                .iter()
                .zip(&z)
                .map(|(a, b)| if a - b < 0.0 { 1.0 - p } else { p })
                .collect();
            if next == w {
                break;
            }
            w = next;
        }
        expected.extend(y.iter().zip(&z).map(|(a, b)| a - b));
    }
    let actual = fit_transform(
        r#"{"step":"AsLS","Lambda":9,"Asymmetry":0.05,"MaxIterations":50,"NJobs":1}"#,
        &x,
    );
    assert_close(&actual, &expected, 1e-10);
}

#[test]
fn reweighted_closed_forms_and_options() {
    // Both solvers use D'D: [0 1 0] with Lambda 1, Asymmetry 0.5.
    for solver in ["banded", "sparse"] {
        let y = fit_transform(
            &format!(r#"{{"step":"AsLS","Lambda":1,"Asymmetry":0.5,"Solver":"{solver}"}}"#),
            &mat(&[&[0.0, 1.0, 0.0]]),
        );
        assert_close(&y, &[-4.0 / 13.0, 8.0 / 13.0, -4.0 / 13.0], 1e-12);
    }
    // AirPLS: zero spectra stay zero; one iteration is the unit-weight fit,
    // whatever MaxIterationsAfterWarmStart; nothing is learned at fit.
    assert_close(
        &fit_transform(r#"{"step":"AirPLS"}"#, &Mat::zeros(2, 12)),
        &[0.0; 24],
        1e-12,
    );
    let one = r#"{"step":"AirPLS","Lambda":1,"MaxIterations":1,"MaxIterationsAfterWarmStart":20}"#;
    let y = fit_transform(one, &mat(&[&[0.0, 1.0, 0.0]]));
    assert_close(&y, &[-2.0 / 7.0, 1.0 - 3.0 / 7.0, -2.0 / 7.0], 1e-12);
    let other = fit(one, &mat(&[&[12.0, 2.0, 5.0], &[1.0, 1.0, 1.0]]));
    assert_eq!(other.transform(&mat(&[&[0.0, 1.0, 0.0]])).unwrap(), y);
    // zeroSchedulingIsRejectedExplicitly
    for name in [
        "ArPLS",
        "AsLS",
        "RubberbandBaseline",
        "AirPLS",
        "RNV",
        "WhittakerFilter",
    ] {
        assert_eq!(
            step_error(&format!(r#"{{"step":"{name}","NJobs":0}}"#)),
            "patworks:parallel:InvalidNJobs"
        );
    }
    assert!(Step::from_json(&Value::parse(r#"{"step":"AsLS","NJobs":-1}"#).unwrap()).is_ok());
    for bad in [
        r#"{"step":"AsLS","Asymmetry":1.5}"#,
        r#"{"step":"AsLS","Lambda":-1}"#,
        r#"{"step":"ArPLS","Tolerance":2}"#,
        r#"{"step":"AirPLS","MaxIterations":0}"#,
        r#"{"step":"AsLS","Solver":"dense"}"#,
    ] {
        assert_eq!(
            step_error(bad),
            "patworks:preprocessing:InvalidOption",
            "{bad}"
        );
    }
    // A zero weight on every point: D'D alone is singular (chol fails).
    assert_eq!(
        step(r#"{"step":"AsLS","Asymmetry":0,"MaxIterations":3}"#)
            .fit(&mat(&[&[0.0, 0.0, 0.0, 0.0]]), None)
            .unwrap()
            .transform(&mat(&[&[0.0, 0.0, 0.0, 0.0]]))
            .unwrap_err()
            .id,
        "patworks:preprocessing:SingularSystem"
    );
    // PATworks refuses NaN input (patworks.internal.matrix).
    let nan = mat(&[&[1.0, f64::NAN, 3.0]]);
    assert_eq!(
        fit_error(r#"{"step":"ArPLS"}"#, &nan, None),
        "MATLAB:validators:mustBeFinite"
    );
}

// ------------------------------------------------------------ rubber band

#[test]
fn rubberband_removes_the_lower_hull() {
    let rb = r#"{"step":"RubberbandBaseline"}"#;
    assert_close(
        &fit_transform(rb, &mat(&[&[1.0, 6.0, 2.0, 9.0, 3.0]])),
        &[0.0, 4.5, 0.0, 6.5, 0.0],
        1e-12,
    );
    assert_close(
        &fit_transform(
            rb,
            &mat(&[&[0.0, 1.0, 10.0, 3.0, 4.0], &[1.0, 2.0, 3.0, 4.0, 5.0]]),
        ),
        &[0.0, 0.0, 8.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        1e-12,
    );
    assert_close(
        &fit_transform(rb, &mat(&[&[4.0], &[7.0]])),
        &[0.0, 0.0],
        1e-12,
    );
    assert_close(
        &fit_transform(rb, &mat(&[&[4.0, 7.0], &[2.0, 3.0]])),
        &[0.0; 4],
        1e-12,
    );
}

/// At the corners of the hull the baseline is the spectrum itself, as at the
/// sample points of `interp1` and in PATworks' exported program
/// (`rowRuntime.m`, "hull"): `ya + (yb - ya)` misses `yb` in some of these rows.
#[test]
fn rubberband_leaves_exactly_0_at_the_corners() {
    let (rows, p) = (200, 31);
    let mut missed = 0;
    for i in 0..rows {
        let value = |j: usize| {
            let t = j as f64 / 30.0;
            0.3 * (7.3 * t + i as f64).sin() + (t - 0.5) * (0.1 * i as f64).cos() / 3.0
        };
        let row: Vec<f64> = (0..p).map(value).collect();
        let out = fit_transform(r#"{"step":"RubberbandBaseline"}"#, &mat(&[&row])).data;
        assert_eq!((out[0], out[p - 1]), (0.0, 0.0), "row {i}");
        // The line from the lowest value on: its last corner by the formula.
        let low = (0..p).fold(0, |a, j| if row[j] < row[a] { j } else { a });
        assert_eq!(out[low], 0.0, "row {i}");
        missed += usize::from(row[0] + (row[p - 1] - row[0]) != row[p - 1]);
    }
    assert!(missed > rows / 20, "{missed}");
}

// ------------------------------------------------------------------- RNV

#[test]
fn rnv_closed_forms() {
    let ramp: Vec<f64> = (1..=8).map(f64::from).collect();
    let expected: Vec<f64> = ramp.iter().map(|v| (v - 2.75) / (0.5 + 1e-10)).collect();
    assert_close(
        &fit_transform(r#"{"step":"RNV"}"#, &mat(&[&ramp])),
        &expected,
        1e-12,
    );
    assert_close(
        &fit_transform(
            r#"{"step":"RNV","Percentile":50,"Epsilon":0}"#,
            &mat(&[&[0.0, 2.0, 10.0, 12.0]]),
        ),
        &[-6.0, -4.0, 4.0, 6.0],
        1e-12,
    );
    let s = (8.0f64 / 3.0).sqrt();
    assert_close(
        &fit_transform(
            r#"{"step":"RNV","Percentile":100,"Epsilon":0}"#,
            &mat(&[&[1.0, 3.0, 5.0]]),
        ),
        &[-4.0 / s, -2.0 / s, 0.0],
        1e-12,
    );
    // Statistics come from each transformed row, not from the fit.
    let fitted = fit(
        r#"{"step":"RNV","Epsilon":0}"#,
        &mat(&[&ramp, &(3..=10).map(f64::from).collect::<Vec<_>>()]),
    );
    let shifted: Vec<f64> = (11..=18).map(f64::from).collect();
    let doubled: Vec<f64> = ramp.iter().map(|v| 2.0 * v).collect();
    let expected: Vec<f64> = ramp.iter().map(|v| (v - 2.75) / 0.5).collect();
    assert_close(
        &fitted.transform(&mat(&[&shifted, &doubled])).unwrap(),
        &[expected.clone(), expected].concat(),
        1e-12,
    );
    // Percentile 0 of [1 2 3]: zero spread, Epsilon 1e-10 added (PATworks
    // warns ZeroRobustSpread; the port has no warnings).
    let y = fit_transform(
        r#"{"step":"RNV","Percentile":0}"#,
        &mat(&[&[1.0, 2.0, 3.0]]),
    );
    assert_close(&y, &[0.0, 1e10, 2e10], 1e-2);
    assert_eq!(
        step_error(r#"{"step":"RNV","Percentile":101}"#),
        "patworks:preprocessing:InvalidOption"
    );
}

// -------------------------------------------------------- band normaliser

#[test]
fn band_normalizer_closed_forms() {
    let x = mat(&[&[2.0, 4.0, 6.0, 100.0]]);
    let scaled = |d: f64| -> Vec<f64> { x.data.iter().map(|v| v / d).collect() };
    assert_close(
        &fit_transform(r#"{"step":"BandNormalizer"}"#, &x),
        &scaled(28.0),
        1e-12,
    );
    assert_close(
        &fit_transform(r#"{"step":"BandNormalizer","End":-1}"#, &x),
        &[0.5, 1.0, 1.5, 25.0],
        1e-12,
    );
    // PATworks Start=2, End=4 (1-based, End exclusive) is 1 and 3 here.
    let fitted = fit(r#"{"step":"BandNormalizer","Start":1,"End":3}"#, &x);
    assert_eq!(fitted.normalization_indices(), Some(vec![1, 2]));
    assert_close(&fitted.transform(&x).unwrap(), &scaled(5.0), 1e-12);
    // An End at the width includes the last variable; further out, with no
    // axis, it reads as an axis value (resolvePositionAxis).
    assert_close(
        &fit_transform(
            r#"{"step":"BandNormalizer","End":3}"#,
            &mat(&[&[2.0, 4.0, 6.0]]),
        ),
        &[0.5, 1.0, 1.5],
        1e-12,
    );
    assert_eq!(
        fit_error(
            r#"{"step":"BandNormalizer","End":10}"#,
            &mat(&[&[2.0, 4.0, 6.0]]),
            None
        ),
        "patworks:preprocessing:NoAxis"
    );
    assert_close(
        &fit_transform(
            r#"{"step":"BandNormalizer","End":10,"PositionUnits":"index"}"#,
            &mat(&[&[2.0, 4.0, 6.0]]),
        ),
        &[0.5, 1.0, 1.5],
        1e-12,
    );
    // With an Axis, an omitted Start is the first variable, not the value 0.
    let fitted = fit(
        r#"{"step":"BandNormalizer","End":1,"Axis":[0,0.5,1,2]}"#,
        &x,
    );
    assert_eq!(fitted.normalization_indices(), Some(vec![0, 1, 2]));
    assert_close(
        &fitted.transform(&x).unwrap(),
        &[0.5, 1.0, 1.5, 25.0],
        1e-12,
    );
    assert_close(
        &fit_transform(
            r#"{"step":"BandNormalizer","Start":100,"End":130,"Axis":[100,110,130,160],"Aggregation":"area"}"#,
            &x,
        ),
        &scaled(130.0),
        1e-12,
    );
    let y = mat(&[&[1.0, 8.0, 3.0, 9.0]]);
    assert_close(
        &fit_transform(r#"{"step":"BandNormalizer","BaselineCorrection":true}"#, &y),
        &[4.0, 32.0, 12.0, 36.0],
        1e-12,
    );
    assert_close(
        &fit_transform(
            r#"{"step":"BandNormalizer","BaselineCorrection":true,"End":-1}"#,
            &y,
        ),
        &[0.5, 4.0, 1.5, 4.5],
        1e-12,
    );
    assert_close(
        &fit_transform(
            r#"{"step":"BandNormalizer","Start":0,"End":3,"Axis":[0,1,3,4],"Aggregation":"area","BaselineCorrection":true}"#,
            &mat(&[&[2.0, 10.0, 8.0, 100.0]]),
        ),
        &[2.0 / 9.0, 10.0 / 9.0, 8.0 / 9.0, 100.0 / 9.0],
        1e-12,
    );
    let fitted = fit(
        r#"{"step":"BandNormalizer","Start":105,"End":145,"Axis":[100,110,130,160]}"#,
        &x,
    );
    assert_eq!(fitted.normalization_indices(), Some(vec![1, 2]));
    // A zero band factor leaves the spectrum unscaled (PATworks warns).
    let zero = mat(&[&[0.0, 0.0, 10.0]]);
    assert_eq!(
        fit_transform(r#"{"step":"BandNormalizer","End":-1}"#, &zero),
        zero
    );
    assert_eq!(
        fit_error(
            r#"{"step":"BandNormalizer","Aggregation":"area"}"#,
            &mat(&[&[1.0, 2.0, 3.0]]),
            None
        ),
        "patworks:preprocessing:AreaRequiresAxis"
    );
    assert_eq!(
        fit_error(
            r#"{"step":"BandNormalizer","Start":2,"End":1}"#,
            &mat(&[&[1.0, 2.0, 3.0]]),
            None
        ),
        "patworks:preprocessing:InvalidBand"
    );
    // Factors come from each transformed row.
    let fitted = fit(r#"{"step":"BandNormalizer","End":-1}"#, &x);
    assert_close(
        &fitted.transform(&mat(&[&[4.0, 8.0, 12.0, 200.0]])).unwrap(),
        &[0.5, 1.0, 1.5, 25.0],
        1e-12,
    );
    // AuditNumericsFixesTest: an empty index band is an error.
    let wide = Mat::new(3, 10, (1..=30).map(f64::from).collect()).unwrap();
    for json in [
        r#"{"step":"BandNormalizer","Start":9,"End":-1,"PositionUnits":"index"}"#,
        r#"{"step":"BandNormalizer","Start":10,"PositionUnits":"index"}"#,
    ] {
        assert_eq!(
            fit_error(json, &wide, None),
            "patworks:preprocessing:InvalidBand"
        );
    }
    // AxisAndBugFixesTest: small-scale data is normalised, not skipped.
    let small = noisy_signals(0.0, 3, 10, 1);
    let small = Mat::new(3, 10, small.data.iter().map(|v| 1e-6 * (2.0 + v)).collect()).unwrap();
    let y = fit_transform(r#"{"step":"BandNormalizer","Start":1,"End":5}"#, &small);
    for i in 0..3 {
        let mean: f64 = small.row(i)[1..5].iter().sum::<f64>() / 4.0;
        for (a, v) in y.row(i).iter().zip(small.row(i)) {
            assert!((a / (v / mean) - 1.0).abs() < 1e-12);
        }
    }
}

#[test]
fn positions_read_the_data_axis() {
    // AxisFromDataTest: the data axis is 1000:10:1190, 20 variables.
    let axis: Vec<f64> = (0..20).map(|j| 1000.0 + 10.0 * j as f64).collect();
    let x = Mat::new(
        4,
        20,
        (0..80)
            .map(|k| 1.0 + ((k * 37) % 23) as f64 / 10.0)
            .collect(),
    )
    .unwrap();
    let peak = step(r#"{"step":"PeakNormalizer","Point":1083}"#)
        .fit(&x, Some(&axis))
        .unwrap();
    assert_eq!(peak.normalization_indices(), Some(vec![8]));
    let with_axis = step(&format!(
        r#"{{"step":"PeakNormalizer","Point":1083,"Axis":{axis:?}}}"#
    ))
    .fit(&x, None)
    .unwrap();
    assert_eq!(
        peak.transform(&x).unwrap(),
        with_axis.transform(&x).unwrap()
    );
    let index = step(r#"{"step":"PeakNormalizer","Point":2,"PositionUnits":"index"}"#)
        .fit(&x, Some(&axis))
        .unwrap();
    assert_eq!(index.normalization_indices(), Some(vec![2]));
    let default = step(r#"{"step":"PeakNormalizer"}"#)
        .fit(&x, Some(&axis))
        .unwrap();
    assert_eq!(default.normalization_indices(), Some(vec![0]));
    let band = step(r#"{"step":"BandNormalizer","Start":1040,"End":1100,"Aggregation":"area"}"#)
        .fit(&x, Some(&axis))
        .unwrap();
    assert_eq!(band.normalization_indices(), Some((4..=10).collect()));
    let y = band.transform(&x).unwrap();
    for i in 0..4 {
        let area: f64 = (5..=10)
            .map(|j| 10.0 * (x.get(i, j - 1) + x.get(i, j)) / 2.0)
            .sum();
        assert!((y.get(i, 3) - x.get(i, 3) / area).abs() < 1e-12);
    }
    let whole = step(r#"{"step":"BandNormalizer"}"#)
        .fit(&x, Some(&axis))
        .unwrap();
    assert_eq!(whole.normalization_indices(), Some((0..20).collect()));
    // An index axis 0..p from the data keeps index rules (PATworks' 1:p).
    let index_axis: Vec<f64> = (0..20).map(f64::from).collect();
    let peak = step(r#"{"step":"PeakNormalizer","Point":3}"#)
        .fit(&x, Some(&index_axis))
        .unwrap();
    assert_eq!(peak.normalization_indices(), Some(vec![3]));
    // Errors.
    for json in [
        r#"{"step":"PeakNormalizer","Point":1050,"PositionUnits":"axis"}"#,
        r#"{"step":"BandNormalizer","Start":1050,"End":1100,"PositionUnits":"axis"}"#,
        r#"{"step":"PeakNormalizer","Point":1050}"#,
    ] {
        assert_eq!(
            fit_error(json, &x, None),
            "patworks:preprocessing:NoAxis",
            "{json}"
        );
    }
    assert_eq!(
        fit_error(
            r#"{"step":"PeakNormalizer","Point":1050,"Axis":[1000,1010,1020,1030,1040,1050]}"#,
            &x,
            None
        ),
        "patworks:preprocessing:AxisSize"
    );
    assert_eq!(
        step_error(r#"{"step":"PeakNormalizer","Axis":[1,2],"XAxis":[3,4]}"#),
        "patworks:arguments:AliasConflict"
    );
}

#[test]
fn descending_axes_and_positions_off_the_axis() {
    // AxisAndBugFixesTest: a band area is positive on a descending axis.
    let down: Vec<f64> = (0..20).map(|j| 1190.0 - 10.0 * j as f64).collect();
    let x = Mat::new(
        4,
        20,
        (0..80)
            .map(|k| 1.0 + ((k * 13) % 17) as f64 / 17.0)
            .collect(),
    )
    .unwrap();
    let fitted = step(&format!(
        r#"{{"step":"BandNormalizer","Start":1040,"End":1100,"Axis":{down:?},"Aggregation":"area"}}"#
    ))
    .fit(&x, None)
    .unwrap();
    assert_eq!(fitted.normalization_indices(), Some((9..=15).collect()));
    let y = fitted.transform(&x).unwrap();
    for i in 0..4 {
        let area: f64 = (10..=15)
            .map(|j| 10.0 * (x.get(i, j - 1) + x.get(i, j)) / 2.0)
            .sum();
        assert!(area > 0.0);
        assert!((y.get(i, 0) - x.get(i, 0) / area).abs() < 1e-12);
    }
    let ax: Vec<f64> = (0..51).map(|j| 400.0 + 2.0 * j as f64).collect();
    let x = Mat::new(3, 51, vec![1.5; 153]).unwrap();
    for json in [
        format!(r#"{{"step":"PeakNormalizer","Point":300,"Axis":{ax:?}}}"#),
        format!(r#"{{"step":"BandNormalizer","Start":450,"End":600,"Axis":{ax:?}}}"#),
        format!(r#"{{"step":"PeakNormalizer","Point":398.5,"Axis":{ax:?}}}"#),
    ] {
        assert_eq!(
            fit_error(&json, &x, None),
            "patworks:preprocessing:OutsideAxis",
            "{json}"
        );
    }
    assert_eq!(
        fit_error(r#"{"step":"PeakNormalizer","Point":30}"#, &x, Some(&ax)),
        "patworks:preprocessing:OutsideAxis"
    );
    let near = step(&format!(
        r#"{{"step":"PeakNormalizer","Point":399,"Axis":{ax:?}}}"#
    ))
    .fit(&x, None)
    .unwrap();
    assert_eq!(near.normalization_indices(), Some(vec![0]));
}

#[test]
fn peak_normalizer_closed_forms() {
    // A zero value at Point leaves that spectrum unscaled (PATworks warns).
    let x = mat(&[&[1.0, 0.0, 3.0], &[2.0, 4.0, 6.0]]);
    assert_close(
        &fit_transform(r#"{"step":"PeakNormalizer","Point":1}"#, &x),
        &[1.0, 0.0, 3.0, 0.5, 1.0, 1.5],
        1e-14,
    );
    for bad in [3.0, -1.0, 1.5] {
        assert_eq!(
            fit_error(
                &format!(r#"{{"step":"PeakNormalizer","Point":{bad},"PositionUnits":"index"}}"#),
                &x,
                None
            ),
            "patworks:preprocessing:PointOutOfRange"
        );
    }
}

// ---------------------------------------------------------------- Hampel

#[test]
fn hampel_filter_closed_forms() {
    let x = mat(&[
        &[1.0, 1.0, 1.0, 8.0, 1.0, 1.0, 1.0],
        &[2.0, 2.0, -6.0, 2.0, 2.0, 7.0, 2.0],
    ]);
    let fitted = fit(r#"{"step":"HampelFilter","Window":5}"#, &x);
    assert_eq!(
        fitted.transform(&x).unwrap().data,
        [[1.0; 7], [2.0; 7]].concat()
    );
    assert_eq!(
        fitted.transform(&x.select_rows(&[1])).unwrap().data,
        vec![2.0; 7]
    );
    let edges = mat(&[&[2.0, 0.0, 0.0, 0.25, 0.0, 0.0, 2.0]]);
    let fitted = fit(
        r#"{"step":"HampelFilter","Window":5,"MinDeviation":0.25}"#,
        &edges,
    );
    assert_eq!(
        fitted.transform(&edges).unwrap().data,
        vec![0.0, 0.0, 0.0, 0.25, 0.0, 0.0, 0.0]
    );
    assert_eq!(
        fitted.transform(&Mat::zeros(1, 7)).unwrap().data,
        vec![0.0; 7]
    );
    assert_eq!(
        step_error(r#"{"step":"HampelFilter","Window":4}"#),
        "patworks:preprocessing:HampelWindow"
    );
    assert_eq!(
        fit_error(r#"{"step":"HampelFilter","Window":9}"#, &edges, None),
        "patworks:preprocessing:HampelWindow"
    );
    // The MAD is taken about each window's own median: window [0 2 7 3 4]
    // has median 3 and MAD 1, so 7 is 4 > 2 * 1.4826 away and replaced.
    let y = fit_transform(
        r#"{"step":"HampelFilter","Window":5,"Threshold":2}"#,
        &mat(&[&[0.0, 2.0, 7.0, 3.0, 4.0]]),
    );
    assert_eq!(y.get(0, 2), 3.0);
}

// ------------------------------------------------------------------ EMSC

#[test]
fn emsc_closed_forms() {
    let t: Vec<f64> = (0..8).map(|j| -1.0 + 2.0 * j as f64 / 7.0).collect();
    let reference = [1.0, 4.0, 2.0, 3.0, 7.0, 6.0, 4.0, 9.0];
    let interference = [0.0, 1.0, 0.0, -1.0, 0.0, 1.0, 0.0, -1.0];
    let x: Vec<f64> = (0..8)
        .map(|j| 2.0 * reference[j] + 1.0 + 3.0 * t[j] + 4.0 * t[j] * t[j] + 5.0 * interference[j])
        .collect();
    let y = fit_transform(
        &format!(
            r#"{{"step":"EMSC","Reference":{reference:?},"Interferences":{interference:?},"Weights":[1,2,3,4,5,6,7,8]}}"#
        ),
        &mat(&[&x]),
    );
    assert_close(&y, &reference, 1e-11);
    // A rank-deficient design (constant reference): minimum-norm solution.
    let ramp: Vec<f64> = (1..=10).map(f64::from).collect();
    let y = fit_transform(
        r#"{"step":"EMSC","Reference":[1,1,1,1,1,1,1,1,1,1]}"#,
        &mat(&[&ramp]),
    );
    assert_close(&y, &[1.0; 10], 1e-12);
    // Order 0 is MSC.
    let x = mat(&[
        &[1.0, 3.0, 2.0, 5.0, 8.0],
        &[2.0, 4.0, 1.0, 6.0, 9.0],
        &[1.0, 2.0, 5.0, 7.0, 11.0],
    ]);
    let msc = fit_transform(
        r#"{"step":"MSC","Method":"median","Weights":[1,2,3,4,5]}"#,
        &x,
    );
    let emsc = fit_transform(
        r#"{"step":"EMSC","Method":"median","Order":0,"Weights":[1,2,3,4,5]}"#,
        &x,
    );
    assert_close(&emsc, &msc.data, 1e-11);
    assert!(!step(r#"{"step":"EMSC"}"#).is_rowwise());
    assert_eq!(
        fit_error(
            r#"{"step":"EMSC","Interferences":[1,2]}"#,
            &mat(&[&[1.0, 2.0, 3.0]]),
            None
        ),
        "patworks:preprocessing:InterferenceSize"
    );
    for (json, id) in [
        (r#"{"step":"EMSC","Reference":[1,2]}"#, "ReferenceSize"),
        (r#"{"step":"EMSC","Weights":[1,2]}"#, "WeightsSize"),
    ] {
        assert_eq!(
            fit_error(json, &mat(&[&[1.0, 2.0, 3.0]]), None),
            format!("patworks:preprocessing:{id}")
        );
    }
}

#[test]
fn emsc_interferent_components() {
    // BackgroundRemovalTest: without interferents nothing changes.
    let reference = [1.0, 3.0, 2.0, 5.0, 4.0, 6.0, 3.0, 2.0];
    let position: Vec<f64> = (0..8).map(|j| -1.0 + 2.0 * j as f64 / 7.0).collect();
    let rows: Vec<Vec<f64>> = vec![
        (0..8)
            .map(|j| 2.0 * reference[j] + 0.5 + 0.2 * position[j])
            .collect(),
        (0..8)
            .map(|j| 0.7 * reference[j] - 0.1 * position[j])
            .collect(),
    ];
    let x = Mat::new(2, 8, rows.concat()).unwrap();
    let plain = fit_transform(
        &format!(r#"{{"step":"EMSC","Reference":{reference:?},"Order":1}}"#),
        &x,
    );
    let empty = fit_transform(
        &format!(
            r#"{{"step":"EMSC","Reference":{reference:?},"Order":1,"InterferentSamples":[]}}"#
        ),
        &x,
    );
    assert_eq!(plain, empty);
    assert_close(&plain, &[reference, reference].concat(), 1e-12);
    // An interferent learned from "bad" spectra is removed; more components
    // than their rank keeps the rank.
    let grid: Vec<f64> = (0..120).map(|j| -1.0 + 2.0 * j as f64 / 119.0).collect();
    let reference: Vec<f64> = grid
        .iter()
        .map(|g| {
            (-((g - 0.2) / 0.1).powi(2)).exp() + 0.5 * (-((g + 0.4) / 0.2).powi(2)).exp() + 0.2
        })
        .collect();
    let water: Vec<f64> = grid
        .iter()
        .map(|g| (-((g - 0.6) / 0.15).powi(2)).exp())
        .collect();
    let x = Mat::new(
        2,
        120,
        [
            (0..120)
                .map(|j| 1.5 * reference[j] + 0.3 + 0.8 * water[j])
                .collect::<Vec<_>>(),
            (0..120)
                .map(|j| 0.8 * reference[j] - 0.1 * grid[j] + 0.2 * water[j])
                .collect(),
        ]
        .concat(),
    )
    .unwrap();
    let bad: Vec<Vec<f64>> = vec![water.clone(), water.iter().map(|v| 2.5 * v).collect()];
    for components in [1, 3] {
        let y = fit_transform(
            &format!(
                r#"{{"step":"EMSC","Reference":{reference:?},"Order":1,"InterferentSamples":{bad:?},"NumInterferentComponents":{components}}}"#
            ),
            &x,
        );
        assert_close(&y, &[reference.clone(), reference.clone()].concat(), 1e-10);
    }
    assert_eq!(
        fit_error(
            r#"{"step":"EMSC","InterferentSamples":[[1,1,1,1,1],[1,1,1,1,1]]}"#,
            &x,
            None
        ),
        "patworks:preprocessing:InterferenceSize"
    );
}

#[test]
fn every_batch5_step_fits_and_transforms_like_a_transformer() {
    // CoreRefactorParityTest's contract: transform(fit(X), X) equals
    // fit-transform, a batch equals its rows (row-wise steps), the width is
    // checked, NaN is refused.
    let x = noisy_signals(0.02, 4, 48, 5);
    let x = Mat::new(4, 48, x.data.iter().map(|v| v + 2.0).collect()).unwrap();
    let test = noisy_signals(0.02, 2, 48, 6);
    let test = Mat::new(2, 48, test.data.iter().map(|v| v + 2.0).collect()).unwrap();
    for json in [
        r#"{"step":"AirPLS","Lambda":1e4,"MaxIterations":30,"MaxIterationsAfterWarmStart":15,"NJobs":1}"#,
        r#"{"step":"AsLS","Lambda":1e4,"Asymmetry":0.01,"MaxIterations":30,"NJobs":1}"#,
        r#"{"step":"ArPLS","Lambda":1e4,"Tolerance":0.01,"MaxIterations":30,"NJobs":1}"#,
        r#"{"step":"WhittakerFilter","Lambda":1e3,"Solver":"banded","NJobs":1}"#,
        r#"{"step":"WhittakerFilter","Lambda":1e3,"Solver":"sparse","NJobs":1}"#,
        r#"{"step":"WhittakerFilter","Lambda":"gcv","LambdaScope":"calibration"}"#,
        r#"{"step":"EMSC","Order":2}"#,
        r#"{"step":"RNV"}"#,
        r#"{"step":"RubberbandBaseline"}"#,
        r#"{"step":"HampelFilter","Window":7,"Threshold":3}"#,
        r#"{"step":"BandNormalizer","Start":4,"End":24}"#,
        r#"{"step":"PeakNormalizer","Point":9}"#,
    ] {
        let s = step(json);
        let fitted = s.fit(&x, None).unwrap();
        let out = fitted.transform(&test).unwrap();
        assert_eq!((out.rows, out.cols), (2, 48), "{json}");
        assert!(out.data.iter().all(|v| v.is_finite()), "{json}");
        let rows = [
            fitted.transform(&test.select_rows(&[0])).unwrap().data,
            fitted.transform(&test.select_rows(&[1])).unwrap().data,
        ]
        .concat();
        assert_close(&out, &rows, 1e-12);
        assert_eq!(
            fitted.transform(&Mat::zeros(1, 47)).unwrap_err().id,
            "patworks:estimator:FeatureMismatch"
        );
        let mut nan = test.clone();
        nan.data[5] = f64::NAN;
        assert_eq!(
            fitted.transform(&nan).unwrap_err().id,
            "MATLAB:validators:mustBeFinite",
            "{json}"
        );
        // The recipe form reads back to the same step.
        assert_eq!(Step::from_json(&s.to_json()).unwrap(), s, "{json}");
    }
}

#[test]
fn short_and_constant_rows() {
    // One to three variables: no panic; what PATworks gives (the penalty
    // D'D is zero below three variables, so the Whittaker steps return the
    // spectrum and the baselines zero), or its error.
    for p in 1..=3 {
        let x = Mat::new(2, p, (0..2 * p).map(|k| 1.0 + k as f64 * 0.7).collect()).unwrap();
        for json in [
            r#"{"step":"AsLS"}"#,
            r#"{"step":"ArPLS"}"#,
            r#"{"step":"AirPLS"}"#,
            r#"{"step":"WhittakerFilter"}"#,
            r#"{"step":"WhittakerFilter","Lambda":"gcv"}"#,
            r#"{"step":"WhittakerFilter","Lambda":"cv","LambdaScope":"calibration"}"#,
            r#"{"step":"EMSC","Order":0}"#,
            r#"{"step":"RNV"}"#,
            r#"{"step":"RubberbandBaseline"}"#,
            r#"{"step":"BandNormalizer"}"#,
            r#"{"step":"PeakNormalizer"}"#,
        ] {
            if json.contains("EMSC") && p < 2 {
                continue; // Order 0 has two terms
            }
            let out = step(json).fit(&x, None).and_then(|f| f.transform(&x));
            match out {
                Ok(y) => assert_eq!((y.rows, y.cols), (2, p), "{json} p {p}"),
                Err(e) => panic!("{json} p {p}: {e}"),
            }
        }
        if p < 3 {
            for json in [
                r#"{"step":"AsLS"}"#,
                r#"{"step":"AirPLS"}"#,
                r#"{"step":"RubberbandBaseline"}"#,
            ] {
                assert_close(&fit_transform(json, &x), &vec![0.0; 2 * p], 1e-12);
            }
            assert_close(
                &fit_transform(r#"{"step":"WhittakerFilter"}"#, &x),
                &x.data,
                1e-12,
            );
        }
        assert_eq!(
            fit_error(r#"{"step":"HampelFilter","Window":5}"#, &x, None),
            "patworks:preprocessing:HampelWindow"
        );
        // EMSC's default Order 2 has four terms: more than p variables.
        assert_eq!(
            fit_error(r#"{"step":"EMSC"}"#, &x, None),
            "patworks:preprocessing:TooManyTerms"
        );
    }
    // A constant spectrum: baselines and the smoother keep it (a line is in
    // the penalty's null space), RNV gives 0 (zero spread plus Epsilon).
    let flat = Mat::new(1, 30, vec![2.5; 30]).unwrap();
    for json in [
        r#"{"step":"AsLS"}"#,
        r#"{"step":"ArPLS"}"#,
        r#"{"step":"AirPLS"}"#,
    ] {
        assert_close(&fit_transform(json, &flat), &[0.0; 30], 1e-9);
    }
    assert_close(
        &fit_transform(r#"{"step":"WhittakerFilter"}"#, &flat),
        &[2.5; 30],
        1e-9,
    );
    assert_close(&fit_transform(r#"{"step":"RNV"}"#, &flat), &[0.0; 30], 0.0);
}

#[test]
fn option_values_follow_patworks_validation() {
    // mustBeMember is case sensitive (Lambda "gcv"/"cv" is not: strcmpi).
    for json in [
        r#"{"step":"WhittakerFilter","Lambda":"gcv","LambdaScope":"Calibration"}"#,
        r#"{"step":"WhittakerFilter","Solver":"Sparse"}"#,
        r#"{"step":"AsLS","Solver":"BANDED"}"#,
        r#"{"step":"EMSC","Method":"Mean"}"#,
        r#"{"step":"BandNormalizer","Aggregation":"Area"}"#,
        r#"{"step":"PeakNormalizer","PositionUnits":"Index"}"#,
        // mustBeVector refuses an empty grid.
        r#"{"step":"WhittakerFilter","Lambda":"gcv","LambdaGrid":[]}"#,
    ] {
        assert_eq!(
            step_error(json),
            "patworks:preprocessing:InvalidOption",
            "{json}"
        );
    }
    assert!(Step::from_json(
        &Value::parse(r#"{"step":"WhittakerFilter","Lambda":"GCV"}"#).unwrap()
    )
    .is_ok());
    // A grid longer than 10000 lambdas is refused at once (it used to be
    // searched with a rows x grid matrix allocated up front, which a long
    // grid made exhaust the WebAssembly memory).
    let long: Vec<String> = (0..10_001).map(|k| format!("{}", 1.0 + k as f64)).collect();
    let grid = |values: &[String]| {
        format!(
            r#"{{"step":"WhittakerFilter","Lambda":"cv","LambdaGrid":[{}]}}"#,
            values.join(",")
        )
    };
    assert_eq!(
        step_error(&grid(&long)),
        "patworks:preprocessing:LambdaGridTooLong"
    );
    assert!(Step::from_json(&Value::parse(&grid(&long[..10_000])).unwrap()).is_ok());
    // The constructors' own shape checks and their identifiers.
    for (json, id) in [
        (
            r#"{"step":"PeakNormalizer","Point":[1,2]}"#,
            "PointOutOfRange",
        ),
        (r#"{"step":"BandNormalizer","Start":[1,2]}"#, "InvalidBand"),
        (r#"{"step":"BandNormalizer","End":[3,4]}"#, "InvalidBand"),
        (
            r#"{"step":"BandNormalizer","Axis":[[1,2,3],[4,5,6]]}"#,
            "AxisSize",
        ),
        (
            r#"{"step":"PeakNormalizer","Axis":[[1,2,3],[4,5,6]]}"#,
            "AxisSize",
        ),
        (
            r#"{"step":"PeakNormalizer","XAxis":[[1,2],[4,5]]}"#,
            "AxisSize",
        ),
        (
            r#"{"step":"EMSC","Reference":[[1,2,3],[4,5,6]]}"#,
            "ExpectedVector",
        ),
        (
            r#"{"step":"EMSC","Weights":[[1,2,3],[4,5,6]]}"#,
            "ExpectedVector",
        ),
        (
            r#"{"step":"EMSC","Interferences":[[1,2,3],[4,5]]}"#,
            "InterferenceSize",
        ),
        (
            r#"{"step":"EMSC","InterferentSamples":[[[1]]]}"#,
            "InterferenceSize",
        ),
        (
            r#"{"step":"WhittakerFilter","Weights":[[1,2],[3,4]]}"#,
            "InvalidWeights",
        ),
    ] {
        assert_eq!(
            step_error(json),
            format!("patworks:preprocessing:{id}"),
            "{json}"
        );
    }
    // One-element lists are scalars and one-row or one-column lists vectors,
    // as in MATLAB.
    for json in [
        r#"{"step":"PeakNormalizer","Point":[2]}"#,
        r#"{"step":"BandNormalizer","Start":[[1]],"End":[]}"#,
        r#"{"step":"EMSC","Reference":[[1],[2],[3]]}"#,
        r#"{"step":"BandNormalizer","Axis":[[1,2,3]]}"#,
    ] {
        assert!(
            Step::from_json(&Value::parse(json).unwrap()).is_ok(),
            "{json}"
        );
    }
    // An EMSC Order that cannot be fitted is refused before anything is
    // allocated (a huge Order used to exhaust the WebAssembly memory).
    let x = noisy_signals(0.01, 3, 50, 9);
    for order in ["48", "49", "100000", "1000000000"] {
        let json = format!(r#"{{"step":"EMSC","Order":{order}}}"#);
        if order == "48" {
            assert!(step(&json).fit(&x, None).is_ok());
        } else {
            assert_eq!(
                fit_error(&json, &x, None),
                "patworks:preprocessing:TooManyTerms"
            );
        }
    }
    assert_eq!(
        fit_error(
            r#"{"step":"EMSC","Order":46,"Interferences":[[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],[0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,1]],"InterferentSamples":[[2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1,2,1]]}"#,
            &x,
            None
        ),
        "patworks:preprocessing:TooManyTerms"
    );
}

#[test]
fn solver_sparse_has_no_definiteness_check() {
    // PATworks' "sparse" path is `A \ b` / `lu(A)` with no check: numbers
    // (non-finite for a singular system) where "banded" (chol) refuses.
    let x = mat(&[&[1.0, 2.0, 3.0, 4.0, 5.0], &[0.0, 1.0, 0.0, 1.0, 0.0]]);
    let banded = r#"{"step":"WhittakerFilter","Lambda":10,"Weights":[0,0,0,0,0]}"#;
    assert_eq!(
        fit_error(banded, &x, None),
        "patworks:preprocessing:SingularSystem"
    );
    let sparse =
        r#"{"step":"WhittakerFilter","Lambda":10,"Weights":[0,0,0,0,0],"Solver":"sparse"}"#;
    let y = fit_transform(sparse, &x);
    assert!(y.data.iter().any(|v| !v.is_finite()));
    let short = mat(&[&[1.0, 2.0]]);
    let y = fit_transform(
        r#"{"step":"AsLS","Lambda":10,"Asymmetry":0,"Solver":"sparse"}"#,
        &short,
    );
    assert_eq!((y.rows, y.cols), (1, 2));
    // AsLS with Asymmetry 1 on random walks: weight 0 below the baseline
    // leaves a nearly singular system that chol can refuse; the pivoted LU
    // returns finite numbers (as SciPy's splu does).
    let mut state = 0u64;
    let mut walk = Vec::new();
    for _ in 0..3 {
        let mut level = 0.0;
        for _ in 0..200 {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            level += ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5;
            walk.push(level);
        }
    }
    let walks = Mat::new(3, 200, walk).unwrap();
    let y = fit_transform(
        r#"{"step":"AsLS","Lambda":100,"Asymmetry":1,"Solver":"sparse"}"#,
        &walks,
    );
    assert!(y.data.iter().all(|v| v.is_finite()));
    let banded = step(r#"{"step":"AsLS","Lambda":100,"Asymmetry":1}"#)
        .fit(&walks, None)
        .unwrap()
        .transform(&walks);
    // Here chol fails (LAPACK's dpbtrf too), as PATworks' "banded" would.
    assert_eq!(
        banded.unwrap_err().id,
        "patworks:preprocessing:SingularSystem"
    );
}

#[test]
fn a_failing_baseline_names_the_spectrum() {
    // Values near the largest double: the weights of row 1 become NaN.
    let good: Vec<f64> = (0..20).map(|j| (0.4 * j as f64).sin() + 2.0).collect();
    let huge: Vec<f64> = good.iter().map(|v| v * 1e300).collect();
    let fitted = step(r#"{"step":"ArPLS"}"#)
        .fit(&mat(&[&good]), None)
        .unwrap();
    let error = fitted.transform(&mat(&[&good, &huge])).unwrap_err();
    assert_eq!((error.id, error.row), ("patworks:preprocessing:SingularSystem", Some(1)));
    assert!(error.message.ends_with("definite: row 1 (0-based)."), "{error}");
}
