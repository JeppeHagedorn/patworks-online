#!/usr/bin/env node
// Run the built WebAssembly module on the beer study, through the same
// analysis.js the page uses, and compare with the independent Python
// reference (crates/patworks-core/tests/fixtures/beer_reference.json).
//
//   node tools/check_wasm.mjs
//
// Exits non-zero when a difference exceeds its limit.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as wasm from "../web/pkg/patworks_wasm.js";
import { analyze, prepareStudy, nearestIndex } from "../web/analysis.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const bytes = readFileSync(root + "web/pkg/patworks_wasm_bg.wasm");
wasm.initSync({ module: bytes });

const study = prepareStudy(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const reference = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/beer_reference.json", "utf8"));

let failures = 0;
const maxAbs = (actual, expected) => {
  if (actual.length !== expected.length) throw new Error(`length ${actual.length} vs ${expected.length}`);
  let worst = 0;
  for (let i = 0; i < actual.length; i++) worst = Math.max(worst, Math.abs(actual[i] - expected[i]));
  return worst;
};
const check = (what, observed, limit) => {
  const ok = observed <= limit;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what.padEnd(38)} max |difference| ${observed.toExponential(2)}  (limit ${limit.toExponential(0)})`);
};
const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];

console.log(`patworks-wasm ${wasm.version()}, ${bytes.length} bytes of WebAssembly, Node ${process.version}`);
console.log(`reference: ${Object.entries(reference.versions).map(([k, v]) => `${k} ${v}`).join(", ")}\n`);

for (const entry of reference.cases) {
  for (const design of entry.cv) {
    const settings = {
      first: nearestIndex(study.axis, entry.window[0]),
      last: nearestIndex(study.axis, entry.window[1]) + 1,
      preprocess: entry.preprocess,
      cv: { method: design.method, folds: design.numFolds, blockSize: 1, seed: 0 },
      maxComponents: entry.maxComponents,
      numComponents: "auto",
      pcaComponents: entry.pca.numComponents,
    };
    const result = analyze(wasm, study, settings);
    console.log(`${entry.name}; ${design.method} CV, ${result.cv.numFolds} folds, ${result.p} variables`);

    check("fold ids", maxAbs(result.cv.foldIds, design.foldIds), 0);
    check("out-of-fold predictions (% Plato)", maxAbs(result.cv.outOfFold.flatMap((r) => [...r]), design.outOfFoldPredictions.flat()), 1e-10);
    check("RMSECV, 1-10 LV", maxAbs(result.cv.rmsecv, design.rmsecv), 1e-11);
    check("selected LVs", Math.abs(result.cv.best - design.bestNumComponents), 0);
    check("RMSEC, 1-10 LV", maxAbs(result.cv.rmsec, entry.pls.rmsec), 1e-11);
    check("test predictions, 1-10 LV (% Plato)", maxAbs(result.pls.predicted.flatMap((r) => [...r]), entry.pls.testPredictions.flat()), 1e-10);
    check("RMSEP, 1-10 LV", maxAbs(result.pls.rmsep, entry.pls.rmsep), 1e-11);
    const scale = Math.max(...entry.pca.scores.flat().map(Math.abs));
    check("PCA scores / max |score|", maxAbs(result.pca.scores, entry.pca.scores.flat()) / scale, 1e-12);
    check("PCA test scores / max |score|", maxAbs(result.pca.testScores, entry.pca.testScores.flat()) / scale, 1e-12);
    check("PCA explained variance ratio", maxAbs(result.pca.explainedVarianceRatio, entry.pca.explainedVarianceRatio), 1e-13);
    const t2 = [...result.pca.testT2].map((v, i) => v / entry.pca.testHotellingT2[i] - 1);
    check("PCA test Hotelling T2, relative", Math.max(...t2.map(Math.abs)), 1e-10);
    const q = [...result.pca.testQ].map((v, i) => v / entry.pca.testQResiduals[i] - 1);
    check("PCA test Q residuals, relative", Math.max(...q.map(Math.abs)), 1e-10);

    // Timing: median of 25 runs after warm-up.
    for (let i = 0; i < 5; i++) analyze(wasm, study, settings);
    const runs = Array.from({ length: 25 }, () => analyze(wasm, study, settings).timings);
    const t = (key) => median(runs.map((r) => r[key])).toFixed(2);
    const best = result.cv.best;
    console.log(
      `    ${best} LV: RMSECV ${result.cv.rmsecv[best - 1].toFixed(4)}, RMSEP ${result.pls.rmsep[best - 1].toFixed(4)} % Plato` +
        ` | median ms: preprocessing ${t("preprocess")}, CV ${t("crossValidation")}, PLS ${t("pls")}, PCA ${t("pca")}, total ${t("total")}\n`,
    );
  }
}

// ------------------------------------------------------------------
// The public API (web/patworks.js) on the handoff fixtures, Appendix A.
const pw = await import("../web/patworks.js");
await pw.load({ module: bytes });
console.log("patworks.js API, handoff Appendix A");

// A1: a nonsymmetric 2 x 3 matrix through the bindings, cell by cell.
const r = Math.sqrt(1.5);
const s = wasm.snv(Float64Array.from([1, 2, 3, 4, 5, 6]), 2, 3);
check("A1 SNV of [1 2 3; 4 5 6], cell by cell", maxAbs(s, [-r, 0, r, -r, 0, r]), 1e-15);
const flat = wasm.snv(Float64Array.from([2, 2, 2]), 1, 3);
check("A1 flat spectrum gives NaN (count of finite values)", flat.filter(Number.isFinite).length, 0);
const [rmse, r2, bias] = wasm.regressionMetrics(Float64Array.from([1, 2, 3]), Float64Array.from([2, 3, 4]));
check("A1 R2 is -0.5, not the squared correlation", Math.abs(r2 + 0.5) + Math.abs(rmse - 1) + Math.abs(bias - 1), 1e-15);

// A2: the first iPad calculation through the API, row by row.
const handoff = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/handoff_reference.json", "utf8")).beer;
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");
const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
const cvApi = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
const fitted = await template.fit(cal);
const evaluation = await pw.evaluate(test, await fitted.predict(test));
check("A2 fold membership (row i in fold i mod 5)", maxAbs(cvApi.foldIds, handoff.foldIds), 0);
check("A2 40 out-of-fold predictions (% Plato)", maxAbs(cvApi.predictions.values, handoff.outOfFoldPredictions), 1e-10);
check("A2 20 test predictions in source order (% Plato)", maxAbs(evaluation.rows.map((row) => row.predicted), handoff.testPredictions), 1e-10);
const shareFirstTwo = evaluation.rows[0].squaredErrorShare + evaluation.rows[1].squaredErrorShare;
check("A2 RMSECV, RMSEP, bias, R2, share of T1+T2", maxAbs([cvApi.rmse, evaluation.rmse, evaluation.bias, evaluation.r2, shareFirstTwo], handoff.stats), 1e-12);
check("A2 test ids in source order", evaluation.rows.slice(0, 3).map((row) => row.id).join() === "T1,T2,T3" ? 0 : 1, 0);
const expectError = async (code, run) => {
  try {
    await run();
    return `no error (expected ${code})`;
  } catch (error) {
    return error.code === code ? 0 : `${error.code}: ${error.message}`;
  }
};
const typed = (what, outcome) => {
  if (outcome !== 0) failures++;
  console.log(`    ${outcome === 0 ? "ok  " : "FAIL"} ${what}${outcome === 0 ? "" : `: ${outcome}`}`);
};
typed("a model refuses another wavelength axis: AXIS_MISMATCH", await expectError("AXIS_MISMATCH", () => fitted.predict(test.window(1100, 1328))));
const shifted = new pw.Dataset({ ...test, axis: test.axis.map((v) => v + 2) });
typed("a shifted axis with the same column count: AXIS_MISMATCH", await expectError("AXIS_MISMATCH", () => fitted.predict(shifted)));
const flatRow = new pw.Dataset({ ...test, X: test.X.map((v, k) => (k < test.cols ? 1 : v)) });
for (const level of [1, 0.1, 3.2]) {
  // 0.1 and 3.2 are not exact in binary: SNV alone gives +-1 there, not NaN.
  const flat = new pw.Dataset({ ...test, X: test.X.map((v, k) => (k < test.cols ? level : v)) });
  typed(`a flat spectrum at ${level} before SNV: FLAT_SPECTRUM`, await expectError("FLAT_SPECTRUM", () => fitted.predict(flat)));
}
const holed = new pw.Dataset({ ...test, X: test.X.map((v, k) => (k === test.cols + 5 ? NaN : v)) });
typed("a missing value in T2: NON_FINITE, not FLAT_SPECTRUM", await expectError("NON_FINITE", () => fitted.predict(holed)));
typed("a row position outside the data: UNKNOWN_ROW", await expectError("UNKNOWN_ROW", () => test.take([20])));
typed("scoring no predictions: EMPTY", await expectError("EMPTY", () => pw.evaluate(test, { ids: [], values: new Float64Array(0) })));
typed("2.5 folds: INVALID_SPLIT", await expectError("INVALID_SPLIT", () => pw.crossValidate(template, cal, { folds: 2.5 })));
check("venetian options resolve with blockSize 1", JSON.stringify(pw.resolveSplit(40, { folds: 5 })) === JSON.stringify({ method: "venetian", folds: 5, blockSize: 1, seed: 0 }) ? 0 : 1, 0);

// Test references cannot reach the fit: change every test reference in the
// whole study, select the calibration role, fit again -> identical
// coefficients. Changing one calibration reference must change them, or the
// check could not fail.
const coefBefore = fitted.coef.slice();
const isTest = beer.roles.map((role) => role === "test");
const testShifted = new pw.Dataset({ ...beer, y: beer.y.map((v, i) => (isTest[i] ? v + 100 : v)) });
const refit = await template.fit(testShifted.role("calibration"));
check("changing every test reference leaves the coefficients unchanged", maxAbs(refit.coef, coefBefore), 0);
refit.dispose();
const calShifted = new pw.Dataset({ ...beer, y: beer.y.map((v, i) => (i === 0 ? v + 1 : v)) });
const moved = await template.fit(calShifted.role("calibration"));
check("…while changing one calibration reference changes them", maxAbs(moved.coef, coefBefore) > 1e-6 ? 0 : 1, 0);
moved.dispose();

// coef and intercept reproduce predict on the transformed spectra, unscaled and scaled.
const transformed = wasm.snv(test.X, test.rows, test.cols);
const linear = (coef, intercept) => Array.from({ length: test.rows }, (_, i) => {
  let total = intercept;
  for (let j = 0; j < test.cols; j++) total += transformed[i * test.cols + j] * coef[j];
  return total;
});
const direct = await fitted.predict(test);
check("SNV rows . coef + intercept = predict (% Plato)", maxAbs(linear(fitted.coef, fitted.intercept), direct.values), 1e-10);
const scaledModel = wasm.PlsModel.fit(wasm.snv(cal.X, cal.rows, cal.cols), cal.y, cal.rows, cal.cols, 4, true);
check(
  "with autoscaling too (scale = true)",
  maxAbs(linear(scaledModel.coef(4), scaledModel.intercept(4)), scaledModel.predict(transformed, test.rows, 4)),
  1e-10,
);
const calTransformed = wasm.snv(cal.X, cal.rows, cal.cols);
let column100 = 0;
for (let i = 0; i < cal.rows; i++) column100 += calTransformed[i * cal.cols + 100] / cal.rows;
check("xMean is the calibration mean of the transformed spectra (column 101)", Math.abs(fitted.xMean[100] - column100), 1e-13);
scaledModel.free();
fitted.dispose();
typed("a disposed model: STALE_HANDLE", await expectError("STALE_HANDLE", () => fitted.predict(test)));
// CSV: beer written by toCSV and read back by fromCSV gives the same data
// and bit-identical predictions; the Danish layout (semicolon, decimal comma)
// too; malformed files give typed errors.
const csvText = pw.datasets.toCSV(beer);
const fromCsv = pw.datasets.fromCSV(csvText, { axisUnit: "nm" });
const same = (a, b) => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));
check(
  "CSV round trip: ids, roles, axis, spectra and references identical",
  [same(fromCsv.ids, beer.ids), same(fromCsv.roles, beer.roles), same(fromCsv.axis, beer.axis), same(fromCsv.X, beer.X), same(fromCsv.y, beer.y)].every(Boolean) ? 0 : 1,
  0,
);
const csvFit = await template.fit(fromCsv.role("calibration"));
const csvPredictions = await csvFit.predict(fromCsv.role("test"));
csvFit.dispose();
check("CSV round trip: SNV-PLS4 test predictions bit-identical", maxAbs(csvPredictions.values, handoff.testPredictions) <= 1e-10 && same(csvPredictions.values, (await (async () => {
  const f = await template.fit(cal);
  const v = (await f.predict(test)).values;
  f.dispose();
  return v;
})())) ? 0 : 1, 0);
const danish = csvText
  .trim()
  .split("\n")
  .map((line, k) => (k === 0 ? line.replaceAll(",", ";") : line.split(",").map((cell) => cell.replace(".", ",")).join(";")))
  .join("\r\n");
const fromDanish = pw.datasets.fromCSV(danish);
check("CSV with semicolons and decimal commas reads the same numbers", same(fromDanish.X, beer.X) && same(fromDanish.y, beer.y) ? 0 : 1, 0);
const csvError = (text, options) => {
  try {
    pw.datasets.fromCSV(text, options);
    return "no error";
  } catch (error) {
    return error instanceof pw.PatworksError ? error.code : `untyped ${error}`;
  }
};
check(
  "CSV errors: no axis, unsorted axis, duplicate id, bad number, two candidate responses, unknown role",
  JSON.stringify([
    csvError("id,y\na,1\n"),
    csvError("id,y,1,3,2\na,1,1,2,3\n"),
    csvError("id,y,1,2\na,1,1,2\na,2,2,3\n"),
    csvError("id,y,1,2\na,1,x,2\n"),
    csvError("id,y,z,1,2\na,1,2,1,2\n"),
    csvError("id,role,y,1,2\na,training,1,1,2\nb,maybe,1,1,2\n"),
  ]) === JSON.stringify(["NO_AXIS", "AXIS_NOT_MONOTONIC", "DUPLICATE_ID", "INVALID_NUMBER", "AMBIGUOUS_RESPONSE", "UNKNOWN_ROLE"])
    ? 0
    : 1,
  0,
);
check(
  "CSV real-world variants: pandas index, transposed refused, decimal-comma axis, ids with dots, thousands refused, Excel blank rows",
  JSON.stringify([
    pw.datasets.fromCSV(",y,400,402\n0,5.1,0.1,0.2\n1,6.2,0.3,0.4\n2,7,0.5,0.6\n").y[1],
    csvError("nm,1,2,3\n400,0.1,0.2,0.3\n402,0.1,0.2,0.3\n404,0.1,0.2,0.3\n"),
    pw.datasets.fromCSV("nm,1,2,3\n400,0.1,0.2,0.3\n402,0.4,0.5,0.6\n", { layout: "columns" }).X[1],
    Array.from(pw.datasets.fromCSV("id;3999,64;4003,49\na;0,25;0,26\n").axis),
    pw.datasets.fromCSV("id;y;400;402\nLot 1.2;5,1;0,25;0,26\n").ids[0],
    csvError("id;y;400;402\na;1.234;0,25;0,26\n"),
    pw.datasets.fromCSV("id;y;400;402\na;5;0,1;0,2\n;;;\n;;;\n").rows,
    csvError(undefined),
  ]) === JSON.stringify([6.2, "TRANSPOSED", 0.4, [3999.64, 4003.49], "Lot 1.2", "MIXED_DECIMALS", 1, "NO_TEXT"])
    ? 0
    : 1,
  0,
);
const odd = new pw.Dataset({ ...pw.datasets.fromCSV("id,glucose (enzymatic),1,2\na,1,Infinity,2\n", { response: "glucose (enzymatic)" }) });
const oddBack = pw.datasets.fromCSV(pw.datasets.toCSV(odd));
check("CSV round trip keeps a bracketed name and Infinity", oddBack.responseName === odd.responseName && oddBack.X[0] === Infinity ? 0 : 1, 0);
// A1.5 scoring units: one batch with one zero error, another with three
// errors of 2. Pooled RMSE sqrt(3), equal-batch sqrt(2), mean batch RMSE 1;
// duplicating the larger batch's predictions changes the pooled score only.
const units = (rows) =>
  new pw.Dataset({
    name: "units",
    axis: Float64Array.from([1, 2]),
    axisName: "x",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: new Float64Array(rows.length * 2),
    y: Float64Array.from(rows, () => 0),
    ids: rows.map((_, i) => `r${i}`),
    roles: rows.map(() => "calibration"),
    groups: rows.map(([group]) => group),
    sourceRows: rows.map((_, i) => i),
  });
const scoreUnits = async (rows) => {
  const data = units(rows);
  return (await pw.evaluate(data, { ids: data.ids, values: Float64Array.from(rows, ([, error]) => error) }, { by: "group" })).rmseByGroup;
};
const a15 = await scoreUnits([["A", 0], ["B", 2], ["B", 2], ["B", 2]]);
const a15twice = await scoreUnits([["A", 0], ["B", 2], ["B", 2], ["B", 2], ["B", 2], ["B", 2], ["B", 2]]);
check(
  "A1.5 pooled, equal-batch and mean-batch RMSE: sqrt(3), sqrt(2), 1",
  maxAbs([a15.pooled, a15.equalGroup, a15.meanGroup], [Math.sqrt(3), Math.sqrt(2), 1]),
  1e-15,
);
check(
  "A1.5 duplicating the larger batch changes the pooled score only",
  maxAbs([a15twice.equalGroup, a15twice.meanGroup], [a15.equalGroup, a15.meanGroup]) === 0 && a15twice.pooled > a15.pooled ? 0 : 1,
  0,
);
// Preprocessing through the API: refusals the review asked for.
{
  const beerData = beer;
  const cal = beerData.role("calibration");
  const fitted = await pw.pipeline(pw.msc(), pw.pls({ components: 5 })).fit(cal);
  const flatTest = new pw.Dataset({ ...beerData.role("test"), X: Float64Array.from(beerData.role("test").X).fill(1, 0, cal.cols) });
  let code = null;
  try {
    await fitted.predict(flatTest);
  } catch (error) {
    code = `${error.code} ${error.details?.ids?.join(",")}`;
  }
  check("MSC refuses a flat spectrum (constant 1, which rounding would let through)", code === "FLAT_SPECTRUM T1" ? 0 : 1, 0);
  fitted.dispose();
  const typed = await pw.pipeline(pw.selectFeatures({ features: [1100, 1200], axis: cal.axis }), pw.pls({ components: 1 })).fit(cal);
  check("typed-array options (an axis) are accepted", typed.outputAxis.join(",") === "1100,1200" ? 0 : 1, 0);
  typed.dispose();
  let ddof = null;
  try {
    pw.pipeline(pw.standardScale({ ddof: 1 }), pw.pls({ components: 1 })).describe();
  } catch (error) {
    ddof = error.code;
  }
  check("an unknown option (ddof on a scaler) is refused", ddof === "INVALID_STEP" ? 0 : 1, 0);
}

// Outlier diagnostics through the API agree with the page's analysis and
// with the independent recomputation (tools/make_outlier_reference.py).
{
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  const calibrationDiag = await fitted.diagnostics();
  const testDiag = await fitted.diagnostics(test);
  const both = { limits: calibrationDiag.limits, rows: [...calibrationDiag.rows, ...testDiag.rows] };
  // Ids never decide the cohort: a test set relabelled with calibration ids is still scored as new rows.
  const relabelled = new pw.Dataset({ ...test, ids: cal.ids.slice(0, test.rows) });
  const clash = await fitted.diagnostics(relabelled);
  check("diagnostics: ids that match calibration ids do not make rows calibration rows", maxAbs(clash.rows.map((r) => r.t2), testDiag.rows.map((r) => r.t2)) === 0 && clash.rows.every((r) => r.cohort === "new") ? 0 : 1, 0);
  let notCal = null;
  try {
    await fitted.diagnostics(test, { cohort: "calibration" });
  } catch (error) {
    notCal = error.code;
  }
  check("diagnostics: cohort calibration refuses rows that are not the calibration rows", notCal === "NOT_CALIBRATION" ? 0 : 1, 0);
  const independent = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/outliers_independent.json", "utf8")).cases.find((c) => c.name === "pls4_snv_c0.95");
  const rel = (a, b) => Math.abs(a - b) / Math.abs(b);
  const first = calibrationDiag.rows[0];
  check("diagnostics: calibration rows are compared with the calibration-row T² limit", rel(first.t2Ratio, first.t2 / independent.t2CalibrationLimit), 1e-12);
  check("diagnostics: T² new-row limit vs scipy.stats", rel(both.limits.t2, independent.t2PredictionLimit), 1e-12);
  check("diagnostics: Q Jackson-Mudholkar limit vs numpy/scipy", rel(both.limits.q, independent.qJacksonMudholkar), 1e-9);
  check("diagnostics: DModX limit", rel(both.limits.dmodx, independent.dmodxLimit), 1e-12);
  const calRows = calibrationDiag.rows;
  const newRows = testDiag.rows;
  check("diagnostics: calibration T² and Q", Math.max(maxAbs(calRows.map((r) => r.t2), independent.t2Cal) / 10, maxAbs(calRows.map((r) => r.q), independent.qCal)), 1e-12);
  check("diagnostics: test T² and DModX as new rows", Math.max(maxAbs(newRows.map((r) => r.t2), independent.t2Test) / 10, maxAbs(newRows.map((r) => r.dmodx), independent.dmodxTest)), 1e-11);
  const page = analyze(wasm, study, { first: 0, last: 926, preprocess: "snv", cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: 4, pcaComponents: 6 });
  check("diagnostics: the page's outlier panel uses the same numbers", Math.max(maxAbs(page.outliers.q, independent.qCal), maxAbs(page.outliers.qTest, independent.qTest), rel(page.outliers.limits.q, both.limits.q)), 1e-12);
  fitted.dispose();
}

// A1.4 moving-block SD: one channel [0 2 2 2 2], block 2, threshold 0.1, three
// blocks: SDs [sqrt 2, 0, 0, 0], end point at the fifth scan (index 4). With
// times [0 1 2 20 21] s and a reset for gaps over 5 s, no end point.
const a14scans = { X: Float64Array.from([0, 2, 2, 2, 2]), rows: 5, cols: 1 };
const a14 = await pw.movingBlockSD(a14scans, { blockSize: 2, threshold: 0.1, consecutive: 3 });
check("A1.4 block SDs [sqrt 2, 0, 0, 0]", maxAbs(a14.value, [Math.SQRT2, 0, 0, 0]), 1e-15);
check("A1.4 end point at the fifth scan", a14.endPoint?.scan === 4 ? 0 : 1, 0);
const a14gap = await pw.movingBlockSD(a14scans, { blockSize: 2, threshold: 0.1, consecutive: 3, time: [0, 1, 2, 20, 21], maxGap: 5 });
check("A1.4 a gap over 5 s resets the run: no end point", a14gap.endPoint === null && a14gap.blocks[2].gap ? 0 : 1, 0);
const a14equal = await pw.movingBlockSD(a14scans, { blockSize: 2, threshold: Math.SQRT2 });
check("A1.4 strictly below: a threshold equal to a block SD does not qualify", a14equal.blocks[0].below === false && a14equal.endPoint.scan === 2 ? 0 : 1, 0);
const a14stream = pw.movingBlockStream({ blockSize: 2, threshold: 0.1, consecutive: 3 });
const streamed = [0, 2, 2, 2, 2].map((v) => a14stream.push([v]));
check("A1.4 the stream gives the same blocks and end point", maxAbs(streamed.slice(1).map((b) => b.value), a14.value) === 0 && a14stream.endPoint === 4 && streamed[0] === null ? 0 : 1, 0);
a14stream.dispose();

const grouped = pw.datasets.fromCSV("id,batch,y,1,2,3\na,B2,1.5,1,2,3\nb,B10,2.5,2,1,1\nc,B2,3.1,3,1,2\nd,B1,2.2,1,1,2\n");
check("CSV batch column: groups read and sorted naturally", JSON.stringify(grouped.groupNames()) === JSON.stringify(["B1", "B2", "B10"]) ? 0 : 1, 0);
const runAsResponse = new pw.Dataset({ ...units([["A", 0], ["B", 0]]), groups: undefined, responseName: "run", y: Float64Array.from([3.2, 4.1]) });
const runBack = pw.datasets.fromCSV(pw.datasets.toCSV(runAsResponse));
const twoGroupColumns = pw.datasets.fromCSV("id,batch,run,y,1,2\na,B1,3,1.5,1,2\nb,B1,3,2.5,2,1\nc,B2,7,3.1,1,1\n", { group: "batch" });
// Rows a and c (both B2) fall in folds 0 and 2 of three venetian folds.
const leaky = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), grouped, { method: "venetian", folds: 3 });
const alikeCv = await pw.crossValidate(
  pw.pipeline(pw.pls({ components: 1 })),
  pw.datasets.fromCSV("id,batch,y,1,2,3\na,B1,1.5,1,2,3\nb,b1,2.5,2,1,1\nc,B2,3.1,3,1,2\nd,B02,2.2,1,1,2\ne,B3,2.9,2,2,1\n"),
  { method: "groups" },
);
check(
  "groups: response named run reads back, batch and run need naming, leaks and look-alike names are warned about",
  JSON.stringify([
    runBack.responseName,
    Array.from(runBack.y),
    runBack.groups,
    csvError("id,batch,run,1,2\na,B1,3,1,2\nb,B1,3,2,1\n"),
    pw.datasets.fromCSV("id,batch,run,1,2\na,B1,3.5,1,2\nb,B2,4.5,2,1\n", { response: "run" }).y[1],
    twoGroupColumns.groupNames(),
    /have rows in more than one fold/.test(leaky.warnings[0] ?? ""),
    /(B1 \/ b1|b1 \/ B1).*(B02 \/ B2|B2 \/ B02)/.test(alikeCv.warnings.join(" ")),
    pw.datasets.fromCSV("id,lot,y,1,2\na,Lote\u0301,1.5,1,2\nb,Lot\u00e9,2.5,2,1\nc,X,3.5,1,1\n").groupNames().length,
  ]) === JSON.stringify(["run", [3.2, 4.1], null, "AMBIGUOUS_GROUP", 4.5, ["B1", "B2"], true, true, 2])
    ? 0
    : 1,
  0,
);
// The page's pipeline on a dataset read from CSV: beer through CSV gives
// bit-identical results to beer from its JSON; an all-calibration file runs
// with an empty test set.
const { studyFromDataset } = await import("../web/analysis.js");
const viaCsv = analyze(wasm, studyFromDataset(fromCsv), { first: 0, last: 926, preprocess: "snv", cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: 4, pcaComponents: 6 });
const viaJson = analyze(wasm, study, { first: 0, last: 926, preprocess: "snv", cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: 4, pcaComponents: 6 });
check(
  "page pipeline: beer through CSV is bit-identical to beer from JSON",
  same(viaCsv.cv.rmsecv, viaJson.cv.rmsecv) && same(viaCsv.pls.predicted[3], viaJson.pls.predicted[3]) && same(viaCsv.pca.scores, viaJson.pca.scores) ? 0 : 1,
  0,
);
const calOnly = analyze(wasm, studyFromDataset(fromCsv.role("calibration")), { first: 0, last: 926, preprocess: "snv", cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: "auto", pcaComponents: 6 });
check(
  "page pipeline: no test rows, cross-validation only",
  calOnly.nTest === 0 && calOnly.pls.predicted[0].length === 0 && Number.isNaN(calOnly.pls.rmsep[0]) && Math.abs(calOnly.cv.rmsecv[3] - 1.186414282) < 1e-9 ? 0 : 1,
  0,
);
const gappy = pw.datasets.fromCSV("id,y,1,2,3\na,1.5,1,2,3\nb,2.5,2,NA,1\nc,3.1,3,1,2\n");
typed("a missing value read from CSV is refused at fit, naming the row: NON_FINITE", await expectError("NON_FINITE", () => pw.pipeline(pw.pls({ components: 1 })).fit(gappy)));
// Sample selection (patworks.modelSelection.selectSamples) through the API:
// PATworks' hand cases, typed errors, and every case of the independent
// NumPy reference (tools/make_sample_selection_reference.py), indices exact.
console.log("\npatworks.js API, sample selection (Kennard-Stone, DUPLEX)");
{
  const tiny = (values, extra = {}) =>
    new pw.Dataset({
      name: "tiny",
      axis: Float64Array.from([1]),
      axisName: "x",
      axisUnit: "",
      responseName: "y",
      responseUnit: "",
      X: Float64Array.from(values),
      y: new Float64Array(values.length),
      ids: values.map((_, i) => "abcdefghij"[i]),
      roles: values.map(() => "calibration"),
      sourceRows: values.map((_, i) => i),
      ...extra,
    });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const line = tiny([0, 1, 4, 8, 13, 20]);
  const ks3 = await pw.selectSamples(line, { count: 3 });
  const dx3 = await pw.selectSamples(line, { count: 3, method: "duplex" });
  check(
    "hand case [0 1 4 8 13 20], 3: rows 1 4 6, picked 1 6 4; DUPLEX the same rows",
    same([ks3.ids, ks3.order, ks3.testIds, ks3.positions, dx3.ids, dx3.testIds], [["a", "d", "f"], ["a", "f", "d"], ["b", "c", "e"], [0, 3, 5], ["a", "d", "f"], ["b", "c", "e"]]) ? 0 : 1,
    0,
  );
  const one = await pw.selectSamples(line, { count: 1 });
  const ties = await pw.selectSamples(new pw.Dataset({ ...tiny([1, 1, 1, 1, 1]), axis: Float64Array.from([1, 2, 3]), X: new Float64Array(15).fill(1) }), { count: 3 });
  const subset = await pw.selectSamples(line, { count: 2, included: ["f", "b", "d"] });
  const grouped = await pw.selectSamples(tiny([0, 0.2, 4, 4.2, 10, 10.2], { groups: ["1", "1", "2", "2", "3", "3"] }), { count: 2, by: "group" });
  check(
    "one row: farthest from the centroid; duplicates: earlier rows; included rows; whole groups",
    same([one.ids, ties.order, subset.ids, subset.testIds, subset.excludedIds, grouped.ids, grouped.groups, grouped.testIds], [["f"], ["a", "b", "c"], ["b", "f"], ["d"], ["a", "c", "e"], ["a", "b", "e", "f"], ["1", "3"], ["c", "d"]]) ? 0 : 1,
    0,
  );
  const none = await pw.selectSamples(line, { count: 0 });
  const all = await pw.selectSamples(line, { count: 6, method: "duplex" });
  check("count 0 and count = every row", none.ids.length === 0 && none.testIds.length === 6 && all.ids.length === 6 && all.testIds.length === 0 ? 0 : 1, 0);
  check("Kennard-Stone warns that its leftover test rows are interior", /optimistic/.test(ks3.warnings[0] ?? "") && dx3.warnings.length === 0 ? 0 : 1, 0);
  typed("count above the candidates: SELECTION_COUNT", await expectError("SELECTION_COUNT", () => pw.selectSamples(line, { count: 7 })));
  typed("a group cut by included: PARTIAL_GROUP", await expectError("PARTIAL_GROUP", () => pw.selectSamples(tiny([1, 2, 3, 4, 5, 6], { groups: ["1", "1", "2", "2", "3", "3"] }), { count: 1, by: "group", included: ["a", "c", "d", "e", "f"] })));
  typed("a misspelt option: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.selectSamples(line, { count: 2, metod: "duplex" })));
  typed("an unknown method: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.selectSamples(line, { count: 2, method: "random" })));
  typed("scores without components: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.selectSamples(line, { count: 2, on: "scores" })));
  typed("an unknown included id: UNKNOWN_ID", await expectError("UNKNOWN_ID", () => pw.selectSamples(line, { count: 1, included: ["z"] })));
  typed("by group without groups: NO_GROUPS", await expectError("NO_GROUPS", () => pw.selectSamples(line, { count: 1, by: "group" })));
  typed("a missing value: NON_FINITE", await expectError("NON_FINITE", () => pw.selectSamples(tiny([0, NaN, 2]), { count: 1 })));
  typed("a flat spectrum before SNV: FLAT_SPECTRUM", await expectError("FLAT_SPECTRUM", () => pw.selectSamples(new pw.Dataset({ ...beer, X: beer.X.map((v, k) => (k < beer.cols ? 1 : v)) }), { count: 3, steps: [pw.snv()] })));

  // Review findings: no silent wrap-around of count or components at the
  // wasm boundary, role names checked as own keys, no trap on rows*cols
  // overflow, and rows outside `included` never checked or transformed.
  const groupedLine = tiny([0, 0.2, 4, 4.2, 10, 10.2], { groups: ["1", "1", "2", "2", "3", "3"] });
  typed("by group, count 2^32 + 1: SELECTION_COUNT (no wrap to 1)", await expectError("SELECTION_COUNT", () => pw.selectSamples(groupedLine, { count: 2 ** 32 + 1, by: "group" })));
  typed("by group, count 2^32: SELECTION_COUNT (no wrap to 0)", await expectError("SELECTION_COUNT", () => pw.selectSamples(groupedLine, { count: 2 ** 32, by: "group" })));
  typed("a cut group before a huge count: PARTIAL_GROUP, as PATworks", await expectError("PARTIAL_GROUP", () => pw.selectSamples(groupedLine, { count: 2 ** 32, by: "group", included: ["a", "c", "d"] })));
  typed("components 2^32 + 2: COMPONENTS_UNAVAILABLE (no wrap to 2)", await expectError("COMPONENTS_UNAVAILABLE", () => pw.selectSamples(beer, { count: 3, on: "scores", components: 2 ** 32 + 2 })));
  const rawError = (run) => {
    try {
      run();
      return "no error";
    } catch (error) {
      return error instanceof WebAssembly.RuntimeError ? `trap: ${error.message}` : error.message;
    }
  };
  const none32 = new Uint32Array(0);
  const rawCount = rawError(() => wasm.selectSamples(Float64Array.from([0, 1, 4, 8, 13, 20]), 6, 1, 2 ** 32 + 1, "kennard-stone", Uint32Array.from([0, 0, 1, 1, 2, 2]), none32, false));
  const rawFraction = rawError(() => wasm.selectSamples(Float64Array.from([0, 1, 4]), 3, 1, 1.5, "kennard-stone", none32, none32, false));
  const rawHuge = rawError(() => wasm.selectSamples(new Float64Array(0), 65536, 65536, 1, "kennard-stone", none32, none32, false));
  check(
    "raw binding: count 2^32 + 1 and 1.5 refused, 65536 x 65536 with an empty buffer a JsError (not a trap)",
    /SelectionCount/.test(rawCount) && /mustBeInteger/.test(rawFraction) && /patworks:arguments:Size/.test(rawHuge) ? 0 : 1,
    0,
  );
  if (!/patworks:arguments:Size/.test(rawHuge)) console.log(`      ${rawCount} | ${rawFraction} | ${rawHuge}`);
  const fourRows = tiny([0, 1, 5, 9]);
  const fourSel = await pw.selectSamples(fourRows, { count: 2 });
  const roleCodes = [];
  for (const role of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    for (const key of ["selected", "rest"]) {
      try {
        fourRows.assignRoles(fourSel, { [key]: role });
        roleCodes.push("accepted");
      } catch (error) {
        roleCodes.push(error.code);
      }
    }
  }
  check("assignRoles refuses inherited names (constructor, toString, __proto__, ...): INVALID_OPTION", roleCodes.every((c) => c === "INVALID_OPTION") ? 0 : 1, 0);
  const calIds = beer.ids.filter((id) => id.startsWith("C"));
  const flatT20 = new pw.Dataset({ ...beer, X: beer.X.map((v, k) => (k >= (beer.rows - 1) * beer.cols ? 1 : v)) });
  const nanT20 = new pw.Dataset({ ...beer, X: beer.X.map((v, k) => (k === (beer.rows - 1) * beer.cols + 3 ? NaN : v)), y: beer.y.map((v, i) => (i === beer.rows - 1 ? NaN : v)) });
  const withFlat = await pw.selectSamples(flatT20, { count: 5, steps: [pw.snv()], included: calIds });
  const onCal = await pw.selectSamples(flatT20.select(calIds), { count: 5, steps: [pw.snv()] });
  const scoresFlat = await pw.selectSamples(flatT20, { count: 5, steps: [pw.snv()], on: "scores", components: 4, included: calIds });
  const scoresCal = await pw.selectSamples(flatT20.select(calIds), { count: 5, steps: [pw.snv()], on: "scores", components: 4 });
  const yNan = await pw.selectSamples(nanT20, { count: 5, on: "y", included: calIds });
  const xNan = await pw.selectSamples(nanT20, { count: 5, included: calIds });
  const yCal = await pw.selectSamples(beer.select(calIds), { count: 5, on: "y" });
  const xCal = await pw.selectSamples(beer.select(calIds), { count: 5 });
  check(
    "rows outside included (flat T20, NaN in T20) are not checked: same picks as on the candidates alone",
    same([withFlat.order, scoresFlat.order, yNan.order, xNan.order, withFlat.excludedIds.length], [onCal.order, scoresCal.order, yCal.order, xCal.order, 20]) ? 0 : 1,
    0,
  );
  typed("…while a flat candidate is still refused: FLAT_SPECTRUM", await expectError("FLAT_SPECTRUM", () => pw.selectSamples(flatT20, { count: 2, steps: [pw.snv()], included: ["T20", "C1", "C2"] })));

  const reference = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/sample_selection_reference.json", "utf8"));
  let beerCases = 0;
  let mismatches = [];
  for (const c of reference.cases) {
    const ids = (positions) => positions.map((i) => beer.ids[i]);
    let got;
    if (c.data.startsWith("beer")) {
      beerCases++;
      const data = c.groups ? new pw.Dataset({ ...beer, groups: c.groups }) : beer;
      const options = {
        count: c.count,
        method: c.method,
        scale: c.scale,
        ...(c.data === "beer-snv" ? { steps: [pw.snv()] } : {}),
        ...(c.data === "beer-snv-scores5" ? { steps: [pw.snv()], on: "scores", components: 5 } : {}),
        ...(c.data === "beer-y" ? { on: "y" } : {}),
        ...(c.groups ? { by: "group" } : {}),
        ...(c.included ? { included: ids(c.included) } : {}),
      };
      const s = await pw.selectSamples(data, options);
      got = [s.order, s.ids, s.testIds];
      if (!same(got, [ids(c.order), ids(c.indices), ids(c.test)])) mismatches.push(`${c.data} ${c.method} ${c.count}`);
    } else {
      const rows = reference.datasets[c.data];
      const out = wasm.selectSamples(Float64Array.from(rows.flat()), rows.length, rows[0].length, c.count, c.method, new Uint32Array(0), new Uint32Array(0), c.scale);
      got = [Array.from(out.selectionOrder), Array.from(out.indices), Array.from(out.testIndices)];
      out.free();
      if (!same(got, [c.order, c.indices, c.test])) mismatches.push(`${c.data} ${c.method} ${c.count}`);
    }
  }
  check(`NumPy reference: ${reference.cases.length} selections (${beerCases} on beer via the API), indices exact`, mismatches.length, 0);
  if (mismatches.length) console.log(`      differ: ${mismatches.join("; ")}`);

  // A DUPLEX split of all 60 beers into 40 calibration and 20 test rows.
  const split = await pw.selectSamples(beer, { count: 40, method: "duplex", steps: [pw.snv()] });
  const assigned = beer.assignRoles(split);
  check(
    "assignRoles: DUPLEX picks become calibration, the rest test; ids kept",
    assigned.role("calibration").rows === 40 && assigned.role("test").rows === 20 && same(assigned.role("test").ids, split.testIds) && same(assigned.ids, beer.ids) ? 0 : 1,
    0,
  );
  const fitSplit = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(assigned.role("calibration"));
  const scoredSplit = await pw.evaluate(assigned.role("test"), await fitSplit.predict(assigned.role("test")));
  fitSplit.dispose();
  console.log(`      SNV-PLS4 on the DUPLEX split: RMSEP ${scoredSplit.rmse.toFixed(4)} % Plato over ${scoredSplit.n} test beers`);
  typed("assignRoles to an unknown role: INVALID_OPTION", await expectError("INVALID_OPTION", () => beer.assignRoles(split, { rest: "validation" })));
}
// Regression metrics (patworks.metrics.evaluate) and regressionStatistics
// through the API: the cases of PATworks' MATLAB tests
// (tools/extract_metrics_fixtures.py) and the independent scikit-learn /
// SciPy / pandas reference (tools/make_metrics_reference.py).
console.log("\npatworks.js API, regression metrics and regressionStatistics");
{
  const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"), (key, value) => (value === null && key !== "weights" && key !== "error" ? NaN : value));
  const upstream = fixture("metrics_patworks.json");
  const independent = fixture("metrics_reference.json");
  // Worst difference relative to max(1, |expected|); NaN must match NaN.
  const worstOf = (pairs) => {
    let worst = 0;
    for (const [a, e] of pairs) {
      if (Number.isNaN(e) || Number.isNaN(a)) {
        if (!(Number.isNaN(e) && Number.isNaN(a))) return Infinity;
        continue;
      }
      worst = Math.max(worst, Math.abs(a - e) / Math.max(1, Math.abs(e)));
    }
    return worst;
  };
  const SCORES = ["mse", "rmse", "mae", "r2", "sep", "slope", "syx", "bias"];
  const scoresOf = (t, p, w) => {
    const out = wasm.regressionScores(Float64Array.from(t), Float64Array.from(p), w ? Float64Array.from(w) : new Float64Array(0));
    return Object.fromEntries(SCORES.map((key, k) => [key, out[k]]));
  };
  const columnOf = (rows, j) => rows.map((row) => row[j]);
  // A one-column dataset to score through pw.evaluate.
  const scoringData = (truth, groups) =>
    new pw.Dataset({
      name: "metrics",
      axis: Float64Array.from([1]),
      axisName: "x",
      axisUnit: "",
      responseName: "y",
      responseUnit: "",
      X: new Float64Array(truth.length),
      y: Float64Array.from(truth),
      ids: truth.map((_, i) => `r${i}`),
      roles: truth.map(() => "calibration"),
      sourceRows: truth.map((_, i) => i),
      ...(groups ? { groups } : {}),
    });

  // PATworks' evaluate cases through the engine (each response separately, then the mean).
  let worst = 0;
  let errors = 0;
  let cases = 0;
  // PredictionSize needs matrices of different widths, which pw.evaluate
  // (one response) cannot receive; Rust checks it (tests/metrics_reference.rs).
  for (const c of upstream.evaluate.filter((c) => c.error !== "patworks:metrics:PredictionSize")) {
    const cols = c.truth[0].length;
    try {
      const per = Array.from({ length: cols }, (_, j) => scoresOf(columnOf(c.truth, j), columnOf(c.prediction, j), c.weights)[c.metric]);
      if (c.error) {
        errors++;
        continue;
      }
      const value = per.reduce((a, b) => a + b, 0) / cols;
      const diff = Number.isNaN(c.expected) ? (Number.isNaN(value) ? 0 : Infinity) : Math.abs(value - c.expected);
      const ok = diff <= c.absTol || diff <= c.relTol * Math.abs(c.expected);
      if (!ok) {
        errors++;
        console.log(`      ${c.name}: ${value} vs ${c.expected}`);
      }
      if (c.perOutput) worst = Math.max(worst, worstOf(per.map((v, j) => [v, c.perOutput[j]])));
      cases++;
    } catch (error) {
      if (!c.error || !error.message.includes(c.error)) {
        errors++;
        console.log(`      ${c.name}: ${error.message}`);
      }
      cases++;
    }
  }
  check(`PATworks metric tests (${cases} cases, their tolerances)`, errors, 0);
  const definitions = upstream.definition.map((c) => {
    try {
      const d = pw.metricDefinition(c.name);
      return !c.error && Object.entries(c.expected).every(([k, v]) => d[k] === v) ? 0 : 1;
    } catch (error) {
      return c.error && error.code === "UNKNOWN_METRIC" && error.message.includes(c.error) ? 0 : 1;
    }
  });
  check(`PATworks definition cases (${definitions.length})`, definitions.reduce((a, b) => a + b, 0), 0);

  // regressionStatistics: PATworks' cases (checks, row counts, errors).
  const statistics = async (c) => pw.regressionStatistics(c.observed, c.predicted, c.options);
  let failed = 0;
  for (const c of upstream.regressionStatistics) {
    let r;
    try {
      r = await statistics(c);
    } catch (error) {
      if (!c.error || !error.message.includes(c.error)) {
        failed++;
        console.log(`      ${c.name}: ${error.message}`);
      }
      continue;
    }
    if (c.error) {
      failed++;
      console.log(`      ${c.name}: no error (expected ${c.error})`);
      continue;
    }
    for (const k of c.checks ?? []) {
      const rows = r[k.table].filter((row) => Object.entries(k.where ?? {}).every(([key, v]) => row[key] === v));
      const bad =
        rows.length !== k.expected.length ||
        rows.some((row, i) => {
          const [a, e] = [row[k.column], k.expected[i]];
          if (typeof e === "string") return a !== e;
          if (Number.isNaN(e)) return !Number.isNaN(a);
          const d = Math.abs(a - e);
          return !(d <= k.absTol || d <= (k.relTol ?? 0) * Math.abs(e));
        });
      if (bad) {
        failed++;
        console.log(`      ${c.name}: ${k.table}.${k.column} ${JSON.stringify(rows.map((row) => row[k.column]))} vs ${JSON.stringify(k.expected)}`);
      }
    }
    for (const [table, count] of Object.entries(c.rows ?? {})) if (r[table].length !== count) failed++;
    if (c.rmseIdentity && r.summary.some((s) => Math.abs(s.rmse ** 2 - (s.bias ** 2 + ((s.n - 1) / s.n) * s.sep ** 2)) > c.rmseIdentity)) failed++;
    if (c.residuals && worstOf(Array.from(r.residuals, (v, i) => [v, c.residuals[i]])) !== 0) failed++;
  }
  check(`PATworks regressionStatistics tests (${upstream.regressionStatistics.length} cases)`, failed, 0);

  // Independent reference: every metric, weighted and not, n = 1 and 2, constant references.
  const pairs = [];
  for (const c of independent.evaluate) {
    const cols = c.truth[0].length;
    for (let j = 0; j < cols; j++) {
      const s = scoresOf(columnOf(c.truth, j), columnOf(c.prediction, j), c.weights);
      for (const key of SCORES) pairs.push([s[key], c.expected[key].perOutput[j]]);
    }
    if (cols === 1) {
      // The same through pw.evaluate (one response).
      const data = scoringData(columnOf(c.truth, 0));
      const scored = await pw.evaluate(data, { ids: data.ids, values: Float64Array.from(columnOf(c.prediction, 0)) }, c.weights ? { weights: c.weights } : {});
      for (const key of SCORES) pairs.push([scored[key], c.expected[key].perOutput[0]]);
    }
  }
  check(`evaluate metrics vs scikit-learn/SciPy (${independent.evaluate.length} cases), relative`, worstOf(pairs), 1e-12);

  // Groups and weights through pw.evaluate: pooled, per group, and the three summaries.
  const groupPairs = [];
  let groupShape = 0;
  for (const c of independent.grouped) {
    const data = scoringData(c.truth, c.groups);
    const scored = await pw.evaluate(data, { ids: data.ids, values: Float64Array.from(c.prediction) }, { by: "group", ...(c.weights ? { weights: c.weights } : {}) });
    for (const key of SCORES) groupPairs.push([scored[key], c.pooled[key]]);
    for (const g of scored.byGroup) {
      const e = c.byGroup[g.group];
      for (const key of SCORES) groupPairs.push([g[key], e ? e[key] : NaN]);
    }
    for (const key of ["pooled", "equalGroup", "meanGroup"]) groupPairs.push([scored.rmseByGroup[key], c.rmseByGroup[key]]);
    if (scored.rmseByGroup.groups !== c.rmseByGroup.groups || scored.byGroup.length !== Object.keys(c.byGroup).length) groupShape++;
    if (c.weights && Math.abs(scored.rows.reduce((t, row) => t + row.squaredErrorShare, 0) - 1) > 1e-12) groupShape++;
  }
  check(`evaluate by group with weights (${independent.grouped.length} cases), relative`, Math.max(worstOf(groupPairs), groupShape ? Infinity : 0), 1e-12);
  check("byGroup ordered B1, B2, B10 (numeric order)", (await pw.evaluate(scoringData(independent.grouped[0].truth, independent.grouped[0].groups), { ids: independent.grouped[0].truth.map((_, i) => `r${i}`), values: Float64Array.from(independent.grouped[0].prediction) }, { by: "group" })).byGroup.map((g) => g.group).join() === "B1,B2,B10" ? 0 : 1, 0);

  // regressionStatistics: every table of the independent reference.
  const tablePairs = [];
  let tableShape = 0;
  for (const c of independent.regressionStatistics) {
    const r = await statistics(c);
    for (const [table, rows] of Object.entries(c.expected)) {
      if (r[table].length !== rows.length) tableShape++;
      rows.forEach((row, i) => {
        for (const [key, e] of Object.entries(row)) {
          const a = r[table][i]?.[key];
          if (typeof e === "string") tableShape += a === e ? 0 : 1;
          else tablePairs.push([a, e]);
        }
      });
    }
  }
  check(`regressionStatistics vs pandas/SciPy (${independent.regressionStatistics.length} cases, bootstrap), relative`, Math.max(worstOf(tablePairs), tableShape ? Infinity : 0), 1e-12);

  // Typed errors and the shape of the output.
  const test20 = beer.role("test");
  const fitted4 = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(beer.role("calibration"));
  const predicted20 = await fitted4.predict(test20);
  fitted4.dispose();
  typed("evaluate weights of the wrong length: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.evaluate(test20, predicted20, { weights: [1, 2] })));
  typed("evaluate negative weight: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.evaluate(test20, predicted20, { weights: predicted20.ids.map((_, i) => (i ? 1 : -1)) })));
  typed("regressionStatistics duplicate scan: DUPLICATE_SCAN", await expectError("DUPLICATE_SCAN", () => pw.regressionStatistics([1, 1], [1, 2], { specimenIds: ["A", "A"], scanIds: [7, 7] })));
  typed("regressionStatistics mixed label types: INVALID_LABELS", await expectError("INVALID_LABELS", () => pw.regressionStatistics([1, 2], [1, 2], { batches: [1, "1"] })));
  typed("regressionStatistics unknown option: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.regressionStatistics([1, 2], [1, 2], { batch: ["a", "b"] })));
  typed("regressionStatistics shapes differ: SHAPE_MISMATCH", await expectError("SHAPE_MISMATCH", () => pw.regressionStatistics([1, 2, 3], [1, 2])));

  // Review of c395853: each check below failed on that commit.
  const ms = (run) => {
    const start = performance.now();
    return run().then((value) => ({ value, ms: performance.now() - start }));
  };
  const outcome = async (run) => {
    try {
      return { value: await run() };
    } catch (error) {
      return { error };
    }
  };
  // A check that throws counts as failed (on c395853 several threw).
  const guard = async (what, run) => {
    try {
      await run();
    } catch (error) {
      failures++;
      console.log(`    FAIL ${what}: ${error?.code ?? ""} ${error?.message ?? error}`);
    }
  };
  const plain = await pw.evaluate(test20, predicted20);
  const y8 = [1, 2, 3, 4, 5, 6, 7, 8];
  const p8 = [1.5, 1.8, 3.3, 4.6, 4.7, 6.2, 7.4, 7.7];
  const b8 = ["a", "a", "b", "b", "c", "c", "d", "d"];
  const holedY = new pw.Dataset({ ...test20, y: test20.y.map((v, i) => (i === 3 ? NaN : v)) });
  // (1) A huge bootstrap is refused at once and leaves the engine working.
  await guard("review check 1", async () => {
    const huge = await ms(() => outcome(() => pw.regressionStatistics(y8, p8, { batches: b8, numBootstraps: 1e8 })));
    const wide = await ms(() =>
      outcome(() => pw.regressionStatistics(y8.map((v) => Array(10).fill(v)), p8.map((v) => Array(10).fill(v)), { batches: b8, numBootstraps: 1e7 })),
    );
    const after = await pw.regressionStatistics(y8, p8, { batches: b8, numBootstraps: 2000, seed: 3 });
    check(
      "numBootstraps 1e8 (and 1e7 x 10 responses) refused at once: INVALID_OPTION; the engine still works",
      huge.value.error?.code === "INVALID_OPTION" && wide.value.error?.code === "INVALID_OPTION" && huge.ms + wide.ms < 2000 && after.intervals.every((row) => row.validReplicates === 2000) && pw.metricDefinition("rmse").name === "rmse" ? 0 : 1,
      0,
    );
  });
  // (2) A missing reference or prediction gives NaN metrics and every row, as before.
  await guard("review check 2", async () => {
    const holed = await pw.evaluate(holedY, predicted20);
    const infinite = await pw.evaluate(test20, { ids: predicted20.ids, values: predicted20.values.map((v, i) => (i === 0 ? Infinity : v)) });
    check(
      "evaluate with a missing reference: NaN metrics, all 20 rows, shares 0 (as before); an infinite prediction: RMSE Infinity",
      [holed.rmse, holed.bias, holed.r2, holed.sep, holed.slope].every(Number.isNaN) && holed.rows.length === 20 && holed.rows.every((row) => row.squaredErrorShare === 0) && worstOf(holed.rows.map((row, i) => [row.predicted, predicted20.values[i]])) === 0 && infinite.rmse === Infinity && infinite.bias === Infinity
        ? 0
        : 1,
      0,
    );
    const grouped4 = new pw.Dataset({ ...scoringData([1, NaN, 3, 4], ["a", "a", "b", "b"]) });
    const byGroup4 = await pw.evaluate(grouped4, { ids: grouped4.ids, values: Float64Array.from([1, 2, 3, 5]) }, { by: "group" });
    check(
      "evaluate by group with a missing reference in group a: group b keeps RMSE sqrt(1/2), bias 1/2",
      Number.isNaN(byGroup4.byGroup[0].rmse) ? worstOf([[byGroup4.byGroup[1].rmse, Math.SQRT1_2], [byGroup4.byGroup[1].bias, 0.5]]) : 1,
      1e-15,
    );
    typed("weighted evaluate with a missing reference: NON_FINITE naming T4", await expectError("NON_FINITE", async () => {
      try {
        await pw.evaluate(holedY, predicted20, { weights: predicted20.ids.map(() => 1) });
      } catch (error) {
        if (error.details?.ids?.join() === "T4") throw error;
        throw new pw.PatworksError("WRONG_IDS", error.message);
      }
    }));
  });
  // (3) Scoring by group is linear in the group size.
  await guard("review check 3", async () => {
    const bigN = 60000;
    const big = scoringData(Array.from({ length: bigN }, (_, i) => i % 97), Array(bigN).fill("only"));
    const bigScored = await ms(() => pw.evaluate(big, { ids: big.ids, values: Float64Array.from(big.y, (v, i) => v + Math.sin(i)) }, { by: "group" }));
    check(`evaluate by group, ${bigN} rows in one group, under 2 s (${bigScored.ms.toFixed(0)} ms)`, bigScored.ms < 2000 && bigScored.value.byGroup[0].n === bigN ? 0 : 1, 0);
  });
  // (4) Unknown option keys are ignored, as before; sampleWeights is PATworks' name for weights.
  await guard("review check 4", async () => {
    const lenient = await pw.evaluate(test20, predicted20, { by: undefined, metrics: ["rmse"] });
    const alias = await pw.evaluate(test20, predicted20, { sampleWeights: predicted20.ids.map((_, i) => 1 + (i % 3)) });
    const named = await pw.evaluate(test20, predicted20, { weights: predicted20.ids.map((_, i) => 1 + (i % 3)) });
    check("evaluate ignores unknown option keys (a recipe's evaluation object); sampleWeights = weights", lenient.rmse === plain.rmse && alias.sep === named.sep && alias.totalWeight === 39 && named.totalWeight === 39 ? 0 : 1, 0);
  });
  // (5) Numeric labels as MATLAB's string() writes them, and its distinguishable-labels error.
  await guard("review check 5", async () => {
    const numericBatches = await pw.regressionStatistics([1, 2, 3, 4], [1.1, 2.2, 2.9, 4.1], { batches: [1 / 3, 1 / 3, 2.5, 1.00001] });
    const written = [Math.PI, 123.456, 1.5e-5, -0.5, 1234567, 99999.95, 0.1 + 0.2].map(pw.matlabNumberLabel);
    check(
      "numeric labels: 1/3 -> 0.33333, 1.00001 -> 1, pi -> 3.1416, 1.5e-5 -> 1.5e-05, ...",
      numericBatches.byBatch.map((row) => row.batch).join() === "0.33333,2.5,1" && written.join() === "3.1416,123.456,1.5e-05,-0.5,1234567,99999.95,0.3" ? 0 : 1,
      0,
    );
    typed("labels 1.00001 and 1.00002 (both \"1\" in MATLAB): INVALID_LABELS", await expectError("INVALID_LABELS", () => pw.regressionStatistics([1, 2, 3, 4], [1, 2, 3, 4], { batches: [1.00001, 1.00001, 1.00002, 1.00002] })));
  });
  // (6) strtrim keeps significant whitespace: a no-break space is a label.
  await guard("review check 6", async () => {
    const nbsp = await pw.regressionStatistics([1, 2, 3, 4], [1.1, 2.2, 2.9, 4.1], { cohorts: ["\u00a0", "\u00a0", "a", "a"] });
    check("a cohort named U+00A0 is accepted, as MATLAB's strtrim keeps it", nbsp.summary[0].cohort === "\u00a0" ? 0 : 1, 0);
  });
  // (7) Shares of the squared error do not depend on the scale of the weights.
  await guard("review check 7", async () => {
    const tiny = await pw.evaluate(test20, predicted20, { weights: predicted20.ids.map(() => 5e-324) });
    check("squared-error shares with subnormal weights = unweighted shares", worstOf(tiny.rows.map((row, i) => [row.squaredErrorShare, plain.rows[i].squaredErrorShare])), 1e-12);
  });
  // (8) Lone surrogates are refused rather than merged.
  await guard("review check 8", async () => {
    typed("labels with lone surrogates: INVALID_LABELS", await expectError("INVALID_LABELS", () => pw.regressionStatistics([1, 2, 3, 4], [1.5, 1.8, 3.3, 4.6], { batches: ["\ud800", "\ud800", "\udc00", "\udc00"] })));
  });
  // (9) Error codes and messages.
  await guard("review check 9", async () => {
    // A fresh process: this one initialised the module directly (initSync).
    const probe = `const pw = await import(${JSON.stringify(root + "web/patworks.js")}); try { pw.metricDefinition("rmse"); console.log("no error"); } catch (e) { console.log(e.code); }`;
    const unloadedCode = execFileSync(process.execPath, ["--input-type=module", "-e", probe], { encoding: "utf8" }).trim();
    typed("metricDefinition before any initialisation: NOT_LOADED", unloadedCode === "NOT_LOADED" ? 0 : unloadedCode);
    const sixIds = Array.from({ length: 6 }, (_, i) => `r${i}`);
    const sixData = scoringData([1, 2, 3, 4, 5, 6]);
    const shortIds = await outcome(() => pw.regressionStatistics(sixData, { ids: ["r0"], values: new Float64Array(6) }));
    const half = await outcome(() => pw.regressionStatistics(y8, p8, { batches: b8, numBootstraps: 1.5 }));
    const shortBatches = await outcome(() => pw.regressionStatistics(y8, p8, { Batches: ["a"] }));
    check(
      "messages: id count named; JavaScript option names (numBootstraps, batches)",
      shortIds.error?.code === "SHAPE_MISMATCH" && /1 ids for 6 rows/.test(shortIds.error.message) && /numBootstraps/.test(half.error?.message) && /^batches/.test(shortBatches.error?.message) && sixIds.length === 6 ? 0 : 1,
      0,
    );
  });
  // (10) The PcaModel class keeps its doc comment in the bindings.
  await guard("review check 10", async () => {
    const glue = readFileSync(root + "web/pkg/patworks_wasm.js", "utf8");
    check("bindings: PcaModel documented, regressionScores not described as a PCA model", /Fitted PCA model[^/]*\*\/\s*export class PcaModel/.test(glue) && !/Fitted PCA model[\s\S]{0,400}export function regressionScores/.test(glue) ? 0 : 1, 0);
  });
  // Review of f98456c: each check below failed on that commit.
  await guard("review check 11", async () => {
    // initSync on web/pkg (as this script does at the top), without pw.load(),
    // is enough for the metrics, as for fit and predict.
    const direct = await import("../web/patworks.js?direct");
    const scored = await direct.evaluate(test20, predicted20);
    const table = await direct.regressionStatistics([1, 2, 3], [1, 2, 4]);
    check("engine initialised by initSync, not pw.load(): evaluate, regressionStatistics, metricDefinition work", scored.rmse === plain.rmse && table.summary.length === 1 && direct.metricDefinition("sep").direction === "minimize" ? 0 : 1, 0);
  });
  await guard("review check 12", async () => {
    // Labels that spell option names stay as the user wrote them.
    const { error } = await outcome(() => pw.regressionStatistics([1, 2, 3, 3], [1.1, 2.2, 2.9, 4.1], { specimenIds: ["Seed", "Seed", "x", "x"], responseNames: ["Batches"] }));
    check("an error quoting labels Seed and Batches keeps them as written", error?.code === "INCONSISTENT_REFERENCE" && error.message.includes("specimen Seed, response Batches") ? 0 : 1, 0);
  });
  await guard("review check 13", async () => {
    const { error } = await outcome(() => pw.regressionStatistics(y8, p8, { batches: b8, numBootstraps: 1e9 }));
    check("numBootstraps 1e9 refused naming the true 8000000000 kept values", error?.code === "INVALID_OPTION" && error.message.includes("would keep 8000000000 values") ? 0 : 1, 0);
  });
  await guard("review check 14", async () => {
    // C's %g rounds exact ties half to even; Inf, -Inf and NaN as MATLAB writes them.
    const labels = independent.numberLabels.map(([x, text]) => [typeof x === "string" ? Number(x) : x, text]);
    const wrong = labels.filter(([x, text]) => pw.matlabNumberLabel(x) !== text);
    for (const [x, text] of wrong.slice(0, 5)) console.log(`      ${x}: ${pw.matlabNumberLabel(x)} vs ${text}`);
    check(`numeric labels vs Python's %g with num2str's digits (${labels.length} values, ties included)`, wrong.length, 0);
  });

  const weighted = await pw.evaluate(test20, predicted20, { weights: predicted20.ids.map(() => 2) });
  check(
    "evaluate keeps its fields; uniform weights equal no weights",
    Math.max(
      Object.keys(plain).slice(0, 5).join() === "n,unit,rmse,bias,r2" && Object.keys(plain.rows[0]).join() === "id,reference,predicted,residual,squaredErrorShare" ? 0 : 1,
      worstOf(SCORES.map((key) => [weighted[key], plain[key]])),
    ),
    1e-14,
  );
  const beerStats = await pw.regressionStatistics(test20, predicted20);
  check(
    "regressionStatistics of beer test = evaluate (RMSE, bias, SEP, slope, Syx)",
    worstOf(["rmse", "bias", "sep", "slope", "syx"].map((key) => [beerStats.summary[0][key], plain[key]])),
    1e-13,
  );
  console.log(
    `      beer SNV-PLS4 test set: RMSEP ${plain.rmse.toFixed(4)}, bias ${plain.bias.toFixed(4)}, SEP ${plain.sep.toFixed(4)}, slope ${plain.slope.toFixed(4)}, ` +
      `intercept ${beerStats.summary[0].intercept.toFixed(4)}, Syx ${plain.syx.toFixed(4)} % Plato`,
  );
}
console.log("");

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("WebAssembly module agrees with the Python reference on every check.");
