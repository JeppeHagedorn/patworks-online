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

- **Savitzky–Golay 1st derivative** (window 15, order 2, nearest padding),
  **MSC** (fit on all rows and transform them) and **5-fold CV with MSC
  refitted inside every fold**, PLS1 1–10 LV and the refit: the
  preprocessing of the pipeline. References: `scipy.signal.savgol_filter`,
  MSC by `numpy.linalg.lstsq`, the same fold loop around ikpls.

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
| SNV | 0.098 | 0.206 | 0.341 | 0.213 | 3.5× | 0.5× |
| PLS1 fit, 10 LV | 0.892 | 1.84 | 0.962 | 0.626 | 1.1× | 1.4× |
| PLS1 predict n rows, 10 LV | 0.062 | 0.170 | 0.142 | 0.034 | 2.3× | 1.8× |
| 5-fold venetian CV, PLS1 1-10 LV, and the refit on all rows | 5.64 | 12 | 9.40 | 3.86 | 1.7× | 1.5× |
| PCA, 6 components | 2.32 | 4.82 | 3.90 | 2.17 | 1.7× | 1.1× |
| Savitzky-Golay 1st derivative, window 15, order 2 | 0.364 | 0.451 | 0.781 | 0.436 | 2.1× | 0.8× |
| MSC, fit and transform | 0.215 | 0.265 | 0.400 | 0.331 | 1.9× | 0.7× |
| 5-fold CV with MSC refitted per fold, PLS1 1-10 LV, and the refit | 6.92 | 7.51 | 12 | 6.88 | 1.7× | 1.0× |
| PCA, 6 components, scikit-learn default solver | – | – | – | 1.29 | – | – |

#### 600x251: 600 × 251, synthetic

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 0.413 | 1.03 | 1.44 | 1.29 | 3.5× | 0.3× |
| PLS1 fit, 10 LV | 2.95 | 4.14 | 5.60 | 1.48 | 1.9× | 2.0× |
| PLS1 predict n rows, 10 LV | 0.249 | 0.607 | 0.719 | 0.203 | 2.9× | 1.2× |
| 5-fold venetian CV, PLS1 1-10 LV, and the refit on all rows | 20 | 33 | 19 | 7.65 | 1.0× | 2.6× |
| PCA, 6 components | 21 | 44 | 24 | 19 | 1.2× | 1.1× |
| Savitzky-Golay 1st derivative, window 15, order 2 | 2.00 | 3.64 | 1.99 | 1.56 | 1.0× | 1.3× |
| MSC, fit and transform | 0.980 | 2.03 | 1.18 | 1.52 | 1.2× | 0.6× |
| 5-fold CV with MSC refitted per fold, PLS1 1-10 LV, and the refit | 26 | 50 | 26 | 19 | 1.0× | 1.4× |
| PCA, 6 components, scikit-learn default solver | – | – | – | 4.11 | – | – |

#### 600x1001: 600 × 1001, synthetic

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 1.76 | 5.30 | 4.95 | 2.74 | 2.8× | 0.6× |
| PLS1 fit, 10 LV | 12 | 25 | 13 | 5.60 | 1.1× | 2.1× |
| PLS1 predict n rows, 10 LV | 1.02 | 2.25 | 2.10 | 0.910 | 2.1× | 1.1× |
| 5-fold venetian CV, PLS1 1-10 LV, and the refit on all rows | 86 | 117 | 78 | 35 | 0.9× | 2.5× |
| PCA, 6 components | 300 | 445 | 428 | 188 | 1.4× | 1.6× |
| Savitzky-Golay 1st derivative, window 15, order 2 | 4.39 | 8.01 | 7.90 | 5.89 | 1.8× | 0.7× |
| MSC, fit and transform | 2.51 | 6.90 | 5.80 | 5.67 | 2.3× | 0.4× |
| 5-fold CV with MSC refitted per fold, PLS1 1-10 LV, and the refit | 89 | 205 | 174 | 120 | 2.0× | 0.7× |
| PCA, 6 components, scikit-learn default solver | – | – | – | 16 | – | – |

#### 786x2729: 786 × 2729, synthetic, the glucose study's shape

| Operation | Native Rust | WASM, Node | WASM, Chromium | NumPy / sklearn | WASM (Chromium) ÷ native | native ÷ NumPy |
|---|--:|--:|--:|--:|--:|--:|
| SNV | 6.32 | 18 | 29 | 13 | 4.5× | 0.5× |
| PLS1 fit, 10 LV | 44 | 85 | 75 | 22 | 1.7× | 2.0× |
| PLS1 predict n rows, 10 LV | 2.66 | 8.30 | 11 | 3.84 | 4.0× | 0.7× |
| 5-fold venetian CV, PLS1 1-10 LV, and the refit on all rows | 258 | 360 | 454 | 156 | 1.8× | 1.7× |
| PCA, 6 components | 721 | 1.68 s | 1.35 s | 724 | 1.9× | 1.0× |
| Savitzky-Golay 1st derivative, window 15, order 2 | 34 | 37 | 38 | 27 | 1.1× | 1.3× |
| MSC, fit and transform | 14 | 30 | 21 | 27 | 1.5× | 0.5× |
| 5-fold CV with MSC refitted per fold, PLS1 1-10 LV, and the refit | 531 | 677 | 406 | 363 | 0.8× | 1.5× |
| PCA, 6 components, scikit-learn default solver | – | – | – | 53 | – | – |

Machine and versions:

- Native Rust: rustc rustc 1.97.0 (2d8144b78 2026-07-07), cpu Intel(R) Xeon(R) Processor @ 2.10GHz, 2026-12-17
- WASM, Node: node v22.23.5, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, engine 0.1.0, 2026-12-17
- WASM, Chromium: browser Chromium 158.0.8127.88, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, engine 0.1.0, 2026-12-17
- NumPy / sklearn: python 3.13.18, numpy 2.5.3, sklearn 1.10.0, ikpls 6.1.2, cpu Intel(R) Xeon(R) Processor @ 2.10GHz, threads 1, 2026-12-17

<!-- results:end -->

## Reading the numbers

On one core of the build machine, a 2.1 GHz Xeon cloud VM. **The VM is
shared, and its speed drifts:** the same code measured 10–50 % slower in one
session than in another, and the four runners, run one after another over
about eight minutes, do not see quite the same machine. Ratios between runners
are therefore good to about a factor of 1.5. Only conclusions that held in
every session are stated here; the device you use is measured by `bench.html`.

- **WebAssembly runs up to about 4× slower than native Rust,** typically
  1.5–3×, the usual range for scalar f64 code without SIMD. A few cells of
  the tables show parity or better; that is the VM's drift between the
  native and the browser run, not WebAssembly outrunning native code. The largest ratios are for
  SNV and predict, where copying the matrix into and out of WebAssembly
  memory costs about as much as the arithmetic.
- **PLS and cross-validation are 1–3× slower than ikpls on NumPy** (both
  centred, not scaled). ikpls does its matrix products in BLAS; the port
  loops. A 5-fold, 10-LV RMSECV curve of a 786 × 2729 set takes 0.3–0.5 s in
  the browser on this VM.
- **The preprocessing is on par with SciPy and NumPy.** The Savitzky–Golay
  derivative takes 0.7–1.4× the time of `scipy.signal.savgol_filter`; MSC
  takes about half the time of the `numpy.linalg.lstsq` version; a 5-fold CV
  with MSC refitted in every fold takes 0.7–1.5× the same loop around
  ikpls. (The first version copied every matrix two or three times on its
  way through the pipeline; removing the copies halved SG and MSC.)
- **PCA got 9× faster, and is still the slowest kernel.** Before its
  leading-triplet route, 6 components of 786 × 2729 took 5.1 s native and
  8.9 s in Chromium. PCA now takes that route for few components of a large
  matrix (`crates/patworks-core/src/topsvd.rs`):
  1. the cross-product on the smaller side, Householder tridiagonalisation,
     bisection and inverse iteration;
  2. a Rayleigh–Ritz step: a Jacobi SVD of the thin `Xᶜ'U`, so the singular
     values come from the data, not the squared spectrum.

  Native PCA now matches LAPACK's full SVD (0.95–1.6× its time), but
  **scikit-learn's default solver for 6 components (ARPACK) is 13× faster
  still**: it needs only matrix-vector products, which BLAS does fast, and
  never forms the 786 × 786 cross-product. A Lanczos route like it is the
  next step for PCA here.

  Accuracy: `cargo run --release -p patworks-core --example pca_routes`
  measures both routes on beer, the glucose study and synthetic spectra, raw
  and SNV, with 2–20 components. The leading-triplet route agrees with the
  exact SVD to 1.3·10⁻¹³ relative on singular values, 8·10⁻¹⁴ on scores
  and 2.4·10⁻¹¹ on loadings. Its error is governed by the gap at the cut,
  about ε·s₁²/(s_k² − s_{k+1}²); PCA computes that bound and takes the exact
  route when it exceeds 10⁻⁸ (measured errors sit about 1000 times below the
  bound). The PATworks parity fixtures stay on the exact route (their
  matrices are small) and pass at PATworks' tolerances.
- **What it means in the page:** at the glucose study's shape, preprocessing
  and the cross-validation curve take a few tenths of a second per refit in
  Chromium on this VM, and PCA scores, computed alongside, about 1 s. On
  beer (40 × 926) the whole refit takes 30–50 ms. Recent iPads have faster
  single cores than this VM, but that has not been measured: `bench.html` on
  the device answers it.

Caveats: one machine, one thread, a shared VM, medians of batched runs (the
JSON keeps min and max per operation). The NumPy reference is a reference,
not a ceiling.

## Module size

The WebAssembly module is the page's largest download and is compiled at
every start, so `tools/build.sh` builds it with the `wasm` profile
(`Cargo.toml`): `release` with `opt-level = "s"`. Native builds keep
`release` (opt-level 3), so the native column above is unaffected. Measured
on the tree of December 2026 (bytes; gzip level 6, brotli quality 11):

| Build | raw | gzip | brotli |
|---|--:|--:|--:|
| opt-level 3 (before) | 623,370 | 233,969 | 187,244 |
| opt-level 2 | 599,697 | 226,305 | 181,629 |
| opt-level 3, one shared copy of each sort (`patworks_core::sort`) | 599,290 | 229,706 | 184,381 |
| **opt-level "s", shared sorts (shipped)** | **517,783** | **193,833** | **159,839** |
| opt-level "z", shared sorts | 457,669 | 174,023 | 145,990 |
| core "s", bindings 3 / core 3, bindings "s" (per-package) | 552,927 / 604,848 | 201,009 / 231,759 | 164,542 / 186,656 |
| opt-level 3 + Binaryen `wasm-opt -O3` / `-Oz` (version 133) | 587,560 / 585,541 | 233,190 / 233,033 | 188,022 / 187,941 |
| opt-level "s" + `wasm-opt -Oz` | 498,985 | 209,973 | 171,660 |
| opt-level "z" + `wasm-opt -Oz` | 438,435 | 187,928 | 155,417 |

- **Results:** every build above gives the same numbers bit for bit (a
  59-call battery over the whole API, and the outputs of `check_wasm`,
  `check_glucose` and the beer example diffed). WebAssembly fixes the order
  and rounding of floating-point operations and LLVM may not reassociate
  them, so the optimisation level cannot change a result.
- **Speed** (`web/bench-core.js` workloads in Node, builds interleaved, 3–5
  rounds, medians of per-round ratios to opt-level 3): "s" is within the
  VM's noise (0.8–1.25×) on every operation from beer to 786 × 2729. "z" makes
  PLS prediction about 2–3× slower (600 × 1001) and the outlier statistics
  2.6× slower on beer, so it is not used.
- **`wasm-opt` is not used:** it removes 4–6 % of the raw bytes but nothing
  of the gzipped size, and after "s" or "z" it makes the gzipped module
  6–8 % *larger*. The browser downloads the compressed bytes.
- **Startup:** V8 compiles WebAssembly lazily, so compiling the module takes
  10–20 ms in Chromium and Node whatever its size (median over fresh
  browsers: 13.8 ms at opt-level 3, 10.8 ms at "s"); with lazy compilation
  off, as a stand-in for an engine that compiles everything up front, 78 ms
  at opt-level 3 and 64 ms at "s". The first SNV + PLS result on beer takes
  a further 10–20 ms. What size buys is download time: 40 kB less gzip is
  about 65 ms at 5 Mbit/s, once (the offline copy serves it afterwards).
- **Where the bytes go** (`twiggy top` on an unstripped opt-level 3 build):
  the preprocessing steps 61 kB, JSON reading and writing 56 kB, data
  (messages, panic locations, float tables) 50 kB, standard-library sorts
  38 kB before `patworks_core::sort` (33 monomorphised functions; now 13 kB,
  one copy for `f64` and one for indices; `tests/one_sort.rs` keeps it so), the allocator and `Vec`
  growth 35 kB, `regression_statistics` 31 kB, the bindings 30 kB, sample
  selection 26 kB, PLS2 24 kB, float formatting 20 kB, `core::fmt` 10 kB.
  Other repeated generics (`collect` 37 copies, 16 kB; drop glue 10 kB) are
  small one by one.

To repeat: build with `cargo build -p patworks-wasm --target
wasm32-unknown-unknown --profile wasm --config 'profile.wasm.opt-level=3'`
(or `"z"`, or `profile.wasm.strip=false` for `twiggy`), run `wasm-bindgen` as
`tools/build.sh` does, and time the copy in `web/pkg` with
`tools/bench_wasm.mjs` (alternate builds and repeat: this VM is shared).
