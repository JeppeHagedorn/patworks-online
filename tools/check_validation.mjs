#!/usr/bin/env node
// The validation group through the public API (web/patworks.js) on the
// built WebAssembly modules: pw.challengeModel, pw.compareChallenges,
// pw.spectralDistance, pw.detectionPerformance,
// pw.pairedClassifierComparison, fitted.modelContributions(),
// fitted.plsInnerRelations() and pw.mccvOutlierMap.
// Part 2 (its own section at the end): pw.assessSpectralPrecision,
// pw.writeSpectralPrecisionReport and pw.propagateSpectralUncertainty against
// precision_patworks.json (tools/extract_precision_fixtures.py) and
// precision_reference.json (tools/make_precision_reference.py).
//
// 1. PATworks' own cases, crates/patworks-core/tests/fixtures/validation_patworks.json
//    (tools/extract_validation_fixtures.py: the hand cases of
//    SpectralDistanceTest, DetectionPerformanceTest, ClassificationMetricsTest
//    with classification_metrics_reference.json, ModelChallengeTest,
//    InnerRelationsDataTest, AuditNumericsFixesTest and MonteCarloSuiteTest),
//    with PATworks' tolerances and error ids. The test predictors of
//    ModelChallengeTest (MATLAB anonymous functions) are JavaScript models
//    with the same formulas.
// 2. The independent NumPy/SciPy reference validation_reference.json
//    (tools/make_validation_reference.py) on beer and synthetic data.
// 3. The API's own contract: options, errors, relations PATworks' tests
//    state (contributions sum to diagnostics(), nominal identity, the gain
//    response of a PLS pipeline, the noise stream's documented properties).
//
//   node tools/check_validation.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { atStart, saidBy, without } from "./later_parts.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixtures = root + "crates/patworks-core/tests/fixtures/";
const revive = (key, value) => (value === "Infinity" ? Infinity : value === "-Infinity" ? -Infinity : value === null ? NaN : value);
const patworks = JSON.parse(readFileSync(fixtures + "validation_patworks.json", "utf8"), revive);
const reference = JSON.parse(readFileSync(fixtures + "validation_reference.json", "utf8"), revive);
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");

let failures = 0;
let checks = 0;
const check = (what, ok, detail = "") => {
  checks++;
  if (!ok) failures++;
  if (!ok || process.env.VERBOSE) console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}`);
const flat = (value) => (Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value).flatMap(flat) : [value]);
const shape = (m) => [m.length, Array.isArray(m[0]) || ArrayBuffer.isView(m[0]) ? m[0].length : 1];
/** MATLAB verifyEqual: each element within absTol or relTol (NaN equals NaN); the largest |difference|, or Infinity. */
const worstDifference = (actual, expected, absTol = 0, relTol = 0) => {
  const a = flat(actual);
  const e = flat(expected);
  if (a.length !== e.length) return Infinity;
  let worst = 0;
  for (let k = 0; k < e.length; k++) {
    if (Number.isNaN(e[k]) || Number.isNaN(a[k])) {
      if (!(Number.isNaN(e[k]) && Number.isNaN(a[k]))) return Infinity;
      continue;
    }
    if (a[k] === e[k]) continue;
    const d = Math.abs(a[k] - e[k]);
    if (!(d <= absTol || d <= relTol * Math.abs(e[k]))) return Infinity;
    worst = Math.max(worst, d);
  }
  return worst;
};
const close = (what, actual, expected, absTol = 0, relTol = 0) => {
  const d = worstDifference(actual, expected, absTol, relTol);
  check(what, d !== Infinity, `got ${JSON.stringify(flat(actual).slice(0, 8))}, want ${JSON.stringify(flat(expected).slice(0, 8))} (absTol ${absTol}, relTol ${relTol})`);
  return d;
};
const same = (what, actual, expected) => check(what, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
const outcome = async (run) => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
};
const hasId = (error, id) => error?.details?.id === id || error?.message?.includes(`(${id})`);
const expectError = async (what, run, id) => {
  const r = await outcome(run);
  check(`${what}: ${id}`, hasId(r.error, id), r.error ? `${r.error.code} ${r.error.details?.id}: ${r.error.message}` : "no error");
  return r.error;
};
/** A dataset of a fixture matrix: rows "<prefix>1".., axis 1..cols (or `axis`). */
const datasetOf = (matrix, prefix = "R", { axis, y } = {}) => {
  const [rows, cols] = shape(matrix);
  return new pw.Dataset({
    name: prefix,
    axis: Float64Array.from(axis ?? Array.from({ length: cols }, (_, j) => j + 1)),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(flat(matrix)),
    y: y ? Float64Array.from(y) : new Float64Array(rows),
    ids: Array.from({ length: rows }, (_, i) => `${prefix}${i + 1}`),
    roles: Array(rows).fill("calibration"),
    sourceRows: Array.from({ length: rows }, (_, i) => i),
  });
};
const matrix = (m) => ({ X: Float64Array.from(flat(m)), rows: shape(m)[0], cols: shape(m)[1] });
const timings = {};
const timed = async (name, run) => {
  const t0 = performance.now();
  const value = await run();
  timings[name] = performance.now() - t0;
  return value;
};

// ------------------------------------------------------------ 1. PATworks
console.log(`${patworks._source}`);

section("spectralDistance (SpectralDistanceTest)");
for (const c of patworks.spectralDistance) {
  const options = { ...c.options };
  if (options.calibration) options.calibration = matrix(options.calibration);
  const run = await outcome(() => pw.spectralDistance(matrix(c.X), matrix(c.Y), options));
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), run.error?.message ?? "no error");
    continue;
  }
  if (run.error) {
    check(c.name, false, `${run.error.code}: ${run.error.message}`);
    continue;
  }
  const r = run.value;
  close(c.name, r.distances, c.expected, c.absTol, c.relTol ?? 0);
  if (c.undefinedSamples) same(`${c.name}: undefined samples`, r.undefinedSamples, c.undefinedSamples);
  if (c.undefinedReferences) same(`${c.name}: undefined references`, r.undefinedReferences, c.undefinedReferences);
  if (c.calibrationRank !== undefined) same(`${c.name}: calibration rank`, r.calibrationRank, c.calibrationRank);
  if (c.calibrationRows !== undefined) same(`${c.name}: calibration rows`, r.calibrationRows, c.calibrationRows);
  if (c.alone) {
    const alone = await pw.spectralDistance(matrix([c.X[c.alone.row]]), matrix(c.Y), options);
    close(`${c.name}: one row alone`, alone.distances[0], r.distances[c.alone.row], c.alone.absTol);
  }
}

section("detectionPerformance (DetectionPerformanceTest)");
const detectionRuns = {};
for (const c of patworks.detection) {
  const run = await outcome(() => pw.detectionPerformance(c.truth, c.scores, c.options));
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), run.error?.message ?? "no error");
    continue;
  }
  if (run.error) {
    check(c.name, false, `${run.error.code}: ${run.error.message}`);
    continue;
  }
  const r = run.value;
  detectionRuns[c.name] = r;
  const e = c.expect;
  if ("threshold" in e) same(`${c.name}: threshold`, r.threshold, e.threshold);
  if (e.selectionMethod) same(`${c.name}: selection method`, r.selectionMethod, e.selectionMethod);
  if (e.outcomes) same(`${c.name}: outcomes`, r.rows.map((x) => x.outcome), e.outcomes);
  for (const [i, o] of Object.entries(e.outcomesAt ?? {})) same(`${c.name}: outcome of row ${i}`, r.rows[i].outcome, o);
  if (e.curve) {
    const curve = r.curves[e.curve.index];
    for (const key of ["threshold", "truePositive", "falsePositive"]) if (e.curve[key]) same(`${c.name}: curve ${key}`, Array.from(curve.points[key]), e.curve[key]);
    if ("rocArea" in e.curve) close(`${c.name}: ROC area`, curve.rocArea, e.curve.rocArea, 1e-14);
    if ("averagePrecision" in e.curve) close(`${c.name}: average precision`, curve.averagePrecision, e.curve.averagePrecision, 1e-14);
  }
  for (const s of e.summary ?? []) {
    for (const [key, value] of Object.entries(s)) if (key !== "index") close(`${c.name}: summary ${s.index} ${key}`, r.summary[s.index][key], value, 1e-15);
  }
  if (e.curveLastTruePositive !== undefined) same(`${c.name}: last curve point`, r.curves[0].points.truePositive.at(-1), e.curveLastTruePositive);
  if (e.specimens) {
    for (const [key, value] of Object.entries(e.specimens)) {
      const got = r.specimens.map((s) => s[key]);
      if (key === "score") close(`${c.name}: specimen ${key}`, got, value);
      else same(`${c.name}: specimen ${key}`, got, value);
    }
  }
  if (e.sameCurveAs) same(`${c.name}: calibration curve unchanged`, JSON.stringify(Object.values(r.curves[0].points).map((v) => Array.from(v))), JSON.stringify(Object.values(detectionRuns[e.sameCurveAs].curves[0].points).map((v) => Array.from(v))));
}

section("pairedClassifierComparison (ClassificationMetricsTest, classification_metrics_reference.json)");
const discordantTables = (onlyA, onlyB, both, neither) => {
  const predA = [...Array(onlyA).fill("x"), ...Array(onlyB).fill("y"), ...Array(both).fill("x"), ...Array(neither).fill("y")];
  const predB = [...Array(onlyA).fill("y"), ...Array(onlyB).fill("x"), ...Array(both).fill("x"), ...Array(neither).fill("y")];
  const table = (pred) => pred.map((p, i) => ({ sampleId: String(i + 1), observed: "x", predicted: p }));
  return [table(predA), table(predB)];
};
for (const c of patworks.paired.mcnemar) {
  const [a, b] = discordantTables(c.b, c.c, c.both, c.neither);
  const r = await pw.pairedClassifierComparison(a, b);
  const s = r.summary;
  const label = `b=${c.b} c=${c.c}`;
  same(`${label}: counts`, [s.onlyACorrect, s.onlyBCorrect, s.bothCorrect, s.bothWrong], [c.b, c.c, 3, 2]);
  close(`${label}: exact p`, s.pValueExact, c.PValueExact, 0, 1e-10);
  close(`${label}: mid-p`, s.pValueMidP, c.PValueMidP, 0, 1e-10);
  close(`${label}: chi-square`, s.chiSquareCC, c.ChiSquareCC, 1e-15, 1e-12);
  close(`${label}: chi-square p`, s.pValueChiSquareCC, c.PValueChiSquareCC, 0, 1e-10);
  same(`${label}: unit`, s.unit, "sample");
  close(`${label}: delta accuracy`, s.deltaAccuracy, (c.c - c.b) / (c.b + c.c + 5), 1e-14);
}
{
  const c = patworks.paired.specimens;
  const table = (pred) => c.sampleIds.map((id, i) => ({ sampleId: id, specimenId: c.specimenIds[i], observed: c.observed[i], predicted: pred[i] }));
  const r = await pw.pairedClassifierComparison(table(c.predictionA), table(c.predictionB).reverse());
  same("specimens: unit", r.unit, "specimen");
  same("specimens: ids", r.units.map((u) => u.id), c.expect.unitIds);
  same("specimens: scans", r.units.map((u) => u.scans), c.expect.scans);
  same("specimens: majority A", r.units.map((u) => u.predictionA), c.expect.unitPredictionA);
  same("specimens: majority B (a tie gives no class)", r.units.map((u) => u.predictionB), c.expect.unitPredictionB);
  same("specimens: b, c, units", [r.summary.onlyACorrect, r.summary.onlyBCorrect, r.summary.units], [c.expect.onlyA, c.expect.onlyB, c.expect.units]);
  same("specimens: exact p", r.summary.pValueExact, c.expect.pValueExact);
  close("specimens: accuracy A", r.summary.accuracyA, c.expect.accuracyA, 1e-15);
  same("specimens: appearances", r.appearances.length, c.expect.appearances);
  const bad = table(c.predictionA);
  bad[1] = { ...bad[1], observed: "y" };
  await expectError("specimens with two true classes", () => pw.pairedClassifierComparison(bad, bad), "patworks:metrics:PairIdentity");
  const [ta, tb] = discordantTables(2, 1, 1, 1);
  await expectError("repeated sample ids", () => pw.pairedClassifierComparison([...ta, ...ta], [...tb, ...tb]), "patworks:metrics:RepeatedAppearances");
}

section("challengeModel and compareChallenges (ModelChallengeTest)");
// The test predictors of ModelChallengeTest as JavaScript models.
const predictor = (f) => ({
  async predict(dataset) {
    const p = dataset.cols;
    const rows = Array.from({ length: dataset.rows }, (_, i) => dataset.X.subarray(i * p, (i + 1) * p));
    return { ids: dataset.ids.slice(), values: Float64Array.from(rows, f) };
  },
});
const shiftData = patworks.challenge.shiftConfounded;
const shiftCal = datasetOf(shiftData.Xcal, "C", { y: shiftData.ycal });
const shiftModel = await pw.pipeline(pw.selectFeatures({ features: shiftData.features }), pw.pls({ components: shiftData.components })).fit(shiftCal);
const models = {
  linear: (m) => predictor((z) => z.reduce((s, v, j) => s + v * m.b[j], 0) + m.b0),
  firstOverPositive: () => predictor((z) => z[0] + 0 / (z[0] > 0 ? 1 : 0)),
  rowSum: () => predictor((z) => z.reduce((s, v) => s + v, 0)),
  step: () => predictor((z) => ([2, 4, -3].includes(Math.round(100 * (z[0] - 1))) ? 1 : 0)),
  ratioBumpA: () => predictor((z) => z[0] / z[1] + 10 * (z[1] - 1 > 0.05 && z[1] - 1 < 0.15 ? 1 : 0)),
  ratioBumpB: () => predictor((z) => z[0] / z[1] + 0.1 + 10 * (Math.abs(z[1] - 1) > 0.15 ? 1 : 0)),
  shiftConfoundedPLS: () => shiftModel,
};
// MATLAB rounds half away from zero; Math.round rounds half up. The step
// predictor's arguments are never at a half, so the two agree here.
const challengeRun = (c) => {
  const options = { ...c.options };
  // PATworks: no references unless Y= is given (the fixture's null reads as NaN here).
  if (!("y" in options) || Number.isNaN(options.y)) options.y = null;
  if (options.calibration === true) options.calibration = shiftCal;
  return pw.challengeModel(models[c.model.kind](c.model), datasetOf(c.X, "T"), c.disturbance, c.severity, options);
};
for (const c of patworks.challenge.cases) {
  const run = await outcome(() => challengeRun(c));
  if (c.error) {
    check(`${c.name}: ${c.error}`, hasId(run.error, c.error), run.error ? `${run.error.code} ${run.error.details?.id}: ${run.error.message}` : "no error");
    continue;
  }
  if (run.error) {
    check(c.name, false, `${run.error.code}: ${run.error.message}`);
    continue;
  }
  const r = run.value;
  const e = c.expect;
  const tol = [c.absTol ?? 0, c.relTol ?? 0];
  // [row][severity] of a per-severity, single-repeat quantity.
  const bySample = (values) => r.ids.map((_, i) => values.map((perRepeat) => perRepeat[0][i]));
  if (e.severity) same(`${c.name}: severity grid`, r.severity, e.severity);
  if (e.originalPrediction) {
    const want = e.originalPrediction.value ?? e.originalPrediction;
    close(`${c.name}: original prediction`, r.originalPrediction, want, e.originalPrediction.absTol ?? tol[0], tol[1]);
  }
  if (e.challengedPrediction) close(`${c.name}: challenged predictions`, bySample(r.challengedPrediction), e.challengedPrediction, ...tol);
  if (e.change) close(`${c.name}: change`, bySample(r.change), e.change, ...tol);
  for (const [k, want] of Object.entries(e.changeAt ?? {})) close(`${c.name}: change at severity ${k}`, r.change[k][0], want, ...tol);
  for (const [k, want] of Object.entries(e.predictionAt ?? {})) close(`${c.name}: prediction at severity ${k}`, r.challengedPrediction[k][0], want, ...tol);
  for (const [key, want] of Object.entries(e.summary ?? {})) {
    const got = r.summary.map((s) => s[key]);
    if (typeof want[0] === "number") close(`${c.name}: summary ${key}`, got, want, key === "coverage" ? 1e-15 : tol[0], tol[1]);
    else same(`${c.name}: summary ${key}`, got, want);
  }
  if (e.passingRange) close(`${c.name}: passing range`, r.passingRange, e.passingRange);
  if (e.firstFailing) close(`${c.name}: first failing severities`, r.boundaries.map((b) => b.firstFailingSeverity), e.firstFailing);
  for (const [key, want] of Object.entries(e.boundaries ?? {})) {
    const got = r.boundaries.map((b) => b[key]);
    if (typeof want[0] === "number") close(`${c.name}: boundaries ${key}`, got, want);
    else same(`${c.name}: boundaries ${key}`, got, want);
  }
  for (const [k, text] of Object.entries(e.interpretationContains ?? {})) check(`${c.name}: interpretation ${k} says "${text}"`, r.boundaries[k].interpretation.includes(text), r.boundaries[k].interpretation);
  if (e.lostChannelIndex) same(`${c.name}: lost channels`, r.lostChannelIndex, e.lostChannelIndex);
  for (const [k, want] of Object.entries(e.lostChannelIndexAt ?? {})) same(`${c.name}: lost channels at ${k}`, r.lostChannelIndex[k], want);
  for (const [k, want] of Object.entries(e.edgeChannelIndexAt ?? {})) same(`${c.name}: edge channels at ${k}`, r.edgeChannelIndex[k], want);
  if (e.abstained) same(`${c.name}: abstained`, r.abstained, e.abstained);
  for (const [k, want] of Object.entries(e.failedSampleAt ?? {})) same(`${c.name}: failed samples at ${k}`, r.failedSample[k][0], want);
  for (const [k, want] of Object.entries(e.maxAbsChangeAt ?? {})) close(`${c.name}: max |change| at ${k}`, r.summary[k].maxAbsChange, want, 1e-12);
  for (const [k, want] of Object.entries(e.worstSampleAt ?? {})) same(`${c.name}: worst sample at ${k}`, r.summary[k].worstSample, want);
  if (e.nominalIdentity) {
    const nominal = r.severity.indexOf(0);
    same(`${c.name}: nominal is the original prediction`, Array.from(r.challengedPrediction[nominal][0]), Array.from(r.originalPrediction));
  }
  if ("diagnosticsAvailable" in e) same(`${c.name}: diagnostics`, r.diagnosticsAvailable, e.diagnosticsAvailable);
  if (e.severityUnits) same(`${c.name}: severity units`, r.design.severityUnits, e.severityUnits);
  if (e.order) same(`${c.name}: order`, r.design.order, e.order);
  if ("qualified" in e) same(`${c.name}: qualified`, r.qualified, e.qualified);
  const columns = (cube, cols) => r.ids.map((_, i) => cols.map((k) => cube[k][0][i]));
  if (e.changeColumns) close(`${c.name}: change at ±1 (pinned NumPy port)`, columns(r.change, e.changeColumns.columns), e.changeColumns.value, e.changeColumns.absTol);
  if (e.t2Columns) close(`${c.name}: T² at ±1`, columns(r.t2, e.t2Columns.columns), e.t2Columns.value, e.t2Columns.absTol);
  if (e.qColumns) close(`${c.name}: Q at ±1`, columns(r.q, e.qColumns.columns), e.qColumns.value, 0, e.qColumns.relTol);
  if (e.nominalT2) close(`${c.name}: nominal T²`, r.t2[1][0], e.nominalT2.value, e.nominalT2.absTol);
  if (e.nominalQ) close(`${c.name}: nominal Q`, r.q[1][0], e.nominalQ.value, 0, e.nominalQ.relTol);
  if (e.qLimit) close(`${c.name}: Q limit`, r.limits.q, e.qLimit.value, 0, e.qLimit.relTol);
  if (e.t2Limit) close(`${c.name}: T² limit`, r.limits.t2, e.t2Limit.value, 0, e.t2Limit.relTol);
}
{
  // nominalPredictionsAreReproducedExactly, with the PLS pipeline.
  const c = patworks.challenge.nominal;
  const Xt = datasetOf(shiftData.Xtest, "T");
  const original = (await shiftModel.predict(Xt)).values;
  for (const kind of c.kinds) {
    const r = await pw.challengeModel(shiftModel, Xt, kind, c.severity, { limit: c.limit, requiredChannels: shiftData.features, y: null });
    same(`nominal ${kind}: grid`, r.severity, [-0.5, 0, 0.5]);
    same(`nominal ${kind}: nominal added`, r.design.nominalAdded, true);
    same(`nominal ${kind}: nominal predictions exact`, Array.from(r.challengedPrediction[1][0]), Array.from(original));
    same(`nominal ${kind}: identity error`, r.nominalIdentityError, 0);
    same(`nominal ${kind}: nominal passes`, r.summary[1].status, "pass");
  }
  // The gain response of the PLS pipeline: (1 + s) X b + b0.
  const g = patworks.challenge.plsGain;
  const r = await pw.challengeModel(shiftModel, Xt, "gain", g.severity, { limit: 1, y: null });
  const signal = Array.from({ length: Xt.rows }, (_, i) => shiftData.features.reduce((s, j, k) => s + Xt.X[i * Xt.cols + j] * shiftModel.coef[k], 0));
  close("PLS pipeline gain response", r.ids.map((_, i) => r.severity.map((s, k) => r.challengedPrediction[k][0][i])), signal.map((v) => r.severity.map((s) => (1 + s) * v + shiftModel.intercept)), g.absTol);
  // A combined disturbance that touches every component leaves nominal exact; broadening 0 is the identity.
  const comb = await pw.challengeModel(shiftModel, Xt, "combined", [0.5, 1], { limit: 1, y: null, requiredChannels: shiftData.features, combination: { broadening: 1, shift: 0.5, gain: 0.01, offset: 0.001, tilt: 0.001, noise: 0.001 } });
  same("combined: nominal exact", Array.from(comb.challengedPrediction[0][0]), Array.from(original));
  same("combined: identity error 0", comb.nominalIdentityError, 0);
  const noise = await pw.challengeModel(shiftModel, Xt, "noise", [0.01], { limit: 1, y: null, numRepeats: 3 });
  same("noise repeats: nominal exact in every repeat", noise.challengedPrediction[0].map((v) => Array.from(v)), [0, 1, 2].map(() => Array.from(original)));
}
{
  const c = patworks.challenge.compare;
  const data = datasetOf(c.X, "T", { y: c.y });
  const run = (kind, limit) => pw.challengeModel(models[kind](), data, "gain", c.grid, { limit, mandatoryRange: c.mandatoryRange });
  const ra = await run(c.models.a.kind, c.limit);
  const rb = await run(c.models.b.kind, c.limit);
  same("compare: passes of A", ra.summary.filter((s) => s.status === "pass").length, c.expect.passesA);
  same("compare: passes of B", rb.summary.filter((s) => s.status === "pass").length, c.expect.passesB);
  const cmp = await pw.compareChallenges(ra, rb, { names: c.names });
  const p = cmp.procedures;
  same("compare: qualified", p.map((x) => x.qualified), c.expect.qualified);
  close("compare: nominal RMSEP", p.map((x) => x.nominalRMSEP), c.expect.nominalRMSEP, 1e-12);
  same("compare: mandatory tested", p.map((x) => x.mandatoryTested), c.expect.mandatoryTested);
  same("compare: mandatory passed", p.map((x) => x.mandatoryPassed), c.expect.mandatoryPassed);
  close("compare: first mandatory failure", p.map((x) => x.firstMandatoryFailure), c.expect.firstMandatoryFailure);
  close("compare: rank", p.map((x) => x.rank), c.expect.rank);
  same("compare: recommended", cmp.recommended, c.expect.recommended);
  check("compare: decision says disqualified", cmp.decision.includes(c.expect.decisionContains), cmp.decision);
  same("compare: status A at 0.1", cmp.bySeverity[4].statusA, c.expect.statusA5);
  same("compare: mandatory failures of A", ra.mandatoryFailures, c.expect.mandatoryFailuresA);
  same("compare: B qualified", rb.qualified, c.expect.qualifiedB);
  const rc = await run(c.models.b.kind, c.expect.mismatchLimit);
  await expectError("compare: different limits", () => pw.compareChallenges(ra, rc), c.expect.mismatchError);
  await expectError("compare: not a challenge", () => pw.compareChallenges(ra, { summary: 1 }), "patworks:validation:InvalidChallengeResult");
}

section("plsInnerRelations (InnerRelationsDataTest)");
{
  const h = patworks.innerRelations.hand;
  const data = datasetOf(h.X, "C", { y: h.y });
  const fitted = await pw.pipeline(pw.pls({ components: h.components })).fit(data);
  const r = await fitted.plsInnerRelations(data);
  close("hand case: t1", r.xScores.map((row) => row[0]), h.expectT1, h.absTol);
  close("hand case: u1", r.yScores.map((row) => row[0]), h.expectU1, h.absTol);
  close("hand case: q1", r.responseLoadings[0], h.expectQ1, h.absTol);
  same("hand case: mode", r.yScoreMode, "deflated");
  same("hand case: valid", r.validComponents, [true, true]);
  const z = patworks.innerRelations.zero;
  const zd = datasetOf(z.X, "C", { y: z.y });
  const zf = await pw.pipeline(pw.pls({ components: z.components })).fit(zd);
  const zr = await zf.plsInnerRelations(zd);
  same("constant response: invalid components", zr.validComponents, z.expectValid);
  check("constant response: u all NaN", zr.yScores.every((row) => Array.from(row).every(Number.isNaN)));
  check("constant response: reasons given", zr.invalidReasons.every((s) => s.length > 0));
  close("constant response: residual SS after", zr.residualYSSAfter, z.expectAfter);
  await expectError("duplicate components", () => fitted.plsInnerRelations(data, { components: [1, 1] }), "patworks:diagnostics:InvalidComponent");
  await expectError("component beyond the model", () => fitted.plsInnerRelations(data, { components: [1, 3] }), "patworks:diagnostics:InvalidComponent");
  const pcr = await pw.pipeline(pw.pcr({ components: 1 })).fit(data);
  await expectError("PCR has no inner relations", () => pcr.plsInnerRelations(data), "patworks:diagnostics:InvalidModel");
  [fitted, zf, pcr].forEach((f) => f.dispose());
}

section("mccvOutlierMap (AuditNumericsFixesTest, MonteCarloSuiteTest)");
for (const c of patworks.mccv.tooFew) {
  await expectError(`${shape(c.X)[0]} rows for ${c.components} components`, () => pw.mccvOutlierMap(c.components, datasetOf(c.X, "S", { y: c.y }), { numResamples: c.numResamples }), c.error);
}
{
  const s = reference.mccv.spike;
  const c = patworks.mccv.spike;
  const r = await pw.mccvOutlierMap(c.components, datasetOf(s.X, "S", { y: s.y }), { numResamples: c.numResamples, seed: c.seed });
  check("y-assay spike: sample 2 flagged", r.flaggedIds.includes("S2"), JSON.stringify(r.flaggedIds));
  check("y-assay spike: y-error-suspect or joint-outlier", ["y-error-suspect", "joint-outlier"].includes(r.rows[1].category), r.rows[1].category);
}

// ------------------------------------------------------------ 2. independent reference
console.log(`\n${reference._source}`);

section("spectralDistance on beer (scipy cdist, explicit covariance)");
for (const c of reference.spectralDistance) {
  const pick = (dataset, [from, to]) => {
    const rows = dataset.take(Array.from({ length: to - from }, (_, i) => from + i));
    if (!c.columns) return rows;
    return matrix(Array.from({ length: rows.rows }, (_, i) => c.columns.map((j) => rows.X[i * rows.cols + j])));
  };
  const options = { method: c.method };
  if (c.calibration) {
    options.calibration = c.columns ? matrix(Array.from({ length: cal.rows }, (_, i) => c.columns.map((j) => cal.X[i * cal.cols + j]))) : cal;
    options.regularization = c.regularization;
  }
  const r = await pw.spectralDistance(pick(test, c.rows), pick(cal, c.references), options);
  close(c.name, r.distances, c.expected, c.absTol, c.relTol);
  if (c.calibrationRank !== undefined) same(`${c.name}: calibration rank`, r.calibrationRank, c.calibrationRank);
}

section("detectionPerformance (brute-force Youden, scikit-learn ROC and AP)");
{
  const d = reference.detection;
  const r = await pw.detectionPerformance(d.truth, d.scores, { cohort: d.cohort });
  same("Youden threshold", r.threshold, d.youden.threshold);
  d.youden.summary.forEach((s, k) => {
    for (const [key, value] of Object.entries(s)) close(`${["calibration", "test"][k]}: ${key}`, r.summary[k][key], value, 1e-14);
  });
  const capped = await pw.detectionPerformance(d.truth, d.scores, { cohort: d.cohort, maxFalsePositiveRate: d.cap.maxFalsePositiveRate });
  same("false-positive cap threshold", capped.threshold, d.cap.threshold);
}

section("pairedClassifierComparison (scipy.stats binom and chi2, scikit-learn metrics)");
for (const c of reference.mcnemar.cases) {
  const [a, b] = discordantTables(c.b, c.c, 1, 1);
  const s = (await pw.pairedClassifierComparison(a, b)).summary;
  const label = `b=${c.b} c=${c.c}`;
  // scipy's binomial CDF and PATworks' gammaln sum agree to ~1e-13 relative
  // for these n (up to 10100); the chi-square tail is erfc vs scipy's chi2.sf.
  close(`${label}: exact p`, s.pValueExact, c.pValueExact, 0, 1e-11);
  close(`${label}: mid-p`, s.pValueMidP, c.pValueMidP, 0, 1e-11);
  close(`${label}: chi-square`, s.chiSquareCC, c.chiSquareCC, 0, 1e-15);
  close(`${label}: chi-square p`, s.pValueChiSquareCC, c.pValueChiSquareCC, 0, 1e-12);
}
{
  const k = reference.mcnemar.classes;
  const table = (pred) => k.observed.map((o, i) => ({ sampleId: `s${i}`, observed: o, predicted: pred[i] }));
  const r = await pw.pairedClassifierComparison(table(k.predictionA), table(k.predictionB));
  same("classes: b, c", [r.summary.onlyACorrect, r.summary.onlyBCorrect], [k.onlyA, k.onlyB]);
  close("classes: accuracy", [r.summary.accuracyA, r.summary.accuracyB], k.accuracy, 1e-15);
  close("classes: balanced accuracy", [r.summary.balancedAccuracyA, r.summary.balancedAccuracyB], k.balancedAccuracy, 1e-15);
  close("classes: MCC", [r.summary.mccA, r.summary.mccB], k.mcc, 1e-14);
  same("classes: no class is the last class", r.classOrder, k.labels);
}

section("modelContributions and plsInnerRelations on beer (ikpls, NumPy SVD polar factor)");
const tests6 = test.take([0, 1, 2, 3, 4, 5]);
const maxAbs = (m) => Math.max(...flat(m).map(Math.abs));
for (const [kind, template] of [
  ["pls", pw.pipeline(pw.pls({ components: reference.contributions.pls.components }))],
  ["pcr", pw.pipeline(pw.pcr({ components: reference.contributions.pcr.components }))],
]) {
  const ref = reference.contributions[kind];
  const fitted = await template.fit(cal);
  const r = await fitted.modelContributions(tests6);
  // Relative 1e-9 of the largest amplitude: two IKPLS / SVD implementations
  // agree to ~1e-12 relative; Q sums squares of residuals ~1e-2.
  close(`${kind}: Q amplitudes`, r.qAmplitude, ref.qAmplitude, 1e-9 * maxAbs(ref.qAmplitude));
  close(`${kind}: T² amplitudes`, r.t2Amplitude, ref.t2Amplitude, 1e-9 * maxAbs(ref.t2Amplitude));
  close(`${kind}: Q`, r.qResiduals, ref.q, 0, 1e-9);
  close(`${kind}: T²`, r.hotellingT2, ref.t2, 0, 1e-9);
  // PATworks' own relation (ContributionsExpansionTest): the row sums are the detectors' statistics.
  const d = await fitted.diagnostics(tests6);
  close(`${kind}: Q contributions sum to diagnostics() Q`, r.qContributions.map((row) => row.reduce((s, v) => s + v, 0)), d.rows.map((x) => x.q), 0, 1e-10);
  close(`${kind}: T² contributions sum to diagnostics() T²`, r.t2Contributions.map((row) => row.reduce((s, v) => s + v, 0)), d.rows.map((x) => x.t2), 0, 1e-10);
  // Reflection reverses the signed amplitudes (ContributionsExpansionTest).
  const mean = new Float64Array(cal.cols);
  for (let i = 0; i < cal.rows; i++) for (let j = 0; j < cal.cols; j++) mean[j] += cal.X[i * cal.cols + j] / cal.rows;
  const reflected = new pw.Dataset({ ...tests6, X: tests6.X.map((v, k) => 2 * mean[k % cal.cols] - v) });
  const rr = await fitted.modelContributions(reflected);
  close(`${kind}: reflection reverses Q amplitudes`, rr.qAmplitude, r.qAmplitude.map((row) => row.map((v) => -v)), 2e-10 * maxAbs(ref.qAmplitude) + 1e-12);
  close(`${kind}: reflection reverses T² amplitudes`, rr.t2Amplitude, r.t2Amplitude.map((row) => row.map((v) => -v)), 1e-8);
  fitted.dispose();
}
{
  const ref = reference.contributions.inner;
  const fitted = await pw.pipeline(pw.pls({ components: ref.components })).fit(cal);
  const scale = (m) => 1e-9 * maxAbs(m);
  const deflated = await fitted.plsInnerRelations(cal);
  close("inner: X scores", deflated.xScores, ref.xScores, scale(ref.xScores));
  close("inner: deflated Y scores", deflated.yScores, ref.deflated, scale(ref.deflated));
  close("inner: response loadings", deflated.responseLoadings, ref.responseLoadings, 0, 1e-10);
  close("inner: residual SS before", deflated.residualYSSBefore, ref.before, scale(ref.before));
  close("inner: residual SS after", deflated.residualYSSAfter, ref.after, scale(ref.before));
  check("inner: regression map residual ~ 0", deflated.regressionMapRelativeResidual < 1e-10, deflated.regressionMapRelativeResidual);
  const unit = await fitted.plsInnerRelations(cal, { yScoreMode: "unit-direction" });
  close("inner: unit-direction Y scores", unit.yScores, ref.unitDirection, scale(ref.unitDirection));
  const direct = await fitted.plsInnerRelations(cal, { yScoreMode: "direct-scores" });
  close("inner: direct-scores X scores", direct.xScores, ref.directScoresX, scale(ref.directScoresX));
  const projection = await fitted.plsInnerRelations(cal, { yScoreMode: "projection" });
  close("inner: projection Y scores", projection.yScores, ref.projection, scale(ref.projection));
  const held = await fitted.plsInnerRelations(tests6);
  close("inner: held-out X scores", held.xScores, ref.testX, scale(ref.testX));
  close("inner: held-out deflated Y scores", held.yScores, ref.testDeflated, scale(ref.testDeflated));
  const picked = await fitted.plsInnerRelations(cal, { components: [3, 1] });
  same("inner: components [3, 1]", picked.components, [3, 1]);
  close("inner: components [3, 1] still deflate", picked.yScores, deflated.yScores.map((row) => [row[2], row[0]]), 1e-13);
  fitted.dispose();
}

section("mccvOutlierMap on beer (NumPy MCCV on the documented mt19937ar splits, ikpls)");
for (const [name, ref, template, options] of [
  ["plain PLS", reference.mccv.plain, reference.mccv.plain.components, {}],
  ["grouped", reference.mccv.grouped, reference.mccv.grouped.components, { groups: reference.mccv.grouped.groups, sampleFraction: reference.mccv.grouped.sampleFraction }],
  ["SNV + PLS", reference.mccv.snv, pw.pipeline(pw.snv(), pw.pls({ components: reference.mccv.snv.components })), {}],
]) {
  const r = await timed(`mccv ${name}`, () => pw.mccvOutlierMap(template, cal, { numResamples: ref.numResamples, seed: ref.seed, ...options }));
  same(`${name}: test counts`, r.rows.map((x) => x.testCount), ref.testCount);
  // Predictions of two IKPLS implementations agree to ~1e-12 relative; the
  // per-sample averages of up to 60 errors keep that.
  for (const key of ["meanAbsError", "meanSignedError", "errorSD", "sampleRMSE"]) close(`${name}: ${key}`, r.rows.map((x) => x[key]), ref[key], 1e-10, 1e-9);
  close(`${name}: cut-offs`, [r.meanCutoff, r.sdCutoff], [ref.meanCutoff, ref.sdCutoff], 0, 1e-9);
  close(`${name}: pooled RMSE`, r.pooledRMSE, ref.pooledRMSE, 0, 1e-9);
  same(`${name}: categories`, r.rows.map((x) => x.category), ref.category);
  close(`${name}: first three splits' errors`, r.errors.map((row) => row.slice(0, 3)), ref.firstErrors, 1e-10, 1e-9);
}
{
  const r = await timed("mccv beer 250 splits", () => pw.mccvOutlierMap(4, cal));
  same("defaults: 250 splits", r.numResamples, 250);
  same("defaults: no failed split", r.failedSplits, 0);
}

section("challengeModel on beer (NumPy disturbances, ikpls PLS on channels 10..915)");
{
  const ref = reference.challenge;
  const keep = ref.model.requiredChannels;
  const fitted = await pw.pipeline(pw.selectFeatures({ features: keep }), pw.pls({ components: ref.model.components })).fit(cal);
  const rows = test.take(Array.from({ length: ref.model.testRows }, (_, i) => i));
  for (const s of ref.studies) {
    const options = { limit: s.limit, requiredChannels: keep, calibration: cal, seed: s.seed ?? 2300 };
    if (s.repeats) options.numRepeats = s.repeats;
    if (s.quantile) options.repeatQuantile = s.quantile;
    if (s.noiseSD) options.noiseSD = s.noiseSD;
    if (s.combination) options.combination = s.combination;
    if (s.criterion) options.criterion = s.criterion;
    const r = await timed(`challenge ${s.name}`, () => pw.challengeModel(fitted, rows, s.kind, s.grid, options));
    same(`${s.name}: grid`, r.severity, s.grid);
    // Predictions of beer (~10 °P) from two IKPLS implementations: 1e-9 absolute.
    close(`${s.name}: original predictions`, r.originalPrediction, s.original, 1e-9);
    s.rows.forEach((row, k) => {
      close(`${s.name} ${row.severity}: predictions`, r.challengedPrediction[k], row.challenged, 1e-9);
      if (!row.abstained) {
        close(`${s.name} ${row.severity}: T²`, r.t2[k], row.t2, 0, 1e-8);
        close(`${s.name} ${row.severity}: Q`, r.q[k], row.q, 0, 1e-8);
      }
      const sum = r.summary[k];
      same(`${s.name} ${row.severity}: status`, sum.status, row.status);
      for (const key of ["criterionValue", "criterionMean", "maxAbsChange", "bias", "rmsep", "meanChange"]) close(`${s.name} ${row.severity}: ${key}`, sum[key], row[key], 1e-9);
      for (const key of ["numFailedSamples", "numAlarms", "numSilentFailures", "lostChannels", "edgeChannels"]) same(`${s.name} ${row.severity}: ${key}`, sum[key], row[key]);
      same(`${s.name} ${row.severity}: lost channel indices`, r.lostChannelIndex[k], row.lost);
      same(`${s.name} ${row.severity}: edge channel indices`, r.edgeChannelIndex[k], row.edge);
      same(`${s.name} ${row.severity}: abstained`, r.abstained[k], row.abstained);
    });
    close(`${s.name}: passing range`, r.passingRange, s.passingRange);
    close(`${s.name}: T² limit`, r.limits.t2, s.t2Limit, 0, 1e-10);
    close(`${s.name}: Q limit`, r.limits.q, s.qLimit, 0, 1e-8);
  }
  fitted.dispose();
}

// ------------------------------------------------------------ 3. the API's contract
section("API contract");
{
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  await expectError("challenge without limit", () => pw.challengeModel(fitted, test, "gain", [0.01]), "patworks:validation:InvalidLimit");
  await expectError("challenge of a template", () => pw.challengeModel(pw.pipeline(pw.pls({ components: 2 })), test, "gain", [0.01], { limit: 1 }), "patworks:validation:UnfittedModel");
  await expectError("calibration rows that are not the model's", () => pw.challengeModel(fitted, test, "gain", [0.01], { limit: 1, calibration: test }), "patworks:validation:CalibrationMismatch");
  const mlr = await pw.pipeline(pw.selectFeatures({ features: [100, 200, 300] }), pw.mlr()).fit(cal);
  await expectError("T² and Q of an MLR", () => pw.challengeModel(mlr, test, "gain", [0.01], { limit: 1, calibration: cal }), "patworks:validation:DiagnosticsUnavailable");
  const r = await outcome(() => mlr.modelContributions(test));
  check("MLR contributions refused (UNSUPPORTED_MODEL)", r.error?.code === "UNSUPPORTED_MODEL", r.error?.message);
  await expectError("vendor convention", () => fitted.modelContributions(test, { convention: "vendor" }), "patworks:diagnostics:NativeOnly");
  const misspelt = await outcome(() => pw.challengeModel(fitted, test, "gain", [0.01], { limit: 1, Seed: 3 }));
  check("misspelt option refused", misspelt.error?.code === "INVALID_OPTION", misspelt.error?.message);
  // Repeat 1 equals the single-repeat study; the grid order changes nothing.
  const one = await pw.challengeModel(fitted, test, "noise", [0.001, 0.002], { limit: 1, seed: 11 });
  const reordered = await pw.challengeModel(fitted, test, "noise", [0.002, 0, 0.001], { limit: 1, seed: 11 });
  same("noise: grid order changes nothing", reordered.challengedPrediction.map((s) => Array.from(s[0])), one.challengedPrediction.map((s) => Array.from(s[0])));
  const three = await pw.challengeModel(fitted, test, "noise", [0.001, 0.002], { limit: 1, seed: 11, numRepeats: 3, repeatQuantile: 0.5 });
  same("noise: repeat 1 is the single-repeat study", three.challengedPrediction.map((s) => Array.from(s[0])), one.challengedPrediction.map((s) => Array.from(s[0])));
  const crit = three.repeatCriterion.map((v) => Array.from(v).sort((a, b) => a - b)[1]);
  close("noise: CriterionUpper is the ceil(0.5 R)-th smallest", three.summary.map((s) => s.criterionUpper), crit);
  const other = await pw.challengeModel(fitted, test, "noise", [0.001], { limit: 1, seed: 12 });
  check("noise: another seed, other draws", Array.from(other.challengedPrediction[1][0]).some((v, i) => v !== one.challengedPrediction[1][0][i]));
  check("every result frozen design", Object.isFrozen(one.design));
  [fitted, mlr].forEach((f) => f.dispose());
  await expectError("disposed model", () => pw.challengeModel(fitted, test, "gain", [0.01], { limit: 1 }), "patworks:validation:UnfittedModel");
  await expectError("mccv with too few groups", () => pw.mccvOutlierMap(2, cal, { groups: cal.ids.map((_, i) => `g${i % 3}`) }), "patworks:outliers:TooFewGroups");
  await expectError("mccv with too few splits", () => pw.mccvOutlierMap(2, cal, { numResamples: 10 }), "MATLAB:validators:mustBeGreaterThanOrEqual");
  {
    // MSC reads the flat spectrum in every split, in training or held out: no map, rather than one of inliers.
    const flatOne = (at) => new pw.Dataset({ ids: cal.ids, X: cal.X.map((v, k) => (Math.floor(k / cal.cols) === at ? 0.25 : v)), y: cal.y, axis: cal.axis });
    const msc = pw.pipeline(pw.msc(), pw.pls({ components: 2 }));
    const words = `No split could be fitted, so there is no map. The first of 20: MSC is undefined for flat spectra: ${cal.ids[7]}.`;
    const e = (await outcome(() => pw.mccvOutlierMap(msc, flatOne(7), { numResamples: 20 }))).error;
    check(`mccv when every split fails: "${words}"`, e?.code === "FLAT_SPECTRUM" && e.message === words && String(e.details?.ids) === cal.ids[7], `${e?.code}: ${e?.message}`);
    // Before SNV, first in the chain, the spectrum is refused before the first split.
    const first = (await outcome(() => pw.mccvOutlierMap(pw.pipeline(pw.snv(), pw.pls({ components: 2 })), flatOne(7), { numResamples: 20 }))).error;
    check("mccv with a flat spectrum before SNV: refused by its id", first?.code === "FLAT_SPECTRUM" && first.message === `SNV is undefined for flat spectra: ${cal.ids[7]}.`, `${first?.code}: ${first?.message}`);
    // Not only flat spectra: more components than the variables of a step before the model.
    const few = (await outcome(() => pw.mccvOutlierMap(pw.pipeline(pw.pca({ numComponents: 2 }), pw.pls({ components: 3 })), cal, { numResamples: 20 }))).error;
    check("mccv with more components than variables: why", few?.details?.id === "patworks:regression:TooManyComponents" && /The first of 20: 3 components are more than/.test(few.message), `${few?.code} ${few?.details?.id}: ${few?.message}`);
  }
  await expectError("detection labels", () => pw.detectionPerformance([1, 2], [0.1, 0.2]), "patworks:metrics:DetectionLabels");
  await expectError("distance axes", () => pw.spectralDistance(test, datasetOf([[1, 2]], "Z")), "patworks:metrics:DistanceWidth");
  await expectError("paired names", () => pw.pairedClassifierComparison([], [], { modelNames: ["A", "A"] }), "patworks:metrics:PairNames");
}

// ================================================== validation group, part 2: assessSpectralPrecision, writeSpectralPrecisionReport, propagateSpectralUncertainty
//
// 1. PATworks' cases, precision_patworks.json (tools/extract_precision_fixtures.py):
//    spectral_precision_reference.json (the NumPy port PATworks pins its
//    estimator to; AbsTol 1e-10, RelTol 1e-9 as SpectralPrecisionTest) and
//    the hand cases of SpectralPrecisionTest and MonteCarloSuiteTest with
//    their tolerances and error ids.
// 2. The independent NumPy/SciPy reference precision_reference.json
//    (tools/make_precision_reference.py): the bootstrap intervals and the
//    propagation on the documented mt19937ar streams.
const precisionFixture = JSON.parse(readFileSync(fixtures + "precision_patworks.json", "utf8"), revive);
const precisionReference = JSON.parse(readFileSync(fixtures + "precision_reference.json", "utf8"), revive);
const P = precisionFixture.precision.cases;
const nestedX = precisionFixture.precision.nestedStudy.X;
const nestedStudy = precisionFixture.precision.nestedStudy.study;
const pick = (study, rows) => Object.fromEntries(Object.entries(study).map(([k, v]) => [k, rows.map((i) => v[i])]));
const where = (table, pred) => table.filter(pred);
const col = (rows, key, j) => rows.map((r) => (j === undefined ? r[key] : r[key][j]));

section("validation part 2: PATworks' cases (SpectralPrecisionTest, MonteCarloSuiteTest)");
{
  // The NumPy port PATworks pins its estimator to.
  for (const c of P.reference.cases) {
    const p = c.X[0].length;
    const study = { Material: c.Material, AcquisitionOrder: c.Order, ...c.IDs };
    const scans = [...new Set(c.Scans)];
    const preps = [...new Set(c.Preparations)];
    const rr = await pw.assessSpectralPrecision(matrix(c.X), study, { scansPerResult: scans, preparationsPerResult: preps, numSimulations: 0, ...(c.Coefficients ? { model: c.Coefficients } : {}) });
    same(`${c.Name}: sources`, col(rr.components, "source"), c.Sources);
    same(`${c.Name}: pairs, patterns`, [rr.design.counts[0].pairs, rr.design.counts[0].patterns], [c.Pairs, c.Patterns]);
    const signed = c.Signed.slice(0, p);
    close(`${c.Name}: signed components (AbsTol 1e-10, RelTol 1e-9)`, rr.components.map((r) => r.signedVariance), signed[0].map((_, j) => signed.map((row) => row[j])), 1e-10, 1e-9);
    const cons = c.Constrained.slice(0, p);
    close(`${c.Name}: nonnegative components`, rr.components.map((r) => r.variance), cons[0].map((_, j) => cons.map((row) => row[j])), 1e-10, 1e-9);
    const scope = c.Scope.map((s, t) => where(rr.precision, (r) => r.scope === s && r.preparations === c.Preparations[t] && r.scans === c.Scans[t]));
    check(`${c.Name}: one precision row per scope`, scope.every((rows) => rows.length === 1));
    close(`${c.Name}: scope variances`, scope.map((rows) => rows[0].variance), c.Scope.map((_, t) => c.ScopeVariance.slice(0, p).map((row) => row[t])), 1e-10, 1e-9);
    if (c.Coefficients) {
      close(`${c.Name}: response components`, rr.response.components.map((r) => [r.signedVariance, r.variance]), c.Signed[p].map((s, j) => [s, c.Constrained[p][j]]), 1e-10, 1e-9);
    }
    for (const a of c.Averaging) {
      const row = where(rr.averagingCheck, (r) => r.scans === a.Scans)[0];
      same(`${c.Name}: averaging m=${a.Scans} df, blocks`, [row.df, row.blocks], [a.DF, a.Blocks]);
      if (a.DF > 0) close(`${c.Name}: averaging m=${a.Scans} observed (AbsTol 1e-12, RelTol 1e-10)`, row.observedMeanVariance, a.Observed.slice(0, p).reduce((s, v) => s + v, 0) / p, 1e-12, 1e-10);
      else check(`${c.Name}: averaging m=${a.Scans} observed NaN`, Number.isNaN(row.observedMeanVariance));
    }
    if (c.Name === "negative") {
      const prep = rr.components[1];
      check("negative: preparation on the boundary, variance 0", prep.boundary.every(Boolean) && prep.variance.every((v) => v === 0));
    }
  }
  const X = matrix(nestedX);
  const study = nestedStudy;
  // Closed forms of the balanced nested study.
  const v = P.nested.variance;
  let rr = await pw.assessSpectralPrecision(X, study, { scansPerResult: [4], numSimulations: 0 });
  same("nested: sources", col(rr.components, "source"), ["Scan", "Preparation", "Day", "Lab"]);
  close("nested: channel 1 components 2, 7, 28, 112 (AbsTol 1e-9)", col(rr.components, "variance", 0), v, 1e-9);
  close("nested: channel 2 four times (AbsTol 1e-8)", col(rr.components, "variance", 1), v.map((x) => 4 * x), 1e-8);
  close("nested: signed = nonnegative", rr.components.map((r) => r.signedVariance), rr.components.map((r) => r.variance), 1e-9);
  const four = where(rr.precision, (r) => r.scans === 4);
  same("nested: scopes", col(four, "scope"), P.nested.fourScopes);
  close("nested: SD of four scans (AbsTol 1e-8)", col(four, "sd", 0), P.nested.fourSD, 1e-8);
  close("nested: SD of channel 2", col(four, "sd", 1), P.nested.fourSD.map((x) => 2 * x), 1e-8);
  same("nested: includes", four[1].includes, P.nested.includes2);
  same("nested: pairs", rr.design.counts[0].pairs, 120);
  check("nested: four scans noted as a projection", rr.design.notes.some((n) => n.includes("4") && n.includes("projection")), rr.design.notes.join(" | "));
  // Spectra to result through b = [2, -1].
  rr = await pw.assessSpectralPrecision(X, study, { model: [2, -1], numSimulations: 0 });
  close("projection: no response variance (AbsTol 1e-12)", col(rr.response.components, "variance"), [0, 0, 0, 0], 1e-12);
  close("projection: no response SD", where(rr.response.precision, (r) => r.estimable).map((r) => r.sd), where(rr.response.precision, (r) => r.estimable).map(() => 0), 1e-12);
  close("projection: diagonal-only would claim 8 times", rr.components.map((r) => 4 * r.variance[0] + r.variance[1]), v.map((x) => 8 * x), 1e-8);
  same("projection: every prediction -7", rr.observations.map((o) => o.prediction[0]), Array(16).fill(-7));
  // Drift: consecutive rescans alike.
  const drift = P.reference.cases.find((c) => c.Name === "drift");
  const dstudy = { Material: drift.Material, Preparation: drift.IDs.Preparation, AcquisitionOrder: drift.Order };
  rr = await pw.assessSpectralPrecision(matrix(drift.X), dstudy, { model: [1, 0], scansPerResult: [1, 2, 4], numSimulations: 0 });
  const chk = rr.response.averagingCheck;
  close("drift: observed variance of 4-scan means (RelTol 1e-10)", chk[2].observedVariance, drift.Averaging[2].Observed[0], 0, 1e-10);
  close("drift: projected s2_scan/4 (RelTol 1e-9)", chk[2].projectedVariance, drift.Constrained[0][0] / 4, 0, 1e-9);
  check("drift: ratio above 5", chk[2].ratio > 5, String(chk[2].ratio));
  close("drift: ratio 1 for single scans", chk[0].ratio, 1, 1e-10);
  same("drift: order basis", rr.design.orderBasis, "AcquisitionOrder");
  const plain = await pw.assessSpectralPrecision(matrix(drift.X), { Material: drift.Material, Preparation: drift.IDs.Preparation }, { model: [1, 0], scansPerResult: [1, 2, 4], numSimulations: 0 });
  same("drift: row order without AcquisitionOrder", plain.design.orderBasis, "row order");
  close("drift: single-scan check unchanged", plain.response.averagingCheck[0].observedVariance, chk[0].observedVariance, 0, 1e-10);
  // Aliased factors keep their sum.
  rr = await pw.assessSpectralPrecision(X, { ...study, Analyst: study.Day }, { numSimulations: 0 });
  const da = where(rr.components, (r) => r.source === "Day" || r.source === "Analyst");
  check("aliased: Day and Analyst not estimable, NaN", da.every((r) => !r.estimable && r.variance.every(Number.isNaN)));
  const inter = where(rr.precision, (r) => r.scope === "intermediate" && r.scans === 1)[0];
  check("aliased: intermediate estimable", inter.estimable);
  close("aliased: intermediate SD sqrt(37) (AbsTol 1e-8)", inter.sd[0], P.aliased.interSD, 1e-8);
  check("aliased: Day's note names Analyst", where(rr.design.sources, (r) => r.source === "Day")[0].note.includes("Analyst"));
  check("aliased: design note", rr.design.notes.some((n) => n.includes("Day") && n.includes("Analyst")));
  // Inadequate replication is disclosed.
  rr = await pw.assessSpectralPrecision(matrix(P.inadequate.lab1Rows.map((i) => nestedX[i])), pick(study, P.inadequate.lab1Rows), { numSimulations: 0 });
  const repro = where(rr.precision, (r) => r.scope === "reproducibility");
  check("one lab: reproducibility not estimable, NaN, reason names laboratories", repro.every((r) => !r.estimable && r.sd.every(Number.isNaN) && r.reason.includes("laboratories")));
  rr = await pw.assessSpectralPrecision(matrix(P.inadequate.singleRows.map((i) => nestedX[i])), pick(study, P.inadequate.singleRows), { scansPerResult: [1, 4], numSimulations: 0 });
  check("single scans: scan not estimable", !rr.components[0].estimable);
  check("single scans: note names Preparation", where(rr.design.sources, (r) => r.source === "Scan")[0].note.includes("Preparation"));
  same("single scans: repeatability estimable [1 4]", col(where(rr.precision, (r) => r.scope === "repeatability"), "estimable"), [true, false]);
  check("single scans: no scan scope", !where(rr.precision, (r) => r.scope === "scan").some((r) => r.estimable));
  // Row order and identity.
  const base = await pw.assessSpectralPrecision(X, study, { numSimulations: 0 });
  const order = P.rowOrder.order;
  const moved = await pw.assessSpectralPrecision(matrix(order.map((i) => nestedX[i])), pick(study, order), { numSimulations: 0 });
  close("row order changes nothing", moved.components.map((r) => r.variance), base.components.map((r) => r.variance), 1e-10);
  const ids = Array.from({ length: 16 }, (_, i) => `S${i + 1}`);
  const d = new pw.Dataset({ ...datasetOf(nestedX, "S", { axis: [1100, 1200] }), axisUnit: "nm" });
  const withIds = { ...study, ScanID: ids };
  const joined = await pw.assessSpectralPrecision(d, pick(withIds, order), { numSimulations: 0 });
  close("joined on ScanID: same components", joined.components.map((r) => r.variance), base.components.map((r) => r.variance), 1e-10);
  same("joined: alignment", joined.design.alignment, "joined on ScanID = SampleID");
  same("joined: scan ids in dataset order", joined.observations.map((o) => o.scanId), ids);
  same("joined: axis units", joined.axisUnits, "nm");
  await expectError("15 study rows for 16 scans (dataset)", () => pw.assessSpectralPrecision(d, pick(withIds, order.slice(0, 15))), "patworks:validation:ScanAlignment");
  await expectError("unknown ScanID", () => pw.assessSpectralPrecision(d, { ...withIds, ScanID: ids.map((s, i) => (i === 2 ? "S99" : s)) }), "patworks:validation:ScanAlignment");
  await expectError("duplicate ScanID", () => pw.assessSpectralPrecision(X, { ...withIds, ScanID: ids.map((s, i) => (i === 1 ? ids[0] : s)) }), "patworks:validation:ScanID");
  await expectError("15 study rows for 16 scans", () => pw.assessSpectralPrecision(X, pick(withIds, order.slice(0, 15))), "patworks:validation:ScanAlignment");
  await expectError("axis of 3 for 2 channels", () => pw.assessSpectralPrecision(X, study, { axis: [1, 2, 3] }), "patworks:validation:AxisMismatch");
  const { Material, ...noMaterial } = study;
  await expectError("no Material", () => pw.assessSpectralPrecision(X, noMaterial), "patworks:validation:Material");
  // Exclusions are traced.
  const ex = nestedX.map((r) => r.slice());
  ex[2][1] = NaN;
  rr = await pw.assessSpectralPrecision(matrix(ex), { ...study, ExclusionReason: Array.from({ length: 16 }, (_, i) => (i === 4 ? "probe fouled" : "")), Preparation: study.Preparation.map((p, i) => (i === 6 ? null : p)) }, { numSimulations: 0 });
  same("exclusions: rows", col(rr.exclusions, "originalRow"), P.exclusions.rows);
  same("exclusions: reasons", col(rr.exclusions, "reason"), P.exclusions.reasons);
  same("exclusions: 13 scans used", [rr.observations.length, rr.design.counts[0].scans], [13, 13]);
  // Conditions keep their sign.
  const k = P.contrasts;
  rr = await pw.assessSpectralPrecision(matrix(k.X), k.study, { numSimulations: 0 });
  close("moving: components 8, 4, 28, 112 (AbsTol 1e-9)", col(where(rr.components, (r) => r.condition === "moving"), "variance", 0), k.moving, 1e-9);
  same("contrasts: baseline, materials, unmatched", [rr.contrasts[0].baseline, col(rr.contrasts, "materials"), col(rr.contrasts, "unmatchedMaterials")], ["static", [1, 1, 1, 1], [1, 1, 1, 1]]);
  close("contrasts: channel 1 [6 -3 0 0]", col(rr.contrasts, "signedDifference", 0), k.signed1, 1e-9);
  close("contrasts: channel 2 [24 -12 0 0]", col(rr.contrasts, "signedDifference", 1), k.signed2, 1e-9);
  const reverse = await pw.assessSpectralPrecision(matrix(k.X), k.study, { numSimulations: 0, baselineCondition: "moving" });
  close("contrasts: reversed baseline", col(reverse.contrasts, "signedDifference", 0), k.reverse1, 1e-9);
  await expectError("unknown baseline condition", () => pw.assessSpectralPrecision(matrix(k.X), k.study, { baselineCondition: "dynamic" }), "patworks:validation:Condition");
  // Planning reduces only the scan term.
  const pl = P.planning;
  rr = await pw.assessSpectralPrecision(X, study, { model: [1, 0], scansPerResult: [1, 2, 4, 8, 16], preparationsPerResult: [1, 2], targetSD: 2.5, cost: [10, 1], numSimulations: 0 });
  const one = where(rr.planning, (r) => r.preparations === 1);
  close("planning: SD² = 7 + 2/m (AbsTol 1e-9)", one.map((r) => r.sd ** 2), pl.variance1, 1e-9);
  close("planning: floor sqrt(7)", col(one, "floorSD"), one.map(() => pl.floor), 1e-9);
  close("planning: scan share 2/9 (AbsTol 1e-12)", one[0].scanShare, pl.share, 1e-12);
  same("planning: cost 10 + m", col(one, "cost"), pl.cost);
  close("planning: two preparations 3.5 + 1/m", where(rr.planning, (r) => r.preparations === 2).map((r) => r.sd ** 2), pl.variance2, 1e-9);
  let advice = rr.recommendation[0];
  check("planning: no tested scan count meets 2.5, required Inf", Number.isNaN(advice.firstScansMeetingTarget) && advice.requiredScans === Infinity);
  same("planning: suggested design and basis", [advice.suggestedDesign, advice.suggestedBasis], [pl.suggested, pl.basis]);
  close("planning: optimal scans sqrt(20/7)", advice.optimalScansPerPreparation, pl.optimal, 1e-9);
  check("planning: average preparations", advice.decision.includes("Average preparations"), advice.decision);
  rr = await pw.assessSpectralPrecision(X, study, { model: [1, 0], scansPerResult: [1, 2, 4, 8], targetSD: pl.reachable.targetSD, numSimulations: 0 });
  advice = rr.recommendation[0];
  same("planning 2.8: first 4, required 3", [advice.firstScansMeetingTarget, advice.requiredScans], [pl.reachable.first, pl.reachable.required]);
  check("planning 2.8: more scans help", advice.decision.startsWith(pl.reachable.startsWith), advice.decision);
  rr = await pw.assessSpectralPrecision(X, study, { model: [1, 0], targetSD: pl.below.targetSD, numSimulations: 0 });
  check("planning 1: below the floor, nothing suggested", rr.recommendation[0].decision.includes(pl.below.contains) && rr.recommendation[0].suggestedDesign === "");
  // Spectra only.
  rr = await pw.assessSpectralPrecision(X, study, { numSimulations: 0 });
  check("spectra only: no response tables", rr.response.components.length === 0 && rr.response.precision.length === 0);
  same("spectra only: quantity", rr.planning[0].quantity, "RMS over channels");
  close("spectra only: SD sqrt(mean([9 36]))", rr.planning[0].sd, P.spectraOnly.sd, 1e-9);
  check("spectra only: no planning intervals", rr.planning.every((r) => Number.isNaN(r.lower)));
  close("spectra only: RMSSD", where(rr.precision, (r) => r.scope === "repeatability" && r.scans === 1)[0].rmsSD, P.spectraOnly.sd, 1e-9);
  close("spectra only: shares [2 7 28 112]/149 (AbsTol 1e-12)", col(rr.components, "share"), P.spectraOnly.share, 1e-12);
  // Wide spectra.
  const pw3000 = P.wide.p;
  const scale = Array.from({ length: pw3000 }, (_, j) => 1 + j / pw3000);
  const wide = { X: Float64Array.from(nestedX.flatMap((r) => scale.map((s) => r[0] * s))), rows: 16, cols: pw3000 };
  rr = await timed("precision 16 x 3000", () => pw.assessSpectralPrecision(wide, study, { numSimulations: 0 }));
  close("wide: components [2 7 28 112] scale² (RelTol 1e-9)", rr.components.map((r) => r.variance), v.map((x) => scale.map((s) => x * s * s)), 0, 1e-9);
  check("wide: under 30 s (PATworks' bound)", timings["precision 16 x 3000"] < 30000);
  // Invalid settings.
  await expectError("one bootstrap draw", () => pw.assessSpectralPrecision(X, study, { numSimulations: 1 }), "patworks:validation:Simulations");
  await expectError("negative target", () => pw.assessSpectralPrecision(X, study, { targetSD: -1 }), "patworks:validation:Limit");
  await expectError("half a cost", () => pw.assessSpectralPrecision(X, study, { cost: [1, NaN] }), "patworks:validation:Cost");
  await expectError("coefficients of 3 channels", () => pw.assessSpectralPrecision(X, study, { model: [1, 1, 1] }), "patworks:validation:Model");
  await expectError("one name for two responses", () => pw.assessSpectralPrecision(X, study, { model: [[1, 1], [1, 1]], responseNames: "a" }), "patworks:validation:Model");
  await expectError("a model that is neither", () => pw.assessSpectralPrecision(X, study, { model: { a: 1 } }), "patworks:validation:Model");
  await expectError("no study", () => pw.assessSpectralPrecision(X), "patworks:validation:Input");
  await expectError("not spectra", () => pw.assessSpectralPrecision("X", study), "patworks:validation:Input");
  await expectError("unknown mapped field", () => pw.assessSpectralPrecision(X, study, { columnMap: { Unknown: "Lab" } }), "patworks:validation:Mapping");
  await expectError("every scan excluded", () => pw.assessSpectralPrecision(X, { ...study, ExclusionReason: Array(16).fill("bad") }), "patworks:validation:NoScans");
  // ColumnMap.
  const renamed = { Blend: study.Material, Cup: study.Preparation, Day: study.Day, Lab: study.Lab };
  rr = await pw.assessSpectralPrecision(X, renamed, { columnMap: { Material: "Blend", Preparation: "Cup" }, numSimulations: 0 });
  close("columnMap: renamed headings", col(rr.components, "variance", 0), v, 1e-9);
  await expectError("two columns of one name by columnMap", () => pw.assessSpectralPrecision(X, study, { columnMap: { Material: "Day" } }), "patworks:validation:Mapping");
  // The columns of the dataset itself, the same table as CSV text, and the samples of a dataset (alignStudy).
  {
    const ids = Array.from({ length: 16 }, (_, i) => `S${i + 1}`);
    const order = Array.from({ length: 16 }, (_, i) => 16 - i);
    const columns = { ...study, AcquisitionOrder: order };
    const table = Object.entries(columns).map(([name, values]) => ({ name, values: Array.from(values) }));
    const scans = new pw.Dataset({ name: "scans", axis: Float64Array.of(1100, 1200), axisName: "Wavelength", axisUnit: "nm", X: Float64Array.from(nestedX.flat()), y: new Float64Array(16).fill(NaN), ids, roles: ids.map(() => "calibration"), sourceRows: ids.map((_, i) => i), samples: table });
    const options = { model: [1, 0], numSimulations: 20, spectralIntervals: true };
    const { design, ...base } = await pw.assessSpectralPrecision(scans, columns, options);
    const says = async (what, study, X = scans, more = {}, alignment = "row order") => {
      const { design: its, ...found } = await pw.assessSpectralPrecision(X, study, { ...options, ...more });
      const plain = (result) => JSON.stringify({ ...result, options: null, observations: result.observations.map(({ scanId, sampleId, acquisitionOrder, ...row }) => row) }); // (names, and the order may be a time)
      check(`${what}: the numbers of the study given as columns`, plain(found) === plain(base) && its.orderBasis === "AcquisitionOrder", its.alignment);
      same(`${what}: how the rows were found`, its.alignment, alignment);
      return found;
    };
    const OWN = "columns of the dataset (ScanID = SampleID)";
    const own = await says("no study, a dataset with samples", undefined, scans, {}, OWN);
    same("... whose scans have its ids (ScanID = SampleID)", own.observations.map((row) => row.scanId), ids);
    await says("null", null, scans, {}, OWN);
    const grouped = scans.withGroups("Preparation").withoutSamples("Preparation");
    check("(a dataset whose preparations are its groups alone)", grouped.groups.length === 16 && !grouped.samples.names.includes("Preparation"));
    await says("the groups are one of the columns", undefined, grouped, {}, OWN);
    const named = new pw.Dataset({ ...scans, samples: table.map(({ name, values }) => ({ name: name === "Material" ? "Blend" : name, values })) });
    await says("columnMap for the dataset's own columns", undefined, named, { columnMap: { Material: "Blend" } }, OWN);
    await expectError("the dataset has no Material", () => pw.assessSpectralPrecision(named), "patworks:validation:Material");
    await expectError("a dataset without columns and no study", () => pw.assessSpectralPrecision(scans.withoutSamples()), "patworks:validation:Input");
    const csv = (mark, names = Object.keys(columns)) => [names.join(mark), ...ids.map((_, i) => names.map((name) => columns[name][i]).join(mark))].join("\n");
    await says("CSV text", csv(","));
    await says("... with semicolons", csv(";"));
    const lines = csv(",").split("\n");
    const shuffled = [`ScanID,${lines[0]}`, ...ids.map((id, i) => `${id},${lines[i + 1]}`).reverse()].join("\n");
    await says("... with ScanID, in another order", shuffled, scans, {}, "joined on ScanID = SampleID");
    await says("... with ids under another heading", shuffled.replace("ScanID", "id"), scans, { columnMap: { ScanID: "id" } }, "joined on ScanID = SampleID");
    const days = csv(",").split("\n").map((line, i) => (i ? line.replace(/[^,]*$/, `2026-01-${String(order[i - 1]).padStart(2, "0")} 08:00`) : line)).join("\n");
    await says("... with times as the order of the scans", days);
    await says("the samples of a dataset", scans.samples, scans, {}, "joined on ScanID = SampleID");
    await says("... of one in another order", scans.take(Array.from({ length: 16 }, (_, i) => 15 - i)).samples, scans, {}, "joined on ScanID = SampleID");
    await says("... beside plain spectra", scans.samples, X, { axis: [1100, 1200], axisName: "Wavelength", axisUnits: "nm" });
    await expectError("CSV text without AcquisitionOrder that is a number", () => pw.assessSpectralPrecision(scans, csv(",").replace(/16$/m, "last")), "patworks:validation:AcquisitionOrder");
    await expectError("the name of a file", () => pw.assessSpectralPrecision(scans, "study.csv"), "patworks:validation:Input");
    await expectError("a table that is none", () => pw.assessSpectralPrecision(scans, "Material,Day\nA"), "patworks:validation:Input");
    await expectError("a dataset as the study", () => pw.assessSpectralPrecision(X, scans), "patworks:validation:Input");
    check("(the design is the same)", design.alignment === "row order");
  }
  // By material.
  const m = P.byMaterial;
  const pooled = await pw.assessSpectralPrecision(matrix(m.X), m.study, { model: [1, 0], numSimulations: 40 });
  rr = await pw.assessSpectralPrecision(matrix(m.X), m.study, { model: [1, 0], numSimulations: 40, byMaterial: true });
  close("byMaterial: pooled [10 35 140 560] (AbsTol 1e-8)", col(rr.components, "variance", 0), m.pooled, 1e-8);
  same("byMaterial: pooled tables unchanged", [rr.components, rr.precision, rr.response, rr.planning], [pooled.components, pooled.precision, pooled.response, pooled.planning]);
  check("byMaterial: off by default", pooled.byMaterial.components.length === 0);
  const by = rr.byMaterial.components;
  same("byMaterial: materials and sources", [col(by, "material"), col(by, "source")], [["1", "1", "1", "1", "2", "2", "2", "2"], ["Scan", "Preparation", "Day", "Lab", "Scan", "Preparation", "Day", "Lab"]]);
  close("byMaterial: material 1 (AbsTol 1e-9)", col(by.slice(0, 4), "variance", 0), m.material1, 1e-9);
  close("byMaterial: material 2 = 9 v (AbsTol 1e-8)", col(by.slice(4), "variance", 0), m.material2, 1e-8);
  close("byMaterial: material 2 channel 2 = 36 v (AbsTol 1e-7)", col(by.slice(4), "variance", 1), m.material2ch2, 1e-7);
  const rep = where(rr.byMaterial.precision, (r) => r.scope === "repeatability" && r.scans === 1);
  same("byMaterial: repeatability materials", col(rep, "material"), ["1", "2"]);
  close("byMaterial: repeatability SD sqrt([9 81])", col(rep, "sd", 0), m.repSD, 1e-9);
  close("byMaterial: response components [v; 9v]", col(rr.byMaterial.response.components, "variance"), [...m.material1, ...m.material2], 1e-8);
  const h = rr.byMaterial.homogeneity;
  same("homogeneity: 8 rows, largest 2, smallest 1", [h.length, [...new Set(col(h, "largestMaterial"))], [...new Set(col(h, "smallestMaterial"))]], [8, ["2"], ["1"]]);
  close("homogeneity: ratio 9 (RelTol 1e-9)", col(h, "ratio"), Array(8).fill(9), 0, 1e-9);
  close("homogeneity: median channel ratio 9", col(h.slice(0, 4), "medianChannelRatio"), Array(4).fill(9), 0, 1e-9);
  check("homogeneity: no channel ratio for responses", h.slice(4).every((r) => Number.isNaN(r.medianChannelRatio)));
  check("homogeneity: checks", h.slice(0, 4).every((r) => r.check === "not tested") && h.slice(4).every((r) => ["consistent", "different"].includes(r.check)));
  const noDraws = await pw.assessSpectralPrecision(matrix(m.X), m.study, { model: [1, 0], numSimulations: 0, byMaterial: true });
  check("homogeneity: not tested without intervals", noDraws.byMaterial.homogeneity.every((r) => r.check === "not tested"));
  // Spectral intervals.
  const si = P.spectralIntervals;
  rr = await pw.assessSpectralPrecision(matrix(si.X), si.study, { numSimulations: 50, seed: 5, spectralIntervals: true });
  const lowers = rr.components.flatMap((r) => r.lower.map((lo, j) => [lo, r.sd[j], r.upper[j]]));
  check("intervals: some bounded", lowers.some(([lo]) => Number.isFinite(lo)));
  check("intervals: lower <= SD <= upper (1e-12)", lowers.every(([lo, sd, hi]) => !Number.isFinite(lo) || (lo <= sd + 1e-12 && hi >= sd - 1e-12)));
  check("intervals: lower and upper finite together", lowers.every(([lo, , hi]) => Number.isFinite(lo) === Number.isFinite(hi)));
  const precRows = where(rr.precision, (r) => r.estimable).flatMap((r) => r.lower.map((lo, j) => [lo, r.sd[j], r.upper[j]]));
  check("intervals: scopes bounded and contain the SD", precRows.some(([lo]) => Number.isFinite(lo)) && precRows.every(([lo, sd, hi]) => !Number.isFinite(lo) || (lo <= sd + 1e-12 && hi >= sd - 1e-12)));
  const off = await pw.assessSpectralPrecision(matrix(si.X), si.study, { numSimulations: 50, seed: 5 });
  check("intervals: off by default", off.components.every((r) => r.lower.every(Number.isNaN)));
  same("intervals: same SDs", col(off.components, "sd"), col(rr.components, "sd"));
  const none = await pw.assessSpectralPrecision(matrix(si.X), si.study, { numSimulations: 0, spectralIntervals: true });
  check("intervals: none without draws", none.precision.every((r) => r.upper.every(Number.isNaN)));
  const small = await pw.assessSpectralPrecision(matrix(si.X), si.study, { numSimulations: 40, seed: 2, spectralIntervals: true, maxMemoryMB: 0.05 });
  const large = await pw.assessSpectralPrecision(matrix(si.X), si.study, { numSimulations: 40, seed: 2, spectralIntervals: true, maxMemoryMB: 64 });
  same("intervals: independent of maxMemoryMB", [col(small.components, "lower"), col(small.precision, "upper")], [col(large.components, "lower"), col(large.precision, "upper")]);
  const im = P.intervalsMatchResponse;
  rr = await pw.assessSpectralPrecision(matrix(im.X), im.study, { model: [1, 0, 0], scansPerResult: [1, 2], numSimulations: 60, seed: 9, spectralIntervals: true });
  check("intervals: response bounded", rr.response.components.every((r) => Number.isFinite(r.lower)));
  close("intervals: channel 1 = the response (AbsTol 1e-10)", [col(rr.components, "lower", 0), col(rr.components, "upper", 0)], [col(rr.response.components, "lower"), col(rr.response.components, "upper")], 1e-10);
  close("intervals: channel 1 scopes = the response", [col(rr.precision, "lower", 0), col(rr.precision, "upper", 0)], [col(rr.response.precision, "lower"), col(rr.response.precision, "upper")], 1e-10);
  // One scan per preparation: scan and preparation aliased.
  const as = P.aliasedScan;
  rr = await pw.assessSpectralPrecision(matrix(as.X), as.study, { model: [1, 0], scansPerResult: [1, 2, 4], targetSD: 1, numSimulations: 0 });
  close("aliased scan: one scan SD sqrt(4.55) (AbsTol 1e-12)", rr.planning[0].sd, as.sd, 1e-12);
  check("aliased scan: more scans not estimable, no floor or share", rr.planning.slice(1).every((r) => !r.estimable) && rr.planning.every((r) => Number.isNaN(r.floorSD) && Number.isNaN(r.scanShare)));
  advice = rr.recommendation[0];
  check("aliased scan: no floor, share or required scans", [advice.floorSD, advice.scanShare, advice.requiredScans].every(Number.isNaN));
  check("aliased scan: decision asks for rescans", advice.decision.includes("rescans") && advice.decision.includes("cannot be separated"), advice.decision);
  same("aliased scan: repeatability estimable", col(where(rr.response.precision, (r) => r.scope === "repeatability"), "estimable"), [true, false, false]);
  // Reused nested labels.
  const nl = P.nestedLabels;
  await expectError("preparation labels reused across days", () => pw.assessSpectralPrecision(X, { ...study, Preparation: nl.reusedPreparation }, { numSimulations: 0 }), "patworks:validation:NestedIdentity");
  await expectError("day labels reused across labs", () => pw.assessSpectralPrecision(X, { ...study, Day: nl.reusedDay }, { numSimulations: 0 }), "patworks:validation:NestedIdentity");
  const twice = Object.fromEntries(Object.entries(study).map(([key, values]) => [key, key === "Material" ? [...values, ...Array(16).fill("60")] : [...values, ...values]]));
  rr = await pw.assessSpectralPrecision(matrix([...nestedX, ...nestedX.map((r) => r.map((x) => x + 10))]), twice, { numSimulations: 0 });
  close("labels reused across materials are harmless", col(rr.components, "variance", 0), v, 1e-9);
  rr = await pw.assessSpectralPrecision(X, { ...study, Preparation: nl.compound }, { numSimulations: 0 });
  close("compound IDs restore the closed form", col(rr.components, "variance", 0), v, 1e-9);
  rr = await pw.assessSpectralPrecision(X, { ...study, Instrument: Array.from({ length: 16 }, (_, i) => (i % 2 ? "I2" : "I1")) }, { numSimulations: 0 });
  same("a preparation on two instruments is crossed", col(rr.components, "source"), ["Scan", "Preparation", "Day", "Instrument", "Lab"]);
  // Deterministic.
  const sinX = matrix(nestedX.map((r, i) => [r[0] + 0.1 * Math.sin(i + 1), r[1]]));
  const a1 = await pw.assessSpectralPrecision(sinX, study, { model: [1, 1], numSimulations: 40, seed: 3 });
  const a2 = await pw.assessSpectralPrecision(sinX, study, { model: [1, 1], numSimulations: 40, seed: 3 });
  same("same seed, same intervals", a1.response.precision, a2.response.precision);
  const a3 = await pw.assessSpectralPrecision(sinX, study, { model: [1, 1], numSimulations: 40, seed: 4 });
  check("another seed, other intervals", JSON.stringify(a3.response.precision) !== JSON.stringify(a1.response.precision));
  // The report (writeSpectralPrecisionReport), as content.
  const rs = P.report;
  const two = { ...m.study, Condition: Array(32).fill("static") };
  const otherCondition = { ...m.study, Condition: Array(32).fill("moving"), Preparation: m.study.Preparation.map((p) => String(Number(p) + 1000)) };
  const both = Object.fromEntries(Object.keys(two).map((key) => [key, [...two[key], ...otherCondition[key]]]));
  rr = await pw.assessSpectralPrecision(matrix([...m.X, ...m.X.map((r) => r.map((x) => 1.5 * x))]), both, { model: [1, 0], numSimulations: 20, byMaterial: true });
  const report = pw.writeSpectralPrecisionReport(rr);
  same("report: every table of PATworks' list (PNG and .mat not ported)", [...report.tables].sort(), [...rs.tables].sort());
  check("report: index.html and settings.json", "index.html" in report.files && "settings.json" in report.files && report.html === report.files["index.html"]);
  const spectraRows = report.files["sd-spectra.csv"].trim().split("\n").length - 1;
  same("report: sd-spectra rows 2 x 4 x 2", spectraRows, rs.spectraRows);
  check("report: HTML has the recommendation", report.html.includes("Recommendation"));
  check("report: no figures", report.figures.length === 0);
  const quick = pw.writeSpectralPrecisionReport(await pw.assessSpectralPrecision(matrix(m.X), m.study, { numSimulations: 0 }), { includePlots: false });
  check("report: spectra only has no response tables", !("response-components.csv" in quick.files) && "components.csv" in quick.files);
  const r = await outcome(() => pw.writeSpectralPrecisionReport({ a: 1 }));
  check("report: not a result (patworks:validation:PrecisionResult)", hasId(r.error, "patworks:validation:PrecisionResult"), r.error?.message);
  // propagateSpectralUncertainty: MonteCarloSuiteTest's relations.
  const mc = precisionFixture.propagation.decomposes;
  const calMC = datasetOf(mc.X, "M", { axis: mc.axis, y: mc.y });
  const snvPls = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(calMC);
  const rep6 = await timed("propagation 6 x 200, 300 copies", () => pw.propagateSpectralUncertainty(snvPls, calMC.take([0, 1, 2, 3, 4, 5]), mc.options));
  same("propagation: one SD per spectrum", rep6.totalAnalyticalSD.length, 6);
  check("propagation: lower < upper", rep6.intervalLower.every((lo, i) => lo < rep6.intervalUpper[i]));
  check("propagation: shift and noise contribute", rep6.components.shiftSD.reduce((s, x) => s + x, 0) > 0 && rep6.components.noiseSD.reduce((s, x) => s + x, 0) > 0);
  check("propagation: SNV removes a constant offset (baseline SD < 1e-9)", rep6.components.baselineSD.every((x) => x < 1e-9), Array.from(rep6.components.baselineSD).join(","));
  close("propagation: nominal prediction = predict", rep6.nominalPrediction, (await snvPls.predict(calMC.take([0, 1, 2, 3, 4, 5]))).values, 1e-10);
  await expectError("propagation of a template", () => pw.propagateSpectralUncertainty(pw.pipeline(pw.pls({ components: 2 })), calMC, { noiseSD: 0.01 }), "patworks:validation:UnfittedModel");
  await expectError("propagation axis mismatch", () => pw.propagateSpectralUncertainty(snvPls, calMC, { axis: [1, 2, 3] }), "patworks:validation:AxisMismatch");
  await expectError("propagation noise per channel", () => pw.propagateSpectralUncertainty(snvPls, calMC, { noiseSD: [0.1, 0.2] }), "patworks:validation:NoiseDimension");
  await expectError("propagation with 10 copies", () => pw.propagateSpectralUncertainty(snvPls, calMC, { noiseSD: 0.1, numSimulations: 10 }), "MATLAB:validators:mustBeGreaterThanOrEqual");
  snvPls.dispose();
}

section("validation part 2: independent NumPy/SciPy reference (precision_reference.json)");
{
  for (const c of precisionReference.precision) {
    const options = { scansPerResult: c.scansPerResult, numSimulations: c.numSimulations, seed: c.seed, spectralIntervals: c.spectralIntervals, targetSD: c.targetSD };
    const label = `${c.name}`;
    const e = c.expected;
    const rr = await timed(`precision: ${label}`, () => pw.assessSpectralPrecision(matrix(c.X), c.study, { ...options, ...(c.coefficients ? { model: c.coefficients } : {}) }));
    // Pair moments and NNLS: rounding only (1e-10 absolute, 1e-9 relative, PATworks' tolerance on the same estimator).
    close(`${label}: components`, rr.components.map((r) => r.variance), e.variance, 1e-10, 1e-9);
    close(`${label}: signed components`, rr.components.map((r) => r.signedVariance), e.signed, 1e-10, 1e-9);
    close(`${label}: scope variances`, rr.precision.map((r) => r.variance), e.scopeVariance, 1e-10, 1e-9);
    close(`${label}: component intervals`, [rr.components.map((r) => r.lower), rr.components.map((r) => r.upper)], [e.componentLower, e.componentUpper], 1e-10, 1e-9);
    close(`${label}: scope intervals`, [rr.precision.map((r) => r.lower), rr.precision.map((r) => r.upper)], [e.scopeLower, e.scopeUpper], 1e-10, 1e-9);
    if (c.coefficients) close(`${label}: response intervals`, [col(rr.response.components, "lower"), col(rr.response.components, "upper")], [e.responseLower, e.responseUpper], 1e-10, 1e-9);
  }
  // The beer replicate study with the fitted 4-LV PLS pipeline instead of its coefficients:
  // predictions differ from ikpls's X B by rounding (about 1e-12 of y), which moves
  // variances and their bootstrap quantiles by about 1e-9 relative: RelTol 1e-7.
  const bc = precisionReference.precision.find((c) => c.name.startsWith("beer"));
  const plsFit = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
  const bd = datasetOf(bc.X, "B", { axis: cal.axis });
  const rb = await timed("precision: beer 48 x 926, PLS pipeline, 200 draws", () => pw.assessSpectralPrecision(bd, bc.study, { model: plsFit, scansPerResult: bc.scansPerResult, numSimulations: bc.numSimulations, seed: bc.seed, targetSD: bc.targetSD }));
  close("beer with the PLS pipeline: response components (RelTol 1e-7)", col(rb.response.components, "variance"), bc.expected.responseVariance, 1e-14, 1e-7);
  close("beer with the PLS pipeline: response intervals (RelTol 1e-7)", [col(rb.response.components, "lower"), col(rb.response.components, "upper")], [bc.expected.responseLower, bc.expected.responseUpper], 1e-14, 1e-7);
  close("beer with the PLS pipeline: scope intervals", [col(rb.response.precision, "lower"), col(rb.response.precision, "upper")], [bc.expected.responseScopeLower, bc.expected.responseScopeUpper], 1e-14, 1e-7);
  same("beer: options record the model", rb.options.model, "FittedPipeline");
  for (const c of precisionReference.propagation) {
    const o = c.options;
    const ds = datasetOf(c.X, "P", { axis: c.axis });
    const b = Float64Array.from(c.coefficients);
    // The reference's own linear model, as a JavaScript model: the draws and the summary to rounding.
    const linear = { predict: async (d) => ({ values: Float64Array.from({ length: d.rows }, (_, i) => { let s = c.intercept; for (let j = 0; j < d.cols; j++) s += d.X[i * d.cols + j] * b[j]; return s; }) }) };
    const out = await timed(`propagation: ${c.name}`, () => pw.propagateSpectralUncertainty(linear, ds, o));
    const e = c.expected;
    close(`${c.name}: mean, bias (AbsTol 1e-10, RelTol 1e-9)`, [out.monteCarloMean, out.perturbationBias], [e.mean, e.bias], 1e-10, 1e-9);
    close(`${c.name}: SD (RelTol 1e-8)`, out.totalAnalyticalSD, e.sd, 1e-12, 1e-8);
    close(`${c.name}: interval`, [out.intervalLower, out.intervalUpper], [e.lower, e.upper], 1e-10, 1e-9);
    close(`${c.name}: components`, ["noiseSD", "shiftSD", "baselineSD", "multiplicativeSD"].map((k) => out.components[k]), ["noiseSD", "shiftSD", "baselineSD", "multiplicativeSD"].map((k) => e.components[k]), 1e-12, 1e-8);
    const t = out.summaryTable[0];
    close(`${c.name}: summary table`, [t.totalAnalyticalRMSD, t.noiseRMSD, t.shiftRMSD, t.baselineRMSD, t.multiplicativeRMSD, t.meanAbsBias], Object.values(e.summary), 1e-12, 1e-8);
  }
  // Beer with the fitted PLS pipeline: ikpls's coefficients versus the port's
  // PLS differ by rounding (predictions about 1e-12 apart), so SDs of about
  // 0.006 agree to about 1e-9 relative: RelTol 1e-6.
  const c = precisionReference.propagation[0];
  const out = await timed("propagation: beer test 20 x 926, PLS pipeline, 100 copies", () => pw.propagateSpectralUncertainty(plsFit, test, c.options));
  close("beer with the PLS pipeline: SD, components (RelTol 1e-6)", [out.totalAnalyticalSD, out.components.shiftSD, out.components.noiseSD], [c.expected.sd, c.expected.components.shiftSD, c.expected.components.noiseSD], 1e-12, 1e-6);
  close("beer with the PLS pipeline: interval", [out.intervalLower, out.intervalUpper], [c.expected.lower, c.expected.upper], 1e-9, 1e-9);
  const again = await pw.propagateSpectralUncertainty(plsFit, test, { ...c.options, maxBatchRows: 4096 });
  same("propagation: draws do not depend on maxBatchRows", Array.from(again.totalAnalyticalSD), Array.from(out.totalAnalyticalSD));
  plsFit.dispose();
}

section("With the main line's selectors, filters, smoothers, regressors and classifiers (merge of w7-validation)");
{
  const P = (...s) => pw.pipeline(...s);
  const classed = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => (cal.y[i] > 12 ? "hi" : "lo")) });
  const external = Array.from({ length: 6 }, (_, i) => Array.from(test.X.subarray(i * test.cols, (i + 1) * test.cols)));
  const models = [
    ["CARS + PLS", () => P(pw.carsSelector({ numIterations: 10 }), pw.pls({ components: 2 })).fit(cal)],
    ["EPO + PLS", () => P(pw.epo({ xExternal: external }), pw.pls({ components: 3 })).fit(cal)],
    ["SNIP + CovSel + PLS", () => P(pw.snipBaseline({ maxHalfWidth: 40 }), pw.covSelSelector({ topK: 20 }), pw.pls({ components: 3 })).fit(cal)],
    ["SNV + huberPls", () => P(pw.snv(), pw.huberPls({ components: 3 })).fit(cal)],
    ["predictionEnsemble", () => pw.predictionEnsemble([pw.pls({ components: 3 }), pw.huberPls({ components: 3 })]).fit(cal)],
    ["SNV + knnRegression", () => P(pw.snv(), pw.knnRegression({ neighbors: 3 })).fit(cal)],
    ["cls()", () => P(pw.cls()).fit(cal)],
  ];
  for (const [name, make] of models) {
    const fitted = await make();
    const c = await outcome(() => pw.challengeModel(fitted, test, "gain", [0.01, 0.02], { limit: 0.3 }));
    check(`challengeModel of a fitted ${name}`, !!c.value, c.error?.message);
    const u = await outcome(() => pw.propagateSpectralUncertainty(fitted, test, { noiseSD: 0.001 }));
    check(`propagateSpectralUncertainty of a fitted ${name}`, !!u.value, u.error?.message);
    fitted.dispose();
  }
  const filtered = await P(pw.osc({ numComponents: 1 }), pw.pls({ components: 3 })).fit(cal);
  const contrib = await outcome(() => filtered.modelContributions(test));
  check("modelContributions of an OSC + PLS pipeline", !!contrib.value, contrib.error?.message);
  filtered.dispose();
  for (const model of [() => pw.plsda({ components: 2 }), () => pw.simca({ components: 2 })]) {
    const fitted = await P(pw.snv(), model()).fit(classed);
    for (const [where, run] of [["challengeModel()", () => pw.challengeModel(fitted, test, "gain", [0.01], { limit: 0.3 })], ["propagateSpectralUncertainty()", () => pw.propagateSpectralUncertainty(fitted, test, { noiseSD: 0.001 })]]) {
      const r = await outcome(run);
      check(`${where} of a fitted ${model().op}() pipeline: UNSUPPORTED_MODEL naming it`, r.error?.code === "UNSUPPORTED_MODEL" && r.error.message.startsWith(where) && r.error.message.includes(`${model().op}()`), r.error ? `${r.error.code}: ${r.error.message}` : "no error");
    }
    fitted.dispose();
  }
  // Each step refitted by hand on the training rows of every split; one that cannot be fitted (CARS keeps one variable, PLS needs two) is skipped.
  const split = (await pw.mccvOutlierMap(2, cal, { numResamples: 20 })).errors;
  for (const s of [pw.carsSelector(), pw.osc(), pw.snipBaseline(), pw.covSelSelector({ topK: 6 })]) {
    const r = await outcome(() => pw.mccvOutlierMap(P(s, pw.pls({ components: 2 })), cal, { numResamples: 20 }));
    let [off, skipped] = [r.value ? 0 : Infinity, 0];
    for (let b = 0; r.value && b < 20; b++) {
      const [train, left] = [true, false].map((trains) => split.flatMap((row, i) => (Number.isNaN(row[b]) === trains ? [i] : [])));
      const fitted = await outcome(() => P(s, pw.pls({ components: 2 })).fit(cal.take(train)));
      if (fitted.error) {
        skipped++;
        if (fitted.error.code !== "COMPONENTS_UNAVAILABLE" || !left.every((i) => Number.isNaN(r.value.errors[i][b]))) off = Infinity;
        continue;
      }
      (await fitted.value.predict(cal.take(left))).values.forEach((v, j) => (off = Math.max(off, Math.abs(r.value.errors[left[j]][b] - (v - cal.y[left[j]])))));
      fitted.value.dispose();
    }
    check(`mccvOutlierMap of a pipeline with ${s.op}: the errors of the refit by hand (${off}), ${skipped} splits skipped`, off <= 1e-12 && skipped === r.value.failedSplits && skipped < 10, r.error ? `${r.error.code}: ${r.error.message}` : "");
  }
  const heldModel = await P(pw.pls({ components: 2 })).fit(cal);
  const stale = await outcome(() => pw.mccvOutlierMap(P(pw.vipSelector(heldModel), pw.pls({ components: 2 })), cal, { numResamples: 20 }));
  check("mccvOutlierMap of a pipeline with VIPSelector, which holds a fitted model: refused as PATworks does", stale.error?.code === "UNSUPPORTED_PIPELINE" && stale.error.details?.id === "patworks:modelSelection:FittedTemplate" && stale.error.message.includes("VIPSelector"), stale.error?.message);
  heldModel.dispose();
  const a = await pw.crossValidate(P(pw.snv(), pw.plsda({ components: 2 })), classed, { folds: 5 });
  const b = await pw.crossValidate(P(pw.snv(), pw.simca({ components: 2 })), classed, { folds: 5 });
  const k = await pw.crossValidate(P(pw.spaSelector({ numVariables: 8 }), pw.knn({ neighbors: 3 })), classed, { folds: 5 });
  for (const [what, x, y] of [["plsda() vs simca()", a, b], ["SPA + knn() vs simca()", k, b]]) {
    const r = await outcome(() => pw.pairedClassifierComparison(x, y, { dataset: classed }));
    check(`pairedClassifierComparison of crossValidate results, ${what}`, Number.isFinite(r.value?.summary?.pValueExact), r.error?.message);
  }
}

section("The file of the studies");
check("web/validation-studies.js is not among the files that patworks.js starts with", atStart().has("fit-core.js") && !atStart().has("validation-studies.js"), [...atStart()].join(", "));
{
  const said = await without("validation-studies.js", async (away) => {
    const rows = new away.Dataset({ ...test });
    const model = await away.pipeline(away.pls({ components: 1 })).fit(rows);
    const calls = {
      challengeModel: () => away.challengeModel(model, rows, "gain", [0.01], { limit: 1 }),
      compareChallenges: () => away.compareChallenges({}, {}),
      assessSpectralPrecision: () => away.assessSpectralPrecision(rows, rows.ids.map(() => ({ Material: "a" }))),
      propagateSpectralUncertainty: () => away.propagateSpectralUncertainty(model, rows, { noiseSD: 0.01, numSimulations: 20 }),
      pairedModelComparison: () => away.pairedModelComparison(rows, {}, {}),
      pairedClassifierComparison: () => away.pairedClassifierComparison([], []),
      mccvOutlierMap: () => away.mccvOutlierMap(1, rows),
      detectionPerformance: () => away.detectionPerformance([1, 0], [2, 1]),
      spectralDistance: () => away.spectralDistance(rows, rows),
      "contributions of a fitted pipeline": () => model.modelContributions(rows),
    };
    return Promise.all(Object.entries(calls).map(async ([name, call]) => [name, await saidBy(call())]));
  });
  const wrong = said.slice(0, -1).filter(([, words]) => !words.startsWith("LOAD_FAILED: The functions that challenge and compare models did not load; is the device offline?"));
  check(`where it does not load that is LOAD_FAILED, for its ${said.length - 1} functions`, !wrong.length, wrong.join(" | "));
  check("... and the methods of a fitted pipeline do not need it", said.at(-1)[1] === "done", said.at(-1)[1]);
}

console.log(`\ntimings (ms): ${Object.entries(timings).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ")}`);
console.log(`\n${checks - failures} of ${checks} checks passed${failures ? `, ${failures} FAILED` : ""}.`);
process.exit(failures ? 1 : 0);
