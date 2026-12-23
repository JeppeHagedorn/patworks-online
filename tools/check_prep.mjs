#!/usr/bin/env node
// The wave-8 preprocessing completions through the public API
// (web/patworks.js) on the built WebAssembly modules:
//
// 1. every PATworks case of crates/patworks-core/tests/fixtures/prep_patworks.json
//    (tools/extract_prep_fixtures.py: the values and identifiers PATworks'
//    MATLAB tests assert, with the tests' own tolerances): inverseTransform
//    of the scalers, scaleFactors, dilutionFactors, fiberCenters; GroupCenter
//    in a cross-validated pipeline (fold-local group means), imputedCrossValidate
//    against manual fold fits, the refusal to cross-validate a VIPSelector of
//    a fitted PLS; VIPSelector and SRSelector as pipeline steps;
// 2. the independent NumPy reference prep_reference.json
//    (tools/make_prep_reference.py) on beer spectra: factors and inverse
//    transforms to 1e-12 max(1, |value|); the RMSECV of GroupCenter +
//    PLS and FittedImputer + PLS and the test predictions of the fitted
//    pipelines to 1e-9 relative; the selectors' scores (1e-9 relative),
//    kept variables (exact) and predictions (1e-9 relative);
// 3. the API's contract: crossValidate equals manual fold fits, errors and
//    their identifiers, groups at predict, recipes, disposal; with
//    FittedImputer first, transform / score / predictionDiagnostics of NaN
//    rows equal hand imputation with the fitted statistics (1e-12), and the
//    finite-only diagnostics still refuse NaN, as in PATworks.
//
//   node tools/check_prep.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const patworks = JSON.parse(readFileSync(fixtures + "prep_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(fixtures + "prep_reference.json", "utf8"));
const beerJson = JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"));
const beer = pw.datasets.fromJSON(beerJson);
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v);
const flat = (value) => (Array.isArray(value) ? value.flat(Infinity).map(num) : [num(value)]);
const shape = (m) => [m.length, Array.isArray(m[0]) ? m[0].length : 1];
/** Largest |a - e| when every one is within tol(e), else Infinity (NaN must match NaN). */
const worst = (actual, expected, tol) => {
  const a = Array.from(actual);
  if (a.length !== expected.length) return Infinity;
  let w = 0;
  for (let k = 0; k < expected.length; k++) {
    const e = expected[k];
    if (Number.isNaN(e)) {
      if (!Number.isNaN(a[k])) return Infinity;
      continue;
    }
    const d = Math.abs(a[k] - e);
    if (!(d <= tol(e))) return Infinity;
    w = Math.max(w, d);
  }
  return w;
};
const absolute = (t) => () => t;
const scaled = (t) => (e) => t * Math.max(1, Math.abs(e));
const relative = (t) => (e) => t * Math.abs(e);
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
const hasId = (error, id) => error?.details?.id === id || error?.message?.includes(`(${id})`);
const shown = (error) => (error ? `${error.code}: ${error.message}` : "no error");
/** A dataset of a fixture matrix (null = NaN), axis 0..cols-1. */
const datasetOf = (matrix, prefix, { y, groups, axis } = {}) => {
  const [rows, cols] = shape(matrix);
  return new pw.Dataset({
    name: prefix,
    axis: Float64Array.from(axis ?? Array.from({ length: cols }, (_, j) => j)),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(flat(matrix)),
    y: Float64Array.from(y ?? new Array(rows).fill(0)),
    ids: Array.from({ length: rows }, (_, i) => `${prefix}${i + 1}`),
    roles: Array(rows).fill("calibration"),
    sourceRows: Array.from({ length: rows }, (_, i) => i),
    groups: groups ?? null,
  });
};
const stepOf = ({ step, ...options }) => pw.step(step, options);
const t0 = performance.now();

// ------------------------------------------------------------ 1. PATworks
console.log(`PATworks ${patworks.patworksCommit.slice(0, 7)}: ${patworks.steps.length} step, ${patworks.pipelines.length} pipeline, ${patworks.selectors.length} selector cases\n`);
console.log("  inverse transforms and factors:");
for (const c of patworks.steps) {
  const run = await outcome(async () => {
    const fitted = await pw.fitSteps([stepOf(c.step)], datasetOf(c.X, "F"));
    try {
      const query = c.query ? datasetOf(c.query, "Q") : null;
      if (c.kind === "factors") {
        const out = await fitted[c.method](query);
        return Array.isArray(out) ? out.flatMap((r) => Array.from(r)) : Array.from(out);
      }
      const Y = c.Y ? datasetOf(c.Y, "Y") : await fitted.transform(query);
      const options = {};
      if (c.factors?.from) {
        const value = await fitted[c.factors.from](query);
        options[c.factors.from === "scaleFactors" ? "rowFactors" : c.factors.from === "dilutionFactors" ? "factors" : "centers"] = value;
      } else if (c.factors?.given) {
        options.centers = c.factors.given;
      }
      return Array.from((await fitted.inverseTransform(Y, options)).X);
    } finally {
      fitted.dispose();
    }
  });
  const d = run.error ? Infinity : worst(run.value, flat(c.expected), absolute(c.absTol));
  check(`${c.name} (max |diff| ${run.error ? "-" : d.toExponential(1)}, AbsTol ${c.absTol})`, Number.isFinite(d), shown(run.error));
}

console.log("  pipelines:");
for (const c of patworks.pipelines) {
  const data = datasetOf(c.X, "R", { y: c.y, groups: c.groups });
  if (c.error) {
    const model = await pw.pipeline(pw.pls({ components: c.selectorOf.components })).fit(data);
    const sel = c.selectorOf.selector === "VIPSelector" ? pw.vipSelector(model) : pw.srSelector(model);
    const r = await outcome(() => pw.crossValidate(pw.pipeline(sel, pw.pls({ components: c.components })), data, c.split));
    check(`${c.name}: ${c.error}`, hasId(r.error, c.error), shown(r.error));
    // fitting a pipeline with the selector is allowed (only validation refuses it); one LV, as it keeps few variables
    const fitOk = await outcome(() => pw.pipeline(sel, pw.pls({ components: 1 })).fit(data));
    check(`${c.name}: the pipeline itself fits`, !fitOk.error, shown(fitOk.error));
    model.dispose();
    continue;
  }
  const steps = c.steps.map(stepOf);
  const template = pw.pipeline(...steps, pw.pls({ components: c.components }));
  // The split options only: c.split.foldIds is the design they must give (foldIds and split options together are refused, AmbiguousSplits).
  const { foldIds: _wanted, ...split } = c.split;
  const run = await outcome(() => (c.imputed ? pw.imputedCrossValidate(template, data, split) : pw.crossValidate(template, data, split)));
  if (run.error) {
    check(c.name, false, shown(run.error));
    continue;
  }
  const cv = run.value;
  check(`${c.name}: fold ids`, JSON.stringify(cv.foldIds) === JSON.stringify(c.split.foldIds), JSON.stringify(cv.foldIds));
  // The pipeline fitted on each fold's training rows (PATworks' FittedModels{k}), and its predictions.
  const manual = new Float64Array(data.rows);
  const foldFits = [];
  for (let k = 0; k < cv.numFolds; k++) {
    const train = [];
    const held = [];
    cv.foldIds.forEach((f, i) => (f === k ? held : train).push(i));
    const fold = await (c.imputed ? pw.pipeline(pw.fittedImputerStep(), ...template.steps) : template).fit(data.take(train));
    const p = await fold.predict(data.take(held));
    held.forEach((i, j) => (manual[i] = p.values[j]));
    foldFits.push(fold);
  }
  if (c.assert.finitePredictions) check(`${c.name}: out-of-fold predictions finite`, cv.predictions.values.every(Number.isFinite));
  for (const g of c.assert.groupMeans ?? []) {
    const s = foldFits[g.fold].prepSteps[0];
    const d = worst(s.groupMeans.flatMap((r) => Array.from(r)), flat(g.means), absolute(c.absTol));
    check(`${c.name}: fold ${g.fold + 1} group means (${s.groupNames.join(", ")})`, JSON.stringify(s.groupNames) === JSON.stringify(g.groupNames) && Number.isFinite(d), JSON.stringify(s));
  }
  if (c.assert.manualPredictions) {
    const d = worst(cv.predictions.values, Array.from(manual), absolute(c.assert.manualAbsTol));
    check(`${c.name}: out-of-fold predictions = manual fold fits (max |diff| ${d.toExponential(1)}, AbsTol ${c.assert.manualAbsTol})`, Number.isFinite(d));
  }
  if (c.assert.imputerStatistics) {
    const s = foldFits[c.assert.imputerStatistics.fold].prepSteps[0];
    const d = worst(s.statistics, c.assert.imputerStatistics.values, absolute(c.assert.imputerStatistics.absTol));
    check(`${c.name}: fold 1 imputer statistics = training means (omitnan)`, Number.isFinite(d), Array.from(s.statistics).join(", "));
  }
  foldFits.forEach((f) => f.dispose());
}

console.log("  selectors:");
for (const c of patworks.selectors) {
  const data = datasetOf(c.X, "S", { y: c.y });
  const model = await pw.pipeline(pw.pls({ components: c.components })).fit(data);
  const sel = c.selector === "VIPSelector" ? pw.vipSelector(model) : pw.srSelector(model);
  const fitted = await pw.pipeline(sel, pw.pls({ components: c.components })).fit(data);
  const scores = fitted.prepSteps[0].scores;
  const d = worst(scores, c.scores, (e) => c.absTol + 2e-15 * Math.abs(e));
  check(`${c.name}: FeatureScores (max |diff| ${d.toExponential(1)}, AbsTol 1e-12, RelTol 2e-15)`, Number.isFinite(d), Array.from(scores).join(", "));
  const kept = fitted.selectors[0].columns;
  check(`${c.name}: support [true false]`, JSON.stringify(kept) === JSON.stringify(c.support.flatMap((s, j) => (s ? [j] : []))), JSON.stringify(kept));
  check(`${c.name}: kept columns of the pipeline`, JSON.stringify(fitted.keptColumns) === "[0]");
  fitted.dispose();
  model.dispose();
}

// ------------------------------------------------------------ 2. NumPy reference
console.log(`\nNumPy ${reference.numpy}: ${reference.inverse.length} inverse, ${reference.crossValidation.length} cross-validation, ${reference.selectors.length} selector cases\n`);
const window = (rowsOf, from, to) => rowsOf.map((r) => r.slice(from, to));
const refCal = datasetOf(window(beerJson.calibration.X, 300, 360), "C", { axis: beerJson.axis.slice(300, 360) });
const refTest = datasetOf(window(beerJson.test.X.slice(0, 5), 300, 360), "T", { axis: beerJson.axis.slice(300, 360) });
const refY = new pw.Dataset({ ...refTest, X: Float64Array.from(refTest.X, (v) => 0.01 * v + 0.5) });
console.log("  inverse transforms and factors (1e-12 max(1, |value|)):");
for (const c of reference.inverse) {
  const run = await outcome(async () => {
    const fitted = await pw.fitSteps([stepOf(c.step)], refCal);
    try {
      const options = {};
      let factors = null;
      if (c.method) {
        factors = await fitted[c.method](refTest);
        if (!(c.method === "scaleFactors" && c.step.Dimension !== "samples")) {
          options[c.method === "scaleFactors" ? "rowFactors" : c.method === "dilutionFactors" ? "factors" : "centers"] = factors;
        }
      }
      return { factors, X: (await fitted.inverseTransform(refY, options)).X };
    } finally {
      fitted.dispose();
    }
  });
  if (run.error) {
    check(c.name, false, shown(run.error));
    continue;
  }
  if (c.method) {
    const f = Array.isArray(run.value.factors) ? run.value.factors.flatMap((r) => Array.from(r)) : Array.from(run.value.factors);
    const d = worst(f, flat(c.factors), scaled(1e-12));
    check(`${c.name}: ${c.method} (max ${d.toExponential(1)})`, Number.isFinite(d));
  }
  const d = worst(run.value.X, flat(c.expected), scaled(1e-12));
  check(`${c.name}: inverseTransform (max ${d.toExponential(1)})`, Number.isFinite(d));
}

// Lots in an order of first appearance that is not sorted, and another in the test rows (make_prep_reference.py).
const { lots, testLots } = reference.data;
const gap = (dataset, every) => new pw.Dataset({ ...dataset, X: Float64Array.from(dataset.X, (v, k) => (k % every === 0 ? NaN : v)) });
console.log("  cross-validation and predictions (1e-9 relative):");
for (const c of reference.crossValidation) {
  const data = c.groups ? new pw.Dataset({ ...cal, groups: lots }) : gap(cal, 97);
  const newRows = c.groups ? new pw.Dataset({ ...test, groups: testLots }) : gap(test, 89);
  const steps = c.steps.map(stepOf);
  const started = performance.now();
  const cv = await outcome(() => pw.crossValidate(pw.pipeline(...steps, pw.pls({ components: 5 })), data, { method: "venetian", folds: 5 }));
  const ms = performance.now() - started;
  const d = cv.error ? Infinity : worst(cv.value.rmsecv, c.rmsecv, relative(1e-9));
  check(`${c.name}: RMSECV 1-5 LV (max ${d.toExponential(1)}; ${ms.toFixed(0)} ms)`, Number.isFinite(d), shown(cv.error));
  const fitted = await pw.pipeline(...steps, pw.pls({ components: 3 })).fit(data);
  const p = await outcome(() => fitted.predict(newRows));
  const dp = p.error ? Infinity : worst(p.value.values, c.testPredictions3, relative(1e-9));
  check(`${c.name}: test predictions of the 3-LV pipeline (max ${dp.toExponential(1)})`, Number.isFinite(dp), shown(p.error));
  // crossValidate = the pipeline fitted on each fold's training rows (folds of row i: i mod 5)
  const manual = new Float64Array(data.rows);
  const cv3 = await pw.crossValidate(pw.pipeline(...steps, pw.pls({ components: 3 })), data, { method: "venetian", folds: 5 });
  for (let k = 0; k < 5; k++) {
    const train = [];
    const held = [];
    cv3.foldIds.forEach((f, i) => (f === k ? held : train).push(i));
    const fold = await pw.pipeline(...steps, pw.pls({ components: 3 })).fit(data.take(train));
    (await fold.predict(data.take(held))).values.forEach((v, j) => (manual[held[j]] = v));
    fold.dispose();
  }
  const dm = worst(cv3.predictions.values, Array.from(manual), scaled(1e-12));
  check(`${c.name}: crossValidate = manual fold fits (max ${dm.toExponential(1)}, 1e-12 max(1, |value|))`, Number.isFinite(dm));
  fitted.dispose();
}

console.log("  selectors (scores 1e-9 relative, kept exact, predictions 1e-9 relative):");
const pls3 = await pw.pipeline(pw.pls({ components: 3 })).fit(cal);
for (const c of reference.selectors) {
  const sel = c.name === "VIPSelector" ? pw.vipSelector(pls3, { threshold: c.threshold }) : pw.srSelector(pls3, { threshold: c.threshold });
  const fitted = await pw.pipeline(sel, pw.pls({ components: c.components })).fit(cal);
  const ds = worst(fitted.prepSteps[0].scores, flat(c.scores), relative(1e-9));
  check(`${c.name}: scores (max ${ds.toExponential(1)})`, Number.isFinite(ds));
  check(`${c.name}: ${c.kept.length} kept variables (closest score ${c.thresholdMargin.toExponential(1)} from the threshold)`, JSON.stringify(fitted.keptColumns) === JSON.stringify(c.kept), `${fitted.keptColumns.length} kept`);
  const p = await fitted.predict(test);
  const dp = worst(p.values, c.testPredictions, relative(1e-9));
  check(`${c.name}: test predictions (max ${dp.toExponential(1)})`, Number.isFinite(dp));
  const fromMethod = c.name === "VIPSelector" ? await pls3.vip({ threshold: c.threshold }) : await pls3.selectivityRatio({ threshold: c.threshold });
  check(`${c.name}: the same selection as fitted.${c.name === "VIPSelector" ? "vip" : "selectivityRatio"}()`, JSON.stringify(fromMethod.selected.columns) === JSON.stringify(fitted.keptColumns));
  fitted.dispose();
}

// ------------------------------------------------------------ 3. contract
console.log("\nAPI contract:");
const expectError = async (what, run, code, id) => {
  const r = await outcome(run);
  check(what, r.error?.code === code && (!id || hasId(r.error, id)), shown(r.error));
};
const tiny = datasetOf([[1, 2, 3], [2, 4, 7], [3, 5, 9], [4, 9, 4]], "K");
const pqnFit = await pw.fitSteps([pw.pqn()], tiny);
await expectError("PQN inverseTransform without factors", () => pqnFit.inverseTransform(tiny), "INVALID_OPTION", "MATLAB:minrhs");
await expectError("PQN inverseTransform with 3 factors for 4 rows", () => pqnFit.inverseTransform(tiny, { factors: [1, 2, 3] }), "SHAPE_MISMATCH", "MATLAB:incorrectNumel");
await expectError("PQN inverseTransform with a zero factor", () => pqnFit.inverseTransform(tiny, { factors: [1, 2, 0, 1] }), "INVALID_OPTION", "MATLAB:expectedPositive");
await expectError("PQN inverseTransform with centers", () => pqnFit.inverseTransform(tiny, { centers: [[1]] }), "INVALID_OPTION", "MATLAB:TooManyInputs");
await expectError("scaleFactors of a PQN", () => pqnFit.scaleFactors(tiny), "UNSUPPORTED_MODEL", "MATLAB:noSuchMethodOrField");
pqnFit.dispose();
await expectError("inverseTransform after dispose", () => pqnFit.inverseTransform(tiny, { factors: [1, 1, 1, 1] }), "STALE_HANDLE");
const poisson = await pw.fitSteps([pw.poissonScale()], tiny);
await expectError("PoissonScaler (variables) with rowFactors", () => poisson.inverseTransform(tiny, { rowFactors: [1, 1, 1, 1] }), "INVALID_OPTION", "patworks:preprocessing:UnexpectedRowFactors");
const poissonRows = await pw.fitSteps([pw.poissonScale({ dimension: "samples" })], tiny);
await expectError("PoissonScaler (samples) without rowFactors", () => poissonRows.inverseTransform(tiny), "SHAPE_MISMATCH", "MATLAB:expectedColumn");
const fm = await pw.fitSteps([pw.featureModeScale()], tiny);
await expectError("FeatureModeScaler (mean centre) without centers", () => fm.inverseTransform(tiny), "SHAPE_MISMATCH", "MATLAB:incorrectSize");
await expectError("FeatureModeScaler centers of the wrong size", () => fm.inverseTransform(tiny, { centers: [[1, 2], [1, 2], [1, 2], [1, 2]] }), "SHAPE_MISMATCH", "MATLAB:incorrectSize");
// An empty list is MATLAB's default ([]), so absent (PoissonScaler.m:76, FeatureModeScaler.m:90).
const sameAs = async (what, run, expected) => {
  const r = await outcome(run);
  check(what, !r.error && JSON.stringify(Array.from(r.value.X)) === JSON.stringify(Array.from((await expected()).X)), shown(r.error));
};
await sameAs("PoissonScaler (variables) with rowFactors [] = without", () => poisson.inverseTransform(tiny, { rowFactors: [] }), () => poisson.inverseTransform(tiny));
await expectError("FeatureModeScaler (mean centre) with centers []", () => fm.inverseTransform(tiny, { centers: [] }), "SHAPE_MISMATCH", "MATLAB:incorrectSize");
const fmNone = await pw.fitSteps([pw.featureModeScale({ center: "none" })], tiny);
await sameAs("FeatureModeScaler (no centre) with centers [] = without", () => fmNone.inverseTransform(tiny, { centers: [] }), () => fmNone.inverseTransform(tiny));
fmNone.dispose();
const mm = await pw.fitSteps([pw.minMaxScale()], tiny);
await expectError("MinMaxScaler inverseTransform with factors", () => mm.inverseTransform(tiny, { factors: [1, 1, 1, 1] }), "INVALID_OPTION", "MATLAB:TooManyInputs");
await expectError("inverseTransform of data on another axis", () => mm.inverseTransform(datasetOf([[1, 2]], "W")), "AXIS_MISMATCH");
const two = await pw.fitSteps([pw.meanCenter(), pw.minMaxScale()], tiny);
await expectError("inverseTransform of fitted steps of two steps", () => two.inverseTransform(tiny), "UNSUPPORTED_MODEL", "MATLAB:noSuchMethodOrField");
const snvFit = await pw.fitSteps([pw.snv()], tiny);
await expectError("inverseTransform of SNV (PATworks has none)", () => snvFit.inverseTransform(tiny), "UNSUPPORTED_MODEL");
for (const f of [poisson, poissonRows, fm, mm, two, snvFit]) f.dispose();

const grouped = new pw.Dataset({ ...cal, groups: lots });
const gc = await pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 3 })).fit(grouped);
await expectError("GroupCenter (within) predict of an unseen group", () => gc.predict(new pw.Dataset({ ...test, groups: test.ids.map(() => "lot9") })), "INVALID_STEP", "patworks:preprocessing:UnseenGroup");
await expectError("GroupCenter (within) predict without groups", () => gc.predict(test), "INVALID_STEP", "patworks:preprocessing:MissingGroupLabels");
await expectError("GroupCenter fit without groups", () => pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 3 })).fit(cal), "INVALID_STEP", "patworks:preprocessing:MissingGroupLabels");
const unseen = await pw.pipeline(pw.groupCenterStep({ unseenGroup: "centroid" }), pw.pls({ components: 3 })).fit(grouped);
const centroidRun = await pw.pipeline(pw.groupCenterStep({ mode: "centroid" }), pw.pls({ components: 3 })).fit(grouped);
const pu = await unseen.predict(new pw.Dataset({ ...test, groups: test.ids.map(() => "lot9") }));
const { centroid } = unseen.prepSteps[0];
const byCentroid = test.ids.map((_, i) => unseen.coef.reduce((t, b, j) => t + b * (test.X[i * test.cols + j] - centroid[j]), unseen.intercept));
check("GroupCenter unseenGroup centroid: an unseen group is centred by the centroid", worst(pu.values, byCentroid, scaled(1e-10)) < Infinity);
const pc = await centroidRun.predict(test);
check("GroupCenter mode centroid predicts without groups", pc.values.every(Number.isFinite));
// a test group order unlike the fit's: codes follow the names, not the order
const shuffled = new pw.Dataset({ ...test, groups: testLots.slice().reverse() });
const ps = await gc.predict(shuffled);
const byRow = await Promise.all(test.ids.map((id, i) => gc.predict(new pw.Dataset({ ...test.take([i]), groups: [shuffled.groups[i]] }))));
check("GroupCenter predict codes the groups by name (row by row = all at once)", worst(ps.values, byRow.map((p) => p.values[0]), scaled(1e-12)) < Infinity);
check("GroupCenter prepSteps: sorted names and counts", JSON.stringify(gc.prepSteps[0].groupNames) === '["lotA","lotB","lotC"]' && JSON.stringify(gc.prepSteps[0].groupCounts) === "[13,14,13]", JSON.stringify(gc.prepSteps[0]).slice(0, 200));
const described = pw.pipeline(pw.step("GroupCenter", {}), pw.pls({ components: 3 })).describe();
check("describe() resolves GroupCenter's options", described[0].op === "GroupCenter" && described[0].Mode === "within" && described[0].PooledScale === false, JSON.stringify(described[0]));
for (const f of [gc, unseen, centroidRun]) f.dispose();

const gappy = gap(cal, 97);
await expectError("NaN spectra without FittedImputer", () => pw.pipeline(pw.pls({ components: 3 })).fit(gappy), "NON_FINITE");
await expectError("NaN spectra with FittedImputer not first", () => pw.pipeline(pw.snv(), pw.fittedImputerStep(), pw.pls({ components: 3 })).fit(gappy), "NON_FINITE");
const infinite = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X, (v, k) => (k === 5 ? Infinity : v)) });
await expectError("infinite spectra with FittedImputer", () => pw.pipeline(pw.fittedImputerStep(), pw.pls({ components: 3 })).fit(infinite), "NON_FINITE", "patworks:preprocessing:InvalidMissingData");
const imputerFit = await pw.fittedImputer().fit(gappy);
await expectError("imputedCrossValidate with a fitted imputer", () => pw.imputedCrossValidate(pw.pipeline(pw.pls({ components: 3 })), gappy, { imputer: imputerFit }), "INVALID_OPTION", "patworks:modelSelection:AlreadyFittedImputer");
await expectError("imputedCrossValidate with something else", () => pw.imputedCrossValidate(pw.pipeline(pw.pls({ components: 3 })), gappy, { imputer: pw.snv() }), "INVALID_OPTION", "patworks:modelSelection:InvalidImputer");
const icv = await pw.imputedCrossValidate(pw.pipeline(pw.pls({ components: 3 })), gappy, { method: "venetian", folds: 5, imputer: pw.fittedImputer({ strategy: "median" }) });
const pcv = await pw.crossValidate(pw.pipeline(pw.fittedImputerStep({ strategy: "median" }), pw.pls({ components: 3 })), gappy, { method: "venetian", folds: 5 });
check("imputedCrossValidate = crossValidate with the imputer first", icv.rmse === pcv.rmse && icv.imputer.strategy === "median", `${icv.rmse} ${pcv.rmse}`);
imputerFit.dispose();

// FittedImputer first: the fitted pipeline's transform, score and
// predictionDiagnostics take NaN spectra (PATworks Pipeline.transform,
// score and diagnostics: validateTransformInput accepts missing values
// when the first step does), the same as imputing with the fitted
// statistics by hand and calling the method on the pipeline without the
// imputer, fitted on the hand-imputed rows (1e-12 max(1, |value|): one
// float path, the imputer's fill values written in either way). The
// latentDiagnostics of gapped reference, test and validation cohorts does
// the same (PATworks since 432f9a3: its leadingImputer). The
// diagnostics functions whose PATworks code takes finite matrices only
// (sampleDiagnostics, StudentizedResiduals,
// regressionInfluence, modelContributions, plsInnerRelations,
// limitOfDetection) still refuse NaN, as does a pipeline without the
// imputer first; infinite spectra and missing references are refused.
console.log("  FittedImputer first: transform, score, predictionDiagnostics on NaN spectra:");
const gappyTest = gap(test, 89);
const fill = (dataset, statistics) => new pw.Dataset({ ...dataset, X: Float64Array.from(dataset.X, (v, k) => (Number.isNaN(v) ? statistics[k % dataset.cols] : v)) });
for (const [name, tail] of [
  ["pls()", () => [pw.pls({ components: 3 })]],
  ["pls() simpls", () => [pw.pls({ components: 3, algorithm: "simpls" })]],
  ["pcr()", () => [pw.pcr({ components: 3 })]],
  ["mlr()", () => [pw.selectRange({ start: 1100, end: 1140 }), pw.mlr()]],
]) {
  const imputed = await pw.pipeline(pw.fittedImputerStep(), ...tail()).fit(gappy);
  const { statistics } = imputed.prepSteps[0];
  const manual = await pw.pipeline(...tail()).fit(fill(gappy, statistics));
  const filledTest = fill(gappyTest, statistics);
  if (name !== "mlr()") {
    const a = await outcome(() => imputed.transform(gappyTest));
    const b = await manual.transform(filledTest);
    check(`${name}: transform of NaN rows = manual imputation`, !a.error && worst(a.value.scores, Array.from(b.scores), scaled(1e-12)) < Infinity, shown(a.error));
  }
  const s = await outcome(() => imputed.score(gappyTest));
  const sm = await manual.score(filledTest);
  check(`${name}: score of NaN rows = manual imputation`, !s.error && Math.abs(s.value - sm) <= 1e-12 * Math.max(1, Math.abs(sm)), s.error ? shown(s.error) : `${s.value} ${sm}`);
  const d = await outcome(() => imputed.predictionDiagnostics(gappyTest));
  const dm = await manual.predictionDiagnostics(filledTest);
  check(
    `${name}: predictionDiagnostics of NaN rows = manual imputation`,
    !d.error && worst(d.value.predictions, Array.from(dm.predictions), scaled(1e-12)) < Infinity && worst(Object.values(d.value.metrics), Object.values(dm.metrics), scaled(1e-12)) < Infinity,
    shown(d.error),
  );
  const p = await imputed.predict(gappyTest);
  check(`${name}: predictionDiagnostics predictions = predict()`, d.value && worst(d.value.predictions, Array.from(p.values), scaled(0)) < Infinity);
  const infiniteTest = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, k) => (k === 7 ? -Infinity : v)) });
  if (name !== "mlr()") await expectError(`${name}: transform of infinite spectra (FittedImputer first)`, () => imputed.transform(infiniteTest), "NON_FINITE", "patworks:preprocessing:InvalidMissingData");
  await expectError(`${name}: score of infinite spectra (FittedImputer first)`, () => imputed.score(infiniteTest), "NON_FINITE", "patworks:preprocessing:InvalidMissingData");
  const noReference = new pw.Dataset({ ...gappyTest, y: Float64Array.from(gappyTest.y, (v, i) => (i === 2 ? NaN : v)) });
  await expectError(`${name}: score with a missing reference (FittedImputer first)`, () => imputed.score(noReference), "NON_FINITE");
  await expectError(`${name}: predictionDiagnostics with a missing reference (FittedImputer first)`, () => imputed.predictionDiagnostics(noReference), "NON_FINITE");
  if (name !== "mlr()") await expectError(`${name}: transform of NaN rows without the imputer`, () => manual.transform(gappyTest), "NON_FINITE");
  await expectError(`${name}: score of NaN rows without the imputer`, () => manual.score(gappyTest), "NON_FINITE");
  await expectError(`${name}: predictionDiagnostics of NaN rows without the imputer`, () => manual.predictionDiagnostics(gappyTest), "NON_FINITE");
  if (name !== "mlr()") {
    const l = await outcome(() => imputed.latentDiagnostics(gappy, { test: gappyTest, validation: gappyTest }));
    const lm = await manual.latentDiagnostics(fill(gappy, statistics), { test: filledTest, validation: filledTest });
    const own = await imputed.latentDiagnostics();
    const paths = (d) => [d.qLimit, d.t2Limit, ...["calibration", "test", "validation"].flatMap((c) => ["q", "t2", "t2Increment", "scores"].flatMap((f) => d[c][f]))].flatMap((v) => Array.from(v));
    check(`${name}: latentDiagnostics of NaN cohorts = manual imputation`, !l.error && l.value.components.length === 3 && worst(paths(l.value), paths(lm), scaled(1e-12)) < Infinity, shown(l.error));
    check(`${name}: latentDiagnostics of the NaN calibration rows = its own calibration path`, !l.error && worst([l.value.qLimit, l.value.t2Limit, ...l.value.calibration.q].flatMap((v) => Array.from(v)), [own.qLimit, own.t2Limit, ...own.calibration.q].flatMap((v) => Array.from(v)), scaled(0)) < Infinity);
    await expectError(`${name}: latentDiagnostics of infinite test spectra (FittedImputer first)`, () => imputed.latentDiagnostics(undefined, { test: infiniteTest }), "NON_FINITE", "patworks:preprocessing:InvalidMissingData");
    await expectError(`${name}: latentDiagnostics of NaN rows without the imputer`, () => manual.latentDiagnostics(gappy), "NON_FINITE");
    await expectError(`${name}: latentDiagnostics of a NaN test cohort without the imputer`, () => manual.latentDiagnostics(undefined, { test: gappyTest }), "NON_FINITE");
    // PATworks: sampleDiagnostics (MissingValues),
    // StudentizedResiduals, regressionInfluence, modelContributions,
    // plsInnerRelations and limitOfDetection validate finite matrices.
    const refusals = [
      ["sampleDiagnostics", () => imputed.sampleDiagnostics(gappy)],
      ["regressionInfluence", () => imputed.regressionInfluence(gappy)],
      ["modelContributions", () => imputed.modelContributions(gappyTest)],
      ["limitOfDetection", () => pw.limitOfDetection(imputed, gappy)],
    ];
    if (name !== "pcr()") refusals.push(["studentizedResiduals", () => imputed.studentizedResiduals(gappy)], ["plsInnerRelations", () => imputed.plsInnerRelations(gappy)]);
    for (const [what, run] of refusals) await expectError(`${name}: ${what} refuses NaN spectra (as PATworks)`, run, "NON_FINITE");
  }
  imputed.dispose();
  manual.dispose();
}

// GroupCenter and FittedImputer before the other models: crossValidate is the
// pipeline refitted on every fold's training rows, with their groups and gaps.
const classes = new pw.Dataset({ ...grouped, classes: Array.from(cal.y, (v) => (v > 12 ? "hi" : "lo")) });
const gappyClasses = new pw.Dataset({ ...classes, X: gappy.X });
for (const [what, make, data] of [
  ["GroupCenter before plsda()", () => pw.pipeline(pw.groupCenterStep(), pw.plsda({ components: 2 })), classes],
  ["GroupCenter (centroid) before plsda()", () => pw.pipeline(pw.groupCenterStep({ mode: "centroid" }), pw.plsda({ components: 2 })), classes],
  ["GroupCenter (within) before knn()", () => pw.pipeline(pw.groupCenterStep(), pw.knn({ neighbors: 3 })), classes],
  ["GroupCenter (centroid) before knn()", () => pw.pipeline(pw.groupCenterStep({ mode: "centroid" }), pw.knn({ neighbors: 3 })), classes],
  ["GroupCenter (within, raw step) before knnRegression()", () => pw.pipeline(pw.step("GroupCenter", {}), pw.knnRegression({ neighbors: 3 })), grouped],
  ["GroupCenter (centroid) before knnRegression()", () => pw.pipeline(pw.groupCenterStep({ mode: "centroid" }), pw.knnRegression({ neighbors: 3 })), grouped],
  ["GroupCenter (within) before huberPls()", () => pw.pipeline(pw.groupCenterStep(), pw.huberPls({ components: 2 })), grouped],
  ["GroupCenter (centroid) before huberPls()", () => pw.pipeline(pw.groupCenterStep({ mode: "centroid" }), pw.huberPls({ components: 2 })), grouped],
  ["FittedImputer before simca()", () => pw.pipeline(pw.fittedImputerStep(), pw.simca({ components: 2 })), gappyClasses],
  ["FittedImputer before kernelPls()", () => pw.pipeline(pw.fittedImputerStep(), pw.kernelPls({ components: 2 })), gappyClasses],
  ["FittedImputer and GroupCenter before plsda()", () => pw.pipeline(pw.fittedImputerStep(), pw.groupCenterStep(), pw.plsda({ components: 2 })), gappyClasses],
]) {
  const r = await outcome(() => pw.crossValidate(make(), data, { method: "venetian", folds: 5 }));
  const answers = (q) => Array.from(q.values ?? q.labels);
  const hand = new Array(data.rows);
  if (!r.error) {
    for (let k = 0; k < 5; k++) {
      const [train, held] = [false, true].map((test) => Array.from({ length: data.rows }, (_, i) => i).filter((i) => (r.value.foldIds[i] === k) === test));
      const fitted = await make().fit(data.take(train));
      answers(await fitted.predict(data.take(held))).forEach((v, j) => (hand[held[j]] = v));
      fitted.dispose();
    }
  }
  check(`${what} cross-validates as the pipeline refitted by hand, bit for bit`, !r.error && answers(r.value.predictions).every((v, i) => Object.is(v, hand[i])), shown(r.error));
}
const icvClass = await pw.imputedCrossValidate(pw.pipeline(pw.plsda({ components: 2 })), gappyClasses, { method: "venetian", folds: 5 });
const pcvClass = await pw.crossValidate(pw.pipeline(pw.fittedImputerStep(), pw.plsda({ components: 2 })), gappyClasses, { method: "venetian", folds: 5 });
check("imputedCrossValidate of a classifier = crossValidate with the imputer first", icvClass.predictions.labels.join() === pcvClass.predictions.labels.join() && icvClass.score === pcvClass.score && icvClass.imputer.strategy === "mean");

// VIPSelector and SRSelector hold a PLS model fitted on all rows: every
// route that refits per fold or calibrates refuses them, as PATworks'
// validateEstimator.requireUnfitted (patworks:modelSelection:FittedTemplate).
const holding = (model) => pw.pipeline(pw.vipSelector(pls3), model);
for (const [what, run, code] of [
  ["crossValidate of a pls() pipeline", () => pw.crossValidate(holding(pw.pls({ components: 2 })), cal, { folds: 5 }), "CV_FAILED"],
  ["crossValidate of a knnRegression() pipeline", () => pw.crossValidate(holding(pw.knnRegression({ neighbors: 3 })), cal, { folds: 5 }), "CV_FAILED"],
  ["crossValidate of a huberPls() pipeline", () => pw.crossValidate(holding(pw.huberPls({ components: 2 })), cal, { folds: 5 }), "CV_FAILED"],
  ["crossValidate of a kernelPls() pipeline (SRSelector)", () => pw.crossValidate(pw.pipeline(pw.srSelector(pls3), pw.kernelPls({ components: 2 })), cal, { folds: 5 }), "CV_FAILED"],
  ["splitConformal()", () => pw.splitConformal(holding(pw.pls({ components: 2 }))), "FITTED_TEMPLATE"],
  ["predictionEnsemble()", () => pw.predictionEnsemble([holding(pw.pls({ components: 2 })), pw.pls({ components: 2 })], { cvWeighting: true }), "FITTED_TEMPLATE"],
]) {
  await expectError(`VIPSelector/SRSelector refused in ${what}`, run, code, "patworks:modelSelection:FittedTemplate");
}
const grid = await pw.gridSearch((s) => (s.vip ? holding(pw.huberPls({ components: 2 })) : pw.pipeline(pw.huberPls({ components: 2 }))), { vip: [true, false] }, cal, { folds: 5 });
const failedCandidate = grid.results.find((r) => r.parameters.vip);
check("gridSearch records VIPSelector before huberPls() as that candidate's failure", failedCandidate?.status === "failed" && /\(patworks:modelSelection:FittedTemplate\)/.test(failedCandidate.errorMessage), JSON.stringify(failedCandidate)?.slice(0, 200));

const pcrFit = await pw.pipeline(pw.pcr({ components: 3 })).fit(cal);
await expectError("vipSelector of a pcr() pipeline", () => pw.vipSelector(pcrFit), "INVALID_OPTION", "patworks:featureSelection:InvalidModel");
await expectError("srSelector of a template", () => pw.srSelector(pw.pipeline(pw.pls({ components: 3 }))), "INVALID_OPTION", "patworks:featureSelection:InvalidModel");
await expectError("vipSelector with a negative threshold", () => pw.vipSelector(pls3, { threshold: -1 }), "INVALID_OPTION");
await expectError("vipSelector on data of another width", () => pw.pipeline(pw.selectRange({ start: 1000, end: 1100 }), pw.vipSelector(pls3), pw.pls({ components: 3 })).fit(cal), "INVALID_STEP", "patworks:estimator:FeatureMismatch");
pcrFit.dispose();
pls3.dispose();
await expectError("vipSelector of a disposed pipeline", () => pw.vipSelector(pls3), "STALE_HANDLE");
console.log(`\n${failures ? `${failures} FAILED` : "all passed"} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
process.exit(failures ? 1 : 0);
