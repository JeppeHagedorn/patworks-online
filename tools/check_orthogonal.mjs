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
import { probes } from "./error_code_probes.mjs";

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
    const handle = extra.SupervisedPreprocessor.fitGrouped(JSON.stringify(c.chain.steps), Float64Array.from(flat(c.chain.X)), Float64Array.from(flat(c.Y)), rows, cols, new Float64Array(0), new Uint32Array(0), new Float64Array(0), new Uint32Array(0));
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
const API_REFUSED = { projection_epo_truncates_component_count: "patworks:preprocessing:NoVariationLeft" };
const CODES = { "patworks:preprocessing:NoVariationLeft": "COMPONENTS_UNAVAILABLE",  "patworks:preprocessing:TooManyComponents": "COMPONENTS_UNAVAILABLE", "patworks:preprocessing:ExternalWidth": "SHAPE_MISMATCH", "patworks:preprocessing:SampleIDsSize": "SHAPE_MISMATCH", "patworks:preprocessing:PairedReferenceSize": "SHAPE_MISMATCH", "patworks:preprocessing:GroupIDsRequired": "INVALID_OPTION" };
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
  // A pipeline refuses a filter that leaves no variation for its model (a
  // port addition); PATworks' case removes all 13 directions of 9 rows.
  const refused = API_REFUSED[c.name];
  if (refused || c.error) {
    const id = refused ?? c.error;
    const code = CODES[id] ?? "INVALID_STEP";
    if (fit.error?.code !== code || fit.error?.details?.id !== id) apiFailed.push(`${c.name}: ${fit.error?.code} ${fit.error?.details?.id ?? fit.error?.message}`);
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
const lone = reference.singleton;
const named = {
  external,
  externalLabels,
  externalPlus: [...external, warmRow(calRows[lone.row], lone.tau)],
  externalLabelsPlus: [...externalLabels, `C${lone.row + 1}`],
  target,
  reference: reference2,
};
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
check("all 60 beers times a fixed 926 x 3 projection (sums of 926 values of 1e-12 or less times N(0, 1))", worstProjection, 1e-10);

{
  const low = reference.lowRank;
  const [n, p] = shape(low.X);
  const f = extra.OrthogonalFilter.fit(JSON.stringify(low.step), Float64Array.from(flat(low.X)), n, p, Float64Array.from(low.y), 1, new Uint32Array(0));
  const info = JSON.parse(f.info);
  let d = worst(Array.from(f.transform(Float64Array.from(flat(low.X)), n)), flat(low.transformed));
  // The floor shows in the weights (up to sign); the spectra barely see it.
  low.weights.forEach((e, k) => {
    const w = info.weights.map((r) => r[k]);
    const sign = w.reduce((t, v, j) => t + v * e[j], 0) < 0 ? -1 : 1;
    d = Math.max(d, worst(w.map((v) => sign * v), e, 1e-9));
  });
  const same = JSON.stringify(info.numIterations) === JSON.stringify(low.numIterations);
  f.free();
  check(`Wold OSC on exactly rank-3 spectra + 200, spectra and weights (tail ${low.singularRatios[3].toExponential(1)} s1: the 1e-12 floor binds)`, same ? d : Infinity, 1e-9);
}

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
// The classifier pipelines refuse the filters that learn from a response when they are built, naming their model.
for (const [name, model] of [
  ["plsda", () => pw.plsda({ components: 2 })],
  ["simca", () => pw.simca({ components: 2 })],
  ["knn", () => pw.knn({ neighbors: 3 })],
  ["discriminantAnalysis", () => pw.discriminantAnalysis()],
  // Wave 10: steps of these pipelines, as in PATworks (tools/check_combinations.mjs has their numbers).
  ["knnRegression", () => pw.knnRegression({ neighbors: 3 })],
  ["cls", () => pw.cls()],
  ["pacls", () => pw.pacls()],
]) {
  for (const s of [pw.osc(), pw.glsw({ mode: "grouped" })]) {
    const r = await outcome(async () => pw.pipeline(s, model()));
    // Wave 8: EPO and GLSW (no response learned) are steps of the classifier pipelines, as in PATworks (tools/check_uncert2.mjs checks them).
    if (s.op === "GLSW" && ["plsda", "simca", "knn", "discriminantAnalysis"].includes(name)) {
      truth(`GLSW in a ${name}() pipeline: built (it learns no response)`, !r.error, r.error ? `${r.error.code}: ${r.error.message}` : "");
      continue;
    }
    if (["knnRegression", "cls", "pacls"].includes(name)) {
      const split = { method: "venetian", folds: 5 };
      const data = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 4}`), groupName: "group" });
      const cv = await outcome(() => pw.crossValidate(pw.pipeline(s, model()), data, split));
      const hand = cv.value && (await manual(pw.pipeline(s, model()), data, foldsOf(data.rows, 5)));
      truth(`${s.op} in a ${name}() pipeline: crossValidate = fit per fold + predict, bit for bit`, !!hand && Array.from(cv.value.predictions.values).every((v, i) => v === hand[i]), (r.error ?? cv.error)?.message);
      continue;
    }
    truth(`${s.op} in a ${name}() pipeline: UNSUPPORTED_PIPELINE when built, naming ${name}()`, r.error?.code === "UNSUPPORTED_PIPELINE" && r.error.message.startsWith(`${s.op} is not available in ${name}():`), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
  }
}
{
  const classes = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => (cal.y[i] > 12 ? "hi" : "lo")) });
  const r = await outcome(() => pw.plsdaPathSearch([[pw.snv()], [pw.osc()]], [1, 2], classes, { folds: 5 }));
  truth("OSC in a plsdaPathSearch candidate: UNSUPPORTED_PIPELINE naming plsdaPathSearch", r.error?.code === "UNSUPPORTED_PIPELINE" && r.error.message.startsWith("OSC is not available in plsdaPathSearch:"), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
}
// preprocess() refuses them with the filters' own reason (not the selectors' reference values).
for (const s of [pw.osc(), pw.epo(), pw.glsw()]) {
  const r = await outcome(async () => pw.preprocess(cal, [pw.snv(), s]));
  truth(`${s.op} in preprocess(): INVALID_OPTION naming the orthogonal filters`, r.error?.code === "INVALID_OPTION" && /an orthogonal filter \(OSC, OPLSFilter, DirectOrthogonalization, EPO, GLSW\) does: use it in a pipeline/.test(r.error.message), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
}
// batchMonitor has no reference values: a filter that learns from them is refused when it is built, the others run (tools/check_contract.mjs has the numbers).
for (const s of [pw.epo({ xExternal: external }), pw.glsw({ xExternal: external })]) {
  const r = await outcome(() => pw.batchMonitor({ preprocessing: [pw.snv(), s] }).fit(cal));
  truth(`${s.op} in batchMonitor's preprocessing: held-out distances of every row`, !!r.value && r.value.limitQ.length === cal.rows && r.value.limitQ.every((v) => v > 0), r.error ? `${r.error.code}: ${r.error.message}` : "");
}
for (const s of [pw.osc(), pw.oplsFilter(), pw.directOrthogonalization()]) {
  const r = await outcome(async () => pw.batchMonitor({ preprocessing: [pw.snv(), s] }));
  truth(`${s.op} in batchMonitor's preprocessing: UNSUPPORTED_PIPELINE naming it`, r.error?.code === "UNSUPPORTED_PIPELINE" && r.error.message.startsWith(`${s.op} is not available in batchMonitor():`), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
}
// gridSearch, permutationTest and nestedValidate refit pls(), pcr() and mlr()
// pipelines with filters on every training fold, as crossValidate and the
// wave-7 regressors' route do: their scores are those of manual per-fold
// fits (fit on the training rows, predict the held-out ones), to 1e-12.
{
  const split = { method: "venetian", folds: 5 };
  const perFold = async (template, foldIds, data = cal) => {
    const values = new Float64Array(data.rows);
    for (let k = 0; k <= Math.max(...foldIds); k++) {
      const train = [];
      const held = [];
      foldIds.forEach((f, i) => (f === k ? held : train).push(i));
      const f = await template.fit(data.take(train));
      (await f.predict(data.take(held))).values.forEach((v, j) => (values[held[j]] = v));
      f.dispose();
    }
    return Math.sqrt(values.reduce((t, v, i) => t + (v - data.y[i]) ** 2, 0) / data.rows);
  };
  const filters = {
    osc: (k) => pw.osc({ numComponents: k }),
    opls: (k) => pw.oplsFilter({ numComponents: k }),
    epo: (k) => pw.epo({ xExternal: external, numComponents: k }),
  };
  const models = { pls: () => pw.pls({ components: 2 }), pcr: () => pw.pcr({ components: 3 }), mlr: () => pw.mlr() };
  const factory = (s) => pw.pipeline(filters[s.f](s.k), ...(s.m === "mlr" ? [pw.selectRange({ start: 1100, end: 1140 })] : []), models[s.m]());
  const grid = await outcome(() => pw.gridSearch(factory, { f: ["osc", "opls", "epo"], k: [1, 2], m: ["pls", "pcr", "mlr"] }, cal, split));
  let worst = 0;
  if (grid.value) {
    for (const row of grid.value.results) {
      if (row.status !== "passed") {
        worst = Infinity;
        continue;
      }
      const manual = await perFold(factory(row.parameters), grid.value.foldIds);
      worst = Math.max(worst, Math.abs(row.score - manual) / manual);
    }
  }
  truth(`gridSearch of pls/pcr/mlr pipelines with OSC, OPLSFilter and EPO (18 candidates): every one passed, scores = manual per-fold fits (${worst.toExponential(1)})`, worst <= 1e-12 && grid.value?.warnings.length === 0, grid.error?.message ?? JSON.stringify(grid.value?.results.filter((r) => r.status !== "passed").map((r) => r.errorMessage)));
  const foldIds = grid.value?.foldIds ?? [];
  const template = pw.pipeline(pw.oplsFilter(), pw.pls({ components: 2 }));
  const perm = await outcome(() => pw.permutationTest(template, cal, { numPermutations: 3, cv: split }));
  const manual = await perFold(template, foldIds);
  truth("permutationTest of OPLSFilter + pls(): runs, its observed RMSE = manual per-fold fits (1e-12)", !!perm.value && Math.abs(perm.value.observedStatistic - manual) <= 1e-12 * manual && perm.value.nullStatistics.every(Number.isFinite), perm.error?.message ?? `${perm.value?.observedStatistic} vs ${manual}`);
  // Each shuffle refits the filter on the shuffled responses: a supplied order gives the manual fits on the permuted y.
  const order = Array.from({ length: cal.rows }, (_, i) => (i * 7) % cal.rows);
  const one = await outcome(() => pw.permutationTest(template, cal, { permutations: [order], cv: split }));
  const shuffled = new pw.Dataset({ ...cal, y: Float64Array.from(order, (r) => cal.y[r]) });
  const manualShuffled = await perFold(template, foldIds, shuffled);
  truth("… a supplied row order: its null statistic = manual per-fold fits on the permuted responses (1e-12)", !!one.value && Math.abs(one.value.nullStatistics[0] - manualShuffled) <= 1e-12 * manualShuffled, one.error?.message ?? `${one.value?.nullStatistics[0]} vs ${manualShuffled}`);
  const nested = await outcome(() => pw.nestedValidate((train, inner) => pw.gridSearch((s) => pw.pipeline(pw.osc({ numComponents: s.k }), pw.pls({ components: 2 })), { k: [1, 2] }, train, inner), cal, { method: "venetian", folds: 4 }));
  truth("nestedValidate of a gridSearch over OSC + pls(): every row predicted, a finite score", !!nested.value && nested.value.predictions.values.every(Number.isFinite) && Number.isFinite(nested.value.score), nested.error?.message);
  // The refusal elsewhere names pipelines and workflows the filters work in.
  const elsewhere = await outcome(() => pw.plsdaPathSearch([[pw.osc()]], [1, 2], new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => (i % 2 ? "a" : "b")) }), { folds: 4 }));
  truth("the filters' refusal names the pipelines and workflows they work in", elsewhere.error?.code === "UNSUPPORTED_PIPELINE" && /work in pipelines ending with pls\(\), pcr\(\), mlr\(\), knnRegression\(\), huberPls\(\), kernelPls\(\), locallyWeightedPls\(\), lssvm\(\), sport\(\), cls\(\), pacls\(\) or another regression model of the Library, with fit, predict, crossValidate, gridSearch, permutationTest and nestedValidate/.test(elsewhere.error.message), elsewhere.error?.message);
  for (const [name, model] of [["lssvm", () => pw.lssvm({ gamma: 10 })], ["sport", () => pw.sport({ views: [[], [pw.snv()]], components: [2, 2] })]]) {
    const t = pw.pipeline(pw.osc({ numComponents: 1 }), model());
    const cv = await outcome(() => pw.crossValidate(t, cal, split));
    truth(`OSC + ${name}(): crossValidate = manual per-fold fits (1e-12)`, !!cv.value && Math.abs(cv.value.rmse - (await perFold(t, cv.value.foldIds))) <= 1e-12 * cv.value.rmse, cv.error?.message);
  }
}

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
truth("describe(): every option resolved (EPO NumComponents, XExternal, ExternalSampleIDs; GLSW Alpha 0.05, Mode, NumComponents null = all)", described[1].NumComponents === 2 && described[1].XExternal.rows === 24 && described[1].ExternalSampleIDs[0] === "C1" && described[2].Alpha === 0.05 && described[2].Mode === "single" && described[2].NumComponents === null);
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

// The filters' error mapping leaves other steps' errors as they were at
// 1b1f9f1 (code, details and message, byte for byte).
{
  const base = JSON.parse(readFileSync(root + "tools/fixtures/preprocess_error_codes.json", "utf8"));
  const now = await probes(pw, cal);
  const changed = base.probes.filter((b, k) => JSON.stringify(b) !== JSON.stringify(now[k]));
  truth(`${base.probes.length - changed.length} of ${base.probes.length} errors of other steps identical to ${base.commit} (code, details, message)`, !changed.length, changed.map((b) => `${b.name}: ${JSON.stringify(now.find((x) => x.name === b.name))}`).join("\n         "));
}
// One filter error, one code: fit, crossValidate and describe() agree.
{
  const bad = () => pw.pipeline(pw.osc({ numComponents: 1, method: "Wold" }), pw.pls({ components: 2 }));
  const r = [await outcome(() => bad().fit(cal)), await outcome(() => pw.crossValidate(bad(), cal, { folds: 5 })), await outcome(async () => bad().describe())];
  truth("a filter's option error: INVALID_OPTION (patworks:preprocessing:InvalidOption) from fit, crossValidate and describe()", r.every((x) => x.error?.code === "INVALID_OPTION" && x.error?.details?.id === "patworks:preprocessing:InvalidOption"), r.map((x) => `${x.error?.code} ${x.error?.details?.id}`).join("; "));
}
// selectSamples measures the spectra alone: steps that learn references are refused.
for (const s of [
  pw.osc({ numComponents: 1 }),
  pw.oplsFilter(),
  pw.directOrthogonalization(),
  pw.foldPLSSelector({ topK: 50 }),
  pw.intervalPLSSelector({ width: 100, components: [2, 3], maxIntervals: 2 }),
  pw.carsSelector({ numIterations: 10 }),
  pw.mcuveSelector({ topK: 40, numResamples: 20 }),
]) {
  const r = await outcome(() => pw.selectSamples(cal, { count: 20, steps: [s] }));
  truth(`selectSamples with ${s.op} in steps: INVALID_OPTION, it learns from the references`, r.error?.code === "INVALID_OPTION" && r.error.message.includes(`but ${s.op} learns from the reference values`) && r.error.message.includes("(EPO, GLSW and SPASelector, which learn no references, may stay)"), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
}
for (const s of [pw.epo({ xExternal: external, externalSampleIDs: externalLabels }), pw.glsw({ xExternal: external }), pw.spaSelector({ numVariables: 8 })]) {
  const a = await pw.selectSamples(cal, { count: 20, steps: [s] });
  const shuffled = new pw.Dataset({ ...cal, y: Float64Array.from(cal.y, (v, i) => v * 3 + i) });
  const b = await pw.selectSamples(shuffled, { count: 20, steps: [s] });
  const plain = await pw.selectSamples(cal, { count: 20 });
  truth(`selectSamples with ${s.op}: allowed, independent of the references, and not the plain selection`, JSON.stringify(a.ids) === JSON.stringify(b.ids) && JSON.stringify(a.ids) !== JSON.stringify(plain.ids));
}
// A dataset as xExternal must be on the data's axis.
{
  const ext = new pw.Dataset({ ...cal.take([0, 1, 2, 3, 4, 5]), X: Float64Array.from(external.slice(0, 6).flat()) });
  const shifted = new pw.Dataset({ ...ext, axis: Float64Array.from(ext.axis, (v) => v + 1) });
  await expectError("xExternal a dataset on another axis (fit)", () => pw.pipeline(pw.epo({ xExternal: shifted }), pw.pls({ components: 2 })).fit(cal), "AXIS_MISMATCH");
  await expectError("xReference a dataset on another axis (crossValidate)", () => pw.crossValidate(pw.pipeline(pw.glsw({ mode: "paired", xExternal: ext, xReference: shifted }), pw.pls({ components: 2 })), cal, { folds: 5 }), "AXIS_MISMATCH");
  const ok = await outcome(() => pw.pipeline(pw.epo({ xExternal: ext }), pw.pls({ components: 2 })).fit(cal));
  truth("xExternal a dataset on the data's axis fits", !ok.error, ok.error?.message);
  ok.value?.dispose();
}
// describe() keeps the nuisance matrix itself; JSON writes it in full and is checked when read back.
{
  const ext = pw.epo({ xExternal: external, externalSampleIDs: externalLabels });
  const t = pw.pipeline(pw.snv(), ext, pw.pls({ components: 4 }));
  const d = t.describe();
  truth("describe(): the step's nuisance matrix by reference (rows, cols, digest), not a copy", d[1].XExternal === ext.xExternal && d[1].XExternal.rows === 24 && d[1].XExternal.cols === cal.cols && /^x64:[0-9a-f]{16}$/.test(d[1].XExternal.digest));
  const json = JSON.stringify(d);
  const back = JSON.parse(json);
  const f1 = await t.fit(cal);
  const f2 = await pw.pipeline(...back).fit(cal);
  truth(`a recipe written as JSON (${(json.length / 1e6).toFixed(1)} MB, the values in full) refits the same model`, f1.coef.every((v, j) => v === f2.coef[j]));
  back[1].XExternal.values[5] += 1e-9;
  await expectError("a nuisance matrix read back with values that do not match its digest", () => pw.pipeline(...back).fit(cal), "INVALID_OPTION");
  f1.dispose();
  f2.dispose();
}
// PLS selectors before EPO and GLSW cut xExternal and xReference too.
for (const sel of [pw.foldPLSSelector({ topK: 120 }), pw.intervalPLSSelector({ width: 100, components: [2, 3], maxIntervals: 2 })]) {
  const template = pw.pipeline(sel, pw.glsw({ mode: "paired", xExternal: target, xReference: reference2 }), pw.epo({ xExternal: external }), pw.pls({ components: 3 }));
  const f = await template.fit(cal);
  const cols = f.filters[0].columns;
  const cut = (rows) => rows.map((r) => cols.map((j) => r[j]));
  const g = await pw.pipeline(pw.selectFeatures({ features: cols }), pw.glsw({ mode: "paired", xExternal: cut(target), xReference: cut(reference2) }), pw.epo({ xExternal: cut(external) }), pw.pls({ components: 3 })).fit(cal);
  const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
  const by = await manual(template, cal, foldsOf(cal.rows, 5));
  check(`${sel.op} before GLSW (paired) and EPO: = the filters on the selected columns (${cols.length}); CV = per-fold fits`, f.coef.length === g.coef.length && f.coef.every((v, j) => v === g.coef[j]) ? worst(Array.from(cv.predictions.values), Array.from(by)) : Infinity, 1e-10);
  f.dispose();
  g.dispose();
}
// Any selector before GLSW grouped (no xExternal): the filter still groups
// the rows by dataset.groups. The pipeline = GLSW grouped on the selected
// columns; crossValidate = per-fold fits; cv.rmsec = the all-rows fits'
// RMSE (the chain refitted on every row with the groups).
for (const sel of [pw.spaSelector({ numVariables: 12 }), pw.carsSelector({ numIterations: 12, stopIteration: 4, groupField: "pair" }), pw.mcuveSelector({ topK: 60, numResamples: 20, groupField: "pair" })]) {
  const template = (a = 3) => pw.pipeline(sel, pw.glsw({ mode: "grouped", alpha: 0.1 }), pw.pls({ components: a }));
  const fitted = await outcome(() => template().fit(groupedCal));
  if (fitted.error) {
    truth(`${sel.op} before GLSW grouped fits with the dataset's groups`, false, `${fitted.error.code}: ${fitted.error.message}`);
    continue;
  }
  const f = fitted.value;
  const cols = f.selectors[0].columns;
  const g = await pw.pipeline(pw.selectFeatures({ features: cols }), pw.glsw({ mode: "grouped", alpha: 0.1 }), pw.pls({ components: 3 })).fit(groupedCal);
  truth(`${sel.op} before GLSW grouped: = GLSW grouped on the ${cols.length} selected columns, by dataset.groups`, f.filters[0].columns.join() === cols.join() && f.coef.length === g.coef.length && f.coef.every((v, j) => v === g.coef[j]));
  const cv = await pw.crossValidate(template(), groupedCal, { method: "venetian", folds: 5 });
  const by = await manual(template(), groupedCal, foldsOf(groupedCal.rows, 5));
  check(`${sel.op} before GLSW grouped: crossValidate = per-fold fits`, worst(Array.from(cv.predictions.values), Array.from(by)), 1e-10);
  // The same computation on the same rows twice: equal to rounding.
  const rmsec = [];
  for (let a = 1; a <= 3; a++) {
    const m = await template(a).fit(groupedCal);
    const p = await m.predict(groupedCal);
    rmsec.push(Math.sqrt(p.values.reduce((s, v, i) => s + (v - groupedCal.y[i]) ** 2, 0) / groupedCal.rows));
    m.dispose();
  }
  check(`${sel.op} before GLSW grouped: cv.rmsec (1-3 LV) = the all-rows fits' RMSE`, cv.rmsec.length === 3 && cv.rmsec.every(Number.isFinite) ? Math.max(...rmsec.map((v, a) => Math.abs(cv.rmsec[a] - v) / v)) : Infinity, 1e-12);
  f.dispose();
  g.dispose();
}
// The chain bindings (one family: fitGrouped, crossValidateChainGrouped):
// group codes are one per row or an empty array for none; any other count is
// patworks:preprocessing:SampleIDsSize, from fit and cross-validation alike.
{
  const X = Float64Array.from(cal.X.subarray(0, 12 * cal.cols));
  const y = Float64Array.from(cal.y.subarray(0, 12));
  const none = [new Float64Array(0), new Uint32Array(0)];
  const folds = Uint32Array.from({ length: 12 }, (_, i) => i % 3);
  const ids = [];
  for (const [steps, codes] of [
    ['[{"step":"SNV"}]', Uint32Array.from({ length: 7 }, (_, i) => i)],
    ['[{"step":"CARSSelector","NumIterations":5,"GroupField":"group"}]', Uint32Array.from({ length: 7 }, (_, i) => i)],
    ['[{"step":"CARSSelector","NumIterations":5,"GroupField":"group"}]', new Uint32Array(0)],
  ]) {
    for (const run of [
      () => extra.SupervisedPreprocessor.fitGrouped(steps, X, y, 12, cal.cols, new Float64Array(0), codes, ...none).free(),
      () => extra.crossValidateChainGrouped(steps, "pls", X, y, 12, cal.cols, new Float64Array(0), codes, ...none, folds, 1, true, false),
    ]) {
      try {
        run();
        ids.push("no error");
      } catch (error) {
        ids.push(idOf(error));
      }
    }
  }
  const expected = [...Array(4).fill("patworks:preprocessing:SampleIDsSize"), "patworks:featureSelection:CARSGroups", "patworks:featureSelection:CARSGroups"];
  truth("chain bindings: 7 codes for 12 rows are SampleIDsSize (fit, CV); an empty array is no groups (CARSGroups)", JSON.stringify(ids) === JSON.stringify(expected), JSON.stringify(ids));
  truth("one chain binding family: select2's SupervisedPreprocessor.fit and crossValidateChain are gone", typeof extra.SupervisedPreprocessor.fit === "undefined" && typeof extra.crossValidateChain === "undefined");
}
// A filter that leaves no variation is refused before a model fits rounding noise.
{
  const dup = new pw.Dataset({ ...cal.take([0, 1, 2, 3, 4, 5]), X: Float64Array.from(Array.from({ length: 6 }, (_, i) => Array.from(cal.X.subarray((i % 2) * cal.cols, (i % 2 + 1) * cal.cols))).flat()) });
  await expectError("directOrthogonalization on two distinct spectra", () => pw.pipeline(pw.directOrthogonalization(), pw.pls({ components: 1 })).fit(dup), "COMPONENTS_UNAVAILABLE", "patworks:preprocessing:NoVariationLeft");
}
// Faithfulness corrections: Fearn beyond rank(Z), EPO's text labels, GLSW's empty blocks.
{
  const rnd = (n, p, seed) => Array.from({ length: n }, (_, i) => Array.from({ length: p }, (_, j) => Math.sin(seed + 12.9898 * (i * p + j + 1)) * 43758.5453 % 1));
  const X = rnd(10, 50, 1);
  const y = X.map((r) => 2 * r[0] + r[3]);
  const fearn = (k) => outcome(() => rawFit({ step: { step: "OSC", Method: "fearn", NumComponents: k }, X, Y: y.map((v) => [v]) }));
  const r9 = await fearn(9);
  truth("Fearn with more components than rank(Z) (9 of 8): TooManyComponents naming the rank", idOf(r9.error) === "patworks:preprocessing:TooManyComponents" && /finds 8 directions/.test(r9.error.message), r9.error?.message);
  const ext = rnd(6, 50, 2);
  const removed = async (ids) => JSON.parse(rawFit({ step: { step: "EPO", NumComponents: 3, XExternal: ext, ExternalSampleIDs: ids }, X: rnd(20, 50, 3) }).info).numRemoved;
  truth("EPO: missing text labels stay apart (1 direction), missing numbers merge (2)", (await removed(["a", "a", "b", null, null, "c"])) === 1 && (await removed([1, 1, 2, null, null, 3])) === 2);
  await expectError("GLSW with an empty xExternal (mustBeNonempty)", () => pw.pipeline(pw.glsw({ xExternal: [] }), pw.pls({ components: 2 })).fit(cal), "INVALID_OPTION", "patworks:preprocessing:InvalidOption");
}
// Warnings name the filter once; gridSearch ranks filter candidates with the others.
{
  const f = await pw.pipeline(pw.epo({ xExternal: external.slice(0, 3), externalSampleIDs: ["a", "b", "c"] }), pw.pls({ components: 2 })).fit(cal);
  truth("a warning names its filter once", f.warnings.length === 1 && f.warnings[0].startsWith("EPO: every group") && !f.warnings[0].startsWith("EPO: EPO"), JSON.stringify(f.warnings));
  f.dispose();
  const g = await pw.gridSearch((s) => pw.pipeline(...(s.f ? [pw.osc({ numComponents: 1 })] : [pw.snv()]), pw.pls({ components: 2 })), { f: [true, false] }, cal, { folds: 5 });
  const cvOsc = await pw.crossValidate(pw.pipeline(pw.osc({ numComponents: 1 }), pw.pls({ components: 2 })), cal, { folds: 5 });
  truth(
    "gridSearch mixing filter and other candidates: both ranked, the filter candidate's score is crossValidate's RMSECV at 2 LV (1e-12), no warning",
    g.results.every((r) => r.status === "passed" && r.rank !== null) && Math.abs(g.results[0].score - cvOsc.rmsecv[1]) <= 1e-12 * cvOsc.rmsecv[1] && g.warnings.length === 0,
    JSON.stringify([g.results.map((r) => [r.status, r.score]), cvOsc.rmsecv[1], g.warnings]),
  );
  g.bestEstimator?.dispose();
}
// Negative zero: JSON writes -0 as 0, so a nuisance matrix holds +0 (its
// digest then holds for the values read back). -0 comes from fixed-decimal
// exports ("-0.0000") read with fromCSV.
{
  const rows = external.slice(0, 6).map((r, i) => r.map((v, j) => (j % 9 === i ? -0 : v)));
  const lines = ["id," + Array.from(cal.axis).join(","), ...rows.map((r, i) => `n${i},` + r.map((v, j) => (j === 3 ? "-0.0000" : v.toFixed(6))).join(","))];
  const csv = pw.datasets.fromCSV(lines.join("\n"));
  truth("fromCSV keeps '-0.0000' as -0 (the case below)", Object.is(csv.X[3], -0));
  for (const [label, s] of [
    ["EPO, rows with -0", pw.epo({ xExternal: rows })],
    ["GLSW paired, rows with -0", pw.glsw({ mode: "paired", xExternal: rows, xReference: rows.map((r) => r.map((v) => -v)) })],
    ["EPO, a fromCSV dataset with -0.0000", pw.epo({ xExternal: csv })],
  ]) {
    const t = pw.pipeline(s, pw.pls({ components: 3 }));
    const m = t.describe()[0].XExternal;
    const back = JSON.parse(JSON.stringify(t.describe()));
    const r1 = await outcome(() => t.fit(cal));
    const r2 = await outcome(() => pw.pipeline(...back).fit(cal));
    truth(`${label}: held as +0, and its recipe read back from JSON refits the same model`, !m.values().some((v) => Object.is(v, -0)) && !r1.error && !r2.error && r1.value.coef.every((v, j) => Object.is(v, r2.value.coef[j])), r2.error?.message ?? r1.error?.message);
    r1.value?.dispose();
    r2.value?.dispose();
  }
}
// Nuisance spectra are numbers: null, text and booleans are refused, not
// turned into numbers (patworks.internal.matrix: mustBeNumeric, mustBeFinite).
{
  const row = (v) => { const r = external[0].slice(); r[2] = v; return r; };
  for (const [label, value] of [
    ["a null in a row (NaN through JSON)", [external[1], row(null)]],
    ["a numeric string in a row", [row("1.5")]],
    ["an empty string in a row", [row("")]],
    ["a boolean in a row", [row(true)]],
    ["NaN in a row", [row(NaN)]],
    ["a null in one flat row", row(null)],
    ["a null in a short flat row", [1, null, 3]],
    ["a row beside a number", [external[0], 3]],
    ["{ rows, cols, values } with a null", { rows: 1, cols: 3, values: [1, null, 3] }],
  ]) {
    for (const f of [pw.epo, pw.glsw]) await expectError(`${f.name}() xExternal with ${label}`, () => f({ xExternal: value }), "INVALID_OPTION");
  }
  // A DataView is a view without a length: not a list of numbers.
  const view = new DataView(Float64Array.from(external[0]).buffer);
  for (const [label, value] of [
    ["a bare DataView", view],
    ["a DataView as a row", [view]],
    ["a DataView beside a row", [external[0], view]],
    ["{ rows, cols, values } with a DataView", { rows: 1, cols: external[0].length, values: view }],
  ]) {
    for (const f of [pw.epo, pw.glsw]) await expectError(`${f.name}() xExternal with ${label}`, () => f({ xExternal: value }), "INVALID_OPTION");
  }
  // A dataset with NaN or Inf (fromCSV of "NaN", "" or "Inf" cells) is
  // refused when the step is built, naming the first such value.
  for (const cell of ["NaN", "", "Inf", "-Inf"]) {
    const lines = ["id," + Array.from(cal.axis).join(","), ...external.slice(0, 3).map((r, i) => `n${i},` + r.map((v, j) => (i === 1 && j === 3 ? cell : v.toFixed(6))).join(","))];
    const ds = pw.datasets.fromCSV(lines.join("\n"));
    for (const f of [pw.epo, pw.glsw]) {
      const r = await outcome(async () => f({ xExternal: ds }));
      truth(`${f.name}() xExternal a dataset with "${cell}" in row 1, variable 3: INVALID_OPTION when built, naming them`, r.error?.code === "INVALID_OPTION" && new RegExp(`^xExternal of ${f.name}\\(\\): the dataset has a non-finite value \\((NaN|-?Infinity)\\) in row 1 \\(0-based; id n1\\), variable 3 \\(0-based; axis ${cal.axis[3]}\\)`).test(r.error.message), r.error ? r.error.message : "no error");
    }
  }
  const r = await outcome(async () => pw.glsw({ mode: "paired", xExternal: [[1, 2]], xReference: [[1, "2"]] }));
  truth("the refusal names the option and asks for finite numbers", r.error?.code === "INVALID_OPTION" && /^xReference of glsw\(\) must be a dataset or a list of spectra \(rows of finite numbers, all of one length\)\.$/.test(r.error.message), r.error?.message);
}
// fitted.warnings reads the filters' warnings alone, not fitted.filters
// (whose JSON holds every fitted vector: hundreds of MB at the glucose shape).
{
  const proto = extra.SupervisedPreprocessor.prototype;
  const getter = Object.getOwnPropertyDescriptor(proto, "filters");
  let reads = 0;
  Object.defineProperty(proto, "filters", { ...getter, get() { reads++; return getter.get.call(this); } });
  try {
    const f = await pw.pipeline(pw.epo({ xExternal: external.slice(0, 3), externalSampleIDs: ["a", "b", "c"] }), pw.pls({ components: 2 })).fit(cal);
    const before = reads;
    const k = f.filters.length;
    truth("a fit and its fitted.warnings never read the filters' full JSON (fitted.filters does)", before === 0 && f.warnings.length === 1 && k === 1 && reads > 0, `reads: ${before} then ${reads}`);
    f.dispose();
  } finally {
    Object.defineProperty(proto, "filters", getter);
  }
}
// SingletonGroups counts labels as MATLAB's unique: each missing label alone.
{
  const warns = async (ids) => {
    const f = await pw.pipeline(pw.epo({ xExternal: external.slice(0, ids.length), externalSampleIDs: ids }), pw.pls({ components: 2 })).fit(cal);
    const w = f.warnings.some((x) => x.includes("SingletonGroups"));
    f.dispose();
    return w;
  };
  const cases = [[["a", "b", null, null], true], [["a", null, null], true], [["a", "a", null], false], [["a", "a", null, null], false], [[1, 2, null, null], true], [[1, 1, null], false]];
  const got = [];
  for (const [ids] of cases) got.push(await warns(ids));
  truth("EPO SingletonGroups with missing labels (text and numbers) as MATLAB's unique", cases.every(([, w], k) => got[k] === w), JSON.stringify(got));
}
// GLSW with a tiny Alpha on every direction (the default) leaves nothing: the refusal says to raise Alpha or shrink fewer directions.
{
  const r = await outcome(() => pw.pipeline(pw.glsw({ alpha: 1e-11 }), pw.pls({ components: 1 })).fit(cal));
  truth("GLSW with Alpha 1e-11: NoVariationLeft (COMPONENTS_UNAVAILABLE) advising a larger Alpha", r.error?.code === "COMPONENTS_UNAVAILABLE" && r.error?.details?.id === "patworks:preprocessing:NoVariationLeft" && /Use a larger Alpha or fewer components\./.test(r.error.message), r.error?.message);
}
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
