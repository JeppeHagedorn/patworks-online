# Script-cell recipes

Copy any block below into the page's *Script* card and tap *Run*. Each one uses only the built-in beer data, so nothing needs attaching, and finishes in well under a second. They cover what the page has no buttons for yet. Expected numbers are printed beside the results, so a mismatch is visible.

For a single method, see its entry in the [Library](library/README.md): when to use it and when not and, where the page has no control for it, its options and a short example that runs on your own study.

`node tools/check_recipes.mjs` runs every block in the page's Script cell (headless Chromium, iPad emulation). It fails if a block errors or its expected output changes, so these recipes cannot quietly go out of date. Each `<!-- expect: … -->` line is a regular expression the output must match.

## Preprocessing chains and PCA solvers

Fourteen preprocessing chains in front of a 4-LV PLS, ranked by RMSECV, with test RMSEP (every step here, and PCR, can now also be chosen in the page's *Preprocessing* card and *Model* select, one chain at a time, in the card's fixed order: spikes, baseline, scatter correction or normalisation, smoothing or derivative, scaling, so "Whittaker (GCV) + SNV" is SNV then Whittaker there. Still script-only: other orders or two steps of one slot, intensity conversion (`pw.convertIntensity`), and the options the card does not show, such as a band's area aggregation or baseline correction, positions as indices, Hampel's `minDeviation`, a Whittaker `lambdaGrid` or weights, EMSC interferents and padding modes). It also compares PCA explained variance between the default solver and `Solver "full"` (exact SVD). Plain SNV must give RMSEP 0.7922; the two solvers agree to about 1e-15. The PCA part uses the raw `PcaModel` binding and inflates beer to 120 rows, because below rank 64 "auto" already takes the exact SVD.

<!-- expect: SNV RMSEP 0\.7922 \(expect 0\.7922\) -->
<!-- expect: Largest \|auto - full\| explained-variance ratio: [0-9.]+e-1[3-6] -->
<!-- expect: KS on scores, auto: (.+)\nKS on scores, full: \1 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// 1) Preprocessing chains in front of a 4-LV PLS: 5-fold venetian RMSECV (1-4 LV) and test RMSEP
const chains = {
  "raw": [],
  "SNV (A2: RMSEP 0.7922)": [pw.snv()],
  "AsLS + SNV": [pw.asls({ lambda: 1e5, asymmetry: 0.01 }), pw.snv()],
  "ArPLS + SNV": [pw.arpls({ lambda: 1e5 }), pw.snv()],
  "AirPLS + SNV": [pw.airpls({ lambda: 1e5 }), pw.snv()],
  "Rubberband + SNV": [pw.rubberband(), pw.snv()],
  "Whittaker (GCV) + SNV": [pw.whittaker({ lambda: "gcv" }), pw.snv()],
  "Hampel + SNV": [pw.hampel({ window: 7, threshold: 3 }), pw.snv()],
  "EMSC (order 2)": [pw.emsc({ order: 2 })],
  "RNV": [pw.rnv({ percentile: 25 })],
  "Band norm 1100-1300 nm": [pw.bandNormalize({ start: 1100, end: 1300 })],
  "Peak norm at 1200 nm": [pw.peakNormalize({ point: 1200 })],
  "SG 1st deriv (15, 2)": [pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })],
  "SG 2nd deriv (21, 2)": [pw.savgol({ window: 21, polyOrder: 2, derivative: 2 })],
};
const rows = [];
for (const [name, steps] of Object.entries(chains)) {
  const tpl = pw.pipeline(...steps, pw.pls({ components: 4 }));
  const cv = await pw.crossValidate(tpl, cal, { method: "venetian", folds: 5 });
  const ev = await pw.evaluate(test, await (await tpl.fit(cal)).predict(test));
  rows.push({ chain: name, "RMSECV 4 LV": +cv.rmse.toFixed(4), "best LV": cv.bestComponents, "RMSEP 4 LV": +ev.rmse.toFixed(4) });
}
table(rows);
const best = rows.reduce((a, b) => (b["RMSECV 4 LV"] < a["RMSECV 4 LV"] ? b : a));
print(`SNV RMSEP ${rows[1]["RMSEP 4 LV"]} (expect 0.7922); lowest RMSECV: ${best.chain} ${best["RMSECV 4 LV"]}`);

// 2) PCA explained variance (raw PcaModel binding): Solver "auto" (default) vs "full" (exact SVD).
// "auto" leaves the exact SVD only when min(rows, cols) >= 64, so on beer's 40 calibration
// rows both are the same computation. Stack all 60 beers with 60 noisy copies (120 x 926)
// so that "auto" really takes its fast leading-component route.
const eng = await import("./pkg/patworks_wasm.js");
const n = beer.rows, p = beer.cols, X = new Float64Array(2 * n * p);
X.set(beer.X);
for (let i = 0; i < n * p; i++) X[n * p + i] = beer.X[i] + 0.002 * Math.sin(i * 12.9898);
const evr = (solver) => { const m = eng.PcaModel.fit(X, 2 * n, p, 5, solver); const r = Array.from(m.explainedVarianceRatio); m.free(); return r; };
const auto = evr("auto"), full = evr("full");
table(auto.map((a, i) => ({ PC: i + 1, "auto %": +(100 * a).toFixed(6), "full %": +(100 * full[i]).toFixed(6) })));
print(`Largest |auto - full| explained-variance ratio: ${Math.max(...auto.map((a, i) => Math.abs(a - full[i]))).toExponential(1)} (expect about 1e-15 to 1e-13, not exactly 0)`);

// The documented public switch: selectSamples({ on: "scores", solver }). On beer's 40 rows both are the exact SVD.
const ks = async (solver) => (await pw.selectSamples(cal, { count: 10, on: "scores", components: 5, solver })).ids.join(" ");
print(`KS on scores, auto: ${await ks("auto")}\nKS on scores, full: ${await ks("full")}`);
```

## RPD: calibration, cross-validation and test

RPD is the SD of the references over the RMSE of the same rows, so each stage has its own SD. The second table converts the test values to other units and adds an offset: RPD does not move.

<!-- expect: RPDP 3\.1610 = SD 2\.5040 / RMSEP 0\.7922 -->
<!-- expect: SD/SEP 3\.0810 -->
<!-- expect: rescaled 1e-170: RPD 3\.1610 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
const fitted = await template.fit(cal);
const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });

const { summary } = await pw.summarizeWorkflow(fitted, cal, { crossValidation: cv, test });
const { calibration, crossValidation, externalTest } = summary.performance;
table([calibration, crossValidation, externalTest].map((s) => ({ stage: s.rpdLabel, rows: s.numSamples, SD: s.referenceSD.toFixed(4), RMSE: s.rmse.toFixed(4), RPD: s.rpd.toFixed(4) })));

const pred = await fitted.predict(test);
const d = await pw.rpd(test, pred);
print(`RPDP ${d.value.toFixed(4)} = SD ${d.referenceSD[0].toFixed(4)} / RMSEP ${d.predictionError[0].toFixed(4)}`);
print(`SD/SEP ${(await pw.rpd(test, pred, { denominator: "sep" })).value.toFixed(4)} (bias removed)`);

const y = Array.from(test.y), p = Array.from(pred.values);
for (const [name, f] of [["rescaled 1e-170", (v) => v * 1e-170], ["offset 1e6", (v) => v + 1e6]]) {
  print(`${name}: RPD ${(await pw.rpd(y.map(f), p.map(f))).value.toFixed(4)}`);
}
```

## Validation statistics, PCR, MLR and sample selection

`evaluate` and `regressionStatistics` reproduce Appendix A2: RMSEP 0.7921665930, bias +0.0042708778, R² 0.8946486220. Then:
- a PCR curve;
- MLR on the 5 wavelengths with the highest VIP;
- Kennard–Stone and DUPLEX calibration/test splits, each refitted. The printed warning explains why Kennard–Stone's leftover test rows flatter the error.

<!-- expect: PLS4 RMSEP 0\.7921665930 \(expect 0\.7921665930\), bias 0\.0042708778 -->
<!-- expect: R2 0\.8946486220 -->
<!-- expect: PCR: best \d+ components -->
<!-- expect: duplex: test = -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// 1) Validation statistics: SNV + 4-LV PLS on the given split (Appendix A2: RMSEP 0.7921665930)
const pls4 = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const pred = await pls4.predict(test);
const m = await pw.evaluate(test, pred);
print(`PLS4 RMSEP ${m.rmse.toFixed(10)} (expect 0.7921665930), bias ${m.bias.toFixed(10)} (expect +0.0042708778), R2 ${m.r2.toFixed(10)} (expect 0.8946486220), SEP ${m.sep.toFixed(4)}, slope ${m.slope.toFixed(4)}`);
const stats = await pw.regressionStatistics(test, pred);
table(stats.summary.map((r) => ({ n: r.n, RMSE: r.rmse.toFixed(4), bias: r.bias.toFixed(4), SEP: r.sep.toFixed(4), Syx: r.syx.toFixed(4), R2: r.r2.toFixed(4), slope: r.slope.toFixed(4), intercept: r.intercept.toFixed(4) })));

// 2) PCR: RMSECV for 1..10 components, and RMSEP with the best count
const pcrCv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pcr({ components: 10 })), cal, { method: "venetian", folds: 5 });
const k = pcrCv.bestComponents;
const pcr = await pw.pipeline(pw.snv(), pw.pcr({ components: k })).fit(cal);
print(`PCR: best ${k} components, RMSECV ${pcrCv.rmsecv[k - 1].toFixed(4)}, RMSEP ${(await pw.evaluate(test, await pcr.predict(test))).rmse.toFixed(4)}`);

// 3) MLR on the 5 wavelengths with the highest VIP (MLR needs few variables)
const vip = await pls4.vip();
const top = Array.from(vip.scores.keys()).sort((a, b) => vip.scores[b] - vip.scores[a]).slice(0, 5);
const mlr = await pw.pipeline(pw.snv(), pw.selectFeatures({ features: top.map((i) => vip.columns[i]) }), pw.mlr()).fit(cal);
print(`MLR on ${top.map((i) => vip.axis[i]).join(", ")} nm: rank ${mlr.rank}, RMSEP ${(await pw.evaluate(test, await mlr.predict(test))).rmse.toFixed(4)}`);

// 4) Sample selection: pick 40 calibration rows from all 60 by Kennard-Stone and DUPLEX, refit PLS4
for (const method of ["kennard-stone", "duplex"]) {
  const split = await pw.selectSamples(beer, { count: 40, method, steps: [pw.snv()] });
  const d = beer.assignRoles(split);
  const fit = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(d.role("calibration"));
  const r = await pw.evaluate(d.role("test"), await fit.predict(d.role("test")));
  print(`${method}: test = ${split.testIds.join(" ")} -> RMSEP ${r.rmse.toFixed(4)}` + (split.warnings?.length ? "  [" + split.warnings.join("; ") + "]" : ""));
}
```

## PLS family: bias correction, selection inside the folds, interval PLS, VIP and SR

- Slope/bias correction of a model moved to a simulated new instrument.
- VIP variable selection redone inside every CV fold, which gives an honest RMSECV.
- Interval PLS. README: 800–998 nm, 8 LV, RMSECV 0.194.
- VIP and selectivity-ratio profiles, plotted.

<!-- expect: Base model RMSEP: 0\.7922 -->
<!-- expect: iPLS best window 800-998 nm, 8 LV, RMSECV 0\.194 \(expect 0\.194\) -->
<!-- expect: VIP > 1: \d+ of 301 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const rmsep = async (m, d) => (await pw.evaluate(test, await m.predict(d))).rmse.toFixed(4);

// Base model: SNV + 4-LV PLS (README Appendix A2: RMSEP 0.7921665930)
const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
print(`Base model RMSEP: ${await rmsep(fitted, test)} % Plato (expect 0.7922)`);

// 1) Slope/bias correction: a "new instrument" with a sloped gain 0.97 -> 1.03,
//    corrected from 8 calibration beers measured on it (model is not refitted)
const ax = Array.from(cal.axis);
const gain = ax.map((a) => 0.97 + (0.06 * (a - ax[0])) / (ax.at(-1) - ax[0]));
const cal2 = pw.scaleByFactor(cal, gain), test2 = pw.scaleByFactor(test, gain);
const { model, statistics } = await pw.correctBias(fitted, cal2.select(["C1", "C6", "C11", "C16", "C21", "C26", "C31", "C36"]));
print(`New instrument RMSEP: ${await rmsep(fitted, test2)} uncorrected, ${await rmsep(model, test2)} corrected ` +
  `(fitted line: pred = ${statistics.intercept.toFixed(3)} + ${statistics.slope.toFixed(3)} x ref)`);

// 2) Variable selection refitted inside every CV fold (FoldPLSSelector, VIP > 1)
const plain = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), cal, { folds: 5 });
const tpl = pw.pipeline(pw.snv(), pw.foldPLSSelector({ method: "vip", supportModel: pw.pls({ components: 3 }) }), pw.pls({ components: 3 }));
const sel = await pw.crossValidate(tpl, cal, { folds: 5 });
const kept = (await tpl.fit(cal)).selectors[0].columns.length;
print(`RMSECV 3 LV: full spectrum ${plain.rmse.toFixed(4)}, VIP-selected in folds ${sel.rmse.toFixed(4)} (${kept} of ${cal.cols} variables on all rows)`);

// 3) Interval PLS: windows of 100 variables, 1-8 LV (README: 800-998 nm, 8 LV, RMSECV 0.194)
const ipls = await pw.intervalPLSSearch(cal, { width: 100, components: [1, 2, 3, 4, 5, 6, 7, 8], steps: [pw.snv()], folds: 5 });
const w = ipls.selected.axis, cvBest = ipls.rmsecv[ipls.bestInterval][ipls.bestComponents - 1];
print(`iPLS best window ${w[0]}-${w.at(-1)} nm, ${ipls.bestComponents} LV, RMSECV ${cvBest.toFixed(3)} (expect 0.194), RMSEP of refit ${await rmsep(ipls.bestEstimator, test)}`);

// 4) VIP and selectivity ratio of an SNV + 1100-1700 nm + 5-LV model
const f2 = await pw.pipeline(pw.snv(), pw.selectRange({ start: 1100, end: 1700 }), pw.pls({ components: 5 })).fit(cal);
const vip = await f2.vip(), sr = await f2.selectivityRatio();
print(`VIP > 1: ${vip.selected.axis.length} of ${vip.axis.length} wavelengths; SR > 1: ${sr.selected.axis.length}`);
plot.line({ x: Array.from(vip.axis), ys: [Array.from(vip.scores), Array.from(sr.scores)], names: ["VIP", "SR"], xLabel: "nm", yLabel: "score", title: "VIP and selectivity ratio" });
```

## Variable selection: CARS, MC-UVE and SPA

- CARS, MC-UVE and SPA on the SNV spectra, each with what it kept and its path.
- The same selectors inside every CV fold: the honest RMSECV, against CARS's own (optimistic) inner RMSECV of the round it chose.
- CARS's path plotted: the number of wavelengths and the inner RMSECV per round.
- A grid over CARS's `stopIteration` and SPA's `numVariables`, each candidate refitting its selector in every fold.

The CARS and MC-UVE numbers expected below are the port's for seed 2300. PATworks may select other wavelengths for the same seed: MATLAB's `randperm(stream, n, k)`, with which it draws the rows, is not reproduced (the draws follow the same distributions; README *Variable selection: CARS, MCUVE, SPA*). SPA is deterministic and is PATworks' chain.

<!-- expect: CARS \(50 rounds, seed 2300\): round 44 kept 4 wavelengths \(1320-1326 nm\), inner RMSECV 0\.6153 -->
<!-- expect: SPA order: 470, 544, 2234, 2238, 2220, 2232, 1816, 2246 nm -->
<!-- expect: CARS \+ PLS 2 LV: RMSECV in folds 1\.8620, RMSEP 0\.6522 -->
<!-- expect: grid: CARS stopIteration 40 \(RMSECV 2\.1788\), SPA numVariables 10 \(RMSECV 2\.3875\) -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const snvCal = pw.preprocess(cal, [pw.snv()]);

// 1) On their own (the selection sees every calibration row)
const cars = await pw.carsSelect(snvCal);  // 50 rounds, 2 LV, 5-fold inner CV, seed 2300
const a = cars.selected.axis;
print(`CARS (50 rounds, seed 2300): round ${cars.bestIteration} kept ${a.length} wavelengths (${a[0]}-${a.at(-1)} nm), inner RMSECV ${cars.rmsecv[cars.bestIteration - 1].toFixed(4)}`);
const uve = await pw.mcuveSelect(snvCal, { topK: 40 });  // 100 subsets of 30 rows
table(uve.path.slice(0, 5).map((r) => ({ rank: r.rank, nm: r.axis, "|mean| / SD": +r.score.toFixed(3) })));
const spa = await pw.spaSelect(snvCal, { numVariables: 8 });
print(`SPA order: ${spa.projectionOrder.map((j) => cal.axis[j]).join(", ")} nm`);

// 2) Inside every CV fold (the selection never sees the held-out rows)
const full = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), cal, { folds: 5 });
print(`Full spectrum + PLS 3 LV: RMSECV ${full.rmse.toFixed(4)}`);
for (const [name, step, model] of [
  ["CARS + PLS 2 LV", pw.carsSelector(), pw.pls({ components: 2 })],
  ["MC-UVE top 40 + PLS 3 LV", pw.mcuveSelector({ topK: 40 }), pw.pls({ components: 3 })],
  ["SPA 8 + MLR", pw.spaSelector({ numVariables: 8 }), pw.mlr()],
]) {
  const tpl = pw.pipeline(pw.snv(), step, model);
  const cv = await pw.crossValidate(tpl, cal, { folds: 5 });
  const ev = await pw.evaluate(test, await (await tpl.fit(cal)).predict(test));
  print(`${name}: RMSECV in folds ${cv.rmse.toFixed(4)}, RMSEP ${ev.rmse.toFixed(4)}`);
}

// 3) CARS's path: wavelengths kept and inner RMSECV per round
plot.line({ x: cars.path.map((r) => r.iteration), ys: [cars.path.map((r) => Math.log10(r.numSelected))], names: ["log10 wavelengths kept"], xLabel: "round", yLabel: "log10 count", title: "CARS schedule" });
plot.line({ x: cars.path.map((r) => r.iteration), ys: [Array.from(cars.rmsecv)], names: ["inner RMSECV"], xLabel: "round", yLabel: "% Plato", title: "CARS inner RMSECV" });

// 4) Tune the selectors with gridSearch: each candidate refits its selector in every fold
const gCars = await pw.gridSearch((p) => pw.pipeline(pw.snv(), pw.carsSelector({ stopIteration: p.k }), pw.pls({ components: 2 })), { k: [10, 20, 30, 40] }, cal, { folds: 5 });
const gSpa = await pw.gridSearch((p) => pw.pipeline(pw.snv(), pw.spaSelector({ numVariables: p.n }), pw.mlr()), { n: [4, 6, 8, 10] }, cal, { folds: 5 });
print(`grid: CARS stopIteration ${gCars.bestParameters.k} (RMSECV ${gCars.bestScore.toFixed(4)}), SPA numVariables ${gSpa.bestParameters.n} (RMSECV ${gSpa.bestScore.toFixed(4)})`);
```

## Orthogonal filters: OSC, OPLS, DO, EPO and GLSW

Filters that remove variation unrelated to the reference values (OSC, the OPLS filter, direct orthogonalisation) or measured nuisance variation (EPO, GLSW) in front of a 4-LV PLS. The first part cross-validates each with five venetian folds: the filter is refitted on every fold's training rows with their references only. The second simulates a temperature effect (two bands and a slope that grow with the temperature) on the test beers and on six calibration beers measured at four temperatures, the external spectra EPO and GLSW learn from. Plain PLS loses accuracy on the warm test beers (RMSEP 1.0883 against 0.6551 cold); EPO and GLSW, which never see the test beers, bring it back to 0.654 and 0.653. These steps are not in the page's *Preprocessing* card yet.

<!-- expect: warm test beers: plain 1\.0883, EPO 0\.6536, GLSW grouped 0\.6530 -->
<!-- expect: EPO removed 2 directions -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// 1) Filters learned from the references, refitted in every training fold
const filters = {
  "none": [],
  "OSC (Wold, 1)": [pw.osc({ numComponents: 1 })],
  "OSC (Fearn, 1)": [pw.osc({ numComponents: 1, method: "fearn" })],
  "OPLS filter (2)": [pw.oplsFilter({ numComponents: 2 })],
  "Direct orthogonalisation (1)": [pw.directOrthogonalization()],
  "SNV + OSC (Wold, 2)": [pw.snv(), pw.osc({ numComponents: 2 })],
};
const rows = [];
for (const [name, steps] of Object.entries(filters)) {
  const tpl = pw.pipeline(...steps, pw.pls({ components: 4 }));
  const cv = await pw.crossValidate(tpl, cal, { method: "venetian", folds: 5 });
  const fitted = await tpl.fit(cal);
  const ev = await pw.evaluate(test, await fitted.predict(test));
  const f = fitted.filters.at(-1);
  rows.push({ filter: name, "RMSECV 1-4 LV": Array.from(cv.rmsecv, (v) => v.toFixed(3)).join(" "), "RMSEP 4 LV": +ev.rmse.toFixed(4),
    "X variance removed %": f ? +(100 * f.removedVarianceRatio).toFixed(2) : 0 });
}
table(rows);

// 2) A simulated temperature effect: x(tau) = x + tau a + tau^2 b + tau c
const ax = Array.from(beer.axis);
const a = ax.map((l) => 0.08 * Math.exp(-0.5 * ((l - 1450) / 40) ** 2));
const b = ax.map((l) => 0.03 * Math.exp(-0.5 * ((l - 1940) / 60) ** 2));
const c = ax.map((l) => (0.02 * (l - ax[0])) / (ax.at(-1) - ax[0]));
const warm = (row, tau) => Array.from(row, (v, j) => v + tau * a[j] + tau * tau * b[j] + tau * c[j]);
const rowOf = (d, i) => d.X.subarray(i * d.cols, (i + 1) * d.cols);
// External spectra: calibration beers C1, C8, ..., C36 at four temperatures, labelled by beer
const chosen = [0, 7, 14, 21, 28, 35], taus = [-1, -1 / 3, 1 / 3, 1];
const external = chosen.flatMap((i) => taus.map((tau) => warm(rowOf(cal, i), tau)));
const labels = chosen.flatMap((i) => taus.map(() => cal.ids[i]));
// The test beers, each at its own temperature
const warmTest = new pw.Dataset({ ...test, ids: test.ids.map((id) => id + "w"),
  X: Float64Array.from(test.ids.flatMap((_, i) => warm(rowOf(test, i), Math.sin(1.7 * (i + 1))))) });
const rmsep = async (steps) => {
  const fitted = await pw.pipeline(...steps, pw.pls({ components: 4 })).fit(cal);
  return { fitted, rmse: (await pw.evaluate(warmTest, await fitted.predict(warmTest))).rmse.toFixed(4) };
};
const plain = await rmsep([]);
const epo = await rmsep([pw.epo({ numComponents: 2, xExternal: external, externalSampleIDs: labels })]);
const glsw = await rmsep([pw.glsw({ mode: "grouped", xExternal: external, externalSampleIDs: labels })]);
print(`warm test beers: plain ${plain.rmse}, EPO ${epo.rmse}, GLSW grouped ${glsw.rmse} (4-LV PLS RMSEP, % Plato)`);
const [e] = epo.fitted.filters, [g] = glsw.fitted.filters;
print(`EPO removed ${e.numRemoved} directions; GLSW shrank ${g.numRemoved}, by ${Array.from(g.attenuations, (v) => v.toFixed(4)).join(", ")}`);
// The steps carry their nuisance spectra: describe() keeps the matrix itself (rows, cols, a digest);
// JSON.stringify of a recipe writes its values in full, so the saved recipe refits alike
const step = pw.pipeline(pw.epo({ xExternal: external, externalSampleIDs: labels }), pw.pls({ components: 4 })).describe()[0];
print(`describe(): ${JSON.stringify(step, (k, v) => (k === "XExternal" ? `${v.rows} x ${v.cols} spectra, digest ${v.digest}` : k === "ExternalSampleIDs" ? `${v.length} labels` : v))}`);
```

## Model selection: grid search, nested validation, permutation and randomisation tests

- A 15-candidate grid over Savitzky–Golay window × components. README: window 15, 4 LV.
- Nested validation of the whole search, the honest error of a tuned model.
- A y-scrambling permutation test.
- A randomisation test of 2 against 4 LV on the test set.

<!-- expect: Best: \{"window":15,"components":4\} -->
<!-- expect: Nested RMSE: [0-9.]+ -->
<!-- expect: Permutation: observed RMSECV [0-9.]+, p = 0\.010 -->
<!-- expect: 4 comp 0\.7921665930 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// 1) Grid search: 3 windows x 5 components = 15 candidates (only 3 CVs, fast on iPad)
const grid = pw.parameterGrid({ window: [7, 11, 15], components: [2, 3, 4, 5, 6] });
const factory = (p) => pw.pipeline(pw.snv(), pw.savgol({ window: p.window, polyOrder: 2, derivative: 1 }), pw.pls({ components: p.components }));
const search = await pw.gridSearch(factory, grid, cal, { method: "venetian", folds: 5 });
print("Best: " + JSON.stringify(search.bestParameters) + ", RMSECV " + search.results.find((r) => r.rank === 1).score.toFixed(4) + "  (README: window 15, components 4)");
table(search.results.slice().sort((a, b) => a.rank - b.rank).slice(0, 5)
  .map((r) => ({ rank: r.rank, window: r.parameters.window, components: r.parameters.components, RMSECV: r.score.toFixed(4) })));

// 2) Nested validation: the whole search repeated inside 4 outer folds = honest error
const nested = await pw.nestedValidate((train, inner) => pw.gridSearch(factory, grid, train, inner), cal, { method: "venetian", folds: 4 });
print("Nested RMSE: " + nested.score.toFixed(4) + "  choices per outer fold: " + nested.outerFolds.map((f) => JSON.stringify(f.bestParameters)).join(" "));

// 3) Permutation test: does the model beat chance? 99 shuffles keeps it quick
const perm = await pw.permutationTest(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), cal, { cv: { method: "venetian", folds: 5 }, numPermutations: 99 });
print("Permutation: observed RMSECV " + perm.observedStatistic.toFixed(4) + ", p = " + perm.pValue.toFixed(3) + " (smallest possible 0.010)");

// 4) Randomization test: do 2 and 4 PLS components predict the test set equally well?
//    (SNV + 4-LV PLS is Appendix A2: expected RMSEP 0.7921665930)
const pls2 = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(cal);
const pls4 = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const r = await pw.randomizationTest(test, await pls2.predict(test), await pls4.predict(test));
print("Randomization: RMSEP 2 comp " + r.scoreA.toFixed(4) + " vs 4 comp " + r.scoreB.toFixed(10) + ", p = " + r.pValue.toFixed(4));

// 5) stepGrid: Savitzky-Golay steps for each window x derivative
const steps = pw.stepGrid(pw.savgol, { window: [7, 11, 15], polyOrder: 2, derivative: [1, 2] });
print("stepGrid made " + steps.length + " Savitzky-Golay steps");
```

## Prediction intervals, limit of detection, bootstrap and paired comparison

- Split conformal intervals around SNV + 4-LV PLS: 16 of the 40 calibration beers set the width (80 % coverage, valid when new beers are exchangeable with them).
- Detection and quantitation limits (PATworks' Allegrini–Olivieri definition), first with the optimistic calibration-fit variance, then with cross-validated predictions.
- A paired comparison of 3 and 4 LV on the same folds, with a bootstrap interval of the RMSECV difference.
- A bootstrap of the regression coefficients: pointwise against simultaneous intervals, out-of-bag error, a jackknife+ prediction interval.

<!-- expect: Conformal 80 %: 16 calibration rows, rank 14, half-width 1\.5343, covers 18 of 20 test beers -->
<!-- expect: LOD from the fit 1\.001-1\.210, with CV variance 3\.076-4\.321 % Plato -->
<!-- expect: Paired: RMSECV 1\.3014 vs 1\.1864142820, DeltaRMSE -0\.1150 \[-0\.1674, -0\.0553\] -->
<!-- expect: Bootstrap \(bca, 100 draws\): coefficients excluding 0: \d+ pointwise, \d+ simultaneous, of 926 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));

// 1) Split conformal: 40 % of the calibration rows set the interval width (exchangeable rows assumed)
const conformal = await pw.splitConformal(template, { coverage: 0.8, calibrationFraction: 0.4 }).fit(cal);
const p = await conformal.predict(test);
const covered = test.y.filter((y, i) => y >= p.lower[i] && y <= p.upper[i]).length;
print(`Conformal 80 %: ${conformal.calibrationCount} calibration rows, rank ${p.quantileRank}, half-width ${p.width.toFixed(4)}, covers ${covered} of ${test.rows} test beers`);
table(p.ids.slice(0, 5).map((id, i) => ({ id, reference: test.y[i], predicted: +p.values[i].toFixed(3), lower: +p.lower[i].toFixed(3), upper: +p.upper[i].toFixed(3) })));

// 2) Limit of detection (Allegrini & Olivieri 2014): from the fit, then with CV predictions for var_y
const fitted = await template.fit(cal);
const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
const lodFit = await pw.limitOfDetection(fitted, cal);
const lodCv = await pw.limitOfDetection(fitted, cal, { cvPredictions: cv.predictions });
print(`LOD from the fit ${lodFit.lodMin.toFixed(3)}-${lodFit.lodMax.toFixed(3)}, with CV variance ${lodCv.lodMin.toFixed(3)}-${lodCv.lodMax.toFixed(3)} % Plato (LOQ up to ${lodCv.loqMax.toFixed(3)})`);

// 3) Paired comparison of 3 and 4 LV on the same CV folds, each beer its own unit
const three = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), cal, { method: "venetian", folds: 5 });
const cmp = await pw.pairedModelComparison(cal, three, cv, { modelNames: ["3 LV", "4 LV"], specimenIds: cal.ids, numBootstraps: 999, bootstrapUnit: "specimen" });
const d = cmp.intervals[0];
print(`Paired: RMSECV ${cmp.summary[0].rmseA.toFixed(4)} vs ${cmp.summary[0].rmseB.toFixed(10)}, DeltaRMSE ${d.estimate.toFixed(4)} [${d.lower.toFixed(4)}, ${d.upper.toFixed(4)}]`);

// 4) Bootstrap of the coefficients and VIP (100 draws, BCa with jackknife): which wavelengths matter?
const boot = await pw.bootstrapPLS(template, cal, { numBootstraps: 100, queryX: test });
const reg = boot.regressionCoefficients, n = reg.lower.rows;
let pointwise = 0, simultaneous = 0;
for (let j = 0; j < n; j++) {
  if (reg.lower.values[j] > 0 || reg.upper.values[j] < 0) pointwise++;
  if (reg.simultaneousLower.values[j] > 0 || reg.simultaneousUpper.values[j] < 0) simultaneous++;
}
print(`Bootstrap (${boot.method}, ${boot.numValid} draws): coefficients excluding 0: ${pointwise} pointwise, ${simultaneous} simultaneous, of ${n}; OOB RMSE ${boot.oobPrediction.rmse.toFixed(4)}`);
print(`Jackknife+ 95 % interval of T1: ${boot.queryPrediction.lower[0].toFixed(3)} to ${boot.queryPrediction.upper[0].toFixed(3)} (reference ${test.y[0]})`);
```

## Selection workflows: screening, CovSel and rPLS, stability, what to assay next

- screenPLS over scatter correction x six Savitzky–Golay derivatives with 1–6 LV: 84 models ranked by RMSECV and overfit ratio; on beer the 15-point first derivative with 4 LV is chosen (RMSECV 0.845).
- CovSel and rPLS as pipeline steps, refitted in every fold; the stability of a VIP top-40 selection over 30 subsamples.
- The next test beer to assay (iGS) and a batch of four (Gaussian-process uncertainty); sampleParameters and randomSearch.

<!-- expect: Screen: 14 pipelines x 6 LV = 84 models; chosen SavGol\(W=15,P=2,D=1\), 4 LV, RMSECV 0\.8450 -->
<!-- expect: CovSel \(20 wavelengths\) RMSECV [0-9.]+; rPLS kept [0-9]+ of 926 wavelengths -->
<!-- expect: Stability: [0-9]+ wavelengths kept in >= 80 % of subsamples, Nogueira 0\.[0-9]+, mean Jaccard 0\.[0-9]+ -->
<!-- expect: Assay next: T[0-9]+; a batch of 4: T[0-9]+, T[0-9]+, T[0-9]+, T[0-9]+ -->
<!-- expect: randomSearch: candidates [0-9], [0-9], [0-9] of 5, best \{"window":[0-9]+,"components":[0-9]\}, RMSECV [0-9.]+ -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// 1) screenPLS: every combination of scatter correction and derivative, PLS 1-6 LV,
//    ranked by RMSECV and overfit ratio (RMSECV / RMSEC); fewest LVs in the sweet spot first
const stages = { scatter: [null, pw.snv()], derivative: [null, pw.stepGrid(pw.savgol, { window: [7, 11, 15], polyOrder: 2, derivative: [1, 2] })] };
const screen = await pw.screenPLS(stages, [1, 2, 3, 4, 5, 6], cal, { method: "venetian", folds: 5 });
const best = screen.models[screen.bestModelId];
print(`Screen: ${screen.numPipelines} pipelines x 6 LV = ${screen.numModels} models; chosen ${best.recipe}, ${best.numComponents} LV, RMSECV ${best.rmsecv.toFixed(4)}`);
table(screen.models.filter((m) => m.rank !== null && m.rank <= 5).sort((a, b) => a.rank - b.rank)
  .map((m) => ({ rank: m.rank, recipe: m.recipe, LV: m.numComponents, RMSECV: +m.rmsecv.toFixed(4), ratio: +m.ratio.toFixed(2), sweetSpot: m.inSweetSpot })));

// 2) CovSel and rPLS as pipeline steps, refitted in every training fold
const covsel = await pw.crossValidate(pw.pipeline(pw.snv(), pw.covSelSelector({ topK: 20 }), pw.pls({ components: 4 })), cal, { folds: 5 });
const rpls = await pw.pipeline(pw.snv(), pw.recursivePLSSelector({ maxIterations: 4 }), pw.pls({ components: 3 })).fit(cal);
print(`CovSel (20 wavelengths) RMSECV ${covsel.rmse.toFixed(4)}; rPLS kept ${rpls.selectors[0].columns.length} of ${cal.cols} wavelengths`);

// 3) How stable is a VIP top-40 selection over 30 subsamples of 75 % of the rows?
const stability = await pw.selectionStability(pw.plsSelectionWorkflow({ numComponents: 3, topK: 40 }), cal, { numResamples: 30 });
print(`Stability: ${stability.stableIndices.length} wavelengths kept in >= 80 % of subsamples, Nogueira ${stability.chanceAdjustedStability.toFixed(3)}, mean Jaccard ${stability.meanPairwiseJaccard.toFixed(3)}`);

// 4) Which test beer to assay next (iGS on the SNV spectra and the model's predictions),
//    and a batch of 4 distinct, uncertain beers (Gaussian-process variance, clusters)
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const next = await pw.nextReferenceSample(pw.preprocess(cal, [pw.snv()]), cal, pw.preprocess(test, [pw.snv()]), await model.predict(test));
const batch = await pw.selectAssayBatch(cal, test, test.ids, { batchSize: 4 });
print(`Assay next: ${test.ids[next.rows[0]]}; a batch of 4: ${batch.ids.join(", ")}`);

// 5) sampleParameters and randomSearch (draws on MATLAB's mt19937ar stream)
const settings = await pw.sampleParameters({ window: { type: "categorical", values: [7, 11, 15, 21] }, components: { type: "integer", lower: 2, upper: 6 } }, { numCandidates: 5 });
const random = await pw.randomSearch((p) => pw.pipeline(pw.snv(), pw.savgol({ window: p.window, polyOrder: 2, derivative: 1 }), pw.pls({ components: p.components })), settings, cal, { numCandidates: 3, method: "venetian", folds: 5 });
print(`randomSearch: candidates ${random.candidateIndices.join(", ")} of 5, best ${JSON.stringify(random.bestParameters)}, RMSECV ${random.bestScore.toFixed(4)}`);
```

## Outliers and sample diagnostics

- T², Q and DModX of the test beers against their 95 % limits.
- The per-sample table: leverage, studentised residual, Cook's distance and archetype. README: T6 at 5.43.
- Cook's distance of the calibration beers.
- A score plot with the 95 % T² ellipse.

<!-- expect: T6 studentized 5\.43 \(README: 5\.43\) -->
<!-- expect: Cook's D > 0\.1: -->
<!-- expect: ellipse T² limit -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);

// 1) T², Q and DModX of the test beers against 95 % limits
const d = await fitted.diagnostics(test);
const L = d.limits;
print(`95% limits: T² ${L.t2.toFixed(2)}, Q ${L.q.toExponential(3)}, DModX ${L.dmodx.toFixed(3)}`);
print(`test beers beyond T² or Q: ${d.rows.filter((r) => r.beyond).map((r) => r.id).join(", ") || "none"}`);
print(`test beers beyond DModX: ${d.rows.filter((r) => r.dmodxRatio > 1).map((r) => r.id).join(", ") || "none"}`);

// 2) Per-sample table (leverage, studentized residual, T², Q, Cook's D, archetype); show non-inliers
const s = await fitted.sampleDiagnostics(beer);
const f = (v, k = 3) => (Number.isFinite(v) ? +v.toFixed(k) : "–");
table(s.rows.filter((r) => r.archetype !== "inlier").map((r) => ({ id: r.id, ref: f(r.reference, 2), pred: f(r.predicted, 2),
  lev: f(r.leverage), stud: f(r.studentizedResidual, 2), T2: f(r.t2, 2), Q: f(r.q, 5), cook: f(r.cooksDistance), archetype: r.archetype })));
const t6 = s.rows.find((r) => r.id === "T6");
print(`T6 studentized ${f(t6.studentizedResidual, 2)} (README: 5.43), ${t6.archetype}; limits: Cook 4/N = ${f(s.limits.cooksDistance)}, |studentized| ${s.limits.studentized}`);

// 3) Cook's distance of calibration beers above 4/N, and the studentized-residual limit
const cook = await fitted.cooksDistance(cal);
print(`Cook's D > ${f(cook.threshold)}: ${cook.rows.filter((r) => r.cooksDistance > cook.threshold).map((r) => `${r.id} ${f(r.cooksDistance)}`).join(", ") || "none"}`);
const st = await fitted.studentizedResiduals(cal, { dataset: test });
// One-sided (as PATworks): only values ABOVE the limit count, so T1/T2 (about −13) are not flagged here
print(`studentized limit ${f(st.criticalValue, 2)} (95th pct of calibration); test above it: ${st.rows.filter((r) => r.beyond).map((r) => r.id).join(", ") || "none"}`);

// 4) Score plot: t1 vs t2 with the 95 % T² ellipse; test beers outside it are named
const path = await fitted.latentDiagnostics(undefined, { test });
const e = await pw.scoreEllipse(path.calibration.scores, { components: [1, 2], points: path.test.scores });
print(`ellipse T² limit ${f(e.limit, 2)}; test beers outside: ${test.ids.filter((_, i) => e.outside[i]).join(", ") || "none"}`);
const pts = [...path.calibration.scores, ...path.test.scores];
plot.scatter({ x: [...pts.map((t) => t[0]), ...e.curve.map((c) => c[0])], y: [...pts.map((t) => t[1]), ...e.curve.map((c) => c[1])],
  labels: [...cal.ids, ...test.ids, ...e.curve.map(() => "")], xLabel: "t1", yLabel: "t2", title: "PLS scores with 95 % T² ellipse" });
```

## Classification: PLS-DA

Beer has no classes, so the script labels extract as low/medium/high. It then:
- cross-validates SNV + PLS-DA over 1–6 components;
- picks the count with the best balanced accuracy;
- scores the test beers with accuracy, balanced accuracy, MCC, the confusion matrix and the per-class report.

<!-- expect: Test: accuracy 0\.700, balanced accuracy 0\.667, MCC 0\.599 -->

```js
const pw = await import("./patworks.js"); await pw.load();
// Beer has no classes: label each sample low / medium / high by its extract (README example)
const beer = pw.datasets.withClasses(await pw.datasets.load("beer"),
  (row) => (row.reference < 10.6 ? "low" : row.reference < 11.5 ? "medium" : "high"), { name: "extract class" });
const cal = beer.role("calibration").window(1100, 1328);
const test = beer.role("test").window(1100, 1328);

// Cross-validate SNV + PLS-DA with 1..6 components (venetian blinds, 5 folds)
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.plsda({ components: 6 })), cal, { method: "venetian", folds: 5 });
const k = cv.bestComponents;
table(Object.keys(cv.curve.accuracy).map((i) => ({ components: +i + 1,
  accuracy: cv.curve.accuracy[i].toFixed(3), balancedAcc: cv.curve.balancedAccuracy[i].toFixed(3), mcc: cv.curve.mcc[i].toFixed(3) })));
print(`CV picks ${k} component${k === 1 ? "" : "s"} (best CV balanced accuracy)`);

// Fit on calibration with that count, predict the 20 test beers and score them
const fitted = await pw.pipeline(pw.snv(), pw.plsda({ components: k })).fit(cal);
const s = await pw.evaluate(test, await fitted.predict(test));
print(`Test: accuracy ${s.accuracy.toFixed(3)}, balanced accuracy ${s.balancedAccuracy.toFixed(3)}, MCC ${s.mcc.toFixed(3)}`);

// Confusion matrix: true class in rows, predicted in columns
table(s.confusion.map((r, i) => ({ true: s.classes[i], ...Object.fromEntries(s.classes.map((c, j) => ["pred " + c, r[j]])) })));

// Classification report: per-class sensitivity, specificity, precision, F1, MCC
table(s.report.perClass.map((c) => ({ class: c.class, support: c.support, sens: c.sensitivity.toFixed(2),
  spec: c.specificity.toFixed(2), prec: c.precision.toFixed(2), f1: c.f1.toFixed(2), mcc: c.mcc.toFixed(2) })));
```

## Classification: SIMCA, KNN, discriminant analysis

The same low/medium/high extract classes as above. The script:
- fits SIMCA (one 2-PC model per class) and shows, for every test beer, the classes that accept it: SIMCA may assign a beer to no class or to several, and then its strict label is empty (null), which counts as wrong;
- compares k-NN, LDA and QDA by 5-fold cross-validation (SNV and the model refitted in every fold) and on the test beers;
- predicts the extract itself by k-NN regression.

<!-- expect: SIMCA: 16 of 20 test beers not assigned, accuracy 0\.200 -->
<!-- expect: k-NN CV accuracy 0\.750 \(expect 0\.750\) -->
<!-- expect: k-NN regression RMSEP 0\.4931 \(expect 0\.4931\) -->

```js
const pw = await import("./patworks.js"); await pw.load();
// Beer has no classes: label each sample low / medium / high by its extract (README example)
const beer = pw.datasets.withClasses(await pw.datasets.load("beer"),
  (row) => (row.reference < 10.6 ? "low" : row.reference < 11.5 ? "medium" : "high"), { name: "extract class" });
const cal = beer.role("calibration").window(1100, 1328);
const test = beer.role("test").window(1100, 1328);

// 1) SIMCA: one PCA per class; a beer may fit one class, several or none (label null)
const simca = await pw.pipeline(pw.snv(), pw.simca({ components: 2 })).fit(cal);
const p = await simca.predict(test);
const s = await pw.evaluate(test, p);
print(`SIMCA: ${s.notAssigned} of ${test.rows} test beers not assigned, accuracy ${s.accuracy.toFixed(3)}`);
table(p.ids.map((id, i) => ({ id, true: test.classes[i], label: p.labels[i] ?? "–", nearest: p.nearest[i],
  accepted: p.classes.filter((c, k) => p.membership[i][k]).join(" ") || "none" })));
table(s.membershipReport.perClass.map((c) => ({ class: c.class, support: c.support, accepted: c.assigned, sens: c.sensitivity.toFixed(2), spec: c.specificity.toFixed(2) })));

// 2) k-NN and discriminant analysis: 5-fold CV (refitted in every fold) and the test beers
const models = { "k-NN, 3 neighbours": pw.knn({ neighbors: 3 }), "LDA (shrunk)": pw.discriminantAnalysis(),
  "QDA, regularization 0.1": pw.discriminantAnalysis({ type: "quadratic", regularization: 0.1 }) };
const rows = [];
for (const [name, model] of Object.entries(models)) {
  const template = pw.pipeline(pw.snv(), model);
  const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
  const fitted = await template.fit(cal);
  const e = await pw.evaluate(test, await fitted.predict(test));
  rows.push({ model: name, cvAccuracy: cv.score.toFixed(3), testAccuracy: e.accuracy.toFixed(3), testMcc: e.mcc.toFixed(3) });
  fitted.dispose();
}
table(rows);
print(`k-NN CV accuracy ${rows[0].cvAccuracy} (expect 0.750)`);

// 3) k-NN regression of the extract itself
const reg = await pw.pipeline(pw.snv(), pw.knnRegression({ neighbors: 3 })).fit(cal);
const r = await pw.evaluate(test, await reg.predict(test));
print(`k-NN regression RMSEP ${r.rmse.toFixed(4)} (expect 0.4931)`);
```

## Calibration transfer: DS, PDS, SST

The script builds the README's simulated second instrument: shift, blur, gain and offset. It transfers the primary SNV + 4-LV PLS model with 10 standards and prints RMSEP for the primary, for the secondary untransferred, and after each method. It matches the README table. SST beating the primary is chance on 20 test beers.

<!-- expect: primary: 0\.7922 -->
<!-- expect: secondary, no transfer: 4\.7086 -->
<!-- expect: DS \(background corr\.\): 0\.7474 -->
<!-- expect: PDS \(W=7, 2 LV\): 0\.7485 -->
<!-- expect: SST \(4 comp\.\): 0\.3964 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// Simulate a 2nd instrument (README): 1.5 nm shift, Gaussian blur SD 1.2 channels,
// gain 0.97->1.03 along the axis, +0.02 offset
const ax = Array.from(cal.axis), p = ax.length;
const kern = Array.from({ length: 13 }, (_, k) => Math.exp(-((k - 6) ** 2) / (2 * 1.2 ** 2)));
const ksum = kern.reduce((a, b) => a + b);
const second = (d) => {
  const s = pw.interpolateAxis({ X: d.X, rows: d.rows, cols: p, axis: ax },
    { commonXAxis: ax.map((a) => a - 1.5), method: "linear", left: null, right: null });
  const blur = Array.from({ length: d.rows }, (_, i) => ax.map((_, j) =>
    kern.reduce((v, w, k) => v + (w / ksum) * s.X[i * p + Math.min(p - 1, Math.max(0, j + k - 6))], 0)));
  const gain = ax.map((a) => 0.97 + (0.06 * (a - ax[0])) / (ax[p - 1] - ax[0]));
  // reference helpers put the simulated values back into a dataset with ids and y
  const delta = blur.map((r, i) => r.map((v, j) => v - d.X[i * p + j]));
  return pw.addOffset(pw.scaleByFactor(pw.addOffset(d, delta), gain), 0.02);
};
const cal2 = second(cal), test2 = second(test);

// Primary model: SNV + 4-LV PLS; ten calibration beers (C1, C5, ..., C37) as transfer standards
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const ids = Array.from({ length: 10 }, (_, k) => `C${4 * k + 1}`);
const std = { primary: cal.select(ids), secondary: cal2.select(ids) };
const rmsep = async (d) => (await pw.evaluate(test, await model.predict(d))).rmse;

// Expected (README): 0.7922 / 4.7086 / 0.7474 / 0.7485 / 0.3964 % Plato
const rows = [{ measuredOn: "primary", rmsep: await rmsep(test) },
  { measuredOn: "secondary, no transfer", rmsep: await rmsep(test2) }];
for (const [name, method] of [
  ["DS (background corr.)", pw.directStandardization({ backgroundCorrection: true })],
  ["PDS (W=7, 2 LV)", pw.piecewiseDirectStandardization({ windowLength: 7, numComponents: 2 })],
  ["SST (4 comp.)", pw.spectralSpaceTransform({ numComponents: 4 })],
]) {
  const t = await method.fit(std);
  rows.push({ measuredOn: "secondary + " + name, rmsep: await rmsep(await t.transform(test2)) });
}
print(rows.map((r) => `${r.measuredOn}: ${r.rmsep.toFixed(4)} % Plato`).join("\n"));
```

## Mixture analysis: CLS, PACLS, MCR

Three parts. One-analyte PACLS on beer: the extract's spectrum estimated from the reference values plus 0-8 shapes from the calibration residuals, cross-validated (5 venetian folds, refitted per fold) and tested; with 4 or more shapes it comes near the SNV + 4-LV PLS (test RMSEP 0.7922), with none it is one-component CLS. MCR-ALS of the calibration spectra with three nonnegative components from PATworks' first random start (MATLAB's stream, seed 0). Calibration-free fractions (IOT) of synthetic blends measured at 1.2 times the library's pathlength: closure alone is biased, `estimateScale` recovers the fractions and the factor.

<!-- expect: 0 residual shapes: RMSECV 2\.5025, test RMSEP 2\.5058 -->
<!-- expect: 4 residual shapes: RMSECV 1\.3434, test RMSEP 0\.7561 -->
<!-- expect: MCR: lack of fit 0\.580 %, 200 iterations \(maximum-iterations\) -->
<!-- expect: IOT: max \|fraction error\| 1\.2e-1 -->
<!-- expect: IOT \+ estimateScale: max \|fraction error\| [0-9.]+e-1[4-7], scale 1\.200 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// 1) One-analyte PACLS: the extract's spectrum from the reference values (K = c \ X) plus
// the leading residual shapes, which model what else varies. 5-fold venetian RMSECV, test RMSEP.
const rows = [];
for (const r of [0, 2, 4, 6, 8]) {
  const tpl = pw.pipeline(pw.snv(), pw.pacls({ numResidualComponents: r }));
  const cv = await pw.crossValidate(tpl, cal, { method: "venetian", folds: 5 });
  const fitted = await tpl.fit(cal);
  const ev = await pw.evaluate(test, await fitted.predict(test));
  rows.push(`${r} residual shapes: RMSECV ${cv.rmse.toFixed(4)}, test RMSEP ${ev.rmse.toFixed(4)}`);
  fitted.dispose();
}
print(rows.join("\n"));

// 2) MCR-ALS on the calibration spectra: three nonnegative components, PATworks' first random start
const run = await pw.mcr(cal, { numComponents: 3 });
print(`MCR: lack of fit ${run.lackOfFit.toFixed(3)} %, ${run.numIterations} iterations (${run.terminationReason}), objective ${run.objectiveHistory[0].toExponential(3)} -> ${run.objectiveHistory[run.objectiveHistory.length - 1].toExponential(3)}`);

// 3) Calibration-free fractions (IOT): three Gaussian "pure spectra" on beer's axis, closed blends
// measured at 1.2 times the library's pathlength. Closure alone is biased; estimateScale removes it.
const ax = Array.from(cal.axis);
const band = (mu, w) => ax.map((x) => Math.exp(-0.5 * ((x - mu) / w) ** 2));
const S = [band(900, 60), band(1200, 80), band(1600, 120)];
const truth = [[0.2, 0.5, 0.3], [0.6, 0.1, 0.3], [0.1, 0.1, 0.8]];
const blends = truth.map((c) => ax.map((_, j) => 1.2 * (c[0] * S[0][j] + c[1] * S[1][j] + c[2] * S[2][j])));
const err = (m) => Math.max(...m.X.map((v, k) => Math.abs(v - truth.flat()[k])));
for (const estimateScale of [false, true]) {
  const iot = await pw.fitCLS(S, null, { algorithm: "iot", pureSpectra: S, estimateScale });
  const out = await iot.predict(blends);
  print(`IOT${estimateScale ? " + estimateScale" : ""}: max |fraction error| ${err(out.concentrations).toExponential(1)}${out.scale ? `, scale ${(out.scale[0]).toFixed(3)}` : ""}`);
  iot.dispose();
}
run.dispose();
```

## Process monitoring: control chart and moving-block SD

- An EWMA/CUSUM residual chart, referenced on the cross-validated residuals and fed the test residuals followed by a simulated +1.5 % Plato drift starting at check 21. Both charts alarm shortly after it.
- A moving-block SD end-point on a simulated blend that converges; the end point is scan 21.

The batch monitor, Kalman filter and alignment are in README "Process monitoring".

<!-- expect: RMSECV 1\.1864142820 \(expect 1\.1864142820\), RMSEP 0\.7921665930 -->
<!-- expect: first EWMA alarm at check 2[1-9] -->
<!-- expect: blend end point: scan 21 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// 1) Residual control chart. Reference = cross-validated residuals of SNV + PLS(4) on C1–C40
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false }));
const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
const pred = await (await template.fit(cal)).predict(test);
print(`RMSECV ${cv.rmse.toFixed(10)} (expect 1.1864142820), RMSEP ${(await pw.evaluate(test, pred)).rmse.toFixed(10)} (expect 0.7921665930)`);
const ref = Array.from(cv.predictions.values, (p, i) => p - cal.y[i]);
const chart = pw.residualControlChart({ lambda: 0.2 }).fit(ref, { target: 0 });

// New checks: T1–T20 as measured, then T1–T20 again with a simulated +1.5 % Plato drift
const res = Array.from(pred.values, (p, i) => p - test.y[i]);
const out = chart.update([...res, ...res.map((r) => r + 1.5)]);
const ewmaAt = out.ewmaAlarm.findIndex((a) => a[0]) + 1, cusumAt = out.cusumAlarm.findIndex((a) => a[0]) + 1;
print(`reference SD ${chart.referenceScale[0].toFixed(4)}; first EWMA alarm at check ${ewmaAt}, first CUSUM alarm at check ${cusumAt} (drift starts at check 21; 0 = none)`);
plot.line({ x: out.row.map((r) => r + 1), ys: [out.ewma, out.upperLimit, out.lowerLimit].map((g) => g.map((v) => v[0])),
  names: ["EWMA", "UCL", "LCL"], xLabel: "check", yLabel: "residual, % Plato", title: "EWMA of prediction residuals" });

// 2) Moving-block SD: a simulated blend whose scans converge on the mean beer spectrum
const n = cal.rows, p = cal.X.length / n, mean = new Float64Array(p);
for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) mean[j] += cal.X[i * p + j] / n;
const X = new Float64Array(n * p);
for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) X[i * p + j] = mean[j] + (cal.X[i * p + j] - mean[j]) * Math.exp(-i / 6);
const mb = await pw.movingBlockSD({ X, rows: n, cols: p }, { blockSize: 5, threshold: 0.002, consecutive: 3 });
table(mb.blocks.filter((b, k) => k % 4 === 0).map((b) => ({ scans: `${b.first + 1}–${b.last + 1}`, meanSD: b.value.toExponential(3), below: b.below })));
print(mb.endPoint ? `blend end point: scan ${mb.endPoint.scan + 1} (block ${mb.endPoint.block + 1})` : "no end point");
```

<!-- wave 7: adaptation group -->

## Registration, TOP and CCA transfer, kernel test, variogram and a run replay

- Spectral registration recovers known shifts of the mean beer spectrum (to about 0.04 nm: the shifted spectrum is read by linear interpolation on beer's 2 nm grid).
- A second instrument (gain 1.04, offset 0.03, a 1.2 nm drift) and ten standards: CCA maps its spectra for the primary PLS model; TOP removes the instrument directions from both, with the model refitted on projected calibration spectra.
- The kernel two-sample test finds calibration and test beers one population, and the two instruments two.
- The variogram of PATworks' help example: a 24-step cycle returns at lag 24.
- `replayReferenceRun` on PATworks' help example: one band whose concentration rises 0.1 per hour and four assays reading 5 % high; the fourth result is out at 5 h, so the refitted calibration applies from the scan at 5.5 h. The score is the change since the reference (first) scan, so the refit is slope 1.05, intercept 1.05 (= 1.05 × the starting concentration 1).

LSS, piecewise registration, DOP, the net analyte signal and metadata functions are in README "Adaptation, registration, variogram, kernel test and NAS".

<!-- expect: registration shifts -1\.54, 0\.66, 2\.18 nm -->
<!-- expect: secondary, no transfer: 13\.3623 -->
<!-- expect: secondary \+ CCA \(5 PCs\): 1\.0079 -->
<!-- expect: secondary \+ TOP \(3 directions\): 0\.7910 -->
<!-- expect: calibration vs test p = 0\.9[0-9]+; primary vs secondary p = 0\.001 -->
<!-- expect: variogram: minimum at lag 24 -->
<!-- expect: replay: version 1 from 5\.5 h, slope 1\.0500, intercept 1\.0500; prediction at 10 h 2\.1000 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const ax = Array.from(cal.axis), p = ax.length;

// 1) Registration: the mean calibration beer read 1.5 nm low, 0.7 and 2.2 nm high
const mean = Float64Array.from(ax, (_, j) => { let s = 0; for (let i = 0; i < cal.rows; i++) s += cal.X[i * p + j]; return s / cal.rows; });
const truth = [-1.5, 0.7, 2.2];
const moved = truth.map((d) => Array.from(pw.interpolateAxis({ X: mean, rows: 1, cols: p, axis: ax },
  { commonXAxis: ax.map((a) => a - d), method: "cubic", left: null, right: null }).X));
const drifted = new pw.Dataset({ ...cal.take([0, 1, 2]), X: Float64Array.from(moved.flat()) });
const reg = await pw.spectralRegistration({ maxShift: 3 }).fit(cal);
const r = await reg.register(drifted);
print(`registration shifts ${r.shifts.map((s) => s.toFixed(2)).join(", ")} nm (true ${truth.join(", ")}; read by linear interpolation on a 2 nm grid), output ${r.outputAxis.length} of ${p} wavelengths`);

// 2) A second instrument: gain 1.04, offset 0.03 and a 1.2 nm drift; ten standards
const second = (d) => pw.addOffset(pw.scaleByFactor(new pw.Dataset({ ...d,
  X: pw.interpolateAxis(d, { commonXAxis: ax.map((a) => a + 1.2), method: "cubic", left: null, right: null }).X }), 1.04), 0.03);
const cal2 = second(cal), test2 = second(test);
const ids = Array.from({ length: 10 }, (_, k) => `C${4 * k + 1}`);
const std = { primary: cal.select(ids), secondary: cal2.select(ids) };
const rmsep = async (model, d) => (await pw.evaluate(test, await model.predict(d))).rmse;
const primary = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
const cca = await pw.canonicalCorrelationTransfer({ numComponents: 5 }).fit(std);
// TOP removes the instrument directions from both instruments: refit the model on projected spectra
const top = await pw.transferOrthogonalProjection({ basis: "differences", numComponents: 3 }).fit(std);
const topModel = await pw.pipeline(pw.pls({ components: 4 })).fit(await top.transform(cal));
const rows = [
  ["primary", await rmsep(primary, test)],
  ["secondary, no transfer", await rmsep(primary, test2)],
  ["secondary + CCA (5 PCs)", await rmsep(primary, await cca.transform(test2))],
  ["secondary + TOP (3 directions)", await top.withModel(topModel).predict(test2).then((p) => pw.evaluate(test, p)).then((e) => e.rmse)],
];
print(rows.map(([name, v]) => `${name}: ${v.toFixed(4)} % Plato`).join("\n"));

// 3) One population? Calibration vs test beers, and test beers on the two instruments (MMD², 999 permutations)
const same = await pw.kernelTwoSampleTest(cal, test, { numPermutations: 999 });
const other = await pw.kernelTwoSampleTest(test, test2, { numPermutations: 999 });
print(`kernel test: calibration vs test p = ${same.pValue.toFixed(3)}; primary vs secondary p = ${other.pValue.toFixed(3)}`);

// 4) Variogram of a process series with a 24-step cycle (PATworks' help example)
const content = Array.from({ length: 120 }, (_, k) => 5 + 0.3 * Math.sin((2 * Math.PI * (k + 1)) / 24) + 0.05 * Math.cos(1.7 * (k + 1)));
const v = await pw.variogram(content);
const window = v.V.slice(12, 36);
print(`variogram: minimum at lag ${13 + window.indexOf(Math.min(...window))}, RSD of one increment every 6 steps ${(100 * Math.sqrt(v.systematic[5])).toFixed(2)} %`);
plot.line({ x: v.lag, ys: [v.V, v.systematic], names: ["V(j)", "systematic sampling"], xLabel: "lag", yLabel: "relative variance", title: "Process variogram" });

// 5) Replay a run (PATworks' help example): which calibration applied at each scan?
const xs = Array.from({ length: 30 }, (_, j) => j / 29), band = xs.map((x) => Math.exp(-(((x - 0.5) / 0.1) ** 2)));
const hours = Array.from({ length: 21 }, (_, k) => k / 2);
const intensity = hours.map((t) => band.map((b) => 10 ** (-(1 + 0.1 * t) * b)));
const scans = hours.map((t, k) => ({ scanId: `scan-${k + 1}`, scanTime: t }));
const assays = [1, 2, 3, 4].map((k) => ({ assayId: `a${k}`, analyte: "A", sampleTime: k, availableTime: k + 1, value: 1.05 * (1 + 0.1 * k), role: "calibration" }));
const replay = await pw.replayReferenceRun(intensity, scans, [band], [{ analyte: "A", component: 0, slope: 1, intercept: 0 }], assays);
const v1 = replay.calibrations[1];
print(`replay: version 1 from ${v1.firstScanTime} h, slope ${v1.slope.toFixed(4)}, intercept ${v1.intercept.toFixed(4)}; prediction at 10 h ${replay.predictions.at(-1).prediction.toFixed(4)}`);
```
<!-- end of wave 7: adaptation group -->

## Readers: CSV, JCAMP-DX, tidy tables, MRSpectra

The script round-trips beer through CSV, which leaves the numbers identical and RMSEP 0.7921665930. It also:
- writes two JCAMP-DX files inline and joins them to a reference table;
- stacks them with beer rows;
- reads a tidy table and a tiny MRSpectra file built inline.

SPC and OPUS are binary: attach them with *Attach files…* and pass `files["name"]` as `bytes` (last lines of the script).

<!-- expect: identical: true -->
<!-- expect: RMSEP after round trip: 0\.79216659 -->
<!-- expect: JCAMP: ids T1,T2 -->
<!-- expect: MRSpectra: ids run1\.mrspectra#1 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const ax = Array.from(beer.axis);
const one = (id) => beer.select([id]);   // one beer: .X is its spectrum, .y[0] its reference

// 1. CSV round trip: toCSV -> fromCSV gives the same numbers, so the same model
const back = pw.datasets.fromCSV(pw.datasets.toCSV(beer));
print(`CSV: ${back.rows} x ${back.cols}, identical: ${back.X.every((v, i) => v === beer.X[i])}`);
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(back.role("calibration"));
const test = back.role("test");
print(`RMSEP after round trip: ${(await pw.evaluate(test, await model.predict(test))).rmse}`); // expect 0.7921665930

// 2. JCAMP-DX written inline (beers T1, T2 as two files), plus a reference table
const jdx = (id, s = one(id).X) => `##TITLE=${id}\n##JCAMP-DX=4.24\n##DATA TYPE=NEAR INFRARED SPECTRUM\n##XUNITS=NANOMETERS\n` +
  `##YUNITS=ABSORBANCE\n##NPOINTS=${ax.length}\n##XYPOINTS=(XY..XY)\n` + ax.map((x, j) => `${x}, ${s[j]}`).join("\n") + "\n##END=";
const ir = pw.datasets.fromJCAMP(["T1", "T2"].map((id) => ({ name: `${id}.jdx`, text: jdx(id) })));
const refs = "sample,role,Original extract (% Plato)\n" + ["T1", "T2", "T9"].map((id) => `${id},test,${one(id).y[0]}`).join("\n");
const jd = pw.datasets.withReferences(ir, refs, { name: "refs.csv" });
print(`JCAMP: ids ${jd.ids}, axis ${jd.axisName} (${jd.axisUnit}), y ${Array.from(jd.y)}, ignored rows: ${jd.source.references.ignored}`);

// 3. stack JCAMP rows onto beer test rows (same axis), then predict all
const all = pw.datasets.stack([beer.select(["T3", "T4"]), jd], { name: "mixed" });
const p = await model.predict(all), q = await model.predict(beer.select(all.ids));
table(all.ids.map((id, i) => ({ id, predicted: p.values[i], sameAsBeer: p.values[i] === q.values[i] })));

// 4. Tidy table (readTable): spectrum columns by number, SampleID, extra columns kept
const tidy = `SampleID,Batch,Day,Extract,${ax.slice(0, 20)}\n` + ["C1", "C2", "C3"].map((id, i) =>
  `${id},lot${i % 2 + 1},${i + 1},${one(id).y[0]},${one(id).X.slice(0, 20)}`).join("\n");
const tb = pw.datasets.fromTable(tidy, { response: "Extract", responseUnit: "% Plato", axisName: "Wavelength", axisUnit: "nm" });
print(`fromTable: ${tb.rows} x ${tb.cols}, C2 samples: ${JSON.stringify(tb.source.spectra[tb.sourceRows[1]].samples)}`);

// 5. MRSpectra: float32 bytes + JSON sidecar, built inline (2 repetitions x 4 points)
const mr = pw.datasets.fromMRSpectra({ name: "run1.mrspectra", bytes: new Uint8Array(Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8]).buffer),
  json: JSON.stringify({ spectraDimensions: { Shape: [2, 4], Labels: ["Repetition", "Raman shift"], Units: ["", "cm^-1"], AxesCoords: [[], [100, 200, 300, 400]] } }) });
print(`MRSpectra: ids ${mr.ids}, axis ${Array.from(mr.axis)} ${mr.axisUnit}`);
// SPC / OPUS are binary: Attach files…, then e.g.
//   pw.datasets.fromSPC({ name: "run1.spc", bytes: files["run1.spc"] })
//   pw.datasets.fromOPUS({ name: "s1.0", bytes: files["s1.0"] }, { block: "a" })
```

## Information about the samples: temperature, operator, time

A small file of beer spectra with three more columns, written in the script and read with `{ samples: true }`. Each column gets its type (number, text or time), the unit comes from its header, and every row keeps its entries when rows are chosen, stacked or preprocessed. The model does not change: the same calibration rows give the same prediction with and without the columns.

<!-- expect: columns: Temperature \(°C\) \(number\), Operator \(text\), Measured \(time\) -->
<!-- expect: T3: 23 °C, Bo, 2026-01-31 09:45 -->
<!-- expect: after stack, SNV and select, T3 is still at 23 °C -->
<!-- expect: same predictions with and without the columns: true -->
<!-- expect: RMSECV, one operator left out at a time: 0\.[0-9]{4} \(007, Ann, Bo\) -->
<!-- expect: split 1: trained up to 2026-01-31 [0-9:]+, tested from 2026-01-31 [0-9:]+ -->
<!-- expect: Lot holds labels, and "1\.9" and "1\.10" do not stand alike -->
<!-- expect: tested after the earlier lots: 1\.9 and 1\.10, then 1\.11 and 1\.12 -->
<!-- expect: AMBIGUOUS_RESPONSE -->
<!-- expect: references: Protein; kept: Operator -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = (await pw.datasets.load("beer")).window(1100, 1300);

// 1. A file as an instrument PC writes it: other columns beside the reference values
const plain = pw.datasets.toCSV(beer).trim().split("\n");
const operators = ["Ann", "Bo", "007"];
const text = plain.map((line, i) => {
  const [id, role, ...rest] = line.split(",");
  const time = `2026-01-31 ${String(9 + Math.floor((i % 40) / 4)).padStart(2, "0")}:${["00", "15", "30", "45"][i % 4]}`;
  return [id, role, ...(i ? [i % 7 ? 20 + (i % 10) + (i % 2 ? 0 : 1.5) : "", operators[i % 3], time] : ["Temperature (°C)", "Operator", "Measured"]), ...rest].join(",");
}).join("\n");
const data = pw.datasets.fromCSV(text, { response: "Original extract", axisUnit: "nm", samples: true });
print(`columns: ${data.samples.columns.map((c) => `${c.name} (${c.type})`).join(", ")}`);
table(data.ids.slice(0, 5).map((id, i) => ({ id, ...data.samples.row(i), Measured: data.column("Measured").text(i) })));
const at = (d, id, name) => d.column(name).text(d.ids.indexOf(id));
print(`T3: ${at(data, "T3", "Temperature")} °C, ${at(data, "T3", "Operator")}, ${at(data, "T3", "Measured")}`);

// 2. The entries follow their rows
const cal = data.role("calibration"), test = data.role("test");
const moved = pw.preprocess(pw.datasets.stack([test, cal]), [pw.snv()]).select(["C5", "T3"]);
print(`after stack, SNV and select, T3 is still at ${at(moved, "T3", "Temperature")} °C`);

// 3. The numbers do not change
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
const [a, b] = [await (await template.fit(cal)).predict(test), await (await template.fit(beer.role("calibration"))).predict(beer.role("test"))];
print(`same predictions with and without the columns: ${a.values.every((v, i) => v === b.values[i])}`);

// 4. Leave one operator out at a time, and train on the past only: name the column
const byOperator = await pw.crossValidate(template, cal.withGroups("Operator"), { method: "groups" });
print(`RMSECV, one operator left out at a time: ${byOperator.rmse.toFixed(4)} (${cal.withGroups("Operator").groupNames().join(", ")})`);
const inTime = await pw.makeSplits(cal, { method: "time", numFolds: 3, orderBy: "Measured" });
const when = (rows) => Array.from(rows, (i) => cal.column("Measured").text(i)).sort();
const { trainIndices, testIndices } = inTime.splits[0];
print(`split 1: trained up to ${when(trainIndices).at(-1)}, tested from ${when(testIndices)[0]}`);
const forward = await pw.crossValidate(template, cal, { splits: inTime });
print(`RMSECV, later samples from earlier ones: ${forward.rmse.toFixed(4)}`);

// 5. Lots: 1.10 comes after 1.9 as a label and before it as a number, so say which
const lots = cal.withSamples([{ name: "Lot", values: cal.ids.map((_, i) => `1.${1 + (i * 7) % 12}`) }]).withGroups("Lot");
const byLot = (orderAs) => pw.makeSplits(lots, { method: "group-time", groups: true, orderBy: "Lot", orderAs, numFolds: 2, initialTrainSize: 8, testSize: 2 });
await byLot().catch((error) => print(error.message));
const { splits } = await byLot("label");
const lotsOf = (rows) => [...new Set(Array.from(rows, (i) => lots.groups[i]))].join(" and ");
print(`tested after the earlier lots: ${splits.map(({ testIndices }) => lotsOf(testIndices)).join(", then ")}`);

// 6. Out again as a CSV file with the columns
const out = pw.datasets.toCSV(moved, { samples: true });
print(out.split("\n")[0].split(",").slice(0, 7).join(","));

// 7. A file with two reference columns: say which one, and which of the others to keep (as the page's list of columns does)
const two = out.split("\n").filter(Boolean).map((line, i) => `${line},${i ? (i * 7) % 5 : "Protein (%)"}`).join("\n");
await Promise.resolve().then(() => pw.datasets.fromCSV(two)).catch((error) => print(error.code));
const chosen = pw.datasets.fromCSV(two, { response: "Protein (%)", samples: ["Operator"], ignore: ["Original extract (% Plato)"] });
print(`references: ${chosen.responseName}; kept: ${chosen.samples.columns.map(({ name }) => name).join(", ")}`);
```

## Repeat scans: average them, add a table, leave some out

Beer again, each calibration sample scanned three times in one file (the scans are made here, with a little noise; the file repeats the id). `{ repeatedIds: "number" }` numbers the scans and keeps the id as the column `SampleID`. The scans of a sample are held out together, one bad scan and a noisy range are left out by a plan with a reason, a second table is joined by its ids, and `average()` makes one spectrum per sample.

<!-- expect: ids: C1#1, C1#2, C1#3, C2#1 -->
<!-- expect: 120 scans of 40 samples -->
<!-- expect: kept: 119 scans, 81 channels -->
<!-- expect: the script of the plan gives the same: true -->
<!-- expect: averaged to 40 spectra; C2 from 2 scans, C3 from 3 -->
<!-- expect: lager samples: 20 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = (await pw.datasets.load("beer")).window(1100, 1300).role("calibration");

// 1. A file with three scans of each sample: the same id three times
const head = ["SampleID", ...beer.axis, "Extract"].join(",");
const lines = beer.ids.flatMap((id, i) => [1, 2, 3].map((scan) => [id, ...Array.from(beer.X.subarray(i * beer.cols, (i + 1) * beer.cols), (v, j) => (v + 2e-4 * Math.sin(7 * scan + 3 * i + j)).toFixed(6)), beer.y[i]].join(",")));
const data = pw.datasets.fromTable([head, ...lines].join("\n"), { response: "Extract", axisUnit: "nm", repeatedIds: "number" });
print(`ids: ${data.ids.slice(0, 4).join(", ")}`);
const grouped = data.withGroups("SampleID");
print(`${data.rows} scans of ${grouped.groupNames().length} samples`);

// 2. The scans of a sample stay on one side of every split
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
const cv = await pw.crossValidate(template, grouped, { method: "groups" });
print(`RMSECV, one sample left out at a time: ${cv.rmse.toFixed(4)}`);

// 3. What to leave out, with the reason, and the script that does the same
const plan = (await pw.curation()).excludeRange(1260, 1298).excludeSamples("C2#2", { reason: "air bubble" });
const clean = plan.apply(data);
print(`kept: ${clean.rows} scans, ${clean.cols} channels`);
const script = plan.generateCode("data", data);
print(script);
const again = new Function("pw", "data", `${script}\nreturn dataCurated;`)(pw, data);
print(`the script of the plan gives the same: ${again.ids.join() === clean.ids.join() && again.X.every((v, k) => v === clean.X[k])}`);

// 4. One spectrum per sample, and a second table joined by its ids
const mean = clean.average();
const scans = (id) => mean.column("NumReplicates").values[mean.ids.indexOf(id)];
print(`averaged to ${mean.rows} spectra; C2 from ${scans("C2")} scans, C3 from ${scans("C3")}`);
const kinds = "Sample;Kind;Bottled\n" + beer.ids.map((id, i) => `${id};${i % 2 ? "Ale" : "Lager"};2026-01-${String(1 + (i % 28)).padStart(2, "0")}`).join("\n");
const full = mean.join(kinds);
print(`lager samples: ${full.where("Kind", "Lager").rows}`);
const oldest = full.sortBy("Bottled").take([0, 1, 2]);
table(oldest.ids.map((id, i) => ({ id, ...oldest.samples.row(i), Bottled: oldest.column("Bottled").text(i) })));
```

## Readers: Excel workbooks and importSpectra

Beer as an Excel workbook built in the script (a tidy table: SampleID, a Role column, a date column in a date format, the reference values and 926 spectrum columns, deflated with the browser's `CompressionStream`), read back with `pw.datasets.fromXLSX` (PATworks' `readTable` of an `.xlsx` file): the spectra come back bit for bit, the dates as ISO text, and SNV + 4-LV PLS on the workbook's calibration rows gives the test RMSEP of beer itself. Then `pw.datasets.importSpectra` (PATworks' `importSpectra`) on the same workbook (a tidy table, no response: readTable's defaults), on a plain numeric CSV (`"text"`: column names kept, axis from the `XAxis` of `metadata`) and on a JCAMP-DX file with a missing value (the variable dropped, as PATworks' `MissingVariables` "exclude").

<!-- expect: fromXLSX: 60 x 926, X identical to beer: true, sheet Beer -->
<!-- expect: C1 samples: \{"Measured":"2024-03-01"\} -->
<!-- expect: SNV \+ PLS4 on the workbook: RMSEP 0\.7922 \(expect 0\.7922\) -->
<!-- expect: importSpectra workbook: method table, 60 rows, response none -->
<!-- expect: importSpectra text: method text, names a,b,c, axis 1100,1102,1104 -->
<!-- expect: importSpectra JCAMP: excluded \[2\], axis 1000,1001,1003 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");

// 1) Build an .xlsx workbook: four XML parts in a zip (deflate via CompressionStream, CRC-32 by hand).
const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const str = (t) => `<c t="inlineStr"><is><t>${esc(t)}</t></is></c>`, num = (v, s = "") => `<c${s}><v>${v}</v></c>`;
const head = `<row>${str("SampleID")}${str("Role")}${str("Measured")}${str("Extract")}${Array.from(beer.axis, (x) => num(x)).join("")}</row>`;
const body = beer.ids.map((id, i) => `<row>${str(id)}${str(beer.roles[i])}${num(45352 + (i % 3), ' s="1"')}${num(beer.y[i])}` +
  Array.from(beer.X.subarray(i * beer.cols, (i + 1) * beer.cols), (v) => num(v)).join("") + "</row>").join("");
const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (r) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r}</Relationships>`;
const parts = [
  ["_rels/.rels", rels(`<Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/>`)],
  ["xl/workbook.xml", `<workbook ${ns} xmlns:r="${rel}"><sheets><sheet name="Beer" sheetId="1" r:id="rId1"/></sheets></workbook>`],
  ["xl/_rels/workbook.xml.rels", rels(`<Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/>`)],
  ["xl/styles.xml", `<styleSheet ${ns}><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`],
  ["xl/worksheets/sheet1.xml", `<worksheet ${ns}><sheetData>${head}${body}</sheetData></worksheet>`],
];
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const deflate = async (b) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
const chunks = [], central = []; let offset = 0;
for (const [name, text] of parts) {
  const data = new TextEncoder().encode(text), packed = await deflate(data), nm = new TextEncoder().encode(name);
  const local = new DataView(new ArrayBuffer(30)), entry = new DataView(new ArrayBuffer(46));
  [[local, 0x04034b50, 14, 18, 22, 26], [entry, 0x02014b50, 16, 20, 24, 28]].forEach(([v, sig, crc, cs, us, nl]) => {
    v.setUint32(0, sig, true); v.setUint16(sig === 0x04034b50 ? 8 : 10, 8, true);
    v.setUint32(crc, crc32(data), true); v.setUint32(cs, packed.length, true); v.setUint32(us, data.length, true); v.setUint16(nl, nm.length, true);
  });
  entry.setUint32(42, offset, true);
  chunks.push(new Uint8Array(local.buffer), nm, packed); central.push(new Uint8Array(entry.buffer), nm);
  offset += 30 + nm.length + packed.length;
}
const dirBytes = central.reduce((n, c) => n + c.length, 0), end = new DataView(new ArrayBuffer(22));
end.setUint32(0, 0x06054b50, true); end.setUint16(8, parts.length, true); end.setUint16(10, parts.length, true); end.setUint32(12, dirBytes, true); end.setUint32(16, offset, true);
const xlsx = new Uint8Array(await new Blob([...chunks, ...central, new Uint8Array(end.buffer)]).arrayBuffer());

// 2) fromXLSX: PATworks' readTable of the workbook, roles from the Role column.
const wb = await pw.datasets.fromXLSX({ name: "beer.xlsx", bytes: xlsx }, { response: "Extract", role: "Role", metadata: ["Measured"], axisName: "Wavelength", axisUnit: "nm" });
print(`fromXLSX: ${wb.rows} x ${wb.cols}, X identical to beer: ${wb.X.every((v, k) => Object.is(v, beer.X[k]))}, sheet ${wb.source.workbook.sheet}`);
print(`C1 samples: ${JSON.stringify(wb.source.spectra[wb.sourceRows[0]].samples)}`);
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(wb.role("calibration"));
const ev = await pw.evaluate(wb.role("test"), await model.predict(wb.role("test")));
print(`SNV + PLS4 on the workbook: RMSEP ${ev.rmse.toFixed(4)} (expect 0.7922)`);

// 3) importSpectra: one file of any format, the reader by the extension.
const a = await pw.datasets.importSpectra({ name: "beer.xlsx", bytes: xlsx });
print(`importSpectra workbook: method ${a.source.import.method}, ${a.rows} rows, response ${a.responseName || "none"}`);
const t = await pw.datasets.importSpectra({ name: "plain.csv", text: "a,b,c\n1,2,4\n8,16,32\n" }, { metadata: { XAxis: [1100, 1102, 1104] } });
print(`importSpectra text: method ${t.source.import.method}, names ${t.source.import.featureNames}, axis ${Array.from(t.axis)}`);
const jdx = "##TITLE=m1\n##JCAMP-DX=4.24\n##XUNITS=NANOMETERS\n##YUNITS=ABSORBANCE\n##NPOINTS=4\n##XYPOINTS=(XY..XY)\n1000, 0.1\n1001, 0.2\n1002, ?\n1003, 0.4\n##END=";
const j = await pw.datasets.importSpectra({ name: "m1.jdx", text: jdx });
print(`importSpectra JCAMP: excluded ${JSON.stringify(j.source.import.excludedVariables)}, axis ${Array.from(j.axis)}`);
```

## Baselines, smoothers, EISC, OPLEC and band features

The steps of the extras module's preprocessing section in front of a 4-LV PLS (SNIP, top-hat, I-ModPoly and spline baselines, wavelet, modified-sinc and LOWESS smoothing, SIMCA's derivative, EISC; also `pw.gaussianSmoother`, `pw.psplineSmoother` and `pw.oplec`), ranked by venetian RMSECV with test RMSEP; then one step fitted on its own with the baseline it removes (`details`, PATworks' `decompose`), and band areas and heights (`pw.spectralBandFeatures`) as the inputs of an MLR (the step fitted on its own, so its features can be looked at; as a step of the pipeline it is refitted in every fold, see *Different treatments side by side*). Widths are in nm, the unit of beer's axis. EISC learns its reference and constituent spectrum from the calibration rows and their reference values, so `crossValidate` refits it in every training fold. None of these steps is in the page's *Preprocessing* card yet.

<!-- expect: SNV RMSEP 0\.7922 \(expect 0\.7922\) -->
<!-- expect: EISC \(refitted per fold\) RMSECV 0\.9961 \(expect 0\.9961\) -->
<!-- expect: SNIP: 20 points \(40 nm / 2 nm\) -->
<!-- expect: Band features Band1_area, Band1_height, Band2_area, Band2_height: MLR RMSEP 0\.2084 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// 1) Baselines and smoothers in front of a 4-LV PLS: 5-fold venetian RMSECV and test RMSEP.
//    Widths are in nm (beer's axis); EISC learns from the reference values, refitted in every fold.
const chains = {
  "SNV": [pw.snv()],
  "SNIP 40 nm + SNV": [pw.snipBaseline({ maxHalfWidth: 40 }), pw.snv()],
  "Top-hat 60 nm + SNV": [pw.topHatBaseline({ halfWidth: 60 }), pw.snv()],
  "I-ModPoly 3 + SNV": [pw.imodpolyBaseline({ order: 3 }), pw.snv()],
  "Spline 5 anchors + SNV": [pw.splineBaseline({ indices: [0, 150, 450, 700, 925] }), pw.snv()],
  "Wavelet sym8 + SNV": [pw.waveletDenoiser(), pw.snv()],
  "Modified sinc 15 + SNV": [pw.modifiedSincFilter({ window: 15 }), pw.snv()],
  "LOWESS 3 % + SNV": [pw.lowessSmoother({ span: 0.03 }), pw.snv()],
  "SIMCA derivative 15": [pw.simcaDerivative({ window: 15 })],
  "EISC order 1": [pw.eisc({ order: 1 })],
};
const rows = [];
for (const [name, steps] of Object.entries(chains)) {
  const tpl = pw.pipeline(...steps, pw.pls({ components: 4 }));
  const cv = await pw.crossValidate(tpl, cal, { method: "venetian", folds: 5 });
  const fitted = await tpl.fit(cal);
  const rmsep = (await pw.evaluate(test, await fitted.predict(test))).rmse;
  rows.push({ chain: name, rmsecv4: +cv.rmsecv[3].toFixed(4), rmsep: +rmsep.toFixed(4) });
  fitted.dispose();
}
table(rows);
print(`SNV RMSEP ${rows[0].rmsep} (expect 0.7922)`);
print(`EISC (refitted per fold) RMSECV ${rows[9].rmsecv4} (expect 0.9961)`);

// 2) One step on its own: what it learned and what it removed (PATworks' decompose)
const snip = await pw.fitStep(pw.snipBaseline({ maxHalfWidth: 40 }), cal);
const { baseline } = await snip.details(test);
const j = Array.from(test.axis).indexOf(1200);
print(`SNIP: ${snip.properties.FittedHalfWidth} points (40 nm / 2 nm); T1 baseline at 1200 nm ${baseline[0][j].toFixed(4)} of ${test.X[j].toFixed(4)}`);
snip.dispose();

// 3) Band features (area and height of two bands) as the inputs of an MLR
const bands = await pw.fitStep(pw.spectralBandFeatures({ bands: [[1150, 1250], [1650, 1750]], measures: ["area", "height"] }), cal);
const mlr = await pw.pipeline(pw.mlr()).fit(await bands.transform(cal));
const bandRmsep = (await pw.evaluate(test, await mlr.predict(await bands.transform(test)))).rmse;
print(`Band features ${bands.featureNames.join(", ")}: MLR RMSEP ${bandRmsep.toFixed(4)}`);
```

## More regressors: HuberPLS, KernelPLS, LS-SVM, LW-PLS, SPORT, di-PLS, ensembles

- Five of the newer models as the model of an SNV pipeline, cross-validated (each refitted on every training fold) and tested. A linear-kernel KernelPLS is PLS, so it must give PLS(4)'s RMSEP 0.7922.
- SPORT on the raw spectra and then on what SNV adds, with each view's contribution to one prediction.
- Domain-invariant PLS: the test spectra as if measured on another instrument (multiplied by 1.03, plus 0.02), given to di-PLS without their references; plain PLS cannot predict them.
- An ensemble of SNV + PLS(4) and SNV + LS-SVM weighted by out-of-fold errors, cross-validated as one model.

SBC (an analyte spectrum and noise spectra) and the multi-block regressor (blocks matched by sample id) are in README "More regressors".

<!-- expect: KernelPLS\(4, linear\) = PLS\(4\): RMSEP 0\.7922 \(expect 0\.7922\) -->
<!-- expect: SPORT RMSEP 0\.6730 -->
<!-- expect: shifted test, PLS\(3\): RMSEP 12\.9091; di-PLS\(3\): 1\.2576 -->
<!-- expect: ensemble weights 0\.746,0\.254; RMSECV 1\.1630, RMSEP 0\.9444 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");

// 1) Pipeline models after SNV: 5-fold venetian RMSECV (refitted per fold) and test RMSEP
const models = {
  "PLS(4)": pw.pls({ components: 4 }),
  "HuberPLS(4)": pw.huberPls({ components: 4 }),
  "KernelPLS(4, linear)": pw.kernelPls({ components: 4, kernel: "linear" }),
  "KernelPLS(6, rbf)": pw.kernelPls({ components: 6, kernel: "rbf" }),
  "LS-SVM(rbf, gamma 1000)": pw.lssvm({ gamma: 1000 }),
  "LW-PLS(3, 20 neighbours)": pw.locallyWeightedPls({ components: 3, numNeighbors: 20, localization: 0.5 }),
};
const rows = [];
for (const [name, model] of Object.entries(models)) {
  const tpl = pw.pipeline(pw.snv(), model);
  const cv = await pw.crossValidate(tpl, cal, { method: "venetian", folds: 5 });
  const fitted = await tpl.fit(cal);
  const rmsep = (await pw.evaluate(test, await fitted.predict(test))).rmse;
  rows.push({ model: name, RMSECV: cv.rmse.toFixed(4), RMSEP: rmsep.toFixed(4) });
  fitted.dispose();
}
table(rows);
print(`KernelPLS(4, linear) = PLS(4): RMSEP ${rows[2].RMSEP} (expect 0.7922)`);

// 2) SPORT: raw spectra, then what SNV adds; each view's share of the prediction
const sport = await pw.pipeline(pw.sport({ views: [[], [pw.snv()]], components: [2, 2] })).fit(cal);
const parts = await sport.contributions(test);
print(`SPORT RMSEP ${(await pw.evaluate(test, await sport.predict(test))).rmse.toFixed(4)}; T1: mean ${parts.intercept.toFixed(2)} + raw ${parts.values[0].toFixed(2)} + SNV ${parts.values[1].toFixed(2)}`);

// 3) di-PLS: the test spectra as another instrument (x 1.03 + 0.02), unlabelled
const shifted = (d) => new pw.Dataset({ ...d, X: Float64Array.from(d.X, (v) => v * 1.03 + 0.02) });
const target = shifted(test);
const plain = await pw.pipeline(pw.pls({ components: 3 })).fit(cal);
const dipls = await pw.domainInvariantPls({ components: 3, regularization: 5 }).fit(cal, target);
print(`shifted test, PLS(3): RMSEP ${(await pw.evaluate(test, await plain.predict(target))).rmse.toFixed(4)}; di-PLS(3): ${(await pw.evaluate(test, await dipls.predict(target))).rmse.toFixed(4)}`);

// 4) A CV-weighted ensemble of two pipelines, cross-validated as one model
const ens = pw.predictionEnsemble([pw.pipeline(pw.snv(), pw.pls({ components: 4 })), pw.pipeline(pw.snv(), pw.lssvm({ gamma: 1000 }))], { cvWeighting: true });
const fe = await ens.fit(cal);
const ecv = await pw.crossValidate(ens, cal, { method: "venetian", folds: 5 });
print(`ensemble weights ${Array.from(fe.memberWeights, (w) => w.toFixed(3))}; RMSECV ${ecv.rmse.toFixed(4)}, RMSEP ${(await pw.evaluate(test, await fe.predict(test))).rmse.toFixed(4)}`);
```

## Validation: challenge studies, distances, contributions, MCCV

- A gain challenge of ±4 % on the test beers, plain PLS against SNV + PLS, and the comparison rule of `compareChallenges`: plain PLS fails at 2 % gain, SNV + PLS passes the whole grid and is preferred despite its higher nominal RMSEP.
- The nearest calibration spectrum of every test beer by spectral angle.
- Where in the spectrum the test beer with the largest Q differs (`modelContributions`).
- Monte Carlo cross-validation outliers among the calibration beers (250 splits).

<!-- expect: Decision: PLS is disqualified \(fails at severity -0\.02 inside the mandatory range, despite its lower nominal RMSEP 0\.6551 < 0\.7922\); SNV \+ PLS is preferred\. -->
<!-- expect: Largest nearest-neighbour angle: 0\.0131 rad -->
<!-- expect: Q contributions sum to diagnostics\(\) Q: true -->
<!-- expect: MCCV: \d+ of 40 calibration beers flagged -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const plain = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
const snvPls = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);

// 1) Gain challenge (X times 1 + s) against a prespecified limit of 0.3 % Plato, with T² and Q alarms
const gains = [-0.04, -0.02, 0, 0.02, 0.04];
const ra = await pw.challengeModel(plain, test, "gain", gains, { limit: 0.3, calibration: cal });
const rb = await pw.challengeModel(snvPls, test, "gain", gains, { limit: 0.3, calibration: cal });
const f = (v, k = 3) => (Number.isFinite(v) ? +v.toFixed(k) : "–");
table(ra.summary.map((s, k) => ({ gain: s.severity, plain: s.status, maxChange: f(s.maxAbsChange), alarms: s.numAlarms, snvPls: rb.summary[k].status, snvChange: f(rb.summary[k].maxAbsChange) })));
print(`passing range: plain [${ra.passingRange}], SNV + PLS [${rb.passingRange}] (${rb.boundaries[1].interpretation})`);
const c = await pw.compareChallenges(ra, rb, { names: ["PLS", "SNV + PLS"] });
print(`Decision: ${c.decision}`);

// 2) Nearest calibration spectrum of each test beer by spectral angle
const d = await pw.spectralDistance(test, cal, { method: "spectral-angle" });
const nearest = d.distances.map((row) => Math.min(...row));
print(`Largest nearest-neighbour angle: ${Math.max(...nearest).toFixed(4)} rad (${test.ids[nearest.indexOf(Math.max(...nearest))]})`);

// 3) Where the test beer with the largest Q differs from the model
const contributions = await snvPls.modelContributions(test);
const worst = contributions.qResiduals.indexOf(Math.max(...contributions.qResiduals));
const row = contributions.qContributions[worst];
const at = row.indexOf(Math.max(...row));
print(`${test.ids[worst]}: largest Q contribution at ${contributions.axis[at]} nm`);
const diag = await snvPls.diagnostics(test);
print(`Q contributions sum to diagnostics() Q: ${Math.abs(row.reduce((s, v) => s + v, 0) - diag.rows[worst].q) < 1e-10 * diag.rows[worst].q}`);

// 4) Monte Carlo CV outliers: 250 random 80 % splits of a 4-LV PLS
const mccv = await pw.mccvOutlierMap(4, cal);
print(`MCCV: ${mccv.flaggedIds.length} of 40 calibration beers flagged (cut-offs: mean |error| ${f(mccv.meanCutoff)}, SD ${f(mccv.sdCutoff)})`);
table(mccv.rows.filter((r) => r.category !== "inlier").map((r) => ({ id: r.id, left_out: r.testCount, meanAbsError: f(r.meanAbsError), errorSD: f(r.errorSD), category: r.category })));
```

## Validation, part 2: spectral precision and instrument uncertainty

- A replicate study built from four calibration beers (3 preparations x 4 scans each, two days) through `assessSpectralPrecision` with SNV + PLS as the fixed model: variance components of the predicted extract with bootstrap intervals, the planning grid against a target SD of 0.01 % Plato and PATworks' recommendation.
- The study's report as content (`writeSpectralPrecisionReport`: index.html, settings.json and one CSV per table, to download).
- Instrument errors propagated into the test predictions (`propagateSpectralUncertainty`): SNV removes the offset and the gain, the 0.5 nm shift dominates.

<!-- expect: Decision: More scans help: 4 scans per preparation meet the target \(SD 0\.008474\)\. -->
<!-- expect: Report: 12 tables -->
<!-- expect: Propagation: total RMS SD 0\.794 \(shift 0\.803, noise 0\.0166 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);

// 1) A replicate study built from four beers: 3 preparations (offset and gain) x 4 scans (noise), on 2 days
let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
const p = cal.cols, X = [], study = { Material: [], Preparation: [], Day: [] };
for (const m of [0, 10, 20, 30]) {
  for (let prep = 0; prep < 3; prep++) {
    const offset = 0.02 * rand(), gain = 1 + 0.01 * rand();
    for (let scan = 0; scan < 4; scan++) {
      X.push(Array.from(cal.X.subarray(m * p, (m + 1) * p), (x) => x * gain + offset + 0.004 * rand()));
      study.Material.push(cal.ids[m]); study.Preparation.push(`${cal.ids[m]}-P${prep + 1}`); study.Day.push(prep < 2 ? "D1" : "D2");
    }
  }
}
const scans = new pw.Dataset({ ...cal, X: Float64Array.from(X.flat()), y: new Float64Array(48), ids: X.map((_, i) => `scan${i + 1}`), roles: Array(48).fill("test"), sourceRows: X.map((_, i) => i), groups: null, classes: null });
const rr = await pw.assessSpectralPrecision(scans, study, { model, responseNames: "Extract", responseUnits: "% Plato", targetSD: 0.01, cost: [10, 1] });
const f = (v, k = 4) => (Number.isFinite(v) ? +v.toPrecision(k) : "N/E");
table(rr.response.components.map((c) => ({ source: c.source, sd: f(c.sd), lower: f(c.lower), upper: f(c.upper), estimable: c.estimable })));
table(rr.planning.map((r) => ({ prep: r.preparations, scans: r.scans, sd: f(r.sd), floor: f(r.floorSD), cost: r.cost, meets: r.meetsTarget })));
print(`Decision: ${rr.recommendation[0].decision}`);
print(`Spectra: repeatability RMS SD of one scan ${f(rr.precision.find((r) => r.scope === "repeatability" && r.scans === 1).rmsSD)} absorbance`);

// 2) The report as files to download (index.html, settings.json and one CSV per table)
const report = pw.writeSpectralPrecisionReport(rr);
print(`Report: ${report.tables.length} tables, ${report.html.length} characters of HTML`);

// 3) Instrument errors propagated into the test predictions (0.5 nm shift, noise, baseline, gain)
const u = await pw.propagateSpectralUncertainty(model, test, { noiseSD: 0.001, shiftSD: 0.5, baselineOffsetSD: 0.002, multiplicativeSD: 0.002, numSimulations: 200 });
const s = u.summaryTable[0];
print(`Propagation: total RMS SD ${f(s.totalAnalyticalRMSD, 3)} (shift ${f(s.shiftRMSD, 3)}, noise ${f(s.noiseRMSD, 3)}, baseline ${f(s.baselineRMSD, 3)}, gain ${f(s.multiplicativeRMSD, 3)}) % Plato`);
```

## Augmentation, design of experiments, ASCA, multiway PCA, FeatureSchema

- Three seeded, perturbed copies of every calibration beer (noise and scatter), each with its own id and grouped with its original; the model refitted on the 160 rows.
- A 2 × 2 factorial run twice with an exact interaction model, the Student-t interval of a straight-line fit (PATworks' own test case), candidates ranked by desirability, and the plan's run sheet and CSV export in a chosen run order.
- ASCA of eight beers under a made-up Lot × Day design, MultiwayPCA of the calibration spectra read as a batch array, and FeatureSchema putting reversed columns back (or refusing them).

<!-- expect: augmented: 160 rows \(C1, C1~aug1, \.\.\., C40~aug3\), grouped by origin -->
<!-- expect: calibration only 0\.7922, augmented 0\.\d{4} -->
<!-- expect: rng default; rand: 0\.8147236863931789 -->
<!-- expect: Temperature:pH: 2 3 -4 5 \(expect 2 3 -4 5\), DFE 4 -->
<!-- expect: 95 % mean interval -0\.3882 to 2\.3882 -->
<!-- expect: run sheet: runs 3 1 4 2 7 5 8 6, 4 replicate groups -->
<!-- expect: exported: RUN-000003,1,3,1,design,2,1,20,8; JSON format 1\.0 -->
<!-- expect: ASCA shares sum to 100\.000000 % -->
<!-- expect: reorder: restored exactly true -->
<!-- expect: strict: AXIS_MISMATCH \(patworks:io:FeatureAxis\) -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const A = pw.augmentation;

// 1) Augmentation: 3 perturbed copies of every calibration beer (seeded: the same numbers every run)
const bigger = await A.augment(cal, [A.addNoise({ scale: 0.002, seed: 1 }), A.scatterShift({ multiplicativeScale: 0.02, additiveScale: 0.005, seed: 2 })], { copies: 3 });
print(`augmented: ${bigger.rows} rows (${bigger.ids[0]}, ${bigger.ids[40]}, ..., ${bigger.ids[159]}), grouped by ${bigger.groupName}`);
const rmsep = async (d) => (await pw.evaluate(test, await (await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(d)).predict(test))).rmse.toFixed(4);
print(`SNV + PLS4 RMSEP: calibration only ${await rmsep(cal)}, augmented ${await rmsep(bigger)}`);
const s = A.randomState(0);
print(`rng default; rand: ${(await s.uniform(0, 1, 1))[0]} (expect 0.8147236863931789, MATLAB's)`);

// 2) A designed experiment: 2 x 2 factorial, twice; an exact interaction model; candidates ranked by desirability
const factors = pw.doe.factorSchema(["Temperature", "pH"], { bounds: [[20, 80], [4, 8]], units: ["degC", ""] });
const runs = { Temperature: [20, 80, 20, 80, 20, 80, 20, 80], pH: [4, 4, 8, 8, 4, 4, 8, 8] };
const y = factors.encode(runs).map(({ Temperature: a, pH: b }) => 2 + 3 * a - 4 * b + 5 * a * b);
const rsm = await pw.doe.fitResponseSurface(factors, runs, y, { model: "interactions" });
print(`${rsm.termNames.join(", ")}: ${Array.from(rsm.coefficients.X, (v) => +v.toFixed(6)).join(" ")} (expect 2 3 -4 5), DFE ${rsm.dfe}`);
const dose = await pw.doe.fitResponseSurface(pw.doe.factorSchema("Dose"), { Dose: [-1, -1, 0, 0, 1, 1] }, [-2, 0, 0, 2, 2, 4]);
const at0 = await dose.predict([{ Dose: 0 }]);
print(`Dose 0: ${at0.prediction.X[0].toFixed(4)}, 95 % mean interval ${at0.lower.X[0].toFixed(4)} to ${at0.upper.X[0].toFixed(4)} (expect -0.3882 to 2.3882, t = ${at0.details.criticalValue.toFixed(4)})`);
const candidates = [];
for (let t = 20; t <= 80; t += 10) for (let ph = 4; ph <= 8; ph += 1) candidates.push({ Temperature: t, pH: ph });
const best = await pw.doe.optimizeCandidates(rsm, candidates, { goals: "maximize", bounds: [[-10, 10]], topK: 3 });
table(best.physicalRuns.map((r, k) => ({ ...r, predicted: +best.prediction.X[k].toFixed(3), desirability: +best.desirability[k].toFixed(3) })));
const plan = { schema: factors, physicalRuns: runs, runOrder: [3, 1, 4, 2, 7, 5, 8, 6], model: "interactions" };
const sheet = pw.doe.planRunSheet(plan);
print(`run sheet: runs ${sheet.runs.map((r) => r.StandardOrder).join(" ")}, ${new Set(sheet.runs.map((r) => r.ReplicateGroup)).size} replicate groups`);
print(`exported: ${(await pw.doe.exportPlan(plan, "csv")).split("\n")[1]}; JSON format ${JSON.parse(await pw.doe.exportPlan(plan, "json")).FormatVersion}`);

// 3) ASCA of eight test beers under a made-up 2 x 2 design (Lot x Day, 2 replicates)
const asca = await pw.doe.asca(test.take([0, 1, 2, 3, 4, 5, 6, 7]), { Lot: ["a", "a", "a", "a", "b", "b", "b", "b"], Day: [1, 1, 2, 2, 1, 1, 2, 2] });
table(asca.summary.map((e) => ({ effect: e.name, df: e.df, "share %": +(100 * e.fractionOfTotal).toFixed(2), components: e.numComponents })));
print(`ASCA shares sum to ${(100 * asca.summary.reduce((t, e) => t + e.fractionOfTotal, 0)).toFixed(6)} %`);

// 4) MultiwayPCA: the 40 calibration spectra as 10 "batches" x 4 "times" x 926 wavelengths
const mpca = await pw.multiwayPCA({ numComponents: 2 }).fit({ data: cal.X, shape: [10, 4, 926] });
print(`MultiwayPCA: ${mpca.loadings.rows} unfolded variables, explained ${Array.from(mpca.explainedVarianceRatio, (v) => (100 * v).toFixed(2)).join(" % and ")} %`);

// 5) FeatureSchema: spectra arriving with the axis reversed are put back, or refused
const fs = await pw.featureSchema({ alignment: "reorder" }).fit(cal);
const p = test.cols;
const reversed = new pw.Dataset({ ...test, axis: test.axis.slice().reverse(), X: test.X.map((_, k) => test.X[k - (k % p) + p - 1 - (k % p)]) });
const back = await fs.transform(reversed);
print(`reorder: restored exactly ${back.X.every((v, k) => v === test.X[k])}`);
try { await (await pw.featureSchema().fit(cal)).transform(reversed); } catch (e) { print(`strict: ${e.code} (${e.details.id})`); }
```

## A designed experiment: plan, run sheet, fit, design space

- A D-optimal plan of 14 runs in three factors with a corner that cannot be run, 100 starts, two centre runs, and the settings of the first runs in the order to run them; the plan as a CSV file.
- A quadratic response-surface model of two results. The results here are made up in the script; put your own in their place, one row per run in standard order.
- The design space: at each setting, the share of simulated future runs in which both results meet their limits, and the setting where that share is largest. The simulation covers the whole rectangle; the settings that cannot be run are left out afterwards, because no run of the plan supports the model there.

<!-- expect: plan: 14 runs \(2 centre runs\), 10 terms, rank 10, \d+ of 100 starts found the best plan -->
<!-- expect: no run above 140 in Temperature \+ 10 pH: true -->
<!-- expect: exported: 14 runs, first column RunID -->
<!-- expect: fit: residual degrees of freedom 4 -->
<!-- expect: design space: \d+\.\d % of the \d+ settings that can be run have a joint probability of at least 0\.9 -->
<!-- expect: no setting in it above 140: true \(\d+ of 1681 settings left out\) -->
<!-- expect: best: Temperature \d+(\.\d+)?, pH \d(\.\d+)?, Time 30: probability [01]\.\d{3} -->

```js
const pw = await import("./patworks.js"); await pw.load();

// 1) The plan. More starts find better plans; 100 take a fraction of a second here.
const factors = pw.doe.factorSchema(["Temperature", "pH", "Time"], { bounds: [[20, 80], [4, 8], [10, 50]], units: ["degC", "", "min"] });
const allowed = (runs) => runs.map((r) => r.Temperature + 10 * r.pH <= 140); // hot and alkaline together cannot be run
const plan = await pw.doe.design(factors, { family: "d-optimal", numRuns: 14, centerPoints: 2, model: "quadratic", numStarts: 100, constraint: allowed, seed: 1 });
const centres = plan.runTypes.filter((t) => t === "center").length;
print(`plan: ${plan.physicalRuns.length} runs (${centres} centre runs), ${plan.diagnostics.numTerms} terms, rank ${plan.diagnostics.rank}, ${plan.provenance.startsAtBest} of 100 starts found the best plan`);
print(`no run above 140 in Temperature + 10 pH: ${allowed(plan.physicalRuns).every(Boolean)}`);

// 2) The run sheet, in the order to run it
const sheet = pw.doe.planRunSheet(plan);
table(sheet.runs.slice(0, 5));
const csv = await pw.doe.exportPlan(plan, "csv");
print(`exported: ${csv.trim().split("\n").length - 1} runs, first column ${csv.split(",")[0]}`);

// 3) The results, one row per run in standard order (as plan.physicalRuns). Made up here: replace them with yours.
const noise = await pw.augmentation.randomState(5).normal(0, 1, 28);
const y = factors.encode(plan.physicalRuns).map((r, i) => [
  97 + 1.5 * r.Temperature - 0.8 * r.pH - 2 * r.Temperature ** 2 - 1.2 * r.pH ** 2 + 0.6 * r.Time + 0.15 * noise[2 * i], // assay, %
  0.8 + 0.35 * r.Temperature + 0.15 * r.pH * r.Temperature + 0.1 * r.Time ** 2 + 0.03 * noise[2 * i + 1], //              impurity, %
]);
const model = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, y, { model: "quadratic" });
print(`fit: residual degrees of freedom ${model.dfe}`);

// 4) The design space: assay 95 to 102, impurity at most 1.2, at 30 minutes
const ds = await pw.doe.designSpaceMC(model, [[95, 102], [null, 1.2]], { responseNames: ["Assay", "Impurity"], plotFactors: ["Temperature", "pH"], fixedValues: { Time: 30 }, gridSize: 41, numSimulations: 5000 });
// The grid is the whole rectangle: keep the settings that can be run. gridTable lists pH fastest; the grids hold pH in rows and Temperature in columns.
const settings = ds.gridTable.map((r, i) => ({ ...r, probability: ds.jointProbability.X[(i % 41) * 41 + Math.floor(i / 41)] }));
const canRun = allowed(settings);
const runnable = settings.filter((_, i) => canRun[i]);
const inside = runnable.filter((r) => r.probability >= ds.minProbability);
print(`design space: ${((100 * inside.length) / runnable.length).toFixed(1)} % of the ${runnable.length} settings that can be run have a joint probability of at least ${ds.minProbability}`);
print(`no setting in it above 140: ${allowed(inside).every(Boolean)} (${settings.length - runnable.length} of ${settings.length} settings left out)`);
const best = runnable.reduce((a, b) => (b.probability > a.probability ? b : a));
print(`best: Temperature ${+best.Temperature.toFixed(2)}, pH ${+best.pH.toFixed(2)}, Time ${best.Time}: probability ${best.probability.toFixed(3)}`);
plot.scatter({ x: inside.map((r) => r.Temperature), y: inside.map((r) => r.pH), xLabel: "Temperature, degC", yLabel: "pH", title: "Settings inside the design space that can be run" });
```

## Scalers, PQN, normalization report, GroupCenter and FittedImputer

The wave-7 preprocessing ports: column scalers (MinMax, Vast, Poisson, block scaling), PQN and band-restricted SNV in front of a 4-LV PLS (scalers that learn from the data are refitted on every training fold), a normalisation report that rejects a broken scan instead of stopping, GroupCenter with made-up lots, and interpolation of knocked-out values. SNV must give RMSECV 1.1864 and RMSEP 0.7922 as everywhere else.

<!-- expect: SNV \(reference\): RMSECV 1\.1864, RMSEP 0\.7922 -->
<!-- expect: PQN: RMSECV 1\.3317, RMSEP 0\.6331 -->
<!-- expect: SubsetSNV 1100-1300 nm: RMSECV 0\.6644, RMSEP 0\.4680 -->
<!-- expect: MinMax: RMSECV 0\.9934, RMSEP 0\.5511 -->
<!-- expect: Two blocks, equal weight: RMSECV 0\.8555, RMSEP 0\.7872 -->
<!-- expect: PQN factors: T2 1858\.14, T3 1840\.99, T4 1835\.46; T1: reject \(nonfinite input\) -->
<!-- expect: GroupCenter: lot0, lot1, lot2 \(14, 13, 13 beers\); lot0 mean at 1200 nm after centring: 0 -->
<!-- expect: Interpolated 371 gaps; largest error 0\.082 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const nm = (lo, hi) => Array.from(cal.axis.keys()).filter((j) => cal.axis[j] >= lo && cal.axis[j] <= hi);  // 0-based columns

// 1) Scalers and normalisers in front of a 4-LV PLS: 5-fold venetian RMSECV
//    (those that learn from the data are refitted on every training fold) and test RMSEP
const chains = {
  "SNV (reference)": [pw.snv()],
  "PQN": [pw.pqn()],
  "SubsetSNV 1100-1300 nm": [pw.subsetSNV({ variables: nm(1100, 1300) })],
  "Centred vector norm 1100-1300 nm": [pw.centeredVectorNormalize({ variables: nm(1100, 1300) })],  // SubsetSNV x a constant: the same PLS
  "Constant baseline 1100-1110 nm": [pw.constantBaseline({ start: 1100, end: 1110 })],
  "MinMax": [pw.minMaxScale()],
  "Vast (mean, vast)": [pw.vastScale({ center: "mean", scaling: "vast" })],
  "Poisson": [pw.poissonScale()],
  "Two blocks, equal weight": [pw.blockScale({ variableGroups: Array.from(cal.axis, (x) => (x < 1300 ? "short" : "long")) })],
};
for (const [name, steps] of Object.entries(chains)) {
  const tpl = pw.pipeline(...steps, pw.pls({ components: 4 }));
  const cv = await pw.crossValidate(tpl, cal, { method: "venetian", folds: 5 });
  const fitted = await tpl.fit(cal);
  print(`${name}: RMSECV ${cv.rmse.toFixed(4)}, RMSEP ${(await pw.evaluate(test, await fitted.predict(test))).rmse.toFixed(4)}`);
  fitted.dispose();
}

// 2) normalizationReport: each test beer's PQN dilution factor; a scan with a
//    NaN is rejected and reported, the others still are
const broken = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, k) => (k === 5 ? NaN : v)) });
const report = await pw.normalizationReport([pw.pqn()], broken, { fitOn: cal });
print(`PQN factors: ${report.scans.slice(1, 4).map((s) => `${s.scanId} ${s.divisor.toFixed(2)}`).join(", ")}; ${report.scans[0].scanId}: ${report.scans[0].action} (${report.scans[0].reason})`);

// 3) GroupCenter: each made-up "lot" minus its calibration mean, pooled within-lot scale
const lots = Array.from(cal.ids, (_, i) => `lot${i % 3}`);
const centre = await pw.groupCenter({ pooledScale: true }).fit(cal, { groups: lots });
const centred = await centre.transform(cal, { groups: lots });
const lot0 = lots.flatMap((g, i) => (g === "lot0" ? [centred.X[i * cal.cols + 400]] : []));
print(`GroupCenter: ${centre.groupNames.join(", ")} (${centre.groupCounts.join(", ")} beers); lot0 mean at ${cal.axis[400]} nm after centring: ${Math.abs(lot0.reduce((a, b) => a + b) / lot0.length) < 1e-12 ? "0" : "not 0"}`);

// 4) FittedImputer: every 50th test value knocked out, filled along the axis
const gappy = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, k) => (k % 50 === 7 ? NaN : v)) });
const imputer = await pw.fittedImputer({ strategy: "interpolate" }).fit(gappy);
const filled = await imputer.transform(gappy);
const worst = filled.X.reduce((m, v, k) => Math.max(m, Math.abs(v - test.X[k])), 0);
print(`Interpolated ${gappy.X.filter(Number.isNaN).length} gaps; largest error ${worst.toFixed(3)} (absorbance)`);
```

## Uncertainty and filter completions: EPO in classifiers, refitted bootstraps, conformal k-NN, paired report

EPO (which learns no response) in front of a k-NN classifier, refitted on every cross-validation fold; a bootstrap of a GLSW + PLS pipeline with GLSW refitted on every replicate, as PATworks refits the whole pipeline; split-conformal intervals around a k-NN regression; and a paired comparison of 3 and 4 LV written as report content (the files' text, nothing saved).

<!-- expect: EPO \+ k-NN: CV accuracy 0\.600, test accuracy 0\.800 -->
<!-- expect: GLSW \+ PLS 3: 100 of 100 replicates; coefficient at 1200 nm -0\.18 \[-0\.25, -0\.04\]; OOB RMSE 1\.153 -->
<!-- expect: k-NN conformal: half-width 4\.793 from 20 scores; 18 of 20 test beers inside -->
<!-- expect: Report: summary\.csv, paired-predictions\.csv, sample-coverage\.csv, comparison\.html; DeltaRMSE -0\.1150 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
// Nuisance spectra: eight calibration beers with a made-up temperature band added
const band = Array.from(cal.axis, (x) => 0.05 * Math.exp(-0.5 * ((x - 1450) / 40) ** 2));
const xExternal = Array.from({ length: 8 }, (_, i) => Array.from(band, (b, j) => cal.X[i * cal.cols + j] + Math.sin(1.7 * (i + 1)) * b));

// 1) EPO in a k-NN classifier: it learns no response, so it is refitted on every fold
const label = (y) => (y < 11 ? "low" : y < 15 ? "medium" : "high");
const calC = pw.datasets.withClasses(cal, (row) => label(row.reference));
const testC = pw.datasets.withClasses(test, (row) => label(row.reference));
const knn = pw.pipeline(pw.epo({ numComponents: 1, xExternal }), pw.knn({ neighbors: 3 }));
const cv = await pw.crossValidate(knn, calC, { method: "venetian", folds: 5 });
const fitted = await knn.fit(calC);
const e = await pw.evaluate(testC, await fitted.predict(testC));
print(`EPO + k-NN: CV accuracy ${cv.score.toFixed(3)}, test accuracy ${e.accuracy.toFixed(3)}`);
fitted.dispose();

// 2) bootstrapPLS with GLSW refitted on every replicate (the whole pipeline, as PATworks)
const boot = await pw.bootstrapPLS(pw.pipeline(pw.glsw({ alpha: 0.1, xExternal }), pw.pls({ components: 3 })), cal, { numBootstraps: 100, method: "percentile", seed: 1 });
const j = cal.axis.indexOf(1200);
print(`GLSW + PLS 3: ${boot.numValid} of 100 replicates; coefficient at 1200 nm ${boot.regressionCoefficients.original.values[j].toFixed(2)} [${boot.regressionCoefficients.lower.values[j].toFixed(2)}, ${boot.regressionCoefficients.upper.values[j].toFixed(2)}]; OOB RMSE ${boot.oobPrediction.rmse.toFixed(3)}`);

// 3) Conformal intervals around a k-NN regression
const conformal = await pw.splitConformal(pw.pipeline(pw.snv(), pw.knnRegression({ neighbors: 3 })), { calibrationFraction: 0.5, coverage: 0.9 }).fit(cal);
const p = await conformal.predict(test);
const covered = p.values.filter((_, i) => test.y[i] >= p.lower[i] && test.y[i] <= p.upper[i]).length;
print(`k-NN conformal: half-width ${p.width.toFixed(3)} from ${conformal.calibrationCount} scores; ${covered} of ${test.rows} test beers inside`);
conformal.dispose();

// 4) A paired comparison of 3 and 4 LV, as report content (comparison.html and CSV tables)
const folds = { method: "venetian", folds: 5 };
const a = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), cal, folds);
const b = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 4 })), cal, folds);
const comparison = await pw.pairedModelComparison(cal, a, b, { modelNames: ["3 LV", "4 LV"] });
const report = pw.writePairedModelReport(comparison, { title: "3 LV vs 4 LV" });
print(`Report: ${Object.keys(report.files).join(", ")}; DeltaRMSE ${comparison.summary[0].deltaRMSE.toFixed(4)}`);
```

## Inverse transforms, GroupCenter and FittedImputer steps, VIPSelector step

The wave-8 completions: PQN's dilution factors and its inverse transform, GroupCenter and FittedImputer as pipeline steps refitted on every training fold (made-up lots; 1 % of the values knocked out, with `imputedCrossValidate`), and VIPSelector as a step built from a fitted PLS, whose cross-validation PATworks refuses.

<!-- expect: PQN dilution factors: 1845\.46, 1858\.14, 1840\.99; restored within 1e-12 -->
<!-- expect: GroupCenter \+ PLS: RMSECV 1\.2950, RMSEP 0\.7134; lots lot0, lot1, lot2 -->
<!-- expect: Imputed: 382 gaps, RMSECV 1\.4608, RMSEP 0\.7494 -->
<!-- expect: VIP > 1: 220 of 926 variables, RMSEP 0\.6715; crossValidate: refused \(FittedTemplate\) -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const rmsep = async (fitted, rows) => (await pw.evaluate(rows, await fitted.predict(rows))).rmse.toFixed(4);

// 1) PQN undone: the test beers' dilution factors, and inverseTransform with them restores the spectra
const pqn = await pw.fitSteps([pw.pqn()], cal);
const factors = await pqn.dilutionFactors(test);
const restored = await pqn.inverseTransform(await pqn.transform(test), { factors });
const off = restored.X.reduce((m, v, k) => Math.max(m, Math.abs(v - test.X[k])), 0);
print(`PQN dilution factors: ${Array.from(factors.slice(0, 3), (f) => f.toFixed(2)).join(", ")}; restored within ${off < 1e-12 ? "1e-12" : off}`);

// 2) GroupCenter as a pipeline step: made-up lots, the lot means refitted on every training fold
const lot = (ids) => ids.map((_, i) => `lot${i % 3}`);
const calLots = new pw.Dataset({ ...cal, groups: lot(cal.ids) }), testLots = new pw.Dataset({ ...test, groups: lot(test.ids) });
const centred = pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 4 }));
const cvLots = await pw.crossValidate(centred, calLots, { method: "venetian", folds: 5 });
const fitLots = await centred.fit(calLots);
print(`GroupCenter + PLS: RMSECV ${cvLots.rmse.toFixed(4)}, RMSEP ${await rmsep(fitLots, testLots)}; lots ${fitLots.prepSteps[0].groupNames.join(", ")}`);

// 3) Missing values: 1 % of the calibration values knocked out; the imputer learns its
//    column means inside every training fold
const gappy = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X, (v, k) => (k % 97 === 3 ? NaN : v)) });
const icv = await pw.imputedCrossValidate(pw.pipeline(pw.pls({ components: 4 })), gappy, { method: "venetian", folds: 5 });
const fitGappy = await pw.pipeline(pw.fittedImputerStep(), pw.pls({ components: 4 })).fit(gappy);
print(`Imputed: ${gappy.X.filter(Number.isNaN).length} gaps, RMSECV ${icv.rmse.toFixed(4)}, RMSEP ${await rmsep(fitGappy, test)}`);

// 4) VIPSelector as a step: the variables of a fitted 4-LV PLS with VIP above 1, then PLS on them;
//    the selection saw every row, so cross-validating it is refused (use foldPLSSelector)
const full = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
const vipTpl = pw.pipeline(pw.vipSelector(full), pw.pls({ components: 4 }));
const onVip = await vipTpl.fit(cal);
const refused = await pw.crossValidate(vipTpl, cal).catch((e) => e);
print(`VIP > 1: ${onVip.keptColumns.length} of ${cal.cols} variables, RMSEP ${await rmsep(onVip, test)}; crossValidate: ${/FittedTemplate/.test(refused.message) ? "refused (FittedTemplate)" : "ran"}`);
```

## Split designs, path search and workflow summary

The wave-8 model-selection completions: PATworks' own shuffled 5-fold design (`pw.makeSplits` on MATLAB's mt19937ar stream) used as fold ids, five random 20 % holdouts cross-validated by refitting on each (a design that does not test every beer once), a path search over two recipes and six component counts that takes the fewest components within 0.1 of the best RMSECV, and a machine-readable summary of the SNV + 4-LV model (RMSEP 0.7922 as everywhere else).

<!-- expect: makeSplits kfold: fold sizes 8, 8, 8, 8, 8, fold 1 tests 1, 6, 13, 16, \.\.\. -->
<!-- expect: RMSECV on those folds: 2\.7829 -->
<!-- expect: 5 random holdouts of 20 %: pooled RMSE 1\.2397, 27 of 40 beers tested -->
<!-- expect: plsPathSearch: optimal 6 LV \(RMSECV 1\.9319\), chosen 3 LV of recipe 0 within 0\.1 -->
<!-- expect: summarizeWorkflow: RMSEP 0\.7922, warnings InfluentialAssaySuspects, GoodLeverageAnchorsPresent, LargeGeneralizationGap -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const tpl = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));

// 1) PATworks' shuffled design (seed 2300), as fold ids
const kfold = await pw.makeSplits(cal.rows, { numFolds: 5, seed: 2300 });
print(`makeSplits kfold: fold sizes ${kfold.splits.map((s) => s.testIndices.length).join(", ")}, fold 1 tests ${kfold.splits[0].testIndices.slice(0, 4).join(", ")}, ...`);
const cv = await pw.crossValidate(tpl, cal, { foldIds: kfold.foldIds });
print(`RMSECV on those folds: ${cv.rmse.toFixed(4)}`);

// 2) Any design: repeated random holdouts, refitted on each training set
const hold = await pw.crossValidate(tpl, cal, { splits: await pw.makeSplits(cal.rows, { method: "holdout", numRepeats: 5 }) });
print(`5 random holdouts of 20 %: pooled RMSE ${hold.pooledScore.toFixed(4)}, ${hold.testCounts.filter((c) => c > 0).length} of ${cal.rows} beers tested`);

// 3) plsPathSearch: raw and SNV, 1-6 LV; the fewest LV within 0.1 of the best
const path = await pw.plsPathSearch([[], [pw.snv()]], [1, 2, 3, 4, 5, 6], cal, { foldIds: kfold.foldIds, scoreTolerance: 0.1 });
print(`plsPathSearch: optimal ${path.optimalNumComponents} LV (RMSECV ${path.optimalScore.toFixed(4)}), chosen ${path.bestNumComponents} LV of recipe ${path.bestCandidate} within 0.1`);

// 4) summarizeWorkflow: metrics, outlier triage and warnings as one object (and JSON)
const fitted = await tpl.fit(cal);
const { summary } = await pw.summarizeWorkflow(fitted, cal, { test, crossValidation: cv });
print(`summarizeWorkflow: RMSEP ${summary.performance.externalTest.rmse.toFixed(4)}, warnings ${summary.warnings.map((w) => w.code.split(":").pop()).join(", ")}`);
fitted.dispose();
```

## PCA options, PLS algorithms, PLS-DA and KernelPLS sample diagnostics

The wave-8 model completions: PLS with PATworks' four algorithms (the same predictions; SIMPLS and DSPLS have unit-norm scores), PCA with a variance-fraction component count and whitening, EM imputation of knocked-out calibration values and TSR scores of test spectra with a missing band, the per-sample table of a PLS-DA and a KernelPLS model, and the Q contributions of one SIMCA class model. Every algorithm must give RMSEP 0.7922.

<!-- expect: RMSEP 0\.7922 / 0\.7922 / 0\.7922 / 0\.7922; \|t1\| ikpls 6\.2785, simpls 1 -->
<!-- expect: PCA 0\.999 keeps 37 components; 3-PC whitened: largest test Q 0\.1464 \(T13\) -->
<!-- expect: EM: 30 gaps, relative-change after 58 iterations, largest error 0\.035; TSR with 100 wavelengths missing moves scores by at most 0\.03 -->
<!-- expect: PLS-DA \(class medium\): T² limit 9\.266, Q limit 0\.1042; 9 flagged: C1 good-leverage, C7 good-leverage, C21 spectral-residual, C29 spectral-residual, C32 good-leverage, T2 spectral-residual, T3 spectral-residual, T9 spectral-residual, T13 spectral-residual -->
<!-- expect: KernelPLS: highest leverage C40 0\.298 \(not-assessed\) -->
<!-- expect: SIMCA medium: T7 Q 0\.0965, largest contribution at 1920 nm -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const snvCal = await pw.preprocess(cal, [pw.snv()]), snvTest = await pw.preprocess(test, [pw.snv()]);

// 1) PLS with PATworks' four algorithms: the same predictions, different score scales
const rows = [];
for (const algorithm of ["ikpls1", "ikpls2", "simpls", "dspls"]) {
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4, algorithm })).fit(cal);
  const ev = await pw.evaluate(test, await fitted.predict(test));
  const lv = await fitted.latentVariables();
  const t1 = Math.hypot(...Array.from({ length: cal.rows }, (_, i) => lv.xScores[i * 4]));
  rows.push({ algorithm, "RMSEP": +ev.rmse.toFixed(4), "|t1|": +t1.toFixed(4), "R² test": +(await fitted.score(test)).toFixed(4) });
}
table(rows);
print(`RMSEP ${rows.map((r) => r.RMSEP.toFixed(4)).join(" / ")}; |t1| ikpls ${rows[0]["|t1|"]}, simpls ${rows[2]["|t1|"]}`);

// 2) PCA: the fewest components explaining more than 99.9 %, whitened scores, Q of the test beers
const pca = await pw.pca({ numComponents: 0.999 }).fit(snvCal);
const white = await pw.pca({ numComponents: 3, whiten: true }).fit(snvCal);
const d = await white.diagnostics(snvTest);
print(`PCA 0.999 keeps ${pca.numComponentsFitted} components; 3-PC whitened: largest test Q ${Math.max(...d.qResiduals).toFixed(4)} (${snvTest.ids[d.qResiduals.indexOf(Math.max(...d.qResiduals))]})`);

// 3) Missing values: knock out 30 calibration values, impute them by EM-PCA, score gapped test rows by TSR
const X = Float64Array.from(snvCal.X);
for (let k = 0; k < 30; k++) X[((k * 7) % 40) * snvCal.cols + ((k * 131) % snvCal.cols)] = NaN;
const em = await pw.pca({ numComponents: 4, missingX: "em" }).fit(new pw.Dataset({ ...snvCal, X }));
const worst = em.missingEntries.reduce((m, e, k) => Math.max(m, Math.abs(em.imputedValues[k] - snvCal.X[e.row * snvCal.cols + e.column])), 0);
const gappy = new pw.Dataset({ ...snvTest, X: Float64Array.from(snvTest.X, (v, k) => (k % 926 >= 300 && k % 926 < 400 ? NaN : v)) });
const tsr = await em.transform(gappy), full = await em.transform(snvTest);
const off = Math.max(...tsr.scores.map((v, k) => Math.abs(v - full.scores[k])));
print(`EM: ${em.numMissing} gaps, ${em.terminationReason} after ${em.numIterations} iterations, largest error ${worst.toFixed(3)}; TSR with 100 wavelengths missing moves scores by at most ${off.toFixed(2)}`);

// 4) sampleDiagnostics of PLS-DA (three extract classes) and of KernelPLS
const classed = pw.datasets.withClasses(beer, (r) => (r.reference < 9 ? "low" : r.reference < 13 ? "medium" : "high"), { name: "extract" });
const plsda = await pw.pipeline(pw.snv(), pw.plsda({ components: 3 })).fit(classed.role("calibration"));
const sd = await plsda.sampleDiagnostics(classed, { response: plsda.classes.indexOf("medium") + 1 });
const flagged = sd.rows.filter((r) => r.archetype !== "inlier").map((r) => `${r.id} ${r.archetype}`);
print(`PLS-DA (class medium): T² limit ${sd.limits.t2Prediction.toFixed(3)}, Q limit ${sd.limits.q.toFixed(4)}; ${flagged.length} flagged: ${flagged.join(", ")}`);
const kpls = await pw.pipeline(pw.snv(), pw.kernelPls({ components: 3 })).fit(cal);
const ks = await kpls.sampleDiagnostics(beer);
const lev = ks.rows.reduce((a, b) => (b.leverage > a.leverage ? b : a));
print(`KernelPLS: highest leverage ${lev.id} ${lev.leverage.toFixed(3)} (${lev.archetype})`);

// 5) Which wavelengths make test beer T7's Q, by the SIMCA model of class "medium"?
const simca = await pw.pipeline(pw.snv(), pw.simca({ components: 2 })).fit(classed.role("calibration"));
const C = await simca.modelContributions(classed.role("test"), { class: "medium" });
const i = C.ids.indexOf("T7");
const j = C.qContributions[i].indexOf(Math.max(...C.qContributions[i]));
print(`SIMCA medium: T7 Q ${C.qResiduals[i].toFixed(4)}, largest contribution at ${C.axis[j]} nm`);
```

## Missing readings: can a spectrum with a missing band still predict?

PATworks' lesson *beerMissingBands* on the calibration beers (the test beers stay untouched): one model is fitted on complete spectra, then eight readings of ten practice-validation beers are hidden, either scattered or as one long-wavelength block. It compares the extract error with the error of the rebuilt absorbances, for trimmed score regression (TSR) and projection to the model plane (PMP). `pw.pca()` takes `missingX`, and so does `pls()` (`predict(data, { missingX })` after `storeCovariance: true`); here the script computes the TSR and PMP predictions of PLS from their definitions. The expected numbers are those PATworks prints: TSR raises the extract error 1.15 times and PMP 1.23 times for both gaps, although the block is harder to rebuild. Ten beers cannot tell whether an error meets an absolute limit: the same model gives 0.20 on these ten and 0.69 when every beer is predicted once.

<!-- expect: Extract RMSE with 8 readings hidden \(scattered / block\): TSR 0\.22654 / 0\.22642, PMP 0\.24130 / 0\.24141 -->
<!-- expect: Times the complete-spectrum error: TSR 1\.15 / 1\.15, PMP 1\.23 / 1\.23 -->
<!-- expect: Absorbance RMSE of the hidden readings: TSR 0\.00154 / 0\.00191, PMP 0\.00153 / 0\.00176 -->
<!-- expect: Complete spectra 0\.19638, training beers 0\.58943, rotated groups 0\.68878, training mean 2\.71864 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const cal = (await pw.datasets.load("beer")).role("calibration");

// 600-1320 nm on a 10 nm grid; every fourth calibration beer is the practice validation set
const columns = Array.from(cal.axis, (nm, j) => (nm >= 600 && nm <= 1320 && (nm - 600) % 10 === 0 ? j : -1)).filter((j) => j >= 0);
const p = columns.length;
const grid = new pw.Dataset({ ...cal, axis: cal.axis.filter((_, j) => columns.includes(j)), X: Float64Array.from({ length: cal.rows * p }, (_, k) => cal.X[Math.floor(k / p) * cal.cols + columns[k % p]]) });
const some = (keep) => grid.take(Array.from({ length: grid.rows }, (_, i) => i).filter(keep));
const train = some((i) => (i + 1) % 4 !== 0), known = some((i) => (i + 1) % 4 === 0);
const rmse = (a, b) => Math.sqrt(a.reduce((s, v, k) => s + (v - b[k]) ** 2, 0) / a.length);

// 1) Fit once on complete spectra, then hide eight readings: scattered, or the last eight
const A = 3;
const pc = await pw.pca({ numComponents: A, storeCovariance: true }).fit(train);
const pls = await pw.pipeline(pw.pls({ components: A })).fit(train);
const spread = Array.from({ length: 8 }, (_, k) => Math.round((k * (p - 1)) / 7)), block = Array.from({ length: 8 }, (_, k) => p - 8 + k);

// 2) pw.pca() has missingX "tsr" and "pmp"; for pls() here are the two definitions, on its latent variables.
// TSR regresses the calibration scores T on the trimmed ones T* (observed channels only); PMP fits the observed readings to the loadings.
const lv = await pls.latentVariables();
const mean = Float64Array.from({ length: p }, (_, j) => train.X.reduce((s, v, k) => (k % p === j ? s + v : s), 0) / train.rows);
const yMean = train.y.reduce((s, v) => s + v, 0) / train.rows;
const times = (row, M, on) => Array.from({ length: A }, (_, a) => on.reduce((s, j) => s + row[j] * M[j * A + a], 0));
const lines = (d) => Array.from({ length: d.rows }, (_, i) => Array.from({ length: p }, (_, j) => d.X[i * p + j] - mean[j]));
const cross = (U, V) => Array.from({ length: A }, (_, a) => Array.from({ length: A }, (_, b) => U.reduce((s, u, i) => s + u[a] * V[i][b], 0)));
function solve(M, B) { // M C = B, small and well conditioned: Gauss-Jordan with row pivoting
  const W = M.map((row, i) => [...row, ...B[i]]);
  for (let c = 0; c < W.length; c++) {
    const at = W.reduce((m, row, r) => (r >= c && Math.abs(row[c]) > Math.abs(W[m][c]) ? r : m), c);
    [W[c], W[at]] = [W[at], W[c]];
    W.forEach((row, r) => { if (r !== c) { const f = row[c] / W[c][c]; row.forEach((_, k) => (row[k] -= f * W[c][k])); } });
  }
  return W.map((row, r) => row.slice(W.length).map((v) => v / row[r]));
}
function plsPredict(query, hidden, method) {
  const seen = mean.reduce((s, _, j) => (hidden.includes(j) ? s : [...s, j]), []);
  const Pseen = seen.map((j) => Array.from(lv.xLoadings.subarray(j * A, (j + 1) * A)));
  const trimmed = lines(train).map((row) => times(row, lv.xRotations, seen));
  const T = trimmed.map((_, i) => Array.from(lv.xScores.subarray(i * A, (i + 1) * A)));
  const map = method === "tsr" ? solve(cross(trimmed, trimmed), cross(trimmed, T)) : solve(cross(Pseen, Pseen), [0, 1, 2].map((a) => [0, 1, 2].map((b) => +(a === b))));
  return lines(query).map((row) => {
    const t = times(row, method === "tsr" ? lv.xRotations : lv.xLoadings, seen); // trimmed scores, or P*'x*
    return yMean + t.reduce((s, v, a) => s + v * map[a].reduce((u, m, b) => u + m * lv.yLoadings[b], 0), 0);
  });
}

// 3) Two errors: extract against the reference, absorbance against the readings hidden
const complete = rmse(Array.from((await pls.predict(known)).values), known.y);
const rows = [];
for (const [pattern, hidden] of [["scattered", spread], ["long-wavelength block", block]]) {
  const query = new pw.Dataset({ ...known, X: known.X.map((v, k) => (hidden.includes(k % p) ? NaN : v)) });
  const row = { pattern };
  for (const missingX of ["tsr", "pmp"]) {
    const rebuilt = await pc.inverseTransform((await pc.transform(query, { missingX })).scores);
    const off = Array.from(rebuilt.X, (v, k) => v - known.X[k]).filter((_, k) => hidden.includes(k % p));
    row[`extract ${missingX}`] = +rmse(plsPredict(query, hidden, missingX), known.y).toFixed(5);
    row[`absorbance ${missingX}`] = +rmse(off, off.map(() => 0)).toFixed(5);
  }
  rows.push(row);
}
table(rows);
const x = (name) => rows.map((r) => r[name].toFixed(5)).join(" / ");
print(`Extract RMSE with 8 readings hidden (scattered / block): TSR ${x("extract tsr")}, PMP ${x("extract pmp")}`);
print(`Times the complete-spectrum error: TSR ${rows.map((r) => (r["extract tsr"] / complete).toFixed(2)).join(" / ")}, PMP ${rows.map((r) => (r["extract pmp"] / complete).toFixed(2)).join(" / ")}`);
print(`Absorbance RMSE of the hidden readings: TSR ${x("absorbance tsr")}, PMP ${x("absorbance pmp")}`);

// 4) Would you release it? The same ten beers, complete; the 30 training beers; every beer predicted once by a model without its group of ten; the training mean
const training = rmse(Array.from((await pls.predict(train)).values), train.y);
const rotated = await pw.crossValidate(pw.pipeline(pw.pls({ components: A })), grid, { method: "venetian", folds: 4 });
print(`Complete spectra ${complete.toFixed(5)}, training beers ${training.toFixed(5)}, rotated groups ${rotated.rmse.toFixed(5)}, training mean ${rmse(Array.from(known.y, () => yMean), known.y).toFixed(5)}`);
```

## Missing readings: did the training imputation work?

PATworks' lesson *beerImputationCheck*: about one reading in nineteen of the calibration beers is hidden by a rule on row and column numbers, so the true values are known. In each of five folds the training gaps are filled by column means and by EM-PCA, after a look at the convergence diagnostics (`converged`, `lastRelativeChange`, `maxAbsImputed` against `maxAbsObserved`). PCA fills the absorbances about 20 times more closely, yet its extract RMSECV is slightly the larger of the two, and neither is worse than on complete spectra: the smaller absorbance error need not give the better prediction, and 40 beers cannot name a winner. The held-out beers keep their gaps and are predicted by TSR, computed here from its definition. The expected numbers are those PATworks prints.

<!-- expect: Hidden absorbances, RMSE: column mean 0\.038102, PCA imputation 0\.001850; EM took 28-62 iterations, converged in every fold -->
<!-- expect: maxIterations 1: converged false, maximum-iterations; last relative update of 0\.0312 -->
<!-- expect: Extract RMSECV, 3 LV: training gaps filled by means 0\.89058, by PCA 0\.93078; complete spectra 0\.93490 -->
<!-- expect: latentDiagnostics of the gapped beers: Q limits 3\.94e-1, 5\.31e-2, 2\.61e-2 for 1-3 LVs -->

```js
const pw = await import("./patworks.js"); await pw.load();
const cal = (await pw.datasets.load("beer")).role("calibration");
const columns = Array.from(cal.axis, (nm, j) => (nm >= 600 && nm <= 1320 && (nm - 600) % 10 === 0 ? j : -1)).filter((j) => j >= 0);
const p = columns.length;
const truth = new pw.Dataset({ ...cal, axis: cal.axis.filter((_, j) => columns.includes(j)), X: Float64Array.from({ length: cal.rows * p }, (_, k) => cal.X[Math.floor(k / p) * cal.cols + columns[k % p]]) });

// 1) A known fault: about one reading in nineteen hidden, by row and column number only
const hidden = (i, j) => (7 * (i + 1) + (j + 1)) % 19 === 0;
const gappy = new pw.Dataset({ ...truth, X: truth.X.map((v, k) => (hidden(Math.floor(k / p), k % p) ? NaN : v)) });

// PLS on complete training rows, then the held-out rows with their gaps by trimmed score regression (TSR):
// the calibration scores T regressed on the trimmed ones T* (a row's observed channels only).
async function predictGapped(train, held) {
  const lv = await (await pw.pipeline(pw.pls({ components: A })).fit(train)).latentVariables();
  const mean = Array.from({ length: p }, (_, j) => train.X.reduce((s, v, k) => (k % p === j ? s + v : s), 0) / train.rows);
  const yMean = train.y.reduce((s, v) => s + v, 0) / train.rows;
  return Array.from({ length: held.rows }, (_, r) => {
    const seen = mean.map((_, j) => j).filter((j) => !Number.isNaN(held.X[r * p + j]));
    const trimmed = (d, i) => Array.from({ length: A }, (_, a) => seen.reduce((s, j) => s + (d.X[i * p + j] - mean[j]) * lv.xRotations[j * A + a], 0));
    const S = Array.from({ length: train.rows }, (_, i) => trimmed(train, i));
    // Least squares of the fitted response (T times the y loadings) on T*: normal equations, 3 x 3.
    const W = Array.from({ length: A }, (_, a) => [...Array.from({ length: A }, (_, b) => S.reduce((s, t) => s + t[a] * t[b], 0)), S.reduce((s, t, i) => s + t[a] * lv.yLoadings.reduce((u, q, b) => u + q * lv.xScores[i * A + b], 0), 0)]);
    for (let c = 0; c < A; c++) for (let o = 0; o < A; o++) if (o !== c) { const f = W[o][c] / W[c][c]; W[o] = W[o].map((v, n) => v - f * W[c][n]); }
    return yMean + trimmed(held, r).reduce((s, t, a) => s + (t * W[a][A]) / W[a][a], 0);
  });
}

// 2) In each fold, fill the training gaps by column means and by EM-PCA, from the training rows only.
// Look at `converged` before using a fill: a fit that stops at maxIterations still returns, with a warning.
const A = 3, K = 5;
const rows = [], sse = [0, 0], squared = [0, 0];
let gaps = 0;
for (let k = 0; k < K; k++) {
  const keep = Array.from({ length: cal.rows }, (_, i) => i).filter((i) => i % K !== k);
  const a = gappy.take(keep), full = truth.take(keep);
  const imputer = await pw.fittedImputer({ strategy: "mean" }).fit(a);
  const byMean = await imputer.transform(a);
  const em = await pw.pca({ numComponents: A, missingX: "em" }).fit(a);
  if (!em.converged) throw new Error(`Check fold ${k + 1} before using its imputed values: ${em.warnings[0]}`);
  const byPca = a.X.slice();
  em.missingEntries.forEach((e, m) => (byPca[e.row * p + e.column] = em.imputedValues[m]));
  const held = gappy.take(Array.from({ length: cal.rows }, (_, i) => i).filter((i) => i % K === k));
  for (const [m, X] of [byMean.X, byPca].entries()) {
    a.X.forEach((v, c) => { if (Number.isNaN(v)) sse[m] += (X[c] - full.X[c]) ** 2; });
    (await predictGapped(new pw.Dataset({ ...a, X }), held)).forEach((v, i) => (squared[m] += (v - held.y[i]) ** 2));
  }
  gaps += em.numMissing;
  rows.push({ fold: k + 1, iterations: em.numIterations, "training gaps": em.numMissing, "max |imputed|": +em.maxAbsImputed.toFixed(4), "max |observed|": +em.maxAbsObserved.toFixed(4), "last change": em.lastRelativeChange.toExponential(1) });
}
table(rows);
print(`Hidden absorbances, RMSE: column mean ${Math.sqrt(sse[0] / gaps).toFixed(6)}, PCA imputation ${Math.sqrt(sse[1] / gaps).toFixed(6)}; EM took ${Math.min(...rows.map((r) => r.iterations))}-${Math.max(...rows.map((r) => r.iterations))} iterations, converged in every fold`);

// 3) A fold that is not allowed to converge says so, with the numbers to judge it by
const cut = await pw.pca({ numComponents: A, missingX: "em", maxIterations: 1 }).fit(gappy);
print(`maxIterations 1: converged ${cut.converged}, ${cut.terminationReason}; ${/last relative update of \S+/.exec(cut.warnings[0])[0]}`);

// 4) Does the better fill predict better? The complete spectra are the control.
const control = await pw.crossValidate(pw.pipeline(pw.pls({ components: A })), truth, { method: "venetian", folds: K });
print(`Extract RMSECV, ${A} LV: training gaps filled by means ${Math.sqrt(squared[0] / cal.rows).toFixed(5)}, by PCA ${Math.sqrt(squared[1] / cal.rows).toFixed(5)}; complete spectra ${control.rmse.toFixed(5)}`);

// 5) Q and T² of gapped beers: with fittedImputerStep() first, latentDiagnostics takes their NaN
const chain = await pw.pipeline(pw.fittedImputerStep(), pw.pls({ components: A })).fit(gappy);
const path = await chain.latentDiagnostics(gappy);
print(`latentDiagnostics of the gapped beers: Q limits ${Array.from(path.qLimit, (v) => v.toExponential(2)).join(", ")} for 1-${A} LVs`);
```

## Cross-validation scored your way, and a grid on spectra with gaps

A 4-LV PLS on SNV spectra cross-validated by the mean absolute error, averaged over the folds, with the strongest beers counted double, and by a score of your own (the largest error); a misspelt option is refused. Then a grid over imputation strategy and component count on spectra with 1 % of the values missing, where a candidate without an imputer fails alone.

<!-- expect: Weighted MAE, mean of folds: 0\.7271 at 4 LV, best at 4 LV; plain RMSECV 1\.1864 -->
<!-- expect: Largest cross-validated error: 5\.1946; per fold 2\.04, 5\.19, 1\.44, 1\.37, 1\.11 -->
<!-- expect: Refused: "agregation" is not an option of crossValidate -->
<!-- expect: Best: median, 3 LV, RMSECV 1\.4453 -->
<!-- expect: Without an imputer: failed \(MATLAB:validators:mustBeFinite\) -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration");
const folds = { method: "venetian", folds: 5 };
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));

// 1) Another metric, weights and mean-fold aggregation; scores is the curve over 1-4 components
const plain = await pw.crossValidate(template, cal, folds);
const strong = cal.y.map((v) => (v > 12 ? 2 : 1));
const mae = await pw.crossValidate(template, cal, { ...folds, scoring: "mae", aggregation: "mean-fold", sampleWeights: strong });
table(Array.from(mae.scores, (v, k) => ({ LV: k + 1, "weighted MAE": +v.toFixed(4), "weighted RMSECV": +mae.rmsecv[k].toFixed(4), "plain RMSECV": +plain.rmsecv[k].toFixed(4) })));
print(`Weighted MAE, mean of folds: ${mae.score.toFixed(4)} at 4 LV, best at ${mae.bestComponents} LV; plain RMSECV ${plain.rmse.toFixed(4)}`);

// 2) A score of your own, and a misspelt option
const largest = await pw.crossValidate(template, cal, { ...folds, scoring: (t, p) => Math.max(...t.map((v, i) => Math.abs(v - p[i]))) });
print(`Largest cross-validated error: ${largest.score.toFixed(4)}; per fold ${Array.from(largest.foldScores, (v) => v.toFixed(2)).join(", ")}`);
const typo = await pw.crossValidate(template, cal, { ...folds, agregation: "mean-fold" }).catch((e) => e);
print(`Refused: ${typo.message}`);

// 3) Gaps: the imputer's strategy as a grid setting, refitted in every training fold
const gappy = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X, (v, k) => (k % 97 === 3 ? NaN : v)) });
const grid = [...pw.parameterGrid({ strategy: ["mean", "median"], components: [2, 3, 4] }), { strategy: "none", components: 4 }];
const search = await pw.gridSearch((p) => pw.pipeline(...(p.strategy === "none" ? [] : [pw.fittedImputerStep({ strategy: p.strategy })]), pw.pls({ components: p.components })), grid, gappy, folds);
table(search.results.map((r) => ({ ...r.parameters, RMSECV: r.score === null || Number.isNaN(r.score) ? "" : +r.score.toFixed(4), status: r.status })));
print(`Best: ${search.bestParameters.strategy}, ${search.bestParameters.components} LV, RMSECV ${search.bestScore.toFixed(4)}`);
const last = search.results.at(-1);
print(`Without an imputer: ${last.status} (${last.errorId})`);
```

## The model as a Python file

The beer model (SNV + 4 LV) as Python source with its applicability limits, and a bundle whose `verify.py` repeats the 20 test beers. The script prints what is in it; `print(bundle["Calibration.py"])` prints the source itself. Only the probes' spectra are in the bundle, no calibration row.

<!-- expect: Calibration\.py: \d+ kB, 926 values in, 1 out -->
<!-- expect: limits at 95 % of 40 calibration beers: T2 11\.70 \(F-prediction\), Q [\d.e-]+ \(Jackson-Mudholkar\), leverage [\d.]+ \(calibration-percentile\) -->
<!-- expect: the page has the same T2 and Q limits: true -->
<!-- expect: files: Calibration\.py, verify\.py, reference\.tsv, manifest\.json, README\.md -->
<!-- expect: def predict\(row\): -->
<!-- expect: refused: Step 1 \(FeatureModeScaler\) cannot be exported -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);

const { files: bundle, report } = await pw.exportBundle(fitted, test, { calibration: cal, modelID: "beer-snv-4lv" });
const source = bundle["Calibration.py"], d = report.domain;
print(`Calibration.py: ${Math.round(source.length / 1000)} kB, ${report.numFeaturesIn} values in, ${report.numOutputs} out`);
print(`limits at ${100 * d.confidence} % of ${d.calibrationRows} calibration beers: T2 ${d.t2Limit.toFixed(2)} (${d.t2LimitRule}), Q ${d.qLimit.toExponential(2)} (${d.qLimitRule}), leverage ${d.leverageLimit.toFixed(3)} (${d.leverageLimitRule})`);
const { limits } = await fitted.diagnostics(test);
print(`the page has the same T2 and Q limits: ${limits.t2 === d.t2Limit && limits.q === d.qLimit}`);
print(`files: ${Object.keys(bundle).join(", ")}`);
print("In Python: import Calibration; Calibration.assess(row)   Verify: python3 verify.py");
print(source.split("\n").filter((line) => line.startsWith("def ")).join("\n"));

// A step without a Python form is refused by name, never skipped
const other = await pw.pipeline(pw.featureModeScale({ mode: 1 }), pw.pls({ components: 4 })).fit(cal);
await pw.exportModel(other).catch((e) => print(`refused: ${e.message}`));
fitted.dispose(); other.dispose();
```

## Which predictions to trust

New spectra predicted by an SNV + PLS model, each with the checks it fails: T² or Q above the model's 95 % limits, or a prediction outside the range of the calibration's references (what the *Monitoring* view's prediction card shows, and `patworks.app.Predict`). The new rows are the 20 test beers, one of them with a band the calibration never had, and a spectrum extrapolated past the strongest beer. The band is caught by Q; the extrapolation by all three.

<!-- expect: 7 of 22 flagged -->
<!-- expect: perturbed: 7\.50 \(Q\)\nextrapolated: 41\.28 \(T², Q, range\) -->
<!-- expect: RMSEP 0\.7922 \(expect 0\.7922\), bias 0\.0043, SEP 0\.8127, R² 0\.8946, SD/RMSEP 3\.161 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const p = cal.cols, high = cal.y.indexOf(Math.max(...cal.y)), low = cal.y.indexOf(Math.min(...cal.y));

// The new rows: 20 test beers, a test beer with a band at 1200 nm, and an extrapolated spectrum (no references for the two)
const band = Array.from(cal.axis, (nm, j) => test.X[j] + 0.3 * Math.exp(-(((nm - 1200) / 15) ** 2)));
const beyond = Array.from(cal.axis, (_, j) => cal.X[high * p + j] + 1.5 * (cal.X[high * p + j] - cal.X[low * p + j]));
const fresh = new pw.Dataset({
  ...test, X: Float64Array.from([...test.X, ...band, ...beyond]), y: Float64Array.from([...test.y, NaN, NaN]),
  ids: [...test.ids, "perturbed", "extrapolated"], roles: Array(22).fill("test"), sourceRows: [...Array(22).keys()],
});

const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
const predicted = (await fitted.predict(fresh)).values;
const d = await fitted.diagnostics(fresh, { confidence: 0.95 });
const [min, max] = [Math.min(...cal.y), Math.max(...cal.y)];
const flagged = d.rows.flatMap((row, i) => {
  const why = [row.t2 > d.limits.t2 && "T²", row.q > d.limits.q && "Q", (predicted[i] < min || predicted[i] > max) && "range"].filter(Boolean);
  return why.length ? [`${row.id}: ${predicted[i].toFixed(2)} (${why.join(", ")})`] : [];
});
print(`${flagged.length} of ${fresh.rows} flagged`);
print(flagged.join("\n"));

// Accuracy, from the rows with a reference
const known = [...fresh.ids.keys()].filter((i) => Number.isFinite(fresh.y[i]));
const [s] = (await pw.regressionStatistics(known.map((i) => fresh.y[i]), known.map((i) => predicted[i]))).summary;
print(`RMSEP ${s.rmse.toFixed(4)} (expect 0.7922), bias ${s.bias.toFixed(4)}, SEP ${s.sep.toFixed(4)}, R² ${s.r2.toFixed(4)}, SD/RMSEP ${s.rpd.toFixed(3)}`);
```

## Compare recipes by PLS and PCR, the number of components by van der Voet

What the page's *Compare preprocessing and models* does, for recipes of your
own: every candidate cross-validated on the same folds, its number of
components by the lowest RMSECV and by the van der Voet rule (the fewest whose
errors are not significantly larger), with RMSEC, R²CV, bias and RPDCV.

<!-- expect: Lowest RMSECV: SNV \+ SG1, PLS, 4 LV: RMSECV 0\.8820, RPDCV 2\.76 -->
<!-- expect: none, PLS: 9 LV by lowest RMSECV, 3 LV by van der Voet \(p = 0\.0145, 0\.0005, 0\.4120\) -->
<!-- expect: In pairs of replicates: 1 LV \(20 units, p = 0\.0610\) -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration");

const recipes = { none: [], SNV: [pw.snv()], "SNV + SG1": [pw.snv(), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })] };
const models = { PLS: pw.pls({ components: 10, scale: false }), PCR: pw.pcr({ components: 10, scale: false }) };

// The fewest components whose errors are not significantly larger than at the lowest RMSECV.
// Rows of one group (replicates, a batch) are one unit: pass one label per row.
async function vanDerVoet(cv, y, groups) {
  const p = [];
  let units = null;
  for (let k = 1; k < cv.bestComponents; k++) {
    const t = await pw.randomizationTest(y, cv.outOfFold[k - 1], cv.outOfFold[cv.bestComponents - 1], { tail: "left", ...(groups ? { groups } : {}) });
    p.push(t.pValue.toFixed(4));
    units = t.numUnits;
    if (t.pValue >= 0.05) return { components: k, p, units };
  }
  return { components: cv.bestComponents, p, units };
}

const board = [], curves = {};
for (const [model, step] of Object.entries(models)) {
  for (const [recipe, steps] of Object.entries(recipes)) {
    const cv = (curves[`${recipe}, ${model}`] = await pw.crossValidate(pw.pipeline(...steps, step), cal, { method: "venetian", folds: 5 }));
    const k = cv.bestComponents;
    const s = (await pw.regressionStatistics(cal.y, cv.outOfFold[k - 1])).summary[0];
    const v = await vanDerVoet(cv, cal.y);
    board.push({ recipe, model, components: k, RMSECV: s.rmse, RMSEC: cv.rmsec[k - 1], R2CV: s.r2, bias: s.bias, RPDCV: s.rpd, "van der Voet": v.components, p: v.p.join(", ") });
  }
}
board.sort((a, b) => a.RMSECV - b.RMSECV);
table(board.map((r) => Object.fromEntries(Object.entries(r).map(([key, v]) => [key, typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(4) : v]))));
const top = board[0];
print(`Lowest RMSECV: ${top.recipe}, ${top.model}, ${top.components} LV: RMSECV ${top.RMSECV.toFixed(4)}, RPDCV ${top.RPDCV.toFixed(2)}`);
const raw = board.find((r) => r.recipe === "none" && r.model === "PLS");
print(`none, PLS: ${raw.components} LV by lowest RMSECV, ${raw["van der Voet"]} LV by van der Voet (p = ${raw.p})`);

// If each two rows were scans of one specimen, their signs would have to flip together
const pairs = Array.from({ length: cal.rows }, (_, i) => `specimen ${i >> 1}`);
const byPair = await vanDerVoet(curves["none, PLS"], cal.y, pairs);
print(`In pairs of replicates: ${byPair.components} LV (${byPair.units} units, p = ${byPair.p.join(", ")})`);
```

## Open a recipe

A recipe (the page's *Export*, or `pw.recipe()`) is text that `pw.openRecipe` turns into a pipeline again. Here one is written, opened and fitted: the RMSEP is that of the page's SNV and 4-LV model. To open your own, attach the file: `pw.openRecipe(files["name.json"])`. The window is not a step, so it is applied to the data first; `r.cv` holds the folds. A recipe that would not run exactly as it says is refused, with the step written out.

<!-- expect: SNV \+ pls1, 400-2250 nm: RMSECV 1\.1864, RMSEP 0\.7922 -->
<!-- expect: RECIPE_NOT_EXACT: Step 1 \(SavGol\) .*the file does not give Derivative, which would be 0 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");

const template = pw.pipeline(pw.step("SNV"), pw.pls({ components: 4 }));
const text = JSON.stringify(pw.recipe({ study: beer, window: [400, 2250], template, validation: { method: "venetian", folds: 5 } }));

const r = pw.openRecipe(text);
const data = beer.window(...r.window);
const cal = data.role("calibration"), test = data.role("test");
const cv = await pw.crossValidate(r.template, cal, r.cv);
const fitted = await r.template.fit(cal);
const { rmse } = await pw.evaluate(test, await fitted.predict(test));
print(`${r.recipe.steps.map((s) => s.op).join(" + ")}, ${r.window.join("-")} nm: RMSECV ${cv.rmse.toFixed(4)}, RMSEP ${rmse.toFixed(4)}`);
r.notes.forEach((note) => print(note));

// Typed by hand, with an option left out
const typed = { schema: "patworks.recipe", version: 1, steps: [{ op: "SavGol", version: 1, Window: 9, PolyOrder: 2 }, { op: "pls1", version: 1, components: 4, center: true, scale: false }] };
try { pw.openRecipe(JSON.stringify(typed)); } catch (error) { print(`${error.code}: ${error.message}`); }
```

## Different treatments side by side: two regions, scores beside bands

One preprocessing chain treats every wavelength alike. `pw.columnTransformer` gives each region its own steps, `pw.featureUnion` puts several treatments of the same spectra side by side, and both can hold `pw.pca()` scores and band areas. Every branch that learns (MSC's reference, the scores, the scaling) is refitted in every training fold. The joined features no longer all stand at a wavelength, so the fitted model names them, and VIP is read per feature. A wide or strong branch outweighs a narrow one in PLS: scale behind the union, as the last pipeline does.

<!-- expect: SNV, all wavelengths +RMSECV 1\.1864  RMSEP 0\.7922 -->
<!-- expect: Two regions, two treatments +RMSECV 0\.1969  RMSEP 0\.1903 -->
<!-- expect: Largest difference from fold 1 fitted by hand: 0\n -->
<!-- expect: Highest VIP: bands__Band1_ -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const pls = (components) => pw.pls({ components });
const bands = () => pw.spectralBandFeatures({ bands: [[1150, 1250], [1650, 1750]], measures: ["area", "height"] });

const pipelines = {
  "SNV, all wavelengths": pw.pipeline(pw.snv(), pls(4)),
  // Each region by its range in nm: MSC on the first, a derivative on the second; the rest is dropped.
  "Two regions, two treatments": pw.pipeline(pw.columnTransformer([
    ["short", pw.msc(), { start: 1100, end: 1500 }],
    ["long", pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), { start: 1600, end: 1800 }],
  ]), pw.standardScale(), pls(4)),
  // Four band measures beside three principal component scores, on one scale.
  "Bands beside scores": pw.pipeline(pw.featureUnion([
    ["bands", bands()],
    ["scores", [pw.snv(), pw.pca({ numComponents: 3 })]],
  ]), pw.standardScale(), pls(4)),
};
const split = { method: "venetian", folds: 5 };
for (const [name, template] of Object.entries(pipelines)) {
  const cv = await pw.crossValidate(template, cal, split);
  const fitted = await template.fit(cal);
  const { rmse } = await pw.evaluate(test, await fitted.predict(test));
  print(`${name.padEnd(28)} RMSECV ${cv.rmsecv[3].toFixed(4)}  RMSEP ${rmse.toFixed(4)}  ${fitted.features.length} features`);
  fitted.dispose();
}

// What the cross-validation did in fold 1: everything fitted without those rows.
const last = pipelines["Bands beside scores"];
const cv = await pw.crossValidate(last, cal, split);
const held = [...cal.ids.keys()].filter((i) => cv.foldIds[i] === cv.foldIds[0]);
const fold = await last.fit(cal.take([...cal.ids.keys()].filter((i) => !held.includes(i))));
const { values } = await fold.predict(cal.take(held));
print(`Largest difference from fold 1 fitted by hand: ${Math.max(...held.map((row, k) => Math.abs(values[k] - cv.predictions.values[row])))}`);
fold.dispose();

// VIP per feature, by name: a score belongs to no wavelength.
const model = await last.fit(cal);
const vip = await model.vip();
table(model.features.map((f, k) => ({ feature: f.name, branch: f.branch, VIP: +vip.scores[k].toFixed(2), coefficient: +model.coef[k].toFixed(3) })));
print(`Highest VIP: ${vip.names[vip.scores.indexOf(Math.max(...vip.scores))]}`);
```

## A screen for classes

`pw.screenPLSDA` tries every combination of preprocessing stages before PLS-DA, with each number of components, on the same stratified folds. It ranks them by the balanced error (each class counts alike, however few rows it has) and by the overfit ratio, and takes the fewest components in the sweet spot. The lowest error of 60 tries is partly luck, so the chosen model is judged on the test beers, which the screen never saw. The classes are made up from the extract.

<!-- expect: Screened 12 pipelines x 5 LV counts = 60 PLS-DA models \(60 passed\), 3 classes\. -->
<!-- expect: Folds: 5, .* in every training set -->
<!-- expect: Chosen: .*; cross-validated balanced error 0\.[0-9]+, on the test beers 0\.[0-9]+ -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = pw.datasets.withClasses(await pw.datasets.load("beer"),
  (row) => (row.reference < 10.6 ? "weak" : row.reference < 11.5 ? "middle" : "strong"), { name: "extract class" });
const cal = beer.role("calibration"), test = beer.role("test");

const stages = {
  region: [null, pw.selectRange({ start: 1100, end: 1328 })],
  scatter: [null, pw.snv(), pw.msc()],
  // A composite is a stage option like any other step.
  shape: [null, pw.featureUnion([["raw", "passthrough"], ["slope", pw.savgol({ window: 11, polyOrder: 2, derivative: 1 })]])],
};
const screen = await pw.screenPLSDA(stages, [1, 2, 3, 4, 5], cal);
print(screen.summary);
const best = screen.models[screen.bestModelId];
const training = [...new Set(screen.foldIds)].map((f) => new Set(cal.classes.filter((_, i) => screen.foldIds[i] !== f)).size);
print(`Folds: ${screen.numFolds}, ${Math.min(...training)} classes in every training set`);
table(screen.models.filter((m) => m.rank !== null && m.rank <= 5).sort((a, b) => a.rank - b.rank)
  .map((m) => ({ rank: m.rank, recipe: m.recipe, LV: m.numComponents, "balanced error": +m.balancedErrorCV.toFixed(3), ratio: +m.ratio.toFixed(2), sweetSpot: m.inSweetSpot })));
const scored = await pw.evaluate(test, await screen.bestEstimator.predict(test));
print(`Chosen: ${best.recipe}, ${best.numComponents} LV; cross-validated balanced error ${best.balancedErrorCV.toFixed(3)}, on the test beers ${(1 - scored.balancedAccuracy).toFixed(3)}`);
```

## Repeat Raman scans: cosmic rays

`pw.removeCosmicRays` compares repeat scans of the same material and repairs what only one of them shows, so a narrow band stays. It needs `groups` (which rows are scans of one material) and the noise of the detector in counts. The scans are made up, because beer has no repeats: three cosmic-ray channels are added to two of them. When you go on to a model, make the materials the groups of the repaired dataset and validate with `{ method: "groups" }`: repaired scans of one material share values and must not be in different folds.

<!-- expect: a1: replaced at 700 \(1 channel\) -->
<!-- expect: a2: replaced at 1400 \(2 channels\) -->
<!-- expect: noise ratio 1\.016 .*top of the 1000 cm-1 band changed by 0 counts -->

```js
const pw = await import("./patworks.js"); await pw.load();
// Two scans of one material. Three cosmic-ray channels are added; the narrow band must stay.
const p = 300, axis = Float64Array.from({ length: p }, (_, j) => 400 + 5 * j);
const frac = (k) => { const v = Math.sin(k * 12.9898) * 43758.5453; return v - Math.floor(v); };
const noise = (k) => Math.sqrt(-2 * Math.log(1 - frac(2 * k + 1))) * Math.cos(2 * Math.PI * frac(2 * k + 2));
const X = new Float64Array(2 * p);
[1, 0.95].forEach((power, i) => axis.forEach((v, j) => {
  const counts = power * (2000 + 8000 * Math.exp(-(((v - 1000) / 12) ** 2)) + 3000 * Math.exp(-(((v - 1450) / 20) ** 2)));
  X[i * p + j] = counts + Math.sqrt(counts + 25) * noise(j + i * p);
}));
X[60] += 2500; X[p + 200] += 1800; X[p + 201] += 900;
const scans = new pw.Dataset({ name: "Raman pair", axis, axisName: "Raman shift", axisUnit: "cm-1", responseName: "", responseUnit: "", X, y: new Float64Array(2).fill(NaN), ids: ["a1", "a2"], roles: ["calibration", "calibration"], sourceRows: [0, 1], source: {} });
const fix = await pw.removeCosmicRays(scans, { groups: ["a", "a"], gain: 1, readNoise: 5 });
for (const e of fix.events) print(`${e.id}: ${e.action} at ${e.firstAxis} (${e.width} channel${e.width > 1 ? "s" : ""})`);
const top = Math.max(...[120, p + 120].map((k) => Math.abs(fix.dataset.X[k] - X[k])));
print(`noise ratio ${fix.scans[0].noiseRatio.toFixed(3)} (near 1 when gain and readNoise are right); top of the 1000 cm-1 band changed by ${top} counts`);

// One scan over all channels: where its score is over the limit of 5.
const seen = fix.inspect(1);
table([199, 200, 201, 202].map((j) => ({ shift: axis[j], counts: Math.round(X[p + j]), limit: Math.round(seen.limit[j]), score: +seen.score[j].toFixed(1), flagged: seen.flagged[j] === 1, "after repair": Math.round(fix.dataset.X[p + j]) })));
```

## Raman scans from one table: repair, then average

The way from a file of repeat scans to one spectrum per sample. The table repeats each sample's id; `{ repeatedIds: "number" }` numbers the scans and keeps the id as the column `SampleID`, which `removeCosmicRays` takes as its `groups` and `average` as its `by`. The scans are made up, with one cosmic ray in each of two of them. The order matters: averaging first would spread the ray over the mean.

<!-- expect: scans: A#1, A#2, A#3, B#1, B#2, B#3 -->
<!-- expect: A#2: replaced at 700 -->
<!-- expect: B#3: replaced at 1400 -->
<!-- expect: averaged: A \(3 scans\), B \(3 scans\) -->
<!-- expect: at 700 cm-1, over the ray-free mean: averaged without repair [0-9]{3,4} counts, after repair -?[0-9]{1,2} counts -->

```js
const pw = await import("./patworks.js"); await pw.load();
const axis = Array.from({ length: 300 }, (_, j) => 400 + 5 * j);
const frac = (k) => { const v = Math.sin(k * 12.9898) * 43758.5453; return v - Math.floor(v); };
const noise = (k) => Math.sqrt(-2 * Math.log(1 - frac(2 * k + 1))) * Math.cos(2 * Math.PI * frac(2 * k + 2));
const signal = (height) => axis.map((v) => 2000 + height * Math.exp(-(((v - 1000) / 12) ** 2)) + 3000 * Math.exp(-(((v - 1450) / 20) ** 2)));

// 1. The file: two samples with three scans each, the id repeated
const rows = [["A", 8000], ["B", 5000]].flatMap(([id, height], s) => [0, 1, 2].map((scan) =>
  [id, ...signal(height).map((c, j) => Math.round(c + Math.sqrt(c + 25) * noise(j + 300 * (3 * s + scan))))]));
const clean = rows[0][61] / 3 + rows[1][61] / 3 + rows[2][61] / 3; // sample A at 700, before the ray
rows[1][61] += 2500; rows[5][201] += 1800;
const text = [["SampleID", ...axis], ...rows].map((row) => row.join(",")).join("\n");
const scans = pw.datasets.fromTable(text, { axisName: "Raman shift", axisUnit: "cm-1", repeatedIds: "number" });
print(`scans: ${scans.ids.join(", ")}`);

// 2. Repair each scan by the others of its sample
const fix = await pw.removeCosmicRays(scans, { groups: "SampleID", gain: 1, readNoise: 5 });
for (const e of fix.events) print(`${e.id}: ${e.action} at ${e.firstAxis}`);

// 3. One spectrum per sample
const mean = fix.dataset.average({ by: "SampleID" });
print(`averaged: ${mean.ids.map((id, i) => `${id} (${mean.column("NumReplicates").text(i)} scans)`).join(", ")}`);
const unrepaired = scans.average({ by: "SampleID" });
print(`at 700 cm-1, over the ray-free mean: averaged without repair ${Math.round(unrepaired.X[60] - clean)} counts, after repair ${Math.round(mean.X[60] - clean)} counts`);

// 4. As a file: a button in the output saves it, and Open spectra… reads it once it has reference values
save("average.csv", pw.datasets.toCSV(mean));
```

## The noise of a Raman detector

`pw.removeCosmicRays` needs the noise of the detector, and it can be measured. `pw.estimateDetectorNoise` takes dark scans for the read noise, and repeat scans at several laser powers for the gain. Its result is the `noiseModel` of `pw.removeCosmicRays`.

<!-- expect: read variance 35\.02 \+- 1\.60 counts\^2 \(true 36\) -->
<!-- expect: gain 1\.893 \+- 0\.062 counts per electron \(true 2\) -->

```js
const pw = await import("./patworks.js"); await pw.load();
// Six dark scans give the read noise; repeats at three laser powers give the gain.
const q = 200;
const frac = (k) => { const v = Math.sin(k * 12.9898) * 43758.5453; return v - Math.floor(v); };
const noise = (k) => Math.sqrt(-2 * Math.log(1 - frac(2 * k + 1))) * Math.cos(2 * Math.PI * frac(2 * k + 2));
const darks = { rows: 6, cols: q, X: Float64Array.from({ length: 6 * q }, (_, k) => 300 + 6 * noise(5000 + k)) };
const levels = [500, 2000, 8000];
const lit = { rows: 12, cols: q, X: Float64Array.from({ length: 12 * q }, (_, k) => {
  const electrons = (levels[Math.floor(k / q / 4)] * (1 + 0.3 * Math.sin((k % q) / 20))) / 2;
  return 300 + 2 * (electrons + Math.sqrt(electrons) * noise(20000 + k)) + 6 * noise(50000 + k);
}) };
const dark = await pw.estimateDetectorNoise(darks);
const light = await pw.estimateDetectorNoise(lit, { method: "photonTransfer", groups: Array.from({ length: 12 }, (_, i) => `power ${1 + Math.floor(i / 4)}`), dark: dark.meanDark, readVariance: dark.readVariance });
print(`read variance ${dark.readVariance.toFixed(2)} +- ${dark.readVarianceSE.toFixed(2)} counts^2 (true 36)`);
print(`gain ${light.gain.toFixed(3)} +- ${light.gainSE.toFixed(3)} counts per electron (true 2); warnings: ${light.warnings.length}`);
// Then: const fix = await pw.removeCosmicRays(scans, { groups, noiseModel: light });
```

## A measured background: glass in front of the sample

`pw.backgroundFit` takes a measured spectrum of the glass, the container or the solvent and finds how much of it is in each scan, beside a smooth baseline. It is a step like any other: `pw.pipeline(pw.backgroundFit({ background: glass }), pw.snv(), pw.pls({ components: 3 }))`, and `background` can be a dataset with the scan of the empty vial. The scans are made up, because beer has no glass scan. The amounts come out about 0.04 too low: the glass spectrum is broad, and the baseline takes a part of it. What is left of the peak is what counts for a model. `background` must have one value for each variable that reaches the step.

<!-- expect: amount of glass found: 0\.37, 0\.77, 1\.16, 1\.55 -->

```js
const pw = await import("./patworks.js"); await pw.load();
// Glass in front of the sample: how much of its spectrum is in each scan?
const p = 400, axis = Float64Array.from({ length: p }, (_, j) => -1 + (2 * j) / (p - 1));
const frac = (k) => { const v = Math.sin(k * 12.9898) * 43758.5453; return v - Math.floor(v); };
const noise = (k) => Math.sqrt(-2 * Math.log(1 - frac(2 * k + 1))) * Math.cos(2 * Math.PI * frac(2 * k + 2));
const glass = Array.from(axis, (x) => Math.exp(-(((x + 0.2) / 0.5) ** 2)) + 0.3 * Math.exp(-(((x - 0.5) / 0.15) ** 2)));
const amounts = [0.4, 0.8, 1.2, 1.6];
const X = Float64Array.from({ length: 4 * p }, (_, k) => {
  const i = Math.floor(k / p), x = axis[k % p];
  return (1 + 0.1 * i) * Math.exp(-(((x - 0.3) / 0.02) ** 2)) + amounts[i] * glass[k % p] + 0.1 + 0.05 * x + 0.005 * noise(k);
});
const spectra = new pw.Dataset({ name: "behind glass", axis, axisName: "shift", axisUnit: "", responseName: "", responseUnit: "", X, y: Float64Array.from([1, 1.1, 1.2, 1.3]), ids: ["1", "2", "3", "4"], roles: Array(4).fill("calibration"), sourceRows: [0, 1, 2, 3], source: {} });
const step = await pw.fitStep(pw.backgroundFit({ background: glass, order: 2 }), spectra);
const { scale } = await step.details(spectra);
print(`amount of glass found: ${scale.map((s) => s[0].toFixed(2)).join(", ")} (put in: ${amounts.join(", ")})`);
const clean = await step.transform(spectra);
plot.line({ x: Array.from(axis), ys: [Array.from(X.subarray(0, p)), Array.from(clean.X.subarray(0, p))], names: ["measured", "glass and baseline removed"], xLabel: "shift", title: "Scan 1" });
```

## BEADS: the weights are in the units of the data

`pw.beads` divides a spectrum into a smooth baseline, sharp peaks and noise. Its three weights (`lambdas`) are compared with the spectra themselves. The defaults suit peaks of a height of about 10; on a peak of 1 they take a part of it, and on counts they are far too small and background stays. About 0.04, 0.4 and 0.32 times the height of the spectra is a good start. `pw.fitStep(...).warnings` says when the first weight is too small; a pipeline does not. Nothing says when the weights are too large: if you divide the spectra by their height, take `[0.04, 0.4, 0.32]` too, not the defaults or the weights of the counts. With `filterOrder: 2`, a very low `cutoff` or counts, take `solver: "pcg"`.

<!-- expect: weights 0\.4, 4, 3\.2: peak top 0\.842 of 1 -->
<!-- expect: weights 0\.04, 0\.4, 0\.32: peak top 0\.950 of 1 -->

```js
const pw = await import("./patworks.js"); await pw.load();
// BEADS on a peak of height 1. Its weights are in the units of the data: too large and the peak goes with the background.
const p = 800, axis = Float64Array.from({ length: p }, (_, j) => j);
const frac = (k) => { const v = Math.sin(k * 12.9898) * 43758.5453; return v - Math.floor(v); };
const noise = (k) => Math.sqrt(-2 * Math.log(1 - frac(2 * k + 1))) * Math.cos(2 * Math.PI * frac(2 * k + 2));
const X = axis.map((i) => Math.exp(-(((i - 250) / 5) ** 2)) + 0.7 * Math.exp(-(((i - 520) / 8) ** 2)) + 0.6 + 0.5 * Math.sin((Math.PI * i) / 800) + 0.01 * noise(i));
const one = new pw.Dataset({ name: "one spectrum", axis, axisName: "channel", axisUnit: "", responseName: "", responseUnit: "", X, y: Float64Array.of(NaN), ids: ["1"], roles: ["calibration"], sourceRows: [0], source: {} });
for (const lambdas of [[0.4, 4, 3.2], [0.04, 0.4, 0.32]]) {
  const step = await pw.fitStep(pw.beads({ lambdas }), one);
  const clean = await step.transform(one);
  print(`weights ${lambdas.join(", ")}: peak top ${clean.X[250].toFixed(3)} of 1`);
}
```

## VSN: scatter correction that leaves the bands of the chemistry out

`pw.vsn` is an SNV that first finds which variables carry only gain and offset. A band that changes with the chemistry then no longer shifts the whole spectrum. It learns from the calibration spectra, so a pipeline fits it again in every fold, and it draws at random: on noisy spectra try a second `seed`, and raise `numCouples` if the result changes. `pw.fitStep(...).properties.Weights` shows which variables count.

<!-- expect: weight in the band 0\.000, elsewhere 1\.000 -->
<!-- expect: band height against chemistry: r = 0\.6300 raw, 1\.0000 after VSN -->

```js
const pw = await import("./patworks.js"); await pw.load();
// Eight spectra with their own gain and offset; one band carries the chemistry. VSN finds the variables to leave out of the correction.
const p = 60, axis = Float64Array.from({ length: p }, (_, j) => j);
const chemistry = [0.1, 0.5, 0.3, 0.7, 0.2, 0.6, 0.4, 0.8];
const X = Float64Array.from({ length: 8 * p }, (_, k) => {
  const i = Math.floor(k / p), j = k % p;
  return (0.8 + 0.1 * i) * (1 + 0.5 * Math.cos(j / 8) + 0.01 * j + 0.2 * chemistry[i] * Math.exp(-(((j - 45) / 3) ** 2))) + 0.05 * i;
});
const spectra = new pw.Dataset({ name: "gain and offset", axis, axisName: "variable", axisUnit: "", responseName: "chemistry", responseUnit: "", X, y: Float64Array.from(chemistry), ids: chemistry.map((_, i) => String(i + 1)), roles: Array(8).fill("calibration"), sourceRows: chemistry.map((_, i) => i), source: {} });
const step = await pw.fitStep(pw.vsn(), spectra);
const w = step.properties.Weights;
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const r = (a, b) => { const x = mean(a), y = mean(b); return a.reduce((s, v, i) => s + (v - x) * (b[i] - y), 0) / Math.sqrt(a.reduce((s, v) => s + (v - x) ** 2, 0) * b.reduce((s, v) => s + (v - y) ** 2, 0)); };
const at45 = (M) => chemistry.map((_, i) => M[i * p + 45]);
print(`weight in the band ${mean(w.slice(43, 48)).toFixed(3)}, elsewhere ${mean(w.slice(0, 30)).toFixed(3)}`);
print(`band height against chemistry: r = ${r(at45(X), chemistry).toFixed(4)} raw, ${r(at45((await step.transform(spectra)).X), chemistry).toFixed(4)} after VSN`);
```

## Support vector machines: a curved relation, and a boundary around the calibration

`pw.svr()` on the scores of a PCA, its penalty chosen by cross-validation, beside PLS at its best on the same folds. Both RMSECV are the best of several tries, so only samples kept aside can decide: here SVR has the lower RMSECV, and PLS the lower error on the test samples. Then `pw.oneClassSvm()`, which needs no reference values: with the automatic width of the kernel the boundary is so narrow that five good test samples lie outside; three times as wide, none does, and with a bent baseline added all do.

<!-- expect: PLS: 7 components, RMSECV 1\.0892, RMSEP 0\.7758 -->
<!-- expect: SVR: penalty 100, RMSECV 0\.9659, RMSEP 0\.8771 -->
<!-- expect: three times as wide: 2 of 40 calibration, 0 of 20 test samples outside; 20 of 20 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = await pw.datasets.load("beer");
const cal = beer.role("calibration"), test = beer.role("test");
const folds = { method: "venetian", folds: 5 };
const rmsep = async (fitted) => (await pw.evaluate(test, await fitted.predict(test))).rmse.toFixed(4);

// 1) PLS with the number of components of the lowest RMSECV, and SVR on six scores with the best of four penalties
const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 10 })), cal, folds);
const pls = await pw.pipeline(pw.snv(), pw.pls({ components: cv.bestComponents })).fit(cal);
print(`PLS: ${cv.bestComponents} components, RMSECV ${Math.min(...cv.rmsecv).toFixed(4)}, RMSEP ${await rmsep(pls)}`);
const search = await pw.gridSearch(
  ({ boxConstraint }) => pw.pipeline(pw.snv(), pw.pca({ numComponents: 6 }), pw.svr({ boxConstraint })),
  { boxConstraint: [1, 10, 100, 1000] }, cal, folds,
);
print(`SVR: penalty ${search.bestParameters.boxConstraint}, RMSECV ${search.bestScore.toFixed(4)}, RMSEP ${await rmsep(search.bestEstimator)}`);

// 2) A boundary around the calibration spectra: which samples are outside?
const fit = (options) => pw.pipeline(pw.snv(), pw.pca({ numComponents: 4 }), pw.oneClassSvm(options)).fit(cal);
const outside = async (detector, data) => (await detector.predict(data)).labels.filter((label) => label === -1).length;
const [low, high] = [cal.axis[0], cal.axis[cal.cols - 1]];
const tilted = new pw.Dataset({ ...test, X: test.X.map((v, i) => v + 0.6 * ((test.axis[i % test.cols] - low) / (high - low)) ** 2) });
const narrow = await fit({ nu: 0.05 });
const width = narrow.details.fittedKernelScale;
for (const [name, detector] of [["automatic width", narrow], ["three times as wide", await fit({ nu: 0.05, kernelScale: 3 * width })]]) {
  print(`${name}: ${await outside(detector, cal)} of ${cal.rows} calibration, ${await outside(detector, test)} of ${test.rows} test samples outside; ${await outside(detector, tilted)} of ${tilted.rows} with a bent baseline added`);
}
```

## Support vector classification: three classes that touch

The low/medium/high extract classes once more, on the scores of a PCA, where they touch each other. `pw.svmda()` draws a boundary between each two of them, straight or curved, at three prices for samples on the wrong side; each is judged on the same folds, and with them LDA and PLS-DA. The winner of so many tries need not be the best on samples kept aside: here the straight boundary at the lowest price is. Then what a fitted one gives for the test beers: the votes of the three machines, the probabilities, and the samples whose most probable class is not their label. One or two test beers lie so near a boundary that the last steps of the solver decide on them: with `tolerance: 1e-8` the winner names 13 of 20, and every label is the most probable class.

<!-- expect: chosen by cross-validation: rbf, price 10: 29 of 40, then 14 of 20 test beers -->
<!-- expect: linear, price 1: 26 of 40, then 16 of 20 -->
<!-- expect: LDA 26 of 40, then 12 of 20; PLS-DA at best 19 of 40, then 7 of 20 -->
<!-- expect: another class is more probable than the label for 1 of 20 -->

```js
const pw = await import("./patworks.js"); await pw.load();
const beer = pw.datasets.withClasses(await pw.datasets.load("beer"),
  (row) => (row.reference < 10.6 ? "low" : row.reference < 11.5 ? "medium" : "high"), { name: "extract class" });
const cal = beer.role("calibration"), test = beer.role("test");
const right = ({ labels }, data) => labels.filter((label, i) => label === data.classes[i]).length;
const judge = async (...steps) => {
  const template = pw.pipeline(pw.snv(), ...steps);
  const inside = right((await pw.crossValidate(template, cal, { method: "venetian", folds: 5 })).predictions, cal);
  const fitted = await template.fit(cal);
  return { inside, kept: right(await fitted.predict(test), test), fitted };
};
const said = ({ inside, kept }) => `${inside} of ${cal.rows}, then ${kept} of ${test.rows}`;

// 1) Every setting on the same folds; the test beers choose nothing
const scores = pw.pca({ numComponents: 5 });
const tries = [];
for (const kernel of ["linear", "rbf"]) for (const boxConstraint of [1, 10, 100]) {
  tries.push({ name: `${kernel}, price ${boxConstraint}`, ...(await judge(scores, pw.svmda({ kernel, boxConstraint, probability: true }))) });
}
table(tries.map(({ name, inside, kept }) => ({ setting: name, "right in cross-validation": inside, "right of the test beers": kept })));
const best = tries.reduce((a, b) => (b.inside > a.inside ? b : a));
print(`chosen by cross-validation: ${best.name}: ${said(best)} test beers`);
print(`${tries[0].name}: ${said(tries[0])}`);
const pls = [];
for (let components = 1; components <= 6; components++) pls.push(await judge(pw.plsda({ components })));
print(`LDA ${said(await judge(scores, pw.discriminantAnalysis()))}; PLS-DA at best ${said(pls.reduce((a, b) => (b.inside > a.inside ? b : a)))}`);

// 2) What stands behind each label
const { ids, classes, labels, votes, probabilities } = await best.fitted.diagnostics(test);
const of = (flat, i) => [...flat.slice(classes.length * i, classes.length * (i + 1))];
table(ids.map((id, i) => ({ id, true: test.classes[i], label: labels[i], ...Object.fromEntries(classes.map((name, k) => [name, `${of(votes, i)[k]} votes, p ${of(probabilities, i)[k].toFixed(2)}`])) })));
const other = labels.filter((label, i) => classes[of(probabilities, i).indexOf(Math.max(...of(probabilities, i)))] !== label).length;
print(`another class is more probable than the label for ${other} of ${test.rows}`);
```
