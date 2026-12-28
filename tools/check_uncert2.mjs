#!/usr/bin/env node
// The wave-8 uncertainty and filter completions through the built
// WebAssembly modules and web/patworks.js:
//   - EPO and GLSW (they learn no response) in knn(), simca(), plsda() and
//     discriminantAnalysis() pipelines: fit, predict, crossValidate (the
//     filter refitted on every training fold);
//   - bootstrapPLS and bootstrapPCA refitting orthogonal filters and
//     smoothers on every replicate (PATworks refits the whole pipeline);
//   - splitConformal around cls(), pacls() and knnRegression() pipelines and
//     around a predictionEnsemble(), and the score() of an ensemble;
//   - writePairedModelReport as content.
// Against
//   1. the cases of PATworks' MATLAB tests (tools/extract_uncert2_fixtures.py
//      -> crates/patworks-core/tests/fixtures/uncert2_patworks.json):
//      PairedWorkflowReportTest (escaping, interval text, summary.csv,
//      per-batch differences) and NativeBootstrapTest's contract that a
//      replicate equals the template fitted on its rows (AbsTol 1e-12),
//      here for EPO, GLSW, OSC and a smoother;
//   2. an independent NumPy reference (tools/make_uncert2_reference.py ->
//      uncert2_reference.json): labels, SIMCA distances and k-NN distances
//      after the filters, out-of-fold labels with per-fold refits,
//      bootstrap intervals with per-replicate refits (percentile and BCa);
//      the "GLSW from X" cases (no external spectra) are the ones a single
//      fit on every row (fold or replicate leakage) would fail,
//      PCA loadings after EPO, conformal splits, scores and widths of CLS,
//      k-NN regression and two ensembles.
// Tolerances: labels exactly; 1e-8 relative (absolute below 1) for
// continuous values: the filters' SVD / eigendecomposition (LAPACK against
// the port's Jacobi), NIPALS against the port's PLS and OSC's iterations
// (stopped at the same 1e-6 change, from rounding-level different starts)
// agree to about 1e-11 here; percentile limits interpolate between
// replicate values, so they inherit that agreement. The refit contract
// computes the same fit twice and is held to PATworks' 1e-12.
//
//   node tools/check_uncert2.mjs
//
// Exits non-zero on any failure.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const upstream = fixture("uncert2_patworks.json");
const reference = fixture("uncert2_reference.json");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v);
/** Largest difference, absolute below 1 and relative above (NaN and infinities must match). */
const worst = (actual, expected) => {
  const a = Array.from(actual, num);
  const e = Array.from(expected, num);
  if (a.length !== e.length) return Infinity;
  let w = 0;
  for (let i = 0; i < e.length; i++) {
    if (!Number.isFinite(e[i]) || !Number.isFinite(a[i])) {
      if (!Object.is(e[i], a[i]) && !(Number.isNaN(e[i]) && Number.isNaN(a[i]))) return Infinity;
      continue;
    }
    w = Math.max(w, Math.abs(a[i] - e[i]) / Math.max(1, Math.abs(e[i])));
  }
  return w;
};
const within = (what, actual, expected, limit) => {
  const w = worst(actual, expected);
  check(`${what}: max difference ${w.toExponential(2)} (limit ${limit.toExponential(0)})`, w <= limit);
};
const same = (what, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(what, a === e, `got ${a.slice(0, 300)}\n         expected ${e.slice(0, 300)}`);
};
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
/** Numbers of nested arrays, typed arrays and { values } matrices, in order. */
const flatten = (v) => (ArrayBuffer.isView(v) ? Array.from(v) : Array.isArray(v) ? v.flatMap(flatten) : v && v.values ? Array.from(v.values) : [v]);
const ms = (t0) => Math.round(performance.now() - t0);
/** Rows `kept` of a { rows, cols, values } matrix, row-major. */
const keptRows = (m, kept) => kept.flatMap((i) => Array.from(m.values.subarray(i * m.cols, (i + 1) * m.cols)));
/** A dataset of `rows` of `d` (repeats kept, fresh ids). */
const rowsOf = (d, rows) =>
  new pw.Dataset({
    ...d,
    X: Float64Array.from(rows.flatMap((i) => Array.from(d.X.subarray(i * d.cols, (i + 1) * d.cols)))),
    y: Float64Array.from(rows, (i) => d.y[i]),
    ids: rows.map((_, k) => `D${k}`),
    roles: rows.map(() => "calibration"),
    sourceRows: rows,
    groups: null,
    classes: null,
  });

const [lo, hi] = reference.classThresholds;
const classOf = (y) => (y < lo ? "low" : y < hi ? "medium" : "high");
const calC = pw.datasets.withClasses(cal, (row) => classOf(row.reference));
const testC = pw.datasets.withClasses(test, (row) => classOf(row.reference));
const external = reference.external;
const filterOf = (spec) => {
  // `external: false`: no external spectra (GLSW then learns from the rows it is fitted on).
  const { step, external: withExternal = true, ...options } = spec;
  const ext = withExternal ? { xExternal: external } : {};
  if (step === "EPO") return pw.epo({ ...options, ...ext });
  if (step === "GLSW") return pw.glsw({ ...options, ...ext });
  if (step === "OSC") return pw.osc(options);
  throw new Error(step);
};
const timings = {};

// ============================================================ 1. PATworks' cases
console.log("PATworks' cases (tools/extract_uncert2_fixtures.py)");
{
  const c = upstream.pairedReport[0];
  const d = new pw.Dataset({ X: Float64Array.from(c.ids.flatMap((_, i) => [i, 1])), axis: Float64Array.of(1, 2), ids: c.ids.slice(), roles: c.ids.map(() => "calibration"), y: Float64Array.from(c.observed) });
  const r = await pw.pairedModelComparison(d, { ids: c.ids, values: c.predictedA }, { ids: c.candidateIds, values: c.predictedB }, { responseNames: [c.responseName], batches: c.batches, bootstrapUnit: c.bootstrapUnit, numBootstraps: c.numBootstraps });
  same(`${c.name}: per-batch DeltaRMSE ${JSON.stringify(c.expect.byBatchDeltaRMSE)} for ${JSON.stringify(c.expect.batchLabels)}`, [r.byBatch.map((b) => b.deltaRMSE), r.byBatch.map((b) => b.batch)], [c.expect.byBatchDeltaRMSE, c.expect.batchLabels]);
  const report = pw.writePairedModelReport(r, { title: c.title });
  for (const s of c.expect.substrings) check(`  comparison.html contains ${JSON.stringify(s)}`, report.html.includes(s) && report.files["comparison.html"] === report.html);
  const lines = report.files["summary.csv"].trim().split("\n");
  const column = lines[0].split(",").indexOf("DeltaRMSE");
  within("  summary.csv DeltaRMSE = the result's (AbsTol 1e-12)", lines.slice(1).map((l) => Number(l.split(",")[column])), r.summary.map((s) => s.deltaRMSE), c.absTol);
  same("  tables in PATworks' order, figures none (plots not ported)", [report.tables, report.figures], [["summary.csv", "paired-predictions.csv", "sample-coverage.csv", "by-batch.csv", "paired-intervals.csv"], []]);
  same("  summary.csv columns: PATworks' names in its order", lines[0].split(",").slice(0, 10), ["Response", "Appearances", "UniqueSamples", "Pairs", "MissingPairs", "ZeroWeightPairs", "WeightSum", "RMSE_A", "RMSE_B", "DeltaRMSE"]);
  same("  paired-predictions.csv columns", report.files["paired-predictions.csv"].split("\n")[0], "SampleID,Batch,OriginalRowA,OriginalRowB,Split,CandidateSplit,Response,Observed,PredictionA,PredictionB,Weight,Included");

  const m = upstream.pairedReport[1];
  const dm = new pw.Dataset({ X: Float64Array.of(0, 1, 1, 0), axis: Float64Array.of(1, 2), ids: m.ids.slice(), roles: m.ids.map(() => "calibration"), y: Float64Array.from(m.observed, num) });
  const rm = await outcome(async () => pw.writePairedModelReport(await pw.pairedModelComparison(dm, { ids: m.ids, values: m.predicted.map(num) }, { ids: m.ids, values: m.predicted.map(num) })));
  check(`${m.name}: a page with no figures`, !!rm.value && rm.value.figures.length === 0 && rm.value.html.startsWith("<!doctype html>"), rm.error?.message);
  const bad = await outcome(async () => pw.writePairedModelReport({ summary: [] }));
  check("  not a comparison: patworks:validation:PairedEvidence", bad.error?.details?.id === "patworks:validation:PairedEvidence", bad.error?.message);
}
{
  const c = upstream.bootstrapRefit[0];
  for (const [label, steps] of [
    ["EPO", () => [pw.epo({ numComponents: 1, xExternal: external })]],
    ["GLSW", () => [pw.glsw({ alpha: 0.1, xExternal: external })]],
    ["OSC", () => [pw.osc({ numComponents: 1 })]],
    ["SNV + SNIPBaseline + OPLSFilter", () => [pw.snv(), pw.snipBaseline({ maxHalfWidth: 30 }), pw.oplsFilter({ numComponents: 1 })]],
  ]) {
    const template = pw.pipeline(...steps(), pw.pls({ components: 2 }));
    const t0 = performance.now();
    const r = await pw.bootstrapPLS(template, cal, c.options);
    timings[`bootstrapPLS ${label} + PLS(2), 50 draws, percentile, kept`] = ms(t0);
    const rows = r.resampleIndices[c.replicate];
    const one = await template.fit(rowsOf(cal, rows));
    const full = await template.fit(cal);
    const p = cal.cols;
    within(`${c.name} (${label}): replicate 1 = the pipeline fitted on its rows`, r.regressionCoefficients.bootstraps.values.subarray(0, p), one.coef, c.absTol);
    within(`  (${label}) the original = the pipeline fitted on every row`, r.regressionCoefficients.original.values, full.coef, c.absTol);
    one.dispose();
    full.dispose();
  }
}

// ============================================================ 2. NumPy reference
console.log("\nEPO and GLSW in classifier pipelines: independent NumPy reference");
for (const c of reference.classifiers) {
  const options = c.model === "knn" ? { neighbors: c.options.neighbors } : { components: c.options.components };
  const model = { knn: pw.knn, simca: pw.simca, plsda: pw.plsda }[c.model](options);
  const template = pw.pipeline(filterOf(c.filter), model);
  const t0 = performance.now();
  const fitted = await template.fit(calC);
  const p = await fitted.predict(testC);
  same(`${c.name}: the ${testC.rows} test labels`, p.labels, c.testLabels);
  if (c.testQ) {
    const d = await fitted.diagnostics(testC);
    within("  SIMCA Q and T² of the test rows (every class model)", [...flatten(d.q), ...flatten(d.t2)], [...c.testQ.flat(), ...c.testT2.flat()], 1e-8);
  }
  if (c.testDistance) {
    const n = await fitted.neighbors(testC);
    within("  k-NN distances of the test rows to their neighbours", n.distance, c.testDistance.flat(), 1e-8);
  }
  const cv = await pw.crossValidate(template, calC, { method: "venetian", folds: c.folds });
  timings[`${c.name}: fit, predict, ${c.folds}-fold crossValidate`] = ms(t0);
  const labels = cv.predictions.labels.map((v) => (v === undefined ? null : v));
  same(`  out-of-fold labels (${c.folds} venetian folds, the filter refitted per fold)`, labels, c.outOfFoldLabels);
  fitted.dispose();
}

console.log("\nbootstrapPLS with filters refitted per replicate: independent NumPy reference");
const blockKeys = ["original", "lower", "upper", "simultaneousLower", "simultaneousUpper"];
for (const c of reference.bootstrap) {
  const t0 = performance.now();
  const r = await pw.bootstrapPLS(pw.pipeline(filterOf(c.filter), pw.pls({ components: c.components })), cal, { ...c.options, queryX: test });
  timings[`bootstrapPLS ${c.name}, ${c.options.numBootstraps} draws`] = ms(t0);
  same(`${c.name}: the first three resamples (mt19937ar)`, r.resampleIndices.slice(0, 3), c.firstResamples);
  check(`  ${r.numValid} valid of ${r.numBootstraps}, method ${r.method}${r.jackknife.used ? `, jackknife ${r.jackknife.numFits} refits` : ""}`, r.numValid === c.options.numBootstraps && r.method === c.options.method);
  for (const [name, key, block] of [["regression coefficients", "reg", r.regressionCoefficients], ["VIP", "vip", r.vip], ["loadings", "loadings", r.loadings], ["weights", "weights", r.weights]]) {
    const e = c[key];
    within(`  ${name}: original, ${c.options.method} limits and sup-t bands (every 9th variable)`, blockKeys.flatMap((k) => keptRows(block[k], reference.kept)), blockKeys.flatMap((k) => e[k].flat()), 1e-8);
  }
  within("  out-of-bag counts, means and RMSE (each through its replicate's own filter)", [...r.oobPrediction.counts, ...r.oobPrediction.mean, r.oobPrediction.rmse], [...c.oob.counts, ...c.oob.mean, c.oob.rmse], 1e-8);
  within("  nominal predictions of the test spectra", r.queryPrediction.nominal, c.queryNominal, 1e-8);
}
console.log("\nbootstrapPLS and bootstrapPCA with groupCenterStep(): independent NumPy reference, and what must hold");
{
  const byGroups = (d, groups) => new pw.Dataset({ ...d, groups, groupName: "Batch" });
  const pipelineOf = (step, components) => pw.pipeline(pw.groupCenterStep(step), pw.pls({ components }));
  const unseen = "patworks:preprocessing:UnseenGroup";
  /** Which draws hold no row of the group of a row that they left out. */
  const lacking = (resamples, groups) => resamples.flatMap((rows, b) => (new Set(rows.map((i) => groups[i])).size < new Set(groups).size ? [b] : []));
  const failedOf = (r) => Array.from(r.diagnostics.success.values).flatMap((ok, b) => (ok ? [] : [b]));
  for (const c of reference.bootstrapGroups) {
    const [data, queryX] = [byGroups(cal, c.groups), byGroups(test, c.queryGroups)];
    const r = await pw.bootstrapPLS(pipelineOf(c.step, c.components), data, { ...c.options, queryX });
    same(`${c.name}: the draws that fail (${c.failed.length} of ${r.numBootstraps})`, [failedOf(r), r.numFailed], [c.failed, c.failed.length]);
    for (const [name, key, block] of [["regression coefficients", "reg", r.regressionCoefficients], ["VIP", "vip", r.vip], ["loadings", "loadings", r.loadings], ["weights", "weights", r.weights]]) {
      within(`  ${name}: original, ${c.options.method} limits and sup-t bands (every 9th variable)`, blockKeys.flatMap((k) => keptRows(block[k], reference.kept)), blockKeys.flatMap((k) => c[key][k].flat()), 1e-8);
    }
    within("  out-of-bag counts, means and RMSE, each row centred by the draw's mean of its batch", [...r.oobPrediction.counts, ...r.oobPrediction.mean, r.oobPrediction.rmse], [...c.oob.counts, ...c.oob.mean, c.oob.rmse], 1e-8);
    within("  nominal predictions of the test spectra, by their batches", r.queryPrediction.nominal, c.queryNominal, 1e-8);
  }

  const quick = { numBootstraps: 60, method: "percentile", seed: 8, quantities: ["reg"], keepBootstraps: true };
  const coefficients = (r) => r.regressionCoefficients.bootstraps.values;
  const one = await pw.bootstrapPLS(pipelineOf({}, 2), byGroups(cal, cal.ids.map(() => "all")), quick);
  within("one group = mean centring, in every replicate", coefficients(one), coefficients(await pw.bootstrapPLS(pw.pipeline(pw.meanCenter(), pw.pls({ components: 2 })), cal, quick)), 1e-10);
  const small = cal.ids.map((_, i) => `b${String(Math.floor(i / 3)).padStart(2, "0")}`);
  const some = await pw.bootstrapPLS(pipelineOf({}, 2), byGroups(cal, small), quick);
  same("numFailed = the draws that lack the batch of a row left out", failedOf(some), lacking(some.resampleIndices, small));
  const warning = some.warnings.find((text) => text.includes("bootstrap replicates failed"));
  check("... and the warning says why and what to do", some.numFailed > 3 && /^\d+ of 60 bootstrap replicates failed; .*holds no row of a group.*unseenGroup: "centroid".*\(patworks:modelSelection:FailedReplicates\)$/.test(warning), warning);
  const wild = await pw.bootstrapPLS(pipelineOf({}, 2), byGroups(cal, small), { ...quick, resample: "wild-rademacher" });
  const jackknife = await pw.bootstrapPLS(pipelineOf({ unseenGroup: "centroid" }, 2), byGroups(cal, small), { ...quick, method: "bca" });
  same("the wild methods and the jackknife predict no row left out: none fails", [wild.numFailed, jackknife.numFailed, jackknife.jackknife.numFailed], [0, 0, 0]);
  const pca = await pw.bootstrapPCA({ components: 2, steps: [pw.groupCenterStep()] }, byGroups(cal, small), { numBootstraps: 60, method: "percentile", seed: 8 });
  check("bootstrapPCA predicts none either, with the same draws", pca.numFailed === 0 && lacking(pca.resampleIndices, small).length === some.numFailed);
  const nested = await pw.bootstrapPLS(pw.pipeline(pw.featureUnion([["centred", pw.groupCenterStep()]]), pw.pls({ components: 2 })), byGroups(cal, small), quick);
  within("in a branch: the same coefficients, and the same draws fail", [...coefficients(nested), ...failedOf(nested)], [...coefficients(some), ...failedOf(some)], 1e-10);

  const batches = cal.ids.map((_, i) => `b${Math.floor(i / 20)}`);
  const lost = await outcome(() => pw.bootstrapPLS(pipelineOf({}, 2), byGroups(cal, batches), { ...quick, queryX: byGroups(test, test.ids.map(() => "new")) }));
  check("a new batch in queryX: every replicate fails, and the error names the row and what to do", lost.error?.code === "ALL_REPLICATES_FAILED" && lost.error.message.includes(`[${unseen}]`) && lost.error.message.includes(`query row ${test.ids[0]}`) && lost.error.message.includes('unseenGroup: "centroid"') && lost.error.message.endsWith("(patworks:modelSelection:AllReplicatesFailed)"), lost.error?.message);
  const bare = await outcome(() => pw.bootstrapPLS(pipelineOf({}, 2), byGroups(cal, batches), { ...quick, queryX: test }));
  check("queryX without batches: refused before the draws", bare.error?.code === "INVALID_STEP" && bare.error.details?.id === "patworks:preprocessing:MissingGroupLabels" && bare.error.message.startsWith("queryX has no groups"), `${bare.error?.code} ${bare.error?.message}`);
  const centroid = await pw.bootstrapPLS(pipelineOf({ mode: "centroid" }, 2), byGroups(cal, batches), { ...quick, queryX: test });
  check('... which mode: "centroid" does not need', centroid.numFailed === 0 && centroid.queryPrediction.nominal.every(Number.isFinite));
  const none = await outcome(() => pw.bootstrapPLS(pipelineOf({}, 2), cal, quick));
  check("data without batches: refused (MissingGroupLabels)", /MissingGroupLabels/.test(none.error?.message ?? ""), none.error?.message);

  // Every refit uses the algorithm of the template: with one response the
  // coefficients, weights and VIP are those of algorithm 1, the scores of
  // simpls and dspls have length 1 and so other loadings (PLS.m, "Score scale").
  const base = await pw.bootstrapPLS(2, cal, { ...quick, quantities: ["reg", "vip", "weights", "loadings"] });
  for (const algorithm of ["ikpls2", "simpls", "dspls"]) {
    const template = pw.pipeline(pw.pls({ components: 2, algorithm }));
    const r = await pw.bootstrapPLS(template, cal, { ...quick, quantities: ["reg", "vip", "weights", "loadings"] });
    for (const key of ["regressionCoefficients", "vip", "weights"]) within(`pls({ algorithm: "${algorithm}" }): ${key}, every refit, as with algorithm 1`, r[key].bootstraps.values, base[key].bootstraps.values, 1e-6);
    const { xLoadings } = await (await template.fit(cal)).latentVariables();
    check(`... the loadings are those of its own fit${algorithm === "ikpls2" ? "" : ", other ones than algorithm 1 gives"}, and nothing is said`, worst(r.loadings.original.values, xLoadings) < 1e-12 && (algorithm === "ikpls2") === worst(r.loadings.original.values, base.loadings.original.values) < 1e-6 && !r.warnings.length, r.warnings.join());
  }
}
console.log("\nbootstrapPLS and bootstrapPCA of spectra with gaps: independent NumPy reference, and what must hold");
{
  const { cols } = cal;
  const gone = (d, isGap) => new pw.Dataset({ ...d, X: d.X.map((v, k) => (isGap(Math.floor(k / cols), k % cols) ? NaN : v)) });
  const some = (i, j) => (7 * i + 13 * j) % 50 === 0;
  const imputing = (o, components) => pw.pipeline(pw.fittedImputerStep(o), pw.pls({ components }));
  const failedOf = (r) => Array.from(r.diagnostics.success.values).flatMap((ok, b) => (ok ? [] : [b]));
  const noValue = "patworks:preprocessing:AllMissingColumn";
  for (const c of reference.bootstrapGaps) {
    const data = gone(cal, (i, j) => some(i, j) || Boolean(c.only && j === 100 && !c.only.includes(i)));
    const r = await pw.bootstrapPLS(imputing({ strategy: c.strategy }, c.components), data, { ...c.options, queryX: gone(test, some) });
    same(`${c.name}: the draws that fail (${c.failed.length} of ${r.numBootstraps})`, [failedOf(r), r.numFailed], [c.failed, c.failed.length]);
    for (const [name, key, block] of [["regression coefficients", "reg", r.regressionCoefficients], ["VIP", "vip", r.vip], ["loadings", "loadings", r.loadings], ["weights", "weights", r.weights]]) {
      within(`  ${name}: original, ${c.options.method} limits and sup-t bands (every 9th variable)`, blockKeys.flatMap((k) => keptRows(block[k], reference.kept)), blockKeys.flatMap((k) => c[key][k].flat()), 1e-8);
    }
    within("  out-of-bag counts, means and RMSE, the gaps of a row filled from the draw that left it out", [...r.oobPrediction.counts, ...r.oobPrediction.mean, r.oobPrediction.rmse], [...c.oob.counts, ...c.oob.mean, c.oob.rmse], 1e-8);
    within("  nominal predictions of the test spectra, with their gaps", r.queryPrediction.nominal, c.queryNominal, 1e-8);
  }
  // A wavelength that two samples have: one draw in eight holds neither.
  const known = [3, 17];
  const rare = gone(cal, (i, j) => some(i, j) || (j === 100 && !known.includes(i)));
  const lost = await pw.bootstrapPLS(imputing({}, 2), rare, { numBootstraps: 60, method: "percentile", seed: 5 });
  const warning = lost.warnings.find((text) => text.includes("bootstrap replicates failed"));
  same("the draws that fail are those without a value at a wavelength", [failedOf(lost), new Set(failedOf(lost).map((b) => lost.diagnostics.errorIdentifiers[b])).size, lost.diagnostics.errorIdentifiers.includes(noValue)], [lost.resampleIndices.flatMap((rows, b) => (known.some((i) => rows.includes(i)) ? [] : [b])), 1, true]);
  check("... and the warning says why, and what to do", lost.numFailed > 3 && /no value at all .*allMissing: "constant".*\(patworks:modelSelection:FailedReplicates\)$/.test(warning), warning);
  check('... which allMissing: "constant" does not', (await pw.bootstrapPLS(imputing({ allMissing: "constant" }, 2), rare, { numBootstraps: 60, method: "percentile", seed: 5 })).numFailed === 0);

  const quick = { numBootstraps: 50, method: "bca", seed: 8, keepBootstraps: true };
  const numbers = (r) => Object.fromEntries(["regressionCoefficients", "vip", "loadings", "scores", "oobPrediction", "queryPrediction", "jackknife"].filter((key) => r[key]).map((key) => [key, r[key]]));
  const text = (r) => JSON.stringify(numbers(r), (_, v) => (ArrayBuffer.isView(v) ? Array.from(v, String) : v));
  const gappy = gone(cal, some);
  const [filled, filledTest] = await Promise.all([gappy, gone(test, some)].map(async (d) => (await pw.fittedImputer({ strategy: "interpolate" }).fit(d)).transform(d)));
  const alone = pw.fittedImputerStep({ strategy: "interpolate" });
  check('strategy: "interpolate" learns nothing: the bootstrap of the spectra filled before, to the last bit', text(await pw.bootstrapPLS(pw.pipeline(alone, pw.pls({ components: 2 })), gappy, { ...quick, queryX: gone(test, some) })) === text(await pw.bootstrapPLS(2, filled, { ...quick, queryX: filledTest })));
  check("... so of bootstrapPCA", text(await pw.bootstrapPCA({ components: 2, steps: [alone] }, gappy, quick)) === text(await pw.bootstrapPCA(2, filled, quick)));
  check("of complete spectra the step changes no bit, as in PATworks, which takes no others", text(await pw.bootstrapPLS(imputing({}, 2), cal, quick)) === text(await pw.bootstrapPLS(2, cal, quick)) && text(await pw.bootstrapPCA({ components: 2, steps: [pw.fittedImputerStep()] }, cal, quick)) === text(await pw.bootstrapPCA(2, cal, quick)));
  // A PCA whose gaps are filled by the mean of each draw: the loadings of a draw are those of its rows, filled by themselves.
  const pca = await pw.bootstrapPCA({ components: 2, steps: [pw.fittedImputerStep()] }, gappy, { ...quick, method: "percentile" });
  const [rows] = pca.resampleIndices;
  const drawn = new pw.Dataset({ name: "draw", axis: cal.axis, X: Float64Array.from({ length: rows.length * cols }, (_, k) => gappy.X[rows[Math.floor(k / cols)] * cols + (k % cols)]), y: Float64Array.from(rows, () => 0), ids: rows.map((_, i) => `D${i}`) });
  const once = await pw.bootstrapPCA(2, await (await pw.fittedImputer().fit(drawn)).transform(drawn), { numBootstraps: 50, method: "percentile" });
  const absolute = (values) => Array.from(values, Math.abs);
  within("bootstrapPCA, gaps filled by the mean of the draw: its loadings are those of its rows (up to sign)", absolute(pca.loadings.bootstraps.values.slice(0, 2 * cols)), absolute(once.loadings.original.values), 1e-10);

  const several = new pw.Dataset({ ...gappy, y: undefined, responseName: undefined, responseUnit: undefined, Y: Float64Array.from({ length: 2 * cal.rows }, (_, k) => cal.y[k >> 1]), responseNames: ["a", "b"], responseUnits: ["", ""] });
  const [two, single] = [await pw.bootstrapPLS(imputing({}, 2), several, quick), await pw.bootstrapPLS(imputing({}, 2), gappy, quick)];
  within("gaps with several responses: one given twice has the limits of the one", Array.from(two.regressionCoefficients.upper.values).filter((_, k) => k % 2 === 0), single.regressionCoefficients.upper.values, 1e-9);
  for (const [name, run] of [["without the step", () => pw.bootstrapPLS(2, gappy, quick)], ["bootstrapPCA without it", () => pw.bootstrapPCA(2, gappy, quick)], ["behind another step", () => pw.bootstrapPLS(pw.pipeline(pw.snv(), pw.fittedImputerStep(), pw.pls({ components: 2 })), gappy, quick)], ["queryX without the step", () => pw.bootstrapPLS(2, cal, { ...quick, queryX: gone(test, some) })]]) {
    const { error } = await outcome(run);
    check(`gaps ${name}: refused, with what fills them`, error?.code === "NON_FINITE" && /filled by (?:fittedImputerStep\(\)|FittedImputer only) as the first step/.test(error.message), error?.message);
  }
}
for (const c of reference.pca) {
  const r = await pw.bootstrapPCA({ components: c.components, steps: [filterOf(c.filter)] }, cal, { numBootstraps: 50, method: "percentile", seed: 4 });
  const L = keptRows(r.loadings.original, reference.kept);
  const E = c.loadings.flat();
  // Signs: each column against the reference's.
  const k = c.components;
  const signs = Array.from({ length: k }, (_, a) => Math.sign(L.reduce((s, v, i) => (i % k === a ? s + v * E[i] : s), 0)) || 1);
  within(`bootstrapPCA ${c.name}: original loadings = PCA of the EPO-filtered rows (up to sign; every 9th variable)`, L.map((v, i) => v * signs[i % k]), E, 1e-8);
  check(`  ${r.numValid} of 50 replicates valid (EPO refitted on each)`, r.numValid === 50);
}

console.log("\nsplitConformal around cls(), knnRegression() and predictionEnsemble(): independent NumPy reference");
for (const c of reference.conformal) {
  const { members, neighbors, ...how } = c.options;
  const template = members ? pw.predictionEnsemble(members.map((m) => pw.pipeline(...(m.spectra === "snv" ? [pw.snv()] : []), pw.pls({ components: m.components }))), how) : pw.pipeline(c.model === "cls" ? pw.cls() : pw.knnRegression({ neighbors }));
  const conformal = await pw.splitConformal(template, { calibrationFraction: c.calibrationFraction, seed: c.seed }).fit(cal);
  same(`${c.name}: the holdout split (makeSplits on mt19937ar)`, [conformal.trainingIds, conformal.calibrationIds], [c.trainingIds, c.calibrationIds]);
  within("  sorted calibration scores", conformal.calibrationScores, c.scores, 1e-9);
  for (const iv of c.intervals) {
    const r = await conformal.predict(test, { coverage: iv.coverage });
    within(`  coverage ${iv.coverage}: rank ${r.quantileRank}, width, the test predictions and limits`, [r.quantileRank, r.width, ...r.values, ...r.lower], [iv.rank, iv.width, ...c.testPrediction, ...c.testPrediction.map((v) => v - num(iv.width))], 1e-9);
  }
  conformal.dispose();
}

// ============================================================ 3. contracts and refusals
console.log("\ncontracts and refusals");
{
  // splitConformal of a pacls() pipeline: the model fitted on the training part, scored on the rest.
  const template = pw.pipeline(pw.snv(), pw.pacls({ numResidualComponents: 2 }));
  const conformal = await pw.splitConformal(template, { calibrationFraction: 0.3, seed: 9 }).fit(cal);
  const position = new Map(cal.ids.map((id, i) => [id, i]));
  const train = cal.take(conformal.trainingIds.map((id) => position.get(id)));
  const held = cal.take(conformal.calibrationIds.map((id) => position.get(id)));
  const own = await template.fit(train);
  const pred = await own.predict(held);
  const scores = Array.from(pred.values, (v, i) => Math.abs(held.y[i] - v)).sort((a, b) => a - b);
  within("splitConformal of pacls(): the scores of a fit on the training part (exact computation twice)", conformal.calibrationScores, scores, 1e-12);
  own.dispose();
  conformal.dispose();
}
{
  // Around an ensemble: what it is made of decides nothing about the interval but through its predictions.
  const options = { calibrationFraction: 0.4, seed: 3, coverage: 0.8 };
  const P = (components, ...steps) => pw.pipeline(...steps, pw.pls({ components }));
  const plain = await pw.splitConformal(P(3, pw.snv()), options).fit(cal);
  const twice = await pw.splitConformal(pw.predictionEnsemble([P(3, pw.snv()), P(3, pw.snv())]), options).fit(cal);
  const [one, two] = [await plain.predict(test), await twice.predict(test)];
  within("splitConformal of an ensemble of two equal members = of the one", [...two.values, ...two.lower, ...two.upper, two.width], [...one.values, ...one.lower, ...one.upper, one.width], 1e-12);

  // (ConformalExpansionTest, calibrationLabelsNeverRefitThePointEstimator, with weights that the ensemble learns.)
  const weighted = pw.predictionEnsemble([P(1), P(4, pw.snv())], { cvWeighting: true });
  const [training, held] = [cal.take([...Array(28).keys()]), cal.take([...Array(12).keys()].map((i) => 28 + i))];
  const wrapper = pw.splitConformal(weighted, { coverage: 0.8 });
  const first = await wrapper.fitCalibration(training, held);
  const second = await wrapper.fitCalibration(training, new pw.Dataset({ ...held, y: held.y.map((v) => v + 100) }));
  const alone = await weighted.fit(training);
  const [p1, p2, p3] = [await first.predict(test), await second.predict(test), await alone.predict(test)];
  within("... with cvWeighting: other references of the calibration rows leave the weights and the predictions as they are, those of a fit on the training part", [...first.model.memberWeights, ...second.model.memberWeights, ...p1.values, ...p2.values], [...alone.memberWeights, ...alone.memberWeights, ...p3.values, ...p3.values], 0);
  check("  and widen the interval", p2.width > p1.width + 50);
  const { template } = first.describe();
  check("describe() holds the ensemble and its members", template.op === "PredictionEnsemble" && template.cvWeighting === true && template.members.map((m) => m.at(-1).components).join() === "1,4", JSON.stringify(template));

  // score(): PATworks' r2 with SampleWeights, of both.
  const w = test.ids.map((_, i) => 1 + (i % 3));
  const [r2, r2w] = [(await pw.evaluate(test, p3)).r2, (await pw.evaluate(test, p3, { weights: w })).r2];
  within("score() of an ensemble, without and with weights, and of the interval around it = evaluate's R²", [await alone.score(test), await alone.score(test, { weights: w }), await alone.score(test, { sampleWeights: w }), await first.score(test, { weights: w })], [r2, r2w, r2w, r2w], 1e-12);
  check("  the weighted one is another", Math.abs(r2 - r2w) > 1e-6);
  const missing = new pw.Dataset({ ...test, y: test.y.map((v, i) => (i === 2 ? NaN : v)) });
  const refusals = {
    "a missing reference, by its row": [() => alone.score(missing), "NON_FINITE", "T3"],
    "both names of the weights": [() => alone.score(test, { weights: w, sampleWeights: w }), "INVALID_OPTION", "once"],
    "weights of another length": [() => alone.score(test, { weights: [1] }), "INVALID_OPTION", "20"],
    "another option": [() => alone.score(test, { weight: w }), "INVALID_OPTION", "weight"],
  };
  for (const [what, [run, code, word]] of Object.entries(refusals)) {
    const { error } = await outcome(run);
    check(`score() of an ensemble refuses ${what}`, error?.code === code && error.message.includes(word), error?.message ?? "no error");
  }

  // Batches: the ensemble's and those of the split.
  const lots = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `lot${i >> 2}`), groupName: "lot" });
  const whole = await pw.splitConformal(pw.predictionEnsemble([P(2), P(3)], { cvWeighting: true, groups: true }), { ...options, groups: true }).fit(lots);
  const learnt = new Set(whole.trainingIndices.map((i) => lots.groups[i]));
  check("whole batches on one side, and in the folds of the weights", whole.calibrationUnit === "groups" && whole.calibrationIndices.every((i) => !learnt.has(lots.groups[i])) && whole.trainingIndices.every((i, k) => whole.model.weightFoldIds[k] === whole.model.weightFoldIds[whole.trainingIndices.findIndex((j) => lots.groups[j] === lots.groups[i])]));

  // Gaps, where every member fills them first.
  const holes = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (k % 997 === 5 ? NaN : v)) });
  const filled = await outcome(async () => (await pw.splitConformal(pw.predictionEnsemble([P(2, pw.fittedImputerStep()), P(3, pw.fittedImputerStep(), pw.snv())]), options).fit(holes)).predict(test));
  check("spectra with gaps are taken where every member fills them first", !!filled.value && filled.value.values.every(Number.isFinite), filled.error?.message);
  const half = await outcome(() => pw.splitConformal(pw.predictionEnsemble([P(2, pw.fittedImputerStep()), P(3)]), options).fit(holes));
  check("  and refused where one does not", half.error?.code === "NON_FINITE" && half.error.message.includes("of every member"), half.error?.message);

  const memberHandles = first.model.members.slice();
  first.dispose();
  const after = await Promise.all([outcome(() => first.predict(test)), outcome(() => first.score(test)), outcome(async () => first.interval()), outcome(() => memberHandles[0].predict(test))]);
  check("dispose() of the interval disposes the members too", after.every(({ error }) => error?.code === "STALE_HANDLE"), after.map(({ error }) => error?.code).join());
  second.model.dispose();
  check("an interval around an ensemble that was disposed says so", (await outcome(async () => second.interval())).error?.code === "STALE_HANDLE");
  for (const f of [plain, twice, second, alone, whole]) f.dispose();
  check("score() of a disposed ensemble: STALE_HANDLE", (await outcome(() => alone.score(test))).error?.code === "STALE_HANDLE");
  const ens = await outcome(async () => pw.splitConformal(pw.pipeline(pw.knn())));
  check("splitConformal of a classifier: patworks:regression:ConformalEstimator", ens.error?.details?.id === "patworks:regression:ConformalEstimator", ens.error?.message);
}
for (const [name, model] of [["knn", () => pw.knn()], ["simca", () => pw.simca()], ["plsda", () => pw.plsda({ components: 2 })], ["discriminantAnalysis", () => pw.discriminantAnalysis()]]) {
  for (const f of [() => pw.osc(), () => pw.oplsFilter(), () => pw.directOrthogonalization()]) {
    const r = await outcome(async () => pw.pipeline(f(), model()));
    check(`${f().op} in a ${name}() pipeline: UNSUPPORTED_PIPELINE (it learns a numeric response), naming EPO and GLSW as allowed`, r.error?.code === "UNSUPPORTED_PIPELINE" && r.error.message.startsWith(`${f().op} is not available in ${name}():`) && /EPO and GLSW/.test(r.error.message), r.error?.message);
  }
}
{
  // discriminantAnalysis after EPO: fitted, cross-validated (shrunk covariance, many variables).
  const t = pw.pipeline(pw.snv(), pw.epo({ numComponents: 1, xExternal: external }), pw.discriminantAnalysis({ regularization: 0.5 }));
  const cv = await outcome(() => pw.crossValidate(t, calC, { folds: 4 }));
  check("discriminantAnalysis after SNV + EPO: crossValidate labels every row", !!cv.value && cv.value.predictions.labels.every((l) => typeof l === "string"), cv.error?.message);
  // GLSW grouped by the dataset's groups in a knn() pipeline.
  const grouped = new pw.Dataset({ ...calC, groups: calC.ids.map((_, i) => `g${Math.floor(i / 4)}`) });
  const g = await outcome(async () => (await pw.pipeline(pw.glsw({ mode: "grouped", alpha: 0.1 }), pw.knn({ neighbors: 3 })).fit(grouped)).predict(testC));
  check("GLSW mode grouped (the dataset's groups) in a knn() pipeline: fitted and predicting", !!g.value && g.value.labels.length === testC.rows, g.error?.message);
  // A recipe keeps the filter with its external spectra.
  const described = pw.pipeline(pw.epo({ numComponents: 1, xExternal: external }), pw.knn()).describe();
  check("describe() of a knn() pipeline with EPO: the EPO step with its xExternal", described[0].op === "EPO" && described[0].NumComponents === 1 && described[0].XExternal?.rows === external.length);
  // Classes on a dataset without reference values: EPO learns none.
  const noY = new pw.Dataset({ ...calC, y: new Float64Array(calC.rows).fill(NaN) });
  const ny = await outcome(async () => (await pw.pipeline(pw.epo({ numComponents: 1, xExternal: external }), pw.knn()).fit(noY)).predict(testC));
  check("knn() after EPO on a dataset without reference values: fitted (no response learned)", !!ny.value, ny.error?.message);
}
for (const [label, steps, code, id] of [
  ["OSC", [pw.osc()], "INVALID_STEP", "patworks:preprocessing:MissingResponse"],
  ["EISC", [pw.eisc()], "INVALID_STEP", "patworks:preprocessing:MissingResponse"],
]) {
  const r = await outcome(() => pw.bootstrapPCA({ components: 2, steps }, cal, { numBootstraps: 50 }));
  check(`bootstrapPCA with ${label} (learns a response, PCA has none): ${code} (${id})`, r.error?.code === code && r.error?.details?.id === id, r.error ? `${r.error.code}: ${r.error.message}` : "no error");
}
{
  const r = await outcome(() => pw.bootstrapPLS(pw.pipeline(pw.spaSelector({ numVariables: 5 }), pw.pls({ components: 2 })), cal, { numBootstraps: 50 }));
  check("bootstrapPLS with a selector: still refused (patworks:modelSelection:FeatureIdentity)", r.error?.details?.id === "patworks:modelSelection:FeatureIdentity", r.error?.message);
  // GLSW grouped by the rows' groups: the groups travel with the resampled rows.
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${Math.floor(i / 4)}`) });
  const template = pw.pipeline(pw.glsw({ mode: "grouped", alpha: 0.1 }), pw.pls({ components: 2 }));
  const b = await pw.bootstrapPLS(template, grouped, { numBootstraps: 50, method: "percentile", keepBootstraps: true, seed: 2 });
  const rows = b.resampleIndices[0];
  const copy = rowsOf(cal, rows);
  const one = await template.fit(new pw.Dataset({ ...copy, groups: rows.map((i) => grouped.groups[i]) }));
  within("bootstrapPLS with GLSW grouped: replicate 1 = the fit on its rows with their groups", b.regressionCoefficients.bootstraps.values.subarray(0, cal.cols), one.coef, 1e-12);
  one.dispose();
}

// ============================================================ timings
console.log("\ntimings");
for (const [name, value] of Object.entries(timings)) console.log(`    ${value} ms  ${name}`);
const glucosePath = root + "local-data/glucose.json";
if (existsSync(glucosePath)) {
  const meta = JSON.parse(readFileSync(glucosePath, "utf8"));
  const raw = readFileSync(root + "local-data/glucose.X.f64");
  const X = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
  const g = new pw.Dataset({
    name: "glucose",
    axis: Float64Array.from({ length: meta.cols }, (_, j) => j + 1),
    axisName: "variable",
    axisUnit: "",
    responseName: "glucose",
    responseUnit: "",
    X,
    y: Float64Array.from(meta.y),
    ids: meta.y.map((_, i) => `G${i + 1}`),
    roles: meta.y.map(() => "calibration"),
    sourceRows: meta.y.map((_, i) => i),
    source: {},
    groups: meta.batch.map(String),
  });
  const ext = g.take(Array.from({ length: 20 }, (_, i) => i * 7));
  const t0 = performance.now();
  const boot = await pw.bootstrapPLS(pw.pipeline(pw.snv(), pw.epo({ numComponents: 2, xExternal: ext }), pw.pls({ components: 12 })), g, { numBootstraps: 50, method: "percentile", quantities: ["reg", "vip"] });
  console.log(`    ${ms(t0)} ms  glucose ${g.rows} x ${g.cols}: bootstrapPLS, SNV + EPO(2) + PLS 12 refitted per replicate, 50 draws, percentile (OOB RMSE ${boot.oobPrediction.rmse.toFixed(3)})`);
  check("glucose: every replicate valid", boot.numValid === 50);
} else {
  console.log("    glucose: local-data/glucose.json missing, skipped");
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall uncert2 checks passed");
process.exit(failures ? 1 : 0);
