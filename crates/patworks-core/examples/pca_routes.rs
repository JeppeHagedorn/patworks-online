//! Accuracy and speed of PCA's routes against the exact Jacobi SVD: the
//! cross-product route (`Top`), the Krylov route (`Krylov`, with Auto's
//! allowance) and the automatic choice (`Auto`), on real and synthetic spectra,
//! raw and after SNV, then on adversarial spectra (repeated and clustered
//! singular values, tiny gaps at the cut, rank deficiency, extreme scales,
//! flat and slowly decaying spectra). The glucose study is read from
//! local-data/ when present (not committed).
//!
//!   cargo run --release -p patworks-core --example pca_routes
//!
//! Errors, all against the exact route: `ds` the largest relative error of a
//! kept singular value, `dv` the largest error of a loading (up to sign; only
//! components whose singular value is at least 1e-6 * s_1 away from its
//! neighbours, the others being arbitrary within their cluster), `dsc` the
//! largest error of a score relative to s_1 (same components), `dfit` the
//! largest error of the rank-k reconstruction relative to s_1 (a check that
//! covers clustered components), `dnv` the relative error of the noise
//! variance (not measured, 0, when the variances underflow). A Krylov column
//! of `-` means that route did not converge within Auto's allowance; it then
//! falls back to the exact route, whose time `kr ms` then includes. Times are
//! single runs.

use patworks_core::pca::{decompose, Decomposition, Route};
use patworks_core::svd::svd_partial;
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

/// Pseudo-random uniform values in [-0.5, 0.5).
fn uniform(count: usize, seed: u64) -> Vec<f64> {
    let mut state = seed;
    (0..count)
        .map(|_| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
        })
        .collect()
}

/// Makes `x` orthonormal to `basis` (Gram-Schmidt, twice) and appends it.
fn push_orthonormal(basis: &mut Vec<Vec<f64>>, mut x: Vec<f64>) {
    for _ in 0..2 {
        for q in basis.iter() {
            let h: f64 = q.iter().zip(&x).map(|(a, b)| a * b).sum();
            x.iter_mut().zip(q).for_each(|(xi, qi)| *xi -= h * qi);
        }
    }
    let norm = x.iter().map(|v| v * v).sum::<f64>().sqrt();
    x.iter_mut().for_each(|v| *v /= norm);
    basis.push(x);
}

/// An m x n matrix with the given singular values (min(m, n) of them) and
/// pseudo-random singular vectors. U is orthogonal to the ones vector, so the
/// matrix is centred and the exact route sees this spectrum up to rounding.
fn with_spectrum(m: usize, n: usize, values: &[f64], seed: u64) -> Mat {
    let r = values.len();
    let mut u = vec![vec![1.0 / (m as f64).sqrt(); m]];
    let raw = uniform(m * r, seed);
    for c in 0..r {
        push_orthonormal(&mut u, raw[c * m..(c + 1) * m].to_vec());
    }
    let mut v = Vec::new();
    let raw = uniform(n * r, seed + 1);
    for c in 0..r {
        push_orthonormal(&mut v, raw[c * n..(c + 1) * n].to_vec());
    }
    let mut data = vec![0.0; m * n];
    for c in 0..r {
        if values[c] == 0.0 {
            continue;
        }
        for i in 0..m {
            let w = u[c + 1][i] * values[c];
            for (d, x) in data[i * n..(i + 1) * n].iter_mut().zip(&v[c]) {
                *d += w * x;
            }
        }
    }
    Mat::new(m, n, data).unwrap()
}

#[derive(Default, Clone, Copy)]
struct Errors {
    ds: f64,
    dv: f64,
    dscore: f64,
    dfit: f64,
    dnoise: f64,
}

impl Errors {
    fn worst(self, o: Errors) -> Errors {
        Errors {
            ds: self.ds.max(o.ds),
            dv: self.dv.max(o.dv),
            dscore: self.dscore.max(o.dscore),
            dfit: self.dfit.max(o.dfit),
            dnoise: self.dnoise.max(o.dnoise),
        }
    }
    fn cells(&self) -> String {
        format!(
            "{:>9.1e}{:>9.1e}{:>9.1e}{:>9.1e}{:>9.1e}",
            self.ds, self.dv, self.dscore, self.dfit, self.dnoise
        )
    }
}

/// The exact reference from one full SVD: all singular values, and the
/// vectors of the leading ones.
struct Exact {
    s: Vec<f64>,
    u: Mat,
    v: Mat,
}

fn compare(c: &Mat, k: usize, exact: &Exact, got: &Decomposition) -> Errors {
    let s1 = exact.s[0];
    let mut e = Errors::default();
    for a in 0..k {
        e.ds = e.ds.max((got.s[a] - exact.s[a]).abs() / exact.s[a]);
        let (ve, vt) = (exact.v.column(a), got.v.column(a));
        let sign = ve.iter().zip(&vt).map(|(x, y)| x * y).sum::<f64>().signum();
        let separated = (a == 0 || exact.s[a - 1] - exact.s[a] > 1e-6 * s1)
            && exact.s[a] - exact.s[a + 1] > 1e-6 * s1;
        if separated {
            e.dv = e.dv.max(
                ve.iter()
                    .zip(&vt)
                    .map(|(x, y)| (x - sign * y).abs())
                    .fold(0.0, f64::max),
            );
            for i in 0..c.rows {
                let se = exact.u.get(i, a) * exact.s[a];
                let st = got.u.get(i, a) * got.s[a];
                e.dscore = e.dscore.max((se - sign * st).abs() / s1);
            }
        }
    }
    // Rank-k reconstructions.
    let (ve, vg) = (
        (0..k).map(|a| exact.v.column(a)).collect::<Vec<_>>(),
        (0..k).map(|a| got.v.column(a)).collect::<Vec<_>>(),
    );
    let mut row_e = vec![0.0; c.cols];
    let mut row_g = vec![0.0; c.cols];
    for i in 0..c.rows {
        row_e.fill(0.0);
        row_g.fill(0.0);
        for a in 0..k {
            let (we, wg) = (exact.u.get(i, a) * exact.s[a], got.u.get(i, a) * got.s[a]);
            for ((re, rg), (xe, xg)) in row_e
                .iter_mut()
                .zip(row_g.iter_mut())
                .zip(ve[a].iter().zip(&vg[a]))
            {
                *re += we * xe;
                *rg += wg * xg;
            }
        }
        for (x, y) in row_e.iter().zip(&row_g) {
            e.dfit = e.dfit.max((x - y).abs() / s1);
        }
    }
    let noise: f64 = exact.s[k..].iter().map(|s| s * s).sum();
    let total: f64 = exact.s.iter().map(|s| s * s).sum();
    e.dnoise = if !(total > 0.0 && total.is_finite()) {
        // The variances themselves underflow or overflow (data near 1e-170).
        0.0
    } else if noise > 1e-20 * total {
        (got.discarded_square - noise).abs() / noise
    } else {
        // No noise: relative to the total.
        (got.discarded_square - noise).abs() / total
    };
    e
}

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1e3
}

fn label(route: Route) -> &'static str {
    match route {
        Route::Exact => "exact",
        Route::Top => "top",
        Route::Krylov => "krylov",
        Route::Auto => "auto",
    }
}

#[derive(Default)]
struct Summary {
    top: Errors,
    krylov: Errors,
    auto: Errors,
    krylov_used: usize,
    cases: usize,
}

fn header() {
    println!(
        "{:<26}{:>4}{:>9}{:>9} |{:>9}{:>9}{:>9}{:>9}{:>9} |{:>9}{:>9}{:>9}{:>9}{:>9}{:>9} |{:>7}{:>9}{:>8}{:>8}{:>8}",
        "data", "k", "s_k/s_1", "gap/s_1", "top ds", "dv", "dsc", "dfit", "dnv", "kr bound", "ds", "dv",
        "dsc", "dfit", "dnv", "auto", "exact ms", "top ms", "kr ms", "auto ms"
    );
}

fn run(name: &str, c: &Mat, ks: &[usize], summary: &mut Summary) {
    let kmax = *ks.iter().max().unwrap();
    // The reference on the data scaled by a power of two, as `decompose`
    // does, so that extreme scales neither overflow nor underflow.
    let largest = c.data.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let exponent = largest.log2().round() as i32;
    let scaled = Mat::new(
        c.rows,
        c.cols,
        c.data.iter().map(|v| v * 2f64.powi(-exponent)).collect(),
    )
    .unwrap();
    let t = Instant::now();
    let full = svd_partial(&scaled, kmax + 1);
    let exact_ms = ms(t);
    let exact = Exact {
        s: full.s.iter().map(|s| s * 2f64.powi(exponent)).collect(),
        u: full.u,
        v: full.v,
    };
    for &k in ks {
        let t = Instant::now();
        let top = decompose(c, k, Route::Top);
        let top_ms = ms(t);
        let t = Instant::now();
        let krylov = decompose(c, k, Route::Krylov);
        let krylov_ms = ms(t);
        let t = Instant::now();
        let auto = decompose(c, k, Route::Auto);
        let auto_ms = ms(t);
        let e_top = compare(c, k, &exact, &top);
        let e_auto = compare(c, k, &exact, &auto);
        let krylov_cells = if krylov.route == Route::Krylov {
            let e = compare(c, k, &exact, &krylov);
            if auto.route == Route::Krylov {
                summary.krylov = summary.krylov.worst(e);
                summary.krylov_used += 1;
            }
            format!("{:>9.1e}{}", krylov.krylov_bound, e.cells())
        } else {
            format!("{:>9}{:>45}", "-", "")
        };
        summary.top = summary.top.worst(e_top);
        summary.auto = summary.auto.worst(e_auto);
        summary.cases += 1;
        println!(
            "{:<26}{:>4}{:>9.1e}{:>9.1e} |{} |{} |{:>7}{:>9.0}{:>8.1}{:>8.1}{:>8.1}",
            name,
            k,
            exact.s[k - 1] / exact.s[0],
            (exact.s[k - 1] - exact.s[k]) / exact.s[0],
            e_top.cells(),
            krylov_cells,
            label(auto.route),
            exact_ms,
            top_ms,
            krylov_ms,
            auto_ms
        );
    }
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

    println!("Spectra, raw and SNV");
    header();
    let mut spectra = Summary::default();
    for (name, raw) in &sets {
        for (transform, x) in [("raw", raw.clone()), ("SNV", snv(raw).unwrap())] {
            let c = centered(&x);
            run(
                &format!("{name} {transform}"),
                &c,
                &[2, 6, 10, 20],
                &mut spectra,
            );
            if name == "glucose" || !sets.iter().any(|(n, _)| n == "glucose") && name == "beer" {
                // A tall matrix: the same, transposed (the routes see the
                // same spectrum, with the sides swapped).
                let mut tall = Mat::zeros(c.cols, c.rows);
                for i in 0..c.rows {
                    for j in 0..c.cols {
                        tall.data[j * c.rows + i] = c.get(i, j);
                    }
                }
                run(
                    &format!("{name} {transform} transp."),
                    &tall,
                    &[2, 6, 10, 20],
                    &mut spectra,
                );
            }
        }
    }

    println!("\nAdversarial spectra (prescribed singular values, random vectors, centred)");
    header();
    let mut adversarial = Summary::default();
    let tail = |r: usize, from: usize, scale: f64| -> Vec<f64> {
        (from..r)
            .map(|i| scale * 0.97f64.powi((i - from) as i32))
            .collect()
    };
    // (name, rows, columns, singular values, component counts)
    type Case = (String, usize, usize, Vec<f64>, Vec<usize>);
    let mut cases: Vec<Case> = Vec::new();
    for (m, n) in [(200usize, 600usize), (500, 150)] {
        let r = m.min(n);
        let shape = format!("{m}x{n}");
        let geometric: Vec<f64> = (0..r).map(|i| 0.7f64.powi(i as i32)).collect();
        cases.push((
            format!("geometric {shape}"),
            m,
            n,
            geometric,
            vec![2, 6, 10, 20],
        ));
        let mut s = vec![1.0, 0.5, 0.5, 0.5, 0.25, 0.2];
        s.extend(tail(r, 6, 1e-3));
        cases.push((format!("repeated inside {shape}"), m, n, s, vec![6]));
        let mut s = vec![1.0, 0.5, 0.5 * (1.0 + 1e-9), 0.5 * (1.0 - 1e-9), 0.25, 0.2];
        s.extend(tail(r, 6, 1e-3));
        cases.push((format!("clustered inside {shape}"), m, n, s, vec![6]));
        let mut s = vec![1.0, 0.8, 0.6, 0.4, 0.3, 0.2, 0.2, 0.2];
        s.extend(tail(r, 8, 1e-3));
        cases.push((format!("repeated at cut {shape}"), m, n, s, vec![6]));
        let mut s = vec![1.0; 12];
        s.extend(tail(r, 12, 1e-2));
        cases.push((format!("12-fold s_1 {shape}"), m, n, s, vec![2, 6, 10]));
        for gap in [1e-9, 1e-6, 1e-4, 1e-2] {
            let mut s = vec![1.0, 0.8, 0.6, 0.4, 0.3, 0.2, 0.2 * (1.0 - gap)];
            s.extend(tail(r, 7, 1e-3));
            cases.push((format!("gap {gap:.0e} at cut {shape}"), m, n, s, vec![6]));
        }
        for rank in [4usize, 6] {
            let mut s: Vec<f64> = (0..rank).map(|i| 0.6f64.powi(i as i32)).collect();
            s.resize(r, 0.0);
            cases.push((format!("rank {rank} {shape}"), m, n, s, vec![6]));
        }
        let graded: Vec<f64> = (0..r).map(|i| 10f64.powf(-(i as f64) / 2.0)).collect();
        cases.push((
            format!("graded 10^-i/2 {shape}"),
            m,
            n,
            graded,
            vec![2, 6, 20],
        ));
        let slow: Vec<f64> = (0..r).map(|i| 1.0 / (i + 1) as f64).collect();
        cases.push((format!("slow 1/i {shape}"), m, n, slow, vec![2, 6, 20]));
        // Three values, then a plateau of near-equal ones (the next value
        // converges slowly).
        let plateau: Vec<f64> = (0..r)
            .map(|i| {
                if i < 3 {
                    1.0 - 0.05 * i as f64
                } else {
                    0.45 * (1.0 - 1e-3 * i as f64)
                }
            })
            .collect();
        cases.push((format!("plateau {shape}"), m, n, plateau, vec![3]));
    }
    for (name, m, n, values, ks) in &cases {
        let a = with_spectrum(*m, *n, values, 99);
        run(name, &a, ks, &mut adversarial);
    }
    let flat = Mat::new(300, 900, uniform(300 * 900, 5)).unwrap();
    run(
        "uniform noise 300x900",
        &centered(&flat),
        &[2, 6, 20],
        &mut adversarial,
    );
    let base: Vec<f64> = (0..200).map(|i| 0.7f64.powi(i)).collect();
    let a = with_spectrum(200, 600, &base, 99);
    for scale in [1e-170, 1e-80, 1e80, 1e150] {
        let scaled = Mat::new(200, 600, a.data.iter().map(|v| v * scale).collect()).unwrap();
        run(
            &format!("geometric x {scale:.0e}"),
            &scaled,
            &[6],
            &mut adversarial,
        );
    }

    for (title, summary) in [("spectra", &spectra), ("adversarial", &adversarial)] {
        println!(
            "\nWorst over the {} {title} cases (ds, dv, dsc, dfit, dnv):",
            summary.cases
        );
        println!("  top (forced)                    {}", summary.top.cells());
        println!(
            "  krylov, where Auto took it ({:>2}) {}",
            summary.krylov_used,
            summary.krylov.cells()
        );
        println!("  auto                            {}", summary.auto.cells());
    }
}
