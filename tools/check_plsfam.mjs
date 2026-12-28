#!/usr/bin/env node
// The PLS-family completion through the built WebAssembly module and the
// public API (web/patworks.js): slope/bias correction (biasCorrected,
// correctBias), FoldPLSSelector and IntervalPLSSelector as pipeline steps
// refitted in every fold, intervalPLSSearch, multiIntervalPLSSearch and
// intervalSteps.
//
//   node tools/check_plsfam.mjs
//
// References: crates/patworks-core/tests/fixtures/plsfam_reference.json
// (independent NumPy, tools/make_plsfam_reference.py) and
// plsfam_patworks.json (the cases of PATworks' MATLAB tests,
// tools/extract_plsfam_fixtures.py). Limits: 1e-10 relative to max(1, |value|)
// for anything a PLS model computes (NIPALS in NumPy, IKPLS here: different
// algorithms, observed about 1e-12), 1e-12 for bias fits on given
// predictions (1e-8 robust: iterative), PATworks' own tolerances for its
// cases; selections must be identical. With local-data/glucose (see
// tools/convert_glucose.py) it also times searches at the glucose study's
// shape. Exits non-zero when a check fails.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as wasm from "../web/pkg/patworks_wasm.js";
import { extra } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pw = await import(new URL("../web/patworks.js", import.meta.url));
const bytes = readFileSync(root + "web/pkg/patworks_wasm_bg.wasm");
await pw.load({ module: bytes });
const reference = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/plsfam_reference.json", "utf8"));
const upstream = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/plsfam_patworks.json", "utf8"));
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
const relWorst = (actual, expected) => {
  if (actual.length !== expected.length) return Infinity;
  let worst = 0;
  for (let i = 0; i < actual.length; i++) {
    const e = expected[i] ?? NaN;
    const a = actual[i];
    if (Number.isNaN(e) && Number.isNaN(a)) continue;
    worst = Math.max(worst, Math.abs(a - e) / Math.max(1, Math.abs(e)));
  }
  return worst;
};
const check = (what, observed, limit) => {
  const ok = observed <= limit;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what.padEnd(62)} ${observed.toExponential(2)}  (limit ${limit.toExponential(0)})`);
};
const same = (what, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`}`);
};
const truth = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${detail}`}`);
};
const expectError = async (code, run) => {
  try {
    await run();
    return `no error (expected ${code})`;
  } catch (error) {
    return error.code === code ? 0 : `${error.code}: ${error.message}`;
  }
};
const typed = (what, outcome) => truth(what, outcome === 0, outcome);
const datasetOf = (X, y, name = "fixture") => {
  const n = X.length;
  const p = X[0].length;
  return new pw.Dataset({
    name, axis: Float64Array.from({ length: p }, (_, j) => j), axisName: "variable", axisUnit: "index",
    responseName: "y", responseUnit: "", X: Float64Array.from(X.flat()), y: Float64Array.from(y),
    ids: Array.from({ length: n }, (_, i) => `R${i + 1}`), roles: Array(n).fill("calibration"),
    sourceRows: Array.from({ length: n }, (_, i) => i), source: {},
  });
};

console.log(`patworks-wasm ${pw.API_VERSION ? wasm.version() : "?"}, ${bytes.length} bytes of WebAssembly, Node ${process.version}`);
console.log(`references: NumPy ${reference.numpy}; PATworks ${upstream.patworksCommit.slice(0, 7)}\n`);

// ------------------------------------------------------------------ bias
console.log("slope and bias correction (biasCorrected, correctBias)");
const base = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
for (const c of reference.bias.cases) {
  const options = { useSlope: c.useSlope, method: c.method };
  const robust = c.method === "robust";
  const target = new pw.Dataset({ ...test, y: Float64Array.from(c.reference) });
  const { model, statistics } = await pw.correctBias(base, target, { ...options, input: "predictions", predictions: c.prediction });
  const tol = robust ? 1e-8 : 1e-12;
  check(`${c.name}: intercept, slope, RMSE before/after`, relWorst([statistics.intercept, statistics.slope, statistics.calibrationRMSEBefore, statistics.calibrationRMSEAfter], [c.intercept, c.slope, c.rmseBefore, c.rmseAfter]), tol);
  check(`${c.name}: weights`, relWorst(statistics.weights, c.weights), 1e-8);
  if (c.name === "least squares on the test rows") {
    // Through the model: predictions of SNV + PLS(4) (IKPLS here, NIPALS in NumPy).
    const viaModel = await pw.correctBias(base, target, options);
    check("…predicting the test rows with the model", relWorst([viaModel.statistics.intercept, viaModel.statistics.slope], [c.intercept, c.slope]), 1e-10);
    check("…corrected predictions of the calibration rows", relWorst((await viaModel.model.predict(cal)).values, c.newCorrected), 1e-10);
    const r2 = await viaModel.model.score(target);
    truth("…score() is R² of the corrected predictions", Number.isFinite(r2) && r2 <= 1, r2);
  }
}
// PATworks' cases through the raw binding (they wrap an identity model).
for (const c of upstream.bias) {
  const rows = c.prediction.length;
  const q = c.prediction[0].length;
  const o = c.options;
  let handle;
  try {
    handle = extra.BiasCorrectionModel.fit(Float64Array.from(c.prediction.flat()), Float64Array.from(c.reference.flat()), rows, q, o.useSlope ?? true, o.method ?? "least-squares", 3, 100, 1e-10);
  } catch (error) {
    truth(`PATworks: ${c.name}`, c.error && error.message.includes(c.error), error.message);
    continue;
  }
  const s = JSON.parse(handle.statistics);
  const e = c.expect ?? {};
  let worst = 0;
  if (c.error) truth(`PATworks: ${c.name}`, false, "no error");
  if (e.corrected) worst = Math.max(worst, relWorst(handle.apply(Float64Array.from(c.newRaw.flat()), c.newRaw.length), e.corrected.flat()));
  if (e.slope) worst = Math.max(worst, relWorst(s.slope, e.slope));
  if (e.intercept) worst = Math.max(worst, relWorst(s.intercept, e.intercept));
  if (e.correctedMean) {
    const out = handle.apply(Float64Array.from(c.newRaw.flat()), c.newRaw.length);
    const means = e.correctedMean.map((_, j) => c.newRaw.reduce((t, _, i) => t + out[i * q + j], 0) / c.newRaw.length);
    worst = Math.max(worst, relWorst(means, e.correctedMean));
  }
  if (c.absTol !== undefined) check(`PATworks: ${c.name}`, worst, c.absTol);
  if (e.weightZero !== undefined) truth(`PATworks: ${c.name}: weight of the outlier is 0, converged`, s.weights[e.weightZero] === 0 && s.converged[0]);
  if (e.interceptCloserTo !== undefined) {
    const ordinary = JSON.parse(extra.BiasCorrectionModel.fit(Float64Array.from(c.prediction.flat()), Float64Array.from(c.reference.flat()), rows, 1, true, "least-squares", 3, 100, 1e-10).statistics);
    truth(`PATworks: ${c.name}`, Math.abs(s.intercept[0] - 2) < Math.abs(ordinary.intercept[0] - 2) && s.weights[e.weightBelow[0]] < e.weightBelow[1]);
  }
  handle.free();
}
typed("a template instead of a fitted model: BIAS_MODEL", await expectError("BIAS_MODEL", () => pw.correctBias(pw.pipeline(pw.snv(), pw.pls({ components: 2 })), test)));
typed("constant predictions (zero slope): DEGENERATE_SLOPE", await expectError("DEGENERATE_SLOPE", () => pw.correctBias(base, test, { input: "predictions", predictions: new Float64Array(20).fill(5) })));
typed('method "huber": INVALID_OPTION', await expectError("INVALID_OPTION", () => pw.biasCorrected(base, { method: "huber" })));
typed("predictions of 19 rows for 20: SHAPE_MISMATCH", await expectError("SHAPE_MISMATCH", () => pw.correctBias(base, test, { input: "predictions", predictions: new Float64Array(19) })));
{
  const few = await pw.correctBias(base, test.take([0, 1]));
  truth("a slope on 2 samples warns (minSamples 3)", few.model.warnings.length === 1, few.model.warnings);
  const chained = await pw.correctBias(few.model, test);
  truth("a correction of a correction wraps it", Number.isFinite(chained.statistics.slope));
}
console.log("");

// ------------------------------------------------------------------ FoldPLSSelector
console.log("FoldPLSSelector as a pipeline step");
const fp = reference.foldPls;
for (const [method, key, selector, chosen] of [
  ["vip", "vip", { method: "vip" }, fp.vipAbove1],
  ["sr", "sr", { method: "sr", topK: 50 }, fp.srTop50],
  ["coefficient", "coefficient", { method: "coefficient", topK: 20 }, fp.coefficientTop20],
]) {
  const fitted = await pw.pipeline(pw.snv(), pw.foldPLSSelector({ ...selector, supportModel: pw.pls({ components: 3 }) }), pw.pls({ components: 2 })).fit(cal);
  const s = fitted.selectors[0];
  check(`${method} scores of SNV beer (PLS 3)`, relWorst(s.scores, fp[key]), 1e-10);
  same(`${method}: the selected columns`, s.columns, chosen);
}
{
  const p = reference.foldPlsPipeline;
  const template = pw.pipeline(pw.snv(), pw.foldPLSSelector({ supportModel: pw.pls({ components: 3 }) }), pw.pls({ components: 3 }));
  const cv = await pw.crossValidate(template, cal, { folds: 5 });
  check("SNV > FoldPLSSelector(vip) > PLS(3): out-of-fold, refitted per fold", relWorst(cv.predictions.values, p.predictions), 1e-10);
  const fitted = await template.fit(cal);
  same("…fitted on all rows: the kept columns", fitted.selectors[0].columns, p.kept);
  check("…test predictions", relWorst((await fitted.predict(test)).values, p.testPredictions), 1e-10);
  const resolved = template.describe()[1];
  same("describe() resolves the selector", resolved, { op: "FoldPLSSelector", version: 1, Method: "vip", Threshold: 1, SupportModel: { NumComponents: 3, Scale: false } });
  const again = await pw.crossValidate(pw.pipeline(...template.describe().slice(0, 2), pw.pls({ components: 3 })), cal, { folds: 5 });
  check("…and the resolved steps cross-validate the same", relWorst(again.predictions.values, cv.predictions.values), 0);
  const vip = await fitted.vip();
  truth("vip() of the final model scores the kept variables", vip.scores.length === p.kept.length && vip.columns.join() === p.kept.join());
}
for (const c of upstream.foldPls) {
  if (!c.pipeline) continue;
  const data = datasetOf(c.data.X, c.data.y);
  const [scaler, sel] = c.pipeline;
  const template = pw.pipeline(pw.standardScale({ withStd: scaler.WithStd }), pw.foldPLSSelector({ method: sel.Method, threshold: sel.Threshold, supportModel: pw.pls({ components: 2 }) }), pw.pls({ components: c.model.components }));
  const cv = await pw.crossValidate(template, data, { method: "venetian", folds: 3 });
  // The test's folds are mod(row-1, 3)+1: venetian blinds of 3.
  same(`PATworks: ${c.name}: folds`, cv.foldIds, c.data.folds);
  // Fold 1 by hand through the public API: scaler and selector fitted on its training rows.
  const trainIds = data.ids.filter((_, i) => c.data.folds[i] !== 0);
  const testIds = data.ids.filter((_, i) => c.data.folds[i] === 0);
  const foldFit = await template.fit(data.select(trainIds));
  const expected = (await foldFit.predict(data.select(testIds))).values;
  const got = cv.predictions.values.filter((_, i) => c.data.folds[i] === 0);
  check(`PATworks: ${c.name}`, relWorst(got, expected), c.expect.absTol);
}
typed('foldPLSSelector({ method: "sr" }) without a cut-off: INVALID_STEP (ThresholdRequired)', await expectError("INVALID_STEP", () => pw.pipeline(pw.foldPLSSelector({ method: "sr" }), pw.pls({ components: 2 })).fit(cal)));
typed("foldPLSSelector({ supportModel: pcr() }): INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.foldPLSSelector({ supportModel: pw.pcr({ components: 2 }) })));
typed("foldPLSSelector({ threshold: 1e308 }) keeps nothing: INVALID_STEP (NoFeaturesSelected)", await expectError("INVALID_STEP", () => pw.pipeline(pw.foldPLSSelector({ threshold: 1e308 }), pw.pls({ components: 2 })).fit(cal)));
typed("…and in crossValidate: CV_FAILED", await expectError("CV_FAILED", () => pw.crossValidate(pw.pipeline(pw.foldPLSSelector({ threshold: 1e308 }), pw.pls({ components: 2 })), cal, { folds: 5 })));
typed("foldPLSSelector({ threshold: Infinity }): INVALID_OPTION (JSON would carry null)", await expectError("INVALID_OPTION", () => pw.foldPLSSelector({ threshold: Infinity })));
typed("foldPLSSelector({ topK: 2, threshold: 1 }): INVALID_STEP (InvalidTopK)", await expectError("INVALID_STEP", () => pw.pipeline(pw.foldPLSSelector({ topK: 2, threshold: 1 }), pw.pls({ components: 2 })).fit(cal)));
console.log("");

// ------------------------------------------------------------------ interval searches
console.log("intervalPLSSearch");
const recipeSteps = { none: undefined, snv: [pw.snv()], msc: [pw.msc()] };
for (const c of reference.intervalSearch) {
  const options = { components: c.components, foldIds: c.folds, steps: recipeSteps[c.recipe], scale: c.scale, scoring: c.scoring, aggregation: c.aggregation };
  if (c.ranges) options.physicalIntervals = c.ranges;
  else Object.assign(options, { width: c.width, step: c.step });
  const r = await pw.intervalPLSSearch(cal, options);
  same(`${c.name}: best window and count`, [r.bestInterval, r.bestComponents], [c.bestWindow, c.bestComponents]);
  const table = c.table.flatMap((row) => row.scores.map((v) => v ?? NaN));
  const ours = c.table.flatMap((row) => Array.from(r.scores[row.window]));
  check(`${c.name}: every window and count`, Math.max(relWorst(ours, table), relWorst([r.bestScore], [c.bestScore])), 1e-10);
  check(`${c.name}: out-of-fold predictions of the best`, relWorst(r.bestCV.predictions.values, c.bestPredictions), 1e-10);
  if (c.testPredictions) check(`${c.name}: bestEstimator test predictions`, relWorst((await r.bestEstimator.predict(test)).values, c.testPredictions), 1e-10);
  if (c.windows) same(`${c.name}: windows of the axis ranges`, r.intervals.map((w) => w.columns), c.windows);
}
console.log("multiIntervalPLSSearch");
for (const c of reference.multiSearch) {
  const r = await pw.multiIntervalPLSSearch(cal, { components: c.components, foldIds: c.folds, steps: [pw.snv()], width: c.width, strategy: c.strategy, minIntervals: c.minIntervals, maxIntervals: c.maxIntervals, stopOnNoImprovement: c.stopOnNoImprovement });
  same(`${c.name}: windows, variables, count, combinations`, [r.selectedIntervals, r.selected.columns, r.bestComponents, r.evaluatedCandidates], [c.selectedIntervals, c.selected, c.bestComponents, c.evaluated]);
  same(`${c.name}: evaluation order`, r.subsets.map((s) => s.intervals), c.records.map((s) => s.intervals));
  check(`${c.name}: best score of every combination`, relWorst(r.subsets.map((s) => s.score), c.records.map((s) => s.bestScore)), 1e-10);
  check(`${c.name}: bestCV is the chosen combination's score`, relWorst([Math.sqrt(r.bestCV.predictions.values.reduce((t, v, i) => t + (v - cal.y[i]) ** 2, 0) / cal.rows)], [c.bestScore]), 1e-10);
}
console.log("IntervalPLSSelector as a pipeline step");
for (const c of reference.intervalSelector) {
  const template = pw.pipeline(pw.snv(), pw.intervalPLSSelector({ strategy: c.strategy, width: c.width, components: c.components }), pw.pls({ components: 3 }));
  const cv = await pw.crossValidate(template, cal, { folds: 4 });
  check(`SNV > IntervalPLSSelector(${c.strategy}) > PLS(3): out-of-fold`, relWorst(cv.predictions.values, c.predictions), 1e-10);
}
{
  const fitted = await pw.pipeline(pw.snv(), pw.intervalPLSSelector({ width: 100, step: 50, strategy: "single" }), pw.pls({ components: 3 })).fit(cal);
  const s = fitted.selectors[0];
  truth("a fitted selector reports its windows, count and columns", s.kind === "IntervalPLSSelector" && s.selectedIntervals.length === 1 && s.columns.length === 100 && s.columns[0] === s.selectedIntervals[0] * 50);
  same("its step survives describe() (as Step)", fitted.steps[1].Step, 50);
}
console.log("intervalSteps");
{
  const steps = pw.intervalSteps(cal, { width: reference.intervalSteps.widths });
  same("beer, widths 100 and 300: the windows", steps.map((s) => s.features), reference.intervalSteps.windows);
  same("PATworks: 20 variables, widths [5 10], steps [5 10]: 6 steps", pw.intervalSteps(20, { width: [5, 10], step: [5, 10] }).length, 6);
  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), steps[2], pw.pls({ components: 3 })), cal, { folds: 5 });
  truth("a window step cross-validates as selectFeatures", Number.isFinite(cv.rmse));
}

// PATworks' interval cases through the API.
console.log("PATworks' interval-search cases");
for (const c of upstream.interval) {
  const cols = c.data.columns ?? c.data.X[0].length;
  const data = datasetOf(c.data.X.map((row) => row.slice(0, cols)), c.data.y);
  const o = c.options;
  const options = { width: o.width, step: o.step, components: o.components, foldIds: c.data.folds, mandatoryFeatures: o.mandatoryFeatures, excludedFeatures: o.excludedFeatures, scoring: o.scoring, errorAction: o.errorAction };
  if (o.steps) options.steps = o.steps.map(({ step, ...rest }) => pw.step(step, rest));
  const multi = c.kind === "multi";
  if (multi) Object.assign(options, { strategy: o.strategy, minIntervals: o.minIntervals, maxIntervals: o.maxIntervals, maxCandidates: o.maxCandidates, stopOnNoImprovement: o.stopOnNoImprovement, improvementTolerance: o.improvementTolerance });
  const run = () => (multi ? pw.multiIntervalPLSSearch(data, options) : pw.intervalPLSSearch(data, options));
  if (c.error) {
    let message = "no error";
    try {
      await run();
    } catch (error) {
      message = error.details?.id ?? error.message;
    }
    truth(`${c.name}: ${c.error}`, message.includes(c.error), message);
    continue;
  }
  const r = await run();
  const e = c.expect;
  const problems = [];
  if (e.selected && r.selected.columns.join() !== e.selected.join()) problems.push("selected");
  if (e.selectedIntervals && r.selectedIntervals.join() !== e.selectedIntervals.join()) problems.push("windows");
  if (e.evaluated !== undefined && r.evaluatedCandidates !== e.evaluated) problems.push("evaluated");
  if (e.bestScoreBelow !== undefined && !(r.bestScore < e.bestScoreBelow)) problems.push("score");
  if (e.interval && r.intervals[e.interval[0]].columns.join() !== e.interval[1].join()) problems.push("interval");
  if (e.resultRows !== undefined && r.results.length !== e.resultRows) problems.push("rows");
  if (e.someFailed && !r.results.some((row) => row.status === "failed")) problems.push("failed rows");
  if (e.selectedHas !== undefined && !r.selected.columns.includes(e.selectedHas)) problems.push("mandatory");
  if (e.selectedLacks && e.selectedLacks.some((j) => r.selected.columns.includes(j))) problems.push("excluded");
  if (e.everyIntervalHas !== undefined && !r.intervals.every((w) => w.columns.includes(e.everyIntervalHas) && !w.columns.includes(e.noIntervalHas))) problems.push("intervals");
  if (e.testRmseBelow !== undefined) {
    const pred = (await r.bestEstimator.predict(datasetOf(c.data.Xtest, c.data.ytest))).values;
    const rmse = Math.sqrt(pred.reduce((t, v, i) => t + (v - c.data.ytest[i]) ** 2, 0) / pred.length);
    if (!(rmse < e.testRmseBelow)) problems.push(`test RMSE ${rmse}`);
  }
  if (e.refitEqualsPipeline) {
    const direct = await pw.pipeline(...options.steps, pw.selectFeatures({ features: r.selected.columns }), pw.pls({ components: r.bestComponents })).fit(data);
    if (relWorst((await r.bestEstimator.predict(data)).values, (await direct.predict(data)).values) > e.absTol) problems.push("refit");
  }
  truth(`PATworks: ${c.name}`, !problems.length, problems.join(", "));
}
{
  // A flat spectrum that only MSC inside a fold finds (Savitzky-Golay is first):
  // the row of the data, whether it trains or is held out, not its place in the fold.
  const X = Array.from({ length: 20 }, (_, i) => Array.from({ length: 30 }, (_, j) => (i === 13 ? 2 : 1 + 0.1 * i + Math.sin(0.5 * j + i) * (1 + 0.05 * i) + 0.02 * j * ((7 * i) % 5))));
  const data = datasetOf(X, X.map((_, i) => i + Math.sin(i)));
  const steps = [pw.savgol({ window: 3, polyOrder: 1 }), pw.msc()];
  for (const [how, foldIds] of [["in training", X.map((_, i) => i % 4)], ["held out", X.map((_, i) => (i === 13 || i === 15 ? 0 : 1 + (i % 3)))]]) {
    for (const search of ["intervalPLSSearch", "multiIntervalPLSSearch"]) {
      let error;
      await pw[search](data, { width: 10, components: [1, 2], steps, foldIds, errorAction: "error" }).catch((e) => (error = e));
      truth(`${search}, a flat spectrum ${how}: FLAT_SPECTRUM names it`, error?.code === "FLAT_SPECTRUM" && error.details.ids.join() === "R14" && error.message === "MSC is undefined for flat spectra: R14.", `${error?.code}: ${error?.message} ${JSON.stringify(error?.details)}`);
    }
  }
}
typed("an unknown strategy: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.multiIntervalPLSSearch(cal, { width: 100, strategy: "random" })));
typed("physicalIntervals and width: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.intervalPLSSearch(cal, { width: 100, physicalIntervals: [[1100, 1300]] })));
typed("an exhaustive search over budget: BUDGET_EXCEEDED", await expectError("BUDGET_EXCEEDED", () => pw.multiIntervalPLSSearch(cal, { width: 50, strategy: "exhaustive", maxIntervals: 3 })));
typed("a selector inside a search recipe: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.intervalPLSSearch(cal, { width: 100, steps: [pw.foldPLSSelector()] })));
typed("width: Infinity: INVALID_OPTION, not the default", await expectError("INVALID_OPTION", () => pw.intervalPLSSearch(cal, { width: Infinity })));
typed("intervalPLSSelector({ maxIntervals: NaN }): INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.intervalPLSSelector({ maxIntervals: NaN })));
same("intervalPLSSelector({ components: 3 }) tries 3 alone (PATworks' Components=3)", pw.intervalPLSSelector({ components: 3 }).components, [3]);
typed("an unknown option: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.intervalPLSSearch(cal, { widht: 100 })));
typed("foldIds and folds together: INVALID_SPLIT", await expectError("INVALID_SPLIT", () => pw.intervalPLSSearch(cal, { foldIds: cal.ids.map((_, i) => i % 4), folds: 4 })));
typed("every count above the window width: SEARCH_FAILED", await expectError("SEARCH_FAILED", () => pw.intervalPLSSearch(cal, { width: 2, components: [3] })));

// Findings of the review of ff19787: each check failed there.
console.log("review fixes");
{
  const started = performance.now();
  const selector = pw.intervalPLSSelector({ components: 1e9 });
  same("intervalPLSSelector({ components: 1e9 }) is that one count (nothing built from it)", selector.components, [1e9]);
  typed("intervalPLSSearch({ components: 1e9 }): SEARCH_FAILED (every window too narrow)", await expectError("SEARCH_FAILED", () => pw.intervalPLSSearch(cal, { width: 100, components: 1e9 })));
  typed("components: 2^53: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.intervalPLSSearch(cal, { width: 100, components: 2 ** 53 })));
  typed("components: [2.5]: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.multiIntervalPLSSearch(cal, { width: 100, components: [2.5] })));
  check("…all of that at once (s)", (performance.now() - started) / 1000, 10);

  // PATworks' Components=2 is that count alone, in every entry point.
  const window = cal.window(1100, 1298);
  const viaFactory = await pw.pipeline(pw.intervalPLSSelector({ width: 10, components: 5 }), pw.pls({ components: 2 })).fit(window);
  const viaStep = await pw.pipeline(pw.step("IntervalPLSSelector", { width: 10, components: 5 }), pw.pls({ components: 2 })).fit(window);
  same("intervalPLSSelector({ components: 5 }) = step(\"IntervalPLSSelector\", same): count 5, same windows", [viaFactory.selectors[0].bestComponents, viaFactory.selectors[0].selectedIntervals], [viaStep.selectors[0].bestComponents, viaStep.selectors[0].selectedIntervals]);
  same("…and that count is 5", viaFactory.selectors[0].bestComponents, 5);
  const single = await pw.intervalPLSSearch(cal, { width: 100, components: 3 });
  same("intervalPLSSearch({ components: 3 }) tries 3 LV only", [single.components, single.results.every((r) => r.components === 3)], [[3], true]);

  // A selection narrower on all rows than in every fold still cross-validates.
  const c = reference.foldWidthCase;
  const data = datasetOf(c.X, c.y);
  const template = pw.pipeline(pw.foldPLSSelector({ threshold: c.threshold, supportModel: pw.pls({ components: 1 }) }), pw.pls({ components: 3 }));
  const cv = await pw.crossValidate(template, data, { folds: 5 });
  check("FoldPLSSelector keeping 2 on all rows, >= 3 per fold, PLS(3): out-of-fold", relWorst(cv.predictions.values, c.predictions), 1e-10);
  truth("…RMSEC with 3 LV is NaN (the all-rows selection keeps 2), with 1-2 LV defined", Number.isNaN(cv.rmsec[2]) && Number.isFinite(cv.rmsec[1]), Array.from(cv.rmsec));

  // A fold's preprocessing error names the row of the whole data.
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648 - 0.5);
  const rows = Array.from({ length: 20 }, () => Array.from({ length: 6 }, rnd));
  const ys = rows.map((r) => 3 * r[2] + 3 * r[3] + 0.01 * rnd());
  rows[13].splice(0, 4, 100, 90, 5, 5);
  ys[13] = 1000;
  const flat = datasetOf(rows, ys);
  let named = "no error";
  try {
    await pw.crossValidate(pw.pipeline(pw.foldPLSSelector({ topK: 2 }), pw.snv(), pw.pls({ components: 1 })), flat, { folds: 4 });
  } catch (error) {
    named = `${error.code} ${JSON.stringify(error.details?.ids)}`;
  }
  same("flat after the fold's selection: FLAT_SPECTRUM naming R14 (row 13)", named, 'FLAT_SPECTRUM ["R14"]');

  // Messages name the function and the right bound.
  const message = async (run) => {
    try {
      await run();
      return "no error";
    } catch (error) {
      return error.message;
    }
  };
  const m1 = await message(() => pw.multiIntervalPLSSearch(cal, { width: 100, maxIntervals: 0 }));
  truth("multiIntervalPLSSearch's errors name it", m1.startsWith("multiIntervalPLSSearch: maxIntervals"), m1);
  const m2 = await message(() => pw.intervalSteps(10, { width: 0 }));
  truth("intervalSteps' errors name it and width", m2.startsWith("intervalSteps: width"), m2);
  const m3 = await message(() => pw.pipeline(pw.foldPLSSelector({ topK: 2.5 }), pw.pls({ components: 1 })).fit(cal));
  truth("topK 2.5: the bound is 1", m3.includes("TopK must be a whole number of at least 1"), m3);
  same("intervalSteps(10, { width: 4, step: 3 }): a scalar step", pw.intervalSteps(10, { width: 4, step: 3 }).map((s) => s.features), [[0, 1, 2, 3], [3, 4, 5, 6], [6, 7, 8, 9], [9]]);

  const disposed = await pw.pipeline(pw.foldPLSSelector({ topK: 5 }), pw.pls({ components: 2 })).fit(cal);
  disposed.dispose();
  typed("selectors of a disposed pipeline: STALE_HANDLE", await expectError("STALE_HANDLE", async () => disposed.selectors));
  const plain = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(cal);
  same("selectors of a pipeline without selectors: []", plain.selectors, []);
}
console.log("");

// ------------------------------------------------------------------ glucose cost
if (existsSync(root + "local-data/glucose.json")) {
  const meta = JSON.parse(readFileSync(root + "local-data/glucose.json", "utf8"));
  const raw = readFileSync(root + "local-data/glucose.X.f64");
  const X = new Float64Array(raw.buffer, raw.byteOffset, raw.byteLength / 8).slice();
  const { rows: n, cols: p } = meta;
  const glucose = new pw.Dataset({
    name: "glucose", axis: Float64Array.from({ length: p }, (_, j) => j), axisName: "variable", axisUnit: "index", responseName: "glucose", responseUnit: "g/L",
    X, y: Float64Array.from(meta.y), ids: Array.from({ length: n }, (_, i) => `G${i + 1}`), roles: Array(n).fill("calibration"),
    sourceRows: Array.from({ length: n }, (_, i) => i), source: {},
  });
  const TEN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  console.log(`glucose study shape (${n} x ${p}), 5 venetian folds, 1-10 LV (wall times on a shared VM)`);
  for (const [label, run] of [
    ["intervalPLSSearch, width 70 (39 windows), SNV", () => pw.intervalPLSSearch(glucose, { width: 70, components: TEN, steps: [pw.snv()] })],
    ["intervalPLSSearch, width 70, MSC refitted per fold", () => pw.intervalPLSSearch(glucose, { width: 70, components: TEN, steps: [pw.msc()] })],
    ["multiIntervalPLSSearch forward to 3 windows, width 70, SNV", () => pw.multiIntervalPLSSearch(glucose, { width: 70, components: TEN, steps: [pw.snv()], maxIntervals: 3 })],
  ]) {
    const t = performance.now();
    const r = await run();
    console.log(`    ${label}: ${((performance.now() - t) / 1000).toFixed(2)} s (windows ${r.selectedIntervals ?? r.bestInterval}, ${r.bestComponents} LV, RMSECV ${r.bestScore.toFixed(3)} g/L)`);
  }
  console.log("");
} else {
  console.log("glucose: local-data/ not found (python3 tools/convert_glucose.py /path/to/patworks), timing skipped\n");
}

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("The PLS-family API agrees with the NumPy reference and PATworks' test cases on every check.");
