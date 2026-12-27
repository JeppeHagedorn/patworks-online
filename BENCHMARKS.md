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
after the merge of calibration transfer, workflows, PLS-DA, diagnostics, the
PLS family and monitoring (bytes; gzip level 6, brotli quality 11):

| Build | raw | gzip | brotli |
|---|--:|--:|--:|
| opt-level 3 (main before this change) | 1,245,002 | 472,148 | 362,709 |
| opt-level 3, one shared copy of each sort (`patworks_core::sort`) | 1,216,982 | 464,563 | 357,207 |
| **opt-level "s", shared sorts (shipped)** | **1,056,373** | **376,571** | **301,478** |
| opt-level "z", shared sorts | 919,400 | 329,291 | 268,303 |

On the tree before that merge (623,370 bytes at opt-level 3) the other
levers measured: opt-level 2 −4 %; per-package opt-levels (core "s",
bindings 3: −11 %; core 3, bindings "s": −3 %); Binaryen `wasm-opt`
(version 133) −4 to −6 % raw but nothing of the gzipped size, and after "s"
or "z" a gzipped module 6–8 % *larger*, so it is not used (the browser
downloads the compressed bytes).

- **Results:** bit for bit those of the opt-level 3 module. Every value the
  engine returned through `check_wasm`, `check_transfer`, `check_workflows`,
  `check_plsda`, `check_diagnostics`, `check_plsfam`, `check_monitoring`,
  `check_glucose`, `check_io` and the beer example (51,077 calls), hashed
  through a wrapper around the bindings, is the same. WebAssembly fixes the
  order and rounding of floating-point operations and LLVM does not
  reassociate them; the one difference found came from the math library:
  at opt-level 3 LLVM folded `10f64.powf(…)` for WhittakerFilter's default
  LambdaGrid at compile time with the build machine's `pow` (correctly
  rounded), at "s" the module's own `pow` ran and was 1 ulp off for three of
  the 41 values. The grid is now written out as literals.
- **Speed** (`web/bench-core.js` workloads in Node, builds interleaved, 3–5
  rounds, medians of per-round ratios to opt-level 3): "s" is 0.7–1.3× on
  every operation from beer to 786 × 2729 (the outlier statistics on beer
  1.27×, the largest). The heavy operations of the merged features, through
  `patworks.js` on beer and on 300 × 1001 synthetic spectra: interval PLS
  search, multi-interval search, `gridSearch` (15 candidates),
  `permutationTest`, `regressionInfluence` with deletion refits,
  `sampleDiagnostics`, `batchMonitor` fit and compare, all 0.65–1.25×. No
  factor-level change. "z" makes PLS prediction about 2–3× slower and the
  outlier statistics 2.6× slower, so it is not used.
- **Startup:** V8 compiles WebAssembly lazily, so compiling the module takes
  a few milliseconds whatever its size (median over fresh Chromium
  browsers: 4.3 ms at opt-level 3, 4.0 ms at "s"; Node with lazy compilation
  off, as a stand-in for an engine that compiles everything up front: 26 ms
  either way). What size buys is download time. The page's first result
  (fresh Chromium, files gzipped, 40 ms round trip, no offline copy yet):
  at 10 Mbit/s 1,105 ms at opt-level 3, 1,032 ms at "s"; at 3 Mbit/s
  2,740 ms and 2,472 ms.
- **Where the bytes go** (`twiggy top` on an unstripped build): JSON
  reading and writing, the preprocessing steps, data (messages, panic
  locations, float tables) and the bindings are the largest single parts,
  then each feature's own code. Standard-library sorts were 38 kB of the
  623 kB module (33 monomorphised functions), and the merged features had
  brought their own; all now go through `patworks_core::sort` (one copy for
  `f64` values, one stable merge sort by `f64` keys, one stable sort of
  indices: 12 kB), and `tests/one_sort.rs` keeps it so. Other repeated
  generics (`collect` 37 copies, 16 kB; drop glue 10 kB) are small one by
  one.

### Start module, extras module and the module of the later families

The page needs only part of the engine at start, so `tools/build.sh` builds
the bindings crate three times: with the `start` feature (`pkg/patworks_wasm`,
loaded by `pw.load()`: preprocessing, PLS, PCR, MLR, PCA, cross-validation,
outliers, VIP/SR, the metrics, and the option checks behind the API's
synchronous functions), with `extra` (`pkg/patworks_extra`, compiled on
first use: diagnostics, workflows, PLS-DA, the interval searches and bias
correction, transfer, the monitoring models, sample selection, regression
statistics, PLS2, and the later waves' functions up to wave 11) and with
`more` (`pkg/patworks_more`, loaded with the first call of a family added from
wave 12 on). Each module carries
its own copy of the runtime, the JSON code and the preprocessing the extras
also need. Measured on 2026-12-17 (commit a705cf9), after the merge of the
Krylov PCA route:

| Module | raw | gzip | brotli | bindings (JS) |
|---|--:|--:|--:|--:|
| one module, opt-level 3 (main) | 1,270,705 | 481,321 | 370,028 | 244,246 |
| **start ("s", shared sorts)** | **562,013** | **211,010** | **174,273** | **111,995** |
| extras ("s", shared sorts) | 975,080 | 350,309 | 282,021 | 200,551 |
| extras with SIMCA, k-NN and discriminant analysis | 1,040,329 | 370,981 | 297,949 | 242,362 |

On 2026-12-21 (after the wave-7 merges; gzip -9, brotli not measured):

| Module | raw | gzip | bindings (JS) | bindings gzip |
|---|--:|--:|--:|--:|
| start | 657,828 | 240,962 | 111,995 | 11,338 |
| extras | 2,363,336 | 819,790 | 477,754 | 41,382 |

The start module grew 17 % since the split (the steps of the smoothers and
scaler sections parse there for `describe()`); the extras 2.4-fold.

Before that merge, an extras module without the monitoring models measured
871,622 bytes against 945,458: a third module for monitoring would save its
users 74 kB but cost another copy of the shared code (about 300 kB), so
monitoring stayed in the extras module.

On 2026-12-26 (gzip -9), with the module of the families from wave 12 on. It
held one family then, the predictor envelope, and little shared code, as only
what its bindings call is linked. The start and extras modules have the code they
had before it (the extras 8 bytes more, of alignment):

| Module | raw | gzip | bindings (JS) | bindings gzip |
|---|--:|--:|--:|--:|
| start | 689,053 | 256,504 | 114,022 | 11,589 |
| extras | 2,938,871 | 1,023,849 | 606,972 | 52,817 |
| later families | 105,941 | 42,435 | 12,083 | 2,672 |
| later families, with the functions for spectral images and the explanations of a model | 257,829 | 100,260 | 46,270 | 5,961 |
| later families, with these two and the performance of a method | 361,933 | 143,805 | 53,096 | 6,870 |
| later families, with these three and the rotations and maps | 534,405 | 205,497 | 101,469 | 9,951 |
| later families, with these four and the models for three-way data | 663,305 | 250,945 | 137,831 | 11,894 |
| later families, with these five, robust PCA and PLS, the last regressors, the imputer, the steps that read columns and the support vector machines | 1,053,637 | 385,397 | 202,313 | 16,158 |

The functions for spectral images take two formulas for the limit of Q from
`outliers.rs`, which the other modules use too. Their code came out a little
different for it: the start module is 103 bytes larger (689,156, or 256,410
gzipped). The extras differ by about 100 bytes from one build to the next
(2,938,989, or 1,024,030 gzipped, with both; 2,939,039 with the performance of a method).
With several responses they are 2,949,210 (1,027,157 gzipped), and the start
module 689,398 (256,526).

First results in fresh Chromium (gzip, 40 ms round trip, no offline copy
yet; medians of 4 interleaved loads; ms), measured on 2026-12-17 with the
modules of the first table (extras 350 kB gzipped). They have not been
measured again: the repository has no harness for these load timings, and
the page's first view still loads only the start module (now 241 kB
gzipped against 211), while a script's first call that needs the extras
downloads 820 kB gzipped against 350:

| | main (one module, opt-level 3) | split |
|---|--:|--:|
| the page's first result, 3 Mbit/s | 2,831 | **2,073** |
| the page's first result, 10 Mbit/s | 1,162 | **913** |
| a script's first `regressionStatistics()` after `pw.load()`, 3 Mbit/s | **1,901** | 2,166 |
| the same, 10 Mbit/s | **766** | 833 |
| the same, unthrottled | 65 | 72 |

A script whose first call needs the extras downloads more than the single
module (the two modules repeat the shared code), so it waited 9–14 % longer
then (against a single module that would have grown too).
`pw.load()` starts the extras download alongside the start module for that
reason (without it: 2,208 and 907 ms); the page does not
(`pw.load({ prefetch: false })`), as sharing the connection made its first
result 29 % later at 3 Mbit/s (2,661 ms).

Compiling the start module takes 2.5 ms in Chromium (4.3 ms for the single
opt-level 3 module); with lazy compilation off in Node, 14 ms against 26 ms.
The extras module compiled in about 3 ms (20 ms eagerly) at the split. The offline copy
stores both (installing it downloaded 561 kB gzipped of WebAssembly at the
split instead of 481 kB; on 2026-12-21 it is 1,061 kB, plus 53 kB of gzipped
bindings), and
sw.js stores a copy only when every engine file matches `pkg/build.json`, so
a refresh during a deploy never saves modules of two builds. The page asks only a worker of this
version to refresh (an older worker, still active during the upgrade, would
save a copy without the extras); the new worker refreshes a copy that lacks
any of its files when it activates, and until that succeeds the page and
`patworks.js` say offline which functions are unavailable.

The diagnostics run in the extras module on the fitted model rebuilt there
from its state (`state()` in the start module, `fromState()` in the extras;
every field copied, no refit), so a first diagnostic costs what it did with
one module, apart from instantiating the extras module (about 80 ms the
first time on 786 × 2729). Each module keeps its own high-water memory, so
diagnostics on 786 × 2729 leave 152 MiB of WebAssembly memory against 116
MiB with one module. Speed is unchanged (the benchmark operations and the
heavy API operations above are 0.67–1.27× of opt-level 3 with the split),
and every engine result through every check is the same bit for bit as the
single module's.

To repeat: build with `cargo build -p patworks-wasm --target
wasm32-unknown-unknown --profile wasm --config 'profile.wasm.opt-level=3'`
(or `"z"`, or `profile.wasm.strip=false` for `twiggy`), run `wasm-bindgen` as
`tools/build.sh` does, and time the copy in `web/pkg` with
`tools/bench_wasm.mjs` (alternate builds and repeat: this VM is shared).
