//! Time PCA (6 components) on synthetic spectra of growing size.
//!
//!     cargo run --release -p patworks-core --example bench_pca

use patworks_core::{Mat, Pca};
use std::time::Instant;

/// Smooth spectra: a few Gaussian bands with random heights, plus noise.
fn spectra(n: usize, p: usize, seed: u64) -> Mat {
    let mut state = seed;
    let mut uniform = || {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (state >> 11) as f64 / (1u64 << 53) as f64
    };
    let mut data = Vec::with_capacity(n * p);
    for _ in 0..n {
        let heights: Vec<f64> = (0..5).map(|_| uniform()).collect();
        for j in 0..p {
            let x = j as f64 / p as f64;
            let signal: f64 = heights
                .iter()
                .enumerate()
                .map(|(b, h)| h * (-((x - 0.15 - 0.17 * b as f64) / 0.04).powi(2)).exp())
                .sum();
            data.push(signal + 0.001 * (uniform() - 0.5));
        }
    }
    Mat::new(n, p, data).unwrap()
}

fn main() {
    for (n, p) in [
        (40, 926),
        (100, 1000),
        (200, 2000),
        (500, 2000),
        (786, 2729),
        (1000, 2000),
    ] {
        let x = spectra(n, p, 7);
        let start = Instant::now();
        let pca = Pca::fit(&x, Some(6)).unwrap();
        let ms = start.elapsed().as_secs_f64() * 1e3;
        println!(
            "{n:>5} x {p:<5} PCA(6) {ms:>9.1} ms   first ratio {:.6}",
            pca.explained_variance_ratio[0]
        );
    }
}
