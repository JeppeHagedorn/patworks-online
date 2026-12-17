# Benchmarks

How fast the port is, measured against itself on other runtimes and against an
established reference implementation, on the same problems.

## What is measured

Four runners time the same five operations on the same data:

| Runner | What it is | Command |
|---|---|---|
| Native Rust | `patworks-core` compiled for the build machine (release) | `cargo run --release -p patworks-core --example bench -- --out bench/results/native.json` |
| WASM, Node | the WebAssembly the page ships, under Node | `node tools/bench_wasm.mjs --out bench/results/wasm-node.json` |
| WASM, Chromium | the same WebAssembly in headless Chromium, through the benchmark page | `node tools/bench_browser.mjs --out bench/results/wasm-chromium.json` |
| NumPy / sklearn | reference: NumPy for SNV, [ikpls](https://github.com/Sm00thix/IKPLS) (Improved Kernel PLS, algorithm 1, the algorithm the port uses) for PLS, scikit-learn `PCA(svd_solver="full")` (LAPACK) for PCA | `python3 tools/bench_python.py --out bench/results/numpy.json` |

`node tools/bench_report.mjs` then rewrites the tables below and
`web/data/bench-reference.json`. Add `--large` to any runner for the
2000 × 2000 workload.

**On your own device:** open [`bench.html`](https://jeppehagedorn.github.io/patworks-online/bench.html)
(also offline once the workbench has been visited). It runs the same
benchmarks in a worker on that device and shows them beside the reference
runs, with a button to copy the results as JSON.

Operations:

- **SNV**: standard normal variate of every spectrum.
- **PLS1 fit, 10 LV**: centring and IKPLS, 10 latent variables.
- **PLS1 predict**: predictions for all n rows with 10 LV.
- **5-fold CV, PLS1 1–10 LV**: venetian folds; each fold fits 10 LV and
  predicts its held-out rows with every LV count (the RMSECV curve).
- **PCA, 6 components**: centring, the decomposition, scores. Skipped above
  n²p = 3·10⁹ (2000 × 2000).

Workloads: the real beer calibration spectra (40 × 926), and synthetic
spectra of 600 × 251, 600 × 1001, 786 × 2729 (the shape of the glucose
study) and, with `--large`, 2000 × 2000. Synthetic spectra are eight
Gaussian bands with random centres and widths, random amplitudes per sample, a
response of 3a₀ − 2a₃ + noise, and uniform noise. A 32-bit linear
congruential generator (seed 12345) produces them identically in JavaScript,
Rust and Python (`web/bench-core.js` states the exact draw order). Every
runner reports sums of X and y; the report fails if two runners timed
different data.

Timing rule, the same in all runners: one warm-up call. A call over 5 s is
timed once more, alone. A faster call is repeated in batches of doubling
size until one batch takes at least 10 ms; batches are then timed until at
least 5 of them and 1 s of batches (at most 50). The tables show the median
time **per call**. Batching is there because browsers coarsen
`performance.now()` (Safari to about 1 ms, Chromium to 0.1 ms); without
it, sub-millisecond operations would be measured at the timer's resolution.

All reference runs use **one thread**: WebAssembly in a browser runs on one
core, and `tools/bench_python.py` sets OpenBLAS, OpenMP and MKL to one
thread. The comparison is of implementations, not of core counts. A
multi-threaded LAPACK would be faster still on large PCA.

## Results

<!-- results:start (tools/bench_report.mjs) -->

#### beer: 40 × 926, beer calibration spectra (real)

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 0.083 | 0.185 | 0.306 | 0.160 | 3.7× | 0.5× |
| PLS1 fit, 10 LV | 0.509 | 1.05 | 0.969 | 0.761 | 1.9× | 0.7× |
| PLS1 predict n rows, 10 LV | 0.043 | 0.104 | 0.101 | 0.070 | 2.3× | 0.6× |
| 5-fold venetian CV, PLS1 1-10 LV | 3.18 | 6.13 | 5.60 | 3.85 | 1.8× | 0.8× |
| PCA, 6 components | 1.26 | 2.52 | 2.29 | 2.26 | 1.8× | 0.6× |

#### 600x251: 600 × 251, synthetic

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 0.330 | 0.879 | 1.22 | 1.19 | 3.7× | 0.3× |
| PLS1 fit, 10 LV | 1.64 | 3.63 | 3.18 | 2.24 | 1.9× | 0.7× |
| PLS1 predict n rows, 10 LV | 0.168 | 0.565 | 0.503 | 0.312 | 3.0× | 0.5× |
| 5-fold venetian CV, PLS1 1-10 LV | 12 | 21 | 19 | 8.81 | 1.6× | 1.3× |
| PCA, 6 components | 132 | 238 | 227 | 19 | 1.7× | 6.8× |

#### 600x1001: 600 × 1001, synthetic

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 1.49 | 3.97 | 4.90 | 2.87 | 3.3× | 0.5× |
| PLS1 fit, 10 LV | 7.51 | 14 | 13 | 7.37 | 1.7× | 1.0× |
| PLS1 predict n rows, 10 LV | 0.719 | 2.18 | 2.11 | 1.50 | 2.9× | 0.5× |
| 5-fold venetian CV, PLS1 1-10 LV | 47 | 82 | 76 | 35 | 1.6× | 1.3× |
| PCA, 6 components | 1.98 s | 3.67 s | 3.14 s | 192 | 1.6× | 10.3× |

#### 786x2729: 786 × 2729, synthetic, the glucose study's shape

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 6.41 | 17 | 22 | 15 | 3.4× | 0.4× |
| PLS1 fit, 10 LV | 34 | 53 | 50 | 31 | 1.5× | 1.1× |
| PLS1 predict n rows, 10 LV | 2.52 | 8.26 | 7.90 | 5.40 | 3.1× | 0.5× |
| 5-fold venetian CV, PLS1 1-10 LV | 207 | 327 | 301 | 141 | 1.5× | 1.5× |
| PCA, 6 components | 5.13 s | 9.86 s | 8.95 s | 614 | 1.7× | 8.4× |

Machine and versions:

- Native Rust: cpu Intel(R) Xeon(R) Processor @ 2.10GHz
- WASM, Node: node v22.23.5, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, engine 0.1.0, 2026-12-17
- WASM, Chromium: browser Chromium 158.0.8127.88, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, engine 0.1.0, 2026-12-17
- NumPy / sklearn: python 3.13.18, numpy 2.5.3, sklearn 1.10.0, ikpls 6.1.2, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, threads 1

<!-- results:end -->

## Reading the numbers
