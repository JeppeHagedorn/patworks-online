//! Native timings of `Pls2::fit` (three responses, 10 LVs) on synthetic
//! spectra: the benchmark shapes 600 x 1001 and 786 x 2729 and the tall
//! shapes 5000 x 100 and 20000 x 16, each with algorithms 1 and 2, and PLS1
//! (`Pls`, first response) for comparison. Algorithm 1 costs about 2npA
//! multiply-adds, algorithm 2 about np^2/2 (forming X'X) + npA (T = XR), so
//! algorithm 2 pays off only for p below about 2A.
//! Prints a table; writes nothing.
//!
//!     cargo run --release -p patworks-core --example pls2_timing

use patworks_core::pls2::Algorithm;
use patworks_core::{Mat, Pls, Pls2, Pls2Options};
use std::time::Instant;

/// Eight Gaussian bands with random amplitudes per sample (as the shared
/// benchmark generator), and three responses: two linear in the
/// amplitudes, one nonlinear.
fn synthetic(n: usize, p: usize, seed: u32) -> (Mat, Mat) {
    let mut state = seed;
    let mut u = || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    };
    let bands: Vec<(f64, f64)> = (0..8)
        .map(|_| (u() * p as f64, p as f64 * (0.02 + 0.08 * u())))
        .collect();
    let mut x = Vec::with_capacity(n * p);
    let mut y = Vec::with_capacity(n * 3);
    for _ in 0..n {
        let a: Vec<f64> = (0..8).map(|_| u()).collect();
        y.push(3.0 * a[0] - 2.0 * a[3] + 0.05 * u());
        y.push(a[1] + a[5] + 0.05 * u());
        y.push(a[2] * a[6] + 0.05 * u());
        for j in 0..p {
            let mut value = 0.01 * u();
            for (k, (centre, width)) in bands.iter().enumerate() {
                let d = (j as f64 - centre) / width;
                value += a[k] * (-0.5 * d * d).exp();
            }
            x.push(value);
        }
    }
    (Mat::new(n, p, x).unwrap(), Mat::new(n, 3, y).unwrap())
}

/// Median seconds over repeated calls (one warm-up; at least 5 calls and
/// 1 s, at most 50).
fn time(mut f: impl FnMut()) -> f64 {
    f();
    let mut samples = Vec::new();
    let start = Instant::now();
    while samples.len() < 5 || (start.elapsed().as_secs_f64() < 1.0 && samples.len() < 50) {
        let t = Instant::now();
        f();
        samples.push(t.elapsed().as_secs_f64());
    }
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    samples[samples.len() / 2]
}

fn main() {
    println!(
        "{:>12} {:>14} {:>14} {:>14}",
        "n x p", "Pls2 alg 1", "Pls2 alg 2", "PLS1 (Pls)"
    );
    for (n, p) in [(600, 1001), (786, 2729), (5000, 100), (20000, 16)] {
        let (x, y) = synthetic(n, p, 12345);
        let y1 = y.column(0);
        let mut row = Vec::new();
        for algorithm in [Algorithm::Ikpls1, Algorithm::Ikpls2] {
            let options = Pls2Options {
                num_components: 10,
                scale: false,
                algorithm,
            };
            row.push(time(|| {
                std::hint::black_box(Pls2::fit(&x, &y, &options).unwrap());
            }));
        }
        row.push(time(|| {
            std::hint::black_box(Pls::fit(&x, &y1, 10, false).unwrap());
        }));
        println!(
            "{:>12} {:>11.2} ms {:>11.2} ms {:>11.2} ms",
            format!("{n} x {p}"),
            row[0] * 1e3,
            row[1] * 1e3,
            row[2] * 1e3
        );
    }
}
