//! Native timings of the Q-residual limits (`QResiduals::limits`) for a
//! 10-LV PLS model on synthetic spectra of several shapes. Prints the
//! three limits and the time; writes nothing.
//!
//!     cargo run --release -p patworks-core --example qlimit_timing

use patworks_core::outliers::{Latent, QResiduals};
use patworks_core::{Mat, Pls};
use std::time::Instant;

fn synthetic(n: usize, p: usize, seed: u32) -> (Mat, Vec<f64>) {
    let mut state = seed;
    let mut u = || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    };
    let bands: Vec<(f64, f64)> = (0..8)
        .map(|_| (u() * p as f64, p as f64 * (0.02 + 0.08 * u())))
        .collect();
    let mut x = Vec::with_capacity(n * p);
    let mut y = Vec::with_capacity(n);
    for _ in 0..n {
        let a: Vec<f64> = (0..8).map(|_| u()).collect();
        y.push(3.0 * a[0] - 2.0 * a[3] + 0.05 * u());
        for j in 0..p {
            let mut value = 0.01 * u();
            for (k, (centre, width)) in bands.iter().enumerate() {
                let d = (j as f64 - centre) / width;
                value += a[k] * (-0.5 * d * d).exp();
            }
            x.push(value);
        }
    }
    (Mat::new(n, p, x).unwrap(), y)
}

fn main() {
    for (n, p) in [(200, 900), (786, 2729), (1000, 900), (2000, 1500)] {
        let (x, y) = synthetic(n, p, 7);
        let model = Pls::fit(&x, &y, 10, false).unwrap();
        let start = Instant::now();
        let limits = QResiduals::limits(Latent::Pls(&model), &x, 0.95).unwrap();
        println!(
            "{n:>5} x {p:<5} {:>8.3} s  limits {:?}",
            start.elapsed().as_secs_f64(),
            limits
        );
    }
}
