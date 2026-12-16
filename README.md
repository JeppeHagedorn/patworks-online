# PATworks Online

A browser port of part of [PATworks](https://github.com/JeppeHagedorn/patworks),
the MATLAB chemometrics toolbox. The numerical kernels are rewritten in Rust,
compiled to WebAssembly, and run locally in the page: no server computes
anything and no data leaves the browser.

This repository is a feasibility test of that idea on the beer study
(Nørgaard et al. 2000): SNV, PCA, PLS and cross-validation, with linked
interactive plots.

## What the test showed

| Question | Result |
| --- | --- |
| Does the port reproduce PATworks? | Yes, on every case tried. Against PATworks' own reference fixtures the largest difference is 2.3e-14; PATworks' MATLAB tests allow 2e-10. |
| Does it reproduce an independent implementation on beer? | Yes. Predictions differ from IKPLS 6.1.2 (Python) by at most 1.3e-12 % Plato, PCA scores from scikit-learn by 1.3e-14 relative. |
| Is WebAssembly the same as native? | The same checks pass through the built `.wasm` module with the same differences. |
| Is it fast enough to be interactive? | On beer (40 × 926), SNV + 5-fold CV of 10 latent variables + PLS + PCA takes about 20 ms; a 115-variable window takes about 2 ms. |
| How big is it? | 87 kB of WebAssembly (34 kB gzipped) and 35 kB of generated bindings. No runtime dependencies. |
| Where does it stop scaling? | PCA. The full Jacobi SVD takes 0.9 s at 200 × 2000 and 7.6 s at 500 × 2000. PLS cross-validation stays under 0.4 s at 1000 × 2000. |

Not verified: MATLAB itself was not run. Parity with PATworks rests on its
reference fixtures (the oracles its own test suite uses) and on reading the
MATLAB source; a direct comparison of MATLAB output on beer is still to do.

## Run it

The built module is committed, so the page needs only a static web server:

```bash
python3 -m http.server 8080 --directory web
```

Then open http://localhost:8080. The page cannot run from a `file://` address,
because browsers refuse to load modules and WebAssembly that way.

With GitHub Pages enabled on the repository (source: GitHub Actions), the
workflow in `.github/workflows/pages.yml` publishes `web/` on every push to
`main` that touches it, at https://jeppehagedorn.github.io/patworks-online/.

In the page: choose the preprocessing, drag across the spectra to select a
wavelength window, pick a cross-validation design, and click a point on the
RMSECV curve to set the number of latent variables. Hovering a sample in one
plot highlights it in the others. Try the 1100–1328 nm preset: RMSECV falls
from 1.09 to 0.16 % Plato, the interval result of the iPLS paper.

## Build and test

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.100 --locked
```

```bash
cargo test
```

```bash
./tools/build.sh
```

```bash
node tools/check_wasm.mjs
```

```bash
NODE_PATH=$(npm root -g) node tools/check_page.mjs
```

- `cargo test` runs the unit tests and both reference suites natively.
  Add `-- --nocapture` to print the observed differences.
- `tools/build.sh` compiles the module and writes `web/pkg`.
- `tools/check_wasm.mjs` runs the built module under Node, through the same
  `web/analysis.js` the page uses, against the Python reference, and prints
  timings.
- `tools/check_page.mjs` opens the page in headless Chromium (needs
  Playwright) and checks the numbers shown, a drag selection, a hover, console
  errors and outside requests.
- `tools/bench_wasm.mjs` times the kernels on synthetic spectra up to
  1000 × 2000.

## Layout

| Path | What |
| --- | --- |
| `crates/patworks-core` | The port. Pure Rust, no dependencies, testable natively. |
| `crates/patworks-wasm` | `wasm-bindgen` bindings: flat `Float64Array` matrices in, typed arrays out. |
| `web/` | The page: `analysis.js` (pipeline), `plot.js` (canvas charts), `app.js` (controls and linked plots), `pkg/` (built module), `data/beer.json`. |
| `tools/` | Build script, data conversion, reference generation, checks and benchmark. |
| `third_party/` | Licences and data credits. |

## What is ported

| Rust module | PATworks source | Notes |
| --- | --- | --- |
| `snv` | `preprocessing.SNV` | Population standard deviation; a flat spectrum gives NaN. |
| `pls` | `regression.PLS`, `fitIKPLS.m` | IKPLS algorithm 1, one response, `Scale` option, PATworks' stopping rule and `MaxStableComponents`, explained variance from scores and loadings. |
| `pca` | `decomposition.PCA` | `Solver="full"`; sign convention, `n − 1` variances, noise variance, Hotelling T² and Q residuals. |
| `svd` | MATLAB `svd(X, "econ")` | One-sided Jacobi, written for this port. |
| `splits` | `modelSelection.makeSplits` | Venetian blinds, contiguous blocks, leave-one-out and shuffled k-fold, row-wise. |
| `cv` | `modelSelection.plsPathSearch` | One recipe, pooled RMSECV, lowest RMSECV selects. |
| `metrics` | `metrics.rmse`, `metrics.r2` | Plus bias. |

Conventions follow PATworks: samples in rows, mean-centring inside PLS and
inside every training fold, errors carrying the `patworks:<area>:<Reason>`
identifiers. Indices and fold numbers are 0-based.

## Differences from PATworks

- **Shuffled k-fold gives different folds for the same seed.** The assignment
  algorithm is PATworks', but the random numbers are not MATLAB's `mt19937ar`
  stream. The deterministic designs match exactly.
- **PCA beyond the numerical rank returns zero loadings**, where LAPACK
  returns an arbitrary orthonormal vector. PATworks already excludes such
  components from T².
- **Not ported:** several responses, IKPLS algorithm 2, SIMPLS, single
  precision, missing-value handling, groups and stratification in the splits,
  `ScoreTolerance`, the `Pipeline` class, and every other PATworks method.
- **No warnings.** Where PATworks warns (unstable components, flat spectra),
  the port exposes the fact as a value.

## Reference data

- `crates/patworks-core/tests/fixtures/patworks_reference.json` is copied from
  PATworks' `tests/fixtures` by `tools/extract_patworks_fixtures.py`: the SNV
  case of `ReferenceTest`, seven one-response cases of `ModelsReferenceTest`,
  and the full-solver PCA case of `EcosystemCompanionTest`.
- `crates/patworks-core/tests/fixtures/beer_reference.json` is written by
  `tools/make_beer_reference.py` (NumPy, scikit-learn, `ikpls==6.1.2`).
- `web/data/beer.json` is written by `tools/convert_beer.py` from PATworks'
  `beer.mat`, values unchanged.

## Data and licences

The beer data are credited to Lars Nørgaard and the University of Copenhagen
chemometrics group (formerly KVL), with extract reference values from
Carlsberg A/S. Cite Nørgaard et al. (2000), *Applied Spectroscopy* 54(3),
413–419, [doi:10.1366/0003702001949500](https://doi.org/10.1366/0003702001949500).

The code is MIT-licensed. The PLS kernel derives from IKPLS (Apache License
2.0). See `third_party/NOTICE.md`.
