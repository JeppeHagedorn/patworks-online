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
| Does it reproduce an independent implementation on beer? | Yes. Predictions differ from IKPLS 6.1.2 (Python) by at most 1.3e-12 % Plato, PCA scores from scikit-learn by 4.4e-15 relative. |
| Is WebAssembly the same as native? | The same checks pass through the built `.wasm` module with the same differences. |
| Is it fast enough to be interactive? | On beer (40 × 926), SNV + 5-fold CV of 10 latent variables + PLS + PCA takes about 20 ms; a 115-variable window takes about 2 ms. |
| Does it reproduce the handoff's first calculation? | Yes. SNV, full range, 4-LV PLS1: RMSECV 1.1864142820, RMSEP 0.7921665930, bias +0.0042708778, R² 0.8946486220, and T1 + T2 carry 70.32 % of the squared test error, as in Appendix A2. Row-level predictions agree with the handoff's independent deflation oracle to 3.0e-14 % Plato. |
| A larger real study? | Glucose (786 rows × 2729, its five sets held out in turn, 12 LV): all 786 predictions agree with the oracle to 2.6e-12 g/L, and the pooled versus set-weighted RMSE reversal of Appendix A3 is reproduced, also through the public API with the sets as groups. About 0.5 s in WebAssembly under Node. The sets are not separate runs: PATworks 1.2.0 found 728 different spectra of 37 batches in the file, with the same 22 batches in sets 1 and 2. With each batch left out in turn (SNV, 12 LV) the RMSECV is 3.07 g/L, as an independent NumPy calculation gives it (see *Build and test*). |
| Own data? | *Open spectra…* analyses a CSV file in the page, with every chart, tile and tool; `pw.datasets.fromCSV` reads spectra one per row or one per column, comma, semicolon or tab, Danish decimal commas included, and refuses ambiguous files with typed errors; a batch/run column gives grouped validation and per-batch scoring in the script cell. Opening beer as a CSV reproduces Appendix A2 in the page. |
| Offline? | After one online visit the page, its worker and the script cell work with no network (a network-first service worker keeping one complete copy), and it can be added to the Home Screen. Checked in Chromium, not yet on an iPad. |
| Can an analysis be written, run and recovered on the iPad itself? | In emulation, yes: the *Script* cell runs JavaScript against the API in a Web Worker (Stop always works), and *Save analysis* / *Open analysis…* write and restore a file with the settings, the script, the blind-mode log and every prediction; reopening recomputes and compares. Not yet tried on a real iPad. |
| How big is it? | The page starts with 699 kB of WebAssembly (261 kB gzipped) and 115 kB of generated bindings; the rest of the engine, 3301 kB (1138 kB gzipped) and 669 kB of bindings, loads when a script needs it. The extras module holds: diagnostics; workflows; PLS-DA; SIMCA, k-NN and discriminant analysis; the interval searches; the orthogonal filters; bootstraps (refitting filters and smoothers), conformal intervals and limit of detection, the paired-comparison report; CARS, MC-UVE and SPA; CLS, PACLS and MCR; transfer; the monitoring models; sample selection; regression statistics; the baselines and smoothers of `pw.fitStep` and pipelines; the regressors of `pw.huberPls`, `pw.kernelPls`, `pw.lssvm` and the like; SBC, di-PLS, multi-block and ensembles; the selection workflows: screenPLS, CovSel and rPLS, selectionStability, randomSearch, nextReferenceSample; the validation group: challengeModel, spectral distances, detection, McNemar, contributions, MCCV maps, spectral precision, uncertainty propagation; the adaptation group: TOP, DOP, CCA, LSS, spectral registration, variogram, kernel two-sample test, net analyte signal, reference-run replay; augmentation, MultiwayPCA, DOE and FeatureSchema; the scaler steps (minMaxScale, vastScale, pqn and the like), normalizationReport, GroupCenter and FittedImputer; the scalers' inverse transforms and the GroupCenter, FittedImputer, VIPSelector and SRSelector steps; makeSplits designs, crossValidate of any design, the path searches and summarizeWorkflow; the wave-8 model completions (`pw.pca`, the other PLS algorithms, sampleDiagnostics of PLS-DA and KernelPLS, SIMCA class contributions); the Python export (`pw.exportModel`, `pw.exportBundle`); experimental plans and the design space (`pw.doe.design`, `pw.doe.designSpaceMC`); repeat scans (`pw.removeCosmicRays`, `pw.estimateDetectorNoise`, `pw.hampelDespike`); missing values inside PLS and PLS-DA; the steps in branches (`pw.columnTransformer`, `pw.featureUnion`, `pw.pca` and band features in a pipeline) and `pw.screenPLSDA`. The modules are downloaded once and kept for offline use: installing the offline copy downloads 1398 kB of gzipped WebAssembly and 70 kB of gzipped bindings for these two (2026-12-28), and the third module. That one holds the families of methods added from wave 12 on, loads with the first call of one, and grows with each: its size stands [with them](#the-families-from-wave-12-on). No runtime dependencies. Built for size (opt-level "s", one shared copy of each sort). When the engine was split, on 2026-12-17 (commit a705cf9, an extras module of 975 kB, 350 kB gzipped), that gave no measurable loss of speed and the same numbers bit for bit as the single opt-level 3 module of 1271 kB (481 kB gzipped) it replaced; the page's first result arrived about 25 % sooner on a slow connection, and a script that needs the rest first about 10–15 % later; see [BENCHMARKS.md](BENCHMARKS.md#module-size). These load timings have not been measured again since the extras grew 3.3-fold; the page's first view still loads only the start module. Size history, at opt-level 3: the start module was 122 kB before the preprocessing steps. Since then: the JSON reading and number formatting that step specifications and error messages need; sample selection 35 kB; PCR, MLR, VIP/SR and the PLS2 binding about 80 kB; regression statistics about 70 kB; baselines about 75 kB; calibration transfer about 55 kB; model-selection workflows about 60 kB; PLS-DA about 100 kB; influence and sample diagnostics about 130 kB; the PLS family about 150 kB; process monitoring about 115 kB. At opt-level "s": CARS, MC-UVE and SPA 49 kB of the extras (16 kB gzipped) and 11 kB of the start module, which parses selector steps for `resolveChainSteps` (behind `pw.resolveSteps`); the baselines, smoothers, EISC, OPLEC and band features 154 kB of the extras (52 kB gzipped) and 43 kB of the start module (14 kB gzipped), which reads their options for `describe()`; the wave-7 regressors 107 kB of the extras (38 kB gzipped); the selection workflows 86 kB of the extras (29 kB gzipped) and 4 kB of the start module (CovSel and rPLS steps for `describe()`); the validation group 297 kB of the extras (103 kB gzipped); the adaptation group 137 kB of the extras (48 kB gzipped); augmentation, MultiwayPCA, DOE and FeatureSchema 101 kB of the extras (35 kB gzipped); the scalers, normalizationReport, GroupCenter and FittedImputer 108 kB of the extras (34 kB gzipped) and 22 kB of the start module (7 kB gzipped; the steps parse there, their fitting is in the extras only); the wave-8 uncertainty and filter completions 4 kB of the extras (2 kB gzipped); the wave-8 preprocessing completions (inverse transforms, GroupCenter / FittedImputer / VIPSelector / SRSelector steps) 29 kB of the extras (9 kB gzipped) and 12 kB of the start module (4 kB gzipped: the new chain steps parse there for `describe()`); the wave-8 model-selection completions 23 kB of the extras (8 kB gzipped); the wave-8 model completions 90 kB of the extras (29 kB gzipped) and 3 kB of the start module (1 kB gzipped: rebuilding a PLS model fitted in the extras); the wave-9 metrics kernel and RPD 7 kB of the extras (4 kB gzipped) and 2 kB of the start module (2 kB gzipped); the wave-9 missing-data completions 4 kB of the extras (1 kB gzipped); the wave-9 Python export 80 kB of the extras (27 kB gzipped) and 7 kB of the start module (3 kB gzipped); wave 10's missing values inside PLS and PLS-DA 41 kB of the extras (16 kB gzipped) and 16 kB of the start module (4 kB gzipped), 13 kB of it for the row that every engine error carries since; keeping an error's fields behind one pointer then took 116 kB off the extras (38 kB gzipped) and 43 kB off the start module (11 kB gzipped); the bindings of the missing values 50 kB of the extras (14 kB gzipped) and less than 0.1 kB of the start module; the steps in branches and `pw.screenPLSDA` 14 kB of the extras (4 kB gzipped); the wave-11 plans and design space 104 kB of the extras (38 kB gzipped) and nothing in the start module; the wave-11 repeat scans 80 kB of the extras (26 kB gzipped) and nothing in the start module; BackgroundFit and BEADS 52 kB of the extras (18 kB gzipped) and 6 kB of the start module (2 kB gzipped), which reads their options. |
| Where does it stop scaling? | Nowhere yet at spectroscopy sizes, but PCA is the slowest part. At the glucose study's shape (786 × 2729), in Chromium on one core of a shared cloud VM: SNV and the derivatives tens of ms, a 5-fold CV curve of 10 LV 0.3–0.5 s, PCA of 6 components about 1 s (8.9 s before its leading-triplet route). WebAssembly runs up to about 4× slower than native Rust; native PLS is 1–3× slower than ikpls on NumPy, the preprocessing is on par with SciPy, and PCA matches LAPACK's full SVD but is 13× slower than scikit-learn's default solver for few components. [BENCHMARKS.md](BENCHMARKS.md) has the method, all workloads and why only factor-of-1.5 ratios are claimed. Run [`bench.html`](https://patworks.wouh.me/bench.html) on your own device to compare it. The baseline and Raman steps on glucose, one pass through WebAssembly under Node: most under 0.25 s, AsLS 0.45 s, the Whittaker GCV or CV search about 1 s, AirPLS at lambda 10¹⁰ about 3 s and ArPLS about 4 s (about 40 reweightings per spectrum, each a factorisation and a solve); a 10-fold CV with a Whittaker lambda chosen on the calibration rows takes 1.7 s, as the search is done once rather than in every fold. `Solver="sparse"` (a pivoted LU) is slower than the default "banded": AsLS 1.0 s, AirPLS 0.26 s, ArPLS 6.6 s on glucose (1.3× the first port of these steps, 1.8–2.4× "banded"). |

Not verified: MATLAB itself was not run. Parity with PATworks rests on its
reference fixtures (the oracles its own test suite uses) and on reading the
MATLAB source. A direct comparison with MATLAB output is not planned for
now; the independent Python references (IKPLS, scikit-learn and the handoff's
deflation oracle) stand in for it.

## Run it

The built module is committed, so the page needs only a static web server:

```bash
python3 -m http.server 8080 --directory web
```

Then open http://localhost:8080. The page cannot run from a `file://` address,
because browsers refuse to load modules and WebAssembly that way.

It is also served at https://patworks.wouh.me/.
`.github/workflows/pages.yml` rebuilds the module from source on every push
to `main` that touches the page, the crates, the tools or the examples, runs
the native tests, `check_wasm`, the example and `check_page` on that build,
and only then publishes it; pull requests run the same checks without
publishing. A separate job runs the glucose check on the same build, with the
data from the public PATworks repository. Another runs the core of the page
(start, beer numbers, save and open, blind mode, layout at 768 and 1024 px)
in Playwright's WebKit, one more what crosses on the page (a press and a
result, a lock and a fit) and what a locked study opens with, and a last one
the page in stages. Publishing waits
for these three as well, but not for the glucose check. A page suite that fails stops
none of the others, here or in WebKit, so that one run shows all there is to
mend. Each page suite has a time limit
of its own, as now and then the browser stops answering; the job then fails and is run
again by hand (*Re-run failed jobs*), never by itself. WebKit on a Linux runner is not Safari on an iPad,
so a pass there does not replace trying the page on one. `tools/build.sh` maps machine paths
out of the module, so a build from the same source and toolchain (Rust 1.97.0,
wasm-bindgen 0.2.100) should match the committed `web/pkg` byte for byte; CI
warns when it does not. A link can set the analysis:
https://patworks.wouh.me/?lv=4 opens the 4-LV
calculation of the handoff (`lv` (a count, `auto` or `vandervoet`), `from`, `to`, `pre`, `model=pls|pcr`,
`cv=venetian|contiguous|kfold|loo`, `folds`), on beer's published split
unless a split of beer chosen in the page is in use in that browser (a banner
then says so; see [choosing the split](#in-the-page-choosing-the-split)). `pre` is the preprocessing
chain, one step per slot joined by `>` (see
[Preprocessing and model in the page](#preprocessing-and-model-in-the-page)):
`?pre=msc>sg(21,2,2)&from=1100&to=1600`,
`?pre=asls(1e5,0.01)>snv>sg(15,2,1)>autoscale&model=pcr`.

In the page: choose the preprocessing chain and the model (PLS or PCR), drag across the spectra to select a
wavelength window, pick a cross-validation design (for a file with batches,
see [Batches](#in-the-page-batches)), and click a point on the
RMSECV curve to set the number of latent variables (or principal components). Tap or click any beer (a
point, a spectrum, a row of the error ranking) to select it: it stays marked
in every plot, and the bar under the tiles gives its id, source row,
prediction, residual and share of the squared test error. *Which test beers
drive the error* ranks the 20 test beers by that share. Try the 1100–1328 nm
preset: RMSECV falls from 1.09 to 0.16 % Plato, the interval result of the
iPLS paper. A selected calibration beer can be excluded from the calibration,
and ranges of wavelengths from the model (see *Curation*); every table and
plot can be exported as CSV (see *Export*).

## One page or stages

The page opens as one: every setting, plot and card under each other. **Stages**
at the top shows one step of the work at a time, of the same cards, and *One
page* goes back. Nothing is fitted again and nothing is lost by it.

| Group | Stages |
| --- | --- |
| Data | 1 Data, 2 Explore |
| Build | 3 Splits, 4 Preprocess, 5 Select, 6 Model, 7 Compare |
| Judge | 8 Validate |
| Use | 9 Predict and monitor (a card that leads to the [Monitoring view](#monitoring-view)) |
| Studies | Transfer |

- The list of the stages is at the left; on a screen that is held upright (up to
  900 px) it is two rows on top. It says of each stage what is in use ("SNV", "PLS,
  7 LV") and marks it: ✓ done, ! out of date, – skipped, ○ not started. *Code* in the
  header shows the generated code and the script cell.
- The bar at the bottom has the model on screen and the errors of the tiles in every
  stage; what a tile hides it hides too. *Lock…* goes to the button that locks, and
  locks nothing itself.
- For PLS-DA, Compare and Transfer leave the list: they have nothing to show.
- The small round *w* in the upper right corner leads to https://www.wouh.me/, where the
  other apps are; it is in the one page and in the Monitoring view too.
- Each stage has its own address (`#stage=data`, `explore`, `splits`, `preprocess`,
  `select`, `model`, `compare`, `validate`, `predict`, `transfer`, `code`), so links,
  Back, Forward and a reload work, also together with the settings in the address:
  `?lv=4#stage=model`. An address without a stage opens the view chosen last with the
  two buttons, `?view=page` or `?view=stages` one of them for that visit.
- That choice is the only thing kept (in the browser's storage). Neither view nor
  stage is written into a saved analysis, a log or a script.
- Printed is the stage on screen, with the model under its title; for everything on paper,
  go to one page first.
- A split chosen after test results had been seen says so in red under the title of
  every stage, as the *Calibration/test* button does in one page. A message that
  sends to a card in another stage names it ("under Batches in stage 3 Splits"); in one
  page it does not, whichever view it was written in.
- What became of a file or a press is said over the page, just above the bar, until the
  next stage or its Close (×). If it names a stage it stays until that one has been on
  screen, also when the way there leads through others. Doing what it asks for in one page
  counts as that, and *See the proposal* puts it away, as it would lie over *Apply this
  split*; once applied, the card says that the file is still to be opened.

A new card needs the names of its stages in `data-stages` in `index.html`;
`tools/check_stages.mjs` fails without them. Which view a page opens in for the
first time is one line of `web/boot.js` (`FIRST`). Checked in Chromium; not yet
tried on an iPad.

## Preprocessing and model in the page

The *Preprocessing* card has one block per slot of a chain that is always
applied in this order, each slot optional: **spikes** (none, *Hampel*: a
point further than k robust standard deviations (1.4826 × MAD) from the
median of its odd window of 3–21 points is replaced by that median, k 2–6,
default window 7, k 3, `HampelFilter`; *Median*: a moving median of 3–21
points, default 5, `MedianFilter`), a **baseline** (none, *Detrend*:
a polynomial of order 1–3 over the spectrum, `PolynomialBaseline`; *AsLS*
with λ 10²–10⁹ and asymmetry p 0.001–0.1, default λ 10⁵, p 0.01; *ArPLS* and
*AirPLS* with λ 10²–10⁹, default 10⁵; *Rubber band*; *Linear*: the
straight line through the first and last points of the window,
`LinearBaseline`), a **scatter correction or normalisation** (none, SNV,
MSC, *EMSC* with a polynomial of order 0–3, default 2, *RNV* at the
10th–50th percentile, default 25; under *Normalise*: *Band*, divide by the
mean over a band given in axis units (nm on beer), `BandNormalizer`; *Peak*,
divide by the value at the axis value nearest a point, `PeakNormalizer`;
*Vector*, divide by the L1 or L2 norm, default L2, `VectorNormalizer`;
*Range*, to 0–1 (min–max) or to a maximum of 1, `RangeNormalizer`),
**smoothing or a derivative** (none, *Savitzky–Golay* with an odd window of
5–51 points, polynomial order 2–4 and derivative 0 (smoothing), 1 or 2,
`PaddingMode` `"nearest"`; *Norris–Williams* with an odd segment and gap of
3–31 and derivative 1 or 2; *Whittaker*, `WhittakerFilter`, with λ
10⁰–10⁸ (default 10³), or λ chosen by GCV or leave-one-out CV from
PATworks' grid of 41 values (10⁻² to 10⁸), either for each spectrum on its
own or once on the calibration rows (*per cal. set*); *Moving mean* over an
odd 3–51 points, default 5, `MeanFilter`), and the **scaling** of the
variables that reach the model (*Mean-centre*, which is what PLS and PCR do
anyway; *Autoscale*, `StandardScaler`; *Pareto*, `ParetoScaler`). The
smoothing select names the method and the derivative together (*SG
smoothing*, *SG 1st deriv.*, …, *NW 2nd deriv.*). Each slot shows a select
with only the options of its choice next to it; every control is 44 px tall.
The blocks take the width of what they show and wrap only when a row is
full: the default chain keeps the five slots in one row at every iPad
width, and the first card's heaviest chains (AsLS, EMSC or RNV, an SG or NW
derivative and a scaling) from 1080 px up; at 1024 px (iPad Mini landscape)
those may take a second row, as the fonts decide;
on an iPad in portrait the default chain now takes one row instead of two.
Chains with options in three or more slots at once may take a second row
(at most three in portrait). Because the blocks wrap as wholes, choosing a
method with options can move that block, or the blocks after it, to the
next row and the rest of the page down by one row (about 70 px), most often
in portrait (on an iPad Mini portrait from one row for SNV to two or three
for a chain with options in most slots). A fixed grid would avoid that only
by always taking the larger height.
The line under the card names the steps in order and the model, which steps
are refitted in every cross-validation fold, and what a step refuses: SNV,
MSC, EMSC and min–max range normalisation refuse flat spectra, vector
normalisation an all-zero one, range normalisation to a maximum of 1 a
spectrum whose maximum is 0 (a refused calibration or test spectrum stops
the fit with its id; an excluded one gets no prediction); a spectrum whose
band mean or peak value is 0 is left undivided, as in PATworks. The default
is SNV alone, as before.

Band and peak positions are axis values of the window the model uses. The
card starts them inside the window (a band over its middle tenth, the point
in its middle), again in another study (the positions of one study are not
carried to another), and when Band or Peak is chosen anew while the
remembered ones lie outside the window. A typed value goes, once the field
is left or Enter pressed, to the nearest axis value of the window; a start
beyond the end (or an end below the start) swaps the two; the fields then
show exactly the band or point the model uses, and the line under the card
says what was changed ("1001 nm is not a value of the axis; the nearest,
1000 nm, is used. The two ends were swapped so that from is below to:
1000–1100 nm."). Positions have four decimals at most: an axis value with
more (such as 400.00004) is written rounded outwards, a band start down, its
end up, a point to the nearest (400, 2250.0001), which names the same
variables for any axis step of 0.0002 or more; one unit of the fourth
decimal beyond the window (never more than half an axis step) is therefore
allowed, and the line under the card says when a value was written so. The
card checks, by the engine's rule, that the written band or point selects
exactly the variables meant, and otherwise does not make the edit, saying
why (so does an edit that would make from and to the same). An axis finer
than that (a step below 0.0002 with values of more than four decimals,
such as a high-resolution NMR axis in ppm) cannot take band or peak
normalisation in the page: such a token is refused, from the card, a link
or a file, with the reason, and the script cell, where `pw.bandNormalize`
and `pw.peakNormalize` take positions as indices (`positionUnits:
"index"`), does it. Only the band and point fields change the
band and the point: a band or point outside the window is never moved, by
a change of the window or of another slot. When the window no longer holds
them (or a link or file names one outside it), the page does not fit, keeps
the model on screen, marks the band or point fields and says why in the
error box and under the card ("The normalisation band 1100–1300 nm reaches
outside the window (1200–2250 nm): choose a band inside the window, or
widen the window."); a window that holds them fits again. A link that opens
with one starts with SNV and PLS and says why; a saved file with one is not
opened, and the status line says why. Opening other spectra while a band or
peak normalisation is in use, when the new spectra do not hold it, puts SNV
in its place, keeps the rest of the chain and says why; a band or point
edit begun before the switch is dropped. Excluded
variables (*Curation*) inside the band still count for the normalisation,
as they are taken out after it.

Every step is the engine's PATworks port, with PATworks' option names and
defaults for every option the card does not show (ArPLS's tolerance 0.01,
100 iterations, the banded solver; Hampel's `MinDeviation` 0; the band's
mean aggregation without baseline correction; `PaddingMode` `"nearest"` for
the median and the moving mean). The order is fixed, and chemometric:
spikes first, while a cosmic-ray spike or dead pixel is still a few points
(every later step spreads it: a baseline bends towards it, SNV and the
normalisations divide by statistics it inflates, a smoother smears it);
then the baseline, an additive offset or curve, before the scatter
correction or normalisation whose scale factors it would distort (so
detrend here precedes SNV, unlike Barnes' SNV + detrend); the scatter
correction or normalisation before smoothing and derivatives, as before
(the derivative of a normalised spectrum is a normalised derivative, while
the band, peak or vector norm of a derivative is near zero and
meaningless); and the scaling last, on the variables that reach the model.
Intensity conversion (transmittance or reflectance to absorbance), which
would come before everything, is not offered: it describes the file rather
than a choice to compare, and on data in another unit it gives no numbers
(log of a negative transmittance) or wrong ones; `pw.convertIntensity` in
a script does it. MSC, EMSC, the scalers and a Whittaker λ chosen on the
calibration rows learn from the calibration rows and are refitted inside
every training fold of the cross-validation, exactly as `pw.crossValidate`
does it (the page calls the same engine function: the λ search is done once
per cross-validation and the λ chosen per fold from the training rows'
criteria); the leading row-wise steps (the spike filters, the baselines,
SNV, RNV, the band, peak, vector and range normalisations, a derivative or
a smoother with a fixed λ or a λ chosen per spectrum after them) are
applied once. Variables
excluded under *Curation* are taken out after the baseline, the scatter
correction and the derivative, and before the scaling, which then learns from the variables that reach the model only (the
same numbers either way, as scaling is per variable). *Autoscale* is the
`StandardScaler` step (population standard deviation): its predictions equal
those of `pls({ scale: true })` (sample standard deviation) to 2e-15 on beer,
since one factor on every variable changes no PLS or PCR prediction, and the
*As modelled* spectra, the PCA, the outlier panel and the coefficients all
see the scaled variables. *As modelled* shows the output of the whole chain,
the rows the model is fitted on.

The *Model* choice is PLS (the default, PLS1 by IKPLS, centred, as before)
or PCR (`pw.pcr()`, centred, unscaled: the chain's scaling is the scaling). Once the
study has classes it also offers the classifier PLS-DA (see
[In the page: classification](#in-the-page-classification)). A page from
before classification cannot refuse a link with `model=plsda`: it ignores
the model and the classes and fits PLS.
PCR's components are nested, so its RMSECV curve over every component count
costs one fit per fold, as for PLS; it stops at the numerical rank of the
smallest training fold when that is lower (after MSC or SNV, a window of 10
variables has rank 9), and the tile says so. Everything that names
components (the tile, the selector, the RMSE curve, the tables, the hints and
tooltips) says *principal components* for PCR. The outlier panel reads a
PCR as the PCA of the preprocessed spectra it regresses on, as
`fitted.diagnostics()` does; VIP is a PLS measure, so for PCR the
coefficient tooltip shows no VIP and the coefficients file leaves the `vip`
columns empty. The y variance a PCR explains is its calibration R², one
increment per component. The model is part of the blind-mode identity of a
model (`PCR with 3 principal components` in the log, `m:pcr` in its key; PLS
models keep the entries and keys they always had), of the address
(`model=pcr`), of saved analyses (`settings.model`), the recipe and the
generated script (`pw.pcr({ components, scale: false, fitIntercept: true })`).

The address, saved analyses and blind-mode entries keep the chain as one
token: `none`, or steps joined by `>` in slot order, each slot at most once:

| Slot | Token |
| --- | --- |
| Spikes | `hampel(window,k)`: odd window 3–21, k 2–6; `median(window)`: odd window 3–21 |
| Baseline | `detrend(1)`–`detrend(3)`, `asls(1eK,p)` with K 2–9 and p one of 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, `arpls(1eK)`, `airpls(1eK)`, `rubberband`, `linear` |
| Scatter or normalisation | `snv`, `msc`, `emsc(0)`–`emsc(3)`, `rnv(P)` with P one of 10, 20, 25, 30, 40, 50; `band(start,end)`, `peak(point)` in axis units (plain decimals below 10⁶ in magnitude, at most four decimals, start below end); `vector(1)`, `vector(2)`; `range(minmax)`, `range(max)` |
| Smoothing or derivative | `sg(window,order,derivative)`: odd window 5–51, order 2–4, derivative 0–2; `nw(segment,gap,derivative)`: odd segment and gap 3–31, derivative 1 or 2; `whittaker(1eK)` with K 0–8, `whittaker(gcv)`, `whittaker(cv)` (λ per spectrum), `whittaker(gcv,cal)`, `whittaker(cv,cal)` (λ on the calibration rows); `mean(window)`: odd window 3–51 |
| Scaling | `autoscale`, `pareto` |

Every token of the first page (`none`, `snv`, `msc`, `sg(w,2,d)` with d 1 or
2, a scatter correction then a derivative), and every token of the first
card (the four slots without the later steps), means the same steps and the
same numbers, bit for bit. Anything else (a slot twice or out of order, an option
the card cannot show) is refused: a link with it is ignored and the page
starts with SNV, a saved file with it lists `preprocess` as ignored. Tokens
are kept in their canonical spelling: a link or file with `sg(015,2,1)` opens
`sg(15,2,1)` and `band(1100.50,01300)` opens `band(1100.5,1300)` (the same
numbers), and a token over 100 characters is refused (the longest canonical
one has 89),
so one model has one key in the blind-mode log; an entry an earlier page
logged under the other spelling still counts as the same model. A
page from before the card and the model choice refuses a saved file that
uses them (version 3, see *Save and open*) but cannot refuse a link, and
says nothing: it ignores `model` (so `?pre=msc>sg(21,2,2)&model=pcr&lv=3`
opens MSC and the derivative with a 3-LV PLS model, another model than the
link names) and a `pre` it cannot read (it then keeps its own preprocessing,
SNV on a fresh page), and applies the rest of the link. A page with the
first card does the same with a link that uses a later step (`hampel`,
`median`, `linear`, `band`, `peak`, `vector`, `range`, `whittaker`, `mean`):
it starts with SNV, as checked by opening such links in that page; it
refuses a saved file with one (version 4).
`tools/check_wasm.mjs` holds every first-grammar token to the first parser,
round-trips 3760 chains of the first card and 2121 with the later steps,
refuses 58 + 80 invalid tokens, checks band and peak positions against the
window, and compares the page's
numbers with `pw.crossValidate` and fitted pipelines for PLS and PCR with
fitted steps, baselines, derivatives, scalings, excluded rows and variables
(largest difference 3e-16 % Plato), every later step among them (spike
filters, linear baseline, the four normalisations, Whittaker with a fixed λ
and with λ by GCV and CV per spectrum and on the calibration rows, the
moving mean, in a window with excluded rows and variables too), and the
outlier panel of PCR and of scaled chains with `fitted.diagnostics()`.
With noise added to the rows of one fold, so that the training folds choose
different λ, the page's curve for a Whittaker λ chosen on the calibration
rows is still the engine's per-fold cross-validation, and differs from the
curve of a λ chosen once on all rows.

Speed: the slowest chains are the reweighted baselines at their extremes.
On beer (60 × 926, curves of 10 components), in headless Chromium on one
core of a shared cloud VM, the worker refits everything (cross-validation,
model, outliers, PCA) in about 0.2 s with ArPLS at λ 10² (about 3 ms a
spectrum) followed by MSC or SNV, a derivative and a scaling, for PLS or
PCR, and in about 0.17 s with AirPLS at λ 10⁹, EMSC, a derivative and
autoscaling, against 0.03 s for SNV alone (0.04 s for PCR); from a change of
setting to the new result on screen about 0.3–0.4 s, against 0.15 s for
SNV. The later steps are lighter: SNV then Whittaker smoothing with λ
chosen by CV on the calibration rows takes 0.08 s in the worker (0.2 s
from the change to the result on screen), and the heaviest chain of later
steps, Hampel (window 21), AsLS, band normalisation, Whittaker with λ by CV
on the calibration rows and autoscaling, 0.16 s (0.3 s on screen). On the
glucose study's shape under Node (600 × 2729, as below) that chain takes
4.6 s for the whole PLS refit (2.0 s of it the preprocessing, 1.1 s the
cross-validation with its per-fold λ), SNV then Whittaker by GCV or CV 2.4–2.9 s,
against about 2 s for SNV alone on the same busy machine. The work runs in the page's worker, so the page stays usable
meanwhile, and the baseline runs once per spectrum: the cross-validation
takes the output of the leading row-wise steps (the engine would apply them
once to all rows itself, so the numbers are the same bit for bit). Not yet
timed on an iPad.

PCR costs more than PLS on large studies. Each PCR fit is a truncated SVD of
the training rows (the PCA's route: a Krylov or cross-product method for the
leading components when its error bound holds, else the exact Jacobi SVD),
where PLS needs a few products with y. On the glucose study's shape (600
calibration and 186 test rows × 2729 variables, 10 components, five
venetian folds) under Node, the page's whole refit takes 1.5–1.8 s for PLS
and 4.0–5.6 s for PCR (raw, SNV, MSC, MSC + derivative). When the trailing
components are nearly tied (spectra of few real factors plus noise), the
fast routes cannot certify them and the exact SVD runs: about 4–5 s for one
600 × 2729 fit, so 30–60 s for a five- or ten-fold curve, and leave-one-out
is out of reach. That is by design (the fast routes keep their documented
accuracy or are not used), so choose PLS, fewer folds or fewer components
for large studies. A request that takes the worker more than two minutes
is stopped and refused with a message ("Too slow for this device"); the
previous result stays on screen, and the request is never run again on the
page's own thread, where it would freeze the tab. Only a worker that
crashes or cannot start hands its work to the page. A curation decision
whose fit is stopped this way stays in the log (the log only grows): the
page then says that the model on screen does not include it yet and offers
*Fit again with the curation*; the next fit of any change includes it.

Negative numbers can be typed or pasted with the minus sign U+2212 (−, as
the page and typeset text write them), an en dash or a full-width minus:
every number field (the window ends, the variable ranges, the band and
peak positions, also those of the cards and the monitoring view) and the
PLS-DA cut points take them as "-". Without this a browser's number field
dropped the sign (Chromium made a pasted "−500" 500, also in a field for
positive numbers such as the folds, which then took 3 for "−3") or the
value (Safari); now such a field gets the negative number and refuses it. Text being
composed and text dragged onto a field are left as the browser takes them.
An emptied or unreadable window field changes nothing (it is not 0).

A number field is as wide as the value it holds (`fitNumberFields` in
`web/analysis.js`, also for values set by code and in browsers without CSS
`field-sizing`), up to the width of its row. While you type, the field keeps
its width, in every browser, and a longer number scrolls inside it with the
end you type in view. Letting it grow would show more, but would move the
fields and buttons beside it, and the field itself when its row then wraps;
which fields have room for it changes with the width of the page and the
font. Enter makes it wide enough, leaving it gives it the width of its value.
That takes 300 ms, and waits for the end of a press (the button pressed to leave
the field must not move before it gets its click) and, when you go straight on
to another number field, until you leave that one, which must not move while
you type in it. Until then a value the page itself put in a field (a limit of
the window in the one just left, or in a browser without `field-sizing` any
long value in another) can be cut off.

A fit takes a moment, so its result can come while a button is pressed, and a
button that moves under the finger gets no click. What a result writes above
the settings and above the buttons that exclude keeps its height therefore
where the page can know the height beforehand: the lines with the times of the
fit and with the date of the offline copy, the notes in the tiles, and the list
of the blind-mode log, which is about five lines tall from
its first entry on and scrolls, the latest entry in view. The notes of a tile,
and the line about the batches, have the room of the longest texts they can
have with the settings asked for and those of the model on screen
(`reserveRoom` in `web/app.js`), in every kind of study. Within a study that
room only grows, because pressing a button right after typing in a field is
also what starts a fit; so there can be empty lines at the foot of a tile, such
as those of the van der Voet rule after you have left it. While a locked study
holds test results back, the blind mode box has the room of its longest sentence,
and *Lock* keeps its place when there is nothing to lock. (The line about the
batches loses its room when the batches are taken away, as it is hidden then.) That room, and the
fields a cross-validation needs, are set when the fit is asked for, not when
its result comes.

While a button, a link, a checkbox or a chart is pressed (with a finger also a
field or a list), nothing else is written into the page: the result of a fit, what
another tab decided, a decision whose log came free, a split applied or left (also
one refused at the last moment), another file or beer opened, a saved analysis (before its
fit, and once its changes are stored), the storage warning and the
answers of the cards and of scripts wait until the press is over (`web/press.js`).
They are written in the click itself, before the button does its work, so *Lock*
locks the model you then see; a checkbox gets the state you chose, whether you
press the box or its label. Without a click they are written when the
page scrolls instead or is hidden, 0.4 seconds after the finger goes up, and after
five seconds in any case.

A result can still move the buttons after you have aimed and before the finger
lands: the press then misses its button and is lost without a message. So wait for the result of one change before you press
*Exclude sample* or *Exclude range* for the next. The proposal of a split, what the
status line says of a file that is read or refused, the line
about the offline copy and the bar of an outdated page do not wait for a press,
nor does the monitoring page. The rule is checked in Chromium, with a mouse, the
space bar and an emulated touch; it has not been tried on a real iPad or in
Safari. Known cases in which a result moves the buttons, not a complete list:

- a sample is selected: the sentence about it, right above the buttons, is
  written with the result and can take more or fewer lines, for example after
  *Exclude from calibration* with a reason;
- a change of the preprocessing: the sentence under its card, which says what is
  done, can get longer or shorter in the same way;
- the blind-mode log: on a narrow phone the line above it can wrap when the
  number of entries in it gets longer (10 after 9), and the 201st entry adds a
  row with *Earlier entries* and *Later entries*;
- a message comes or goes: this browser's storage is full, a fit failed, or a
  longer line about the offline copy (it could not be updated, or it is of an
  earlier version);
- with *Calibration and test* open, a split applied or the file's roles restored
  where a model had been locked: the card then says at its foot which model it
  opened with, one to four lines more (the rest of the card, the banner of a
  split and the blind mode box change as soon as the split is stored, before the
  fit);
- another kind of view, or longer notes in the tiles than there is room for: a
  switch to or from PLS-DA, a note that the numerical rank of the rows a fold trains on allows fewer components, an
  RPD of 100 000 or more, an error of 100 times the span of the reference
  values or more;
- *Exclude from calibration* in *Sample diagnostics*, below the plots: a sentence
  over a plot can take a line more or fewer. (The map of the batches comes with
  a result and is as tall as its folds; it is therefore below that card.)

## Curation

Select a calibration beer (in any plot, a spectrum, or by `select("C12")`
from a script) and the bar under the tiles offers *Exclude from calibration*,
with an optional reason. An excluded beer is not deleted: it stays in every
plot, hollow and grey (its spectrum grey), and is left out of everything the
model learns from (the preprocessing that learns, such as MSC's reference,
the cross-validation folds, the PLS fit, its outlier limits and the PCA).
It is then predicted, scored (T², Q, DModX against the limits for a new
sample) and projected as a new sample by the model of the others, so its
residual is still shown. *Restore to calibration* (or *Restore* under
*Curation*) puts it back. Test beers cannot be excluded: they never enter the
model, and dropping one from the test set would change the RMSEP, not the
model. The page refuses an exclusion that would leave fewer than 6
calibration rows, or fewer rows than folds, and one of an id longer than 300
characters (the log records ids up to 300). Without a pointer, *Exclude by
id or range* (at the end of the selection bar) takes a calibration id (a
list) and a reason, or the two ends of a range of variables; after Exclude
or Restore the keyboard focus moves to the control that undoes it.

An excluded sample whose spectrum the preprocessing cannot take (a flat
spectrum before SNV) stays excluded without a prediction: the page, the
generated code (which predicts the excluded samples one at a time and
records the error), *Run it here* and Save/Open all agree on that (a saved
`null` matches it).

*Drag: Exclude* in *Spectra* turns a drag across the spectra into an
excluded range of variables (snapped to the axis, inclusive), drawn hatched.
Excluded variables are taken out after the preprocessing, by a PATworks
`RangeSelector` with the ranges that are kept (`pw.selectRange({ ranges })`),
so a derivative or SNV is still computed on the whole window and only the
regression, its diagnostics and the PCA lose those variables. The window
(*Drag: Window*, the fields and presets) is applied first, as before; ranges
outside the window are kept but have no effect. A range that takes no
variable out of the model (outside the window, or inside a range already
excluded) is refused with a note and not logged. At least 10 variables must
remain.

The *Curation* panel (under the selection bar) lists what is excluded, with
the reasons; beyond three entries the list scrolls inside the panel, so the
plots do not move down. Its log records every decision (excluded, restored;
samples and variable ranges) with its time and whether test results had been
seen by then (on screen, then or at any time before in this browser, also
before blind mode was switched on, or any entry in the blind-mode log, also
one written by another tab), with any roles of the file's rows: after a
split chosen in the page was locked and left again, also in a file that has no
test set. One decision gives one entry: a second request for the same sample
or range while the first is being stored is refused, and once the study's lock
is held the page looks again whether another tab has made the decision
meanwhile. The log is kept per study in the browser and is
the record: what is excluded now is a replay of this browser's decisions in
it, in time order. So two tabs never overwrite each other (each follows the
other's decisions, and says so), and a reload changes nothing. The log only
grows; it is written into saved analyses and the recipe. The generated code,
*Run it here* and the script cell reproduce the curated model exactly: the
code lists the excluded ids with their reasons, fits on
`calibration.select(...)` without them, and predicts them as new samples
(`excludedPredictions`, one `{ id, measured, predicted }` each).

One rule holds after every operation (a decision, opening a file, a reload,
a change made in another tab, a removal or summary): the exclusions the page
uses are the replay of this study's own log entries, and so are those of the
model drawn on screen. Whenever the page takes in a log (its own write, which
merges what other tabs stored, or another tab's write) and the replay
differs from the exclusions of the model shown or being fitted, it refits.
Both are checked each time the page is drawn, and a break would be reported
as an error (the page checks fail on any).

Opening a saved analysis takes its exclusions without setting them
directly: the page replays its own entries together with the file's entries
that verify as its own (see below), and logs each difference between that
and the file's state as a decision of this browser "by opening" that file
(with testSeen and, once test results have been seen, in the blind-mode
log), so that the replay afterwards is exactly the file's state. Nothing of
the file (its blind state, its log entries, its changes, the models it
shows) is stored until it has been fitted, and then all of it in one write;
a file refused on the way writes nothing at all, not even a secret.

Every entry this browser records is signed: an HMAC-SHA256 of its content
(the study, time, sequence number, kind, sample or range, reason, testSeen,
file, model) under a secret of 32 random bytes kept in this browser's
storage (`patworks-online:secret`, made when the first entry is signed) and
never written into any file. If the secret cannot be stored, nothing is
signed and decisions are refused. Entries are cleaned as they will be stored
before they are signed, so they verify again whenever they come back. An
entry that a file brings back counts as this browser's own only if its
signature verifies for the study on screen: an entry of one study pasted
into another study's file is a copied entry there. Every other entry of a
file is a copied entry: marked with the file's name, "recorded by another
browser, or by this one before its storage was cleared, or changed since"
when it carries a signature that does not verify, "dated ahead of this
device's clock" when it is more than a day ahead, and "differs from this
browser's entry of the same time" when it has the time and subject of an
entry held here but another content. Copied entries never change or
displace an entry held here, and never decide what is excluded, the order of
entries, whether test results were seen, whether this browser locked, or
what it logs. A file with an entry the page cannot read is refused whole.
Copied entries kept per study have a budget (500,000 characters of storage,
about 1 MB) beyond which the page asks before keeping a file's entries (a
colleague's long session is a genuine record); declined, the file is not
opened. *Remove copied entries* (under *Curation*) takes them out of this
browser's storage (they stay in the files they came from). This browser's
own entries have no limit.

Each own entry carries a sequence number after every own entry already
held, so the exclusions replay in the order the decisions were made even if
the clock goes back. Both logs and the blind state of a study are one stored
record (`patworks-online:<study>:logs:v4`), so a decision, with its curation
entry and its blind-mode entry, is one write: stored whole or not at all,
and no other tab can see half of it; a decision that cannot be stored is not
made, and the page says so. Every read-merge-write of a study's record runs
holding that study's Web Lock (`navigator.locks`, in Chromium, Firefox and
Safari 15.4 and later), so no other tab of the browser reads or writes the
record meanwhile; inside it the record is read again, merged and written.
What a write stores is taken when it is asked for: when the lock is held
only after the page has moved to another study (a Lock, then at once
another file, *Back to beer* or a split applied or left), that record is
still stored under its own study, not dropped. If storage is full then,
the storage warning says that the entries of that study are only on this
page, until going back to it stores them. A decision (an exclusion or restore,
a split applied or left, a summary, the removal of copied entries) is not
stored once another study is on screen: the page says that nothing changed,
and why. A split takes the exclusions it was asked for with it, so while one is
applied or left the page refuses exclusions, restores and saved analyses, with
the reason, and while a saved analysis is opened it refuses to apply or leave a
split. The split reads the exclusions again inside the lock and is refused if
they are not those it was asked for (a decision, here or in another tab, was
still waiting for the log). Two decisions made one after the other are both
stored, in turn.

The blind state of a record follows one rule, in every write and in what
every tab shows. A change of the blind state made in a tab (Lock, blind
mode on or off, *Blind again*, or a saved analysis made in blind mode
opened on a page that is not hidden and has no locked model) is owed to the record until a write has
decided it, in the order made, also when its write failed for want of
room. A change that hides (*Blind again*, blind mode on) always applies,
whatever was written since. A change that reveals (Lock, blind mode off)
applies only if no other tab changed the record's blind state since it was
made: the record counts its blind changes (`blindGen`, raised by every
write that decides a blind change, also one that leaves the stored state
as it was, such as a hide over a hidden record or an off and on that
cancel, and never by a write of log entries alone; a record without it, one
an earlier build wrote, counts as 0, and a reveal then stands only if
nobody wrote the record since). A tab's own
changes are applied in order in the same write, so its earlier ones never
cancel its later ones. What a tab shows is the stored state with its owed
changes: a tab that shows the study takes another tab's Lock or *Blind
again* at once, and coming back to a study, or deciding which blind records
a script run is logged in, uses the stored state, never what the tab
remembered. So the stored state never shows results that the latest change
of the blind state hid, while the hiding tab is open and this build is
current: a hide is never lost (an owed hide is also kept in the tab's
`sessionStorage`, a quota of its own, so a reload keeps it; reveals are
not kept there: one lost on a reload is pressed again, and a duplicated
tab, which copies `sessionStorage`, can only hide again), and a reveal
stands only when it is the latest such change. The log entry of such a reveal
is kept even so: when the page is hidden or closed while another tab still holds
the study's log, its own entries that wait to be stored are written beside the
record, in `…:held:v4`, which needs no lock, and every tab and the next start
take them in, once each. The study is then hidden, its log says that it was
locked, and *Lock* is pressed again; so also when that was the first *Lock*
of the study and no stored record says that blind mode was on. Owed changes are tried
again after every fit and before the tab is hidden, until they are stored.
The limits: a hide that could not be stored (storage full) is forgotten
when its tab is closed, and the storage warning says so ("the test set is
kept hidden in this tab, but that is not stored yet"), also when even
`sessionStorage` is full (then a reload forgets it too); and a tab made
outdated by a newer build cannot write into that build's record: it keeps
its hide on screen only. When two changes cross (a Lock made before
another tab's *Blind again* but written after it) the hide wins. Log
entries are always merged. A record without `blindGen` keeps it absent
through writes of log entries alone, so the version rule above still
applies to it.
Where Web Locks are missing, the page re-reads the record just before
writing and builds the write again if another tab wrote meanwhile, which
narrows but does not close the window: writes there are unions, so what one
tab's write misses the next write of the other puts back. A new generation
(a summary, *Remove copied entries*) is not a union and could lose another
tab's entries, so without Web Locks it is not offered: the storage warning
says "This browser lacks Web Locks; summarising and removing copied entries
are unavailable here", and *Save analysis* and clearing the site's data
after saving remain. A page that sees another tab write a
record lacking entries it holds writes them back, so no entry is lost while
any tab has it. A deliberate removal (copied entries) or summary starts a
new generation of the record, which other tabs take instead of merging,
adding only their own entries that were never stored. Questions before such
actions are asked in the page (not a blocking dialog), and the record is
read after the answer, inside the lock.

Saved analyses opened straight after each other are opened one after the
other, each compared with the logs that the one before it left, so that no
entry is added twice; one that fails does not stop the next. When two tabs open
the same file, what the first stored is left out by the second, inside the lock.
While a saved analysis is fitted and its changes are stored, another study
asked for (a file, *Back to beer*) is opened only afterwards, and changes other
tabs store wait; the file's changes are worked out, in the lock, from the
latest log (a decision another tab made meanwhile is part of the starting
point), and the page then follows the log and refits if another tab changed
it since. A file refused
on the way leaves the exclusions on the replay of the log (with what other
tabs decided meanwhile), never a list saved before.

The record carries the format it is written in (`schema`: 5 for a file's
record, 6 for a split's, since records carry `blindGen`; 4 and 5 before,
which are still read). A page of an earlier build that finds a newer one, or hears from a newer build's tab
(`BroadcastChannel`), shows "This page was updated in another tab — reload
to continue" with a *Reload* button. A message is taken on its word only
for a schema up to three above the page's (a newer build is one or a few
ahead); one far above is checked against storage instead and counts once
that build's record is stored. This is not a security boundary: any script
of the site's origin could post the message, or write such a record. Nothing new can start there: it hides
test results (as blind mode does), offers no *Lock*, and refuses new
decisions (saying it is outdated), opening files and script runs. What it
already owes is still stored: blind-mode entries of results it had shown, a
decision or an opened file whose write had started. Into this build's record
while that is still of this format; beside a newer build's record, never
over it, in `…:held:v4` (own entries in this build's format, which this
build, and any later one, takes in as own, once each, like `…:logs:v3`).
*Save analysis* stays usable (it writes a file, not storage); while
entries of models shown on the page could not be stored (storage full), the
bar says "Save analysis to keep the entries of models shown on this page,
then reload". Earlier builds' keys
(`…:logs:v3`, `…:exposures`, `…:exposures:v2`, `…:curation:v2`,
`…:curation`) are read to move their logs over and never written; entries a
tab of an earlier build left open adds there are taken as this browser's
own, once each, except those a summary already covers. A summary in
`…:logs:v3` is never taken as own: it is kept as a copied entry ("an earlier
test build of this page"), shown but not replayed, so a summary written by
such a tab cannot undo decisions made in this build. The deployed page
before curation wrote only `…:exposures`; the other keys come from test
builds of curation that were never deployed, so only such test tabs, which
cannot be told to stop, keep writing a key this page merely reads.

*Save analysis, then summarise* (offered when storage is full and it frees
room) asks first, then, in the study's lock and from the latest log (with
what other tabs recorded while the question was open), saves the analysis
with both logs in full and replaces this study's
own entries by one signed summary per log: what is excluded, with the
reasons, whether test results had been seen, whether this browser had
locked, and the settings of the model locked last and of the last one shown, so
that the study still opens with its locked model. (Logs that an earlier version of the page
summarised do not name it: the page then says so.) Nothing in effect changes, the full history is in the saved file,
and opening that file later adds nothing the summary covers (own entries up
to its sequence number are not taken again). Another study's logs are
summarised the same way after their full history is downloaded (a JSON file
to keep; the page does not open it), its blind-mode summary saying "kept in
full in a downloaded log file"; its exclusions and blind state stay, and so
does "test results had been seen", if an entry it replaces said so or the
file's test results were on screen in this browser at any time.

When a write fails (storage full or unavailable), a warning under the tiles
says so; how much the site's storage holds, of it this study's logs (and the
copied entries in them), other studies' logs and what other pages on the
same address keep (none at patworks.wouh.me; a copy hosted elsewhere can
share its address with others);
whether anything is only on the page (entries of models shown since: *Save
analysis* keeps them) or nothing was lost; and offers only what frees this
site's storage: the summaries, when they free room, and *Remove copied
entries* (only with Web Locks, see above). When other pages' data fills most of it, the warning says that
this page cannot free it and to clear the site's data after saving. Once a
remedy has made room (for this study or another), the page writes again
what it could not store, of every study it holds, and the warning goes.
Until a write succeeds, exclusions
and restores, and opening a saved analysis that would change the curation
or add to the logs, are refused. The page tries the write again when it is
hidden or closed. A saved analysis whose logs could never fit (about 5
million characters, 10.5 MB as browsers count it, two bytes per character)
or that needs more room than is free is refused at once, before anything is
asked, with the file's size and the room its logs would take in this
browser's storage. When the summaries and the removal of copied entries
(of this study or others) would make room, the storage panel opens with
those buttons and the file can be opened after them; otherwise the file
itself is the record. A file within reach but over the copied-entry budget
is opened only if the person says so.

Opening a file checks the signatures of its entries that are not already
held with WebCrypto's HMAC (asynchronous, native); 7,000 entries per log
(about all a site's storage holds) open in under a second in desktop
Chromium whether held or checked anew.

Long logs show their latest 200 entries, each in full; *Earlier entries*
and *Later entries* page through every entry (each with its place in the
whole for screen readers; the keyboard focus stays on the pager), and
*Download the log (CSV)* gives all of it: columns `n`, `time`, `kind`,
`subject` (sample, range, or model; for a summary, its text), `reason`,
`test_seen`, `by_opening` (the file whose opening made the change),
`saved_in` (for a summary, the file that keeps the entries it covers),
`recorded` (`own` or `copied`), `from_file` (where a copied entry came
from), `notes`. With 10,000 entries per log an exclusion takes about a
quarter of a second in desktop Chromium.

The logs stay in `localStorage` (about 5 million characters per site, some
20,000 entries) rather than IndexedDB: a decision is then one write that
other tabs see whole, and the summary keeps a long history to two entries,
so the full-storage paths remain only for extreme use; IndexedDB would give
more room at the cost of making every write asynchronous and a migration.

## Blind mode

Tick *Blind* under *Test set* to choose the
model without seeing the test set. (Or open the page with `?blind=1`: beer then
starts blind until a model has been locked in this browser.) RMSEP, R², bias, test residuals, the error
ranking, test reference values (in tooltips, tables and the CSV) and the
extract colouring of the test spectra and scores are hidden; the axes and the
colour scale are computed from the calibration beers alone. Cross-validation
results stay visible, so the number of latent variables, the window and the
preprocessing can be chosen as usual.

The blind-mode log runs from the first tick on. That holds also when the tick
is all that a reload left (another tab held the study's lock, or storage was
full), and for a study whose record an earlier build wrote so without the mark
that its log runs.

*Lock and show test results* records the model it was locked for and reveals
the test results. From then on every further model whose test results are
shown is logged as "seen after locking" (or "seen without locking" if nothing
was ever locked); switching blind mode off while the results are hidden,
running a script while blind and opening a saved analysis that shows results
are logged too (entries copied from a saved analysis are kept as they came,
marked with its name, beside this browser's own, which a file never changes
or pushes out; see *Curation*), and so is every curation decision (a sample or variable range
excluded or restored) taken once test results had been seen, as "sample
excluded after test results were seen" with the model and the reason; the
model that follows is then logged as seen after locking. That holds for test
results seen before blind mode was switched on (the page then says that they
were on screen), and for a decision made while no model is on screen (a study
being opened, or one that cannot be fitted yet), whose entry says so and names
the settings; the first model drawn includes it, and one made in another tab
meanwhile. (If that model is drawn before the decision is stored, the entry
names the model, which is then fitted again.) Until the first model of a study is on screen there is nothing to
lock, and *Lock* says that; switching blind mode off waits for it too. Both are
also refused, with the reason, while the model for the last change is being
fitted: the entry would name the model you had just left. For a
file with a split chosen in the page the log counts as running once it runs
for the file or for a split of it. Exclusions decided
while the test set has never been shown are not exposures. *Blind again*
hides them again and clears earlier script output, but the log stays. Blind mode and the log survive a reload; the log is
merged, never shortened, across tabs and with the log of any saved analysis
that is opened, and it is written into the recipe and into saved analyses.
Opening a saved analysis while the test set is hidden keeps it hidden.

A file read with other columns (another column of reference values, say) is a
study with logs of its own: its key is the file's with `~read-` and 16 hex
digits, before any `~split-`. While the test set of a file is hidden with some columns, its own
or that of the split in use, the file opens hidden with any others too, unless it was locked
with those, and the log says "opened with its test results hidden, as they are
with other columns of the file". That line does not count as test results seen.
A split that hides its test set with some columns holds with any others too: the
file opens with that split, and its curation log says "split applied" with the
reason "hidden with other columns of the file". Until it is locked with every
choice of columns that it is hidden with, the split cannot be given up for test
samples that would show it. Where two choices of columns hide different test
samples, the file does not open with a third. The page then names the choices
of columns that hide the results, and says what to do.
A lock shows the results of the columns on screen only. A script run meanwhile
is logged for all of them, as it can read the whole file, and the Monitoring
view keeps the references of such a file hidden.

A study in which a model was locked opens with that model (the one locked last)
and its test results, and opening it adds nothing to the log; the page says when
the model was locked. If that model cannot be built any more, because samples or
ranges were excluded or restored since or because it had other batches, another
one opens whose test results were seen here: the locked settings with the
exclusions of now, else the last one seen. The page names the locked model and
says why. If none was seen, the locked settings open with their test results held
back: the study stays locked, but only a model whose test results were seen in
this browser shows them, until you lock again. The blind mode box says why. The same holds
for an address that names a model (`?lv=8`) and for a saved analysis with hidden
test results that is opened in a locked study. Only *Blind again*, or ticking *Blind*, takes
a lock back; the study then opens as one that was never locked, hidden. With
blind mode off nothing is held back.

When a model of beer is locked, the settings and `blind` leave the address, so a
tab that Safari loads again shows the locked model and not the one the address
named. The number of components comes back with the way it was chosen (lowest RMSECV, van der
Voet, by hand). Where that is not known, as for a model locked with an earlier version of the page, the
tile says "kept from the log", also after a split and when a saved analysis of it is opened.

The *Sample diagnostics* card withholds the test references from its
computation while they are hidden (see *Outliers*). So does the *Calibration transfer* card,
whose RMSEPs, once shown, are logged with the transfer (see *In the page:
calibration transfer*). A calibration/test split
chosen in the page has its own blind state and log, starts blind by default,
and a change of split once test results were seen is logged as "split
changed after test results were seen" (one after an earlier split, as "split
chosen again after an earlier split"); no split is applied while the file's
own test set is blind (see *In the page: choosing the split*).

This is a record, not a lock: the data, the script cell and the browser
console can still be used to compute test results. The log lives in the
browser's local storage, which clearing site data removes, which a private tab
forgets when it closes, and which Safari deletes after seven days of use
without a visit to the site. Saved analysis files are the durable record.

## From code

`web/patworks.js` is the public API the page's code panel writes against; it
runs in a browser and under Node with the same engine. What each pipeline step
and model needs, and which of them every fitting function takes, is declared in
one table, `web/contract.js`; `docs/PORTING.md` lists what is refused and why.

```js
const pw = await import("./patworks.js");
await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration");
const test = beer.role("test");
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false }));
const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
const fitted = await template.fit(cal);
const evaluation = await pw.evaluate(test, await fitted.predict(test));
```

```bash
node examples/beer_snv_pls4.mjs
```

The engine is three WebAssembly modules: `pkg/patworks_wasm` (`pw.load()`
starts it: preprocessing, PLS, PCR, MLR, PCA, cross-validation, outliers,
VIP and selectivity ratio, the metrics), `pkg/patworks_more` (the families of
methods added from wave 12 on, as `predictorEnvelope()` and `rotatedPca()`: loaded
with the first call of one of them; see [docs/ADDING_A_FAMILY.md](docs/ADDING_A_FAMILY.md))
and `pkg/patworks_extra` (everything else), which `pw.load()` starts
downloading (`pw.load({ prefetch: false })`
does not; the page does not) and `patworks.js` compiles the first time an
async function needs it; nothing in the API changes, and a call reads its
arguments when it is made, also while the extras are still loading. Under
Node, `pw.load({ module })` takes the bytes of `pkg/patworks_wasm_bg.wasm`
and the other two are read from next to `patworks.js` (or pass their bytes as
`extra` and `more`). `pw.crossValidate` takes a pipeline template; a fitted pipeline
(or any `{ steps }`) is cross-validated as the template of its steps,
refitted in every fold, and a `splitConformal` template or anything without
steps is refused (`INVALID_OPTION`). The diagnostics of a fitted pipeline run in the extras module on
its model rebuilt there from the model's state (every field copied, no
refit), so the same model bit for bit. `tools/wasm_modules.mjs` loads both
for scripts that call the bindings directly; `tools/check_split.mjs` checks
these promises.

Any ported preprocessing step can go before `pls()`, with PATworks' option
names in camelCase (MATLAB's capitalisation works too):

```js
const template = pw.pipeline(
  pw.selectRange({ start: 1100, end: 1600 }),   // nm, inclusive
  pw.msc(),                                     // reference from the training rows
  pw.savgol({ window: 21, polyOrder: 2, derivative: 2 }),
  pw.pls({ components: 3 }),
);
// Also: pw.snv, norrisWilliams, detrend, linearBaseline, vectorNormalize,
// rangeNormalize, standardScale, paretoScale, meanCenter, nonNegative,
// meanFilter, medianFilter, convertIntensity, selectFeatures; the baselines
// and Raman steps asls, arpls, airpls, whittaker, emsc, rnv, rubberband,
// hampel, bandNormalize, peakNormalize; and pw.step("SavGol", { ... }) by
// PATworks class name.
```

A pipeline ends with one of three regression models, all fitted, predicted
and cross-validated the same way (or with the classifier `pw.plsda()`, see
[Classification](#classification-pls-da)):

```js
pw.pls({ components: 4, scale: false })     // PLS1 (IKPLS algorithm 1)
pw.pcr({ components: 6, scale: false, fitIntercept: true })  // principal component regression
pw.mlr({ scale: false, fitIntercept: true })                // multiple linear regression

const cv = await pw.crossValidate(pw.pipeline(pw.msc(), pw.pcr({ components: 10 })), cal, { folds: 5 });
cv.rmse;            // RMSECV with 10 components
cv.rmsecv;          // RMSECV with 1..10 components (one fit per fold); also cv.rmsec
cv.bestComponents;  // the count with the lowest RMSECV
// (all of it behind every step, registrations and robustPca() too)

const fitted = await pw.pipeline(pw.snv(), pw.selectRange({ start: 1100, end: 1700 }), pw.pls({ components: 5 })).fit(cal);
const vip = await fitted.vip();               // { scores, axis, columns, selected, threshold: 1 }
const sr = await fitted.selectivityRatio();   // { threshold: 1, center: true }
vip.selected.axis;  // wavelengths with VIP > 1; vip.selected.columns indexes the raw spectra
```

`pcr()` ports `patworks.regression.PCR` (one response, or [several](#several-responses)): components above
the numerical rank of the calibration rows are refused
(`COMPONENTS_UNAVAILABLE`, naming the count and the rank; in a
cross-validation the lowest rank over all training folds and what that fold
holds out: the group, the left-out row, or fold k of K with its rows), and
its components are
nested, so the RMSECV curve costs one fit per fold, as for PLS.
`fitted.diagnostics()` reads a centred PCR as the PCA of the (preprocessed)
spectra it regresses on; with `fitIntercept: false` it is refused
(`UNSUPPORTED_MODEL`), because uncentred scores have no variance for the T²
limits to assume. `mlr()` ports
`patworks.regression.MLR` (one response, or several): least squares, minimum-norm on the
numerical rank; once the rank (plus the intercept) reaches the number of
calibration rows it reproduces the calibration references exactly and
`fitted.warnings` says so, as do `crossValidate`'s warnings (`fitted.rank`
gives the rank), so select a few variables first. It has no components
(`crossValidate` gives one RMSECV, `bestComponents` is null) and no
diagnostics (`UNSUPPORTED_MODEL`). `fitted.vip()` and
`fitted.selectivityRatio()` port `VIPSelector` and `SRSelector` for a fitted
`pls()` pipeline, of one response or of several together (and a `plsda()` one: [Classification](#classification-pls-da)): one score per variable reaching the model (so per
wavelength of a `selectRange`), the variables strictly above `threshold`
(default 1) in `selected`; other models are refused (`UNSUPPORTED_MODEL`).
The selectivity ratio is computed on the preprocessed calibration rows.
Model templates and these methods refuse unknown options and non-boolean
`scale`, `fitIntercept` and `center` (`INVALID_OPTION`); a model step rebuilt
from a recipe is checked by the same rules, so one without its component
count is an error.
A misspelled option is refused by the functions around a model too, naming
those it takes: `snv` (which takes none), `datasets.fromCSV`, `datasets.load`,
`assignRoles`, `resolveSplit`, `diagnostics`, `recipe`, `movingBlockSD` and
`movingBlockStream`, and the classification metrics. Before wave 11 they
ignored it, so `diagnostics(data, { confidense: 0.99 })` gave the 95 % limits;
a script that relied on that now stops with `INVALID_OPTION`. `pw.evaluate`
does the same, and takes `metrics` and `weighting` without using them, so that
it can be given the `evaluation` of a recipe.
`scoring: pw.balancedAccuracy` is refused beside `weights`, which it ignored:
write `(truth, predicted, weights) => pw.balancedAccuracy(truth, predicted,
{ weights })`.

PLS with several responses (`patworks_core::Pls2`, IKPLS algorithms 1 and 2; SIMPLS and DSPLS in `pls2_algorithms`)
is `pls()` on a dataset that has several (see
[Several responses](#several-responses)). Its raw binding, `Pls2Model` in
`web/pkg/patworks_extra.js`, has the `weights`, `loadings` and `yLoadings` too:
`fit(X, Y, rows, cols, responses, components, scale, algorithm)` with Y a
row-major rows × q matrix.

Two calls for many predictions at once:

```js
const path = await fitted.predictPath(test);              // pls() and pcr(): one fit, every count
path.values[k - 1];                                       // as a fit with k components predicts
const p = await fitted.predict(test, { onError: "row" }); // a bad spectrum does not stop the others
p.failed;                                                 // [{ id, row, code, message }]
```

`predictPath` (PATworks' `predictAllComponents`) gives the predictions with 1 to
all components of a fitted model, the same bits as a fit with each count; for
`plsda()` it gives `labels` per count. After a fit with `missingX: "em"` the
counts share the gaps that this fit filled. `fitted.explainedX` and
`explainedY` of a `pls()` pipeline are the shares of the calibration variance
per component. `predict` refuses a dataset with a row it cannot predict (a flat
spectrum before SNV, a gap). With `onError: "row"`, in every fitted pipeline
and in `predictPath`, the other rows are predicted as if the bad ones were not
there; those have NaN (a label is null) and an entry in `failed`. EISC measures
how flat a spectrum is against the strongest beside it, so it refuses a flat
one among others and takes it alone, as PATworks does. With `onError: "row"`
such a spectrum fails when it is flat beside one of its own height; one that is
only much weaker than another (by 1e7 or so) is predicted without it. Errors that are about no
row, such as another axis, are thrown as before, and so is the option itself
behind `savgol({ dimension: 1 })`, which works across the rows.

`crossValidate` refits MSC, EMSC, the scalers and a Whittaker lambda
chosen on the calibration rows inside every training fold;
`fitted.predict` applies the steps fitted on the calibration rows. A
misspelt option is an error naming the options the step takes
(`INVALID_STEP`); `template.describe()` (and so the recipe) lists every
option with its default filled in. `fitted.outputAxis` and
`fitted.keptColumns` say which variables reach the model, since
`fitted.coef` has one value per kept variable.

Rows carry stable ids (`C1`–`C40`, `T1`–`T20`: role and one-based source
row; the source file has no sample names). A fitted pipeline keeps the exact
wavelength axis it was trained on and refuses any other (`AXIS_MISMATCH`,
including a shifted axis with the same column count); missing or infinite
values are refused (`NON_FINITE`), and so are flat spectra before a step that
divides by their contrast (`FLAT_SPECTRUM`, see *Flat spectra* below); a
disposed model refuses to predict (`STALE_HANDLE`). `resolveSplit`
fills every split default, and `crossValidate` and the recipe record the
resolved values. `fitted.coef` and `fitted.intercept` apply to the
preprocessed spectra.
Calls return promises; they run on the thread that calls them (the script
cell's worker, a page, or Node). On the page,
*Reproduce this analysis from code* shows the script and a versioned recipe
for the current settings, and *Run it here* runs that code, exactly as
shown in the panel, in a worker of its own (the script cell's,
`script-worker.js`; never on the page), with the files the page attached,
and reports the largest difference from the plots. Only the code's last
line changes: it prints its results (after a marker made for that run, as
JSON with non-finite numbers tagged) for the page to compare. So an edit to
the code shown would show as *Different results*; the page checks test
this by altering the panel's text. What the page has and the code does not
give (test predictions, predictions of excluded rows, counts) and arrays of
another length count as different too, for PLS-DA as for regression. One
run at a time: the button waits until the run ends.

### Open a recipe

`pw.openRecipe(text)` turns the text of a recipe (`JSON.stringify(pw.recipe(...))`,
or the file of the page's *Export*) into a pipeline again, which fits and
predicts bit for bit as the one it was written from:

```js
const r = pw.openRecipe(text);
const cal = beer.window(...r.window).role("calibration");  // the window is not a step
const fitted = await r.template.fit(cal);
const cv = await pw.crossValidate(r.template, cal, r.cv);  // the folds and weights it records
r.notes;                                                   // what to know before using it
```

It also gives `recipe` (what was read), `excludedRanges`, `excluded`,
`classes`, `validation`, `evaluation`, `study`, `stored` (spectra that a step
carries with it, such as EPO's `xExternal` or a given MSC reference) and
`filled` (below). A window, folds and exclusions belong to the study they were
made on; whether they suit another is for the caller to judge. `groups` of crossValidate, which refuses
folds that cut a group, goes into `validation.wholeGroups` as it was given
(`true`, the name of a column, or the labels) and comes back in `cv`. A recipe
without folds has `cv` null and a note: `crossValidate` then makes its own.

A file is data: nothing in it is run, and a field that `openRecipe` does not
know is named in `notes` and left out. Each step is rebuilt by the engine and
must come out as the file has it, option for option. Otherwise the recipe is
refused and the error holds the step written out (`details.resolved`): an
option left out, null, in another spelling or of another version would run
something else than the file says. Two things are read more freely. A view of
`sport()` in a recipe of an earlier release holds its options as they were
typed; the missing ones are filled in and named in `filled` (`describe()`
now writes them all). And `recipe()` itself leaves a few options of models out
at their defaults (`algorithm` of `pls()`, the missing-value options of `pls()`
and `plsda()`, `pureSpectra` of `cls()` and `pacls()`). A recipe is text and
cannot hold a function: `recipe()` refuses one in `validation` (a scoring of
your own, a progress callback) or `evaluation` by name; leave it out and say in
`validation.selection` what it does.

| Code | PATworks' id | When |
|---|---|---|
| `RECIPE_FILE` | `patworks:app:RecipeFile` | no recipe; a list of responses with fewer than two, with one twice, or with a single `response` beside it; over 20 million characters, 2 million values, 64 levels, 10,000 fields in one object or 50 steps in one list; a key given twice; folds, window or exclusions that cannot be read; settings of folds (or weights, a scoring) without a method; an excluded sample without its id |
| `RECIPE_VERSION` | `patworks:app:WorkflowFormat` | written by a newer version |
| `RECIPE_EMPTY` | `patworks:app:EmptyRecipe` | no steps |
| `RECIPE_TYPE` | `patworks:app:RecipeType` | no model at the end, or one before it |
| `RECIPE_STEP` | `patworks:app:UnsupportedStep` | a step, or steps together, that `pipeline()` refuses (its code in `details.reason`) |
| `RECIPE_NOT_EXACT` | `patworks:app:UnsupportedStep` | it would not run as the file says |
| `RECIPE_FITTED` | `patworks:app:FittedRecipe` | it holds a `VIPSelector` or `SRSelector`, also in a branch |

The last two selectors keep the variables of a model fitted before, on samples
the recipe does not name: they may be the ones it is now judged on.
`pw.openRecipe(text, { fittedSelectors: true })` opens such a recipe in a
script all the same.

### Open a recipe in the page

*Open recipe…*, beside *Open analysis…*, takes the same files. A saved analysis
belongs to its spectra and brings its results; a recipe is a method, and may
come from other spectra. Opening one sets the controls (preprocessing, window,
excluded variables, folds, model and number of components) and fits the model.
A *Recipe* card above the settings then says what to know, and has *Undo* and
*Close*. Where the controls cannot show a recipe (another order, two steps of a
kind, an option without a control, more than 10 components, another model), its
steps are used as they are (below). Refused are fitted selectors (`VIPSelector`,
`SRSelector`), steps across the samples, registrations where the spectra do not
say the unit of their axis, missing values filled in by the model
(`missingX: "em"`), steps that need batches where there are none, and steps that
leave a single variable.

- **One change, or none.** Refused, stopped (*Stop* on the card), too slow, or
  without room for its log entries: settings, model, logs and the card of the
  recipe before stay as they were, and the line under the buttons says why. That
  also holds when another setting was changed while the recipe was being fitted:
  *Stop* takes both back. If these rows allow fewer components than the recipe
  has, it is refused, not fitted with fewer.
- **Other spectra** (another SHA-256, or none in the file): it opens, with notes
  on what differs: the name of the spectra, the reference value, a window whose
  points lie elsewhere, and what a filter of 15 points covers here. Positions in
  another axis unit are refused, also in a recipe that names these very spectra;
  where one side does not state its unit, the
  card asks to check it. Cut points for classes are refused for another
  reference value. Excluded samples, batches, calibration and test rows and folds
  given sample by sample belong to the recipe's own spectra: they are not used,
  and the card says so.
- **Steps the controls cannot show** are listed under *Preprocessing*, with every
  option, in the place of the controls. The window, the folds, the excluded samples and the
  number of components (up to the recipe's) can still be changed; the model and
  the excluded variables cannot. *Use the controls instead* brings the controls back
  as they were. Where the steps compute features (PCA, bands), the coefficients, VIP and
  the *As modelled* view are per feature, by name. Interval PLS is not possible then,
  nor with steps that keep only some of the variables, and says so. The key of the model in the
  blind-mode log ends in a digest of the steps and the model (`p:`), without the
  number of components. The browser keeps the recipes of logged models (at most 20,
  500,000 characters in all; that of the last lock first, then the latest that fit),
  each with its number of components, so a locked one opens again as it was. If
  it is gone, or was too large to be kept, the page says so, holds the test results
  back in blind mode, and takes the steps from the recipe file when that is opened
  again. One that was gone is then kept again, as soon as the browser's storage has
  room; one that is too large is not, and its file is needed each time. Saved
  analyses hold the steps, and
  the monitoring view fits PLS and PCR with them. (On a PCR without an intercept it
  charts no new spectra: T² and Q have no limits then, and the view says so.)
- **Without a result** (the first fit was stopped or failed), a recipe in use stays
  listed, and the page says so, with *Fit it again* where that can help. A step that
  needs batches (`GroupCenter`) cannot be fitted once batches given in the page are
  gone: a study locked with such a recipe then opens with the controls, holds the
  test results back and says why.
- **Models the page has no control for** open with less to see, and every card
  that stays empty says why. MLR, k-NN regression, Huber PLS, kernel PLS, locally
  weighted PLS, LS-SVM, SPORT, CLS and PACLS: predicted against measured,
  residuals, RMSEC, RMSECV and RMSEP, the test samples that drive the error, and
  for MLR the coefficients. SIMCA, k-NN and discriminant analysis: the measures of
  the classification, both confusion matrices, and *Class scores*, where the
  samples stand side by side by true class. For k-NN and discriminant analysis the
  height is the share of the votes, or the probability, of the sample's own class
  minus the highest other one (above 0 its own class wins). For SIMCA it is the
  distance to its own class over that class's limit, as log₁₀ (at 0 or below its
  class accepts it). A sample that SIMCA does not assign is *not assigned*, and
  counts as wrong. Such a model has one setting, the recipe's: there is no curve
  over a number of components and none to choose, and its key in the log leaves
  the count empty. T² and Q, *Sample diagnostics*, *Model checks* and *Calibration
  transfer* are of PLS and PCR (the diagnostics of a PCR with an intercept only). *Use the controls instead* gives PLS (or PLS-DA for
  a classifier) with the number of components it chooses.
- **A long fit** of a recipe in use, after a changed setting, shows a *Stop* at the
  bottom edge after one second. Stopped, the result from before stays with its
  settings. An excluded sample stays in the log, and the page then says that the
  model on screen does not have it yet.
- **The same spectra**: its excluded samples are used too, each change logged with
  the file's name. Calibration and test rows chosen in the page stay; where the
  recipe had others, the card offers to show them in *Calibration/test*.
- **Batches**: a whole-batch design needs batches here; without them single rows
  are left out, with a note. On other spectra with batches these are kept whole.
  Errors that the recipe weighs by batch are given so where there are batches;
  otherwise the card says how they are given here.
- **Blind mode**: hidden test results stay hidden. After a lock, the test results
  of a recipe's model that was not seen here are held back until you lock it.
  The blind-mode log in a recipe is not taken over.
- **Undo** puts back the settings and exclusions from before the recipe opened last
  (logged, not erased). It is off once a setting is another, and on again when
  that is put back.

`web/recipe-card.js` does this, `web/recipe-fit.js` fits the steps the controls
cannot show, through `web/patworks.js`, and `web/recipe-views.js` holds the reasons in
empty cards, the class scores and the *Stop*. Each is loaded with the first recipe
that needs it.

### The page and the API

The page and a script fit with the same code: `web/fit-core.js` makes the
engine's calls (preprocessing and model, folds, every number of components
from one fit, the class search, outlier statistics) and reads its answers.
`web/analysis.js` (the page) and `web/patworks.js` both use it. What each adds
is its own. The page computes the test set, the excluded rows and the
statistics in one go. It lowers a number of components the calibration rows
cannot give, leaves out an excluded spectrum that cannot be predicted, refuses
PLS-DA with one class and scores by batch. `patworks.js` has the datasets, the
typed errors, the warnings and every other step and model.
`check_one_fit` holds the two to the same bits, and pins each case where the
page decides otherwise than a script would.

## Sample selection: Kennard-Stone and DUPLEX

`pw.selectSamples(dataset, options)` ports
`patworks.modelSelection.selectSamples`: it picks `count` rows that cover
the data evenly, to choose which samples to send for reference analysis or
to split a study into calibration and test sets that span the same range.
Kennard-Stone (Kennard and Stone 1969) starts with the two most distant rows
and repeatedly adds the row farthest from those already chosen; DUPLEX (Snee
1977) does the same for a calibration and a test set in turn.

```js
const split = await pw.selectSamples(beer, { count: 40, method: "duplex", steps: [pw.snv()] });
split.ids;        // the 40 selected, in dataset order; split.order: in pick order
split.testIds;    // the other 20 (DUPLEX's test set)
const designed = beer.assignRoles(split);   // selected -> calibration, rest -> test
const cal = designed.role("calibration");
// Also: { on: "scores", components: 5 } (PCA scores; add solver: "full"
// for the exact SVD, see Differences from PATworks), { on: "y" } (the
// reference values, of several responses their distance; every candidate needs
// all), { scale: true }, { by: "group" } (whole batches, by
// their mean spectra), { included: ids } (the candidate rows).
```

As in PATworks: Euclidean distances after centring on the candidates' mean
(with `scale`, each variable divided by its standard deviation); one row is
the row farthest from the centroid; ties go to the earlier row (the first
pair in row order, then the first of the farthest), so the result never
depends on chance. `assignRoles` keeps every id, so a beer `T3` can become
calibration. With `included`, only the candidate rows are checked,
preprocessed and projected: a flat or missing spectrum (or reference value)
outside them is no error, unlike PATworks, which requires every row of X to
be finite. Kennard-Stone puts the extreme rows in the selection, so the
rows left over are interior and a test error on them is optimistic; the
result's `warnings` say so, as PATworks' help does.

Checked: every hand case of PATworks' `SampleSelectionExpansionTest`, in
Rust and through the API, and 68 selections from an independent NumPy
implementation of the two papers (`tools/make_sample_selection_reference.py`:
beer raw, after SNV, as PCA scores and as extract values; groups, included
rows, scaling; synthetic data full of exact ties and duplicated rows), every
index equal, natively and in WebAssembly. At the glucose study's shape (786
× 2729) either method takes about 0.3 s natively and 0.35–0.4 s in
WebAssembly under Node, whatever the count: nearly all of it is the 786 ×
786 distance matrix.

### In the page: choosing the split

*Calibration/test* (a button among the file actions, beside *Open
spectra…*) says which roles are in use, briefly ("the file's, 40 / 20",
"DUPLEX, 15 test, chosen here") and in full at the top of its card: the
file's, or a split chosen in the page, and in red whether that split was
chosen after test results had been seen and how many splits had been
previewed before it. It opens the *Calibration and test* card above the
settings (`split-card.js`, loaded then), which chooses a test set with
`pw.selectSamples`: Kennard-Stone or DUPLEX, the number of test rows (with
its share of the candidates), and what the distances are measured on: the
spectra as in the file, the spectra as the model sees them (its window,
preprocessing and excluded variables), or their PCA scores (`components`,
`solver`), with or without `scale`. Both methods use the spectra only:
`on: "y"`, which selects by reference value, is not offered, and the card
says so. *Preview* shows the proposal on the page's PCA scores (calibration
●, test ◆, excluded ○), the counts, the test ids and the library's warnings
(Kennard-Stone's leftover rows are interior, so their test error is
optimistic), further down the card, where *See the proposal* beside the button
leads; nothing is fitted until *Apply this split*. While a split is in
use a banner over the page says so ("This is your split of beer, chosen in
this page, not the published split of Appendix A2: every number on this page
is of this split"), with *Restore the file's roles…*.

Who can split: a file without a test set (a CSV without a role column, or
instrument files whose table has none) directly. A file that assigns roles,
and beer, whose roles are the published split of Appendix A2, only after
ticking *Replace the file's split*, which says that the split chosen is a
study of its own whose test error is not comparable with the file's. Beer is
offered because replacing a split is a legitimate design question (the
recipe in docs/SCRIPT_RECIPES.md does it). Its saved analyses and its logs
keep meaning Appendix A2. The page, though, resumes the split in use, also at
the default address: then the banner says that the numbers are not A2's
(resuming, rather than going back to A2 at every reload, keeps a split's
blind-mode log the record of what was shown with it; the banner keeps the
default address from passing for A2). A split is not resumed while its
file's own test set is blind (made blind in a tab opened before the split):
the file's roles are shown, hidden, and the card says that the split waits
until the test results are locked and shown. Locking them (or switching
blind mode off) in that tab returns to the split at once, as a reload
would, with the split's own blind state; the lock (or the switch) is in the
file's blind-mode log, and the return itself adds no entry (a reload adds
none either); the status line under the file actions says so. While the file's own test set is blind
(hidden until locked), no split is applied: a split makes some of the file's
test rows calibration rows, whose references are then on screen. Lock and
show the test results, or switch blind mode off, with the file's roles first;
the file's own blind-mode log records that.

A split chosen in the page is a study of its own: the same rows with the
test ids as test and every other row calibration, keyed
`<file's key>~split-<the first 16 hex digits of the SHA-256 of its test ids>`,
with its own blind state, blind-mode log and curation log
(`patworks-online:<that key>:logs:v4`, written with `schema` 6 and named
"<file>, split chosen in the page (DUPLEX, 20 test)"); its model keys end in
`s:` and that digest, and its model text names the split. So no entry about
one test set can count for another: the file's record and other splits'
records are not touched, and an entry signed for one record is a copied
entry in any other. The split's record starts with a signed `split applied`
entry (the method, options, test ids and the rows that were not candidates,
the reason, whether test results had been seen, and how many distinct splits
of the file had been previewed), written in the split's Web Lock, followed by
the exclusions of the study on screen carried over (each a signed
`excluded`, `restored` or `variables …` entry); leaving it (another split, or
*Restore the file's roles*) adds a signed `split left` entry to it. The split
in use for a file is the latest of these entries over all its splits (by
sequence number), so a reload, opening the file again and *Back to beer*
come back to it. The page then refits with the new roles and keeps the model
settings. Applied again, a split keeps its own blind state and lock, and opens
with the model locked for it; so do the file's roles when they are restored. Before
leaving a split the page reads the logs afresh, in the lock: a tab whose
split was changed in another tab refuses (reload to continue), also when both
were asked at the same moment: one tab at a time changes the split of a file.
All the locks a change needs are held before any of it is stored, so both
splits' records have it or neither.

Excluded calibration rows are not candidates (`included` leaves them out):
they stay calibration rows, and excluded, in the new split; so a sample left
out as an outlier is never put in the test set, where it could not be
excluded. The exclusions on screen are carried over to the split chosen, and
*Restore the file's roles* returns to the file's own record (its exclusions
as they were). A split's rows that were not candidates must be exactly the
rows excluded on screen, also for a split offered by a saved analysis: a
file cannot choose them (exclude those rows first, each exclusion logged).

Choosing by the outcome. Every row's cross-validation residual is on screen,
so comparing previews is a way of choosing the test set by its error. The
card says to choose the method and the size first and apply the first split
previewed. Only previews in the card are counted. Choosing a split by its
outcome in the script cell or the browser console (calling
`pw.selectSamples` and comparing test errors there) is not counted: the
count is a record, not a lock. Every distinct split previewed in the card
(by its test ids) is noted in the
file's split notes (`patworks-online:<file's key>:split-notes:v1`; each note
signed when the browser has its secret, and counted either way, since a note
can only make the page more cautious),
and the count goes into the `split applied` entry and, above one, onto the
button in red ("· 7 splits previewed"). Once test results of the file have
been seen in this browser, with any roles, or once a split of the file has
been chosen here before (its results may have been seen), *Apply* and
*Restore* wait for a ticked confirmation, and the card gives the stronger
reason that is true. Test results seen: the change is logged as `split
changed after test results were seen` in the blind-mode log of the split
chosen (and of the split left), marked `testSeen` in its curation entries,
and shown in red on the *Calibration/test* button (in stages: under the title of each) and in the card, as
curation decided after seeing test results is. Only an earlier split: the
entries say `chosenAgain` ("split chosen again after an earlier split:
results may have been seen"), the button says "· chosen again" in red, and
no blind-mode entry is written, so later decisions in that split are not
marked as made after seeing test results unless they are. Test results count as seen when they are on screen now, or
from a note the page writes in the file's split notes the first time
they are on screen (it makes no secret for it: a page only looked at stores
no secret) (with blind mode off, or locked), so a reload or another
tab knows; or from any own blind-mode entry or lock in the file's record or
a split's. Clearing the site's data forgets it all, as it forgets the logs.
A split starts the blind-mode log, so every later exposure of its test set
is on record, and *Keep the new test set blind* (ticked by default, and again
for each new study) hides its results until a model is locked. On a file
without roles every reference value has been on screen as calibration; blind
mode then hides the new test set's results (RMSEP), not values never seen.
The example beer file (*Example CSV* in the script cell) is
`beer-blind.csv` while beer's test set or its split's is blind, without the
references of both A2's test rows and the split's; a script run while blind
is logged in each blind record it can read (the file's, beer's, the split's).

Reproduced: the generated code (and the script cell's) calls
`pw.selectSamples` with the split's options, checks that it gives the logged
test ids, and fits on `file.assignRoles({ ids, testIds })`; *Run it here*
runs that code, so it repeats the selection and says "the same split from
selectSamples" (or "another split" when the code's check throws); the
recipe carries it under `selection.split`. Saved analyses carry it (`split`,
from version 4, with `"split"` in the file's `requires`; a version 4 file
may have none, and one whose `split` and `requires` disagree is refused); an analysis saved with
another split (or with the file's roles while a split is in use) is refused,
naming the split, and the card offers the file's split once `selectSamples`
gives its test ids again here (so a split saved in a file is always one the
spectra alone produce). A page of an earlier build that reads a record of
this build (a file's, schema 5, or a split's, schema 6) takes itself as
outdated: it says "reload to continue" and writes nothing over it. (A page
of a build before the split card, which knows only schema 4, does so on
reading the file's record; so a tab of an earlier build left open never
drops `blindGen` or writes its own stale blind state.) Splits by group (`by: "group"`) are left to the script cell.

## Outliers: Hotelling T², Q residuals, DModX

The page's *Outliers* panel plots each beer's Q residual (its distance from
the model plane) against its Hotelling T² (its distance inside the plane)
for the chosen PLS model, with 95 % limits, and names the samples beyond a
limit. Tap a point to follow that beer through the other plots. The hint
recalls that at 95 % about one in twenty is expected beyond each limit by
chance. Where a model has no limit for T² or Q, no line is drawn and nothing is
flagged, and the hint says which and why ("No Q limit: this model leaves no
residual variation."); so does the Monitoring view, which then counts no
sample beyond it.

From code, `fitted.diagnostics(dataset, { confidence })` scores every row of
`dataset` as a new sample; `fitted.diagnostics()` (or `{ cohort:
"calibration" }` with the exact calibration rows) scores the model's own rows,
with the calibration-row T² limit and DModX's workset correction, as
PATworks' `sampleDiagnostics`. Rows are never recognised by their ids (two
files can both have rows R1, R2, …). Each row gets T², Q and DModX, each also
as a ratio to its limit; the limits are:

- **T²** over the informative components with N − 1 score variances (also for
  PLS), limit for a new row A(N² − 1)/(N(N − A)) F⁻¹(c; A, N − A) and for a
  calibration row (N − 1)²/N Beta⁻¹(c; A/2, (N − A − 1)/2) (Tracy, Young &
  Mason 1992);
- **Q**, limits by Jackson & Mudholkar (1979), Box's scaled χ², and the
  linear percentile of the calibration rows;
- **DModX** (SIMCA) with its F limit, calibration rows with the workset
  correction √(N/(N − A − 1)).

A limit can be undefined: too few calibration rows for the components, or none
that vary around the model. No row is then `beyond` it, which does not mean
that it is accepted, and the result's `warnings` say so for each of T², Q and
DModX, with the reason ("The Q limit is undefined: 3 components leave no
residual variation in the 12 calibration rows, so no sample is flagged by Q.
(patworks:outliers:UndefinedDecision)"). The Q limits hold for spectra in any
unit from 10⁻¹⁰⁰ to 10¹⁰⁰.

For a `pcr()` pipeline the model space is the PCA of the preprocessed
calibration spectra the regression uses (its scores, score variances
s²/(N − 1), and residuals in the units of the spectra, scaled back when the
PCR autoscales); PATworks ports no PCR diagnostics, so this follows its PCA
detectors. A PCR without intercept is refused: its first score is not
centred (on raw beer its mean lies about 400 of its standard deviations from zero), so
s²/(N − 1) is a mean square, the T² limits do not hold and a spectrum far
out along the mean spectrum would pass. An `mlr()` pipeline has no scores or X residual, and
`diagnostics()` refuses it (`UNSUPPORTED_MODEL`). For a `plsda()` pipeline the
statistics are those of its PLS model of the class indicators, as PATworks'
detectors read a `PLSDA`: of the spectra, not of the classes.

A fitted `pw.pca()` has the same in its `diagnostics()`, beside the scores and
the residuals: `limits`, `rows`, `dmodx`. So have `pw.fitSteps([...])` that end in
a PCA of any kind, asked with the spectra as they were before the first step
(PATworks' detectors take such a pipeline), and with their groups where a step
reads those of new rows. There `{ calibration: rows }` takes
the limits of Q and DModX from other rows than those of the fit, and
`{ meanCentered: false }` gives DModX the degree of freedom that a model without
a centre does not use. Checked on PATworks' own 13 cases of a PCA (`OutliersReferenceTest`,
with rows apart for the limits), on beer against scikit-learn and SciPy
(4·10⁻¹⁴ at most), on the closed forms of `AuditNumericsFixesTest`, and against
a `pcr()` of the same spectra (`tools/check_models.mjs`). The first question of a
model of 786 × 2729 spectra takes about 1.5 s (Node, a shared machine), as the
limit of Q needs the eigenvalues of all residuals; later ones use it again.

These port `patworks.outliers.HotellingT2`, `QResiduals`, `DModX` and
`Leverage`, with PATworks' departures from the chemotools originals. All
28 PCA, PLS and PLS-DA cases of PATworks' `OutliersReferenceTest` (one and two
responses; PLS-DA of text labels) pass at 1.5·10⁻⁶ of its tolerance,
and an independent recomputation with `scipy.stats` and NumPy on beer
(PCA and PLS, 4 and 8 components, raw and SNV, 95 and 99 %) agrees to
4·10⁻¹⁴. The quantiles come from `specfun.rs` (regularised incomplete beta
and gamma and their inverses, the normal quantile), checked against 6371
SciPy and 40-digit reference values.

The Q limits need θ₁, θ₂, θ₃, the sums of powers of the residual covariance's
eigenvalues above PATworks' cutoff (10⁻¹² of the total variance). The port
takes them as traces of the residual's cross-product on the smaller side when
the eigenvalues that could sit below the cutoff are provably negligible
(together under 10⁻¹⁰ of θ₁), and otherwise computes every eigenvalue and
applies the cutoff one by one, as PATworks does; an exact fit gives NaN
limits, as in PATworks. At the glucose study's shape (786 × 2729, 8 LV) the
whole set of statistics takes about 1.6 s in WebAssembly on the build VM,
most of it that cross-product; on beer it is instantaneous. The page draws
both T² limits (calibration and new rows) and says so when a limit is
undefined.

### Influence, studentized residuals and the per-sample table

A fitted `pls()`, `pcr()` or `mlr()` pipeline also ports PATworks'
regression influence and sample diagnostics:

```js
const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const table = await fitted.sampleDiagnostics(beer);   // one row per beer, in order
table.rows[45];   // { id: "T6", cohort: "test", leverage, studentizedResidual: 5.43, t2, q,
                  //   cooksDistance: NaN, reducedT2, reducedQ, archetype: "influential-assay-suspect", ... }
const cook = await fitted.cooksDistance(cal);              // labels -1 above 4/N
const influence = await fitted.regressionInfluence(cal, { method: "refit" });  // every count 1..A
const student = await fitted.studentizedResiduals(cal, { dataset: test });
const path = await fitted.latentDiagnostics(undefined, { test });  // Q and T² with 1, 2, ..., A components
const ellipse = await pw.scoreEllipse(path.calibration.scores, { components: [1, 2], points: path.test.scores });
```

- `regressionInfluence(calibration, { components, method, refitRows })`
  (`patworks.diagnostics.regressionInfluence`) and `cooksDistance(calibration,
  { threshold, components, method })` (`patworks.outliers.CooksDistance`):
  Cook's distance (Cook 1977), leverage and residual of every calibration
  row, per component count (MLR: one full-design path). The rows must be the
  model's own calibration rows in order: as in PATworks, their means, scores
  and least-squares fit must reproduce the model to 128 eps n
  (`NOT_CALIBRATION`). `"conditional"` (default) keeps the fitted scores
  and preprocessing fixed: D = e² h / (p s² (1 − h)²) on the design
  [1 T(:, 1:A)], p its rank, computed on e / max|e| so that no square
  overflows; `"refit"` refits every step (the selectors, orthogonal filters,
  smoothers and branches too, on the references and groups left) and the
  model without each row (`refitRows`: ids, default all) and divides the
  change of all n predictions by the same p s². As PATworks, it takes no
  VIPSelector, SRSelector or FoldPLSSelector, which keep a fitted model
  (`UNSUPPORTED_PIPELINE`; PATworks looks no deeper than the pipeline's own
  steps: a FoldPLSSelector in a branch runs, there as here). Undefined values are NaN with the reason
  (`highLeverage`, `perfectFit`, no residual degrees of freedom, a PLS
  count beyond its stable components, a failed refit with its error). 4/N is
  a screening line, not a confidence limit.
- `studentizedResiduals(calibration, { confidence, dataset })`
  (`patworks.outliers.StudentizedResiduals`, `pls()` only): s² = SSE/(N − A
  − 1) and h = 1/N + (t − t̄) (T꜀'T꜀)⁻¹ (t − t̄)'; calibration rows
  e/(s√(1 − h)), the rows of `dataset` e/(s√(1 + h)); the limit is the
  `confidence` percentile of the calibration values, one-sided as in
  PATworks.
- `sampleDiagnostics(dataset, { confidence, method, trainingRows })`
  (`patworks.diagnostics.sampleDiagnostics`, `pls()` and `pcr()` with an
  intercept): the training rows (role `"calibration"` by default, or
  `trainingRows` ids) must be the calibration rows and set every limit;
  the other rows are scored as new samples (a missing reference gives NaN
  in their response columns). Columns as in PATworks: reference,
  prediction, residual, leverage, studentized residual, T², Q, Cook's
  distance (training rows only), each over its limit (T² of a training row
  over the calibration limit, of another row over the new-row limit; Q over
  Jackson–Mudholkar; Cook over 4/N), |studentized| and the archetype:
  `"good-leverage"` (T² above, nothing else), `"spectral-residual"` (Q
  above), `"influential-assay-suspect"` (training rows: Cook above 4/N with
  |studentized| above 2; other rows: |studentized| above 2) or
  `"inlier"`. A PLS with fewer stable components than asked is diagnosed on
  its stable ones (`limits.stableComponents`). A PCR reads T² and Q of its
  PCA part. PLS-DA, `kernelPls()` and `robustPls()` have tables of their own:
  see "Model completions" and "Robust PLS".
- `latentDiagnostics(reference, { test, validation, components,
  confidence })` (`patworks.diagnostics.latentDiagnostics`): Q and T² of
  every row with the first 1, 2, …, A fitted components (no refit), with
  the `confidence` percentile of the reference rows (default the calibration
  rows) as descriptive limits. A count beyond the stable components or with
  a zero score variance is NaN with its reason. With `fittedImputerStep()`
  first, NaN spectra of any cohort are filled by it. A model of several
  responses has one Q and T² for all. A fitted `pw.pca()` has the method
  too, and so have fitted steps that end in one.
- `pw.scoreEllipse(scores, { components, confidence, points, numVertices })`
  (`patworks.outliers.scoreEllipse`): the new-row T² limit of one or two
  score columns (1-based), k(n² − 1)/(n(n − k)) F⁻¹(c; k, n − k), its
  ellipse (or interval) around the scores' mean and covariance, and the
  points beyond it.

Checked: the cases of PATworks' `NativeCooksDistanceTest`,
`SampleDiagnosticsTest` (its NumPy fixture for PLS and PCR, the far-row,
missing-reference and rank-deficient cases), `OutliersTest`'s studentized
closed forms, `ScoreEllipseTest` and `NativeLatentDiagnosticsTest`, with
their tolerances (the largest Cook difference from PATworks' deletion oracle
is 6.5·10⁻¹⁴; the table's values are within 8.4·10⁻¹³ of PATworks' NumPy
fixture, whose test allows 10⁻⁸); and an independent
NumPy/SciPy/scikit-learn/ikpls recomputation on beer (PLS1, PLS with two
responses, PCR, MLR and PCA after SNV, a column standardisation or nothing;
conditional and deletion Cook's distances, the table, the latent paths and
ellipses), which agrees to 7.6·10⁻¹³ of each array's largest value natively
and 8.4·10⁻¹³ in WebAssembly (`tools/check_diagnostics.mjs`; limits 10⁻¹⁰,
10⁻⁹ for the deletion refits in WebAssembly). On beer (40 × 926)
every call is instantaneous except `"refit"`, which fits the preprocessing
and the model once per calibration row (or per `refitRows` id), on the
calling thread and without a progress report: on a glucose-sized study
that takes minutes, so refit a few rows at a time with `refitRows`.

### In the page: the Sample diagnostics card

*Sample diagnostics* (under the plots; closed until you open it) shows
these statistics for the model on screen: the same preprocessing, window,
excluded samples and variables, model and number of components. It fits
`pw.pipeline(<the page's steps>, pw.pls({ components, scale: false }))` (or
`pw.pcr(...)` when the page's model is PCR, whose diagnostics read it as the
PCA of the preprocessed spectra, scaled when the chain scales) on
the calibration rows of the model and calls `fitted.sampleDiagnostics()`
(the calibration rows as `trainingRows`, every other row as a new sample)
and `fitted.diagnostics()` (DModX), at 95 % (`web/sample-diagnostics.js`).
It computes only while it is open, again when the model or blind mode
changes, in a worker of its own (`web/diagnostics-worker.js`), which first
loads the engine with its extras module and says it is ready; where a worker
cannot start, does not load the engine within 20 s or fails to, the card
computes on the page. An answer overtaken by newer settings is dropped; in
the worker, a request overtaken while still running after 1.5 s is stopped
by restarting it (on the page the newest request waits for the running one).
Closing the card stops its worker; another study's numbers are cleared at
once, and numbers of an earlier model are dimmed and cannot be tapped. The page check compares every number with the
same calls made from the API (identical) and T², Q and DModX with the
*Outliers* panel.

- The **influence plot** draws the studentized residual (measured − fitted,
  over its expected spread, as PATworks defines it; the residual plot, the
  bar under the tiles and the Predictions export use predicted − measured,
  the opposite sign) against the leverage of each calibration sample
  of the model; excluded samples are hollow (scored as new samples). The
  horizontal lines are sampleDiagnostics' |studentized| = 2; samples whose
  Cook's distance is above 4/N are red, larger and named (both screening
  lines, not confidence limits). The vertical dashed line is the
  calibration-row T² limit (and, with exclusions, the new-row one)
  expressed as leverage: for these models h = 1/N + T²/(N − 1) exactly, and
  the line is drawn only when every point satisfies that to rounding.
  Tap a point to select the sample in every plot.
- The **table** has one row per sample: the model's calibration rows, then
  excluded and test rows as new samples, with leverage, studentized residual,
  Cook's distance (calibration rows only), T², Q, DModX, the limits each
  exceeds (T² against the calibration-row or the new-row limit) and
  PATworks' triage archetype. Tap a column header (or press Enter on it) to
  sort, again to reverse; values that do not exist sort last. Tap a row to
  select the sample.
- With a calibration sample selected, *Exclude from calibration* (with an
  optional reason) and *Restore* in the card are the page's own exclusion
  and restore: the same checks, curation log and blind-mode entry as under
  *Selected beer*. A reason belongs to the sample it was typed for: it is
  cleared when the selection changes (in the card and under *Selected
  beer*), and is cleared after an exclusion only if that sample is still
  selected; a second tap while a decision is being recorded is refused
  ("Still recording C7's exclusion…"), so one decision gives one log entry.
- **Blind mode**: while the test set is hidden, the test references are not
  even sent to the computation: the study the card hands its worker (or
  computes with on the page) has NaN, a missing reference, for every test
  row, and is sent again when blind mode changes, so the
  test rows' studentized residuals and triage are absent and the card shows
  "hidden"; their leverage, T², Q and DModX need no reference and stay.
  Opening the card logs nothing; after *Lock and show test results* it is
  recomputed with the references, for the model the page has logged.

## Blend monitoring: moving-block SD

`pw.movingBlockSD(scans, options)` ports
`patworks.monitoring.movingBlockSD` (Sekulic et al. 1996): for every block of
`blockSize` scans in time order, each variable's sample SD, one value per
block (`statistic`: `"mean"`, `"pooled"` or `"max"`; `relative` gives % RSD),
and with a `threshold` the end point: the last scan of the first run of
`consecutive` blocks strictly below it. `pw.movingBlockStream(options)` takes
scans one at a time and gives the same blocks and end point.

```js
const run = await pw.movingBlockSD({ X, rows, cols }, { blockSize: 10, threshold: 0.002, consecutive: 3, time, maxGap: 30 });
run.endPoint; // { scan, id, block, time } or null
```

Beyond PATworks, as the handoff's M5 asks: with `time` (one number per
scan) and `maxGap`, a block whose scans are further apart than `maxGap`
somewhere is invalid (value NaN, never below the threshold), so a run of
quiet blocks restarts after an acquisition gap. The hand cases of
PATworks' `MovingBlockSDTest` and the handoff's A1.4 (end point at the fifth
scan; no end point across a 18 s gap with `maxGap: 5`; a threshold equal to a
block's SD does not qualify) are checked in Rust and through the API.

`movingBlockSD` takes the scans as they are. `pw.preprocess(dataset,
steps)` gives a dataset of the same rows through preprocessing steps
(`[pw.snv(), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })]`) on
the axis they keep; row-wise steps (SNV, RNV, the baselines, the
derivatives) treat each spectrum alone, so a scan preprocessed on its own
as it arrives gives the same numbers as in the whole run. Every step is
fitted to the dataset passed in, and to nothing else: MSC takes the mean of
those rows as its reference, the scalers their means and SDs, so MSC of one
row alone returns that row, and the same scan gives different numbers in
different runs. To apply a calibration's fitted preprocessing to new
spectra, use the fitted pipeline (`fitted.predict`, `fitted.diagnostics`),
not `preprocess`. With a step fitted in the extras module (the ten scaler
steps such as `pw.pqn()`, `pw.groupCenterStep()`, `pw.fittedImputerStep()`)
it returns a promise of the dataset, always: `await` it. A model step, a
selector that needs references or anything but a list of steps is refused
(`INVALID_OPTION`), an unknown step is `INVALID_STEP`; the engine's
preprocessor is freed after each call.

## Calibration transfer: DS, PDS, SST

A model calibrated on one instrument (the *primary*) can predict spectra of
a second instrument (the *secondary*) once those are mapped into the
primary's space. The map is learnt from *transfer standards*: a few samples
measured on both instruments, row for row. Ports of
`patworks.adaptation.DirectStandardization`, `PiecewiseDirectStandardization`
and `SpectralSpaceTransform`:

```js
const std1 = cal.select(ids);              // standards on the primary
const std2 = secondaryCal.select(ids);     // the same samples, same order, on the secondary
const transfer = await pw.piecewiseDirectStandardization({ windowLength: 7, numComponents: 2 })
  .fit({ primary: std1, secondary: std2 });
const mapped = await transfer.transform(secondaryTest);   // same ids, roles, references
const predictions = await primaryModel.predict(mapped);   // or transfer.withModel(primaryModel).predict(secondaryTest)
transfer.describe();   // for a recipe: method, every option, the standards' ids (not the map)
// later: await pw.refitTransfer(description, { primary: cal, secondary: secondaryCal })
```

- `pw.directStandardization({ backgroundCorrection: false })`: DS (Wang,
  Veltkamp and Kowalski 1991), one global map, the minimum-norm least-squares
  solution from a thin SVD of the secondary standards (singular values below
  max(n, p)·eps·s₁ dropped); with `backgroundCorrection` both sets are
  centred and the offset goes into a bias. Use it with many standards and
  differences across the whole spectrum.
- `pw.piecewiseDirectStandardization({ windowLength: 25, numComponents: 2,
  scale: false, poolingWindow: 1, backgroundCorrection: true, storage:
  "dense" })`: PDS (same paper), the usual first choice: for each primary
  variable a PLS1 map from the secondary variables within `windowLength` (a
  half-width: 2W + 1 variables, truncated at the ends), with an intercept
  (background correction; PATworks' PLS) or through the origin (PATworks'
  NIPALS `uncenteredPLS1`). `poolingWindow` M > 1 is PATworks' double-window
  PDS: each map is fitted on the window shifted to the M neighbouring
  variables. Windows that support fewer stable components than asked are
  counted in one warning (`transfer.warnings`, `unstableWindows`), as
  PATworks warns once per fit.
- `pw.spectralSpaceTransform({ numComponents: 2, withMean: true, withStd:
  false })`: SST (Du et al. 2011), for few standards: the joint SVD of the
  centred standards [X1, X2] and X2 + (X2 − m2) pinv(P2)(P1 − P2) + m1 − m2
  (`withStd`: each instrument also divided by its population SD per
  variable; a constant variable gets 1 and a warning).

Options use PATworks' names in camelCase (MATLAB's capitalisation works too)
and are checked as PATworks' constructors check them; errors carry
PATworks' identifier in `details.id` (`patworks:adaptation:TooManyComponents`
is `COMPONENTS_UNAVAILABLE`, `SourceSize` is `SHAPE_MISMATCH`). The
standards are paired row for row, as in PATworks; the API refuses an id
that sits in different rows on the two instruments (`PAIRING_MISMATCH`; two
entirely different id schemes are paired by row), a different number of
rows, and standards on two different axes (`AXIS_MISMATCH`: resample first,
see below). `transform` refuses spectra on any other axis. `transfer.map()`
gives the fitted map as a dense matrix, `X T + bias`. A map is limited to
2²⁵ values (256 MiB): `map()` of more than 5792 variables, and PDS whose
local maps or pooled windows would hold more, are refused (`TOO_LARGE`)
before anything is allocated, so the engine never runs out of memory; a
failure of the WebAssembly engine itself is `ENGINE_FAILED` (reload).

**In a recipe** a fitted transfer is its `describe()`: the method, every
option resolved, the number of standards, their ids on each instrument (with
each dataset's name and source digest) and the axis (its values too), but
not the fitted map, which is as large as the axis squared (dense PDS, DS) and is
recomputed from the standards. `pw.refitTransfer(description, { primary,
secondary })` picks the standards from the two datasets by id, in the
recorded order, checks that the data are on the recorded axis, value for
value, and refits; the fit is deterministic, so the map is the same bit for bit (checked).
`pw.transferTemplate(description)` rebuilds the unfitted method.

**Resampling onto a common axis.** `pw.interpolateAxis(dataset, {
commonXAxis, method: "cubic", left: NaN, right: NaN })` ports
`XAxisInterpolator`: MATLAB's not-a-knot `spline` (`"cubic"`), `pchip` or
`interp1` linear; grid points outside the spectrum's axis get `left` /
`right` (NaN by default, a number, or `null` for the spectrum's end value),
nothing is extrapolated. A descending (wavenumber) axis is fine; an input of
`{ X, rows, cols, axis }` may give one axis per row. A dataset with NaN
fills is refused by pipelines, so choose a grid inside both instruments'
ranges or set the fills. In a pipeline it is `pw.interpolateAxisStep()`
([steps that read the axis](#steps-that-read-the-axis)). **`data.resample(axis, { method: "linear" })`**
(PATworks' `SpectralData.resample`; also `"pchip"` and `"spline"`) is the short
way for a dataset: `axis` is a list or another dataset, so
`pw.datasets.stack([first, second.resample(first)])` puts two instruments
together. It gives `interpolateAxis`'s numbers, keeps everything known of the
rows, and refuses a place outside the axis of the data (`AXIS_MISMATCH`,
`patworks:data:Extrapolation`; within 10⁻⁹ of the range it takes the value of
the end), an axis in another unit, and spectra with gaps. Not here: PATworks'
`Extrapolate=true` (nothing was measured there; `left: null, right: null`
above holds the end values), a single new place, and new places in no order.

**Reference helpers.** `pw.subtractReference(dataset, reference)`,
`divideByReference`, `scaleByFactor` and `addOffset` port PATworks' helpers
of the same names: the value is a number, a flat list (one per variable, a
reference spectrum) or nested lists read as a MATLAB matrix (1 × p, n × 1:
one per spectrum, n × p); booleans count as 1 and 0, as MATLAB's logicals
do; `divideByReference` refuses zeros. A plain `{ X, rows, cols }` must
have exactly rows × cols values.

Checked (`cargo test`, `tools/check_transfer.mjs` through the WebAssembly
module): all 29 numeric `adaptation_*` cases of PATworks'
`upstream_reference.json` (DS, PDS dense and band with and without
scaling, SST with and without mean and SD, the interpolators with fills and
per-row axes, the reference helpers) at `ReferenceTest`'s tolerances, worst
difference 3.6·10⁻¹⁴; every numeric hand case of `AdaptationTest`,
`AdvancedTransferTest`, `AxisAndBugFixesTest` and the PLS review's
`NativeReviewContractsTest` with their errors and warnings (the unstable-
window warning's "12 of 12 local PDS windows" on MATLAB's `twister` stream,
redrawn with `RandomState`), worst 1.4·10⁻¹⁴; and an independent NumPy/SciPy
implementation of the papers (`tools/make_transfer_reference.py`) on
synthetic paired instruments (a band shift of 0.4 channel, 15 % broadening,
gain and sloped offset; 15 transfer settings including double-window PDS
and PDS through the origin, worst 2.3·10⁻¹³) and on 24 resampling cases
(SciPy `CubicSpline` and `PchipInterpolator`, `numpy.interp`; 1.4·10⁻¹⁴
relative).

Beer with a simulated second instrument (spectra shifted by 1.5 nm,
broadened by a Gaussian of 1.2 channels, gain 0.97–1.03 along the axis, plus
0.02; re-simulated in the check with `pw.interpolateAxis`), ten calibration
beers as transfer standards, the primary SNV + 4-LV PLS1 model:

| Test beers measured on | RMSEP, % Plato |
| --- | --- |
| the primary instrument | 0.7922 |
| the secondary, as they are | 4.7086 |
| the secondary after DS (background correction) | 0.7474 |
| the secondary after PDS (W = 7, 2 LV) | 0.7485 |
| the secondary after SST (4 components) | 0.3964 |

Predictions agree with the NumPy reference (NIPALS PLS there, IKPLS here) to
7·10⁻¹³ % Plato. SST below the primary RMSEP is chance on 20 test beers, not
a better model. The transfer code adds about 55 kB to the WebAssembly module
(DS, PDS and SST about 45 kB, the interpolators 10 kB).

### In the page: calibration transfer

The *Calibration transfer* card (below *Model checks*, closed until tapped;
its module, `transfer-card.js`, loads then) applies the model on screen to a
second instrument without writing code:

1. **Secondary spectra.** *Open secondary spectra…* reads the formats of
   *Open spectra…* through the same readers and checks (one CSV file, or
   JCAMP-DX, SPC, OPUS or MRSpectra files with one reference table); the
   study on screen does not change. The files are attached to the script
   cell as `files["secondary/<name>"]` (`secondary-2/`, … when a different
   file of that name is already there, so the code never reads the primary's
   `references.csv`), within *Attach files…*'s limits, and the code below
   reads exactly those. The card holds one secondary file at a time: a new
   one (or the example, or another study) replaces the previous one's
   attachments and result. Spectra must be finite where they are used (inside
   the window; everywhere to interpolate). Reference values are optional
   (without them nothing is scored). Their column is compared with the
   model's response: units are compared without spaces or case. When only
   the name differs (`Extract` against `Original extract`), the units are
   written differently (`%Plato`, `% plato`) or one side has no unit, they
   are scored with a warning. When both units are given and differ
   (`Density (g/L)`, `°P`), nothing is scored unless *Score anyway: … are the
   same quantity* is ticked (off by default; it names both columns). The
   transfer and the spectra export work either way, and a warning or that
   choice is written into the result, the code (a comment) and the
   predictions file (`reference_note`). A file none of whose ids is a
   calibration sample of the model (outside its own test rows) is refused:
   standards are paired by id. For beer, *Example: simulated second
   instrument* builds the README's instrument above (1.5 nm shift, Gaussian
   blur SD 1.2 channels, gain 0.97→1.03, +0.02; the calls of
   `docs/SCRIPT_RECIPES.md`) for all 60 beers and sets the standards to
   C1, C5, …, C37. If the secondary file holds the model's points (the
   window), they are used as they are; the same points in the opposite order
   (a wavenumber axis written high to low) have their columns reversed, which
   changes no value, and the card says so. Otherwise the card offers *Interpolate
   the secondary spectra onto the model's axis* (`pw.interpolateAxis`:
   cubic, pchip or linear), never on its own, and says that this changes
   the secondary data. Spectra whose range does not overlap the window are
   refused, and so is a window that reaches beyond them (nothing is
   extrapolated: narrow the window). Different axis units are refused, and
   no interpolation is offered across them.
2. **Transfer standards.** The default is every calibration sample of the
   model (the window's rows without the excluded ones) that the secondary
   file also holds outside its test rows. *Kennard–Stone: k of them* runs
   `pw.selectSamples(cal, { count: k, method: "kennard-stone", included })`
   on the primary spectra of the window as measured, without the model's
   excluded variable ranges (`steps: [pw.selectRange(…)]`) and without
   preprocessing. This is the library's way of picking samples that span the
   data. It takes the extreme samples first and uses no reference value.
   *These ids* takes a typed list: one id per line when there are several
   lines and none holds a comma, semicolon or tab (ids may hold spaces);
   otherwise ids are separated by commas, semicolons, tabs (a row pasted
   from a spreadsheet) or new lines, and a quoted id (`"C1, rerun"`) keeps
   its comma. A refusal lists the ids as read, each quoted. The count is shown as the choice changes.
3. **Method.** DS (`backgroundCorrection`), PDS (`windowLength`,
   `numComponents`, `poolingWindow` for double-window PDS) or SST
   (`numComponents`), with the library's names and defaults. Options and
   standards are checked by the library, and its errors are shown as they
   come (`COMPONENTS_UNAVAILABLE` for SST with 4 components on 3
   standards, `INVALID_OPTION` for an even pooling window).
4. **Results.** *Run the transfer* fits the page's model (preprocessing,
   window, excluded variables, PLS or PCR and its count, as *Reproduce this
   analysis from code* writes it) on the primary's calibration rows, the
   transfer on the standards, and predicts every secondary spectrum before
   and after the transfer. All of this runs in a worker (`transfer-worker.js`),
   so the page stays usable, and *Stop* ends a run at once. The table gives
   RMSEP and bias (`pw.evaluate`) for the page's test set on the primary,
   the secondary as measured, and the secondary after the transfer. The
   scored secondary samples are its test rows with a reference value, or,
   if it has none, every row with one that is not a standard (the card says
   when these are rows the model was fitted on, so not an independent test;
   an excluded sample is not one of them). For beer's simulated instrument the table is the README's above:
   0.7922; 4.7086; 0.7474 (DS with background correction), 0.7485
   (PDS W = 7, 2 components), 0.3964 (SST, 4 components). The card labels
   all of it as transfer on standards and repeats that a transferred RMSEP
   below the primary's on 20 samples is chance, not a better model. A plot
   shows one standard as the primary, the secondary and the transfer
   (dashed) see it.
5. **Code, staleness.** The equivalent `pw.*` code (*Copy code*) makes the
   same calls with the ids resolved. A result is tied to the model, the
   secondary file and the settings it was run with. When any of them
   changes, the result is kept but marked stale and cannot be exported
   until it is run again.
6. **Export.** *Transferred secondary spectra (CSV)* writes every secondary
   spectrum after the transfer, on the model's axis, in the layout
   `pw.datasets.fromCSV` reads (`id`, `role`, a group column if any, the
   reference column, then one column per axis value). Ids that a spreadsheet
   would take for a formula get the leading apostrophe of *Export*.
   *Secondary predictions (CSV)* has `id`, `role`, `standard`, `scored`
   (1 or 0), `measured<unit>`, `predicted_untransferred<unit>`,
   `predicted_transferred<unit>`, `residual_untransferred<unit>` and
   `residual_transferred<unit>` (predicted − measured) and `reference_note`
   (what the secondary's reference column is, when it is not plainly the
   model's response). The file names are
   those of *Export* with `-transfer-<method>-<n>std-spectra` or
   `-predictions`. When the reference values are not scored (another unit,
   not confirmed), the predictions file leaves `measured` and the residuals
   empty; the spectra file always keeps the secondary's own reference column
   under its own name.

**Blind mode.** The worker never receives a test reference or any secondary
reference value. The primary test rows and the secondary spectra are sent
with their references replaced by NaN, and the worker only fits (on the
calibration rows, whose references the fit needs) and predicts. The
standards are calibration samples chosen by id, list or Kennard–Stone on
spectra, so no reference value decides them. RMSEP is computed in the page
only when it may be shown. A secondary row counts as a test row when its
role is test or its id is not a calibration sample of the study. While the
page hides test results, the primary test RMSEP and any secondary RMSEP over
such a row show "hidden (blind)", and are not computed. The same holds for a
result of a model whose own test results are held back in a locked study (see
*Blind mode*), also while another model is on screen. The exports leave
those rows' reference, measured and residual cells empty (predictions stay,
as in the page's predictions file). Once shown (locked, or blind mode
switched off while the log runs), the result is logged as the page logs its
test results: "seen after locking" (or "seen without locking"), with the
model and the transfer in the entry (`Calibration transfer to …, DS
(background correction), 10 standards, RMSEP on 20: <model>`) and a key that
is the model's key followed by `|transfer:` and a digest of the transfer. It
is logged once per transfer after each lock. Such an entry does not make the
page log the same model again; a page from before the card does, which only
adds an entry. The entries use the log's existing kinds, so an older page
keeps them.

**Not saved.** The secondary spectra, the settings and the results are not
written into saved analyses (*Save analysis* is unchanged, so files open as
before in older and newer pages). After a reload, open the secondary file
again and run the transfer. A secondary file is not part of the study's
digest, so a saved analysis could not check that it is the same file, and
adding it would need a new file version.

`patworks.io.FeatureSchema` (it checks that new spectra have the calibration
axis, column order and units, or reorders named columns, and never aligns
axes) is `pw.featureSchema()`, in "Augmentation, multiway PCA, design of
experiments, FeatureSchema" below; the API's fitted pipelines and transfers
already refuse any other axis exactly; `pw.interpolateAxis` is the aligning
step.

## PLS family: bias correction, selection inside the folds, interval PLS

```js
// Slope and bias correction from a few reference samples (another
// instrument, a new raw-material lot): the model is never refitted.
const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const { model, statistics } = await pw.correctBias(fitted, transfer);  // or pw.biasCorrected(fitted, { method: "robust" }).fit(transfer)
statistics.intercept; statistics.slope;  // prediction = intercept + slope * reference
await model.predict(newSpectra);         // (model prediction - intercept) / slope

// Variable selection refitted on every training fold:
const template = pw.pipeline(
  pw.snv(),
  pw.foldPLSSelector({ method: "vip", supportModel: pw.pls({ components: 3 }) }),  // or "sr", "coefficient"; threshold or topK
  pw.pls({ components: 3 }),
);
const cv = await pw.crossValidate(template, cal, { folds: 5 });  // the selection never sees the held-out rows
(await template.fit(cal)).selectors;  // [{ kind, columns, axis, scores }]
// Before a classifier, by what tells the classes apart ("vip" or "sr"):
pw.pipeline(pw.snv(), pw.foldPLSSelector({ topK: 50, supportModel: pw.plsda({ components: 2 }) }), pw.plsda({ components: 3 }));

// Interval PLS (Nørgaard et al. 2000) and combinations of windows:
const lvs = [1, 2, 3, 4, 5, 6, 7, 8];  // the counts to try (PATworks' Components: 8 alone would be 8 LV only)
const ipls = await pw.intervalPLSSearch(cal, { width: 100, components: lvs, steps: [pw.snv()], folds: 5 });
ipls.rmsecv;  // per window, RMSECV with each count in lvs
ipls.bestInterval; ipls.bestComponents; ipls.selected.axis; ipls.bestEstimator;  // a fitted pipeline
const multi = await pw.multiIntervalPLSSearch(cal, { width: 100, components: lvs.slice(0, 6), steps: [pw.snv()], maxIntervals: 3 });
multi.selectedIntervals; multi.subsets;  // strategy "forward" (default), "backward", "exhaustive", "genetic"
await pw.intervalPLSSearch(cal, { width: 100, components: lvs, splits: await pw.makeSplits(cal, { numFolds: 5, numRepeats: 5 }) });  // any design
pw.intervalPLSSelector({ width: 100, strategy: "forward" });  // the same search as a pipeline step
pw.intervalSteps(cal, { width: [100, 300] });  // one selectFeatures step per window
```

These port `patworks.regression.BiasCorrectedRegressor` and `correctBias`,
`patworks.featureSelection.FoldPLSSelector` and `IntervalPLSSelector`, and
`patworks.modelSelection.intervalPLSSearch`, `multiIntervalPLSSearch` and
`intervalSteps`, with PATworks' options (camelCase), defaults and rules.
`components` is PATworks' `Components`: the list of counts to try (default
`[1, 2, 3, 4, 5]`), and a single number is that count alone, as in PATworks
(unlike `pls()`, whose `components` is the model's count, and
`crossValidate`, which reports 1..that count):

- **Bias correction** fits, per response, the line `prediction = intercept +
  slope * reference` on the reference rows (least squares on the centred
  reference, or Tukey's bisquare reweighting with `method: "robust"`, which
  resists a wrong reference value), a bias only with `useSlope: false` or
  when the references are all equal, and refuses a zero slope
  (`DEGENERATE_SLOPE`). `fit(dataset, { input: "predictions", predictions })`
  takes the model's predictions instead of predicting the spectra. The
  statistics' `calibrationRMSEAfter` is optimistic: the correction saw those
  rows. It wraps any fitted pipeline (PLS, PCR, MLR, selectors) or another
  correction.
- **FoldPLSSelector** fits a fresh supporting PLS model (default two latent
  variables, unscaled, as `patworks.regression.PLS()`) on the rows it is
  fitted on, scores every variable (VIP; selectivity ratio after centring;
  or `|b_j| sd(x_j) / sd(y)`) and keeps those strictly above `threshold`
  (default 1 for VIP; `"sr"` and `"coefficient"` need a threshold or
  `topK`) or the `topK` best (scores within 10⁻¹⁰ of the largest are ties and
  keep column order). With `supportModel: pw.plsda({ components })` it stands
  before a classifier of any kind and learns the class labels: the scores are
  those of all classes together, the numbers of `vip()` and
  `selectivityRatio()` of that model, and `"coefficient"` is refused, as in
  PATworks. **IntervalPLSSelector** runs the interval search
  below with venetian inner folds on its own rows. As pipeline steps both are
  refitted on every training fold of `crossValidate`, after the steps before
  them; `fitted.selectors` says what they kept. Since each fold selects its
  own variables, the component count is checked in each fold, as PATworks'
  `crossValidate` does (it fits the folds only); the cross-validation's
  `rmsec` comes from a refit on all rows and is NaN for counts that
  refit cannot fit (a selection narrower on all rows than in the folds).
- **intervalPLSSearch** cuts the spectrum into windows of `width` variables
  every `step` (the last can be shorter) or the inclusive axis ranges
  `physicalIntervals: [[low, high], ...]` (the dataset's axis needs a unit),
  adds `mandatoryFeatures` to and removes `excludedFeatures` from every
  window (0-based columns or a mask), fits the preprocessing (`steps`, or
  several recipes in `preprocessingCandidates`) on the full spectrum inside
  every training fold before cutting the window (so a derivative sees the
  neighbouring variables). A recipe takes every step that keeps all the
  variables: the orthogonal filters (which learn from the training rows'
  references), baselines and smoothers, `groupCenterStep` and grouped GLSW
  (on `dataset.groups`) too; one that cuts or selects gives windows of
  other variables and is refused, as in PATworks
  (`IntervalPreprocessingWidth`). Then it per fold fits one PLS model with the largest
  feasible count, reading the smaller ones from its coefficient path. A count
  above min(training rows, window width) fails for that window only (the
  results say why; `errorAction: "error"` raises instead). The score is the
  pooled RMSECV (`scoring`: any regression metric, `aggregation:
  "mean-fold"`, `weights` of the rows); the first window, recipe and count in that order with a
  strictly better score wins, and the winner is refitted on all rows as a
  pipeline (`recipe > selectFeatures > pls`). **multiIntervalPLSSearch**
  combines windows: forward (the best `minIntervals` windows, then one more at
  a time while the score improves by more than `improvementTolerance`,
  10⁻¹²), backward (all windows, one fewer at a time down to `minIntervals`)
  or exhaustive, within `maxCandidates` (200) combinations; within the
  tolerance fewer windows win. `strategy: "genetic"` is for more windows than all
  combinations can be tried of: `numGenerations` (8) of `populationSize` (12)
  combinations, the first drawn, the later ones put together of two from the
  better half of all so far, each window flipped with `mutationProbability`
  (1 / windows). `searchSeed` (2300) gives the same search every time; it is
  PATworks' `Seed`, as `seed` deals the folds here, and is refused with folds that draw nothing. The best score of a search is optimistic after
  choosing among many windows. Both take the folds of `crossValidate`,
  `foldIds` (numbers, which come back as given, or names) or `splits`, any
  design, with the results that `gridSearch` gives for one: every held-out
  appearance of a row counts. `groups` refuses folds and splits that cut a
  group. The rows of every split, fitted by a recipe that learns from them, are
  kept for all windows, so a list for which they exceed 2²⁴ values (128 MiB) is
  refused (`BUDGET_EXCEEDED`). To score by a function, give `gridSearch` the
  steps of `intervalSteps`.

On beer (40 calibration rows, five venetian folds, SNV, windows of 100
variables, 1–8 LV) the best single window is 800–998 nm with 8 LV, RMSECV
0.194 % Plato; forward combination picks windows 2–4 (800–1398 nm, 5 LV,
0.185). Among the ranges 1100–1328, 1330–1600, 1600–2250 and 400–1098 nm,
1100–1328 wins (6 LV, 0.155), the iPLS paper's interval.

Checked: the cases of PATworks' MATLAB tests (`CalibrationTransferDiagnosticsTest`,
`FoldPLSSelectorTest`, `IntervalSelectionExpansionTest`,
`MultiIntervalSearchTest` and others: selections, scores within their
tolerances, error identifiers), and an independent NumPy implementation
written from the papers and the `.m` semantics (NIPALS PLS, the searches,
the bisquare fit) on beer: raw, SNV, MSC refitted per fold, autoscaled, R²
and mean-fold scoring, overlapping windows, axis ranges, every strategy, and
both selectors inside cross-validated pipelines. Every window, count and
combination agrees to 2.7·10⁻¹² (limit 10⁻¹⁰), the bias fits to 3·10⁻¹⁵, and
every selection is identical, natively (`tests/plsfam_reference.rs`) and
through the module and the API (`tools/check_plsfam.mjs`). On lists of splits
(repeats, hold-outs, time windows, own lists), with weights and names of folds:
the cases of `IntervalImputedAggregationTest`, a NumPy calculation (limit
10⁻¹¹), and `gridSearch` over `intervalSteps` (10⁻¹²), in
`tools/check_searches.mjs`. There too the genetic search: every combination it
tries, in order, as in the `.m` file written out in NumPy on the same stream (12
runs, seven seeds). Of 298 combinations of up to 3 of 12 windows it tries 96, and
six of the seven seeds find the best; the seventh is 0.6 % above it.

Cost: a search costs one PLS fit per window (or combination), recipe and
fold, on training rows × window width; row-wise preprocessing (SNV,
derivatives) is applied once to all rows, which gives the same numbers as
PATworks' per-fold fit, and a recipe that learns from the data (MSC,
scaling) is fitted once per training fold and its rows reused by every
window. At the glucose study's shape (786 × 2729, five folds, 1–10 LV, 39
windows of 70) a single-window search takes about 0.4–1 s in WebAssembly
under Node on the build VM (SNV; MSC per fold 0.5–1.7 s), forward
combination up to three windows 1.4–5 s; a backward search over 20 windows
fits about a thousand near-full-spectrum models and takes about 40 s.

## Variable selection: CARS, MCUVE, SPA

```js
// On their own: the variables kept, a score per variable and the path.
const cars = await pw.carsSelect(cal);  // 50 rounds, 2 LV, 5-fold inner CV, seed 2300
cars.selected.columns; cars.selected.axis; cars.bestIteration;
cars.path;    // [{ iteration, edfTarget, numEligible, numSelected, componentsUsed, columns, rmsecv }]
cars.scores;  // per variable: rounds survived (the path is nested)
const uve = await pw.mcuveSelect(cal, { topK: 40, numResamples: 100 });  // or threshold (default 1)
uve.scores; uve.coefficientMean; uve.coefficientSD; uve.path;  // path: variables ranked by score
const spa = await pw.spaSelect(cal, { numVariables: 8 });  // responses not used
spa.projectionOrder; spa.residualNorms; spa.path;

// As pipeline steps, refitted on every training fold:
const template = pw.pipeline(pw.snv(), pw.carsSelector({ numIterations: 50 }), pw.pls({ components: 2 }));
const cv = await pw.crossValidate(template, cal, { folds: 5 });  // CARS never sees the held-out rows
(await template.fit(cal)).selectors;  // [{ kind, columns, axis, inputColumns, path, bestIteration, scores, ... }]
pw.mcuveSelector({ topK: 40, groupField: "group" });  // draw whole groups (dataset.groups)
pw.spaSelector({ numVariables: 10, startIndex: 0 });

// Tuned by gridSearch (each candidate refits its selector in every fold); also nestedValidate, permutationTest:
const grid = await pw.gridSearch((p) => pw.pipeline(pw.snv(), pw.carsSelector({ stopIteration: p.k }), pw.pls({ components: 2 })), { k: [10, 20, 30, 40] }, cal, { folds: 5 });
```

These port `patworks.featureSelection.CARSSelector`, `MCUVESelector` and
`SPASelector` with PATworks' options (camelCase), defaults, checks and
error identifiers (`patworks:featureSelection:CARSSchedule`, `CARSDraw`,
`MonteCarloRank`, `MonteCarloEmpty`, `ProjectionRank`, ...; typed codes
`INVALID_OPTION`, `NO_GROUPS`, `SELECTION_FAILED`, `NON_FINITE` on their
own, `INVALID_STEP` / `CV_FAILED` inside a pipeline). Indices are 0-based
(`startIndex: 0` is PATworks' `StartIndex=1`). MC-UVE takes
[several responses](#several-responses) together, CARS one, as in PATworks.

- **CARS** (Li, Liang, Xu & Cao 2009): each of `numIterations` rounds (50)
  draws `round(units × sampleFraction)` units (0.8) without replacement, fits
  a centred PLS model with min(`numComponents` (2), rows − 1, varying
  columns) LVs on the surviving variables, keeps the
  round(p (2/p)^((k−1)/(N−1))) largest |coefficients| and draws p variables
  with replacement in proportion to them (the variables hit survive).
  Without `stopIteration` every round's subset is scored by venetian RMSECV
  over units (`numFolds`, 5; the lowest over 1..numComponents LVs) and the
  first round with the lowest RMSECV is kept; a late round with no usable
  draw ends the schedule early. `stopIteration: k` returns round k without the
  inner CV (tune it with `gridSearch`, each candidate refitting CARS in
  every fold). One response.
- **MC-UVE** (Cai, Li & Shao 2008): `numResamples` (100) PLS models
  (`numComponents` 2, `scale` false) on random subsets of
  min(units − 1, max(1, round(units × sampleFraction))) units (0.75);
  coefficients of variables constant in a subset are 0; the score is
  |mean| / sample SD (0 when both are 0, Infinity for a nonzero coefficient
  that never varies). Keeps the `topK` best or those strictly above
  `threshold` (1), never a constant variable; ties within 10⁻¹⁰ keep column
  order (PATworks' `scoreSupportMask`). No artificial noise variables (as
  Cai et al.; Centner et al. add them).
- **SPA** (Araujo et al. 2001): one chain on the centred spectra from
  `startIndex` (default the largest norm), adding the variable with the
  largest norm after projecting out the chosen ones; at most min(rows − 1,
  variables), and a chain that runs out of numerical rank is refused. The
  paper runs a chain from every start and validates K; tune `numVariables`
  and `startIndex` with a grid.
- **Groups.** `groupField` (CARS, MC-UVE) names the dataset's groups
  (`dataset.groupName`, "group" by default) or another column of the dataset:
  whole groups are drawn, and CARS puts each group in one inner fold. The
  steps of one pipeline share one column of groups; two are refused, and
  `withGroups()` makes one the dataset's. Inside `crossValidate` each fold's
  selector sees the groups of its training rows.
- **Where selector steps run.** In `pls()`, `pcr()` and `mlr()` pipelines
  (fit, predict, `crossValidate`, `gridSearch`, `nestedValidate`,
  `permutationTest`), and in the pipelines that refit every step per fold
  (`simca()`, `knn()`, `discriminantAnalysis()`, `knnRegression()`,
  `cls()`, `pacls()`, and `plsda()`). Before a classifier those that run are
  `spaSelector` and `foldPLSSelector` with a `plsda()` as its `supportModel`,
  which learns the class labels, in `plsdaPathSearch` and `screenPLSDA` too. Where the others have no
  numeric response to learn from they are refused with `UNSUPPORTED_PIPELINE`, naming the step and where, when the
  pipeline or call is built: in `plsda()` pipelines,
  `plsdaPathSearch` and `screenPLSDA` (as in the other classifiers'
  pipelines, whose steps PATworks fits on the class labels, which they
  refuse; `spaSelector` learns no response and is refitted in every fold)
  and all but `spaSelector` in `batchMonitor`'s `preprocessing`, which has no
  reference values. The deletion refit
  (`regressionInfluence` / `cooksDistance` with `method: "refit"`) selects
  again without each row, all but `foldPLSSelector`, which it takes in a
  branch only, as PATworks. `preprocess()` refuses them
  (`INVALID_OPTION`; for SPA, use `spaSelect`), and `selectSamples` refuses
  all but `spaSelector`, which learns no references. To use a selection
  there, select first (`carsSelect`, `mcuveSelect`, `spaSelect`, or a
  fitted regression pipeline's `selectors`) and keep the columns with
  `selectFeatures`.

**Random draws.** Both randomised selectors draw from a private
`RandStream('mt19937ar', 'Seed', seed)`, as PATworks, and make PATworks'
calls in PATworks' order: per round or subset `randperm(stream, units, k)`,
then (CARS) `rand(stream, p, 1)`. The generator and `rand` are MATLAB's bit
for bit (the stream of `permutationTest`; `rng default; rand` and `rng(1);
rand` reproduce MATLAB's published values). `randperm(stream, n, k)` is
not, for any k, k = n included (MathWorks: `randperm(n, n)` is not
`randperm(n)`, so `sampleFraction: 1`, which draws every unit, still
leaves the stream elsewhere than MATLAB's for the wavelength draws): MATLAB
uses an undocumented algorithm for it, and its published outputs (after
`rng default`, `r1 = randperm(8, 4)` = `6 4 7 3`, then `r2 = randperm(8,
4)` = `8 7 5 4` on the same stream) fit none of the Fisher–Yates, Floyd,
pool or rejection variants tried on the 53-bit or 32-bit draws. The port
takes the first k of `randperm(stream, n)` (the order of n sorted draws,
which reproduces MATLAB's published `randperm(n)`). So, for a seed: the
**distributions** of the draws match PATworks' (a uniformly random set of
k units; wavelengths by the same inverse-CDF bins), but **not the draws
themselves** (another subset, and n draws used per round where MATLAB's
count is unknown), so the selected variables differ from PATworks' for the
same seed. Every step after a draw
is PATworks' computation, and the same seed gives the same result in the
port. PATworks' tests pin no seeded draw by value (its problems are
`randn` data, and its first-round test compares MATLAB's `randperm` with
itself); the port's draws are pinned by the NumPy reference below.

Checked: an independent NumPy implementation (`tools/make_selectors_reference.py`:
NIPALS PLS, histogram-binned draws, an explicit-QR SPA) driven by the same
stream (NumPy's `RandomState(seed)`, which seeds by `init_genrand` and
draws `genrand_res53`, as MATLAB's mt19937ar with seed 0 read as 5489;
checked there against MATLAB's published `rand` values and Python's own
`random` module set to the same state) on beer (three CARS settings, two
MC-UVE, three SPA chains up to 39 variables) and two generated problems
(grouped, a zero column): every row drawn, every round's subset, the chosen
round and every selection identical; RMSECV within 1.3·10⁻¹⁴ (limit
10⁻¹⁰), MC-UVE moments and scores within 5·10⁻¹⁵ of the largest magnitude
(limit 10⁻⁹), SPA residual norms within 6·10⁻¹⁶ (limit 10⁻¹²). And the
cases of PATworks' tests (`CARSSelectorTest`, `MonteCarloUVESelectorTest`,
`AxisAndBugFixesTest`, `FastPLS1IntegrationTest`, `CoreRefactorParityTest`,
`Release013SelectionTest`), on regenerated data where they use `randn`: the
first CARS round against an independent re-derivation from the stream,
nested paths and schedule end points, whole groups per draw, the inner
RMSECV against crossValidate of the chosen subset (10⁻¹⁰), recovery of
both signal columns for 10 of 10 seeds (≥ 8 required), MC-UVE moments equal
to per-subset PLS fits (10⁻¹²), ties, strict cut-offs, the SPA chain
`[3 2]`, every error identifier, and both randomised selectors refitted in
every fold of crossValidate (predictions equal to per-fold refits by hand),
gridSearch over `stopIteration`, `numVariables` / `startIndex` and a grouped
MC-UVE `topK` (each candidate's score equal to its crossValidate within
10⁻¹⁴, the same predictions scored in another summation order; the best
candidate's predictions bit for bit), permutationTest with CARS and with
grouped MC-UVE (observed and null statistics equal to crossValidate of each
shuffle) and nestedValidate around a SPA grid, the small cases that pin the
CARS rank cap min(A, rows − 1, columns), the MC-UVE draw cap units − 1 and
the Infinity score of a coefficient that never varies, the MATLAB validator
identifiers of every option,
natively (`tests/selectors_reference.rs`, including MC-UVE with three
responses, which the API's one-response datasets cannot reach) and through
the module and the API (`tools/check_selectors.mjs`). Two rules no result can
pin: CARS's inner fold count min(NumFolds, units) (with fewer units than
`numFolds`, `unit mod numFolds` gives the same folds plus empty ones, which
add nothing; a unit test pins the rule), and SPA's refresh of its tracked
norms when they drift by more than 10⁻⁶ of a column's norm (unreachable in
practice: the tracked norms lose about sqrt(K eps), some 10⁻⁸, after K
steps; a test forces the refresh at every step and gets the same chain).

Cost (WebAssembly under Node on the build VM). Beer (40 × 926): CARS with
the defaults 0.01–0.05 s, MC-UVE 0.03 s, SPA 20 variables < 0.01 s. At the
glucose study's shape (786 × 2729): CARS defaults (50 rounds, 2 LV, inner
five-fold CV of every round) about 0.7 s; 100 rounds with 10 LV about
2.3 s; MC-UVE defaults (100 subsets of 590 rows, 2 LV) about 2 s, with
10 LV about 4.5 s, and 500 subsets with 10 LV about 26 s (linear in
subsets); SPA 20 variables 0.1 s, 100 variables 0.4 s. In crossValidate the
selector is refitted in every fold: CARS defaults + PLS in five folds about
3 s. PATworks shares fold Gram matrices between CARS rounds and solves
MC-UVE subsets in one batched PLS1 run when its cost model predicts a win
(equal to the per-fit results to about 10⁻¹²); the port refits each.
## Mixture analysis: CLS, PACLS, MCR

```js
// Classical least squares: X = C S + E. Calibrate the pure spectra from known
// concentrations (one column per component), or fix a library.
const cls = await pw.fitCLS(mixtures, concentrations, { algorithm: "cnnls" });  // a dataset or matrix; rows x components
const fixed = await pw.fitCLS(mixtures, null, { pureSpectra: library });       // library: components x variables
const out = await cls.predict(newMixtures);   // { concentrations, reconstruction, residuals, qResiduals, scale, selected }
await cls.diagnostics(newMixtures, knownConcentrations);  // + concentrationResiduals, metrics (RMSE, R2, SEP, ... per component)
await cls.score(newMixtures, knownConcentrations);        // mean R² over components
// Calibration-free fractions (IOT): nonnegative, summing to one; estimateScale also fits a pathlength factor.
await pw.fitCLS(library, null, { algorithm: "iot", pureSpectra: library, estimateScale: true });

// Prediction-augmented CLS: interferent or drift shapes get their own coefficients.
const pacls = await pw.fitPACLS(cal, C, { augmentation: [waterSpectrum], numResidualComponents: 2 });
(await pacls.predict(test, { augmentation: [newDrift] })).augmentationScores;
pacls.residualShapes; pacls.augmentationSpectra; pacls.residualSingularValues;  // residualSingularValuesComplete: all, or the leading r (large residuals)

// In a pipeline: a fixed library reports one component, or a spectrum is
// estimated for each response of the dataset, one or several.
pw.pipeline(pw.snv(), pw.cls({ pureSpectra: library, component: 1 }));
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pacls({ numResidualComponents: 4 })), cal, { folds: 5 });

// Multivariate curve resolution (MCR-ALS):
const run = await pw.mcr(spectra, { numComponents: 3, closure: true, numStarts: 5, seed: 1 });
run.spectra; run.concentrations; run.residuals; run.lackOfFit;   // percent
run.objectiveHistory; run.numIterations; run.terminationReason; run.startObjectives; run.selectedStart;
await run.predict(newSpectra);   // concentrations with the resolved spectra fixed
```

These port `patworks.regression.CLS`, `patworks.regression.PACLS` and
`patworks.decomposition.MCR` with their solver `mixtureBlock` (Lawson–Hanson
active-set NNLS in Bro and De Jong's cross-product form, fixed entries, and a
closure sum by the null-space method) and `mixtureStepwise`, with PATworks'
options (camelCase, MATLAB's capitalisation also accepted), defaults,
validation and error identifiers (typed codes such as `ILL_CONDITIONED`,
`INFEASIBLE`, `INVALID_CALIBRATION`, with the id in `details.id`). Matrices
are `{ X, rows, cols }` (row-major) or arrays of rows; results use
`{ X, rows, cols }`. All three run in the extras module.

- **CLS** `algorithm`: `"cnnls"` (default; nonnegative concentrations),
  `"ls"`, `"snnls"` (nonnegative estimated spectra), `"nnls"` (both),
  `"stepwise"` and `"stepwisennls"` (per spectrum, forward selection of library
  components by a nested F test at `stepwiseConfidence`, 0.95), `"iot"`
  (fractions that are nonnegative and sum to one; with `pureSpectra` the
  calibration-free variant, fitted on blends of known composition the
  minimum-calibration one). `nonnegativeComponents` chooses which
  concentrations are bounded; `estimateScale` (IOT only) fits one factor per
  spectrum and returns `b / sum(b)`; IOT refuses libraries whose
  closure-augmented singular-value ratio is below `conditionTolerance` (1e-10).
  Without `pureSpectra`, a dataset's reference values are the one component's
  concentrations when `C` is left out.
- **PACLS** fits `x = [c a] [K; A]` by least squares through the SVD of the
  augmented library, `K` the pure spectra (`C \ X`, or `pureSpectra`), `A`
  the `augmentation` shapes (reduced to their leading right singular vectors
  with `numAugmentationComponents`) and `numResidualComponents` leading right
  singular vectors of the calibration residuals (`X − C K`, outside the span of
  the supplied shapes; without concentrations, `X` outside the span of `[K;
  A]`, which changes only the scores: PATworks' warning
  `ResidualShapesNoEffect` is in `warnings`). `predict(X, { augmentation })`
  adds shapes for that call. An augmented library whose singular-value ratio
  is at most `conditionTolerance` (1e-8) is refused.
- **Pipelines.** `cls()` and
  `pacls()` end a pipeline in two forms: with `pureSpectra` (in the space of
  the preprocessed spectra) the library is fixed, the reference values are
  not used to fit (PATworks' `usesResponses` false), and `component`
  (0-based) is the prediction; without it a spectrum is estimated for each
  response of the dataset from its reference values, and all are predicted
  ([several responses](#several-responses)). Of one response that is
  one-component CLS, or, with
  `numResidualComponents`, PACLS whose residual shapes model everything else.
  `crossValidate` refits the whole pipeline on every training fold;
  `fitted.concentrations(dataset)` gives every component.
  `gridSearch`, `permutationTest` of a template, `nestedValidate` and
  `correctBias` / `biasCorrected` take `cls()` and `pacls()` pipelines, each
  refitted on every training fold as their `crossValidate` refits them (the
  scores equal `crossValidate`'s RMSE); `diagnostics()`, `vip()` and the
  influence measures take PLS, PCR or MLR pipelines only.
- **MCR** factors `X = C S + E` by alternating least squares: `C` from `S`
  under `concentrationNonnegative` (true; or one per component) and
  `closure` (rows sum to `closureTotal`), then `S` from `C` under
  `spectrumNonnegative` and `knownSpectra` (up to `numComponents` rows; null or
  NaN entries free), until the relative improvement of the fit is at most
  `tolerance` (1e-8) or `maxIterations` (200); an iteration that would raise
  the fit is rejected. Starts: `initialSpectra`, else `rand` of MATLAB's
  `mt19937ar` stream seeded with `seed + start` (the same numbers as
  PATworks), shifted by −0.5 for signed spectra and scaled to the data; the
  best of `numStarts` by the normalised fit is kept. No centring. The result
  holds the final `concentrations` and `spectra`, `reconstruction`,
  `residuals` and `qResiduals` of that fit, `lackOfFit` (100 ‖E‖/‖X‖) and
  `varianceExplained`, the objective after the start and every accepted
  iteration (absolute and normalised), and every start's objective. The
  solution is unique only up to each component's scale and, without enough
  constraints, rotation; the component order follows the start.

Checked against two references, natively (`tests/mixture_patworks.rs`,
`tests/mixture_reference.rs`) and through the module and the API
(`tools/check_mixture.mjs`):

- PATworks' own test cases (81, from `NativeMixturesTest`,
  `MixtureCalibrationFreeTest`, `IterativeOptimizationTest`,
  `NativeNumericalStressTest`, `NativeModelIntegrationTest` and
  `CoreReviewFixesTest`; `tools/extract_mixture_fixtures.py`): the
  pseudoinverse and closed-form IOT solutions, exhaustive support searches
  (NNLS, partially bounded, simplex), KKT conditions, unit invariance from
  10⁻¹² to 10¹², stepwise selections, pathlength bias and `estimateScale`,
  interferent removal and residual shapes, fold-local spectra, MCR with known
  and partly known spectra, closure and signed components, error
  identifiers and warnings, all at the tests' tolerances (down to 10⁻²³ for
  tiny concentrations). PATworks ships no numbers for these classes; where a
  test draws `randn`, which cannot be reproduced without MATLAB, NumPy noise
  of the same size is used (every such assertion is a closed form or a
  property that holds for any draw), and `rand` draws are MATLAB's stream.
- An independent NumPy/SciPy implementation from the definitions
  (`tools/make_mixture_reference.py`: SciPy's `nnls` and `bvls`, support
  enumeration for closure, `pinv`, F-test stepwise selection, PACLS from the
  augmented pseudoinverse, MCR-ALS with PATworks' start and stopping rules)
  on synthetic three-component data with interferent and drift: CLS and PACLS
  agree to 7.8·10⁻¹⁴ (limit 10⁻¹¹), the span of the residual shapes too,
  including stepwise rows whose F statistic lies 3 % either side of the 0.95
  critical value (the default confidence), IOT on a nearly dependent library
  (cond(A N) about 4·10⁴) and `predictionMetrics` (RMSE, MAE, Bias, SEP, Syx,
  R², slope, intercept) from its definitions; nine MCR runs (nonnegative,
  closure, `closureTotal` 2.5, partly known spectra, signed components,
  random starts with and without signed spectra, seed 0, every default) take
  the same number of iterations, end for the same reason (`converged` too),
  keep the same start and agree in spectra, concentrations, `C S`, every
  objective of both histories and every start's objectives, absolute and
  normalised, to 9.7·10⁻¹³ relative (limit 10⁻⁹). MCR.m's rule for a rising
  objective (converged within `tolerance`, else rejected) acts only at the
  round-off floor, where implementations differ; three runs that end on a
  rise check it with the tolerance set to twice and half the rise they
  measured, and Rust unit tests check the rule itself.

On beer (SNV, 5 venetian folds) one-analyte PACLS with 4 residual shapes
reaches RMSECV 1.34 and test RMSEP 0.756 % Plato (one-component CLS: 2.50);
cross-validation takes about 30 ms, MCR with three components 200 iterations
about 150 ms (closure, three starts: 0.5–1.5 s). At the glucose study's shape
(786 × 2729) 50 MCR iterations take about 2.5 s in WebAssembly under Node on
the build VM.

PACLS's cost is CLS's (a fit at glucose size takes about 0.3–0.7 s) plus,
with `numResidualComponents` r, the leading r singular vectors of the n × p
calibration residuals. Where the residuals' singular values have a gap after
the r-th, those come from PCA's leading-triplet routes (synthetic 786 × 2729,
r = 2: 0.8 s per fit, where the full SVD took 39 s); without such a gap the
route falls back to the exact SVD, which at that size takes 5–40 s per fit,
and a pipeline refits it in every training fold of `crossValidate`.
## Orthogonal filters: OSC, OPLS, EPO, GLSW, DO

```js
// Filters learned from the reference values, of one response or several: pipeline steps,
// refitted on the training rows of every fold by crossValidate (with those rows' references only).
const osc = pw.pipeline(pw.osc({ numComponents: 1 }), pw.pls({ components: 4 }));  // method: "wold" (default), "sjoblom", "fearn"
await pw.crossValidate(osc, cal, { folds: 5 });
pw.oplsFilter({ numComponents: 2 });           // OPLS orthogonal filter (Trygg and Wold 2002)
pw.directOrthogonalization({ numComponents: 1 });

// Filters learned from measured nuisance spectra, given with the step:
// the same samples at several temperatures (or instruments, replicate scans).
pw.epo({ numComponents: 2, xExternal: temperatureSeries, externalSampleIDs: sampleOfEachRow });
pw.glsw({ alpha: 0.02, mode: "grouped", xExternal: temperatureSeries, externalSampleIDs: sampleOfEachRow });
pw.glsw({ mode: "paired", xExternal: onSecondInstrument, xReference: onFirstInstrument, applyMean: true });
pw.glsw({ mode: "grouped" });                  // within dataset.groups of the rows it is fitted on
pw.step("OSC", { NumComponents: 1, Method: "fearn" });  // PATworks' names work too

const fitted = await pw.pipeline(pw.epo({ xExternal, externalSampleIDs }), pw.pls({ components: 4 })).fit(cal);
fitted.filters;   // [{ kind, columns, axis, numRemoved, retainedVarianceRatio, numIterations, weights, loadings, eigenvalues, attenuations, offset, warnings }]
fitted.warnings;  // the filters' warnings (Convergence, SingletonGroups) with PATworks' ids
```

These port `patworks.preprocessing.OSC`, `OPLSFilter`,
`DirectOrthogonalization`, `EPO` and `GLSW` with PATworks' options
(camelCase, or PATworks' capitalisation), defaults, validation and error
identifiers (in `error.details.id`; `TooManyComponents` and
`NoVariationLeft` are `COMPONENTS_UNAVAILABLE`, a nuisance block of the
wrong shape `SHAPE_MISMATCH`, an invalid option, a missing `xReference`
or group `INVALID_OPTION`, the numerical failures such as `ZeroNorm`
`INVALID_STEP`; fit, `crossValidate` and `describe()` give a filter's error
the same code). The errors of the other steps are as before (`INVALID_STEP`,
no details). They run in the extras module.

- **OSC** removes `numComponents` (2) components of the centred spectra
  that are (nearly) orthogonal to the references. `"wold"` follows Wold et
  al. (1998) as PATworks does: from the first principal component score,
  t* = t orthogonalised to y, w from the generalised inverse of X
  (singular values above max(max(n, p) eps, 10⁻¹²) s₁), t = X w until the
  score changes by less than `tolerance` (10⁻⁶, `maxIterations` 500); new
  spectra lose the same t = x w, so `transform` repeats the fit's
  correction, and with more variables than samples it stops after two
  passes at the y-orthogonalised first score. `"sjoblom"` keeps Sjöblom et
  al. (1998) as published (its component is not orthogonal to y);
  `"fearn"` (Fearn 2000) takes the leading right singular vectors of X with
  its part along X'Y removed. A component that has not converged warns
  `patworks:preprocessing:Convergence`.
- **OPLSFilter** finds one orthogonal component at a time (predictive weight
  from X'Y, orthogonal weight from the loading minus its part along it) and
  removes it; at most min(n − 1, p) components.
- **DirectOrthogonalization** (Andersson 1999) removes the leading principal
  directions of the centred spectra after their least-squares fit on the
  references, with the scores of the spectra themselves.
- **EPO** (Roger et al. 2003) projects the main directions of `xExternal`
  out of every spectrum, about the mean of the rows it is fitted on: with
  `externalSampleIDs`, each sample's deviations from its own mean (samples
  of one row dropped; when every sample has one row it warns
  `SingletonGroups` and removes nothing), otherwise the centred block; at
  most the directions the block supports (singular values above
  max(size) eps(s₁)). Without `xExternal` it removes nothing, as in
  PATworks.
- **GLSW** (Martens et al. 2003, the PLS_Toolbox form PATworks documents)
  shrinks each spectrum along the main directions of a nuisance covariance
  by 1/√(1 + d/α²): `mode` `"single"` (the covariance of `xExternal`, or of
  the fitted rows), `"paired"` (of `xExternal − xReference` row by row;
  `applyMean` also subtracts the mean difference), `"grouped"` (the plain
  average of the group covariances, of `xExternal` by `externalSampleIDs`
  or of the fitted rows by `dataset.groups`); `normalization`
  `"relative"` (variances over the largest) or `"covariance"`; `center`;
  `numComponents` (all; `Infinity` is all). It is not centred: it scales x
  itself.

**Nothing from the held-out rows reaches a fit.** OSC, OPLS and DO see
only the training rows' spectra and references in each fold; GLSW grouped
on `dataset.groups` sees only the training rows' groups. The nuisance
spectra of EPO and GLSW are options of the step, never rows of the
dataset: they reach every fold whole (as PATworks keeps
`Metadata.XExternal` whole in `crossValidate`), so they must not be the
spectra being validated. A dataset given as `xExternal` or `xReference`
must be on the axis of the data the pipeline is fitted on (`AXIS_MISMATCH`
otherwise). The matrices reach the engine as numbers beside the steps'
JSON, so a block costs about its own size in the engine while a fit runs.
Their values must be numbers and finite (`INVALID_OPTION` otherwise: null,
text and booleans are refused, not converted; PATworks' `mustBeNumeric`,
`mustBeFinite`), and a -0 among them is held as 0 (`JSON.stringify` writes
-0 as 0, so the digest holds for the values read back; the results are
the same). `describe()` keeps the step's matrix itself (an object with `rows`,
`cols`, `axis` and a 64-bit non-cryptographic `digest` of the values; its
`values()` gives a copy), so a recipe in memory costs nothing more; a
recipe written with `JSON.stringify` holds the values in full (about ten
bytes of text per number: 21 MB for 400 spectra of 2729 points), because
that is what refitting it needs, and the pipeline rebuilt from that JSON
checks the values against the digest. A selection before the filter (`selectRange`,
`selectFeatures`, or any selector step: `foldPLSSelector`,
`intervalPLSSelector`, `carsSelector`, `mcuveSelector`, `spaSelector`)
keeps the same variables of `xExternal` and `xReference`, and GLSW grouped
on `dataset.groups` after a selector still groups the rows it is fitted on;
other steps before it are not applied to
them (as in PATworks): give nuisance spectra preprocessed as the step
receives its input (for EPO after SNV, the SNV of the nuisance spectra).
`selectSamples` takes EPO, GLSW and `spaSelector` in its `steps` (they
learn no references) but refuses OSC, OPLSFilter, DirectOrthogonalization
and the selectors that learn from the references (`foldPLSSelector`,
`intervalPLSSelector`, `carsSelector`, `mcuveSelector`): fitted on every
candidate row, the references of the rows that end up as test rows would
shape the split. A filter that leaves no
variation in the rows it was fitted on (all of it removed: too many
components for these rows, or for GLSW an Alpha so small that every
direction shrinks to nothing) is refused in a pipeline
(`NoVariationLeft`), since the model after it would fit rounding noise.
Every regression model takes them, `knnRegression()`, `cls()` and `pacls()`
too (a fixed `pureSpectra` library is then given in the space of the
filtered spectra; the filters are not applied to it, as in PATworks).
In `gridSearch` (and so `nestedValidate`) and `permutationTest` a
`pls()`, `pcr()` or `mlr()` candidate with a filter is refitted on every
training fold (every shuffle too), as a wave-7 regressor's is: its score is
that of fitting each training fold and predicting its held-out rows.
Where a filter cannot learn it is refused
with `UNSUPPORTED_PIPELINE`, naming the filter and where, when the
pipeline or call is built: OSC, OPLSFilter and DirectOrthogonalization in
`plsda()`, `simca()`, `knn()` and `discriminantAnalysis()` pipelines
and in `plsdaPathSearch` candidates (which take EPO and GLSW: see
"Uncertainty and filter completions") and in `batchMonitor`'s
`preprocessing` (which has no reference values); `preprocess()` refuses them with
`INVALID_OPTION`, and `selectSamples` refuses OSC, OPLSFilter and
DirectOrthogonalization (above).

On beer with a simulated temperature effect (two bands and a slope growing
with the temperature, six calibration beers at four temperatures as the
external spectra, the test beers each at its own temperature), a 4-LV PLS
predicts the warm test beers with RMSEP 1.0883 % Plato against 0.6551
cold; EPO (2 directions) brings it to 0.6536, GLSW grouped to 0.6530 and
GLSW paired to 0.6443, without seeing a test beer.

Checked: every "projection_*" case of PATworks' `upstream_reference.json`
(16 against the pinned numbers at `ReferenceTest`'s AbsTol 10⁻⁸ and RelTol
10⁻⁸, largest difference 2·10⁻¹⁴; the two Wold cases as `ReferenceTest`
checks them, by the fit's own deflation) and the cases of `ProjectionTest`,
`GLSWExpansionTest`, `AuditNumericsFixesTest`, `CoreReviewFixesTest`,
`ApiAliasTest` and `NativeReviewContractsTest` (values, closed forms,
invariants, unit scaling, errors and warnings; 90 cases in all), natively
(`tests/orthogonal_reference.rs`), through the module and, for one
response, through pipelines with the typed codes (`tools/check_orthogonal.mjs`).
An independent NumPy implementation written from the papers with PATworks'
choices (pinv, eigh of the nuisance covariance instead of an SVD, NIPALS
PLS) on beer, the temperature effect (GLSW also with `center: false` in
every mode and with a group of one row, in absolute variances), replicate
spectra and exactly rank-3 spectra on an offset (where Wold's 10⁻¹² floor
of the generalised inverse decides: the weights are compared too) agrees
to 3·10⁻¹² on the filtered spectra (limit 10⁻⁹; the 926-variable
projections to 6·10⁻¹², limit 10⁻¹⁰), and its cross-validations with every
filter refitted per fold to 2·10⁻¹⁴ in RMSECV (limit 10⁻⁹). Each
pipeline's `crossValidate` equals fitting it on every fold's training rows
and predicting the held-out rows (to the last bit), also with
`foldPLSSelector` or `intervalPLSSelector` before EPO and paired GLSW, and
changing the held-out rows' references leaves their predictions
unchanged. The errors of 17 representative other steps through `fit`,
`crossValidate`, `preprocess`, `describe()` and `gridSearch` are those of
commit 1b1f9f1 byte for byte (`tools/fixtures/preprocess_error_codes.json`).

Cost (WebAssembly under Node on the shared build VM): on beer a fit of
filter and PLS takes 10–150 ms and a five-fold cross-validation 10–65 ms.
At the glucose study's shape (786 × 2729, a 10-LV PLS after the filter)
OPLS, DO, OSC Fearn and Sjöblom take 0.2–0.6 s per fit (their few leading
directions come from PCA's fast routes); OSC Wold needs the full SVD of
the spectra for its generalised inverse, 11–15 s per component, and so
does GLSW on the calibration rows with all directions (about 15 s; a
`numComponents` makes it fast). A cross-validation costs one fit per fold
and one on all rows. Nuisance blocks cost about their own size: EPO with
2000 external spectra of 2729 points takes the engine's memory to 235 MB
for a fit (396 MB when they travelled as JSON), and `describe()` adds
nothing (it took 460 MB and 17 s).
## Baselines, smoothers, SIMCA derivative, EISC, OPLEC, band features, measured backgrounds, BEADS, VSN

```js
// Pipeline steps; one that learns from other spectra is refitted in every training fold:
const tpl = pw.pipeline(pw.snipBaseline({ maxHalfWidth: 40 }), pw.snv(), pw.pls({ components: 4 }));  // 40 nm on beer's axis
const cv = await pw.crossValidate(pw.pipeline(pw.eisc({ order: 1 }), pw.pls({ components: 4 })), cal);  // EISC learns per fold, with that fold's references
// One step on its own (PATworks' fit / transform / decompose):
const snip = await pw.fitStep(pw.snipBaseline({ maxHalfWidth: 40 }), cal);
await snip.transform(test);                       // a dataset
(await snip.details(test)).baseline;              // the removed baselines, one Float64Array per row
snip.properties.FittedHalfWidth;                  // 20 (points)
const bands = await pw.fitStep(pw.spectralBandFeatures({ bands: [[1150, 1250], [1650, 1750]], measures: ["area", "height"] }), cal);
bands.featureNames;                               // Band1_area, Band1_height, Band2_area, Band2_height
await bands.transform(test);                      // a dataset of features (axis 0..k-1)
pw.pipeline(pw.spectralBandFeatures({ bands: [[1150, 1250]], measures: ["area"] }), pw.mlr());  // or as a step
// ("position", a default measure, refuses a row without a unique peak: BandPeak; details() marks such rows)
```

Ports of sixteen `patworks.preprocessing` classes, with PATworks' option
names (camelCase; MATLAB's capitalisation works too), defaults, validation
and error identifiers. They run in the extras module (crate module
`smoothers`):

- **Baselines.** `pw.splineBaseline({ indices })`: MATLAB's not-a-knot
  `spline` through the anchors (0-based; default the end points: a line),
  extrapolated past the end anchors, subtracted. `pw.imodpolyBaseline({
  order: 5, tolerance: 0.05, maxIterations: 100 })`: I-ModPoly (Zhao et al.
  2007) on `linspace(-1, 1, p)`. `pw.snipBaseline({ maxHalfWidth: 20,
  decreasing, transform: "none" | "lls" })`: SNIP peak clipping (Ryan et al.
  1988; Morhac 2009 for `decreasing`; `"lls"` needs values of at least -1).
  `pw.topHatBaseline({ halfWidth: 25, smoothBaseline })`: morphological
  opening (moving minimum, then maximum, windows that shrink at the ends),
  optionally a moving mean. Widths are in axis units when the data have an
  axis (`positionUnits: "auto"`; `"index"` for variables; the step's own
  `axis` option), converted with the median axis step, as PATworks'
  `resolveWidth`.
- **Smoothers.** `pw.gaussianSmoother({ sigma: 2, truncate: 4 })`:
  Nadaraya-Watson weights on the axis, cut and renormalised at the ends.
  `pw.lowessSmoother({ span: 0.05, robustIterations: 0 })`: Cleveland's
  local lines with tricube weights over the nearest `span` of the points,
  bisquare robustness iterations (a window with no weight left keeps its
  previous value, PATworks' fix). `pw.psplineSmoother({ numKnots: 101,
  degree: 3, order: 2, lambda: 1 | "gcv" | "cv", lambdaGrid, lambdaScope })`:
  P-splines (Eilers and Marx 1996) on equally spaced knots along the axis,
  banded Cholesky, GCV or leave-one-out CV from the band of the inverse, per
  spectrum or one lambda from the calibration rows.
  `pw.modifiedSincFilter({ window: 21, n: 6, alpha: 4, useCorrections,
  paddingMode, dimension })`: the windowed sinc kernel of Schmid, Rath and
  Diebold (2022) with the paper's passband corrections for n = 6, 8, 10;
  `dimension: 2` smooths each spectrum, `1` each variable across the rows
  given. `pw.waveletDenoiser({ wavelet: "sym8", level, threshold: "sure" |
  "visu", thresholdRule, extension, noiseEstimate })`: orthogonal DWT
  (haar, db1–db8, sym2–sym8; PATworks' coefficient table) with SureShrink or
  VisuShrink thresholds from the finest-level MAD.
- **Derivative.** `pw.simcaDerivative({ window: 17, paddingMode: "crop" |
  "nan" })`: SIMCA's quadratic Savitzky-Golay first derivative (an even
  window is rounded up); `"crop"` drops (window − 1)/2 variables at each end,
  and a pipeline's axis follows.
- **Scatter corrections that learn.** `pw.eisc({ order: 2, method,
  reference, constituentSpectra })`: extended inverted signal correction
  (Pedersen et al. 2002); without `constituentSpectra` it estimates the
  constituent spectrum from the inverted-MSC-corrected calibration spectra
  and the centred reference values. `pw.oplec({ numComponents: 3 })`:
  optical path-length estimation and correction (Chen, Morris and Martin
  2006) in PATworks' form: each spectrum divided by its factor x V α, α
  from the responses; a non-positive factor gives a NaN row and PATworks'
  warning (`fitted.warnings`). Both use the reference values of the rows they
  are fitted on, so in `crossValidate` only the training rows'.
- **Band features.** `pw.spectralBandFeatures({ bands, bandNames, measures,
  baselineCorrection })`: area (trapezoid, limits interpolated), height and
  plateau-midpoint peak position per band, in axis units; `transform`
  refuses an undefined position (`BandPeak`), `details` marks it (PATworks'
  `extract`). As a pipeline step it leaves features without a wavelength: see
  *Steps in branches*.
- **Measured backgrounds.** `pw.backgroundFit({ background, baseline:
  "polynomial" | "whittaker" | "none", order: 2, lambda: 1e6, asymmetry: 0.01,
  nonNegativeScale: true, removeBaseline: true, maxIterations: 50 })`: a
  spectrum of glass, container or solvent is taken out by the amount found in
  each spectrum, with a smooth baseline beside it. Points above the fit get
  weight `asymmetry`, the others `1 - asymmetry`, until the weights stay the
  same (on noisy spectra 7 to 8 rounds). An `asymmetry` of exactly 0 or 1 is
  for spectra without noise only: some points then have no weight at all, and
  on noisy spectra rounding decides the result, as in PATworks' rule; 0.001
  does not have that. `background` is one spectrum, a list with one row per
  background, or a dataset with the axis of the spectra; the step keeps it, so
  a recipe holds it and `openRecipe` says so. `details` gives `scale` (the
  amounts), `background`, `baseline` and `iterations`. It learns nothing from
  the spectra. A stiff Whittaker curve costs digits, about 10⁻¹⁶ times
  `lambda` of the height of the spectra whatever their width: 10⁻¹⁰ at 10⁶,
  10⁻⁴ at 10¹², 2·10⁻² at 10¹⁴, where some noisy spectra give no answer at all
  (an error). Where a polynomial can follow the baseline it keeps them. Three
  warnings of `pw.fitStep` (a pipeline does not show them): a background that
  is nearly a mix of the baseline and the other backgrounds, whose amount
  means little; a `lambda` of 10¹¹ or more, with what it loses; and spectra
  that stop at `maxIterations`. A step before it that cuts variables needs a
  background cut in the same way; the refusal says so.
- **BEADS.** `pw.beads({ solver: "original" | "pcg", cutoff: 0.006,
  filterOrder: 1 | 2, asymmetry: 6, lambdas: [0.4, 4, 3.2], maxIterations: 30,
  padding, output: "corrected" | "denoised" })`: baseline, sharp peaks and
  noise in one fit (Ning, Selesnick and Duval 2014), always all `maxIterations`
  rounds. `details` gives `baseline`, `signal` (the peaks) and `residual`: by
  how much the equations of the last round are missed (not how far the answer
  is off: 8·10⁻⁶ was seen with an error of 5 % of the height). The `lambdas`
  are in the units of the spectra. Too large, and the peaks shrink: a peak of 1
  comes out as 0.84 with the defaults and as 0.95 with weights ten times
  smaller. Too small, as the defaults are on counts, and background stays, most
  at both ends: `pw.fitStep` then warns and names weights that fit. No warning
  says that weights are too large, as the defaults are, ten times, once the
  spectra are divided by their height. `"original"` solves one banded system a
  round. Its digits run out with a low cutoff, with order 2 or on large counts,
  so the error of its answer is found after the last round, by solving once
  more for what the equations miss: over 10⁻⁴ of the highest value of the
  spectrum is a warning of `pw.fitStep`, over 5·10⁻⁴ an error
  (`BEADSConvergence`), also in a pipeline. That finds the error of the last
  round only, and the rounds before it can add several times that: of 9,163
  constructed spectra of 300 to 100,000 counts that passed, 36 were off by more
  than 10⁻³ beside `"pcg"`, by up to 7·10⁻³ and a few without a warning, nearly
  all with order 2 or a low cutoff. One without noise was off by 1.5·10⁻². On
  large counts it helps to divide the spectra by their height, with `lambdas`
  of about [0.04, 0.4, 0.32]: of 31 glucose spectra (0.9 to 2.8 million counts)
  25 were refused with the defaults and all with these weights times their
  height; none after the division with [0.04, 0.4, 0.32], all right to 3·10⁻⁸.
  With the defaults the division flattens their peaks. `"pcg"` solves the same
  equations by conjugate gradients: right to 10⁻⁹ (to 10⁻⁷ of the height on
  large counts) or refused, in 2 to 4 times the time, and more with order 2.
  With weights to match it holds to about 1,000,000 counts. At that height a
  few spectra of 6 and of 15 variables were refused already, at 3,000,000 many
  of any width; the error says to divide the spectra by their height, and names
  the weights that then fit.
- **VSN.** `pw.vsn({ numParameters: 2, residualTolerance: "auto", numCouples:
  "auto", numIterations: "auto", seed: 2300, zeroScale: "error" | "zero" })`:
  variable sorting for normalisation (Rabatel et al. 2020), an SNV on the
  variables that carry scatter and not chemistry. It learns them from the
  calibration spectra. Random couples of spectra are compared: a few variables
  drawn at random give a scale, an offset (`numParameters: 2`) and a slope
  (`3`) that turn one spectrum into the other, and the draw that fits most
  variables counts. How often a variable fits is its share, and the square of
  that its weight. `numParameters` and `residualTolerance` (in the units of the
  spectra) also take a list, and `"auto"` stands for 1 to 5 and for seven
  tolerances around the spread of the spectra: the pair whose shares differ
  most is kept. `properties` has `Weights`, `InlierProbability`,
  `NumParametersFitted`, `ToleranceFitted`, `PairIndices` and all `Candidates`;
  `details` gives `amplitude`, `scaledSpread`, their product `divisor`, and
  `flat`. A flat spectrum is an error that names it, or zeros with `zeroScale:
  "zero"`. Another `seed` gives other weights on noisy spectra: try a second
  one, and raise `numCouples` if the model changes. `pw.normalizationReport`
  takes it, also from a fitted pipeline.

`pw.fitStep(step, dataset)` fits one of these steps alone: `transform`,
`details` (PATworks' `decompose`, `denoise`, `pathLengths`, `selectLambda`,
`extract`), `properties` (what it learned, PATworks' names: `FittedHalfWidth`,
`Kernel`, `FittedLambda`, `NumBasis`, `FittedLevel`, `ActualWindow`,
`OutputIndices`, `ReferenceSpectrum`, `FittedConstituents`, `Loadings`,
`Alpha`, `Beta`, `PathLengths`, `OutputNames`, `Weights`, …), `warnings`,
`describe()`, `dispose()`; its `warnings` are the fit's, then the last
transform's. All are pipeline steps (`fit`,
`predict`, `crossValidate`, `describe`), before or after selectors and
orthogonal filters (a SIMCA derivative's `"crop"` cuts a later filter's
`xExternal` and `xReference` to the kept variables, as a selection does);
they make the pipeline run in the extras module's chain, as the selector
steps do, and `gridSearch`, `nestedValidate`, `permutationTest` and
`splitConformal` take them too.

**Leading steps run once.** The steps a pipeline starts with that treat every
spectrum by itself (the baselines and smoothers with their λ fixed or chosen
per spectrum, `backgroundFit`, `beads`, SNV, derivatives, a range) are applied
once to all rows of a `crossValidate`, a search, a `nestedValidate`, a
`permutationTest`, an interval search, `mccvOutlierMap`, a screen or a
bootstrap, and only the steps after them are refitted; the numbers are the
same to the last bit, since such a step gives a spectrum the same values in
every fold. Put them first, before `meanCenter` or an MSC. A step that learns
from other spectra (EISC, OPLEC and VSN, a λ or `lambdaScope` chosen over the
calibration rows), one that changes the variables (`simcaDerivative`,
`spectralBandFeatures`), a composite, and all that follows one of them run in
every training fold. A step that fails on a spectrum stays in the folds, so the
fold that fails is named as before. Only the result of the last leading steps
is kept, as it holds the spectra twice. So a search whose candidates differ in
these steps, as when a BEADS cutoff is tuned, runs them once for each; a
`nestedValidate` around it runs each of them again in every outer fold (two
cutoffs, five outer folds: 15 runs, with the refits). The refit of a chosen
pipeline is one more run, in a `nestedValidate` one for each outer fold.

`simca()`, `knn()`,
`discriminantAnalysis()`, `knnRegression()`, `cls()` and `pacls()`
pipelines take them; a `plsda()` pipeline fits, predicts and
cross-validates with them (its `crossValidate` then refits every training
fold, one PLS-DA fit per component count), `plsdaPathSearch` refits them
on every fold (model-selection completions). EISC without
`constituentSpectra` and OPLEC need a numeric response, and a classifier
has class labels: `pw.pipeline(...)` refuses them before `plsda()`,
`simca()`, `knn()` and `discriminantAnalysis()`, and `plsdaPathSearch` as a
candidate (`INVALID_STEP`).
`bootstrapPLS` and `bootstrapPCA` refit them, but for leading ones, on every replicate (see
"Uncertainty and filter completions"). `batchMonitor`, which has no
reference values, takes them but for EISC without `constituentSpectra` and
OPLEC (`UNSUPPORTED_PIPELINE`, naming the step and the place); `preprocess()`
refuses them (`INVALID_OPTION`); the interval searches take all but
SIMCADerivative, which crops the spectrum;
`selectSamples` refuses EISC without `constituentSpectra` and OPLEC, which
learn from the reference values, and takes the others.

Checked (`tools/check_smoothers.mjs`, `tests/smoothers_patworks.rs`): the 24
SplineBaseline and ModifiedSincFilter cases of PATworks'
`upstream_reference.json` (chemotools' numbers) at `ReferenceTest`'s
tolerances, with differences at most 3.6·10⁻¹⁵ (values up to 4.3; AbsTol 10⁻¹⁰); 52 hand cases
of PATworks' MATLAB tests (`RemainingBaselineTest`, `RemainingFiltersTest`,
`BackgroundRemovalTest`, `SmoothingExtensionsTest`, `AuditNumericsFixesTest`,
`NativeCatalogPreprocessingTest`, `SpectralPreprocessing013Test`) with their
own tolerances and error identifiers, all within half of them; PATworks'
wavelet table bit for bit. An independent NumPy/SciPy implementation from the
papers and SciPy's own routines (`CubicSpline`, `ndimage`, `BSpline` design
matrices with dense solves and hat matrices, `savgol_coeffs`, dense filter
banks, `lstsq`; `tools/make_smoothers_reference.py`) agrees on 47 cases on
beer (LOWESS also on its evenly spaced axis with an even window), Raman-like
and unevenly sampled spectra to at most 1 % of tolerances
of 10⁻¹² of the data scale (filters, baselines, morphology), 10⁻¹⁰ to 10⁻⁹
(LOWESS, P-splines, EISC; 10⁻⁸ relative for OPLEC), with the same GCV and CV
lambdas, and three venetian 5-fold PLS pipelines on beer (EISC refitted per
fold, SNIP, SIMCA derivative) give the same RMSECV to 10⁻⁸. PATworks'
inequalities that need fresh noise (wavelet noise reduction, LOWESS spike
resistance, larger GCV lambda for noisier spectra) hold on the reference's
own noise; row independence, refits per fold, recipes and refusals are
checked through the API, as are chains with selectors (SPA, grouped CARS,
MC-UVE) and filters (OSC, grouped GLSW, EPO after a cropping derivative)
before or after these steps, and `knnRegression()` and `cls()` pipelines,
whose `crossValidate` equals a fit per fold, and `gridSearch`,
`permutationTest` and `splitConformal` with them.

`BackgroundFit` is checked by `tools/check_raman.mjs` and
`tests/raman_steps.rs`: the five cases of PATworks' `BackgroundRemovalTest` at
its tolerances (10⁻⁶, and 2 % for the amount beside a Whittaker curve), and an
independent NumPy/SciPy reference on noisy spectra of 160 channels
(`tools/make_raman_reference.py`; amounts by `scipy.optimize.nnls`) to 10⁻⁹,
with the same number of rounds. `BEADS` is checked there too: PATworks' system
of 71 points and its scene of two peaks on a curve, and a NumPy reference that
solves the full matrices and refines the answer in more digits. `"pcg"` agrees
to 10⁻⁹; `"original"` to 10⁻⁶ at the default cutoff, and to 10⁻⁹ at 0.045.
`VSN` meets PATworks' constructed cases, whose answer does not depend on the
draws, for six seeds (weights to 10⁻¹⁴, spectra to 2·10⁻¹⁰, PATworks'
tolerances). On noisy spectra a NumPy copy with the same generator and the
same order of draws gives the same couples and shares to the last digit and
the same spectra to 10⁻¹⁰; PATworks' own weights for a seed cannot be compared.

Cost (fit and transform, WebAssembly under Node on the build VM): beer's 40
calibration rows take 1–16 ms per step (P-splines with GCV 36 ms); the
glucose study's shape, 786 × 2729, 0.1–0.7 s, I-ModPoly 1.1 s, P-splines with
a GCV lambda per spectrum 2 s. BackgroundFit took 25 ms and 1.3 s, on a busy
machine. BEADS is slow, with its 30 rounds: 0.25 s and 13 s (`"pcg"` 0.5 s and
44 s); as the first step it runs once per validation, not once per fold. One spectrum of
4,000 channels took 28 ms, 68 ms with `"pcg"` and 0.29 s with `"pcg"` and
order 2. VSN takes 0.6 s to fit 60 spectra of 1,000 channels, 1 s for 1,000
of them and 2 to 3 s at the glucose shape, about six times that with
`numParameters: "auto"`, and that again in every fold. None of this was
measured on an iPad. The thirteen steps of wave 7 added 154 kB
(52 kB gzipped) to the extras module and 44 kB (14 kB gzipped) to the start
module, for reading and resolving these steps' options there, so that a
pipeline's `describe()` stays synchronous and checks every option value at
once, as for the other steps (the page does not use these steps; moving the
option code to the extras module would need an asynchronous `describe()` or a
second copy of the option rules in JavaScript).

## More regressors: HuberPLS, KernelPLS, LW-PLS, LS-SVM, SPORT, SBC, di-PLS, multi-block, ensembles

<!-- regressors (wave 7): begin -->

```js
// Pipeline models: fit, predict and crossValidate (refitted on every training fold), as pls();
// also in gridSearch, nestedValidate, permutationTest and correctBias.
pw.huberPls({ components: 4, tuningConstant: 1.345 });              // robust to wrong reference values
pw.kernelPls({ components: 6, kernel: "rbf", kernelScale: "auto" }); // or "polynomial" (degree, offset), "linear"
pw.locallyWeightedPls({ components: 3, numNeighbors: 20, localization: 0.5 }); // a local model per new sample
pw.lssvm({ gamma: 10, kernel: "rbf" });                              // or "linear", "polynomial", "sigmoid"
pw.sport({ views: [[], [pw.snv()]], components: [2, 2] });           // raw spectra, then what SNV adds
const fitted = await pw.pipeline(pw.snv(), pw.lssvm({ gamma: 100 })).fit(cal);
const cv = await pw.crossValidate(pw.pipeline(pw.huberPls({ components: 4 })), cal, { folds: 5 });
fitted.details;                        // the fitted properties, PATworks' names in camelCase
await fitted.predict(test);            // Predictions, as for pls()
// huberPls/kernelPls: transform(data) (scores); locallyWeightedPls: localDetails(data)
// (neighbours by id, weights); sport: contributions(data) (one column per view)

// Other inputs than one dataset:
const sbc = await pw.sbc({ analyteSpectrum: g, numNoiseComponents: 5 }).fit(noiseSpectra);  // no references
const dipls = await pw.domainInvariantPls({ components: 3, regularization: 0.5 }).fit(cal, unlabelledTarget);
await dipls.predict(targetSpectra);                         // { domain: "source" } centres on the source mean
const mb = await pw.multiBlockRegressor({ estimator: pw.pls({ components: 4 }), blockScaling: "unit-variance",
  preprocessing: { nir: [pw.snv()] } }).fit({ nir, raman }, { y, sampleIds });  // blocks matched by sample id
await mb.predict({ nir: newNir, raman: newRaman });         // { ids, values } in the first block's order
await mb.diagnostics({ nir: newNir, raman: newRaman }, { y: newY, sampleIds: newIds });  // residuals and metrics too
const ens = pw.predictionEnsemble([pw.pls({ components: 3 }), pw.pipeline(pw.snv(), pw.kernelPls({ components: 5 }))], { cvWeighting: true });
await (await ens.fit(cal)).predict(test);                   // also pw.crossValidate(ens, cal)
```

These port `patworks.regression.HuberPLS`, `KernelPLS`, `LocallyWeightedPLS`,
`LSSVM`, `SPORT`, `SBC`, `DomainInvariantPLS`, `MultiBlockRegressor` and
`PredictionEnsemble` with PATworks' options (camelCase; MATLAB's
capitalisation and `numComponents` are accepted too), defaults, rules and
error identifiers (in `error.details.id`; `Inf` is written `Infinity` or
`"Infinity"`). The numerics are in Rust (`patworks_core::regressors`, extras
module); the two meta-estimators are composed in `web/patworks.js` from the
models and pipelines. `kernelPls()`, `locallyWeightedPls()` and `lssvm()` take one
response or [several](#several-responses), the others one.

- **HuberPLS** refits a weighted PLS1 with Huber weights `min(1, c s / |r|)`
  (`s` the MAD of the residuals / 0.6745, `c` = `tuningConstant`, 1.345)
  until no weight changes by more than `tolerance` (10⁻⁶) or
  `maxIterations` (100); `Infinity` gives ordinary PLS. `details` has the
  training weights, passes and convergence (a fit that did not settle
  keeps the last weights and says so in `warnings`).
- **KernelPLS** is kernel NIPALS (Rosipal & Trejo 2001) on the centred
  kernel; `kernelScale: "auto"` is PATworks' median pairwise distance /
  √2 (rbf) or the RMS row norm (polynomial).
- **LocallyWeightedPLS** fits, for every new sample, a PLS1 on its
  `numNeighbors` nearest calibration rows (all with `Infinity`, the default)
  weighted `exp(-(d - min d) / (std d · localization))`, distances in the
  global model's score space (`distanceSpace: "scores"`, the global model
  with `numGlobalComponents`, default `components`) or in X, Euclidean or
  Mahalanobis.
- **LSSVM** solves the bordered system `[0 1'; 1 K + I/gamma]` (Suykens &
  Vandewalle 1999) as PATworks does: Cholesky and the Schur complement on
  the bias when `K + I/gamma` is positive definite, else the bordered
  system's inverse (MATLAB's `rcond > 10⁻¹²`) or `pinv`; the exact
  leave-one-out residuals come in closed form (`details.looResiduals`,
  Cawley & Talbot 2004). `scale` (default true) autoscales the spectra.
- **SPORT** (Roger, Biancolillo & Marini 2020) fits a PLS1 on each
  preprocessing view in turn, on what the previous views left of `y`, after
  removing their scores from the view; a view of `[]` is the spectra as they
  reach the model, and a count of 0 skips a view. A view takes any steps that
  are not fitted yet, also selectors, filters, `pca()`, `groupCenterStep()`,
  `featureUnion()` and the steps of the later families; they are fitted with the
  reference values, the groups and the columns of the training rows, in every
  fold anew. Checked by the definition of the method, written out with `pls()`,
  for eleven such steps (to 10⁻¹⁵), and against every step before `sport()`.
- **SBC** (Marbach 2005) needs no references: `b = S⁺g / (g'S⁺g)` from the
  covariance `S` of spectra in which the analyte does not vary (plus
  `regularization · trace(S)/p`; `numNoiseComponents` leading directions, 0
  for every stable one), so that `g'b = 1`; `concentrationOffset` is the
  noise spectra's concentration. `noiseLoadings` of the fitted model has the
  directions it kept, variables × directions, strongest first as
  `details.noiseEigenvalues`: what the model is protected against, to look at.
- **DomainInvariantPLS** (Nikzad-Langerodi et al. 2018, 2020) shrinks each
  PLS weight vector away from directions whose variance differs between the
  labelled source and the unlabelled target: `w ← V diag(1 / (1 + γ|λ| /
  y'y)) V'X'y` with `V diag(λ) V'` the difference of the two covariances;
  `regularization: 0` is PLS. Each domain is centred on its own mean;
  `preprocessing` steps are fitted on the source and applied to both, each
  with its own groups and columns about the samples: `groupCenterStep()`
  centres every row by the mean that its batch has in the source.
- **MultiBlockRegressor** (Westerhuis et al. 1998) matches blocks by sample
  id (`join: "strict"`, every block has every sample, or `"inner"`, the
  common ones, reported as `trainingSampleIds`), preprocesses each block on
  its own (`preprocessing` by block name; others mean-centred), divides
  each by its total standard deviation with `blockScaling:
  "unit-variance"`, and fits `estimator` (any model step or pipeline;
  default `pls({ components: 2 })`) on the joined columns.
  `diagnostics(blocks, { y, sampleIds })` gives `{ ids, values, residuals,
  metrics }` (reference − prediction; the errors of `evaluate`) and
  `score()` R², against `y`, matched by sample id, or the references of the
  first block; without any, `residuals` and `metrics` are `null`, and one
  that is missing is refused by the sample's name. The steps of a block that
  is a dataset read that block's groups and columns, in the order of its own
  rows: `groupCenterStep()` centres it within its batches (held to NumPy).
  What the steps and the model have to say of the fit stands in `warnings`
  and `doubts` (an `svr()` that stopped too early).
  Only the samples that are scored need a reference; PATworks refuses any that is
  missing. [Several responses](#several-responses) work too.
- **PredictionEnsemble** fits two or more members (model steps or
  pipelines) on the same rows and averages them: equal weights, fixed
  `weights` (normalised), the inverse of each member's out-of-fold MSE
  (`cvWeighting`, `numWeightFolds` 3 shuffled folds from `seed` 2300, whole
  groups with `groups: true` or the name of a column) or the `method: "median"`.
  `score(dataset, { weights })` of the fitted ensemble is its R², as PATworks'
  `score` with `SampleWeights`; `splitConformal()` puts an interval around it.
  [Several responses](#several-responses) are averaged each by itself.

In the workflows, a pipeline ending with one of the five pipeline models,
or a `predictionEnsemble`, is cross-validated by refitting it (its
preprocessing included) on the training rows of every fold:
`crossValidate` returns the same split, `warnings` (grouped data split
row-wise, group names alike), predictions and `rmse` as for `pls()`, but
`rmsecv`, `rmsec` and `bestComponents` are `null` (no curve over component
counts), and a fold that fails is named in the error (`Fitting without fold
2 of 5 (…)`, `details.fold`). `gridSearch` takes such templates among its
candidates (PATworks' `LSSVMTest` searches `gamma` × `kernelScale`), each
refitted on every fold without the shared fits of `pls()` candidates, and
`nestedValidate` takes the search; `permutationTest` refits every fold for
every shuffle (leading row-wise steps are applied once), so it costs `numPermutations + 1` cross-validations; and
`correctBias` / `biasCorrected` take a fitted pipeline, SBC, di-PLS or
ensemble (not a multi-block model, which predicts blocks). `pls()`, `pcr()`
and `mlr()` candidates with orthogonal filters, and `knnRegression()`,
`cls()` and `pacls()` pipelines, take the same refitting route.

Checked: the 76 cases of PATworks' MATLAB tests (`HuberPLSTest`,
`LocalKernelModelsTest`, `LSSVMTest`, `SubspaceRotationModelsTest`,
`SPORTRegressorTest`, `DomainInvariantPLSTest`, `MultiBlockExpansionTest`,
`EnsembleExpansionTest`; `tools/extract_regressors_fixtures.py`). They hold
no numeric oracle: they assert identities (HuberPLS with `Inf`, KernelPLS
with a linear kernel, di-PLS with γ = 0 and SPORT with one raw view are
PLS; LS-SVM is the bordered system; SBC's unit response is 1; the
ensemble is the mean or median of its members), closed forms and error
identifiers, which are checked with the tests' own tolerances, natively
(`tests/regressors_patworks.rs`) and through the module and the API
(`tools/check_regressors.mjs`). Where a test draws MATLAB `randn`, NumPy
normal deviates of the same shape stand in (the identities hold for any
data). Then an independent NumPy/SciPy implementation from the papers
(`tools/make_regressors_reference.py`: NIPALS, kernel PLS as a Krylov
problem, a dense LS-SVM solve with 40 explicit leave-one-out refits, SBC
with the dense 926 × 926 covariance, di-PLS in the full variable space) on
beer: predictions agree to 2·10⁻¹⁴ or better, except linear LS-SVM with γ
= 100 (6.5·10⁻¹⁰, limit 10⁻⁹: an ill-conditioned system on beer's collinear
spectra); limits are 10⁻⁹ (PLS-based and kernel models), 10⁻⁸ (HuberPLS,
whose weights settle at 10⁻⁶, and SBC) and 10⁻⁷ (di-PLS), relative to
max(1, |value|); neighbour sets and HuberPLS' passes are identical. The
same reference also covers the options those cases leave at their
defaults (HuberPLS with `scale` and two moved references, KernelPLS rbf
with `scale`, LS-SVM without scaling, LW-PLS in X space and with
Mahalanobis distances, SBC with `scale` and a ridge): 1.3·10⁻¹³ or better.
The workflows are checked against `crossValidate` on the same folds and
closed forms (`gridSearch` scores, the refitted best and nested outer
predictions exactly; the identity shuffle of `permutationTest` scores the
observed statistic; `correctBias`' slope and intercept are least squares).

Cost at the glucose study's shape (628 × 2729 training rows after SNV, 158
predicted; WebAssembly under Node on the shared build VM): HuberPLS(10) about
2 s, KernelPLS(10) 3 s, LS-SVM 4 s, LW-PLS(5, 100 neighbours) 0.2 s to fit and
1.4 s to predict, SPORT 0.2 s, di-PLS(10) with the 158 rows as target
about 11 s. di-PLS works in an orthonormal basis of the rows of both domains
(Householder QR) and applies the shrinkage through a tridiagonal reduction
and implicit QL without forming the eigenvectors: about 5 s natively for ten
components, where a Jacobi eigendecomposition took minutes.

With the main line: the five pipeline models take selectors (CARS and
MC-UVE with `groupField` too), the orthogonal filters (with their nuisance
spectra and groups) and the baselines and smoothers before them, all
refitted on every training fold, in `crossValidate`, `gridSearch` (by
refitting, beside the chain and engine routes of other candidates),
`nestedValidate`, `permutationTest` and `splitConformal`; a fitted
pipeline, `{ steps }` and a fitted ensemble are cross-validated as their
templates. Ensemble and multi-block members may also be `knnRegression()`,
`cls()` and `pacls()` pipelines. No other model may stand before one of
these, nor these before another model. `bootstrapPLS` (pls() only),
`limitOfDetection` (fitted pls(), pcr(), mlr()) and `recipe()` of an
ensemble refuse them with typed errors; `splitConformal` takes an ensemble too;
`tools/check_regressors.mjs` checks each of these combinations.

<!-- regressors (wave 7): end -->

## Model completions: PCA, PLS algorithms, linear diagnostics, more sample diagnostics

<!-- wave 8 models: begin -->

```js
// patworks.decomposition.PCA with every deterministic option (fitted on raw rows: preprocess first).
const pca = await pw.pca({ numComponents: 0.99 }).fit(cal);  // a count, a variance fraction, or null (all)
pca.numComponentsFitted; pca.explainedVarianceRatio; pca.noiseVariance; pca.components; pca.scores;
await pw.pca({ numComponents: 3, whiten: true, solver: "covariance_eigh" }).fit(cal); // or "full" (default), "auto"
const t = await pca.transform(test);          // { ids, scores (rows x A), columns, warnings }; transformLatent: raw
await pca.inverseTransform(t.scores);         // { X, rows, cols, axis }; the numbers or a list of rows, not t itself
const judged = await pca.diagnostics(test);   // scores, reconstruction, residuals, qResiduals, hotellingT2, dmodx
judged.limits; judged.rows;                   // of T², Q and DModX, and each sample against them, as of a pls() pipeline
await pca.diagnostics();                      // the calibration samples, as the model's own
await pca.latentDiagnostics(undefined, { test });             // Q and T² with 1, 2, ... components
const steps = await pw.fitSteps([pw.snv(), pw.pca({ numComponents: 3 })], cal);
await steps.diagnostics(test);                // the same of steps that end in a PCA; test as it was measured
await pca.modelContributions(test);           // as fitted.modelContributions() of a pls() pipeline
// Missing values: EM imputation of calibration gaps, TSR / PMP scores of new rows with gaps.
const em = await pw.pca({ numComponents: 4, missingX: "em" }).fit(gappedCal);  // NaN in X
em.missingEntries; em.imputedValues; em.numIterations; em.terminationReason;
em.converged; em.lastRelativeChange; em.maxAbsImputed; em.maxAbsObserved;      // look before using the imputed values
await em.transform(gappedTest);                               // "tsr" by default for rows with gaps
await pw.pca({ numComponents: 4, storeCovariance: true }).fit(cal).then((m) => m.transform(gappedTest, { missingX: "pmp" }));

// PLS: PATworks' Algorithm.
pw.pls({ components: 4, algorithm: "simpls" });   // 1 / "ikpls1" (default), 2 / "ikpls2", "simpls", "dspls"
const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4, algorithm: "dspls" })).fit(cal);
await fitted.latentVariables();               // xScores, xWeights, xRotations, xLoadings, yLoadings, ratios
const both = await fitted.transform(test, { yScores: true });  // scores (pls(), pcr(), plsda()); of a pls() also those of y
await fitted.inverseTransform(both.scores, { yScores: both.yScores });  // X (as the model takes it) and Y again; also plsda()
await fitted.predictionDiagnostics(test);     // PATworks' diagnostics(X, Y) of MLR/PCR: predictions, residuals, metrics
await fitted.score(test, { sampleWeights });  // R² (PLS.score; LinearRegressor.score for pcr(), mlr())

// Missing values inside pls() and plsda(): see "Missing values in pls() and plsda()" below.
const holed = await pw.pipeline(pw.pls({ components: 3, missingX: "em" })).fit(gappedCal);
holed.imputation;                             // converged, numIterations, maxAbsImputed, missingEntries, ...
await holed.predict(gappedTest);              // rows with gaps by "tsr"; { missingX: "pmp" } or "error" on request

// sampleDiagnostics of plsda() and kernelPls() pipelines, modelContributions of one SIMCA class.
await (await pw.pipeline(pw.snv(), pw.plsda({ components: 3 })).fit(classedCal)).sampleDiagnostics(classed, { response: 2 });
await (await pw.pipeline(pw.snv(), pw.kernelPls({ components: 3 })).fit(cal)).sampleDiagnostics(beer);
await (await pw.pipeline(pw.snv(), pw.simca({ components: 2 })).fit(classedCal)).modelContributions(classedTest, { class: "medium" });
```

`pw.pca()` is a model of its own here, and also a pipeline step whose scores
the next step or model takes (see *Steps in branches*). It ports
`patworks.decomposition.PCA` (Rust `pca_model`, `missing`):
`numComponents` a count, a variance fraction in (0, 1) (the fewest
components whose cumulative explained variance exceeds it) or `null` (all
min(n, p)); `whiten` (unit-variance scores, numerically null components 0;
`transformLatent` gives the raw ones; `inverseTransform` takes whitened
scores); `solver` "full" (PATworks' default, the exact SVD of the existing
`pca` module), "covariance_eigh" (the eigenvectors of X'X/(n−1), from the
SVD of that symmetric matrix; it costs O(p³) and, as PATworks says, is meant
for few variables: one 12-component fit of 786 × 2729 spectra took about
53 s, "full" about 4 s, so use "full" or "auto" for spectra) or "auto" (the certified
leading-components route of the `pca` module; a fraction always takes
"full"). "auto" is not always the faster: 12 components of the 786 × 2729 glucose spectra took
about 0.4 s with "auto" and 5.7 s with "full", but of `tools/check_models.mjs`' synthetic block
of the same shape about 3 s with "auto" and 1.4 s with "full" (Node, a shared 4-core machine); `storeCovariance` (the factor F,
F F' = Xc'Xc/(n−1), on the numerically nonzero singular values);
`missingX` "em" (EM-PCA, Walczak & Massart 2001: column means first, then
the reconstruction of a model with the asked components until the relative
change is at most `tolerance`, at most `maxIterations`; fewer than
min(n−1, p) components). A fit that stops at `maxIterations` still returns
a model, with a warning that gives the numbers to judge it by: check
`converged`, `lastRelativeChange` (the last relative update) and
`maxAbsImputed` against `maxAbsObserved` (the largest observed magnitude of
the variables with gaps); a non-converged imputation can diverge, so more
iterations are no remedy (each
iteration is one exact PCA of the whole block, as in PCA.m, so at 786 × 2729
an iteration took 1.8–3 s on a shared 4-core machine and a fit that runs to
the default 500 iterations 15–25 minutes; `tools/check_models.mjs` times
three iterations). New rows with
gaps take `missingX` "tsr" (Arteaga & Ferrer 2002; needs the stored
covariance) or "pmp" (Nelson et al. 1996); complete rows give exactly the
scores of "error", Q sums the observed variables only, and a row whose
observed variables cannot determine the scores gets the minimum-norm
estimate and a warning (for TSR from Z = F(O,:)'P* itself, or from F(O,:)
with fewer observed variables than components, as PATworks since 432f9a3: a
pseudo-inverse of Z'Z, used before, squared the condition number and
dropped weak directions, such as a band that is a faint copy of a hidden
one). `pls({ algorithm })` ports the Algorithm option for
one response (`pls_algorithms`): "ikpls2" through the PLS2 kernel, SIMPLS
and DSPLS from fitSIMPLS.m with orthonormal scores (T'T = I), XWeights the
NIPALS weights for every algorithm, and the same coefficients, predictions,
T², Q and VIP as algorithm 1 to rounding (several responses: `pls2_algorithms`,
where SIMPLS is another model, see [Several responses](#several-responses)); the fitted model is fitted in the
extras module and rebuilt in the start module from its state.

### Channels that repeat one value

A channel with the same value in every calibration row holds no information,
but its computed mean is rounded (fifteen times 1000.1 gives
1000.1000000000003), so its computed standard deviation is about 10⁻¹³ and
not 0. Divided by it, a new spectrum that differed there by 10⁻⁶ came out
near 10⁷ standard deviations away. Every scaled model (PLS and PLS-DA, PCR,
MLR, LS-SVM, kernel PLS, locally weighted PLS, k-NN, SIMCA, SBC, the
spectral space transform and the batch monitor) now compares the values of
such a column and gives a constant one scale 1, as PATworks does since
1.2.0. PCR, MLR and SIMCA also centre it on its value, so it adds nothing to
the rank: a `pcr()` with more components than the varying channels support is
refused (`COMPONENTS_UNAVAILABLE`). A constant response has scale 1 too; in
PLS2 it no longer stops the other responses. PLS keeps its older rule beside
it: a deviation of at most 2.2·10⁻¹⁶ counts as zero.

The scalers follow the same rule: `vastScale()` with a sample deviation,
interquartile range or vast divisor, `paretoScale()` (with a power above 0),
`blockScale()` (such a channel adds nothing to its block),
`featureModeScale()` for a level whose fibers all hold one value, and
`groupCenter({ pooledScale: true })` for a channel that is constant within
every group. `standardScale()` keeps scikit-learn's test, which found these
channels already.

This finds only columns whose values are equal. A step that leaves rounding
error there (a different 10⁻¹⁶ in each row) leaves a column that varies. So
what a step makes 0 by definition is now exactly 0, as in PATworks 1.2.0:

- the first and last channel after `linearBaseline()`, the anchors of
  `splineBaseline()`, and with `snipBaseline({ transform: "lls" })` every
  point that was never clipped (always the two ends);
- the ends of an odd derivative (`savgol()`, `norrisWilliams()`) where the
  padding mirrors the spectrum: both with `mirror` and an odd kernel, the last
  with `reflect` and an even one;
- the derivative of a constant spectrum, except with `paddingMode:
  "constant"`, which puts zeros beside it. SNV or MSC then refuses that
  spectrum as flat; with `interp` it used to get a prediction made of
  rounding.

On the page this changes a linear baseline followed by Autoscale: its last
channel was a predictor made of rounding (beer, 5 latent variables: RMSEP
1.2218 before, 1.2146 now; RMSECV 1.1113 and 1.1052). So does a normalisation
by a band, a peak, a vector norm, the maximum or the range between the two
(the range only where spectra lie above their baseline, as absorbance and Raman
bands do: the 0 of the ends is then their minimum and stays 0). One more chain
changes: a Savitzky-Golay filter that changes nothing (order 4, window 5, no
derivative) between the two leaves a last channel that is constant but for
about 1e-20, which the new rule no longer scales; the page says that this rule
can be the reason. No other chain of the controls is known to. A saved analysis from before opens
and says why its predictions differ, or why the lowest RMSECV or the van der
Voet rule now chooses another number of components; it says nothing of it when they
match. The Monitoring view gives the same reason
without an alarm; a file from after the correction, or with another
chain, keeps the alarm. For a recipe with a scaler or a scaled model that the
correction can concern the page says that it can be the reason, and the
Monitoring view keeps its alarm. A study whose model was locked
before says on opening that its test result can differ from the
one you saw; the lock stays. One case stays, in
PATworks too: a stretch where every spectrum is flat, each at a level of its
own. Its derivative is about 10⁻¹⁶ and differs from row to row, so
Autoscale gives it full weight.

**The rubber band is now exactly 0 at the corners of its hull too**, so at both
ends. Before, rounding (2·10⁻¹⁶) could stay in the last channel of a spectrum
whose last two corners differ by more than a factor 2 or in sign, as after SNV or
MSC; of the beers as measured none did. In the spectra this is nothing, but what divides each
channel by its standard deviation made a predictor of full size of it:
`standardScale()`, `lssvm()`, `svr()`, `gaussianProcess()`, `svmda()` and `oneClassSvm()`, and with
`scale: true` `mlr()`, `pcr()`, `huberPls()`, `kernelPls()`, `locallyWeightedPls()`, `simca()` and the two k-NN models,
and `vastScale()` and `featureModeScale()` by a spread or a size of each channel. **Such a model, run
again from an old script, recipe or saved study, gives other numbers than before.** On beer,
RMSECV of 5 folds after `snv()` and `rubberband()`:

| Model | before | now |
|---|--:|--:|
| `lssvm({ kernel: "linear" })` | 0.6693 | 1.1579 |
| `lssvm()` | 1.1816 | 1.1853 |
| `svr({ kernel: "linear" })` | 5.3113 | 6.0618 |
| `svr()` | 1.4632 | 1.4651 |
| `gaussianProcess()` | 0.4061 | 0.4043 |
| `standardScale()`, `pls({ components: 4 })` | 3.6796 | 4.5416 |

With the models of the table predictions of the test beers move by up to 0.09 % extract, after `msc()` too.
`standardScale()` before `robustPls()` moves them far more: by up to 0.6 with 3 components
and more than 5 with 1, and the RMSECV with 4 goes from 2.8 to 19.1. Of `svmda()` and
`oneClassSvm()` the values change in the fourth or fifth decimal. The numbers of now are the right ones, also where they are worse: without the last
channel every one of these models gives the same, and gave it before. The lower ones came from a
channel that holds nothing but rounding. `pls()` and `pcr()` without a scaler, and
`pls({ scale: true })`, give what they gave.

The page and the Monitoring view say this, as of the linear baseline above, when they open an
analysis from before whose numbers differ: as the cause where `snv()` or `msc()` comes
before the rubber band (the Monitoring view then gives no alarm), as a possible one where
the spectra decide it, which is so for the controls too, whose rubber band comes first, or a
step beside the rubber band does (another baseline or a derivative before it, an orthogonal
filter after it; a smoothing before it changes nothing in this). A
study whose model was locked before says that its test result can differ. The
corrections, each with its date and the engines published before it, are `CORRECTIONS` in
`web/analysis.js`. `tools/check_saved_analyses.mjs` opens four analyses that the page of
before saved, `tools/check_gaps_page.mjs` tries the chains, the Monitoring view and the lock.

### Flat spectra

SNV, MSC, EMSC, `rangeNormalize()` (minimum to maximum), `subsetSNV()` and
`centeredVectorNormalize()` divide by the contrast of a spectrum. All six
refuse one without contrast by the same rule, with `FLAT_SPECTRUM` and the
sample's id: its standard deviation is at most 10⁻¹² of its largest value, or
its range is at most p·2.2·10⁻¹⁶ of it (p channels; PATworks' rule). A
constant 0.1 is caught too, whose computed mean is rounded. The last two look
only at their `variables` and take `zeroScale: "zero"` to get zeros instead.
PATworks warns and returns NaN; here the call stops, or with `onError: "row"`
leaves that row out. The rule does not depend on the unit of the spectra,
from 10⁻³⁰⁰ up. (MSC and EMSC need values between about 10⁻¹⁴ and 10⁸ or
more, as PATworks: outside, at 10⁻¹⁵ or 10¹⁴ for example, MSC refuses its
reference, and EMSC drops it and gives wrong values.)
A scan without contrast is not always refused behind `detrend()`, and never
behind an asymmetric least squares baseline (`asls()`, `arpls()`,
`airpls()`): these leave rounding there, which SNV then takes for contrast.

MSC and EMSC with `weights` read only the channels whose weight is not 0, so
a spectrum that is flat there is refused ("MSC is undefined for spectrum C3:
it is flat on the channels it uses."). So is one with no slope against the
reference beyond rounding, such as one that EMSC's polynomial describes
completely. Both used to come out as values up to 10¹⁸.
`normalizationReport` gives these spectra the divisor 0 and marks them for
review.

`vectorNormalize({ lNorm })` of a high order takes values whose powers leave
the range of a double (5000¹⁰⁰, 0.0001¹⁰⁰): it divides by the largest value
first.

SIMPLS measures its deflation against the loading itself, no longer against
1: predictors in units below about 10⁻¹⁶ gave the first component again and
again.

Checked by `tools/check_constant.mjs` and `tests/constant_reference.rs`.

### Missing values in pls() and plsda()

`pls({ components, missingX: "em" })` and `plsda({ components, missingX: "em" })`
fit spectra with gaps (NaN) when no step comes before the model, as
`regression.PLS` and `classification.PLSDA` with `MissingX="em"` (Rust `em`,
`pls_missing`): the gaps start at the column means and are replaced by the
reconstruction of the model with the asked components until their relative
change is at most `tolerance` (10⁻⁸), at most `maxIterations` (500) times.
`fitted.imputation` has the fields of a `pw.pca()` fit (`converged`,
`terminationReason`, `numIterations`, `lastRelativeChange`, `maxAbsImputed`,
`maxAbsObserved`, `numMissing`, `missingFraction`, `missingEntries`,
`imputedValues`), and is null without the option. On complete spectra the
model has the bits of the plain one. A model that stops at `maxIterations` is
kept, with a warning; judge it as described for the PCA above.

New rows with gaps are predicted from scores estimated by "tsr" after such a
fit; `{ missingX: "pmp" }` or `"error"` chooses otherwise, in `predict`,
`transform`, `diagnostics` and `predictionDiagnostics`. A model of complete
spectra takes "pmp", and "tsr" when fitted with `storeCovariance: true`
(`fitted.covarianceFactor`; `plsda()` has no such option, as in PATworks).
Rows without gaps keep their predictions to the bit. `diagnostics` gives such
a row T² of its estimated scores, Q over the observed variables (so on the low
side of its limit) and `numMissing`. The option is refused when a step comes
before the model: gaps have to be filled before that step, by
`fittedImputerStep()`.

`crossValidate` imputes every fold's training rows on their own and predicts
the held-out rows by "tsr". `emConverged` has one value per fold and
`emConvergence` one row per fold with an imputing model. There is no curve
over component counts, since each count has an imputation of its own
(`curveNote`): compare counts by `gridSearch`. That and `randomSearch` fail a
candidate with a fold that did not converge (`EM_NOT_CONVERGED`,
`patworks:modelSelection:EMNotConverged`), unless `allowNonconvergedEM: true`.

It is not better by itself than a simpler fill. On the beer spectra of the
lesson beerImputationCheck (73 wavelengths, every 19th value missing, 3
components, 5 folds) the RMSECV is 0.933 % Plato with "em", 0.891 with column
means before a PLS that predicts by "tsr", and 0.935 with complete spectra.
`fittedImputerStep()` before `pls()`, which fills the held-out rows with the
column means of the training rows too, gives 0.857: the lowest here, from 40
beers and one set of folds.

Checked by `tools/check_missing.mjs` (121 checks) against
`missing_reference.json` (`tools/make_missing_reference.py`: NIPALS with
deflation and the normal equations of TSR, no route shared with the engine;
18 cases, four algorithms: the same iteration counts, imputed values to
7·10⁻¹⁵, coefficients 5·10⁻¹⁴, TSR and PMP predictions 2·10⁻¹⁵ and scores
6·10⁻¹⁵, relative, limit 10⁻¹²), against the results PATworks prints for its
two missing-data lessons and the assertions of its tests that need no random
numbers of MATLAB (`missing_patworks.json`), and against leaks between folds:
gaps added to a held-out row, in variables that have gaps in training rows,
change not one bit of the fold's coefficients or of another row's prediction,
for 15 models; `crossValidate`, `gridSearch` and `imputedCrossValidate` equal
the refit by hand in predictions and scores, bit for bit, for nine recipes of
four candidates.

### Linear and sample diagnostics

`predictionDiagnostics()` and `score()` port `LinearRegressor.diagnostics`
(with `predictionMetrics`), `LinearRegressor.score` and `PLS.score`;
`latentVariables()` of a pcr() pipeline gives its XScores, XLoadings,
variances and ScoreCoefficients. `sampleDiagnostics()` of a plsda()
pipeline ports `plsdaStatistics` (the indicator of class `response`, its
PLS2 fitted value, the leverage of the scores, T² and Q with their limits;
no studentized residual or Cook's distance) and of a kernelPls() pipeline
`kernelStatistics` (the exact feature-space leverage and studentized
residual; no T² or Q, so every archetype is "not-assessed").
`modelContributions(dataset, { class })` of a simca() pipeline splits that
class PCA's Q and T² (class-centred, or autoscaled with `scale: true`).

Checked by `tools/check_models.mjs` against PATworks' own
values, `models_patworks.json` (`tools/extract_models_fixtures.py`, pinned to
004e1f4): the NumPy NIPALS XWeights and VIP of all four algorithms
(AbsTol 1e-10, as PLSVIPAlgorithmTest; measured below 1e-14), SIMPLS and
DSPLS scores orthonormal to 1e-13 and coefficients equal to IKPLS's
(RelTol 1e-12), scikit-learn's four "full" / "covariance_eigh" PCA cases
with and without whitening at EcosystemCompanionTest's tolerances (3e-12
components, 2e-12 variances, 2e-11 scores), NumComponents=.95, the NumPy
PLS-DA sampleDiagnostics (RelTol 1e-8, limits 1e-10), the KernelPLS closed
forms, the SIMCA class contributions of AppDiagnosticsTest on iris
(1e-10) and the assertions of PATworks' missing-data tests (applied to
deterministic data: the tests draw theirs from MATLAB's randn), the
rank-deficient TSR rows of `TrimmedScoreRankTest` (reconstruction
[3 2 0 2·10⁻⁴] to 1e-10; its two factor-level cases natively in
`missing.rs`), the results PATworks prints for its lessons beerMissingBands
and beerImputationCheck (`LearnMissingDataTest`, to the printed digits; both
are recipes in [docs/SCRIPT_RECIPES.md](docs/SCRIPT_RECIPES.md)), and gapped
spectra through FeatureSchema, FittedImputer and latentDiagnostics
(`ExportMissingDataTest`, 1e-12); and against
`models_reference.json` (`tools/make_models_reference.py`, NumPy/SciPy from
the papers): NIPALS and textbook SIMPLS on SNV beer (coefficients, weights,
scores, predictions and explained variance to 1e-9, measured 3e-14), NumPy
SVD and eigh PCA (1e-9 and 1e-6; measured 4e-15), EM-PCA, TSR and PMP
(1e-6 and 1e-9; measured 5e-15), TSR with fewer observed variables than
components as the regression on those variables (1e-9; measured 1e-14), the
two lessons' EM iterations, exactly, and their imputed magnitudes and
errors (1e-9; measured 5e-14), PLS2 PLS-DA statistics with SciPy's T²
limits and the Jackson–Mudholkar Q limit (1e-8, 1e-10, 1e-7; measured
5e-15), Rosipal's kernel PLS (1e-8; measured 6e-15), a SIMCA class PCA and
the prediction metrics (1e-9). The scores of the responses
(`transform(dataset, { yScores: true })`: PATworks' pseudo-inverse of the
response loadings) and both blocks that `inverseTransform()` rebuilds are those
of 14 cases of PATworks' `ModelsReferenceTest`, with one response and with
several (RelTol 2e-9). On this machine (shared, Node 22) a PCA of
the 40 SNV beer rows takes about 10 ms and EM imputation of 30 gaps about
0.1 s; at the glucose study's shape (786 × 2729, synthetic) 12 components
take 1.2 s with "full", and PLS with 12 components 90–130 ms (SIMPLS,
DSPLS, IKPLS 1) and 2.8 s (IKPLS 2, which forms X'X).

<!-- wave 8 models: end -->

## Validation: challenge studies, distances, detection, contributions, MCCV

```js
const plain = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
const snvPls = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);

// Challenge a fitted model with one instrument disturbance swept both ways,
// against a prespecified limit (patworks.validation.challengeModel):
const gains = [-0.04, -0.02, 0, 0.02, 0.04];
const ra = await pw.challengeModel(plain, test, "gain", gains, { limit: 0.3, calibration: cal });
ra.summary;       // per size: status, maxAbsChange, rmsep, bias, coverage, numAlarms, numSilentFailures, ...
ra.passingRange;  // [0, 0]: plain PLS fails at 2 % gain; ra.boundaries says why
const rb = await pw.challengeModel(snvPls, test, "gain", gains, { limit: 0.3, calibration: cal });
(await pw.compareChallenges(ra, rb, { names: ["PLS", "SNV + PLS"] })).decision;
// "PLS is disqualified (fails at severity -0.02 inside the mandatory range, despite its lower nominal RMSEP 0.6551 < 0.7922); SNV + PLS is preferred."
// Other disturbances: "shift" (axis units), "offset", "tilt", "broadening" (FWHM), "noise", "combined" ({ combination: { shift: 1, gain: 0.01 } }).

await pw.spectralDistance(test, cal, { method: "spectral-angle" });  // distances[i][j]; also "euclidean", "manhattan", "cosine", "correlation", "mahalanobis"
await snvPls.modelContributions(test);   // per-variable Q and T² amplitudes; row sums are diagnostics()' Q and T²
await snvPls.plsInnerRelations(cal);     // t against u per latent variable ("deflated", "unit-direction", "direct-scores", "projection")
await pw.mccvOutlierMap(4, cal);         // 250 random 80 % splits; flaggedIds, rows[i].category
await pw.detectionPerformance(isPositive, scores, { cohort });  // Youden threshold on the calibration cohort, ROC and PR curves
await pw.pairedClassifierComparison(cvA, cvB, { dataset: classes });  // McNemar on two plsda() cross-validations (or two prediction tables)
```

These port `patworks.validation.challengeModel` and `compareChallenges`,
`patworks.metrics.spectralDistance`, `detectionPerformance` and
`pairedClassifierComparison`, `patworks.diagnostics.modelContributions` and
`plsInnerRelations`, and `patworks.outliers.mccvOutlierMap`, with PATworks'
options (camelCase), defaults, rules and error identifiers:

- **challengeModel** applies each size of the disturbance to the raw
  spectra (sizes sorted, 0 added), predicts every copy with the unchanged
  model (any fitted pipeline, ensemble, conformal model or bias correction:
  anything that predicts the rows of a dataset)
  and judges each size: it fails when its criterion (`MaxAbsChange`, the
  largest |change| from the original prediction, or `MaxRMSEP` against the
  references) exceeds `limit`, its coverage is below `minCoverage`, or a
  prediction is not finite. A shift interpolates linearly on the axis and
  never extrapolates: a lost `requiredChannels` channel makes the size an
  abstention (`edgePolicy: "error"` refuses it), and channels outside
  `requiredChannels` must not move any prediction (checked). Broadening is a
  Gaussian line shape truncated at 8 σ and renormalised at the axis ends;
  combined components apply in the order broadening, shift, gain, offset,
  tilt, noise. With `calibration` (the model's own calibration rows) every
  copy also gets T² and Q against the model's 95 % limits, and failures no
  alarm caught are "silent". The passing range ends at the first size on
  each side that does not pass. `numRepeats` draws the noise again and
  judges a quantile of the repeats. References default to the dataset's
  (`y: null` for none). Of a model of several responses one is judged,
  `response`: its name, or its place counted from 1 as in PATworks (the first
  when not given), with its own references; a channel that is not required must
  move none of them. **compareChallenges** disqualifies a procedure that
  fails any size in the mandatory range, then orders the qualified ones by
  nominal RMSEP. Two challenges of different responses, of models of one or of several, are refused, by their references or,
  without any, by their names, which may differ in capitals unless a model has
  both ("CO" and "Co").
- **spectralDistance** keeps PATworks' scaling safeguards (norms scaled by
  the largest magnitude, binary rescaling before centring and in the
  Mahalanobis geometry, the half-angle formula), so magnitudes from 10⁻²⁵⁰
  to `realmax` give the same answers; a zero (or, for correlation, flat)
  spectrum gives a NaN row or column. Mahalanobis uses the sample covariance
  of `calibration` plus `regularization` times its largest eigenvalue.
- **detectionPerformance** chooses the threshold with the largest Youden J
  on the calibration cohort (ties: the highest threshold), the highest
  sensitivity under `maxFalsePositiveRate`, or takes `threshold`; applies it
  to every cohort, per row and per specimen (`specimenIds`: a specimen's
  score is its largest callable score); no-calls are left out of
  sensitivity and specificity but count in coverage.
- **pairedClassifierComparison** pairs two runs sample by sample (by
  specimen, majority vote of its scans, with `specimenIds`) and gives
  McNemar's exact, mid-p and continuity-corrected chi-square p-values with
  both models' accuracy, balanced accuracy and MCC.
- **modelContributions** splits Q (the residual spectrum) and T² (the
  normalized scores times the orthonormal polar factor of the loadings, with
  N − 1 score variances) over the model-input variables, for `pls()` and
  `pcr()` pipelines, of several responses too, and for `plsda()`, whose PLS is
  that of its class indicators (`check_plsda.mjs` holds the two to each other,
  and the sums to `diagnostics()`); **plsInnerRelations** gives the X and response scores
  of each latent variable of a `pls()` pipeline from the observed responses.
- **mccvOutlierMap** refits the template (a component count, or a pipeline
  ending with `pls()`, `pcr()` or `mlr()`, every step refitted on each
  training subset: the selectors, orthogonal filters, smoothers, `pca()` and
  branches too, on the subset's references and `dataset.groups`) on `numResamples` random subsets of `sampleFraction` of
  the rows or `groups`, records each left-out row's error, and flags rows
  above median + `thresholdZ` × 1.4826 MAD in mean absolute error
  ("y-error-suspect"), error SD ("leverage-sensitive") or both. When no split
  can be fitted it fails with the first cause and the sample's id; PATworks
  returns a map in which every sample is an inlier.

Random numbers: PATworks draws the MCCV splits and the challenge noise from
local `mrg32k3a` substreams with MATLAB's `randn`; neither is reproduced
here. The splits come from MATLAB's `mt19937ar` (`seed`, randperm as the
order of sorted `rand` draws, one split after another), the noise from
consecutive blocks of n × p standard normals, each the inverse normal CDF of
one `rand` (block 2r − 1 the detector noise, 2r the noise component of
repeat r, as PATworks' substreams). The documented properties hold (the
same draws at every size, so the grid order changes nothing; repeat 1 is
the single-repeat study), but the numbers are not PATworks'.

On beer (plain 4-LV PLS against SNV + PLS, gain ±4 %, limit 0.3 % Plato)
plain PLS changes by 4.2 % Plato at 2 % gain and fails both ways; T² and Q
alarm on every test beer, so no failure is silent; SNV + PLS passes the
whole grid. MCCV (250 splits) of a 4-LV PLS flags 9 of the 40 calibration
beers.

Checked: the cases of PATworks' MATLAB tests (`ModelChallengeTest` with its
pinned NumPy port of the silent shift failure: predictions to 10⁻⁹, T² and
Q to PATworks' tolerances; `SpectralDistanceTest`,
`DetectionPerformanceTest`, `ClassificationMetricsTest` with
`classification_metrics_reference.json` (McNemar to 10⁻¹⁰ relative),
`InnerRelationsDataTest`, `ContributionsExpansionTest`'s relations,
`AuditNumericsFixesTest` and `MonteCarloSuiteTest`; errors by identifier;
the test predictors as JavaScript models), and an independent
NumPy/SciPy/scikit-learn/ikpls implementation written from the
definitions (`tools/make_validation_reference.py`) on beer: every distance
(10⁻¹⁰ relative; Mahalanobis 10⁻⁸ with a 926-variable covariance), the
detection threshold and curves, McNemar up to b + c = 10100 (10⁻¹¹), the
contributions and inner relations (10⁻⁹ of the largest value), MCCV on the
documented splits (plain, grouped, SNV + PLS: every statistic to 10⁻⁹ and
every category), and ten challenge studies (gain, offset, tilt, shift with
filled and abstained channels, broadening with edge channels, noise with
repeats, detector noise, combined, MaxRMSEP: predictions to 10⁻⁹, T² and Q
to 10⁻⁸, every status, alarm count and passing range), natively
(`tests/validation_reference.rs`) and through the module and the API
(`tools/check_validation.mjs`).

Cost on the build VM (WebAssembly under Node, a heavily loaded machine): a
gain challenge of the 20 test beers with five sizes and T²/Q 0.2 s; MCCV of
beer with 250 splits 0.4 s.

## Validation, part 2: spectral precision, instrument uncertainty, precision report

```js
// A replicate study: one row per scan; PATworks' column names (or columnMap).
const study = { Material: [...], Preparation: [...], Day: [...], Condition: [...], AcquisitionOrder: [...] };
// or the text of a CSV file with these headings; or nothing (undefined), when the dataset has them as its samples
const rr = await pw.assessSpectralPrecision(scans, study, { model: fitted, targetSD: 0.01, cost: [10, 1] });
rr.components;          // per condition and source: variance spectra (nonnegative), signedVariance, sd, meanVariance, share
rr.response.components; // the same for the predicted result, with bootstrap lower/upper SDs (numSimulations 200)
rr.precision;           // per scope (scan, repeatability, intermediate, reproducibility), preparations and scans
rr.planning;            // SD, floor, scan share, cost of every preparations x scans design at `scope`
rr.recommendation[0].decision;  // "More scans help: 4 scans per preparation meet the target (SD 0.008474)."
rr.averagingCheck; rr.contrasts; rr.design; rr.exclusions; rr.byMaterial;  // byMaterial: true for the per-material breakdown
const report = pw.writeSpectralPrecisionReport(rr);  // { html, files: { "index.html", "settings.json", "components.csv", ... }, tables }
const u = await pw.propagateSpectralUncertainty(fitted, test, { noiseSD: 0.001, shiftSD: 0.5, baselineOffsetSD: 0.002, multiplicativeSD: 0.002 });
u.totalAnalyticalSD; u.intervalLower; u.components.shiftSD; u.summaryTable;
```

These port `patworks.validation.assessSpectralPrecision`,
`writeSpectralPrecisionReport` and `propagateSpectralUncertainty`, with
PATworks' options (camelCase), defaults, rules and error identifiers:

- **assessSpectralPrecision** pools every pair of scans of one material and
  condition by the factors they share (Preparation, Day, Analyst,
  Instrument, Lab), regresses the mean half squared difference of each
  pattern on the factors that differ, pair-weighted (signed components) and
  under nonnegativity (MATLAB's `lsqnonneg`), at every wavelength and for
  every predicted response. Aliased factors are NaN and named in
  `design.sources`, scopes are estimable only where the layout separates
  them, reused nested labels are refused (`NestedIdentity`), and exclusions
  (a reason, non-finite values, missing IDs) are traced. The averaging check
  pools the variance of means of consecutive rescans in acquisition order;
  contrasts subtract the baseline condition on the materials both share; the
  planning grid and recommendation follow PATworks' rules (floor, required
  scans, cost-optimal scans per preparation `sqrt(s2_scan cp / (s2_prep
  cs))`, the suggested design, the decision text). The model is a fitted
  pipeline (predicting every used scan) or p x q coefficients; it is never
  refitted. Intervals are the parametric bootstrap of PATworks' draw order;
  `spectralIntervals` adds them at every wavelength (the same draws, so a
  channel equal to a response gets its interval).
- **writeSpectralPrecisionReport** returns the report instead of writing a
  folder: PATworks' index.html (recommendation, design notes, the summary
  tables with N/E for not estimable, the list of evidence files),
  settings.json and the CSV tables under PATworks' file names, for a script
  to download. `await` it with `includePlots: true` for a page with a figure per
  condition and its tables inside it: `save(report.name, report)` puts the
  [pictures](#pictures-in-a-report) in. (PATworks' default is true; here a promise
  would break scripts that read the report at once.)
- **propagateSpectralUncertainty** perturbs every spectrum (detector noise,
  a second-order Taylor shift along the axis, baseline offset and tilt,
  multiplicative gain), predicts every copy with the unchanged model in
  batches of at most `maxBatchRows` rows, and reports the mean, SD, bias,
  percentile interval and the SD of each perturbation alone (up to 250
  copies each).

Random numbers: the bootstrap uses MATLAB's `mt19937ar` stream with
PATworks' seed and draw order, but each standard normal is the inverse
normal CDF of one `rand` rather than MATLAB's `randn`; the propagation
draws from one `mt19937ar` stream in a documented order (all copies of the
total study, then each decomposition study; per copy the shifts, gains,
offsets and slopes of its rows, then the noise column by column) instead of
PATworks' `mrg32k3a` substreams per batch, so its draws do not depend on
`maxBatchRows`. Point estimates, scopes, planning and decisions match
PATworks exactly; intervals and propagated SDs are statistically equivalent
but not the same numbers.

Checked: spectral_precision_reference.json, the NumPy port PATworks pins
its estimator to (crossed, negative and drift cases: components, scopes,
averaging, pairs and patterns at AbsTol 1e-10 / RelTol 1e-9, as
SpectralPrecisionTest), and every hand case of SpectralPrecisionTest
(closed forms of the balanced nested study 2, 7, 28, 112, the projection
b' Sigma b through b = [2, -1], drift, aliasing, inadequate replication,
row order and the join on ids, exclusions, condition contrasts, planning
with cost and targets, spectra only, 3000 channels, ByMaterial and
homogeneity, spectral intervals and their equality with the response
bootstrap, the aliased scan term, reused labels, the report's file list;
errors by identifier), MonteCarloSuiteTest's relations for the
propagation (SNV removes a constant offset to below 1e-9); and an
independent NumPy/SciPy implementation written from the definitions
(`tools/make_precision_reference.py`: explicit pair enumeration,
`scipy.optimize.nnls`, the documented bootstrap and propagation streams,
ikpls PLS): components and bootstrap intervals of three studies, one a
48-scan replicate study built from beer with a 4-LV PLS (1e-10 absolute,
1e-9 relative; 1e-7 relative through the fitted pipeline, whose
predictions differ from ikpls's by rounding), and the propagation on the
beer test set and MonteCarloSuiteTest's design (mean and interval 1e-9
relative, SDs 1e-8; 1e-6 through the fitted pipeline), natively
(`tests/precision_reference.rs`) and through the module and the API
(`tools/check_validation.mjs`).

Cost on the build VM (WebAssembly under Node, a loaded machine): the
48 x 926 beer replicate study with a PLS pipeline and 200 bootstrap draws
50-90 ms; 16 x 3000 channels 0.3-0.7 s; at the glucose study's shape (786
x 2729, 14 materials, 131 preparations, 27 days) 0.7 s without draws, 0.6 s
with a coefficient model and 200 draws, 1.2 s with spectral intervals of 20
draws. Propagation of the 20 test beers with 100 copies and four
decomposition studies through a PLS pipeline 0.2-0.3 s.

<!-- ---- wave 7: scalers, row normalisers, fixed baselines -->
## Scalers, PQN, normalisation reports, GroupCenter and imputation

```js
// Column scalers and row normalisers are pipeline steps: those that learn from
// the data are refitted on every training fold of crossValidate.
const tpl = pw.pipeline(pw.pqn(), pw.pls({ components: 4 }));            // or pw.minMaxScale(), pw.vastScale({ center: "mean", scaling: "vast" }), ...
const cv = await pw.crossValidate(tpl, cal, { folds: 5 });
pw.subsetSNV({ variables: [400, 401, 402 /* ... */] });                   // 0-based columns, or a mask
pw.blockScale({ variableGroups: Array.from(cal.axis, (x) => (x < 1300 ? "a" : "b")) });  // equal total variance per block
pw.constantBaseline({ start: 1100, end: 1110 });                          // axis values (nm), inclusive
pw.referenceBaseline({ reference: background, scaleReference: true, start: 1050, end: 1150 });

// Fit steps on calibration spectra and apply them to new ones:
const scaler = await pw.fitSteps([pw.minMaxScale({ featureRange: [-1, 1] })], cal);
const scaled = await scaler.transform(newSpectra);

// What a row normaliser did to each scan, without stopping at a bad one:
const report = await pw.normalizationReport([pw.pqn()], newSpectra, { fitOn: cal });
report.scans;     // [{ originalRow, scanId, bandSet, rawDivisor, divisor, action, needsReview, reason }]
report.bandSets;  // [{ bandSet, indices, columns, coordinates, weights }]

// Group (batch, instrument) centring and missing values, as fitted objects:
const centre = await pw.groupCenter({ mode: "within", pooledScale: true }).fit(cal, { groups: lots });  // default cal.groups
const centred = await centre.transform(newSpectra, { groups: newLots });
const imputer = await pw.fittedImputer({ strategy: "median" }).fit(gappyCal);                         // NaN = missing
const filled = await imputer.transform(gappySpectra);
```

These port `patworks.preprocessing.MinMaxScaler`, `VastScaler`,
`PoissonScaler`, `BlockScaler`, `FeatureModeScaler`, `PQN`, `SubsetSNV`,
`CenteredVectorNormalizer`, `ConstantBaseline` and `ReferenceBaseline` as
pipeline steps (`pw.minMaxScale`, `vastScale`, `poissonScale`, `blockScale`,
`featureModeScale`, `pqn`, `subsetSNV`, `centeredVectorNormalize`,
`constantBaseline`, `referenceBaseline`, or `pw.step("PQN", ...)`), and
`normalizationReport`, `GroupCenter` and `FittedImputer`, with PATworks'
option names (camelCase or as in MATLAB), defaults, checks and error
identifiers:

- **MinMaxScaler** maps each variable to `featureRange` (default [0, 1]) from
  its calibration minimum and maximum (a range below 10 eps divides by 1),
  optionally clipped. **VastScaler** subtracts a calibration `center`
  ("median", default; "mean", "none") and divides by a `scaling`: "none"
  (default), "sample-std", "mad", "iqr" (linear between order statistics),
  "range", "maxabs", "rms", "level" (the mean), "vast" (sd²/mean; van den
  Berg et al. 2006) or "log-decay" (`exp(-position / decayConstant)`); a
  zero scale divides by 1. **PoissonScaler** divides by `sqrt(|mean| + offset)`,
  the offset `offsetPercent` % (default 3) of the largest calibration level,
  per variable or (`dimension: "samples"`) per spectrum with the offset from
  the calibration rows. **BlockScaler** centres and divides each block of
  variables (`variableGroups`, one label per variable, numbers or text) by the
  square root of its summed sample variances, so every block has total
  variance 1 (Westerhuis et al. 1998). **FeatureModeScaler** treats each row
  as an array of `featureShape`, unfolded column-major as MATLAB's
  `reshape`, scales each level of `mode` (1-based) by a calibration "rms",
  "sample-std" or "poisson" scale and subtracts each sample's fiber mean or
  median (Bro and Smilde 2003).
- **PQN** (Dieterle et al. 2006) divides each spectrum by the median of its
  quotients to a reference (the median of the L1-normalised calibration
  spectra, or `reference`) over the `variables` whose reference value
  exceeds `relativeTolerance` times the largest; a non-positive or
  non-finite factor is an error (`InvalidDilution`). **SubsetSNV** is SNV
  with the mean and sample standard deviation (N − 1) of the selected
  `variables`; **CenteredVectorNormalizer** centres on their mean and divides
  by their length; a flat spectrum is an error (`FLAT_SPECTRUM`, PATworks'
  id `ZeroNormalizationScale`, naming its row) unless `zeroScale: "zero"`.
- **ConstantBaseline** subtracts each spectrum's mean over `start`..`end`
  (axis values, inclusive, either order; with `positionUnits: "index"`
  0-based inclusive indices; default the first two variables).
  **ReferenceBaseline** subtracts `reference`, or with `scaleReference` the
  reference scaled to each spectrum by least squares over `start`..`end`
  (axis values inclusive; 0-based index `start` and exclusive `end`, -1 = to
  the end; default all); a near-zero reference norm there is an error.
- Fitting: MinMax, Vast, Poisson, Block, FeatureMode with a scaling, and
  PQN without a given reference learn from the calibration rows (refitted
  per fold); the others treat each spectrum alone. Their fitting code is in
  the extras module, so a pipeline, `crossValidate` or `fitSteps` with one of
  them loads it first, and `pw.preprocess` with one of them returns a
  promise.
- **fitSteps(steps, dataset)** takes every step that needs no reference
  values, alone or in a chain: these scalers, the smoothers and baselines,
  EPO and GLSW, `spaSelector`, `vipSelector` and `srSelector`,
  `groupCenterStep` and grouped GLSW (on `dataset.groups`), PCA, branches,
  and `fittedImputerStep`, behind which the spectra may hold NaN. `kept` and
  `outputAxis` say which variables came out, `warnings` those of the filters.
  OSC, OPLSFilter, DirectOrthogonalization, EISC (unless given
  `constituentSpectra`), OPLEC and the other selectors learn from the
  references: they are refused (`INVALID_OPTION`), use a pipeline.
- **normalizationReport(steps, scans, { step, fitOn, scanIds,
  absDivisorLimits })** fits `steps` (a step, a list, a pipeline template,
  or a fitted pipeline of any kind: regression, `plsda()`, `simca()`,
  `knn()`, `discriminantAnalysis()`, `cls()` / `pacls()`,
  `knnRegression()` or a wave-7 regressor, or `fitSteps`) on `fitOn`, carries the scans through
  the steps before the 0-based `step` (their axis too: a step's own `axis`
  is compared after a `selectRange`), and reports each scan's raw and applied divisor,
  action ("divide", "use unit divisor", "return zeros", "reject"), reason and
  band set (RNV: one per distinct lower tail), plus the normalised scans
  (NaN where rejected). Scans with NaN or infinite values are rejected and
  the others reported; a divisor that is zero, non-finite or outside
  `absDivisorLimits` (default [0, Infinity]) is flagged. Normalisers:
  vectorNormalize, rangeNormalize, snv, rnv, msc, emsc, bandNormalize,
  peakNormalize, subsetSNV, centeredVectorNormalize, pqn and
  poissonScale({ dimension: "samples" }); others are refused
  (`NormalizationMethod`). Unfitted steps are fitted on `fitOn`, by default
  the scans' own finite rows. A fitted source is reported with its fitted
  state. Its scans, and `fitOn` when given, must be on the axis it was
  fitted on (`AXIS_MISMATCH`, `FeatureMismatch` for another width), as its
  own predict and transform require: row-wise steps depend on that axis too
  (selectRange's columns, bandNormalize in axis units). When a step up to
  `step` learns from the calibration rows (PQN, MSC, EMSC, the column
  scalers), `fitOn` is required and must be exactly those rows: same ids in
  the same order, same axis, finite (`NON_FINITE` otherwise), and the same
  raw spectra, checked against a 128-bit digest (MurmurHash3 x86_128 of the
  values as float64, not cryptographic; −0 counts as 0, and the array type
  of `X` does not matter) of the calibration spectra that every one of
  those fitted sources keeps; a row scaled by −1 or 2, which
  MSC and EMSC would map to the same output, is refused (`INVALID_OPTION`).
  Refitting on them gives the same state, as fitting is deterministic. With
  row-wise steps only, `fitOn` is not needed. A disposed fitted source is
  refused (`STALE_HANDLE`); `fitSteps(...).disposed` tells. Other fitted
  objects (ensembles, SBC, di-PLS, multi-block, conformal, transfer and
  `pw.fitStep` results) are refused (`UNSUPPORTED_MODEL`), and steps that
  are chain items (selectors, orthogonal filters, the baselines and
  smoothers of `pw.fitStep`) `INVALID_OPTION`, naming the step.
- **groupCenter({ mode, pooledScale, unseenGroup })** subtracts from each row
  its group's calibration mean ("within") or the centroid of the group means
  ("centroid"), optionally divided by the pooled within-group standard
  deviation; `unseenGroup: "centroid"` lets a group absent from calibration
  use the centroid (default an error, `UNSEEN_GROUP`). Groups are explicit:
  `dataset.groups`, or `{ groups }` at fit and transform; only the
  calibration rows' values are learned. `inverseTransform` undoes it.
- **fittedImputer({ strategy, allMissing, fillValue })** fills NaN with the
  calibration column means ("mean"), medians, `fillValue` ("constant"), or
  by linear interpolation along each spectrum's axis ("interpolate", the
  nearest observed value at the ends); an entirely missing calibration
  column (or row, for "interpolate") is an error unless `allMissing:
  "constant"`. Infinite values are refused.

On beer (40 calibration rows, five venetian folds, 4 LV) PQN gives RMSECV
1.332 and RMSEP 0.633 % Plato, SubsetSNV on 1100–1300 nm 0.664 and 0.468,
MinMax 0.993 and 0.551 (SNV: 1.186 and 0.792); see the recipe in
[docs/SCRIPT_RECIPES.md](docs/SCRIPT_RECIPES.md).

Checked: every case of PATworks' tests of these classes that does not need
MATLAB's random numbers or an unported class (`CenteringScalingTest`,
`NormalizationReportTest`, `BaselineTest`, `RemainingBaselineTest`,
`AxisAndBugFixesTest`, `AxisFromDataTest`, `EcosystemCompanionTest`,
`MissingDataExpansionTest`, `MissingDataTest`; 67 step, 24 report, 6
GroupCenter and 13 imputer cases with their tolerances and error
identifiers), the 11 chemotools cases of `ConstantBaseline` and
`ReferenceBaseline` in `upstream_reference.json` and scikit-learn's
MinMaxScaler numbers in `ecosystem_reference.json` (worst difference
2.8·10⁻¹⁴); and an independent NumPy reference written from the
definitions on beer spectra: 101 step configurations (among them
VastScaler "level" and "vast" on columns with a negative mean, and a MinMax
column whose range, 4 eps, is below the 10-eps floor), 14 reports with a
flat and a NaN scan (reasons compared, "zero divisor, nonfinite normalized
output" included; one after a `RangeSelector`, one on index-axis scans),
GroupCenter, the imputer, and the RMSECV of five scaler +
PLS pipelines refitted per fold (NIPALS there), to 6·10⁻¹⁴ of max(1, |value|)
(limit 10⁻¹²) and 3·10⁻¹⁴ relative for the RMSECV (limit 10⁻⁹), natively
(`tests/scalers_reference.rs`) and through the module and the API
(`tools/check_scalers.mjs`).

Timings: on beer (40 × 926) a 5-fold cross-validation with 1–10 LV takes 10–20 ms with
MinMax or Vast scaling and about 40 ms with PQN (a median per spectrum); at
the glucose study's shape (786 × 2729) about 1.0–1.4 s with MinMax and 3.4–3.7 s
with PQN, and a PQN report of all 786 scans 0.7–0.8 s (WebAssembly under
Node on the build VM).
With the main line, the scaler steps run in the extras module's chain
beside selectors, orthogonal filters and smoothers (before or after them),
in front of any model (`pls()`, `pcr()`, the wave-7 regressors,
`knnRegression()`, `cls()`, the classifiers), and in every place that runs
plain steps in the extras module: `gridSearch`, `permutationTest`,
`bootstrapPLS` / `bootstrapPCA`, `splitConformal`, `batchMonitor`,
`selectSamples`, the deletion refit, `screenPLS`, the interval searches,
SPORT views, `mccvOutlierMap` and PLS-DA's cross-validation;
`tools/check_scalers.mjs` checks that cross-validation equals a fit per
fold and that each of these runs.

<!-- ---- end wave 7 scalers -->

<!-- ---- wave 8: preprocessing completions -->
## Inverse transforms, GroupCenter and FittedImputer steps, VIPSelector and SRSelector steps

```js
// Undo a fitted scaler (PATworks' inverseTransform), with the factors it needs:
const pqn = await pw.fitSteps([pw.pqn()], cal);
const factors = await pqn.dilutionFactors(newSpectra);                     // one per row
const back = await pqn.inverseTransform(await pqn.transform(newSpectra), { factors });
(await pw.fitSteps([pw.minMaxScale()], cal)).inverseTransform(scaled);     // MinMax, Vast, Block: no factors
poisson.scaleFactors(rows);  poisson.inverseTransform(y, { rowFactors });  // PoissonScaler, dimension "samples"
fm.fiberCenters(rows);       fm.inverseTransform(y, { centers });          // FeatureModeScaler

// GroupCenter and FittedImputer as pipeline steps, refitted on every training fold:
const lots = new pw.Dataset({ ...cal, groups: lotOfEachRow });             // the dataset's groups
const cv = await pw.crossValidate(pw.pipeline(pw.groupCenterStep({ pooledScale: true }), pw.pls({ components: 4 })), lots, { folds: 5 });
const gappy = await pw.pipeline(pw.fittedImputerStep({ strategy: "median" }), pw.pls({ components: 4 })).fit(calWithNaN);
await pw.imputedCrossValidate(pw.pipeline(pw.pls({ components: 4 })), calWithNaN, { folds: 5 });
fitted.prepSteps;   // [{ kind: "GroupCenter", groupNames, groupCounts, groupMeans, centroid, scale } | { kind: "FittedImputer", statistics, missingCounts } | ...]

// The selection of a fitted PLS as a step (not refitted; cross-validation refused):
const model = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
const onVip = await pw.pipeline(pw.vipSelector(model, { threshold: 1 }), pw.pls({ components: 4 })).fit(cal);
pw.srSelector(model, { threshold: 2, center: true });
```

These complete the partly ported `patworks.preprocessing` and
`patworks.featureSelection` pieces (Rust: `prep_completions.rs`, the chain
items in `supervised_pipeline.rs`; all in the extras module):

- **inverseTransform** of a fitted MinMaxScaler (`(Y − offset) / scale`;
  clipping is not undone, as in PATworks), VastScaler and BlockScaler
  (`Y · scale + centre`, PATworks' `ColumnAffine`), PoissonScaler (`Y · scale`
  per variable; per sample `Y · rowFactors`, which `scaleFactors` of the
  original rows gives, and `rowFactors` in variable mode is
  `UnexpectedRowFactors`), PQN (`Y · factors`, its `dilutionFactors`) and
  FeatureModeScaler (the fiber centres added back, then the level scales;
  the centres are required unless its `center` is "none"). They are methods
  of `pw.fitSteps([step], data)` (fitted steps of exactly that one scaler),
  with **scaleFactors** (a Float64Array per variable, or per row in
  dimension "samples"), **dilutionFactors** (per row; a non-positive or
  non-finite one is `InvalidDilution`) and **fiberCenters** (a Float64Array
  per row: the location of each scaled fiber, in MATLAB's unfolding order).
- **groupCenterStep({ mode, pooledScale, unseenGroup, groupField })** is GroupCenter in
  a pipeline: the group means (and pooled scale) are learned from the rows
  it is fitted on, in `crossValidate` and `gridSearch` from each training
  fold's rows with their `dataset.groups`; mode "within" centres every row by
  its own group's mean, at predict too (a group absent from the fit is
  `UnseenGroup` unless `unseenGroup: "centroid"`; no groups,
  `MissingGroupLabels`). It goes before every model. In mode "within" a
  cross-validation that holds out whole groups therefore stops, and says so.
  With `groupField` the groups are a column about the samples
  (see "Steps that read columns about the samples").
- **fittedImputerStep({ strategy, allMissing, fillValue })** is FittedImputer
  in a pipeline: as the first step before any model it lets `fit`, `predict`
  and `crossValidate`, and a fitted `pls()`, `pcr()` or `mlr()` pipeline's
  `transform`, `score` and `predictionDiagnostics` (PATworks' Pipeline
  transform, score and diagnostics) and `latentDiagnostics` (reference, test
  and validation rows), take spectra with NaN, the fill values
  learned in each fit (each training fold). `gridSearch`, `randomSearch` and
  `nestedValidate` take such spectra too: a candidate that starts with the
  imputer is scored as `crossValidate` scores it, any other fails alone.
  So do `plsPathSearch`, `plsdaPathSearch`, `screenPLS`, `permutationTest`,
  `splitConformal`, `predictionEnsemble` (the imputer in every member),
  `bootstrapPLS`, `bootstrapPCA` and `selectSamples`, for all but `permutationTest` an extension of this port
  (see *Differences from PATworks*). The interval searches take the step but,
  as in PATworks, complete spectra only, and so do `mccvOutlierMap`,
  the deletion refit and `batchMonitor`.
  Infinite values are still
  refused (`InvalidMissingData`), and so are missing reference values (but see
  [missingY](#several-responses)). The
  diagnostics whose PATworks functions take finite matrices only
  (`sampleDiagnostics`, `studentizedResiduals`, `regressionInfluence`, `cooksDistance`, `modelContributions`,
  `plsInnerRelations`, `limitOfDetection`) refuse NaN spectra
  (`NON_FINITE`), as PATworks does. **imputedCrossValidate(template,
  data, { imputer, ...crossValidate's options })** runs that
  cross-validation for a template without the step, with any model of
  `crossValidate` (default imputer: column means). Put the imputer before
  `groupCenterStep()`: the other order refuses gaps, as PATworks'.
- **vipSelector(fitted, { threshold })** and **srSelector(fitted, {
  threshold, center })** are VIPSelector and SRSelector as pipeline steps:
  the VIP of the fitted `pls()` or `plsda()` pipeline (computed when the step is made) or
  the selectivity ratio of the rows reaching the step on its regression
  vector (of a `plsda()` on those of all classes, of several responses on those of all), variables strictly above `threshold` kept (`fitted.selectors`,
  `prepSteps` give the choice and scores). The rows reaching the step must
  have the model's width (`FeatureMismatch`). Cross-validation is refused
  before every model (`patworks:modelSelection:FittedTemplate`), as PATworks
  refuses it: the model saw every row. `plsda()`, `simca()`, `knn()` and
  `discriminantAnalysis()` pipelines take them as the regression pipelines
  do, for a fit and its predictions.

On beer (40 calibration rows, five venetian folds, 4 LV) GroupCenter with
three made-up lots gives RMSECV 1.295 and RMSEP 0.713, the imputer with 1 %
of the values missing 1.461 and 0.749, PLS on the 220 variables with VIP
above 1 RMSEP 0.672 (the recipe in
[docs/SCRIPT_RECIPES.md](docs/SCRIPT_RECIPES.md)).

Checked: PATworks' own cases (`CenteringScalingTest`: VastScaler's inverse
for all ten scalings and with zero scales, PoissonScaler both dimensions
with `scaleFactors`, BlockScaler, PQN's `dilutionFactors` and inverse,
FeatureModeScaler's `fiberCenters` and inverse on a 4×3×2 cube and without
a shape, fold-local GroupCenter means in a cross-validated pipeline;
`EcosystemCompanionTest`: MinMaxScaler's inverse on scikit-learn's data;
`MissingDataExpansionTest`: imputedCrossValidate against manual fold fits
and the fold's imputer statistics; `ModelSelectionTest`: VIP and SR scores
of the analytic example as pipeline steps; `CrossValidationTest`: the
FittedTemplate refusal), 29 cases at the tests' tolerances (worst
difference 2.8·10⁻¹⁴, MinMaxScaler's 2·10⁻¹³ limit; most exact); an
independent NumPy reference on beer spectra (12 inverse transforms and
their factors, worst 4·10⁻¹³ absolute on dilution factors near 1800, limit
10⁻¹² max(1, |value|); RMSECV and test predictions of GroupCenter and
FittedImputer pipelines refitted per fold, NIPALS there, worst 2·10⁻¹⁴
relative, limit 10⁻⁹; VIP and SR scores, the kept variables exactly, and
predictions, worst 10⁻¹⁴ relative, limit 10⁻⁹); and cross-validation equal
to the pipeline fitted on each fold's training rows (worst 9·10⁻¹⁶, limit
10⁻¹² max(1, |value|)); the errors and their identifiers. Natively in `tests/prep_reference.rs`, through the API in
`tools/check_prep.mjs`.

Timings (WebAssembly under Node on the build VM, 5 folds, 10 LV): on beer
GroupCenter + PLS and imputedCrossValidate take about 10 ms, as plain PLS;
at the glucose study's shape (786 × 2729, synthetic data) 0.45 s with
GroupCenter and 0.58 s with the imputer (0.43 s plain), and PQN's fit,
dilution factors and inverse of all 786 rows 0.66 s.
<!-- ---- end wave 8: preprocessing completions -->

### What a step says and learned

```js
const fitted = await pw.pipeline(pw.osc({ numComponents: 1 }), pw.standardScale(), pw.pls({ components: 2 })).fit(cal);
const filtered = await fitted.preprocessed(fresh, { steps: 1 });   // the spectra behind osc(), a dataset
fitted.stepDetails;                                                // [{ step: 1, op: "StandardScaler", mean, scale }]

const smooth = await pw.fitStep(pw.whittaker({ lambda: "gcv" }), cal);
const { lambdas, criteria } = await smooth.details(fresh);         // one lambda per spectrum; its criterion on the whole grid
```

- **Warnings.** A divisor that is zero in `rnv()`, `peakNormalize()` or
  `bandNormalize()`, a variable without a scale in `paretoScale()` and a value
  at or below 0 where `pw.convertIntensity()` wants a reflectance or a transmittance (below 0 for
  Kubelka-Munk) are named in `warnings` of `pw.fitSteps`, of a fitted pipeline
  and of `predict()`, and in `rowWarnings` of fitted steps, with the sample, as
  PATworks warns of them. The numbers are the same as without. A conversion that
  gives no finite number is refused, with the value and its place. `pw.preprocess()` returns
  spectra alone; `crossValidate()`, the searches and `domainInvariantPls()` do not say it.
- **`fitted.preprocessed(dataset, { steps })`** (PATworks' `transformThrough`)
  gives the spectra after the first steps as they were fitted, also behind
  filters that learn from the references. All steps before the model unless given.
- **`stepDetails`** has what the column scalers, MSC, EMSC, PQN and a
  `whittaker()` with one lambda learned, by PATworks' names.
  `inverseTransform` takes `standardScale()`, `paretoScale()` and `meanCenter()` too.
- **`pw.fitStep(pw.whittaker(...))`** tells the lambda: `properties.FittedLambda`
  (null when each spectrum has its own) and `details()` (`selectLambda`).

`node tools/check_prep_details.mjs` holds these to the values and warnings of PATworks'
tests (`tools/extract_prep_details_fixtures.py`), the criteria (1e-9) and what was learned
(1e-12) to NumPy on beer (`tools/make_prep_details_reference.py`), and the filtered spectra to the
model: with its coefficients they give its predictions.

## Repeat scans: cosmic rays, detector noise, Hampel details

Raman detectors count photons, and now and then a cosmic ray adds a spike to
one scan. With two or more scans of the same material the spike can be told
from a narrow band: it is in one scan only. These three functions are repairs
and measurements before modelling, not pipeline steps, because a repair needs
the other scans of its group. They take dark-corrected counts, not absorbance.

**removeCosmicRays**

```js
const fix = await pw.removeCosmicRays(dataset, {
  groups,                  // required: one text or number per row; the name of a column ("SampleID"); true: the dataset's own groups
  method: "auto",          // "pair" for two scans, "replicates" for more; "ubs" must be asked for
  threshold: 5,            // limit of the standardised excess of one scan over the others
  gain: 1, readNoise: 5,   // counts per electron; the read noise as an SD (or readVariance, or sigNu, a variance)
  // noiseModel,           // or both from estimateDetectorNoise
  width: 1,                // channels added on each side of an event
  maxEventWidth: 5,        // a wider event is left for review
  maxNoiseRatio: 3, maxFlagFraction: 0.05, // beyond them the scans do not follow each other: GlobalMismatch
  offset: true,            // an offset between the scans as well as a scale, where they have the structure to tell
  saturationLevel: Infinity, detectOnly: false,
  scanIds,                 // the order inside a group; default the row order
  onProgress,              // ({ stage: "groups", done, total }) after each group
});
```

- `groups` is always asked for. A batch may hold different specimens, and
  comparing those would "repair" chemistry.
- Repeat scans in one table: `fromTable(text, { repeatedIds: "number" })`, then
  `groups: "SampleID"`, and after the repair
  `fix.dataset.average({ by: "SampleID" })` for one spectrum per sample.
- `fix.dataset`: the repaired copy, with the repair noted in
  `source.repairs`. When nothing is replaced its `X` is the same array, except
  with `onProgress` or in the first call, which loads the extras module and
  `web/scans.js`: the call then works on a copy taken when it began.
- `fix.scans`: one entry per row with `row, id, group, method, scale, offset,
  offsetFitted, noiseRatio, flagged, replaced, review` (channels),
  `disposition` (`unchanged`, `corrected`, `flagged` with `detectOnly`,
  `review`, or `incomplete` for a scan alone) and `reason`.
- `fix.events`: one entry per run of channels with `row, id, group, method,
  first, last, peak, firstAxis, lastAxis, peakAxis, width, peakScore,
  repairFirst, repairLast, action, reason, donors`. Of a scan with
  `GlobalMismatch` it lists the ten highest; `scans[i].review` counts the
  channels of all of them.
- `reason` says why an event, or a whole scan, was left as it is:

  | Reason | For | Meaning |
  |---|---|---|
  | `BroadEvent` | an event | wider than `maxEventWidth`: more likely a band that only this scan has |
  | `DonorFlagged` | an event of a pair | the other scan has an event at the same place |
  | `DonorSaturated` | an event of a pair | the other scan is saturated there |
  | `NoCleanDonor` | an event of three or more | no other scan is free of events and saturation in every channel to be replaced |
  | `GlobalMismatch` | a scan | it differs from its group by more than `maxNoiseRatio` times the noise, or in more than `maxFlagFraction` of the channels: other material, a lost laser, or a gain or read noise that is too low |
  | `ScaleNotPositive` | a group | no positive scale leads from one scan to the other, as with an empty scan |
  | `TooFewChannels` | a group | fewer than 3 channels that no scan saturates |
  | `IncompleteGroup` | a scan | it is alone in its group, so there is nothing to compare it with |
- `fix.changes`: typed lists of equal length, `row, column, original,
  replacement, donor, donorCount, replaced`.
- `fix.inspect(row)`: `limit, score, flagged, replaced, review, replacement`
  of one scan over all channels. It compares the group again, and refuses when
  a value of the group was changed since (`STALE_HANDLE`).
- `fix.thresholds` lists what was used; `fix.warnings` names groups with scans
  in more than one role, groups whose offset could not be fitted, and a noise
  that looks too low: scans with `GlobalMismatch` and a noise ratio over 1.5.
- A noise ratio near 1 says that `gain` and the read noise are right. Far
  above 1 the limit is too low and good channels are flagged.
- The scans of a group may differ by one scale and one offset, nothing else. A
  background that changes while the bands stay, as when fluorescence fades
  under the laser, is neither. If its level changes between the scans by about
  20 % or more, a real narrow band can look like a cosmic ray and be cut; a
  very sharp one now and then from about 10 %. That holds with several bands
  too, and with 3 to 5 scans as with two. Often no warning says so, and the
  noise ratio stays near 1. Subtracting the dark signal does not help. Look at
  the events with `detectOnly` first: a hit where the other scans have a band
  is suspect.
- Two scans of a weak spectrum on a level background do not show whether they
  differ by a scale or by an offset. The line then goes through zero, with a
  warning. That is right for scans that differ in laser power or exposure. If
  the scans also have an offset, subtract the dark signal first: a strong
  narrow band can otherwise be taken for a cosmic ray.
- `"ubs"` (two scans) is the upper-bound-spectrum rule that PATworks keeps as
  history. It has no offset and no score.
- Repaired scans share values. Take the repeatability of the measurement from
  the raw scans, and keep the scans of one material in one role. To keep them
  in one fold too, make the materials the groups of the dataset and hold out
  whole groups:

  ```js
  const repaired = new pw.Dataset({ ...fix.dataset, groups: groups.map(String), groupName: "material" });
  const cv = await pw.crossValidate(template, repaired, { method: "groups" });
  ```

**estimateDetectorNoise** gives the variance of one scan at *L* counts,
gain · L + read variance.

```js
const dark = await pw.estimateDetectorNoise(darkScans);  // two or more, at the exposure of the samples
const noise = await pw.estimateDetectorNoise(repeats, {
  method: "photonTransfer",         // repeat scans of stable materials at several levels
  groups,                           // default: all rows are one group
  dark: dark.meanDark,              // subtracted first
  readVariance: dark.readVariance,  // fixed; without it both numbers are fitted
});
const fix = await pw.removeCosmicRays(dataset, { groups: samples, noiseModel: noise });
```

The spectra are a dataset, a list of rows, or `{ X, rows, cols }`. The frozen
result has `method, gain, gainSE, readVariance, readVarianceSE, readNoise,
readVarianceFixed, degreesOfFreedom, acquisitions, channels, used, meanDark,
flagged, spread, fit, curvature, scaleCheck, threshold, saturationLevel,
assumptions, warnings` and `points()`, which lists every group and channel
with its level, variance, fitted value and the reason it was left out. From
darks the gain is NaN, and `removeCosmicRays` then uses its own `gain`. Each
warning starts with its code: `Curvature`, `ScaleVariation` (a flickering
source makes the gain too large), `GainNotPositive`, `GainUncertain`,
`ReadVarianceNegative`, `ManyExcluded`, `NotConverged`.

**hampelDespike** is the step `pw.hampel()` with the list of what it changed:
`{ dataset, replaced: [{ id, row, column, axis, original, localMedian,
robustSigma }] }`. It looks along the axis of one scan, so it cuts narrow
Raman bands as well as spikes: from the narrow band of PATworks' own test it
takes over 1,800 counts. With repeat scans use `removeCosmicRays`.

Checked by `tools/check_raman.mjs` against PATworks' own tests of the three
functions (23 situations, the four stored cases of `"ubs"`, dark scans and
photon transfer) and an independent NumPy reference
(`tools/make_raman_reference.py`; groups of 2 to 6 scans, limits, scores,
events and donors). All of these spectra are simulated; MATLAB was not run.
In Node on a busy machine, 1,000 scans of 4,000 channels took 4 s in pairs and
16 s as one group (not measured on an iPad). The three add 81 kB to the extras
module (27 kB gzipped); `web/scans.js`, which loads with the first call, is
10 kB gzipped.

## Steps in branches: ColumnTransformer, FeatureUnion, PCA and band features

<!-- composed steps (wave 10): begin -->

```js
const pls = pw.pls({ components: 4 });
// Different steps for different regions: [name, step, columns].
const regions = pw.columnTransformer([
  ["low", pw.msc(), { start: 1100, end: 1500 }],                                              // a range on the axis, both ends in
  ["high", [pw.savgol({ window: 11, polyOrder: 2, derivative: 1 }), pw.snv()], { start: 1600, end: 1800 }],
]);                                                                                           // { remainder: "passthrough" } keeps the other columns, at the end
await pw.crossValidate(pw.pipeline(regions, pw.standardScale(), pls), cal);                   // every branch refitted in every training fold

// Several treatments of the same spectra, side by side: [name, step].
const both = pw.featureUnion([
  ["bands", pw.spectralBandFeatures({ bands: [[1150, 1250], [1650, 1750]], measures: ["area", "height"] })],
  ["scores", [pw.snv(), pw.pca({ numComponents: 3 })]],
]);
const fitted = await pw.pipeline(both, pw.standardScale(), pls).fit(cal);
fitted.features;                       // [{ name: "bands__Band1_area", branch: "bands", column: null, axis: null }, ..., { name: "scores__pca0", ... }]
const vip = await fitted.vip();        // vip.scores, and vip.names to read them by
fitted.keptColumns; fitted.outputAxis; // null: these features stand at no wavelength

// PCA scores for a classifier, and PCA(k) then MLR, which is PCR(k):
pw.pipeline(pw.snv(), pw.pca({ numComponents: 3 }), pw.discriminantAnalysis());
pw.pipeline(pw.snv(), pw.pca({ numComponents: 4 }), pw.mlr());

// Classes: every combination of stages before PLS-DA, ranked by the balanced error.
const screen = await pw.screenPLSDA({ scatter: [null, pw.snv()], shape: [null, both] }, [1, 2, 3], classedCal);
```

These port `patworks.compose.ColumnTransformer` and `FeatureUnion`,
`patworks.decomposition.PCA` and `preprocessing.SpectralBandFeatures` as
steps of a pipeline, and `modelSelection.screenPLSDA`.

- **Branches.** A branch does one step, a list of steps (or a
  `pw.stepChain()`), another composite, `"passthrough"` or `"drop"`. Each is
  fitted on its own columns of the rows the composite is fitted on, so
  everything in it that learns (a mean spectrum, scores, a selection, a
  filter) is learned again in every training fold. The outputs stand side by
  side in the order of the branches; two branches may share columns. A name is
  a letter, then letters, digits or `_`, at most 63 in all; MATLAB's keywords
  (`end`, `for`, …) and `remainder` are refused.
- **Columns** of `columnTransformer`: 0-based indices, a mask, `"all"`,
  `{ start, end }` on the axis or a list of ranges and, behind a step that
  computes features, their names. The columns are those that reach the step,
  not always those of the dataset.
- **Scale the features.** In PLS, PCA and distances the branch with the
  largest or the most columns weighs most: 900 wavelengths beside four band
  areas leave the areas next to no say. Put `pw.standardScale()` behind the
  composite, or scale inside the branches; `standardScale` gives each column
  the same weight, so the wide branch still has more of it in all.
- **Names, not wavelengths.** `fitted.features` lists what reaches the model:
  `name` (`branch__x12` for a column, `branch__pca0`, `branch__Band1_area`;
  without the prefix with `prefixFeatureNames: false`), the `branch`, and the
  `column` of the dataset and its `axis` value where the feature still is one
  (null for a score or an area). After such a step `keptColumns` is null, and
  so is `outputAxis` unless every feature stands at a wavelength. `vip()`,
  `selectivityRatio()`, `modelContributions()` and `coef` have one value per
  feature, in that order, with `names`: draw them as bars by name, not along the
  spectrum, on which two features may share a wavelength and others have none.
- **Where they run.** `fit`, `predict`, `crossValidate`, `gridSearch`,
  `randomSearch`, `nestedValidate`, `permutationTest`, `splitConformal`,
  `predictionEnsemble`, `plsPathSearch`, `plsdaPathSearch`, `screenPLS`,
  `screenPLSDA`, `mccvOutlierMap`, the deletion refit, `batchMonitor`,
  `selectSamples` and `fitSteps`, before every model, and
  `bootstrapPLS` / `bootstrapPCA` when no branch computes scores or selects.
  A rule for a step holds in a branch as it does outside: what learns from the reference
  values is refused before a classifier, a selector before a bootstrap, and
  the message names the branch.
- **Refused, by name** (`UNSUPPORTED_PIPELINE`, or `INVALID_OPTION` where the
  place takes options): the interval searches and `cls()` / `pacls()` with
  given `pureSpectra` behind computed features, which stand at no wavelength;
  `preprocess()`, which runs plain steps only; a PCA before a bootstrapped
  model, whose components may change sign or order between resamples;
  `pca({ missingX: "em" })` as a step (put `pcaImputerStep()` first, which
  fills the gaps as it does, or `fittedImputerStep()`).
- **The order of steps.** A step behind a composite sees the joined columns as
  one row of numbers: a derivative or a baseline there runs across the seams
  between the branches, and across scores and areas as though they were
  neighbours. Put such steps before the composite or in a branch. Behind
  features without a wavelength (`outputAxis` null) a position in nm is refused
  (`INVALID_STEP`, `patworks:preprocessing:NoAxis`), not read as a column
  number: `start`, `end` and `point` of `selectRange`, `bandNormalize`,
  `peakNormalize`, `constantBaseline` and `referenceBaseline`. With
  `positionUnits: "index"` they count the joined columns from 0. The widths of
  `gaussianSmoother`, `snipBaseline` and `topHatBaseline` are numbers of
  columns there. Steps that need a rising axis fail (with PATworks' id): band
  features always behind computed features, axis smoothers when the regions
  stand out of order. EPO and GLSW with nuisance spectra are refused behind any
  of the four steps (`patworks:preprocessing:ExternalWidth`); in a branch their
  spectra are cut to its columns.
- **screenPLSDA** is `screenPLS` for `dataset.classes`: the same stages, plans
  and options, `errorTolerance` (0.02 above the lowest balanced error, or
  `"1se"`) in place of `rmsecvTolerance`, and `choose` "fewest-components" or
  "lowest-error". Each model has the error, balanced error and accuracy on all
  rows and out of fold; rank, Pareto front and sweet spot use the balanced
  error, in which every class counts alike, and the ratio RMSECV / RMSEC. The
  folds are stratified on the classes: five, or as many as the smallest class
  has rows; `folds` and `splitSeed` change their number and the draw.
  `method: "venetian"` or another, `blockSize` or `foldIds` gives other folds
  (a class that is then missing from a training set fails the model); `splits`
  gives any design, as in `screenPLS`; `groups`
  gives venetian folds of whole groups, stratified ones with
  `method: "stratified"`. The result records which folds it used: `method`,
  `folds`, `splitSeed` and `foldIds` (`seed` is that of the random draw, as in
  the options). The lowest of many errors is partly luck, so score the chosen
  model on samples the screen has not seen.

`tools/check_compose.mjs` compares the steps with the scikit-learn values of
PATworks' own tests (largest difference 1.1·10⁻¹⁶; PCA 7.1·10⁻¹⁵), the
cross-validations of six pipelines on beer with a NumPy implementation
(9.1·10⁻¹⁴) and each fold with its parts fitted by hand (no difference), and
shows that a held-out row moves no other prediction of its fold.
`tools/check_contract.mjs` puts every step in a branch before `pls()` and
`plsda()`: where it runs, the cross-validation equals the refit by hand and
the same step without the branch, bit for bit. `tools/check_screen_plsda.mjs`
compares three screens of 30 models with NumPy, those that choose the channels by
the VIP of the classes in every fold among them (a fourth has no model to rank,
in both), and each of the 48 models of another screen with `crossValidate`.
On `splits` (repeats, hold-outs, time windows, own lists) `tools/check_searches.mjs`
holds both screens to NumPy (every statistic, with weights too, the ranks, the
sweet spot by one standard error, each row's last prediction: limit 10⁻¹¹), to
`gridSearch` (10⁻¹²) and `screenPLS` to PATworks' `AuditModelFixesTest`, its two
responses together and each by itself.

What it costs on beer (40 × 926, 5 folds, Node on a shared 4-core machine
under load, so rough): MSC and a derivative on two regions 14 ms, against
10 ms for MSC alone; SNV beside a derivative, 1852 columns, 15 ms; SNV, PCA(4)
and MLR 13 ms, against 11 ms for PCR(4); four band measures and MLR 2 ms; a
`screenPLSDA` of 4 pipelines × 6 counts 38 ms.

<!-- composed steps (wave 10): end -->

## Process monitoring: batch monitor, control charts, Kalman filter, alignment

Ports of `patworks.monitoring.BatchMonitor`, `ResidualControlChart`,
`kalmanFilter`, `kalmanModel` and `alignMeasurements`. Each has a form for
data that arrive one at a time, which gives the same numbers as the batch
form, bit for bit (`tools/check_monitoring.mjs` checks every one).

```js
// Is a new batch still like the calibration? (spectra, or batch trajectories
// unfolded one batch per row, as in Nomikos & MacGregor's batch MSPC)
const monitor = await pw.batchMonitor({ numComponents: 3, confidence: 0.99, preprocessing: [pw.msc()] }).fit(cal);
const report = await monitor.compare(batch);  // q, t2, qExceeded, t2Exceeded, psi, standardizedMeanShift, flags
const live = monitor.stream();
live.push(spectrum);                           // { index, q, t2, qExceeded, t2Exceeded, alarm }
live.summary();                                // PSI, mean shift, flags of the spectra so far

// EWMA and CUSUM of prediction residuals (one column per response, null = missing)
const chart = pw.residualControlChart({ lambda: 0.2 }).fit(referenceResiduals, { target: 0 });
const out = chart.update(newResiduals);        // ewma, limits, cusumPositive/Negative, alarms; out.chart continues
const checks = chart.stream();
checks.push(0.12);                              // one check: { row, ewma, …, alarm }

// Kalman filter, fixed steps or irregular times (seconds or Dates)
const r = await pw.kalmanFilter(z, { model: pw.kalmanModel("randomWalk", 0.01), H: 1, R: 0.04, x0: 2, P0: 1, times, initialTime: 0 });
const k = pw.kalmanStream({ model: pw.kalmanModel("constantVelocity", 0.01), H: [1, 0], R: 0.04, x0: [1, 0.5], P0: [[1, 0], [0, 1]], initialTime: 0 });
k.push(1.1, 0.5);                               // { priorState, state, covariance, innovation, gain, updated, … }

// Which scans represent each offline sample (transport lag, window, causality)
const a = await pw.alignMeasurements(scans, samples, 10, { lag: 35, causal: true, values: predictions });
a.matched;       // per sample: correctedTime, windowStart/End, numScans, coverage, status, reason, usableFrom
a.availability;  // per prediction time: the reference values already usable, and those pending
```

- **`batchMonitor`** learns from the calibration rows only: the optional
  preprocessing chain (any step that learns no reference values, on the
  dataset's groups if it reads them; branches, `pca()` and nuisance spectra
  too), each variable's mean and
  sample SD (an SD of 0 becomes 1), a PCA of the standardised rows with
  `min(numComponents, n − 1, p)` components, histogram bins at the
  calibration quantiles, and empirical limits. With `limitMethod:
  "crossvalidated"` (default) the Q and T² limits are the
  ⌈c(n + 1)⌉-th smallest of the held-out distances (the smallest rank k with
  k/(n + 1) ≥ c, so 0.55 of 99 is the 55th), each row scored by a
  preprocessing, standardisation and PCA fitted without it (leave-one-out
  up to 200 rows, else 20 interleaved folds); `"resubstitution"` takes the
  ⌈cn⌉-th in-sample distance. PATworks' fallbacks (too few rows for a
  held-out residual; a held-out fit with a degenerate component) are kept,
  with its warning text in `monitor.warnings`, after the SingletonGroups
  warning of an EPO or GLSW step. `compare` gives per spectrum
  Q, T² and flags, and per variable the population stability index (PSI,
  smoothed by `pseudoCount`) and the mean shift in calibration SDs, with
  batch flags (`psiThreshold`, `meanShiftThreshold`). The flags are
  descriptive: no p-values, and PSI depends on the batch size. A stream
  checks each spectrum as `compare` does and keeps only running sums and
  bin counts (not the spectra or their distances), so its memory and the
  cost of `summary()` do not grow with the number of spectra. Behind
  `groupCenterStep()` the groups of new spectra are read by name, from the
  dataset at `compare` and from the third argument of
  `stream.push(spectrum, id, group)`. Behind `pca()` take as many components
  as it has: autoscaled scores are uncorrelated with SD 1, so that fewer
  directions of them are not determined (in PATworks neither).
- **`residualControlChart`** standardises each response by its reference SD
  around its target (the reference mean, or `target`), and charts the EWMA
  with its exact start-up variance (limit `limitMultiplier` SDs of the EWMA)
  and a two-sided tabular CUSUM (`allowance` k, `decisionInterval` h). A
  missing residual pauses its response; an alarm does not reset the chart.
  `update` leaves the chart as it was and returns the next one in `chart`,
  as PATworks' value semantics do.
- **`kalmanFilter`** predicts, then corrects with the observed channels of
  each row (a row with none only predicts), with the Joseph-form covariance
  update and a Cholesky solve, every covariance symmetrised; PATworks'
  checks (sizes, symmetric positive semidefinite `Q`, `R`, `P0` within
  `tolerance`, non-singular innovation covariance, strictly increasing
  times) with its identifiers. With `times`, `F` and `Q` are functions of
  the interval in seconds, or `model: pw.kalmanModel("randomWalk" |
  "constantVelocity", q)`, the exact discretisation of white noise of
  density q. `finalState` continues a run: the continued run equals one run.
- **`alignMeasurements`** takes scans and samples as lists of rows or
  objects of columns with PATworks' column names (any case: `runId` or
  `RunID`); times are numbers in `timeUnit` or Dates throughout. A sample
  at time t matches the scans of its own run in [t − lag − w/2, t − lag +
  w/2) (with exposures, those overlapping it), with equal or overlap
  weights, `minScans` and `minCoverage` for adequate support, and reasons
  for every unmatched sample. With `causal: true`, a calibration result is
  usable by a prediction at time t only when it was available and its last
  scan ended strictly before t.

Checked against PATworks' own tests (`BatchMonitorTest`,
`ResidualControlChartTest`, `KalmanFilterTest` with its two NumPy fixtures,
`MeasurementAlignmentTest`; transcribed by
`tools/extract_monitoring_fixtures.py`, which quotes the MATLAB lines it
takes each case from) at their tolerances, and against an independent
NumPy/SciPy implementation (`tools/make_monitoring_reference.py`) on
synthetic process data: 30 normal batch trajectories (3 variables × 40
times, unfolded) and batches with a drift, a step and a noise increase; a
spectral run with MSC, monitored spectrum by spectrum; residual series with
a drift, a step and more noise, with gaps; Kalman filters on fixed and
irregular steps whose `F(dt)` and `Q(dt)` come from Van Loan's matrix
exponential rather than the closed forms; and two alignments with gaps,
exclusions, exposures and causal availability. The worst differences are
1·10⁻¹³ relative (Q, T², PSI; two different SVDs), 4·10⁻¹⁵ (charts),
3·10⁻¹⁴ relative (Kalman covariances against PATworks' fixture) and
1·10⁻¹⁵ (alignment weights), and every flag, bin count, status and
identifier agrees. The false-alarm design of `BatchMonitorTest` (3 factors,
60 variables, 40 rows, 95 %) on the port's own random stream gives about
3–5 % for cross-validated limits and 28 % (Q) and 12 % (T²) for
resubstitution, inside the test's bands.

<!-- wave 7: adaptation group -->
## Adaptation, registration, variogram, kernel test and NAS

Ports of `patworks.adaptation.TransferOrthogonalProjection`,
`DynamicOrthogonalProjection`, `CanonicalCorrelationTransfer`,
`LoadingSpaceStandardization`, `SpectralRegistration`,
`PiecewiseSpectralRegistration`, `MetadataFunctionTransformer` and
`checkMetadataFunction`; `patworks.monitoring.variogram`,
`kernelTwoSampleTest` and `replayReferenceRun`;
`patworks.detection.fitNetAnalyteSignal` and `applyNetAnalyteSignal` (Rust:
`transfer_projection`, `lss`, `registration`, `variogram`,
`kernel_two_sample`, `net_analyte`, `reference_run`; the metadata functions
are JavaScript). All are in the extras module.

```js
// Transfer by orthogonal projection: remove the instrument directions from
// every spectrum, refit the model on projected calibration spectra.
const top = await pw.transferOrthogonalProjection({ basis: "differences", numComponents: 5 })
  .fit({ primary: std1, secondary: std2 });
const model = await pw.pipeline(pw.pls({ components: 4 })).fit(await top.transform(cal));
await top.withModel(model).predict(secondaryTest);
// DOP: no paired standards; the calibration and a few new samples, each with reference values.
const dop = await pw.dynamicOrthogonalProjection({ numComponents: 2 }).fit({ primary: cal, secondary: fewNew });
// CCA: map secondary spectra into the primary space (the primary model unchanged).
const cca = await pw.canonicalCorrelationTransfer({ numComponents: 5 }).fit({ primary: std1, secondary: std2 });

// Spectra measured at any temperature, standardised to a reference temperature.
const lss = await pw.loadingSpaceStandardization({ numComponents: 3, referenceTemperature: 30 })
  .fit(design, { sampleIds, temperature });          // the same samples at several temperatures
const at30 = await lss.transform(spectra, { temperature: measuredTemperatures });

// Axis registration against a reference (needs dataset.axisUnit); in a pipeline: see "Steps that read the axis".
const reg = await pw.spectralRegistration({ maxShift: 2 }).fit(cal);
const { data, shifts } = await reg.register(test);
const piecewise = await pw.piecewiseSpectralRegistration({ anchorWindows: [[1030, 1070], [1130, 1170]], maxShift: 5 }).fit(cal);

const v = await pw.variogram(contents, { relative: true });            // nugget, sill, range, sampling errors
const k = await pw.kernelTwoSampleTest(oldSpectra, newSpectra, { numPermutations: 199 });
const nas = await pw.fitNetAnalyteSignal(references, blanks, { evaluationBlanks });
const s = await pw.applyNetAnalyteSignal(nas, newSpectra);               // signal, signalToError
const step = pw.metadataFunction({ func: (x, m) => pw.scaleByFactor(x, m.dilution), metadataFields: "dilution" });
// What could a reference-scan calibration have predicted at each scan of a run?
const run = await pw.replayReferenceRun(intensities, scans, library, initial, assays, { minAssays: 4, predictionWindow: 1 });
run.predictions;   // one row per scan and analyte: version, componentScore, rawPrediction, prediction, status
run.calibrations;  // one row per calibration version: firstScanRow, slope, intercept, assayIds
```

- **TOP, DOP and CCA** are transfer methods like DS, PDS and SST (above):
  `fit({ primary, secondary })`, `transform`, `map()`, `withModel`,
  `describe()` / `pw.refitTransfer` (bit for bit), `dispose`; their fitted
  properties are in `transfer.details` (`xLoadings`, `singularValues`,
  DOP's `virtualStandards` and `effectiveKernelScale`, CCA's
  `canonicalCorrelations`, `weights`, `loadings`). TOP (Andrew and Fearn
  2004) removes X P P' with P from the two instruments' mean standard
  spectra (`basis: "means"`, one direction) or from the SVD of the paired
  differences (`"differences"`, default 2); DOP (Zeaiter et al. 2006) from
  new-minus-virtual differences, each virtual standard the Gaussian-kernel
  average in the response of the calibration spectra (`kernelScale`, or
  Silverman's rule); directions at or below max(max(n, p)·eps(s₁),
  10⁻¹²·s₁) are dropped, as PATworks' `differenceBasis` does. CCA (Fan et
  al. 2008) keeps `numComponents` principal components of each instrument's
  centred standards and `numCanonical` canonical pairs (all by default), and
  warns `RankDeficientStandards` when an instrument has fewer. TOP and DOP
  transform spectra of either instrument; refit the model on transformed
  calibration spectra before `withModel`.
- **`loadingSpaceStandardization`** (Chen, Morris and Martin 2005): the
  level-averaged designed spectra by an uncentred SVD, loadings per level,
  a polynomial of `polynomialOrder` in the scaled temperature per loading
  element, and x + x pinv(P(t)') (P(ref) − P(t))'. Every sample must be
  measured at every level (`levelTolerance` merges nearly equal
  temperatures); replicates are averaged; `referenceTemperature` defaults to
  the median level; outside the designed range `extrapolation` is "error"
  (`OUT_OF_RANGE`), "warn" (`fitted.standardize()` returns the warning) or
  "allow". Sample labels are strings or numbers (default `design.groups`).
- **`spectralRegistration`** searches `searchPoints` shifts in ±`maxShift`,
  refines between the best one's neighbours with MATLAB's `fminbnd`
  (ported step for step) on mean-centred unit-length profiles, and reads
  each spectrum at axis + shift on the axis without `maxShift` at each end;
  `register()` adds `shifts`, `objective` and `atBoundary`.
  **`piecewiseSpectralRegistration`** finds one peak or dip per window
  (MATLAB's `islocalmax` with `MinProminence` and flat regions, refined by a
  parabola), interpolates the displacement between anchors, and refuses an
  unresolved anchor in `transform` (`UNRESOLVED_ANCHOR`); `register()` gives
  NaN rows and each anchor's status ("matched", "missing",
  "outside-bound", "ambiguous") and candidates instead.
- **`variogram`** of a list of numbers (or one series per column): V(j),
  the nugget (a line through the first `nuggetLags` points, zero when
  negative), sill, range, and Gy's systematic, stratified and random
  sampling-error variances, exact for the broken line; masses, spacing and
  increments as PATworks.
- **`kernelTwoSampleTest`**: the unbiased MMD² with a Gaussian kernel
  (pooled median distance by default), specimen averaging, PATworks'
  pairwise-distance route, memory limit and tie rule; with
  `numPermutations`, a permutation p-value (see Differences).
- **`fitNetAnalyteSignal`** returns the model as plain data (keep it in a
  recipe); its axis is recorded when the inputs are datasets and checked by
  `applyNetAnalyteSignal` (`patworks:io:FeatureAxis`).
- **`metadataFunction`** / **`checkMetadataFunction`**: your own JavaScript
  function as a step whose values come with each call (`transform(data, {
  metadata })` passes only the declared `metadataFields`; X and y are
  reserved), or one of the helper names "subtractReference",
  "divideByReference", "scaleByFactor", "addOffset" (or the pw function
  itself). The call convention is read from the function's parameter count
  and checked at fit without calling it; nothing is evaluated from text.
  `checkMetadataFunction` runs it once and checks the result
  (`OUTPUT_CONTRACT`). In a pipeline it is `metadataFunctionStep`, which
  reads columns about the samples (below).
- **`replayReferenceRun`**: each scan's differential absorbance
  −log10(X / reference) on the library channels (`libraryVariables`,
  checked against `scanAxis` / `libraryAxis` when given), scored by
  unconstrained least squares on the library (PATworks' CLS
  `Algorithm="ls"` projector, refused below full rank); with
  `spectralMethod: "centered-gradient"` library and scans are centred,
  differentiated along the channel positions and centred again. Each
  analyte's prediction is slope · score + intercept; calibration assays
  refit both (`minAssays`, at least 2) from the first scan after their
  matched scan (`anchorScanId`, else the last scan at or before
  `sampleTime`) and their `availableTime`; evaluation assays, missing
  results and unknown availability never do; `predictionWindow` (odd) gives
  the end point of a line through the trailing raw predictions after the
  first refit. Tables are lists of row objects or objects of columns (names
  ignore case), times numbers or Dates; the result's tables are lists of
  rows with PATworks' statuses ("awaiting reference", "invalid intensity",
  "too few assays", "indistinguishable anchor scores", …).

Errors carry PATworks' identifiers in `details.id` (codes: `TooManyComponents`
is `COMPONENTS_UNAVAILABLE`, `MissingTemperature` `MISSING_TEMPERATURE`,
`IncompleteDesign` `INVALID_DESIGN`, `UnresolvedAnchor` `UNRESOLVED_ANCHOR`,
`KernelMemory` `TOO_LARGE`, `UnresolvedNAS` `UNRESOLVED_NAS`, `RunClock`
`INVALID_TIME`, `RunID` `INVALID_LABELS`, `RunGrid` `AXIS_MISMATCH`).

Checked (`cargo test` `tests/adaptation_reference.rs`,
`tests/reference_run_reference.rs`, `tools/check_adaptation.mjs` through
the WebAssembly modules, 388 checks): 68 hand cases of PATworks' tests
(`AdvancedTransferTest`, `AuditModelFixesTest`, `AxisAndBugFixesTest`,
`LoadingSpaceStandardizationTest`, `RegistrationHandoffExpansionTest`,
`PiecewiseRegistrationTest`, `KernelTwoSampleTest`, `VariogramTest`,
`NetAnalyteSignalTest`, `ReferenceRunTest`, `AdaptationTest`) and the 13 chemotools cases of
`metadata_validation_reference.json`, transcribed by
`tools/extract_adaptation_fixtures.py` (which quotes the MATLAB lines), at
the tests' tolerances and with their error ids: worst differences 1.4·10⁻¹⁴
(transfer, AbsTol 10⁻¹⁰), 6.7·10⁻¹⁶ (LSS, 10⁻¹⁰ to 10⁻¹²; spectra at the
reference temperature returned bit for bit), shifts and displacements within
the tests' 0.012 axis units, 2.2·10⁻¹⁶ (kernel), 1.8·10⁻¹⁵ (variogram),
2.2·10⁻¹⁶ (NAS), 3.6·10⁻¹⁵ (reference run, AbsTol 10⁻¹² to 10⁻¹⁵; versions,
statuses, matched scans and the windows' contributors exactly). The
reference-run assertions on `traceRunPrediction` (not in this group) are
checked on the replay's own rows; the cases with `SpectralWindow` 3 and 9
are not (LOESS not ported) and check that it is refused. The assertions of the tests whose data come from MATLAB's
`randn` (`AdvancedTransferTest`'s paired instruments) are checked on the same
construction drawn by NumPy: projections idempotent and orthogonal, the
Eckart–Young residual, DOP's kernel averages and Silverman width, and each
method at least halving the spectral difference and the RMSEP. Against an
independent NumPy/SciPy reference (`tools/make_adaptation_reference.py`:
TOP, DOP and CCA by other formulas, LSS by `lstsq` and `polyfit` on drifting
bands, registration by SciPy's bounded Brent and `find_peaks`, the variogram
by nested quadrature, MMD² by `cdist`, NAS by the pinv projector, the
reference run by `lstsq`, `polyfit` and MATLAB's `gradient` as its help
defines it on 30 scans with 22 assays of every status): worst 9.2·10⁻¹⁵
(transfer, tolerance 10⁻⁹), 1.1·10⁻¹⁵ (LSS), 2.9·10⁻¹² (registration shifts,
tolerance 10⁻⁴), 3.5·10⁻¹⁸ (variogram), 2.4·10⁻¹⁵ (kernel, the same
p-values), 2.8·10⁻¹⁶ (NAS) and 2.1·10⁻¹⁴ (reference-run predictions,
tolerance 10⁻⁹; scores 1.6·10⁻¹⁵, tolerance 10⁻¹²). On beer (40 + 20 spectra of 926 variables,
Node on a shared VM): the kernel test of calibration against test beers with
999 permutations takes about 15 ms (p > 0.01: one population), registering
the 60 beers with `maxShift` 4 about 70 ms, replaying them as one run of
intensities with three library rows and ten assays about 5 ms. At the
glucose study's shape
(786 × 2729, synthetic): the kernel test of two halves with 199 permutations
about 4 s (the 786 × 786 distances), registering all 786 spectra about 3 s,
TOP or CCA from 30 standards and transforming the 786 under 0.6 s, replaying
786 scans of 2729 channels with five library rows and 60 assays about
0.15 s. The group adds about 142 kB to the extras module (50 kB gzipped) and
45 kB to its bindings.

Not ported from this group: `replayReferenceRun`'s `SpectralWindow` above 1
(MATLAB's `smoothdata` LOESS, whose window weights and end handling are not
published: refused with `UNSUPPORTED_OPTION`), its `LibraryModel` (a CLS
object) and `traceRunPrediction` (what it filters out of a replay is in the
result's `predictions`, `calibrations` and `assays`).
<!-- end of wave 7: adaptation group -->

## Monitoring view

`web/monitor.html` (the link *Monitoring* in the workbench's masthead; *Back
to the calibration workbench* returns) is a separate view for a time-ordered
sequence of spectra, often live, rather than a calibration. Its three cards
call the API above in workers of their own (`web/monitor-worker.js`, one per
card), so the view stays usable. A card runs its jobs one at a time in the
order asked (a file opened during a fit waits for it); *Stop* ends the
running job at once, even while the engine is still loading, and drops the
waiting ones; a worker that fails to load or crashes is replaced on the next
run. The files opened are read in the worker and stay on the device. Each
card has an example built from beer, a *Code* panel with the same `pw.*`
calls (run it in the workbench's script cell with the same files attached),
a table of the values behind its charts, and a CSV export (one header line,
numbers at full precision, flags `1`/`0`, ids escaped as in *Export*). Text
from files (ids, file names, response names and units, MRSpectra labels,
study names, messages) is only ever shown as text, never as HTML. The
workbench's blind mode holds here too (below); nothing here enters the
blind-mode or curation logs.

- **Blend end point.** Scans from one CSV (one spectrum per row, in
  acquisition order) or instrument files (JCAMP-DX, SPC, OPUS, MRSpectra),
  ordered by the acquisition time each file records (equal times by file
  name, numbers compared as numbers, then position in the file) or by file
  name; the summary names the order used. Times come from the files or from
  a CSV's value column, in the unit its header gives (s, ms, min, h; none
  means seconds), converted to seconds (refused, and a result already shown
  hidden, while that column may hold blind references, see below); with a largest gap a block spanning
  a longer step is invalid. Options: block size, statistic (mean, pooled,
  largest SD), % RSD (only without preprocessing: after SNV or a derivative
  block means are near zero), threshold, consecutive blocks, window, and
  row-wise preprocessing only (none, SNV, derivatives, detrend, RNV), so
  live and batch see the same numbers. The chart shows each block's value
  at its last scan (log scale optional), the threshold, invalid blocks and
  the end point, with the definitions written out. *Replay scan by scan*
  feeds the scans one at a time, each preprocessed on its own, through
  `movingBlockStream` at a chosen pace, drawing the chart as it grows (at
  most once per frame), then compares it with `movingBlockSD` on the whole
  run and says whether every block and the end point agree. The example
  (the recipe's simulated blend) ends at scan 21.
- **Predict new spectra, and control charts.** The calibration is the bundled beer study or
  spectra with references fitted with simple settings (preprocessing, the
  window, which opened spectra set to their whole axis and which is never
  narrower than 10 variables, PLS or PCR, a number of components or the
  lowest RMSECV of 1–10, venetian, contiguous, k-fold or leave-one-out
  cross-validation, or none; calibration rows only), or a file from *Save
  analysis* (versions 1 to 3, and version 4 when it needs no more than the
  van der Voet rule, the later preprocessing steps, the steps of a recipe, columns
  chosen in the page and gaps filled at opening; a file that needs a
  split chosen in the page, PLS-DA or another model of a recipe is refused, saying so):
  its settings (window, preprocessing, model and components, folds,
  excluded samples and variable ranges; excluded ids not in the study are
  named as ignored) are fitted again on its study (beer, or the same spectra
  files, recognised by the SHA-256 the file names; other files are refused),
  and every saved cross-validated prediction is compared (a file whose
  predictions are not all numbers is not compared). A refit that does not
  reproduce the file is flagged on the calibration, on the chart and in the
  chart's CSV. Where a step of a recipe reads the batch of every sample
  (`GroupCenter`), the calibration rows get the batches that the file holds,
  also those given in the page, and the sequence needs a column of batches of its
  own. Spectra whose columns were chosen in the page are read with those columns, and the
  view names them. (Opened here without an analysis, a file with several columns
  that could be the reference values or the batches is sent to the workbench, which has the list.) The
  sequence (a CSV, or instrument files with an optional
  reference table) is predicted on the calibration's window and axis (never
  resampled; axis units that differ are refused).
  - **Which predictions to trust** (`patworks.app.Predict`). Each new row is
    flagged when T² is above the new-row limit, Q above its limit, or the
    prediction outside the range of the calibration's reference values; a
    select adds the alarms of the EWMA or the CUSUM. The reason is written
    as PATworks writes it (`T² 14.6 > 11.7; Q 0.136 > 0.097`). A check that
    cannot run says so and flags nothing. The predictions over the
    calibration range, T² against Q with the calibration rows and both
    limits (log axes when every value is above 0), and a table of every row
    share one mark: tap a point or a row, or *Next flagged* (key F; Esc
    clears it), which goes round.
  - **Gaps.** An analysis of spectra whose gaps were filled at opening gets
    them filled here in the same way, or by its own first step where a recipe
    has one; a file whose gaps are others than those saved is refused. New
    spectra with gaps are then filled likewise: every row says how many
    (*3 gaps filled*, and `gaps_filled` in both CSV files), the
    text above names the longest gap and any range that no new spectrum has.
    Only the calibration's window counts. A spectrum without any value there
    is refused, as are gaps for every other model: it never learned from filled spectra.
  - With two or more references, RMSEP, bias, SEP, R², N, the references' SD
    and RPDP (that SD divided by RMSEP), from `regressionStatistics`.
  - *Download predictions and flags*: per row the prediction, reference,
    residual, T² and Q with their limits, the range, one flag per check
    (empty when it did not run), the reason, the order, and the row in the
    file. *Download accuracy*: the statistics in one row.
  - Order: a CSV column headed time, date, order, sequence, acquired or
    timestamp (a unit may follow) is taken as the order, and any other
    column can be chosen; it is then not read as the references. The
    references are the one other column that can be (not text, not counting
    the rows, not headed as an order, group or class); with several, choose
    one under *Reference column*, or none. A header that two columns have is
    refused for either. The columns not read are named.
    The calibration and blend cards have no such choice: their CSV has one
    value column. Order values are
    finite numbers, or ISO dates or date-times (no zone means UTC) drawn in
    hours from the first; a missing one is refused, naming its line. Rows
    are listed, charted and exported in that order, ties in file order.
    Instrument files keep their order by acquisition time or name.
  - Without cross-validation the charts are referenced on the fit's own
    residuals, which are narrower, so they alarm sooner; the page, the chart
    and its CSV say so. A number of components must then be given.
  - **Blind.** References that the workbench hides stay hidden here: those of
    a study whose test set is blind, recognised by the same file (SHA-256),
    or because one of the new spectra equals, value for value at every axis
    point the two have in common (at least 5, so cropped and thinned copies
    too; a gap on either side says nothing), a spectrum of the calibration's study or of beer. A file counts
    as hidden when it is so with any choice of columns, and whichever column
    is taken as the references here. An analysis that was saved blind keeps
    the references of its study hidden unless this browser has a record of the study with
    those very columns, shown. *Keep the references hidden* does it
    for any file. The references are then dropped inside the worker, for the
    whole sequence, so no residual, statistic, EWMA, CUSUM or code made from
    them exists in the page or its files (`references_hidden` is 1); T², Q,
    the range and charts on your own set point remain. Charts already shown
    go as soon as the study becomes blind, also from another tab, and so do
    charts ordered by a column that could be the references, blends timed by
    one, and calibrations fitted to them; a result that arrives after that is
    not shown. A table's cell that is not a number is quoted in the error
    only while nothing is hidden. With the box ticked, the sequence card names
    the line and column alone; with any study blind in the workbench, every
    card does. An error already on the page loses the cell then. A file
    whose workbench split is blind is refused as a calibration (its test
    rows are among the file's calibration rows), as is one holding beer's
    hidden test spectra, and while blind only a
    column named as an order can order the rows. The states are read from
    this browser's workbench records. Not recognised, so tick the box: a
    copy with a changed digit in every spectrum (a conversion or a
    rounding), and a changed copy of another blind file than beer or the
    calibration's own. The blend card has no box: do not choose a value
    column of such a copy for its times.
  - With references, the residuals (prediction − reference) are charted:
    EWMA and two-sided CUSUM (`residualControlChart`) referenced on the
    cross-validated residuals of the calibration rows (target 0, their SD as
    the scale), as the recipe does; the streaming chart is checked check by
    check. The page notes that these residuals are optimistic when the
    number of components was chosen by the lowest RMSECV, or when
    replicates or neighbours in time fall on both sides of a fold (venetian
    blinds), and the charts then alarm more often than nominal.
  - Without references, no EWMA or CUSUM is drawn by default: the
    cross-validated residuals measure the prediction error only, while
    predictions also move with the real variation between samples, so a
    chart of prediction − calibration mean on that scale alarms on an
    unchanged process. Given the user's own set point and process SD (the
    spread of the predicted value in a stable period), the view charts
    (prediction − set point) / SD on a reference of SD exactly 1 and says
    the scale is the user's.
  - Hotelling T² and Q of every new spectrum (`fitted.diagnostics`) are drawn
    as ratios to their limits: T² against the F limit for a new sample; Q
    against the Jackson & Mudholkar limit, which comes from the
    calibration's own (in-sample) residuals: new spectra of an unchanged
    process exceed it more often than 1 − confidence (5 of the 20 unchanged
    test beers at 95 %). The library has no cross-validated Q limit for a
    fitted regression model (the batch monitor's cross-validated limits are
    for its own PCA); the page and the CSV say which limit is which.

  The examples: the test beers, then again with references 1.5 % Plato lower
  (no alarm in the unchanged checks 1–20; both charts alarm at checks 22–24),
  and the same spectra with a band added at 1200 nm and no references (every
  one beyond the Q limit; no EWMA or CUSUM).
- **Batch monitor.** Reference spectra (all their rows, any number of
  batches) and a new batch, each from a CSV or instrument files, through
  `batchMonitor` with preprocessing, window, components, confidence,
  cross-validated or resubstitution limits, bins and the PSI and mean-shift
  flags: Q and T² per spectrum against the limits, PSI and mean shift per
  variable, the batch flags and the monitor's warnings, with the streaming
  form checked against `compare`. Per-spectrum and per-variable CSV files.

The worker keeps the last few files read and the last two calibrations
fitted (older models are freed), and frees every chart and monitor when a
job ends or fails. The view is in the offline copy (since protocol 7), registers
the service worker itself, and works offline after one visit. The Kalman
filter and the alignment of offline samples to scans are not in the view
(their inputs are process tables rather than spectra); they stay in the
script cell. `tools/check_monitor_page.mjs` checks the view in Chromium:
every number against the API on the same data (moving-block SD with and
without preprocessing, times, units, ties and gaps, the chart, T² and Q, the
batch monitor), the predictions of PATworks' own test case against its
expectations and an independent reference (flags, reasons, limits, accuracy,
chart alarms in row and time order), files with more columns, blind mode in one browser with the
workbench (no hidden value in the text, result, code or files; made blind
before, after and during a run; cropped and thinned copies), stream against batch, the alarms at the expected checks, a
saved analysis written by the workbench in the same run (of beer, of a
CSV study, and of a recipe's steps, and crafted ones; those with columns chosen
and with gaps in `check_columns_page` and `check_gaps_page`), Stop while the engine loads, files opened in
quick succession, a failed engine load and recovery, HTML in every kind of
text a file can carry (nothing runs, the text shows literally), the
exports, every code panel run as text, offline after one visit, the iPad
layout in both orientations (44 px targets, labels, no overflow) and that
nothing outside the page is requested.

## Augmentation, multiway PCA, design of experiments, FeatureSchema

Ports of `patworks.augmentation` (`AddNoise`, `BaselineShift`,
`SpectrumScale`, `ScatterShift`, `IndexShift`, `FractionalShift`,
`GaussianBroadening`, the stream `internal.RandomState` and
`seedGlobalRandomState`), `patworks.multiway.MultiwayPCA`, `patworks.doe`
(`FactorSchema`, `modelMatrix`, `diagnostics`, `fitResponseSurface` /
`ResponseSurfaceModel.predict`, `desirability`, `optimizeCandidates`, `asca`,
`joinSpectra`, `planRunSheet`, `exportPlan`) and `patworks.io.FeatureSchema`.
Engine and JavaScript API only (the extras module); the page has no controls
for them yet.

```js
// More calibration spectra: each copy perturbed afresh, with its own id
const noise = pw.augmentation.addNoise({ scale: 0.002, seed: 1 });
const scatter = pw.augmentation.scatterShift({ multiplicativeScale: 0.02, additiveScale: 0.005, seed: 2 });
const bigger = await pw.augmentation.augment(cal, [noise, scatter], { copies: 3 });  // 40 -> 160 rows: "C1", ..., "C1~aug1", ...
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(bigger);
const fitted = await noise.fit(cal);                  // or one augmenter on its own
const noisy = await fitted.transform(cal);            // same ids; source.augmentation.steps records it
fitted.getRandomState();                              // { generator: "mt19937ar", state, spare }

// Batch data (batch x variable x time), each batch unfolded to one row
const mpca = await pw.multiwayPCA({ numComponents: 3, sampleMode: 1 }).fit({ data, shape: [30, 3, 40] });
const d = await mpca.diagnostics({ data: newData, shape: [1, 3, 40] });  // scores, qResiduals, hotellingT2, reconstruction

// A designed experiment: factors, model, fit, intervals, the best candidate
const factors = pw.doe.factorSchema(["Temperature", "pH"], { bounds: [[20, 80], [4, 8]], units: ["degC", ""] });
const rsm = await pw.doe.fitResponseSurface(factors, runs, yields, { model: "interactions" });
const { prediction, lower, upper } = await rsm.predict(newRuns, { confidence: 0.95, interval: "prediction" });
const best = await pw.doe.optimizeCandidates(rsm, candidates, { goals: "maximize", bounds: [[0, 100]], topK: 3 });
const effects = await pw.doe.asca(spectra, { Instrument: instrument, Temperature: temperature });  // one or two crossed factors
const plan = { schema: factors, physicalRuns: runs, runOrder: [3, 1, 4, 2], model: "interactions" };
const sheet = pw.doe.planRunSheet(plan);              // { runs (execution order), variableNames, variableUnits }
const csv = await pw.doe.exportPlan(plan, "csv");     // or "json": the plan record; save the text yourself

// New spectra on the calibration axis, order and units, or an error
const schema = await pw.featureSchema({ alignment: "reorder" }).fit(cal);
const aligned = await schema.transform(newSpectra);   // columns put back in calibration order
```

- **Augmenters** take PATworks' options in camelCase (MATLAB's names work
  too) and a `seed`: an integer (0 to 2^32 − 1) starts a stream of its own
  at every `fit`, `null` (the default) uses the stream shared by every
  seed-less augmenter (`pw.augmentation.seedGlobalRandomState(seed)` resets
  it, fitted augmenters included; until then it is seeded once from the
  platform's random source), and a `pw.augmentation.randomState(seed)` is
  used as it is and advances. `fit` draws nothing; every `transform` draws
  new values, in MATLAB's order (an `n × p` noise matrix column by column).
  The stream's `uniform`, `normal`, `exponential`, `poisson`, `randint` and
  `choice` draws and `getState` / `setState` are public as in PATworks'
  internal class. `pw.augmentation.augment(dataset, augmenters, { copies,
  keepOriginal, idSuffix, groupByOrigin })` returns the rows followed by
  `copies` perturbed copies of each (each augmenter fitted once on the
  dataset, applied in order): copy k of "C1" is "C1~aug<k>" with C1's
  reference value, role, class and group; without groups every row is
  grouped with its original (`groupName` "origin"), so a grouped
  cross-validation never separates a copy from its original.
  `source.augmentation` records the augmenters, the copy count and each
  row's original id (an earlier record is kept in `previous`). Augmenting
  an augmented dataset again needs another `idSuffix`: copy ids that clash
  with existing rows are refused before anything is drawn (`DUPLICATE_ID`).
- **MultiwayPCA** takes an array as `{ data, shape }` in C order (the last
  index fastest) or as nested arrays, unfolds it as PATworks'
  `reshape(permute(X, [SampleMode, others]), n, [])` (in a row the first
  non-sample mode varies fastest; `loadings` rows follow that order), and
  fits a centred PCA with `Solver "full"`. `transform`, `inverseTransform`
  (an array of the calibration's shape), `diagnostics`; every non-sample
  mode must keep its size (`TensorShapeMismatch`).
- **FactorSchema** declares names (MATLAB names, not run-sheet names),
  types (continuous, categorical, mixture), bounds, candidate levels, units
  and mixture groups, and `encode` / `decode` runs (a list of row objects or
  an object of columns, columns by exact name) with PATworks' checks: values
  outside the bounds (8 eps of tolerance), unknown labels and mixtures that
  do not sum to one are refused, nothing is clipped. **modelMatrix** builds
  the intercept, main effects (treatment indicators for categories, the last
  part of each mixture group left out), interactions and squares, or the
  exponent rows of `terms`, on the coded scale, with PATworks' term names.
  **fitResponseSurface** fits ordinary least squares (one or more responses;
  aliased terms are refused: `RANK_DEFICIENT`) and `predict` gives mean or
  prediction intervals from Student's t with the residual degrees of
  freedom (none without them). **diagnostics** of a plan `{ schema,
  physicalRuns, model, terms }` gives rank, condition number, alias
  directions, leverage, log det of the information matrix and the
  prediction variance of `predictionRuns` (none for `null` or a table
  without rows, PATworks' empty default). **desirability** is Derringer and
  Suich's bounded ramps (maximize, minimize, target) with weights and an
  importance-weighted geometric mean; **optimizeCandidates** ranks supplied
  candidates by it (a `constraint` function filters them; ties keep
  candidate order; nothing is certified optimal). **asca** splits centred
  (optionally scaled) spectra into main effects, the interaction and the
  residual of one or two crossed, equally replicated factors, with an SVD of
  each effect. **joinSpectra** puts measured spectra in a plan's run order by
  run id (`replicates: "mean"` averages repeats; `info.observedRows` lists
  the rows of X used for each run, 1-based as PATworks'). **planRunSheet** lists a
  plan's runs in execution order (RunID, Block, StandardOrder, RunOrder,
  RunType, ReplicateGroup, ReplicateIndex, then the physical settings, with
  the factors' units); **exportPlan** returns that sheet as CSV text or the
  plan record (`FormatVersion` "1.0", factors, model, terms, diagnostics,
  runs and coded runs, nonfinite numbers as null) as JSON text, with
  PATworks' field names. A plan is `{ schema, physicalRuns, runIds,
  runOrder, blocks, runTypes, replicateGroup, replicateIndex, model, terms,
  provenance }`; fields left out are set as `design` sets them without
  randomisation (ids `RUN-000001`…, standard order, block 1, type
  "design", replicate groups from the distinct coded settings).
- **featureSchema** learns the calibration's axis and axis unit (a dataset)
  or the `metadata` given (`featureNames`, `xAxis`, `xAxisUnits`,
  `featureUnits`); `fit` and `transform` take nonempty spectra, finite or
  NaN (a missing channel passes unchanged, for a FittedImputer after it;
  infinite values are `NON_FINITE`, empty spectra `EMPTY`, both
  `patworks:preprocessing:InvalidMissingData`), and `transform` refuses new spectra whose names, axis (beyond
  `axisTolerance`), order or units differ; with `alignment: "reorder"` it
  puts columns back in calibration order by name or axis value. It never
  interpolates or converts.

Checked by `tools/check_augment.mjs` against PATworks' own tests
(`RandomStateTest`, `AugmentationTest`, `MultiwayExpansionTest`,
`FeatureSchemaHandoffExpansionTest`, `DOEFactorSchemaTest`,
`DOEPhysicalBoundsTest`, `DOEResponseSurfaceTest`, `DOEDesirabilityTest`,
`ASCATest`, `DOEHandoffTest`, the run-sheet fields of `DOEDesignTest`; transcribed by
`tools/extract_augment_fixtures.py`, which quotes the MATLAB lines of each
case) at their tolerances and error identifiers, and against an independent
NumPy/SciPy reference (`tools/make_augment_reference.py`): the stream
against NumPy's legacy `RandomState` (uniform draws bit for bit, normal and
exponential draws to 1·10⁻¹⁶ relative, Poisson counts exactly), 29
augmenter cases covering every distribution and padding mode against the
draws and SciPy's `CubicSpline`, `gaussian_filter1d` and NumPy's `polyfit`
(worst 1·10⁻¹⁵ relative), MultiwayPCA in three sample modes against an SVD
of the unfolded array (projections 7·10⁻¹⁶, Q and T² 1·10⁻¹³), a quadratic
response surface with a categorical factor against `lstsq`,
`scipy.stats.t` and the hat matrix (coefficients 3·10⁻¹⁵, interval limits
2·10⁻¹⁵), the null space of an aliased design against
`scipy.linalg.null_space` (as a projector, 7·10⁻¹⁶), desirability
(6·10⁻¹⁷) and ASCA, scaled and unscaled (effects 1·10⁻¹⁴, singular values
9·10⁻¹⁶), and a replicated run sheet in a given order against
`numpy.unique`'s replicate groups and the CSV text of Python's `csv` module
with `%.15g` numbers (exact). The same fixtures run natively in `tests/augment_reference.rs`
and `tests/augment_patworks.rs`. On this machine 40 beer spectra become 160
in about 15 ms; on a 786 × 2729 matrix (the glucose study's size) Gaussian
noise takes about 0.3 s, ScatterShift and GaussianBroadening 0.15 s,
FractionalShift 0.3 s.

<!-- ---- wave 11: experimental plans and the design space -->
## Experimental plans and the design space: `design`, `designSpaceMC`

Ports of `patworks.doe.design` and `patworks.doe.designSpaceMC`, in the
engine and the JavaScript API (the extras module); the page has no controls
for them yet. A complete example, from the plan to the design space, is in
[docs/SCRIPT_RECIPES.md](docs/SCRIPT_RECIPES.md#a-designed-experiment-plan-run-sheet-fit-design-space).

```js
const factors = pw.doe.factorSchema(["Temperature", "pH", "Time"], { bounds: [[20, 80], [4, 8], [10, 50]] });
const plan = await pw.doe.design(factors, { family: "d-optimal", numRuns: 14, model: "quadratic", numStarts: 100, centerPoints: 2 });
const sheet = pw.doe.planRunSheet(plan);              // in the order to run it; exportPlan(plan, "csv") for a file
const model = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, y, { model: "quadratic" });  // y in standard order
const ds = await pw.doe.designSpaceMC(model, [[95, 102], [null, 1.2]], { plotFactors: ["Temperature", "pH"], fixedValues: { Time: 30 } });
ds.bestOperatingPoint;                                // settings and jointProbability
```

**`design(schema, options)`** makes a plan of one of seven families, with
replicates, centre runs, forced runs, blocks, hard-to-change factors and a
seeded run order. The plan has the runs in physical and coded units, ids,
run order, blocks, run types, replicate groups, diagnostics and provenance,
and is what `planRunSheet`, `exportPlan`, `diagnostics` and `joinSpectra`
take. Every plan states `globalOptimumCertified: false`. PATworks leaves four
families to MATLAB's Statistics Toolbox. They are this port's own code, from
these sources:

| Family | Source | Checked against | May differ from MATLAB |
|---|---|---|---|
| `fractional-factorial` | products of the letters' ±1 columns (Box, Hunter and Hunter 1978) | the rows MathWorks prints for `fracfact`: 8 × 4 and 15 of 16 × 6 | the text of the confounding table (factor names here, X1, X2 there); generators whose letters skip one ("a c ac"); a minus sign or a letter twice in a word is refused |
| `central-composite`, faced | the 2^p corners, then −1 and +1 on each axis (Box and Wilson 1951) | the 14 rows printed for `ccdesign(3)`, faced | nothing known |
| `box-behnken` | Table 4 of Box and Behnken (1960) for 6, 7, 9, 10, 11, 12 and 16 factors; all pairs of factors for 3, 4 and 5 (in the paper too) and for 8, 13, 14, 15 and 17 or more, which are **not in the paper**: there only PATworks' run count supports the construction | PATworks' run counts, a second reading of the paper, the one row MathWorks prints | the order of the rows, which could not be checked; with 11 factors the paper leaves the sign of its half fractions open, +1 is used here |
| `d-optimal` | row exchange (Fedorov 1972; Cook and Nachtsheim 1980) from random starts | exhaustive search, Hadamard's bound, another search | the plan of a seed; a start runs here until no exchange helps, `candexch` stops after 10 passes |

What to know before using one:

- **Use 100 starts for a D-optimal plan that will be run.** The default is
  PATworks' 10, which often miss the best plan: in the checks they stay
  within 2 % in D-efficiency. `provenance.startsAtBest` counts the starts
  that ended at the plan returned, but agreement proves nothing: with three
  factors and 14 runs, 8 of 10 starts agreed on a plan that 1,000 starts
  improve.
- **A Box-Behnken plan needs a centre run for a quadratic model**
  (`centerPoints: 1` or more): without one the model is one short of full
  rank. With 9 factors the paper repeats three blocks, so the 120 runs have
  96 distinct settings.
- **A faced central composite is not rotatable.** A rotatable one needs runs
  outside the bounds, which PATworks does not offer.
- **Settings are compared exactly**, as in PATworks. For bounds with
  decimals the middle of the default D-optimal grid, a `centerPoints` run and
  a centre typed in `forcedRuns` can differ by a rounding step ([3.6, 29.9]:
  16.75 and 16.750000000000004; [4.67, 7.89]: 6.28 and 6.279999999999999).
  They are then no replicates of each other, and `avoidDuplicates` does not
  see them as equal. This happens for about 1 in 100 such bounds with
  `centerPoints` and 1 in 4 with `forcedRuns`. To avoid it, declare the
  levels as [low, middle, high] and give the centre in `forcedRuns` with the
  same middle.
- `constraint` gets all runs at once as row objects and returns one boolean
  per run. It can take corners out of a factorial; the diagnostics show what
  is left.

**`designSpaceMC(model, specs, options)`** simulates future runs at every
point of a grid over one or two factors, from the fitted response surfaces
and their residual covariance, and returns the share that meets every
specification (`jointProbability`), each one (`marginalProbability`), the
settings where the joint share is at least `minProbability`
(`inDesignSpace`), mean and spread of the simulated values, and the best
point. Grids are `{ X, rows, cols }` with the second factor in rows and the
first in columns. `mode` is "predictive" (one future run) or "mean" (the
expected response).

- A probability P from B draws has a standard error of √(P(1 − P)/B): 0.004
  at P = 0.9 with the default 5,000 draws. Two seeds then differ by about
  0.006.
- Responses of one model are drawn jointly, with DFE − q + 1 degrees of
  freedom for q responses. They are drawn independently, and `warnings` says
  so (`patworks:doe:IndependentResponses`), in two cases: DFE is less than q,
  or their residual covariance is singular. It is singular when one response
  repeats another or follows from the others by a linear formula (parts that
  add up to 100 %), and when a response has residuals of exactly zero (it is
  0 in every run). The joint probability then ignores how the responses vary
  together. `warnings` also says when a spread or mean does not exist (2 or
  fewer degrees of freedom).
- Responses of **separate models are always drawn independently, without a
  warning**, as in PATworks. When the results of the same runs are
  correlated, fit them as one model with several responses; otherwise the
  joint probability ignores the correlation.
- The grid covers the whole range of the plotted factors, settings that a
  `constraint` of `design` took out of the plan included; the model
  extrapolates there. Leave them out with the same function:
  `constraint(ds.gridTable)`.
- It assumes that the model is right. It is not a proof of quality for a
  regulator.

**Progress and stopping.** Both call `onProgress({ stage, done, total })`
several times a second and wait for it; throwing from it ends the run. They
compute on the calling thread, so call them in a worker, as the script cell
does (its Stop button ends them too). Before the first report a search
prepares its candidates in one piece, 1.3 s for the largest set below.

Times in WebAssembly (Node, one core of a shared machine, 2026-12-23):

| | |
|---|---|
| D-optimal, quadratic, 3 factors, 14 runs, 1,000 starts | 0.05 s |
| 4 factors, 18 runs, 1,000 starts | 0.25 s |
| 5 factors, 26 runs, 1,000 starts | 1.8–2.3 s |
| 6 factors, 729 candidates, 32 runs, 100 starts | 0.8–1.2 s |
| 8 factors, 6,561 candidates, 55 runs, per start | 0.2 s |
| 9 factors, 19,683 candidates, 65 runs, per start | 1.1–1.4 s |
| 46,656 candidates, 28 terms, 35 runs, 10 starts | 7.7 s |
| 32,768 candidates, 121 terms, 130 runs, 1 start | 19 s |
| Design space 41 × 41, 5,000 draws, two responses | 0.3–0.6 s |
| Design space 251 × 251, 500 draws, two responses | 1.3 s |

Checked by `tools/check_doe.mjs` against PATworks' own tests of the two
functions (`DOEDesignTest`, `DOEBudgetBoundaryTest`, the design-space tests
of `MonteCarloSuiteTest` and `AxisAndBugFixesTest`) and against an
independent NumPy/SciPy reference (`tools/make_doe_reference.py`): published
rows; Latin hypercubes and run orders from NumPy's uniform draws, blocks and
whole plots included; the determinants of D-optimal plans, computed in the
check from the runs returned; the design space from NumPy's normal draws in
the same order (equal counts) and, with 40,000 draws, against the exact t
probabilities (within 4.5 standard errors). The same fixtures run natively in
`tests/doe_reference.rs`. Nothing here was compared with MATLAB itself.
<!-- ---- end of wave 11 -->

## The families from wave 12 on

Their engine code is in the third module, loaded with the first call of one of
them. Each family has one section here: how to call it, what its numbers were
compared with, where it differs from PATworks, and its check. How a family is
added: [docs/ADDING_A_FAMILY.md](docs/ADDING_A_FAMILY.md).
`node tools/check_families.mjs` holds what they share: a made-up family (two
steps, a regressor and a classifier) is registered in a copy of `web/` and
runs in `fit`, `predict`, `crossValidate`, the searches, recipes and saved
files, with its models refitted in every fold and freed after it.

The third module is 1151 kB of WebAssembly (419 kB gzipped) and 240 kB of bindings (written here by `tools/build.sh`).

<!-- ---- envelope -->
### The predictor envelope

```js
// One response. Spectra written as 24 cosine curves, of which the model keeps 4 directions.
const fitted = await pw.pipeline(pw.snv(), pw.predictorEnvelope({ dimension: 4, numBasis: 24 })).fit(cal);
await fitted.predict(test);    // also in crossValidate, gridSearch, nestedValidate, permutationTest, recipe
await fitted.transform(test);  // the scores on the envelope
fitted.details;                // coef, intercept, center, basis, trainingRank, objectivePath, converged
fitted.warnings;               // the search did not settle, or the dimension chooses nothing
```

`regression.PredictorEnvelope` (Cook, Helland and Su 2013), complete: a
gradient descent on the Grassmann manifold from the better of two starts, no
random numbers. Its numbers hold what PATworks' own tests state, at their
tolerances. On beer, objective, coefficients and predictions agree with an
independent calculation in 40-digit arithmetic to 3·10⁻⁷ (limit 10⁻⁶; in
ordinary doubles that calculation is itself up to 3·10⁻⁵ off, as the
covariance spans eight to nine decades). Not compared with MATLAB.

The descent rarely settles on spectra: on beer it had not after 1000 steps, and
a general optimiser going on from its end found a much lower objective. So
`maxIterations` is part of the model, as in PATworks, which does not say
whether the search settled; here `details.converged` and a warning do. A
second warning says that the curves are as many as the samples allow: the model
then fits any response exactly. `node tools/check_envelope.mjs`.

<!-- ---- robust -->
### Robust PCA

```js
// Which samples lie outside the plane that most samples share?
const model = await pw.robustPca({ numComponents: 2, alpha: 0.75, seed: 0 }).fit(pw.preprocess(cal, [pw.snv()]));
model.outliers;                 // their names; model.inliers says it for every sample
model.scoreDistance;            // within the plane, with model.scoreCutoff; orthogonalDistance and orthogonalCutoff: from it
await model.diagnostics(other); // distances, scores and residuals of other spectra, by the same limits
// As a step before any regression or classifier; also in crossValidate, gridSearch, nestedValidate, recipe
const fitted = await pw.pipeline(pw.snv(), pw.robustPca({ numComponents: 4 }), pw.mlr()).fit(cal);
fitted.stepDetails;             // which calibration samples lay outside
```

`decomposition.RobustPCA` (ROBPCA of Hubert, Rousseeuw and Vanden Branden 2005,
with FAST-MCD), complete: the search over random directions, both reweightings,
the consistency factors, distances, limits and exact fits. The other samples
keep their place in the data and get their distances; nothing is left out of
the pipeline's regression, which sees the scores of all samples.

With `alpha: 1` it is `pw.pca()` to rounding. An independent NumPy version of
the whole algorithm, given the same random numbers, keeps the same samples at
every stage in 17 fits and agrees to 3·10⁻¹⁴ (limit 10⁻⁹); on small clouds the
best of all subsets is found, and scikit-learn's FAST-MCD finds none better.
PATworks' own tests hold at their tolerances, those on normal random data with
normal data of our own. Not compared with MATLAB: the random subsets are other
draws than MATLAB's for the same seed, so near the limits other samples can be
outside.

**Another seed** can keep other samples. On beer as measured, with 2
components, seeds 0 to 9 name the same 9 samples; with 3 components 8 or 9.
With a weak band added to 5 of the 40 spectra and 3 components, every seed
finds all 5; with 2 components, too few for these data, the default seed misses
2 of them and the nine others none. With `numTrials` of n(n − 1)/2 or more (780
for 40 samples) every pair of samples is looked at, and seeds 0 to 9 agreed in
every one of these cases. A million is the most it takes.

**With few samples** many good ones lie outside, and more with more components
(the method, not the port: the limits have no correction for few samples). Of
simulated normal samples with as many real directions as components, at
`alpha: 0.75`, about:

| Good samples outside | 1 component | 2 | 3 | 5 |
|---|--:|--:|--:|--:|
| robust PCA, 20 samples | 12 % | 21 % | 25 % | 34 % |
| robust PCA, 40 samples | 7 % | 10 % | 13 % | 20 % |
| robust PLS, 20 samples | 12 % | 13 % | 17 % | 18 % |
| robust PLS, 40 samples | 9 % | 8 % | 11 % | 12 % |

Of 400 it is 4 to 7 %, and with nothing trimmed 2 to 5 % everywhere.
`model.latentDiagnostics()` gives Q and T² with the first 1, 2, … components,
as of a PLS pipeline. `node tools/check_robust.mjs`.

### Robust PLS

```js
// A calibration in which some reference values or spectra may be wrong. Only the range that carries the property: see below
const fitted = await pw.pipeline(pw.selectRange({ start: 1100, end: 1328 }), pw.robustPls({ numComponents: 2, alpha: 0.75, seed: 0 })).fit(cal);
fitted.outliers;                  // samples outside the limits: their names
fitted.trainingWeights;           // 1 for the samples in the last regression, 0 for the others
const { rows, limits } = await fitted.sampleDiagnostics(beer);   // is it the spectrum or the reference value?
rows[0].archetype;                // "inlier", "good-leverage", "spectral-residual", "vertical-outlier" or "bad-leverage"
await fitted.diagnostics(test);   // distances, scores and residuals of any rows; also transform, inverseTransform, reconstruct
await fitted.latentDiagnostics(undefined, { test });             // Q and T² with the first 1, 2, … components
```

`regression.RobustPLS` (RSIMPLS of Hubert and Vanden Branden 2003), complete:
centre and covariance of spectra and response together by ROBPCA, SIMPLS on
them, and a reweighted regression on the scores; `robustComponents` (chosen
from the data when left out), exact fits, and the shorter model where nothing
is left to predict. It goes wherever a model can stand at the end of a
pipeline. A row of `sampleDiagnostics()` has `scoreDistance`,
`orthogonalDistance` and `standardizedResidual` with their limits; T² and Q are
the squares of the first two. Leverage, studentized residual and Cook's
distance belong to least squares and are NaN, as in PATworks.

With `alpha: 1` it predicts as `pw.pls()`, to 2·10⁻¹⁴ on beer. An independent
NumPy version of the whole algorithm, given the same random numbers, keeps the
same samples in 16 fits, puts every sample in the same place on the outlier
maps and agrees to 5·10⁻¹³ (limit 10⁻⁹), with two responses too. The answer is the same to 3·10⁻¹⁴ for shifted or turned
spectra, shifted references, another order of the variables, and spectra and
references multiplied by one and the same number. PATworks' own tests hold at
their tolerances, those on normal random data with normal data of our own. Not
compared with MATLAB: the random subsets are other draws than MATLAB's for the
same seed.

**Another unit of the references alone gives another model.** Spectra and
references are searched together, and what has the larger numbers weighs more
(PATworks' manual warns of it too). On whole beer spectra with 3 components and
every pair of samples, 11 samples lie outside with the extract in % and 10 with
it as a fraction, 6 of them the same, and the RMSEP is 3.01 and 3.33 %;
`pw.pls()` has 1.25 both times. So choose the unit before you compare models,
and keep it. Another order of the samples works like another seed.

**Several responses** are fitted together, as PATworks does: spectra and all
responses are searched as one, so a sample with one wrong value is an outlier for
all of them, and of responses in unlike units the largest numbers weigh most
(divide them by their SDs, or fit them apart). `details` has a `yMean`
and `intercept` for each, `coef` row by row (responses × variables) and
`residualCovariance`;
`diagnostics()` a residual for each response of a row, one distance of them
together, and `metrics` for each; `sampleDiagnostics(data, { response: "Fat" })`
the table of one. With `alpha: 1` it is `pw.pls({ algorithm: "simpls", scale: false })`,
to 10⁻¹⁵.

**What it finds, and what it costs.** On beer at 1100 to 1328 nm with 2
components and faults planted in the calibration samples:

| Planted in 40 samples | found | good samples outside | with nothing trimmed, found | RMSEP | with nothing trimmed |
|---|--:|--:|--:|--:|--:|
| 4 reference values wrong by 3 % | 4 | 5 | 3 | 0.226 | 0.312 |
| a band in 5 spectra | 5 | 6 | 0 | 0.213 | 0.421 |
| both | 9 | 3 | 4 | 0.191 | 0.474 |

`pw.pls()` without the faults has 0.164.

**On whole spectra it can miss them.** The same 4 wrong values in the whole beer
spectra:

| Whole spectra, 4 wrong values | found | good samples outside | RMSEP | `pw.pls()` | `pw.huberPls()` |
|---|--:|--:|--:|--:|--:|
| as measured, 2 components | 0 | 6 | 5.89 | 2.22 | 2.31 |
| as measured, 3 components | 1 | 6 | 3.04 | 1.26 | 1.29 |
| as measured, 4 components | 1 | 7 | 3.08 | 0.75 | 0.79 |
| after SNV, 4 components | 1 | 6 | 1.56 | 0.92 | 1.03 |

With every pair of samples it finds 0 to 3 of the 4 and still predicts worse
than both. Good samples suffer there too: on the whole spectra after SNV, with
nothing planted and 4 components, the weakest and the strongest beers do not
follow the line of the others and are left out, and the RMSEP is 2.33 where
`pw.pls()` has 0.79. `pw.pls()` on the 29 samples it keeps has 2.19, so it is
the choice of samples, not the arithmetic. So give it only the range that
carries the property, compare it with `pw.pls()` and `pw.huberPls()` by
cross-validation, and look at each sample outside before you believe the model.
For the good samples that lie outside when there are few, see the table under
"Robust PCA".

A fit says in its `warnings` when a tenth of the samples or more (at least 3)
have references beyond the range of those the final regression rests on, or
fewer that lie far out: when that range is less than a fifth of the range of all,
as with a few spiked samples beside many blanks. One reference that is ten times
too large looks the same, and usually gets the warning too, though the model left it out
rightly and predicts well. So the warning names those farthest out, to check their
references first: a wrong one counts in the cross-validation of both models, and
comparing them tells little until it is corrected. **It is
refused when the samples it rests on all have one reference value**, as when
three quarters are blanks: PATworks goes on and predicts that value for
everything, or what the rounding makes of it. A larger `alpha` lets more of the
others count.

**Another seed** changes more here than in robust PCA. On whole beer spectra as
measured, seeds 0 to 9 moved single predictions by up to 3 % extract; after SNV
by up to 0.35, at 1100 to 1328 nm by up to 0.14. With `numTrials` of
n(n − 1)/2 (780 for 40 samples) every pair of samples is looked at: 0.5, 0.09
and 0.0000.

**Time**: a fit of the 40 beers takes about 50 ms, or 90 ms with every pair of
samples. At 786 × 2729 (synthetic, 3 components) one fit took 7 to 24 s in
WebAssembly under Node on a busy machine, robust PCA 9 s and `pw.pls()` 0.4 s,
so cross-validation at that size takes minutes; the Library's examples use
every sixth channel there. `node tools/check_robust.mjs`.

<!-- ---- explain -->
### Explaining a fitted model

```js
// What a model does with the spectra, all its steps included. Nothing is fitted.
const gateway = await pw.predictionGateway(classifier, { classLabel: "alpha" }); // the one number to explain
gateway.scoreDefinition;       // what that number is
await gateway.predict(test);   // { ids, values }

// Which bands does it need? Shuffle each between the samples and score again.
const bands = [{ start: 1100, end: 1398 }, { start: 1400, end: 1698 }]; // on the axis, or lists of columns from 0
const needed = await pw.permutationImportance(fitted, test, { variableGroups: bands, numRepeats: 10, onProgress });
needed.meanImportance;         // per band, how much larger the error gets; standardDeviation over the repeats

// Why does it predict this for that spectrum? Here the bands must hold every variable once.
const why = await pw.permutationShapley(fitted, test.take([0]), cal, { variableGroups: everyBand, numPermutations: 64 });
why.values[0];                 // per band; why.baseValue + their sum = why.prediction[0]

// How does the prediction follow one variable? Every spectrum gets each value of a grid there. (Without exactly
// 1400 on the axis indexOf() gives -1, which is refused: cal.axis.findIndex((v) => Math.abs(v - 1400) < 2) is near it.)
const curve = await pw.partialDependence(fitted, cal, { feature: cal.axis.indexOf(1400), numGridPoints: 15 });
curve.partialDependence;       // per value of curve.grid the mean over the spectra; curve.ice has one curve per spectrum
// The same without spectra far from all measured ones: each value moves within its own bin only.
const effect = await pw.accumulatedLocalEffects(fitted, cal, { feature: cal.axis.indexOf(1400), numBins: 5 });
effect.effects;                // per bin (effect.binCenters, effect.binCounts), with mean 0 over the spectra
```

`explain.PredictionGateway` takes every fitted model of this engine (a
classifier needs `classLabel`, a model of several responses `response`,
counted from 0; `predictionType: "labels"` is the predicted class itself), and
a function that gets a dataset and returns one number per row, or a promise of
them. A score of a class is the one PATworks takes: the signed margin or the
distance to the centroid of `plsda()`, the reduced distance to the class model
of `simca()`, the share of the votes of `knn()`. They agree with independent
calculations in Python to 10⁻¹² on iris and a made-up set. With two classes and
one component the margin of `plsda()` is the same for all samples beyond their
class mean (plus or minus the distance between the two means), so that every
explanation of it is empty there: take two components or more.

`explain.permutationImportance` (Breiman 2001; Fisher, Rudin and Dominici
2019) with all its options but Metadata: groups of variables or every variable
by itself, blocks of rows, the metrics by name or a function, weights, labels.
The values of a group change places between the spectra, all together, in the
same orders for every group; every changed copy goes through the whole model.
The orders come from `mt19937ar` as MATLAB's documentation describes
`randperm`; published output confirms that for up to 10 rows, not beyond. On
beer (SNV and PLS, 20 bands, 5 repeats) orders are equal, and scores and means
agree to 10⁻¹² with a NumPy calculation written from the definition. `onProgress({
stage: "permutations", done, total })` is awaited after every changed copy; an
error thrown in it ends the run. MaxEvaluations refuses a run that asks for
too many predictions before the first. 40 spectra of 926 wavelengths, SNV and
PLS, 10 repeats: 20 bands take 0.4 s of a desktop processor (8040
predictions), every wavelength by itself 13 s (370,440, with maxEvaluations
raised); three quarters of that is the engine's own arithmetic.

`explain.permutationShapley` (Shapley 1953; Strumbelj and Kononenko 2014) with
all its options but Metadata and PATworks' limits: the groups of a spectrum
replace those of the background one after another, in random orders; the part
of a group is the mean change of the mean prediction. With SNV and PLS on beer
the parts agree with the NumPy calculation to 10⁻¹², and add up to the
prediction minus the base; 512 orders come within one standard error of the
exact values, which that calculation takes from all 32 coalitions of 5 bands.
With PLS alone they are the coefficients times the distance from the mean
background, to 10⁻¹³. The model is asked for about 256 mixtures of spectra at
a time, and `onProgress({ stage: "coalitions", done, total })` is awaited
after each such batch. 20 spectra against 40 in 20 bands with 8 permutations
(121,660 predictions) take 6 s of a desktop processor, one spectrum with 64
permutations 2.2 s.

`explain.partialDependence` (Friedman 2001; Goldstein et al. 2015) with all its
options but Metadata: one variable of the raw spectra gets each value of a grid
(own values, or quantiles of what the spectra have there), and every copy goes
through the whole model. As in PATworks it is always one variable, and one that
`variableGroups` puts in a band is refused. With SNV and PLS on beer the curves
agree with the NumPy calculation to 10⁻¹², and with PLS alone they are straight
lines with the coefficient as their slope, to 10⁻¹². `onProgress({ stage:
"grid", done, total })` is awaited after each value, and an error in it ends the
run. The 40 calibration spectra at 15 values take 0.03 s of a desktop processor,
at 128 values 0.2 s.

`explain.accumulatedLocalEffects` (Apley and Zhu 2020) with all its options but
Metadata: the variable of each spectrum goes to the two edges of its own bin
(own edges, or quantiles), and the mean changes per bin are added up and centred
on the spectra. As in PATworks an empty bin has no effect (NaN) and parts the
curve in runs that are centred each by itself (`segment`), and a variable with
one value has effect 0 without a prediction. With SNV and PLS on beer edges,
counts and effects agree with the NumPy calculation to 10⁻¹², an empty bin among
them; with PLS alone the curve is a straight line with the coefficient as its
slope, to 10⁻¹². The model is called twice, once per side, and
`onProgress({ stage: "edges", done, total: 2 })` is awaited after each call.
Every one of the 926 wavelengths of beer with its 40 calibration spectra (74,080
predictions) takes 4 s of a desktop processor.

What the five functions take, each tried on the data of `check_contract.mjs`
(36 spectra of 40 variables in 6 batches):

| Fitted model | Outcome |
| --- | --- |
| `pls()` (also `"simpls"`, `"dspls"` and `missingX: "em"`), `pcr`, `mlr`, `cls` and `pacls` (with references or with pure spectra), `huberPls`, `kernelPls`, `locallyWeightedPls`, `knnRegression`, `lssvm`, `sport`, `predictorEnvelope()`, `svr()` | all five |
| `plsda()` (also `missingX: "em"`), `simca`, `knn`, `discriminantAnalysis`, `svmda()` | all five, with `classLabel`; `permutationImportance` also of the labels |
| `randomForestRegressor`, `gradientBoostingRegressor` | all five |
| `randomForestClassifier`, `gradientBoostingClassifier` | all five, with `classLabel`: the share of the votes, and the score before the softmax (`decision`, not the probability); `permutationImportance` also of the labels |
| `oneClassSvm()` | all five explain its labels, 1 inside and -1 outside, as numbers; `permutationImportance` needs `reference` with what they should be |
| `predictionEnsemble`, `splitConformal`, `biasCorrected`, a model behind a transfer (`withModel`) | all five |
| any of the steps of a pipeline but those below, before `pls()` | all five |
| `savgol()` and `modifiedSincFilter()` with `dimension: 1` | refused by all five: a prediction depends on the spectra beside it |
| `groupCenterStep()` with `mode: "within"`, also in a branch | `permutationShapley` refuses it: a mixture of two spectra has no batch |
| `oplec()`, `spectralBandFeatures()` with the place of a peak | taken, but a spectrum put together from two can be one that the step itself refuses, in `permutationImportance` and for the second also in `permutationShapley`; the message says what was changed. Groups that do not cut a band help the second |
| a model of several blocks | refused by all five; a function that makes the blocks is taken |

Spectra with gaps are refused by the four that explain, as in PATworks, also for
a model that fills them itself (`missingX: "em"`, `fittedImputerStep()` as first
step): fill them first, `await (await pw.fittedImputer().fit(cal)).transform(test)`.
`predict()` of the gateway takes what its model takes.

Differences from PATworks: the axis, groups and columns come with the dataset,
so there is no Metadata; `discriminantAnalysis()` has a score too, its
posterior, and so have the two classifiers of trees, where PATworks refuses and
asks for a function; a model with a step
that works across the rows (`savgol({ dimension: 1 })`) and one of several
blocks are refused, the second with the function that does it; so is, by
`permutationShapley`, one that reads the batch of a sample, which a mixture of
two spectra does not have. Columns, rows and responses count from 0, a group
may be a range on the axis, and the results also have the ids and the places
of the groups on the axis. In `permutationImportance` a spectrum keeps its own
batch and columns while its values change, and the reference values and
classes are hidden from the model. A class score needs `reference`,
as PATworks needs Y, and so do the labels of `oneClassSvm()`, which the
reference values of a dataset do not describe; a row without a class (`simca()`) counts as wrong.
Where the quantiles fall (the grid of `partialDependence`, the edges of
`accumulatedLocalEffects`) is worked out in whole numbers; PATworks' formula,
1 + (n − 1)p, is rounded, and where a quantile is the value of a spectrum it can
come out just above it, which puts that spectrum in the bin before. By that
formula in double precision 20 bins of the values 0, 1, …, 100 hold 5 each, but the
11th 6, the 12th 4 and the last 6; here 5 each and the last 6. Few numbers of
spectra and bins do this, not with every set of values, and the default 10 bins of
40 spectra do not.
`node tools/check_explain.mjs`.

<!-- ---- impute -->
### Gaps filled from a PCA

```js
// NaN is a gap. First in the pipeline; every fold fills its own calibration rows, and the held-out ones from them.
const template = pw.pipeline(pw.pcaImputerStep({ numComponents: 4 }), pw.snv(), pw.pls({ components: 4 }));
const fitted = await template.fit(gappyCal);
await fitted.predict(gappyNew);          // new rows by trimmed score regression, each on its own
fitted.stepDetails[0];                   // numIterations, converged, lastRelativeChange, missingEntries, imputedValues
const cv = await pw.crossValidate(template, gappyCal, { folds: 5 });
cv.emConverged; cv.emConvergence;        // per fold: did the filling settle, after how many rounds
await pw.gridSearch(({ k }) => pw.pipeline(pw.pcaImputerStep({ numComponents: k }), pw.pls({ components: 4 })), { k: [1, 2, 3] }, gappyCal, { folds: 5 });
(await pw.fitSteps([pw.pcaImputerStep()], gappyCal)).transformed; // the filled spectra, without a model
```

`preprocessing.PCAImputer`, complete, with PATworks' defaults (2 components,
at most 500 iterations, tolerance 10⁻⁸). The calibration rows are filled by
EM: column means first, then the PCA of the filled rows and its values in the
gaps, until these change by less than the tolerance (Walczak and Massart 2001).
New rows, and calibration rows that are given again, are filled by trimmed score
regression (Arteaga and Ferrer 2002). Readings that are there stay bit for bit.
So calibration rows with gaps, given again, are not known as those of the fit:
`fitted.diagnostics()` without a dataset is of these, `cohort: "calibration"`
with them is refused and says so, and `challengeModel` wants no `calibration`.

As behind `fittedImputerStep()`, some methods take complete spectra only
(`NON_FINITE`): `sampleDiagnostics`, `studentizedResiduals`,
`regressionInfluence`, `cooksDistance`, `modelContributions`,
`plsInnerRelations`, `limitOfDetection`, `summarizeWorkflow` and
`propagateSpectralUncertainty`.

An imputation that stopped at its limit is told, never hidden: a warning in the
fit, per fold in every cross-validation, and per member in an ensemble. A
search leaves such a setting out (`EM_NOT_CONVERGED`) unless
`allowNonconvergedEM: true`. It is refused, with the sample or the channel,
where a row has no reading or a channel none in the calibration; `Infinity` is
not a gap. `imputedCrossValidate` does not take it, as in PATworks: it is the
first step of the pipeline instead. Nor can such a pipeline be exported.

PATworks' own tests are held on data of the same make (their matrices come
from MATLAB's `randn`), each at the tolerance the test states. Iteration
counts, filled values, predictions and cross-validated errors agree with an
independent calculation in NumPy, on beer to 4·10⁻¹⁴ in the filled values. Not
compared with MATLAB. Two things differ. PATworks takes complete singular
value decompositions; here the leading components come from a certified partial
one where that is quicker (from 64 rows on; filled values 2·10⁻¹³ apart on
786 × 2729), and new rows need none. An iteration still takes about 2 s of
that size, so a fit can take minutes. And more routes take gaps than in
PATworks (`docs/PORTING.md`).

Does it help? On beer with 100 of the 926 channels cut out of every third calibration
spectrum, RMSECV after SNV and PLS with 4 components was 1.381, 1.497, 1.508
and 1.179 with 1 to 4 components of the imputer, 1.233 with column means and
1.186 before anything was cut out: compare numbers of components by
cross-validation, and with `fittedImputerStep()`. `node tools/check_impute.mjs`.

### Steps that read columns about the samples

```js
// `designed`: a few samples, each at every one of three or more temperatures; columns "Temperature" and "SampleID".
const lss = pw.loadingSpaceStandardizationStep({ numComponents: 3, referenceTemperature: 30, xExternal: designed });
const template = pw.pipeline(lss, pw.snv(), pw.pls({ components: 3 }));
await pw.crossValidate(template, cal);          // cal has the column "Temperature": each row is corrected by its own
const fitted = await template.fit(cal);
await fitted.predict(fresh);                    // and so has `fresh`; without it, or with a gap in it, refused by name
fitted.stepDetails[0];                          // temperatureLevels, effectiveReferenceTemperature, coefficients, ...
// Where the calibration set is itself the designed set, hold out whole samples:
await pw.crossValidate(pw.pipeline(pw.loadingSpaceStandardizationStep(), pw.pls({ components: 3 })), designed.withGroups("SampleID"), { method: "groups" });

// A correction by a function: a helper, or your own.
pw.metadataFunctionStep({ func: "scaleByFactor", metadataFields: { factor: "Dilution factor" } });   // the helper reads "factor", the column is called otherwise
const perPath = (x, { path }) => ({ rows: x.rows, cols: x.cols, X: x.X.map((v, k) => v / path[Math.floor(k / x.cols)]) });
await pw.pipeline(pw.metadataFunctionStep({ func: perPath, metadataFields: ["path"] }), pw.pls({ components: 3 })).fit(cal);

// Each instrument about its own mean, while whole lots are held out:
await pw.crossValidate(pw.pipeline(pw.groupCenterStep({ groupField: "Instrument" }), pw.pls({ components: 3 })), cal.withGroups("Lot"), { method: "groups" });
```

`adaptation.LoadingSpaceStandardization` (Chen, Morris and Martin 2005) as a
step before any model, in `fitSteps` and in saved recipes. The column is that of
the rows at hand: of each fold's training rows, of its held-out rows, of the
new rows. `temperatureField` names it, and it may hold any measured quantity.
A temperature outside the designed range is refused with the sample's id, or
said in the warnings (`extrapolation: "warn"`): in those of `predict` of every
model, also of an ensemble, a conformal model (`predict` and its fit) and a bias
correction, with the fold in those of `crossValidate`, `nestedValidate`, the
searches and `permutationTest`, and in a fitted step's `rowWarnings`. What gives
only a number or a study of its own does not say it: `score`, the explanations
(`permutationImportance` and the others), `summarizeWorkflow`,
`limitOfDetection`, `challengeModel`, `assessSpectralPrecision` and
`propagateSpectralUncertainty`; ask `predict` about the same rows.

What these three steps have in common about columns:

- A column read as the groups or the classes counts as one too, and its unit may
  be left out: `{ group: "Temperature (°C)" }` gives the same temperatures as a
  column that is just read. Numbers written as text (`20.0`, `2e1`, and `20,0`
  in a file with decimal commas, or in a stack of such files) are numbers for a
  temperature and for a helper. An entry whose mark may stand between thousands
  is refused, not guessed: `1.013` in a file with decimal commas, which reading
  leaves as text, and `2,000` in one with points. `20.5` can be read in one way
  only, and is read. A dataset knows the decimal marks of its own file and of
  datasets given to `join(other)`, not those of columns that a script hands on
  (`withSamples(other.samples)`, `join({ ids, columns })`): text in these is read
  with the marks of the dataset that takes them, so make numbers of it first.
- **What a classifier is to predict is no such column.** New rows do not have
  their class, and in a cross-validation it would give the answer away. So a
  step before a classifier that reads the column of the classes in every row is
  refused in the fit (`INVALID_STEP`), also where that column is in the table or
  is the groups as well, and whether or not it is named with what its header adds
  in brackets (`Grade` for `Grade (A-C)`). Another column, `Grade (old)` beside
  the classes `Grade`, is read, also of new rows that have no `Grade`. PATworks
  does not look at this. The refusal goes by the name and by equal entries: it
  does not notice a column under another name that the classes were derived from,
  such as the score that was cut into grades. Before a regression, in `fitSteps`,
  and for what is learned in the fit alone (`groupField` in mode `"centroid"`, the
  `sampleIDField` of a design) the column is read as any other.
- Where the calibration set is itself the design of
  `loadingSpaceStandardizationStep()`, a cross-validation warns of samples
  (`sampleIDField`) with rows in more than one fold.

Compared with PATworks: its metadata fields `XExternal`,
`ExternalTemperature` and `ExternalSampleIDs` are options here, so a recipe
holds the designed set; the labels of a design that is the calibration itself
are in a column (`sampleIDField`), where PATworks takes the ids of a
SpectralData. Variables chosen before the step are chosen in the designed set
as well, where it has the data's axis; other steps before it do not reach that
set, as in PATworks: put it first. The page does not open a recipe with this
step and says why: it gives a recipe's steps the spectra and the batches only.
An exported program cannot contain it.

`adaptation.MetadataFunctionTransformer` is **`metadataFunctionStep`**, which
learns nothing: `func` is called once in every fit and once for every set of
new rows, with a dataset of the spectra alone and an object that holds, for each
name in `metadataFields`, the entries of that column for those rows. It returns
one spectrum per row, made from that row. What it gives is checked: as many rows,
finite values (else the samples are named), and as many values as came in, unless
`preserveFeatures: false` says that they are computed features. A column that the
data lack is refused for a helper; your own function does without it, as in
PATworks, and where it then fails, the message says which column was missing. A
short name that fits two columns (`Path` for `Path (mm)` and `Path (cm)`) is
refused with both names: that column is not missing.
Your function gets the numbers of a column of numbers, text of any other, and of
a column of times the milliseconds since 1970, the time as it is written taken as
UTC. A column that was read as the groups or classes, and never stood in the
table, comes as text, `"20"`: take `Number()` of it. A parameter with a default
value, `(x, values = {}) => ...`, does not count as one that takes columns.

Compared with PATworks: its metadata can be any value, a reference spectrum say;
here each is a column with one value per row, and what is one for all rows belongs
in the function. `preserveFeatures` is not in PATworks, which takes any width from
the function. `validate` is taken and has no effect, since a pipeline checks its
spectra. A recipe holds a helper and refuses a function of yours, which text cannot
hold; for the page and the exported program see above.

`preprocessing.GroupCenter` takes its groups from a column with **`groupField`**
(PATworks' `MetadataField`) of `groupCenterStep`, and gives then what
`withGroups()` of that column and the step without it give: bit for bit in the
fitted step and the predictions of a fitted model; a cross-validation goes
another way through the engine and can differ in the last digit (2·10⁻¹⁵ at
most in our trials). The dataset's groups stay free for the folds. What it
learned (`groupNames`, `groupCounts`, `groupMeans`, `centroid`, `scale`) is in
`fitted.stepDetails`. Labels are compared as they are written, so numbers in one
file and text in another are no error by themselves, as PATworks' GroupLabelType
is. A route that runs its steps inside the engine (`screenPLS`, a branch of
`featureUnion`, ...) refuses the option, and names `withGroups()` where it takes
the step without it; so do the page and the exported program in their words.

`propagateSpectralUncertainty` gives every simulated copy of a spectrum the group,
the class and the columns of that spectrum, so these steps work in it.

**Several responses.** These steps and `pcaImputerStep()` learn none of them, so a
dataset with several passes through as one with a single response does: alone,
before a `pls()` of all of them, in `crossValidate`, the searches,
`nestedValidate`, `permutationTest` and recipes, with `missingY: "omit"` too,
where they still learn from every row. Your function gets one missing reference
per row, however many there are. A model or route that works with one response
says so as without these steps. `node tools/check_columns_responses.mjs` makes
each of these results by hand, step and model apart in every fold, and compares
them bit for bit.

PATworks' own tests of the steps are held on their spectra at their tolerances
(LSS: predictions of new rows to 10⁻⁶, found 2·10⁻¹⁶; the function in a
search to 10⁻¹⁰, found 4·10⁻¹⁵; group centres exactly), and disturbed
spectra agree with an independent calculation in NumPy, fold by fold, to
4·10⁻¹⁵. Not compared
with MATLAB. `node tools/check_columns.mjs`.

<!-- ---- svm -->
### Steps that read the axis

```js
// Each spectrum moved to where the calibration has its bands; the reference is learned from the training rows, in every fold anew.
await pw.crossValidate(pw.pipeline(pw.spectralRegistration({ maxShift: 4 }), pw.snv(), pw.pls({ components: 4 })), cal);
pw.pipeline(pw.piecewiseSpectralRegistration({ anchorWindows: [[985, 1015], [1590, 1620]], maxShift: 5 }), pw.pls({ components: 4 }));
// A model on a grid that two instruments share: new spectra may be on either axis.
const onGrid = await pw.pipeline(pw.interpolateAxisStep({ commonXAxis: grid }), pw.snv(), pw.pls({ components: 4 })).fit(cal);
await onGrid.predict(fromTheSecondInstrument);
```

`adaptation.SpectralRegistration`, `PiecewiseSpectralRegistration` and
`XAxisInterpolator` as steps before any model, in `fitSteps` and in saved
recipes. A registration keeps the channels that are left when `maxShift` is cut
off at each end (`keptColumns`), and `stepDetails` has its reference spectrum;
the same object fitted on its own (`fit(cal)`) also gives the shifts, with
`register(data)`. A spectrum that it cannot align is refused by name, and with
`onError: "row"` the others are predicted. `interpolateAxisStep()` learns
nothing. As the first step it reads new spectra off on their own axis, whatever
their number of channels, in the unit of the calibration; behind another step
they must be on the model's axis. The model then stands at the values of
`commonXAxis` (`outputAxis`), its variables called `x_1100` as in PATworks. A
value of the grid where a spectrum ends is refused, unless `left` and `right`
say what stands there (`null`: the value at that end). None of the three is in
an exported program, in a branch or in the engine's own loops
(`docs/PORTING.md`).

The numbers are those of the functions on their own (above), bit for bit, in
the fit, for new spectra and in every fold; a straight line between two channels
and the mean of the training rows are checked by their definition.
`node tools/check_columns.mjs`.

### Support vector machines

```js
// SVR on six scores. epsilon: half the width of the tube, in standard deviations of the response.
const fitted = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 6 }), pw.svr({ boxConstraint: 10, epsilon: 0.1 })).fit(cal);
await fitted.predict(test);      // also in crossValidate, gridSearch, nestedValidate, permutationTest, splitConformal, recipe
await fitted.diagnostics(test);  // predictions, residuals, metrics; supportIds, dualCoefficients, bias, epsilon, convergence
fitted.details;                  // fittedKernelScale, supportIndices, coefficients, bias, fittedEpsilon, convergence; coef and intercept with kernel: "linear"
pw.svr({ type: "nu", nu: 0.3 }); // the share of samples outside the tube sets its width
```

`regression.SVR`, complete: both types, the four kernels, PATworks'
solver (`smoSolve`: second-order working sets of Fan, Chen and Lin 2005, no
shrinking) with its start, order of steps and stopping rule. No random numbers.

Evidence: the optimum of the dual problem is one number, and at a tolerance of
10⁻¹⁰ it agrees with that of libsvm (scikit-learn,
`tools/make_svm_reference.py`) to 2·10⁻¹⁴ of its size, on beer and on drawn
data, for the epsilon and the nu form and three kernels. The predictions agree
to 3·10⁻¹⁰; for that, libsvm's multipliers inside the box were solved for again
in double precision, as it keeps its kernel in single. Every solution holds the
optimality conditions; two samples are worked out by hand; PATworks' own tests
hold where their data are formulas (the others draw them with a generator of
MATLAB's, so the same properties are checked on data drawn here). With the
sigmoid kernel the problem can have several optima: there the kernel's formula
and the optimality conditions are checked, not libsvm's solution. Not compared
with MATLAB.

Several responses get a machine each, with one set of options, as in PATworks:
each is what a machine of it alone is, to the last bit. `details` then has what
they share, `converged` (all of them) and `perResponse`, an entry for each;
`diagnostics()` too.

Differences from PATworks: a fit whose
kernel values overflow is refused (`patworks:regression:NumericalRange`), where
PATworks can return a model of zeros that is marked as not converged.
`warnings` says when the solver stopped early and when the tube holds every
sample. crossValidate, gridSearch, nestedValidate, permutationTest,
splitConformal and ensembles say it too, with the folds, as the score of a model
whose solver stopped early can be far off: on 6 scores of the raw beer spectra
with the linear kernel and a penalty of 1000, RMSECV 1.61 at the usual limit of
100 000 steps and 1.35 at two million. `node tools/check_svm.mjs`.

```js
// A boundary around the calibration spectra: no reference values, no classes.
const detector = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 4 }), pw.oneClassSvm({ nu: 0.05 })).fit(cal);
const { ids, labels, scores } = await detector.predict(test);  // labels: 1 inside, -1 outside; scores: above 0 outside
await detector.decisionFunction(test);  // { ids, values }: PATworks' f, above 0 inside
detector.details;                       // rho, supportIndices, coefficients, fittedKernelScale, convergence
```

`outliers.OneClassSVM`, complete, as the last step of a pipeline and in recipes;
a fit whose kernel values overflow is refused as for SVR.
Evidence as for SVR: the dual optimum of libsvm to 2·10⁻¹⁴ of its size and its
decision values to 3·10⁻⁹, on beer and on a drawn cloud, for five values of nu
and two kernels; the optimality conditions; two samples by hand; the properties
that PATworks' tests ask for (the shares of samples outside and on the boundary,
far samples outside). Not compared with MATLAB.

Three things to know. Samples on the boundary itself fall on either side of it by
less than the tolerance, so more than nu of the calibration can count as
outside: 4 to 9 of 40 on beer with the example above, by the order of the
samples, where 2 were asked for. A wider kernel has fewer of them. The kernel
"linear" finds no boundary on centred data, which `scale: true` and `pca()`
give: the best distance `rho` is then 0, and labels and scores would be noise of
the solver. PATworks and libsvm say nothing; here `warnings` does wherever `rho`
is not clear of the tolerance. And it predicts no value or class, so crossValidate,
gridSearch, permutationTest, nestedValidate, splitConformal and ensembles refuse
it with that reason, where PATworks scores its 1 and -1 as if they were
predicted values. Leave samples out by hand to see how many good ones fall
outside, as the example of its Library entry does. `evaluate()` counts them for
samples with the classes 1 (belongs inside) and -1, as numbers.

```js
// Classes: cal.classes holds a name for each spectrum. boxConstraint: the price of a sample on the wrong side of the margin.
const classifier = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 5 }), pw.svmda({ boxConstraint: 10, classWeights: "balanced" })).fit(cal);
const { labels, decision, classes } = await classifier.predict(test);  // decision: rows x classes, votes with a part that decides between equal ones
await classifier.diagnostics(test);  // votes, scores, the decision value of every pair of classes, probabilities
classifier.details;                  // classPairs, binaryModels (supportIndices, coefficients, bias, convergence); pairwiseWeights and pairwiseIntercept with kernel: "linear"
pw.svmda({ probability: true });     // predict() gives probabilities too, from inner folds drawn with seed (2300)
```

`classification.SVMDA`: a machine for each pair of classes, which vote; where two
classes have as many votes, their summed decision values decide, held within a
third of a vote. `classWeights` multiplies the price for each class; PATworks'
SVMDA has no priors. `solver: "auto"` is PATworks' own of Platt (1999) for
`type: "c"` and the one of SVR for `type: "nu"`; `"wss2"` takes the latter for
both. Probabilities: a sigmoid for each pair (Platt; Lin, Lin and Weng 2007),
fitted to the decision values of rows left out in five inner folds, and coupled
as Wu, Lin and Weng (2004) do in their second method. They do not decide the
label, and can disagree with it.

It works in fit, predict, crossValidate, evaluate and recipes, and as every
classifier here in gridSearch, randomSearch, nestedValidate and
permutationTest, scored by its labels.

Evidence: for every pair of classes the dual optimum of libsvm (scikit-learn's
SVC and NuSVC) to 2·10⁻¹⁴ of its size, its decision values to 2·10⁻¹⁰, its votes
and labels, on beer in three classes and on drawn clouds, for the c and the nu
form, three kernels and class weights, with both solvers; the optimality
conditions of every solution; the sigmoids to 2·10⁻⁷ and the probabilities to
3·10⁻⁸ of what SciPy gives for the same inner folds; two samples, votes, a
sigmoid and couplings worked out by hand; and PATworks' own tests where their
data are formulas. Not compared with MATLAB.

Differences from PATworks: the inner folds are made in the same way but with
other draws than MATLAB for the same seed (`mt19937ar` in place of a substream
of `mrg32k3a` for each pair), so probabilities differ a little from its own;
labels and scores have no random part. There is no
`predictProba`: a model without `probability: true` gives no probabilities, where
PATworks raises NoProbabilityModel. A machine in `details` names its samples
(`supportIndices`, places in the calibration) where PATworks keeps their spectra.
`NJobs` is not there. `warnings` says when
the machine of a pair stopped early, when a class with one sample makes the
probabilities meaningless, and when `type: "nu"` found no margin. A kernel that
overflows is refused.

Two things to know. Where two classes overlap more than `nu` allows, the best
margin of the nu form is 0. The solution is divided by the margin found, which
is then noise of the solver (up to twice its tolerance in 400 drawn cases), or by
1 where it is not above 0, as in PATworks and libsvm, and the labels mean
nothing: on two scores of beer with nu 0.5, 5 to 11 of 20 test samples are right
by the order of the calibration samples. `convergence.marginFound` keeps what
was found, and `warnings` names the pairs where it is below three tolerances.
And with a small price every sample that draws a boundary can pay
all of it. Then a whole range of offsets is optimal, and the two solvers may
stop at different ones, both right, and give a sample near the boundary
different labels: `"wss2"` takes the middle, as libsvm does. PATworks' own solver can
also stop far from done on a few samples of classes that overlap, as no step of its kind
helps any more (12 beers in three classes, rbf: the conditions are off by 0.4);
`"wss2"` finds the optimum there, and `warnings` says so.

The three add 78 kB to the third module (27 kB gzipped) and 16 kB of bindings.

<!-- ---- projection -->
### Rotated, sparse and kernel PCA

```js
// Turn loadings so that each is large at few wavelengths ("varimax", "quartimax", "equamax", "parsimax", or a weight gamma)
const pca = await pw.pca({ numComponents: 3 }).fit(cal);
const { rotated, rotation, history, information } = await pw.orthomax({ X: pca.loadings, rows: cal.cols }, { method: "varimax" });
```

`decomposition.orthomax` turns pairs of columns in closed form (Kaiser 1958;
Clarkson and Jennrich 1988) until a round adds nothing. PATworks' own tests hold
at their tolerances. Another method, gradient projection of the whole rotation
from 12 starts (NumPy), ends at the same loadings on the beer spectra and on an
artificial table of 5 factors, to 2·10⁻¹¹ (limit 10⁻⁹), under all four criteria
and with `normalize`, and no start found a higher criterion. Not compared with
MATLAB. The loadings of a PCA have length 1, and so has every rotation of them:
then the four methods are one (without `normalize`), and PATworks' sort of the
columns by length goes by the last bits. Here such columns keep their order.
With `normalize` PATworks scales every wavelength whose loadings are not exactly
zero. Those of a constant one are rounding, and with the first 30 % of the beer
wavelengths constant they turned the components by 10°. Here a wavelength
is left as it is when what the model holds of it is within rounding of the whole.
That takes the fitted model: loadings given alone do not tell it as well, so give
`orthomax()` the model when wavelengths are constant.
`node tools/check_projection.mjs`.

```js
// The same for a whole model: orthomax() of a fitted PCA, or PCA and rotation in one step
const turned = (await pw.orthomax(pca)).rotated;              // or pw.rotatedPca.fromPca(pca, rotation)
const model = await pw.rotatedPca({ numComponents: 3 }).fit(cal);
await model.diagnostics(test);                                // Q, T² with the whole covariance of the scores, DModX, limits
await model.modelContributions(test);                         // both over the wavelengths
await pw.pipeline(pw.snv(), pw.rotatedPca({ numComponents: 3 }), pw.discriminantAnalysis()).fit(classed);
```

`decomposition.RotatedPCA` keeps the reconstruction, Q, T² and the T² of each
wavelength of the PCA it turns (PATworks' own tests, at their tolerances 10⁻¹⁰
to 10⁻¹²); on beer T², Q, covariance and shares agree with a NumPy calculation
that turns the loadings by the other method and inverts `numpy.cov`, to
5·10⁻¹⁴ (limit 10⁻⁸). `mlr()` on the turned scores predicts what `pcr()` does.
`diagnostics()` of the rotated and sparse models and of a rotated predictor has
the limits of T², Q and DModX as that of a `pca()`, with the same options and
`rows` (see *Outliers* above): T² counts every
component, as the covariance of the scores must have full rank. A rotation
leaves the plane where it is, and all limits and distances are those of the
model before it, to 10⁻¹³ on beer. Those of the rotated PCA and of six sparse
ones agree with SciPy's quantiles and NumPy's eigenvalues of the residuals to
5·10⁻¹³ (limit 10⁻⁸). For a model without a centre, a rotated
`pcr({ fitIntercept: false })` or `sparsePca({ center: false })`, give
`{ meanCentered: false }`, as in PATworks; without it DModX of new rows comes
out a little too small, and a warning says so (that of the calibration rows is
the same either way). The limits of T² hold for such a model too, though the
`pcr()` itself has none: here T² is measured from the mean of the scores.
`latentDiagnostics()` is refused, as
there: turned components have no order. `transform` refuses spectra with gaps, as PATworks does, also where
the PCA that was turned can fill them (`missingX`): fill them first.

```js
// A fitted pls(), pcr() or plsda() pipeline in turned components: the same predictions
const { rotated } = await pw.orthomax(await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal));
rotated.weights;                  // also loadings, rotations, yLoadings, scores, explainedYVarianceRatio
await rotated.predict(test);      // the fitted pipeline's own: dispose of that one last
await rotated.transform(test, { yScores: true });
```

`decomposition.RotatedPredictor`: predictions, coefficients and classes are
those of the pipeline to the last bit, T² and Q to 10⁻¹⁰ and 10⁻¹² in PATworks'
tests. A `pls()` or `pcr()` of several responses is turned like one of one:
`yLoadings` has a row for each of `responseNames`, and `yScores` are those of all
together. Evidence is these identities, and that the turned scores and response
loadings give the predictions again (to 10⁻¹⁵); no other program computes it
here. Spectra with gaps, where the model fills them (`pls()` or `plsda()` with
`missingX: "em"` and no step before it), have the scores it gives them, turned, and T² and Q as it has
them, over what was measured.

```js
// PCA with loadings that are zero at most wavelengths: their absolute values add up to at most l1Bound
const sparse = await pw.sparsePca({ numComponents: 2, l1Bound: 6 }).fit(cal);
sparse.nonzeroLoadings;           // how many wavelengths each component uses
sparse.explainedVarianceRatio;    // what each adds to the earlier ones
```

`decomposition.SparsePCA`: the rank-one components of Witten, Tibshirani and
Hastie (2009) one after the other, or all together ("als", PATworks' own
heuristic). Where the bound does not bind it is PCA; six fits on beer and on the
table, nonnegative and scaled ones too, agree with a NumPy version that finds
the threshold with SciPy's `brentq`, to 7·10⁻¹³ (limit 10⁻⁸). With
`nonnegative: true` the search starts from PCA's sign (its largest loading is
positive); PATworks starts from the sign LAPACK gives, so there it can end
elsewhere.

```js
// Components of curved structure, from a kernel
const curved = await pw.kernelPca({ numComponents: 2, kernel: "rbf" }).fit(cal);
await curved.transform(test);     // scores; there are no loadings and no way back to spectra
```

`decomposition.KernelPCA`: with a linear kernel the scores are PCA's; with the
rbf and polynomial kernels eigenvalues and scores agree with scikit-learn's
`KernelPCA` on beer, and the automatic widths with NumPy and SciPy, to
2·10⁻¹⁴ (limit 10⁻⁸). The eigenvalues come from a tridiagonal form, and of the
vectors only those that are kept; with all 39 components of beer they are those
of the one-sided Jacobi method. None of these four was compared with MATLAB. All three
PCAs are steps too, refitted in every fold.

<!-- ---- maps -->
### Maps of the samples: t-SNE, UMAP and how far to trust them

```js
// How many of the neighbours on a map are neighbours in the spectra (value), and how many of those the map keeps (continuity)
const pca = await pw.pca({ numComponents: 2 }).fit(cal);
const { value, continuity } = await pw.trustworthiness(cal, await pca.transform(cal), { numNeighbors: 5 }); // or [5, 10]: lists
```

`metrics.trustworthiness` (Venna and Kaski 2001, 2006): 1 for a perfect map,
about 0.5 for one drawn at random. PATworks' own tests hold at their tolerances
(four points by hand, the definition term by term to 10⁻¹²), and on three data
sets both scores are those of scikit-learn's `trustworthiness`, to 10⁻¹⁶ (limit
10⁻¹²). Data and map that name other samples are refused, which PATworks does
not see.

```js
// Exact t-SNE of up to some thousand samples; it tells how far it is, and what onProgress throws ends it
const map = await pw.tsne(cal, { perplexity: 13, onProgress: ({ stage, done, total }) => show(stage, done / total) });
map.embedding;                    // rows x numComponents, row-major; also klDivergence, costHistory, achievedPerplexity, warnings
map.objective({ X: map.embedding, rows: cal.rows }); // { cost, gradient } of any coordinates of these samples
await pw.trustworthiness(cal, map);
```

`decomposition.TSNE` (van der Maaten and Hinton 2008). PATworks' own tests hold
at their tolerances, among them its gradient against finite differences
(2·10⁻⁹, limit 2·10⁻⁶). On five groups in 10 variables and on the beer
spectra the widths agree with SciPy's `brentq`, the divergence and its gradient
with scikit-learn's, to 2·10⁻⁷ (limit 10⁻⁶; the search for a width stops at
10⁻⁷), and 300 steps with a NumPy version to 3·10⁻⁷ (limit 10⁻⁶), at learning
rates of 20 and 5: at the default of 200 the samples are thrown about at first,
rounding grows to the first digit within a hundred steps, and a whole map can
only be judged by its neighbours, see below. Stages of the progress:
"distances", "neighbours", "map". `transform` gives the map for the training
spectra and refuses others, as PATworks, so it is no step of a pipeline. The
memory is counted as PATworks does (512 MB: about 2300 samples); this version
uses about a twelfth of it. 1000 spectra of 500 wavelengths take about 12 s, 250
take 1 s (Node on the test machine).

```js
// UMAP: a step of a pipeline, and a model on which new samples can be placed
const umap = await pw.umap({ numNeighbors: 10 }).fit(cal, { onProgress });
umap.embedding; umap.graph; umap.neighborIndices;       // and rho, sigma, curveA, curveB, trainIds
await umap.transform(test);       // { ids, scores, columns, names }; each row by itself
```

`decomposition.UMAP` (McInnes, Healy and Melville 2018). PATworks' own tests
hold. The neighbours are scikit-learn's, widths and graph agree with `brentq`
and the curve of the map with SciPy's `curve_fit`, to 8·10⁻⁷ (limit 10⁻⁵);
the descent on given weights and the place of new samples, both rewritten in
NumPy with its own mt19937, agree number for number (4·10⁻¹³, limit 10⁻⁸). Its
seeds do not give MATLAB's maps: normal numbers and eigenvectors come by other
methods. Stages of the progress: "neighbours", "map". 1000 spectra of 500
wavelengths take about 2 s, 3000 take 12 s.

How well the maps keep neighbours, beside scikit-learn's exact t-SNE and
umap-learn on the same data with seeds 0 to 4 (trustworthiness of the 5 nearest;
medians, lowest to highest in brackets, t-SNE from random starts; the PCA start,
continuity and 10 neighbours are in the check):

| Data | Maps | here | the other program |
| --- | --- | --- | --- |
| five groups, 10 variables | t-SNE, both with learning rate 200 | 0.9741 (0.9733 to 0.9748) | 0.9742 (0.9736 to 0.9746) |
|  | t-SNE, each with its default (200, 50) | 0.9741 (0.9733 to 0.9748) | 0.9741 (0.9737 to 0.9745) |
|  | t-SNE, here 20, there its default | 0.9742 (0.9736 to 0.9749) | 0.9741 (0.9737 to 0.9745) |
|  | UMAP, both 500 rounds | 0.9661 (0.9643 to 0.9685) | 0.9660 (0.9643 to 0.9681) |
|  | UMAP, each with its default (300, 500) | 0.9633 (0.9614 to 0.9637) | 0.9660 (0.9643 to 0.9681) |
| a curve in 6 variables | t-SNE, both with learning rate 200 | 0.9993 (0.9993 to 0.9994) | 0.9994 (0.9993 to 0.9994) |
|  | t-SNE, each with its default (200, 50) | 0.9993 (0.9993 to 0.9994) | 0.9994 (0.9993 to 0.9994) |
|  | t-SNE, here 20, there its default | 0.9994 (0.9993 to 0.9994) | 0.9994 (0.9993 to 0.9994) |
|  | UMAP, both 500 rounds | 0.9992 (0.9991 to 0.9992) | 0.9991 (0.9990 to 0.9993) |
|  | UMAP, each with its default (300, 500) | 0.9990 (0.9989 to 0.9991) | 0.9991 (0.9990 to 0.9993) |
| 60 beer spectra after SNV | t-SNE, both with learning rate 200 | 0.9728 (0.9724 to 0.9744) | 0.9714 (0.9686 to 0.9758) |
|  | t-SNE, each with its default (200, 50) | 0.9728 (0.9724 to 0.9744) | 0.9815 (0.9791 to 0.9819) |
|  | t-SNE, here 20, there its default | 0.9815 (0.9805 to 0.9832) | 0.9815 (0.9791 to 0.9819) |
|  | UMAP, both 500 rounds | 0.9683 (0.9644 to 0.9699) | 0.9684 (0.9628 to 0.9733) |
|  | UMAP, each with its default (300, 500) | 0.9669 (0.9621 to 0.9687) | 0.9684 (0.9628 to 0.9733) |

With the same learning rate or rounds the maps are as good. With PATworks'
defaults they are worse, by more than the seeds of the other program differ, in
two places: t-SNE of the beer spectra (scikit-learn takes a smaller learning rate for few samples and
forgets its speed after the exaggeration, PATworks carries it on) and UMAP of the
five groups (300 rounds instead of 500). The defaults here are PATworks'; for
some tens of samples `learningRate: 20` gave the lower divergence and the better
neighbours (chosen after eight settings were tried on these same data), and
`maxIterations: 500` helped UMAP a little.

None of the three was compared with MATLAB. `node tools/check_maps.mjs`.

<!-- ---- multiway -->

### Three-way data: PARAFAC, Tucker, N-PLS; and MLPCA

```js
// 40 samples x 25 emission x 12 excitation channels. The numbers in C order: the last index, excitation, runs fastest.
const cube = { data, shape: [40, 25, 12], labels: [ids, emission, excitation] };
const model = await pw.parafac({ numComponents: 3, maxIterations: 2000 }).fit(cube);
model.factors;            // one { X, rows, cols, labels } per mode: amounts, emission profiles, excitation profiles
model.coreConsistency;    // in %, near 100 while the components belong
await model.transform(newCube);     // the amounts in new samples
await model.diagnostics(newCube);   // scores, reconstruction, qResiduals, relativeReconstructionError
await pw.tucker({ ranks: [4, 3, 2], algorithm: "hooi" }).fit(cube);
```

An array of three or more modes is `{ data, shape, labels }`: a flat list, the
sizes, and for each mode a list of texts or numbers, or null (`labels` may be
left out). Nested lists do too. `pw.multiwayPCA()` takes the same object and
leaves the labels aside. All arrays that a model gives (`mean`,
`featureBasis`, `core`, a reconstruction) have this form and the order of
modes of the data. New samples need the other modes of the fit, in size and,
where both have labels, by label (`AXIS_MISMATCH`). A missing value is NaN
(null is refused) and needs `missingX: "em"`; new samples must be complete.
`dispose()` frees the model.

Two kinds of gaps cannot be filled, and a warning names them. One is a channel
without a value in any sample: leave it out. The other, with `center: true`
(the default of Tucker, not of PARAFAC), is a single cell that no sample has,
as when scatter is cut out of every landscape at the same place. Its mean is
unknown, and the fit keeps the mean of all values for it, in PATworks too; so
`imputedValues`, `mean` and `reconstruct()` are wrong there, and so are the
scores of new samples that have a value there. With `center: false`, and fewer components than the sizes of the
modes allow (a Tucker model with all of them can take any shape), the model
fills it from the other cells.

`multiway.PARAFAC` and `multiway.Tucker`, with every option of PATworks: starts
from singular vectors or random numbers, HOSVD and HOOI, gaps filled during
the fit, the samples in any mode, four modes and more. PATworks' PARAFAC has no
constraints (nonnegative profiles, say), so there are none here.

To compare two fits: in PARAFAC every profile has length one and a positive
largest entry, the amounts (`trainingScores`, the matrix of the samples in
`factors`) have the size, and the components stand by the length of their
amounts, the largest first. A profile with both signs can still come out
mirrored in two modes. `coreConsistency` first gives every component the same
size in all modes, as the N-way toolbox does (`corcond.m`), so it does not
depend on which mode the samples are.

Evidence. What PATworks' own tests state of the two holds at their tolerances
(48 cases; `tools/extract_multiway_fixtures.py`). A calculation in NumPy and
SciPy, written from the definitions (`tools/make_multiway_reference.py`), finds
the same: exact recovery of arrays made of profiles; on a noisy landscape the
least sum of squares of ten random starts, with its profiles, and the same sum
after every sweep from both starts; the same core consistency, also where it
differs by how the sizes are shared; the subspaces of HOSVD and HOOI; with 12 %
of the cells missing, the least squares over the observed cells alone. Limits
and observed differences are in
`crates/patworks-core/tests/multiway_models.rs`. Tried once by hand on the
measured fluorescence landscapes that come with PATworks (Dorrit; not copied
here), with the scatter cut out as NaN: four components follow the four
analytes (r 0.97 to 1.00), core consistency is above 99 %, and with a fifth far
below zero. With the scatter left in, only two do. Not compared with MATLAB.
`node tools/check_multiway.mjs`.

N-PLS predicts reference values from such an array:

```js
const Y = { data: references, shape: [40, 2], labels: [ids, ["protein", "fat"]] };  // or a list, for one response
const npls = pw.npls({ numComponents: 3 });
const cv = await npls.crossValidate(cube, Y, { method: "venetian", folds: 5 });  // predictions, perResponse, score, foldScores
const calibration = await npls.fit(cube, Y);
await calibration.predict(newCube);            // { data, shape: [samples, 2], labels }
await calibration.diagnostics(newCube, newY);  // scores, predictions, residuals, reconstruction, qResiduals, perResponse
await pw.pipeline(pw.npls({ featureShape: [12, 25] })).fit(dataset);  // samples in the rows of a dataset
```

`multiway.NPLS` (Bro 1996; de Jong 1998), with every option of PATworks: one or
several responses, three modes or more, the samples in any mode. `factors` has
the scores and one matrix of weights per other mode, `core` the least-squares
core of these. Samples whose array is not complete, or without a reference
value, are refused: PATworks does so too. Fill the gaps, and only them:

```js
const filler = await pw.parafac({ numComponents: 3, missingX: "em", maxIterations: 2000 }).fit(cube);
filler.missingIndices.forEach((at, k) => { cube.data[at] = filler.imputedValues[k]; });
```

(Samples given as rows, for `featureShape` below, go to `parafac()` as the same
`data` with `shape: [samples, emission, excitation]`.)

Its `reconstruct()` is the model at every place, so it would replace the
measured values too, and with them whatever PARAFAC did not describe. Values
filled before a cross-validation know the samples that it leaves out: its error
can come out too low. The names of the responses, where both have some, must
be those of the fit in `diagnostics()` and `score()` (`AXIS_MISMATCH`).

With `featureShape` a sample is one row, and `pw.npls()` is a model for every
route that takes one (`pipeline`, `crossValidate`, `gridSearch`,
`permutationTest` and so on), with one response or with all of a dataset that has
several. The first size of `featureShape` is the one that runs fastest, as in PATworks: rows made by
flattening emission x excitation, the excitation fastest, have
`[excitation, emission]`. Rows with names of their columns in `labels` need the
same names in new rows (`AXIS_MISMATCH`), as the spectra of a dataset need its
axis.

`crossValidate(array, Y, ...)` of the model itself is for arrays. It takes the split options, `foldIds` or `splits` (any design of
`pw.makeSplits()`: groups, repeats, a hold-out), `scoring`, `aggregation` and
`weights`. A metric is the mean over the responses, as in PATworks; where their
units differ, read `perResponse`.

What PATworks' tests state of it holds at their tolerances (23 cases). The
independent calculation (`tools/make_npls_reference.py`) searches for the
weights directly, over all profiles at once, solves the core as one regression
on the written-out product, and refits every fold; with a mode of size one it
is PLS of several responses by NIPALS, and with one response the predictions
of `pw.pls()`. Limits and observed differences are in
`crates/patworks-core/tests/npls_models.rs`. Not compared with MATLAB.

Maximum likelihood PCA (`multiway.MLPCA`; Wentzell and others 1997) is for a
matrix, or a dataset, whose values each have a known standard deviation:

```js
const mlpca = await pw.mlpca({ numComponents: 2 }).fit(X, standardDeviations);  // both { X, rows, cols } or rows; X also a dataset
mlpca.loadings;  mlpca.trainingScores;  mlpca.objective;  // the weighted sum of squared residuals
await mlpca.transform(newX, newStandardDeviations);       // each value counts by its own
await mlpca.diagnostics(newX, newStandardDeviations);     // scores, reconstruction, weightedResiduals
```

Nothing is centred. Equal standard deviations give the uncentered singular
value decomposition. It is not a pipeline step, in PATworks neither: a pipeline
has no place for the standard deviations.

A missing value is refused (NaN, and null as JSON writes it). A number in its
place with a standard deviation far above the others, and above the values
themselves, hardly counts, but it is where the search starts. So begin with the
mean of the variable, fit one component, let the model fill the gaps, and add
one component at a time:

```js
let model;                                      // X and standardDeviations: { X, rows, cols }; gaps: the places of the missing values in X.X
for (let numComponents = 1; numComponents <= 3; numComponents++) {
  model = await pw.mlpca({ numComponents }).fit(X, standardDeviations);
  const { X: values } = await model.reconstruct();
  gaps.forEach((at) => { X.X[at] = values[at]; });
}
```

Tried on 1,680 made-up tables with 3 to 10 % of the values missing, most of
them with some samples 5 to 30 times as strong as the others: none ended more
than 5 % above the sum of squares of the fit from the right values. With the
mean alone 112 did, with 0 154, each time about half of them without a warning.
Where all samples are about equally strong the mean alone is nearly always
enough.

PATworks' tests of it hold at their tolerances (25 cases). In NumPy and SciPy
(`tools/make_mlpca_reference.py`) the sum of squares is minimised directly over
all scores and loadings; where the standard deviations are one number per row
times one per column the optimum is known in closed form; and the sum after
every iteration comes from a second program. The three matrices tried end at
the least sum found, to 1e-8 of it. That is not so for every matrix. PATworks
starts twice, from the singular vectors of the data and, if that begins lower,
of the data over their standard deviations, and says that this does not certify
the best model. Tried once with 16 x 7 values: with standard deviations within
a factor of ten the best of eight random starts was reached every time (50 of
50); spread over a factor of 300 it was missed 11 times of 25, and over a
factor of 3000 18 times of 25. Limits and observed differences are in
`crates/patworks-core/tests/mlpca_models.rs`. Not compared with MATLAB.

Differences from PATworks:

- Arrays are in C order, MATLAB's are not; places of gaps (`missingIndices`)
  count from 0 in `data`.
- `coreConsistency` (Bro and Kiers 2003) is not in PATworks.
- `initialization: "random"` starts from other draws than MATLAB for the same
  seed (the same generator, but MATLAB's method for normal deviates is not
  known): the end is the same where the search finds the best fit, the number
  of iterations is not.
- Singular vectors have no sign of their own: the bases of Tucker, and the first
  value of PARAFAC's `objectiveHistory` (before any iteration), can differ by it.
- A fit that used up `maxIterations` says so in `warnings`, and so does an
  N-PLS that ended with fewer components than asked for, with the reason, and
  a fit with gaps that nothing can fill.
- The random start of N-PLS, for four modes or more only, is from other draws
  than MATLAB's; the weights found are the same where both reach the best ones.
- `npls().crossValidate()` scores by the name of a metric, not by a function
  of yours, and does not give the fitted models of the folds
  (`ReturnModels`). Its result has the predictions and the fold of every
  sample, from which any other score follows. A number of references that does
  not fit has the identifier `patworks:multiway:Responses` in `diagnostics()`
  too, where PATworks has one of its regression models.
- MLPCA has no `NJobs`: its solves run one after the other. Where weighting
  leaves the loadings without full rank for a row, its scores are the shortest
  solution by singular values, with `pinv`'s tolerance and not `lsqminnorm`'s.
<!-- ---- imaging -->
### Similarity to target spectra

```js
// One cosine for every spectrum and every target: 1 the same shape, 0 unrelated, -1 opposite.
const { scores, ids, targetIds } = await pw.spectralSimilarity(spectra, library);      // "sam"; scores is { X, rows, cols }
await pw.spectralSimilarity(spectra, library, { method: "ace", clutter: background }); // the target a small part of each; or "gsam"
```

`detection.spectralSimilarity`, complete: the spectral angle mapper (Kruse et
al. 1993), the same after whitening with the covariance of background spectra
(GSAM), and the adaptive cosine estimator (Kraut and Scharf 1999; signed, as in
PATworks). It holds what PATworks' own tests state, at their tolerances, and
agrees to 10⁻¹² with the definitions on the dense covariance in NumPy and SciPy
(limit 10⁻¹⁰): on beer, whose 926 wavelengths take a ridge, and on 72 made-up
pixels, where GSAM and ACE put six with 6 % of a target above all others and
SAM does not. Not compared with MATLAB.

As in PATworks, `"sam"` ignores `clutter`, and a spectrum without a direction
(all zero, or for ACE equal to the mean of the clutter) scores NaN and is
listed. New here: targets or a clutter on another axis than the spectra, or in
another unit (not another spelling of it), are refused, and a clutter that varies
by less than 10⁻¹⁶⁰ of its level, 0/0 in PATworks, is taken as any other.
`node tools/check_imaging.mjs`.

### Pure pixels of an image

```js
// The 3 most different pixels, and the fractions of these in every pixel. One row per pixel,
// down the first column of the image, then down the second: MATLAB's reshape(cube, [], bands).
const { endmembers, pixelIndices, abundances, residual, converged } =
  await pw.unmixSuccessiveProjection(spectra, 3, { imageSize: [height, width], mask }); // mask: true for the pixels to use
```

`detection.unmixSuccessiveProjection`, complete: successive projection (Gillis
and Vavasis 2014), then least squares with fractions of at least 0 that sum to 1,
by accelerated projected gradient as in PATworks. It holds what PATworks' own
tests state, at their tolerances. On 48 made-up pixels it takes the same pixels
and the same number of steps as NumPy, and its fractions are within 10⁻⁷ of the
exact minimum, found there by trying every set of materials. Not compared with
MATLAB.

`converged` is false after 500 steps for a material too many, which is noise, and
also for real materials that look alike. Of four of these in a made-up image (each
with a cosine of 0.88 to the next) the fractions were right to 0.005 by then, and
settled in 722 steps. Three materials settled at once, off by 0.56 and with a
largest residual 160 times higher; five lowered it by 3 %. So the residuals tell how
many there are, and `converged` whether to allow more steps.

Mask empty and edge pixels first. The fractions sum to 1, so a pixel with less signal
than the materials keeps a high residual whatever their number: with one nearly empty
pixel in that image the largest was 4.24 with three, four and five materials. Compare
the median too, which still told them apart there (0.204, 0.008 and 0.008); a material
in a few pixels shows in the largest alone. Where the thickness changes from pixel to
pixel, even by 1 or 2 %, a material too many lowers the median as well: go by the
largest there. With 20 % neither need tell.

New here: rows instead of a cube (`imageSize` is checked and given back), rows
counted from 0, the ids of the chosen pixels, and used pixels with a gap are
refused by name. `node tools/check_imaging.mjs`.

### Known materials in an image

```js
// Each pixel: directions of the image's own background, plus the targets in amounts of at least 0.
const found = await pw.iterativeTargetDetection(spectra, library, { imageSize: [height, width], clutterComponents: 2 });
found.pixelClass;      // per pixel: "clutter", "possible", "detected", "no-call" (explained by neither) or "excluded" (mask)
found.classifications; // the same per pixel and target; found.scores: { X, rows, cols }, in SDs of the background
found.model;           // plain data: thresholds, background and scales
```

A pixel that an earlier pass called possible or no-call stays so, also where its
final score or residual is within the limits, as in PATworks. The same image called
once more with the model (below) can therefore differ in these. A fit takes a while:
128 x 128 pixels of 200 variables 7 to 12 s on a computer, in 5 passes; calling them
with the model took 1 to 2 s. So fit a larger image on a part that shows all of its
background, with 40 pixels for each variable or more, and call the whole with the
model. At 128 x 128 that part is half of the image and saves less than half of the
time, as it took 8 passes: it pays for images much larger, or with fewer variables. (On
made-up images a model of 10 pixels for each variable called three times as many
background pixels of another image no-calls as one of 80.)

`detection.iterativeTargetDetection`, complete: the background's directions
(uncentred) and the targets fitted together (ELS), by default weighted with the
covariance of what the background varies in beside them (GLS); scores from the
signed amounts in the background; a limit of the residual after Jackson and
Mudholkar, or a scaled chi-square where their formula has none; and refits
without the pixels that stood out until none does (Gallagher and Watson; Forland,
Gallagher and Johnson 2025). It holds what PATworks' own tests of it state, at
their tolerances. On their scene, on 140 made-up pixels and on beer at every 8th
wavelength it gives the calls and passes of a calculation in NumPy and SciPy with
dense weights and every set of targets, and its numbers to 10⁻⁹. A case of four
pixels is checked by hand. Not compared with MATLAB.

New here: rows instead of a cube; names from the ids of a dataset of targets; a
dataset brings its axis, which the model keeps, and targets on another axis or in
another unit are refused; and refusals name the pixel. Left out: the deprecated
names of options and result fields.
`node tools/check_imaging.mjs`.

### The next image, with the same detector

```js
// Nothing is fitted: every pixel is called by itself, with the background, scales and limits of the first image.
const next = await pw.applyTargetDetection(found.model, spectra2, { imageSize: [height, width] }); // or JSON.parse() of a saved model
```

`detection.applyTargetDetection`, complete but for results that PATworks itself
saved before its models had a version. It holds what PATworks' own tests of it
state, at their tolerances: the same numbers for the image of the fit, for a pixel
alone, and for the pixels in another order. A second made-up image agrees with
NumPy and SciPy to 10⁻⁹, call by call. Not compared with MATLAB. A model of a
dataset, or of rows with `axis` and `axisUnits`, calls only spectra on the same
axis, as in PATworks; one of plain rows counts the variables, also of a dataset.
New here: units are compared where both sides have one, and "cm-1", "cm^-1" and
"1/cm" are one unit. The axis of a dataset may lack it: `axis` alone then fits its model.
`node tools/check_imaging.mjs`.

### A large image, strip by strip

```js
await pw.scoreTargetTiles(found.model, spectra, { imageSize, tileHeight: 32,
  sink: (rows, tile) => count(rows, tile.pixelClass) }); // each strip as it is called; without a sink the results of the whole image
const drawn = (rows, tile) => { draw(rows, tile.pixelClass); return new Promise(requestAnimationFrame); };
await pw.scoreTargetTiles(found.model, spectra, { imageSize, sink: drawn }); // on a page: a frame between the strips, so that they show one by one
```

`detection.scoreTargetTiles`, complete: `applyTargetDetection` on a few image rows
at a time, so that the engine holds one strip. It holds what PATworks' own test
states, and strips of 1, 3, 10 and 64 rows give every number of the whole image to
the last digit. New here: a tile names its pixels (`pixelIndices`), the results per
pixel stay in the order of the spectra instead of maps, all spectra are checked
before the first strip is given away, and a strip waits for the promise that `sink`
gave for the one before (a dataset is copied at the first one, as it could change
meanwhile).
`node tools/check_imaging.mjs`.

### What stands out in the lines of a camera

```js
let detector = await pw.streamingRx({ warmupLines: 20, updateLimit: 8 });
for (const line of lines) {           // the spectra of one line, one row per pixel
  const found = detector.score(line); // found.distances: per pixel, from the background of the lines before
  detector = found.detector;          // for the next line; the one before stays as it was
}
// Several lines at once: pixel 0 of every line first, then pixel 1 of every line, and the distances likewise.
const strip = lines[0].flatMap((_, pixel) => lines.map((line) => line[pixel])); // not lines.flat(): it is accepted, and wrong
detector.score(strip, { imageSize: [lines.length, lines[0].length] });
```

`detection.StreamingRX`, complete: Mahalanobis distances (Reed and Yu 1990) to a
mean and covariance that follow the lines with exponential weights, after sparse
random projections. It holds what PATworks' own tests state, at their tolerances.
On 16 made-up lines it agrees to 10⁻⁹ with NumPy and SciPy, which weigh every line
at once and draw the projections with NumPy's own Mersenne Twister; lines given
one by one or together give the same to the last digit. PATworks' random numbers
are drawn here as MATLAB documents them; that the projection of a seed is MATLAB's
has not been compared.

New here: a dataset brings its axis, and later lines on another, or in another unit,
are refused; and a `regularization` that is lost beside large variances is refused
with advice instead of a failed factorization. `node tools/check_imaging.mjs`.

<!-- ---- trees -->
### Random forests

```js
// Trees on six scores. Each tree leaves out about a third of the samples, and predicts them.
const pipeline = pw.pipeline(pw.snv(), pw.pca({ numComponents: 6 }), pw.randomForestRegressor({ numTrees: 300, permutationImportance: true }));
const fitted = await pipeline.fit(cal, { onProgress: ({ done, total }) => print(`${done} of ${total} trees`) }); // an error thrown here stops it
await fitted.predict(test);      // also in crossValidate, gridSearch, nestedValidate, permutationTest, splitConformal, recipe
fitted.details;                  // oobError (RMSE), oobR2, oobPredictions, impurityImportance, oobPermutationImportance (in the order of outputAxis or features)
await fitted.diagnostics(test);  // predictions, treeStd (how far apart the trees are), residuals, metrics
fitted.trees();                  // every tree, node by node; also inBag() and binEdges()

// For classes: labels, and the share of the votes for every class.
const forest = await pw.pipeline(pw.snv(), pw.randomForestClassifier({ splitCriterion: "gini" })).fit(classes);
(await forest.predict(test)).probabilities; // also in crossValidate, gridSearch, nestedValidate, permutationTest, recipe
forest.details;                  // oobError (share of wrong classes), oobLabels, oobProbabilities, both importances
```

`regression.RandomForest` and `classification.RandomForest` (Breiman 2001) with
all their options but `NJobs`: there is one thread. PATworks refuses several
responses too. `null` (or `Infinity`) stands for its `Inf`. A tree gives a sample
the shares of the classes in its leaf; their mean is what is called the votes
here, and of equal ones the first class of the alphabet wins, as in PATworks.

How a tree grows is PATworks' (`+internal/+trees`), rule by rule: at most
`numBins` cuts for each variable, at the ranks of its values; node after node in
the order they are made; the largest fall of the squared error (Gini or entropy
for classes), and of equal ones the variable tried first and then the lower cut.
That last rule matters for spectra, where many wavelengths part a few samples in
the same way.

The draws are not MATLAB's: PATworks takes a substream of `mrg32k3a` for each
tree, and how MATLAB seeds it is not published. Here tree t has the Mersenne
Twister started from the seed and t. So the forest of a seed is another one than
in MATLAB. As in PATworks, a tree depends on the seed and its number alone: a
longer forest begins with the same trees, and asking for the permutation
importance changes none.

Evidence: one tree is the same, split for split, as that of a grower written in
Python from the definition of CART, on drawn data where no two splits are equally
good; there scikit-learn's tree parts the samples in the same way. (Its
thresholds are the middle of the gap between two samples of a node; PATworks'
the middle between the lower one and the next value of any calibration sample. A
new sample in between can go another way.) With equal splits, on integers and on
beer, the trees are those of PATworks' source line by line in NumPy. Whole
forests with the same draws in NumPy (`RandomState([seed, t])`) have the same
trees, and their predictions, out-of-bag results and importances agree to 10⁻¹⁵
of their size. Over 8 seeds the mean error, out of bag and on new samples, is
within the scatter of 20 forests of scikit-learn's trees (beer: 1.51 and 1.46 out
of bag, 1.10 and 1.10 on the test samples; three drawn classes: 17 % and 18 %
wrong out of bag, 18 % and 18 % of new samples). PATworks' own tests hold. Not
compared with MATLAB.

Time in Node, for a number and for three classes; up to twice as long when the
machine was busier. An iPad was not measured.

| | beer, 40 × 926 | 700 × 600 |
| --- | --- | --- |
| 100 trees | 0.05 s, 0.01 s | 0.7 s, 0.1 s |
| with the permutation importance | 0.05 s, 0.01 s | 1.3 s, 0.1 s |
| each split chosen among all variables | 0.1 s, 0.1 s | 2.1 s, 0.6 s |
| 500 trees | 0.15 s, 0.03 s | 2.8 s, 0.2 s |
| 10-fold cross-validation, 100 trees | 0.3 s, 0.1 s | 5.1 s, 0.8 s |

(The classes were easy to part: 5 to 8 nodes a tree, 223 for the number.) On 786
spectra of 2729 points a forest for a number took 6 s and its cross-validation in
5 folds 26 s. `numPredictorsToSample` is what counts there: with a tenth of the
variables in place of a third it is well over twice as fast, and on beer the
error was no larger.

`fit(dataset, { onProgress })` is called ten times a second with
`{ stage: "trees", done, total }`; the Stop button of the Script cell ends a run
at any time. `node tools/check_trees.mjs`.

### Gradient boosting

```js
// A sum of small trees, each fitted to what those before it leave over. Tune it: here by a search on the same folds.
const build = ({ numTrees, maxDepth }) => pw.pipeline(pw.snv(), pw.pca({ numComponents: 6 }), pw.gradientBoostingRegressor({ numTrees, maxDepth, subsample: 0.5 }));
const { bestEstimator } = await pw.gridSearch(build, { numTrees: [50, 200], maxDepth: [1, 2, 3] }, cal, { method: "venetian", folds: 10 });
bestEstimator.details;                 // numTreesFitted, initialPrediction, trainLoss, validationLoss, validationRows, impurityImportance
await bestEstimator.predictStages(cal); // values[k]: the predictions after k + 1 trees; also trees(), binEdges() and diagnostics(dataset)

// Or let samples that no tree learns from say when to stop: the trees up to their least error are kept.
await pw.pipeline(pw.snv(), pw.gradientBoostingRegressor({ numTrees: 500, validationFraction: 0.2 })).fit(cal, { onProgress: ({ done, total }) => print(`${done} of ${total}`) });

// For classes the same search, by the share of right classes.
const forClasses = ({ maxDepth }) => pw.pipeline(pw.snv(), pw.pca({ numComponents: 6 }), pw.gradientBoostingClassifier({ numTrees: 50, maxDepth }));
const { bestEstimator: boosted } = await pw.gridSearch(forClasses, { maxDepth: [1, 2, 3] }, classes, { method: "venetian", folds: 10 });
await boosted.predict(test);   // labels, probabilities and decision: the scores that they are the softmax of
boosted.trees();               // for each stage its trees, one for each class (one in all for two classes)
```

`regression.GradientBoosting` and `classification.GradientBoosting` (Friedman
2001, 2002) with all their options and defaults: least squares from the mean
response on; for classes the multinomial deviance from the shares of the classes
on, one Newton step in every leaf. `null` (or `Infinity`) stands for PATworks'
`Inf`. The trees are those of the forests above, on the cuts of the rows that
are fitted. The training loss is the mean squared error after every tree, also
of those that early stopping drops again, for classes the mean of
-ln(probability of the own class); the importance is that of the trees kept.
`crossValidate`, `gridSearch`, `nestedValidate`, `permutationTest`,
`splitConformal` and `recipe` take the model of a number as any other, that of
classes `crossValidate` and `recipe`.

`validationFraction` holds out single rows, of every class its share, as
PATworks does. Where a sample has several spectra, one of them can be held out
while another is fitted, and boosting then stops too late: choose `numTrees` by
a cross-validation with whole batches instead.

Nothing is drawn unless `subsample`, `numPredictorsToSample` or
`validationFraction` asks for it. What is drawn is not what MATLAB draws: tree t
has the Mersenne Twister started from the seed and t + 1, the rows held out from
the seed and 1, where PATworks takes substreams of `mrg32k3a`.

Evidence: with one best split at every node of every tree, on drawn data, all
trees, losses and predictions are those of a calculation in Python from
Friedman's algorithm with trees from the definition of CART, and scikit-learn's
`GradientBoostingRegressor` and `GradientBoostingClassifier` give the calibration
samples the same values after every stage (to 10⁻¹⁵). With equal splits, on
integers and on beer (60 trees on 926 wavelengths; 25 stages for three classes,
40 for two; no draws), every split of every tree is that of PATworks' source in
NumPy, and the numbers agree to 10⁻¹⁴ of their size; so they do with subsamples,
drawn variables and early stopping from the same random numbers. PATworks' own
tests hold, with the probabilities, losses and importances that they state for
two small studies of classes. Not compared with MATLAB.

For classes the trees learn from probabilities, and where many wavelengths part
the rows alike the last digit of an exponential decides which one is taken. The
exp() and log() of two machines can differ in it. Here both are rounded to the
nearest double, so that a study gives one model everywhere.

Time in Node, on a machine with other work; an iPad was not measured. It is the
number of variables and of trees that counts.

| | beer, 40 × 926 | 700 × 600 | 786 × 2729 |
| --- | --- | --- | --- |
| 100 trees of depth 3, for a number | 0.1 s | 0.6 s | 3 to 5 s |
| 100 trees of depth 1 | 0.02 s | 0.2 s | 1 to 2 s |
| `subsample: 0.5`, a tenth of the variables at each split | 0.01 s | 0.1 s | 0.4 to 0.7 s |
| 500 trees | 0.3 to 0.4 s | 3 s | 15 s |
| 10-fold cross-validation, 100 trees | 0.7 s | 5 to 6 s | about 40 s |
| the same with half of the samples and a tenth of the variables | 0.1 s | 0.9 s | about 4 s |
| 100 stages of depth 3, for three classes | 0.3 s | 2 s | 10 s |
| 10-fold cross-validation of them | 2 s | 16 s | about 100 s |
| the same with half of the samples and a tenth of the variables | 0.2 s | 2 s | about 8 s |

Two classes take as long as a number: they share a tree. (The cross-validations
of the largest study are reckoned from fewer fits.) Progress and the Stop button
are those of the forests; a model that early stopping ends says at the end that
all is done. On whole spectra it predicted beer worse than PLS by far, as
PATworks' help warns: give it scores, bands or process data. The probabilities
of classes go to 0 and 1 as stages are added, also of samples that it calls
wrong. `node tools/check_trees.mjs`.

<!-- ---- regression -->
### Gaussian process regression

```js
// Four scores of the spectra; the kernel settings are searched, a length scale for each score
const fitted = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 4 }), pw.gaussianProcess({ ard: true })).fit(cal);
await fitted.predict(test);                                // also in crossValidate, gridSearch, nestedValidate, recipe
await fitted.predictInterval(test, { coverage: 0.95 });    // { ids, values, sd, lower, upper, quantile, ... }
await fitted.predictInterval(test, { includeNoise: false }); // of the mean of many repeated references, not of one
await fitted.diagnostics(test);                            // residuals, also over their SDs, metrics, settings
fitted.details;                                            // lengthScale, signalSD, noiseSD, logMarginalLikelihood, optimization, ...
fitted.warnings;                                           // a search that did not settle, almost no noise, too many length scales
```

`regression.GaussianProcess` (Rasmussen and Williams 2006), complete: three
kernels, one length scale or one for each variable, settings that make
the calibration most likely, PATworks' projected L-BFGS search with its bounds
and stopping rules.

What its numbers were compared with: PATworks' own tests hold at their
tolerances (those on random data with data of our own). With given settings the
predictions, SDs and likelihood agree with NumPy, and with scikit-learn, to
2·10⁻¹³ (limit 10⁻¹¹); the likelihood and its gradient with central differences
in 60-digit arithmetic to 1·10⁻¹⁴. In six searches SciPy's optimisers, from the
same three starts, ended nowhere better (within 10⁻⁸). Not compared with
MATLAB: the random starts are other draws than MATLAB's for the same seed, so
where the likelihood has several maxima the settings can differ. The search
from the starting values has no random part; `numRestarts: 0` leaves only that.

Several responses get a process each, with kernel settings of its own, in
`details.perResponse`; `predictInterval()` and `diagnostics()` have a number for
each response of a row, and `predictInterval(test).response("Fat")` those of
one. The random starts of a response are the draws after those of the responses
before it (in PATworks they come from a substream for each), so with
`numRestarts` above 0 the second can end elsewhere than it does when it is
fitted alone; without random starts each is what it is alone, to the last bit.

**The intervals assume that the model is right.** On beer (SNV, 4 components,
5 folds) 31 of the 40 left-out samples lie in their 95 % interval, not 38, and
17 of the 20 test samples. With 6 components and `ard: true` on spectra without
SNV it was 13 of 20. `pw.splitConformal()` around the pipeline sets its width
from samples set aside and needs no such assumption. Each of the three searches
took 0.1 s with 100 samples, 1 s with 400 and 6 s with 800, under Node on a
shared server: a fit takes three times that. `node tools/check_regression.mjs`.

### Two views of every sample, few with a reference

```js
// The same samples on two instruments, row for row; first.y is NaN where there is no reference value
const both = await pw.consistencyRegressor({ consistencyWeight: 1 }).fitPaired(first, second);
await both.predict(test);                                   // one model for either instrument
const own = await pw.consistencyRegressor({ method: "teacher" }).fitPaired(first, second);
await own.predict(test2, { view: "second" });               // with the constant of the second instrument
own.details;                                                // coef, intercept, center, viewOffset, labeledCount, pseudoLabelCounts, ...
```

`regression.ConsistencyRegressor`, complete: "paired", one ridge problem with
a penalty on the difference between the predictions of the views (Sindhwani,
Niyogi and Belkin 2005); "teacher", rounds of pseudo-labels (Lee 2013) with a
constant for the second view; and made-up pairs from a small generative
adversarial network. It is a model of two datasets and so no step of
`pw.pipeline()`, as in PATworks: preprocess both views before.

PATworks' own tests hold, its stored coefficients to 10⁻¹⁰. Nine fits on beer
with a made-up second instrument and on small data agree with the stacked
least-squares problem that NumPy solves in all variables (3·10⁻¹¹; limit 10⁻⁷),
the pairs taken in every round included. The network is compared with one whose
gradients NumPy takes from the two losses by a complex step, given the same
random numbers. Not compared with MATLAB: the made-up pairs are other ones than
MATLAB's for the same seed; without `syntheticCount` nothing is random.

Two things differ on purpose. With more than two channels per pair the problem
is solved in coordinates from a QR factorisation where PATworks takes them from
an SVD: the same solution. Where the penalty is lost to rounding beside the
squares of large numbers (raw counts with the default `regularization`), the
least-squares problem is solved without squaring them. For beer times a million
that agrees with 50-digit arithmetic to 10⁻¹¹, where the equations that PATworks
solves, in NumPy, are off by up to 0.18 % Plato.
The first round of "teacher" counts the constant difference between the views in
full, so a `maxDisagreement` below it takes no pair at all: a warning says so.
A fit with 600 pairs of 1700 channels takes 6 s ("teacher" 2 s), under Node on a
shared server.

### Variables that two views agree on

```js
const both = await pw.pairedBarlowRegressor({ dimension: 5, numBasis: 24 }).fitPaired(first, second); // as above
await both.predict(test2);                                  // one linear model for either instrument
both.details;                                               // coef, intercept, center, encoder, loss (of every step), converged, ...
```

`regression.PairedBarlowRegressor`, complete. The spectra of both views, as
principal component scores of equal weight, go through one linear map to a few
variables. The map is found by steps down the gradient of a loss of three parts:
each variable is the same in both views and no two say the same (the
"redundancy reduction" of Barlow Twins, Zbontar et al. 2021), and a ridge
regression on them fits the references there are. The result is one linear model
of the spectrum. Nothing in it is random. The number of steps is part of the
model: with the default 80 the loss on beer was still falling, and
`details.converged` says so.

PATworks' own test holds. The gradient agrees with one that NumPy takes by a
complex step (10⁻¹²) and with central differences. Six fits on beer with a
made-up second instrument and on small data agree with a descent written again
in NumPy, the loss of every step and the predictions of both views to 10⁻¹¹
(limits 10⁻⁹ and 10⁻⁷). Not compared with MATLAB. More variables than the
spectra have directions are refused with both numbers, as there.

A fit with 600 pairs of 1700 channels takes 7 s, under Node on a shared server.
Nearly all of it goes into the principal components: many of the 24 lie in the
noise, where the quick routes of `pw.pca()` do not hold their error limits. Here
the large components are taken out first and the others found in the rest (with
the full SVD the same fit took 43 s). On noisy spectra the values agree with the
full SVD to 10⁻¹² and the vectors to 10⁻⁹; where no cut is safe the full SVD is
used. A smaller `numBasis` is faster.

### Amounts of pure spectra, with their limits

```js
const found = await pw.bayesianCLS(mixtures, pureSpectra, { constraint: "simplex", baselineOrder: 1 });
found.posteriorMean;                                        // { X, rows, cols }: a row for each spectrum, a column for each pure spectrum
found.credibleLower; found.credibleUpper;                   // an amount lies between them with probability `confidence` (0.95)
found.posteriorCorrelation[0];                              // which amounts of the first spectrum trade places
found.noiseSigmaMean; found.diagnostics; found.warnings;    // noise of a channel; { ess, splitRHat, mcse, acceptanceRate, ... }
```

`regression.bayesianCLS`: every option but NJobs, every result. It takes a
spectrum as amounts times pure spectra, over a polynomial if asked, plus normal
noise that is independent and alike in all channels, and samples the amounts that
agree with it. "unconstrained" draws from their multivariate t distribution
directly; "nonnegative" and "simplex" walk by random steps that are taken or
refused (Metropolis), the step size set in the warm-up. Whether the chains agree
is in `diagnostics` (R-hat of split chains, effective sample size by Geyer's
rule, standard error of the mean); chains that have not settled are named in
`warnings`. The limits hold what the noise leaves open. They know nothing of a
component that is missing or of a wrong pure spectrum.

Evidence. PATworks' own tests hold at their tolerances, but for one statement:
that six 95 % intervals hold the truth depends on noise that only MATLAB draws.
With NumPy's, one amount lies 2.00 SD off in the exact posterior too, so 3 SD
are asked. In 13 cases the posterior can be had without sampling, as a t
distribution or by integration on a grid in NumPy: 80,000 draws gave means and
SDs within 2.4 standard errors, the noise to 0.06 %, with R-hat below 1.001. The
sampler written again in NumPy from the formulas, on the same random numbers,
gives the same chains (10⁻¹³; limit 10⁻⁹). Of 400 made-up mixtures, 90 %
intervals held the true amounts in 87.5 to 90.5 %.
`node tools/check_regression.mjs`, `cargo test -p patworks-core --test bayesian_cls`.

Not compared with MATLAB, whose draws are others for the same seed: PATworks
takes normal numbers from substreams of `mrg32k3a`; here every chain has a
Mersenne Twister of its own, started from the seed and the number of the chain.
Three things differ on purpose, so that units do not matter: the smallest
residual that counts, the smallest amount that "nonnegative" starts from and the
ridge of the start go with the size of the spectra, where PATworks has fixed
numbers. With amounts in mol/L and molar absorptivities its start of 10⁻⁶ would
be as large as the amounts. A pure spectrum that is zero, or that the baseline
takes out whole, is refused unless the sum or `priorPrecision` settles its
amount.

Kept as PATworks has it: the noise that is expected beforehand is that of the
starting point, the least-squares amounts moved to the nearest allowed ones.
Where the pure spectra are much alike that point can fit badly, and the limits
come out far too wide, with no warning. With "simplex" this takes a few channels
(two beers in 3 channels: the noise 15 times too large; in 10 channels 1.3
times). With "nonnegative" it takes an amount near zero: where noise makes its
least-squares amount negative it is set to zero and the others are not fitted
again. Of 60 spectra of one beer, with a second one as a pure spectrum too, the
worst had the noise 5 times too large in 58 channels, 4 times in 103 and 1.1
times in 926. `map` of "simplex" is the draw with the largest density of the
logs of the amounts, which is zero at the edge: something absent gets a small
positive `map` (0.011 in one test, at a posterior SD of 0.009), where the most
probable amount is 0. More components take more draws: with the default ones and
"simplex" the chains settled for 100 of 100 made-up spectra of two components,
99 of three, 98 of five and none of ten.

Where a pure spectrum is a mixture of the others only sums of amounts are known.
`warnings` says so with every constraint, and that one must be left out: the
chains of "nonnegative" and "simplex" hardly move along what is not known (with
"simplex" 30,000 steps each did not settle them in one test). A spectrum takes 5
to 11 ms with 2 to 5 components, a thousand 5 to 10 s, under Node on a shared
server.

<!-- ---- plots -->
### Figures

```js
// In the script cell.
plot(await pw.plots.spectra(beer, { colorBy: "role" }));                     // a line for each spectrum; a tap names it
plot(await pw.plots.spectra(beer, { colorBy: "role", summary: "mean" }));    // the mean of each group and ± 1 standard deviation
const figure = await pw.plots.spectra(cal, { colorBy: "response", exclude: [1400, 1500] });
figure.panels[0].y.label = "Absorbance";    // plain data: read it, or change it before it is drawn
figure.tables[0];                           // the numbers that are drawn; figure.info: what was computed
plot(figure);

const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
plot(await pw.plots.scores(model, beer, { colorBy: "role" }));               // LV1 and LV2 with the 95 % T² limit; those outside have their names
plot(await pw.plots.scores(model, { components: [1, 3] }));                  // without a dataset: the samples it was fitted on
plot(await pw.plots.scores(model, beer, { colorBy: "role", ellipse: "group", confidence: 0.9 }));

plot(await pw.plots.correlation(cal, { exclude: [1400, 1500] }));            // r of each wavelength with the response
plot(await pw.plots.loadings(model, cal, { components: [1, 2, 4] }));        // or kind: "weights"
plot(await pw.plots.loadingsHeatmap(model, cal, { normalize: "component" }));   // many components as a map
plot(await pw.plots.scree(model, { threshold: 0.95 }));                      // what each component explains of X and Y
plot(await pw.plots.biplot(model, beer, { colorBy: "role", maxVariables: 12 }));   // samples and variables
plot(await pw.plots.correlationLoadings(model, cal, { highlight: [1160, 1330] }));  // how much of each wavelength two components explain

plot(await pw.plots.coefficients(model, cal));                               // the regression vector
plot(await pw.plots.importance(model, cal, { method: "sr" }));               // selectivity ratio; without the option VIP with its line at 1
plot(await pw.plots.contributions(model, beer, { row: "T3" }));              // where in the spectrum the Q of a sample comes from; or statistic: "t2"
const choose = await pw.plsSelectionWorkflow({ topK: 40 });                  // the 40 with the highest VIP
plot(await pw.plots.stability(await pw.selectionStability(choose, cal), cal));   // how often each was chosen in parts of the samples
plot(await pw.plots.regions(await pw.carsSelect(cal), cal));                 // the ranges that a selection kept, over the mean spectrum
plot(await pw.plots.bootstrap(await pw.bootstrapPLS(4, cal), cal, { quantity: "coefficients" }));   // an estimate with its intervals

plot(await pw.plots.predicted(model, beer));                                 // calibration and test, with RMSEC and RMSEP
const cv = await pw.crossValidate(template, cal, { folds: 10 });
plot(await pw.plots.predicted({ calibration: model, "cross-validation": cv }, cal));   // RMSEC and RMSECV

const day = cal.ids.map((_, i) => `day ${Math.floor(i / 5) + 1}`);            // or the name of a column: "group"
plot(await pw.plots.splits(cv, cal, { groupBy: day }));                      // who trains and who is tested in every fold; which batches are torn
plot(await pw.plots.cvSchemes(cal, ["venetian", "contiguous", "group"], { groupBy: day }));   // several designs beside each other
plot(await pw.plots.cvCurve(cv, cal));                                       // RMSECV and RMSEC over the number of components
const search = await pw.plsPathSearch([[], [pw.snv()]], [1, 2, 3, 4, 5, 6], cal, { folds: 5 });
plot(await pw.plots.candidates(search, cal));                                // a line for each recipe
plot(await pw.plots.searchPath(search));                                     // which choices led to the model
plot(await pw.plots.tuning(search, cal, { parameters: "components" }));      // the score over one setting, or two as a map
plot(await pw.plots.screening(await pw.screenPLS(stages, [1, 2, 3, 4], cal), cal, { panels: "all" }));   // error against RMSECV / RMSEC
plot(await pw.plots.preprocessing(model, beer, { colorBy: "role" }));        // the spectra after every step
plot(await pw.plots.pipeline(model, cal, { predictions: cv }));              // the steps as boxes, with the errors
plot(await pw.plots.shapley(parts, cal, { view: "sample", sample: "C3" }));  // what each band adds to one prediction
plot(await pw.plots.effects([pdp, ale], cal));                               // the prediction over one variable
plot(await pw.plots.embedding(await pw.umap().fit(cal), beer.role("test"), { showReference: true }));    // new samples on a map
plot(await pw.plots.multiwayLoadings(parafac, { mode: 2, axisLabel: "Emission (nm)" }));
plot(await pw.plots.targetDetection(detection, { target: "polymer" }));      // score, decision and Q of an image
plot(await pw.plots.methodPerformance(assessment));                          // error by level, SD by scope
plot(await pw.plots.residuals(cv, cal, { limits: true }));                   // bias ± 2 SD; versus: "order", "time", "reference"
plot(await pw.plots.blandAltman(cv, cal));                                   // or two lists of numbers: two methods
plot(await pw.plots.qq(cv, cal, { addConfidenceBand: true }));               // or a list of residuals
plot(await pw.plots.residualDistribution(cv, cal, { bins: "fd" }));
plot(await pw.plots.intervals(await pw.splitConformal(template).fit(cal), beer.role("test")));
plot(await pw.plots.innerRelation(model, beer, { components: [1, 2] }));     // t against u
plot(await pw.plots.outlierMap(model, beer, { colorBy: "role" }));            // T² against Q with their limits
plot(await pw.plots.distances(model, beer, { statistic: "q" }));              // a bar for each sample; or "t2", "cooks"
plot(await pw.plots.latentDiagnostics(model, beer, { components: 2 }));      // with the first two alone
plot(await pw.plots.regressionInfluence(model, cal, { method: "refit" }));   // Cook's distance; residual over leverage
plot(await pw.plots.outlierTriage(model, beer));                             // what is the matter with which sample
plot(await pw.plots.influence(model, beer, { samples: ["T3", "C1"] }));     // where in the spectrum it comes from
plot(await pw.plots.mccvOutliers(await pw.mccvOutlierMap(4, cal)));
plot(await pw.plots.comparison(paired, { view: "groups" }));                   // of pw.pairedModelComparison()
plot(await pw.plots.permutation(test, { alpha: 0.01 }));                       // of pw.permutationTest()
plot(await pw.plots.classScores(simca, kinds, { classes: ["low", "high"] }));  // the Coomans plot
plot(await pw.plots.confusion(simca, kinds));
plot(await pw.plots.detectionPerformance(detected));                           // of pw.detectionPerformance()
plot(await pw.plots.trajectory(model, beer, { chart: "shewhart" }));           // over the column Time, or the order
plot(await pw.plots.residualControlChart(charted));                            // of chart.update(residuals)
plot(await pw.plots.transfer(first, second, transferred));                     // two instruments
plot(await pw.plots.spectralRegistration(registration, raman, { row: "S1" }));
plot(await pw.plots.designSpace(plan, surface));                               // of pw.doe; also of designSpaceMC()
plot(await pw.plots.landscape(eem, { sample: 1, contours: 6 }));               // a matrix, or a sample of three-way data
plot(await pw.plots.challenge(challenged));                                    // of pw.challengeModel()
plot(await pw.plots.spectralPrecision(precision));                             // of pw.assessSpectralPrecision()
```

PATworks' plots (`patworks.plot`, `patworks.plotting`), one after the other: the
functions of `pw.plots` say what to draw (`web/plots.js`), and `plot(figure)` in
the script cell draws it (`web/figure.js`; the form of a figure stands at its
head). Under each figure *Numbers and files* has its tables, and saves the
picture (PNG, with title, legend and notes) and the numbers (CSV, every one).
`colorBy` takes `"response"`, `"role"`, `"group"`, `"class"`, a column of the
file or a list, by PATworks' rule: text and at most ten different whole numbers
are groups, other numbers a scale, and what is missing is grey. `colorMode`
(`ColorMode` of `patworks.plotting`, here an option of every figure that colours
samples) asks for one or the other: `"continuous"` draws the levels 0, 5, 10 … % of
a designed study on a scale, `"categorical"` makes a group of every value. The colours
are those of the page (calibration, validation and test each keep theirs), in
both themes; seven groups of lines have a colour, those beyond are grey
together. Points of two groups can lie side by side, so they have three colours
and four shapes, for nine groups. A limit is dashed. A name that has no room is
cut so that it still says which one it is; under an axis such names stand upright.
Where several samples of a map of splits share a pixel, their colours are mixed,
and the axis says how many do.

The picture needs no figure on the page: `figurePNG(figure, { width: 800, theme:
"light" })` of `web/figure.js` is a promise of it (a `Blob`), also in a worker.

`plot.spectra` and `plotting.SpectraPlot`: what PATworks' tests state of their
labels, legends, groups and errors holds, the lines are those that Matplotlib
drew for the source PATworks was ported from, value for value, and mean and
standard deviation are NumPy's on beer to 10⁻¹³. Not compared with MATLAB. What
differs: a figure takes a dataset, not a matrix, and names and units come from
it (options that only write a label are refused by name); of more than 200
spectra (`maxLines`, at most 1000) so many are drawn, evenly spread, with the
mean and lines at ± 1 standard deviation of all over them, and the figure says
so; excluded ranges are grey. The y axis is called "Signal" unless the files
name their unit, as a dataset does not say that it holds absorbance; and
"Preprocessed signal" after a step that changes the values, which
`source.preprocessing` of the dataset names, or after a function that does, such
as `divideByReference()` or the `transform()` of a transfer or a registration. An
`inverseTransform()` takes its own step off that list again where it is the last.
A spectrum without any value has no part in a mean.

`plot.scores`, `plotting.ScoresPlot` and `plotting.addConfidenceEllipse`: the
samples on two components of `pls()`, `pcr()`, `plsda()`, `robustPls()`,
`kernelPls()`, `huberPls()` or `pw.pca()`; of a rotated, sparse, robust or kernel PCA
and of a rotated predictor too, and of a PCA of any kind at the end of
`pw.fitSteps()`, which takes the spectra before the first step. The dashed ellipse is the T² limit for a new sample,
k(n² − 1) / (n(n − k)) · F⁻¹(confidence; k, n − k), of the scores of the
calibration; the names of the samples outside, at most the 12 farthest and as
far as there is room, stand beside them, and the table says which they are.
`ellipse: "group"` draws in its place one around each group that holds the share
`confidence` of a normal distribution, with the name of the group at it and its
numbers in a second table: that is no limit for a new sample. What PATworks'
tests state holds (limit to 10⁻¹⁰, scores to 10⁻¹², a whitened PCA on the scale
of the limit), the ellipse Matplotlib drew comes out to 10⁻¹², and on beer the
limits at 95 and 99 %, the samples outside and the ellipses are those of SciPy.
The scores of the turned, sparse, robust and kernel models are the model's own, bit
for bit, and those behind steps are those of the PCA alone on what the steps give.
Of a robust model the limit is that of all its calibration samples, outliers too, as
PATworks makes it. Not compared with MATLAB. What differs: the options `Labels`, `ColorLabel` and
others that only write a label are refused; the radius of an ellipse is given as
`confidence`, not as `NStd`; `huberPls()` keeps no scores of its calibration, and has no limit;
of more than 20,000 samples so many are drawn, evenly spread in each group.

`plot.loadings`, `plotting.LoadingsPlot`, `plot.loadingsHeatmap`, `plot.scree`,
`plotting.ExplainedVariancePlot`, `plot.correlation`, `plot.biplot` and
`plot.correlationLoadings`: what a model is made of. They take `pls()`, `pcr()` and
`plsda()`, rotated or not, `robustPls()`, and `pw.pca()` or a rotated, sparse or
robust PCA, alone or at the end of `pw.fitSteps()`; a kernel PCA has no loadings.
`scree()` takes no robust model, which gives no share, but a kernel PCA, and says
that its shares are of the variance that the kernel sees. The dataset, on the axis of the model, names the axis and gives the
samples; `correlationLoadings()` needs the one the model was fitted on, or one
like it. The variables are those that reach the model, at their places on the
axis; where a selection left some out, a line has a gap and a map is open. Named
ones, such as measured properties or computed features, have their names, and more
than 40 that stand in no order on an axis are numbered. What PATworks' tests
state holds, to their limits; the lines and sums are those that Matplotlib drew;
and on beer correlations (with gaps too), loadings, weights, explained shares,
correlation loadings and the biplot are NumPy's, by singular values and by a
NIPALS of its own, to 10⁻¹³. In a biplot of every one of these models score times
loading comes back from the points and the arrows, and the correlations are Pearson's
of what reaches the model; turned and robust scores correlate with each other, so
the squares are no exact shares then, which a note says. The loadings of `plsda()` are those that its scores
and the spectra ask for, XᵀT(TᵀT)⁻¹. Not compared with MATLAB. What differs: a map
is blue below zero and red above it, not orange and blue; `loadings()` draws at
most seven components; a response that does not vary has no correlation, where
rounding could give PATworks one; `highlight` takes names and places on the axis,
not indices; `threshold` of `scree()` is off unless it is given; the samples of a
biplot are named by a tap, not by `Labels`.

`plot.coefficients`, `plot.importance`, `plot.contributions`, `plot.stability`,
`plot.regions`, `plotting.FeatureSelectionPlot`, `plot.bootstrap` and
`plotting.plotBootstrapCI`: what a model uses of the spectrum. The numbers are
those of the engine (`fitted.coef`, `vip()`, `selectivityRatio()`,
`modelContributions()`, `selectionStability`, `bootstrapPLS`), bit for bit, on
the variables that reach the model, with a gap where others were left out. What
PATworks' tests state holds within their limits, for the same made-up spectra
with NumPy's noise; on beer a PLS after SNV has the regression vector, VIP,
selectivity ratio and the shares of Q and T² of a NIPALS written in NumPy, to
10⁻¹³ of their size; the regression vector of all eight kinds of model that have
one gives their predictions; and the regions that `FeatureSelectionPlot` leaves
out are those that Matplotlib drew. Not compared with MATLAB. What differs: a
model of several responses shows the one that `response` names, and is refused
without it; the intercept in `info` of a `predictorEnvelope()` is the one that
goes with its coefficients, not the prediction at the mean spectrum; the average
of `contributions()` says of which samples it is; `bootstrap()` counts what
stays clear for each variable by itself and for all together, with simultaneous
bands in grey; `regions()` tells of a search how many of its intervals were
chosen, not their numbers; and columns in `info` (`stableIndices`, `regions`)
count from 0, as everywhere in `pw`.

Plans and searches (`splits`, `cvSchemes`, `cvCurve`, `candidates`, `searchPath`,
`tuning`, `screening`, `pipeline`, `preprocessing`) read results and compute
little of their own. What PATworks' tests state of them holds, on their made-up
results and on made-up spectra with NumPy's noise; RMSEC and RMSECV of beer after
SNV with 1 to 6 components are those of a NIPALS in NumPy to 10⁻¹³ of their size;
the last panel of `preprocessing` is what reached the model, bit for bit, also
behind a selection or a filter that learns from the response. Not compared with
MATLAB. What differs: rows, folds and candidates of `info` count from 0, as in
the results. A search has the names of the steps it tried as `candidates` beside
its results, which the figures take for their lines. `preprocessing` fits the
steps again on the calibration samples, since a fitted pipeline keeps only their
end, and refuses samples that do not give what the model saw. `pipeline` stands
upright from four boxes on (PATworks: more than six steps), has no small spectra
in it, and lists the error of every response. `tuning` puts the values of a map
side by side where they are so uneven that a cell could not be seen. `candidates`
calls a line by a number together with its setting, `window=9` (PATworks: `9`).
Groups in `splits` and `cvSchemes` stand in the order of the numbers in their names,
"batch 6" before "batch 16" (PATworks: as text). A
model or a result of one response beside the reference values of another is
refused, and so is a changed copy of the samples of a search in `cvCurve`. An unfitted
pipeline is refused, as there. Checked by `tools/check_plots.mjs`, and what is
drawn by `tools/check_figures_page.mjs`.

Results of the later families (`shapley`, `effects`, `embedding`,
`multiwayLoadings`, `targetDetection`, `methodPerformance`) are drawn as they
are. What PATworks' tests state holds, each on a real result of the function it
belongs to: Shapley values of a linear function are those computed by NumPy, its
partial dependence spans the slope times the values, the map of a detection has
every pixel in its row and column. The share of neighbours of the same group is
that of NumPy with every distance sorted. Not compared with MATLAB. What
differs: `shapley` also stands for `explain.plotImportance`, takes a sample by
its name or its number, and calls a band without a name by where it lies;
`effects` names a variable by its place on the axis, since columns count from 0
here; of more than `maxICE` samples it draws some spread over all, not the
first; `embedding` knows the samples of the map by the same numbers (PATworks:
to 10⁻¹⁰), and counts neighbours for up to 20,000; `multiwayLoadings` takes its
axis from the labels of the array; `targetDetection` colours its points by the
decision. The explained response is named, and results of different responses are
not drawn on one axis. Checked by `tools/check_plots.mjs`.

`plot.predicted` and `plotting.PredictedVsActualPlot`: predicted against
reference values, on axes that are equal, with the line where both are the same,
and under it RMSE, SEP, bias, R², slope, Syx and the ratio SD/RMSE of each set.
The first argument is a fitted regression, what `predict()` or `crossValidate()`
gave (its values are found by the ids of the samples), a list with one number
per sample, or several of these by name, each a set of its own. The name of a
set says that of its error: RMSEC, RMSECV, RMSEP, RMSEV, else RMSE; a second
dataset may follow a single model. Predictions alone do not say how they were
made, and have the name of the samples: give those of samples that were left out
by name, `{ "cross-validation": cv.predictions }`, or their error is called
RMSEC. Where the dataset holds calibration and test samples, a set with the name
of one part has the samples of that part, and any other is divided into both, so
no error is of both together; a cross-validation stays whole. What PATworks'
tests state holds, among it what is "n/a" for one or two samples; the points are
those of Matplotlib; and for a regression on three principal components of beer,
predictions and errors are NumPy's to 10⁻¹³. Not compared with MATLAB. What
differs: a dataset that holds calibration and test samples is shown as two sets;
PATworks' `Names` and `Predictions` are the names and the values of the object;
the errors stand under the figure, not in it, where they would cover points.
Of several responses the figure shows one, `{ response: "Fat" }` or its place from
0, the first when none is named; it is found by name in the model, its predictions,
a cross-validation or a second dataset, and refused where they lack it. That goes for
every model that predicts several, a `predictionEnsemble()`, a `splitConformal()` and a
`biasCorrected()` among them; of a `multiBlockRegressor()` give what `predict(blocks)`
gave. (Spectra and the scores of a PCA are drawn as they are, and `colorBy` takes
the name of any response.)

`plot.residuals`, `plotting.YResidualsPlot` and
`plotting.plotRegressionResiduals`: predicted minus reference of one set, over
the prediction, the reference, the order, a column of times or numbers of your
own; or, of what `regressionStatistics()` gives, a panel for each cohort. The
limits are the bias ± 2 standard deviations (n − 1); `addConfidenceBand` is the
band of `YResidualsPlot`, around zero and with n. What PATworks' tests state
holds, points and bands are those of Matplotlib to 2·10⁻¹², and bias, deviation,
limits and the samples outside are NumPy's on beer. Not compared with MATLAB.
What differs: a dataset with calibration and test samples is drawn as one set,
as in PATworks, but a note says that the numbers are of both together; a band
draws no dashed edges; statistics of several responses ask which one.

**Several responses in the figures.** A model of several shows its scores,
loadings, distances, contributions, VIP and inner relations as one of one does:
they are those of all responses together. A figure of one response asks which when
there are several and none is named, `{ response: "Fat" }`, where PATworks takes
the first (`predicted()` does too, and says which): `residuals`, `blandAltman`,
`qq`, `residualDistribution`, `intervals`, `trajectory`, `coefficients`,
`correlation`, the RMSE in `cvCurve`, and of
what a reference value has part in `distances` with `"cooks"`,
`regressionInfluence` and `outlierTriage`, which need the references of all. Where
the model or the data have one alone, the other side is found by its name, in
capitals or not, never by its place. (Data whose one response has no name can be
matched with none: with `response` naming one of the model these figures are drawn, and
a note asks to see that it is the same; `predicted()` refuses them.) A screen or a search of several is drawn by
the mean over them, and its axis says so. `check_plots.mjs` holds each to the
numbers of the model, and those of one response to the same figure of it alone.

`plot.blandAltman`: predicted − reference over the mean of both, with the bias
and bias ± 1.96 standard deviations. Two lists of numbers in place of a model
and a dataset are two methods or instruments, first − second, which PATworks
does not offer. What its tests state holds; the limits are NumPy's on beer.

`plotting.QQPlot` (`pw.plots.qq`): residuals in order against normal quantiles at
Filliben's places, with the least-squares line and the pointwise band of Fox
(2016). A list alone is residuals; with a dataset it is predictions. The bands
that PATworks' tests pin (SciPy's) hold to 10⁻¹², points and line are those of
Matplotlib, and all of it is SciPy's on beer. What differs: residuals that are
all the same have r "n/a" whatever rounding makes of their mean, and a level
outside 0 to 1 is refused where PATworks draws nothing.

`plotting.ResidualDistributionPlot` (`pw.plots.residualDistribution`): the
histogram, the normal curve, and mean, deviation (n − 1), skewness and excess
kurtosis without correction for n. Edges, heights, moments and curve of the 14
cases drawn by Matplotlib come out to 2·10⁻¹², and on beer each of the eight
rules gives the edges and counts of NumPy. What differs: at most 10,000 bins, as
a rule can ask for millions where one value lies far off; values outside of
edges you give are counted in a note; no curve where all values are the same.

`plot.intervals`: predictions with their intervals against the reference, the
share that holds it beside what was asked for, and the mean width of those with
two ends. What PATworks' tests state holds, and which intervals hold their value
is NumPy's on beer. What differs: a sample without an interval is left out, where
PATworks counts it as missed, and the note says how many; the result of
`predictInterval()` may stand in place of the model, and so may that of
`bootstrapPLS()` with `queryX`, and that of `propagateSpectralUncertainty()`, whose
intervals hold the errors given for the spectra alone: the note says so, and no
share is named that they should reach.

`plot.innerRelation` and `plotting.InnerRelationsPlot`: the X score t against the
Y score u of `plsInnerRelations()`, for one component or a panel for each of
several. The line goes through the samples that the model was fitted on, found by
their ids, so test samples cannot move it; where fewer than two of them are there
it is that of all samples drawn, as `plot.innerRelation` has it, and the note says
so. What PATworks' tests state holds, and scores, line, r and RMSE are those of a
PLS written in NumPy, on beer to 10⁻⁹. Not compared with MATLAB. What differs:
samples whose reference values have the name of another response are refused.

`plot.outlierMap`: Hotelling T² against Q of `pls()`, `pcr()` and `plsda()`, rotated
or not, and of `pw.pca()` or a rotated or sparse PCA, alone or at the end of
`pw.fitSteps()`, with the quadrant of each sample. One limit of T² for every sample,
that for new ones, as in PATworks. What differs: the limits are those of the
samples that the model was fitted on, where PATworks takes the calibration rows of
the data that are drawn, or all of them. T², Q and all limits
are NumPy's and SciPy's on beer to 10⁻⁹, those of a PCA also those of a `pcr()` on
the same samples; those of a rotated model are those of the model before, to 10⁻⁸.
A robust PCA or PLS is refused, as in PATworks: its `diagnostics()` has distances and
limits of its own, and `latentDiagnostics()` draws its T² and Q. Not compared with
MATLAB.

`plot.distances` and `plotting.DistancesPlot`: the same numbers as a bar for each
sample, or Cook's distance (`cooksDistance()`) of the samples that the model was
fitted on, with 4/n; NumPy's on beer to 10⁻⁸.

`plotting.LatentDiagnosticsPlot` (`pw.plots.latentDiagnostics`): T² and Q with the
first so many components, whose limits are percentiles of the samples that the model
was fitted on (`latentDiagnostics()`). PATworks' buttons are the option
`components`. Its own test data have no noise and are repeated here, to 2 · 10⁻¹².

`plotting.RegressionInfluencePlot` (`pw.plots.regressionInfluence`): Cook's distance
of each calibration sample, and measured minus fitted over the leverage. The test
data of PATworks against the equation of Cook, to 2 · 10⁻¹¹; "refit" against 40
fits of a PLS in NumPy, to 10⁻⁷.

`plotting.OutlierTriagePlot` (`pw.plots.outlierTriage`): T² and Q over the limit of
each part of the study, in the colour of the class that `sampleDiagnostics()` gives,
the area as PATworks has it. The classes of all 60 beers are those of a calculation
in NumPy. The 3-D view is not here.

`plotting.InfluenceExplorer` (`pw.plots.influence`): of samples that you name the
spectra and where their Q and T² come from (`modelContributions()`), beside the map.
T² lies along the axis here, Q in PATworks. Choosing samples by a click is not here.

A rotated predictor is a fitted model in every figure: what it predicts is drawn as
that of the model before it. Cook's distance, `outlierTriage()`,
`latentDiagnostics()` and `innerRelation()`, which PATworks does not have of it,
refuse it and name the model before the rotation where that has them.

A `plsda()` has `outlierMap()`, `distances()`, `influence()`, `contributions()` and
`importance()`. What rests on the error of a number (`regressionInfluence()`,
`outlierTriage()`, Cook's distance, `innerRelation()`) and `latentDiagnostics()`
refuse it, as PATworks does, and say which figures have its T² and Q.

`plotting.plotMCCVOutliers` (`pw.plots.mccvOutliers`) draws the result of
`pw.mccvOutlierMap`, whose splits are other ones than MATLAB's for the same seed.

`plot.comparison` and `plotting.plotPairedModelComparison`: of the result of
`pairedModelComparison()`, the size of the error of each sample with one model
against that with the other, or the change in RMSE of each batch, specimen or split.
What PATworks' tests state holds, and the change of each split is that of the
definition, with weights. Of repeated folds a sample is a point for every repeat,
and a split has its repeat and fold in its name. What differs: a result of several responses asks which one,
where PATworks takes the first; the axes have no unit, which the result does not know.

`plot.permutation`: the scores of `permutationTest()` with the observed one and the
critical value: a score beyond it has p at most `alpha`. It is tried against that
rule, score by score, as PATworks' test does. What differs: the bars run evenly from
the lowest score to the highest, where MATLAB rounds their edges.

`plot.classScores`: the distances to two classes, of a `simca()` each over its limit
and by its `rule`, of a `plsda()` in the scores to the centroids. What PATworks'
tests state holds, and the distances of the beers are NumPy's to 10⁻⁷ for both. An
axis of a figure may be logarithmic (`scale: "log"`), which comes by itself when a
distance is above 20.

`plot.confusion`: counts and shares of the true class. Beside a fitted classifier it
takes a cross-validation of one, class predictions or what `confusionMatrix()` gives,
which PATworks does not. What its tests state holds. What differs: a cell with no
sample is left open, and a sample without a true class is left out and counted in the
note. On a narrow screen cells without room for all numbers have none; a tap has them.

`plotting.DetectionPerformancePlot` (`pw.plots.detectionPerformance`): the curves of
`detectionPerformance()`, each point counted again by its definition, the points at
the threshold (NumPy's) and the decision of every row. Choosing rows by a click to see
their spectra is not here.

`plot.trajectory`: predictions, or a list of values, in the order of time, a line for
each batch, with a chart of `residualControlChart()`. What PATworks' tests state
holds, against each chart written out by its definition; and EWMA, CUSUM, limits and
alarms of the beers in four batches are SciPy's to 10⁻¹¹. What differs: of several
responses one has to be named, where PATworks takes the first; samples of
`chartReference` may be named, and a number of one that is also the name of another
is refused; the limits of a batch have its colour. A point may be `hollow`.

`plotting.plotResidualControlChart` (`pw.plots.residualControlChart`): both charts of
`residualControlChart()`, held to the numbers that PATworks' test works out by hand.

`plot.transfer`: the difference of two instruments before and after a transfer. What
PATworks' tests state holds, a transferred set that follows the pairing of the second
instrument too; means, deviations and RMS of eight beers are NumPy's to 10⁻¹².
What differs: instruments have the names of their datasets; two different axes are
said in the note.

`plotting.plotSpectralRegistration` (`pw.plots.spectralRegistration`): one spectrum,
the reference and the aligned one, with the numbers of `register()`; the anchor that
PATworks' test takes away is named as missing. On a falling axis it is the same.

`plot.designSpace` and `plotting.plotDesignSpace` are one function: a plan, with or
without its fitted surface, or the result of `designSpaceMC()`. What PATworks' tests
state holds; a quadratic surface is `numpy.linalg.lstsq`'s to 10⁻¹¹. The lines of
equal value are made here (marching squares): each of their points has the value
between its two neighbours, they cross every side of the grid where they should and
no other, and end only at the edge or beside a gap. MATLAB's own were not compared,
and it chooses other values for them.

`plot.landscape`: a matrix as a map, with such lines and an outline of marked cells.
What PATworks' tests state holds; the lines around a cone enclose πr² to 0.5 %.

`validation.plotChallenge` (`pw.plots.challenge`): the result of `challengeModel()`,
tried on the studies of PATworks' own test.

`validation.plotSpectralPrecision` (`pw.plots.spectralPrecision`): the result of
`assessSpectralPrecision()`; the deviations are those that PATworks' test knows. What
differs: of a model of several responses one has to be named. An axis may say itself
which numbers are written along it (`at`).

A figure holds at most 2.5 million values, and those of one run at most 120 MB.
Only the figures near what is on screen hold a bitmap, as Safari allows a page
only so many. `node tools/check_plots.mjs` checks the figures, `node
tools/check_figures_page.mjs` their drawing in Chromium. On an iPad they have not
been tried (step 12 of [Checking on an iPad](#checking-on-an-ipad)).
<!-- ---- performance -->
### The performance of a finished method

```js
// One row per scan, by PATworks' column names (or yours, with columnMap): columns, a list of rows, or the text of a CSV file.
const a = await pw.assessMethodPerformance(files["study.csv"], {
  units: "mg/mL", columnMap: { Result: "PAT", Reference: "HPLC" },
  independentUnit: "Lab",          // which results are independent; without it no interval of the bias
  scope: "intermediate", scansPerResult: 3,
  biasLimit: 0.3, projectedErrorLimit: 0.9, linearityLimit: 0.2,  // yours, set before the study; none is ever proposed
});
a.conclusion;    // "outside criterion"
a.criteria;      // each limit at each level: the evidence, the limit, "within criterion", "outside criterion" or "insufficient evidence"
a.levels;        // per reference value: bias with its interval, recovery, RMSE, SD, the interval of one new report
a.agreement; a.precision; a.components; a.sensitivity; a.lowLevels; a.systemChecks; a.reports; a.observations; a.warnings;
```

`validation.assessMethodPerformance`, complete: scans of one ReportID become one
result; accuracy with intervals that follow the independent unit (a sandwich
estimate by laboratories, say, with t on their number less one); a Deming line; lack of fit; variance components of Lab, Instrument,
Analyst, Day and Preparation from every pair of scans, and the SD of a result
at each scope with bootstrap intervals; detection limits from blanks; system
checks; and the verdict of every criterion. An interval of a mean, an SD, the
slope or the intercept that lies across a limit decides nothing ("insufficient
evidence"). That of a single result, which `errorLimit` and
`projectedErrorLimit` judge, must be inside whole: one that only reaches past the
limit is "outside criterion".

What its numbers hold: every number and verdict that PATworks' own tests of it
state, at their tolerances, but for the one that MATLAB's `randn` draws; and an
independent NumPy/SciPy calculation (`tools/make_performance_reference.py`),
the 370 scans of PATworks' demonstration with passing, failing and undecided
limits among its studies, to 1.2·10⁻¹³ (limit 10⁻⁹). Nothing was compared with
MATLAB.

Differences: a file is given as its text, and a workbook is saved as CSV first.
A file may have decimal commas where semicolons or tabs separate its columns;
where commas do, "1,200" is refused, as it may be twelve hundred. Between
semicolons "1.200", and between tabs that or "1,200", is read as 1.2, and
`warnings` says that it may be thousands, unless the file shows decimals: a
number of another form (0.98, 12.5), or whole numbers near it (a reference of
100 beside 99.874). "1,200" between semicolons and "1.200" between commas are the
usual decimals; there it takes a whole number that is nearer to the thousands,
such as 980, for the warning. IDs of a file
stay as they are written, so "01" is not "1"; `warnings` names two such, and a
column such as `role` or "Report ID" that is not read because a name must agree
in every letter. The precision does not depend on the unit: PATworks' least
squares have a fixed tolerance, so that micromoles written in mol/L have no
scatter there and pass a limit they should fail; here the results are brought to
a scale of 1 first. The bootstrap draws other numbers than MATLAB for the same
seed. There is no `InterruptFcn` and no `Version`. The study is any table: the
program cannot tell whether its samples also made the model.
`node tools/check_performance.mjs`.

<!-- ---- reports -->
### Reports as one file

```js
const report = await pw.writeMethodPerformanceReport(a, { title: "Protein in milk, March" });  // a: of assessMethodPerformance()
save(report.name, report);       // in the Script cell: one page, method-performance.html, with its pictures and tables inside it
report.files;                    // the same page (index.html), settings.json and PATworks' 14 CSV files, each by itself
report.notShown;                 // what a reader should know is missing: [{ item, reason, expected }]
```

`validation.writeMethodPerformanceReport` writes a folder; here it is content to
save. The page has the conclusion, the criteria and the tables of PATworks'
page, in its order, and loads nothing: a policy in its head forbids it, and
the CSV files are links that hold them (one above 2 MB is only in `files`, which
the page says). Numbers have five digits on the page and 15 in the files;
what cannot be estimated is N/E and NaN. Text of the study is escaped on the page,
and in a CSV file a text that a spreadsheet would run as a formula gets an
apostrophe in front, as in the page's own exports.

Differences: `title`, for the heading and the tab, is the port's own; a whole
number has all its digits on the page; there is no `.mat` file. The figure of each
condition stands after the tables unless `includePlots` is false
([how its picture gets into the file](#pictures-in-a-report)). The warnings of the assessment are
on the page too. `node tools/check_reports.mjs` reads every number back out of
the page and the files, and tries hostile text, long tables and deliberate
faults. The page was looked at in Chromium at 390, 768 and 1180 points and as a
printed page, not in Safari: whether a link to a table saves it there from a
file that is open in the Files app was not tried.

```js
const mine = await pw.report.create("Stability of the probe", { subtitle: "Five weeks", author: "QC lab" });
mine.addSection("Result").addText("The bias stays **below 0.1**.").addTable(rows, { caption: "Bias per week", maxRows: 20 });
save("stability.html", mine.content());  // content(): { name, html, files, tables, notShown, ... }
```

`report.Report` is `pw.report.create`, a builder whose methods give it back, so
that they can be written in a row: `addSection` (`level` 1 or 2), `addText`
(paragraphs, `- ` lists, `**bold**`, `` `code` ``; `style: "note"`), `addTable`,
`addMetrics` (one object as tiles, or rows as a table), `addKeyValue`,
`addFigure` ([below](#pictures-in-a-report)) and `addNotShown`. Each takes a copy. `files` has the page as `report.html`,
`report.json` with PATworks' fields and `table-01.csv` and so on, each also a link
in the page. Numbers have four digits on the page; none is a dash, with a line that
says so once per table, NaN in the CSV and null in the JSON. Differences: rows are a
list of objects; the reasons of `addNotShown` are plain text, so that a name with
marks in it stays a name; an object in a cell is refused, where PATworks writes its
class and leaves out the CSV; no Markdown, PDF or folder. The builder
does not know what is a test result, and holds nothing back.

```js
const report = await pw.report.calibration(model, cal, test, { crossValidation: cv, author: "QC lab" });  // test: null for none
save(report.name, report);          // one page with its pictures; report.files has a CSV file per table and figure, and report.json
report.checks;                      // [{ rule, flagged, sentence }]: what the page says, for a script
await pw.report.calibration(model, cal, test, { confirmation: { testResultsShown: false } });  // results held back
await pw.report.calibration(model, cal, test, { search, bootstrap });  // of plsPathSearch() and bootstrapPLS(): how it was chosen, how steady it is
```

`report.calibration` is the evidence of a fitted regression model, which is never
refitted: Summary (errors, checks with the rule that raised each flag), Data,
Pipeline (the steps), Preprocessing (the spectra before and after them), Model selection (every candidate of the search), Performance
(errors per set and per group, every sample with T² and Q), Diagnostics (the samples
outside the limits, Cook's distance; without T² and Q the ten largest errors),
Interpretation (regression vector, VIP and its regions, loadings, scores; for a model
with neither of the first two, permutation importance of twelve regions), Uncertainty
(the intervals of the bootstrap) and Provenance (software, data, seeds, the log of the
test set, every setting). It has PATworks' figures, in its order and with its captions,
and their numbers as tables too. A search or a
bootstrap of other samples than `cal`, by ID or by spectrum, is refused, as it could
hold test results; a bootstrap whose coefficients, or number of responses, are not those of the model is
flagged. Permutation importance uses the test set, as in PATworks, but the calibration
samples while the test results are held back.
`crossValidation` takes the result of `crossValidate`, `nestedValidate` or a
search. Groups come from `groupColumn`, the groups of the data, a column Batch,
BatchID or Group, or repeated entries of a column SampleID; folds that divide one
are flagged. An item that fails is a sentence with the reason, on the page, in
`notShown` and, if nobody expected it, in `warnings`.

Several responses: a report is of one, `response` (a name, or its place from 0;
the first when not given, as in PATworks). It is found by name in the model, the
cross-validation and the test set, by place only where a side has no names and
there are as many; the names y1, y2 that nobody gave count as soon as both sides
have one of them. A model that does not predict it is refused, a test set without
it is predicted and not scored. A bootstrap of several gives its intervals of that
response, and is refused if it lacks it. T² and Q are of the whole model. Rows that a fit
left out for want of another response are counted in RMSEC, which the page says.

With `confirmation: { testResultsShown: false }`, in the form a recipe has it, the
references (of every response), classes, columns and the name of the test set are
dropped before anything is computed from them; of its groups or sample IDs only
how many are in the calibration set too is said, and messages about its rows are
not printed. A model that has learnt from test samples (a bias correction or a
member of an ensemble too), and test spectra among those of the calibration, are
refused then, as they would tell the results. Where both sets are numbered alike,
the spectra that the model learnt from tell of which of the two it is, a gap that was
filled after the fit aside; of a model that keeps only its ids the report says, with a
flag, that it cannot tell. A cross-validation, a search or a bootstrap is held to the
spectra of its models too or, where it keeps none, to its own numbers: the score that it
states must be that of its predictions against the references of `cal` (rows that lack one
are not scored, a sample in no class counts as wrong), and the
coefficients of a bootstrap those of the model. One that differs is refused while results
are held back (a weighted one too, as a result does not keep its weights), and so is one
that keeps nothing to tell by, with what to give instead. Made with `refit: false`, these are a screen, a search of
several windows (`multiIntervalPLSSearch`), a search of several responses, and any search
scored by a function of your own. So are a cross-validation of a classifier and a repeated
one that are scored by such a function, and a bootstrap without coefficients. Of classes, where an equal score proves
nothing, the report says
that it cannot tell. `writeValidationReport` and `writeModelReport` do the same.
A reference that was filled in since the cross-validation or the search, of rows that
it did not score for want of one, is flagged by `report.calibration` with the rows, of
several responses once none of them is missing there; `writeValidationReport` refuses it.
A search of another response than the report is of is shown and flagged; a
cross-validation, a bootstrap or a model of another is refused. A response is found by its
name in capitals or not, but where the data have "CO" and "Co" as it is written.
Spectra that neither set has are not called test samples:
the report says that it cannot tell, and is refused while results are held back. Two test sets that differ only in
what is dropped give the same page and files, to the byte. Without a log the report
says that it has none.

In the Script cell the option is not needed: the page hands its blind-mode log to
each script, as `confirmation`, with the test samples it is of. While it hides test
results (of the study on screen, of beer behind a file, of the file under a split or
with other columns), a report holds back those of every test set, but for samples
that it knows as others: with the ID and the spectrum, number for number, of one whose
results the page shows, whole or in the window of the model on screen. So the same samples under other names, averaged, cut or
renumbered are held back too; and so are shown samples that are cut or averaged, and
those of an unrelated study, for which the
report names the way out, `confirmation: false`. Hidden samples in `cal` or in the
fit are refused, also with `testResultsShown: false`. An option that says otherwise
wins, as it is a record and no lock, and the report raises a flag about it, also when no test set is given and the model has learnt from hidden samples, as it does
when the option leaves entries of the page's log out, before the reveal or after. Once the results are shown the report prints
every entry of the log, as it was when the script started, and what the log leaves
out: scripts run after the reveal. For test samples without an ID of the page's test
set it says that there is a log and does not print it. A report cannot see test rows
that are given to it as calibration rows under another role and ID, nor results of a
file that is not on screen; `report.create` prints what it is given.
`tools/check_reports_page.mjs` tries fifteen ways around it in the page.

Errors, T², Q and limits of beer and the binomial chance of samples outside are
held to NumPy and SciPy (`tools/make_reports_reference.py`), read back from the
page by their labels, as are coefficients, VIP, loadings, scores, Cook's distance,
the errors per group and those of a search; the sentences to those PATworks' tests
look for, with its 25 regression cases as pages. Differences from PATworks: the stages of the
preprocessing are the panels of one figure, not a figure each; the regions with a VIP
above 1 as a table of their own; of a model of several responses the captions say whose VIP it is, as that of
Interpretation is of all together and that of Uncertainty of the response of the report; a search that is given as `crossValidation` is shown
too; no `Splits` with `Template` (give
`crossValidation`); folds are checked for divided groups in repeated
cross-validation too; a warning for calibration rows that are not those of the
fit, for a test spectrum that is in the calibration set or in the fit, for another
unit in the test set, for a cross-validation of another number of components and
for a fit in doubt; steps without the number of variables in and out of each.

```js
const report = await pw.writeValidationReport(cv, cal, { specimenIds: "SampleID", batches: true, includePlots: true });  // cv: of crossValidate(), nestedValidate() or a search
save(report.name, report);               // validation.html, with its pictures and tables inside it
report.files["predictions.csv"];         // every prediction of a left-out row; also samples, fold-scores, membership, ...
```

`validation.writeValidationReport` puts a finished run beside its rows: how often each
was trained on and tested, every prediction, the score of each fold (worked out where
the run kept none), who was in which fold and, of a nested run, in the inner folds, with
the settings that each search chose. It takes folds, repeats, splits that leave rows out
or test them twice, time order, several responses and classes. `specimenIds`, `batches`
and `conditions` add the tables of `regressionStatistics`, by fold where a specimen or a
row was tested in several, and a flag for folds that hold one specimen on both sides.
Rows, folds and repeats count from 1. Reference values, names and groups come from the
dataset; a run of other rows, or whose folds, predictions and scores do not fit
together, is refused. So is one with test samples whose results the page hides:
`confirmation: false` says that they are others. Of another file's test samples that are
given as calibration rows it cannot know. Evidence: the tables that PATworks'
`ValidationReportTest.m` and `SpecimenRegressionTest.m` state for their results, their
refusals, and counts made again from the files. `includePlots` (false, as in PATworks)
adds [pictures](#pictures-in-a-report): the map of the splits and, for a run that predicts
numbers, the residuals of each response, of specimens where these are named, all folds in
one panel where folds divide them; then the statistics per scan are there without a label
too. PATworks leaves the residuals out where the scoring is a function, as it cannot tell
numbers from class codes there; a run here says which it predicts. Differences: `splits` (of `makeSplits`) gives the repeats,
which a result does not keep; no column Weight, for the same reason: a run whose
score is not that of its predictions against the dataset is flagged as weighted or
changed since, and refused where no weights can explain it; rows that lack a reference
(`missingY: "omit"`) are in no score, which the page says; above
250 000 entries of membership only the test rows are listed, which the page says.

```js
const report = await pw.writeModelReport(model, cal, test, { provenance: { Source: "line 2" }, crossValidation: cv });  // model: a pls() pipeline; test: null for none
save(report.name, report);               // model-report.html, with its pictures
report.files["model-description.json"];  // means, coefficients, rotations, settings; its SHA-256 is on the page
```

`validation.writeModelReport` is the short record of a finished PLS model: its errors on
calibration and test, per response, its coefficients, a description with a fingerprint,
and with `crossValidation` the files of the report above, whose flags (another score, one
specimen on both sides of a fold, another number of components) stand on this page too, as
do the warnings of the fit. With a test set the page prints the log of looks at its
results, as `report.calibration` does, or says that there is none. PATworks advises
`report.calibration` instead, and so does this. Another model is refused before anything
is computed, as are a rotated one (give its `.base`), a missing reference value and
provenance that a JSON file cannot hold (a function, a Map, an object that holds itself);
test results are held back as above. The errors are held to NumPy and to their
definitions, and a test predicts from the description alone, by its coefficients and by
its rotations, for every algorithm of `pls()` with and without scaling: `Coef` and
`Intercept` are for spectra as they reach the model, `XRotations` for spectra less
`XMean` over `XScale`. Its [pictures](#pictures-in-a-report) are
PATworks': the predictions of each response, and the inner relation of the first six
components (`maxPlotComponents`), each line through the calibration samples alone (of several responses the Y scores are of all together); where
a step of the model looks at all samples of a call together, or `cal` has none of the
rows of the fit, the test samples are not in that one. `includeValidationPlots` gives the
page of the cross-validation its own; that page is a report by itself:
`save("validation.html", report.validation)`. PATworks' tests of this writer run but for
their folders. Differences: no `FeatureSchema`; the description has the intercept
and the settings too.

```js
const report = await pw.report.classification(classifier, cal, test, { crossValidation: cv });  // cal.classes: the true classes
report.metrics; report.classMetrics; report.confusion;  // accuracy per set; sensitivity, specificity, precision; { set, classes, counts }
```

`report.classification` takes any fitted classifier or pipeline that ends in one
(`plsda`, `simca`, `knn`, `discriminantAnalysis`, `svmda`, `randomForestClassifier`,
`gradientBoostingClassifier`): Summary, Data (samples per class), Performance (a confusion matrix per set, the numbers of each class, the
predicted class of each sample), Class distances, Scores, Misclassified samples and
Provenance. What a model does not have, such as scores of a SIMCA model, is a sentence
with the reason. True classes are those of the datasets (`datasets.withClasses`),
compared as text; a test set without them is predicted and counted, not scored. A
sample that a strict SIMCA model puts in no class or in several is *Not assigned*, a
column of its own and a miss for its class; a class that a set lacks has no
sensitivity (–), not 0. Test results are held back as above: the true classes are
dropped, the predicted ones stay.

Iris by PLS-DA is held to scikit-learn (PLS2 and the nearest centroid, its metrics), by
SIMCA to NumPy and SciPy, read back from the page; the other classifiers to their own
`predict`; the sentences to the 15 classification cases of PATworks' test. Differences from PATworks: besides its figures the matrices, distances
(to every class; the figure has the first two) and scores as tables; no `ClassColumn`,
and no count of rows without a class, as a dataset has classes in every row or in none;
a table of every sample; the added warnings of the report of a calibration, and one for
a test set whose classes have another name. With 20 variables or fewer a test sample
with the values of a calibration sample under another ID is mentioned, not flagged or
refused, as that can be chance (two flowers of iris are alike), unless half of the
test samples are so. With the same ID it is the same sample.

#### Pictures in a report

```js
const figure = await pw.plots.predicted(model, cal, test);
mine.addSection("Prediction").addFigure(figure, { caption: "Predicted against reference", width: 60 });  // at most 60 % of the page
save("mine.html", mine.content());   // the report itself, not its html: the page draws the pictures into the file
const more = await pw.report.withFigures(report, [{ figure, caption: "One more" }]);  // any report, in a section before its last
```

A report holds figures, not pictures: neither a script, which runs in a worker, nor
Node has what draws them. `save(name, report)` in the Script cell hands the page the
report with its figures; the page draws each as a PNG, puts them into the text of the
file, and only then offers the button. The file asks for nothing from anywhere and needs no network. The
pictures are light, as the report is in both themes of the device, twice as sharp as
they are shown (460 to 720 px wide). On paper one is at most 150 mm high; a figure whose panels
would be too small to read at that height has a wider picture for paper, with two panels beside each other, or several of them (its lines of numbers stand below the first), as wide as the page whatever its `width`. Beer with a cross-validation, a search and a bootstrap: 16
pictures, 3.5 MB. Where nobody draws, in Node or in `report.html` saved as text, a
sentence in the place of each picture says so and names the file with its numbers; so
does one that cannot be drawn, with the reason. The figures of all reports of a run
hold at most 120 MB of numbers together with those of `plot()`, whichever comes first. Whatever its
`width`, a figure is shown about 350 px wide or more, where the screen has that room.

On paper the tables of `writeSpectralPrecisionReport` and `writePairedModelReport`, which
have up to 15 columns, are whole, across and upright, with or without figures: their pages ask for paper set across, and where a
browser prints them upright all the same, the letters are 6 pt, 5 pt in the widest.

The numbers of every figure are in `files` as `figure-01-data.csv` and so on, and in the page as a
link up to 200,000 characters; the spectra of a study are longer, which the page
says. The file of a large figure is written when a script reads it, so that a report
whose numbers nobody asks for does not wait for them. Which figures the writers of results have, and which only when asked:

| Report | Its figures | Asked for with |
| --- | --- | --- |
| `writeMethodPerformanceReport` | error and precision, per condition | there; `includePlots: false` leaves them out |
| `writeSpectralPrecisionReport` | scatter by source, the plan of scans, per condition | `includePlots: true` |
| `writePairedModelReport` | errors of both models, change per group, per response | `includePlots: true` |
| `writeValidationReport` | the map of the splits, residuals per response | `includePlots: true` |
| `writeModelReport` | predictions per response, inner relations | there |
| `report.calibration` with a screen as `search` | the screened pipelines | there |

The figures of the reports of a calibration and a classification show what is in their tables: the
predictions, T², Q and scores are those of the text (a model whose steps look at all
samples of a call together, and would give others for both sets at once, gets a
sentence in the place of that figure). The error of the calibration per number of components
beside a search is the only thing that is fitted for them, as in PATworks. While test results are held back,
the figures get the test samples without references, classes, groups and other
columns, and what the model says of their rows is left out: `check_report_figures.mjs`
compares the figures of two test sets that differ only in these, to the last digit. A
figure that a script adds shows what the script gave it; `withFigures` says so in a
report that holds results back. The reports of a rotated model say so beside its name,
list its rotation among the settings of the steps, and have its own scores and loadings. Differences from `addFigure` of PATworks: only
figures of `pw.plots`; no `Resolution` and no `Close`.

`node tools/check_report_figures.mjs` holds the figures to `calibration.m`,
`classification.m`, the sources of the other writers and the tables beside them; `tools/check_reports_page.mjs` saves reports in Chromium, opens the
files offline at three widths, in both themes and as on paper, and looks at the
pixels. Not tried: Safari, and a printer.

<!-- ---- -->

## Where the work happens

The page's analysis runs in a dedicated Web Worker (`web/engine-worker.js`),
off the page thread: the page keeps scrolling and responding while a model is
fitted. Each change of settings is a request with a revision number; while
one is computing, newer requests wait and only the latest is computed next,
and an answer overtaken by newer settings is dropped. Results that are being
recomputed are dimmed. The line under the title says whether the work ran "in
a worker" or, where a worker cannot start, "on the page", which gives the same
numbers. Nothing leaves the device either way. The *Sample diagnostics*
card has a worker of its own (`web/diagnostics-worker.js`) and works the
same way.

## Offline and on the Home Screen

After one visit online, the page also works offline: a service worker
(`web/sw.js`) keeps a copy of the app's own files. It is network-first:
online, every request goes to the server as usual, so a new version shows up
on the next load. The copy answers when the network fails, when the server
answers with an error, or when an app file stalls for more than 4 s; a page
load that started from the copy takes all its files from it. On each
online visit every file is asked for again; those of another version than
the copy's go to a new cache, marked complete only when every file is stored.
Offline, only the newest complete copy is used. The line under *Open analysis…*
says whether there is a copy and when it was saved, or that it is still of an
earlier version. Only this app's caches
are touched, never those of other sites on the same origin, and attached
files, saved analyses and anything else you open are never put in the copy.
Nor are the files of `web/data/on-demand/`: a script that asks for one needs a network.

While a new version arrives there is a complete copy at every moment, also
if a download fails or a worker is stopped at any point:

- A copy is of one version. `pkg/build.json` as published lists the SHA-256 of
  every file of a copy (`tools/stamp_build.mjs`, run by the workflow; the repository's
  own lists only the engine's files, so for a page served straight from it only
  those are held together). Files of two versions are refused, and the copy
  there is stays. If you publish `web/` in another way, run
  `node tools/stamp_build.mjs` first. It also marks `web/sw.js` as published
  with these hashes (`STAMPED`), and a worker marked so refuses a `build.json`
  without them: one of protocol 17 or before, still in a cache of the server
  beside files of the new version. A worker without the mark takes it.
- A copy is deleted only once a newer one is complete. There are at most two,
  or three for a moment in a browser without Web Locks (Safari before 15.4).
- The worker of a new version takes over only with a complete copy of its
  own. Otherwise the earlier one stays, with its copy, and the next visit
  tries again; the line under *Open analysis…* says why the copy could not be
  saved (a file that did not come, or no storage left).

Up to protocol 17 the workers of two versions could delete each other's copy,
which left none for a second or two, or the older copy, or one with files of
both. Those workers know only caches named `patworks-online:copy:…`; the copies
are now named `patworks-online:version:…`, and the old ones go once the new
worker is active. During that one upgrade there can be a third copy for a
moment, and until it is done a visit without a network still gets the old
worker's copy.

To take a version back, publish its other files again but keep this
`web/sw.js` (only its file list and `PROTOCOL` go with the files), and run
`node tools/stamp_build.mjs` as for any version: the `sw.js`
of commit 563156d or earlier does not know the new caches, so a copy of about
8 MB would stay in every browser until a worker of the new kind is published
again.

In Safari on the iPad, *Share → Add to Home Screen* installs it as an app
with its own icon (`web/manifest.webmanifest`, icons drawn by
`tools/make_icons.py`). iPadOS keeps a Home Screen app's storage apart from
Safari's: the app has its own offline copy (open it once with a network),
its own saved script, and its own blind-mode state and log. Safari tabs and
the Home Screen app do not see each other's log; saved analysis files carry
it between them. A Home Screen app's storage is also exempt from Safari's
seven-day deletion.

## Script cell

[docs/SCRIPT_RECIPES.md](docs/SCRIPT_RECIPES.md) has ready-to-paste scripts for
what the page has no buttons for yet (preprocessing chains, PCR/MLR,
selection inside the folds, interval PLS, grid and nested search, permutation
tests, sample diagnostics, PLS-DA, calibration transfer, monitoring, readers),
each printing its expected numbers; `tools/check_recipes.mjs` runs them all in
the page.

The *Script* card runs JavaScript on the device, so an analysis can be changed
from code on an iPad without a browser console. It starts with the script
for the current settings (*Use the page's settings* writes it again). A run
happens in a fresh module Web Worker: the page stays usable, *Stop* ends any
script, and nothing carries over between runs. Inside a script:

- `const pw = await import("./patworks.js"); await pw.load();` gives the API;
- `console.log`, `print` and `console.table` (or `table`) write below the
  editor, numbers at full precision;
- `plot(await pw.plots.spectra(dataset))` draws a figure ([Figures](#figures)); for
  numbers of your own `plot.scatter({ x, y, labels, xLabel, yLabel, title })` and
  `plot.line({ x, ys: [[...], ...], names, xLabel, yLabel, title })` draw;
- `save("repaired.csv", pw.datasets.toCSV(dataset))` shows a button *Save
  repaired.csv (1.2 MB)*: the file is saved when it is pressed, never by the
  script. It takes text, or a [report](#pictures-in-a-report), into which the page draws the
  pictures; at most 50 MB of text for all files of a run; the same
  name again replaces the file, and the next run removes the buttons. A CSV
  file saved so opens in the page as a new study, with the same numbers;
- `confirmation` is the page's blind-mode log and what it hides, as they were when the
  script started ([reports](#reports-as-one-file) read it by themselves). A script
  cannot change it;
- `select("T2")` selects a beer on the page;
- `files["name"]` holds the attached files (*Attach files…*, or *Open
  spectra…*): text as a string (CSV, JCAMP-DX, reference tables, JSON
  sidecars); SPC (`.spc`), OPUS (any file that starts with the OPUS
  signature, whatever its name), MRSpectra (`.mrspectra`), MATLAB (`.mat`)
  and other binary files as a `Uint8Array`, which is what `fromSPC`,
  `fromOPUS`, `fromMRSpectra` and `readMAT` take.

Runtime errors show the line (syntax errors cannot, as the browser reports
them without one). At most 200 outputs per run are shown. ⌘/Ctrl-Enter runs; Tab indents (Esc, then Tab, leaves
the editor). The script is kept in the browser and in saved analyses.

When the page writes a script into the cell (its settings, or the script of a
saved analysis), one of your own that was there is kept: *Put my script back*
under the cell gives it back, the last one first when there are several, also
after a reload of the same tab. Nothing of your own is dropped for it: what you
changed in the cell meanwhile is then kept in its turn. A script that is kept,
not in the cell, is not in a saved analysis. What the script before printed
stays under the new one, grey and with a word that it is from another script,
until the next run or until the script it is of comes back, by the button or by the
browser's undo; a script that still runs then is named as such. At the end of a run
that was started with *Run* the output comes into sight, unless you are writing in
the script by then.
`tools/check_library_page.mjs` checks this by touch in both directions of an
iPad's screen.

An example of the Library (docs/library) can become a script on the study, the
model and the cross-validation on screen, or on built-in data with the reason
where the study lacks what it needs (`web/example-setup.js`). Where the method
does not take the model on screen (PLS-DA for an example that predicts a number),
the example gets SNV and PLS, and the second line of the script and the entry say
so. It gets the test
spectra as new samples: no reference value or class goes with them.

A script runs with the page's access, not in a sandbox: run only scripts you
trust. In blind mode, running a script is logged, because a script can read
the test references.

### The Library

*Library* in the header (and *Library…* above the script) opens a drawer with
every method of the engine: type what you want to remove, find or test, or a
name, or choose a stage. An entry says what a method is for, when to use it and
when not, its options with their defaults, and how it was checked. Where no
method has every word that was typed, those with some of them are shown, the closest
first, and a line says so. *Put in
Script* writes its example into the Script cell, where *Run* runs it; one of
your own that was there is kept, as above. What PATworks has and this page has
not is found too, with its status; where only PATworks has what was typed ("neural
network", "neural network regression"), that is said first, before the methods here with some of the words. The drawer (`web/library.js`) loads with the
first press, and works offline.

A method with a control, a plot or a number on the page has *Show it on the page*:
the drawer closes, and the place comes on screen (in stages with its stage; a closed
panel is opened) and is outlined for two seconds. It changes no setting and starts
nothing. The button is grey, with the reason, while the place cannot be there: the
checks of PLS models with PLS-DA on screen, for example. Where something else comes
first, the button leads to that and says so: to *Open recipe…* while no recipe is
open, to *Set batches…* for spectra without batches. Three methods are on the
Monitoring page; their button is a link to the card there. As with every link to that
page, what is not saved here can be lost: save the analysis first.

## Your own spectra (CSV)

`pw.datasets.fromCSV(text)` reads spectra in this layout, one row per
spectrum:

```
id,role,original extract (% Plato),400,402,404,…
C1,calibration,8.89,0.2513,0.2468,0.2433,…
T1,test,4.24,0.1786,0.1772,0.1763,…
```

- Every column whose header is a number is a point on the axis (wavelength or
  wavenumber), in file order; the axis must be strictly increasing or
  decreasing, and those columns must be next to each other.
- The id column (`id`, `sample`, `sample id` or `name`), `role`, a group
  column (`group`, `batch`, `run` or `lot`; see below) and one response
  column are optional. Without an id, rows are named `R1`, `R2`, …;
  without `role`, every row is calibration (roles: calibration, cal, train,
  training; test, validation, val, prediction). A column with an empty
  header, such as the row index pandas or R write, is ignored. The response
  header can carry its unit as `name (unit)` or `name [unit]`. With more than
  one candidate response column, name it: `fromCSV(text, { response: "glucose" })`,
  or several with a list (see [Several responses](#several-responses));
  a candidate that merely counts the rows (1, 2, 3, …) is refused as a
  likely sample number. `{ ignore: ["Time", "Temp"] }` leaves columns out by
  their headers, whatever they hold. Of `Moisture (%)` and `Moisture`, the
  name `Moisture` means the second, wherever it stands.
  `{ samples: ["Time", "Temp"] }` keeps them instead, with their rows (see
  *Information about the samples*).
- A class column (for [PLS-DA](#classification-pls-da)) gives
  `dataset.classes` and `dataset.className`, by rules that leave every file
  read before reading exactly as before: `{ classes: "variety" }` names
  it, and `{ response: "…" }` always names the response; a column headed
  `class`, `classe`, `category` or `label` (any case) is the class column
  when one other column is the response, or when it is the only candidate
  and not all its values are numbers (all numbers: it is the response, as
  it always was), and the file then has no numeric response. A column of
  text under any other header is never read as classes: it is
  `INVALID_NUMBER`, with a hint to head class labels `class` (so `12.5%`,
  `1 234,5` or `<10` are refused, not taken for classes). One column cannot
  be named both `{ response }` and `{ classes }`, and `{ classes }` with
  `layout: "columns"` is refused (`INVALID_OPTION`). Labels are the text as written,
  trimmed and NFC (`01` and `1` are two classes; never numbers). A row
  without a label is `MISSING_CLASS` when the labels are all the file
  gives; beside a numeric response the file still opens, with
  `classes: null` and `dataset.classProblem` saying which line (the page
  says so when it opens the file and lists the column as unusable). Two class columns are
  ambiguous, as two responses always were. `toCSV` writes the classes in a
  `class` column (or under their own name when it is one of these) and a
  response named like a class column as `label ()`, so both read back; one
  case cannot: labels that all look like numbers with no numeric response
  read back as a response unless `{ classes: "class" }` names them.
- One spectrum per column, as many instruments export (first column the
  axis, then one column per spectrum headed by its id): read it with
  `fromCSV(text, { layout: "columns" })`. A file in that shape read the
  default way is refused (`TRANSPOSED`) rather than misread.
- Comma, semicolon or tab delimited, detected from the header (a semicolon
  or tab wins over commas, which may be decimal commas). With commas as
  delimiter the decimal mark is a point; with semicolons or tabs it is
  decided from the spectral and response cells of the whole file (as Excel
  writes in Denmark, `0,25`), and a file that mixes `0,25` and `0.25`, or has
  thousands separators such as `1.234`, is refused (`MIXED_DECIMALS`) rather
  than guessed. Quoted cells follow RFC 4180; rows that hold only delimiters
  (as Excel writes below the data) are skipped.
- Empty cells, `NA` and `NaN` are missing values: kept as NaN, and refused
  by `fit` and `predict` with the ids of the rows (`NON_FINITE`). Anything
  else that is not a number is an error naming the line and column
  (`INVALID_NUMBER`); so are a duplicate id (`DUPLICATE_ID`), an unsorted
  axis (`AXIS_NOT_MONOTONIC`), an unknown role (`UNKNOWN_ROLE`) and text that
  is not a file (`NO_TEXT`).
- Files in the script cell are read as UTF-8, as UTF-16 when they start with
  a byte-order mark (Excel's "Unicode Text"), and otherwise as Windows-1252,
  which the cell then says (once, naming the files). SPC (`.spc`),
  MRSpectra (`.mrspectra`) and MATLAB (`.mat`) files reach a script as bytes, a `Uint8Array`,
  whatever their contents (a `.mrspectra` binary can happen to be valid
  UTF-8); so does a file of any name that starts with the OPUS signature
  (`0A 0A FE FE`, never valid UTF-8: every OPUS file, `.0`, `.1`, … or
  `.opus`), and any other file that is neither valid UTF-8 nor UTF-16 with
  a byte-order mark and holds a NUL byte; such files are listed with
  "bytes". A text file with a numbered name (`notes.1`) is text, as any
  other. Control characters alone do not
  make a file binary: valid UTF-8 is text. Files may be up to 32 MB, 64 MB
  in all.

`pw.datasets.toCSV(dataset)` writes the same layout at full precision. In the
script cell, *Attach files…* picks files (on an iPad, from Files); a script
reads them from `files["name.csv"]`: text as a string, binary files as a
`Uint8Array`. *Example CSV* downloads the beer
study in this layout (while blind, without the test references). Attached
files stay in memory on the device: they are not stored by the browser, not
put in saved analyses, and gone after a reload.

```js
const pw = await import("./patworks.js");
await pw.load();
const data = pw.datasets.fromCSV(files["my-spectra.csv"], { axisUnit: "nm" });
const cal = data.role("calibration");
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 5 })), cal, { folds: 5 });
console.log(cv.rmse);
```

### In the page

*Open spectra…* (at the top) opens such a file in the page itself, from Files
on an iPad (JCAMP-DX, SPC, OPUS and MRSpectra files open there too, with a
reference table: see below): every chart, tile, the selection, blind mode, the CSV export, the
code panel and *Save analysis* then work on it, with its own ids, response
name and unit. The axis may run either way (wavenumbers high to low are drawn
that way); the window presets are beer's, so only *Full* is offered. A file
without a test set (no `role` column, or only calibration rows) is judged by
cross-validation alone: the test tiles say so and the test-set parts step
aside. The page refuses, with the reason, a file without a response, with
infinite values, with a row without a reference value or a spectrum without
any value, with fewer than 6 calibration rows or with fewer than 10 points
per spectrum. Spectra with gaps (empty cells, or the missing values of an
instrument file) are opened after one question: see *Spectra with gaps*
below. The file stays on the device: it is attached to the
script cell (so the generated code runs), not stored by the browser and not
put in the offline copy; after a reload the page shows beer again. Blind
mode and the script are kept per file (by its SHA-256), and a saved analysis
names the file it was made from and is refused in another study. *Back to
beer* returns to the bundled study.

### Files with several columns

Where the readers cannot tell which column holds the reference values or the
batches, *Open spectra…* asks *What are these columns?*, for a CSV file and for
the reference table of instrument files. Every column beside the spectra (or
beside the id and the role of a table) has a line with its name, what it holds,
up to three examples from the calibration rows, and a list of uses:

| Use | Proposed for |
| --- | --- |
| Reference values | a column of numbers, when it is the only one that its header does not explain |
| Batches | the first column headed `group`, `batch`, `run` or `lot` without a missing entry; without one, `BatchID` and the like |
| Classes | the first column headed `class`, `classe`, `category` or `label` |
| Sample information | text and times, columns that count the rows, and headers with temperature, time, date, replicate, order, operator, site or instrument |
| Other reference values | every other column of numbers, also one with entries such as `<0.1`, `n.d.` or `12 %` (half of them or more are a number or a limit) |
| Leave out | a column without an entry |

Of several columns that could be the reference values the page takes none:
*Open* waits until one is chosen, or a column of classes. A choice that cannot
be used (a sample without a batch, a missing reference value) is said there, and
another can be made. With more than 60 columns the file is refused, as before
there was this list. *Columns…*, beside the name of the study, shows the list
again; another choice opens the file again. The generated code names the columns
(`fromCSV(text, { response: "Moisture (%)", samples: ["Time"] })`), as few as
make the reader read the file so; it never reads *Other reference values*, which
only the page shows. A column of classes with a missing entry gives no classes:
the file opens without them and says so, and the table shows the column.

**What the columns are used for.** *Samples*, a closed table (in stage 1 Data),
lists every sample with its set, reference value, batch and the columns of the
file. A tap on a header sorts by it (numbers by value, times by the moment, text
in natural order; samples without an entry come last), a second tap the other way
round, a tap on a line selects its spectrum, and there are 50 lines on a page.
*Colour by*, above the spectra, colours them and the PCA scores by a column
instead of the reference values: numbers and times with the same ramp, from the
least to the largest, a text of up to eight values with the colours and, in the
scores, the shapes of the classes. A column of more values is listed with the
reason that it cannot be chosen; a sample without an entry is grey. The other
plots stay as they are, a PLS-DA model keeps the colours of its classes, and the
choice is not saved. Sample information can also give the [batches](#in-the-page-batches),
and the columns are in the [CSV files](#export). A file that leaves nothing to ask
has none of this.

**A study for each choice of reference values and classes.** The same file with
Protein instead of Moisture as the reference is another study, with its own logs
and blind mode; other batches or sample information are the same study. Files that
an earlier version opened, also with its question about the batches, find
their logs again. A saved analysis says what was chosen (`read`) and opens only
where the same columns are the reference values and classes; the refusal says which
to choose. The [Monitoring view](#monitoring-view) reads the spectra with those columns.

**Hidden test results stay hidden.** While the test set of a file is hidden, it is
hidden with every choice of columns, and the log of the study says so. A column
that is the reference values or classes of a hidden study, that was given as
*Other reference values*, or that is a column of numbers left out, cannot then be
made batches or sample information, which the page shows; the list shows no numbers
at all. While any study of the file hides its test set (with other columns or a
split chosen in the page, also in another tab), the table *Samples* says *hidden
(blind)* for the reference value of every test sample and for its entry in such a
column, and sorts these samples last, in the order of the file; such a column
gives no colour and no batches, and is in no CSV file. Batches already in use here
whose column another study of the file then hides stay in the model: the page, the
code and the CSV files say *hidden (blind)* for those of the test samples, and
*Save analysis*, whose file names the batch of every sample, waits until they are
shown there or others are in use. Times, texts and sample information are shown.
What a column of text says of the results the page cannot know: put it (*pass*,
*fail*) under *Other reference values* or *Classes*, or leave it out.

### Spectra with gaps

A gap is a point of a spectrum without a value (an empty cell, `NaN`, the
`?` of JCAMP-DX). *Open spectra…* counts them and asks once: *Fill and open*
fills each with a straight line between the neighbouring values of the same
spectrum, by the axis values (at its ends with the nearest value), over the
whole spectrum before any window; that is `pw.fittedImputer({ strategy:
"interpolate" })`, and it learns nothing from other spectra. *Cancel* opens
nothing. The question names the longest gap (over 10 points, a straight line
may hide a peak) and ranges without a value in any spectrum, or in any
calibration spectrum (a model learns them from filled values alone, and is
tested on measured ones), which are filled
too: exclude them (*Drag: Exclude* in *Spectra*, or *Exclude by id or range*)
if the model should not use them. A recipe takes no exclusions, so with one in
use the line under the title names what works then: a narrower window, or the
controls instead of the recipe. Points at
the ends of the axis that no spectrum has are left out, like a smaller window.
The status line, the line of the study under the title and the generated code
repeat what was filled; the raw view breaks the line at a gap (a value alone
between two is a dot), and its tooltip says "gap (filled with 0.8571)".

A recipe whose first step fills gaps (`fittedImputerStep()`) gets the spectra
as they were in the file, and fills them by its own rule in every fold: in the
fit, *Run it here*, the permutation test, *Sample diagnostics* and
*Calibration transfer* (whose standards are taken from the filled spectra, as
a transfer needs every point). The line under the title and the code then say
that the model fills them. A step that fills gaps later in a recipe finds none,
as the page has filled them before the first step; the recipe card says so.
(A script that gives such a pipeline the spectra with their gaps is refused.) Interval PLS takes complete spectra only, and
says so for such a recipe. *Compare* fits its own candidates, which do
not fill gaps, on the filled spectra. A split chosen in the page is chosen on
the filled spectra whatever the model. Beer with 1,128 gaps, SNV and 4 LV:
RMSECV 1.1780 and RMSEP 0.7556 filled; 1.6644 and 0.8075 with the mean of the
training rows of each fold. A saved analysis says what was filled (`gaps`) and
opens only where the same is filled again; the [Monitoring view](#monitoring-view)
fills them again, and then the gaps of new spectra too. A secondary instrument's file with gaps is still refused.

Numbers that a script has already become a dataset with `new pw.Dataset({ ids,
axis, X, y })`, X row by row. As a file without a role column, such rows are
calibration samples; `roles`, `groups`, `classes`, names and units can be given
beside them, and a y that is left out is missing for every row.

## Your own spectra (JCAMP-DX and SPC)

Instrument exports read straight into the same `Dataset` as a CSV file, one
row per spectrum, the axis and its unit from the file:

```js
// In the script cell: JCAMP-DX (.jdx, .dx, .jcamp) is text, so attached
// files work as they are, one or several.
const pw = await import("./patworks.js");
const ir = pw.datasets.fromJCAMP(files["sample1.jdx"], { name: "sample1.jdx" });
const nir = pw.datasets.fromJCAMP([
  { name: "a.jdx", text: files["a.jdx"] },
  { name: "b.jdx", text: files["b.jdx"] },
], { y: [12.1, 13.4], responseName: "moisture", responseUnit: "%" });
```

SPC is binary: `fromSPC` needs the file's bytes (ArrayBuffer, Uint8Array,
DataView, or `{ name, bytes }`). The script cell hands an attached `.spc`
file to a script as a `Uint8Array`, so it reads the same in the script cell
as under Node:

```js
// In the script cell
const raman = pw.datasets.fromSPC({ name: "run1.spc", bytes: files["run1.spc"] }, { roles: "test" });
const runs = pw.datasets.fromSPC(["a.spc", "b.spc"].map((name) => ({ name, bytes: files[name] })));

// node --input-type=module, from the repository root
import { readFileSync } from "node:fs";
const pw = await import("./web/patworks.js");
const spectra = pw.datasets.fromSPC({ name: "run1.spc", bytes: readFileSync("run1.spc") });
```

Reference values usually live in a table of their own. Two more calls put
files together:

- `pw.datasets.withReferences(spectra, text, { name })` joins a reference
  table (CSV, TSV or TXT text, in the format below) to spectra by id and
  returns a new dataset with the response, and the table's roles and groups
  when it has them. A spectrum without a row is `MISSING_REFERENCE` (its ids
  in `error.details.ids`); rows without a spectrum are ignored and listed in
  `dataset.source.references.ignored` (spectra matched by file name in
  `byFileName`). `{ response: "…" }` names the response column when there
  are several, or a list of them those to read; `{ group: "…" }` the group
  column, `{ classes: "…" }` the classes; `{ ignore: ["…"] }` leaves columns out and `{ samples: ["…"] }`
  keeps them with the spectra, as for `fromCSV`. A column headed exactly as
  named is taken before one that is so called but for its unit.
- `pw.datasets.stack([a, b, …], { name })` puts the rows of datasets on one
  axis together, e.g. JCAMP-DX and SPC spectra of one instrument:
  `AXIS_MISMATCH` unless the axes are identical in every value and in unit
  (spectra are never resampled), `DUPLICATE_ID` if an id repeats. Groups
  named differently (`batch` and `lot`) are `GROUP_MISMATCH` unless
  `{ groupName }` names them; axis names that differ (one axis, one unit,
  e.g. "Raman shift" and "Wavenumber") keep the first unless `{ axisName }`
  is given, and every part's is in `source.axisNames`. Class labels are kept
  when every part has them under one name.

```js
const spectra = pw.datasets.stack([
  pw.datasets.fromJCAMP(["a.jdx", "b.jdx"].map((name) => ({ name, text: files[name] }))),
  pw.datasets.fromSPC(["run1.spc"].map((name) => ({ name, bytes: files[name] }))),
]);
const data = pw.datasets.withReferences(spectra, files["refs.csv"], { name: "refs.csv" });
```

- JCAMP-DX 4.24 and 5.x (IR, NIR, Raman, UV-Vis): `##XYDATA=(X++(Y..Y))`
  in AFFN or PAC numbers or the compressed ASDF forms (SQZ, DIF with its Y
  check, DUP), and `##XYPOINTS=(XY..XY)`; `##XFACTOR=` and `##YFACTOR=`
  are applied; `##NPOINTS=`, `##FIRSTX=`, `##LASTX=` and the X value that
  starts every data line are checked against the decoded values
  (`JCAMP_NPOINTS`, `JCAMP_FIRSTX`, `JCAMP_LASTX`, `JCAMP_XCHECK`; a failed Y
  check is `JCAMP_YCHECK`). The axis name and unit come from `##XUNITS=`
  (`1/CM` is a wavenumber in `cm^-1`, a Raman shift for Raman data; `NANOMETERS`
  is a wavelength in `nm`). A compound (`LINK`) file gives one row per
  spectral block. A peak table is not a spectrum: it is refused
  (`JCAMP_PEAK_TABLE`), or skipped with `{ peakTables: "skip" }`; `NTUPLES`
  (NMR, MS) files are refused (`JCAMP_UNSUPPORTED`).
- SPC, the little-endian new format (version byte 0x4B): one spectrum or a
  multifile (one row per subfile), an even axis, one explicit X array, or an
  X array per subfile when they are all identical; float32 or exponent-scaled
  32- and 16-bit integer values. The old (0x4D) and big-endian (0x4C)
  formats are refused (`SPC_VERSION`); so is a file whose declared sizes do
  not fit in it (`TRUNCATED`).
- Ids are the block titles when every spectrum has one and they differ,
  otherwise the file name (`run1.spc`) or, for a file with several spectra,
  the file name and position (`run1.spc#2`); `{ ids: [...] }` sets them.
  Spectra carry no response unless given: `{ y: [...] }` (one value per
  row, `null` or `NaN` for missing), with `responseName` and `responseUnit`;
  `roles` (one role for all, or one per row) and `groups` work as in a CSV
  file. `axisName` and `axisUnit` override the file's.
- Several files are read together only when their axes are identical, value
  for value and in the same unit (`AXIS_MISMATCH` otherwise): spectra are
  never resampled. The axis must run strictly up or down
  (`AXIS_NOT_MONOTONIC`).
- An even axis (JCAMP-DX `##FIRSTX=` to `##LASTX=`, SPC `FFIRST` to `FLAST`)
  is computed as MATLAB's `linspace` does, bit for bit
  (`first + (k*(last-first))/(n-1)`, the ends exact; NumPy's `linspace`
  differs in the last bit at many points), so an axis read here equals the
  one PATworks reads from the same file.
- JCAMP-DX given as bytes: a UTF-8 byte-order mark is dropped, and if the
  rest is valid UTF-8 it is read as UTF-8; otherwise every byte is the
  character of that code (ISO-8859-1, as PATworks' `char(bytes)`). Given as
  text, a leading U+FEFF is dropped. Plain ASCII files, the norm, read the
  same either way.
- Header fields, block titles, dates and units per spectrum are kept in
  `dataset.source` (`files`, `spectra`). Times are `yyyy-mm-ddThh:mm:ss.sss`
  without a zone (the file's clock): JCAMP-DX `##LONG DATE=`, the SPC file
  date, and per SPC subfile the file date plus its Z offset when Z is a
  time (`zOffsetSeconds`), to the millisecond (further digits cut off,
  never rounded up, as for OPUS); `null` when there is none or
  it is not a real date. A year outside 0000-9999 (a Z offset of centuries)
  is written in ISO 8601's expanded form, sign and six digits
  (`+014702-05-15T22:27:08.000`, `-001143-12-31T00:24:28.000`), as PATworks
  keeps such a datetime too; beyond what a JavaScript Date holds (about
  275,000 years either way) the timestamp is `null` and `zOffsetSeconds`
  is kept. Files may be up to 64 MB (JCAMP-DX: 64 million
  characters or bytes) in all, checked before any is decoded, and at most
  50 million values and 200,000 spectra. A table is decoded straight into
  its output array, so reading takes about the memory of the result.

The readers follow the PATworks MATLAB readers (`patworks.io.readJCAMP`,
`readSPC`) in what they accept and refuse. `node tools/check_io.mjs` reads
the fixtures `tools/make_io_fixtures.py` writes from the format
specifications and compares every value.

### Reference tables

One row per spectrum, the first line a header; comma, semicolon or tab
delimited and with the decimal mark decided as for a spectra CSV (a point
with commas; with semicolons or tabs, from the reference values, so `12,5`
works). Headers are compared without regard to case or surrounding spaces:

| Column | Header | |
| --- | --- | --- |
| id | `id`, `sample`, `sample id`, `sample_id`, `sampleid`, `name`, `file`, `filename`, `file name`, `file_name` or `spectrum` | required, exactly one such column |
| response | any other header, with its unit as `name (unit)` or `name [unit]` | required, exactly one |
| role | `role`: calibration, cal, train, training; test, validation, val, prediction | optional; without it every spectrum is calibration |
| group | `group`, `batch`, `run` or `lot` | optional; at most one |
| class | `class`, `classe`, `category` or `label`, or named with `{ classes }` | optional; the class labels, by the rules of a spectra CSV (with one, the response is optional; `withReferences` sets `classes`, `className` and `classProblem`) |

```
sample,role,batch,moisture (%)
Sample 01,calibration,B1,12.31
Sample 02,test,B1,11.87
run1.spc#3,calibration,B2,12.05
s04,calibration,B2,NA
```

Ids are unique and every row has one. A response cell may be empty, `NA`
or `NaN` (missing: the page refuses the set, naming the spectra); anything
else that is not a number is an error with its line. Columns with an empty
header are ignored. As in a spectra file, a response column that merely
counts the rows (1, 2, 3, …) is refused as a likely sample number
(`AMBIGUOUS_RESPONSE`), and a spectra file given as the table (columns
headed by numbers) is `SPECTRA_NOT_TABLE`.

A spectrum's id is its block title when every spectrum read together has a
title and they all differ, otherwise its file name (`s04.jdx`), or file name
and position for a file with several spectra (`run1.spc#3`). A row matches
a spectrum when its id is the spectrum's id exactly (case and spaces count;
both are compared after Unicode NFC normalisation, as iPadOS may write file
names decomposed). Failing that, a file that holds a single spectrum also
matches the row named after the file, with or without its extension
(`s04.jdx` or `s04`), provided that row matched no spectrum exactly, it is
the only free row named after that file, and no other such file claims it
(`s04.jdx` and `s04.spc` against a row `s04`: neither matches). Matching by
file name follows each row's own record of the file it was read from
(through `select`, `take`, `window` and `stack`), never its position; a
dataset without such records (from `fromCSV`, or built by hand) is matched
by id only, and `MISSING_REFERENCE` then says so. Two spectra whose ids
differ only in how accents are encoded (NFC and NFD) are refused
(`DUPLICATE_ID`) when the table has a row with that id, since it could be
either; keyed by file name, they open. When titles are not unique, every
id falls back to file names; `MISSING_REFERENCE` then names the repeated
title and a few of its files (only for spectra whose ids really are those
file names).

### In the page

*Open spectra…* takes several files at once (on an iPad: *Select* in the
Files picker, then the files). One CSV file alone opens as always (above),
and so does any one file that is not an instrument file by its name or
signature (a CSV file named `beer.1` included).
Otherwise pick instrument files together with exactly one reference table
(`.csv`, `.tsv`, `.txt`): JCAMP-DX (`.jdx`, `.dx`, `.jcamp`), SPC
(`.spc`), Bruker OPUS (`.0`, `.1`, … or `.opus`) and MRSpectra (each
binary with its sidecar: `run1.mrspectra` with `run1.json`; see below).
The kind of each file is decided by its extension, and a file named as a
table, a JSON file or of an unknown kind that starts with the OPUS
signature is OPUS (a JCAMP-DX, SPC or MRSpectra name holding an OPUS file
is refused, saying so). A file named `.0`, `.1`,
… without that signature is opened as a CSV file when picked alone;
picked with others, or named `.opus`, it is refused, saying what it looks
like. An
MRSpectra binary and its sidecar pair by name whatever the case or Unicode
accent form (`RUN1.JSON` with `run1.mrspectra`); two sidecars (or binaries)
whose names differ only in case or accent form are refused, naming both. The contents of each
file are checked against its kind before any reader runs: an OPUS file starts with the OPUS
signature, an SPC file has an SPC version byte, a JCAMP-DX file is text of
`##`-labelled lines, and an MRSpectra binary (float32 values, no signature)
looks like neither text nor another format. Files of different formats may
be mixed when their axes are identical, value for value and in unit (JCAMP-DX
in `1/CM` with OPUS in `WN`, say): each format is read by its reader and the
results stacked, in the order JCAMP-DX, SPC, OPUS, MRSpectra. The page then
works on them as on a CSV file: its own ids, the response and unit from the
table's header, the axis and its unit from the files (*Window (nm)*,
*Window (cm^-1)*), groups from the table.

The page takes no other reader options. OPUS files are read as `fromOPUS` reads
them without options: the block PATworks' priority picks (absorbance over
single channels, a processed block over the original), which must be the
same in every file; the line under the buttons names it. MRSpectra files are
read as `fromMRSpectra` reads them: a point that is not finite in some
spectrum is left out of every spectrum, and the line says how many were.
What the columns of the table are can be chosen (see *Files with several
columns*). The other readers keep every point, so with a JCAMP-DX, SPC or OPUS file
such a gap puts the MRSpectra spectra off the others' axis. When the gap is
the only difference (with those points, the MRSpectra axis equals every
other format's in every value and in unit), the refusal says so and what to
do (open the MRSpectra files on their own, or read the files in the script
cell with `fromMRSpectra(…, { missingVariables: "keep" })`); when the axes
differ otherwise as well, it only notes the points left out.

The line under the buttons says what was opened, how many spectra matched by
file name, and how many rows of the table had no spectrum (they are ignored,
up to five named). It refuses, changing nothing:

- spectra without a reference table, explaining the table's format and that
  spectra alone can be explored in the script cell;
- spectra without a row in the table, naming up to five;
- files on different axes, with the reader's message (for files of two
  formats, which ones: "the JCAMP-DX and SPC spectra are not on one axis,
  and spectra are never resampled. The spectra of d.spc have a different
  axis (102 points, 1100 to 1302 nm) from those of 6 JCAMP-DX files (101
  points, 1100 to 1300 nm). …");
- two spectra with one id, saying of which formats (a JCAMP-DX file
  exported from OPUS often keeps the OPUS file's name as its title: "two
  spectra have the id "k1.0" (a JCAMP-DX and an OPUS spectrum), and each
  spectrum needs its own. …"), and a table that names a spectrum twice
  (`DUPLICATE_ID: protein.csv: The id "t01" appears on line 2 and line
  14.`);
- a file that is not what its extension says ("t01.0 is not an OPUS file: it
  does not start with the OPUS signature (0A 0A FE FE); it looks like
  JCAMP-DX text.");
- an MRSpectra binary without its sidecar, or a JSON file that is not the
  sidecar of a binary picked with it (a saved analysis opens with *Open
  analysis…*);
- OPUS files whose automatic choice differs (an absorbance and a
  transmittance file), pointing to `fromOPUS(…, { block })` in the script
  cell;
- more than one table, a file of another kind or two files of one name;
- a file a reader refuses, or a table that breaks the format, with the
  error code and message (`AMBIGUOUS_RESPONSE: count.csv: The column "Nr"
  counts the rows …`);
- as for CSV: missing values, fewer than 6 calibration rows, fewer than 10
  points per spectrum;
- files over 32 MB, more than 64 MB in all, or more than a reader takes
  (64 MB each of JCAMP-DX, SPC, OPUS and MRSpectra; an MRSpectra sidecar
  16.8 MB), checked before any file is read.

Every file is attached to the script cell as a script sees it (text, or
bytes for SPC, OPUS and MRSpectra binaries), and the page builds its
dataset from exactly those values with the calls its generated script makes
(`fromJCAMP`, `fromSPC`, `fromOPUS`, `fromMRSpectra`, `stack` if more than
one, `withReferences`), so *Use the page's settings* followed by *Run*
reproduces the page's numbers. JCAMP-DX files are therefore decoded as the
script cell decodes text (UTF-8, else Windows-1252; bytes, and so the
reader's ISO-8859-1 rule, only for a file that is not UTF-8 and holds a NUL
byte), not by the reader's byte rule; the two differ only for non-ASCII
characters in titles and headers. Problems with the table are worded for
the page (a spectra CSV picked as the table is to be opened on its own), and
several columns that could be the reference values or the batches are asked
about (see *Files with several columns*). The study is keyed by the SHA-256 of a `sha256sum`-style listing
(`<sha256 of the file>  <name>`, one line per file, the files sorted by
name, the table included): the same files in any order are the same study,
a changed byte or a renamed file another. As for a CSV file, blind mode and
the script are kept per study under that key, a saved analysis records its
SHA-256 and the file names and opens only on the same files, and after a
reload the page shows beer again (the files are not stored; open them again
to continue).

*Open spectra…* lists the extensions and MIME types it expects, and
`application/octet-stream` as well: iPadOS filters the Files picker by type
identifiers, and `.jdx`, `.spc`, `.0`–`.9`, `.opus` and `.mrspectra` have
no registered ones, so without that catch-all they could be greyed out (and
an OPUS file numbered `.10` or beyond is not listed at all). Files of other
kinds can therefore be picked, and are refused by name, unless they start
with the OPUS signature. `node tools/page_fixtures.mjs <folder>`
writes the synthetic sets `tools/check_page.mjs` opens, to try on a device.

## Your own spectra (OPUS, MRSpectra and tidy tables)

Three more readers. *Open spectra…* opens OPUS and MRSpectra files with a
reference table, alone or mixed with JCAMP-DX and SPC (see *In the page*
above); tidy tables are read from code. The script cell hands OPUS and
MRSpectra files to a script as a `Uint8Array` (OPUS by its signature,
MRSpectra by the name `.mrspectra`), and the JSON sidecars as text; `fromMRSpectra` refuses a binary given as text (`NO_BYTES`) rather
than misread it:

```js
// Bruker OPUS (.0, .1, ..., .opus): one block of each file is one row.
const ab = pw.datasets.fromOPUS(["s1.0", "s2.0"].map((name) => ({ name, bytes: files[name] })));
const sc = pw.datasets.fromOPUS({ name: "s1.0", bytes: files["s1.0"] }, { block: "scsm" });
ab.source.files[0].availableBlocks;            // e.g. ["scsm", "scrf", "a"]

// MRSpectra Raman exports: the float32 binary and its JSON sidecar.
const raman = pw.datasets.fromMRSpectra({ name: "run1.mrspectra", bytes: files["run1.mrspectra"], json: files["run1.json"] });

// A tidy table: one row per sample, spectrum columns named by axis values,
// SampleID, reference and sample columns (PATworks' readTable).
const cal = pw.datasets.fromTable(files["calibration.csv"], { response: "Moisture", responseUnit: "%", axisName: "Wavelength", axisUnit: "nm" });
cal.source.spectra[cal.sourceRows[0]].samples;  // { Batch: "lot1", Day: 1 }
```

- **OPUS** (`fromOPUS`, `web/opus.js`, PATworks' `readOPUS`): the header,
  the block directory, the data-status parameters of each data block and
  the general parameter sections are decoded; float32 (`DPF=1`) and int32
  (`DPF=2`) points times `CSF`, the axis `linspace(FXV, LXV, NPT)` as MATLAB
  computes it, values stored after `NPT` ignored (`trailingPointCount`).
  Block names as PATworks gives them: `a`, `t`, `r`, `ph`, `ra`, `e`, `km`,
  `tr`, `pw`, `logr`, `atr`, `pas`, `arit`, `aria`, `match`, `gcsc`, `gcig`,
  `scsm`/`scrf`/`igsm`/`igrf` (sample and reference single channels and
  interferograms, `sc`/`ig` without a role), and `_2`, `_3`, ... for repeats
  (original blocks before processed ones). `{ block: "a" }` picks one (any
  case); without it PATworks' priority does (`gcsc`, `ra`, `pas`, `aria`,
  `a`, `logr`, `atr`, `r`, `e`, `arit`, `t`, `km`, `tr`, `pw`, `gcig`, `ig`,
  `ph`, `sc`, `match`; the last block of the family, so a processed `a_2`
  over `a`), and it must pick the same name in every file
  (`BLOCK_MISMATCH`). `{ singleChannel: "sample" | "reference" }` limits the
  single channels and interferograms (`OPUS_CHANNEL` when `block` conflicts).
  `DXU` gives the unit (`WN` cm^-1, `WL` um, `PNT`, `F`, `MIN`, `LOGWN`;
  others as written). The acquisition time comes from `DAT`/`TIM` of the
  block's status parameters, else of the parameter sections of its role,
  day/month/year or ISO dates, as an unzoned wall clock (`timestamp`, to
  the millisecond, further digits cut off so that the date never moves;
  `dateRaw` and `timeRaw` verbatim). Each row's record (`source.spectra`)
  has the block, its parameters, directory and status entry numbers and the
  time; `source.files` has the header, every block (`blocks`,
  `availableBlocks`), the blocks not read (`unsupportedBlocks`: complex,
  derivative, multichannel, auxiliary) and the parameter sections. Refused
  as PATworks refuses them, each with its code: series (`OPUS_SERIES`) and
  compact (`OPUS_COMPACT`) data, other point formats (`OPUS_DATA_FORMAT`),
  a bad signature, header, directory or parameter record (`OPUS_SIGNATURE`,
  `OPUS_HEADER`, `OPUS_DIRECTORY`, `OPUS_PARAMETER`, `TRUNCATED`), a data
  block without its status block or with an `NPT` that does not fit
  (`OPUS_DATA_STATUS`, `OPUS_POINT_COUNT`), a file of only unsupported
  blocks (`OPUS_DATA_TYPE`) or none (`OPUS_NO_DATA`), an unknown block
  (`OPUS_BLOCK`, listing the file's blocks).
- **MRSpectra** (`fromMRSpectra`, `web/mrspectra.js`, PATworks'
  `readMRSpectra`): `{ name, bytes, json }` per file, the sidecar as text
  or bytes. Its `spectraDimensions` (or `peakDimensions`, or `Dimensions`)
  give the `Shape`; the binary must hold exactly that many float32 values
  (`SIZE_MISMATCH`: nothing is padded or cut off); the last dimension is the
  spectrum, its `AxesCoords` the axis (otherwise the variable index 1..p,
  "Variable index"), its `Labels` and `Units` the axis name and unit.
  Leading dimensions are flattened in C order, one row per spectrum; each
  row's record keeps its coordinate along each (`coordinates`: the given
  `AxesCoords`, else 1..n, or 0..n-1 for a dimension whose label starts with
  "channel") and PATworks' label (`run1_Repetition2`). As in PATworks,
  variables that are not finite in some spectrum of some file are dropped
  (`{ missingVariables: "exclude" }`, the default), refused (`"error"`,
  `NON_FINITE_VARIABLES`) or kept (`"keep"`); in every mode
  `source.excludedVariables` lists their 0-based positions, as PATworks'
  `ExcludedVariables` does (with `"keep"` they are still in `X`). A sidecar
  over 16 MiB is `METADATA_SIZE`, one that does not describe the data or
  nests lists and objects more than 64 levels deep `INVALID_METADATA`, a
  missing one `NO_METADATA`; the parsed sidecar is kept in
  `source.files[k].metadata`.
- **Tidy tables** (`fromTable`, `web/table.js`, PATworks' `readTable`):
  what it adds to `fromCSV` is that nothing but the spectrum is guessed.
  The spectrum is every column whose name is a number, wherever it is (or
  the columns `{ spectra: [...] }` lists, axis 1..p unless all their names
  are numbers); a name with a decimal comma (`1100,5`) is read as PATworks
  reads it (a one-comma name such as `1,100` is a thousands separator unless
  some name of the header can only be a decimal comma). Ids come from the
  `SampleID` column (`{ sampleId: "Code" }` names another, `""` numbers the
  rows 1, 2, ...); the response only from `{ response }` (with
  `{ responseUnit }`), or several from a list of columns, with one unit for
  all or a list of one for each; roles only from the column `{ role: "Role" }` names
  (values as in a spectra CSV; without it every row is calibration and a
  `Role` column is a sample column like any other, as in PATworks); groups
  from `{ group }`. Every other column (`{ metadata: [...] }` to choose) is kept
  as a column of `dataset.samples` (see *Information about the samples*) and
  per row in `source.spectra[r].samples`, as numbers when the whole column
  is numeric, else as text. Errors follow PATworks' order and names:
  `TABLE_NO_SPECTRA`, `TABLE_COLUMN` (a named column that is not there),
  `TABLE_COLUMNS` (a column in two roles, or a repeated name),
  `TABLE_SPECTRA` and `TABLE_RESPONSES` (text in a numeric column, naming
  it and the line). Delimiters, quoting, decimal marks and missing values
  as `fromCSV`.

Limits, checked before decoding: OPUS and MRSpectra files up to 64 MB in
all (sidecars up to 16 MiB each, 64 MB in all), tables up to 64 million
characters, at most 50 million values and 200,000 spectra; an OPUS file at
most 65,536 directory entries and 100,000 parameters, and its parameter
blocks may not hold more bytes in all than the file (only overlapping
blocks do), so that no file makes the reader decode one region again and
again; an MRSpectra `Shape` at most 32 dimensions, the coordinates of the
leading dimensions counted with the values, and the row labels at most 64
million characters; a table's column names longer than 256 characters are
never numbers. Column bookkeeping and every pattern match take time
linear in the input. `node tools/check_readers.mjs` reads the fixtures
`tools/make_reader_fixtures.py` writes from public descriptions of the
formats and PATworks' documentation, compares every value and every
per-row detail, and tries every truncated prefix and thousands of mutated
copies.

## Several responses

A dataset can hold several reference values per row, some of them missing.
`Y` has them row by row, NaN where nothing was measured:

```js
const { y, responseName, responseUnit, ...rest } = spectra;   // a dataset with one response, or none
const study = new pw.Dataset({ ...rest,
  Y: Float64Array.from(table.flat()),                         // rows × 3 numbers
  responseNames: ["Moisture", "Protein", "Fat"],              // "y1", "y2", … when left out
  responseUnits: ["%", "%", "g/kg"] });                       // one text is the unit of all

study.hasReference("Fat");                                    // [true, false, …], one per row
const fat = study.response("Fat").whereReferences();          // that response, and the rows that have it
const model = await template.fit(fat.role("calibration"));

// From files: the columns named, in that order, an empty cell where nothing was measured
const read = pw.datasets.fromCSV(files["spectra.csv"], { response: ["Moisture", "Fat"] });
const lab = pw.datasets.withReferences(spectra, files["lab.csv"], { response: ["Moisture", "Fat"] });
```

- **Choose.** `response(which)` gives a dataset with that response, its unit and
  everything else: a name, a position from 0, or a list of them for several in
  its order. `hasReference(which)` says of every row whether it has a finite
  value of that response, or of each in a list, or of all when nothing is given;
  `whereReferences(which)` keeps those rows (`EMPTY` when there is none). An
  unknown name or position is `UNKNOWN_RESPONSE`, and the message lists the
  names. With one response all three work too.
- **What a dataset with several has.** Its fields `Y`, `responseNames` and
  `responseUnits`; `y`, `responseName` and `responseUnit` throw
  `SEVERAL_RESPONSES`, so that no script goes on with the first response without
  knowing. A dataset with one response keeps those three as its fields and
  answers `Y`, `responseNames` and `responseUnits` too. `Y` with one column
  gives such a dataset.
- **What stays with the rows.** `take`, `select`, `role`, `where`, `sortBy`,
  `window`, `join`, `withSamples` and `withGroups`, preprocessing, transfer and
  `new pw.Dataset({ ...study, X })` keep every response.
- **From files.** `fromCSV`, `withReferences`, `fromTable` and `fromXLSX` take a
  list as `{ response }`. In a CSV file and in a table of references the units
  are those of the headers (`Fat (g/kg)`), `fromTable` and `fromXLSX` take
  `{ responseUnit }`, one for all or a list. The decimal mark is found in all of
  these columns; a cell that is no number is refused with its line and column.
  Nothing is guessed: a file with several candidates and no name is
  `AMBIGUOUS_RESPONSE`. `withReferences` puts the table's responses
  in the place of all that the spectra had. `toCSV()` and
  `fromCSV(text, { response: study.responseNames })` give the same values back,
  to the last bit. A name that is a number, or has a blank at an end, does not
  come back as a column: `UNKNOWN_COLUMN` says so.
- **Together, averaged, written.** `average()` takes the mean of the values that
  are there, each response by itself, and NaN where a sample has none. `stack()`
  matches responses by name, with NaN where a dataset lacks one: the first
  dataset gives the order, an empty unit agrees with any, two units of one
  response are `UNIT_MISMATCH`, and a dataset without references adds NaN and no
  name. `toCSV()` writes a column for each response, with its unit.
  `augment()` repeats the values of a row for its copies. `row()` has
  `references: { Moisture: 12.1, Protein: 9.8, Fat: NaN }`, and so has the row
  that a function of `withClasses()` is given; its `reference` throws as `y`
  does.
- **Scores.** `evaluate(data, predictions)` matches the responses of both by
  name. It gives the mean of each metric over them, as PATworks
  does, and in `perResponse` all that it gives for one, with its `response` and
  `unit`:

  ```js
  const predictions = { ids, values, responseNames: ["Moisture", "Protein", "Fat"] };  // values row by row
  const s = await pw.evaluate(test, predictions);
  s.rmse;                                                     // the mean of the three RMSEs
  s.perResponse[1].rmse; s.perResponse[1].rows;               // Protein's
  ```

  A mean over responses in different units is ruled by the one with the largest
  numbers: compare models by `r2` or `rpd`, or look at each response. It is NaN
  when one response has none, as with a missing reference; choose the rows with
  `whereReferences()`, or let `regressionStatistics()` leave out the pairs that
  lack a value, for each response by itself. `bias` and `referenceSD`, which
  PATworks does not average, are in `perResponse` alone. `evaluateMetric()` and
  `rpd()` give a number for each in `perOutput`, in the order of the dataset's
  names; `regressionStatistics()` and `pairedModelComparison()` a row for each in
  every table, under its name; `randomizationTest()` a `perResponse` list, all
  under the same patterns of signs. One response beside several is
  `SEVERAL_RESPONSES`, a name that the data do not have `UNKNOWN_RESPONSE`.
- **One model of all.** `pls()` fits the responses of a dataset together
  (PATworks' `PLS` with a response matrix, PLS2), alone or after steps that
  learn no reference values:

  ```js
  const complete = study.whereReferences();                   // the rows that have all of them
  const all = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(complete.role("calibration"));
  const p = await all.predict(complete.role("test"));         // { ids, values, rows, cols, responseNames, responseUnits }
  p.values[i * p.cols + j];                                   // row i, response j
  p.response("Fat");                                          // one of them, as a model of one predicts it
  await pw.evaluate(complete.role("test"), p);
  (await all.predictPath(complete.role("test"))).values[1];   // all of them with 2 components
  ```

  The responses share their latent variables. That helps when they vary
  together; one that goes its own way needs more components than a model of it
  alone, `template.fit(complete.response("Fat").role("calibration"))`, so compare
  the two. Without `scale: true`, which divides each response (and each
  wavelength) by its SD, the one with the largest numbers decides the first
  components. The model has `responseNames` and `responseUnits`, in `coef` a row
  of coefficients for each response, one after the other, an `intercept` for
  each, and in `explainedY` the share of all together. `predict`, `predictPath`,
  `transform`, `diagnostics` (T², Q and DModX are of the spectra), `missingX` and
  `onError` work as with one. `score()` is the mean of the R² of the responses;
  `predictionDiagnostics()` gives `residuals` row by row, the `squaredResiduals`
  of a row summed over the responses, and `metrics` for each. Both find the
  references by name. `latentVariables()` has a row of `yLoadings` for each
  response.
- **T² and Q in detail.** Both are of the scores that serve every response, so
  a model of several has one of each for a spectrum, with the options of one:

  ```js
  const path = await all.latentDiagnostics(undefined, { test: complete.role("test") });   // with 1, 2, ... components; path.qLimit
  const split = await all.modelContributions(complete.role("test"));                      // split.qContributions[i]: over the wavelengths
  ```

  They read the spectra alone: rows need no references. How T² is divided over
  the wavelengths depends on the length of the scores, so "simpls" and "dspls",
  whose scores have length one, divide the same T² in another way than the
  default, as in PATworks. Checked against NumPy
  on three models by "ikpls1", "ikpls2" and "dspls" and two by "simpls", with 1
  to 6 components (within 8·10⁻¹² of the largest value; limit 10⁻¹¹), on beer with two responses, by PATworks'
  tests with two responses (`NativeLatentDiagnosticsTest`,
  `ContributionsExpansionTest`), and by a response given three times.
- **Which samples shape it, and which do not fit.** The influence of the
  calibration rows, their residuals and the outlier table take a model of
  several, with the options they have for one:

  ```js
  const calibration = complete.role("calibration");
  const cook = await all.cooksDistance(calibration);          // so too regressionInfluence, studentizedResiduals
  cook.perResponse[1].response; cook.perResponse[1].rows;     // "Protein", and what a model of one response gives
  const table = await all.sampleDiagnostics(complete, { response: "Fat" });   // table.response; the first without it
  const inner = await all.plsInnerRelations(calibration);
  inner.yScores[i][a]; inner.responseLoadings[j][a];          // row i, response j, component a
  ```

  T², Q and the leverage are of the spectra, so the same for every response; the
  residual, the studentized residual and Cook's distance are of each. The limit
  of `studentizedResiduals()` is one for all, the percentile of the values of
  every response together, as in PATworks. In `plsInnerRelations()` u is what
  the earlier components left of the responses along the loadings of a
  component, and the sums of squares of a row are over all of them. They find
  the references by name and need those of every response in the calibration
  rows; other rows of `sampleDiagnostics()` may lack some. Checked against NumPy
  written from the definitions (to 1e-12 on made-up data, to 1e-10 for two
  responses of beer, 1e-9 with refits), against PATworks' own tests with two
  responses (it has none for `sampleDiagnostics()`), and by a response given three times, which has the numbers of
  its own model.
- **Which variables matter.** `vip()` and `selectivityRatio()` give one number
  for each variable, of all responses together, and `pw.vipSelector(all)` and
  `pw.srSelector(all)` keep the variables above the threshold as a step, before
  any model:

  ```js
  const vip = await all.vip();                                // vip.scores; vip.selected.axis: above 1
  const sr = await all.selectivityRatio();
  const fewer = await pw.pipeline(pw.snv(), pw.vipSelector(all), pw.pls({ components: 4 })).fit(complete.role("calibration"));
  ```

  VIP adds up what a component explains of every response, as PATworks does
  (Wold, Johansson and Cocchi 1993): without `scale: true` that is mostly the one
  with the largest numbers. The ratio projects the calibration rows on the
  coefficients of all responses; their units do not count there, nor does a
  response that is the sum of others. PATworks tells such a direction from
  rounding by a cut at 1e-15, which it can pass where the model has more
  components than the spectra have real directions. Here there are at most as
  many as components and as responses that are independent, counted in the
  references themselves to their rounding, and of these those above the cut of
  MATLAB's own `pinv`. For one response alone,
  fit a model of it. Checked against PATworks' 14 cases of several responses in
  `ModelSelectionReferenceTest` (chemotools' numbers, within its 10⁻⁸) and a
  NumPy calculation on three models with 1 to 6 components by "ikpls1", "ikpls2"
  and "dspls", and two by "simpls": VIP within 5·10⁻¹³ (limit 10⁻¹¹), the share
  that a ratio stands for within 2·10⁻¹² (10⁻⁹).
- **Detection limits.** `limitOfDetection` takes such a model, and a `pcr()` or
  `mlr()` of several (below), and gives a result for each response:

  ```js
  const cal = complete.role("calibration");
  const held = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 4 })), cal, { folds: 5 });
  const lod = await pw.limitOfDetection(all, cal, { cvPredictions: held.predictions });
  lod.perResponse[2].lodMax;                                  // Fat's, in lod.perResponse[2].responseUnit
  lod.leverage; lod.spectralVariance;                         // what all have in common
  await pw.limitOfDetection(all, cal, { response: "Fat" });   // perResponse has this one alone
  ```

  `response` is a name, a place from 0 or a list. The calibration rows and a
  `test` set need the references of all responses, found by name;
  `responseVariance` is a number, or one for each in the order of
  `all.responseNames`. A constant response has `defined: false` and a `reason`,
  and the others their limits. A `pcr()` or `mlr()` gives each response what a
  model of it alone gives, to the last bit. Checked against the same NumPy, for
  each algorithm of `pls()` and for `pcr()` and `mlr()`, within 2·10⁻¹² (limit 10⁻⁹).
- **Models of each response by itself.** `pcr()`, `mlr()`, `lssvm()`, `svr()`,
  `gaussianProcess()` and `knnRegression()` take such a dataset too, and give
  every response what a model of it alone gives, to the last bit (a
  `gaussianProcess()` with `numRestarts: 0`; its random starts are other ones for
  each response): none learns from another. One fit is less to write, and all
  numbers come together:

  ```js
  const pcr = await pw.pipeline(pw.snv(), pw.pcr({ components: 6 })).fit(complete.role("calibration"));
  (await pcr.predict(complete.role("test"))).response("Fat");
  const each = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pcr({ components: 6 })), complete, { folds: 5, scoring: "r2" });
  each.bestComponentsPerResponse;                             // PCR and PLS have one for each, and each.bestComponents for all
  const curved = await pw.pipeline(pw.lssvm({ gamma: 100 })).fit(complete.role("calibration"));
  curved.details.perResponse[1].rmseLoo;                      // what is Protein's own; the kernel's width is beside it
  const process = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 4 }), pw.gaussianProcess()).fit(complete.role("calibration"));
  (await process.predictInterval(complete.role("test"))).response("Fat").upper;
  ```

  One number of components serves all responses of a `pcr()`, one `gamma`
  and width all of an `lssvm()`, and one set of options all of an `svr()`: where
  they need others, fit them apart. The kernel settings that a
  `gaussianProcess()` finds are each response's own. The
  fitted pipeline is that of one response with `responseNames` in place of
  `responseName`; of `pcr()` and `mlr()` it has the methods named above for
  `pls()` (`latentVariables()` with `scoreCoefficients` components × responses,
  and `latentDiagnostics()` and `modelContributions()`, which read the spectra
  alone), and what a model of one refuses is refused in the same words.
  Cross-validation, searches, nested validation, permutation tests and recipes
  take all of them. They need every reference (`whereReferences()`), as in
  PATworks. `exportModel()` writes `pcr()`, `mlr()`, `lssvm()` and `svr()` of several too,
  as one program with a number for each.
  PATworks decomposes the spectra once for all responses, here it is done for
  each: three responses take three times as long in all but `knnRegression()`.
  Checked, beside the comparison with one response, against NumPy written from
  the definitions (1e-12; coefficients of a linear LS-SVM 1e-11), and by
  PATworks' own tests with two responses: `NativeCooksDistanceTest`,
  `NativeMixturesTest`, and in `LSSVMTest` the leave-one-out residuals against
  a fit without each row (`svrFitsOneModelPerResponse` and
  `multipleResponsesGetTheirOwnHyperparameters` of the last two hold with the
  comparison).
- **Other models of all of them together.** `kernelPls()` and `locallyWeightedPls()` have components
  that serve every response, as `pls()` has, for relations that are curved:

  ```js
  const kernel = await pw.pipeline(pw.snv(), pw.kernelPls({ components: 5 })).fit(complete.role("calibration"));
  kernel.details.dualCoefficients[1];                         // those of Protein, and yMean[1]
  await kernel.sampleDiagnostics(complete, { response: "Fat" });   // leverage (the same for all) and studentized residual
  const local = await pw.pipeline(pw.snv(), pw.locallyWeightedPls({ components: 3, numNeighbors: 25 })).fit(complete.role("calibration"));
  (await local.localDetails(complete.role("test"))).neighbors;     // one set of neighbours and weights for all; predictions row by row
  pw.pls({ components: 4, algorithm: "simpls" });             // or "ikpls1", "ikpls2", "dspls"
  ```

  The direction of a component of `kernelPls()` is the leading eigenvector of
  Y'KY, solved for and not iterated, as in PATworks: two modes close to each other,
  or a response that the spectra say nothing of, do not mislead it. In
  `locallyWeightedPls()` it is the leading singular vector of the weighted
  covariance, and the scores that measure the distances are those of a `pls()` of
  all responses. The response with the largest numbers leads, also with
  `scale: true`, which scales the spectra alone: give responses of unlike size
  divided by their SDs, or fit them apart. "simpls" is with several responses a
  model of its own (de Jong 1993), here within 0.4 % of an SD of the predictions of
  the others, which all give the same; "simpls" and "dspls" have orthonormal scores.
  Everything that takes a `pls()` of several takes these, and refits by the same
  algorithm. Their cross-validation, searches, permutation tests and recipes are
  those of one response. Checked against NumPy written from the definitions (NIPALS run to its end, a PLS2 of
  rows weighted by hand, SIMPLS with a projector made anew for each component; predictions 1e-10, dual
  coefficients 1e-8), by PATworks' `LocalKernelModelsTest`, `PLSVIPAlgorithmTest` and `AuditModelFixesTest`, and by a response given three times and
  another order of the responses.
- **Robust PLS and N-PLS of all of them.** `robustPls()` searches spectra and
  responses together, and `npls({ featureShape })` finds profiles that serve
  every response:

  ```js
  const robust = await pw.pipeline(pw.selectRange({ start: 1100, end: 1400 }), pw.robustPls({ numComponents: 2 })).fit(complete.role("calibration"));
  robust.outliers;                                            // outside for all responses together
  await robust.sampleDiagnostics(complete, { response: "Fat" });
  ```

  Neither scales the responses, in PATworks neither, so the one with the largest
  numbers leads. Both take part in cross-validation, searches, nested validation,
  permutation tests, recipes, ensembles, intervals and corrections.
  Checked against the NumPy versions of the whole algorithms with two responses
  (robust PLS to 10⁻¹⁴, limit 10⁻⁹; N-PLS to 10⁻¹², refits in every fold
  included) and PATworks' own tests with two (`NativeRobustModelsTest`,
  `NativeNPLSTest`): `node tools/check_robust.mjs`, `node tools/check_multiway.mjs`.
- **Steps that learn from all of them.** `osc()`, `oplsFilter()`,
  `directOrthogonalization()`, `eisc()`, `covSelSelector()`, `mcuveSelector()`
  and `foldPLSSelector()` learn from
  every response at once, before any of these models, in a branch of
  `featureUnion()` and `columnTransformer()` too, and are fitted anew in every
  fold, shuffle and deletion:

  ```js
  const panel = pw.pipeline(pw.covSelSelector({ topK: 8 }), pw.mlr());     // eight channels for all three
  await pw.crossValidate(panel, complete, { folds: 5, scoring: "r2" });
  (await pw.covSel(complete, { topK: 8 })).contributions[0];               // how much the first says of each, in the order of responseNames
  const stable = await pw.mcuveSelect(complete, { topK: 40, numComponents: 4 });
  stable.scores; stable.responseScores[1];                                 // the best of the three for each channel, and those of Protein
  await pw.selectSamples(complete, { on: "y", count: 12, scale: true });   // rows that cover the three together
  ```

  The filters keep what is related to any of the responses. `eisc()` estimates a
  constituent spectrum for each (`FittedConstituents` of `pw.fitStep()`, in their
  order), so that none is corrected away as scatter. MC-UVE keeps a
  channel that is stable for one of them. `foldPLSSelector()` fits one
  `pls()` of all and has one score for a channel: the VIP and the selectivity
  ratio pooled over the responses, or the root of the summed squares of its
  coefficients, each in SDs. `plsSelectionWorkflow()` makes the same choice, and
  `selectionStability()` repeats it, or a function of yours, on parts of the rows
  with all their responses. A shared panel can serve one response
  and fail another, so look at `rmsecvPerResponse` or `rmsePerResponse`. Where sizes count: CovSel divides
  every response by its SD unless told not to; in `oplsFilter()` and
  `mcuveSelector()` (without `scale: true`) the response with the largest numbers
  decides the direction, as in `pls()`, and in `foldPLSSelector()` without
  `supportModel: pw.pls({ components: 3, scale: true })`; OSC, direct orthogonalisation and `eisc()` give
  the same in any unit (`osc({ method: "fearn" })` brings the responses to like
  size first: PATworks loses one that is 1e-8 the size of another). Every response
  uses up a direction, which counts after a selection of few variables: with as many responses as
  variables `"fearn"` has nothing left to remove, and `eisc()` needs more variables
  than `order` + 1 + the number of responses. Both say so; PATworks goes on
  with rounding. `selectSamples({ on: "y" })` measures distances in the
  units of the data, which `scale: true` divides away. All need every reference.
  `cls()` and `pacls()` with `pureSpectra`, and `oneClassSvm()`, may stand behind such a step; the
  first two are not cross-validated against several. Checked against NumPy
  written from the definitions (1e-9 to 1e-12: directions, contributions,
  coefficient moments, corrected spectra, scores of the channels, held-out predictions, Cook's distances from refits), by
  PATworks' tests with several responses (`CovSelSelectorTest`, `FoldPLSSelectorTest`,
  `MonteCarloUVESelectorTest`, `ProjectionTest`), by a response given three times
  and by another order of the responses.
- **Windows and preprocessings.** `intervalPLSSearch()`, `multiIntervalPLSSearch()`
  and `screenPLS()` fit one `pls()` of all responses for every candidate, and
  rank by the mean over them, as `gridSearch()` does;
  `intervalPLSSelector()` makes such a search inside every fold. `algorithm:
  "simpls"` (in `modelOptions` of `screenPLS()`, `plsPathSearch()` and the
  selector) fits that model instead, whose scores differ a little from those of
  the default; both agree with NumPy's:

  ```js
  const where = await pw.intervalPLSSearch(complete, { width: 50, components: [1, 2, 3, 4], folds: 5, scoring: "r2" });
  where.selected.axis; where.bestCV.predictions.response("Fat");
  const screened = await pw.screenPLS({ scatter: [null, pw.snv(), pw.msc()] }, [1, 2, 3, 4], complete);
  screened.models[0].rmsecv;                                  // the mean of the RMSECV of each
  await pw.crossValidate(pw.pipeline(pw.intervalPLSSelector({ width: 50 }), pw.pls({ components: 4 })), complete, { folds: 5 });
  ```

  Where the units differ the response with the largest numbers decides. The
  result says so where no `scoring` is given (one that is named, `"rmse"` or
  `"mae"`, is taken as meant); `scoring: "r2"` weighs them alike, which
  `screenPLS()` has not: divide the responses by their SDs, or use
  `gridSearch()`. In a screen R², slope and Syx without weights are means over
  the responses that vary, as in PATworks, and `outOfFoldPredictions` are row
  by row. Every row needs all its references, as in PATworks, also for the
  selector before a `pls()` with `missingY: "omit"`: `whereReferences()` leaves
  the others out. `summarizeWorkflow()` gives the means too, with `referenceSD`
  and `rpdPerOutput` of each and a warning (`MixedResponseUnits`, not in
  PATworks) where the units differ; its outlier triage is of the first
  response, which `outlierTriage.response` names. Checked against NumPy written
  from the definitions (every window, preprocessing and number of components by
  RMSE and R², the combinations forward and backward, the statistics of four
  screened pipelines, weighted too: 1e-8 to 1e-10), against `gridSearch()` and
  `crossValidate()` of the same candidates (folds by name, leave-one-out, whole
  groups, repeats, hold-outs, time windows and own lists, with weights and
  behind steps that learn all responses: 1e-9), and by a response given twice
  (`tests/searches.rs`). PATworks' tests with several are of `screenPLS`
  (`AuditModelFixesTest`, 1e-9) and of the RPD of `summarizeWorkflow`
  (`AuditPlotFixesTest`, 1e-9); it has none of the interval searches with
  several.
- **Rows without a reference.** A calibration row that lacks a value is refused
  (`NON_FINITE`, with its id), unless `pls()` is told to leave it out, with one
  response too (PATworks' `MissingY`):

  ```js
  const template = pw.pipeline(pw.msc(), pw.pls({ components: 4, missingY: "omit" }));
  const some = await template.fit(study.role("calibration")); // some rows lack a value
  some.omittedIds; some.numOmittedRows;                       // those the model did not learn from
  ```

  The steps before it learn from these rows too: a spectrum needs no reference
  to say what scatter looks like. So `trainIds` has every row given, and
  `calibration` those of the model, from which its limits come. One missing
  value leaves out the whole row, for every response: where one response was
  measured in few rows, a model of it alone, and one of the others, keep more.
  With fewer than two rows left it is `TOO_FEW_SAMPLES`. An infinite reference is
  refused, and so are such rows before a step that learns the references
  (`osc()`, `covSelSelector()`): there, and for every other model,
  `whereReferences()` leaves them out of all. `regressionInfluence()` and
  `cooksDistance()` do not refit (`method: "refit"`) after steps that learned
  from more rows than the model. Where no reference is missing the option changes
  nothing, to the last bit.

  What reads the calibration rows again, with their references, is given those
  the model learned from; with a row that it left out it is refused, and the
  message says what to write:

  ```js
  const fatData = study.response("Fat").role("calibration");  // some rows lack a value
  const m = await template.fit(fatData);
  await m.sampleDiagnostics(fatData, { trainingRows: m.calibration.ids });
  await m.studentizedResiduals(fatData.whereReferences());    // so too score, regressionInfluence, cooksDistance,
  await pw.limitOfDetection(m, fatData.whereReferences());    // plsInnerRelations and summarizeWorkflow
  ```
- **Cross-validation.** `crossValidate` and `imputedCrossValidate` take several
  too, with every split design, scoring, aggregation and weights:

  ```js
  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 8, missingY: "omit" })), study, { folds: 5, scoring: "r2" });
  cv.score; cv.scores; cv.bestComponents;                     // the mean R² of the responses, its curve, and the count with the best
  cv.rmsecvPerResponse[1];                                    // Protein's RMSECV with 1, 2, … components
  cv.bestComponentsPerResponse;                               // the count with the lowest, for each
  cv.predictions.response("Fat"); cv.outOfFold[3];            // held-out predictions; all of them with 4 components, row by row
  cv.unscoredIds;                                             // rows that lack a reference: predicted, not scored
  ```

  A score is the plain mean over the responses, as in PATworks, and so are
  `rmse`, `rmsecv` and `rmsec`. Where the units differ and no `scoring` is
  asked for, `warnings` says that the response with the largest numbers decides
  that mean and `bestComponents`; "r2" and "rpd" let each count alike. A scoring
  function is given lists of rows, `truth[i][j]` for row i and response j, once
  for each fold and once for all. Rows that lack a reference need
  `missingY: "omit"`, with one response too: every fold learns from the rows
  that have all, and predicts those that do not. They have no part in a score, a
  fold with such rows alone has none (NaN in `foldScores`), and the mean of the
  folds is that of the others. Each fold is fitted here, once for all numbers of
  components, with the algorithm asked for.

  `cv.outOfFold[k]` is one list, row by row. To compare two numbers of
  components, say so:

  ```js
  const full = await pw.crossValidate(template, complete, { folds: 5 });
  const held = (k) => ({ values: full.outOfFold[k - 1], rows: complete.rows, cols: complete.responseNames.length });
  await pw.randomizationTest(complete, held(3), held(4));
  await pw.evaluateMetric("rmse", complete, held(4));
  ```

  In a scoring function that calls `evaluateMetric()`, a fold of one row looks
  like one response with several rows; `{ vectorAsSamples: false }` says that it
  is not.
- **Searches.** `gridSearch`, `randomSearch` and `plsPathSearch` rank candidates
  by that score and refit the best on every row:

  ```js
  const search = await pw.plsPathSearch([[], [pw.snv()], [pw.msc()]], [1, 2, 3, 4, 5, 6], complete, { folds: 5, scoring: "r2" });
  search.bestEstimator.responseNames;                         // one model of all
  await pw.evaluate(complete, search.bestCV.predictions);     // its held-out predictions, response by response
  ```

  `gridSearch` and `randomSearch` take rows without a reference where the
  candidate's `pls()` has `missingY: "omit"`, with one response too, and
  `bestCV.unscoredIds` names them; a candidate that needs every reference, or a
  model that takes one response, fails alone. `plsPathSearch` needs all
  references, as in PATworks. Candidates alike but for the number of components
  share one fit per fold, with the algorithm asked for.
- **Nested validation and permutations.** `nestedValidate` runs such a search
  again in every training set and scores the predictions of all responses, by
  the mean over them or by a function of lists of rows. `permutationTest`
  shuffles whole rows of references, so that what belongs to one sample stays
  together, and refits every fold:

  ```js
  const search = (train, inner) => pw.gridSearch(({ k }) => pw.pipeline(pw.snv(), pw.pls({ components: k })), { k: [1, 2, 3, 4, 5, 6] }, train, { ...inner, scoring: "r2" });
  const nested = await pw.nestedValidate(search, complete, { folds: 5 });
  (await pw.evaluate(complete, nested.predictions)).perResponse;   // the honest error of each
  const chance = await pw.permutationTest(pw.pipeline(pw.snv(), pw.pls({ components: 4 })), complete, { cv: { folds: 5, scoring: "r2" } });
  chance.pValue;                                              // of all together; complete.response("Fat") tests one
  ```

  Both need every reference, as in PATworks. A search whose model predicts
  other responses than the data have is refused, and the message names both
  (`SHAPE_MISMATCH`).
- **Mixtures of known composition.** For `cls()` and `pacls()` without
  `pureSpectra` the responses are the amounts of as many components. The
  pipeline learns a spectrum for each and predicts them all, as `fitCLS()` and
  `fitPACLS()` do, and takes preprocessing, cross-validation, searches and
  recipes:

  ```js
  const mix = pw.pipeline(pw.cls());                          // amounts that are not negative; "iot": fractions that sum to one
  const amounts = await (await mix.fit(complete.role("calibration"))).predict(complete.role("test"));
  amounts.response("Fat").values;
  (await pw.crossValidate(mix, complete, { folds: 5 })).rmsePerResponse;
  ```

  A component that is no response is not known to it: name all that absorb, or
  let `pacls({ numResidualComponents })` take up what is left. Responses that
  say the same (three percentages that sum to a constant are fine, one twice
  another is not) are refused (`RankDeficientConcentrations`).
- **An average of models.** `predictionEnsemble()` averages every response by
  itself. A member has one weight for all of them: with `cvWeighting` it comes
  from the squared errors of all together, as in PATworks, so the response with
  the largest numbers decides it. A median needs no weights:

  ```js
  const both = pw.predictionEnsemble([pw.pls({ components: 3 }), pw.pipeline(pw.snv(), pw.pls({ components: 5 }))]);
  const average = await both.fit(complete.role("calibration"));
  (await average.predict(complete.role("test"))).response("Fat");
  (await average.predictMembers(complete.role("test")))[0];   // the first member's values, row by row
  await pw.crossValidate(both, complete, { folds: 5, scoring: "r2" });
  ```

  Every member must learn all responses: `cls()` with `pureSpectra`, which
  predicts one component, is refused.
- **Intervals.** `splitConformal()` gives each response its own width, in its
  own unit. With `method: "marginal"` each is covered by itself in the share of
  samples that you ask for; with "joint" all of a sample are covered together,
  by the largest of its errors in units of the SD of each response, so the
  intervals are wider as a rule:

  ```js
  const around = pw.splitConformal(pw.pipeline(pw.snv(), pw.pls({ components: 4 })), { coverage: 0.8, method: "joint" });
  const sure = await (await around.fit(complete.role("calibration"))).predict(complete.role("test"));
  sure.width;                                                 // a half-width for each response
  sure.lower[i * sure.cols + j]; sure.response("Fat").lower;  // row i, response j; or those of one
  ```

  `quantile` is the same list, or with "joint" the one score behind them, in SDs.
  `fitCalibration(training, calibration)` finds the responses of the second by
  name.
- **Slope and bias.** `correctBias()` and `biasCorrected()` give a model of
  several a line for each response, by itself:

  ```js
  const { model: corrected, statistics } = await pw.correctBias(all, newReferences);   // a dataset with the same responses
  statistics.slope; statistics.intercept;                     // a number for each; so too the RMSE before and after
  (await corrected.predict(complete.role("test"))).response("Fat");
  ```

  `weights` and `residuals` are row by row. A response whose references are all
  equal gets a bias alone, as in PATworks. `score()` is the mean R², also with
  `{ weights }`.
- **Several blocks.** `multiBlockRegressor()` takes the responses of its first
  block, or `y` as a dataset (with its own ids) or as rows of numbers with
  `responseNames` and `responseUnits` ("y1", "y2", … when left out):

  ```js
  const joined = pw.multiBlockRegressor({ estimator: pw.pls({ components: 4 }), blockScaling: "unit-variance" });
  const two = await joined.fit({ nir, raman }, { y: rows, sampleIds: ids, responseNames: ["Moisture", "Fat"] });
  (await two.predict({ nir: newNir, raman: newRaman })).response("Fat");
  (await two.diagnostics({ nir: newNir, raman: newRaman }, { y: newRows, sampleIds: newIds })).metrics;   // one entry for each response
  ```

  References with names are matched by them, rows of numbers are in the order
  of the model. `residuals` are row by row, and `score()` is the mean R².
- **How sure the coefficients are.** `bootstrapPLS()` refits one model of all
  responses on every draw. Coefficients and VIP have a column for each; the
  loadings are those of all together:

  ```js
  const boot = await pw.bootstrapPLS(template, complete.role("calibration"), { numBootstraps: 500, queryX: complete.role("test") });
  const fat = boot.responseNames.indexOf("Fat");
  const { lower, cols } = boot.regressionCoefficients;        // variables x responses
  lower.values[variable * cols + fat];
  boot.oobPrediction.rmsePerResponse;                         // of the samples each draw left out; rmse is their mean
  boot.queryPrediction.upper[i * cols + fat];                 // new spectrum i
  ```

  The VIP of a response weighs each component by what it explains of that
  response alone, as in PATworks, and so differs from the one VIP that
  `VIPSelector` makes of all together. The wild bootstraps give all residuals of
  a sample the same multiplier, so what belongs together stays so.
- **Recipes and export.** `recipe()` writes the responses with their units
  (`input.responses`, and `response` null), and `openRecipe()` reads them; the
  recipe says that it needs a version which knows them
  (`requires: ["several-responses"]`), so an older one refuses it instead of
  fitting one response. `exportModel()` and `exportBundle()` write the model as
  Python: `predict(row)` returns a list with a number for each response, in the
  order of `report.responseNames`, and `verify.py` compares every one:

  ```js
  const opened = pw.openRecipe(JSON.stringify(pw.recipe({ study: complete, window: [1100, 2498], template })));
  const cal = complete.window(...opened.window).role("calibration");
  const again = await opened.template.fit(cal.response(opened.recipe.input.responses.map((r) => r.name)));
  const { files, report } = await pw.exportBundle(again, complete.window(...opened.window).role("test"));
  report.numOutputs; report.responseNames;                    // 3, ["Moisture", "Protein", "Fat"]
  ```

  The names are in the report alone, not in the files: tell them to whoever gets
  the folder. The page does not show a model of several responses, nor one with
  `missingY: "omit"`, and says so when it is given such a recipe.
- **What takes it so far.** Everything that uses no reference values gives what
  it gives with one response: preprocessing and `fitSteps`, PCA, classifiers,
  `sbc`, mixtures with `pureSpectra`, splits, transfer, `mcr`, and a model fitted
  on one response when it predicts such rows. The models `pls()`, `pcr()`,
  `mlr()`, `lssvm()`, `svr()`, `gaussianProcess()`, `knnRegression()`,
  `kernelPls()`, `locallyWeightedPls()`, `robustPls()` and `npls()`
  learn from several, and so do the steps, searches, averages, intervals and
  corrections named above. A fitted model of several
  is taken by
  `normalizationReport`, `propagateSpectralUncertainty`,
  `assessSpectralPrecision` (these two give the names and units of its
  responses with the results), a transfer's `withModel`, `summarizeWorkflow`,
  `challengeModel` (which look at one: `response`), the [figures](#figures),
  `pw.report` and the explanations
  (`pw.permutationImportance()` and its neighbours: say which with `response`), and a
  `pls()` of several by `vipSelector` and `srSelector` too, one of `pls()`, `pcr()`, `mlr()`, `lssvm()` or `svr()` by `exportModel`, and `pls()`, `pcr()` and
  `mlr()` by `limitOfDetection`; `orthomax()` and `rotatedPredictor()` turn the
  components of a `pls()` or `pcr()` of several. `fitCLS()` and
  `fitPACLS()` take the responses of a dataset as the concentrations of as many
  components, under their names (with `pureSpectra` in the order of that library:
  `data.response([...])` puts them so).
  All else says
  `SEVERAL_RESPONSES` and what to write: `huberPls() takes one response, and this
  dataset has 3 ("Moisture", "Protein", "Fat"). Fit one model for each:
  template.fit(data.response("Moisture")).` The models and steps that say so
  (`huberPls`, `sport`, `predictorEnvelope`, `randomForestRegressor`,
  `gradientBoostingRegressor`, `oplec`, `carsSelector`,
  `recursivePLSSelector`) take one in PATworks too; a function that takes several
  there adds that PATworks does. The page reads one
  response, and asks which. The readers of instrument files take one too
  (`{ y, responseName }`); join a table to what they give.
- **Differences from PATworks.** Positions count from 0. The names must differ
  from each other and not be empty: PATworks lets two equal names in, gives the
  first of them, and refuses them only when datasets are put together. Its
  `withReferences(D, R)` is `whereReferences(R)` here, as `withReferences` was
  taken, and gives a dataset without rows where this one says `EMPTY`.
  Datasets of one response each that differ in its name or unit are still
  `RESPONSE_MISMATCH` in `stack()`, where PATworks matches them by name too: a
  wrong name in one file would otherwise leave half of every response empty.
  A CSV file or a table of references with two columns of one name in two units
  (`Fat (%)`, `Fat (g)`) is refused when both are named: rename one.

`tools/check_responses.mjs` holds the values of PATworks' own tests of
`SpectralData`, with those of stacking and averaging, reads such files, gives
such a dataset to every function of the module, and fits every model named above on
several, cross-validates it and asks it about its samples and variables; `tools/check_readers.mjs` has the tables of `fromTable`.
`tools/check_wrapped_responses.mjs` holds the models around or beside `pls()`
to NumPy and SciPy, written from the definitions, and to PATworks' own tests of
several responses where it has one.

## Information about the samples

A table often says more about a sample than its reference value: temperature,
operator, site, time. `dataset.samples` keeps such columns, and every row keeps
its own entries through whatever gives a dataset back: `take`, `select`,
`role`, `window`, `assignRoles`, `stack`, `withReferences`, augmentation,
preprocessing, transfer, folds and resamples.

```js
const data = pw.datasets.fromCSV(files["spectra.csv"], { response: "Moisture (%)", samples: true });
data.samples.names;                    // ["Temperature (°C)", "Operator", "Time"]
data.column("Temperature").values;     // [21.5, 22, NaN, …], unit "°C"
data.column("Time").text(0);           // "2026-01-31 14:05"
const more = data.withSamples([{ name: "Site", values: ["north", "south", "north"] }]);
```

- **Read it.** `fromCSV` and `withReferences` take `{ samples: ["Time",
  "Operator"] }`, or `{ samples: true }` for every column that is not id, role,
  response, groups or classes. Listed columns are no candidates for the
  response or the groups; with `true` the response must still be clear, or
  named. Without the option they do what they did: refuse columns they cannot
  tell apart, or leave out the others when the response is named. `fromTable`,
  `fromXLSX` and `importSpectra` of a table keep every other column without
  being asked (`{ metadata }` chooses), as they always did in `source`.
- **Types**, per column: `text` when an entry is a whole number with a leading
  zero (`007`) or more than 15 digits (a code, which a number would change);
  `number` when every entry is one, with the file's decimal mark; `time` when
  every entry is a date or a date and time as `2026-01-31 14:05`, all with a
  time zone or all without; otherwise `text`, `31/01/2026` included. Empty,
  `NA`, `NaN` and `N/A` are missing: NaN in numbers and times, `null` in
  text. A time is milliseconds. Times also keep the entries as the file has
  them, in `text`, and so do numbers when one of them has decimals or is not
  written as its number is (`1.10`, which is 1.1; `10.0`, which is 10): wherever
  such a column gives labels, they are these, with a decimal point.
  A time without a zone is a clock reading, never converted; `source.notes` says so
  when a column mixes both and is therefore text, and when two entries of a
  number column (lots `1.1` and `1.10`; amounts `20.5` and `20.50`) are one
  number: one entry for `where` and `sortBy`, two as groups and for `average`.
- **`data.column(name)`** gives `{ name, type, unit, values, text(i) }`;
  `text(i)` is the entry of row `i` as it is written. It looks at the groups
  (by `groupName`), the classes, `samples`, then `id` and `role`. The unit may
  be left out when only one column has the name. Of groups and classes the
  values are the names: after `withGroups("Dose")` they are text as soon as one
  entry is written like `20.0`, so take the numbers before (a sum of text joins
  it). Otherwise `NO_COLUMN`, which lists the columns.
- **`data.withSamples(columns)`** adds columns `{ name, values, unit, type }`,
  one value per row: numbers and booleans, text, or dates (`type: "time"` reads
  text). A name that is there is `COLUMN_EXISTS` unless `{ replace: true }`.
  `data.withoutSamples(names)` takes them away.
- **Name a column wherever labels are taken**: `groups: "Batch"`,
  `specimenIds: "Lot"`, `exchangeabilityBlocks`, `calibrationGroups`, `labels` of
  `makeSplits`, `groupField` of the selectors, `withClasses(data, "Site")`. It
  gives what the list of its entries gives, as they are written; `groups: true`
  still means the dataset's groups. A row without an entry is `MISSING_LABEL`, naming up to
  five rows. Text is always a name: `groupCenter`, `bootstrapPLS`,
  `bootstrapPCA`, `mccvOutlierMap`, `selectionStability`, `summarizeWorkflow`,
  `pairedClassifierComparison`, `nextReferenceSample` and `selectAssayBatch`
  used to read text of as many letters as rows as one label per letter.
- **`data.withGroups("Batch")`** makes a column the dataset's groups, which is
  what `crossValidate(…, { method: "groups" })`, `groupCenterStep()` and
  per-batch scores read. The groups that were there stay as a column. Two
  entries that name one moment (`14:05Z`, `15:05+01:00`) are one group.
  Groups made of numbers are named as the file has them: lots `1.1` and `1.10`
  are two, and a dose `10.0` is `10.0` in every file that writes it so. Only
  where that is not known (numbers of a script, or that Excel holds) is `1.10`
  the group `1.1`. The names have a decimal point; `{ group: "Lot" }` keeps the
  comma of a file with decimal commas (`1,10`), so read all files that belong
  together in one of the two ways.
- **One number, written in two ways** in two files (`10.0` and `10`). `stack`
  says so in `source.notes`, as reading does within a file: one entry for
  `where` and `sortBy`, two groups. A side that does not know how its numbers
  were written, or has only plain whole numbers, takes the words of the other,
  so that 10 is then the entry `10.0`. In `stack` only whole numbers can: where
  the numbers of a script or a workbook have decimals, the column loses how
  the other files wrote it (`1.10` is then 1.1, one group with `1.1`), and
  `source.notes` says so; make the groups before stacking there. Groups that
  are made already keep their names in `stack`, which says when two of them are
  one number (`1,10` beside `1.10` too). `groupCenterStep()` compares names: a
  model of `10.0` refuses a row of the group `10`.
- **One label on both sides**: `splitConformal`, `nextReferenceSample` and
  `kernelTwoSampleTest` refuse a group or specimen that both datasets have, and
  compare numbers by value for it: `10.0` in one and `10` in the other are
  refused, naming both, and a list of numbers is compared with a column in the
  same way. Lots 1.1 and 1.10 may be two: where the column is the groups or
  classes of both datasets they count as two, and `warnings` of the result
  names them; otherwise they are refused as well. Groups that `fromCSV` read
  with `{ group }` have no column of numbers beside them, so there `10.0` and
  `10` are a warning too. That is for two datasets: within one, which
  `splitConformal(…).fit(data)` splits, `10.0` and `10` are two groups, as in a
  cross-validation. Where such a whole number, asked for as groups, lies on
  both sides of that split, `warnings` of the model names it.
- **Order of the groups.** Groups are text, so `bootstrapPLS` and other methods
  that go through them in order take `"10"` before `"2"`. The name of a column
  of plain whole numbers (`2`, `10`) goes by value, so that the same seed draws
  other rows than after `withGroups`. A column written `2.0`, `10.0` gives its
  names, which are text and go in that order too: other draws from the same
  seed, and so other limits, than for the same data written `2`, `10`.
- **Rows that belong together** and lie on both sides of a split are said in
  `warnings`: rows of one group, of one `SampleID` (repeat scans), and of one
  entry of a column that the pipeline itself names (`groupField` of the
  selectors, `groups` of `predictionEnsemble`, `sampleIDField` of
  `loadingSpaceStandardizationStep` where the calibration set is its design).
  `crossValidate`, the searches, `splitConformal` and `bootstrapPLS` say so
  (`fitCalibration` of two datasets counts `10.0` in one and `10` in the other
  as one group, and names both); `nestedValidate` refuses a column by which the
  chosen model draws whole groups (`NESTED_GROUP_LEAKAGE`), as it refuses split
  groups, and says the others.
- **`makeSplits(data, { method: "time", orderBy: "Time" })`** (`"group-time"`
  too) puts the rows in the order of a column first; without it they count as
  they stand in the file. The splits are still positions in `data`. Equal
  entries stand as in the file, and `warnings` says when they lie on both
  sides of a cut. Not in PATworks. **`data.sortBy("Time")`** gives the rows in
  the same order.
- **What a text means is not guessed.** Both take `orderAs` (`sortBy("Lot", {
  orderAs: "label" })`, `makeSplits(data, { …, orderBy: "Lot", orderAs: "label"
  })`), and refuse with `INVALID_ORDER`, saying which one to give, where it is
  needed:

  | Column | Without `orderAs` |
  | --- | --- |
  | times (`2026-01-31 14:05`, as read) | by the moment |
  | numbers, not the groups or classes | by value |
  | groups and classes, times throughout | by the moment |
  | groups and classes, numbers throughout (with the file's decimal mark) | in order when every two stand alike as labels and by value (8, 9, 10); otherwise refused, naming two (1.9 and 1.10; 0.5 and 0.25) |
  | text | refused |

  `orderAs: "label"` is the order of names: `S2` before `S10`, `1.9` before
  `1.10`; times go by the moment there too. A lot column without `{ group }` is
  numbers, which go by value (`1.10` before `1.9`) unless you say `"label"`;
  then they go as the file has them. Where that is not known, `"label"` is
  refused: a script gave the numbers, or Excel holds them (it stores a typed
  `1.10` as 1.1; format the cells as text). `"number"` goes by value and
  `"time"` by the moment; an entry that is none is refused, naming the row.
  Numbers have no unit and no marks between thousands, and a decimal point, or
  a comma where the spectra of the file have one. Days or months stored as
  numbers (281125; 12.2025) go by value, which is not their order in time.
- **Dates such as `31/01/2026`**, `Jan 2026` or `Q4 2025` are text without an
  order here, and as labels they would stand wrongly. Make times of them:

  ```js
  const iso = (text) => text?.replace(/^(\d+)\/(\d+)\/(\d+)$/, (_, d, m, y) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`);
  const dated = data.withSamples([{ name: "Day", type: "time", values: data.column("Day").values.map(iso) }], { replace: true });
  ```

- **`data.join(table, { key: "id" })`** adds the columns of a table whose key
  column has this dataset's entries: another dataset (its `samples`, groups
  and classes), `{ columns }`, or the text of a CSV file. Times match by the
  moment, also with text, where an entry that is no time matches only the same
  text. Two columns of numbers match by value. All else matches as it is
  written (`"1.10"` is not `"1.1"`), groups and classes always: lots that are
  to be told apart as `1.1` and `1.10` are the groups in at least one of the
  two. Only a whole number also matches by value when both sides are columns of
  numbers, or groups, classes or averaged ids made of one: the group `10.0`
  finds 10 in the table, unless one side has both. `source.notes` says when
  labels are text on one side and numbers on the other, and when an entry is
  not matched because the table writes the same number in another way (`1.10`
  and `1.1`, ids that `average()` made of numbers too). Rows
  without a match get missing entries, and `source.notes` names them. A key
  twice in the table is `DUPLICATE_KEY`, naming the two rows and how each is
  written.
- **`data.where("Operator", "Ann")`** gives the rows with that entry, with one
  of a list, or for which a function `(value, { id, position, text })` is true:
  `where("Lot", (_, { text }) => text === "1.10")` tells `1.10` from `1.1`.
  A number finds by value, also when the numbers are the groups by now:
  `where("Dose", 30)` has the rows `30` and `30.0`, `where("Dose", "30")` then
  only the first.
  No row is `EMPTY`: a dataset has at least one.
- **`data.average({ by, statistic })`** makes one row of the rows with the same
  entry: the mean or median per channel (a gap stays a gap), and of the
  reference values that are there, each response by itself. `by` is `"SampleID"` unless given. The rest
  is the first row's, and `NumReplicates` counts the rows. Calibration
  and test rows under one entry are `MIXED_ROLES`: their average would carry
  test data into the calibration.
- **Repeat scans in a table**: `fromTable` and `fromXLSX` with
  `{ repeatedIds: "number" }` read rows that share an id. `S1` twice becomes
  `S1#1` and `S1#2`, and the column `SampleID` has `S1` for both. Without it
  such a table is `DUPLICATE_ID`, as before. `average` is for the end of the
  repairs; before it, validate with `withGroups("SampleID")`, so that the scans
  of a sample stay on one side of a split. Without it the result carries a
  warning.
- **`stack`** matches columns by name; what a dataset lacks is missing. A
  column of two types becomes text; one name in two units is `UNIT_MISMATCH`.
- **`toCSV(data, { samples: true })`** writes the columns after `role`. One
  that would read as another column, with or without its unit, gets a new name
  (`Batch_1`). Groups are headed by their name where `fromCSV` reads it as one
  of groups (group, batch, run, lot), classes too (class, classe, category,
  label), and the column they were made of is then written once, as they are
  named. Otherwise it stands under its own name, and again as `group` or
  `class`: `Dose` and `group` after `withGroups("Dose")`. Numbers are written as
  the file had them (`1.10`, `10.0`). Without the option the file is as before.
- The table belongs to its ids. `new pw.Dataset({ ...data, ids: others })`
  leaves it out, so that no row gets another row's entries, and everything in
  it is frozen. A dataset without such columns has `samples: null` and no
  field for it.

**What to leave out by hand** is a plan of its own, as PATworks' `Curation`:

```js
const plan = (await pw.curation())
  .excludeRange(1380, 1420)                                 // axis values, both ends included
  .excludeSamples(["C7", "C12"], { reason: "air bubble" });
const clean = plan.apply(data);
print(plan.generateCode("data", data));                     // the same as a script
```

`includeRange` and `includeSamples` put back, `excludeRows(data, rows)` takes
positions or true/false, `keepRows(data)` and `keepColumns(axis)` say what is
kept. Every call gives a new plan. `excludedRanges` and `excludedSamples`
hold it, with the reasons. An id that the dataset lacks is `UNKNOWN_ID`, and a
plan that leaves nothing is `EMPTY`.

`node tools/check_samples.mjs` compares with PATworks' own tests of stacking,
joining, averaging and curation, and with NumPy for 60 scans of 17 samples
(`tools/make_samples_reference.py`; averages within 1e-12, all else exact). It
runs the scripts of `generateCode` and compares every bit with `apply`. It
follows one column through every function above on rows in a shuffled order.
It calls each function that takes labels with a name, with the list and with
`true`; every comparison is exact.

## Your own spectra (Excel workbooks and importSpectra)

Two more ways in, from code (the page does not open workbooks yet):
`pw.datasets.fromXLSX` reads a tidy table from an Excel workbook, as
PATworks' `readTable` reads an `.xlsx` file, and `pw.datasets.importSpectra`
reads one file of any supported format, as PATworks' `importSpectra`. Both
are async: a workbook is a zip of XML parts, unpacked with the platform's
`DecompressionStream("deflate-raw")` (Safari 16.4, Chrome 103, Node 21; no
library):

```js
// A tidy table in a workbook: the first worksheet, or { sheet: "Lab" } / { sheet: 2 }.
const cal = await pw.datasets.fromXLSX({ name: "lab.xlsx", bytes: files["lab.xlsx"] }, { response: "Moisture", axisName: "Wavelength", axisUnit: "nm" });
cal.source.workbook;                           // { sheet: "Sheet1", sheets: ["Sheet1"], firstColumn: 1, date1904: false }

// One file of any format, the reader chosen by the extension.
const d = await pw.datasets.importSpectra({ name: "run.jdx", bytes: files["run.jdx"] });
d.source.import;                               // { method: "jcamp", bytes, sha256, excludedVariables, ... }
```

- **Workbooks** (`fromXLSX`, `web/workbook.js`): the zip
  directory, the package and workbook relationships, the shared strings
  (rich-text runs joined, phonetic runs left out), the cell styles and the
  chosen sheet are read; the sheet's used range (from the first row and
  column that hold a cell; rows without a cell skipped, as `readtable`
  finds the data) becomes rows of cell text that `fromTable`'s reading
  takes, with every `fromTable` option except `delimiter`, and the same
  errors. A number cell is its shortest round-trip text, so the table holds
  the very double the workbook holds; a number in a date or time format
  (built-in formats 14–22, 27–36, 45–58; a custom format whose first
  section, without quoted text, escapes and bracketed parts other than
  `[h]`, `[m]`, `[s]`, has a d, m, y, h or s) is ISO 8601 text
  (`2024-03-01`, `2024-03-01T08:30:00`, `08:30:00` for a time format below
  one day; the 1900 system with its phantom 29 February, or the 1904
  system), as `readtable` reads it as a `datetime`: not a number, so a
  spectrum or response column of dates is `TABLE_SPECTRA` or
  `TABLE_RESPONSES`, as PATworks refuses a non-numeric column. `TRUE` and
  `FALSE` are 1 and 0, but a column of `TRUE`/`FALSE` only is MATLAB's
  `logical`, which `isnumeric` refuses, so as a spectrum or response
  column it is `TABLE_SPECTRA` or `TABLE_RESPONSES` (as a sample column it
  is 1 and 0); error cells (`#N/A`) and formulas without a cached
  value are missing (NaN), inline strings, `t="str"` and `t="d"` cells are
  their text, Office's `_x000D_` escapes are decoded. `{ sheet }` names a
  sheet (exactly, else ignoring case) or its position among the worksheets;
  hidden sheets count, a chart sheet is `NOT_A_WORKSHEET`, an absent one
  `UNKNOWN_SHEET`. Refused, each with its own message: a legacy `.xls` or
  password-protected file (an OLE container), `.xlsb`, ZIP64, encrypted
  entries and compression other than stored or deflate
  (`XLSX_UNSUPPORTED`); a file that is not a zip, a zip without a
  workbook, a part that is cut short, fails its CRC-32, unpacks to another
  size than its directory says or holds malformed XML (`INVALID_XLSX`).
  Without `DecompressionStream` a deflated workbook is `XLSX_UNSUPPORTED`
  (a stored one still reads). Limits: a workbook up to 64 MB, an unpacked
  part up to 160 MB (checked before it is unpacked, and again while it
  is), the sheet, shared strings and styles up to 240 MB together (checked
  before any of them is unpacked), the used range at most 200,000 rows
  and 50 million cells (checked as the cells are read, each going straight
  into its row).
- **importSpectra**: `{ name, bytes }` (or `{ name, text }`; MRSpectra
  `{ name, bytes, json }`). `{ method }` as PATworks' `Method`: `"auto"` by
  the extension (`.jdx`/`.dx`/`.jcamp`, `.spc`, `.0`, `.1`, …/`.opus`,
  `.mrspectra`, and `.csv`/`.tsv`/`.txt`/`.xlsx`/`.xlsm` as a table, a
  tidy one when some but not all names of the first row are numbers,
  otherwise a plain numeric matrix), or `"jcamp"`, `"spc"`, `"opus"`,
  `"mrspectra"`, `"table"`, `"text"`; an unknown extension is
  `UNSUPPORTED_FORMAT`. A tidy table is read with `readTable`'s defaults
  (no response; `fromTable`/`fromXLSX` take the options). A plain matrix
  (`"text"`) must be numeric throughout (`NON_NUMERIC_SPECTRA`; the message
  names a workbook's TRUE/FALSE cell as such), its column
  names are kept in `source.import.featureNames`, its axis is 1..p and its
  ids 1..n; a first row of numbers only is data, named `Var1`, `Var2`, …,
  as `readtable` takes it (use `{ method: "table" }` for a tidy table whose
  header is all axis values). Values must be separated by a comma,
  semicolon or tab: a file with none of them reads as one column, and
  values separated by spaces only are not split (MATLAB's readtable
  detects a space delimiter too); such a file is refused with
  `NON_NUMERIC_SPECTRA` saying so. Variables that are not finite in some
  spectrum of a JCAMP-DX, SPC or OPUS file are dropped
  (`{ missingVariables: "exclude" }`, the default), refused (`"error"`,
  `NON_FINITE_VARIABLES`) or kept (`"keep"`), their 0-based positions in
  `source.import.excludedVariables` (MRSpectra applies the option itself).
  `{ metadata }` is PATworks' `Metadata` overlay: `XAxis`, `AxisLabel`,
  `XAxisUnits`, `FeatureNames` (or camelCase) replace the axis, its name
  and unit and the feature names, one value per variable
  (`IMPORT_METADATA` otherwise; a number or a text counts as one value,
  as MATLAB's `numel`). As in PATworks the overlay replaces the reader's
  own axis, and `spectralData` then uses an `XAxis` only when it is numeric
  and finite throughout: otherwise the axis is 1..p, and an `AxisLabel`
  of no characters makes the axis name `Variable`. Every field is kept in
  `source.import.metadata`. `{ sortByTime: true }` orders an SPC file's
  spectra by acquisition time, those without one last (`sourceRows` keep
  the file's order, as PATworks' `Rows`). `{ peakTables, block,
  singleChannel, sheet }` go to their readers; `{ maxBytes }` (default
  1 GiB) is `TOO_LARGE` beyond it, besides each reader's own limits;
  `{ engine: "plstoolbox" }` is `NATIVE_ONLY`, refused before the file is
  looked at. `source.import` records the method, file name, byte count,
  SHA-256 (of the bytes, or of the UTF-8 of a text; `null` where
  `crypto.subtle` is missing) and the kept columns (0-based positions in
  the file, MRSpectra's too). A text file whose first line has no comma,
  semicolon or tab is one column, as `readtable` reads it.

`node tools/check_xlsx.mjs` checks both against PATworks' own tests of
`readTable` and `importSpectra` (`tools/fixtures/xlsx/patworks.json`, copied
by `python3 -I tools/extract_xlsx_patworks_fixtures.py` from
`ReadTableTest.m`, `ImportReportHandoffExpansionTest.m` and
`NativeOnlyContractsTest.m`, every case quoting its MATLAB lines; the
tables the tests write, as `.csv` and as `.xlsx`; the tests' `AbsTol`),
and against an independent reading of 39 workbooks
(`python3 -I tools/make_xlsx_fixtures.py`: written by openpyxl 3.1.5 or byte by
byte from ECMA-376, their cells read back by openpyxl and readTable's rules
applied in Python; every number bit for bit, every date, sample column and
error code, the sheet list, first column and date system), every truncated prefix of three workbooks and 300 mutated
copies (a dataset or a typed error), the 138 single-file JCAMP-DX, SPC,
OPUS and MRSpectra fixtures through `importSpectra` (as their readers read
them, then the missing variables dropped and the kept columns), the
metadata overlay, `sortByTime` on a file out of time order, the option
errors, and timings: under Node a workbook of the beer study's shape
(60 × 926) reads in about 0.1 s, one of the glucose study's shape
(786 × 2729, 52 MB of sheet XML, 9.6 MB zipped) in about 3 s. Memory is
the larger cost at that size: a glucose-shaped workbook as openpyxl
writes it (a reference on every cell, 17-digit doubles: 27 MB zipped,
about 75 MB of sheet XML) reads in 4–6 s with a peak of about 380 MB
resident under Node 22 (575 MB before each cell went straight into its
row); the sheet's XML is held whole, as text, while it is read.

## Example studies

These studies are on this page:

| Call | What it is | Terms |
| --- | --- | --- |
| `pw.datasets.load("beer")` | visible and near-infrared, 60 beers with their original extract | public use as is, with the citation |
| `pw.datasets.load("iris")` | 4 measures of 150 flowers of 3 species, no spectra | CC BY 4.0 |
| `pw.datasets.loadFermentationTrain()` | infrared, 21 synthetic spectra with glucose | MIT |
| `pw.datasets.loadFermentationTest()` | infrared, 1629 spectra of one real fermentation, and 34 HPLC samples; 6.3 MB, needs a network | MIT |
| `pw.datasets.loadCoffee()` | 60 infrared spectra, 20 of each of 3 coffees; 1 MB, needs a network | MIT |

A file that does not come is `LOAD_FAILED`, with what happened: no answer, an HTTP status, a web page in the
place of the data (a network that wants a sign-in, a proxy), or another file than this version's.

Iris is there to try a classifier on data that everybody knows:

```js
const iris = await pw.datasets.load("iris");
const cv = await pw.crossValidate(pw.pipeline(pw.knn({ neighbors: 5 })), iris, { folds: 5 });
print(cv.score); // balanced accuracy
```

Its classes are the species, its response their number (1 to 3), as in PATworks, and its axis
the number of the measure (`source.featureNames`): do not smooth or derive along it. The flowers stand
species by species, so `{ method: "contiguous", folds: 3 }` would leave whole species out.
`tools/convert_studies.py` makes `web/data/iris.json` from PATworks' `iris.mat`; the check compares
every value with scikit-learn's copy and with PATworks' `PublicStudiesTest.m`. It is in the offline copy.

`loadFermentationTrain()` gives the spectra that chemotools made to calibrate for a yeast fermentation,
428 to 1833 cm^-1, with their glucose in g/L:

```js
const train = (await pw.datasets.loadFermentationTrain()).window(950, 1500);
const model = pw.pipeline(pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), pw.pls({ components: 3 }));
print((await pw.crossValidate(model, train, { method: "venetian", folds: 7 })).rmse); // g/L, among these mixtures
```

chemotools calls them synthetic, measured off-line, and in its tutorial spiked: samples made for the
calibration, it seems, and none taken during a run. So this error is not that of a real fermentation. With the whole
spectrum it is about nine times as large: the values fall to -147 between 600 and 800 cm^-1, and from
1799 cm^-1 on all are 0. `source.notes` warns of it too. PATworks gives two tables, or a matrix with `Output`; here a dataset
holds the spectra, the axis and the glucose. The two files are those of chemotools, not packed
(203 kB), and must have the SHA-256 of its own. They are in the offline copy, with its licence.
`source.citation` has the article that chemotools names for the fermentation, and the notes two more; the
data in the article differ from these, says its tutorial.

`loadFermentationTest()` gives the fermentation itself: `spectra`, a dataset without a response, and
`hplc`, a table of 34 samples with glucose, xylose, acetic acid, ethanol and furfural
(`{ rows, names, units, columns }`):

```js
const { spectra, hplc } = await pw.datasets.loadFermentationTest();
const train = (await pw.datasets.loadFermentationTrain()).window(950, 1500);
const model = pw.pipeline(pw.step("LinearBaseline"), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), pw.pls({ components: 6 }));
const run = spectra.take(spectra.ids.map((_, i) => i).slice(0, 1626)).window(950, 1500); // the last three are empty
const { values } = await (await model.fit(train)).predict(run);                          // g/L, one for each spectrum
const { time, glucose } = hplc.columns;                                                  // hours, g/L
```

The two are not paired (`aligned` is `false`), and PATworks does not pair them either: the samples have their
times, and the files give none for the spectra. chemotools says one was taken every 1.25 minutes, and in one
place of its tutorial about every 1.5. With this model, which is the one of that tutorial, the error at the 34
samples is 5.7 g/L with 1.25 minutes and 10.9 g/L with 1.5. Seven of the synthetic spectra are predicted from
the other fourteen with an error of 1.4 g/L: the error among those is not that of the process. NumPy and SciPy
give the same three numbers (`tools/make_example_studies_reference.py`).

`spectra.source.notes` tells what else to beware of. The last three spectra are empty: every value is 1. The
glucose of the samples ends at exactly 4 g/L, as if 4 had been added to it. The files state no unit: hours,
and g/L for glucose, are from the tutorial, and the unit of the other four substances is `""`. The Library's
example draws the run against time.

`loadCoffee()` gives brewed coffee from Ethiopia, Brazil and Vietnam, with the country as the class and
no response:

```js
const coffee = await pw.datasets.loadCoffee();
const chain = await pw.fitSteps([pw.snv(), pw.savgol({ window: 21, polyOrder: 1, derivative: 1 }), pw.pca({ numComponents: 2 })], coffee);
const scores = await chain.transform(coffee);
plot.scatter({ x: scores.X.filter((_, i) => i % 2 === 0), y: scores.X.filter((_, i) => i % 2 === 1), labels: coffee.classes });
```

The three stand apart at once, and that says little about countries: there is one coffee from each, the
Ethiopian and the Brazilian brewed as espresso and the Vietnamese in a moka pot, and the spectra of each stand
together in the file. A model may tell the coffee, the brewing or the order of measuring. Folds in blocks
leave whole countries out, and no cross-validation of these rows tells how another coffee would do; `source.notes` says so too.
The axis is the place in the spectrum, 0 to 1840: the files give no wavenumbers. The files are those of
chemotools again, in `web/data/on-demand/`: they are fetched when a script asks for them, and are not in the
offline copy.

PATworks has six more. None of them is here: most come without the right to pass
them on. `load`
knows each of them all the same, and its refusal says why it is not here, which file of PATworks
it is, how large, and in which folder of which repository (also in
`error.details`, with the file's SHA-256, the credit, the citation and the terms):

| Name | What it is | Why it is not here |
| --- | --- | --- |
| `barley` | near-infrared, 308 spectra with protein, 80 without | no terms for passing it on |
| `corn` | near-infrared, 80 samples on 3 instruments, 4 responses | no terms for passing it on |
| `dorrit` | fluorescence, 23 mixtures x 116 x 18 wavelengths | terms in doubt |
| `glucose` | Raman, 728 spectra of 37 batches | the author's own data, given out with PATworks |
| `straw` | visible and near-infrared, 909 spectra with sugar release, 203 without | no terms for passing it on |
| `tablets` | near-infrared, 655 tablets on 2 instruments | no terms for passing it on |

The code is `STUDY_NOT_HOSTED`; `dorrit` is `MULTIWAY`, as in PATworks, whose
`load` refuses it because it is no table of spectra; another name is
`UNKNOWN_STUDY` and lists these. A name counts in any case ("Tablets"), as in
PATworks. PATworks' `load` does not know coffee and the fermentation runs,
which have functions of their own there: `load("coffee")` is
`UNKNOWN_STUDY` here too, and says which function gives it. The page never fetches a study from
another site. `web/example-studies.js` holds the list and loads with the first
of these names. `node tools/check_example_studies.mjs` compares it with
PATworks' catalogue (`tools/extract_example_studies_fixtures.py`: files, sizes,
SHA-256, sources, citations), tries every name, and finds none of the files in
this repository.

Five of them open from your own copy of PATworks' file, with the rows, roles
and columns that its `load.m` gives them. Attach the file to the script cell:

```js
const d = await pw.datasets.load("tablets", { file: files["tablets.mat"] });
const cal = d.role("calibration");                        // 195 tablets, instrument 1
const second = d.role("test").where("Instrument", 2);     // 460 other tablets, instrument 2
const pairs = d.role("transfer");                         // 40 tablets on both instruments
```

| Name | Rows | Response | Roles | Columns |
| --- | --- | --- | --- | --- |
| `tablets` | 1195 | API, mg | calibration 195, test 2 x 460, transfer 2 x 40 | `SampleID`, `Instrument`, `Weight`, `Hardness` |
| `barley` | 388 | protein, % | calibration 308, unassayed 80 | `SampleID`, `GrowthLocation` |
| `straw` | 1112 | sugar release, g/g | calibration 909, unassayed 203 | `SampleID` |
| `glucose` | 728 | glucose, g/L | calibration; groups: 37 batches (`Batch`) | `SampleID`, `Set`, `NumReferences` |
| `corn` | 240 | moisture, oil, protein, starch | calibration | `SampleID`, `Instrument` |

`d.source` has the citation and, in `notes`, what to beware of:

- **tablets**: the transfer spectra of instrument 1 are calibration spectra once more.
  Use one role at a time, or validate by tablet, with `withGroups("SampleID")` and
  `{ method: "groups" }`. `source.referenceUncertainty` is that of the reference
  values, 1.3 mg.
- **barley, straw**: rows without a reference value have the role `unassayed` and `NaN`
  as their response; a calibration takes `d.role("calibration")`. 10 barley and 3 straw
  samples have two rows: `withGroups("SampleID")` again. One of the straw samples is one
  spectrum stored twice, with two different reference values; as in PATworks both rows stay.
- **glucose**: validate with `{ method: "groups" }`, by batch. `Set` is no batch: every
  batch of set 2 is also in set 1. PATworks' file has 58 of the spectra twice, mostly with
  two different reference values. As in PATworks each is here once, with the mean of
  the two; `source.averagedReferences` lists both and their rows in the file, counted from 1.

- **corn**: the same 80 samples on the instruments m5, mp5 and mp6, one below the
  other, each with the four responses. Take one instrument with
  `d.where("Instrument", "m5")`, or validate by sample with `withGroups("SampleID")`;
  a model of one response takes `d.response("oil")`. The file gives the responses no unit.

Ids are unique here, so a sample with several rows has `Test_1#1` and `Test_1#2`, and in
corn `1 m5`, `1 mp5` and `1 mp6`;
`SampleID` has `Test_1` for both, as in PATworks. Glucose has groups, and all rows of
it and of corn the role calibration, which PATworks leaves out. A CSV file knows no other role
than calibration and test: write one role at a time.

The file has to be PATworks', bit for bit: its SHA-256 is compared, in place of
PATworks' checks of the content. Any other file is `STUDY_FILE`, which says if it is
a file of another study (beer too, which needs none), or the web page about the file. The code was written from
`load.m`; the check runs on small made-up files of the same layouts, and
`node tools/check_own_studies.mjs` compares all rows of the real ones with a
Python version of `load.m` and with what PATworks' tests say of them.

`pw.datasets.loadStudy(name, { file })` gives the arrays of a study in the layout of its
file, as PATworks' `loadStudy` does: beer and iris, which need no file, and from your own copy
every other study that is a `.mat` file. Dorrit, a tensor, opens only there:

```js
const eem = await pw.datasets.loadStudy("dorrit", { file: files["dorrit.mat"] });
const model = await pw.multiwayPCA({ numComponents: 3 }).fit(eem.tensor); // { data, shape: [23, 116, 18] }
```

- The names are PATworks' with a small first letter (`xAxis`, `sampleIds`,
  `transferStandards.primary`), but `X`, `XTest`, `XTest2` and `XUnassayed` stay.
- A row or column is a list, one number a number, and a larger array `{ data, shape }`,
  the last index running fastest. `X`, `y`, `XTest`, `yTest`, `xAxis`, `classValues` and
  `classNames` are `null` in a study that has none.
- `originalRows` counts from 1, as in the file, and so does the axis of iris, whose file
  has 0 to 3: PATworks changes it too.
- Glucose has all 786 stored spectra here, 58 of them twice; `load` gives each once.
- `splitDescription` says which rows are which, in the words of this page; `authors`,
  `citation`, `sourceURL`, `terms` and `sha256` are there as well. PATworks'
  `Provenance` and `SourceFile` are not: the one repeats these, the other is a path.
- PATworks takes a name in lower case only; here any case will do, as in `load`.

`node tools/check_own_studies.mjs` compares every field with what `readMAT` reads in the
file, and with the sizes and values in PATworks' `PublicStudiesTest.m`.

### Granules at two humidities

M. Bjerring's study of 216 vials of granules is not in PATworks either, which reads it from
four files. They are in `Granules.zip`, at [ucphchemometrics.com/granulesnir](https://ucphchemometrics.com/granulesnir/).
Unpack it, attach the four `.mat` files under their own names, and:

```js
const { ambient, controlled } = await pw.datasets.loadBjerringGranules(files);
const both = pw.datasets.stack([ambient, controlled].map((d, k) => new pw.Dataset({ ...d, samples: d.samples.columns, ids: d.ids.map((id) => id + [" ambient", " controlled"][k]) })));
const makes = (data) => data.withSamples([{ name: "Granules", values: data.column("SampleID").values.map((id) => id.replace(/_v\d+$/, "")) }]).withGroups("Granules");
```

- Both are datasets of 216 vials x 1899 wavenumbers with the same ids in the same order:
  `ambient` before, `controlled` after the vials stood at a humidity, which `HumidityCode` has.
  Each spectrum is the mean of a vial's three scans, and `sourceRows` the row of the first
  one in the file, counted from 0. The response is the model substance, % w/w.
  `SampleID` has the vial.
- The second line is for a model of both states. The ids of a dataset are unique, so each row
  gets the name of its state, and `SampleID` keeps the vial (a dataset with other ids has
  its columns only when it is given them, as here). A vial then has two rows: hold them out
  together, by `withGroups("SampleID")` or by make. A validation that parts them warns.
- Roles (144 vials calibration, 72 test) and `HumidityCode` are those of the controlled
  state in both, as in PATworks: the ambient files have neither.
- There are 18 makes of granules, each with 8 vials for calibration and 4 for test. So the
  test says nothing about a new make; `makes(controlled)` or `makes(both)` has them as the
  groups, for validation with `{ method: "groups" }`.
- PATworks' rules are kept: a label of humidity, vial and scan, exactly the scans 0, 1 and 2 with
  one reference value, role and humidity, and the same vials, reference values and
  wavenumbers in both states. A fault is `MISSING_FILE`, `STUDY_FORMAT` or
  `PAIRING_MISMATCH`, names the vial or the scan, and has PATworks' identifier in
  `error.details.id`. Rows and columns that the file leaves out (`include`) are left out.
- There is no hash to compare, since PATworks lists none; `ambient.source.sha256` is that of
  the file of spectra that was read.

`node tools/check_example_studies.mjs` runs PATworks' `GranuleViewsTest.m` and every
refusal on made-up files. `node tools/check_own_studies.mjs`, given the folder of
the real ones, compares the vials with a Python version of `loadBjerringGranules.m`.

## MATLAB files

`pw.datasets.readMAT(file)` gives the variables of a `.mat` file, by name, as plain
data; `file` is its bytes or `{ name, bytes }`:

```js
const { X, wavelengths, ids } = await pw.datasets.readMAT(files["mydata.mat"]);
print(X.shape); // [60, 926]: X.data has row after row
```

| In MATLAB | Here |
| --- | --- |
| numbers of any class, logical | `{ data, shape }`, also for one number: `data` is a `Float64Array`, the last index running fastest (MATLAB's order is the reverse); logical ones have `logical: true` |
| `'text'` (char) | a text; several rows are a list of texts, each with its blanks at the end; where a file has the size and no letters, blanks |
| cell | `{ cells, shape }`, in the same order |
| struct | an object; an array of them is `{ items, shape }`; where a file has several fields `a`, they are `a`, `_1_a`, `_2_a` |
| `"text"` (string) | a text; several are `{ data: [texts], shape }`, row by row; a missing one is `null` |
| object of the old kind, such as PLS_Toolbox's `dataset` | `{ class, fields }`: its data, nothing of it is run |
| table, datetime, categorical, function handle, sparse, complex, 64-bit integers that a number here cannot hold | `{ unsupported: "table" }` and so on, so that the rest of the file opens |

MathWorks' description of the format does not say how strings are kept. They are looked up
as MATLAB is seen to write them today, in the part of the file for objects; a string
kept in another way is `{ unsupported: "string" }`.

Files of versions 6 and 7 are read, packed or not. `MAT_UNSUPPORTED` refuses version 7.3
(HDF5), version 4 and files with their bytes in reverse, and says how to save
them again; `INVALID_MAT` is for a file that is damaged, cut short or none; `TOO_LARGE`
is above 64 MB, or 256 MB when unpacked (counted over the whole file,
and as what its values take here, before room is made for them). A
file does not say how many variables it has, so one that is cut exactly between two of
them opens with those before. `web/mat.js` is loaded with the first file.

PATworks has no function of this kind (MATLAB's `load` reads these files), so
the reference is an independent one: `node tools/check_mat.mjs` compares every value of
files that SciPy's `savemat` wrote, or that were put together byte by byte from
MathWorks' description of the format (`tools/make_mat_fixtures.py`; made-up numbers), with
what SciPy's `loadmat` reads in them, and the two synthetic `dataset` objects of
PATworks' tests with the numbers of `GranuleViewsTest.m`. SciPy does not read strings:
those are in files that the package [mat-io](https://github.com/foreverallama/matio) 1.0.2
wrote, and are compared with what it reads. The check then cuts each file at every byte,
changes bytes in 9000 copies, and tries files made to do harm and every limit. None of
these files was written by MATLAB itself. By their headers four of the eight files of
PATworks' studies were (barley, glucose, straw, tablets; SciPy wrote the others), and those may
not be added here. `node tools/check_own_studies.mjs` reads all eight from a copy of
PATworks, in the job of the glucose study, which holds up no publication: 346 arrays and
texts are compared with SciPy, and 18 string arrays with a second reading in Python
(`tools/make_own_studies_reference.py`). mat-io, run by hand when this was built, reads
the same 18. The 111 files that SciPy's own tests come with, many of them, by their names,
from MATLAB 6.5 to 7.4, were read by hand too: 59 give the same values as in SciPy, 14 hold
only what is not read here (sparse, complex, function handles), and the others are of a
version or byte order that is refused here, damaged, or hold strings.

## Batches: grouped validation and scoring

In process data the independent unit is usually the batch or run, not the
spectrum: spectra of one batch share its material, time and reference
method. A CSV column named `group`, `batch`, `run` or `lot` becomes the
dataset's groups (`dataset.groups`, `dataset.groupNames()`), and:

- `pw.crossValidate(template, data, { method: "groups" })` holds out one
  group at a time (folds in `groupNames()` order, in `foldNames`). Its
  `warnings` say when a row-wise split of grouped data puts rows of one group
  in several folds (optimistic for new batches), and when group names differ
  only in case or leading zeros (`B1` and `b1`, `B2` and `B02`): perhaps one
  batch written two ways. Group names are compared after Unicode
  normalisation; a file with more than one group-like column needs
  `fromCSV(text, { group: "batch" })`, and a group-named column is never
  taken as the response unless `{ response: "run" }` says so;
- `pw.evaluate(data, predictions, { by: "group" })` adds `byGroup` (n and
  every metric of each group: RMSE, bias, MSE, MAE, R², SEP, slope, Syx, RPD) and
  `rmseByGroup` with three summaries that can rank models differently:
  `pooled` (every spectrum weighs the same), `equalGroup` (the square root of
  the mean of the groups' mean squared errors) and `meanGroup` (the mean of
  the groups' RMSEs). With `weights`, each group is weighted within itself
  and a group whose weights are all 0 is left out of the summaries.

Checked against the handoff: the hand example of Appendix A1.5 (pooled √3,
equal-batch √2, mean batch RMSE 1, and duplicating a batch moves the pooled
score only), and the glucose study of A3 through the API (each of its five
sets held out, 12 LV): pooled RMSE prefers raw spectra (2.9655 against 2.9954)
while both set-weighted summaries prefer SNV (`tools/check_glucose.mjs`).

```js
const data = pw.datasets.fromCSV(files["runs.csv"]);            // with a "run" column
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 8 })), data, { method: "groups" });
const scored = await pw.evaluate(data, cv.predictions, { by: "group" });
console.table(scored.byGroup);
console.log(scored.rmseByGroup);
```

## Validation statistics: metrics and regressionStatistics

`pw.evaluate(data, predictions)` scores a response with every regression
metric of PATworks' `metrics.evaluate`, by the same formulas (several: each by
itself, and their mean, see [Several responses](#several-responses)): `rmse`, `mse`,
`mae`, `bias`, `r2`, `sep`, `slope`, `syx`, `rpd` and `rpdsep`, with
`referenceSD`. `{ weights }` (one
nonnegative weight per prediction, in `predictions.ids` order: PATworks'
`SampleWeights`) weights every metric, the bias and each row's share of the
squared error, and adds `totalWeight` and `positiveWeightCount`; rows of
weight 0 take no part (`sampleWeights` is accepted too; other option keys
are ignored, as before). A missing or infinite reference or prediction is
not refused, as before these metrics: the metrics come out NaN (or
infinite), every row is listed, and a group without such values keeps its
own metrics. PATworks' `evaluate` refuses them, and so does `evaluate` with
weights (`NON_FINITE`, naming the rows). `pw.metricDefinition(name)` gives
a metric's canonical name, task and direction (`"none"` for the slope,
whose target is 1). `pw.evaluateMetric(name, reference, predicted,
{ weights, vectorAsSamples })` computes one metric for arrays, one value
per response (`perOutput`) and their mean (`value`).

**RPD** is the sample SD of the references (n − 1) over the error of the
same rows: over the RMSE (`rpd`, SD/RMSE, bias included) or over the SEP
(`rpdsep`, SD/SEP). `pw.rpd(reference, predicted, { denominator: "rmse" |
"sep", weights })` gives it with its two terms (`referenceSD`,
`predictionError`). The rows decide the name: calibration fits give RPDC,
out-of-fold predictions RPDCV, an external test RPDP; `"rpdc"`, `"rpdcv"`
and `"rpdp"` are accepted as names of `"rpd"` and do not choose the rows. It
is infinite for a zero error, 0 for a constant reference predicted with
errors, and NaN for fewer than two rows or a constant reference predicted
exactly. RPD² = n/(n − 1)/(1 − R²), so RPD ranks models of one data set as
R² does, and it grows with the range of the references: compare it only
between models scored on the same rows. As a `scoring` it is maximized; an
infinite value cannot be ranked and is refused with PATworks' message
(`patworks:modelSelection:InvalidScore`: score with "rmse").

**Units and offsets.** All these values come from one kernel, PATworks'
`agreementMoments` (Rust: `agreement`). It multiplies references,
predictions and errors by powers of two (exact) before squaring, measures
deviations from the first value, and fits the line of predicted on
reference through the errors or through the predictions, whichever loses
fewer digits. So a metric is the same in any units (squares used to vanish
or overflow beyond about 10^±154) and with any common offset (at 10¹² with
data of order 1, Syx used to be off by about 10⁻⁶, at 10¹⁵ by 5 %).

`pw.regressionStatistics(reference, predicted, options)` ports
`metrics.regressionStatistics`, the full validation table: per response and
cohort (`cohorts`), per batch (`batches`, with `numBatches`), RMSE, MAE,
bias, SEP, Syx, R², slope, intercept and RPD (SD/RMSE; `referenceSD` is
the SD), with the count of complete pairs (`n`) and of pairs skipped for a missing value (`missingPairs`, NaN or null
in either value). With `numBootstraps` it resamples whole batches within each
cohort for percentile intervals (`confidence`, `seed`), drawn from MATLAB's
`mt19937ar` stream, so a seed gives PATworks' intervals. Every replicate
is kept to take the percentiles (as PATworks does), so replicates ×
responses × 9 metrics may not exceed 2²⁴ values (128 MiB: 1.86 million
replicates of one response); a larger request is refused at once
(`INVALID_OPTION`) instead of exhausting the browser's memory. With `specimenIds`
it adds the statistics of the equally weighted specimen means and the pooled
within-specimen SD (`repeatability`, split by `conditions` and batch);
`scanIds` must be unique within a cohort. Labels are strings, true/false
or numbers, which are named as MATLAB's `string` writes them (1/3 is
`"0.33333"`), so numbers that it writes alike, such as 1.00001 and
1.00002, are refused as indistinguishable, as in PATworks. Inputs are numbers (one response),
rows of numbers (several), `{ values, rows, cols }`, a dataset (its
reference values) or predictions; option names follow PATworks in any case.

```js
const scored = await pw.evaluate(test, predictions, { weights });   // weights: one per prediction
scored.sep; scored.slope; scored.syx;
// data with a batch/run column; cv from pw.crossValidate(template, data, { method: "groups" })
const stats = await pw.regressionStatistics(data, cv.predictions, { batches: data.groups, numBootstraps: 999, seed: 1 });
console.table(stats.summary);      // also byBatch, intervals, residuals
```

PATworks' conventions, kept: the error, the bias and the residuals are
prediction minus reference; SEP is the standard deviation of the errors
about their mean (n − 1, so RMSE² = bias² + (n − 1)/n · SEP²; with weights
the effective sample size 1/Σw̃ᵢ² of the normalised weights replaces n);
the slope and intercept are of predicted on reference (`ŷ = a + b·y`, not
the reverse) and Syx is the SD about that line (n − 2); R² is 1 − SSE/SST,
not the squared correlation. Fewer than two pairs give NaN SEP, slope and
R², fewer than three NaN Syx. A constant reference gives NaN slope and Syx;
its R² is 1 for exact predictions and 0 otherwise in `evaluate`, but NaN in
`regressionStatistics` (PATworks differs between the two). With several
responses `evaluate`'s value is the mean of the per-response values.

Checked against two references: every numeric case of PATworks' tests of
these functions (`RegressionStatisticsTest`, `SpecimenRegressionTest`,
`SepSyxSlopeReportingTest`, `MetricsTest`, `MetricScaleStabilityTest`,
`NumericalSentinelTest`, `RPDTest`, `RPDStagesTest`: 22
`regressionStatistics`, 32 metric, 54 unit and offset, 18 RPD and 9
definition cases, with their tolerances and error identifiers,
including the two whose expectation is a hand resampling of the MATLAB
stream), and an independent recomputation with scikit-learn, SciPy, NumPy
and pandas (weights, groups, NaN pairs, n = 1 and 2, constant references,
specimens, bootstrap intervals): metrics agree to 6·10⁻¹⁶ and the tables,
intervals included, to 1.5·10⁻¹⁴ relative, natively and in WebAssembly.
At extreme units, offsets and biases the reference is rational arithmetic
on the stored numbers (Python's `fractions`; 30 cases, confirmed by a
long-double NumPy evaluation): the kernel agrees to 10⁻¹⁵ of each
statistic's largest term. `tools/check_metrics.mjs` (136 checks) runs these
cases through the API, with `screenPLS`, RPD scoring and
`summarizeWorkflow`. The bootstrap takes about 10–20 % longer than with the
former formulas and eight metrics (20,000 replicates of 200 rows: 95 ms
against 81 ms, the best of 40 runs on a busy 4-core machine);
cross-validation and the searches take the same time.

## Model selection: grids, nested validation and permutation tests

PATworks' model-selection workflows, with its option names in camelCase and
results as plain objects (rows for tables, arrays for plots):

```js
// Every combination, the first key varying fastest (parameterGrid).
const grid = pw.parameterGrid({ window: [7, 11, 15], components: [2, 3, 4, 5, 6] });
const factory = (p) => pw.pipeline(pw.snv(), pw.savgol({ window: p.window, polyOrder: 2, derivative: 1 }), pw.pls({ components: p.components }));
const search = await pw.gridSearch(factory, grid, cal, { method: "venetian", folds: 5 });
console.table(search.results);   // candidate, parameters, score, meanScore, pooledScore, foldScores, rank, status
search.bestParameters;           // { window: 15, components: 4 }; bestEstimator is it refitted on all rows

// Classifiers, by the share of right labels (or scoring: "mcc", "balancedAccuracy").
const kinds = pw.datasets.withClasses(cal, Array.from(cal.y, (v) => (v < 11.5 ? "low" : "high")), { name: "Extract" });
const vote = await pw.gridSearch(({ k }) => pw.pipeline(pw.snv(), pw.knn({ neighbors: k })), { k: [1, 3, 5] }, kinds, { method: "venetian", folds: 5 });
vote.bestScore; vote.bestCV.predictions.labels;

// On any design: here 5 folds, drawn 5 times. Every held-out appearance of a row counts in the score.
const design = await pw.makeSplits(cal, { method: "kfold", numFolds: 5, numRepeats: 5 });
const steady = await pw.gridSearch(factory, grid, cal, { splits: design });
steady.bestCV.splitPredictions;  // the held-out predictions of each of the 25 splits

// The whole search again inside every outer training set: an honest error.
const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(factory, grid, train, inner), cal, { method: "venetian", folds: 4 });
nested.score; nested.outerFolds.map((f) => f.bestParameters);
await pw.nestedValidate((train, inner) => pw.gridSearch(factory, grid, train, inner), cal, { splits: design });   // or on any design; classifiers too

// Does the model beat chance? Responses shuffled 199 times, every fold refitted.
const perm = await pw.permutationTest(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), cal, { cv: { method: "venetian", folds: 5 } });
perm.pValue; perm.observedStatistic; perm.nullStatistics;
const right = await pw.permutationTest(pw.pipeline(pw.snv(), pw.plsda({ components: 3 })), kinds, { cv: { method: "venetian", folds: 5 } }); // of classes

// Do two models predict the same test rows equally well? (paired sign flips)
const pls2 = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(cal);
const pls4 = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const r = await pw.randomizationTest(test, await pls2.predict(test), await pls4.predict(test));
r.pValue; r.difference; r.scoreA; r.scoreB;

// Savitzky-Golay steps for every window and derivative, duplicates dropped.
const steps = pw.stepGrid(pw.savgol, { window: [7, 11, 15], polyOrder: 2, derivative: [1, 2] });
```

- `parameterGrid(grid)` ports `modelSelection.parameterGrid`; `stepGrid(factory,
  grid)` ports `stepGrid`: combinations with `derivative > polyOrder` and
  those the step refuses are dropped silently, and so is a Savitzky-Golay
  step whose filter equals the one of `polyOrder - 1` in the grid; `filter:
  (settings) => boolean` keeps a combination.
- `gridSearch(factory, candidates, dataset, options)` ports
  `modelSelection.gridSearch`: every candidate is cross-validated on the same
  folds (crossValidate's `method`, `folds`, `blockSize`, `seed`), scored by
  `scoring` ("auto" is the pooled RMSE; a metric name; or `(truth,
  predictions[, weights]) => number` with an explicit `direction`),
  `aggregation` ("pooled" or "mean-fold") and `weights`, ranked (ties keep
  the earlier candidate; of labels, scores that differ by rounding alone are
  ties) and the best refitted on all rows (`refit`), also on those that no
  split lists: where they cannot be fitted, the error names the refit.
  In place of the folds `splits` takes a makeSplits result or a list of
  `{ trainIndices, testIndices }`: repeats, hold-outs, time windows, rows
  that are never held out or several times. The pooled score is that of every
  held-out appearance, one split after the other, the mean that of the splits.
  Such a result has `method: "splits"`, `numSplits`, `splits`, `testCounts`,
  `isPartition` and no `foldIds`, and `bestCV` has `splitPredictions`,
  `pooledPredictions` and `pooledSampleIndices` beside the splits and counts;
  its `predictions` are null unless every row is held out once. A design that says no more than fold ids
  runs as these, with the same digits. The rows of a list are taken in its
  order. With both, or a split option beside `splits`, it is refused
  (`AmbiguousSplits`). `groups` (labels, the name of a column, or `true` for
  the dataset's groups) draws no folds: it refuses folds and splits that put a
  group on both sides (`GROUP_LEAKAGE`), where without it a warning says so.
  A
  failing candidate (its factory throws, its step options are refused, or
  its cross-validation fails) is recorded (`status`, `errorCode`,
  `errorMessage`) unless `errorAction: "error"`; all failing is
  `NO_SUCCESSFUL_CANDIDATES`. The factory gets a copy of its settings, and
  `results[].parameters` keep a frozen one.
  Classification pipelines (`plsda()`, `simca()`, `knn()`,
  `discriminantAnalysis()`, `svmda()` and those of later families) are
  candidates too: refitted in every fold, their labels scored against the
  dataset's classes. "auto" is then the accuracy, as in PATworks, also of a
  `plsda()`, for which `crossValidate` takes the balanced accuracy; "mcc",
  "balancedAccuracy" or a function of labels can be asked for. No reference
  value is read. `bestCV.predictions` are labels, `bestCV.metrics` the three
  measures. Classifiers and regressions in one grid are refused before
  anything is fitted unless a metric is named (`MIXED_SCORING`; PATworks
  refuses it after the fits, if some of both passed). For the number of
  components of one `plsda()`, `plsdaPathSearch` fits once for all.
  Candidates sharing their leading row-wise steps (SNV, derivatives,
  selectors) compute them once, and candidates differing only in the
  component count share one fit per fold, as `plsPathSearch` does: 15
  candidates of the example above are 3 cross-validations. Everything that
  learns from the data is fitted in each training fold. Templates with
  selector steps (`foldPLSSelector`, `intervalPLSSelector`, `carsSelector`,
  `mcuveSelector`, `spaSelector`, `covSelSelector`, `recursivePLSSelector`)
  run crossValidate's chain
  cross-validation, one per candidate, which refits the selectors on every
  training fold (with the dataset's groups for a `groupField`), so a grid
  can tune CARS's `stopIteration` or SPA's `numVariables` and
  `startIndex` or CovSel's `topK` (also through `randomSearch`), as
  PATworks does with gridSearch; nestedValidate and permutationTest take
  such templates too. More than 1000
  candidates are refused (`GRID_TOO_LARGE`, `pw.MAX_GRID_CANDIDATES`), as
  are grids of more combinations in `parameterGrid` and `stepGrid`.
- `nestedValidate(search, dataset, options)` ports
  `modelSelection.nestedValidate`: the outer folds come from the split
  options; `search(train, inner, context)` gets the outer training rows only
  (a dataset), the inner fold options (`inner`, default `"kfold"` with
  `min(numInnerFolds, rows)` folds and seed `innerSeed + k`, 2300 by default)
  and `{ fold, trainIds, seed, weights }`, and returns an object whose
  `bestEstimator` is fitted (gridSearch with refit). The outer test rows are
  predicted by that estimator and scored by `scoring` ("auto": the search's
  metric) with `aggregation`. A dataset with groups must keep them together
  at both levels (`NESTED_GROUP_LEAKAGE`). Inside, every method but `"time"`
  deals whole groups, in at most as many folds as there are where `inner.folds` is
  left out, as PATworks does
  (until wave 12 `inner: { method: "kfold" }`, `"venetian"`, `"contiguous"` and
  `"loo"` dealt rows and were then refused); without `inner` one group is held
  out at a time, where PATworks draws `numInnerFolds` folds of groups. `splits` in place of the outer
  folds takes any design, as in `gridSearch`: the pooled score is that of
  every held-out appearance, and the result has `splitPredictions`,
  `pooledPredictions`, `pooledSampleIndices`, `splits`, `testCounts` and
  `isPartition`, with `predictions` null unless every row is held out once.
  A search may choose classification pipelines: their labels are held against
  the dataset's classes, "auto" is the search's metric, else the accuracy,
  `metrics` has the pooled accuracy, balanced accuracy and MCC, and no
  reference value is read. `model` or `components` is there where every outer
  fold chose the same. A search that chooses a classifier in one outer fold
  and a regression in another is refused (`NESTED_SEARCH_RESULT`): their
  predictions have no score together.
- `permutationTest(workflow, dataset, options)` ports
  `modelSelection.permutationTest`: a pipeline template is cross-validated
  with `cv` (folds or `splits`, `groups`, `scoring`, `aggregation`,
  `weights`), or a function
  `(dataset) => number | { score, scoring }` does everything that learns
  itself (a crossValidate or nestedValidate result can be returned as it is;
  one of crossValidate without `scoring` is read as its pooled RMSE, as PATworks'
  `Score` is by default; a gridSearch
  result has `bestScore`, not `score`, so return `{ score: search.bestScore,
  scoring: search.scoring }`, as PATworks reads only `Score`; fitted
  pipelines of a returned result are disposed once its score is read, so
  memory stays flat over the shuffles). Of a classification pipeline the
  classes are shuffled, and its statistic is `crossValidate`'s score of it
  ("auto": the balanced accuracy of `plsda()`, else the accuracy). A function
  gets the reference values shuffled, or the classes where no row has a
  reference value; where its result for the real data names a classification
  metric and the data have classes, these move with the values, in the same
  orders. `shuffle: "y"` or `"classes"` asks for one of them alone. Before
  this, such a function saw the same classes in every shuffle and got p = 1.
  When no shuffle changed the statistic, `warnings` says so: that can be
  right, as with a classifier that names the largest class for every sample.
  The responses are shuffled `numPermutations`
  times (199; at most 100000, `pw.MAX_PERMUTATIONS`, which also bounds
  supplied orders) on MATLAB's `mt19937ar` stream from `seed` (2300),
  within `exchangeabilityBlocks` and moving whole `groups` (`true`: the
  dataset's); `permutations` gives the row orders instead. `pValue` is `(1 +
  extremeCount) / (1 + numPermutations)`; a shuffle with the same score counts,
  and of labels scores that differ by rounding alone (up to 1e-12) are the same,
  as a balanced accuracy has another last digit for each class that a miss is
  in. PATworks compares the digits, so its p can be lower there. `direction` follows the returned
  metric; a scoring function (reported as `"custom"`) names none, so
  `direction` must be given. With a template, each fold's preprocessing is
  computed once, so a shuffle costs the model fits, unless the template
  holds a selector step that reads the response (`foldPLSSelector`,
  `intervalPLSSelector`, `covSelSelector`, `recursivePLSSelector`): then
  every shuffle refits the whole chain in every training fold on the
  shuffled responses, as `crossValidate` does; a classifier, an ensemble, a
  model of another family and several responses are refitted so too, with
  their preprocessing. Its cross-validation's
  `warnings` are returned.
- `randomizationTest(reference, predictionsA, predictionsB, options)` ports
  `metrics.randomizationTest` (van der Voet 1994): `loss`
  ("squared", "absolute"), `tail` ("both", "left", "right"), `groups`
  (replicates flip together), every sign pattern when there are few units
  (`exact`), otherwise `numPermutations` (1999) random patterns on MATLAB's
  stream from `seed`. The errors may be in any unit (1e-200 to 1e200).
  Several responses are tested one by one under the same patterns
  (`perResponse`).

Long runs take `onProgress({ stage, done, total })`, called after each
cross-validation, outer fold or shuffle (and awaited); in the page the API
runs in the script cell's worker, so the page stays responsive.

Checked against two references: every runnable case of PATworks' tests of
these functions (`RandomizationTestTest`, `PermutationExpansionTest`,
`PipelineSearchTest`, `ChemometricCVTest`, `PipelineScreeningTest`,
`NestedSelectionExpansionTest`: 19 randomizationTest, 16 permutationTest,
10 gridSearch, 3 parameterGrid, 8 stepGrid and 7 nestedValidate cases, with
their tolerances and error identifiers), and an independent recomputation with NumPy, SciPy and ikpls
on beer (`tools/make_workflow_reference.py`: three grids with eight scorings
and weights, SNV, MSC, Savitzky-Golay, PLS, PCR and MLR; two nested
validations; three permutation tests with exchangeability blocks and
groups, row orders from NumPy's `RandomState`, which is MATLAB's
`mt19937ar`; five randomization tests, exact and random): every row order,
rank, choice and p-value equal, predictions to 5·10⁻¹⁴ % Plato and scores to
2·10⁻¹³ relative, natively and in WebAssembly (`tools/check_workflows.mjs`,
`tests/workflows_reference.rs`). The best candidate of a grid gives exactly
`pw.crossValidate`'s predictions of its pipeline.

The splits are checked by `tools/check_searches.mjs`: 8 candidates on four
designs (5 x 5 folds, 3 hold-outs, 4 time windows, 3 overlapping lists) against
PLS1 written from its formulas in NumPy (scores to 1e-11) and against
scikit-learn's `GridSearchCV` with the same lists (the mean over the splits,
and the choice), by `gridSearch` and by `plsPathSearch`, whose `scoreTolerance`
is counted by hand on them; the designs of `PipelineSearchTest`,
`PLSPathSearchTest` and `ChemometricCVTest`;
one candidate against `crossValidate({ splits })` for every way a search
cross-validates (the engine's loop or a refit of every split: within 1e-12);
each repeat against that repeat alone, to the bit; and that no row reaches a
split whose lists do not have it. `crossValidate` of classifiers on the same
designs gives the labels of scikit-learn's k-NN, of a linear discriminant
analysis written in NumPy and of PLS-DA on scikit-learn's `PLSRegression`, with
scikit-learn's accuracy, balanced accuracy and MCC; and for seven pipelines
(`simca()` and `svmda()` too) those of fits by hand on each split.
`nestedValidate` around a search over four settings of PLS1 and of each of
these three classifiers chooses in every split of the four designs what
`GridSearchCV` chooses on the same inner folds, with its predictions (PLS1
1e-11) and scores; around one setting it is `crossValidate` of it, to the bit;
and it keeps the outer designs of `NestedSelectionExpansionTest` and
`ParallelNestedValidationTest`. With windows in time at both levels, on rows
that stand in another order, it chooses and scores as `GridSearchCV` in the
same windows; no row measured later changes what came before; and it gives the
inner windows of `ChemometricCVTest` and `Release013SelectionTest`.
`gridSearch` of k-NN, discriminant analysis and PLS-DA with four settings each
gives the accuracies and balanced accuracies of `GridSearchCV` on these lists
(1e-12) and its choice, MCC of PLS-DA on iris those of scikit-learn, and one
candidate `crossValidate` of it for the seven pipelines, on lists and folds.
`permutationTest` with six given orders gives the statistics computed in
Python on the repeated folds and the time windows (PLS1 1e-11, the three
classifiers 1e-12), and for every pipeline those of `crossValidate` on data
reordered by hand. `tests/searches.rs` holds folds given as
splits to the bits of the fold ids. The same script holds 49 results of all
searches with folds, bit for bit, as they were before.
On beer (40 x 926) 50 candidates take 0.1 s on 5 folds and 0.3 s on 5 x 5.
199 shuffles of a classifier on 5 folds take 1 to 4 s there, but 220 s with
`discriminantAnalysis()`, which solves a system as large as the number of
variables for every fit: put `pca()` before it.

### In the page: Model checks

The *Model checks* card (below the plots, closed until tapped; its module
loads then) runs three of these tools on the model on screen, without
writing code:

- **Permutation test** (99, 199 or 999 shuffles, seed 2300 fixed): the
  reference values are shuffled among the calibration rows and the model is
  cross-validated again with the page's folds, preprocessing and excluded
  variables. With *Lowest RMSECV* the page chose the number of latent
  variables, so every shuffle chooses it again by the same rule: the
  workflow is `pw.gridSearch` over 1 to the page's largest count (ties to
  fewer), scored by its lowest RMSECV, and the real responses' statistic is
  the page's RMSECV. Keeping the chosen count fixed in the shuffles instead
  makes p far too small (see below). With a count set by hand the same
  choice is offered as a box, off by default (*off*: the shuffles use that
  count, which tests that one model, `pw.permutationTest` of the page's
  template; *on*, recommended if the count was picked from the RMSECV
  curve: the shuffles choose again). Choosing again costs about 2–3 times
  the fixed count on beer. The card shows the shuffled statistics as a
  histogram with the real one marked, p = (1 + shuffles at least as good) /
  (1 + shuffles), and one sentence reading it. Rows are shuffled one by one;
  in a study with groups (a batch column) of equal size, whole groups are
  shuffled (`groups: true`), so replicates stay together, but only from 7
  groups on: k groups have only k! orders, so a test that keeps them
  together cannot give p below about 1/k! (2 groups: 1/2; 6 groups: 1/720),
  and 7! = 5040 is the first that resolves 1/1000. With fewer groups, or
  groups of different sizes (which cannot be exchanged whole), rows are
  shuffled one by one and the card says why and that replicates within a
  group make p optimistic.
- **Interval PLS** (5, 10 or 20 intervals of the window; best single interval,
  or forward combination of up to 3): `pw.intervalPLSSearch` /
  `pw.multiIntervalPLSSearch` with the page's preprocessing (applied to the
  whole window inside every training fold, before an interval is cut), the
  excluded variables as `excludedFeatures`, 1 to the page's largest count
  of latent variables, and the page's folds. Bars over the axis show each
  interval's lowest RMSECV (its count above the bar), the chosen intervals
  highlighted, the whole window's RMSECV dashed, with a table of every
  interval. *Use this window* sets the window as typing it would (the model,
  tiles, recipe, code and logs follow); the button names the window the
  page will set (a window of fewer than 10 variables is widened about its
  centre, as everywhere on the page) and is off when that window is already
  in use. The refitted model preprocesses that window alone, so its RMSECV
  differs from the bar's. When forward combination chooses intervals that
  are not adjacent, the page's window (one range) is offered as the hull
  (every variable between them too) or as the best single interval, each
  labelled. Interval PLS is PLS by definition: when the page's model is
  PCR, the bars are PLS models and the dashed line is the page's PCR model,
  and the card says so.
- **Compare preprocessing and models**: the leaderboard of PATworks' Compare
  window; see [the next section](#in-the-page-compare-rpd-and-the-van-der-voet-rule).

Every number is a cross-validation statistic of the **calibration rows
only** (without the excluded ones) and says so: the page posts those rows,
and no other, to the card's worker (`model-checks-worker.js`), so the checks
read no test reference and run in blind mode without logging anything.
They run one at a time in that worker, which keeps the page usable; the
start and end of a run are announced, the running count and the time left
are shown, and *Stop* ends a run (the worker is terminated, as it is when
another study is opened; a worker that fails is replaced on the next run).
A result stays tied to the model it was run on and keeps only what it
shows: when a setting it depends on changes it is marked stale, and what it
offers to apply is disabled until it is run again, and also while the page
is still refitting newer settings. For a study with batches the checks use
the page's folds and unit (see [Batches](#in-the-page-batches)); where the
folds split batches, the library's warning is shown in the page's terms.
Under each check,
*Code* shows the `pw.*` calls that reproduce the result shown (with *Copy
code*; the model step is the page's, `pw.pls` or `pw.pcr`); they read the study and the calibration rows as the code panel's
script does.

On beer (40 calibration rows, SNV, 400–2250 nm, 4 LV set by hand, five
venetian folds) the permutation test gives RMSECV 1.1864142820 against
shuffled RMSECVs of 2.27–4.70 % Plato, p = 1/200 = 0.005; 199 shuffles take
about 0.5 s in the worker in headless Chromium (999 about 2.5 s), and about
1.2 s when the count is chosen again. Ten intervals put the best at
1144–1328 nm (6 LV, RMSECV 0.157 % Plato). A shuffle costs one cross-validation
(one search over the counts when choosing again): at the glucose study's
shape (786 × 2729) about 0.25 s under Node with a fixed count, so 199
shuffles take close to a minute there.

Why choose again: with pure-noise responses on beer's 40 calibration
spectra (SNV, five venetian folds, 99 shuffles, 1200 simulated response
sets), a test that keeps the count chosen as the lowest RMSECV of 1–10 LV
fixed in the shuffles gave p ≤ 0.05 in 14.4 % of the sets and p ≤ 0.10 in
27.0 %; choosing the count again in every shuffle gave 4.9 % and 9.9 %, the
nominal rates.

`tools/check_page.mjs` checks the card against the same API calls made in
the page (p-values with and without choosing again and with whole groups,
every shuffled RMSECV, every interval's scores, the forward choice, the
whole leaderboard), with excluded rows and variables, with 8 and 2 groups, in blind
mode, Stop, a worker that cannot load, a study opened during a run, the
stale and pending marking (also after a fit that fails), the window buttons' labels, and that *Use this window* and
*Use candidate* give the model and tiles the card promised.

<!-- ---- wave 9: compare -->
### In the page: Batches

A file with a column headed `batch`, `lot`, `run` or `group` opens with the
*Batches* controls. Where the reader cannot tell which column holds the
batches (several such columns, or a `BatchID` beside the reference values),
the page asks what the columns are (*Files with several columns*). Beer has none of
this. An opened file without batches has the same numbers and saved file as
before, and one button, *Set batches…*.

**Where the batches come from.** Besides a column of the file, the list under
*Batches* takes them from

- *Column of the file*: a column that was read as sample information (*Files with
  several columns*). Every sample needs an entry; those without one are named.
  Numbers are labels as they are written, so lots `1.1` and `1.10` are two.
- *Table of ids and batches*: a CSV file with an id column (headed as in a
  reference table) and a batch column. Every calibration and test sample must
  be in it once; samples that are not are listed (up to 20), rows of the table
  for no sample here are ignored and counted. With several batch columns the
  page asks; two with the same name are refused.
- *Pattern in the sample ids*: `{batch}` marks the batch (letters, digits and
  full stops, so it stops at a separator), `*` any text, `#` digits, anything
  else itself: `{batch}-*`, `Run#_{batch}_*`. At most three wildcards, and the
  whole id must match. An id that can be read in two ways with different
  batches is refused. The page suggests a pattern where one fits every id. It is
  not a regular expression: its work grows with the length of the id, whatever
  is typed.
- *Runs of rows*: `12` for every 12 rows of the file, or the lengths of all
  runs, `12, 12, 9`, which must add up to the rows of the file. Calibration and
  test rows are counted together, so a run may cross them. It is only correct
  when the rows are in measurement order, and is offered for CSV files only:
  instrument files are stacked by name.

The page first shows what it would use: how many batches, the smallest and
the largest, the first six, and what does not fit. Nothing is used before *Use
these batches*. They are then kept whole and scored as below, with the same
numbers as a column with those batches. They take the place of the file's own
column, which still counts for the rule on batches on both sides. They last as
long as the page or a saved analysis, which holds them by sample id and needs
no table to open; the file itself opens with its own column again, or without
batches. *No batches* in a file that has no column takes the given ones away and
gives the design by row back.

**Design.** *Keep batches whole* is on: a batch is either in training or held
out, never both. The four designs then work on batches: one batch at a time
(the default up to 20 batches), every k-th batch (the default beyond),
neighbouring batches, and shuffled batches with folds of similar size. They
are those of `pw.makeSplits` with `groups: true`; there are at most as many
folds as batches. Training without a large batch leaves few rows, which can
limit the number of components: the tile then names the batch.

**A batch on both sides.** A split that puts rows of one batch in both
training and test gives an error that is too low for a new batch. The page
refuses it until a reason is typed. The reason is kept with that design: it is
in the saved file, the recipe, the code and the model statistics, and the tile
says "batches split across folds". Another design asks again. The browser keeps
the reason beside the file's logs, so a study that opens with that design again
shows the typed reason; one that was not kept is asked for again, for the design
that the controls and the message then name. A design by row that was used with
batches given in the page is not one for the file's own column: where it divides
the column's batches, the file opens with those kept whole, and says so; where it
does not (one batch only, a batch per row), it opens as it was. (For a locked
study the blind mode box says it.) A typed reason
also goes along when another split is applied or the file's roles restored. An
old file or study opens with its design by row and the page's own label for it;
that label is not a reason, so other rows chosen under that design are refused
until batches are kept whole or a reason is typed, and it never replaces a
reason typed for the same design. *No batches* sets the column aside, but the
column still counts for this rule. A study with only one batch cannot hold one
out; it is fitted by rows and labelled "one batch only: not an error for new
batches".

Test rows of a batch that is also in calibration keep their RMSEP, labelled,
for example "3 of 5 test batches are also in calibration: not an error for new
batches". A split chosen in the page that shares batches needs a reason too.
The page's methods choose single rows; whole test batches are set with a role
column in the file.

**Errors.** RMSEC, RMSECV and RMSEP are shown with *every batch equal* (the
root of the mean of the batches' mean squared errors), beside *every row
equal* and the *mean of batch errors*. The unit chosen decides the number of
components, so changing it can change the model. With beer and made-up
batches of 2, 3, 5, 10 and 20 rows (SNV, one batch at a time), every batch
equal chooses 8 LV (RMSECV 1.079), every row equal 9 (1.117) and the mean of
batch errors 9 (0.968). R², bias, SEP and RPD always give every row the same
weight and say so. PLS-DA is scored by row; when only the held-out batches
have a class, the page names the batch and the class.

**The map.** *Batches in training and held out* has a row per fold and a column
per batch, as wide as its rows: training, held out and excluded rows, and the
test batches in a row of their own, told apart by pattern and colour. It is
PATworks' `plot.splits` with `GroupBy`, drawn by batch instead of by sample. A
batch with rows on both sides is outlined in every fold that holds some of it
out, and so is a test batch that calibration has too. Tap a batch for its
rows, folds, RMSECV or RMSEP, and bias; the table under the map lists the same
for all of them, with the button *Download the batches (CSV)*. The mean and
the root mean square of the calibration batches' errors are the mean of batch
errors and the error with every batch equal. For PLS-DA it gives the rows
whose class is predicted right. Beyond 60 batches the table comes first and is
open, also when they are given to a study that had fewer; a wide map scrolls inside its card; beyond 100 folds there is only the
table. While the test set is blind, its batches are shown without their
errors. When batches given in the page or by a saved analysis replace the file's own column, the
map is of those in use, and a sentence says what the split does to the
column's.

*Model checks* and *Compare* use the same folds and unit. Interval PLS has no
unit but every row equal, and says so. The van der Voet rule with every batch
equal scales each error to its batch's share: an adaptation, as PATworks'
rule adds up errors over rows. It has no form for the mean of batch errors.

**Records.** The blind-mode log names the design: a model with whole batches
has the field `b:` and a digest of which rows share a batch at the end of its
key. The unit and the reason are not in the key; they change no fitted
number. A saved analysis lists `"batches"` in `requires`. A file from before
opens with its own design by row, labelled, and so does a study this browser
has logs of. A study with a locked model opens with that model (see
[Blind mode](#blind-mode)), in the unit it was locked with. Such a design has every row equal, as it had then; with any
other design (batches kept whole, a new split) the unit is every batch equal
again, unless you chose one. The settings such a study brings with it are its own: the study
opened after it gets back those from before, except what was changed by hand. The file holds the batch names, as it holds the sample ids. A model
locked with batches given in the page cannot come back with the file, which opens
without them or with its own column (unless each row was its own batch: that is
the design by row itself): the page opens the last model seen here that
does not need them, or holds the test results back, and says why. Give the same batches and design
again, and the locked model is there with its results. A split that is applied, or left, while its log is held up
by another tab is refused if the batches were set again meanwhile, as it was
checked against those before. The Monitoring view fits a file with
whole batches on its saved folds, says when a design splits batches (and refuses
one without its reason); its charts give every row the same weight.

**Files.** The predictions and the outlier statistics have a column `batch`,
and *Export* offers *Batches*: a line per batch and set (columns under
[Export](#export)).

Batch names that differ in spaces or punctuation (`Lot A`,
`lot-a`) count as different batches without a warning: `groupSpellingWarnings`
compares only case and leading zeros.

### In the page: Compare, RPD and the van der Voet rule

What PATworks' *Compare* and *Model* windows (`patworks.app.Compare`,
`patworks.app.Model`) report, on the page.

**Compare preprocessing and models** (in the *Model checks* card)
cross-validates ten preprocessing chains with PLS and with PCR (either can be
left out) and every number of components, on the page's folds, window and
exclusions. The chains are PATworks' five default recipes (none, SNV, MSC, a
1st Savitzky–Golay derivative of window 15 and order 2, SNV with it), and SNV
with a 2nd derivative, MSC with a 1st, EMSC (order 2), SNV with autoscaling
and SNV with Whittaker smoothing (λ by GCV per spectrum): one list in
`app.js` (`CHECK_CANDIDATES`, preprocessing tokens of the page).

- *Curves*: RMSECV against the number of components, PLS and PCR side by
  side on one scale, a dot at each chosen count and each curve's rank at its
  end. The candidate with the lowest RMSECV is orange, the selected one blue
  and thick with its RMSEC dashed, the others grey: twenty hues would not be
  told apart. Tap a curve or a row's number to select a candidate.
- *Table*: rank by RMSECV, preprocessing, model, count, RMSECV, RMSEC (the
  fit to every calibration row), R²CV, bias, reference SD and RPDCV of the
  pooled out-of-fold predictions, and the status: a chain that cannot be
  fitted is a `failed` row with the reason, not a failed comparison.
- *Components by* chooses each candidate's count: the lowest RMSECV, or the
  van der Voet rule (below). Both are computed in one run, so switching is
  immediate.
- *Use candidate* sets the preprocessing, the model and the rule together,
  in one fit; the page then shows the row's count and numbers. Nothing is
  selected or changed before that. *Stop* keeps the candidates finished so
  far and lists the others as `not run`. *Download leaderboard* writes the
  table at full precision, with the rule; its text cells are guarded as in
  the other exports (a unit such as `=1+1` gets an apostrophe).

On beer the 20 candidates take about 0.7 s in the worker in headless
Chromium. SNV with Whittaker smoothing is lowest (PLS, 5 LV, RMSECV 0.411,
RPDCV 5.93); of PATworks' five recipes, the 1st derivative (PLS, 4 LV,
0.845).

**The van der Voet rule** (*Latent variables: van der Voet rule*,
`?lv=vandervoet`) takes the fewest components whose cross-validation errors
are not significantly larger than those at the lowest RMSECV: each smaller
count is tested against that one by `pw.randomizationTest` with tail "left"
(1999 sign patterns, seed 2300), and the first with p ≥ 0.05 is taken, as
PATworks' windows do. In a study with a group column whose groups repeat,
the rows of a group keep one sign and the tile says *by group* (with every
batch equal, see [Batches](#in-the-page-batches)). With m
groups no p is below 1/2^m, so with four groups or fewer the rule always
takes one component; the tile says so. With one group there is no test and
the lowest RMSECV is kept. On beer it takes 3 LV instead of 9 for raw
spectra (p = 0.0145, 0.0005, 0.412) and keeps the 7 LV of SNV. The recipe and
the script name the rule with the count fixed; the permutation test chooses
the count again by it in every shuffle; a saved analysis keeps it and lists
`"van-der-voet"` in `requires`, and the monitoring view fits such a file with
the count it holds. A permutation test run under one rule is stale under
another, also at the same count. The rule needs the engine's extras module:
if that cannot load, a page opened with the rule starts with the lowest
RMSECV and says so. Opening another spectra file keeps the rule (a count set
by hand goes back to the lowest RMSECV), with the same fallback. It is not
offered for PLS-DA.

**RPD and SEP**: the tiles give RPDC, RPDCV and RPDP, the SD of the
references of those rows (n − 1) over the RMSE, and the test set's
bias-corrected SEP. RPDP and SEP come from the test references, so blind
mode hides them in the tiles, the files and saved analyses until the model
is locked. *Export: Model statistics* and `results.statistics` of a saved
analysis hold n, RMSE, bias, SEP, R², reference SD and RPD of each set.

In code, `pw.crossValidate` of a pls(), pcr() or mlr() pipeline now also
returns `outOfFold`, the out-of-fold predictions with 1 to the template's
count of components, which is what the rule needs:

```js
const cv = await pw.crossValidate(pw.pipeline(pw.pls({ components: 10, scale: false })), cal, { folds: 5 });
const best = cv.outOfFold[cv.bestComponents - 1];
const t = await pw.randomizationTest(cal.y, cv.outOfFold[2], best, { tail: "left" }); // 3 LV against the lowest
t.pValue;                                                                             // 0.412: 3 LV will do
```

`tools/check_compare.mjs` (40 checks) runs the page's functions against
PATworks' own cases and column definitions
(`tools/extract_compare_fixtures.py`, with the tolerances of
`AppCompareTest`: 10⁻¹², RPDCV 10⁻¹⁰) and an independent NumPy, SciPy and
ikpls recomputation (`tools/make_compare_reference.py`): every curve and
column to 10⁻⁹ relative; every count and p-value equal, also with groups, one-sided, on
random patterns (20 pairs of beer rows) and on all patterns (PATworks'
replicate scans of ten specimens). `tools/check_page.mjs` checks the table
against the public API in the page, that *Use candidate* gives the row it
promised, the code shown, Stop, blind mode, touch targets, and narrow and
dark screens.

<!-- ---- wave 8: model-selection completions -->
## Model selection, part 2: every split design, path searches, nested designs, workflow summary

The rest of PATworks' model-selection pieces: `makeSplits` with every
design, those designs in `crossValidate` and the searches, `plsPathSearch`,
and the remaining options of `nestedValidate`, `plsdaPathSearch`,
`screenPLS`, `screeningPlan` and `selectionStability`, and
`summarizeWorkflow`:

```js
// PATworks' designs on MATLAB's mt19937ar stream: the folds PATworks draws.
const strat = await pw.makeSplits(cls, { method: "stratified", labels: true, numFolds: 5, seed: 2300 });
await pw.crossValidate(template, cls, { foldIds: strat.foldIds });          // a partition: fold ids
const time = await pw.makeSplits(cal.rows, { method: "time", numFolds: 3 });
const fwd = await pw.crossValidate(template, cal, { splits: time });        // any design: refit per split
fwd.pooledScore; fwd.foldScores; fwd.testCounts; fwd.isPartition;           // false: no out-of-fold column
const often = await pw.makeSplits(cls, { method: "stratified", labels: true, numFolds: 5, numRepeats: 5 });
const judged = await pw.crossValidate(pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })), cls, { splits: often, groups: "Lot" });   // classifiers too; refused where a lot is cut
judged.metrics.balancedAccuracy; judged.splitPredictions[0].labels;

// Several recipes x component counts; the fewest components within 0.1 of the best RMSECV.
const path = await pw.plsPathSearch([[], [pw.snv()]], [1, 2, 3, 4, 5, 6], cal, { method: "venetian", folds: 5, scoreTolerance: 0.1 });
path.bestNumComponents; path.optimalNumComponents; path.bestEstimator;
await pw.plsPathSearch([[], [pw.snv()]], [1, 2, 3], cal, { splits: await pw.makeSplits(cal, { numFolds: 5, numRepeats: 5 }) });   // any design

// nestedValidate with an inner design of your own, or class-wise inner blinds.
await pw.nestedValidate(search, cal, { folds: 4, innerSplits: (train) => pw.makeSplits(train.rows, { method: "contiguous", numFolds: 3 }) });
await pw.nestedValidate(search, cal, { folds: 4, inner: { method: "venetian", folds: 2, labels } });
// Windows in time outside and inside: no model is judged on a sample older than one it learned.
const runs = await pw.makeSplits(cal, { method: "time", numFolds: 3, initialTrainSize: 20, testSize: 5, orderBy: "Measured" });
await pw.nestedValidate(search, cal, { splits: runs, inner: { method: "time", folds: 3, initialTrainSize: 10, testSize: 3 } });   // by "Measured" too

// One machine-readable summary of a fitted model and its checks.
const { summary, json } = await pw.summarizeWorkflow(fitted, cal, { test, crossValidation: cv });
summary.warnings.map((w) => w.code);   // e.g. patworks:diagnostics:InfluentialAssaySuspects
```

- `makeSplits(n | dataset, options)` ports `modelSelection.makeSplits`
  (Rust `split_designs`): `method` "kfold" (default; "random" the same),
  "group", "stratified", "venetian", "contiguous", "loo", "predefined",
  "holdout", "time", "group-time"; `numFolds` (5), `seed` (2300), `groups`,
  `labels` (or `classes`; `true` takes a dataset's groups or classes, a name
  a column of it), `orderBy` (a column that gives the order in time)
  and `orderAs` (what its entries are, see *Information about the samples*),
  `numRepeats`, `foldIds` ("predefined": any labels; otherwise 0 = free,
  k = lock the row in fold k, 1-based as PATworks), `blockSize`,
  `testFraction`, `initialTrainSize`, `testSize`, `gap`. It returns
  `{ numFolds, splits: [{ trainIndices, testIndices, gapIndices?, repeat?,
  fold? }], testCounts, isPartition, foldIds }` with 0-based rows, folds
  and repeats (`numFolds` the folds drawn per repeat, null for a holdout;
  `foldIds` only for a partition, fold k = split k). Every check and identifier of
  makeSplits.m is kept (`INVALID_SPLIT` with `details.id`:
  `InvalidSplitSettings`, `InsufficientClasses`, `ConflictingFolds`,
  `InvalidGroupTimeOrder`, `InvalidSplits`). makeSplits draws only
  `randperm(stream, n)` of whole unit lists, which the port reproduces, so
  the shuffled designs are PATworks' own (not just its algorithm).
- `foldIds` is now a split option of `crossValidate`, `gridSearch`,
  `nestedValidate` (outer and inner), `permutationTest`'s `cv`, `screenPLS`,
  `plsPathSearch` and `plsdaPathSearch`: one fold per row, coded as
  resolveSplits codes PATworks' FoldIDs (whole numbers by sorted value, so
  a makeSplits partition's fold k is fold k and split k; text by first
  appearance), or a makeSplits partition; fewer than two folds is
  `InvalidFolds`, and with other split options it is refused
  (`AmbiguousSplits` next to `splits`).
  `crossValidate(template, dataset, { splits })` takes any design: a
  partition runs as its fold ids (every template kind), with
  crossValidate's usual result; `scoring`, `aggregation` and `weights`
  add to it what they add to the folds (wave 9, below), and also
  `splitPredictions`, `pooledPredictions` and
  `pooledSampleIndices`; any other design (holdout, repeats, time
  windows, partial masks) refits the pipeline, of a regression model or a
  classifier, on each split's training rows and
  predicts its test rows, as
  runCVFolds does, with `scoring` (a metric or a function),
  `aggregation` and `weights`: `score`, `pooledScore` (all held-out
  appearances in split order), `meanScore`, `foldScores`,
  `splitPredictions`, `pooledPredictions`, `testCounts`, `isPartition`,
  `predictions` only when every row is tested once (PATworks'
  OutOfFoldPredictions, else empty), no `scores`,
  `bestComponents` or `rmsecv`, and `rmse` for the pooled RMSE only. Of a
  classifier the predictions are labels (of `simca()` with `membership` and
  the counts `notAssigned`, `rejected` and `ambiguous`), `metrics` has the
  pooled accuracy, balanced accuracy and MCC, and a split whose training rows
  lack a class of its test rows is named in `warnings`: no model can predict
  that class. `groups` (labels, a column's name, or `true`) on folds and
  splits alike refuses one that puts a group in training and test
  (`GROUP_LEAKAGE`); it draws none, and without it a cut group is a warning. As
  runCVFolds, a split with no positive weight is
  `InvalidWeights` under "mean-fold", and a non-finite score
  `InvalidScore`. On every route a pipeline holding a VIPSelector or
  SRSelector step is refused (`FittedTemplate`), and a pipeline with
  FittedImputer first takes NaN spectra, so `imputedCrossValidate(template,
  dataset, { splits })` runs any design too (the imputer refitted on each
  split's training rows).
- `plsPathSearch(candidates, components, dataset, options)` ports
  `modelSelection.plsPathSearch` on gridSearch (one PLS fit per fold and
  recipe gives every count): recipes are step lists, `scoring`,
  `direction`, `aggregation`, `scoreTolerance` (absolute: the fewest
  components within it of the best, then the best of those), `modelOptions`
  ({ scale, algorithm } of `pls()`), `refit`, `errorAction`, `groups` (`GROUP_LEAKAGE` if a fold or a
  split puts one in training and test), `weights`, and `splits`, any design as
  in gridSearch. Results are recipe-major; `optimal*` is the best
  row, `best*` the choice.
- `nestedValidate`: `innerSplits(train, context)` (InnerSplitsFcn) returns
  a makeSplits result, a list of splits or fold ids (an Array or a typed
  array) over the training rows;
  `inner.labels` / `inner.foldIds` are given for every original row and
  sliced to each outer training set (`inner.foldIds` without a method are
  locks on PATworks' default kfold, 0 = free and k = fold k; `method:
  "predefined"` takes them as the folds), and an inner design with them (or a
  makeSplits-only method such as "stratified") is made by makeSplits with
  the training rows' groups and the outer fold's seed, as PATworks'
  buildInnerSplits. `inner` takes every option of makeSplits but the groups
  and the seed: `numRepeats`, `testFraction`, `initialTrainSize`, `testSize`,
  `gap`, `orderBy`, `orderAs` (`testFraction` with `method: "holdout"` alone:
  elsewhere makeSplits would pass over it in silence, and it is refused here).
  A design that is no more than folds reaches the
  search as `{ foldIds }` (or as the split options), any other as `{ splits }`,
  which `gridSearch`, `randomSearch`, `plsPathSearch` and `plsdaPathSearch`
  take; `outerFolds[k].innerFoldIds` is then null and `innerSplits` lists the
  splits by the places in `trainIds`. Windows in time, blocks and venetian
  blinds are made in the order of the dataset, however the outer design lists
  its rows, as PATworks does. That order need not be time: windows (`method:
  "time"` or `"group-time"`) go by the column that the outer design was made
  with (`orderBy` of makeSplits), or by one of their own. A plain list of outer
  splits names no column. `inner.groups` and `inner.seed` are refused as in
  PATworks.
- `plsdaPathSearch`, and `bestComponents` of `crossValidate` with a `plsda()`,
  take the first of equal scores, and scores that differ by rounding alone (up
  to 1e-12) are equal, as in `gridSearch`: 23 right of 36 is 0.6388888888888888
  or 0.638888888888889 by the way the recalls are added up. Until wave 12, and in
  PATworks, the last digit decided, so that a later number of components could be
  chosen that is no better. An analysis saved on the page with the number of
  components left to the rule can therefore open with fewer; the page then says
  so. One with a number set by hand is as it was.
- `plsdaPathSearch`: `scoring` may be a function `(truth, predicted[,
  weights])` with an explicit `direction`; `foldIds` and `splits` (any
  design: stratified, partial or repeated, with `testCounts`,
  `bestSplitPredictions` and no `bestPredictions` when not a partition);
  `groups` checks every split (`GROUP_LEAKAGE`); smoother candidates
  (`gaussianSmoother`, `lowessSmoother`, ...) are refitted on each split.
  These run the candidates through `fitPreprocessing` and one PLS-DA fit per
  count; plain candidates with a metric name keep the engine's path search.
  A candidate may hold `foldPLSSelector` with a `plsda()` as its
  `supportModel`, which chooses in every split. The other selectors that learn
  from a response, and orthogonal filters, stay refused
  (`UNSUPPORTED_PIPELINE`): PATworks' refuse class labels.
  GroupCenter and FittedImputer candidates are refitted on each split too,
  the held-out rows with their groups; on spectra with NaN a candidate
  without the imputer first fails alone.
- `screenPLS(..., { groups })`: without split options the folds are
  venetian over whole groups, min(5, groups) of them (runScreen's default);
  with them a fold that splits a group is `GROUP_LEAKAGE`. `foldIds` is
  taken too. `pw.stepChain(a, b, ...)` is several steps as one stage
  option of screeningPlan and screenPLS (PATworks: a Pipeline in a stage),
  labelled by its steps' labels joined with "+".
- screenPLS passes the dataset's groups to its pipelines, sliced to each
  fold's rows (runScreen slices Metadata): a GroupCenter stage option
  (`pw.groupCenterStep`, either mode), GLSW grouped and a selector with
  `groupField` get the RMSECV crossValidate gives on the same folds. A
  dataset without groups fails those pipelines only (with PATworks' id);
  a `groupField` that names no column is an `INVALID_OPTION` of the call. A VIPSelector or SRSelector stage option, which holds
  a PLS model fitted on every row, is refused as in crossValidate and the
  other searches (`CV_FAILED`, `patworks:modelSelection:FittedTemplate`;
  PATworks' checkScreeningStep only checks IsFitted).
- `selectionStability(..., { metadata, sampleMetadata })`: `metadata` goes
  to every selector call (`context.metadata`; its `xAxis` is checked and
  returned as `xAxis`, and without one the dataset's axis is both, as
  unwrapData's XAxis), `sampleMetadata` fields (one entry per row) are
  sliced to each subset (`context.sampleMetadata`); the ids of
  sliceMetadata (`MetadataOverlap`, `SampleMetadataSize`, `StabilityAxis`).
- `summarizeWorkflow(fitted, calibration, options)` ports
  `diagnostics.summarizeWorkflow` for every fitted pipeline that ends with a
  regression model or a classifier, and for a `predictionEnsemble()`, a
  `biasCorrected()` and a `splitConformal()`, which are one step under their own
  name, without components and triage, as in PATworks: `test`, `crossValidation` (a crossValidate result), `groups`,
  `confidence`, `responseUnits`, `axisUnits`, `prettyJSON`. It returns
  `{ summary, json }`: the model (steps with roles, PATworks' Algorithm
  as text: "1", "2", "simpls" or "dspls" for pls(), "1" or "2" for
  plsda(), that of cls(), "" for the models without one; components, null where
  they are not one number; maximum stable components of pls(), plsda() and pcr();
  feature counts; per component and together the explained variance in % of X,
  `explainedXVariancePct`, of these three, and of y or of the class indicators,
  `explainedYVariancePct`, of the first two), the data,
  calibration / cross-validation / test metrics (RMSE, MAE, R², bias, SEP,
  Syx, slope, intercept, and RPD = `referenceSD` / RMSE of the same rows,
  with `rpdLabel` RPDC, RPDCV or RPDP, `rpdDenominator`, `rpdPerOutput`
  and `numSamples`; for a classifier accuracy, balanced accuracy and
  `notAssigned`, how many samples a `simca()` gave no class, which count as wrong),
  the outlier triage of a pls() model (from `fitted.sampleDiagnostics`, the
  same kernel PATworks' outlierTriage uses) and the warnings with PATworks'
  codes, severities and remediations.

Checked against two references (`tools/check_modelsel.mjs`, 211 checks;
`tests/modelsel_reference.rs`): the cases of PATworks' tests
(`tools/extract_modelsel_fixtures.py`: SplitsTest, ChemometricCVTest,
Release013SelectionTest, DemoNumbersTest, PLSDAPathSearchTest,
ScreeningPlanTest, SummarizeWorkflowTest: 22 error identifiers, 9 exact
designs, 10 structural properties of the shuffled designs, 14 workflow
cases), among them the folds and RMSEs of PATworks' cross-validation demo
(class-wise blinds over specimens with a lock, and group-time windows:
pooled RMSE 0.012053027260354426, mean fold 0.012505762208828056, forward
0.013588761259876368, matched to 10⁻⁹ relative, PATworks' own tolerance);
and an independent NumPy / ikpls recomputation
(`tools/make_modelsel_reference.py`): 11 shuffled designs on NumPy's
`RandomState` (MATLAB's `mt19937ar`) with randperm as a stable argsort,
equal split for split; crossValidate of holdout, repeated and stratified
designs on beer, and the path search with a tolerance, to 10⁻⁹ relative.
The new routes agree with the old ones to 10⁻¹²: a plsdaPathSearch scoring
callback with the named metric (weighted and not, pooled and mean-fold), a
smoother candidate with crossValidate of its plsda() pipeline, a stepChain
option with crossValidate of its steps, gridSearch on makeSplits folds with
crossValidate on them, and summarizeWorkflow's triage with
sampleDiagnostics. The check runs in about 1 s. The extras module
grew by 23 kB (8 kB gzipped).

<!-- ---- wave 9: cross-validation options and gaps in searches -->
## Cross-validation options on every route, and searches on spectra with gaps

`crossValidate` takes PATworks' `Scoring`, `Aggregation` and
`SampleWeights` for every kind of pipeline and every split design:

```js
const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5, scoring: "mae", aggregation: "mean-fold", sampleWeights: w });
cv.score;            // the mean of the five weighted MAEs; also pooledScore, meanScore, foldScores
cv.scores;           // score at 1, 2, ... components; bestComponents is the best of them
cv.rmse; cv.rmsecv;  // the pooled RMSE, weighted when weights are given

// Your own score: (truth, predictions[, weights]) => number.
await pw.crossValidate(template, cal, { folds: 5, scoring: (t, p) => Math.max(...t.map((v, i) => Math.abs(v - p[i]))) });

// Spectra with gaps (NaN): imputer settings as candidates, the imputer refitted in every training fold.
const factory = (p) => pw.pipeline(pw.fittedImputerStep({ strategy: p.strategy }), pw.pls({ components: p.components }));
await pw.gridSearch(factory, pw.parameterGrid({ strategy: ["mean", "median"], components: [1, 2, 3, 4] }), gappy, { folds: 5 });
```

- **No option is dropped.** Before, the plain fold routes ignored
  `scoring`, `aggregation`, `weights` and misspelt names without a word.
  Now every route honours the three, and an unknown name is
  `INVALID_OPTION` before anything is fitted; so are PATworks' options with
  no counterpart here (`Metadata`, `SampleMetadata`,
  `ReturnModels`, `ReturnIndices`, `NJobs`), with what to use instead.
  Names ignore case; `sampleWeights` is `weights`, and both together are
  refused. Without these options every result is what it was, to the bit.
- `scoring` is "auto", a name of the metric list (`pw.metricDefinition`;
  "rpd" and "rpdsep" too, larger being better) or a function; `aggregation` "pooled" (default) or "mean-fold"; `weights`
  one value >= 0 per row, used in scoring only, never in the fits (as
  PATworks). Any of the three adds `scoring`, `aggregation`, `score`,
  `pooledScore`, `meanScore`, `foldScores` and `scores`, for folds and for a
  partition given as `splits` alike; other designs (holdout, repeats, time,
  or a partition whose splits leave some of the other rows out of training)
  have no `scores` or `bestComponents`, and `rmse` for the pooled RMSE
  only. An empty `weights` list is none. A metric undefined
  on a fold (R² of one row) is NaN there under "pooled" and
  `patworks:modelSelection:InvalidScore` under "mean-fold"; a fold without
  weight likewise, with `InvalidWeights`. A function or `slope` has no
  known best, so `bestComponents` is null.
- For `plsda()`, `simca()`, `knn()` and `discriminantAnalysis()`,
  `scoring` is a classification metric or a function of the labels.
  A metric name alone keeps the result these routes had (no `aggregation`
  or `pooledScore`; `scores` from `plsda()` only, `foldScores` and
  `meanScore` from the other three only).
- `gridSearch`, `randomSearch` and `nestedValidate` take NaN spectra, as
  PATworks 432f9a3: a candidate whose first step is `fittedImputerStep`, or
  a `pls()` with `missingX: "em"` and no step before it, is
  scored as `crossValidate` of that pipeline (the same out-of-fold
  predictions to the bit, and since wave 10 the same pooled RMSE); any other fails alone (`status: "failed"`,
  `errorCode: "NON_FINITE"`, and the new `errorId:
  "MATLAB:validators:mustBeFinite"`), and when all fail the search is
  `NoSuccessfulCandidates` naming that id. Infinite spectra and missing
  references are refused before the first fit. `innerSplits` sees the gaps.
  `plsPathSearch` takes them too since wave 10, an extension (PATworks'
  takes complete spectra only).
- `allowNonconvergedEM` (gridSearch, randomSearch) ranks a candidate with
  `missingX: "em"` even when the imputation of a fold did not converge, with
  a warning; without it such a candidate fails (`EM_NOT_CONVERGED`).

Checked by `tools/check_cv.mjs` (256 checks) against the cases of
PATworks' tests (`tools/extract_cv_fixtures.py`: IntervalImputedAggregation,
CrossValidation, ChemometricCV, ModelSelectionCompatibility, PipelineSearch,
MissingDataFit and RPDStages, at their own tolerances) and a NumPy / ikpls /
scikit-learn recomputation (`tools/make_cv_reference.py`): nine metrics,
pooled and mean-fold, plain and weighted, at 1 to 4 components on beer, the
grid and nested validation with 1 % of the values missing (by RMSE and by
RPD), and three
classification metrics, to 10⁻⁹ and 10⁻¹² relative. Then 19 kinds of
regression pipeline and 6 of classifier are each run with every option, by
folds and through `splits`, and with 15 or 16 calls that must be refused;
the searches and `permutationTest` are run by RPD, whose largest value is
the best.
<!-- ---- end wave 9 cv -->

<!-- ---- end wave 8 modelsel -->

## Prediction intervals, limit of detection, bootstrap and paired comparison

PATworks' prediction-uncertainty and model-comparison tools
(`regression.SplitConformalRegressor`, `metrics.limitOfDetection`,
`modelSelection.bootstrapPLS` and `bootstrapPCA`,
`metrics.pairedModelComparison`), in the extras module:

```js
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));

// Split conformal: 40 % of the rows calibrate the interval, the rest fit the model.
const conformal = await pw.splitConformal(template, { coverage: 0.8, calibrationFraction: 0.4 }).fit(cal);
const p = await conformal.predict(test);    // { ids, values, lower, upper, width, quantileRank, ... }

// Detection and quantitation limits of the fitted model, var_y from CV predictions.
const fitted = await template.fit(cal);
const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
const lod = await pw.limitOfDetection(fitted, cal, { cvPredictions: cv.predictions });
lod.lodMin; lod.lodMax; lod.loqMin; lod.loqMax;

// Bootstrap intervals of the coefficients, VIP, loadings and weights.
const boot = await pw.bootstrapPLS(template, cal, { numBootstraps: 500, queryX: test });
boot.regressionCoefficients.lower;          // { rows: 926, cols: 1, values }
boot.vip.simultaneousUpper; boot.oobPrediction.rmse; boot.queryPrediction.lower;

// Two models on the same held-out rows, with a cluster bootstrap of the differences.
const three = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), cal, { method: "venetian", folds: 5 });
const r = await pw.pairedModelComparison(cal, three, cv, { modelNames: ["3 LV", "4 LV"], specimenIds: cal.ids, numBootstraps: 999, bootstrapUnit: "specimen" });
r.summary[0].deltaRMSE; r.intervals;        // DeltaRMSE, DeltaMAE, DeltaBias with limits
```

- `splitConformal(template, options)` ports `SplitConformalRegressor`
  around any pipeline that ends in a regression model, from `pls()` to
  `gaussianProcess()`, or a `predictionEnsemble()` of them (its weights
  come from the training part alone). `fit(dataset)` holds out
  a random `calibrationFraction` (0.25) of the rows with PATworks'
  `makeSplits` hold-out (`round(fraction × rows)` rows of a `randperm` on
  MATLAB's `mt19937ar` stream from `seed`, 2300, so a seed gives PATworks'
  split), fits the template on the rest and sorts the calibration rows'
  absolute residuals; `fitCalibration(training, calibration)` takes your
  own split. `predict(dataset, { coverage })` returns the point predictions
  with `lower` and `upper`: half-width the `ceil((m + 1) × coverage)`-th
  smallest of the `m` scores (the smallest rank k with k/(m + 1) ≥ coverage,
  without the rounding of the product), infinite when that rank exceeds `m` (below 19
  scores at 0.95: beer's 40 rows at the defaults give 10 scores, an
  unbounded interval, as in PATworks). `groups: true` (or the name of a
  column) keeps each group of the dataset on one side and scores a calibration group by its largest
  residual; `method: "joint"` covers [several responses](#several-responses) together (the
  same interval for one response). `evaluate()` scores the result as any
  predictions; `score(dataset, { weights })` is the point model's R²;
  `describe()` records the template, options, rows and `warnings`.
  PATworks keeps groups together only when asked (`GroupField`, default
  none), and so does `groups` (default false); on a dataset with groups
  the fitted model's `warnings` then says how many groups have rows on
  both sides (a group's replicates calibrate each other's errors: the
  intervals are optimistic for new groups), as `crossValidate` warns of
  row-wise folds of grouped data.
  **Assumption:** the coverage holds on average over calibration sets when
  the calibration rows (or groups) and the new samples are exchangeable
  (drawn from one population, in no particular order). It says nothing
  about another instrument, season or lot, and it is marginal: every sample
  gets the same width, so the coverage of a particular kind of sample can
  be lower or higher. The point model sees only the training part.
- `limitOfDetection(fitted, dataset, options)` ports `limitOfDetection` for
  a fitted `pls()`, `pcr()` or `mlr()` pipeline, also of [several responses](#several-responses), and its calibration rows,
  with PATworks' definition (Allegrini and Olivieri 2014, *Anal. Chem.* 86,
  7858): for regression vector **b**, spectral noise variance σx², reference
  error variance σy² and the leverage h₀ of a blank, LOD = k √(‖**b**‖² σx²
  (1 + h₀) + h₀ σy²) and LOQ = `loqFactor` × LOD (10/3.3). h₀ of a
  multivariate blank is not unique; it is bracketed by h₀min = 1/n + ȳ²/‖y_c‖²
  and h₀max = h₀min + maxᵢ(hᵢ − (y_c,ᵢ/‖y_c‖)²) from the leverages of the
  centred calibration scores and the fitted values projected on them, so
  the result is the interval `lodMin`–`lodMax`. Defaults: k = 3.3
  (`multiplier: null` derives z₁₋α + z₁₋β from `alpha` and `beta`, 3.29 at
  0.05 each); σx² the calibration X residual sum of squares over (n − 1 −
  A)(p − A), or from `blankSpectra`, or `spectralVariance` (required for
  `mlr()`); σy² the calibration residual SSE over n − A − 1, the MSE of
  `cvPredictions`, or `responseVariance`. `test` adds the pseudounivariate
  limit of an independent test set; `legacy: true` uses PATworks' older
  conventions. **Assumptions** (as PATworks states them): a locally linear
  calibration and isotropic white spectral noise in the preprocessed
  space the limits refer to (after the pipeline's steps); the default σy²
  from the calibration fit is optimistic (beer, SNV + PLS 4: LOD
  1.00–1.21 % Plato from the fit, 3.08–4.32 with the venetian CV
  predictions). It is not a detection limit measured on blanks. The
  dataset should be the model's own calibration rows: when its ids are not
  the same set as the fitted pipeline's (any order is the same set, with
  the same limits), `calibrationMatchesFit` is false and `warnings` says so
  (PATworks takes X and Y and cannot check).
- `bootstrapPLS(template, dataset, options)` ports `bootstrapPLS`:
  `numBootstraps` (500) refits of the pipeline (every step refitted on the
  replicate's rows) on resampled rows (`resample`: "samples", "groups",
  "moving-block" with `blockLength`, "wild-rademacher", "wild-mammen"),
  latent vectors aligned to the full model's (`alignment`: "correlation",
  "procrustes" with `procrustesMode` and `allowReflection`, "none"), and per
  element of each `quantities` block (`regressionCoefficients` and `vip`,
  variables × 1, or × [several responses](#several-responses); `loadings` and
  `weights`, variables × components; `scores` on request) the `original`, `lower`/`upper` by `method` ("bca", with the
  delete-one-unit jackknife for the acceleration; "bc", "percentile",
  "basic"; Hyndman–Fan type 7 quantiles), sup-t `simultaneousLower`/`Upper`
  over the variables of each component, `mean`, `standardDeviation`, `bias`
  and per-element flags. Out-of-bag predictions per calibration row
  (`oobPrediction`) and, for `queryX`, jackknife+-after-bootstrap limits
  (`queryPrediction`; −∞ and +∞ when (1 − confidence)(n + 1) < 1).
  Results are `{ rows, cols, values }` matrices (row-major, PATworks'
  shape) with `featureAxis` and `keptColumns` naming the variables.
  `bootstrapPCA(components | { components, steps }, dataset, options)` is
  the same machinery for PCA loadings and scores (`extraComponents`, 1).
  Pointwise intervals are not simultaneous: on beer (SNV + PLS 4, BCa, 500
  draws) 509 of 926 coefficient intervals exclude zero, 233 of the
  simultaneous bands do. As in PATworks, rows are resampled unless
  `resample: "groups"` (or a wild bootstrap with `groups`) names the
  independent unit; on a dataset with groups of several rows the result's
  `warnings` says that the intervals are then too narrow for new groups.
  `maxMemoryMB` (512) bounds the replicate arrays, by PATworks' estimate;
  at the glucose study's shape (786 × 2729, SNV + PLS 12) the defaults
  (500 draws, BCa with 786 jackknife fits, loadings and weights of 2729 ×
  12) need about 1.4 GB and are refused (`MEMORY_LIMIT`, with the estimate
  and what to reduce): ask for `quantities: ["reg", "vip"]` and fewer
  draws (50 draws with `method: "percentile"`: about 4 s; with the default
  BCa its 786 jackknife fits make the same call about 60–80 s and 0.3 GB), or
  raise `maxMemoryMB` (one measurement during review: 500 draws with the
  jackknife took about 6 minutes and 1.4 GB on a shared machine; too much
  for an iPad tab). WebAssembly addresses 4 GiB in all, and a run past
  that would trap and leave the engine unusable until reload: a
  `maxMemoryMB` above `pw.MAX_BOOTSTRAP_MEMORY_MB` (3072) is lowered to it,
  with a warning, and a run whose allocations would pass 3072 MB (the
  replicate arrays, `keepBootstraps`' copies, scores per in-bag appearance,
  out-of-bag and `queryX` predictions per draw, the packed result) is
  refused before any draw (`MEMORY_LIMIT`, "more than this engine can
  address"), even when PATworks' estimate passes; over both limits,
  PATworks' own message comes first.
- `pairedModelComparison(dataset, a, b, options)` ports
  `pairedModelComparison`: `a` and `b` are both `crossValidate` or
  `nestedValidate` results on the same folds or splits, or both predictions
  `{ ids, values }` (any row order); the dataset gives the reference values by id.
  Each held-out prediction is paired by sample and split, also of repeats,
  hold-outs and time windows (`crossValidate({ splits })`): the test,
  training and gap rows of the splits must agree, in any order, and repeats
  of one split need their `repeat` and `fold`, which `makeSplits` gives
  (whole numbers from 0; other labels there are left out of account).
  `coverage` then says how often each sample was tested; `summary` has
  both models' RMSE, MAE, bias (prediction − reference), SEP, Syx and slope
  and the differences B − A, `bySpecimen` and `byBatch` the same per
  `specimenIds` / `batches` (labels per row, or `true` for the dataset's
  groups), with `weights`; of several responses each has its rows in these
  tables. `numBootstraps` with `bootstrapUnit` ("specimen"
  or "batch") adds percentile `intervals` of ΔRMSE, ΔMAE and Δbias from a
  bootstrap of whole units, one multiplicity vector shared by both models,
  on MATLAB's `mt19937ar` stream from `seed` (2300: PATworks' draws). On
  beer, SNV + PLS 3 against 4 LV on five venetian folds: ΔRMSE −0.115 %
  Plato, 95 % limits −0.167 to −0.055 over the 40 rows. The intervals are
  conditional on the two fitted models; resample the unit that is
  independent (specimen or batch), not replicate scans.

Checked against two references (`tools/check_uncertainty.mjs`,
`tests/uncertainty_reference.rs`): the runnable cases of PATworks' tests
(`ConformalExpansionTest`, `CalibrationTransferDiagnosticsTest`,
`PairedModelComparisonTest`, `NativeBootstrapTest`; 6 conformal, 11
limitOfDetection, 8 paired-comparison and 9 bootstrap cases, transcribed
by `tools/extract_uncertainty_fixtures.py` with their tolerances, all met
with at least ten times margin), and an independent NumPy/SciPy
recomputation from the definitions on beer (`tools/make_uncertainty_reference.py`):
three conformal splits with their scores and limits, seven detection-limit
cases (PLS with defaults, test set, α/β multiplier, CV variance, blank
spectra and legacy conventions; PCR; MLR), paired summaries per specimen
and batch with and without weights and two cluster bootstraps, eight
bootstrapPLS runs (BCa with jackknife and jackknife+ queries, percentile on
groups, basic on moving blocks, BC on the wild Rademacher bootstrap,
percentile on the wild Mammen one, BCa on the wild cluster bootstrap,
Procrustes on the loadings, and PATworks' defaults) and two bootstrapPCA
runs (correlation and Procrustes alignment). Every split, resample and
draw is equal; statistics agree to 2·10⁻¹² and bootstrap limits to
3·10⁻¹³ (limits 10⁻¹⁰ and 10⁻⁹: refits of the same replicates by
another PLS code, then quantiles). PATworks' bootstrap tests whose data come from MATLAB's
`randn` are checked as properties on other data (limits from the kept
replicates by PATworks' own formulas, whole groups, in-bag counts,
alignment invariance of coefficients and VIP, a Procrustes alignment that
never increases its objective with a positive determinant, jackknife+
ranks at 18 and 19 rows). The reference also covers PATworks' option
defaults (each function called without options), the default block length
round(n^(1/3)) at 6 to 300 rows, the wild Mammen law and the wild cluster
bootstrap (one multiplier per group), Procrustes alignment against
`scipy.linalg.orthogonal_procrustes` on the scaled stacked blocks, the
t-scaled score limits, and limitOfDetection's blank and legacy branches. Timings under Node: bootstrapPLS of beer (SNV + PLS 4, 500 draws
and 40 jackknife fits) about 0.8 s; at the glucose study's shape (786 ×
2729, SNV + PLS 12) a split conformal fit 0.2 s, limitOfDetection 0.2 s,
bootstrapPLS of 50 draws 4.6 s (coefficients and VIP).

<!-- uncertainty and filter completions (wave 8): start -->

## Uncertainty and filter completions

```js
// EPO and GLSW learn no response: steps of classifier pipelines, refitted per fold.
const classes = pw.datasets.withClasses(cal, (row) => (row.reference < 11 ? "low" : "high"));
const knn = pw.pipeline(pw.epo({ numComponents: 1, xExternal }), pw.knn({ neighbors: 3 }));
await pw.crossValidate(knn, classes, { method: "venetian", folds: 5 });
// Filters and smoothers are refitted on every bootstrap replicate.
await pw.bootstrapPLS(pw.pipeline(pw.glsw({ alpha: 0.1, xExternal }), pw.pls({ components: 3 })), cal, { numBootstraps: 200 });
// Conformal intervals around CLS, PACLS and k-NN regression.
await pw.splitConformal(pw.pipeline(pw.knnRegression({ neighbors: 3 })), { coverage: 0.9 }).fit(cal);
// A paired comparison as report content (comparison.html and the CSV tables).
pw.writePairedModelReport(await pw.pairedModelComparison(cal, a, b), { title: "3 LV vs 4 LV" }).files;
```

- **EPO and GLSW in classifier pipelines.** `plsda()`, `simca()`, `knn()`
  and `discriminantAnalysis()` pipelines take `pw.epo()` and `pw.glsw()`
  (every option, `xExternal` and `externalSampleIDs`, GLSW grouped by the
  dataset's groups), as PATworks' Pipeline fits them before a classifier:
  they learn no response. `fit`, `predict`, `evaluate`, `describe` and
  `crossValidate` (the filter refitted on every training fold; a `plsda()`
  pipeline then takes the refitting route, one PLS-DA fit per component
  count) work as with the other steps. OSC, OPLSFilter and
  DirectOrthogonalization, which learn from a numeric response, are refused
  there (`UNSUPPORTED_PIPELINE`, naming EPO and GLSW as the ones that fit).
  `plsdaPathSearch` takes and refuses the same filters: an EPO or GLSW
  candidate is refitted on every fold and scores as `crossValidate` does.
- **Filters and smoothers refitted per bootstrap replicate.**
  `bootstrapPLS` and `bootstrapPCA` refit OSC, OPLSFilter, DO, EPO, GLSW
  and the baselines and smoothers on every replicate's rows (repeats
  included), with the replicate's responses, the external spectra whole and
  the rows' groups resampled with them (GLSW `mode: "grouped"`,
  `groupCenterStep`), and on
  every delete-one set of the BCa jackknife; out-of-bag rows and `queryX`
  go through each replicate's own fitted chain. This is PATworks'
  `fitBootstrapModel` (the template fitted on `X(rows,:)`). Pipelines of
  plain steps keep the plain route, so their numbers are unchanged bit for
  bit (checked against the previous build and in
  `tests/uncert2_reference.rs`). Under `bootstrapPCA` a step that needs
  responses (OSC, OPLSFilter, DO, EISC without `constituentSpectra`,
  OPLEC) is refused up front with `patworks:preprocessing:MissingResponse`;
  selectors stay refused (`patworks:modelSelection:FeatureIdentity`).
  `groupCenterStep()` centres the rows a draw left out, and `queryX`, by the
  draw's own group means. A draw that holds no row of a group then has none
  for the rows of it that were left out, and fails (`numFailed`), as in
  PATworks: rarely with many samples in each batch (4 % of the draws with 8
  batches of 5), mostly with whole batches drawn (`resample: "groups"`).
  `unseenGroup: "centroid"` avoids it, and the warning says so.
  `bootstrapPCA`, the wild methods and the jackknife predict no row left out.
  PATworks has no test of the step there; it is held to NumPy.
- **Gaps in a bootstrap.** With `fittedImputerStep()` as the first step the
  spectra, and `queryX`, may hold NaN: every draw fills them from its own rows,
  so the intervals also hold what the filling adds to the uncertainty. (Spectra
  filled once, before, count as measured.) Of a wavelength that few samples have
  a draw may hold no value; it then fails, and the warning says what to do
  (`allMissing: "constant"`, `strategy: "interpolate"`, or leave the wavelength
  out). PATworks' bootstraps refuse NaN, whatever fills it: on complete spectra
  the step changes no bit, and with gaps it is held to NumPy.

  ```js
  await pw.bootstrapPLS(pw.pipeline(pw.fittedImputerStep({ strategy: "median" }), pw.snv(), pw.pls({ components: 4 })), calWithNaN, { numBootstraps: 200 });
  ```
- **splitConformal** wraps `cls()`, `pacls()` and `knnRegression()`
  pipelines too (fit on the proper-training rows, scored on the calibration
  rows, as for the other regressors), and a `predictionEnsemble()`, held to
  NumPy for a weighted mean and a median; an ensemble of two equal members
  gives the interval of the one.
- **`writePairedModelReport(comparison, { title, includePlots })`** ports
  `patworks.validation.writePairedModelReport` as content, like
  `writeSpectralPrecisionReport`: `{ html, files, tables, figures }` with
  `comparison.html` (PATworks' page: the per-response table at `%.5g`, the
  bootstrap intervals, the list of evidence tables) and `summary.csv`,
  `paired-predictions.csv`, `sample-coverage.csv`, `by-specimen.csv`,
  `by-batch.csv`, `paired-intervals.csv` (those that are not empty) with
  PATworks' column names (`RMSE_A`, `DeltaRMSE`, `OriginalRowA`, ...),
  numbers at 15 significant digits and flags as 1/0. With `includePlots: true`
  it is a promise of the same page with two figures per response, the errors of both
  models and the change per batch, specimen or split, and with its tables inside it.
  Differences: `includePlots` is false unless asked for, no folder (nothing is
  written, so `ReportFolderNotEmpty` has no counterpart), `OriginalRowA`/`B` 0-based.

Checked (`tools/check_uncert2.mjs`, `tests/uncert2_reference.rs`): PATworks'
`PairedWorkflowReportTest` (escaped title and response name, interval text,
`summary.csv` DeltaRMSE to 10⁻¹², per-batch differences [−1; 2], a response
without usable pairs) and `NativeBootstrapTest`'s refit contract (a
replicate's coefficients are the pipeline fitted on its rows, AbsTol 10⁻¹²;
here with EPO, GLSW, grouped GLSW, OSC and SNV + SNIP + OPLSFilter: equal
bit for bit); an independent NumPy reference
(`tools/make_uncert2_reference.py`, from the earlier references' EPO, GLSW,
OSC, k-NN, SIMCA, PLS-DA, NIPALS and resampling code): test labels, k-NN
distances, SIMCA Q and T² and out-of-fold labels of k-NN, SIMCA and PLS-DA
after EPO or GLSW (labels exactly, distances within 10⁻⁸, observed
5·10⁻¹⁴); bootstrap limits (percentile and BCa), sup-t bands, out-of-bag
means of EPO, GLSW and OSC + PLS pipelines refitted per replicate (with
GLSW also without external spectra, learning from the rows, where a single
fit on every row would give 6 of 40 other out-of-fold labels and limits
off by about 1), PCA
loadings after EPO (10⁻⁸, observed below 2·10⁻¹³); conformal splits,
scores and widths of CLS and k-NN regression (10⁻⁹, observed 5·10⁻¹⁵).
Cost under Node: 50–60 refitted replicates on beer 75–220 ms; at the
glucose study's shape (786 × 2729, SNV + EPO(2) + PLS 12, 50 draws) about
6 s.

<!-- uncertainty and filter completions (wave 8): end -->

## Selection workflows: screening, CovSel and rPLS, stability, what to assay next

```js
// Every combination of the stages (null skips a stage), PLS with 1-6 LV,
// cross-validated on the same folds and ranked by RMSECV and overfit ratio.
const stages = { scatter: [null, pw.snv(), pw.msc()], derivative: [null, pw.stepGrid(pw.savgol, { window: [7, 11, 15], polyOrder: 2, derivative: [1, 2] })] };
const screen = await pw.screenPLS(stages, [1, 2, 3, 4, 5, 6], cal, { method: "venetian", folds: 5 });
screen.models;            // one row per pipeline and LV count: stage labels, recipe, rmsec, rmsecv, ratio, r2CV, ..., isPareto, inSweetSpot, rank
screen.bestModelId; screen.bestEstimator; screen.elitePool; screen.thresholds; screen.summary;
const plan = pw.screeningPlan(stages).filter((row) => !(row.scatter === "MSC" && row.derivative === "None"));
await pw.screenPLS(plan, [1, 2, 3, 4], cal);  // exactly the rows of an edited plan

// Wavelength selectors that learn from the response, refitted in every fold:
pw.covSelSelector({ topK: 20 });                    // CovSel (Roger et al. 2011)
pw.recursivePLSSelector({ maxIterations: 4 });      // rPLS (Rinnan et al. 2014)
await pw.covSel(cal, { topK: 10 });                 // one panel for all responses of cal (or { responses: Y }): selectionOrder, contributions
await pw.recursivePLS(cal, { numComponents: 2 });   // weightPath, componentsUsed, converged

// Is the selection stable? 50 subsamples of 75 % of the rows.
const stability = await pw.selectionStability(pw.plsSelectionWorkflow({ numComponents: 3, topK: 40 }), cal);
stability.selectionFrequency; stability.stableIndices; stability.chanceAdjustedStability; stability.meanPairwiseJaccard;

// Which sample to assay next (iGS), or a batch of four distinct, uncertain ones.
const next = await pw.nextReferenceSample(xCal, cal, xPool, await model.predict(pool));
const batch = await pw.selectAssayBatch(cal, pool, specimenIds, { batchSize: 4 });

// Random settings and random subsets of a grid.
const settings = await pw.sampleParameters({ lambda: { type: "loguniform", lower: 1e2, upper: 1e6 } }, { numCandidates: 20 });
const random = await pw.randomSearch(factory, grid, cal, { numCandidates: 12, method: "venetian", folds: 5 });
```

These port `patworks.modelSelection.screenPLS`, `screeningPlan`,
`selectionStability`, `plsSelectionWorkflow`, `nextReferenceSample`,
`selectAssayBatch`, `sampleParameters` and `randomSearch`, and
`patworks.featureSelection.CovSelSelector` and `RecursivePLSSelector`, with
PATworks' option names in camelCase, defaults, rules and error identifiers.
Rows, variables, pipelines, models and clusters are 0-based; ranks are
1-based.

- **screenPLS** (`stages`, `components`, `dataset`, options): a stage is a
  list of options (steps, `null` or `"none"` to skip it, stepGrid and
  intervalSteps lists flattened); labels are generated as PATworks writes
  them (`SavGol(W=11,P=2,D=1)`, `AutoScale`, `VIP(TopK=40)`,
  `Interval[1100..1298](100)`, `CovSel(10)`), equal options are listed once
  and different ones with one label get `#2`. Each pipeline is fitted on all
  rows (RMSEC, R²Cal) and on every training fold (RMSECV, R²CV, bias, SEP,
  Syx, slope; with `weights`, the weighted formulas of `evaluate`); a count
  above min(rows, variables) of the calibration or a training fold fails
  for that count only; leading row-wise steps are applied once and shared
  between pipelines, everything that learns from the data (MSC, scaling,
  selectors) is fitted per fold. The ranking is runScreen's: the Pareto
  front on (RMSECV, max(1, ratio)), the sweet spot (RMSECV at most `(1 +
  rmsecvTolerance)` times the lowest, 0.05, or `"1se"`: one standard error of
  the lowest model's fold RMSEs; and ratio at most `maxRatio`, 1.25; the
  Pareto models within the limit when none qualifies), then `choose`
  ("fewest-components" or "lowest-rmsecv"). A model that failed, or fits the
  calibration rows exactly (RMSEC 0, so an infinite ratio), has `rank` null
  and no place in the elite pool. `bestEstimator` is the rank-1
  pipeline refitted on all rows; `elitePool` keeps the `topK` (25) ranked
  and the Pareto models with their out-of-fold predictions and the variables
  each kept. A selector that keeps nothing fails its pipelines
  (`patworks:modelSelection:NoVariablesSelected`). `splits` takes any design in
  place of the folds, as `gridSearch` does: every held-out appearance of a row
  counts in RMSECV and the other statistics, `"1se"` is over all splits, and
  `elitePool` has for each row its last prediction, NaN where it was never held
  out. Options: the split
  (`method`, `folds`, `blockSize`, `splitSeed`, or `splits`), `groups`, `exclude`, `labels`, `choose`,
  `rmsecvTolerance`, `maxRatio`, `topK`, `mode` ("grid" or "random"),
  `maxPipelines` (250000), `numPipelines` (500), `seed` (2300, the random draw;
  the result has it as `seed` and the folds' as `splitSeed`), `modelOptions`
  (`{ scale, algorithm }`), `refit`, `errorAction` ("record"; "error" stops at the first
  failing pipeline and throws its error, typed as its own: `FLAT_SPECTRUM` for
  a flat SNV), `weights`, `onProgress`.
- **screeningPlan** gives the pipelines as rows (`{ <stage>: label, recipe,
  steps }`, the first stage varying fastest) to filter, concatenate (stages
  in another order screen each order) or extend with columns of your own,
  which screenPLS copies to its models; `exclude: (labels, steps) => true`
  leaves combinations out.
- **screenPLSDA** is the same screen for classes: see *Steps in branches*.
- **CovSelSelector** picks exactly `topK` wavelengths (at most min(p, n -
  1)), each the largest sum of squared covariances with the centred
  responses (divided by their SD with `scaleResponses`, times
  `responseWeights`) after projecting the chosen ones out, with PATworks'
  drift guard. The step and `pw.covSel` take all responses of the dataset
  together, `pw.covSel` also others (`responses`). **RecursivePLSSelector** reweights the spectra by
  the absolute coefficients of an unscaled PLS model (`numComponents`, 2;
  its stable components) for at most `maxIterations` (8) rounds or until no
  weight moves by more than `tolerance` (1e-8), and keeps the weights of at
  least `threshold` (0.01). `fitted.selectors` gives CovSel's
  `selectionOrder` and rPLS's final `weights`.
- **selectionStability** runs a selector (`(train, context) => mask, 0-based
  indices or { supportMask }`; a mask is booleans, or a typed array such as
  `Uint8Array` of 0s and 1s, of length p; other numbers are indices, and a
  repeat counts once; a plain number array of length p of only 0s and 1s is
  refused as ambiguous) on `numResamples` (50) subsets of
  `sampleFraction` (0.75) of the rows, or whole `groups`, or the given
  `resamples`, and returns the selection frequency per variable,
  `stableIndices` (frequency at least `threshold`, 0.8), the pairwise
  Jaccard overlaps and their mean, Nogueira, Sechidis and Brown's (2018)
  chance-adjusted stability, per band with `bandGroups`, and the failures
  with `errorAction: "record"`. **plsSelectionWorkflow** is FoldPLSSelector's
  selection as such a selector (`method`, `numComponents`, `scale`,
  `threshold`, `topK`).
- **nextReferenceSample** ranks pool rows by the minimum over calibration
  specimens of the X distance times the predicted-response distance ("igs";
  "gsx", "gsy"), replicate scans averaged per `calibrationGroups` and
  `poolGroups` (lists, or names of columns); ties go to the first pool row. **selectAssayBatch** averages
  the scans of each specimen, takes a Gaussian-process predictive variance
  (kernel on spectra centred on the calibration, the median squared
  distance as length scale, `noise` 0.01) times var(y), seeds `batchSize`
  clusters at far-apart specimens and picks the most uncertain, most typical
  one of each.
- **sampleParameters** draws `numCandidates` (10) settings from
  `{ type: "uniform" | "loguniform" | "integer", lower, upper }` or
  `{ type: "categorical", values }` on MATLAB's `mt19937ar` stream from
  `seed` (2300), one draw per setting in order: PATworks' values.
  **randomSearch** evaluates `numCandidates` (min(10, candidates)) candidates
  drawn without replacement exactly as gridSearch does (`seed` is the draw's,
  `splitSeed` the kfold split's) and adds `candidateIndices` and
  `bestOriginalIndex`.

On beer (40 calibration rows, five venetian folds) the screen of SNV ×
six derivatives with 1–6 LV chooses the 15-point first derivative with 4 LV
(RMSECV 0.845 % Plato; no model meets the ratio 1.25, so the sweet spot is
the Pareto models within 5 % of the lowest RMSECV). In WebAssembly under
Node on the build VM the 18-pipeline × 8-LV screens of the check take about
0.3 s each, 15 stability subsamples of a VIP selection 35 ms; at the
glucose study's shape (786 × 2729, synthetic, five folds) a screen of 12
pipelines (none, SNV, MSC × none and three derivatives) × 10 LV takes about
15 s, CovSel(30) or rPLS inside a cross-validation 1–3 s, 20 stability
subsamples of a VIP selection 2 s, and a batch of 8 from 386 candidates
against 400 assayed spectra 3.5 s.

Checked against two references: the cases of PATworks' MATLAB tests
(`CovSelSelectorTest`, `Calibration016Test`, `ReferenceAcquisitionTest`,
`ParameterSamplingTest`, `PipelineSearchTest`, `SelectionStabilityTest`,
`PLSSelectionWorkflowTest`, `ScreeningPlanTest`: 9 CovSel, 2 rPLS, 1
assay-batch, 13 nextReferenceSample, 10 sampleParameters, 2 randomSearch,
10 selectionStability and 6 plsSelectionWorkflow cases, the plan cases, and
the screen checks of `ScreeningPlanTest` re-run on beer since its spectra
are MATLAB `randn`: every row's RMSECV equals `pw.crossValidate`'s pooled
RMSE to 10⁻¹², the choice rules, the 1-SE limit to PATworks' 10⁻¹⁰ and
10⁻¹², interval and CovSel stages, empty selections), with their tolerances
and identifiers; and an independent NumPy/SciPy/ikpls recomputation on beer
(`tools/make_selection_workflow_reference.py`: CovSel by a least-squares
projector, rPLS and the PLS scores on a deflation NIPALS, iGS and the
assay batch from their definitions, the draws from NumPy's `RandomState`,
the stability summaries, and six screens of 16–144 models with weights,
"1se", both choose rules and a VIP selector stage): every order, selection,
draw, rank, sweet spot, choice and elite pool (`topK` 25, and 7 once) equal; CovSel contributions to 10⁻¹⁴ of
the first step's (limit 10⁻⁹), rPLS weights to 2·10⁻¹³ (10⁻⁹), PLS scores to
2·10⁻¹⁴ of the largest (PATworks' 10⁻⁸), screen statistics to 8·10⁻¹² (10⁻¹⁰),
distances and variances to 4·10⁻¹⁴, natively
(`tests/selection_workflows_reference.rs`) and through the module and the
API (`tools/check_selection_workflows.mjs`, which also checks that the new
selector steps are refitted in every training fold, and that `gridSearch`
and `randomSearch` over selector candidates score each as `crossValidate`
does).

With the main line: `covSelSelector` and `recursivePLSSelector` are chain
steps like CARS, MC-UVE and SPA, so they combine with the other selectors,
the orthogonal filters and the baselines and smoothers before or after
them, end in any regression model (`pls()`, the wave-7 regressors,
`knnRegression()`, `cls()`) or SIMCA / k-NN / discriminant analysis, and
are refused where selectors are (`plsda()` pipelines, the bootstraps,
`batchMonitor`, `preprocess()`, `selectSamples`; the deletion refit takes
them).
`screenPLS` refits every orthogonal filter, selector and smoother in every
training fold. The nuisance spectra of EPO and GLSW are given with the
step and pass whole into each fold; pipelines that name the same spectra
share them. A selector with `groupField` draws whole groups of the rows it
is fitted on. `screenPLSDA` takes EPO and GLSW in the same way, and of the
selectors `spaSelector`, which learns no response, and `foldPLSSelector` with
a `plsda()` as its `supportModel`, which learns the classes of each training set.

## Classification: PLS-DA

`pw.plsda({ components, scale, algorithm })` ports
`patworks.classification.PLSDA` and ends a pipeline like `pls()`. The
classes are coded as 0/1 indicator responses (one column per class, in
sorted order) and fitted by PLS2 (IKPLS algorithm 1 or 2, mean-centred;
`scale: true` autoscales X and the indicators); each class's centroid is the
mean of its calibration scores, and a row is assigned to the class whose
centroid is nearest in plain Euclidean distance over the score columns,
taken from the differences, so that classes close together stay apart far
from the mean of the scores. As in PATworks, the predicted indicators are not used (no largest-Ŷ or 0.5
rule), the scores are not whitened, class sizes are ignored and ties go to
the first class in sorted order. `probabilities` are the softmax of minus
the distances, not calibrated probabilities; `decision` is minus the
distances, or with two classes the distance to the first class minus that
to the second.

Class labels live on the dataset beside the numeric response, as PATworks'
`SpectralData` keeps a class column apart from `Y`: `dataset.classes` (all
non-empty strings or all whole numbers, one per row: the labels PATworks'
`PLSDA` accepts) and `dataset.className`. `pw.datasets.withClasses(dataset, labels)` sets them
from a list or a function of each row (`{ id, role, reference, group,
position }`, or `references` by name with several responses); they follow the rows through `role()`, `select()`, `take()`,
`window()` and `assignRoles()`; `fromCSV` and `withReferences` read them
from a class column (see *Your own spectra (CSV)*), and `stack()` keeps them
when every dataset has them under one name and of one kind; the
instrument-file readers do not carry
them). `y` and `groups` are untouched, so a classifier can still be
validated by batch.

```js
const beer = pw.datasets.withClasses(await pw.datasets.load("beer"),
  (row) => (row.reference < 10.6 ? "low" : row.reference < 11.5 ? "medium" : "high"), { name: "extract class" });
const cal = beer.role("calibration").window(1100, 1328);
const test = beer.role("test").window(1100, 1328);
const template = pw.pipeline(pw.snv(), pw.plsda({ components: 2 }));
const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
cv.scores;               // pooled balanced accuracy with 1..2 components; cv.curve.accuracy, .mcc
const fitted = await template.fit(cal);
const predicted = await fitted.predict(test);       // labels, probabilities, decision, scores
const scored = await pw.evaluate(test, predicted);  // accuracy, balancedAccuracy, mcc, confusion, report
const search = await pw.plsdaPathSearch([[pw.snv()], [pw.msc()]], [1, 2, 3, 4, 5, 6], cal, { folds: 5 });
search.bestComponents; search.results;  search.bestEstimator;  // refitted on all of cal
```

`crossValidate` of a `plsda()` pipeline gives the out-of-fold labels with
1..`components` components (one fit per fold; MSC and scaling refitted in
every training fold), scored on all held-out rows together: `scores` (the
`scoring` metric, balanced accuracy by default), `curve` (accuracy,
balanced accuracy and MCC; an undefined MCC, such as with every row
assigned to one class, is NaN there as in PATworks' `matthewsCorrelation`
and in `evaluate`), `bestComponents` (the highest score, the fewest
components on ties) and `outOfFold`. `pw.plsdaPathSearch(candidates,
components, data, options)` ports `modelSelection.plsdaPathSearch`: every
preprocessing candidate (a list of steps, `[]` for none) with every count,
ranked by the pooled (or `aggregation: "mean-fold"`) score; a count above
what a training fold supports fails on its own; `scoreTolerance` chooses
the fewest components within that absolute difference of the best;
`weights`, `direction`, `errorAction: "record" | "error"`, `modelOptions:
{ scale, algorithm }` and `refit` as in PATworks. The split options are
those of `crossValidate` (fold ids); PATworks' advice to use stratified
folds holds; venetian blinds over rows sorted by class keep every class of
two or more rows in every training fold.

The metrics port `patworks.metrics`: `pw.accuracy`, `pw.balancedAccuracy`,
`pw.matthewsCorrelation` (Gorodkin's R_K for several classes, NaN when
undefined, where scikit-learn reports 0), `pw.confusionMatrix` (true
classes in rows) and `pw.classificationScore` (`evaluate` with every
detail: recall and one-vs-rest MCC per class), each with `weights` and
`classOrder`; `pw.classificationReport(truth, predicted, { classes })`
gives per class support, TP, FN, FP, TN, sensitivity, specificity,
precision, F1 and MCC, and the overall accuracy, balanced accuracy, macro F1
and MCC; a prediction `""`, `null` or `NaN` is "not assigned", and a
membership matrix (one list of true/false per row, one entry per class of
`classes`) is judged class model by class model, as for SIMCA. Labels are
lists of numbers or of strings; the report compares them as text (numbers
as MATLAB's `string` writes them, so an infinite prediction is the class
`"Inf"`). `pw.evaluate(data, classPredictions)` scores class predictions
against `data.classes` with all of these; plain `{ ids, labels }` objects
(predictions after a structured clone, JSON or a worker message) are scored
the same way. `pw.recipe()` of a `plsda()` template records the class name
and order instead of the response, and the class metrics.

`fitted.vip()` and `fitted.selectivityRatio()` tell which variables separate
the classes, with the options and the result of those of a `pls()` pipeline.
Both are of all classes together and do not say which class a variable speaks
for. VIP adds up what each component explains of all indicators, as PATworks
does for several responses (Wold, Johansson and Cocchi 1993); with a single
class it is NaN and keeps nothing. The ratio projects the calibration rows on
the coefficients of all classes. As the indicators of a row sum to one, these
have at most as many independent directions as there are classes less one, and
at most one per component. The port counts them so. PATworks leaves it to a cut
at 10⁻¹⁵ of the largest singular value, which rounding comes close to: one
direction of rounding too many would change the ratios altogether. With a single
class the ratio is refused (`SELECTION_FAILED`). `fitted.explainedY` is the share
of the indicators' variance that each component explains.

```js
const vip = await fitted.vip();              // vip.scores; vip.selected.axis: above 1
const sr = await fitted.selectivityRatio();  // the calibration rows, centred
const fewer = await pw.pipeline(pw.snv(), pw.vipSelector(fitted), pw.plsda({ components: 2 })).fit(cal);
```

`pw.vipSelector(fitted)` and `pw.srSelector(fitted)` keep those variables as a
pipeline step, before any model. As with a `pls()` the choice is that of the
fitted model and is not made again, so a cross-validation of such a pipeline is
refused.

`fitted.diagnostics(dataset, { confidence })` gives Hotelling T², Q and DModX of
every row with their limits, with the options and the result of that of a
`pls()` pipeline (T² of the class indicators' PLS model). A `plsda()` gives
every sample one of its classes, also a sample of none. Q shows such a sample
only where it has something that the classes have not. One that lies between the
classes, such as a blend of them, can be inside every limit. Where samples of no
class can occur, use `simca()`.

```js
const { rows, limits } = await fitted.diagnostics(test);  // rows[i].t2Ratio, qRatio: above 1 is beyond the limit
rows.filter((row) => row.beyond).map((row) => row.id);    // look at these; that a row is not among them does not prove its class
```

PATworks' `PLSDA.diagnostics` is another thing: it gives scores, class values,
the rebuilt spectra and Q, without limits. Scores are in `predict()`, Q is here;
the class values are in `sampleDiagnostics()`, one class at a time, and
`inverseTransform()` gives the rebuilt spectra.

```js
const { scores } = await fitted.transform(test);              // also in predict()
await fitted.inverseTransform(scores);                        // { X, ... }: what the model sees of these spectra, after its steps
const { xLoadings, yLoadings, coefficients, intercept, classes } = await fitted.latentVariables();
```

`coefficients` has a row for each class: a preprocessed spectrum times it, plus
its `intercept`, is the value that the PLS predicts for that class, which
PATworks calls `Coef`; the label goes by the distance of the scores and not by
it. Weights, coefficients, intercepts and scores are those of PATworks' five
cases to 2·10⁻¹⁰ (its tolerance), and all of them those of a `pls()` of the class
indicators.

Checked against PATworks' five PLS-DA cases of `models_reference.json`
(IKPLS oracle; scores, centroids, probabilities and decisions agree to
6·10⁻¹⁵, labels exactly, within its 2·10⁻¹⁰), its MCC fixture
(scikit-learn) and the cases written into `MetricsTest`,
`ClassificationMetricsTest`, `ClassificationReportTest`, `PLSModelTest`,
`PLSDAPathSearchTest` and `CrossValidationTest`; and against an independent
Python reference: an SVD-deflation PLS2 cross-checked with ikpls and
scikit-learn's `PLSRegression` + `NearestCentroid` (the scikit-learn PLS-DA
with the same rule) on iris, a synthetic set and beer classes, path
searches with refitted scaling and MSC, weights, mean-fold scores and a
tolerance, and scikit-learn's metrics: labels, ranks and the chosen
combination identical, scores within 3·10⁻¹⁵ relative, probabilities and
decisions within 5·10⁻¹⁴, metric values within 4·10⁻¹⁵, natively and
(`tools/check_plsda.mjs`) through the built module. VIP and the ratios: PATworks'
two PLS-DA cases of `ModelSelectionReferenceTest` (chemotools' numbers, within
its 10⁻⁸), and 25 models of two and three classes against a NumPy calculation,
VIP and the share a ratio stands for within 5·10⁻¹³ (limit 10⁻¹¹); the mean of
VIP² is 1, other class names change nothing, and for two classes the ratio is that of
one class's coefficients. T², Q and DModX: PATworks' three PLS-DA cases of
`OutliersReferenceTest` (within its 2·10⁻⁹), and 8 models of the beer classes
against NumPy and SciPy, calibration and new rows and six limits within
4·10⁻¹² relative (limit 10⁻⁹); behind `fittedImputerStep()` as on the filled
spectra, bit for bit. The two steps keep the same variables bit for bit, also from a recipe,
with the model of PATworks' `FoldPLSSelectorTest` among them.

### In the page: classification

The *Classes (PLS-DA)* control beside *Model* says where classes come from:
*None* (regression, the default), *Column "…"*, the study's class column (a
CSV or reference table column headed `class`, `classe`, `category` or
`label`, or a lone response column of text labels), or *Thresholds* on the
numeric response: 1–4 cut points typed in increasing order (`10.6, 11.5`; a value
on a cut point goes to the class above). Threshold classes are named from
the lowest: low, high; low, medium, high (beer's extract as in the recipe
above); low, medium-low, medium-high, high; very low, low, medium, high,
very high. The first choice of thresholds proposes the calibration
references' tertiles. The line under the control (shown once there are
classes) counts each class among the calibration rows (never the test
rows); the control adds no height to the settings while there are none. Once there are classes the
*Model* list offers **PLS-DA** (choosing a class source selects it; *None*
goes back to PLS; the select always shows the model's classes, *None* for
PLS and PCR, and the cut points are kept for a return to PLS-DA); cut
points are written with a decimal point and separated by a comma and a
space (`1,5` is refused as ambiguous); a study with class labels and no numeric response opens
as PLS-DA, with PLS and PCR unavailable. Every control is 44 px tall.

PLS-DA uses the same preprocessing chain, window, exclusions and
cross-validation design as the regression models, and every number comes
from the engine as `pw.crossValidate` and `plsda()` compute it: the
worker loads the engine's extras module on the first PLS-DA fit and runs
`plsdaPathSearch` with the page's chain over 1–10 latent variables (steps
that learn from the data refitted in every training fold; at most what the
folds allow), and fits `PlsdaModel` on the calibration rows with 10
components; the classes with k components are its class path at k (the
components are nested). The number of latent variables is chosen by the
library's rule for `crossValidate` of a `plsda()` pipeline: the highest
pooled cross-validated balanced accuracy, the fewest on ties (the tile and
the *LV* list say so; a count can still be chosen by hand, or by tapping
the curve). PLS-DA is `plsda({ scale: false, algorithm: 1 })`: the chain's
scaling is the scaling.

In PLS-DA mode the regression parts give way to: tiles of the cross-validated
balanced accuracy and accuracy (with MCC) and the test ones; the curve of
cross-validated balanced accuracy and accuracy against the latent
variables; the cross-validation and test confusion matrices (true class in
rows, the classes named alike in rows and columns, in the thresholds'
order or, for a class column, a natural order that depends on no other
label: numbers by value, "2" before "10", then text) with the classification report (support, sensitivity, specificity,
precision, F1, MCC per class; accuracy, balanced accuracy, macro F1 and MCC
overall); the model's scores on its first two latent variables, with the class
centroids, and the PCA scores, each class drawn in its own colour and
marker shape (calibration filled, test hollow, excluded grey hollow
circles, a class only test samples have a plus once test results are
shown; past eight classes the colour is grey and the shapes repeat, as the
legend says); the spectra coloured by true class (the tooltip names
it); the true and predicted class of every sample in the
selection line, the tooltips and *Table: test set predictions*; and *Table:
classification by number of latent variables*. Excluded calibration rows
are classified as new samples. The page does not show outlier
statistics or VIP for PLS-DA (a script has `diagnostics()`,
`sampleDiagnostics()` and `vip()`), and the permutation test (it shuffles the
numeric response), interval PLS and the preprocessing comparison score
regression models, so the outlier and coefficient plots, the *Sample
diagnostics* card and the *Model checks* card hide in PLS-DA mode, and a
card *Not shown for PLS-DA* says why; nothing regression-like is computed on
class codes.

Blind mode treats test classes as test outcomes: while blind, the test
rows' true classes, the test tiles, the test confusion matrix and report,
and the test columns of the exports are hidden (the test spectra are grey),
while their predicted classes show, as predictions do for regression.
Locking logs the model as `… PLS-DA with 3 LV, classes original extract cut
at 10.6, 11.5 % Plato (low, medium, high), …`, its key ending
`|m:plsda|c:cut:10.6,11.5` (`c:column` for a class column); other
thresholds are another model. The address takes `model=plsda` with
`classes=cut:10.6,11.5` or `classes=column` (a PLS-DA link without usable
classes opens PLS); saved analyses keep `settings.classes` and list
`"classes"` among the features they need (`requires`, version 4). *Reproduce this
analysis from code* labels the rows with `pw.datasets.withClasses` (or reads
the class column), cross-validates `plsda()` over 1–10 LV, fixes the count
and evaluates the test set; *Run it here* makes those calls and compares
every out-of-fold, excluded and test class, the three curves, the test
metrics and confusion matrix and the LV chosen with the page (identical, or
it says *Different results*): it runs the code shown itself, in a worker
of its own (the script cell's), never on the page, with the files the page
attached; only its last line changes, printing the results for the page to
compare. Text from files (names, units, headers) is kept on one line in the
code's comments, so it can never become code. The recipe records the `plsda` step, the class
order and `classDefinition` (the cut points and ranges, or the column).

`tools/check_wasm.mjs` holds the page's PLS-DA to `pw.crossValidate`,
`plsda()` fits and `pw.evaluate` bit for bit (curves, every class with every
count, scores, centroids, confusion matrices and reports) for four chains
with fitted steps, a baseline, derivatives, scalings, excluded rows and
variables and three split designs, an undefined MCC (NaN in both), the
recipe's 0.700, 0.667 and 0.599, a class column read from CSV, and a class
only test rows have (it changes no calibration number or class order); `tools/check_page.mjs` checks the controls,
the numbers against the API in the page, blind mode and its log, Save and
Open, an old page's refusal, links, the hidden cards and the iPad layout.

## Classification: SIMCA, KNN, discriminant analysis

Three more classifiers end a pipeline like `plsda()`, fit
`dataset.classes`, and are scored by `pw.evaluate` and the classification
metrics; `pw.knnRegression()` ends a regression pipeline.

- `pw.simca({ components = 2, scale, confidence = 0.95, rule = "both",
  predictionRule = "strict" })` ports `patworks.classification.SIMCA`: a
  PCA per class (centred, or autoscaled within the class), a Q limit
  (Jackson–Mudholkar on the residual eigenvalues, with PATworks' scaled
  chi-square fallback and numerical floor) and a T² limit
  (`A(n²−1)/(n(n−A))·F`). A row is accepted by every class whose limits it
  meets under `rule` (`"both"`, `"q"`, `"t2"`, or `"combined"`:
  `hypot(Q/Qlim, T²/T²lim) ≤ √2`), so it may fit one class, several or
  none. The strict label is the one accepting class and `null` otherwise
  (PATworks writes `""`); `"mostprobable"` always gives the nearest class.
  `components` is one count or one per class in sorted order, capped at
  the class rank, rows − 2 and variables − 1 (a warning says so); every
  class needs three rows (`TOO_FEW_SAMPLES`). Predictions carry `strict`,
  `nearest`, `membership` (a list of true/false per row, one per class),
  `rejected`, `ambiguous`, `q`, `t2`, `reducedQ`, `reducedT2`, `qLimits`
  and `t2Limits`; `fitted.classModels` holds each class's PCA and limits.
- `pw.knn({ neighbors = 5, distance = "euclidean", distanceWeight =
  "equal", scale, regularization = 0 })` ports `classification.KNN`:
  Euclidean, cosine (1 − cosine similarity) or Mahalanobis distances (the
  calibration covariance shrunk towards trace/p·I, raised along 10⁻¹⁰,
  10⁻⁸, …, 1 until well conditioned: `appliedRegularization`), equal, 1/d
  or 1/d² votes (a zero distance takes all the weight), neighbours at equal
  distance in calibration order and tied votes to the class of the nearest
  neighbour. `probabilities` are the vote shares; `fitted.neighbors(data)`
  gives each row's nearest calibration ids and distances. Rows close together
  beside a very distant one keep their order and distances where rounding would
  otherwise be as large as the distance; just above that threshold, which is
  PATworks', a distance can be off by about 1 % (seen with a row 10⁷ to 10⁸
  times further away).
  `pw.knnRegression(...)` (`regression.KNN`, same options) predicts the
  weighted mean response.
- `pw.discriminantAnalysis({ type = "linear", pooling = 0, regularization
  = 0, priors = "empirical" })` ports `classification.DiscriminantAnalysis`:
  LDA (pooled covariance, n − K divisor) or QDA (class covariances, n_k − 1),
  Friedman's blend (`pooling`) and shrinkage (`regularization`, raised
  like k-NN's when a covariance is singular, with a warning), priors
  `"empirical"`, `"uniform"` or one per class. `probabilities` are the
  posteriors, `decision` the log posterior up to a constant,
  `squaredMahalanobis` the distances to the class means; `fitted.coefficients`
  and `constants` give LDA's linear scores. Two classes at least
  (`TOO_FEW_CLASSES`).

```js
const beer = pw.datasets.withClasses(await pw.datasets.load("beer"),
  (row) => (row.reference < 10.6 ? "low" : row.reference < 11.5 ? "medium" : "high"));
const cal = beer.role("calibration").window(1100, 1328);
const test = beer.role("test").window(1100, 1328);
const simca = await pw.pipeline(pw.snv(), pw.simca({ components: 2 })).fit(cal);
const p = await simca.predict(test);   // labels (null: no class or several), membership, q, t2, ...
const scored = await pw.evaluate(test, p);  // notAssigned, accuracy (unassigned count as wrong), membershipReport
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })), cal, { folds: 5 });
cv.score; cv.metrics; cv.predictions;   // pooled accuracy; accuracy, balancedAccuracy, mcc
```

`crossValidate` of these pipelines follows PATworks' `crossValidate`: the
whole pipeline (scaling, MSC and the model) is refitted on the training
rows of every fold and the held-out rows are scored together, by accuracy
unless `scoring` says `"balancedAccuracy"` or `"mcc"`. Note the default
differs from a `plsda()` pipeline's, which follows `plsdaPathSearch` and
scores balanced accuracy: every result names its metric in `cv.scoring`,
and `recipe()` records it as `validation.scoring` (with that metric first
in `evaluation.metrics`). It returns `score`, `foldScores`, `meanScore`,
`metrics` and the out-of-fold `predictions` (for SIMCA with the membership
in the classes of all rows, and the counts `notAssigned`, `ambiguous` and
`rejected`; when most rows are not assigned a warning points to
`predictionRule: "mostprobable"` and the membership report). A fold whose
training rows cannot fit the model fails naming the fold. For
`knnRegression()` it returns the out-of-fold `predictions` and `rmse`;
`gridSearch`, `permutationTest` and `nestedValidate` take all four, refitted
on every training fold as `crossValidate` refits them, the classifiers scored
by their labels; `correctBias` takes `knnRegression()` pipelines, and refuses
the classifiers, which have no bias. The selectors that learn from a response (CARS,
MC-UVE, CovSel, rPLS, interval and fold PLS) are refused in `simca()`,
`knn()` and `discriminantAnalysis()` pipelines (`UNSUPPORTED_PIPELINE`):
PATworks gives a classifier pipeline's steps the class labels, which they
refuse; `spaSelector` stays, and `foldPLSSelector` with a `plsda()` as its
`supportModel` learns the classes.
`evaluate` of predictions with a label not assigned compares the labels as
text with `""` as one more class, as PATworks scores SIMCA's string labels
(so the confusion matrix has a `""` column and the MCC counts it), and
gives `notAssigned`; with SIMCA's membership it adds `membershipReport`,
each class model judged on its own (`classificationReport` in membership
form). `recipe()` records these steps with every option resolved.

Checked (`tools/check_classifiers.mjs`, and natively by
`tests/classifiers_patworks.rs` and `tests/classifiers_reference.rs`)
against PATworks' test cases, copied by
`tools/extract_classifiers_fixtures.py` (PATworks ships no numeric fixture
for these classes): `NativeClassifiersTest`'s SIMCA cases (class centres
accepted, a far point rejected, an ambiguous sample, a rank-one class, the
T² limit (35/30)·6.6079 to 4·10⁻¹⁶ and its eigenvalue, limits unchanged by
rescaling by 10⁸⁰ and 10⁻⁸⁰, most-probable labels, error identifiers),
every number of `KNNAndDiscriminantTest.votesWeightsAndTies` (to 10⁻¹⁴),
`ClassificationReportTest`'s SIMCA membership on iris, and the properties
`KNNAndDiscriminantTest` asserts on MATLAB `randn` data, which cannot be
reproduced here, on iris and deterministic data instead (1-NN reproduces
the labels; two-class LDA is Fisher's discriminant to 10⁻¹⁶; QDA
posteriors are normalised Gaussian densities; `pooling: 1` is LDA;
singular covariances are shrunk). And against an independent NumPy/SciPy
reference (`tools/make_classifiers_reference.py`, from the definitions;
k-NN cross-checked with scikit-learn's `KNeighborsClassifier` and
`KNeighborsRegressor`, QDA with `QuadraticDiscriminantAnalysis` and
`scipy.stats.multivariate_normal`) on iris, a synthetic set with an
unknown class and beer: 10 SIMCA, 10 k-NN, 3 k-NN regression and 11
discriminant cases (among them the scaled chi-square Q-limit fallback on
the full beer spectrum, the n − 2 component cap, exact ties between two
identical classes, which go to the first, and QDA with a one-row class),
and 6 cross-validations with autoscaling refitted in every fold; k-NN's
1e-12 vote-tie tolerance is pinned by votes equal in exact arithmetic but
one ulp apart after rounding. Labels, memberships, components, neighbours, shrinkage and
out-of-fold labels are identical; SIMCA limits, Q and T² agree to 5·10⁻¹⁴
relative, k-NN distances and vote shares to 2·10⁻¹¹ (scipy does not
expand the square), discriminant scores and posteriors to 2·10⁻¹⁴, and to
3·10⁻⁵ where a 115-variable covariance was shrunk by only 10⁻¹⁰ (condition
near 10¹², PATworks' limit), cross-validated metrics to 10⁻¹⁶.

SIMCA's strict rule can leave most rows unassigned when classes overlap:
on glucose cut into tertiles (below), 3-component class models accept 608
of 786 rows into several classes and 28 into none out of fold, so the
strict accuracy is 0.149 (117 of the 150 assigned rows are right), while
the nearest class (`"mostprobable"`) is right for 0.682.

Timings (Node, shared VM, through the pipeline with SNV unless said):
on beer (40 × 115) each fit or prediction takes under 1 ms and a 5-fold
cross-validation 2–8 ms. At the glucose study's size (786 × 2729, classes
by tertile), SIMCA with 3 components fits in 1.3 s, predicts all rows in
0.16 s and cross-validates (5 folds, refitted per fold) in 3.7 s; k-NN fits
in 0.1 s, predicts all 786 rows in 1.2 s (one neighbour search, about
1.7·10⁹ multiply-adds) and cross-validates in 1.4 s. Discriminant analysis
costs O(n p²) to form the covariances, O(p³) per Cholesky attempt of the
shrinkage ladder and O(m p²) per class to predict, so it is slow on full
spectra: at 2729 variables LDA fits in about 9 s, predicts the 786 rows in
12–13 s and cross-validates in 46 s; QDA (one covariance per class) fits
in 16 s and predicts in 11 s. Both need shrinkage there (p > n), so use a
window or PCA/PLS scores: QDA on 200 variables of glucose fits in 30 ms.

## Save and open

*Save analysis* offers a JSON file for download (on an iPad, Safari asks
first and saves to Downloads in Files by default):
the settings, the script, the selected beer, the blind-mode log, the
curation and its log, the study's
SHA-256 (and, for JCAMP-DX or SPC files with a table, their names), the app
and build ids, and every cross-validation and test
prediction at full precision (while blind, without the test RMSEP, bias and
R²). *Open analysis…* restores it (a recipe is opened with *Open recipe…*, see
*Open a recipe in the page*), refits, and reports whether every saved
prediction still matches, naming both builds if they differ, and lists any
setting it ignored as invalid. A file made from another revision of the data
is refused, and so is one whose settings cannot be fitted (nothing changes).
An opened script is not run until you press *Run*. The *Calibration transfer* card's secondary spectra and results are not saved (see *In the page: calibration transfer*). The blind-mode log and the
curation log of a file are merged with the browser's; they only grow.

The file (`"schema": "patworks.analysis"`):

| Field | |
| --- | --- |
| `version` | 1, or 2 when the file carries any curation: samples or variables excluded, a curation log entry, or a blind-mode entry about curation; 3 when the model is PCR or the chain has a step a page before the preprocessing card cannot fit (a baseline, EMSC, RNV, smoothing, an SG order other than 2, Norris–Williams, a scaling), whether curated or not; 4 when the model is PLS-DA, or when the chain has a step the first card did not have (a spike filter, the linear baseline, a band, peak, vector or range normalisation, Whittaker, the moving mean), or the calibration/test split was chosen in the page (`split`), or the van der Voet rule chose the count, or the study has batches (`batches`), or gaps were filled at opening (`gaps`), or the steps are those of a recipe (`recipe`). A page that does not know curation refuses a version 2 file, a page that does not know the card or PCR a version 3 file, and a page with the first card a version 4 file ("not a saved analysis of a version this page reads"), instead of fitting another model or dropping the log (given the same file as version 3, that page would ignore the chain as invalid and fit its own). This page reads all four. A file of a later format than 4 gets a sentence of its own ("was saved by a newer version of this page (format 5). Open it with the page online, so that it updates"), here and in the Monitoring view. |
| `requires` | From version 4 on: the features beyond version 3 the file needs, so that versions need not be numbered per feature. `"later-preprocessing"` names the steps of version 4, `"split"` a split chosen in the page, `"van-der-voet"` a count chosen by the van der Voet rule (`lv` is `vandervoet`), `"batches"` a study with batches, `"filled-gaps"` spectra whose gaps were filled at opening (`gaps`), `"column-choice"` columns that the person chose (`read`), `"recipe"` the steps of a recipe the controls cannot show (`settings.preprocess` is `recipe`, and `settings.recipe` holds `name`, `steps` and `model`; `settings.model` is then `pls`, `pcr`, `plsda` or the step of the recipe's model, `simca` for one; a file with one and not the other is refused), `"classes"` PLS-DA or another classifier of a recipe, and its class definition (a version 4 file without `"classes"` is a regression analysis; one whose settings use PLS-DA or classes without listing it is refused, as is one whose classes this page cannot use, and a file of version 1 to 3 with PLS-DA or classes) (a file whose `split` and `requires` disagree is refused). A page opens a version 4 (or later) file only when it knows every name; otherwise it says which it lacks ("needs a newer version of this page"), and a file of version 4 without the list is refused too. From version 4 on, a `model` or `preprocess` a page cannot read also refuses the file, rather than being ignored as invalid: an earlier build (an offline copy, say) must not fit another model in its place. |
| `split` | From version 4, with `split` in `requires`: `method` (`kennard-stone`, `duplex`), `space` (`file`, `model`, `scores`), `count` (rows selected for calibration), `testIds` (in the file's order), `notCandidates` (the excluded rows left out), `scale`, and for `model` and `scores` the `preprocess` token, `from`, `to` and kept `ranges`, for `scores` `components` and `solver`; then `key`, `appliedAt`, `afterTestResultsSeen`, `chosenAgain`, `previewed` and `byOpening`. It opens only on that split (see *In the page: choosing the split*); a file of version 1–3 with one is refused. |
| `batches` | From version 4, with `batches` in `requires`; only for a study with batches. `source` (`kind`: `column`, also for one of the sample information chosen in the page, or `none` when the person set them aside; and the `column`), `readOptions` (`{ group }` when the person named the column), `name`, `labels` (the batch of every sample, by id), `whole` (the folds keep batches whole), `unit` (`batch`, `row`, `mean`), `reason` (why the folds split batches, or null), `split` (how many they split) and `scores.rmsecv` in the three units. The `settings` hold the design (`cvMethod`, `folds`, `seed`) and `results.foldIds` its folds; `results.rmsecv` and `results.statistics` give every row the same weight. |
| `gaps` | From version 4, with `filled-gaps` in `requires`: `filled` (`interpolate`), `count` (points filled), `spectra` (how many had one), `longest` (points in a row) and `ends` (points left out at both ends of the axis, `[0, 2]`). The gaps are filled again when the spectra are opened; a file with another `count`, `spectra` or `ends` is refused, as is one without `gaps` for spectra that were filled. |
| `read` | From version 4, with `column-choice` in `requires`: what the columns of the file (or of its table) are, by their headers. `response`, `group` and `classes` (null for none), `samples`, `other` and `leftOut` (lists). Written when the reference values or classes had to be named, or a column is kept; not when only the batches were (`batches.readOptions`). It opens only where `response` and `classes` are the same; a file without it only on the study that the page opens without a choice. |
| `settings` | `preprocess` (the chain's token), `model` (`pls`, `pcr` or `plsda`; a file without it is PLS), `classes` (with `plsda` only: `column` or `cut:a,b,…`), `from`, `to`, `cvMethod`, `folds`, `seed`, `lv`, `lvKept` (only as `true`: the number in `lv` came from the blind-mode log, not chosen by hand; older pages ignore it), `numComponents`, `pcX`, `pcY`, `view`, `showTest`; and `excluded` (`[{ id, reason, at }]`, calibration rows left out, in calibration order) and `excludedRanges` (`[[low, high], …]` in axis units, inclusive). |
| `curation.log` | `[{ at, seq, action, id or range, reason, testSeen, file?, mac, imported? }]`, `action` one of `excluded`, `restored`, `variables excluded`, `variables restored` (and, in a split's log, `split applied` and `split left` with `split` and `to`); `file` when the change was made by opening that file; `mac` the signature of the browser that recorded it; `imported` (with `conflict`, `ahead`) on entries copied from another file. Blind-mode entries (`blind.exposures`) carry `seq`, `mac` and the same provenance fields. |
| `results` | `rmsecv`, `foldIds` and `outOfFoldPredictions` of the calibration rows in the model; with exclusions `excludedIds` and `excludedPredictions` (as new samples); `testPredictions`; `rmsep`, `biasTest`, `r2Test` unless blind; `statistics` (n, RMSE, bias, SEP, R², reference SD and RPD of `calibration`, `crossValidation` and, unless blind, `test`; an infinite RPD, of a zero error, is null). PLS-DA: `balancedAccuracyCv`, `accuracyCv`, `foldIds`, `outOfFoldClasses`, with exclusions `excludedIds` and `excludedClasses` (null: none), `testClasses` (predicted), and unless blind `testAccuracy`, `testBalancedAccuracy`, `testMcc`; opening compares every class. |

A file without `excluded` (every file of version 1, such as those saved
before curation existed) describes a model without exclusions: opening it
replaces the exclusions on screen (the status line says so; the curation log
keeps them). Unknown ids among `excluded` are ignored and named; reasons are
cut to one line of at most 200 characters.

## Export

*Export: predictions, outliers, coefficients, PCA (CSV)* (under the plots;
*Sample diagnostics* also from its card) makes each file on the device and offers it as a download through a Blob URL
(`<a download>`, which Safari on iPadOS 13 and later saves to Files after
asking); nothing is uploaded. Every CSV file has one header line, then one
row per sample (calibration in study order, then test) or per variable;
numbers are written at full precision as the shortest text that reads back
as the same double (JavaScript's `String(number)`), a value that does not
exist is an empty cell, flags are `1` or `0`, and text cells are quoted as RFC
4180 says. The file name carries the study, the preprocessing, the number of
latent variables (`-4lv`; for PCR `-pcr-4pc`), the window, the validation, `-excluded<n>` and
`-variables` when curated, `-blind` and the build. A text cell (an id, a
reason) that a spreadsheet would read as a formula, because it starts with
`=`, `+`, `-`, `@`, a tab or a carriage return, is written with a leading
apostrophe (`'=1+2`, `'-1+2`, `'@cmd`), as the OWASP guidance on CSV
injection says, so Excel shows it as text. A signed plain number is no
formula: ids such as `-3` and `+0.5` are written as they are written. The
apostrophe is part of the cell for every other reader (pandas, R): an id
`-1+2` reads back as `'-1+2` and no longer matches the id in the generated
script, the recipe or `excludedPredictions`. A text cell that itself starts
with an apostrophe gets one more (`'x` is written `''x`). To undo it, remove
the first character of a text cell only where it is an apostrophe followed by
`=`, `+`, `-`, `@`, a tab, a carriage return or another apostrophe; every
other cell is as it was. These files are
tables of results, for a CSV reader or a spreadsheet; `pw.datasets.fromCSV`
reads spectra and cannot read them. Number columns are never changed. A flag (`t2_beyond`, `q_beyond`,
`beyond_limit`) is empty when the value or its limit does not exist, and an
excluded sample without a prediction says `not predicted`. The model is the one on
screen (*Model*: PLS or PCR, and its components); T² and Q are the outlier panel's (95 %).
`<unit>` is the response unit as a suffix (`_pct_plato` for beer, nothing
without a unit) and `<axis>` the axis and its unit (`wavelength_nm` for beer).

| File | Columns |
| --- | --- |
| Predictions (also *Download every prediction* under the test table) | `id`, `role`, `source_row`, `fold` (empty unless cross-validated), `measured<unit>`, `predicted<unit>`, `prediction` (`cross-validation`, `new sample` for an excluded row, `external` for a test row), `residual<unit>` (predicted − measured), `share_of_test_sse`, `excluded`, `exclusion_reason`, `t2`, `t2_limit`, `t2_beyond`, `q`, `q_limit`, `q_beyond`. The first nine are the columns this file always had. While blind, test `measured`, `residual` and `share` are empty. PLS-DA appends `true_class`, `predicted_class`, `correct` (1 or 0), leaves `predicted`, `residual`, `share` and T²/Q empty, and while blind leaves the test rows' `measured`, `true_class` and `correct` empty; the file name says `-plsda-3lv-`. For a study with batches the next column, after those of PLS-DA, is `batch`. For a file whose columns were chosen ([Files with several columns](#files-with-several-columns)) the last ones are its sample information and other reference values, as the file writes them (with a decimal point) and under its headers (`fold_1` where the page has a `fold`); not the columns that hold hidden test results. (Outlier statistics, coefficients and Sample diagnostics are not offered for PLS-DA.) |
| Model statistics | `set` (`calibration`, `cross-validation`, and `test` unless blind), `n`, `reference_sd<unit>`, `rmse<unit>`, `bias<unit>`, `sep<unit>`, `r2`, `rpd_name` (`RPDC`, `RPDCV`, `RPDP`), `rpd_sd_over_rmse` (`Inf` for a zero error). Not for PLS-DA. |
| Compare leaderboard (from *Model checks*) | `rank`, `preprocessing`, `preprocessing_token`, `model`, `components`, `rmsecv`, `rmsec`, `r2cv`, `bias_cv`, `reference_sd`, `rpdcv_sd_over_rmse`, `rule`, `status`, `message`, `unit`. |
| Outlier statistics | `id`, `role`, `excluded`, `cohort` (`calibration` for a row of the model, `new` for test and excluded rows, as `fitted.diagnostics` says), `t2`, `t2_limit`, `t2_ratio`, `q`, `q_limit`, `q_ratio`, `dmodx`, `dmodx_limit`, `dmodx_ratio`, `beyond_limit` (T² or Q beyond its limit). The T² limit is the calibration-row one for the model's rows and the new-row one otherwise; Q's is Jackson–Mudholkar. For a study with batches the next column is `batch`, and the columns of the file follow as in the predictions. |
| Batches (only for a study with batches) | `batch`, `set` (`calibration` or `test`; a batch in both has two lines), `rows` (in the model, or in the test set), `excluded_rows`, `folds` (the folds that hold its rows out, separated by spaces, numbered as in the predictions; empty for the test set), `split_across_folds` (1 or 0, calibration only), `shared_with_calibration` (1 or 0, test only), `error` (`RMSECV` or `RMSEP`), `rmse<unit>`, `bias<unit>` (predicted − measured), at the model's component count. Empty errors: a batch without a row in the model, and the test batches while blind. PLS-DA has `correct` (rows whose class is predicted right) in place of the last three. |
| Sample diagnostics | `id`, `role`, `excluded`, `cohort` (as in Outlier statistics), `components` (those the diagnostics use: the model's stable ones), `leverage`, `studentized_residual`, `studentized_limit` (2), `studentized_beyond` (its absolute value above the limit), `cooks_distance`, `cooks_limit` (4/N), `cooks_beyond` (the three Cook columns are empty for test and excluded rows), `t2`, `t2_limit`, `t2_beyond`, `q`, `q_limit`, `q_beyond`, `dmodx`, `dmodx_limit`, `dmodx_beyond`, `triage` (PATworks' archetype: `inlier`, `good-leverage`, `spectral-residual`, `influential-assay-suspect`, `not-assessed`). The Sample diagnostics card's numbers (computed when the card is opened or the file is first asked for: tap *Sample diagnostics* again once they are ready). While blind, test `studentized_residual`, `studentized_beyond` and `triage` are empty (the references were not used). A row the preprocessing could not score is empty after `components`. |
| Coefficients and VIP | `<axis>`, `source_column` (1-based column of the study's spectra), `coefficient` (applies to the preprocessed spectra), `vip` (over the model's components), `vip_above_1`, `intercept` (the same on every row). One row per variable that reaches the model. VIP is a PLS measure: for PCR both VIP columns are empty. |
| PCA scores | `id`, `role`, `excluded`, `cohort`, `pc1` … `pc6` (fewer when the calibration set is small), `t2`, `q` (of the PCA, with its components). The PCA is fitted on the preprocessed calibration rows of the model; test and excluded rows are projected. |
| PCA loadings | `<axis>`, `source_column`, `mean` (the preprocessed calibration mean the scores are centred on), `pc1` … `pc6`. |
| Recipe (JSON) | The recipe under *Reproduce this analysis from code*: every step resolved (with the `RangeSelector` of excluded variables), the split, `selection.excluded` (ids and reasons) and `input.excludedRanges`, and while the blind-mode log runs, its entries. |

<!-- wave 9 export: start -->
## A fitted model as Python source

`pw.exportModel(fitted)` turns a fitted PLS, PCR, MLR, LS-SVM, SVR or SVMDA
pipeline, a fitted `pw.pca()` or `pw.fitSteps()`, into one Python file that predicts without this engine, and
`pw.exportBundle(fitted, probes)` adds a manifest, the probes with their
expected results and a verifier (PATworks 004e1f4's `patworks.io.exportModel`
and `exportBundle`). Both return text; nothing is written or uploaded. The
source needs Python 3.8 or later and only its standard library. The two are in
`web/model-export.js`, which loads with the first call; that call works on the
model and the data as they were when it was made. Dispose of a pipeline only
once `exportBundle` has answered, or at least not in the turn of the call: the
bundle predicts the probes before it reads the model, so it is then refused
(`STALE_HANDLE`), by the first call as by a later one.

```js
const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const { source, report } = await pw.exportModel(fitted, { filename: "beer_model.py" });
const { files, manifest } = await pw.exportBundle(fitted, test, { calibration: cal, modelID: "beer-2026-01" });
// files: Calibration.py, verify.py, manifest.json, README.md, reference.tsv
// (and nonfinite.tsv when the pipeline accepts missing values)
const { source: checked } = await pw.exportModel(fitted, { alignment: "strict" });
// predict(row, {"XAxis": [...], "XAxisUnits": "nm"}): refuses a row on another axis
```

`import beer_model; beer_model.predict(row)` takes one raw spectrum on the
training axis and returns a list with one number, or one for each response of a
model of [several](#several-responses), in the order of `report.responseNames`;
`predict_many(rows)` takes several rows. `python3 verify.py`, in the bundle's
folder, repeats every probe and fails when a number differs by more than
`absTol` + `relTol` x |expected| (1e-10 each by default) or a flag differs at
all.

| Option | Meaning |
| --- | --- |
| `filename` (exportModel) | `<identifier>.py`; names of the modules the source imports and Python keywords are refused |
| `language` | `"python"`; `"java"` is refused: it is left out |
| `calibration` | the pipeline's own calibration rows, in order (after `missingY: "omit"` those with every reference, `cal.whereReferences()`): adds `assess(row)` with T², Q, leverage, their limits, three flags and `outside_domain` (any of the three). PLS, PCR and PCA only |
| `limitMethod` | the T² and Q limits of `assess`: `"parametric"` (default), those `fitted.diagnostics()` and the page apply to a new spectrum, or `"percentile"`, from the calibration rows' own distances. Needs `calibration` |
| `confidence` | the confidence of the three limits (0.95). Needs `calibration` |
| `alignment` | what the program asks about the axis of each row: `"positional"` (default, as PATworks without a FeatureSchema step) nothing, `"strict"` that it is the axis of the calibration, or `"reorder"` that it is once the channels are put in the order of the calibration. See *The axis of a row* |
| `axisTolerance` | how far a coordinate may lie from that of the calibration, in units of the axis (0: not at all). Less than half the distance of two channels; needs `alignment` |
| `modelID` (exportBundle) | text for the manifest |
| `absTol`, `relTol` (exportBundle) | the tolerance written into `verify.py` |
| `allowTrainingData` | PATworks' disclosure guard: without it a model that must carry training spectra (LS-SVM, SVR or SVMDA with another kernel than the linear one) is refused as `TRAINING_DATA_EXPORT`. See *Support vector machines* |
| `allowNonconvergedEM` | export a `pls()` whose `missingX: "em"` imputation did not converge; without it that is refused as `NONCONVERGED_EM` |

**The axis of a row.** A positional program takes 926 numbers and cannot know
that they come from high to low, from an instrument with another axis, or in
cm⁻¹: it answers with a number that means nothing. With `alignment: "strict"`
its functions are `predict(row, metadata)`, `predict_many(rows, metadata)` and
`assess(row, metadata)`, `metadata = {"XAxis": [...], "XAxisUnits": "nm"}`, and a
row with another header is refused with PATworks' name first:
`FeatureAxis` (another axis or order, a coordinate twice or missing),
`FeatureUnits`, `MissingFeatureMetadata`. `"reorder"` accepts the channels in any
order. The unit is asked for where the data had one, and compared letter by
letter. In a bundle `invalid-header.tsv` and `reversed.tsv` let `verify.py` prove
it, each tried here first with `pw.featureSchema()`; `metadata` is no option of
`exportBundle`, as the header is the model's own axis. Nothing is interpolated:
bring a spectrum on another axis onto the model's before the call. Neither can
see values that were exchanged under an unchanged axis.

**The scores of a PCA.** A fitted `pw.pca()`, and `pw.fitSteps([...])` that end
in `pca()`, give `transform(row)` and `transform_many(rows)`, the scores of
`fitted.transform()` (with `whiten: true` divided by their standard deviations), in the
place of `predict`; `report.operation` says which. With `calibration`,
`assess(row)` adds T², Q and leverage of the scores that are not whitened.
Whitening of a component that hardly varies beside the size of the spectra is
refused, with the advice to take fewer.

**Preprocessing alone.** `pw.fitSteps([...])` that end in another step give
`transform(row)` and `transform_many(rows)` too, here the spectrum as the last step
leaves it, as PATworks writes a Pipeline or a transformer without a model.
`report.outputAxis`, and `OutputAxis` in `manifest.json` (not in PATworks), say
at which wavelength each output stands; bands and other computed features stand
at none. There are no limits (`calibration` is refused, `UNSUPPORTED_MODEL`). A
step fitted by `fitStep()` or `groupCenter()` keeps no spectra to check a program
on: fit it with `fitSteps([step], dataset)` (of the group centering only
`mode: "centroid"` can be exported). One that learns from reference values
(OSC, EISC, a PLS selector) is exported with the model behind it.

**Support vector machines.** `lssvm()`, `svr()` and `svmda()` with
`kernel: "linear"` (the default of `svmda()` alone) are exported as one weight for
each channel, or one for each channel and pair of classes, and hold no spectrum. With any other kernel a prediction
is a sum over calibration spectra: **every one** with `lssvm()`, those that support a
machine with the others. These (after the steps and
autoscaled, from which the spectra can be computed back) are then in the file: it is
refused (`TRAINING_DATA_EXPORT`) until you say `allowTrainingData: true`.
`report.svm`, `SVM` in `manifest.json` and the bundle's README say which of the two
was written. A machine whose solver stopped before it was done is refused
(`NOT_CONVERGED`), with the advice of its own warning: more steps where it came to their limit,
`solver: "wss2"` where PATworks' own found no step any more. The file has 19 bytes for each value: 0.7 MB for 40 beers of 926
channels, 12 MB for 600 spectra of 1000. There are no limits for `assess()`, as in
PATworks (`UNSUPPORTED_MODEL`). A model with a very large `gamma` can be a small
difference of large terms and is then refused as ill-conditioned.

A classifier, `svmda()`, gives `decision(row)`, the `decision` of
`fitted.predict()` with a value for each class in the order of
`report.svm.classes`, `decision_many(rows)`, and `classify(row)`, the name of the
class with the largest. The names of the classes are in the source as hexadecimal
digits, as the unit is, and in `manifest.json` as text. A model made with
`probability: true` is exported without its probabilities, as in PATworks. A vote
changes sides on the boundary between two classes, so a calibration spectrum that
lies on it to rounding stops the export, and the message names the two classes.

**After an imputation.** A `pls()` or a `pca()` fitted with `missingX: "em"` is exported as
the model it is, and its code refuses NaN. If the imputation did not
converge, the export is refused (`NONCONVERGED_EM`) unless
`allowNonconvergedEM: true`; `report.em` and `EM` in `manifest.json` say how it
went. `calibration` rows may keep NaN exactly where the fit imputed.

**What can be exported.** `pls` (every algorithm), `pcr`, `mlr`, `lssvm`, `svr` and `svmda` (every kernel) and `pca` after any
of: SNV, MSC (mean or median, weights), EMSC (with every option), the polynomial
(`detrend()`, with `indices`), linear, constant and reference baselines, the
baselines fitted to each spectrum (AsLS, AirPLS, ArPLS, with the default solver),
WhittakerFilter with one lambda for all spectra (a number, or `"gcv"`/`"cv"` with
`lambdaScope: "calibration"`), PSplineSmoother with one lambda in the same way,
GaussianSmoother, LOWESSSmoother without robust rounds, ModifiedSincFilter,
SIMCADerivative, MedianFilter, HampelFilter, SplineBaseline, TopHatBaseline,
SNIPBaseline, RubberbandBaseline, IModPolyBaseline, BackgroundFit (one
background, with a polynomial or no baseline), WaveletDenoiser, EISC, OPLEC, VSN, PoissonScaler,
SpectralBandFeatures (the names of the bands are not in the file), the
orthogonal filters (EPO, GLSW, DirectOrthogonalization, OPLSFilter, OSC, also
where they learned from several responses; those that learn from the reference
values before a regression), the
norms and the range (VectorNormalizer, RangeNormalizer), a peak or a band
(PeakNormalizer, BandNormalizer), SubsetSNV, CenteredVectorNormalizer, PQN, RNV,
IntensityConverter, NonNegativeClip, MinMaxScaler,
Savitzky–Golay, Norris–Williams,
MeanFilter, `pca()` before the model, MeanCenter, StandardScaler, ParetoScaler, VastScaler,
BlockScaler, GroupCenter in "centroid" mode, RangeSelector, IndexSelector,
every fitted variable selector, and a FittedImputer as the first step.
Any other step, such as BEADS (take another baseline) or FeatureModeScaler, is refused by name and position
(`UNSUPPORTED_EXPORT`, "Step 2 (FeatureModeScaler) cannot be exported. No steps have
been skipped."), as are
Savitzky–Golay and ModifiedSincFilter across samples, GroupCenter within groups (it needs the
batch's other rows) and an imputer that is not first. A model is exported
whole or not at all.

A model must also compute in Python what it computes here. Before anything is
returned, the whole exported program is run on the unprocessed calibration
rows and compared with the engine: the predictions, and with `calibration`
also T², Q and leverage, within 1e-10 + 1e-10 x the largest value of the
kind; for the predictions a quarter of that, as a margin for rows not tried.
Rows that agree are not enough where rounding is amplified, so every row is
run once more (at least 64 runs) with a random rounding in each step, and
that may not move a prediction further than the same quarter. A model that
fails is refused: `UNSUPPORTED_EXPORT` ("too ill-conditioned to export", with
the cause), or `UNSUPPORTED_MODEL` when only the distances fail. Five things
cause it:

- MLR on channels that SNV or MSC has made collinear: six beer channels, then
  SNV, then MLR gives coefficients near 1e14 and predictions that two correct
  programs round 0.4 apart, while SNV first and then the six channels is
  exported.
- A scaler on a variable that is constant to rounding, such as the derivative
  where every spectrum is flat, each at a level of its own: StandardScaler
  divides what rounding leaves there (about 1e-16) by its own size. The
  message names the variable. Select it away before the scaler. (The ends of a
  mirrored derivative are exactly 0, here and in the exported source.)
- A small signal on a baseline of about 1e5 or more, before steps that round
  each variable on its own. Subtract the baseline before fitting.
- A smooth curve (AsLS, AirPLS, ArPLS, WhittakerFilter, PSplineSmoother) with a lambda of some
  thousands or more after a step that computes, such as SNV: solving for the
  curve carries about lambda times the rounding of its input. Put it first.
- A filter that decides value by value (HampelFilter, WaveletDenoiser, the peak of
  a band) after a step that computes, where a calibration value lies on the limit of
  its rule. With `thresholdRule: "hard"` and `threshold: "sure"` one always does, as
  that threshold is one of the numbers it is compared with. Put it first.

A smooth curve as the first step, or behind a selection or an imputer, is
exported at any lambda, as the program then has the bits of the engine: it does
the same operations in the same order, with an exponential of its own, since
that of Python differs in the last digit from one computer to another. On the
beers the corrected spectra are equal bit for bit up to a lambda of 1e8. A row
that an earlier step has computed on may lie on the limit of the rule that ends
the rounds; Python can then stop one round before or after the page, and only
the rows that were tried are known not to. The filters that decide have the engine's
bits in the same way. IModPolyBaseline and BackgroundFit have its numbers only. For
BackgroundFit that is enough, as a channel that rounding could give another weight lies
on its curve; a row on the limit of what IModPolyBaseline takes for a peak, or of its
last round, can come out otherwise in Python, and the README of the bundle says so.

The rows are those of the fit, which the fitted pipeline refers to (not a
copy) until `dispose()`; if their values were edited in place since, the
export is refused (`NOT_CALIBRATION`) unless `calibration` brings them. The
numbers of the steps come from those rows too: the module that starts the page
does not know what a program needs of a step, so the export fits the steps once
more in the extras module, which is the same code and gives the same bits, and
the comparison above is with the model as it was fitted. This holds for MLR too. It is a test,
not a proof: a new row far from the calibration rows, such as one whose MSC
slope is nearly zero, can still round further apart, and only `exportBundle`
checks the rows you give it. In 14,643 random pipelines of up to three steps
on baselines from 0 to 1e6, 12,643 were exported and one of them missed the
full tolerance on a new row, by a factor 1.3.

**Rows it refuses.** As the engine: a wrong number of values, anything that
is not a real number (text, `None`, `True`), NaN and ±Inf, an intermediate
result that overflows, and a flat spectrum before SNV, MSC or EMSC. One case
more: of a flat scan, a baseline leaves only rounding, which the program sets to
0, so that SNV after it refuses the scan. Here `detrend()` before `snv()` can
answer with a number that means nothing (see *Flat spectra*), and so can `asls()`,
`airpls()`, `arpls()`, `splineBaseline()`, `topHatBaseline()`, `snipBaseline()` or
`rubberband()` or `imodpolyBaseline()`: of a straight line the program leaves exactly 0. A
normalisation without a divisor (the norm of zeros, the range of a flat scan)
refuses the row too, but for a peak or band that is only rounding: there the
row stays as it is, in the program as here and in PATworks. **After a baseline the
two can then differ**: of a flat scan or a straight line the program has zeros,
which `peakNormalize()` and `bandNormalize()` leave as they are, while this page, like
PATworks' steps, still has the rounding that a baseline such as `arpls()` leaves and divides it by itself. Both answer,
with different numbers (on beers after `arpls()`, `bandNormalize()` and PCR(3) a scan of 0.7
everywhere gives 12.1 here and 12.5 in Python), and neither means anything. The program is
stricter than this engine with two rows whose prediction means nothing: a
reflectance or transmittance of 0 or less (or a negative Kubelka-Munk value),
as PATworks' program, and a row for RNV whose lowest values are all one number,
unless its `epsilon` is large beside the rounding of that number. It cannot see that the lowest values are
rounding that an earlier step left: after a derivative of a spectrum with plateaus, RNV
divides by the spread of that rounding, and Python and the page can give different
numbers, neither with a meaning. Both refuse a row
for EISC that is only a baseline and constituents, such as a flat scan. A calibration
row of these kinds stops the export, which names it, and so does one of which a baseline
leaves only rounding, where that shows in its prediction. When the
pipeline starts with a FittedImputer, NaN marks a missing channel and
passes; Inf never does, and `nonfinite.tsv` lets `verify.py` prove it.

**The probes.** Any rows on the training axis (a dataset or an array of
rows). Before a bundle is returned, its arithmetic is run on every probe and
compared as `verify.py` will: every prediction and, with `calibration`, T², Q,
leverage and their flags. A difference beyond the tolerance is refused as
`INVALID_PROBES`, and so is a probe on a limit to rounding, whose flag could
turn either way: within 1e-9 of the limit, for Q plus (64 x 2.2e-16)² times
the row's squared distance from the model's centre, below which Q is rounding
alone. The calibration rows themselves are such probes whenever
`confidence` x (n - 1) is a whole number (at 0.95: n = 21, 41, 61, ...),
because a limit that is a percentile is then exactly one row's own value
(leverage's always, T² and Q's with `limitMethod: "percentile"`): use other
rows.
Probes change neither the source nor the limits.

**What leaves the device's memory.** Fitted numbers (coefficients, means,
filter weights, the scatter reference, loadings, limits) and the probes you
pass, whose values are written out in `reference.tsv`; use rows you may
share. But for a support vector machine with stored spectra that you allow, no calibration row, reference value, id, name (also of a response) or group is
in any file; the names of the classes of a classifier are. Names and units are data, never code: the Python is fixed text with
numbers filled in. `manifest.json` carries text of yours (`modelID`, the axis
unit), JSON-quoted; with an `alignment` the axis is in the source and its unit
too, as the hexadecimal digits of its UTF-8 bytes, as PATworks writes it. A mean or a loading can still tell
something about the calibration set; for a set of one or two rows, a lot.
MinMaxScaler's numbers give the lowest and the highest value of each channel,
and a median (MSC, EMSC, EISC, PQN, FittedImputer) can be the value of one spectrum
there. Spectra that you gave as options (a reference, constituents, a measured background) are in the source.

**Limits.** By default the T² limit is the F prediction limit and the Q limit
Jackson–Mudholkar's, the very numbers of `fitted.diagnostics()`, so the
exported program and the page flag the same new spectra by T² and Q. They assume normal scores
and residuals. The leverage limit is always the percentile of the calibration
rows' own leverages. With `limitMethod: "percentile"` T² and Q are such
percentiles too. The two differ in both directions: on the 20 test beers after
SNV + PCR(3) the parametric limits (T² 9.27, Q 0.1021) flag 1 by T² and 4 by
Q, the percentiles (11.22, 0.0922) 0 and 6, as in PATworks. About 5 % of the
calibration rows exceed each limit, and more exceed one of the three. Of new
rows of the same kind more do, the more so the fewer calibration rows there
are, and above all with percentiles, which know only the calibration rows.

The source holds `LIMIT_METHOD`, `CONFIDENCE` and a comment with each limit
and its rule; `report.domain` and `manifest.json` name them as `limitMethod`,
`t2LimitRule`, `qLimitRule` and `leverageLimitRule`; `verify.py` stops when the
source carries another rule than the one it was exported with. An undefined
parametric limit is refused (`UNSUPPORTED_MODEL`,
`patworks:io:ExportLimit`): as many components as leave no residual variation,
or a PCR without intercept, which `limitMethod: "percentile"` still exports.

A file exported before PATworks 1.2.0 was taken over keeps working, with the
limits written in it: percentiles. An export made again from the same model
has the new T² and Q limits; `limitMethod: "percentile"` gives the old ones.
`report.domain.method` is gone.

A positional source has no axis check: it trusts that column j is the training column
j (`manifest.json` lists the axis).

Checked by `tools/check_export.mjs` (2783 checks), which executes the
generated Python: PATworks' analytical T², Q and leverage and its flags
(AbsTol 1e-12, their test's; for its PCA and for a PCR of the same matrix,
which has the same scores), its executed
pipelines and controls (a corrupted reference and an unguarded copy must
fail), the steps of its catalogue of preprocessing that are exported, an independent
NumPy/SciPy computation of 160 pipelines (predictions,
T², Q, leverage and the limits of both methods within 1e-10 + 1e-10
relative; for 13 smooth curves, EISC, band features, wavelets and the polynomials fitted in rounds, by SciPy's banded solver, the corrected spectra and
the predictions; an LS-SVM by one linear solve, SVR and SVMDA by libsvm, whose multipliers are then made exact), PATworks' ExportLimitTest (both methods' flags on samples between
the two limits and on the 20 test beers, the closed form of the parametric
limits, the refusals; the limits equal those of `fitted.diagnostics()` within
1e-13), 72 MLR fits on few channels, 24 scaled derivatives of beer and 120 pipelines on baselines of
10 and 1e6 (the ill-conditioned are refused, the others predict new rows
within the tolerance), hostile names, and the beer example, whose RMSEP in
Python is 0.7921665930. On 786 x 2729 synthetic spectra (SNV, derivative, 10
LV) the source is about 150 kB and takes 0.4–0.5 s of processor time, 0.6 s
with percentile limits and 2.0–2.7 s with the parametric ones, also as a
bundle with 20 probes (Node 22): the Q limit needs the variances of the
residuals, as in `fitted.diagnostics()`, which takes 1.5–1.8 s there.
<!-- wave 9 export: end -->

## Checking on an iPad

Open https://patworks.wouh.me/?lv=4 in Safari.

1. The line under the title names the engine version and a build id (the
   first 12 hex digits of the SHA-256 of the WebAssembly file). Note it.
2. The link sets SNV, Full and 4 latent variables. Expect RMSECV 1.186,
   RMSEP 0.792, R² test 0.895, bias +0.004 % Plato. (If a red-bordered
   banner says "This is your split of beer", a split chosen earlier in this
   browser is in use: tap *Restore the file's roles…* first.)
3. In *Which test beers drive the error*, T2 (36.0 %) and T1 (34.3 %) come
   first. Tap T2: the bar under the tiles names it, and its spectrum is drawn
   dark and labelled in *Spectra*. Tap T1 in the residual plot: the selection
   moves. Tap it again to clear it.
4. Open *Reproduce this analysis from code*, tap *Run it here*. Expect "Same
   results" and a largest difference of 0.
5. Turn the iPad between portrait and landscape; drag horizontally across the
   spectra to choose a window, and use *Full* to reset it. Under *Table: test
   set predictions*, *Download every prediction (CSV)* should save a file
   with 60 beers to Files. Under *Export*, *Coefficients and VIP* should save a
   file of 926 rows.
6. In *Script*, tap *Run*: the RMSECV and RMSEP of step 2 are printed, with
   a table of the 20 test beers. Change `components: 4` to `components: 6`
   and run again. Then type `while (true) {}`, run it, scroll the page, and
   tap *Stop*.
7. Tap *Save analysis* and keep the file in Files. Reload the page, tap
   *Open analysis…* and pick the file: expect "all 60 saved predictions
   match".
   Then tap C12 in *Predicted against measured*, type a reason and tap
   *Exclude from calibration*: RMSECV falls to about 0.75, C12 turns hollow
   and grey, and *Curation* lists it. Save, reload, open the file again:
   "Excluded from calibration, as saved: C12". *Restore* brings back 1.186.
8. Add the page to the Home Screen and open it from there. Switch on
   airplane mode, close it and open it again: it should start, fit and run
   the script as before.
9. Tap *Example CSV* and keep `beer.csv` in Files. Tap *Attach files…*, pick
   it, and run
   `const pw = await import("./patworks.js"); await pw.load(); const d = pw.datasets.fromCSV(files["beer.csv"]); print(d.rows, d.cols);`
   expecting `60 926`.
10. Tap *Open spectra…* and pick `beer.csv` (or a CSV of your own): the page
    now shows that file. With `beer.csv` and 4 latent variables, expect
    RMSEP 0.792 again. *Back to beer* returns.
11. Open *Sample diagnostics* (4 latent variables): C7, C21, C1, C40, C29
    and C31 are red (Cook's distance above 4/N); tap C7, then sort the table
    by tapping *Cook's distance*: C7 comes first and is highlighted. T6's
    studentized residual is +5.43.
12. In *Script*, run
    `const pw = await import("./patworks.js"); await pw.load(); const beer = await pw.datasets.load("beer"); for (let k = 1; k <= 40; k++) plot(await pw.plots.spectra(beer, { colorBy: "role", title: "Figure " + k }));`
    expecting forty figures of blue and green lines. A tap on a line names its
    beer. Scroll to the last figure and back: none is empty. *Save picture
    (PNG)* under *Numbers and files* gives a picture with the title and the
    legend. Then run
    `const pw = await import("./patworks.js"); await pw.load(); const beer = await pw.datasets.load("beer"); const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(beer.role("calibration")); plot(await pw.plots.scores(model, beer, { colorBy: "role" }));`
    expecting blue circles and green diamonds in a dashed ellipse, with C7, C32,
    T3 and T13 named outside of it. A tap beside a point names it.

Record the device, iPadOS version, Safari or home-screen mode, the build id
and anything that differs.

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
node tools/check_batches.mjs
node tools/check_batches_page.mjs   # needs Playwright and its Chromium
NODE_PATH=$(npm root -g) node tools/check_recipe_page.mjs
node tools/check_offline.mjs
NODE_PATH=$(npm root -g) node tools/check_offline_page.mjs
NODE_PATH=$(npm root -g) node tools/check_page_core.mjs
NODE_PATH=$(npm root -g) node tools/check_page_core.mjs --view=stages
NODE_PATH=$(npm root -g) node tools/check_page_turns.mjs
NODE_PATH=$(npm root -g) node tools/check_stages.mjs
NODE_PATH=$(npm root -g) node tools/check_page_reopen.mjs
NODE_PATH=$(npm root -g) node tools/check_saved_analyses.mjs
NODE_PATH=$(npm root -g) node tools/check_gaps_page.mjs
NODE_PATH=$(npm root -g) node tools/check_gaps_page.mjs --view=stages
NODE_PATH=$(npm root -g) node tools/check_columns_page.mjs
NODE_PATH=$(npm root -g) node tools/check_columns_page.mjs --view=stages
```

```bash
NODE_PATH=$(npm root -g) node tools/check_page.mjs
```

```bash
NODE_PATH=$(npm root -g) node tools/check_monitor_page.mjs
```

```bash
node tools/check_io.mjs
node tools/check_xlsx.mjs
node tools/check_example_studies.mjs
node tools/check_mat.mjs
```

```bash
node tools/check_transfer.mjs
node tools/check_workflows.mjs
node tools/check_selection_workflows.mjs
node tools/check_plsda.mjs
node tools/check_classifiers.mjs
node tools/check_diagnostics.mjs
node tools/check_plsfam.mjs
node tools/check_selectors.mjs
node tools/check_orthogonal.mjs
node tools/check_monitoring.mjs
node tools/check_mixture.mjs
node tools/check_uncertainty.mjs
node tools/check_readers.mjs
node tools/check_samples.mjs
node tools/check_regressors.mjs
node tools/check_augment.mjs
node tools/check_doe.mjs
node tools/check_raman.mjs
node tools/check_scalers.mjs
node tools/check_grid.mjs
node tools/check_contract.mjs
node tools/check_one_response.mjs
node tools/check_responses.mjs
node tools/check_wrapped_responses.mjs
node tools/check_first_steps.mjs
node tools/check_open_recipe.mjs
node tools/check_predict_path.mjs
node tools/check_one_fit.mjs
node tools/check_missing.mjs
node tools/check_constant.mjs
node tools/check_ranks.mjs
node tools/check_combinations.mjs
node tools/check_held_arguments.mjs
node tools/check_long_data.mjs
node tools/check_split.mjs
node tools/check_families.mjs       # the families from wave 12 on: the check of each is in its section above
node tools/check_library.mjs
```

```bash
python3 tools/convert_glucose.py /path/to/patworks
python3 -I tools/convert_studies.py /path/to/patworks --check
```

```bash
node tools/check_glucose.mjs
```

- `cargo test` runs the unit tests and both reference suites natively.
  Add `-- --nocapture` to print the observed differences. It also refuses
  standard-library sorts outside `patworks_core::sort`: each sort call with
  its own closure adds a 3–7 kB copy of the sort to the module, so sort
  through `sort::sort_f64`, `sort::sort_usize` or `sort::sort_indices_by`.
- `tools/build.sh` compiles the three modules (features `start`, `extra` and `more` of
  `crates/patworks-wasm`) with the `wasm` profile of `Cargo.toml` (`release`
  optimised for size) and writes `web/pkg`, and the size of the third one in this
  file.
- `tools/check_wasm.mjs` runs the built module under Node, through the same
  `web/analysis.js` the page uses, against the Python reference, and prints
  timings; then the public API on the handoff's Appendix A fixtures and its
  typed errors; then `pcr()`, `mlr()`, VIP and selectivity ratio, PCR
  diagnostics and the raw `Pls2Model` against
  `tools/make_model_api_reference.py`, with SNV and with MSC refitted in
  every fold, and their refusals.
- `tools/check_augment.mjs` runs the augmenters and their stream,
  MultiwayPCA, the design-of-experiments functions, ASCA and FeatureSchema
  through the public API against PATworks' test cases and the independent
  NumPy/SciPy reference, then `augment()` on beer and timings at the
  glucose study's size.
- `tools/check_doe.mjs` runs `design` and `designSpaceMC` through the public
  API against PATworks' test cases, published rows and the independent
  NumPy/SciPy reference; then every refusal, the defaults, the limits of
  every option, a caller's own plan, the constraint function, progress and
  stopping, the use of a plan by the other functions, every field and number
  that `exportPlan` writes, and timings.
- `tools/check_raman.mjs` runs `removeCosmicRays`, `estimateDetectorNoise`,
  `hampelDespike` and the steps `backgroundFit`, `beads` and `vsn` through the public
  API against PATworks' test cases and the independent NumPy reference; the
  steps also in
  folds against each fold fitted by hand, on a falling axis, one spectrum at a
  time and from a reopened recipe; then the shape of the results, groups, order of
  the scans, a falling axis, counts in other units, `inspect()`, the record in
  `source.repairs`, warnings and every refusal.
- `tools/check_first_steps.mjs` holds the rule that leading steps run once:
  which steps are taken out of the folds, each shown to give a spectrum the
  same digits whatever stands beside it; every step, alone and behind a
  smoother, in `crossValidate` against each fold fitted by hand, bit for bit;
  how often a smoother runs in every route that refits, as the engine counts
  it; and that failures, progress, own functions and spectra changed in
  between are as without it. `tests/first_steps.rs` does the first three
  for random chains in the engine.
- `tools/check_contract.mjs` runs every pipeline step before every model on
  every route of the public API, alone and in a branch (about 21,000 cells,
  on small synthetic spectra): where `crossValidate` runs, it equals refitting the pipeline by
  hand on every fold, bit for bit (to 1e-12 for `pls({ algorithm })` with
  "simpls" or "dspls"); and each cell gives the result (of a cross-validation
  also its warnings and the names of the held-out groups), or the refusal,
  recorded in `tools/fixtures/contract_golden.json`, as is what each route says
  when a single fold cannot be fitted or predicted. A change that means to
  alter cells records them with `--write`, which prints each one.
  Independently of that record and of the table: a classifier's result does not
  change when the numeric references are shuffled, each count of
  `plsdaPathSearch` scores as the pipeline refitted by hand, a view of
  `sport()` equals its step before the model, and the routes with a loop of
  their own in the engine give the numbers of the pipelines refitted by hand
  (to 1e-12): `intervalPLSSearch` those of every window, `mccvOutlierMap`
  those of every split, the deletion refit those of every row (its squared
  changes to 1e-9), `batchMonitor` those of the steps fitted alone. Every refusal is the one
  `web/contract.js` declares, whose facts about the steps are tested by
  behaviour and against the engine
  (`crates/patworks-core/tests/fixtures/step_facts.json`); what its words
  advise and claim is tried too (the selector it names runs in that place,
  the models a filter is said to work in are all that take it); `--write` also
  writes the reasons into `docs/PORTING.md`. `--pairs` tries every pair of
  steps, `--time` prints timings on beer.
- `tools/check_one_response.mjs` holds 138 results of datasets with one response
  as they were before a dataset could have several
  (`tools/fixtures/one_response_frozen.json`): the dataset and its tables, every
  model and every step that learns from the references, what a fitted pipeline
  tells, every route that refits, scores, recipes, exported Python and the words
  of the refusals, each number by its bits, and most of it once more with
  `missingY: "omit"`, which leaves out nothing there. `--write` only adds results.
- `tools/check_wrapped_responses.mjs` fits the models of several responses that
  combine or correct others or take the responses as amounts, against NumPy and
  SciPy (`tools/make_wrapped_responses_reference.py`, to 1e-10: the spectra of
  the components have a condition number of 6·10⁴), PATworks' own tests of them,
  and by other routes to the same numbers. What `summarizeWorkflow`,
  `challengeModel` and `pw.plots.predicted` tell of them is held to `evaluate()`,
  to spectra disturbed by hand, and to the bits of a model of one response.
- `tools/check_responses.mjs` makes datasets with several responses: the values
  and refusals of PATworks' own tests of `SpectralData`, what stays with the
  rows and the variables, what averaging, stacking and `toCSV` make of them by
  hand, what the readers read (several columns, units, decimal commas, empty
  cells) and what is refused; the values of PATworks' tests of the scores of
  several (`MetricsTest`, `RandomizationTestTest`, `PairedModelComparisonTest`),
  one row of several among them. Then it gives one to every
  function of `web/patworks.js`: what uses the spectra, the classes or the
  samples alone gives what it gives with one response, to the last bit; what
  takes several gives of each what it gives of that one alone, also with other
  rows missing in each; and what needs the references and takes one says
  `SEVERAL_RESPONSES`. A new function fails there
  until it is put in one of the lists. Last it fits `pls()` on several: every
  case of PATworks' `ModelsReferenceTest` with that test's tolerances, the
  assertions of `PLSModelTest`, and a NumPy PLS2 with gaps in new rows
  (`tools/make_responses_reference.py`) to 1e-12; and `pcr()`, `mlr()`, `lssvm()`
  and `knnRegression()`, whose every method, cross-validation and search give of
  each response what a model of it alone gives; and the steps that learn from all
  responses, against NumPy and by a loop over every fold and deletion; and `kernelPls()`, `locallyWeightedPls()` and SIMPLS of all responses against NumPy. Then rows without a reference:
  PATworks' tests of `MissingY`, NumPy with a scaler before the model that sees
  all rows, and what reads such a model (the report on its steps, detection
  limits, influence, export, a recipe). Then what a model of several says of the
  variables: PATworks' `ModelSelectionReferenceTest`, NumPy, and the two
  selector steps against the same variables chosen by hand; and its detection
  limits for each response, NumPy's with every option. Then their cross-validation: PATworks'
  test of it, the held-out predictions, curves and fold scores of NumPy (a fold
  without a complete row, a constant response, weights, a scoring function),
  and every split design by a fit and a prediction of each fold, to the last bit.
- `tools/check_compose.mjs` runs `columnTransformer`, `featureUnion`, `pca()`
  and band features as steps against `compose_patworks.json` (PATworks' tests)
  and `compose_reference.json` (NumPy): every fold against its parts fitted by
  hand, every route against `crossValidate`, PCA then MLR against PCR, no
  leakage from held-out rows (with a control that must fail), the names of the
  features and what is refused.
- `tools/check_combinations.mjs` runs the pairs of a learned step and a model
  or route that wave 10 opened, against NumPy
  (`tools/make_combinations_reference.py`, which reuses the reference
  scripts of the filters, the classifiers and CLS) and against every fold
  refitted by hand (difference 0): the orthogonal filters before
  `knnRegression()`, `cls()` and `pacls()`; `spaSelector` before `plsda()`,
  in `plsdaPathSearch` and `screenPLSDA`; `epo` and `glsw` in
  `plsdaPathSearch`, `screenPLSDA` and `screenPLS`; `carsSelector` and
  `mcuveSelector` with `groupField` in `screenPLS`; `vipSelector` and
  `srSelector` before the four classifiers (a fit and its predictions); the
  steps that need no references fitted without a model (`fitSteps`); and a
  baseline, EISC, OSC, EPO, grouped GLSW and group centring before
  `intervalPLSSearch`, and before `mccvOutlierMap` and the
  deletion refit with two selectors, PCA and `featureUnion` besides, and
  before `batchMonitor` with those that learn no references.
- `tools/check_screen_plsda.mjs` runs `screenPLSDA` against NumPy (scores,
  labels, ranks, Pareto front, sweet spots, weights and `"1se"`) and the
  models of another screen against `crossValidate`, `modelOptions` and the
  choice of folds included, with its refusals.
- `tools/check_open_recipe.mjs` writes and opens the recipe of every step
  before every model (1473 pipelines, predictions bit for bit), of every way
  to make folds, of the page and of four earlier releases
  (`tools/fixtures/old_recipes.json`, with the predictions they made then).
  PATworks' weighted RMSECV and two NumPy references are reached through
  opened recipes. Then every refusal, limits on size and depth, long lists
  that must open in under 2 s, and 10,000 random edits: one that adds or takes
  away an option must be refused.
- `tools/check_predict_path.mjs` compares `predictPath` and the explained
  variance of `pls()` with PATworks' values and the Python references, with a
  fit of its own for every count (665 models, bit for bit) and with the page's
  fit, and `onError: "row"` in every model with the prediction of the good rows
  alone, also behind EISC and arPLS, whose refusals name the spectrum: with
  spectra 1e-7 to 1e15 times as strong as the others only the flat ones may
  fail, and four times the flat spectra may take four times the work.
- `tools/check_one_fit.mjs` compares the page's fit (`analyze()`) with the one
  before `web/fit-core.js` (kept in `tools/page_fit_reference.mjs`, which calls
  the engine itself), on 900 random studies and settings: every value bit for
  bit, every refusal word for word. Then with `crossValidate`, `fit`,
  `predictPath`, `evaluate`, `confusionMatrix`, `diagnostics` and `vip()`, bit
  for bit; then each case where the page has a rule of its own. A changed last
  digit must be found.
- `tools/check_split.mjs` checks that the start and extras modules behave as
  one: diagnostics describe the model as fitted, calls read their arguments
  when made (while the extras load, and when they refit after an await),
  extras of another build are refused. The third module is loaded once, with the
  first call that needs it, and again after a failure.
- `tools/check_held_arguments.mjs` calls every function of the API that waits
  (a fit in each fold, a refit, a file read) twice: once left alone, once with
  every array, number, text, option and function it was given changed right
  after the call. Both results must be the same. It also reads the source: a
  function whose body waits must run on copies, and each that does must have a
  call in the list.
- `tools/check_long_data.mjs` gives the validations, searches and diagnostics
  150,000 rows (and one call 150,000 variables): an array as long as the data
  spread into the arguments of a function overflows the stack, in Safari from
  65,536 values. It also reads the source of `web/`: every spread among
  the arguments of a call, and every `apply` with a list, must be in a list
  with what keeps it short, also in the scripts that the page gives out.
- `tools/check_porting.mjs` checks `docs/PORTING.md`: every public function
  and class of PATworks has one row and every row names one that exists, no
  line of a table is one it cannot read or hides a name in parentheses, its Summary line counts the table's
  statuses, every row that is not ported has a note, no row is planned
  without a wave, a ported row can be found in the API or on the page,
  every `pw.` name in a note is an export of `web/patworks.js` and every
  `fitted.` name a method of a fitted object, every page view names an element
  of the page that exists, and no row planned, waiting or excluded names an
  export. The
  list of functions is `tools/fixtures/upstream_functions.json`, written by
  `python3 -I tools/list_upstream_functions.py /path/to/patworks` from the
  commit it names (`--check` compares instead); run it when PATworks moves on.
  `python3 -I tools/porting_ledger.py` prints how many rows each wave of
  `docs/INTEGRATION_PLAN.md` closes.
- `tools/check_library.mjs` checks the Library, `docs/library/*.md`: one entry
  per method that is here, written by a person for what it is for and built
  with `tools/build_library.mjs`, which takes names, defaults, choices and
  status from the engine and `docs/PORTING.md`. The check builds again and
  compares; compares the defaults with PATworks' source
  (`tools/fixtures/library_defaults.json`, from
  `tools/extract_library_defaults.py`) and, where the engine does not print
  one, with what leaving it out does; tries every choice and lowest value;
  runs each example on every study it fits, on the page's designs of
  cross-validation, with few and with unequal batches kept whole, and with
  every model; watches that what it calls is given the folds and the batches
  on screen; and plants faults that it must find, an entry without its advice
  among them. It also tries the search of the page's drawer with the words of
  `tools/fixtures/library_queries.json`, `library_searches.json` and, for the later families,
  `library_searches/`. `tools/check_library_page.mjs` checks
  the drawer itself and, with `--only="in the real page"` (minutes; not among
  the daily checks), puts every example into the Script cell and runs it, on
  beer and on beer with classes.
- `tools/check_io.mjs` reads the JCAMP-DX and SPC fixtures in
  `tools/fixtures/io` (written by `python3 -I tools/make_io_fixtures.py` from
  the format specifications, independently of the readers) and compares
  every value, every error code, every truncated prefix of several files and
  hundreds of mutated copies (a dataset or a typed error, never a hang);
  then `pw.datasets.stack` and `withReferences` (matching by id and by file
  name, delimiters, decimal commas, every table error).
- `tools/check_xlsx.mjs` reads Excel workbooks with `fromXLSX` and every
  format through `importSpectra`, against PATworks' tests of `readTable`
  and `importSpectra` and an independent openpyxl reading of the fixtures in
  `tools/fixtures/xlsx` (see *Excel workbooks and importSpectra*).
- `tools/check_example_studies.mjs` asks for every example study of PATworks by
  name (see *Example studies*), compares iris with scikit-learn's copy and the
  spectra of chemotools with what NumPy reads in its files, the predictions of a
  fermentation with those of NumPy and SciPy, and looks for each
  file of `web/data/` in `third_party/NOTICE.md`.
- `tools/check_mat.mjs` reads MATLAB files with `readMAT` and compares every value
  with what SciPy reads in them, and strings with what mat-io reads; then damaged
  and harmful ones (see *MATLAB files*).
- `tools/check_own_studies.mjs` reads PATworks' eight `.mat` files from a copy of
  PATworks, which it is given, opens the tablets, barley, straw and glucose as
  datasets and all of them as arrays: none of these files is needed for the other checks.
- `tools/check_samples.mjs` follows the information about the samples
  (`dataset.samples`) through the readers, `stack`, `toCSV` and every function
  that gives a dataset back, row by row, and holds `stack` to PATworks' own
  test of it (`tools/extract_samples_fixtures.py`).
- `tools/check_readers.mjs` reads the OPUS, MRSpectra and tidy-table
  fixtures in `tools/fixtures/readers` (written by
  `python3 -I tools/make_reader_fixtures.py`, byte by byte from public
  descriptions of the formats and PATworks' documentation, independently
  of the readers) and compares every value, block choice, timestamp,
  coordinate and sample column and every error code; then the limits, every
  truncated prefix of several files and thousands of mutated copies.
- `tools/check_batches.mjs` checks what the page's fit (`analyze()` in
  `web/analysis.js`) does with batches, which `web/batches.js` reads and
  scores. Whole-batch folds equal
  those of `pw.makeSplits` on 300 random designs. RMSEC, RMSECV and RMSEP of
  every component count, with every batch equal, every row equal and as the
  mean of the batches' errors, equal `pw.evaluate(..., { by: "group" })` within
  1e-12, on batches of unequal size, where the three differ. The number of
  components each of the three chooses is pinned on beer with made-up batches.
  The van der Voet rule with every batch equal tests the difference of the
  equal-batch mean squared errors: an adaptation of PATworks' rule, which adds
  up errors over rows. The split map (`web/batch-card.js`) is held to the role
  of every row in every fold of 200 random designs, and the error and bias of
  every batch to `pw.evaluate`'s by group. The comparison of preprocessing and models gives, in
  each unit, the curves, counts and p-values of that fit. Then batch labels from a table, from a pattern in the
  sample ids and from runs of rows, with what each refuses. Without batches,
  the fit gives the same bits whether its folds are named or handed over, its
  result has no new field, and beer's RMSEP is 0.7921665930.
- `tools/check_batches_page.mjs` drives the page's batches in a browser: the
  default design, the four designs against `pw.makeSplits` with the page's
  code run for each, what each unit chooses and how it is named, the refusal
  of a split that divides batches and its reason, shared test batches, saved
  files (edited ones refused, with nothing changed), studies this browser saw
  before, a column of batches the reader cannot tell, batches given from a
  table, a pattern or runs of rows (each with the numbers of the same batches in
  a column, bit for bit), those given or taken away while a split or an
  exclusion waits for its lock, while a fit is too slow and while another study
  opens (their result moves neither the page nor the keyboard, and once taken
  away nothing speaks of them), a split chosen in the
  page, exclusions, one batch, a batch per row, blind mode, offline use,
  the split map with its table and the batches in the exported files, PLS-DA, Model checks, Compare and Monitoring; and beer before and after, without any of it.
- `tools/check_recipe_page.mjs` holds *Open recipe…*: without a browser, 1500
  chains of the page's own steps come back from a recipe's JSON as the same
  controls and steps, and what the controls cannot show is refused with its step
  and option; in a browser, recipes the page wrote open with its numbers, bit
  for bit, and recipes of `pw.recipe()` with those of `pw.crossValidate` and
  `pw.evaluate` (1e-12 relative; beer's RMSEP is 0.7921665930). Recipes the
  controls cannot show give the numbers of `pw.crossValidate`, `fit`, `predict`
  and `vip` bit for bit, and two of them those of an independent NumPy calculation
  (1e-9); their list, Undo, locked studies, saved analyses and tampered ones. So do
  the 12 models without a control (MLR to discriminant analysis), with samples left
  out, class scores against a fit of every fold, a reason in every empty card, blind
  mode, a lock, saved analyses, exports, other cut points and another split; and the
  *Stop* of a long fit. *Sample diagnostics* (1e-9), *Model checks* and *Calibration
  transfer* are run with a recipe's steps. Then other
  spectra and the notes about them, every refusal, a stop, a fit that is too slow
  or has too few rows and a full storage (each compared with everything the page
  showed and stored before), Undo, blind mode, batches, classes, a press while the result
  comes, while the module that reads the recipe of a saved analysis loads, or on a
  button of a recipe that another file replaces, texts of a file as text, and the card
  from 390 to 1194 px.
- `tools/check_offline.mjs` holds the service worker's file list (`ASSETS` in
  `web/sw.js`) to what `web/` holds and to what its pages, modules, workers
  and style sheets name, and to the list recorded for its `PROTOCOL` in
  `tools/fixtures/sw_protocols.json`: a file added and forgotten in one of
  them fails by name. A number that is published keeps its list;
  `node tools/new_protocol.mjs <file>...` adds files to the number that is not yet
  published, or makes a new one with `--new`, in every place that names it. A name is found in any quotes, but one put
  together while the page runs cannot be found in the text; such a file is still caught by being in `web/`.
  A file of `web/data/on-demand/` must not be in the list, and only a module loaded on first use may name it.
  A packed file (`.gz`) must not be in it either: a server may send it unpacked, and then its hash is another.
  It also runs `web/sw.js` itself (`tools/worker_orders.mjs`) through 8,000
  orders of refresh, install, activate, two pages, a version published in
  between, a file renamed or gone, a version taken back, a server that still
  gives some files of the version before, failing answers, no
  storage left, no network, no Web Locks and workers stopped at any step, after the
  workers published with protocols 17, 19 and 20 and after its own kind, and looks at the caches after
  each step. The worker of 17 and `sw.js` without any one of its rules fail
  there. No browser; it needs the repository's history.
- `tools/check_offline_page.mjs` publishes new versions under an open page in
  Chromium, with files held back, slow, failing or still of the version before,
  two tabs, a reload in between, a version taken back and workers
  stopped while they save; it counts the complete copies all the time, and
  after each order the page must start with the server gone. When a version
  with a later protocol number cannot be saved (a file fails, no storage left),
  the page and the Monitoring view must say why on every visit; an open page of
  a version taken back must not promise a copy of it. It also holds that a
  page with unused engine extras does not keep the new worker waiting. With
  `--worker17` the new versions have the worker as it was, and several of these fail.
- `tools/check_moved.mjs` holds `web/app.js` and its modules together: what
  `app.js` hands to a module is what it takes and never a variable that is set
  again, no file sets a variable it imports, and every name imported is
  exported. With `--from=fdab075` it also compares every declaration of
  `app.js` before its logs and records became modules with where it was moved
  to: the same text, once, but for the list in it of what was changed on purpose since. No browser.
- `tools/check_stages.mjs` holds the page [in stages](#one-page-or-stages) to its design. In one page, at 320 to 1366 px, every
  element with an id stands where it stands without the wrappers (0.01 px).
  Each card and group of settings belongs to a stage, and each stage shows
  something, for beer, PLS-DA and own spectra with and without a test set.
  Links, Back, Forward and a reload show the stage of the address, never under
  a finger; after a lock none of them brings back the settings of before it. A stage opened by its
  address works as one gone to, and a check that ends while another stage is on screen is drawn as if it had been
  watched. *Stages* and *One page* lose nothing and fit nothing again, and the
  view chosen last is the one a new page opens in. The list and the bar say what the cards say, and hide what the
  tiles hide; Lock… locks nothing by itself. At 320 to 1366 px no stage scrolls
  sideways, and what can be pressed is 44 px high. A recipe, a message or a
  split in another stage is shown there. No text names a place that only one
  view has; *Reload* and *Save analysis* work on a page that a newer build made
  out of date; and no result moves a control or a plot, in one page or in any
  stage (but for the split card's own).
- `tools/check_page_turns.mjs` does two things at once in the page, with the
  worker slowed or a study's log held by another tab: the same saved analysis
  opened twice, or in two tabs, has its entries in the logs once; of a split and
  an exclusion, a restore or a saved analysis that cross, one is refused with the
  reason and none is lost; Lock and blind mode off leave their entry also when
  the page is left before the log is free, and wait for a fit under way; and a
  control pressed while a result, another tab's change, a log that comes free (for a
  decision or a split), another file, a saved analysis or a
  card's worker would write to the page stays where it is and gets its click.
  With `--commit=<revision>` it runs on the page of an earlier commit, where the
  checks of what was corrected since fail.
- `tools/check_page_reopen.mjs` opens locked studies again: beer with every kind
  of model, locked with this page and with an earlier version (commit `c8d2910`, so the check needs
  the repository's history), at every kind of address; after exclusions, a
  summary, a saved analysis, batches given in the page and splits; studies that an earlier version or a
  person has hidden, and studies never locked. Each time it compares the model,
  its test result, the log and what the page says. `--commit=<revision>` runs it
  on the page of an earlier commit, where most of it fails.
- `tools/check_page_core.mjs` checks the core of the page in two or three minutes:
  start, beer's reference numbers (RMSEP 0.7921665930), save and open, blind
  mode, and at 768 and 1024 px that nothing scrolls sideways and no number
  field cuts off its value (also with large values, with letters 10 % wider,
  and with the text at twice its size). Two rules of WebKit's that Chromium
  does not have are checked in Chromium too: a number field needs 1 px for the
  caret beside its text (2 px are asked for), and the part of its choice that a
  narrow select hides counts as part of the page, which then scrolls sideways
  (so every select shows its choice whole at these widths, and has
  `contain: layout`). A tap, a click and a slow click on the left edge of the
  button beside a field just typed in must reach that button, and a field typed
  in right after its neighbour must stay where it is. A long value typed into
  every number field of both views, at 744, 768, 820 and 1024 px, also with
  letters 10 % wider, must move nothing: no field, select or button. In beer,
  in a study with batches, in one given batches in the page (also one locked
  with them and opened again) and in one of class
  labels, a result must not move
  the buttons that exclude, from 375 to 1366 px and also with wider letters.
  A decision whose log is held up while another study is opened must be stored
  nowhere.
  `--without-field-sizing` runs the same with style sheets
  whose `field-sizing` the browser does not know, as Safari before 26.2.
  `--view=stages` runs the same with the page in stages
  (`tools/page_stages.mjs`): before a control is used its stage is shown, and
  the fields are measured in every stage. CI runs all three.
  `check_gaps_page` (also run by CI) and `check_batches_page` take that view too. `--browser=webkit` or `--browser=firefox` (or
  `PAGE_BROWSER`) runs it in another of Playwright's browsers;
  `check_page`, `check_monitor_page`, `check_recipes` and
  `check_saved_analyses` take the same choice, but only the last has been run
  outside Chromium (in WebKit, by CI). Every page suite takes `--font="DejaVu Sans"`
  (or `PAGE_FONT`): the page in the letters of a machine whose own font is that
  one, by a fontconfig file for this browser only. What fits in one font need
  not fit in another; `npm run check:letters` runs the stages, the core and the
  crossing presses in DejaVu Sans, which is wider than most (CI's machine has it).
- `tools/check_gaps_page.mjs` opens in the page what it cannot take, or takes
  only with a word about it: a saved analysis of a format later than 4, and a
  file whose test set is hidden with other columns chosen (the records of those
  are put in storage by the check); the reason for a number that a correction
  changed, in the page, on opening a locked study and in the Monitoring view;
  the limits a model does not have; and spectra with gaps: the question, the
  words of each refusal, the plot, a split, batches, files of one spectrum, a
  saved analysis, and that every route that fits the model on screen gives its
  numbers, for gaps filled at opening and for a recipe that fills them itself, also
  in the Monitoring view, with new spectra that have gaps and hidden test
  spectra in copies with other gaps.
  At 1024 x 768 and 768 x 1024 the longest question, status line and line of the
  study fit the window and name the card they send to, in stages with its stage;
  and neither who fills the gaps nor a limit that a model does not have moves a
  control when the result comes.
- `tools/check_columns_page.mjs` opens files with several columns: what the
  list proposes and refuses, where it stands at 1024 x 768 and 768 x 1024 (also
  with `--view=stages`), that the study has the numbers of the same file without
  the other columns, its code, the key and the log of each choice, the studies
  of earlier versions, instrument files with a table and a gap, saved files (also
  given to the page before the list), use without the network, and a list or a
  table that cannot load. Then what the columns are used for: every entry of the
  table *Samples* on the line of its sample, its order and pages; the colours in
  the plots and what the page says of them; batches from a column; the CSV files.
  The test results of a hidden set are marked, and looked for in the
  page, its storage, the code, the CSV files and the saved file with every choice of
  columns, also when another tab hides them, and during a press; and in the
  Monitoring view, with each analysis of the file and each column as the
  references, there also for an analysis saved blind in another browser. It
  fits such an analysis with the saved numbers and refuses a file whose columns are not said right.
  That the page takes a file for what the readers take it for, `check_samples.mjs`
  tests on 1500 tables drawn at random.
- `tools/check_saved_analyses.mjs` opens the frozen saved analyses in
  `tools/fixtures/saved` (64 files of versions 1 to 4, blind and not, each
  written by the page of the commit that its `index.json` names) and finds
  every saved number again within 1e-9. A page that cannot open one of them
  is at fault, not the file: the files are never rewritten or removed (their
  SHA-256 are checked, and the size and a checksum of the whole set). A new name in `requires` needs its files, blind and not blind,
  added with `tools/make_saved_analyses.mjs`. Two of them hold a linear baseline
  followed by Autoscale, written before the correction of the noise at the last
  point: from that correction on they are held to its numbers instead, and the
  page must say why they differ (and say it of no other file).
- `tools/check_page.mjs` opens the page in headless Chromium (needs
  Playwright) and checks the numbers shown, a drag selection, a hover, console
  errors and outside requests; then, on an emulated iPad with touch input, the
  4-LV calculation, the error ranking, selecting beers by tapping in every
  plot, *Run it here*, the generated code executed as text, blind mode
  (nothing of the test outcome in the page text, lock, log, reload, CSV), the
  script cell (results, tables, plots, `select`, error lines, Stop on an
  endless loop while the page keeps working) and Save/Open in a fresh browser;
  curation (excluding a beer by tapping it, excluding wavelengths by a drag,
  restoring both; the generated script, *Run it here* and the script cell
  reproduce every number with the exclusions; the exclusions survive a reload
  and a Save/Open; a version-1 file saved by the page before curation,
  `tools/fixtures/page/beer-analysis-v1.json`, still opens and matches; blind
  mode logs an exclusion decided after the lock, and a restore after *Blind
  again*); every export parsed and compared with the page and, for the
  outlier table, the coefficients and VIP, with the public API
  (`fitted.diagnostics`, `fitted.coef`, `fitted.vip()`), and the PCA scores
  with SNV spectra centred and multiplied by the exported mean and loadings;
  then JCAMP-DX, SPC and mixed sets with reference tables
  (`tools/page_fixtures.mjs` writes them, deterministically): the page's
  numbers against its generated script run in the script cell, Save/Open,
  the study key across a reload and a different file order, every refusal,
  and binary attachments reaching scripts as `Uint8Array`; the Sample
  diagnostics card (nothing computed while closed; every number equal to the
  API's at default settings, with an exclusion and blind; T², Q, DModX equal
  to the Outliers panel's; sorting by tap and keyboard; selecting by tapping a
  point or a row; a reason cleared when the selection changes, in the card
  and under *Selected beer*; Exclude and Restore through the page's curation
  and its log, a double tap on either Exclude giving one entry; blind mode
  posting no test reference to the worker, its answer having no test
  residual, and logging nothing; a slow worker restarted on quick LV changes
  with only the last answer drawn, and on the page one computation at a
  time; a study switch mid-computation; the CSV and its escaping; the page
  fallback when the worker cannot start or cannot load the engine). This is Chromium emulating an iPad, not Safari on one.
- `tools/check_transfer.mjs` runs calibration transfer, axis resampling and
  the reference helpers through the public API against both transfer
  fixtures (below), beer with a simulated second instrument, and the API's
  pairing, axis, recipe and disposal rules.
- `tools/check_workflows.mjs` runs `parameterGrid`, `stepGrid`,
  `gridSearch`, `nestedValidate`, `permutationTest` and `randomizationTest`
  through the module against PATworks' test cases and the independent
  reference, with their refusals and progress callbacks.
- `tools/check_searches.mjs` holds what the searches gave with folds before
  they took lists of splits, bit for bit, and runs `gridSearch`,
  `randomSearch`, `plsPathSearch`, the interval searches, `nestedValidate`, `permutationTest` and
  `crossValidate` of classifiers on such lists against both references of the searches.
- `tools/check_selection_workflows.mjs` runs `screenPLS`, `screeningPlan`,
  CovSel and rPLS (on their own and as steps refitted per fold),
  `plsSelectionWorkflow`, `selectionStability`, `sampleParameters`,
  `randomSearch`, `nextReferenceSample` and `selectAssayBatch` through the
  module against both selection-workflow fixtures, with their refusals.
- `tools/check_plsda.mjs` runs PLS-DA, its path search and the
  classification metrics through the built module and the public API against
  PATworks' cases (`plsda_patworks.json`) and the Python reference
  (`plsda_reference.json`), its VIP and selectivity ratios against
  `patworks_selection.json` and `plsda_importance_reference.json`, and checks
  the typed errors.
- `tools/check_classifiers.mjs` runs SIMCA, k-NN (classification and
  regression) and discriminant analysis through the built module and the
  public API against PATworks' cases (`classifiers_patworks.json`) and the
  Python reference (`classifiers_reference.json`), with cross-validation,
  `evaluate` of unassigned SIMCA labels, recipes and the typed errors; with
  `local-data/` it also times them at the glucose study's shape.
- `tools/check_diagnostics.mjs` runs the influence and sample diagnostics,
  of a model of two responses too,
  through the public API and the built module against both diagnostics
  fixtures, checks their typed errors, and that the raw `PcaModel` and
  `PlsModel` bindings refuse fractional counts and counts beyond 2³² rather
  than wrapping them.
- `tools/check_plsfam.mjs` runs the bias correction, both selectors in
  cross-validated pipelines, the interval searches and intervalSteps through
  the module and the public API against `plsfam_reference.json` and the
  cases of `plsfam_patworks.json`, with their typed errors; with
  `local-data/` it also times searches at the glucose study's shape.
- `tools/check_selectors.mjs` runs CARS, MC-UVE and SPA on their own and as
  pipeline steps in crossValidate through the module and the public API
  against `selectors_reference.json` and the cases of
  `selectors_patworks.json`, with their typed errors; with `local-data/` it
  also times the defaults at the glucose study's shape.
- `tools/check_orthogonal.mjs` runs OSC, OPLSFilter,
  DirectOrthogonalization, EPO and GLSW through the module's
  `OrthogonalFilter` binding and through pipelines against
  `orthogonal_patworks.json` and `orthogonal_reference.json`, checks that
  `crossValidate` refits them on every fold's training rows alone, and the
  API's options, recipes, warnings and typed errors; with `local-data/` it
  also times them at the glucose study's shape.
- `tools/check_monitoring.mjs` runs `batchMonitor`, `residualControlChart`,
  `kalmanFilter`, `kalmanStream` and `alignMeasurements` through the API
  against both monitoring fixtures, each streaming form against its batch
  form, Dates and minutes against numeric seconds, and every error.
- `tools/check_mixture.mjs` runs CLS, PACLS and MCR through the module and
  the public API against `mixture_patworks.json` and `mixture_reference.json`,
  then the API's contract (pipelines, cross-validation refitted per fold,
  recipes, typed errors, disposal), and times them on beer and, with
  `local-data/`, at the glucose study's shape.
- `tools/check_uncertainty.mjs` runs `splitConformal`, `limitOfDetection`,
  `pairedModelComparison`, `bootstrapPLS` and `bootstrapPCA` through the
  public API against both uncertainty fixtures, the bootstrap properties
  PATworks checks on MATLAB randn data, and the typed errors; with
  `local-data/` it also times them at the glucose study's shape.
- `tools/check_uncert2.mjs` runs EPO and GLSW in classifier pipelines, the
  bootstraps with filters and smoothers refitted per replicate,
  `splitConformal` of CLS, PACLS, k-NN regression and an ensemble and
  `writePairedModelReport` against `uncert2_patworks.json` and
  `uncert2_reference.json`; with `local-data/` it also times a refitted
  bootstrap at the glucose study's shape.
- `tools/check_regressors.mjs` runs the wave-7 regressors (the five
  pipeline models with crossValidate, SBC, di-PLS, multi-block and
  ensembles) through the module and the public API against the cases of
  `regressors_patworks.json` and `regressors_reference.json`, with their
  typed errors; with `local-data/` it also times fits at the glucose
  study's shape.
- `tools/check_scalers.mjs` runs the scaler steps (through `fitSteps`,
  pipelines and `crossValidate`), `normalizationReport`, `groupCenter` and
  `fittedImputer` through the API against `scalers_patworks.json` and
  `scalers_reference.json`, with their typed errors, and times
  cross-validations on beer and at the glucose study's shape.
- `tools/check_export.mjs` executes the Python of `pw.exportModel` and
  `pw.exportBundle` (needs `python3`, standard library only) against
  PATworks' export tests and an independent NumPy/SciPy computation, and
  checks every refusal, hostile names and damaged bundles.
- `tools/check_models.mjs` runs `pw.pca()`, `pls({ algorithm })`,
  transform, latentVariables, predictionDiagnostics and score, and the
  sampleDiagnostics and contributions of PLS-DA, KernelPLS and SIMCA
  through the API against `models_patworks.json` and
  `models_reference.json`, with their typed errors, and times PCA and PLS
  at the glucose study's shape (synthetic).
- `tools/check_missing.mjs` runs `pls()` and `plsda()` with
  `missingX: "em"`, and the imputer step on every route that takes gaps,
  against `missing_reference.json` and `missing_patworks.json`, adds gaps to
  held-out rows to look for leaks between folds, and exports imputed models.
- `tools/check_constant.mjs` adds channels that repeat one value to the
  calibration rows of every scaled model and scaler and compares it with the
  result without them, PATworks' tests (`constant_patworks.json`) and NumPy
  (`constant_reference.json`), also in folds, a grid search and a bootstrap.
  It also looks for exact zeros where a derivative or a baseline is 0 by
  definition, compares these steps with SciPy, and runs 480 preprocessing
  chains of the page on beer: none may leave a channel of rounding. Flat
  spectra, on all channels or only on the weighted ones, must be refused by
  name on every route, and weighted MSC and EMSC equal NumPy's.
- `tools/check_ranks.mjs` runs PATworks' tests of exact ranks
  (`splitConformal`, `batchMonitor`), of PLS-DA classes close together and far
  from the mean, of `limitOfDetection` with error rates down to 1e-20, of the
  neighbours of stored rows and beside a very distant row, of
  `randomizationTest` and the Q limits in extreme units, and of undefined
  limits (`ranks_patworks.json`), and SciPy's multipliers
  (`ranks_reference.json`).
- `tools/check_grid.mjs` runs the port on PATworks' grid of independent
  references (`IndependentGridTest` and the IKPLS cases of
  `LatentGeometryTest`; computed from first principles with Python's
  standard library, none of it from MATLAB): six regimes (ordinary, nearly
  collinear, wide, weighted, 1e-9 and 1e9 scale), 318 comparisons of
  Savitzky–Golay in every padding mode, Norris–Williams, SNV, MSC,
  detrending, autoscaling and weighted metrics (1e-12 of the largest
  reference value; measured 4e-15) and of PCA, PCR, PLS, robust PCA and
  robust PLS with nothing trimmed, PLS2, T² and Q limits (1e-10; measured
  5e-15).
- `tools/check_monitor_page.mjs` opens the monitoring view in headless
  Chromium (see *Monitoring view*), desktop and emulated iPad, online and
  offline.
- `tools/check_glucose.mjs` runs the glucose study through the module: the
  786 rows with the five sets held out (Appendix A3), and the 728 different
  spectra with the 37 real batches held out (RMSECV 3.0685 g/L at 12 LV,
  7.4221 at 4 LV; `tools/make_glucose_reference.py`). It needs the PATworks
  checkout once, to write `local-data/` (not committed) with
  `tools/convert_glucose.py`; a `local-data/` from before the batches were
  added must be written again. It also shows what a shared batch does. Set 2
  predicted from the other sets, which hold the same batches, has an RMSEP of
  2.45 g/L; 2.93 when the batch being predicted is left out of the training
  rows; 7.30 from the 16 batches that are not in set 2 at all. Only the first
  step, about 0.5 g/L, is the shared batch; the step to 7.30 comes from
  training without the 21 other batches of that kind.
- Benchmarks (see [BENCHMARKS.md](BENCHMARKS.md)): `examples/bench.rs`
  (native), `tools/bench_wasm.mjs` (Node), `tools/bench_browser.mjs`
  (Chromium, through `web/bench.html`), `tools/bench_python.py` (NumPy,
  ikpls, scikit-learn) on the same data, and `tools/bench_report.mjs`, which
  writes the tables. `examples/pca_routes.rs` measures PCA's routes
  against the exact SVD, on spectra and on adversarial spectra.

## Layout

| Path | What |
| --- | --- |
| `crates/patworks-core` | The port. Pure Rust, no dependencies, testable natively. |
| `crates/patworks-wasm` | `wasm-bindgen` bindings: flat `Float64Array` matrices in, typed arrays out. |
| `web/` | The page (also `sw.js`, the offline copy, and `manifest.webmanifest` with `icons/`): `patworks.js` (public API), `contract.js` (what each step and model needs, and what each fitting function takes), `csv.js` (CSV reading), `sample-table.js` (information about the samples), `curation-plan.js` (what to leave out by hand), `workbook.js` (Excel workbooks), `scans.js` (repeat scans), `doe-design.js` (plans of experiments, response surfaces and the design space), `validation-studies.js` (challenges and spectral precision), `process-runs.js` (the replay of a run, and scans matched to samples), `studies.js` (surveys, screening and what to assay next), `refits.js` (the searches of settings, recipes and windows, the bootstraps, the cross-validations that fit every fold anew, the scores of predicted classes, and the models of several blocks), `responses.js` (several responses), `example-studies.js` (PATworks' example studies by name, as datasets and as arrays, the granules, and `readMAT`, which loads `mat.js`, the reader of MATLAB files), `families.js` (what the families from wave 12 on share), a file for each of them (`envelope.js`, `regression.js`, `explain.js`, `imaging.js`, `method-performance.js`, `projection.js`, `maps.js`, `multiway.js`, `robust.js`, `impute.js`, `column-steps.js`, `svm.js`), `reports.js` (reports as one page) and `report-models.js` (those of a fitted model), `plots.js` (the functions that make figures) with `figure.js` (which draws them, and saves the picture and the numbers) and `model-export.js` (a fitted model as Python source), each loaded on first use, `jcamp.js` and `spc.js` (JCAMP-DX and SPC reading), `fit-core.js` (the fit both the page and the public API use), `analysis.js` (the page's pipeline), `batches.js` (batch labels, whole-batch folds and scores), `batch-card.js` (the split map), `engine-worker.js` (runs it off the page thread), `diagnostics-card.js`, `sample-diagnostics.js` and `diagnostics-worker.js` (the Sample diagnostics card), `plot.js` (canvas charts), `press.js` (what waits while a control is pressed), `app.js` (controls, linked plots, selection, blind mode, code panel, save/open), `page-state.js` (what the parts of the page share), `log-entries.js` (the entries of the two logs), `records.js` (a study's record in the browser's storage), `locked-model.js` (models shown or locked here, and what an opened file may show), `log-views.js` (the log lists and the storage warning), `curation.js` (exclusions), `stages.js` (the page in stages: list, bar and addresses, loaded with the first stage) and `stages.css` (which parts of the page each stage shows), `script-cell.js` and `script-worker.js` (the script cell), `model-checks.js` and `model-checks-worker.js` (the Model checks card), `transfer-card.js` and `transfer-worker.js` (the Calibration transfer card), `recipe-card.js` (a recipe opened in the page, loaded with the first one), `recipe-fit.js` (steps and models the controls cannot show), `recipe-views.js` (what the page shows of such a model), `library.js` with `library.css` (the drawer of the Library, loaded with the first press), `library-list.json` and `library-data.json` (what it shows, built from `docs/library`), `example-setup.js` (an example as a script on the study on screen), `classify.js` (the view of PLS-DA and other classifiers, loaded on first use), `boot.js` (one page or stages, before anything is drawn; start-up diagnostic), `bench.html` with `bench.js`, `bench-worker.js` and `bench-core.js` (benchmarks on the device), `pkg/` (built modules: `patworks_wasm` at start, `patworks_extra` and `patworks_more` on first use), `fonts/` (Wouh Sans, the font of the headings alone, with its licence), `data/beer.json`, `data/iris.json`, `data/train_spectra.csv` and `data/train_hplc.csv` with `data/CHEMOTOOLS_LICENSE.txt`, `data/bench-reference.json`, `data/on-demand/` (large files that no page fetches unless a script asks for them). |
| `examples/` | Scripts against the public API. |
| `docs/` | `PORTING.md` (every public PATworks function and where it stands), `INTEGRATION_PLAN.md` (the waves and packages), `SCRIPT_RECIPES.md` (tested examples), `ADDING_A_FAMILY.md` (how a family of methods is added), `library/` (one entry per method, and the two files built from them; `library/README.md` says how to write one). |
| `tools/` | Build script, data conversion, reference generation, checks and benchmark. |
| `third_party/` | Licences and data credits. |

## What is ported

| Rust module | PATworks source | Notes |
| --- | --- | --- |
| `snv` | `preprocessing.SNV` | Population standard deviation; a flat spectrum gives NaN. |
| `preprocess` | `preprocessing.*` (27 classes) | `SNV`, `MSC`, `SavGol`, `NorrisWilliamsDerivative`, `PolynomialBaseline`, `LinearBaseline`, `VectorNormalizer`, `RangeNormalizer`, `StandardScaler`, `ParetoScaler`, `MeanCenter`, `NonNegativeClip`, `MeanFilter`, `MedianFilter`, `IntensityConverter`, `IndexSelector`, `RangeSelector`, and the baseline and Raman steps `AsLS`, `ArPLS`, `AirPLS`, `WhittakerFilter` (numeric, GCV or leave-one-out CV lambda), `EMSC` (with interferents and interferent components), `RNV`, `RubberbandBaseline`, `HampelFilter`, `BandNormalizer`, `PeakNormalizer`, with PATworks' options, defaults, padding modes and error identifiers. All 137 cases of these classes in PATworks' `upstream_reference.json` pass at `ReferenceTest`'s tolerances (the AsLS, ArPLS and AirPLS cases checked as `ReferenceTest` checks them, for row independence; the largest difference, 6.9·10⁻¹², is a Whittaker case, against an AbsTol of 10⁻¹⁰), and 75 more cases on beer spectra agree with SciPy, NumPy and scikit-learn to 4·10⁻¹⁴. 45 cases of the baseline and Raman steps on beer and synthetic Raman spectra agree with a NumPy/SciPy reimplementation from the papers: to 4·10⁻¹⁵ without a linear system, 5·10⁻¹¹ for the Whittaker smoother and its GCV/CV choice, and, for the reweighted baselines, 3.4·10⁻¹⁰ (ArPLS), 2.6·10⁻⁸ (AirPLS) and 9.4·10⁻⁸ (AsLS) on the cases measured (lambda 10³ to 10⁷, asymmetry 0.001 to 0.05; tolerances and why in `tests/baseline_reference.rs`). These figures hold for those cases only: the reweighted baselines are ill-conditioned, and at large lambda (10⁸ and above, and already at 10⁷ on some random-walk spectra) or with Asymmetry 0 or 1, independent implementations, SciPy's own sparse LU and LAPACK's banded Cholesky among them, stop after different numbers of iterations and differ by 10⁻⁴ up to order one; so would PATworks' own "banded" and "sparse" solvers. PATworks' own unit tests of these steps are ported as `tests/baselines_patworks.rs`. |
| `preprocess::scalers`, `preprocess::normalization`, `fitted_scalers` | `preprocessing.MinMaxScaler`, `VastScaler`, `PoissonScaler`, `BlockScaler`, `FeatureModeScaler`, `PQN`, `SubsetSNV`, `CenteredVectorNormalizer`, `ConstantBaseline`, `ReferenceBaseline`, `normalizationReport`, `GroupCenter`, `FittedImputer` | The ten steps as `Step::Scaler` (their fitting code behind the `scaler-steps` feature: in the extras module only); the report of every ported row normaliser; GroupCenter and FittedImputer as fitted objects. JS: `pw.minMaxScale()` and the like, `pw.fitSteps`, `pw.normalizationReport`, `pw.groupCenter`, `pw.fittedImputer`. See *Scalers, PQN, normalisation reports*. |
| `baselines`, `banded` | `+preprocessing/+internal` (`ReweightedWhittaker`, `solveWhittaker`, `bandedSelectedInverse`, `searchSmoothingLambda`, `lowerConvexBaseline`) | The kernels of the baseline and Raman steps, and the two factorisations of the Whittaker system `W + lambda D'D` that PATworks' `Solver` chooses: "banded", a band `L D L'` that fails with `SingularSystem` where MATLAB's `chol` does (a pivot that is not positive), and "sparse", a pivoted band LU with no check, as MATLAB's `\` (a singular or nearly singular system gives whatever numbers the elimination produces: non-finite only on an exactly zero pivot, otherwise arbitrary finite numbers that differ between LU codes); both O(p) per solve with no p × p matrix. The band of the inverse gives the hat-matrix diagonal for GCV and CV; a lambda chosen on the calibration rows is searched once per cross-validation and chosen per fold from the summed criteria. |
| `pipeline` | `Pipeline` (transformer steps) | A chain of steps, fitted in turn; selectors carry the axis and kept columns. Cross-validation fits the leading row-wise steps once and every step that learns from the data (MSC, EMSC, scaling, a Whittaker lambda chosen on the calibration rows) inside each training fold. |
| `pls` | `regression.PLS`, `fitIKPLS.m` | IKPLS algorithm 1, one response, `Scale` option, PATworks' stopping rule and `MaxStableComponents`, explained variance from scores and loadings. |
| `pls2` | `regression.PLS`, `fitIKPLS.m`, `relativePinv.m` | `Pls2`: q ≥ 1 responses, IKPLS algorithms 1 and 2 (SIMPLS and DSPLS: `pls2_algorithms`), `Scale` (X and Y), the same stopping rule; coefficients, intercept, component coefficients, Y loadings and rotations, response scores, inverse transform, R² `score` with sample weights. JS: `pls()` on a dataset of several responses; raw binding `Pls2Model`. |
| `pca` | `decomposition.PCA` | `Solver="full"`; sign convention, `n − 1` variances, noise variance, Hotelling T² and Q residuals. |
| `pca_model`, `missing` | `decomposition.PCA` (all deterministic options), `+internal/missingStart.m`, `covarianceFactor.m`, `missingScores.m` | Fraction counts, whitening, "covariance_eigh", the covariance factor, EM imputation, TSR and PMP. JS: `pw.pca()`. |
| `em`, `pls_missing` | `MissingX`, `MaxIterations` and `Tolerance` of `regression.PLS` and `classification.PLSDA`, `StoreCovariance` of PLS; `+internal/emNotConvergedMessage.m` | EM imputation in the fit (all four algorithms, several responses), TSR and PMP for new rows with gaps; complete spectra give the bits of the plain models. JS: `pls({ missingX, maxIterations, tolerance, storeCovariance })`, `plsda({ missingX, maxIterations, tolerance })`, `fitted.imputation`, `predict(data, { missingX })`. |
| `pls_algorithms`, `pls2_algorithms` | `regression.PLS` `Algorithm`, `fitSIMPLS.m` | "ikpls2", "simpls", "dspls" for one response, and the last two for several. JS: `pls({ algorithm })`. |
| `model_completions` | `diagnostics.sampleDiagnostics` (`plsdaStatistics`, `kernelStatistics`), `modelContributions` (`Class=`), `LinearRegressor.diagnostics`, `predictionMetrics.m`, `score` | JS: `fitted.sampleDiagnostics()` of plsda() and kernelPls(), `fitted.modelContributions({ class })` of simca(), `fitted.predictionDiagnostics()`, `fitted.score()`. |
| `svd` | MATLAB `svd(X, "econ")` | One-sided Jacobi, written for this port. |
| `krylov` | (none: a faster route to the same PCA) | Leading singular triplets: block Golub–Kahan–Lanczos with full reorthogonalisation from a start block drawn from a non-linear stream keyed by a digest of the data, Rayleigh–Ritz on the data, residual-based stopping rule; a non-square matrix and its transpose give the same result. |
| `topsvd` | (none: a faster route to the same PCA) | Leading singular triplets: cross-product, tridiagonalisation, bisection, inverse iteration, Rayleigh–Ritz on the data. |
| `splits` | `modelSelection.makeSplits` | Venetian blinds, contiguous blocks, leave-one-out and shuffled k-fold, row-wise. |
| `cv` | `modelSelection.plsPathSearch` | One recipe, pooled RMSECV, lowest RMSECV selects. One fold loop for PLS1, PCR (nested components) and MLR (one value). |
| `pcr` | `regression.PCR` | One response (JS: one model for each of several), `FitIntercept`, `Scale`, refuses components above the numerical rank; predictions and coefficients for every leading component count. JS: `pw.pcr()`. |
| `mlr` | `regression.MLR`, `linearSolve.m` | One response (JS: one model for each of several), `FitIntercept`, `Scale`, minimum-norm least squares on the numerical rank. JS: `pw.mlr()`. |
| `linear` | `regression.internal.LinearRegressor` | Centring, scaling and prediction shared by PCR and MLR. |
| `feature_selection` | `featureSelection.VIPSelector`, `SRSelector` | VIP and selectivity ratio of a PLS model of one or several responses and of a PLS-DA, strictly-above-threshold selection. JS: `fitted.vip()`, `fitted.selectivityRatio()`. |
| `json`, `lstsq` | (infrastructure) | A dependency-free JSON reader and writer for step specifications and fixtures; Householder least squares for the steps that fit. |
| `agreement` | `metrics/internal/agreementMoments.m` | The scale- and offset-stable moments behind every regression metric, `regressionStatistics` and `predictionMetrics`. |
| `metrics` | `metrics.evaluate`, `metrics.definition`, `metrics.rpd` (with `rmse`, `mse`, `mae`, `r2`, `sep`, `slope`, `syx`) | Every regression metric with `SampleWeights`, matrices of responses, PATworks' special cases and error identifiers; plus bias. Classification names score numeric labels through `class_metrics`. |
| `class_metrics` | `metrics.accuracy`, `balancedAccuracy`, `matthewsCorrelation`, `confusionMatrix`, `classificationReport`, `evaluate` (classification) | Numeric or text labels, `SampleWeights`, `ClassOrder`, per-class recall and one-vs-rest MCC; the report with labels ("not assigned" included) or a membership matrix. JS: `pw.classificationScore`, `pw.accuracy`, ..., `pw.classificationReport`, `pw.evaluate` of class predictions. |
| `plsda` | `classification.PLSDA` | Indicator coding, PLS2 (algorithms 1 and 2, `Scale`), centroids, `predict`, `predictProba`, `decisionFunction`, `predictClassPath`, `score` with weights. JS: `pw.plsda()`. |
| `simca` | `classification.SIMCA` | Class PCAs with PATworks' Q and T² limits, the four acceptance rules, strict and nearest labels, diagnostics. JS: `pw.simca()`. |
| `knn` | `classification.KNN`, `regression.KNN`, `internal/neighborSpace.m`, `neighborSearch.m` | Euclidean, cosine and shrunk Mahalanobis distances, weights, PATworks' tie rules; classification and regression. JS: `pw.knn()`, `pw.knnRegression()`. |
| `discriminant` | `classification.DiscriminantAnalysis`, `internal/shrinkCovariance.m`, `classification/internal/nativeClassLabels.m` | LDA, QDA, Friedman's pooling and shrinkage with PATworks' ladder, priors, posteriors, linear coefficients. JS: `pw.discriminantAnalysis()`. |
| `plsda_search` | `modelSelection.plsdaPathSearch` | Candidates × component counts over fold ids, preprocessing refitted per fold, pooled or mean-fold scores, weights, `ScoreTolerance`, `Direction`, `ErrorAction`. JS: `pw.plsdaPathSearch`, and `pw.crossValidate` of a `plsda()` pipeline. |
| `regression_statistics` | `metrics.regressionStatistics` | Summary per cohort and response, per batch, whole-batch bootstrap intervals, specimen means and repeatability, NaN pairs skipped. |
| `mt19937` | MATLAB `RandStream('mt19937ar')` | `rand` and `randi` bit for bit (the bootstrap's stream). |
| `outliers` | `outliers.HotellingT2`, `QResiduals`, `DModX`, `Leverage` | For PCA, PLS (one or more responses) and PCR models (PCR read as the PCA of its X); limits as above. |
| `influence` | `diagnostics.regressionInfluence` (with `influenceRefit`), `outliers.CooksDistance` | Conditional and deletion-refit Cook's distance, leverage, residuals, every component path, PATworks' calibration-identity checks and undefined cases; MLR, PCR, PLS (one or more responses). JS: `fitted.regressionInfluence()`, `fitted.cooksDistance()`. |
| `sample_diagnostics` | `diagnostics.sampleDiagnostics` (`outlierTriage`), `outliers.StudentizedResiduals` | The per-sample table with its limits and archetypes for PLS (one or more responses) and PCR; studentized residuals of PLS. JS: `fitted.sampleDiagnostics()`, `fitted.studentizedResiduals()`. |
| `latent_diagnostics` | `diagnostics.latentDiagnostics`, `outliers.scoreEllipse` | Q and T² along the component path of PCA, PLS and PCR, percentile limits, validity; the score ellipse. JS: `fitted.latentDiagnostics()`, `pw.scoreEllipse()`. |
| `specfun` | MATLAB `betaincinv`, `gammaincinv`, `erfinv` | Special functions for the limits, no dependencies. |
| `mbsd` | `monitoring.movingBlockSD` | Batch and incremental forms that agree; `Statistic`, `Relative`, `Threshold`, `Consecutive`, time stamps; plus `MaxGap` (not in PATworks). |
| `transfer` | `adaptation.DirectStandardization`, `PiecewiseDirectStandardization`, `SpectralSpaceTransform` | DS with background correction, PDS (centred or through the origin, scaling, double-window pooling, PATworks' unstable-window warning), SST with `WithMean` / `WithStd`. JS: `pw.directStandardization()` and the like, `fit({ primary, secondary })`, `transform`, `describe` / `refitTransfer`. |
| `interpolate` | `adaptation.XAxisInterpolator` | MATLAB `interp1` linear, `spline` (not-a-knot) and `pchip`, fills, descending and per-row axes. JS: `pw.interpolateAxis`. The reference helpers (`subtractReference`, `divideByReference`, `scaleByFactor`, `addOffset`) are JavaScript in `patworks.js`. |
| `search` | `modelSelection.gridSearch`, `crossValidate` (scoring) | The cross-validations of a grid with shared row-wise prefixes and component paths, a pipeline prepared on folds for repeated responses, `Scoring`/`Aggregation`/`SampleWeights` scores and the ranking. The folds are fold ids or any list of splits. JS: `pw.gridSearch`, `nestedValidate`, `permutationTest` (the loops), `parameterGrid`, `stepGrid`. |
| `permutation` | `modelSelection.permutationTest`, `metrics.randomizationTest` | Row orders within exchangeability blocks and whole groups on MATLAB's `mt19937ar` (`randperm` as the order of sorted `rand` draws), checks of supplied orders, p-values; the paired sign-flip test, exact or random. JS: `pw.permutationTest`, `pw.randomizationTest`. |
| `bias_correction` | `regression.BiasCorrectedRegressor`, `regression.correctBias` | Least-squares and bisquare slope/bias per response, bias only, statistics; on the wrapped model's predictions. JS: `pw.biasCorrected`, `pw.correctBias`. |
| `fold_pls_selector` | `featureSelection.FoldPLSSelector`, `+internal/scoreSupportMask.m` | VIP, selectivity ratio and scaled coefficient of a PLS model (of one response or several, or of a PLS-DA the first two) fitted on the selector's rows; Threshold or TopK with PATworks' tie rule. JS: `pw.foldPLSSelector` (a pipeline step). |
| `interval_pls` | `modelSelection.intervalPLSSearch`, `multiIntervalPLSSearch`, `intervalSteps`, `featureSelection.IntervalPLSSelector` | Windows and physical ranges, per-fold preprocessing, path search over counts, forward/backward/exhaustive combinations, on fold ids or any list of splits, with row weights. JS: `pw.intervalPLSSearch`, `pw.multiIntervalPLSSearch`, `pw.intervalSteps`, `pw.intervalPLSSelector`. |
| `supervised_pipeline` | `Pipeline` with selector steps, orthogonal filters, the steps of `smoothers`, PCA and the composites | Chains whose selectors and filters learn from the responses (OSC, OPLS, DO, EISC, CovSel, MC-UVE and FoldPLS from several together; GLSW from the rows' groups), refitted in every training fold; the layout of the outputs (column, axis value and name of each). |
| `compose`, `pca_step` | `compose.ColumnTransformer`, `compose.FeatureUnion`, `decomposition.PCA` as a step | Branches of steps on their own columns, nested, joined in order; names, columns and axis of the outputs; PATworks' checks and identifiers. JS: `pw.columnTransformer`, `pw.featureUnion`, `pw.pca()` in a pipeline. |
| `variable_selection` | `featureSelection.CARSSelector`, `MCUVESelector`, `SPASelector`, `+internal/{sampleUnitRows,resolveGroupUnits,orthogonalizeColumn}.m` | CARS (schedule, weighted draws, inner RMSECV), MC-UVE (coefficient moments, TopK/Threshold), SPA (projection chain); group draws; MATLAB's mt19937ar stream. JS: `pw.carsSelect`, `pw.mcuveSelect`, `pw.spaSelect`, and the steps `pw.carsSelector`, `pw.mcuveSelector`, `pw.spaSelector`. |
| `mixture` | `regression.CLS`, `regression.PACLS`, `decomposition.MCR`, `+regression/+internal/mixtureBlock.m`, `mixtureStepwise.m` | Every CLS algorithm (LS, NNLS on spectra and/or concentrations, component masks, stepwise F-test selection, IOT with closure and `EstimateScale`), PACLS with supplied, reduced, residual and prediction-time shapes, MCR-ALS with nonnegativity masks, closure, known spectra, initial spectra and MATLAB-stream random starts; the active-set NNLS with fixed entries and closure. JS: `pw.fitCLS`, `pw.fitPACLS`, `pw.mcr`, and `pw.cls()` / `pw.pacls()` pipeline models. |
| `orthogonal` | `preprocessing.OSC`, `OPLSFilter`, `DirectOrthogonalization`, `EPO`, `GLSW` | Fitted on calibration rows (with their responses, nuisance spectra or groups), applied to any rows. JS: `pw.osc`, `pw.oplsFilter`, `pw.directOrthogonalization`, `pw.epo`, `pw.glsw` (pipeline steps); one or more responses; raw binding `OrthogonalFilter`. |
| `smoothers` | `preprocessing.SplineBaseline`, `IModPolyBaseline`, `SNIPBaseline`, `TopHatBaseline`, `GaussianSmoother`, `LOWESSSmoother`, `PSplineSmoother`, `ModifiedSincFilter`, `WaveletDenoiser`, `SIMCADerivative`, `EISC`, `OPLEC`, `SpectralBandFeatures`, `BackgroundFit`, `BEADS`, `VSN` (crate modules `background_fit`, `beads` and `vsn`; with `+internal` `uniformBSplineBasis`, `bandedSelectedInverse`, `searchSmoothingLambda`, `padRows`, `waveletFilter`, `waveletDecompose`, `waveletReconstruct`, `resolveWidth`) | Every option, the details PATworks returns beside the result and the fitted properties; pipeline steps as chain items of `supervised_pipeline` (refitted per fold). JS: `pw.snipBaseline()` and the like, `pw.fitStep`. |
| `batch_monitor` | `monitoring.BatchMonitor` | Every option; cross-validated and resubstitution limits with PATworks' fallbacks, PSI, mean shift; a stream of spectra equal to `compare`. JS: `pw.batchMonitor()`. |
| `control_chart` | `monitoring.ResidualControlChart` | EWMA and CUSUM with every option, targets, missing residuals, chunks; one check at a time. JS: `pw.residualControlChart()`. |
| `kalman` | `monitoring.kalmanFilter`, `kalmanModel` | Fixed steps and irregular times, missing channels, Joseph form, PATworks' checks and identifiers; stepwise and continued runs. JS: `pw.kalmanFilter()`, `pw.kalmanStream()`, `pw.kalmanModel()`. |
| `align` | `monitoring.alignMeasurements` | Lag, window, exposures, exclusions, sequence checks, mean and overlap weights, coverage, causal availability, averaged values. JS: `pw.alignMeasurements()`. |
| `conformal` | `regression.SplitConformalRegressor`, `makeSplits` (holdout) | Hold-out split on MATLAB's `mt19937ar` (`randperm`), whole groups, marginal and joint scores, group maxima, the finite-sample quantile. JS: `pw.splitConformal()`. |
| `lod` | `metrics.limitOfDetection` | PLS of one or several responses, PCR and MLR: scores and residual geometry, h₀ bracket, spectral and response variances from residuals, blanks, CV predictions or values, pseudounivariate limits, legacy conventions. JS: `pw.limitOfDetection`. |
| `bootstrap` | `modelSelection.bootstrapPLS`, `bootstrapPCA`, `+internal/runLatentBootstrap.m`, `alignLatentFactors.m`, `jackknifePlusRanks.m` | Case, group, circular-block and wild (Rademacher, Mammen) resampling; refits through the preprocessing; correlation and Procrustes alignment; percentile, basic, BC and BCa limits; sup-t bands; scores over in-bag appearances; OOB and jackknife+ predictions. JS: `pw.bootstrapPLS`, `pw.bootstrapPCA`. |
| `paired_comparison` | `metrics.pairedModelComparison` (`groupSummary`, `pairedIntervals`) | Weighted RMSE, MAE, bias, SEP, Syx and slope of both models per group; cluster bootstrap of the differences on `mt19937ar`, `linearPercentile` limits. JS: `pw.pairedModelComparison` (pairing by id and fold). |
| `regressors` | `regression.HuberPLS`, `KernelPLS`, `LocallyWeightedPLS`, `LSSVM`, `SBC`, `SPORT`, `DomainInvariantPLS`; `+internal/kernelMatrix.m`, `+internal/+kernel/`, `neighborSearch.m`, `shrinkCovariance.m` | One response each, KernelPLS and LocallyWeightedPLS several too; PATworks' kernels (both helpers, which differ in rounding), stopping rules, guards and identifiers. JS: `pw.huberPls`, `pw.kernelPls`, `pw.locallyWeightedPls`, `pw.lssvm`, `pw.sport` (pipeline models), `pw.sbc`, `pw.domainInvariantPls`; `pw.multiBlockRegressor` and `pw.predictionEnsemble` are composed in `web/patworks.js`. |
| `covsel` | `featureSelection.CovSelSelector`, `+internal/orthogonalizeColumn.m` | One or more responses, `ScaleResponses`, `ResponseWeights`, the drift guard, PATworks' rank and weight errors. JS: `pw.covSelSelector` (a pipeline step), `pw.covSel`. |
| `recursive_pls` | `featureSelection.RecursivePLSSelector` | rPLS weight path on the stable components, `Tolerance`, `Threshold`. JS: `pw.recursivePLSSelector`, `pw.recursivePLS`. |
| `acquisition` | `modelSelection.nextReferenceSample`, `selectAssayBatch` | iGS / GSx / GSy with specimen groups; Gaussian-process uncertainty and far-apart clusters. JS: `pw.nextReferenceSample`, `pw.selectAssayBatch`. |
| `sampling` | `modelSelection.sampleParameters`; the draws of `randomSearch` and `selectionStability` | `mt19937ar` draws (sampleParameters exactly; subsets of `k < n` not MATLAB's `randperm(n, k)`). JS: `pw.sampleParameters`, `pw.randomSearch`. |
| `stability` | `modelSelection.selectionStability` | Frequencies, Jaccard, Nogueira's stability, bands. JS: `pw.selectionStability`, `pw.plsSelectionWorkflow`. |
| `screening` | `modelSelection.screenPLS`, `screenPLSDA` (`runScreen`, `evaluateScreeningUnit`) | Pipelines × counts on all rows and every fold, shared row-wise prefixes, the statistics, Pareto front, sweet spot and rank, of regressions and of PLS-DA. JS: `pw.screenPLS`, `pw.screenPLSDA`, `pw.screeningPlan`. |
| `challenge` | `validation.challengeModel`, `compareChallenges` | The design (grid, axis, required channels, combination), every disturbance, the noise blocks, the judgement per size, boundaries and the comparison rule. JS: `pw.challengeModel`, `pw.compareChallenges`. |
| `spectral_distance` | `metrics.spectralDistance` | Six distances with PATworks' scaling safeguards. JS: `pw.spectralDistance`. |
| `detection` | `metrics.detectionPerformance` | Threshold selection, cohorts, specimens, no-calls, ROC and precision-recall curves. JS: `pw.detectionPerformance`. |
| `classifier_comparison` | `metrics.pairedClassifierComparison` | Units (specimen majority vote), McNemar exact, mid-p and chi-square, accuracy, balanced accuracy, MCC. JS: `pw.pairedClassifierComparison`. |
| `contributions` | `diagnostics.modelContributions`, `plsInnerRelations` | Q and T² amplitudes of PLS, PLS-DA, PCR and PCA models (of rotated and sparse ones in the module of the later families); inner relations of PLS, one or more responses, in four score modes. JS: `fitted.modelContributions()`, `fitted.plsInnerRelations()`. |
| `mccv_outliers` | `outliers.mccvOutlierMap` | Monte Carlo CV of a plain PLS or a pipeline, groups, robust cut-offs, categories. JS: `pw.mccvOutlierMap`. |
| `erfc` | MATLAB `erfc` | Full relative accuracy in both tails (McNemar's chi-square p-value, the broadening edge rule). |
| `spectral_precision` | `validation.assessSpectralPrecision` | Pair-contrast design (subset grouping, Moebius inversion), signed and nonnegative components, scopes, averaging check, contrasts, planning and recommendation, ByMaterial, the bootstrap. JS: `pw.assessSpectralPrecision`, `pw.writeSpectralPrecisionReport`. |
| `uncertainty_propagation` | `validation.propagateSpectralUncertainty` | The perturbations, their draws and the summary. JS: `pw.propagateSpectralUncertainty`. |
| `transfer_projection` | `adaptation.TransferOrthogonalProjection`, `DynamicOrthogonalProjection`, `CanonicalCorrelationTransfer`, `+internal/differenceBasis.m` | TOP (means or differences basis), DOP (kernel scale or Silverman's rule), CCA (`NumComponents`, `NumCanonical`, rank-deficiency warning). JS: `pw.transferOrthogonalProjection()` and the like, transfer methods. |
| `lss` | `adaptation.LoadingSpaceStandardization`, `+internal/lssFit.m`, `lssLoadings.m`, `lssApply.m` | Levels with `LevelTolerance`, replicates averaged, every option but `TemperatureField`, which is one of the pipeline step, PATworks' design checks and identifiers. JS: `pw.loadingSpaceStandardizationStep()`, `pw.loadingSpaceStandardization()`. |
| `registration` | `adaptation.SpectralRegistration`, `PiecewiseSpectralRegistration` | MATLAB's `fminbnd`, `interp1` linear and `islocalmax` (prominence, flat regions) ported; reversed and irregular axes. JS: `pw.spectralRegistration()`, `pw.piecewiseSpectralRegistration()`. |
| `variogram` | `monitoring.variogram` | Every option and output, one series per column. JS: `pw.variogram()`. |
| `kernel_two_sample` | `monitoring.kernelTwoSampleTest` | MMD², bandwidth rules, specimen means, memory limit, permutation p-value (own subset draws). JS: `pw.kernelTwoSampleTest()`. |
| `net_analyte` | `detection.fitNetAnalyteSignal`, `applyNetAnalyteSignal` | Background rank, evaluation blanks and their status, net spectra. JS: `pw.fitNetAnalyteSignal()`, `pw.applyNetAnalyteSignal()`. `MetadataFunctionTransformer` and `checkMetadataFunction` are JavaScript (`pw.metadataFunctionStep`, `pw.metadataFunction`, `pw.checkMetadataFunction`). |
| `reference_run` | `monitoring.replayReferenceRun`, `+internal/referenceScores.m` | Differential absorbance, the CLS least-squares projector, centred gradient (no LOESS), assay matching and eligibility, calibration versions, trailing end-point weights. JS: `pw.replayReferenceRun()` (tables and IDs in JavaScript). |
| `augment` | `augmentation.AddNoise`, `BaselineShift`, `SpectrumScale`, `ScatterShift`, `IndexShift`, `FractionalShift`, `GaussianBroadening`, `internal.RandomState` | Every option, padding mode and error identifier; MATLAB's `mt19937ar` stream (uniform draws bit for bit; normals by the polar method, see Differences). JS: `pw.augmentation`. |
| `robust` | `decomposition.RobustPCA`, `regression.RobustPLS`, `sampleDiagnostics` and `latentDiagnostics` of both | ROBPCA with FAST-MCD, RSIMPLS, distances, limits, exact spans, the robust outlier maps, on `mt19937ar`. In the module of the later families. JS: `pw.robustPca()`, `pw.robustPls()`. |
| `multiway` | `multiway.MultiwayPCA` | PATworks' unfolding, a centred full-SVD PCA, transform, inverse transform, diagnostics. JS: `pw.multiwayPCA()`. |
| `doe` | `doe.modelMatrix`, `diagnostics`, `ResponseSurfaceModel`, `desirability`, `asca` | Model matrices from coded factors, OLS with Student-t intervals, rank, aliases and leverage, desirability, ASCA. `FactorSchema`, `optimizeCandidates`, `joinSpectra`, `planRunSheet`, `exportPlan` and `featureSchema` (`io.FeatureSchema`) are JavaScript. JS: `pw.doe`, `pw.featureSchema()`. |
| `design`, `d_optimal`, `design_space` | `doe.design`, `doe.designSpaceMC` | Seven families of plans, replicates, blocks, whole plots and run orders on `mt19937ar`; the row exchange; Monte Carlo design space of joint or separate response surfaces. JS: `pw.doe.design()`, `pw.doe.designSpaceMC()`. |
| `cosmic_rays`, `detector_noise` | `preprocessing.removeCosmicRays`, `estimateDetectorNoise` | One group of repeat scans at a time: robust line between the scans, limits from the counting noise, events, reasons and donors; read variance from darks, gain from a gamma model of variance against level. With `HampelFilter.despike` in JS: `pw.removeCosmicRays()`, `pw.estimateDetectorNoise()`, `pw.hampelDespike()`. |
| `export_model`, `preprocess::portable` | `io.exportModel`, `io.exportBundle` | PLS, PCR, MLR, LS-SVM, SVR, SVMDA and PCA pipelines, and fitted steps alone, with nearly every step, as Python source; for PLS, PCR and PCA the limits of the calibration rows; `verify.py`. JS: `pw.exportModel()`, `pw.exportBundle()`. |

Conventions follow PATworks: samples in rows, mean-centring inside PLS and
inside every training fold, errors carrying the `patworks:<area>:<Reason>`
identifiers. Indices and fold numbers are 0-based.

## Differences from PATworks

- **Shuffled k-fold gives different folds for the same seed.** The assignment
  algorithm is PATworks', but the random numbers are not MATLAB's `mt19937ar`
  stream. The deterministic designs match exactly. (This is the split option
  `method: "kfold"` of crossValidate and the searches; `pw.makeSplits` draws
  PATworks' own designs, and its folds go in as `foldIds`.)
- **PCA beyond the numerical rank returns zero loadings**, where LAPACK
  returns an arbitrary orthonormal vector. PATworks already excludes such
  components from T².
- **PCA of few components on large data takes a different route** from
  LAPACK's full SVD by default (`Solver` "auto", this port's default; PATworks'
  default solver is "full", the exact SVD (`pw.pca()` defaults to it), available as
  `Pca::fit_with(x, count, PcaSolver::Full)`, `PcaModel.fit(..., "full")`, the
  `pcaSolver` setting of the analysis and `selectSamples({ on: "scores",
  solver: "full" })`). It takes the leading triplets only, with a
  Rayleigh–Ritz step on the data. First a block Lanczos route (`krylov.rs`,
  products with the data only), used when it converges within an allowance of
  the work below, its error bound (the residuals of the kept triplets over the
  gap between the last kept and the first discarded singular value, Wedin's
  theorem) is below 10⁻¹⁰, and two power steps on the residual matrix find
  nothing above the gap; then the cross-product route (`topsvd.rs`), used when
  its bound, ε·s₁²/(s_k² − s_{k+1}²), is below 10⁻⁸; else the exact SVD. Both
  agree with the exact SVD to about 10⁻¹³ on singular values; on loadings, in
  the measured cases (`examples/pca_routes.rs`), the Lanczos route to
  6.4·10⁻¹³ and the cross-product route to 2·10⁻¹¹ (10⁻¹⁰ on tall data). On
  these routes the noise variance is the summed squared residual of the kept
  components.

  **Threat model.** The Lanczos route's start vectors, and the probe of its
  check, are drawn from a stream keyed by a 64-bit non-cryptographic digest
  of the data. For data not constructed against this implementation, a miss
  needs the start block's overlap with a leading singular vector to fall
  below about 10⁻¹⁵, a probability of about 10⁻²⁸ per matrix. Data
  deliberately built against it (choose the digest, find a vector orthogonal
  to the start block and the probe it implies, then set one tiny entry so
  that the data has that digest) can make "auto" miss the leading singular
  value with a small reported error bound
  (`crates/patworks-core/tests/fixtures/krylov_attack_128x200.bin`). Use
  `Solver` "full" where results must be certified (validation, regulated
  work).
- **Preprocessing indices are 0-based** (`Indices`, `Features`, index
  `Start`/`End`, `BandNormalizer`'s index band and `PeakNormalizer`'s
  `Point`); negative values count from the end in both (BandNormalizer
  takes only `End=-1`, as PATworks does). A
  `RangeSelector` with axis positions keeps the inclusive interval, as
  PATworks does. An index axis read from the data is `0..p-1` here where
  PATworks' is `1:p`; on it positions keep index rules in both.
- **`data.window(from, to)` takes the nearest channel** for a limit that lies
  between two, inside the range or outside it; PATworks' `window` keeps those
  inside only. `Infinity` and `-Infinity` leave an end open in both. A range that holds no channel is refused by both
  (`EMPTY_WINDOW`, `patworks:data:EmptyWindow`).
- **`NJobs` is checked and ignored** (one thread). `MaxIterationsAfterWarmStart` is accepted and ignored, as in
  PATworks since 1.0. The baseline and Raman steps refuse NaN and infinite
  input (`MATLAB:validators:mustBeFinite`), as PATworks does; a pipeline
  also refuses a flat spectrum before EMSC (`FlatSpectrum`), as before MSC,
  and one without a slope against the reference.
  PATworks' warnings of a zero spread, band or peak factor, of variables
  without a scale and of intensities below 0 are in `warnings` here (*What a
  step says and learned*); RNV's also when the spread is only the rounding of
  a constant spectrum, where PATworks compares with 0. A singular system with
  `Solver="sparse"` gives the same kind of numbers without PATworks' warning. Whether
  `Solver="banded"` refuses a singular or nearly singular system
  (`SingularSystem`) depends on rounding in its last pivot: AsLS with
  Asymmetry 0 or 1 gives such systems (weight 0 on one side of the
  baseline), and the port, LAPACK's `dpbtrf` and MATLAB's CHOLMOD can
  each refuse a different subset of them. WhittakerFilter takes at most
  10,000 grid values (`LambdaGridTooLong`; PATworks has no limit and its
  default has 41), and refuses a rows × grid criteria matrix that does not
  fit in memory (`CriteriaTooLarge`, only where the matrix itself is
  needed: `select_lambda`). EMSC refuses a
  design with more terms than variables (`TooManyTerms`) before
  allocating it, where PATworks has no bound. Text option values of these
  steps are case sensitive, as PATworks' `mustBeMember` (WhittakerFilter's
  `"gcv"`/`"cv"` excepted, as there); the older steps still accept any
  case in their values.
- **A pipeline refuses NaN and infinite output** of any step
  (`patworks:preprocessing:NonFiniteOutput`, naming the row), and a flat
  spectrum before SNV, MSC, EMSC or a min-max RangeNormalizer
  (`FlatSpectrum`); PATworks warns and passes NaN on. A spectrum also counts
  as flat with a standard deviation of at most 1e-12 of its largest value,
  which PATworks' rule for the range lets through below about 9000 channels.
- **JCAMP-DX and SPC readers** (`jcamp.js`, `spc.js`) follow `readJCAMP`
  and `readSPC`, with `patworks:io:JCAMPYCheck` as `JCAMP_YCHECK`,
  `TruncatedFile` as `TRUNCATED` and so on. They also refuse an axis that is
  not strictly monotonic or has one point (a dataset needs one), read header
  numbers strictly (`##NPOINTS=1,000` is refused; MATLAB's `str2double`
  reads 1000), do not store a DUP run once the table holds more values
  than `##NPOINTS=` (they still read the rest of the table, so a later bad
  character or Y check is reported first, as in PATworks, and the count
  error last; past `##NPOINTS=` a DIF run is summed value by value, with
  PATworks' rounding, for up to 2^24 additions per table, and beyond that in
  one step, which can change which of the two errors a refused file gets),
  give no timestamp for an impossible date (MATLAB rolls
  31 February over), have fixed size limits instead of `MaxBytes`, and
  `SortByTime` only through `pw.datasets.importSpectra`. Ids are titles or file names (`run1.spc#2`), not full paths.
  They accept two files PATworks refuses: JCAMP-DX bytes that start with a
  UTF-8 byte-order mark (the mark is dropped), and an SQZ table whose values
  all start with 5 or -5, so that its only letters are `E` and `e`: read as
  AFFN, an `E` is left over (PATworks stops there with `JCAMPFormat`), and
  the table is then read as SQZ, which is the only reading that uses every
  character. A table that both readings use in full (such as `1E5`) is read
  as AFFN, as PATworks does.
- **OPUS, MRSpectra and tidy-table readers** (`opus.js`, `mrspectra.js`,
  `table.js`) follow `readOPUS`, `readMRSpectra` and `readTable`, with
  `patworks:io:OPUSParameter` as `OPUS_PARAMETER`, `TableColumn` as
  `TABLE_COLUMN`, `InvalidMetadata` as `INVALID_METADATA`, `BlockMismatch`
  as `BLOCK_MISMATCH` and so on. As the JCAMP-DX and SPC readers, they have
  fixed size limits instead of `MaxBytes`, ids from file names
  (`run1.mrspectra#2`) instead of full paths, no SHA-256 in the record,
  refuse a non-monotonic or one-point axis, and keep per-row details in
  `source.spectra` instead of a `SampleMetadata` table. OPUS: an OPUS file
  with more than 65,536 directory entries or 100,000 parameters, or whose
  parameter blocks overlap so that they hold more bytes than the file, is
  refused (`TOO_LARGE`) where PATworks would read it, and a `DAT`, `TIM`
  or `DXU` stored as a number is turned into text as JavaScript writes
  numbers, not as MATLAB's `string`. MRSpectra:
  the JSON is read by `JSON.parse`, not MATLAB's `jsondecode`, with its
  rules where they matter (a number list is a vector, `null` in it is NaN,
  a flat `AxesCoords` list is one coordinate per dimension, a `Shape` of one
  row or column such as `[[2, 3]]` is a vector, `Units` given as one text
  of as many characters as dimensions, such as `"nm"` for two, is the axis
  unit); a list of dimension descriptions, a top-level list or nested
  coordinate lists (`[[1, 2]]` for one dimension) are refused where
  `jsondecode` may give a usable struct or matrix, `Labels` must be texts
  (numbers are ignored, MATLAB converts them; one text of as many
  characters as dimensions is `INVALID_METADATA`, where MATLAB fails on an
  index error), and the limits above on dimensions, label length and
  nesting depth have no PATworks counterpart. Tidy tables: CSV, TSV and TXT text (`fromTable`)
  and `.xlsx`/`.xlsm` workbooks (`fromXLSX`), no legacy `.xls` and no MATLAB
  `table` input, unique non-empty ids (PATworks allows repeated `SampleID`s; here
  `DUPLICATE_ID`), `{ role }` and `{ group }` name columns that become the
  dataset's roles (calibration/test, `UNKNOWN_ROLE` otherwise) and groups
  (PATworks has no such options: `d.role` reads `Samples.Role`), columns with an empty header are ignored
  (MATLAB names them `Var3`), a repeated column name is `TABLE_COLUMNS`
  (MATLAB renames it), cells are read as `fromCSV` reads them (`NA` is
  missing, decimal commas with semicolons or tabs; MATLAB's `readtable`
  makes such a column text), column names as strict numbers (`1d3`,
  `1+0i` and names over 256 characters are not), and SampleIDs are kept as written (`007`, where MATLAB
  reads the number 7).
- **Information about the samples** (`dataset.samples`): PATworks'
  `Samples` table with these differences. The ids are the dataset's own
  (`data.ids`, unique), not a `SampleID` column. Codes with leading zeros or
  more than 15 digits stay text. Columns of two types are stacked as text
  (`patworks:data:Samples` there), one name in two units is `UNIT_MISMATCH`,
  and TRUE and FALSE are 1 and 0 from the start (PATworks turns them into
  numbers once a column has gaps). A time knows whether its zone was given.
  Class labels are stacked when every part has them (PATworks takes the first
  part's class column, with missing labels where another has none).
- **Excel workbooks and importSpectra** (`workbook.js`, `table.js`, `fromXLSX`,
  `importSpectra`) follow `readTable` on an Excel file and `importSpectra`
  with `patworks:io:UnsupportedImportFormat` as `UNSUPPORTED_FORMAT`,
  `NonNumericSpectra` as `NON_NUMERIC_SPECTRA`, `ImportMetadata` as
  `IMPORT_METADATA`, `MemoryBudget` as `TOO_LARGE`, `NativeOnly` as
  `NATIVE_ONLY`. The cells of a sheet are read as `readtable` reads them
  where that is specified (numbers, text, the used range, dates as
  `datetime`), and then as `fromTable` reads a CSV file: date cells are ISO
  8601 text, not MATLAB `datetime` values (a whole serial is a date, a
  fraction adds the time, to the millisecond); booleans are 1 and 0 (MATLAB
  `logical`), except that a spectrum or response column of booleans only
  is refused as PATworks refuses it (a column mixing booleans with numbers
  is read as numbers: how `readtable` types such a column is not
  checked); text that is a number in a spectrum column is that number and
  other text is refused (`readtable` infers a column's type from its cells
  and may make it text or fill NaN). `readtable`'s detection of a header
  row is MATLAB's own; here the first row of the used range is always the
  header for a tidy table, and for `importSpectra`'s plain matrix the first
  row is data only when all its cells are numbers. `{ sheet }` is an
  addition (PATworks' `readTable` reads the first sheet; `readtable` has
  `Sheet`). Legacy `.xls`, `.xlsb` and encrypted workbooks are refused
  (MATLAB reads `.xls` through Excel or its own BIFF reader). `importSpectra`
  returns a `Dataset` (PATworks' second output) with the first output's
  details in `source.import`; it reads one file given as bytes or text,
  not a path, and its `SampleMetadata`, `Rows` and `Columns` are the
  dataset's `source.spectra`, `sourceRows` and `source.import.columns`
  (0-based). A tidy table's `Metadata.SampleIDs` are the ids. The `XAxis`
  of `metadata` must be monotonic (`AXIS_NOT_MONOTONIC`), as every axis of
  a dataset here.
- **Calibration transfer needs its standards.** PATworks' DS, PDS and SST
  fitted without `Metadata.XSource` warn `MissingSource` and return the
  spectra unchanged; `fit()` here requires `{ primary, secondary }` (so the
  three `*_identity` reference cases are skipped). The API also refuses
  standards on two different axes, an id in different rows on the two
  instruments, and NaN in the standards or in the spectra to map; PATworks
  pairs any two matrices of one size. Maps above 2²⁵ values are refused
  (`TOO_LARGE`, above). PDS always keeps its local coefficients in band form
  (`storage` is accepted and recorded but changes only PATworks' memory
  layout; there is no `CoefBand`, `InteriorStart` or `InteriorEnd`), and
  `map()` gives SST's effective map (with the SD scaling), not PATworks'
  unscaled `T`. MATLAB's `rcond` estimate is computed exactly in
  `uncenteredPLS1` (it chooses between `\` and `pinv`, only for nearly
  singular windows). SST asked for more components than the standards'
  rank (NumComponents equal to the number of standards, with the default
  WithMean) sets the directions of round-off singular values (at most
  max(n, 2p)·eps·s₁) to zero, so the map is the one with the rank's count;
  LAPACK returns arbitrary unit directions there, so PATworks' map depends
  on round-off. Warnings are text in `transfer.warnings`, not MATLAB warnings.
- **`interpolateAxis` needs finite spectra** (PATworks' transformers check
  `mustBeFinite`) and gives cubic and pchip an error for a one-point axis,
  as MATLAB's `spline` does; `NJobs` (parallel rows) is not ported.
- **Model-selection workflows.** `randperm(stream, n)` is taken as the order
  of `n` sorted `rand` draws (MATLAB's original `randperm.m`). MATLAB was
  not run; this reproduces four published outputs, which sorting single
  32-bit draws does not: the documentation's `r = randperm(6)` (`6 3 5 1 2
  4`) and `s = rng; r = randperm(8)` (`6 3 7 8 5 1 2 4`) in a fresh session,
  and the MathWorks blog's `rng(0); randperm(10)` and `rng(1);
  randperm(10)` (unit test `randperm_reproduces_the_published_matlab_outputs`).
  Larger `n` are unchecked, so permutation tests reproduce PATworks' row
  orders only as far as that holds. `randperm(n, k)` is a different
  algorithm for every k, k = n included (the documentation's `randperm(8,
  4)` is `6 4 7 3`, then `8 7 5 4`) and is not reproduced; CARS and MC-UVE
  use a stated substitute (below).
  `gridSearch` builds each candidate once (PATworks calls the factory in
  every fold), refits the cross-validated template, reads smaller component
  counts from the largest fit of the same pipeline (PCR then agrees to
  round-off), checks `weights` before any candidate (PATworks fails every
  candidate, then reports `NoSuccessfulCandidates`), and with `errorAction:
  "error"` evaluates every candidate before it throws the error of the first
  failing one. Not ported: `Scoring="model"`, `Metadata`, `NJobs`; at most
  1000 candidates. Without `groups` a design that cuts the dataset's groups
  gives crossValidate's warning. `nestedValidate` takes its
  outer folds from the split options, `foldIds` or `splits`; with groups its default inner design
  is leave one group out (PATworks: three-fold group k-fold), the dataset's
  groups are always kept together (PATworks: with its `Groups` option), the
  default inner k-fold uses the port's stream (above); a time-ordered inner
  design goes by the column that ordered the outer one (PATworks: always by
  the row numbers); a metric of values for a chosen classifier, or the other
  way round, is refused.
  `permutationTest` refuses more than 100000 shuffles, and its workflow
  calls have no global random stream to seed.
- **The page's comparison and van der Voet rule** (PATworks' Compare and
  Model windows):
  - *Use candidate* sets the rule that chose the count, not a fixed number
    (PATworks hands back a model with the number): the page's count is then
    the same, and the recipe, the script and the permutation test know how
    it was chosen. Changing the preprocessing afterwards chooses again.
  - The candidates are the page's ten chains with PLS and PCR, 1–10
    components; PATworks also takes other recipes, models and grids of
    values, and lets a single value be recomputed.
  - PCR is compared up to the numerical rank of the smallest training fold,
    where PATworks marks a candidate as failed if any count fails.
  - The groups are the study's group column; PATworks uses repeated
    `SampleID`s. The page's designs do not keep groups together in the
    folds (PATworks' default design does), so its curves differ there. With
    one group the rule falls back to the lowest RMSECV, where PATworks'
    `randomizationTest` raises an error.
  - The p-values of the counts tested are shown; the curves are drawn as one
    figure per model, with ranks for names.
- **Recipes** are JSON with a model at the end, where PATworks' app saves a
  `Pipeline` of preprocessing steps in a MAT file; neither opens the other's.
  `openRecipe` uses the app's error ids (`patworks:app:RecipeFile`,
  `EmptyRecipe`, `RecipeType`, `UnsupportedStep`, `FittedRecipe`,
  `WorkflowFormat`). The app fills in a position a step leaves empty (from
  the calibration axis); `openRecipe` fills in nothing and refuses.
- **Process monitoring** (`batchMonitor`, `residualControlChart`,
  `kalmanFilter`, `alignMeasurements`):
  - MATLAB's warnings (`patworks:monitoring:LimitFallback`) are returned in
    `monitor.warnings`; row numbers (a chart's `row`, the audit's `scanRow`,
    sparse weights) are 0-based; outputs use camelCase names.
  - A principal axis beyond the numerical rank of the calibration (constant
    or collinear variables) is completed deterministically (unit vectors
    orthogonalised against the other axes), where LAPACK returns some
    orthonormal completion. T² is undefined there in both; Q is the same
    when the components span all variables, and can differ otherwise.
  - A step that holds a fitted model (VIPSelector, SRSelector) is refused in
    `preprocessing`: PATworks looks at `IsFitted` alone, which they pass, and
    takes its limits from held-out rows that the selection has seen.
  - The monitor checks the axis by equality (`AXIS_MISMATCH`) where
    PATworks' `FeatureSchema` raises `patworks:io:FeatureAxis` and also
    checks units; there is no `Metadata` option. Preprocessing is the
    port's steps (no GLSW; no stochastic steps, so no `StochasticPrefix`).
  - The monitoring view's predictions (`patworks.app.Predict`): rows are
    listed in the order they are charted, with their row in the file, where
    PATworks keeps the table in row order; the order comes from the
    spectra's CSV or the files' time stamps, not from a reference table; the
    axis must be equal, where PATworks allows 1e-9; blind mode, the box for
    it, and refusing an order column that could be the references are the
    port's. One response; the window's `Model=`, `Results` and figure export
    are the generated code and the CSV files.
  - The Kalman filter's singularity test uses the exact 1-norm reciprocal
    condition number of the innovation covariance (from its inverse), where
    MATLAB's `rcond` estimates it; they can differ only for a covariance
    within a small factor of the `eps` threshold. The positive
    semidefinite check uses Jacobi eigenvalues.
  - Times are numbers (seconds for the Kalman filter, `timeUnit` for the
    alignment) or JavaScript Dates (millisecond resolution); there are no
    durations, and `lag` and the window are numbers. `F(dt)` and `Q(dt)`
    are JavaScript functions returning a number or rows of numbers.
  - `alignMeasurements` checks the JavaScript side of its inputs (columns,
    clock types, identifiers) before the engine checks the rest, so when an
    input has several errors the first one named can differ from
    PATworks'.
  - An empty stream's summary has NaN PSI and mean shift.
  - `numBins` is limited to 2²⁰, and `numBins` × variables to 2²⁰ bins
    (`patworks:monitoring:TooManyBins`); PATworks has no limit, but beyond
    it the edges and counts would not fit in a browser's memory.
  - Option names and table column names ignore case, so two names that
    differ only in case are refused rather than one silently winning.
- **Not ported:** single precision,
  `ScoreTolerance` outside the path searches (`plsPathSearch`,
  `plsdaPathSearch`), and the PATworks methods docs/PORTING.md lists as not
  ported.
- **Labels.** Numeric labels of `regressionStatistics` are written as
  MATLAB's `string` does for a scalar double (num2str's digit count:
  integers in full, otherwise max(1, ⌊log₁₀|x|⌋ + 1) + 4 significant digits
  in C's `%g` form, rounded half to even on the exact binary value as glibc
  does; checked against Python's `%g` on 324 values, ties included), as read
  from MATLAB's documentation; MATLAB was not run. Integers of 10¹⁵ and more
  may be written differently. Labels mixing strings
  and numbers, and text with lone surrogates, are refused. Whitespace-only
  labels are refused as MATLAB's `strtrim` decides (a no-break space is a
  label). Bootstraps are limited to 2²⁴ kept values (above).
- **Metrics.** `pw.evaluateMetric` refuses classification names (they are
  `pw.classificationScore`'s). `crossValidate` and `gridSearch` refuse an
  infinite RPD with PATworks' RPD message on every route; PATworks'
  component-path route gives its general "nonfinite" message there. Field
  names are camelCase (`referenceSD`, `rpdPerOutput`, 1 value). An unscaled
  `pls()` whose references are beyond 2^±256 is fitted to them times a power
  of two and scaled back (exact), where MATLAB's `norm` guards itself; other
  models are not guarded at such units. JSON text
  has no infinities: `summarizeWorkflow`'s `json` writes them as null, as
  MATLAB's `jsonencode`.
- **`evaluate` in JavaScript keeps missing values.** Unweighted, a NaN or
  infinite reference or prediction gives NaN or infinite metrics rather
  than PATworks' `InvalidResponses` error (the page and scripts relied on
  this before the metrics were ported); the Rust `metrics::evaluate` refuses
  them as PATworks does.
- **Missing values.** Spectra with NaN run behind a leading
  `fittedImputerStep()` on more routes than in PATworks: `permutationTest`,
  `splitConformal`, `predictionEnsemble`, `screenPLS`, `plsPathSearch`,
  `plsdaPathSearch`, `selectSamples`, `bootstrapPLS` and `bootstrapPCA` take
  them here. PATworks refuses NaN in the last eight whatever fills it, and in `permutationTest` when X is a
  plain matrix; a `SpectralData`, which a dataset here corresponds to, goes
  to the workflow unchecked and runs there with gaps, behind an imputer or
  with `MissingX="em"`. The imputer is refitted in each of their fits,
  so no held-out row touches the fill values; a resample in which a variable
  has no observed value fails as any other failed fit. They do not take
  `missingX: "em"`, having no place to report an imputation that stopped; for
  `permutationTest` that is a restriction of its pipeline template: a
  workflow function that cross-validates such a pipeline itself runs, as in
  PATworks.
  `imputedCrossValidate` with `strategy: "interpolate"` interpolates along
  the axis, as the step does; PATworks' function does so along the variable
  numbers, which on an uneven axis moved predictions by up to 6·10⁻⁴ of a
  response of order 1. TSR is computed from a direct factor of the
  covariance instead of a singular value decomposition: equal up to rounding.
  Where PATworks warns while a search or a cross-validation runs, the text is
  in the result's `warnings`.
- **PLS-DA and the classification metrics.** Labels are numbers or
  strings: MATLAB's logical, integer-typed and categorical labels have no
  counterpart (use numbers or text; PATworks orders categorical classes by
  their text too, and so does the port, by UTF-16 code units as MATLAB).
  Dataset classes may not be empty strings (PATworks' `PLSDA` accepts `""`
  as a class; `classificationReport` reads it as "not assigned"). `plsda()`
  needs `components`, like `pls()` (PATworks defaults to 2). Its
  `diagnostics()` gives T², Q and DModX with their limits, as that of `pls()`,
  not PATworks' list of arrays. Not ported: single precision, metadata. `plsdaPathSearch` takes fold ids and any makeSplits design
  (`splits`), metric names or scoring callbacks and `groups` (model-selection
  completions), no `Seed` or `NJobs`, and refits through the pipeline. `crossValidate` of a
  `plsda()` pipeline is the path search with one candidate: it scores the
  curve and chooses `bestComponents` by balanced accuracy, the default of
  `plsdaPathSearch`, where PATworks' `crossValidate` of one classifier
  defaults to accuracy (both are returned). `evaluate` of class predictions
  weights every metric but the report (PATworks' report takes no weights)
  and does not score by group. At most 1000 distinct classes are taken by
  the metrics, the report and PLS-DA (`TOO_MANY_CLASSES`,
  `patworks:metrics:TooManyClasses` or
  `patworks:classification:TooManyClasses`): the confusion matrix is
  K × K, and continuous values passed as labels would otherwise ask for
  gigabytes. PATworks has no such limit. A count beyond what the training
  folds support fails with PATworks' message plus the bound (the smallest
  training set and the number to choose at most).
- **SIMCA, k-NN and discriminant analysis.** A strict SIMCA label that is
  not assigned is `null`, and numeric classes stay numbers; PATworks'
  strict labels are strings, `""` when not assigned, with numbers turned
  into text. `evaluate` and `crossValidate` score them as `SIMCA.score`
  does (`accuracy(string(y), string(predict(X)))`: both as text, `""` one
  more class, always wrong). That is a deviation for `crossValidate`:
  PATworks' `crossValidate` passes the labels to its metrics unconverted,
  so a strict SIMCA with numeric classes there raises
  `patworks:metrics:InvalidLabels` (numbers against strings); the port
  converts both to text and scores. Labels are numbers or strings
  (no categorical or logical types, so `"mostprobable"` cannot keep a
  categorical type). There is no `NJobs` (SIMCA fits its classes in turn),
  `Metadata`, `score` method (`pw.evaluate` gives the accuracy, and R² for
  k-NN regression) or `diagnostics()` of k-NN (`neighbors()` gives
  `findNeighbors`; k-NN regression's `diagnostics()` is `pw.evaluate`).
  SIMCA's T² limit takes `1 - z` by
  subtraction and k-NN expands the squared distance, as PATworks does, so
  rounding, not exact arithmetic, orders neighbours at equal distance there
  too (the rounding itself is the port's, not MATLAB's BLAS); the shrinkage ladder's condition test reads the diagonal of the
  port's Cholesky factor (MATLAB's `chol`: the same test on LAPACK's
  factor). `crossValidate` refits the whole pipeline per fold (as
  PATworks) rather than sharing row-wise steps across folds; no
  `ReturnModels`.
- **Influence and sample diagnostics** (`influence`, `sample_diagnostics`,
  `latent_diagnostics`). The models are the port's: MLR, PCR
  and PLS with one response or more, also in JavaScript, where
  each response has its own entry in `perResponse`; the
  `sampleDiagnostics` of PLS-DA and KernelPLS are ported (wave 8, see
  "Model completions"), and so are `sampleDiagnostics` and `latentDiagnostics`
  of the robust models (wave 12, see "Robust PLS"); rotated and sparse models
  have T², Q and contributions as methods of their own, and no
  `latentDiagnostics`, which PATworks refuses for them too. There is no `NJobs`, `Metadata` or
  `SampleMetadata` (the rows' groups are the only metadata the port's steps
  read); refits run one
  after the other. In JavaScript the training and refit rows are given by
  id, and the table has `position` (0-based) and `id` instead of `Row`,
  `SampleID` and `Occurrence` (ids are unique in a dataset), `cohort` is the
  row's role, and it does not carry PATworks' `Unavailable`,
  `TrainingOnly` and `References` tables; `cooksDistance()` returns the
  values and labels in one call (PATworks' detector is fitted, then asked
  about the same rows). Numerically: the design's thin SVD is the port's
  Jacobi SVD and its re-orthonormalisation modified Gram–Schmidt (PATworks:
  LAPACK SVD and QR; the hat values do not depend on the basis); score Gram
  matrices are inverted by scaled Gauss–Jordan; a new row's leverage
  switches to the pseudo-inverse when the exact 1-norm reciprocal
  condition of the Gram matrix is at most 10⁻¹² (MATLAB's `rcond` estimates
  it); spectra must be finite. `scoreEllipse` takes its axes from the
  closed-form eigenvectors of the 2 × 2 covariance, each signed so that its
  largest entry is positive: the curve is the same set of points as
  PATworks', but may start at a different point or run the other way, as
  LAPACK's eigenvector signs decide there. As in PATworks a Q limit that
  is undefined (an exact fit) is replaced by the smallest normal double in
  the table, so every Q above zero is over it. `scoreEllipse` draws at most
  100 000 vertices (PATworks sets no limit; the curve is allocated in the
  engine). `pcr()` stores its calibration scores as the projection Z·P of the
  centred (scaled) rows on its loadings, which is what `transform` computes;
  PATworks stores U·s from LAPACK, equal to it to rounding. On large data
  the port's leading-triplet SVD route gives a U·s that misses Z·P by more
  than the 128 eps n of PATworks' calibration check, which would refuse the
  model's own rows; predictions do not use the scores and are unchanged.
- **Interval PLS searches** fit every fold with the exact IKPLS fit;
  PATworks' batched PLS1 engines (fold Gram matrices, which agree with the
  exact fits to about 10⁻¹² and which PATworks uses only where its cost model
  predicts a gain) are not ported. `Strategy="genetic"` follows PATworks step
  for step on MATLAB's `mt19937ar` stream, but MATLAB's `randperm(stream, n, k)`
  is not known here: a seed gives other combinations than in MATLAB. Its options
  are refused with another strategy, where PATworks passes them over. No
  callback scoring (refused; until wave 12 a function was
  passed over and the RMSE taken), `Seed` for the steps (none here draws
  random numbers), `NJobs`, PLS options other than `Scale` and `Algorithm` (`scale` and `algorithm` here; the others are for gaps, which these searches refuse, and single precision), `Work` and
  `Execution` reports. A list of splits whose fitted rows would hold more than
  2²⁴ values is refused (`BUDGET_EXCEEDED`; PATworks has no limit). Without
  `groups`, folds or splits that cut the dataset's groups give a warning, as
  in `crossValidate`.
  Results are JavaScript objects (`results`, `subsets`) rather than tables.
  A preprocessing recipe may not change the width (`IntervalPreprocessingWidth`).
- **Selectors**: the inner search of `IntervalPLSSelector` takes `scale` and `algorithm` of its PLS.
  FoldPLSSelector's supporting model is a `pls()` step (of `components` and `scale`
  alone, fitted by "ikpls1") or a `plsda()` step
  (`supportModel`; PATworks' `ModelFactory` is a function handle), not
  RobustPLS or HuberPLS, and takes no option for gaps. A `plsda()` there is
  refused before a regression model when the pipeline is built, whatever the
  references (PATworks takes whole numbers for classes).
  A selector that keeps no variable is an error when it is fitted
  (`patworks:featureSelection:NoFeaturesSelected`: `INVALID_STEP` from `fit`,
  `CV_FAILED` from `crossValidate`); PATworks warns with that identifier and
  the next step fails. `intervalSteps` returns `selectFeatures` steps with
  0-based variables.
- **CARS, MC-UVE and SPA.** For a seed the draws are not PATworks': MATLAB's
  `randperm(stream, n, k)` is not reproduced (for any k, k = n included:
  with `sampleFraction: 1` the rows are all drawn, but the stream is left
  elsewhere than MATLAB's), and the port draws the k units as the first k
  of the sorted order of n `rand` draws (see
  *Variable selection: CARS, MCUVE, SPA*). The distributions match; the
  selected variables for a given seed do not. `groupField` names the dataset's groups or a column of
  `dataset.samples`, one for all steps of a pipeline (PATworks: any Metadata
  field per step), and is not checked with `isvarname`. PATworks' fold-Gram engine for the CARS RMSECV and batched
  PLS1 for MC-UVE are not ported: each fit is exact (PATworks' fast paths
  agree with exact fits to about 10⁻¹²). `ReturnSamples` rows are 0-based
  and also given as ids. CARS's per-variable `scores` (rounds survived) and
  MC-UVE's and SPA's `path` are port additions read from PATworks'
  properties. MATLAB's global stream is never touched (there is none here).
  The `NoFeaturesSelected` rule of the selectors above applies.
- **Selector steps outside regression pipelines.** No selector step
  (FoldPLS, IntervalPLS, CARS, MC-UVE, CovSel, rPLS, SPA) runs in a
  `plsda()` pipeline, a `plsdaPathSearch` candidate or
  `batchMonitor`'s preprocessing, which have no numeric reference values
  (`UNSUPPORTED_PIPELINE`; see *Where selector steps run*), except SPA, which
  learns none, and, before a classifier, FoldPLS with a `plsda()` as its
  `supportModel`, which learns the classes. Or select first and
  keep the columns with `selectFeatures`. The selectors that learn from a
  response (all others) are refused in `simca()`, `knn()` and
  `discriminantAnalysis()` pipelines too (`UNSUPPORTED_PIPELINE` when
  built, naming the step and the model): PATworks' `Pipeline` gives a
  classifier pipeline's steps the class labels, which CARS, MC-UVE, CovSel,
  rPLS, interval PLS and fold PLS (with its PLS support model) refuse as a
  response, and the port would otherwise select from the dataset's numeric
  reference values. `selectSamples` refuses them all but SPA
  (`INVALID_OPTION`: the references of future test rows would shape the
  split), CovSel and rPLS included.
- **Orthogonal filters** (OSC, OPLSFilter, DirectOrthogonalization, EPO,
  GLSW). PATworks' fit metadata are options of the step: `xExternal`,
  `externalSampleIDs` and `xReference` for `Metadata.XExternal`,
  `ExternalSampleIDs` and `XReference`; GLSW's grouped mode on the fitted
  rows takes `dataset.groups` for `Metadata.SampleIDs`. The old fallback that
  read `SampleIDs` as labels of the external rows is not there (labels go in
  `externalSampleIDs`; the fitted rows' groups never label external rows, as
  in PATworks for SpectralData). A selection before the filter cuts
  `xReference` as well as `xExternal` (PATworks cuts only `XExternal`, so
  paired GLSW after a selection fails there with `PairedReferenceSize`).
  Where PATworks' result depends on LAPACK's arbitrary vectors the port
  differs: DirectOrthogonalization with more components than the rank of
  the residual removes nothing along the extra directions (PATworks removes
  arbitrary ones), OPLS with X'Y = 0 is refused (`ZeroNorm`), and OSC
  `"fearn"` with more components than min(n, p) is refused at fit
  (`TooManyComponents`; PATworks fits it and then fails in `transform`), as
  is Fearn with more components than the rank of Z, X with its part along
  X'Y removed, at most rank(X) − rank(X'Y) (`TooManyComponents`, naming the
  rank; PATworks removes arbitrary directions beyond it). Several responses are
  brought to like size before X'Y, each by a power of two: the directions have
  no units, but PATworks' `pinv` takes a response 1e-8 the size of another for zero. A filter that
  leaves no variation for the model after it is refused in a pipeline
  (`NoVariationLeft`, a port addition; the filter on its own, the raw
  binding, fits as PATworks). The
  few leading directions of DirectOrthogonalization, OSC Fearn, Sjöblom's
  start and EPO or GLSW with a component count come from PCA's fast routes
  on large matrices (see PCA above; exact SVD below 64 rows or variables), to
  about 10⁻¹¹ of the exact SVD. Classifier pipelines (PLS-DA,
  SIMCA, k-NN, discriminant analysis) take EPO and GLSW, which learn no
  response, and the bootstraps refit every filter per replicate (see
  "Uncertainty and filter completions"); the filters are not available in
  `preprocess()`,
  or (OSC, OPLSFilter, DirectOrthogonalization) classifier pipelines,
  `plsdaPathSearch`, `batchMonitor` and `selectSamples`, and `crossValidate` does not report their warnings per
  fold. `gridSearch`, `permutationTest` and `nestedValidate` (through
  `gridSearch`) take them in `pls()`, `pcr()` and `mlr()` pipelines as in
  the wave-7 regressors' pipelines: such a candidate is refitted on every
  training fold through `fit` and `predict` (its filters with that fold's
  nuisance matrices and groups), which gives the manual per-fold fits'
  RMSE (`tools/check_orthogonal.mjs`, 10⁻¹²).
- **Selection workflows** (`screenPLS`, `screeningPlan`, `randomSearch`,
  `selectionStability`, `CovSelSelector`, `RecursivePLSSelector`,
  `nextReferenceSample`, `selectAssayBatch`). `randomSearch` and the random
  subsamples of `selectionStability` need MATLAB's `randperm(stream, n, k)`
  for `k < n`, which is not reproduced (see the model-selection workflows
  above): they take the first `k` of the port's `randperm(n)` on the same
  `mt19937ar` stream, so their draws are not PATworks' (supplied
  `resamples` are used as given). `screeningPlan` and `screenPLS` with `mode:
  "random"` draw on that stream too, not PATworks' `mrg32k3a`, and refuse
  more than 10⁶ combinations; `screeningPlan`'s random mode needs the
  extras module loaded (`await pw.loadExtras()`). A stage option is one step
  or a `pw.stepChain()` of several. The screens have no
  `Metadata` (a step that reads the groups gets those of the dataset) and no
  `NJobs`. With several responses a stage option that learns from one alone
  (`oplec()`, `carsSelector()`, `recursivePLSSelector()`) is refused before the
  first fit, where PATworks lets its candidates fail. Models and pipelines are
  numbered from 0. `RMSECV` ties and every rule are PATworks';
  `elitePool.supportMasks` are the variables of the all-rows fit.
  `selectionStability` has no batched PLS route
  (a `plsSelectionWorkflow` selector is fitted per subsample; the selections
  are the same). nextReferenceSample's
  specimen ids are 0-based rows when no groups are given (PATworks':
  1-based); selectAssayBatch's clusters are 0-based. A selector that keeps
  nothing is an error when fitted, as for the other selectors. A
  `selectionStability` selector that returns a plain number array of length
  p holding only 0s and 1s is refused (`StabilitySupport`) as ambiguous
  between a mask and 0-based indices; PATworks refuses such a vector as
  well (indices below 1) unless it is all ones, which it reads as column 1.
- **Bias correction**: a slope on fewer than `minSamples`
  rows is a `warnings` entry instead of PATworks' `BiasFewSamples` warning;
  `diagnostics()` is not ported (`pw.evaluate` on the corrected predictions
  gives the metrics).
- **Mixture analysis** (`fitCLS`, `fitPACLS`, `mcr`, `cls()`, `pacls()`).
  `rcond` in the solver's switch between the normal equations and the SVD
  (at 10⁻¹⁰) is the exact 1-norm value, where MATLAB uses LAPACK's estimate;
  `G \ h` is Cholesky (LU if that fails), as MATLAB's backslash for a
  symmetric matrix with a positive diagonal. A closure solve (IOT, MCR
  `closure`) uses the normal equations of the null-space problem while their
  rcond exceeds 10⁻⁶, and the SVD of `A N` otherwise, which PATworks always
  uses. The normal equations err by about cond(A N)² eps against the SVD's
  cond(A N) eps, so with that switch the two differ by at most about 10⁻¹⁰
  relative (a switch at 10⁻¹⁰, as for the other solves, would allow about
  10⁻⁷: 3·10⁻⁸ was measured on a nearly dependent IOT library, now 10⁻¹³);
  on beer, MCR with closure takes about a third of the time of the SVD
  route. `NJobs` and the `Execution` records are not ported (one thread).
  Every mixture model checks that a dataset given to `predict()`,
  `diagnostics()` or `score()` is on the fitted dataset's axis
  (`AXIS_MISMATCH`), as fitted pipelines do; that is stricter than
  PATworks, which checks an axis only for CLS with `Algorithm="iot"` and an
  axis passed explicitly in `Metadata` (its `FeatureSchema`). Matrices of
  the fitted width are accepted, as in PATworks. PACLS's residual shapes come
  from PCA's leading-triplet routes when 4 r ≤ min(n, p) and min(n, p) ≥ 64
  (Krylov or cross-product with a Ritz step on the data, each within its
  error bound, else the exact SVD; the count of independent shapes is still
  decided on s_r as PATworks does): `residualSingularValues` then holds the
  leading r values only, not all of them, and `residualSingularValuesComplete`
  is false (true whenever all min(n, p) values are there). The signs of PACLS's reduced and
  residual shapes (singular vectors) may differ from MATLAB's, and with them
  the signs of `augmentationScores`; concentrations and reconstructions do
  not depend on them. An empty `nonnegativeComponents` list is read as
  CLS's default `false(0,1)` (no mask), where MATLAB refuses a double `[]`;
  an empty `numAugmentationComponents` is the default, as PACLS.m's
  `~isempty` guard reads it. `score()` takes a vector of one concentration
  per row as a column, as `diagnostics()` does (PATworks' `responseMatrix`
  rule); PATworks' `score` passes the reference to `metrics.r2` unchanged,
  which refuses a flat list for a one-component model.
  `mcr()` also returns `rejectedObjective` (not in PATworks): the normalised
  objective of the step whose rise ended the run, else null. CLS's
  `ZeroScale` warning (EstimateScale rows with no positive fit) is a
  `warnings` entry of the prediction. MCR's
  `reconstruct` and `residuals` are those of the fit (`C S` of the last
  accepted iteration); `predict()` re-solves the concentrations as
  PATworks' `predict` does. In a pipeline a fixed library reports one
  `component`, where PATworks predicts them all.
- **Baselines, smoothers, EISC, OPLEC, band features** (`smoothers`).
  SplineBaseline's `Indices` and SIMCADerivative's `OutputIndices` are
  0-based, and an index axis `0..p-1` from the data counts as no axis
  (PATworks' `1:p`), so widths are then in variables; without an axis,
  `FittedAxis` (GaussianSmoother, LOWESSSmoother, PSplineSmoother) is
  `0..p-1` (PATworks' `1:p`; only differences enter the fit). In JavaScript
  they are pipeline steps of `fit`, `predict`, `crossValidate`,
  `gridSearch`, `nestedValidate`, `permutationTest`, `splitConformal` and
  the bootstraps (refitted per replicate: see "Uncertainty and filter
  completions"), and of `batchMonitor` where they learn no reference values
  (`UNSUPPORTED_PIPELINE` otherwise); `plsdaPathSearch` refuses those that learn from
  numbers (`INVALID_STEP`), and the interval searches SIMCADerivative, which
  crops the spectrum. `crossValidate` of a `plsda()`
  pipeline with them refits every training fold, with one PLS-DA fit per
  component count (the engine's path search, which plain chains take, fits
  the largest count once; both give the manual per-fold fits' labels,
  `tools/check_smoothers.mjs`). A `plsda()` pipeline with them fits
  and predicts, except with EISC without `constituentSpectra` or OPLEC:
  PATworks' `Pipeline` gives them the labels it is fitted on and refuses
  text labels as their response, and the port's labels are text, so
  `pw.pipeline(...)` gives `INVALID_STEP` for every classifier rather than
  fit them on the reference values; `plsdaPathSearch` refuses the whole
  search when a candidate holds one, where PATworks records that
  candidate as failed);
  SpectralBandFeatures' transform with `pw.fitStep` is a dataset on the axis
  0..k-1 with the names in `featureNames` (as a pipeline step: see *Steps in
  branches* below), and its units are the axis unit for positions
  and none for areas and heights (datasets carry no intensity unit). OPLEC
  takes one response column, EISC several; reference values that are all missing
  give `MISSING_RESPONSE` (`patworks:preprocessing:MissingResponse`).
  EISC refuses (`SingularSystem`) what PATworks tests against the largest rest
  of a spectrum in the same call alone: terms that span every variable, and a
  flat spectrum by itself, where that rest is rounding too. On order + 2 variables or
  fewer it estimates no constituents: its polynomial alone makes every spectrum
  the reference.
  OPLEC's `Loadings`, `Alpha` and `Beta` carry the signs of the port's
  singular vectors (leading ones by PCA's routes on large data); the path
  lengths and corrected spectra do not depend on them. EISC's
  `FittedConstituents` is one row per constituent (PATworks: p × r).
  PSplineSmoother takes at most 10,000 `LambdaGrid` values (PATworks has no
  limit; its default has 41). PSplineSmoother with `Lambda=0` on a singular
  system (empty knot segments) falls back to a dense pivoted LU, as PATworks falls back to
  `\`: such systems give arbitrary numbers that differ between codes.
  ModifiedSincFilter with `dimension: 1` smooths across the rows it is given,
  as PATworks does, so a cross-validation smooths each held-out fold among
  itself. PATworks' warnings (OPLEC's non-positive path lengths) are in
  `fitted.warnings` of `pw.fitStep` (the fit's, then the last transform's).
  In a pipeline, calibration rows that OPLEC returns as NaN stop the fit
  (and a fold of `crossValidate`) with `NON_FINITE_OUTPUT`, whose message
  carries PATworks' warning (PATworks warns, then the model's fit fails);
  at `predict`, and in the held-out rows of a cross-validation, such a row
  stops with `NON_FINITE_OUTPUT`, which names it (PATworks warns, and the
  model then refuses the NaN row; with a FittedImputer after OPLEC, PATworks
  fills the row and predicts from it, which is refused here). In
  `bootstrapPLS` a replicate that cannot correct one of its out-of-bag rows,
  or a row of `queryX`, is a failed replicate, as in PATworks: it counts in
  `numFailed` and leaves the intervals.
- **More regressors** (HuberPLS, KernelPLS, LocallyWeightedPLS, LSSVM,
  SPORT, SBC, DomainInvariantPLS, MultiBlockRegressor, PredictionEnsemble):
  one response each but for KernelPLS, LocallyWeightedPLS, LSSVM, MultiBlockRegressor and PredictionEnsemble, which take several as PATworks' do; no `NJobs`, `Metadata`, persistence or fitted
  templates, and no `score`/`diagnostics` methods but the ensemble's `score` and those of the
  multi-block model (`pw.evaluate` scores the predictions). SBC's `fit(noise)` takes no responses, so PATworks'
  `NoiseCalibrationOnly` error cannot arise. SPORT's views and
  di-PLS's `preprocessing` take every unfitted step, and as in PATworks
  no filter along the samples (`dimension: 1`) and no step that holds a fitted model
  (`vipSelector`, `srSelector`), also in a branch
  (`patworks:regression:SpectralView`). PATworks' di-PLS gives a target without
  metadata that of the source; here a step that reads groups then refuses the
  target. The PLS model, the fitted steps and the PriorScoreCoefficients of
  SPORT's views are not given. MultiBlockRegressor
  takes an object of named blocks (datasets or `{ X, ids }`) instead of
  `SpectralData` blocks and PATworks' `BlockSpec`, and predicts in the first
  block's order. PredictionEnsemble's `cvWeighting` folds are this port's
  shuffled k-fold, so for the same seed they (and the weights) differ from
  PATworks' (see the first item). di-PLS gives PATworks' model but computes
  it differently: the row-span basis from a Householder QR (as MATLAB's
  `qr`), and `V f(Λ) V'w` through a tridiagonal reduction and implicit QL
  instead of `eig`; the same to rounding (10⁻¹⁵ on beer against a full-space
  NumPy `eigh`). Warnings (HuberPLS not settling, fewer components than
  asked, a SPORT view that adds nothing) are `warnings` entries.
  KernelPLS's inner matrix and LSSVM's bordered fallback are inverted when
  the exact 1-norm reciprocal condition `1 / (‖A‖₁ ‖A⁻¹‖₁)` exceeds 10⁻¹²;
  MATLAB's `rcond` is LAPACK's estimate, which is never below the exact
  value, so a matrix right at the threshold may take `pinv` here where
  MATLAB inverts (no test case is near it). In `crossValidate` these models
  have no RMSECV curve (`rmsecv`, `rmsec`, `bestComponents` are `null`).
- **Validation group.** The random numbers of `challengeModel` (noise,
  `noiseSD`) and the splits of `mccvOutlierMap` come from MATLAB's
  `mt19937ar` stream, not PATworks' `mrg32k3a` substreams and `randn`
  (see the validation section): reproducible, the same documented
  properties, other numbers than PATworks for the same seed. `challengeModel`
  takes a dataset (its axis and units are the defaults, and its reference
  values are the default `y`; pass `y: null` for none), `requiredChannels`
  as 0-based columns or a mask, and `calibration` must be the model's own
  calibration rows (its T² and Q limits are those of `diagnostics()`;
  PATworks fits HotellingT2 and QResiduals on any `CalibrationX`); results
  hold `[severity][repeat]` arrays instead of n × S × R arrays, and no
  `Metadata`. `pairedClassifierComparison` takes two prediction tables or
  two `crossValidate` results of classifier pipelines (`plsda()`,
  `simca()`, `knn()`, `discriminantAnalysis()`) with the dataset they ran on
  (`dataset` and `specimenIds` replace `SampleInfo`). `mccvOutlierMap` has
  no `NJobs` or `Execution` and uses the dataset's ids as `SampleIDs`. A
  step that reads the rows' groups (GroupCenter, GLSW in grouped mode, CARS
  and MC-UVE with `groupField`) gets those of each split's rows; PATworks
  hands every split the `Metadata` of all rows, whose number such a step
  refuses, so there each of its splits is skipped. Without groups the call
  is refused here, as `fit` is.
  `challengeModel` and `propagateSpectralUncertainty` take any fitted
  regression model with numeric predictions (pipelines with selectors,
  filters or smoothers, the wave-7 regressors, ensembles, `knnRegression()`,
  `cls()`); fitted classifiers are refused (`UNSUPPORTED_MODEL`). `modelContributions` covers `pls()` and `pcr()`
  pipelines, of several responses too, `plsda()`, `pw.pca()` and what turns or thins it, and
  `simca()` with `{ class }`.
  Severities, thresholds and p-values match PATworks wherever no random
  draw enters.
- **Validation group, part 2.** `assessSpectralPrecision` takes the
  study as an object of columns, an array of rows, the text of a CSV file (no
  file name) or the `samples` of a dataset; left out, it is the columns of the
  dataset itself. With a dataset and a ScanID column a study that is given joins
  on the dataset's ids, and `samples` brings its own ids for that. IDs are
  compared as they are written, so "1.10" and "1.1" of a number column are two
  preparations, where MATLAB's `readtable` reads one number. Bootstrap normals are
  the inverse CDF of `mt19937ar` `rand` draws, not MATLAB's `randn`, and
  `propagateSpectralUncertainty` draws from one `mt19937ar` stream instead
  of `mrg32k3a` substreams per batch (see the section): other numbers for
  the same seed. `maxMemoryMB` is accepted (the port works channel by
  channel); `Metadata` is not ported; results hold no `Version`.
  `writeSpectralPrecisionReport` returns its files as content (figures with
  `includePlots: true`, no .mat file); its CSVs write numbers with 15 significant digits,
  booleans as 1/0 and 0-based rows.
<!-- wave 7: adaptation group -->
- **TOP, DOP and CCA need their data**: without `Metadata.XSource` PATworks
  warns `MissingSource` and returns an identity step; the port refuses to fit.
  DOP's two data sets are datasets: `primary` the calibration (PATworks'
  XSource and YSource), `secondary` the new samples (X and y); reference
  values that are all NaN are PATworks' missing responses.
- **LSS** takes the designed set itself (`fit(design, { sampleIds,
  temperature })`: PATworks' X with SampleIDs, or Metadata.XExternal, which
  give the same model) and temperatures per call; as a
  pipeline step, with `temperatureField`, it is `pw.loadingSpaceStandardizationStep()`.
  Labels sort as
  numbers or by code unit (MATLAB `unique`); the model does not depend on
  their order.
- **Registration** needs a dataset with axis units (PATworks' `XAxisUnits`);
  `register()` returns plain lists rather than a struct of tables. A pipeline
  names every spectrum that a registration cannot align; PATworks stops at the
  first. `interpolateAxisStep()` refuses new spectra in another unit, and a grid
  beyond the spectra where nothing fills it.
- **kernelTwoSampleTest's permutations** draw their subsets from MATLAB's
  `mt19937ar` stream with the given seed, by a partial Fisher–Yates shuffle
  (`j = i + floor(rand·(N − i))`, afresh per permutation, then sorted), not by
  MATLAB's `randperm(stream, N, k)`, whose algorithm is not published. The
  null distribution is the same; individual null statistics and p-values for
  a seed differ from MATLAB's (PATworks' tests assert only properties of
  them, which hold).
- **Metadata functions** are JavaScript functions; PATworks' `nargin` is the
  function's `length` (0, a rest parameter only, counts as variadic). They
  receive a dataset (or `{ X, rows, cols }`) copy, not a MATLAB matrix.
- **replayReferenceRun** takes 0-based `component`, `libraryVariables`,
  rows and channels (PATworks: 1-based), lists of rows instead of tables,
  numbers or Dates instead of numbers, durations or datetimes, and null
  where PATworks has NaN, NaT or missing. Numeric identifiers are written
  with `%.17g` (also an assay's `Analyte`, which PATworks converts with
  `string`). `SpectralWindow` above 1 is refused, `LibraryModel` is not
  returned, and the reference-scan error lists 0-based channels.
<!-- end of wave 7: adaptation group -->
- **No MATLAB warnings.** Where PATworks warns, the Rust port exposes the
  fact as a value (`max_stable_components`; NaN rows from SNV). The JavaScript
  API is stricter: it refuses flat and non-finite spectra with an error, and a
  fitted pipeline lists unstable components in `warnings`.
- **bootstrapPLS and bootstrapPCA draw other resamples for the same seed.**
  PATworks draws replicate b from substream b of an `mrg32k3a` stream; this
  port has no MRG32k3a and draws every replicate in turn from one MATLAB
  `mt19937ar` stream seeded with `seed` (0 by default, as PATworks). The
  intervals have the same definitions (checked against an independent
  NumPy implementation fed the same draws), but their values differ from
  PATworks' by Monte Carlo variation. Every replicate is refitted
  (PATworks' batched PLS1 engine equals refitting "to round-off"); runs are
  serial (`NJobs` is not ported). `Metadata` and `SampleMetadata` are not
  ported: the rows' groups are drawn with the rows (GLSW's grouped mode
  and GroupCenter read them, and GroupCenter those of `queryX`:
  `QueryMetadata`). Every replicate is fitted with the algorithm of the `pls()`. `XAxis` is
  `featureAxis`;
  `ResampleIndices` and jackknife indices are 0-based. `numBootstraps` has
  PATworks' lower bound (50) and the upper bound 2³² − 1 (WebAssembly's
  32-bit sizes), with `maxMemoryMB` at most 3072 MB (see above).
  `warnings` also flags a dataset with groups resampled row by row (PATworks
  is silent). Steps that select
  variables from the data (`foldPLSSelector()`, `intervalPLSSelector()`,
  `carsSelector()`, `mcuveSelector()`, `spaSelector()`, and `vipSelector()`
  / `srSelector()` of a fitted model) are refused at once
  with `patworks:modelSelection:FeatureIdentity`, naming the step, where
  PATworks lets every replicate fail and then reports
  `AllReplicatesFailed`. Orthogonal filters and smoothers are refitted on
  every replicate, as PATworks refits the whole pipeline; under
  `bootstrapPCA` (no responses) a step that learns from them (OSC,
  OPLSFilter, DO, EISC without `constituentSpectra`, OPLEC) is refused up
  front with `patworks:preprocessing:MissingResponse`, the error PATworks'
  first fit raises.
- **splitConformal wraps any pipeline that ends in a regression model of the Library, and a predictionEnsemble() of them** (PATworks wraps any regressor). `GroupField` is `groups:
  true` (the dataset's groups); `SampleMetadataFields` and arbitrary MATLAB
  estimators are not ported; `predict` returns the intervals with the point
  predictions (`predictInterval` is the same call; the point predictions
  alone are `fitted.model.predict`). `warnings` (groups split across the
  two parts while `groups` is false) is not in PATworks.
  A fitted model is kept by `describe()` and refitted, not saved.
- **limitOfDetection and pairedModelComparison.** `Response` of
  `limitOfDetection` is for a model of several, by name or place from 0, whose
  results stand in `perResponse` instead of one column each; with one response it
  can only be 1. `Metadata`,
  `BlankMetadata`, `TestMetadata` have no counterpart: the only
  transform-time metadata a pipeline step of the port reads is the rows'
  groups (the GroupCenter step), which the datasets carry (in PATworks they
  only reach the steps' `transform`); `cvPredictions` are matched
  to the calibration rows by id. `pairedModelComparison(dataset, a, b)`
  reads the reference values from the dataset by id (PATworks reads
  `Observed` or `PooledTruth` from each run and refuses runs whose
  references disagree); `SampleInfo` and `CandidateSampleInfo` are the
  dataset's ids with `specimenIds` and `batches`; rows are 0-based (`rowA`,
  `rowB`). The cluster bootstrap keeps every draw to take percentiles, so
  `numBootstraps` is capped at 5,592,405 (three differences per draw within
  the 2²⁴ values, 128 MiB, that `regressionStatistics` and
  `randomizationTest` keep at most: a browser tab's memory); PATworks has
  no cap. `limitOfDetection` adds `calibrationMatchesFit` and `warnings`. Of a
  design of splits that is no partition, both runs of `pairedModelComparison`
  must be of the given dataset, in its order (`PAIR_ALIGNMENT`): `CandidateSampleInfo` for
  another order has no counterpart. `split` and `candidateSplit` count from
  1, `repeat` and `foldInRepeat` are those of the splits, from 0. Two runs on
  folds, or one on folds and one on splits, pair by their rows whatever
  repeats and folds are called. `warnings` is not in PATworks.
- **Augmentation draws Gaussian noise differently.** MATLAB's `randn` on an
  `mt19937ar` stream is its Ziggurat, whose exact algorithm is not
  published, so it cannot be reproduced and checked bit for bit. The port
  draws standard normals with Marsaglia's polar method on the same stream,
  exactly as NumPy's legacy `RandomState(seed).standard_normal` (checked
  against it): the same distribution, different numbers, so Gaussian
  `AddNoise` does not give PATworks' values for a seed. Every other draw is
  MATLAB's `rand` bit for bit (uniforms, and through them shifts, scales,
  scatter, widths, exponential and Poisson noise); integers in a range are
  taken as `low − 1 + ceil(n · rand)`, MATLAB's documented `randi(imax)`
  rule, assumed (not verified in MATLAB) for `randi([low high])`. The
  exported state is 625 words (the 624 of the generator and the position)
  plus the polar method's pending normal; it is not checked to equal
  MATLAB's `RandStream.State` word for word. The shared stream of seed-less
  augmenters is seeded once from the platform's random source (PATworks:
  from MATLAB's global stream, without advancing it); scripts that need
  reproducible numbers give a seed or call `seedGlobalRandomState`. A
  transform that fails partway (IndexShift's `InvalidMirrorShift` or
  `ShiftTooLarge`, FractionalShift on one variable) keeps the draws made
  before the error, as PATworks' handle stream; this port's own limits
  below are checked before any draw.
- **Augmenters are not pipeline steps.** In PATworks an augmenter inside a
  `Pipeline` perturbs every prediction too; here they transform datasets and
  matrices, and `pw.augmentation.augment()` (not in PATworks) stacks copies
  with their own ids, groups and provenance; `pw.pipeline`, `preprocess()`,
  the interval searches, `selectSamples` and `batchMonitor` refuse an
  augmenter among their steps (`UNSUPPORTED_PIPELINE`, naming it).
  The copies' `origin` groups serve `{ method: "groups" }`, CARS and MC-UVE
  with `groupField: "origin"` and GLSW's grouped mode. `GaussianBroadening` refuses a
  kernel radius above 10⁶ points, and a transform whose widest possible
  kernel (radius `floor(Truncate · Sigma + 0.5)`) would take more than
  2 · 10⁹ multiply-adds (rows × variables × (2 · radius + 1)), before any
  draw; `ScatterShift` refuses an `Order` above 64 (`TooLarge`,
  `InvalidOrder`; PATworks has no limit).
- **MultiwayPCA** takes arrays in C order (`{ data, shape }` or nested
  arrays) rather than MATLAB's column-major arrays; the unfolding and the
  order of the loadings' rows are PATworks'. The PCA is always `Solver
  "full"`.
- **Design of experiments.** A plan comes from `design` (its differences are
  listed below) or is an object the caller writes: `{ schema, physicalRuns,
  model, terms }` for `diagnostics`, `{ runIds }` for `joinSpectra`, and for
  `planRunSheet` and `exportPlan` the run fields too, or design's
  unrandomised defaults. `exportPlan(plan, "csv" | "json")` returns the
  text and writes no file (so no `FileExists` or `ExportFolder`); vectors
  and matrices keep their shape: a matrix is always an array of rows and a
  vector a flat array, also with one row, one column or one element, where
  MATLAB's `jsonencode` writes a 1-element value as a scalar and a 1 × n or
  n × 1 matrix as a flat array (so a one-factor plan's `Bounds` is
  `[[-1, 1]]` here, `[-1,1]` there, and `Names` `["x"]`, `"x"` there). CSV numbers are `%.15g`, and `Provenance` is
  whatever the plan carries (`{}` without one). Tables are lists of row objects or
  objects of columns (names matched exactly, as MATLAB's); categorical
  settings are strings. `optimizeCandidates`' `constraint` gets the
  candidates as row objects and returns one boolean per row (PATworks:
  `ConstraintFcn` on a table); its indices, `basisFactorIndices` and ASCA's
  `cellIndex` are 1-based, as PATworks'. Alias directions are an
  orthonormal basis of the terms' null space (each column's largest entry
  positive), like MATLAB's `null` up to a rotation; ASCA's scores and
  loadings take the PCA's sign convention (the largest loading positive)
  where MATLAB's follow LAPACK. ASCA levels are numbers, booleans or
  strings, in order of first appearance.
<!-- ---- wave 11 -->
- **`design` and `designSpaceMC`** (wave 11; no output was compared with
  MATLAB):
  - Four families are this port's own code; the table in *Experimental plans
    and the design space* names their sources and what may differ.
  - A D-optimal plan has the same criterion but another plan for a seed;
    often the same determinant, not always. More starts help both.
  - Latin hypercubes, and the run orders of every family but D-optimal, use
    MATLAB's `rand` stream and are expected to equal PATworks' for a seed.
    Not confirmed: more than 10 runs, and whether `randperm(1)` takes a draw
    (it matters with `hardToChange`). Seeds 0 and 5489 are one stream.
  - `designSpaceMC` uses the same method with other draws than MATLAB's
    `mrg32k3a`.
  - A name in `fixedValues` that is no factor, or is a plotted one, is
    refused (`patworks:doe:FixedValues`); PATworks ignores it.
  - The confounding table uses the factors' names, not X1, X2.
  - Size limits (`patworks:doe:TooLarge`): 2²³ values in the candidates or
    the plan's model matrix, and 2·10⁹ simulated values. `blocks` and
    `hardToChange` are checked before the search, not after it.
  - `designSpaceMC` warns when a spread or mean does not exist
    (`patworks:doe:UndefinedSpread`). Warnings are returned, not printed.
  - `provenance` has camelCase names; `exportPlan` writes PATworks'.
    `startsAtBest` and `unfinishedStarts` (D-optimal) are additions.
    `numTries` means `numStarts`, as in PATworks.
<!-- ---- end of wave 11 -->
- **FeatureSchema** is a fitted object with `transform` and
  `transformMetadata`, not a pipeline step (a fitted pipeline already
  refuses any other axis exactly). A dataset contributes its axis and axis
  unit; feature names and per-variable units come through `metadata`. NaN
  passes it, as in PATworks, to a pipeline that starts with
  `fittedImputerStep()`; PATworks chains the two in one Pipeline.
<!-- ---- wave 9: cross-validation options -->
- **Cross-validation options and searches with gaps** (wave 9):
  - `scoring: "auto"` of a `plsda()` pipeline is balanced accuracy, as this
    port has always chosen its component count (PATworks: accuracy, the
    default of the other classifiers here too); ask for "accuracy" by name.
    A metric name alone leaves an undefined fold or pooled score NaN for a
    classifier; with `aggregation`, `weights` or a function it is
    `InvalidScore`, as PATworks.
  - `scores` gives the score at every component count and `bestComponents`
    follows it (PATworks scores the template's own count only). `rmse` and
    `rmsecv` stay the pooled RMSE whatever the metric; `rmsec` (calibration)
    is never weighted.
  - No `Scoring="model"`, `Metadata`, `SampleMetadata`,
    `ReturnModels`, `ReturnIndices` or `NJobs`: refused with a message.
  - A search row's `errorId` is PATworks' `ErrorIdentifier`, null where the
    port has only a code.
<!-- ---- wave 8: preprocessing completions -->
- **Inverse transforms; GroupCenter, FittedImputer, VIPSelector and SRSelector steps** (wave 8):
  - `inverseTransform`, `scaleFactors`, `dilutionFactors` and `fiberCenters`
    are methods of fitted steps of one scaler (`pw.fitSteps([step], data)`,
    PATworks' fitted step); a fitted pipeline has none (PATworks' Pipeline
    has no inverseTransform either). PoissonScaler's `RowFactors` is
    `{ rowFactors }`, PQN's positional factors `{ factors }`,
    FeatureModeScaler's centres `{ centers }` (one list per row, as
    `fiberCenters` returns them). MATLAB's argument errors keep their
    identifiers (`MATLAB:minrhs`, `MATLAB:incorrectNumel`,
    `MATLAB:expectedPositive`, `MATLAB:TooManyInputs`, ...) in `details.id`.
  - The GroupCenter and FittedImputer steps are `pw.groupCenterStep()` and
    `pw.fittedImputerStep()` (or `pw.step("GroupCenter", ...)`);
    `pw.groupCenter()` and `pw.fittedImputer()` stay fitted objects of their
    own and are refused in a pipeline as before. The groups are the
    dataset's (`dataset.groups`, PATworks' `SampleMetadata.GroupLabels`), or
    with `groupField` (PATworks' `MetadataField`) a column about the samples,
    sliced per fold; the engine codes them by first appearance, and the
    fitted pipeline's `prepSteps` lists them sorted as MATLAB's `unique`.
    Both steps go before every model (since wave 10), refitted per fold.
    Mode "within" predicts with the rows' groups (and so do the `transform`, `score`,
    `predictionDiagnostics`, `sampleDiagnostics`, `latentDiagnostics` and
    `limitOfDetection` of `pls()`, `pcr()` and `mlr()` pipelines, and
    summarizeWorkflow's triage of a `pls()`); NaN spectra (FittedImputer first) fit, predict and
    cross-validate, and pass `transform`, `score`,
    `predictionDiagnostics` and `latentDiagnostics` (the other diagnostics
    functions refuse them, as in PATworks, whose sampleDiagnostics,
    StudentizedResiduals and the like take finite matrices).
    `gridSearch`, `randomSearch` and `nestedValidate` take NaN spectra too
    (wave 9), and the routes listed under *Missing values* above (wave 10);
    other workflows refuse NaN. `gridSearch`'s chain route and
    `screenPLS` pass the groups (sliced per fold; screenPLS passes the
    dataset's groups to every stage option).
  - `imputedCrossValidate` is crossValidate of the template with the imputer
    as its first step (PATworks fits the imputer and the template per fold:
    the same computation), for every model of crossValidate, with its
    options (no ReturnModels;
    Scoring, Aggregation and SampleWeights on every design; `splits` takes any
    makeSplits design as `crossValidate({ splits })` does, the imputer
    refitted on each split's training rows); the result adds `imputer`.
  - The VIPSelector and SRSelector steps (`pw.vipSelector(fitted)`,
    `pw.srSelector(fitted)`) take a fitted `pls()` or `plsda()` pipeline and keep its VIP
    or its regression vector in the step (a recipe records them; of a `plsda()`
    or of several responses one vector per class or response, and how many of
    them can be independent); a model with turned components (`pw.orthomax()`)
    is refused. As in PATworks they are not refitted, so, as
    PATworks' `validateEstimator`, the routes that refit or calibrate refuse
    a pipeline holding one (`patworks:modelSelection:FittedTemplate`):
    crossValidate of every pipeline kind, `permutationTest` and `gridSearch`
    (code `CV_FAILED`; `gridSearch` records it as each candidate's failure),
    and `splitConformal(...)` and `predictionEnsemble([...])` when built
    (code `FITTED_TEMPLATE`); `mccvOutlierMap`, `bootstrapPLS`,
    `plsdaPathSearch` and the screens refuse them too. This is so even
    though the wave-8 plan asked for steps refitted per fold: that
    selection is `foldPLSSelector({ method: "vip" | "sr" })`, already
    ported. A selection that keeps no variable is an
    error (`NoFeaturesSelected`), as for the other chain selectors (PATworks
    warns).
  - Not done: FeatureUnits / BandUnits (datasets carry no intensity units).
<!-- ---- wave 7: scalers, row normalisers, fixed baselines -->
- **Scalers, PQN, normalisation reports, GroupCenter, FittedImputer**:
  - Indices are 0-based: PQN's, SubsetSNV's and CenteredVectorNormalizer's
    `variables`; ConstantBaseline's index `start` and `end` (inclusive, as
    PATworks, so its default 1 to 2 is 0 to 1); ReferenceBaseline's index
    `start` (inclusive) and `end` (exclusive, as PATworks; -1, the default,
    still means "to the end"); normalizationReport's `step` (PATworks' `Step`
    is the 1-based pipeline position) and its band-set `indices`.
    FeatureModeScaler's `mode` stays a 1-based dimension number.
  - The ten steps' fitting code is in the extras module, as GroupCenter's and
    FittedImputer's is: `pw.preprocess` with one of the twelve always returns
    a promise, also once that module is loaded (with other steps: a dataset).
  - What the scalers learned is in `stepDetails`, but for PoissonScaler and
    FeatureModeScaler, whose factors `scaleFactors` and `fiberCenters` give.
    Not ported: `MetadataField` for `pw.groupCenter()` (its groups are
    `dataset.groups` or `{ groups: "Batch" }`; the step has `groupField`). The inverse
    transforms and factor methods are methods of `pw.fitSteps([step])`, and
    GroupCenter and FittedImputer are pipeline steps too (see the wave-8
    completions above).
  - normalizationReport refits the steps on `fitOn` rather than reading a
    fitted pipeline's state (the fitted preprocessing lives in the start
    module, the report in the extras module); for a fitted source with a
    learned step it requires `fitOn` and checks that it is the calibration
    rows (same ids, order and axis, and a digest of the raw spectra equal to
    the one taken at fit), so the numbers are the fitted pipeline's. Only
    fitted sources whose reportable steps learn from the calibration rows
    keep that digest (hashing every fit, fold refits included, cost
    16–27 % of a fit at 786 × 2729); one without it where the report needs
    it is refused (`UNSUPPORTED_MODEL`), never accepted unchecked. A
    normaliser before a selector, filter or smoother of a fitted pipeline
    is reported (`step` before that step: the report runs only the steps up
    to the normaliser). `scanIds` defaults to the
    dataset's ids (PATworks: the row numbers). It returns an
    array of scan objects for PATworks' `Scans` table, has no
    `FeatureNames` column (datasets carry no feature names), and checks the
    axis only for BandNormalizer and PeakNormalizer (the steps with a
    fitted axis). A dataset always has an axis, so "PositionUnits axis
    without an axis" (`NoAxis`) cannot arise in the report; in a pipeline
    it can, behind a step whose features stand at no wavelength (see
    *Steps in branches* below). An axis 0..p−1 keeps index rules, as
    PATworks' 1:p.
  - Errors: a PQN `reference` of the wrong length raises
    `patworks:preprocessing:ReferenceSize` and a non-integer
    `featureShape` `patworks:preprocessing:InvalidOption` (PATworks:
    `validateattributes` identifiers); errors about one spectrum
    (`ZeroNormalizationScale`, `InvalidDilution`, `UnseenGroup`,
    `AllMissingRow`) name its row.
<!-- ---- end wave 7 scalers -->
<!-- ---- wave 8: model-selection completions -->
- **Model-selection completions** (`pw.makeSplits` and the rest of the
  model-selection section):
  - Rows, folds and repeats of `makeSplits` are 0-based; partial `foldIds`
    locks keep PATworks' 1-based fold numbers (0 = free). The `foldIds`
    split option of crossValidate and the searches takes whole numbers from
    0 (PATworks' resolveSplits: from 1), coded by sorted value as there.
  - Designs that are not partitions (holdout, repeats, time windows) are
    taken as `splits` by `crossValidate`, `gridSearch`, `randomSearch`, `plsPathSearch`,
    `plsdaPathSearch`, the interval searches, `screenPLS`, `screenPLSDA`, `permutationTest`'s `cv` and `nestedValidate` (outer and inner) only;
    `pairedModelComparison` compares two runs on one. `gridSearch` refuses
    a design that cuts one of its `groups` before it fits anything (PATworks:
    every candidate fails).
  - `crossValidate` without `groups` warns of the dataset's groups that a
    design cuts, which PATworks cannot know of; a class that a split tests and
    did not learn is a warning too. It has no Metadata, ReturnModels or per-fold seeds; `plsdaPathSearch`,
    `plsPathSearch`, `screenPLS` and `nestedValidate` no Metadata.
  - `plsdaPathSearch` with a callback, a design that is not a partition or a
    smoother candidate fits one PLS-DA model per count and split (PATworks:
    one per split with the largest count; the components are nested, so the
    labels are the same).
  - `pw.stepChain` stands for PATworks' Pipeline of steps as a stage
    option (the port's pipelines end with a model).
  - `summarizeWorkflow` covers the pipelines that end with a regression model
    or a classifier, ensembles, corrected and conformal models (PATworks: any
    estimator, so a rotated one or a PCA too; these are refused), counts the
    samples in no class (`notAssigned`), gives rows as 0-based positions and ids
    (PATworks: 1-based rows), names the toolbox as the port, and returns
    `{ summary, json }` (PATworks: `[S, JSON]`).
<!-- ---- end wave 8 modelsel -->

<!-- wave 8 models: begin -->
- **Steps in branches: ColumnTransformer, FeatureUnion, PCA and band features
  in a pipeline** (`compose`, `pca_step`).
  - Columns can be chosen by axis range, which PATworks has not; by name only
    behind a step that computes features (a dataset has no feature names).
    `Metadata.Branches` has no counterpart: the options of a branch's own steps
    do that job. A branch fitted beforehand is not taken.
  - EPO or GLSW with nuisance spectra behind one of these steps is an error.
    PATworks drops the spectra there without a word, and EPO then changes
    nothing. GLSW with paired spectra works in a branch, both matrices cut to its
    columns, where PATworks cuts one and fails.
  - `Start`, `End` and `Point` with `PositionUnits` "auto" behind a step that
    took the data's axis away are an error (`NoAxis`). PATworks reads them as
    column numbers when they do not exceed the number of columns: on beer, 500
    to 900 nm behind SNV beside three scores keeps 1400 to 2200 nm. With
    `positionUnits: "index"` the port reads them so too (from 0). Data without
    wavelengths (an axis 0..p−1) keep PATworks' rule as long as their columns
    are numbered so. Once a step has cut or joined columns, a position is the
    number of a column of the data, and behind computed features it is refused
    in the same way.
  - Given `pureSpectra` and the interval searches are refused behind computed
    features. PATworks accepts them behind a composite that returns as many
    columns as it took, though they need not be the same columns.
  - `screenPLS` and `screenPLSDA` report no variables for a pipeline that
    computes features; PATworks reports all of them when the number of features
    happens to equal the number of variables.
  - `pca()` with `missingX: "em"` is no step. `pcaImputerStep()` with as many
    components before a `pca()` gives the scores of the calibration spectra that
    "em" gives; new spectra with gaps are filled first and scored then, so
    their scores differ a little from those of "tsr" (`tools/check_impute.mjs`).
    Steps of the families from wave 12 on are refused in the branches of a
    composite: the engine fits it in one piece, and these steps between its pieces.
- **screenPLSDA** takes the folds of `screenPLS` and stratified ones, or
  `splits`, and no `Metadata`, `NJobs` or inspector (`pw.plots.screening` and
  `pw.plots.searchPath` draw it). A step
  that learns from a numeric response stops the screen before the first fit, also
  with numeric labels; PATworks records those pipelines as failed, or fits the
  steps on the class codes. Its summary advises a separate test set, since
  `nestedValidate` takes no screen.
- **Model completions (wave 8)**:
  - `pls({ algorithm })` other than "ikpls1" is used where a route fits the
    pipeline itself, and IKPLS algorithm 1 where the engine fits the folds
    (PATworks refits the chosen algorithm everywhere).
    The chosen algorithm: `fit` and every final refit; `splitConformal`;
    the members of `predictionEnsemble`, also when it is cross-validated;
    `multiBlockRegressor`; the outer models of `nestedValidate`;
    `crossValidate({ splits })` of a design that is not a partition; and
    `gridSearch`, `randomSearch` and `permutationTest` of a pipeline with
    an orthogonal filter (OSC, OPLSFilter, DO, EPO, GLSW).
    IKPLS 1: every other `crossValidate` (a partition as `splits` and
    `imputedCrossValidate` included), every other fold of the searches and
    `permutationTest`, `bootstrapPLS`, `mccvOutlierMap` and the deletion
    refits.
    No result is wrong for it: for one response the four are the same
    model. The fitted coefficients agree with algorithm 1 to about 1e-14
    relative on beer, and cross-validated predictions with a refit by the
    chosen algorithm to 2e-14 with 2 components and 1.4e-12 with 12
    (`tools/check_contract.mjs` holds the first to 1e-12). A selector
    step's `supportModel` takes algorithm 1 only.
  - `pw.pca()` has no Solver "randomized", which finds the components nearly:
    "auto" finds the leading ones exactly, without random numbers. As a pipeline
    step it has no `missingX: "em"`. "covariance_eigh" takes the
    eigenvectors from the SVD of X'X/(n−1): eigenvalues at rounding level
    are their magnitudes where MATLAB clips negative rounding to 0 (only
    the noise variance and components beyond the rank see it).
  - The reciprocal condition that sends a TSR or PMP solve to the
    minimum-norm estimate is the exact 1-norm one of the small triangular
    factor; MATLAB's `rcond` estimates it, which can differ near 1e-12.
  - Missing values (`MissingX`, `StoreCovariance`) reach the API for PCA,
    `pls()`, of several responses too, and `plsda()`. The recipes of PATworks' two
    missing-data lessons, written before, compute PLS's TSR and PMP
    predictions from their definitions, on `latentVariables()`.
  - The warning of an EM imputation that stops at `maxIterations` is
    PATworks' text, in the fitted object's `warnings`. Of `pw.pca()` it goes
    without its last sentence (gridSearch and randomSearch reject such
    candidates unless `AllowNonconvergedEM`): no search here takes a PCA.
  - PATworks' `diagnostics(X, Y)` of MLR and PCR is `predictionDiagnostics()`
    here: `diagnostics()` of a fitted pipeline is the port's outlier API
    (T², Q, DModX), which MLR has not.
  - sampleDiagnostics of PLS-DA takes the class as `response` (1-based, into
    `classes`, which PATworks sorts) and reports labels in `class` and
    `predictedClass`.
  - sampleDiagnostics of kernelPls() refuses a non-finite training
    response (`MissingResponses`; kernelStatistics.m would give NaN s² and
    NaN studentized residuals), and a non-finite reference of another row is
    NaN in `reference`, so an Inf reference reads as NaN, not Inf.
<!-- wave 8 models: end -->
<!-- wave 9 export: start -->
- `exportModel` / `exportBundle`:
  - Python only; Java is refused: Python runs wherever these programs are used, and
    a second program for every stage would double what has to be checked. The models are PLS, PCR, MLR and LS-SVM (of several
    responses too), SVR, SVMDA and PCA, as in PATworks, and fitted steps without a model, but not those
    that learn from reference values. Of the steps that PATworks exports, BEADS (there with
    `solver: "pcg"`) and FeatureModeScaler are refused by name.
  - The source is returned as text and the bundle as a map of file names to
    texts; PATworks writes files and refuses an existing destination
    (`patworks:io:ExportExists`, `ExportFolder` and `ExportWrite` have no
    counterpart).
  - `calibration` is the dataset the pipeline was fitted on, not
    preprocessed-model rows; other or reordered rows are refused
    (`NOT_CALIBRATION`) as in PATworks.
  - The check of the axis is an option (`alignment`, `axisTolerance`) and not
    a FeatureSchema step: a dataset has its axis, and `predict` always compares
    it. It knows the coordinates and their unit; FeatureNames and FeatureUnits,
    which a dataset has not, are not asked for and not read, so
    `FeatureIdentity`, `DuplicateFeatures` and `FeatureOrder` do not arise. A
    list of coordinates of another length is `FeatureAxis`, as the step says;
    PATworks' Python says "Expected one XAxis per channel". `metadata` is
    refused (`patworks:io:NoExportSchema`), as the header of the probes is the
    model's axis. `manifest.json` has `Axis` and `AxisUnit` for a positional
    model too, and `Engine` where PATworks has `MATLABRelease`.
  - The polynomial, linear and constant baselines and a scaled reference are
    `x - V (W' x)`: two numbers for each channel and term, where PATworks writes
    a matrix of channels x channels for the polynomial. What is left of a row is
    set to 0 when it is at most p x 2.2e-16 of the row. The orthogonal filters
    are PATworks' operations "project" and "sequential".
  - RNV refuses a row whose lowest values are all the same (and not 0), where
    its spread is rounding: of about 1e-17 for values near 0.05, which beside the
    default `epsilon` of 1e-10 already moves the prediction in the seventh digit.
    PATworks' program answers.
  - The generated SNV and MSC refuse a spectrum that is flat by either of the
    engine's rules (see *Flat spectra*); PATworks' source has the rule for the
    range alone, so it can answer where this engine does not.
  - A probe within rounding (1e-9 relative) of a T², Q or leverage limit is
    refused; PATworks writes a flag that another machine may not reproduce.
    This includes the calibration rows as their own probes when
    `confidence` x (n - 1) is a whole number (n = 21, 41, ... at 0.95).
  - A model whose exported arithmetic does not reproduce the engine on the
    unprocessed calibration rows, or whose steps or coefficients amplify
    rounding beyond 1e-10 + 1e-10 relative (a scaler on the derivative of a
    stretch that is flat in every spectrum, for example), is refused, and so
    is a bundle whose probes' prediction, T², Q or leverage `verify.py` would
    reject. PATworks exports both without a check, so its source can predict
    differently.
  - GroupCenter "centroid", VastScaler and BlockScaler are exported as the
    linear maps they are at prediction.
<!-- wave 9 export: end -->
- **Repeat scans** (`removeCosmicRays`, `estimateDetectorNoise`,
  `hampelDespike`):
  - An offset between the scans is fitted when they share at least half of
    their (weighted) variance, whatever the unit of the counts. PATworks
    decides by the condition of the normal equations, which depends on the
    unit. At high counts (from about 400,000 in one of its stored cases, from
    10,000 to 30,000 on a weak spectrum) it drops the offset without a word,
    and good channels are replaced where there is one. At low counts it fits
    an offset to spectra without structure; the scale is then wrong, and good
    channels are replaced or spikes stay. `offset: false` is the same in both.
  - The line of a pair is joined from its fits in both directions. When the
    structure is weak and the offset large, PATworks' joined line runs beside
    the scans by up to several standard deviations. Here it is moved onto
    their centre where it misses by more than a tenth of one. Elsewhere the
    numbers are PATworks'.
  - An offset that was asked for and could not be fitted is named in
    `warnings`, and so is a group with scans in more than one role.
  - PATworks returns ten matrices as large as the spectra. Here `changes`
    lists the flagged channels, and `inspect(row)` computes one scan.
    `Aggregate` (the median of the raw scans of a group) is
    `scans.average({ by, statistic: "median" })` here.
  - `XAxis` is the dataset's own axis and is refused as an option. Positions
    count from 0; `Points` is the function `points()`.
  - Table input is a dataset; `estimateDetectorNoise` also takes rows or
    `{ X, rows, cols }`.
- **BackgroundFit** takes backgrounds as rows only; PATworks takes a matrix
  either way round and guesses. A background that lies inside the baseline (a
  constant beside a polynomial) has amount 0, with a warning: in PATworks'
  rule rounding is divided by rounding, and a NumPy copy of it gave an amount
  of −3·10¹⁰. Two equal backgrounds share their amount. A spectrum that is
  background and baseline only, to PATworks' own limit of 10⁻¹⁰ of its
  largest value, is exactly 0 afterwards. A dataset as background brings its
  axis (`backgroundAxis`, not an option of PATworks), which must be that of the
  spectra. The warning of a `lambda` of 10¹¹ or more is new.
- **BEADS** with `solver: "original"` stops with `BEADSConvergence` where its
  matrix has no factor or its last round is off by more than 5·10⁻⁴ of the
  highest value of the spectrum (order 2 at the default cutoff, and large
  counts with a low cutoff: 300,000 counts at 0.003 were off by 5 %). PATworks'
  solver works the same way and has no such check. Without a factor it goes on
  with a general solver; MATLAB then warns of a singular matrix, and what it
  returns was not run here. `"pcg"` starts from the factor of `"original"`
  where there is one, so it needs 2 to 3 steps a round instead of 16 to 18; its
  limits are PATworks' (5·10⁻¹⁴, and 10⁻⁹ when the answer is put back). On
  counts of about 10,000 and more, with weights to match, 16 digits do not
  allow that last limit: a NumPy copy of PATworks' rule gives up. Here the
  error of the answer itself is then found, by solving for what is left, and
  must be at most 10⁻⁷ of the height; the answer agrees with the dense
  reference on counts of 11,000 to 10⁻⁷ of the height, that of `"original"`
  only to 10⁻³. New: `residual` in `details`, and the warnings.
- **VSN** draws its couples and variables from the port's own generator
  (`mt19937`, seed 0 as in MATLAB); PATworks uses `mrg32k3a` with substreams.
  The method is the same, but a seed gives other weights than in PATworks.
  Every order starts from the same draws, so it gives the same alone and in a
  list. `numParameters` and `residualTolerance` take a list to choose from;
  PATworks' class takes one number or `"auto"`. `numCouples` and
  `numIterations` are at most 1,000,000, in place of PATworks' limit on memory.
  `NJobs`, `BatchSize` and `MaxMemoryMB` are refused: the fit runs in one
  piece. In `normalizationReport` the steps before VSN are the plain ones, as
  for the other normalisers: a smoother, a selector or a composite is refused.

## Reference data

- `crates/patworks-core/tests/fixtures/mixture_patworks.json` is transcribed
  by `tools/extract_mixture_fixtures.py` from PATworks' CLS, PACLS and MCR
  tests (closed forms, exhaustive oracles, properties, error ids; each case
  quotes its MATLAB lines), read by `tests/mixture_patworks.rs` and
  `tools/check_mixture.mjs`; `mixture_reference.json` is written by
  `tools/make_mixture_reference.py` (NumPy and SciPy from the definitions),
  read by `tests/mixture_reference.rs` and the same check.
- `crates/patworks-core/tests/fixtures/patworks_reference.json` is copied from
  PATworks' `tests/fixtures` by `tools/extract_patworks_fixtures.py`: the SNV
  case of `ReferenceTest`, seven one-response cases of `ModelsReferenceTest`,
  and the full-solver PCA case of `EcosystemCompanionTest`.
- `crates/patworks-core/tests/fixtures/pls2_patworks_reference.json` is copied
  by `tools/extract_pls2_fixtures.py`: every regression case of
  `ModelsReferenceTest` (17 of 22; the five PLS-DA cases are in
  `plsda_patworks.json`), run by `tests/pls2_reference.rs` with that test's
  checks and tolerances, and through `pls()` by `tools/check_responses.mjs`.
- `crates/patworks-core/tests/fixtures/plsda_patworks.json` is copied and
  transcribed by `tools/extract_plsda_fixtures.py`: the five PLS-DA cases of
  `ModelsReferenceTest`, the MCC fixture of `ClassificationMetricsTest`, and
  the cases written into `MetricsTest`, `ClassificationMetricsTest`,
  `ClassificationReportTest`, `PLSModelTest`, `PLSDAPathSearchTest` and
  `CrossValidationTest` (each quoting its MATLAB lines; the script stops if
  one is gone), read by `tests/plsda_patworks.rs` and
  `tools/check_plsda.mjs`.
- `crates/patworks-core/tests/fixtures/plsda_reference.json` is written by
  `tools/make_plsda_reference.py` (NumPy SVD PLS2 checked against
  `ikpls==6.1.2` and scikit-learn's `PLSRegression` with `NearestCentroid`;
  scikit-learn's classification metrics): PLS-DA on iris, synthetic spectra
  and beer classes, path searches and the beer test set, read by
  `tests/plsda_reference.rs` and `tools/check_plsda.mjs`.
- `crates/patworks-core/tests/fixtures/plsda_importance_reference.json` is
  written by `tools/make_plsda_importance_reference.py` (NumPy): VIP, the
  selectivity ratio and the explained variance of the indicators of PLS-DA
  models on the same data and on the data of PATworks' `FoldPLSSelectorTest`,
  and of a PLS of two and of three responses; and six FoldPLSSelectors with a
  PLS-DA behind them, with their choice in every fold and the labels of a
  PLS-DA after them; read by `tests/plsda_importance.rs` and
  `tools/check_plsda.mjs`.
- `crates/patworks-core/tests/fixtures/classifiers_patworks.json` is
  transcribed by `tools/extract_classifiers_fixtures.py` from PATworks'
  `NativeClassifiersTest.m`, `KNNAndDiscriminantTest.m` and
  `ClassificationReportTest.m` (cases, expected values, tolerances and
  error identifiers; the quoted MATLAB lines must still occur, so an
  upstream change stops the script), read by `tests/classifiers_patworks.rs`
  and `tools/check_classifiers.mjs`.
- `crates/patworks-core/tests/fixtures/classifiers_reference.json` is
  written by `tools/make_classifiers_reference.py` (SIMCA, k-NN and
  discriminant analysis from their definitions with NumPy and SciPy,
  cross-checked with scikit-learn) on iris, a synthetic set and beer, read by
  `tests/classifiers_reference.rs` and `tools/check_classifiers.mjs`.
- `crates/patworks-core/tests/fixtures/pls2_python_reference.json` is written
  by `tools/make_pls2_reference.py` (`ikpls==6.1.2` algorithms 1 and 2,
  scikit-learn `PLSRegression`): beer with three responses, and synthetic sets
  with 3, 6 and 2 responses (the second with more responses than variables),
  plus the same fits with X and Y in units 10⁴⁰ times larger.
- `crates/patworks-core/tests/fixtures/responses_reference.json` is written by
  `tools/make_responses_reference.py` (NumPy: PLS2 with the spectra deflated
  by every score, PMP and TSR from their definitions) on synthetic spectra with
  three responses whose sizes differ by five decades, read by
  `tools/check_responses.mjs`. `wrapped_responses_reference.json` beside it is
  written by `tools/make_wrapped_responses_reference.py` for the same data and
  read by `tools/check_wrapped_responses.mjs`.
- `crates/patworks-core/tests/fixtures/upstream_preprocessing.json` is copied
  by the same script: every case of the ported preprocessing classes from
  PATworks' `upstream_reference.json` (chemotools and scikit-learn oracles).
- `crates/patworks-core/tests/fixtures/preprocessing_reference.json` is written
  by `tools/make_preprocessing_reference.py`: the same steps on beer spectra
  against SciPy, NumPy and scikit-learn called directly.
- `crates/patworks-core/tests/fixtures/baseline_reference.json` is written
  by `tools/make_baseline_reference.py`: the baseline and Raman steps
  reimplemented from the papers with NumPy and SciPy (sparse LU solves,
  dense inverses for GCV and CV, `ConvexHull` for the rubber band), on beer
  and synthetic Raman spectra, and a Whittaker + EMSC + PLS cross-validation
  with EMSC refitted per fold, run natively and through WebAssembly.
- `crates/patworks-core/tests/fixtures/smoothers_patworks.json` is copied and
  transcribed by `tools/extract_smoothers_fixtures.py`: the SplineBaseline and
  ModifiedSincFilter cases of `upstream_reference.json`, the hand cases of
  seven MATLAB test files (each quoting its MATLAB lines) and PATworks'
  wavelet coefficient table; `smoothers_reference.json` is written by
  `tools/make_smoothers_reference.py` (NumPy and SciPy from the papers), with
  three fold-refitted PLS pipelines on beer. Both are read by
  `tests/smoothers_patworks.rs` and `tools/check_smoothers.mjs`.
- `crates/patworks-core/tests/fixtures/beer_reference.json` is written by
  `tools/make_beer_reference.py` (NumPy, SciPy, scikit-learn, `ikpls==6.1.2`),
  including MSC refitted inside every fold and Savitzky–Golay derivatives.
- `crates/patworks-core/tests/fixtures/handoff_reference.json` is written by
  `tools/make_handoff_reference.py`: the handoff's own NumPy oracle (PLS1 by
  successive deflation, a different algorithm from the port's IKPLS), with
  every beer and glucose prediction at full precision.
- `crates/patworks-core/tests/fixtures/model_api_reference.json` is written
  by `tools/make_model_api_reference.py` (NumPy SVD and least squares, NumPy
  NIPALS checked against `ikpls==6.1.2`, scikit-learn PCA, `scipy.stats`):
  PCR and MLR cross-validated on beer after SNV and with MSC refitted in
  every fold, VIP and selectivity ratio after SNV and a 1100–1700 nm window,
  PCR outlier statistics, and PLS2 with three responses; read by
  `tools/check_wasm.mjs`.
- `crates/patworks-core/tests/fixtures/metrics_patworks.json` is transcribed
  by `tools/extract_metrics_fixtures.py` from PATworks' MATLAB tests of the
  metrics (which have no JSON oracle): each case quotes the MATLAB lines it
  comes from, and the script stops if one is no longer in the test file.
  Also read by `tools/check_metrics.mjs`.
- `crates/patworks-core/tests/fixtures/metrics_reference.json` is written by
  `tools/make_metrics_reference.py` (scikit-learn, SciPy, NumPy, pandas):
  the metrics with and without weights, by group, and `regressionStatistics`
  with cohorts, batches, NaN pairs, specimens and bootstrap intervals; and
  the metrics in rational arithmetic (`fractions`) at extreme units and
  offsets.
- `crates/patworks-core/tests/fixtures/predict_patworks.json` is transcribed
  by `tools/extract_predict_fixtures.py` from `AppPredictTest` and
  `Predict.m` (the case, what its checks must find, tolerances), quoting the
  MATLAB lines; `predict_reference.json` is written by
  `tools/make_predict_reference.py`, the same case from definitions in NumPy
  and SciPy. Read by `tools/check_monitor_page.mjs`.
- `crates/patworks-core/tests/fixtures/compare_patworks.json` is transcribed
  by `tools/extract_compare_fixtures.py` from PATworks' Compare window and
  the tests of its Compare and Model windows and of `randomizationTest`
  (each piece quotes its MATLAB lines; the tests' example spectra are
  their formula evaluated in NumPy), and
  `crates/patworks-core/tests/fixtures/compare_reference.json` is written by
  `tools/make_compare_reference.py` (NumPy, SciPy, ikpls): the leaderboard
  and the van der Voet rule on beer, with and without groups. Both read by
  `tools/check_compare.mjs`.
- `crates/patworks-core/tests/fixtures/transfer_patworks.json` is copied by
  `tools/extract_transfer_fixtures.py`: every `adaptation_*` case of
  `upstream_reference.json` for DS, PDS, SST, `XAxisInterpolator` and the
  reference helpers, and the numeric hand cases of the MATLAB transfer tests,
  each quoting the MATLAB lines it comes from (the script stops if one is
  gone).
- `crates/patworks-core/tests/fixtures/transfer_reference.json` is written
  by `tools/make_transfer_reference.py` (NumPy, SciPy) from the DS, PDS and
  SST papers and `XAxisInterpolator`'s semantics: synthetic paired
  instruments, resampling cases, and beer with a simulated second
  instrument predicted by a NumPy NIPALS PLS.
- `crates/patworks-core/tests/fixtures/workflows_patworks.json` is transcribed
  by `tools/extract_workflow_fixtures.py` from PATworks' MATLAB tests of the
  model-selection workflows (quoted lines pinned, as for the metrics).
- `crates/patworks-core/tests/fixtures/workflows_reference.json` is written
  by `tools/make_workflow_reference.py` (NumPy, SciPy, `ikpls==6.1.2`):
  grid searches, nested validation, permutation and randomization tests on
  beer.
- `crates/patworks-core/tests/fixtures/searches_patworks.json` is transcribed
  by `tools/extract_searches_fixtures.py` from the MATLAB tests that give a
  list of splits, and `searches_reference.json` is written by
  `tools/make_searches_reference.py` (NumPy, scikit-learn): a grid on four
  lists of splits.
- `crates/patworks-core/tests/fixtures/selection_workflows_patworks.json` is
  transcribed by `tools/extract_selection_workflow_fixtures.py` from
  PATworks' MATLAB tests of CovSel, rPLS, nextReferenceSample,
  selectAssayBatch, sampleParameters, randomSearch, selectionStability,
  plsSelectionWorkflow, screeningPlan and screenPLS (quoted lines pinned).
- `crates/patworks-core/tests/fixtures/selection_workflows_reference.json` is
  written by `tools/make_selection_workflow_reference.py` (NumPy, SciPy,
  `ikpls==6.1.2`): the same functions on beer from their definitions.
- `crates/patworks-core/tests/fixtures/diagnostics_patworks.json` is
  transcribed by `tools/extract_diagnostics_fixtures.py` from PATworks'
  `sample_diagnostics_reference.json` and the MATLAB tests of
  `regressionInfluence`, `CooksDistance`, `StudentizedResiduals`,
  `scoreEllipse`, `latentDiagnostics` and `sampleDiagnostics`, the tests'
  own expectations evaluated in NumPy as written; each case quotes its
  MATLAB lines and the script stops if one is gone. Read by
  `tests/diagnostics_patworks.rs` and `tools/check_diagnostics.mjs`.
- `crates/patworks-core/tests/fixtures/diagnostics_independent.json` is
  written by `tools/make_diagnostics_reference.py` (NumPy, SciPy,
  scikit-learn, `ikpls==6.1.2`) from the definitions: Cook's distances
  (conditional and by deletion refits), studentized residuals, the
  per-sample table, latent paths and score ellipses on beer.
- `crates/patworks-core/tests/fixtures/plsfam_patworks.json` is transcribed
  by `tools/extract_plsfam_fixtures.py` from PATworks' MATLAB tests of the
  bias correction, FoldPLSSelector, the interval searches and intervalSteps
  (their data are formulas such as `cos(pi*(t-.5)*(1:12)/36)`, evaluated
  with NumPy): each case quotes its MATLAB lines, and the script stops if one
  is no longer in the test file.
- `crates/patworks-core/tests/fixtures/plsfam_reference.json` is written by
  `tools/make_plsfam_reference.py` (NumPy only, from the definitions):
  bias fits, FoldPLSSelector scores and pipelines, single-window and
  combination searches, and IntervalPLSSelector pipelines on beer.
- `crates/patworks-core/tests/fixtures/selectors_patworks.json` is
  transcribed by `tools/extract_selectors_fixtures.py` from PATworks' tests
  of CARS, MC-UVE and SPA (each case quotes its MATLAB lines; the script stops
  if one is gone); problems drawn there with MATLAB's `randn` are
  regenerated with the same formulas and shapes from NumPy's
  `RandomState(seed).standard_normal` (MATLAB's Ziggurat normals are not
  reproduced), so values are new but the asserted properties hold.
- `crates/patworks-core/tests/fixtures/selectors_reference.json` is written
  by `tools/make_selectors_reference.py` (NumPy only, on MATLAB's
  mt19937ar stream): CARS paths, MC-UVE moments and SPA chains on beer and
  two generated problems.
- `crates/patworks-core/tests/fixtures/monitoring_patworks.json` is transcribed
  by `tools/extract_monitoring_fixtures.py` from PATworks' monitoring tests
  (each case quotes the MATLAB lines it comes from; the script stops if one
  is gone), with PATworks' `kalman_reference.json` and
  `kalman_irregular_reference.json` copied unchanged; read by
  `tests/monitoring_patworks.rs` and `tools/check_monitoring.mjs`.
- `crates/patworks-core/tests/fixtures/monitoring_reference.json` is written
  by `tools/make_monitoring_reference.py` (NumPy, SciPy): batch MSPC on
  synthetic trajectories, a spectral run with MSC, EWMA/CUSUM, Kalman
  filters with Van Loan discretisations and measurement alignment, from the
  help text's rules and the literature; read by
  `tests/monitoring_reference.rs` and `tools/check_monitoring.mjs`.
- `crates/patworks-core/tests/fixtures/regressors_patworks.json` is
  transcribed by `tools/extract_regressors_fixtures.py` from PATworks'
  tests of the wave-7 regressors (`HuberPLSTest`, `LocalKernelModelsTest`,
  `LSSVMTest`, `SubspaceRotationModelsTest`, `SPORTRegressorTest`,
  `DomainInvariantPLSTest`, `MultiBlockExpansionTest`,
  `EnsembleExpansionTest`): data from the tests' formulas (and
  `RandStream('mt19937ar')` through NumPy's identical generator), NumPy
  normal deviates where a test draws `randn`, each case quoting its MATLAB
  lines (the script stops if one is gone); read by
  `tests/regressors_patworks.rs` and `tools/check_regressors.mjs`.
- `crates/patworks-core/tests/fixtures/regressors_reference.json` is
  written by `tools/make_regressors_reference.py` (NumPy, SciPy, from the
  papers): the same models on beer by other algorithms (see *More
  regressors*); read by `tests/regressors_reference.rs` and
  `tools/check_regressors.mjs`.
- `crates/patworks-core/tests/fixtures/augment_patworks.json` is transcribed
  by `tools/extract_augment_fixtures.py` from PATworks' augmentation,
  MultiwayPCA, FeatureSchema, DOE and ASCA tests (each case quotes the MATLAB
  lines it comes from; the plans the DOE tests draw with `design` are
  written out: the 2 × 2 factorial in standard order and its run ids); read
  by `tests/augment_patworks.rs` and `tools/check_augment.mjs`.
- `crates/patworks-core/tests/fixtures/augment_reference.json` is written by
  `tools/make_augment_reference.py` (NumPy, SciPy, from the definitions):
  NumPy's legacy `RandomState` draws, the augmenters on synthetic spectra,
  MultiwayPCA of a synthetic batch array, a quadratic response surface,
  design diagnostics, desirability and ASCA; read by
  `tests/augment_reference.rs` and `tools/check_augment.mjs`.
- `crates/patworks-core/tests/fixtures/doe_patworks.json` is transcribed by
  `tools/extract_doe_fixtures.py` from PATworks' tests of `design` and
  `designSpaceMC` (each case quotes its MATLAB lines), and
  `doe_reference.json` is written by `tools/make_doe_reference.py` (NumPy,
  SciPy, from the papers and definitions); both are read by
  `tests/doe_reference.rs` and `tools/check_doe.mjs`.
- `crates/patworks-core/tests/fixtures/raman_patworks.json` is transcribed by
  `tools/extract_raman_fixtures.py` from PATworks' tests of cosmic-ray repair,
  detector noise, the Hampel filter, BackgroundFit, BEADS and VSN (each case
  quotes its MATLAB lines), and `raman_reference.json` is written by
  `tools/make_raman_reference.py` (NumPy, SciPy, from the papers and
  definitions). `tests/raman_patworks.rs`, `tests/raman_steps.rs` and
  `tools/check_raman.mjs` read both.
- `crates/patworks-core/tests/fixtures/scalers_patworks.json` is transcribed
  by `tools/extract_scalers_fixtures.py` from PATworks' tests of the scalers,
  normalizationReport, GroupCenter and FittedImputer (each case quotes its
  MATLAB lines; the script stops if one is gone), with the chemotools cases
  of ConstantBaseline and ReferenceBaseline from `upstream_reference.json`
  and scikit-learn's MinMaxScaler numbers from `ecosystem_reference.json`.
- `crates/patworks-core/tests/fixtures/scalers_reference.json` is written by
  `tools/make_scalers_reference.py` (NumPy only, from the definitions) on
  beer spectra; read by `tests/scalers_reference.rs` and
  `tools/check_scalers.mjs`.
- `crates/patworks-core/tests/fixtures/models_patworks.json` is transcribed
  by `tools/extract_models_fixtures.py` (pinned to PATworks 004e1f4) from
  PATworks' tests of PLS's algorithms, PCA, sampleDiagnostics of PLS-DA and
  KernelPLS, SIMCA class contributions, missing values and the missing-data
  lessons (each case quotes
  its MATLAB lines), with the NumPy NIPALS of `pls_vip_reference.json`,
  scikit-learn's PCA of `ecosystem_reference.json`, the NumPy PLS-DA of
  `sample_diagnostics_reference.json` and iris from scikit-learn.
- `crates/patworks-core/tests/fixtures/models_reference.json` is written by
  `tools/make_models_reference.py` (NumPy, SciPy, from the definitions) on
  SNV beer spectra; read by `tests/models_reference.rs` and
  `tools/check_models.mjs`.
- `crates/patworks-core/tests/fixtures/grid_patworks.json` is copied by
  `tools/extract_grid_fixtures.py` (pinned to PATworks 004e1f4) from
  PATworks' `independent_grid.json`, which its generator computes from first
  principles with Python's standard library, with the NIPALS PLS2
  predictions `LatentGeometryTest` defines evaluated in NumPy; read by
  `tools/check_grid.mjs`.
- `crates/patworks-core/tests/fixtures/robust_patworks.json` is transcribed by
  `tools/extract_robust_fixtures.py` (pinned to PATworks 004e1f4) from the
  tests of `RobustPCA`, `RobustPLS` and FAST-MCD without random data;
  `robust_reference.json` and `robust_pls_reference.json` are written by
  `tools/make_robust_reference.py` (NumPy, SciPy, scikit-learn, from the
  papers): whole fits on the beer spectra and small clouds with the same random
  numbers, every subset of small clouds, scikit-learn's FAST-MCD and PLS, and
  what seeds 0 to 9 change; all are read by `tests/robust.rs` and
  `tools/check_robust.mjs`.
- `crates/patworks-core/tests/fixtures/projection_patworks.json` is transcribed by
  `tools/extract_projection_fixtures.py` (pinned to PATworks 004e1f4) from the
  tests of its rotations, sparse and kernel PCA; `projection_reference.json` is
  written by `tools/make_projection_reference.py` (NumPy, SciPy and scikit-learn,
  by other methods than the port's); both are read by `tests/projection.rs` and
  `tools/check_projection.mjs`.
- `crates/patworks-core/tests/fixtures/maps_patworks.json` is transcribed by
  `tools/extract_maps_fixtures.py` (pinned to PATworks 004e1f4) from the tests of
  t-SNE, UMAP and trustworthiness; `maps_reference.json` is written by
  `tools/make_maps_reference.py` (NumPy, SciPy, scikit-learn and, for the scores
  of its maps, umap-learn); both are read by `tests/maps.rs` and
  `tools/check_maps.mjs`.
- `crates/patworks-core/tests/fixtures/export_patworks.json` is transcribed
  by `tools/extract_export_fixtures.py` (pinned to PATworks 004e1f4) from
  its export tests, each case quoting its MATLAB lines;
  `export_reference.json` beside it is written by
  `tools/make_export_reference.py` (NumPy, SciPy, from the definitions).
  Both are read by `tools/check_export.mjs`.
- `crates/patworks-core/tests/fixtures/missing_reference.json` is written by
  `tools/make_missing_reference.py` (NumPy, from the definitions) and
  `missing_patworks.json` beside it is transcribed from PATworks 004e1f4 by
  `tools/extract_missing_fixtures.py`. Both are read by the engine's tests and by
  `tools/check_missing.mjs`.
- `crates/patworks-core/tests/fixtures/constant_patworks.json` is transcribed
  from PATworks 004e1f4 (ConstantChannelScalingTest, PLSModelTest, FiltersTest,
  RemainingBaselineTest, ScatterTest, ScalingTest) by
  `tools/extract_constant_fixtures.py`, and
  `constant_reference.json` beside it is written by
  `tools/make_constant_reference.py` (NumPy and SciPy, from the definitions,
  with exact zeros for the centred constant channels and where a derivative or
  a baseline is 0; norms with decimal arithmetic). Both are read by the engine's tests and by
  `tools/check_constant.mjs`.
- `crates/patworks-core/tests/fixtures/ranks_patworks.json` is transcribed from
  PATworks 004e1f4 (ConformalExpansionTest, BatchMonitorTest, PLSModelTest,
  CalibrationTransferDiagnosticsTest, KNNAndDiscriminantTest,
  RandomizationTestTest, AuditNumericsFixesTest, OutliersTest) by
  `tools/extract_ranks_fixtures.py`, and
  `ranks_reference.json` beside it is written by `tools/make_ranks_reference.py`
  (SciPy). Both are read by the engine's tests and by `tools/check_ranks.mjs`.
- `tools/fixtures/saved` holds saved analyses written by earlier pages from
  beer and from `made-up.csv` and `made-up-batches.csv`, spectra made by a
  fixed-seed generator (`tools/make_saved_analyses.mjs`); `index.json` gives each file's commit.
- `tools/fixtures/recipe_reference.json` is written by
  `tools/make_recipe_reference.py` (NumPy, from the definitions): two recipes the
  page's controls cannot show, on beer. Read by `tools/check_recipe_page.mjs`.
- `tools/fixtures/contract_data.json` holds the synthetic spectra of
  `tools/check_contract.mjs` as numbers, and
  `tools/fixtures/contract_golden.json` what every cell gave when it was last
  recorded (`node tools/check_contract.mjs --write`): a hash of the numbers,
  or the refusal. It guards rewrites of the pipeline code, not correctness.
- `web/data/beer.json` is written by `tools/convert_beer.py` from PATworks'
  `beer.mat`, values unchanged; `web/data/iris.json` by
  `tools/convert_studies.py` from its `iris.mat`, and `web/data/train_spectra.csv`,
  `train_hplc.csv` and the four files of data in `web/data/on-demand/` from its copies of the
  files of chemotools.

## Data and licences

The beer data are credited to Lars Nørgaard and the University of Copenhagen
chemometrics group (formerly KVL), with extract reference values from
Carlsberg A/S. Cite Nørgaard et al. (2000), *Applied Spectroscopy* 54(3),
413–419, [doi:10.1366/0003702001949500](https://doi.org/10.1366/0003702001949500).

The iris data are credited to R. A. Fisher and Edgar Anderson: Fisher (1936),
*Iris*, UCI Machine Learning Repository,
[doi:10.24432/C56C76](https://doi.org/10.24432/C56C76), under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), written as JSON here.

The spectra of coffee, those of a fermentation with its HPLC samples, and those made for it with their glucose, are credited to Pau Cabaneros:
[chemotools](https://github.com/paucablop/chemotools), MIT licence; the larger files of spectra are
packed with gzip here. For the fermentation cite also Cabaneros Lopez et al. (2021), *Biotechnology and
Bioengineering* 118(2), 579–591, [doi:10.1002/bit.27586](https://doi.org/10.1002/bit.27586).

The headings are in Wouh Sans, under the SIL Open Font License 1.1
(`web/fonts/WouhSans_LICENSE.txt`); it is served from the page itself and saved for offline use.

The code is MIT-licensed. The PLS kernel derives from IKPLS (Apache License
2.0). See `third_party/NOTICE.md`. No file of PATworks' other example studies is
in this repository (see *Example studies*).
