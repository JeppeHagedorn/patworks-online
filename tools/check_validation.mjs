#!/usr/bin/env node
// The validation group through the public API (web/patworks.js) on the
// built WebAssembly modules: pw.challengeModel, pw.compareChallenges,
// pw.spectralDistance, pw.detectionPerformance,
// pw.pairedClassifierComparison, fitted.modelContributions(),
// fitted.plsInnerRelations() and pw.mccvOutlierMap.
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
  await expectError("detection labels", () => pw.detectionPerformance([1, 2], [0.1, 0.2]), "patworks:metrics:DetectionLabels");
  await expectError("distance axes", () => pw.spectralDistance(test, datasetOf([[1, 2]], "Z")), "patworks:metrics:DistanceWidth");
  await expectError("paired names", () => pw.pairedClassifierComparison([], [], { modelNames: ["A", "A"] }), "patworks:metrics:PairNames");
}

console.log(`\ntimings (ms): ${Object.entries(timings).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ")}`);
console.log(`\n${checks - failures} of ${checks} checks passed${failures ? `, ${failures} FAILED` : ""}.`);
process.exit(failures ? 1 : 0);
