//! PCR influence on data large enough for the leading-triplet SVD route
//! (min(n, p) >= 64 and 4 A <= min(n, p)) and on the exact route: the
//! stored scores are the projection of the calibration rows on the loadings,
//! so PATworks' calibration check (scores reproduced to 128 eps n) passes on
//! both routes, and Cook's distance agrees with the closed form on the
//! scores of an exact SVD. Glucose-shaped synthetic spectra (120 x 200,
//! Gaussian bands with drifting baselines), after MSC as well as raw.

#![allow(clippy::needless_range_loop)]

use patworks_core::influence::{regression_influence, Regression};
use patworks_core::pipeline::Preprocessing;
use patworks_core::sample_diagnostics::{sample_diagnostics, SampleDiagnosticsOptions};
use patworks_core::svd::svd_econ;
use patworks_core::{Mat, Pcr, RegressionOptions};

/// `bands` Gaussian bands; with few bands the later components are noise
/// with close singular values, where the leading-triplet route's U .* s
/// strays furthest from Z * P.
fn spectra(n: usize, p: usize, bands: usize) -> (Mat, Vec<f64>) {
    let mut state = 1u64;
    let mut uniform = || {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (state >> 11) as f64 / (1u64 << 53) as f64
    };
    let centres: Vec<f64> = (0..bands).map(|_| uniform()).collect();
    let widths: Vec<f64> = (0..bands).map(|_| 0.01 + 0.05 * uniform()).collect();
    let mut x = Mat::zeros(n, p);
    let mut y = vec![0.0; n];
    for i in 0..n {
        let amounts: Vec<f64> = (0..bands).map(|_| uniform()).collect();
        let (offset, slope, gain) = (0.2 * uniform(), 0.1 * uniform(), 0.8 + 0.4 * uniform());
        y[i] = 3.0 * amounts[0] - amounts[1] + 0.01 * uniform();
        for j in 0..p {
            let w = j as f64 / (p - 1) as f64;
            let signal: f64 = (0..bands)
                .map(|b| amounts[b] * (-((w - centres[b]) / widths[b]).powi(2)).exp())
                .sum();
            let noise =
                (-2.0 * (1.0 - uniform()).ln()).sqrt() * (std::f64::consts::TAU * uniform()).cos();
            x.data[i * p + j] = gain * signal + offset + slope * w + 1e-3 * noise;
        }
    }
    (x, y)
}

/// Cook (1977) on [1 T], T the scores of the leading `a` right singular
/// vectors of the exact SVD of the centred rows.
fn exact_cook(z: &Mat, y: &[f64], a: usize) -> Vec<f64> {
    let n = z.rows;
    let mean = z.column_means();
    let mut c = z.clone();
    for i in 0..n {
        for (v, m) in c.row_mut(i).iter_mut().zip(&mean) {
            *v -= m;
        }
    }
    let svd = svd_econ(&c);
    // Orthonormal basis of [1 T]: the constant and the left singular vectors.
    let mut basis: Vec<Vec<f64>> = vec![vec![1.0 / (n as f64).sqrt(); n]];
    basis.extend((0..a).map(|k| svd.u.column(k)));
    let h: Vec<f64> = (0..n)
        .map(|i| basis.iter().map(|b| b[i] * b[i]).sum())
        .collect();
    let fit: Vec<f64> = (0..n)
        .map(|i| {
            basis
                .iter()
                .map(|b| b[i] * b.iter().zip(y).map(|(u, v)| u * v).sum::<f64>())
                .sum()
        })
        .collect();
    let e: Vec<f64> = (0..n).map(|i| y[i] - fit[i]).collect();
    let p = (a + 1) as f64;
    let s2 = e.iter().map(|v| v * v).sum::<f64>() / (n as f64 - p);
    (0..n)
        .map(|i| e[i] * e[i] / (p * s2) * h[i] / (1.0 - h[i]).powi(2))
        .collect()
}

#[test]
fn pcr_influence_passes_the_calibration_check_on_both_svd_routes() {
    let cal: Vec<usize> = (0..120).collect();
    let other: Vec<usize> = (120..150).collect();
    for (bands, prefix) in [
        (4, r#"[{"step":"MSC"}]"#),
        (4, "[]"),
        (30, r#"[{"step":"MSC"}]"#),
        (30, "[]"),
    ] {
        let (x_all, y_all) = spectra(150, 200, bands);
        let steps =
            Preprocessing::from_json(&patworks_core::json::Value::parse(prefix).unwrap()).unwrap();
        let (fit, z) = steps.fit_transform(&x_all.select_rows(&cal), None).unwrap();
        let z_other = fit.transform(&x_all.select_rows(&other)).unwrap();
        let y: Vec<f64> = cal.iter().map(|&i| y_all[i]).collect();
        let y_other: Vec<f64> = other.iter().map(|&i| y_all[i]).collect();
        // 8 of 120: the leading-triplet route; 40 of 120: the exact route.
        for a in [8, 12, 40] {
            let label = format!("{bands} bands, {prefix} pcr({a})");
            let pcr = Pcr::fit(&z, &y, a, RegressionOptions::default()).unwrap();
            let model = Regression::Pcr(&pcr);
            let ym = Mat::new(120, 1, y.clone()).unwrap();
            let influence = regression_influence(model, &z, &ym, None, None)
                .unwrap_or_else(|e| panic!("{label}: {e}"));
            let again = pcr.transform(&z).unwrap();
            assert!(
                again
                    .data
                    .iter()
                    .zip(&pcr.x_scores.data)
                    .all(|(u, v)| u.to_bits() == v.to_bits()),
                "{label}: transform(Xcal) reproduces the stored scores"
            );
            let cook = &influence.cooks_distance[a - 1].data;
            let exact = exact_cook(&z, &y, a);
            let scale = exact.iter().fold(0.0f64, |m, v| m.max(v.abs()));
            let worst = cook
                .iter()
                .zip(&exact)
                .map(|(u, v)| (u - v).abs())
                .fold(0.0, f64::max)
                / scale;
            assert!(
                worst < 1e-8,
                "{label}: Cook differs from the exact SVD's by {worst:e}"
            );
            let table = sample_diagnostics(
                model,
                &z,
                &ym,
                &z_other,
                &Mat::new(30, 1, y_other.clone()).unwrap(),
                SampleDiagnosticsOptions::default(),
            )
            .unwrap_or_else(|e| panic!("{label}: {e}"));
            assert_eq!(table.rows.len(), 150);
        }
    }
}
