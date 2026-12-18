#!/usr/bin/env node
// The orthogonal and interference filters (OSC, OPLSFilter,
// DirectOrthogonalization, EPO, GLSW) through the built WebAssembly module
// and the public API (web/patworks.js):
//
// 1. every PATworks case of crates/patworks-core/tests/fixtures/orthogonal_patworks.json
//    (tools/extract_orthogonal_fixtures.py: the "projection_*" cases of
//    upstream_reference.json and the hand cases of ProjectionTest,
//    GLSWExpansionTest, AuditNumericsFixesTest, CoreReviewFixesTest,
//    ApiAliasTest and NativeReviewContractsTest), through the extras module's
//    OrthogonalFilter binding with PATworks' tolerances, error ids and
//    warnings; the one-response cases again through pw pipelines (fitted
//    properties, typed error codes);
// 2. the independent NumPy reference orthogonal_reference.json
//    (tools/make_orthogonal_reference.py) through the API: each filter on
//    beer, a simulated temperature effect corrected by EPO and GLSW before a
//    4-LV PLS, and cross-validations with the filters refitted per fold;
// 3. the cross-validation contract (CrossValidationTest): crossValidate equals
//    fitting the pipeline on each fold's training rows and predicting the
//    held-out rows, and a held-out row's reference never reaches a fit;
// 4. the API's own contract: options, recipes, fitted.filters, warnings,
//    refusals, selections before EPO and GLSW, disposal.
//
// Limits: PATworks' own tolerances for its cases; 1e-9 for spectra and
// RMSECV against NumPy (LAPACK against the port's Jacobi SVD, pinv and eigh
// against its formulas; observed about 1e-12), 1e-8 for out-of-fold
// predictions; exact agreement for the cross-validation contract (the same
// computation twice) up to 1e-10. With local-data/glucose it also times the
// filters at the glucose study's shape.
//
//   node tools/check_orthogonal.mjs
//
// Exits non-zero when a check fails.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extra } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pw = await import(new URL("../web/patworks.js", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const upstream = JSON.parse(readFileSync(fixtures + "orthogonal_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(fixtures + "orthogonal_reference.json", "utf8"));
const beerJSON = JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"));
const beer = pw.datasets.fromJSON(beerJSON);
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
const check = (what, observed, limit) => {
  const ok = observed <= limit;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what.padEnd(66)} ${Number(observed).toExponential(2)}  (limit ${limit.toExponential(0)})`);
};
const truth = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${detail}`}`);
};
const num = (v) => (v === null ? NaN : v);
const flat = (value) => (Array.isArray(value) ? value.flat(Infinity).map(num) : [num(value)]);
/** MATLAB verifyEqual: each element within absTol or relTol; the largest |difference|, or Infinity. */
const worst = (actual, expected, absTol = Infinity, relTol = 0) => {
  if (actual.length !== expected.length) return Infinity;
  let w = 0;
  for (let k = 0; k < expected.length; k++) {
    const [a, e] = [actual[k], expected[k]];
    if (Number.isNaN(e) || Number.isNaN(a)) {
      if (!(Number.isNaN(e) && Number.isNaN(a))) return Infinity;
      continue;
    }
    const d = Math.abs(a - e);
    if (!(d <= absTol || d <= relTol * Math.abs(e))) return Infinity;
    w = Math.max(w, d);
  }
  return w;
};
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
const idOf = (error) => /\((patworks:[\w:]+|MATLAB:[\w:]+)\)$/.exec(error?.message ?? "")?.[1] ?? error?.details?.id;
const shape = (m) => [m.length, Array.isArray(m[0]) ? m[0].length : 1];
const codesOf = (labels) => {
  const seen = new Map();
  return Uint32Array.from(labels, (g) => {
    if (!seen.has(g)) seen.set(g, seen.size);
    return seen.get(g);
  });
};
/** A dataset of fixture rows (axis 1..p), with responses and groups when given. */
const datasetOf = (matrix, prefix, y, groups) => {
  const [rows, cols] = shape(matrix);
  return new pw.Dataset({
    name: prefix,
    axis: Float64Array.from({ length: cols }, (_, j) => j + 1),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(flat(matrix)),
    y: y ? Float64Array.from(y) : new Float64Array(rows),
    ids: Array.from({ length: rows }, (_, i) => `${prefix}${i + 1}`),
    roles: Array(rows).fill("calibration"),
    sourceRows: Array.from({ length: rows }, (_, i) => i),
    ...(groups ? { groups: groups.map((g) => `g${g}`), groupName: "sample" } : {}),
  });
};

// ------------------------------------------------------------------ 1. PATworks cases
console.log(`1. PATworks ${upstream.patworksCommit.slice(0, 7)}: ${upstream.cases.length} cases (raw binding, then one-response cases through pipelines)`);
const rawFit = (c, X = c.X) => {
  const [rows, cols] = shape(X);
  const Y = c.Y ?? [];
  const yCols = c.Y ? shape(c.Y)[1] : 0;
  return extra.OrthogonalFilter.fit(JSON.stringify(c.step), Float64Array.from(flat(X)), rows, cols, Float64Array.from(flat(Y)), yCols, Uint32Array.from(c.groups ?? []));
};
const rawTransform = (f, X) => Array.from(f.transform(Float64Array.from(flat(X)), shape(X)[0]));
const byName = new Map(upstream.cases.map((c) => [c.name, c]));
let compared = 0;
let worstValue = 0;
const tally = (d) => {
  compared++;
  if (Number.isFinite(d)) worstValue = Math.max(worstValue, d);
  return d;
};
const failed = [];
for (const c of upstream.cases) {
  const problems = [];
  const fit = await outcome(() => rawFit(c));
  if (c.error) {
    if (idOf(fit.error) !== c.error) problems.push(`expected ${c.error}, got ${fit.error?.message ?? "a fit"}`);
    fit.value?.free();
    if (problems.length) failed.push(`${c.name}: ${problems.join("; ")}`);
    continue;
  }
  if (fit.error) {
    failed.push(`${c.name}: ${fit.error.message}`);
    continue;
  }
  const f = fit.value;
  const info = JSON.parse(f.info);
  if (c.warning && !info.warnings.some((w) => w.id === c.warning)) problems.push(`no warning ${c.warning}`);
  for (const item of c.apply ?? []) {
    const out = await outcome(() => rawTransform(f, item.X));
    if (item.error) {
      if (idOf(out.error) !== item.error) problems.push(`transform: expected ${item.error}`);
    } else if (!(tally(worst(out.value ?? [], flat(item.expected), item.absTol, item.relTol)) < Infinity)) {
      problems.push("transform outside the tolerance");
    }
  }
  for (const [key, value] of Object.entries(c.properties ?? {})) {
    if (key === "numRemoved" || key === "numIterations") {
      if (JSON.stringify(key === "numRemoved" ? info.numRemoved : info.numIterations) !== JSON.stringify(value)) problems.push(`${key} ${JSON.stringify(info[key])}`);
    } else if (!(worst(flat(info[key]), flat(value[0]), value[1]) < Infinity)) {
      problems.push(`${key} ${JSON.stringify(info[key])}`);
    }
  }
  const X = flat(c.X);
  const [n, p] = shape(c.X);
  if (c.deflation) {
    const out = rawTransform(f, c.X);
    const expected = X.map((v, k) => v - info.scores[Math.floor(k / p)].reduce((t, s, a) => t + s * info.loadings[k % p][a], 0));
    if (!(tally(worst(out, expected, c.deflation.absTol)) < Infinity)) problems.push("transform does not repeat the fit's deflation");
    if (c.deflation.scoresTol !== null) {
      const t1 = info.scores.map((r) => r[0]);
      const t = Array.from({ length: n }, (_, i) => info.weights.reduce((s, w, j) => s + (X[i * p + j] - info.meanX[j]) * w[0], 0));
      const norm = Math.hypot(...t1);
      if (!(worst(t, t1, c.deflation.scoresTol * norm) < Infinity)) problems.push("Xc w1 is not the first score");
    }
  }
  if (c.keepsCovariance) {
    const y = flat(c.Y);
    const my = y.reduce((s, v) => s + v, 0) / n;
    const yc = y.map((v) => v - my);
    const cov = (M) => Array.from({ length: p }, (_, j) => yc.reduce((s, v, i) => s + (M[i * p + j] - info.meanX[j]) * v, 0));
    const before = cov(X);
    if (!(worst(cov(rawTransform(f, c.X)), before, c.keepsCovariance * Math.hypot(...before)) < Infinity)) problems.push("X'y changed");
  }
  if (c.restoresMean) {
    const out = rawTransform(f, c.X);
    const mean = (M) => Array.from({ length: p }, (_, j) => M.filter((_, k) => k % p === j).reduce((s, v) => s + v, 0) / n);
    if (!(worst(mean(out), mean(X), c.restoresMean) < Infinity)) problems.push("mean not restored");
  }
  if (c.rowIndependent) {
    const batch = rawTransform(f, c.rowIndependent.X);
    const single = rawTransform(f, [c.rowIndependent.X[0]]);
    if (!batch.every(Number.isFinite) || !(worst(single, batch.slice(0, single.length), c.rowIndependent.absTol) < Infinity)) problems.push("rows depend on each other");
  }
  if (c.sameAs) {
    const other = rawFit(byName.get(c.sameAs.case));
    if (!(worst(rawTransform(f, c.sameAs.X), rawTransform(other, c.sameAs.X), c.sameAs.absTol) < Infinity)) problems.push(`differs from ${c.sameAs.case}`);
    other.free();
  }
  if (c.scaled) {
    const k = c.scaled.scale;
    const small = rawFit(c, c.X.map((r) => r.map((v) => v * k)));
    const expected = rawTransform(f, c.scaled.X).map((v) => v * k);
    if (!(worst(rawTransform(small, c.scaled.X.map((r) => r.map((v) => v * k))), expected, c.scaled.absTol, c.scaled.relTol) < Infinity)) problems.push("depends on the units");
    small.free();
  }
  if (c.chain) {
    const [rows, cols] = shape(c.chain.X);
    const handle = extra.SupervisedPreprocessor.fitGrouped(JSON.stringify(c.chain.steps), Float64Array.from(flat(c.chain.X)), Float64Array.from(flat(c.Y)), rows, cols, new Float64Array(0), new Uint32Array(0));
    const out = Array.from(handle.transform(Float64Array.from(flat(c.chain.probe)), shape(c.chain.probe)[0]));
    if (!(tally(worst(out, rawTransform(f, c.chain.directProbe), c.chain.absTol)) < Infinity)) problems.push("pipeline differs from the step on its own");
    handle.free();
  }
  f.free();
  if (problems.length) failed.push(`${c.name}: ${problems.join("; ")}`);
}
truth(`${upstream.cases.length - failed.length} of ${upstream.cases.length} cases agree (values, errors, warnings, properties)`, !failed.length, failed.join("\n         "));
check(`largest difference in ${compared} spectra comparisons`, worstValue, 1e-8);

// Through the public API: one response (or none), as a pipeline step.
const apiStep = (s) => {
  const { step, ...options } = s;
  return pw.step(step, options);
};
let apiCases = 0;
const apiFailed = [];
const CODES = { "patworks:preprocessing:TooManyComponents": "COMPONENTS_UNAVAILABLE", "patworks:preprocessing:ExternalWidth": "SHAPE_MISMATCH", "patworks:preprocessing:SampleIDsSize": "SHAPE_MISMATCH", "patworks:preprocessing:PairedReferenceSize": "SHAPE_MISMATCH", "patworks:preprocessing:GroupIDsRequired": "INVALID_OPTION" };
for (const c of upstream.cases) {
  if (c.Y && (shape(c.Y)[1] !== 1 || c.Y.length !== c.X.length)) continue;
  if (!c.Y && ["OSC", "OPLSFilter", "DirectOrthogonalization"].includes(c.step.step)) continue; // the API always has references
  const [n] = shape(c.X);
  if (n < 2 && !c.error) continue; // PLS needs two rows
  const y = c.Y ? flat(c.Y) : Array.from({ length: n }, (_, i) => i + 1);
  const data = datasetOf(c.X, "R", y, c.groups);
  const template = pw.pipeline(apiStep(c.step), pw.mlr());
  const fit = await outcome(() => template.fit(data));
  apiCases++;
  if (c.error) {
    const code = CODES[c.error] ?? "INVALID_STEP";
    if (fit.error?.code !== code || fit.error?.details?.id !== c.error) apiFailed.push(`${c.name}: ${fit.error?.code} ${fit.error?.details?.id ?? fit.error?.message}`);
    fit.value?.dispose();
    continue;
  }
  if (fit.error) {
    apiFailed.push(`${c.name}: ${fit.error.message}`);
    continue;
  }
  const [filter] = fit.value.filters;
  for (const [key, value] of Object.entries(c.properties ?? {})) {
    if (key === "meanX") continue; // not a property of fitted.filters
    const actual = filter[key];
    const values = ArrayBuffer.isView(actual) ? Array.from(actual) : [actual];
    const ok = key === "numRemoved" || key === "numIterations" ? JSON.stringify(actual) === JSON.stringify(value) : worst(values, flat(value[0]), value[1]) < Infinity;
    if (!ok) apiFailed.push(`${c.name}: ${key} ${JSON.stringify(ArrayBuffer.isView(actual) ? Array.from(actual) : actual)}`);
  }
  if (c.warning && !fit.value.warnings.some((w) => w.includes(c.warning))) apiFailed.push(`${c.name}: no warning ${c.warning} in fitted.warnings`);
  for (const item of c.apply ?? []) {
    if (item.error) continue;
    const out = Array.from(fit.value.preprocessor.transform(Float64Array.from(flat(item.X)), shape(item.X)[0]));
    if (!(worst(out, flat(item.expected), item.absTol, item.relTol) < Infinity)) apiFailed.push(`${c.name}: transform`);
  }
  fit.value.dispose();
}
truth(`${apiCases - apiFailed.length} of ${apiCases} one-response cases agree through pipeline(step, mlr()): properties, warnings, typed codes and PATworks ids`, !apiFailed.length, apiFailed.join("\n         "));

// ------------------------------------------------------------------ 2. NumPy reference
console.log(`\n2. NumPy reference (${reference.generator}, NumPy ${reference.numpy})`);
const temp = reference.temperature;
const [shapeA, shapeB, shapeC] = temp.shapes;
const warmRow = (row, tau) => row.map((v, j) => v + tau * shapeA[j] + tau * tau * shapeB[j] + tau * shapeC[j]);
const calRows = beerJSON.calibration.X;
const external = temp.chosen.flatMap((i) => temp.taus.map((tau) => warmRow(calRows[i], tau)));
const externalLabels = temp.chosen.flatMap((i) => temp.taus.map(() => `C${i + 1}`));
const target = temp.chosen.map((i, k) => warmRow(calRows[i], temp.targetTaus[k]));
const reference2 = temp.chosen.map((i) => warmRow(calRows[i], -1));
const named = { external, externalLabels, target, reference: reference2 };
const resolveStep = (s) => {
  const { step, ...options } = s;
  for (const [k, v] of Object.entries(options)) if (typeof v === "string" && v in named) options[k] = named[v];
  return pw.step(step, options);
};
const warmTest = new pw.Dataset({ ...test, ids: test.ids.map((id) => `${id}w`), X: Float64Array.from(beerJSON.test.X.flatMap((row, i) => warmRow(row, temp.testTaus[i]))) });
const R = reference.projection;
let worstRows = 0;
let worstProjection = 0;
for (const f of reference.filters) {
  const t0 = performance.now();
  const fitted = await pw.pipeline(resolveStep(f.step), pw.pls({ components: 4 })).fit(cal);
  const ms = performance.now() - t0;
  const pre = fitted.preprocessor;
  const first = Array.from(pre.transform(test.X.subarray(0, test.cols), 1));
  const last = Array.from(pre.transform(test.X.subarray((test.rows - 1) * test.cols), 1));
  const d = Math.max(worst(first, flat(f.testFirst)), worst(last, flat(f.testLast)));
  worstRows = Math.max(worstRows, d);
  const all = new Float64Array([...cal.X, ...test.X]);
  const out = pre.transform(all, cal.rows + test.rows);
  const projected = [];
  for (let i = 0; i < cal.rows + test.rows; i++) for (let k = 0; k < 3; k++) projected.push(R.reduce((s, r, j) => s + out[i * cal.cols + j] * r[k], 0));
  const dp = worst(projected, flat(f.projection));
  worstProjection = Math.max(worstProjection, dp);
  const [info] = fitted.filters;
  let extraDiff = 0;
  if (f.retainedVarianceRatio !== undefined) extraDiff = Math.max(extraDiff, Math.abs(info.retainedVarianceRatio - f.retainedVarianceRatio));
  if (f.numIterations && JSON.stringify(info.numIterations) !== JSON.stringify(f.numIterations)) extraDiff = Infinity;
  if (f.eigenvalues) {
    const e = flat(f.eigenvalues);
    const k = Math.min(e.length, info.eigenvalues.length);
    extraDiff = Math.max(extraDiff, worst(Array.from(info.eigenvalues.subarray(0, k)), e.slice(0, k)) / e[0], worst(Array.from(info.attenuations.subarray(0, k)), flat(f.attenuations).slice(0, k)));
  }
  if (f.warmRMSEP !== undefined) {
    const predicted = await fitted.predict(warmTest);
    const rmsep = Math.sqrt(predicted.values.reduce((s, v, i) => s + (v - warmTest.y[i]) ** 2, 0) / warmTest.rows);
    extraDiff = Math.max(extraDiff, Math.abs(rmsep - f.warmRMSEP));
    console.log(`    ${f.name}: warm test beers, 4-LV PLS RMSEP ${rmsep.toFixed(4)} (NumPy ${f.warmRMSEP.toFixed(4)}; plain PLS: cold ${temp.plainRMSEP.cold.toFixed(4)}, warm ${temp.plainRMSEP.warm.toFixed(4)}); fit ${ms.toFixed(0)} ms`);
  }
  check(`${f.name}: test rows, variance ratio, iterations, eigenvalues, RMSEP`, Math.max(d, extraDiff), 1e-9);
  fitted.dispose();
}
check("all 60 beers times a fixed 926 x 3 projection (sums of 926)", worstProjection, 3e-8);

const reps = reference.replicates;
for (const c of reference.crossValidations) {
  let data;
  let split;
  if (c.data === "beer") {
    data = cal;
    split = { method: "venetian", folds: 5 };
  } else {
    // Rows are three replicates per sample in order; venetian blocks of 3 put
    // sample s in fold (s - 1) mod 4: the reference's folds (s mod 4) relabelled.
    data = datasetOf(reps.X, "S", flat(reps.y));
    data = new pw.Dataset({ ...data, groups: reps.groups.slice(), groupName: "sample" });
    split = { method: "venetian", folds: 4, blockSize: 3 };
  }
  const t0 = performance.now();
  const cv = await pw.crossValidate(pw.pipeline(...c.steps.map(resolveStep), pw.pls({ components: 4 })), data, split);
  const ms = performance.now() - t0;
  const d = Math.max(worst(Array.from(cv.rmsecv), flat(c.rmsecv).slice(0, 4)), worst(Array.from(cv.predictions.values), flat(c.predictions)) / 10);
  check(`${c.name}: RMSECV 1-4 LV (${Array.from(cv.rmsecv, (v) => v.toFixed(4)).join(", ")}), predictions; ${ms.toFixed(0)} ms`, d, 1e-9);
  if (c.plainRMSECV) console.log(`         without GLSW: RMSECV ${flat(c.plainRMSECV).map((v) => v.toFixed(4)).join(", ")}`);
}

// ------------------------------------------------------------------ 3. the cross-validation contract
console.log("\n3. crossValidate refits every filter on each fold's training rows (CrossValidationTest)");
const foldsOf = (rows, k) => Array.from({ length: rows }, (_, i) => i % k);
const manual = async (template, data, folds) => {
  const out = new Float64Array(data.rows);
  for (let k = 0; k <= Math.max(...folds); k++) {
    const train = data.take(folds.flatMap((f, i) => (f === k ? [] : [i])));
    const held = data.take(folds.flatMap((f, i) => (f === k ? [i] : [])));
    const fitted = await template.fit(train);
    const p = await fitted.predict(held);
    folds.forEach((f, i) => f === k && (out[i] = p.values[held.ids.indexOf(data.ids[i])]));
    fitted.dispose();
  }
  return out;
};
const groupedCal = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `B${Math.floor(i / 2)}`), groupName: "pair" });
for (const [label, steps, data] of [
  ["OSC fearn", [pw.osc({ numComponents: 1, method: "fearn" })], cal],
  ["OSC wold after SNV", [pw.snv(), pw.osc({ numComponents: 2 })], cal],
  ["OSC sjoblom", [pw.osc({ numComponents: 1, method: "sjoblom" })], cal],
  ["OPLSFilter", [pw.oplsFilter({ numComponents: 2 })], cal],
  ["DirectOrthogonalization", [pw.directOrthogonalization()], cal],
  ["EPO", [pw.epo({ xExternal: external, externalSampleIDs: externalLabels })], cal],
  ["GLSW grouped by dataset.groups", [pw.glsw({ mode: "grouped", alpha: 0.1 })], groupedCal],
  ["selectRange, OSC, foldPLSSelector, OPLSFilter", [pw.selectRange({ start: 1100, end: 1800 }), pw.osc({ numComponents: 1 }), pw.foldPLSSelector({ topK: 120 }), pw.oplsFilter()], cal],
]) {
  const template = pw.pipeline(...steps, pw.pls({ components: 3 }));
  const cv = await pw.crossValidate(template, data, { method: "venetian", folds: 5 });
  const by = await manual(template, data, foldsOf(data.rows, 5));
  const d = worst(Array.from(cv.predictions.values), Array.from(by));
  // A held-out row's reference never reaches a fit: change the references
  // of fold 0's rows; their out-of-fold predictions must not move.
  const shifted = new pw.Dataset({ ...data, y: Float64Array.from(data.y, (v, i) => (i % 5 === 0 ? v + 50 * (i + 1) : v)) });
  const again = await pw.crossValidate(template, shifted, { method: "venetian", folds: 5 });
  const moved = Array.from(again.predictions.values).filter((v, i) => i % 5 === 0 && v !== cv.predictions.values[i]).length;
  check(`${label}: crossValidate = fit per fold + predict; held-out references moved ${moved} predictions`, moved ? Infinity : d, 1e-10);
}

// ------------------------------------------------------------------ 4. API contract
console.log("\n4. API contract");
const expectError = async (what, run, code, id) => {
  const r = await outcome(run);
  truth(`${what}: ${code}${id ? ` (${id})` : ""}`, r.error?.code === code && (!id || r.error?.details?.id === id || r.error?.message?.includes(id)), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
};
await expectError("unknown option", () => pw.osc({ components: 2 }), "INVALID_OPTION");
await expectError("an option given twice", () => pw.osc({ numComponents: 1, NumComponents: 2 }), "INVALID_OPTION");
await expectError("xExternal not a matrix", () => pw.epo({ xExternal: [[1, 2], [3]] }), "INVALID_OPTION");
await expectError("labels not strings or numbers", () => pw.epo({ xExternal: [[1, 2]], externalSampleIDs: [{}] }), "INVALID_OPTION");
await expectError("method is case sensitive (mustBeMember)", () => pw.pipeline(pw.osc({ method: "Wold" }), pw.pls({ components: 2 })).fit(cal), "INVALID_OPTION", "patworks:preprocessing:InvalidOption");
await expectError("applyMean outside paired mode", () => pw.pipeline(pw.glsw({ applyMean: true }), pw.pls({ components: 2 })).fit(cal), "INVALID_OPTION", "patworks:preprocessing:MeanCorrectionMode");
await expectError("OPLS with more components than rows - 1", () => pw.pipeline(pw.oplsFilter({ numComponents: 40 }), pw.pls({ components: 2 })).fit(cal), "COMPONENTS_UNAVAILABLE", "patworks:preprocessing:TooManyComponents");
await expectError("EPO with spectra of another width", () => pw.pipeline(pw.epo({ xExternal: [[1, 2, 3]] }), pw.pls({ components: 2 })).fit(cal), "SHAPE_MISMATCH", "patworks:preprocessing:ExternalWidth");
await expectError("GLSW grouped without groups", () => pw.pipeline(pw.glsw({ mode: "grouped" }), pw.pls({ components: 2 })).fit(cal), "INVALID_OPTION", "patworks:preprocessing:GroupIDsRequired");
await expectError("GLSW paired without xReference", () => pw.pipeline(pw.glsw({ mode: "paired", xExternal: target }), pw.pls({ components: 2 })).fit(cal), "INVALID_OPTION", "patworks:preprocessing:PairedReferenceRequired");
await expectError("in a PLS-DA pipeline", async () => pw.pipeline(pw.osc(), pw.plsda({ components: 2 })), "UNSUPPORTED_PIPELINE");
await expectError("in preprocess()", async () => pw.preprocess(cal, [pw.epo()]), "INVALID_OPTION");
{
  const r = await outcome(() => pw.gridSearch((s) => pw.pipeline(pw.osc({ numComponents: s.k }), pw.pls({ components: 2 })), { k: [1, 2] }, cal, { folds: 5 }));
  truth("in gridSearch: every candidate fails with UNSUPPORTED_PIPELINE", r.error?.code === "NO_SUCCESSFUL_CANDIDATES" && /UNSUPPORTED_PIPELINE/.test(r.error?.message), r.error?.message ?? "no error");
}
await expectError("in permutationTest", () => pw.permutationTest(pw.pipeline(pw.oplsFilter(), pw.pls({ components: 2 })), cal, { numPermutations: 5 }), "UNSUPPORTED_PIPELINE");

// PATworks' capitalisation, pw.step and the helper give one step.
const viaStep = pw.step("OSC", { NumComponents: 1, Method: "fearn" });
const viaHelper = pw.osc({ NumComponents: 1, method: "fearn" });
const a = await pw.pipeline(viaStep, pw.pls({ components: 3 })).fit(cal);
const b = await pw.pipeline(viaHelper, pw.pls({ components: 3 })).fit(cal);
truth("pw.step(\"OSC\", { NumComponents, Method }) = pw.osc({ NumComponents, method })", a.coef.every((v, j) => v === b.coef[j]));
// A dataset as xExternal = its spectra as rows; Infinity components = all.
const extData = new pw.Dataset({ ...cal.take([0, 1, 2, 3]), X: Float64Array.from(external.slice(0, 4).flat()) });
const e1 = await pw.pipeline(pw.glsw({ xExternal: extData, numComponents: Infinity }), pw.pls({ components: 3 })).fit(cal);
const e2 = await pw.pipeline(pw.glsw({ xExternal: external.slice(0, 4) }), pw.pls({ components: 3 })).fit(cal);
truth("glsw({ xExternal: dataset, numComponents: Infinity }) = glsw({ xExternal: rows })", e1.coef.every((v, j) => v === e2.coef[j]));
// describe() resolves every option; the recipe's steps rebuild the pipeline.
const template = pw.pipeline(pw.snv(), pw.epo({ numComponents: 2, xExternal: external, externalSampleIDs: externalLabels }), pw.glsw({ alpha: 0.05 }), pw.pls({ components: 4 }));
const described = template.describe();
const rebuilt = pw.pipeline(...described);
const f1 = await template.fit(cal);
const f2 = await rebuilt.fit(cal);
truth("describe(): every option resolved (EPO NumComponents, XExternal, ExternalSampleIDs; GLSW Alpha 0.05, Mode, NumComponents null = all)", described[1].NumComponents === 2 && described[1].XExternal.length === 24 && described[1].ExternalSampleIDs[0] === "C1" && described[2].Alpha === 0.05 && described[2].Mode === "single" && described[2].NumComponents === null);
truth("a pipeline rebuilt from describe() fits the same model", f1.coef.every((v, j) => v === f2.coef[j]));
// fitted.filters
const filters = f1.filters;
truth("fitted.filters: EPO 2 directions, GLSW on the calibration rows, with columns and axis", filters.length === 2 && filters[0].kind === "EPO" && filters[0].numRemoved === 2 && filters[1].kind === "GLSW" && filters[1].columns.length === cal.cols && filters[1].axis[0] === cal.axis[0] && filters[1].attenuations.length === filters[1].numRemoved);
const fo = await pw.pipeline(pw.osc({ numComponents: 2 }), pw.pls({ components: 3 })).fit(cal);
const [o] = fo.filters;
truth("fitted.filters of OSC: removed + retained variance = 1, two iterations per component (Wold, p > n), unit weights", Math.abs(o.removedVarianceRatio + o.retainedVarianceRatio - 1) < 1e-15 && JSON.stringify(o.numIterations) === "[2,2]" && o.weights.every((w) => Math.abs(Math.hypot(...w) - 1) < 1e-12));
// Warnings reach fitted.warnings.
const capped = await pw.pipeline(pw.osc({ numComponents: 1, method: "sjoblom", maxIterations: 1, tolerance: 0 }), pw.pls({ components: 2 })).fit(cal);
truth("a capped OSC warns patworks:preprocessing:Convergence in fitted.warnings", capped.warnings.some((w) => w.includes("patworks:preprocessing:Convergence")));
const single = await pw.pipeline(pw.epo({ xExternal: external.slice(0, 3), externalSampleIDs: ["a", "b", "c"] }), pw.pls({ components: 2 })).fit(cal);
truth("EPO with every label alone warns SingletonGroups and removes nothing", single.warnings.some((w) => w.includes("SingletonGroups")) && single.filters[0].numRemoved === 0);
// A selection before EPO and paired GLSW keeps the same variables of their spectra.
const range = { start: 1100, end: 1500 };
const narrow = (rows) => rows.map((r) => r.filter((_, j) => cal.axis[j] >= range.start && cal.axis[j] <= range.end));
const s1 = await pw.pipeline(pw.selectRange(range), pw.glsw({ mode: "paired", xExternal: target, xReference: reference2 }), pw.epo({ xExternal: external }), pw.pls({ components: 3 })).fit(cal);
const s2 = await pw.pipeline(pw.selectRange(range), pw.glsw({ mode: "paired", xExternal: narrow(target), xReference: narrow(reference2) }), pw.epo({ xExternal: narrow(external) }), pw.pls({ components: 3 })).fit(cal);
truth("selectRange before GLSW (paired) and EPO cuts xExternal and xReference to the kept variables", s1.coef.length === s2.coef.length && s1.coef.every((v, j) => v === s2.coef[j]));
// Disposal.
fo.dispose();
await expectError("filters of a disposed pipeline", async () => fo.filters, "STALE_HANDLE");
for (const f of [a, b, e1, e2, f1, f2, capped, single, s1, s2]) f.dispose();

// ------------------------------------------------------------------ timing at the glucose study's shape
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
  console.log(`\nglucose study shape (${n} x ${p}): fit of filter + 10-LV PLS (wall times on a shared VM)`);
  for (const [label, s] of [
    ["OPLSFilter, 2 components", pw.oplsFilter({ numComponents: 2 })],
    ["DirectOrthogonalization, 2 components", pw.directOrthogonalization({ numComponents: 2 })],
    ["OSC fearn, 1 component", pw.osc({ numComponents: 1, method: "fearn" })],
    ["OSC sjoblom, 1 component", pw.osc({ numComponents: 1, method: "sjoblom" })],
    ["OSC wold, 1 component", pw.osc({ numComponents: 1 })],
    ["GLSW on the calibration rows (all directions)", pw.glsw()],
  ]) {
    const t = performance.now();
    const fitted = await pw.pipeline(s, pw.pls({ components: 10 })).fit(glucose);
    console.log(`    ${label}: ${((performance.now() - t) / 1000).toFixed(2)} s`);
    fitted.dispose();
  }
} else {
  console.log("\nglucose: local-data/ not found (python3 tools/convert_glucose.py /path/to/patworks), timing skipped");
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nThe orthogonal filters agree with PATworks' test cases and the NumPy reference on every check.");
