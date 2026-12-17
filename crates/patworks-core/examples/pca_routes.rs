//! Accuracy and speed of PCA's two routes (exact Jacobi SVD against the
//! leading-triplet route) on real and synthetic spectra, raw and after SNV.
//! The glucose study is read from local-data/ when present (not committed).
//!
//!   cargo run --release -p patworks-core --example pca_routes

use patworks_core::pca::{decompose, Route};
use patworks_core::{snv, Mat};
use std::time::Instant;

fn centered(x: &Mat) -> Mat {
    let mean = x.column_means();
    let mut out = x.clone();
    for i in 0..x.rows {
        for (v, m) in out.row_mut(i).iter_mut().zip(&mean) {
            *v -= m;
        }
    }
    out
}

fn synthetic(n: usize, p: usize) -> Mat {
    // Same generator as web/bench-core.js (seed 12345).
    let mut state: u32 = 12345;
    let mut u = || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    };
    let bands: Vec<(f64, f64)> = (0..8)
        .map(|_| {
            let c = u() * p as f64;
            (c, p as f64 * (0.02 + 0.08 * u()))
        })
        .collect();
    let mut data = vec![0.0; n * p];
    for i in 0..n {
        let a: Vec<f64> = (0..8).map(|_| u()).collect();
        let _ = u();
        for j in 0..p {
            let mut value = 0.01 * u();
            for (k, (c, w)) in bands.iter().enumerate() {
                let d = (j as f64 - c) / w;
                value += a[k] * (-0.5 * d * d).exp();
            }
            data[i * p + j] = value;
        }
    }
    Mat::new(n, p, data).unwrap()
}

fn main() {
    let mut sets: Vec<(String, Mat)> = Vec::new();
    let beer: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string("web/data/beer.json").unwrap()).unwrap();
    let rows: Vec<Vec<f64>> = beer["calibration"]["X"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            r.as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_f64().unwrap())
                .collect()
        })
        .collect();
    let p = rows[0].len();
    sets.push((
        "beer".into(),
        Mat::new(rows.len(), p, rows.concat()).unwrap(),
    ));
    if let Ok(bytes) = std::fs::read("local-data/glucose.X.f64") {
        let data: Vec<f64> = bytes
            .chunks_exact(8)
            .map(|c| f64::from_le_bytes(c.try_into().unwrap()))
            .collect();
        sets.push(("glucose".into(), Mat::new(786, 2729, data).unwrap()));
    }
    sets.push(("synthetic 600x1001".into(), synthetic(600, 1001)));
    sets.push(("synthetic 786x2729".into(), synthetic(786, 2729)));

    println!(
        "{:<26}{:>4}{:>12}{:>14}{:>14}{:>14}{:>11}{:>11}",
        "data", "k", "s_k/s_1", "max rel ds", "max |dv|", "max |dscore|", "exact ms", "top ms"
    );
    for (name, raw) in &sets {
        for (label, x) in [("raw", raw.clone()), ("SNV", snv(raw).unwrap())] {
            let c = centered(&x);
            for &k in &[2usize, 6, 10, 20] {
                let t = Instant::now();
                let exact = decompose(&c, k, Route::Exact);
                let exact_ms = t.elapsed().as_secs_f64() * 1e3;
                let t = Instant::now();
                let top = decompose(&c, k, Route::Top);
                let top_ms = t.elapsed().as_secs_f64() * 1e3;
                let mut ds: f64 = 0.0;
                let mut dv: f64 = 0.0;
                let mut dscore: f64 = 0.0;
                let score_scale = exact.s[0];
                for a in 0..k {
                    ds = ds.max((top.s[a] - exact.s[a]).abs() / exact.s[a]);
                    let (ve, vt) = (exact.v.column(a), top.v.column(a));
                    let sign: f64 = ve.iter().zip(&vt).map(|(x, y)| x * y).sum::<f64>().signum();
                    dv = dv.max(
                        ve.iter()
                            .zip(&vt)
                            .map(|(x, y)| (x - sign * y).abs())
                            .fold(0.0, f64::max),
                    );
                    for i in 0..c.rows {
                        let se = exact.u.get(i, a) * exact.s[a];
                        let st = top.u.get(i, a) * top.s[a];
                        dscore = dscore.max((se - sign * st).abs() / score_scale);
                    }
                }
                println!(
                    "{:<26}{:>4}{:>12.2e}{:>14.2e}{:>14.2e}{:>14.2e}{:>11.0}{:>11.0}",
                    format!("{name} {label}"),
                    k,
                    exact.s[k - 1] / exact.s[0],
                    ds,
                    dv,
                    dscore,
                    exact_ms,
                    top_ms
                );
            }
        }
    }
}
