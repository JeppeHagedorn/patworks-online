//! Native timings of the shared benchmark workloads (see web/bench-core.js for
//! the workloads and the synthetic-spectra generator, reproduced here draw for
//! draw). Writes JSON for tools/bench_report.mjs.
//!
//!     cargo run --release -p patworks-core --example bench -- [--large] [--out bench/results/native.json]

use patworks_core::json::Value;
use patworks_core::pipeline::{cross_validate_pipeline_pls, Preprocessing};
use patworks_core::splits::SplitMethod;
use patworks_core::{cross_validate_pls, make_fold_ids, snv, Mat, Pca, Pls};
use std::time::Instant;

const SEED: u32 = 12345;

fn synthetic(n: usize, p: usize, seed: u32) -> (Mat, Vec<f64>) {
    let mut state = seed;
    let mut u = || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    };
    let mut bands = Vec::with_capacity(8);
    for _ in 0..8 {
        let centre = u() * p as f64;
        let width = p as f64 * (0.02 + 0.08 * u());
        bands.push((centre, width));
    }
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

/// The beer calibration spectra from web/data/beer.json.
fn beer() -> (Mat, Vec<f64>) {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web/data/beer.json");
    let text = std::fs::read_to_string(path).expect("web/data/beer.json");
    let value: serde_json::Value = serde_json::from_str(&text).unwrap();
    let rows = value["calibration"]["X"].as_array().unwrap();
    let p = rows[0].as_array().unwrap().len();
    let x: Vec<f64> = rows
        .iter()
        .flat_map(|r| r.as_array().unwrap().iter().map(|v| v.as_f64().unwrap()))
        .collect();
    let y: Vec<f64> = value["calibration"]["y"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    (Mat::new(rows.len(), p, x).unwrap(), y)
}

struct Timing {
    median: f64,
    min: f64,
    max: f64,
    runs: usize,
    batch: usize,
}

/// Same rule as web/bench-core.js. One warm-up call; a call over 5 s is
/// timed once more alone. A faster one is repeated in batches of a doubling
/// size until a batch takes at least 10 ms (coarse browser timers), and
/// batches are timed until at least 5 of them and 1 s, at most 50. Times are
/// per call.
fn time(mut f: impl FnMut()) -> Timing {
    let ms = |t: Instant| t.elapsed().as_secs_f64() * 1e3;
    let t0 = Instant::now();
    f();
    let first = ms(t0);
    if first > 5000.0 {
        let t1 = Instant::now();
        f();
        let once = ms(t1);
        return Timing {
            median: once,
            min: once,
            max: once,
            runs: 1,
            batch: 1,
        };
    }
    let mut batch = 1usize;
    if first < 10.0 {
        loop {
            let t = Instant::now();
            for _ in 0..batch {
                f();
            }
            if ms(t) >= 10.0 || batch >= 1 << 20 {
                break;
            }
            batch *= 2;
        }
    }
    let mut samples = Vec::new();
    let mut total = 0.0;
    while (samples.len() < 5 || total < 1000.0) && samples.len() < 50 {
        let t = Instant::now();
        for _ in 0..batch {
            f();
        }
        let e = ms(t);
        samples.push(e / batch as f64);
        total += e;
    }
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    Timing {
        median: samples[samples.len() / 2],
        min: samples[0],
        max: *samples.last().unwrap(),
        runs: samples.len(),
        batch,
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let large = args.iter().any(|a| a == "--large");
    let out = args
        .iter()
        .position(|a| a == "--out")
        .map(|i| args[i + 1].clone());
    let workloads: [(&str, usize, usize, bool); 5] = [
        ("beer", 40, 926, false),
        ("600x251", 600, 251, false),
        ("600x1001", 600, 1001, false),
        ("786x2729", 786, 2729, false),
        ("2000x2000", 2000, 2000, true),
    ];
    let mut json = Vec::new();
    println!(
        "{:<12}{:>14}{:>14}{:>14}{:>14}{:>14}{:>14}{:>14}{:>14}   (median ms)",
        "workload",
        "snv",
        "pls10_fit",
        "pls10_predict",
        "cv5_pls10",
        "pca6",
        "sg15_d1",
        "msc",
        "cv5_msc_pls10"
    );
    for (name, n, p, is_large) in workloads {
        if is_large && !large {
            continue;
        }
        let (x, y) = if name == "beer" {
            beer()
        } else {
            synthetic(n, p, SEED)
        };
        let folds = make_fold_ids(n, SplitMethod::Venetian { block_size: 1 }, 5).unwrap();
        let model = Pls::fit(&x, &y, 10, false).unwrap();
        let mut timings: Vec<(&str, Option<Timing>)> = vec![
            ("snv", Some(time(|| drop(snv(&x).unwrap())))),
            (
                "pls10_fit",
                Some(time(|| drop(Pls::fit(&x, &y, 10, false).unwrap()))),
            ),
            (
                "pls10_predict",
                Some(time(|| drop(model.predict_with(&x, 10).unwrap()))),
            ),
            (
                "cv5_pls10",
                Some(time(|| {
                    drop(cross_validate_pls(&x, &y, &folds, 10, false).unwrap())
                })),
            ),
        ];
        let skip_pca = (n * n * p) as f64 > 3e9;
        timings.push((
            "pca6",
            if skip_pca {
                None
            } else {
                Some(time(|| drop(Pca::fit(&x, Some(6)).unwrap())))
            },
        ));
        // Preprocessing, as web/bench-core.js specifies it.
        let chain = |json: &str| Preprocessing::from_json(&Value::parse(json).unwrap()).unwrap();
        let sg = chain(
            r#"[{"step":"SavGol","Window":15,"PolyOrder":2,"Derivative":1,"PaddingMode":"nearest"}]"#,
        );
        let msc = chain(r#"[{"step":"MSC"}]"#);
        timings.push((
            "sg15_d1",
            Some(time(|| drop(sg.fit_transform(&x, None).unwrap()))),
        ));
        timings.push((
            "msc",
            Some(time(|| drop(msc.fit_transform(&x, None).unwrap()))),
        ));
        let model8 = Pls::fit(&x, &y, 8, false).unwrap();
        timings.push((
            "outliers_pls8",
            Some(time(|| {
                use patworks_core::outliers::{DModX, HotellingT2, Latent, QResiduals};
                let m = Latent::Pls(&model8);
                let t2 = HotellingT2::fit(m, 0.95).unwrap();
                drop(t2.statistics(m, &x).unwrap());
                std::hint::black_box(QResiduals::limits(m, &x, 0.95).unwrap());
                let d = DModX::fit(m, &x, true, 0.95).unwrap();
                drop(d.statistics(m, &x, true).unwrap());
            })),
        ));
        timings.push((
            "cv5_msc_pls10",
            Some(time(|| {
                drop(cross_validate_pipeline_pls(&x, &y, None, &msc, &folds, 10, false).unwrap())
            })),
        ));
        let cell = |t: &Option<Timing>| match t {
            Some(t) if t.median < 10.0 => format!("{:>14.2}", t.median),
            Some(t) => format!("{:>14.0}", t.median),
            None => format!("{:>14}", "skipped"),
        };
        println!(
            "{:<12}{}",
            name,
            timings.iter().map(|(_, t)| cell(t)).collect::<String>()
        );
        let entries: Vec<String> = timings
            .iter()
            .map(|(op, t)| match t {
                Some(t) => format!(
                    "\"{op}\":{{\"median\":{},\"min\":{},\"max\":{},\"runs\":{},\"batch\":{}}}",
                    t.median, t.min, t.max, t.runs, t.batch
                ),
                None => format!("\"{op}\":null"),
            })
            .collect();
        // As web/bench-core.js: n, p, sums, and row- and column-weighted sums.
        let sum_x: f64 = x.data.iter().sum();
        let sum_y: f64 = y.iter().sum();
        let by_row: f64 = (0..n)
            .map(|i| (i + 1) as f64 * x.row(i).iter().sum::<f64>())
            .sum();
        let by_column: f64 = (0..n)
            .map(|i| {
                x.row(i)
                    .iter()
                    .enumerate()
                    .map(|(j, v)| (j + 1) as f64 * v)
                    .sum::<f64>()
            })
            .sum();
        json.push(format!(
            "{{\"workload\":\"{name}\",\"n\":{n},\"p\":{p},\"timings\":{{{}}},\"checksum\":[{n},{p},{sum_x},{sum_y},{by_row},{by_column}]}}",
            entries.join(",")
        ));
    }
    if let Some(out) = out {
        let cpu = std::fs::read_to_string("/proc/cpuinfo")
            .ok()
            .and_then(|s| {
                s.lines()
                    .find(|l| l.starts_with("model name"))
                    .map(|l| l.split(':').nth(1).unwrap_or("").trim().to_string())
            })
            .unwrap_or_default();
        let cores = std::thread::available_parallelism()
            .map(|c| c.get())
            .unwrap_or(1);
        if let Some(dir) = std::path::Path::new(&out).parent() {
            std::fs::create_dir_all(dir).unwrap();
        }
        let rustc = std::process::Command::new("rustc")
            .arg("--version")
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        // Civil date from the Unix day count (Howard Hinnant's algorithm).
        let days = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() / 86400)
            .unwrap_or(0) as i64;
        let z = days + 719468;
        let era = z.div_euclid(146097);
        let doe = z - era * 146097;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let day = doy - (153 * mp + 2) / 5 + 1;
        let month = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = yoe + era * 400 + i64::from(month <= 2);
        let text = format!(
            "{{\"runner\":\"native\",\"date\":\"{year:04}-{month:02}-{day:02}\",\"environment\":{{\"rustc\":{:?},\"cpu\":{:?},\"cores\":{},\"platform\":\"{} {}\"}},\"results\":[{}]}}\n",
            rustc,
            cpu,
            cores,
            std::env::consts::OS,
            std::env::consts::ARCH,
            json.join(",")
        );
        std::fs::write(&out, text).unwrap();
        println!("wrote {out}");
    }
}
