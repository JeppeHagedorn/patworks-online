# Script-cell recipes

Copy any block below into the page's *Script* card and tap *Run*. Each one uses only the built-in beer data, so nothing needs attaching, and finishes in well under a second. They cover what the page has no buttons for yet. Expected numbers are printed beside the results, so a mismatch is visible.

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
