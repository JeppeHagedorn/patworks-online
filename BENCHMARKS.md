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
| NumPy / sklearn | reference: NumPy for SNV; [ikpls](https://github.com/Sm00thix/IKPLS) (Improved Kernel PLS, algorithm 1, the algorithm the port uses), centred and not scaled like the port's runs, for PLS; scikit-learn `PCA(svd_solver="full")` (LAPACK's full SVD, the decomposition of the port's exact route) and scikit-learn's default solver for 6 components | `python3 tools/bench_python.py --out bench/results/numpy.json` |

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
  predicts its held-out rows with every LV count (the RMSECV curve); then
  the model refitted on all rows predicts them (RMSEC), as the port's
  cross-validation does. The reference does the same work.
- **PCA, 6 components**: centring, the decomposition, scores. Skipped above
  n²p = 3·10⁹ (2000 × 2000). The reference row is LAPACK's full SVD; an
  extra row times scikit-learn's default solver for few components
  (ARPACK), which does less work.

Workloads: the real beer calibration spectra (40 × 926), and synthetic
spectra of 600 × 251, 600 × 1001, 786 × 2729 (the shape of the glucose
study) and, with `--large`, 2000 × 2000. Synthetic spectra are eight
Gaussian bands with random centres and widths, random amplitudes per sample, a
response of 3a₀ − 2a₃ + noise, and uniform noise. A 32-bit linear
congruential generator (seed 12345) produces them identically in JavaScript,
Rust and Python (`web/bench-core.js` states the exact draw order). Every
runner reports n, p, the sums of X and y and two position-weighted sums of
X; the report refuses to run if a runner lacks them or if two runners timed
different data (a permuted or transposed matrix included).

Timing rule, the same in all runners: one warm-up call. A call over 5 s is
timed once more, alone. A faster call is repeated in batches of doubling
size until one batch takes at least 10 ms; batches are then timed until at
least 5 of them and 1 s of batches (at most 50). The tables show the median
time **per call**. Batching is there because browsers coarsen
`performance.now()` (Safari to about 1 ms, Chromium to 0.1 ms); without
it, sub-millisecond operations would be measured at the timer's resolution.

All reference runs use **one thread**: WebAssembly in a browser runs on one
core, and `tools/bench_python.py` sets OpenBLAS, OpenMP and MKL to one
thread (it overrides the caller's setting and records the thread counts
that threadpoolctl reports). The comparison is of implementations, not of
core counts. A multi-threaded BLAS would be faster still on the large
problems.

## Results

<!-- results:start (tools/bench_report.mjs) -->

#### beer: 40 × 926, beer calibration spectra (real)

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 0.086 | 0.187 | 0.291 | 0.155 | 3.4× | 0.6× |
| PLS1 fit, 10 LV | 0.568 | 1.10 | 1.01 | 0.608 | 1.8× | 0.9× |
| PLS1 predict n rows, 10 LV | 0.046 | 0.108 | 0.098 | 0.036 | 2.1× | 1.3× |
| 5-fold venetian CV, PLS1 1-10 LV, and the refit on all rows | 3.42 | 7.54 | 5.65 | 4.11 | 1.7× | 0.8× |
| PCA, 6 components | 1.42 | 3.02 | 2.36 | 2.24 | 1.7× | 0.6× |
| PCA, 6 components, scikit-learn default solver | – | – | – | 1.29 | – | – |

#### 600x251: 600 × 251, synthetic

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 0.337 | 0.883 | 1.22 | 1.18 | 3.6× | 0.3× |
| PLS1 fit, 10 LV | 1.73 | 3.42 | 3.32 | 1.20 | 1.9× | 1.4× |
| PLS1 predict n rows, 10 LV | 0.174 | 0.536 | 0.509 | 0.170 | 2.9× | 1.0× |
| 5-fold venetian CV, PLS1 1-10 LV, and the refit on all rows | 11 | 21 | 19 | 8.23 | 1.8× | 1.3× |
| PCA, 6 components | 12 | 24 | 41 | 19 | 3.4× | 0.6× |
| PCA, 6 components, scikit-learn default solver | – | – | – | 4.17 | – | – |

#### 600x1001: 600 × 1001, synthetic

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 1.47 | 3.50 | 5.25 | 2.94 | 3.6× | 0.5× |
| PLS1 fit, 10 LV | 7.69 | 14 | 13 | 6.31 | 1.7× | 1.2× |
| PLS1 predict n rows, 10 LV | 0.740 | 2.14 | 2.09 | 1.000 | 2.8× | 0.7× |
| 5-fold venetian CV, PLS1 1-10 LV, and the refit on all rows | 49 | 87 | 79 | 36 | 1.6× | 1.4× |
| PCA, 6 components | 172 | 358 | 280 | 187 | 1.6× | 0.9× |
| PCA, 6 components, scikit-learn default solver | – | – | – | 15 | – | – |

#### 786x2729: 786 × 2729, synthetic, the glucose study's shape

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 5.45 | 20 | 20 | 12 | 3.6× | 0.4× |
| PLS1 fit, 10 LV | 30 | 57 | 49 | 20 | 1.6× | 1.5× |
| PLS1 predict n rows, 10 LV | 2.64 | 8.49 | 7.50 | 3.24 | 2.8× | 0.8× |
| 5-fold venetian CV, PLS1 1-10 LV, and the refit on all rows | 197 | 335 | 292 | 134 | 1.5× | 1.5× |
| PCA, 6 components | 647 | 1.25 s | 1.05 s | 596 | 1.6× | 1.1× |
| PCA, 6 components, scikit-learn default solver | – | – | – | 49 | – | – |

Machine and versions:

- Native Rust: rustc rustc 1.97.0 (2d8144b78 2026-07-07), cpu Intel(R) Xeon(R) Processor @ 2.10GHz, 2026-12-17
- WASM, Node: node v22.23.5, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, engine 0.1.0, 2026-12-17
- WASM, Chromium: browser Chromium 158.0.8127.88, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, engine 0.1.0, 2026-12-17
- NumPy / sklearn: python 3.13.18, numpy 2.5.3, sklearn 1.10.0, ikpls 6.1.2, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, threads 1, 2026-12-17

<!-- results:end -->

## Reading the numbers

On one core of the build machine (a 2.1 GHz Xeon cloud VM). The VM is
shared: two native runs an hour apart differed by up to 30 % on CV and PCA,
so treat differences below that as noise.

- **WebAssembly runs 1.5–3.6× slower than native Rust.** That is the usual
  range for scalar f64 code without SIMD. The largest ratios are for SNV
  and predict, where copying the matrix into and out of WebAssembly memory
  costs about as much as the arithmetic. Chromium and Node use the same
  engine (V8) and agree within about 25 % on fits and CV; the small, fast
  operations vary more.
- **PLS is close to the reference, but not ahead of it.** Native IKPLS takes
  0.9–1.5× the time of ikpls on NumPy (both centred, not scaled; ikpls gets
  BLAS matrix products, the port loops). A 5-fold, 10-LV RMSECV curve of a
  786 × 2729 set takes about 0.3 s in the browser.
- **PCA got 9× faster, and is still the slowest kernel.** Before the change
  below, 6 components of 786 × 2729 took 5.1 s native and 8.9 s in
  Chromium. PCA now takes a leading-triplet route for few components of a
  large matrix (`crates/patworks-core/src/topsvd.rs`):
  1. the cross-product on the smaller side, Householder tridiagonalisation,
     bisection and inverse iteration;
  2. a Rayleigh–Ritz step: a Jacobi SVD of the thin `Xᶜ'U`, so the singular
     values come from the data, not the squared spectrum.

  The same problem now takes 0.65 s native and 1.0 s in Chromium. That
  matches LAPACK's full SVD (0.60 s), but **scikit-learn's default solver
  for 6 components (ARPACK) takes 0.05 s, 13× less**: it needs only
  matrix-vector products, which BLAS does fast, and never forms the 786 ×
  786 cross-product. A Lanczos route like it is the next step for PCA here.

  Accuracy: `cargo run --release -p patworks-core --example pca_routes`
  measures both routes on beer, the glucose study and synthetic spectra, raw
  and SNV, with 2–20 components. The leading-triplet route agrees with the
  exact SVD to 1.3·10⁻¹³ relative on singular values, 8·10⁻¹⁴ on scores
  and 2.4·10⁻¹¹ on loadings. Its error is governed by the gap at the cut,
  about ε·s₁²/(s_k² − s_{k+1}²); PCA computes that bound and takes the exact
  route when it exceeds 10⁻⁸ (measured errors sit about 1000 times below the
  bound). The PATworks parity fixtures stay on the exact route (their
  matrices are small) and pass at PATworks' tolerances.
- **What it means in the page:** for a study of the glucose study's shape,
  SNV and the cross-validation curve take about 0.3 s per refit in Chromium
  on this machine; PCA scores, computed alongside, add about 1 s. Recent
  iPads have faster single cores than this VM, but that has not been
  measured: `bench.html` on the device answers it.

Caveats: one machine, one thread, a shared VM, medians of batched runs (the
JSON keeps min and max per operation). The NumPy reference is a reference,
not a ceiling.
