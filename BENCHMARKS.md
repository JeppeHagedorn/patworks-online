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
| SNV | 0.084 | 0.177 | 0.303 | 0.160 | 3.6× | 0.5× |
| PLS1 fit, 10 LV | 0.557 | 1.03 | 0.975 | 0.761 | 1.7× | 0.7× |
| PLS1 predict n rows, 10 LV | 0.044 | 0.106 | 0.098 | 0.070 | 2.2× | 0.6× |
| 5-fold venetian CV, PLS1 1-10 LV | 3.46 | 6.17 | 5.65 | 3.85 | 1.6× | 0.9× |
| PCA, 6 components | 1.37 | 2.54 | 2.30 | 2.26 | 1.7× | 0.6× |

#### 600x251: 600 × 251, synthetic

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 0.333 | 0.850 | 1.24 | 1.19 | 3.7× | 0.3× |
| PLS1 fit, 10 LV | 1.71 | 3.43 | 3.22 | 2.24 | 1.9× | 0.8× |
| PLS1 predict n rows, 10 LV | 0.171 | 0.519 | 0.509 | 0.312 | 3.0× | 0.5× |
| 5-fold venetian CV, PLS1 1-10 LV | 11 | 20 | 19 | 8.81 | 1.7× | 1.2× |
| PCA, 6 components | 12 | 22 | 22 | 19 | 1.9× | 0.6× |

#### 600x1001: 600 × 1001, synthetic

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 1.46 | 3.40 | 5.00 | 2.87 | 3.4× | 0.5× |
| PLS1 fit, 10 LV | 7.57 | 14 | 13 | 7.37 | 1.7× | 1.0× |
| PLS1 predict n rows, 10 LV | 0.727 | 2.14 | 2.11 | 1.50 | 2.9× | 0.5× |
| 5-fold venetian CV, PLS1 1-10 LV | 49 | 81 | 75 | 35 | 1.6× | 1.4× |
| PCA, 6 components | 170 | 304 | 281 | 192 | 1.7× | 0.9× |

#### 786x2729: 786 × 2729, synthetic, the glucose study's shape

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 5.30 | 18 | 20 | 15 | 3.8× | 0.4× |
| PLS1 fit, 10 LV | 29 | 53 | 48 | 31 | 1.7× | 0.9× |
| PLS1 predict n rows, 10 LV | 2.63 | 8.01 | 7.40 | 5.40 | 2.8× | 0.5× |
| 5-fold venetian CV, PLS1 1-10 LV | 180 | 331 | 286 | 141 | 1.6× | 1.3× |
| PCA, 6 components | 641 | 1.16 s | 953 | 614 | 1.5× | 1.0× |

Machine and versions:

- Native Rust: rustc rustc 1.97.0 (2d8144b78 2026-07-07), cpu Intel(R) Xeon(R) Processor @ 2.10GHz, 2026-12-17
- WASM, Node: node v22.23.5, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, engine 0.1.0, 2026-12-17
- WASM, Chromium: browser Chromium 158.0.8127.88, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, engine 0.1.0, 2026-12-17
- NumPy / sklearn: python 3.13.18, numpy 2.5.3, sklearn 1.10.0, ikpls 6.1.2, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, threads 1

<!-- results:end -->

## Reading the numbers

On one core of the build machine (a 2.1 GHz Xeon cloud VM):

- **WebAssembly runs 1.5–3.9× slower than native Rust.** That is the usual
  range for scalar f64 code without SIMD. The largest ratios are for the
  cheapest operations (SNV, predict). There, copying the matrix into and out
  of WebAssembly memory costs about as much as the arithmetic. Chromium and
  Node use the same engine (V8). They agree within about 15 % on fits, CV and
  PCA, but differ by up to 70 % on those sub-millisecond operations.
- **PLS, cross-validation and PCA are on par with the reference.** Native
  Rust takes 0.6–1.4× the time of ikpls, NumPy and LAPACK on fits, CV and
  PCA. A 5-fold, 10-LV RMSECV curve of a
  786 × 2729 set takes about 0.3 s in the browser.
- **PCA was the outlier, and is fixed.** Before this change, 6 components of
  786 × 2729 took 5.1 s native and 8.9 s in Chromium, 8–15× LAPACK. The
  full one-sided Jacobi SVD was doing O(k³) work per sweep on all 786
  directions. PCA now takes the leading-triplet route for few components of a
  large matrix (`crates/patworks-core/src/topsvd.rs`):
  1. the cross-product on the smaller side, Householder tridiagonalisation,
     bisection and inverse iteration;
  2. then a Rayleigh–Ritz step: a Jacobi SVD of the thin `Xᶜ'U`, so the
     singular values come from the data, not the squared spectrum.

  The same problem now takes 0.64 s native (LAPACK 0.61 s) and 0.95 s in
  Chromium. `cargo run --release -p patworks-core --example pca_routes`
  measures both routes on beer, the glucose study and synthetic spectra, raw
  and SNV, with 2–20 components. The leading-triplet route agrees with the
  exact SVD:
  - singular values to 1.3·10⁻¹³ relative;
  - scores to 8·10⁻¹⁴ of the first score's scale;
  - loadings to 2.4·10⁻¹¹ at worst (20 components, s₂₀/s₁ ≈ 10⁻³).

  Below s_k/s₁ = 10⁻⁴, where the squared condition number would start to
  show, PCA falls back to the exact route. The PATworks parity fixtures stay
  on the exact route (their matrices are small) and pass at PATworks'
  tolerances.
- **What it means in the page:** for a study of the glucose study's shape,
  SNV, PLS and the cross-validation curve together take about 0.35 s per
  refit in Chromium on this machine. PCA scores, computed alongside, add
  about 1 s. Recent iPads have faster single cores than this VM, but that
  has not been measured: `bench.html` on the device answers it.

Caveats: one machine, one thread, a shared cloud VM (the JSON keeps min and
max per operation, so the spread is visible), and medians of batched runs.
The NumPy reference is a reference, not a ceiling: multi-threaded BLAS,
or MKL, would be faster on the large problems.
