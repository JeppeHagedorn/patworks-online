#!/usr/bin/env node
// The wave-7 scalers, row normalisers and fixed baselines, normalizationReport,
// GroupCenter and FittedImputer through the public API (web/patworks.js) on
// the built WebAssembly modules:
//
// 1. every PATworks case of crates/patworks-core/tests/fixtures/scalers_patworks.json
//    (tools/extract_scalers_fixtures.py: the values, error identifiers and
//    properties PATworks' MATLAB tests assert, and its chemotools and
//    scikit-learn oracles), with the tests' own tolerances;
// 2. the independent NumPy reference scalers_reference.json
//    (tools/make_scalers_reference.py) on beer spectra: every step fitted on the
//    calibration rows and applied to test rows, the reports, GroupCenter and
//    FittedImputer to 1e-12 max(1, |value|), and the RMSECV of scaler + PLS
//    (the scaler refitted in every training fold) to 1e-9 relative;
// 3. the API's own contract: options, fold-local refits, recipes, disposal.
//
//   node tools/check_scalers.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const patworks = JSON.parse(readFileSync(fixtures + "scalers_patworks.json", "utf8"));
const reference = JSON.parse(readFileSync(fixtures + "scalers_reference.json", "utf8"));
const beerJson = JSON.parse(readFileSync(root + "web/data/beer.json", "utf8"));
const beer = pw.datasets.fromJSON(beerJson);

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const num = (v) => (v === null ? NaN : v === "Infinity" ? Infinity : v);
const flat = (value) => (Array.isArray(value) ? value.flat(Infinity).map(num) : [num(value)]);
const shape = (m) => [m.length, Array.isArray(m[0]) ? m[0].length : 1];
/** Largest |difference| when every element is within tol(expected), else Infinity. */
const worstDifference = (actual, expected, tol) => {
  if (actual.length !== expected.length) return Infinity;
  let worst = 0;
  for (let k = 0; k < expected.length; k++) {
    const [a, e] = [actual[k], expected[k]];
    if (Number.isNaN(e)) {
      if (!Number.isNaN(a)) return Infinity;
      continue;
    }
    const d = Math.abs(a - e);
    if (!(d <= tol(e))) return Infinity;
    worst = Math.max(worst, d);
  }
  return worst;
};
/** Largest |difference| / max(1, |expected|) when every one is within 1e-12, else Infinity. */
const worstScaled = (actual, expected) => {
  if (actual.length !== expected.length) return Infinity;
  let worst = 0;
  for (let k = 0; k < expected.length; k++) {
    const [a, e] = [actual[k], expected[k]];
    if (Number.isNaN(e)) {
      if (!Number.isNaN(a)) return Infinity;
      continue;
    }
    const d = Math.abs(a - e) / Math.max(1, Math.abs(e));
    if (!(d <= 1e-12)) return Infinity;
    worst = Math.max(worst, d);
  }
  return worst;
};
const absolute = (t) => () => t;
const scaled = (e) => 1e-12 * Math.max(1, Math.abs(e));
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
const hasId = (error, id) => error?.details?.id === id || error?.message?.includes(`(${id})`);
const shown = (error) => (error ? `${error.code}: ${error.message}` : "no error");
/** A dataset of a fixture matrix (NaN allowed), axis 0..cols-1 unless given. */
const datasetOf = (matrix, prefix, { axis, y, groups } = {}) => {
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
/** A port step from a fixture specification ({ step, ...PATworks options }). */
const stepOf = ({ step, ...options }) => pw.step(step, options);

// ------------------------------------------------------------ 1. PATworks
console.log(
  `PATworks ${patworks.patworksCommit.slice(0, 7)}: ${patworks.steps.length} step, ${patworks.reports.length} report, ` +
    `${patworks.groupCenter.length} GroupCenter, ${patworks.imputer.length} FittedImputer cases\n`,
);
console.log("  steps:");
let worstStep = 0;
for (const c of patworks.steps) {
  const at = c.error?.at;
  // A dataset always has an axis (0..p-1 here), so "data without an axis"
  // (PositionUnits "axis" refused with NoAxis) is checked natively only.
  if (c.error?.id === "patworks:preprocessing:NoAxis" && !c.axis) {
    console.log(`    skip ${c.name} (a dataset always has an axis; tests/scalers_reference.rs checks it)`);
    continue;
  }
  const run = await outcome(async () => {
    const step = stepOf(c.step);
    pw.resolveSteps([step]); // the start module parses every step
    const fitted = await pw.fitSteps([step], datasetOf(c.X, "F", { axis: c.axis }));
    try {
      return { fitted, out: await fitted.transform(datasetOf(c.query ?? c.X, "Q", { axis: c.axis })), train: await fitted.transform(datasetOf(c.X, "F", { axis: c.axis })) };
    } finally {
      fitted.dispose();
    }
  });
  if (at) {
    check(`${c.name}: ${c.error.id} at ${at}`, hasId(run.error, c.error.id), shown(run.error));
    continue;
  }
  if (run.error) {
    check(c.name, false, shown(run.error));
    continue;
  }
  const { out, train } = run.value;
  const cols = out.cols;
  let d = 0;
  if (c.Y) {
    const rows = c.rowsChecked ?? c.Y.map((_, i) => i);
    const actual = rows.flatMap((i) => Array.from(out.X.subarray(i * cols, (i + 1) * cols)));
    d = Math.max(d, worstDifference(actual, flat(c.Y), absolute(c.absTol)));
  }
  if (c.trainExpected) d = Math.max(d, worstDifference(Array.from(train.X), flat(c.trainExpected), absolute(c.absTol)));
  for (const p of c.properties ?? []) {
    const column = (j) => Array.from({ length: out.rows }, (_, i) => out.X[i * cols + j]);
    if (p.kind === "blockVariance") {
      const total = p.columns.reduce((sum, j) => {
        const v = column(j);
        const m = v.reduce((a, b) => a + b, 0) / v.length;
        return sum + v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1);
      }, 0);
      if (!(Math.abs(total - p.value) <= p.absTol)) d = Infinity;
    } else if (p.kind === "zeroColumn" && !column(p.column).every((v) => v === 0)) d = Infinity;
  }
  check(c.name, d !== Infinity, `beyond AbsTol ${c.absTol}`);
  if (d !== Infinity) worstStep = Math.max(worstStep, d);
}
console.log(`    worst |difference| over the step cases: ${worstStep.toExponential(2)}`);

console.log("  crossValidate refits PQN on each training fold:");
for (const c of patworks.crossValidation) {
  const data = datasetOf(c.X, "R", { y: c.y });
  const template = pw.pipeline(...c.steps.map(stepOf), pw.pls({ components: c.components }));
  const cv = await pw.crossValidate(template, data, { method: "contiguous", folds: 2 });
  // Manual fold fits: the pipeline fitted on each training fold alone predicts its held-out rows.
  const manual = new Float64Array(data.rows);
  for (const k of [0, 1]) {
    const train = data.take(c.folds.flatMap((f, i) => (f !== k ? [i] : [])));
    const held = c.folds.flatMap((f, i) => (f === k ? [i] : []));
    const fitted = await template.fit(train);
    const p = await fitted.predict(data.take(held));
    held.forEach((i, j) => (manual[i] = p.values[j]));
    fitted.dispose();
  }
  check(`${c.name}: contiguous folds are PATworks' FoldIDs`, JSON.stringify(cv.foldIds) === JSON.stringify(c.folds), JSON.stringify(cv.foldIds));
  check(
    `${c.name}: out-of-fold predictions = fits on each training fold alone`,
    worstDifference(Array.from(cv.predictions.values), Array.from(manual), absolute(1e-12)) !== Infinity,
    `${Array.from(cv.predictions.values)} vs ${Array.from(manual)}`,
  );
  // (The fold references PATworks asserts are checked natively: tests/scalers_reference.rs.)
}

console.log("  normalizationReport:");
let worstReport = 0;
for (const c of patworks.reports) {
  const fitOn = datasetOf(c.fit, "F", { axis: c.axis ? c.axis : undefined });
  const scans = datasetOf(c.X, "S", { axis: c.axis });
  const options = { fitOn, ...(c.step !== undefined ? { step: c.step } : {}) };
  if (c.options?.scanIds) options.scanIds = c.options.scanIds;
  if (c.options?.absDivisorLimits) options.absDivisorLimits = c.options.absDivisorLimits.map((v) => (v === null ? Infinity : v));
  const run = await outcome(() =>
    c.error === "patworks:preprocessing:NormalizationAxis"
      ? pw.normalizationReport(c.steps.map(stepOf), datasetOf(c.X, "S", { axis: c.axis }), { fitOn: datasetOf(c.fit, "F", { axis: c.axis }) })
      : pw.normalizationReport(c.steps.map(stepOf), c.axisUnit ? new pw.Dataset({ ...scans, axisUnit: c.axisUnit }) : scans, options),
  );
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), shown(run.error));
    continue;
  }
  if (run.error) {
    check(c.name, false, shown(run.error));
    continue;
  }
  const r = run.value;
  const e = c.expect;
  const tol = absolute(c.absTol);
  const problems = [];
  const pick = (values, key, rowsKey) => {
    const want = flat(e[key]);
    const rows = e[rowsKey] ?? want.map((_, i) => i);
    return worstDifference(rows.map((i) => values[i]), rows.map((i) => want[i]), key === "rawDivisor" && e.rawDivisorTol ? absolute(e.rawDivisorTol) : tol);
  };
  let d = 0;
  if (e.divisor) d = Math.max(d, pick(r.scans.map((s) => s.divisor), "divisor", "divisorRows"));
  if (e.rawDivisor) d = Math.max(d, pick(r.scans.map((s) => s.rawDivisor), "rawDivisor", "rawDivisorRows"));
  if (d === Infinity) problems.push(`divisors ${JSON.stringify(r.scans.map((s) => [s.rawDivisor, s.divisor]))}`);
  if (e.needsReview && JSON.stringify(r.scans.map((s) => s.needsReview)) !== JSON.stringify(e.needsReview)) problems.push("needsReview");
  if (e.bandSet && JSON.stringify(r.scans.map((s) => s.bandSet)) !== JSON.stringify(e.bandSet)) problems.push("bandSet");
  if (e.scanIds && JSON.stringify(r.scans.map((s) => s.scanId)) !== JSON.stringify(e.scanIds)) problems.push("scanIds");
  if (e.bandSetIndices && JSON.stringify(r.bandSets.map((b) => b.indices)) !== JSON.stringify(e.bandSetIndices)) problems.push("band sets");
  if (e.bandSetCoordinates && JSON.stringify(r.bandSets.map((b) => Array.from(b.coordinates))) !== JSON.stringify(e.bandSetCoordinates)) problems.push("coordinates");
  if (e.bandSetWeights && JSON.stringify(r.bandSets.map((b) => Array.from(b.weights))) !== JSON.stringify(e.bandSetWeights)) problems.push("weights");
  if (e.xAxisUnits && r.xAxisUnits !== e.xAxisUnits) problems.push("units");
  if (e.scanBandIndices && JSON.stringify(r.scans.map((s) => r.bandSets[s.bandSet - 1].indices)) !== JSON.stringify(e.scanBandIndices)) problems.push("scan band sets");
  for (const [i, a] of Object.entries(e.action ?? {})) if (r.scans[i].action !== a) problems.push(`action ${i}: ${r.scans[i].action}`);
  for (const [i, t] of Object.entries(e.reasonContains ?? {})) if (!r.scans[i].reason.includes(t)) problems.push(`reason ${i}`);
  const p = r.transformed.cols;
  const row = (i) => Array.from(r.transformed.X.subarray(i * p, (i + 1) * p));
  for (const i of e.rowsNaN ?? []) if (!row(i).every(Number.isNaN)) problems.push(`row ${i} not NaN`);
  for (const i of e.rowsEqualInput ?? []) if (JSON.stringify(row(i)) !== JSON.stringify(flat(c.X[i]))) problems.push(`row ${i} changed`);
  for (const [i, v] of Object.entries(e.Yrows ?? {})) if (worstDifference(row(Number(i)), flat(v), tol) === Infinity) problems.push(`Y row ${i}`);
  if (e.Y && worstDifference(Array.from(r.transformed.X), flat(e.Y), tol) === Infinity) problems.push("Y");
  if (e.sameAsTransform || e.transformError) {
    const fitted = await outcome(async () => {
      const f = await pw.fitSteps(c.steps.map(stepOf), fitOn);
      try {
        return await f.transform(scans);
      } finally {
        f.dispose();
      }
    });
    if (e.transformError && !hasId(fitted.error, e.transformError)) problems.push(`transform should fail with ${e.transformError}: ${shown(fitted.error)}`);
    // fitSteps transforms its calibration rows too (PATworks' fit does not): a
    // calibration row the step refuses would stop it, so only compare when it ran.
    if (e.sameAsTransform && (fitted.error || worstDifference(Array.from(r.transformed.X), Array.from(fitted.value.X), tol) === Infinity)) {
      problems.push(`report Y differs from transform ${shown(fitted.error)}`);
    }
  }
  if (e.rowAlone !== undefined) {
    const one = await pw.normalizationReport(c.steps.map(stepOf), scans.take([e.rowAlone]), options.step !== undefined ? { fitOn, step: options.step } : { fitOn });
    if (worstDifference([one.scans[0].divisor], [r.scans[e.rowAlone].divisor], tol) === Infinity) problems.push("row alone");
  }
  check(c.name, !problems.length, problems.join("; "));
  if (d !== Infinity) worstReport = Math.max(worstReport, d);
}

console.log("  GroupCenter:");
for (const c of patworks.groupCenter) {
  const template = pw.groupCenter(c.options);
  const data = datasetOf(c.X, "G");
  if (c.folds) {
    let ok = true;
    for (const [k, means] of c.foldMeans.entries()) {
      const rows = c.folds.flatMap((f, i) => (f !== k ? [i] : []));
      const fitted = await template.fit(data.take(rows), { groups: rows.map((i) => c.groups[i]) });
      ok &&= worstDifference(Array.from(fitted.groupMeans), flat(means), absolute(1e-15)) !== Infinity;
      fitted.dispose();
    }
    check(`${c.name}: group means of each training fold`, ok);
    continue;
  }
  const run = await outcome(async () => {
    const fitted = await template.fit(data, { groups: c.groups });
    const query = datasetOf(c.query, "Q");
    const out = await fitted.transform(query, c.queryGroups ? { groups: c.queryGroups } : {});
    const back = await fitted.inverseTransform(out, c.queryGroups ? { groups: c.queryGroups } : {});
    return { fitted, out, back };
  });
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), shown(run.error));
    continue;
  }
  if (run.error) {
    check(c.name, false, shown(run.error));
    continue;
  }
  const { fitted, out, back } = run.value;
  let ok = worstDifference(Array.from(out.X), flat(c.Y), absolute(c.absTol)) !== Infinity;
  ok &&= worstDifference(Array.from(back.X), flat(c.query), absolute(1e-12)) !== Infinity;
  if (c.state) {
    ok &&= worstDifference(Array.from(fitted.centroid), c.state.centroid, absolute(0)) !== Infinity;
    ok &&= worstDifference(Array.from(fitted.scale), c.state.scale, absolute(c.state.scaleTol)) !== Infinity;
  }
  check(c.name, ok);
  fitted.dispose();
}

console.log("  FittedImputer:");
for (const c of patworks.imputer) {
  const run = await outcome(async () => {
    const fitted = await pw.fittedImputer(c.options).fit(datasetOf(c.X, "M", { axis: c.axis }));
    return { fitted, out: await fitted.transform(datasetOf(c.query, "Q", { axis: c.axis })) };
  });
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), shown(run.error));
    continue;
  }
  if (run.error) {
    check(c.name, false, shown(run.error));
    continue;
  }
  let ok = worstDifference(Array.from(run.value.out.X), flat(c.Y), absolute(c.absTol)) !== Infinity;
  if (c.statistics) ok &&= worstDifference(Array.from(run.value.fitted.statistics), c.statistics, absolute(0)) !== Infinity;
  check(c.name, ok);
  run.value.fitted.dispose();
}

// ------------------------------------------------------------ 2. independent reference
console.log(`\nIndependent NumPy reference (${reference.steps.length} steps, ${reference.reports.length} reports, ${reference.crossValidation.length} cross-validations):`);
const window = (dataset, rows) => {
  const sub = dataset.window(beer.axis[300], beer.axis[359]);
  return rows ? sub.take(rows) : sub;
};
const cal = window(beer.role("calibration"));
const test = window(beer.role("test"), [0, 1, 2, 3, 4]);
check("beer window: 60 variables, 1000-1118 nm", cal.cols === 60 && cal.axis[0] === 1000 && test.rows === 5);
const plainAxis = (d) => new pw.Dataset({ ...d, axis: Float64Array.from({ length: d.cols }, (_, j) => j) });
/** The fit and apply datasets with a case's `columns` replaced ({ j: { fit, test } }). */
const withColumns = (c, [fitOn, apply]) => {
  if (!c.columns) return [fitOn, apply];
  const [a, b] = [Float64Array.from(fitOn.X), Float64Array.from(apply.X)];
  for (const [j, v] of Object.entries(c.columns)) {
    v.fit.forEach((x, i) => (a[i * fitOn.cols + Number(j)] = x));
    v.test.forEach((x, i) => (b[i * apply.cols + Number(j)] = x));
  }
  return [new pw.Dataset({ ...fitOn, X: a }), new pw.Dataset({ ...apply, X: b })];
};
let worstRef = 0;
{
  let ok = 0;
  for (const c of reference.steps) {
    // Steps that read positions get the beer axis; the others an index axis (no difference for them).
    const [fitOn, apply] = withColumns(c, c.axis ? [cal, test] : [plainAxis(cal), plainAxis(test)]);
    const run = await outcome(async () => {
      const fitted = await pw.fitSteps([stepOf(c.step)], fitOn);
      try {
        return await fitted.transform(apply);
      } finally {
        fitted.dispose();
      }
    });
    const d = run.error ? Infinity : worstScaled(Array.from(run.value.X), flat(c.expected));
    if (d === Infinity) check(c.name, false, shown(run.error));
    else {
      ok++;
      worstRef = Math.max(worstRef, d);
    }
  }
  check(`${ok} of ${reference.steps.length} steps within 1e-12 max(1, |value|) (worst ${worstRef.toExponential(2)} of max(1, |value|))`, ok === reference.steps.length);
}
{
  // axes "beer": the window's nm axis; "index" or absent: 0..59 (no axis).
  const scansOn = { beer: datasetOf(reference.reportX, "S", { axis: cal.axis }), index: datasetOf(reference.reportX, "S") };
  const fitsOn = { beer: cal, index: plainAxis(cal) };
  let ok = 0;
  let worst = 0;
  for (const c of reference.reports) {
    const scans = scansOn[c.axes?.scans ?? "index"];
    const fitOn = fitsOn[c.axes?.fit ?? "index"];
    const options = { fitOn, step: c.step ?? 0, ...(c.absDivisorLimits ? { absDivisorLimits: c.absDivisorLimits.map((v) => (v === null ? Infinity : v)) } : {}) };
    const run = await outcome(() => pw.normalizationReport(c.steps.map(stepOf), scans, options));
    if (run.error) {
      check(c.name, false, shown(run.error));
      continue;
    }
    const r = run.value;
    const rows = c.rows ?? c.divisor.map((_, i) => i);
    const p = r.transformed.cols;
    let d = 0;
    const problems = [];
    for (const i of rows) {
      d = Math.max(d, worstScaled([r.scans[i].divisor, r.scans[i].rawDivisor], [num(c.divisor[i]), num(c.rawDivisor[i])]));
      d = Math.max(d, worstScaled(Array.from(r.transformed.X.subarray(i * p, (i + 1) * p)), flat(c.Y[i])));
      if (r.scans[i].action !== c.action[i]) problems.push(`action ${i}: ${r.scans[i].action}`);
      if (r.scans[i].needsReview !== c.needsReview[i]) problems.push(`needsReview ${i}: ${r.scans[i].reason}`);
      if (c.reason[i] !== null && r.scans[i].reason !== c.reason[i]) problems.push(`reason ${i}: "${r.scans[i].reason}"`);
    }
    if (c.bandSetIndices && JSON.stringify(r.bandSets.map((b) => b.indices)) !== JSON.stringify(c.bandSetIndices)) problems.push("band sets");
    if (d === Infinity) problems.push("values");
    if (problems.length) check(c.name, false, problems.join("; "));
    else {
      ok++;
      worst = Math.max(worst, d);
    }
  }
  check(`${ok} of ${reference.reports.length} reports: divisors, actions, reasons, review flags and outputs (worst ${worst.toExponential(2)} of max(1, |value|))`, ok === reference.reports.length);
}
{
  let ok = 0;
  for (const c of reference.groupCenter) {
    const fitted = await pw.groupCenter(c.options).fit(cal, { groups: c.groups });
    const out = await fitted.transform(test, { groups: c.testGroups });
    const d = Math.max(
      worstDifference(Array.from(out.X), flat(c.expected), scaled),
      worstDifference(Array.from(fitted.groupMeans), flat(c.groupMeans), scaled),
      worstDifference(Array.from(fitted.scale), flat(c.scale), scaled),
    );
    if (d === Infinity) check(c.name, false);
    else ok++;
    fitted.dispose();
  }
  for (const c of reference.imputer) {
    const fitData = new pw.Dataset({ ...cal, X: Float64Array.from(flat(c.fit)) });
    const testData = new pw.Dataset({ ...test, X: Float64Array.from(flat(c.test)) });
    const fitted = await pw.fittedImputer(c.options).fit(fitData);
    const out = await fitted.transform(testData);
    let d = worstDifference(Array.from(out.X), flat(c.expected), scaled);
    if (c.statistics) d = Math.max(d, worstDifference(Array.from(fitted.statistics), flat(c.statistics), scaled));
    if (d === Infinity) check(c.name, false);
    else ok++;
    fitted.dispose();
  }
  const total = reference.groupCenter.length + reference.imputer.length;
  check(`${ok} of ${total} GroupCenter and FittedImputer cases within 1e-12 max(1, |value|)`, ok === total);
}
{
  const full = beer.role("calibration");
  let worst = 0;
  for (const c of reference.crossValidation) {
    const t0 = performance.now();
    const cv = await pw.crossValidate(pw.pipeline(...c.steps.map(stepOf), pw.pls({ components: 5 })), full, { method: "venetian", folds: 5 });
    const ms = performance.now() - t0;
    const d = worstDifference(Array.from(cv.rmsecv), c.rmsecv, (e) => 1e-9 * e);
    check(`${c.name}: RMSECV 1-5 LV within 1e-9 relative (${ms.toFixed(0)} ms)`, d !== Infinity, `${Array.from(cv.rmsecv)} vs ${c.rmsecv}`);
    if (d !== Infinity) worst = Math.max(worst, ...Array.from(cv.rmsecv, (v, a) => Math.abs(v - c.rmsecv[a]) / c.rmsecv[a]));
  }
  console.log(`    worst relative RMSECV difference: ${worst.toExponential(2)}`);
}

// ------------------------------------------------------------ 3. API contract
console.log("\nAPI:");
{
  const resolved = pw.resolveSteps([pw.minMaxScale(), pw.pqn({ variables: [1, 2] }), pw.referenceBaseline()]);
  check("resolveSteps writes every default", resolved[0].FeatureRange?.[1] === 1 && resolved[0].Clip === false && resolved[1].InitialNormalization === "l1" && resolved[2].ScaleReference === false,
    JSON.stringify(resolved));
  const typo = await outcome(() => pw.fitSteps([pw.vastScale({ scale: "rms" })], cal));
  check("an unknown option is refused", typo.error?.code === "INVALID_STEP" || typo.error?.code === "INVALID_OPTION", shown(typo.error));
  const casing = await outcome(() => pw.fitSteps([pw.vastScale({ scaling: "RMS" })], cal));
  check("text values are case sensitive, as PATworks' mustBeMember", Boolean(casing.error), shown(casing.error));
  const bad = await outcome(() => pw.fitSteps([pw.minMaxScale({ featureRange: [2, 1] })], cal));
  check("featureRange must increase (patworks:preprocessing:InvalidRange)", hasId(bad.error, "patworks:preprocessing:InvalidRange"), shown(bad.error));
  const flatRow = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, k) => (k < 60 ? 0.5 : v)) });
  const flatError = await outcome(() => pw.preprocess(flatRow, [pw.subsetSNV()]));
  check("a flat spectrum names its row (ZeroNormalizationScale)", hasId(flatError.error, "patworks:preprocessing:ZeroNormalizationScale") && flatError.error.message.includes(test.ids[0]), shown(flatError.error));
  const zeros = await pw.preprocess(flatRow, [pw.subsetSNV({ zeroScale: "zero" })]);
  check('zeroScale "zero" returns zeros for it', zeros.X.subarray(0, 60).every((v) => v === 0));
  const describe = pw.pipeline(pw.blockScale({ variableGroups: Array.from({ length: 60 }, (_, j) => (j < 30 ? "a" : "b")) }), pw.pls({ components: 2 })).describe();
  check("a pipeline's describe() resolves the step (start module)", describe[0].op === "BlockScaler" && describe[0].WithMean === true);
  // A scaler learns from the calibration rows only: a pipeline fitted on
  // calibration predicts test rows the same whatever else is in the call.
  const template = pw.pipeline(pw.minMaxScale(), pw.pls({ components: 3 }));
  const fitted = await template.fit(cal);
  const a = await fitted.predict(test);
  const b = await fitted.predict(test.take([4, 3, 2, 1, 0]));
  check("predictions do not depend on the other rows predicted", a.values.every((v, i) => v === b.values[4 - i]));
  fitted.dispose();
  const steps = await pw.fitSteps([pw.pqn()], cal);
  steps.dispose();
  const stale = await outcome(() => steps.transform(test));
  check("a disposed fitSteps refuses (STALE_HANDLE)", stale.error?.code === "STALE_HANDLE", shown(stale.error));
  const g = await pw.groupCenter({ mode: "within" }).fit(cal, { groups: Array.from({ length: cal.rows }, (_, i) => `B${i % 3}`) });
  const missing = await outcome(() => g.transform(test));
  check("GroupCenter within needs the rows' groups (MISSING_GROUPS)", missing.error?.code === "MISSING_GROUPS", shown(missing.error));
  check("GroupCenter describe() records the groups", JSON.stringify(g.describe().groupNames) === JSON.stringify(["B0", "B1", "B2"]));
  g.dispose();
  const groupsFromData = await pw.groupCenter().fit(new pw.Dataset({ ...cal, groups: Array.from({ length: cal.rows }, (_, i) => `L${i % 2}`) }));
  check("GroupCenter reads dataset.groups by default", groupsFromData.groupCounts.join() === "20,20");
  groupsFromData.dispose();
  const badMode = await outcome(() => pw.groupCenter({ mode: "between" }));
  check('groupCenter() refuses an unknown mode', badMode.error?.code === "INVALID_OPTION", shown(badMode.error));
  const infinite = await outcome(() => pw.fittedImputer().fit(new pw.Dataset({ ...cal, X: Float64Array.from(cal.X, (v, k) => (k === 3 ? Infinity : v)) })));
  check("FittedImputer refuses infinite values (NON_FINITE)", infinite.error?.code === "NON_FINITE", shown(infinite.error));
  const review = await pw.normalizationReport(pw.pipeline(pw.snv(), pw.pls({ components: 2 })), test, { fitOn: cal });
  check("normalizationReport takes a pipeline's steps", review.method === "SNV" && review.scans.length === 5 && !review.scans.some((s) => s.needsReview));
  const notNormaliser = await outcome(() => pw.normalizationReport([pw.minMaxScale()], test, { fitOn: cal }));
  check("a column scaler is not a normaliser (INVALID_STEP)", notNormaliser.error?.code === "INVALID_STEP" && hasId(notNormaliser.error, "patworks:preprocessing:NormalizationMethod"), shown(notNormaliser.error));
  const broken = new pw.Dataset({ ...test, X: Float64Array.from(test.X, (v, k) => (k === 61 ? NaN : v)) });
  const own = await outcome(() => pw.normalizationReport([pw.pqn()], broken));
  check("by default the steps are fitted on the scans' finite rows; the NaN scan is rejected", own.value?.scans[1].action === "reject" && own.value.scans[0].action === "divide", shown(own.error));
  const needStep = await outcome(() => pw.normalizationReport([pw.snv(), pw.pqn()], test, { fitOn: cal }));
  check("several steps need options.step", needStep.error?.code === "INVALID_OPTION", shown(needStep.error));
}
{
  // A fitted pipeline is reported with its fitted state: its learned steps
  // are refitted on fitOn, which must be its calibration rows.
  const scans = test.take([0, 1, 2]);
  const pqnPipe = await pw.pipeline(pw.pqn(), pw.pls({ components: 4 })).fit(cal);
  const missing = await outcome(() => pw.normalizationReport(pqnPipe, scans));
  check("a fitted pipeline with PQN needs fitOn (INVALID_OPTION, not a refit on the scans)", missing.error?.code === "INVALID_OPTION" && /fitOn/.test(missing.error.message), shown(missing.error));
  const fittedPqn = await pw.fitSteps([pw.pqn()], cal);
  const withCal = await pw.normalizationReport(pqnPipe, scans, { fitOn: cal });
  const direct = await fittedPqn.transform(scans);
  const agrees = withCal.scans.every((s, i) => Math.abs(scans.X[i * scans.cols] / s.divisor - direct.X[i * scans.cols]) <= 1e-12 * Math.abs(direct.X[i * scans.cols]));
  check("with fitOn: the calibration fit's divisors (the fitted PQN's own output)", agrees, withCal.scans.map((s) => s.divisor).join());
  const viaSteps = await pw.normalizationReport(fittedPqn, scans, { fitOn: cal });
  check("fitSteps as a source: the same divisors", viaSteps.scans.every((s, i) => s.divisor === withCal.scans[i].divisor));
  const missingSteps = await outcome(() => pw.normalizationReport(fittedPqn, scans));
  check("fitSteps with PQN needs fitOn too", missingSteps.error?.code === "INVALID_OPTION", shown(missingSteps.error));
  const otherRows = await outcome(() => pw.normalizationReport(pqnPipe, scans, { fitOn: cal.take([1, 0, ...Array.from({ length: 38 }, (_, i) => i + 2)]) }));
  check("fitOn in another order is refused", otherRows.error?.code === "INVALID_OPTION", shown(otherRows.error));
  const changed = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X, (v, k) => (k === 100 ? v * 1.01 : v)) });
  const otherValues = await outcome(() => pw.normalizationReport(pqnPipe, scans, { fitOn: changed }));
  check("fitOn with the calibration ids but other values is refused", otherValues.error?.code === "INVALID_OPTION" && /other values/.test(otherValues.error.message), shown(otherValues.error));
  const later = await pw.pipeline(pw.poissonScale(), pw.snv(), pw.pls({ components: 2 })).fit(cal);
  const laterMissing = await outcome(() => pw.normalizationReport(later, scans, { step: 1 }));
  check("a learned step before the normaliser needs fitOn too", laterMissing.error?.code === "INVALID_OPTION", shown(laterMissing.error));
  const laterOk = await pw.normalizationReport(later, scans, { step: 1, fitOn: cal });
  const minmax = await pw.fitSteps([pw.poissonScale()], cal);
  const scaled = await minmax.transform(scans);
  const row0 = Array.from(scaled.X.subarray(0, scans.cols));
  const mean = row0.reduce((a, b) => a + b, 0) / row0.length;
  const sd = Math.sqrt(row0.reduce((a, b) => a + (b - mean) ** 2, 0) / row0.length);
  check("its divisor is SNV's of the calibration-scaled scan", Math.abs(laterOk.scans[0].divisor - sd) <= 1e-12 * sd, `${laterOk.scans[0].divisor} vs ${sd}`);
  const rowwise = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(cal);
  const noFit = await outcome(() => pw.normalizationReport(rowwise, scans));
  check("row-wise steps only: no fitOn needed", noFit.value?.scans.length === 3, shown(noFit.error));
  for (const f of [pqnPipe, fittedPqn, later, minmax, rowwise]) f.dispose();
}
{
  // A fitted source's scans (and fitOn) must be on the axis it was fitted
  // on, even when every step is row-wise: as its own predict/transform.
  const [cal, test] = [beer.role("calibration"), beer.role("test")];   // all 926 variables
  const scans = test.take([0, 1, 2]);
  const shifted = new pw.Dataset({ ...scans, axis: Float64Array.from(scans.axis, (v) => v + 20) });
  const shiftedCal = new pw.Dataset({ ...cal, axis: Float64Array.from(cal.axis, (v) => v + 20) });
  const snvPipe = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);
  const narrow = await outcome(() => pw.normalizationReport(snvPipe, scans.window(400, 1398)));
  check(
    "a fitted row-wise pipeline refuses scans of another width (AXIS_MISMATCH, FeatureMismatch)",
    narrow.error?.code === "AXIS_MISMATCH" && hasId(narrow.error, "patworks:estimator:FeatureMismatch"),
    shown(narrow.error),
  );
  const cutPipe = await pw.pipeline(pw.selectRange({ start: 1100, end: 1300 }), pw.snv(), pw.pls({ components: 3 })).fit(cal);
  const cutOk = await pw.normalizationReport(cutPipe, scans, { step: 1 });
  const cutSteps = await pw.fitSteps([pw.selectRange({ start: 1100, end: 1300 }), pw.snv()], cal);
  const cutTruth = (await cutSteps.transform(scans)).X;
  const cutCols = cutTruth.length / scans.rows;
  const cutAgrees = cutOk.scans.every((s, i) => {
    const row = cutSteps.kept.map((j) => scans.X[i * scans.cols + j]);
    const mean = row.reduce((a, b) => a + b, 0) / row.length;
    return Math.abs((row[0] - mean) / s.divisor - cutTruth[i * cutCols]) <= 1e-12 * Math.max(1, Math.abs(cutTruth[i * cutCols]));
  });
  check("selectRange + snv, scans on the fitted axis: the fitted selector's divisors", cutAgrees, cutOk.scans.map((s) => s.divisor).join());
  const cutShifted = await outcome(() => pw.normalizationReport(cutPipe, shifted, { step: 1 }));
  check("selectRange + snv refuses scans on a shifted axis (AXIS_MISMATCH)", cutShifted.error?.code === "AXIS_MISMATCH", shown(cutShifted.error));
  const band = await pw.fitSteps([pw.bandNormalize({ start: 1100, end: 1200 })], cal);
  const bandShifted = await outcome(() => pw.normalizationReport(band, shifted));
  check("fitted bandNormalize refuses scans on a shifted axis (AXIS_MISMATCH)", bandShifted.error?.code === "AXIS_MISMATCH", shown(bandShifted.error));
  const bandBoth = await outcome(() => pw.normalizationReport(band, shifted, { fitOn: shiftedCal }));
  check("... also with fitOn on the shifted axis", bandBoth.error?.code === "AXIS_MISMATCH", shown(bandBoth.error));
  const bandFitOn = await outcome(() => pw.normalizationReport(band, scans, { fitOn: shiftedCal }));
  check("a row-wise fitted chain refuses fitOn on another axis (AXIS_MISMATCH)", bandFitOn.error?.code === "AXIS_MISMATCH", shown(bandFitOn.error));
  for (const f of [snvPipe, cutPipe, cutSteps, band]) f.dispose();
}
{
  // A fitted classifier keeps no preprocessed calibration rows: fitOn is
  // still checked by its values (a fresh fit of its steps on fitOn).
  const [cal, test] = [beer.role("calibration"), beer.role("test")];   // all 926 variables
  const scans = test.take([0, 1, 2]);
  const ids = Array.from({ length: 20 }, (_, i) => `S${i + 1}`);
  const classes = Array.from({ length: 20 }, (_, i) => (i % 2 ? "a" : "b"));
  const half = (from) =>
    new pw.Dataset({ X: cal.X.slice(from * cal.cols, (from + 20) * cal.cols), axis: cal.axis, y: cal.y.slice(from, from + 20), ids, classes });
  const [A, B] = [half(0), half(20)];
  const fc = await pw.pipeline(pw.pqn(), pw.plsda({ components: 2 })).fit(A);
  const good = await outcome(() => pw.normalizationReport(fc, scans, { fitOn: A }));
  const truth = await pw.fitSteps([pw.pqn()], A);
  const direct = await truth.transform(scans);
  const agrees = good.value?.scans.every((s, i) => Math.abs(scans.X[i * scans.cols] / s.divisor - direct.X[i * scans.cols]) <= 1e-12 * Math.abs(direct.X[i * scans.cols]));
  check("a fitted classifier with PQN and its calibration rows: the fitted divisors", agrees === true, good.error ? shown(good.error) : good.value.scans.map((s) => s.divisor).join());
  const other = await outcome(() => pw.normalizationReport(fc, scans, { fitOn: B }));
  check("a fitted classifier refuses fitOn with its ids but other values", other.error?.code === "INVALID_OPTION" && /other values/.test(other.error.message), shown(other.error));
  const missing = await outcome(() => pw.normalizationReport(fc, scans));
  check("a fitted classifier with PQN needs fitOn", missing.error?.code === "INVALID_OPTION" && /fitOn/.test(missing.error.message), shown(missing.error));
  for (const f of [fc, truth]) f.dispose();
}
{
  // The scans' axis is compared after the steps before the normaliser; the
  // index axis 0..p-1 is no axis; a real difference is still refused.
  const cut = cal.window(1050, 1100).axis;
  const chain = (axis) => [pw.selectRange({ start: 1050, end: 1100 }), pw.bandNormalize({ start: 1060, end: 1080, axis: Array.from(axis) })];
  const ok = await outcome(() => pw.normalizationReport(chain(cut), test, { step: 1, fitOn: cal }));
  check("selectRange + bandNormalize with its own axis: compared after the cut", ok.value?.scans.every((s) => s.action === "divide"), shown(ok.error));
  const shifted = new pw.Dataset({ ...test, axis: Float64Array.from(test.axis, (v) => v + 0.5) });
  const bad = await outcome(() => pw.normalizationReport(chain(cut), shifted, { step: 1, fitOn: cal }));
  check("scans on another axis are refused (AXIS_MISMATCH)", bad.error?.code === "AXIS_MISMATCH", shown(bad.error));
  const indexScans = await outcome(() => pw.normalizationReport([pw.bandNormalize({ start: 1060, end: 1080, axis: Array.from(cal.axis) })], plainAxis(test), { fitOn: plainAxis(cal) }));
  check("scans with the index axis (no axis) and bandNormalize({ axis }): no mismatch", indexScans.value?.scans.length === 5, shown(indexScans.error));
  const promised = pw.preprocess(test, [pw.minMaxScale()]);
  check("preprocess with a scaler step returns a promise once the extras module is loaded", promised instanceof Promise);
  const refused = pw.preprocess(test, [pw.minMaxScale({ featureRange: [2, 1] })]);
  check("... and its errors are rejections", refused instanceof Promise && (await outcome(() => refused)).error !== undefined);
}

{
  // fitOn of a fitted source is compared with the calibration rows' raw
  // spectra, bit for bit: MSC and EMSC map a row scaled by -1 or by a power
  // of two to the same output, so a check through the fitted steps would
  // pass such a fitOn and the report would refit on other rows.
  const [cal, test] = [beer.role("calibration"), beer.role("test")];   // all 926 variables
  const scans = test.take([0, 1, 2]);
  const p = cal.cols;
  const rowChanged = (dataset, i, f) => new pw.Dataset({ ...dataset, X: Float64Array.from(dataset.X, (v, k) => (Math.floor(k / p) === i ? f(v, k % p) : v)) });
  const doubled = rowChanged(cal, 5, (v) => 2 * v);
  const negated = rowChanged(cal, 5, (v) => -v);
  const otherValues = (r) => r.error instanceof pw.PatworksError && r.error.code === "INVALID_OPTION" && /other values/.test(r.error.message);
  const mscPipe = await pw.pipeline(pw.msc(), pw.pls({ components: 3 })).fit(cal);
  const mscSteps = await pw.fitSteps([pw.msc()], cal);
  const emscPipe = await pw.pipeline(pw.emsc(), pw.pls({ components: 3 })).fit(cal);
  const own = await outcome(() => pw.normalizationReport(mscPipe, scans, { fitOn: cal }));
  const direct = await mscSteps.transform(scans);
  const fittedDivisors = own.value?.scans.every((s, i) => {
    const row = scans.X.subarray(i * p, (i + 1) * p);
    const out = direct.X.subarray(i * p, (i + 1) * p);
    // (x - a) / b at two columns gives b.
    return Math.abs((row[0] - row[500]) / (out[0] - out[500]) - s.divisor) <= 1e-9 * Math.abs(s.divisor);
  });
  check("fitted MSC pipeline, fitOn its calibration rows: the fitted MSC's divisors", fittedDivisors === true, own.error ? shown(own.error) : own.value.scans.map((s) => s.divisor).join());
  for (const [name, source] of [["fitted MSC pipeline", mscPipe], ["fitSteps([msc()])", mscSteps], ["fitted EMSC pipeline", emscPipe]]) {
    for (const [what, fitOn] of [["a doubled row", doubled], ["a negated row", negated]]) {
      const r = await outcome(() => pw.normalizationReport(source, scans, { fitOn }));
      check(`${name} refuses fitOn with the calibration ids and ${what} (INVALID_OPTION, other values)`, otherValues(r), r.error ? shown(r.error) : `accepted: ${r.value.scans.map((s) => s.divisor).join()}`);
    }
  }
  const ids = Array.from({ length: 20 }, (_, i) => `S${i + 1}`);
  const classes = Array.from({ length: 20 }, (_, i) => (i % 2 ? "a" : "b"));
  const A = new pw.Dataset({ X: cal.X.slice(0, 20 * p), axis: cal.axis, y: cal.y.slice(0, 20), ids, classes });
  const mscClassifier = await pw.pipeline(pw.msc(), pw.plsda({ components: 2 })).fit(A);
  for (const [what, fitOn] of [["a doubled row", rowChanged(A, 5, (v) => 2 * v)], ["a negated row", rowChanged(A, 5, (v) => -v)]]) {
    const r = await outcome(() => pw.normalizationReport(mscClassifier, scans, { fitOn }));
    check(`fitted MSC classifier refuses fitOn with its ids and ${what}`, otherValues(r), r.error ? shown(r.error) : "accepted");
  }
  const classifierOwn = await outcome(() => pw.normalizationReport(mscClassifier, scans, { fitOn: A }));
  check("fitted MSC classifier with its calibration rows is accepted", classifierOwn.value?.scans.length === 3, shown(classifierOwn.error));

  // Every refusal of fitOn is a typed PatworksError naming rows by id: NaN
  // first (NON_FINITE), then rows that are not the calibration rows.
  const nanRow = rowChanged(cal, 0, (v, j) => (j === 10 ? NaN : v));
  const flatRow = rowChanged(cal, 0, () => 1);
  const pqnPipe = await pw.pipeline(pw.pqn(), pw.pls({ components: 2 })).fit(cal);
  const chainPipe = await pw.pipeline(pw.minMaxScale(), pw.snv(), pw.pls({ components: 2 })).fit(cal);
  const pqnSteps = await pw.fitSteps([pw.pqn()], cal);
  const nonFinite = (r) =>
    r.error instanceof pw.PatworksError && r.error.code === "NON_FINITE" && /^fitOn: /.test(r.error.message) && r.error.message.includes(cal.ids[0]) && !/0-based/.test(r.error.message);
  for (const [name, source, options] of [
    ["fitted MSC pipeline", mscPipe, {}],
    ["fitted PQN pipeline", pqnPipe, {}],
    ["fitted minMaxScale + snv pipeline", chainPipe, { step: 1 }],
    ["fitSteps([msc()])", mscSteps, {}],
    ["fitSteps([pqn()])", pqnSteps, {}],
  ]) {
    const r = await outcome(() => pw.normalizationReport(source, scans, { ...options, fitOn: nanRow }));
    check(`${name}, fitOn with a NaN row: NON_FINITE, the row named by id`, nonFinite(r), shown(r.error));
  }
  const nanClassifier = await outcome(() => pw.normalizationReport(mscClassifier, scans, { fitOn: rowChanged(A, 0, (v, j) => (j === 10 ? NaN : v)) }));
  check("fitted MSC classifier, fitOn with a NaN row: NON_FINITE", nanClassifier.error?.code === "NON_FINITE" && /^fitOn: /.test(nanClassifier.error.message), shown(nanClassifier.error));
  for (const [name, source, fitOn] of [
    ["fitted MSC pipeline, fitOn with a flat row", mscPipe, flatRow],
    ["fitted PQN pipeline, fitOn with a negated row (non-positive quotient)", pqnPipe, negated],
    ["fitSteps([msc()]), fitOn with a flat row", mscSteps, flatRow],
    ["fitSteps([pqn()]), fitOn with a negated row", pqnSteps, negated],
  ]) {
    const r = await outcome(() => pw.normalizationReport(source, scans, { fitOn }));
    check(`${name}: a typed refusal (INVALID_OPTION, other values)`, otherValues(r) && !/0-based/.test(r.error.message), r.error ? `${r.error.constructor.name} ${r.error.code}: ${r.error.message}` : "accepted");
  }
  for (const f of [mscPipe, mscSteps, emscPipe, mscClassifier, pqnPipe, chainPipe, pqnSteps]) f.dispose();

  // A disposed fitted source is refused (STALE_HANDLE), with row-wise steps too.
  const stale = [
    ["fitSteps([snv()])", await pw.fitSteps([pw.snv()], cal), {}],
    ["fitted snv pipeline", await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(cal), {}],
    ["fitted snv classifier", await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(A), {}],
    ["fitSteps([pqn()])", await pw.fitSteps([pw.pqn()], cal), { fitOn: cal }],
    ["fitted PQN pipeline", await pw.pipeline(pw.pqn(), pw.pls({ components: 2 })).fit(cal), { fitOn: cal }],
  ];
  for (const [name, source, options] of stale) {
    source.dispose();
    const r = await outcome(() => pw.normalizationReport(source, scans, options));
    check(`a disposed ${name} is refused (STALE_HANDLE)`, r.error?.code === "STALE_HANDLE", r.error ? shown(r.error) : "accepted");
  }
}

{
  // The calibration digest is of the numbers, whatever the array type of X
  // (a plain Array and a Float32Array fit as before), with -0 as 0; and it
  // covers every bit of every value: an odd number of doubles (the hash's
  // one-double tail), the last value, the low 32-bit word of a value.
  const [cal, test] = [beer.role("calibration"), beer.role("test")];
  const scans = test.take([0, 1, 2]);
  const p = cal.cols;
  const ids = Array.from({ length: 20 }, (_, i) => `S${i + 1}`);
  const classes = Array.from({ length: 20 }, (_, i) => (i % 2 ? "a" : "b"));
  const A = new pw.Dataset({ X: cal.X.slice(0, 20 * p), axis: cal.axis, y: cal.y.slice(0, 20), ids, classes });
  const otherValues = (r) => r.error instanceof pw.PatworksError && r.error.code === "INVALID_OPTION" && /other values/.test(r.error.message);
  const divisors = (r) => (r.error ? shown(r.error) : r.value.scans.map((s) => s.divisor).join());
  const withX = (dataset, X) => new pw.Dataset({ ...dataset, X });
  const altered = (X) => X.map((v, k) => (Math.floor(k / p) === 5 ? 3 * v + 1 : v));
  const f32 = (dataset) => withX(dataset, Float32Array.from(dataset.X));
  for (const [kind, make] of [
    ["a plain Array", (d) => withX(d, Array.from(d.X))],
    ["a Float32Array", f32],
  ]) {
    const typedCal = make(cal);
    const pipe = await outcome(() => pw.pipeline(pw.msc(), pw.pls({ components: 3 })).fit(typedCal));
    const steps = await outcome(() => pw.fitSteps([pw.msc()], typedCal));
    const classifier = await outcome(() => pw.pipeline(pw.msc(), pw.plsda({ components: 2 })).fit(make(A)));
    check(`X as ${kind}: pipeline, fitSteps and classifier fit`, !pipe.error && !steps.error && !classifier.error, [pipe, steps, classifier].map((r) => shown(r.error)).join(" | "));
    if (pipe.error || steps.error || classifier.error) continue;
    const numbers = withX(cal, Float64Array.from(typedCal.X));   // the same numbers as a Float64Array
    const truth = await pw.normalizationReport(pipe.value, scans, { fitOn: typedCal });
    for (const [name, source] of [["pipeline", pipe.value], ["fitSteps", steps.value]]) {
      const same = await outcome(() => pw.normalizationReport(source, scans, { fitOn: numbers }));
      check(`X as ${kind}, ${name}: fitOn with the same numbers as a Float64Array is accepted, same divisors`, divisors(same) === divisors({ value: truth }), divisors(same));
      const other = await outcome(() => pw.normalizationReport(source, scans, { fitOn: make(withX(cal, altered(Float64Array.from(typedCal.X)))) }));
      check(`X as ${kind}, ${name}: fitOn of that type with an altered row is refused`, otherValues(other), divisors(other));
    }
    const back = await outcome(() => pw.normalizationReport(steps.value, scans, { fitOn: make(numbers) }));
    check(`X as ${kind}, fitSteps: fitOn with the same numbers as ${kind} again is accepted`, !back.error, shown(back.error));
    const classSame = await outcome(() => pw.normalizationReport(classifier.value, scans, { fitOn: withX(A, Float64Array.from(make(A).X)) }));
    check(`X as ${kind}, classifier: fitOn with the same numbers as a Float64Array is accepted`, !classSame.error, shown(classSame.error));
    const classOther = await outcome(() => pw.normalizationReport(classifier.value, scans, { fitOn: make(withX(A, altered(Float64Array.from(make(A).X)))) }));
    check(`X as ${kind}, classifier: fitOn with an altered row is refused`, otherValues(classOther), divisors(classOther));
    for (const f of [pipe.value, steps.value, classifier.value]) f.dispose();
  }
  // Float64Array calibration, plain-Array fitOn of the same numbers.
  const plainSteps = await pw.fitSteps([pw.msc()], cal);
  const plainBack = await outcome(() => pw.normalizationReport(plainSteps, scans, { fitOn: withX(cal, Array.from(cal.X)) }));
  check("Float64Array calibration, fitOn with the same numbers as a plain Array: accepted", !plainBack.error, shown(plainBack.error));
  plainSteps.dispose();

  // -0 counts as 0: a calibration holding -0, fitOn rebuilt through JSON.
  const zero = withX(cal, Float64Array.from(cal.X, (v, k) => (k === 7 ? -0 : v)));
  const rebuilt = withX(cal, Float64Array.from(JSON.parse(JSON.stringify(Array.from(zero.X)))));
  check("the JSON round trip writes -0 as +0", Object.is(zero.X[7], -0) && Object.is(rebuilt.X[7], 0));
  const zeroPipe = await pw.pipeline(pw.msc(), pw.pls({ components: 3 })).fit(zero);
  const zeroOwn = await outcome(() => pw.normalizationReport(zeroPipe, scans, { fitOn: zero }));
  const zeroJSON = await outcome(() => pw.normalizationReport(zeroPipe, scans, { fitOn: rebuilt }));
  check("a calibration holding -0, fitOn rebuilt via JSON: accepted with the same divisors", !zeroOwn.error && divisors(zeroJSON) === divisors(zeroOwn), divisors(zeroJSON));
  zeroPipe.dispose();

  // Every bit counts: an odd number of doubles (39 rows x an odd width).
  const oddCols = cal.cols % 2 ? cal : cal.window(cal.axis[0], cal.axis[cal.cols - 2]);
  const odd = oddCols.take(Array.from({ length: 39 }, (_, i) => i));
  const oddScans = scans.window(odd.axis[0], odd.axis[odd.cols - 1]);
  check("odd calibration: an odd number of doubles", (odd.rows * odd.cols) % 2 === 1, `${odd.rows} x ${odd.cols}`);
  /** The next float64 above a positive v: only its low 32-bit word changes (checked). */
  const nextUp = (v) => {
    const bits = new BigUint64Array(Float64Array.of(v).buffer);
    bits[0] += 1n;
    return new Float64Array(bits.buffer)[0];
  };
  const highWord = (v) => new Uint32Array(Float64Array.of(v).buffer)[1];
  const oddPipe = await pw.pipeline(pw.msc(), pw.pls({ components: 3 })).fit(odd);
  const oddSteps = await pw.fitSteps([pw.msc()], odd);
  const n = odd.X.length;
  for (const [what, k] of [["only the last value", n - 1], ["only a middle value", (n - 1) / 2]]) {
    const v = odd.X[k];
    const nudged = withX(odd, Float64Array.from(odd.X, (x, j) => (j === k ? nextUp(x) : x)));
    const lowOnly = v > 0 && nudged.X[k] !== v && highWord(nudged.X[k]) === highWord(v);
    check(`odd calibration, ${what} moved to the next float64 (low 32-bit word only)`, lowOnly, `${v} -> ${nudged.X[k]}`);
    for (const [name, source] of [["pipeline", oddPipe], ["fitSteps", oddSteps]]) {
      const r = await outcome(() => pw.normalizationReport(source, oddScans, { fitOn: nudged }));
      check(`odd calibration, ${what} moved up one float64: refused by the fitted MSC ${name}`, otherValues(r), divisors(r));
    }
  }
  const oddOwn = await outcome(() => pw.normalizationReport(oddPipe, oddScans, { fitOn: odd }));
  check("odd calibration, fitOn its own rows: accepted", !oddOwn.error, shown(oddOwn.error));
  for (const f of [oddPipe, oddSteps]) f.dispose();
}

// ------------------------------------------------------------ timings
console.log("\nTimings (WebAssembly under Node):");
{
  const full = beer.role("calibration");
  for (const step of [pw.minMaxScale(), pw.pqn(), pw.vastScale({ center: "mean", scaling: "sample-std" })]) {
    const t0 = performance.now();
    await pw.crossValidate(pw.pipeline(step, pw.pls({ components: 10 })), full, { folds: 5 });
    console.log(`    beer (40 x 926), ${step.op} + PLS 1-10 LV, 5 folds: ${(performance.now() - t0).toFixed(0)} ms`);
  }
  // Glucose-sized random spectra (786 x 2729).
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const [n, p] = [786, 2729];
  const X = Float64Array.from({ length: n * p }, (_, k) => 1 + Math.sin((k % p) / 50) + 0.1 * random());
  const big = new pw.Dataset({
    name: "glucose-sized", axis: Float64Array.from({ length: p }, (_, j) => 1000 + j), axisName: "x", axisUnit: "", responseName: "y", responseUnit: "",
    X, y: Float64Array.from({ length: n }, () => random()), ids: Array.from({ length: n }, (_, i) => `R${i}`), roles: Array(n).fill("calibration"), sourceRows: Array.from({ length: n }, (_, i) => i),
  });
  for (const step of [pw.minMaxScale(), pw.pqn()]) {
    const t0 = performance.now();
    await pw.crossValidate(pw.pipeline(step, pw.pls({ components: 10 })), big, { folds: 5 });
    console.log(`    786 x 2729, ${step.op} + PLS 1-10 LV, 5 folds: ${(performance.now() - t0).toFixed(0)} ms`);
  }
  const t0 = performance.now();
  await pw.normalizationReport([pw.pqn()], big, {});
  console.log(`    786 x 2729, normalizationReport of PQN: ${(performance.now() - t0).toFixed(0)} ms`);
}

console.log("\nWith the main line's selectors, filters, smoothers, models and workflows (merge of w7-scalers)");
{
  const P = (...s) => pw.pipeline(...s);
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const classed = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => (cal.y[i] > 12 ? "hi" : "lo")) });
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `g${i % 8}`) });
  const external = Array.from({ length: 6 }, (_, i) => Array.from(test.X.subarray(i * test.cols, (i + 1) * test.cols)));
  const folds = Array.from({ length: cal.rows }, (_, i) => i % 5);
  const byFold = async (template, data) => {
    const out = new Float64Array(data.rows);
    for (let k = 0; k < 5; k++) {
      const train = data.take(folds.flatMap((f, i) => (f === k ? [] : [i])));
      const held = data.take(folds.flatMap((f, i) => (f === k ? [i] : [])));
      const fitted = await template.fit(train);
      const p = await fitted.predict(held);
      folds.forEach((f, i) => f === k && (out[i] = p.values[held.ids.indexOf(data.ids[i])]));
      fitted.dispose();
    }
    return out;
  };
  for (const [label, template, data] of [
    ["PQN, CARSSelector, PLS", P(pw.pqn(), pw.carsSelector({ numIterations: 10 }), pw.pls({ components: 2 })), cal],
    ["CARSSelector (grouped), vastScale, PLS", P(pw.carsSelector({ numIterations: 10, groupField: "group" }), pw.vastScale(), pw.pls({ components: 2 })), grouped],
    ["OSC, minMaxScale, PLS", P(pw.osc({ numComponents: 1 }), pw.minMaxScale(), pw.pls({ components: 3 })), cal],
    ["PQN, EPO, PLS", P(pw.pqn(), pw.epo({ xExternal: external }), pw.pls({ components: 3 })), cal],
    ["minMaxScale, GLSW (grouped), PLS", P(pw.minMaxScale(), pw.glsw({ mode: "grouped", alpha: 0.1 }), pw.pls({ components: 3 })), grouped],
    ["SNIPBaseline, PQN, covSelSelector, PLS", P(pw.snipBaseline({ maxHalfWidth: 40 }), pw.pqn(), pw.covSelSelector({ topK: 20 }), pw.pls({ components: 3 })), cal],
    ["minMaxScale, huberPls", P(pw.minMaxScale(), pw.huberPls({ components: 3 })), cal],
    ["PQN, knnRegression", P(pw.pqn(), pw.knnRegression({ neighbors: 3 })), cal],
    ["minMaxScale, cls()", P(pw.minMaxScale(), pw.cls()), cal],
  ]) {
    const cv = await outcome(() => pw.crossValidate(template, data, { method: "venetian", folds: 5 }));
    const by = cv.value ? await byFold(template, data) : null;
    const d = by ? Math.max(...Array.from(by, (v, i) => Math.abs(v - cv.value.predictions.values[i]))) : Infinity;
    check(`${label}: crossValidate = fit per fold + predict (${d.toExponential(1)})`, d <= 1e-10, cv.error?.message);
  }
  const grid = await outcome(() => pw.gridSearch((s) => P(pw.minMaxScale(), pw.pls({ components: s.k })), { k: [2, 3] }, cal, { folds: 5 }));
  const best = grid.value && (await pw.crossValidate(P(pw.minMaxScale(), pw.pls({ components: grid.value.bestParameters.k })), cal, { folds: 5 }));
  check("gridSearch over a minMaxScale pipeline: the best score is crossValidate's RMSECV", !!best && Math.abs(best.rmse - Math.abs(grid.value.bestScore)) < 1e-10, grid.error?.message);
  for (const [what, run] of [
    ["permutationTest", () => pw.permutationTest(P(pw.pqn(), pw.pls({ components: 3 })), cal, { numPermutations: 3 })],
    ["bootstrapPLS", () => pw.bootstrapPLS(P(pw.minMaxScale(), pw.pls({ components: 3 })), cal, { numBootstraps: 50 })],
    ["splitConformal", async () => (await pw.splitConformal(P(pw.pqn(), pw.pls({ components: 3 }))).fit(cal)).predict(test)],
    ["batchMonitor", async () => pw.batchMonitor({ preprocessing: [pw.pqn()] }).fit(cal)],
    ["selectSamples", () => pw.selectSamples(cal, { count: 20, steps: [pw.pqn()] })],
    ["the deletion refit", async () => (await P(pw.minMaxScale(), pw.pls({ components: 3 })).fit(cal)).regressionInfluence(cal, { method: "refit" })],
    ["screenPLS", () => pw.screenPLS({ scale: [null, pw.minMaxScale()] }, [1, 2], cal, { method: "venetian", folds: 4 })],
    ["a plsda() pipeline's crossValidate", () => pw.crossValidate(P(pw.minMaxScale(), pw.plsda({ components: 2 })), classed, { folds: 5 })],
    ["a simca() pipeline's crossValidate", () => pw.crossValidate(P(pw.pqn(), pw.simca({ components: 2 })), classed, { folds: 5 })],
  ]) {
    const r = await outcome(run);
    check(`${what} with a scaler step runs`, !!r.value, r.error ? `${r.error.code}: ${r.error.message}` : "");
  }
  // normalizationReport of every fitted pipeline kind: the fitted state, fitOn checked by its digest.
  for (const [name, make, data] of [
    ["simca()", () => P(pw.pqn(), pw.simca({ components: 2 })).fit(classed), classed],
    ["knn()", () => P(pw.pqn(), pw.knn({ neighbors: 3 })).fit(classed), classed],
    ["cls()", () => P(pw.pqn(), pw.cls()).fit(cal), cal],
    ["knnRegression()", () => P(pw.pqn(), pw.knnRegression({ neighbors: 3 })).fit(cal), cal],
    ["huberPls()", () => P(pw.pqn(), pw.huberPls({ components: 3 })).fit(cal), cal],
  ]) {
    const fitted = await make();
    const fresh = await pw.normalizationReport([pw.pqn()], test, { fitOn: data });
    const r = await outcome(() => pw.normalizationReport(fitted, test, { fitOn: data }));
    check(`normalizationReport of a fitted ${name} pipeline = of its steps fitted on fitOn`, !!r.value && r.value.scans.every((s, i) => s.divisor === fresh.scans[i].divisor), r.error?.message);
    const missing = await outcome(() => pw.normalizationReport(fitted, test));
    check(`… of a fitted ${name} pipeline without fitOn: INVALID_OPTION`, missing.error?.code === "INVALID_OPTION" && missing.error.message.includes("fitOn"), missing.error?.message);
    const changed = await outcome(() => pw.normalizationReport(fitted, test, { fitOn: new pw.Dataset({ ...data, X: Float64Array.from(data.X, (v, k) => (k === 7 ? v * (1 + 1e-12) : v)) }) }));
    check(`… with fitOn of other values (one number changed): INVALID_OPTION by the digest`, changed.error?.code === "INVALID_OPTION" && changed.error.message.includes("other values"), changed.error?.message);
    fitted.dispose();
    const stale = await outcome(() => pw.normalizationReport(fitted, test, { fitOn: data }));
    check(`… of a disposed fitted ${name} pipeline: STALE_HANDLE`, stale.error?.code === "STALE_HANDLE", stale.error?.message);
  }
  for (const [what, make] of [
    ["a fitted predictionEnsemble", () => pw.predictionEnsemble([pw.pls({ components: 3 }), pw.huberPls({ components: 3 })]).fit(cal)],
    ["a fitted SBC", () => pw.sbc({ analyteSpectrum: Array.from(cal.X.subarray(0, cal.cols)) }).fit(cal)],
    ["a pw.fitStep step", () => pw.fitStep(pw.snipBaseline(), cal)],
  ]) {
    const source = await make();
    const r = await outcome(() => pw.normalizationReport(source, test));
    check(`normalizationReport of ${what}: UNSUPPORTED_MODEL`, r.error?.code === "UNSUPPORTED_MODEL", r.error ? `${r.error.code}: ${r.error.message}` : "no error");
    source.dispose();
  }
  const osc = await outcome(() => pw.normalizationReport([pw.osc(), pw.snv()], test, { step: 1 }));
  check("normalizationReport with OSC among the steps: INVALID_OPTION naming it", osc.error?.code === "INVALID_OPTION" && osc.error.message.includes("OSC"), osc.error?.message);
  // A normaliser before a selector or smoother of a fitted pipeline is
  // reported (the report runs the steps up to the normaliser only), with
  // fitOn checked as for any fitted source; at or after one it is refused.
  const plainReport = await pw.normalizationReport([pw.pqn()], test, { fitOn: cal });
  for (const [label, chain] of [["CARSSelector", () => pw.carsSelector({ stopIteration: 15 })], ["LOWESSSmoother", () => pw.lowessSmoother({ span: 0.03 })]]) {
    const fitted = await P(pw.pqn(), chain(), pw.pls({ components: 3 })).fit(cal);
    const r = await outcome(() => pw.normalizationReport(fitted, test, { step: 0, fitOn: cal }));
    check(`normalizationReport of a fitted [pqn, ${label}, pls], step 0: PQN's divisors as fitted on fitOn`, !!r.value && r.value.scans.every((x, i) => x.divisor === plainReport.scans[i].divisor), shown(r.error));
    const without = await outcome(() => pw.normalizationReport(fitted, test, { step: 0 }));
    check(`… without fitOn: INVALID_OPTION asking for it`, without.error?.code === "INVALID_OPTION" && without.error.message.includes("fitOn"), shown(without.error));
    const after = await outcome(() => pw.normalizationReport(fitted, test, { step: 1, fitOn: cal }));
    check(`… with step 1 (${label} itself): INVALID_OPTION naming it`, after.error?.code === "INVALID_OPTION" && after.error.message.includes(label) && /report a step before it/.test(after.error.message), shown(after.error));
    fitted.dispose();
  }
  // Fitted sources whose reportable steps are row-wise keep no digest of their
  // calibration spectra (none is needed); a source that holds none where the
  // report needs one is refused, typed, never accepted unchecked. (An object
  // with a fitted pipeline's prototype and fields but no digest stands in.)
  const rowwise = await P(pw.snv(), pw.pls({ components: 3 })).fit(cal);
  const noFitOn = await outcome(() => pw.normalizationReport(rowwise, test));
  check("normalizationReport of a fitted [snv, pls]: no fitOn needed", noFitOn.value?.scans.length === test.rows, shown(noFitOn.error));
  const learned = await P(pw.pqn(), pw.pls({ components: 3 })).fit(cal);
  const stand = Object.assign(Object.create(Object.getPrototypeOf(learned)), learned);
  const unrecorded = await outcome(() => pw.normalizationReport(stand, test, { fitOn: cal }));
  check(
    "a fitted source with PQN but no calibration digest: UNSUPPORTED_MODEL saying fitOn cannot be checked",
    unrecorded.error?.code === "UNSUPPORTED_MODEL" && /without a record of its calibration spectra/.test(unrecorded.error.message),
    shown(unrecorded.error),
  );
  const recorded = await outcome(() => pw.normalizationReport(learned, test, { fitOn: cal }));
  check("… while the fitted pipeline itself (its digest kept) is reported", recorded.value?.scans.every((x, i) => x.divisor === plainReport.scans[i].divisor), shown(recorded.error));
  learned.dispose();
  rowwise.dispose();
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll scaler checks passed.");
process.exit(failures ? 1 : 0);
