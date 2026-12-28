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
import { extra } from "./wasm_modules.mjs";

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
// pw.preprocess: a dataset through preprocessing steps, fitted on the rows given.
{
  const window = cal.window(400, 2250);
  typed("preprocess: steps that are not a list: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.preprocess(window, pw.snv())));
  typed("preprocess: a model among the steps: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.preprocess(window, [pw.snv(), pw.pls({ components: 2 })])));
  typed("preprocess: not a dataset: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.preprocess({ X: new Float64Array(4), rows: 2, cols: 2 }, [pw.snv()])));
  typed("preprocess: an unknown step: INVALID_STEP", await expectError("INVALID_STEP", () => pw.preprocess(window, [{ op: "nonsense" }])));
  const steps = [pw.snv(), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })];
  const all = pw.preprocess(window, steps);
  const one = pw.preprocess(window.take([5]), steps);
  check("preprocess: row-wise steps, one row alone = in the run", maxAbs(one.X, all.X.subarray(5 * all.cols, 6 * all.cols)), 0);
  // MSC learns its reference (the mean spectrum) from the rows given: x -> (x - a) / b, x ~ a + b mean.
  const p = window.cols;
  const mean = new Float64Array(p);
  for (let i = 0; i < window.rows; i++) for (let j = 0; j < p; j++) mean[j] += window.X[i * p + j] / window.rows;
  const mm = mean.reduce((t, v) => t + v, 0) / p;
  const manual = [];
  for (const i of [0, 17]) {
    const x = window.X.subarray(i * p, (i + 1) * p);
    const xm = x.reduce((t, v) => t + v, 0) / p;
    let sxy = 0;
    let sxx = 0;
    for (let j = 0; j < p; j++) (sxy += (mean[j] - mm) * (x[j] - xm)), (sxx += (mean[j] - mm) ** 2);
    const b = sxy / sxx;
    const a = xm - b * mm;
    manual.push(...Array.from(x, (v) => (v - a) / b));
  }
  const msc = pw.preprocess(window, [pw.msc()]);
  check("preprocess: MSC is fitted on the rows given (manual)", maxAbs([...msc.X.subarray(0, p), ...msc.X.subarray(17 * p, 18 * p)], manual), 1e-10);
  const mscOne = pw.preprocess(window.take([0]), [pw.msc()]);
  check("preprocess: MSC of one row alone is that row (its own reference)", maxAbs(mscOne.X, window.X.subarray(0, p)), 1e-12);
  // An axis-changing step: the dataset is on the axis the steps keep.
  const kept = pw.preprocess(window, [pw.snv(), pw.selectRange({ ranges: [[1000, 1200]] })]);
  const snvAll = pw.preprocess(window, [pw.snv()]);
  const first = window.axis.indexOf(1000);
  check(
    "preprocess: selectRange keeps 1000-1200 nm (101 points), same values",
    kept.cols === 101 && kept.axis[0] === 1000 && kept.axis[100] === 1200 && kept.ids.join() === window.ids.join() ? maxAbs(kept.X.subarray(0, 101), snvAll.X.subarray(first, first + 101)) : 1,
    0,
  );
  const none = pw.preprocess(window, []);
  check("preprocess: no steps gives a copy of the spectra", none.X !== window.X && none.X.buffer !== window.X.buffer ? maxAbs(none.X, window.X) : 1, 0);
  // Every engine preprocessor it makes is freed.
  const free = wasm.Preprocessor.prototype.free;
  let fitted = 0;
  let freed = 0;
  const fit = wasm.Preprocessor.fit;
  wasm.Preprocessor.fit = function (...args) {
    fitted++;
    return fit.apply(this, args);
  };
  wasm.Preprocessor.prototype.free = function () {
    freed++;
    return free.call(this);
  };
  try {
    for (let k = 0; k < 5; k++) pw.preprocess(window.take([k]), steps);
    await expectError("FLAT_SPECTRUM", () => pw.preprocess(new pw.Dataset({ ...window.take([0]), X: new Float64Array(p).fill(1) }), [pw.snv()]));
  } finally {
    wasm.Preprocessor.fit = fit;
    wasm.Preprocessor.prototype.free = free;
  }
  check("preprocess: every engine preprocessor made is freed", fitted === 5 && freed === 5 ? 0 : 1, 0);
}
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
{
  // Made with new pw.Dataset({ ... }) alone: roles, source rows and references as the readers of files give them.
  const own = new pw.Dataset({ ids: ["a", "b"], axis: [1, 2, 3], X: [1, 2, 3, 4, null, 6] });
  const second = own.role("calibration").take([1]);
  check("a dataset of ids, axis and spectra alone has a role, a source row and an open reference for each row", JSON.stringify([own.roles, own.sourceRows, Array.from(own.y, String), String(own.X[4]), second.roles, second.sourceRows, own.column("role").values]) === JSON.stringify([["calibration", "calibration"], [0, 1], ["NaN", "NaN"], "NaN", ["calibration"], [1], ["calibration", "calibration"]]) ? 0 : 1, 0);
  const refused = (fields) => expectError("a refusal", () => new pw.Dataset(fields));
  const texts = await Promise.all([{ roles: ["test"] }, { sourceRows: [1, 2, 3] }, { y: [1] }].map((fields) => refused({ ids: ["a", "b"], axis: [1], X: [1, 2], ...fields })));
  check("... of too few or too many the refusal says which and what to do", JSON.stringify(texts) === JSON.stringify(["SHAPE_MISMATCH: roles has 1 entries for 2 rows: give one for each, or leave roles out.", "SHAPE_MISMATCH: sourceRows has 3 entries for 2 rows: give one for each, or leave sourceRows out.", "SHAPE_MISMATCH: y has 1 values for 2 rows."]) ? 0 : 1, 0);
  const nothing = await Promise.all([undefined, {}, { ids: ["a"], axis: [1] }].map(refused));
  check("... and without ids, an axis or spectra it says what a dataset needs", nothing.every((text) => /^INVALID_OPTION: A dataset needs ids/.test(text)) ? 0 : 1, 0);
}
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

// PCR, MLR, VIP and selectivity ratio through the API, and PLS2 through the
// raw binding, against the independent NumPy / scikit-learn / ikpls
// reference (tools/make_model_api_reference.py). SNV runs once; MSC is
// refitted inside every training fold.
{
  console.log("\npatworks.js API, PCR, MLR, VIP / selectivity ratio; raw PLS2 binding");
  const ref = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/model_api_reference.json", "utf8"));
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const row = (matrix, a) => matrix[a - 1];

  // PCR after SNV: the RMSECV curve of 1-10 components, out-of-fold and test predictions.
  const pcrSnv = ref.pcr.snv;
  const cvPcr = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pcr({ components: 10 })), cal, { method: "venetian", folds: 5 });
  check("PCR SNV: fold ids", maxAbs(cvPcr.foldIds, pcrSnv.foldIds), 0);
  check("PCR SNV: RMSECV, 1-10 PCs", maxAbs(cvPcr.rmsecv, pcrSnv.rmsecv), 1e-10);
  check("PCR SNV: RMSEC, 1-10 PCs", maxAbs(cvPcr.rmsec, pcrSnv.rmsec), 1e-10);
  check("PCR SNV: out-of-fold predictions, 10 PCs", maxAbs(cvPcr.predictions.values, row(pcrSnv.outOfFold, 10)), 1e-9);
  check("PCR SNV: rmse is RMSECV at 10 PCs; best count", Math.abs(cvPcr.rmse - pcrSnv.rmsecv[9]) + Math.abs(cvPcr.bestComponents - pcrSnv.best), 1e-10);
  for (const a of [3, 10]) {
    const fittedPcr = await pw.pipeline(pw.snv(), pw.pcr({ components: a })).fit(cal);
    const predicted = await fittedPcr.predict(test);
    check(`PCR SNV: ${a} PCs, test predictions (% Plato)`, maxAbs(predicted.values, row(pcrSnv.testPredictions, a)), 1e-9);
    fittedPcr.dispose();
  }
  const cvPcrScaled = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pcr({ components: 6, scale: true })), cal, { method: "venetian", folds: 5 });
  check("PCR SNV, autoscaled: RMSECV, 1-6 PCs", maxAbs(cvPcrScaled.rmsecv, ref.pcr.snvScaled.rmsecv), 1e-10);

  // PCR after MSC: the MSC reference comes from each fold's training rows.
  const pcrMsc = ref.pcr.msc;
  const cvPcrMsc = await pw.crossValidate(pw.pipeline(pw.msc(), pw.pcr({ components: 8 })), cal, { method: "contiguous", folds: 4 });
  check("PCR MSC per fold: fold ids", maxAbs(cvPcrMsc.foldIds, pcrMsc.foldIds), 0);
  check("PCR MSC per fold: RMSECV, 1-8 PCs", maxAbs(cvPcrMsc.rmsecv, pcrMsc.rmsecv), 1e-10);
  check("PCR MSC per fold: out-of-fold predictions, 8 PCs", maxAbs(cvPcrMsc.predictions.values, row(pcrMsc.outOfFold, 8)), 1e-9);
  const fittedPcrMsc = await pw.pipeline(pw.msc(), pw.pcr({ components: 8 })).fit(cal);
  check("PCR MSC: 8 PCs, test predictions (% Plato)", maxAbs((await fittedPcrMsc.predict(test)).values, row(pcrMsc.testPredictions, 8)), 1e-9);
  fittedPcrMsc.dispose();

  // MLR on six wavelengths, after MSC (refitted per fold) and on raw spectra.
  const six = { features: ref.six };
  const mlrTemplate = pw.pipeline(pw.msc(), pw.selectFeatures(six), pw.mlr());
  const cvMlr = await pw.crossValidate(mlrTemplate, cal, { method: "venetian", folds: 5 });
  check("MLR MSC per fold, six wavelengths: out-of-fold predictions", maxAbs(cvMlr.predictions.values, ref.mlr.msc.outOfFold[0]), 1e-10);
  check("MLR MSC per fold: RMSECV and RMSEC (one value each)", maxAbs([...cvMlr.rmsecv, ...cvMlr.rmsec, cvMlr.rmse], [...ref.mlr.msc.rmsecv, ...ref.mlr.msc.rmsec, ref.mlr.msc.rmsecv[0]]), 1e-11);
  check("MLR: no components, no best count", cvMlr.components === null && cvMlr.bestComponents === null && cvMlr.rmsecv.length === 1 ? 0 : 1, 0);
  const fittedMlr = await mlrTemplate.fit(cal);
  check("MLR MSC: test predictions (% Plato)", maxAbs((await fittedMlr.predict(test)).values, ref.mlr.msc.testPredictions[0]), 1e-10);
  check("MLR MSC: rank 6, no warning", fittedMlr.rank === 6 && fittedMlr.warnings.length === 0 && fittedMlr.components === null ? 0 : 1, 0);
  const cvMlrRaw = await pw.crossValidate(pw.pipeline(pw.selectFeatures(six), pw.mlr()), cal, { method: "venetian", folds: 5 });
  check("MLR raw, six wavelengths: RMSECV", Math.abs(cvMlrRaw.rmse - ref.mlr.raw.rmsecv[0]), 1e-11);
  typed("MLR diagnostics: UNSUPPORTED_MODEL", await expectError("UNSUPPORTED_MODEL", () => fittedMlr.diagnostics(test)));
  typed("selectivity ratio of an MLR pipeline: UNSUPPORTED_MODEL", await expectError("UNSUPPORTED_MODEL", () => fittedMlr.selectivityRatio()));
  fittedMlr.dispose();
  typed("mlr({ components: 3 }): INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.mlr({ components: 3 })));
  const wide = await pw.pipeline(pw.snv(), pw.mlr()).fit(cal);
  check("MLR on 926 wavelengths: rank 39, the exact-fit warning", wide.rank === 39 && wide.warnings.some((w) => /reproduces the calibration references exactly/.test(w)) ? 0 : 1, 0);
  wide.dispose();

  // VIP and selectivity ratio of SNV -> 1100-1700 nm -> PLS5: one score per wavelength of the window.
  const sel = ref.selectors;
  const fittedPls = await pw.pipeline(pw.snv(), pw.selectRange({ start: sel.window[0], end: sel.window[1] }), pw.pls({ components: sel.components })).fit(cal);
  const vip = await fittedPls.vip();
  const sr = await fittedPls.selectivityRatio();
  check("VIP: scored columns are the window's", maxAbs(vip.columns, sel.columns), 0);
  check("VIP vs NumPy NIPALS, 301 wavelengths", maxAbs(vip.scores, sel.vip), 1e-11);
  check("VIP: mean of VIP² is 1", Math.abs(vip.scores.reduce((t, v) => t + v * v, 0) / vip.scores.length - 1), 1e-12);
  check("VIP > 1 selection (positions)", maxAbs(vip.selected.positions, sel.vipAbove1), 0);
  check("VIP selection: input columns and axis of the picks", maxAbs(vip.selected.columns, sel.vipAbove1.map((j) => sel.columns[j])) + maxAbs(vip.selected.axis, sel.vipAbove1.map((j) => beer.axis[sel.columns[j]])), 0);
  const srRelative = Math.max(...Array.from(sr.scores, (v, j) => Math.abs(v / sel.sr[j] - 1)));
  check("selectivity ratio vs NumPy target projection, relative", srRelative, 1e-9);
  check("selectivity ratio > 1 selection (positions)", maxAbs(sr.selected.positions, sel.srAbove1), 0);
  const strict = await fittedPls.vip({ threshold: 1.5 });
  check("VIP threshold 1.5 keeps a subset of VIP > 1", strict.selected.positions.every((j) => vip.selected.positions.includes(j)) && strict.selected.positions.length < vip.selected.positions.length && strict.threshold === 1.5 ? 0 : 1, 0);
  typed("VIP threshold -1: INVALID_OPTION", await expectError("INVALID_OPTION", () => fittedPls.vip({ threshold: -1 })));
  fittedPls.dispose();

  // PCR outliers: the PCA of the SNV spectra it regresses on, centred and autoscaled.
  for (const expected of ref.pcrOutliers) {
    const label = `PCR${expected.components} SNV${expected.scale ? " autoscaled" : ""} diagnostics`;
    const fittedOut = await pw.pipeline(pw.snv(), pw.pcr({ components: expected.components, scale: expected.scale })).fit(cal);
    const own = await fittedOut.diagnostics();
    const fresh = await fittedOut.diagnostics(test, { confidence: expected.confidence });
    const rel = (a, b) => Math.abs(a - b) / Math.abs(b);
    check(`${label}: calibration T² and Q`, Math.max(maxAbs(own.rows.map((r) => r.t2), expected.t2Cal) / 10, maxAbs(own.rows.map((r) => r.q), expected.qCal)), 1e-11);
    check(`${label}: test T², Q, DModX`, Math.max(maxAbs(fresh.rows.map((r) => r.t2), expected.t2Test) / 10, maxAbs(fresh.rows.map((r) => r.q), expected.qTest), maxAbs(fresh.rows.map((r) => r.dmodx), expected.dmodxTest)), 1e-10);
    check(`${label}: limits T², Q (J-M), DModX, relative`, Math.max(rel(fresh.limits.t2, expected.t2PredictionLimit), rel(fresh.limits.q, expected.qJacksonMudholkar), rel(fresh.limits.dmodx, expected.dmodxLimit)), 1e-9);
    fittedOut.dispose();
  }
  const fittedPcr = await pw.pipeline(pw.snv(), pw.pcr({ components: 4 })).fit(cal);
  typed("VIP of a PCR pipeline: UNSUPPORTED_MODEL", await expectError("UNSUPPORTED_MODEL", () => fittedPcr.vip()));
  fittedPcr.dispose();

  // Component counts the data do not support.
  typed("pcr({ components: 0 }): INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.pcr({ components: 0 })));
  typed("pcr({ components: 2.5 }): INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.pcr({ components: 2.5 })));
  typed("pcr, 41 components on 40 rows: COMPONENTS_UNAVAILABLE", await expectError("COMPONENTS_UNAVAILABLE", () => pw.pipeline(pw.snv(), pw.pcr({ components: 41 })).fit(cal)));
  typed("pcr, 40 components above the rank 39 of centred rows: COMPONENTS_UNAVAILABLE", await expectError("COMPONENTS_UNAVAILABLE", () => pw.pipeline(pw.snv(), pw.pcr({ components: 40 })).fit(cal)));
  typed("pls, 2^32 + 2 components: COMPONENTS_UNAVAILABLE (no wrap to 2)", await expectError("COMPONENTS_UNAVAILABLE", () => pw.pipeline(pw.snv(), pw.pls({ components: 2 ** 32 + 2 })).fit(cal)));
  typed("pcr CV, 33 components with 32 training rows: COMPONENTS_UNAVAILABLE", await expectError("COMPONENTS_UNAVAILABLE", () => pw.crossValidate(pw.pipeline(pw.snv(), pw.pcr({ components: 33 })), cal, { folds: 5 })));
  typed("pcr CV, 32 components above a fold's rank 31: COMPONENTS_UNAVAILABLE", await expectError("COMPONENTS_UNAVAILABLE", () => pw.crossValidate(pw.pipeline(pw.snv(), pw.pcr({ components: 32 })), cal, { folds: 5 })));
  typed("a pipeline with two models: UNSUPPORTED_PIPELINE", await expectError("UNSUPPORTED_PIPELINE", () => pw.pipeline(pw.pcr({ components: 2 }), pw.mlr())));
  typed("pcr() as a selectSamples step: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.selectSamples(cal, { count: 5, steps: [pw.pcr({ components: 2 })] })));

  // The old PLS binding and the model one share the fold loop: same numbers.
  const stepsJson = JSON.stringify([{ step: "MSC" }]);
  const ids = wasm.makeFoldIds(cal.rows, "venetian", 5, 1, 0);
  const old = wasm.crossValidatePipeline(stepsJson, cal.X, cal.y, cal.rows, cal.cols, Float64Array.from(cal.axis), ids, 6, false);
  const now = wasm.crossValidateModel(stepsJson, "pls", cal.X, cal.y, cal.rows, cal.cols, Float64Array.from(cal.axis), ids, 6, true, false);
  check("crossValidatePipeline and crossValidateModel(\"pls\") agree bit for bit", maxAbs(old.outOfFoldPredictions, now.outOfFoldPredictions), 0);
  old.free();
  now.free();

  // PLS2 (three responses) through the raw binding, algorithms 1 and 2.
  const Y = Float64Array.from(ref.responses.flat());
  for (const expected of ref.pls2) {
    const model = extra.Pls2Model.fit(cal.X, Y, cal.rows, cal.cols, 3, expected.components, false, expected.algorithm);
    const label = `PLS2 algorithm ${expected.algorithm}, 3 responses`;
    const scale = Math.max(...ref.responses.flat().map(Math.abs));
    check(`${label}: test predictions, 4 LV / max |y|`, maxAbs(model.predict(test.X, test.rows, 4), expected.testPredictions.flat()) / scale, 1e-12);
    check(`${label}: test predictions, 2 LV / max |y|`, maxAbs(model.predict(test.X, test.rows, 2), expected.testPredictions2.flat()) / scale, 1e-12);
    const coef = expected.coef.flat();
    check(`${label}: coefficients (q x p) / max |coef|`, maxAbs(model.coef(4), coef) / Math.max(...coef.map(Math.abs)), 1e-10);
    const scores = model.scores;
    const sign = (c) => Math.sign(scores[c]) * Math.sign(expected.scores[0][c]);
    const aligned = Array.from(scores, (v, k) => v * sign(k % 4));
    check(`${label}: calibration scores up to sign / max`, maxAbs(aligned, expected.scores.flat()) / Math.max(...expected.scores.flat().map(Math.abs)), 1e-10);
    const outliers = model.outliers(cal.X, cal.rows, test.X, test.rows, 0.95);
    const rel = (a, b) => Math.abs(a - b) / Math.abs(b);
    check(`${label}: test T² and Q`, Math.max(maxAbs(outliers.t2Other, expected.t2Test) / 10, maxAbs(outliers.qOther, expected.qTest)), 1e-10);
    check(`${label}: T² and Q (J-M) limits, relative`, Math.max(rel(outliers.limits[0], expected.t2PredictionLimit), rel(outliers.limits[2], expected.qJacksonMudholkar)), 1e-9);
    outliers.free();
    model.free();
  }
  const rawError = (run) => {
    try {
      run().free();
      return "no error";
    } catch (error) {
      return error.message;
    }
  };
  const one = extra.Pls2Model.fit(cal.X, cal.y, cal.rows, cal.cols, 1, 4, false, 1);
  const single = wasm.PlsModel.fit(cal.X, cal.y, cal.rows, cal.cols, 4, false);
  check("PLS2 with one response predicts as PLS1", maxAbs(one.predict(test.X, test.rows, 4), single.predict(test.X, test.rows, 4)), 1e-12);
  one.free();
  single.free();
  const badAlgorithm = rawError(() => extra.Pls2Model.fit(cal.X, Y, cal.rows, cal.cols, 3, 2, false, 5));
  const wrapped = rawError(() => extra.Pls2Model.fit(cal.X, Y, cal.rows, cal.cols, 3, 2 ** 32 + 2, false, 1));
  const tooMany = rawError(() => extra.Pls2Model.fit(cal.X, Y, cal.rows, cal.cols, 3, 41, false, 1));
  check(
    "raw PLS2 refuses algorithm 5, 2^32 + 2 components (no wrap) and 41 components",
    /InvalidAlgorithm/.test(badAlgorithm) && /TooManyComponents/.test(wrapped) && /TooManyComponents/.test(tooMany) ? 0 : 1,
    0,
  );
}

// Review findings on the model wiring (each failed on the first version).
{
  console.log("\npatworks.js API, model wiring review findings");
  const cal = beer.role("calibration");
  const test = beer.role("test");
  // 1: a PCR without intercept has uncentred scores; its diagnostics are refused.
  const uncentred = await pw.pipeline(pw.pcr({ components: 3, fitIntercept: false })).fit(cal);
  const meanSpectrum = Float64Array.from({ length: cal.cols }, (_, j) => (2 * cal.X.reduce((t, v, k) => (k % cal.cols === j ? t + v : t), 0)) / cal.rows);
  const farOut = new pw.Dataset({ ...test.take([0]), X: meanSpectrum });
  typed("pcr({ fitIntercept: false }).diagnostics: UNSUPPORTED_MODEL", await expectError("UNSUPPORTED_MODEL", () => uncentred.diagnostics(farOut)));
  typed("…and diagnostics() of its calibration rows too", await expectError("UNSUPPORTED_MODEL", () => uncentred.diagnostics()));
  const rawUncentred = (() => {
    try {
      uncentred.model.outliers(uncentred.calibration.X, cal.rows, new Float64Array(0), 0, 0.95).free();
      return "no error";
    } catch (error) {
      return error.message;
    }
  })();
  check("raw PcrModel.outliers without intercept: patworks:outliers:UncenteredModel", /UncenteredModel/.test(rawUncentred) ? 0 : 1, 0);
  uncentred.dispose();
  const centred = await pw.pipeline(pw.pcr({ components: 3 })).fit(cal);
  check("the centred PCR flags twice the mean spectrum (T² beyond its limit)", (await centred.diagnostics(farOut)).rows[0].t2Ratio > 1 ? 0 : 1, 0);
  centred.dispose();
  // 2: options that must be booleans.
  typed('pcr({ scale: "false" }): INVALID_OPTION', await expectError("INVALID_OPTION", () => pw.pcr({ components: 3, scale: "false" })));
  typed('pcr({ fitIntercept: "false" }): INVALID_OPTION', await expectError("INVALID_OPTION", () => pw.pcr({ components: 3, fitIntercept: "false" })));
  typed('mlr({ scale: "false" }): INVALID_OPTION', await expectError("INVALID_OPTION", () => pw.mlr({ scale: "false" })));
  typed("pls({ scale: 1 }): INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.pls({ components: 3, scale: 1 })));
  // 3: unknown options are refused everywhere.
  typed("pls({ fitIntercept: false }): INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.pls({ components: 3, fitIntercept: false })));
  const fittedPls = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);
  typed("vip({ thresh: 2 }): INVALID_OPTION", await expectError("INVALID_OPTION", () => fittedPls.vip({ thresh: 2 })));
  typed("selectivityRatio({ centre: false }): INVALID_OPTION", await expectError("INVALID_OPTION", () => fittedPls.selectivityRatio({ centre: false })));
  typed("vip(null): INVALID_OPTION, not a TypeError", await expectError("INVALID_OPTION", () => fittedPls.vip(null)));
  typed('selectivityRatio({ center: "no" }): INVALID_OPTION', await expectError("INVALID_OPTION", () => fittedPls.selectivityRatio({ center: "no" })));
  let quoted = "";
  try {
    await fittedPls.vip({ threshold: "1" });
  } catch (error) {
    quoted = error.message;
  }
  check('vip({ threshold: "1" }) says the value was a string', /got "1"/.test(quoted) ? 0 : 1, 0);
  // ... and so do the functions that took a misspelled name without a word: each names it and what it does take.
  const csv = "id,lot,kind,note,y,1,2\na,B1,x,-,1.5,1,2\nb,B2,z,-,2.5,2,1\n";
  const [truth, guess] = [["a", "a", "b"], ["a", "b", "b"]];
  const scans = [[0, 1], [1, 1], [2, 3]];
  const fetchBeer = async () => ({ ok: true, json: async () => JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")) });
  const window = [cal.axis[0], cal.axis[cal.cols - 1]];
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 3 }));
  for (const [name, call, wrong, takes] of [
    ["snv()", (o) => pw.snv(o), { ddof: 1 }, "it takes none"],
    ["fromCSV()", (o) => pw.datasets.fromCSV(csv, { response: "y", ...o }), { grop: "lot" }, "name, response, classes, group, ignore, samples, layout, axisName, axisUnit, delimiter"],
    ["datasets.load()", (o) => pw.datasets.load("beer", { fetch: fetchBeer, ...o }), { fetsh: 1 }, "file, fetch"],
    ["assignRoles()", (o) => cal.assignRoles({ ids: ["C1"], testIds: [] }, o), { selectd: "test" }, "selected, rest"],
    ["resolveSplit()", (o) => pw.resolveSplit(40, o), { fold: 10 }, "method, folds, blockSize, seed, foldIds"],
    ["movingBlockSD()", (o) => pw.movingBlockSD(cal, o), { windo: 3 }, "blockSize, statistic, relative, threshold, consecutive, maxGap, time"],
    ["movingBlockStream()", (o) => pw.movingBlockStream(o), { time: [1] }, "blockSize, statistic, relative, threshold, consecutive, maxGap"],
    ["classificationScore()", (o) => pw.classificationScore(truth, guess, o), { metrc: "mcc" }, "metric, weights, classOrder"],
    ...["accuracy", "balancedAccuracy", "matthewsCorrelation", "confusionMatrix"].map((f) => [`${f}()`, (o) => pw[f](truth, guess, o), { weight: [1, 8, 1] }, "weights, classOrder"]),
    ["classificationReport()", (o) => pw.classificationReport(truth, guess, o), { weights: [1, 8, 1] }, "classes"],
    ["diagnostics()", (o) => fittedPls.diagnostics(cal, o), { confidense: 0.99 }, "confidence, cohort, missingX"],
    ["recipe()", (o) => pw.recipe({ study: cal, window, template, ...o }), { validaton: { folds: 10 } }, "study, window, template, validation, evaluation"],
  ]) {
    const refusal = async (options) => {
      try {
        await call(options);
        return "no error";
      } catch (error) {
        return `${error.code}: ${error.message}`;
      }
    };
    const want = `INVALID_OPTION: "${Object.keys(wrong)[0]}" is not an option of ${name} (${takes}).`;
    const [got, without] = [await refusal(wrong), await refusal({})];
    typed(`${want.slice(16)}`, got !== want ? got : without !== "no error" ? `without it: ${without}` : 0);
  }
  typed("weights as a bare list in place of { weights }: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.accuracy(truth, guess, [1, 8, 1])));
  // crossValidate hands its weights to a metric function as a bare typed array: the refusal says how to give them, not that "0" is no option.
  const said = async (call) => Promise.resolve().then(call).then(() => "no error", (error) => `${error.code}: ${error.message}`);
  const bareList = "INVALID_OPTION: Options of balancedAccuracy() must be an object; give a list of weights as { weights }.";
  const twoClasses = pw.datasets.withClasses(cal, ({ reference }) => (reference < 11 ? "low" : "high"));
  const weighted = { folds: 4, weights: twoClasses.ids.map(() => 1) };
  for (const [what, call] of [
    ["an array", () => pw.balancedAccuracy(truth, guess, [1, 8, 1])],
    ["a typed array", () => pw.balancedAccuracy(truth, guess, Float64Array.of(1, 8, 1))],
    ["by crossValidate({ weights, scoring: pw.balancedAccuracy })", () => pw.crossValidate(pw.pipeline(pw.plsda({ components: 2 })), twoClasses, { ...weighted, scoring: pw.balancedAccuracy })],
  ]) {
    const got = await said(call);
    typed(`balancedAccuracy() given its weights as a bare list (${what}): "give a list of weights as { weights }"`, got === bareList ? 0 : got);
  }
  const byFunction = await said(() => pw.crossValidate(pw.pipeline(pw.plsda({ components: 2 })), twoClasses, { ...weighted, scoring: (t, p, weights) => pw.balancedAccuracy(t, p, { weights }) }));
  typed("... and the same given as { weights } scores", byFunction === "no error" ? 0 : byFunction);
  const listed = await said(() => pw.evaluate(cal, { ids: cal.ids, values: cal.y }, new Float64Array(cal.rows).fill(1)));
  typed("evaluate: a typed array is no options object", /must be an object/.test(listed) ? 0 : listed);
  typed("movingBlockSD of a list of rows: INVALID_OPTION, not a TypeError", await expectError("INVALID_OPTION", () => pw.movingBlockSD(scans, { blockSize: 2 })));
  // The right names still do what they say, all of them together where they go together.
  const named = pw.datasets.fromCSV(csv, { name: "n", response: "y", classes: "kind", group: "lot", ignore: ["note"], layout: "rows", axisName: "A", axisUnit: "nm", delimiter: "," });
  check("fromCSV takes every option it lists", [named.name, named.responseName, named.className, named.groupName, named.axisName, named.axisUnit, named.cols].join() === "n,y,kind,lot,A,nm,2" ? 0 : 1, 0);
  const { op, version, ...recorded } = template.describe()[0];
  check("snv() takes back what describe() records", JSON.stringify(pw.snv(recorded)) === JSON.stringify({ op, version, ...recorded }) && op === "snv" ? 0 : 1, 0);
  const [at95, at99] = [await fittedPls.diagnostics(cal), await fittedPls.diagnostics(cal, { confidence: 0.99 })];
  check("diagnostics({ confidence: 0.99 }) has wider limits than 95 %", at99.limits.t2 > at95.limits.t2 && at99.limits.q > at95.limits.q ? 0 : 1, 0);
  fittedPls.dispose();
  // 4: 39 variables and an intercept on 40 rows interpolate: warned at fit and in crossValidate.
  const cols39 = Array.from({ length: 39 }, (_, k) => 20 * k);
  const mlr39 = pw.pipeline(pw.selectFeatures({ features: cols39 }), pw.mlr());
  const fitted39 = await mlr39.fit(cal);
  check("MLR, 39 variables on 40 rows: the exact-fit warning", fitted39.rank === 39 && fitted39.warnings.some((w) => /exactly/.test(w)) ? 0 : 1, 0);
  fitted39.dispose();
  const cv39 = await pw.crossValidate(mlr39, cal, { folds: 5 });
  check("…and crossValidate warns that RMSEC is zero", cv39.warnings.some((w) => /RMSEC is zero/.test(w)) ? 0 : 1, 0);
  // 5: the PCR refusal names the count, the rank and, with groups, the group.
  let rankMessage = "";
  try {
    await pw.pipeline(pw.pcr({ components: 40 })).fit(cal);
  } catch (error) {
    rankMessage = `${error.code} ${error.message}`;
  }
  check("pcr 40 components: COMPONENTS_UNAVAILABLE naming 40 and the rank 39", /^COMPONENTS_UNAVAILABLE .*\(40\).*rank \(39\)/.test(rankMessage) ? 0 : 1, 0);
  const lots = cal.ids.map((_, i) => (i < 18 ? "Lot-A" : i < 29 ? "Lot-B" : "Lot-C"));
  const grouped = new pw.Dataset({ ...cal, groups: lots, groupName: "lot" });
  let groupMessage = "";
  try {
    await pw.crossValidate(pw.pipeline(pw.pcr({ components: 22 })), grouped, { method: "groups" });
  } catch (error) {
    groupMessage = `${error.code} ${error.message}`;
  }
  check('grouped CV: the refusal names lot "Lot-A" and the rank 21', /^COMPONENTS_UNAVAILABLE .*\(22\).*rank \(21\).*without lot "Lot-A"/.test(groupMessage) ? 0 : 1, 0);
  // 6: a model step without its count (or with one it cannot have) is refused.
  typed("a pls1 step without components: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.crossValidate(pw.pipeline({ op: "pls1", version: 1 }), cal, { folds: 5 })));
  typed("an mlr step with components: INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.pipeline({ op: "mlr", version: 1, components: 3 })));
  typed('a pcr step with components "3": INVALID_OPTION', await expectError("INVALID_OPTION", () => pw.pipeline({ op: "pcr", version: 1, components: "3" })));
  const rebuilt = pw.pipeline(...JSON.parse(JSON.stringify(pw.pipeline(pw.snv(), pw.pcr({ components: 4 })).describe())));
  check("a recipe's steps rebuild a working pipeline", (await pw.crossValidate(rebuilt, cal, { folds: 5 })).components === 4 ? 0 : 1, 0);
  // 7: raw PLS2 shapes and algorithm.
  const rawMessage = (run) => {
    try {
      run().free();
      return "no error";
    } catch (error) {
      return error.message;
    }
  };
  const wrappedResponses = rawMessage(() => extra.Pls2Model.fit(cal.X, cal.y, cal.rows, cal.cols, 2 ** 32 + 1, 2, false, 1));
  const wrappedRows = rawMessage(() => wasm.PcrModel.fit(cal.X, cal.y, 2 ** 32 + 40, cal.cols, 2, true, false));
  const algorithmText = rawMessage(() => extra.Pls2Model.fit(cal.X, cal.y, cal.rows, cal.cols, 1, 2, false, 5));
  check("raw Pls2Model: 2^32 + 1 responses refused (no wrap to 1)", wrappedResponses === "no error" ? 1 : 0, 0);
  check("raw PcrModel: 2^32 + 40 rows refused (no wrap to 40)", wrappedRows === "no error" ? 1 : 0, 0);
  check("raw Pls2Model: algorithm 5 says which there are, by number", /algorithm must be 1 or 2 .*3 \(SIMPLS\) or 4 \(DSPLS\); got 5/.test(algorithmText) && !/ikpls/.test(algorithmText) ? 0 : 1, 0);
}

// Verification findings on the review fixes (each failed on 54aea68).
{
  console.log("\npatworks.js API, model wiring verification findings");
  const cal = beer.role("calibration");
  const message = async (run) => {
    try {
      await run();
      return "no error";
    } catch (error) {
      return `${error.code ?? ""} ${error.message}`;
    }
  };
  // 1: a count above min(rows, cols) is refused before any decomposition.
  const [n, p] = [600, 2000];
  let state = 7;
  const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
  const big = Float64Array.from({ length: n * p }, random);
  const bigY = Float64Array.from({ length: n }, random);
  const started = performance.now();
  const bigText = await message(() => wasm.PcrModel.fit(big, bigY, n, p, n + 1, true, false));
  const elapsed = performance.now() - started;
  check(`PCR 601 components on 600 x 2000: refused in ${elapsed.toFixed(0)} ms (< 500), naming min(rows, cols)`, /\(601\) exceeds min\(samples, features\) = 600/.test(bigText) && elapsed < 500 ? 0 : 1, 0);
  // 2: a huge count is shown as asked, not saturated.
  const huge = await message(() => pw.pipeline(pw.pcr({ components: 2 ** 32 + 3 })).fit(cal));
  const hugeRaw = await message(() => wasm.PcrModel.fit(cal.X, cal.y, cal.rows, cal.cols, 1e300, true, false));
  check("PCR 2^32 + 3 and 1e300 components: messages show 4294967299 and 1e300", /^COMPONENTS_UNAVAILABLE .*\(4294967299\)/.test(huge) && /\(1e300\)/.test(hugeRaw) && !/4294967295/.test(huge + hugeRaw) ? 0 : 1, 0);
  // 3: "choose at most" is the lowest rank over every fold, so it then works.
  const dupX = new Float64Array(2 * cal.rows * cal.cols);
  dupX.set(cal.X);
  dupX.set(cal.X, cal.rows * cal.cols);
  const dupIds = [...cal.ids, ...cal.ids.map((id) => `${id}b`)];
  const dup = new pw.Dataset({ ...cal, X: dupX, y: Float64Array.from([...cal.y, ...cal.y]), ids: dupIds, roles: dupIds.map(() => "calibration"), sourceRows: dupIds.map((_, i) => i) });
  const first = await message(() => pw.crossValidate(pw.pipeline(pw.pcr({ components: 45 })), dup, { method: "kfold", folds: 5, seed: 1 }));
  const bound = Number(/choose at most (\d+)/.exec(first)?.[1]);
  const retried = await message(async () => (await pw.crossValidate(pw.pipeline(pw.pcr({ components: bound })), dup, { method: "kfold", folds: 5, seed: 1 })).components);
  check(`PCR CV bound over all folds: 45 refused, "at most ${bound}" then runs`, /^COMPONENTS_UNAVAILABLE .*the lowest of the 5 folds/.test(first) && retried === "no error" ? 0 : 1, 0);
  // 4: pls() takes center: true, what it records itself.
  const described = pw.pipeline(pw.snv(), pw.pls({ components: 4 })).describe();
  const roundTrip = await message(() => pw.pipeline(pw.snv(), pw.pls(Object.fromEntries(Object.entries(described[1]).filter(([k]) => !["op", "version"].includes(k))))));
  check("pls({ components: 4, center: true, scale: false }) from describe() is accepted", roundTrip === "no error" ? 0 : 1, 0);
  typed("pls({ center: false }): INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.pls({ components: 4, center: false })));
  // 5: folds are named by what they hold out, never by a 0-based index.
  const loo = await message(() => pw.crossValidate(pw.pipeline(pw.pcr({ components: 39 })), cal, { method: "loo" }));
  const venetian = await message(() => pw.crossValidate(pw.pipeline(pw.pcr({ components: 32 })), cal, { method: "venetian", folds: 5 }));
  check("LOO refusal names the row left out (training rows without C…)", /training rows without C\d+, the lowest of the 40 folds/.test(loo) && !/0-based/.test(loo) ? 0 : 1, 0);
  check("venetian refusal says fold k of 5 and its rows", /training rows of fold [1-5] of 5 \(without C\d+, C\d+, C\d+, … 8 rows\)/.test(venetian) && !/0-based/.test(venetian) ? 0 : 1, 0);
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
  const rawCount = rawError(() => extra.selectSamples(Float64Array.from([0, 1, 4, 8, 13, 20]), 6, 1, 2 ** 32 + 1, "kennard-stone", Uint32Array.from([0, 0, 1, 1, 2, 2]), none32, false));
  const rawFraction = rawError(() => extra.selectSamples(Float64Array.from([0, 1, 4]), 3, 1, 1.5, "kennard-stone", none32, none32, false));
  const rawHuge = rawError(() => extra.selectSamples(new Float64Array(0), 65536, 65536, 1, "kennard-stone", none32, none32, false));
  check(
    "raw binding: count 2^32 + 1 and 1.5 refused, 65536 x 65536 with an empty buffer a JsError (not a trap)",
    /SelectionCount/.test(rawCount) && /mustBeInteger/.test(rawFraction) && /patworks:arguments:Size/.test(rawHuge) ? 0 : 1,
    0,
  );
  if (!/patworks:arguments:Size/.test(rawHuge)) console.log(`      ${rawCount} | ${rawFraction} | ${rawHuge}`);
  const fourRows = tiny([0, 1, 5, 9]);
  const fourSel = await pw.selectSamples(fourRows, { count: 2 });
  const roleCodes = [];
  for (const role of ["constructor", "toString", "__proto__", "hasOwnProperty", ["calibration"], { toString: () => "test" }]) {
    for (const key of ["selected", "rest"]) {
      try {
        fourRows.assignRoles(fourSel, { [key]: role });
        roleCodes.push("accepted");
      } catch (error) {
        roleCodes.push(error.code);
      }
    }
  }
  check("assignRoles refuses inherited names (constructor, toString, __proto__, ...) and non-strings: INVALID_OPTION", roleCodes.every((c) => c === "INVALID_OPTION") ? 0 : 1, 0);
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
      const out = extra.selectSamples(Float64Array.from(rows.flat()), rows.length, rows[0].length, c.count, c.method, new Uint32Array(0), new Uint32Array(0), c.scale);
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
  const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"), (key, value) => (value === "Infinity" ? Infinity : value === null && key !== "weights" && key !== "error" ? NaN : value));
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
      if (a === e) continue; // infinities too
      worst = Math.max(worst, Math.abs(a - e) / Math.max(1, Math.abs(e)));
    }
    return worst;
  };
  const SCORES = ["mse", "rmse", "mae", "r2", "sep", "slope", "syx", "bias", "rpd", "rpdsep"];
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
  // (4) The evaluation of a recipe is taken and changes nothing; sampleWeights is PATworks' name for weights; a misspelt name is refused.
  await guard("review check 4", async () => {
    const lenient = await pw.evaluate(test20, predicted20, { by: undefined, metrics: ["rmse"] });
    const alias = await pw.evaluate(test20, predicted20, { sampleWeights: predicted20.ids.map((_, i) => 1 + (i % 3)) });
    const named = await pw.evaluate(test20, predicted20, { weights: predicted20.ids.map((_, i) => 1 + (i % 3)) });
    check("evaluate takes a recipe's evaluation object and scores as without it; sampleWeights = weights", lenient.rmse === plain.rmse && alias.sep === named.sep && alias.totalWeight === 39 && named.totalWeight === 39 ? 0 : 1, 0);
    const recorded = await pw.evaluate(test20, predicted20, { metrics: ["rmse", "bias", "r2"], weighting: "equal-row" });
    check("... with every field of it", JSON.stringify(recorded) === JSON.stringify(plain) ? 0 : 1, 0);
    const refusal = async (predictions, options) => pw.evaluate(test20, predictions, options).then(() => "no error", (error) => `${error.code}: ${error.message}`);
    const weigths = predicted20.ids.map(() => 1);
    typed('evaluate: "weigths" is refused, naming what it takes', (await refusal(predicted20, { weigths })) === 'INVALID_OPTION: "weigths" is not an option of evaluate() (by, weights, metrics, weighting).' ? 0 : await refusal(predicted20, { weigths }));
    const labelled = { ids: predicted20.ids, labels: predicted20.ids.map(() => "a") };
    typed("... and of class predictions", (await refusal(labelled, { weigths })) === 'INVALID_OPTION: "weigths" is not an option of evaluate() (weights, classOrder, metrics, weighting).' ? 0 : await refusal(labelled, { weigths }));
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
    check("numBootstraps 1e9 refused naming the true 9000000000 kept values", error?.code === "INVALID_OPTION" && error.message.includes("would keep 9000000000 values") ? 0 : 1, 0);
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
// Baselines and Raman preprocessing (porting batch 5) through the module,
// against the independent NumPy/SciPy reimplementation
// (tools/make_baseline_reference.py), with that fixture's tolerances.
{
  console.log("\nbaselines and Raman preprocessing vs NumPy/SciPy (tools/make_baseline_reference.py)");
  const ref = JSON.parse(readFileSync(root + "crates/patworks-core/tests/fixtures/baseline_reference.json", "utf8"));
  const rowsOf = (m) => Float64Array.from(m.flat());
  const scaleOf = (m) => Math.max(...m.flat().map(Math.abs));
  const picks = [
    "asls_raman_l1e+07_p0.001",
    "arpls_raman_l100000_r0.01",
    "airpls_raman_l100000",
    "whittaker_raman_gcv",
    "whittaker_raman_gcv_calibration",
    "emsc_raman_interferent_samples",
    "rnv_raman_p25_e1e-10",
    "rubberband_raman",
    "hampel_raman_w7_t3_m0",
    "band_raman_area_baseline",
    "peak_raman_axis",
  ];
  for (const name of picks) {
    const c = ref.cases.find((entry) => entry.name === name);
    const d = ref.datasets[c.data];
    const [rows, cols] = [d.Xtrain.length, d.Xtrain[0].length];
    const axis = c.withAxis ? Float64Array.from(d.axis) : new Float64Array(0);
    const handle = wasm.Preprocessor.fit(JSON.stringify([c.step]), rowsOf(d.Xtrain), rows, cols, axis);
    let error = maxAbs(handle.transform(rowsOf(d.Xtest), d.Xtest.length), c.expectedTest.flat()) / scaleOf(c.expectedTest);
    if (c.expectedTrain) error = Math.max(error, maxAbs(handle.transformed, c.expectedTrain.flat()) / scaleOf(c.expectedTrain));
    handle.free();
    check(`${name}, relative`, error, c.tolerance);
  }
  // Every named constructor reaches its PATworks class, with every option resolved.
  const constructors = { asls: "AsLS", arpls: "ArPLS", airpls: "AirPLS", whittaker: "WhittakerFilter", emsc: "EMSC", rnv: "RNV", rubberband: "RubberbandBaseline", hampel: "HampelFilter", bandNormalize: "BandNormalizer", peakNormalize: "PeakNormalizer" };
  const resolved = pw.resolveSteps(Object.keys(constructors).map((k) => pw[k]()));
  check("pw.asls ... pw.peakNormalize resolve to their PATworks classes", resolved.map((r) => r.op).join() === Object.values(constructors).join() ? 0 : 1, 0);
  check("pw.step(\"ArPLS\") and pw.arpls() are the same step", JSON.stringify(pw.resolveSteps([pw.step("ArPLS", { lambda: 1e5 })])) === JSON.stringify(pw.resolveSteps([pw.arpls({ lambda: 1e5 })])) ? 0 : 1, 0);
  const flags = Array.from(wasm.rowwiseSteps(JSON.stringify(ref.crossValidation.steps)));
  check("Whittaker is row-wise, EMSC is refitted in every fold", flags.join(",") === "1,0" ? 0 : 1, 0);

  // Whittaker then EMSC then PLS, venetian 5-fold CV: EMSC's reference is
  // learned from every fold's training rows (the NumPy loop does the same).
  const cv = ref.crossValidation;
  const template = pw.pipeline(pw.whittaker({ lambda: 10 }), pw.emsc({ order: 2 }), pw.pls({ components: 4 }));
  const viaApi = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
  check("CV fold ids", maxAbs(viaApi.foldIds, cv.foldIds), 0);
  check("CV out-of-fold predictions, 4 LV (% Plato)", maxAbs(viaApi.predictions.values, cv.outOfFoldPredictions[3]), 1e-9);
  check("CV RMSECV, 4 LV", Math.abs(viaApi.rmse - cv.rmsecv[3]), 1e-10);
  const all = wasm.crossValidatePipeline(JSON.stringify(cv.steps), cal.X, cal.y, cal.rows, cal.cols, Float64Array.from(cal.axis), Uint32Array.from(cv.foldIds), cv.maxComponents, false);
  check("CV out-of-fold predictions, 1-6 LV (% Plato)", maxAbs(all.outOfFoldPredictions, cv.outOfFoldPredictions.flat()), 1e-9);
  check("…and fitting EMSC on all rows first would differ", maxAbs(all.outOfFoldPredictions, cv.leakyOutOfFoldPredictions.flat()) > 1e-6 ? 0 : 1, 0);
  all.free();
  // A flat spectrum before EMSC is refused, naming it.
  const flatCal = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X).fill(1, 0, cal.cols) });
  typed("EMSC refuses a flat spectrum: FLAT_SPECTRUM", await expectError("FLAT_SPECTRUM", () => pw.pipeline(pw.emsc(), pw.pls({ components: 2 })).fit(flatCal)));
}
// No option value may trap the module: every numeric option of the
// baseline and Raman steps at extreme values gives numbers or a
// patworks:/MATLAB: error, and the module keeps working afterwards.
{
  console.log("\nbaseline and Raman steps: extreme option values never trap the module");
  const d = beer.role("calibration").take([0, 1, 2]).window(1100, 1218);
  const [rows, cols] = [d.rows, d.cols];
  const X = Float64Array.from(d.X);
  const axis = Float64Array.from(d.axis);
  const extremes = [0, -1, 0.5, 3, 1e9, 1e15, 1e300, -1e300, 5e-324];
  const numeric = {
    AsLS: ["Lambda", "Asymmetry", "MaxIterations", "MaxIterationsAfterWarmStart", "NJobs"],
    ArPLS: ["Lambda", "Tolerance", "MaxIterations", "MaxIterationsAfterWarmStart", "NJobs"],
    AirPLS: ["Lambda", "MaxIterations", "MaxIterationsAfterWarmStart", "NJobs"],
    WhittakerFilter: ["Lambda", "LambdaGrid", "Weights", "NJobs"],
    EMSC: ["Order", "NumInterferentComponents", "Reference", "Weights", "Interferences", "InterferentSamples"],
    RNV: ["Percentile", "Epsilon", "NJobs"],
    RubberbandBaseline: ["NJobs"],
    HampelFilter: ["Window", "Threshold", "MinDeviation"],
    BandNormalizer: ["Start", "End", "Axis"],
    PeakNormalizer: ["Point", "Axis"],
  };
  const vectors = new Set(["Reference", "Weights", "Axis", "Interferences", "InterferentSamples"]);
  let calls = 0;
  const traps = [];
  for (const [name, keys] of Object.entries(numeric)) {
    for (const key of keys) {
      for (const value of extremes) {
        const option = key === "LambdaGrid" ? [value] : vectors.has(key) ? Array.from({ length: cols }, () => value) : value;
        const extra = name === "WhittakerFilter" && key === "LambdaGrid" ? { Lambda: "gcv" } : {};
        calls++;
        try {
          wasm.Preprocessor.fit(JSON.stringify([{ step: name, ...extra, [key]: option }]), X, rows, cols, axis).free();
        } catch (error) {
          if (!/(patworks|MATLAB):[A-Za-z]+:[A-Za-z]+/.test(error?.message ?? "")) traps.push(`${name} ${key}=${value}: ${error?.constructor?.name} ${error?.message}`);
        }
        try {
          wasm.snv(Float64Array.from([1, 2, 4]), 1, 3);
        } catch (error) {
          traps.push(`module unusable after ${name} ${key}=${value}: ${error?.message}`);
          break;
        }
      }
    }
  }
  check(`${calls} extreme option values: every outcome numbers or a PATworks error`, traps.length, 0);
  if (traps.length) console.log(`      ${traps.slice(0, 5).join("\n      ")}`);
  // A huge EMSC Order (it used to exhaust the module's memory and leave it
  // unusable) is refused at once, and the engine keeps working.
  const start = performance.now();
  const huge = await expectError("INVALID_STEP", () => pw.pipeline(pw.emsc({ order: 1e9 }), pw.pls({ components: 2 })).fit(cal));
  let message = "";
  try {
    await pw.pipeline(pw.emsc({ order: 100000 }), pw.pls({ components: 2 })).fit(cal);
  } catch (error) {
    message = error.message;
  }
  const elapsed = performance.now() - start;
  typed("EMSC Order 1e9: INVALID_STEP", huge);
  check("EMSC Order 1e5 refused with patworks:preprocessing:TooManyTerms within a second", /TooManyTerms/.test(message) && elapsed < 1000 ? 0 : 1, 0);
  // A grid of 700000 lambdas used to allocate rows x grid criteria up front.
  let gridError = "";
  const gridStart = performance.now();
  try {
    await pw.pipeline(pw.whittaker({ lambda: "gcv", lambdaGrid: Array.from({ length: 700000 }, (_, k) => 1 + k) }), pw.pls({ components: 2 })).fit(cal);
  } catch (error) {
    gridError = error.message;
  }
  check("a 700000-value LambdaGrid refused at once (LambdaGridTooLong)", /LambdaGridTooLong/.test(gridError) && performance.now() - gridStart < 2000 ? 0 : 1, 0);
  const after = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(cal);
  check("…and the module still fits SNV-PLS afterwards", after.coef.length === cal.cols ? 0 : 1, 0);
  after.dispose();
}
// PCA's Solver option: "full" is the exact SVD only (PATworks' Solver), the
// default "auto" may take the faster routes; left out it is "auto".
{
  console.log("\nPCA Solver option");
  const [n, p] = [240, 700];
  let state = 7;
  const next = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
  const factors = Array.from({ length: n * 4 }, next);
  const loadings = Array.from({ length: 4 * p }, next);
  const X = new Float64Array(n * p);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < p; j++) {
      let v = 1e-3 * next();
      for (let c = 0; c < 4; c++) v += (4 - c) * factors[i * 4 + c] * loadings[c * p + j];
      X[i * p + j] = v;
    }
  }
  const fit = (solver) => {
    const model = solver === undefined ? wasm.PcaModel.fit(X, n, p, 3) : wasm.PcaModel.fit(X, n, p, 3, solver);
    const out = { s: [...model.explainedVariance], scores: [...model.scores] };
    model.free();
    return out;
  };
  const [none, auto, full] = [fit(undefined), fit("auto"), fit("full")];
  check("left out, the solver is \"auto\" (bit-identical)", JSON.stringify(none) === JSON.stringify(auto) ? 0 : 1, 0);
  const scale = Math.max(...full.scores.map(Math.abs));
  check("\"full\" and \"auto\" agree (scores / max |score|)", maxAbs(auto.scores.map(Math.abs), full.scores.map(Math.abs)) / scale, 1e-10);
  let refused = "accepted";
  try {
    wasm.PcaModel.fit(X, n, p, 3, "randomized");
  } catch (error) {
    refused = String(error.message ?? error);
  }
  check("an unknown solver is refused", refused.includes("Solver must be") ? 0 : 1, 0);
  const beerSettings = { first: 0, last: study.axis.length, preprocess: reference.cases[0].preprocess, cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: "auto", pcaComponents: 6 };
  const [beerAuto, beerFull] = [analyze(wasm, study, beerSettings), analyze(wasm, study, { ...beerSettings, pcaSolver: "full" })];
  check("beer analysis: pcaSolver \"full\" bit-identical to the default (exact either way)", JSON.stringify([...beerAuto.pca.scores]) === JSON.stringify([...beerFull.pca.scores]) ? 0 : 1, 0);
  const viaScores = await pw.selectSamples(cal, { count: 5, on: "scores", components: 3, solver: "full" });
  const viaDefault = await pw.selectSamples(cal, { count: 5, on: "scores", components: 3 });
  check("selectSamples on scores with solver \"full\" picks the same rows here", JSON.stringify(viaScores.ids) === JSON.stringify(viaDefault.ids) ? 0 : 1, 0);
  typed("selectSamples: solver on x is INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.selectSamples(cal, { count: 5, solver: "full" })));
  typed("selectSamples: solver \"randomized\" is INVALID_OPTION", await expectError("INVALID_OPTION", () => pw.selectSamples(cal, { count: 5, on: "scores", components: 3, solver: "randomized" })));
}
// Step options travel as JSON, where NaN and Infinity become null (= the
// default): pw.step refuses them instead.
{
  console.log("\nnon-finite step options");
  for (const [label, make] of [
    ["savgol window Infinity", () => pw.savgol({ window: Infinity })],
    ["msc weights with NaN", () => pw.msc({ weights: [1, NaN] })],
    ["selectRange start -Infinity", () => pw.selectRange({ start: -Infinity, end: 5 })],
    ["step() nested object", () => pw.step("SNV", { extra: { a: NaN } })],
  ]) {
    let code = "accepted";
    try {
      make();
    } catch (error) {
      code = error.code;
    }
    check(`pw.step refuses ${label}: INVALID_OPTION`, code === "INVALID_OPTION" ? 0 : 1, 0);
  }
  check("finite options still pass (savgol window 15)", pw.savgol({ window: 15 }).window === 15 ? 0 : 1, 0);
}
// The page's preprocessing chain and model choice (analysis.js): the token
// grammar (every token of the first grammar means what it meant, tokens
// round-trip, invalid ones are refused), and the page's numbers against
// patworks.js crossValidate and pipeline fits of the same chain and model.
{
  console.log("\npage preprocessing chain and model choice (analysis.js vs patworks.js)");
  const A = await import("../web/analysis.js");
  // The first grammar, as the page before the preprocessing card parsed it
  // (copied from that analysis.js): the reference for old tokens.
  const firstParse = (token) => {
    if (typeof token !== "string") return null;
    if (token === "none") return { scatter: null, sg: null };
    const parts = token.split(">");
    if (parts.length > 2) return null;
    let scatter = null;
    let sg = null;
    for (const [k, part] of parts.entries()) {
      if ((part === "snv" || part === "msc") && k === 0 && !scatter) scatter = part;
      else {
        const m = /^sg\((\d+),(\d+),(\d+)\)$/.exec(part);
        if (!m || sg || k !== parts.length - 1) return null;
        const [window, order, derivative] = m.slice(1).map(Number);
        if (!(window % 2 === 1 && window >= 5 && window <= 51 && order === 2 && derivative >= 1 && derivative <= 2)) return null;
        sg = { window, order, derivative };
      }
    }
    return { scatter, sg };
  };
  const firstSteps = (token) => {
    const parsed = firstParse(token);
    return [
      ...(parsed.scatter ? [{ step: parsed.scatter.toUpperCase() }] : []),
      ...(parsed.sg ? [{ step: "SavGol", Window: parsed.sg.window, PolyOrder: parsed.sg.order, Derivative: parsed.sg.derivative, PaddingMode: "nearest" }] : []),
    ];
  };
  const firstDescribe = (token) => {
    const parsed = firstParse(token);
    if (!parsed || (!parsed.scatter && !parsed.sg)) return "no preprocessing";
    return [...(parsed.scatter ? [parsed.scatter.toUpperCase()] : []), ...(parsed.sg ? [`${parsed.sg.derivative === 1 ? "1st" : "2nd"} derivative (SG ${parsed.sg.window}, order ${parsed.sg.order})`] : [])].join(", ");
  };
  const oldTokens = ["none", "sg(015,2,1)", "snv>sg(05,02,2)"];
  for (const scatter of [null, "snv", "msc"]) {
    if (scatter) oldTokens.push(scatter);
    for (let w = 5; w <= 51; w += 2) for (const d of [1, 2]) oldTokens.push(`${scatter ? `${scatter}>` : ""}sg(${w},2,${d})`);
  }
  const oldBad = oldTokens.filter((t) => !A.isPreprocessToken(t) || JSON.stringify(A.preprocessSteps(t)) !== JSON.stringify(firstSteps(t)) || A.describePreprocess(t) !== firstDescribe(t) || !A.isFirstGrammarToken(t));
  check(`grammar: all ${oldTokens.length} first-grammar tokens give the same steps and words`, oldBad.length, 0);
  if (oldBad.length) console.log("      differ:", oldBad.slice(0, 5));

  // Tokens of the new grammar: every option of every slot with the others
  // fixed, then pseudo-random chains over all four slots.
  const C = A.PREPROCESS_CHOICES;
  const odds = ([low, high]) => Array.from({ length: (high - low) / 2 + 1 }, (_, k) => low + 2 * k);
  const options = {
    baseline: [null, ...C.detrendOrders.map((order) => ({ method: "detrend", order })), ...C.lambdaExponents.flatMap((lambda) => [...C.aslsP.map((p) => ({ method: "asls", lambda, p })), { method: "arpls", lambda }, { method: "airpls", lambda }]), { method: "rubberband" }],
    scatter: [null, { method: "snv" }, { method: "msc" }, ...C.emscOrders.map((order) => ({ method: "emsc", order })), ...C.rnvPercentiles.map((percentile) => ({ method: "rnv", percentile }))],
    filter: [
      null,
      ...odds(C.sgWindow).flatMap((window) => C.sgOrders.flatMap((order) => [0, 1, 2].map((derivative) => ({ method: "sg", window, order, derivative })))),
      ...odds(C.nwSize).flatMap((segment) => odds(C.nwSize).flatMap((gap) => [1, 2].map((derivative) => ({ method: "nw", segment, gap, derivative })))),
    ],
    scaling: [null, { method: "autoscale" }, { method: "pareto" }],
  };
  const chains = [];
  // (parsePreprocess also names the spikes slot, empty in these four-slot chains.)
  for (const slot of Object.keys(options)) for (const value of options[slot]) chains.push({ spikes: null, baseline: null, scatter: { method: "snv" }, filter: null, scaling: null, [slot]: value });
  let seed = 20261217;
  const pick = (list) => list[(seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % list.length];
  for (let k = 0; k < 3000; k++) chains.push({ spikes: null, baseline: pick(options.baseline), scatter: pick(options.scatter), filter: pick(options.filter), scaling: pick(options.scaling) });
  const tripBad = chains.filter((chain) => {
    const token = A.preprocessToken(chain);
    return !A.isPreprocessToken(token) || A.preprocessToken(A.parsePreprocess(token)) !== token || JSON.stringify(A.parsePreprocess(token)) !== JSON.stringify(chain) || A.isFirstGrammarToken(token) !== (firstParse(token) !== null);
  });
  check(`grammar: ${chains.length} chains round-trip (token -> parts -> token); first-grammar exactly when the first parser reads them`, tripBad.length, 0);
  if (tripBad.length) console.log("      differ:", tripBad.slice(0, 3).map((c) => A.preprocessToken(c)));
  // Each engine step is accepted by the engine (resolveSteps names any bad option).
  const resolveBad = chains.slice(0, 400).filter((chain) => {
    try {
      wasm.resolveSteps(JSON.stringify(A.preprocessSteps(A.preprocessToken(chain))));
      return false;
    } catch {
      return true;
    }
  });
  check("grammar: the engine accepts every chain's steps (400 chains)", resolveBad.length, 0);
  const invalid = [
    "", "None", "SNV", " snv", "snv ", "snv>", ">snv", "snv>>sg(15,2,1)", "none>snv", "snv>none", "snv>msc", "snv>snv", "sg(15,2,1)>snv", "autoscale>snv", "pareto>autoscale",
    "sg(15,2,1)>sg(15,2,1)", "snv>asls(1e5,0.01)", "constructor", "__proto__", "toString", "hasOwnProperty>sg(15,2,1)", "rubberband()", "msc(1)", "autoscale(1)",
    "detrend(0)", "detrend(4)", "detrend()", "asls(1e1,0.01)", "asls(1e10,0.01)", "asls(1e5,0.03)", "asls(1e5,.01)", "asls(1e5,0.010)", "asls(100000,0.01)", "asls(1e5)", "arpls(1e5,0.01)", "airpls(1e1)", "airpls(10)",
    "emsc(4)", "emsc()", "rnv(26)", "rnv(0)", "sg(15,5,1)", "sg(15,1,1)", "sg(14,2,1)", "sg(3,2,1)", "sg(53,2,1)", "sg(15,2,3)", "sg(15,2)", "sg(15,2,-1)",
    "nw(5,3,0)", "nw(5,3,3)", "nw(4,3,1)", "nw(5,2,1)", "nw(5,1,1)", "nw(33,3,1)", "nw(5,33,2)", "sg(1e1,2,1)", "sg(15.0,2,1)",
  ];
  const accepted = invalid.filter((t) => A.isPreprocessToken(t) || A.parsePreprocess(t) !== null);
  check(`grammar: ${invalid.length} invalid tokens are refused`, accepted.length, 0);
  if (accepted.length) console.log("      accepted:", accepted);
  // Canonical spelling: leading zeros go, the steps stay; too long is refused.
  const spellings = [
    ["sg(015,2,1)", "sg(15,2,1)"],
    ["snv>sg(05,02,2)", "snv>sg(5,2,2)"],
    ["asls(1e05,0.01)", "asls(1e5,0.01)"],
    ["detrend(02)>snv", "detrend(2)>snv"],
    ["rnv(025)", "rnv(25)"],
    ["nw(05,003,1)", "nw(5,3,1)"],
    ["airpls(1e009)>emsc(02)>pareto", "airpls(1e9)>emsc(2)>pareto"],
    [`sg(${"0".repeat(80)}15,2,1)`, "sg(15,2,1)"],
    ["snv", "snv"],
    ["none", "none"],
  ];
  const spelt = spellings.filter(([typed, canonical]) => A.canonicalPreprocess(typed) !== canonical || JSON.stringify(A.preprocessSteps(typed)) !== JSON.stringify(A.preprocessSteps(canonical)));
  check(`grammar: ${spellings.length} spellings become their canonical token with the same steps`, spelt.length, 0);
  const tooLong = `sg(${"0".repeat(A.MAX_PREPROCESS_LENGTH)}15,2,1)`;
  check(`grammar: a token over ${A.MAX_PREPROCESS_LENGTH} characters is refused; the longest canonical token is far shorter`, !A.isPreprocessToken(tooLong) && A.canonicalPreprocess(tooLong) === null && Math.max(...chains.map((c) => A.preprocessToken(c).length)) < 60 ? 0 : 1, 0);
  check("grammar: non-strings are refused", [null, undefined, 5, {}, ["snv"]].filter((t) => A.isPreprocessToken(t)).length, 0);
  let threw = "accepted";
  try {
    A.preprocessSteps("snv>msc");
  } catch (error) {
    threw = String(error.message);
  }
  check("grammar: preprocessSteps refuses an invalid token by name", /Unknown preprocessing "snv>msc"/.test(threw) ? 0 : 1, 0);

  // The page's numbers against patworks.js for the same chain and model.
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const pipelineOf = (token, ranges, model, components) =>
    pw.pipeline(...A.preprocessCalls(token, ranges).map(({ fn, options }) => (options ? pw[fn](options) : pw[fn]())), model === "pcr" ? pw.pcr({ components, scale: false }) : pw.pls({ components, scale: false }));
  const pageSettings = { first: 0, last: 926, cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: "auto", pcaComponents: 6 };
  const cases = [
    ["msc", "pls"],
    ["msc", "pcr"],
    ["emsc(2)>autoscale", "pls"],
    ["asls(1e5,0.01)>snv>sg(15,2,1)", "pcr"],
    ["airpls(1e5)>msc>nw(5,3,1)>pareto", "pls"],
    ["arpls(1e6)>rnv(25)>sg(11,3,0)>autoscale", "pcr"],
    ["detrend(2)>emsc(1)>sg(21,4,2)", "pls"],
    ["rubberband>snv>pareto", "pcr"],
  ];
  for (const [token, model] of cases) {
    const page = A.analyze(wasm, study, { ...pageSettings, preprocess: token, model });
    const lv = page.pls.numComponents;
    const template = pipelineOf(token, null, model, page.pls.maxComponents);
    const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
    const atLv = await pw.crossValidate(pipelineOf(token, null, model, lv), cal, { method: "venetian", folds: 5 });
    const fitted = await pipelineOf(token, null, model, lv).fit(cal);
    const predicted = (await fitted.predict(test)).values;
    const evaluation = await pw.evaluate(test, await fitted.predict(test));
    check(
      `${model.toUpperCase()} ${token}: RMSECV curve, ${lv}-component CV and test predictions, RMSEP, coefficients`,
      Math.max(
        maxAbs(page.cv.rmsecv, cv.rmsecv),
        maxAbs(page.cv.rmsec, cv.rmsec),
        maxAbs(page.cv.outOfFold[lv - 1], atLv.predictions.values),
        maxAbs(page.pls.predicted[lv - 1], predicted),
        Math.abs(page.pls.rmsep[lv - 1] - evaluation.rmse),
        maxAbs(page.pls.coef, fitted.coef),
        Math.abs(page.pls.intercept - fitted.intercept),
        cv.bestComponents === page.cv.best ? 0 : 1,
      ),
      1e-9,
    );
    fitted.dispose();
  }
  // Curated: excluded rows and variables (RangeSelector before the scaling).
  {
    const token = "snv>sg(15,2,1)>autoscale";
    const first = nearestIndex(study.axis, 1100);
    const last = nearestIndex(study.axis, 1800) + 1;
    const windowAxis = Array.from(study.axis.slice(first, last));
    const ranges = A.keptRanges(Float64Array.from(windowAxis), [[1300, 1400]]);
    const excluded = [3, 17];
    for (const model of ["pls", "pcr"]) {
      const page = A.analyze(wasm, study, { ...pageSettings, first, last, preprocess: token, model, ranges, excluded });
      const lv = page.pls.numComponents;
      const windowed = beer.window(1100, 1800);
      const calAll = windowed.role("calibration");
      const outIds = excluded.map((i) => calAll.ids[i]);
      const curated = calAll.select(calAll.ids.filter((id) => !outIds.includes(id)));
      const cv = await pw.crossValidate(pipelineOf(token, ranges, model, page.pls.maxComponents), curated, { method: "venetian", folds: 5 });
      const fitted = await pipelineOf(token, ranges, model, lv).fit(curated);
      const outPredicted = (await fitted.predict(calAll.select(outIds))).values;
      check(
        `${model.toUpperCase()} ${token}, 1100-1800 nm without 1300-1400 nm and C4, C18: curve and excluded predictions`,
        Math.max(maxAbs(page.cv.rmsecv, cv.rmsecv), maxAbs(excluded.map((i) => page.pls.excludedPredicted[lv - 1][i]), outPredicted), maxAbs(page.pls.predicted[lv - 1], (await fitted.predict(windowed.role("test"))).values)),
        1e-9,
      );
      fitted.dispose();
    }
  }
  // Fitted steps are refitted inside every training fold, as patworks.js
  // does: the page's curve differs from one that fits MSC once on all rows.
  {
    const page = A.analyze(wasm, study, { ...pageSettings, preprocess: "msc", model: "pcr" });
    const once = wasm.Preprocessor.fit(JSON.stringify([{ step: "MSC" }]), study.cal.X.data, 40, 926, study.axis);
    const leaky = wasm.crossValidateModel("[]", "pcr", once.transformed, study.cal.y, 40, 926, study.axis, wasm.makeFoldIds(40, "venetian", 5, 1, 0), 10, true, false);
    once.free();
    const gap = maxAbs(page.cv.rmsecv, leaky.rmsecv);
    leaky.free();
    check("MSC is refitted per fold (the page's curve is not that of MSC fitted once; difference > 1e-6)", gap > 1e-6 ? 0 : 1, 0);
  }
  // Autoscaling: the StandardScaler step the page uses and PLS's own Scale
  // (n - 1) differ only by one factor for all variables, which PLS and PCR
  // predictions do not see.
  {
    const scaler = await pw.crossValidate(pw.pipeline(pw.snv(), pw.standardScale(), pw.pls({ components: 10, scale: false })), cal, { method: "venetian", folds: 5 });
    const scaled = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 10, scale: true })), cal, { method: "venetian", folds: 5 });
    check("autoscale: a StandardScaler step equals pls({ scale: true }) (RMSECV curve)", maxAbs(scaler.rmsecv, scaled.rmsecv), 1e-9);
  }
  // PCR stops its curve at the numerical rank of a training fold.
  {
    const page = A.analyze(wasm, study, { ...pageSettings, first: 0, last: 10, preprocess: "msc", model: "pcr" });
    const limited = page.pls.rankLimit !== null && page.pls.maxComponents === page.pls.rankLimit && page.cv.rmsecv.length === page.pls.rankLimit;
    let refused = "";
    try {
      await pw.crossValidate(pw.pipeline(pw.msc(), pw.pcr({ components: page.pls.rankLimit + 1 })), beer.window(study.axis[0], study.axis[9]).role("calibration"), { method: "venetian", folds: 5 });
    } catch (error) {
      refused = error.code;
    }
    check(`PCR on a 10-variable window after MSC: the curve stops at the rank (${page.pls.rankLimit}), which patworks.js refuses to exceed`, limited && refused === "COMPONENTS_UNAVAILABLE" ? 0 : 1, 0);
  }
  // The outlier panel of a PCR (and of a scaled PLS) is fitted.diagnostics()
  // of the same pipeline: T², Q and DModX of the calibration and test rows,
  // and the limits.
  for (const [token, model] of [["msc>autoscale", "pcr"], ["airpls(1e5)>snv>sg(15,2,1)", "pcr"], ["emsc(2)>pareto", "pls"]]) {
    const page = A.analyze(wasm, study, { ...pageSettings, numComponents: 5, preprocess: token, model });
    const fitted = await pipelineOf(token, null, model, 5).fit(cal);
    const calDiag = await fitted.diagnostics();
    const testDiag = await fitted.diagnostics(test);
    const rel = (a, b) => Math.abs(a - b) / Math.max(1e-300, Math.abs(b));
    const o = page.outliers;
    check(
      `${model.toUpperCase()} ${token}, 5 components: the outlier panel equals fitted.diagnostics() (relative)`,
      Math.max(
        ...calDiag.rows.flatMap((r, i) => [rel(o.t2[i], r.t2), rel(o.q[i], r.q), rel(o.dmodx[i], r.dmodx)]),
        ...testDiag.rows.flatMap((r, i) => [rel(o.t2Test[i], r.t2), rel(o.qTest[i], r.q), rel(o.dmodxTest[i], r.dmodx)]),
        rel(o.limits.t2, calDiag.limits.t2),
        rel(o.limits.q, calDiag.limits.q),
        rel(o.limits.dmodx, calDiag.limits.dmodx),
        calDiag.rows.length === 40 && testDiag.rows.length === 20 ? 0 : 1,
      ),
      1e-9,
    );
    fitted.dispose();
  }
  // The default is PLS, and unknown models are refused.
  const plain = A.analyze(wasm, study, { ...pageSettings, numComponents: 4, preprocess: "snv" });
  const named = A.analyze(wasm, study, { ...pageSettings, numComponents: 4, preprocess: "snv", model: "pls" });
  check("model: left out, the model is PLS (bit-identical), RMSECV 1.1864142820, RMSEP 0.7921665930", JSON.stringify([...plain.cv.rmsecv, ...plain.pls.rmsep]) === JSON.stringify([...named.cv.rmsecv, ...named.pls.rmsep]) && plain.cv.rmsecv[3].toFixed(10) === "1.1864142820" && plain.pls.rmsep[3].toFixed(10) === "0.7921665930" ? 0 : 1, 0);
  let unknown = "accepted";
  try {
    A.analyze(wasm, study, { ...pageSettings, preprocess: "snv", model: "mlr" });
  } catch (error) {
    unknown = String(error.message);
  }
  check("model: an unknown model is refused", /Unknown model "mlr"/.test(unknown) ? 0 : 1, 0);
  const pcrPage = A.analyze(wasm, study, { ...pageSettings, preprocess: "snv", model: "pcr" });
  check("model: PCR has no VIP; its explained y variance sums to its calibration R²", pcrPage.pls.vip === null ? Math.abs(pcrPage.pls.explainedY.reduce((t, v) => t + v, 0) - wasm.regressionMetrics(pcrPage.y, pcrPage.pls.fitted[9])[1]) : 1, 1e-12);
}
// The preprocessing card's later steps (analysis.js): the spike filters
// (Hampel, moving median), the linear baseline, band, peak, vector and range
// normalisation, the Whittaker smoother (fixed lambda, or chosen by GCV or CV
// per spectrum or on the calibration rows) and the moving mean. Every
// token of the first card means what it meant (checked above: steps, words,
// first-grammar flag); the new tokens round-trip, are bounded and
// canonical, the axis-dependent ones are checked against the window, and the
// page's numbers equal patworks.js crossValidate and fitted pipelines.
{
  console.log("\npage preprocessing, later steps (spikes, linear baseline, normalisations, Whittaker, moving mean)");
  const A = await import("../web/analysis.js");
  const C = A.PREPROCESS_CHOICES;
  const odds = ([low, high]) => Array.from({ length: (high - low) / 2 + 1 }, (_, k) => low + 2 * k);
  const later = {
    spikes: [null, ...odds(C.spikeWindow).flatMap((window) => [...C.hampelThresholds.map((threshold) => ({ method: "hampel", window, threshold })), { method: "median", window }])],
    baseline: [null, { method: "linear" }, { method: "detrend", order: 2 }, { method: "asls", lambda: 5, p: 0.01 }, { method: "rubberband" }],
    scatter: [
      null,
      { method: "snv" },
      { method: "emsc", order: 2 },
      { method: "band", start: 1100, end: 1300 },
      { method: "band", start: -999999.9999, end: 999999.9999 },
      { method: "band", start: 1234.5678, end: 1500.25 },
      { method: "peak", point: 1200 },
      { method: "peak", point: -0.0001 },
      ...C.vectorNorms.map((norm) => ({ method: "vector", norm })),
      { method: "range", to: "minmax" },
      { method: "range", to: "max" },
    ],
    filter: [
      null,
      { method: "sg", window: 15, order: 2, derivative: 1 },
      ...C.whittakerExponents.map((lambda) => ({ method: "whittaker", lambda })),
      ...["gcv", "cv"].flatMap((lambda) => ["spectrum", "calibration"].map((scope) => ({ method: "whittaker", lambda, scope }))),
      ...odds(C.meanWindow).map((window) => ({ method: "mean", window })),
    ],
    scaling: [null, { method: "autoscale" }, { method: "pareto" }],
  };
  const isLater = (chain) => Boolean(chain.spikes) || chain.baseline?.method === "linear" || ["band", "peak", "vector", "range"].includes(chain.scatter?.method) || ["whittaker", "mean"].includes(chain.filter?.method);
  const chains = [];
  for (const slot of Object.keys(later)) for (const value of later[slot]) chains.push({ spikes: null, baseline: null, scatter: { method: "snv" }, filter: null, scaling: null, [slot]: value });
  let seed = 20261218;
  const pick = (list) => list[(seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % list.length];
  for (let k = 0; k < 2000; k++) chains.push({ spikes: pick(later.spikes), baseline: pick(later.baseline), scatter: pick(later.scatter), filter: pick(later.filter), scaling: pick(later.scaling) });
  const tripBad = chains.filter((chain) => {
    const token = A.preprocessToken(chain);
    return (
      !A.isPreprocessToken(token) ||
      A.canonicalPreprocess(token) !== token ||
      JSON.stringify(A.parsePreprocess(token)) !== JSON.stringify(chain) ||
      A.isFirstCardToken(token) === isLater(chain) ||
      (isLater(chain) && A.isFirstGrammarToken(token)) ||
      token.length >= A.MAX_PREPROCESS_LENGTH
    );
  });
  check(`later steps: ${chains.length} chains round-trip, canonical, under ${A.MAX_PREPROCESS_LENGTH} characters; beyond the first card exactly when they use a later step`, tripBad.length, 0);
  if (tripBad.length) console.log("      differ:", tripBad.slice(0, 3).map((c) => A.preprocessToken(c)));
  // The longest canonical token of every slot at its longest.
  const longest = "hampel(21,6)>asls(1e9,0.002)>band(-999999.9999,-999999.9998)>whittaker(gcv,cal)>autoscale";
  check(`later steps: the longest canonical token (${longest.length} characters) is accepted and under the bound`, A.canonicalPreprocess(longest) === longest && longest.length < A.MAX_PREPROCESS_LENGTH ? 0 : 1, 0);
  const resolveBad = chains.slice(0, 500).filter((chain) => {
    try {
      wasm.resolveSteps(JSON.stringify(A.preprocessSteps(A.preprocessToken(chain))));
      return false;
    } catch {
      return true;
    }
  });
  check("later steps: the engine accepts every chain's steps (500 chains)", resolveBad.length, 0);
  const invalid = [
    "hampel", "hampel()", "hampel(7)", "hampel(8,3)", "hampel(1,3)", "hampel(23,3)", "hampel(7,1)", "hampel(7,7)", "hampel(7,2.5)", "hampel(7,3,0)",
    "median", "median(4)", "median(1)", "median(23)", "median(5,3)", "hampel(7,3)>median(5)", "snv>hampel(7,3)", "linear>median(5)",
    "linear()", "linear(1)", "linear>detrend(2)",
    "band", "band()", "band(1100)", "band(1300,1100)", "band(1100,1100)", "band(1e3,1300)", "band(1100,1300,area)", "band(+1100,1300)", "band(1100.,1300)", "band(.5,1300)",
    "band(1100.12345,1300)", "band(1000000,1000001)", "band(-1000000,0)", "band(1100, 1300)", "band(--1,2)", "band(1-1,2)", "band(NaN,1)", "band(Infinity,1)",
    "peak", "peak()", "peak(1e3)", "peak(1200,1300)", "peak(1200.00001)", "peak(1000000)", "peak(-1000000)",
    "vector", "vector()", "vector(0)", "vector(3)", "vector(2.0)", "range", "range()", "range(min)", "range(01)", "range(MAX)",
    "snv>band(1100,1300)", "band(1100,1300)>peak(1200)", "vector(2)>snv",
    "whittaker", "whittaker()", "whittaker(1e9)", "whittaker(1e-1)", "whittaker(1000)", "whittaker(GCV)", "whittaker(gcv,calibration)", "whittaker(gcv,spectrum)", "whittaker(cal)", "whittaker(1e3,cal)", "whittaker(gcv,cal,1)",
    "sg(15,2,1)>whittaker(1e3)", "whittaker(1e3)>mean(5)", "mean", "mean()", "mean(4)", "mean(1)", "mean(53)", "mean(5,1)",
    "autoscale>hampel(7,3)", "whittaker(1e3)>snv",
  ];
  const accepted = invalid.filter((t) => A.isPreprocessToken(t) || A.parsePreprocess(t) !== null || A.canonicalPreprocess(t) !== null);
  check(`later steps: ${invalid.length} invalid tokens are refused`, accepted.length, 0);
  if (accepted.length) console.log("      accepted:", accepted);
  const spellings = [
    ["hampel(07,03)>snv", "hampel(7,3)>snv"],
    ["median(005)", "median(5)"],
    ["band(1100.50,01300)", "band(1100.5,1300)"],
    ["band(-0,1.0000)", "band(0,1)"],
    ["peak(1200.0)", "peak(1200)"],
    ["peak(-0.0)", "peak(0)"],
    ["vector(02)", "vector(2)"],
    ["whittaker(1e03)", "whittaker(1e3)"],
    ["mean(07)>autoscale", "mean(7)>autoscale"],
    ["median(03)>linear>peak(0400.2500)>whittaker(gcv,cal)>pareto", "median(3)>linear>peak(400.25)>whittaker(gcv,cal)>pareto"],
  ];
  const spelt = spellings.filter(([typed, canonical]) => A.canonicalPreprocess(typed) !== canonical || JSON.stringify(A.preprocessSteps(typed)) !== JSON.stringify(A.preprocessSteps(canonical)));
  check(`later steps: ${spellings.length} spellings become their canonical token with the same steps`, spelt.length, 0);
  if (spelt.length) console.log("      differ:", spelt);
  // The engine steps of each later step, as patworks.js names them.
  const engineSteps = [
    ["hampel(9,4)", [{ step: "HampelFilter", Window: 9, Threshold: 4 }]],
    ["median(5)", [{ step: "MedianFilter", Window: 5 }]],
    ["linear", [{ step: "LinearBaseline" }]],
    ["band(1100,1300)", [{ step: "BandNormalizer", Start: 1100, End: 1300 }]],
    ["peak(1200)", [{ step: "PeakNormalizer", Point: 1200 }]],
    ["vector(1)", [{ step: "VectorNormalizer", LNorm: 1 }]],
    ["range(max)", [{ step: "RangeNormalizer", UseMin: false }]],
    ["whittaker(1e3)", [{ step: "WhittakerFilter", Lambda: 1000 }]],
    ["whittaker(cv,cal)", [{ step: "WhittakerFilter", Lambda: "cv", LambdaScope: "calibration" }]],
    ["mean(7)", [{ step: "MeanFilter", Window: 7 }]],
  ];
  check("later steps: each token gives its engine step", engineSteps.filter(([t, steps]) => JSON.stringify(A.preprocessSteps(t)) !== JSON.stringify(steps)).length, 0);
  // Whittaker with a lambda chosen on the calibration rows is a fitted step
  // (refitted in every training fold); every other later step is row-wise
  // (applied once to all rows, as the engine's own cross-validation does).
  const flags = Array.from(wasm.rowwiseSteps(JSON.stringify(A.preprocessSteps("hampel(7,3)>linear>band(1100,1300)>whittaker(gcv,cal)>autoscale"))));
  const flags2 = Array.from(wasm.rowwiseSteps(JSON.stringify(["median(5)", "peak(1200)", "vector(2)", "range(minmax)", "whittaker(gcv)", "whittaker(cv)", "whittaker(1e3)", "mean(5)", "whittaker(cv,cal)"].flatMap((t) => A.preprocessSteps(t)))));
  check("later steps: row-wise flags (Whittaker λ on the calibration rows and the scaler are fitted, the rest row-wise)", JSON.stringify([flags, flags2]) === JSON.stringify([[1, 1, 1, 0, 0], [1, 1, 1, 1, 1, 1, 1, 1, 0]]) ? 0 : 1, 0);

  // Band and peak positions against the window.
  const fullAxis = Float64Array.from(study.axis);
  const w1100 = Float64Array.from(study.axis.slice(nearestIndex(study.axis, 1100), nearestIndex(study.axis, 1800) + 1));
  const problems = [
    ["band(1100,1300)", fullAxis, null],
    ["band(400,2250)", fullAxis, null],
    ["band(1000,1300)", w1100, /^The normalisation band 1000–1300 nm reaches outside the window \(1100–1800 nm\)/],
    ["band(1700,1900)", w1100, /reaches outside the window \(1100–1800 nm\): choose a band inside the window, or widen the window\.$/],
    ["band(1101,1101.5)", w1100, /^The normalisation band 1101–1101\.5 nm holds no variable of the window \(1100–1800 nm\): widen the band\.$/],
    ["peak(1200)", w1100, null],
    ["peak(1801)", w1100, /^The peak normalisation point, 1801 nm, lies outside the window \(1100–1800 nm\)/],
    ["peak(380)", fullAxis, /lies outside the window \(400–2250 nm\)/],
    ["snv", w1100, null],
    ["hampel(7,3)>linear", w1100, null],
  ];
  const problemBad = problems.filter(([t, axis, want]) => {
    const got = A.preprocessAxisProblem(t, axis, "nm");
    return want ? !want.test(got ?? "") : got !== null;
  });
  check(`later steps: ${problems.length} band and peak positions checked against the window (refused with the reason)`, problemBad.length, 0);
  if (problemBad.length) console.log("      differ:", problemBad.map(([t]) => t));
  let refused = "";
  try {
    A.analyze(wasm, study, { first: nearestIndex(study.axis, 1100), last: nearestIndex(study.axis, 1800) + 1, preprocess: "band(1000,1300)", cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: "auto", pcaComponents: 6 });
  } catch (error) {
    refused = String(error.message);
  }
  check("later steps: analyze refuses a band outside its window with that reason", /^The normalisation band 1000–1300 reaches outside the window \(1100–1800\)/.test(refused) ? 0 : 1, 0);
  // An axis with more than four decimals (beer's + 0.00004 nm): the card
  // writes a band start rounded down, its end rounded up and a point to the
  // nearest, so the window's edge values are accepted (one unit of the
  // fourth decimal beyond is allowed, no more), and the band holds exactly
  // the variables meant: the same output as the exact axis values.
  {
    const fine = Float64Array.from(study.axis, (v) => v + 0.00004);
    const edges = [
      ["band(400,2250.0001)", null],
      ["band(1232,1418.0001)", null],
      ["peak(400)", null],
      ["peak(2250)", null],
      ["band(399.9999,500)", /reaches outside/],
      ["band(399.9998,500)", /reaches outside/],
      ["band(400,2250.0002)", /reaches outside/],
      ["peak(399.9998)", /lies outside/],
    ];
    const edgeBad = edges.filter(([t, want]) => {
      const got = A.preprocessAxisProblem(t, fine, "nm");
      return want ? !want.test(got ?? "") : got !== null;
    });
    const fineStudy = { ...study, axis: fine };
    let runs = "ok";
    try {
      A.analyze(wasm, fineStudy, { first: 0, last: 926, preprocess: "band(400,2250.0001)", cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: 4, pcaComponents: 6 });
    } catch (error) {
      runs = String(error.message);
    }
    const out = (steps) => {
      const pre = wasm.Preprocessor.fit(JSON.stringify(steps), study.cal.X.data, 40, 926, fine);
      const values = Array.from(pre.transformed);
      pre.free();
      return values;
    };
    const exact = out([{ step: "BandNormalizer", Start: fine[416], End: fine[509] }]);
    const written = out(A.preprocessSteps("band(1232,1418.0001)"));
    const pointExact = out([{ step: "PeakNormalizer", Point: fine[463] }]);
    const pointWritten = out(A.preprocessSteps("peak(1326)"));
    check(
      `later steps: a 5-decimal axis: ${edges.length} edge positions, the window's edges fit, and written positions select the same variables as the exact axis values`,
      edgeBad.length + (runs === "ok" ? 0 : 1) + maxAbs(written, exact) + maxAbs(pointWritten, pointExact),
      0,
    );
    if (edgeBad.length || runs !== "ok") console.log("      differ:", edgeBad.map(([t]) => t), runs);
  }

  // Axes finer than positions can be written (steps 0.0001 and 0.00005):
  // every token the page accepts selects exactly the variables it claims
  // (positionSelection, the engine's rule), and on such an axis whose values
  // have more than four decimals every band and peak is refused (a written
  // position could name a neighbour). On an axis whose values have four
  // decimals the tokens are exact and accepted.
  {
    const p = 60;
    let r = 7;
    const rnd = () => ((r = (Math.imul(r, 1103515245) + 12345) >>> 0) / 2 ** 32);
    const X = Float64Array.from({ length: 4 * p }, () => 1 + rnd());
    const run = (steps, axis) => {
      try {
        const pre = wasm.Preprocessor.fit(JSON.stringify(steps), X, 4, p, axis);
        const out = Float64Array.from(pre.transformed);
        pre.free();
        return out;
      } catch (error) {
        return String(error?.message ?? error);
      }
    };
    const four = (v) => Number(v.toFixed(4));
    let accepted = 0;
    let wrong = 0;
    let refusedFine = 0;
    let acceptedFine = 0;
    let exactAccepted = 0;
    for (const step of [0.0001, 0.00005]) {
      for (const [base, exact] of [[1000.1234, true], [1000.12344, false], [-3.2198, true], [-3.21987, false]]) {
        for (const dir of [1, -1]) {
          const axis = Float64Array.from({ length: p }, (_, k) => (exact ? four(base + dir * k * step) : base + dir * k * step));
          const sorted = Array.from(axis).sort((a, b) => a - b);
          const tokens = [];
          for (const [a, b] of [[0, p - 1], [0, 5], [10, 11], [20, 40], [p - 2, p - 1]]) {
            tokens.push(`band(${four(sorted[a])},${four(sorted[b])})`, `band(${Math.floor(sorted[a] * 1e4) / 1e4},${Math.ceil(sorted[b] * 1e4) / 1e4})`);
          }
          for (const k of [0, 7, 31, p - 1]) tokens.push(`peak(${four(sorted[k])})`, `peak(${four(sorted[k] + step / 3)})`);
          for (const token of tokens.filter((t) => A.isPreprocessToken(t))) {
            const problem = A.preprocessAxisProblem(token, axis);
            if (problem) {
              if (!exact) refusedFine++;
              continue;
            }
            accepted++;
            if (!exact) acceptedFine++;
            else exactAccepted++;
            const chosen = A.positionSelection(token, axis);
            const out = run(A.preprocessSteps(token), axis);
            if (typeof out === "string") {
              wrong++;
              continue;
            }
            let worst = 0;
            for (let i = 0; i < 4; i++) {
              const factor = chosen.reduce((t, j) => t + X[i * p + j], 0) / chosen.length;
              for (let j = 0; j < p; j++) worst = Math.max(worst, Math.abs(out[i * p + j] - X[i * p + j] / factor));
            }
            if (worst > 1e-12) wrong++;
          }
        }
      }
    }
    check(
      `later steps: steps 0.0001 and 0.00005: ${accepted} accepted tokens select exactly what they claim; ${refusedFine} on axes of more than four decimals all refused`,
      wrong + acceptedFine + (exactAccepted > 0 ? 0 : 1),
      0,
    );
    const fineProblem = A.preprocessAxisProblem("peak(1000.1234)", Float64Array.from({ length: p }, (_, k) => 1000.12344 + k * 0.00005), "ppm");
    check("later steps: such an axis is refused with the reason (finer than four decimals; the script cell takes indices)", /^This axis is finer than band and peak positions can be written \(four decimals; its step is 0\.00005 ppm\): use the script cell/.test(fineProblem ?? "") ? 0 : 1, 0);
    // positionSelection is the engine's rule on beer's axis too.
    const beerSel = ["band(1100,1300)", "band(1101,1299)", "peak(1201)", "peak(1199)"].filter((token) => {
      const chosen = A.positionSelection(token, study.axis);
      const out = (() => {
        const pre = wasm.Preprocessor.fit(JSON.stringify(A.preprocessSteps(token)), study.cal.X.data, 40, 926, study.axis);
        const t = Float64Array.from(pre.transformed);
        pre.free();
        return t;
      })();
      const factor = chosen.reduce((t, j) => t + study.cal.X.data[j], 0) / chosen.length;
      return Math.abs(out[0] - study.cal.X.data[0] / factor) > 1e-12;
    });
    check("later steps: positionSelection is the engine's selection on beer (band ends between axis values, peak ties)", beerSel.length, 0);
  }

  // The page's numbers against patworks.js, for each later step and some chains.
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const pipelineOf = (token, ranges, model, components) =>
    pw.pipeline(...A.preprocessCalls(token, ranges).map(({ fn, options }) => (options ? pw[fn](options) : pw[fn]())), model === "pcr" ? pw.pcr({ components, scale: false }) : pw.pls({ components, scale: false }));
  const pageSettings = { first: 0, last: 926, cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: "auto", pcaComponents: 6 };
  const cases = [
    ["hampel(7,3)>snv", "pls"],
    ["median(5)>msc>sg(15,2,1)", "pcr"],
    ["linear>snv", "pls"],
    ["band(1100,1300)", "pls"],
    ["peak(1200)>sg(11,2,1)", "pcr"],
    ["vector(2)>autoscale", "pls"],
    ["vector(1)", "pcr"],
    ["range(minmax)>pareto", "pls"],
    ["range(max)", "pcr"],
    ["snv>whittaker(1e3)", "pls"],
    ["snv>whittaker(gcv)", "pcr"],
    ["msc>whittaker(cv,cal)", "pls"],
    ["snv>whittaker(gcv,cal)>autoscale", "pcr"],
    ["detrend(1)>snv>mean(7)", "pls"],
    ["hampel(9,4)>asls(1e6,0.01)>emsc(2)>whittaker(gcv,cal)>autoscale", "pls"],
    ["median(3)>linear>band(1150,1250)>whittaker(cv)>pareto", "pcr"],
  ];
  for (const [token, model] of cases) {
    const page = A.analyze(wasm, study, { ...pageSettings, preprocess: token, model });
    const lv = page.pls.numComponents;
    const cv = await pw.crossValidate(pipelineOf(token, null, model, page.pls.maxComponents), cal, { method: "venetian", folds: 5 });
    const atLv = await pw.crossValidate(pipelineOf(token, null, model, lv), cal, { method: "venetian", folds: 5 });
    const fitted = await pipelineOf(token, null, model, lv).fit(cal);
    const predicted = (await fitted.predict(test)).values;
    const evaluation = await pw.evaluate(test, await fitted.predict(test));
    check(
      `${model.toUpperCase()} ${token}: CV curve, ${lv}-component CV and test predictions, RMSEP, coefficients`,
      Math.max(
        maxAbs(page.cv.rmsecv, cv.rmsecv),
        maxAbs(page.cv.rmsec, cv.rmsec),
        maxAbs(page.cv.outOfFold[lv - 1], atLv.predictions.values),
        maxAbs(page.pls.predicted[lv - 1], predicted),
        Math.abs(page.pls.rmsep[lv - 1] - evaluation.rmse),
        maxAbs(page.pls.coef, fitted.coef),
        Math.abs(page.pls.intercept - fitted.intercept),
        cv.bestComponents === page.cv.best ? 0 : 1,
      ),
      1e-9,
    );
    fitted.dispose();
  }
  // In a window, with excluded rows and variables: the band and the peak are
  // axis values of the window; the excluded variables go after them.
  for (const [token, model] of [["hampel(7,3)>band(1200,1290)>whittaker(gcv,cal)>autoscale", "pls"], ["linear>peak(1250)>mean(9)", "pcr"]]) {
    const first = nearestIndex(study.axis, 1100);
    const last = nearestIndex(study.axis, 1800) + 1;
    const ranges = A.keptRanges(Float64Array.from(study.axis.slice(first, last)), [[1300, 1400]]);
    const excluded = [3, 17];
    const page = A.analyze(wasm, study, { ...pageSettings, first, last, preprocess: token, model, ranges, excluded });
    const lv = page.pls.numComponents;
    const windowed = beer.window(1100, 1800);
    const calAll = windowed.role("calibration");
    const outIds = excluded.map((i) => calAll.ids[i]);
    const curated = calAll.select(calAll.ids.filter((id) => !outIds.includes(id)));
    const cv = await pw.crossValidate(pipelineOf(token, ranges, model, page.pls.maxComponents), curated, { method: "venetian", folds: 5 });
    const fitted = await pipelineOf(token, ranges, model, lv).fit(curated);
    const outPredicted = (await fitted.predict(calAll.select(outIds))).values;
    check(
      `${model.toUpperCase()} ${token}, 1100-1800 nm without 1300-1400 nm and C4, C18`,
      Math.max(maxAbs(page.cv.rmsecv, cv.rmsecv), maxAbs(excluded.map((i) => page.pls.excludedPredicted[lv - 1][i]), outPredicted), maxAbs(page.pls.predicted[lv - 1], (await fitted.predict(windowed.role("test"))).values)),
      1e-9,
    );
    fitted.dispose();
  }
  // A Whittaker lambda chosen on the calibration rows is chosen again in
  // every training fold. On beer every fold happens to choose the same
  // lambda, so the rows of the first fold (venetian: rows 0, 5, 10, ...) get
  // added noise: the training sets with them choose another lambda than the one
  // without them. The page's curve is then the engine's own per-fold
  // cross-validation of the whole chain (as pw.crossValidate calls it), and
  // differs from the curve of a smoother whose lambda was chosen once on all
  // rows (which would have seen the held-out rows).
  {
    const X = Float64Array.from(study.cal.X.data);
    for (let i = 0; i < 40; i += 5) for (let j = 0; j < 926; j++) X[i * 926 + j] += 0.2 * ((Math.sin(j * 12.9898 + i * 78.233) * 43758.5453) % 1);
    const noisy = { ...study, cal: { ...study.cal, X: { ...study.cal.X, data: X } } };
    const folds = wasm.makeFoldIds(40, "venetian", 5, 1, 0);
    const gaps = ["whittaker(gcv,cal)", "snv>whittaker(cv,cal)"].map((token) => {
      const page = A.analyze(wasm, noisy, { ...pageSettings, preprocess: token, model: "pls" });
      const engine = wasm.crossValidateModel(JSON.stringify(A.preprocessSteps(token)), "pls", X, study.cal.y, 40, 926, study.axis, folds, 10, true, false);
      const once = wasm.Preprocessor.fit(JSON.stringify(A.preprocessSteps(token)), X, 40, 926, study.axis);
      const leaky = wasm.crossValidateModel("[]", "pls", once.transformed, study.cal.y, 40, 926, study.axis, folds, 10, true, false);
      once.free();
      const out = [maxAbs(page.cv.rmsecv, engine.rmsecv), maxAbs(page.cv.rmsecv, leaky.rmsecv)];
      engine.free();
      leaky.free();
      return out;
    });
    check("Whittaker λ on the calibration rows: the page's curve is the engine's per-fold CV of the chain", Math.max(...gaps.map((g) => g[0])), 0);
    check("... and differs from λ chosen once on all rows (> 1e-3 with noisy rows in one fold)", gaps.every((g) => g[1] > 1e-3) ? 0 : 1, 0);
  }
  // The outlier panel of a later chain is fitted.diagnostics() of the same pipeline.
  for (const [token, model] of [["median(5)>vector(2)>whittaker(gcv,cal)>autoscale", "pcr"], ["linear>range(minmax)>mean(5)", "pls"]]) {
    const page = A.analyze(wasm, study, { ...pageSettings, numComponents: 5, preprocess: token, model });
    const fitted = await pipelineOf(token, null, model, 5).fit(cal);
    const calDiag = await fitted.diagnostics();
    const testDiag = await fitted.diagnostics(test);
    const rel = (a, b) => Math.abs(a - b) / Math.max(1e-300, Math.abs(b));
    const o = page.outliers;
    check(
      `${model.toUpperCase()} ${token}, 5 components: outlier panel = fitted.diagnostics()`,
      Math.max(
        ...calDiag.rows.flatMap((r, i) => [rel(o.t2[i], r.t2), rel(o.q[i], r.q), rel(o.dmodx[i], r.dmodx)]),
        ...testDiag.rows.flatMap((r, i) => [rel(o.t2Test[i], r.t2), rel(o.qTest[i], r.q), rel(o.dmodxTest[i], r.dmodx)]),
        rel(o.limits.t2, calDiag.limits.t2),
        rel(o.limits.q, calDiag.limits.q),
      ),
      1e-9,
    );
    fitted.dispose();
  }
}
console.log("");

// ------------------------------------------------------------ the page's PLS-DA (analysis.js, model "plsda")
console.log("The page's PLS-DA (analysis.js) against pw.crossValidate and plsda() pipelines");
{
  const A = await import("../web/analysis.js");
  // The class grammar.
  const grammar = [
    ["column", "column"], ["cut:10.6,11.5", "cut:10.6,11.5"], ["cut:10.60,011.5", "cut:10.6,11.5"], ["cut:1e1", "cut:10"], ["cut:-1,0,1,2", "cut:-1,0,1,2"],
    ["cut:", null], ["cut:2,1", null], ["cut:1,1", null], ["cut:1,2,3,4,5", null], ["cut:a", null], ["cut:1,,2", null], ["Column", null], ["cut:Infinity", null], ["cut:1e400", null], [null, null], [`cut:${"1".repeat(120)}`, null],
  ];
  check("classes grammar: canonical spellings and refusals", grammar.filter(([token, want]) => A.canonicalClasses(token) !== want).length, 0);
  check(
    "classes: threshold names and the rule (a cut point goes to the class above)",
    [
      JSON.stringify(A.thresholdNames([1])) === '["low","high"]',
      JSON.stringify(A.thresholdNames([1, 2, 3, 4])) === '["very low","low","medium","high","very high"]',
      A.thresholdClass([10.6, 11.5], 10.6) === "medium" && A.thresholdClass([10.6, 11.5], 10.59) === "low" && A.thresholdClass([10.6, 11.5], 11.5) === "high",
      A.thresholdClass([1], NaN) === null,
    ].filter((ok) => !ok).length,
    0,
  );
  const named = (cuts) => (row) => A.thresholdNames(cuts)[cuts.filter((cut) => row.reference >= cut).length];
  const pipe = (token, ranges, components) => pw.pipeline(...A.preprocessCalls(token, ranges).map(({ fn, options }) => (options ? pw[fn](options) : pw[fn]())), pw.plsda({ components, scale: false, algorithm: 1 }));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const base = { cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: "auto", pcaComponents: 6 };
  // [label, from, to, token, cuts, excluded rows, excluded variables, cv, numComponents]
  const cases = [
    ["SNV, 1100-1328 nm, beer low/medium/high (the README recipe)", 1100, 1328, "snv", [10.6, 11.5], [], null, base.cv, "auto"],
    ["MSC, SG 2nd derivative, autoscaled, full range, two cuts", 400, 2250, "msc>sg(21,2,2)>autoscale", [10.6, 11.5], [], null, base.cv, "auto"],
    ["EMSC(2), Pareto, 400-1328 nm, one cut, contiguous blocks, 3 LV", 400, 1328, "emsc(2)>pareto", [11], [], null, { method: "contiguous", folds: 4, blockSize: 1, seed: 0 }, 3],
    ["AsLS, SNV, SG 1st deriv., three cuts, C4 and C18 and 1300-1400 nm excluded", 1100, 1800, "asls(1e5,0.01)>snv>sg(15,2,1)", [9, 11, 13], [3, 17], [[1300, 1400]], { method: "kfold", folds: 5, blockSize: 1, seed: 11 }, "auto"],
    // Every out-of-fold class the same with some counts: the MCC is undefined (NaN, as PATworks and pw.evaluate say).
    ["autoscaled, 1900-2198 nm, one cut at 15 (MCC undefined for some counts)", 1900, 2198, "autoscale", [15], [], null, base.cv, "auto"],
  ];
  for (const [label, from, to, token, cuts, excluded, outRanges, cv, numComponents] of cases) {
    const first = nearestIndex(study.axis, from);
    const last = nearestIndex(study.axis, to) + 1;
    const ranges = outRanges ? A.keptRanges(Float64Array.from(study.axis.slice(first, last)), outRanges) : null;
    const classes = `cut:${cuts.join(",")}`;
    const page = A.analyze(wasm, study, { ...base, first, last, preprocess: token, model: "plsda", classes, ranges, excluded, cv, numComponents }, extra);
    const k = page.pls.numComponents;
    const max = page.pls.maxComponents;
    const data = pw.datasets.withClasses(beer.window(from, to), named(cuts));
    const calAll = data.role("calibration");
    const outIds = excluded.map((i) => calAll.ids[i]);
    const calData = calAll.select(calAll.ids.filter((id) => !outIds.includes(id)));
    const testData = data.role("test");
    const split = cv.method === "kfold" ? { method: "kfold", folds: cv.folds, seed: cv.seed } : { method: cv.method, folds: cv.folds, blockSize: 1 };
    const api = await pw.crossValidate(pipe(token, ranges, max), calData, split);
    const included = (labels) => labels.filter((_, i) => !excluded.includes(i));
    const curves = ["accuracy", "balancedAccuracy", "mcc"].every((m) => same(Array.from(api.curve[m]), Array.from(page.cv[m])));
    const oof = page.classes.calibration.every((labels, a) => same(included(labels), api.outOfFold[a]));
    const fitted = await pipe(token, ranges, k).fit(calData);
    const evaluation = await pw.evaluate(testData, await fitted.predict(testData));
    const outLabels = outIds.length ? (await fitted.predict(calAll.select(outIds))).labels : [];
    // Every count's test classes against a model of that many components (the page reads them off one model's class path).
    let paths = 0;
    for (let a = 1; a <= max; a++) {
      const f = await pipe(token, ranges, a).fit(calData);
      if (!same((await f.predict(testData)).labels, page.classes.test[a - 1])) paths++;
      f.dispose();
    }
    const order = (score) => evaluation.classes.map((t) => evaluation.classes.map((p) => score.confusion[score.classes.indexOf(t)]?.[score.classes.indexOf(p)] ?? 0));
    const problems = [
      curves, oof, api.bestComponents === page.cv.best, numComponents !== "auto" || k === api.bestComponents,
      same(page.classes.test[k - 1], evaluation.rows.map((r) => r.predicted)),
      page.classes.testCurve.accuracy[k - 1] === evaluation.accuracy,
      page.classes.testCurve.balancedAccuracy[k - 1] === evaluation.balancedAccuracy,
      Object.is(page.classes.testCurve.mcc[k - 1], evaluation.mcc),
      same(order(page.classes.testScore), evaluation.confusion),
      same(page.classes.testScore.report.perClass.map((r) => [r.class, r.support, r.tp, r.fp]).sort(), evaluation.report.perClass.map((r) => [r.class, r.support, r.tp, r.fp]).sort()),
      page.classes.testScore.report.accuracy === evaluation.report.accuracy,
      same(excluded.map((i) => page.classes.calibration[k - 1][i]), outLabels),
      paths === 0,
    ].filter((ok) => !ok).length;
    check(`PLS-DA ${label}: ${k} LV (best ${page.cv.best} of ${max}); curves, every out-of-fold, test and excluded class, test metrics, confusion matrix and report identical`, problems, 0);
    // Scores of the model with every component equal those of a plsda() fit with as many.
    const full = await pipe(token, ranges, max).fit(calData);
    const pageScores = Float64Array.from({ length: calData.rows * max }, (_, j) => page.classes.scores.cal[included(Array.from({ length: page.n }, (_, i) => i))[Math.floor(j / max)] * max + (j % max)]);
    check(`PLS-DA ${label}: scores and centroids of the model with ${max} LV`, Math.max(maxAbs(pageScores, full.scores), maxAbs(page.classes.centroids, full.centroids)), 0);
    full.dispose();
    fitted.dispose();
  }
  // The undefined MCC is NaN on the page and in pw.crossValidate's curve alike.
  {
    const first = nearestIndex(study.axis, 1900);
    const last = nearestIndex(study.axis, 2198) + 1;
    const page = A.analyze(wasm, study, { ...base, first, last, preprocess: "autoscale", model: "plsda", classes: "cut:15" }, extra);
    const data = pw.datasets.withClasses(beer.window(1900, 2198), named([15]));
    const api = await pw.crossValidate(pipe("autoscale", null, page.pls.maxComponents), data.role("calibration"), { method: "venetian", folds: 5 });
    const nanAt = (values) => Array.from(values, (v, a) => (Number.isNaN(v) ? a : -1)).filter((a) => a >= 0).join();
    check(
      "PLS-DA undefined MCC: NaN on the page and in crossValidate's curve, at the same counts",
      nanAt(page.cv.mcc) !== "" && nanAt(page.cv.mcc) === nanAt(api.curve.mcc) ? 0 : 1,
      0,
    );
  }
  // A class that only test rows have changes neither the calibration classes' order nor any calibration number.
  {
    const names = (y) => (y < 10.6 ? "1" : y < 11.5 ? "2" : "10");
    const csv = (zebra) => {
      const labelled = pw.datasets.withClasses(beer, (row) => (zebra && row.id === "T3" ? "zebra" : names(row.reference)), { name: "class" });
      // Labels that look like numbers, with no response: the class column must be named ({ classes }).
      return A.studyFromDataset(pw.datasets.fromCSV(pw.datasets.toCSV(new pw.Dataset({ ...labelled, y: new Float64Array(labelled.rows).fill(NaN), responseName: "", responseUnit: "" })), { classes: "class" }));
    };
    const settings = { ...base, first: 0, last: 926, preprocess: "snv", model: "plsda", classes: "column" };
    const plain = A.analyze(wasm, csv(false), settings, extra);
    const zebra = A.analyze(wasm, csv(true), settings, extra);
    check(
      "PLS-DA class order (natural: 1, 2, 10) and calibration numbers do not depend on a class only test rows have (labels stay text)",
      [same(plain.classes.order, zebra.classes.order), same(plain.classes.order, ["1", "2", "10"]), same(plain.classes.calibration, zebra.classes.calibration), same(plain.classes.cvScore, zebra.classes.cvScore), zebra.classes.testScore.classes.includes("zebra")].filter((ok) => !ok).length,
      0,
    );
  }
  // The README recipe's numbers (docs/SCRIPT_RECIPES.md): with at most 6 LV, test accuracy 0.700, balanced accuracy 0.667, MCC 0.599.
  {
    const first = nearestIndex(study.axis, 1100);
    const last = nearestIndex(study.axis, 1328) + 1;
    const page = A.analyze(wasm, study, { ...base, maxComponents: 6, first, last, preprocess: "snv", model: "plsda", classes: "cut:10.6,11.5" }, extra);
    const k = page.pls.numComponents;
    const m = page.classes.testCurve;
    check("PLS-DA, the SNV beer recipe: test accuracy 0.700, balanced 0.667, MCC 0.599", [m.accuracy[k - 1].toFixed(3), m.balancedAccuracy[k - 1].toFixed(3), m.mcc[k - 1].toFixed(3)].join() === "0.700,0.667,0.599" ? 0 : 1, 0);
  }
  // A class column read from CSV (class labels alone, no numeric response).
  {
    const labelled = pw.datasets.withClasses(beer, named([10.6, 11.5]), { name: "class" });
    const text = pw.datasets.toCSV(new pw.Dataset({ ...labelled, y: new Float64Array(labelled.rows).fill(NaN), responseName: "", responseUnit: "" }));
    const read = pw.datasets.fromCSV(text);
    const viaCsv = A.studyFromDataset(read);
    const page = A.analyze(wasm, viaCsv, { ...base, first: 0, last: 926, preprocess: "snv", model: "plsda", classes: "column" }, extra);
    const thresholds = A.analyze(wasm, study, { ...base, first: 0, last: 926, preprocess: "snv", model: "plsda", classes: "cut:10.6,11.5" }, extra);
    check(
      "PLS-DA from a CSV class column (no response) equals the same classes made by thresholds",
      [read.className === "class", Number.isNaN(read.y[0]), same(page.classes.calibration, thresholds.classes.calibration), same(page.classes.test, thresholds.classes.test), page.cv.best === thresholds.cv.best].filter((ok) => !ok).length,
      0,
    );
    let refused = "";
    try {
      A.analyze(wasm, study, { ...base, first: 0, last: 926, preprocess: "snv", model: "plsda", classes: "cut:1" }, extra);
    } catch (error) {
      refused = error.message;
    }
    check("PLS-DA refuses classes the calibration rows do not split (one class)", /at least two classes/.test(refused) ? 0 : 1, 0);
    let noExtra = "";
    try {
      A.analyze(wasm, study, { ...base, first: 0, last: 926, preprocess: "snv", model: "plsda", classes: "cut:11" });
    } catch (error) {
      noExtra = error.message;
    }
    check("PLS-DA without the extras module says so", /extras module/.test(noExtra) ? 0 : 1, 0);
  }
}
console.log("");

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("WebAssembly module agrees with the Python reference on every check.");
